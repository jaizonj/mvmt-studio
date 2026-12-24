# MVMT overhaul — adversarial critic pass (read-only)

**Snapshot:** 2026-12-24 11:21 UTC, HEAD `7031129`, working tree dirty
(152 porcelain entries; swarm actively editing — files changed size and
`ExtraStyles*.swift` was deleted *during* this audit, so line numbers are
snapshot citations, re-verify before fixing). **Evidence tier: code audit
only** → per `docs/SCOREBOARD.md` §2 every axis is capped at 7.9 and
nothing here can PASS. No device, no CI build, no fresh render was
available to this critic; `tsc --noEmit` did not finish in 180s under
swarm load (load avg ~30) — that is a tooling/contention observation,
not a typecheck verdict. No code was edited; this file is the only write.

**Verdict: ITERATE everywhere. Zero P0 proven by code alone; 8 P1s.**
The hardening is real (export gates, per-instruction params, inert-param
hiding) — the remaining failures are mostly *misleading controls and
silent degradation*, exactly the class that ships wrong pictures while
reporting success.

## Scores (Fidelity / Visual / Perf / Stability, code-audit cap 7.9)

| Area | Fid | Vis | Perf | Stab | Overall | Open |
|---|---|---|---|---|---|---|
| Editor | 6.5 | 6.0 | 6.0 | 6.5 | **6.3** | P1×2 |
| Export | 6.0 | 7.0 | 6.5 | 7.0 | **6.6** | P1×2 |
| Record | 5.5 | 7.0 | 6.5 | 6.5 | **6.4** | P1×1 |
| Background/Scene | 6.0 | 5.5 | 5.5 | 6.0 | **5.8** | P1×2 |
| Transitions | 6.5 | 6.5 | 6.0 | 6.5 | **6.4** | P1×1 |
| Bloat/surface | 5.0 | — | 5.0 | 6.0 | **5.3** | P1×1 |

Visual scores are layout/control-count judgements from code, not renders
— treat as the weakest numbers here.

## P1 findings (evidence)

### P1-1 Record: zoom preset labels lie about the factor
`src/app/project/record.tsx:81-86` labels presets `2×/3×/5×` at zoom
values `0.12/0.28/0.55`, but native maps zoom as
`1.0 + zoom * 5.0` (`modules/mvmt-compositor/ios/MvmtCompositorModule.swift:8826`,
contract in `modules/mvmt-compositor/src/index.ts:997-1000`).
Actual factors: **1.6× / 2.4× / 3.75×**. Every non-1× label overstates
zoom by 25–33%. Fix labels or values; a user framing to "5×" is not.

### P1-2 Export: target-size estimate promises a size the floor forbids
`src/app/project/export.tsx:568-570` sets the estimate to exactly
`exportTargetSizeMB * 1_000_000` whenever a target is chosen, ignoring
the encoder floor `MIN_VIDEO_BITRATE_BPS = 800_000`
(`src/lib/exportSize.ts:22`) plus 192 kbps audio. A 3-minute cut at the
10 MB target floors at ≈ (800+192)kbps × 180s / 8 ≈ **22 MB** — the UI
still says "File ≈ 10.0 MB" / "fitted to about 10 MB". Estimate must
apply the same floor math as `videoBitrateForTargetSize`, or disclose.

### P1-3 Export: lyrics/watermark failure is silent success
Background artwork and person masks correctly *gate* export with a
visible error (`src/app/project/export.tsx` handleRender gates), but
lyrics and watermark explicitly degrade: "without the watermark rather
than failing the render" (`MvmtCompositorModule.swift:186`), "degrades
to rendering without lyrics, never a failure" (`:196`), rejected
animation tool "degrades to rendering without overlays" (`:2193` area).
Preview shows JS overlays, file can ship bare, phase = done. Same
silent-wrong-picture class the mask gate was built to kill; gate or
surface a warning on completion.

