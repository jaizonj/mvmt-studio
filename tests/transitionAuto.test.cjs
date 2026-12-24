/**
 * Node tests for transition auto mode + beat sync
 * (src/lib/transitionAuto.ts).
 * Run with: npm run test:transition-auto
 * (tsc compiles the pure modules into tests/.build-transition-auto,
 * then node --test runs this file against the compiled JS.)
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  planAutoTransitions,
  applyAutoTransitions,
  applyAutoTransitionAt,
  beatGridFrame,
  AUTO_MIN_DURATION_FRAMES,
  AUTO_MAX_DURATION_FRAMES,
} = require('./.build-transition-auto/src/lib/transitionAuto.js');
const { emptyEdl, layoutSegments, transitionWindows, resolvedTransitionKind } =
  require('./.build-transition-auto/src/lib/edl.js');
const { getTransition } = require('./.build-transition-auto/src/lib/transitions.js');

const FPS = 30; // 120bpm grid: beat = 15f, half-beat = 7.5f, phrase = 120f

/** EDL from segment durations; takes cycle, sources run continuously per position. */
function makeEdl(durations, takes = ['a', 'b', 'c'], regionStartFrame = 0) {
  const base = {
    ...emptyEdl(FPS),
    audio: { uri: 'song.mp3', regionStartFrame, volume: 1 },
  };
  let source = 0;
  return layoutSegments(
    durations.map((d, i) => {
      const seg = {
        id: `seg-${i + 1}`,
        takeId: takes[i % takes.length],
        sourceStartFrame: source,
        durationFrames: d,
      };
      source += d;
      return seg;
    }),
    base,
  );
}

const sections = (energy, endSeconds = 60) => [
  { index: 0, startSeconds: 0, endSeconds, energy },
];

/** Is `frame` a beat/half-beat grid frame for this anchor/bpm? */
function onGrid(frame, anchorTimelineFrame = 0, bpm = 120) {
  for (let step = -4; step < 400; step += 1) {
    if (beatGridFrame(anchorTimelineFrame, bpm, FPS, step) === frame) return true;
  }
  return false;
}

test('auto: total length, timing and sources are untouched; input not mutated', () => {
  const edl = makeEdl([60, 60, 60, 60, 60, 60]);
  edl.segments[0].transitionIn = { kind: 'dip', durationFrames: 12 };
  const snapshot = JSON.stringify(edl);
  const { edl: out, decisions } = applyAutoTransitions(edl, {
    seed: 7,
    sections: sections(0.3),
    intensity: 1,
  });
  assert.equal(JSON.stringify(edl), snapshot, 'input EDL mutated');
  assert.equal(out.totalFrames, edl.totalFrames);
  assert.equal(out.segments.length, edl.segments.length);
  out.segments.forEach((seg, i) => {
    const orig = edl.segments[i];
    assert.equal(seg.timelineStartFrame, orig.timelineStartFrame);
    assert.equal(seg.durationFrames, orig.durationFrames);
    assert.equal(seg.sourceStartFrame, orig.sourceStartFrame);
    assert.equal(seg.takeId, orig.takeId);
  });
  assert.equal(out.segments[0].transitionIn, undefined, 'first cut has no entry boundary');
  assert.equal(decisions.length, edl.segments.length - 1);
});

