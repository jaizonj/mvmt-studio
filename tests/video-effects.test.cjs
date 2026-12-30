const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  VIDEO_EFFECT_CATEGORIES,
  VIDEO_EFFECT_CATALOG,
  VIDEO_EFFECT_KINDS,
  MAX_VIDEO_EFFECTS_PER_CUT,
  getVideoEffectDef,
  isVideoEffectKind,
  videoEffectsInCategory,
  primaryVideoEffectParam,
  createVideoEffect,
  sanitizeVideoEffect,
  sanitizeVideoEffects,
  sanitizeVideoEffectParams,
  resolveVideoEffect,
  resolveVideoEffects,
  videoEffectSeedForCut,
  videoEffectWindow,
  videoEffectProgressAtFrame,
  videoEffectEnvelopeAtFrame,
  segmentVideoEffects,
  segmentHasVideoEffect,
  applyVideoEffectToSegment,
  removeVideoEffectFromSegment,
  removeVideoEffectKindFromSegment,
  toggleVideoEffectOnSegment,
  updateVideoEffectOnSegment,
  clearVideoEffectsFromSegment,
} = require('./.build-video-effects/src/lib/videoEffects.js');

// The exact kind ids from the overhaul spec — order in the catalog is
// grouped by category, so compare as sets here and pin the count.
const EXPECTED_KINDS = [
  'shake', 'repeat-shake', 'zoom-pulse', 'zoom-punch', 'bounce', 'swing',
  'float', 'spin-loop', 'ken-burns', 'whip-move', 'rgb-split', 'chromatic',
  'glitch-blocks', 'vhs', 'scanlines', 'datamosh', 'signal-roll', 'strobe',
  'negative-strobe', 'flash-pulse', 'film-grain', 'vignette', 'glow',
  'dreamy-blur', 'thermal', 'negative', 'posterize', 'halftone', 'duotone',
  'hue-cycle', 'solarize', 'xray', 'fisheye', 'bulge', 'pinch', 'swirl',
  'wave', 'ripple', 'kaleidoscope', 'mirror-split', 'four-screens', 'mosaic',
  'stretch', 'squeeze', 'tilt-shift', 'radial-blur', 'hearts', 'stars',
  'confetti', 'snow', 'rain', 'sparkles', 'bokeh', 'embers', 'bubbles',
  'petals', 'dust', 'light-leak', 'speed-lines', 'fade-in', 'zoom-in',
  'slide-in', 'spin-in', 'bounce-in', 'glitch-in', 'fade-out', 'zoom-out',
  'slide-out', 'tv-off', 'pulse', 'heartbeat', 'jitter', 'wobble',
];

test('catalog: exact kind set, no dupes, every category populated', () => {
  assert.equal(VIDEO_EFFECT_CATALOG.length, EXPECTED_KINDS.length);
  assert.deepEqual([...VIDEO_EFFECT_KINDS].sort(), [...EXPECTED_KINDS].sort());
  assert.equal(new Set(VIDEO_EFFECT_KINDS).size, EXPECTED_KINDS.length);
  assert.deepEqual(VIDEO_EFFECT_CATEGORIES, [
    'Motion', 'Glitch', 'Retro', 'Color',
    'Distort', 'Particles', 'Overlay', 'Animation',
  ]);
  for (const category of VIDEO_EFFECT_CATEGORIES) {
    assert.ok(videoEffectsInCategory(category).length >= 3, `${category} populated`);
    for (const def of videoEffectsInCategory(category)) {
      assert.equal(def.category, category);
    }
  }
});

