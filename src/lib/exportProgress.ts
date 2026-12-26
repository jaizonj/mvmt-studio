/**
 * Export progress presentation: honest stage + frame counts + ETA.
 *
 * The native engine reports overall progress (0..1, stage-weighted),
 * the current stage, and frames done/total for that stage (real
 * appended sample buffers in the transcode pump; session progress x
 * total frames in the export-session stage, the only frame signal
 * AVAssetExportSession exposes). ETA is derived here from the
 * observed overall-progress rate — never promised before enough of
 * the render has elapsed to measure a rate, and never shown once
 * the render is effectively done.
 */

export type ExportStage = 'rendering' | 'finishing' | 'repairing' | 'preparing';

export interface ExportProgressDetail {
  /** Overall 0..1, monotonic (clamped by the caller). */
  progress: number;
  stage: ExportStage | null;
  framesDone: number | null;
  framesTotal: number | null;
  /** Seconds remaining estimate, or null when not yet measurable. */
  etaSeconds: number | null;
}

export const EMPTY_EXPORT_PROGRESS: ExportProgressDetail = {
  progress: 0,
  stage: null,
  framesDone: null,
  framesTotal: null,
  etaSeconds: null,
};

export function sanitizeExportStage(raw: unknown): ExportStage | null {
  return raw === 'rendering' || raw === 'finishing' || raw === 'repairing' || raw === 'preparing'
    ? raw
    : null;
}

const STAGE_LABELS: Record<ExportStage, string> = {
  rendering: 'Rendering',
  finishing: 'Finishing',
  repairing: 'Repairing audio',
  preparing: 'Preparing',
};

/**
 * ETA from observed rate. Requires a minimum elapsed time and
 * progress so early encoder ramp-up does not produce wild numbers;
 * returns null near completion (the ring already says ~100%).
 */
export function estimateEtaSeconds(input: {
  progress: number;
  elapsedSeconds: number;
}): number | null {
  const { progress, elapsedSeconds } = input;
  if (!Number.isFinite(progress) || !Number.isFinite(elapsedSeconds)) return null;
  if (progress < 0.03 || progress >= 0.995 || elapsedSeconds < 2) return null;
  const rate = progress / elapsedSeconds; // progress per second
  if (!(rate > 0)) return null;
  const eta = (1 - progress) / rate;
  if (!Number.isFinite(eta) || eta < 1) return null;
  // Cap display at 30 min: beyond that the rate estimate is noise
  // (thermal throttling), and a huge number helps nobody.
  return Math.min(eta, 30 * 60);
}

/** "~45s left" / "~2m 10s left" / "~12m left". */
export function formatEta(etaSeconds: number): string {
  const total = Math.max(1, Math.round(etaSeconds));
  if (total < 60) return `~${total}s left`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes >= 10) return `~${Math.round(total / 60)}m left`;
  if (seconds === 0) return `~${minutes}m left`;
  return `~${minutes}m ${seconds}s left`;
}

function formatCount(value: number): string {
  return Math.max(0, Math.floor(value)).toLocaleString('en-US');
}

/**
 * One-line progress label, e.g.
 * "Rendering · frame 1,240 / 3,600 · ~45s left".
 * Falls back to the plain rendering line when the engine has not
 * reported stage/frame detail yet (prep gates, older payloads).
 */
export function exportProgressLabel(detail: ExportProgressDetail): string {
  const stage = detail.stage ? STAGE_LABELS[detail.stage] : 'Rendering your video…';
  const parts = [stage];
  if (
    detail.framesDone !== null &&
    detail.framesTotal !== null &&
    detail.framesTotal > 0 &&
    detail.framesDone >= 0
  ) {
    const done = Math.min(detail.framesDone, detail.framesTotal);
    parts.push(`frame ${formatCount(done)} / ${formatCount(detail.framesTotal)}`);
  }
  if (detail.etaSeconds !== null) {
    parts.push(formatEta(detail.etaSeconds));
  }
  return parts.join(' · ');
}
