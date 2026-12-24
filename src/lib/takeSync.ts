/**
 * Pure sync-apply policy (audit 2026-12-24, docs/audits/sync-robustness.md).
 *
 * This is the ONE place that decides whether an automatic file-correlation
 * measurement may be written onto a take, extracted from record.tsx so the
 * rules are testable headlessly (tests/sync.test.cjs). It changes no
 * behaviour of working sync:
 *
 * - A 'nativeCapture' measurement is authoritative (the module owned both
 *   clocks at record time) — correlation must NEVER overwrite it.
 * - Only a confident native 'measured' result applies. Every other status
 *   ('noSongInMic' — earbuds/silence, 'lowConfidence', 'outOfWindow',
 *   'error') leaves the take exactly as it is, keeping the player-sample
 *   estimate. The confidence gates themselves (rho >= 0.45, peak ratio
 *   >= 1.8, RMS floor) live natively in measureTakeSync; a non-'measured'
 *   status carries a null position so it cannot be applied by accident.
 * - The returned patch NEVER contains `syncAdjustFrames`: Jaizon's manual
 *   per-take calibration is a separate field, added on top of the measured
 *   offset inside takeSyncOffsetSeconds (src/lib/edl.ts), and automatic
 *   sync must never overwrite or clear it.
 *
 * Structural types on purpose: compatible with Take (src/types.ts) and
 * TakeSyncMeasurement (modules/mvmt-compositor) without importing either,
 * so the module compiles standalone in the node test harness.
 */

export type SyncSource = 'playerSample' | 'fileCorrelation' | 'nativeCapture';

export interface SyncMeasurementLike {
  status: string;
  songPositionAtFirstFrameSeconds: number | null;
  confidence: number | null;
}

export interface MeasuredSyncPatch {
  syncOffsetSeconds: number;
  syncSource: 'fileCorrelation';
  /** Explicitly undefined when the measurement carried no confidence, so a
   *  stale confidence from an earlier measurement never stays attached to
   *  this one. JSON persistence drops the key. */
  syncConfidence: number | undefined;
}

/**
 * The patch an automatic correlation result may apply to a take, or null
 * when it must leave the take untouched. `trackOffsetSeconds` is the
 * take's region start: the correlated position is absolute in the track,
 * the stored offset is relative to that start (positive = capture started
 * late) — the same definition the player-sample and native-capture paths
 * store. No sanity bound here: for imported takes the offset is
 * legitimately large (the song can begin anywhere inside the file).
 */
export function measuredSyncPatch(
  candidate: { trackOffsetSeconds: number; syncSource?: SyncSource },
  result: SyncMeasurementLike,
): MeasuredSyncPatch | null {
  if (candidate.syncSource === 'nativeCapture') return null;
  if (result.status !== 'measured') return null;
  const position = result.songPositionAtFirstFrameSeconds;
  // Finite guard: a NaN/Infinity position (impossible from the current
  // native engine, which gates on finite inputs) would otherwise be
  // stored, poison takeSyncOffsetSeconds with NaN, and persist as null.
  if (position === null || !Number.isFinite(position)) return null;
  if (!Number.isFinite(candidate.trackOffsetSeconds)) return null;
  return {
    syncOffsetSeconds: position - candidate.trackOffsetSeconds,
    syncSource: 'fileCorrelation',
    syncConfidence:
      result.confidence !== null && Number.isFinite(result.confidence) ? result.confidence : undefined,
  };
}

/**
 * Apply a patch to the matching take in a list, returning a new list.
 * Merge semantics: fields absent from the patch (notably a manual
 * `syncAdjustFrames` when an automatic patch lands, and vice versa) are
 * preserved from the CURRENT take object. Callers must apply this to the
 * latest list (functional state update), never to a snapshot captured
 * before an async boundary — a snapshot merge is how a manual nudge and
 * an auto measurement landing in the same commit window clobber each
 * other (see StudioContext.updateTake).
 */
export function patchTakeInList<T extends { id: string }>(
  takes: readonly T[],
  takeId: string,
  patch: Partial<T>,
): T[] {
  return takes.map((t) => (t.id === takeId ? { ...t, ...patch } : t));
}
