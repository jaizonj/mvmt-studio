# Person Masking QA / Perf Audit — 2026-12-24

Snapshot audit of the masking implementation **as it landed** in the working
tree (audited live ~08:50–09:24 UTC while parallel agents were still writing;
re-grep line refs before fixing — symbols are named so they survive drift).
Scope: preview/export parity, edge quality controls, perf (mask resolution,
per-frame allocs), crash guards, memory, segmentation-failure fallback,
stored-data compat. No code edited. Swift was not compiled here (no Mac);
`npx tsc --noEmit` was run and fails (see P1-9).

## What landed (the shape being audited)

- **Stored config**: per-take `Take.background` (`src/types.ts`), sanitized on
  hydration (`sanitizeTakeBackground`, `src/lib/backgrounds.ts`, wired in
  `sanitizeTake`), applied via `applyTakeBackground` (selected/all), UI in
  `src/components/BackgroundPanel.tsx`. Kinds: location / poster / video /
  photo; one Edge slider (-2..+2) + Light match; poster drift/grain/beat.
- **Request**: `edlToCompositeRequest` attaches `CompositeClipBackground` per
  clip; editor preview and export both pass `takeBackground`, so the payload
  is identical by construction. Native builder installs
  `LookVideoCompositor` on **both** preview and the first export pass when any
  clip has a background (`needsCustomCompositor`); grade order is mask →
  grade in both homes (preview folds the look after, export grades in the
  pendingGrade transcode). Overlays defer to the transcode, so lyrics/
  watermark are never masked away. This part is right.
- **Mask source, two paths**: precomputed per-take cache first
  (`PersonMaskEngine.swift`: Vision `.balanced` @15fps, short-edge 540,
  optical-flow bidirectional EMA stabilization, flow-warped midpoints baked
  to 30fps HEVC mask video, takeId+source-hash keyed, backup-excluded,
  LRU-pruned to 600MB, one-at-a-time gate, thermal pause, progress/cancel),
  **live Vision fallback** in `MvmtTransitionRenderer.personMask`
  (Transitions.swift) while the cache prepares.
- **Edge**: `MaskEdgeRefiner` (MaskEdgeQuality.swift) — levels + solid core,
  guided-filter snap, choke, capped feather, despill, light wrap,
  premultiplied blend; radii scale by canvasWidth/1080. Poster/stencil modes
  reuse it via PosterStencil.swift.
- **Orchestration**: `src/lib/personMasks.ts` queue/dedupe/progress hook;
  panel shows preparing % / paused-thermal / retry.

Verdict: the architecture (precompute + same-cache parity + per-clip stage
before transitions/grade/overlays) is sound, but as landed the precomputed
path is **unreachable from the request** (P0-1), so what actually renders
today is the live fallback — with its perf, determinism, and cache-key bugs.
Fix P0s before device QA; most edge/perf work is already built but is being
bypassed.

---

## P0 — broken / wrong picture / parity

### P0-1. Clips never send `takeId` → precomputed cache is never found
`edlToCompositeRequest` (src/lib/edl.ts) builds clips with `uri` but no
`takeId`, although `CompositeClipInput.takeId` and the Swift
`CompositeClipRecord.takeId` both exist for exactly this. Native therefore
keys the provider with `takeId == ""`, while `preparePersonMasks` was called
from JS with the real take id — and `PersonMaskEngine.cacheKey` mixes the
take id into the hash, so the directory names differ and
`precomputedMask(...)` misses **every time**. Consequences: all the
stabilization/flow/HEVC work is dead in practice; every masked frame pays
live Vision in `startRequest` (P1-1); temporal quality is raw per-frame
matte (flicker/crawl the precompute was built to remove); the panel can say
"ready" while rendering never uses the cache. One-line fix in edl.ts
(`takeId: segment.takeId` on every clip — or at least masked ones), plus a
test asserting it (tests/edl.test.cjs has background coverage to extend).

