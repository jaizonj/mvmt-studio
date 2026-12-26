const assert = require('node:assert/strict');
const test = require('node:test');

const {
  EMPTY_EXPORT_PROGRESS,
  estimateEtaSeconds,
  exportProgressLabel,
  formatEta,
  sanitizeExportStage,
} = require('./.build-export-progress/src/lib/exportProgress.js');

test('stage sanitizer accepts known stages only', () => {
  assert.equal(sanitizeExportStage('rendering'), 'rendering');
  assert.equal(sanitizeExportStage('finishing'), 'finishing');
  assert.equal(sanitizeExportStage('repairing'), 'repairing');
  assert.equal(sanitizeExportStage('preparing'), 'preparing');
  assert.equal(sanitizeExportStage('flattening'), null);
  assert.equal(sanitizeExportStage(undefined), null);
  assert.equal(sanitizeExportStage(3), null);
});

test('eta: null until rate is measurable, then linear', () => {
  assert.equal(estimateEtaSeconds({ progress: 0, elapsedSeconds: 10 }), null);
  assert.equal(estimateEtaSeconds({ progress: 0.02, elapsedSeconds: 10 }), null);
  assert.equal(estimateEtaSeconds({ progress: 0.5, elapsedSeconds: 1 }), null);
  assert.equal(estimateEtaSeconds({ progress: 0.999, elapsedSeconds: 60 }), null);
  // Half done in 30s -> ~30s left.
  assert.equal(estimateEtaSeconds({ progress: 0.5, elapsedSeconds: 30 }), 30);
  // Quarter done in 10s -> ~30s left.
  assert.equal(estimateEtaSeconds({ progress: 0.25, elapsedSeconds: 10 }), 30);
  // Absurdly slow rate caps at 30 minutes.
  assert.equal(estimateEtaSeconds({ progress: 0.03, elapsedSeconds: 3600 }), 1800);
  assert.equal(estimateEtaSeconds({ progress: NaN, elapsedSeconds: 10 }), null);
});

test('eta formatting', () => {
  assert.equal(formatEta(45), '~45s left');
  assert.equal(formatEta(130), '~2m 10s left');
  assert.equal(formatEta(120), '~2m left');
  assert.equal(formatEta(754), '~13m left');
});

test('label: stage + frames + eta, with honest fallbacks', () => {
  assert.equal(exportProgressLabel(EMPTY_EXPORT_PROGRESS), 'Rendering your video…');
  assert.equal(
    exportProgressLabel({
      progress: 0.34,
      stage: 'rendering',
      framesDone: 1240,
      framesTotal: 3600,
      etaSeconds: 45,
    }),
    'Rendering · frame 1,240 / 3,600 · ~45s left',
  );
  assert.equal(
    exportProgressLabel({
      progress: 0.9,
      stage: 'finishing',
      framesDone: 4000, // clamped to total
      framesTotal: 3600,
      etaSeconds: null,
    }),
    'Finishing · frame 3,600 / 3,600',
  );
  assert.equal(
    exportProgressLabel({
      progress: 0.1,
      stage: 'repairing',
      framesDone: null,
      framesTotal: null,
      etaSeconds: null,
    }),
    'Repairing audio',
  );
});
