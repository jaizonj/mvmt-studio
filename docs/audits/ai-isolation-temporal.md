# AI Isolation — Temporal Consistency Audit + Improvements

Date: 2026-12-24. Scope: `PersonMaskEngine.swift` precompute pipeline
(dropout repair → median-of-3 → bidirectional motion-compensated EMA →
optical-flow midpoints at 30fps → HEVC mask cache keyed by take-local
source time), its provider, and mask time mapping through
trim/speed/shuffle/transitions. AI isolation is local only (Vision
on-device, precompute per take) — nothing here adds a network path.
Decision logic is mirrored + unit-tested in `src/lib/maskTemporal.ts`
(`npm run test:mask-temporal`, 10/10); Swift is pattern-consistent,
**not compilable on this machine** — device verdict pending.
Recipe bumped **v3 → v4**: existing mask caches miss and re-precompute
once per take (progress UI + export gate already handle that).

## Flicker sources found (ranked) and what changed

### P0 — Cut reset fired on ordinary fast motion
Reset compared the current mask against the **unwarped** EMA state
(`meanAbsDiff(median, state) > 28`) plus a >30% raw-area jump. A fast
dance move displaces the silhouette enough to exceed 28 mean-abs-diff
on its own, so the EMA reset to α=1 exactly when smoothing mattered
most, in bursts — boil that comes and goes with choreography. The
area-jump rule also double-fired around a dropout (area collapses,
then returns: two resets).
**Fix:** cut detection against the **warped** history
(`isSceneCut`): warped diff > 28, or diff > 14 with a hard area jump
(entrance/exit), or diff > 12 with mean forward-backward flow error
> 6px (flow garbage everywhere = cut signature). Areas are
dropout-effective. Fast motion with a good warp now has small
residual diff and never resets.

### P0 — Flow failure was indistinguishable from a static shot
A failed `computeFlow` was stored as a zero field. Downstream that
read as "no motion": EMA α=0.35 with identity warp (strong ghosting
on fast edges) and midpoint = plain alpha blend (double edge). The
α=0.6 no-flow fallback in `warpEMA` was unreachable.
**Fix:** per-interval flow **validity** is tracked through precompute
(duplicate slots after a decode gap and tail padding are invalid, not
static). Invalid flow → no warp, α=0.75 (lean on current frame);
midpoint gives a missing side zero weight.

### P1 — Midpoint ghosting at occlusion boundaries (15Hz flicker)
Midpoints were a plain 50/50 average of forward/backward warps. Where
one warp is wrong (hand crossing face, hair whip), the wrong edge
survived at half strength in every midpoint frame but not in sample
frames — alternating-frame flicker baked into the 30fps sequence.
**Fix:** confidence-weighted midpoint. Per-cell forward-backward
consistency error for both directions; weight sharpens toward the
consistent warp in proportion to warp disagreement
(`midpointForwardWeight`). Agreeing warps are unaffected.

### P1 — Bidirectional average halved one-sided ghosts
Forward EMA lags, backward EMA leads; averaging them put both edges
in at half strength wherever flow was imperfect.
**Fix:** median of (forward EMA, backward EMA, current median mask)
per pixel — a one-sided ghost loses to the other two estimates;
agreed edges pass through undiluted.

### P1 — In-take scene cuts baked a ghost person
EMA reset handled sample frames, but the midpoint between pre- and
post-cut samples was still a warped blend of two shots, and the
provider's dissolve spread it further.
**Fix:** cut intervals are recorded during stabilization; the
midpoint bakes the post-cut side, the baked frame index is stored in
`index.json` (`cutFrames`), and the provider **snaps** to the nearer
side across a cut interval instead of dissolving. Cut lands at most
half a sample (~33ms) early. Shuffle segment boundaries never had
this problem: each segment stages independently, no cross-segment
smoothing exists to remove.

