import CoreImage
import ExpoModulesCore
import Foundation

// MARK: - Chroma keying (secondary matte engine)
//
// Colour-key matte beside AI person segmentation, selected per
// clip background (Editor → Background → Keying):
//
//   absent / 'ai' — not this file; the stage uses the Vision
//                   person mask exactly as before.
//   'chroma'      — green/blue/custom screen keyed by chroma
//                   distance. No AI mask is read (or prepared /
//                   export-gated JS-side): props stay in frame
//                   and the key works where Vision finds nobody.
//   'combined'    — chroma matte combined with the AI matte:
//                   'intersect' (default) min(ai, chroma) — AI
//                   removes non-person foreground, chroma
//                   sharpens the edge where the AI matte bleeds
//                   past the subject; 'union' max(ai, chroma) —
//                   rescues same-hue clothing the key eats.
//
// The matte is the SAME format as the AI matte (grayscale
// rgb = alpha, a = 1, canvas extent) and feeds the same
// MaskEdgeRefiner in the Transitions.swift stage: the one Edge
// slider still owns choke/feather, guided snap, despill and
// light wrap. This file adds, before the refiner: spill
// suppression (dominant-channel clamp + desaturation near the
// key hue) and shadow handling (darkened key colour keeps
// partial alpha, colour neutralised to dark grey so the blend
// darkens the new plate like a shadow, not a green tint).
//
// Spec + defaults + math live in src/lib/chromaKey.ts and are
// mirrored here exactly (kernels below); the TS side is
// unit-tested (tests/chroma-key.test.cjs), this side renders.
// Derivation summary: pixel/key → YCbCr (BT.601); pixel chroma
// projected onto key chroma gives key amount t (1 = lit
// screen, <1 = shadow, ~0 = neutral foreground) and
// brightness-invariant hue deviation dist. Alpha ramps on dist
// (tolerance/softness), a t-gate keeps black/white/grey
// foreground opaque, shadowWeight peaks at t ≈ 0.52…0.72
// hue-close. Near-grey keys cross-fade to a luma+chroma
// distance path (shadow from luma ratio). Spill proximity is
// hue-closeness gated by key amount present, so skin against
// a blue key is never desaturated.
//
// PARITY / DETERMINISM: point CIColorKernels only, params
// resolved from the bridge record alone — no time, no
// randomness, no state. Preview and export run this same code
// through the same per-clip stage. Per-side engine instances
// in Transitions.swift (masking QA P0-4 discipline), though
// the kernels themselves are stateless and shared.
//
// FAILURE DISCIPLINE (same as MaskEdgeQuality): a kernel that
// fails to compile returns nil and the caller falls back —
// combined → AI matte alone, chroma → raw frame — never
// black, never a crash.

// MARK: Bridge record (mirrors CompositeKeying in src/index.ts)

/// Keying config for ONE clip's background. JS sends it fully
/// resolved (resolvedKeying in src/lib/chromaKey.ts) and omits
/// it entirely for AI keying, so old payloads are unchanged.
/// Every field still defaults + clamps here so a hand-built
/// request cannot push a kernel out of range.
struct KeyingRecord: Record {
  /// 'chroma' | 'combined' ('ai' = absent record).
  @Field
  var mode: String = "ai"

  /// Key colour, '#RRGGBB' (green/blue preset or custom).
  @Field
  var keyColor: String = "#00B140"

  /// Hue-deviation tolerance 0..1 (default 0.35).
  @Field
  var tolerance: Double = 0.35

  /// Alpha-ramp width past the tolerance 0..1 (default 0.35).
  @Field
  var softness: Double = 0.35

  /// Spill suppression strength 0..1 (default 0.7).
  @Field
  var spill: Double = 0.7

  /// Shadow preservation 0 (key shadows out) .. 1 (default 0.4).
  @Field
  var shadow: Double = 0.4

  /// Combined-mode combination: 'intersect' (default) |
  /// 'union'. Ignored in chroma mode.
  @Field
  var combine: String = "intersect"
}

/// Record → clamped render params. `mode` nil = AI keying
/// (this engine does not run).
struct ChromaKeyResolved {
  enum Mode {
    case chroma
    case combined
  }
  let mode: Mode
  let keyRGB: CIVector
  let tolerance: Double
  let softness: Double
  let spill: Double
  let shadow: Double
  /// True = union (max), false = intersect (min).
  let union: Bool

