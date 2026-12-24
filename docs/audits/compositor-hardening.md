# Native compositor hardening audit (2026-12-24)

Scope: `modules/mvmt-compositor/ios/*.swift` — validate-and-throw
AVFoundation calls, force unwraps, memory peaks, writer/reader error
handling, cancellation. Fixes are HIGH-confidence / low-risk only
(wrap in the existing `avTry` NSException guard, guard unwraps, clamp
inputs). No sync, shuffle, or preview/export-parity behaviour was
changed. No Mac build was available; Swift was kept simple and
brace/paren balance checked mechanically. **A CI/device build is
still the verdict.**

Note on concurrency: another agent was actively editing
`MvmtCompositorModule.swift` during this audit (export-cancellation
work: `ExportSessionStore.isCancelled`, cancel checks in the repair
ladder / flatten / transcode pump). Edits below were applied after
that file settled, with an mtime guard against clobbering. The
cancellation findings in the original scope were largely addressed
by that work — see "Cancellation" below.

## Already in good shape (verified, untouched)

- `MvmtExceptionGuard` (ObjC `@try/@catch`) + `avTry` already wrap the
  known crash species: `insertTimeRange`/`scaleTimeRange` (guarded
  helpers), export-session creation + `videoComposition` assignment
  (all sites), preview `item.videoComposition`, writer-input
  initialisers (video + audio, with HEVC→H.264 fallback), transcode
  reader/writer setup, device format/exposure configuration,
  loudness/EQ/mix-master reader setup.
- No `try!`, no `as!`, no `fatalError`/`preconditionFailure` anywhere
  in the module. `addMutableTrack` results are all guarded.
- Reader loops check `reader.status == .failed` after draining;
  transcode checks `writer.status == .completed && reader.status
  != .failed` and deletes the partial file; export sessions surface
  `exporter.error` for `.failed`/`.cancelled`.
- Banned items clean: no `preroll` call (comments only), no
  `AVVideoExpectedSourceFrameRateKey` in any writer settings
  (comments only).
- `LookVideoCompositor.startRequest` finishes exactly once on every
  path, inside `autoreleasepool`, no force unwraps.

## Fixes applied (all in `MvmtCompositorModule.swift`)

New helpers next to `avTry`:

- `appendGuarded(_:_:)` — `AVAssetWriterInput.append` returns false
  on ordinary failure but **raises** when the writer is no longer
  writing or sample timing is invalid for the session. A raise now
  reads as `false`, so callers take their existing append-failed
  path.
- `OnceFlag` — one-shot claim for callbacks AVFoundation may invoke
  more than once; prevents DispatchGroup over-leave and
  CheckedContinuation double-resume (both process aborts).

