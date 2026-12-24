# Adversarial Critic Score — Effects/Features

Snapshot: **2026-12-24 09:48 UTC**, working tree as-is (parallel agents
actively writing; cartoon catalog present ~09:35 UTC, gone by 09:48 —
re-grep before fixing). No Swift compiler/device here: every Visual
score and native Perf claim is **UNVERIFIED** on device; scores below
are code/test-evidence scores, marked `*`. Tests run by me:
`test:transitions` 26/26, `test:framing` 10/10,
`test:poster-stencil` 7/7, `test:mask-edge` 6/6.
`npx tsc --noEmit` timed out at 240s with no output — UNVERIFIED,
not a pass.

## Scores (Fidelity / Visual* / Perf / Stability; overall = mean)

| Item | Fid | Vis* | Perf | Stab | Overall | Bar ≥9, no axis <8 |
|---|---|---|---|---|---|---|
| Person masking | 7 | 6 | 5 | 7 | **6.3** | FAIL |
| Moving posters + stencil/duotone + cartoon + loops + bundled assets | 4 | 6 | 7 | 7 | **6.0** | FAIL |
| Transition engine 32 + Auto + inspector + markers | 7 | 6 | 7 | 8 | **7.0** | FAIL |
| Aspect/framing | 7 | 7 | 9 | 8 | **7.8** | FAIL |
| Motion system | 8 | 7 | 9 | 8 | **8.0** | FAIL |

Zero P0 found in tree at snapshot. P1s below block the bar anyway.

## Person masking — QA P0 verdicts (docs/audits/person-masking-qa.md)

- **P0-1 FIXED**: `src/lib/edl.ts:1060` sends `takeId: segment.takeId`
  on every clip; native lookup keys provider by it
  (Transitions.swift `precomputedMask`).
- **P0-2 FIXED**: live cache key is takeId|uri|source-bucket|extent|
  transform (Transitions.swift:769-772), not track|bucket.
- **P0-3 PARTIAL**: export gates on `ensurePersonMasks` for
  background clips and hard-errors on failure
  (src/app/project/export.tsx:660-695). But (a) preview during
  preparation still renders live Vision ≠ gated export (timing
  parity, only mitigated by panel "preparing" state), and
  (b) continuity/occlusion transitions on background-less clips
  need masks (`needsMask`, Transitions.swift renderTransition) yet
  nothing prepares or gates them — prepare triggers are
  background-only (src/lib/personMasks.ts onBackgroundEnabled/
  onTakeAdded; export gate filters `clip.background`). Those
  boundaries silently render live Vision in preview AND export,
  forever. No `appliedPersonMask` in export result.
- **P0-4 FIXED** for named sites: per-side slots
  (`alphaMask|out/in`, `lightMatch|slot`, `bg|slotSide`,
  `blur|out/in`, `threshold|reveal/suppress`, plate crossfade own
  slot Transitions.swift:1110). Residual: continuity stageClip runs
  `edgeRefiner.composite()` (which internally runs refinedAlpha)
  then `refinedAlpha()` again on the same refiner/purposes
  (Transitions.swift ~630-660) — benign aliasing (identical inputs)
  but doubles the ~25-pass edge pipeline per clip per frame.
- **P0-5 FIXED**: core rendered first, nil falls through to legacy
  layer composite (MvmtCompositorModule.swift:541-625).

Edge/no-bleed claim: code supports it — levels 0.08/0.82, solid
core maxed with soft, choke, capped feather, despill→wrap,
premultiplied blend (MaskEdgeQuality.swift:240-340); radii scale
canvasWidth/1080. BUT guided upscale never runs in integrated path
(mask pre-upscaled to canvas, upscaledMask sees canvas-size mask —
QA P1-3 still true), and fade-through on real hair/locs + HEVC
range compression (no color/range metadata, PersonMaskEngine
MaskVideoWriter ~1358) remain device-UNVERIFIED.
Stage order correct: mask/background per clip → transition blend →
grade → overlays deferred (builder needsCustomCompositor,
MvmtCompositorModule.swift:1476).

