# Compositor crash & perf audit (read-only)

Date: 2026-12-24. Scope: `modules/mvmt-compositor/ios/*.swift` (~23.3k lines;
`MvmtCompositorModule.swift` ~9.1k, Extra Styles ~14k). No code edited.
Line numbers as of audit time — swarm edits were landing during the audit,
so re-grep before fixing.

## Overall verdict

Crash discipline is unusually good: `avTry`/ObjC `@try` guard exists
(`MvmtExceptionGuard.m`), insert/scaleTimeRange are guarded wrappers,
export-session creation + videoComposition assignment are guarded,
custom compositors finish every request exactly once with no force
unwraps, capture writer-input creation is guarded with H.264 fallback.
Only 4 force-unwraps in the whole module, no `try!`/`as!`/`fatalError`.
Remaining risk is concentrated in (a) global compositor slots,
(b) the transcode pump, (c) a tail of unwrapped validate-and-throw
calls, (d) multi-encode export cost + full-res preview grading.

---

## P0 — fix first

### P0-1. Global compositor slots race: preview vs export vs preview
`LookCompositorStore` (MvmtCompositorModule.swift:198-215) and
`ExtraStyleCompositorStore` (ExtraStylesCompositor.swift:1515-1532) are
single process-global slots read per frame by the custom compositors.
Writers: preview build sets/clears them (:1597, :1605, :1627, :1635);
graded/scene transcode sets them and **clears on exit** (:5851-5863).
Failure modes:
- Export transcode running while a preview plays (or preview rebuild
  during export): one side's grade/scene silently applies to the other,
  or the transcode's `defer` clears the slot mid-preview / a preview
  build clears it mid-export → ungraded or wrong-look export delivered
  as success. Silent wrong output, worst class.
- Two previews (editor + export screen) with different looks: last
  builder wins for both.
- Scene slot holds a strong scene reference; release from JS while a
  frame is in flight is safe memory-wise but the *next* frame can
  switch scenes mid-render.
Fix: carry params per-composition, not global. Options: subclass
instance state via `AVVideoComposition` subclass with associated
params, or key the store by composition identity
(`ObjectIdentifier(videoComposition)`) with the compositor resolving
its own composition from the request; at minimum, serialize
preview-build vs transcode with a shared lock/queue and snapshot +
restore the slot around the transcode instead of clearing it.
Note: user has ordered Extra FX removal — deleting Extra Styles
removes half this surface; the Look slot still needs the fix.

### P0-2. Transcode pump: DispatchGroup double-leave + no autoreleasepool
MvmtCompositorModule.swift:6095-6155. Each
`requestMediaDataWhenReady` handler calls `group.leave()` on EOS or
append failure, with no once-guard. If AVFoundation invokes the handler
again after `markAsFinished()` (documented as possible around
back-pressure transitions), the second `leave()` unbalances the group
→ `EXC_BREAKPOINT` crash in libdispatch. Also the pump loop and every
`copyNextSampleBuffer` decode loop in the module (transcode :6097,
loudness :3570, EQ :3791, mix-master :4645, sync :6464, waveform
:6651, ExtraStylesAudio:173) run without `autoreleasepool` — sample
buffers/block buffers accumulate in the queue's pool for the whole
file; on long exports this is the classic reader/writer OOM/jetsam.
Fix: `AtomicBool`/lock once-flag per input before leave; wrap each
pump iteration (and decode-loop iteration) in `autoreleasepool`.

---

## P1 — significant

### P1-1. Unwrapped validate-and-throw AVFoundation calls
Guarded pattern exists but doesn't cover:
- Builder: `instruction.timeRange =` (:1450), `layerInstruction.setTransform/setOpacityRamp` (:1453-1455), `videoComposition.instructions =` (:1533), `videoComposition.animationTool =` (:1563) — none in avTry. A malformed EDL (zero/negative ramp range, overlapping instructions) raises NSException on the builder queue → abort. This is the same class that crashed device 2026-11-09/10.
- Transcode composition setup is inside avTry ✓, but capture `writer.add(videoInput)` (:8494) and audio `writer.add(input)` (:8550), Extra Styles clip `writer.add(input)` (ExtraStylesCompositor.swift:3244) are not (canAdd checked for video; audio path check is weaker).
- `reader.timeRange = range` + `reader.add(output)` outside avTry in sync decode (:6482, :6497) and waveform (:6676, :6689); invalid range (negative duration from a corrupt asset) throws. Loudness/EQ/mix-master readers do this inside avTry ✓ — copy that shape.
- `item.audioMix = built.audioMix` (:6780) unguarded next to the guarded videoComposition line.
Fix: wrap each in avTry, degrade like neighbouring code.

### P1-2. PreviewEntry data race
PreviewEntry mutable state (`didEnd`, `lastStatus`, observer tokens,
:6725-6743) is mutated from KVO callbacks, main-queue notification,
periodic time observer, and JS-called setPaused/seek/release on
arbitrary queues (:6808-6848) with no lock (the store lock only
guards the dictionary). AVPlayer play/pause/seek also called off-main.
Torn state is mostly benign today; `release` racing `setPaused` can
double-remove time observer (crash) if JS calls both concurrently.
Fix: confine entry state to main actor / serial queue; make release
idempotent under the store lock.

