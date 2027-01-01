/**
 * Node tests for the shuffle → EDL bridge (src/lib/shuffleEdl.ts) and
 * the canonical EDL contract it targets (src/lib/edl.ts).
 * Run with: npm run test:edl
 * (tsc compiles the pure modules into tests/.build-edl, then node --test
 * runs this file against the compiled JS.)
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

// persistence.ts (autoBase / legacy hydration tests below) pulls
// expo-file-system + backgrounds.ts, which pulls expo-asset /
// expo-image-picker / ./media — stub the native leaves exactly
// like tests/take-effects.test.cjs; the sanitiser is pure.
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'expo-asset') return { Asset: { fromModule: () => ({}) } };
  if (request === 'expo-image-picker') return {};
  if (request === 'expo-file-system') {
    class StubPath {}
    return { Directory: StubPath, File: StubPath, Paths: { document: '/tmp' } };
  }
  if (request === './media' || request.endsWith('/media')) {
    return { persistBackgroundFile: async (uri) => uri };
  }
  if (/\.(jpg|jpeg|png|mp4|mov)$/.test(request)) return 1;
  return originalLoad.apply(this, arguments);
};

// The test:edl script compiles shuffleEdl + editModes only, so
// persistence.js is absent from .build-edl on a fresh checkout.
// Compile it (same tsc flags as the script) when missing or
// older than its source; adding src/lib/persistence.ts to the
// script's compile list makes this a no-op.
const persistenceJs = path.join(__dirname, '.build-edl/src/lib/persistence.js');
const persistenceTs = path.join(__dirname, '../src/lib/persistence.ts');
if (
  !fs.existsSync(persistenceJs) ||
  fs.statSync(persistenceJs).mtimeMs < fs.statSync(persistenceTs).mtimeMs
) {
  require('node:child_process').execFileSync(
    path.join(__dirname, '../node_modules/.bin/tsc'),
    [
      '--ignoreConfig', 'src/lib/persistence.ts',
      '--outDir', 'tests/.build-edl', '--rootDir', '.',
      '--module', 'commonjs', '--target', 'ES2022', '--skipLibCheck',
    ],
    { cwd: path.join(__dirname, '..'), stdio: 'inherit' },
  );
}
const { sanitizePersistedProjects } = require('./.build-edl/src/lib/persistence.js');
const { buildEdlFromShuffle, buildEdlFromSingleTake, validateAgainstAssets, sequenceKey } = require('./.build-edl/src/lib/shuffleEdl.js');
const { buildSections } = require('./.build-edl/src/lib/analysis.js');
const {
  REPEAT_MODE,
  STUTTER_MODE,
  applyFastCuts,
  applyFastSlowFast,
  applyRepeat,
  repeatTargetSegmentId,
  repeatClippedFrames,
  clipEdlToFrames,
} = require('./.build-edl/src/lib/editModes.js');
const {
  sourceFrameForTimelineFrame,
  sourceFrameForSegmentFrame,
  takeSyncOffsetSeconds,
  secondsToFrames,
  framesToSeconds,
  canvasForTakes,
  layoutSegments,
  reanchorSegments,
  validateEdl,
  emptyEdl,
  segmentSpeed,
  segmentTimelineDurationFrames,
  segmentAtFrame,
  edlToCompositeRequest,
  sanitizeTransitionIn,
  resolvedTransitionKind,
  transitionWindows,
  nearestBeatFrame,
  DEFAULT_TRANSITION_DURATION_FRAMES,
  DEFAULT_FPS,
} = require('./.build-edl/src/lib/edl.js');

const FPS = DEFAULT_FPS; // 30
const REGION_SECONDS = 15;
const REGION_FRAMES = REGION_SECONDS * FPS; // 450

/** Three takes recorded over a region starting at `regionStart` (absolute track time). */
function makeTakes(regionStart = 0) {
  return [
    { id: 'calm', energy: 0.15, trackOffsetSeconds: regionStart, durationSeconds: REGION_SECONDS },
    { id: 'mid', energy: 0.5, trackOffsetSeconds: regionStart, durationSeconds: REGION_SECONDS },
    { id: 'wild', energy: 0.9, trackOffsetSeconds: regionStart, durationSeconds: REGION_SECONDS },
  ];
}

/** Phrase-length sections (4s @120bpm) over 15s starting at `regionStart`, like the app's sampled sections. */
function makeSections(regionStart = 0) {
  return buildSections(REGION_SECONDS, 120, regionStart);
}

function build(overrides = {}) {
  return buildEdlFromShuffle({
    sections: makeSections(0),
    takes: makeTakes(0),
    frequency: 'normal',
    seed: 42,
    regionStartSeconds: 0,
    audioUri: 'file:///track.mp3',
    ...overrides,
  });
}

function assertGapless(edl, expectedTotalFrames) {
  let cursor = 0;
  for (const segment of edl.segments) {
    assert.equal(segment.timelineStartFrame, cursor, `segment ${segment.id} must start where the previous ended`);
    assert.ok(segment.durationFrames > 0, `segment ${segment.id} must have positive duration`);
    // The cursor advances by TIMELINE length — a slowed segment
    // occupies more frames than its source (identical at 1x).
    cursor += segmentTimelineDurationFrames(segment);
  }
  assert.equal(edl.totalFrames, cursor, 'totalFrames must be the sum of segment timeline durations');
  if (expectedTotalFrames !== undefined) {
    assert.equal(edl.totalFrames, expectedTotalFrames);
  }
}

test('determinism: same seed reproduces the identical EDL byte-for-byte', () => {
  const a = build();
  const b = build();
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.ok(a.shuffleInfo);
  assert.equal(a.shuffleInfo.candidatesEvaluated, 32);
  assert.deepEqual(a.shuffleInfo.takeSequence, a.edl.segments.map((s) => s.takeId));

  const other = build({ seed: 1337 });
  assert.notEqual(sequenceKey(other.edl), sequenceKey(a.edl), 'a different seed should produce a different edit');
});

test('gapless coverage: every frequency covers the whole region, contiguously', () => {
  for (const frequency of ['chill', 'normal', 'fast', 'rapid']) {
    const { edl, shuffleInfo } = build({ frequency });
    assert.ok(shuffleInfo, `${frequency}: shuffle should succeed`);
    assert.ok(edl.segments.length > 0, `${frequency}: segments expected`);
    assertGapless(edl, REGION_FRAMES);
    assert.equal(edl.fps, FPS);
    assert.equal(edl.canvas.width, 1080);
    assert.equal(edl.canvas.height, 1920);
    assert.equal(edl.audio.uri, 'file:///track.mp3');
    assert.equal(edl.audio.regionStartFrame, 0);
    assert.equal(edl.audio.volume, 1);
    for (const segment of edl.segments) {
      assert.ok(segment.sourceStartFrame >= 0, `${frequency}/${segment.id}: source start clamped at 0`);
    }
  }
});

test('region offset: timeline is region-relative, audio keeps the absolute region start', () => {
  const { edl } = build({
    sections: makeSections(10),
    takes: makeTakes(10),
    regionStartSeconds: 10,
  });
  assertGapless(edl, REGION_FRAMES);
  assert.equal(edl.audio.regionStartFrame, secondsToFrames(10, FPS));
  // Takes began exactly at the region start with no measured error, so
  // the first segment's footage starts at the take's frame 0.
  assert.equal(edl.segments[0].timelineStartFrame, 0);
  assert.equal(edl.segments[0].sourceStartFrame, 0);
});

test('source mapping: every segment follows the shared timeline→source formula', () => {
  const takes = makeTakes(0);
  takes[1].syncOffsetSeconds = 0.5; // 'mid' measured half a second late
  const { edl } = build({ takes });
  const byId = new Map(takes.map((t) => [t.id, t]));
  for (const segment of edl.segments) {
    const take = byId.get(segment.takeId);
    const offset = takeSyncOffsetSeconds(take, 0, FPS);
    const expected = Math.max(0, sourceFrameForTimelineFrame(segment.timelineStartFrame, offset, FPS));
    assert.equal(segment.sourceStartFrame, expected, `segment ${segment.id} (${segment.takeId})`);
  }
});

test('source mapping: a measured sync offset shifts only that take, by exactly offset×fps frames', () => {
  const base = build();
  const shiftedTakes = makeTakes(0);
  shiftedTakes[1].syncOffsetSeconds = 0.5; // 'mid'
  const shifted = build({ takes: shiftedTakes });

  // Sync metadata must not change WHICH takes the shuffle picks.
  assert.equal(sequenceKey(shifted.edl), sequenceKey(base.edl));
  assert.equal(shifted.edl.segments.length, base.edl.segments.length);
  shifted.edl.segments.forEach((segment, i) => {
    const before = base.edl.segments[i];
    assert.equal(segment.timelineStartFrame, before.timelineStartFrame);
    assert.equal(segment.durationFrames, before.durationFrames);
    if (segment.takeId === 'mid') {
      assert.equal(segment.sourceStartFrame, Math.max(0, before.sourceStartFrame - 15), 'mid shifts 0.5s×30fps earlier');
    } else {
      assert.equal(segment.sourceStartFrame, before.sourceStartFrame, 'other takes are untouched');
    }
  });
});

test('validation: honest durations pass unchanged; short takes clamp, unknown takes drop', () => {
  const { edl } = build();

  const honest = validateAgainstAssets(edl, makeTakes(0), FPS);
  assert.equal(honest.ok, true);
  assert.deepEqual(honest.errors, []);
  assert.deepEqual(honest.edl.segments, edl.segments);

  // 'mid' only really has 2s of footage: its source ranges must clamp
  // to 60 frames, with errors reported and the edit kept gapless.
  const short = validateAgainstAssets(
    edl,
    makeTakes(0).map((t) => (t.id === 'mid' ? { ...t, durationSeconds: 2 } : t)),
    FPS,
  );
  assert.equal(short.ok, false);
  assert.ok(short.errors.length > 0);
  assertGapless(short.edl);
  for (const segment of short.edl.segments) {
    if (segment.takeId === 'mid') {
      assert.ok(segment.sourceStartFrame + segment.durationFrames <= 2 * FPS, 'mid range inside its real 2s');
    }
  }

  // A take missing from the measures is dropped, never passed through.
  const unknown = validateAgainstAssets(edl, makeTakes(0).filter((t) => t.id !== 'wild'), FPS);
  assert.equal(unknown.ok, false);
  assert.ok(unknown.errors.some((e) => e.includes('wild')));
  assert.ok(unknown.edl.segments.every((s) => s.takeId !== 'wild'));
  assertGapless(unknown.edl);

  // Zero known duration = zero usable footage.
  const zero = validateAgainstAssets(
    edl,
    makeTakes(0).map((t) => (t.id === 'mid' ? { ...t, durationSeconds: undefined } : t)),
    FPS,
  );
  assert.equal(zero.ok, false);
  assert.ok(zero.edl.segments.every((s) => s.takeId !== 'mid'));
  assertGapless(zero.edl);
});

test('frequency sanity: faster frequencies cut more over the same 15s', () => {
  const counts = {};
  for (const frequency of ['chill', 'normal', 'fast', 'rapid']) {
    counts[frequency] = build({ frequency }).edl.segments.length;
  }
  assert.ok(counts.rapid > counts.fast, JSON.stringify(counts));
  assert.ok(counts.fast > counts.normal, JSON.stringify(counts));
  assert.ok(counts.normal > counts.chill, JSON.stringify(counts));
  assert.ok(counts.rapid >= 15, `rapid should cut almost every beat, got ${counts.rapid}`);
});

test('no adjacent repeats beyond chance at rapid across seeds', () => {
  let same = 0;
  let pairs = 0;
  for (let seed = 1; seed <= 8; seed++) {
    const { edl } = build({ frequency: 'rapid', seed });
    for (let i = 1; i < edl.segments.length; i++) {
      pairs += 1;
      if (edl.segments[i].takeId === edl.segments[i - 1].takeId) same += 1;
    }
  }
  assert.ok(pairs > 100, `expected a large sample of cut pairs, got ${pairs}`);
  assert.ok(same / pairs < 0.2, `adjacent same-take rate ${same}/${pairs} is too high`);
});

test('novelty: feeding the previous sequence back produces a different edit', () => {
  const first = build();
  const second = build({ previousSequence: first.shuffleInfo.takeSequence });
  assert.ok(second.shuffleInfo);
  assert.equal(second.shuffleInfo.isRepeatOfPrevious, false);
  assert.notEqual(sequenceKey(second.edl), sequenceKey(first.edl));
});

test('degenerate inputs: fewer than 2 takes yields an empty EDL and null info', () => {
  const { edl, shuffleInfo } = build({ takes: makeTakes(0).slice(0, 1) });
  assert.equal(shuffleInfo, null);
  assert.deepEqual(edl.segments, []);
  assert.equal(edl.totalFrames, 0);
  assert.equal(edl.audio.uri, 'file:///track.mp3');
});

test('fallback: with no sampled sections, the grid is built from take durations', () => {
  const { edl, shuffleInfo } = build({ sections: [] });
  assert.ok(shuffleInfo);
  assertGapless(edl, REGION_FRAMES);
});

// ---------------------------------------------------------------------
// Sync fix (2026-11-09): ONE shared offset (takeSyncOffsetSeconds),
// drift exclusion, manual frame calibration, legacy safety.
// ---------------------------------------------------------------------

const near = (a, b) => Math.abs(a - b) < 1e-9;

test('shared offset: takeSyncOffsetSeconds composes window + measured + calibration', () => {
  // Window position relative to the region start is the base.
  assert.equal(takeSyncOffsetSeconds({ trackOffsetSeconds: 10 }, 4, FPS), 6);
  // The measured capture error adds directly (positive = started late).
  assert.equal(takeSyncOffsetSeconds({ trackOffsetSeconds: 10, syncOffsetSeconds: 0.5 }, 4, FPS), 6.5);
  // Manual calibration adds in whole frames: +3 frames @30fps = +0.1s.
  assert.ok(near(takeSyncOffsetSeconds({ trackOffsetSeconds: 10, syncAdjustFrames: 3 }, 4, FPS), 6.1));
  assert.ok(near(takeSyncOffsetSeconds({ trackOffsetSeconds: 10, syncAdjustFrames: -3 }, 4, FPS), 5.9));
  // All three terms compose.
  assert.ok(
    near(
      takeSyncOffsetSeconds({ trackOffsetSeconds: 10, syncOffsetSeconds: 0.5, syncAdjustFrames: 3 }, 4, FPS),
      6.6,
    ),
  );
  // Undefined sync fields are exactly zero — the pre-fix formula.
  assert.equal(takeSyncOffsetSeconds({ trackOffsetSeconds: 7 }, 2, FPS), 7 - 2);
});

