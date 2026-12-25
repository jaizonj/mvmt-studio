/**
 * Person-isolation QA P1 readout + guards (pure logic, unit-tested
 * in tests/isolation-qa.test.cjs):
 *
 *  - Diagnostics formatting: MEASURED numbers only. A counter
 *    that has not run says so ("not measured yet" / "not in
 *    this build") — never an estimate dressed as a result.
 *    Scope note rides along: preview frame time is graph build
 *    + synchronous render; decode/display are excluded, so it
 *    does not by itself prove a preview frame rate.
 *  - Missing user-plate selection for the export gate: a user
 *    video/photo/poster (or timeline-clip) plate whose file is
 *    gone used to render a silent near-black gradient. The
 *    panel warns and export stops with a visible error.
 *  - Thermal-pause watchdog for the export mask gate: prepare
 *    pauses while the phone is hot; the gate used to wait
 *    forever. Continuous paused-thermal past the timeout stops
 *    the export with a visible, honest error (cancel stays
 *    available the whole time).
 */

export interface PreviewDiagnosticsLike {
  mode: string;
  tier: string;
  canvasScale: number;
  thermalState: string;
  lowPowerMode: boolean;
  previewFrames: number;
  exportFrames: number;
  previewEmaMs: number;
  previewMaxMs: number;
  previewOverBudgetFrames: number;
  tierChanges: number;
  lastChangeReason: string;
  memoryWarnings: number;
}

