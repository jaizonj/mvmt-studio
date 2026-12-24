const assert = require('node:assert/strict');
const test = require('node:test');

const {
  DEFAULT_FRAMING,
  PERSON_SCALE_MIN,
  PERSON_SCALE_MAX,
  canvasForAspect,
  effectiveFraming,
  previewSizeForAspect,
  safeZoneInsets,
  sanitizeFraming,
} = require('./.build-framing/src/lib/framing.js');

test('defaults: absent framing is 9:16 untouched', () => {
  assert.deepEqual(effectiveFraming(null), DEFAULT_FRAMING);
  assert.deepEqual(effectiveFraming({}), DEFAULT_FRAMING);
  assert.deepEqual(sanitizeFraming('junk'), DEFAULT_FRAMING);
});

test('sanitize clamps person scale/offset and rejects bad aspect/fit', () => {
  const f = sanitizeFraming({
    aspect: '3:2',
    personScale: 9,
    personOffsetX: -2,
    personOffsetY: 0.2,
    backgroundFit: 'stretch',
    showGuides: false,
  });
  assert.equal(f.aspect, '9:16');
  assert.equal(f.personScale, 1.6);
  assert.equal(f.personOffsetX, -0.4);
  assert.equal(f.personOffsetY, 0.2);
  assert.equal(f.backgroundFit, 'fill');
  assert.equal(f.showGuides, false);
});

test('canvas keeps the long edge for every aspect', () => {
  assert.deepEqual(canvasForAspect('9:16', 1920), { width: 1080, height: 1920 });
  assert.deepEqual(canvasForAspect('16:9', 1920), { width: 1920, height: 1080 });
  assert.deepEqual(canvasForAspect('4:5', 1920), { width: 1536, height: 1920 });
  assert.deepEqual(canvasForAspect('1:1', 1920), { width: 1920, height: 1920 });
  const wide = canvasForAspect('21:9', 1920);
  assert.equal(wide.width, 1920);
  assert.equal(wide.height % 2, 0);
  assert.ok(Math.abs(wide.width / wide.height - 21 / 9) < 0.01);
  // Export tiers at default aspect match the old fixed canvases.
  assert.deepEqual(canvasForAspect('9:16', 1280), { width: 720, height: 1280 });
  assert.deepEqual(canvasForAspect('9:16', 960), { width: 540, height: 960 });
});

test('preview size fits the box at the aspect', () => {
  assert.deepEqual(previewSizeForAspect('9:16', 358, 520), { width: 293, height: 520 });
  const wide = previewSizeForAspect('21:9', 358, 520);
  assert.equal(wide.width, 358);
  assert.ok(wide.height < 160);
});

test('safe zones reserve platform chrome only on 9:16', () => {
  assert.ok(safeZoneInsets('9:16').bottom > safeZoneInsets('16:9').bottom);
  assert.ok(safeZoneInsets('9:16').right > safeZoneInsets('1:1').right);
});

// ---- Aspect/framing ENGINE (exact export canvas, person
// transform resolution, overlay safe areas) ----

const {
  EXPORT_CANVAS,
  exportCanvasForAspect,
  lyricMaxLineWidth,
  renderCanvasForAspect,
  resolvePersonTransform,
  safeAreaMetrics,
  sanitizePersonTransform,
} = require('./.build-framing/src/lib/framing.js');

test('export canvas is exact per aspect', () => {
  assert.deepEqual(EXPORT_CANVAS['9:16'], { width: 1080, height: 1920 });
  assert.deepEqual(EXPORT_CANVAS['16:9'], { width: 1920, height: 1080 });
  assert.deepEqual(EXPORT_CANVAS['4:5'], { width: 1080, height: 1350 });
  assert.deepEqual(EXPORT_CANVAS['1:1'], { width: 1080, height: 1080 });
  assert.deepEqual(EXPORT_CANVAS['21:9'], { width: 2520, height: 1080 });
  // Every export canvas is EXACTLY its named ratio (2520/1080 =
  // 21/9; the old 2560×1080 was 1.59% off and tripped native
  // ratio repair) with even dimensions for the encoder.
  for (const [id, [rw, rh]] of Object.entries({
    '9:16': [9, 16],
    '16:9': [16, 9],
    '4:5': [4, 5],
    '1:1': [1, 1],
    '21:9': [21, 9],
  })) {
    const c = EXPORT_CANVAS[id];
    assert.equal(c.width * rh, c.height * rw, `${id} canvas ratio`);
    assert.equal(c.width % 2, 0, `${id} width even`);
    assert.equal(c.height % 2, 0, `${id} height even`);
  }
});

