/**
 * Node tests for person-mask temporal logic (src/lib/maskTemporal.ts),
 * mirrored natively in PersonMaskEngine.swift.
 * Run with: npm run test:mask-temporal
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MASK_TEMPORAL,
  emaAlpha,
  flowConfidence,
  midpointForwardWeight,
  isMaskSceneCut,
  classifyMaskDropouts,
  combineBidirectional,
  maskSourceTime,
  estimateSamplePhase,
  providerFrameSelection,
} = require('./.build-mask-temporal/src/lib/maskTemporal.js');

test('EMA alpha: still smooths hard, fast trusts current, monotonic', () => {
  assert.equal(emaAlpha(0, true, 0), MASK_TEMPORAL.emaAlphaStill);
  assert.equal(emaAlpha(20, true, 0), MASK_TEMPORAL.emaAlphaFast);
  assert.equal(emaAlpha(200, true, 0), MASK_TEMPORAL.emaAlphaFast);
  let prev = 0;
  for (let mag = 0; mag <= 24; mag += 2) {
    const alpha = emaAlpha(mag, true, 0);
    assert.ok(alpha >= prev && alpha <= 0.85, `alpha at ${mag}px`);
    prev = alpha;
  }
});

test('EMA alpha: missing flow leans current, never still-alpha ghost', () => {
  assert.equal(emaAlpha(0, false, 0), MASK_TEMPORAL.emaAlphaNoFlow);
  assert.ok(emaAlpha(0, false, 0) > emaAlpha(0, true, 0));
});

test('EMA alpha: sustained disagreement suppresses warped ghost', () => {
  assert.equal(emaAlpha(0, true, 0.45), MASK_TEMPORAL.emaAlphaStill);
  assert.ok(emaAlpha(0, true, 0.65) > 0.6);
  assert.equal(emaAlpha(0, true, 1), MASK_TEMPORAL.emaAlphaDisagree);
  // Moderate edge disagreement (boil band) does not boost.
  assert.equal(emaAlpha(5, true, 0.3), emaAlpha(5, true, 0));
});

test('midpoint weight: consistent warp wins where warps disagree', () => {
  assert.equal(midpointForwardWeight(0, 0, 0), 0.5);
  assert.ok(midpointForwardWeight(0, 12, 1) > 0.85);
  assert.ok(midpointForwardWeight(12, 0, 1) < 0.15);
  // Agreement: weight stays near the confidence ratio (value same).
  assert.ok(Math.abs(midpointForwardWeight(0, 3, 0) - 2 / 3) < 0.01);
  assert.equal(midpointForwardWeight(0, 0, 1, false, true), 0);
  assert.equal(midpointForwardWeight(0, 0, 1, true, false), 1);
  assert.equal(midpointForwardWeight(0, 0, 1, false, false), 0.5);
  assert.ok(flowConfidence(0) === 1 && flowConfidence(30) < 0.1);
});

test('scene cut: warped diff, not raw motion, drives reset', () => {
  const base = { prevArea: 0.25, currArea: 0.25, meanFbErrorPx: 1, flowValid: true };
  // Fast dance: warped residual small even though raw masks moved far.
  assert.equal(isMaskSceneCut({ ...base, warpedMeanAbsDiff: 8 }), false);
  assert.equal(isMaskSceneCut({ ...base, warpedMeanAbsDiff: 20 }), false);
  // Disjoint person after a cut.
  assert.equal(isMaskSceneCut({ ...base, warpedMeanAbsDiff: 90 }), true);
  // Entrance: area jump + moderate diff resets (no ghost build-up).
  assert.equal(
    isMaskSceneCut({ ...base, warpedMeanAbsDiff: 18, prevArea: 0.01, currArea: 0.2 }),
    true,
  );
  // Crouch: area change alone, small warped diff, no reset.
  assert.equal(
    isMaskSceneCut({ ...base, warpedMeanAbsDiff: 10, prevArea: 0.25, currArea: 0.13 }),
    false,
  );
  // Flow garbage everywhere + moderate diff = cut; without valid
  // flow the fb signal must not fire.
  assert.equal(
    isMaskSceneCut({ ...base, warpedMeanAbsDiff: 16, meanFbErrorPx: 9 }),
    true,
  );
  assert.equal(
    isMaskSceneCut({ ...base, warpedMeanAbsDiff: 16, meanFbErrorPx: 9, flowValid: false }),
    false,
  );
});

test('dropouts: single, partial and double repaired; real moves kept', () => {
  const single = classifyMaskDropouts([0.25, 0.25, 0.02, 0.25, 0.25]);
  assert.deepEqual(single.dropout, [false, false, true, false, false]);
  assert.equal(single.left[2], 1);
  assert.equal(single.right[2], 3);
  assert.equal(single.effectiveAreas[2], 0.25);

  // Partial dropout (arm/torso hole): old 0.25-ratio rule missed this.
  const partial = classifyMaskDropouts([0.25, 0.11, 0.25]);
  assert.equal(partial.dropout[1], true);

  const double = classifyMaskDropouts([0.25, 0.02, 0.02, 0.25]);
  assert.deepEqual(double.dropout, [false, true, true, false]);
  assert.equal(double.left[2], 0);
  assert.equal(double.right[1], 3);

  // Genuine exit / entrance / sustained crouch are not dropouts.
  assert.deepEqual(classifyMaskDropouts([0.25, 0.25, 0, 0]).dropout, [
    false, false, false, false,
  ]);
  assert.deepEqual(classifyMaskDropouts([0, 0, 0.2, 0.25]).dropout, [
    false, false, false, false,
  ]);
  assert.deepEqual(classifyMaskDropouts([0.25, 0.12, 0.12, 0.12]).dropout, [
    false, false, false, false,
  ]);
  // Held (segmentation failed) always repairs, area is fabricated.
  const held = classifyMaskDropouts([0.25, 0.25, 0.25], [false, true, false]);
  assert.equal(held.dropout[1], true);
  // Distant small person: no reference floor, no repair.
  assert.equal(classifyMaskDropouts([0.008, 0.001, 0.008]).dropout[1], false);
});

test('bidirectional combine: one-sided ghost loses, agreement kept', () => {
  assert.equal(combineBidirectional(255, 0, 0), 0);
  assert.equal(combineBidirectional(0, 255, 10), 10);
  assert.equal(combineBidirectional(200, 210, 205), 205);
  assert.equal(combineBidirectional(128, 128, 0), 128);
});

test('mask time mapping: trim, speed, shuffle, transition windows', () => {
  // Segment at comp 10s, source start 4s (trim+sync folded in).
  const seg = { sourceStartSeconds: 4, segmentCompStartSeconds: 10 };
  assert.equal(maskSourceTime({ ...seg, compositionTimeSeconds: 10, speed: 1 }), 4);
  assert.equal(maskSourceTime({ ...seg, compositionTimeSeconds: 12, speed: 1 }), 6);
  // Slow-mo 0.25x: 4 comp seconds advance 1 source second.
  assert.equal(maskSourceTime({ ...seg, compositionTimeSeconds: 14, speed: 0.25 }), 5);
  // Fast 2x.
  assert.equal(maskSourceTime({ ...seg, compositionTimeSeconds: 11, speed: 2 }), 6);
  // Transition head: incoming clip shown 0.25s before its segment
  // start reads pre-roll source, matching the head track frame.
  assert.equal(maskSourceTime({ ...seg, compositionTimeSeconds: 9.75, speed: 2 }), 3.5);
  // Outgoing extension past segment end continues into source tail.
  assert.equal(maskSourceTime({ ...seg, compositionTimeSeconds: 13, speed: 0.5 }), 5.5);
  // Shuffle repeat of the same source range maps identically.
  const repeat = maskSourceTime({
    sourceStartSeconds: 4,
    segmentCompStartSeconds: 30,
    compositionTimeSeconds: 31,
    speed: 1,
  });
  assert.equal(repeat, 5);
});

test('sample phase: aligned capture untouched, 24fps lead corrected', () => {
  assert.equal(estimateSamplePhase([0, 0, 0], 15), 0);
  assert.equal(estimateSamplePhase([], 15), 0);
  const phase = estimateSamplePhase([0, 0.0167, 0.0333, 0.0083], 15);
  assert.ok(phase > 0.01 && phase <= 0.5 / 15);
  // One wild gap phase cannot drag the correction.
  assert.ok(estimateSamplePhase([5, 0, 0, 0], 15) <= 0.5 / 15);
});

test('provider selection: bracketing, phase, cut snap, clamps', () => {
  const base = { bakedFps: 30, frameCount: 900 };
  assert.deepEqual(providerFrameSelection({ ...base, sourceTimeSeconds: 1 }), {
    lower: 30, upper: 31, fraction: 0, snap: false,
  });
  const mid = providerFrameSelection({ ...base, sourceTimeSeconds: 1.5 / 30 });
  assert.equal(mid.lower, 1);
  assert.ok(Math.abs(mid.fraction - 0.5) < 1e-9);
  // Phase shifts lookup back by the measured sampling lead.
  const phased = providerFrameSelection({
    ...base, sourceTimeSeconds: 1, samplePhaseSeconds: 1 / 30,
  });
  assert.equal(phased.lower, 29);
  // Interval into a cut frame snaps; other intervals dissolve.
  assert.equal(
    providerFrameSelection({ ...base, sourceTimeSeconds: 0.5 / 30, cutFrames: [1] }).snap,
    true,
  );
  assert.equal(
    providerFrameSelection({ ...base, sourceTimeSeconds: 1.5 / 30, cutFrames: [1] }).snap,
    false,
  );
  // Out-of-range source times clamp to the baked sequence ends
  // (transition extension past take end holds the last matte).
  assert.equal(providerFrameSelection({ ...base, sourceTimeSeconds: -3 }).lower, 0);
  const end = providerFrameSelection({ ...base, sourceTimeSeconds: 999 });
  assert.equal(end.lower, 899);
  assert.equal(end.upper, 899);
});
