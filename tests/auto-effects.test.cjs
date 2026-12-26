/**
 * Node tests for Auto Effects presets + per-cut mask outline
 * (src/lib/autoEffects.ts, EdlSegment.maskEffect/outlineOnly in
 * src/lib/edl.ts, outline plate in src/lib/backgrounds.ts,
 * persistence sanitize) — 2026-12-26 contract:
 * docs/audits/auto-effects-mask-outline-2026-12-26.md.
 *
 * backgrounds.ts imports Expo modules + bundled assets, so those
 * are stubbed at the module loader (same pattern as
 * tests/take-effects.test.cjs).
 *
 * Run: npm run test:auto-effects
 */
/* global __dirname */
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'expo-asset') return { Asset: { fromModule: () => ({}) } };
  if (request === 'expo-image-picker') return {};
  if (request === 'expo-file-system') {
    class StubPath {}
    return { Directory: StubPath, File: StubPath, Paths: { document: '/tmp' } };
  }
  if (request === './media' || request.endsWith('/media')) {
    return { persistBackgroundFile: async (uri) => uri };
  }
  if (/\.(jpg|jpeg|png|mp4|mov)$/.test(request)) return 1;
  return originalLoad.apply(this, arguments);
};

const BUILD = './.build-auto-effects/src/lib';
const {
  AUTO_EFFECT_PRESETS,
  applyAutoEffectPreset,
  getAutoEffectPreset,
  isAutoEffectPresetId,
} = require(`${BUILD}/autoEffects.js`);
const {
  emptyEdl,
  layoutSegments,
  validateEdl,
  edlToCompositeRequest,
  sanitizeMaskEffect,
  sanitizeOutlineOnly,
  sanitizeBackgroundOpacity,
  sanitizeCloneTakeId,
  maskRequiredTakeIds,
  outlinePlateBackground,
} = require(`${BUILD}/edl.js`);
const { backgroundRequestForTake, sanitizeTakeBackground } = require(`${BUILD}/backgrounds.js`);
const { sanitizePersistedProjects } = require(`${BUILD}/persistence.js`);
const {
  PERSON_RENDER_DEFAULTS,
  OUTLINE_EFFECT_MODES,
} = require(`${BUILD}/posterStencil.js`);
const { LOOK_PRESETS } = require(`${BUILD}/looks.js`);
const { getTransition } = require(`${BUILD}/transitions.js`);

const FPS = 30;
const seg = (id, over = {}) => ({
  id,
  takeId: 'a',
  timelineStartFrame: 0,
  sourceStartFrame: 0,
  durationFrames: 60,
  ...over,
});
const segments = (n) =>
  Array.from({ length: n }, (_, i) =>
    seg(`s${i}`, { timelineStartFrame: i * 60, sourceStartFrame: i * 60 }),
  );
const take = (id, over = {}) => ({
  id,
  uri: `file:///takes/${id}.mov`,
  createdAt: 0,
  facing: 'back',
  trackOffsetSeconds: 0,
  ...over,
});
const platedTake = () =>
  take('a', {
    background: {
      kind: 'location',
      locationId: 'studio',
      edge: 0.7,
      lightMatch: 0.4,
      render: { mode: 'silhouette', color: '#FF2E88' },
    },
  });

test('catalog: >=8 vibes incl. contract ids, valid pace/rhythm, no grade, varied combos', () => {
  assert.ok(AUTO_EFFECT_PRESETS.length >= 46, '16 + 30 new presets');
  const ids = AUTO_EFFECT_PRESETS.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, 'unique ids');
  for (const id of ['smooth', 'hype', 'glitch', 'dreamy', 'raw', 'poster-pop']) {
    assert.ok(ids.includes(id), id);
    assert.ok(isAutoEffectPresetId(id), id);
    assert.equal(getAutoEffectPreset(id).id, id);
  }
  assert.equal(isAutoEffectPresetId('nope'), false);
  let outlinePresets = 0;
  for (const preset of AUTO_EFFECT_PRESETS) {
    assert.ok(preset.label && preset.blurb, preset.id);
    assert.ok(!/\bAI\b/.test(`${preset.label} ${preset.blurb}`), preset.id);
    assert.ok(
      ['chill', 'normal', 'fast', 'rapid'].includes(preset.shuffleFrequency),
      preset.id,
    );
    assert.equal(preset.lookId, undefined, `${preset.id} must not carry a grade`);
    if (preset.rhythmModeId) {
      assert.ok(
        ['fast-cuts', 'fast-slow-fast', 'repeat', 'stutter'].includes(
          preset.rhythmModeId,
        ),
        preset.id,
      );
    }
    // Varied combo: >=4 steps, neighbours differ incl. wrap,
    // durations inside the catalog range for the kind.
    const pattern = preset.transitionPattern;
    assert.ok(pattern.length >= 4, preset.id);
    pattern.forEach((step, i) => {
      const def = getTransition(step.kind);
      assert.ok(
        step.durationFrames >= def.minDurationFrames &&
          step.durationFrames <= def.maxDurationFrames,
        `${preset.id}/${step.kind} duration`,
      );
      assert.notEqual(step.kind, pattern[(i + 1) % pattern.length].kind, preset.id);
    });
    if (preset.outlinePattern) {
      outlinePresets += 1;
      assert.ok(preset.outlinePattern.length >= 3, preset.id);
      for (const mode of preset.outlinePattern) {
        // Outline/inset modes, plus duotone on inset-flash (any
        // per-cut maskEffect renders over the original plate).
        assert.ok(
          mode === null || OUTLINE_EFFECT_MODES.includes(mode) || mode === 'duotone',
          `${preset.id}/${mode}`,
        );
      }
    }
  }
  assert.ok(outlinePresets >= 3, 'some presets assign outline patterns');
});

