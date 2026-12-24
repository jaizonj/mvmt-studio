/**
 * Audio region (song-part chop) precision — pure helpers, no RN imports,
 * so they unit-test in Node (tests/audio-region.test.cjs).
 *
 * The stored model was already float seconds end-to-end
 * (`AudioRegion { startSeconds, durationSeconds | null }` in
 * src/types.ts, persisted raw by src/lib/persistence.ts), so 0.1s
 * chopping needs no schema change or migration: old projects with
 * whole-second (or any fractional) values load unchanged, and new
 * values are quantized to the 0.1s grid on write
 * (StudioContext.setTrackRegion — the single write choke point).
 *
 * Why 0.1s is exact downstream: the EDL is frame-based at 30fps and
 * 0.1s = exactly 3 frames, so a tenth-grid region start converts to
 * frames with zero quantization loss (see regionToFrames), lyrics
 * pinned to song frames shift by whole frames, and record/editor/
 * shuffle all consume float seconds already.
 *
 * Naming note: docs/audits/audio-chop-precision.md proposed
 * `CHOP_STEP` / `formatTimeTenths`; the shipped names are
 * REGION_STEP_SECONDS / formatRegionTime (the API the picker UI is
 * built against). formatRegionTime is a sibling of theme.ts
 * formatTime — that whole-second formatter's contract is shared
 * app-wide and deliberately untouched.
 */

/** The chop grid: region endpoints step/quantize in 0.1s increments. */
export const REGION_STEP_SECONDS = 0.1;

/**
 * Shortest performable part. This is a product floor (a sub-1s part
 * isn't a performable chop), not a precision limit — it predates the
 * 0.1s grid and is kept deliberately.
 */
export const MIN_REGION_SECONDS = 1;

export interface RegionEndpoints {
  startSeconds: number;
  endSeconds: number;
}

/**
 * Snap a value to the nearest 0.1s, float-noise-free:
 * `Math.round(x * 10) / 10`, so 12.300000000001 -> 12.3 (the same
 * double the literal 12.3 parses to). -0 normalizes to 0.
 * Non-finite input (NaN, ±Infinity) -> 0: callers that treat
 * +Infinity as "to the end" (clampRegion) handle it before here.
 * Negatives quantize symmetrically (quantize(-1.26) === -1.3);
 * clamping to >= 0 is the caller's job.
 */
export function quantizeRegionSeconds(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const quantized = Math.round(value * 10) / 10;
  return quantized === 0 ? 0 : quantized;
}

/**
 * Tenths readout, "m:ss.d" (0 -> "0:00.0", 75.26 -> "1:15.3").
 * Rounding is quantize-first (nearest tenth), so the readout always
 * shows the value that will actually be stored/played. Negatives
 * and non-finite values read as "0:00.0". Minutes are not capped at
 * 59 (a 75-minute track reads "75:00.0").
 */
export function formatRegionTime(value: number): string {
  const totalTenths = Math.max(0, Math.round(quantizeRegionSeconds(value) * 10));
  const minutes = Math.floor(totalTenths / 600);
  const seconds = Math.floor((totalTenths % 600) / 10);
  const tenths = totalTenths % 10;
  return `${minutes}:${seconds.toString().padStart(2, '0')}.${tenths}`;
}

/** Largest tenth-grid value <= value (for pull-backs that must not overshoot). */
function floorToTenth(value: number): number {
  const floored = Math.floor(value * 10) / 10;
  return floored === 0 ? 0 : floored;
}

/**
 * Clamp a start/end pair into a valid region for a track:
 * endpoints quantized to 0.1s, inside [0, trackDurationSeconds],
 * length >= MIN_REGION_SECONDS whenever the track allows it.
 *
 * True-end preservation: an end that reaches the track's end stays
 * exactly `trackDurationSeconds`, even when the duration is not a
 * clean tenth (e.g. 187.37) — quantizing it would either chop the
 * song's true end (187.3) or overshoot it (187.4). So the END may
 * be off-grid in exactly one case: pinned to the true end. The
 * start is always on the tenth grid. (Storage caveat: the stored
 * model is start + durationSeconds, quantized on write, so a UI
 * pinning the end to a non-tenth true end should store
 * durationSeconds: null — "to the end" — to keep it exact; see
 * StudioContext.setTrackRegion.)
 *
 * Min-length repair preserves the start first: a too-short (or
 * inverted) pair extends the end to start + MIN; only when that
 * would pass the track end does the end pin to the true end and
 * the start pull back instead (floored to the tenth grid so
 * length >= MIN still holds against a non-tenth true end).
 *
 * Degenerate inputs:
 * - Track shorter than MIN_REGION_SECONDS (but > 0): the whole
 *   track, { 0, trackDurationSeconds } — min-length cannot hold.
 * - Non-finite or <= 0 track duration: { 0, 0 } (no track, no region).
 * - NaN start -> 0; NaN end -> treated as too short, repaired by
 *   the min-length rule. +Infinity end -> true end; -Infinity
 *   start -> 0; +Infinity start -> pulled back to the last valid
 *   min-length region.
 */
