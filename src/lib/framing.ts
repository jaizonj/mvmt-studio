import type { AspectRatioId, PersonTransform, Project, ProjectFraming } from '../types';

export type { PersonTransform };

/**
 * Project framing (Editor → Frame, Export → Aspect): output aspect,
 * masked-person scale/position, background fit, guide visibility.
 * Stored on the project (Project.framing); absent = defaults below,
 * so every pre-framing project reads as 9:16, person untouched,
 * background fill — byte-identical renders to before.
 *
 * Person scale/offset resolve segment > take > project and ride
 * the clip payload (edl.ts), so preview and export transform
 * identically; background fit rides the background payload.
 */

export interface AspectOption {
  id: AspectRatioId;
  label: string;
  /** width / height */
  ratio: number;
}

export const ASPECT_OPTIONS: readonly AspectOption[] = [
  { id: '9:16', label: '9:16', ratio: 9 / 16 },
  { id: '16:9', label: '16:9', ratio: 16 / 9 },
  { id: '4:5', label: '4:5', ratio: 4 / 5 },
  { id: '1:1', label: '1:1', ratio: 1 },
  { id: '21:9', label: '21:9', ratio: 21 / 9 },
];

/**
 * Floor 0.2 (was 0.5): a portrait 9:16 take aspect-filled into
 * 21:9 (2520x1080) shows only the middle ~24% of its height;
 * recovering the full body needs personScale ~= 0.24
 * ((1080/2520) * (1080/1920)), and 16:9 needs ~= 0.32. The old
 * 0.5 floor could not get there (masking P1-9). Native clamps
 * mirror this (AspectFraming.personTransform, Transitions stage
 * + keyframes); the masked stage also keeps the uncropped
 * subject/mask so the recovered head/feet actually exist.
 */
export const PERSON_SCALE_MIN = 0.2;
export const PERSON_SCALE_MAX = 1.6;
/** Offset bounds as fractions of canvas width/height. */
export const PERSON_OFFSET_MAX = 0.4;

export const DEFAULT_FRAMING: ProjectFraming = {
  aspect: '9:16',
  personScale: 1,
  personOffsetX: 0,
  personOffsetY: 0,
  backgroundFit: 'fill',
  showGuides: true,
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const num = (v: unknown, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

/** Hydration/UI guard: unknown fields fall back, numbers clamp. */
export function sanitizeFraming(raw: unknown): ProjectFraming {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    aspect: ASPECT_OPTIONS.some((o) => o.id === r.aspect)
      ? (r.aspect as AspectRatioId)
      : DEFAULT_FRAMING.aspect,
    personScale: clamp(num(r.personScale, 1), PERSON_SCALE_MIN, PERSON_SCALE_MAX),
    personOffsetX: clamp(num(r.personOffsetX, 0), -PERSON_OFFSET_MAX, PERSON_OFFSET_MAX),
    personOffsetY: clamp(num(r.personOffsetY, 0), -PERSON_OFFSET_MAX, PERSON_OFFSET_MAX),
    backgroundFit: r.backgroundFit === 'fit' ? 'fit' : 'fill',
    showGuides: typeof r.showGuides === 'boolean' ? r.showGuides : true,
  };
}

/** Effective framing for a project (stored wins, defaults fill gaps). */
export function effectiveFraming(project: Pick<Project, 'framing'> | null | undefined): ProjectFraming {
  return sanitizeFraming(project?.framing);
}

export function aspectRatio(id: AspectRatioId): number {
  return ASPECT_OPTIONS.find((o) => o.id === id)?.ratio ?? 9 / 16;
}

const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);

/**
 * Output canvas for an aspect at a given long edge (the take canvas's
 * long edge in the editor / High, the tier's in export). Keeping the
 * long edge fixed means switching aspect never silently downscales:
 * 1080×1920 takes → 16:9 is 1920×1080, 1:1 is 1920×1920.
 */
export function canvasForAspect(
  id: AspectRatioId,
  longEdge: number,
): { width: number; height: number } {
  const ratio = aspectRatio(id);
  const edge = Math.max(2, longEdge);
  return ratio >= 1
    ? { width: even(edge), height: even(edge / ratio) }
    : { width: even(edge * ratio), height: even(edge) };
}

