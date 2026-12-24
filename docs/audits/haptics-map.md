# Haptics Map — MVMT Studio (read-only audit, 2026-12-24)

Scope: existing haptics usage + every interaction that should have haptics,
with intensity types and a settings toggle design. **No code was edited.**
Line numbers are as-observed; the tree was being modified by parallel swarm
agents during this audit, so re-grep symbols before implementing.

## 1. Current state: zero haptics, deliberately

- `expo-haptics` is **not in `package.json`** (Expo ~58.0.23; deps checked).
  No `Haptics.*` call exists anywhere in `src/`. RN `Vibration` is also
  unused — deliberately, because on iOS it ignores duration and produces a
  long buzz that would shake the camera / bleed into a take.
- Two places explicitly substitute visual feedback for the missing haptic:
  - `src/lib/announce.ts:9-12` — VoiceOver announcements for silent
    completions (export done/failed/saved, reshuffle landed); comment states
    it is "deliberately NOT a haptics substitute."
  - `src/components/AudioRegionPicker.tsx:139-150,191-215` — Motion-3 snap
    pulse: the dragged waveform handle swells when a magnetic snap target
    engages (`noteSnap`, once per target via `snappedRef`). This is the
    single best haptics call site in the app — the trigger logic already
    exists and is already de-duplicated.
- `docs/audits/creative-wins.md:50-59` already scoped this: "one-line dep
  (`npx expo install expo-haptics`) plus three call sites (record start/stop,
  reshuffle, …)". This map extends that to the full surface.
- Existing feedback vocabulary to pair with: press scale/opacity springs
  (`src/components/ui/motion.tsx` `usePressFeedback`, used by PrimaryButton,
  ProjectCard, SectionHeader, SegmentedControl, IconButton, Sheet),
  `announce()` for completions, Reduce Motion live state
  (`src/app/(tabs)/_layout.tsx`, `src/app/project/record.tsx`).

**Install note:** `npx expo install expo-haptics` (SDK 58-matched version).
It is a native module — verify feel in the sideloaded IPA build, which is
the verdict build anyway. All calls must be
fire-and-forget with `.catch(() => {})` — haptics must never block or throw
into an action, same discipline as `announce()`.

## 2. Haptic vocabulary (expo-haptics API → meaning)

Keep the palette small — five meanings, consistently applied. If everything
buzzes, nothing means anything.

| Helper | expo-haptics call | Meaning |
|---|---|---|
| `tap()` | `selectionAsync()` | A discrete choice changed: tab, chip, segment, picker row, toggle, cut selected |
| `tick()` | `impactAsync(ImpactFeedbackStyle.Light)` | A detent passed during a drag: snap target, slider step, boundary crossed, stepper |
| `thud()` | `impactAsync(ImpactFeedbackStyle.Medium)` | A commit / physical action: record start & stop, shuffle landed, apply-to-all, take deleted |
| `success()` | `notificationAsync(NotificationFeedbackType.Success)` | Async job finished well: export done, saved to Photos, lyrics detected, mask ready |
| `error()` | `notificationAsync(NotificationFeedbackType.Error)` | Async job failed / destructive confirm needed: export failed, file rejected, save failed |
| `warn()` | `notificationAsync(NotificationFeedbackType.Warning)` | Blocked action: export with no cut, record with no track, limit hit |

Reserved, use sparingly or not at all:
- `ImpactFeedbackStyle.Heavy` — only candidate: record start if Medium feels
  weak on device. Do not scatter.
- `Rigid` / `Soft` — skip; they blur the vocabulary.
- No haptics on: scrolling, playback progress, passive state changes,
  anything that fires repeatedly without a user gesture, and **nothing
  during an active recording take** (mic bleed + camera shake — the original
  reason Vibration was banned). Record start fires *before* capture begins /
  on the press; record stop fires *after* capture ends.

Proposed home: `src/lib/haptics.ts` — tiny wrapper exporting the six helpers
above, each checking the settings toggle (§5) and swallowing errors. Call
sites import intent (`tap()`), never the raw API, so intensity tuning is a
one-file change after device testing.

## 3. Interaction map by surface

Priority: **P0** = the three creative-wins call sites + snaps (highest feel
per line); **P1** = selection/commit coverage; **P2** = polish.

### 3.1 Tabs & navigation — `src/app/(tabs)/_layout.tsx`
| Interaction | Haptic | Pri |
|---|---|---|
| Tab switch (Studio/Projects/Settings) | `tap()` on focus change only (not re-tap of active tab) | P1 |
| Project card open (`ui/ProjectCard.tsx`) | `tap()` | P2 |
| Project long-press menu open (`projects.tsx:60` Alert) | `thud()` on long-press recognition | P2 |
| Rename / Delete row actions | `tap()`; delete confirm → `thud()` | P2 |
| Back / close sheet (`Sheet.tsx` backdrop + Done) | none (dismissal is its own feedback) | — |

