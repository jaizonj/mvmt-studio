# Person Mask Temporal Stability — Research & Design

Date: 2026-12-24. Read-only research, no code edited. Builds on
`docs/audits/person-masking-research.md` (precompute per take, Vision
`.accurate`/`.balanced`, composite in custom compositor) and inspection of
`modules/mvmt-compositor/ios/ExtraStylesMasks.swift` (327 lines, to be
salvaged/generalized before Extra FX deletion) and `src/lib/edl.ts` time
mapping. Line numbers approximate — tree is under active swarm edit.

## TL;DR — recommended recipe

1. **Sample masks at 15fps** (every other frame of a 30fps EDL grid;
   every 4th of 60fps capture) at **540×960**, Vision `.balanced`
   (`.accurate` only if device benchmark proves ≤~35ms/frame — see §2).
2. **Stabilize at precompute, not at render:** bidirectional EMA
   (forward + backward pass, averaged) with motion-adaptive α, stored
   into the cache. Preview and export read identical stabilized masks —
   parity by construction, zero render-time cost.
3. **Interpolate between samples with optical-flow warping**
   (`VNGenerateOpticalFlowRequest`, computed at precompute between
   adjacent samples, flow fields cached alongside masks) — *not* linear
   alpha blend, which is exactly what makes the current 2fps engine smear.
   Fallback if flow fails: smoothstep alpha blend.
4. **Mask time = take-local source time**, derived from the same EDL
   formula that places the video frame (§5). Never timeline time, never
   song time. Speed/trim/shuffle/repeat then work for free.
5. **Storage:** one file per take, HEVC-encoded grayscale mask video
   (or raw L8 blob + zstd). ~1–3 MB per 30s take vs ~8–15 MB of PNGs.
6. **Precompute UX:** progress tied to frames done, cancellable,
   backgroundable, cache-hit instant, unmasked preview with
   "Preparing background…" until ready. Never block editing.

Expected result: edge boil mostly gone on locked-off/moderate motion;
fast hand/loc motion stays attached to the body instead of trailing a
ghost. Not "perfect" — see honest limits §8.

---

## 1. Why masks flicker (failure taxonomy)

Per-frame independent segmentation has no temporal memory, so:

- **Edge boil:** boundary pixels flip 0↔1 frame to frame even when the
  subject is still; soft matte values near 0.5 cross any implicit
  threshold randomly. Worst on hair/locs, shoulders against busy bg.
- **Hole popping:** interior regions (between arm and torso, loc gaps)
  open/close as the model's per-frame decision wavers.
- **Lag/ghosting from naive smoothing:** plain EMA or alpha-blend
  between distant samples averages *positions*, so a moving edge shows
  two half-strength edges — the current engine's documented smear
  (`ExtraStylesMasks.swift:16-19`, 2fps + linear blend L246-255).
- **Sampling aliasing:** at 2fps a hand wave (2–4 Hz) is undersampled;
  interpolation invents positions that never happened.
- **Scale/resolution crawl:** 270×480 mask upscaled 4× to 1080×1920
  makes each mask pixel a 4px block; sub-pixel edge motion becomes
  visible stepping. Half the perceived "flicker" is just low res.

Fixes map 1:1: higher sample rate (aliasing), higher mask res (crawl),
motion-compensated smoothing (boil without ghost), morphology/hole-fill
(popping), choke+feather (fringe). Smoothing never fixes a consistently
wrong mask — it spreads the error; correct source quality first
(quality level, resolution) then stabilize.

## 2. Sampling rate vs interpolation

### The math that matters

Subject edge speed in frame: a performer swaying/dancing moves hands
~0.5–2 m/s; at typical framing (1.2m wide at subject) that's
40–170% of frame width/sec = at 540-wide mask, 220–900 px/s.
Between samples the edge travels:

