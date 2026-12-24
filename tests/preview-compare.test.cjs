/**
 * Node tests for Scene-tab before/after compare state
 * (src/lib/previewCompare.ts): chip toggling, hold-over-chip
 * precedence, split clamp, and the export payload strip.
 * Run with: npm run test:preview-compare
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  PREVIEW_COMPARE_OFF,
  clampSplitX,
  effectivePreviewCompare,
  sanitizePreviewCompare,
  stripPreviewCompare,
  togglePreviewCompareChip,
} = require('./.build-preview-compare/src/lib/previewCompare.js');

test('chip tap selects, re-tap clears, split position survives', () => {
  let chip = PREVIEW_COMPARE_OFF;
  chip = togglePreviewCompareChip(chip, 'split');
  assert.deepEqual(chip, { mode: 'split', splitX: 0.5 });
  chip = { mode: 'split', splitX: 0.3 };
  chip = togglePreviewCompareChip(chip, 'matte');
  assert.deepEqual(chip, { mode: 'matte', splitX: 0.3 });
  chip = togglePreviewCompareChip(chip, 'matte');
  assert.deepEqual(chip, { mode: 'off', splitX: 0.3 });
});

test('hold wins over any chip and release returns to it', () => {
  for (const mode of ['off', 'original', 'matte', 'split']) {
    const chip = { mode, splitX: 0.25 };
    assert.deepEqual(effectivePreviewCompare(chip, true), { mode: 'original', splitX: 0.25 });
    assert.deepEqual(effectivePreviewCompare(chip, false), chip);
  }
});

test('splitX clamps inside the frame, garbage falls back to centre', () => {
  assert.equal(clampSplitX(0), 0.02);
  assert.equal(clampSplitX(1), 0.98);
  assert.equal(clampSplitX(0.5), 0.5);
  assert.equal(clampSplitX(Number.NaN), 0.5);
  assert.equal(clampSplitX('left'), 0.5);
  assert.equal(clampSplitX(undefined), 0.5);
});

test('sanitize drops unknown modes, keeps valid state', () => {
  assert.deepEqual(sanitizePreviewCompare(null), PREVIEW_COMPARE_OFF);
  assert.deepEqual(sanitizePreviewCompare({ mode: 'bogus', splitX: 0.4 }), {
    mode: 'off',
    splitX: 0.4,
  });
  assert.deepEqual(sanitizePreviewCompare({ mode: 'matte', splitX: 2 }), {
    mode: 'matte',
    splitX: 0.98,
  });
});

test('export strip removes previewCompare and nothing else', () => {
  const request = {
    clips: [{ uri: 'file:///take.mp4' }],
    canvasWidth: 1080,
    previewCompare: { mode: 'split', splitX: 0.5 },
  };
  const stripped = stripPreviewCompare(request);
  assert.equal('previewCompare' in stripped, false);
  assert.deepEqual(stripped.clips, request.clips);
  assert.equal(stripped.canvasWidth, 1080);
  // Original request object is not mutated.
  assert.deepEqual(request.previewCompare, { mode: 'split', splitX: 0.5 });
});

test('export strip is identity when the field is absent', () => {
  const request = { clips: [] };
  assert.equal(stripPreviewCompare(request), request);
  const explicit = { clips: [], previewCompare: undefined };
  assert.equal(stripPreviewCompare(explicit), explicit);
});