test('alignment: takes with different capture-start delays point at the same song positions', () => {
  // Direct mapping at one timeline frame (10s into the region): the
  // take that started capturing 0.5s later must be read 15 frames
  // earlier in its file, so both files show the SAME song moment.
  const F = 300;
  const punctual = { trackOffsetSeconds: 0, syncOffsetSeconds: 0.2 };
  const delayed = { trackOffsetSeconds: 0, syncOffsetSeconds: 0.7 };
  const sPunctual = sourceFrameForTimelineFrame(F, takeSyncOffsetSeconds(punctual, 0, FPS), FPS);
  const sDelayed = sourceFrameForTimelineFrame(F, takeSyncOffsetSeconds(delayed, 0, FPS), FPS);
  assert.equal(sPunctual - sDelayed, 15);
  // Recovered song position = file time + when capture actually began.
  const songOf = (take, sourceFrame) =>
    framesToSeconds(sourceFrame, FPS) + take.trackOffsetSeconds + (take.syncOffsetSeconds ?? 0);
  assert.equal(songOf(punctual, sPunctual), framesToSeconds(F, FPS));
  assert.equal(songOf(delayed, sDelayed), framesToSeconds(F, FPS));

  // End to end through the bridge: every (unclamped) segment of every
  // take satisfies the same identity against its timeline position.
  const takes = makeTakes(0);
  takes[0].syncOffsetSeconds = 0.2;
  takes[1].syncOffsetSeconds = 0.7;
  takes[2].syncOffsetSeconds = -0.1; // captured slightly early
  const { edl } = build({ takes });
  const byId = new Map(takes.map((t) => [t.id, t]));
  let checked = 0;
  for (const segment of edl.segments) {
    if (segment.sourceStartFrame === 0) continue; // clamped: not enough footage before the window
    const take = byId.get(segment.takeId);
    assert.ok(
      near(songOf(take, segment.sourceStartFrame), framesToSeconds(segment.timelineStartFrame, FPS)),
      `segment ${segment.id} (${segment.takeId}) must show the song at its timeline position`,
    );
    checked += 1;
  }
  assert.ok(checked >= 3, `expected several segments to verify, got ${checked}`);
});

test('drift invariance: syncDriftSeconds never enters the mapping', () => {
  // Audit verdict (2026-11-09): the stored drift figure is dominated
  // by capture-start latency, not clock drift — so wildly different
  // drift values must produce byte-identical edits.
  const driftPlusMinus = makeTakes(0).map((t, i) => ({ ...t, syncDriftSeconds: i === 0 ? 5 : -5 }));
  const driftHuge = makeTakes(0).map((t) => ({ ...t, syncDriftSeconds: 123.456 }));
  const plain = build();
  assert.equal(JSON.stringify(build({ takes: driftPlusMinus }).edl), JSON.stringify(plain.edl));
  assert.equal(JSON.stringify(build({ takes: driftHuge }).edl), JSON.stringify(plain.edl));
});

test('calibration: syncAdjustFrames shifts the source by whole frames, honoured on every shuffle', () => {
  // Sign, per the formula: the adjustment ADDS to the offset, and the
  // offset is SUBTRACTED from the timeline frame — so +3 frames of
  // calibration reads the footage 3 frames EARLIER in the file.
  const F = 300;
  const unadjusted = sourceFrameForTimelineFrame(
    F,
    takeSyncOffsetSeconds({ trackOffsetSeconds: 0 }, 0, FPS),
    FPS,
  );
  const adjusted = sourceFrameForTimelineFrame(
    F,
    takeSyncOffsetSeconds({ trackOffsetSeconds: 0, syncAdjustFrames: 3 }, 0, FPS),
    FPS,
  );
  assert.equal(adjusted, unadjusted - 3);

  // End to end: only the calibrated take's segments move, by exactly
  // −3 frames (clamped at 0); take selection is unchanged.
  const base = build();
  const calTakes = makeTakes(0);
  calTakes[1].syncAdjustFrames = 3; // 'mid'
  const cal = build({ takes: calTakes });
  assert.equal(sequenceKey(cal.edl), sequenceKey(base.edl));
  cal.edl.segments.forEach((segment, i) => {
    const before = base.edl.segments[i];
    if (segment.takeId === 'mid') {
      assert.equal(segment.sourceStartFrame, Math.max(0, before.sourceStartFrame - 3));
    } else {
      assert.equal(segment.sourceStartFrame, before.sourceStartFrame);
    }
  });

  // Re-shuffling with other seeds must not mutate the input takes,
  // and the calibration is honoured in every resulting edit.
  const snapshot = JSON.stringify(calTakes);
  let midChecked = 0;
  for (const seed of [7, 99]) {
    const { edl } = build({ takes: calTakes, seed });
    for (const segment of edl.segments) {
      if (segment.takeId !== 'mid') continue;
      const expected = Math.max(
        0,
        sourceFrameForTimelineFrame(
          segment.timelineStartFrame,
          takeSyncOffsetSeconds(calTakes[1], 0, FPS),
          FPS,
        ),
      );
      assert.equal(segment.sourceStartFrame, expected);
      midChecked += 1;
    }
  }
  assert.ok(midChecked > 0, 'expected at least one mid segment across the re-shuffles');
  assert.equal(JSON.stringify(calTakes), snapshot, 'the bridge must not mutate its input takes');
});

test('legacy safety: takes with no sync metadata build and validate exactly as before', () => {
  // The default fixture carries NO sync fields at all (pre-measurement
  // takes): the offset collapses to trackOffset − regionStart.
  const { edl, shuffleInfo } = build({
    sections: makeSections(10),
    takes: makeTakes(10),
    regionStartSeconds: 10,
  });
  assert.ok(shuffleInfo);
  assert.equal(edl.segments[0].sourceStartFrame, 0);
  const validated = validateAgainstAssets(edl, makeTakes(10), FPS);
  assert.equal(validated.ok, true);
  assert.deepEqual(validated.errors, []);
});

test('persistence: sync fields survive the project JSON round-trip', () => {
  // src/lib/persistence.ts serialises the whole project state with
  // JSON.stringify and restores it with JSON.parse (no field picking),
  // so a plain JSON round-trip of a Take fixture is the honest
  // headless proxy for the app-restart check.
  const take = {
    id: 'take-1',
    trackOffsetSeconds: 3.25,
    syncOffsetSeconds: 0.42,
    syncAdjustFrames: -2,
    syncSource: 'fileCorrelation',
    syncConfidence: 0.87,
    syncDriftSeconds: 0.03,
  };
  const revived = JSON.parse(JSON.stringify({ id: 'project-1', takes: [take] })).takes[0];
  assert.deepEqual(revived, take);
  // The revived take drives the shared offset identically.
  assert.equal(takeSyncOffsetSeconds(revived, 1, FPS), takeSyncOffsetSeconds(take, 1, FPS));
});

// ---------------------------------------------------------------------
// Clip speed (Edit Modes Stage 1, 2026-11-12): per-segment playback
// rate — video-only, the song stays 1x. Source ranges never change;
// only the timeline length and the composition mapping stretch.
// ---------------------------------------------------------------------

test('speed: timeline duration is source / speed, laid out gapless', () => {
  const laid = layoutSegments(
    [
      { id: 'seg-1', takeId: 'calm', sourceStartFrame: 0, durationFrames: 90, speed: 0.5 },
      { id: 'seg-2', takeId: 'mid', sourceStartFrame: 0, durationFrames: 90, speed: 2 },
      { id: 'seg-3', takeId: 'wild', sourceStartFrame: 0, durationFrames: 90 },
    ],
    emptyEdl(FPS),
  );
  // 90 source frames at 0.5x = 180 timeline frames; at 2x = 45; at 1x = 90.
  assert.equal(segmentTimelineDurationFrames(laid.segments[0]), 180);
  assert.equal(segmentTimelineDurationFrames(laid.segments[1]), 45);
  assert.equal(segmentTimelineDurationFrames(laid.segments[2]), 90);
  assert.deepEqual(
    laid.segments.map((s) => s.timelineStartFrame),
    [0, 180, 225],
  );
  assert.equal(laid.totalFrames, 315);
  assertGapless(laid, 315);
  assert.equal(segmentAtFrame(laid, 179)?.id, 'seg-1');
  assert.equal(segmentAtFrame(laid, 180)?.id, 'seg-2');
  assert.equal(segmentAtFrame(laid, 224)?.id, 'seg-2');
  assert.equal(segmentAtFrame(laid, 225)?.id, 'seg-3');
  assert.equal(segmentAtFrame(laid, 315), null);
});

test('speed: sanitisation — missing, invalid and out-of-range speeds read as 1x-bounded', () => {
  assert.equal(segmentSpeed({}), 1);
  assert.equal(segmentSpeed({ speed: undefined }), 1);
  assert.equal(segmentSpeed({ speed: 0 }), 1);
  assert.equal(segmentSpeed({ speed: -1 }), 1);
  assert.equal(segmentSpeed({ speed: NaN }), 1);
  assert.equal(segmentSpeed({ speed: 0.1 }), 0.25);
  assert.equal(segmentSpeed({ speed: 5 }), 2);
  assert.equal(segmentSpeed({ speed: 0.5 }), 0.5);
  assert.equal(segmentSpeed({ speed: 2 }), 2);
});

test('speed: source mapping inside a segment advances at the segment speed', () => {
  const seg = {
    id: 'seg-1',
    takeId: 'calm',
    timelineStartFrame: 100,
    sourceStartFrame: 50,
    durationFrames: 60,
    speed: 0.5,
  };
  assert.equal(sourceFrameForSegmentFrame(seg, 100), 50);
  assert.equal(sourceFrameForSegmentFrame(seg, 120), 60); // 20 timeline frames × 0.5
  assert.equal(sourceFrameForSegmentFrame({ ...seg, speed: 2 }, 110), 70);
  assert.equal(sourceFrameForSegmentFrame({ ...seg, speed: undefined }, 110), 60);
});

test('speed: validation clamps source ranges and keeps the speed', () => {
  const raw = layoutSegments(
    [
      { id: 'seg-1', takeId: 'calm', sourceStartFrame: 0, durationFrames: 90, speed: 0.5 },
      { id: 'seg-2', takeId: 'mid', sourceStartFrame: 400, durationFrames: 90, speed: 2 },
    ],
    emptyEdl(FPS),
  );
  // 'mid' only has 450 frames of footage: its range [400, 490)
  // clamps to [400, 450) — and both speeds survive the clamp.
  const validated = validateEdl(raw, [
    { takeId: 'calm', durationFrames: 450 },
    { takeId: 'mid', durationFrames: 450 },
  ]);
  assert.equal(validated.ok, false);
  assert.equal(validated.edl.segments[0].speed, 0.5);
  assert.equal(validated.edl.segments[1].speed, 2);
  assert.equal(validated.edl.segments[1].durationFrames, 50);
  // Timeline: 90/0.5 = 180, then 50/2 = 25 → gapless at 0, 180, total 205.
  assert.deepEqual(
    validated.edl.segments.map((s) => s.timelineStartFrame),
    [0, 180],
  );
  assert.equal(validated.edl.totalFrames, 205);
  assertGapless(validated.edl, 205);
});

test('speed: export request carries the rate; source range and song are untouched', () => {
  const raw = layoutSegments(
    [
      { id: 'seg-1', takeId: 'calm', sourceStartFrame: 0, durationFrames: 90, speed: 0.5 },
      { id: 'seg-2', takeId: 'mid', sourceStartFrame: 90, durationFrames: 90, speed: 2 },
    ],
    { ...emptyEdl(FPS), audio: { uri: 'file:///track.mp3', regionStartFrame: 0, volume: 1 } },
  );
  const request = edlToCompositeRequest(raw, (id) => `file:///${id}.mp4`);
  assert.equal(request.clips[0].speed, 0.5);
  assert.equal(request.clips[1].speed, 2);
  // Source ranges are the un-retimed source: 3s each starting at 0s / 3s.
  assert.equal(request.clips[0].startSeconds, 0);
  assert.equal(request.clips[0].durationSeconds, 3);
  assert.equal(request.clips[1].startSeconds, 3);
  assert.equal(request.clips[1].durationSeconds, 3);
  // The song rides 1x over the whole (now longer) cut: 6s of source
  // at 0.5x + 1.5s at 2x = 7.5s of timeline.
  assert.equal(request.audioUri, 'file:///track.mp3');
  assert.equal(request.audioStartSeconds, 0);
  assert.equal(raw.totalFrames, 225); // 180 + 45
});

test('speed: survives the project JSON round-trip', () => {
  const seg = {
    id: 'seg-1',
    takeId: 'calm',
    timelineStartFrame: 0,
    sourceStartFrame: 0,
    durationFrames: 90,
    speed: 0.5,
  };
  const revived = JSON.parse(JSON.stringify(seg));
  assert.equal(segmentSpeed(revived), 0.5);
  assert.equal(segmentTimelineDurationFrames(revived), 180);
});

// ---------------------------------------------------------------------
// Single-take passthrough (2026-11-12): one take can't shuffle, but
// it IS the cut — one segment over the region.
// ---------------------------------------------------------------------

test('single take: one take over the region builds a valid one-segment cut', () => {
  const take = makeTakes(0)[0]; // 'calm', 15s, window at region start
  const edl = buildEdlFromSingleTake({
    take,
    regionStartSeconds: 0,
    regionLengthSeconds: REGION_SECONDS,
    audioUri: 'file:///track.mp3',
  });
  assert.equal(edl.segments.length, 1);
  assert.equal(edl.segments[0].takeId, 'calm');
  assert.equal(edl.segments[0].timelineStartFrame, 0);
  assert.equal(edl.segments[0].sourceStartFrame, 0);
  assert.equal(edl.segments[0].durationFrames, REGION_FRAMES);
  assert.equal(edl.totalFrames, REGION_FRAMES);
  assert.equal(edl.audio.uri, 'file:///track.mp3');
  assert.equal(edl.audio.regionStartFrame, 0);
  // It validates clean against the take's real duration.
  assert.equal(validateAgainstAssets(edl, makeTakes(0), FPS).ok, true);
});