### P0-2. Live-fallback mask cache key collides across compositions
`personMask` caches by `"\(trackID)|\(bucket)"` (track + 1/30s composition
bucket) in a renderer that outlives one composition, with no extent, take,
source-time, or composition identity in the key and no invalidation on
`renderContextChanged`. Track IDs are small integers reused by every build,
so after a shuffle/trim/background change, a new preview can be served the
**previous cut's matte** at the same composition time — wrong silhouette,
person-shaped hole from another take. Same hazard preview→export if an
instance is ever shared. Key by takeId+sourceTime+extent, or drop the cache
once P0-1 lands (precomputed path needs no such cache; keep live only as a
preparing-state stopgap with a correct key).

### P0-3. Timing-dependent parity: preview/export can use different mattes
Which mask renders depends on whether preparation finished before the frame
was requested: live Vision (raw, stateful, order-dependent) vs cached
stabilized matte. Preview while preparing ≠ export after ready; export
started while preparing silently uses live Vision for some/all frames
(slow, flickery) with no gate, warning, or result flag. There is no
`appliedPersonMask`/masked-ratio in the export result (the design doc §5
asked for it), so a fully unmasked or live-masked export reports success.
Gate export on `ensurePersonMasks` for every background-enabled take in the
cut (or warn + let Jaizon choose), and surface degraded masking in the
result. Until then "preview == export" is only true by luck of timing.

### P0-4. CIFilter slot reuse inside one frame graph (lazy-graph aliasing)
`MvmtTransitionRenderer.run(name, slot:, inputs:)` caches one CIFilter per
name|slot, but several slots are used **twice in the same graph**, and
`outputImage` reads the filter's *current* params at render time:
`alphaMasked` (slot `alphaMask`) and `lightMatched` run for outgoing **and**
incoming in every continuity transition → both foregrounds get the incoming
clip's mask/light-match; `blurred` (slot `blur`) twice in blur/occlusion
blends; `thresholded` (slot `threshold`) twice in occlusion wipe;
`gradientPlate` (slot `bg`), `alphaScaled` crossfade, rgbSplit add, etc.
MaskEdgeRefiner already documents this exact trap and uses per-purpose
instances — Transitions.swift must do the same (slot per call site *and*
per side, e.g. `alphaMask|out` / `alphaMask|in`).

### P0-5. Core-span fallback renders black, not unmasked
In `LookVideoCompositor.startRequest`, when `coreHandlesFrame` is true the
legacy layer loop is skipped; if `coreTransitionRenderer.render` then
returns nil (exception guard, missing source frame), `composed` stays the
black base and that black frame is finished. The documented discipline is
"degrade to the unmasked foreground — never black". Same class: an
instruction AVFoundation copied without subclass fields renders unmasked in
preview while export (uncopied) renders masked — parity divergence with no
signal (no global-slot fallback by design; acceptable only if P0-3's
reporting exists). Fix: on nil core image, run the legacy composite.

---

## P1 — perf, edge quality, fallback correctness

### P1-1. Live Vision in `startRequest` cannot hold 60fps preview
Synchronous `.balanced` segmentation on the full-res source buffer (up to
2160×3840) on the compositor queue, per masked clip per frame — **two**
per frame during transitions — plus the edge-refine graph. That is the
preview judder/heat budget many times over; export pays it per frame at
60fps with no progress accounting. This is only acceptable as a brief
preparing-state stopgap (and P0-1 makes it the permanent path). Also: the
stateful request is shared across clips and scrub directions, so live
mattes are history-dependent (another parity break); cache bucket is 1/30s
while preview/export run 60fps, so alternate frames reuse a stale matte.

