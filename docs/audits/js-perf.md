# JS rerender / perf audit — editor, record, components

Date: 2026-12-24. Scope: low-risk memoization + callback stabilization
only, no behavior change. No React Compiler is enabled
(`app.json` experiments = typedRoutes only; `babel.config.js` has no
compiler plugin), and at audit start **zero** components in
`src/components/` used `React.memo`.

> Concurrency note: other agents were actively editing these same
> files during this audit (dark-editor redesign, motion, transitions,
> backgrounds). In particular a `TickStore` (`src/lib/tickStore.ts`)
> landed mid-audit that moves editor playback position and record
> elapsed out of screen-root state into external stores subscribed by
> small leaf components. That work is theirs, not this audit's, and it
> removes the largest root-rerender sources described below. The
> memoization here is complementary: it bounds what re-renders when
> the screens *do* render (scrub/trim gestures, selection, panel
> state, store updates), and several items (gesture objects, option
> arrays, `JSON.stringify`) were per-render costs regardless of where
> position state lives. Line numbers below are from audit start and
> will have drifted.

## Hotspots found (ranked)

### 1. Editor: playback position at screen root, 4 Hz + scrub rate
Native preview emits progress from an `AVPlayer` periodic observer at
`CMTime(value: 1, timescale: 4)` (`MvmtCompositorModule.swift`) — 4
events/sec while playing. At audit start each event called
`setPositionSeconds` in `EditorWorkspace` (~1,800-line component), so
the whole tree re-rendered 4×/sec: preview host, transport, timeline,
selected-cut panel, bottom panel (Look/Lyrics when open). Ruler scrub
moves did the same at touch-move rate. Per render it also ran
`JSON.stringify(previewRequest)` for the preview key — serializing
every clip/look field of the composition request 4×/sec and per scrub
move, though the request object identity only changes when the edit
changes.

### 2. TimelineStrip: every segment + ruler rebuilt per tick
`TimelineStrip` had no memo anywhere. Per playback tick / scrub move
it rebuilt: ruler ticks (~1.2 elements per second of cut), and for
every cut a `Pressable`, filmstrip `Image` tiles (~1 per 76pt;
a 30s cut at 60px/s ≈ 24 tiles), label chip, badges, inline style
objects and `onPress` closures, plus a `getCachedThumbnail` lookup
per tile. Worked example — 30s cut, 15 cuts averaging 2s: ≈15
segments × (2 tiles + chip + pressable) + ≈37 ruler elements ≈ 100+
element creations per tick, ≈400/sec at 4 Hz, and proportionally more
during scrub/trim drags — to move a 2pt playhead and flip one
segment's underline.

### 3. LyricsPanel: 4 Hz through line rows and 50/50 catalogs
The panel receives `positionSeconds`, so while the Lyrics tab is open
it re-rendered at 4 Hz, and:
- every `LyricLineRow` got the raw `playheadSongFrame` (changes every
  tick) plus six inline closures — all rows (each with a `TextInput`)
  re-rendered though only the current-line dot can change;
- the 50-font and 50-animation catalogs were re-filtered,
  favorites-sorted and category-grouped per render, and chip lists
  got fresh arrays + inline `labelStyle` objects + per-chip closures,
  so no chip could bail out even if memoized.

### 4. Record: 10 Hz elapsed at screen root; gesture rebuilt per render
While recording, a 100ms interval called `setElapsed` at the
`CameraScreen` root (the same interval is the take-stop deadline
authority, so its cadence is load-bearing). Each tick re-rendered the
camera overlay tree. `Gesture.Pinch()` was also constructed fresh on
every render — including renders caused by the pinch's own `setZoom`
updates mid-gesture, handing `GestureDetector` a new gesture object
while tracking. Same pattern in `AudioRegionPicker`'s pan (not
changed here: it sits after conditional early returns and closes
over snap/note helpers; memoizing it needs a latest-ref restructure —
recommended follow-up). The rail calibration preview request was
rebuilt by `calibrationPreviewFor()` on every render while the
preview card was open. Metronome `beatFlash` added 2 Hz root renders.

### 5. Inline option arrays/objects in lists
Editor dropdown/segmented options (`SPEED_OPTIONS.map(...)`,
transition kinds/durations, rhythm modes, shuffle-frequency, tab
list), LyricsPanel tab/background/position options, record
timer/count-in/nudge arrays and scrim gradient colors were all
allocated per render — small individually, but they defeat any
memoization of the pickers that receive them.

### Already good (verified, not changed)
- `StudioContext` value and all setters are `useMemo`/`useCallback`;
  context identity does not churn on local screen ticks.
- Editor `stripClips`, `previewRequest`, `lyricsPayload`,
  `resolvedLook` were already memoized; record handlers mostly
  `useCallback`.
- Look/Lyrics sliders commit on release (draft pattern), so drags
  don't rebuild the native preview per tick.
- `NativePreview` rebuilds the composition only on `requestKey`.

## Fixes applied (memoization / callback stabilization only)

