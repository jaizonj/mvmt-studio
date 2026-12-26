/**
 * Node tests for poster/stencil person render modes
 * (src/lib/posterStencil.ts), mirrored natively in
 * PosterStencil.swift (kernel math must match exactly).
 * Run with: npm run test:poster-stencil
 */
/* global __dirname */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  PERSON_RENDER_DEFAULTS,
  PERSON_RENDER_MODES,
  PERSON_EFFECT_MODES,
  PERSON_RENDER_MODE_META,
  ARTISTIC_EFFECT_MODES,
  isArtisticEffectMode,
  artisticEffectSpec,
  MASK_TAB_EFFECT_GROUPS,
  NEW_OUTLINE_EFFECT_MODES,
  INSET_EFFECT_MODES,
  CLONE_EFFECT_MODES,
  CLONE_COPY_COUNT,
  isCloneEffectMode,
  clonePersonLayers,
  OUTLINE_EFFECT_MODES,
  isOutlineEffectMode,
  HALFTONE_PRESETS,
  NEON_PRESETS,
  RGB_SPLIT_PRESETS,
  POSTERIZE_PALETTES,
  SPLATTER_PRESETS,
  STICKER_PRESETS,
  ECHO_PRESETS,
  sanitizePersonRender,
  personRenderPayload,
  personEffectPayload,
  NATIVE_PERSON_RENDER_MODE,
  resolvePosterizePalette,
  paletteColorForBand,
  luma709,
  toneValue,
  posterizeValue,
  posterizeBandIndex,
  duotoneValue,
  subjectMixFactor,
  subjectColorHex,
  halftoneCoverage,
  halftoneDotRadius,
  rgbSplitOffsets,
  neonGlowAlpha,
  outlineAlphaAt,
  echoCloneLayers,
  splatterHash01,
  splatterKeepFactor,
} = require('./.build-poster-stencil/src/lib/posterStencil.js');

test('normal / malformed config sanitises to absent (person as filmed)', () => {
  assert.equal(sanitizePersonRender(undefined), undefined);
  assert.equal(sanitizePersonRender(null), undefined);
  assert.equal(sanitizePersonRender('stencil'), undefined);
  assert.equal(sanitizePersonRender({ mode: 'normal' }), undefined);
  assert.equal(sanitizePersonRender({ mode: 'sepia' }), undefined);
});

test('valid config resolves fully with clamps and colour validation', () => {
  const out = sanitizePersonRender({
    mode: 'stencil',
    color: 'red',
    shadowColor: '#112233',
    highlightColor: '#aabbcc',
    threshold: 7,
    contrast: 99,
    levels: 3.6,
    softness: -1,
    invert: 'yes',
    opacity: 2,
  });
  assert.deepEqual(out, {
    ...PERSON_RENDER_DEFAULTS.stencil,
    mode: 'stencil',
    color: PERSON_RENDER_DEFAULTS.stencil.color, // malformed -> default
    shadowColor: '#112233',
    highlightColor: '#AABBCC',
    threshold: 1,
    contrast: 4,
    levels: 4,
    softness: 0,
    invert: false,
    opacity: 1,
    // Palette stops are independent of levels (default ramp kept).
    posterizePalette: resolvePosterizePalette(undefined),
  });
});

test('mode defaults: stencil is hard two-tone, duotone gentle', () => {
  assert.equal(PERSON_RENDER_DEFAULTS.stencil.levels, 2);
  assert.ok(PERSON_RENDER_DEFAULTS.stencil.contrast > 2);
  assert.ok(PERSON_RENDER_DEFAULTS.duotone.contrast < 1.5);
  assert.equal(sanitizePersonRender({ mode: 'duotone' }).shadowColor, '#2D1B4E');
});

test('luma + tone pivot math', () => {
  assert.ok(Math.abs(luma709(1, 1, 1) - 1) < 1e-9);
  assert.equal(luma709(0, 0, 0), 0);
  // Pivot maps to mid regardless of contrast; extremes clamp.
  assert.equal(toneValue(0.5, 0.5, 2.2), 0.5);
  assert.equal(toneValue(0, 0.5, 2.2), 0);
  assert.equal(toneValue(1, 0.5, 2.2), 1);
  assert.equal(toneValue(0.25, 0.5, 1), 0.25);
});

test('posterize: flat bands, exact endpoints, AA only at band edge', () => {
  // 2 levels, hard: pure {0,1} either side of the midpoint.
  assert.equal(posterizeValue(0, 2, 0), 0);
  assert.equal(posterizeValue(0.49, 2, 0), 0);
  assert.equal(posterizeValue(0.51, 2, 0), 1); // split at the 0.5 pivot
  assert.equal(posterizeValue(1, 2, 0), 1);
  // 4 levels: band values 0, 1/3, 2/3, 1 at band starts.
  assert.equal(posterizeValue(0, 4, 0), 0);
  assert.ok(Math.abs(posterizeValue(1 / 3, 4, 0) - 1 / 3) < 1e-9); // band centre
  assert.ok(Math.abs(posterizeValue(2 / 3, 4, 0) - 2 / 3) < 1e-9);
  assert.equal(posterizeValue(0.49, 4, 0), 1 / 3); // boundary at t=0.5
  assert.ok(Math.abs(posterizeValue(0.51, 4, 0) - 2 / 3) < 1e-9);
  assert.equal(posterizeValue(1, 4, 0), 1);
  // Softness ramps only in the last fraction of a band and is
  // monotonic; mid-band stays flat.
  assert.equal(posterizeValue(1 / 3, 4, 0.4), posterizeValue(1 / 3, 4, 0)); // band centre flat
  let prev = -1;
  for (let t = 0; t <= 1.0001; t += 0.01) {
    const v = posterizeValue(Math.min(1, t), 4, 0.3);
    assert.ok(v >= prev && v >= 0 && v <= 1, `monotonic at ${t}`);
    prev = v;
  }
});

test('duotone curve: endpoints fixed, S-shaped, monotonic', () => {
  assert.equal(duotoneValue(0), 0);
  assert.equal(duotoneValue(1), 1);
  assert.equal(duotoneValue(0.5), 0.5);
  assert.ok(duotoneValue(0.25) < 0.25); // shadows deepen
  assert.ok(duotoneValue(0.75) > 0.75); // highlights lift
});