test('catalog: every entry is picker-complete and self-consistent', () => {
  const icons = new Set();
  for (const def of VIDEO_EFFECT_CATALOG) {
    assert.ok(def.name.length > 0, `${def.kind} name`);
    assert.ok(def.blurb.length > 10, `${def.kind} blurb`);
    assert.match(def.icon, /^[a-z0-9]+(-[a-z0-9]+)*$/, `${def.kind} icon`);
    assert.ok(!icons.has(def.icon), `${def.kind} icon unique`);
    icons.add(def.icon);
    assert.ok(def.defaultIntensity > 0 && def.defaultIntensity <= 1, `${def.kind} intensity`);
    if (def.category === 'Animation') {
      assert.ok(
        def.defaultDurationFrames >= 10 && def.defaultDurationFrames <= 21,
        `${def.kind} in/out window ~15 frames`,
      );
    } else {
      assert.equal(def.defaultDurationFrames, null, `${def.kind} sustained = whole cut`);
    }
    const outKind = def.kind.endsWith('-out') || def.kind === 'tv-off';
    assert.equal(def.anchor, outKind ? 'end' : 'start', `${def.kind} anchor`);
    // Params: unique keys, at most one primary, defaults inside range.
    const keys = def.params.map((p) => p.key);
    assert.equal(new Set(keys).size, keys.length, `${def.kind} param keys unique`);
    assert.ok(def.params.filter((p) => p.primary).length <= 1, `${def.kind} one primary`);
    for (const spec of def.params) {
      assert.ok(spec.label.length > 0, `${def.kind}.${spec.key} label`);
      if (spec.kind === 'number') {
        assert.ok(spec.min < spec.max, `${def.kind}.${spec.key} range`);
        assert.ok(spec.default >= spec.min && spec.default <= spec.max, `${def.kind}.${spec.key} default in range`);
        assert.ok(spec.step > 0, `${def.kind}.${spec.key} step`);
      } else if (spec.kind === 'enum') {
        assert.ok(spec.options.includes(spec.default), `${def.kind}.${spec.key} default is an option`);
      }
    }
    assert.equal(getVideoEffectDef(def.kind), def);
    assert.ok(isVideoEffectKind(def.kind));
  }
  assert.equal(isVideoEffectKind('nope'), false);
  assert.equal(isVideoEffectKind(42), false);
  assert.equal(isVideoEffectKind(undefined), false);
  assert.throws(() => getVideoEffectDef('nope'));
  // Intensity-only effects have no primary slider; slider effects do.
  assert.equal(primaryVideoEffectParam('negative'), undefined);
  assert.equal(primaryVideoEffectParam('posterize').key, 'levels');
  assert.equal(primaryVideoEffectParam('hearts').key, 'count');
});

test('create: catalog defaults, overrides clamp, deterministic seed/id', () => {
  const shake = createVideoEffect('shake');
  assert.equal(shake.kind, 'shake');
  assert.equal(shake.intensity, getVideoEffectDef('shake').defaultIntensity);
  assert.equal(shake.startOffsetFrames, undefined);
  assert.equal(shake.durationFrames, undefined);
  assert.deepEqual(shake.params, sanitizeVideoEffectParams(getVideoEffectDef('shake'), undefined));
  // Same kind, no overrides -> identical instance (stable re-apply).
  assert.deepEqual(createVideoEffect('shake'), shake);

  const custom = createVideoEffect('posterize', {
    id: 'fx-1', intensity: 4, startOffsetFrames: -3.6, durationFrames: 0,
    seed: -12.9, params: { levels: 99 },
  });
  assert.equal(custom.id, 'fx-1');
  assert.equal(custom.intensity, 1);
  assert.equal(custom.startOffsetFrames, 0);
  assert.equal(custom.durationFrames, 1);
  assert.equal(custom.seed, 12);
  assert.equal(custom.params.levels, 12);

  assert.equal(videoEffectSeedForCut('cut-a', 'vhs'), videoEffectSeedForCut('cut-a', 'vhs'));
  assert.notEqual(videoEffectSeedForCut('cut-a', 'vhs'), videoEffectSeedForCut('cut-b', 'vhs'));
  assert.notEqual(
    videoEffectSeedForCut('cut-a', 'vhs', 1),
    videoEffectSeedForCut('cut-a', 'vhs', 2),
  );
});

