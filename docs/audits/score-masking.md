# QA score — masking (AI isolation / matte cache / edge / temporal / poster speed / person effects / aspect)

Independent QA (scorer did not implement masking). **Read-only: no app
code edited; this doc is the only write.**
**Snapshot:** 2026-12-24 ~11:15 UTC, HEAD `7031129`, tree dirty
(~150 paths) and **moving during the audit** — between 10:49 and
11:15 UTC the recipe flipped `balanced → auto` end-to-end,
`fineDetail` got wired in the stage, `tests/matte-cache.test.cjs`
landed, and person-effect layering (`renderLayers`) appeared in
JS/bridge. Scores bind to the ~11:15 tree; re-score on a settled
tree + device (SCOREBOARD §4.7). Headline claims were re-grepped
at 11:15 before writing.

**Bar (SCOREBOARD §1–2):** PASS = overall ≥9.0, no axis <8.0, zero
P0/P1, evidence at tier. Evidence held: code audit + node tests on
prebuilt bundles (no tsc rebuild — read-only; bundles lag source by
minutes, see Tests). No device, no simulator, no Swift compiler, no
CI run for this tree. **Cap: every axis ≤7.9; all picture claims
UNVERIFIED.** Verdict: **ITERATE / UNVERIFIED — cannot PASS.**
Open: **0 proven P0, 9 P1** (below), plus P2/P3. The old
person-masking-qa count (5 P0 / 9 P1) is superseded: all 5 P0s are
fixed in-tree (takeId sent, live-cache key, export gate + pin,
per-side filter slots, core-nil legacy fallback) and most P1s are
closed or narrowed — the list below is the recount.

## Scores (0–10, capped ≤7.9)

| Area | Fidelity | Visual | Perf | Stability | Overall |
|---|---|---|---|---|---|
| AI isolation (segmentation ladder) | 7.5 | 6.5 | 6.0 | 7.0 | **6.8** |
| Matte cache (precompute/provider/prune) | 7.9 | 7.0 | 6.0 | 7.5 | **7.1** |
| Edge quality (refiner + Edge slider) | 7.5 | 6.5 | 5.5 | 7.0 | **6.6** |
| Temporal stability (EMA/flow/midpoints) | 7.5 | 6.0 | 6.5 | 7.0 | **6.8** |
| Poster speed (loop + shader clocks) | 7.0 | 6.0 | 7.0 | 7.5 | **6.9** |
| Person effects (10 modes + layers) | 7.0 | 6.5 | 6.5 | 6.5 | **6.6** |
| Aspect (canvas/placement/plate variant) | 7.5 | 6.5 | 7.0 | 7.5 | **7.1** |
| **Masking item (F06–F09)** | **7.4** | **6.5** | **6.4** | **7.1** | **6.9** |

Visual = construction-derived, not seen pixels. Perf is
budget-arithmetic, not measured fps.

## What is actually wired (11:15 tree)

- **AI isolation:** recipe single source `PERSON_MASK_RECIPE`
  (`src/lib/matteCache.ts:36` quality `'auto'`, 15fps, 540 short
  edge, 600MB ceiling), mirrored natively
  (`PersonMaskEngine.defaultQuality = "auto"`), emitted explicitly
  per masked clip (`backgrounds.ts` maskFps/maskQuality), bridge
  type includes `'auto'`. Ladder: iOS 17+ instance-mask union
  (≤4 people; 4 → max with semantic `.accurate`; 0 → semantic
  verify, authoritative-empty zero matte), pre-17 semantic
  `.accurate`, revisions pinned, raw-buffer orientation `.up` so
  the matte rides the same `ciTransform` as the frame.
  `segmentationSources` counts land in the index. Live interim =
  semantic `.fast`, preview-only (export gates on the cache).
- **Matte cache:** key = takeId + path + size + mtime + every baked
  constant folded into `Recipe.keyPart`; index-last commit,
  manifest+mask-duration validation on prepare (corrupt cache
  recomputes), LRU prune protecting in-flight / export-pinned /
  live-provider entries, export pin/lease with visible failure,
  priority queue (visible/export jump queued, running never
  preempted), no stale-ready shortcut in `ensurePersonMasks`,
  provider LRU frame cache (6), cut-frame snap, sample-phase
  correction, baked coverage + smoothed no-person guard that
  degrades to the raw frame and never falls through to live.
- **Edge:** levels + core/soft split, guided snap (band-only),
  choke/feather from the one Edge slider, despill before light
  wrap, premultiplied blend, per-side refiners, sparse Edge-detail
  overrides, `fineDetail` radii now gated on cached HQ matte
  (`Transitions.swift:1207`) for both normal and person-effect
  paths. Adaptive preview tier sheds passes preview-only.
