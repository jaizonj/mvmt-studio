# Adaptive preview vs HQ export + thermal/memory — 2026-12-24

Design + implementation. Native: `AdaptivePreviewQuality.swift`
(controller), tier threading in `Transitions.swift` /
`PosterStencil.swift`, frame-time measurement in both compositors
(`LookVideoCompositor`, `ExtraStylesCompositor`). JS:
`src/lib/previewQuality.ts`, canvas scale in
`src/components/NativePreview.tsx`, Settings → More settings →
Preview quality, persisted `prefs.previewQuality`.

**No performance numbers are claimed in this doc or the UI.** The
only numbers that exist are the measured counters (§4); thresholds
below are design constants, not measurements.

## 1. The HQ guarantee (export never adapts)

Adaptation keys off the composition instruction:
`mvmtIsPreview = mvmtParamsInstalled && !mvmtForExport`.

| Frame source | Installed | ForExport | Tier |
|---|---|---|---|
| Preview build | ✓ | — | adaptive (mode/thermal/frame-time) |
| Export first pass (core/mask stage) | ✓ | ✓ | **full, always** |
| Export grade/scene transcode | ✓ | ✓ (set in `transcodeAttempt`) | **full, always** |
| Instruction copied without our fields | — | — | **full** (not provably preview) |
| Export without custom compositor | — | — | no compositor runs; nothing to shed |

Export therefore always gets the full mask refiner (guided snap,
edge-preserve upscale, despill, light wrap) over the precomputed
matte, at the full export canvas. No live Vision is added anywhere;
the interim live-segmentation fallback (while a take's mask cache
prepares) is unchanged, and mask precompute keeps its existing
thermal pause (`paused-thermal` at serious/critical) + one-at-a-time
gate + Low Power deferral.

## 2. Tiers (preview only)

| | full | balanced | saver |
|---|---|---|---|
| Preview canvas scale¹ | 1 (≤1080×1920 budget) | 0.75 (≤810×1440) | 0.5 (≤540×960) |
| Edge-preserve mask upscale | ✓ | Lanczos instead | Lanczos instead |
| Guided edge snap | ✓ | ✓ | — |
| Despill (decontamination) | ✓ | ✓ | — |
| Light wrap | ✓ | ✓ | — |
| Poster shader layer / light sweep | ✓ | ✓ | — (plate drift stays) |
| Levels / solid core / choke / feather | ✓ | ✓ | ✓ |
| Grade, transitions, lyrics, framing | ✓ | ✓ | ✓ |

¹ Applied by JS at preview build (`previewCanvasScale()` →
`previewRenderRequest(request, scale)` scales the pixel budget and
long-edge cap together). A mid-playback tier change sheds passes
immediately; the canvas follows at the next rebuild (edit change,
screen entry, or a mode flip — which rebuilds with position
restored). Rebuilding the player under the user for a thermal event
would reset playback position; that trade was rejected.

Edge position is preserved by construction at every tier: the
passes that decide where the edge *is* (levels, core, choke,
feather) never shed. Guided snap and edge-preserve upscale only
sharpen inside the existing edge band; despill/wrap are colour
cleanup. A saver preview may show more fringe/halo than the export
— that is the disclosed trade, and the export is unaffected.

Poster/stencil person modes get the same tier treatment through
their refiner params (despill/wrap are already 0 there).

## 3. Adaptation + hysteresis (Auto mode)

Signals: `ProcessInfo.thermalState` (observer), Low Power Mode
(observer), measured preview frame-time EMA (α=0.05/frame,
evaluation throttled to 4 Hz).

- **Thermal floor (immediate, sticky):** serious → at least
  balanced; critical → saver; Low Power → at least balanced. The
  floor is folded into the stored tier, so cooling does not snap
  back — recovery goes through the slow path below.
- **Frame-time step-down:** EMA > 14 ms sustained 2 s (preview is
  floored at 60 fps, budget 16.7 ms; 14 leaves headroom for
  decode/display, which the measurement excludes), ≥5 s since the
  last change, one tier at a time.
- **Step-up (slow):** EMA < 8 ms sustained 20 s **and** ≥20 s
  since the last change **and** thermal nominal for full (fair
  recovers only to balanced) **and** not Low Power. One tier at a
  time.
- **Dead band:** EMA between 8 and 14 ms holds the tier. The
  threshold gap + sustain windows + dwell times are the
  anti-oscillation mechanism; there is no path that flips tiers
  faster than 5 s down / 20 s up.
- **Modes:** Auto (above, default), Performance (pinned saver),
  Quality (pinned full — user override; the device may still
  throttle itself, which no app setting can prevent). A mode flip
  applies immediately and resets the sustain timers.

Tier changes log via `os.Logger` (subsystem `MVMTStudio`, category
`PreviewQuality`) with the reason — visible in Console, not in UI.

