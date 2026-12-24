/**
 * Node tests for chroma keying config + matte math
 * (src/lib/chromaKey.ts), mirrored natively in ChromaKey.swift
 * (kernel math must match exactly).
 * Run with: npm run test:chroma-key
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  KEYING_DEFAULTS,
  KEY_COLOR_PRESETS,
  sanitizeKeying,
  resolvedKeying,
  keyingNeedsAiMask,
  hexToRgb,
  rgbToYCbCr,
  chromaPixel,
  combineAlpha,
  cleanupPixel,
} = require('./.build-chroma-key/src/lib/chromaKey.js');

const params = { tolerance: 0.35, softness: 0.35, spill: 0.7, shadow: 0.4 };
const green = hexToRgb('#00B140');
const blue = hexToRgb('#0047BB');
const px = (hex, key = green, p = params) => chromaPixel(hexToRgb(hex), key, p);

test('ai / malformed keying sanitises to absent (AI segmentation)', () => {
  assert.equal(sanitizeKeying(undefined), undefined);
  assert.equal(sanitizeKeying(null), undefined);
  assert.equal(sanitizeKeying('chroma'), undefined);
  assert.equal(sanitizeKeying({ mode: 'ai', tolerance: 0.9 }), undefined);
  assert.equal(sanitizeKeying({ mode: 'luma' }), undefined);
  assert.equal(resolvedKeying(undefined), undefined);
  assert.equal(keyingNeedsAiMask(undefined), true);
});

test('sanitize is sparse: defaults drop, non-defaults clamp/uppercase', () => {
  assert.deepEqual(sanitizeKeying({ mode: 'chroma' }), { mode: 'chroma' });
  assert.deepEqual(
    sanitizeKeying({
      mode: 'chroma',
      keyColor: KEYING_DEFAULTS.keyColor.toLowerCase(),
      tolerance: KEYING_DEFAULTS.tolerance,
      softness: KEYING_DEFAULTS.softness,
      spill: KEYING_DEFAULTS.spill,
      shadow: KEYING_DEFAULTS.shadow,
    }),
    { mode: 'chroma' },
  );
  assert.deepEqual(
    sanitizeKeying({
      mode: 'combined',
      keyColor: '#0047bb',
      tolerance: 7,
      softness: -1,
      spill: 'lots',
      shadow: 0,
      combine: 'union',
    }),
    {
      mode: 'combined',
      keyColor: '#0047BB',
      tolerance: 1,
      softness: 0,
      shadow: 0,
      combine: 'union',
    },
  );
  // Bad hex drops to the green default (absent), never trusted.
  assert.deepEqual(sanitizeKeying({ mode: 'chroma', keyColor: 'green' }), {
    mode: 'chroma',
  });
  // combine is combined-only and only 'union' is stored.
  assert.deepEqual(sanitizeKeying({ mode: 'chroma', combine: 'union' }), {
    mode: 'chroma',
  });
  assert.deepEqual(sanitizeKeying({ mode: 'combined', combine: 'intersect' }), {
    mode: 'combined',
  });
  // Idempotent.
  const once = sanitizeKeying({ mode: 'combined', tolerance: 0.5, combine: 'union' });
  assert.deepEqual(sanitizeKeying(once), once);
});

test('resolvedKeying fills every default for the payload', () => {
  assert.deepEqual(resolvedKeying({ mode: 'chroma' }), {
    mode: 'chroma',
    keyColor: '#00B140',
    tolerance: 0.35,
    softness: 0.35,
    spill: 0.7,
    shadow: 0.4,
    combine: 'intersect',
  });
  assert.equal(resolvedKeying({ mode: 'combined', combine: 'union' }).combine, 'union');
  assert.equal(keyingNeedsAiMask({ mode: 'chroma' }), false);
  assert.equal(keyingNeedsAiMask({ mode: 'combined' }), true);
  assert.deepEqual(
    KEY_COLOR_PRESETS.map((p) => p.id),
    ['green', 'blue'],
  );
});

test('YCbCr: neutral colours have ~zero chroma', () => {
  for (const hex of ['#000000', '#808080', '#FFFFFF']) {
    const { cb, cr } = rgbToYCbCr(hexToRgb(hex));
    assert.ok(Math.abs(cb) < 1e-9 && Math.abs(cr) < 1e-9, hex);
  }
});

test('matte: lit screen keys out, foreground stays opaque', () => {
  assert.equal(px('#00B140').alpha, 0);
  assert.equal(px('#19D65A').alpha, 0); // brighter screen
  assert.equal(px('#0047BB', blue).alpha, 0);
  for (const hex of ['#C68642', '#F1C27D', '#111111', '#F5F5F5', '#C1272D', '#2B4C9B', '#1A120B', '#E8C87A', '#8A8A8A']) {
    assert.equal(px(hex).alpha, 1, hex);
  }
  // Skin against a blue key: hue-close in projection, but the
  // key-amount gate keeps it opaque AND spill-free.
  const skinBlue = px('#C68642', blue);
  assert.equal(skinBlue.alpha, 1);
  assert.equal(skinBlue.spillProximity, 0);
});

test('matte: tolerance widens the key, softness widens the ramp', () => {
  // Teal-leaning pixel near green: partial at defaults.
  const near = '#00A878';
  const base = px(near).alpha;
  assert.ok(base > 0 && base < 1, `base ${base}`);
  assert.ok(px(near, green, { ...params, tolerance: 0.9 }).alpha < base);
  assert.ok(px(near, green, { ...params, tolerance: 0 }).alpha > base);
  // Hard ramp (softness 0) is nearer binary than the default.
  const hard = px(near, green, { ...params, softness: 0 }).alpha;
  assert.ok(Math.abs(hard - Math.round(hard)) <= Math.abs(base - Math.round(base)));
});

test('shadow: darkened key colour keeps partial alpha, shadow=0 keys it out', () => {
  const shadowPx = px('#006B26'); // ~60% screen green
  assert.ok(shadowPx.shadowWeight > 0.9, `weight ${shadowPx.shadowWeight}`);
  assert.ok(shadowPx.alpha > 0.1 && shadowPx.alpha < 0.35, `alpha ${shadowPx.alpha}`);
  assert.equal(px('#006B26', green, { ...params, shadow: 0 }).alpha, 0);
  // Lit screen and dark foreground are not shadow.
  assert.equal(px('#00B140').shadowWeight, 0);
  assert.equal(px('#111111').shadowWeight, 0);
  // Stronger shadow setting = stronger partial alpha.
  assert.ok(px('#006B26', green, { ...params, shadow: 1 }).alpha > shadowPx.alpha);
});

test('near-grey key: white wall keys out, its shadow is partial, skin stays', () => {
  const white = hexToRgb('#F5F5F5');
  assert.equal(px('#F5F5F5', white).alpha, 0);
  const wallShadow = px('#C9C9C9', white);
  assert.ok(wallShadow.alpha > 0.05 && wallShadow.alpha < 0.35);
  assert.equal(px('#C68642', white).alpha, 1);
  assert.equal(px('#111111', white).alpha, 1);
});

test('combine: intersect = min, union = max, off = chroma', () => {
  assert.equal(combineAlpha(0.8, 0.3, 'intersect'), 0.3);
  assert.equal(combineAlpha(0.8, 0.3, 'union'), 0.8);
  assert.equal(combineAlpha(0.8, 0.3, 'off'), 0.3);
  // Intersect sharpens where AI bleeds past the subject
  // (ai 0.4 outside, chroma 0) and AI removes a non-person
  // prop the key keeps (ai 0, chroma 1).
  assert.equal(combineAlpha(0.4, 0, 'intersect'), 0);
  assert.equal(combineAlpha(0, 1, 'intersect'), 0);
  // Union rescues same-hue clothing the key eats.
  assert.equal(combineAlpha(1, 0.2, 'union'), 1);
});

test('cleanup: spill desaturates/clamps near key hue, screen untouched', () => {
  // Green-spilled edge pixel (skin + green bounce).
  const spilled = hexToRgb('#8FA653');
  const cleaned = cleanupPixel(spilled, green, params);
  assert.ok(cleaned.g < spilled.g, JSON.stringify(cleaned));
  const sat = (c) => Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b);
  assert.ok(sat(cleaned) < sat(spilled) * 0.85);
  // spill = 0 and no shadow: identity on a non-shadow pixel.
  const untouched = cleanupPixel(spilled, green, { ...params, spill: 0, shadow: 0 });
  assert.deepEqual(untouched, spilled);
  // The lit screen keeps its true colour (alpha ~0 fade) so the
  // refiner's old-background estimate stays honest.
  assert.deepEqual(cleanupPixel(green, green, params), green);
  // Skin far from the key hue is (near-)untouched.
  const skin = hexToRgb('#C68642');
  const skinCleaned = cleanupPixel(skin, green, params);
  assert.ok(Math.abs(skinCleaned.r - skin.r) < 0.01);
});

test('cleanup: shadow colour neutralises toward dark grey', () => {
  const shadowRgb = hexToRgb('#006B26');
  const cleaned = cleanupPixel(shadowRgb, green, { ...params, shadow: 1 });
  const sat = Math.max(cleaned.r, cleaned.g, cleaned.b) - Math.min(cleaned.r, cleaned.g, cleaned.b);
  assert.ok(sat < 0.02, `sat ${sat}`);
  assert.ok(cleaned.g < shadowRgb.g);
});
