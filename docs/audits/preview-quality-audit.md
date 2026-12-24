# Preview vs Export Quality/FPS Audit — 2026-12-24

Read-only audit. Baseline: HEAD `7031129`. Note: the working tree already
contains an uncommitted fix for the top finding (`previewRenderRequest`
in `src/components/NativePreview.tsx` + `playerLayer.contentsScale` in
`MvmtCompositorModule.swift`, both dated 2026-12-24) — this audit
validates that fix and flags what remains. No code was edited here.

## Verdict

Preview looked worse/less smooth for three compounding reasons, in order:

1. **Frame rate (main cause).** Editor/record preview requests inherit
   the EDL's 30fps grid; High/TikTok exports render 60fps. Takes are
   shot at 60fps, so preview sampled them at half cadence — motion
   literally half as smooth as the file.
2. **Realtime render load.** Preview renders the full take canvas
   (up to 2160×3840 for 4K takes) in realtime through a custom
   compositor; export renders offline and can take as long as it
   needs. Dropped/late frames in preview read as judder; the export
   file never drops.
3. **Display scaling.** At HEAD the `AVPlayerLayer` had no
   `contentsScale`, so on a 3x display CoreAnimation could composite
   at 1x and upscale — softness the exported file doesn't have.

Bitrate is **not** a preview factor: preview is never encoded.
Export-only encoding: `AVAssetExportPresetHighestQuality` master,
then optional transcode at 16 Mbps (TikTok) / 8 (Balanced) /
4.5 (Small) H.264 (`src/lib/exportSize.ts`).

## Evidence

### Frame rate path
- `src/lib/edl.ts:27` `DEFAULT_FPS = 30`; `edlToCompositeRequest`
  (`edl.ts:614`) defaults `frameRate: options.frameRate ?? edl.fps`.
- Editor preview (`src/app/project/editor.tsx:870`) and record
  calibration preview (`record.tsx:171`) pass **no** `frameRate`
  → 30fps. Export screen passes 60 for high/tiktok, 30 for
  balanced/small (`export.tsx:262`); its stage preview shares that
  request, so Export-screen preview was already 60 on those tiers —
  the editor/record previews were the odd ones out.
- Native builder renders exactly the request rate:
  `videoComposition.frameDuration = 1/frameRate`
  (`MvmtCompositorModule.swift:1423`); no native floor (a previous
  native `max(frameRate,60)` was reverted with an Edit crash fix —
  do not re-add it natively).
- Capture is 60fps (`settings.tsx:93-94`: 1080p60 / 4K60), so the
  30fps preview grid discards every other captured frame.

### Canvas / render load
- `edlWithTakeCanvas` (`edl.ts:527`) raises canvas to the largest
  take; editor preview uses it → 4K takes preview at 2160×3840
  `renderSize` (`MvmtCompositorModule.swift:1419`, `renderScale`
  never set, so 1.0). On-screen preview is ~326pt wide (~978px at
  3x): rendering 4K to show ~1K.
- With a Look, preview installs `LookVideoCompositor`
  (custom `AVVideoCompositing`, 32BGRA in/out, GPU `CIContext`
  render per frame, Swift:240-254, 1598). BGRA at 4K60 is ~2 GB/s
  of frame traffic before the grade math. Export pays the same
  compositor in the transcode pass (Swift:5814) but offline.
- Preview player is a plain `AVPlayer`/`AVPlayerItem` with the
  composition (Swift:6769-6782); no `preferredForwardBufferDuration`
  or stall tuning (defaults are correct for local assets — leave).
  Frame pacing is display-driven; any compositor overrun = dropped
  frame, unlike the export session (`HighestQuality`, Swift:5029).

### Display
- `MvmtPreviewView` (Swift:6967): `resizeAspectFill`, frame=bounds.
  HEAD: no `contentsScale`. Working tree adds
  `playerLayer.contentsScale = UIScreen.main.scale` — correct,
  display-only.

## Recommended exact settings

Already in working tree — keep, they are the right shape:

1. `NativePreview.previewRenderRequest`: floor preview
   `frameRate` at **60**; cap preview canvas at **1080×1920**
   (aspect preserved, even dimensions, pass-through at/below cap).
   Applied only in the preview component — export requests never
   pass through it.
2. `playerLayer.contentsScale = UIScreen.main.scale`.

Why safe: cut boundaries live on the 30-grid and 30 divides 60, so
every boundary lands exactly; clip start/duration seconds, sync
offsets and `syncAdjustFrames` are untouched. Canvas cap is still
≥ preview physical pixels, so no visible softness; framing math is
proportional (transforms/lyric layout scale with renderSize).

Not recommended:
- Native 60fps floor in the builder (reverted once with a crash;
  JS preview-only floor achieves it without touching export).
- `videoComposition.renderScale < 1` as an alternative cap: it
  would also shrink the export if set in the shared builder, and
  interacts with animation-tool layer sizing. JS canvas cap is
  preview-scoped and explicit.
- Any `AVPlayer` preroll (banned) or
  `AVVideoExpectedSourceFrameRateKey` in writer settings (banned) —
  neither is needed; pacing comes from `frameDuration`.

## Perf tradeoffs / parity risks

- **60fps preview doubles compositor work** vs 30 (decode + BGRA
  grade). The 1080×1920 cap offsets this for 4K projects (¼ pixels
  × 2 rate = ½ the old load). For 1080p60 projects it's a straight
  2x — iPhone 17 Pro Max should hold it; older devices may thermal-
  throttle on long graded previews. Watch item, not a blocker.
- **Balanced/Small parity note:** those files are 30fps/720p/540p;
  editor preview (60fps, up to 1080×1920) will now look *better*
  than the file. Acceptable per user complaint direction, but the
  Export screen caption already states tier fps — keep it truthful.
- **Extra Styles scene** (being removed separately) layouts are
  renderSize-proportional; cap changes absolute pixels only.
- Lyrics/watermark in preview are JS overlays, unaffected by canvas
  cap; export burn-in still renders at full export canvas.
- Seek remains tolerance-zero (Swift:6830); at 60fps grid seeks land
  on the same instants.

## Verification still needed (device)

- 60fps take, editor preview vs TikTok export side-by-side smoothness.
- 4K60 project with a Look: sustained preview, watch for judder/heat.
- Confirm no regression: shuffle timing, lip-sync, countdown.