test('auto: every chosen transition starts on the beat/half-beat grid and renders as planned', () => {
  for (const bpm of [90, 120, 128, 140]) {
    for (let seed = 1; seed <= 10; seed += 1) {
      const edl = makeEdl([45, 75, 60, 90, 52, 68, 60, 60]);
      const { edl: out, decisions } = applyAutoTransitions(edl, {
        seed,
        bpm,
        sections: sections(0.35),
        intensity: 1,
      });
      const windows = transitionWindows(out);
      const byIndex = new Map(windows.map((w) => [w.inIndex, w]));
      for (const d of decisions) {
        if (d.kind === 'none') {
          assert.equal(d.durationFrames, 0);
          assert.equal(out.segments[d.segmentIndex].transitionIn, undefined);
          continue;
        }
        assert.equal(d.beatAlignedStart, true);
        assert.ok(onGrid(d.startFrame, 0, bpm), `start ${d.startFrame} off grid @${bpm}bpm seed ${seed}`);
        assert.equal(d.startFrame, d.boundaryFrame - d.durationFrames / 2);
        assert.equal(d.endFrame, d.boundaryFrame + d.durationFrames / 2);
        assert.ok(d.durationFrames >= AUTO_MIN_DURATION_FRAMES);
        assert.ok(d.durationFrames <= AUTO_MAX_DURATION_FRAMES);
        assert.equal(d.durationFrames % 2, 0);
        // The native-facing window is exactly the planned window —
        // no clamping surprises, so preview == export == plan.
        const w = byIndex.get(d.segmentIndex);
        assert.ok(w, 'planned transition missing from transitionWindows');
        // Stored 'crossfade' resolves to catalog 'cross-dissolve'.
        assert.equal(w.kind, d.kind === 'crossfade' ? 'cross-dissolve' : d.kind);
        assert.equal(w.halfFrames, d.durationFrames / 2);
        assert.equal(w.boundaryFrame, d.boundaryFrame);
      }
      // Windows never overlap.
      for (let i = 0; i + 1 < windows.length; i += 1) {
        assert.ok(
          windows[i].boundaryFrame + windows[i].halfFrames <=
            windows[i + 1].boundaryFrame - windows[i + 1].halfFrames,
        );
      }
    }
  }
});

test('auto: deterministic per seed; different seeds vary the plan', () => {
  const edl = makeEdl(Array(16).fill(60));
  const opts = { sections: sections(0.45) };
  const a = planAutoTransitions(edl, { ...opts, seed: 42 });
  const b = planAutoTransitions(edl, { ...opts, seed: 42 });
  assert.deepEqual(a, b);
  const plans = new Set(
    [1, 2, 3, 4, 5, 6].map((seed) =>
      planAutoTransitions(edl, { ...opts, seed })
        .map((d) => `${d.kind}:${d.durationFrames}`)
        .join('|'),
    ),
  );
  assert.ok(plans.size > 1, 'seed should change some decisions');
});

test('auto: density is selective at normal cut rate, not a transition on every cut', () => {
  const edl = makeEdl(Array(16).fill(60)); // 2s cuts
  for (let seed = 1; seed <= 8; seed += 1) {
    const decisions = planAutoTransitions(edl, { seed, sections: sections(0.45) });
    const chosen = decisions.filter((d) => d.kind !== 'none').length;
    assert.ok(chosen >= 2, `seed ${seed}: too few transitions (${chosen})`);
    assert.ok(chosen <= 10, `seed ${seed}: too many transitions (${chosen}/15)`);
  }
});

test('auto: calm even-energy cut dissolves (crossfade), beat-aligned', () => {
  const edl = makeEdl([30, 90, 90]); // boundary at beat 2
  const [d] = planAutoTransitions(edl, { seed: 1, sections: sections(0.15), intensity: 1 });
  assert.equal(d.kind, 'crossfade');
  assert.ok(onGrid(d.startFrame));
  assert.ok(d.reasons.includes('calm'));
});

test('auto: phrase boundary + energy fall + lyric line start dips', () => {
  const edl = makeEdl([120, 120]); // boundary = phrase (beat 8)
  const secs = [
    { index: 0, startSeconds: 0, endSeconds: 4, energy: 0.85 },
    { index: 1, startSeconds: 4, endSeconds: 8, energy: 0.2 },
  ];
  const [d] = planAutoTransitions(edl, {
    seed: 1,
    sections: secs,
    lyricLines: [{ startFrame: 120, endFrame: 210 }],
    intensity: 1,
  });
  assert.equal(d.kind, 'dip');
  assert.equal(d.onPhraseBoundary, true);
  assert.equal(d.lyricBoundary, 'line-start');
  assert.ok(d.energyDelta <= -0.3);
  assert.ok(onGrid(d.startFrame));
});

