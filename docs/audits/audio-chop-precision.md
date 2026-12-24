# Audio Chop Precision Audit — 0.1s Region Selection

Date: 2026-12-24. Read-only audit; no code edited. Line numbers as observed in the
working tree during the overhaul swarm (files are being modified concurrently —
re-grep symbols before implementing).

User ask: haptic feedback, and audio chop selectable/editable to 0.1s
(currently effectively 1s granularity in the song-part picker).

## Headline

**The data model is already sub-second. The 1s feel is entirely UI.**
`AudioRegion` stores float seconds end-to-end (types → store → persistence →
record → EDL frames), so 0.1s precision needs **no schema change and no
migration**. Four UI choices create the 1s granularity: ±1s steppers,
whole-second readout formatting, whole-second magnetic snap, and a
full-song-width waveform where one point of drag is ~0.5s on a typical song.

## Where 1s granularity is enforced today

### 1. Steppers are ±1s — `src/components/AudioRegionPicker.tsx`
- `nudgeStart(±1)` / `nudgeEnd(±1)` on the four step buttons (~lines 330–365);
  a11y labels literally say "one second earlier/later".
- `MIN_REGION_SECONDS = 1` (line 21) — minimum region length, enforced in
  nudges, drag clamps, and snap targets. (Keep or lower deliberately; see design.)
- Doc comment (lines 36–39) describes "±1s steppers … give fine adjustment" —
  they are currently the *only* fine adjustment, and they are coarse.

### 2. Readout hides fractions — `src/theme.ts:86` `formatTime`
```ts
const safe = Math.max(0, Math.floor(totalSeconds)); // m:ss, tenths discarded
```
Start/end/length readouts in the picker all use it, so even when a drag lands
at 42.37s the user sees "0:42" and cannot verify or reproduce a chop.
`formatTime` is shared app-wide — do not change its contract; add a sibling.

### 3. Magnetic snap pulls to whole seconds — `AudioRegionPicker.tsx` `snapTo`
- Drag snap targets are `[0, Math.round(raw), otherHandleStop]` for start/end/move
  (~lines 245–270): within a ~4pt radius (clamped 0.05–0.15s) the value lands
  exactly on the nearest whole second. Fractional placement is possible outside
  the radius, but the snap actively fights 0.1s placement near every second mark.
- Snap feedback is a visual handle pulse only. Comment (lines 141–143):
  "expo-haptics is not a dependency … Vibration is deliberately unused"
  (see also `src/lib/announce.ts` — iOS `Vibration` ignores duration and could
  bleed into a take; that reasoning applies to *recording*, not the picker sheet).

### 4. Waveform geometry makes drags coarse
- Full song across ~350pt: a 3:00 track = **0.51s per point** of drag;
  a 4:00 track = 0.69s/pt. Sub-0.1s placement by finger is physically
  impossible at this zoom, snap or no snap.
- `BAR_COUNT = 48` bars; peaks loaded at `PEAK_BUCKETS = 120`
  (`src/lib/waveform.ts:16`) — one peak bucket per 1.5s on a 3:00 song, so the
  waveform itself cannot show where a transient is at 0.1s scale.
- Handle grab zone `max(20pt in seconds, 0.6s)` — on long songs the start/end
  grab zones overlap for short regions; hit-testing prefers start.
- Drag itself is continuous float (`dxSeconds = translationX / barWidth * duration`)
  and writes through `storeRegion` on every update — no rounding in the path.
  Note: every drag move writes the store (persistence debounce absorbs it);
  quantizing to 0.1 (below) also cuts redundant writes.

### 5. Preview stop is coarse (minor)
Preview auto-stop polls every 150ms and stops at `endSeconds - 0.05`
(~lines 118–128) — up to ~0.2s of overshoot/undershoot when auditioning a chop.
At 0.1s precision the audition should stop within ~30ms to be trustworthy.

## What already supports 0.1s (no change needed)

| Layer | Evidence |
|---|---|
| Type | `src/types.ts:313` `AudioRegion { startSeconds: number; durationSeconds: number \| null }` — float seconds |
| Store | `StudioContext.tsx:653` `setTrackRegion` clamps `start ≥ 0`, `duration ≥ 1` (min-length only), no rounding |
| Persistence | `persistence.ts:381` validates `isNum`, stores raw float; old values (whole or fractional) load unchanged |
| Resolve | `analysis.ts:87` `effectiveRegion` clamps floats, no rounding |
| Record | `record.tsx` reads `trackRegion.startSeconds` / `effectiveRegion` as floats for seek + length |
| EDL | `shuffleEdl.ts:144` `regionStartFrame = secondsToFrames(start, fps)`, `edl.ts:501` `Math.round(s * fps)` — at 30fps, 0.1s = exactly 3 frames, no quantization loss |
| Lyrics | pinned to song frames; region start shift by 0.1s = 3-frame timeline shift, handled by existing `songFrameToTimelineFrame` |

Storage compatibility: **fully backward/forward compatible.** Existing projects
with e.g. `startSeconds: 42` or `42.37` both load; new 0.1-quantized values are
just floats. No version bump, no migration, no fixture risk.

## Proposed 0.1s design

### Quantize at the picker boundary
- `const CHOP_STEP = 0.1; quantize = v => Math.round(v * 10) / 10` applied in
  `storeRegion` (single choke point for drag, tap-centre, nudges). Everything
  downstream already handles floats; the store stays unquantized so no other
  writer (import, restore) is surprised.
