/**
 * Chroma keying (Editor → Background → Keying) — the secondary
 * matte engine beside AI person segmentation.
 *
 *   'ai'       — Vision person mask only (the historical path).
 *                Stored config omits `keying` entirely and the
 *                bridge payload omits it too, byte-identical to
 *                the pre-feature shape.
 *   'chroma'   — colour key only: green/blue/custom screen keyed
 *                by chroma distance. No AI mask is prepared,
 *                waited on at export, or read natively — a take
 *                shot on a screen keys even where Vision finds
 *                no person, and non-person foreground (props,
 *                mic stand) stays in frame.
 *   'combined' — both mattes, combined per `combine`:
 *                'intersect' (default) alpha = min(ai, chroma) —
 *                AI removes non-person foreground objects, the
 *                chroma matte sharpens the edge where the AI
 *                matte bleeds past the subject; 'union'
 *                alpha = max(ai, chroma) — rescues same-hue
 *                clothing the key eats, at the cost of keeping
 *                whatever the AI matte includes.
 *
 * The matte this produces is the SAME format as the AI matte
 * (grayscale rgb = alpha, a = 1, canvas extent) and feeds the
 * same MaskEdgeRefiner/stage (MaskEdgeQuality.swift): the one
 * Edge slider still owns choke/feather, guided snap, despill
 * and light wrap. Chroma adds its own colour work BEFORE the
 * refiner: spill suppression (desaturate + dominant-channel
 * clamp near the key hue) and shadow neutralisation (below).
 *
 * MATH (mirrored exactly in modules/mvmt-compositor/ios/
 * ChromaKey.swift — this side is unit-tested, that side
 * renders; keep the two in sync):
 *   Pixel and key colour convert to YCbCr (BT.601). The pixel's
 *   chroma vector c is projected onto the key chroma k:
 *     t    = (c·k)/|k|²   — key-colour amount: 1 on the lit
 *            screen, <1 in shadow / darker same-hue, ~0 for
 *            neutral foreground (black/white/grey), <0 for
 *            opposite-hue foreground (skin vs green).
 *     dist = |c − t·k| / |k| — hue deviation, brightness-
 *            invariant: a shadowed screen pixel keeps dist ≈ 0
 *            while t drops, which is what makes shadow
 *            handling possible at all.
 *   hueAlpha = smoothstep(inner, inner+width, dist), with
 *   inner = 0.03 + 0.5·tolerance, width = 0.02 + 0.4·softness.
 *   darkAlpha = 1 − smoothstep(0.16, 0.40, t) keeps neutral /
 *   opposite-hue foreground (t ≈ 0, dist ≈ 0 — black shirt,
 *   white shirt, grey wall) opaque instead of keyed out.
 *   Shadow: shadowWeight peaks for hue-close pixels with
 *   t ≈ 0.52…0.72 (darkened key colour) and is zero on the lit
 *   screen and on dark foreground. Final alpha is at least
 *   shadow · 0.5 · shadowWeight, so a cast shadow survives as
 *   PARTIAL alpha; the cleanup pass neutralises its colour
 *   toward dark grey, so the blend darkens the new plate like
 *   a shadow instead of tinting it green/blue. shadow = 0
 *   keys the shadow out with the screen. (A darker same-hue
 *   garment is indistinguishable from shadow — 'union'
 *   combined mode or a lower shadow value is the answer.)
 *   Near-grey keys (white/grey wall, |k| ≈ 0) have no hue to
 *   project on: a luma+chroma distance path takes over,
 *   cross-faded by key saturation, with shadow read from the
 *   luma ratio instead of t.
 *   Spill proximity is hue-closeness gated by key amount
 *   present (t > 0) — skin against a BLUE key is hue-close in
 *   projection terms but carries no blue, and must not be
 *   desaturated. Cleanup weight also fades where alpha ≈ 0,
 *   so the screen itself keeps its true colour for the
 *   refiner's old-background estimate.
 *
 * SAMPLING (tap the screen to pick the key colour) — NOT in
 * v1, by design. The preview the user would tap is the native
 * COMPOSITED frame (already keyed over the plate), there is
 * no JS access to source pixels, the preview surface already
 * owns a pinch/pan person-placement gesture, and
 * BackgroundPanel has no handle on the preview or the playhead
 * source time. A correct implementation needs: (1) a native
 * `sampleTakeColor(takeUri, sourceSeconds, x, y)` that decodes
 * one source frame, averages a ~9×9 patch, returns #RRGGBB;
 * (2) editor plumbing — an explicit "Sample" arm state in the
 * panel, a tap recogniser over NativePreview that wins over
 * placement only while armed, and the tap mapped back through
 * canvas aspect/framing/person placement to source-normalised
 * coordinates at the selected cut's current source time;
 * (3) the sampled hex written through the same patchKeying
 * path the swatches use. Until then the panel offers green/
 * blue presets, custom swatches, and a hex field
 * (normalizeKeyColor) for a colour sampled elsewhere.
 */