test('subject colour: silhouette constant, stencil two-tone, invert flips', () => {
  const sil = { ...PERSON_RENDER_DEFAULTS.silhouette, color: '#FF2E88' };
  assert.equal(subjectColorHex(sil, 0, 0, 0), '#FF2E88');
  assert.equal(subjectColorHex(sil, 1, 1, 1), '#FF2E88');
  assert.equal(subjectMixFactor(sil, 1, 1, 1), 0);

  const stencil = { ...PERSON_RENDER_DEFAULTS.stencil, softness: 0 };
  assert.equal(subjectColorHex(stencil, 0, 0, 0), stencil.shadowColor);
  assert.equal(subjectColorHex(stencil, 1, 1, 1), stencil.highlightColor);
  const inverted = { ...stencil, invert: true };
  assert.equal(subjectColorHex(inverted, 0, 0, 0), stencil.highlightColor);
  assert.equal(subjectColorHex(inverted, 1, 1, 1), stencil.shadowColor);

  const duo = PERSON_RENDER_DEFAULTS.duotone;
  assert.equal(subjectColorHex(duo, 0, 0, 0), duo.shadowColor);
  assert.equal(subjectColorHex(duo, 1, 1, 1), duo.highlightColor);
  // Mid grey lands strictly between the pair (smooth, not banded).
  const mid = subjectMixFactor(duo, 0.5, 0.5, 0.5);
  assert.ok(mid > 0.4 && mid < 0.6);
});

test('mode list: normal + exactly the effect modes, meta covers all', () => {
  assert.deepEqual(PERSON_EFFECT_MODES, [
    'silhouette', 'stencil', 'duotone', 'halftone', 'neon-outline',
    'rgb-split', 'posterize', 'ink-splatter', 'sticker', 'echo-clone',
    // Outline effects (2026-12-26 contract).
    'hearts', 'chalk-outline', 'freeze-ghost', 'scribble', 'doodle',
    'rgb-outline', 'dotted-contour', 'flame-outline', 'electric-outline',
    'sparkle-trail', 'outline-pulse', 'silhouette-flash',
    // Inset effects (2026-12-26 reference-video contract).
    'recursive-inset', 'inset-clone',
    // Clone effects (2026-12-26 clone+opacity contract).
    'twin-clone', 'triple-clone', 'mirror-clone',
    // Standalone artistic effects (2026-12-26 Mask-tab contract).
    'torn-paper', 'sticker-peel', 'chalk-sketch', 'ink-splash',
    'halftone-dissolve', 'neon-trace', 'mirror-shard', 'film-strip',
    'spray-stencil', 'echo-step-print', 'photo-polaroid',
    'photo-stamp', 'photo-stack', 'outline-flash',
  ]);
  assert.deepEqual(PERSON_RENDER_MODES, ['normal', ...PERSON_EFFECT_MODES]);
  assert.deepEqual(
    PERSON_RENDER_MODE_META.map((m) => m.mode),
    PERSON_RENDER_MODES,
  );
  for (const mode of PERSON_RENDER_MODES) {
    assert.equal(PERSON_RENDER_DEFAULTS[mode].mode, mode);
  }
});

test('every effect mode sanitises from bare {mode} to its full defaults', () => {
  for (const mode of PERSON_EFFECT_MODES) {
    assert.deepEqual(sanitizePersonRender({ mode }), PERSON_RENDER_DEFAULTS[mode], mode);
  }
  // Cool-by-default spot checks (reference vibe).
  assert.equal(PERSON_RENDER_DEFAULTS.halftone.halftoneInkColor, '#101014');
  assert.equal(PERSON_RENDER_DEFAULTS.halftone.halftonePaperColor, '#F4E9D8');
  assert.equal(PERSON_RENDER_DEFAULTS['neon-outline'].neonColor, '#FF2E88');
  assert.equal(PERSON_RENDER_DEFAULTS.posterize.levels, 5);
  assert.equal(PERSON_RENDER_DEFAULTS.posterize.posterizePalette.length, 5);
  assert.equal(PERSON_RENDER_DEFAULTS['ink-splatter'].splatterColor, '#E63946');
  assert.equal(PERSON_RENDER_DEFAULTS.sticker.stickerOutlineColor, '#FFFFFF');
  assert.ok(PERSON_RENDER_DEFAULTS.sticker.stickerOutlineWidth >= 10);
  assert.equal(PERSON_RENDER_DEFAULTS['echo-clone'].echoCount, 3);
  assert.ok(PERSON_RENDER_DEFAULTS['rgb-split'].rgbOffset > 0);
});

test('outline effects: 12 new modes + 2 insets + 5 older outline-capable, native ids = JS ids', () => {
  assert.deepEqual(NEW_OUTLINE_EFFECT_MODES, [
    'hearts', 'chalk-outline', 'freeze-ghost', 'scribble', 'doodle',
    'rgb-outline', 'dotted-contour', 'flame-outline', 'electric-outline',
    'sparkle-trail', 'outline-pulse', 'silhouette-flash',
  ]);
  assert.deepEqual(INSET_EFFECT_MODES, ['recursive-inset', 'inset-clone']);
  assert.deepEqual(CLONE_EFFECT_MODES, ['twin-clone', 'triple-clone', 'mirror-clone']);
  assert.deepEqual(OUTLINE_EFFECT_MODES, [
    ...ARTISTIC_EFFECT_MODES,
    ...NEW_OUTLINE_EFFECT_MODES,
    ...INSET_EFFECT_MODES,
    ...CLONE_EFFECT_MODES,
    'neon-outline', 'sticker', 'halftone', 'echo-clone', 'rgb-split',
  ]);
  assert.equal(OUTLINE_EFFECT_MODES.length, 36);
  for (const mode of OUTLINE_EFFECT_MODES) assert.ok(isOutlineEffectMode(mode), mode);
  assert.equal(isOutlineEffectMode('silhouette'), false);
  assert.equal(isOutlineEffectMode('normal'), false);
  assert.equal(isOutlineEffectMode(undefined), false);
  // Meta labels exist and never call isolation "AI".
  for (const mode of NEW_OUTLINE_EFFECT_MODES) {
    const meta = PERSON_RENDER_MODE_META.find((m) => m.mode === mode);
    assert.ok(meta && meta.label && meta.blurb, mode);
    assert.ok(!/\bAI\b/.test(`${meta.label} ${meta.blurb}`), mode);
    // Native mode string is the same id; filmed subject; the
    // primary colour + outline width come from the neon fields.
    const payload = personRenderPayload({ mode });
    assert.equal(payload.mode, mode);
    assert.equal(NATIVE_PERSON_RENDER_MODE[mode], mode);
    assert.equal(payload.filmedSubject, true, mode);
    assert.equal(payload.hollow, false, mode);
    assert.equal(payload.color, PERSON_RENDER_DEFAULTS[mode].neonColor, mode);
    assert.equal(payload.outlineWidth, PERSON_RENDER_DEFAULTS[mode].neonOutlineWidth, mode);
    // A user colour tweak rides the same field.
    assert.equal(
      personRenderPayload({ mode, neonColor: '#112233' }).color,
      '#112233',
      mode,
    );
  }
});

