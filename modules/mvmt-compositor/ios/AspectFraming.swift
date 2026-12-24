import CoreGraphics
import Foundation

// MARK: - Aspect / framing engine (native half)
//
// Mirror of src/lib/framing.ts — the JS side owns the catalog and
// sends resolved numbers; this file owns the geometry the builder
// applies. Keep the two in sync: EXPORT_CANVAS, the person
// transform clamps, and the safe-area metrics are one contract
// stated twice (preview overlays read the JS copy, the burn-in
// reads this one, and preview == export only holds while they
// agree).
//
// Rules that must not drift:
//  • Default (no aspect / '9:16', identity person transform) is
//    the historical render, byte for byte: canvas from the
//    request, aspect-fill centred transform, overlay metrics keyed
//    off the canvas width (== the short side in portrait).
//  • A non-default aspect renders at its exact export canvas
//    (tier-scaled canvases keep their size — only a canvas whose
//    RATIO disagrees with the mode is repaired, preserving its
//    pixel count).
//  • The person transform folds into the clip's layer transform
//    ONCE, in the builder. With person masking that layer is the
//    cut-out subject (PersonMaskVideoCompositor maps foreground +
//    mask through the layer transform; the background layer keeps
//    its own full-canvas transform), so the subject moves and the
//    plate does not. Without masking it reframes the whole clip.
//    Nothing downstream may apply it a second time.

enum AspectFraming {
  /// Exact full-tier export canvas per aspect mode.
  static func exportCanvas(for aspect: String?) -> CGSize? {
    switch aspect {
    case "9:16": return CGSize(width: 1080, height: 1920)
    case "16:9": return CGSize(width: 1920, height: 1080)
    case "4:5": return CGSize(width: 1080, height: 1350)
    case "1:1": return CGSize(width: 1080, height: 1080)
    case "21:9": return CGSize(width: 2520, height: 1080) // 2520/1080 = 21/9 exactly
    default: return nil
    }
  }

  static func isKnownAspect(_ aspect: String?) -> Bool {
    exportCanvas(for: aspect) != nil
  }

  /// The renderSize for a request: the requested canvas, repaired
  /// only when an explicit aspect mode disagrees with its ratio
  /// (a stale JS canvas can never render the wrong shape; a
  /// tier-scaled canvas — Balanced 1280×720 for 16:9 — already
  /// agrees and passes through untouched). No aspect / 9:16 with
  /// a portrait canvas is the historical path, untouched. A
  /// missing/invalid requested canvas falls back to the mode's
  /// export canvas (1080×1920 when the mode is absent/unknown).
  static func canvasSize(aspect: String?, requestedWidth: Int?, requestedHeight: Int?) -> CGSize {
    let fallback = exportCanvas(for: aspect) ?? CGSize(width: 1080, height: 1920)
    guard let w = requestedWidth, let h = requestedHeight, w > 0, h > 0 else {
      return fallback
    }
    let requested = CGSize(width: w, height: h)
    guard let mode = exportCanvas(for: aspect) else { return requested }
    let requestedRatio = requested.width / requested.height
    let modeRatio = mode.width / mode.height
    // Within 1% the canvas already is this aspect (tier scaling
    // and even-rounding included) — keep its exact size. The
    // exact canvas and its tiers (21:9: 2520×1080, Balanced
    // 1680×720, Small 1260×540) differ by 0 and pass untouched;
    // a stale pre-fix 2560×1080 differs by 1.59% and is repaired.
    if abs(requestedRatio - modeRatio) / modeRatio <= 0.01 { return requested }
    // Repair: same pixel count, the mode's ratio, even dims.
    let pixels = requested.width * requested.height
    let height = (pixels / modeRatio).squareRoot()
    let width = height * modeRatio
    func even(_ v: CGFloat) -> CGFloat { max(2, (v / 2).rounded() * 2) }
    return CGSize(width: even(width), height: even(height))
  }

  // MARK: Person placement

  /// Sanitised person placement for one clip. Identity (scale 1,
  /// offsets 0) is the default and the builder keeps its exact
  /// historical transform for it.
  struct PersonTransform {
    var scale: CGFloat = 1
    var offsetX: CGFloat = 0  // fraction of canvas width, +right
    var offsetY: CGFloat = 0  // fraction of canvas height, +down
    var isIdentity: Bool { scale == 1 && offsetX == 0 && offsetY == 0 }
  }