Note: Expo Router `Tabs` has no per-tab onPress in the current layout —
hook `screenListeners`/`tabPress` or the `TabIcon` focused transition.
Guard against firing on initial mount.

### 3.2 Record — `src/app/project/record.tsx`, `RecordButton.tsx`
| Interaction | Haptic | Pri |
|---|---|---|
| Record press → countdown/count-in begins | `thud()` on press | **P0** |
| Each countdown number (`CountdownPop`, ~:279) | `tick()` per number; final beat `thud()` as capture starts | P1 |
| Count-in beats | `tick()` per beat (pre-capture only) | P1 |
| Record stop → take saved | `thud()` after capture ends | **P0** |
| Camera flip / torch toggle | `tap()` | P1 |
| Zoom preset pick; zoom pill open/close | `tap()` on preset; none on open/close | P2 |
| Timer / count-in pill value change | `tap()` | P2 |
| Takes rail open; take thumbnail select; take play/pause | `tap()` | P2 |
| Take rename / delete | `tap()` / delete confirm `thud()` | P2 |
| Track picked & added (`handlePickTrack` success) | `success()` | P2 |
| File rejected (`record.tsx:1013` Alert) / add-video errors (:982,:1040) | `error()` with the Alert | P1 |
| Record pressed with no track / no region (blocked) | `warn()` | P1 |
| **During recording** | **none, ever** | — |

### 3.3 Song-part picker — `src/components/AudioRegionPicker.tsx`
| Interaction | Haptic | Pri |
|---|---|---|
| Magnetic snap engages (`noteSnap` :210, already once-per-target) | `tick()` — pair with existing handle pulse | **P0** |
| Handle drag start (grab) | `tick()` | P2 |
| Handle release / region committed (`storeRegion`) | `tap()` | P2 |
| 0.1s stepper / fine-adjust buttons (when added) | `tick()` per 0.1s step; `thud()`… no — `tick()` at whole-second crossing, plain step otherwise silent or `tick()` throttled | P1 |
| Duration preset chips (15s/30s/1min/3min) | `tap()` | P1 |
| Preview play/stop of selected part | `tap()` | P2 |
| "Use this part" confirm | `thud()` | P2 |

Snap targets are currently whole seconds (`Math.round(raw)`, :246-261).
When 0.1s editing lands, snap haptics should fire on the *coarse* targets
(whole seconds, region limits) and stay silent on 0.1s micro-steps during a
drag, or the phone will buzz continuously. Rule: during any drag, haptics
only on detents ≥0.5s apart in value, throttled to ≥60ms apart in time.

### 3.4 Editor / Shuffle / Timeline — `editor.tsx`, `TimelineStrip.tsx`
| Interaction | Haptic | Pri |
|---|---|---|
| Shuffle / Reshuffle press → new cut landed (`handleShuffle` :716, `announce` :738) | `thud()` on land (pair with announce) | **P0** |
| Single-take passthrough (`handleSingleTakePassthrough` :752) | `thud()` | P2 |
| Cut selected on timeline (`handleSelectClip` :832) | `tap()` | P1 |
| Switch take for a cut (`handleSwitchTake` :848) | `tap()` | P1 |
| Trim drag: edge crosses snap/boundary; trim committed (`handleTrimDrag` :1112) | `tick()` on detent; `tap()` on release-commit | P1 |
| Scrub ruler: playhead crosses a cut boundary (`TimelineStrip` scrub PanResponder :198) | `tick()` per boundary crossed (throttled) | P2 |
| Transition marker select (`handleSelectTransition` :948) | `tap()` | P1 |
| Transition duration drag detents (0.25/0.5/1s presets) | `tick()` on preset snap | P2 |
| Edit-mode apply (Fast Cuts etc., `handleApplyMode` :1036) | `thud()` | P1 |
| Speed change commit (`handleSetSpeed` :885) | `tap()` | P2 |
| Undo / Redo (`handleUndo` :695 / `handleRedo` :703) | `tap()`; nothing-to-undo → `warn()` | P2 |
| Play / pause preview | `tap()` | P2 |
| Section expand/collapse (`CollapsibleSection.tsx:40`) | `tap()` | P2 |
| Panel tab switch (Edit/Look/Lyrics/Background…) | `tap()` | P1 |
| Blocked: Export with no cut (`hasCut` false) | `warn()` | P1 |

