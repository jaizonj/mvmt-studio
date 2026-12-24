# Mask Edge Quality — Alpha Matting Refinement Pipeline

Date: 2026-12-24. Companion to `person-masking-research.md` (precompute Vision masks, composite in custom compositor). This doc is the **edge-quality spec**: how to stop background fade-through/bleed and get clean hair/locs, hands, and same-color cases. No code changed; swarm implements.

## The core problem, named precisely

"Background fading through" is three different defects. Each has a different fix — do not treat them as one slider:

1. **Semi-transparent core** — interior of the person has alpha < 1 (Vision soft matte is not solid inside, especially dark clothing, shadowed side, low light). New background shows through the body. Fix: **alpha levels / core solidification** (crunch white point), not feather.
2. **Fringe / halo** — a 1–4px rim of *original* background color clings outside the true edge (mask slightly too big, or soft edge pixels are color-contaminated). Reads as a glow outline over the new background. Fix: **choke + color decontamination (despill/unmix)**.
3. **Edge crawl / flicker** — per-frame independent masks jitter ±1–2px; edge shimmers in motion. Fix: **temporal smoothing + choke** (choke hides crawl by moving the edge inside the stable region).

Pro keying practice (After Effects/Keylight workflow) builds a matte in pieces — soft matte for hair/detail, solid **core matte** for the interior — and fixes spill on the *color*, never by choking alpha alone. MVMT should copy that structure in one automated pipeline.

## Pipeline (per frame, in compositor; masks precomputed)

All radii in pixels at 1080-wide canvas; scale by `canvasWidth/1080`. Work in linear-light premultiplied space end-to-end (CI does this if color management is consistent — verify working color space, a gamma-space blend is itself a fringe source).

```
Vision mask (540x960 stored)
  → 1. Upscale to canvas (CIEdgePreserveUpsample w/ foreground guide, fallback Lanczos)
  → 2. Alpha levels: black point 0.08, white point 0.82, gamma 1.0   [solidify core]
  → 3. Core/soft split:
        core  = levels(mask, white 0.55) then erode 3px then blur 2px (inward only)
        soft  = mask as-is
        alpha = max(core, soft)          [solid interior, hair detail preserved]
  → 4. Guided refinement (quality tier): joint bilateral / guided filter,
        guide = foreground luma+chroma, radius 4, eps tuned (below)
  → 5. Choke: erode 1.5px default (CIMorphologyMinimum on alpha-as-white)
  → 6. Feather: gaussian sigma 0.8px default (edge ramp ≈ 3px)
  → 7. Temporal: masks pre-smoothed at precompute (EMA); no per-frame work here
  → 8. Color decontamination on foreground edge band (despill/unmix, below)
  → 9. Light wrap from new background into edge band
  → 10. Blend: out = fg*alpha + bg*(1-alpha), premultiplied, linear
  → then Look grade (existing), lyrics/watermark (existing)
```

Order matters: levels before choke (choking a soft mask just moves the fringe), decontamination before light wrap (wrap adds new-bg color, despill removes old-bg color — reversing reintroduces old color), feather last among alpha ops.

### 1. Upscale: use the image as guide
Stored mask 540×960 → 1080×1920 is 2×. Plain bilinear = soft, blobby edge that no later step fully fixes. **`CIEdgePreserveUpsampleFilter`** (iOS 12+) takes `inputImage` (full-res guide = foreground frame) + `inputSmallImage` (mask) and snaps the upscaled mask to real image edges — this is Apple's built-in guided upsampling and the single biggest free quality win. Verify parameter names/semantics against current SDK headers at implementation; fallback Lanczos (`CILanczosScaleTransform`) if unavailable. Note: it expects the small image to be a *blurred/downsampled version of the guide* in its original depth-map use; with a mask as small image it still edge-snaps, but validate on device footage — if it halos, fall back to guided filter (step 4) at full res.

### 2–3. Alpha levels + core/soft split (kills fade-through)
- Levels: `alpha' = clamp((alpha - 0.08) / (0.82 - 0.08))`. Anything Vision called ≥0.82 becomes fully opaque — interior solid. Below 0.08 → fully transparent — kills faint background ghosts/haze around subject.
- Core matte: harder levels (white point 0.55), erode 3px (`CIMorphologyMinimum` radius 3 on white-on-black alpha), blur sigma 2px *but masked to inside the core* so blur never expands alpha outward (blur a duplicate, composite with `CIMinimumCompositing` against unblurred core). `alpha = max(core, softLevels)`.
- Result: body 100% opaque even where Vision was 0.7; hair/edge band keeps original soft gradient.
- User slider mapping: **"Solid"** or fold into Edge slider — do not expose levels raw. Internal only, maybe quality-tier presets.