export type KeyingMode = 'ai' | 'chroma' | 'combined';
export type KeyingCombine = 'off' | 'intersect' | 'union';

/** Stored keying config (TakeBackground.keying). SPARSE: only
 *  non-default fields are stored, and 'ai' is never stored at
 *  all (absent = AI), so old projects are unchanged. */
export interface KeyingConfig {
  mode: Exclude<KeyingMode, 'ai'>;
  /** Key colour #RRGGBB. Absent = chroma green preset. */
  keyColor?: string;
  /** How much hue deviation still keys out, 0..1. */
  tolerance?: number;
  /** Width of the alpha ramp past the tolerance, 0..1. */
  softness?: number;
  /** Spill suppression strength near the key hue, 0..1. */
  spill?: number;
  /** Shadow preservation strength, 0 (key shadows out) .. 1. */
  shadow?: number;
  /** Combined-mode matte combination. Absent = 'intersect';
   *  only 'union' is ever stored. */
  combine?: 'union';
}

/** Fully-resolved keying, as sent in the bridge payload
 *  (CompositeKeying in modules/mvmt-compositor/src/index.ts,
 *  mirrored by KeyingRecord in ChromaKey.swift). JS resolves
 *  every default so native never re-derives them and preview
 *  == export byte-for-byte. */
export interface ResolvedKeying {
  mode: Exclude<KeyingMode, 'ai'>;
  keyColor: string;
  tolerance: number;
  softness: number;
  spill: number;
  shadow: number;
  combine: Exclude<KeyingCombine, 'off'>;
}

export const KEYING_DEFAULTS = {
  keyColor: '#00B140',
  tolerance: 0.35,
  softness: 0.35,
  spill: 0.7,
  shadow: 0.4,
} as const;

/** One-tap screen presets (the two standard screens). */
export const KEY_COLOR_PRESETS: readonly { id: string; label: string; keyColor: string }[] = [
  { id: 'green', label: 'Green screen', keyColor: '#00B140' },
  { id: 'blue', label: 'Blue screen', keyColor: '#0047BB' },
];

/** Custom key-colour swatches: screen variants (lit / deep /
 *  teal-leaning), plus the near-grey keys the luma path serves. */
export const KEY_COLOR_SWATCHES: readonly string[] = [
  '#00B140', '#00FF00', '#008A33', '#19D65A', '#00A878', '#00C2A8',
  '#0047BB', '#0057FF', '#00337F', '#1B6AC9', '#F5F5F5', '#8A8A8A',
];

const HEX = /^#[0-9a-fA-F]{6}$/;
const clamp01 = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback;

/**
 * Hydration guard: malformed/'ai' keying drops to absent (AI
 * segmentation, unchanged payload). A valid config comes back
 * SPARSE — fields at their default are dropped, colours
 * uppercased, numbers clamped 0..1, combine kept only as
 * 'union' in combined mode. Idempotent.
 */
