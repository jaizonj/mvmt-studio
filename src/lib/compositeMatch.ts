/**
 * Pro compositing match (Editor → Scene → Composite):
 * contact/ambient shadow, shadow offset, and plate colour-
 * temperature/intensity match for the masked person.
 *
 * MIGRATION (person-isolation QA P1-5, 2026-12-24): this system
 * used to default ON for every background, including projects
 * created before it existed — silently changing their look,
 * stacked on the legacy fixed light tweak. Now:
 *   - composite ABSENT (every pre-existing stored background,
 *     and any payload that omits it) = shadow OFF, colour
 *     match OFF. Existing projects keep the look they had.
 *   - composite PRESENT = the user (or a NEW background, see
 *     newBackgroundComposite) opted in; fields absent inside
 *     it resolve to the subtle defaults below.
 *   - A background created fresh in the panel stamps the
 *     defaults EXPLICITLY, so new work gets shadow/colour
 *     match on subtly while stored work is untouched. That
 *     is why sanitize no longer drops default-valued fields:
 *     an explicit 0.35 is the opt-in marker, distinct from
 *     absent.
 * Sliding a stage to 0 turns it fully off (stored explicitly).
 *
 * ONE light system each, no stacking (same QA item):
 *   - `lightMatch` (legacy slider) drives EDGE LIGHT WRAP
 *     only (wrap = lightMatch x 0.5 unless Edge detail wrap
 *     overrides) — the old fixed brightness/contrast/
 *     saturation subject tweak is removed natively.
 *   - `colorMatch` here is the ONLY subject colour match:
 *     plate-sampled temperature/intensity gains.
 *   - Light wrap is not duplicated here; it lives in Edge
 *     detail (`edgeDetail.wrap`, src/lib/maskEdge.ts).
 *
 * Native mirror: modules/mvmt-compositor/ios/CompositeMatch.swift
 * (CompositeMatchResolved + ProCompositor). The gain/direction
 * maths below is mirrored there — keep the two in sync; this
 * side is unit-tested, that side renders.
 */

export interface BackgroundCompositeConfig {
  /** Contact + ambient shadow strength 0..1. Default 0.35
   *  when composite is present; absent composite = 0 (off). */
  shadow?: number;
  /** Shadow throw/softness 0..1: how far the shadow falls
   *  from the subject (direction is estimated natively from
   *  the plate's bright centroid, opposite the light) and how
   *  soft it blurs. Default 0.35 when composite is present. */
  shadowOffset?: number;
  /** Plate colour-temperature + intensity match applied to
   *  the person 0..1 (gentle, capped gains natively).
   *  Default 0.3 when composite is present; absent composite
   *  = 0 (off). The ONLY subject colour match — Light match
   *  drives edge light wrap only, never subject colour. */
  colorMatch?: number;
}

export type CompositeMatchKey = keyof BackgroundCompositeConfig;

export const COMPOSITE_MATCH_DEFAULTS: Required<BackgroundCompositeConfig> = {
  shadow: 0.35,
  shadowOffset: 0.35,
  colorMatch: 0.3,
};

const KEYS = Object.keys(COMPOSITE_MATCH_DEFAULTS) as CompositeMatchKey[];

function clamp01(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(1, Math.max(0, value))
    : undefined;
}

/** Effective values when composite is absent: pre-existing
 *  projects render exactly as they did before this system. */
export const COMPOSITE_MATCH_OFF: Required<BackgroundCompositeConfig> = {
  shadow: 0,
  shadowOffset: COMPOSITE_MATCH_DEFAULTS.shadowOffset,
  colorMatch: 0,
};

/** What a NEWLY created background stamps: the subtle defaults,
 *  explicit — the opt-in marker that distinguishes new work
 *  (defaults ON) from stored work (absent = off). */
export function newBackgroundComposite(): Required<BackgroundCompositeConfig> {
  return { ...COMPOSITE_MATCH_DEFAULTS };
}

/**
 * Hydration/patch guard: keep only known, finite, clamped
 * fields — INCLUDING default-valued ones (explicit default =
 * opted in, see header). A present-but-empty object stays
 * present ({}) = opted in at defaults; only a missing or
 * non-object composite is absent (= off).
 */
