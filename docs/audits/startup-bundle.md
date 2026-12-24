# Startup / bundle audit — 2026-12-24

Scope: cold launch to Record, lazy-load opportunities (Editor / Mix &
Master / lyrics + Whisper model), bundle asset sizes. Snapshot
2026-12-24 ~08:49 UTC; the tree was being edited concurrently by the
redesign work, so byte counts are a snapshot, not a lockfile. Source
bytes below are local `.ts/.tsx` closure sizes (comments included,
type-only imports excluded) — a proxy for module-execution weight, not
Hermes bytecode size. No device timing was available; nothing here is
a measured launch time.

## TL;DR

1. **Routes already lazy-execute.** Editor / Export / Mix modules are
   in the single native bundle but their module factories do not run
   on cold launch (see Router mechanics). Enabling `asyncRoutes` for
   iOS would change nothing in production.
2. **The real cold-path drag is `StudioContext`** (root provider): it
   statically imports the lyrics engine, lyric animation/font
   catalogs, Mix & Master curve math, Looks, Auto EQ → compositor.
   ~79 KB of source (lyrics 32.1 + lyricAnimations 15.3 + lyricFonts
   12.3 + mixMasterCurve 20.2 KB) executes before first frame for
   functions mostly used later or during hydration cleanup.
3. **Biggest bundle win found and fixed:** every file imported
   `Ionicons` from the `@expo/vector-icons` barrel, which bundles
   **all 19 icon fonts (4.08 MB) + all glyphmaps (1.53 MB JSON)**
   though only Ionicons is used. Switched 17 files to the direct
   `@expo/vector-icons/Ionicons` import: **−3.69 MB fonts,
   −1.49 MB glyphmap source** from the shipped bundle. `tsc` clean.
4. **Lyric fonts are probably shipped twice** (2.27 MB): embedded by
   the `expo-font` config plugin *and* `require()`d as Metro assets
   by `useLyricFonts`, which also loads all 24 faces on Editor/Export
   mount. Verify on device before removing either copy (native
   burn-in needs the embedded registration).
5. **Whisper model is already correctly lazy**: ~488 MB, not bundled,
   downloaded on first Detect tap; its JS bridge only enters via
   `LyricsPanel` (Editor), never the cold path.

## Cold-launch path (what actually executes)

`expo-router/entry` → `src/app/_layout.tsx` (GestureHandler, SafeArea,
**StudioProvider**, Stack) → `(tabs)/index` (Studio home) → after
hydration, effect auto-pushes `/project/record` (fresh-project camera
launch). So Record *is* on the cold path, one navigation after home.

Local-source closures (static imports, transitive):

| Closure | Files | Source bytes |
|---|---:|---:|
| Root + Studio home | 23 | 284,610 |
| Root + all tabs | 30 | 315,457 |
| Cold-to-Record (tabs + record) | 40 | 485,447 |
| `StudioContext` alone | 16 | 256,755 |
| Editor (incremental over cold-Record) | +17 | +286,826 |
| Export (incremental) | +10 | +117,557 |
| Mix & Master (incremental) | +2 | +51,274 |

Heaviest cold-path modules: `record.tsx` 104.9 KB,
`modules/mvmt-compositor/src/index.ts` 47.2 KB (top-level
`requireOptionalNativeModule`), `StudioContext.tsx` 39.3 KB,
`lyrics.ts` 32.1, `edl.ts` 26.2, `mixMasterCurve.ts` 20.2,
`lyricAnimations.ts` 15.3, `AudioRegionPicker.tsx` 14.1,
`persistence.ts` 13.9, `lyricFonts.ts` 12.3, `looks.ts` 9.4 KB.
(`types.ts` 18.4 KB is type-only and erased.)

External modules executed by cold-to-Record: expo-router, gesture-
handler, safe-area, reanimated (via ui/motion, RecordButton, Sheet),
expo-image, expo-video (thumbnails), expo-camera, expo-audio,
expo-brightness, expo-keep-awake, expo-linear-gradient, expo-blur
(IconButton/Sheet), expo-file-system, expo-document-picker +
expo-image-picker + expo-media-library/legacy + expo-sharing (via
`media.ts` / `importVideo.ts`, though picking is tap-only), Ionicons.
Not on cold path: `@react-native-community/slider`, `react-native-svg`
(Editor/Export), `expo-font` (Editor/Export), Whisper bridge.

### Router mechanics (why asyncRoutes is a no-op here)

