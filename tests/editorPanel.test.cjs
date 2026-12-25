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
  assert.match(src, /const tabPanelHeight = Math\.round\(winH \* 0\.34\)/);
  assert.match(src, /height: tabPanelHeight/);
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
  assert.match(src, /const next = current === section \? null : section;/);
});

test('preview does not shrink when a tab opens', () => {
  assert.doesNotMatch(src, /openSection !== null \? 0\.84/);
});

// ---- Populated-editor wave (2026-12-25) ----------------------------

const read = (f) => fs.readFileSync(f, 'utf8');

test('tab-open preview fits whole above the panel (no cropped strip)', () => {
  // Reserve formula: window minus header/transport/timeline/tab
  // body/tab row, floored at 200, capped at the closed-tab 520.
  assert.match(src, /tabOpenInEdit/);
  assert.match(src, /winH -\s+insets\.top -\s+52 -\s+52 -\s+132 -\s+tabPanelHeight -\s+48 -/);
  assert.match(src, /Math\.max\(\s+200,/);
  // No animated shrink factor stacked on the explicit size.
  assert.doesNotMatch(src, /previewShrink/);
  assert.match(src, /styles\.previewArea, \{ height: previewHeight \}/);
  // Opening a tab parks the page at the top (full frame visible).
  assert.match(src, /pageScrollRef\.current\?\.scrollTo\(\{ y: 0, animated: false \}\)/);
});

test('all six tabs are flex segments, never half off-screen', () => {
  assert.doesNotMatch(src, /tabFade/);
  assert.doesNotMatch(src, /tabScrollRef/);
  assert.match(src, /tab: \{ flex: 1,/);
});

test('reshuffle from the Edit Shuffle tab stays in Edit', () => {
  const stays = src.match(/if \(mode === 'takes'\) setMode\('shuffle'\);/g) || [];
  assert.equal(stays.length, 2, 'shuffle + single-take passthrough');
  assert.doesNotMatch(src, /^\s+setMode\('shuffle'\);/m);
});

test('modes tab surfaces its own failure/clipped notice', () => {
  const modes = src.slice(src.indexOf("openSection === 'modes'"), src.indexOf("openSection === 'look'"));
  assert.match(modes, /shuffleNote \? <Text style=\{styles\.caption\}>\{shuffleNote\}<\/Text>/);
  assert.match(src, /disabledReason:/);
  const dd = read('src/components/DropdownPicker.tsx');
  assert.match(dd, /disabledReason\?: string/);
  assert.match(dd, /option\.disabled && option\.disabledReason/);
});

test('selected-cut panel scrolls into view and offers per-take entries', () => {
  assert.match(src, /pageScrollRef\.current\?\.scrollToEnd/);
  assert.match(src, /Look for this take/);
  assert.match(src, /Scene for this take/);
  assert.match(src, /toggleSection\('background'\)/);
});

test('tab panel scroll handles the keyboard (lyrics text fields)', () => {
  assert.match(src, /automaticallyAdjustKeyboardInsets/);
  assert.match(src, /keyboardShouldPersistTaps="handled"/);
});

test('look preset list is inline, reset is not nested in the toggle', () => {
  const look = read('src/components/LookPanel.tsx');
  assert.doesNotMatch(look, /<ScrollView|ScrollView,/);
  assert.doesNotMatch(look, /maxHeight: 264/);
  assert.match(look, /styles\.adjustToggle/);
});

test('timeline content width covers min-width short cuts', () => {
  const strip = read('src/components/TimelineStrip.tsx');
  assert.match(strip, /clips\.reduce\(\(sum, c\) => sum \+ Math\.max\(18, c\.lengthSeconds \* pxPerSecond\), 0\)/);
  assert.doesNotMatch(strip, /const totalWidth = Math\.max\(1, total \* pxPerSecond\)/);
  // Trim handles capped at half the segment (never overlap/swallow).
  assert.match(strip, /width=\{Math\.min\(HANDLE_WIDTH, width \/ 2\)\}/);
});

test('no height-0 / measured-height gates in owned panels', () => {
  for (const f of [
    'src/components/LookPanel.tsx',
    'src/components/LyricsPanel.tsx',
    'src/components/AspectPanel.tsx',
    'src/components/DropdownPicker.tsx',
    'src/components/SegmentedControl.tsx',
  ]) {
    const body = read(f);
    assert.doesNotMatch(body, /height: 0[,}]/, f);
    assert.doesNotMatch(body, /PanelAccordion|accordionClip/, f);
  }
  // Decorative overlays never eat touches.
  const aspect = read('src/components/AspectPanel.tsx');
  assert.match(aspect, /StyleSheet\.absoluteFill\} pointerEvents="none"/);
});

test('preview pauses on blur/background, never auto-resumes', () => {
  assert.match(src, /useFocusEffect\(\s+useCallback\(\s+\(\) => \(\) => \{\s+setPaused\(true\);/);
  assert.match(src, /AppState\.addEventListener\('change'/);
  assert.match(src, /if \(next !== 'active'\)/);
  // No focus/foreground handler may setPaused(false).
  assert.doesNotMatch(src, /useFocusEffect\(\s+useCallback\(\s+\(\) => \{[^}]*setPaused\(false\)/);
});

test('preview request carries transitions identically to export', () => {
  // Both screens build through the one shared builder; transition
  // fields derive from segment.transitionIn inside it, so neither
  // caller can omit them. Pin the shared entry + explicit fps.
  assert.match(src, /tryEdlToCompositeRequest\(baseEdl, takeUriById, \{/);
  assert.match(src, /frameRate: 60,/);
  const exp = read('src/app/project/export.tsx');
  assert.match(exp, /tryEdlToCompositeRequest\(effectiveEdl, takeUri, \{/);
  // Same composition options on both builds.
  for (const opt of ['look: resolvedLook', 'framing: studio.framing', 'keyframes: studio.keyframes', 'audioUri: songUri']) {
    assert.ok(src.includes(opt), `editor ${opt}`);
    assert.ok(exp.includes(opt), `export ${opt}`);
  }
  // Editor must not strip transitionIn anywhere on the preview path.
  assert.doesNotMatch(src, /transitionIn: undefined/);
});