test('auto: energy surge keeps the hard cut for most seeds; calm earns one', () => {
  const edl = makeEdl([60, 60]);
  const surge = [
    { index: 0, startSeconds: 0, endSeconds: 2, energy: 0.4 },
    { index: 1, startSeconds: 2, endSeconds: 4, energy: 0.95 },
  ];
  let surgeNone = 0;
  let calmSome = 0;
  for (let seed = 1; seed <= 60; seed += 1) {
    if (planAutoTransitions(edl, { seed, sections: surge })[0].kind === 'none') surgeNone += 1;
    if (planAutoTransitions(edl, { seed, sections: sections(0.15) })[0].kind !== 'none') calmSome += 1;
  }
  assert.ok(surgeNone >= 45, `surge hard-cut only ${surgeNone}/60`);
  assert.ok(calmSome >= 45, `calm transition only ${calmSome}/60`);
});

test('auto: seamless same-take boundary never gets a transition', () => {
  // Same take, source continuous across both boundaries.
  const edl = makeEdl([60, 60, 60], ['a']);
  for (let seed = 1; seed <= 20; seed += 1) {
    const decisions = planAutoTransitions(edl, { seed, sections: sections(0.2), intensity: 1 });
    assert.ok(decisions.every((d) => d.kind === 'none' && d.seamlessSameTake));
  }
});

test('auto: mid-lyric cut stays clean; lyric edge is detected with offset', () => {
  const edl = makeEdl([60, 60]); // boundary frame 60
  const [mid] = planAutoTransitions(edl, {
    seed: 1,
    sections: sections(0.5),
    lyricLines: [{ startFrame: 15, endFrame: 105 }],
    intensity: 1,
  });
  assert.equal(mid.lyricBoundary, 'mid-line');
  assert.equal(mid.kind, 'none');

  const [edge] = planAutoTransitions(edl, {
    seed: 1,
    sections: sections(0.5),
    lyricLines: [{ startFrame: 30, endFrame: 90 }],
    lyricOffsetFrames: 30, // rendered line is 60..120 — edge at the cut
    intensity: 1,
  });
  assert.equal(edge.lyricBoundary, 'line-start');
});

test('auto: too-short neighbours and single/empty cuts stay hard', () => {
  const rapid = makeEdl([5, 5, 5, 5]);
  assert.ok(
    planAutoTransitions(rapid, { seed: 1, sections: sections(0.2), intensity: 1 }).every(
      (d) => d.kind === 'none',
    ),
  );
  assert.deepEqual(planAutoTransitions(makeEdl([120]), { seed: 1 }), []);
  assert.deepEqual(planAutoTransitions(emptyEdl(FPS), { seed: 1 }), []);
});

test('auto: grid anchors at the region start by default; explicit anchor is honoured', () => {
  const regionStartFrame = 300;
  const edl = makeEdl([60, 60, 60, 60], ['a', 'b'], regionStartFrame);
  const decisions = planAutoTransitions(edl, {
    seed: 3,
    sections: sections(0.25, 30),
    intensity: 1,
  });
  // Sections are absolute track time; region starts at 10s.
  for (const d of decisions) {
    if (d.kind !== 'none') assert.ok(onGrid(d.startFrame, 0), 'start off region-anchored grid');
  }
  const shifted = planAutoTransitions(edl, {
    seed: 3,
    sections: sections(0.25, 30),
    intensity: 1,
    beatAnchorSongFrame: regionStartFrame + 4, // grid 4f later
  });
  for (const d of shifted) {
    if (d.kind !== 'none') assert.ok(onGrid(d.startFrame, 4), 'start off explicit-anchor grid');
  }
});

test('auto: preserveExisting keeps manual transitions; default replaces them', () => {
  const edl = makeEdl([60, 60, 60]);
  edl.segments[1].transitionIn = { kind: 'dip', durationFrames: 30 };
  const kept = applyAutoTransitions(edl, {
    seed: 1,
    sections: sections(0.3),
    preserveExisting: true,
  });
  assert.deepEqual(kept.edl.segments[1].transitionIn, { kind: 'dip', durationFrames: 30 });
  assert.ok(kept.decisions[0].reasons.includes('preserved-existing'));

  const replaced = applyAutoTransitions(edl, { seed: 1, sections: sections(0.9), intensity: 0 });
  // Whatever auto chose, it is not forced to keep the manual dip.
  assert.notDeepEqual(replaced.decisions[0].reasons, ['preserved-existing']);
});