export function sanitizeCompositeMatch(raw: unknown): BackgroundCompositeConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const out: BackgroundCompositeConfig = {};
  for (const key of KEYS) {
    const v = clamp01(r[key]);
    if (v !== undefined) out[key] = v;
  }
  return out;
}

/** Set one field — the panel's patch path. Patching an absent
 *  (legacy, off) composite starts from OFF, so sliding Shadow
 *  on an old project does not also switch colour match on;
 *  patching a present composite keeps its other fields. */
export function withCompositeMatchValue(
  composite: BackgroundCompositeConfig | undefined,
  key: CompositeMatchKey,
  value: number,
): BackgroundCompositeConfig {
  const base = composite === undefined ? { ...COMPOSITE_MATCH_OFF } : { ...composite };
  return sanitizeCompositeMatch({ ...base, [key]: value }) ?? { ...base, [key]: value };
}

/** Composite → every stage's effective value (what native
 *  renders; the panel's slider positions). Absent = OFF
 *  (pre-existing look preserved); present = defaults fill
 *  any field the user has not moved. */
export function resolvedCompositeMatch(
  composite: BackgroundCompositeConfig | undefined,
): Required<BackgroundCompositeConfig> {
  if (composite === undefined) return { ...COMPOSITE_MATCH_OFF };
  const clean = sanitizeCompositeMatch(composite) ?? {};
  return {
    shadow: clean.shadow ?? COMPOSITE_MATCH_DEFAULTS.shadow,
    shadowOffset: clean.shadowOffset ?? COMPOSITE_MATCH_DEFAULTS.shadowOffset,
    colorMatch: clean.colorMatch ?? COMPOSITE_MATCH_DEFAULTS.colorMatch,
  };
}

/**
 * Plate average colour (0..1 sRGB) + match amount → per-channel
 * gains for the person. Chromaticity (channel / luminance) is
 * pulled part-way in, hard-capped so a saturated plate (neon
 * pink) tints gently instead of dyeing skin; a small exposure
 * term follows plate luminance (bright plate lifts the person
 * slightly, dark plate settles them). Near-black plates have
 * no readable temperature → identity. Mirrored in
 * CompositeMatch.swift `plateColorGains`.
 */
export function plateColorGains(
  avg: { r: number; g: number; b: number },
  amount: number,
): { r: number; g: number; b: number } {
  const a = clamp01(amount) ?? 0;
  const luma = 0.2126 * avg.r + 0.7152 * avg.g + 0.0722 * avg.b;
  if (a <= 0.001 || !(luma > 0.02)) return { r: 1, g: 1, b: 1 };
  const exposure =
    1 + Math.min(0.35, Math.max(-0.35, luma - 0.42)) * a * 0.18;
  const gain = (channel: number) => {
    const chroma = Math.min(1.55, Math.max(0.65, channel / luma));
    const tint = Math.min(1.14, Math.max(0.88, 1 + (chroma - 1) * a * 0.55));
    return Math.min(1.18, Math.max(0.85, tint * exposure));
  };
  return { r: gain(avg.r), g: gain(avg.g), b: gain(avg.b) };
}

/**
 * Plate bright-centroid offset (cx, cy in −1..1, CI y-up:
 * cy > 0 = light above) + shadowOffset amount → shadow throw
 * in px at a 1080-wide canvas. The shadow falls away from the
 * light horizontally and always downward (grounded); a higher
 * light throws it further down. Mirrored in
 * CompositeMatch.swift `shadowThrow`.
 */
export function shadowThrow(
  centroid: { x: number; y: number },
  shadowOffset: number,
): { dx: number; dyDown: number; dist: number } {
  const offset = clamp01(shadowOffset) ?? COMPOSITE_MATCH_DEFAULTS.shadowOffset;
  const dist = 6 + 34 * offset;
  const cx = Math.min(1, Math.max(-1, Number.isFinite(centroid.x) ? centroid.x : 0));
  const cy = Math.min(1, Math.max(-1, Number.isFinite(centroid.y) ? centroid.y : 0));
  return {
    dx: Math.min(1, Math.max(-1, -cx * 1.6)) * dist,
    dyDown: dist * (0.55 + 0.45 * cy),
    dist,
  };
}