export interface MaskCacheStatsLike {
  /** Cache directories on disk (one per take+recipe). */
  entries: number;
  /** Entries with a valid manifest (readable matte). */
  validEntries: number;
  /** Total bytes across every entry. */
  totalBytes: number;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return 'unknown';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = units[0];
  for (let i = 1; i < units.length && value >= 1024; i += 1) {
    value /= 1024;
    unit = units[i];
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${unit}`;
}

/** One-line summary for a settings/scene row. */
export function diagnosticsSummary(
  diagnostics: PreviewDiagnosticsLike | null,
  cache: MaskCacheStatsLike | null,
): string {
  const frame =
    diagnostics == null
      ? 'frame time not in this build'
      : diagnostics.previewFrames === 0
        ? 'frame time not measured yet'
        : `${diagnostics.previewEmaMs.toFixed(1)} ms avg · max ${diagnostics.previewMaxMs.toFixed(1)} ms`;
  const cachePart =
    cache == null ? 'mask cache unknown' : `masks ${formatBytes(cache.totalBytes)}`;
  return `${frame} · ${cachePart}`;
}

/** Full measured readout, one fact per line (UI + share text). */
export function diagnosticsLines(
  diagnostics: PreviewDiagnosticsLike | null,
  cache: MaskCacheStatsLike | null,
): string[] {
  const lines: string[] = [];
  if (diagnostics == null) {
    lines.push('Preview frame time: not in this build');
    lines.push('Thermal tier: not in this build');
  } else {
    if (diagnostics.previewFrames === 0) {
      lines.push('Preview frame time: not measured yet (open a preview)');
    } else {
      lines.push(
        `Preview frame time: ${diagnostics.previewEmaMs.toFixed(1)} ms avg, ` +
          `${diagnostics.previewMaxMs.toFixed(1)} ms max, ` +
          `${diagnostics.previewOverBudgetFrames} over 16.7 ms ` +
          `of ${diagnostics.previewFrames} frames`,
      );
    }
    lines.push(
      `Preview tier: ${diagnostics.tier} (mode ${diagnostics.mode}, ` +
        `canvas ${Math.round(diagnostics.canvasScale * 100)}%, ` +
        `${diagnostics.tierChanges} tier changes` +
        `${diagnostics.lastChangeReason ? `, last: ${diagnostics.lastChangeReason}` : ''})`,
    );
    lines.push(
      `Thermal: ${diagnostics.thermalState}${diagnostics.lowPowerMode ? ' · Low Power Mode on' : ''}`,
    );
    lines.push(
      `Export frames counted: ${diagnostics.exportFrames} · memory warnings: ${diagnostics.memoryWarnings}`,
    );
  }
  if (cache == null) {
    lines.push('Mask cache: not in this build');
  } else {
    lines.push(
      `Mask cache: ${formatBytes(cache.totalBytes)} · ${cache.validEntries} ready ` +
        `of ${cache.entries} ${cache.entries === 1 ? 'entry' : 'entries'}`,
    );
  }
  lines.push(
    'Frame time = graph build + render only (decode/display excluded); ' +
      'it does not by itself prove preview fps.',
  );
  return lines;
}

export function diagnosticsShareText(
  diagnostics: PreviewDiagnosticsLike | null,
  cache: MaskCacheStatsLike | null,
): string {
  return ['MVMT Studio — isolation diagnostics (measured on device)', ...diagnosticsLines(diagnostics, cache)].join(
    '\n',
  );
}

// ------------------------------------------------------------------
// Missing user plates
// ------------------------------------------------------------------

export interface UserPlateRef {
  uri: string;
  kind: string;
  /** Human label for the notice ("your background video"). */
  label: string;
}

const USER_PLATE_LABELS: Record<string, string> = {
  video: 'your background video',
  photo: 'your background photo',
  poster: 'your poster image',
  clip: 'the background clip take',
};

/**
 * User-media plates in a composite request: a uri with no
 * catalogId (bundled artwork carries one and has its own
 * export gate). Deduped by uri — the same plate on ten cuts
 * is one missing file, named once.
 */
export function userPlateRefs(
  clips: readonly {
    background?: { kind?: string; uri?: string; catalogId?: string } | null;
  }[],
): UserPlateRef[] {
  const seen = new Set<string>();
  const refs: UserPlateRef[] = [];
  for (const clip of clips) {
    const bg = clip.background;
    if (!bg?.uri || bg.catalogId) continue;
    const label = USER_PLATE_LABELS[bg.kind ?? ''];
    if (!label || seen.has(bg.uri)) continue;
    seen.add(bg.uri);
    refs.push({ uri: bg.uri, kind: bg.kind ?? '', label });
  }
  return refs;
}

/** Stored-background form (panel): is this plate user media
 *  whose file must exist? Catalog plates resolve bundled
 *  artwork separately and are not checked here. */
export function isUserPlate(background: {
  kind?: string;
  uri?: string;
  posterId?: string;
  locationId?: string;
} | null | undefined): boolean {
  if (!background?.uri) return false;
  if (background.kind === 'video' || background.kind === 'photo') return true;
  return background.kind === 'poster' && !background.posterId;
}

// ------------------------------------------------------------------
// Thermal-pause watchdog (export mask gate)
// ------------------------------------------------------------------

/** Continuous paused-thermal time after which the export gate
 *  stops instead of waiting indefinitely on a hot phone. */
export const THERMAL_PAUSE_TIMEOUT_MS = 90_000;

export interface ThermalWatchdogState {
  /** When the current continuous thermal pause began, or null. */
  pausedSinceMs: number | null;
}

export const THERMAL_WATCHDOG_IDLE: ThermalWatchdogState = { pausedSinceMs: null };

/**
 * Feed the prepare stage on each poll. Any non-thermal stage
 * resets the clock (progress is happening); a continuous
 * paused-thermal stretch past the timeout reports timedOut so
 * the caller can cancel prepare and surface a visible error.
 */
export function thermalWatchdogStep(
  state: ThermalWatchdogState,
  stage: string | null | undefined,
  nowMs: number,
  timeoutMs: number = THERMAL_PAUSE_TIMEOUT_MS,
): { state: ThermalWatchdogState; timedOut: boolean } {
  if (stage !== 'paused-thermal') {
    return { state: THERMAL_WATCHDOG_IDLE, timedOut: false };
  }
  const pausedSinceMs = state.pausedSinceMs ?? nowMs;
  return {
    state: { pausedSinceMs },
    timedOut: nowMs - pausedSinceMs >= timeoutMs,
  };
}