test('sanitize: unknown kinds dropped, junk fields repaired, never throws', () => {
  assert.equal(sanitizeVideoEffect(undefined), undefined);
  assert.equal(sanitizeVideoEffect(null), undefined);
  assert.equal(sanitizeVideoEffect('shake'), undefined);
  assert.equal(sanitizeVideoEffect({ kind: 'does-not-exist' }), undefined);

  const clean = sanitizeVideoEffect({
    kind: 'rgb-split', intensity: 'loud', startOffsetFrames: 7.4,
    durationFrames: 999999, seed: NaN,
    params: { offset: 2, axis: 'sideways', bogus: 1 },
  });
  assert.equal(clean.intensity, getVideoEffectDef('rgb-split').defaultIntensity);
  assert.equal(clean.startOffsetFrames, 7);
  assert.equal(clean.durationFrames, 3600);
  assert.equal(clean.seed, 0);
  assert.equal(clean.id, 'rgb-split-0');
  assert.deepEqual(clean.params, { offset: 1, axis: 'horizontal' });

  const stack = sanitizeVideoEffects([
    { id: 'a', kind: 'shake' },
    { id: 'a', kind: 'vhs' }, // duplicate id: first wins
    { kind: 'nope' },
    'garbage',
    { id: 'b', kind: 'snow' },
  ]);
  assert.deepEqual(stack.map((e) => e.id), ['a', 'b']);
  assert.deepEqual(sanitizeVideoEffects('nope'), []);
  assert.deepEqual(sanitizeVideoEffects(undefined), []);

  const many = Array.from({ length: 20 }, (_, i) => ({ id: `fx-${i}`, kind: 'dust' }));
  assert.equal(sanitizeVideoEffects(many).length, MAX_VIDEO_EFFECTS_PER_CUT);
});

test('resolve: fills defaults; cut length resolves whole-cut and end anchor', () => {
  const fadeOut = resolveVideoEffect(createVideoEffect('fade-out'), 90);
  assert.equal(fadeOut.durationFrames, 15);
  assert.equal(fadeOut.startOffsetFrames, 75);
  assert.equal(fadeOut.endOffsetFrames, 90);
  assert.equal(fadeOut.category, 'Animation');
  assert.deepEqual(fadeOut.params, { curve: 'smooth' });

  const grain = resolveVideoEffect(createVideoEffect('film-grain'), 90);
  assert.equal(grain.startOffsetFrames, 0);
  assert.equal(grain.durationFrames, 90);
  assert.equal(grain.endOffsetFrames, 90);

  // Without a cut length, whole-cut stays unresolved (null), not guessed.
  const unresolved = resolveVideoEffect(createVideoEffect('film-grain'));
  assert.equal(unresolved.durationFrames, null);
  assert.equal(unresolved.endOffsetFrames, null);

  assert.equal(resolveVideoEffect(undefined), undefined);
  assert.equal(resolveVideoEffect({ kind: 'nope' }), undefined);
  assert.deepEqual(resolveVideoEffects(undefined), []);
  assert.equal(
    resolveVideoEffects([createVideoEffect('shake'), { kind: 'nope' }], 60).length,
    1,
  );
});

test('window: anchors, explicit offsets, clamping into short cuts', () => {
  assert.deepEqual(videoEffectWindow({ kind: 'shake' }, 60), {
    startFrame: 0, endFrame: 60, durationFrames: 60,
  });
  assert.deepEqual(videoEffectWindow({ kind: 'fade-in' }, 60), {
    startFrame: 0, endFrame: 15, durationFrames: 15,
  });
  assert.deepEqual(videoEffectWindow({ kind: 'tv-off' }, 60), {
    startFrame: 48, endFrame: 60, durationFrames: 12,
  });
  // Explicit window wins over anchor/default.
  assert.deepEqual(
    videoEffectWindow({ kind: 'fade-out', startOffsetFrames: 5, durationFrames: 10 }, 60),
    { startFrame: 5, endFrame: 15, durationFrames: 10 },
  );
  // Window longer than the cut clamps; start past the end is no window.
  assert.deepEqual(videoEffectWindow({ kind: 'fade-in' }, 10), {
    startFrame: 0, endFrame: 10, durationFrames: 10,
  });
  assert.equal(videoEffectWindow({ kind: 'shake', startOffsetFrames: 60 }, 60), null);
  assert.equal(videoEffectWindow({ kind: 'shake' }, 0), null);
  assert.equal(videoEffectWindow({ kind: 'shake' }, NaN), null);
  assert.equal(videoEffectWindow({ kind: 'nope' }, 60), null);
});

test('progress: half-open window, null outside, pure in frame', () => {
  const fadeIn = { kind: 'fade-in' };
  assert.equal(videoEffectProgressAtFrame(fadeIn, 0, 60), 0);
  assert.equal(videoEffectProgressAtFrame(fadeIn, 14, 60), 14 / 15);
  assert.equal(videoEffectProgressAtFrame(fadeIn, 15, 60), null);
  assert.equal(videoEffectProgressAtFrame(fadeIn, -1, 60), null);
  const fadeOut = { kind: 'fade-out' };
  assert.equal(videoEffectProgressAtFrame(fadeOut, 44, 60), null);
  assert.equal(videoEffectProgressAtFrame(fadeOut, 45, 60), 0);
  assert.ok(videoEffectProgressAtFrame({ kind: 'shake' }, 59, 60) < 1);
  assert.equal(videoEffectProgressAtFrame(fadeIn, NaN, 60), null);
});

