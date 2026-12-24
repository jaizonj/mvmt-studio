const assert = require('node:assert/strict');
const test = require('node:test');

const {
  DEFAULT_BLUR_AMOUNT,
  DEFAULT_DIM_AMOUNT,
  DEFAULT_TRANSPARENT_FALLBACK,
  GRADIENT_PRESETS,
  SOLID_SWATCHES,
  backgroundEntryHasVideo,
  backgroundModuleForAspect,
  clipPlateUri,
  normalizeHexColor,
  sanitizeBackgroundKindFields,
} = require('./.build-background-kinds/src/lib/backgroundKinds.js');

test('normalizeHexColor accepts #RGB / RRGGBB any case, rejects junk', () => {
  assert.equal(normalizeHexColor('#f28'), '#FF2288');
  assert.equal(normalizeHexColor('ff2e88'), '#FF2E88');
  assert.equal(normalizeHexColor(' #00C2D1 '), '#00C2D1');
  assert.equal(normalizeHexColor('#FF2E8'), undefined);
  assert.equal(normalizeHexColor('red'), undefined);
  assert.equal(normalizeHexColor(0xff2e88), undefined);
  assert.equal(normalizeHexColor(undefined), undefined);
});

test('solid needs a valid colour or the background drops', () => {
  assert.deepEqual(sanitizeBackgroundKindFields('solid', { color: '#abc' }), {
    color: '#AABBCC',
  });
  assert.equal(sanitizeBackgroundKindFields('solid', { color: 'nope' }), null);
  assert.equal(sanitizeBackgroundKindFields('solid', {}), null);
});

test('gradient needs both colours; direction defaults when invalid', () => {
  assert.deepEqual(
    sanitizeBackgroundKindFields('gradient', {
      gradientStart: '#FF2E88',
      gradientEnd: '#12002E',
      gradientDirection: 'diagonal-up',
    }),
    { gradientStart: '#FF2E88', gradientEnd: '#12002E', gradientDirection: 'diagonal-up' },
  );
  assert.equal(
    sanitizeBackgroundKindFields('gradient', {
      gradientStart: '#FF2E88',
      gradientEnd: '#12002E',
      gradientDirection: 'sideways',
    }).gradientDirection,
    'vertical',
  );
  assert.equal(
    sanitizeBackgroundKindFields('gradient', { gradientStart: '#FF2E88' }),
    null,
  );
});

test('blurred clamps amounts and defaults malformed values', () => {
  assert.deepEqual(sanitizeBackgroundKindFields('blurred', {}), {
    blurAmount: DEFAULT_BLUR_AMOUNT,
    dimAmount: DEFAULT_DIM_AMOUNT,
  });
  assert.deepEqual(
    sanitizeBackgroundKindFields('blurred', { blurAmount: 4, dimAmount: -1 }),
    { blurAmount: 1, dimAmount: 0 },
  );
  assert.deepEqual(
    sanitizeBackgroundKindFields('blurred', { blurAmount: 'x', dimAmount: NaN }),
    { blurAmount: DEFAULT_BLUR_AMOUNT, dimAmount: DEFAULT_DIM_AMOUNT },
  );
});

test('transparent always keeps a solid export fallback', () => {
  assert.deepEqual(sanitizeBackgroundKindFields('transparent', {}), {
    color: DEFAULT_TRANSPARENT_FALLBACK,
  });
  assert.deepEqual(sanitizeBackgroundKindFields('transparent', { color: '#fff' }), {
    color: '#FFFFFF',
  });
  assert.deepEqual(sanitizeBackgroundKindFields('transparent', { color: 'junk' }), {
    color: DEFAULT_TRANSPARENT_FALLBACK,
  });
});

test('clip needs a source take id; plate uri resolves from takes', () => {
  assert.deepEqual(sanitizeBackgroundKindFields('clip', { sourceTakeId: 't2' }), {
    sourceTakeId: 't2',
  });
  assert.equal(sanitizeBackgroundKindFields('clip', {}), null);
  assert.equal(sanitizeBackgroundKindFields('clip', { sourceTakeId: '' }), null);
  const takes = [
    { id: 't1', uri: 'file:///t1.mp4' },
    { id: 't2', uri: 'file:///t2.mp4' },
  ];
  assert.equal(clipPlateUri('t2', takes), 'file:///t2.mp4');
  assert.equal(clipPlateUri('deleted', takes), undefined);
  assert.equal(clipPlateUri('t2', undefined), undefined);
  assert.equal(clipPlateUri(undefined, takes), undefined);
});

test('catalog constants are all valid hex', () => {
  for (const color of SOLID_SWATCHES) assert.equal(normalizeHexColor(color), color);
  for (const preset of GRADIENT_PRESETS) {
    assert.equal(normalizeHexColor(preset.start), preset.start);
    assert.equal(normalizeHexColor(preset.end), preset.end);
  }
});

// Poster catalog aspect/animate plate picker (backgrounds.ts
// payload + export gate share this): wide aspects take the
// horizontal variant, animate-off loops freeze on the still.
test('backgroundModuleForAspect picks horizontal variant for wide aspects', () => {
  const still = { image: 1, imageHorizontal: 2 };
  assert.equal(backgroundModuleForAspect(still, '16:9'), 2);
  assert.equal(backgroundModuleForAspect(still, '21:9'), 2);
  assert.equal(backgroundModuleForAspect(still, '9:16'), 1);
  assert.equal(backgroundModuleForAspect(still, '4:5'), 1);
  assert.equal(backgroundModuleForAspect(still, '1:1'), 1);
  assert.equal(backgroundModuleForAspect(still, undefined), 1);
  assert.equal(backgroundModuleForAspect({ image: 1 }, '16:9'), 1);
  assert.equal(backgroundModuleForAspect({}, '16:9'), undefined);
  assert.equal(backgroundModuleForAspect(undefined, '16:9'), undefined);
});

test('backgroundModuleForAspect: loop plays aspect variant, off freezes on still', () => {
  const loop = { image: 1, imageHorizontal: 2, videoVertical: 3, videoHorizontal: 4 };
  assert.equal(backgroundModuleForAspect(loop, '9:16', true), 3);
  assert.equal(backgroundModuleForAspect(loop, '16:9', true), 4);
  assert.equal(backgroundModuleForAspect(loop, '9:16', false), 1);
  assert.equal(backgroundModuleForAspect(loop, '16:9', false), 2);
  const verticalOnly = { image: 1, imageHorizontal: 2, video: 5 };
  assert.equal(backgroundModuleForAspect(verticalOnly, '16:9', true), 5);
  assert.equal(backgroundModuleForAspect(verticalOnly, '16:9', false), 2);
  assert.equal(backgroundEntryHasVideo(loop), true);
  assert.equal(backgroundEntryHasVideo({ image: 1 }), false);
  assert.equal(backgroundEntryHasVideo(undefined), false);
});