**TimelineStrip** — extracted `ClipSegment` as `memo` on primitive
props (id/label/length/speed/transition/source/index/selected/active)
with filmstrip sample times derived inside via a shared pure helper
(`sampleTimesForClip`, also used by the strip's thumbnail loader, so
times cannot diverge). `thumbTick` is the deliberate invalidation
when thumbnail generation lands. Ruler ticks `useMemo` on total
length; `TrimHandle`/`RulerBand` memoized; scroll/layout handlers
`useCallback`; total length memoized. Result: a playback tick
re-renders the strip shell + playhead; segments bail except the two
whose `active` flag flips at a cut boundary; a trim drag re-renders
only the cuts whose lengths change.

**Editor** — `previewKey` stringify memoized on
`[previewRequest, previewNonce]`; option lists hoisted to module
constants (speed/transition/duration/tabs/shuffle-frequency) and
rhythm-mode options memoized; `commitEdl`, `handleSelectClip`,
`handleSetSpeed`, `handleSetTransition`, `handleApplyMode`,
`handleTrimDrag`, `handleScrub`, `togglePlay`, `toggleSection` and
selected-cut/lyrics picker callbacks stabilized with `useCallback`
(deps are edit-state identities that are stable across playback
ticks). This is what lets memoized `ClipSegment`s, `DropdownPicker`,
`SegmentedControl` and `LyricsPanel` actually bail.

**LyricsPanel** — panel memoized; `LyricLineRow` memoized on an
`isCurrent` boolean instead of the raw playhead frame, handlers take
the line so parent callbacks are stable; catalog derived lists
(matches, favorites-sorted, category groups, favorites) `useMemo`;
`FontChips`/`AnimationChips`/`StylePickChip`/`CategoryChips`
memoized with primitive style props and id-based callbacks; stable
empty arrays for lines/favorite-ids; hoisted segmented options +
stable style callbacks. Result: at 4 Hz only the panel shell and the
two rows crossing the playhead re-render; chips and catalogs bail.

**Record** — pinch gesture `useMemo` (latest zoom via ref, so
behavior identical, one stable gesture object); rail calibration +
fallback preview requests memoized (hooks placed above the
permissions early-return); top-bar and TrackSheet callbacks
stabilized; `TopGlyphButton` memoized; scrim colors and
timer/count-in/nudge arrays hoisted.

**Components** — `memo` on `IconButton`, `RecordButton` (note: its
`progress` prop changes at 10 Hz while recording by design, so memo
only helps when not recording), `NativePreview` (props are memoized
request + key string + stable callbacks), `WatermarkOverlay`,
`LyricsOverlay` (position legitimately drives it at 4 Hz; memo helps
non-position parent renders), `LookPanel` + `LookSlider` (param-key
callback instead of per-key closures), `TrackSheet`,
inner `Segment` of `SegmentedControl` (value/onChange props instead
of per-segment closures), `AudioRegionPicker`'s
`WaveBar` (only bars whose in-region flag flips re-render during a
drag) + memoized stand-in peaks + stable layout handler. `SegmentedControl`/`DropdownPicker` shells are deliberately NOT
memo-wrapped: a generic memo cast loses JSX type instantiation under
this TS version (`onChange` widened to `string | number` at every
call site — verified with an isolated repro, then reverted). Their
shell re-renders are cheap (a `find`/`findIndex` + row map); the
memoized inner rows are where the cost was.

## Deliberately not done (behavior risk / out of scope)

- **Quantizing or relocating tick state** (elapsed display is
  second-resolution via `formatTime`, so 10 Hz → 1 Hz display updates
  would suffice; editor position drives lyric word animation and
  cannot be quantized). The concurrent `TickStore` work addresses
  this properly by colocation; not duplicated here.
- **`AudioRegionPicker` pan gesture memoization** (see hotspot 4).
- **Memoizing `CollapsibleSection`/`Sheet`** — `children` JSX is
  recreated by parents every render, so memo could never bail;
  would need children-element memoization in callers.
- **Virtualizing lists** (takes rail, lyric lines, preset list) —
  counts are small (takes/lines/21 presets); memoization bounds the
  cost without scroll-behavior risk.
- **Export screen** — same position-tick pattern exists there;
  outside this audit's named scope, same treatment applies.

## Verification

- Baseline `tsc --noEmit` passed before edits. Final tree state is
  mid-refactor by parallel agents (missing `src/lib/haptics`,
  undefined `LiveLyricsOverlay`/`TransportBar`/`RhythmModePicker`,
  `getState` in TimelineStrip, etc.), so a clean full-tree tsc was
  not attainable at handoff; errors attributable to this audit
  (SegmentedControl generic inference) were fixed by reverting the
  generic memo wrapper (isolated repro passes). Re-run
  `npx tsc --noEmit` once the
  parallel work lands.
- `eslint` clean on: SegmentedControl, DropdownPicker, IconButton,
  RecordButton, NativePreview, WatermarkOverlay, TrackSheet,
  LookPanel, LyricsOverlay, AudioRegionPicker, LyricsPanel.
  Editor/record/TimelineStrip lint errors at handoff are in
  parallel agents' in-progress code (undefined components,
  ref-access in the new transition marker), not in the memoization
  changes above.
- No device measurement was taken; the numbers above are
  element-creation counts derived from the render code and the
  known tick rates (4 Hz native observer, 100ms elapsed interval),
  not frame-time measurements. On-device check worth doing:
  play a 30s+ cut in Edit with Lyrics tab open and watch JS frame
  time / dropped frames before vs after, and pinch-zoom smoothness.