test('single take: clips to the region when the take is longer; clips to the take when it is shorter', () => {
  const long = buildEdlFromSingleTake({
    take: { ...makeTakes(0)[0], durationSeconds: 60 },
    regionStartSeconds: 0,
    regionLengthSeconds: REGION_SECONDS,
    audioUri: null,
  });
  assert.equal(long.segments[0].durationFrames, REGION_FRAMES);

  const short = buildEdlFromSingleTake({
    take: { ...makeTakes(0)[0], durationSeconds: 10 },
    regionStartSeconds: 0,
    regionLengthSeconds: REGION_SECONDS,
    audioUri: null,
  });
  assert.equal(short.segments[0].durationFrames, 10 * FPS);
  assert.equal(short.totalFrames, 10 * FPS);

  // No usable duration = no cut (the editor's handler reports it).
  const empty = buildEdlFromSingleTake({
    take: { id: 'x', trackOffsetSeconds: 0 },
    regionStartSeconds: 0,
    regionLengthSeconds: REGION_SECONDS,
    audioUri: null,
  });
  assert.deepEqual(empty.segments, []);
});

test('single take: source start follows the shared sync mapping', () => {
  // Take recorded from track time 0, region starts at 5s, capture
  // ran 0.5s late: the region's first frame is 4.5s into the take.
  const edl = buildEdlFromSingleTake({
    take: { ...makeTakes(0)[0], trackOffsetSeconds: 0, durationSeconds: 20, syncOffsetSeconds: 0.5 },
    regionStartSeconds: 5,
    regionLengthSeconds: REGION_SECONDS,
    audioUri: 'file:///track.mp3',
  });
  assert.equal(edl.segments[0].sourceStartFrame, 135);
  assert.equal(edl.segments[0].durationFrames, REGION_FRAMES);
  assert.equal(edl.audio.regionStartFrame, 5 * FPS);
});

// ---------------------------------------------------------------------
// Edit Modes Stage 2 — rhythm modes (2026-11-12): pure Edl → Edl
// transforms applied once from Edit mode, through commitEdl.
// ---------------------------------------------------------------------

/** Three 5 s segments (calm/mid/wild), 15 s total = the region. */
function makeCut() {
  return layoutSegments(
    [
      { id: 'seg-1', takeId: 'calm', sourceStartFrame: 0, durationFrames: 150 },
      { id: 'seg-2', takeId: 'mid', sourceStartFrame: 0, durationFrames: 150 },
      { id: 'seg-3', takeId: 'wild', sourceStartFrame: 0, durationFrames: 150 },
    ],
    { ...emptyEdl(FPS), audio: { uri: 'file:///track.mp3', regionStartFrame: 0, volume: 1 } },
  );
}

const TAKE_IDS = ['calm', 'mid', 'wild'];

/** An EDL with segments of the given SOURCE durations (1x, so
 *  timeline == source), one take; `transitionIns` maps a segment
 *  index to its entry transition. */
function makeEdl(durations, transitionIns = {}) {
  return layoutSegments(
    durations.map((d, i) => ({
      id: `seg-${i + 1}`,
      takeId: 'calm',
      sourceStartFrame: i * 1000,
      durationFrames: d,
      ...(transitionIns[i] ? { transitionIn: transitionIns[i] } : {}),
    })),
    emptyEdl(FPS),
  );
}

test('transitions: transitionIn round-trips through layout, validate and JSON', () => {
  const edl = makeEdl(
    [90, 90, 90],
    { 1: { kind: 'dip', durationFrames: 12 }, 2: { kind: 'crossfade', durationFrames: 30 } },
  );
  assert.equal(edl.segments[1].transitionIn.kind, 'dip');
  assert.equal(edl.segments[2].transitionIn.kind, 'crossfade');
  assertGapless(edl, 270);
  const validated = validateEdl(edl, [{ takeId: 'calm', durationFrames: 10000 }]);
  assert.ok(validated.ok);
  assert.equal(validated.edl.segments[1].transitionIn.kind, 'dip');
  assert.equal(validated.edl.segments[2].transitionIn.durationFrames, 30);
  const roundTripped = JSON.parse(JSON.stringify(validated.edl));
  assert.equal(roundTripped.segments[1].transitionIn.kind, 'dip');
  assert.equal(roundTripped.segments[2].transitionIn.kind, 'crossfade');
});

test('transitions: windows clamp halves to neighbours and never overlap', () => {
  // Middle cut is only 10 frames: a 1 s (30f) transition into it
  // and a 1 s transition out of it must both shrink to fit, and
  // the two windows must not overlap each other.
  const edl = makeEdl(
    [90, 10, 90],
    { 1: { kind: 'dip', durationFrames: 30 }, 2: { kind: 'dip', durationFrames: 30 } },
  );
  const windows = transitionWindows(edl);
  assert.equal(windows.length, 2);
  // Body reserve: half caps at floor(10/3) = 3 so the 10f middle
  // cut keeps a masked body span between the two windows.
  assert.equal(windows[0].halfFrames, 3);
  assert.equal(windows[1].halfFrames, 3);
  assert.equal(windows[0].boundaryFrame, 90);
  assert.equal(windows[1].boundaryFrame, 100);
  assert.ok(windows[0].boundaryFrame + windows[0].halfFrames <= windows[1].boundaryFrame - windows[1].halfFrames);
  // Total length unchanged — windows overlap the boundary, they
  // never extend the cut.
  assert.equal(edl.totalFrames, 190);
});

test('transitions: a transition on the first segment is ignored; a single cut has no windows', () => {
  const edl = makeEdl([90, 90], { 0: { kind: 'dip', durationFrames: 12 } });
  assert.deepEqual(transitionWindows(edl), []);
  const single = makeEdl([90], { 0: { kind: 'crossfade', durationFrames: 30 } });
  assert.deepEqual(transitionWindows(single), []);
});

test('transitions: sanitisation — unknown kinds drop, bad durations default/clamp', () => {
  assert.equal(sanitizeTransitionIn({ kind: 'not-a-transition', durationFrames: 12 }), undefined);
  assert.equal(sanitizeTransitionIn(undefined), undefined);
  assert.deepEqual(sanitizeTransitionIn({ kind: 'dip', durationFrames: 0 }), {
    kind: 'dip',
    durationFrames: 4,
  });
  assert.deepEqual(sanitizeTransitionIn({ kind: 'dip', durationFrames: NaN }), {
    kind: 'dip',
    durationFrames: DEFAULT_TRANSITION_DURATION_FRAMES,
  });
  assert.deepEqual(sanitizeTransitionIn({ kind: 'crossfade', durationFrames: 500 }), {
    kind: 'crossfade',
    durationFrames: 90,
  });
  assert.deepEqual(sanitizeTransitionIn({ kind: 'dip', durationFrames: 2 }), {
    kind: 'dip',
    durationFrames: 4,
  });
});

test('transitions: export request carries kind + effective half-seconds', () => {
  const edl = makeEdl(
    [90, 90, 90],
    { 1: { kind: 'dip', durationFrames: 12 }, 2: { kind: 'crossfade', durationFrames: 30 } },
  );
  const req = edlToCompositeRequest(edl, () => 'file:///take.mp4');
  assert.equal(req.clips.length, 3);
  assert.equal(req.clips[0].transitionInKind, undefined);
  assert.equal(req.clips[0].transitionInHalfSeconds, undefined);
  assert.equal(req.clips[1].transitionInKind, 'dip');
  assert.equal(req.clips[1].transitionInHalfSeconds, 6 / FPS); // 12f / 2 = 6f
  assert.equal(req.clips[2].transitionInKind, 'crossfade');
  assert.equal(req.clips[2].transitionInHalfSeconds, 15 / FPS); // 30f / 2 = 15f
  // Clip durations and the song are untouched by transitions.
  assert.deepEqual(
    req.clips.map((c) => c.durationSeconds),
    [3, 3, 3],
  );
});

test('transitions: creative catalog kinds sanitise, window and reach the request', () => {
  // Engineer B creative catalog (docs/TRANSITION-ENGINE.md §7):
  // every id must survive sanitisation and produce a window whose
  // true kind rides the composite request (transitionInStyleKind),
  // with the legacy fallback kind alongside it.
  const creative = [
    'film-burn', 'light-leak', 'morph-warp', 'kaleidoscope',
    'beat-drop-zoom', 'bass-shake', 'lyric-swipe', 'strobe-cut',
    'vinyl-spin', 'tape-rewind', 'neon-trail', 'echo-ghost',
    'tempo-ramp', 'shutter', 'page-curl',
  ];
  for (const kind of creative) {
    const edl = makeEdl([90, 90], { 1: { kind, durationFrames: 12, intensity: 0.8 } });
    assert.equal(edl.segments[1].transitionIn.kind, kind, kind);
    const windows = transitionWindows(edl);
    assert.equal(windows.length, 1, kind);
    assert.equal(windows[0].kind, kind, kind);
    assert.equal(windows[0].halfFrames, 6, kind);
    const req = edlToCompositeRequest(edl, () => 'file:///take.mp4');
    assert.equal(req.clips[1].transitionInStyleKind, kind, kind);
    assert.equal(req.clips[1].transitionInHalfSeconds, 6 / FPS, kind);
    assert.equal(edl.totalFrames, 180, kind);
  }
});

test('transitions: architecture fields sanitise and reach window + request', () => {
  const edl = makeEdl([90, 90], {
    1: {
      kind: 'whip-pan', durationFrames: 24, easing: 'snap',
      motionBlur: 2, focalX: -1, focalY: 0.25, colorHex: '#00c2d1',
      beatAlign: 1, locked: true,
    },
  });
  const stored = edl.segments[1].transitionIn;
  assert.equal(stored.easing, 'snap');
  assert.equal(stored.motionBlur, 1); // clamped
  assert.equal(stored.focalX, 0); // clamped
  assert.equal(stored.colorHex, '#00C2D1');
  assert.equal(stored.beatAlign, 1);
  assert.equal(stored.locked, true);
  // Invalid values drop, never throw.
  assert.equal(
    sanitizeTransitionIn({ kind: 'dip', durationFrames: 12, easing: 'wobbly', colorHex: 'red', beatAlign: 7 }).easing,
    undefined,
  );
  const windows = transitionWindows(edl);
  assert.equal(windows[0].easing, 'snap');
  assert.equal(windows[0].locked, true);
  // Boundary 90 is on the assumed 120 BPM grid (15f/beat); beatAlign +1
  // peaks on the next beat, clamped inside the 12f half-window.
  assert.equal(windows[0].peakFrame, 102);
  const req = edlToCompositeRequest(edl, () => 'file:///take.mp4');
  assert.equal(req.clips[1].transitionInEasing, 'snap');
  assert.equal(req.clips[1].transitionInPeakOffsetFrames, 12);
  assert.equal(req.clips[1].transitionInColorHex, '#00C2D1');
  assert.equal(typeof req.clips[1].transitionInParamsJson, 'string');
  assert.equal(edl.totalFrames, 180);
});

test('beat grid: swappable measured grid drives peak + jump-cut frames', () => {
  const measured = {
    bpm: 100, offsetFrames: 0, beatsFrames: [0, 18, 36, 54, 72, 90, 108],
    confidence: 0.9, source: 'measured',
  };
  assert.equal(nearestBeatFrame(95, FPS, measured), 90);
  assert.equal(nearestBeatFrame(95, FPS), 90); // assumed grid agrees here
  assert.equal(nearestBeatFrame(100, FPS, measured), 108);
  const edl = makeEdl([90, 90], {
    1: { kind: 'location-jump-cut', durationFrames: 24, beatAlign: 1, locationJumpCutOnBeat: true },
  });
  const windows = transitionWindows(edl, measured);
  assert.equal(windows[0].peakFrame, 96); // next beat 108 clamped to window edge (12f max width)
  assert.equal(windows[0].locationJumpCutFrame, 90);
  const req = edlToCompositeRequest(edl, () => 'file:///take.mp4', { beatGrid: measured });
  assert.equal(req.clips[1].locationJumpCutOffsetFrames, 0);
});

test('transitions: legacy dip/crossfade migrate by identity, catalog kinds + params sanitise', () => {
  // Legacy objects hydrate byte-identical (no invented fields).
  assert.deepEqual(sanitizeTransitionIn({ kind: 'dip', durationFrames: 12 }), {
    kind: 'dip',
    durationFrames: 12,
  });
  assert.deepEqual(sanitizeTransitionIn({ kind: 'crossfade', durationFrames: 30 }), {
    kind: 'crossfade',
    durationFrames: 30,
  });
  // Catalog kind: duration clamps to the entry range (whip-pan max 24),
  // unknown params drop, known params clamp, defaults go sparse.
  const whip = sanitizeTransitionIn({
    kind: 'whip-pan',
    durationFrames: 90,
    params: { blur: 5, bogus: 1, direction: 'sideways' },
    intensity: 2,
    direction: 'right',
    backgroundMode: 'continuity',
    locationJumpCutOnBeat: true,
    auto: 'yes',
  });
  assert.equal(whip.kind, 'whip-pan');
  assert.equal(whip.durationFrames, 24);
  assert.deepEqual(whip.params, { blur: 1 });
  assert.equal(whip.intensity, 1);
  assert.equal(whip.direction, 'right');
  assert.equal(whip.backgroundMode, 'continuity');
  assert.equal(whip.locationJumpCutOnBeat, true);
  assert.equal(whip.auto, undefined);
});

test('transitions: explicit hard cut stores boundary settings, makes no window', () => {
  const edl = makeEdl([90, 90], {
    1: { kind: 'none', durationFrames: 12, backgroundMode: 'continuity', locationJumpCutOnBeat: true },
  });
  assert.deepEqual(transitionWindows(edl), []);
  const req = edlToCompositeRequest(edl, () => 'file:///take.mp4');
  assert.equal(req.clips[1].transitionInKind, undefined);
  assert.equal(req.clips[1].transitionBackgroundMode, 'continuity');
  assert.equal(req.clips[1].locationJumpCutOnBeat, true);
  // Boundary at frame 90 is exactly on the 120 BPM grid (15f beats).
  assert.equal(req.clips[1].locationJumpCutOffsetFrames, 0);
});

test('transitions: Auto Mode resolves deterministically and renders a window', () => {
  const t = { kind: 'none', durationFrames: 12, auto: true };
  const a = resolvedTransitionKind(t, 'seg-2:calm');
  assert.equal(a, resolvedTransitionKind(t, 'seg-2:calm'));
  assert.notEqual(a, 'none');
  const edl = makeEdl([90, 90], { 1: t });
  const windows = transitionWindows(edl);
  assert.equal(windows.length, 1);
  assert.equal(windows[0].kind, a);
  assert.equal(windows[0].auto, true);
  const req = edlToCompositeRequest(edl, () => 'file:///take.mp4');
  assert.equal(req.clips[1].transitionInStyleKind, a);
  assert.equal(req.clips[1].transitionInAuto, true);
  // Native fallback is always a renderable kind today.
  assert.ok(['dip', 'crossfade'].includes(req.clips[1].transitionInKind));
});

