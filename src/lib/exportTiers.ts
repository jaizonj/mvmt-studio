import { estimateExportBytes, EXPORT_AUDIO_BITRATE_BPS } from './exportSize';
import type { CompositeRequest, PersonMaskPrepareOptions } from './compositor';

/**
 * HQ export tiers (docs/HQ-EXPORT.md) — the render-pipeline quality
 * axis, orthogonal to the Format chips (High/TikTok/Balanced/Small,
 * which own delivery canvas + frame rate + base bitrate).
 *
 *  - standard: today's single-pass render. Stage, grade and lyrics
 *    ride the historical path (grade/lyrics may still take the
 *    existing post-render transcode when a look/size control needs
 *    it — that is not a tier pass and is not sold as one).
 *  - hq: explicit multi-pass. Pass 1 renders the stage CLEAN (no
 *    grade, no lyrics, no watermark); pass 2 burns grade + lyrics +
 *    watermark over the finished stage file at a transparency
 *    bitrate. Lyrics/grade therefore never re-encode through the
 *    stage's animation tool, and the stage master is a vanilla file.
 *  - max: hq's multi-pass plus a 1.25x supersampled stage
 *    (delivery canvas x1.25 per axis, even-rounded) Lanczos-
 *    downscaled to the delivery canvas inside pass 2, and a hi-res
 *    offline person mask (30 fps segmentation sample request,
 *    quality 'auto' — the person-instance ladder, NOT pinned
 *    semantic .accurate: instance union is both the better matte
 *    and the cheaper rung, semantic .accurate only verifies
 *    empty/crowded frames — stored 1080-wide short edge) prepared
 *    before the render and read by the stage instead of the
 *    standard matte.
 *
 * Everything numeric the UI promises comes from here: bitrate,
 * stage canvas, mask recipe, progress weights and the render-work
 * factor. The native engine mirrors the progress weights and the
 * supersample factor (MvmtCompositorModule.render) — keep in step.
 */

export type ExportTierId = 'standard' | 'hq' | 'max';

export interface ExportTierConfig {
  id: ExportTierId;
  label: string;
  /** One-line honest caption for the segmented control. */
  caption: string;
  /** Stage renders clean; grade/lyrics/watermark burn in pass 2. */
  multiPass: boolean;
  /** Stage canvas scale per axis (1.25 = 1.5625x stage pixels). */
  supersample: number;
  /** Pass-2 downscale filter when supersample > 1. */
  downscale: 'none' | 'lanczos';
  /**
   * Video bitrate target in bits per pixel-frame at the DELIVERY
   * canvas/frame rate, clamped to [bitrateFloorBps, bitrateCapBps].
   * 0 = no tier bitrate (the Format chip's rate stands).
   */
  bitsPerPixelFrame: number;
  bitrateFloorBps: number;
  bitrateCapBps: number;
  /** Person-mask recipe this tier prepares + reads. */
  mask: Required<Pick<PersonMaskPrepareOptions, 'fps' | 'quality' | 'maskShortEdge'>>;
  /**
   * Honest progress split: the stage pass owns [0, stageWeight],
   * pass 2 owns the rest. Standard keeps the historical 0.8/0.2
   * split when a transcode follows (and 1.0 when none does — the
   * engine decides; this is the multi-pass split).
   */
  stageProgressWeight: number;
}

export const EXPORT_TIERS: Record<ExportTierId, ExportTierConfig> = {
  standard: {
    id: 'standard',
    label: 'Standard',
    caption: 'One pass — fastest, the render you know.',
    multiPass: false,
    supersample: 1,
    downscale: 'none',
    bitsPerPixelFrame: 0,
    bitrateFloorBps: 0,
    bitrateCapBps: 0,
    mask: { fps: 15, quality: 'auto', maskShortEdge: 540 },
    stageProgressWeight: 0.8,
  },
  hq: {
    id: 'hq',
    label: 'HQ',
    caption: 'Two passes — clean stage, then grade + lyrics at a high bitrate.',
    multiPass: true,
    supersample: 1,
    downscale: 'none',
    // 1080x1920@60 -> ~31 Mbps; 720x1280@30 -> floor 16 Mbps.
    bitsPerPixelFrame: 0.25,
    bitrateFloorBps: 16_000_000,
    bitrateCapBps: 50_000_000,
    mask: { fps: 15, quality: 'auto', maskShortEdge: 540 },
    stageProgressWeight: 0.55,
  },
  max: {
    id: 'max',
    label: 'Max',
    caption: 'HQ + 1.25x supersampled stage, Lanczos downscale, hi-res mask.',
    multiPass: true,
    supersample: 1.25,
    downscale: 'lanczos',
    // 1080x1920@60 -> ~43.5 Mbps.
    bitsPerPixelFrame: 0.35,
    bitrateFloorBps: 24_000_000,
    bitrateCapBps: 80_000_000,
    // 30 fps segmentation sample request (native recipe caps the
    // sample rate at this stored size; baked 2x), quality 'auto'
    // = instance ladder (see header), stored mask 1080-wide
    // short edge (1080x1920 for a 9:16 take).
    mask: { fps: 30, quality: 'auto', maskShortEdge: 1080 },
    stageProgressWeight: 0.45,
  },
};

export const EXPORT_TIER_ORDER: readonly ExportTierId[] = ['standard', 'hq', 'max'];