/** Preview frame size: fit the aspect inside a max box. */
export function previewSizeForAspect(
  id: AspectRatioId,
  maxWidth: number,
  maxHeight: number,
): { width: number; height: number } {
  const ratio = aspectRatio(id);
  const width = Math.min(maxWidth, maxHeight * ratio);
  return { width: Math.round(width), height: Math.round(width / ratio) };
}

/**
 * Safe-zone insets as fractions of frame width/height — where
 * platform chrome sits. 9:16 reserves the TikTok/Reels right rail
 * and bottom caption block; other aspects get a plain 5% margin.
 * Guides only: never burned into the export.
 */
export function safeZoneInsets(id: AspectRatioId): {
  top: number;
  right: number;
  bottom: number;
  left: number;
} {
  return id === '9:16'
    ? { top: 0.06, right: 0.14, bottom: 0.2, left: 0.05 }
    : { top: 0.05, right: 0.05, bottom: 0.05, left: 0.05 };
}

/**
 * Exact full-tier export resolution per aspect (the engine
 * contract): 9:16 1080×1920, 16:9 1920×1080, 4:5 1080×1350,
 * 1:1 1080×1080, 21:9 2520×1080 (2520/1080 = 21/9 exactly;
 * the old 2560×1080 was 2.37:1, 1.59% off). The EDL/compositor renderSize
 * for a non-default aspect IS this canvas; 9:16 keeps the
 * historical behaviour (the take canvas may raise it to 4K on
 * High — see renderCanvasForAspect).
 */
export const EXPORT_CANVAS: Record<AspectRatioId, { width: number; height: number }> = {
  '9:16': { width: 1080, height: 1920 },
  '16:9': { width: 1920, height: 1080 },
  '4:5': { width: 1080, height: 1350 },
  '1:1': { width: 1080, height: 1080 },
  '21:9': { width: 2520, height: 1080 },
};

/** Export quality tiers, as canvas scale factors of EXPORT_CANVAS. */
export type ExportCanvasTier = 'high' | 'tiktok' | 'balanced' | 'small';

const TIER_SCALE: Record<ExportCanvasTier, number> = {
  high: 1,
  // TikTok's tier is the full 1080×1920 canvas for 9:16; for any
  // other aspect it is that aspect's full canvas (60fps H.264 is
  // the tier's other half, handled by the Export screen).
  tiktok: 1,
  balanced: 2 / 3,
  small: 1 / 2,
};

/**
 * Export canvas for an aspect + quality tier. For 9:16 this
 * reproduces the historical tier canvases EXACTLY (1080×1920 /
 * 720×1280 / 540×960); other aspects scale their exact export
 * canvas by the same factors, even-rounded for the encoder.
 * 'high' with a larger take canvas is the caller's call (9:16
 * 4K passthrough) — this returns the aspect's own canvas.
 */
export function exportCanvasForAspect(
  id: AspectRatioId,
  tier: ExportCanvasTier,
): { width: number; height: number } {
  const base = EXPORT_CANVAS[id] ?? EXPORT_CANVAS['9:16'];
  const scale = TIER_SCALE[tier] ?? 1;
  if (scale === 1) return { ...base };
  return { width: even(base.width * scale), height: even(base.height * scale) };
}

/**
 * The canvas a composition renders at for an aspect: non-default
 * aspects render at their exact export canvas (a 4K portrait take
 * conforms into it, it never redefines it); 9:16 keeps the
 * historical take-canvas behaviour (largest recorded frame wins,
 * 1080×1920 floor) so default projects render byte-identically.
 */
export function renderCanvasForAspect(
  id: AspectRatioId,
  takeCanvas?: { width: number; height: number } | null,
): { width: number; height: number } {
  if (id !== '9:16') return { ...EXPORT_CANVAS[id] };
  const floor = EXPORT_CANVAS['9:16'];
  if (!takeCanvas) return { ...floor };
  return takeCanvas.width * takeCanvas.height > floor.width * floor.height
    ? { ...takeCanvas }
    : { ...floor };
}

export const IDENTITY_PERSON_TRANSFORM: PersonTransform = { scale: 1, offsetX: 0, offsetY: 0 };

