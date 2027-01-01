/**
 * Node tests for the per-take effects stack (src/lib/backgrounds.ts):
 * background plate + mask + person effect + look, each owned by
 * the take; apply-to-selected / apply-to-all; shuffle preservation
 * (clips carry takeId, the stack follows the take).
 *
 * backgrounds.ts imports Expo modules + bundled assets, so those
 * are stubbed at the module loader before requiring the compiled
 * output — the stack logic itself is pure.
 *
 * Run:
 *   npx tsc --ignoreConfig src/lib/backgrounds.ts \
 *     --outDir tests/.build-take-effects --rootDir . \
 *     --module commonjs --target ES2022 --skipLibCheck
 *   node --test tests/take-effects.test.cjs
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'expo-asset') return { Asset: { fromModule: () => ({}) } };
  if (request === 'expo-image-picker') return {};
  if (request === 'expo-file-system') {
    // persistence.ts sanitiser tests only — no real fs access.
    class StubPath {}
    return { Directory: StubPath, File: StubPath, Paths: { document: '/tmp' } };
  }
  if (request === './media' || request.endsWith('/media')) {
    return { persistBackgroundFile: async (uri) => uri };
  }
  if (/\.(jpg|jpeg|png|mp4|mov)$/.test(request)) return 1;
  return originalLoad.apply(this, arguments);
};

const {
  applyEffectsToTakes,
  applyTakeEffectsToTake,
  backgroundRequestForTake,
  hasDormantPersonEffect,
  lookParamsForTake,
  resolveTakeEffects,
  sanitizeTakeBackground,
  sanitizeTakeEffectsFields,
  sanitizeTakeMask,
  sanitizeTakeLook,
  takeEffectsPatchFromTake,
  takeNeedsPersonMask,
  withPerTakeLooks,
} = require('./.build-take-effects/src/lib/backgrounds.js');

const plate = (over = {}) => ({
  kind: 'location',
  locationId: 'studio',
  edge: 0,
  lightMatch: 0.5,
  ...over,
});
const take = (id, over = {}) => ({
  id,
  uri: `file:///takes/${id}.mov`,
  createdAt: 0,
  facing: 'back',
  trackOffsetSeconds: 0,
  ...over,
});
const silhouette = { mode: 'silhouette', color: '#FF2E88' };

test('legacy take: mask/person effect resolve from the plate, look inherits project', () => {
  const legacy = take('a', {
    background: plate({ edge: 1.2, lightMatch: 0.8, render: silhouette }),
  });
  const effects = resolveTakeEffects(legacy, { presetId: 'vivid', intensity: 1 });
  assert.equal(effects.mask.edge, 1.2);
  assert.equal(effects.mask.lightMatch, 0.8);
  assert.equal(effects.personEffect.mode, 'silhouette');
  assert.equal(effects.look.presetId, 'vivid');
  assert.equal(effects.lookSource, 'project');
});

test('plate switch apply-to-all preserves each take own mask/person effect/look, deep-cloned', () => {
  const a = applyTakeEffectsToTake(take('a'), {
    background: plate(),
    mask: { edge: -1, lightMatch: 0.2 },
    personEffect: silhouette,
    look: { presetId: 'noir', intensity: 1 },
  });
  const b = applyTakeEffectsToTake(take('b'), {
    background: plate(),
    mask: { edge: 1.5, lightMatch: 0.9 },
    personEffect: { mode: 'stencil' },
  });
  // Template carries the SELECTED take's embedded edge/render —
  // neither may overwrite a target take's own stack.
  const template = {
    kind: 'poster',
    posterId: 'poster-noir',
    edge: 2,
    lightMatch: 0,
    render: { mode: 'halftone' },
    poster: { drift: 0.3, grainLightSweep: true, beatPulse: false, elementDrift: 0.25, beatPulseAmount: 0.3 },
  };
  const [a2, b2] = applyEffectsToTakes([a, b], 'all', { background: template });
  assert.equal(a2.background.kind, 'poster');
  assert.equal(a2.mask.edge, -1);
  assert.equal(b2.mask.edge, 1.5);
  assert.equal(a2.personEffect.mode, 'silhouette');
  assert.equal(b2.personEffect.mode, 'stencil');
  assert.equal(a2.background.render.mode, 'silhouette'); // mirror follows owner
  assert.equal(a2.look.presetId, 'noir');
  assert.equal(b2.look, undefined);
  // No shared objects between takes.
  assert.notEqual(a2.background, b2.background);
  assert.notEqual(a2.background.poster, b2.background.poster);
  assert.notEqual(a2.mask, b2.mask);
  a2.background.poster.drift = 0.99;
  assert.notEqual(b2.background.poster.drift, 0.99);
});

test('clearing the plate to None keeps mask/person effect/look; re-adding restores payload', () => {
  const withStack = applyTakeEffectsToTake(take('a'), {
    background: plate(),
    mask: { edge: 0.7, lightMatch: 0.4 },
    personEffect: silhouette,
    look: { presetId: 'warm-glow', intensity: 0.8 },
  });
  const cleared = applyTakeEffectsToTake(withStack, { background: null });
  assert.equal(cleared.background, undefined);
  assert.equal(cleared.mask.edge, 0.7);
  assert.equal(cleared.personEffect.mode, 'silhouette');
  assert.equal(cleared.look.presetId, 'warm-glow');
  assert.equal(hasDormantPersonEffect(cleared), true);
  assert.equal(takeNeedsPersonMask(cleared), false);
  assert.equal(backgroundRequestForTake(cleared), undefined);

  const restored = applyTakeEffectsToTake(cleared, { background: plate() });
  const payload = backgroundRequestForTake(restored);
  assert.equal(payload.edge, 0.7);
  assert.equal(payload.lightMatch, 0.4);
  assert.ok(payload.render, 'person effect rides the payload again');
  assert.equal(takeNeedsPersonMask(restored), true);
});

test('apply-to-selected leaves other takes identical', () => {
  const a = take('a');
  const b = take('b');
  const [a2, b2] = applyEffectsToTakes([a, b], ['a'], { look: { presetId: 'vivid', intensity: 1 } });
  assert.equal(a2.look.presetId, 'vivid');
  assert.equal(b2, b);
});

test('authoritative plate edit (panel slider) syncs mask/person effect owners', () => {
  const start = applyTakeEffectsToTake(take('a'), {
    background: plate(),
    mask: { edge: 0, lightMatch: 0.5 },
    personEffect: silhouette,
  });
  const edited = applyTakeEffectsToTake(
    start,
    { background: { ...start.background, edge: -0.5, render: undefined } },
    { backgroundAuthoritative: true },
  );
  assert.equal(edited.mask.edge, -0.5);
  assert.equal(edited.personEffect, undefined);
});

test('look: own wins, explicit Original ungrades, null re-inherits', () => {
  const project = { presetId: 'vivid', intensity: 1 };
  const own = take('a', { look: { presetId: 'original', intensity: 1 } });
  assert.equal(resolveTakeEffects(own, project).lookSource, 'take');
  assert.equal(lookParamsForTake(own, project), null);
  assert.ok(lookParamsForTake(take('b'), project), 'inheriting take grades with project');
  const cleared = applyTakeEffectsToTake(own, { look: null });
  assert.equal(cleared.look, undefined);
  assert.equal(resolveTakeEffects(cleared, project).lookSource, 'project');
});

test('withPerTakeLooks stamps own looks per clip and follows shuffle order', () => {
  const a = take('a', { look: { presetId: 'noir', intensity: 1 } });
  const b = take('b'); // inherits project grade
  const c = take('c', { look: { presetId: 'original', intensity: 1 } });
  const request = {
    clips: [{ takeId: 'b' }, { takeId: 'a' }, { takeId: 'c' }, { takeId: 'a' }],
    look: { saturation: 1.32 },
  };
  const stamped = withPerTakeLooks(request, [a, b, c]);
  assert.equal(stamped.clips[0].look, undefined, 'inheriting clip untouched');
  assert.equal(stamped.clips[1].lookIsOverride, true);
  assert.equal(stamped.clips[1].look.saturation, 0, 'noir resolves per clip');
  assert.equal(stamped.clips[2].look, null, 'explicit Original = ungraded clip');
  assert.equal(stamped.clips[2].lookIsOverride, true);
  assert.deepEqual(stamped.clips[3].look, stamped.clips[1].look, 'same take, same grade after shuffle');
  // No own looks anywhere: request returned unchanged.
  const plain = { clips: [{ takeId: 'b' }], look: null };
  assert.equal(withPerTakeLooks(plain, [b]), plain);
});

test('snapshot patch copies the stack; inheriting look copies as inherit', () => {
  const source = applyTakeEffectsToTake(take('a'), {
    background: plate(),
    mask: { edge: 1.1, lightMatch: 0.3 },
    personEffect: silhouette,
  });
  const target = take('b', { look: { presetId: 'noir', intensity: 1 } });
  const copied = applyTakeEffectsToTake(target, takeEffectsPatchFromTake(source));
  assert.equal(copied.mask.edge, 1.1);
  assert.equal(copied.personEffect.mode, 'silhouette');
  assert.equal(copied.look, undefined, 'source inherited, so target inherits too');
});

test('sanitisers drop junk and clamp', () => {
  assert.equal(sanitizeTakeLook({ presetId: 42 }), undefined);
  assert.equal(sanitizeTakeLook(null), undefined);
  const look = sanitizeTakeLook({
    presetId: 'vivid',
    intensity: 7,
    overrides: { saturation: 99, bogus: 1, brightness: 'x' },
  });
  assert.equal(look.intensity, 1);
  assert.equal(look.overrides.saturation, 1.6);
  assert.equal('bogus' in look.overrides, false);
  const fields = sanitizeTakeEffectsFields({
    mask: { edge: 99, lightMatch: -3 },
    personEffect: { mode: 'normal' },
    look: { presetId: 'mono', intensity: 0.5 },
  });
  assert.equal(fields.mask.edge, 2);
  assert.equal(fields.mask.lightMatch, 0);
  assert.equal(fields.personEffect, undefined);
  assert.equal(fields.look.presetId, 'mono');
});

test('payload mask owner wins over a diverged embedded mirror', () => {
  const diverged = take('a', {
    background: plate({ edge: -2, lightMatch: 0 }),
    mask: { edge: 0.9, lightMatch: 0.6 },
  });
  const payload = backgroundRequestForTake(diverged);
  assert.equal(payload.edge, 0.9);
  assert.equal(payload.lightMatch, 0.6);
});

test('migration: legacy background/mask keying is ignored and dropped, mask still required', () => {
  // Old project shape: the removed colour-key config rode both
  // the plate and the take mask. Person isolation is the only
  // matte path now — the field must load, be dropped on
  // sanitize, and never suppress mask preparation or the payload.
  const legacyKeying = { mode: 'chroma', keyColor: '#00FF00', tolerance: 0.5 };
  const old = take('old', {
    background: plate({ edge: 0.6, lightMatch: 0.3, keying: legacyKeying }),
    mask: { edge: 0.6, lightMatch: 0.3, keying: { mode: 'combined', combine: 'union' } },
  });

  const bg = sanitizeTakeBackground(old.background);
  assert.ok(bg, 'legacy background still loads');
  assert.equal('keying' in bg, false);
  assert.equal(bg.edge, 0.6);

  const mask = sanitizeTakeMask(old.mask);
  assert.equal('keying' in mask, false);
  const fields = sanitizeTakeEffectsFields(old);
  assert.equal('keying' in fields.mask, false);

  const effects = resolveTakeEffects(old);
  assert.equal('keying' in effects.background, false);
  assert.equal('keying' in effects.mask, false);
  assert.equal(takeNeedsPersonMask(old), true);

  const payload = backgroundRequestForTake(old);
  assert.ok(payload, 'payload still built for legacy take');
  assert.equal('keying' in payload, false);
  assert.equal(payload.edge, 0.6);
  assert.ok(payload.maskFps > 0, 'person-isolation recipe rides the payload');

  // An edit round-trip must not resurrect/re-save the field.
  const edited = applyTakeEffectsToTake(old, { background: plate() });
  assert.equal('keying' in edited.background, false);
  assert.equal('keying' in edited.mask, false);
  assert.equal(takeNeedsPersonMask(edited), true);
});

// ---- Per-cut mask override (EdlSegment.maskEnabled) ----

const {
  HQ_POSTER_BACKGROUNDS,
  defaultMaskPosterBackground,
} = require('./.build-take-effects/src/lib/backgrounds.js');
const { DEFAULT_MASK_POSTER } = require('./.build-take-effects/src/lib/backgroundKinds.js');
const { defaultMaskEnabledBackground } = require('./.build-take-effects/src/lib/edl.js');
const { sanitizePersistedProjects } = require('./.build-take-effects/src/lib/persistence.js');

test('maskEnabled: default poster identity matches the catalog starting plate', () => {
  // backgroundKinds.ts carries the identity for the pure EDL
  // builder; it must never drift from HQ_POSTER_BACKGROUNDS[0],
  // the plate the Mask panel starts a take on.
  const first = HQ_POSTER_BACKGROUNDS[0];
  assert.equal(DEFAULT_MASK_POSTER.posterId, first.id);
  assert.equal(DEFAULT_MASK_POSTER.label, first.label);
  assert.equal(DEFAULT_MASK_POSTER.gradientTop, first.gradientTop);
  assert.equal(DEFAULT_MASK_POSTER.gradientBottom, first.gradientBottom);
  assert.equal(DEFAULT_MASK_POSTER.halftone, first.halftone);
  const stored = defaultMaskPosterBackground({ edge: 0.7, lightMatch: 0.4 });
  assert.equal(stored.kind, 'poster');
  assert.equal(stored.posterId, first.id);
  assert.equal(stored.edge, 0.7);
});

test('maskEnabled: true wakes the dormant stack over the default poster', () => {
  const dormant = applyTakeEffectsToTake(
    applyTakeEffectsToTake(take('a'), {
      background: plate(),
      mask: { edge: 0.7, lightMatch: 0.4 },
      personEffect: silhouette,
    }),
    { background: null },
  );
  assert.equal(dormant.background, undefined);
  // Inherit / false: no plate, exactly as before.
  assert.equal(backgroundRequestForTake(dormant), undefined);
  assert.equal(backgroundRequestForTake(dormant, undefined, { maskEnabled: false }), undefined);
  // True: default poster plate + dormant mask settings + effect.
  const forced = backgroundRequestForTake(dormant, undefined, { maskEnabled: true });
  assert.equal(forced.kind, 'poster');
  assert.equal(forced.catalogId, DEFAULT_MASK_POSTER.posterId);
  assert.equal(forced.posterTitle, DEFAULT_MASK_POSTER.label);
  assert.equal(forced.edge, 0.7);
  assert.equal(forced.lightMatch, 0.4);
  assert.ok(forced.render, 'dormant person effect rides the forced plate');
  assert.ok(forced.maskFps > 0, 'mask recipe rides the forced plate');
  assert.equal(forced.poster.animate, true);
  // False suppresses even a real plate; true keeps the real plate.
  const plated = applyTakeEffectsToTake(dormant, { background: plate() });
  assert.equal(backgroundRequestForTake(plated, undefined, { maskEnabled: false }), undefined);
  assert.equal(
    backgroundRequestForTake(plated, undefined, { maskEnabled: true }).kind,
    'location',
  );
  // A plate-less take with NO dormant stack forces exactly the
  // builder fallback payload (minus artwork uri, unresolved in
  // node) — wired and unwired paths cannot drift apart.
  const bare = backgroundRequestForTake(take('bare'), undefined, { maskEnabled: true });
  const { uri: _uri, ...bareRest } = bare;
  assert.deepEqual(bareRest, defaultMaskEnabledBackground());
});

test('maskEnabled: persistence round-trip keeps overrides, drops junk, absent untouched', () => {
  const project = {
    id: 'p1',
    name: 'Mask pair',
    createdAt: 1,
    updatedAt: 2,
    track: null,
    trackRegion: { startSeconds: 0, durationSeconds: null },
    takes: [take('a')],
    edl: {
      version: 1,
      fps: 30,
      canvas: { width: 1080, height: 1920 },
      totalFrames: 180,
      audio: { uri: 'file:///song.mp3', regionStartFrame: 0, volume: 1 },
      segments: [
        { id: 's1', takeId: 'a', timelineStartFrame: 0, sourceStartFrame: 0, durationFrames: 60, maskEnabled: false },
        { id: 's2', takeId: 'a', timelineStartFrame: 60, sourceStartFrame: 60, durationFrames: 60, maskEnabled: true },
        { id: 's3', takeId: 'a', timelineStartFrame: 120, sourceStartFrame: 120, durationFrames: 60 },
      ],
    },
    lastShuffleSequence: null,
    shuffleFrequency: 'normal',
  };
  const envelope = { version: 1, projects: [project], activeProjectId: 'p1' };
  // Save = JSON.stringify(state); load = sanitizePersistedProjects.
  const loaded = sanitizePersistedProjects(JSON.parse(JSON.stringify(envelope)));
  assert.deepEqual(
    loaded.projects[0].edl.segments.map((s) => s.maskEnabled),
    [false, true, undefined],
  );
  assert.equal('maskEnabled' in loaded.projects[0].edl.segments[2], false);
  // Re-save of the loaded state is byte-identical for the EDL.
  const reloaded = sanitizePersistedProjects(JSON.parse(JSON.stringify(loaded)));
  assert.equal(
    JSON.stringify(reloaded.projects[0].edl),
    JSON.stringify(loaded.projects[0].edl),
  );
  // Junk override drops to inherit; the segment itself survives.
  const junk = JSON.parse(JSON.stringify(envelope));
  junk.projects[0].edl.segments[0].maskEnabled = 'yes';
  junk.projects[0].edl.segments[1].maskEnabled = 1;
  const cleaned = sanitizePersistedProjects(junk);
  assert.equal(cleaned.projects[0].edl.segments.length, 3);
  assert.ok(cleaned.projects[0].edl.segments.every((s) => !('maskEnabled' in s)));
});

test('videoEffects + autoPlacements: persistence round-trip, junk drops, cap 24', () => {
  const placements = Array.from({ length: 30 }, (_, i) => ({
    presetId: 'hype',
    startFrame: i * 10,
    endFrame: i * 10 + 10,
  }));
  const project = {
    id: 'p1',
    name: 'Effects',
    createdAt: 1,
    updatedAt: 2,
    track: null,
    trackRegion: { startSeconds: 0, durationSeconds: null },
    takes: [take('a')],
    edl: {
      version: 1,
      fps: 30,
      canvas: { width: 1080, height: 1920 },
      totalFrames: 180,
      audio: { uri: 'file:///song.mp3', regionStartFrame: 0, volume: 1 },
      autoPlacements: [
        ...placements,
        { presetId: 'nope', startFrame: 0, endFrame: 60 },
        { presetId: 'hype', startFrame: 60, endFrame: 60 },
        { presetId: 'dreamy', startFrame: -5.7, endFrame: 90.2 },
        'junk',
      ],
      segments: [
        {
          id: 's1', takeId: 'a', timelineStartFrame: 0, sourceStartFrame: 0, durationFrames: 60,
          videoEffects: [
            { id: 'fx1', kind: 'shake', intensity: 2, seed: 7, startOffsetFrames: 10, params: { speed: 0.6, bogus: 1 } },
            { id: 'fx2', kind: 'not-a-kind', intensity: 0.5, seed: 1 },
          ],
        },
        { id: 's2', takeId: 'a', timelineStartFrame: 60, sourceStartFrame: 60, durationFrames: 60 },
        {
          id: 's3', takeId: 'a', timelineStartFrame: 120, sourceStartFrame: 120, durationFrames: 60,
          videoEffects: 'junk',
        },
      ],
    },
    lastShuffleSequence: null,
    shuffleFrequency: 'normal',
  };
  const envelope = { version: 1, projects: [project], activeProjectId: 'p1' };
  const loaded = sanitizePersistedProjects(JSON.parse(JSON.stringify(envelope)));
  const edl = loaded.projects[0].edl;
  // Known kind survives clamped + params completed; unknown drops.
  assert.equal(edl.segments[0].videoEffects.length, 1);
  assert.equal(edl.segments[0].videoEffects[0].kind, 'shake');
  assert.equal(edl.segments[0].videoEffects[0].intensity, 1, 'intensity clamps to 1');
  assert.equal(edl.segments[0].videoEffects[0].startOffsetFrames, 10);
  assert.deepEqual(edl.segments[0].videoEffects[0].params, { speed: 0.6, roll: 0.3 });
  // Absent stays absent; junk drops to absent (legacy identical).
  assert.equal('videoEffects' in edl.segments[1], false);
  assert.equal('videoEffects' in edl.segments[2], false);
  // Placements: junk entries drop, frames normalise, cap keeps newest 24.
  assert.equal(edl.autoPlacements.length, 24);
  assert.deepEqual(edl.autoPlacements[edl.autoPlacements.length - 1], {
    presetId: 'dreamy',
    startFrame: 0,
    endFrame: 91,
  });
  assert.deepEqual(edl.autoPlacements[0], placements[7], 'oldest placements dropped past the cap');
  // Re-save of the loaded state is byte-identical for the EDL.
  const reloaded = sanitizePersistedProjects(JSON.parse(JSON.stringify(loaded)));
  assert.equal(
    JSON.stringify(reloaded.projects[0].edl),
    JSON.stringify(edl),
  );
  // No placements / junk placements: no key (legacy identical).
  const legacy = JSON.parse(JSON.stringify(envelope));
  delete legacy.projects[0].edl.autoPlacements;
  legacy.projects[0].edl.segments[0].videoEffects = [];
  const legacyLoaded = sanitizePersistedProjects(legacy);
  assert.equal('autoPlacements' in legacyLoaded.projects[0].edl, false);
  assert.equal('videoEffects' in legacyLoaded.projects[0].edl.segments[0], false);
});

// ---- Background plate wins over legacy outlineOnly ----
// A resolved plate (poster/ambient/user) must survive an
// auto/mask effect carrying outlineOnly:true in EVERY effect
// state — cut effect, inherit, explicit none — the effect (or
// its absence) renders over the plate. Room plate only when
// no plate resolves (orphan outline staging, incl. a cut
// effect forced by maskEnabled:true with no plate chosen);
// maskEnabled:false still suppresses everything.

const posterTake = (over = {}) =>
  take('a', {
    background: {
      kind: 'poster',
      posterId: HQ_POSTER_BACKGROUNDS[0].id,
      edge: 0.7,
      lightMatch: 0.4,
      backgroundOpacity: 0.8,
      render: silhouette,
      ...over,
    },
  });

test('outlineOnly + poster plate: poster wins, cut effect renders over it', () => {
  const payload = backgroundRequestForTake(posterTake(), undefined, {
    maskEffect: { mode: 'hearts' },
    outlineOnly: true,
    cloneTakeId: 'b',
    takes: [take('b')],
  });
  assert.equal(payload.kind, 'poster');
  assert.equal(payload.catalogId, HQ_POSTER_BACKGROUNDS[0].id);
  assert.equal(payload.render.mode, 'hearts', 'cut effect over the plate');
  assert.equal(payload.backgroundOpacity, 0.8, 'plate opacity honoured');
  assert.equal(payload.cloneTakeId, 'b', 'clone resolution preserved');
  assert.equal(payload.cloneUri, 'file:///takes/b.mov');
  // Inherit (no cut effect) + outlineOnly: plate stays, take
  // effect inherited over it.
  const inherit = backgroundRequestForTake(posterTake(), undefined, {
    outlineOnly: true,
  });
  assert.equal(inherit.kind, 'poster');
  assert.equal(inherit.render.mode, 'silhouette', 'take effect inherited');
});

test('outlineOnly + ambient plate: ambient wins over the room', () => {
  const ambient = take('a', {
    background: plate({ locationId: 'ambient-city-night', render: silhouette }),
  });
  const payload = backgroundRequestForTake(ambient, undefined, {
    maskEffect: { mode: 'hearts' },
    outlineOnly: true,
  });
  assert.equal(payload.kind, 'location');
  assert.equal(payload.catalogId, 'ambient-city-night');
  assert.equal(payload.render.mode, 'hearts');
  // User plate likewise.
  const user = take('a', {
    background: {
      kind: 'photo',
      uri: 'file:///mine.jpg',
      edge: 0,
      lightMatch: 0.5,
      render: silhouette,
    },
  });
  const userPayload = backgroundRequestForTake(user, undefined, {
    maskEffect: { mode: 'hearts' },
    outlineOnly: true,
  });
  assert.equal(userPayload.kind, 'photo');
  assert.equal(userPayload.uri, 'file:///mine.jpg');
  assert.equal(userPayload.render.mode, 'hearts');
});

test('outlineOnly with no plate: original room (orphan staging)', () => {
  const orphan = backgroundRequestForTake(take('bare'), undefined, {
    maskEffect: { mode: 'hearts' },
    outlineOnly: true,
  });
  assert.equal(orphan.kind, 'blurred');
  assert.equal(orphan.blurAmount, 0);
  assert.equal(orphan.dimAmount, 0);
  assert.equal(orphan.render.mode, 'hearts');
  // Orphan explicit none / inherit keep the clean room stage.
  for (const maskEffect of [null, undefined]) {
    const room = backgroundRequestForTake(take('bare'), undefined, {
      ...(maskEffect === null ? { maskEffect } : {}),
      outlineOnly: true,
    });
    assert.equal(room.kind, 'blurred');
    assert.equal(room.blurAmount, 0);
    assert.equal('render' in room, false);
  }
});

test('legacy outlineOnly + plate + explicit none: plate wins, no render', () => {
  // Explicit no-effect must not drop a chosen background —
  // same plate-wins rule as a cut effect / inherit, with or
  // without the legacy outlineOnly flag (latest intent wins).
  for (const outlineOnly of [true, false, undefined]) {
    const payload = backgroundRequestForTake(posterTake(), undefined, {
      maskEffect: null,
      ...(outlineOnly === undefined ? {} : { outlineOnly }),
    });
    assert.equal(payload.kind, 'poster', `outlineOnly=${outlineOnly}`);
    assert.equal(payload.catalogId, HQ_POSTER_BACKGROUNDS[0].id);
    assert.equal('render' in payload, false, 'take effect suppressed');
    assert.equal('renderLayers' in payload, false);
    assert.equal(payload.backgroundOpacity, 0.8, 'plate opacity honoured');
  }
  // Ambient plate likewise.
  const ambient = take('a', {
    background: plate({ locationId: 'ambient-city-night', render: silhouette }),
  });
  const ambientPayload = backgroundRequestForTake(ambient, undefined, {
    maskEffect: null,
    outlineOnly: true,
  });
  assert.equal(ambientPayload.kind, 'location');
  assert.equal(ambientPayload.catalogId, 'ambient-city-night');
  assert.equal('render' in ambientPayload, false);
});

test('maskEffect + plate + opacity: segment opacity wins over plate', () => {
  const payload = backgroundRequestForTake(posterTake(), undefined, {
    maskEffect: { mode: 'hearts' },
    outlineOnly: true,
    backgroundOpacity: 0.4,
  });
  assert.equal(payload.kind, 'poster');
  assert.equal(payload.render.mode, 'hearts');
  assert.equal(payload.backgroundOpacity, 0.4, 'segment override > plate 0.8');
});

test('maskEnabled:false suppresses plate + effect + outlineOnly', () => {
  assert.equal(
    backgroundRequestForTake(posterTake(), undefined, {
      maskEnabled: false,
      maskEffect: { mode: 'hearts' },
      outlineOnly: true,
    }),
    undefined,
  );
  // Explicit none does not resurrect the plate either:
  // maskEnabled:false is the one suppressor that wins.
  assert.equal(
    backgroundRequestForTake(posterTake(), undefined, {
      maskEnabled: false,
      maskEffect: null,
      outlineOnly: true,
    }),
    undefined,
  );
});

test('cut effect + maskEnabled:true + no plate: original room, no invented poster', () => {
  // Outline over the untouched original is the main thing:
  // forcing the mask stage must not invent the default poster
  // when a cut effect is present and no background was chosen
  // (with or without legacy outlineOnly). Opacity/clone ride
  // the room plate.
  for (const outlineOnly of [true, undefined]) {
    const payload = backgroundRequestForTake(take('bare'), undefined, {
      maskEnabled: true,
      maskEffect: { mode: 'hearts' },
      ...(outlineOnly ? { outlineOnly } : {}),
      backgroundOpacity: 0.4,
      cloneTakeId: 'b',
      takes: [take('b')],
    });
    assert.equal(payload.kind, 'blurred', `outlineOnly=${outlineOnly}`);
    assert.equal(payload.blurAmount, 0);
    assert.equal(payload.dimAmount, 0);
    assert.equal('catalogId' in payload, false, 'no invented poster');
    assert.equal('posterTitle' in payload, false);
    assert.equal(payload.render.mode, 'hearts');
    assert.equal(payload.backgroundOpacity, 0.4);
    assert.equal(payload.cloneTakeId, 'b');
    assert.equal(payload.cloneUri, 'file:///takes/b.mov');
  }
  // Dormant take effect does not change it: the cut effect
  // stages over the room, not the default poster.
  const dormant = applyTakeEffectsToTake(
    applyTakeEffectsToTake(take('a'), {
      background: plate(),
      personEffect: silhouette,
    }),
    { background: null },
  );
  const dormantPayload = backgroundRequestForTake(dormant, undefined, {
    maskEnabled: true,
    maskEffect: { mode: 'hearts' },
  });
  assert.equal(dormantPayload.kind, 'blurred');
  assert.equal(dormantPayload.render.mode, 'hearts');
  // Forced mask with NO cut effect still wakes the dormant
  // stack over the default poster (inherit), and explicit
  // none keeps that plate with no render.
  const forced = backgroundRequestForTake(dormant, undefined, {
    maskEnabled: true,
  });
  assert.equal(forced.kind, 'poster');
  assert.equal(forced.catalogId, DEFAULT_MASK_POSTER.posterId);
  assert.equal(forced.render.mode, 'silhouette');
  const forcedNone = backgroundRequestForTake(dormant, undefined, {
    maskEnabled: true,
    maskEffect: null,
  });
  assert.equal(forcedNone.kind, 'poster');
  assert.equal('render' in forcedNone, false);
  // Explicit plate + forced mask + cut effect: chosen plate
  // renders with the effect over it (never the default).
  const plated = backgroundRequestForTake(posterTake(), undefined, {
    maskEnabled: true,
    maskEffect: { mode: 'hearts' },
    outlineOnly: true,
  });
  assert.equal(plated.kind, 'poster');
  assert.equal(plated.catalogId, HQ_POSTER_BACKGROUNDS[0].id);
  assert.equal(plated.render.mode, 'hearts');
});

test('explicit background after effect / effect after background: plate kept both ways', () => {
  const cut = { maskEffect: { mode: 'hearts' }, outlineOnly: true };
  // Effect first (dormant stack, no plate), background picked
  // after: plate + cut effect.
  const effectFirst = applyTakeEffectsToTake(
    applyTakeEffectsToTake(take('a'), { personEffect: silhouette }),
    { background: posterTake().background },
  );
  const afterBackground = backgroundRequestForTake(effectFirst, undefined, cut);
  assert.equal(afterBackground.kind, 'poster');
  assert.equal(afterBackground.render.mode, 'hearts');
  // Background first, effect applied after (cut override on a
  // plated take): same plate + effect. Explicit none after
  // the background likewise keeps the plate.
  const effectAfter = backgroundRequestForTake(posterTake(), undefined, cut);
  assert.equal(effectAfter.kind, 'poster');
  assert.equal(effectAfter.catalogId, afterBackground.catalogId);
  assert.equal(effectAfter.render.mode, 'hearts');
  const noneAfter = backgroundRequestForTake(posterTake(), undefined, {
    maskEffect: null,
    outlineOnly: true,
  });
  assert.equal(noneAfter.kind, 'poster');
  assert.equal('render' in noneAfter, false);
});

test('builder compose: background + outline + Auto cut fields + personTransform', () => {
  // Wired path (edlToCompositeRequest + backgroundRequestForTake,
  // the one preview=export builder): chosen plate stays behind
  // person+outline, segment opacity/clone/personTransform are
  // enforced authoritatively, and a forced cut effect with no
  // plate stays on the original room (no default poster).
  const {
    emptyEdl,
    layoutSegments,
    edlToCompositeRequest,
  } = require('./.build-take-effects/src/lib/edl.js');
  const takes = [posterTake(), take('b'), take('bare')];
  const edl = layoutSegments(
    [
      {
        id: 's1', takeId: 'a', timelineStartFrame: 0, sourceStartFrame: 0,
        durationFrames: 60, maskEffect: { mode: 'hearts' }, outlineOnly: true,
        backgroundOpacity: 0.4, cloneTakeId: 'b',
        personTransform: { scale: 1.4, offsetX: 0.1, offsetY: -0.05 },
      },
      {
        id: 's2', takeId: 'a', timelineStartFrame: 60, sourceStartFrame: 60,
        durationFrames: 60, maskEffect: null, outlineOnly: true,
      },
      {
        id: 's3', takeId: 'bare', timelineStartFrame: 120, sourceStartFrame: 0,
        durationFrames: 60, maskEnabled: true, maskEffect: { mode: 'hearts' },
      },
      {
        id: 's4', takeId: 'a', timelineStartFrame: 180, sourceStartFrame: 120,
        durationFrames: 60, maskEnabled: false, maskEffect: { mode: 'hearts' },
        outlineOnly: true,
      },
    ],
    {
      ...emptyEdl(30),
      audio: { uri: 'file:///song.mp3', regionStartFrame: 0, volume: 1 },
    },
  );
  const req = edlToCompositeRequest(
    edl,
    (id) => takes.find((t) => t.id === id)?.uri,
    {
      takeBackground: (takeId, maskEnabled, cutMask) =>
        backgroundRequestForTake(
          takes.find((t) => t.id === takeId),
          undefined,
          { takes, maskEnabled, ...cutMask },
        ),
    },
  );
  const [plated, none, room, suppressed] = req.clips.map((c) => c.background);
  assert.equal(plated.kind, 'poster', 'plate behind person+outline');
  assert.equal(plated.catalogId, HQ_POSTER_BACKGROUNDS[0].id);
  assert.equal(plated.render.mode, 'hearts');
  assert.equal(plated.backgroundOpacity, 0.4, 'segment opacity enforced');
  assert.equal(plated.cloneTakeId, 'b', 'clone enforced');
  assert.equal(plated.cloneUri, 'file:///takes/b.mov');
  assert.equal(plated.personScale, 1.4, 'personTransform enforced');
  assert.equal(plated.personOffsetX, 0.1);
  assert.equal(plated.personOffsetY, -0.05);
  assert.equal(none.kind, 'poster', 'explicit none + outlineOnly keeps plate');
  assert.equal('render' in none, false);
  assert.equal(room.kind, 'blurred', 'forced cut effect, no plate: room');
  assert.equal(room.blurAmount, 0);
  assert.equal(room.render.mode, 'hearts');
  assert.equal(suppressed, undefined, 'maskEnabled:false suppresses plate');
});
