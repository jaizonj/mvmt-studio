# Keyframes + layered person effects

Creative automation for the Scene tab: song-frame keyframe tracks
for seven params, and a stack of up to three person-effect layers
with per-layer opacity/blend. Spec + pure math:
`src/lib/keyframes.ts` and the stack section of
`src/lib/posterStencil.ts` (both unit-tested,
`npm run test:keyframes`).

## Keyframes

### Params

| Param | Range | Static base | Evaluated |
| --- | --- | --- | --- |
| `speed` | 0.25–2× | segment speed | JS, at the segment's song frame (steps per cut) |
| `personScale` | 0.5–1.6× | framing/segment/take placement | native per frame (masked stage); JS segment-frame value is the base/fallback |
| `effectIntensity` | 0–1 | 1 | native per frame (natural ↔ styled mix) |
| `posterGlow` | 0–1 | poster glow (0.55) | native per frame |
| `posterDepth` | 0–1 | poster depth (0.6) | native per frame |
| `edge` | −2…+2 | mask Edge slider | native per frame |
| `lightMatch` | 0–1 | mask Light match | native per frame |

### Clock and storage

- Frames are **song frames**: integer frames at the project fps
  (30) on the song's own timeline,
  `regionStartFrame + timelineFrame` — the lyric clock. A key
  stays glued to its beat/lyric when the cut is re-shuffled.
- Stored sparse on the project: `Project.keyframes` is a partial
  record; a param with no keys is absent; empty/malformed
  sanitises to `undefined`. **Absent = static**, and stored
  projects + bridge payloads are byte-identical to
  pre-keyframe builds.
- Track values are **absolute**: while a track exists it
  overrides the static slider for that param. Before the first
  key and after the last, the end value holds. Between keys,
  interpolation uses the **destination** key's easing
  (`linear`, `ease-in`, `ease-out`, `ease-in-out` default,
  `hold` = stepped). Duplicate frames: last edit wins. Cap 128
  keys/track.

### Resolution / preview = export

One translation point: `edlToCompositeRequest`
(`src/lib/edl.ts`), fed the same `keyframes` option by the
editor preview and the export screen.

- **Speed** is composition timing, so JS resolves it at each
  segment's song frame into `clip.speed`. Editing the speed
  track also **bakes** it (`edlWithKeyframeSpeeds`): segment
  speeds + timeline layout are rewritten sequentially, so the
  timeline, playhead and render agree, and the builder then
  resolves the same value at the same frame (fixed point,
  tested). Source ranges never move (`skipReanchor`).
- **Visual params** stamp into each clip's background as
  `keyframes: { fps, songFrameAtClipStart, keys[] }` (speed
  never rides the bridge). The native stage
  (`Transitions.swift` `applyKeyframes`) evaluates them per
  frame on the composition clock:
  `songFrame = songFrameAtClipStart + (compositionTime −
  clipStart) × fps`, writing personScale / edge / lightMatch /
  poster glow+depth into the record before the plate and
  subject read them, and returning effect intensity for the
  natural↔styled mix. Same code path in preview and export.
- No background on a clip: speed and person scale still apply
  (scale resolves at the segment frame into the clip fields);
  effect/poster/edge/light tracks are inert until a plate is on.
- Continuity-shared plates render their poster shader from the
  shared record, so glow/depth keys apply to body spans; the
  shared plate inside a continuity transition window keeps the
  static glow/depth.
- Undo restores the EDL (including baked speeds) but not the
  tracks themselves; deleting keys is the way back.

### UI

Scene tab, under Background/Person: param chips (with key
counts), one value slider, easing chips, **Add key at
playhead**, and the selected param's key list with delete
(`src/components/KeyframePanel.tsx`). Seed the first key at the
current value, scrub, add the next.

## Layered person effects

- Stack of **≤ 3** layers, bottom first; each layer is a full
  person-effect config + `opacity` 0–1 + `blend`
  (`normal` / `screen` / `multiply` / `overlay`).
- Owner: `Take.personEffectLayers`, mirrored into
  `background.renderLayers`; `Take.personEffect` +
  `background.render` mirror the **bottom** layer, so older
  builds still show an effect. The stack rides the per-take
  effects patch (`personEffectLayers`), so apply-to-all /
  plate switches preserve each take's stack.
- **Legacy migration is byte-identical**: no stack stored →
  sanitize keeps it absent → payload is exactly the legacy
  `render` block. A stack equivalent to a single effect (one
  layer, opacity 1, normal) also collapses to that block
  (`personEffectPayload`). Only a real stack emits
  `renderLayers`, each layer translated through
  `personRenderPayload` — the single JS→native translation
  point, so layers cannot drift from the single-effect shape.
- Native chain (`Transitions.swift` stage +
  `PosterStencilRenderer`): each layer stages its premultiplied
  subject through the same matte (filter slot = layer index,
  P0-4 discipline) and blends over the accumulated frame,
  alpha-weighted by subject alpha × layer opacity — the plate
  outside the matte is untouched for every blend mode. A failed
  layer drops out; never black. The legacy single layer keeps
  its exact premultiplied foreground; a real stack's split
  foreground (continuity/occlusion) is the finished frame cut
  by the matte.
- Effect intensity mixes the whole stack toward the natural
  masked composite (0 = natural exactly, 1 = full stack).
- UI: Scene tab → Person → **Effect layers** list (tap to edit
  that layer in the picker above, ↑/↓ reorder, remove, Add
  layer duplicates the selected layer, opacity slider + blend
  segmented control for the selected layer). Natural on a layer
  removes it; collapsing to one normal full-opacity layer
  returns to legacy storage.

## Verification

- `npm run test:keyframes` — sanitize/sparse, easing/evaluation,
  layer edits, blend math, legacy byte-identity (stored stack
  path and request build), segment song-frame resolution, speed
  baking fixed point, Swift record contract.
- Swift is uncompiled on this machine; device/CI build still
  owed (layer blend look, per-frame keyframe smoothness at
  30/60 fps export, continuity-window behaviour).