test('auto: take-energy fallback and invalid inputs are sanitised', () => {
  const edl = makeEdl([60, 60]);
  const [d] = planAutoTransitions(edl, {
    seed: NaN,
    bpm: 9999,
    intensity: 5,
    takeEnergies: new Map([['a', 0.1], ['b', 0.2]]),
  });
  assert.equal(d.energyBefore, 0.1);
  assert.equal(d.energyAfter, 0.2);
  if (d.kind !== 'none') {
    assert.ok(d.durationFrames >= AUTO_MIN_DURATION_FRAMES);
    assert.ok(d.durationFrames <= AUTO_MAX_DURATION_FRAMES);
    assert.ok(onGrid(d.startFrame, 0, 120), 'invalid bpm should fall back to the 120 grid');
  }
  const [record] = planAutoTransitions(edl, {
    seed: 1,
    takeEnergies: { a: 2, b: -1 },
  });
  assert.equal(record.energyBefore, 1);
  assert.equal(record.energyAfter, 0);
});

test('auto: default eligibility is the shipped set; picks are scored kinds', () => {
  const edl = makeEdl(Array(12).fill(60));
  const hot = sections(0.9);
  // All 32 catalog kinds shipped (transitions.ts audit), so the
  // default plan may pick any scored kind — never an unscored or
  // masked kind, never 'none' as a transition.
  const scored = ['none', 'crossfade', 'dip', 'slide', 'push', 'whip-pan',
    'zoom-blur', 'spin', 'glitch', 'film-burn', 'echo-ghost'];
  for (let seed = 1; seed <= 10; seed += 1) {
    for (const d of planAutoTransitions(edl, { seed, sections: hot, intensity: 1 })) {
      assert.ok(scored.includes(d.kind), `unscored kind ${d.kind} by default`);
    }
  }
  const unlocked = [];
  for (let seed = 1; seed <= 10; seed += 1) {
    unlocked.push(
      ...planAutoTransitions(edl, {
        seed,
        sections: hot,
        intensity: 1,
        allowedKinds: ['crossfade', 'dip', 'whip-pan', 'zoom-blur', 'slide', 'push', 'glitch', 'film-burn'],
      }),
    );
  }
  const kinds = new Set(unlocked.map((d) => d.kind));
  assert.ok(
    [...kinds].some((k) => ['whip-pan', 'zoom-blur', 'slide', 'push', 'glitch', 'film-burn'].includes(k)),
    `high energy should reach kinetic kinds, got ${[...kinds]}`,
  );
  // Directional kinds carry a direction; every pick carries intensity + seed.
  for (const d of unlocked) {
    if (d.kind === 'none') continue;
    assert.ok(d.intensity >= 0.25 && d.intensity <= 0.95);
    assert.ok(Number.isInteger(d.seed) && d.seed >= 0);
    if (['slide', 'push', 'whip-pan'].includes(d.kind)) {
      assert.ok(['left', 'right', 'up', 'down'].includes(d.direction));
    }
  }
  const { edl: out } = applyAutoTransitions(edl, { seed: 2, sections: hot, intensity: 1 });
  for (const seg of out.segments) {
    if (seg.transitionIn) {
      assert.equal(seg.transitionIn.auto, undefined, 'plan is stored resolved, not hash-rotated');
      assert.ok(seg.transitionIn.seed >= 0);
    }
  }
});

