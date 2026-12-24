import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';

/**
 * Haptics foundation — the single choke point for every haptic in
 * MVMT Studio (docs/audits/haptics-map.md). Call sites import intent
 * from here, never `expo-haptics` directly, so intensity tuning after
 * device testing is a one-file change.
 *
 * Vocabulary (map §2 — five meanings, consistently applied; if
 * everything buzzes, nothing means anything). Exported names are the
 * integration contract; the meaning each one implements:
 *
 *   hapticSelection()          tap     selectionAsync()
 *                                      discrete choice changed: tab,
 *                                      chip, segment, toggle, cut pick
 *   hapticTick()               tick    impactAsync(Light), throttled
 *                                      detent passed in a drag: slider
 *                                      step, 0.1s chop crossing
 *   hapticSnap()               tick    impactAsync(Light), throttled
 *                                      magnetic snap target engaged
 *                                      (same meaning/intensity as tick
 *                                      per the map; separate throttle
 *                                      clock so a snap landing right
 *                                      after a detent tick still fires)
 *   hapticImpact('light')      tick    impactAsync(Light)
 *   hapticImpact('medium')     thud    impactAsync(Medium) — commit /
 *                                      physical action
 *   hapticImpact('heavy')      —       impactAsync(Heavy), RESERVED:
 *                                      only if Medium feels weak for
 *                                      record start on device. Do not
 *                                      scatter.
 *   hapticShuffle()            thud    impactAsync(Medium), fired when
 *                                      the new cut lands (pair with
 *                                      announce())
 *   hapticRecordStart()        thud    impactAsync(Medium) — caller
 *                                      fires BEFORE capture begins
 *   hapticRecordStop()         thud    impactAsync(Medium) — caller
 *                                      fires AFTER capture ends
 *   hapticSuccess()            success notificationAsync(Success)
 *   hapticWarning()            warn    notificationAsync(Warning) —
 *                                      blocked action / limit hit
 *   hapticError()              error   notificationAsync(Error)
 *
 * Rigid/Soft are deliberately unused — they blur the vocabulary.
 * No haptics on scrolling, playback progress, or passive state
 * changes, and haptics never replace announce() — pair them.
 *
 * RECORDING GATE (hard rule, docs/audits/audio-chop-precision.md):
 * NEVER fire haptics during recording — mic pickup / take
 * contamination. The record screen wires setRecordingActive(true)
 * for the duration of capture; while active every haptic here is
 * suppressed EXCEPT hapticRecordStart / hapticRecordStop, which are
 * not gated because the caller fires start BEFORE capture begins
 * (on the press / as countdown begins) and stop as recording ends
 * (after capture stops). Countdown/count-in ticks are pre-capture
 * only.
 *
 * System setting: iOS Settings > Sounds & Haptics > System Haptics
 * (and Low Power Mode) suppress Taptic output at OS level —
 * expo-haptics/UIFeedbackGenerator requests simply do nothing when
 * the user has disabled the Taptic Engine in settings, when Low
 * Power Mode is on, while the iOS Camera is active, or while
 * dictation is active (Expo SDK 58 haptics docs). There is NO
 * JS-readable flag for the System Haptics setting in expo-haptics,
 * so we cannot (and need not) detect it: we rely on that OS
 * behaviour plus the in-app toggle below. Reduce Motion does NOT
 * gate haptics (different sense).
 *
 * In-app toggle: module-level flag, default ON, synced from
 * StudioContext (`hapticsEnabled`, persisted in PersistedProjects
 * `prefs.haptics` — see src/lib/persistence.ts). Settings >
 * Feedback > Haptic feedback flips it; flipping ON fires one
 * hapticSelection() as proof, flipping OFF fires nothing.
 *
 * Every export is fire-and-forget and never throws: native calls are
 * wrapped, promise rejections swallowed, and everything is a no-op
 * off iOS (this app is iOS-only; no web/Android vibration fallback).
 */

