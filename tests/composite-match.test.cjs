/**
 * Node tests for pro compositing match config + maths
 * (src/lib/compositeMatch.ts), mirrored natively in
 * CompositeMatch.swift. Run with: npm run test:composite-match
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  COMPOSITE_MATCH_DEFAULTS,
  COMPOSITE_MATCH_OFF,
  newBackgroundComposite,
  plateColorGains,
  resolvedCompositeMatch,
  sanitizeCompositeMatch,
  shadowThrow,
  withCompositeMatchValue,
} = require('./.build-composite-match/src/lib/compositeMatch.js');

test('defaults subtle; absent composite is OFF (legacy look preserved)', () => {
  assert.deepEqual(COMPOSITE_MATCH_DEFAULTS, {
    shadow: 0.35,
    shadowOffset: 0.35,
    colorMatch: 0.3,
  });
  // Migration: absent (pre-existing stored background) resolves
  // OFF, present-but-empty opts in at the subtle defaults, and a
  // newly created background stamps the defaults explicitly.
  assert.deepEqual(COMPOSITE_MATCH_OFF, {
    shadow: 0,
    shadowOffset: 0.35,
    colorMatch: 0,
  });
  assert.deepEqual(resolvedCompositeMatch(undefined), COMPOSITE_MATCH_OFF);
  assert.deepEqual(resolvedCompositeMatch({}), COMPOSITE_MATCH_DEFAULTS);
  assert.deepEqual(newBackgroundComposite(), COMPOSITE_MATCH_DEFAULTS);
});

test('sanitize keeps explicit defaults (opt-in marker), drops malformed, clamps', () => {
  assert.equal(sanitizeCompositeMatch(undefined), undefined);
  assert.deepEqual(sanitizeCompositeMatch({ shadow: 0.35, colorMatch: 0.3 }), {
    shadow: 0.35,
    colorMatch: 0.3,
  });
  assert.deepEqual(sanitizeCompositeMatch({}), {});
  assert.deepEqual(sanitizeCompositeMatch({ shadow: 'x', bogus: 1 }), {});
  assert.deepEqual(sanitizeCompositeMatch({ shadow: 0, shadowOffset: 2, colorMatch: -1 }), {
    shadow: 0,
    shadowOffset: 1,
    colorMatch: 0,
  });
});

test('patching absent starts from OFF; patching present keeps other fields', () => {
  // Sliding Shadow on a legacy project must not switch colour
  // match on: the patch base is OFF, stored explicitly.
  const custom = withCompositeMatchValue(undefined, 'shadow', 0.8);
  assert.deepEqual(custom, { shadow: 0.8, shadowOffset: 0.35, colorMatch: 0 });
  assert.deepEqual(withCompositeMatchValue(custom, 'shadow', 0.35), {
    shadow: 0.35,
    shadowOffset: 0.35,
    colorMatch: 0,
  });
  assert.deepEqual(resolvedCompositeMatch(custom), {
    shadow: 0.8,
    shadowOffset: 0.35,
    colorMatch: 0,
  });
  assert.deepEqual(
    resolvedCompositeMatch(withCompositeMatchValue({}, 'shadow', 0.8)),
    { shadow: 0.8, shadowOffset: 0.35, colorMatch: 0.3 },
  );
});

test('warm plate warms the person, cool plate cools, caps hold', () => {
  const warm = plateColorGains({ r: 0.8, g: 0.5, b: 0.25 }, 0.3);
  assert.ok(warm.r > 1 && warm.b < 1, JSON.stringify(warm));
  const cool = plateColorGains({ r: 0.25, g: 0.5, b: 0.8 }, 0.3);
  assert.ok(cool.b > 1 && cool.r < 1, JSON.stringify(cool));
  const neon = plateColorGains({ r: 1, g: 0, b: 0.6 }, 1);
  for (const v of Object.values(neon)) assert.ok(v >= 0.85 && v <= 1.18, `${v}`);
});

test('neutral plate is near-identity; black plate and amount 0 are identity', () => {
  const neutral = plateColorGains({ r: 0.42, g: 0.42, b: 0.42 }, 1);
  for (const v of Object.values(neutral)) assert.ok(Math.abs(v - 1) < 0.01, `${v}`);
  assert.deepEqual(plateColorGains({ r: 0, g: 0, b: 0 }, 1), { r: 1, g: 1, b: 1 });
  assert.deepEqual(plateColorGains({ r: 0.9, g: 0.2, b: 0.1 }, 0), { r: 1, g: 1, b: 1 });
});

test('bright plate lifts exposure slightly, dark plate settles', () => {
  const bright = plateColorGains({ r: 0.9, g: 0.9, b: 0.9 }, 1);
  const dark = plateColorGains({ r: 0.1, g: 0.1, b: 0.1 }, 1);
  assert.ok(bright.r > 1 && bright.r <= 1.07, `${bright.r}`);
  assert.ok(dark.r < 1 && dark.r >= 0.93, `${dark.r}`);
});

test('shadow falls away from light, always downward, offset scales throw', () => {
  const upperLeft = shadowThrow({ x: -0.5, y: 0.5 }, 0.35);
  assert.ok(upperLeft.dx > 0 && upperLeft.dyDown > 0, JSON.stringify(upperLeft));
  const upperRight = shadowThrow({ x: 0.5, y: 0.5 }, 0.35);
  assert.ok(upperRight.dx < 0, JSON.stringify(upperRight));
  const lowLight = shadowThrow({ x: 0, y: -1 }, 0.35);
  assert.ok(lowLight.dyDown > 0 && lowLight.dyDown < upperLeft.dyDown);
  assert.ok(shadowThrow({ x: 0, y: 0 }, 1).dist > shadowThrow({ x: 0, y: 0 }, 0).dist);
  assert.equal(shadowThrow({ x: 0, y: 0 }, 0).dist, 6);
});
