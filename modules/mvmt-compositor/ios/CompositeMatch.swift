import CoreImage
import ExpoModulesCore
import Foundation

// MARK: - Pro compositing match (shadow / light / colour)
//
// Grounds the cut-out person in the replacement plate:
//   1. CONTACT + AMBIENT SHADOW from the matte — an ambient
//      layer (whole matte, offset away from the plate's light,
//      heavily blurred) plus a contact layer (matte squashed
//      toward the frame bottom into a grounded ellipse-ish
//      blob, tighter blur, stronger), composited over the
//      plate BEFORE the person (Transitions.swift stageClip
//      passes the shadowed plate as the background, so the
//      normal composite, poster modes and continuity split
//      all inherit it).
//   2. COLOUR-TEMPERATURE / INTENSITY MATCH — the plate's
//      average colour is estimated from a 16x16 downsample
//      (one tiny render, cached per plate identity + 0.5s
//      plate-clock bucket) and applied to the person as
//      gentle, hard-capped per-channel gains. The same
//      downsample's bright centroid estimates light direction
//      for the shadow throw, and plate luminance scales
//      shadow opacity (dark plate, weaker shadow).
//   Light wrap already exists (MaskEdgeQuality.swift) and is
//   exposed via Edge detail `wrap` — not duplicated here.
//
// DEFAULTS + MIGRATION (src/lib/compositeMatch.ts, QA P1-5):
// shadow 0.35 / shadowOffset 0.35 / colorMatch 0.3 are the
// defaults for a PRESENT composite (new backgrounds stamp
// them explicitly; fields absent inside a present record
// resolve to them). An ABSENT record — every pre-existing
// stored background — resolves OFF, so old projects keep
// their look instead of gaining shadow/colour match unseen.
// `colorMatch` is the only subject colour match: the legacy
// `lightMatch` slider drives edge light wrap only (the fixed
// brightness/contrast/saturation tweak is removed).
//
// PARITY / DETERMINISM: preview and export run this same code
// in stageClip with the same resolved config. Stats are
// cached per (plate identity, 0.5s bucket) — an approximation
// by design: the first frame rendered inside a bucket seeds
// it, so a preview scrub landing mid-bucket can differ from
// export's bucket-start sample by a fraction of the capped
// gain range. No wall-clock, no randomness.
//
// PERF BOUNDS: stats = one 16x16 render at most twice a
// second per plate; shadow blur runs at half resolution and
// upscales (a shadow has no detail to lose). Every stage is
// optional: any failure returns the input image unchanged —
// never black, never a throw (stageClip is already inside
// the MvmtExceptionGuard).
//
// SLOT DISCIPLINE (masking QA P0-4): one ProCompositor per
// transition side, purpose-keyed CIFilter cache, each purpose
// used at most once per frame graph.

/// Sparse bridge record — mirrors
/// CompositeClipBackground.composite in src/index.ts /
/// BackgroundCompositeConfig in src/lib/compositeMatch.ts.
struct CompositeMatchRecord: Record {
  /// Contact + ambient shadow strength 0..1. Default 0.35.
  @Field
  var shadow: Double? = nil

  /// Shadow throw/softness 0..1 (direction estimated from
  /// the plate). Default 0.35.
  @Field
  var shadowOffset: Double? = nil

  /// Plate colour-temperature/intensity match 0..1.
  /// Default 0.3.
  @Field
  var colorMatch: Double? = nil
}

/// Record → effective values (finite-guarded, clamped).
/// Absent record = OFF (pre-existing projects unchanged);
/// present record = absent fields take the subtle defaults.
struct CompositeMatchResolved {
  var shadow: Double = 0
  var shadowOffset: Double = 0.35
  var colorMatch: Double = 0

  init(record: CompositeMatchRecord?) {
    guard let record else { return }
    shadow = Self.clamped(record.shadow, 0.35)
    shadowOffset = Self.clamped(record.shadowOffset, 0.35)
    colorMatch = Self.clamped(record.colorMatch, 0.3)
  }

  private static func clamped(_ value: Double?, _ fallback: Double) -> Double {
    guard let value, value.isFinite else { return fallback }
    return max(0, min(1, value))
  }
}

