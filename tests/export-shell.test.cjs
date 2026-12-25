const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');

const read = (path) => fs.readFileSync(path, 'utf8');
const exportSrc = read('src/app/project/export.tsx');
const mixSrc = read('src/app/project/mix-master.tsx');
const hapticsSrc = read('src/lib/haptics.ts');
const persistenceSrc = read('src/lib/persistence.ts');
const mixMasterLib = read('src/lib/mixMaster.ts');
const studioHome = read('src/app/(tabs)/index.tsx');

// Wave D audit 2026-12-25 (docs/audits/export-shell-2026-12-25.md).
// Source invariants in the editorPanel.test.cjs style: these pin
// structures whose regression is a device-visible P0, not style.

test('export completion keys to the approved request, not the patched render request', () => {
  // Max mask recipe / resolved artwork patch renderRequest, so
  // JSON(renderRequest) can never equal requestKey and Save/Share
  // never appeared after a finished render.
  // Pass-3: frozen completionKey (async-resolved fields excluded),
  // not the raw requestKey the artwork gate rebuilds mid-render.
  assert.match(exportSrc, /const approvedKey = completionKey;/);
  assert.match(exportSrc, /renderedKey === completionKey/);
  assert.match(exportSrc, /setRenderedKey\(approvedKey\);/);
  assert.doesNotMatch(exportSrc, /setRenderedKey\(JSON\.stringify\(renderRequest\)\)/);
});

test('export preview audio stops on blur and backgrounding', () => {
  assert.match(exportSrc, /useFocusEffect\(/);
  assert.match(exportSrc, /AppState\.addEventListener\('change'/);
  // Both paths pause; nothing auto-resumes.
  assert.ok((exportSrc.match(/setPaused\(true\)/g) || []).length >= 3);
  assert.doesNotMatch(exportSrc, /setPaused\(false\)/);
});

test('export panel ScrollViews shrink into the capped panel', () => {
  assert.match(exportSrc, /panelScroll: \{ flexShrink: 1, minHeight: 0 \}/);
  assert.equal((exportSrc.match(/style=\{styles\.panelScroll\}/g) || []).length, 3);
});

test('export save/share cannot double-deliver', () => {
  assert.match(exportSrc, /deliveringRef\.current/);
  assert.equal((exportSrc.match(/deliveringRef\.current = true/g) || []).length, 2);
});

test('mix-master audio stops on blur; off returns player to original', () => {
  assert.match(mixSrc, /useFocusEffect\(/);
  assert.match(mixSrc, /if \(mixMasterEnabled \|\| !trackUri\) return;/);
  assert.match(mixSrc, /void swapPlayerSource\(trackUri\);/);
});

test('mix-master slider release does not double-fire over detents', () => {
  assert.match(mixSrc, /detentFiredRef/);
  assert.match(mixSrc, /!detentFiredRef\.current\) hapticSelection\(\)/);
});

test('use-in-project is in-flight guarded', () => {
  assert.match(mixSrc, /if \(!trackUri \|\| !trackName \|\| !canExport \|\| exporting\) return;/);
  assert.match(mixSrc, /setExporting\('wav'\);/);
});

test('stale mix-master profile never crosses a track change', () => {
  assert.match(mixMasterLib, /loaded\.uri === originalUri/);
});

test('haptics choke point suppresses same-intent double-fire', () => {
  assert.match(hapticsSrc, /DOUBLE_FIRE_WINDOW_MS = 40/);
  assert.match(hapticsSrc, /lastFiredAt\.get\(kind\)/);
  // Tick/snap throttles stamp only when the haptic will fire.
  assert.match(hapticsSrc, /if \(!canFire\(\)\) return;/);
});

test('persistence: quarantine pruned, snapshot serialised at call time', () => {
  assert.match(persistenceSrc, /QUARANTINE_KEEP = 3/);
  assert.match(persistenceSrc, /json = JSON\.stringify\(state\);/);
  assert.match(persistenceSrc, /saveProjectsNow\(json, projectCount\)/);
});

test('persistence sanitiser drops dangling active id and duplicate ids', () => {
  assert.match(persistenceSrc, /seen\.has\(raw\.activeProjectId\)/);
  assert.match(persistenceSrc, /seenTakeIds/);
  assert.match(persistenceSrc, /seenSegmentIds/);
  assert.match(persistenceSrc, /seg\.timelineStartFrame < 0/);
});

test('cold launch routes to record once, never hijacks a deep link', () => {
  assert.match(studioHome, /let coldLaunchRouted = false;/);
  assert.match(studioHome, /if \(pathname !== '\/'\) return;/);
  assert.match(studioHome, /router\.push\('\/project\/record'\)/);
});
