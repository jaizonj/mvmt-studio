const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');

const editor = fs.readFileSync('src/app/project/editor.tsx', 'utf8');
const studio = fs.readFileSync('src/app/(tabs)/index.tsx', 'utf8');
const mix = fs.readFileSync('src/app/project/mix-master.tsx', 'utf8');

// Pass-2 populated QA fixes (2026-12-25, docs/audits/pass2-2026-12-25.md).
// Source invariants + the 874pt height budget; device render remains
// the verdict for actual pixels.

test('shuffle landing: Reshuffle/Export pinned below the scroll', () => {
  const landing = editor.slice(
    editor.indexOf("if (mode === 'shuffle')"),
    editor.indexOf('{/* Edit-mode header'),
  );
  const scrollClose = landing.indexOf('</ScrollView>');
  assert.ok(scrollClose > 0);
  // Both primary actions render after the page ScrollView closes,
  // so no populated state (selected cut + take chips) can push
  // them below the fold.
  assert.ok(landing.indexOf('styles.shuffleActions') > scrollClose);
  assert.ok(landing.indexOf('Reshuffle for a different arrangement') > scrollClose);
  assert.ok(landing.indexOf('Continue to Export') > scrollClose);
  // Cut pace stays reachable in the scroll, above the pinned bar.
  assert.ok(landing.indexOf('styles.cutPace') < scrollClose);
  // Duplicate guidance gone: the strip hint already says tap a cut.
  assert.doesNotMatch(landing, /Tap a cut to switch its take/);
});

test('shuffle landing: preview reserve fits the 874pt stack', () => {
  // Reserve constants in source order: header, face switch, preview
  // margin, transport, timeline section, timeline block.
  const m = editor.match(
    /winH -\s+insets\.top -\s+(\d+) -\s+(\d+) -\s+(\d+) -\s+(\d+) -\s+(\d+) -\s+(\d+) -\s+\(124 \+ Math\.max\(insets\.bottom, spacing\.md\)\)/,
  );
  assert.ok(m, 'shuffle preview reserve formula');
  const stack = m.slice(1).map(Number).reduce((a, b) => a + b, 0);
  // 874pt window, device insets 59 top / 34 bottom: pinned actions
  // are 124 + 34. Preview gets the remainder and must stay legible.
  const preview = 874 - 59 - stack - (124 + 34);
  assert.ok(preview >= 300, `preview ${preview}pt at 874pt`);
  assert.ok(preview <= 400, `preview ${preview}pt leaves the stack above the fold`);
  // The old 55%-of-window frame (481pt at 874) is gone for shuffle.
  assert.match(editor, /mode === 'shuffle'\s+\?/);
});

test('modes tab: patterns are direct rows, no dropdown', () => {
  assert.doesNotMatch(editor, /Choose a pattern/);
  const picker = editor.slice(
    editor.indexOf('function RhythmModePicker'),
    editor.indexOf('export default function EditorScreen'),
  );
  assert.match(picker, /options\.map\(/);
  assert.match(picker, /styles\.modeRow/);
  assert.match(picker, /option\.disabled && option\.disabledReason/);
  assert.match(picker, /accessibilityState=\{\{ disabled: option\.disabled \}\}/);
  assert.match(picker, /onPress=\{\(\) => onApply\(option\.value\)\}/);
  // All four patterns still come from the one catalog.
  const modes = fs.readFileSync('src/lib/editModes.ts', 'utf8');
  for (const name of ['Fast Cuts', 'Fast–Slow–Fast', 'Repeat', 'Stutter']) {
    assert.ok(modes.includes(`name: '${name}'`), name);
  }
});

test('studio hero: most recent project with content, never the fresh empty', () => {
  assert.match(studio, /const heroProject =/);
  assert.match(
    studio,
    /\.filter\(\(project\) => project\.takes\.length > 0 \|\| project\.track !== null\)/,
  );
  assert.match(studio, /project\.updatedAt >= latest\.updatedAt/);
  // Hero renders/opens/thumbnails the hero project, not active.
  assert.match(studio, /useProjectThumbnail\(heroProject\)/);
  assert.match(studio, /onPress=\{\(\) => openProject\(heroProject\)\}/);
  assert.doesNotMatch(studio, /openProject\(activeProject\)/);
  // Only-empty projects show the first-video state, not Untitled.
  assert.match(studio, /const isEmpty = hydrated && heroProject === null;/);
  // Cold-launch fresh-camera behaviour untouched.
  assert.match(studio, /if \(hasContent\) studio\.createProject\(\);/);
});

test('mix & master: off state explains itself, Use in Project honestly disabled', () => {
  // Off state names both stages instead of one hint in a blank panel.
  assert.match(mix, /styles\.offBlock/);
  assert.match(mix, /Corrective EQ/);
  assert.match(mix, /Master EQ/);
  assert.match(mix, /nothing is analyzed until you turn/);
  // Disabled is a flat elevated fill + secondary label, not teal
  // at 45% opacity, and the reason is printed under the button.
  assert.match(mix, /useButtonDisabled: \{ backgroundColor: colors\.elevated \}/);
  assert.match(mix, /useButtonTextDisabled: \{ color: colors\.labelSecondary \}/);
  assert.match(mix, /const useInProjectHint = canExport/);
  assert.match(mix, /Turn Mix & Master on above/);
  assert.match(mix, /accessibilityHint=\{useInProjectHint \?\? undefined\}/);
  assert.match(
    mix,
    /accessibilityState=\{\{ disabled: !canExport \|\| exporting !== null \}\}/,
  );
  // canExport logic itself unchanged: still gated on enabled+profile.
  assert.match(
    mix,
    /const canExport =\s+mixMasterEnabled && !!profile && !loading && !identicalAb/,
  );
});
