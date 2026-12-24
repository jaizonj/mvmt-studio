/**
 * MVMT Studio design tokens — dark pro-editor system (2026-12-24).
 *
 * Identity: traditional native-iOS dark editor (Lightroom / GoPro Quik
 * reference): pure-black background, media dominant on top, a dark
 * tool panel below. ONE accent: teal (#00C2D1) — sliders, selected
 * outlines, primary pill, record centre. Text is white / system gray;
 * dividers are hairlines. No decorative gradients on surfaces — the
 * record button is a flat white ring around a flat teal centre.
 * - System font only (SF Pro on iOS by default — no fontFamily anywhere).
 * - Small gray tabs, selected = white + white underline; thin sliders
 *   with a round white thumb; generous negative space, few elements.
 *
 * Token NAMES are stable from the previous graphite/acid-lime system
 * so every screen compiles unchanged against the new palette.
 */
export const colors = {
  base: '#000000',
  groupedBackground: '#000000',
  /** Bottom tool panel / grouped surface. */
  card: '#1C1C1E',
  cardPressed: '#2C2C2E',
  elevated: '#2C2C2E',
  separator: 'rgba(255,255,255,0.08)',

  label: '#FFFFFF',
  labelSecondary: '#98989F',
  labelTertiary: 'rgba(152,152,159,0.55)',

  // Translucent materials over the camera, so the picture shows through.
  material: 'rgba(28,28,30,0.78)',
  materialBorder: 'rgba(255,255,255,0.14)',

  accent: '#00C2D1', // teal — the single accent colour
  accentDim: 'rgba(0,194,209,0.16)',
  /** Text/icons drawn ON the accent colour: black on teal (ref01/09). */
  onAccent: '#000000',
  danger: '#FF453A', // iOS system red
  success: '#30D158', // iOS system green

  /** Slider / switch unfilled track (= elevated). */
  track: '#2C2C2E',
  /** Waveform bars outside the selected region. */
  waveformDim: 'rgba(255,255,255,0.28)',

  // Additive aliases for the pro-editor vocabulary (same values as the
  // legacy names above; prefer these in new panel/tab code).
  /** Bottom tool panel surface (= card). */
  panel: '#1C1C1E',
  /** Hairline divider (= separator). */
  hairline: 'rgba(255,255,255,0.08)',
  /** Record-button centre teal (= accent). */
  record: '#00C2D1',
};

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 28,
  xxxl: 40,
};

/** Type scale — system font, MVMT weights. */
export const type = {
  largeTitle: { fontSize: 34, fontWeight: '700' as const, letterSpacing: 0.2 },
  title2: { fontSize: 22, fontWeight: '700' as const },
  headline: { fontSize: 17, fontWeight: '600' as const },
  body: { fontSize: 17, fontWeight: '400' as const },
  subhead: { fontSize: 15, fontWeight: '400' as const },
  footnote: { fontSize: 13, fontWeight: '400' as const },
  caption: { fontSize: 12, fontWeight: '500' as const },
};

/** One radius scale everywhere — no per-screen improvisation. */
export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
  sheet: 20,
  pill: 999,
};

export function formatTime(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}