test('envelope: sustained ramps at edges, animation is full inside', () => {
  const shake = { kind: 'shake' };
  assert.equal(videoEffectEnvelopeAtFrame(shake, -1, 60), 0);
  assert.equal(videoEffectEnvelopeAtFrame(shake, 60, 60), 0);
  const first = videoEffectEnvelopeAtFrame(shake, 0, 60);
  assert.ok(first > 0 && first < 1, 'ramps in, no pop');
  assert.equal(videoEffectEnvelopeAtFrame(shake, 30, 60), 1);
  const last = videoEffectEnvelopeAtFrame(shake, 59, 60);
  assert.ok(last > 0 && last < 1, 'ramps out');
  assert.ok(Math.abs(first - last) < 1e-9, 'symmetric edges');
  // Mid-cut window ramps at its own edges, zero outside it.
  const windowed = { kind: 'glow', startOffsetFrames: 20, durationFrames: 20 };
  assert.equal(videoEffectEnvelopeAtFrame(windowed, 19, 60), 0);
  assert.ok(videoEffectEnvelopeAtFrame(windowed, 20, 60) < 1);
  assert.equal(videoEffectEnvelopeAtFrame(windowed, 30, 60), 1);
  assert.equal(videoEffectEnvelopeAtFrame(windowed, 40, 60), 0);
  // Animation: exactly 1 inside (its progress curve is the ramp).
  assert.equal(videoEffectEnvelopeAtFrame({ kind: 'fade-in' }, 0, 60), 1);
  assert.equal(videoEffectEnvelopeAtFrame({ kind: 'fade-in' }, 14, 60), 1);
  assert.equal(videoEffectEnvelopeAtFrame({ kind: 'fade-in' }, 15, 60), 0);
  // Tiny cuts never divide by zero or exceed 1.
  for (let f = 0; f < 4; f += 1) {
    const v = videoEffectEnvelopeAtFrame(shake, f, 4);
    assert.ok(v >= 0 && v <= 1, `tiny cut frame ${f}`);
  }
  assert.equal(videoEffectEnvelopeAtFrame(shake, 0, 1), 1);
  assert.equal(videoEffectEnvelopeAtFrame(shake, NaN, 60), 0);
});

