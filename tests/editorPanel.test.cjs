const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const src = fs.readFileSync('src/app/project/editor.tsx', 'utf8');

test('bottom tab panel is fixed outside the page ScrollView (device bug 2026-12-24)', () => {
  const scrollClose = src.indexOf('</ScrollView>\n          {/* Bottom panel');
  assert.ok(scrollClose > 0, 'panel must render after the page ScrollView closes, not inside it');
  const panel = src.indexOf('styles.bottomPanel');
  assert.ok(panel > scrollClose);
});

test('tab content is height-capped with its own scroll so it opens on-screen', () => {
  assert.match(src, /maxHeight: Math\.round\(winH \* 0\.44\)/);
});

test('preview does not shrink when a tab opens', () => {
  assert.doesNotMatch(src, /openSection !== null \? 0\.84/);
});
