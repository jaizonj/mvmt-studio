/**
 * Editor fixed-column layout (2026-12-25, third tab failure).
 *
 * The Edit screen is NOT a scrolling page. It is a fixed column:
 * header / preview / transport / timeline / tab panel / tab row,
 * every band height computed here so the panel is always fully
 * inside the viewport and selecting a tab swaps visible content
 * with zero scrolling. Panel + tab row together occupy ~40% of
 * the window height at iPhone sizes.
 */
export interface EditorLayout {
  headerHeight: number;
  previewMaxWidth: number;
  previewMaxHeight: number;
  transportHeight: number;
  timelineHeight: number;
  panelHeight: number;
  tabRowHeight: number;
  /** Y of the panel top edge, from window top. */
  panelTop: number;
  /** Y of the tab row top edge, from window top. */
  tabRowTop: number;
  totalHeight: number;
}

export function computeEditorLayout(
  winW: number,
  winH: number,
  insetTop: number,
  insetBottom: number,
): EditorLayout {
  const headerHeight = insetTop + 46;
  const transportHeight = 44;
  const timelineHeight = 118; // section margin 4 + title 20 + gap 4 + editor 90
  const tabRowHeight = 48 + Math.max(insetBottom, 12);
  // Panel body ~32% of window; with the tab row the bottom tool
  // area is ~40%. Floor keeps controls usable on short screens.
  const panelHeight = Math.max(180, Math.min(320, Math.round(winH * 0.32)));
  const previewMaxHeight = Math.max(
    120,
    winH - headerHeight - transportHeight - timelineHeight - panelHeight - tabRowHeight - 2,
  );
  const panelTop = headerHeight + previewMaxHeight + transportHeight + timelineHeight;
  const tabRowTop = panelTop + panelHeight;
  return {
    headerHeight,
    previewMaxWidth: winW - 32,
    previewMaxHeight,
    transportHeight,
    timelineHeight,
    panelHeight,
    tabRowHeight,
    panelTop,
    tabRowTop,
    totalHeight: tabRowTop + tabRowHeight,
  };
}

/** Invariants the device failures violated; asserted in tests. */
export function editorLayoutViolations(layout: EditorLayout, winH: number): string[] {
  const v: string[] = [];
  if (layout.totalHeight > winH + 1) v.push(`total ${layout.totalHeight} exceeds window ${winH}`);
  if (layout.panelTop < 0 || layout.panelTop + layout.panelHeight > winH)
    v.push('panel not fully inside viewport');
  if (layout.tabRowTop + layout.tabRowHeight > winH + 1) v.push('tab row below fold');
  if (layout.panelHeight < 180) v.push('panel too short');
  const bottomShare = (layout.panelHeight + layout.tabRowHeight) / winH;
  if (bottomShare < 0.36 || bottomShare > 0.46)
    v.push(`bottom tool area ${(bottomShare * 100).toFixed(1)}% not ~40%`);
  if (layout.previewMaxHeight < 120) v.push('preview collapsed to strip');
  return v;
}
