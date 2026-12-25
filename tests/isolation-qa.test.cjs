/**
 * Node tests for Person-isolation QA P1 helpers
 * (src/lib/isolationDiagnostics.ts): measured-only diagnostics
 * formatting, missing user-plate selection, thermal-pause
 * watchdog. Run with: npm run test:isolation-qa
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  THERMAL_PAUSE_TIMEOUT_MS,
  THERMAL_WATCHDOG_IDLE,
  diagnosticsLines,
  diagnosticsShareText,
  diagnosticsSummary,
  formatBytes,
  isUserPlate,
  thermalWatchdogStep,
  userPlateRefs,
} = require('./.build-isolation-qa/src/lib/isolationDiagnostics.js');

const DIAG = {
  mode: 'auto',
  tier: 'balanced',
  canvasScale: 0.75,
  thermalState: 'serious',
  lowPowerMode: false,
  previewFrames: 120,
  exportFrames: 300,
  previewEmaMs: 11.24,
  previewMaxMs: 31.5,
  previewOverBudgetFrames: 9,
  tierChanges: 2,
  lastChangeReason: 'thermal',
  memoryWarnings: 1,
};
const CACHE = { entries: 4, validEntries: 3, totalBytes: 12_500_000 };

test('diagnostics show measured EMA/max/over-budget, tier, thermal, cache', () => {
  const lines = diagnosticsLines(DIAG, CACHE).join('\n');
  assert.match(lines, /11\.2 ms avg, 31\.5 ms max, 9 over 16\.7 ms of 120 frames/);
  assert.match(lines, /Preview tier: balanced \(mode auto, canvas 75%, 2 tier changes, last: thermal\)/);
  assert.match(lines, /Thermal: serious/);
  assert.match(lines, /Mask cache: 11\.9 MB · 3 ready of 4 entries/);
  assert.match(lines, /does not by itself prove preview fps/);
  assert.match(diagnosticsSummary(DIAG, CACHE), /11\.2 ms avg · max 31\.5 ms · masks 11\.9 MB/);
  assert.match(diagnosticsShareText(DIAG, CACHE), /measured on device/);
});

test('unmeasured counters say so instead of inventing numbers', () => {
  const zero = { ...DIAG, previewFrames: 0, previewEmaMs: 0, previewMaxMs: 0 };
  assert.match(diagnosticsLines(zero, null).join('\n'), /not measured yet/);
  assert.match(diagnosticsLines(zero, null).join('\n'), /Mask cache: not in this build/);
  assert.match(diagnosticsLines(null, null).join('\n'), /not in this build/);
  assert.match(diagnosticsSummary(null, null), /not in this build/);
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(-1), 'unknown');
});

test('userPlateRefs: user media only, deduped, catalog plates excluded', () => {
  const clips = [
    { background: { kind: 'video', uri: 'file:///a.mp4' } },
    { background: { kind: 'video', uri: 'file:///a.mp4' } },
    { background: { kind: 'poster', uri: 'file:///bundled.jpg', catalogId: 'poster-noir' } },
    { background: { kind: 'photo', uri: 'file:///b.jpg' } },
    { background: { kind: 'solid', color: '#000000' } },
    { background: { kind: 'clip', uri: 'file:///take.mov' } },
    {},
    { background: null },
  ];
  assert.deepEqual(userPlateRefs(clips), [
    { uri: 'file:///a.mp4', kind: 'video', label: 'your background video' },
    { uri: 'file:///b.jpg', kind: 'photo', label: 'your background photo' },
    { uri: 'file:///take.mov', kind: 'clip', label: 'the background clip take' },
  ]);
});

test('isUserPlate: stored form distinguishes user media from catalog', () => {
  assert.equal(isUserPlate({ kind: 'video', uri: 'file:///a.mp4' }), true);
  assert.equal(isUserPlate({ kind: 'photo', uri: 'file:///b.jpg' }), true);
  assert.equal(isUserPlate({ kind: 'poster', uri: 'file:///c.jpg' }), true);
  assert.equal(isUserPlate({ kind: 'poster', uri: 'file:///c.jpg', posterId: 'poster-noir' }), false);
  assert.equal(isUserPlate({ kind: 'location', locationId: 'beach' }), false);
  assert.equal(isUserPlate(null), false);
  assert.equal(isUserPlate(undefined), false);
});

test('thermal watchdog: continuous pause times out, progress resets', () => {
  let step = thermalWatchdogStep(THERMAL_WATCHDOG_IDLE, 'segmenting', 0);
  assert.equal(step.timedOut, false);
  assert.equal(step.state.pausedSinceMs, null);

  step = thermalWatchdogStep(step.state, 'paused-thermal', 1000);
  assert.equal(step.timedOut, false);
  step = thermalWatchdogStep(step.state, 'paused-thermal', 1000 + THERMAL_PAUSE_TIMEOUT_MS - 1);
  assert.equal(step.timedOut, false);
  step = thermalWatchdogStep(step.state, 'paused-thermal', 1000 + THERMAL_PAUSE_TIMEOUT_MS);
  assert.equal(step.timedOut, true);

  // A non-thermal stage resets the clock: intermittent pauses
  // with progress between them never accumulate into a timeout.
  step = thermalWatchdogStep(step.state, 'segmenting', 200_000);
  assert.equal(step.state.pausedSinceMs, null);
  step = thermalWatchdogStep(step.state, 'paused-thermal', 201_000);
  step = thermalWatchdogStep(step.state, 'paused-thermal', 201_000 + THERMAL_PAUSE_TIMEOUT_MS - 1);
  assert.equal(step.timedOut, false);
});