Still present from QA: P1-1 live Vision full-res in startRequest
(Transitions.swift personMask, .balanced, shared stateful request,
1/30 bucket at 60fps); P1-2 synchronous zero-tolerance
copyCGImage on render thread (PersonMaskEngine.swift:1492-1532);
P1-5 no coverage check — all-zero matte = person vanishes, no
empty-room guard found; P1-7 no duration/sample cap on precompute.

## Posters / stencil / cartoon / loops / bundled assets

- **Artwork DOES reach native for the 3 graphic posters**:
  require() → expo-asset resolve → payload `uri`
  (src/lib/backgrounds.ts:78-104, bundledBackgroundUriSync,
  backgroundRequestForTake) → native still plate; title now
  suppressed over uri artwork (Transitions.swift backgroundImage
  plateFromUri). Version-bump rebuild wired in editor+export.
- **Cartoon locations: ABSENT at snapshot.** 16 entries + panel row
  existed ~09:35 UTC; by 09:48 `CARTOON` grep over src/ is empty
  and ALL_POSTER_BACKGROUNDS = gradient+graphic only
  (backgrounds.ts:106-109). Stored `cartoon-*` posterIds now
  sanitize to None — silent config loss. Assets still on disk
  (assets/backgrounds/cartoon-locations/, 3.5MB, unreferenced).
- **Animated loops: no catalog entry carries `video:`** (grep = 0).
  ~100MB of loop/ambient/poster art on disk (ambient 44M, long 32M,
  posters 13M, poster-art 12M) is unreferenced → not bundled.
  Native loop plumbing exists (extension routing, bucket-exact
  wrap, Transitions.swift:855-870, 985-1035) but is unreachable
  from the picker. `loopSpeed` is sent by JS
  (backgrounds.ts:376-381) but has no field in
  modules/mvmt-compositor/src/index.ts or Swift — dropped at bridge.
- **Beat pulse inert**: panel exposes Beat pulse + amount
  (BackgroundPanel.tsx:453) but JS never sends `bpm`
  (only index.ts:81 declares it); native requires bpm>20.
  Toggle does nothing. Same class: `prepareBundledBackgroundAssets`
  has zero callers — first selection renders gradient until async
  resolve lands; export pressed in that window (or after a failed
  resolve) silently exports the gradient, no gate like masks.
- **Stencil/duotone/silhouette**: real. TS math tested (7/7),
  Swift kernel mirrors it, synthesised colour = no chroma bleed by
  construction (PosterStencil.swift), per-side renderer/refiner.
  Kernel-compile failure silently falls back to normal person
  (Transitions.swift:630) — acceptable degradation, unreported.
- Moving poster drift/parallax/counter-drift/grain-sweep are pure
  functions of plate clock (Transitions.swift:725-745, 880-960) —
  deterministic, preview==export by construction. Video plates
  sample at 10fps buckets with synchronous decode — visible
  stepping vs 60fps person, hitch on bucket change.

## Transitions

- All 32 catalog ids have Swift kinds (Transitions.swift:204-241;
  15 creative in TransitionCreative.swift:50-65) and styleKind
  routes to GPU (gpuKind, Transitions.swift:308-324); legacy
  dip/crossfade keep ramps unless background/continuity forces GPU.
  Total-length invariant + determinism are test-proven JS-side
  (26/26 incl. half-open windows, no frame in two transitions).
  Native randomness is seeded hash only (hash01, splitmix64) — no
  wall clock found.
- **kernelStatus is dishonest in reverse**: JS marks 30/32
  'designed' (transitions.ts:245, only dip/cross-dissolve shipped
  :260,269) and its header says gate the picker on it (:10-15),
  yet inspector exposes all 32 (TransitionInspector.tsx:272) and
  Auto rotates 8 kinds incl. glitch/beat-drop-zoom (edl.ts:407-416).
  Kernels exist, so picture isn't fake — but the status field, the
  header, transitionAuto's shipped-only pool (transitionAuto.ts:26)
  and the picker all contradict each other. Nobody can tell from
  code what's QA-passed.
