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
  appendAutoPlacement,
  applyAutoEffectPreset,
  getAutoEffectPreset,
  isAutoEffectPresetId,
  placementForScope,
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


test('decoupling: maskEffect without outlineOnly renders over the resolved plate', () => {
  // Builder enforcement (unwired resolver returns the take plate
  // with the take effect): poster identity + opacity survive,
  // cut effect replaces the take effect. Outline-only twin
  // still forces the room (pinned above).
  const req = requestFor(
    [
      { id: 'a', takeId: 'a', sourceStartFrame: 0, durationFrames: 60, maskEffect: { mode: 'hearts' }, backgroundOpacity: 0.5 },
      { id: 'b', takeId: 'a', sourceStartFrame: 60, durationFrames: 60, maskEffect: { mode: 'hearts' }, outlineOnly: true, backgroundOpacity: 0.5 },
    ],
    () => plate(),
  );
  const [over, room] = req.clips.map((clip) => clip.background);
  assert.equal(over.kind, 'poster', 'plate not discarded by maskEffect');
  assert.equal(over.catalogId, 'poster-x');
  assert.equal(over.uri, 'file:///poster.jpg');
  assert.equal(over.posterTitle, 'Poster');
  assert.equal(over.render.mode, 'hearts', 'cut effect over plate');
  assert.equal('renderLayers' in over, false);
  assert.equal(over.backgroundOpacity, 0.5, 'opacity applies to the plate');
  assert.equal(room.kind, 'blurred', 'outlineOnly still forces the room');
  assert.equal(room.blurAmount, 0);
  assert.equal(room.render.mode, 'hearts');

  // Resolver (backgrounds.ts): ambient plate + cut effect, and
  // poster plate + cut effect — neither collapses to the room.
  const ambient = backgroundRequestForTake(platedTake(), undefined, {
    maskEffect: { mode: 'doodle' },
    backgroundOpacity: 0.4,
  });
  assert.equal(ambient.kind, 'location', 'ambient plate survives maskEffect');
  assert.equal(ambient.render.mode, 'doodle');
  assert.equal(ambient.backgroundOpacity, 0.4);
  const posterTake = take('a', {
    background: {
      kind: 'poster',
      posterId: 'hq-1',
      uri: 'file:///poster.jpg',
      edge: 0.7,
      lightMatch: 0.4,
      backgroundOpacity: 0.8,
      render: { mode: 'silhouette', color: '#FF2E88' },
    },
  });
  const poster = backgroundRequestForTake(posterTake, undefined, {
    maskEffect: { mode: 'hearts' },
  });
  assert.equal(poster.kind, 'poster');
  assert.equal(poster.uri, 'file:///poster.jpg');
  assert.equal(poster.render.mode, 'hearts', 'cut effect replaces take effect');
  assert.equal(poster.backgroundOpacity, 0.8, 'take plate opacity rides');

  // Legacy orphan: cut effect, no plate, no outlineOnly keeps
  // the room in BOTH resolver and builder (never vanishes,
  // never invents a poster). Forced-mask orphan gets the
  // default poster with the effect over it.
  const orphan = backgroundRequestForTake(take('bare'), undefined, {
    maskEffect: { mode: 'doodle' },
  });
  assert.equal(orphan.kind, 'blurred');
  assert.equal(orphan.blurAmount, 0);
  assert.equal(orphan.render.mode, 'doodle');
  const forced = backgroundRequestForTake(take('bare'), undefined, {
    maskEnabled: true,
    maskEffect: { mode: 'doodle' },
  });
  assert.equal(forced.kind, 'poster', 'forced mask = default poster');
  assert.equal(forced.render.mode, 'doodle');
  const forcedReq = requestFor(
    [{ id: 'a', takeId: 'a', sourceStartFrame: 0, durationFrames: 60, maskEffect: { mode: 'doodle' }, maskEnabled: true }],
    () => undefined,
  );
  assert.equal(forcedReq.clips[0].background.kind, 'poster');
  assert.equal(forcedReq.clips[0].background.render.mode, 'doodle');
});

