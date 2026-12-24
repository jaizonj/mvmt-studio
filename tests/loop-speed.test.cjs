const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  LOOP_SPEED_MIN,
  LOOP_SPEED_MAX,
  clampLoopSpeed,
  beatSyncedLoopSpeed,
  loopBeats,
  loopSpeedForPoster,
  loopPhaseSeconds,
} = require('./.build-loop-speed/src/lib/loopSpeed.js');

const near = (a, b) => Math.abs(a - b) < 1e-9;

test('clamp: absent/unusable is undefined (= 1x), range is 0.25..2', () => {
  assert.equal(clampLoopSpeed(undefined), undefined);
  assert.equal(clampLoopSpeed('fast'), undefined);
  assert.equal(clampLoopSpeed(NaN), undefined);
  assert.equal(clampLoopSpeed(0), LOOP_SPEED_MIN);
  assert.equal(clampLoopSpeed(9), LOOP_SPEED_MAX);
  assert.equal(clampLoopSpeed(1.5), 1.5);
});

test('absent speed = 1x; slider speed passes through unquantized', () => {
  assert.equal(loopSpeedForPoster(undefined, 10), 1);
  assert.equal(loopSpeedForPoster({}, 10), 1);
  assert.equal(loopSpeedForPoster({ speed: 0.5 }, 10), 0.5);
  assert.equal(loopSpeedForPoster({ speed: 3 }, 10), 2);
});

test('beat-sync: 10s loop at assumed 120bpm spans whole beats', () => {
  // 10s at 1x = 20 beats exactly — already quantized.
  assert.ok(near(beatSyncedLoopSpeed(1, 10), 1));
  assert.ok(near(loopBeats(beatSyncedLoopSpeed(1, 10), 10), 20));
  // Slider 1.3 -> beats at slider = 20/1.3 = 15.38 -> N=15 ->
  // effective = 20/15 = 1.333...
  const eff = beatSyncedLoopSpeed(1.3, 10);
  assert.ok(near(eff, 20 / 15));
  assert.ok(near(loopBeats(eff, 10), 15));
  // Slider 0.4 -> 50 beats -> effective 0.4 exactly.
  assert.ok(near(beatSyncedLoopSpeed(0.4, 10), 0.4));
  // Every slider value lands on an integer beat count in range.
  for (let s = 0.25; s <= 2.0001; s += 0.05) {
    const e = beatSyncedLoopSpeed(s, 10);
    assert.ok(e >= LOOP_SPEED_MIN - 1e-9 && e <= LOOP_SPEED_MAX + 1e-9, `range ${s}`);
    assert.ok(near(loopBeats(e, 10), Math.round(loopBeats(e, 10))), `integer beats ${s}`);
  }
});

test('beat-sync: supplied bpm and bad inputs', () => {
  // 10s loop, 90bpm, slider 1: beats = 15 -> effective 1.
  assert.ok(near(beatSyncedLoopSpeed(1, 10, 90), 1));
  // 8s loop, 120bpm, slider 1.1: beats at slider = 16/1.1=14.5
  // -> N=15 (round half up) -> effective 16/15.
  assert.ok(near(beatSyncedLoopSpeed(1.1, 8), 16 / 15));
  assert.equal(beatSyncedLoopSpeed(1.5, 0), 1.5);
  assert.equal(beatSyncedLoopSpeed(1.5, 10, 5), 1.5);
  assert.equal(loopSpeedForPoster({ speed: 1.3, beatSync: true }, 10), beatSyncedLoopSpeed(1.3, 10));
});

test('phase: speed scales clock before modulo; wrap is seamless', () => {
  assert.ok(near(loopPhaseSeconds(0, 1, 10), 0));
  assert.ok(near(loopPhaseSeconds(10, 1, 10), 0));
  assert.ok(near(loopPhaseSeconds(25, 1, 10), 5));
  assert.ok(near(loopPhaseSeconds(5, 2, 10), 0)); // wraps at 5s
  assert.ok(near(loopPhaseSeconds(20, 0.25, 10), 5));
  // Continuity across the wrap: just before == near loop end,
  // just after == near 0, no held/black frame in between.
  assert.ok(loopPhaseSeconds(9.99, 1, 10) > 9.9);
  assert.ok(loopPhaseSeconds(10.01, 1, 10) < 0.1);
  assert.equal(loopPhaseSeconds(5, 1, 0), 0);
});