test('apply: deterministic, transition on every cut except first, timing untouched', () => {
  const input = segments(9);
  input[0].transitionIn = { kind: 'dip', durationFrames: 12 };
  const snapshot = JSON.stringify(input);
  const a = applyAutoEffectPreset(input, 'hype');
  const b = applyAutoEffectPreset(input, 'hype');
  assert.deepEqual(a, b, 'same input + preset = same result');
  assert.equal(JSON.stringify(input), snapshot, 'input not mutated');
  assert.equal(a.shuffleFrequency, 'rapid');
  assert.equal(a.lookId, 'original', 'presets never grade');
  assert.equal(a.rhythmModeId, 'fast-cuts');
  assert.equal('transitionIn' in a.segments[0], false, 'first cut stripped');
  const preset = getAutoEffectPreset('hype');
  a.segments.forEach((s, i) => {
    assert.equal(s.timelineStartFrame, i * 60);
    assert.equal(s.sourceStartFrame, i * 60);
    assert.equal(s.durationFrames, 60);
    if (i > 0) {
      const step = preset.transitionPattern[(i - 1) % preset.transitionPattern.length];
      assert.equal(s.transitionIn.kind, step.kind, `cut ${i}`);
      assert.equal(s.transitionIn.durationFrames, step.durationFrames, `cut ${i}`);
      assert.equal(typeof s.transitionIn.seed, 'number', `cut ${i} seed`);
    }
  });
  // Seeds vary per boundary (noise kinds do not repeat identically).
  const seeds = a.segments.slice(1).map((s) => s.transitionIn.seed);
  assert.equal(new Set(seeds).size, seeds.length);
  // Empty cut list still returns the preset choices.
  const empty = applyAutoEffectPreset([], 'smooth');
  assert.deepEqual(empty.segments, []);
  assert.equal(empty.shuffleFrequency, 'chill');
  assert.equal('rhythmModeId' in empty, false);
  assert.throws(() => applyAutoEffectPreset(input, 'nope'), /Unknown auto effect/);
});

test('apply: outline pattern cycles per cut incl. first, null = clean room cut', () => {
  const { segments: out } = applyAutoEffectPreset(segments(8), 'poster-pop');
  const pattern = getAutoEffectPreset('poster-pop').outlinePattern;
  out.forEach((s, i) => {
    const mode = pattern[i % pattern.length];
    assert.equal(s.outlineOnly, true, `cut ${i}`);
    if (mode === null) assert.equal(s.maskEffect, null, `cut ${i}`);
    else assert.deepEqual(s.maskEffect, PERSON_RENDER_DEFAULTS[mode], `cut ${i}`);
  });
  // Hype pattern has clean-room nulls.
  const hype = applyAutoEffectPreset(segments(4), 'hype').segments;
  assert.equal(hype[0].maskEffect.mode, 'outline-pulse');
  assert.equal(hype[1].maskEffect, null);
  assert.equal(hype[1].outlineOnly, true);
  // A preset without an outline pattern leaves mask fields alone.
  const withMask = segments(3);
  withMask[1].maskEffect = { ...PERSON_RENDER_DEFAULTS.hearts };
  withMask[1].outlineOnly = true;
  const smooth = applyAutoEffectPreset(withMask, 'smooth').segments;
  assert.equal(smooth[1].maskEffect.mode, 'hearts');
  assert.equal(smooth[1].outlineOnly, true);
  assert.equal('maskEffect' in smooth[0], false);
});

test('apply: inset-flash cycles flash/split transitions + inset/halftone/duotone cuts', () => {
  const preset = getAutoEffectPreset('inset-flash');
  assert.ok(preset, 'inset-flash preset exists');
  assert.ok(isAutoEffectPresetId('inset-flash'));
  assert.deepEqual(
    preset.transitionPattern.map((step) => step.kind),
    ['flash-burst', 'split-wipe', 'flash-burst', 'split-wipe'],
  );
  assert.deepEqual(preset.outlinePattern, [
    'recursive-inset', 'halftone', 'duotone', 'inset-clone',
  ]);
  const { segments: out } = applyAutoEffectPreset(segments(8), 'inset-flash');
  out.forEach((seg, i) => {
    const mode = preset.outlinePattern[i % preset.outlinePattern.length];
    assert.equal(seg.maskEffect.mode, mode, `cut ${i} person mode`);
    assert.deepEqual(seg.maskEffect, PERSON_RENDER_DEFAULTS[mode], `cut ${i} defaults`);
    assert.equal(seg.outlineOnly, true, `cut ${i} original room`);
    if (i > 0) {
      const step = preset.transitionPattern[(i - 1) % preset.transitionPattern.length];
      assert.equal(seg.transitionIn.kind, step.kind, `cut ${i} transition`);
      assert.equal(seg.transitionIn.durationFrames, step.durationFrames, `cut ${i} width`);
    }
  });
  assert.equal('transitionIn' in out[0], false, 'first cut has no entry transition');
});