### 4. Guided refinement (hair/locs, shoulders)
Vision mask edges don't follow individual locs/strands; the foreground image does. Guided filter: alpha filtered with guide = foreground (luma + chroma), so alpha transitions snap to actual color edges.
- Implementation options, in order of preference:
  a. **Custom Metal compute / CIKernel** guided filter (box-filter based, O(1) per pixel): radius r=4, eps=0.01 (in normalized linear RGB guide space; tune 0.002–0.05). Two box blurs via MPSImageBox or CIBoxBlur at half res for speed.
  b. **Joint bilateral** via `CIMaskedVariableBlur`-style tricks — not a true joint bilateral; skip.
  c. MPS has no direct guided filter; `MPSImageGuidedFilter` **does exist** in MetalPerformanceShaders (iOS 12+) — check availability/parameter semantics in SDK; if usable it is the fastest correct path.
- Apply guided refinement **only in the edge band** (alpha between 0.02 and 0.98 dilated by ~6px) — interior/exterior untouched, cost bounded, no texture imprinting into solid areas. Band mask = dilate(alpha>0.02) − erode(alpha>0.98)... practically: `band = morphologyMaximum(alpha,6) - morphologyMinimum(alpha,6)` thresholded.
- Locs note: thick strands = favorable. Guided filter with chroma guide separates dark locs from dark background better than luma-only when background is warm/bright; when background is also dark, see same-color section.

### 5–6. Choke + feather (defaults + slider)
- Default choke **1.5px**, feather **sigma 0.8px** at 1080 wide. Choke via `CIMorphologyMinimum` (erode white alpha) radius = choke; negative choke (spread) via `CIMorphologyMaximum`.
- One user slider **Edge** −2..+2 mapping to choke 3.5px..−0.5px and feather sigma 0.4..1.6px inversely (tighter edge = less feather). Default 0 = values above. This matches Lightroom-panel simplicity: one slider, not three.
- Motion-blurred hands: choke eats blurred fingers first. Mitigation: choke scaled down where local mask gradient is wide (soft region = motion blur or hair): `chokeLocal = choke * (1 - softness)` where softness from mask gradient magnitude in band. Implement in the Metal kernel if custom; with CI-only, accept default and let Edge slider rescue. Flag as quality-tier enhancement.

### 7. Temporal stability
At precompute (per research doc): EMA α=0.6 toward new mask, reset on area jump >25% or scene cut; optional median-of-3 on alpha in band only. Interpolation between stored samples must be **in alpha space after levels**, or fade-through pulses at sample boundaries. Never interpolate color.

### 8. Color decontamination / despill (kills old-background rim)
Edge pixels are a mix: `observed = fg*a + oldBg*(1-a)`. Even with perfect alpha, using observed color double-counts old background → rim of old room color around subject.
- Estimate old background color per frame: sample foreground frame in ring just outside mask (dilate alpha 8px minus dilate 2px), robust median color → `oldBg`. (Per-pixel local estimate is better; global median is the cheap start, local blurred ring sample is the upgrade.)
- Unmix in edge band: `fgClean = clamp((observed - oldBg*(1-a)) / max(a, 0.15))`, blend strength by band weight `w = 4*a*(1-a)` (peak at a=0.5, zero in solid/empty). Cap correction magnitude to avoid color explosions at low alpha.
- Preserve skin: reduce despill strength where pixel is warm skin-like (R>G>B and hue in skin range) — despill must not gray out face/hands at edge.
- This replaces classic green-screen despill: oldBg is whatever the room was (warm wall, window light), estimated automatically. No user control; internal, strength 0.8 default.

### 9. Light wrap (sells the composite)
New background light bleeds onto subject edge: `wrap = blur(bg, sigma 6px)`, applied in inner edge band (alpha high but within ~4px of edge): `fg = mix(fg, wrap, wrapStrength * edgeBandInner)`, default strength **0.25**, slider **Glow/Wrap** 0..1 maybe folded into Background panel as second slider. Two-band variant (wide faint + narrow strong on highlights) is pro practice; single band is fine v1. Wrap color must come from the *actual new background frame* (video/poster), blurred — for moving poster, use its current frame.
- Also match overall: optional auto exposure/white-balance nudge of fg toward bg luminance (strength ≤0.3) — "light match" from brainstorm. Keep subtle; Look grade runs after and can fight it, so apply light match before grade at low strength.

## Same-color background cases
Hardest case: dark locs/clothing against dark room, skin against warm wood, white shirt against bright window. Vision uses semantics, not just color, so it degrades gracefully — but edges get uncertain (alpha ~0.5 wide band).
- Levels+core split already forces a decision; guided filter with chroma guide helps where hue differs even if luma matches.
- Adaptive choke: where band is wide (uncertain), choke more (+1px) — a slightly tighter clean edge beats a wide mushy one.
- Shooting guidance in UI (one line, Background panel): "Plain background + light on you = cleanest cut." Front light separates subject from any background.
- Instance mask (iOS 17+) phase 2 helps when another person/object merges with subject.
- Do NOT add user "refine brush" in v1; Edge slider + guidance covers most.

