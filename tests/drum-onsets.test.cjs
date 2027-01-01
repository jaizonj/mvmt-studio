/**
 * Node tests for kick/snare onset classification + drum sections
 * (src/lib/drumOnsets.ts) over synthetic band envelopes.
 * Run with: npm run test:drum-onsets
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  classifyDrumOnsets,
  drumSectionsForRegion,
  loadDrumOnsets,
  warmUpDrumOnsets,
  peekDrumOnsets,
  drumOnsetsStatus,
  __setDrumBandAnalyzerForTests,
  DRUM_MIN_SECTION_SECONDS,
  DRUM_ONSETS_RETRY_COOLDOWN_MS,
} = require('./.build-drum-onsets/src/lib/drumOnsets.js');

const HOP = 0.01;

/** Zeroed band envelopes for `seconds`, plus a hit painter. */
function makePayload(seconds) {
  const frames = Math.round(seconds / HOP);
  const low = new Array(frames).fill(0);
  const mid = new Array(frames).fill(0);
  const high = new Array(frames).fill(0);
  // A hit: instant attack to the given band amps, exponential decay.
  const hit = (t, amps, tau = 0.04) => {
    const start = Math.round(t / HOP);
    for (let i = start; i < frames; i++) {
      const decay = Math.exp(-((i - start) * HOP) / tau);
      if (decay < 0.001) break;
      low[i] = Math.max(low[i], (amps.low || 0) * decay);
      mid[i] = Math.max(mid[i], (amps.mid || 0) * decay);
      high[i] = Math.max(high[i], (amps.high || 0) * decay);
    }
  };
  return {
    hit,
    payload: { hopSeconds: HOP, low, mid, high, durationSeconds: seconds },
  };
}

// Painted instant-attack fixtures: amps ARE the attack-frame fluxes.
// Idealized — a real snare's low/high flux ratio is ~0.8, not 0.08.
// The filter-realistic ring-up fixtures further down are the
// calibration contract; these stay as unit fixtures for the
// candidate machinery (thresholds, refractory, sections, loader).
const KICK = { low: 1, mid: 0.12, high: 0.04 };
const SNARE = { low: 0.08, mid: 0.75, high: 1 };

const kindsAt = (onsets) => onsets.map((o) => `${o.kind}@${o.timeSeconds.toFixed(2)}`);

test('kick-only: low-dominant hits are kicks, no snares', () => {
  const { hit, payload } = makePayload(3);
  [0.5, 1.0, 1.5, 2.0].forEach((t) => hit(t, KICK));
  const onsets = classifyDrumOnsets(payload);
  assert.deepEqual(kindsAt(onsets), ['kick@0.50', 'kick@1.00', 'kick@1.50', 'kick@2.00']);
  for (const o of onsets) {
    assert.ok(o.strength > 0 && o.strength <= 1, `strength ${o.strength}`);
    assert.ok(o.confidence > 0 && o.confidence <= 1, `confidence ${o.confidence}`);
  }
});

test('snare-only: broadband mid+high hits are snares, no kicks', () => {
  const { hit, payload } = makePayload(3.5);
  [0.5, 1.5, 2.5].forEach((t) => hit(t, SNARE));
  const onsets = classifyDrumOnsets(payload);
  assert.deepEqual(kindsAt(onsets), ['snare@0.50', 'snare@1.50', 'snare@2.50']);
});

test('simultaneous kick+snare keeps both labels at the same time', () => {
  const { hit, payload } = makePayload(3);
  hit(0.5, KICK);
  hit(1.0, { low: 1, mid: 0.8, high: 0.9 }); // layered hit
  hit(1.5, SNARE);
  hit(2.0, { low: 1, mid: 0.8, high: 0.9 });
  const onsets = classifyDrumOnsets(payload);
  assert.deepEqual(kindsAt(onsets), [
    'kick@0.50',
    'kick@1.00',
    'snare@1.00',
    'snare@1.50',
    'kick@2.00',
    'snare@2.00',
  ]);
});

test('strength orders quiet vs loud hits of the same kind', () => {
  const { hit, payload } = makePayload(3);
  hit(0.5, { low: 0.3, mid: 0.04, high: 0.01 });
  hit(1.5, KICK);
  const onsets = classifyDrumOnsets(payload);
  assert.equal(onsets.length, 2);
  assert.ok(onsets[0].strength < onsets[1].strength);
  assert.equal(onsets[1].strength, 1);
});