export function sanitizeKeying(raw: unknown): KeyingConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (r.mode !== 'chroma' && r.mode !== 'combined') return undefined;
  const out: KeyingConfig = { mode: r.mode };
  if (typeof r.keyColor === 'string' && HEX.test(r.keyColor)) {
    const keyColor = r.keyColor.toUpperCase();
    if (keyColor !== KEYING_DEFAULTS.keyColor) out.keyColor = keyColor;
  }
  const tolerance = clamp01(r.tolerance, KEYING_DEFAULTS.tolerance);
  if (tolerance !== KEYING_DEFAULTS.tolerance) out.tolerance = tolerance;
  const softness = clamp01(r.softness, KEYING_DEFAULTS.softness);
  if (softness !== KEYING_DEFAULTS.softness) out.softness = softness;
  const spill = clamp01(r.spill, KEYING_DEFAULTS.spill);
  if (spill !== KEYING_DEFAULTS.spill) out.spill = spill;
  const shadow = clamp01(r.shadow, KEYING_DEFAULTS.shadow);
  if (shadow !== KEYING_DEFAULTS.shadow) out.shadow = shadow;
  if (r.mode === 'combined' && r.combine === 'union') out.combine = 'union';
  return out;
}

/** Stored (sparse) keying → fully-resolved payload block, or
 *  undefined for AI (absent — payload unchanged). */
export function resolvedKeying(
  keying: KeyingConfig | undefined,
): ResolvedKeying | undefined {
  const clean = sanitizeKeying(keying);
  if (!clean) return undefined;
  return {
    mode: clean.mode,
    keyColor: clean.keyColor ?? KEYING_DEFAULTS.keyColor,
    tolerance: clean.tolerance ?? KEYING_DEFAULTS.tolerance,
    softness: clean.softness ?? KEYING_DEFAULTS.softness,
    spill: clean.spill ?? KEYING_DEFAULTS.spill,
    shadow: clean.shadow ?? KEYING_DEFAULTS.shadow,
    combine: clean.combine ?? 'intersect',
  };
}

/** True when this background still needs the AI person mask
 *  prepared/read. Chroma-only is the one mode that doesn't. */
export function keyingNeedsAiMask(keying: KeyingConfig | undefined): boolean {
  return sanitizeKeying(keying)?.mode !== 'chroma';
}

/** Which preset a resolved key colour is, for the panel chips.
 *  Anything that is not exactly a preset colour is 'custom'
 *  (swatch pick or a sampled/typed hex). */
export function keyColorPreset(keyColor: string): 'green' | 'blue' | 'custom' {
  const normalized = normalizeKeyColor(keyColor);
  if (normalized === KEY_COLOR_PRESETS[0].keyColor) return 'green';
  if (normalized === KEY_COLOR_PRESETS[1].keyColor) return 'blue';
  return 'custom';
}

/**
 * Custom key colour entry (panel hex field — the v1 stand-in
 * for tap-to-sample, see the header): accepts '#RGB', 'RGB',
 * '#RRGGBB' or 'RRGGBB' in any case, returns canonical
 * '#RRGGBB' uppercase, or undefined when it is not a colour.
 */
export function normalizeKeyColor(input: string): string | undefined {
  const text = input.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(text)) {
    return `#${[...text].map((ch) => ch + ch).join('')}`.toUpperCase();
  }
  if (/^[0-9a-fA-F]{6}$/.test(text)) return `#${text}`.toUpperCase();
  return undefined;
}

/** One panel edit. `mode: 'ai'` clears keying back to absent;
 *  every other field patches the stored sparse config. */
export interface KeyingPatch {
  mode?: KeyingMode;
  keyColor?: string;
  tolerance?: number;
  softness?: number;
  spill?: number;
  shadow?: number;
  combine?: KeyingCombine;
}

/**
 * Apply one panel edit to a take's OWN stored keying (the
 * BackgroundPanel patchEach pattern): switching AI → chroma/
 * combined starts from `fallback` (the panel session's last
 * keying, so tweaks survive an AI detour) or bare defaults;
 * switching to 'ai' returns undefined (absent = AI, payload
 * byte-identical). Result is always sparse-sanitized, so a
 * slider returned to its default drops out of storage.
 */
