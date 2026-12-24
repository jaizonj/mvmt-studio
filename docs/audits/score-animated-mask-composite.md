# QA composite — masked person over animated poster (scored)

Independent QA (scorer did not implement this feature). No app code edited.
**Snapshot:** 2026-12-24 ~10:45 UTC, HEAD `7031129`, tree dirty (142 paths) and
**moving during the audit** — catalogue, loop-speed bridge, shader layer,
export gates and panel speed UI all landed between 09:48 and 10:45 UTC.
Scores bind to the ~10:45 tree; any later change makes them stale
(SCOREBOARD §4.7). Re-score on a settled tree + device.

**Bar (SCOREBOARD §1–2):** PASS = overall ≥9.0, no axis <8.0, zero P0/P1,
evidence at tier. Evidence held: code/asset audit + node tests on
prebuilt test bundles (machine load 20–68 from the swarm made
`npm run test:*` tsc steps time out; direct `node tests/*.test.cjs` ran).
No device, no simulator, no Swift compiler, no CI run for this tree.
**Cap: every axis ≤7.9 (code audit); all picture claims UNVERIFIED.**
Verdict: **ITERATE / UNVERIFIED — cannot PASS.**

User bar being scored against: animated posters perfect with mask,
very high resolution everything.

## Scores (0–10, capped ≤7.9)

| Area | Fidelity | Visual | Perf | Stability | Overall |
|---|---|---|---|---|---|
| Animated + mask composite | 5.5 | 4.5 | 5.0 | 6.0 | **5.4** |
| Edge / light-wrap vs busy animated plate | 7.0 | 6.0 | 5.5 | 6.5 | **6.3** |
| Resolution / downscale | 4.0 | 4.0 | 6.0 | 6.5 | **5.1** |
| Preview ↔ export parity | 7.0 | 6.5 | 6.0 | 7.0 | **6.6** |
| **Composite item** | **5.9** | **5.3** | **5.6** | **6.5** | **5.8** |

Open: **1 P0, 7 P1** (below), plus P2/P3. Visual scores are
construction/asset-derived, not seen pixels — UNVERIFIED.

## What is actually wired (10:45 tree)

- **Animated poster loops:** 6 entries (`ANIMATED_POSTER_BACKGROUNDS`,
  `src/lib/backgrounds.ts:282`), 10s loops, kind `poster`, speed +
  beat-sync UI in BackgroundPanel. Files
  `assets/backgrounds/animated-poster-hq/*-loop.mp4`.
- **Ambient locations:** 10 scenes × vertical/horizontal video variants,
  `loopSeconds: 60.58` (`backgrounds.ts:94–210`), aspect variant picked in
  `backgroundModuleForAspect` (wide→horizontal, else vertical).
- **Still posters:** 3 graphic stills (`backgrounds.ts:245`) + 6 gradient
  "Moving posters", animated by the realtime shader layer
  (`PosterAnimation.swift`, integer cycles per 12s loop) + legacy
  Ken Burns/parallax in `Transitions.swift:1455+`.
- **Mask:** precomputed per take (15fps Vision, bidirectional
  motion-compensated EMA, flow-warped midpoints baked 30fps,
  stored 540-short-edge, `PersonMaskEngine.swift:127,156`), refined
  per frame by `MaskEdgeRefiner` (`MaskEdgeQuality.swift`), composited
  in the shared stage (`Transitions.swift` `stageClip`) before transitions.
- **Speed:** `src/lib/loopSpeed.ts` (clamp 0.25–2, beat-sync quantization
  at assumed 120 BPM), payload `loopSpeed` + `poster.speed`, native
  plate phase = compositionClock × speed mod loopSeconds
  (`Transitions.swift:1682`). Panel slider 0.25–2 step 0.01, snap to 1.

## Test matrix audit

### Aspects × speeds — plate clock, wrap, continuity, placement

Aspects 9:16/16:9/4:5/1:1/21:9; speeds 0.25/0.5/1/1.5/2 (+beat-sync).

- **Deterministic clock: yes for loop plates.** Phase is a pure function
  of composition time × clamped speed, bucketed to 0.1s of *loop* time
  (`Transitions.swift:1682–1687`); same in preview/export. Beat-sync
  math verified by unit test + by hand: 10s loop @120bpm → 0.25x=80
  beats, 0.5x=40, 1x=20, 1.5x→13 beats = 1.538x, 2x=10 beats.
  BPM is **assumed 120, never measured** (labelled in panel) — beat-sync
  to a real song is UNVERIFIED/false for any other tempo.
