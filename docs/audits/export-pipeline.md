# Export pipeline audit — speed / reliability

Scope: `src/app/project/export.tsx`, `src/lib/exportSize.ts`,
`src/lib/media.ts`, `modules/mvmt-compositor/src/index.ts`, and the
native render path in `MvmtCompositorModule.swift`
(`render` → repair ladder → flatten → `transcodeVideoFile`).
Quality presets, bitrates, canvases, frame rates and
preview==export parity are unchanged by everything below.

## How many encodes an export actually does

| Case | Full encodes | Why |
| --- | --- | --- |
| High, no look | 1 | HighestQuality session, delivered as-is |
| High + look (or scene) | 2 | Grade cannot ride the export composition (factory-filter ban); it applies in the post-render transcode at a transparent 16–50 Mbps |
| TikTok/Balanced/Small, no lyrics | 2 | `AVAssetExportSession` cannot take a bitrate, so size control is a reader→writer transcode of the finished render |
| Controlled tier + lyrics | 3 | Lyric-layer masters corrupt in the reader/writer pass (device evidence 2026-11-11), so a bare HighestQuality flatten session stages the file first |
| + target-size miss >3% | +1 | One corrective transcode from the original render at a proportionally reduced rate (no double-generation loss) |
| + truncated-audio master | +1–2 | Repair ladder re-renders through plainer builds; overlays then burn in during the transcode |
| + transcode audio failure | +1 | Passthrough-audio retry of the whole transcode |

These extra encodes are load-bearing workarounds with device
evidence behind them, not accidental redundancy, so none were
removed. Lowering the intermediate render's quality to speed the
controlled tiers was rejected: hardware encode time is dominated
by resolution/fps, and a weaker intermediate risks visible
double-compression in the delivered file. The one structural
saving worth a future device test is whether the lyric flatten is
still needed on current iOS — if a styled master ever transcodes
cleanly direct, controlled+lyrics drops from 3 encodes to 2.
Do not remove it on reasoning alone; it exists because of a
measured corruption.

## Bugs found and fixed

### Cancellation only reached the first stage (fixed, native + JS)
`cancelExport` cancelled only the first export session. A Cancel
tap during composition build, the repair ladder, the lyric
flatten, or the size/grade transcode — often the longest stages —
did nothing, and the export delivered anyway; a cancel during the
transcode could even fall through failure recovery and deliver
the master. Worse, the transcode's passthrough retry would start
a second full encode after a cancelled first attempt.

Fix: `ExportSessionStore` now tracks active ids (begun before the
composition build, ended when `render` returns) and a cancelled
set. `cancel` cancels whichever session is currently registered
(main / repair / flatten sessions all register) and sets the
token; every stage boundary checks it (`throwIfExportCancelled`,
removing intermediates), the transcode pump checks it per sample
buffer and stops feeding both inputs, and the retry loop refuses
to start a cancelled encode. A cancelled export now throws the
canonical "The export was cancelled." from any stage and delivers
nothing. JS shows "Cancelling…" and ignores repeat taps, and
leaving the screen mid-render cancels instead of orphaning the
render into caches.

### Progress: backwards jumps and per-frame re-renders (fixed)
- The transcode pump emitted progress per video frame — up to
  60 bridge events/sec, each re-rendering the whole Export screen
  (preview included) for a whole-percent bar. Now native emits at
  ≥2% of the transcode stage, the session poller emits on ≥0.5%
  change, and JS only setStates on whole-percent change
  (≤101 updates per export).
- The bar could move backwards: a repair-forced overlay burn
  starts after progress already hit 100% (ceiling was 1.0 when no
  transcode was planned), and the corrective pass restarts the
  transcode scale. JS now clamps progress monotonic.
- Remaining inaccuracy (documented, not fixed): the 80/20
  session/transcode split is nominal. Flatten and repair stages
  report no progress, so the bar sits at 80% through a whole
  extra encode in the lyrics case. Weighting stages honestly
  needs per-stage progress plumbing through flatten/repair —
  worth doing, but it is a bigger native change than this pass.

### Temp files leaked on failure and accumulated forever (fixed)
- Partial `outputURL` survived a failed/cancelled session and a
  failed post-render measure; transcode setup/start failures left
  their output file. All now removed on those paths.