### P1 — Dropout repair too narrow
Only area < 25% of the immediate-neighbour floor repaired. Partial
dropouts (arm/torso hole, area −50%) passed through; two consecutive
dropouts saw a collapsed neighbour and passed; segmentation-failure
frames held the previous mask with fabricated area and were never
repaired, then jumped.
**Fix:** `classifyDropouts` — reference area per side is the max of
the two nearest samples (two-sample dropouts still see the person on
both sides; genuine entrance/exit/crouch stays sustained on one side
and is untouched), threshold 50% of reference, floor 1% of frame.
Held frames are always dropouts. Repair borrows the nearest healthy
neighbours within 4 samples; dropout neighbours are excluded from
the median window.

### P2 — EMA alpha block crawl
Flow is half mask resolution and was sampled nearest-cell, so warp
and α jumped in 2px blocks at cell boundaries along motion edges.
**Fix:** bilinear flow sampling in `flowAt`.
Alpha curve itself (0.35 still → 0.85 at 20px/sample, smoothstep) was
kept; added confidence term: where warped history disagrees with the
median-filtered current mask by >0.45, α rises toward 0.95
(occlusion reveal / hair whip ghost suppression). Median-of-3 runs
first, so large disagreement is sustained change, not boil.

### P2 — Sample-phase mask lead on non-multiple source fps
Sampling picks the first frame at/after each 15fps grid time. For
30/60fps capture that is exact; for 24/25fps imports every sample is
systematically up to one source frame late vs its nominal time — a
baked mask lead of ~10–20ms, plus jitter.
**Fix:** measured mean phase (actual pts − grid, capped) stored as
`samplePhaseSeconds`; provider (and its coverage guard, same
bracketing) subtracts it. Aligned capture measures ~0, untouched.
Residual per-sample jitter remains (nearest-frame lookahead would
halve it; deferred — decode-loop restructure, device-check first).

### P2 — HEVC edge pumping
~0.055 bits/px/frame (≈0.86Mbps at 540×960×30) starves on fast
motion; edge sharpness pulses at the 1s keyframe cadence — crawl the
EMA cannot fix, applied after it.
**Fix:** 0.11 bits/px/frame, cap 4Mbps. Masks are mostly flat, so
easy takes stay far under; worst case ~6MB per 30s take vs ~3MB.

### P2 — Provider LRU evicted hot frames
Cache hits did not update eviction order; scrubbing a loop could
re-decode the frames being shown. Hits now touch the order.

## Time-mapping verification (speed / trim / shuffle / transitions)

Invariant holds by construction and was re-traced end to end:
`maskTime = sourceStartSeconds + (compositionTime − clipStartSeconds)
× speed` (`PersonMaskEngine.sourceTime`, unit-tested mirror
`maskSourceTime`), where the builder folds trim+sync into
`sourceStartSeconds` (clamped start) and sanitizes speed to
0.25–2 (`MvmtCompositorModule` segment build; JS `segmentSpeed`).
- **Trim:** sub-range of take → sub-range of baked masks. Exact.
- **Speed:** constant per segment (tempo-ramp transition is visual
  only; no within-segment speed ramp exists to break the linear
  formula). At 0.25× the provider dissolve spans 4 output frames
  between baked masks 33ms apart in source time — edge travel is
  small, reads as motion blur; at 2× it steps over baked frames,
  fraction still interpolates. No drift at any speed.
- **Shuffle/repeat/stutter:** each segment maps independently;
  repeated source ranges read identical mattes. No smoothing across
  segment boundaries (correct — a cut is a cut).
- **Transition windows, both sides:** outgoing tail extension and
  incoming head are staged independently with their own descriptors;
  the formula extrapolates correctly into pre-roll (head) and tail
  (extension) because both tracks are time-aligned with the segment
  they extend (head clamp algebra verified: shifted head start +
  source offset cancel exactly).
- **Known exception — freeze-pad extension:** when the outgoing take
  ends at the boundary, video freeze-stretches its last ≤40ms slice
  over the transition half-window while mask time keeps advancing
  and clamps to the last baked frame. Mask can lead the frozen body
  by up to ~40ms of motion during that window. Bounded, only when
  no tail footage exists; fixing needs the descriptor to carry the
  freeze mapping — deferred, device-check visibility first.
- **Provider clamps:** source time outside the baked range holds the
  first/last matte (extension past take end) rather than failing.

