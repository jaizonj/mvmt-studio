/**
 * Node tests for keyframe automation (src/lib/keyframes.ts,
 * docs/KEYFRAMES.md) and layered person effects
 * (src/lib/posterStencil.ts stack section), plus their meeting
 * point in edlToCompositeRequest (segment song-frame resolution,
 * native track stamping, speed baking, legacy byte-identity).
 * Run with: npm run test:keyframes
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  KEYFRAME_PARAM_SPECS,
  applyKeyframeEasing,
  evaluateKeyframeTrack,
  nativeKeyframeList,
  resolveKeyframeParam,
  resolveKeyframeParams,
  sanitizeKeyframeTracks,
  withKeyframe,
  withoutKeyframe,
} = require('./.build-keyframes/src/lib/keyframes.js');
const {
  PERSON_RENDER_DEFAULTS,
  blendChannel,
  effectivePersonEffectLayers,
  isLegacyEquivalentStack,
  personEffectPayload,
  personRenderPayload,
  sanitizePersonEffectLayers,
  withAddedPersonEffectLayer,
  withMovedPersonEffectLayer,
  withPatchedPersonEffectLayer,
  withoutPersonEffectLayer,
} = require('./.build-keyframes/src/lib/posterStencil.js');
const {
  edlToCompositeRequest,
  edlWithKeyframeSpeeds,
  layoutSegments,
  emptyEdl,
} = require('./.build-keyframes/src/lib/edl.js');

// ---- Keyframes: sanitize / sparse -------------------------------

test('absent / empty / malformed tracks sanitise to undefined (static)', () => {
  assert.equal(sanitizeKeyframeTracks(undefined), undefined);
  assert.equal(sanitizeKeyframeTracks(null), undefined);
  assert.equal(sanitizeKeyframeTracks({}), undefined);
  assert.equal(sanitizeKeyframeTracks({ speed: [] }), undefined);
  assert.equal(sanitizeKeyframeTracks({ bogus: [{ frame: 0, value: 1 }] }), undefined);
  assert.equal(
    sanitizeKeyframeTracks({ speed: [{ frame: 'x', value: 1 }, { frame: 0, value: NaN }] }),
    undefined,
  );
});

test('sanitize sorts, rounds frames, clamps values, last duplicate wins', () => {
  const out = sanitizeKeyframeTracks({
    speed: [
      { frame: 60.4, value: 99 },
      { frame: 0, value: 0.5 },
      { frame: 60, value: 1.5, easing: 'linear' },
      { frame: -5, value: 0.01 },
    ],
    edge: [{ frame: 10, value: 7, easing: 'ease-in-out' }],
  });
  assert.deepEqual(out.speed, [
    { frame: 0, value: 0.25 },
    { frame: 60, value: 1.5, easing: 'linear' },
  ]);
  // Default easing is stored sparse (absent).
  assert.deepEqual(out.edge, [{ frame: 10, value: 2 }]);
  // Idempotent.
  assert.deepEqual(sanitizeKeyframeTracks(out), out);
});

test('every param spec range is enforced', () => {
  for (const spec of KEYFRAME_PARAM_SPECS) {
    const out = sanitizeKeyframeTracks({
      [spec.param]: [
        { frame: 0, value: spec.min - 10 },
        { frame: 1, value: spec.max + 10 },
      ],
    });
    assert.equal(out[spec.param][0].value, spec.min, spec.param);
    assert.equal(out[spec.param][1].value, spec.max, spec.param);
  }
});

// ---- Keyframes: evaluation --------------------------------------

test('evaluate holds ends and interpolates with destination easing', () => {
  const track = [
    { frame: 30, value: 0 },
    { frame: 90, value: 1, easing: 'linear' },
  ];
  assert.equal(evaluateKeyframeTrack(track, 0), 0);
  assert.equal(evaluateKeyframeTrack(track, 30), 0);
  assert.equal(evaluateKeyframeTrack(track, 60), 0.5);
  assert.equal(evaluateKeyframeTrack(track, 90), 1);
  assert.equal(evaluateKeyframeTrack(track, 999), 1);
  assert.equal(evaluateKeyframeTrack(undefined, 60), undefined);
  assert.equal(evaluateKeyframeTrack([], 60), undefined);
});

test('easings: endpoints exact, hold steps at destination', () => {
  for (const easing of ['linear', 'ease-in', 'ease-out', 'ease-in-out']) {
    assert.equal(applyKeyframeEasing(easing, 0), 0, easing);
    assert.equal(applyKeyframeEasing(easing, 1), 1, easing);
  }
  assert.equal(applyKeyframeEasing('ease-in', 0.5), 0.25);
  assert.equal(applyKeyframeEasing('ease-out', 0.5), 0.75);
  assert.equal(applyKeyframeEasing('ease-in-out', 0.5), 0.5);
  assert.equal(applyKeyframeEasing('hold', 0.99), 0);
  assert.equal(applyKeyframeEasing('hold', 1), 1);
  const held = evaluateKeyframeTrack(
    [
      { frame: 0, value: 0.2 },
      { frame: 60, value: 0.8, easing: 'hold' },
    ],
    59,
  );
  assert.equal(held, 0.2);
});

test('resolve falls back to static base when unkeyframed', () => {
  assert.equal(resolveKeyframeParam(undefined, 'edge', 100, 0.4), 0.4);
  assert.equal(
    resolveKeyframeParam({ edge: [{ frame: 0, value: -1 }] }, 'edge', 100, 0.4),
    -1,
  );
  const all = resolveKeyframeParams(undefined, 0, { speed: 0.5 });
  assert.equal(all.speed, 0.5);
  assert.equal(all.effectIntensity, 1);
  assert.equal(all.posterGlow, 0.55);
});

test('with/without keyframe keep sparsity', () => {
  let tracks = withKeyframe(undefined, 'lightMatch', { frame: 30, value: 0.2 });
  tracks = withKeyframe(tracks, 'lightMatch', { frame: 90, value: 0.9 });
  assert.equal(tracks.lightMatch.length, 2);
  tracks = withKeyframe(tracks, 'lightMatch', { frame: 30, value: 0.3 });
  assert.equal(tracks.lightMatch[0].value, 0.3);
  tracks = withoutKeyframe(tracks, 'lightMatch', 30);
  assert.equal(tracks.lightMatch.length, 1);
  assert.equal(withoutKeyframe(tracks, 'lightMatch', 90), undefined);
});

test('native list excludes speed and is deterministic', () => {
  const list = nativeKeyframeList({
    speed: [{ frame: 0, value: 0.5 }],
    edge: [{ frame: 10, value: 1 }],
    personScale: [{ frame: 0, value: 1.2, easing: 'hold' }],
  });
  assert.deepEqual(list, [
    { param: 'personScale', frame: 0, value: 1.2, easing: 'hold' },
    { param: 'edge', frame: 10, value: 1, easing: 'ease-in-out' },
  ]);
  assert.deepEqual(nativeKeyframeList(undefined), []);
});

// ---- Layers: sanitize / edits -----------------------------------

const layer = (mode, opacity = 1, blend = 'normal') => ({
  render: PERSON_RENDER_DEFAULTS[mode],
  opacity,
  blend,
});

test('layer sanitize caps at 3, drops invalid, clamps opacity', () => {
  const out = sanitizePersonEffectLayers([
    layer('stencil'),
    { render: { mode: 'normal' }, opacity: 1, blend: 'normal' },
    layer('neon-outline', 7, 'bogus'),
    layer('halftone'),
    layer('echo-clone'),
  ]);
  assert.equal(out.length, 3);
  assert.equal(out[1].opacity, 1);
  assert.equal(out[1].blend, 'normal');
  assert.equal(sanitizePersonEffectLayers([]), undefined);
  assert.equal(sanitizePersonEffectLayers('x'), undefined);
});

test('layer edits: add / move / patch / remove', () => {
  let stack = [layer('stencil')];
  stack = withAddedPersonEffectLayer(stack, layer('neon-outline', 0.6, 'screen'));
  assert.equal(stack.length, 2);
  stack = withMovedPersonEffectLayer(stack, 1, -1);
  assert.equal(stack[0].render.mode, 'neon-outline');
  stack = withMovedPersonEffectLayer(stack, 0, -1); // out of range: unchanged
  assert.equal(stack[0].render.mode, 'neon-outline');
  stack = withPatchedPersonEffectLayer(stack, 0, { opacity: 0.25 });
  assert.equal(stack[0].opacity, 0.25);
  stack = withoutPersonEffectLayer(stack, 0);
  assert.equal(stack.length, 1);
  assert.equal(withoutPersonEffectLayer(stack, 0), undefined);
  const full = withAddedPersonEffectLayer(
    [layer('stencil'), layer('halftone'), layer('duotone')],
    layer('echo-clone'),
  );
  assert.equal(full.length, 3);
});

test('blend channel math matches the native kernel spec', () => {
  assert.equal(blendChannel('normal', 0.2, 0.8), 0.8);
  assert.equal(blendChannel('multiply', 0.5, 0.5), 0.25);
  assert.equal(blendChannel('screen', 0.5, 0.5), 0.75);
  assert.equal(blendChannel('overlay', 0.25, 0.5), 0.25);
  assert.equal(blendChannel('overlay', 0.75, 0.5), 0.75);
});

// ---- Layers: legacy byte-identity --------------------------------

test('legacy single effect payload is byte-identical through the stack path', () => {
  const render = PERSON_RENDER_DEFAULTS['neon-outline'];
  const legacy = { render: personRenderPayload(render) };
  assert.equal(JSON.stringify(personEffectPayload(render, undefined)), JSON.stringify(legacy));
  // Equivalent one-layer stack collapses to the same bytes.
  assert.equal(
    JSON.stringify(personEffectPayload(undefined, [layer('neon-outline')])),
    JSON.stringify(legacy),
  );
  assert.deepEqual(personEffectPayload(undefined, undefined), {});
  assert.equal(isLegacyEquivalentStack([layer('stencil')]), true);
  assert.equal(isLegacyEquivalentStack([layer('stencil', 0.5)]), false);
  assert.equal(isLegacyEquivalentStack([layer('stencil', 1, 'screen')]), false);
});

test('real stack emits renderLayers translated per layer, no render key', () => {
  const out = personEffectPayload(PERSON_RENDER_DEFAULTS.stencil, [
    layer('stencil'),
    layer('neon-outline', 0.6, 'screen'),
  ]);
  assert.equal(out.render, undefined);
  assert.equal(out.renderLayers.length, 2);
  assert.equal(out.renderLayers[0].render.mode, 'stencil');
  // JS id translated through the single translation point.
  assert.equal(out.renderLayers[1].render.mode, 'neon');
  assert.equal(out.renderLayers[1].opacity, 0.6);
  assert.equal(out.renderLayers[1].blend, 'screen');
  assert.deepEqual(
    out.renderLayers[0].render,
    personRenderPayload(PERSON_RENDER_DEFAULTS.stencil),
  );
});

test('effective layers: owner stack wins, legacy render folds to one layer', () => {
  assert.deepEqual(effectivePersonEffectLayers(undefined, undefined), []);
  const legacy = effectivePersonEffectLayers(PERSON_RENDER_DEFAULTS.duotone, undefined);
  assert.equal(legacy.length, 1);
  assert.equal(legacy[0].render.mode, 'duotone');
  const stack = effectivePersonEffectLayers(PERSON_RENDER_DEFAULTS.duotone, [
    layer('halftone'),
    layer('sticker', 0.5),
  ]);
  assert.equal(stack.length, 2);
  assert.equal(stack[0].render.mode, 'halftone');
});

// ---- EDL meeting point -------------------------------------------

function makeEdl() {
  const base = emptyEdl(30);
  base.audio = { uri: 'file:///song.mp3', regionStartFrame: 300, volume: 1 };
  return layoutSegments(
    [
      { id: 'a', takeId: 't1', sourceStartFrame: 0, durationFrames: 60 },
      { id: 'b', takeId: 't2', sourceStartFrame: 0, durationFrames: 60 },
    ],
    base,
  );
}
const uri = (id) => `file:///${id}.mov`;
const bg = () => ({ kind: 'poster', posterId: 'poster-noir', edge: 0, lightMatch: 0.5 });

test('no keyframes: request is byte-identical to the static build', () => {
  const edl = makeEdl();
  const plain = edlToCompositeRequest(edl, uri, { takeBackground: bg });
  const withEmpty = edlToCompositeRequest(edl, uri, {
    takeBackground: bg,
    keyframes: {},
  });
  assert.equal(JSON.stringify(withEmpty), JSON.stringify(plain));
  assert.equal(plain.clips[0].background.keyframes, undefined);
});

test('segment song-frame resolution: speed + scale, native tracks stamped', () => {
  const edl = makeEdl(); // region start 300; segments at timeline 0 / 60
  const request = edlToCompositeRequest(edl, uri, {
    takeBackground: bg,
    keyframes: {
      // Song frame 300 = segment A start, 360 = segment B start.
      speed: [
        { frame: 300, value: 0.5 },
        { frame: 360, value: 2, easing: 'linear' },
      ],
      personScale: [
        { frame: 300, value: 1 },
        { frame: 360, value: 1.4, easing: 'linear' },
      ],
      effectIntensity: [{ frame: 300, value: 0.25 }],
    },
  });
  assert.equal(request.clips[0].speed, 0.5);
  assert.equal(request.clips[1].speed, 2);
  assert.equal(request.clips[0].personScale, 1);
  assert.equal(request.clips[1].personScale, 1.4);
  assert.equal(request.clips[0].background.personScale, 1);
  assert.equal(request.clips[1].background.keyframes.songFrameAtClipStart, 360);
  assert.equal(request.clips[1].background.keyframes.fps, 30);
  // Speed never rides the native tracks.
  assert.ok(
    request.clips[1].background.keyframes.keys.every((k) => k.param !== 'speed'),
  );
  assert.ok(
    request.clips[1].background.keyframes.keys.some(
      (k) => k.param === 'effectIntensity',
    ),
  );
});

test('speed baking re-layouts and is a fixed point with the builder', () => {
  const edl = makeEdl();
  const tracks = {
    speed: [
      { frame: 300, value: 0.5 },
      { frame: 420, value: 2, easing: 'linear' },
    ],
  };
  const baked = edlWithKeyframeSpeeds(edl, tracks);
  // Segment A at 0.5x stretches 60 -> 120 timeline frames; B then
  // starts at song frame 420 and resolves to 2x.
  assert.equal(baked.segments[0].speed, 0.5);
  assert.equal(baked.segments[1].timelineStartFrame, 120);
  assert.equal(baked.segments[1].speed, 2);
  assert.equal(baked.totalFrames, 150);
  const request = edlToCompositeRequest(baked, uri, { keyframes: tracks });
  assert.equal(request.clips[0].speed, baked.segments[0].speed);
  assert.equal(request.clips[1].speed, baked.segments[1].speed);
  // No speed track = same object back.
  assert.equal(edlWithKeyframeSpeeds(edl, undefined), edl);
  assert.equal(edlWithKeyframeSpeeds(edl, { edge: [{ frame: 0, value: 1 }] }), edl);
});

// ---- Bridge contract: Swift records mirror the payload ----------

test('Swift records carry renderLayers + keyframes fields', () => {
  const transitions = fs.readFileSync(
    path.join(__dirname, '..', 'modules/mvmt-compositor/ios/Transitions.swift'),
    'utf8',
  );
  for (const needle of [
    'var renderLayers: [PersonEffectLayerRecord]?',
    'var keyframes: KeyframesRecord?',
    'struct PersonEffectLayerRecord',
    'struct KeyframesRecord',
    'applyKeyframes',
    'blendLayer',
  ]) {
    assert.ok(transitions.includes(needle), needle);
  }
  const stencil = fs.readFileSync(
    path.join(__dirname, '..', 'modules/mvmt-compositor/ios/PosterStencil.swift'),
    'utf8',
  );
  for (const needle of ['personLayerBlend', 'personImageMix', 'slot: Int = 0']) {
    assert.ok(stencil.includes(needle), needle);
  }
});
