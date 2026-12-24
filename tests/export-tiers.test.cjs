const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const {
  EXPORT_TIERS,
  estimateExportTier,
  sanitizeExportTier,
  stageCanvasForTier,
  tierVideoBitrateBps,
  withTierMaskRecipe,
} = require('./.build-export-tiers/src/lib/exportTiers.js');

const DELIVERY = { width: 1080, height: 1920 };

test('tier config: standard single-pass, hq multi-pass, max supersample+lanczos+hi-res mask', () => {
  assert.equal(EXPORT_TIERS.standard.multiPass, false);
  assert.equal(EXPORT_TIERS.hq.multiPass, true);
  assert.equal(EXPORT_TIERS.hq.supersample, 1);
  assert.equal(EXPORT_TIERS.max.multiPass, true);
  assert.equal(EXPORT_TIERS.max.supersample, 1.25);
  assert.equal(EXPORT_TIERS.max.downscale, 'lanczos');
  assert.deepEqual(EXPORT_TIERS.max.mask, { fps: 30, quality: 'accurate', maskShortEdge: 1080 });
  assert.deepEqual(EXPORT_TIERS.standard.mask, EXPORT_TIERS.hq.mask);
  assert.equal(sanitizeExportTier('max'), 'max');
  assert.equal(sanitizeExportTier('ultra'), 'standard');
  assert.equal(sanitizeExportTier(undefined), 'standard');
});

test('stage canvas: max 1.25x even dims, others identity', () => {
  assert.deepEqual(stageCanvasForTier('max', DELIVERY), { width: 1350, height: 2400 });
  assert.deepEqual(stageCanvasForTier('max', { width: 1920, height: 1080 }), {
    width: 2400,
    height: 1350,
  });
  assert.deepEqual(stageCanvasForTier('hq', DELIVERY), DELIVERY);
  assert.deepEqual(stageCanvasForTier('standard', DELIVERY), DELIVERY);
  const odd = stageCanvasForTier('max', { width: 1082, height: 1350 });
  assert.equal(odd.width % 2, 0);
  assert.equal(odd.height % 2, 0);
});

test('bitrate: standard null, hq/max bppf with floor+cap', () => {
  assert.equal(tierVideoBitrateBps('standard', DELIVERY, 60), null);
  // 1080x1920x60x0.25 = 31,104,000
  assert.equal(tierVideoBitrateBps('hq', DELIVERY, 60), 31_104_000);
  // 1080x1920x60x0.35 = 43,545,600
  assert.equal(tierVideoBitrateBps('max', DELIVERY, 60), 43_545_600);
  // Floor: small canvas still gets the transparency floor.
  assert.equal(tierVideoBitrateBps('hq', { width: 540, height: 960 }, 30), 16_000_000);
  assert.equal(tierVideoBitrateBps('max', { width: 540, height: 960 }, 30), 24_000_000);
  // Cap: 4K60 cannot run away.
  assert.equal(tierVideoBitrateBps('hq', { width: 2160, height: 3840 }, 60), 50_000_000);
  assert.equal(tierVideoBitrateBps('max', { width: 2160, height: 3840 }, 60), 80_000_000);
});

test('estimate: measured factors (duration x bitrate, pixel-pass work)', () => {
  const hq = estimateExportTier({
    tier: 'hq', delivery: DELIVERY, frameRate: 60, durationSeconds: 30,
    formatBitrateBps: 16_000_000,
  });
  assert.equal(hq.videoBitrateBps, 31_104_000);
  assert.equal(hq.bytes, Math.round(((31_104_000 + 192_000) * 30) / 8));
  assert.equal(hq.workFactor, 2);
  const max = estimateExportTier({
    tier: 'max', delivery: DELIVERY, frameRate: 60, durationSeconds: 30,
    formatBitrateBps: null,
  });
  assert.equal(max.workFactor, (1350 * 2400 + 1080 * 1920) / (1080 * 1920));
  assert.deepEqual(max.stageCanvas, { width: 1350, height: 2400 });
  const std = estimateExportTier({
    tier: 'standard', delivery: DELIVERY, frameRate: 60, durationSeconds: 30,
    formatBitrateBps: 16_000_000,
  });
  assert.equal(std.workFactor, 1);
  assert.equal(std.videoBitrateBps, 16_000_000);
  // Target size wins outright.
  const targeted = estimateExportTier({
    tier: 'max', delivery: DELIVERY, frameRate: 60, durationSeconds: 30,
    formatBitrateBps: null, targetSizeMB: 25,
  });
  assert.equal(targeted.bytes, 25_000_000);
});

test('mask recipe stamp: max only, background clips only, no mutation', () => {
  const request = {
    clips: [
      { background: { kind: 'poster', maskFps: 15, maskQuality: 'auto' } },
      { background: undefined },
      {},
    ],
  };
  const stamped = withTierMaskRecipe(request, 'max');
  assert.equal(stamped.clips[0].background.maskFps, 30);
  assert.equal(stamped.clips[0].background.maskQuality, 'accurate');
  assert.equal(stamped.clips[0].background.maskShortEdge, 1080);
  assert.equal(stamped.clips[1].background, undefined);
  assert.equal(request.clips[0].background.maskFps, 15);
  assert.equal(withTierMaskRecipe(request, 'hq'), request);
  assert.equal(withTierMaskRecipe(request, 'standard'), request);
});