test('apply: locked always respected, preserveOverrides keeps user cuts', () => {
  const input = segments(4);
  input[1].transitionIn = { kind: 'dip', durationFrames: 12, locked: true };
  input[2].transitionIn = { kind: 'wipe', durationFrames: 15 };
  input[2].maskEffect = { ...PERSON_RENDER_DEFAULTS.doodle };
  input[2].outlineOnly = true;
  input[3].maskEffect = null;

  const overwritten = applyAutoEffectPreset(input, 'hype').segments;
  assert.equal(overwritten[1].transitionIn.kind, 'dip', 'locked kept');
  assert.equal(overwritten[1].transitionIn.locked, true);
  assert.notEqual(overwritten[2].transitionIn.kind, 'wipe', 'unlocked overwritten');
  assert.notEqual(overwritten[2].maskEffect.mode, 'doodle', 'mask overwritten');

  const preserved = applyAutoEffectPreset(input, 'hype', {
    preserveOverrides: true,
  }).segments;
  assert.equal(preserved[1].transitionIn.kind, 'dip');
  assert.equal(preserved[2].transitionIn.kind, 'wipe', 'existing boundary kept');
  assert.equal(preserved[2].maskEffect.mode, 'doodle', 'existing mask kept');
  assert.equal(preserved[3].maskEffect, null, 'explicit none kept');
  assert.equal('outlineOnly' in preserved[3], false);
  // Untouched cuts still get the preset under preserveOverrides.
  assert.ok(preserved[3].transitionIn, 'untouched boundary filled');
  assert.equal(preserved[0].maskEffect.mode, 'outline-pulse');
});

test('edl: layout/validate carry maskEffect + outlineOnly, junk drops to inherit', () => {
  assert.equal(sanitizeMaskEffect(undefined), undefined);
  assert.equal(sanitizeMaskEffect(null), null);
  assert.equal(sanitizeMaskEffect('hearts'), undefined);
  assert.equal(sanitizeMaskEffect({ mode: 'normal' }), undefined);
  assert.equal(sanitizeMaskEffect({ mode: 'hearts' }).mode, 'hearts');
  assert.equal(sanitizeOutlineOnly(true), true);
  assert.equal(sanitizeOutlineOnly(false), undefined);
  assert.equal(sanitizeOutlineOnly('yes'), undefined);

  const edl = layoutSegments(
    [
      { id: 'a', takeId: 'a', sourceStartFrame: 0, durationFrames: 60, maskEffect: { mode: 'hearts' }, outlineOnly: true },
      { id: 'b', takeId: 'a', sourceStartFrame: 60, durationFrames: 60, maskEffect: null },
      { id: 'c', takeId: 'a', sourceStartFrame: 120, durationFrames: 60, maskEffect: 'junk', outlineOnly: false },
      { id: 'd', takeId: 'a', sourceStartFrame: 180, durationFrames: 60 },
    ],
    emptyEdl(FPS),
  );
  assert.equal(edl.segments[0].maskEffect.mode, 'hearts');
  assert.deepEqual(edl.segments[0].maskEffect, PERSON_RENDER_DEFAULTS.hearts);
  assert.equal(edl.segments[0].outlineOnly, true);
  assert.equal(edl.segments[1].maskEffect, null);
  assert.equal('maskEffect' in edl.segments[2], false);
  assert.equal('outlineOnly' in edl.segments[2], false);
  assert.equal('maskEffect' in edl.segments[3], false);

  const validated = validateEdl(edl, [{ takeId: 'a', durationFrames: 200 }]);
  assert.deepEqual(
    validated.edl.segments.map((s) => [s.maskEffect?.mode ?? s.maskEffect, s.outlineOnly]),
    [['hearts', true], [null, undefined], [undefined, undefined], [undefined, undefined]],
  );
});

function requestFor(partials, takeBackground) {
  const edl = layoutSegments(partials, {
    ...emptyEdl(FPS),
    audio: { uri: 'file:///song.mp3', regionStartFrame: 0, volume: 1 },
  });
  return edlToCompositeRequest(edl, (id) => `file:///${id}.mov`, { takeBackground });
}
const plate = () => ({
  kind: 'poster',
  catalogId: 'poster-x',
  uri: 'file:///poster.jpg',
  gradientTop: '#000000',
  gradientBottom: '#FFFFFF',
  posterTitle: 'Poster',
  edge: 0.7,
  lightMatch: 0.4,
  maskFps: 15,
  maskQuality: 'auto',
  render: { mode: 'silhouette' },
});

