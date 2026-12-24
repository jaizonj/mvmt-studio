/**
 * Node tests for the 0.1s audio-region (song-part chop) helpers.
 * Run with: npm run test:audioregion
 * (tsc compiles the pure module into tests/.build-audioregion, then
 * node --test runs this file against the compiled JS — same harness
 * pattern as tests/shuffle.test.cjs.)
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  REGION_STEP_SECONDS,
  MIN_REGION_SECONDS,
  quantizeRegionSeconds,
  formatRegionTime,
  clampRegion,
  regionToFrames,
  nudgeRegionEndpoint,
} = require('./.build-audioregion/src/lib/audioRegion.js');

test('constants: 0.1s step, 1s minimum region', () => {
  assert.equal(REGION_STEP_SECONDS, 0.1);
  assert.equal(MIN_REGION_SECONDS, 1);
});

test('quantize: nearest tenth, float-noise-free', () => {
  assert.equal(quantizeRegionSeconds(12.300000000001), 12.3);
  assert.equal(quantizeRegionSeconds(12.34), 12.3);
  assert.equal(quantizeRegionSeconds(12.36), 12.4);
  assert.equal(quantizeRegionSeconds(0.1 + 0.2), 0.3); // 0.30000000000000004
  assert.equal(quantizeRegionSeconds(42), 42); // old whole-second values unchanged
  assert.equal(quantizeRegionSeconds(0), 0);
  // Result is the exact double the decimal literal parses to.
  assert.ok(Object.is(quantizeRegionSeconds(12.300000000001), 12.3));
});

test('quantize: negatives symmetric, -0 normalized, non-finite -> 0', () => {
  assert.equal(quantizeRegionSeconds(-1.26), -1.3);
  assert.equal(quantizeRegionSeconds(-1.24), -1.2);
  assert.ok(Object.is(quantizeRegionSeconds(-0.01), 0));
  assert.ok(Object.is(quantizeRegionSeconds(-0), 0));
  assert.equal(quantizeRegionSeconds(NaN), 0);
  assert.equal(quantizeRegionSeconds(Infinity), 0);
  assert.equal(quantizeRegionSeconds(-Infinity), 0);
});

test('format: m:ss.d tenths readout, quantize-first rounding', () => {
  assert.equal(formatRegionTime(0), '0:00.0');
  assert.equal(formatRegionTime(75.26), '1:15.3');
  assert.equal(formatRegionTime(75.24), '1:15.2');
  assert.equal(formatRegionTime(9.9), '0:09.9');
  assert.equal(formatRegionTime(59.96), '1:00.0'); // rounds up across the minute
  assert.equal(formatRegionTime(187.37), '3:07.4'); // true end reads as nearest tenth
  assert.equal(formatRegionTime(3600), '60:00.0'); // minutes not capped
  assert.equal(formatRegionTime(-5), '0:00.0');
  assert.equal(formatRegionTime(NaN), '0:00.0');
  assert.equal(formatRegionTime(Infinity), '0:00.0');
});

test('clamp: quantizes endpoints and keeps a valid region untouched', () => {
  assert.deepEqual(clampRegion(10.04, 25.06, 180), { startSeconds: 10, endSeconds: 25.1 });
  assert.deepEqual(clampRegion(10.1, 25.2, 180), { startSeconds: 10.1, endSeconds: 25.2 });
  assert.deepEqual(clampRegion(0, 180, 180), { startSeconds: 0, endSeconds: 180 });
});

test('clamp: edges — negative start, past-end end, inverted pair', () => {
  assert.deepEqual(clampRegion(-5, 30, 180), { startSeconds: 0, endSeconds: 30 });
  assert.deepEqual(clampRegion(170, 999, 180), { startSeconds: 170, endSeconds: 180 });
  assert.deepEqual(clampRegion(50, 40, 180), { startSeconds: 50, endSeconds: 51 });
  assert.deepEqual(clampRegion(999, 1000, 180), { startSeconds: 179, endSeconds: 180 });
});

test('clamp: min length — extends end first, pulls start back near track end', () => {
  assert.deepEqual(clampRegion(10, 10.4, 180), { startSeconds: 10, endSeconds: 11 });
  assert.deepEqual(clampRegion(10, 10, 180), { startSeconds: 10, endSeconds: 11 });
  // Too near the end to extend: end pins to true end, start pulls back.
  assert.deepEqual(clampRegion(179.5, 179.9, 180), { startSeconds: 179, endSeconds: 180 });
  assert.deepEqual(clampRegion(0.5, 0.6, 1), { startSeconds: 0, endSeconds: 1 });
});

test('clamp: true end preserved when duration is not a clean tenth', () => {
  // End at/past the true end stays exactly 187.37, never 187.3/187.4.
  assert.deepEqual(clampRegion(10, 187.37, 187.37), { startSeconds: 10, endSeconds: 187.37 });
  assert.deepEqual(clampRegion(10, 999, 187.37), { startSeconds: 10, endSeconds: 187.37 });
  assert.deepEqual(clampRegion(10, 187.36, 187.37), { startSeconds: 10, endSeconds: 187.37 });
  // An end deliberately chosen below the true end stays on-grid.
  assert.deepEqual(clampRegion(10, 187.3, 187.37), { startSeconds: 10, endSeconds: 187.3 });
  // Min-length pull-back against a non-tenth end still yields >= 1s.
  const pulled = clampRegion(186.9, 187.37, 187.37);
  assert.equal(pulled.endSeconds, 187.37);
  assert.ok(pulled.endSeconds - pulled.startSeconds >= MIN_REGION_SECONDS);
  assert.equal(pulled.startSeconds, 186.3);
});

test('clamp: short track -> whole track; invalid duration -> empty', () => {
  assert.deepEqual(clampRegion(0.2, 0.3, 0.37), { startSeconds: 0, endSeconds: 0.37 });
  assert.deepEqual(clampRegion(5, 9, 0.5), { startSeconds: 0, endSeconds: 0.5 });
  assert.deepEqual(clampRegion(10, 20, 0), { startSeconds: 0, endSeconds: 0 });
  assert.deepEqual(clampRegion(10, 20, -3), { startSeconds: 0, endSeconds: 0 });
  assert.deepEqual(clampRegion(10, 20, NaN), { startSeconds: 0, endSeconds: 0 });
  assert.deepEqual(clampRegion(10, 20, Infinity), { startSeconds: 0, endSeconds: 0 });
});

test('clamp: non-finite endpoints repaired sanely', () => {
  assert.deepEqual(clampRegion(NaN, 30, 180), { startSeconds: 0, endSeconds: 30 });
  assert.deepEqual(clampRegion(10, NaN, 180), { startSeconds: 10, endSeconds: 11 });
  assert.deepEqual(clampRegion(10, Infinity, 180), { startSeconds: 10, endSeconds: 180 });
  assert.deepEqual(clampRegion(-Infinity, 30, 180), { startSeconds: 0, endSeconds: 30 });
  assert.deepEqual(clampRegion(Infinity, Infinity, 180), { startSeconds: 179, endSeconds: 180 });
});

test('frames: 0.1s is exactly 3 frames at 30fps, no quantization loss', () => {
  assert.deepEqual(regionToFrames(0, 0.1), { startFrame: 0, endFrame: 3, durationFrames: 3 });
  assert.deepEqual(regionToFrames(12.3, 25.2), { startFrame: 369, endFrame: 756, durationFrames: 387 });
  for (let tenths = 0; tenths <= 1800; tenths++) {
    const seconds = tenths / 10;
    assert.equal(regionToFrames(seconds, seconds).startFrame, tenths * 3);
  }
  // True (non-tenth) end rounds to nearest frame.
  assert.equal(regionToFrames(0, 187.37).endFrame, Math.round(187.37 * 30));
  // Explicit fps + degenerate inputs.
  assert.deepEqual(regionToFrames(1, 2, 60), { startFrame: 60, endFrame: 120, durationFrames: 60 });
  assert.deepEqual(regionToFrames(NaN, -5), { startFrame: 0, endFrame: 0, durationFrames: 0 });
  assert.deepEqual(regionToFrames(20, 10), { startFrame: 600, endFrame: 600, durationFrames: 0 });
  assert.equal(regionToFrames(1, 2, NaN).durationFrames, 30); // fps falls back to 30
});

test('nudge start: steps on grid, stops at 0 and at end - MIN, end never moves', () => {
  const region = { startSeconds: 10, endSeconds: 25 };
  assert.deepEqual(nudgeRegionEndpoint(region, 'start', 0.1, 180), { startSeconds: 10.1, endSeconds: 25 });
  assert.deepEqual(nudgeRegionEndpoint(region, 'start', -1, 180), { startSeconds: 9, endSeconds: 25 });
  assert.deepEqual(
    nudgeRegionEndpoint({ startSeconds: 0, endSeconds: 25 }, 'start', -0.1, 180),
    { startSeconds: 0, endSeconds: 25 },
  );
  assert.deepEqual(nudgeRegionEndpoint(region, 'start', 999, 180), { startSeconds: 24, endSeconds: 25 });
  // Against a non-tenth true end, max start floors to grid (length >= 1 holds).
  const atTrueEnd = nudgeRegionEndpoint({ startSeconds: 180, endSeconds: 187.37 }, 'start', 999, 187.37);
  assert.equal(atTrueEnd.endSeconds, 187.37);
  assert.equal(atTrueEnd.startSeconds, 186.3);
  assert.ok(atTrueEnd.endSeconds - atTrueEnd.startSeconds >= MIN_REGION_SECONDS);
});

test('nudge end: steps on grid, stops at start + MIN and at true end, start never moves', () => {
  const region = { startSeconds: 10, endSeconds: 25 };
  assert.deepEqual(nudgeRegionEndpoint(region, 'end', 0.1, 180), { startSeconds: 10, endSeconds: 25.1 });
  assert.deepEqual(nudgeRegionEndpoint(region, 'end', -999, 180), { startSeconds: 10, endSeconds: 11 });
  assert.deepEqual(nudgeRegionEndpoint(region, 'end', 999, 180), { startSeconds: 10, endSeconds: 180 });
  // Reaching a non-tenth true end pins it exactly; stepping back
  // off it lands on the grid value the readout showed (187.4 -> 187.3).
  assert.deepEqual(
    nudgeRegionEndpoint({ startSeconds: 10, endSeconds: 187.3 }, 'end', 0.1, 187.37),
    { startSeconds: 10, endSeconds: 187.37 },
  );
  assert.deepEqual(
    nudgeRegionEndpoint({ startSeconds: 10, endSeconds: 187.37 }, 'end', -0.1, 187.37),
    { startSeconds: 10, endSeconds: 187.3 },
  );
  assert.deepEqual(
    nudgeRegionEndpoint({ startSeconds: 10, endSeconds: 187.37 }, 'end', 0.1, 187.37),
    { startSeconds: 10, endSeconds: 187.37 },
  );
});

test('nudge: sub-MIN legacy region — nudged endpoint pins at other ∓ MIN, other never moves', () => {
  // QA P2 repro: clamp-first repair used to extend the END
  // ({14.5, 15} start +1 -> {14.5, 15.5}). The start now stops at
  // end - MIN and the end is untouched.
  assert.deepEqual(
    nudgeRegionEndpoint({ startSeconds: 14.5, endSeconds: 15 }, 'start', 1, 180),
    { startSeconds: 14, endSeconds: 15 },
  );
  // Symmetric: end pins at start + MIN, start untouched.
  assert.deepEqual(
    nudgeRegionEndpoint({ startSeconds: 14.5, endSeconds: 15 }, 'end', -1, 180),
    { startSeconds: 14.5, endSeconds: 15.5 },
  );
  // Nudging AWAY from the other endpoint just steps normally.
  assert.deepEqual(
    nudgeRegionEndpoint({ startSeconds: 14.5, endSeconds: 15 }, 'start', -1, 180),
    { startSeconds: 13.5, endSeconds: 15 },
  );
  assert.deepEqual(
    nudgeRegionEndpoint({ startSeconds: 14.5, endSeconds: 15 }, 'end', 1, 180),
    { startSeconds: 14.5, endSeconds: 16 },
  );
  // Sub-MIN against the track end: end caps at the true end
  // (never past it), start untouched — length stays sub-MIN
  // because no fix exists without moving the start.
  assert.deepEqual(
    nudgeRegionEndpoint({ startSeconds: 179.5, endSeconds: 179.9 }, 'end', -1, 180),
    { startSeconds: 179.5, endSeconds: 180 },
  );
});

test('nudge: sub-step/non-finite delta is a no-op; stale off-grid region clamps first', () => {
  const region = { startSeconds: 10, endSeconds: 25 };
  assert.deepEqual(nudgeRegionEndpoint(region, 'start', 0.04, 180), region);
  assert.deepEqual(nudgeRegionEndpoint(region, 'end', NaN, 180), region);
  assert.deepEqual(nudgeRegionEndpoint(region, 'end', 0, 180), region);
  // Old project stored at 42.37: nudge lands on-grid.
  assert.deepEqual(
    nudgeRegionEndpoint({ startSeconds: 42.37, endSeconds: 60 }, 'start', 0.1, 180),
    { startSeconds: 42.5, endSeconds: 60 },
  );
  // Short/invalid track: whole-track / empty, matching clampRegion.
  assert.deepEqual(
    nudgeRegionEndpoint({ startSeconds: 0, endSeconds: 0.37 }, 'end', -0.1, 0.37),
    { startSeconds: 0, endSeconds: 0.37 },
  );
  assert.deepEqual(nudgeRegionEndpoint(region, 'start', 0.1, NaN), { startSeconds: 0, endSeconds: 0 });
});
