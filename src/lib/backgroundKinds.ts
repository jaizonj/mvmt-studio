import type { GradientDirection, TakeBackground } from '../types';

/**
 * Pure config for the non-media background kinds (solid / gradient /
 * blurred original / transparent / timeline clip): swatches, gradient
 * presets, hex normalisation and the stored-field sanitiser. No Expo
 * imports, so tests/background-kinds.test.cjs can compile it alone;
 * src/lib/backgrounds.ts folds sanitizeBackgroundKindFields into
 * sanitizeTakeBackground and the request payload.
 */

export const BACKGROUND_KINDS = [
  'location',
  'poster',
  'video',
  'photo',
  'solid',
  'gradient',
  'blurred',
  'transparent',
  'clip',
] as const;

export type BackgroundKind = (typeof BACKGROUND_KINDS)[number];

export const GRADIENT_DIRECTIONS: readonly GradientDirection[] = [
  'vertical',
  'horizontal',
  'diagonal',
  'diagonal-up',
];

export const DEFAULT_SOLID_COLOR = '#101012';
export const DEFAULT_GRADIENT_START = '#FF2E88';
export const DEFAULT_GRADIENT_END = '#12002E';
export const DEFAULT_GRADIENT_DIRECTION: GradientDirection = 'vertical';
export const DEFAULT_BLUR_AMOUNT = 0.65;
export const DEFAULT_DIM_AMOUNT = 0.35;
/** Transparent exports cannot carry alpha in the MP4 writer (see
 *  backgrounds.ts / REDESIGN-LEDGER) — this is the solid colour the
 *  export falls back to unless the user picks another. */
export const DEFAULT_TRANSPARENT_FALLBACK = '#000000';

/**
 * The default poster plate a forced-mask cut falls back to
 * (`EdlSegment.maskEnabled === true` on a take with no plate —
 * src/lib/edl.ts / backgrounds.ts). This is the same plate the
 * Mask panel starts a take on when masking is switched on with
 * no plate chosen (HQ_POSTER_BACKGROUNDS[0] in backgrounds.ts);
 * the identity lives here, in the pure module, so the EDL
 * request builder can stamp the fallback plate without importing
 * the Expo-bound catalog. tests/take-effects.test.cjs pins this
 * id/gradient/label to the catalog entry so the two never drift.
 */
export const DEFAULT_MASK_POSTER = {
  posterId: 'poster-hq-acid-green-rave-flyer',
  label: 'Acid Rave',
  gradientTop: '#358708',
  gradientBottom: '#0E3507',
  /** Catalog halftone default for this entry (backgrounds.ts). */
  halftone: 0.5,
} as const;

/**
 * Resolved poster-animation payload for the default mask poster:
 * exactly `resolvedPosterAnimation(undefined, undefined,
 * { halftoneDefault: DEFAULT_MASK_POSTER.halftone })` from
 * backgrounds.ts, spelled out here so the pure EDL builder's
 * fallback plate matches the wired backgrounds.ts payload
 * field-for-field (pinned by tests/take-effects.test.cjs).
 */
export const DEFAULT_MASK_POSTER_ANIMATION = {
  drift: 0.3,
  grainLightSweep: true,
  beatPulse: false,
  elementDrift: 0.25,
  beatPulseAmount: 0.3,
  animate: true,
  speed: 1,
  bloomSeconds: 0.8,
  glow: 0.55,
  depth: 0.6,
  shimmer: 0.35,
  halftone: DEFAULT_MASK_POSTER.halftone,
} as const;

export const SOLID_SWATCHES: readonly string[] = [
  '#000000',
  '#101012',
  '#FFFFFF',
  '#F4E9D8',
  '#FF2E88',
  '#FF3B30',
  '#FF9500',
  '#FFCC00',
  '#34C759',
  '#00C2D1',
  '#0A84FF',
  '#5E5CE6',
  '#BF5AF2',
  '#8E8E93',
];

export interface GradientPreset {
  id: string;
  label: string;
  start: string;
  end: string;
  direction: GradientDirection;
}

export const GRADIENT_PRESETS: readonly GradientPreset[] = [
  { id: 'neon-night', label: 'Neon Night', start: '#FF2E88', end: '#12002E', direction: 'vertical' },
  { id: 'sunset', label: 'Sunset', start: '#FF7E3D', end: '#5E1746', direction: 'vertical' },
  { id: 'ocean', label: 'Ocean', start: '#56CCF2', end: '#0B2A4A', direction: 'vertical' },
  { id: 'forest', label: 'Forest', start: '#2F9E5F', end: '#07130C', direction: 'vertical' },
  { id: 'gold', label: 'Gold', start: '#F2D492', end: '#7A4A12', direction: 'diagonal' },
  { id: 'violet', label: 'Violet', start: '#BF5AF2', end: '#1B0A3A', direction: 'diagonal' },
  { id: 'mono', label: 'Mono', start: '#48484A', end: '#000000', direction: 'vertical' },
  { id: 'cream', label: 'Cream', start: '#F4E9D8', end: '#C9A87C', direction: 'vertical' },
  { id: 'teal-pop', label: 'Teal Pop', start: '#00C2D1', end: '#00333A', direction: 'horizontal' },
];

