/**
 * Mask edge quality — the ONE Edge slider (docs/audits/mask-edge-quality.md).
 *
 * The user gets a single control, Edge −2 (tight) … +2 (soft),
 * default 0. It maps to the two native refinement radii that must
 * move together: choke (erode the matte inside the fringe of old
 * background colour) and feather (gaussian sigma of the edge ramp).
 * Tighter = more choke, less feather; softer = slight spread, more
 * feather. Everything else in the pipeline (alpha levels, core/soft
 * matte split, guided snap, despill, light wrap, temporal EMA) is
 * internal with spec defaults — never user sliders.
 *
 * This mapping is mirrored in MaskEdgeResolved.resolve
 * (modules/mvmt-compositor/ios/MaskEdgeQuality.swift), which is the
 * side that renders; this side exists so the UI, the sanitiser and
 * tests share one definition. Keep the two in sync.
 */

export const EDGE_MIN = -2;
export const EDGE_MAX = 2;
export const EDGE_DEFAULT = 0;

/** Clamp any stored/slider value into the Edge range. */
export function clampEdge(value: unknown, fallback: number = EDGE_DEFAULT): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(EDGE_MAX, Math.max(EDGE_MIN, value))
    : fallback;
}

export interface EdgeMapping {
  /** Matte erosion in px at a 1080-wide canvas (negative = spread). */
  chokePx: number;
  /** Feather gaussian sigma in px at a 1080-wide canvas. */
  featherSigma: number;
}

/**
 * Edge → radii at the 1080-wide reference canvas (native scales by
 * canvasWidth/1080, so preview and export land the edge in the same
 * place). Spec defaults at 0: choke 1.5px, feather σ0.8.
 * −2 → choke 3.5px, σ0.4 · +2 → choke −0.5px, σ1.6.
 */
export function edgeMapping(
  edge: number,
  detail?: Pick<EdgeDetail, 'contract' | 'soften'>,
  fineDetail = false,
): EdgeMapping {
  const e = clampEdge(edge);
  const contract = clampDetailValue('contract', detail?.contract) ?? EDGE_DETAIL_DEFAULTS.contract;
  const soften = clampDetailValue('soften', detail?.soften) ?? EDGE_DETAIL_DEFAULTS.soften;
  return {
    // Fine detail scales only the slider's choke; an explicit
    // user contract is honoured unscaled (native mirror).
    chokePx: (1.5 - e) * (fineDetail ? MASK_FINE_DETAIL.chokeScale : 1) + contract,
    featherSigma:
      (e < 0 ? 0.8 + 0.2 * e : 0.8 + 0.4 * e) *
      soften *
      (fineDetail ? MASK_FINE_DETAIL.featherScale : 1),
  };
}

/**
 * Pro edge overrides, stored SPARSE on TakeBackground.edgeDetail
 * and sent sparse in the payload (CompositeClipBackground
 * .edgeDetail): a field is present only when the user moved it
 * off its default (wrap excepted — see below), and an all-default
 * detail is absent entirely. Native mirrors: contract/soften in
 * MaskEdgeResolved.resolve, decontaminate → despillStrength,
 * snap → guided-snap band-blend strength, wrap → wrapStrength
 * (MaskEdgeQuality.swift; wired in Transitions.swift).
 */
export interface EdgeDetail {
  /** Contract (+) / expand (−) the matte, extra choke px at a
   *  1080-wide canvas on top of the Edge slider's choke.
   *  Range −2..+2, default 0 (absent). */
  contract?: number;
  /** Feather multiplier on the Edge slider's sigma: 0 = hard
   *  edge, 1 = spec feather, 2 = double. Default 1 (absent). */
  soften?: number;
  /** Colour decontamination (despill/unmix) strength 0..1.
   *  Default 0.8 (absent). */
  decontaminate?: number;
  /** Guided-filter edge-snap strength 0..1 (band blend; 0 skips
   *  the guided pass). Default 1 (absent). */
  snap?: number;
  /** Light-wrap amount 0..1, SEPARATE from Light match: absent =
   *  derived from lightMatch (lightMatch × 0.5, the historical
   *  behaviour); once set it is absolute and Light match no
   *  longer moves it. Reset (absent) restores the derivation. */
  wrap?: number;
}

export type EdgeDetailKey = keyof EdgeDetail;

export const EDGE_DETAIL_RANGES: Record<EdgeDetailKey, { min: number; max: number }> = {
  contract: { min: -2, max: 2 },
  soften: { min: 0, max: 2 },
  decontaminate: { min: 0, max: 1 },
  snap: { min: 0, max: 1 },
  wrap: { min: 0, max: 1 },
};

/** Fixed defaults for the four fields whose default is a
 *  constant; wrap's default is derived from lightMatch. */
export const EDGE_DETAIL_DEFAULTS = {
  contract: 0,
  soften: 1,
  decontaminate: 0.8,
  snap: 1,
} as const;

/** Historical light-wrap derivation: wrapStrength was
 *  clamp(lightMatch) × 0.5 (Transitions.swift), so the default
 *  Light match 0.5 gave the spec wrap 0.25. */
export function defaultWrapForLightMatch(lightMatch: unknown): number {
  const lm =
    typeof lightMatch === 'number' && Number.isFinite(lightMatch)
      ? Math.min(1, Math.max(0, lightMatch))
      : 0.5;
  return lm * 0.5;
}