export function clampRegion(
  startSeconds: number,
  endSeconds: number,
  trackDurationSeconds: number,
): RegionEndpoints {
  if (!Number.isFinite(trackDurationSeconds) || trackDurationSeconds <= 0) {
    return { startSeconds: 0, endSeconds: 0 };
  }
  if (trackDurationSeconds < MIN_REGION_SECONDS) {
    return { startSeconds: 0, endSeconds: trackDurationSeconds };
  }

  const rawStart = Number.isNaN(startSeconds) ? 0 : startSeconds;
  const rawEnd = Number.isNaN(endSeconds) ? 0 : endSeconds;

  let start = Math.min(Math.max(0, quantizeRegionSeconds(rawStart)), trackDurationSeconds);
  if (rawStart === Number.POSITIVE_INFINITY) start = trackDurationSeconds;

  let end: number;
  if (rawEnd >= trackDurationSeconds || quantizeRegionSeconds(rawEnd) >= trackDurationSeconds) {
    end = trackDurationSeconds; // true end, preserved exactly (see header)
  } else {
    end = Math.max(0, quantizeRegionSeconds(rawEnd));
  }

  if (end - start < MIN_REGION_SECONDS) {
    if (start + MIN_REGION_SECONDS <= trackDurationSeconds) {
      const extendedEnd = quantizeRegionSeconds(start + MIN_REGION_SECONDS);
      end = extendedEnd >= trackDurationSeconds ? trackDurationSeconds : extendedEnd;
    } else {
      // Start is too near (or at/past) the track end to extend:
      // pin the end to the true end, pull the start back on-grid.
      end = trackDurationSeconds;
      start = Math.max(0, floorToTenth(trackDurationSeconds - MIN_REGION_SECONDS));
    }
  }

  return { startSeconds: start === 0 ? 0 : start, endSeconds: end };
}

/**
 * Region endpoints in EDL frames. Exact for tenth-grid values at
 * the project fps: 0.1s at 30fps = exactly 3 frames, so no
 * rounding loss (Math.round only absorbs float noise, e.g.
 * 12.3 * 30 = 369.00000000000006). A true-end end (non-tenth, see
 * clampRegion) rounds to the nearest frame — within half a frame
 * of the song's end. Negatives/non-finite seconds read as 0, an
 * end before the start collapses to the start, and a non-finite
 * or <= 0 fps falls back to the project default of 30.
 */
export function regionToFrames(
  startSeconds: number,
  endSeconds: number,
  fps = 30,
): { startFrame: number; endFrame: number; durationFrames: number } {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const toFrame = (seconds: number): number =>
    Number.isFinite(seconds) ? Math.max(0, Math.round(seconds * safeFps)) : 0;
  const startFrame = toFrame(startSeconds);
  const endFrame = Math.max(startFrame, toFrame(endSeconds));
  return { startFrame, endFrame, durationFrames: endFrame - startFrame };
}

/**
 * Move ONE endpoint by deltaSeconds (the ±0.1s / ±1s steppers, drag
 * commits): result quantized to the tenth grid, clamped inside the
 * track, min-length enforced by stopping the moved handle at the
 * other handle — the other endpoint NEVER moves. Reaching the
 * track end pins the end to the exact (possibly non-tenth) true
 * end, matching clampRegion; stepping back off the true end lands
 * on the tenth grid the readout shows (187.37 - 0.1 -> 187.3).
 * A sub-step delta (< 0.05s from a grid value) quantizes away to
 * no movement; non-finite delta is a no-op.
 *
 * The incoming endpoints are sanitized INDIVIDUALLY (quantized,
 * bounded, true end preserved) with NO min-length repair: running
 * clampRegion first would extend/pull the OTHER endpoint of a
 * stale sub-MIN legacy region ({14.5, 15} -> {14.5, 15.5} before
 * the nudge even applied), breaking the never-moves contract.
 * Instead the NUDGED endpoint stops at other ∓ MIN — for a sub-MIN
 * input that pins it back to the stop ({14.5, 15} start +1 ->
 * {14, 15}), restoring min length without touching the other end.
 * The only sub-MIN results left are ones no nudge can fix without
 * moving the other endpoint or leaving the track (other endpoint
 * within MIN of the track edge it faces). Degenerate track
 * durations behave as in clampRegion (short track -> whole
 * track; invalid -> { 0, 0 }).
 */
export function nudgeRegionEndpoint(
  region: RegionEndpoints,
  endpoint: 'start' | 'end',
  deltaSeconds: number,
  trackDurationSeconds: number,
): RegionEndpoints {
  if (!Number.isFinite(trackDurationSeconds) || trackDurationSeconds < MIN_REGION_SECONDS) {
    return clampRegion(region.startSeconds, region.endSeconds, trackDurationSeconds);
  }

  // Per-endpoint sanitize, mirroring clampRegion's pre-repair step.
  const rawStart = Number.isNaN(region.startSeconds) ? 0 : region.startSeconds;
  const rawEnd = Number.isNaN(region.endSeconds) ? 0 : region.endSeconds;
  let baseStart = Math.min(Math.max(0, quantizeRegionSeconds(rawStart)), trackDurationSeconds);
  if (rawStart === Number.POSITIVE_INFINITY) baseStart = trackDurationSeconds;
  const baseEnd =
    rawEnd >= trackDurationSeconds || quantizeRegionSeconds(rawEnd) >= trackDurationSeconds
      ? trackDurationSeconds // true end, preserved exactly
      : Math.max(0, quantizeRegionSeconds(rawEnd));

  if (!Number.isFinite(deltaSeconds) || deltaSeconds === 0) {
    return { startSeconds: baseStart === 0 ? 0 : baseStart, endSeconds: baseEnd };
  }

  if (endpoint === 'start') {
    const maxStart = Math.max(0, floorToTenth(baseEnd - MIN_REGION_SECONDS));
    const start = Math.min(Math.max(0, quantizeRegionSeconds(baseStart + deltaSeconds)), maxStart);
    return { startSeconds: start, endSeconds: baseEnd };
  }

  const wanted = quantizeRegionSeconds(baseEnd + deltaSeconds);
  const end =
    baseEnd + deltaSeconds >= trackDurationSeconds || wanted >= trackDurationSeconds
      ? trackDurationSeconds
      : Math.min(trackDurationSeconds, Math.max(baseStart + MIN_REGION_SECONDS, wanted));
  return { startSeconds: baseStart, endSeconds: end };
}
