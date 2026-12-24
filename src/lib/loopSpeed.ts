import { ASSUMED_BEAT_BPM } from './beatGrid';

/**
 * Animated-poster speed math (pure — unit-tested in
 * tests/loop-speed.test.cjs). ONE speed governs both animation
 * paths: the realtime shader layer on still posters
 * (poster.speed, PosterAnimation.swift) and the pre-rendered
 * loop plate phase (payload loopSpeed, Transitions.swift
 * videoBackgroundFrame). Both compute phase as
 * runLocalClock * amount * effectiveSpeed modulo the loop
 * period (amount 1 settled), so
 * preview and export agree frame-for-frame.
 */

/** Speed range (slider + sanitize + native clamp all agree).
 *  1 = the loop's / shader's authored rate. */
export const LOOP_SPEED_MIN = 0.25;
export const LOOP_SPEED_MAX = 2;

/** Stored/slider speed → clamped speed, or undefined when the
 *  value is absent/unusable (absent means 1x everywhere). */
export function clampLoopSpeed(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v)
    ? Math.min(LOOP_SPEED_MAX, Math.max(LOOP_SPEED_MIN, v))
    : undefined;
}

/**
 * Beat-sync quantization: choose the whole number of beats N
 * nearest to what the slider speed implies, then the effective
 * speed that makes one loop span exactly N beats:
 *   beatsAtSlider = loopSeconds * bpm / (60 * speed)
 *   N = round(beatsAtSlider), clamped so the result stays in
 *       [LOOP_SPEED_MIN, LOOP_SPEED_MAX]
 *   effectiveSpeed = loopSeconds * bpm / (60 * N)
 * bpm defaults to the assumed grid (ASSUMED_BEAT_BPM, 120 — no
 * measured tempo exists yet; the panel labels it assumed). A
 * future measured bpm passes in here and nothing else changes.
 */
export function beatSyncedLoopSpeed(
  speed: number,
  loopSeconds: number,
  bpm: number = ASSUMED_BEAT_BPM,
): number {
  const s = clampLoopSpeed(speed) ?? 1;
  if (!(loopSeconds > 0) || !(bpm >= 30 && bpm <= 300)) return s;
  const beatsAtSlider = (loopSeconds * bpm) / (60 * s);
  const minBeats = Math.max(1, Math.ceil((loopSeconds * bpm) / (60 * LOOP_SPEED_MAX)));
  const maxBeats = Math.max(minBeats, Math.floor((loopSeconds * bpm) / (60 * LOOP_SPEED_MIN)));
  const beats = Math.min(maxBeats, Math.max(minBeats, Math.round(beatsAtSlider)));
  return (loopSeconds * bpm) / (60 * beats);
}

/** Whole beats one loop spans at an effective speed (panel
 *  readout; exact integer when beat-sync quantized it). */
export function loopBeats(
  effectiveSpeed: number,
  loopSeconds: number,
  bpm: number = ASSUMED_BEAT_BPM,
): number {
  if (!(effectiveSpeed > 0) || !(loopSeconds > 0)) return 0;
  return (loopSeconds * bpm) / (60 * effectiveSpeed);
}

/** Effective speed for a poster config: slider speed (absent =
 *  1), beat-quantized when beatSync is on and a loop period is
 *  known. This exact value rides the payload as `loopSpeed`
 *  (loop plate) and `poster.speed` (shader) in preview and
 *  export, and is what the panel readout shows. */
export function loopSpeedForPoster(
  poster: { speed?: number; beatSync?: boolean } | undefined,
  loopSeconds: number,
): number {
  const speed = clampLoopSpeed(poster?.speed) ?? 1;
  return poster?.beatSync ? beatSyncedLoopSpeed(speed, loopSeconds) : speed;
}

