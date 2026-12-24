# Person Masking Engine — Research + Design

Date: 2026-12-24. Status: **design only, no code.** Scope: replace / blur /
recolor the background behind the person in takes, in preview and export,
inside the existing Swift compositor (`modules/mvmt-compositor`). Line
references are to the working tree on 2026-12-24, which had concurrent
redesign-swarm edits — re-grep before implementing.

## Verdict (the short version)

1. **Use Vision `VNGeneratePersonSegmentationRequest`** (iOS 15+, no model to
   ship, already linked via `ExtraStylesMasks.swift`). Semantic mask = all
   people in frame merged into one matte. That is the right v1 semantics for
   a music-video app; per-person selection (`VNGeneratePersonInstanceMaskRequest`,
   iOS 17+) is a later option.
2. **Run inference live inside the existing custom compositor**, per layer,
   folded into `LookVideoCompositor` — do not build a second compositor
   class and do not depend on `ExtraStylesCompositor` (Extra Styles is being
   removed, `docs/audits/extra-fx-removal-map.md`). Per-layer masking is what
   makes crossfades, dips, per-take backgrounds, and grade/lyric ordering
   come out right (see §4).
3. **`.balanced` quality everywhere by default**, mask sampled every 2nd
   frame at 60 fps (30 Hz mask, held for the odd frame), same sampling in
   preview and export so the two agree. `.accurate` is an export-only opt-in
   that knowingly breaks exact preview parity; `.fast` is the thermal /
   old-device fallback. Apple publishes no timings or mask resolutions —
   every number in §7 is an estimate to be replaced by the device spike in
   §12 before defaults are locked.
4. **Export needs one spike**: install the custom compositor directly on the
   export composition (mask + grade baked in the first render, lyrics /
   watermark moved to the existing transcode burn-in via `overlaysPending`).
   This is standard AVFoundation but unproven in this codebase — the grade
   currently avoids the export composition because the *factory CI-filter*
   composition crashed there (2026-11-10), not because a custom compositor
   was shown to fail. If the spike fails, fall back to the proven two-home
   pattern (pending mask config applied in the post-render transcode), with
   documented transition-parity caveats (§5.2).
5. **Never fail a render over masking, but never silently deliver unmasked
   either**: degrade per-frame to the unmasked layer, and report
   `appliedPersonMask` + masked-frame ratio in the result record so JS can
   warn (the export audit already flagged the analogous silent-grade gap).

---

## 1. What exists today (facts this design builds on)

- One composition builder (`MvmtCompositorEngine.buildComposition`,
  `MvmtCompositorModule.swift`) feeds both the native preview player
  (`PreviewStore.create`, `forExport: false`) and the exporter
  (`render`, `forExport: true`). EDL segments become sequential layer
  instructions on one video track, plus a second track for cross-dissolve
  heads; each layer instruction carries the aspect-fill canvas transform
  (preferredTransform ∘ centre ∘ fill-scale). Canvas default 1080×1920;
  preview requests are floored to 60 fps and capped at 1080×1920 in
  `NativePreview.previewRenderRequest`; High/TikTok exports render 60 fps,
  Balanced/Small 30 fps. EDL grid is 30 fps; cut boundaries land exactly on
  the 60 grid.
- `LookVideoCompositor` (`AVVideoCompositing`, 32BGRA in/out, GPU
  `CIContext`, synchronous `startRequest`, failure discipline: degrade,
  never abort, always finish exactly once) composites the instruction's
  layers itself — opacity ramps, AV→CI flip-conjugated transforms — then
  applies the shared CI grade chain (`gradedImage`, filter-instance cache).
- Per-instruction params: `MvmtVideoCompositionInstruction` carries
  `mvmtLook` / `mvmtExtraStyleSlot` + `mvmtParamsInstalled`, with a
  lock-guarded global slot (`CompositorSlotStore`, export-priority) only as
  fallback for instructions AVFoundation copies without the subclass fields.
  **This is the carrier masking config should use** — it already solved the
  concurrent preview/export cross-contamination bug.
- Grade's two homes: preview = compositor on the EDL composition; export =
  `pendingGrade` applied by the same compositor class inside the
  post-render transcode's single-instruction composition over the finished
  file (watermark/lyrics already burned in by the animation tool).
  **Masking cannot copy that ordering**: masking a finished frame would
  erase burned-in lyrics/watermark wherever they sit outside the person
  silhouette, and would un-dip dip transitions (faded-to-black background
  replaced at full brightness). Masking must happen per layer, before
  opacity, grade, and overlays.
- The repair ladder + `overlaysPending` machinery already exists for
  "master rendered bare, overlays burned in during the transcode"
  (`render`, ~line 5482; burn tool rides the transcode composition).
  Masking reuses it rather than inventing a parallel path.
