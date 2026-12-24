# Haptics + Audio Chop 0.1s — QA Plan & Results

Date: 2026-12-24. Independent QA (no feature implementation; trivial typo fixes only).
Environment: Linux VM, no iOS device/simulator — haptic FEEL and drag feel unverifiable here; device checks listed at end.

## Checklist

### A. Haptics core
- [ ] `expo-haptics` in package.json, SDK-58-correct version (~58.x)
- [ ] `src/lib/haptics.ts` exports: hapticSelection, hapticTick, hapticSnap, hapticImpact,
      hapticSuccess, hapticWarning, hapticError, hapticRecordStart, hapticRecordStop,
      hapticShuffle, setHapticsEnabled, isHapticsEnabled
- [ ] Tick throttling present (min interval, no buzz-storm)
- [ ] Never throws (all native calls guarded; disabled = zero native calls, code inspection)
- [ ] Settings toggle persisted, default ON, wired at hydration (store/context)

### B. Haptics call sites (grep audit, each listed)
- [ ] Tab switch, segmented control, slider detents/snaps, timeline cut select/snap,
      look/lyric picks, record start/stop, shuffle, transition apply,
      export success/error, destructive warning
- [ ] NO double-fire for same tap (component + screen both firing)
- [ ] NO haptics on mount/render (useEffect-on-mount, render body)
- [ ] No buzz-storm paths (unquantized onValueChange firing per event)

### C. Audio region core
- [ ] `src/lib/audioRegion.ts` exports: REGION_STEP_SECONDS, MIN_REGION_SECONDS,
      quantizeRegionSeconds, formatRegionTime, clampRegion, regionToFrames, nudgeRegionEndpoint
- [ ] setTrackRegion quantizes to 0.1; null duration preserved; old integer projects compatible
- [ ] No Math.floor/round destroying tenths downstream (grep region consumers)
- [ ] Adversarial: quantize FP edges (x.x5, 0.30000000004), clamp duration<1 / NaN / 0,
      region end = non-tenth track duration, nudge at bounds, min-length enforcement

### D. Picker UI
- [ ] Tenths readout; ±0.1 nudge (long-press ±1); drag tick per 0.1 + snap on whole second/edge
- [ ] Value bubble; waveform zoom Full/Region with correct drag mapping
- [ ] Bounds + min-length clamps in drag; accessibility labels

### E. Gates
- [ ] `npx tsc --noEmit`
- [ ] Lint touched files
- [ ] `tests/audio-region.test.cjs` + regression suites (edl/shuffle/lyrics min; package.json scripts)

## Results
_(filled after implementer files settle)_

## Device checks for user (cannot verify here)
_(filled at end)_

### F. Steers (coordinator, 2026-12-24)
- [ ] Design compliance vs docs/audits/audio-chop-precision.md (quantize at picker boundary,
      tenths readout, ±0.1 steppers + long-press, whole-second snap removed/retargeted,
      zoom strip, bubble, preview stop; note deviations)
- [ ] HARD RULE recording gate: haptics.ts `setRecordingActive` suppresses everything
      mid-take except record-stop; record-start fires before capture; no call site can
      buzz during a take (countdown/count-in pre-capture only)
- [ ] Spec = docs/audits/haptics-map.md: P0 sites wired with correct meaning
      (record start/stop thud, shuffle-land thud, export success/error, picker noteSnap tick);
      5-meaning vocabulary respected (selection/tick/snap-or-impact/success/warning/error —
      no ad-hoc intensities / raw expo-haptics at call sites); persisted Settings toggle.
      P0 gaps = defects with file:line.

## Results (2026-12-24 ~09:55 MST; tree polled ~25 min, editor/export/background still
## receiving other-swarm edits at audit time — haptics/audio files settled)

### Verdict by area
- **Haptics core: PASS.** expo-haptics ~58.0.8 (SDK 58). All 12 exports + setRecordingActive
  present. 60ms tick/snap throttles (separate clocks), never throws (fire() guards +
  catch), iOS-only, disabled = early return before any native call (code inspection).
  No raw expo-haptics imports outside src/lib/haptics.ts; no Vibration; no Heavy/Rigid/Soft.
- **Recording gate: PASS.** setRecordingActive(true) record.tsx:1418 before capture;
  hapticRecordStart record.tsx:1334 before capture; stop thud in landRecordedTake
  record.tsx:1145 after capture ends + gate released first; error paths release gate
  before hapticError (1301/1455/1515); unmount clears (624). Torch/flip selections
  mid-take are suppressed by the gate. Countdown/count-in have NO ticks (map P1 gap,
  also the mic-safe choice).
