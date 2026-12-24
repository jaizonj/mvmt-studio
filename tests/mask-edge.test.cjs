/**
 * Node tests for the one Edge slider mapping (src/lib/maskEdge.ts),
 * mirrored natively in MaskEdgeResolved.resolve
 * (modules/mvmt-compositor/ios/MaskEdgeQuality.swift).
 * Run with: npm run test:mask-edge
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  clampEdge,
  edgeMapping,
  edgeFromLegacyFeather,
  MASK_LEVELS,
} = require('./.build-mask-edge/src/lib/maskEdge.js');

test('spec defaults at Edge 0: choke 1.5px, feather σ0.8', () => {
  assert.deepEqual(edgeMapping(0), { chokePx: 1.5, featherSigma: 0.8 });
});

test('slider ends match the spec table', () => {
  assert.deepEqual(edgeMapping(-2), { chokePx: 3.5, featherSigma: 0.4 });
  assert.deepEqual(edgeMapping(2), { chokePx: -0.5, featherSigma: 1.6 });
});

test('tighter edge = more choke, less feather (monotonic)', () => {
  let prev = edgeMapping(-2);
  for (let e = -1.5; e <= 2; e += 0.5) {
    const cur = edgeMapping(e);
    assert.ok(cur.chokePx < prev.chokePx, `choke at ${e}`);
    assert.ok(cur.featherSigma > prev.featherSigma, `feather at ${e}`);
    prev = cur;
  }
});

test('out-of-range and non-finite values clamp to the slider', () => {
  assert.equal(clampEdge(99), 2);
  assert.equal(clampEdge(-99), -2);
  assert.equal(clampEdge(Number.NaN), 0);
  assert.equal(clampEdge('soft'), 0);
  assert.deepEqual(edgeMapping(99), edgeMapping(2));
});

test('legacy feather 0..1 converts to the same edge', () => {
  assert.equal(edgeFromLegacyFeather(0), -2);
  assert.equal(edgeFromLegacyFeather(1), 2);
  // Old default 0.35 was the spec default edge.
  assert.ok(Math.abs(edgeFromLegacyFeather(0.35)) < 0.1);
  assert.equal(edgeFromLegacyFeather(undefined), 0);
  assert.equal(edgeFromLegacyFeather('x'), 0);
});

test('levels constants are the spec values (core kills fade-through)', () => {
  assert.deepEqual(MASK_LEVELS, { black: 0.08, white: 0.82, coreWhite: 0.55 });
  // Anything Vision called >= white is fully opaque; the core
  // matte solidifies from coreWhite up.
  assert.ok(MASK_LEVELS.coreWhite < MASK_LEVELS.white);
});

const {
  sanitizeEdgeDetail,
  withEdgeDetailValue,
  resolvedEdgeDetail,
  defaultWrapForLightMatch,
  EDGE_DETAIL_DEFAULTS,
} = require('./.build-mask-edge/src/lib/maskEdge.js');

test('edge detail absent/malformed/all-default sanitizes to absent (byte-identical)', () => {
  assert.equal(sanitizeEdgeDetail(undefined), undefined);
  assert.equal(sanitizeEdgeDetail(null), undefined);
  assert.equal(sanitizeEdgeDetail('tight'), undefined);
  assert.equal(sanitizeEdgeDetail({}), undefined);
  assert.equal(sanitizeEdgeDetail({ contract: 'x', snap: Number.NaN, bogus: 1 }), undefined);
  // Every fixed default drops out — sliding back to default is absent.
  assert.equal(
    sanitizeEdgeDetail({ contract: 0, soften: 1, decontaminate: 0.8, snap: 1 }),
    undefined,
  );
});

test('edge detail clamps each field to its range, keeps sparse', () => {
  assert.deepEqual(
    sanitizeEdgeDetail({ contract: 99, soften: -1, decontaminate: 2, snap: -0.5, wrap: 7 }),
    { contract: 2, soften: 0, decontaminate: 1, snap: 0, wrap: 1 },
  );
  assert.deepEqual(sanitizeEdgeDetail({ contract: -99 }), { contract: -2 });
  assert.deepEqual(sanitizeEdgeDetail({ soften: 99 }), { soften: 2 });
  // Only the moved field is stored.
  assert.deepEqual(sanitizeEdgeDetail({ snap: 0.4 }), { snap: 0.4 });
});

test('wrap is kept even at the derived value (explicit = separate from Light match)', () => {
  assert.deepEqual(sanitizeEdgeDetail({ wrap: 0.25 }), { wrap: 0.25 });
  assert.equal(defaultWrapForLightMatch(0.5), 0.25);
  assert.equal(defaultWrapForLightMatch(1), 0.5);
  assert.equal(defaultWrapForLightMatch(0), 0);
  assert.equal(defaultWrapForLightMatch(undefined), 0.25);
  assert.equal(defaultWrapForLightMatch(99), 0.5);
});

test('resolved detail: absent = spec defaults + Light-match-derived wrap', () => {
  assert.deepEqual(resolvedEdgeDetail(undefined, 0.5), {
    contract: 0,
    soften: 1,
    decontaminate: 0.8,
    snap: 1,
    wrap: 0.25,
  });
  assert.deepEqual(resolvedEdgeDetail(undefined, 1), {
    ...EDGE_DETAIL_DEFAULTS,
    wrap: 0.5,
  });
  // Explicit wrap no longer follows Light match.
  assert.equal(resolvedEdgeDetail({ wrap: 0.9 }, 0).wrap, 0.9);
  assert.equal(resolvedEdgeDetail({ contract: 1, snap: 0 }, 0.5).contract, 1);
});

test('withEdgeDetailValue patches sparsely and reset returns to absent', () => {
  let d = withEdgeDetailValue(undefined, 'contract', 1.5);
  assert.deepEqual(d, { contract: 1.5 });
  d = withEdgeDetailValue(d, 'snap', 0.5);
  assert.deepEqual(d, { contract: 1.5, snap: 0.5 });
  // Back to default drops just that field.
  d = withEdgeDetailValue(d, 'contract', 0);
  assert.deepEqual(d, { snap: 0.5 });
  d = withEdgeDetailValue(d, 'snap', undefined);
  assert.equal(d, undefined);
});

test('contract/soften shift the Edge mapping, defaults leave it untouched', () => {
  assert.deepEqual(edgeMapping(0, {}), edgeMapping(0));
  assert.deepEqual(edgeMapping(0, { contract: 0, soften: 1 }), edgeMapping(0));
  assert.deepEqual(edgeMapping(0, { contract: 1 }), { chokePx: 2.5, featherSigma: 0.8 });
  assert.deepEqual(edgeMapping(0, { contract: -2 }), { chokePx: -0.5, featherSigma: 0.8 });
  assert.deepEqual(edgeMapping(2, { soften: 0.5 }), { chokePx: -0.5, featherSigma: 0.8 });
  assert.equal(edgeMapping(0, { soften: 0 }).featherSigma, 0);
  assert.equal(edgeMapping(0, { soften: 2 }).featherSigma, 1.6);
  // Out-of-range detail clamps like the sanitizer.
  assert.deepEqual(edgeMapping(0, { contract: 99, soften: 99 }), edgeMapping(0, { contract: 2, soften: 2 }));
});

const {
  resolvePersonMaskQuality,
  MASK_FINE_DETAIL,
} = require('./.build-mask-edge/src/lib/maskEdge.js');

test('quality mode sparse: absent/auto = HQ ladder, hq/live pin semantic tiers', () => {
  assert.equal(resolvePersonMaskQuality(undefined), 'auto');
  assert.equal(resolvePersonMaskQuality(null), 'auto');
  assert.equal(resolvePersonMaskQuality('auto'), 'auto');
  assert.equal(resolvePersonMaskQuality('hq'), 'accurate');
  assert.equal(resolvePersonMaskQuality('live'), 'fast');
  // Unknown values never drop below the ladder.
  assert.equal(resolvePersonMaskQuality('balanced'), 'auto');
});

test('fine detail: gentler choke/feather, contract honoured unscaled', () => {
  const fine = edgeMapping(0, undefined, true);
  assert.ok(Math.abs(fine.chokePx - 1.5 * MASK_FINE_DETAIL.chokeScale) < 1e-9);
  assert.ok(Math.abs(fine.featherSigma - 0.8 * MASK_FINE_DETAIL.featherScale) < 1e-9);
  // Explicit user contract adds at full strength on top.
  const withContract = edgeMapping(0, { contract: 1 }, true);
  assert.ok(Math.abs(withContract.chokePx - (fine.chokePx + 1)) < 1e-9);
  // Levels keep faint strands: black below legacy, white above.
  assert.ok(MASK_FINE_DETAIL.levelsBlack < MASK_LEVELS.black);
  assert.ok(MASK_FINE_DETAIL.levelsWhite > MASK_LEVELS.white);
  // Default path unchanged.
  assert.deepEqual(edgeMapping(0, undefined, false), edgeMapping(0));
});