- **Temporal:** 15fps samples → dropout repair (incl. held frames)
  → median-of-3 → bidirectional motion-compensated EMA
  (0.35 still / 0.85 fast / 0.75 no-flow / 0.95 disagreement),
  cut reset measured against warped history, flow-warped midpoints
  baked to 30fps weighted by FB consistency, provider dissolve
  between baked frames, snap across baked cuts. Mask time =
  take-local source time everywhere (trim/speed/shuffle/repeat).
- **Poster speed:** one effective speed (0.25–2, beat-sync
  quantized) rides `loopSpeed` + `poster.speed`; loop plates read
  the composition clock, bucket-exact wrap; animate-off freezes
  loop plates on the still frame in both homes; ambient loops
  unaffected by poster controls.
- **Person effects:** 10 modes through the single translator
  `personRenderPayload` (picker promise wins: filmed subject for
  neon/splatter, paper halftone, exact palette, exact echo),
  light-matched subject into the stencil stage, picker gated on a
  background being set, tiles labelled approximations.
  `renderLayers` stack exists in JS/bridge (see P1-7).
- **Aspect:** exact canvases 9:16/16:9/4:5/1:1/21:9, stale-ratio
  repair preserving pixel count, tier canvases pass through,
  person placement applied exactly once (stage for masked, builder
  for unmasked), wide aspects take the horizontal ambient variant,
  default 9:16 request byte-identical (test-pinned).

## P1 — open (9)

- **P1-1 Flow direction unverified (temporal).** `flowSign` /
  `flowSignY` = +1 by reading Apple's convention
  (`PersonMaskEngine.swift` header). If either sign is wrong on
  device, every midpoint and EMA warp trails the wrong way —
  ghosting on exactly the fast-hand/loc motion the bake exists
  for, baked into the cache. Nothing in-tree can settle this;
  one device clip (fast arm wave + vertical jump) decides it.
  Until then temporal Visual is capped by construction.
- **P1-2 Live interim is synchronous, stateful, order-dependent
  (isolation/perf).** While preparing, preview runs `.fast`
  segmentation on the full-res source buffer inside `startRequest`
  (`Transitions.swift:1513`), one shared stateful request across
  clips/scrub directions, 1/30s cache bucket at 60fps preview,
  and `liveMaskTrustedByTake` hysteresis mutated by playback
  history — the same frame can mask or not depending on how you
  scrubbed to it. Export is gated so parity of the file is safe;
  preview judder + flicker-while-preparing is the cost. Downscale
  the live input and make the guard a pure function of source
  time (as the cached path already is).
- **P1-3 Precompute cost unbounded (cache/perf).** No duration or
  sample cap (`targetSamples = duration × fps`,
  `PersonMaskEngine.swift:779`): a 10-min import = 9000 samples ×
  (instance/accurate segmentation on a full-res BGRA reader output
  — no scaled reader settings — + 2 flow passes + scalar CPU
  stabilization), temp flow blobs ~470MB per 60s of 9:16 take
  (`matteTempFlowBytes`), sweep-before-compute so one take can
  blow past the 600MB ceiling, thermal pause holds the
  one-at-a-time gate indefinitely (cancellable, but queued takes
  starve with no timeout). Cap samples/duration or sample only
  used EDL ranges; request scaled reader output.
- **P1-4 Edge pipeline perf unproven; preview tier breaks parity
  by design (edge).** ~25 full-canvas passes per masked clip per
  frame (×2 in transitions), no subject-bbox crop, guided upscale
  still dead in the integrated path (mask arrives canvas-sized;
  snap is bilinear + guided filter, not CIEdgePreserveUpsample).
  Adaptive tier `saver` drops guided/despill/wrap in preview only
  (`AdaptivePreviewQuality.swift:87`) — under thermal pressure the
  preview fringe the user tunes Edge against is not the export
  fringe. Acceptable trade, but it is a parity break and must be
  labelled in UI or bounded to resolution-only shedding.
- **P1-5 HEVC matte range/quantization unverified (cache/edge).**
  Mask writer sets codec/size/bitrate/keyframes only — no
  color/range metadata (`PersonMaskEngine.swift` MaskVideoWriter).
  Limited-range round-trip + ~0.11bpp quantization around hair is
  mostly absorbed by levels (0.05/0.88 fine-detail), but solid
  core (interior alpha exactly 1, exterior 0) has never been
  measured on device. One frame-grab test settles it.
- **P1-6 Poster plate stepping + assumed tempo (poster speed).**
  Loop plates sample on a 0.1s bucket: 10fps plate motion at 1x,
  2.5fps holds at 0.25x, against a 30/60fps person — visible
  stepping on slow speeds. Beat-sync quantizes to an assumed
  120 BPM (labelled in panel, `ASSUMED_BEAT_BPM`) — false sync
  for any real song tempo. Still-poster shader clock is
  clip-local unless continuity is on, so phase/bloom restart at
  hard cuts while loop plates don't.
