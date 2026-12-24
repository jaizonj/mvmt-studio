/**
 * Node tests for the matte-cache pure logic (src/lib/matteCache.ts)
 * + recipe single-source drift checks against the Swift engine.
 * Audit: docs/audits/ai-isolation-matte-cache.md.
 * Run with: npm run test:matte-cache
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  PERSON_MASK_RECIPE,
  matteSourceTime,
  matteStoredSize,
  matteBitrate,
  matteBytesPerMinute,
  matteTempFlowBytes,
  planMatteEviction,
  isValidMatteIndex,
  orderMatteQueue,
} = require('./.build-matte-cache/src/lib/matteCache.js');

const root = path.join(__dirname, '..');
const swift = fs.readFileSync(
  path.join(root, 'modules/mvmt-compositor/ios/PersonMaskEngine.swift'),
  'utf8',
);
const transitions = fs.readFileSync(
  path.join(root, 'modules/mvmt-compositor/ios/Transitions.swift'),
  'utf8',
);

function swiftConst(name) {
  const m = swift.match(new RegExp(`static let ${name} = ([0-9_.]+)`));
  assert.ok(m, `Swift constant ${name} exists`);
  return Number(m[1].replace(/_/g, ''));
}

test('recipe single source: Swift mirrors PERSON_MASK_RECIPE', () => {
  assert.equal(swiftConst('recipeVersion'), PERSON_MASK_RECIPE.version);
  assert.equal(swiftConst('defaultFps'), PERSON_MASK_RECIPE.fps);
  assert.equal(swiftConst('maskShortEdge'), PERSON_MASK_RECIPE.maskShortEdge);
  assert.equal(swiftConst('maskLongEdge'), PERSON_MASK_RECIPE.maskLongEdge);
  assert.equal(swiftConst('maskLongEdgeCap'), PERSON_MASK_RECIPE.maskLongEdgeCap);
  assert.equal(swiftConst('cacheCeilingBytes'), PERSON_MASK_RECIPE.cacheCeilingBytes);
  assert.equal(swiftConst('bitrateFactor'), PERSON_MASK_RECIPE.bitrateFactor);
  assert.equal(swiftConst('bitrateMin'), PERSON_MASK_RECIPE.bitrateMin);
  assert.equal(swiftConst('bitrateMax'), PERSON_MASK_RECIPE.bitrateMax);
  assert.match(swift, new RegExp(`defaultQuality = "${PERSON_MASK_RECIPE.quality}"`));
});

test('cache key folds every baked constant (no stale matte on edit)', () => {
  const keyPart = swift.slice(swift.indexOf('var keyPart'), swift.indexOf('static func recipe'));
  for (const name of [
    'recipeVersion', 'maskShortEdge', 'maskLongEdge', 'maskLongEdgeCap',
    'cutDiffThreshold', 'emaAlphaStill', 'emaAlphaFast', 'emaAlphaNoFlow',
    'emaAlphaDisagree', 'flowSign', 'bitrateFactor',
  ]) {
    assert.ok(keyPart.includes(name), `keyPart folds ${name}`);
  }
  // Composite-time edge refinement is not baked: absent from the key.
  assert.ok(!keyPart.includes('MaskEdge'));
});

test('no second recipe literals in Transitions defaults/fallback', () => {
  assert.ok(!/maskFps: Double = 15/.test(transitions));
  assert.ok(!/maskQuality: String = "balanced"/.test(transitions));
  assert.ok(transitions.includes('PersonMaskEngine.defaultFps'));
  assert.ok(transitions.includes('PersonMaskEngine.defaultQuality'));
});

test('export pin/lease exists native + bridge + export gate', () => {
  assert.ok(swift.includes('static func pin('));
  assert.ok(swift.includes('pinnedDirectoryNames()'));
  const bridge = fs.readFileSync(
    path.join(root, 'modules/mvmt-compositor/src/index.ts'), 'utf8');
  assert.ok(bridge.includes('pinPersonMaskCacheNative'));
  const exportTsx = fs.readFileSync(
    path.join(root, 'src/app/project/export.tsx'), 'utf8');
  assert.ok(exportTsx.includes('pinPersonMasksForExport'));
  assert.ok(exportTsx.includes('unpinPersonMasksForExport'));
  assert.ok(exportTsx.includes("priority: 'high'"));
});

test('trim/speed/shuffle never invalidate: source-time mapping', () => {
  // Same source frame reached via different trims/speeds reads the
  // same matte time.
  const a = matteSourceTime({
    clipStartSeconds: 10, compositionTimeSeconds: 14,
    clipTimelineStartSeconds: 12, speed: 1,
  });
  const b = matteSourceTime({
    clipStartSeconds: 8, compositionTimeSeconds: 16,
    clipTimelineStartSeconds: 12, speed: 1,
  });
  assert.equal(a, 12);
  assert.equal(b, 12);
  // 2x speed: 1 composition second advances 2 source seconds.
  assert.equal(
    matteSourceTime({
      clipStartSeconds: 10, compositionTimeSeconds: 13,
      clipTimelineStartSeconds: 12, speed: 2,
    }),
    12,
  );
  // Slow-mo interpolates between baked frames (provider blends).
  assert.equal(
    matteSourceTime({
      clipStartSeconds: 10, compositionTimeSeconds: 14,
      clipTimelineStartSeconds: 12, speed: 0.5,
    }),
    11,
  );
});

test('stored size: 9:16, 16:9, square, ultrawide cap', () => {
  assert.deepEqual(matteStoredSize(1080, 1920), { width: 540, height: 960 });
  assert.deepEqual(matteStoredSize(1920, 1080), { width: 960, height: 540 });
  assert.deepEqual(matteStoredSize(1080, 1080), { width: 960, height: 960 });
  const wide = matteStoredSize(3840, 1080);
  assert.ok(wide.width <= PERSON_MASK_RECIPE.maskLongEdgeCap);
});

test('storage per minute from code params', () => {
  // 540x960 @ baked 30fps: 518400*30*0.11 = 1,710,720 bps.
  assert.equal(matteBitrate(540, 960, 30), 1_710_720);
  const perMin = matteBytesPerMinute(1080, 1920);
  assert.ok(Math.abs(perMin - 12_830_400) < 1, `9:16 ${perMin} B/min`);
  // 600MB ceiling holds ~47 minutes of 9:16 mattes.
  const minutes = PERSON_MASK_RECIPE.cacheCeilingBytes / perMin;
  assert.ok(minutes > 45 && minutes < 49, `${minutes} min`);
  // Square takes cost more (960x960).
  assert.ok(matteBytesPerMinute(1080, 1080) > perMin);
  // Bitrate clamps hold at extremes.
  assert.equal(matteBitrate(100, 100, 30), PERSON_MASK_RECIPE.bitrateMin);
  assert.equal(matteBitrate(4000, 4000, 60), PERSON_MASK_RECIPE.bitrateMax);
});

test('temp flow bytes dwarf the finished cache (disk-pressure note)', () => {
  const temp60 = matteTempFlowBytes(1080, 1920, 60);
  // 270x480x2B records x2 directions x ~900 samples.
  assert.ok(temp60 > 400_000_000, `${temp60}`);
  assert.ok(temp60 > matteBytesPerMinute(1080, 1920) * 20);
});

test('eviction: invalid first, then LRU, protected never evicted', () => {
  const entries = [
    { name: 'new-valid', bytes: 300, modifiedMs: 300, valid: true },
    { name: 'old-valid', bytes: 300, modifiedMs: 100, valid: true },
    { name: 'stale-recipe', bytes: 300, modifiedMs: 999, valid: false },
    { name: 'pinned-export', bytes: 300, modifiedMs: 1, valid: true },
  ];
  // Ceiling 600: stale first (even though newest), then oldest
  // valid — but pinned is protected, so new-valid goes instead
  // of pinned; total lands at 600 with pinned+old-valid kept...
  // order: stale(900->600 stop? valid check) — after stale,
  // total=900>600, pinned skipped, old-valid evicted -> 600.
  assert.deepEqual(
    planMatteEviction(entries, 600, new Set(['pinned-export'])),
    ['stale-recipe', 'old-valid'],
  );
  // Under ceiling: only invalid evicted.
  assert.deepEqual(planMatteEviction(entries, 10_000, new Set()), ['stale-recipe']);
  // Everything protected: soft ceiling, nothing evicted.
  assert.deepEqual(
    planMatteEviction(entries, 1, new Set(entries.map((e) => e.name))),
    [],
  );
});

test('corrupt/partial index reads as missing (recompute, not ready)', () => {
  const good = {
    version: PERSON_MASK_RECIPE.version, width: 540, height: 960,
    bakedFps: 30, sampleCount: 450, frameCount: 899, durationSeconds: 30,
  };
  assert.equal(isValidMatteIndex(good, 6_000_000), true);
  assert.equal(isValidMatteIndex({ ...good, version: good.version - 1 }, 6_000_000), false);
  assert.equal(isValidMatteIndex(good, 512), false); // stub mask.mov
  assert.equal(isValidMatteIndex({ ...good, frameCount: 100 }, 6_000_000), false);
  assert.equal(isValidMatteIndex({ ...good, width: 0 }, 6_000_000), false);
  assert.equal(isValidMatteIndex({}, 6_000_000), false);
});

test('queue: visible/export (high) before queued normal, FIFO in tier', () => {
  const items = [
    { value: 'bg-1', priority: 'normal', seq: 0 },
    { value: 'bg-2', priority: 'normal', seq: 1 },
    { value: 'visible', priority: 'high', seq: 2 },
    { value: 'bg-3', priority: 'normal', seq: 3 },
    { value: 'export', priority: 'high', seq: 4 },
  ];
  assert.deepEqual(orderMatteQueue(items), ['visible', 'export', 'bg-1', 'bg-2', 'bg-3']);
});
