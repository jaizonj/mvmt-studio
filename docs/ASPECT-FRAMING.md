# Aspect / framing engine

Project canvas aspect modes **9:16 (default), 16:9, 4:5, 1:1, 21:9**,
person-layer scale/position per clip/project, and overlay safe areas.
JS contract: `src/lib/framing.ts`; native mirror:
`modules/mvmt-compositor/ios/AspectFraming.swift`. The two state the
same numbers twice — keep them in sync.

## Canvas / renderSize

| Aspect | Export canvas | Balanced (⅔) | Small (½) |
|---|---|---|---|
| 9:16 | 1080×1920 | 720×1280 | 540×960 |
| 16:9 | 1920×1080 | 1280×720 | 960×540 |
| 4:5 | 1080×1350 | 720×900 | 540×675→676* |
| 1:1 | 1080×1080 | 720×720 | 540×540 |
| 21:9 | 2520×1080 | 1680×720 | 1260×540 |

*even-rounded for the encoder. High/TikTok = full canvas; High 9:16
keeps the historical take-canvas raise (4K takes export 4K).

- Stored: `Project.framing.aspect` (UI source of truth) and
  `Edl.aspect` (set by `edlWithAspect` / the shuffle bridge). Both
  optional; absent = 9:16.
- `edlToCompositeRequest` pins a non-default aspect's canvas to the
  exact export resolution (stale stored canvas cannot render the
  wrong shape) and emits `aspect` only when non-default, so default
  requests are byte-identical. Export overrides the canvas with the
  tier canvas on the same shared request (preview == file).
- Native builder: `AspectFraming.canvasSize` — requested canvas is
  the renderSize; an explicit aspect repairs a ratio mismatch
  (pixel count preserved) but never overrides a tier-scaled size.
- Preview canvas cap is a 1080×1920 pixel budget + 1920 long edge
  (`NativePreview`), so 21:9 previews at 1918×822 — the largest
  exact-21:9 even pair inside the caps (1920 wide has no exact
  even height). Every canvas above is exact-ratio (2520/1080 =
  21/9; the old 2560×1080 was 1.59% off), and the 21:9 tiers
  scale exactly, so native ratio repair never touches them; a
  stale stored 2560×1080 request is 1.59% off and IS repaired.

## Person transform

`PersonTransform { scale 0.2..1.6, offsetX/Y ±0.4 }` (offsets are
canvas fractions, +right/+down). Resolution **segment
(`EdlSegment.personTransform`) > take (`Take.personTransform`) >
project (`ProjectFraming` person fields) > identity**
(`resolvePersonTransform`). Identity emits no fields anywhere.

Applied **exactly once**, by clip kind:

- **Masked** (background set): rides the background payload;
  Transitions stage scales/offsets subject + mask about the canvas
  centre, background plate stays full-canvas (`backgroundFit`
  fill/fit is the plate's own control).
- **Unmasked**: rides the clip (`personScale/OffsetX/Y`); the
  builder folds it into the layer transform on top of aspect-fill
  (`AspectFraming.clipTransform` — identity reproduces the
  historical transform operation-for-operation). Whole-clip
  reframe. Transition tracks reuse the segment transform, so
  dip/crossfade/creative boundaries carry the framing on both
  sides; creative kernels are extent-generic.

Layout, validation, edit modes, editor partials and hydration all
carry/sanitise the override; identity is never stored.

## Overlay safe areas (lyrics + watermark)

One metric set (`safeAreaMetrics` / `AspectFraming.safeArea`),
keyed off the **short side** (`ref`): portrait/square `ref == width`
so every historical number is unchanged; landscape type/watermark
keep 1080p size instead of scaling with frame width.

- Lyric font = `sizeRatio × ref`; line width cap =
  `min(maxWidthRatio × W, 1.6 × ref)`; top inset
  `min(0.16·ref, 0.10·H)`, bottom `min(0.20·ref, 0.12·H)`,
  side inset `0.04·ref`, chat-bubble shift `0.06·ref`.
- Watermark width `0.27·ref`, margin `0.045·ref`.
- JS overlays (`LyricsOverlay`, `WatermarkOverlay`) and the native
  burn-in read the same formulas — preview == export per aspect.

## Hydration

All fields optional. Malformed aspect/person values are dropped or
clamped at load (`persistence.ts`); absent framing reads as 9:16
defaults and renders exactly as before this engine existed.

## Tests

`npm run test:framing` (canvas table, tiers, resolution, safe
areas) and the `aspect:`/`person:` cases in `npm run test:edl`
(request pinning, byte-identical default, payload routing).
Native geometry is not unit-tested (no Swift test target); it is
verified by device preview/export parity.