export function applyKeyingPatch(
  keying: KeyingConfig | undefined,
  patch: KeyingPatch,
  fallback?: KeyingConfig,
): KeyingConfig | undefined {
  if (patch.mode === 'ai') return undefined;
  const base = sanitizeKeying(keying) ?? sanitizeKeying(fallback);
  const mode = patch.mode ?? base?.mode;
  if (!mode) return undefined;
  const keyColor =
    patch.keyColor !== undefined ? normalizeKeyColor(patch.keyColor) : base?.keyColor;
  return sanitizeKeying({
    ...base,
    mode,
    ...(keyColor ? { keyColor } : {}),
    ...(patch.tolerance !== undefined ? { tolerance: patch.tolerance } : {}),
    ...(patch.softness !== undefined ? { softness: patch.softness } : {}),
    ...(patch.spill !== undefined ? { spill: patch.spill } : {}),
    ...(patch.shadow !== undefined ? { shadow: patch.shadow } : {}),
    // combine only means anything in combined mode; sanitize
    // drops it elsewhere and keeps only 'union' (intersect is
    // the absent default).
    ...(patch.combine !== undefined
      ? { combine: patch.combine === 'union' ? 'union' : undefined }
      : {}),
  });
}

/** The four keying sliders, in panel order. Defaults come from
 *  KEYING_DEFAULTS so the detent, storage sparsity and the
 *  native payload can never drift apart. */
export const KEYING_SLIDERS: readonly {
  key: 'tolerance' | 'softness' | 'spill' | 'shadow';
  label: string;
  hint: string;
}[] = [
  { key: 'tolerance', label: 'Tolerance', hint: 'How much of the screen colour keys out' },
  { key: 'softness', label: 'Softness', hint: 'Feather on the key edge' },
  { key: 'spill', label: 'Spill', hint: 'Removes screen colour cast on you' },
  { key: 'shadow', label: 'Shadow', hint: 'Keeps your shadow on the new background' },
];

// MARK: Matte math (mirror of ChromaKey.swift kernels)

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export function hexToRgb(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16);
  return { r: ((n >> 16) & 0xff) / 255, g: ((n >> 8) & 0xff) / 255, b: (n & 0xff) / 255 };
}

/** BT.601 YCbCr, chroma centred on 0. */
export function rgbToYCbCr({ r, g, b }: Rgb): { y: number; cb: number; cr: number } {
  return {
    y: 0.299 * r + 0.587 * g + 0.114 * b,
    cb: -0.168736 * r - 0.331264 * g + 0.5 * b,
    cr: 0.5 * r - 0.418688 * g - 0.081312 * b,
  };
}

const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export interface ChromaParams {
  tolerance: number;
  softness: number;
  spill: number;
  shadow: number;
}

export interface ChromaPixel {
  /** Matte alpha: 0 = keyed out, 1 = foreground, partial in
   *  the softness ramp and in preserved shadow. */
  alpha: number;
  /** 0..1, peaks on darkened key colour (cast shadow). */
  shadowWeight: number;
  /** 0..1 hue-closeness with key amount present (spill). */
  spillProximity: number;
  /** Key-colour amount t (1 = lit screen). */
  keyAmount: number;
}

/** One pixel of the chroma matte — see the header for the
 *  derivation. `key` is the key colour, params resolved. */