- **Catalog params are inert**: ~37 param specs; native reads only
  dip `color` (Transitions.swift:1241, paramNumber never called).
  Inspector doesn't expose params (duration/intensity/direction
  only), so this is spec debt, not a lying slider — except
  dip-to-white is unreachable from UI. Direction is read for
  slide/push/wipe/whip/occlusion; intensity generic.
- **Two Auto systems**: planAutoTransitions (transitionAuto.ts,
  dip/crossfade default) has zero app callers; live Auto is
  edl.resolvedTransitionKind hashing segmentId+takeId, ignoring
  stored seed — reshuffle mints new segment ids, so Auto picks can
  change under the user. Deterministic per EDL, not per boundary.
- Background continuity: shared-plate path + jump-cut plate swap
  present (Transitions.swift:1090-1125); continuityIdentity
  comparison — plate clock composition-based, no restart seam by
  construction (device UNVERIFIED). Timeline markers: width =
  duration, drag-resize/scrub, a11y actions (TimelineStrip.tsx:261+).
- Freeze-pad extension when no handle footage (builder ~1610):
  effect plays over a frozen slice — silent degradation, by design
  but unreported in UI.

## Aspect/framing

- Canvas math tested (10/10); person transform single-application
  is correctly guarded (builder identity when background present,
  MvmtCompositorModule.swift:1665-1675; stage applies to
  subject+mask). Guides preview-only, never burned in.
- **21:9 self-contradiction**: EXPORT_CANVAS 2560×1080
  (framing.ts:134) has ratio 2.370 vs 21/9=2.333 — 1.59% off,
  exceeding Swift's 1% repair tolerance (AspectFraming.swift
  canvasSize), so native silently repairs to ~2540×1088. Claimed
  exact resolution never renders; test asserts the wrong canvas
  (tests/framing.test.cjs:80).
- Masked clip with failed mask renders raw frame WITHOUT person
  placement (builder identity + stage raw fallback) — subject
  jumps when mask appears. Guides only render while Frame panel
  open (editor.tsx:1760) regardless of showGuides toggle.
- Non-9:16 pins exact canvas (4K take conforms down); 9:16 High
  keeps take canvas — documented, but "High" quality meaning
  flips by aspect.

## Motion

- Shared springs with ReduceMotion.System (motion.tsx:25-58),
  press drops scale under Reduce Motion; ShuffleSettle deal
  (40ms stagger cap 14, rotateX/translate, musicMotion.tsx:61-98)
  lands instantly under Reduce Motion; PanelAccordion height spring
  + reduced-motion instant (editor.tsx:279-330). Transform/opacity
  only. Honest non-goals documented (no assumed-BPM pulse).
- Gaps: tab layout hand-rolls a spring without ReduceMotion
  ((tabs)/_layout.tsx:58, though it reads the setting elsewhere);
  accordion frozen close-content stays in a11y tree
  (pointerEvents none only); ShuffleSettle effect deps include
  index, so reorder without settleKey change re-deals moved clips.

## Defects

### P0
None found at snapshot.

### P1
1. Continuity/occlusion masks: no prepare, no export gate — silent
   live-Vision parity/perf hole (export.tsx:660 gate is
   background-only; personMasks.ts triggers background-only).
2. Cartoon locations absent; stored cartoon-* configs sanitize to
   None (backgrounds.ts:106-109). Animated loops unreachable: zero
   `video:` catalog entries; loopSpeed dropped at bridge.
3. Beat pulse toggle inert — bpm never sent (BackgroundPanel.tsx:453
   vs backgrounds.ts payload).
4. Bundled-artwork export race: no prepare call, no export gate —
   gradient can silently export instead of artwork.
5. kernelStatus/picker/Auto contradiction (transitions.ts:10-15,
   245 vs TransitionInspector.tsx:272, edl.ts:407).
6. No-person coverage guard missing — zero matte erases person
   (PersonMaskEngine.swift, Transitions.swift personMask).