  /// Bridge values → clamped transform. Clip-level fields win;
  /// the background payload's copies are the fallback (JS resolves
  /// segment > take > project into the clip fields, and mirrors
  /// the project values onto the background). Non-finite values
  /// fall back to identity components — a malformed request
  /// renders unframed, never broken. Clamps match framing.ts
  /// (scale 0.2..1.6, offsets ±0.4; floor rationale in framing.ts).
  static func personTransform(
    clipScale: Double?, clipOffsetX: Double?, clipOffsetY: Double?,
    backgroundScale: Double? = nil, backgroundOffsetX: Double? = nil,
    backgroundOffsetY: Double? = nil
  ) -> PersonTransform {
    func clamped(_ value: Double?, _ fallback: Double, _ range: ClosedRange<Double>) -> CGFloat {
      guard let value, value.isFinite else { return CGFloat(fallback) }
      return CGFloat(min(range.upperBound, max(range.lowerBound, value)))
    }
    return PersonTransform(
      scale: clamped(clipScale ?? backgroundScale, 1, 0.2...1.6),
      offsetX: clamped(clipOffsetX ?? backgroundOffsetX, 0, -0.4...0.4),
      offsetY: clamped(clipOffsetY ?? backgroundOffsetY, 0, -0.4...0.4)
    )
  }

  /// The clip layer transform: preferredTransform, then
  /// aspect-fill into the canvas, then the person placement —
  /// scale about the canvas centre, offset by canvas fractions.
  /// Identity placement reproduces the builder's historical
  /// transform exactly (same operations, same order), so default
  /// renders are unchanged. `fitBackground` is NOT this: the
  /// background plate's fill/fit is the mask compositor's, this
  /// transform is the subject/clip layer only.
  static func clipTransform(
    preferredTransform: CGAffineTransform,
    displayRect: CGRect,
    displaySize: CGSize,
    canvasSize: CGSize,
    person: PersonTransform
  ) -> CGAffineTransform {
    let fillScale = max(canvasSize.width / displaySize.width, canvasSize.height / displaySize.height)
    // Built in steps — the fully chained expression defeats the
    // Swift type-checker (same note as the builder's original).
    var transform = preferredTransform
    transform = transform.concatenating(
      CGAffineTransform(translationX: -displayRect.origin.x, y: -displayRect.origin.y)
    )
    if person.isIdentity {
      transform = transform.concatenating(CGAffineTransform(scaleX: fillScale, y: fillScale))
      let centreX = (canvasSize.width - displaySize.width * fillScale) / 2
      let centreY = (canvasSize.height - displaySize.height * fillScale) / 2
      transform = transform.concatenating(CGAffineTransform(translationX: centreX, y: centreY))
      return transform
    }
    let scale = fillScale * person.scale
    transform = transform.concatenating(CGAffineTransform(scaleX: scale, y: scale))
    // Centre the scaled frame, then offset. +offsetY is DOWN on
    // screen; composition layer space is y-down here (the same
    // space the historical centreY lives in), so it adds directly.
    let centreX = (canvasSize.width - displaySize.width * scale) / 2
      + person.offsetX * canvasSize.width
    let centreY = (canvasSize.height - displaySize.height * scale) / 2
      + person.offsetY * canvasSize.height
    transform = transform.concatenating(CGAffineTransform(translationX: centreX, y: centreY))
    return transform
  }

  // MARK: Overlay safe areas

  /// Safe-area metrics for a canvas — mirror of safeAreaMetrics /
  /// lyricMaxLineWidth in src/lib/framing.ts. Everything keys off
  /// the SHORT side: portrait/square keep the historical
  /// width-based numbers exactly; landscape type/watermark keep
  /// their 1080p size instead of ballooning with the wider frame.
  struct SafeArea {
    /// Short side — the reference dimension (font size base).
    var ref: CGFloat
    var insetX: CGFloat
    var lyricTopInset: CGFloat
    var lyricBottomInset: CGFloat
    var watermarkWidth: CGFloat
    var watermarkMargin: CGFloat
  }

  static func safeArea(canvasSize: CGSize) -> SafeArea {
    let width = max(1, canvasSize.width)
    let height = max(1, canvasSize.height)
    let ref = min(width, height)
    return SafeArea(
      ref: ref,
      insetX: ref * 0.04,
      lyricTopInset: min(ref * 0.16, height * 0.10),
      lyricBottomInset: min(ref * 0.20, height * 0.12),
      watermarkWidth: ref * 0.27,
      watermarkMargin: ref * 0.045
    )
  }

  /// Lyric line width cap: maxWidthRatio of the canvas width,
  /// never wider than 1.6 × ref (ultrawide readability cap).
  static func lyricMaxLineWidth(canvasSize: CGSize, maxWidthRatio: Double) -> CGFloat {
    let ratio = maxWidthRatio.isFinite ? min(1, max(0.3, maxWidthRatio)) : 0.88
    return min(
      canvasSize.width * CGFloat(ratio),
      min(canvasSize.width, canvasSize.height) * 1.6
    )
  }
}
