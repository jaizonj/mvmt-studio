# Sync robustness audit — 2026-12-24

Scope: correlation/sync code + tests. No behaviour change to working sync;
only clear bugs fixed, each with test proof (`npm run test:sync`, 8 tests;
`test:edl` 50/50; `tsc --noEmit` clean).

## Verified sound

- **Manual calibration is structurally separate.** `syncAdjustFrames` is
  only ever written by the rail nudge/reset in `record.tsx` (±90f clamp).
  Auto paths write only `syncOffsetSeconds/syncSource/syncConfidence`, and
  the shared mapping `takeSyncOffsetSeconds` (edl.ts) adds manual frames
  on top of the measured offset exactly once. Shuffle bridge, editor
  re-anchor, calibration preview and export all read that one function.
- **Precedence:** `nativeCapture` (module owned both clocks) is never
  overwritten by file correlation — guarded before the native call in
  `refineTakeSyncFromFile` and again in the apply policy (below).
- **Confidence gating (native, `measureTakeSync`):** RMS floor 0.005
  (`noSongInMic`), audio ≥0.5s, refined rho ≥0.45 AND coarse peak-ratio
  ≥1.8 (second peak ≥50ms away), out-of-window rejection. Non-`measured`
  statuses carry a null position, and JS applies only `measured` — so a
  gated result cannot silently replace the player-sample estimate.
- **Speaker-recording path:** correlation is the design centre (song bleed
  in mic audio, ±2s window around estimate + audioOffset added back,
  stored on the acoustic timeline with no audioOffset subtraction).
  Earbuds/silence → `noSongInMic` → estimate kept. Native-capture takes
  skip correlation entirely. Landing samples outside ±2s sanity are left
  honestly unmeasured, and refinement still runs with region-start
  expectation.
- **Persistence:** whole-project JSON round-trip preserves all sync fields
  (existing edl test); legacy upgrade pass is sequential, once per project
  per mount, idempotent via `syncSource`.

## Fixed (clear bugs, test-proven)

1. **Lost-update race could clobber manual calibration.**
   `updateTake`/`addTake`/`removeTake` computed the new takes array from
   `activeProjectRef`, which syncs in an effect and lags one commit. A
   `syncAdjustFrames` nudge and an async auto measurement landing in the
   same commit window each merged onto a stale snapshot — the second
   write reverted the first. Now take writes go through
   `patchActiveProjectFn`, computing from the latest project inside the
   state updater. Merge itself is the pure, tested `patchTakeInList`.
2. **Apply policy extracted + hardened** (`src/lib/takeSync.ts`,
   `measuredSyncPatch`, used by both recorded refinement and imported
   sync): rejects non-finite positions (previously a NaN would store,
   poison the mapping, persist as null) and clears a stale
   `syncConfidence` when a measurement carries none (previously the old
   value stayed attached to the new measurement).

## Risks (report only — not changed)

- **Calibrate-before-measure double-correction (semantic, not overwrite):**
  if Jaizon nudges a take before its async correlation lands (expo-path
  landing, legacy pass, deferred import), the nudge was tuned against the
  old offset; when `syncOffsetSeconds` then changes, the same
  `syncAdjustFrames` shifts the result by the measurement delta. The
  field survives — its meaning drifts. Mitigation options (not taken):
  hold nudge UI until refinement settles, or rebase adjust on landing.
- **JS trusts native status alone:** no JS re-check of rho/peakRatio
  (peakRatio isn't even stored). A native regression returning `measured`
  below the floors would apply unchecked. Confidence is stored for
  display/diagnostics only, never consumed.
- **Repetitive songs fail safe, not wrong:** peak-ratio ≥1.8 with only
  50ms exclusion means a beat-period competitor inside the ±2s window
  (quantized/looped material — the common case) likely forces
  `lowConfidence` and keeps the estimate. Safe, but correlation may
  rarely upgrade expo-path takes on loop-heavy songs. Full-song import
  search is stricter still (competitor anywhere in the song).
- **Voice-over-speaker dilution:** RMS gate is over the whole take, so
  loud singing passes energy while diluting rho → `lowConfidence`,
  estimate kept. Correct fallback; no partial-credit path.
- **Imported pre-roll cannot sync:** native full-song search only accepts
  alignments with take-audio start inside `[0, songDuration]`. A video
  that starts before the song (silence/count-in, then song at 0) has a
  legitimately negative position and is rejected `outOfWindow`; likewise
  ≥80% coarse-needle overlap rejects takes extending well past song end.
  Fallback is region-start alignment + manual nudge (clamped ±90f = ±3s,
  so large pre-roll is uncorrectable by hand).
- **Import cost bounds are loose:** 1-hour import cap, but native decodes
  the whole take audio (8kHz float ≈115MB/hr) plus the whole song, and
  coarse correlation is O(songSteps × needleSteps≤6000) with no cap on
  song duration; refine is ~1921 lags × 80k samples. Long song + long
  import = seconds-to-minutes and memory pressure on device.
- **Track replacement doesn't invalidate take sync:** `setTrack` clears
  lyrics/region but takes keep `syncOffsetSeconds/syncSource` measured
  against the old song, and `syncSource` set means the legacy pass never
  re-measures them against the new one. Same for a re-imported identical
  song at a different trim.
- **No retry within a mount:** legacy/deferred pass runs once per project
  per record-screen mount; a `lowConfidence` import stays unmeasured
  until remount, with no manual "re-sync" affordance.
- **Unvalidated persisted values:** hydration does no field sanitisation;
  a corrupt/huge `syncAdjustFrames` or `syncOffsetSeconds` flows straight
  into the mapping (NaN → NaN source frames). Only reachable via storage
  corruption or a future writer bug.
- **`audioOffsetMs` asymmetry is load-bearing:** expectation adds it,
  stored result doesn't. Correct as documented, but any future caller of
  `measureTakeSync` that gets this wrong shifts every refined take by
  the Settings correction (up to ±500ms).
