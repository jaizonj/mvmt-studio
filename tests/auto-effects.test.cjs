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
  autoBaseForWholeApply,
  autoStampPresetIds,
  captureAutoBaseSnapshot,
  getAutoEffectPreset,
  hasAutoStampedFields,
  hasSameSegmentStructure,
  isAutoEffectPresetId,
  maintainAutoBaseOnManualCommit,
  mergeManualOntoBase,
  placementForScope,
  rebaseAutoBaseSegments,
  restoreAutoBaseSegments,
  stripAutoPresetFields,
  trimAutoPlacementsForRange,
} = require(`${BUILD}/autoEffects.js`);
const { applyFastCuts, applyFastSlowFast } = require(`${BUILD}/editModes.js`);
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
  transitionWindows,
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

test('apply: outline pattern cycles per cut incl. first, null = explicit none over plate', () => {
  const { segments: out } = applyAutoEffectPreset(segments(8), 'poster-pop');
  const pattern = getAutoEffectPreset('poster-pop').outlinePattern;
  out.forEach((s, i) => {
    const mode = pattern[i % pattern.length];
    // maskEffect only: outlineOnly is never stamped, so the
    // effect renders over the resolved plate.
    assert.equal('outlineOnly' in s, false, `cut ${i}`);
    assert.equal(s.maskAutoPresetId, 'poster-pop', `cut ${i} stamp`);
    if (i > 0) assert.equal(s.transitionIn.autoPresetId, 'poster-pop');
    if (mode === null) assert.equal(s.maskEffect, null, `cut ${i}`);
    else assert.deepEqual(s.maskEffect, PERSON_RENDER_DEFAULTS[mode], `cut ${i}`);
  });
  // Hype pattern has explicit-none nulls (maskEffect only).
  const hype = applyAutoEffectPreset(segments(4), 'hype').segments;
  assert.equal(hype[0].maskEffect.mode, 'outline-pulse');
  assert.equal(hype[1].maskEffect, null);
  assert.equal('outlineOnly' in hype[1], false);
  assert.equal(hype[1].maskAutoPresetId, 'hype');
  // A no-pattern WHOLE preset clears only the STAMPED mask
  // layer (explicit null + no outlineOnly, stamped, plate
  // kept): an unstamped MANUAL outline survives Smooth/Raw,
  // while a previous vibe's stamped outline leaves nothing.
  const withMask = segments(3);
  withMask[1].maskEffect = { ...PERSON_RENDER_DEFAULTS.hearts };
  withMask[1].outlineOnly = true;
  const smooth = applyAutoEffectPreset(withMask, 'smooth').segments;
  assert.equal(smooth[1].maskEffect.mode, 'hearts', 'manual mask preserved');
  assert.equal(smooth[1].outlineOnly, true, 'manual outlineOnly preserved');
  assert.equal('maskAutoPresetId' in smooth[1], false, 'manual unstamped');
  // No layer ever existed on cut 0: inherit (absent, unstamped)
  // so the take effect shows — explicit null is only for
  // clearing a stamped layer (hype -> smooth, below).
  assert.equal('maskEffect' in smooth[0], false, 'no layer = inherit');
  assert.equal('maskAutoPresetId' in smooth[0], false, 'inherit unstamped');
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
    assert.equal('outlineOnly' in seg, false, `cut ${i} over resolved plate`);
    assert.equal(seg.maskAutoPresetId, 'inset-flash', `cut ${i} stamp`);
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
  assert.equal(overwritten[2].transitionIn.autoPresetId, 'hype');
  assert.notEqual(overwritten[2].maskEffect?.mode, 'doodle', 'mask overwritten');
  assert.equal('outlineOnly' in overwritten[2], false, 'manual outlineOnly cleared');
  assert.equal(overwritten[2].maskAutoPresetId, 'hype');

  const preserved = applyAutoEffectPreset(input, 'hype', {
    preserveOverrides: true,
  }).segments;
  assert.equal(preserved[1].transitionIn.kind, 'dip');
  assert.equal(preserved[2].transitionIn.kind, 'wipe', 'existing boundary kept');
  assert.equal('autoPresetId' in preserved[2].transitionIn, false, 'manual unstamped');
  assert.equal(preserved[2].maskEffect.mode, 'doodle', 'existing mask kept');
  assert.equal(preserved[2].outlineOnly, true, 'manual outlineOnly kept');
  assert.equal('maskAutoPresetId' in preserved[2], false, 'manual unstamped');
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

test('request: cut effect renders over resolved plate, legacy outlineOnly ignored', () => {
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
  // Cut effect over the resolved plate; legacy outlineOnly no
  // longer discards the plate (backgrounds render over anything).
  assert.equal(a.kind, 'poster');
  assert.equal(a.catalogId, 'poster-x');
  assert.equal(a.uri, 'file:///poster.jpg');
  assert.equal(a.render.mode, 'hearts');
  assert.equal(a.edge, 0.7, 'mask settings carry from resolver plate');
  // outlineOnly + inherit: take effect over the plate.
  assert.equal(b.kind, 'poster');
  assert.equal(b.render.mode, 'silhouette');
  // Explicit none + outlineOnly: plate stays, no render.
  assert.equal(c.kind, 'poster');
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
  // Resolved plate wins over legacy outlineOnly.
  assert.equal(cut.kind, 'location');
  assert.equal(cut.render.mode, 'hearts');
  assert.equal(cut.edge, 0.7);
  assert.equal(cut.lightMatch, 0.4);

  const inherit = backgroundRequestForTake(plated, undefined, { outlineOnly: true });
  assert.equal(inherit.kind, 'location');
  assert.equal(inherit.render.mode, 'silhouette', 'take effect inherited');

  const none = backgroundRequestForTake(plated, undefined, { maskEffect: null });
  assert.equal(none.kind, 'location', 'plate stays');
  assert.equal('render' in none, false, 'take effect suppressed');

  const clean = backgroundRequestForTake(plated, undefined, {
    maskEffect: null,
    outlineOnly: true,
  });
  assert.equal(clean.kind, 'location', 'explicit none + outlineOnly: plate wins');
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
  assert.equal(room.kind, 'poster', 'resolved plate wins over legacy outlineOnly');
  assert.equal(room.catalogId, 'poster-x');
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
  // never invents a poster). Forced-mask orphan with a cut
  // effect also keeps the room — the effect renders over the
  // original footage, no invented poster.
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
  assert.equal(forced.kind, 'blurred', 'forced mask + cut effect = room plate');
  assert.equal(forced.render.mode, 'doodle');
  const forcedReq = requestFor(
    [{ id: 'a', takeId: 'a', sourceStartFrame: 0, durationFrames: 60, maskEffect: { mode: 'doodle' }, maskEnabled: true }],
    () => undefined,
  );
  assert.equal(forcedReq.clips[0].background.kind, 'blurred');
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
    assert.equal('outlineOnly' in seg, false, `cut ${i} over resolved plate`);
    assert.equal(seg.maskAutoPresetId, 'clone-pop', `cut ${i} stamp`);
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
  // Clone effect renders over the resolved plate (legacy
  // outlineOnly ignored) and the plate fade still applies.
  const cloneCut = backgroundRequestForTake(faded, undefined, {
    maskEffect: { mode: 'twin-clone' },
    outlineOnly: true,
  });
  assert.equal(cloneCut.kind, 'solid');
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
  assert.equal(req.clips[3].background.kind, 'poster');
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
    assert.equal('outlineOnly' in out[3 + local], false, `local ${local} no outlineOnly`);
    assert.equal(out[3 + local].maskAutoPresetId, 'hype', `local ${local} stamp`);
    assert.equal(out[3 + local].transitionIn.autoPresetId, 'hype');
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
    assert.equal('outlineOnly' in seg, false, 'scoped stack: no outlineOnly');
    assert.equal(seg.maskAutoPresetId, 'hype', 'scoped no-pattern keeps mask stamp');
    assert.equal(seg.transitionIn.autoPresetId, 'smooth', 'transition re-stamped');
  }
  // Segment 2 keeps layer 1 untouched (outside layer 2, verbatim).
  assert.strictEqual(out[2], layer1.segments[2]);
  assert.equal(out[2].transitionIn.kind, 'beat-drop-zoom');
  // Segment 6: smooth transition, no outline invented.
  assert.equal(out[6].transitionIn.kind, smooth.transitionPattern[3].kind);
  assert.equal('maskEffect' in out[6], false, 'scoped no-pattern invents no mask');
  assert.equal('outlineOnly' in out[6], false);
  assert.equal('maskAutoPresetId' in out[6], false);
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

// ---- Provenance / replace semantics (2026-12-31) -----------

test('replace: hype -> smooth/raw leaves no hype mask, outline or stamps', () => {
  for (const nextId of ['smooth', 'raw']) {
    const hype = applyAutoEffectPreset(segments(8), 'hype').segments;
    assert.ok(hype.some((s) => s.maskEffect?.mode), 'hype outlines present');
    const out = applyAutoEffectPreset(hype, nextId).segments;
    const preset = getAutoEffectPreset(nextId);
    out.forEach((s, i) => {
      assert.equal(s.maskEffect, null, `${nextId} cut ${i} explicit none`);
      assert.equal('outlineOnly' in s, false, `${nextId} cut ${i}`);
      assert.equal(s.maskAutoPresetId, nextId, `${nextId} cut ${i} B stamp only`);
      if (i > 0) {
        const step = preset.transitionPattern[(i - 1) % preset.transitionPattern.length];
        assert.equal(s.transitionIn.kind, step.kind, `${nextId} cut ${i} transition`);
        assert.equal(s.transitionIn.autoPresetId, nextId, `${nextId} cut ${i} stamp`);
      }
    });
    assert.ok(
      !JSON.stringify(out).includes('hype'),
      `${nextId}: no hype provenance anywhere`,
    );
    // Idempotent re-apply of B over B.
    assert.deepEqual(applyAutoEffectPreset(out, nextId).segments, out);
  }
});

test('replace: outline -> outline is exactly B pattern; preserve keeps manual only', () => {
  const hype = applyAutoEffectPreset(segments(8), 'hype').segments;
  const out = applyAutoEffectPreset(hype, 'poster-pop').segments;
  const pattern = getAutoEffectPreset('poster-pop').outlinePattern;
  out.forEach((s, i) => {
    const mode = pattern[i % pattern.length];
    if (mode === null) assert.equal(s.maskEffect, null, `cut ${i}`);
    else assert.deepEqual(s.maskEffect, PERSON_RENDER_DEFAULTS[mode], `cut ${i}`);
    assert.equal('outlineOnly' in s, false, `cut ${i}`);
    assert.equal(s.maskAutoPresetId, 'poster-pop', `cut ${i}`);
    if (i > 0) assert.equal(s.transitionIn.autoPresetId, 'poster-pop');
  });
  // preserveOverrides: auto-stamped A fields still replaced,
  // manual fields (unstamped) + locked transitions kept.
  const mixed = applyAutoEffectPreset(segments(6), 'hype').segments;
  mixed[1].maskEffect = { ...PERSON_RENDER_DEFAULTS.hearts };
  mixed[1].outlineOnly = true;
  delete mixed[1].maskAutoPresetId; // hand-picked = manual
  mixed[2].transitionIn = { kind: 'dip', durationFrames: 12, locked: true };
  mixed[3].transitionIn = { kind: 'wipe', durationFrames: 15 }; // manual
  const preserved = applyAutoEffectPreset(mixed, 'smooth', {
    preserveOverrides: true,
  }).segments;
  assert.equal(preserved[0].maskEffect, null, 'auto mask replaced despite preserve');
  assert.equal(preserved[0].maskAutoPresetId, 'smooth');
  assert.equal(preserved[1].maskEffect.mode, 'hearts', 'manual mask kept');
  assert.equal(preserved[1].outlineOnly, true);
  assert.equal('maskAutoPresetId' in preserved[1], false);
  assert.equal(preserved[2].transitionIn.kind, 'dip', 'locked kept');
  assert.equal(preserved[3].transitionIn.kind, 'wipe', 'manual transition kept');
  assert.equal(preserved[4].transitionIn.autoPresetId, 'smooth', 'auto transition replaced');
});

test('stripAutoPresetFields: auto cleared to explicit null, manual/locked/extras preserved', () => {
  const input = applyAutoEffectPreset(segments(5), 'hype').segments;
  input[1].videoEffects = [{ id: 'fx1', kind: 'shake' }];
  input[1].backgroundOpacity = 0.5;
  input[1].cloneTakeId = 'b';
  input[1].personTransform = { scale: 1.4, offsetX: 0.1, offsetY: -0.05 };
  input[2].maskEffect = { ...PERSON_RENDER_DEFAULTS.hearts };
  input[2].outlineOnly = true;
  delete input[2].maskAutoPresetId; // manual mask
  input[3].transitionIn = {
    kind: 'dip', durationFrames: 12, locked: true, autoPresetId: 'hype',
  }; // locked auto transition: kept verbatim
  input[4].transitionIn = { kind: 'wipe', durationFrames: 15 }; // manual
  const snapshot = JSON.stringify(input);
  const out = stripAutoPresetFields(input);
  assert.equal(JSON.stringify(input), snapshot, 'input not mutated');
  // Auto mask -> explicit null (no take-effect re-inherit), stamp gone.
  assert.equal(out[0].maskEffect, null);
  assert.equal('outlineOnly' in out[0], false);
  assert.equal('maskAutoPresetId' in out[0], false);
  assert.equal('transitionIn' in out[1], false, 'auto transition deleted');
  // Per-cut extras preserved on the stripped segment.
  assert.deepEqual(out[1].videoEffects, input[1].videoEffects);
  assert.equal(out[1].backgroundOpacity, 0.5);
  assert.equal(out[1].cloneTakeId, 'b');
  assert.deepEqual(out[1].personTransform, input[1].personTransform);
  // Manual mask + locked/manual transitions preserved.
  assert.equal(out[2].maskEffect.mode, 'hearts');
  assert.equal(out[2].outlineOnly, true);
  // Locked = manual adoption: boundary kept, Auto stamp gone
  // so it cannot survive Clear as Auto's.
  assert.deepEqual(
    out[3].transitionIn,
    { kind: 'dip', durationFrames: 12, locked: true },
    'locked kept, stamp deleted',
  );
  assert.equal(out[3].maskEffect, null, 'its auto mask still stripped');
  assert.deepEqual(out[4].transitionIn, input[4].transitionIn, 'manual kept');
  // Range-scoped strip: outside verbatim (same objects).
  const scoped = stripAutoPresetFields(input, { startFrame: 60, endFrame: 180 });
  assert.strictEqual(scoped[0], input[0]);
  assert.strictEqual(scoped[3], input[3]);
  assert.equal(scoped[1].maskEffect, null);
  assert.equal('transitionIn' in scoped[1], false);
  assert.equal(scoped[2].maskEffect.mode, 'hearts', 'manual inside range kept');
  // Invalid range strips nothing.
  const invalid = stripAutoPresetFields(input, { startFrame: 10, endFrame: 10 });
  invalid.forEach((s, i) => assert.strictEqual(s, input[i]));
});

test('mergeManualOntoBase/rebase: current structure + manual fields win, stamped fall back to base', () => {
  // Base = pre-Auto cut with a manual transition + manual mask.
  const base = segments(4);
  base[1].transitionIn = { kind: 'wipe', durationFrames: 15 };
  base[1].maskEffect = { ...PERSON_RENDER_DEFAULTS.hearts };
  base[2].maskEnabled = false;
  // Current = Hype applied, then manual edits: trim + speed +
  // take swap on cut 1, locked transition, extras, manual mask
  // on cut 3, cut 4 deleted, order kept.
  const current = applyAutoEffectPreset(segments(4), 'hype').segments;
  current[1].durationFrames = 45;
  current[1].speed = 0.5;
  current[1].takeId = 'b';
  current[1].transitionIn = {
    kind: 'dip', durationFrames: 12, locked: true, autoPresetId: 'hype',
  };
  current[1].videoEffects = [{ id: 'fx1', kind: 'shake' }];
  current[1].backgroundOpacity = 0.5;
  current[1].cloneTakeId = 'b';
  current[1].personTransform = { scale: 1.4, offsetX: 0.1, offsetY: -0.05 };
  current[3].maskEffect = { ...PERSON_RENDER_DEFAULTS.doodle };
  delete current[3].maskAutoPresetId; // hand-picked = manual
  current[3].transitionIn = { kind: 'slide', durationFrames: 9 }; // manual unlocked
  const trimmed = current.slice(0, 3).concat(current[3]);
  trimmed.splice(2, 1); // delete cut index 2 (maskEnabled:false in base)
  const out = mergeManualOntoBase(base, trimmed);
  assert.equal(out.length, 3, 'deletion preserved, no base resurrection');
  assert.equal(out[1].durationFrames, 45, 'trim preserved');
  assert.equal(out[1].speed, 0.5, 'speed preserved');
  assert.equal(out[1].takeId, 'b', 'take swap preserved');
  assert.deepEqual(
    out[1].transitionIn,
    { kind: 'dip', durationFrames: 12, locked: true },
    'locked manual transition wins, stamp deleted',
  );
  assert.equal(out[1].videoEffects[0].kind, 'shake');
  assert.equal(out[1].backgroundOpacity, 0.5);
  assert.equal(out[1].cloneTakeId, 'b');
  assert.deepEqual(out[1].personTransform, current[1].personTransform);
  // Stamped mask on cut 1 falls back to the base manual mask.
  assert.equal(out[1].maskEffect.mode, 'hearts', 'base mask restored');
  assert.equal('maskAutoPresetId' in out[1], false);
  // Manual mask + unlocked transition on the last cut win.
  assert.equal(out[2].maskEffect.mode, 'doodle', 'manual mask wins');
  assert.equal(out[2].transitionIn.kind, 'slide', 'manual transition wins');
  // Stamped fields with no base match strip to absence/inherit.
  const noBase = rebaseAutoBaseSegments([], current);
  assert.equal('maskEffect' in noBase[0], false, 'stamped mask -> inherit');
  assert.equal('transitionIn' in noBase[2], false, 'stamped transition -> hard cut');
  assert.equal(hasAutoStampedFields(noBase), false, 'no stamps in base');
  // maskEnabled: explicit current boolean wins (pair split);
  // absent + stamped mask falls back to base suppression.
  const pair = applyAutoEffectPreset(segments(3), 'hype').segments;
  pair[1].maskEnabled = false;
  pair[2].maskEnabled = true;
  const pairBase = rebaseAutoBaseSegments(base, pair);
  assert.equal(pairBase[1].maskEnabled, false, 'pair part state preserved');
  assert.equal(pairBase[2].maskEnabled, true, 'pair part state preserved');
  const lifted = applyAutoEffectPreset(
    segments(3).map((seg, i) => (i === 2 ? { ...seg, maskEnabled: false } : seg)),
    'hype',
  ).segments;
  assert.equal('maskEnabled' in lifted[2], false, 'whole apply lifts suppression');
  assert.equal(
    rebaseAutoBaseSegments(base, lifted)[2].maskEnabled,
    false,
    'base remembers suppression',
  );
});

test('audit: all presets on 15f plated cuts keep poster plate, half-body reserve', () => {
  assert.equal(AUTO_EFFECT_PRESETS.length, 46, 'all-46 audit');
  const posterTake = (id) =>
    take(id, {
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
  const takes = { a: posterTake('a'), b: posterTake('b') };
  const resolver = (takeId, maskEnabled, cutMask) =>
    backgroundRequestForTake(takes[takeId] ?? takes.a, maskEnabled, {
      ...cutMask,
      takes: Object.values(takes),
    });
  const shortCuts = () =>
    Array.from({ length: 8 }, (_, i) =>
      seg(`s${i}`, {
        takeId: i % 2 ? 'b' : 'a',
        timelineStartFrame: i * 15,
        sourceStartFrame: i * 15,
        durationFrames: 15,
      }),
    );
  for (const preset of AUTO_EFFECT_PRESETS) {
    const { segments: applied } = applyAutoEffectPreset(shortCuts(), preset.id);
    applied.forEach((s, i) => {
      assert.equal('outlineOnly' in s, false, `${preset.id} cut ${i} outlineOnly`);
      if (i > 0) assert.equal(s.transitionIn.autoPresetId, preset.id);
      if (preset.outlinePattern) {
        assert.equal(s.maskAutoPresetId, preset.id, `${preset.id} cut ${i} mask stamp`);
        const mode = preset.outlinePattern[i % preset.outlinePattern.length];
        if (mode === null) assert.equal(s.maskEffect, null, `${preset.id} cut ${i}`);
        else assert.equal(s.maskEffect.mode, mode, `${preset.id} cut ${i}`);
      } else {
        // No pattern over a raw cut: no layer existed, so the
        // cut stays inheriting (absent, unstamped) — the take
        // effect is not suppressed by a Smooth/Raw tap.
        assert.equal('maskEffect' in s, false, `${preset.id} cut ${i} inherit`);
        assert.equal('maskAutoPresetId' in s, false, `${preset.id} cut ${i} unstamped`);
      }
    });
    // Request clips: poster plate survives every preset (mask
    // effect renders over it; explicit none strips only render).
    const req = requestFor(applied, resolver);
    assert.equal(req.clips.length, 8, preset.id);
    req.clips.forEach((clip, i) => {
      assert.ok(clip.background, `${preset.id} clip ${i} background`);
      assert.equal(clip.background.kind, 'poster', `${preset.id} clip ${i} plate kind`);
      assert.equal(clip.background.uri, 'file:///poster.jpg', `${preset.id} clip ${i}`);
      const mode = preset.outlinePattern?.[i % preset.outlinePattern.length];
      // Render payload mode names may map (neon-outline -> neon);
      // exact pattern mode is asserted on the segment above.
      // A pattern null step is explicit none (no render); a
      // no-pattern preset leaves the cut inheriting, so the
      // take's own render shows over the plate.
      if (mode || !preset.outlinePattern) {
        assert.equal(typeof clip.background.render.mode, 'string', `${preset.id} clip ${i}`);
      } else {
        assert.equal('render' in clip.background, false, `${preset.id} clip ${i} none`);
      }
    });
    // Body-reserve half check: no transition half eats more
    // than half a 15f cut, and every boundary still windows.
    const edl = layoutSegments(applied, emptyEdl(FPS));
    const windows = transitionWindows(edl);
    assert.equal(windows.length, 7, `${preset.id} windows`);
    for (const w of windows) {
      assert.ok(w.halfFrames >= 1, `${preset.id} half >= 1`);
      // Body reserve: a 15f cut keeps at least 5f of body on
      // each side, so the half is at most 5 — not floor(15/2).
      assert.ok(
        w.halfFrames <= 5,
        `${preset.id} half ${w.halfFrames} <= 5 (body reserve)`,
      );
    }
    // Real rhythm re-cut + re-apply (the editor's whole-tap
    // path): fast-cuts / fast-slow-fast rebuild the timeline,
    // then the preset re-applies onto the new cuts. Plate and
    // stamps must hold on every rebuilt cut.
    if (
      preset.rhythmModeId === 'fast-cuts' ||
      preset.rhythmModeId === 'fast-slow-fast'
    ) {
      const appliedEdl = layoutSegments(applied, emptyEdl(FPS));
      const recutEdl =
        preset.rhythmModeId === 'fast-cuts'
          ? applyFastCuts(appliedEdl, ['a', 'b'])
          : applyFastSlowFast(appliedEdl, ['a', 'b'], appliedEdl.totalFrames);
      assert.ok(recutEdl && recutEdl.segments.length > 0, `${preset.id} recut`);
      const reapplied = applyAutoEffectPreset(recutEdl.segments, preset.id).segments;
      reapplied.forEach((seg, i) => {
        if (preset.outlinePattern) {
          assert.equal(seg.maskAutoPresetId, preset.id, `${preset.id} recut cut ${i} stamp`);
        }
        if (i > 0) assert.equal(seg.transitionIn.autoPresetId, preset.id);
      });
      const recut = requestFor(reapplied, resolver);
      assert.equal(recut.clips.length, reapplied.length, `${preset.id} recut clips`);
      recut.clips.forEach((clip, i) => {
        assert.equal(
          clip.background?.kind,
          'poster',
          `${preset.id} recut clip ${i} plate kind`,
        );
      });
    }
  }
});

// ---- Fix-wave regressions (2026-12-31) ---------------------

test('regression: apply A then B leaves no A-only field; apply then None returns raw', () => {
  const raw = segments(8);
  raw[2].maskEffect = { ...PERSON_RENDER_DEFAULTS.hearts }; // manual
  raw[3].transitionIn = { kind: 'wipe', durationFrames: 15 }; // manual
  // Capture base the way the editor does (clean rebase), apply
  // A, swap to B from the rebased start, then None.
  const base = rebaseAutoBaseSegments([], raw);
  const a = applyAutoEffectPreset(base, 'hype').segments;
  const bStart = mergeManualOntoBase(base, a);
  const b = applyAutoEffectPreset(bStart, 'poster-pop').segments;
  assert.ok(!JSON.stringify(b).includes('hype'), 'no A provenance after swap');
  const pattern = getAutoEffectPreset('poster-pop').outlinePattern;
  b.forEach((seg, i) => {
    const mode = pattern[i % pattern.length];
    if (mode === null) assert.equal(seg.maskEffect, null, `cut ${i}`);
    else assert.equal(seg.maskEffect.mode, mode, `cut ${i} exactly B`);
  });
  const none = mergeManualOntoBase(base, b);
  assert.equal(hasAutoStampedFields(none), false, 'None: no stamps');
  assert.equal(none[2].maskEffect.mode, 'hearts', 'None: manual mask back');
  assert.equal(none[3].transitionIn.kind, 'wipe', 'None: manual transition back');
  assert.equal('maskEffect' in none[0], false, 'None: inherit, no outline');
  assert.equal('transitionIn' in none[1], false, 'None: hard cut back');
});

test('regression: manual mask preserved by Smooth/Raw, stamped outline cleared', () => {
  for (const id of ['smooth', 'raw']) {
    const input = segments(4);
    input[1].maskEffect = { ...PERSON_RENDER_DEFAULTS.hearts };
    const out = applyAutoEffectPreset(input, id).segments;
    assert.equal(out[1].maskEffect.mode, 'hearts', `${id} keeps manual mask`);
    assert.equal('maskAutoPresetId' in out[1], false, `${id} manual unstamped`);
    const hype = applyAutoEffectPreset(segments(4), 'hype').segments;
    const cleared = applyAutoEffectPreset(hype, id).segments;
    assert.ok(
      cleared.every((seg) => seg.maskEffect === null),
      `${id} clears stamped outline`,
    );
  }
});

test('regression: base capture strips scoped/legacy fields (no poisoning)', () => {
  // Scoped Hype on cuts 2-3, manual mask elsewhere: capturing
  // the base for a first whole tap must not bake Hype in.
  const scoped = applyAutoEffectPreset(segments(6), 'hype', {
    range: { startFrame: 120, endFrame: 240 },
  }).segments;
  scoped[0].maskEffect = { ...PERSON_RENDER_DEFAULTS.hearts };
  const base = rebaseAutoBaseSegments([], scoped, {
    legacyPlacements: [{ presetId: 'hype', startFrame: 120, endFrame: 240 }],
  });
  assert.equal(hasAutoStampedFields(base), false, 'base has no stamps');
  assert.equal('maskEffect' in base[2], false, 'scoped outline not in base');
  assert.equal('transitionIn' in base[2], false, 'scoped transition not in base');
  assert.equal(base[0].maskEffect.mode, 'hearts', 'manual mask in base');
  // Legacy placement without stamps: unstamped fields inside
  // the placed range are Auto-owned and strip on capture and
  // on Clear; manual fields outside survive.
  const legacy = segments(6);
  legacy[2].maskEffect = { ...PERSON_RENDER_DEFAULTS['neon-outline'] };
  legacy[2].transitionIn = { kind: 'glitch', durationFrames: 8 };
  legacy[3].maskEffect = null;
  legacy[0].maskEffect = { ...PERSON_RENDER_DEFAULTS.hearts };
  legacy[5].transitionIn = { kind: 'wipe', durationFrames: 15 };
  const placements = [{ presetId: 'hype', startFrame: 120, endFrame: 240 }];
  const legacyBase = rebaseAutoBaseSegments([], legacy, {
    legacyPlacements: placements,
  });
  assert.equal('maskEffect' in legacyBase[2], false, 'legacy outline stripped');
  assert.equal('transitionIn' in legacyBase[2], false, 'legacy transition stripped');
  assert.equal('maskEffect' in legacyBase[3], false, 'legacy explicit none stripped');
  assert.equal(legacyBase[0].maskEffect.mode, 'hearts', 'manual outside kept');
  assert.equal(legacyBase[5].transitionIn.kind, 'wipe', 'manual outside kept');
  const cleared = stripAutoPresetFields(legacy, undefined, {
    legacyPlacements: placements,
  });
  assert.equal(cleared[2].maskEffect, null, 'legacy Clear strips outline');
  assert.equal('transitionIn' in cleared[2], false, 'legacy Clear strips transition');
  assert.equal(cleared[0].maskEffect.mode, 'hearts', 'legacy Clear keeps manual');
  // A modern placement (stamps present) does not legacy-strip
  // manual fields inside its range.
  const modern = stripAutoPresetFields(scoped, undefined, {
    legacyPlacements: placements,
  });
  assert.equal(modern[2].maskEffect, null, 'stamped scoped mask strips to none');
});

test('regression: scoped replace trims overlapped placements, strip in target', () => {
  const placements = [
    { presetId: 'hype', startFrame: 0, endFrame: 360 },
    { presetId: 'dreamy', startFrame: 360, endFrame: 480 },
  ];
  const trimmed = trimAutoPlacementsForRange(placements, {
    startFrame: 120,
    endFrame: 240,
  });
  assert.deepEqual(trimmed, [
    { presetId: 'hype', startFrame: 0, endFrame: 120 },
    { presetId: 'hype', startFrame: 240, endFrame: 360 },
    { presetId: 'dreamy', startFrame: 360, endFrame: 480 },
  ]);
  assert.deepEqual(
    trimAutoPlacementsForRange(placements, { startFrame: 0, endFrame: 480 }),
    [],
    'full overlap drops all',
  );
  // Strip stamped fields in the target range only.
  const hype = applyAutoEffectPreset(segments(6), 'hype').segments;
  const stripped = stripAutoPresetFields(hype, { startFrame: 120, endFrame: 240 });
  assert.equal(stripped[2].maskEffect, null, 'in-range outline stripped');
  assert.equal('transitionIn' in stripped[2], false, 'in-range transition stripped');
  assert.ok(stripped[0].maskEffect?.mode, 'outside outline untouched');
  assert.ok(stripped[4].transitionIn, 'outside transition untouched');
  // Stamp detection for Clear/highlight without placements.
  assert.equal(hasAutoStampedFields(hype), true);
  assert.ok(autoStampPresetIds(hype).includes('hype'));
  assert.equal(hasAutoStampedFields(segments(3)), false);
});

test('regression: stamp survives commit-path partialOf + split carries stamp/videoEffects', () => {
  // No RN harness: pin the editor wiring in source (same
  // pattern as the decoupling wiring test above).
  const fs = require('node:fs');
  const editor = fs.readFileSync('src/app/project/editor.tsx', 'utf8');
  const partialOf = editor.slice(
    editor.indexOf('function partialOf'),
    editor.indexOf('function transitionSummary'),
  );
  assert.match(partialOf, /maskAutoPresetId/, 'partialOf carries mask stamp');
  const split = editor.slice(
    editor.indexOf('const splitSelectedCut'),
    editor.indexOf('const handleMaskPair'),
  );
  assert.match(split, /videoEffects/, 'split carries videoEffects');
  assert.match(
    split,
    /masked\.maskAutoPresetId = selected\.maskAutoPresetId/,
    'split re-stamps both parts',
  );
  // Manual adoption deletes stamps.
  assert.match(editor, /function withOutline[\s\S]{0,900}delete next\.maskAutoPresetId;/);
  assert.match(editor, /function withMaskEnabled[\s\S]{0,600}delete next\.maskAutoPresetId;/);
  // Base maintenance in commitEdl + Auto commits flagged;
  // scoped captures pre-apply, whole/Clear restore the base.
  assert.match(editor, /maintainAutoBaseOnManualCommit\(/);
  assert.match(editor, /captureAutoBaseSnapshot\(edl\.segments/);
  assert.match(editor, /restoreAutoBaseSegments\(/);
  assert.match(editor, /autoBaseForWholeApply\(/);
  assert.match(editor, /fromAutoPreset: true/);
  assert.match(editor, /keepAutoBase: true/);
  // Clear triggers on stamps alone; scoped replace trims.
  assert.match(editor, /hasAutoStampedFields\(edl\.segments\)/);
  assert.match(editor, /trimAutoPlacementsForRange\(placements, range\)/);
  // Kick: gated warm-up, awaited load, combined notes.
  assert.match(editor, /cutOn === 'beat'\) return;/);
  // Shuffle tap forces drum analysis only when it has not
  // already failed (forcing re-decodes an undecodable file
  // on every tap).
  assert.match(
    editor,
    /loadDrumOnsets\(trackUri, \{ force: drumStatus !== 'failed' \}\)/,
  );
  assert.doesNotMatch(editor, /loadDrumOnsets\(trackUri, \{ force: true \}\)/);
  assert.match(editor, /drumOnsetsStatus\(trackUri\)/);
  assert.match(editor, /const dropped = commitEdl\(built\);/);
});

// ---- Fix wave 2 regressions (2026-12-31) -------------------
// Editor sequences simulated with the same helpers the editor
// wires: whole apply = restore base -> apply -> rhythm re-cut
// -> re-apply, base committed pre-rhythm; None = restore base;
// manual commit = maintainAutoBaseOnManualCommit.

const wholeApply = (base, current, presetId, placements = [], paceLook = {}) => {
  const start = restoreAutoBaseSegments(base?.segments ?? [], current, {
    legacyPlacements: placements,
  });
  const autoBase = autoBaseForWholeApply(
    base,
    start,
    { shuffleFrequency: 'normal', lookId: 'warm', lookIntensity: 0.7, ...paceLook },
    { refreshPaceLook: placements.length === 0 },
  );
  const applied = applyAutoEffectPreset(start, presetId).segments;
  const preset = getAutoEffectPreset(presetId);
  let nextSegments = applied;
  if (preset.rhythmModeId === 'fast-cuts' || preset.rhythmModeId === 'fast-slow-fast') {
    const edl = layoutSegments(applied, emptyEdl(FPS));
    const recut =
      preset.rhythmModeId === 'fast-cuts'
        ? applyFastCuts(edl, ['a', 'b'])
        : applyFastSlowFast(edl, ['a', 'b'], edl.totalFrames);
    nextSegments = applyAutoEffectPreset(recut.segments, presetId).segments;
  }
  return {
    segments: nextSegments,
    autoBase,
    placements: [placementForScope(presetId, nextSegments)],
  };
};

test('wave2 rhythm: A->None restores pre-rhythm, A->A no compound, A->B from base', () => {
  const raw = segments(6);
  raw[2].maskEffect = { ...PERSON_RENDER_DEFAULTS.hearts }; // manual
  const a = wholeApply(undefined, raw, 'hype'); // fast-cuts rhythm
  assert.equal(a.segments.length, 24, 'rhythm re-cut 6 -> 24');
  assert.equal(a.autoBase.segments.length, 6, 'base stays pre-rhythm');
  assert.deepEqual(
    a.autoBase.segments.map((s) => s.id),
    raw.map((s) => s.id),
  );
  // A -> None: pre-rhythm segment count/ids back, manual mask
  // back, no stamps or Auto transitions left.
  const none = restoreAutoBaseSegments(a.autoBase.segments, a.segments, {
    legacyPlacements: a.placements,
  });
  assert.deepEqual(none.map((s) => s.id), raw.map((s) => s.id), 'None ids');
  assert.equal(none[2].maskEffect.mode, 'hearts', 'None manual mask');
  assert.equal(hasAutoStampedFields(none), false, 'None no stamps');
  assert.ok(none.every((s) => !s.transitionIn), 'None hard cuts back');
  // A -> A: re-cuts from the restored base, same count (the
  // old merge compounded 24 -> 96).
  const again = wholeApply(a.autoBase, a.segments, 'hype', a.placements);
  assert.equal(again.segments.length, 24, 'A->A idempotent count');
  assert.deepEqual(
    again.segments.map((s) => s.id),
    a.segments.map((s) => s.id),
    'A->A same pieces',
  );
  // A -> B (fast-slow-fast): rhythm runs from the 6-cut base,
  // not from A's 24 pieces.
  const b = wholeApply(a.autoBase, a.segments, 'neon-nights', a.placements);
  const bFromRaw = wholeApply(undefined, raw, 'neon-nights');
  assert.equal(b.segments.length, bFromRaw.segments.length, 'A->B from base');
  assert.ok(b.segments.length < 24, 'B not compounded off A pieces');
  assert.ok(!JSON.stringify(b.segments).includes('hype'), 'no A provenance');
  // B -> None still returns the original cut.
  const bNone = restoreAutoBaseSegments(b.autoBase.segments, b.segments, {
    legacyPlacements: b.placements,
  });
  assert.deepEqual(bNone.map((s) => s.id), raw.map((s) => s.id));
});

test('wave2 rhythm: manual trim adopts, mask tweak keeps restore, new-boundary transition adopts', () => {
  const raw = segments(6);
  const a = wholeApply(undefined, raw, 'hype');
  // Manual trim after rhythm: lengthen one piece, followers
  // shift (layout). Structure adopts into the base; None
  // keeps the adopted re-cut minus Auto fields.
  const trimmed = a.segments.map((s, i) => ({
    ...s,
    ...(i === 2 ? { durationFrames: 30 } : {}),
    ...(i > 2 ? { timelineStartFrame: s.timelineStartFrame + 15 } : {}),
  }));
  const afterTrim = maintainAutoBaseOnManualCommit(a.autoBase, a.segments, trimmed, {
    legacyPlacements: a.placements,
  });
  assert.equal(afterTrim.autoBase.segments.length, 24, 'trim adopts structure');
  const trimNone = restoreAutoBaseSegments(
    afterTrim.autoBase.segments,
    afterTrim.segments,
    { legacyPlacements: a.placements },
  );
  assert.equal(trimNone.length, 24, 'None keeps adopted structure');
  assert.equal(trimNone[2].durationFrames, 30, 'None keeps the trim');
  assert.equal(hasAutoStampedFields(trimNone), false, 'None strips Auto');
  // Non-structural mask tweak on a rhythm piece: overlays onto
  // the parent base cut; None restores pre-rhythm + the tweak.
  const tweaked = a.segments.map((s, i) =>
    i === 5
      ? { ...s, maskEffect: { ...PERSON_RENDER_DEFAULTS.hearts }, maskAutoPresetId: undefined }
      : s,
  );
  delete tweaked[5].maskAutoPresetId;
  const afterTweak = maintainAutoBaseOnManualCommit(a.autoBase, a.segments, tweaked, {
    legacyPlacements: a.placements,
  });
  assert.equal(afterTweak.autoBase.segments.length, 6, 'mask tweak does not adopt');
  assert.equal(
    hasSameSegmentStructure(afterTweak.autoBase.segments, raw),
    true,
    'base structure still pre-rhythm',
  );
  const tweakNone = restoreAutoBaseSegments(
    afterTweak.autoBase.segments,
    afterTweak.segments,
    { legacyPlacements: a.placements },
  );
  assert.deepEqual(tweakNone.map((s) => s.id), raw.map((s) => s.id));
  assert.equal(tweakNone[1].maskEffect.mode, 'hearts', 'tweak lands on parent cut');
  // Transition edit on a rhythm-only boundary adopts (keeping
  // the boundary means keeping the structure).
  const retimed = a.segments.map((s, i) =>
    i === 5 ? { ...s, transitionIn: { kind: 'wipe', durationFrames: 15 } } : s,
  );
  const afterTransition = maintainAutoBaseOnManualCommit(
    a.autoBase,
    a.segments,
    retimed,
    { legacyPlacements: a.placements },
  );
  assert.equal(afterTransition.autoBase.segments.length, 24, 'new boundary adopts');
  const transitionNone = restoreAutoBaseSegments(
    afterTransition.autoBase.segments,
    afterTransition.segments,
    { legacyPlacements: a.placements },
  );
  assert.equal(transitionNone[5].transitionIn.kind, 'wipe', 'manual boundary kept');
  assert.equal(hasAutoStampedFields(transitionNone), false);
});

test('wave2 legacy: manual edit then Clear/Smooth still strips legacy fields', () => {
  const legacy = segments(6);
  legacy[0].maskEffect = { ...PERSON_RENDER_DEFAULTS.hearts }; // manual, outside
  legacy[2].maskEffect = { ...PERSON_RENDER_DEFAULTS['neon-outline'] }; // legacy Auto
  legacy[2].transitionIn = { kind: 'glitch', durationFrames: 8 }; // legacy Auto
  legacy[3].maskEffect = { ...PERSON_RENDER_DEFAULTS['neon-outline'] };
  const placements = [{ presetId: 'hype', startFrame: 120, endFrame: 240 }];
  // One manual trim (last cut) captures the base stripped, but
  // the current cut keeps showing the legacy fields.
  const trimmed = legacy.map((s, i) =>
    i === 5 ? { ...s, durationFrames: 45 } : s,
  );
  const maintained = maintainAutoBaseOnManualCommit(undefined, legacy, trimmed, {
    legacyPlacements: placements,
    captureIfMissing: true,
  });
  assert.ok(maintained.autoBase, 'base captured on first manual edit');
  assert.equal('maskEffect' in maintained.autoBase.segments[2], false, 'base stripped');
  assert.equal(
    maintained.segments[2].maskEffect.mode,
    'neon-outline',
    'current still shows legacy until swap/None',
  );
  // Clear: legacy neon+glitch gone (the reproduced bug kept
  // them), manual hearts + trim kept.
  const cleared = restoreAutoBaseSegments(
    maintained.autoBase.segments,
    maintained.segments,
    { legacyPlacements: placements },
  );
  assert.equal('maskEffect' in cleared[2], false, 'Clear strips legacy neon');
  assert.equal('maskEffect' in cleared[3], false, 'Clear strips legacy neon 2');
  assert.equal('transitionIn' in cleared[2], false, 'Clear strips legacy glitch');
  assert.equal(cleared[0].maskEffect.mode, 'hearts', 'manual kept');
  assert.equal(cleared[5].durationFrames, 45, 'trim kept');
  // Whole Smooth from the same state: no legacy residue.
  const smooth = wholeApply(
    maintained.autoBase,
    maintained.segments,
    'smooth',
    placements,
  );
  assert.ok(
    smooth.segments.every((s) => s.maskEffect?.mode !== 'neon-outline'),
    'Smooth strips legacy neon',
  );
  assert.ok(
    smooth.segments.every((s) => s.transitionIn?.kind !== 'glitch'),
    'Smooth strips legacy glitch',
  );
  assert.equal(smooth.segments[0].maskEffect.mode, 'hearts', 'manual kept through Smooth');
  // Adopting a legacy field by editing it protects the edit:
  // Clear keeps the edited hearts, still strips the glitch.
  const adopted = legacy.map((s, i) =>
    i === 2 ? { ...s, maskEffect: { ...PERSON_RENDER_DEFAULTS.hearts } } : s,
  );
  const adoptedMaintained = maintainAutoBaseOnManualCommit(undefined, legacy, adopted, {
    legacyPlacements: placements,
    captureIfMissing: true,
  });
  const adoptedClear = restoreAutoBaseSegments(
    adoptedMaintained.autoBase.segments,
    adoptedMaintained.segments,
    { legacyPlacements: placements },
  );
  assert.equal(adoptedClear[2].maskEffect.mode, 'hearts', 'adopted legacy edit kept');
  assert.equal('transitionIn' in adoptedClear[2], false, 'unadopted legacy stripped');
});

test('wave2 scoped-first: pre-apply base restores manual; scoped->whole->Clear pace/look', () => {
  const raw = segments(6);
  raw[2].maskEffect = { ...PERSON_RENDER_DEFAULTS.hearts }; // manual in scope
  raw[3].transitionIn = { kind: 'wipe', durationFrames: 15 }; // manual in scope
  // Scoped-first tap captures the base BEFORE applying, with
  // pace/look snapshot.
  const base = captureAutoBaseSnapshot(raw, {
    shuffleFrequency: 'normal',
    lookId: 'warm',
    lookIntensity: 0.7,
  });
  assert.equal(base.shuffleFrequency, 'normal');
  assert.equal(base.lookId, 'warm');
  const scoped = applyAutoEffectPreset(raw, 'hype', {
    range: { startFrame: 120, endFrame: 240 },
  });
  assert.notEqual(scoped.segments[2].maskEffect?.mode, 'hearts', 'scoped overwrote manual');
  const placements = [scoped.placement];
  // Clear restores the manual fields the scoped tap overwrote.
  const cleared = restoreAutoBaseSegments(base.segments, scoped.segments, {
    legacyPlacements: placements,
  });
  assert.equal(cleared[2].maskEffect.mode, 'hearts', 'Clear restores manual mask');
  assert.equal(cleared[3].transitionIn.kind, 'wipe', 'Clear restores manual transition');
  assert.equal(hasAutoStampedFields(cleared), false, 'Clear no stamps');
  // Scoped -> whole -> Clear: whole refreshes pace/look from
  // current (scoped never changed them; a manual pace/look
  // change since the scoped capture is the restore target),
  // and the base segments restore the pre-scoped manual cut.
  const whole = wholeApply(base, scoped.segments, 'hype', [], {
    shuffleFrequency: 'chill',
    lookId: 'cool',
    lookIntensity: 0.4,
  });
  assert.equal(whole.autoBase.shuffleFrequency, 'chill', 'whole refreshes pace');
  assert.equal(whole.autoBase.lookId, 'cool', 'whole refreshes look');
  assert.equal(whole.autoBase.lookIntensity, 0.4);
  const wholeNone = restoreAutoBaseSegments(whole.autoBase.segments, whole.segments, {
    legacyPlacements: whole.placements,
  });
  assert.deepEqual(wholeNone.map((s) => s.id), raw.map((s) => s.id));
  assert.equal(wholeNone[2].maskEffect.mode, 'hearts', 'manual survives scoped->whole->None');
  // Old base without pace/look: whole fills the missing fields;
  // a captured pace/look rides through a whole->whole swap.
  const filled = autoBaseForWholeApply({ segments: raw }, raw, {
    shuffleFrequency: 'normal',
    lookId: 'warm',
    lookIntensity: 0.7,
  });
  assert.equal(filled.shuffleFrequency, 'normal', 'missing pace filled');
  assert.equal(filled.lookId, 'warm', 'missing look filled');
  const kept = autoBaseForWholeApply(base, raw, {
    shuffleFrequency: 'rapid',
    lookId: 'original',
    lookIntensity: 1,
  });
  assert.equal(kept.shuffleFrequency, 'normal', 'captured pace kept on swap');
  assert.equal(kept.lookId, 'warm', 'captured look kept on swap');
});

test('wave2 bulk adoption: only changed segments unstamp', () => {
  const hype = applyAutoEffectPreset(segments(6), 'hype').segments;
  // Apply-to-all: every boundary becomes dip except the source
  // cut, whose stamped transition is unchanged.
  const appliedAll = hype.map((s, i) =>
    i === 0 || i === 2
      ? s
      : { ...s, transitionIn: { kind: 'dip', durationFrames: 12 } },
  );
  const maintained = maintainAutoBaseOnManualCommit(undefined, hype, appliedAll, {});
  assert.equal(
    maintained.segments[2].transitionIn.autoPresetId,
    'hype',
    'unchanged source stays Auto',
  );
  assert.ok(
    maintained.segments.every(
      (s, i) => i === 2 || !s.transitionIn?.autoPresetId,
    ),
    'changed boundaries adopted',
  );
  assert.ok(
    maintained.segments.every((s) => s.maskAutoPresetId === 'hype'),
    'mask stamps untouched by transition bulk',
  );
  // Edit-mode re-cut stripping transitions: masks must not
  // adopt wholesale.
  const stripped = hype.map((s) => {
    const next = { ...s };
    delete next.transitionIn;
    return next;
  });
  const afterRecut = maintainAutoBaseOnManualCommit(undefined, hype, stripped, {});
  assert.ok(
    afterRecut.segments.every((s) => s.maskAutoPresetId === 'hype'),
    're-cut does not adopt every mask',
  );
});

test('wave2 no-pattern whole: inherit where no layer, explicit null only over stamped', () => {
  for (const id of ['smooth', 'raw']) {
    const out = applyAutoEffectPreset(segments(4), id).segments;
    assert.ok(
      out.every((s) => !('maskEffect' in s) && !('maskAutoPresetId' in s)),
      `${id} over raw cut leaves take effect inheriting`,
    );
    assert.ok(
      out.slice(1).every((s) => s.transitionIn.autoPresetId === id),
      `${id} transitions still stamped`,
    );
    const hype = applyAutoEffectPreset(segments(4), 'hype').segments;
    const cleared = applyAutoEffectPreset(hype, id).segments;
    assert.ok(
      cleared.every((s) => s.maskEffect === null && s.maskAutoPresetId === id),
      `${id} over stamped layer clears to explicit null`,
    );
  }
});

test('wave2 strip residue: scoped replace null does not poison base restore', () => {
  // Manual hearts under a scoped Hype, then scoped Smooth
  // replaces the same range: strip leaves unstamped null,
  // Smooth (no pattern) leaves it. Clear must restore hearts
  // from the base, not the residue null.
  const raw = segments(6);
  raw[2].maskEffect = { ...PERSON_RENDER_DEFAULTS.hearts };
  const base = captureAutoBaseSnapshot(raw, {
    shuffleFrequency: 'normal',
    lookId: 'warm',
    lookIntensity: 0.7,
  });
  const range = { startFrame: 120, endFrame: 240 };
  const hype = applyAutoEffectPreset(raw, 'hype', { range });
  const stripped = stripAutoPresetFields(hype.segments, range, {
    legacyPlacements: [hype.placement],
  });
  assert.equal(stripped[2].maskEffect, null, 'strip residue null');
  const smooth = applyAutoEffectPreset(stripped, 'smooth', { range });
  assert.equal(smooth.segments[2].maskEffect, null, 'scoped smooth leaves residue');
  const placements = appendAutoPlacement(
    trimAutoPlacementsForRange([hype.placement], range),
    smooth.placement,
  );
  const cleared = restoreAutoBaseSegments(base.segments, smooth.segments, {
    legacyPlacements: placements,
  });
  assert.equal(cleared[2].maskEffect.mode, 'hearts', 'Clear restores base hearts');
  assert.equal(hasAutoStampedFields(cleared), false);
  // Extras tweak on a rhythm piece overlays to the parent base
  // cut and survives None on the restored structure.
  const a = wholeApply(undefined, segments(6), 'hype');
  const withFx = a.segments.map((s, i) =>
    i === 5 ? { ...s, videoEffects: [{ id: 'fx1', kind: 'shake' }] } : s,
  );
  const maintained = maintainAutoBaseOnManualCommit(a.autoBase, a.segments, withFx, {
    legacyPlacements: a.placements,
  });
  assert.equal(maintained.autoBase.segments.length, 6, 'extras do not adopt');
  const none = restoreAutoBaseSegments(
    maintained.autoBase.segments,
    maintained.segments,
    { legacyPlacements: a.placements },
  );
  assert.equal(none.length, 6);
  assert.equal(none[1].videoEffects[0].kind, 'shake', 'extras on parent cut');
});