test('silence yields no onsets', () => {
  const { payload } = makePayload(2);
  assert.deepEqual(classifyDrumOnsets(payload), []);
});

test('sustained bass: one attack, no repeats while held', () => {
  const { payload } = makePayload(4);
  for (let i = Math.round(0.5 / HOP); i < Math.round(3.5 / HOP); i++) {
    payload.low[i] = 0.9;
    payload.mid[i] = 0.1;
  }
  assert.deepEqual(kindsAt(classifyDrumOnsets(payload)), ['kick@0.50']);
});

test('bass already sounding at frame 0 yields nothing', () => {
  const { payload } = makePayload(2);
  payload.low.fill(0.9);
  assert.deepEqual(classifyDrumOnsets(payload), []);
});

test('slow swell yields no onset', () => {
  const { payload } = makePayload(3);
  const frames = payload.low.length;
  for (let i = 0; i < frames; i++) {
    const t = i * HOP;
    // Smooth 1.5s swell up, then hold.
    const x = Math.min(1, Math.max(0, (t - 0.5) / 1.5));
    const swell = Math.sin((x * Math.PI) / 2) ** 2;
    payload.low[i] = swell;
    payload.mid[i] = 0.6 * swell;
    payload.high[i] = 0.5 * swell;
  }
  assert.deepEqual(classifyDrumOnsets(payload), []);
});

test('dense hits respect the ~90ms per-kind refractory', () => {
  const { hit, payload } = makePayload(3);
  for (let t = 0.5; t < 2.5; t += 0.04) hit(t, KICK);
  const onsets = classifyDrumOnsets(payload).filter((o) => o.kind === 'kick');
  assert.ok(onsets.length >= 10 && onsets.length <= 23, `count ${onsets.length}`);
  for (let i = 1; i < onsets.length; i++) {
    const gap = onsets[i].timeSeconds - onsets[i - 1].timeSeconds;
    assert.ok(gap >= 0.09 - 1e-9, `gap ${gap} at ${onsets[i].timeSeconds}`);
  }
});

test('junk payloads sanitize to [] and never throw', () => {
  const junk = [
    null,
    undefined,
    42,
    'kick',
    {},
    { hopSeconds: 0, low: [1], mid: [1], high: [1] },
    { hopSeconds: -0.01, low: [1, 2, 3], mid: [1, 2, 3], high: [1, 2, 3] },
    { hopSeconds: NaN, low: [1, 2, 3], mid: [1, 2, 3], high: [1, 2, 3] },
    { hopSeconds: HOP, low: 'nope', mid: [], high: [] },
    { hopSeconds: HOP, low: [], mid: [], high: [] },
    { hopSeconds: HOP, low: [0, 1], mid: [0, 1], high: [0, 1] },
  ];
  for (const payload of junk) {
    assert.deepEqual(classifyDrumOnsets(payload), [], JSON.stringify(payload));
  }
});

test('NaN/Infinity/negative samples are cleaned, real hits survive', () => {
  const { hit, payload } = makePayload(2);
  hit(0.5, KICK);
  hit(1.5, KICK);
  payload.low[10] = NaN;
  payload.mid[20] = Infinity;
  payload.high[30] = -5;
  payload.low[40] = 'loud';
  assert.deepEqual(kindsAt(classifyDrumOnsets(payload)), ['kick@0.50', 'kick@1.50']);
});

test('astronomical magnitudes cannot overflow into NaN onsets', () => {
  const { hit, payload } = makePayload(2);
  hit(0.5, { low: 1e308, mid: 1e307, high: 1e306 });
  hit(1.5, { low: 1e308, mid: 1e307, high: 1e306 });
  const onsets = classifyDrumOnsets(payload);
  for (const o of onsets) {
    assert.ok(Number.isFinite(o.strength) && Number.isFinite(o.confidence), JSON.stringify(o));
  }
});

test('mismatched band lengths read the common prefix', () => {
  const { hit, payload } = makePayload(3);
  hit(0.5, KICK);
  hit(2.5, KICK);
  payload.high = payload.high.slice(0, Math.round(1.5 / HOP));
  assert.deepEqual(kindsAt(classifyDrumOnsets(payload)), ['kick@0.50']);
});