- `app.json`: `extra.router.asyncRoutes: { web: true }`, platforms
  `["ios"]` — the web setting is inert.
- Installed `@expo/metro-config` is explicit: *"Production async
  routes are web-only: native production bundles are never split
  either, so they must keep the synchronous Router import mode even
  when the bundler request enables async routes."* Setting
  `asyncRoutes: { ios: true }` would only lazy-load in **dev**
  (Suspense flashes, dev/prod divergence) for zero production gain.
  **Do not enable it.**
- Even in sync mode, Expo Router registers screens with
  `getComponent: () => getQualifiedRouteComponent(route)`
  (`expo-router/build/useScreens.js`), and React Navigation only
  calls `getComponent()` when a scene renders
  (`react-navigation/core/SceneView.js`). Stack screens outside the
  initial state (record/editor/export/mix-master) and unfocused tabs
  therefore don't execute their modules at launch; Record executes
  when the home effect pushes it, Editor/Export/Mix on first visit.
  Their cost at cold launch is bundle download/parse footprint only.

### Cold-path work beyond imports

- **Hydration gates the camera**: `loadProjects()` JSON-parses the
  whole projects file, then `cleanDetectedLyrics` runs over every
  project + song-library entry on *every* launch before `hydrated`
  lets home push Record. Cost scales with library size; a
  "cleaned-at version" stamp could skip the pass when nothing changed.
- **Home thumbnail competes with launch**: Studio home generates the
  hero thumbnail via expo-video (`loadThumbnails`) on mount, then
  immediately auto-pushes Record — wasted decode work on the exact
  frames where the camera is starting. Gate it until the launch push
  is decided against (or defer with `InteractionManager`).
- **No splash control**: nothing calls
  `SplashScreen.preventAutoHideAsync/hideAsync`; splash drops at
  first frame (home), then Record pushes — a visible home flash.
  Holding splash until hydrated + pushed would hide it, but must hide
  on *every* path (no active project, hydration failure) or the app
  hangs on splash. Worth doing carefully, not drive-by.
- **Record mounts 3 cue players** (`beep/click/go` via
  `useAudioPlayer`) even when countdown and count-in are both off
  (the defaults). Small native-player cost; could create on first
  timer use. Record screen is under active redesign — left alone.
- Good already: no root font loading, no root data fetches,
  `warmUpEqSong` only fires when a track is set, type-only
  `expo-camera` imports in store/types are erased.

## Editor / Mix / lyrics lazy-load opportunities

Already deferred by routing (above). Within-screen deferrals remain,
all "defer execution, not bundle size" (single native bundle;
`import()` resolves from the same bundle):

1. **`LyricsPanel` in Editor** — 62.7 KB + Whisper bridge (8.4 KB) +
   slider, statically imported but only rendered when
   `openSection === 'lyrics'`. `React.lazy` + `Suspense` would move
   its execution from Editor-open to first Lyrics-tab open. Same for
   `LookPanel` (11.2 KB, `openSection === 'look'`). Trade: one-frame
   fallback on first open. **Not applied**: `editor.tsx` was being
   actively rewritten during this audit; do it once the redesign
   settles, with a null/minimal fallback matching the panel bg.
2. **`TrackSheet` in Record** — pulls `AudioRegionPicker` (14.1 KB,
   expo-audio, gesture-handler, waveform) + `Sheet` (blur/reanimated)
   though the sheet starts closed. Same lazy pattern; same reason
   for not touching it mid-redesign.
3. **`importVideo.ts` in Record** — document/image pickers execute at
   Record mount for a tap-only action; dynamic `import()` inside the
   handler defers them. `media.ts` similarly mixes tap-only
   picker/sharing/media-library with record-path helpers; splitting
   it is the cleaner version.
4. **Slim `StudioContext`** — the store needs only a few pure
   functions synchronously (lyric cleanup/respell/shift/sort,
   `resolveMixMasterStageSettings`, mix-master patches,
   `effectiveLook`). Extracting those into small modules (or moving
   hydration cleanup behind the persistence layer) would stop the
   root provider dragging the full lyrics/animation/font catalogs and
   curve math into first frame. Medium refactor across test-covered
   libs — not low-risk today, listed for a deliberate pass.
5. **Mix & Master** is already the leanest route (+51 KB incremental,
   mostly its own screen; curve/export math already executed via the
   store). Nothing to lazy-load there beyond item 4.

### Lyrics model

