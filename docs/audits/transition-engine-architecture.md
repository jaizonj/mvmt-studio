# Transition Engine Architecture — 30-Transition Cinematic System

Status: research/design only, no code edited. Repo state inspected 2026-12-24
(working tree mid-swarm; line numbers as observed, symbols stable).

## 1. What exists today (verified in code)

### 1.1 Data model — `src/lib/edl.ts`
- Canonical frame-based EDL, integer frames, `DEFAULT_FPS = 30`, gapless
  sequential segments, `timelineStartFrame` explicit, one shared
  timeline→source mapping. This is exactly the substrate a deterministic
  transition engine needs — no new timeline model required.
- Transitions already exist in embryo (Edit Modes Stage 3):
  - `EdlSegment.transitionIn?: EdlSegmentTransition` — lives on the
    *incoming* segment, first segment's is ignored.
  - `TransitionKind = 'dip' | 'crossfade'` only.
  - `EdlSegmentTransition { kind, durationFrames }` — full width, spans
    half on each side of the boundary; total length and song sync never
    change; video-only.
  - `sanitizeTransitionIn()` — single sanitisation point, unknown kind
    drops the transition, duration clamped [4, 90] frames, default 12.
  - `transitionWindows(edl)` — resolves effective windows: half-width
    clamped to neighbouring segment durations and to half the gap to the
    neighbouring boundary, so windows never overlap.
  - `edlToCompositeRequest()` emits per-clip `transitionInKind` +
    `transitionInHalfSeconds` only when a window exists; a cut with no
    transitions sends byte-identical requests to before. **This
    absent-fields = old behaviour contract must be preserved.**
- Segment `speed` (0.25–2, video-only) and `fixedSource` (loop pinning)
  already interact with transitions: window halves are timeline frames,
  source consumption scales by speed. Any new engine must keep that math.
- `src/lib/editModes.ts`: rhythm modes strip `transitionIn` on re-cut
  (deliberate — boundaries move). Auto Mode (below) is the mechanism that
  re-populates them after a mode/shuffle, which resolves that tension.

### 1.2 Native builder — `modules/mvmt-compositor/ios/MvmtCompositorModule.swift`
(~9,600 lines; ONE `buildComposition` powers preview `createPreview` and
export `renderVideo` — the parity contract.)
- Clips inserted sequentially on main video track at a cursor, retimed via
  guarded `scaleTimeRange`; every validate-and-throw AVFoundation call is
  wrapped (`avTry` / guarded insert/scale) — the Nov device-crash class.
  New code must follow the same discipline, no exceptions.
- **Crossfade head mechanism (the key asset):** for a crossfade, the
  incoming clip's head is *also* inserted on a second video track
  (`compositionVideoTrack2`), time-aligned so at composition time *t* it
  shows the same source frame the main track shows at *t*, spanning
  [boundary−h, boundary+h], source range
  [start−h·speed, start+h·speed], clamped to available pre-roll; insert
  failure degrades that boundary to dip (`crossfadeActive`), never fails
  the build. **This already solves "evaluate both adjacent clips at one
  timestamp"** — the generalisation below is mostly "do this head insert
  for every transition kind, plus the symmetric outgoing tail".
- Instructions: per-segment `MvmtVideoCompositionInstruction` spans split
  into head/body/tail around crossfade windows; dip/crossfade are opacity
  ramps on layer instructions. Layer transforms normalise each source to
  canvas aspect-fill.
- `MvmtVideoCompositionInstruction` carries per-composition params
  (`mvmtLook`, `mvmtExtraStyleSlot`, `mvmtParamsInstalled`) so concurrent
  preview/export cannot cross-contaminate (audit P0-1 fix). Global
  `CompositorSlotStore` remains only as copied-instruction fallback.
  **Transitions must ride per-instruction params the same way — no new
  global slot.**
- `LookVideoCompositor: AVVideoCompositing` — custom compositor, BGRA
  IOSurface buffers, GPU `CIContext`, composites layer instructions
  itself (opacity + transform ramps read manually), then applies the CI
  grade chain. Failure discipline: no force unwraps, every failure
  degrades to ungraded composite, worst case black frame, always finishes
  exactly once. Filter instances cached per compositor instance.