test('typed-array bands are accepted', () => {
  const { hit, payload } = makePayload(2);
  hit(0.5, SNARE);
  hit(1.5, SNARE);
  const typed = {
    ...payload,
    low: Float32Array.from(payload.low),
    mid: Float32Array.from(payload.mid),
    high: Float32Array.from(payload.high),
  };
  assert.deepEqual(kindsAt(classifyDrumOnsets(typed)), ['snare@0.50', 'snare@1.50']);
});


// --- critic fixtures: sustained tones, layered hits, hats, dynamics -------

const NATIVE_HOP = 220 / 22050;

/** Per-hop RMS of a pure sine through the native hop window (the
 *  steady-state bandpass output is a scaled sine, so this is the
 *  envelope shape the native side really produces for a held tone). */
function tonePayload(freq, seconds, { startAt = 0.5, amp = 0.8 } = {}) {
  const frames = Math.round(seconds / NATIVE_HOP);
  const low = new Array(frames).fill(0);
  const w = 2 * Math.PI * freq;
  for (let i = 0; i < frames; i++) {
    const t0 = i * NATIVE_HOP;
    if (t0 < startAt) continue;
    const integ =
      0.5 - (Math.sin(2 * w * (t0 + NATIVE_HOP)) - Math.sin(2 * w * t0)) / (4 * w * NATIVE_HOP);
    low[i] = amp * Math.sqrt(Math.max(0, integ)) * Math.SQRT2;
  }
  return {
    hopSeconds: NATIVE_HOP,
    low,
    mid: new Array(frames).fill(0),
    high: new Array(frames).fill(0),
    durationSeconds: seconds,
  };
}

test('sustained pure tones 36-80Hz: at most the initial attack, no manufactured kicks', () => {
  for (const freq of [36, 45, 55, 65, 80]) {
    const onsets = classifyDrumOnsets(tonePayload(freq, 6));
    assert.ok(onsets.length <= 1, `${freq}Hz manufactured ${onsets.length} onsets`);
    for (const o of onsets) {
      assert.equal(o.kind, 'kick');
      assert.ok(o.timeSeconds < 0.65, `${freq}Hz repeat at ${o.timeSeconds}`);
    }
    // Already sounding at frame 0: nothing at all.
    assert.deepEqual(classifyDrumOnsets(tonePayload(freq, 6, { startAt: 0 })), [], `${freq}Hz`);
  }
});

test('ripple-modulated sustained bass manufactures nothing', () => {
  for (const rippleHz of [3, 7, 13, 29]) {
    const { payload } = makePayload(6);
    for (let i = 0; i < payload.low.length; i++) {
      payload.low[i] = 0.8 * (1 + 0.09 * Math.sin(2 * Math.PI * rippleHz * i * HOP));
    }
    assert.deepEqual(classifyDrumOnsets(payload), [], `ripple ${rippleHz}Hz`);
  }
});

test('trap 808: kick + decaying rippling sub retriggers cleanly, no extras', () => {
  const frames = Math.round(8 / NATIVE_HOP);
  const low = new Array(frames).fill(0);
  const mid = new Array(frames).fill(0);
  const high = new Array(frames).fill(0);
  const w = 2 * Math.PI * 50;
  for (let i = 0; i < frames; i++) {
    const t = i * NATIVE_HOP;
    if (t < 0.5) continue;
    const since = (t - 0.5) % 1;
    const integ =
      0.5 - (Math.sin(2 * w * (t + NATIVE_HOP)) - Math.sin(2 * w * t)) / (4 * w * NATIVE_HOP);
    low[i] = Math.max(
      0.7 * Math.exp(-since / 0.35) * Math.sqrt(Math.max(0, integ)) * Math.SQRT2,
      Math.exp(-since / 0.03),
    );
    mid[i] = 0.15 * Math.exp(-since / 0.03);
    high[i] = 0.05 * Math.exp(-since / 0.03);
  }
  const onsets = classifyDrumOnsets({
    hopSeconds: NATIVE_HOP, low, mid, high, durationSeconds: 8,
  });
  // Ripple phase can shift the flux peak by a hop; count and
  // approximate placement are the contract.
  assert.equal(onsets.length, 8);
  onsets.forEach((o, i) => {
    assert.equal(o.kind, 'kick');
    assert.ok(Math.abs(o.timeSeconds - (0.5 + i)) <= 0.02, `onset ${i} at ${o.timeSeconds}`);
  });
});