### 3.5 Transitions — `TransitionInspector.tsx`
| Interaction | Haptic | Pri |
|---|---|---|
| Transition kind pick (`pickKind` :262,:275) incl. None | `tap()` | P1 |
| Duration preset chip (:308) | `tap()` | P2 |
| Inspector sliders (intensity/duration, :484) | detent `tick()`s per §4; `tap()` on release | P2 |
| Apply to all cuts (`onApplyToAll` :398) | `thud()` | P1 |
| Lock/unlock transition; Auto Mode toggle; regenerate | `tap()` / regenerate `thud()` | P2 |
| Direction pick | `tap()` | P2 |

### 3.6 Looks, Lyrics, Background — `LookPanel.tsx`, `LyricsPanel.tsx`, `BackgroundPanel.tsx`
| Interaction | Haptic | Pri |
|---|---|---|
| Look preset pick | `tap()` | P1 |
| Look sliders (commit-on-release pattern, :297) | detent `tick()`s; `tap()` on release | P2 |
| Lyric font / animation pick (50/50 lists) | `tap()` | P2 |
| Lyric sliders (size/width/offset/outline/nudge, live-commit) | detent `tick()`s only — live-commit already re-renders per tick; haptics must not add JS-thread work per move event (see §4) | P2 |
| Detect lyrics start → done / failed | `tap()` start; `success()` / `error()` on completion | P1 |
| Replace-lyrics / delete-line confirm (`LyricsPanel.tsx:586,:662`) | `warn()` with Alert; confirm `thud()` | P2 |
| Lyric line tap-to-seek | `tap()` | P2 |
| Background kind/location/poster pick (`BackgroundPanel.tsx:185`) | `tap()` | P1 |
| Mask preparation done / failed / cancelled (:217,:226) | `success()` / `error()` / none | P1 |
| Background sliders (edge/scale/position, :307) | detent `tick()`s; `tap()` on release | P2 |
| Render-mode chips (Natural/Silhouette/Stencil/Duotone), aspect chips | `tap()` | P2 |
| Watermark toggle, Auto EQ toggle, aspect/framing picks | `tap()` | P2 |

### 3.7 Export — `src/app/project/export.tsx`
| Interaction | Haptic | Pri |
|---|---|---|
| Render start (`handleRender` :602) | `tap()` | P2 |
| **Export finished** (`announce` :625) | `success()` — pair with announce | **P0** |
| **Export failed** (`announce` :637) | `error()` — pair with announce | **P0** |
| Cancel render (`handleCancel` :645) | `tap()` | P2 |
| Save to Photos done (`announce` :656) | `success()` | P1 |
| Share sheet invoked (`handleShare` :662) | `tap()` | P2 |
| Quality / target-size / aspect picks | `tap()` | P2 |

### 3.8 Mix & Master — `mix-master.tsx`
| Interaction | Haptic | Pri |
|---|---|---|
| Enable/disable suite; preset pick | `tap()` | P2 |
| EQ/master sliders (:195) | detent `tick()`s (e.g. whole dB); `tap()` on release | P2 |
| Processed-song export done/failed; "Use in project" | `success()`/`error()`; `thud()` | P2 |
| Alert at :412 | `warn()` or `error()` per meaning | P2 |

### 3.9 Settings & shared controls
| Interaction | Haptic | Pri |
|---|---|---|
| Chip rows (quality/fps/timer/count-in/export quality, `settings.tsx` ChipRow) | `tap()` on change only | P1 |
| Switches (stabilization, mirror, grid, metronome…) | `tap()` — note: RN `Switch` on iOS has no built-in haptic; add in `ToggleRow` onChange wrapper | P1 |
| Audio-offset stepper ±10ms | `tick()` per step; stronger `tick()`… keep `tick()`, `thud()` at 0 crossing | P2 |
| SegmentedControl (`SegmentedControl.tsx:121`) | `tap()` on change — central fix, covers all usages | P1 |
| DropdownPicker open / row pick (`DropdownPicker.tsx:45,:67`) | none on open; `tap()` on pick | P2 |
| IconButton (`IconButton.tsx`) | **no default haptic** — too generic (nav/back would buzz); opt-in prop if needed | — |
| PrimaryButton (`ui/PrimaryButton.tsx`) | **no default haptic** — callers decide (shuffle/export already covered); a buzz on every primary press cheapens `thud()` | — |
| Persistence save failure (`StudioContext.tsx:498` announce) | `error()` — pair with announce | P1 |
| ErrorBoundary retry (`ErrorBoundary.tsx`) | `tap()` | P2 |
| Destructive confirms generally (delete project `projects.tsx:51`, etc.) | `warn()` when Alert shows; `thud()` on confirm | P2 |

