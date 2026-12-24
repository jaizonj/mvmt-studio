# Chroma Key Engine — Research + Design

Date: 2026-12-24. Status: **design only, no code edited.** Scope: green /
blue / custom-colour keying as the secondary engine beside AI person
segmentation, sharing one standardized matte format, inside the existing
Swift compositor (`modules/mvmt-compositor`). Companion docs:
`person-masking-design.md`, `mask-edge-quality.md`,
`mask-temporal-stability.md`. Line references are to the working tree on
2026-12-24 (concurrent swarm edits) — re-grep before implementing.

## Verdict (short version)

1. **Chroma key is a per-frame GPU point operation, not a precompute.**
   Unlike AI segmentation (offline, cached HEVC matte video in
   `PersonMaskEngine.swift`), a key is a pure function of the current
   frame + parameters. It runs live inside the per-clip stage in
   `Transitions.swift` (`stageClip`, mask acquisition ~line 656) at full
   canvas resolution, every frame, preview and export identical by
   construction. No cache, no recipe version, no prepare step, no
   progress UI. Parameter changes are instant — which is also what makes
   the tuning UI feel professional.
2. **One `CIColorKernel`, fused.** Key distance → alpha ramp → shadow
   term → despill colour correction in a single kernel pass producing
   (a) the standardized matte and (b) a despilled foreground. Core Image
   kernels are already the house style (`MaskEdgeKernels`,
   `MaskEdgeQuality.swift:527+`: "point operations, Metal-backed,
   deterministic"); a raw Metal pipeline exists only as an off-path spike
   (`ExtraStylesMetalSpike.swift`) and is not needed — the kernel is
   ~30 flops/pixel, memory-bound, one read + two writes at 1080×1920.
3. **Key in normalised chroma space, not RGB distance.** Distance in
   (Cb, Cr) after dividing by luminance (or equivalently angle + radius
   in chroma plane) makes the key largely invariant to screen shading —
   that is the uneven-lighting answer, not a bigger tolerance slider.
   RGB-distance keying (the naive tutorial approach) fails exactly on
   real bedroom green screens: vignetted, wrinkled, hot-spotted.
4. **The standardized matte already exists — adopt it verbatim.**
   `MaskEdgeQuality.swift` defines the contract: grayscale image,
   `rgb = alpha, a = 1`, cropped to canvas extent, alpha applied to
   colour in exactly one final blend kernel. Chroma output must be
   byte-for-byte that format so `MaskEdgeRefiner`, `PosterStencilRenderer`,
   transitions, and the blend never know which engine produced the matte.
5. **Combine mode is the differentiator**: AI matte as garbage matte /
   confidence gate, chroma for hair-level detail. `refine` (default when
   both on) = chroma alpha inside the AI-dilated region, AI alpha
   outside it — kills screen-edge artefacts, props, and floor spill
   while keeping chroma's superior edge. Union/intersect are exposed as
   expert options, not defaults.
6. **Despill is not optional and not the existing decontaminate.**
   `MaskEdgeKernels.decontaminate` unmixes old-background colour at
   partial-alpha edge pixels only (weight `4a(1−a)`). Chroma spill is a
   full-frame colour cast on skin/clothes at alpha = 1. It needs its
   own limiting-channel suppression in the key kernel, *before* the
   refiner; the refiner's unmix then handles the edge band as today.

---

## 1. What exists today (facts this design builds on)

- **No chroma code anywhere.** Grep for chroma/green-screen/keyColor/spill
  across `src/` + `modules/` returns only the AI-mask despill and
  chromatic-aberration effects. Greenfield, but the slot it plugs into
  is well-defined.
- **Per-clip stage**: `MvmtTransitionRenderer.stageClip`
  (`Transitions.swift` ~line 620) builds the canvas-space frame, then
  acquires a mask: `precomputedMask(...) ?? personMask(...)` (cached AI
  matte first, live Vision interim fallback), then
  `MaskEdgeRefiner` (levels → core/soft → guided snap → choke → feather
  → decontaminate → light wrap → premultiplied blend) over the plate,
  or `PosterStencilRenderer` for render modes. Masking happens per clip,
  before transition blend, grade, lyrics — chroma inherits all of that
  ordering for free by producing its matte at the same acquisition point.
- **AI matte cache**: `PersonMaskEngine` — Vision `.balanced` sampled
  15 fps, temporally stabilised (median-of-3, flow-warped EMA),
  flow-interpolated midpoints baked to 30 fps, stored 540×960 grayscale
  HEVC, served by `PersonMaskProvider.maskImage(atSourceTime:)` as a
  `CIImage` in take-local source time, transformed into canvas space by
  the stage. Recipe-versioned, LRU-pruned, per-take.
- **Matte format contract** (`MaskEdgeQuality.swift` header): alpha is a
  grayscale image `rgb = alpha, a = 1`, canvas extent. Rationale: keeping
  `a = 1` means morphology/blur filters erode the matte itself instead
  of premultiplying it away; the single blend kernel
  (`out = fg·a + bg·(1−a)`) is the one place alpha meets colour — no
  double-premultiply dark fringe. `normalizeMask` already tolerates
  three input conventions. Radii authored at 1080-wide canvas, scaled
  by `canvasWidth/1080`. Determinism: params resolved only from request
  values + canvas width; no time, no randomness, no globals.
- **Per-side instance discipline (masking QA P0-4)**: transition frames
  stage both clips into one lazy CI graph; a `CIFilter`'s output reads
  its *current* params at render time, so refiners/stencils/animators
  exist per side (`edgeRefiners = [MaskEdgeRefiner(), MaskEdgeRefiner()]`,
  index 0 outgoing/single, 1 incoming). Any chroma state (cached key
  plate, filter instances) must follow the same rule.
- **Failure discipline**: every stage optional; failure degrades to the
  previous image / unmasked foreground; never black, never throw across
  the compositor queue; whole render exception-guarded
  (`MvmtExceptionGuard`). Chroma kernel compile failure → nil kernel →
  stage skipped → AI matte or raw frame, exactly like `MaskEdgeKernels`.
- **Bridge shape**: `CompositeClipBackground` (`src/index.ts:37`) is the
  per-clip payload (kind/uri/edge/lightMatch/personScale/loop/poster/
  render/maskFps/maskQuality), mirrored natively as
  `CompositeClipBackgroundRecord` on `MvmtClipLayerDescriptor.background`
  (`Transitions.swift:423`). Stored per take as `TakeBackground`
  (`src/types.ts:86`), edited in `src/components/BackgroundPanel.tsx`
  (598 lines, `PanelSlider`/`ToggleRow` primitives, Edge + Light match
  sliders today). Chroma config rides the same three layers.
- **Colour pipeline**: `CIContext(options: [.useSoftwareRenderer: false])`
  everywhere, no explicit working/output colour space — CI defaults
  (linear sRGB working space; kernels receive linear-light values).
  This matters for keying math (§3.4).
- **Standing bans respected**: no factory CI-filter composition, no
  AVPlayer preroll, no `AVVideoExpectedSourceFrameRateKey`, no global
  compositor slots (params per instruction), sync/shuffle untouched
  (keying is a pure per-frame pixel op).

## 2. Where chroma sits in the architecture

```
stageClip (per clip, per side)
  frame = canvas-space source frame
  matte, fg' = acquireMatte(clip, frame)        ← NEW dispatch
      engine = clip.background.isolation.engine  // 'ai' | 'chroma' | 'ai+chroma'
      ai:        precomputedMask ?? liveVision          → (matte, frame)
      chroma:    ChromaKeyer.key(frame, params)         → (matte, despilled frame)
      ai+chroma: both, combined per §6                  → (matte, despilled frame)
  plate = backgroundImage(...)
  composited = edgeRefiner.refine(fg', matte, plate, edgeParams)
               // or posterStencil / alphaMasked split, unchanged
```

- New file `ios/ChromaKey.swift`: `ChromaKeyParams` (resolved, clamped),
  `ChromaKeyer` (per-side instance, owns cached filter/kernel refs),
  `ChromaKernels` (compiled-once `CIColorKernel`s, nil-on-failure).
- The stage's existing `guard let mask else { raw frame }` degradation
  stays: chroma with no AI fallback that fails to compile → raw frame,
  never a hole.
- **Resolution**: key at canvas resolution (preview capped 1080×1920,
  export up to 4K canvas). This is a genuine quality advantage over the
  AI matte (540×960 upscaled): hair strands and motion-blurred edges
  key at native sharpness. Cost is one full-res point pass — measured
  against the existing refiner chain (guided filter = ~10 full-res
  passes), chroma adds <10% to the masked-clip GPU budget. No
  downscale tier needed; if thermals ever demand it, half-res key +
  edge-preserve upsample is the documented fallback, not v1.
- **No temporal processing in v1, deliberately.** A key is
  deterministic per frame; flicker comes from sensor noise near the
  threshold, mitigated by the softness ramp + a small alpha dead-zone
  (§3.3). Temporal EMA on chroma alpha is possible (it would need
  per-side state keyed by clip identity — the P0-4 discipline plus
  scrub/seek invalidation) but risks ghosting on fast dance movement,
  the exact failure the AI pipeline spent its budget avoiding. Revisit
  only if device footage shows crawl; note it as a scored QA case (§9).

## 3. The keying math

### 3.1 Colour space

Convert linear RGB → chroma coordinates. Two candidate formulations:

- **CbCr (BT.601/709)**: `Cb = B − Y`, `Cr = R − Y` (scaled). Classic
  broadcast keyers work here. Key colour = a point; distance = Euclidean
  in (Cb, Cr).
- **Normalised chroma**: `u = R/(R+G+B)`, `v = G/(R+G+B)` (or the
  green-excess ratio `g' = G / max(R,B)` family). Invariant to scalar
  illumination change by construction.

Recommendation: **angle + saturation in CbCr, with luminance gating.**
Represent pixel chroma as polar around the neutral axis; key match =
angular distance to key hue × chroma magnitude. Shading a green screen
moves the point toward the origin (less saturated, darker) but barely
changes its angle — so an angular test with a saturation floor keys
shadowed/wrinkled screen that an RGB or CbCr-distance test leaves
behind, while a grey/white shirt (angle undefined, magnitude ≈ 0) is
protected by the saturation floor. This is the same principle as
professional keyers' "screen balance / luminance vs chroma" split,
simplified to one kernel.

### 3.2 Alpha ramp (tolerance / threshold / softness)

User-facing three controls map to a smoothstep on key-match score `s`
(1 = perfect screen colour, 0 = definitely foreground):

```
alpha = 1 − smoothstep(tolerance, tolerance + softness, s)
```

- **Tolerance** (0…1, default ~0.35): how close to the key colour still
  counts as screen. The primary slider.
- **Softness** (0…1, default ~0.25): ramp width. Too low = crunchy,
  aliased, noisy edge; too high = semi-transparent hair/edges (the
  fade-through defect the AI pipeline's core/soft split exists to kill;
  note the refiner's levels+core stage downstream will re-solidify the
  interior, so chroma can afford a softer ramp than a standalone keyer).
- **Threshold / clip black-white**: after the ramp, levels
  `alpha' = clamp((alpha − clipBlack)/(clipWhite − clipBlack))` —
  identical in form to `MaskEdgeKernels.levels`. Expose as one
  "Clean up" slider driving clipBlack 0→0.25 with clipWhite pinned
  0.85, rather than two pro sliders. (Refiner also applies levels;
  chroma-side clip is about killing screen noise floor *before*
  morphology, refiner levels are about core solidity. Keep both, they
  are not redundant — but verify on device that stacked levels don't
  eat flyaway hair; if they do, set `inputAlreadyLeveled` when the
  matte source is chroma. That flag already exists in `MaskEdgeParams`
  for exactly this class of problem.)

### 3.3 Noise floor / dead-zone

Phone sensors + HEVC compression put chroma noise everywhere; a pure
ramp leaves alpha ≈ 0.97 speckle in the screen area (visible as plate
shimmer) and alpha ≈ 0.03 holes in dark clothing. Fixes, in-kernel:
saturation floor (below it, `s` forced toward 0 unless luminance also
matches screen range), and the clip-black level above. Screen-area
speckle that survives is further cleaned by the refiner's choke.

### 3.4 Linear vs gamma

CI kernels receive linear-light values (default working space). Chroma
ratios computed in linear light behave differently from the gamma-space
math in most keying literature: saturated green in linear is *more*
separated from skin than in gamma, which is good for discrimination,
but tolerance/softness defaults tuned by eye must be tuned in the
actual pipeline, not copied from gamma-space references. Decision:
compute in linear, tune defaults on device footage, document the
defaults as linear-space values in code. Do not add a gamma conversion
just to match literature — extra pow() per pixel for worse separation.

### 3.5 Uneven lighting — beyond chroma invariance

Angular keying handles smooth shading. It does not handle: hot spot
blown to near-white (saturation → 0, angle meaningless), deep fold
shadow (luminance → noise floor), or a second light source tinting one
side of the screen. Escalation ladder, in order:

1. **v1**: angular key + saturation floor + luminance window (screen
   pixels must also fall in a plausible brightness band relative to the
   sampled key luminance, wide by default).
2. **Screen-plate correction (v2, only if QA demands)**: estimate a
   low-frequency key-colour field per frame — heavy blur (σ ≈ canvas/16)
   of chroma, masked to screen-ish pixels via normalised convolution
   (the refiner already implements this pattern for old-bg estimation:
   `multiplyByMask` → blur → `normalizedColour`). Key against the local
   field instead of a global colour. This is a real uneven-lighting fix
   and reuses proven in-repo machinery, but costs 3–4 extra full-res
   passes and can eat foreground regions whose colour drifts toward the
   local screen estimate. Gate behind a "Screen correction" toggle,
   default off, ship only with device evidence.
3. **AI garbage matte** (§6) — in practice the strongest answer: the
   blown-out corner of the screen doesn't need to key if the AI matte
   says nobody is there.

### 3.6 Shadow preservation

Subject shadows on the screen/floor should darken the plate, not vanish
or key as foreground. Standard approach: where chroma says "screen"
(alpha ≈ 0) but luminance is significantly below the screen's expected
luminance for that chroma, emit a **shadow alpha**: matte value in a
reserved low range is wrong (it would blend foreground colour); instead
output a second channel — shadow density — and darken the plate by it
before the blend. Implementation within the standardized format: the
key kernel writes matte `rgb = alpha` and shadow in… the matte image
has spare channels (`g`, `b` currently duplicate alpha). Proposal:
matte v2 = `r = alpha, g = shadowDensity, b = alpha, a = 1`, with
`normalizeMask` and every consumer reading `.r` only. **This must be
audited**: today several kernels read `s.r` (safe) but `normalizeMask`
reads `max(r,g,b)` (unsafe — shadow would leak into alpha). Either fix
normalizeMask to prefer `.r` when a flag is set, or carry shadow as a
separate optional image through `StagedClip`. Separate image is
cleaner; the packed channel is one less graph node. Decide at
implementation with a grep audit of every matte consumer; do not
silently change the format contract.
Shadow term: `shadow = clamp(1 − Y / YscreenExpected) × screenMatch`,
scaled by user **Shadow** slider (0…1, default 0.5), applied as
`plate *= (1 − 0.6 × shadow × slider)` pre-blend. Only meaningful with
location/photo plates; harmless over posters (still grounds the
subject). Default on at low strength is a judgement call for device QA.

## 4. Spill suppression

Green spill on skin, hair edges, white clothes, and reflective props is
the #1 tell of cheap keying. Two layers:

1. **In-kernel limiting-channel despill (new, full-frame)**: for green
   key, `G' = min(G, (R+B)/2 × (1 + spillAllowance))`-family clamp,
   strength-blended by user **Spill** slider (0…1, default ~0.7) and
   weighted by key-match proximity so genuinely green foreground
   objects away from the screen hue are untouched. Generalise by key
   colour: project pixel chroma onto key hue axis; subtract the
   component beyond what the perpendicular component justifies. For
   blue key the symmetric form. Custom colours use the general
   projection form only.
   - Known trap: aggressive despill turns blonde hair / yellow clothing
     magenta-grey. The proximity weighting + strength cap (never fully
     neutralise; leave ~15% residual) is the guard. Skin-protection
     factor can reuse the refiner's skin heuristic
     (`decontaminate` kernel's `skin` term).
2. **Existing refiner decontamination (edge band)**: unchanged; it
   unmixes screen colour from partial-alpha pixels. With chroma as
   matte source its `oldBg` estimate (normalised convolution of
   outside-matte colour) will estimate ≈ key colour automatically —
   correct behaviour, no special-casing. Verify strength interaction:
   in-kernel despill (full frame) + unmix (edge) can double-correct the
   band; if device footage shows a magenta rim, scale refiner
   `despillStrength` down when matte source is chroma (param already
   exists).

Foreground colour correction beyond despill (white balance toward
plate, saturation match) is the existing `lightMatch` control — do not
duplicate it in the chroma panel.

## 5. Colour sampling & presets

- **Presets**: Green (sampled default ≈ #00B140-ish screen green, but
  stored as the *measured* value once sampled), Blue (#0047BB-ish),
  Custom. Presets are starting points; the sampled colour is what
  renders. Store key colour as linear RGB floats in the config, not a
  hex string — hex round-trips through sRGB and invites gamma bugs
  (§3.4). UI swatch converts for display only.
- **Eyedropper**: tap on preview → sample. Needs a native helper:
  given take URI + source time + normalised point + radius, decode the
  frame (exact-frame generator, same discipline as
  `PersonMaskProvider`), average a disc (radius ~1.5% of width, robust
  median or trimmed mean to reject compression artefacts), return
  linear RGB + a small histogram summary (mean chroma angle, spread)
  so UI can warn "screen colour varies a lot here" when spread is high.
  Sampling from the *source take frame*, not the composited preview —
  the preview at that moment may already be keyed/plated. UI therefore
  needs a "sample mode" that shows the raw frame (pause + raw-frame
  overlay) — reuse the before/after preview toggle the isolation
  workspace already needs.
- **Auto-detect (nice-to-have, cheap)**: histogram the frame's chroma
  angle weighted by saturation; if a dominant saturated hue covers
  >25% of frame area, offer it as the key colour ("Green screen
  detected"). Pure CPU on a downscaled frame in the sampling helper.
  This is the single biggest UX win for non-technical users; recommend
  v1 if the helper is being built anyway.
- **Multi-sample**: pro keyers allow several screen samples (lit +
  shadowed screen). The angular model mostly obsoletes this; skip v1,
  note as escalation if uneven-lighting QA fails.

## 6. Combining with the AI matte

Both engines emit the standardized matte (§1); combination is matte
algebra in one small kernel, before the refiner:

| Mode | Formula | Use |
|---|---|---|
| `refine` (default) | `a = mix(ai, chroma, smoothstep(0, 1, dilate(ai, r)))` with r ≈ 24px @1080 | Chroma detail near subject, AI decides everywhere else. Kills screen edges, floor, props, blown corners. |
| `intersect` | `a = min(ai, chroma)` | Conservative; subject must satisfy both. Eats hair where AI is soft. Expert option. |
| `union` | `a = max(ai, chroma)` | Recovers props/instruments AI misses (guitar, mic stand) if they don't key out. Risks screen artefacts returning. Expert option. |
| `chroma-only` / `ai-only` | passthrough | Engine selection itself. |

- Dilation reuses refiner morphology (`CIMorphologyMaximum` via the
  existing `apply` cache discipline, per-side instance).
- Resolution mismatch: AI matte is 540-wide upscaled in canvas space;
  chroma is canvas-native. In `refine`, the blend band follows the
  dilated AI edge (soft, ±few px) but alpha *inside* the band is
  chroma's — hair detail survives; the AI only vetoes regions. This is
  the right division of labour and should be the marketed behaviour:
  "AI + Green screen" as one toggle, not two competing systems.
- Availability: AI matte may be preparing (live Vision interim) or
  absent (no person detected / cache invalidated). Combination must
  degrade: no AI matte → chroma-only for that frame; no chroma (kernel
  failure) → AI-only. Never neither when one exists.
- Cost: both engines = AI cache read (already paid) + key kernel +
  combine kernel + one morphology. Acceptable; the expensive part
  (Vision) is precomputed.

## 7. Config schema (three layers, mirroring existing shape)

```ts
// src/types.ts — stored per take, inside TakeBackground
isolation?: {
  engine: 'ai' | 'chroma' | 'ai+chroma';   // absent = 'ai' (today)
  combine?: 'refine' | 'intersect' | 'union'; // default 'refine'
  key?: {
    preset: 'green' | 'blue' | 'custom';
    /** Linear RGB 0..1, sampled. Absent = preset default. */
    color?: [number, number, number];
    tolerance: number;   // 0..1, default 0.35
    softness: number;    // 0..1, default 0.25
    cleanup: number;     // 0..1, default 0.3  (clip black)
    spill: number;       // 0..1, default 0.7
    shadow: number;      // 0..1, default 0.5
  };
}
```

- `CompositeClipBackground` (`src/index.ts`) carries the same block,
  fully resolved by JS sanitiser (house pattern: `sanitizeTakeBackground`
  / `sanitizePersonRender` — native clamps again defensively).
- Swift `CompositeClipBackgroundRecord` gains `isolation` record;
  `ChromaKeyParams.resolve` clamps every field, replaces non-finite
  with defaults (same discipline as `MaskEdgeResolved.resolve`).
- **Absent = today's behaviour, byte-identical requests.** Old projects
  load unchanged; AI-only path untouched. This is a hard requirement,
  same as every prior feature in this payload.
- Per-take storage is correct (screen setup is a property of the take),
  and BackgroundPanel already patches each target take's own background.

## 8. UI (BackgroundPanel extension)

Keep the panel simple — Jaizon's standing rule. Structure:

- **Isolation** segmented control: `AI` | `Green screen` | `AI + Green`.
  Default AI (current behaviour). Selecting a chroma mode reveals the
  key section; AI mode shows nothing new.
- Key section: colour swatch + `Sample` button (eyedropper mode on
  preview, raw frame shown, tap to sample, haptic tick on capture) +
  preset chips (Green/Blue) ; sliders **Tolerance**, **Softness**,
  **Spill** as primary; **Clean up** + **Shadow** under an "Advanced"
  disclosure. Combine mode picker only in `AI + Green`, default Refine,
  labelled in plain words ("AI cleans up edges" / "Strict" / "Keep
  props").
- Live preview while dragging: chroma is per-frame GPU, so slider drags
  re-render the current preview frame with new params — no prepare
  step. This requires the preview request to re-issue on param change
  (existing Edge slider already proves the pattern).
- Matte view toggle (show alpha as B/W) in the isolation workspace —
  essential for tuning tolerance honestly; trivial natively (plate =
  white, fg = black through the same blend) and the single best
  debugging affordance. Recommend v1.
- Warnings, plain language: sampled-colour spread high → "Screen
  lighting is uneven — AI + Green will handle it better"; key colour
  close to skin/clothing hues detected in frame → suggest blue screen.
  Never block, never modal.

## 9. QA plan (scored, device-verdict)

Test footage matrix (shoot or source; Jaizon's phone is the verdict,
web renders prove nothing about native keying):

1. Even green screen, locs + flyaway hair, fast dance movement.
2. Uneven screen: window light one side, fold shadows, hot spot.
3. Green clothing / green prop (must survive in AI+Green refine; will
   hole in chroma-only — document, don't hide).
4. Blue screen, blonde/light hair, white shirt (spill visibility).
5. Dark clothing, dim screen (noise floor, cleanup slider range).
6. Hands crossing face, motion blur (alpha ramp behaviour).
7. Shadow on screen/floor over location plate (shadow slider).
8. Custom colour: painted wall / bedsheet "screen".
9. Transition boundary with chroma clips both sides (per-side instance
   discipline, no param bleed — P0-4 regression class).
10. Poster/stencil render modes over chroma matte (format contract).
11. Preview vs export frame-diff at matched params (parity proof).
12. Thermal: 3-minute continuous preview, chroma vs AI-only frame rate.

Metrics: edge flicker (frame-diff of matte in static region), spill
residual (sample skin patch chroma vs unkeyed), alpha noise floor in
screen region, GPU ms/frame (signpost the stage), crash/never-black
under kernel-failure injection.

## 10. Risks & open questions

- **Defaults are guesses until device footage.** Tolerance/softness/
  spill defaults above are starting points in linear space; budget a
  tuning pass on real screen footage before calling v1 done.
- **Matte format extension for shadow** (§3.6) needs the consumer audit
  before anyone packs channels.
- **Stacked levels** (chroma cleanup + refiner levels/core) may eat
  hair; `inputAlreadyLeveled` is the escape hatch, decide on footage.
- **HEVC chroma subsampling**: takes are 4:2:0; chroma edges are
  quarter-resolution before we start. Hair against green will show
  colour fringing no keyer can fully remove; despill + choke hide most
  of it. Set expectations in UI copy ("best with even lighting"), not
  in marketing.
- **Sampling helper** is new native surface (frame decode + stats);
  keep it in the compositor module, never-rejects, JSON in/out like
  `personMaskStatus`.
- **App size / assets**: none. No models, no bundles. 

## 11. Implementation order (when authorised)

1. `ChromaKey.swift`: params + fused key/despill kernel + matte out;
   unit-testable pure functions for param resolution (mirror
   `maskEdge.ts` pattern with a TS twin for the mapping math).
2. Stage dispatch in `stageClip` (engine switch, degradation ladder),
   per-side `ChromaKeyer` instances.
3. Bridge + types + sanitiser (absent = unchanged).
4. BackgroundPanel isolation section + eyedropper sampling helper +
   matte view.
5. Combine modes + dilation gate.
6. Shadow term (after format audit) + auto-detect suggestion.
7. Device QA matrix §9, tune defaults, score, iterate.

Estimated surface: ~600–900 lines Swift, ~250 lines TS/UI. No changes
to shuffle, sync, EDL, transitions, grade, or export plumbing.