- **Settings toggle: PASS.** Settings > Feedback > Haptic feedback, default ON,
  persisted prefs.haptics (persistence.ts:57,507-510), hydrated into module flag
  (StudioContext.tsx:446-455,501-504,568), ON-proof tap / OFF silent (settings.tsx:202).
- **P0 sites (haptics-map): PASS, all wired with correct meaning.** Record start/stop
  thud, shuffle-land hapticShuffle + announce (editor.tsx:885), export success/error +
  announce (export.tsx:701/714), picker snap tick (AudioRegionPicker noteDragValue).
  Vocabulary respected; only drift: export render-start uses hapticImpact('light')
  (export.tsx:633) where map said tap/selection — same Light intensity, meaning blur only.
- **Audio region core: PASS.** All exports present; setTrackRegion quantizes 0.1,
  null duration preserved, old integer projects load raw and snap on next write
  (StudioContext.tsx:715-737). No Math.floor destroying tenths downstream (grep;
  songLibrary key rounding is identity, pre-existing). Adversarial probe: quantize FP
  edges, clamp NaN/0/<1 duration, non-tenth true end (187.37 preserved), nudge at
  bounds — all correct; invariant sweep 0 failures.
- **Picker UI: PASS.** Tenths readout + length, ±0.1 steppers / long-press ±1
  (long-press suppresses the trailing tap), drag tick per 0.1 crossing + snap on
  whole-second/edge/min-stop, value bubble, Full/Region zoom with drag mapping via
  captured visible range, bounds/min-length clamps, a11y labels + adjustable actions,
  preview stop poll tightened to 30ms. Design deviations vs audio-chop-precision.md:
  zoom is Full|Region reframe (not 12s scrub strip), no loop-audition/audition-from-
  handle, no high-res peaks, drag ticks per 0.1 (task spec) vs map's >=0.5s detents —
  60ms throttle caps buzz rate. Whole-second magnetic pull removed as designed.
- **Gates:** `npx tsc --noEmit` clean. eslint on core touched files: 0 errors,
  1 warning (TimelineStrip.tsx:420 exhaustive-deps, unrelated to haptics).
  test:audioregion 14/14, test:edl 64/64, test:shuffle 11/11.
  test:lyrics 64/65 — FAIL "parity: geometry constants, JS overlay drifted on chat
  translate 0.06" (tests/lyrics.test.cjs:1182): JS/Swift lyric geometry, unrelated
  to haptics/audio; other-swarm tree state, flagged not fixed.

### Defects
- **P1 double-fire (component + screen both wired), 6 sites:** cut select
  TimelineStrip.tsx:578 + editor.tsx:990; transition select TimelineStrip.tsx:367 +
  editor.tsx:1162; trim commit TimelineStrip.tsx:179 + editor.tsx:1333; project open
  ProjectCard.tsx:84 + projects.tsx:36; project long-press ProjectCard.tsx:91 +
  projects.tsx:74 (double thud); card rename/delete actions ProjectCard.tsx:136/151 +
  projects.tsx:49/56. Fix: keep one side (component change-only guards are the better
  keep; editor handlers also fire on re-tap of already-selected).
- **P2** nudgeRegionEndpoint moves the OTHER endpoint when input region is below
  MIN_REGION_SECONDS: {14.5,15} nudge start +1 -> {14.5,15.5} (clamp-first repair),
  violating its "other endpoint NEVER moves" contract. Only reachable with a stale/
  legacy sub-1s stored region.
- **P3** Record-start thud fires at capture begin, not on press/countdown start
  (map P0 wording); stop thud waits for take landing, may feel laggy after stop press.
- **P3** Picker tap-centre fires hapticSelection even if region didn't move;
  move-drag length can shift 0.1 via duration requantize.
- Note: BackgroundPanel/AspectPanel/mix-master/settings-chip haptics were absent at
  first grep and landed during QA (ledger "Haptics gap closed" entry); counts
  spot-verified, not full-audited here.

## Device checks for Jaizon (no iOS device/simulator here — feel unverifiable)
1. Record start vs stop thuds feel distinct and land before/after capture, not during;
   stop thud delay after pressing stop.
2. Zero buzz during a take (tap torch/flip/zoom mid-take — should be silent), and no
   audible bleed in the take from the start thud.
3. Shuffle thud subtlety (single Medium, not a buzz sequence).
4. Picker: 0.1 tick cadence in Region zoom; whole-second snap feel; Full-view fast
   drag doesn't buzz-storm; bubble tracks finger.
5. Export success/error feel; Settings toggle OFF = total silence, ON = one proof tap.
6. Double-fire sites above will feel like a stronger/double tap until fixed.