- Vision person segmentation is already in the module:
  `ExtraStylesMasks.swift` precomputes `.accurate` masks at 2 fps,
  270×480 PNGs, cached per take in Application Support, linearly blended
  between samples at runtime. That proves the API links and runs, but
  2 fps / 270-wide is far too sparse/small for background replacement in a
  dance/music video (smearing, halo edges) — and the file is slated for
  deletion with Extra Styles. Salvage the cache-key pattern, not the
  parameters.
- Deployment floor: Expo SDK 58 → iOS 16.4+ (podspec says 15.5, but the app
  floor is what ships). `VNGeneratePersonSegmentationRequest` is iOS 15+,
  so availability is a non-issue; *performance* on the oldest iOS-16.4
  hardware (A11, iPhone 8/X) is the real fallback question (§10).
- Standing bans respected throughout: no factory CI-filter composition, no
  AVPlayer preroll, no `AVVideoExpectedSourceFrameRateKey`, preview grade
  via custom compositor, sync/shuffle timing untouched (masking is a pure
  per-frame pixel op; it must not move a single cut).

## 2. Vision API research

`VNGeneratePersonSegmentationRequest` (iOS 15 / macOS 12):

- **Stateful request** (`VNStatefulRequest` subclass): one request object is
  meant to be reused across a frame sequence. Per WWDC21 session 10040,
  reuse "helps with smoothing temporal changes between the frames in
  fast-quality level model" — note the smoothing claim is made for `.fast`;
  do not assume `.balanced`/`.accurate` smooth for you (§6 adds our own).