test('request: cut effect / outlineOnly force blurred 0/0 original plate', () => {
  const seen = [];
  const req = requestFor(
    [
      { id: 'a', takeId: 'a', sourceStartFrame: 0, durationFrames: 60, maskEffect: { mode: 'hearts' }, outlineOnly: true },
      { id: 'b', takeId: 'a', sourceStartFrame: 60, durationFrames: 60, outlineOnly: true },
      { id: 'c', takeId: 'a', sourceStartFrame: 120, durationFrames: 60, maskEffect: null, outlineOnly: true },
      { id: 'd', takeId: 'a', sourceStartFrame: 180, durationFrames: 60, maskEffect: null },
      { id: 'e', takeId: 'a', sourceStartFrame: 240, durationFrames: 60, maskEffect: { mode: 'doodle' }, maskEnabled: false },
      { id: 'f', takeId: 'a', sourceStartFrame: 300, durationFrames: 60 },
    ],
    (takeId, maskEnabled, cutMask) => {
      seen.push(cutMask);
      return plate();
    },
  );
  const [a, b, c, d, e, f] = req.clips.map((clip) => clip.background);
  // Cut effect over the exact original room; plate identity gone.
  assert.equal(a.kind, 'blurred');
  assert.equal(a.blurAmount, 0);
  assert.equal(a.dimAmount, 0);
  assert.equal(a.render.mode, 'hearts');
  assert.equal(a.edge, 0.7, 'mask settings carry from resolver plate');
  for (const key of ['catalogId', 'uri', 'posterTitle', 'gradientTop', 'poster']) {
    assert.equal(key in a, false, key);
  }
  // outlineOnly + inherit: take effect over original room.
  assert.equal(b.kind, 'blurred');
  assert.equal(b.blurAmount, 0);
  assert.equal(b.dimAmount, 0);
  assert.equal(b.render.mode, 'silhouette');
  // Explicit none + outlineOnly: clean original room, no render.
  assert.equal(c.kind, 'blurred');
  assert.equal('render' in c, false);
  assert.equal('renderLayers' in c, false);
  // Explicit none alone: take plate stays, effect stripped.
  assert.equal(d.kind, 'poster');
  assert.equal('render' in d, false);
  // maskEnabled false suppresses everything, cut effect included.
  assert.equal(e, undefined);
  // Untouched cut: resolver plate verbatim.
  assert.equal(f.kind, 'poster');
  assert.equal(f.render.mode, 'silhouette');
  // Resolver received the sanitised per-cut fields.
  assert.equal(seen[0].maskEffect.mode, 'hearts');
  assert.equal(seen[0].outlineOnly, true);
  // The maskEnabled:false cut never reaches the resolver.
  assert.equal(seen.length, 5);
  assert.deepEqual(seen[4], {});
});

test('request: cut effect renders with no resolver plate at all', () => {
  const req = requestFor(
    [
      { id: 'a', takeId: 'a', sourceStartFrame: 0, durationFrames: 60, maskEffect: { mode: 'electric-outline' } },
      { id: 'b', takeId: 'a', sourceStartFrame: 60, durationFrames: 60 },
    ],
    () => undefined,
  );
  assert.equal(req.clips[0].background.kind, 'blurred');
  assert.equal(req.clips[0].background.blurAmount, 0);
  assert.equal(req.clips[0].background.dimAmount, 0);
  assert.equal(req.clips[0].background.render.mode, 'electric-outline');
  assert.equal('background' in req.clips[1], false);
  // Helper shape pinned directly too.
  assert.deepEqual(outlinePlateBackground(undefined, {}), {
    kind: 'blurred',
    blurAmount: 0,
    dimAmount: 0,
    edge: 0,
    lightMatch: 0.5,
    maskFps: req.clips[0].background.maskFps,
    maskQuality: req.clips[0].background.maskQuality,
  });
});

test('backgroundRequestForTake: outline plate, inherit, explicit none, suppress', () => {
  const plated = platedTake();
  const cut = backgroundRequestForTake(plated, undefined, {
    maskEffect: { mode: 'hearts' },
    outlineOnly: true,
  });
  assert.equal(cut.kind, 'blurred');
  assert.equal(cut.blurAmount, 0);
  assert.equal(cut.dimAmount, 0);
  assert.equal(cut.render.mode, 'hearts');
  assert.equal(cut.edge, 0.7);
  assert.equal(cut.lightMatch, 0.4);
  assert.equal('catalogId' in cut, false);
  assert.equal('uri' in cut, false);

  const inherit = backgroundRequestForTake(plated, undefined, { outlineOnly: true });
  assert.equal(inherit.kind, 'blurred');
  assert.equal(inherit.render.mode, 'silhouette', 'take effect inherited');

  const none = backgroundRequestForTake(plated, undefined, { maskEffect: null });
  assert.equal(none.kind, 'location', 'plate stays');
  assert.equal('render' in none, false, 'take effect suppressed');

  const clean = backgroundRequestForTake(plated, undefined, {
    maskEffect: null,
    outlineOnly: true,
  });
  assert.equal(clean.kind, 'blurred');
  assert.equal('render' in clean, false);

  assert.equal(
    backgroundRequestForTake(plated, undefined, {
      maskEnabled: false,
      maskEffect: { mode: 'hearts' },
      outlineOnly: true,
    }),
    undefined,
    'maskEnabled false suppresses all',
  );

  // Plate-less take: cut effect still renders over the room;
  // inherit with no plate stays absent, exactly as before.
  const bare = take('bare');
  const bareCut = backgroundRequestForTake(bare, undefined, {
    maskEffect: { mode: 'doodle' },
  });
  assert.equal(bareCut.kind, 'blurred');
  assert.equal(bareCut.render.mode, 'doodle');
  assert.equal(backgroundRequestForTake(bare), undefined);
  assert.equal(backgroundRequestForTake(bare, undefined, { maskEffect: null }), undefined);
});

