/**
 * Node tests for beat timing + bundled-artwork gates
 * (src/lib/backgrounds.ts):
 *  - bpm/beatOffsetSeconds ride the poster payload ONLY when
 *    beatPulse or beatSync is on (native pulses only with a bpm;
 *    a payload without one rendered the toggle inert), from the
 *    assumed 120 BPM grid until a measured grid exists;
 *  - withBeatPulseTiming phase-shifts per poster run;
 *  - bundled catalog artwork resolves via expo-asset before
 *    preview/export: prepare-for-takes covers the project's
 *    plates, the export gate patches URIs in, and a missing
 *    asset is a NAMED unresolved label, never a silent gradient.
 *
 * backgrounds.ts imports Expo modules + bundled assets, stubbed
 * at the module loader: every require()d asset gets a distinct
 * module id (keyed by path) and Asset.fromModule is controllable
 * per id (failIds throw, nullUriIds resolve without a localUri).
 *
 * Run:
 *   npx tsc --ignoreConfig src/lib/backgrounds.ts \
 *     --outDir tests/.build-background-beat-artwork --rootDir . \
 *     --module commonjs --target ES2022 --skipLibCheck
 *   node --test tests/background-beat-artwork.test.cjs
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const assetIdByPath = new Map();
const failIds = new Set();
const nullUriIds = new Set();
let nextAssetId = 1;

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'expo-asset') {
    return {
      Asset: {
        fromModule: (id) => ({
          localUri: null,
          async downloadAsync() {
            if (failIds.has(id)) throw new Error('asset missing');
            if (!nullUriIds.has(id)) this.localUri = `file:///bundled/${id}`;
          },
        }),
      },
    };
  }
  if (request === 'expo-image-picker') return {};
  if (request === './media' || request.endsWith('/media')) {
    return { persistBackgroundFile: async (uri) => uri };
  }
  if (/\.(jpg|jpeg|png|mp4|mov)$/.test(request)) {
    if (!assetIdByPath.has(request)) assetIdByPath.set(request, nextAssetId++);
    return assetIdByPath.get(request);
  }
  return originalLoad.apply(this, arguments);
};

const {
  backgroundRequestForTake,
  beatPulseTiming,
  prepareBundledBackgroundAssetsForTakes,
  requestNeedsBundledBackgroundArtwork,
  resolveBundledBackgroundArtworkForRequest,
  withBeatPulseTiming,
} = require('./.build-background-beat-artwork/src/lib/backgrounds.js');

const posterConfig = (over = {}) => ({
  drift: 0.3,
  grainLightSweep: true,
  beatPulse: false,
  elementDrift: 0.25,
  beatPulseAmount: 0.3,
  ...over,
});
const takeWith = (background) => ({
  id: 't1',
  uri: 'file:///takes/t1.mov',
  createdAt: 0,
  background,
});
const posterTake = (posterId, poster) =>
  takeWith({ kind: 'poster', posterId, edge: 0, lightMatch: 0.5, poster });

test('beatPulseTiming: assumed 120 only when beatPulse or beatSync on, animate gates', () => {
  assert.equal(beatPulseTiming(undefined), undefined);
  assert.equal(beatPulseTiming(posterConfig()), undefined);
  assert.deepEqual(beatPulseTiming(posterConfig({ beatPulse: true })), {
    bpm: 120,
    beatOffsetSeconds: 0,
  });
  // Loop beat-sync alone carries the grid its loopSpeed quantized
  // against (native pulse still gates on beatPulse itself).
  assert.deepEqual(beatPulseTiming(posterConfig({ beatSync: true })), {
    bpm: 120,
    beatOffsetSeconds: 0,
  });
  assert.equal(
    beatPulseTiming(posterConfig({ beatPulse: true, beatSync: true, animate: false })),
    undefined,
  );
});

test('beatPulseTiming: measured grid passes through, bpm clamped inside native range', () => {
  const grid = {
    bpm: 128,
    offsetFrames: 15,
    beatsFrames: [15, 29],
    confidence: 0.9,
    source: 'measured',
  };
  assert.deepEqual(beatPulseTiming(posterConfig({ beatPulse: true }), grid, 30), {
    bpm: 128,
    beatOffsetSeconds: 0.5,
  });
  assert.equal(
    beatPulseTiming(posterConfig({ beatPulse: true }), { ...grid, bpm: 300 }).bpm,
    299,
  );
  // Garbage grid falls back to the assumed one, never throws.
  assert.deepEqual(beatPulseTiming(posterConfig({ beatPulse: true }), { bpm: 'fast' }), {
    bpm: 120,
    beatOffsetSeconds: 0,
  });
});

test('payload: still poster beatPulse carries bpm; untouched poster carries none', () => {
  const on = backgroundRequestForTake(
    posterTake('poster-hq-acid-green-rave-flyer', posterConfig({ beatPulse: true })),
  );
  assert.equal(on.poster.bpm, 120);
  assert.equal(on.poster.beatOffsetSeconds, 0);
  const off = backgroundRequestForTake(
    posterTake('poster-hq-acid-green-rave-flyer', posterConfig()),
  );
  assert.equal('bpm' in off.poster, false);
  assert.equal('beatOffsetSeconds' in off.poster, false);
});

test('payload: loop beatSync carries bpm and whole-beat loopSpeed', () => {
  const req = backgroundRequestForTake(
    posterTake(
      'animated-art-acid-green-rave-flyer',
      posterConfig({ beatSync: true, speed: 1.1 }),
    ),
  );
  assert.equal(req.poster.bpm, 120);
  assert.equal(req.poster.beatOffsetSeconds, 0);
  assert.equal(req.loopSeconds, 10);
  const beats = (req.loopSeconds * req.poster.bpm) / (60 * req.loopSpeed);
  assert.ok(Math.abs(beats - Math.round(beats)) < 1e-9, `beats=${beats}`);
  // Loop beat pulse (panel toggle now shown on loop plates too).
  const pulse = backgroundRequestForTake(
    posterTake('animated-art-acid-green-rave-flyer', posterConfig({ beatPulse: true })),
  );
  assert.equal(pulse.poster.bpm, 120);
});

test('withBeatPulseTiming: run-local phase, beatSync stamped, stale timing stripped', () => {
  const bg = (poster) => ({ kind: 'poster', catalogId: 'poster-hq-x', poster });
  const request = {
    clips: [
      { durationSeconds: 2, background: bg(posterConfig({ beatPulse: true })) },
      { durationSeconds: 2, background: bg(posterConfig({ beatPulse: true })) },
      // Changed poster = new run starting at 4s composition time.
      { durationSeconds: 2, background: bg(posterConfig({ beatSync: true, drift: 0.5 })) },
      {
        durationSeconds: 2,
        background: bg({ ...posterConfig(), bpm: 120, beatOffsetSeconds: 0 }),
      },
    ],
  };
  const stamped = withBeatPulseTiming(request, { fps: 30 });
  assert.equal(stamped.clips[0].background.poster.beatOffsetSeconds, 0);
  // Same run: phase continuous, offset NOT shifted by clip start.
  assert.equal(stamped.clips[1].background.poster.beatOffsetSeconds, 0);
  assert.equal(stamped.clips[2].background.poster.bpm, 120);
  assert.equal(stamped.clips[2].background.poster.beatOffsetSeconds, -4);
  assert.equal('bpm' in stamped.clips[3].background.poster, false);
  // Idempotent: second stamp returns the same object.
  assert.equal(withBeatPulseTiming(stamped, { fps: 30 }), stamped);
});

test('prepare-for-takes resolves used catalog artwork; payload uri chain aspect/animate', async () => {
  const takes = [
    posterTake('poster-hq-blue-jazz-poster', posterConfig()),
    posterTake('animated-art-blue-jazz-poster', posterConfig()),
    takeWith({ kind: 'location', locationId: 'ambient-city-night', edge: 0, lightMatch: 0.5 }),
    posterTake('poster-noir', posterConfig()), // gradient-only: skipped
    takeWith({
      kind: 'poster',
      uri: 'file:///mine.jpg',
      edge: 0,
      lightMatch: 0.5,
      poster: posterConfig(),
    }),
  ];
  assert.deepEqual(await prepareBundledBackgroundAssetsForTakes(takes), []);

  const stillV = backgroundRequestForTake(takes[0], { aspect: '9:16' });
  const stillId = assetIdByPath.get(
    '../../assets/backgrounds/poster-hq/overscan-1.25x/blue-jazz-poster-vertical-overscan125.jpg',
  );
  assert.equal(stillV.uri, `file:///bundled/${stillId}`);
  assert.equal(stillV.catalogId, 'poster-hq-blue-jazz-poster');

  const stillH = backgroundRequestForTake(takes[0], { aspect: '16:9' });
  const stillHId = assetIdByPath.get(
    '../../assets/backgrounds/poster-hq/overscan-1.25x/blue-jazz-poster-horizontal-overscan125.jpg',
  );
  assert.equal(stillH.uri, `file:///bundled/${stillHId}`);

  // Loop animate-on = video variant; animate-off = still variant.
  const loopOn = backgroundRequestForTake(takes[1], { aspect: '9:16' });
  const loopVideoId = assetIdByPath.get(
    '../../assets/backgrounds/animated/poster-art-blue-jazz-poster-vertical.mp4',
  );
  assert.equal(loopOn.uri, `file:///bundled/${loopVideoId}`);
  const loopOff = backgroundRequestForTake(
    posterTake('animated-art-blue-jazz-poster', posterConfig({ animate: false })),
    { aspect: '9:16' },
  );
  const loopStillId = assetIdByPath.get(
    '../../assets/backgrounds/poster-art/overscan-1.25x/blue-jazz-poster-vertical-detailed-overscan125.jpg',
  );
  assert.equal(loopOff.uri, `file:///bundled/${loopStillId}`);

  const ambient = backgroundRequestForTake(takes[2], { aspect: '9:16' });
  const ambientId = assetIdByPath.get('../../assets/backgrounds/ambient/city-night-vertical.mp4');
  assert.equal(ambient.uri, `file:///bundled/${ambientId}`);
});

test('export gate: unresolved artwork is named, retry after failure succeeds', async () => {
  const catalogId = 'poster-hq-cyan-cyber-grid';
  const verticalId = assetIdByPath.get(
    '../../assets/backgrounds/poster-hq/overscan-1.25x/cyan-cyber-grid-vertical-overscan125.jpg',
  );
  const request = {
    aspect: '9:16',
    clips: [{ background: { kind: 'poster', catalogId, poster: posterConfig() } }],
  };
  assert.equal(requestNeedsBundledBackgroundArtwork(request), true);

  failIds.add(verticalId);
  const failed = await resolveBundledBackgroundArtworkForRequest(request);
  assert.deepEqual(failed.unresolvedLabels, ['Cyber Grid']);
  assert.equal(failed.request.clips[0].background.uri, undefined);

  // Failure is not cached: clearing it lets the gate patch the uri.
  failIds.delete(verticalId);
  const ok = await resolveBundledBackgroundArtworkForRequest(request);
  assert.deepEqual(ok.unresolvedLabels, []);
  assert.equal(ok.request.clips[0].background.uri, `file:///bundled/${verticalId}`);
  assert.equal(requestNeedsBundledBackgroundArtwork(ok.request), false);
});

test('prepare-for-takes names a missing asset instead of silent gradient', async () => {
  const verticalId = assetIdByPath.get(
    '../../assets/backgrounds/poster-hq/overscan-1.25x/purple-vaporwave-vertical-overscan125.jpg',
  );
  nullUriIds.add(verticalId);
  const labels = await prepareBundledBackgroundAssetsForTakes([
    posterTake('poster-hq-purple-vaporwave', posterConfig()),
  ]);
  assert.deepEqual(labels, ['Vaporwave']);
  nullUriIds.delete(verticalId);
  assert.deepEqual(
    await prepareBundledBackgroundAssetsForTakes([
      posterTake('poster-hq-purple-vaporwave', posterConfig()),
    ]),
    [],
  );
});