- The delivered file was never deleted: every export left a full
  mp4 in caches indefinitely (plus partials from a killed app).
  Now a new render deletes the previous delivered file
  (`deleteExportFile`, guarded to `mvmt-export-*.mp4`), and each
  render fire-and-forget sweeps export files older than 24h from
  caches at background priority. 24h is beyond any live
  completion screen (in-memory state) and any in-flight render.

### Double-tap / mid-render edits (fixed, JS)
- `phase` state alone could not stop a double-tap starting two
  native renders before re-render; a synchronous ref guard now
  does (the second render would have orphaned the first's
  progress/cancel id).
- Quality/size/switches stayed live during rendering: changing
  quality rebuilt the preview composition mid-export and made the
  finished file "stale" on arrival. Options are now locked
  (dimmed, no touches) while rendering.
- The preview player kept decoding the same composition during
  the encode if the user had pressed play; render now pauses it
  and disables the play button until done.

### Silent size-control fallback (surfaced, JS)
Transcode failure deliberately delivers the original render
(never fail an export) — but for a controlled tier that silently
meant a much larger file than the estimate promised. The
completion card now says so when a controlled tier delivered
without `appliedVideoBitrate`. (A failed grade-only pass is still
undetectable from the result record; adding an `appliedGrade`
flag to `CompositeResult` would close that.)

### Serial take inspection (fixed, JS)
Export validation awaited `inspectAsset` once per unique take in
sequence; they are independent and now run via `Promise.all`.

## Verified already-good (no change)
- Target-size math is mirrored exactly TS↔Swift and unit-tested
  (`test:looks`, incl. tier bitrates 16/8/4.5 Mbps and the
  800 kbps floor); corrective pass re-runs from the original
  render, not the first transcode.
- Duration/audio guards reject corrupted transcodes and fall back
  to flattened/master instead of delivering stubs.
- Intermediates (repair, flatten, first transcode) are removed on
  the success paths; result facts are measured from the file.
- Progress/cancel are keyed by a fresh per-render export id, so
  stale events cannot leak between attempts; error state offers
  retry; save/share failures surface notes instead of crashing.

## Verification
- `npx tsc --noEmit` — clean.
- `npm run test:looks` — 17/17 pass (export-size math untouched).
- Swift: no Xcode/swiftc in this environment, so the native
  changes are **not compile-verified** — they need the next
  device/CI build. Changes are confined to the export store,
  stage-boundary checks, pump cancel/throttle branches, and
  cleanup removals; no preset, bitrate, canvas, or composition
  code was touched. Device checks worth running: cancel during
  TikTok+lyrics export (flatten and transcode stages), cancel
  during High+look, and confirm the bar never goes backwards on
  a target-size export that triggers the corrective pass.


## Follow-up: flatten removed, frame progress (2026-12-26)

The 3-encode controlled-tier + lyrics path is gone without
transcoding a lyric-layer master directly (the measured
corruption): when a post-render transcode is guaranteed (size
control or a grade), Standard now defers lyrics/watermark to
that transcode — the same burn-in seat HQ/Max, the repair
ladder and the custom-compositor path already used — so the
stage master is a vanilla file and no flatten encode is needed.
2 encodes, and lyrics burn after the grade, matching the
preview overlay order. If the transcode fails or is
guard-rejected, the export re-renders once with overlays in the
master (historical fallback semantics) or fails visibly when
even that build must defer (custom compositor) — a clean stage
is never delivered silently. `flattenRenderedFile` remains as a
safety net for any path that still produces a lyric master.

Also: transcode GOP is 2s at any frame rate (was 60 frames =
1s at 60fps) with explicit B-frame reordering; the person-mask
provider's decoded-frame cache is byte-budgeted (~24MB) instead
of 6 frames, so transition/body re-requests stop re-decoding
mattes during export; progress events carry stage + frame
counts (real appended buffers in the transcode pump) and the
Export screen shows stage · frame x / y · ETA from the observed
rate. Device timing unverified — needs the next device build:
controlled-tier + lyrics export (lyrics present, order over
grade), High + look + lyrics, transcode-failure fallback, and
cancel during the finishing pass.