test('persistence: maskEffect/outlineOnly round-trip, junk drops, absent untouched', () => {
  const project = {
    id: 'p1',
    name: 'Outline',
    createdAt: 1,
    updatedAt: 2,
    track: null,
    trackRegion: { startSeconds: 0, durationSeconds: null },
    takes: [take('a')],
    edl: {
      version: 1,
      fps: 30,
      canvas: { width: 1080, height: 1920 },
      totalFrames: 240,
      audio: { uri: 'file:///song.mp3', regionStartFrame: 0, volume: 1 },
      segments: [
        { id: 's1', takeId: 'a', timelineStartFrame: 0, sourceStartFrame: 0, durationFrames: 60, maskEffect: { mode: 'hearts', neonColor: '#112233' }, outlineOnly: true },
        { id: 's2', takeId: 'a', timelineStartFrame: 60, sourceStartFrame: 60, durationFrames: 60, maskEffect: null, outlineOnly: true },
        { id: 's3', takeId: 'a', timelineStartFrame: 120, sourceStartFrame: 120, durationFrames: 60, maskEffect: 'junk', outlineOnly: 'yes' },
        { id: 's4', takeId: 'a', timelineStartFrame: 180, sourceStartFrame: 180, durationFrames: 60 },
      ],
    },
    lastShuffleSequence: null,
    shuffleFrequency: 'normal',
  };
  const envelope = { version: 1, projects: [project], activeProjectId: 'p1' };
  const loaded = sanitizePersistedProjects(JSON.parse(JSON.stringify(envelope)));
  const segs = loaded.projects[0].edl.segments;
  assert.equal(segs[0].maskEffect.mode, 'hearts');
  assert.equal(segs[0].maskEffect.neonColor, '#112233');
  assert.equal(segs[0].outlineOnly, true);
  assert.equal(segs[1].maskEffect, null);
  assert.equal(segs[1].outlineOnly, true);
  assert.equal('maskEffect' in segs[2], false, 'junk drops to inherit');
  assert.equal('outlineOnly' in segs[2], false);
  assert.equal('maskEffect' in segs[3], false, 'absent untouched');
  assert.equal('outlineOnly' in segs[3], false);
  const reloaded = sanitizePersistedProjects(JSON.parse(JSON.stringify(loaded)));
  assert.equal(
    JSON.stringify(reloaded.projects[0].edl),
    JSON.stringify(loaded.projects[0].edl),
    're-save byte-identical',
  );
});

test('apply: outline pattern lifts maskEnabled:false, reapply is idempotent', () => {
  const input = segments(4);
  input[0].maskEnabled = false;
  input[2].maskEnabled = false;
  const once = applyAutoEffectPreset(input, 'hype').segments;
  // Assigned outlines must actually show: suppression lifted.
  assert.equal('maskEnabled' in once[0], false);
  assert.equal('maskEnabled' in once[2], false);
  assert.equal(once[0].maskEffect.mode, 'outline-pulse');
  // A preset with no outline pattern leaves suppression alone.
  const smooth = applyAutoEffectPreset(input, 'smooth').segments;
  assert.equal(smooth[0].maskEnabled, false);
  // Core reapply (editor additionally skips the rhythm re-cut
  // for the same preset) returns the identical segments.
  const twice = applyAutoEffectPreset(once, 'hype').segments;
  assert.deepEqual(twice, once);
});

test('clone-pop preset: twin/triple/mirror/echo pattern per cut', () => {
  const preset = getAutoEffectPreset('clone-pop');
  assert.ok(preset, 'clone-pop preset exists');
  assert.ok(isAutoEffectPresetId('clone-pop'));
  assert.deepEqual(preset.outlinePattern, [
    'twin-clone', 'triple-clone', 'mirror-clone', 'echo-clone',
  ]);
  const { segments: out } = applyAutoEffectPreset(segments(8), 'clone-pop');
  out.forEach((seg, i) => {
    const mode = preset.outlinePattern[i % preset.outlinePattern.length];
    assert.equal(seg.maskEffect.mode, mode, `cut ${i}`);
    assert.deepEqual(seg.maskEffect, PERSON_RENDER_DEFAULTS[mode], `cut ${i}`);
    assert.equal(seg.outlineOnly, true, `cut ${i}`);
  });
  // Deterministic + idempotent like every preset.
  assert.deepEqual(applyAutoEffectPreset(out, 'clone-pop').segments, out);
  // User opacity/clone-source choices survive a preset apply;
  // junk values are normalised away.
  const input = segments(3);
  input[0].backgroundOpacity = 0.5;
  input[0].cloneTakeId = 'b';
  input[1].backgroundOpacity = 'junk';
  input[1].cloneTakeId = 42;
  input[2].backgroundOpacity = 2;
  const applied = applyAutoEffectPreset(input, 'clone-pop').segments;
  assert.equal(applied[0].backgroundOpacity, 0.5);
  assert.equal(applied[0].cloneTakeId, 'b');
  assert.equal('backgroundOpacity' in applied[1], false);
  assert.equal('cloneTakeId' in applied[1], false);
  assert.equal(applied[2].backgroundOpacity, 1, 'clamped, explicit 1 kept');
});