/** Clamp one detail field; undefined when absent/unusable. */
export function clampDetailValue(key: EdgeDetailKey, value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const { min, max } = EDGE_DETAIL_RANGES[key];
  return Math.min(max, Math.max(min, value));
}

/**
 * Hydration/patch guard: keep only known, finite, clamped fields;
 * drop fields sitting exactly on their fixed default (so sliding
 * back to default, or Reset, returns to the sparse absent form);
 * an empty result is undefined. Wrap is kept whenever valid —
 * its default is derived, so an explicit value is meaningful
 * even when it currently equals the derivation.
 */
export function sanitizeEdgeDetail(raw: unknown): EdgeDetail | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const out: EdgeDetail = {};
  (Object.keys(EDGE_DETAIL_RANGES) as EdgeDetailKey[]).forEach((key) => {
    const v = clampDetailValue(key, r[key]);
    if (v === undefined) return;
    if (key !== 'wrap' && v === EDGE_DETAIL_DEFAULTS[key]) return;
    out[key] = v;
  });
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Set (or, with undefined, clear) one field on a sparse detail,
 *  re-sanitised — the panel's patch path and Reset (clear all =
 *  sanitizeEdgeDetail(undefined)). */
export function withEdgeDetailValue(
  detail: EdgeDetail | undefined,
  key: EdgeDetailKey,
  value: number | undefined,
): EdgeDetail | undefined {
  return sanitizeEdgeDetail({ ...(detail ?? {}), [key]: value });
}

/** Sparse detail + lightMatch → every stage's effective value
 *  (what native renders; the panel's slider positions). */
export function resolvedEdgeDetail(
  detail: EdgeDetail | undefined,
  lightMatch: unknown,
): Required<EdgeDetail> {
  const clean = sanitizeEdgeDetail(detail);
  return {
    contract: clean?.contract ?? EDGE_DETAIL_DEFAULTS.contract,
    soften: clean?.soften ?? EDGE_DETAIL_DEFAULTS.soften,
    decontaminate: clean?.decontaminate ?? EDGE_DETAIL_DEFAULTS.decontaminate,
    snap: clean?.snap ?? EDGE_DETAIL_DEFAULTS.snap,
    wrap: clean?.wrap ?? defaultWrapForLightMatch(lightMatch),
  };
}

/**
 * Legacy stored configs carried `feather` 0…1 (default 0.35)
 * instead of `edge`. Convert on hydration so an old project keeps
 * roughly the edge it had: feather σ was ~0.4 + 1.2·feather, and
 * this inverts edgeMapping's sigma curve (0 → −2, 0.35 → ~0, 1 → +2).
 */
export function edgeFromLegacyFeather(feather: unknown): number {
  if (typeof feather !== 'number' || !Number.isFinite(feather)) return EDGE_DEFAULT;
  const sigma = 0.4 + 1.2 * Math.min(1, Math.max(0, feather));
  return clampEdge(sigma < 0.8 ? (sigma - 0.8) / 0.2 : (sigma - 0.8) / 0.4);
}

/** Alpha levels that solidify the matte core (spec §2, internal). */
export const MASK_LEVELS = { black: 0.08, white: 0.82, coreWhite: 0.55 } as const;

/**
 * AI subject isolation quality mode (docs/audits/ai-isolation-
 * segmentation.md). The recipe itself (fps/quality) lives in
 * matteCache.ts PERSON_MASK_RECIPE — personMasks.ts prepares
 * with it, backgrounds.ts emits it as maskFps/maskQuality on
 * every masked clip, native mirrors it; if they disagree the
 * cache misses and preview falls back to live Vision.
 *
 * Quality is a sparse mode, absent = 'auto':
 *   auto — HQ ladder: person-instance union (iOS 17+) with
 *          semantic-accurate verification, semantic accurate
 *          below iOS 17. The precompute/export matte.
 *   hq   — pin semantic .accurate (instance rung skipped).
 *   live — pin semantic .fast (real-time interim tier; the
 *          compositor's live fallback always uses this tier
 *          regardless of recipe — it never reads this config).
 * 'balanced' remains a valid native recipe string for old
 * payloads but no JS path selects it any more.
 */
export type PersonMaskQualityMode = 'auto' | 'live' | 'hq';
export type PersonMaskRecipeQuality = 'auto' | 'accurate' | 'balanced' | 'fast';

export function resolvePersonMaskQuality(
  mode?: PersonMaskQualityMode | null,
): PersonMaskRecipeQuality {
  if (mode === 'live') return 'fast';
  if (mode === 'hq') return 'accurate';
  return 'auto';
}

/** HQ-matte (instance/accurate) refiner adjustments, mirrored
 *  in MaskEdgeQuality.swift (MaskEdgeParams.fineDetail):
 *  gentler levels keep faint hair strands, less choke/feather
 *  stops resolved strands being eaten, tighter guided snap. */
export const MASK_FINE_DETAIL = {
  chokeScale: 0.55,
  featherScale: 0.8,
  levelsBlack: 0.05,
  levelsWhite: 0.88,
  coreErodePx: 2.2,
  guidedEps: 0.004,
  guidedBandPx: 4.5,
} as const;