test('tier canvases: 9:16 reproduces the historical tiers exactly', () => {
  assert.deepEqual(exportCanvasForAspect('9:16', 'high'), { width: 1080, height: 1920 });
  assert.deepEqual(exportCanvasForAspect('9:16', 'tiktok'), { width: 1080, height: 1920 });
  assert.deepEqual(exportCanvasForAspect('9:16', 'balanced'), { width: 720, height: 1280 });
  assert.deepEqual(exportCanvasForAspect('9:16', 'small'), { width: 540, height: 960 });
  assert.deepEqual(exportCanvasForAspect('16:9', 'balanced'), { width: 1280, height: 720 });
  // 21:9 tiers scale the exact canvas exactly (⅔ and ½).
  assert.deepEqual(exportCanvasForAspect('21:9', 'high'), { width: 2520, height: 1080 });
  assert.deepEqual(exportCanvasForAspect('21:9', 'balanced'), { width: 1680, height: 720 });
  assert.deepEqual(exportCanvasForAspect('21:9', 'small'), { width: 1260, height: 540 });
  assert.deepEqual(exportCanvasForAspect('4:5', 'balanced'), { width: 720, height: 900 });
});

test('render canvas: non-default pins exact, 9:16 keeps take canvas', () => {
  assert.deepEqual(renderCanvasForAspect('16:9', { width: 2160, height: 3840 }), {
    width: 1920,
    height: 1080,
  });
  assert.deepEqual(renderCanvasForAspect('9:16', { width: 2160, height: 3840 }), {
    width: 2160,
    height: 3840,
  });
  assert.deepEqual(renderCanvasForAspect('9:16', null), { width: 1080, height: 1920 });
  assert.deepEqual(renderCanvasForAspect('9:16', { width: 720, height: 1280 }), {
    width: 1080,
    height: 1920,
  });
});

test('person transform resolves segment > take > project, identity = none', () => {
  const project = { ...DEFAULT_FRAMING, personScale: 1.2, personOffsetX: 0.1, personOffsetY: 0 };
  assert.deepEqual(resolvePersonTransform(undefined, undefined, project), {
    scale: 1.2,
    offsetX: 0.1,
    offsetY: 0,
  });
  assert.deepEqual(
    resolvePersonTransform(undefined, { scale: 0.8, offsetX: 0, offsetY: -0.1 }, project),
    { scale: 0.8, offsetX: 0, offsetY: -0.1 },
  );
  assert.deepEqual(
    resolvePersonTransform(
      { scale: 1.5, offsetX: 0.2, offsetY: 0.2 },
      { scale: 0.8, offsetX: 0, offsetY: 0 },
      project,
    ),
    { scale: 1.5, offsetX: 0.2, offsetY: 0.2 },
  );
  // Identity at every level emits nothing (byte-identical request).
  assert.equal(resolvePersonTransform(undefined, undefined, DEFAULT_FRAMING), undefined);
  assert.equal(
    resolvePersonTransform({ scale: 1, offsetX: 0, offsetY: 0 }, undefined, undefined),
    undefined,
  );
  assert.equal(sanitizePersonTransform('junk'), undefined);
  assert.deepEqual(sanitizePersonTransform({ scale: 99, offsetX: -9, offsetY: NaN }), {
    scale: 1.6,
    offsetX: -0.4,
    offsetY: 0,
  });
});

test('safe areas: portrait historical, landscape keyed off short side', () => {
  const portrait = safeAreaMetrics({ width: 1080, height: 1920 });
  assert.equal(portrait.ref, 1080);
  assert.equal(portrait.lyricTopInset, 1080 * 0.16);
  assert.equal(portrait.lyricBottomInset, 1080 * 0.2);
  assert.equal(portrait.watermarkWidth, 1080 * 0.27);
  assert.equal(portrait.watermarkMargin, 1080 * 0.045);
  const wide = safeAreaMetrics({ width: 2520, height: 1080 });
  assert.equal(wide.ref, 1080);
  assert.equal(wide.watermarkWidth, 1080 * 0.27);
  assert.equal(wide.lyricTopInset, 1080 * 0.1); // height-capped
  assert.equal(wide.lyricBottomInset, 1080 * 0.12);
  assert.equal(lyricMaxLineWidth({ width: 1080, height: 1920 }, 0.88), 1080 * 0.88);
  assert.equal(lyricMaxLineWidth({ width: 2520, height: 1080 }, 0.88), 1080 * 1.6);
});

test('personScale floor recovers full body in 21:9 / 16:9 (masking P1-9)', () => {
  // Portrait 9:16 take aspect-filled into a wide canvas: the
  // scale that fits the whole source height back inside is
  // (canvasH/canvasW) * (srcW/srcH). 21:9 -> ~0.241, 16:9 -> ~0.316.
  // The old 0.5 floor could reach neither.
  const fitScale = (cw, ch) => (ch / cw) * (1080 / 1920);
  assert.ok(Math.abs(fitScale(2520, 1080) - 0.241) < 0.001);
  assert.ok(PERSON_SCALE_MIN <= fitScale(2520, 1080), '21:9 full body reachable');
  assert.ok(PERSON_SCALE_MIN <= fitScale(1920, 1080), '16:9 full body reachable');
  assert.equal(PERSON_SCALE_MIN, 0.2);
  assert.equal(PERSON_SCALE_MAX, 1.6);
  // A stored 0.24 survives sanitize; below-floor clamps to floor.
  assert.equal(sanitizeFraming({ personScale: 0.24 }).personScale, 0.24);
  assert.equal(sanitizeFraming({ personScale: 0.05 }).personScale, 0.2);
});