test('snare/clap layered on a kick keeps both labels (critic flux ratios)', () => {
  const { hit, payload } = makePayload(4);
  // Flux l/m/h ≈ .436/.318/.142 — the old h>=0.5*l gate rejected the snare.
  for (const t of [0.5, 1.5, 2.5]) hit(t, { low: 0.436, mid: 0.318, high: 0.142 }, 0.05);
  assert.deepEqual(kindsAt(classifyDrumOnsets(payload)), [
    'kick@0.50', 'snare@0.50', 'kick@1.50', 'snare@1.50', 'kick@2.50', 'snare@2.50',
  ]);
});

test('kick+hat does not become a snare (critic flux ratios)', () => {
  const { hit, payload } = makePayload(4);
  // h/l = .20, h/m = .28 — both under the snare gate.
  for (const t of [0.5, 1.5, 2.5]) hit(t, { low: 1, mid: 0.714, high: 0.2 }, 0.05);
  assert.deepEqual(kindsAt(classifyDrumOnsets(payload)), [
    'kick@0.50', 'kick@1.50', 'kick@2.50',
  ]);
});

test('four-on-the-floor + backbeat at 128bpm: exact labels', () => {
  const { hit, payload } = makePayload(8);
  const beat = 60 / 128;
  for (let b = 0; b < 12; b++) {
    const t = 0.5 + b * beat;
    hit(t, KICK);
    if (b % 2 === 1) hit(t, SNARE);
  }
  const onsets = classifyDrumOnsets(payload);
  assert.equal(onsets.filter((o) => o.kind === 'kick').length, 12);
  assert.equal(onsets.filter((o) => o.kind === 'snare').length, 6);
});

test('dense 16th hats over kick+snare: hats never become snares', () => {
  const { hit, payload } = makePayload(8.6);
  const beat = 60 / 140;
  for (let b = 0; b < 16; b++) {
    const t = 0.5 + b * beat;
    hit(t, KICK);
    if (b % 4 === 1 || b % 4 === 3) hit(t, SNARE);
    for (let sIdx = 1; sIdx < 4; sIdx++) {
      hit(t + (sIdx * beat) / 4, { low: 0, mid: 0.06, high: 0.35 }, 0.02);
    }
  }
  const onsets = classifyDrumOnsets(payload);
  assert.equal(onsets.filter((o) => o.kind === 'kick').length, 16);
  assert.equal(onsets.filter((o) => o.kind === 'snare').length, 8);
});

test('hats alone with mid bleed: no snare machine-gun', () => {
  const { hit, payload } = makePayload(4);
  for (let t = 0.5; t < 3.5; t += 0.107) hit(t, { low: 0, mid: 0.1, high: 0.4 }, 0.02);
  assert.deepEqual(classifyDrumOnsets(payload), []);
});

test('clap alone reads as snare; bass pluck reads as kick (documented limits)', () => {
  const clap = makePayload(4);
  for (const t of [0.5, 1.5, 2.5]) clap.hit(t, { low: 0.05, mid: 0.6, high: 0.8 }, 0.07);
  assert.deepEqual(kindsAt(classifyDrumOnsets(clap.payload)), [
    'snare@0.50', 'snare@1.50', 'snare@2.50',
  ]);
  const pluck = makePayload(4);
  for (const t of [0.5, 1.0, 1.5, 2.0]) pluck.hit(t, { low: 0.9, mid: 0.2, high: 0.02 }, 0.18);
  assert.deepEqual(kindsAt(classifyDrumOnsets(pluck.payload)), [
    'kick@0.50', 'kick@1.00', 'kick@1.50', 'kick@2.00',
  ]);
});

test('quiet intro at 5% of the drop peak still registers', () => {
  const { hit, payload } = makePayload(10);
  for (const t of [0.5, 1.5, 2.5, 3.5]) hit(t, { low: 0.05, mid: 0.006, high: 0.002 });
  for (let t = 5; t < 9.5; t += 0.5) hit(t, KICK);
  const onsets = classifyDrumOnsets(payload);
  assert.deepEqual(
    onsets.slice(0, 4).map((o) => o.timeSeconds),
    [0.5, 1.5, 2.5, 3.5],
  );
  assert.equal(onsets.length, 13);
});