| Sample rate | Interval | Edge travel @900px/s | @220px/s |
|---|---|---|---|
| 2fps (current) | 500ms | 450px — hopeless | 110px |
| 7.5fps | 133ms | 120px | 29px |
| 15fps | 67ms | 60px | 15px |
| 30fps | 33ms | 30px | 7px |
| 60fps | 17ms | 15px | 4px |

Linear alpha blend is only acceptable when travel ≲ feather width
(~3px at mask res) — i.e. never, for a dancing performer. **Interpolation
must be motion-compensated (flow warp) at any sub-frame rate**, or the
rate must be full frame rate. Flow warping handles 30–60px displacement
well when flow is computed between the actual sample frames.

### Precompute cost

30s take, per quality level (costs from prior research, older hardware;
iPhone 17 Pro Max will be faster — **benchmark before locking**):

| Rate | Frames | @35ms (balanced?) | @100ms | @300ms (accurate?) |
|---|---|---|---|---|
| 7.5fps | 225 | 8s | 23s | 68s |
| 15fps | 450 | 16s | 45s | 135s |
| 30fps | 900 | 32s | 90s | 270s |

Plus optical flow between samples (449 fields at 15fps; flow at
270×480, `.medium` accuracy — cost unknown, benchmark; flow is
"very resource intensive" per Apple docs, one at a time).

**Recommendation: 15fps + flow warp as default tier.** It quarters
precompute vs 30fps, displacement stays in flow's comfort zone, and
15 divides both 30 and 60 evenly (sample times land on EDL frames).
Offer "High quality" export option: 30fps `.accurate` re-precompute
with progress, only for takes actually in the cut, only the source
ranges actually used (§5 — masking only needs used ranges, which after
shuffle may be a fraction of each take; but cache by whole take for
reuse across reshuffles — tradeoff, see §6).

Adaptive option (phase 2): motion-adaptive sampling — analyze frame
diff cheaply, sample denser where motion is high, sparse where still.
Saves time on locked-off verses; adds index complexity (variable sample
times already supported by current index format). Skip for v1.

### Interpolation method ranking

1. **Bidirectional flow warp:** warp mask A forward and mask B backward
   to time t using flow A→B and B→A, blend by (1−f)/f. Best edges,
   handles occlusion boundaries gracefully-ish. Cost: 2 flow fields per
   sample pair (or derive backward by negating — inaccurate; compute
   both, storage §6) + Metal warp kernel at render, or bake warped
   intermediate masks at precompute at 30fps (storage doubles, render
   trivial). **Bake at precompute** — render path stays one texture
   fetch, preview==export guaranteed, scrubbing exact.
2. **Forward-only flow warp** from nearest sample: half the flow cost,
   slight edge bias toward sample frames. Acceptable fallback.
3. **Smoothstep alpha blend:** current method with easing; still ghosts.
   Only as flow-failure fallback.
4. **Nearest sample:** stepping/judder. Never.

Flow specifics: `VNGenerateOpticalFlowRequest(targetedCVPixelBuffer:)`
performed on source frame; output `kCVPixelFormatType_TwoComponent16Half`
(dx,dy per pixel), same dimensions as input — compute at mask res
540×960 or lower 270×480 and upscale field (flow is smooth; MCMA
research shows ¼-res flow suffices for stabilization). Revision 2
(ML model, iOS 16+) separates subject motion from static bg better;
gate `if #available(iOS 16)`, else revision 1. Warp kernel: backward
mapping `mask_t(x) = mask_A(x − f·flowA(x))` sampled bilinearly —
standard, ~20 lines Metal or CI kernel. Occlusion: where forward/back
warps disagree strongly, weight toward nearer sample.

## 3. EMA and motion-adaptive smoothing

Apply at precompute over the sample sequence (15fps), before baking
interpolated frames:

- **Plain EMA:** `M_t = α·P_t + (1−α)·M_{t−1}`, α≈0.5–0.7 at 15fps
  (effective window ~2–3 samples ≈ 130–200ms). Kills boil on still
  subject; ghosts on fast edges. Alone: insufficient.