- **Continuity across cuts: loop plates yes** (composition clock forced
  when `loopSeconds > 0`, `Transitions.swift:954`); **still-poster shader
  no** — clip-local clock unless a stable/continuity transition, so
  phase *and* the 0.8s bloom restart at every hard cut (P1-5).
  Ambient loops: composition clock, but **no speed control** (kind
  `location` carries no poster config; loopSpeed resolves 1).
  User video plate: clip-local, wraps by own duration, speed ignored.
- **Loop wrap: bucket-exact in code, not seamless in assets (P0-1).**
  Bucket `round(loopSeconds*10)` maps to bucket 0, never samples at
  duration. But the shipped loops themselves jump (measured below).
- **Person placement/scale:** segment > take > project, applied to
  subject+mask together in stage, plate untouched; native builder
  suppresses clip-level transform for masked clips (no double-apply,
  `MvmtCompositorModule.swift` person branch). Counter-parallax 35%
  opposite plate drift, scale 1.02 — margin math holds (0.01W ≥ 0.007W).
  Portrait take into 16:9/21:9 aspect-fills first (head/feet crop);
  personScale floor 0.5 may not recover full body in 21:9. UNVERIFIED.
- **Preview vs export canvas:** editor preview renders full
  `renderCanvasForAspect` (exact export canvas; 9:16 = take canvas,
  4K raise) at EDL fps (30). Export screen preview+render share one
  request at tier canvas (Balanced ⅔, Small ½) and 60fps High/TikTok.
  So editor-preview ≠ export file in fps (30 vs 60) and, on
  Balanced/Small, canvas. Framing/phase identical; smoothness is not.

### Edge quality vs busy animated backgrounds

- **Light wrap samples the animated plate at the correct plate time:
  yes, by construction.** `stageClip` builds `plate` at the plate clock
  (drift/shader/sweep included), then `edgeRefiner.composite(...,
  background: plate)`; `lightWrapped` blurs that same plate
  (σ6·scale) into the inner ~4px band (`MaskEdgeQuality.swift:582`).
  Not static, not stale — but the plate itself steps at 10fps buckets
  (P1-2), so wrap colour steps every 100ms (400ms at 0.25x) while the
  person moves at 30/60fps: edge-colour crawl/pulse risk, worst with
  saturated posters (wrap up to `lightMatch×0.5` = 50% mix at band peak,
  or Edge-detail wrap up to 100%). UNVERIFIED on device.
- **Despill vs saturated poster colours:** despill estimates the *old*
  room colour from foreground outside the mask (normalised convolution,
  `MaskEdgeQuality.swift:546`) — poster saturation cannot contaminate
  it. Correction capped ±0.35, skin-guarded. Construction sound.