// --- filter-realistic ring-up fixtures (gate calibration) --------------------
//
// Native band envelopes do not jump instantly: each band rings up
// (low slowest) then decays, so peak fluxes land on different
// frames — a snare's low flux peaks ~50ms after its mid/high flux.
// Amplitudes below are calibrated so PEAK fluxes match measured
// filter-realistic ratios: snare l/m/h ≈ 0.13/0.17/0.16 (low share
// ~29%, just under the 32% kick gate), kick ≈ 1.0/0.12/0.04,
// hat ≈ 0.03/0.10/0.39 (low bleed included). Same-frame gate
// comparison misread all three: snare-alone and hats-alone
// manufactured kicks at the delayed low peak, and a snare layered
// on a kick (even full-amp) never kept its label.

const RING_SHAPE = {
  low: { rise: 0.03, decay: 0.12 },
  mid: { rise: 0.015, decay: 0.06 },
  high: { rise: 0.008, decay: 0.04 },
};
const REAL_KICK = { low: 4.9, mid: 0.36, high: 0.08 };
const REAL_SNARE = { low: 0.64, mid: 0.51, high: 0.33 };
const REAL_HAT = { low: 0.15, mid: 0.3, high: 0.8 };

/** Additive ring-up hit painter (layered hits sum, unlike `hit`). */
function makeRingPayload(seconds) {
  const frames = Math.round(seconds / HOP);
  const bands = {
    low: new Array(frames).fill(0),
    mid: new Array(frames).fill(0),
    high: new Array(frames).fill(0),
  };
  const ringHit = (t, amps, scale = 1) => {
    const start = Math.round(t / HOP);
    for (let i = start; i < frames; i++) {
      const dt = (i - start) * HOP;
      if (dt > 1.2) break;
      for (const band of ['low', 'mid', 'high']) {
        const { rise, decay } = RING_SHAPE[band];
        bands[band][i] += scale * (amps[band] || 0) * (Math.exp(-dt / decay) - Math.exp(-dt / rise));
      }
    }
  };
  return { ringHit, bands, payload: { hopSeconds: HOP, ...bands, durationSeconds: seconds } };
}

const kindCounts = (onsets) => ({
  kick: onsets.filter((o) => o.kind === 'kick').length,
  snare: onsets.filter((o) => o.kind === 'snare').length,
});

test('realistic snare alone: snares only, no spurious kick at the delayed low peak', () => {
  const { ringHit, payload } = makeRingPayload(4);
  [0.5, 1.5, 2.5, 3.5].forEach((t) => ringHit(t, REAL_SNARE));
  const onsets = classifyDrumOnsets(payload);
  assert.deepEqual(kindCounts(onsets), { kick: 0, snare: 4 });
  onsets.forEach((o, i) => {
    assert.ok(Math.abs(o.timeSeconds - (0.5 + i)) <= 0.03, `snare ${i} at ${o.timeSeconds}`);
  });
});

test('realistic kick alone: kicks only', () => {
  const { ringHit, payload } = makeRingPayload(4);
  [0.5, 1.5, 2.5].forEach((t) => ringHit(t, REAL_KICK));
  assert.deepEqual(kindCounts(classifyDrumOnsets(payload)), { kick: 3, snare: 0 });
});

test('realistic hats alone: low bleed manufactures no kicks, shape makes no snares', () => {
  for (const spacing of [0.107, 0.214]) {
    const { ringHit, payload } = makeRingPayload(4);
    for (let t = 0.5; t < 3.5; t += spacing) ringHit(t, REAL_HAT);
    assert.deepEqual(classifyDrumOnsets(payload), [], `spacing ${spacing}`);
  }
});

test('moderate snare layered on a kick keeps both labels (0.45x and 0.3x)', () => {
  for (const scale of [1, 0.45, 0.3]) {
    const { ringHit, payload } = makeRingPayload(5);
    [0.5, 1.5, 2.5, 3.5].forEach((t) => {
      ringHit(t, REAL_KICK);
      ringHit(t, REAL_SNARE, scale);
    });
    assert.deepEqual(
      kindCounts(classifyDrumOnsets(payload)),
      { kick: 4, snare: 4 },
      `snare scale ${scale}`,
    );
  }
});

test('realistic groove 140bpm: 4-floor kicks, backbeat snares, 16th hats', () => {
  const { ringHit, payload } = makeRingPayload(8.6);
  const beat = 60 / 140;
  for (let b = 0; b < 16; b++) {
    const t = 0.5 + b * beat;
    ringHit(t, REAL_KICK);
    if (b % 4 === 1 || b % 4 === 3) ringHit(t, REAL_SNARE);
    for (let sIdx = 1; sIdx < 4; sIdx++) ringHit(t + (sIdx * beat) / 4, REAL_HAT, 0.7);
  }
  assert.deepEqual(kindCounts(classifyDrumOnsets(payload)), { kick: 16, snare: 8 });
});

