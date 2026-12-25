const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const src = fs.readFileSync('src/app/project/editor.tsx', 'utf8');

// Device bugs 2026-12-24/25: bottom tabs underlined (state changed)
// but panel content never appeared — first below the fold inside the
// page ScrollView, then deadlocked at height 0 in a measured-height
// accordion wrapping a maxHeight ScrollView. Invariants below pin
// the structure that cannot regress to either failure.

test('bottom panel is fixed outside the page ScrollView', () => {
  const scrollClose = src.indexOf('</ScrollView>\n          {/* Bottom panel');
  assert.ok(scrollClose > 0, 'panel must render after the page ScrollView closes');
  assert.ok(src.indexOf('styles.bottomPanel') > scrollClose);
});

test('no measured-height accordion gates tab content', () => {
  assert.doesNotMatch(src, /PanelAccordion/);
  assert.doesNotMatch(src, /accordionClip/);
});

test('open tab body mounts at explicit fixed height above the tab row', () => {
  const body = src.indexOf('styles.tabPanelBody');
  const tabRow = src.indexOf('styles.tabRowWrap');
  assert.ok(body > 0 && tabRow > body, 'panel body must render before (above) the tab row');
  assert.match(src, /height: Math\.round\(winH \* 0\.42\)/);
  assert.match(src, /\{openSection !== null \? \(/);
});

test('every editor tab has a content branch wired to toggleSection', () => {
  const tabsBlock = src.match(/const EDITOR_TABS = \[([\s\S]*?)\] as const;/)[1];
  const ids = [...tabsBlock.matchAll(/id: '(\w+)'/g)].map((m) => m[1]);
  assert.deepEqual(ids, ['shuffle', 'modes', 'look', 'lyrics', 'frame', 'background']);
  for (const id of ids) {
    assert.match(src, new RegExp(`openSection === '${id}' \\? \\(`), `${id} content branch`);
  }
  assert.match(src, /onPress=\{\(\) => toggleSection\(tab\.id\)\}/);
  assert.match(src, /setOpenSection\(\(current\) => \(current === section \? null : section\)\)/);
});

test('preview does not shrink when a tab opens', () => {
  assert.doesNotMatch(src, /openSection !== null \? 0\.84/);
});