- **P1-7 `renderLayers` has no native side (person effects).**
  JS emits `{renderLayers}` for a real stack and omits `render`
  (`posterStencil.ts` personEffectPayload); no Swift record reads
  `renderLayers` (grep: zero hits in `ios/*.swift`), so a stacked
  effect renders as Natural, silently, in preview and export.
  No UI creates layers yet, so today it is latent — but stored/
  imported stacks and the first layer UI will hit it. Land the
  native chain or emit the bottom layer as `render` until it does.
- **P1-8 Bridge-contract test red on this tree (stability).**
  `tests/poster-stencil.test.cjs` bridge-contract case asserts the
  literal string `personRenderPayload(bg.render)` in
  backgrounds.ts; the wiring moved to
  `personEffectPayload(effects…)` (translator still single-point,
  verified by reading) so the suite fails 22/23. The seam is
  fine; the guard that exists to prove it is brittle and red —
  exactly when layering (P1-7) makes the guard matter.
- **P1-9 Aspect placement floor (aspect).** Portrait take into
  16:9/21:9 aspect-fills first (head/feet crop) and
  `personScale` floors at 0.5, which may not recover full body
  in 21:9; edge radii scale by canvasWidth/1080, which matches
  person magnification for portrait sources but under-chokes a
  landscape source filled into 9:16 (person magnified 1.78×,
  radii ×1). Both need a device framing pass per aspect.

## P2 / P3

- P2: provider decode is synchronous exact-frame
  `copyCGImage` under a lock on the render thread (tolerance
  improved, still a seek per new baked frame; no sequential
  reader/prefetch) — scrub hitches possible at 60fps.
- P2: cache key includes absolute path — sandbox UUID change
  orphans caches (prune reclaims; backup-excluded).
- P2: `invalidate(takeId)` prefix match is now `clean + "--"`
  (old collision fixed); provider invalidation still skipped when
  no directory matched.
- P2: picker tiles are whole-frame approximations (labelled in
  code, not to the user); halftone/splatter pattern is
  frame-anchored, so it crawls against a moving subject.
- P2: light match is a fixed lift/desaturate, not a plate match;
  slider name overpromises (CompositeMatch colour gains now sit
  beside it — two controls, overlapping promise).
- P3: dead second masking implementation in PersonMaskEngine
  (own renderer/compositor) + ExtraStylesMasks still in tree;
  docs/comments referencing a not-yet-landed audit
  (`ai-isolation-segmentation.md` absent at snapshot;
  `ai-isolation-matte-cache.md` landed minutes after).

## Tests (prebuilt bundles, no rebuild — read-only)

- mask-edge + mask-temporal + loop-speed + framing: **37/37 pass**
  (bundles minutes behind source; mask-edge bundle newer than its
  source at run time).
- edl: **64/64 pass** (includes takeId + aspect byte-identical +
  masked-placement cases).
- poster-stencil: **22/23** — bridge-contract string assert red
  (P1-8); payload/mode/clamp cases pass.
- matte-cache: **not counted** — prebuilt bundle predates the
  `auto` flip (expects `balanced`); source test + source agree on
  `auto`. Needs `npm run test:matte-cache` rebuild on a settled
  tree.
- No Swift compile, no CI, no device frames: every native claim
  above is code-read, not executed.

## Exact device checks needed

1. CI Swift build green, then sideload. Background on a take:
   preparing chip → ready; preview switches live→HQ matte once,
   no flicker loop; export with cold cache waits, labelled.
2. Flow sign: fast arm wave + vertical jump over a busy plate —
   midpoints attach to the limb, no trailing ghost (P1-1).
3. Edge zoom 200%: locs/hair, hands, dark hoodie/dark room,
   white shirt/bright window at Edge −2/0/+2; interior solid
   (no plate fade-through), no old-room rim (P1-5).
4. Empty room + second person entering + person leaving:
   raw-frame degrade, union matte, no vanishing/ghost.
5. Temporal: 10s locked-off (boil), dance motion (crawl/ghost),
   scene-cut import (snap, no dissolved person), 24fps import
   (phase correction), slow-mo 0.25x segment (provider dissolve).
6. Poster speed 0.25/0.5/1/1.5/2 + beat-sync on loop and still
   posters across hard cuts: stepping, phase restart, wrap seam.
7. Person effects: all 10 modes preview vs export frame-grab;
   every swatch/slider visibly moves preview.
8. Aspect sweep 9:16/16:9/4:5/1:1/21:9 with mask + placement +
   fit/fill: crop recovery, plate variant, edge width.
9. Perf: preview fps + thermals 2min masked 1080×1920, export
   time 4K60, prepare time for 30s and 3min takes, scrub across
   cuts (provider seeks).
10. Failure: kill app mid-prepare, relaunch; delete take/project
    (cache + background file reclaimed); corrupt mask.mov
    (recompute, not ready-forever).