- **Motion-compensated EMA (MCMA-style):**
  `M_t = α·P_t + (1−α)·Warp(M_{t−1}, flow_{t−1→t})`.
  We already compute flow for interpolation — reuse it. This is the
  single highest-value stabilization step; literature shows it beats
  plain EMA and single-frame baselines, flow at reduced res is enough.
- **Bidirectional:** run EMA forward and backward, average. Offline
  precompute makes this free; removes EMA's directional lag entirely.
  Do this.
- **Motion-adaptive α:** α per-pixel or per-block from flow magnitude:
  still regions α→0.35 (strong smoothing, no boil), fast regions
  α→0.85 (trust current frame, no ghost). Smoothstep map over flow
  magnitude 0–20px/sample at mask res. Local-motion-adaptive variants
  show stability without lag; cheap to implement in the same kernel.
- **Median-of-3** (per pixel across t−1,t,t+1) before EMA: kills
  single-frame hole pops/dropouts that EMA only dilutes. Cheap at
  540×960. Include.
- **Reset conditions:** scene cut within take (rare — takes are single
  shots, but imported video may cut), mask area jump >30% between
  samples, or person enters/leaves frame: reset EMA state (α=1) to
  avoid dragging a ghost person across the cut. Also reset at sample
  gaps (failed frames).
- **Confidence gating:** if Vision returns empty/tiny mask for a frame
  where neighbors have a person (dropout), substitute flow-warped
  neighbor instead of storing empty — one bad frame must not blink the
  performer out. Conversely person genuinely leaves: area decays
  smoothly via EMA, fine.

Order of operations at precompute:
raw masks → dropout repair → median-of-3 → bidirectional
motion-compensated adaptive EMA → bake flow-warped intermediates to
30fps → choke/feather are render-time (user sliders), NOT baked.

## 4. What the current engine does (salvage assessment)

`ExtraStylesMasks.swift` today:
- 2fps, max 240 samples, `.accurate`, 270×480 grayscale PNG per sample,
  index.json, cache key path+size+mtime+recipeVersion, App Support.
- Provider: linear byte-blend between bracketing samples on CPU
  (129,600 px loop per request), 4-slot LRU byte cache, CGImage out.
- Skips failed frames silently (index just has fewer samples) — good
  failure discipline, keep.
- Zero-tolerance frame extraction (`requestedTimeTolerance .zero`) —
  exact frames, keep (mask/video alignment depends on it).
- Face boxes nearest-sample — irrelevant for background mode, drop.

Salvage: cache-key scheme, index format shape, failure discipline,
exact-frame extraction, provider bracketing logic. Replace: rate
2→15fps, res 270×480→540×960, PNG-per-sample→single-file store,
CPU blend→precomputed stabilized+baked masks, add flow+EMA stage.
Bump recipeVersion; old caches orphaned (evict by age, §6).

CPU blend note: at 540×960 the current per-frame byte loop is 518k
iterations in Swift — that alone can eat the 16.7ms preview budget
alongside grade+blend. Baked masks + GPU fetch removes it entirely.

## 5. Mask time-mapping through trim / speed / shuffle

**Invariant: mask is a function of take-local source time only.**
`maskTime = sourceTime(take, segment, timelineTime)`. Everything else
follows from existing EDL math (`src/lib/edl.ts`):

- Segment source frame: `sourceStartFrame + (timelineFrame −
  segment.timelineStartFrame) × segmentSpeed(segment)` (edl.ts:214).
- Take-local time additionally offsets by sync: segment source ranges
  are already in take frames as placed by shuffle/trim (sync offset +
  manual `syncAdjustFrames` baked into placement, edl.ts:287-313).
  **Verify at implementation:** confirm composite request clip
  `startSeconds` (edl.ts:590) is take-file time — if yes, mask lookup
  is simply `clipStart + (compositionTime − clipTimelineStart) × speed`,
  the same expression the compositor uses to pick the video frame.
  Mask and video then cannot drift apart by construction.