test('apply helpers: pure, replace-by-id, cap, toggle, update, remove', () => {
  const segment = { id: 'cut-1', takeId: 'take-9' };
  const withShake = applyVideoEffectToSegment(segment, 'shake');
  assert.equal(segment.videoEffects, undefined, 'input not mutated');
  assert.equal(withShake.id, 'cut-1', 'other fields preserved');
  assert.equal(withShake.videoEffects.length, 1);
  assert.ok(segmentHasVideoEffect(withShake, 'shake'));
  assert.equal(segmentHasVideoEffect(withShake, 'vhs'), false);

  // Re-applying the same instance id replaces instead of stacking.
  const adjusted = applyVideoEffectToSegment(withShake, {
    ...withShake.videoEffects[0], intensity: 0.25,
  });
  assert.equal(adjusted.videoEffects.length, 1);
  assert.equal(adjusted.videoEffects[0].intensity, 0.25);

  // Stacking a second kind appends; invalid kind is a no-op (same ref).
  const stacked = applyVideoEffectToSegment(adjusted, 'film-grain');
  assert.deepEqual(stacked.videoEffects.map((e) => e.kind), ['shake', 'film-grain']);
  assert.equal(applyVideoEffectToSegment(stacked, 'nope'), stacked);

  // Cap: a full stack refuses new ids but still replaces existing ones.
  let full = { id: 'cut-2' };
  for (const kind of VIDEO_EFFECT_KINDS.slice(0, MAX_VIDEO_EFFECTS_PER_CUT)) {
    full = applyVideoEffectToSegment(full, kind);
  }
  assert.equal(full.videoEffects.length, MAX_VIDEO_EFFECTS_PER_CUT);
  assert.equal(applyVideoEffectToSegment(full, 'wobble'), full);

  // Toggle on/off by kind.
  const toggledOff = toggleVideoEffectOnSegment(stacked, 'shake');
  assert.deepEqual(toggledOff.videoEffects.map((e) => e.kind), ['film-grain']);
  const toggledOn = toggleVideoEffectOnSegment(toggledOff, 'shake');
  assert.deepEqual(toggledOn.videoEffects.map((e) => e.kind), ['film-grain', 'shake']);

  // Update patches intensity/params, identity fields are pinned.
  const grainId = stacked.videoEffects[1].id;
  const updated = updateVideoEffectOnSegment(stacked, grainId, {
    intensity: 2, params: { amount: 0.1 }, kind: 'vhs', id: 'hijack',
  });
  const grain = updated.videoEffects.find((e) => e.id === grainId);
  assert.equal(grain.kind, 'film-grain');
  assert.equal(grain.intensity, 1);
  assert.equal(grain.params.amount, 0.1);
  assert.ok('size' in grain.params, 'untouched params survive the patch');
  assert.equal(updateVideoEffectOnSegment(stacked, 'missing', { intensity: 0 }), stacked);

  // Remove by id / by kind / clear; no-ops keep the same reference.
  assert.equal(removeVideoEffectFromSegment(stacked, grainId).videoEffects.length, 1);
  assert.equal(removeVideoEffectFromSegment(stacked, 'missing'), stacked);
  assert.equal(removeVideoEffectKindFromSegment(stacked, 'shake').videoEffects.length, 1);
  assert.deepEqual(clearVideoEffectsFromSegment(stacked).videoEffects, []);
  assert.equal(clearVideoEffectsFromSegment(segment), segment);
  assert.deepEqual(segmentVideoEffects(undefined), []);
  // Stored junk on a segment sanitizes on read.
  assert.deepEqual(
    segmentVideoEffects({ videoEffects: [{ kind: 'nope' }, { id: 'x', kind: 'snow' }] })
      .map((e) => e.kind),
    ['snow'],
  );
});

test('module stays dependency-free (no React/native/EDL imports)', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'src/lib/videoEffects.ts'),
    'utf8',
  );
  assert.ok(!/^\s*import\s/m.test(source), 'no imports at all');
  assert.ok(!source.includes('require('), 'no requires');
});

test('kernel reads every catalog param key (no dead knobs)', () => {
  // The native kernel takes a numeric params dictionary, so a
  // catalog knob only does something if VideoEffects.swift
  // actually reads its key (param/knob/optionIndex/params[...]).
  // Enum keys the bridge re-encodes under another name are the
  // documented exceptions (see videoEffectParamsJson in
  // src/lib/edl.ts and the VideoEffects.swift header):
  // `axis` rides `vertical` (0 horizontal / 1 vertical /
  // 0.5 diagonal); `direction` rides the `direction` sign
  // (and `vertical` for compass directions).
  const ENCODED_AS = { axis: 'vertical', direction: 'direction' };
  const swift = fs.readFileSync(
    path.join(__dirname, '..', 'modules/mvmt-compositor/ios/VideoEffects.swift'),
    'utf8',
  );
  const reads = new Set();
  for (const match of swift.matchAll(
    /(?:param|knob|optionIndex)\("([A-Za-z]+)"/g,
  )) {
    reads.add(match[1]);
  }
  for (const match of swift.matchAll(/params\["([A-Za-z]+)"\]/g)) {
    reads.add(match[1]);
  }
  assert.ok(reads.size > 20, 'kernel param reads found');
  const dead = [];
  for (const def of VIDEO_EFFECT_CATALOG) {
    for (const spec of def.params) {
      const key = ENCODED_AS[spec.key] ?? spec.key;
      if (!reads.has(key)) dead.push(`${def.kind}.${spec.key}`);
    }
  }
  assert.deepEqual(dead, [], 'every catalog param reaches the kernel');
  // The enum/count knobs that used to be silently dropped:
  // thermal palette, mirror/radial/speed-lines mode, fade/zoom
  // curve, bounce-in bounces, chromatic falloff, stars/sparkles
  // twinkle, petals sway, flash-pulse color.
  for (const key of [
    'palette', 'mode', 'curve', 'bounces',
    'falloff', 'twinkle', 'sway', 'color',
  ]) {
    assert.ok(reads.has(key), `kernel reads "${key}"`);
  }
});