test('background opacity: sanitize, take plate, segment override, payload absent=1', () => {
  assert.equal(sanitizeBackgroundOpacity(undefined), undefined);
  assert.equal(sanitizeBackgroundOpacity('0.5'), undefined);
  assert.equal(sanitizeBackgroundOpacity(NaN), undefined);
  assert.equal(sanitizeBackgroundOpacity(-1), 0);
  assert.equal(sanitizeBackgroundOpacity(2), 1);
  assert.equal(sanitizeBackgroundOpacity(0.35), 0.35);
  assert.equal(sanitizeCloneTakeId('b'), 'b');
  assert.equal(sanitizeCloneTakeId(''), undefined);
  assert.equal(sanitizeCloneTakeId(7), undefined);

  // Take plate field: sparse, clamped, junk dropped.
  const plateBg = { kind: 'solid', color: '#112233', edge: 0, lightMatch: 0.5 };
  assert.equal('backgroundOpacity' in sanitizeTakeBackground(plateBg), false);
  assert.equal(
    sanitizeTakeBackground({ ...plateBg, backgroundOpacity: 0.4 }).backgroundOpacity,
    0.4,
  );
  assert.equal(
    sanitizeTakeBackground({ ...plateBg, backgroundOpacity: 9 }).backgroundOpacity,
    1,
  );
  assert.equal(
    'backgroundOpacity' in sanitizeTakeBackground({ ...plateBg, backgroundOpacity: 'x' }),
    false,
  );

  // Resolver: take opacity rides; segment override wins; 1 omits.
  const faded = take('a', { background: { ...plateBg, backgroundOpacity: 0.4 } });
  assert.equal(backgroundRequestForTake(faded).backgroundOpacity, 0.4);
  assert.equal(
    backgroundRequestForTake(faded, undefined, { backgroundOpacity: 0.7 })
      .backgroundOpacity,
    0.7,
  );
  assert.equal(
    'backgroundOpacity' in
      backgroundRequestForTake(faded, undefined, { backgroundOpacity: 1 }),
    false,
    'explicit 1 forces opaque, payload absent=1',
  );
  assert.equal(
    'backgroundOpacity' in backgroundRequestForTake(take('a', { background: plateBg })),
    false,
    'untouched plate payload byte-identical',
  );
  // Outline/clone plate fades the original room too.
  const cloneCut = backgroundRequestForTake(faded, undefined, {
    maskEffect: { mode: 'twin-clone' },
    outlineOnly: true,
  });
  assert.equal(cloneCut.kind, 'blurred');
  assert.equal(cloneCut.render.mode, 'twin-clone');
  assert.equal(cloneCut.backgroundOpacity, 0.4);

  // Request builder enforces authoritatively even when the
  // resolver ignores the forwarded override.
  const req = requestFor(
    [
      { id: 'a', takeId: 'a', sourceStartFrame: 0, durationFrames: 60, backgroundOpacity: 0.25 },
      { id: 'b', takeId: 'a', sourceStartFrame: 60, durationFrames: 60, backgroundOpacity: 1 },
      { id: 'c', takeId: 'a', sourceStartFrame: 120, durationFrames: 60 },
      { id: 'd', takeId: 'a', sourceStartFrame: 180, durationFrames: 60, maskEffect: { mode: 'mirror-clone' }, outlineOnly: true, backgroundOpacity: 0.6 },
    ],
    () => ({ ...plate(), backgroundOpacity: 0.4 }),
  );
  assert.equal(req.clips[0].background.backgroundOpacity, 0.25, 'segment wins');
  assert.equal('backgroundOpacity' in req.clips[1].background, false, 'explicit 1 omits');
  assert.equal(req.clips[2].background.backgroundOpacity, 0.4, 'take plate inherits');
  assert.equal(req.clips[3].background.kind, 'blurred');
  assert.equal(req.clips[3].background.render.mode, 'mirror-clone');
  assert.equal(req.clips[3].background.backgroundOpacity, 0.6);
});