- **Quality levels** (Apple's guidance, WWDC21 + sample code):
  - `.accurate` — computational photography; highest mask resolution /
    dynamic range, most memory and time. Default if unset.
  - `.balanced` — frame-by-frame video processing. Apple's own live-video
    matte sample uses `.balanced` per frame.
  - `.fast` — real-time streaming; lowest resolution, most temporal
    smoothing help from the stateful request.
  Apple publishes **no mask dimensions and no timings** for any level; the
  mask is simply smaller than the input and must be scaled up to the frame.
  Third-party numbers circulating online (e.g. "balanced ≈ 960×540,
  ~100 ms") are unverified and inconsistent — treat as folklore until the
  §12 spike measures mask size + ms/frame on Jaizon's iPhone 17 Pro Max
  and, if available, an older device.
- **Output**: `VNPixelBufferObservation.pixelBuffer`, format selectable via
  `outputPixelFormat`; supported formats include 8-bit one-component
  (`kCVPixelFormatType_OneComponent8`, what the existing code uses) and
  half/full float. OneComponent8 is the right choice: CI reads it directly,
  storage/bandwidth minimal, and 8 bits of alpha is beyond what the final
  8-bit encode preserves. Pin `revision =
  VNGeneratePersonSegmentationRequestRevision1` explicitly so a future SDK
  revision can't silently change edges (WWDC guidance).
- **Handlers**: `VNImageRequestHandler` (single image, optional
  `CGImagePropertyOrientation`) or `VNSequenceRequestHandler` (frame
  sequence, keeps inter-frame state). For live-in-compositor use, one
  sequence handler + one request per compositor instance (§4.3), recreated
  on discontinuity. `perform` is synchronous and throwing — it blocks the
  compositor queue for the inference duration, which is precisely the
  frame-budget cost analysed in §7. It must be wrapped so a throw degrades
  to unmasked, never propagates (compositor-queue abort discipline).
- **Semantics**: semantic segmentation — every person in frame is in the
  one mask; held objects (mic, phone, guitar) are typically *not* part of
  the person and will be cut away with the background. No confidence score
  is exposed. Empty scene → empty/near-empty mask (background everywhere),
  which is "working as intended" but looks like a bug if the person is
  missed entirely — see failure modes, §11.
- **Alternatives considered**:
  - `CIFilter.personSegmentation()` (Core Image, iOS 15): one-call mask
    generation inside a CI graph, but quality level control is coarser,
    it hides the stateful/sequence behaviour, and our compositor already
    manages its own filter cache — Vision direct is strictly more
    controllable. Rejected.
  - `VNGeneratePersonInstanceMaskRequest` (iOS 17+): separate mask per
    person (up to 4 in Apple's sample). Only needed for "keep me, remove
    the other person" — a v2 feature; the data model (§8) leaves room
    (`subject: 'all' | 'largest' | …`) without building it.
  - `VNGenerateForegroundInstanceMaskRequest` (iOS 17+): any foreground
    subject, not just people — wrong semantics (would keep furniture).
  - Custom Core ML matting model (e.g. a MODNet/RVM-class model): better
    hair alpha potentially, but model size, licensing, ANE tuning, and
    maintenance are all on us; Vision is free, tuned, and already linked.
    Revisit only if device tests show hair quality is unacceptable.
  - ARKit `ARFrame.segmentationBuffer`: capture-time only, A12+, useless
    for imported takes and existing footage. Rejected.

## 3. Product surface (what v1 should and shouldn't do)

In scope (background kinds, all per §8 config):

- `blur` — portrait-style background blur (downscale → gaussian → upscale,
  §4.4), radius slider.
- `color` — solid colour. `gradient` — two-stop linear gradient, angle.
- `image` — user-picked still, aspect-fill to canvas, cached.
- Edge controls: `featherPx` and `edgeContractPx` (§6.2), exposed as one
  "Edge softness" slider in UI, two numbers in the model.
- Quality: `balanced` default; `accurate` export opt-in; `fast` automatic
  fallback only (not a user-facing choice in v1).

Out of scope v1 (model leaves room, engine doesn't build): video
backgrounds (needs a second synced track per segment — real work),
transparent/alpha export (HEVC-with-alpha exists but TikTok/IG don't take
it), per-person selection, outline/stroke/shadow effects (cheap later:
dilated mask minus mask), live camera preview masking (record screen stays
clean per standing direction; masking is an Edit-stage effect like Looks).

## 4. Recommended architecture — live per-layer masking in the compositor

### 4.1 Frame pipeline (order is the design)

Inside `LookVideoCompositor.startRequest`, per layer instruction, before
the existing opacity + transform + over-composite steps:

```
sourceBuffer (take frame, native size/orientation)
  └─ if layer has mask config:
       1. Vision input: source as-is if long edge ≤ 1280, else CI-scale
          into a pooled 720×1280-ish buffer (4K takes)
       2. VNGeneratePersonSegmentationRequest via per-instance
          VNSequenceRequestHandler (orientation from instruction, §4.2)
          — only on sampled frames; held mask reused between (§6.1)
       3. mask → upscale to source extent → EMA temporal blend (§6.1)
          → edge contract/feather/contrast (§6.2)
       4. background image built in SOURCE space (§4.4) or canvas space
          (see note) 
       5. CIBlendWithMask(foreground: source, background: bg, mask: mask)
  └─ existing: opacity ramp → flip-conjugated layer transform → over black
after all layers: existing grade chain → render to output buffer
lyrics/watermark: JS overlay (preview) / animation tool (export) — on top
```

Why per-layer, before opacity: dip fades the *masked* layer to black
(correct), crossfade blends two independently masked layers including
their backgrounds (correct, and per-take backgrounds crossfade with the
person), and a segment with masking off next to one with it on just works.
Cost: during a crossfade, two inferences per sampled frame — brief and
bounded (transition windows are clamped by `transitionWindows`).

Background space note: building the background in source space means the
layer transform then aspect-fill-crops it exactly like the person — a
gradient/colour is indifferent, an image background gets cropped by the
same fill math as the take (predictable, matches "photo behind me"
expectations), and blur uses the actual source pixels. Canvas-space
backgrounds would need the mask transformed separately from the
foreground. **Source space it is**; the one visible consequence — image
background framing follows each take's crop — is acceptable v1 behaviour
and arguably desired. (If Jaizon wants the background locked to the
canvas while takes crop differently, that's the canvas-space variant:
mask the already-transformed layer image instead. Flagged as a product
decision in §13; engine difference is contained to step 4/5 placement.)

Grade order: grade applies to the finished composite, background included
(existing semantics — "grade the frame"). A picked solid colour will shift
under a Look. Alternative (grade person only, background exact) is a
one-line placement change; flagged in §13. Recommendation: whole-frame,
for cohesion and because blur backgrounds must match the graded person.

### 4.2 Orientation and mask alignment

The compositor receives the *unrotated* source buffer; rotation lives in
the layer transform. Vision is orientation-sensitive (a sideways person
segments badly), so:

- The builder derives a `CGImagePropertyOrientation` per segment from the
  track's `preferredTransform` (the four rotation cases; mirrored
  front-camera transforms map to the `*Mirrored` orientations — verify
  against how capture writes takes, §12) and stores it on the instruction
  alongside the mask config.
- Inference runs with that orientation; the returned mask is in *display*
  orientation, so it must be inverse-rotated back into source space (or,
  equivalently, the mask image gets the rotation part of the layer
  transform applied and the foreground doesn't). Cleanest implementation:
  rotate the mask CIImage by the inverse orientation transform into source
  extent, then treat mask and foreground identically from step 5 on.
  Landscape imports and 90°/270° takes are the test cases that catch
  sign errors here — they must be in the device matrix, not discovered
  by Jaizon.
- Mask upscale: mask extent → source extent with CI's default bilinear
  sampling. Do not use nearest (blocky) or Lanczos (ringing halos).

### 4.3 State ownership and discontinuity handling

The compositor instance owns: sequence handler, segmentation request,
held mask (sampled frame's processed mask buffer), EMA previous mask,
last composition time, last segment identity, per-trackID slots for the
crossfade second layer. All touched only on the compositor queue
(requests are serial per instance in practice — the same assumption
`ciContext` and the grade filter cache already rely on; document it the
same way).

Reset state (new handler + request, clear held/EMA mask) when any of:
segment identity changes (instruction carries `mvmtSegmentIndex`),
composition time jumps backward or forward by > 2 frame durations
(scrub/seek/loop), render context changes, or quality level changes.
Without this, scrubbing in preview smears the previous position's mask
into the new one and a loop restart inherits end-of-song state. Export
frames arrive sequentially, so resets happen exactly at cuts — which is
also what keeps preview-after-play-through and export in agreement.

### 4.4 Background construction (per kind, all cached)

- `color`: `CIImage(color:)` cropped to source extent. Free.
- `gradient`: `CILinearGradient` with endpoints from angle; cache the
  filter, set colours per frame only when config changes. Free-ish.
- `image`: load once per (uri, mtime) into a `CIImage`, aspect-fill
  transform to source extent cached per (uri, source size). Decode cost
  paid once, off the per-frame path (builder/prewarm, §9).
- `blur`: **never** gaussian-blur 1080×1920 at large radius directly.
  Scale source to ¼, `CIGaussianBlur` radius = `blurRadius/4`, scale back
  up, crop (blur grows extent — the existing grade code's crop discipline
  applies). Optionally slight saturation lift on the blurred bg
  (portrait-mode look). Cost ≈ a few full-frame passes at ¼ res — cheap.
- All backgrounds: build in the same colour space the compositor already
  renders (SDR BGRA); no HDR handling (`supportsHDRSourceFrames` stays
  false).

### 4.5 Blend

`CIBlendWithMask` (input = foreground, backgroundImage, maskImage) —
Apple's matte sample uses exactly this. It is one GPU pass over 2 MP;
negligible next to inference and the existing BGRA traffic. A custom
Metal kernel (via `CIKernel`/`CIColorKernel`) fusing mask-contrast +
blend + grade could shave passes later, but CI graph fusion already
collapses much of this; Metal is a Phase-3 optimisation only if §12
profiling shows CI pass count, not inference, is the bottleneck. Do not
start with Metal.

## 5. Preview and export integration

### 5.1 Preview

No structural change: builder installs `LookVideoCompositor` when a look
*or any clip mask* is present (today: look only — a masked-but-ungraded
preview must still get the custom compositor), writes per-instruction
mask config + segment index + orientation, and the global-slot fallback
gets the same treatment as the look (preview value, never disturbing an
in-flight export). Preview canvas is already capped at 1080×1920/60 fps,
which bounds the realtime cost (§7). Lyrics/watermark remain JS overlays
on top — correct order for free.

### 5.2 Export — spike first, fallback ready

**Preferred (spike-gated):** when any clip has masking, the export build
installs `LookVideoCompositor` on the export composition itself, with
per-instruction mask config exactly as preview, and grade folded into the
same pass (so `pendingGrade` becomes nil — the transcode must not grade a
second time). The animation tool is *suppressed* in this build
(`includeAnimationTool: false` path already exists for the repair
ladder); if lyrics/watermark are present, `overlaysPending = true` forces
the existing transcode burn-in. Encode count: High + mask, no overlays =
**1 encode** (better than today's High + look = 2); + lyrics = 2;
TikTok tier = 2 (size transcode, no re-grade, no re-mask). Repair ladder
builds go through the same builder, so repaired masters are masked too,
and their overlays burn in as today.

The unproven bit is precisely: `AVAssetExportSession` + custom
compositor (+ no animation tool) on this composition shape. The
2026-11-10 crashes were the *factory filter* compositor, and the
transcode already proves custom-compositor + animation-tool combine in a
reader output. Spike criteria in §12. If it throws, corrupts, or stalls:
**Fallback (proven pattern):** `pendingMask` (per-segment resolved config
+ segment time ranges) travels to the transcode; the transcode
composition is split into per-segment instructions over the bare master
(no burned overlays — `overlaysPending` forced), each carrying its
segment's mask config, state reset at segment boundaries, grade after
mask in the same compositor, burn tool on top. Known parity caveats vs
preview: crossfade frames are masked as a composite (both people in one
matte, one background) instead of per-layer, and dip frames need the
mask applied *before* the dip darkening which the finished master has
already baked — dips will look wrong (bright background, dark person)
unless dip segments are excluded from masking in fallback mode. That
caveat is why the spike matters.

Either way: masking forces no extra encode beyond what look/lyrics/size
already force, except fallback mode always transcodes (like grade today).

### 5.3 What does not change

EDL, shuffle, sync offsets, audio path, capture, export tiers/bitrates,
progress/cancel plumbing (masking rides existing stages; if accurate
export makes renders long, progress already covers the session stage).
`edlToCompositeRequest` gains one option (§9); callers that don't pass it
(record calibration preview) get exactly today's request.

## 6. Temporal smoothing and edge quality

### 6.1 Temporal

Three layers, in order of importance:

1. **Stateful request reuse** (§4.3) — free, helps most at `.fast`.
2. **Mask decimation + hold**: sample every Nth frame (N=2 at 60 fps,
   N=1 at 30 fps; resolved in JS, identical preview/export), reuse the
   processed mask for held frames. Halves inference cost; edge lags
   motion by ≤1 frame (16 ms) — invisible next to mask softness. Do
   **not** crossfade between sampled masks: linear mask blending during
   fast arm movement produces double-edge ghosting (the existing 2 fps
   Extra Styles masks smear for this reason). Hold is better.
3. **EMA on the mask**: `smoothed = α·mask + (1−α)·prev`, α ≈ 0.7,
   applied at mask resolution before upscale (two `CIColorMatrix` scales
   + `CIAdditionCompositing`, rendered into a pooled OneComponent8
   buffer). Kills single-frame edge flicker/holes; α too low ghosts
   fast limbs. Reset on discontinuity (§4.3). Make α an internal
   constant first; expose only if device tests demand a slider.
   Motion-adaptive α (compare mask delta) needs a CPU readback — skip v1.

Preview scrubbing note: a seek lands on an arbitrary frame; first frame
after reset uses a fresh request (no temporal help) — edges may differ
slightly from export's played-through sequence. Acceptable; parity
guarantee is "same config, same sampling, sequential playback".

### 6.2 Edge feather / hair

Vision mattes are soft-alpha already; the failure modes are (a) halo of
original background colour fringing the silhouette, (b) hair strands
either eaten or blobby, (c) edge shimmer. Standard treatment, all at
canvas scale (multiply by `renderWidth/1080` so 4K and 720p tiers match
visually):

- **Contract** (`edgeContractPx`, default ~1 px at 1080 wide):
  `CIMorphologyMinimum` (erode) by that radius to pull the matte inside
  the fringe. Negative values (expand, `CIMorphologyMaximum`) available
  in the model for when the matte eats hair/shoulders.
- **Feather** (`featherPx`, default ~1–1.5 px): `CIGaussianBlur` on the
  mask after upscale to source extent. More feather = softer, more halo;
  less = cut-out sticker look. One UI slider maps to both numbers.
- **Contrast firm-up**: gentle S-curve on mask alpha (`CIColorControls`
  contrast ~1.1–1.3 on the mask, or gamma) so semi-transparent interior
  pixels go solid while the edge band stays soft. Tune on device with
  real hair against a busy background; these defaults are starting
  points, not truths.
- **Hair reality check**: at `.balanced`, fine flyaway hair will not
  survive as strands — it becomes a soft edge mass. `.accurate` is
  visibly better. No amount of feathering recovers detail the matte
  doesn't contain; the honest v1 answer is balanced-for-speed with
  accurate available for export, and UI copy that doesn't overpromise.
  Phase-3 option if hair matters: guided-filter refinement
  (`MPSImageGuidedFilter` with the source as guide) to snap the matte
  to image edges — real GPU cost and complexity, only on evidence.
- **Colour spill**: semi-transparent edge pixels carry original
  background colour (green wall → green fringe on hair). Generic despill
  isn't possible without knowing the spill colour; contraction is the
  practical mitigation. Document, don't engineer around it in v1.

## 7. Performance budget — 1080×1920 @ 60 fps

Frame budget: **16.7 ms**. Existing costs (from preview audit): BGRA
frame is 8.3 MB; decode + format conversion + grade + render at 60 fps
already moves ~0.5 GB/s each way before masking. Masking adds, per
sampled frame: optional Vision-input downscale render (¼–½ res, GPU,
~sub-ms), Vision inference (the unknown), mask EMA + morphology + blur +
blend (a few GPU passes over ≤2 MP, ~1–2 ms total, mostly overlappable
in the CI graph).

Inference estimates — **unmeasured, to be replaced by §12 spike data**.
Apple publishes nothing; these ranges are planning assumptions based on
the quality levels' intended uses (fast = streaming, balanced =
frame-by-frame video, accurate = stills) on recent silicon:

| Level | Assumed ms/frame (A17–A19 class) | At 30 Hz sampling, amortised/frame | Preview 60 fps verdict | Export 30 s/60 fps added time |
|---|---|---|---|---|
| `.fast` | ~3–8 | ~2–4 ms | Comfortable | ~5–15 s |
| `.balanced` | ~8–20 | ~4–10 ms | Tight but plausible; decimation is load-bearing | ~15–35 s |
| `.accurate` | ~30–100+ | n/a (export only) | No | ~1–3 min |

Consequences baked into the design:

- Decimation (§6.1) is not optional for preview; neither is the existing
  1080×1920 preview canvas cap. 4K projects preview masked at 1080p and
  export masked at 4K — mask *config* identical, pixel count differs,
  same as grade today.
- Vision input capped at 1280 long edge (§4.1): feeding 4K frames to the
  model buys nothing (mask comes back small anyway) and costs copies.
- Adaptive degradation in preview only: if sampled-frame inference
  repeatedly exceeds budget (measure with `CACurrentMediaTime` around
  `perform`, rolling average), step down: N=2→3→4, then
  `.balanced`→`.fast`. Export never adapts (offline, determinism over
  speed) except thermal (§10). Adaptation state must not leak into the
  export request — it lives in the compositor instance.
- Export is serial through the compositor: added time ≈ frames ×
  inference. Progress bar already covers the session; accurate-mode UI
  must warn about render time before the user commits.
- Memory: held/EMA masks at mask res (≤ ~1 MB), pooled buffers, one
  background image — trivial next to existing BGRA pools. No per-frame
  allocations in the hot path (reuse filters like `LookGradeFilterCache`;
  extend that cache rather than adding a parallel one).

## 8. Data model (JS, persisted)

Project-level default + per-take override, resolved in JS; native only
ever sees fully-resolved per-clip config (same philosophy as looks and
lyric styles: "the engine applies the numbers blindly").

```ts
// src/types.ts
export type PersonMaskBackgroundKind = 'blur' | 'color' | 'gradient' | 'image';

export interface PersonMaskConfig {
  enabled: boolean;
  kind: PersonMaskBackgroundKind;
  /** blur: radius in px at 1080-wide canvas. Default 40. */
  blurRadius?: number;
  /** color / gradient stops, #RRGGBB. */
  color?: string;
  gradientFrom?: string;
  gradientTo?: string;
  /** gradient angle, degrees. Default 180 (top→bottom). */
  gradientAngleDeg?: number;
  /** image: sandbox file:// URI (copied on pick, like track/takes). */
  imageUri?: string;
  imageName?: string;
  /** Edge treatment at 1080-wide scale. Defaults feather 1.25, contract 1. */
  featherPx?: number;
  edgeContractPx?: number;
  /** 'balanced' default; 'accurate' = export opt-in; 'fast' = fallback only. */
  quality?: 'balanced' | 'accurate';
}

// Project.personMask?: PersonMaskConfig      — absent = off (old projects)
// Take.personMask?: PersonMaskConfig | null  — absent = inherit project,
//                                              null = explicitly off for
//                                              this take, object = override
```

Resolution order: take override → project → off. (Per-segment override is
deliberately not in v1; the EDL stays untouched — masking is a take/project
property like the look, not a timeline property. If per-cut backgrounds are
wanted later, `EdlSegment.personMask` slots into the same resolution chain
above take.) Persistence: plain JSON fields on Project/Take; the sanitizer
(`src/lib/persistence.ts`) must validate kind/numbers/hex and drop
malformed configs to absent — old files without the fields load as off,
new files opened by old builds ignore the keys. Background image file
lifecycle follows the track pattern: copy into sandbox on pick; deleting
the config does not need file cleanup in v1 (same as song library copies),
but project deletion should sweep it if/when take files are swept.

UI placement (for the redesign, not designed here): Editor "Background"
panel next to Look (project config + quality), per-take override in the
take preview card. One primary action, ≤5 elements per the standing
simple-pages direction: kind picker, one slider (blur/feather by kind),
colour/image pickers as needed.

## 9. JS ↔ native API surface

Mirror the look pattern exactly: resolved numbers cross the bridge, field
names match character-for-character both sides (bridge converts by name;
a mismatch silently empties the field — the lyric record's documented
trap).

```ts
// modules/mvmt-compositor/src/index.ts
export interface ResolvedPersonMask {
  kind: 'blur' | 'color' | 'gradient' | 'image';
  blurRadius: number;          // px at 1080-wide, native scales
  color: string;               // #RRGGBB, always sent (defaults folded)
  gradientFrom: string;
  gradientTo: string;
  gradientAngleDeg: number;
  imageUri: string | null;
  featherPx: number;
  edgeContractPx: number;
  quality: 'fast' | 'balanced' | 'accurate';
  /** Sample mask every Nth frame, hold between. 2 at 60fps, 1 at 30. */
  sampleEveryNFrames: number;
}

export interface CompositeClipInput {
  // …existing fields…
  /** Resolved person-mask config for this clip. Absent/null = unmasked. */
  personMask?: ResolvedPersonMask | null;
}

export interface CompositeResult {
  // …existing fields…
  /** True when masking was requested and applied to ≥95% of frames. */
  appliedPersonMask?: boolean;
  /** Fraction of frames actually masked (0..1), measured natively. */
  personMaskFrameRatio?: number;
}

/** Capability probe for UI gating. Null in Expo Go / module absent. */
export function getPersonMaskCapability(): Promise<{
  supported: boolean;
  reason?: string;             // 'unsupportedDevice' | 'visionError' | …
} | null>;
```

```swift
// MvmtCompositorModule.swift — records mirror the TS above field-for-field
struct PersonMaskRecord: Record {
  @Field var kind: String = "blur"
  @Field var blurRadius: Double = 40
  @Field var color: String = "#101114"
  @Field var gradientFrom: String = "#101114"
  @Field var gradientTo: String = "#2A2D34"
  @Field var gradientAngleDeg: Double = 180
  @Field var imageUri: String? = nil
  @Field var featherPx: Double = 1.25
  @Field var edgeContractPx: Double = 1
  @Field var quality: String = "balanced"
  @Field var sampleEveryNFrames: Int = 2
}
// CompositeClipRecord gains: @Field var personMask: PersonMaskRecord? = nil
// MvmtVideoCompositionInstruction gains:
//   var mvmtPersonMask: PersonMaskRecord?   (per-instruction, §5.1)
//   var mvmtSegmentIndex: Int               (discontinuity detection)
//   var mvmtVisionOrientation: Int          (CGImagePropertyOrientation raw)
// CompositeResultRecord gains appliedPersonMask / personMaskFrameRatio.
// New AsyncFunction("getPersonMaskCapability") — see §10.
```

JS plumbing: `edlToCompositeRequest` gains
`personMaskForTake?: (takeId: string) => ResolvedPersonMask | null`,
resolved by a new `src/lib/personMask.ts` (config → resolved numbers,
defaults folded, quality/sample-interval by frameRate and preview-vs-export
context). Editor and Export screens pass the same resolver — one shared
request shape, preview == export by construction, as with the look.
Native sanitises everything anyway (clamp radii/feather, unknown kind →
unmasked layer, unloadable image → colour fallback), because a stale or
hand-built request must degrade, never crash — same discipline as clip
speed and transition halves.

No new events in v1. If preview adaptation (§7) steps quality down, that
is invisible-by-design; if masking is entirely unavailable on device, the
capability probe gates the UI up front instead of an event after the fact.

## 10. Fallback devices, thermal, failure discipline

- **Capability**: API exists iOS 15+; app floor 16.4. Oldest supported
  hardware (A11) has a first-gen Neural Engine; whether person
  segmentation runs acceptably — or at all — there is unproven.
  `getPersonMaskCapability` probes once (construct request, check
  `supportedOutputPixelFormats()`, run one inference on a small synthetic
  buffer) and caches the verdict; UI hides/disables Background with a
  plain explanation when unsupported. A probe pass doesn't guarantee
  per-frame success, hence the result-ratio reporting (§9).
- **Per-frame failure**: Vision throw / empty results / nil mask → render
  that layer unmasked, count it, keep going. Latch: after N consecutive
  failures, stop attempting inference for that composition (don't burn
  15 ms/frame failing) and report ratio accordingly. Export still
  delivers; JS warns when `appliedPersonMask` is false but was requested.
- **Thermal / Low Power**: check `ProcessInfo.thermalState` at composition
  build and periodically in preview; `.serious`/`.critical` or Low Power
  Mode → preview steps to `.fast` + higher decimation. Export: finish at
  requested quality unless `.critical`, then step down rather than risk
  a jetsam/thermal kill mid-render — and say so via the result ratio /
  a `personMaskQualityReduced` flag if this path is built. (No thermal
  handling exists in the module today; this is new but small.)
- **Simulator / Expo Go**: module absent in Expo Go (existing gate);
  simulator Vision behaviour is not representative — capability probe
  result there must not be trusted for device claims.
- **Memory pressure**: mask state is small; the risk is BGRA pools at 4K
  which already exist. No new large allocations.

## 11. Risks and failure modes

| Risk | Impact | Mitigation |
|---|---|---|
| `.balanced` inference > budget on target device | Preview judder at 60 fps (the exact complaint of 2026-12-24) | Decimation + adaptive step-down (§7); spike measures before defaults lock; `.fast` preview fallback |
| Export-composition custom compositor spike fails | Fallback transcode path; dip/crossfade parity caveats | §5.2 fallback designed now, not improvised later |
| Orientation sign errors (front camera, landscape imports) | Mask rotated/mirrored vs person — glaring | §4.2 + device matrix incl. imported landscape + front/back takes |
| Person missed (low light, back to camera, partial frame, similar colours) | Background replaces the person — worst-looking failure | Empty-mask detection: if mask coverage < ~0.5% for sustained frames, fade masking out for that segment rather than showing empty background; UI copy sets expectations |
| Held objects cut away (mic/phone/guitar) | Floating hands, missing mic | Inherent to semantic person mask; document in UI copy; instance/foreground mask is the v2 answer |
| Multiple people | All kept (semantic) | Correct default for v1; per-person is v2 |
| Hair halo / spill / shimmer | Cheap-looking edges | §6.2 treatment + accurate opt-in; tune on device, not in theory |
| Accurate export render time | Minutes-long export, user thinks it hung | Warn in UI with estimate from duration × fps; progress already wired |
| Silent unmasked delivery | User ships wrong video | `appliedPersonMask` + ratio in result; JS warning (§9) |
| Concurrent preview/export state bleed | Wrong background in export | Per-instruction config (§5.1), same fix as look P0-1; global slot export-priority fallback only |
| Extra Styles removal deletes `ExtraStylesMasks.swift` mid-implementation | Lost reference code / merge pain | This doc records the salvageable parts; implement masking in new file `PersonMasking.swift`, touch `MvmtCompositorModule.swift` minimally |
| Vision revision changes edges in future iOS | Look changes under user | Pin revision 1 (§2); cache keys (if precompute ever lands) include recipe version |

## 12. Spike + device test plan (before locking defaults)

Spike (throwaway branch, Jaizon's iPhone 17 Pro Max; older device if
available):

1. **Inference timing**: balanced/fast/accurate ms/frame (mean/p95) on
   1080×1920 and downscaled 720×1280 inputs, sustained 60 s (thermal),
   plus returned mask dimensions per level. Pass: balanced amortised
   cost fits §7 budget with decimation; else defaults change.
2. **Export composition**: masked + graded export, with and without
   lyrics/watermark, High and TikTok tiers; verify no throw/corruption,
   audio whole, overlays on top, dip/crossfade correct. Pass = §5.2
   preferred path; fail = fallback.
3. **Orientation**: front/back camera takes, landscape import, 4K take.
4. **Edge quality**: hair against busy background, fast arm movement,
   low light, mic in hand — balanced vs accurate stills + motion.
   Tune feather/contract/contrast/α from this, not from theory.
5. **Preview smoothness**: masked 60 fps preview side-by-side with
   unmasked; scrub/seek/loop behaviour; long preview thermal.

Then implementation phases:

- **Phase 1**: native engine (`PersonMasking.swift`: Vision wrapper,
  state, edge treatment, backgrounds) + compositor integration +
  records + capability probe. Compile via CI; device pass per matrix.
- **Phase 2**: JS model/resolver/persistence sanitizer + unit tests
  (resolution order, sanitisation, request shape) + Editor Background
  panel + per-take override + export warning/estimate copy.
- **Phase 3 (only on evidence)**: guided-filter hair refinement, Metal
  kernel fusion, video backgrounds, instance-mask person selection,
  precomputed mask tracks (below).

**Precompute alternative (designed, not recommended for v1):** per-take
mask track computed once (balanced/accurate, 15–30 Hz) and cached —
deterministic scrubbing, accurate preview, inference cost paid once per
take instead of per preview/export. Rejected for v1 because storage is
the problem: raw 540×960 masks at 30 Hz ≈ 0.9 GB/min/take; even HEVC
grayscale mask video (≈1–3 Mbps, 8–22 MB/min) needs a second synced
composition track per segment, cache invalidation, and prepare-progress
UX before preview shows anything. The existing 2 fps/270×480 cache is
the cautionary tale at the other extreme. Revisit if live inference
fails the spike or accurate-in-preview becomes a requirement; the
per-instruction config design (§9) survives the switch — only the mask
source changes.

## 13. Open product decisions for Jaizon

1. Background locked to canvas vs following each take's crop (§4.1 note).
   Recommendation: follow take (source space), simpler and predictable.
2. Grade applies to background too, or background colour stays exact
   (§4.1). Recommendation: whole-frame grade.
3. Accurate quality: export-only opt-in with render-time warning, or
   balanced everywhere for strict preview == export. Recommendation:
   opt-in, clearly labelled.
4. v1 background kinds: blur + colour + gradient + image — enough, or is
   a video background the actual point? (Video = significantly more work.)

## Sources

- Apple, `VNGeneratePersonSegmentationRequest` documentation —
  https://developer.apple.com/documentation/vision/vngeneratepersonsegmentationrequest
- Apple sample, "Applying Matte Effects to People in Images and Video"
  (`.balanced` per live frame, `CIBlendWithMask`) —
  https://developer.apple.com/documentation/vision/applying-matte-effects-to-people-in-images-and-video
- Apple sample, "Segmenting and colorizing individuals from a surrounding
  scene" (instance mask iOS 17+, ≤4 people) —
  https://developer.apple.com/documentation/vision/segmenting-and-colorizing-individuals-from-a-surrounding-scene
- WWDC21 session 10040, "Detect people, faces, and poses using Vision"
  (stateful request, temporal smoothing at `.fast`, quality-level
  guidance, pin revision) — transcript via
  https://nonstrict.eu/wwdcindex/wwdc2021/10040/
- Expo SDK 58 reference (iOS 16.4+ floor) —
  https://docs.expo.dev/versions/unversioned/
- Repo: `modules/mvmt-compositor/ios/MvmtCompositorModule.swift`
  (builder, `LookVideoCompositor`, per-instruction params, repair ladder,
  transcode), `ExtraStylesMasks.swift` (existing Vision use),
  `docs/audits/preview-quality-audit.md`, `docs/audits/export-pipeline.md`,
  `docs/audits/extra-fx-removal-map.md`, `src/lib/edl.ts`, `src/types.ts`.
