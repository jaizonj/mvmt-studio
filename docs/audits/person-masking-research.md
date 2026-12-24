# Person Masking / Background Replacement — Research

Date: 2026-12-24. Scope: masked performer over ambient location video / saved video / static image, per-take, in MVMT Studio (Expo RN + Swift compositor). Read-only research; no code changed. Working tree was being edited by parallel swarm agents during inspection — line numbers approximate, re-grep before implementing.

## TL;DR recommendation

**Precompute masks per take offline (Vision `.accurate`), cache them, composite in the custom compositor.** Do not run Vision live per frame in preview. This gives export-grade edges in preview too (preview == export parity), zero per-frame inference cost at 60fps, and temporal smoothing can be applied over the whole sequence before playback. The codebase already contains 70% of this pattern in `ExtraStylesMasks.swift` (being removed with Extra FX — **salvage it before deletion**).

Set expectations honestly: no on-device segmentation is "perfect" green screen. Hair strands, motion-blurred hands, and similar-color backgrounds will fringe. With accurate masks + feather/choke + temporal smoothing + light wrap, results read as clean pro cutout for social video — that is the achievable bar.

## Options compared

### 1. Vision `VNGeneratePersonSegmentationRequest` (iOS 15+)
- Single mask, all people merged. `qualityLevel`: `.fast` / `.balanced` / `.accurate`; `outputPixelFormat = kCVPixelFormatType_OneComponent8`.
- Apple guidance: accurate = computational photography/stills, balanced = frame-by-frame video, fast = real-time streaming. Apple's own live-video matte sample uses `.balanced`.
- Reported costs (secondary sources, older hardware): fast ~10ms @256×144, balanced ~100ms @960×540, accurate ~1s full-res; accurate frame is 64× the pixels of fast. Modern A-series (user's iPhone 17 Pro Max) will be substantially faster, but **balanced per-frame at 60fps (16.7ms budget) is not a safe assumption** — must measure on device.
- Mask is a soft matte (grayscale alpha), not binary — usable directly for blending.
- Deployment target here is iOS 15.5 (podspec), so available everywhere the app runs. No model download, no license issue.

### 2. Vision `VNGeneratePersonInstanceMaskRequest` (iOS 17+)
- Separate masks for up to 4 people, stable instance identity. Apple sample: use instance masks when ≤4 faces, fall back to person segmentation above that.
- Value for MVMT: pick *which* person stays when someone else is in frame; per-person background modes later.
- Cost: availability gate (iOS 17+), more API surface (`VNInstanceMaskObservation.createScaledMask`). Recommend phase 2, behind `if #available`.
- Sibling: `VNGenerateForegroundInstanceMaskRequest` (iOS 17+) segments any prominent subject — useful if props/objects should stay with performer.

### 3. Core Image `CIFilter.personSegmentation()`
- Thin wrapper over the same Vision request; qualityLevel 0/1/2 = accurate/balanced/fast; output mask is red-channel, may differ in size/aspect; blend via `blendWithRedMask`.
- Convenient inside CI graph, but hides timing/caching control and re-runs inference every render of the graph — bad for scrubbing/replay. Not recommended as primary; fine for a quick still/thumbnail.

### 4. Robust Video Matting (RVM) CoreML
- Recurrent model: true alpha matting + foreground color estimate, temporal memory → best hair detail and least flicker of the options. CoreML models exist (MobileNetV3, fixed input sizes e.g. 1280×720 s0.375 fp16/int8; no dynamic resolution).
- **License blocker: GPL-3.0.** Shipping it in the app is a legal decision, not an engineering one. Also adds model size, fixed-aspect handling (9:16 needs custom export), recurrent-state management per take (must process frames in order — scrubbing/seeking complicates preview).
- Verdict: quality ceiling reference only, unless licensing is cleared and Vision quality proves insufficient on device.

### 5. Metal custom matting/refinement
- Not a segmentation source; the refinement layer: guided filter (snap mask edge to image edges — hair/shoulders), feather, choke (erode 1–2px to kill fringe), temporal EMA blend, light wrap (bleed new background color into outer edge pixels so subject looks lit by the scene). All cheap as CI kernels / MPS. This is where "looks pasted on" vs "looks present" is decided.

## Existing code to build on

- `modules/mvmt-compositor/ios/ExtraStylesMasks.swift` — already: Vision `.accurate` person segmentation + face detection, precomputed per take at 2fps, cached in Application Support keyed by path+size+mtime+recipeVersion, 270×480 grayscale PNGs, runtime provider blends adjacent samples by time fraction with 4-slot LRU. **Extra FX removal must salvage/generalize this into a mask engine, not delete it.**
  - Gaps for background replacement: 2fps + linear blend smears fast movement (documented in file); 270×480 is soft for 1080×1920 export edges; PNG-per-sample I/O; CPU byte-blend per frame.
- `LookVideoCompositor` (`MvmtCompositorModule.swift` ~L236): custom `AVVideoCompositing`, composites layer instructions in order over black with CI, then grades. Failure discipline: never throws, degrades to ungraded/black, finishes exactly once. Masking must preserve this.
- Composition builder (~L1453): per-segment instructions, one full-frame layer (track 1), track 2 exists for crossfade heads. Preview installs custom compositor; export leaves composition bare and applies grade in post-render transcode (`pendingGrade`) because factory CI composition + animation tool crashed on device. **Masking must follow the same two-home rule** (preview compositor / export transcode compositor), or prove a new path on device.
- Preview now floors 60fps and caps canvas 1080×1920 (`previewRenderRequest` in NativePreview) — mask composite must fit that budget: one CI blend + refinement at 1080×1920 is fine; per-frame Vision is not.
- Global-slot race already flagged in compositor audit (`LookCompositorStore`): mask config must NOT be another process-global slot read per frame. Key state by composition/request identity or snapshot per render.

## Recommended architecture

### A. Mask precompute (per take, cached)
- Trigger: when user enables background mode on a take (and lazily for takes in a project using it). Progress UI; cancellable; cache hit = instant.
- Sampling: **every frame at export rate is ideal; 15–30fps with interpolation is the practical start.** Measure `.accurate` cost on device first: a 30s take at 30fps = 900 frames; at even 100ms/frame that's 90s precompute — too slow. Likely recipe: `.balanced` at 30fps or `.accurate` at 15fps + temporal interpolation, chosen by device benchmark. Store masks at 540×960 (half of 1080×1920) minimum; 270×480 only for preview tier.
- Storage: single file per take (e.g. raw L8 frames in one `.mask` blob or HEVC-encoded mask video) instead of hundreds of PNGs; key = take identity + recipe version (reuse existing cache-key scheme, bump version).
- Temporal smoothing at precompute: EMA blend α≈0.5–0.7 with previous mask, reset on scene cut / large mask-area jump; optional median-of-3 for flicker. Store smoothed masks so preview and export are identical.
- Failure: frame with no person → empty mask (background only) or hold last mask briefly; never fail the take.

### B. Composite (preview + export, same code)
- Extend custom compositor: for masked segments, foreground layer image + mask (by composition time → take-local time, accounting trim/speed/sync offset) + background image → refined blend → then Look grade → lyrics/watermark as today.
- Background source as an additional composition track (video) or still image layer, time-aligned, looped/trimmed to segment, aspect-fill to canvas. Instruction layers: background first, foreground second; compositor applies mask to foreground only. Crossfade/dip transitions keep working via existing opacity ramps (mask blend inside layer handling, before opacity).
- Refinement chain (CI, cached filters): upscale mask (Lanczos/bilinear) → choke (erode ~1–2px at 1080 wide, user "Edge" slider −2..+2) → feather (gaussian 1–3px) → guided-filter snap (optional, quality tier) → blend → light wrap (background color bleed on edge band, strength slider, default low).
- Per-clip config in composite request: `mask: { enabled, background: {kind: video|image|color, uri}, edge, feather, lightWrap }`. JS owns selection; native resolves mask cache by take URI.
- Fallback discipline: any mask/background failure → unmasked foreground (today's behavior), never black, never crash, finish request exactly once.

### C. Quality settings
- Preview: precomputed masks (same as export) — parity by construction. If precompute not done yet, show unmasked with "Preparing background…" state, or `.fast` live mask as interim only.
- Export: same masks; if user picks "High" quality, optionally re-run precompute at `.accurate`/higher rate before render with progress.
- User controls (simple, Lightroom-panel style): Background picker (Locations / My Videos / Photos / Color), Edge slider, Feather slider. Nothing else.

### D. Bundled ambient locations
- Ship a small set of loopable ambient videos (license-clean: shoot/generate/royalty-free with verified license — do not scrape stock without license check). 1080×1920, seamless loop 10–20s, muted, graded neutral. Download-on-first-use pack to keep IPA size down, cached.
- Suggested locations: Tokyo neon alley rain, NYC rooftop golden hour, beach sunset, forest fog, desert highway, snowy cabin window, studio cyclorama colors, city night bokeh, waterfall, space/stars. (Sourcing is a separate task.)

## Performance budget
- Preview 1080×1920 60fps: mask fetch (interpolated, GPU) + refine + blend ≈ a few full-screen CI passes — comparable to existing Look grade; feasible. CPU byte-blending 540×960 per frame (current provider) is not; move blend to CI/Metal and keep masks as textures/pixel buffers.
- Export offline: same composite; precompute is the added cost, amortized by cache.
- Thermals: sustained 60fps preview with grade+mask on older devices — cap preview canvas already helps; add quality tier fallback (drop guided filter/light wrap first).

## Risks
1. **Edge quality expectations** — hair (user has locs: actually favorable, thicker strands), fast hand motion blur, low light, background same color as clothing/skin. Mitigate: accurate masks, choke/feather defaults tuned on his footage, shooting tips in UI ("plain background + front light = cleanest cut").
2. **Temporal flicker** — per-frame independent masks crawl at edges. Mitigate: precompute smoothing, interpolation, choke.
3. **Sync/time mapping** — mask time must follow trim, speed ramps, shuffle segment source ranges exactly; off-by-one-frame mask = visible edge lag. Test with fast-motion clip.
4. **Global slot race** — do not repeat LookCompositorStore pattern for mask state.
5. **Export path** — animation tool (lyrics/watermark) + custom compositor interaction already caused device crashes; mask composite in transcode must be device-verified with lyrics+watermark+Look all on.
6. **Storage** — mask cache growth; cap + evict LRU, delete with project.
7. **iOS version** — instance masks need iOS 17 gate; base feature on iOS 15.5 segmentation.
8. **Licensing** — bundled location videos and any matting model (RVM GPL) need license verification before shipping.

## Phased plan
1. Salvage mask precompute from ExtraStylesMasks → `PersonMaskEngine`; benchmark quality levels/rates on iPhone 17 Pro Max with real takes (locs, hand motion, indoor light).
2. Composite in preview compositor with still-image + color backgrounds; Edge/Feather sliders; parity check vs export transcode path.
3. Video backgrounds (saved video + bundled locations), loop/trim, light wrap.
4. Instance selection (iOS 17+), guided-filter refinement, high-quality export re-precompute.

## Sources
- Apple, Applying Matte Effects to People in Images and Video: https://developer.apple.com/documentation/vision/applying-matte-effects-to-people-in-images-and-video
- Apple, Segmenting and colorizing individuals: https://developer.apple.com/documentation/vision/segmenting-and-colorizing-individuals-from-a-surrounding-scene
- Kodeco, Person Segmentation in the Vision Framework: https://www.kodeco.com/29650263-person-segmentation-in-the-vision-framework/page/2?page=2
- Robust Video Matting: https://github.com/peterl1n/robustvideomatting/blob/HEAD/README.md