  static func resolve(_ record: KeyingRecord?) -> ChromaKeyResolved? {
    guard let record else { return nil }
    let mode: Mode
    switch record.mode {
    case "chroma": mode = .chroma
    case "combined": mode = .combined
    default: return nil
    }
    func clamp01(_ v: Double, _ fallback: Double) -> Double {
      v.isFinite ? max(0, min(1, v)) : fallback
    }
    return ChromaKeyResolved(
      mode: mode,
      keyRGB: Self.rgbVector(hex: record.keyColor)
        ?? CIVector(x: 0, y: 0.694, z: 0.251),
      tolerance: clamp01(record.tolerance, 0.35),
      softness: clamp01(record.softness, 0.35),
      spill: clamp01(record.spill, 0.7),
      shadow: clamp01(record.shadow, 0.4),
      union: record.combine == "union")
  }

  /// '#RRGGBB' → vec3 colour vector, nil when malformed.
  static func rgbVector(hex: String) -> CIVector? {
    var text = hex
    if text.hasPrefix("#") { text.removeFirst() }
    guard text.count == 6, let value = UInt32(text, radix: 16) else {
      return nil
    }
    return CIVector(
      x: CGFloat((value >> 16) & 0xFF) / 255,
      y: CGFloat((value >> 8) & 0xFF) / 255,
      z: CGFloat(value & 0xFF) / 255)
  }
}

/// Stateless chroma stage: matte, foreground cleanup, and the
/// AI/chroma combination. One instance per staged side in
/// Transitions.swift, matching the refiner discipline.
final class ChromaKeyEngine {
  /// Chroma alpha matte (grayscale rgb = alpha, a = 1) from
  /// the placed foreground frame — computed AFTER person
  /// placement/drift transforms, from the same placed frame
  /// the subject renders from, so matte and subject align by
  /// construction. Nil on kernel failure (caller falls back).
  func matte(
    foreground: CIImage, params: ChromaKeyResolved, extent: CGRect
  ) -> CIImage? {
    ChromaKeyKernels.matte?.apply(
      extent: extent,
      roiCallback: { _, rect in rect },
      arguments: [
        foreground.cropped(to: extent),
        params.keyRGB,
        NSNumber(value: params.tolerance),
        NSNumber(value: params.softness),
        NSNumber(value: params.shadow),
      ]
    )?.cropped(to: extent)
  }

  /// Spill suppression + shadow neutralisation on a foreground
  /// image (the light-matched subject and the placed frame the
  /// person-effect modes sample). Identity when both strengths
  /// are ~0; nil on kernel failure (caller keeps the input).
  func cleaned(
    foreground: CIImage, params: ChromaKeyResolved, extent: CGRect
  ) -> CIImage? {
    guard params.spill > 0.01 || params.shadow > 0.01 else {
      return foreground
    }
    return ChromaKeyKernels.cleanup?.apply(
      extent: extent,
      roiCallback: { _, rect in rect },
      arguments: [
        foreground.cropped(to: extent),
        params.keyRGB,
        NSNumber(value: params.tolerance),
        NSNumber(value: params.softness),
        NSNumber(value: params.spill),
        NSNumber(value: params.shadow),
      ]
    )?.cropped(to: extent)
  }

  /// Combined matte: intersect = min(ai, chroma), union =
  /// max(ai, chroma). The AI matte is normalised from any
  /// convention (opaque grey / premultiplied white / black),
  /// same rule as MaskEdgeKernels.normalizeMask. Nil on kernel
  /// failure (caller keeps the AI matte).
  func combined(
    aiMatte: CIImage, chromaMatte: CIImage,
    union: Bool, extent: CGRect
  ) -> CIImage? {
    ChromaKeyKernels.combine?.apply(
      extent: extent,
      roiCallback: { _, rect in rect },
      arguments: [
        aiMatte.cropped(to: extent),
        chromaMatte.cropped(to: extent),
        NSNumber(value: union ? 1.0 : 0.0),
      ]
    )?.cropped(to: extent)
  }
}

// MARK: - CI kernels (GPU, compiled once)
//
// The matte and cleanup kernels share one math body (string
// interpolation, no GLSL helper functions — same single-
// function shape as every other kernel in the module). The
// body assumes `vec3 rgb`, `vec3 key`, `float tolerance`,
// `float softness`, `float shadow` in scope and computes
// `float alpha`, `float shadowWeight`, `float spillProximity`
// and `float y`. Mirrors chromaPixel in src/lib/chromaKey.ts
// line for line — keep the two in sync.