## 4. Slider & drag detent rules (applies everywhere)

Sliders are `@react-native-community/slider` in LyricsPanel, LookPanel,
TransitionInspector, BackgroundPanel, mix-master. There is no shared slider
component (noted in `LookPanel.tsx:250-251`) — haptics are another reason to
extract one, but per-panel wiring works if the rule is shared:

1. Fire `tick()` only when the value crosses a **meaningful detent**:
   whole percent / whole dB / preset values / 0.5s — never per `onValueChange`
   event. Track last-detent in a ref; compare `Math.round(value / step)`.
2. Throttle: minimum ~60ms between ticks during a drag.
3. `tap()` on `onSlidingComplete` (commit), matching LookPanel's existing
   commit-on-release pattern.
4. End-stop: hitting min/max during a drag = one `tick()` (feels like a wall).
5. Perf: detent check is O(1) ref math — no setState. This matters most in
   LyricsPanel, whose sliders live-commit and already re-render per tick
   (js-perf audit P1); haptics must not add render work there.

Same rules for timeline trim/scrub/transition drags in `TimelineStrip.tsx`
(PanResponder-based): tick on boundary/detent crossing, tap on release.

## 5. Settings toggle design

- **Placement:** Settings screen, new "Feedback" group (or under Recording
  defaults): `ToggleRow label="Haptic feedback"`. Settings is config-only
  per the IA rule — this is config, it belongs there. No per-screen toggles.
- **State:** global pref in `StudioContext` beside `metronome`/`gridOverlay`
  (interface ~:354-366, state ~:409-416), e.g. `hapticsEnabled` /
  `setHapticsEnabled`, **default ON** (iOS-native expectation; the toggle is
  the escape hatch).
- **Persistence caveat:** existing global prefs (`gridOverlay`, `metronome`,
  …) are session-only `useState` — they are *not* in `PersistedProjects`
  (`src/lib/persistence.ts:46-53` holds version/projects/activeProjectId/
  songLibrary only). A haptics toggle that resets every launch is a broken
  promise, so either (a) add an optional `prefs?: { haptics?: boolean }` to
  `PersistedProjects` (sanitiser-safe, old files omit it), or (b) accept
  session-only to match neighbours. Recommend (a) — small, and it sets the
  pattern for persisting the other prefs later.
- **Enforcement:** single choke point in `src/lib/haptics.ts`. The module
  needs the toggle value without a React hook — keep a module-level flag
  synced from StudioContext (`setHapticsEnabledFlag(v)` in an effect), or
  pass through context at call sites. Module flag is cleaner: call sites stay
  `tap()` with no plumbing. Default the flag ON before hydration.
- **System settings:** iOS "System Haptics" off / Low Power Mode already
  suppress or weaken Taptic output at OS level; `expo-haptics` respects that.
  No need to detect. Reduce Motion is about animation — do **not** gate
  haptics on it (different sense; some users rely on haptics *because* motion
  is reduced). Pairing rule stands: every `success()/error()` that has an
  `announce()` keeps both — haptics never replace the announcement.
- **Toggle's own feedback:** flipping it ON fires one `tap()` (proof it
  works); flipping OFF fires nothing.

## 6. Implementation order (for the implementing agent)

1. `npx expo install expo-haptics`; create `src/lib/haptics.ts` (six helpers,
   toggle flag, error-swallowing, ≥60ms tick throttle built into `tick()`).
2. P0 sites: record start/stop, reshuffle land, export success/failure,
   AudioRegionPicker `noteSnap`.
3. Central controls: SegmentedControl, Settings ChipRow/ToggleRow, tab press.
4. P1 selection/commit sites per §3; pair every `announce()` with its
   notification haptic.
5. Slider/drag detents per §4 (consider extracting shared slider while here).
6. Settings toggle + persistence (§5).
7. Device pass on Jaizon's iPhone: intensity calibration (Medium vs Heavy
   for record), tick throttle feel, confirm zero haptics during takes and
   no mic-bleed on countdown ticks. His phone is the verdict, as always.

## 7. Risks / notes

- **Mic bleed:** countdown/count-in ticks happen while the song plays through
  the speaker and just before capture; Taptic clicks are quiet but a phone on
  a hard surface can transmit. If device testing hears it, drop countdown
  ticks to the final beat only.
- **Buzz fatigue:** P2 coverage is deliberately broad in this map; if the app
  feels buzzy on device, cut from P2 upward — the vocabulary (§2) is the
  contract, not the count.
- **Tree in flux:** BackgroundPanel/TransitionInspector/aspect UI were being
  written during this audit; their rows above describe the interactions as
  observed and should be re-checked against final code.