/** Loop plate phase (seconds into the loop) at a composition
 *  clock instant — the exact function native evaluates
 *  (bucketed to 1/30s there, LOOP_PLATE_BUCKET_FPS): speed
 *  scales the clock BEFORE the
 *  modulo, so the wrap lands at loopSeconds / speed of
 *  composition time and phase is continuous across cuts. */
export function loopPhaseSeconds(
  clockSeconds: number,
  effectiveSpeed: number,
  loopSeconds: number,
): number {
  if (!(loopSeconds > 0)) return 0;
  const speed = clampLoopSpeed(effectiveSpeed) ?? 1;
  const phase = (Math.max(0, clockSeconds) * speed) % loopSeconds;
  return phase;
}

/** Native video-plate sampling bucket rate for loop plates
 *  (Transitions.swift videoBackgroundFrame). Was 10fps — loop
 *  motion stepped visibly at 60fps preview/export; 30 matches
 *  the EDL grid and the loop assets' cadence closely enough
 *  that every rendered frame can advance the plate (at 0.25x
 *  speed the plate still holds each source frame ~4 output
 *  frames — that is the slowdown itself, not bucket stepping).
 *  User video plates share the same 30fps bucket natively. */
export const LOOP_PLATE_BUCKET_FPS = 30;

/**
 * Deterministic plate clock under an animation amount
 * (animate-switch morph / native bloom): amount scales the
 * effective plate speed, so amount 0 freezes the plate on the
 * bloom-anchor frame (clock 0 = the poster frame), amount 1
 * is the full composition/run clock, and in between the plate
 * sweeps motion<->still as the amount eases. Pure function of
 * (clock, amount) — preview morph and export bloom (animate
 * bool, native ramp) evaluate the same formula natively
 * (PosterAnimationResolved / backgroundImage plateClock).
 * Legacy posters (no animate fields) pass amount 1.
 */
export function posterPlateClockSeconds(
  clockSeconds: number,
  amount: number,
): number {
  const clock = Number.isFinite(clockSeconds) ? Math.max(0, clockSeconds) : 0;
  const a = Number.isFinite(amount) ? Math.min(1, Math.max(0, amount)) : 0;
  return clock * a;
}

/**
 * Switch-morph amount at an elapsed time: easeInOutCubic
 * between `from` and `to` (0/1), zero derivative at BOTH ends
 * so the first frame starts at the resting amount (no 0.33
 * snap from an easeOut first tick) and the last frame lands
 * softly on the target (held afterwards — clearing to the
 * native bloom amount mid-window was the subject scale step).
 */
export function posterMorphAmountAt(
  elapsedMs: number,
  durationMs: number,
  from: number,
  to: number,
): number {
  const f = Math.min(1, Math.max(0, from));
  const t = Math.min(1, Math.max(0, to));
  if (!(durationMs > 0) || elapsedMs >= durationMs) return t;
  if (elapsedMs <= 0) return f;
  const x = elapsedMs / durationMs;
  const eased = x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  return f + (t - f) * eased;
}

/**
 * Poster-run start (composition seconds) per clip: a run is a
 * maximal span of ADJACENT clips sharing one poster identity
 * (plate + poster config — backgrounds.ts builds the identity,
 * native mirrors it in continuityIdentity). The poster phase /
 * bloom clock is run-local (composition time minus run start),
 * so the same poster across cuts blooms ONCE at the run start
 * and its phase never restarts mid-location, while a single
 * clip (or a changed poster) blooms at its own start. Null
 * identity = no poster; its run start is its own clip start.
 */
export function posterRunStartSeconds(
  identities: readonly (string | null)[],
  clipStartSeconds: readonly number[],
): number[] {
  const starts: number[] = [];
  for (let i = 0; i < identities.length; i += 1) {
    const identity = identities[i];
    const continues =
      i > 0 && identity !== null && identity === identities[i - 1];
    starts.push(continues ? starts[i - 1] : (clipStartSeconds[i] ?? 0));
  }
  return starts;
}