test('transitions: continuity + jump-cut ride the window and request', () => {
  const edl = makeEdl([100, 100], {
    1: {
      kind: 'slide',
      durationFrames: 12,
      direction: 'up',
      intensity: 0.8,
      backgroundMode: 'background-cut',
      locationJumpCutOnBeat: true,
    },
  });
  const windows = transitionWindows(edl);
  assert.equal(windows[0].backgroundMode, 'background-cut');
  assert.equal(windows[0].direction, 'up');
  assert.equal(windows[0].intensity, 0.8);
  // Boundary 100 → nearest 15f-grid beat is 105.
  assert.equal(windows[0].locationJumpCutFrame, 105);
  const req = edlToCompositeRequest(edl, () => 'file:///take.mp4');
  assert.equal(req.clips[1].transitionBackgroundMode, 'background-cut');
  assert.equal(req.clips[1].locationJumpCutOffsetFrames, 5);
  assert.equal(req.clips[1].transitionInStyleKind, 'slide');
  assert.equal(req.clips[1].transitionInKind, 'crossfade'); // fallback until kernel lands
});

test('transitions: rhythm modes strip transitions', () => {
  const edl = makeEdl([90, 90], { 1: { kind: 'dip', durationFrames: 12 } });
  const fast = applyFastCuts(edl, ['calm', 'mid']);
  assert.ok(fast);
  assert.ok(fast.segments.every((s) => s.transitionIn === undefined));
});

test('modes: fast cuts split into 0.5 s pieces alternating takes, total length unchanged', () => {
  const result = applyFastCuts(makeCut(), TAKE_IDS);
  assert.ok(result);
  // 150 frames = 10 even 15-frame (0.5 s) pieces per segment, 30 total.
  assert.equal(result.segments.length, 30);
  assert.equal(result.totalFrames, REGION_FRAMES);
  assertGapless(result, REGION_FRAMES);
  for (const s of result.segments) {
    assert.equal(s.durationFrames, 15, `piece ${s.id} is ${s.durationFrames}f`);
  }
  // Round-robin from the opening take: calm, mid, wild, calm, …
  assert.deepEqual(
    result.segments.slice(0, 6).map((s) => s.takeId),
    ['calm', 'mid', 'wild', 'calm', 'mid', 'wild'],
  );
  // Consecutive pieces never show the same take.
  for (let i = 1; i < result.segments.length; i += 1) {
    assert.notEqual(result.segments[i].takeId, result.segments[i - 1].takeId);
  }
  // Source continuity per original segment: the first segment's
  // pieces cover [0, 150) exactly, in order.
  const first = result.segments.slice(0, 10);
  assert.deepEqual(
    first.map((s) => s.sourceStartFrame),
    [0, 15, 30, 45, 60, 75, 90, 105, 120, 135],
  );
  assert.deepEqual(
    first.map((s) => s.durationFrames),
    [15, 15, 15, 15, 15, 15, 15, 15, 15, 15],
  );
});

test('modes: splitting is even — source continuity, no sliver or overshoot tail', () => {
  const single = layoutSegments(
    [{ id: 'seg-1', takeId: 'calm', sourceStartFrame: 0, durationFrames: 100 }],
    emptyEdl(FPS),
  );
  const result = applyFastCuts(single, ['calm', 'mid']);
  assert.ok(result);
  // 100 frames → ceil(100/15) = 7 even pieces (14–15f), covering
  // [0, 100) exactly — no merged overshoot tail piece.
  assert.deepEqual(
    result.segments.map((s) => [s.sourceStartFrame, s.durationFrames]),
    [
      [0, 14],
      [14, 15],
      [29, 14],
      [43, 14],
      [57, 14],
      [71, 15],
      [86, 14],
    ],
  );
  assert.deepEqual(
    result.segments.map((s) => s.takeId),
    ['calm', 'mid', 'calm', 'mid', 'calm', 'mid', 'calm'],
  );
  assert.equal(result.totalFrames, 100);
});

test('modes: fast cuts actually cut a fast-pace shuffle cut (regression, 2026-12-24)', () => {
  // The shuffle's fast pace makes 1 s (30f) segments. At the old
  // 0.75 s piece + tail-merge floor these never split, so Fast
  // Cuts produced zero new cuts. Every segment longer than the
  // 0.5 s piece must now gain cuts, pieces ≤ 15f.
  const fastPace = layoutSegments(
    Array.from({ length: 15 }, (_, i) => ({
      id: `seg-${i + 1}`,
      takeId: TAKE_IDS[i % 3],
      sourceStartFrame: i * 30,
      durationFrames: 30,
    })),
    { ...emptyEdl(FPS), audio: { uri: 'file:///track.mp3', regionStartFrame: 0, volume: 1 } },
  );
  const result = applyFastCuts(fastPace, TAKE_IDS);
  assert.ok(result);
  assert.equal(result.segments.length, 30); // each 1 s cut → two 0.5 s pieces
  assert.ok(result.segments.every((s) => s.durationFrames === 15));
  assert.equal(result.totalFrames, REGION_FRAMES);
  assertGapless(result, REGION_FRAMES);
  for (let i = 1; i < result.segments.length; i += 1) {
    assert.notEqual(result.segments[i].takeId, result.segments[i - 1].takeId);
  }
  // Through the editor's commit path (re-anchor → validate) every
  // piece survives and reaches the composite request as a clip.
  const anchored = {
    ...result,
    segments: reanchorSegments(result.segments, () => 0, FPS),
  };
  const validated = validateEdl(
    anchored,
    TAKE_IDS.map((takeId) => ({ takeId, durationFrames: REGION_FRAMES })),
  );
  assert.ok(validated.ok, validated.errors.join('; '));
  assert.equal(validated.edl.segments.length, 30);
  const request = edlToCompositeRequest(validated.edl, (id) => `file:///${id}.mp4`);
  assert.equal(request.clips.length, 30);
  assert.ok(request.clips.every((c) => c.durationSeconds === 0.5));
});

test('modes: fast cuts keep a segment slow — pieces inherit its speed', () => {
  const slow = layoutSegments(
    [{ id: 'seg-1', takeId: 'calm', sourceStartFrame: 0, durationFrames: 90, speed: 0.5 }],
    emptyEdl(FPS),
  );
  const result = applyFastCuts(slow, ['calm', 'mid']);
  assert.ok(result);
  for (const s of result.segments) assert.equal(s.speed, 0.5);
  // Source coverage is still exact (90 frames) and the timeline
  // still stretches 2× (180 frames).
  assert.equal(result.segments.reduce((sum, s) => sum + s.durationFrames, 0), 90);
  assert.equal(result.totalFrames, 180);
  assertGapless(result, 180);
});

test('modes: fast cuts refuse a single take; fast–slow–fast works with one', () => {
  // Fast Cuts is pure take alternation — nothing to alternate with
  // one take. Fast–Slow–Fast's slow stretch is visible regardless.
  assert.equal(applyFastCuts(makeCut(), ['calm']), null);
  assert.equal(applyFastCuts(emptyEdl(FPS), TAKE_IDS), null);
  assert.equal(applyFastSlowFast(emptyEdl(FPS), TAKE_IDS, REGION_FRAMES), null);
  const single = applyFastSlowFast(makeCut(), ['calm'], REGION_FRAMES);
  assert.ok(single);
  assert.equal(single.totalFrames, REGION_FRAMES);
  assert.ok(single.segments.some((s) => s.speed === 0.5), 'slow middle stretch exists');
  assert.ok(
    single.segments.some((s) => s.timelineStartFrame >= 300 && s.speed === undefined),
    'final fast third exists',
  );
});

test('modes: fast–slow–fast — fast thirds around one 0.5x middle stretch', () => {
  // A 10 s cut inside a 15 s region: thirds of 100 frames, the
  // slow middle doubles to 200, total 400 — nothing clipped.
  const cut = layoutSegments(
    [
      { id: 'seg-1', takeId: 'calm', sourceStartFrame: 0, durationFrames: 150 },
      { id: 'seg-2', takeId: 'mid', sourceStartFrame: 0, durationFrames: 150 },
    ],
    { ...emptyEdl(FPS), audio: { uri: 'file:///track.mp3', regionStartFrame: 0, volume: 1 } },
  );
  const result = applyFastSlowFast(cut, TAKE_IDS, REGION_FRAMES);
  assert.ok(result);
  assert.equal(result.totalFrames, 400);
  assertGapless(result, 400);
  // First third (timeline 0–100): fast-cut pieces of seg-1
  // (ceil(100/15) = 7 even pieces).
  const first = result.segments.filter((s) => s.timelineStartFrame < 100);
  assert.equal(first.length, 7);
  assert.ok(first.every((s) => s.speed === undefined));
  // Middle third (timeline 100–300): the two segments covering it,
  // each at 0.5x — one continuous slow stretch.
  const middle = result.segments.filter((s) => s.timelineStartFrame >= 100 && s.timelineStartFrame < 300);
  assert.equal(middle.length, 2);
  assert.ok(middle.every((s) => s.speed === 0.5));
  assert.deepEqual(
    middle.map((s) => s.takeId),
    ['calm', 'mid'],
  );
  // Final third (timeline 300–400): fast cuts again.
  const last = result.segments.filter((s) => s.timelineStartFrame >= 300);
  assert.equal(last.length, 7);
  assert.ok(last.every((s) => s.speed === undefined));
});

test('modes: fast–slow–fast fits the region — slow middle trims, final third survives', () => {
  // Full 15 s cut, 15 s region: thirds of 150. Slowing the middle
  // would stretch the cut to 600f; instead the middle's source
  // trims to 75f (150f of timeline at 0.5x) so all three phases
  // fit the region. (Regression: the old whole-cut re-clip deleted
  // the entire final third on exactly this normal case.)
  const result = applyFastSlowFast(makeCut(), TAKE_IDS, REGION_FRAMES);
  assert.ok(result);
  assert.equal(result.totalFrames, REGION_FRAMES);
  assertGapless(result, REGION_FRAMES);
  // 10 fast pieces + the trimmed slow middle + 10 fast pieces.
  assert.equal(result.segments.length, 21);
  const middle = result.segments.filter((s) => s.speed === 0.5);
  assert.equal(middle.length, 1);
  assert.equal(middle[0].takeId, 'mid');
  assert.equal(middle[0].durationFrames, 75);
  assert.equal(middle[0].timelineStartFrame, 150);
  const last = result.segments.filter((s) => s.timelineStartFrame >= 300);
  assert.equal(last.length, 10);
  assert.ok(last.every((s) => s.speed === undefined && s.durationFrames === 15));
});

test('modes: segment ids stay unique, even re-applying a mode (regression)', () => {
  const assertUnique = (edl, label) => {
    const ids = edl.segments.map((s) => s.id);
    assert.equal(new Set(ids).size, ids.length, `${label}: duplicate ids ${ids.join(',')}`);
  };
  // One long segment spanning all thirds: the third-split and the
  // fast-cut split used to mint the same `-s1` id.
  const long = layoutSegments(
    [{ id: 'seg-1', takeId: 'calm', sourceStartFrame: 0, durationFrames: REGION_FRAMES }],
    { ...emptyEdl(FPS), audio: { uri: 'file:///track.mp3', regionStartFrame: 0, volume: 1 } },
  );
  assertUnique(applyFastSlowFast(long, TAKE_IDS, REGION_FRAMES), 'fast–slow–fast');
  assertUnique(applyFastCuts(applyFastCuts(makeCut(), TAKE_IDS), TAKE_IDS), 'fast cuts ×2');
  const repeated = applyRepeat(makeCut(), 'seg-2', REGION_FRAMES, REPEAT_MODE);
  assertUnique(applyRepeat(repeated, 'seg-2', REGION_FRAMES, STUTTER_MODE), 'repeat then stutter');
  assertUnique(applyFastSlowFast(applyFastSlowFast(makeCut(), TAKE_IDS, REGION_FRAMES), TAKE_IDS, REGION_FRAMES), 'fast–slow–fast ×2');
});

test('modes: repeat loops the 1 s slice, then the remainder continues', () => {
  const result = applyRepeat(makeCut(), 'seg-2', REGION_FRAMES, REPEAT_MODE);
  assert.ok(result);
  // seg-1 (150) + 4× the 30-frame slice + the 120-frame remainder,
  // then seg-3 clipped from 150 to 60 to fit the 450-frame region.
  assert.deepEqual(
    result.segments.map((s) => s.id),
    ['seg-1', 'seg-2', 'seg-2-r2', 'seg-2-r3', 'seg-2-r4', 'seg-2-rest', 'seg-3'],
  );
  assert.deepEqual(
    result.segments.map((s) => [s.takeId, s.sourceStartFrame, s.durationFrames]),
    [
      ['calm', 0, 150],
      ['mid', 0, 30],
      ['mid', 0, 30],
      ['mid', 0, 30],
      ['mid', 0, 30],
      ['mid', 30, 120],
      ['wild', 0, 60],
    ],
  );
  // Every piece of the loop — copies AND remainder — is pinned, so
  // the re-anchor can't undo the replay or skip the continuation.
  assert.ok(result.segments.slice(1, 6).every((s) => s.fixedSource === true));
  assert.equal(result.segments[0].fixedSource, undefined);
  assert.equal(result.segments[6].fixedSource, undefined);
  assert.equal(result.totalFrames, REGION_FRAMES);
  assertGapless(result, REGION_FRAMES);
  // The looped cut still validates clean against the takes.
  assert.equal(
    validateEdl(result, [
      { takeId: 'calm', durationFrames: 450 },
      { takeId: 'mid', durationFrames: 450 },
      { takeId: 'wild', durationFrames: 450 },
    ]).ok,
    true,
  );
});

test('modes: repeat of a sub-second segment loops the whole thing', () => {
  const short = layoutSegments(
    [{ id: 'seg-1', takeId: 'calm', sourceStartFrame: 40, durationFrames: 20 }],
    emptyEdl(FPS),
  );
  const result = applyRepeat(short, 'seg-1', REGION_FRAMES, REPEAT_MODE);
  assert.ok(result);
  assert.equal(result.segments.length, 4);
  assert.ok(result.segments.every((s) => s.durationFrames === 20 && s.sourceStartFrame === 40));
  assert.ok(result.segments.every((s) => s.fixedSource === true));
  assert.equal(result.totalFrames, 80);
});