## Chroma matte temporal smoothing — not applicable, with a caveat
There is no chroma-key matte in the app. The chroma-adjacent stages
are despill/unmix and light wrap in `MaskEdgeQuality.swift`, plus the
guided edge snap — all per-frame and stateless by design (preview ==
export, scrub-deterministic). They cannot add temporal state, but
they can still *show* flicker: the guided snap follows per-frame
foreground noise (low light) and despill colour estimates wobble
with the ring sample. Temporal smoothing there would need
precomputed per-frame parameters to stay deterministic; do not add
render-thread EMA state (scrub direction would change the matte).
Device-check low-light edge crawl first; if present, the cheap lever
is guided-filter eps, not state.

## Remaining risks / honest limits
- **Live fallback flicker:** while a take's cache prepares, preview
  uses per-frame live Vision (no temporal smoothing, 1/30s bucket —
  at 0.25× the matte steps at 7.5Hz), then pops to the stabilized
  matte when ready. Export already gates on preparation, so exports
  never ship the live matte. Preview pop is a UX call, not fixed here.
- **Median-of-3 erases thin fast structures** (fingers, single locs
  moving > their width per sample): they can vanish in sample frames
  and reappear in midpoints. Confidence weighting reduces but does
  not eliminate this. 30fps sampling (accurate tier) is the remedy.
- **Flow sign conventions** (`flowSign`/`flowSignY`) still await
  device confirmation; FB-consistency weighting is sign-agnostic,
  warp direction is not. A wrong sign now also shows as high FB
  error → midpoints lean on one side; check warp direction first on
  device before tuning thresholds.
- **Thresholds are reasoned, not measured.** Cut diffs (28/14/12),
  FB error 6px, dropout 50%, disagreement 0.45 need device footage
  to confirm no spurious resets (boil bursts) or missed cuts.
- **Quantized flow:** Int8 mask-px displacements; sub-pixel motion
  rounds to 0/1px and can jitter ±1 mask px (2 output px) on slow
  pans. Bilinear sampling softens cell boundaries, not quantization.
- **HEVC range/quantization:** BGRA→YUV420 conversion and P-frame
  deadzone can make slow edge motion stick-then-jump. Bitrate raise
  mitigates; verify alpha values survive (0 stays 0, 255 stays 255)
  on device.
- Long dropout runs (>4 samples, ~267ms) repair from one side or not
  at all; sustained Vision failure still blinks the performer out
  (coverage guard degrades to unmasked rather than a hole).

## Device-only verification (Jaizon's iPhone, fresh build)
Recipe v4 re-precomputes masks once per take — expect the preparing
state again on first background use per take.
1. **Fast dance** (full-body, hands crossing face): no boil bursts on
   direction changes, no half-strength ghost hand in alternate
   frames; step frame-by-frame in export.
2. **Hair/loc whip:** strands stay attached, no trailing ghost
   silhouette; thin strands may still drop for a frame (known limit).
3. **Occlusion:** hand/arm crossing torso and face, another person
   crossing — matte recovers within ~2 frames, no smeared hole.
4. **Low light / dark clothing on dark room:** edge crawl check
   (guided snap + despill wobble vs mask boil — compare with Edge
   slider at −2: if crawl persists, it is the guide, not the mask).
5. **In-take cut** (imported clip with a hard cut, background on):
   no ghost person on the cut frame; cut may land ~1 frame early.
6. **Speed:** same segment at 0.25× and 2× with background — matte
   glued to body, no stepping at 0.25×, no lag at 2×.
7. **Transition both sides:** crossfade/dip between two background
   clips at different speeds — both mattes track through the window,
   including a clip that ends exactly at the boundary (freeze-pad).
8. **24/25fps import** with background: matte neither leads nor lags
   a fast hand (sample-phase correction).
9. **Still subject, busy background:** edge boil check at 200% —
   the α=0.35 + bidirectional median case.
10. **Preview == export:** same frame grabbed from both, matte edge
    identical (precompute parity by construction; confirm no live-
    fallback frame sneaks into export — gate should prevent it).
