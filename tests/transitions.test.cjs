/**
 * Deterministic frame QA for the transition catalog + Auto mode.
 *
 * Covers docs/TRANSITION-ENGINE.md §11 (unit half) and the showcase
 * contract in docs/TRANSITION-SHOWCASE.md:
 *  - catalog completeness: 18 classic + 14 music-native = 32, plus
 *    the 2 masked-native entries, plus the 20 creative entries
 *    (2026-12-26) and the 20 expansion entries (2026-12-29) —
 *    74 total, all shipped, every field sane;
 *  - progress params at 0 / 0.5 / 1 for every entry (easing +
 *    envelope endpoints are identity — no bleed, no flicker);
 *  - duration + param clamping, handle clamping;
 *  - total-length invariant (a transition never moves a boundary,
 *    a segment start, or the song);
 *  - Auto mode determinism (same seed + EDL ⇒ identical plan);
 *  - masked + background cases (background-mode resolution matrix,
 *    continuity vs jump-cut, degradation toward with-clip);
 *  - boundary hygiene: half-open windows, frame before/after the
 *    window is pure hard-cut footage, adjacent windows never overlap.
 *
 * Run with: npm run test:transitions
 * (tsc compiles the pure modules into tests/.build-transitions,
 * then node --test runs this file against the compiled JS.)
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  TRANSITION_CATALOG,
  TRANSITION_BY_ID,
  TRANSITION_BACKGROUND_MODES,
  LEGACY_TRANSITION_ALIASES,
  getTransition,
  isTransitionId,
  transitionIdForStoredKind,
  sanitizeTransitionParams,
  resolveTransition,
  transitionSeedForBoundary,
  applyEasing,
  transitionProgressAtFrame,
  transitionEnvelope,
  effectiveTransitionHalfFrames,
  resolveBackgroundMode,
  SHIPPED_TRANSITION_IDS,
  DESIGNED_TRANSITION_IDS,
  CREATIVE_TRANSITION_IDS,
  EXPANSION_TRANSITION_IDS,
  isTransitionShipped,
  inertTransitionParams,
  transitionStatusNote,
  MIN_TRANSITION_DURATION_FRAMES: CATALOG_MIN,
  MAX_TRANSITION_DURATION_FRAMES: CATALOG_MAX,
} = require('./.build-transitions/src/lib/transitions.js');
const {
  planAutoTransitions,
  applyAutoTransitions,
  AUTO_DEFAULT_KINDS,
  AUTO_MIN_DURATION_FRAMES,
  AUTO_MAX_DURATION_FRAMES,
} = require('./.build-transitions/src/lib/transitionAuto.js');
const {
  emptyEdl,
  layoutSegments,
  validateEdl,
  edlWithKeyframeSpeeds,
  transitionWindows,
  sanitizeTransitionIn,
  resolvedTransitionKind,
  AUTO_ROTATION_KINDS,
  nearestBeatFrame,
  transitionBackgroundMode,
  edlToCompositeRequest,
  maskRequiredTakeIds,
  DEFAULT_FPS,
} = require('./.build-transitions/src/lib/edl.js');

const FPS = DEFAULT_FPS; // 30

const EXPECTED_CLASSIC = [
  'cross-dissolve', 'dip', 'whip-pan', 'zoom-blur', 'spin', 'slide', 'push',
  'wipe', 'iris', 'glitch', 'rgb-split', 'film-burn', 'light-leak',
  'morph-warp', 'kaleidoscope', 'pixelate', 'swirl', 'page-curl',
  // Creative batch 2026-12-26, in catalog order.
  'photo-polaroid', 'photo-stamp', 'photo-stack', 'torn-paper', 'sticker-peel',
  // Expansion batch 2026-12-29, in catalog order.
  'clock-wipe', 'blinds', 'checkerboard', 'heart-wipe', 'star-wipe',
  'diagonal-slide', 'door-split', 'cube-fold', 'gradient-blur-wipe',
];
const EXPECTED_MUSIC = [
  'beat-drop-zoom', 'bass-shake', 'lyric-swipe', 'strobe-cut', 'vinyl-spin',
  'tape-rewind', 'neon-trail', 'mirror-flip', 'prism-split', 'echo-ghost',
  'tempo-ramp', 'flash-burst', 'split-wipe', 'shutter',
  'scribble-wipe', 'inset-zoom', 'chalk-sketch', 'ink-splash',
  'halftone-dissolve', 'mirror-shard', 'film-strip',
  // Expansion batch 2026-12-29, in catalog order.
  'stretch-squeeze', 'roll', 'bounce-drop', 'swing', 'zoom-rotate',
  'tv-off', 'confetti-burst', 'bokeh-dissolve', 'smoke-dissolve',
  'ripple', 'fisheye-warp',
];
const EXPECTED_MASKED = [
  'occlusion-wipe', 'location-jump-cut',
  'outline-flash', 'hearts-burst', 'freeze-ghost', 'clone-split',
  'silhouette', 'neon-trace', 'spray-stencil', 'echo-step-print',
];
const EXPECTED_CREATIVE = [
  'outline-flash', 'hearts-burst', 'freeze-ghost', 'scribble-wipe',
  'clone-split', 'inset-zoom', 'silhouette', 'photo-polaroid',
  'photo-stamp', 'photo-stack', 'torn-paper', 'sticker-peel',
  'chalk-sketch', 'ink-splash', 'halftone-dissolve', 'neon-trace',
  'mirror-shard', 'film-strip', 'spray-stencil', 'echo-step-print',
];
// Exact nativeParams per creative kind, audited 2026-12-29
// against the TransitionCreative.swift param reads.
const EXPECTED_CREATIVE_NATIVE = {
  'outline-flash': ['flashes', 'glow', 'hue'],
  'hearts-burst': ['count', 'spread', 'hue'],
  'freeze-ghost': ['echoes', 'spacing', 'opacity'],
  'scribble-wipe': ['direction', 'strokes', 'roughness'],
  'clone-split': ['clones', 'spread', 'axis'],
  'inset-zoom': ['zoom', 'origin', 'borderWidth'],
  'silhouette': ['color', 'hold', 'feather'],
  'photo-polaroid': ['tilt', 'shadow', 'flash'],
  'photo-stamp': ['stamps', 'tilt', 'perforation'],
  'photo-stack': ['cards', 'fan', 'direction'],
  'torn-paper': ['direction', 'roughness', 'edgeWidth'],
  'sticker-peel': ['corner', 'curl', 'gloss'],
  'chalk-sketch': ['density', 'dust', 'invert'],
  'ink-splash': ['droplets', 'spread', 'hue'],
  'halftone-dissolve': ['dotSize', 'angle', 'contrast'],
  'neon-trace': ['hue', 'glow', 'trail'],
  'mirror-shard': ['shards', 'dispersion', 'rotation'],
  'film-strip': ['frames', 'direction', 'sprockets'],
  'spray-stencil': ['overspray', 'grain', 'hue'],
  'echo-step-print': ['steps', 'spacing', 'fade'],
};
const EXPECTED_EXPANSION = [
  'clock-wipe', 'blinds', 'checkerboard', 'heart-wipe',
  'star-wipe', 'diagonal-slide', 'stretch-squeeze', 'roll',
  'bounce-drop', 'swing', 'door-split', 'zoom-rotate', 'tv-off',
  'confetti-burst', 'bokeh-dissolve', 'smoke-dissolve', 'ripple',
  'fisheye-warp', 'cube-fold', 'gradient-blur-wipe',
];
// Exact generic param contract per expansion kind, audited
// against the TransitionCreative.swift 2026-12-29 kernels:
// each reads only a subset of count / spread / softness /
// direction (intensity rides the universal descriptor field).
// heart-wipe has no direction; diagonal-slide / roll /
// door-split / fisheye-warp / cube-fold / gradient-blur-wipe
// have no count.
const EXPECTED_EXPANSION_NATIVE = {
  'clock-wipe': ['direction', 'count', 'spread', 'softness'],
  blinds: ['direction', 'count', 'spread', 'softness'],
  checkerboard: ['direction', 'count', 'spread', 'softness'],
  'heart-wipe': ['count', 'spread', 'softness'],
  'star-wipe': ['direction', 'count', 'spread', 'softness'],
  'diagonal-slide': ['direction', 'spread', 'softness'],
  'stretch-squeeze': ['direction', 'count', 'spread', 'softness'],
  roll: ['direction', 'spread', 'softness'],
  'bounce-drop': ['direction', 'count', 'spread', 'softness'],
  swing: ['direction', 'count', 'spread', 'softness'],
  'door-split': ['direction', 'spread', 'softness'],
  'zoom-rotate': ['direction', 'count', 'spread', 'softness'],
  'tv-off': ['direction', 'count', 'spread', 'softness'],
  'confetti-burst': ['direction', 'count', 'spread', 'softness'],
  'bokeh-dissolve': ['direction', 'count', 'spread', 'softness'],
  'smoke-dissolve': ['direction', 'count', 'spread', 'softness'],
  ripple: ['direction', 'count', 'spread', 'softness'],
  'fisheye-warp': ['direction', 'spread', 'softness'],
  'cube-fold': ['direction', 'spread', 'softness'],
  'gradient-blur-wipe': ['direction', 'spread', 'softness'],
};

// ---------------------------------------------------------------------------
// Catalog completeness
// ---------------------------------------------------------------------------

test('catalog: 74 shipped entries (32 classic + 32 music + 10 masked)', () => {
  const byFamily = (family) => TRANSITION_CATALOG.filter((e) => e.family === family).map((e) => e.id);
  assert.deepEqual(byFamily('classic'), EXPECTED_CLASSIC);
  assert.deepEqual(byFamily('music'), EXPECTED_MUSIC);
  assert.deepEqual(byFamily('masked'), EXPECTED_MASKED);
  assert.deepEqual([...CREATIVE_TRANSITION_IDS], EXPECTED_CREATIVE);
  assert.deepEqual([...EXPANSION_TRANSITION_IDS], EXPECTED_EXPANSION);
  assert.equal(TRANSITION_CATALOG.length, 74);
  const ids = TRANSITION_CATALOG.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  assert.equal(TRANSITION_BY_ID.size, 74);
  for (const id of ids) assert.equal(getTransition(id).id, id);
  assert.throws(() => getTransition('nope'));
  assert.equal(isTransitionId('whip-pan'), true);
  assert.equal(isTransitionId('crossfade'), false, 'legacy kind is not a catalog id');
  assert.equal(isTransitionId(42), false);
});

test('catalog: every entry is complete and internally consistent', () => {
  for (const e of TRANSITION_CATALOG) {
    assert.ok(e.name.length > 0, `${e.id}: name`);
    assert.ok(e.blurb.length > 0, `${e.id}: blurb`);
    assert.ok(e.kernel.length > 0, `${e.id}: kernel`);
    assert.ok(['shipped', 'designed'].includes(e.kernelStatus), `${e.id}: kernelStatus`);
    assert.ok(['blend', 'affine', 'warp', 'multi-sample', 'mask'].includes(e.gpuTier), `${e.id}: gpuTier`);
    assert.ok(
      e.minDurationFrames <= e.defaultDurationFrames &&
        e.defaultDurationFrames <= e.maxDurationFrames,
      `${e.id}: min <= default <= max duration`,
    );
    assert.ok(e.minDurationFrames >= CATALOG_MIN, `${e.id}: min within global floor`);
    assert.ok(e.maxDurationFrames <= CATALOG_MAX, `${e.id}: max within global ceiling`);
    assert.ok(
      ['linear', 'ease-in', 'ease-out', 'ease-in-out', 'snap'].includes(e.easing),
      `${e.id}: easing`,
    );
    assert.ok(['both', 'out', 'in', 'none'].includes(e.handleNeed), `${e.id}: handleNeed`);
    assert.ok(
      ['none', 'either', 'both', 'incoming', 'outgoing'].includes(e.maskNeed),
      `${e.id}: maskNeed`,
    );
    // Background modes: non-empty, all legal, default is supported,
    // with-clip (the universal degradation target) always available.
    assert.ok(e.backgroundModes.length > 0, `${e.id}: backgroundModes`);
    for (const mode of e.backgroundModes) {
      assert.ok(TRANSITION_BACKGROUND_MODES.includes(mode), `${e.id}: mode ${mode} legal`);
    }
    assert.ok(e.backgroundModes.includes('with-clip'), `${e.id}: with-clip always honoured`);
    assert.ok(
      e.backgroundModes.includes(e.defaultBackgroundMode),
      `${e.id}: default mode is supported`,
    );
    // Fallback exists, is a different entry, and is itself resolvable.
    assert.ok(isTransitionId(e.fallbackId), `${e.id}: fallback exists`);
    assert.notEqual(e.fallbackId, e.id, `${e.id}: fallback is not itself`);
    // Params: unique keys, legal defaults, at most 3 primary (spec §10).
    const keys = e.params.map((p) => p.key);
    assert.equal(new Set(keys).size, keys.length, `${e.id}: param keys unique`);
    assert.ok(e.params.filter((p) => p.primary).length <= 3, `${e.id}: <=3 primary params`);
    for (const p of e.params) {
      if (p.kind === 'number') {
        assert.ok(p.min <= p.default && p.default <= p.max, `${e.id}.${p.key}: default in range`);
        assert.ok(p.step > 0, `${e.id}.${p.key}: step positive`);
      } else if (p.kind === 'enum') {
        assert.ok(p.options.includes(p.default), `${e.id}.${p.key}: default is an option`);
      } else {
        assert.equal(typeof p.default, 'boolean', `${e.id}.${p.key}: boolean default`);
      }
    }
  }
});

test('catalog: all 74 shipped (kernel+routing audited); legacy kinds alias', () => {
  // Audits: 2026-12-24/26 core 15 + occlusion/location +
  // flash-burst/split-wipe in Transitions.swift, creative 15 in
  // TransitionCreative.swift, all routed via
  // transitionInStyleKind. 2026-12-29: the 20 creative kinds
  // flipped designed → shipped (kernels + routes audited,
  // nativeParams below) and the 20 expansion kinds landed
  // shipped. Status must stay truthful: a kind without a
  // routed kernel flips to 'designed' and these counts change
  // with it.
  const shipped = TRANSITION_CATALOG.filter((e) => e.kernelStatus === 'shipped').map((e) => e.id);
  assert.equal(shipped.length, 74);
  assert.deepEqual([...SHIPPED_TRANSITION_IDS].sort(), [...shipped].sort());
  assert.deepEqual([...DESIGNED_TRANSITION_IDS], []);
  for (const e of TRANSITION_CATALOG) {
    assert.equal(isTransitionShipped(e.id), e.kernelStatus === 'shipped', e.id);
  }
  const flash = getTransition('flash-burst');
  assert.equal(flash.kernel, 'strobe');
  assert.equal(flash.fallbackId, 'strobe-cut');
  assert.equal(flash.handleNeed, 'none');
  assert.equal(flash.peaksAtBoundary, true);
  assert.deepEqual(flash.params.map((p) => [p.key, p.default]), [
    ['flashes', 1], ['duty', 0.45], ['invert', false],
  ], 'one white burst by default (strobe params verbatim)');
  assert.equal(transitionStatusNote(flash), undefined);
  const split = getTransition('split-wipe');
  assert.equal(split.kernel, 'mask-wipe');
  assert.equal(split.fallbackId, 'wipe');
  assert.deepEqual(split.nativeParams, ['direction', 'angle', 'softness', 'border']);
  assert.ok(split.params.find((p) => p.key === 'border').default > 0, 'bright seam');
  assert.equal(transitionStatusNote(split), undefined);
  // nativeParams: every listed key is a real catalog param, and
  // the inert remainder is exactly the disclosed set.
  for (const e of TRANSITION_CATALOG) {
    const keys = e.params.map((param) => param.key);
    for (const key of e.nativeParams) {
      assert.ok(keys.includes(key), `${e.id}: nativeParams ${key} is a catalog param`);
    }
  }
  const inert = Object.fromEntries(
    TRANSITION_CATALOG.filter(
      (e) => e.kernelStatus === 'shipped' && inertTransitionParams(e).length > 0,
    ).map((e) => [e.id, inertTransitionParams(e)]),
  );
  assert.deepEqual(inert, {
    'lyric-swipe': ['followLyric'],
    'location-jump-cut': ['holdPerson'],
  });
  // Creative kinds (shipped 2026-12-29): nativeParams is exactly
  // the audited Swift read set, so no catalog param is inert and
  // no PREVIEW note remains — masked kinds disclose only their
  // whole-frame degradation via renderNote.
  for (const id of EXPECTED_CREATIVE) {
    const def = getTransition(id);
    assert.equal(def.kernelStatus, 'shipped', id);
    assert.deepEqual(def.nativeParams, EXPECTED_CREATIVE_NATIVE[id], `${id}: nativeParams audited`);
    assert.deepEqual(inertTransitionParams(def), [], `${id}: no inert params`);
    assert.ok(isTransitionShipped(def.fallbackId), `${id}: fallback shipped`);
    assert.equal(transitionStatusNote(def), def.renderNote, `${id}: no PREVIEW note`);
    assert.ok(def.params.length >= 2, `${id}: param contract present`);
  }
  // Expansion kinds (2026-12-29): shipped, catalog params +
  // nativeParams are exactly the generic count / spread /
  // softness / direction subset the Swift kernel reads (no
  // per-kind key names, no catalog intensity), fallback
  // shipped, no PREVIEW note.
  for (const id of EXPECTED_EXPANSION) {
    const def = getTransition(id);
    assert.equal(def.kernelStatus, 'shipped', id);
    assert.deepEqual(def.nativeParams, EXPECTED_EXPANSION_NATIVE[id], `${id}: nativeParams audited`);
    assert.deepEqual(
      def.params.map((param) => param.key),
      EXPECTED_EXPANSION_NATIVE[id],
      `${id}: catalog params are the generic contract`,
    );
    for (const param of def.params) {
      assert.ok(
        ['count', 'spread', 'softness', 'direction'].includes(param.key),
        `${id}: ${param.key} is a generic key`,
      );
      if (param.key === 'spread' || param.key === 'softness') {
        assert.deepEqual([param.min, param.max], [0, 1], `${id}.${param.key}: 0..1`);
      }
    }
    assert.deepEqual(inertTransitionParams(def), [], `${id}: no inert params`);
    assert.ok(isTransitionShipped(def.fallbackId), `${id}: fallback shipped`);
    assert.equal(transitionStatusNote(def), def.renderNote, `${id}: no PREVIEW note`);
    assert.ok(def.params.length >= 2, `${id}: param contract present`);
  }
  // Direction vocabularies match what each kernel branches on:
  // non-travel enums reach the kernel verbatim, travel kinds
  // use the universal left/right/up/down control, and
  // confetti defaults to a centre burst.
  const directionOf = (id) => getTransition(id).params.find((param) => param.key === 'direction');
  assert.deepEqual(directionOf('clock-wipe').options, ['clockwise', 'counter']);
  assert.equal(directionOf('clock-wipe').default, 'clockwise');
  assert.deepEqual(directionOf('blinds').options, ['horizontal', 'vertical']);
  assert.deepEqual(directionOf('tv-off').options, ['horizontal', 'vertical']);
  assert.deepEqual(directionOf('confetti-burst').options, ['center', 'left', 'right', 'up', 'down']);
  assert.equal(directionOf('confetti-burst').default, 'center');
  assert.equal(directionOf('heart-wipe'), undefined, 'heart-wipe reads no direction');
  for (const id of ['checkerboard', 'star-wipe', 'diagonal-slide', 'stretch-squeeze',
    'roll', 'bounce-drop', 'swing', 'door-split', 'zoom-rotate', 'bokeh-dissolve',
    'smoke-dissolve', 'ripple', 'fisheye-warp', 'cube-fold', 'gradient-blur-wipe']) {
    assert.deepEqual(directionOf(id).options, ['left', 'right', 'up', 'down'], `${id}: travel direction`);
    assert.equal(directionOf(id).default, 'left', `${id}: universal default`);
  }
  // Count defaults/ranges are the kernels' own clamp + default
  // (spot-check the kinds whose count is not a plain tally).
  const countOf = (id) => getTransition(id).params.find((param) => param.key === 'count');
  assert.deepEqual(
    [countOf('clock-wipe').label, countOf('clock-wipe').min, countOf('clock-wipe').max, countOf('clock-wipe').default],
    ['Dial ticks', 0, 24, 12],
  );
  assert.deepEqual(
    [countOf('confetti-burst').min, countOf('confetti-burst').max, countOf('confetti-burst').default],
    [20, 220, 90],
  );
  assert.deepEqual(
    [countOf('tv-off').min, countOf('tv-off').max, countOf('tv-off').default],
    [8, 80, 40],
  );
  for (const id of ['diagonal-slide', 'roll', 'door-split', 'fisheye-warp', 'cube-fold', 'gradient-blur-wipe']) {
    assert.equal(countOf(id), undefined, `${id}: kernel reads no count`);
  }
  // Conditional kinds disclose; plain kinds need no note.
  assert.match(transitionStatusNote(getTransition('occlusion-wipe')), /person/);
  assert.match(transitionStatusNote(getTransition('location-jump-cut')), /background/);
  assert.equal(transitionStatusNote(getTransition('wipe')), undefined);
  // Scored-Auto eligibility is the shipped set (crossfade
  // spelling) — all 74 kinds since 2026-12-29; the
  // per-boundary rotation is a shipped subset.
  assert.equal(AUTO_DEFAULT_KINDS.length, 74);
  for (const id of [...EXPECTED_CREATIVE, ...EXPECTED_EXPANSION]) {
    assert.ok(AUTO_DEFAULT_KINDS.includes(id), `${id} scorer-eligible`);
  }
  assert.ok(AUTO_DEFAULT_KINDS.includes('crossfade'));
  assert.ok(!AUTO_DEFAULT_KINDS.includes('cross-dissolve'));
  for (const kind of AUTO_ROTATION_KINDS) assert.ok(isTransitionShipped(kind), kind);
  assert.deepEqual(LEGACY_TRANSITION_ALIASES, { dip: 'dip', crossfade: 'cross-dissolve' });
  assert.equal(transitionIdForStoredKind('dip'), 'dip');
  assert.equal(transitionIdForStoredKind('crossfade'), 'cross-dissolve');
  assert.equal(transitionIdForStoredKind('whip-pan'), 'whip-pan');
  assert.equal(transitionIdForStoredKind('wipe-left'), undefined);
  assert.equal(transitionIdForStoredKind(undefined), undefined);
  assert.equal(transitionIdForStoredKind(null), undefined);
});

test('catalog: masked-native entries carry their mask/background contract', () => {
  const occlusion = getTransition('occlusion-wipe');
  assert.equal(occlusion.maskNeed, 'either');
  assert.equal(occlusion.defaultBackgroundMode, 'continuity');
  assert.equal(occlusion.fallbackId, 'wipe');
  const jump = getTransition('location-jump-cut');
  assert.equal(jump.maskNeed, 'both');
  assert.equal(jump.defaultBackgroundMode, 'background-cut');
  assert.equal(jump.handleNeed, 'none');
  assert.equal(jump.peaksAtBoundary, true);
  // Full-frame warps may not run on a person layer alone (spec §6.2):
  // they honour only with-clip + continuity.
  for (const id of ['kaleidoscope', 'morph-warp', 'swirl', 'page-curl', 'film-burn',
    'light-leak', 'vinyl-spin', 'neon-trail', 'mirror-flip', 'prism-split']) {
    assert.deepEqual(
      [...getTransition(id).backgroundModes].sort(),
      ['continuity', 'with-clip'],
      `${id}: frame-only background modes`,
    );
  }
});

test('creative batch: mask/background contract, resolve + per-cut override sanitize', () => {
  // Masked creative kinds read the person on either side and
  // default to continuity; frame-graphic kinds are frame-only.
  for (const id of ['outline-flash', 'hearts-burst', 'freeze-ghost', 'clone-split',
    'silhouette', 'neon-trace', 'spray-stencil', 'echo-step-print']) {
    const def = getTransition(id);
    assert.equal(def.family, 'masked', id);
    assert.equal(def.maskNeed, 'either', id);
    assert.equal(def.gpuTier, 'mask', id);
    assert.equal(def.defaultBackgroundMode, 'continuity', id);
    assert.match(def.renderNote, /person/, `${id}: no-person degradation disclosed`);
  }
  for (const id of ['scribble-wipe', 'photo-polaroid', 'photo-stamp', 'photo-stack',
    'torn-paper', 'sticker-peel', 'chalk-sketch', 'ink-splash',
    'halftone-dissolve', 'mirror-shard', 'film-strip']) {
    assert.deepEqual(
      [...getTransition(id).backgroundModes].sort(),
      ['continuity', 'with-clip'],
      `${id}: frame-only background modes`,
    );
    assert.equal(getTransition(id).maskNeed, 'none', id);
  }
  assert.equal(getTransition('inset-zoom').maskNeed, 'none');
  // Every creative kind resolves deterministically with complete
  // default params, and a stored per-cut override (non-default
  // param + locked) sanitises through the existing EDL mechanism
  // exactly like a shipped kind — sparse, clamped, locked kept.
  for (const id of EXPECTED_CREATIVE) {
    const def = getTransition(id);
    const a = resolveTransition({ kind: id, durationFrames: def.defaultDurationFrames, seed: 7 });
    const b = resolveTransition({ kind: id, durationFrames: def.defaultDurationFrames, seed: 7 });
    assert.deepEqual(a, b, `${id}: deterministic resolve`);
    assert.equal(a.seed, 7, id);
    const numeric = def.params.find((param) => param.kind === 'number');
    const stored = sanitizeTransitionIn({
      kind: id,
      durationFrames: def.defaultDurationFrames,
      params: { [numeric.key]: numeric.max + 100 },
      locked: true,
    });
    assert.equal(stored.kind, id, `${id}: override kind kept`);
    assert.equal(stored.locked, true, `${id}: override lock kept`);
    assert.deepEqual(
      stored.params,
      numeric.max === numeric.default ? undefined : { [numeric.key]: numeric.max },
      `${id}: override param clamped sparse`,
    );
    // Default-valued params drop back to sparse (no override noise).
    const plain = sanitizeTransitionIn({ kind: id, durationFrames: def.defaultDurationFrames });
    assert.deepEqual(plain, { kind: id, durationFrames: def.defaultDurationFrames }, id);
  }
});

// ---------------------------------------------------------------------------
// Progress params at 0 / 0.5 / 1 — deterministic frame QA
// ---------------------------------------------------------------------------

const EASED_AT_HALF = {
  linear: 0.5,
  'ease-in': 0.125,
  'ease-out': 0.875,
  'ease-in-out': 0.5,
  snap: 0.5,
};

test('progress: easing endpoints are identity and midpoint is exact, every entry', () => {
  for (const e of TRANSITION_CATALOG) {
    assert.equal(applyEasing(e.easing, 0), 0, `${e.id}: eased(0) = 0 (pure outgoing)`);
    assert.equal(applyEasing(e.easing, 1), 1, `${e.id}: eased(1) = 1 (pure incoming)`);
    assert.ok(
      Math.abs(applyEasing(e.easing, 0.5) - EASED_AT_HALF[e.easing]) < 1e-12,
      `${e.id}: eased(0.5) = ${EASED_AT_HALF[e.easing]}`,
    );
    // Out-of-range progress clamps, never extrapolates past identity.
    assert.equal(applyEasing(e.easing, -0.5), 0, `${e.id}: clamps below 0`);
    assert.equal(applyEasing(e.easing, 1.5), 1, `${e.id}: clamps above 1`);
  }
});

test('progress: envelope is 0 at both ends and peaks exactly on the boundary', () => {
  assert.equal(transitionEnvelope(0), 0);
  assert.equal(transitionEnvelope(1), 0);
  assert.ok(Math.abs(transitionEnvelope(0.5) - 1) < 1e-12);
  assert.ok(Math.abs(transitionEnvelope(0.25) - Math.SQRT1_2) < 1e-12);
  assert.equal(transitionEnvelope(-1), 0);
  assert.equal(transitionEnvelope(2), 0);
  // Peak-at-boundary entries are exactly the ones whose effect must
  // read on the boundary frame (spec §2.1).
  const peaking = TRANSITION_CATALOG.filter((e) => e.peaksAtBoundary).map((e) => e.id);
  for (const id of ['dip', 'whip-pan', 'beat-drop-zoom', 'strobe-cut', 'location-jump-cut']) {
    assert.ok(peaking.includes(id), `${id} peaks at boundary`);
  }
  for (const id of ['cross-dissolve', 'slide', 'push', 'wipe', 'occlusion-wipe']) {
    assert.ok(!peaking.includes(id), `${id} does not peak at boundary`);
  }
});

test('progress: frame sampling is half-open — no bleed before/after the window', () => {
  const B = 100;
  const h = 6; // 12-frame window [94, 106)
  assert.equal(transitionProgressAtFrame(B - h - 1, B, h), null, 'frame before window: pure outgoing');
  assert.equal(transitionProgressAtFrame(B - h, B, h), 0, 'window start: progress 0');
  assert.equal(transitionProgressAtFrame(B, B, h), 0.5, 'boundary frame: progress 0.5');
  assert.equal(transitionProgressAtFrame(B + h - 1, B, h), 11 / 12, 'last window frame');
  assert.equal(transitionProgressAtFrame(B + h, B, h), null, 'window end: pure incoming');
  assert.equal(transitionProgressAtFrame(B + h + 50, B, h), null);
  // Degenerate halves produce no window at all (hard cut).
  assert.equal(transitionProgressAtFrame(B, B, 0), null);
  assert.equal(transitionProgressAtFrame(B, B, -3), null);
  // Minimum window (half = 1): two frames, boundary is the second.
  assert.equal(transitionProgressAtFrame(B - 1, B, 1), 0);
  assert.equal(transitionProgressAtFrame(B, B, 1), 0.5);
  assert.equal(transitionProgressAtFrame(B + 1, B, 1), null);
});

test('progress: no flicker — easing monotonic, envelope single-peaked, bounded frame steps', () => {
  for (const e of TRANSITION_CATALOG) {
    let prev = -Infinity;
    for (let i = 0; i <= 100; i += 1) {
      const v = applyEasing(e.easing, i / 100);
      assert.ok(v >= prev, `${e.id}: easing never reverses (flicker) at p=${i / 100}`);
      assert.ok(v >= 0 && v <= 1, `${e.id}: easing stays in [0,1]`);
      prev = v;
    }
    // Adjacent-frame eased step at the entry's default width is
    // bounded by the easing's peak derivative (snap is deliberately
    // steep through the middle: derivative 5 at p=0.5, gentle ends).
    const peakDerivative = {
      linear: 1, 'ease-in': 3, 'ease-out': 3, 'ease-in-out': 3, snap: 5,
    }[e.easing];
    const half = Math.max(1, Math.floor(e.defaultDurationFrames / 2));
    const bound = peakDerivative / (2 * half) + 1e-9;
    let prevFrame = applyEasing(e.easing, 0);
    for (let f = 1; f < 2 * half; f += 1) {
      const v = applyEasing(e.easing, f / (2 * half));
      assert.ok(v - prevFrame <= bound, `${e.id}: frame step ${v - prevFrame} <= ${bound}`);
      prevFrame = v;
    }
  }
  // Envelope rises to one peak then falls — never double-peaks.
  let prev = -Infinity;
  for (let i = 0; i <= 50; i += 1) {
    const v = transitionEnvelope(i / 100);
    assert.ok(v >= prev, 'envelope rises to the boundary');
    prev = v;
  }
  for (let i = 51; i <= 100; i += 1) {
    const v = transitionEnvelope(i / 100);
    assert.ok(v <= prev, 'envelope falls after the boundary');
    prev = v;
  }
});

test('progress: resolved defaults are complete params at 0 / 0.5 / 1 showcase points', () => {
  for (const e of TRANSITION_CATALOG) {
    const resolved = resolveTransition({ kind: e.id, durationFrames: e.defaultDurationFrames });
    assert.ok(resolved, `${e.id} resolves`);
    assert.equal(resolved.id, e.id);
    assert.equal(resolved.durationFrames, e.defaultDurationFrames);
    assert.equal(resolved.halfFrames, Math.floor(e.defaultDurationFrames / 2));
    assert.equal(resolved.easing, e.easing);
    assert.equal(resolved.kernel, e.kernel);
    assert.equal(resolved.backgroundMode, e.defaultBackgroundMode);
    assert.deepEqual(
      Object.keys(resolved.params).sort(),
      e.params.map((p) => p.key).sort(),
      `${e.id}: every param present, no extras`,
    );
    for (const p of e.params) assert.deepEqual(resolved.params[p.key], p.default);
    // The three showcase frames, through the real frame sampler:
    const B = 200;
    const h = resolved.halfFrames;
    assert.equal(transitionProgressAtFrame(B - h, B, h), 0, `${e.id} @0`);
    assert.equal(transitionProgressAtFrame(B, B, h), 0.5, `${e.id} @0.5 (boundary)`);
    assert.equal(transitionProgressAtFrame(B + h, B, h), null, `${e.id} @1 is pure incoming`);
    assert.equal(applyEasing(resolved.easing, 1), 1, `${e.id} eased @1`);
  }
});

// ---------------------------------------------------------------------------
// Duration clamp + param sanitisation
// ---------------------------------------------------------------------------

test('duration clamp: every entry clamps to its range inside the global [2, 90]', () => {
  for (const e of TRANSITION_CATALOG) {
    assert.equal(
      resolveTransition({ kind: e.id, durationFrames: 0 }).durationFrames,
      Math.max(CATALOG_MIN, e.minDurationFrames),
      `${e.id}: 0 clamps up to min`,
    );
    assert.equal(
      resolveTransition({ kind: e.id, durationFrames: 9999 }).durationFrames,
      Math.min(CATALOG_MAX, e.maxDurationFrames),
      `${e.id}: huge clamps down to max`,
    );
    assert.equal(
      resolveTransition({ kind: e.id, durationFrames: NaN }).durationFrames,
      e.defaultDurationFrames,
      `${e.id}: NaN falls back to default`,
    );
    assert.equal(
      resolveTransition({ kind: e.id, durationFrames: e.defaultDurationFrames + 0.4 }).durationFrames,
      e.defaultDurationFrames,
      `${e.id}: fractional rounds`,
    );
    const r = resolveTransition({ kind: e.id, durationFrames: e.defaultDurationFrames });
    assert.equal(r.halfFrames, Math.floor(r.durationFrames / 2), `${e.id}: half = floor(width/2)`);
  }
  // Unknown kinds drop the transition (hard cut), never throw.
  assert.equal(resolveTransition(undefined), undefined);
  assert.equal(resolveTransition({ kind: 'wipe-left', durationFrames: 12 }), undefined);
  assert.equal(resolveTransition({ kind: undefined, durationFrames: 12 }), undefined);
  // Legacy stored widths (4–90) survive unchanged.
  assert.equal(resolveTransition({ kind: 'crossfade', durationFrames: 30 }).id, 'cross-dissolve');
  assert.equal(resolveTransition({ kind: 'crossfade', durationFrames: 30 }).durationFrames, 30);
  assert.equal(resolveTransition({ kind: 'dip', durationFrames: 4 }).durationFrames, 4);
});

test('param sanitisation: clamps numbers, defaults bad enums/bools, drops unknown keys', () => {
  const whip = getTransition('whip-pan');
  const out = sanitizeTransitionParams(whip, {
    direction: 'sideways', // invalid enum -> default
    blur: 5, // above max -> clamp
    overshoot: -1, // below min -> clamp
    bogusKey: 123, // unknown -> dropped
  });
  assert.deepEqual(out, { direction: 'left', blur: 1, overshoot: 0 });
  const iris = getTransition('iris');
  assert.deepEqual(
    sanitizeTransitionParams(iris, { shape: 'diamond', invert: 'yes', softness: NaN }),
    { shape: 'diamond', softness: 0.1, invert: false },
  );
  assert.deepEqual(sanitizeTransitionParams(whip, undefined), {
    direction: 'left', blur: 0.8, overshoot: 0.06,
  });
  // Background mode in stored form: honoured if supported, else default.
  assert.equal(
    resolveTransition({ kind: 'dip', durationFrames: 12, backgroundMode: 'continuity' }).backgroundMode,
    'continuity',
  );
  assert.equal(
    resolveTransition({ kind: 'kaleidoscope', durationFrames: 24, backgroundMode: 'person-only' })
      .backgroundMode,
    'with-clip',
    'unsupported stored mode falls back to the entry default',
  );
  // Seed: normalised, stable, never re-rolled.
  assert.equal(resolveTransition({ kind: 'glitch', durationFrames: 9, seed: -42 }).seed, 42);
  assert.equal(resolveTransition({ kind: 'glitch', durationFrames: 9, seed: NaN }).seed, 0);
  assert.equal(transitionSeedForBoundary('seg-3', 450), transitionSeedForBoundary('seg-3', 450));
  assert.notEqual(transitionSeedForBoundary('seg-3', 450), transitionSeedForBoundary('seg-4', 450));
  assert.notEqual(transitionSeedForBoundary('seg-3', 450), transitionSeedForBoundary('seg-3', 451));
});

// ---------------------------------------------------------------------------
// Handle clamping
// ---------------------------------------------------------------------------

test('handle clamp: half never exceeds neighbours or the handles the kernel consumes', () => {
  const budget = (over) => ({
    durationFrames: 30, prevSegmentFrames: 90, nextSegmentFrames: 90, ...over,
  });
  const both = getTransition('cross-dissolve'); // handleNeed both
  assert.equal(effectiveTransitionHalfFrames(both, budget({})), 15);
  assert.equal(effectiveTransitionHalfFrames(both, budget({ prevSegmentFrames: 10 })), 10);
  assert.equal(effectiveTransitionHalfFrames(both, budget({ nextSegmentFrames: 7 })), 7);
  assert.equal(effectiveTransitionHalfFrames(both, budget({ outHandleFrames: 4 })), 4);
  assert.equal(effectiveTransitionHalfFrames(both, budget({ inHandleFrames: 3 })), 3);
  assert.equal(
    effectiveTransitionHalfFrames(both, budget({ outHandleFrames: 0, inHandleFrames: 0 })),
    0,
    'no handles at all: window dies, boundary hard-cuts',
  );
  // One-sided kernels ignore the other side's handle.
  const slide = getTransition('slide'); // handleNeed in
  assert.equal(effectiveTransitionHalfFrames(slide, budget({ outHandleFrames: 0 })), 15);
  assert.equal(effectiveTransitionHalfFrames(slide, budget({ inHandleFrames: 5 })), 5);
  // No-handle kernels never shrink for handles (dip/strobe/location jump).
  for (const id of ['dip', 'strobe-cut', 'location-jump-cut']) {
    assert.equal(
      effectiveTransitionHalfFrames(getTransition(id), budget({ outHandleFrames: 0, inHandleFrames: 0 })),
      15,
      `${id}: handle-free`,
    );
  }
  // Speed division is the caller's budget conversion (spec §4): a
  // 60-source-frame pre-roll at 2x is 30 timeline frames; at 0.25x
  // it is 240. The clamp consumes timeline frames either way.
  assert.equal(effectiveTransitionHalfFrames(both, budget({ inHandleFrames: 60 / 2 })), 15);
  assert.equal(effectiveTransitionHalfFrames(both, budget({ durationFrames: 90, inHandleFrames: 60 / 2 })), 30);
  // Sliver neighbours kill the window rather than freezing a frame.
  assert.equal(effectiveTransitionHalfFrames(both, budget({ prevSegmentFrames: 0 })), 0);
});

// ---------------------------------------------------------------------------
// Total-length invariant + boundary hygiene on a real EDL
// ---------------------------------------------------------------------------

function makeEdl(partials) {
  return layoutSegments(partials, {
    ...emptyEdl(FPS),
    audio: { uri: 'file:///track.mp3', regionStartFrame: 300, volume: 1 },
  });
}

function timelineShape(edl) {
  return {
    totalFrames: edl.totalFrames,
    audio: edl.audio,
    segments: edl.segments.map((s) => ({
      id: s.id,
      takeId: s.takeId,
      timelineStartFrame: s.timelineStartFrame,
      sourceStartFrame: s.sourceStartFrame,
      durationFrames: s.durationFrames,
      speed: s.speed,
    })),
  };
}

test('total length invariant: manual transitions never move starts, total, or song', () => {
  const plain = makeEdl([
    { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 90 },
    { id: 'b', takeId: 'mid', sourceStartFrame: 90, durationFrames: 60 },
    { id: 'c', takeId: 'wild', sourceStartFrame: 150, durationFrames: 90 },
  ]);
  const withTransitions = makeEdl([
    { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 90 },
    { id: 'b', takeId: 'mid', sourceStartFrame: 90, durationFrames: 60, transitionIn: { kind: 'dip', durationFrames: 30 } },
    { id: 'c', takeId: 'wild', sourceStartFrame: 150, durationFrames: 90, transitionIn: { kind: 'crossfade', durationFrames: 30 } },
  ]);
  assert.deepEqual(timelineShape(withTransitions), timelineShape(plain));
  assert.equal(withTransitions.totalFrames, 240);
  // Windows sit inside the cut and never overlap each other.
  const windows = transitionWindows(withTransitions);
  assert.equal(windows.length, 2);
  for (const w of windows) {
    assert.ok(w.boundaryFrame - w.halfFrames >= 0);
    assert.ok(w.boundaryFrame + w.halfFrames <= withTransitions.totalFrames);
  }
  assert.ok(
    windows[0].boundaryFrame + windows[0].halfFrames <=
      windows[1].boundaryFrame - windows[1].halfFrames,
    'adjacent windows never share a frame',
  );
  // Request durations/song identical with and without transitions.
  const reqPlain = edlToCompositeRequest(plain, () => 'file:///take.mp4');
  const reqTrans = edlToCompositeRequest(withTransitions, () => 'file:///take.mp4');
  assert.deepEqual(reqTrans.clips.map((c) => c.durationSeconds), reqPlain.clips.map((c) => c.durationSeconds));
  assert.equal(reqTrans.audioStartSeconds, reqPlain.audioStartSeconds);
  assert.equal(reqTrans.clips[1].transitionInKind, 'dip');
  assert.equal(reqTrans.clips[1].transitionInStyleKind, 'dip');
  assert.equal(reqTrans.clips[2].transitionInKind, 'crossfade');
  assert.equal(reqTrans.clips[2].transitionInStyleKind, 'cross-dissolve');
});

test('boundary hygiene: short middle cut clamps both windows, no frame in two transitions', () => {
  const edl = makeEdl([
    { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 90 },
    { id: 'b', takeId: 'mid', sourceStartFrame: 90, durationFrames: 10, transitionIn: { kind: 'dip', durationFrames: 30 } },
    { id: 'c', takeId: 'wild', sourceStartFrame: 100, durationFrames: 90, transitionIn: { kind: 'crossfade', durationFrames: 30 } },
  ]);
  const windows = transitionWindows(edl);
  assert.equal(edl.totalFrames, 190, 'total unchanged by clamping');
  assert.equal(windows.length, 2);
  const covered = new Set();
  for (const w of windows) {
    for (let f = w.boundaryFrame - w.halfFrames; f < w.boundaryFrame + w.halfFrames; f += 1) {
      assert.ok(!covered.has(f), `frame ${f} is in two windows`);
      covered.add(f);
      assert.notEqual(transitionProgressAtFrame(f, w.boundaryFrame, w.halfFrames), null);
    }
    // Frames just outside are pure hard-cut footage.
    assert.equal(transitionProgressAtFrame(w.boundaryFrame - w.halfFrames - 1, w.boundaryFrame, w.halfFrames), null);
    assert.equal(transitionProgressAtFrame(w.boundaryFrame + w.halfFrames, w.boundaryFrame, w.halfFrames), null);
  }
});

// ---------------------------------------------------------------------------
// Auto mode determinism
// ---------------------------------------------------------------------------

function autoFixtureEdl() {
  // 8 cuts of 2s, alternating takes, boundaries every 60 frames
  // (120 BPM beat = 15 frames, so every boundary is a downbeat).
  return makeEdl(
    Array.from({ length: 8 }, (_, i) => ({
      id: `seg-${i}`,
      takeId: i % 2 === 0 ? 'calm' : 'wild',
      sourceStartFrame: i * 60,
      durationFrames: 60,
    })),
  );
}

test('auto: same seed + same EDL produces the identical plan, every time', () => {
  const edl = autoFixtureEdl();
  const options = { seed: 42, bpm: 120, intensity: 0.8 };
  const first = planAutoTransitions(edl, options);
  for (let run = 0; run < 5; run += 1) {
    assert.deepEqual(planAutoTransitions(edl, options), first, `run ${run} identical`);
  }
  const appliedA = applyAutoTransitions(edl, options);
  const appliedB = applyAutoTransitions(edl, options);
  assert.equal(JSON.stringify(appliedA), JSON.stringify(appliedB), 'applied EDL byte-identical');
  // Input is not mutated.
  assert.ok(edl.segments.every((s) => s.transitionIn === undefined));
});

test('auto: total length, starts, sources and song are untouched; only transitionIn changes', () => {
  const edl = autoFixtureEdl();
  const { edl: out, decisions } = applyAutoTransitions(edl, { seed: 7, bpm: 120, intensity: 1 });
  assert.deepEqual(timelineShape(out), timelineShape(edl));
  assert.equal(out.segments[0].transitionIn, undefined, 'first segment has no entry boundary');
  assert.equal(decisions.length, edl.segments.length - 1);
  for (const d of decisions) {
    assert.ok(
      ['none', 'dip', 'crossfade', 'slide', 'push', 'whip-pan', 'zoom-blur', 'spin', 'glitch', 'film-burn', 'echo-ghost'].includes(d.kind),
      `auto pick ${d.kind} is a shipped scored kind`,
    );
    assert.equal(d.boundaryFrame, edl.segments[d.segmentIndex].timelineStartFrame);
    if (d.kind === 'none') {
      assert.equal(d.durationFrames, 0);
      assert.equal(out.segments[d.segmentIndex].transitionIn, undefined);
    } else {
      assert.ok(d.durationFrames >= AUTO_MIN_DURATION_FRAMES);
      assert.ok(d.durationFrames <= AUTO_MAX_DURATION_FRAMES);
      assert.equal(d.durationFrames % 2, 0, 'even width: symmetric window');
      assert.equal(d.startFrame, d.boundaryFrame - d.durationFrames / 2);
      assert.equal(d.endFrame, d.boundaryFrame + d.durationFrames / 2);
      assert.equal(d.beatAlignedStart, true, 'auto starts land on the beat grid');
      assert.equal(out.segments[d.segmentIndex].transitionIn.kind, d.kind);
      assert.equal(out.segments[d.segmentIndex].transitionIn.durationFrames, d.durationFrames);
    }
  }
  // Effective windows equal the planned windows and never overlap.
  const windows = transitionWindows(out);
  const planned = decisions.filter((d) => d.kind !== 'none');
  assert.equal(windows.length, planned.length);
  windows.forEach((w, i) => {
    assert.equal(w.halfFrames, planned[i].durationFrames / 2);
    if (i > 0) {
      assert.ok(
        windows[i - 1].boundaryFrame + windows[i - 1].halfFrames <=
          w.boundaryFrame - w.halfFrames,
        'auto windows never overlap',
      );
    }
  });
});

test('auto: continuity vs jump-cut — seamless same take never transitions, jump cut may mask', () => {
  // Same take, source runs straight through: no visible cut exists.
  const seamless = makeEdl([
    { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 120 },
    { id: 'b', takeId: 'calm', sourceStartFrame: 120, durationFrames: 120 },
  ]);
  const [seamlessDecision] = planAutoTransitions(seamless, { seed: 1, intensity: 1 });
  assert.equal(seamlessDecision.seamlessSameTake, true);
  assert.equal(seamlessDecision.takeChanged, false);
  assert.equal(seamlessDecision.kind, 'none', 'continuity: auto invents no cut');
  assert.ok(seamlessDecision.reasons.includes('seamless-same-take'));

  // Same take, source jumps: a jump cut. Auto may mask it, but only
  // with a short crossfade-class decision, never a structural dip
  // forced by continuity logic — and the classification is reported.
  const jump = makeEdl([
    { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 120 },
    { id: 'b', takeId: 'calm', sourceStartFrame: 600, durationFrames: 120 },
  ]);
  const [jumpDecision] = planAutoTransitions(jump, { seed: 1, intensity: 1 });
  assert.equal(jumpDecision.seamlessSameTake, false);
  assert.equal(jumpDecision.takeChanged, false);
  assert.ok(jumpDecision.reasons.includes('same-take-jump') || jumpDecision.kind === 'none');

  // Different take: take-change boundary.
  const change = makeEdl([
    { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 120 },
    { id: 'b', takeId: 'wild', sourceStartFrame: 120, durationFrames: 120 },
  ]);
  const [changeDecision] = planAutoTransitions(change, { seed: 1, intensity: 1 });
  assert.equal(changeDecision.takeChanged, true);
  assert.equal(changeDecision.seamlessSameTake, false);
});

test('auto: hard gates — mid-lyric and too-short neighbours stay hard cuts at any intensity', () => {
  const edl = makeEdl([
    { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 120 },
    { id: 'b', takeId: 'wild', sourceStartFrame: 120, durationFrames: 120 },
  ]);
  // Boundary at timeline 120, region start 300 => song frame 420,
  // inside a lyric line 400–500.
  const [midLyric] = planAutoTransitions(edl, {
    seed: 3,
    intensity: 1,
    lyricLines: [{ startFrame: 400, endFrame: 500 }],
    takeEnergies: { calm: 0.8, wild: 0.8 },
  });
  assert.equal(midLyric.lyricBoundary, 'mid-line');
  assert.equal(midLyric.kind, 'none');
  assert.ok(midLyric.reasons.includes('mid-lyric'));

  const short = makeEdl([
    { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 120 },
    { id: 'b', takeId: 'wild', sourceStartFrame: 120, durationFrames: 4 },
    { id: 'c', takeId: 'calm', sourceStartFrame: 124, durationFrames: 120 },
  ]);
  for (const d of planAutoTransitions(short, { seed: 3, intensity: 1 })) {
    assert.equal(d.kind, 'none', '4-frame neighbour cannot host a transition');
    assert.ok(d.reasons.includes('neighbour-too-short'));
  }
});

test('auto: preserveExisting keeps manual transitions exactly, still deterministic', () => {
  const edl = makeEdl([
    { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 120 },
    { id: 'b', takeId: 'wild', sourceStartFrame: 120, durationFrames: 120, transitionIn: { kind: 'dip', durationFrames: 12 } },
  ]);
  const [d] = planAutoTransitions(edl, { seed: 9, preserveExisting: true });
  assert.equal(d.kind, 'dip');
  assert.equal(d.durationFrames, 12);
  assert.deepEqual(d.reasons, ['preserved-existing']);
  const { edl: out } = applyAutoTransitions(edl, { seed: 9, preserveExisting: true });
  assert.deepEqual(out.segments[1].transitionIn, { kind: 'dip', durationFrames: 12 });
  assert.equal(out.totalFrames, edl.totalFrames);
});

// ---------------------------------------------------------------------------
// Masked + background cases
// ---------------------------------------------------------------------------

const MASKED_READY = { outMasked: true, inMasked: true, sameBackground: true, masksReady: true };

test('background modes: full resolution matrix degrades toward with-clip, never breaks', () => {
  const dip = getTransition('dip'); // honours all five modes
  // Happy paths.
  assert.deepEqual(resolveBackgroundMode(dip, 'with-clip', MASKED_READY), { mode: 'with-clip' });
  assert.deepEqual(resolveBackgroundMode(dip, 'continuity', MASKED_READY), { mode: 'continuity' });
  assert.deepEqual(resolveBackgroundMode(dip, 'person-only', MASKED_READY), { mode: 'person-only' });
  assert.deepEqual(resolveBackgroundMode(dip, 'background-only', MASKED_READY), { mode: 'background-only' });
  assert.deepEqual(resolveBackgroundMode(dip, 'background-cut', MASKED_READY), { mode: 'background-cut' });
  // Continuity needs the SAME background identity (continuity vs jump).
  assert.deepEqual(
    resolveBackgroundMode(dip, 'continuity', { ...MASKED_READY, sameBackground: false }),
    { mode: 'with-clip', degradedReason: 'backgrounds-differ' },
  );
  // Unmasked both sides: layer modes are meaningless.
  for (const mode of ['continuity', 'person-only', 'background-only', 'background-cut']) {
    assert.deepEqual(
      resolveBackgroundMode(dip, mode, { outMasked: false, inMasked: false, sameBackground: false, masksReady: true }),
      { mode: 'with-clip', degradedReason: 'needs-mask' },
      `${mode} unmasked degrades`,
    );
  }
  // Mask cache not ready: with-clip, never a missing person.
  assert.deepEqual(
    resolveBackgroundMode(dip, 'continuity', { ...MASKED_READY, masksReady: false }),
    { mode: 'with-clip', degradedReason: 'mask-not-ready' },
  );
  // One-sided masking: layer modes that need one mask still work;
  // background-cut needs both (the unmasked room would jump too).
  const oneSide = { outMasked: true, inMasked: false, sameBackground: false, masksReady: true };
  assert.deepEqual(resolveBackgroundMode(dip, 'person-only', oneSide), { mode: 'person-only' });
  assert.deepEqual(resolveBackgroundMode(dip, 'background-only', oneSide), { mode: 'background-only' });
  assert.deepEqual(
    resolveBackgroundMode(dip, 'background-cut', oneSide),
    { mode: 'with-clip', degradedReason: 'needs-mask' },
  );
  // Unsupported mode for a frame warp degrades with its own reason.
  assert.deepEqual(
    resolveBackgroundMode(getTransition('kaleidoscope'), 'person-only', MASKED_READY),
    { mode: 'with-clip', degradedReason: 'unsupported-by-transition' },
  );
  assert.deepEqual(
    resolveBackgroundMode(getTransition('kaleidoscope'), 'continuity', MASKED_READY),
    { mode: 'continuity' },
    'warps may run whole-frame over a continuous background',
  );
  // Every entry x every mode x every context resolves to a legal,
  // supported mode — the matrix has no hole.
  const contexts = [
    MASKED_READY,
    { ...MASKED_READY, sameBackground: false },
    { outMasked: false, inMasked: false, sameBackground: false, masksReady: false },
    { outMasked: true, inMasked: false, sameBackground: false, masksReady: true },
    { outMasked: false, inMasked: true, sameBackground: false, masksReady: true },
  ];
  for (const e of TRANSITION_CATALOG) {
    for (const mode of TRANSITION_BACKGROUND_MODES) {
      for (const ctx of contexts) {
        const r = resolveBackgroundMode(e, mode, ctx);
        assert.ok(e.backgroundModes.includes(r.mode), `${e.id}/${mode}: resolved mode supported`);
        if (r.mode !== mode) {
          assert.equal(r.mode, 'with-clip', `${e.id}/${mode}: degradation target is with-clip`);
          assert.ok(r.degradedReason, `${e.id}/${mode}: degradation carries a reason`);
        }
      }
    }
  }
});

test('masked + background: request carries background and transition together, unchanged', () => {
  const edl = makeEdl([
    { id: 'a', takeId: 'masked-a', sourceStartFrame: 0, durationFrames: 90 },
    { id: 'b', takeId: 'masked-b', sourceStartFrame: 90, durationFrames: 90, transitionIn: { kind: 'crossfade', durationFrames: 12 } },
    { id: 'c', takeId: 'plain', sourceStartFrame: 180, durationFrames: 90, transitionIn: { kind: 'dip', durationFrames: 12 } },
  ]);
  const backgrounds = {
    'masked-a': { kind: 'location', catalogId: 'rooftop', gradientTop: '#F2994A', gradientBottom: '#2D1B4E', feather: 0.35, lightMatch: 0.5 },
    'masked-b': { kind: 'location', catalogId: 'rooftop', gradientTop: '#F2994A', gradientBottom: '#2D1B4E', feather: 0.35, lightMatch: 0.5 },
  };
  const req = edlToCompositeRequest(edl, () => 'file:///take.mp4', {
    takeBackground: (takeId) => backgrounds[takeId],
  });
  // Same background both sides of the crossfade: continuity case.
  assert.deepEqual(req.clips[0].background, backgrounds['masked-a']);
  assert.deepEqual(req.clips[1].background, backgrounds['masked-b']);
  assert.equal(req.clips[0].background.catalogId, req.clips[1].background.catalogId);
  assert.equal(req.clips[1].transitionInKind, 'crossfade');
  assert.equal(req.clips[1].transitionInHalfSeconds, 6 / FPS);
  // Feather/light-match ride through untouched — the transition
  // layer never re-treats the mask edge (no edge pumping/flicker).
  assert.equal(req.clips[1].background.feather, 0.35);
  assert.equal(req.clips[1].background.lightMatch, 0.5);
  // Unmasked side: no background field at all (byte-identical clip),
  // its dip still renders as a plain finished-frame transition.
  assert.equal('background' in req.clips[2], false);
  assert.equal(req.clips[2].transitionInKind, 'dip');
  // Total length / song untouched by masked transitions.
  assert.equal(edl.totalFrames, 270);
  assert.deepEqual(req.clips.map((c) => c.durationSeconds), [3, 3, 3]);
});

test('continuity vs jump-cut: catalog defaults encode the reading', () => {
  // Occlusion wipe defaults to continuity: same room, silhouette
  // wipes one performance into the other.
  const occlusion = resolveTransition({ kind: 'occlusion-wipe', durationFrames: 15 });
  assert.equal(occlusion.backgroundMode, 'continuity');
  assert.deepEqual(
    resolveBackgroundMode(getTransition('occlusion-wipe'), occlusion.backgroundMode, MASKED_READY),
    { mode: 'continuity' },
  );
  // Same transition, different backgrounds: continuity cannot hold,
  // degrades honestly instead of stranding a performer.
  assert.equal(
    resolveBackgroundMode(getTransition('occlusion-wipe'), 'continuity', {
      ...MASKED_READY, sameBackground: false,
    }).mode,
    'with-clip',
  );
  // Location jump-cut is the deliberate opposite: background
  // hard-switches on the boundary frame, person holds.
  const jump = resolveTransition({ kind: 'location-jump-cut', durationFrames: 4 });
  assert.equal(jump.backgroundMode, 'background-cut');
  assert.equal(jump.halfFrames, 2);
  // Its window is nominal: progress still lands 0.5 on the boundary
  // frame where the single-frame switch happens.
  assert.equal(transitionProgressAtFrame(100, 100, jump.halfFrames), 0.5);
  // Chained jumps resolve independently (A->B->A): each boundary's
  // resolution depends only on its own context.
  const ctxAB = { outMasked: true, inMasked: true, sameBackground: false, masksReady: true };
  assert.equal(resolveBackgroundMode(getTransition('location-jump-cut'), 'background-cut', ctxAB).mode, 'background-cut');
  assert.equal(resolveBackgroundMode(getTransition('location-jump-cut'), 'background-cut', ctxAB).mode, 'background-cut');
});


// ---------------------------------------------------------------------------
// Inspector layer: stored catalog kinds, Auto flag, stable vs jump-cut
// ---------------------------------------------------------------------------

test('inspector: stored kinds sanitize sparse, legacy byte-identical, junk dropped', () => {
  assert.deepEqual(sanitizeTransitionIn({ kind: 'dip', durationFrames: 12 }), {
    kind: 'dip', durationFrames: 12,
  });
  assert.deepEqual(sanitizeTransitionIn({ kind: 'crossfade', durationFrames: 12 }), {
    kind: 'crossfade', durationFrames: 12,
  });
  // Catalog kind: duration clamps to the entry range, default params
  // drop back to sparse, non-default params clamp and stay.
  assert.deepEqual(
    sanitizeTransitionIn({ kind: 'whip-pan', durationFrames: 999, params: { blur: 5, direction: 'left' } }),
    { kind: 'whip-pan', durationFrames: 24, params: { blur: 1 } },
  );
  assert.equal(sanitizeTransitionIn({ kind: 'nope', durationFrames: 12 }), undefined);
  assert.equal(sanitizeTransitionIn(undefined), undefined);
  assert.equal(sanitizeTransitionIn(null), undefined);
  // Universal controls clamp / keep only literal true.
  assert.deepEqual(
    sanitizeTransitionIn({
      kind: 'slide', durationFrames: 12, intensity: 7, direction: 'up',
      auto: true, locationJumpCutOnBeat: true, seed: -5,
    }),
    {
      kind: 'slide', durationFrames: 12, intensity: 1, direction: 'up',
      auto: true, locationJumpCutOnBeat: true, seed: 5,
    },
  );
  assert.deepEqual(
    sanitizeTransitionIn({ kind: 'slide', durationFrames: 12, auto: 'yes', intensity: NaN }),
    { kind: 'slide', durationFrames: 12 },
  );
});

test('inspector auto: resolved kind is deterministic, never none, seed-stable', () => {
  const manual = { kind: 'dip', durationFrames: 12 };
  assert.equal(resolvedTransitionKind(manual, 'seg-1:calm'), 'dip');
  assert.equal(resolvedTransitionKind({ kind: 'crossfade', durationFrames: 12 }, 'x'), 'cross-dissolve');
  assert.equal(resolvedTransitionKind({ kind: 'none', durationFrames: 12 }, 'x'), 'none');
  const auto = { kind: 'dip', durationFrames: 12, auto: true };
  const pick = resolvedTransitionKind(auto, 'seg-3:wild');
  for (let i = 0; i < 20; i += 1) {
    assert.equal(resolvedTransitionKind(auto, 'seg-3:wild'), pick, 'same boundary, same pick');
  }
  assert.ok(isTransitionId(pick));
  assert.notEqual(pick, 'none');
  // Across many boundaries auto actually rotates (not one fixed kind).
  const picks = new Set(
    Array.from({ length: 64 }, (_, i) => resolvedTransitionKind(auto, `seg-${i}:take-${i % 3}`)),
  );
  assert.ok(picks.size >= 4, `auto rotates through kinds, got ${[...picks]}`);
  // Window + request carry the resolved kind and the auto flag.
  const edl = makeEdl([
    { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 90 },
    { id: 'seg-3', takeId: 'wild', sourceStartFrame: 90, durationFrames: 90, transitionIn: auto },
  ]);
  const [window] = transitionWindows(edl);
  assert.equal(window.kind, pick);
  assert.equal(window.auto, true);
  const req = edlToCompositeRequest(edl, () => 'file:///take.mp4');
  assert.equal(req.clips[1].transitionInStyleKind, pick);
  assert.equal(req.clips[1].transitionInAuto, true);
  assert.equal(edl.totalFrames, 180, 'auto never changes total length');
});

test('continuity (stable) vs jump-cut: boundary settings ride window and hard cut alike', () => {
  // Stable location through a transition: backgroundMode continuity.
  const stable = makeEdl([
    { id: 'a', takeId: 'masked-a', sourceStartFrame: 0, durationFrames: 90 },
    {
      id: 'b', takeId: 'masked-b', sourceStartFrame: 90, durationFrames: 90,
      transitionIn: { kind: 'crossfade', durationFrames: 12, backgroundMode: 'continuity' },
    },
  ]);
  assert.equal(transitionBackgroundMode(stable.segments[1].transitionIn), 'continuity');
  const [stableWindow] = transitionWindows(stable);
  assert.equal(stableWindow.backgroundMode, 'continuity');
  const stableReq = edlToCompositeRequest(stable, () => 'file:///take.mp4');
  assert.equal(stableReq.clips[1].transitionBackgroundMode, 'continuity');

  // Location jump-cut on the beat, with a transition: offset is the
  // distance from the boundary to the nearest beat frame (120 BPM
  // at 30fps = a beat every 15 frames).
  assert.equal(nearestBeatFrame(90, FPS), 90);
  assert.equal(nearestBeatFrame(97, FPS), 90);
  assert.equal(nearestBeatFrame(98, FPS), 105);
  const jump = makeEdl([
    { id: 'a', takeId: 'masked-a', sourceStartFrame: 0, durationFrames: 97 },
    {
      id: 'b', takeId: 'masked-b', sourceStartFrame: 97, durationFrames: 90,
      transitionIn: {
        kind: 'location-jump-cut', durationFrames: 4,
        backgroundMode: 'background-cut', locationJumpCutOnBeat: true,
      },
    },
  ]);
  const [jumpWindow] = transitionWindows(jump);
  assert.equal(jumpWindow.kind, 'location-jump-cut');
  assert.equal(jumpWindow.locationJumpCutFrame, 90);
  const jumpReq = edlToCompositeRequest(jump, () => 'file:///take.mp4');
  assert.equal(jumpReq.clips[1].locationJumpCutOnBeat, true);
  assert.equal(jumpReq.clips[1].locationJumpCutOffsetFrames, -7);
  assert.equal(jumpReq.clips[1].transitionBackgroundMode, 'background-cut');
  assert.equal(jump.totalFrames, 187, 'jump-cut never changes total length');

  // Explicit hard cut carrying boundary settings: no window, no
  // transition fields, but stable/jump settings still ride along.
  const hard = makeEdl([
    { id: 'a', takeId: 'masked-a', sourceStartFrame: 0, durationFrames: 90 },
    {
      id: 'b', takeId: 'masked-b', sourceStartFrame: 90, durationFrames: 90,
      transitionIn: {
        kind: 'none', durationFrames: 12,
        backgroundMode: 'continuity', locationJumpCutOnBeat: true,
      },
    },
  ]);
  assert.deepEqual(transitionWindows(hard), [], 'hard cut has no window');
  const hardReq = edlToCompositeRequest(hard, () => 'file:///take.mp4');
  assert.equal(hardReq.clips[1].transitionInKind, undefined);
  assert.equal(hardReq.clips[1].transitionBackgroundMode, 'continuity');
  assert.equal(hardReq.clips[1].locationJumpCutOnBeat, true);
  assert.equal(hardReq.clips[1].locationJumpCutOffsetFrames, 0, 'boundary already on the beat');
  assert.equal(hard.totalFrames, 180);
});

test('no bleed/flicker: every catalog kind windows inside its neighbours on a real EDL', () => {
  for (const e of TRANSITION_CATALOG) {
    const edl = makeEdl([
      { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 90 },
      {
        id: 'b', takeId: 'wild', sourceStartFrame: 90, durationFrames: 90,
        transitionIn: { kind: e.id, durationFrames: e.defaultDurationFrames },
      },
      { id: 'c', takeId: 'calm', sourceStartFrame: 180, durationFrames: 90 },
    ]);
    assert.equal(edl.totalFrames, 270, `${e.id}: total length invariant`);
    const windows = transitionWindows(edl);
    assert.equal(windows.length, 1, `${e.id}: exactly one window`);
    const [w] = windows;
    assert.equal(w.kind, e.id);
    assert.equal(w.boundaryFrame, 90);
    assert.equal(w.halfFrames, Math.floor(e.defaultDurationFrames / 2));
    assert.equal(w.backgroundMode, e.defaultBackgroundMode, `${e.id}: default background mode`);
    // Frame before the window and frame at its end are pure footage.
    assert.equal(transitionProgressAtFrame(90 - w.halfFrames - 1, 90, w.halfFrames), null, `${e.id} pre-window`);
    assert.equal(transitionProgressAtFrame(90 + w.halfFrames, 90, w.halfFrames), null, `${e.id} post-window`);
    assert.equal(transitionProgressAtFrame(90, 90, w.halfFrames), 0.5, `${e.id} boundary`);
    // Request: true kind in styleKind, shipped fallback in kind.
    const req = edlToCompositeRequest(edl, () => 'file:///take.mp4');
    assert.equal(req.clips[1].transitionInStyleKind, e.id, `${e.id} style kind`);
    assert.equal(
      req.clips[1].transitionInKind,
      e.id === 'dip' ? 'dip' : 'crossfade',
      `${e.id} native fallback kind`,
    );
    assert.equal(req.clips[0].transitionInKind, undefined, `${e.id}: first clip untouched`);
    assert.equal(req.clips[2].transitionInKind, undefined, `${e.id}: no bleed into next boundary`);
  }
});

// ---------------------------------------------------------------------------
// Mask prepare/gate set (masking critic P1-1): backgrounds AND masked
// transitions on background-less clips; nothing for plain cuts or
// inert hard-cut boundary modes.
// ---------------------------------------------------------------------------

test('maskRequiredTakeIds: background, masked mode/kind, plain, hard-cut mode', () => {
  const clip = (takeId, extra = {}) => ({ takeId, ...extra });
  const win = { transitionInHalfSeconds: 0.2 };
  // Plain cut + plain transition: no masks read.
  assert.deepEqual(maskRequiredTakeIds([clip('a'), clip('b')]), []);
  assert.deepEqual(
    maskRequiredTakeIds([clip('a'), clip('b', { ...win, transitionInStyleKind: 'slide' })]),
    [],
  );
  // Background clip only (the pre-existing gate set).
  assert.deepEqual(
    maskRequiredTakeIds([clip('a', { background: {} }), clip('b', { ...win, transitionInStyleKind: 'slide' })]),
    ['a'],
  );
  // Continuity on background-less clips: BOTH sides (the P1 hole).
  for (const mode of ['continuity', 'person-only', 'background-only', 'background-cut']) {
    assert.deepEqual(
      maskRequiredTakeIds([
        clip('a'),
        clip('b', { ...win, transitionInStyleKind: 'cross-dissolve', transitionBackgroundMode: mode }),
      ]),
      ['a', 'b'],
      mode,
    );
  }
  // Masked kinds need both sides even in with-clip mode.
  for (const kind of ['occlusion-wipe', 'location-jump-cut']) {
    assert.deepEqual(
      maskRequiredTakeIds([clip('a'), clip('b', { ...win, transitionInStyleKind: kind })]),
      ['a', 'b'],
      kind,
    );
  }
  // Masked mode on a hard cut (no window) is inert natively: no gate.
  assert.deepEqual(
    maskRequiredTakeIds([clip('a'), clip('b', { transitionBackgroundMode: 'continuity' })]),
    [],
  );
  // Migration: a legacy background carrying the removed
  // `keying` field still reads the person-isolation mask —
  // the field is ignored, never suppresses prepare/gate, on
  // the clip itself or either side of a masked window.
  const legacyBg = { background: { keying: { mode: 'chroma', keyColor: '#00FF00' } } };
  assert.deepEqual(maskRequiredTakeIds([clip('a', legacyBg), clip('b')]), ['a']);
  assert.deepEqual(
    maskRequiredTakeIds([
      clip('a', legacyBg),
      clip('b', { ...win, transitionInStyleKind: 'occlusion-wipe' }),
    ]),
    ['a', 'b'],
  );
  // Deduped, clip order, missing takeId skipped.
  assert.deepEqual(
    maskRequiredTakeIds([
      clip('a', { background: {} }),
      clip('a', { ...win, transitionInStyleKind: 'occlusion-wipe' }),
      clip(undefined, { background: {} }),
    ]),
    ['a'],
  );
});


test('params: dip white/colour, focal, motionBlur reach the request; plain legacy stays ramp-shaped', () => {
  const edlFor = (transitionIn) =>
    makeEdl([
      { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 90 },
      { id: 'b', takeId: 'wild', sourceStartFrame: 90, durationFrames: 90, transitionIn },
    ]);
  // Plain dip: no easing field (linear ramp request unchanged),
  // params carry the black default the builder compares against.
  const plain = edlToCompositeRequest(
    edlFor({ kind: 'dip', durationFrames: 12 }),
    () => 'file:///take.mp4',
  ).clips[1];
  assert.equal(plain.transitionInEasing, undefined);
  assert.equal(JSON.parse(plain.transitionInParamsJson).color, 'black');
  assert.equal(plain.transitionInColorHex, undefined);
  // Dip-to-white: params.color rides the JSON the builder parses
  // to route GPU (legacyNeedsGpuParams).
  const white = edlToCompositeRequest(
    edlFor({ kind: 'dip', durationFrames: 12, params: { color: 'white', hold: 0.3 } }),
    () => 'file:///take.mp4',
  ).clips[1];
  assert.equal(JSON.parse(white.transitionInParamsJson).color, 'white');
  assert.equal(JSON.parse(white.transitionInParamsJson).hold, 0.3);
  // Dip through a colour: colorHex rides its descriptor field.
  const colour = edlToCompositeRequest(
    edlFor({ kind: 'dip', durationFrames: 12, colorHex: '#0ca6b5' }),
    () => 'file:///take.mp4',
  ).clips[1];
  assert.equal(colour.transitionInColorHex, '#0CA6B5');
  // Explicit easing on a legacy kind rides (routes GPU natively).
  const eased = edlToCompositeRequest(
    edlFor({ kind: 'crossfade', durationFrames: 12, easing: 'ease-in-out', params: { gamma: 1.6 } }),
    () => 'file:///take.mp4',
  ).clips[1];
  assert.equal(eased.transitionInEasing, 'ease-in-out');
  assert.equal(JSON.parse(eased.transitionInParamsJson).gamma, 1.6);
  // Focal + motionBlur descriptor fields reach the request.
  const focal = edlToCompositeRequest(
    edlFor({ kind: 'iris', durationFrames: 18, focalX: 0.25, focalY: 0.75, motionBlur: 0.4 }),
    () => 'file:///take.mp4',
  ).clips[1];
  assert.equal(focal.transitionInFocalX, 0.25);
  assert.equal(focal.transitionInFocalY, 0.75);
  assert.equal(focal.transitionInMotionBlur, 0.4);
});

test('params: enum directions survive the window merge; travel direction shadows only travel params', () => {
  const edlFor = (transitionIn) =>
    makeEdl([
      { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 90 },
      { id: 'b', takeId: 'wild', sourceStartFrame: 90, durationFrames: 90, transitionIn },
    ]);
  // Spin clockwise/counter is a catalog enum, not travel direction:
  // the universal direction must not overwrite it.
  const spin = transitionWindows(
    edlFor({ kind: 'spin', durationFrames: 12, params: { direction: 'counter' } }),
  )[0];
  assert.equal(spin.params.direction, 'counter');
  const zoom = transitionWindows(
    edlFor({ kind: 'zoom-blur', durationFrames: 12, params: { direction: 'out' } }),
  )[0];
  assert.equal(zoom.params.direction, 'out');
  // Slide travel direction: universal field wins, as before.
  const slide = transitionWindows(
    edlFor({ kind: 'slide', durationFrames: 12, direction: 'up' }),
  )[0];
  assert.equal(slide.params.direction, 'up');
  assert.equal(slide.direction, 'up');
});

test('inspector auto: scored pick renders as stored; legacy hash window clamps to kind', () => {
  // Scored provenance survives sanitisation only alongside auto.
  assert.deepEqual(
    sanitizeTransitionIn({ kind: 'whip-pan', durationFrames: 12, auto: true, autoScored: true }),
    { kind: 'whip-pan', durationFrames: 12, auto: true, autoScored: true },
  );
  assert.deepEqual(
    sanitizeTransitionIn({ kind: 'whip-pan', durationFrames: 12, autoScored: true }),
    { kind: 'whip-pan', durationFrames: 12 },
  );
  // Scored kind (incl. scored hard cut) is the rendered kind for
  // every seed — the hash rotation no longer decides shipped Auto.
  for (let i = 0; i < 32; i += 1) {
    assert.equal(
      resolvedTransitionKind(
        { kind: 'glitch', durationFrames: 12, auto: true, autoScored: true },
        `seg-${i}:take-${i}`,
      ),
      'glitch',
    );
    assert.equal(
      resolvedTransitionKind(
        { kind: 'none', durationFrames: 12, auto: true, autoScored: true },
        `seg-${i}:take-${i}`,
      ),
      'none',
    );
  }
  // Legacy Auto: stored 60f cross-dissolve resolving to a narrow
  // kind must not render wider than that kind's catalog max.
  const legacy = { kind: 'cross-dissolve', durationFrames: 60, auto: true };
  let checked = 0;
  for (let i = 0; i < 64; i += 1) {
    const pick = resolvedTransitionKind(legacy, `seg-${i}:take-${i % 3}`);
    if (getTransition(pick).maxDurationFrames >= 60) continue;
    const edl = makeEdl([
      { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 180 },
      { id: `seg-${i}`, takeId: `take-${i % 3}`, sourceStartFrame: 180, durationFrames: 180, transitionIn: legacy },
    ]);
    const [window] = transitionWindows(edl);
    assert.equal(window.kind, pick);
    assert.ok(
      window.halfFrames * 2 <= getTransition(pick).maxDurationFrames,
      `${pick} window ${window.halfFrames * 2}f exceeds catalog max`,
    );
    checked += 1;
  }
  assert.ok(checked > 0, 'no narrow legacy pick exercised');
});

test('inspector: every primary numeric param is slider-ready or universal-owned', () => {
  // The inspector renders primary numeric params as catalog-spec
  // sliders; catalog intensity rides the universal slider and
  // whip/zoom/spin blur the motion-blur slider. Guard the spec
  // shape those sliders depend on (audit P1: 38 were unreachable).
  let sliderParams = 0;
  for (const entry of TRANSITION_CATALOG) {
    for (const spec of entry.params) {
      if (spec.kind !== 'number' || !spec.primary) continue;
      // Shipped: a primary param must be native-read or it is an
      // inert slider. Designed: primary marks the future kernel
      // contract; the inspector renders only nativeParams (none
      // yet), so no slider exists until the kind ships.
      if (entry.kernelStatus === 'shipped') {
        assert.ok(entry.nativeParams.includes(spec.key), `${entry.id}.${spec.key} primary but inert`);
      } else {
        assert.deepEqual(entry.nativeParams, [], `${entry.id} designed: no native params`);
      }
      if (spec.key === 'intensity' || spec.key === 'blur') continue;
      sliderParams += 1;
      assert.ok(Number.isFinite(spec.min) && Number.isFinite(spec.max) && spec.max > spec.min,
        `${entry.id}.${spec.key} range`);
      assert.ok(spec.step > 0 && spec.step <= spec.max - spec.min,
        `${entry.id}.${spec.key} step`);
      assert.ok(spec.default >= spec.min && spec.default <= spec.max,
        `${entry.id}.${spec.key} default in range`);
    }
  }
  assert.ok(sliderParams >= 38, `only ${sliderParams} primary numeric sliders`);
});

test('native preview: instruction copy carries every mvmt field (transition visible in preview)', () => {
  // Device bug 2026-12-24: a core transition showed in export but
  // not preview. AVFoundation copies video-composition instructions
  // for the AVPlayerItem; the superclass copy carries only base
  // fields, so without a copy(with:) override on
  // MvmtVideoCompositionInstruction the copy the preview compositor
  // receives has mvmtParamsInstalled=false and
  // mvmtCoreTransition=nil, and the span renders as the plain layer
  // composite (incoming opaque over outgoing = hard cut). The JS
  // request side is covered above (every catalog kind reaches
  // transitionInStyleKind); this guards the native carrier: the
  // override must exist and must assign EVERY stored mvmt* field,
  // so adding a field without copying it fails here, not on device.
  const swift = fs.readFileSync(
    path.join(__dirname, '..', 'modules', 'mvmt-compositor', 'ios', 'MvmtCompositorModule.swift'),
    'utf8',
  );
  const classStart = swift.indexOf('final class MvmtVideoCompositionInstruction');
  assert.ok(classStart >= 0, 'MvmtVideoCompositionInstruction not found');
  const classBody = swift.slice(classStart, swift.indexOf('\n}\n', classStart));
  // Stored fields only: a computed property (mvmtIsPreview) has a
  // `{` body on its declaration line and derives from stored ones.
  const fields = [...classBody.matchAll(/^\s+var (mvmt\w+)\b[^\n{]*$/gm)].map((m) => m[1]);
  assert.ok(fields.includes('mvmtCoreTransition'), 'core transition field present');
  assert.ok(fields.includes('mvmtParamsInstalled'), 'params-installed field present');
  const copyStart = classBody.indexOf('override func copy(with zone: NSZone? = nil) -> Any');
  assert.ok(copyStart >= 0, 'copy(with:) override missing — preview copies lose the transition');
  const copyBody = classBody.slice(copyStart);
  for (const field of fields) {
    assert.match(
      copyBody,
      new RegExp(`copied\\.${field}\\s*=\\s*${field}\\b`),
      `copy(with:) must carry ${field}`,
    );
  }
});

test('preview parity: every catalog kind reaches the preview request + native route', () => {
  // Device 2026-12-25: transitions rendered in EXPORT, hard cuts
  // in preview. The JS request is shared (preview = export
  // builder), so per kind: (1) the request clip carries the style
  // kind, a positive half window and params JSON; (2) native has
  // a route for the kind (enum raw value; legacy dip/dissolve may
  // stay on opacity ramps); (3) the preview carrier survives
  // AVFoundation copying — copy AND mutableCopy overrides plus
  // the preview span registry fallback the compositor consults
  // when a player-item copy stripped the subclass fields.
  const moduleSwift = fs.readFileSync(
    path.join(__dirname, '..', 'modules', 'mvmt-compositor', 'ios', 'MvmtCompositorModule.swift'),
    'utf8',
  );
  const transitionsSwift = fs.readFileSync(
    path.join(__dirname, '..', 'modules', 'mvmt-compositor', 'ios', 'Transitions.swift'),
    'utf8',
  );
  const creativeSwift = fs.readFileSync(
    path.join(__dirname, '..', 'modules', 'mvmt-compositor', 'ios', 'TransitionCreative.swift'),
    'utf8',
  );
  assert.match(moduleSwift, /override func mutableCopy\(with zone: NSZone\? = nil\) -> Any/,
    'mutableCopy override missing — player-item mutable copies lose the transition');
  assert.match(moduleSwift, /MvmtPreviewSpanStore\.install\(/,
    'preview span registry must be installed by preview builds');
  assert.match(transitionsSwift, /MvmtPreviewSpanStore\.lookup\(/,
    'compositor must consult the preview span registry on stripped instructions');
  assert.match(moduleSwift, /avTry \{ videoComposition\.instructions = instructions \}/,
    'instructions reassigned after final field mutation (copy-on-set)');

  assert.equal(TRANSITION_CATALOG.length, 74);
  for (const entry of TRANSITION_CATALOG) {
    const edl = makeEdl([
      { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 180 },
      {
        id: 'b', takeId: 'wild', sourceStartFrame: 180, durationFrames: 180,
        transitionIn: { kind: entry.id, durationFrames: entry.defaultDurationFrames },
      },
    ]);
    const request = edlToCompositeRequest(edl, () => 'file:///take.mp4');
    const clip = request.clips[1];
    assert.equal(clip.transitionInStyleKind, entry.id, `${entry.id} style kind in request`);
    assert.ok(clip.transitionInHalfSeconds > 0, `${entry.id} positive half window`);
    assert.equal(typeof clip.transitionInParamsJson, 'string', `${entry.id} params JSON`);
    assert.doesNotThrow(() => JSON.parse(clip.transitionInParamsJson), `${entry.id} params parse`);
    // Native route: enum raw value in Transitions.swift (implicit
    // raw values are the case name for single-word kinds), and
    // creative kinds also present in TransitionCreative.swift.
    // Designed entries have no route yet by definition — their
    // disclosed fallback must be routed instead.
    const routeId = entry.kernelStatus === 'designed' ? entry.fallbackId : entry.id;
    const routed =
      transitionsSwift.includes(`"${routeId}"`) ||
      new RegExp(`case ${routeId}\\b`).test(transitionsSwift);
    assert.ok(routed, `${entry.id} has a native kind route (via ${routeId})`);
    if (entry.kernelStatus === 'shipped' && creativeSwift.includes(`"${entry.id}"`)) {
      assert.ok(creativeSwift.includes(`"${entry.id}"`), `${entry.id} creative kernel`);
    }
    // Progress simulation: endpoints identity, mid-window active.
    const half = Math.max(1, Math.floor(entry.defaultDurationFrames / 2));
    assert.equal(transitionProgressAtFrame(180 - half, 180, half), 0, `${entry.id} p=0`);
    // Half-open window: the frame at boundary+half is pure
    // incoming footage (null = no transition), never a bleed.
    assert.equal(transitionProgressAtFrame(180 + half, 180, half), null, `${entry.id} window end`);
    const last = transitionProgressAtFrame(180 + half - 1, 180, half);
    assert.ok(last > 0.5 && last < 1, `${entry.id} last window frame ${last}`);
    const mid = transitionProgressAtFrame(180, 180, half);
    assert.ok(mid > 0 && mid < 1, `${entry.id} mid-window progress ${mid}`);
  }
});

// ---------------------------------------------------------------------------
// Fast/rapid + mask: transition windows reserve a masked body
// (half <= floor(shorter neighbour timeline length / 3))
// ---------------------------------------------------------------------------

test('body reserve: uniform fast cuts cap the half at a third of the cut', () => {
  // 15f transitions (requested half 7) on uniform cuts: the
  // window shrinks so each cut keeps a body outside its
  // transitions; a 30f cut is unchanged. Windows are never
  // dropped for shrinking and never overlap.
  const table = [
    [7, 2],
    [8, 2],
    [9, 3],
    [15, 5],
    [30, 7],
  ];
  for (const [segmentFrames, half] of table) {
    const edl = makeEdl(
      Array.from({ length: 4 }, (_, i) => ({
        id: `seg-${i}`,
        takeId: i % 2 === 0 ? 'calm' : 'wild',
        sourceStartFrame: i * segmentFrames,
        durationFrames: segmentFrames,
        ...(i > 0
          ? { transitionIn: { kind: 'cross-dissolve', durationFrames: 15 } }
          : {}),
      })),
    );
    assert.equal(edl.totalFrames, segmentFrames * 4, `${segmentFrames}f total unchanged`);
    const windows = transitionWindows(edl);
    assert.equal(windows.length, 3, `${segmentFrames}f: no window dropped`);
    for (const [i, w] of windows.entries()) {
      assert.equal(w.halfFrames, half, `${segmentFrames}f cut -> ${half}f half`);
      assert.equal(w.boundaryFrame, segmentFrames * (i + 1));
      if (i > 0) {
        assert.ok(
          windows[i - 1].boundaryFrame + windows[i - 1].halfFrames <=
            w.boundaryFrame - w.halfFrames,
          `${segmentFrames}f: windows never overlap`,
        );
        // The shared cut's body between its two windows.
        const body =
          w.boundaryFrame - w.halfFrames -
          (windows[i - 1].boundaryFrame + windows[i - 1].halfFrames);
        assert.equal(body, segmentFrames - 2 * half, `${segmentFrames}f body`);
        assert.ok(body >= Math.floor(segmentFrames / 3), `${segmentFrames}f body reserved`);
      }
    }
    // Preview = export: the one request builder carries the
    // same reserved half the windows resolved.
    const req = edlToCompositeRequest(edl, () => 'file:///take.mp4');
    for (let i = 1; i < 4; i += 1) {
      assert.equal(req.clips[i].transitionInHalfSeconds, half / FPS, `${segmentFrames}f request half`);
    }
  }
});

test('body reserve: below catalog min still renders; under 3f hard-cuts; speed uses timeline length', () => {
  // morph-warp's catalog minimum is 8f; on 7f cuts the
  // effective window is 4f — below the minimum, but present.
  assert.equal(getTransition('morph-warp').minDurationFrames, 8);
  const belowMin = makeEdl(
    Array.from({ length: 3 }, (_, i) => ({
      id: `seg-${i}`,
      takeId: 'calm',
      sourceStartFrame: i * 7,
      durationFrames: 7,
      ...(i > 0 ? { transitionIn: { kind: 'morph-warp', durationFrames: 15 } } : {}),
    })),
  );
  const belowWindows = transitionWindows(belowMin);
  assert.equal(belowWindows.length, 2, 'shrunk below catalog min, not dropped');
  assert.ok(belowWindows.every((w) => w.halfFrames === 2 && w.halfFrames * 2 < 8));

  // Shorter neighbour under 3 frames: cap is 0, hard cut.
  for (const durations of [[2, 2, 2], [90, 2, 90], [2, 90, 90], [90, 90, 2]]) {
    const edl = makeEdl(
      durations.map((durationFrames, i) => ({
        id: `seg-${i}`,
        takeId: 'calm',
        sourceStartFrame: durations.slice(0, i).reduce((a, b) => a + b, 0),
        durationFrames,
        ...(i > 0
          ? { transitionIn: { kind: 'cross-dissolve', durationFrames: 15 } }
          : {}),
      })),
    );
    for (const w of transitionWindows(edl)) {
      const shorter = Math.min(durations[w.outIndex], durations[w.inIndex]);
      assert.ok(shorter >= 3, `window beside a ${shorter}f cut must hard-cut`);
    }
  }
  const sliver = makeEdl([
    { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 2 },
    { id: 'b', takeId: 'wild', sourceStartFrame: 2, durationFrames: 2, transitionIn: { kind: 'cross-dissolve', durationFrames: 15 } },
  ]);
  assert.deepEqual(transitionWindows(sliver), [], '2f neighbours hard-cut');
  const sliverReq = edlToCompositeRequest(sliver, () => 'file:///take.mp4');
  assert.equal(sliverReq.clips[1].transitionInKind, undefined, 'hard cut in the request too');
  // Exactly 3f hosts a 1f half.
  const three = makeEdl([
    { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 3 },
    { id: 'b', takeId: 'wild', sourceStartFrame: 3, durationFrames: 3, transitionIn: { kind: 'cross-dissolve', durationFrames: 15 } },
  ]);
  assert.equal(transitionWindows(three)[0].halfFrames, 1);

  // The neighbour length is its TIMELINE length: 30 source
  // frames at 2x occupy 15 timeline frames, so the cap is 5.
  const sped = makeEdl([
    { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 90 },
    { id: 'b', takeId: 'wild', sourceStartFrame: 90, durationFrames: 30, speed: 2, transitionIn: { kind: 'cross-dissolve', durationFrames: 15 } },
    { id: 'c', takeId: 'calm', sourceStartFrame: 120, durationFrames: 90, transitionIn: { kind: 'cross-dissolve', durationFrames: 15 } },
  ]);
  assert.deepEqual(transitionWindows(sped).map((w) => w.halfFrames), [5, 5]);
});

// ---------------------------------------------------------------------------
// Backgrounds over anything: a resolved plate wins over legacy
// outlineOnly; the room plate is only for orphans.
// ---------------------------------------------------------------------------

test('plate wins over outlineOnly in the request; orphan keeps the room; maskEnabled false suppresses', () => {
  const plateFor = (takeId) => {
    if (takeId === 'orphan') return undefined;
    if (takeId === 'ambient') {
      return {
        kind: 'location', catalogId: 'rooftop',
        gradientTop: '#F2994A', gradientBottom: '#2D1B4E',
        edge: 0.7, lightMatch: 0.4, render: { mode: 'silhouette' },
      };
    }
    if (takeId === 'yours') {
      return {
        kind: 'photo', uri: 'file:///mine.jpg',
        edge: 0.7, lightMatch: 0.4, render: { mode: 'silhouette' },
      };
    }
    return {
      kind: 'poster', catalogId: 'poster-x', uri: 'file:///poster.jpg',
      gradientTop: '#111111', gradientBottom: '#222222', posterTitle: 'Poster',
      edge: 0.7, lightMatch: 0.4, render: { mode: 'silhouette' },
    };
  };
  const edl = makeEdl([
    // Cut effect + legacy outlineOnly over a poster plate.
    { id: 'a', takeId: 'poster', sourceStartFrame: 0, durationFrames: 60, maskEffect: { mode: 'hearts' }, outlineOnly: true, backgroundOpacity: 0.5 },
    // Inherit + outlineOnly over an ambient plate.
    { id: 'b', takeId: 'ambient', sourceStartFrame: 60, durationFrames: 60, outlineOnly: true },
    // Explicit none + outlineOnly over a user plate.
    { id: 'c', takeId: 'yours', sourceStartFrame: 120, durationFrames: 60, maskEffect: null, outlineOnly: true },
    // maskEnabled false suppresses plate and effect alike.
    { id: 'd', takeId: 'poster', sourceStartFrame: 180, durationFrames: 60, maskEffect: { mode: 'hearts' }, outlineOnly: true, maskEnabled: false },
    // Orphans: no plate resolves, the room plate renders.
    { id: 'e', takeId: 'orphan', sourceStartFrame: 240, durationFrames: 60, outlineOnly: true },
    { id: 'f', takeId: 'orphan', sourceStartFrame: 300, durationFrames: 60, maskEffect: { mode: 'doodle' }, outlineOnly: true },
  ]);
  const req = edlToCompositeRequest(edl, () => 'file:///take.mp4', {
    takeBackground: plateFor,
  });
  const [a, b, c, d, e, f] = req.clips.map((clip) => clip.background);
  // Poster wins: identity + opacity survive, cut effect over it.
  assert.equal(a.kind, 'poster', 'poster plate wins over outlineOnly');
  assert.equal(a.catalogId, 'poster-x');
  assert.equal(a.uri, 'file:///poster.jpg');
  assert.equal(a.posterTitle, 'Poster');
  assert.equal(a.render.mode, 'hearts', 'cut effect renders over the plate');
  assert.equal(a.backgroundOpacity, 0.5);
  // Ambient wins, take effect inherited over it.
  assert.equal(b.kind, 'location', 'ambient plate wins over outlineOnly');
  assert.equal(b.catalogId, 'rooftop');
  assert.equal(b.render.mode, 'silhouette');
  // User plate wins, explicit none strips the effect only.
  assert.equal(c.kind, 'photo', 'user plate wins over outlineOnly');
  assert.equal(c.uri, 'file:///mine.jpg');
  assert.equal('render' in c, false, 'explicit none still strips the take effect');
  // Suppression is untouched by the plate-wins rule.
  assert.equal(d, undefined, 'maskEnabled false suppresses everything');
  // Orphans keep the exact original room.
  assert.equal(e.kind, 'blurred', 'orphan outlineOnly keeps the room');
  assert.equal(e.blurAmount, 0);
  assert.equal(e.dimAmount, 0);
  assert.equal('render' in e, false);
  assert.equal(f.kind, 'blurred', 'orphan cut effect keeps the room');
  assert.equal(f.blurAmount, 0);
  assert.equal(f.render.mode, 'doodle');
});

// ---------------------------------------------------------------------------
// Auto provenance (maskAutoPresetId / transition autoPresetId)
// + autoBase snapshot carry
// ---------------------------------------------------------------------------

test('provenance: mask/transition auto preset ids carry through layout, validate, keyframe speeds', () => {
  const edl = makeEdl([
    { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 60, maskAutoPresetId: 'hype' },
    {
      id: 'b', takeId: 'wild', sourceStartFrame: 60, durationFrames: 60,
      maskAutoPresetId: '  hype  ',
      transitionIn: { kind: 'whip-pan', durationFrames: 12, auto: true, autoPresetId: 'hype' },
    },
    {
      id: 'c', takeId: 'calm', sourceStartFrame: 120, durationFrames: 60,
      maskAutoPresetId: '',
      transitionIn: { kind: 'dip', durationFrames: 12, autoPresetId: 42 },
    },
    {
      id: 'd', takeId: 'wild', sourceStartFrame: 180, durationFrames: 60,
      maskAutoPresetId: null,
      transitionIn: { kind: 'none', durationFrames: 12, autoPresetId: 'calm' },
    },
  ]);
  assert.equal(edl.segments[0].maskAutoPresetId, 'hype');
  assert.equal(edl.segments[1].maskAutoPresetId, 'hype', 'sane string trimmed');
  assert.equal(edl.segments[1].transitionIn.autoPresetId, 'hype');
  assert.equal('maskAutoPresetId' in edl.segments[2], false, 'empty drops to absent');
  assert.equal('autoPresetId' in edl.segments[2].transitionIn, false, 'junk drops to absent');
  assert.equal('maskAutoPresetId' in edl.segments[3], false, 'null drops to absent');
  assert.equal(edl.segments[3].transitionIn.autoPresetId, 'calm', 'hard-cut provenance kept');

  // Sanitiser directly: legacy objects stay byte-identical.
  assert.deepEqual(sanitizeTransitionIn({ kind: 'dip', durationFrames: 12 }), {
    kind: 'dip', durationFrames: 12,
  });
  assert.deepEqual(
    sanitizeTransitionIn({ kind: 'dip', durationFrames: 12, autoPresetId: 'hype' }),
    { kind: 'dip', durationFrames: 12, autoPresetId: 'hype' },
  );

  const validated = validateEdl(edl, [
    { takeId: 'calm', durationFrames: 450 },
    { takeId: 'wild', durationFrames: 450 },
  ]).edl;
  assert.deepEqual(
    validated.segments.map((s) => [s.maskAutoPresetId, s.transitionIn?.autoPresetId]),
    [['hype', undefined], ['hype', 'hype'], [undefined, undefined], [undefined, 'calm']],
    'validate carries provenance',
  );

  // Segment copy path: baking speed keyframes re-layouts.
  const baked = edlWithKeyframeSpeeds(edl, {
    speed: [{ frame: 300, value: 0.5 }],
  });
  assert.deepEqual(
    baked.segments.map((s) => [s.maskAutoPresetId, s.transitionIn?.autoPresetId]),
    [['hype', undefined], ['hype', 'hype'], [undefined, undefined], [undefined, 'calm']],
    'keyframe-speed copy carries provenance',
  );

  // Legacy EDL: no provenance keys appear anywhere.
  const legacy = makeEdl([
    { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 60 },
    { id: 'b', takeId: 'wild', sourceStartFrame: 60, durationFrames: 60, transitionIn: { kind: 'dip', durationFrames: 12 } },
  ]);
  assert.equal(JSON.stringify(legacy).includes('AutoPresetId'), false);
  assert.equal('autoBase' in legacy, false);
});

test('autoBase: carried through layout/validate copied, sane strings only, legacy absent', () => {
  const baseSegments = makeEdl([
    { id: 'a', takeId: 'calm', sourceStartFrame: 0, durationFrames: 60, maskEffect: { mode: 'hearts' }, maskAutoPresetId: 'hype' },
    {
      id: 'b', takeId: 'wild', sourceStartFrame: 60, durationFrames: 60,
      transitionIn: { kind: 'whip-pan', durationFrames: 12, params: { blur: 1 }, autoPresetId: 'hype' },
    },
  ]).segments;
  const withBase = {
    ...makeEdl([{ id: 'x', takeId: 'calm', sourceStartFrame: 0, durationFrames: 60 }]),
    autoBase: { segments: baseSegments, shuffleFrequency: 'fast', lookId: 'warm' },
  };
  const relaid = layoutSegments(
    [{ id: 'y', takeId: 'wild', sourceStartFrame: 0, durationFrames: 90 }],
    withBase,
  );
  assert.deepEqual(relaid.autoBase, withBase.autoBase, 'autoBase carried');
  assert.notEqual(relaid.autoBase, withBase.autoBase, 'snapshot copied');
  assert.notEqual(relaid.autoBase.segments, baseSegments, 'segments array copied');
  assert.notEqual(relaid.autoBase.segments[0], baseSegments[0], 'segment copied');
  assert.notEqual(
    relaid.autoBase.segments[0].maskEffect,
    baseSegments[0].maskEffect,
    'nested mask effect copied',
  );
  assert.notEqual(
    relaid.autoBase.segments[1].transitionIn,
    baseSegments[1].transitionIn,
    'nested transition copied',
  );
  assert.notEqual(
    relaid.autoBase.segments[1].transitionIn.params,
    baseSegments[1].transitionIn.params,
    'nested transition params copied',
  );
  // Mutating the copy never reaches the snapshot it came from.
  relaid.autoBase.segments[0].maskAutoPresetId = 'mutated';
  relaid.autoBase.segments[1].transitionIn.autoPresetId = 'mutated';
  assert.equal(baseSegments[0].maskAutoPresetId, 'hype');
  assert.equal(baseSegments[1].transitionIn.autoPresetId, 'hype');

  const validated = validateEdl(withBase, [{ takeId: 'calm', durationFrames: 450 }]).edl;
  assert.deepEqual(validated.autoBase, withBase.autoBase, 'validate carries autoBase');

  // Junk shuffleFrequency/lookId drop independently; the
  // snapshot itself survives.
  const junkFields = layoutSegments(
    [{ id: 'y', takeId: 'wild', sourceStartFrame: 0, durationFrames: 90 }],
    { ...withBase, autoBase: { segments: baseSegments, shuffleFrequency: 42, lookId: '' } },
  );
  assert.deepEqual(junkFields.autoBase, { segments: baseSegments });
  // Empty/malformed snapshots stay absent (legacy shape).
  for (const autoBase of [{ segments: [] }, { segments: 'junk' }, 'junk', null]) {
    const out = layoutSegments(
      [{ id: 'y', takeId: 'wild', sourceStartFrame: 0, durationFrames: 90 }],
      { ...withBase, autoBase },
    );
    assert.equal('autoBase' in out, false, `autoBase ${JSON.stringify(autoBase)} dropped`);
  }
});