test('inset effects: defaults alias echo/splatter/neon fields, payload = JS id', () => {
  const rec = PERSON_RENDER_DEFAULTS['recursive-inset'];
  assert.equal(rec.echoCount, 3, 'recursion depth');
  assert.equal(rec.echoOffsetX, 0);
  assert.equal(rec.echoOffsetY, 0, 'centred by default');
  assert.ok(rec.splatterAmount > 0.5 && rec.splatterAmount < 1, 'inset box scale');
  assert.ok(rec.splatterScale > 1, 'zooming over the cut');
  const clone = PERSON_RENDER_DEFAULTS['inset-clone'];
  assert.equal(clone.echoCount, 1, 'one clone box');
  assert.ok(clone.splatterAmount < rec.splatterAmount, 'smaller box');
  assert.ok(clone.echoOffsetX !== 0 || clone.echoOffsetY !== 0, 'offset from centre');
  for (const mode of INSET_EFFECT_MODES) {
    assert.ok(isOutlineEffectMode(mode), `${mode} renders over the original plate`);
    const payload = personRenderPayload({ mode });
    assert.equal(payload.mode, mode);
    assert.equal(NATIVE_PERSON_RENDER_MODE[mode], mode);
    assert.equal(payload.filmedSubject, true, mode);
    assert.equal(payload.hollow, false, mode);
    // Border colour/width ride the neon fields, like outline modes.
    assert.equal(payload.color, PERSON_RENDER_DEFAULTS[mode].neonColor, mode);
    assert.equal(payload.outlineWidth, PERSON_RENDER_DEFAULTS[mode].neonOutlineWidth, mode);
    // Depth/clones + box scale + zoom speed survive translation
    // (splatterScale payload is the native cell-px conversion).
    assert.equal(payload.echoCount, PERSON_RENDER_DEFAULTS[mode].echoCount, mode);
    assert.equal(payload.splatterAmount, PERSON_RENDER_DEFAULTS[mode].splatterAmount, mode);
    assert.equal(payload.echoOpacity, 1, mode);
    const meta = PERSON_RENDER_MODE_META.find((m) => m.mode === mode);
    assert.ok(meta && meta.label && meta.blurb, mode);
  }
});

test('new-mode fields clamp and malformed values fall back to defaults', () => {
  const out = sanitizePersonRender({
    mode: 'echo-clone',
    halftoneInkColor: 'ink',
    halftonePaperColor: '#aabbcc',
    halftoneDotSize: 999,
    halftoneAngle: -999,
    neonColor: 42,
    neonOutlineWidth: 0,
    neonGlowRadius: 999,
    neonGlowIntensity: 2,
    rgbOffset: -5,
    rgbAngle: 999,
    splatterColor: '#e63946',
    splatterAmount: 7,
    splatterScale: 0,
    stickerOutlineColor: null,
    stickerOutlineWidth: 999,
    echoCount: 99,
    echoOffsetX: -999,
    echoOffsetY: 'down',
    echoOpacity: -1,
    echoColor: '#2d1b4e',
  });
  const d = PERSON_RENDER_DEFAULTS['echo-clone'];
  assert.equal(out.halftoneInkColor, d.halftoneInkColor);
  assert.equal(out.halftonePaperColor, '#AABBCC');
  assert.equal(out.halftoneDotSize, 48);
  assert.equal(out.halftoneAngle, -90);
  assert.equal(out.neonColor, d.neonColor);
  assert.equal(out.neonOutlineWidth, 1);
  assert.equal(out.neonGlowRadius, 80);
  assert.equal(out.neonGlowIntensity, 1);
  assert.equal(out.rgbOffset, 0);
  assert.equal(out.rgbAngle, 180);
  assert.equal(out.splatterColor, '#E63946');
  assert.equal(out.splatterAmount, 1);
  assert.equal(out.splatterScale, 0.25);
  assert.equal(out.stickerOutlineColor, d.stickerOutlineColor);
  assert.equal(out.stickerOutlineWidth, 48);
  assert.equal(out.echoCount, 6);
  assert.equal(out.echoOffsetX, -120);
  assert.equal(out.echoOffsetY, d.echoOffsetY);
  assert.equal(out.echoOpacity, 0);
  assert.equal(out.echoColor, '#2D1B4E');
  // NaN/Infinity are malformed, not clamped extremes.
  const nan = sanitizePersonRender({ mode: 'halftone', halftoneDotSize: NaN, rgbOffset: Infinity });
  assert.equal(nan.halftoneDotSize, PERSON_RENDER_DEFAULTS.halftone.halftoneDotSize);
  assert.equal(nan.rgbOffset, PERSON_RENDER_DEFAULTS.halftone.rgbOffset);
});

test('posterize palette: stops validated 2..8, bands sample nearest stop', () => {
  assert.deepEqual(resolvePosterizePalette(['#000000', '#ffffff']), ['#000000', '#FFFFFF']);
  assert.deepEqual(resolvePosterizePalette(['#ff2e88']), ['#FF2E88', '#FF2E88']);
  // Invalid entries dropped; none usable -> default palette.
  assert.deepEqual(resolvePosterizePalette(['red', 7, null]), resolvePosterizePalette(undefined));
  assert.equal(resolvePosterizePalette(Array(12).fill('#112233')).length, 8);
  // Exact stops when stops === levels; nearest stop otherwise.
  const stops = ['#000000', '#FF0000', '#FFFFFF'];
  assert.equal(paletteColorForBand(stops, 1, 3), '#FF0000');
  assert.equal(paletteColorForBand(stops, 0, 5), '#000000');
  assert.equal(paletteColorForBand(stops, 4, 5), '#FFFFFF');
  assert.equal(paletteColorForBand(stops, 2, 5), '#FF0000');
  const once = sanitizePersonRender({
    mode: 'posterize',
    levels: 4,
    posterizePalette: stops,
  });
  assert.deepEqual(once.posterizePalette, stops); // levels change keeps stops
  assert.deepEqual(sanitizePersonRender(once), once); // idempotent
  // Band lookup: dark -> first palette colour, bright -> last.
  const cfg = PERSON_RENDER_DEFAULTS.posterize;
  assert.equal(subjectColorHex(cfg, 0, 0, 0), cfg.posterizePalette[0]);
  assert.equal(subjectColorHex(cfg, 1, 1, 1), cfg.posterizePalette[4]);
  assert.equal(posterizeBandIndex(0, 5), 0);
  assert.equal(posterizeBandIndex(1, 5), 4);
  assert.equal(posterizeBandIndex(0.5, 5), 2);
});