### P1-2. Precomputed provider decodes synchronously on the render thread
`PersonMaskProvider.frameImage` does exact-frame (zero-tolerance)
`AVAssetImageGenerator.copyCGImage` under a lock, then allocates a
CGContext, draws, and `makeImage()` — per new baked frame, inside
`startRequest`. Zero-tolerance seeks into HEVC (1s keyframes) can decode
many frames; at 60fps preview a new mask is needed every other frame, and
the dissolve needs the *next* frame too. Expect periodic hitches even after
P0-1. Prefer a sequential `AVAssetReader` for playback/export + seek only
on scrub, or prefetch upper frame; cache is FIFO not LRU (hit doesn't
reorder — same flaw in provider/sample caches), so scrubbing thrashes.

### P1-3. Edge pipeline is ~25 full-canvas GPU passes with no preview tier
Per masked frame at canvas res: morphology ×~7, gaussians ×~5, half-res
guided filter (6 box blurs + kernels), despill (2 full-res blurs), light
wrap blur, blend — on top of plate generation (poster sweep blur, grain)
and, in transitions, ×2 clips. `guidedRefinement`/`edgePreserveUpsample`
exist as params but the renderer always enables both; there is no
preview-quality tier and no thermal fallback. Note the guided *upscale*
never actually runs in the integrated path: the mask is already
transform-upscaled to canvas before `composite`, so `upscaledMask` sees a
canvas-size mask — edge snap quality is whatever bilinear upscale + guided
filter gives, not CIEdgePreserveUpsample. Either pass the stored-size mask
through (and let the refiner upscale guided by the foreground) or delete
the dead branch. Radii scaling by canvasWidth/1080 is correct for
preview(1080)/export(4K) edge-position parity.

### P1-4. HEVC mask video: range/quantization can reintroduce fade-through
Mask is written as BGRA gray into HEVC with no color/range metadata
(`MaskVideoWriter` sets only codec/size/bitrate/keyframes). Limited-range
YUV round-trip can compress matte black/white (≈16–235), and ~0.055bpp
quantization rings around hair/locs. The refiner's levels (0.08/0.82)
mostly absorb range compression, but verify on device with a solid-core
test (person interior must be alpha 1, background 0) and consider
full-range tagging. Bitrate floor 400kbps at small sizes / cap 2.5Mbps.

### P1-5. No-person / segmentation-failure semantics are unverified
Fallback assumes Vision returns no observation when no person is present
(`results?.first == nil` → raw frame). If it returns an all-zero matte
instead, the person **vanishes** and only the plate shows — in both live
and precomputed paths (precompute stores zero masks; dropout repair only
fixes area collapse vs neighbours, not a legitimately empty or
persistently-zero sequence; first-frame failure fades the person in via
EMA). Add a coverage check: near-zero area over a sample/segment → treat
as no-mask (raw frame) and report it; test with an empty-room take.
Related: precompute success requires only ≥half the samples decoded;
reader failure mid-take still caches, and source times past the baked end
hold the last matte forever (frozen silhouette over moving footage).

### P1-6. Bundled artwork never reaches the engine
Graphic posters send only `catalogId` + gradient; native `backgroundImage`
resolves `uri` or gradient and ignores `catalogId`, so the picker shows
artwork while preview/export render a gradient + title. Bundled location
videos in `assets/backgrounds/*.mp4` are likewise unreferenced by the
catalog (locations are gradients). Either resolve catalog assets to URIs
in JS (expo-asset) and send `uri`, or don't show artwork in the picker —
picker/render mismatch is a parity bug from the user's seat. Beat pulse is
similarly inert natively (no beat grid reaches the compositor; JS sends
only a bool) — hide or wire it.