test('auto: planned duration is clamped to the picked kind catalog range', () => {
  // Whip-pan / glitch cap at 24f while the plan allows 30f: the
  // beat-aligned width must be chosen inside the kind range.
  for (const bpm of [90, 120, 140]) {
    for (let seed = 1; seed <= 25; seed += 1) {
      const edl = makeEdl(Array(12).fill(90));
      for (const d of planAutoTransitions(edl, {
        seed, bpm, sections: sections(0.9), intensity: 1,
      })) {
        if (d.kind === 'none') continue;
        const def = getTransition(d.kind === 'crossfade' ? 'cross-dissolve' : d.kind);
        assert.ok(
          d.durationFrames >= def.minDurationFrames &&
            d.durationFrames <= def.maxDurationFrames,
          `${d.kind} ${d.durationFrames}f outside [${def.minDurationFrames}, ${def.maxDurationFrames}]`,
        );
        assert.ok(onGrid(d.startFrame, 0, bpm), 'clamp broke beat-aligned start');
      }
    }
  }
});

test('auto at one boundary: scored commit, marked, neighbours untouched', () => {
  const edl = makeEdl([90, 90, 90, 90]);
  edl.segments[1].transitionIn = { kind: 'dip', durationFrames: 12 };
  edl.segments[2].transitionIn = {
    kind: 'slide', durationFrames: 12, backgroundMode: 'continuity',
  };
  const { edl: out, decision } = applyAutoTransitionAt(edl, 2, {
    seed: 5, sections: sections(0.2),
  });
  assert.ok(decision);
  // Explicit tap bypasses the density roll; calm cut earns a pick.
  assert.notEqual(decision.kind, 'none');
  const stored = out.segments[2].transitionIn;
  assert.equal(stored.auto, true);
  assert.equal(stored.autoScored, true);
  assert.equal(stored.kind, decision.kind);
  assert.equal(stored.durationFrames, decision.durationFrames);
  // Stored scored kind is what renders — no hash rotation.
  assert.equal(
    resolvedTransitionKind(stored, 'seg-3:c'),
    decision.kind === 'crossfade' ? 'cross-dissolve' : decision.kind,
  );
  // Boundary settings survive the re-pick; neighbours identical.
  assert.equal(stored.backgroundMode, 'continuity');
  assert.equal(out.segments[1], edl.segments[1]);
  assert.equal(out.segments[3], edl.segments[3]);
  assert.equal(out.totalFrames, edl.totalFrames);
});

test('auto at one boundary: seamless same-take answers a scored hard cut', () => {
  const edl = makeEdl([90, 90], ['a']);
  const { edl: out, decision } = applyAutoTransitionAt(edl, 1, {
    seed: 3, sections: sections(0.2),
  });
  assert.equal(decision.kind, 'none');
  assert.deepEqual(
    { kind: out.segments[1].transitionIn.kind, auto: out.segments[1].transitionIn.auto, autoScored: out.segments[1].transitionIn.autoScored },
    { kind: 'none', auto: true, autoScored: true },
  );
  assert.equal(resolvedTransitionKind(out.segments[1].transitionIn, 'x'), 'none');
  assert.equal(transitionWindows(out).length, 0);
});

test('auto: locked boundaries and boundary settings survive a full plan', () => {
  const edl = makeEdl([90, 90, 90, 90]);
  edl.segments[1].transitionIn = { kind: 'wipe', durationFrames: 15, locked: true };
  edl.segments[2].transitionIn = {
    kind: 'dip', durationFrames: 12,
    backgroundMode: 'background-cut', locationJumpCutOnBeat: true,
    params: { hold: 0.3 },
  };
  const { edl: out, decisions } = applyAutoTransitions(edl, {
    seed: 4, sections: sections(0.3), intensity: 1, markAutoBoundaries: true,
  });
  assert.equal(out.segments[1], edl.segments[1], 'locked boundary touched');
  assert.ok(decisions[0].reasons.includes('locked'));
  const carried = out.segments[2].transitionIn;
  assert.equal(carried.autoScored, true);
  if (carried.kind === 'film-burn') {
    // Frame-only kind cannot honour background-cut: no inert jump flag.
    assert.equal(carried.locationJumpCutOnBeat, undefined);
  } else {
    assert.equal(carried.backgroundMode, 'background-cut');
    assert.equal(carried.locationJumpCutOnBeat, true);
  }
  if (carried.kind === 'dip') assert.equal(carried.params.hold, 0.3);
});