/** Hydration guard for a stored per-clip override: malformed =
 *  undefined (fall through to the next level), numbers clamped. */
export function sanitizePersonTransform(raw: unknown): PersonTransform | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.scale !== 'number' && typeof r.offsetX !== 'number' && typeof r.offsetY !== 'number'
  ) {
    return undefined;
  }
  return {
    scale: clamp(num(r.scale, 1), PERSON_SCALE_MIN, PERSON_SCALE_MAX),
    offsetX: clamp(num(r.offsetX, 0), -PERSON_OFFSET_MAX, PERSON_OFFSET_MAX),
    offsetY: clamp(num(r.offsetY, 0), -PERSON_OFFSET_MAX, PERSON_OFFSET_MAX),
  };
}

export function isIdentityPersonTransform(t: PersonTransform | undefined): boolean {
  return !t || (t.scale === 1 && t.offsetX === 0 && t.offsetY === 0);
}

/**
 * Resolve one clip's person placement: the segment's override
 * wins, then the take's, then the project's framing. Identity
 * resolves to undefined so callers emit NO transform fields and
 * the request stays byte-identical to the pre-framing one.
 */
export function resolvePersonTransform(
  segment: PersonTransform | undefined,
  take: PersonTransform | undefined,
  project: ProjectFraming | undefined,
): PersonTransform | undefined {
  const resolved =
    sanitizePersonTransform(segment) ??
    sanitizePersonTransform(take) ??
    (project
      ? sanitizePersonTransform({
          scale: project.personScale,
          offsetX: project.personOffsetX,
          offsetY: project.personOffsetY,
        })
      : undefined);
  return isIdentityPersonTransform(resolved) ? undefined : resolved;
}

/**
 * Overlay safe-area metrics for a canvas — ONE formula set shared
 * by the JS preview overlays and the native burn-in
 * (AspectFraming.swift mirrors it exactly; preview == export).
 *
 * Everything keys off the SHORT side (`ref`): for 9:16/4:5/1:1
 * ref == width, so portrait/square numbers are the historical
 * ones unchanged (font = sizeRatio × width, watermark 27% of
 * width, top pad 0.16 × width…); for 16:9/21:9 ref == height
 * (1080), so type and the watermark keep their 1080p size instead
 * of ballooning with the wider frame. Vertical lyric anchors are
 * additionally capped as fractions of height so a landscape line
 * never sits a third of the frame from the edge, and the lyric
 * line width is capped at 1.6 × ref so 21:9 lines stay readable
 * instead of spanning the ultrawide frame.
 */
export interface SafeAreaMetrics {
  /** Short side of the canvas — the reference dimension. */
  ref: number;
  /** Horizontal margin for aligned lyrics / watermark. */
  insetX: number;
  /** Lyric top-anchor inset from the frame top. */
  lyricTopInset: number;
  /** Lyric bottom-anchor inset from the frame bottom. */
  lyricBottomInset: number;
  /** Watermark lockup width (27% of ref). */
  watermarkWidth: number;
  /** Watermark corner margin (4.5% of ref). */
  watermarkMargin: number;
}

export function safeAreaMetrics(canvas: { width: number; height: number }): SafeAreaMetrics {
  const width = Math.max(1, canvas.width);
  const height = Math.max(1, canvas.height);
  const ref = Math.min(width, height);
  return {
    ref,
    insetX: ref * 0.04,
    lyricTopInset: Math.min(ref * 0.16, height * 0.1),
    lyricBottomInset: Math.min(ref * 0.2, height * 0.12),
    watermarkWidth: ref * 0.27,
    watermarkMargin: ref * 0.045,
  };
}

/** Lyric line width cap: the style's maxWidthRatio of the canvas
 *  width, never wider than 1.6 × ref (ultrawide readability cap).
 *  9:16: min(0.88W, 1.6W) = the historical 0.88W. */
export function lyricMaxLineWidth(
  canvas: { width: number; height: number },
  maxWidthRatio: number,
): number {
  const ratio = clamp(num(maxWidthRatio, 0.88), 0.3, 1);
  return Math.min(canvas.width * ratio, Math.min(canvas.width, canvas.height) * 1.6);
}