test('payload: off is absent (byte-identical), on is native-shaped', () => {
  assert.equal(personRenderPayload(undefined), undefined);
  assert.equal(personRenderPayload({ mode: 'normal' }), undefined);
  assert.equal(personRenderPayload({ mode: 'bogus' }), undefined);
  // The backgrounds payload omits the key entirely when off:
  const offPayload = { kind: 'poster', edge: 0, lightMatch: 0.5 };
  const render = personRenderPayload({ mode: 'normal' });
  assert.equal(
    JSON.stringify({ ...offPayload, ...(render ? { render } : {}) }),
    JSON.stringify(offPayload),
  );
  for (const mode of PERSON_EFFECT_MODES) {
    const payload = personRenderPayload({ mode });
    // Native id, never the JS descriptive id (P0 seam):
    assert.equal(payload.mode, NATIVE_PERSON_RENDER_MODE[mode], mode);
    // No JS-shaped field leaks across the bridge:
    for (const jsField of [
      'halftoneInkColor', 'halftonePaperColor', 'halftoneDotSize',
      'neonColor', 'neonOutlineWidth', 'neonGlowRadius',
      'neonGlowIntensity', 'rgbOffset', 'rgbAngle',
      'posterizePalette', 'splatterColor', 'stickerOutlineColor',
      'stickerOutlineWidth', 'echoOffsetX', 'echoOffsetY', 'echoColor',
    ]) {
      assert.ok(!(jsField in payload), `${mode} leaks ${jsField}`);
    }
    // Fresh copy: mutating the payload palette cannot poison defaults.
    payload.palette.push('#000000');
    assert.equal(PERSON_RENDER_DEFAULTS[mode].posterizePalette.length, 5);
  }
});

// Full-payload snapshot per mode at JS defaults. BASE is the
// shared translated block; each mode overrides only what its
// defaults/translation actually change. Any mapping drift (id,
// field, unit conversion) breaks exactly one line here.
const BASE_PAYLOAD = {
  mode: 'silhouette',
  color: '#101014',
  shadowColor: '#0A0A0C',
  midColor: '#E63946', // palette stop nearest 0.5
  highlightColor: '#F4E9D8',
  palette: ['#101014', '#6E1423', '#E63946', '#F2994A', '#F4E9D8'],
  threshold: 0.5,
  contrast: 1,
  levels: 2,
  softness: 0.15,
  invert: false,
  opacity: 1,
  halftoneScale: 14,
  halftoneAngle: 45,
  paperFill: false,
  outlineWidth: 6,
  glowStrength: 0.595, // legacy approx: 0.85 * 28/40
  glowRadius: 28,
  glowIntensity: 0.85,
  hollow: false,
  filmedSubject: false,
  splitAmount: 14,
  splitAngle: 0,
  splatterScale: 18, // 18px cell at JS scale 1
  splatterAmount: 0.55,
  seed: 7,
  echoCount: 3,
  echoOffset: Math.hypot(-36, 18),
  echoAngle: (Math.atan2(18, -36) * 180) / Math.PI,
  echoDecay: 0.65,
  echoOpacity: 0.45,
  shadowStrength: 0,
};

test('payload snapshot per mode at defaults (JS -> native mapping)', () => {
  const expected = {
    silhouette: {},
    stencil: { mode: 'stencil', contrast: 2.2, softness: 0.12 },
    duotone: {
      mode: 'duotone',
      shadowColor: '#2D1B4E',
      highlightColor: '#FFD9A0',
      contrast: 1.15,
    },
    halftone: {
      mode: 'halftone',
      contrast: 1.35,
      softness: 0.2,
      paperFill: true, // JS paper fills the matte
    },
    'neon-outline': {
      mode: 'neon',
      color: '#FF2E88', // neonColor -> color
      filmedSubject: true, // filmed person, outside ring
    },
    'rgb-split': { mode: 'rgb-split' },
    posterize: {
      mode: 'posterize',
      shadowColor: '#101014', // darkest palette stop
      contrast: 1.25,
      levels: 5,
      softness: 0.08,
    },
    'ink-splatter': {
      mode: 'splatter',
      color: '#E63946', // splatterColor -> color
      filmedSubject: true, // filmed person, dissolving edge
    },
    sticker: {
      mode: 'sticker',
      color: '#FFFFFF', // stickerOutlineColor -> color
      outlineWidth: 14, // stickerOutlineWidth, not neon width
    },
    'echo-clone': {
      mode: 'echo',
      color: '#2D1B4E', // echoColor -> color
    },
  };
  // Exact payloads for the original ten modes. The twelve
  // outline modes are pinned in the outline-effects test above
  // (mode id, primary colour, outline width, filmed subject)
  // plus the keys/clamp-range tests below.
  for (const mode of Object.keys(expected)) {
    assert.deepEqual(
      personRenderPayload({ mode }),
      { ...BASE_PAYLOAD, palette: [...BASE_PAYLOAD.palette], ...expected[mode] },
      mode,
    );
  }
});