test('realistic snares over a sustained sub: ripple does not manufacture kicks', () => {
  for (const freq of [36, 45, 65]) {
    const { ringHit, bands, payload } = makeRingPayload(4);
    const w = 2 * Math.PI * freq;
    for (let i = 0; i < bands.low.length; i++) {
      const t0 = i * HOP;
      const integ =
        0.5 - (Math.sin(2 * w * (t0 + HOP)) - Math.sin(2 * w * t0)) / (4 * w * HOP);
      bands.low[i] += 0.8 * Math.sqrt(Math.max(0, integ)) * Math.SQRT2;
    }
    [0.5, 1.5, 2.5, 3.5].forEach((t) => ringHit(t, REAL_SNARE));
    assert.deepEqual(
      kindCounts(classifyDrumOnsets(payload)),
      { kick: 0, snare: 4 },
      `${freq}Hz sub`,
    );
  }
});

test('hop outside [0.001, 0.1] is junk; oversized payloads are capped, not fatal', () => {
  const { hit, payload } = makePayload(2);
  hit(0.5, KICK);
  assert.deepEqual(classifyDrumOnsets({ ...payload, hopSeconds: 0.0005 }), []);
  assert.deepEqual(classifyDrumOnsets({ ...payload, hopSeconds: 0.2 }), []);
  const frames = 300_000;
  const low = new Array(frames).fill(0);
  low[50] = 1; // a hit inside the cap
  const capped = classifyDrumOnsets({
    hopSeconds: HOP,
    low,
    mid: new Array(frames).fill(0),
    high: new Array(frames).fill(0),
    durationSeconds: frames * HOP,
  });
  assert.ok(Array.isArray(capped));
});

// --- sections ---------------------------------------------------------------

const onset = (timeSeconds, kind = 'kick', strength = 0.8) => ({
  timeSeconds,
  kind,
  strength,
  confidence: 0.9,
});

function assertContiguous(sections, start, end) {
  assert.ok(Array.isArray(sections) && sections.length >= 2);
  assert.equal(sections[0].startSeconds, start);
  assert.equal(sections[sections.length - 1].endSeconds, end);
  sections.forEach((s, i) => {
    assert.equal(s.index, i);
    assert.ok(
      s.endSeconds - s.startSeconds >= DRUM_MIN_SECTION_SECONDS - 1e-9,
      `section ${i} too short: ${s.endSeconds - s.startSeconds}`,
    );
    assert.ok(s.energy >= 0 && s.energy <= 1, `energy ${s.energy}`);
    if (i > 0) assert.equal(s.startSeconds, sections[i - 1].endSeconds);
  });
}

test('sections: boundaries at onsets + region ends, absolute seconds', () => {
  const onsets = [onset(10.5, 'kick', 0.6), onset(11.5, 'kick', 1), onset(12.5, 'kick', 0.3)];
  const sections = drumSectionsForRegion(onsets, 'kick', 10, 14);
  assertContiguous(sections, 10, 14);
  assert.deepEqual(
    sections.map((s) => [s.startSeconds, s.endSeconds]),
    [
      [10, 10.5],
      [10.5, 11.5],
      [11.5, 12.5],
      [12.5, 14],
    ],
  );
  // Lead-in energy comes from the onset closing it; others from their own.
  assert.deepEqual(sections.map((s) => s.energy), [0.6, 0.6, 1, 0.3]);
});

test('sections: mode filters kinds; both uses either, dedupes times', () => {
  const onsets = [
    onset(0.5, 'kick'),
    onset(1.0, 'snare'),
    onset(1.0, 'kick', 0.4),
    onset(1.5, 'snare'),
  ];
  const kicks = drumSectionsForRegion(onsets, 'kick', 0, 2);
  assertContiguous(kicks, 0, 2);
  assert.deepEqual(kicks.map((s) => s.startSeconds), [0, 0.5, 1.0]);

  const snares = drumSectionsForRegion(onsets, 'snare', 0, 2);
  assertContiguous(snares, 0, 2);
  assert.deepEqual(snares.map((s) => s.startSeconds), [0, 1.0, 1.5]);

  const both = drumSectionsForRegion(onsets, 'both', 0, 2);
  assertContiguous(both, 0, 2);
  assert.deepEqual(both.map((s) => s.startSeconds), [0, 0.5, 1.0, 1.5]);
  // Simultaneous pair at 1.0: energy is the stronger of the two.
  assert.equal(both[2].energy, 0.8);
});