## 4. Measured instrumentation (counters only)

Both compositors time `startRequest` (graph build + synchronous
`CIContext` render; **decode and display are not in the number**)
and feed `AdaptivePreviewQuality.recordFrame`. Preview frames
drive adaptation; export frames are counted only (a long export
must never shed preview quality).

Diagnostics (`getPreviewQualityDiagnostics`, Settings → Preview
frame time row, tap to refresh): mode, tier, canvasScale,
thermalState, lowPowerMode, previewFrames, exportFrames,
previewEmaMs, previewMaxMs, previewOverBudgetFrames (>16.7 ms),
8-bucket histogram (≤4/8/12/16.7/25/33/50/>50 ms), tierChanges,
lastChangeReason, memoryWarnings. The Settings row shows
"Not measured yet" until `previewFrames > 0` — it never displays a
rate that was not counted on that device.

## 5. Memory audit

### Fixed: count-capped plate/mask caches → byte-budgeted LRU

`MvmtTransitionRenderer` caches capped by entry count with a
`removeAll` cliff. Worst-case retention before:

| Cache | Cap was | Worst case |
|---|---|---|
| Video plate frames | 32 entries | 32 × 1080×1920×4 ≈ 266 MB preview; 32 × 2160×3840×4 ≈ 1.06 GB at 4K export canvas |
| Still plates (+ poster titles) | 16 entries | 16 full-res user photos pinned by lazy graphs (source extent, unbounded) |
| Live masks | 24 entries | 24 × source-extent masks |

Now `MvmtByteCache` (LRU, touch-on-hit, oldest-first eviction,
single oversize entry kept): video plates 64 MB, stills/titles
48 MB (cost = source extent ×4), live masks 24 MB (cost = mask at
source extent; negative no-person entries cost a nominal 1 KB).
Budgets are per renderer instance; live instances are few
(preview + export) and the memory-warning purge reaches all of
them via a weak registry. CIImage graphs are lazy, so cost is an
estimate of retained decoded source — it bounds retention, which
is what the count cap failed to do. Sequential export of a video
plate reuses each 0.1 s bucket for consecutive frames, so a 1–2
entry effective cache at 4K does not thrash the decode path;
loop-wrap bucket hits may re-decode after eviction (correctness
unchanged, bucket-exact wrap is in the key).

### Already bounded (verified, unchanged)

- Person-mask disk cache: 600 MB ceiling, LRU prune
  (stale-recipe first), swept at startup + before each prepare.
- Mask providers: ≤8 (LRU, touch-on-hit), each ≤6 decoded frames
  at stored mask size (~540×960 gray ≈ 0.5 MB → ~3 MB/provider,
  ~25 MB worst case).
- Compositor `startRequest`: `autoreleasepool` in both
  compositors; export pumps pool per iteration.
- CIFilter caches: per-instance, purpose-keyed, bounded by the
  number of purposes.

### Fixed: memory-warning response (was none)

`UIApplication.didReceiveMemoryWarningNotification` now purges
every live renderer's plate/mask caches and every mask provider's
decoded frames (providers stay registered; frames re-decode from
the on-disk mask video). Counted in diagnostics. No tier change —
memory pressure is not a frame-time signal.

### Fixed: precompute autorelease

Mask precompute pass 1 ran Vision + optical flow per sample with
no per-sample pool (the async task's pool drains rarely, so
temporaries could accumulate across a long take). Segmentation and
both flow calls now run inside per-sample `autoreleasepool`s;
results are value bytes and escape safely.

### Noted, not changed

- Still plates retain the full-res source photo (lazy graph).
  The 48 MB budget now bounds how many, but one 48 MP photo
  (~190 MB decoded estimate) still exceeds the budget alone and
  is kept as the single entry. Materialising plates at canvas
  size would fix retention outright but changes render pixels
  (colour-space/rounding) — needs device comparison first.
- `ExtraStyleSceneRenderer` / poster animator caches were out of
  scope (scene engine removal in flight elsewhere).

## 6. Verification

- Scoped `tsc` (strict, `--ignoreConfig`) over touched TS files:
  no errors in them. (Full-tree `tsc` currently reports unrelated
  swarm errors in `editor.tsx` / `backgrounds.ts` / `edl.ts`.)
- Swift: no compiler on this machine; pattern-consistent with the
  module, notification names via raw values to avoid overlay-name
  risk. **Needs a device/CI build to confirm compilation.**
- Device QA still needed: (1) Performance mode preview visibly
  lighter + export identical to Quality-mode export; (2) sustained
  masked preview on a warm phone steps down once, not repeatedly
  (Console log `PreviewQuality`); (3) Settings diagnostics row
  shows measured ms after previewing; (4) memory-warning purge
  does not black-frame the preview.