test('payload conversions: custom values map with documented units', () => {
  // Halftone ink/paper/dot-size land on color/highlight/scale.
  const ht = personRenderPayload({
    mode: 'halftone',
    halftoneInkColor: '#E63946',
    halftonePaperColor: '#FFFFFF',
    halftoneDotSize: 26,
    halftoneAngle: 30,
  });
  assert.equal(ht.color, '#E63946');
  assert.equal(ht.highlightColor, '#FFFFFF');
  assert.equal(ht.halftoneScale, 26);
  assert.equal(ht.halftoneAngle, 30);
  assert.equal(ht.paperFill, true);

  // Neon: exact glow pair + legacy glowStrength approximation
  // clamp01(intensity * radius/40); radius 0 / intensity 0 -> 0.
  const neon = personRenderPayload({
    mode: 'neon-outline',
    neonColor: '#00E5FF',
    neonOutlineWidth: 9,
    neonGlowRadius: 80,
    neonGlowIntensity: 0.5,
  });
  assert.equal(neon.color, '#00E5FF');
  assert.equal(neon.outlineWidth, 9);
  assert.equal(neon.glowRadius, 80);
  assert.equal(neon.glowIntensity, 0.5);
  assert.equal(neon.glowStrength, 1); // clamp01(0.5 * 80/40) saturates
  assert.equal(
    personRenderPayload({ mode: 'neon-outline', neonGlowRadius: 0 }).glowStrength,
    0,
  );
  assert.equal(
    personRenderPayload({ mode: 'neon-outline', neonGlowIntensity: 0 }).glowStrength,
    0,
  );

  // RGB split offset/angle are already native units.
  const rgb = personRenderPayload({ mode: 'rgb-split', rgbOffset: 28, rgbAngle: -30 });
  assert.equal(rgb.splitAmount, 28);
  assert.equal(rgb.splitAngle, -30);

  // Posterize: exact palette + nearest-stop shadow/mid/highlight.
  const post = personRenderPayload({
    mode: 'posterize',
    levels: 4,
    posterizePalette: ['#0B1E4B', '#155E9C', '#00C2D1', '#BFE3FF'],
  });
  assert.deepEqual(post.palette, ['#0B1E4B', '#155E9C', '#00C2D1', '#BFE3FF']);
  assert.equal(post.shadowColor, '#0B1E4B');
  assert.equal(post.midColor, '#00C2D1'); // stop nearest 0.5 (index 2 of 4)
  assert.equal(post.highlightColor, '#BFE3FF');
  assert.equal(post.levels, 4);

  // Splatter scale factor -> cell px: clamp(18 * scale, 4, 64).
  assert.equal(personRenderPayload({ mode: 'ink-splatter', splatterScale: 0.25 }).splatterScale, 4.5);
  assert.equal(personRenderPayload({ mode: 'ink-splatter', splatterScale: 2 }).splatterScale, 36);
  assert.equal(personRenderPayload({ mode: 'ink-splatter', splatterScale: 3 }).splatterScale, 54);
  const splat = personRenderPayload({ mode: 'ink-splatter', splatterAmount: 0.85 });
  assert.equal(splat.splatterAmount, 0.85);
  assert.equal(splat.seed, 7);
  assert.equal(splat.filmedSubject, true);

  // Sticker width 0 stays 0 (no outline), shadow always off.
  const sticker = personRenderPayload({
    mode: 'sticker',
    stickerOutlineColor: '#FF2E88',
    stickerOutlineWidth: 0,
  });
  assert.equal(sticker.color, '#FF2E88');
  assert.equal(sticker.outlineWidth, 0);
  assert.equal(sticker.shadowStrength, 0);

  // Echo X/Y -> magnitude + screen-space angle; opacity exact,
  // decay is the JS 0.65 fade; count up to 6 passes through.
  const echo = personRenderPayload({
    mode: 'echo-clone',
    echoCount: 6,
    echoOffsetX: 30,
    echoOffsetY: 40,
    echoOpacity: 0.32,
    echoColor: '#00C2D1',
  });
  assert.equal(echo.echoCount, 6);
  assert.equal(echo.echoOffset, 50);
  assert.ok(Math.abs(echo.echoAngle - 53.13010235415598) < 1e-9);
  assert.equal(echo.echoOpacity, 0.32);
  assert.equal(echo.echoDecay, 0.65);
  assert.equal(echo.color, '#00C2D1');
  const still = personRenderPayload({ mode: 'echo-clone', echoOffsetX: 0, echoOffsetY: 0 });
  assert.equal(still.echoOffset, 0);
  assert.equal(still.echoAngle, 0);
  const maxEcho = personRenderPayload({ mode: 'echo-clone', echoOffsetX: -120, echoOffsetY: 120 });
  assert.ok(maxEcho.echoOffset <= 170, 'within native echoOffset clamp');
  assert.ok(Math.abs(maxEcho.echoAngle - 135) < 1e-9);
});