## Motion blur (hands gesturing — core use case)
Performing to camera = fast hands. Blurred hand pixels are genuinely semi-transparent; correct alpha there is fractional.
- Vision tends to either include blur as solid (chunky ghost hand) or cut it (fingers vanish). Levels white point 0.82 keeps partial alpha in blur band; core matte must NOT solidify hands — core erosion 3px helps (thin blurred fingers erode away from core, stay in soft matte).
- Feather slightly larger is correct here; adaptive choke (step 5) protects fingers.
- Temporal EMA α=0.6 can ghost fast hands (mask lag). Use motion-adaptive EMA: where mask changed a lot vs previous, trust new mask (α→0.9); where stable, smooth hard (α→0.4). Implement at precompute.

## Parameters summary (defaults, 1080-wide canvas)

| Parameter | Default | Range / notes |
|---|---|---|
| Mask store res | 540×960 | 270×480 preview-only tier |
| Levels black / white | 0.08 / 0.82 | internal |
| Core white point / erode / blur | 0.55 / 3px / σ2 inward | internal |
| Guided filter r / eps | 4 / 0.01 | quality tier; band-only |
| Choke | 1.5px | Edge slider −2..+2 → 3.5..−0.5px |
| Feather σ | 0.8px | coupled to Edge slider |
| Temporal EMA α | 0.6 adaptive 0.4–0.9 | precompute |
| Despill strength | 0.8, skin-preserved | internal |
| Light wrap strength / blur | 0.25 / σ6px | optional slider |
| Light match | ≤0.3 | internal, pre-grade |

Quality tiers: **Standard** = levels+core+choke/feather+despill+wrap (all CI, cheap). **High** (export option / capable device) = + guided refinement + accurate-mask precompute. Preview uses same stored masks; tier difference must not change edge position visibly (parity) — guided filter only sharpens within band.

## Implementation notes for swarm
- Cache all CIFilter instances (existing audit finding: per-frame filter allocation = lag). Morphology/blur filters reused; parameters set per frame.
- One CIContext, GPU; render mask chain at canvas res but band ops can run cropped to subject bounding box (dilated) — big saving when subject is centered portrait. Compute bbox from mask at precompute, store per sample.
- Alpha as single-channel where possible; CI will promote to RGBA — accept, or Metal kernel for levels+choke approx+despill+wrap fused in one pass (best perf, more code). Fused Metal compute kernel is the endgame; CI chain is v1.
- Failure discipline unchanged: any step fails → fall back to previous alpha; total failure → unmasked foreground. Never black, never crash, finish once.
- No global mutable slots for mask config (compositor audit P0 race) — config keyed by composition/request.
- Premultiplication: verify fg pixel buffer format from AVFoundation (32BGRA, premultiplied?) and CI working space; double-premultiply = dark fringe, un-premultiply error = bright fringe. Add a unit visual test: white bg, black subject, check edge pixel values.

## Test cases (device, Jaizon's footage profile)
1. Locs against bright window / dark room / warm wall — edge detail, no halo.
2. Fast hand gestures across face/body — fingers intact, no ghost, no vanish.
3. Dark hoodie, dark background — core solid (no fade-through), edge separated.
4. White/light shirt, bright background — no blowout fringe.
5. Skin edge against warm wood/orange wall — despill doesn't gray skin.
6. Neon Tokyo background (bright saturated) — light wrap sells it, no old-room rim.
7. Moving poster still — wrap/parallax coherent, no edge swimming.
8. Low light indoor — noise doesn't crawl at edge (temporal test, 10s static).
9. Second person enters frame — merged mask behavior acceptable/documented.
10. Preview vs export frame-grab diff — same edge position/alpha (parity).
11. Scrub/seek/shuffle segment boundaries — mask time mapping exact, no 1-frame lag.
12. Sustained 60fps preview 2min — thermals/frame drops with grade+mask+lyrics on.

Pass bar: at normal phone viewing distance, no visible rim, no fade-through, no crawl. Pixel-peeped perfection is not the bar; social-video clean is.

## Sources
- Apple matte effects sample + Vision segmentation (see person-masking-research.md)
- Pro keying workflow: core/soft matte split, spill fixed on color not alpha, light wrap — After Effects compositing expert notes: https://www.agskills.dev/scenario-labs/skills/scenario-after-effects-compositing?file=references%2Fexpert-notes.md
- Matte choker parameter semantics (choke/feather/levels): https://www.brainmodular.com/manuals/hh7/en/modules/video/video-mix-matte-choker
- CI filter availability (morphology, masked variable blur, edge-preserve upsample): https://apple-docs.everest.mt/docs/apple-archive/documentation/GraphicsImaging/Reference/CoreImageFilterReference/