### P1-4 Parity: preview is *smoother* than Balanced/Small exports
`src/components/NativePreview.tsx:88` floors every preview at 60fps,
while Balanced/Small export at 30fps
(`src/app/project/export.tsx:477`). The comment admits it ("stage
preview now plays smoother than the file"), but on the Export screen —
the approve-this-file surface — motion cadence approved ≠ cadence
shipped, and transition timing feel differs. Editor preview at 60 is
defensible; Export-stage preview should match the chosen tier.

### P1-5 Transitions: beat presets assume 120 BPM without saying so
`src/components/TransitionInspector.tsx:304` —
`beatFrames = Math.round(fps / 2); // 120 BPM grid`, surfaced as
"½ beat / 1 beat / 2 beats" chips with no "assumed" disclosure (the
Background panel *does* label its beat-sync "assumed 120 BPM"; the
inspector doesn't). Root cause is app-wide: no measured tempo anywhere
(`src/lib/analysis.ts:14-29` TODO + `DEFAULT_BPM = 120`;
`src/lib/beatGrid.ts:38`). Until tempo is measured, every beat-labelled
control (inspector presets, beat pulse, location jump-cut on beat,
metronome) is decoration on songs that aren't 120 BPM — label them all
or measure.

### P1-6 Background/Scene: control sprawl vs the simple-pages directive
`src/components/BackgroundPanel.tsx` is 1,751 lines exposing, in one
panel: locations, solid/gradient + hex, room blur/dim, timeline clip,
poster art, animated loops, moving posters, keying engine + tolerance/
softness/spill/shadows, edge + 5 pro edge sliders, composite shadow/
offset/color-match, person effects, animate + speed/beat-sync/drift/
element-drift/grain-sweep/beat-pulse/pulse-amount. That is ~30 controls
against Jaizon's "max ~5 elements, one primary action, huge negative
space" (2026-12-24). Editor overall: 3,226 lines, 6 edit tabs
(Shuffle/Modes/Look/Lyrics/Frame/Scene) plus Takes/Shuffle/Edit modes.
Functionally wired, but this is the bloat he rejected, rebuilt with
better plumbing.

### P1-7 Background state is triple-mirrored (parity/data-loss risk)
Person effect lives in three places kept in sync by convention:
`Take.personEffect`, `Take.personEffectLayers`, and
`background.render`/`renderLayers` mirror the bottom layer
(`src/types.ts:221-257, 387-395`; clone/sanitize machinery in
`src/lib/backgrounds.ts:912-1004`). Mask edge/lightMatch are likewise
mirrored between `Take.mask` and `TakeBackground`
(`src/types.ts:152-205`). Any writer that updates one copy (hydration,
apply-to-all, legacy projects) silently forks preview vs export or
resurrects stale effects. Single owner + derived payload, or a test
that proves every writer maintains all mirrors.

### P1-8 Bloat: repo/asset surface
- `assets/` = **581 MB** on disk, `assets/backgrounds/` mostly
  untracked (67 untracked paths tree-wide); only ~61 asset `require()`s
  exist in `src`, bundling ≈54 MB at audit start — including *both*
  orientations of every ambient loop, which Metro ships even though one
  renders (`src/lib/backgrounds.ts` bundle-size note at the
  `videoVertical/videoHorizontal` fields). Untracked 500+ MB next to a
  dirty tree is one `git add -A` from a repo-destroying commit.
- `MvmtCompositorModule.swift` = **10,314 lines** single file;
  `src` ≈39k lines TS, Swift ≈20k, 49 lib modules, 21 test files.
  Extra Styles removal landed mid-audit (14.5k Swift lines deleted) —
  proof the surface was carrying a whole dead product; audit what else
  is similarly orphaned before adding more.
- Dead state: `autosave`/`setAutosave` in the store
  (`src/store/StudioContext.tsx:453,555`) with no UI and no consumer
  outside the store. Legacy `resolution`/`frameRate` setters remain in
  the public settings type (`:487`) though derived — surface that
  invites a future dead control.

## P2 / notes (not blocking, still named)

- Inert transition params `followLyric`
  (`src/lib/transitions.ts:566`) and `holdPerson` (`:733`) are correctly
  hidden by the inspector's `nativeParams` filter — good — but they
  remain in the catalog as spec debt; delete or implement.
- Catalog numeric params (gamma, turns, slices…) are mostly not
  UI-editable (inspector exposes duration/intensity/enums/motion-blur/
  focal only) — catalog overclaims a parametric surface users can't reach.
- Capture settings (quality/stabilization/exposure lock) silently no-op
  on the expo-camera fallback path (`src/app/project/record.tsx:596-610`
  guards); Settings gives no hint which path is active.
- 27 swallowed `.catch(() => undefined/{})` in `src` — individually
  justified in comments, collectively they make failure invisible;
  at minimum the capture-quality/stabilization pushes should surface.
- Settings now shows preview diagnostics (ms avg/tier) — QA surface in
  a consumer settings page; keep behind a debug gesture if it stays.
- Standing bans hold at snapshot: no `preroll(atRate:)` call, no
  `AVVideoExpectedSourceFrameRateKey` use (comments only); default look
  is `original` (`src/lib/looks.ts:198`), no auto-grade.
- Export cancel/unmount, double-tap guard, stale-completion keying, and
  mask/artwork gates all read correctly — strongest area audited.
- Crash paths: no `fatalError`/`try!`/`as!` in compositor Swift;
  ErrorBoundary wraps the app (`src/app/_layout.tsx:22`). Native crash
  risk concentrates in the 10k-line module + PersonMaskEngine
  (2,498 lines) and cannot be scored above cap without CI + device.

## What would raise these scores

1. Fix P1-1/P1-2 (labels/estimates that lie) — cheap, immediate.
2. Gate or warn on lyrics/watermark degrade (P1-3); tier-match the
   Export-stage preview fps (P1-4).
3. Label every assumed-120-BPM control or measure tempo (P1-5).
4. Collapse Scene to the simple-pages budget; single-owner background
   state (P1-6/P1-7).
5. Quarantine untracked assets out of the repo tree; delete dead store
   surface (P1-8).
6. Evidence: green CI Swift build + device pass (preview fps, masking
   picture, transition kernels — all 32 claimed `shipped` in
   `src/lib/transitions.ts` with zero device verification in this audit).
