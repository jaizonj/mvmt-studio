const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');

const record = fs.readFileSync('src/app/project/record.tsx', 'utf8');
const picker = fs.readFileSync('src/components/AudioRegionPicker.tsx', 'utf8');
const sheet = fs.readFileSync('src/components/TrackSheet.tsx', 'utf8');

// Core-flow rescue 2026-12-25: launch -> song pick -> drag cut on
// waveform start/end handles -> record -> takes populated.
// Source invariants pinning the P0/P1 fixes (device behaviour itself
// is unverified here — see docs/audits/core-flow-2026-12-25.md).

test('no Full/Region toggle or zoom mode anywhere in the picker', () => {
  assert.doesNotMatch(picker, />Full</);
  assert.doesNotMatch(picker, />Region</);
  assert.doesNotMatch(picker, /zoomSegment|zoomOption|setZoom\(|frameWindow|maybeReframe|miniTrack/);
  assert.doesNotMatch(sheet, />Full<|>Region</);
});

test('drag cut: handles drag on the whole-song waveform, 0.1s retained', () => {
  assert.match(picker, /const visStart = 0;/);
  assert.match(picker, /const visEnd = duration;/);
  assert.match(picker, /REGION_STEP_SECONDS/);
  assert.match(picker, /0\.1 seconds earlier/);
  assert.match(picker, /quantizeRegionSeconds|clampRegion/);
  assert.match(picker, /handleLeft/);
  assert.match(picker, /handleRight/);
});

test('waveform gesture lives in its own GestureHandlerRootView (Modal)', () => {
  // Sheet renders children inside an RN Modal: the app-root
  // GestureHandlerRootView does not cover it, so the pan was dead.
  const root = picker.indexOf('<GestureHandlerRootView>');
  const detector = picker.indexOf('<GestureDetector gesture={pan}>');
  assert.ok(root > 0 && detector > root);
  // Tap-to-centre needs the pan to activate on touch-down.
  assert.match(picker, /\.minDistance\(0\)/);
});

test('picker self-heals unknown track duration and keeps audio session', () => {
  assert.match(picker, /keepAudioSessionActive: true/);
  // URI-tagged since pass-3: an untagged write could stamp the
  // previous song's length onto a newly switched track.
  assert.match(picker, /setTrackDuration\(seconds, measuredUri\)/);
  assert.doesNotMatch(picker, /come back to choose a part/);
});

test('track sheet content scrolls instead of overflowing the sheet', () => {
  assert.match(sheet, /<ScrollView/);
  assert.match(sheet, /flexShrink: 1/);
});

test('song pick always lands on the drag-cut picker', () => {
  // From the record button (no track) and from the sheet alike.
  assert.match(record, /studio\.setTrack\(picked\.track\);[\s\S]{0,300}setTrackOpen\(true\)/);
  // Picker is not presented over the sheet Modal.
  assert.match(record, /if \(fromSheet\) \{\s*setTrackOpen\(false\);/);
  assert.match(record, /handlePickTrack\(true\)/);
});

test('record start is single-flight and stop-during-arm is queued', () => {
  assert.match(record, /if \(startingRef\.current \|\| recording\) return;/);
  assert.match(record, /pendingStopRef\.current = true;/);
  // Deadline cannot fire (or race startCapture) while arming.
  assert.match(record, /if \(startingRef\.current\) return;/);
});

test('take landing: failures surface, rail opens, newest take shown', () => {
  assert.match(record, /That take could not be saved/);
  assert.match(record, /setRailOpen\(true\);\s*flashNotice\('Take saved'\)/);
  assert.doesNotMatch(record, /find it in Takes/);
  // addTake prepends: last-recorded is takes[0], not takes[length-1].
  assert.match(record, /const lastTake = takes\.length > 0 \? takes\[0\] : null;/);
  // A late-landing take must not pause the next take's song.
  assert.match(record, /if \(mine\) player\.pause\(\);/);
});

test('clean camera: no song display, teal record path untouched', () => {
  assert.doesNotMatch(record, /track\.name/);
  assert.match(record, /<LiveRecordButton/);
  assert.match(record, /musical-notes/);
});