### P1-7. Precompute cost is unbounded for long/imported takes
No duration/sample cap: a 10-minute import at 15fps = 9000 Vision + 2×9000
flow passes, scalar CPU stabilization passes (~5–8 full-frame Swift loops
per sample at 540×960, zlib blob writes ×3, median re-decompressing frames
repeatedly), full-res BGRA decode (reader output is native size; Vision
and flow downscale internally/at half mask res). Cache ceiling sweep runs
*before* compute, so one take can blow past 600MB; temp blobs are several
× the final size on disk. Cap samples/duration (or sample only the used
EDL ranges), request scaled reader output, and sweep after compute too.
Thermal pause holds the one-at-a-time gate indefinitely (queued takes
starve; no timeout). Progress is honest (stages + %), cancellation works.

### P1-8. Background media handling leaks and can blow memory
`persistBackgroundFile` copies picked video/photo whole (no size cap,
downscale, or transcode; extension guessed from name). Orphan cleanup
never includes `background.uri` (`removeTake`/`deleteProject`/
`cleanupOrphanedMedia` referenced-set), and changing/clearing a background
orphans the old file — unbounded sandbox growth, duplicated per pick.
Native still plate: `CIImage(contentsOf:)` full-res (48MP photo) with
orientation applied in Transitions (good) but no downsample before the
per-frame transform graph; cache holds up to 16 plates + 32 video frames
as lazy CIImages. Video plate: synchronous generator copy per 0.1s bucket
on the render thread (seek + decode hitch, 10fps plate motion vs 60fps
person — visible stepping), `asset.duration` synchronous load, loop by
modulo with no start offset.

### P1-9. Typecheck fails, including masking code
`npx tsc --noEmit` (09:20 UTC snapshot): masking-relevant error in
`src/lib/edl.ts` — the background spread calls `takeBackground` twice and
the second call's type widens `kind` to `... | undefined`, not assignable
to `CompositeClipBackground`. (Other errors are concurrent redesign work:
editor/LyricsPanel/TimelineStrip.) Fix by resolving once into a local —
also removes the double sanitize/alloc per segment per request build.

---

## P2 — robustness / memory / stored data

- **Stored-data compat is good**: `background` optional (old projects
  hydrate unchanged), sanitize drops malformed/unknown kinds, clamps
  edge/lightMatch/poster, legacy `feather` converts to Edge. Gaps: unknown
  *future* kinds are dropped on downgrade (config lost, safe); `uri` is any
  non-empty string (stale `ph://`/http/relative paths pass through to
  native, which degrades to gradient/black — silent); location entries
  retain a stray `uri` that native prefers over the catalog gradient;
  poster with both posterId+uri silently prefers uri; `name` unbounded.
  Downgrade to a pre-background build: field survives via spread in
  `sanitizeTake` (good), ignored.
- **JS orchestration races** (`personMasks.ts`): state/inflight keyed by
  takeId only — recipe or uri change returns a stale "ready" manifest;
  cache-hit check runs *inside* the queue, so an instant hit waits behind
  another take's multi-minute prepare (comment claims otherwise);
  `onTakeRemovedForMasks` cancels/invalidates immediately but a queued JS
  run can start afterwards and recreate the cache for a deleted take;
  progress subscription never removed (benign). Panel: sliders commit on
  release only (no live edge feedback while dragging); `current` falls
  back to first take when none selected, so selected-state can lie;
  pick-copy failure is an unhandled rejection (no catch → no note).
- **Native cache/provider**: LRU stamp written only on provider creation,
  not on hits — actively used caches look old to pruning; provider cache
  FIFO with duplicate-order-entry races (lock released during creation);
  `invalidate(takeId)` prefix match can delete another take whose sanitized
  id extends it (`abc` vs `abc--x`), and skips provider invalidation when
  no directory matched; prune evicts invalid entries even when under
  ceiling (intended?) and `excluding` can force evicting everything else.
  Cache key includes absolute path — sandbox UUID change orphans caches
  (prune eventually reclaims; backup-excluded, good).