test('modes: stutter plays the 0.3 s slice three times, then continues', () => {
  const result = applyRepeat(makeCut(), 'seg-2', REGION_FRAMES, STUTTER_MODE);
  assert.ok(result);
  // seg-1 (150) + 3× the 9-frame slice + the 141-frame remainder,
  // then seg-3 clipped from 150 to 132.
  assert.deepEqual(
    result.segments.map((s) => s.id),
    ['seg-1', 'seg-2', 'seg-2-r2', 'seg-2-r3', 'seg-2-rest', 'seg-3'],
  );
  assert.deepEqual(
    result.segments.slice(1, 5).map((s) => [s.sourceStartFrame, s.durationFrames]),
    [
      [0, 9],
      [0, 9],
      [0, 9],
      [9, 141],
    ],
  );
  assert.ok(result.segments.slice(1, 5).every((s) => s.fixedSource === true));
  assert.equal(result.totalFrames, REGION_FRAMES);
  assertGapless(result, REGION_FRAMES);
});

test('modes: repeat returns null for an unknown segment', () => {
  assert.equal(applyRepeat(makeCut(), 'nope', REGION_FRAMES, REPEAT_MODE), null);
});

test('modes: fast cuts subdivide a rapid-pace cut too (15f segments)', () => {
  // Shuffle rapid pace = 0.5 s (15f) segments — under every fixed
  // piece target. The adaptive target (half the median, floored
  // at 8f) must still increase the cut count.
  const rapidPace = layoutSegments(
    Array.from({ length: 30 }, (_, i) => ({
      id: `seg-${i + 1}`,
      takeId: TAKE_IDS[i % 3],
      sourceStartFrame: i * 15,
      durationFrames: 15,
    })),
    { ...emptyEdl(FPS), audio: { uri: 'file:///track.mp3', regionStartFrame: 0, volume: 1 } },
  );
  const result = applyFastCuts(rapidPace, TAKE_IDS);
  assert.ok(result);
  assert.equal(result.segments.length, 60); // each 15f cut → 8f + 7f
  assert.ok(result.segments.every((s) => s.durationFrames === 8 || s.durationFrames === 7));
  assert.equal(result.totalFrames, REGION_FRAMES);
  assertGapless(result, REGION_FRAMES);
  for (let i = 1; i < result.segments.length; i += 1) {
    assert.notEqual(result.segments[i].takeId, result.segments[i - 1].takeId);
  }
});

test('modes: repeat on the final segment signals its truncation (regression)', () => {
  // Looping the last cut of a full-region edit adds 3×30f that
  // must come off the end. The clip itself is inherent; what was
  // broken is that it happened silently (and the editor erased
  // the only notice). repeatClippedFrames is the explicit signal.
  const cut = makeCut();
  assert.equal(repeatClippedFrames(cut, 'seg-3', REGION_FRAMES, REPEAT_MODE), 90);
  assert.equal(repeatClippedFrames(cut, 'seg-3', REGION_FRAMES, STUTTER_MODE), 18);
  assert.equal(repeatClippedFrames(cut, 'nope', REGION_FRAMES, REPEAT_MODE), 0);
  assert.equal(repeatClippedFrames(cut, 'seg-3', 0, REPEAT_MODE), 0);
  // A cut with headroom in the region clips nothing.
  assert.equal(repeatClippedFrames(cut, 'seg-3', REGION_FRAMES + 90, REPEAT_MODE), 0);
  const result = applyRepeat(cut, 'seg-3', REGION_FRAMES, REPEAT_MODE);
  assert.ok(result);
  assert.equal(result.totalFrames, REGION_FRAMES);
  assertGapless(result, REGION_FRAMES);
  // Through re-anchor + validate the loop pieces survive as clips.
  const anchored = { ...result, segments: reanchorSegments(result.segments, () => 0, FPS) };
  const validated = validateEdl(
    anchored,
    TAKE_IDS.map((takeId) => ({ takeId, durationFrames: REGION_FRAMES })),
  );
  assert.ok(validated.ok, validated.errors.join('; '));
  assert.equal(
    edlToCompositeRequest(validated.edl, (id) => `file:///${id}.mp4`).clips.length,
    validated.edl.segments.length,
  );
});

test('modes: clip to the region truncates the last segment; a slowed one shrinks by speed', () => {
  const long = layoutSegments(
    [
      { id: 'seg-1', takeId: 'calm', sourceStartFrame: 0, durationFrames: 300 },
      { id: 'seg-2', takeId: 'mid', sourceStartFrame: 0, durationFrames: 300 },
    ],
    emptyEdl(FPS),
  );
  const clipped = clipEdlToFrames(long, REGION_FRAMES);
  assert.equal(clipped.segments[0].durationFrames, 300);
  assert.equal(clipped.segments[1].durationFrames, 150);
  assert.equal(clipped.totalFrames, REGION_FRAMES);

  const slow = layoutSegments(
    [{ id: 'seg-1', takeId: 'calm', sourceStartFrame: 0, durationFrames: 300, speed: 0.5 }],
    emptyEdl(FPS),
  );
  const clippedSlow = clipEdlToFrames(slow, REGION_FRAMES);
  // 450 timeline frames at 0.5x need 225 source frames.
  assert.equal(clippedSlow.segments[0].durationFrames, 225);
  assert.equal(clippedSlow.totalFrames, REGION_FRAMES);

  // No region known (0) leaves the cut untouched.
  assert.equal(clipEdlToFrames(long, 0).totalFrames, 600);
});

test('canvas: follows the largest RECORDED take; imports never vote', () => {
  const recorded1080 = { id: 'r1', width: 1080, height: 1920 };
  const recorded4k = { id: 'r2', width: 2160, height: 3840 };
  const importLandscape4k = { id: 'i1', source: 'imported', width: 3840, height: 2160 };
  const importSmall = { id: 'i2', source: 'imported', width: 1280, height: 720 };
  const legacyNoDims = { id: 'r3' };

  // No dimensions anywhere → no vote.
  assert.equal(canvasForTakes([legacyNoDims]), null);
  // Imports alone → still no vote: the canvas stays the caller's.
  assert.equal(canvasForTakes([importLandscape4k, importSmall]), null);
  // A 4K landscape import must not hijack a 1080p recorded project's canvas.
  assert.deepEqual(canvasForTakes([recorded1080, importLandscape4k]), { width: 1080, height: 1920 });
  // Recorded takes still raise the canvas among themselves.
  assert.deepEqual(canvasForTakes([recorded1080, recorded4k, importLandscape4k]), {
    width: 2160,
    height: 3840,
  });
});

test('slow-mo: slowing a non-final segment keeps every follower (regression, 2026-11-13)', () => {
  const assets = [
    { takeId: 'take1', durationFrames: REGION_FRAMES },
    { takeId: 'take2', durationFrames: REGION_FRAMES },
  ];
  // Two 225f cuts over a 450f region; both takes recorded from the
  // region start, so every sync offset is 0.
  const cut = layoutSegments(
    [
      { id: 's1', takeId: 'take1', sourceStartFrame: 0, durationFrames: 225 },
      { id: 's2', takeId: 'take2', sourceStartFrame: 225, durationFrames: 225 },
    ],
    { ...emptyEdl(FPS), audio: { uri: 'file:///track.mp3', regionStartFrame: 0, volume: 1 } },
  );
  assert.equal(cut.totalFrames, REGION_FRAMES);

  // What handleSetSpeed does (0.5x on the first cut), then the
  // commit path: layout → re-anchor → validate.
  const slowed = {
    ...cut,
    segments: cut.segments.map((s) => (s.id === 's1' ? { ...s, speed: 0.5 } : s)),
  };
  const relaid = layoutSegments(slowed.segments, slowed);
  const anchored = {
    ...relaid,
    segments: reanchorSegments(relaid.segments, () => 0, FPS),
  };
  const validated = validateEdl(anchored, assets);
  // Before the fix the anchor moved s2's source to 450 — past the
  // end of its take — and validation dropped it (total 450f, only
  // the slowed cut left: half the video at 0.5x, exactly Jaizon's
  // report). Followers now keep their footage; the cut runs long
  // past the song by the stretch amount, by design.
  assert.deepEqual(validated.errors, []);
  assert.equal(validated.edl.segments.length, 2);
  const [seg1, seg2] = validated.edl.segments;
  assert.deepEqual(
    [seg1.timelineStartFrame, segmentTimelineDurationFrames(seg1), seg1.sourceStartFrame, seg1.durationFrames, seg1.speed],
    [0, 450, 0, 225, 0.5],
  );
  assert.deepEqual(
    [seg2.timelineStartFrame, segmentTimelineDurationFrames(seg2), seg2.sourceStartFrame, seg2.durationFrames, seg2.speed],
    [450, 225, 225, 225, undefined],
  );
  assert.equal(validated.edl.totalFrames, 675);
  assertGapless(validated.edl, 675);

  // The native request carries both clips at their speeds.
  const request = edlToCompositeRequest(validated.edl, (id) => `file:///${id}.mp4`);
  assert.deepEqual(
    request.clips.map((c) => [c.startSeconds, c.durationSeconds, c.speed]),
    [
      [0, 7.5, 0.5],
      [7.5, 7.5, 1],
    ],
  );
});

test('reanchor: the direct edit target is still re-anchored downstream of a slowed cut', () => {
  // Same cut with seg1 slowed: seg2 sits at tl=[450, 675) with its
  // footage kept at src 225.
  const relaid = layoutSegments(
    [
      { id: 's1', takeId: 'take1', sourceStartFrame: 0, durationFrames: 225, speed: 0.5 },
      { id: 's2', takeId: 'take2', sourceStartFrame: 225, durationFrames: 225 },
    ],
    emptyEdl(FPS),
  );
  // Incidental follower: the stretch guard preserves its source.
  const kept = reanchorSegments(relaid.segments, () => 0, FPS);
  assert.equal(kept[1].sourceStartFrame, 225);
  // Direct edit target (trim / take-swap): the guard does not apply
  // — its source still comes from the edit handler's anchor, so it
  // is re-derived from its timeline start. (Validation may still
  // drop an out-of-range target; the editor surfaces that in the
  // notice instead of losing it silently.)
  const retargeted = reanchorSegments(relaid.segments, () => 0, FPS, {
    editTargetIds: new Set(['s2']),
  });
  assert.equal(retargeted[1].sourceStartFrame, 450);
  // The slowed cut itself is still anchored normally.
  assert.equal(retargeted[0].sourceStartFrame, 0);
});

// ---- Aspect/framing engine (EDL half) ----

const { edlWithAspect, edlAspect, edlWithTakeCanvas } = require('./.build-edl/src/lib/edl.js');

function framedEdl() {
  const base = emptyEdl(FPS);
  return layoutSegments(
    [
      { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 60 },
      {
        id: 'b',
        takeId: 'wild',
        sourceStartFrame: 60,
        durationFrames: 60,
        personTransform: { scale: 1.4, offsetX: 0.1, offsetY: -0.05 },
      },
    ],
    { ...base, audio: { uri: 'file:///song.mp3', regionStartFrame: 0, volume: 1 } },
  );
}
const uriOf = (id) => `file:///${id}.mov`;

test('aspect: default EDL request is byte-identical (no aspect/person fields)', () => {
  const edl = layoutSegments(
    [{ id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 60 }],
    emptyEdl(FPS),
  );
  const req = edlToCompositeRequest(edl, uriOf);
  assert.equal(req.canvasWidth, 1080);
  assert.equal(req.canvasHeight, 1920);
  assert.equal('aspect' in req, false);
  assert.equal('personScale' in req.clips[0], false);
  assert.equal(edlAspect(edl), '9:16');
});

test('aspect: edlWithAspect pins exact export canvas per mode', () => {
  const edl = framedEdl();
  for (const [aspect, w, h] of [
    ['16:9', 1920, 1080],
    ['4:5', 1080, 1350],
    ['1:1', 1080, 1080],
    ['21:9', 2520, 1080],
  ]) {
    const switched = edlWithAspect(edl, aspect);
    assert.equal(switched.aspect, aspect);
    assert.deepEqual(switched.canvas, { width: w, height: h });
    const req = edlToCompositeRequest(switched, uriOf);
    assert.equal(req.aspect, aspect);
    assert.equal(req.canvasWidth, w);
    assert.equal(req.canvasHeight, h);
    // Timing untouched by framing.
    assert.equal(switched.totalFrames, edl.totalFrames);
  }
  // Same mode = same object; back to 9:16 = floor canvas.
  assert.equal(edlWithAspect(edl, '9:16'), edl);
  const back = edlWithAspect(edlWithAspect(edl, '16:9'), '9:16');
  assert.deepEqual(back.canvas, { width: 1080, height: 1920 });
});

test('aspect: stale stored canvas cannot render the wrong shape', () => {
  const edl = { ...framedEdl(), aspect: '21:9', canvas: { width: 1080, height: 1920 } };
  const req = edlToCompositeRequest(edl, uriOf);
  assert.equal(req.canvasWidth, 2520);
  assert.equal(req.canvasHeight, 1080);
  // Take canvas never hijacks a non-default aspect.
  const raised = edlWithTakeCanvas(edl, [{ id: 'calm', width: 2160, height: 3840 }]);
  assert.deepEqual(raised.canvas, { width: 2520, height: 1080 });
});

test('person: segment override rides the clip; project fills the rest', () => {
  const framing = {
    aspect: '16:9',
    personScale: 1.2,
    personOffsetX: 0,
    personOffsetY: 0.1,
    backgroundFit: 'fill',
    showGuides: true,
  };
  const req = edlToCompositeRequest(framedEdl(), uriOf, { framing });
  assert.equal(req.aspect, '16:9');
  assert.equal(req.canvasWidth, 1920);
  assert.deepEqual(
    [req.clips[0].personScale, req.clips[0].personOffsetX, req.clips[0].personOffsetY],
    [1.2, 0, 0.1],
  );
  assert.deepEqual(
    [req.clips[1].personScale, req.clips[1].personOffsetX, req.clips[1].personOffsetY],
    [1.4, 0.1, -0.05],
  );
});

test('person: masked clip carries placement on the background payload', () => {
  const req = edlToCompositeRequest(framedEdl(), uriOf, {
    takeBackground: () => ({
      kind: 'location',
      catalogId: 'studio',
      edge: 0,
      lightMatch: 0.5,
      personScale: 1.1,
    }),
  });
  // Resolved segment placement wins over the payload mirror.
  assert.equal(req.clips[1].background.personScale, 1.4);
  assert.equal(req.clips[1].background.personOffsetX, 0.1);
});