test('cloneTakeId: request payload, mask gate, layout/validate/persistence carry', () => {
  const takes = [take('a'), take('b')];
  // Resolver resolves cloneUri from its takes list.
  const faded = take('a', {
    background: { kind: 'solid', color: '#112233', edge: 0, lightMatch: 0.5 },
  });
  const resolved = backgroundRequestForTake(faded, undefined, {
    takes,
    maskEffect: { mode: 'twin-clone' },
    outlineOnly: true,
    cloneTakeId: 'b',
  });
  assert.equal(resolved.cloneTakeId, 'b');
  assert.equal(resolved.cloneUri, 'file:///takes/b.mov');
  // Missing / self clone source drops both fields.
  for (const cloneTakeId of ['gone', 'a', '']) {
    const out = backgroundRequestForTake(faded, undefined, {
      takes, maskEffect: { mode: 'twin-clone' }, outlineOnly: true, cloneTakeId,
    });
    assert.equal('cloneTakeId' in out, false, cloneTakeId);
    assert.equal('cloneUri' in out, false, cloneTakeId);
  }

  // Builder enforces from segment + takeUri even if the resolver
  // returns stale clone fields; mask gate includes the clone take.
  const cloneEdl = layoutSegments(
    [
      { id: 'a', takeId: 'a', sourceStartFrame: 0, durationFrames: 60, maskEffect: { mode: 'triple-clone' }, outlineOnly: true, cloneTakeId: 'b' },
      { id: 'b', takeId: 'a', sourceStartFrame: 60, durationFrames: 60, maskEffect: { mode: 'twin-clone' }, outlineOnly: true, cloneTakeId: 'gone' },
      { id: 'c', takeId: 'a', sourceStartFrame: 120, durationFrames: 60 },
    ],
    emptyEdl(FPS),
  );
  const req = edlToCompositeRequest(
    cloneEdl,
    (id) => ({ a: 'file:///a.mov', b: 'file:///b.mov' })[id],
    { takeBackground: () => ({ ...plate(), cloneTakeId: 'stale', cloneUri: 'file:///stale.mov' }) },
  );
  assert.equal(req.clips[0].background.cloneTakeId, 'b');
  assert.equal(req.clips[0].background.cloneUri, 'file:///b.mov');
  assert.equal(req.clips[0].background.render.mode, 'triple-clone');
  assert.equal('cloneTakeId' in req.clips[1].background, false, 'missing clone take');
  assert.equal('cloneTakeId' in req.clips[2].background, false, 'resolver stale dropped');
  assert.deepEqual(maskRequiredTakeIds(req.clips), ['a', 'b']);

  // Layout + validate carry both fields; junk stores nothing.
  const laid = layoutSegments(
    [
      { id: 'a', takeId: 'a', sourceStartFrame: 0, durationFrames: 60, backgroundOpacity: 0.5, cloneTakeId: 'b' },
      { id: 'b', takeId: 'a', sourceStartFrame: 60, durationFrames: 60, backgroundOpacity: 'x', cloneTakeId: 9 },
    ],
    emptyEdl(FPS),
  );
  assert.equal(laid.segments[0].backgroundOpacity, 0.5);
  assert.equal(laid.segments[0].cloneTakeId, 'b');
  assert.equal('backgroundOpacity' in laid.segments[1], false);
  assert.equal('cloneTakeId' in laid.segments[1], false);
  const validated = validateEdl(laid, [{ takeId: 'a', durationFrames: 600 }]);
  assert.equal(validated.edl.segments[0].backgroundOpacity, 0.5);
  assert.equal(validated.edl.segments[0].cloneTakeId, 'b');

  // Persistence: valid round-trips, junk drops, absent untouched.
  const project = {
    id: 'p1', name: 'Clone', createdAt: 1, updatedAt: 2, track: null,
    trackRegion: { startSeconds: 0, durationSeconds: null },
    takes: [
      take('a', { background: { kind: 'solid', color: '#112233', edge: 0, lightMatch: 0.5, backgroundOpacity: 0.4 } }),
      take('b'),
    ],
    edl: {
      version: 1, fps: 30, canvas: { width: 1080, height: 1920 }, totalFrames: 180,
      audio: { uri: 'file:///song.mp3', regionStartFrame: 0, volume: 1 },
      segments: [
        { id: 's1', takeId: 'a', timelineStartFrame: 0, sourceStartFrame: 0, durationFrames: 60, maskEffect: { mode: 'twin-clone' }, outlineOnly: true, backgroundOpacity: 0.5, cloneTakeId: 'b' },
        { id: 's2', takeId: 'a', timelineStartFrame: 60, sourceStartFrame: 60, durationFrames: 60, backgroundOpacity: 'junk', cloneTakeId: 42 },
        { id: 's3', takeId: 'a', timelineStartFrame: 120, sourceStartFrame: 120, durationFrames: 60 },
      ],
    },
    lastShuffleSequence: null, shuffleFrequency: 'normal',
  };
  const loaded = sanitizePersistedProjects(
    JSON.parse(JSON.stringify({ version: 1, projects: [project], activeProjectId: 'p1' })),
  );
  const segs = loaded.projects[0].edl.segments;
  assert.equal(segs[0].maskEffect.mode, 'twin-clone');
  assert.equal(segs[0].backgroundOpacity, 0.5);
  assert.equal(segs[0].cloneTakeId, 'b');
  assert.equal('backgroundOpacity' in segs[1], false);
  assert.equal('cloneTakeId' in segs[1], false);
  assert.equal('backgroundOpacity' in segs[2], false);
  assert.equal(loaded.projects[0].takes[0].background.backgroundOpacity, 0.4);
});

test('creative presets: 20 designed kinds assigned in combos, each exactly once', () => {
  const { CREATIVE_TRANSITION_IDS, DESIGNED_TRANSITION_IDS } =
    require(`${BUILD}/transitions.js`);
  const creativePresets = ['sticker-book', 'ink-doodle', 'clone-echo', 'outline-neon'];
  for (const id of creativePresets) {
    assert.ok(getAutoEffectPreset(id), `${id} preset exists`);
    assert.ok(isAutoEffectPresetId(id), id);
  }
  // Coverage: the four combos together assign every creative
  // kind exactly once — no kind left unassigned, none repeated.
  const assigned = creativePresets.flatMap((id) =>
    getAutoEffectPreset(id).transitionPattern.map((step) => step.kind),
  );
  assert.deepEqual([...assigned].sort(), [...CREATIVE_TRANSITION_IDS].sort());
  assert.equal(new Set(assigned).size, 20);
  // And no other preset smuggles a creative kind in (coverage
  // stays exactly-once across the whole preset catalog).
  const everywhere = AUTO_EFFECT_PRESETS.flatMap((preset) =>
    preset.transitionPattern.map((step) => step.kind),
  ).filter((kind) => CREATIVE_TRANSITION_IDS.includes(kind));
  assert.deepEqual([...new Set(everywhere)].sort(), [...CREATIVE_TRANSITION_IDS].sort(), 'creative kinds covered across catalog');
  // Honest status: every assigned creative kind is still
  // 'designed' (PREVIEW, fallback disclosed) until its Swift
  // kernel is audited — flipping one must update this test.
  assert.deepEqual([...DESIGNED_TRANSITION_IDS], [...CREATIVE_TRANSITION_IDS]);
  for (const kind of assigned) {
    assert.equal(getTransition(kind).kernelStatus, 'designed', kind);
    assert.ok(getTransition(kind).fallbackId, `${kind} fallback`);
  }
});