test('bridge contract: payload keys/modes == Swift record == bridge type', () => {
  // This is the test whose absence let 19/19 pass with three
  // dead modes: it reads the actual Swift record + bridge type
  // from disk and pins the translator output against both.
  const root = path.join(__dirname, '..');
  const swift = fs.readFileSync(
    path.join(root, 'modules/mvmt-compositor/ios/PosterStencil.swift'),
    'utf8',
  );
  const bridge = fs.readFileSync(
    path.join(root, 'modules/mvmt-compositor/src/index.ts'),
    'utf8',
  );
  const backgrounds = fs.readFileSync(
    path.join(root, 'src/lib/backgrounds.ts'),
    'utf8',
  );
  const transitions = fs.readFileSync(
    path.join(root, 'modules/mvmt-compositor/ios/Transitions.swift'),
    'utf8',
  );

  // Swift record @Field names (PersonRenderRecord only).
  const recordStart = swift.indexOf('struct PersonRenderRecord');
  const recordEnd = swift.indexOf('// MARK: Resolved config');
  assert.ok(recordStart >= 0 && recordEnd > recordStart, 'record found');
  const recordBlock = swift.slice(recordStart, recordEnd);
  const swiftFields = [...recordBlock.matchAll(/@Field\s+var (\w+)/g)]
    .map((m) => m[1])
    .sort();
  assert.ok(swiftFields.length >= 25, `swift fields parsed: ${swiftFields}`);

  // Swift active mode ids (isActive switch).
  const isActive = recordBlock.match(/var isActive[\s\S]*?case ([\s\S]*?):/);
  assert.ok(isActive, 'isActive switch found');
  const swiftModes = [...isActive[1].matchAll(/"([a-z-]+)"/g)]
    .map((m) => m[1])
    .sort();

  // Bridge type field names (CompositePersonRender only).
  const bridgeStart = bridge.indexOf('export interface CompositePersonRender');
  const bridgeEnd = bridge.indexOf('\n}', bridgeStart);
  assert.ok(bridgeStart >= 0 && bridgeEnd > bridgeStart, 'bridge type found');
  const bridgeFields = [
    ...bridge.slice(bridgeStart, bridgeEnd).matchAll(/^ {2}(\w+)\??:/gm),
  ]
    .map((m) => m[1])
    .sort();

  // Payload keys for EVERY mode equal both, exactly.
  const payloadModes = [];
  for (const mode of PERSON_EFFECT_MODES) {
    const payload = personRenderPayload({ mode });
    assert.deepEqual(Object.keys(payload).sort(), swiftFields, `${mode} vs Swift`);
    assert.deepEqual(Object.keys(payload).sort(), bridgeFields, `${mode} vs bridge`);
    payloadModes.push(payload.mode);
  }
  // Exact JS payload mode set (2026-12-26: +12 outline modes
  // +2 inset modes, native strings = JS ids). Native isActive / bridge union
  // must be subsets of it — wave 2 widens both to equality;
  // a native mode JS never sends, or a JS mode outside this
  // pinned set, fails here either way.
  const expectedPayloadModes = [
    'silhouette', 'stencil', 'duotone', 'halftone', 'neon',
    'rgb-split', 'posterize', 'splatter', 'sticker', 'echo',
    ...NEW_OUTLINE_EFFECT_MODES,
    ...INSET_EFFECT_MODES,
    ...CLONE_EFFECT_MODES,
    ...ARTISTIC_EFFECT_MODES,
  ].sort();
  assert.deepEqual(payloadModes.sort(), expectedPayloadModes, 'payload mode ids');
  for (const mode of swiftModes) {
    assert.ok(expectedPayloadModes.includes(mode), `Swift mode ${mode} sent by JS`);
  }
  const bridgeModes = [
    ...bridge.slice(bridgeStart, bridgeEnd).matchAll(/'([a-z-]+)'/g),
  ].map((m) => m[1]);
  assert.ok(bridgeModes.length >= 10, `bridge modes parsed: ${bridgeModes}`);
  for (const mode of bridgeModes) {
    assert.ok(expectedPayloadModes.includes(mode), `bridge mode ${mode} sent by JS`);
  }

  // Wiring: backgrounds sends the translator output (never a
  // spread of the JS config), and the poster stage receives the
  // light-matched subject (Light match slider live under effects).
  assert.ok(
    backgrounds.includes('personEffectPayload(') ||
      backgrounds.includes('personRenderPayload('),
    'backgrounds emits via the translator',
  );
  assert.ok(!backgrounds.includes('...bg.render'), 'JS config must not spread');
  assert.ok(
    /posterStencil\.staged\(\s*foreground: subject/.test(transitions),
    'poster stage foreground is the light-matched subject',
  );
});

test('payload values stay inside native clamp ranges at JS extremes', () => {
  // Native resolved clamps (PosterStencil.swift PersonRenderResolved).
  const ranges = {
    threshold: [0, 1], contrast: [0.25, 4], levels: [2, 8],
    softness: [0, 0.5], opacity: [0, 1], halftoneScale: [4, 48],
    halftoneAngle: [-90, 90], outlineWidth: [0, 48],
    glowStrength: [0, 1], glowRadius: [0, 80], glowIntensity: [0, 1],
    splitAmount: [0, 64], splitAngle: [-180, 180],
    splatterScale: [4, 64], splatterAmount: [0, 1], seed: [0, 9999],
    echoCount: [1, 6], echoOffset: [0, 170], echoAngle: [-180, 180],
    echoDecay: [0.1, 0.95], echoOpacity: [0, 1], shadowStrength: [0, 1],
  };
  const extremes = {
    threshold: 1, contrast: 4, levels: 8, softness: 0.5, opacity: 0,
    halftoneDotSize: 48, halftoneAngle: -90, neonOutlineWidth: 24,
    neonGlowRadius: 80, neonGlowIntensity: 1, rgbOffset: 48,
    rgbAngle: 180, splatterAmount: 1, splatterScale: 3,
    stickerOutlineWidth: 48, echoCount: 6, echoOffsetX: -120,
    echoOffsetY: -120, echoOpacity: 1,
  };
  for (const mode of PERSON_EFFECT_MODES) {
    const payload = personRenderPayload({ mode, ...extremes });
    for (const [field, [lo, hi]] of Object.entries(ranges)) {
      assert.ok(
        payload[field] >= lo && payload[field] <= hi,
        `${mode}.${field}=${payload[field]} outside ${lo}..${hi}`,
      );
    }
    assert.ok(payload.palette.length >= 2 && payload.palette.length <= 8);
    for (const stop of payload.palette) assert.match(stop, /^#[0-9A-F]{6}$/);
  }
});

test('presets per mode are well-formed and apply cleanly', () => {
  const groups = [
    ['halftone', HALFTONE_PRESETS],
    ['neon-outline', NEON_PRESETS],
    ['rgb-split', RGB_SPLIT_PRESETS],
    ['posterize', POSTERIZE_PALETTES],
    ['ink-splatter', SPLATTER_PRESETS],
    ['sticker', STICKER_PRESETS],
    ['echo-clone', ECHO_PRESETS],
  ];
  for (const [mode, presets] of groups) {
    assert.ok(presets.length >= 4, mode);
    for (const preset of presets) {
      const { id, label, ...patch } = preset;
      assert.ok(id && label, `${mode} preset identity`);
      const applied = sanitizePersonRender({
        ...PERSON_RENDER_DEFAULTS[mode],
        ...patch,
        ...(patch.posterizePalette
          ? { levels: patch.posterizePalette.length }
          : {}),
      });
      for (const [key, value] of Object.entries(patch)) {
        assert.deepEqual(applied[key], value, `${mode}/${id} ${key}`);
      }
    }
  }
});

test('halftone math: coverage, dot radius, average colour', () => {
  const cfg = PERSON_RENDER_DEFAULTS.halftone;
  assert.ok(halftoneCoverage(cfg, 0, 0, 0) > 0.9); // black -> full ink
  assert.ok(halftoneCoverage(cfg, 1, 1, 1) < 0.1); // white -> bare paper
  assert.equal(halftoneDotRadius(0, 14), 0);
  assert.equal(halftoneDotRadius(1, 14), 7); // dots just touch
  assert.ok(halftoneDotRadius(0.25, 14) < halftoneDotRadius(0.5, 14));
  assert.equal(subjectColorHex(cfg, 0, 0, 0), cfg.halftoneInkColor);
  assert.equal(subjectColorHex(cfg, 1, 1, 1), cfg.halftonePaperColor);
  const inverted = { ...cfg, invert: true };
  assert.ok(halftoneCoverage(inverted, 0, 0, 0) < halftoneCoverage(cfg, 0, 0, 0));
});

test('rgb-split offsets: R/B mirrored on the axis, G fixed', () => {
  const flat = rgbSplitOffsets({ ...PERSON_RENDER_DEFAULTS['rgb-split'], rgbOffset: 10, rgbAngle: 0 });
  assert.deepEqual(flat, { r: { x: 10, y: 0 }, g: { x: 0, y: 0 }, b: { x: -10, y: 0 } });
  const diag = rgbSplitOffsets({ ...PERSON_RENDER_DEFAULTS['rgb-split'], rgbOffset: 10, rgbAngle: 90 });
  assert.ok(Math.abs(diag.r.x) < 1e-9 && Math.abs(diag.r.y - 10) < 1e-9);
  assert.ok(Math.abs(diag.b.y + 10) < 1e-9);
});

test('neon glow + outline alpha falloff', () => {
  assert.equal(neonGlowAlpha(0, 28, 0.85), 0.85);
  assert.ok(neonGlowAlpha(28, 28, 0.85) < 0.1);
  assert.equal(neonGlowAlpha(5, 0, 0.85), 0); // radius 0 = no glow
  assert.equal(outlineAlphaAt(0, 14), 1);
  assert.equal(outlineAlphaAt(13, 14), 1);
  assert.equal(outlineAlphaAt(14.5, 14), 0);
  assert.equal(outlineAlphaAt(0, 0), 0); // width 0 = no ring
});

test('echo layers: farthest first, offsets step, opacity fades', () => {
  const layers = echoCloneLayers(PERSON_RENDER_DEFAULTS['echo-clone']);
  assert.deepEqual(layers.map((l) => l.index), [3, 2, 1]);
  assert.equal(layers[0].offsetX, -108);
  assert.equal(layers[0].offsetY, 54);
  assert.equal(layers[2].opacity, 0.45);
  assert.ok(layers[0].opacity < layers[1].opacity);
  assert.ok(Math.abs(layers[1].opacity - 0.45 * 0.65) < 1e-9);
});

test('splatter: deterministic hash, amount is the erosion reach', () => {
  assert.equal(splatterHash01(3, 7), splatterHash01(3, 7));
  assert.notEqual(splatterHash01(3, 7), splatterHash01(4, 7));
  for (let x = -5; x < 50; x += 1) {
    const h = splatterHash01(x, x * 3);
    assert.ok(h >= 0 && h < 1);
  }
  // Amount 0 keeps the matte exactly.
  assert.equal(splatterKeepFactor(-0.01, 0, 0), 1);
  assert.equal(splatterKeepFactor(0.01, 0.99, 0), 0);
  // Beyond the reach: inside always kept, outside never.
  assert.equal(splatterKeepFactor(-0.6, 0, 0.55), 1);
  assert.equal(splatterKeepFactor(0.6, 0.999, 0.55), 0);
  // At the edge roughly half the hash field survives.
  assert.equal(splatterKeepFactor(0, 0.75, 0.55), 1);
  assert.equal(splatterKeepFactor(0, 0.25, 0.55), 0);
  // More amount = deeper bite at the same inside distance.
  assert.equal(splatterKeepFactor(-0.3, 0.2, 0.3), 1);
  assert.equal(splatterKeepFactor(-0.3, 0.2, 0.9), 0);
});

test('photo modes keep the filmed pixel as subject colour', () => {
  for (const mode of [
    'neon-outline', 'rgb-split', 'ink-splatter', 'sticker', 'echo-clone',
    'torn-paper', 'sticker-peel', 'ink-splash', 'neon-trace',
    'mirror-shard', 'film-strip', 'photo-polaroid', 'photo-stamp',
    'photo-stack', 'outline-flash',
  ]) {
    const cfg = PERSON_RENDER_DEFAULTS[mode];
    assert.equal(subjectColorHex(cfg, 1, 0, 0), '#FF0000', mode);
    assert.equal(subjectMixFactor(cfg, 1, 1, 1), 0, mode);
  }
});

test('renderLayers: real stack emits layers AND native reads them (masking P1-7)', () => {
  const stack = [
    { render: { mode: 'stencil' }, opacity: 1, blend: 'normal' },
    { render: { mode: 'neon-outline' }, opacity: 0.6, blend: 'screen' },
  ];
  const payload = personEffectPayload({ mode: 'stencil' }, stack);
  assert.equal(payload.render, undefined, 'render omitted for a real stack');
  assert.equal(payload.renderLayers.length, 2);
  assert.equal(payload.renderLayers[1].blend, 'screen');
  assert.equal(payload.renderLayers[1].opacity, 0.6);
  assert.ok(payload.renderLayers[0].render.mode, 'layer render translated');
  // Legacy-equivalent stack still collapses to render (byte-identical).
  const single = personEffectPayload(undefined, [stack[0]]);
  assert.ok(single.render && !single.renderLayers);

  // Native side must actually consume renderLayers — emitting a
  // field no Swift record reads rendered stacks as Natural.
  const root = path.join(__dirname, '..');
  const transitions = fs.readFileSync(
    path.join(root, 'modules/mvmt-compositor/ios/Transitions.swift'), 'utf8');
  const stencil = fs.readFileSync(
    path.join(root, 'modules/mvmt-compositor/ios/PosterStencil.swift'), 'utf8');
  assert.ok(transitions.includes('struct PersonEffectLayerRecord'), 'layer record');
  assert.ok(
    /var renderLayers: \[PersonEffectLayerRecord\]\?/.test(transitions),
    'background record reads renderLayers',
  );
  assert.ok(transitions.includes('background.renderLayers'), 'stage chains layers');
  assert.ok(transitions.includes('blendLayer('), 'stage blends each layer');
  assert.ok(stencil.includes('func blendLayer('), 'blend implementation');
  assert.ok(stencil.includes('layerBlend'), 'blend kernel');
});

test('clone effects: defaults, pinned copy count, geometry, payload aliases', () => {
  assert.deepEqual(CLONE_COPY_COUNT, {
    'twin-clone': 2, 'triple-clone': 3, 'mirror-clone': 2,
  });
  for (const mode of CLONE_EFFECT_MODES) {
    assert.ok(isCloneEffectMode(mode), mode);
    assert.ok(isOutlineEffectMode(mode), `${mode} per-cut over original plate`);
    const d = PERSON_RENDER_DEFAULTS[mode];
    assert.equal(d.echoCount, CLONE_COPY_COUNT[mode], mode);
    assert.equal(d.echoOffsetX, 0, 'group centred');
    assert.equal(d.echoOffsetY, 0, mode);
    assert.equal(d.echoOpacity, 1, 'copies fully opaque');
    assert.ok(d.splatterAmount > 0 && d.splatterAmount < 1, 'spacing fraction');
    assert.ok(d.splatterScale > 0 && d.splatterScale <= 1, 'per-copy scale');
    // Copy count is mode-fixed: a stale echo tweak cannot crowd it.
    assert.equal(sanitizePersonRender({ mode, echoCount: 6 }).echoCount,
      CLONE_COPY_COUNT[mode], mode);
    // Payload: native id = JS id, filmed person, alias fields ride.
    const payload = personRenderPayload({ mode });
    assert.equal(payload.mode, mode);
    assert.equal(NATIVE_PERSON_RENDER_MODE[mode], mode);
    assert.equal(payload.filmedSubject, true, mode);
    assert.equal(payload.hollow, false, mode);
    assert.equal(payload.echoCount, CLONE_COPY_COUNT[mode], mode);
    assert.equal(payload.splatterAmount, d.splatterAmount, 'spacing');
    assert.equal(payload.splatterScale, 18 * d.splatterScale, 'scale px');
    assert.equal(payload.echoOpacity, 1, mode);
    assert.equal(payload.color, d.neonColor, 'per-copy outline colour');
    const meta = PERSON_RENDER_MODE_META.find((m) => m.mode === mode);
    assert.ok(meta && meta.label && meta.blurb, mode);
  }
  assert.equal(isCloneEffectMode('echo-clone'), false);
  assert.equal(isCloneEffectMode('normal'), false);

  // Geometry: twin pair centred at -/+ spacing/2, triple row,
  // mirror right copy flipped, group shift + opacity multiply.
  const twin = clonePersonLayers(PERSON_RENDER_DEFAULTS['twin-clone']);
  assert.equal(twin.length, 2);
  assert.ok(Math.abs(twin[0].offsetXFraction + 0.21) < 1e-9);
  assert.ok(Math.abs(twin[1].offsetXFraction - 0.21) < 1e-9);
  assert.deepEqual(twin.map((l) => l.flipped), [false, false]);
  const triple = clonePersonLayers(PERSON_RENDER_DEFAULTS['triple-clone']);
  assert.deepEqual(
    triple.map((l) => Math.round(l.offsetXFraction * 100)),
    [-30, 0, 30],
  );
  const mirror = clonePersonLayers({
    ...PERSON_RENDER_DEFAULTS['mirror-clone'],
    echoOffsetX: 108, echoOffsetY: -20, opacity: 0.5, echoOpacity: 0.4,
  });
  assert.deepEqual(mirror.map((l) => l.flipped), [false, true]);
  assert.ok(Math.abs(mirror[0].offsetXFraction - (-0.21 + 0.1)) < 1e-9);
  assert.equal(mirror[0].offsetYPx, -20);
  assert.ok(Math.abs(mirror[0].opacity - 0.2) < 1e-9);
  assert.deepEqual(clonePersonLayers(PERSON_RENDER_DEFAULTS['echo-clone']), []);
  assert.deepEqual(clonePersonLayers(PERSON_RENDER_DEFAULTS.normal), []);
});

test('artistic effects: 14 standalone Mask-tab modes, payload = JS id, filmed', () => {
  assert.deepEqual(ARTISTIC_EFFECT_MODES, [
    'torn-paper', 'sticker-peel', 'chalk-sketch', 'ink-splash',
    'halftone-dissolve', 'neon-trace', 'mirror-shard', 'film-strip',
    'spray-stencil', 'echo-step-print', 'photo-polaroid',
    'photo-stamp', 'photo-stack', 'outline-flash',
  ]);
  // Already-present families stay single copies in the Mask list.
  for (const mode of [
    'hearts', 'freeze-ghost', 'scribble', 'twin-clone', 'triple-clone',
    'mirror-clone', 'recursive-inset', 'inset-clone', 'silhouette-flash',
  ]) {
    assert.equal(
      OUTLINE_EFFECT_MODES.filter((m) => m === mode).length, 1, mode);
  }
  assert.equal(new Set(OUTLINE_EFFECT_MODES).size, OUTLINE_EFFECT_MODES.length);
  // Groups: artistic / outline / clone & inset, union = Mask list.
  assert.deepEqual(MASK_TAB_EFFECT_GROUPS.map((g) => g.title),
    ['Artistic', 'Outline', 'Clone & inset']);
  assert.deepEqual(
    MASK_TAB_EFFECT_GROUPS.flatMap((g) => [...g.modes]).sort(),
    [...OUTLINE_EFFECT_MODES].sort(),
  );
  assert.deepEqual([...MASK_TAB_EFFECT_GROUPS[0].modes], ARTISTIC_EFFECT_MODES);

  for (const mode of ARTISTIC_EFFECT_MODES) {
    assert.ok(isArtisticEffectMode(mode), mode);
    assert.ok(isOutlineEffectMode(mode), `${mode} per-cut over original plate`);
    const d = PERSON_RENDER_DEFAULTS[mode];
    assert.deepEqual(sanitizePersonRender({ mode }), d, mode);
    assert.deepEqual(sanitizePersonRender(d), d, `${mode} idempotent`);
    const payload = personRenderPayload({ mode });
    assert.equal(payload.mode, mode, 'native id = JS id');
    assert.equal(NATIVE_PERSON_RENDER_MODE[mode], mode);
    assert.equal(payload.filmedSubject, true, mode);
    assert.equal(payload.hollow, false, mode);
    assert.equal(payload.color, d.neonColor, `${mode} primary colour`);
    assert.equal(payload.outlineWidth, d.neonOutlineWidth, mode);
    assert.equal(
      personRenderPayload({ mode, neonColor: '#112233' }).color,
      '#112233', mode);
    const meta = PERSON_RENDER_MODE_META.find((m) => m.mode === mode);
    assert.ok(meta && meta.label && meta.blurb, mode);
    const spec = artisticEffectSpec(d);
    assert.equal(spec.mode, mode);
    assert.equal(spec.primaryColor, d.neonColor, mode);
    assert.equal(spec.intensity, d.splatterAmount, mode);
    assert.equal(spec.repeats, d.echoCount, mode);
  }
  assert.equal(isArtisticEffectMode('hearts'), false);
  assert.equal(artisticEffectSpec(PERSON_RENDER_DEFAULTS.hearts), null);

  // Alias spot checks native mirrors.
  assert.equal(PERSON_RENDER_DEFAULTS['torn-paper'].neonColor, '#F4E9D8');
  assert.ok(PERSON_RENDER_DEFAULTS['sticker-peel'].echoOffsetX > 0, 'peel corner');
  assert.equal(PERSON_RENDER_DEFAULTS['chalk-sketch'].neonGlowRadius, 0);
  assert.ok(PERSON_RENDER_DEFAULTS['ink-splash'].splatterScale > 1, 'big droplets');
  const dissolve = personRenderPayload({ mode: 'halftone-dissolve' });
  assert.equal(dissolve.paperFill, true);
  assert.equal(dissolve.highlightColor, '#F4E9D8', 'paper colour');
  assert.equal(dissolve.halftoneScale, 16);
  assert.ok(PERSON_RENDER_DEFAULTS['neon-trace'].neonGlowIntensity >= 1);
  assert.equal(PERSON_RENDER_DEFAULTS['mirror-shard'].echoCount, 6, 'shards');
  assert.equal(PERSON_RENDER_DEFAULTS['film-strip'].echoCount, 4, 'frames');
  assert.equal(PERSON_RENDER_DEFAULTS['spray-stencil'].levels, 2);
  assert.equal(PERSON_RENDER_DEFAULTS['echo-step-print'].echoCount, 5, 'steps');
  for (const mode of ['photo-polaroid', 'photo-stamp', 'photo-stack']) {
    const spec = artisticEffectSpec(PERSON_RENDER_DEFAULTS[mode]);
    assert.ok(spec.intensity > 0.4 && spec.intensity < 0.75, `${mode} print scale`);
    assert.notEqual(spec.tiltDeg, 0, `${mode} tilt`);
  }
  assert.equal(PERSON_RENDER_DEFAULTS['photo-stack'].echoCount, 3, 'stacked prints');
  assert.ok(PERSON_RENDER_DEFAULTS['outline-flash'].neonGlowRadius >= 40);

  // Tone-derived artistic subjects (swatch math).
  const chalk = PERSON_RENDER_DEFAULTS['chalk-sketch'];
  assert.equal(subjectColorHex(chalk, 0, 0, 0), chalk.shadowColor);
  assert.equal(subjectColorHex(chalk, 1, 1, 1), chalk.highlightColor);
  const spray = { ...PERSON_RENDER_DEFAULTS['spray-stencil'], softness: 0 };
  assert.equal(subjectColorHex(spray, 0, 0, 0), spray.shadowColor);
  assert.equal(subjectColorHex(spray, 1, 1, 1), spray.highlightColor);
  const hd = PERSON_RENDER_DEFAULTS['halftone-dissolve'];
  assert.equal(subjectColorHex(hd, 0, 0, 0), hd.halftoneInkColor);
  assert.equal(subjectColorHex(hd, 1, 1, 1), hd.halftonePaperColor);
});