test('decoupling wiring: plate pick / switch-on latest intent, mask status, queue state', () => {
  // No RN harness: pin the wiring invariants in source (same
  // pattern as tests/core-flow.test.cjs).
  const fs = require('node:fs');
  const panel = fs.readFileSync('src/components/MaskPanel.tsx', 'utf8');
  const editor = fs.readFileSync('src/app/project/editor.tsx', 'utf8');
  const masks = fs.readFileSync('src/lib/personMasks.ts', 'utf8');
  // Plate pick (apply, non-null) + mask switch-on fire the
  // callback; mask-off does not.
  assert.match(panel, /if \(background\) notifyBackgroundPicked\(\);/);
  assert.match(panel, /Switch-on is a plate pick too[\s\S]{0,120}onBackgroundPicked\?\.\(targets\.map/);
  assert.match(editor, /onBackgroundPicked=\{handleBackgroundPicked\}/);
  // Editor commit clears outlineOnly + lifts maskEnabled:false
  // on affected takes only, keeping maskEffect, via commitEdl.
  assert.match(editor, /const handleBackgroundPicked[\s\S]{0,900}delete next\.outlineOnly;[\s\S]{0,200}if \(next\.maskEnabled === false\) delete next\.maskEnabled;/);
  assert.doesNotMatch(
    editor.slice(editor.indexOf('const handleBackgroundPicked'), editor.indexOf('const handleBackgroundPicked') + 1400),
    /delete next\.maskEffect/,
    'maskEffect kept over the picked plate',
  );
  // Mask status/retry visible for outline-only too, and prep
  // auto-starts for it (no plate needed).
  assert.match(panel, /autoStart=\{!!current \|\| outlineOnly \|\| !!outlineEffect\}/);
  assert.match(panel, /\{\(outlineOnly \|\| outlineEffect\) && !\(backgroundOpen && current\) \? \(\s*<MaskProgressStatus/);
  // personMasks: preparing/queued at enqueue; cancelled on
  // queued-drop (no idle/preparing wedge).
  assert.match(masks, /atEnqueue[\s\S]{0,300}status: 'preparing', progress: 0, stage: 'queued'[\s\S]{0,80}inflight\.set|inflight\.set\(inflightKey, queued\);[\s\S]{0,700}stage: 'queued'/);
  assert.match(masks, /function dropQueuedJobs[\s\S]{0,900}status: 'cancelled', progress: 0, stage: 'cancelled'/);
  // Never call the mask AI in UI copy.
  assert.doesNotMatch(panel, /\bAI\b/);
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

test('creative presets: 20 shipped kinds assigned in combos, each exactly once', () => {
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
  // Honest status: the creative kinds flipped designed →
  // shipped 2026-12-29 (Swift kernels + routes audited), so
  // no catalog kind is 'designed' any more — a kind losing
  // its kernel must update this test.
  assert.deepEqual([...DESIGNED_TRANSITION_IDS], []);
  for (const kind of assigned) {
    assert.equal(getTransition(kind).kernelStatus, 'shipped', kind);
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

// ---- Auto placement core: range-scoped apply + stack --------

test('scoped: local phase restart — entry takes pattern[0], interior cycles from step 1', () => {
  const input = segments(8); // 60f each: starts 0,60,...,420
  const preset = getAutoEffectPreset('hype');
  // Range covers segments 3..6 (starts 180..360), end exclusive.
  const result = applyAutoEffectPreset(input, 'hype', {
    range: { startFrame: 180, endFrame: 420 },
  });
  const out = result.segments;
  // Entry boundary gets the preset's MAIN transition even
  // though whole-timeline phase at cut 3 would be pattern[2].
  assert.equal(preset.transitionPattern[0].kind, 'beat-drop-zoom');
  assert.equal(out[3].transitionIn.kind, preset.transitionPattern[0].kind);
  // Interior cycles from step 1 by local position.
  for (let local = 0; local < 4; local += 1) {
    const step = preset.transitionPattern[local % preset.transitionPattern.length];
    assert.equal(out[3 + local].transitionIn.kind, step.kind, `local ${local}`);
    assert.equal(out[3 + local].transitionIn.durationFrames, step.durationFrames);
    const mode = preset.outlinePattern[local % preset.outlinePattern.length];
    assert.equal(out[3 + local].outlineOnly, true, `local ${local} outline`);
    if (mode === null) assert.equal(out[3 + local].maskEffect, null);
    else assert.equal(out[3 + local].maskEffect.mode, mode, `local ${local} mode`);
  }
  assert.equal(result.appliedCount, 4);
  assert.equal(result.skippedLockedCount, 0);
  assert.deepEqual(result.placement, {
    presetId: 'hype',
    startFrame: 180,
    endFrame: 420,
  });
  assert.equal(result.lookId, 'original', 'scoped presets never grade');
  // Deterministic: same scoped tap, byte-identical result.
  assert.deepEqual(
    applyAutoEffectPreset(input, 'hype', { range: { startFrame: 180, endFrame: 420 } }),
    result,
  );
  // Seeds derive from preset + range start + segment start:
  // same entry cut, range starting mid-previous-segment (same
  // in-scope set, same kinds) re-seeds; whole apply differs too.
  const reseeded = applyAutoEffectPreset(input, 'hype', {
    range: { startFrame: 150, endFrame: 420 },
  }).segments;
  assert.equal(reseeded[3].transitionIn.kind, out[3].transitionIn.kind);
  assert.notEqual(reseeded[3].transitionIn.seed, out[3].transitionIn.seed);
  const whole = applyAutoEffectPreset(input, 'hype').segments;
  assert.notEqual(whole[3].transitionIn.seed, out[3].transitionIn.seed);
  const seeds = out.slice(3, 7).map((s) => s.transitionIn.seed);
  assert.equal(new Set(seeds).size, seeds.length, 'seeds vary per cut');
});

test('scoped: outside segments verbatim, membership by segment start frame', () => {
  const input = segments(6);
  input[0].transitionIn = { kind: 'dip', durationFrames: 12 };
  input[1].maskEffect = { ...PERSON_RENDER_DEFAULTS.hearts };
  input[1].outlineOnly = true;
  input[5].backgroundOpacity = 'junk'; // junk outside must NOT be normalised
  const snapshot = JSON.stringify(input);
  // Start mid-segment-2 (start 120, plays to 180): segment 2 is
  // OUTSIDE (membership by start frame); segment 3 is the entry.
  const { segments: out, appliedCount } = applyAutoEffectPreset(input, 'hype', {
    range: { startFrame: 150, endFrame: 300 },
  });
  assert.equal(JSON.stringify(input), snapshot, 'input not mutated');
  for (const i of [0, 1, 2, 5]) {
    assert.strictEqual(out[i], input[i], `segment ${i} same object verbatim`);
  }
  assert.deepEqual(out[5].backgroundOpacity, 'junk', 'outside junk untouched');
  assert.notStrictEqual(out[3], input[3], 'entry is a copy');
  assert.equal(out[3].transitionIn.kind, 'beat-drop-zoom', 'entry = pattern[0]');
  assert.equal(out[4].transitionIn.kind, 'whip-pan', 'interior = step 1');
  assert.equal(appliedCount, 2);
  // Invalid/empty range: nothing applies, never whole fallback.
  for (const range of [
    { startFrame: 300, endFrame: 300 },
    { startFrame: 300, endFrame: 100 },
    { startFrame: NaN, endFrame: 300 },
  ]) {
    const empty = applyAutoEffectPreset(input, 'hype', { range });
    assert.equal(empty.appliedCount, 0);
    assert.equal(empty.skippedLockedCount, 0);
    assert.equal(empty.placement, null);
    empty.segments.forEach((s, i) => assert.strictEqual(s, input[i]));
  }
});

test('scoped: locked transition + maskEnabled:false kept, counted skipped-locked', () => {
  const input = segments(6);
  input[2].transitionIn = { kind: 'dip', durationFrames: 12, locked: true };
  input[3].maskEnabled = false;
  input[3].maskEffect = { ...PERSON_RENDER_DEFAULTS.doodle };
  input[3].outlineOnly = true;
  const result = applyAutoEffectPreset(input, 'hype', {
    range: { startFrame: 120, endFrame: 360 }, // segments 2,3,4,5
  });
  const out = result.segments;
  // Locked transition verbatim; its outline still assigned
  // (local 0), so the segment counts as applied AND skipped.
  assert.deepEqual(out[2].transitionIn, input[2].transitionIn);
  assert.equal(out[2].maskEffect.mode, 'outline-pulse');
  // maskEnabled:false is a locked mask override in scoped mode:
  // mask layer verbatim, suppression NOT lifted; transition
  // still assigned at local step 1 (phase is positional).
  assert.equal(out[3].maskEnabled, false);
  assert.deepEqual(out[3].maskEffect, input[3].maskEffect);
  assert.equal(out[3].outlineOnly, true);
  assert.equal(out[3].transitionIn.kind, 'whip-pan');
  assert.equal(result.skippedLockedCount, 2);
  assert.equal(result.appliedCount, 4);
  // Contrast: WHOLE mode keeps its historical behaviour — the
  // outline pattern lifts maskEnabled:false so the vibe shows.
  const whole = applyAutoEffectPreset(input, 'hype');
  assert.equal('maskEnabled' in whole.segments[3], false, 'whole lifts suppression');
  assert.equal(whole.segments[2].transitionIn.kind, 'dip', 'whole keeps locked');
  assert.equal(whole.skippedLockedCount, 1, 'whole counts locked transitions only');
  assert.equal(whole.appliedCount, 6);
  assert.deepEqual(whole.placement, {
    presetId: 'hype',
    startFrame: 0,
    endFrame: 360,
  });
  // preserveOverrides keeps are not locks: not counted skipped.
  const preservedInput = segments(4);
  preservedInput[1].transitionIn = { kind: 'wipe', durationFrames: 15 };
  const preserved = applyAutoEffectPreset(preservedInput, 'hype', {
    range: { startFrame: 60, endFrame: 240 },
    preserveOverrides: true,
  });
  assert.equal(preserved.segments[1].transitionIn.kind, 'wipe');
  assert.equal(preserved.skippedLockedCount, 0);
});

test('scoped stack: field merge — no-outline preset leaves outline layer, idempotent', () => {
  const input = segments(8);
  // Layer 1: hype (outline pattern) over segments 2..5.
  const layer1 = applyAutoEffectPreset(input, 'hype', {
    range: { startFrame: 120, endFrame: 360 },
  });
  // Layer 2: smooth (NO outline pattern) over segments 3..6.
  const layer2 = applyAutoEffectPreset(layer1.segments, 'smooth', {
    range: { startFrame: 180, endFrame: 420 },
  });
  const out = layer2.segments;
  const smooth = getAutoEffectPreset('smooth');
  // Overlap (3..5): transitions re-phased locally from smooth,
  // outline layer from hype survives verbatim (field merge).
  for (let local = 0; local < 3; local += 1) {
    const seg = out[3 + local];
    assert.equal(
      seg.transitionIn.kind,
      smooth.transitionPattern[local].kind,
      `overlap local ${local} transition`,
    );
    assert.deepEqual(seg.maskEffect, layer1.segments[3 + local].maskEffect);
    assert.equal(seg.outlineOnly, true);
  }
  // Segment 2 keeps layer 1 untouched (outside layer 2, verbatim).
  assert.strictEqual(out[2], layer1.segments[2]);
  assert.equal(out[2].transitionIn.kind, 'beat-drop-zoom');
  // Segment 6: smooth transition, no outline invented.
  assert.equal(out[6].transitionIn.kind, smooth.transitionPattern[3].kind);
  assert.equal('maskEffect' in out[6], false);
  assert.equal('outlineOnly' in out[6], false);
  // Idempotent: re-applying either layer over its own result
  // (same range) returns identical segments.
  assert.deepEqual(
    applyAutoEffectPreset(out, 'smooth', { range: { startFrame: 180, endFrame: 420 } })
      .segments,
    out,
  );
  assert.deepEqual(
    applyAutoEffectPreset(layer1.segments, 'hype', {
      range: { startFrame: 120, endFrame: 360 },
    }).segments,
    layer1.segments,
  );
});

test('placementForScope + appendAutoPlacement: frames from segments, dedupe identical top', () => {
  const input = segments(6); // starts 0..300, 60f each
  assert.deepEqual(placementForScope('hype', input), {
    presetId: 'hype',
    startFrame: 0,
    endFrame: 360,
  });
  // Named segments: min start to max timeline end (speed-aware:
  // 0.5x segment occupies twice the timeline frames).
  const slowed = segments(4);
  slowed[2].speed = 0.5;
  assert.deepEqual(
    placementForScope('hype', slowed, { segmentIds: ['s1', 's2'] }),
    { presetId: 'hype', startFrame: 60, endFrame: 240 },
  );
  // Range scope snaps outward to whole overlapping cuts.
  assert.deepEqual(
    placementForScope('hype', input, { range: { startFrame: 150, endFrame: 300 } }),
    { presetId: 'hype', startFrame: 120, endFrame: 300 },
  );
  // No match / unknown preset / empty cut = null, never whole.
  assert.equal(placementForScope('hype', input, { segmentIds: ['gone'] }), null);
  assert.equal(placementForScope('nope', input), null);
  assert.equal(placementForScope('hype', []), null);
  assert.equal(
    placementForScope('hype', input, { range: { startFrame: 999, endFrame: 1200 } }),
    null,
  );

  const a = { presetId: 'hype', startFrame: 120, endFrame: 360 };
  const b = { presetId: 'smooth', startFrame: 180, endFrame: 420 };
  let stack = appendAutoPlacement([], a);
  assert.deepEqual(stack, [a]);
  // Identical top deduped: same reference back (idempotent tap).
  assert.strictEqual(appendAutoPlacement(stack, { ...a }), stack);
  stack = appendAutoPlacement(stack, b);
  assert.deepEqual(stack, [a, b]);
  // Same placement deeper in the stack is a new layer: appends.
  stack = appendAutoPlacement(stack, a);
  assert.deepEqual(stack, [a, b, a]);
  // Invalid placements leave the stack unchanged.
  assert.strictEqual(
    appendAutoPlacement(stack, { presetId: 'hype', startFrame: 10, endFrame: 10 }),
    stack,
  );
  assert.strictEqual(
    appendAutoPlacement(stack, { presetId: 'nope', startFrame: 0, endFrame: 60 }),
    stack,
  );
});
