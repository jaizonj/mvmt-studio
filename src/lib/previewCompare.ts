/**
 * Before/after compare for the Scene tab (Editor → Scene): hold the
 * preview to see the unmasked original, or latch Original / Matte /
 * Split from the chip row at the top of BackgroundPanel.
 *
 * Preview-only by construction, three locks deep:
 *  1. State is local editor state — never persisted, never in the
 *     EDL/store, so no project file can carry it.
 *  2. It reaches native only as `previewCompare` on the createPreview
 *     payload (initial state, so a rebuild mid-compare does not flash
 *     the composite) plus live `setPreviewCompare` calls on the
 *     existing preview — chip taps, holds and divider drags never
 *     rebuild the composition or move the playhead. `renderVideo`
 *     strips the field before the bridge (stripPreviewCompare below).
 *  3. Native installs the compare state on instructions only for
 *     preview builds (`forExport: false`); export instructions carry
 *     nil, so the stage renders the composite exactly as before even
 *     if a payload somehow arrived with the field set.
 *
 * The native stage (Transitions.swift) renders all three modes from
 * the SAME frame graph it already builds — original frame, refined
 * matte and composite are staged together, split composites original
 * left / composite right at `splitX` in one frame. No second preview
 * instance, no second decode.
 */

export type PreviewCompareMode = 'off' | 'original' | 'matte' | 'split';

/** The latched chip choices (tap again to clear back to 'off'). */
export type PreviewCompareChip = Exclude<PreviewCompareMode, 'off'>;

export interface PreviewCompareState {
  mode: PreviewCompareMode;
  /** Split divider position, fraction of canvas width (original
   *  left of it, composite right). Only read in 'split' mode. */
  splitX: number;
}

export const PREVIEW_COMPARE_OFF: PreviewCompareState = { mode: 'off', splitX: 0.5 };

export const PREVIEW_COMPARE_CHIPS: readonly { value: PreviewCompareChip; label: string }[] = [
  { value: 'original', label: 'Original' },
  { value: 'matte', label: 'Matte' },
  { value: 'split', label: 'Split' },
];

/** Divider clamp: hard 0/1 would hide one side entirely and strand
 *  the handle off-frame, so the drag stops a hair inside. */
export const SPLIT_X_MIN = 0.02;
export const SPLIT_X_MAX = 0.98;

export function clampSplitX(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(SPLIT_X_MAX, Math.max(SPLIT_X_MIN, value))
    : 0.5;
}

export function sanitizePreviewCompare(raw: unknown): PreviewCompareState {
  if (!raw || typeof raw !== 'object') return PREVIEW_COMPARE_OFF;
  const r = raw as Record<string, unknown>;
  const mode =
    r.mode === 'original' || r.mode === 'matte' || r.mode === 'split' ? r.mode : 'off';
  return { mode, splitX: clampSplitX(r.splitX) };
}

/**
 * What the preview should show right now: a press-hold on the
 * preview wins over the latched chip (hold = original, release =
 * back to whatever the chip said, including Matte/Split). Holding
 * while Original is already latched is a no-op, not a toggle.
 */
export function effectivePreviewCompare(
  chip: PreviewCompareState,
  holdingOriginal: boolean,
): PreviewCompareState {
  return holdingOriginal ? { mode: 'original', splitX: chip.splitX } : chip;
}

/** Chip tap: select it, or clear to 'off' when it is already active.
 *  Split position survives mode switches so re-entering Split keeps
 *  the divider where the user left it. */
export function togglePreviewCompareChip(
  chip: PreviewCompareState,
  tapped: PreviewCompareChip,
): PreviewCompareState {
  return { mode: chip.mode === tapped ? 'off' : tapped, splitX: chip.splitX };
}

/**
 * Export safety strip: return the request without `previewCompare`
 * (same object when absent, so the common export path is untouched).
 * `renderVideo` runs every export through this; the native builder
 * ignoring the field on export builds is the second lock.
 */
export function stripPreviewCompare<T extends { previewCompare?: unknown }>(request: T): T {
  if (!('previewCompare' in request) || request.previewCompare === undefined) return request;
  const next = { ...request };
  delete next.previewCompare;
  return next;
}