| # | Site | Was | Now |
|---|------|-----|-----|
| 1 | Transcode pump (video+audio) | `input.append`, `markAsFinished`, `group.leave()` unwrapped, leave not once-guarded — a handler re-invoked after finish over-leaves the group | `appendGuarded`, guarded `markAsFinished`, `OnceFlag` per pump, early return once done |
| 2 | Transcode start | `startReading`/`startWriting`/`startSession` unwrapped | inside `avTry`; failure cancels reader+writer, deletes partial, returns nil (same as before) |
| 3 | Transcode `finishWriting` | raise ⇒ completion never called ⇒ continuation hangs forever | `avTry` + resume-exactly-once |
| 4 | Capture `handleVideoBuffer` / `handleAudioBuffer` | `append` unwrapped (audio result also ignored) | `appendGuarded`; video failure still finishes the take, audio still best-effort |
| 5 | Capture `addAudioInputLocked` | `writer.add` unwrapped — and this can run **after** `startWriting` (first audio buffer after first frame), which raises | guarded add; a raise degrades to video-only, same as a `canAdd` refusal |
| 6 | Capture `startWriterLocked` | `writer.add(videoInput)`, `startWriting`, `startSession` unwrapped | inside `avTry`; raise ⇒ `abortCaptureLocked` with a descriptive error |
| 7 | Capture finish | `markAsFinished`/`finishWriting` unwrapped; raise ⇒ stop promise never resolves | guarded; raise routes into the same completion path exactly once |
| 8 | `configureSessionLocked` | `session.addInput`/`addOutput` unwrapped inside `beginConfiguration` — a raise also strands the session uncommitted | guarded; video-input failure takes the existing `deviceError` path (commit still runs), audio/outputs degrade silently as before |
| 9 | `applyPresetSteeringLocked`, `.inputPriority` assignment | `sessionPreset` setter unwrapped (documented throw species in this file's own history) | guarded; `.inputPriority` raise ⇒ preset-steering fallback |
| 10 | `decodeMonoPCM` (sync measurement decode) | `reader.add`/`startReading` unwrapped; `Int(CMTimeGetSeconds(range.duration) * rate)` — **traps** on indefinite/NaN duration, and a lying duration reserves gigabytes | guarded add/start (throws `exceptionError`); reserve only when finite, clamped to 2.4M samples (~5 min @ 8 kHz). Decode output unchanged |
| 11 | `waveformPeaks` | `reader.add`/`startReading` unwrapped | guarded; failure returns nil (existing fallback) |
| 12 | `lyricColor` | `text.firstIndex(of: "(")!` force unwrap | `guard let open … open < close` |
| 13 | Render audio-health check | `masterAudio!` (safe by short-circuit, still a force unwrap) | `(masterAudio ?? 0) < …` — equivalent given `renderSeconds > 0` |
| 14 | `buildComposition` canvas | only `> 0` checked; absurd JS canvas ⇒ giant render buffers / encoder rejection | also `<= 8192` per dimension (covers 8K) |
| 15 | Preview `seek` | non-finite seconds ⇒ invalid `CMTime` seek target | non-finite treated as 0 |

After these, the main module has **zero force unwraps** (regex scan),
and every `append`/`add`/`sessionPreset`/`videoComposition`/
`startWriting`/`startSession`/`markAsFinished`/`finishWriting` call
is either inside `avTry` or a documented non-throwing site.

## Findings NOT fixed (need a decision / bigger change / device proof)

1. **`exportAsynchronously` unwrapped (4 sites).** Session creation
   and configuration are guarded, so the known raise species are
   covered; but if `exportAsynchronously` itself raised, the
   `CheckedContinuation` would never resume (hang, not crash).
   Same resume-once pattern as fix #3 would close it — left out
   because those sites were under concurrent edit.
2. **Reader drain loops have no `autoreleasepool`** (loudness, EQ
   analysis, mix-master analysis, `decodeMonoPCM`, `waveformPeaks`).
   Sample buffers are ARC-managed and per-buffer arrays are freed,
   so peaks are bounded in practice; but ObjC-autoreleased objects
   inside AVFoundation can accumulate over a long decode. Wrapping
   needs restructuring `return`/`throw` inside the loops — not a
   low-risk mechanical edit without a build.
3. **`decodeMonoPCM` sample array grows unbounded** for a very long
   track range (whole take + song window at 8 kHz mono Float32 ≈
   32 KB/s — a 10-minute song ≈ 19 MB, acceptable; an hour-long
   import ≈ 115 MB, not). Capping changes sync-measurement inputs,
   so it needs Jaizon's call, not a hardening drive-by.
4. **Capture finish doesn't check `writer.status`/`.error`** before
   measuring the file. Deliberate-looking: an append failure
   mid-take keeps the partial file. An unreadable file still errors
   via `measureCaptureOutcome`. Left as-is.
5. **CIFilter params in `gradedImage`** come from JS look values;
   NaN values are skipped by the identity comparisons, but extreme
   finite values (e.g. temperature) are unclamped. `setValue` raises
   only on unknown keys (all keys here are fixed strings), so this
   is a visual-quality bound, not a crash — clamping would change
   grade output, i.e. parity territory.
6. **Extra Styles files** (`ExtraStyles*.swift`, ~14k lines): no
   `try!`/`as!`/`fatalError`; two `baseAddress!` force unwraps in
   `ExtraStylesAudio.swift` (FFT split-complex, lines ~351–354 —
   non-empty buffers, so practically safe). Not edited: Extra Styles
   removal was in flight the same day; hardening files slated for
   deletion would conflict. If any survive the removal, re-audit
   `ExtraStylesCompositor.startRequest` for finish-exactly-once.

## Cancellation (observed state)

At audit start, `cancelExport` reached only the first export
session; repair/flatten/transcode stages were uncancellable. During
the audit another agent landed exactly that fix (cancelled-id
registry, checks between stages and inside the transcode pump,
partial-file cleanup). This audit's pump changes (fix #1) compose
with it: cancel still finishes both inputs and drains the group,
now exactly-once. Remaining gap: the analysis decodes (loudness /
EQ / mix-master / waveform / sync) have no cancellation — they are
bounded, synchronous decodes; cancelling them needs a token threaded
through, not a guard.

## Verification

- Regex scans: force unwraps 2 → 0 in main module; `try!`/`as!`/
  `fatalError` 0 before and after; banned preroll/writer-key absent
  (comments only).
- Brace/paren/bracket balance exact after edits.
- No Swift compiler on this machine — **not compile-verified**.
  First CI build must confirm; watch especially the local-function
  captures in the transcode pump and the `avTry({ … }) == nil`
  multi-condition guards.
