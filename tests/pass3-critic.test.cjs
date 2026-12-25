const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');

// Pass-3 critic fixes (docs/audits/pass3-2026-12-25.md):
//  P0 export completion vanished when the artwork gate resolved
//     bundled URIs mid-render (requestKey rebuilt under the frozen
//     approved key) — first poster export + Max included.
//  P1 untagged track-duration writes landed on the wrong song
//     after a switch (picker + record players).
//  P1 record startingRef stuck true on a throw in the arm window,
//     and a stop tap during pre-recording was swallowed.
//
// Beyond regex: the three pure decision functions are EXTRACTED
// from the shipped sources and executed, so the behaviour tested
// is the behaviour in the app. Only their TypeScript signatures
// are stripped; bodies run verbatim.

const read = (path) => fs.readFileSync(path, 'utf8');
const exportSrc = read('src/app/project/export.tsx');
const recordSrc = read('src/app/project/record.tsx');
const pickerSrc = read('src/components/AudioRegionPicker.tsx');
const studioSrc = read('src/store/StudioContext.tsx');

function extractFunction(src, name, signaturePattern, plainSignature) {
  const start = src.indexOf(`export function ${name}(`);
  assert.ok(start >= 0, `${name} not found`);
  const end = src.indexOf('\n}\n', start);
  assert.ok(end > start, `${name} end not found`);
  const raw = src.slice(start, end + 2).replace(/^export /, '');
  const plain = raw.replace(signaturePattern, plainSignature);
  assert.notEqual(plain, raw, `${name} signature was not stripped`);
  // eslint-disable-next-line no-new-func
  return new Function(`return (${plain});`)();
}

const exportCompletionKey = extractFunction(
  exportSrc,
  'exportCompletionKey',
  /\(request: CompositeRequest\): string/,
  '(request)',
);
const trackDurationApplies = extractFunction(
  studioSrc,
  'trackDurationApplies',
  /\([\s\S]*?\): boolean/,
  '(activeTrackUri, measuredUri, seconds)',
);
const recordPressAction = extractFunction(
  recordSrc,
  'recordPressAction',
  /\(state: \{[\s\S]*?\}\): [^{]+/,
  '(state)',
);

// ---- P0: export completion identity --------------------------------

const posterRequest = (overrides = {}) => ({
  clips: [
    {
      uri: 'file:///takes/take-1.mov',
      startSeconds: 0,
      durationSeconds: 4,
      background: {
        kind: 'poster',
        catalogId: 'poster-neon',
        gradientTop: '#111111',
        gradientBottom: '#222222',
        poster: { animate: true, speed: 1 },
        maskFps: 15,
        maskQuality: 'balanced',
        ...overrides.background,
      },
    },
  ],
  audioUri: 'file:///songs/song.m4a',
  audioStartSeconds: 12,
  canvasWidth: 1080,
  canvasHeight: 1920,
  frameRate: 60,
  exportTier: 'max',
  exportSupersample: 1.25,
  exportVideoBitrate: 24000000,
  watermarkEnabled: true,
  watermarkImageUri: null,
  ...overrides.request,
});

test('P0 first poster export at Max: completion survives artwork gate + recipe patch', () => {
  // At tap time the bundled poster artwork has not resolved yet:
  // no uri on the catalog background, no watermark uri.
  const approved = posterRequest();
  const approvedKey = exportCompletionKey(approved);
  // During the render the gate resolves the artwork (version bump
  // rebuilds the live request WITH the uri), the watermark lands,
  // and Max stamps its hi-res mask recipe + the render id.
  const liveAfterGate = posterRequest({
    background: {
      uri: 'file:///assets/poster-neon-loop.mp4',
      maskFps: 30,
      maskQuality: 'high',
      maskShortEdge: 1080,
    },
    request: { watermarkImageUri: 'file:///assets/watermark.png', exportId: 'export-1' },
  });
  // The bug: raw JSON keys differ, so renderedKey !== requestKey
  // and Save/Share never showed.
  assert.notEqual(JSON.stringify(approved), JSON.stringify(liveAfterGate));
  // The fix: completion keys agree before/during/after.
  assert.equal(exportCompletionKey(liveAfterGate), approvedKey);
});

test('P0 completion key still stales on real edits', () => {
  const base = exportCompletionKey(posterRequest());
  const differs = (label, req) => assert.notEqual(exportCompletionKey(req), base, label);
  differs('different poster', posterRequest({ background: { catalogId: 'poster-other' } }));
  differs(
    'animate off',
    posterRequest({ background: { poster: { animate: false, speed: 1 } } }),
  );
  differs('tier change', posterRequest({ request: { exportTier: 'standard' } }));
  differs('canvas change', posterRequest({ request: { canvasWidth: 720 } }));
  differs('watermark off', posterRequest({ request: { watermarkEnabled: false } }));
  differs('song change', posterRequest({ request: { audioUri: 'file:///songs/other.m4a' } }));
  const retimed = posterRequest();
  retimed.clips[0].durationSeconds = 5;
  differs('clip timing', retimed);
  const otherTake = posterRequest();
  otherTake.clips[0].uri = 'file:///takes/take-2.mov';
  differs('take swap', otherTake);
});

test('P0 user-media plate uri stays in the key (no catalogId to identify it)', () => {
  const userPlate = (uri) => ({
    clips: [{ uri: 'file:///takes/t.mov', background: { kind: 'photo', uri } }],
    audioUri: 'file:///songs/song.m4a',
  });
  assert.notEqual(
    exportCompletionKey(userPlate('file:///plates/a.jpg')),
    exportCompletionKey(userPlate('file:///plates/b.jpg')),
  );
  // Clips without a background pass through untouched (key order
  // is the function's own — both sides of the comparison use it).
  const bare = { clips: [{ uri: 'file:///takes/t.mov' }], audioUri: null };
  assert.deepEqual(JSON.parse(exportCompletionKey(bare)), bare);
});

test('P0 export screen freezes/compares completionKey, preview keeps requestKey', () => {
  assert.match(exportSrc, /const approvedKey = completionKey;/);
  assert.match(exportSrc, /renderedKey === completionKey/);
  assert.match(exportSrc, /setRenderedKey\(approvedKey\);/);
  // The preview must still rebuild when artwork resolves.
  assert.match(exportSrc, /requestKey=\{`\$\{requestKey\}#\$\{previewNonce\}`\}/);
});

// ---- P1: URI-tagged track duration ---------------------------------

test('P1 duration applies only to the song it was measured from', () => {
  assert.equal(trackDurationApplies('file:///songs/a.m4a', 'file:///songs/a.m4a', 183.2), true);
  // The race: song A's duration lands after switching to song B.
  assert.equal(trackDurationApplies('file:///songs/b.m4a', 'file:///songs/a.m4a', 183.2), false);
  assert.equal(trackDurationApplies(null, 'file:///songs/a.m4a', 183.2), false);
  assert.equal(trackDurationApplies('file:///songs/a.m4a', null, 183.2), false);
  assert.equal(trackDurationApplies('', '', 183.2), false);
  for (const bad of [0, -1, NaN, Infinity]) {
    assert.equal(trackDurationApplies('file:///songs/a.m4a', 'file:///songs/a.m4a', bad), false);
  }
});

test('P1 simulated switch: late write dropped, new song write lands', () => {
  let track = { uri: 'file:///songs/a.m4a', durationSeconds: undefined };
  const write = (seconds, uri) => {
    if (trackDurationApplies(track.uri, uri, seconds)) {
      track = { ...track, durationSeconds: seconds };
    }
  };
  write(183.2, 'file:///songs/a.m4a');
  assert.equal(track.durationSeconds, 183.2);
  track = { uri: 'file:///songs/b.m4a', durationSeconds: undefined }; // switch
  write(183.2, 'file:///songs/a.m4a'); // in-flight event from A's player
  assert.equal(track.durationSeconds, undefined);
  write(97.5, 'file:///songs/b.m4a');
  assert.equal(track.durationSeconds, 97.5);
});

test('P1 every setTrackDuration caller tags its uri; store enforces it', () => {
  for (const [label, src] of [['picker', pickerSrc], ['record', recordSrc]]) {
    assert.doesNotMatch(src, /setTrackDuration\([^,)]*\)/, `${label} has an untagged write`);
  }
  assert.match(pickerSrc, /setTrackDuration\(seconds, measuredUri\)/);
  assert.match(recordSrc, /setTrackDuration\(playerDurationTag\.seconds, playerDurationTag\.uri\)/);
  // Record reads the duration only while its tag matches the track.
  assert.match(recordSrc, /playerDurationTag\.uri === track\?\.uri/);
  assert.match(studioSrc, /setTrackDuration: \(seconds: number, uri: string\) => void;/);
  assert.match(studioSrc, /trackDurationApplies\(current\.track\.uri, uri, seconds\)/);
});

