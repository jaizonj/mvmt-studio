const { test } = require('node:test');
const assert = require('node:assert');
const { computeEditorLayout, editorLayoutViolations } = require('./.build-editor-layout/src/lib/editorLayout.js');

for (const [w, h, top, bottom] of [[393, 852, 59, 34], [430, 932, 59, 34], [390, 844, 47, 34]]) {
  test(`panel+tab row inside viewport ${w}x${h}`, () => {
    const l = computeEditorLayout(w, h, top, bottom);
    assert.deepStrictEqual(editorLayoutViolations(l, h), []);
    assert.ok(l.panelTop + l.panelHeight <= h, 'panel bottom above fold');
    assert.ok(l.tabRowTop + l.tabRowHeight <= h + 1, 'tab row visible');
    assert.ok(l.previewMaxHeight >= 200, `preview not a strip: ${l.previewMaxHeight}`);
    const share = (l.panelHeight + l.tabRowHeight) / h;
    assert.ok(share > 0.36 && share < 0.46, `bottom area ~40%: ${share}`);
  });
}