- **Two-home rule for grade/scene (device-proven constraint):** preview
  composition carries the custom compositor directly; export composition
  is left bare (animation tool for watermark/lyrics) and grade/scene are
  applied in the post-render transcode over the finished file. The
  factory CI-filter composition is BANNED everywhere (device SIGABRTs).
  Animation tool on a preview composition throws on device.
- Preview request floors at 60fps and caps canvas (NativePreview
  `previewRenderRequest`); export High/TikTok 60fps, Balanced/Small 30.
  EDL grid is 30 and 30 divides 60, so boundaries land exactly at both.
- No production Metal shader pipeline exists. `ExtraStylesMetalSpike.swift`
  is an off-path benchmark (particle/distortion, CI vs Metal) — useful as
  a code reference for MTLDevice/pipeline setup, not a renderer. No
  `CIKernel`/`CIWarpKernel` usage anywhere in `modules/`.
- Person-masking background fields (`CompositeClipBackground`) already
  ride the request (JS side) awaiting native consumption; mask engine
  research exists (`docs/audits/person-masking-research.md`:
  precompute per-take Vision masks, salvage `ExtraStylesMasks.swift`).
  Object Mask transition (#11) should consume that same mask cache.

### 1.3 UI today
- Editor (`src/app/project/editor.tsx`, ~1,950 lines): transition =
  two dropdowns (kind None/Dip/Crossfade; duration 0.25/0.5/1s) in the
  selected-cut panel, committed via `commitEdl` (undo/redo stacks exist,
  screen-level). Bottom panel tabs: Shuffle / Edit Modes / Look / Lyrics.
- `TimelineStrip.tsx`: clips with a small transition badge (◐/⇄) on the
  incoming clip; tap selects cut; trim drag with draft EDL. No
  boundary-level selection target exists yet — transitions are selected
  via the incoming cut.
- Perf context (js-perf audit): editor re-renders on 0.25s playback ticks;
  inspector controls must be memoised/leaf components, preview rebuilds
  keyed by request identity.

### 1.4 Analysis data actually available (Auto Mode honesty check)
- `src/lib/analysis.ts`: phrase sections (assumed 120 BPM, 8-beat
  phrases — **no real beat tracking**), section energy from RMS sampling
  during playback (`SectionEnergyAccumulator`), take energy heuristic
  (bytes/sec proxy). `MusicalSection {start,end,energy}` cached in store.
- Shuffle (`shuffle.ts`/`shuffleEdl.ts`): deterministic candidate scoring
  (energy match, alignment, variety), seeded candidate generation —
  Auto transitions can hook the same scoring style and must not break
  shuffle determinism (same seed + same inputs ⇒ same transitions).
- Native: `waveformPeaks` (decoded peaks, cached), loudness measurement
  (LUFS/peak), `measureTakeSync` (cross-correlation). No onset/transient
  detection, no BPM estimation, no video motion/subject analysis in JS.
  Thumbnails exist (`thumbnails.ts`) — frame-difference motion and
  dominant-colour/brightness per segment are computable from thumbnail
  strips cheaply; subject position needs Vision (native, mask engine).
- Lyrics with word timings (Whisper) — section/drop cues can piggyback
  lyric density/gaps as a weak signal.

**Conclusion:** beat sync v1 = assumed-tempo phrase grid + section energy
+ waveform-peak transient approximation. Real beat tracking is a
separate native analysis project; the architecture below treats beat
data as an optional input table so it can be swapped in later without
touching transitions.

## 2. Design principles (inherited, non-negotiable)

1. EDL is truth; transitions live on the incoming segment; total length
   and master-song sync never change; video-only.
2. One builder, one compositor path: preview and export evaluate the
   same transition function of (outFrame, inFrame, progress, params).
3. Deterministic: progress derives from integer timeline frames;
   identical inputs ⇒ identical pixels. No wall-clock, no unseeded
   randomness (glitch/shatter noise seeded from boundary frame + kind).
4. Graceful degradation ladder per boundary: full effect → simplified
   effect → crossfade → dip → hard cut. A transition never fails a
   build/export, never black-frames (except dip/flash by design).
5. Absent fields = today's request byte-for-byte (regression firewall).
6. Simple UI: max ~5 elements per panel state, dark-editor language
   (black, #1C1C1E panel, teal #00C2D1 selection/primary only).
7. Bans honoured: no AVPlayer preroll, no
   `AVVideoExpectedSourceFrameRateKey` in writer settings, no factory
   CI-filter composition, no EDL composition wrapped in CI-filter twin,
   manual `syncAdjustFrames` never overwritten, shuffle timing untouched.

## 3. Data model v2 (`src/lib/transitions.ts` new + `edl.ts` extension)

```ts
export type TransitionKind =
  // existing (ids preserved for stored projects)
  | 'dip' | 'crossfade'
  // A cinematic
  | 'whip-pan' | 'zoom-blur' | 'match-cut' | 'velocity-ramp' | 'film-dissolve'
  // B stylized
  | 'flash-burst' | 'rgb-glitch' | 'directional-swipe' | 'film-burn'
  | 'spin' | 'object-mask' | 'liquid-warp'
  // C advanced
  | 'kaleidoscope' | 'glass-shatter' | 'slice-split' | 'vhs-tracking'
  | 'luma-ink' | 'fold-3d'
  // D originals
  | 'echo-trail' | 'shutter-snap' | 'dream-melt' | 'orbit-reveal'
  | 'mirror-break' | 'neon-sweep' | 'frame-skip' | 'tunnel-warp'
  | 'ghost-fade' | 'pixel-dissolve' | 'prism-shift' | 'flash-freeze';

export type TransitionDirection = 'left'|'right'|'up'|'down'|'in'|'out'|'cw'|'ccw';
export type TransitionEasing = 'linear'|'ease-in'|'ease-out'|'ease-in-out'|'snap'|'bounce-soft';

export interface EdlSegmentTransition {
  kind: TransitionKind;
  durationFrames: number;          // full width, as today
  direction?: TransitionDirection; // default per kind from catalog
  intensity?: number;              // 0..1, default per kind
  easing?: TransitionEasing;       // default per kind
  motionBlur?: number;             // 0..1, default per kind
  /** Focal point 0..1 canvas space (zoom/match/orbit/spin pivot). */
  focalX?: number; focalY?: number;
  /** Colour treatment hex for flash/burn/neon/dip variants. */
  colorHex?: string;
  /** Beat alignment: 0 = centre on boundary (default), ±1 = peak on
   *  nearest beat before/after within the window. */
  beatAlign?: -1 | 0 | 1;
  /** Auto Mode provenance + lock. Locked survives regenerate/shuffle. */
  auto?: boolean;
  locked?: boolean;
  /** Kind-specific extras, sanitised per kind (segments, slices…). */
  params?: Record<string, number>;
}
```

- Catalog in `src/lib/transitions.ts`: one entry per kind — id, name,
  category, default duration/intensity/easing/direction, duration
  presets (frames at EDL fps: 8/15/30/45), which controls the inspector
  exposes, `needsHandles: 'both'|'in'|'out'|'none'`,
  `needsMask?: boolean`, fallback kind. UI and sanitiser both read the
  catalog; adding a transition = catalog entry + shader + tests.
- `sanitizeTransitionIn` extended: unknown kind → drop (as today);
  every numeric clamped to catalog ranges; `params` keys whitelisted
  per kind. Old stored projects (`dip`/`crossfade`) hydrate unchanged.
- `transitionWindows()` unchanged in shape, extended payload: window
  carries resolved transition object + `peakFrame` (beat-aligned centre,
  default boundary). Existing clamping (neighbour durations, half-gap)
  stays — it is what guarantees windows never overlap, which the native
  two-track design depends on.

### Handles — the honest constraint
A centred window [B−h, B+h] needs outgoing footage *after* its segment
end and incoming footage *before* its segment start, each h·speed source
frames. Takes are full-song performances, so handles usually exist; the
crossfade head already clamps to available pre-roll and degrades.
Generalise: builder computes per-boundary `availableOut`/`availableIn`
source seconds; effective window shrinks symmetrically to what both
sides can supply (min 2 frames) before degrading kind. Freeze-frame
extension is the last-resort filler for kinds that tolerate it
(flash-freeze, shutter-snap use it deliberately); never stretch time
silently. `fixedSource` loop segments: handles come from the looped
range's neighbourhood — treat as available only inside the take, same
clamp path.

## 4. Native rendering architecture

### 4.1 Generalise the two-track window
For every transition window (any kind except pure dip):
- Main track: sequential segments as today.
- Overlay track: incoming head over [B−h, B+h] (existing crossfade
  mechanism, generalised) **and** outgoing tail over [B−h, B+h]
  (source range past segment end, retimed by outgoing speed). Two
  overlay tracks total (in-heads and out-tails never overlap each other
  because windows never overlap — the `transitionWindows` guarantee).
  During a window the compositor therefore has both frames:
  `sourceFrame(byTrackID:)` × {main, inHead, outTail} — main already
  shows out-before-B / in-after-B, overlays supply the other side.
- Instruction spans: existing head/body/tail split generalises to
  body/window spans; window instruction carries
  `mvmtTransition: TransitionParamsRecord?` (kind, boundary seconds,
  half seconds, resolved numeric params, seed) on
  `MvmtVideoCompositionInstruction`, plus track IDs for in/out layers.
  Per-instruction params only — no global slot (P0-1 lesson).

### 4.2 One compositor: extend, don't fork
Rename-in-place: `LookVideoCompositor` gains a transition stage.
Per request:
1. Composite layers (existing loop) — but when instruction has a
   transition and compositionTime ∈ window, instead take outImage and
   inImage (canvas-normalised via existing layer transforms), evaluate
   `TransitionRenderer.render(kind, out, in, progress, params, seed)`.
2. Apply Look grade after (grade is global; transitions are editorial —
   order: transition → grade, so flash/burn colours grade with the
   footage; document and keep consistent preview/export).
3. Background masking (when it lands) composes *inside* each side's
   image before the transition, so object-mask and location jumps work.
- Progress: `p = (t − (B−h)) / 2h` from compositionTime, then easing
  curve applied in shader host code (shared Swift function, unit-tested
  values mirrored in TS for UI preview of the curve only).
- Determinism: seed = boundaryFrame ⊕ kindHash; all noise in shaders is
  hash(seed, cell) based — no time-based randomness.

### 4.3 Shader strategy: CI kernels first, Metal where CI can't
- **Core Image custom kernels** (`CIColorKernel`/`CIWarpKernel`/
  `CIBlendKernel`, Metal-backed CIKernel language) inside the existing
  GPU `CIContext`: zero new pipeline, inherits BGRA/IOSurface path,
  filter-cache discipline. ~24 of 30 effects are single-pass
  two-input kernels (blend/warp/colour) — this is the workhorse.
- Built-in CI filters where they already nail it: `CIMotionBlur`,
  `CIZoomBlur`, `CIGlassDistortion`, `CIKaleidoscope`,
  `CIPixellate`, `CIDissolveTransition`, `CISwipeTransition`,
  `CIPageCurlTransition` (fold base), `CIBumpDistortion`,
  `CITwirlDistortion`, `CIRippleTransition`. Compose, don't reinvent.
- **Raw Metal** only if profiling shows CI kernel cost breaking 60fps
  preview at capped canvas (preview cap 1080×1920 already exists);
  `ExtraStylesMetalSpike` is the setup reference. Decision gate after
  first 10 effects profiled on device — do not pre-build a Metal engine.
- Motion blur: directional/zoom blur filters scaled by
  `motionBlur × |dp/dt|`; true multi-sample accumulation only in export
  if preview cost demands (same math, sample count is a quality knob —
  document as the one sanctioned preview/export delta, default equal).
- Kernel compile: lazy per kind, cached per compositor instance;
  compile failure → fallback kind (crossfade) for that boundary.
- Cost guard: transition stage runs only inside windows (typically
  ≤1s per boundary); body spans take today's exact path.

### 4.4 Preview/export parity — the two-home problem, solved
Transitions need both source frames, so unlike grade they **cannot**
move to the post-render transcode (finished file has one frame).
Therefore:
- Preview: transition compositor on the EDL composition (as Look today).
- Export: **pass 1** renders the EDL composition WITH transition
  compositor and WITHOUT animation tool → intermediate file;
  **pass 2** is today's transcode (grade + watermark/lyrics animation
  tool + size/bitrate). This mirrors the existing pendingGrade split,
  inverted. When no transitions and no grade: today's single-pass path
  unchanged (firewall). When transitions exist, pass 1 always runs —
  even if grade absent — and pass 2 only if grade/overlays/size demand.
- Risk to verify first (spike, device): custom compositor + export
  session reliability at 60fps 1080×1920 (preview proves the class;
  export session is the unproven pairing, same class of risk as the
  animation-tool crashes). Fallback if it fails: reader/writer pump
  (transcode machinery already exists) driving the same compositor
  logic frame-by-frame offline — slower, fully controlled, still one
  transition function.
- Frame-rate parity: progress computed from timeline frames; at 60fps
  export/preview the same window samples p at 2× density — same curve,
  smoother. At 30fps Balanced export, identical frames to 30-grid
  preview scrub. No drift: audio untouched, boundaries frame-locked.

### 4.5 Effect implementation map (30)
Kernel = custom CI kernel; CI = built-in filter chain; GEO = layer
transform/opacity ramps only (cheapest, do first).

| # | Kind | Technique | Notes |
|---|------|-----------|-------|
| 1 | whip-pan | GEO+CI | translate both, CIMotionBlur horizontal, edge stretch |
| 2 | zoom-blur | CI | scale + CIZoomBlur at focal |
| 3 | match-cut | GEO | scale/translate align focal points; auto focal from mask centroid if available, else manual |
| 4 | velocity-ramp | time | source-time remap inside window (builder inserts retimed sub-ranges); blur by rate |
| 5 | film-dissolve | kernel | crossfade + grain + exposure curve (no washed midpoint) |
| 6 | flash-burst | kernel | exposure/white (or colour) envelope, optional multi-flash |
| 7 | rgb-glitch | kernel | channel split, row displacement, tearing, seeded |
| 8 | directional-swipe | GEO/kernel | translate + blurred seam |
| 9 | film-burn | kernel | warm leak gradient animated by seeded noise |
| 10 | spin | GEO | rotate+scale about pivot, blur optional |
| 11 | object-mask | kernel+mask | mask cache from person-mask engine; directional wipe fallback |
| 12 | liquid-warp | kernel | noise displacement field crossfade |
| 13 | kaleidoscope | CI | CIKaleidoscope ramp segments/angle |
| 14 | glass-shatter | kernel | voronoi shards (seeded), per-shard offset/rotate approx in 2D |
| 15 | slice-split | kernel | strips offset alternating, reveal |
| 16 | vhs-tracking | kernel | scanlines, chroma noise, tracking band displacement |
| 17 | luma-ink | kernel | luma threshold + fbm edge softness |
| 18 | fold-3d | kernel/CI | perspective fold shading; CIPageCurl as base variant |
| 19 | echo-trail | kernel | N fading offset copies of out frame (single-frame approx; true trails need frame history — approximate, document) |
| 20 | shutter-snap | GEO/kernel | iris/blade mask + exposure blink |
| 21 | dream-melt | kernel | soft displacement + glow dissolve |
| 22 | orbit-reveal | GEO | in-frame orbits/scales around focal |
| 23 | mirror-break | kernel | mirrored quadrants collapse |
| 24 | neon-sweep | kernel | luminous band (teal default) reveals in |
| 25 | frame-skip | time | quantise p to rhythmic steps, displacement pops |
| 26 | tunnel-warp | kernel | radial tunnel remap |
| 27 | ghost-fade | kernel | multi-exposure translucent stack resolve |
| 28 | pixel-dissolve | CI/kernel | pixellate + per-cell threshold disperse |
| 29 | prism-shift | kernel | refractive RGB + geometric offset |
| 30 | flash-freeze | time+kernel | freeze out frame, flash, motion burst into in |

Velocity-ramp and frame-skip/flash-freeze are *time* effects: they need
source-time remapping inside the window — implement as builder-level
sub-segment retiming (existing `scaleTimeRange` machinery) rather than
shader tricks, so preview/export share it exactly.

## 5. Beat sync
- Input table `BeatGrid { bpm, offsetSeconds, beatsSeconds[], confidence }`
  built JS-side: v1 from assumed 120 BPM phrase grid anchored to region
  start + waveform-peak transient snapping (peaks already decoded);
  v2 native onset/BPM analysis replaces the builder only.
- `beatAlign` shifts window peak (flash centre, whip midpoint, velocity
  peak) to nearest beat within ±h; window itself stays centred on the
  boundary (sync/length untouched) — only the effect's internal peak
  moves. Inspector shows beat ticks on the duration control when a grid
  exists; absent grid = control hidden, peak centred.

## 6. Auto Mode (`src/lib/transitionAuto.ts`, pure TS, tested)
Inputs per boundary (all available or cheap): section energy at
boundary + delta, phrase position, segment durations, speeds, take
energy, thumbnail-derived brightness/dominant colour/motion proxy
(frame-diff of existing thumbnail strips — new small pure module),
mask centroid if masking ran, lyric gap/drop cue, beat grid.
Scoring: rule-weighted candidate ranking in shuffle.ts style
(deterministic; tie-break by seeded hash of boundary+project seed —
regenerate = new seed). Hard rules: no same kind 3× running, intensity
scales with energy delta, slow section ⇒ dissolve/ghost/match, drop ⇒
flash/zoom/velocity, fast lateral motion proxy ⇒ whip/swipe direction
matched. Locked boundaries untouched; `auto:true` marks provenance;
shuffle optionally re-runs Auto after re-cut (default on when Auto
enabled, respecting locks) — shuffle's own determinism preserved
because Auto is a pure function of (EDL, analysis, seed).
Honesty: v1 motion/colour inputs are proxies; label Auto as such in UI
copy ("picks transitions that fit the music"), never claim analysis it
doesn't do.

## 7. UI / UX
- Timeline: transition marker becomes a tappable boundary chip between
  clips (kind glyph, width ∝ duration); tap selects boundary (distinct
  from cut selection); long-press = quick remove; drag chip edges =
  duration (draft state, commit on release — existing trim pattern).
- Inspector (bottom panel, replaces selected-cut transition dropdowns):
  kind grid grouped A/B/C/D with live mini-preview (loop current
  boundary in main preview), then only relevant controls per catalog:
  duration presets + slider, intensity, direction segmented, easing,
  motion blur, colour swatches where relevant, beat-align toggle,
  Lock, Apply to all / Apply to similar, Remove. One primary action
  visible; progressive disclosure keeps ≤5 elements per state.
- Auto Mode: toggle + intensity slider + Regenerate in Shuffle tab;
  per-boundary lock in inspector.
- All commits through `commitEdl` ⇒ undo/redo, validation, preview
  rebuild for free. Inspector is memoised leaf; playback ticks must not
  re-render it (perf audit discipline).

## 8. Implementation plan & file ownership

Phase 0 — spikes (gate everything): (a) custom compositor in export
pass-1 on device; (b) CI kernel compile/perf at 1080×1920 60fps;
(c) handles availability stats on real takes. Owner: native engineer.
Phase 1 — model+catalog+sanitiser+windows payload (JS, tests) ∥
builder two-track generalisation + instruction params (Swift).
Phase 2 — compositor transition stage + first 10 effects (GEO/CI kinds)
∥ inspector UI + timeline boundary chip.
Phase 3 — remaining 20 kernels in 3 parallel batches by technique
(warp / colour-glitch / geometric), each with frame-capture QA.
Phase 4 — beat grid v1 + Auto Mode + shuffle integration.
Phase 5 — showcase project generator (30 boundaries, two-clip loops),
frame QA (start/mid/end captures via export stills), critic pass,
perf profile, ledger.

Ownership: `src/lib/transitions.ts`+`edl.ts` (model), `transitionAuto.ts`
(auto), `modules/.../Transition*.swift` new files (renderer; keep
MvmtCompositorModule.swift edits to builder/instruction wiring only —
it is 9.6k lines and swarm-contended), `editor.tsx`+`TimelineStrip.tsx`
(UI), tests per layer (`tests/transitions.test.cjs` model/auto;
native via showcase renders).

## 9. Risks
- **Export compositor pairing unproven** (device crash history in this
  exact area). Mitigation: Phase 0 spike; reader/writer pump fallback.
- **Preview thermals**: two-frame kernels at 60fps + Look + masking
  stack. Mitigation: canvas cap exists; kernel cost budget per effect;
  degrade motion-blur samples in preview only, documented.
- **Handles missing** (trimmed/imported clips, loop segments): shrink →
  freeze → fallback kind ladder; UI shows effective duration.
- **Window overlap with rapid cuts** (0.5s segments, 1s transition):
  existing clamping caps half at half-gap — effect compresses; Auto
  caps duration by neighbour length.
- **Match-cut/object-mask quality** depends on mask engine landing;
  ship with manual focal + wipe fallback, upgrade when masks exist.
- **Echo-trail true history** not available in single-request
  compositor; single-frame approximation or pre-rendered trail cache —
  decide in Phase 3, don't fake it in marketing copy.
- **Stored-project compat**: sanitiser is the firewall; unknown kinds
  from future versions drop to hard cut, never crash.
- **Scope**: 30 effects × QA is the long pole, not the engine. Batch
  by technique, showcase-driven, critic rejects cheap-looking effects
  even if they render.