/** '#rgb' / 'RRGGBB' / '#RRGGBB' (any case) → '#RRGGBB' uppercase,
 *  or undefined when not a hex colour. */
export function normalizeHexColor(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(text)) {
    return `#${[...text].map((c) => c + c).join('')}`.toUpperCase();
  }
  if (/^[0-9a-fA-F]{6}$/.test(text)) return `#${text}`.toUpperCase();
  return undefined;
}

const clamp01 = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(1, Math.max(0, value))
    : fallback;

/** Stored fields for one new kind, or null when the kind's source is
 *  missing/malformed (the whole background drops to None, matching
 *  the location/poster/video/photo rule). Transparent never drops:
 *  its fallback colour defaults. Blurred never drops: amounts clamp
 *  to defaults. */
export function sanitizeBackgroundKindFields(
  kind: BackgroundKind,
  raw: Record<string, unknown>,
): Partial<TakeBackground> | null {
  switch (kind) {
    case 'solid': {
      const color = normalizeHexColor(raw.color);
      return color ? { color } : null;
    }
    case 'gradient': {
      const gradientStart = normalizeHexColor(raw.gradientStart);
      const gradientEnd = normalizeHexColor(raw.gradientEnd);
      if (!gradientStart || !gradientEnd) return null;
      const gradientDirection = GRADIENT_DIRECTIONS.includes(
        raw.gradientDirection as GradientDirection,
      )
        ? (raw.gradientDirection as GradientDirection)
        : DEFAULT_GRADIENT_DIRECTION;
      return { gradientStart, gradientEnd, gradientDirection };
    }
    case 'blurred':
      return {
        blurAmount: clamp01(raw.blurAmount, DEFAULT_BLUR_AMOUNT),
        dimAmount: clamp01(raw.dimAmount, DEFAULT_DIM_AMOUNT),
      };
    case 'transparent':
      return { color: normalizeHexColor(raw.color) ?? DEFAULT_TRANSPARENT_FALLBACK };
    case 'clip': {
      const sourceTakeId =
        typeof raw.sourceTakeId === 'string' && raw.sourceTakeId ? raw.sourceTakeId : undefined;
      return sourceTakeId ? { sourceTakeId } : null;
    }
    default:
      return {};
  }
}

/** Timeline-clip plate URI: resolve the stored take reference against
 *  the project's current takes (never a stored URI, so a re-recorded
 *  or moved take file is followed). Undefined when the source take
 *  was deleted — the payload then drops the background rather than
 *  rendering a stale file. */
export function clipPlateUri(
  sourceTakeId: string | undefined,
  takes: readonly { id: string; uri: string }[] | undefined,
): string | undefined {
  if (!sourceTakeId || !takes) return undefined;
  const uri = takes.find((t) => t.id === sourceTakeId)?.uri;
  return uri ? uri : undefined;
}

/** Bundled-asset fields of a catalog entry (Metro module ids).
 *  `image` is the vertical/default still (also the picker
 *  thumbnail and the animate-off frame of a loop plate);
 *  `imageHorizontal` is the wide-aspect still. `video` is a
 *  single-orientation loop; `videoVertical`/`videoHorizontal`
 *  are aspect variants of one loop plate. */
export interface BackgroundAssetFields {
  image?: number;
  imageHorizontal?: number;
  video?: number;
  videoVertical?: number;
  videoHorizontal?: number;
}

/** True when the entry carries any video loop plate. */
export function backgroundEntryHasVideo(
  entry: BackgroundAssetFields | undefined,
): boolean {
  return (
    entry?.video !== undefined ||
    entry?.videoVertical !== undefined ||
    entry?.videoHorizontal !== undefined
  );
}

/**
 * Which bundled module renders for an output aspect + animate
 * state — the ONE picker preview, export and the export artwork
 * gate all share, so they can never disagree on the plate file.
 * Wide aspects (16:9, 21:9) take the horizontal variant,
 * portrait/square (9:16, 4:5, 1:1; the default when framing is
 * absent) the vertical one. Animate ON + a video plate = the
 * loop (aspect variant, falling back across orientations rather
 * than to the still); animate OFF (or no video) = the still
 * (aspect variant), so a frozen loop poster in a wide project
 * shows its horizontal artwork, never a cropped vertical and
 * never the video file. Gradient-only entries return undefined.
 */
export function backgroundModuleForAspect(
  entry: BackgroundAssetFields | undefined,
  aspect: string | undefined,
  animate = true,
): number | undefined {
  if (!entry) return undefined;
  const wide = aspect === '16:9' || aspect === '21:9';
  if (animate && backgroundEntryHasVideo(entry)) {
    return wide
      ? (entry.videoHorizontal ?? entry.video ?? entry.videoVertical)
      : (entry.videoVertical ?? entry.video ?? entry.videoHorizontal);
  }
  return wide
    ? (entry.imageHorizontal ?? entry.image)
    : (entry.image ?? entry.imageHorizontal);
}