const {
  LOOP_PLATE_BUCKET_FPS,
  posterPlateClockSeconds,
  posterMorphAmountAt,
  posterRunStartSeconds,
} = require('./.build-loop-speed/src/lib/loopSpeed.js');

test('plate bucket: loop plates sample at 30fps, not 10 (masking P1-6)', () => {
  assert.equal(LOOP_PLATE_BUCKET_FPS, 30);
  // Native contract: videoBackgroundFrame buckets the speed-scaled
  // clock at the same 30fps grid (was 0.1s = 10fps plate motion,
  // 2.5fps holds at 0.25x). Pin the formula so it cannot regress
  // to a coarser bucket silently.
  const swift = fs.readFileSync(
    path.join(__dirname, '..', 'modules/mvmt-compositor/ios/Transitions.swift'),
    'utf8',
  );
  assert.ok(
    swift.includes('clockSeconds) * speed * 30'),
    'native bucket is speed-scaled clock at 30fps',
  );
  assert.ok(swift.includes('Double(bucket) / 30'), 'sample time on 30fps grid');
  assert.ok(!swift.includes('* speed * 10'), 'no legacy 10fps bucket');
});

test('plate clock: amount scales effective speed; 0 freezes anchor', () => {
  assert.equal(posterPlateClockSeconds(12, 0), 0); // poster frame
  assert.equal(posterPlateClockSeconds(12, 1), 12); // full clock
  assert.equal(posterPlateClockSeconds(12, 0.5), 6);
  assert.equal(posterPlateClockSeconds(-3, 1), 0);
  assert.equal(posterPlateClockSeconds(12, 2), 12); // clamped
  assert.equal(posterPlateClockSeconds(NaN, 1), 0);
});

test('morph ease: starts at rest (no snap), lands soft, monotonic', () => {
  assert.equal(posterMorphAmountAt(0, 800, 0, 1), 0);
  // First ~60fps frame: near-zero, NOT the old easeOut 0.33 step.
  assert.ok(posterMorphAmountAt(16, 800, 0, 1) < 0.001);
  assert.equal(posterMorphAmountAt(400, 800, 0, 1), 0.5);
  assert.equal(posterMorphAmountAt(800, 800, 0, 1), 1);
  assert.equal(posterMorphAmountAt(900, 800, 0, 1), 1);
  // Off direction mirrors; mid-flight reversal starts from current.
  assert.equal(posterMorphAmountAt(0, 800, 1, 0), 1);
  assert.ok(posterMorphAmountAt(16, 800, 1, 0) > 0.999);
  assert.equal(posterMorphAmountAt(0, 400, 0.5, 1), 0.5);
  let prev = 0;
  for (let ms = 0; ms <= 800; ms += 16) {
    const a = posterMorphAmountAt(ms, 800, 0, 1);
    assert.ok(a >= prev && a - prev < 0.065, `step at ${ms}ms`);
    prev = a;
  }
});

test('poster runs: same poster adjacent blooms once; change restarts', () => {
  // clips at 0,2,4,6,8: A A B B A -> runs start 0,0,4,4,8
  assert.deepEqual(
    posterRunStartSeconds(['A', 'A', 'B', 'B', 'A'], [0, 2, 4, 6, 8]),
    [0, 0, 4, 4, 8],
  );
  // No poster breaks a run; single clip blooms at its own start.
  assert.deepEqual(
    posterRunStartSeconds(['A', null, 'A'], [0, 3, 5]),
    [0, 3, 5],
  );
  assert.deepEqual(posterRunStartSeconds(['A'], [7]), [7]);
  assert.deepEqual(posterRunStartSeconds([], []), []);
});