7. Live Vision + synchronous mask/video decode on render thread;
   double refinedAlpha in continuity (perf, device UNVERIFIED).

### P2
- 21:9 canvas repaired by native to ~2540×1088 (framing.ts:134 vs
  AspectFraming.swift canvasSize 1% rule).
- Catalog transition params inert; dip-to-white UI-unreachable.
- Auto pick unstable across reshuffle (segment-id hash, seed unused);
  planAutoTransitions dead code with different pool.
- Poster title cache keyed by width only — wrong Y after aspect
  change at same width (Transitions.swift posterTitleImage).
- Person placement drops on mask failure (subject jump); guides
  toggle inert outside Frame panel.
- Precompute unbounded for long imports; HEVC mask range metadata
  absent; background-media orphan cleanup (per QA P1-7/P1-8, not
  re-verified fixed).
- ShuffleSettle re-deal on index change; accordion a11y residue;
  tab spring without ReduceMotion config.

### P3
- Dead/duplicate masking renderer in PersonMaskEngine (per QA P3);
  stale comments (edl.ts transition fallback comment, backgrounds
  header scope vs catalog); ~100MB unreferenced background assets
  in repo; tsc too slow to verify in 240s.

## Fixes applied (masking residual P1s, 2026-12-24)

Swift not compilable here — native changes are code-reviewed only,
device verdict pending. JS: `test:transitions` 29/29 (incl. new
gate-set test), scoped eslint clean on touched files, scoped tsc
clean on edl.ts+personMasks.ts (whole-tree tsc not run).

- **P1-1 continuity/occlusion gate hole — FIXED.** New pure
  `maskRequiredTakeIds(clips)` (src/lib/edl.ts) mirrors the native
  stage: background clips need their own mask; a boundary window
  with a masked background mode (continuity/person-only/
  background-only/background-cut) or masked kind (occlusion-wipe/
  location-jump-cut) needs BOTH sides, background or not. A masked
  mode on a hard cut (no window) is inert natively and gates
  nothing. Editor prepares that set on any cut change
  (`preparePersonMasksForTakeIds`, deduped/queued), shows a
  non-blocking "Preparing person masks — N%" chip over the preview
  while preparing (interim live matte is labelled, not passed off
  as final), and the preview key carries mask-ready state so the
  preview rebuilds onto the precomputed matte when ready. Export
  gate now waits on the same set (was background-only) and stops
  with a visible error on failure. Native per-side needsMask now
  matches: a background forces only its own side's mask.
- **P1-6 no-person coverage guard — FIXED.** Bake stores per-frame
  matte coverage in index.json (stride-sampled mean alpha, measured
  where bytes already are; older caches measured from decoded
  frames). Stage guard: current coverage <0.003 AND ±0.2s-smoothed
  <0.006 → mask treated as absent, clip degrades to the unmasked
  frame (background: raw frame; split: opaque foreground; occlusion:
  plain wipe) — never falls through to live Vision when a cache
  exists. Decision is a pure function of source time (smoothing =
  hysteresis, no scrub-direction flicker, preview==export). Live
  interim path: coverage measured on the Vision buffer, hysteresis
  band 0.003 unmask / 0.012 re-mask per take (preview-only state;
  export gates on precomputed, so parity unaffected).
- **P1-7 perf — REDUCED, device UNVERIFIED.** (a) Continuity split
  foreground reuses the composite's refined alpha
  (`MaskEdgeRefiner.compositeWithAlpha`) — the second ~25-pass
  refinedAlpha on identical inputs is gone. (b) Live Vision
  negative results are cached per source bucket — an empty room no
  longer re-runs full-res Vision every frame. (c) Mask-video decode
  tolerance 0 → just under half a baked frame (only the requested
  frame can qualify; same frame returned, no zero-tolerance seek on
  the render thread). (d) Per-side needsMask (above) stops mask
  computation on the background-less side of plain transitions.
  NOT done: live Vision still runs at source resolution on a cache
  miss (downscaling its input risks matte quality — needs device
  A/B before claiming no regression).