test('creative presets: apply is deterministic, cycles combo, seeds vary', () => {
  for (const id of ['sticker-book', 'ink-doodle', 'clone-echo', 'outline-neon']) {
    const preset = getAutoEffectPreset(id);
    const input = segments(11);
    const snapshot = JSON.stringify(input);
    const a = applyAutoEffectPreset(input, id);
    const b = applyAutoEffectPreset(input, id);
    assert.deepEqual(a, b, `${id}: same input + preset = same result`);
    assert.equal(JSON.stringify(input), snapshot, `${id}: input not mutated`);
    assert.equal('transitionIn' in a.segments[0], false, `${id}: first cut stripped`);
    a.segments.forEach((s, i) => {
      assert.equal(s.timelineStartFrame, i * 60, `${id} cut ${i} timing`);
      assert.equal(s.durationFrames, 60, `${id} cut ${i} duration`);
      if (i > 0) {
        const step = preset.transitionPattern[(i - 1) % preset.transitionPattern.length];
        assert.equal(s.transitionIn.kind, step.kind, `${id} cut ${i} kind`);
        assert.equal(s.transitionIn.durationFrames, step.durationFrames, `${id} cut ${i} width`);
        assert.equal(typeof s.transitionIn.seed, 'number', `${id} cut ${i} seed`);
      }
    });
    const seeds = a.segments.slice(1).map((s) => s.transitionIn.seed);
    assert.equal(new Set(seeds).size, seeds.length, `${id}: seeds vary per boundary`);
    // Re-applying the same preset is idempotent.
    assert.deepEqual(applyAutoEffectPreset(a.segments, id).segments, a.segments, id);
  }
});

test('creative presets: per-cut override survives locked + preserveOverrides', () => {
  // Locked creative kind on one boundary is never overwritten,
  // even by a different preset.
  const input = segments(6);
  input[2].transitionIn = { kind: 'photo-polaroid', durationFrames: 18, locked: true };
  input[3].transitionIn = { kind: 'ink-splash', durationFrames: 12 };
  const overwritten = applyAutoEffectPreset(input, 'clone-echo').segments;
  assert.equal(overwritten[2].transitionIn.kind, 'photo-polaroid', 'locked kept');
  assert.equal(overwritten[2].transitionIn.locked, true);
  assert.notEqual(overwritten[3].transitionIn.kind, 'ink-splash', 'unlocked overwritten');

  const preserved = applyAutoEffectPreset(input, 'clone-echo', {
    preserveOverrides: true,
  }).segments;
  assert.equal(preserved[2].transitionIn.kind, 'photo-polaroid');
  assert.equal(preserved[3].transitionIn.kind, 'ink-splash', 'existing creative cut kept');
  assert.ok(preserved[4].transitionIn, 'untouched boundary filled from combo');

  // The user flow: apply a combo, hand-override one cut with a
  // different creative kind, re-apply with preserveOverrides —
  // only that cut differs from the combo.
  const applied = applyAutoEffectPreset(segments(6), 'sticker-book').segments;
  applied[3].transitionIn = { kind: 'neon-trace', durationFrames: 15, locked: true };
  const reapplied = applyAutoEffectPreset(applied, 'sticker-book', {
    preserveOverrides: true,
  }).segments;
  assert.equal(reapplied[3].transitionIn.kind, 'neon-trace', 'manual override kept');
  assert.equal(reapplied[3].transitionIn.locked, true);
  reapplied.forEach((s, i) => {
    if (i !== 3) assert.deepEqual(s.transitionIn, applied[i].transitionIn, `cut ${i}`);
  });
});

test('mask export fallback ladder: deduped rungs + recipe stamp', () => {
  const { maskRecipeLadder, stampMaskRecipe } = require(`${BUILD}/maskExportFallback.js`);
  assert.deepEqual(maskRecipeLadder({}).map((r) => r.label), ['tier', 'light', 'feather']);
  assert.deepEqual(
    maskRecipeLadder({ fps: 30, quality: 'accurate', maskShortEdge: 1080 }).map((r) => r.label),
    ['tier', 'standard', 'light', 'feather'],
  );
  const clips = [{ background: { maskFps: 15 } }, { background: null }, {}];
  const stamped = stampMaskRecipe(clips, { fps: 8, quality: 'balanced', maskShortEdge: 360 });
  assert.equal(stamped[0].background.maskFps, 8);
  assert.equal(stamped[0].background.maskShortEdge, 360);
  assert.equal(stamped[1].background, null);
  assert.deepEqual(stampMaskRecipe(clips, {}), clips);
});