- **Trim:** sub-range of take → sub-range of mask samples. Free.
- **Speed 0.25–2×:** mask time advances at speed×; at 0.25× the baked
  30fps mask sequence is sampled slowly — interpolation between baked
  frames still needed at render? At 0.25×, one baked mask frame spans
  4 output frames; nearest-fetch would step. Render-time fetch should
  alpha-blend (or flow-warp, overkill) between the two nearest baked
  masks — displacement between adjacent baked frames is small (≤30px
  worst case, typically <5px), so plain blend ghosting is negligible,
  and at slow speed it reads as motion blur. Same for 60fps preview of
  30fps baked masks: blend adjacent. **Render fetch = bilinear time
  blend of baked masks, always.** Cheap (one CI blend) and smooth at
  any speed.
- **Shuffle cuts / repeat / stutter:** each segment independently maps
  to its source range; mask follows. Cut boundaries: mask switches
  with the video frame — correct, no smoothing across cuts (EMA was
  within-take only; never smooth across segment boundaries at render).
- **Transitions (dip/crossfade):** mask blend happens inside each
  layer before opacity ramp (per prior research) — crossfade between
  two masked segments over possibly different backgrounds: each layer
  carries its own background+mask, opacity ramp mixes finished layers.
  Correct and simple.
- **Reverse/arrange modes (future):** source time runs backward;
  mask lookup by source time still works; baked sequence is random-
  access. Free.
- **Frame accuracy:** sample times must be exact frame times
  (zero-tolerance extraction already does this); store sample times as
  rational frame indices at take fps, not float seconds, to avoid
  drift over long takes. Baked mask frame k ↔ take time k/30 exactly.
- **Off-by-one:** mask for output frame must be the mask of the exact
  source frame shown. Test: fast hand wave, step frame by frame,
  edge must sit on the hand in both preview and export.

## 6. Caching & storage

Sizes per 30s take, 540×960 L8:

| Format | Rate | Raw | Stored (est.) |
|---|---|---|---|
| PNG per sample (current style) | 15fps, 450 files | 233 MB | 20–60 MB, 450 files — bad |
| Raw L8 blob | 15fps | 233 MB | 233 MB — bad |
| Raw + zstd/lz4 | 15fps | 233 MB | ~15–40 MB (masks compress well) |
| HEVC grayscale video | baked 30fps, 900 frames | 466 MB | **~1–4 MB** (temporal prediction loves masks) |
| HEVC, 270×480 preview tier | 30fps | 117 MB | ~0.5–1.5 MB |

**Recommendation: HEVC mask video per take** (`.mov`, grayscale,
30fps baked, keyframe every 1s for scrub seek), decoded via
AVAssetReader/generator into pixel buffers at render — hardware decode,
random access, tiny. Risks: HEVC lossy artifacts soften edges slightly
(use high bitrate ~2–4 Mbps, visually lossless for masks; or lossless
HEVC profile where available — verify), decode seek latency on scrub
(keyframe interval + small frame cache). Fallback: raw+zstd blob with
memory-mapped random access if HEVC artifacts prove visible.

- Flow fields: **not stored** — consumed at precompute to bake
  intermediates, then discarded. (Storing 449×270×480×4B half-float
  fields ≈ 233 MB raw — never.)
- Cache key: existing path+size+mtime + recipeVersion (bump to 2) +
  quality tier + rate. Include take content identity so re-imports hit.
- Location: Application Support (current) — backed up by iCloud;
  masks are regenerable, so consider Caches with exclusion from backup,
  or App Support + `isExcludedFromBackup`. Prefer excluded: a user with
  50 takes shouldn't back up 150 MB of masks.
- Eviction: LRU by last-used, cap total (e.g. 500 MB), delete masks
  with project/take deletion (robustness audit already flagged media
  never deleted on project delete — fix together), purge recipeVersion
  orphans on launch.
- Partial/incremental: write to temp file, rename on completion
  (atomic; crash mid-precompute must not poison cache — same lesson as
  persistence P0). Index written last = commit point.