- Float hygiene: `Math.round(v*10)/10` yields 42.300000000000004-style values in
  JSON — harmless, but round to 3 decimals on store for clean persistence diffs.
- Keep `MIN_REGION_SECONDS = 1` initially (a sub-1s performable part is a
  product decision, not precision); revisit only if user asks.

### Readout
- New `formatTimeTenths` in `theme.ts` (`m:ss.t`, tabular nums already set):
  picker start/end/length readouts only. Length readout shows tenths too —
  that's the number that tells you the chop is e.g. 15.0 vs 14.9.
- While dragging a handle, show a floating bubble above the handle with the
  live `m:ss.t` (value-bubble pattern already in the motion plan) so the
  finger doesn't cover the readout row.

### Steppers / nudge
- Primary steppers become **±0.1s**; long-press repeats (accelerating:
  0.1 ×10, then 0.5 steps) via `onPressIn` interval + `onPressOut` clear.
- Keep ±1s reachable: either a small "1s" secondary pair or long-press
  acceleration covers it — prefer acceleration, fewer buttons (simplicity rule).
- Update a11y labels ("0.1 seconds earlier") and add
  `accessibilityActions` increment/decrement at 0.1 for VoiceOver.

### Snap
- Retarget magnetic snap from whole seconds to **0.1 grid is implicit**
  (quantize), so snap targets become musical: song edges, other-handle stop,
  and — when beat grid exists — nearest beat/bar within radius. Whole-second
  snap removed; it was the enemy of this feature.
- Optional transient snap: with higher-res peaks (below), snap handle to
  nearest strong onset within ~0.15s — this is what makes chops *feel* right.
  Phase 2; needs onset data, not just peaks.

### Zoom waveform (the real enabler)
Two-tier picker, still one sheet:
1. **Overview strip** (current 48-bar full-song view) — coarse placement,
   window handles, tap-to-centre. Unchanged behavior.
2. **Zoom strip** below it: shows a ~12s window centred on the *active*
   handle (last touched / tapped readout), at ~29pt per second — 0.1s ≈ 3pt,
   drag-able, with ruler ticks each 1s and minor ticks each 0.1s, handle
   fixed at centre, waveform scrolls under it (scrub-wheel feel). Pinch or
   a 5s/12s/30s segmented zoom if cheap; fixed 12s is acceptable v1.
- Peaks: raise `PEAK_BUCKETS` request for the picker path (native
  `waveformPeaks(uri, count)` already takes a count — request e.g. 1800
  buckets = 0.1s/bucket on 3:00) and slice the zoom window from the same
  array; keep the 120-bucket cache for other consumers or version the cache
  key by count. Verify native cost on device; decode is one-time per track.
- Zoom strip bars: render ~120 bars for the window, memoized like `WaveBar`;
  only the window slice re-renders during scrub.

### Haptics
- Add `expo-haptics` via `npx expo install expo-haptics` (SDK-matched;
  native module ⇒ needs the dev/CI build, already the delivery route).
- Picker: `selectionAsync()` tick each time the quantized 0.1 value changes
  during drag/scrub/stepper repeat (throttle to value-change only — quantize
  gives this for free), `impactAsync(Light)` when a snap target engages
  (replacing/augmenting the visual pulse), `notificationAsync(Success)` on
  preview reaching region end is *not* recommended (audio audition).
- App-wide haptic map (user asked generally): record start/stop, countdown
  beats, shuffle land, cut select, slider detents, export done. Central
  `src/lib/haptics.ts` wrapper with a Settings toggle + respect for silent
  failures; **never fire during recording** (mic bleed / camera shake —
  the original `announce.ts` concern), picker/editor only.
- Keep the visual snap pulse; haptics augment, not replace (accessibility).

### Preview audition
- Tighten stop poll to ~30ms or schedule stop from remaining duration;
  add "loop preview" toggle so a 0.1 adjustment can be heard against the
  loop point repeatedly — this is how chops are actually judged.
- Audition-from-handle: tapping start readout previews from start−1s
  (hear the entrance), tapping end previews end−2s→end+0.5s (hear the exit).

## Implementation order (suggested)

1. Quantize 0.1 + `formatTimeTenths` readouts + ±0.1 steppers w/ long-press
   repeat + remove whole-second snap. (Small, immediate win; no native change.)
2. `expo-haptics` + `haptics.ts` + picker ticks/snap impact + app-wide map.
3. Zoom strip + high-res peaks + handle bubble + loop audition.
4. Onset/beat snap (depends on beat-grid work; swappable input).

## Risks / verification

- Drag write frequency: quantize reduces distinct values; still writes store
  per 0.1 crossing — persistence debounce already handles it; verify no
  re-render storm in the sheet (WaveBar memo exists).
- 0.1s region shifts move lyrics/EDL by 3 frames — verify shuffle + lyric
  sync after a 0.1 nudge on an existing project (should be exact).
- High-res peaks decode time/memory on long tracks — measure on device;
  cap buckets (e.g. 3600) regardless of duration.
- Haptics during preview playback in picker is fine; confirm none fire while
  recording takes (guard in wrapper by recording state if needed).
- Tests: unit-test `quantize`/`formatTimeTenths` clamping at edges
  (0, duration, min-region) — pure functions, cheap. Device check: drag
  zoom strip, feel 0.1 ticks, loop-audition a chop against a downbeat.
