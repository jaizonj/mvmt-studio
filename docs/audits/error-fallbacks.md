# Error boundaries & fallbacks audit — 2026-12-24

Scope: `src/app/_layout.tsx`, all screens, `src/store/StudioContext.tsx`,
`src/lib/persistence.ts`, native-module availability (Expo Go), and
fire-and-forget promise sites across `src/`.

## Headline findings (before this change)

1. **No error boundary anywhere.** Zero `ErrorBoundary` /
   `componentDidCatch` / `getDerivedStateFromError` in `src/`. Any
   render/lifecycle throw — store, navigator, or screen — unmounted
   the app to a blank screen (red box in dev, dead app in the
   sideload build), recoverable only by force-quit, and
   deterministically repeatable if the cause was stored data.
2. **Hydration trusted the disk.** `loadProjects` did
   `JSON.parse(raw) as PersistedProjects` and checked only
   `version === 1` and `projects` being an array. Every nested field
   (`takes`, `trackRegion`, `edl.segments`, `lyrics.lines`, …) was
   trusted to match its TypeScript type. One malformed project from
   an older build / interrupted write crashed the first screen that
   touched it — on every launch. Worse, the hydration effect itself
   was `void (async () => { … })()` with no catch: a throw in
   `cleanStoredLyrics` (e.g. `lyrics.lines` not an array) was an
   unhandled rejection that left `hydrated` false and persistence
   disabled for the whole session.
3. **Corrupt file was destroyed.** On parse failure `loadProjects`
   returned null, the store created a fresh project, and the first
   debounced save (400 ms) overwrote `projects.json` — the only copy
   of the user's project metadata.
4. **Native-module fallback was already good.** Both local modules
   (`mvmt-compositor`, `mvmt-whisper`) use
   `requireOptionalNativeModule` (null, never throws, in Expo Go),
   `requireNativeView` is wrapped in try/catch with a cached null
   (`CapturePreview`, `NativePreview`), and availability gates exist
   at every UI surface: Record falls back to expo-camera, Editor/
   Export/Mix-Master/NativePreview show an honest "needs the native
   engine" state, waveform falls back to stand-in peaks, Auto EQ /
   Mix & Master fall back to the original song, Whisper throws a
   typed `WhisperUnavailableError` the Lyrics panel surfaces.
   No change needed; verified, not assumed.
5. **Unhandled rejections: mostly disciplined, a few real holes.**
   Most `void` sites call functions that genuinely never reject
   (thumbnails, watermark, EQ/Mix-Master preparation, lyrics detect,
   export/share/save handlers with internal try/catch). The holes
   were "best-effort" native calls whose wrappers return the native
   promise directly — they no-op when the module is *missing* but
   propagate a native *rejection* into a `void` call site:
   `prepareSong`, `setCaptureQuality/Stabilization/ExposureLock`
   (record.tsx), `releasePreview` / `setPreviewPaused` /
   `seekPreview` (NativePreview), `cancelExport` (export.tsx, ×2),
   keep-awake activate/deactivate and the inner brightness set
   (record.tsx). Also `loadTrackPeaks` claimed "NEVER rejects" but
   had no try/catch: a throw left the rejected promise cached in
   `peaksInFlight` forever, re-rejecting for every later caller.

## Changes made

- **`src/components/ErrorBoundary.tsx`** (new) — class boundary,
  dark pro-editor fallback (black screen, `#1C1C1E` panel, teal pill
  "Try again", error message in muted footnote, no stack). Retry
  clears the error and remounts the whole tree (key bump), which
  re-hydrates from disk. `componentDidCatch` logs error + component
  stack (no crash reporter in this build).
- **`src/app/_layout.tsx`** — boundary wraps everything (gesture
  root, safe-area, `StudioProvider`, navigator), so the fallback
  depends only on RN core + theme tokens. A deterministic crash
  lands back on the fallback on retry instead of a blank app.
- **`src/lib/persistence.ts`** — `sanitizePersistedProjects(raw)`
  (exported, pure): field-by-field repair of the parsed file.
  Bad optional fields are dropped; a structurally bad EDL or lyrics
  object is dropped whole (project + takes survive; re-shuffle /
  re-detect); a malformed lyric *style* falls back per-field to
  `defaultLyricStyle()` so lines survive; only a project with no
  usable id (or a duplicate id) is dropped. Valid data passes
  through untouched, including `syncAdjustFrames` manual calibration
  and unknown extra keys. Unusable envelope → the file is
  quarantined to `mvmt/projects.corrupt-<timestamp>.json` before
  the caller starts fresh, so the first save can't destroy it.
- **`src/store/StudioContext.tsx`** — hydration effect can no longer
  reject or strand `hydrated=false`: load and cleanup are wrapped,
  failure falls through to one fresh project, `hydrated` is always
  set.
- **Rejection holes plugged** with `.catch(() => undefined)` at the
  call sites listed in finding 5 (record.tsx, NativePreview.tsx,
  export.tsx), and `loadTrackPeaks` (waveform.ts) now enforces its
  never-rejects contract with try/catch/finally (in-flight entry
  always cleared, stand-in peaks on failure).

## Verified

- Sanitiser exercised against fixtures (compiled + node asserts):
  valid project incl. `syncAdjustFrames: -7` and EDL passes through
  exact; corrupt envelope → null; malformed project repaired
  (takes/track/EDL/lyrics/look/flags), id-less and duplicate
  projects dropped; bad take/line fields dropped without losing the
  take/line. All asserts pass.
- `npx tsc --noEmit`: no errors in any file this audit touched.
  The tree is being edited by several parallel audits/redesign
  agents, so whole-tree tsc shows transient errors in other
  agents' in-flight files (editor.tsx, LookPanel.tsx,
  asyncGuard.ts at last run) — re-run once they land.
- Not device-verified: boundary fallback rendering and retry
  remount need a sideload build with a forced throw.

## Remaining risks / recommendations (not done here)

- **Boundaries don't catch async/event-handler errors.** The audit
  verified current handlers, but nothing enforces it for new code.
  A lint rule (`@typescript-eslint/no-floating-promises`) would;
  the repo has no type-aware lint configured.
- **No crash reporting.** `console.error` in the boundary is the
  only record; in the sideload build nobody sees it. If crashes
  start mattering, persist the last error (message + stack +
  timestamp) to a file the Settings screen can show/share.
- **Per-screen boundaries** would let a crashing Editor fall back
  without remounting the whole app (and losing navigation state).
  Worth adding around `project/*` screens if a screen-level crash
  is ever seen; the top-level boundary is the safety net either way.
- ~~Save is not atomic.~~ Closed concurrently by the robustness
  audit (docs/audits/robustness-audit.md): saves now write
  `projects.json.tmp`, verify it parses/sanitises, rename over
  `projects.json`, and refresh `projects.json.bak`; load falls back
  main → backup → fresh, quarantining bad files. This audit's
  sanitiser is the verification step that work builds on.
- **EDL segments referencing deleted takes** are structurally valid
  and pass the sanitiser; downstream `validateEdl` / export handle
  missing take files with errors, but the editor path should be
  eyeballed if a project ever loses a take file from disk.