/// Plate statistics from the 16x16 downsample: average colour
/// (0..1 sRGB), luminance, and bright-centroid offset from
/// frame centre in −1..1 (CI y-up: y > 0 = light above).
struct PlateStats {
  var r: Double
  var g: Double
  var b: Double
  var luma: Double
  var centroidX: Double
  var centroidY: Double
}

final class ProCompositor {
  private var filters: [String: CIFilter] = [:]
  private let ciContext = CIContext(options: [.useSoftwareRenderer: false])

  /// Shared stats cache (both sides, preview + export
  /// instances): keyed by plate identity + clock bucket, so
  /// the two transition sides staging the same plate share
  /// one sample. Bounded: cleared wholesale past 128 entries.
  private static var statsCache: [String: PlateStats] = [:]
  /// Negative entries: a black/failed plate otherwise paid a
  /// synchronous 16x16 plate render on EVERY frame.
  private static var statsMisses: [String: Date] = [:]
  private static let statsLock = NSLock()

  private func filter(purpose: String, name: String) -> CIFilter? {
    if let cached = filters[purpose] { return cached }
    let created = CIFilter(name: name)
    if let created { filters[purpose] = created }
    return created
  }

  // MARK: Plate statistics

  /// Average colour + light centroid of the plate, or nil on
  /// any failure (caller skips colour match and uses the
  /// fallback light direction for the shadow).
  func plateStats(plate: CIImage, cacheKey: String, extent: CGRect) -> PlateStats? {
    Self.statsLock.lock()
    let cached = Self.statsCache[cacheKey]
    let missedAt = Self.statsMisses[cacheKey]
    Self.statsLock.unlock()
    if let cached { return cached }
    if let missedAt, Date().timeIntervalSince(missedAt) < 5 { return nil }

    guard extent.width.isFinite, extent.height.isFinite,
      extent.width > 0, extent.height > 0,
      extent.width <= 8192, extent.height <= 8192
    else { return nil }
    let side = 16
    let scaled = plate.transformed(by: CGAffineTransform(
      scaleX: CGFloat(side) / extent.width,
      y: CGFloat(side) / extent.height))
    var bytes = [UInt8](repeating: 0, count: side * side * 4)
    let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)
    // Render can raise on a pathological plate graph; a raise
    // leaves bytes zeroed, which the all-zero check below
    // already reads as "no stats" (colour match skipped).
    _ = MvmtExceptionGuard.catching { [self] in
      bytes.withUnsafeMutableBytes { raw in
        guard let base = raw.baseAddress else { return }
        ciContext.render(
          scaled, toBitmap: base, rowBytes: side * 4,
          bounds: CGRect(x: 0, y: 0, width: side, height: side),
          format: .RGBA8, colorSpace: colorSpace)
      }
    }
    var sumR = 0.0, sumG = 0.0, sumB = 0.0
    var weightSum = 0.0, weightedX = 0.0, weightedY = 0.0
    for row in 0..<side {
      for col in 0..<side {
        let i = (row * side + col) * 4
        let r = Double(bytes[i]) / 255
        let g = Double(bytes[i + 1]) / 255
        let b = Double(bytes[i + 2]) / 255
        sumR += r
        sumG += g
        sumB += b
        // Bright areas vote for light direction; squaring
        // luma keeps a uniformly lit plate near centre.
        let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
        let weight = luma * luma
        weightSum += weight
        weightedX += weight * (Double(col) + 0.5) / Double(side)
        // Bitmap rows are top-down; CI y is up.
        weightedY += weight * (Double(side - 1 - row) + 0.5) / Double(side)
      }
    }
    let count = Double(side * side)
    let avgR = sumR / count, avgG = sumG / count, avgB = sumB / count
    // A failed render reads as all-zero; a genuinely black
    // plate is indistinguishable and equally unmatchable.
    guard avgR + avgG + avgB > 0.001 else {
      Self.statsLock.lock()
      if Self.statsMisses.count >= 128 { Self.statsMisses.removeAll() }
      Self.statsMisses[cacheKey] = Date()
      Self.statsLock.unlock()
      return nil
    }
    let centroidX = weightSum > 0.0001
      ? max(-1, min(1, (weightedX / weightSum - 0.5) * 2)) : 0
    let centroidY = weightSum > 0.0001
      ? max(-1, min(1, (weightedY / weightSum - 0.5) * 2)) : 0
    let stats = PlateStats(
      r: avgR, g: avgG, b: avgB,
      luma: 0.2126 * avgR + 0.7152 * avgG + 0.0722 * avgB,
      centroidX: centroidX, centroidY: centroidY)
    Self.statsLock.lock()
    if Self.statsCache.count >= 128 { Self.statsCache.removeAll() }
    Self.statsCache[cacheKey] = stats
    Self.statsLock.unlock()
    return stats
  }

  // MARK: Colour match

  /// Per-channel gains from plate average + amount. Mirrors
  /// plateColorGains in src/lib/compositeMatch.ts — keep in
  /// sync. Hard caps: tint 0.88..1.14, final 0.85..1.18.
  static func plateColorGains(
    stats: PlateStats, amount: Double
  ) -> (r: Double, g: Double, b: Double) {
    let a = max(0, min(1, amount.isFinite ? amount : 0))
    guard a > 0.001, stats.luma > 0.02 else { return (1, 1, 1) }
    let exposure = 1 + max(-0.35, min(0.35, stats.luma - 0.42)) * a * 0.18
    func gain(_ channel: Double) -> Double {
      let chroma = max(0.65, min(1.55, channel / stats.luma))
      let tint = max(0.88, min(1.14, 1 + (chroma - 1) * a * 0.55))
      return max(0.85, min(1.18, tint * exposure))
    }
    return (gain(stats.r), gain(stats.g), gain(stats.b))
  }

  /// Person with plate-temperature gains applied, or the
  /// person unchanged when off / unmeasured / failed.
  func colorMatched(
    _ person: CIImage, stats: PlateStats?, amount: Double, extent: CGRect
  ) -> CIImage {
    guard amount > 0.001, let stats,
      let filter = filter(purpose: "colorMatch", name: "CIColorMatrix")
    else { return person }
    let gains = Self.plateColorGains(stats: stats, amount: amount)
    if abs(gains.r - 1) < 0.002, abs(gains.g - 1) < 0.002,
      abs(gains.b - 1) < 0.002
    {
      return person
    }
    filter.setValue(person, forKey: kCIInputImageKey)
    filter.setValue(CIVector(x: CGFloat(gains.r), y: 0, z: 0, w: 0), forKey: "inputRVector")
    filter.setValue(CIVector(x: 0, y: CGFloat(gains.g), z: 0, w: 0), forKey: "inputGVector")
    filter.setValue(CIVector(x: 0, y: 0, z: CGFloat(gains.b), w: 0), forKey: "inputBVector")
    filter.setValue(CIVector(x: 0, y: 0, z: 0, w: 1), forKey: "inputAVector")
    filter.setValue(CIVector(x: 0, y: 0, z: 0, w: 0), forKey: "inputBiasVector")
    return filter.outputImage?.cropped(to: extent) ?? person
  }

  // MARK: Shadow

  /// Shadow throw in px at a 1080-wide canvas. Mirrors
  /// shadowThrow in src/lib/compositeMatch.ts — keep in sync.
  static func shadowThrow(
    centroidX: Double, centroidY: Double, shadowOffset: Double
  ) -> (dx: Double, dyDown: Double, dist: Double) {
    let offset = max(0, min(1, shadowOffset.isFinite ? shadowOffset : 0.35))
    let dist = 6 + 34 * offset
    let cx = max(-1, min(1, centroidX.isFinite ? centroidX : 0))
    let cy = max(-1, min(1, centroidY.isFinite ? centroidY : 0))
    return (
      dx: max(-1, min(1, -cx * 1.6)) * dist,
      dyDown: dist * (0.55 + 0.45 * cy),
      dist: dist)
  }

  /// Plate with contact + ambient shadow under the person.
  /// `mask` is the placed grayscale matte (rgb = alpha, a = 1)
  /// in canvas space. Returns the plate unchanged when the
  /// shadow is off or any stage fails.
  func shadowedPlate(
    _ plate: CIImage, mask: CIImage, stats: PlateStats?,
    config: CompositeMatchResolved, extent: CGRect
  ) -> CIImage {
    guard config.shadow > 0.001, extent.width > 0, extent.height > 0
    else { return plate }
    let scale = max(0.25, Double(extent.width) / 1080)
    // Fallback light: upper-left, the common key-light side.
    let throw_ = Self.shadowThrow(
      centroidX: stats?.centroidX ?? -0.25,
      centroidY: stats?.centroidY ?? 0.4,
      shadowOffset: config.shadowOffset)
    // Light intensity: a dark plate casts a weaker shadow.
    let intensity = stats.map { max(0.7, min(1.15, 0.75 + 0.5 * $0.luma)) } ?? 1
    let strength = config.shadow * intensity

    // Ambient: whole matte thrown away from the light, soft.
    let ambient = shadowLayer(
      mask: mask, extent: extent,
      transform: CGAffineTransform(
        translationX: CGFloat(throw_.dx * scale),
        y: CGFloat(-throw_.dyDown * scale)),
      blurSigma: (14 + 30 * config.shadowOffset) * scale,
      opacity: strength * 0.45, purpose: "ambient")
    // Contact: matte squashed toward the frame bottom into a
    // grounded blob (ellipse-ish), thrown a touch further,
    // tighter blur, stronger — this is what plants the feet.
    let squash = CGAffineTransform(
      a: 1.04, b: 0, c: 0, d: 0.22,
      tx: extent.midX * (1 - 1.04) + CGFloat(throw_.dx * 1.4 * scale),
      ty: extent.minY * (1 - 0.22) - CGFloat(throw_.dyDown * 0.35 * scale))
    let contact = shadowLayer(
      mask: mask, extent: extent, transform: squash,
      blurSigma: (6 + 14 * config.shadowOffset) * scale,
      opacity: strength * 0.75, purpose: "contact")

    var output = plate
    if let ambient { output = ambient.composited(over: output).cropped(to: extent) }
    if let contact { output = contact.composited(over: output).cropped(to: extent) }
    return output
  }

  /// One shadow layer: matte transformed, blurred at half
  /// resolution, mapped to premultiplied black at `opacity`.
  /// Nil on any filter failure (the other layer / plate
  /// still renders).
  private func shadowLayer(
    mask: CIImage, extent: CGRect, transform: CGAffineTransform,
    blurSigma: Double, opacity: Double, purpose: String
  ) -> CIImage? {
    guard opacity > 0.003,
      let blur = filter(purpose: "\(purpose)Blur", name: "CIGaussianBlur"),
      let matrix = filter(purpose: "\(purpose)Matrix", name: "CIColorMatrix")
    else { return nil }
    let placed = mask.transformed(by: transform).cropped(to: extent)
    // Half-res blur: downscale, blur at half sigma, upscale.
    // Affine resampling is plenty for a shadow edge.
    let half = placed.transformed(by: CGAffineTransform(scaleX: 0.5, y: 0.5))
    blur.setValue(half.clampedToExtent(), forKey: kCIInputImageKey)
    blur.setValue(NSNumber(value: max(0.5, blurSigma * 0.5)), forKey: kCIInputRadiusKey)
    guard let blurred = blur.outputImage else { return nil }
    let restored = blurred
      .transformed(by: CGAffineTransform(scaleX: 2, y: 2))
      .cropped(to: extent)
    // Matte rgb = alpha, a = 1 → black with alpha = matte ×
    // opacity (premultiplied, ready to composite over plate).
    let o = CGFloat(max(0, min(1, opacity)))
    matrix.setValue(restored, forKey: kCIInputImageKey)
    matrix.setValue(CIVector(x: 0, y: 0, z: 0, w: 0), forKey: "inputRVector")
    matrix.setValue(CIVector(x: 0, y: 0, z: 0, w: 0), forKey: "inputGVector")
    matrix.setValue(CIVector(x: 0, y: 0, z: 0, w: 0), forKey: "inputBVector")
    matrix.setValue(CIVector(x: o, y: 0, z: 0, w: 0), forKey: "inputAVector")
    matrix.setValue(CIVector(x: 0, y: 0, z: 0, w: 0), forKey: "inputBiasVector")
    return matrix.outputImage?.cropped(to: extent)
  }
}