- **No-bleed construction:** alpha levels (0.08/0.82) + core/soft split
  (core eroded, blur min-capped inward), guided snap band-only,
  choke, feather min-capped by σ-dilation, final premultiplied kernel
  `fg·a + bg·(1−a)` — plate cannot fade through the body core.
  Poster/stencil modes: despill/wrap deliberately off, same refined
  alpha; Edge-detail contract/soften/snap apply, decontaminate/wrap
  sliders are inert there (panel doesn't say so — P2).
- **Temporal:** mask EMA is baked offline (bidirectional, flow-warped,
  cut-reset) — good. Remaining crawl points: (a) 15fps sampling +
  30fps bake vs 60fps export person motion; (b) guided snap + choke
  are per-frame stateless on a moving guide; (c) light-wrap stepping
  above; (d) live-Vision fallback while cache prepares (different
  matte than export's gated cache — preview-only, by design).
  All UNVERIFIED without device video.

### Resolution inventory vs export canvases

Export canvases (`src/lib/framing.ts:130`): 9:16 1080×1920,
16:9 1920×1080, 4:5 1080×1350, 1:1 1080×1080, **21:9 2520×1080**;
9:16 High raises to take canvas (4K take → 2160×3840). Other aspects
never raise — a 4K take conforms down.

| Wired asset | Native | 9:16 | 16:9 | 4:5 | 1:1 | 21:9 | 4K 9:16 |
|---|---|---|---|---|---|---|---|
| Animated poster loops ×6 | 720×1280, 24fps, 0.67–1.35 Mbps | 1.5×↑ | 2.7×↑ | 1.5×↑ | 1.5×↑ | 3.5×↑ | 3.0×↑ |
| Ambient loops ×10 (V/H) | 720×1280 / 1280×720, 24fps | 1.5×↑ | 1.5×↑ | 1.5×↑ | 1.5×↑ | 2.0×↑ | 3.0×↑ |
| Graphic poster stills ×3 | 1080×1920 JPEG | 1.0× | 1.8×↑ | 1.25×↑ | 1.8×↑ | 2.3×↑ | 2.0×↑ |
| Gradient posters ×6 | procedural | native | native | native | native | native | native |
| Person mask cache | 540×960 (9:16), 30fps bake | 2×↑ guided | — | — | — | ~4.7×↑ W | 4×↑ guided |

(↑ = aspect-fill upscale factor before Ken Burns 1.03–1.14× and shader
near-layer 1.055×, which upscale further.) **Nothing wired is
4K-capable; nothing wired is even 1080p-native except graphic stills
in 9:16.** Against "very high resolution everything" this is the
biggest gap (P1-3). On disk but **unwired**: 16 root loops 1080×1920,
`long/` 1920×1080+1080×1920, poster-art/poster-hq stills
1080×1920+1920×1080 (72+64 files), `-detailed` variants (same dims,
more bytes). Repo `assets/backgrounds` ≈247MB; Metro bundles only
require()d files (ambient both variants ≈43MB + animated ≈7MB ship).

- **Downscale cleanliness:** stills load full-res `CIImage` and
  aspect-fill transform — no explicit Lanczos/high-quality-downsample
  for the plate (mask/guide paths do use Lanczos); CIContext created
  with only `.useSoftwareRenderer:false`. Video plates:
  `generator.maximumSize = extent.size` (`Transitions.swift:1710`)
  fits the frame *inside* the canvas, then aspect-fill upscales —
  portrait loop into 16:9 decodes to 607×1080 then fills 3.2×
  (native fill would be 2.7×); into 21:9, 607×1080 → 4.2× (P1-4).
- **Overscan:** animate mode scale `1+(0.05·max(depth,drift)+
  0.09·drift·eased)·amount` (`Transitions.swift:1499`) does not budget
  parallax: elementDrift 1.0 + default depth 0.6 → parallax 0.02W vs
  margin 0.015W → **~5px plate-edge reveal at 1080w** at drift peak;
  drift 0 + depth 0 + element 1 → 0.02W reveal. Legacy mode:
  drift 1 + parallax 1 reveals ~1%W near t≈42s (pan+parallax align
  against 1.05 scale). Defaults (0.3/0.25) are safe. Shader depth
  layers clamp-to-extent (edge smear, no reveal). (P1-6)

### Parity

Same stage, same payload builder (`backgroundRequestForTake`) in
editor + export; loopSeconds/loopSpeed/poster.speed/edge/lightMatch/
edgeDetail/render/framing all ride both; beat-pulse timing stamped by
the same `withBeatPulseTiming` in both. Export gates: bundled-artwork
gate (aspect-correct module, stops visibly instead of gradient) +
mask-prepare gate (waits, stops on failure, pins mattes) — both wired
in `export.tsx` handleRender. Known intentional divergences:
preview-only animationAmount morph; editor 30fps/full-canvas vs
export tier/60fps (above); live-matte preview before cache ready.
Swift uncompiled here — bridge field-name parity is audit-only.

## Defects

- **P0-1 Loop seam jump in all 6 animated poster assets.** Frame 239→0
  SSIM 0.28–0.42 (cyan 0.284, gold 0.313, grunge 0.309, pink 0.301,
  neon 0.416, vaporwave 0.322) vs adjacent-frame SSIM ≈0.99 mid-loop
  (cyan 120→121: 0.997; 238→239: 0.990). The wrap visibly jumps every
  10/speed seconds (40s @0.25x … 5s @2x), contradicting the
  "seamless… integer cycles" claim at `backgrounds.ts:271`. Measured
  with ffmpeg SSIM on the shipped files; re-measure after any re-render.
- **P1-2 Plate motion is 10fps-bucketed** (`Transitions.swift:1682`):
  distinct plate frames at 10/s regardless of 24fps source or 60fps
  export; at 0.25x the plate steps every 400ms (2.5fps), at 2x it
  skips 0.2s of loop per step. Animated poster + light wrap judder
  against a 30/60fps person. Synchronous `AVAssetImageGenerator`
  seek+decode on every bucket miss (new `AVURLAsset` each miss,
  32-entry cache flush-all) is also the main perf risk.
- **P1-3 Resolution:** wired animated/ambient plates are 720p-class
  upscaled 1.5–3.5× to every export canvas (table above); animated
  loops additionally ~1Mbps H.264. No 4K-capable plate exists; 4K
  only via 9:16 take canvas, which upscales plates 3×.
- **P1-4 Generator double-scale on aspect mismatch**
  (`Transitions.swift:1710`): `maximumSize = extent` pre-shrinks
  portrait plates for wide canvases, then aspect-fill re-upscales
  (21:9: effective 4.2× vs 3.5× native).
- **P1-5 Still-poster animation restarts per cut** (clip-local clock +
  bloom; only stable/continuity transitions share the plate clock).
  Hard-cut shuffle = poster phase/bloom jump at every cut; loop
  plates don't have this, so the two animated paths behave differently.
- **P1-6 Overscan reveal at high element drift** (math above;
  `Transitions.swift:1499`, legacy path likewise). Defaults safe.
- **P1-7 Beat-sync is assumed-120 only** (`loopSpeed.ts`, panel
  labelled "assumed"): for any real song tempo the loop is not
  beat-synced; still posters have no beat-sync at all, ambient loops
  have no speed. Feature as labelled is honest; as "beat-sync" it is
  not yet real.
- **P1-8 No tests for the composite payload**: loop-speed pure math is
  tested (5/5); nothing tests `backgroundRequestForTake` (aspect
  variant, loopSpeed emission, forceAnimate), catalogue↔asset
  existence/dimensions, overscan, seam, or preview/export payload
  equality. A renamed asset or dropped bridge field ships silently.
- **P2:** edge radii scale by canvas *width* (`MaskEdgeQuality.swift:115`)
  — choke at Edge 0 is 1.5px @9:16 but 3.5px @21:9, 3px @4K; edge
  thickness relative to frame height varies by aspect. Wrap strength
  up to 50–100% saturated colour in band. Drift/element sliders hidden
  for loop plates but stored drift still Ken-Burns the loop.
  Decontaminate/wrap Edge-detail sliders inert in stencil modes.
  Ambient bundle ships both variants (~43MB). Mask bake 30fps vs
  60fps export. `personMasks.ts` header comment stale ("renders
  unmasked" vs live fallback).
- **P3:** speed slider snap-to-1 threshold (0.03) vs step 0.01;
  60.58s ambient loop wraps at bucket 606 (60.6s) trimming tail;
  grain/sweep legacy frequencies not loop-integer (legacy path only).

## Tests run (this audit)

Direct `node tests/<name>.test.cjs` against existing `tests/.build-*`
bundles (npm tsc steps timed out under swarm load; bundles may lag
minutes-old source edits — treat as indicative, re-run on settled tree):

| Suite | Result |
|---|---|
| loop-speed | 5/5 pass |
| mask-edge | 6/6 pass |
| poster-stencil | 19/19 pass |
| framing | 10/10 pass |
| transitions | 29/29 pass |
| edl | 64/64 pass |

No Swift compile, no CI, no device/simulator evidence. **UNVERIFIED:**
all picture quality, edge behaviour on hair/locs/hands/motion,
preview fps, export time/thermals, seam visibility in motion,
wrap/despill on saturated plates, person placement per aspect.

## Device test script (exact)

Build: fresh sideload of settled tree; note build id. Shoot one take
set and reuse: (A) plain wall, locs/hair + fast hand crosses, dark
top; (B) busy room, light top, arm exits frame edges; (C) 4K60 take.
Song region ≥45s for seam/overscan; also a ~120bpm and a ~90bpm song.

1. **Seam:** animated Cyan Grid + Neon Graffiti, 9:16, speeds
   0.25/1/2, single take 45s. Watch wraps at 40/10/5s intervals;
   screen-record, step frames across wrap. Pass = no visible jump.
2. **Judder:** same, 0.25x and 2x, slow pan subject. Plate step
   visibility vs person motion; compare editor preview vs export.
3. **Aspect × speed matrix:** animated loop + ambient City Night +
   graphic Grunge (animate on) at 9:16/16:9/4:5/1:1/21:9 ×
   0.25/1/2 (ambient: speed n/a — confirm), export High each.
   Check person crop/scale, plate sharpness at 100%, edge thickness.
4. **Edge vs busy plate:** take A+B over Neon Graffiti/Cyber Grid,
   Edge −2/0/+2, Light match 0/0.5/1, Edge-detail wrap 0/1.
   Hair/locs, fingers, motion blur; look for halo, old-room fringe,
   saturated wrap crawl synced to plate steps.
5. **Continuity:** 6-cut shuffle, same animated loop all takes vs
   same still poster all takes vs ambient; hard cuts + one continuity
   transition. Plate phase/bloom restart at cuts?
6. **Overscan:** still poster, Drift 0, Element drift 1, depth
   default; then Drift 1/Element 1, 45s take. Black/transparent
   sliver at frame edges at drift peaks?
7. **Beat-sync:** 90bpm song, beat-sync on, speed 1/1.5 — does loop
   wrap land on beats? (Expected fail until tempo is measured.)
8. **Parity:** export High/TikTok/Balanced 9:16 + 21:9; frame-grab
   preview vs file at same timecodes (wrap, cut, mid-drift);
   4K take High 9:16 plate sharpness; export started immediately
   after enabling background (mask+artwork gates, no gradient/live
   matte in file); cancel during gate.
9. **Perf:** 60s export animated+mask 9:16 High and 21:9; time,
   thermal state, preview fps while scrubbing/playing.