/** Minimum gap between drag-detent ticks (map §4: ≥60ms in time,
 * detents ≥0.5s apart in value are the caller's side of the rule). */
const TICK_THROTTLE_MS = 60;

let enabled = true;
let recordingActive = false;
let lastTickAt = 0;
let lastSnapAt = 0;

/** Sync the Settings toggle into the module flag (StudioContext). */
export function setHapticsEnabled(value: boolean): void {
  enabled = value;
}

export function isHapticsEnabled(): boolean {
  return enabled;
}

/**
 * Recording gate: while a take is capturing, all haptics are
 * suppressed except hapticRecordStart/hapticRecordStop (see header).
 * The record screen owns wiring this; always clear it when capture
 * ends, including on error/unmount paths.
 */
export function setRecordingActive(active: boolean): void {
  recordingActive = active;
}

function fire(call: () => Promise<void>, bypassRecordingGate = false): void {
  if (!enabled || Platform.OS !== 'ios') return;
  if (recordingActive && !bypassRecordingGate) return;
  try {
    const result = call();
    if (result && typeof result.catch === 'function') {
      result.catch(() => {});
    }
  } catch {
    // Haptics are polish — never block or throw into the action,
    // same discipline as announce().
  }
}

const impact = (style: Haptics.ImpactFeedbackStyle) => () => Haptics.impactAsync(style);

/** tap — a discrete choice changed (tab, chip, segment, toggle). */
export function hapticSelection(): void {
  fire(() => Haptics.selectionAsync());
}

/** tick — a detent passed during a drag. Throttled to ≥60ms so
 * drags don't buzz continuously; callers fire on detent crossings
 * only, never per move event. */
export function hapticTick(): void {
  const now = Date.now();
  if (now - lastTickAt < TICK_THROTTLE_MS) return;
  lastTickAt = now;
  fire(impact(Haptics.ImpactFeedbackStyle.Light));
}

/** tick — a magnetic snap point engaged. Same Light intensity as
 * hapticTick (map §2), on its own throttle clock so the snap still
 * lands if a detent tick fired just before it. */
export function hapticSnap(): void {
  const now = Date.now();
  if (now - lastSnapAt < TICK_THROTTLE_MS) return;
  lastSnapAt = now;
  fire(impact(Haptics.ImpactFeedbackStyle.Light));
}

/** Direct impact by weight: light = tick, medium = thud,
 * heavy = reserved (see header). Defaults to light. */
export function hapticImpact(style: 'light' | 'medium' | 'heavy' = 'light'): void {
  fire(
    impact(
      style === 'heavy'
        ? Haptics.ImpactFeedbackStyle.Heavy
        : style === 'medium'
          ? Haptics.ImpactFeedbackStyle.Medium
          : Haptics.ImpactFeedbackStyle.Light,
    ),
  );
}

/** success — an async job finished well (export done, saved). */
export function hapticSuccess(): void {
  fire(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success));
}

/** warn — a blocked action (export with no cut, limit hit). */
export function hapticWarning(): void {
  fire(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning));
}

/** error — an async job failed / destructive confirm needed. */
export function hapticError(): void {
  fire(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error));
}

/** thud — record pressed. Caller fires BEFORE capture begins;
 * not recording-gated (see header). */
export function hapticRecordStart(): void {
  fire(impact(Haptics.ImpactFeedbackStyle.Medium), true);
}

/** thud — take finished. Caller fires AFTER capture ends, as
 * recording ends; not recording-gated (see header). */
export function hapticRecordStop(): void {
  fire(impact(Haptics.ImpactFeedbackStyle.Medium), true);
}

/** thud — shuffle/reshuffle landed (pair with announce()). A single
 * Medium commit feel, no sequenced buzz. */
export function hapticShuffle(): void {
  fire(impact(Haptics.ImpactFeedbackStyle.Medium));
}