test('sections: close onsets merge to the minimum section length', () => {
  const onsets = [onset(0.5), onset(0.54), onset(0.58), onset(1.5)];
  const sections = drumSectionsForRegion(onsets, 'kick', 0, 2);
  assertContiguous(sections, 0, 2);
  assert.deepEqual(sections.map((s) => s.startSeconds), [0, 0.5, 1.5]);
});

test('sections: stronger onset replaces a weak boundary inside the minimum window', () => {
  const onsets = [onset(0.5, 'kick', 0.2), onset(0.55, 'snare', 0.95), onset(1.5, 'kick', 0.8)];
  const sections = drumSectionsForRegion(onsets, 'both', 0, 2);
  assertContiguous(sections, 0, 2);
  assert.deepEqual(sections.map((s) => s.startSeconds), [0, 0.55, 1.5]);
  // Reverse: a weak onset after a strong boundary stays merged away.
  const reverse = [onset(0.5, 'kick', 0.95), onset(0.55, 'snare', 0.2), onset(1.5, 'kick', 0.8)];
  assert.deepEqual(
    drumSectionsForRegion(reverse, 'both', 0, 2).map((s) => s.startSeconds),
    [0, 0.5, 1.5],
  );
});

test('sections: onset just before region end merges into the tail', () => {
  const onsets = [onset(0.5), onset(1.0), onset(1.96)];
  const sections = drumSectionsForRegion(onsets, 'kick', 0, 2);
  assertContiguous(sections, 0, 2);
  assert.deepEqual(sections.map((s) => s.startSeconds), [0, 0.5, 1.0]);
});

test('sections: onsets outside the region are ignored', () => {
  const onsets = [onset(-1), onset(0.5), onset(1.5), onset(99)];
  const sections = drumSectionsForRegion(onsets, 'kick', 0, 2);
  assertContiguous(sections, 0, 2);
  assert.deepEqual(sections.map((s) => s.startSeconds), [0, 0.5, 1.5]);
});

test('sections: null when fewer than 2 usable onsets', () => {
  assert.equal(drumSectionsForRegion([], 'kick', 0, 4), null);
  assert.equal(drumSectionsForRegion([onset(1)], 'kick', 0, 4), null);
  // Two onsets, but the mode selects only one of them.
  assert.equal(drumSectionsForRegion([onset(1, 'kick'), onset(2, 'snare')], 'kick', 0, 4), null);
  // Both usable onsets outside the region.
  assert.equal(drumSectionsForRegion([onset(5), onset(6)], 'kick', 0, 4), null);
});

test('sections: null when merging would leave a single section', () => {
  // Two usable onsets, both crammed against the region start.
  assert.equal(drumSectionsForRegion([onset(0), onset(0.04)], 'kick', 0, 4), null);
});

test('sections: invalid region / junk onsets yield null, never throw', () => {
  assert.equal(drumSectionsForRegion([onset(1), onset(2)], 'kick', 4, 4), null);
  assert.equal(drumSectionsForRegion([onset(1), onset(2)], 'kick', 4, 2), null);
  assert.equal(drumSectionsForRegion([onset(1), onset(2)], 'kick', NaN, 4), null);
  assert.equal(drumSectionsForRegion([onset(1), onset(2)], 'kick', 0, Infinity), null);
  assert.equal(drumSectionsForRegion(null, 'kick', 0, 4), null);
  assert.equal(drumSectionsForRegion([null, { timeSeconds: 'x' }, onset(1)], 'kick', 0, 4), null);
});

// --- loader cache (no native engine under Node) ------------------------------

test('loader resolves null without the native engine; status says unavailable', async () => {
  assert.equal(drumOnsetsStatus('file:///song.m4a'), 'idle');
  assert.equal(peekDrumOnsets('file:///song.m4a'), null);
  assert.equal(await loadDrumOnsets('file:///song.m4a'), null);
  assert.equal(drumOnsetsStatus('file:///song.m4a'), 'unavailable');
  // Unavailable is not negative-cached (the check is cheap): a
  // second call re-checks and still resolves null here.
  assert.equal(await loadDrumOnsets('file:///song.m4a'), null);
  assert.equal(drumOnsetsStatus('file:///song.m4a'), 'unavailable');
  assert.equal(peekDrumOnsets('file:///song.m4a'), null);
});