- Used-ranges optimization: skip for v1 (whole-take cache, reshuffle
  reuse). Revisit if precompute time complaints: mask only union of
  used source ranges + 1s handles, key includes range set.

## 7. Precompute UX

- **Trigger:** enabling Background on a take/project; queue per take,
  one at a time (Vision + flow are GPU/ANE-heavy; parallel takes =
  thermal + contention). Priority: currently previewed take first,
  then takes in cut order.
- **Progress:** determinate, frames done/total per take + overall
  "Preparing background — Take 2 of 4". Update at most 4×/sec
  (JS perf audit: no high-frequency setState at screen top).
  Progress ring on the take thumbnail + panel status line; not a modal.
- **Cancellable:** cancel button; partial work discarded (temp file),
  no cache poison. Leaving screen doesn't cancel; backgrounding app
  pauses (iOS will suspend anyway) and resumes on return — persist
  queue state minimally (which takes pending) or simply re-derive from
  "background enabled && no cache" on launch.
- **Interim preview:** unmasked with subtle "Preparing…" badge, or
  `.fast` live mask on current frame only for the picker thumbnail.
  Never show the old 2fps smear as interim — looks broken.
- **Cache hit:** instant, no UI. Re-enabling background later = free.
- **Time estimate honesty:** after first take, estimate remaining from
  measured ms/frame; show "~20s" only if >5s. If benchmark shows
  15fps balanced ≈ 15–45s/take, say so in UI copy before starting
  ("first time takes ~30s per take, then it's instant").
- **Thermal/battery:** precompute is the most expensive thing the app
  does; respect Low Power Mode (defer + tell user), pause on
  `thermalState == .serious`+, resume when cooled.
- **Failure:** per-frame failures skipped/repaired (§3); whole-take
  failure → background mode shows error state with retry, take itself
  unaffected, never crash, never block export (export falls back to
  unmasked with notice if mask missing — or blocks with explicit
  choice; recommend notice+fallback, user intent was background, so
  surface it clearly).

## 8. Honest limits & verification

- Hair/locs: thick strands favorable; flyaways and motion-blurred
  hands will fringe or clip. Choke 1–2px + feather hides most.
- Similar-color background/clothing, low light, another person
  crossing: mask errors smoothing cannot fix.
- Fast motion at 15fps sampling: flow warp of 60px displacement with
  occlusion (hand passing face) can rubber-sheet edges briefly.
  30fps high-quality tier is the remedy; measure how often it matters
  on real takes.
- **Device benchmark gate before locking recipe:** on iPhone 17 Pro
  Max, measure ms/frame for `.balanced`/`.accurate` at 540×960 input,
  flow `.medium` at 270×480, on a real dance take; view alpha alone
  frame-stepped (boil check), composite vs busy background (fringe),
  slow-mo 0.25× segment (stepping), shuffle cut boundaries (mask
  switch sync), export vs preview frame-grab diff (parity).
- Metrics to log in dev builds: mask area variance frame-to-frame
  (flicker proxy), precompute ms/frame by stage, cache size.

## Sources

- Prior research: `docs/audits/person-masking-research.md`
- MCMA — motion-corrected EMA for video segmentation:
  https://lacuna.tiptreesystems.com/work/motion-corrected-moving-average-including-post-hoc-temporal
- Local motion-adaptive temporal smoothing (adaptive α from flow):
  https://papers.miccai.org/miccai-2026-sat/paper/SafeSurg_017.pdf
- Temporal flicker in AI mattes — causes/fixes:
  https://www.skillveris.com/blog/fixing-flicker-ai-mattes-inpainting
- VNGenerateOpticalFlowRequest API (targeted request, TwoComponent16Half,
  resource intensity): https://docs.rs/objc2-vision/latest/objc2_vision/struct.VNGenerateOpticalFlowRequest.html
- Optical flow revision 2 (ML model, static-bg separation):
  https://wwdc-quick-look.swiftgg.team/en/articles/wwdc2022-10024/