test('native mirrors: progress weights, supersample clamp, lanczos, mask recipe', () => {
  const root = path.join(__dirname, '..');
  const moduleSwift = fs.readFileSync(
    path.join(root, 'modules/mvmt-compositor/ios/MvmtCompositorModule.swift'), 'utf8');
  assert.match(moduleSwift, /exportTier == "max" \? 0\.45 : exportTier == "hq" \? 0\.55 : 0\.8/);
  assert.match(moduleSwift, /min\(1\.5, max\(1\.0, requestedSupersample\)\)/);
  assert.match(moduleSwift, /CILanczosScaleTransform/);
  assert.match(moduleSwift, /deferOverlays: multiPass/);
  assert.match(moduleSwift, /appliedExportTier = exportTier/);
  const maskSwift = fs.readFileSync(
    path.join(root, 'modules/mvmt-compositor/ios/PersonMaskEngine.swift'), 'utf8');
  assert.match(maskSwift, /var maskShortEdge: Int/);
  // Standard recipe key stays byte-identical (540|960|1280).
  assert.match(maskSwift, /maskShortEdge \* 16 \/ 9/);
});

const {
  stageCacheKey,
  estimateStageBytes,
  stageCacheFeasibility,
  stageCacheEvictions,
  STAGE_CACHE_POLICY,
} = require('./.build-export-tiers/src/lib/stageCache.js');

test('stage cache key: pass-2-only changes hit, stage changes miss', () => {
  const base = {
    canvasWidth: 1350, canvasHeight: 2400, frameRate: 60,
    audioUri: 'file:///song.m4a',
    clips: [{ uri: 'file:///take1.mov', start: 0, look: { id: 'warm' }, lookIsOverride: true,
      background: { kind: 'poster', maskFps: 30, maskQuality: 'accurate', maskShortEdge: 1080 } }],
    look: { id: 'warm' }, lyrics: { lines: [{ text: 'a' }] },
    watermarkEnabled: true, exportVideoBitrate: 43_545_600, exportTier: 'max',
  };
  const key = stageCacheKey(base);
  // Grade / lyrics / watermark / encode-only tweaks: same stage.
  assert.equal(stageCacheKey({ ...base, look: { id: 'cold' }, lyrics: null,
    watermarkEnabled: false, exportVideoBitrate: 16_000_000, exportTargetSizeMB: 25 }), key);
  assert.equal(stageCacheKey({ ...base,
    clips: [{ ...base.clips[0], look: null, lookIsOverride: false }] }), key);
  // Key order does not matter.
  assert.equal(stageCacheKey(Object.fromEntries(Object.entries(base).reverse())), key);
  // Stage-baked changes miss: canvas, mask recipe, trim, audio.
  assert.notEqual(stageCacheKey({ ...base, canvasWidth: 1080 }), key);
  assert.notEqual(stageCacheKey({ ...base,
    clips: [{ ...base.clips[0], background: { ...base.clips[0].background, maskShortEdge: 540 } }] }), key);
  assert.notEqual(stageCacheKey({ ...base,
    clips: [{ ...base.clips[0], start: 0.5 }] }), key);
  assert.notEqual(stageCacheKey({ ...base, audioUri: 'file:///other.m4a' }), key);
});

test('stage cache feasibility: honest range, ceiling + free-space guards', () => {
  const max30 = { stageCanvas: { width: 1350, height: 2400 }, frameRate: 60, durationSeconds: 30 };
  const est = estimateStageBytes(max30);
  assert.ok(est.lowBytes > 200_000_000 && est.highBytes < 600_000_000, JSON.stringify(est));
  assert.equal(stageCacheFeasibility({ ...max30, freeBytes: 8_000_000_000 }).feasible, true);
  assert.equal(stageCacheFeasibility({ ...max30, freeBytes: 500_000_000 }).feasible, false);
  // A 3-minute Max stage busts the ceiling on the high estimate.
  const long = stageCacheFeasibility({ ...max30, durationSeconds: 180, freeBytes: null });
  assert.equal(long.feasible, false);
  assert.match(long.reason, /ceiling/);
});

test('stage cache evictions: LRU, ceiling + count, keep just-written', () => {
  const mb = 1_000_000;
  const entries = [
    { key: 'old', bytes: 500 * mb, lastUsedAtMs: 1 },
    { key: 'mid', bytes: 500 * mb, lastUsedAtMs: 2 },
    { key: 'new', bytes: 500 * mb, lastUsedAtMs: 3 },
  ];
  assert.ok(STAGE_CACHE_POLICY.ceilingBytes < 1500 * mb);
  assert.deepEqual(stageCacheEvictions(entries, 'new'), ['old']);
  assert.deepEqual(stageCacheEvictions(entries.slice(1), 'new'), []);
});