test('masking: composite clips carry takeId (precomputed mask cache key)', () => {
  // Masking QA P0-1: clips used to send uri but no takeId, so the
  // native mask provider keyed its cache lookup with "" while
  // preparePersonMasks used the real id — the precomputed cache
  // missed every time and masking silently ran live Vision.
  const edl = framedEdl(); // segments: calm, then wild
  const masked = edlToCompositeRequest(edl, uriOf, {
    takeBackground: (takeId) =>
      takeId === 'wild'
        ? { kind: 'location', catalogId: 'studio', edge: 0, lightMatch: 0.5 }
        : undefined,
  });
  assert.equal(masked.clips[1].background.kind, 'location');
  assert.equal(masked.clips[1].takeId, 'wild');
  assert.equal('background' in masked.clips[0], false);
  // Every clip carries its segment's takeId, background or not —
  // continuity/occlusion masks key off it too.
  assert.deepEqual(
    masked.clips.map((c) => c.takeId),
    edl.segments.map((s) => s.takeId),
  );
  const plain = edlToCompositeRequest(edl, uriOf);
  assert.deepEqual(
    plain.clips.map((c) => c.takeId),
    ['calm', 'wild'],
  );
});

test('person: layout + validation carry the override, identity drops', () => {
  const edl = framedEdl();
  assert.deepEqual(edl.segments[1].personTransform, { scale: 1.4, offsetX: 0.1, offsetY: -0.05 });
  const validated = validateEdl(edl, [
    { takeId: 'calm', durationFrames: 450 },
    { takeId: 'wild', durationFrames: 450 },
  ]);
  assert.deepEqual(validated.edl.segments[1].personTransform, {
    scale: 1.4,
    offsetX: 0.1,
    offsetY: -0.05,
  });
  const identity = layoutSegments(
    [
      {
        id: 'a',
        takeId: 'calm',
        sourceStartFrame: 0,
        durationFrames: 60,
        personTransform: { scale: 1, offsetX: 0, offsetY: 0 },
      },
    ],
    emptyEdl(FPS),
  );
  assert.equal('personTransform' in identity.segments[0], false);
});

// ---- Per-cut mask override (EdlSegment.maskEnabled) ----

const {
  maskRequiredTakeIds,
  defaultMaskEnabledBackground,
  sanitizeMaskEnabled,
  edlWithKeyframeSpeeds,
} = require('./.build-edl/src/lib/edl.js');

const plateOf = (kind = 'location') => ({
  kind,
  catalogId: 'studio',
  edge: 0,
  lightMatch: 0.5,
  render: { mode: 'silhouette' },
});

function maskEdl(partials) {
  return layoutSegments(partials, {
    ...emptyEdl(FPS),
    audio: { uri: 'file:///song.mp3', regionStartFrame: 0, volume: 1 },
  });
}

test('maskEnabled: absent inherits, untouched EDL + request byte-identical', () => {
  const edl = maskEdl([
    { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 60 },
    { id: 'b', takeId: 'wild', sourceStartFrame: 60, durationFrames: 60 },
  ]);
  assert.equal('maskEnabled' in edl.segments[0], false);
  assert.equal('maskEnabled' in edl.segments[1], false);
  // Junk reads as inherit at every gate, never as a force.
  assert.equal(sanitizeMaskEnabled('yes'), undefined);
  assert.equal(sanitizeMaskEnabled(null), undefined);
  assert.equal(sanitizeMaskEnabled(1), undefined);
  const junk = maskEdl([
    { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 60, maskEnabled: 'yes' },
  ]);
  assert.equal('maskEnabled' in junk.segments[0], false);
  // Inherit: the take's plate decides, exactly as before the field.
  const seen = [];
  const req = edlToCompositeRequest(edl, uriOf, {
    takeBackground: (takeId, maskEnabled) => {
      seen.push([takeId, maskEnabled]);
      return takeId === 'wild' ? plateOf() : undefined;
    },
  });
  assert.deepEqual(seen, [
    ['calm', undefined],
    ['wild', undefined],
  ]);
  assert.equal('background' in req.clips[0], false);
  assert.equal(req.clips[1].background.kind, 'location');
  assert.deepEqual(maskRequiredTakeIds(req.clips), ['wild']);
  // Validation keeps an untouched edit deep-equal.
  const validated = validateEdl(edl, [
    { takeId: 'calm', durationFrames: 450 },
    { takeId: 'wild', durationFrames: 450 },
  ]);
  assert.deepEqual(validated.edl, edl);
});

test('maskEnabled: false suppresses the take plate/effect for that cut only', () => {
  const edl = maskEdl([
    { id: 'a', takeId: 'wild', sourceStartFrame: 0, durationFrames: 60, maskEnabled: false },
    { id: 'b', takeId: 'wild', sourceStartFrame: 60, durationFrames: 60 },
  ]);
  assert.equal(edl.segments[0].maskEnabled, false);
  // Even a resolver that ignores the override cannot resurrect
  // the plate: the builder suppresses it.
  const req = edlToCompositeRequest(edl, uriOf, { takeBackground: () => plateOf() });
  assert.equal('background' in req.clips[0], false);
  assert.equal(req.clips[1].background.kind, 'location');
  assert.equal(req.clips[1].background.render.mode, 'silhouette');
  // The suppressed cut alone would not require the take's mask.
  const only = edlToCompositeRequest(maskEdl([
    { id: 'a', takeId: 'wild', sourceStartFrame: 0, durationFrames: 60, maskEnabled: false },
  ]), uriOf, { takeBackground: () => plateOf() });
  assert.deepEqual(maskRequiredTakeIds(only.clips), []);
});

test('maskEnabled: true forces the default poster plate when the take has none', () => {
  const edl = maskEdl([
    { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 60, maskEnabled: true },
    { id: 'b', takeId: 'calm', sourceStartFrame: 60, durationFrames: 60 },
  ]);
  // Unwired resolver (no plate for this take): the builder's
  // fallback plate lands, and only on the forced cut.
  const req = edlToCompositeRequest(edl, uriOf, { takeBackground: () => undefined });
  assert.deepEqual(req.clips[0].background, defaultMaskEnabledBackground());
  assert.equal(req.clips[0].background.kind, 'poster');
  assert.equal(req.clips[0].background.catalogId, 'poster-hq-acid-green-rave-flyer');
  assert.equal('background' in req.clips[1], false);
  // Forced cut puts its take in the prepare/gate set.
  assert.deepEqual(maskRequiredTakeIds(req.clips), ['calm']);
  // No resolver at all: same force (preview=export builder contract).
  const bare = edlToCompositeRequest(edl, uriOf);
  assert.deepEqual(bare.clips[0].background, defaultMaskEnabledBackground());
  // A wired resolver's plate (dormant stack included) wins over
  // the fallback, and receives the override.
  const wired = edlToCompositeRequest(edl, uriOf, {
    takeBackground: (takeId, maskEnabled) =>
      maskEnabled === true ? { ...plateOf('poster'), edge: 0.7 } : undefined,
  });
  assert.equal(wired.clips[0].background.edge, 0.7);
  assert.equal('background' in wired.clips[1], false);
});

test('maskEnabled: pair segments keep total length, sync and opposite plates', () => {
  // The editor pair: one 60f cut split original -> masked,
  // contiguous source, same take.
  const edl = maskEdl([
    { id: 'a', takeId: 'wild', sourceStartFrame: 30, durationFrames: 30, maskEnabled: false },
    { id: 'a-m1', takeId: 'wild', sourceStartFrame: 60, durationFrames: 30, maskEnabled: true },
    { id: 'b', takeId: 'calm', sourceStartFrame: 90, durationFrames: 60 },
  ]);
  assert.equal(edl.totalFrames, 120);
  assert.deepEqual(
    edl.segments.map((s) => [s.timelineStartFrame, s.sourceStartFrame, s.maskEnabled]),
    [
      [0, 30, false],
      [30, 60, true],
      [60, 90, undefined],
    ],
  );
  const req = edlToCompositeRequest(edl, uriOf, {
    takeBackground: (takeId) => (takeId === 'wild' ? plateOf() : undefined),
  });
  assert.equal('background' in req.clips[0], false); // original half
  assert.equal(req.clips[1].background.kind, 'location'); // masked half, take plate
  assert.equal('background' in req.clips[2], false); // inherit, no plate
  assert.deepEqual(maskRequiredTakeIds(req.clips), ['wild']);
  // Layout + validation carry both halves (incl. through a clamp).
  const validated = validateEdl(edl, [
    { takeId: 'wild', durationFrames: 75 },
    { takeId: 'calm', durationFrames: 450 },
  ]);
  assert.deepEqual(
    validated.edl.segments.map((s) => s.maskEnabled),
    [false, true, undefined],
  );
  assert.equal(validated.edl.segments[1].durationFrames, 15); // clamped, override kept
});

test('maskEnabled: rhythm re-cuts preserve where segment identity survives', () => {
  const edl = maskEdl([
    { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 120, maskEnabled: false },
    { id: 'b', takeId: 'wild', sourceStartFrame: 120, durationFrames: 120, maskEnabled: true },
  ]);
  // Repeat: loop copies + remainder are the same cut/take.
  const repeated = applyRepeat(edl, 'a', 0, REPEAT_MODE);
  assert.ok(repeated.segments.slice(0, 5).every((s) => s.maskEnabled === false));
  assert.equal(repeated.segments.at(-1).maskEnabled, true);
  // Fast cuts: pieces keep the override only on their own take;
  // a piece handed to the other take inherits that take.
  const fast = applyFastCuts(edl, ['calm', 'wild']);
  assert.ok(fast.segments.length > 2);
  for (const seg of fast.segments) {
    if (seg.takeId === 'calm') assert.notEqual(seg.maskEnabled, true);
    if (seg.takeId === 'wild') assert.notEqual(seg.maskEnabled, false);
  }
  assert.ok(fast.segments.some((s) => s.maskEnabled === false));
  assert.ok(fast.segments.some((s) => s.maskEnabled === true));
  // Fast-slow-fast: the slow middle keeps its segments' overrides.
  const fsf = applyFastSlowFast(edl, ['calm', 'wild'], 240);
  assert.ok(fsf.segments.some((s) => s.maskEnabled === false));
  assert.ok(fsf.segments.some((s) => s.maskEnabled === true));
  // Keyframe-speed bake re-layouts without dropping the override.
  const baked = edlWithKeyframeSpeeds(edl, { speed: [{ frame: 0, value: 0.5 }] });
  assert.deepEqual(
    baked.segments.map((s) => s.maskEnabled),
    [false, true],
  );
});

test('maskEnabled: a fresh shuffle carries no override (new cut inherits)', () => {
  const { edl } = build();
  assert.ok(edl.segments.length > 0);
  assert.ok(edl.segments.every((s) => !('maskEnabled' in s)));
  const single = buildEdlFromSingleTake({
    take: { id: 'calm', trackOffsetSeconds: 0, durationSeconds: REGION_SECONDS },
    regionStartSeconds: 0,
    regionLengthSeconds: REGION_SECONDS,
    audioUri: 'file:///track.mp3',
  });
  assert.ok(single.segments.every((s) => !('maskEnabled' in s)));
});

// ---- Per-cut mask effect / outline (maskEffect / outlineOnly) ----

test('maskEffect: layout/validate/request carry config, null and outlineOnly', () => {
  const edl = maskEdl([
    { id: 'a', takeId: 'wild', sourceStartFrame: 0, durationFrames: 60, maskEffect: { mode: 'hearts' }, outlineOnly: true },
    { id: 'b', takeId: 'wild', sourceStartFrame: 60, durationFrames: 60, maskEffect: null, outlineOnly: true },
    { id: 'c', takeId: 'wild', sourceStartFrame: 120, durationFrames: 60, maskEffect: 'junk', outlineOnly: false },
  ]);
  assert.equal(edl.segments[0].maskEffect.mode, 'hearts');
  assert.equal(edl.segments[0].outlineOnly, true);
  assert.equal(edl.segments[1].maskEffect, null);
  assert.equal('maskEffect' in edl.segments[2], false, 'junk = inherit');
  assert.equal('outlineOnly' in edl.segments[2], false, 'only true stored');
  const validated = validateEdl(edl, [{ takeId: 'wild', durationFrames: 450 }]);
  assert.deepEqual(
    validated.edl.segments.map((s) => [s.maskEffect?.mode ?? s.maskEffect, s.outlineOnly]),
    [['hearts', true], [null, true], [undefined, undefined]],
  );
  // Request: a resolved plate wins over legacy outlineOnly —
  // outline renders over the plate; explicit none strips only
  // the effect; the untouched cut keeps the take plate verbatim.
  const req = edlToCompositeRequest(edl, uriOf, { takeBackground: () => plateOf() });
  assert.equal(req.clips[0].background.kind, 'location');
  assert.equal(req.clips[0].background.render.mode, 'hearts');
  assert.equal(req.clips[1].background.kind, 'location');
  assert.equal('render' in req.clips[1].background, false);
  assert.equal(req.clips[2].background.kind, 'location');
  assert.deepEqual(maskRequiredTakeIds(req.clips), ['wild']);
  // maskEnabled false suppresses the cut effect too.
  const suppressed = edlToCompositeRequest(
    maskEdl([
      { id: 'a', takeId: 'wild', sourceStartFrame: 0, durationFrames: 60, maskEffect: { mode: 'doodle' }, outlineOnly: true, maskEnabled: false },
    ]),
    uriOf,
    { takeBackground: () => plateOf() },
  );
  assert.equal('background' in suppressed.clips[0], false);
});

test('maskEffect: rhythm modes carry per-cut outline (fast cuts + repeat)', () => {
  const edl = layoutSegments(
    [
      { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 120, maskEffect: { mode: 'hearts' }, outlineOnly: true },
      { id: 'b', takeId: 'mid', sourceStartFrame: 120, durationFrames: 120, maskEffect: null, outlineOnly: true },
    ],
    emptyEdl(FPS),
  );
  const fast = applyFastCuts(edl, ['calm', 'mid']);
  assert.ok(fast.segments.length > 2, 'fast cuts subdivided');
  for (const s of fast.segments) {
    assert.equal(s.outlineOnly, true, `${s.id} outlineOnly rides`);
    assert.ok('maskEffect' in s, `${s.id} maskEffect rides (config or explicit none)`);
  }
  assert.ok(fast.segments.some((s) => s.maskEffect?.mode === 'hearts'));
  const repeated = applyRepeat(edl, 'a', 0, REPEAT_MODE);
  const copies = repeated.segments.filter((s) => s.id.startsWith('a'));
  assert.ok(copies.length > 1, 'loop copies exist');
  for (const s of copies) {
    assert.equal(s.maskEffect?.mode, 'hearts', `${s.id} keeps outline`);
    assert.equal(s.outlineOnly, true);
  }
});