export function sanitizeExportTier(raw: unknown): ExportTierId {
  return raw === 'hq' || raw === 'max' ? raw : 'standard';
}

const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);

/** Stage canvas for a delivery canvas at this tier (even dims). */
export function stageCanvasForTier(
  tier: ExportTierId,
  delivery: { width: number; height: number },
): { width: number; height: number } {
  const scale = EXPORT_TIERS[tier].supersample;
  if (scale === 1) return { ...delivery };
  return { width: even(delivery.width * scale), height: even(delivery.height * scale) };
}

/**
 * Tier video bitrate (bps) for a delivery canvas + frame rate.
 * Standard returns null: the Format chip's controlled bitrate (or
 * High's uncontrolled HighestQuality render) stands untouched.
 * HQ/Max return their transparency rate; the caller takes the max
 * with any Format rate so a tier never lowers a chosen rate, and a
 * target file size still overrides both.
 */
export function tierVideoBitrateBps(
  tier: ExportTierId,
  delivery: { width: number; height: number },
  frameRate: number,
): number | null {
  const config = EXPORT_TIERS[tier];
  if (config.bitsPerPixelFrame <= 0) return null;
  const pixels = Math.max(1, delivery.width) * Math.max(1, delivery.height);
  const raw = pixels * Math.max(1, frameRate) * config.bitsPerPixelFrame;
  return Math.round(Math.min(config.bitrateCapBps, Math.max(config.bitrateFloorBps, raw)));
}

export interface ExportTierEstimate {
  /** Estimated delivered bytes (video + AAC audio allowance). */
  bytes: number;
  /** Video bitrate the estimate assumes (bps). */
  videoBitrateBps: number;
  /**
   * Render work relative to Standard, in pixel-passes: stage
   * pixels (supersample^2) + pass-2 pixels, over Standard's single
   * delivery-size pass. A measured-factor estimate of relative
   * render time — NOT a wall-clock promise (thermal state, mask
   * prep and encoder variance move real time; the UI labels it
   * "render work", never minutes).
   */
  workFactor: number;
  /** Stage canvas the tier renders at. */
  stageCanvas: { width: number; height: number };
}

/**
 * Estimate for the segmented UI. `formatBitrateBps` is the Format
 * chip's controlled rate (null for High's uncontrolled render —
 * estimated at the HQ transparency rate as a floor and labelled
 * approximate by the caller). `targetSizeMB` > 0 wins outright.
 */
export function estimateExportTier(args: {
  tier: ExportTierId;
  delivery: { width: number; height: number };
  frameRate: number;
  durationSeconds: number;
  formatBitrateBps: number | null;
  targetSizeMB?: number;
}): ExportTierEstimate {
  const config = EXPORT_TIERS[args.tier];
  const stageCanvas = stageCanvasForTier(args.tier, args.delivery);
  const tierRate = tierVideoBitrateBps(args.tier, args.delivery, args.frameRate);
  const videoBitrateBps = Math.max(args.formatBitrateBps ?? 0, tierRate ?? 0);
  const bytes =
    args.targetSizeMB && args.targetSizeMB > 0
      ? Math.round(args.targetSizeMB * 1_000_000)
      : estimateExportBytes(
          videoBitrateBps > 0 ? videoBitrateBps : 16_000_000,
          args.durationSeconds,
          EXPORT_AUDIO_BITRATE_BPS,
        );
  const deliveryPixels = Math.max(1, args.delivery.width * args.delivery.height);
  const stagePixels = stageCanvas.width * stageCanvas.height;
  const workFactor = config.multiPass
    ? (stagePixels + deliveryPixels) / deliveryPixels
    : 1;
  return { bytes, videoBitrateBps, workFactor, stageCanvas };
}

/**
 * Stamp the tier's mask recipe onto a render request's clips so
 * the native stage reads the matte this tier prepared. Only clips
 * that already carry a background are stamped: creating a
 * background payload on a background-less clip would change what
 * the stage renders, and the native clip descriptor carries the
 * mask recipe only on the background record — there is no
 * clip-level recipe field to stamp. Outline-only cuts DO carry
 * a background payload (the exact-original plate: kind 'blurred',
 * blur/dim 0, render = the outline effect — edl.ts
 * outlinePlateBackground), so they are stamped here like any
 * plate clip and read the tier matte. Masked-transition-only
 * clips with no background therefore keep the standard recipe
 * natively (documented ceiling in docs/HQ-EXPORT.md) — the
 * export gate still prepares the tier recipe for every
 * mask-required take, so background/outline clips (the hi-res
 * mask's purpose) always read it.
 */
export function withTierMaskRecipe(
  request: CompositeRequest,
  tier: ExportTierId,
): CompositeRequest {
  // Standard/HQ read the standard recipe the payload already
  // carries (including any per-take sparse quality mode) — only
  // Max's hi-res recipe overrides it.
  if (tier !== 'max') return request;
  const mask = EXPORT_TIERS[tier].mask;
  let changed = false;
  const clips = request.clips.map((clip) => {
    if (!clip.background) return clip;
    changed = true;
    return {
      ...clip,
      background: {
        ...clip.background,
        maskFps: mask.fps,
        maskQuality: mask.quality,
        maskShortEdge: mask.maskShortEdge,
      },
    };
  });
  return changed ? { ...request, clips } : request;
}