enum ChromaKeyKernels {
  private static let mathBody = """
    float y = dot(rgb, vec3(0.299, 0.587, 0.114));
    vec2 c = vec2(dot(rgb, vec3(-0.168736, -0.331264, 0.5)),
                  dot(rgb, vec3(0.5, -0.418688, -0.081312)));
    float ky = dot(key, vec3(0.299, 0.587, 0.114));
    vec2 k = vec2(dot(key, vec3(-0.168736, -0.331264, 0.5)),
                  dot(key, vec3(0.5, -0.418688, -0.081312)));
    float inner = 0.03 + 0.5 * tolerance;
    float width = 0.02 + 0.4 * softness;
    float kSat = length(k);
    float t = dot(c, k) / max(kSat * kSat, 0.000001);
    float dist = length(c - k * t) / max(kSat, 0.0001);
    float hueAlpha = smoothstep(inner, inner + width, dist);
    float darkAlpha = 1.0 - smoothstep(0.16, 0.40, t);
    float shadowBand = smoothstep(0.30, 0.52, t)
                     * (1.0 - smoothstep(0.72, 0.88, t));
    float shadowWeightChroma = (1.0 - hueAlpha) * shadowBand;
    float alphaChroma = max(hueAlpha,
      max(darkAlpha * (1.0 - shadowWeightChroma * shadow),
          shadow * 0.5 * shadowWeightChroma));
    float spillChroma = (1.0 - smoothstep(inner, inner + width + 0.3, dist))
                      * smoothstep(0.05, 0.35, t);
    float grayDist = length(vec3(c - k, 0.59 * (y - ky))) * 1.8;
    float grayAlphaBase = smoothstep(inner, inner + width, grayDist);
    float lumaRatio = y / max(ky, 0.05);
    float grayShadowBand = smoothstep(0.25, 0.55, lumaRatio)
                         * (1.0 - smoothstep(0.85, 1.0, lumaRatio));
    float shadowWeightGray = (1.0 - grayAlphaBase) * grayShadowBand;
    float alphaGray = max(grayAlphaBase,
                          shadow * 0.5 * shadowWeightGray);
    float spillGray = 1.0 - smoothstep(inner, inner + width + 0.3, grayDist);
    float s = smoothstep(0.03, 0.12, kSat);
    float alpha = clamp(mix(alphaGray, alphaChroma, s), 0.0, 1.0);
    float shadowWeight = mix(shadowWeightGray, shadowWeightChroma, s);
    float spillProximity = mix(spillGray, spillChroma, s);
    """

  /// Foreground → grayscale alpha matte (rgb = alpha, a = 1),
  /// the MaskEdgeRefiner input format.
  static let matte = CIColorKernel(source: """
    kernel vec4 chromaMatte(__sample fg, vec3 key, float tolerance,
                            float softness, float shadow) {
      vec3 rgb = clamp(fg.rgb, vec3(0.0), vec3(1.0));
    \(mathBody)
      return vec4(alpha, alpha, alpha, 1.0);
    }
    """)

  /// Foreground colour cleanup: dominant-channel clamp +
  /// desaturation weighted by spill proximity (fading where
  /// alpha ≈ 0 so the screen keeps its true colour for the
  /// refiner's old-background estimate), then shadow pixels
  /// neutralised toward dark grey. Mirrors cleanupPixel in
  /// src/lib/chromaKey.ts.
  static let cleanup = CIColorKernel(source: """
    kernel vec4 chromaCleanup(__sample fg, vec3 key, float tolerance,
                              float softness, float spill, float shadow) {
      vec3 rgb = clamp(fg.rgb, vec3(0.0), vec3(1.0));
    \(mathBody)
      float spillWeight = spill * spillProximity
                        * smoothstep(0.02, 0.25, alpha);
      vec3 dominant = vec3(
        step(max(key.g, key.b) + 0.1, key.r),
        step(max(key.r, key.b) + 0.1, key.g),
        step(max(key.r, key.g) + 0.1, key.b));
      vec3 limits = vec3(max(rgb.g, rgb.b),
                         max(rgb.r, rgb.b),
                         max(rgb.r, rgb.g));
      vec3 clamped = mix(rgb, min(rgb, limits), dominant);
      vec3 despilled = mix(rgb, clamped, spillWeight);
      vec3 cleaned = mix(despilled, vec3(y), spillWeight * 0.85);
      vec3 neutral = vec3(y * 0.5);
      vec3 outRgb = mix(cleaned, neutral, shadow * shadowWeight);
      return vec4(clamp(outRgb, vec3(0.0), vec3(1.0)), 1.0);
    }
    """)

  /// AI matte + chroma matte → combined grayscale matte.
  /// unionFlag 0 = intersect (min), 1 = union (max).
  static let combine = CIColorKernel(source: """
    kernel vec4 chromaCombine(__sample ai, __sample chroma,
                              float unionFlag) {
      float aiRgb = max(ai.r, max(ai.g, ai.b));
      float aiA = ai.a < 0.999 ? ai.a : 0.0;
      float aiAlpha = clamp(max(aiRgb, aiA), 0.0, 1.0);
      float chromaAlpha = clamp(chroma.r, 0.0, 1.0);
      float v = unionFlag > 0.5 ? max(aiAlpha, chromaAlpha)
                                : min(aiAlpha, chromaAlpha);
      return vec4(v, v, v, 1.0);
    }
    """)
}