// ---- Per-cut video effects (EdlSegment.videoEffects) + Auto placements ----

const fxShake = (overrides = {}) => ({
  id: 'fx1',
  kind: 'shake',
  intensity: 0.6,
  seed: 7,
  params: { speed: 0.6, roll: 0.3 },
  ...overrides,
});

test('videoEffects: layout copies + clamps offset, absent/junk/empty stay absent', () => {
  const input = [fxShake({ startOffsetFrames: 500 })];
  const edl = maskEdl([
    { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 60, videoEffects: input },
    { id: 'b', takeId: 'wild', sourceStartFrame: 60, durationFrames: 60 },
    { id: 'c', takeId: 'wild', sourceStartFrame: 120, durationFrames: 60, videoEffects: [] },
    { id: 'd', takeId: 'wild', sourceStartFrame: 180, durationFrames: 60, videoEffects: [{ kind: 'nope' }] },
  ]);
  // Explicit offset clamps into the 60f cut (last frame), stack copied.
  assert.equal(edl.segments[0].videoEffects.length, 1);
  assert.equal(edl.segments[0].videoEffects[0].startOffsetFrames, 59);
  assert.notEqual(edl.segments[0].videoEffects, input);
  assert.notEqual(edl.segments[0].videoEffects[0], input[0]);
  assert.notEqual(edl.segments[0].videoEffects[0].params, input[0].params);
  input[0].intensity = 0.01;
  assert.equal(edl.segments[0].videoEffects[0].intensity, 0.6, 'layout copy is not aliased');
  // Absent / empty / unknown-kind: no key stored (legacy identical).
  for (const s of edl.segments.slice(1)) {
    assert.equal('videoEffects' in s, false, `${s.id} stores no videoEffects`);
  }
  // Validation carries the stack (and re-clamps after source clamping).
  const validated = validateEdl(edl, [
    { takeId: 'calm', durationFrames: 450 },
    { takeId: 'wild', durationFrames: 450 },
  ]);
  assert.deepEqual(validated.edl.segments[0].videoEffects, edl.segments[0].videoEffects);
  assert.equal('videoEffects' in validated.edl.segments[1], false);
});

test('videoEffects: request resolves windows to seconds + encodes enum params', () => {
  const edl = maskEdl([
    {
      id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 60,
      videoEffects: [
        fxShake(),
        { id: 'fx2', kind: 'slide-in', intensity: 0.85, seed: 3, params: { direction: 'up', distance: 0.7 } },
        { id: 'fx3', kind: 'slide-out', intensity: 0.85, seed: 4, params: { direction: 'left', distance: 0.7 } },
        { id: 'fx4', kind: 'ken-burns', intensity: 0.5, seed: 5, params: { zoom: 0.5, mode: 'out' } },
        { id: 'fx5', kind: 'stretch', intensity: 0.55, seed: 6, params: { amount: 0.5, axis: 'horizontal' } },
        { id: 'fx6', kind: 'spin-loop', intensity: 0.6, seed: 8, params: { speed: 0.5, direction: 'counter' } },
        { id: 'fx7', kind: 'fade-out', intensity: 1, seed: 9, params: { curve: 'linear' } },
      ],
    },
    // Slowed cut: 60 source frames occupy 120 timeline frames —
    // whole-cut windows resolve against the TIMELINE length.
    {
      id: 'b', takeId: 'wild', sourceStartFrame: 60, durationFrames: 60, speed: 0.5,
      videoEffects: [fxShake({ id: 'fx8', startOffsetFrames: 90, durationFrames: 15 })],
    },
    { id: 'c', takeId: 'wild', sourceStartFrame: 120, durationFrames: 60 },
  ]);
  const req = edlToCompositeRequest(edl, uriOf);
  const [shake, slideIn, slideOut, kenBurns, stretch, spin, fadeOut] = req.clips[0].videoEffects;
  // Whole-cut sustained: full timeline length in seconds.
  assert.deepEqual(
    [shake.kind, shake.intensity, shake.startOffsetSeconds, shake.durationSeconds, shake.seed],
    ['shake', 0.6, 0, 2, 7],
  );
  assert.deepEqual(JSON.parse(shake.paramsJson), { speed: 0.6, roll: 0.3 });
  // Animation window: catalog 15f at the cut start; compass
  // direction encodes sign (+1 = default side) + vertical axis.
  assert.equal(slideIn.startOffsetSeconds, 0);
  assert.equal(slideIn.durationSeconds, 0.5);
  assert.deepEqual(JSON.parse(slideIn.paramsJson), { direction: 1, vertical: 1, distance: 0.7 });
  // Slide-out defaults to the right: left is the reverse (-1),
  // end-anchored window (60f cut, 15f window -> starts at 45f).
  assert.equal(slideOut.startOffsetSeconds, 1.5);
  assert.deepEqual(JSON.parse(slideOut.paramsJson), { direction: -1, vertical: 0, distance: 0.7 });
  // Ken-burns mode out = direction -1; axis horizontal = vertical 0;
  // counter-clockwise = direction -1; curve enum = option index.
  assert.deepEqual(JSON.parse(kenBurns.paramsJson), { zoom: 0.5, direction: -1 });
  assert.deepEqual(JSON.parse(stretch.paramsJson), { amount: 0.5, vertical: 0 });
  assert.deepEqual(JSON.parse(spin.paramsJson), { speed: 0.5, direction: -1 });
  assert.deepEqual(JSON.parse(fadeOut.paramsJson), { curve: 1 });
  assert.equal(fadeOut.startOffsetSeconds, 1.5, 'fade-out anchors to the cut end');
  // Slowed segment: explicit window frames convert at project fps,
  // resolved against the 120f timeline (offset 90 survives).
  assert.equal(req.clips[1].videoEffects[0].startOffsetSeconds, 3);
  assert.equal(req.clips[1].videoEffects[0].durationSeconds, 0.5);
  // Untouched clip: no key (legacy request byte-identical), and
  // whole-frame effects need NO person mask.
  assert.equal('videoEffects' in req.clips[2], false);
  assert.deepEqual(maskRequiredTakeIds(req.clips), []);
});

test('videoEffects: rhythm splits copy the stack, offsets shift + clamp per piece', () => {
  const edl = maskEdl([
    {
      id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 120,
      videoEffects: [fxShake({ startOffsetFrames: 100, durationFrames: 10 })],
    },
    { id: 'b', takeId: 'mid', sourceStartFrame: 120, durationFrames: 120 },
  ]);
  const fast = applyFastCuts(edl, ['calm', 'mid']);
  const pieces = fast.segments.filter((s) => s.id.startsWith('a'));
  assert.ok(pieces.length > 1, 'fast cuts subdivided the effected cut');
  for (const s of pieces) {
    assert.equal(s.videoEffects?.length, 1, `${s.id} keeps the effect copy`);
    const offset = s.videoEffects[0].startOffsetFrames;
    assert.ok(offset >= 0 && offset < segmentTimelineDurationFrames(s), `${s.id} offset clamped into piece`);
  }
  // Copies are independent objects per piece.
  assert.notEqual(pieces[0].videoEffects[0], pieces[1].videoEffects[0]);
  // Repeat: loop copies + remainder keep the stack.
  const repeated = applyRepeat(edl, 'a', 0, REPEAT_MODE);
  for (const s of repeated.segments.filter((x) => x.id.startsWith('a'))) {
    assert.equal(s.videoEffects?.length, 1, `${s.id} keeps the effect copy`);
    assert.ok(s.videoEffects[0].startOffsetFrames < segmentTimelineDurationFrames(s));
  }
  // Clip-to-region truncates the effected cut: offset clamps in.
  const clipped = clipEdlToFrames(edl, 45);
  assert.equal(clipped.segments.length, 1);
  assert.equal(clipped.segments[0].videoEffects[0].startOffsetFrames, 44);
});

test('autoPlacements: layout + validation carry the stack, absent stays absent', () => {
  const placements = [
    { presetId: 'hype', startFrame: 0, endFrame: 120 },
    { presetId: 'dreamy', startFrame: 120, endFrame: 240 },
  ];
  const base = { ...maskEdl([]), autoPlacements: placements };
  const edl = layoutSegments(
    [{ id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 240 }],
    base,
  );
  assert.deepEqual(edl.autoPlacements, placements);
  assert.notEqual(edl.autoPlacements, placements, 'layout copies the stack');
  assert.notEqual(edl.autoPlacements[0], placements[0]);
  const validated = validateEdl(edl, [{ takeId: 'calm', durationFrames: 450 }]);
  assert.deepEqual(validated.edl.autoPlacements, placements);
  // No placements recorded: no key after layout (legacy identical).
  const plain = maskEdl([{ id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 60 }]);
  assert.equal('autoPlacements' in plain, false);
  const emptied = layoutSegments(
    [{ id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 60 }],
    { ...plain, autoPlacements: [] },
  );
  assert.equal('autoPlacements' in emptied, false, 'empty stack never stored');
});

// ---------------------------------------------------------------------
// Drum-onset cut boundaries: onsetSections replace the subdivided
// phrase sections verbatim; the pace becomes a minimum-shot gate
// (minShotSeconds), so cuts land on onsets, never on an even slice.
// Absent/null/degenerate onsets must reproduce the legacy beat path
// byte-for-byte, and sync mapping is untouched.
// ---------------------------------------------------------------------

/** Irregular kick boundaries over the 15s region (gaps 0.22–0.83s —
 *  deliberately off the 0.5s beat grid, so an even subdivision could
 *  never produce these boundaries). */
const KICK_BOUNDARIES = [
  0, 0.37, 0.9, 1.31, 1.98, 2.27, 3.1, 3.58, 4.02, 4.71, 5.13, 5.66,
  6.24, 6.61, 7.29, 7.88, 8.31, 9.04, 9.47, 10.02, 10.39, 11.07,
  11.58, 12.01, 12.73, 13.22, 13.69, 14.31, 14.78, 15,
];

function makeKickSections() {
  return KICK_BOUNDARIES.slice(0, -1).map((startSeconds, i) => ({
    index: i,
    startSeconds,
    endSeconds: KICK_BOUNDARIES[i + 1],
    energy: 0.3 + ((i * 37) % 10) / 14, // varied, deterministic
  }));
}

/** Pace target lengths (SHUFFLE_FREQUENCY_LENGTHS), seconds. */
const PACE_SECONDS = { chill: 4, normal: 2, fast: 1, rapid: 0.5 };

test('onset: gapless coverage of the whole region at every pace', () => {
  for (const frequency of ['chill', 'normal', 'fast', 'rapid']) {
    const { edl, shuffleInfo } = build({ frequency, onsetSections: makeKickSections() });
    assert.ok(shuffleInfo, `${frequency}: shuffle should succeed`);
    assert.ok(edl.segments.length > 0, `${frequency}: segments expected`);
    assertGapless(edl, REGION_FRAMES);
    for (const segment of edl.segments) {
      assert.ok(segment.sourceStartFrame >= 0, `${frequency}/${segment.id}: source start clamped at 0`);
    }
  }
});

test('onset: every boundary lands on a kick onset or the region end', () => {
  const allowedFrames = new Set(KICK_BOUNDARIES.map((s) => secondsToFrames(s, FPS)));
  assert.ok(allowedFrames.has(REGION_FRAMES), 'region end is an allowed boundary');
  for (const frequency of ['chill', 'normal', 'fast', 'rapid']) {
    for (const seed of [42, 7]) {
      const { edl } = build({ frequency, seed, onsetSections: makeKickSections() });
      for (const segment of edl.segments) {
        assert.ok(
          allowedFrames.has(segment.timelineStartFrame),
          `${frequency}/seed${seed}/${segment.id}: start ${segment.timelineStartFrame}f is not an onset`,
        );
        assert.ok(
          allowedFrames.has(segment.timelineStartFrame + segment.durationFrames),
          `${frequency}/seed${seed}/${segment.id}: end is not an onset or the region end`,
        );
      }
    }
  }
  // And the onsets really drive the cut: at rapid pace at least one
  // interior boundary sits off the legacy 0.5s (15f) beat grid.
  const { edl } = build({ frequency: 'rapid', onsetSections: makeKickSections() });
  assert.ok(
    edl.segments.slice(1).some((s) => s.timelineStartFrame % 15 !== 0),
    'rapid onset cut should have off-beat-grid boundaries',
  );
});

test('onset: pace is a minimum-shot gate — no shot but a possible final tail is shorter', () => {
  const counts = {};
  for (const frequency of ['chill', 'normal', 'fast', 'rapid']) {
    const { edl } = build({ frequency, onsetSections: makeKickSections() });
    counts[frequency] = edl.segments.length;
    const minFrames = PACE_SECONDS[frequency] * FPS;
    edl.segments.slice(0, -1).forEach((segment) => {
      assert.ok(
        segment.durationFrames >= minFrames,
        `${frequency}/${segment.id}: ${segment.durationFrames}f is under the ${minFrames}f pace gate`,
      );
    });
  }
  // The gate still sets the cut rate: a faster pace cuts more.
  assert.ok(counts.rapid > counts.chill, JSON.stringify(counts));
  assert.ok(counts.fast > counts.chill, JSON.stringify(counts));
});

test('onset: deterministic for a given seed', () => {
  const a = build({ frequency: 'rapid', onsetSections: makeKickSections() });
  const b = build({ frequency: 'rapid', onsetSections: makeKickSections() });
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  const other = build({ frequency: 'rapid', seed: 1337, onsetSections: makeKickSections() });
  assert.notEqual(sequenceKey(other.edl), sequenceKey(a.edl), 'a different seed should produce a different edit');
});

test('onset: null, empty and degenerate onset sections fall back to the legacy path byte-for-byte', () => {
  const legacy = JSON.stringify(build());
  assert.equal(JSON.stringify(build({ onsetSections: null })), legacy, 'null = legacy');
  assert.equal(JSON.stringify(build({ onsetSections: [] })), legacy, 'empty = legacy');

  // Non-contiguous: a gap between sections.
  const gapped = makeKickSections();
  gapped[3] = { ...gapped[3], startSeconds: gapped[3].startSeconds + 0.2 };
  assert.equal(JSON.stringify(build({ onsetSections: gapped })), legacy, 'gap = legacy');

  // Non-contiguous: an overlap.
  const overlapped = makeKickSections();
  overlapped[3] = { ...overlapped[3], endSeconds: overlapped[3].endSeconds + 0.2 };
  assert.equal(JSON.stringify(build({ onsetSections: overlapped })), legacy, 'overlap = legacy');

  // Sub-0.1s detector noise anywhere poisons the grid.
  const noisy = makeKickSections();
  noisy[2] = { ...noisy[2], endSeconds: noisy[2].startSeconds + 0.05 };
  noisy[3] = { ...noisy[3], startSeconds: noisy[2].endSeconds };
  assert.equal(JSON.stringify(build({ onsetSections: noisy })), legacy, 'sub-0.1s section = legacy');
});