test('loader rejects junk uris softly; warmUp never throws', async () => {
  assert.equal(await loadDrumOnsets(''), null);
  assert.equal(await loadDrumOnsets(null), null);
  assert.equal(peekDrumOnsets(undefined), null);
  assert.equal(drumOnsetsStatus(null), 'idle');
  warmUpDrumOnsets('file:///song.m4a');
  warmUpDrumOnsets(null);
});

// --- loader cache (injected analyser) ----------------------------------------

function kickPayload() {
  const { hit, payload } = makePayload(2);
  hit(0.5, KICK);
  hit(1.5, KICK);
  return payload;
}

test('loader: success (incl. empty) is cached, status ready, concurrent calls dedupe', async () => {
  let calls = 0;
  __setDrumBandAnalyzerForTests(async () => {
    calls++;
    await new Promise((r) => setTimeout(r, 5));
    return kickPayload();
  });
  try {
    const [a, b] = await Promise.all([
      loadDrumOnsets('file:///a.m4a'),
      loadDrumOnsets('file:///a.m4a'),
    ]);
    assert.equal(calls, 1, 'concurrent loads share one analysis');
    assert.equal(a, b);
    assert.equal(a.length, 2);
    assert.equal(drumOnsetsStatus('file:///a.m4a'), 'ready');
    assert.equal(peekDrumOnsets('file:///a.m4a'), a);
    assert.equal(await loadDrumOnsets('file:///a.m4a'), a);
    assert.equal(calls, 1, 'cached success does not re-decode');
  } finally {
    __setDrumBandAnalyzerForTests(undefined);
  }
});

test('loader: failure is negative-cached; force retries; cooldown expiry retries', async () => {
  let calls = 0;
  let fail = true;
  __setDrumBandAnalyzerForTests(async () => {
    calls++;
    return fail ? null : kickPayload();
  });
  const realNow = Date.now;
  try {
    assert.equal(await loadDrumOnsets('file:///bad.m4a'), null);
    assert.equal(drumOnsetsStatus('file:///bad.m4a'), 'failed');
    // Passive warm-up / load inside the cooldown: no re-decode.
    warmUpDrumOnsets('file:///bad.m4a');
    assert.equal(await loadDrumOnsets('file:///bad.m4a'), null);
    assert.equal(calls, 1);
    // Explicit force retry bypasses the cooldown.
    fail = false;
    const forced = await loadDrumOnsets('file:///bad.m4a', { force: true });
    assert.equal(calls, 2);
    assert.equal(forced.length, 2);
    assert.equal(drumOnsetsStatus('file:///bad.m4a'), 'ready');

    // A fresh failure retries passively once the cooldown lapses.
    fail = true;
    assert.equal(await loadDrumOnsets('file:///bad2.m4a'), null);
    assert.equal(calls, 3);
    Date.now = () => realNow() + DRUM_ONSETS_RETRY_COOLDOWN_MS + 1;
    fail = false;
    const afterCooldown = await loadDrumOnsets('file:///bad2.m4a');
    assert.equal(calls, 4);
    assert.equal(afterCooldown.length, 2);
  } finally {
    Date.now = realNow;
    __setDrumBandAnalyzerForTests(undefined);
  }
});

test('loader: peek touches the LRU so a shuffled-on track survives eviction', async () => {
  __setDrumBandAnalyzerForTests(async () => kickPayload());
  try {
    for (let i = 0; i < 24; i++) await loadDrumOnsets(`file:///t${i}.m4a`);
    assert.ok(peekDrumOnsets('file:///t0.m4a'), 't0 cached');
    await loadDrumOnsets('file:///t24.m4a'); // 25th: evicts the LRU entry
    assert.ok(peekDrumOnsets('file:///t0.m4a'), 'peeked t0 survives');
    assert.equal(peekDrumOnsets('file:///t1.m4a'), null, 't1 was evicted');
    assert.equal(drumOnsetsStatus('file:///t1.m4a'), 'idle');
  } finally {
    __setDrumBandAnalyzerForTests(undefined);
  }
});