### P1-3. Export is up to 4 encodes; temp files accumulate
render() path: HighestQuality master (:5095) → optional repair
re-renders ×2 (:5255) → optional flatten session (:5700) → transcode
(:5868) → optional corrective transcode. Each is a full decode+encode
at up to 1080×1920; HighestQuality master bitrate makes intermediates
huge. Delivered exports and captures land in Caches with UUID names
and are never pruned by the module (:5140, :8118) — disk fills over
weeks, then writer/export start failing. Fix: prune `mvmt-export-*`/
`mvmt-capture-*` older than N days (or keep last K) at module init;
consider rendering master at target-ish quality when a transcode is
already planned (careful: grade transparency + repair ladder depend
on master quality — measure first).

### P1-4. Preview grading cost = full-res BGRA + per-frame filter allocation
Preview composition renderSize = full canvas (1080×1920, :1419) at
request frameRate; LookVideoCompositor forces BGRA conversion of every
source frame (:240-257) and `gradedImage` (:4967) allocates up to 6
CIFilters + parameter dictionaries **per frame**. On a 60fps preview
that's the lag/heat budget. ExtraStylesCompositor additionally
rasterizes full-canvas CG contexts per frame (ExtraStylesCompositor
:2134-2306). Fix: cache CIFilter instances per look-params hash
(filters aren't thread-safe — cache per compositor instance, requests
are serial per instance); skip BGRA requirement when no grade
(identity look shouldn't install the compositor at all — verify);
consider preview renderScale < 1 with export at 1.0 (parity: grade
math identical, resolution differs — user explicitly wants preview
fps/quality up, so prefer filter caching + avoid double conversion
before cutting resolution).

---

## P2 — moderate

- **P2-1 Unbounded caches.** LoudnessCache/EqRenderCache dictionaries
  (:894-937) never evict; ExtraStyleSceneStore (:1481) leaks scenes if
  JS forgets release; spriteCache (ExtraStylesCompositor:2138)
  unbounded CGImages. Cap with simple LRU/count limit; auto-release
  scenes on preview release.
- **P2-2 Int(Double) traps from JS inputs.** Canvas only checked >0
  (:1061) — a huge/NaN canvas from a stale request → renderSize memory
  blowup or trap at `Int(canvasSize.width)` (:5929). Same shape:
  `Int(fixed)` bitrate (:5330), `Int(estimatedSamples)` (:6505,
  corrupt duration), target-size math (:5401). Clamp canvas to sane
  max (e.g. ≤2160×3840), validate finite before Int().
- **P2-3 Audio analysis is per-sample Swift.** EQ/mix-master filterbank
  loops (:3808-3820, :4662-4683): frames × channels × ~10 biquads in
  interpreted-by-ARC Swift with array subscripting; loudness similar.
  Whole-song at 48k stereo ≈ 10^8 ops — seconds of CPU, thermal.
  vDSP biquad (`vDSP_biquad`) or downsample analysis to 16k mono
  (bands ≤12k need care) cuts this ~10×. Sync correlation
  (:6520) is O(offsets×needle) scalar — vDSP_conv/dotprod candidate.
  decodeMonoPCM holds whole range as [Float] (:6460) — 8k mono is
  small, but a 10-min song search window is ~19MB×2 copies; stream
  into envelope instead.
- **P2-4 Subscript/force-unwrap tail.** `text.firstIndex(of:"(")!`
  (:1837, guarded by close-paren check only — a string with ")" but
  no "(" traps), `masterAudio!` (:5211-ish, safe by short-circuit but
  fragile), `faces[0]` (ExtraStylesCompositor:988), `frames[0]`
  (ExtraStylesAudio:207), `centers[0]` (:368) — verify non-empty
  guards at each; convert to `first` + guard.
- **P2-5 Capture delegate hop backlog.** captureOutput hops every
  buffer onto control queue (:8643); if writer append stalls,
  sample buffers queue unboundedly in memory (alwaysDiscardsLateVideoFrames
  only protects delivery, not the hop). Add drop-if-backlogged counter
  for video when queue depth > N. Audio append result ignored (:8627)
  — silent audio loss on writer failure; at least count/log.
- **P2-6 Progress task + observers.** Export progress polls every
  100ms (:5138) — fine; preview periodic observer 4Hz to JS (:6952)
  fine. KVO on item.status/rate without queue confinement — see P1-2.

## P3 — polish

- CIContext recreated on every renderContextChanged (:270,
  ExtraStylesCompositor:2754) — context creation is ms-scale; cache
  per size/format.
- ExtraStyleProfiler lock taken per frame (:2886) — sample 1-in-30.
- `flattenRenderedFile` + repair ladder re-measure files repeatedly
  (trackDurationSeconds ×6 per export) — cache asset loads.
- Dead weight if Extra FX removal proceeds: ~14k lines Extra Styles
  incl. MetalSpike/Demos — deleting shrinks binary + audit surface.
- `resolveURL` (:1035) accepts any URL string from JS — fine for
  local app, note only.

## Perf summary (where lag lives)
1. Preview: full-res BGRA conversion + CI grade chain per frame (P1-4).
2. Export: multi-encode ladder (P1-3) — biggest wall-clock cost.
3. Editor rebuilds: buildComposition re-runs loudness/EQ analysis on
   cache miss; analysis loops scalar (P2-3).
4. Capture: healthy — queue discipline + guarded writer are good;
   only backlog risk P2-5.