test('onset: syncAdjustFrames shift is preserved exactly with onset sections', () => {
  const base = build({ frequency: 'rapid', onsetSections: makeKickSections() });
  const calTakes = makeTakes(0);
  calTakes[1].syncAdjustFrames = 3; // 'mid'
  const cal = build({ frequency: 'rapid', takes: calTakes, onsetSections: makeKickSections() });

  // Calibration must not change WHICH takes the shuffle picks, nor
  // where the onset boundaries fall.
  assert.equal(sequenceKey(cal.edl), sequenceKey(base.edl));
  assert.equal(cal.edl.segments.length, base.edl.segments.length);
  let midChecked = 0;
  cal.edl.segments.forEach((segment, i) => {
    const before = base.edl.segments[i];
    assert.equal(segment.timelineStartFrame, before.timelineStartFrame);
    assert.equal(segment.durationFrames, before.durationFrames);
    if (segment.takeId === 'mid') {
      // +3 frames of calibration reads the footage 3 frames earlier.
      assert.equal(segment.sourceStartFrame, Math.max(0, before.sourceStartFrame - 3));
      midChecked += 1;
    } else {
      assert.equal(segment.sourceStartFrame, before.sourceStartFrame, 'other takes are untouched');
    }
  });
  assert.ok(midChecked > 0, 'expected at least one mid segment in the onset cut');
});

test('onset: sparse 4s sections at Normal pace never leave a giant shot', () => {
  // Kicks every 4s = exactly 2x Normal pace: sections hybrid-subdivide
  // and the post-engine split-back caps shots at 1.25x pace (2.5s),
  // gapless, no adjacent same take, across seeds.
  const sparse = [0, 4, 8, 12, 15].slice(0, -1).map((startSeconds, i, arr) => ({
    index: i,
    startSeconds,
    endSeconds: [4, 8, 12, 15][i],
    energy: 0.5,
  }));
  for (let seed = 1; seed <= 20; seed += 1) {
    const { edl } = build({ frequency: 'normal', seed, onsetSections: sparse });
    let cursor = 0;
    edl.segments.forEach((segment, i) => {
      assert.equal(segment.timelineStartFrame, cursor, `seed${seed} gapless`);
      assert.ok(
        segment.durationFrames <= 75,
        `seed${seed} shot ${segment.durationFrames}f exceeds 2.5s cap`,
      );
      if (i > 0) assert.notEqual(segment.takeId, edl.segments[i - 1].takeId);
      cursor += segment.durationFrames;
    });
    assert.equal(cursor, 450, `seed${seed} covers 15s region`);
  }
});

// ---------------------------------------------------------------------
// autoBase persistence + legacy hydration (src/lib/persistence.ts):
// the pre-Auto snapshot round-trips whole — including the look
// intensity captured with it — an over-cap snapshot drops whole
// (never a silently truncated base), junk snapshot entries cannot
// shift a real segment into index 0, and a legacy project with
// none of the new fields hydrates byte-identically (cutOn absent
// reads as 'beat'; no default is materialised).
// ---------------------------------------------------------------------

function storedProject(edlOverrides = {}, projectOverrides = {}) {
  return {
    id: 'p1',
    name: 'Base test',
    createdAt: 1,
    updatedAt: 2,
    track: null,
    trackRegion: { startSeconds: 0, durationSeconds: null },
    takes: [],
    edl: {
      version: 1,
      fps: 30,
      canvas: { width: 1080, height: 1920 },
      totalFrames: 120,
      audio: { uri: 'file:///song.mp3', regionStartFrame: 0, volume: 1 },
      segments: [
        { id: 'live-a', takeId: 'calm', timelineStartFrame: 0, sourceStartFrame: 0, durationFrames: 60 },
        { id: 'live-b', takeId: 'wild', timelineStartFrame: 60, sourceStartFrame: 60, durationFrames: 60 },
      ],
      ...edlOverrides,
    },
    lastShuffleSequence: null,
    shuffleFrequency: 'normal',
    ...projectOverrides,
  };
}

/** Save = JSON.stringify(state); load = sanitizePersistedProjects. */
function roundTripProject(project) {
  const envelope = { version: 1, projects: [project], activeProjectId: project.id };
  return sanitizePersistedProjects(JSON.parse(JSON.stringify(envelope))).projects[0];
}

const baseSegment = (id, start, extra = {}) => ({
  id,
  takeId: 'calm',
  timelineStartFrame: start,
  sourceStartFrame: start,
  durationFrames: 60,
  ...extra,
});

test('autoBase: round-trip keeps segments, pace, look id + intensity, provenance', () => {
  const autoBase = {
    segments: [
      baseSegment('base-a', 0, { maskAutoPresetId: 'hype', backgroundOpacity: 0.5, cloneTakeId: 'wild' }),
      baseSegment('base-b', 60, {
        transitionIn: { kind: 'whip-pan', durationFrames: 12, autoPresetId: 'hype' },
      }),
    ],
    shuffleFrequency: 'fast',
    lookId: 'warm',
    lookIntensity: 0.35,
  };
  const loaded = roundTripProject(storedProject({ autoBase }));
  assert.deepEqual(loaded.edl.autoBase, autoBase);
  // Explicit 0 intensity is a real captured value, not absent.
  const zero = roundTripProject(
    storedProject({ autoBase: { ...autoBase, lookIntensity: 0 } }),
  );
  assert.equal(zero.edl.autoBase.lookIntensity, 0);
});

test('autoBase: lookIntensity clamps 0..1; junk drops the field, never the base', () => {
  const withIntensity = (lookIntensity) =>
    roundTripProject(
      storedProject({
        autoBase: { segments: [baseSegment('base-a', 0)], lookId: 'warm', lookIntensity },
      }),
    ).edl.autoBase;
  assert.equal(withIntensity(1.7).lookIntensity, 1);
  assert.equal(withIntensity(-0.2).lookIntensity, 0);
  for (const junk of ['0.5', null, true, {}]) {
    const base = withIntensity(junk);
    assert.ok(base, `base survives lookIntensity ${JSON.stringify(junk)}`);
    assert.equal('lookIntensity' in base, false, 'junk intensity drops to absent');
    assert.equal(base.lookId, 'warm');
  }
});

test('autoBase: over the 2048 cap drops WHOLE, never a truncated base', () => {
  const segments = Array.from({ length: 2049 }, (_, i) =>
    baseSegment(`base-${i}`, i * 60),
  );
  const loaded = roundTripProject(storedProject({ autoBase: { segments, lookId: 'warm' } }));
  assert.equal('autoBase' in loaded.edl, false, 'over-cap snapshot dropped whole');
  assert.equal(loaded.edl.segments.length, 2, 'live edit untouched');
  // Exactly at the cap the snapshot survives entire.
  const atCap = roundTripProject(
    storedProject({ autoBase: { segments: segments.slice(0, 2048) } }),
  );
  assert.equal(atCap.edl.autoBase.segments.length, 2048);
});

test('autoBase: junk entries sanitise at original index (no shift into index 0)', () => {
  const transitionIn = { kind: 'dip', durationFrames: 12 };
  const loaded = roundTripProject(
    storedProject({
      autoBase: {
        segments: [
          'junk',
          baseSegment('base-b', 60, { transitionIn }),
          { id: 'broken' },
          baseSegment('base-c', 120, { transitionIn }),
        ],
      },
    }),
  );
  assert.deepEqual(
    loaded.edl.autoBase.segments.map((s) => s.id),
    ['base-b', 'base-c'],
    'junk entries drop individually',
  );
  // base-b was stored at index 1: its entry boundary is real and
  // must not be stripped by the junk ahead of it.
  assert.deepEqual(loaded.edl.autoBase.segments[0].transitionIn, transitionIn);
  assert.deepEqual(loaded.edl.autoBase.segments[1].transitionIn, transitionIn);
  // A genuine index-0 segment still loses its (boundary-less)
  // transition, junk later in the list notwithstanding.
  const first = roundTripProject(
    storedProject({
      autoBase: {
        segments: [baseSegment('base-a', 0, { transitionIn }), null, baseSegment('base-b', 60, { transitionIn })],
      },
    }),
  );
  assert.equal('transitionIn' in first.edl.autoBase.segments[0], false);
  assert.deepEqual(first.edl.autoBase.segments[1].transitionIn, transitionIn);
});

test('legacy: project without cutOn/autoBase/provenance hydrates byte-identically', () => {
  const legacy = storedProject();
  const loaded = roundTripProject(legacy);
  assert.equal(JSON.stringify(loaded), JSON.stringify(legacy));
  assert.equal('cutOn' in loaded, false, "absent cutOn stays absent (store reads 'beat')");
  assert.equal('autoBase' in loaded.edl, false);
  assert.equal('autoPlacements' in loaded.edl, false);
  // A known cutOn round-trips; junk drops back to absent = beat.
  assert.equal(roundTripProject(storedProject({}, { cutOn: 'kick' })).cutOn, 'kick');
  assert.equal('cutOn' in roundTripProject(storedProject({}, { cutOn: 'loud' })), false);
});

// ---------------------------------------------------------------------
// Edit-mode carry audit: every re-cut (fast cuts / repeat /
// stutter / fast–slow–fast) carries the whole per-cut layer —
// mask layer + maskAutoPresetId stamp, backgroundOpacity,
// cloneTakeId, personTransform, videoEffects, speed — while
// transitionIn is stripped by design (the editor re-applies the
// Auto combo after a rhythm re-cut) and maskEnabled drops only
// on fast-cut pieces reassigned to another take (plate rule).
// ---------------------------------------------------------------------

test('modes: carry audit — per-cut layer rides every piece, transitions strip', () => {
  const layer = {
    maskEnabled: false,
    maskEffect: { mode: 'hearts' },
    outlineOnly: true,
    maskAutoPresetId: 'hype',
    backgroundOpacity: 0.5,
    cloneTakeId: 'wild',
    personTransform: { scale: 1.2, offsetX: 0.1, offsetY: -0.1 },
    videoEffects: [fxShake()],
    speed: 0.5,
  };
  const edl = maskEdl([
    { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 60, ...layer },
    {
      id: 'b', takeId: 'mid', sourceStartFrame: 60, durationFrames: 60, ...layer,
      transitionIn: { kind: 'dip', durationFrames: 12, autoPresetId: 'hype' },
    },
  ]);
  const assertLayer = (segments, label) => {
    assert.ok(segments.length > 0, label);
    for (const s of segments) {
      assert.equal(s.maskEffect?.mode, 'hearts', `${label}/${s.id} mask layer`);
      assert.equal(s.outlineOnly, true, `${label}/${s.id} outlineOnly`);
      assert.equal(s.maskAutoPresetId, 'hype', `${label}/${s.id} stamp`);
      assert.equal(s.backgroundOpacity, 0.5, `${label}/${s.id} opacity`);
      assert.equal(s.cloneTakeId, 'wild', `${label}/${s.id} clone`);
      assert.deepEqual(s.personTransform, layer.personTransform, `${label}/${s.id} framing`);
      assert.equal(s.videoEffects?.length, 1, `${label}/${s.id} videoEffects`);
      assert.equal('transitionIn' in s, false, `${label}/${s.id} transition stripped by design`);
    }
  };

  // Fast cuts: layer rides even reassigned pieces; maskEnabled
  // (plate-specific) survives only on the piece's original take.
  const fast = applyFastCuts(edl, ['calm', 'mid']);
  assertLayer(fast.segments, 'fast');
  for (const s of fast.segments) {
    assert.equal(s.speed, 0.5, `fast/${s.id} speed`);
    const originalTake = s.id.startsWith('a') ? 'calm' : 'mid';
    if (s.takeId === originalTake) assert.equal(s.maskEnabled, false, `fast/${s.id} own take keeps override`);
    else assert.equal('maskEnabled' in s, false, `fast/${s.id} reassigned piece inherits plate`);
  }

  // Repeat + stutter: same cut, same take — everything rides,
  // maskEnabled included.
  for (const [label, options] of [['repeat', REPEAT_MODE], ['stutter', STUTTER_MODE]]) {
    const looped = applyRepeat(edl, 'a', 0, options);
    assertLayer(looped.segments, label);
    for (const s of looped.segments) {
      assert.equal(s.speed, 0.5, `${label}/${s.id} speed`);
      assert.equal(s.maskEnabled, false, `${label}/${s.id} maskEnabled`);
    }
  }

  // Fast–slow–fast: layer rides; the middle stretch's speed is
  // the mode's own 0.5x (here coincidentally the stored speed).
  const fsf = applyFastSlowFast(edl, ['calm', 'mid'], 240);
  assertLayer(fsf.segments, 'fast-slow-fast');
});

test('modes: repeat target maps by timeline frame after a base restore', () => {
  const restored = maskEdl([
    { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 60 },
    { id: 'b', takeId: 'mid', sourceStartFrame: 60, durationFrames: 60 },
    { id: 'c', takeId: 'wild', sourceStartFrame: 120, durationFrames: 60 },
  ]);
  // Selected was a rhythm piece of b in the pre-restore cut: its
  // id is gone from the restored base, its timeline frame is not.
  assert.equal(
    repeatTargetSegmentId(restored.segments, { id: 'b-r2', timelineStartFrame: 90 }),
    'b',
  );
  // Exact id wins even when the frame points elsewhere.
  assert.equal(
    repeatTargetSegmentId(restored.segments, { id: 'c', timelineStartFrame: 10 }),
    'c',
  );
  // No selection = first cut (historical fallback); a frame past
  // the rebuilt end clamps to the last cut, never back to first.
  assert.equal(repeatTargetSegmentId(restored.segments, null), 'a');
  assert.equal(
    repeatTargetSegmentId(restored.segments, { id: 'gone', timelineStartFrame: 999 }),
    'c',
  );
  assert.equal(repeatTargetSegmentId([], { id: 'a', timelineStartFrame: 0 }), undefined);
  // And the mapped id loops b, not the first cut.
  const looped = applyRepeat(
    restored,
    repeatTargetSegmentId(restored.segments, { id: 'b-s1', timelineStartFrame: 75 }),
    0,
    REPEAT_MODE,
  );
  assert.ok(looped.segments.some((s) => s.id === 'b-r2'), 'b looped');
  assert.ok(!looped.segments.some((s) => s.id === 'a-r2'), 'a not looped');
});
