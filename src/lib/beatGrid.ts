/**
 * Beat grid — the swappable musical-time input for transitions
 * (docs/audits/transition-engine-architecture.md §5).
 *
 * Transitions never derive beats themselves. They consume a `BeatGrid`
 * table: v1 is the assumed-tempo phrase grid analysis.ts already builds
 * sections on (120 BPM from timeline frame 0 — no measured beat track
 * exists yet); a future native onset/BPM analyser replaces the builder
 * only, and every consumer (location jump-cut, beat-aligned peak,
 * inspector beat ticks) keeps working unchanged.
 *
 * All times are TIMELINE frames on the EDL grid unless named Seconds.
 * The grid is anchored to the composition timeline (frame 0 = region
 * start), matching how boundaries are stored.
 */

export interface BeatGrid {
  /** Tempo the grid was built at (informational for measured grids). */
  bpm: number;
  /** Timeline frame of the first beat (phase offset, may be fractional
   *  for measured grids; frame consumers round at the end). */
  offsetFrames: number;
  /** Explicit beat frames when measured; absent = regular grid from
   *  bpm + offset. Sorted ascending. */
  beatsFrames?: readonly number[];
  /** 0..1 — assumed grid is low, measured grid reports its own. */
  confidence: number;
  source: 'assumed' | 'measured';
}

/** A beat-grid builder: the seam a real analyser swaps into. */
export type BeatGridBuilder = (input: {
  fps: number;
  durationFrames: number;
}) => BeatGrid;

/** Assumed tempo, matching analysis.ts DEFAULT_BPM. */
export const ASSUMED_BEAT_BPM = 120;

/** v1 grid: regular assumed-tempo beats from frame 0. */
export const assumedBeatGrid: BeatGridBuilder = () => ({
  bpm: ASSUMED_BEAT_BPM,
  offsetFrames: 0,
  confidence: 0.25,
  source: 'assumed',
});

/** Sanitise an untrusted grid (persisted / analyser output). Returns the
 *  assumed grid for anything unusable — consumers never branch on null. */
export function sanitizeBeatGrid(raw: unknown): BeatGrid {
  if (!raw || typeof raw !== 'object') return assumedBeatGrid({ fps: 30, durationFrames: 0 });
  const r = raw as Record<string, unknown>;
  const bpm =
    typeof r.bpm === 'number' && Number.isFinite(r.bpm) && r.bpm >= 30 && r.bpm <= 300
      ? r.bpm
      : ASSUMED_BEAT_BPM;
  const offsetFrames =
    typeof r.offsetFrames === 'number' && Number.isFinite(r.offsetFrames) ? r.offsetFrames : 0;
  const beats = Array.isArray(r.beatsFrames)
    ? r.beatsFrames.filter(
        (b): b is number => typeof b === 'number' && Number.isFinite(b) && b >= 0,
      )
    : undefined;
  const sorted = beats && beats.length > 0 ? [...beats].sort((a, b) => a - b) : undefined;
  return {
    bpm,
    offsetFrames,
    ...(sorted ? { beatsFrames: sorted } : {}),
    confidence:
      typeof r.confidence === 'number' && Number.isFinite(r.confidence)
        ? Math.min(1, Math.max(0, r.confidence))
        : 0.25,
    source: r.source === 'measured' && sorted ? 'measured' : 'assumed',
  };
}

export function framesPerBeat(grid: BeatGrid, fps: number): number {
  return (fps * 60) / grid.bpm;
}

/** Nearest beat frame to `frame` on the grid (integer frame out). */
export function nearestBeatFrameOnGrid(grid: BeatGrid, frame: number, fps: number): number {
  if (grid.beatsFrames && grid.beatsFrames.length > 0) {
    let best = grid.beatsFrames[0];
    for (const beat of grid.beatsFrames) {
      if (Math.abs(beat - frame) < Math.abs(best - frame)) best = beat;
      if (beat > frame && Math.abs(beat - frame) > Math.abs(best - frame)) break;
    }
    return Math.max(0, Math.round(best));
  }
  const fpb = framesPerBeat(grid, fps);
  const k = Math.round((frame - grid.offsetFrames) / fpb);
  return Math.max(0, Math.round(grid.offsetFrames + k * fpb));
}

/**
 * Beat-aligned peak frame for a transition window
 * (architecture §5): `beatAlign` 0 = peak on the boundary (default);
 * ±1 = peak moves to the nearest beat before/after the boundary,
 * clamped inside the window so the effect still starts/ends clean.
 * The window itself never moves — length and sync are untouched.
 */
export function peakFrameForBoundary(
  grid: BeatGrid,
  boundaryFrame: number,
  halfFrames: number,
  beatAlign: -1 | 0 | 1,
  fps: number,
): number {
  if (beatAlign === 0 || halfFrames < 1) return boundaryFrame;
  const nearest = nearestBeatFrameOnGrid(grid, boundaryFrame, fps);
  const fpb = framesPerBeat(grid, fps);
  let peak = nearest;
  if (beatAlign < 0 && peak >= boundaryFrame) peak = Math.round(peak - fpb);
  if (beatAlign > 0 && peak <= boundaryFrame) peak = Math.round(peak + fpb);
  return Math.min(boundaryFrame + halfFrames, Math.max(boundaryFrame - halfFrames, peak));
}