// ---- P1: record arm windows ----------------------------------------

test('P1 record tap queues a stop in every arm window, never swallowed', () => {
  const at = (state) =>
    recordPressAction({
      starting: false,
      recording: false,
      countingDown: false,
      countIn: false,
      hasTrack: true,
      ...state,
    });
  // Pre-recording window: audio mode / seek / native arm —
  // starting true, recording state not yet flipped. THE bug.
  assert.equal(at({ starting: true, recording: false }), 'queue-stop');
  // Arming with the recording UI already live.
  assert.equal(at({ starting: true, recording: true }), 'queue-stop');
  assert.equal(at({ recording: true }), 'stop');
  assert.equal(at({ countingDown: true }), 'cancel-countdown');
  assert.equal(at({ countIn: true }), 'cancel-countdown');
  assert.equal(at({ hasTrack: false }), 'pick-track');
  assert.equal(at({}), 'start');
});

test('P1 startingRef resets in finally; queued stop dropped if capture never started', () => {
  assert.match(recordSrc, /await beginRecordingArmed\(session, \(\) => \{/);
  assert.match(
    recordSrc,
    /\} finally \{\s*if \(recordSessionRef\.current === session\) \{\s*startingRef\.current = false;\s*if \(!captureStarted\) pendingStopRef\.current = false;/,
  );
  // Unexpected throws unwind instead of sticking.
  assert.match(recordSrc, /\} catch \{\s*\/\/ Unexpected throw anywhere in the arm window/);
  // The swallowed-tap early return is gone; taps route through
  // the tested decision function and stopRecording queues.
  assert.doesNotMatch(recordSrc, /startingRef\.current && !recording/);
  assert.match(recordSrc, /const action = recordPressAction\(/);
  assert.match(recordSrc, /if \(startingRef\.current\) \{\s*\/\/ Capture hasn't started yet/);
  // Both capture paths mark capture-started and honour the queue.
  assert.equal((recordSrc.match(/onCaptureStarted\(\);/g) || []).length, 2);
  assert.ok((recordSrc.match(/if \(pendingStopRef\.current && recordSessionRef\.current === session\)/g) || []).length >= 2);
});