- **Crash guards**: mostly disciplined (exception guard around render,
  finite/clamp checks, index-last commit, temp cleanup). Remaining traps:
  `Int(durationSeconds * fps)` and `Int(seconds * 30)` bucket overflow on
  absurd finite inputs; `targetSamples` huge → memory/time; grain
  `Int(timeSeconds * 30)` in PersonMaskRenderer poster effects (that
  renderer is currently unused — see P3); flow `Int8` quantization clamps
  displacement to ±127 mask px (fast limbs warp wrong, degrade gracefully).
  Flow direction convention (`flowSign`) is explicitly unverified — device
  test with a fast arm wave before trusting midpoints/EMA.
- **Time mapping**: source-time formula is correct for trim/speed/shuffle
  and transition head/extension frames, *provided* take-local time starts
  at 0. Imported files with non-zero track start/PTS offset (edit lists)
  will offset every matte by that amount; `startTimeSeconds: 0` is
  hardcoded in the index. Verify with an imported clip; store the offset.
- **Mask resolution**: 540 short-edge is the right floor; at 4K export the
  matte upscales 4× vs 2× in 1080 preview, so export edges are relatively
  softer than preview (position parity holds via scaled radii; sharpness
  doesn't). Acceptable v1; note for Jaizon's device verdict.
- **Light match** is a fixed lift/desaturate + wrap scaling, not a plate
  match — deterministic and cheap, but the slider name overpromises;
  check skin tones at 100%.

## P3 — cleanup / dead code

- Two full masking implementations coexist: `PersonMaskEngine`'s own
  renderer/compositor (`PersonMaskRenderer`, `PersonMaskVideoCompositor`,
  `PersonMaskRecord`, poster math) is unused — Transitions.swift +
  MaskEdgeQuality is the integrated path. Delete or clearly park the dead
  half; it doubles the audit surface and its poster/feather semantics
  differ from the live ones. Same for ExtraStylesMasks (2fps/270×480,
  all styles `needsSubjectMasks == false`, no JS caller) once Extra Styles
  removal completes.
- `prepareSubjectMasksNative` (Extra Styles) vs `preparePersonMasksNative`
  naming collision risk in bridge docs.
- Tests: mask-edge.test.cjs covers the TS edge mapping; nothing covers
  sanitizeTakeBackground, backgroundRequestForTake, edl takeId/background
  payload, personMasks queue, or native cache-key parity. Add the JS ones
  with the P0-1 fix.
- Docs/comments drift: index.ts header still says "Swift builder does not
  consume this yet"; backgrounds.ts says graphic posters are "sent as
  catalogId so the engine can resolve" (it can't, P1-6).

## Device QA checklist (after P0s)

1. Empty-room take + background → raw frame, no vanishing, UI says why.
2. Fast arm/head motion, locs/hair against busy room → crawl, ghost limbs,
   halo at Edge -2/0/+2, preview vs exported file frame-grab compare.
3. Shuffle of mixed takes (bg / None / different bg) + crossfade, dip,
   occlusion wipe → no matte from the wrong take, no double-mask.
4. Export immediately after enabling background (cache cold) → gated or
   warned, never silently live/unmasked.
5. 4K60 take, 60s, background on: preview fps/thermals, export time,
   prepare time; scrub back/forth across cuts.
6. Imported landscape + rotated take; user photo (EXIF portrait), user
   video shorter than cut (loop seam), huge photo.
7. Kill app mid-prepare; relaunch → cache resumes/reprepares, no corrupt
   matte; delete take/project → cache + background file reclaimed.

---

## P0 fixes landed — 2026-12-24 (masking P0 specialist)

All five P0s verified still present in the tree before fixing
(P1-9's edl.ts double-`takeBackground` type error was already fixed
by the swarm: `clipBackground` is resolved once into a local;
`npx tsc --noEmit` is fully clean at fix time, no swarm errors to
report separately). Swift was NOT compiled (no Mac/toolchain here);
Swift edits are pattern-consistent and minimal — device/CI build is
the verdict. No shuffle/sync/EDL-timing logic touched.

- **P0-1 FIXED** — `edlToCompositeRequest` (src/lib/edl.ts, clip
  literal ~:1060) now sends `takeId: segment.takeId` on every clip
  (background or not, so continuity/occlusion masks key correctly
  too). Native already consumed it (`clips[clipIndex].takeId ?? ""`
  in MvmtCompositorModule.swift), so the precomputed provider lookup
  now hashes the same id `preparePersonMasks` used. Regression test
  `masking: composite clips carry takeId (precomputed mask cache
  key)` in tests/edl.test.cjs asserts masked + plain clips carry
  their segment takeIds. `npm run test:edl`: 64/64 pass — the
  pre-existing Auto Mode seed assertion failure noted in the task
  brief was NOT present (presumably fixed by the swarm); untouched.
- **P0-2 FIXED** — live-fallback `personMask` (Transitions.swift)
  no longer keys by `trackID|bucket`. Key is now
  takeId|takeUri|source-time bucket (1/30s of TAKE-LOCAL source
  time via `PersonMaskEngine.sourceTime`, clamped against absurd
  values)|canvas extent|ciTransform components, so a previous
  cut's matte (or a mask placed for old framing) cannot be served
  to a new composition. `personMask` takes the clip descriptor
  instead of a trackID.
- **P0-3 FIXED (gate mechanism chosen)** — export.tsx `handleRender`
  now gates on `ensurePersonMasks` for every take with a background
  clip in the request before `renderVideo`: progress label shows
  "Preparing background masks…" (+ announce), Cancel cancels the
  preparations being waited on and the export, unmount during the
  wait cannot start an orphan render, and a failed/deferred/
  cancelled/missing preparation stops the export with a visible
  error naming the status — never a silently live/unmasked file.
  The previous delivered file is now deleted only after the gate
  passes. No `appliedPersonMask` result reporting was added (gate
  was the chosen mechanism); residual: if the native cache were
  evicted between gate and render, the live fallback could still
  engage silently — P1 reporting would close that. Preview while
  preparing may still show live Vision; once ready both read the
  same cache, and export can no longer race ahead of readiness.
- **P0-4 FIXED** — Transitions.swift slot discipline (documented at
  `filter(name:slot:)`): `stageClip` takes a `side` (0 out/single,
  1 in) and every per-stage slot is side-suffixed (`alphaMask|out`,
  `lightMatch|in`, `bg|…`, `sweep|…`, `grain|…`, `alphaMatte|…`);
  `MaskEdgeRefiner` and `PosterStencilRenderer` are now per-side
  pairs (they were shared across both staged clips in one graph —
  same aliasing trap inside their purpose caches); blur dissolve
  uses `blur|out`/`blur|in`, occlusion `blur|occlusion` +
  `threshold|reveal`/`threshold|suppress`, continuity plate
  crossfade gets its own `plate` slot (foreground blend may
  crossfade in the same graph), rgbSplit adds use `rgbAdd|r` /
  `rgbAdd|b`, and the cached poster-title graph is keyed by
  title+width so a later title can't rewrite a cached one.
  Remaining single slots (dip branches, iris, glitch, blend, wipe,
  noise) run at most once per graph. Same trap in the legacy
  composite: both compositors' shared `opacityFilter` is now a
  per-layer `opacityFilters` array.
- **P0-5 FIXED** — both `LookVideoCompositor`
  (MvmtCompositorModule.swift) and the duplicated
  `ExtraStylesCompositor` now render the core span FIRST and run
  the legacy layer composite whenever the core image is nil
  (exception guard / missing source frame): degrade to the
  unmasked foreground, never the black base. Previously
  `coreHandlesFrame` alone skipped the layer loop, so a nil core
  finished black.

P1 list untouched, per scope. Device QA checklist above still
applies, especially #3 (mixed-bg shuffle + transitions — P0-2/P0-4)
and #4 (export with cold mask cache — should now wait, labelled).
