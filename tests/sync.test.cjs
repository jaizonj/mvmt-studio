/**
 * Node tests for the sync-apply policy (src/lib/takeSync.ts) composed with
 * the shared offset mapping (src/lib/edl.ts).
 * Run with: npm run test:sync
 * Audit context: docs/audits/sync-robustness.md
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { measuredSyncPatch, patchTakeInList } = require('./.build-sync/src/lib/takeSync.js');
const { takeSyncOffsetSeconds, DEFAULT_FPS } = require('./.build-sync/src/lib/edl.js');

const FPS = DEFAULT_FPS;
const measured = (pos, confidence = 0.8) => ({
  status: 'measured',
  songPositionAtFirstFrameSeconds: pos,
  confidence,
});

test('manual calibration: auto patch never carries syncAdjustFrames', () => {
  const patch = measuredSyncPatch({ trackOffsetSeconds: 10, syncSource: 'playerSample' }, measured(10.25));
  assert.ok(patch);
  assert.equal('syncAdjustFrames' in patch, false);
  assert.deepEqual(patch, { syncOffsetSeconds: 0.25, syncSource: 'fileCorrelation', syncConfidence: 0.8 });
});

test('manual calibration survives auto measurement, either landing order', () => {
  const base = [{ id: 't1', trackOffsetSeconds: 10, syncOffsetSeconds: 0.1, syncSource: 'playerSample' }];
  const auto = measuredSyncPatch(base[0], measured(10.25));
  // Nudge first, then the async auto measurement lands.
  let takes = patchTakeInList(base, 't1', { syncAdjustFrames: -3 });
  takes = patchTakeInList(takes, 't1', auto);
  assert.equal(takes[0].syncAdjustFrames, -3);
  assert.equal(takes[0].syncOffsetSeconds, 0.25);
  // Auto first, then nudge.
  takes = patchTakeInList(patchTakeInList(base, 't1', auto), 't1', { syncAdjustFrames: -3 });
  assert.equal(takes[0].syncAdjustFrames, -3);
  assert.equal(takes[0].syncOffsetSeconds, 0.25);
  // And the shared mapping adds both, exactly once each.
  const expected = 0.25 - 3 / FPS;
  assert.ok(Math.abs(takeSyncOffsetSeconds(takes[0], 10, FPS) - expected) < 1e-9);
});

test('precedence: nativeCapture is never overwritten by correlation', () => {
  assert.equal(
    measuredSyncPatch({ trackOffsetSeconds: 0, syncSource: 'nativeCapture' }, measured(0.5, 0.99)),
    null,
  );
});

test('confidence gating: every non-measured status leaves the take alone', () => {
  for (const status of ['noSongInMic', 'lowConfidence', 'outOfWindow', 'error']) {
    assert.equal(
      measuredSyncPatch(
        { trackOffsetSeconds: 0, syncSource: 'playerSample' },
        { status, songPositionAtFirstFrameSeconds: null, confidence: 0.2 },
      ),
      null,
      status,
    );
    // Even if a future native build attached a position to a gated status.
    assert.equal(
      measuredSyncPatch(
        { trackOffsetSeconds: 0, syncSource: 'playerSample' },
        { status, songPositionAtFirstFrameSeconds: 1.5, confidence: 0.99 },
      ),
      null,
      `${status} with position`,
    );
  }
});

test('garbage positions never apply (NaN/Infinity/null)', () => {
  for (const pos of [null, NaN, Infinity, -Infinity]) {
    assert.equal(measuredSyncPatch({ trackOffsetSeconds: 0 }, measured(pos)), null, String(pos));
  }
  assert.equal(measuredSyncPatch({ trackOffsetSeconds: NaN }, measured(1)), null);
});

test('stale confidence is cleared when a measurement carries none', () => {
  const patch = measuredSyncPatch({ trackOffsetSeconds: 0 }, measured(0.5, null));
  assert.equal(patch.syncConfidence, undefined);
  const takes = patchTakeInList([{ id: 't', syncConfidence: 0.9 }], 't', patch);
  assert.equal(takes[0].syncConfidence, undefined);
  // JSON persistence drops the key entirely.
  assert.equal('syncConfidence' in JSON.parse(JSON.stringify(takes[0])), false);
});

test('imported takes: large and negative offsets are legitimate, no sanity bound', () => {
  // Song found 95s into the track for a take anchored at region 0.
  assert.equal(measuredSyncPatch({ trackOffsetSeconds: 0 }, measured(95)).syncOffsetSeconds, 95);
  // JS policy would accept a pre-roll position; the native full-song
  // search is what currently rejects those (see audit doc).
  assert.equal(measuredSyncPatch({ trackOffsetSeconds: 10 }, measured(7)).syncOffsetSeconds, -3);
});

test('patchTakeInList: unknown id is a no-op, other takes untouched', () => {
  const takes = [
    { id: 'a', syncAdjustFrames: 2 },
    { id: 'b', syncAdjustFrames: -1 },
  ];
  const out = patchTakeInList(takes, 'missing', { syncOffsetSeconds: 1 });
  assert.deepEqual(out, takes);
  const out2 = patchTakeInList(takes, 'a', { syncOffsetSeconds: 1 });
  assert.equal(out2[1], takes[1]);
  assert.equal(out2[0].syncAdjustFrames, 2);
});