Correct as-is: model (~488 MB) is downloaded by `ensureModel` on the
Detect tap into app storage, never bundled; `modelState()` is a
cached sync read; the native module is `requireOptionalNativeModule`
(Expo Go safe). The 23 MB `whisper.xcframework` on disk contains
device + simulator slices; only the device slice ships. No startup
cost until Lyrics tab → Detect.

## Bundle / asset sizes

Stale-but-real reference: `dist/` export from 2026-11-13 (pre-redesign,
pre-extra-styles-removal): Hermes bundle 5,202,321 B; assets
6,445,406 B of which TTFs 6,342,688 B across 43 files = 24 lyric
fonts + **19 vector-icon fonts**. Re-export to get current numbers.

| Asset group | Size | Ships in iOS bundle? |
|---|---:|---|
| Vector-icon fonts, all 19 families | 4,076,840 | Yes — **fixed, see below** |
| ↳ Ionicons only (the one used) | 389,724 | Yes |
| Vector-icon glyphmaps (JSON source) | 1,528,834 | In JS bundle — fixed |
| Lyric fonts, 24 TTFs (`assets/fonts`) | 2,265,848 | Yes, likely **twice** |
| `icon.png` | 393,493 | Build-time (app icon set) |
| `logo-lockup.png` (splash + watermark) | 26,852 | Yes |
| Sounds (beep/click/go) | 32,324 | Yes |
| Android icons + favicon | ~102,000 | No (iOS-only, unreferenced) — repo only |
| OFL license texts | 97,681 | No (not `require()`d) — repo only |
| Whisper model | ~488 MB | No — downloaded on first Detect |
| `whisper.xcframework` | 23 MB on disk | Device slice only |

Font duplication detail: `app.json`'s `expo-font` plugin embeds the
same 24 TTFs natively (needed by native lyric burn-in —
`UIFont(name:)` / `CTFontCreateWithName` in the compositor), while
`src/components/useLyricFonts.ts` `require()`s all 24 as Metro assets
and `useFonts`-loads every face on Editor and Export mount, even with
no lyrics or a single chosen font. If the embedded registration also
serves React Native preview text (same PostScript names), the
`require()` copy and the all-fonts load can both go: −2.27 MB bundle
and faster Editor/Export mount. **Verify on device first** (preview
== export parity is a hard rule; a silent fallback font would break
it invisibly in code review). Cheaper interim: load only the
project's selected font.

Dependencies that don't reach the iOS JS bundle: `react-dom`
(web), `@expo/ngrok` (dev tooling, listed under `dependencies`),
`expo-dev-client` (native, dev builds). Moving ngrok to
devDependencies is install-size hygiene only; check `expo-doctor`
before touching the rest.

## Fix applied

Direct Ionicons imports in 17 files (all `src/app/**` screens plus
IconButton, PrimaryButton, EmptyState, ProjectCard, LyricsPanel,
LookPanel, TrackSheet, AudioRegionPicker, DropdownPicker,
CollapsibleSection):

```diff
-import { Ionicons } from '@expo/vector-icons';
+import Ionicons from '@expo/vector-icons/Ionicons';
```

Only Ionicons is used anywhere in `src/` or `modules/` (verified by
grep). The barrel's lazy getters meant unused families never
*executed*, but Metro still bundled every family's font + glyphmap
(proven by the `dist/` asset list). Expected saving: 3,687,116 B of
fonts + 1,492,698 B of glyphmap JSON. No behavior change; same
component, same prop types. Note: concurrent redesign edits briefly
reverted one file during the audit — re-check with
`grep -R "from '@expo/vector-icons';" src` (should be empty) after
the redesign lands, and keep the direct-import form in new files.

Not applied, deliberately: `asyncRoutes` for iOS (production no-op,
dev-only divergence), React.lazy panel splits and store slimming
(hot files / deliberate refactor), font de-duplication (needs device
verification), splash hold (hang risk if a path is missed).

## Verification

- `npx tsc --noEmit` — **exit 0** after the import change.
- `npx expo lint` — 1 error + 16 warnings, all pre-existing /
  concurrent-redesign issues (error: `react-hooks/immutability` in
  `LookPanel.tsx` drag handling); none from the import change.
- Grep: 17 direct Ionicons imports, 0 barrel imports remaining
  (at audit end; see concurrent-edit note above).
- Not run: fresh `expo export` bundle comparison and on-device cold
  start timing — recommended next step to confirm the −5.18 MB and
  to baseline launch before/after any lazy-panel work.