export function chromaPixel(rgb: Rgb, key: Rgb, params: ChromaParams): ChromaPixel {
  const { y, cb, cr } = rgbToYCbCr(rgb);
  const k = rgbToYCbCr(key);
  const inner = 0.03 + 0.5 * params.tolerance;
  const width = 0.02 + 0.4 * params.softness;
  const kSat = Math.hypot(k.cb, k.cr);

  // Chroma (saturated key) path.
  const t = (cb * k.cb + cr * k.cr) / Math.max(kSat * kSat, 1e-6);
  const dist = Math.hypot(cb - k.cb * t, cr - k.cr * t) / Math.max(kSat, 1e-4);
  const hueAlpha = smoothstep(inner, inner + width, dist);
  const darkAlpha = 1 - smoothstep(0.16, 0.4, t);
  const shadowBand = smoothstep(0.3, 0.52, t) * (1 - smoothstep(0.72, 0.88, t));
  const shadowWeightChroma = (1 - hueAlpha) * shadowBand;
  const alphaChroma = Math.max(
    hueAlpha,
    darkAlpha * (1 - shadowWeightChroma * params.shadow),
    params.shadow * 0.5 * shadowWeightChroma,
  );
  const spillChroma =
    (1 - smoothstep(inner, inner + width + 0.3, dist)) * smoothstep(0.05, 0.35, t);

  // Near-grey key path: luma + chroma distance, shadow from
  // the luma ratio (darker than the key, same neutrality).
  const grayDist =
    Math.hypot(cb - k.cb, cr - k.cr, 0.59 * (y - k.y)) * 1.8;
  const grayAlphaBase = smoothstep(inner, inner + width, grayDist);
  const lumaRatio = y / Math.max(k.y, 0.05);
  const grayShadowBand =
    smoothstep(0.25, 0.55, lumaRatio) * (1 - smoothstep(0.85, 1, lumaRatio));
  const shadowWeightGray = (1 - grayAlphaBase) * grayShadowBand;
  const alphaGray = Math.max(
    grayAlphaBase,
    params.shadow * 0.5 * shadowWeightGray,
  );
  const spillGray = 1 - smoothstep(inner, inner + width + 0.3, grayDist);

  const s = smoothstep(0.03, 0.12, kSat);
  const mix = (a: number, b: number) => a + (b - a) * s;
  return {
    alpha: mix(alphaGray, alphaChroma),
    shadowWeight: mix(shadowWeightGray, shadowWeightChroma),
    spillProximity: mix(spillGray, spillChroma),
    keyAmount: t,
  };
}

/** Combined-mode matte combination ('off' = chroma alone). */
export function combineAlpha(
  aiAlpha: number,
  chromaAlpha: number,
  combine: KeyingCombine,
): number {
  if (combine === 'intersect') return Math.min(aiAlpha, chromaAlpha);
  if (combine === 'union') return Math.max(aiAlpha, chromaAlpha);
  return chromaAlpha;
}

/**
 * Foreground colour cleanup, mirror of the native cleanup
 * kernel: spill suppression (dominant-channel clamp +
 * desaturation near the key hue, fading where alpha ≈ 0 so
 * the screen keeps its true colour) then shadow
 * neutralisation toward dark grey. Applied to the subject
 * BEFORE MaskEdgeRefiner, whose own despill/light-wrap then
 * work the edge band as usual.
 */
export function cleanupPixel(rgb: Rgb, key: Rgb, params: ChromaParams): Rgb {
  const px = chromaPixel(rgb, key, params);
  const { y } = rgbToYCbCr(rgb);
  const spillWeight =
    params.spill *
    px.spillProximity *
    smoothstep(0.02, 0.25, px.alpha);
  // Clamp only channels where the key colour dominates.
  const dominant = (channel: number, otherMax: number) =>
    channel >= otherMax + 0.1 ? 1 : 0;
  const mask: Rgb = {
    r: dominant(key.r, Math.max(key.g, key.b)),
    g: dominant(key.g, Math.max(key.r, key.b)),
    b: dominant(key.b, Math.max(key.r, key.g)),
  };
  const clamped: Rgb = {
    r: rgb.r + (Math.min(rgb.r, Math.max(rgb.g, rgb.b)) - rgb.r) * mask.r,
    g: rgb.g + (Math.min(rgb.g, Math.max(rgb.r, rgb.b)) - rgb.g) * mask.g,
    b: rgb.b + (Math.min(rgb.b, Math.max(rgb.r, rgb.g)) - rgb.b) * mask.b,
  };
  const despilled: Rgb = {
    r: rgb.r + (clamped.r - rgb.r) * spillWeight,
    g: rgb.g + (clamped.g - rgb.g) * spillWeight,
    b: rgb.b + (clamped.b - rgb.b) * spillWeight,
  };
  const desat = spillWeight * 0.85;
  const cleaned: Rgb = {
    r: despilled.r + (y - despilled.r) * desat,
    g: despilled.g + (y - despilled.g) * desat,
    b: despilled.b + (y - despilled.b) * desat,
  };
  const shadowMix = params.shadow * px.shadowWeight;
  const neutral = y * 0.5;
  return {
    r: cleaned.r + (neutral - cleaned.r) * shadowMix,
    g: cleaned.g + (neutral - cleaned.g) * shadowMix,
    b: cleaned.b + (neutral - cleaned.b) * shadowMix,
  };
}
