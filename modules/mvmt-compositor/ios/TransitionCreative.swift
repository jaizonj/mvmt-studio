import AVFoundation
import CoreGraphics
import CoreImage
import Foundation

// MARK: - Creative transitions (Transition GPU Engineer B)
//
// The remaining 15 catalog transitions (docs/TRANSITION-ENGINE.md
// §7): film-burn, light-leak, morph-warp, kaleidoscope,
// beat-drop-zoom, bass-shake, lyric-swipe, strobe-cut, vinyl-spin,
// tape-rewind, neon-trail, echo-ghost, tempo-ramp, shutter,
// page-curl. GPU Core Image effects, called from
// MvmtTransitionRenderer.blend (Transitions.swift) with the two
// STAGED frames — mask/background compositing already applied per
// clip, Look grade after — so preview and export run byte-
// identical effect code over the same frames: parity by
// construction. This file owns no catalog, no tracks and no
// instructions; the core engine (Engineer A) owns those.
//
// DETERMINISM: every effect is a pure function of (outgoing frame,
// incoming frame, eased progress, intensity, seed, frameIndex,
// catalog params). Params arrive from the descriptor
// (transitionInParamsJson, parsed by the builder); each effect
// reads the keys transitions.ts lists in its `nativeParams`.
// frameIndex is derived from progress by the caller on a fixed
// grid, and all pseudo-randomness is a splitmix64 hash of
// (seed, frameIndex, salt) — no Date, no SystemRandom, no
// accumulated state, no feedback buffers (echo/neon are same-frame
// multi-tap copies, never history). Scrubbing to a frame in
// preview and rendering it in export produce the same pixels
// (modulo encoder loss). Endpoints are identity: envelopes are
// sin(pi*p), and p<=0 / p>=1 short-circuit in the renderer.
//
// FAILURE DISCIPLINE: every CIFilter application is nil-safe — a
// missing filter name degrades that step to its input image, never
// a crash and never a failed frame (the compositor contract).
//
// APPROXIMATIONS (named as such in the catalog): morph-warp has no
// optical flow — opposite twirl warps + dissolve read as a morph
// at transition durations. page-curl has no mesh — fold reveal
// with shear + shading gradient. tempo-ramp is visual only: the
// master song is never retimed (sync rule), the ramp is zoom /
// blur / flash steps. lyric-swipe is a panel swipe with the accent
// edge; lyric text stays with the lyric system. Continuity-
// foreground routing (transparent person layers) is NOT supported
// by these whole-frame effects — catalog backgroundModes for
// these ids are with-clip / continuity-whole-frame (§6.2); the
// builder must not split foregrounds for them.

/// The creative transition kinds. Raw values are the catalog ids
/// (src/lib/transitions.ts / docs/TRANSITION-ENGINE.md §7) and
/// mirror the MvmtTransitionKind cases in Transitions.swift.
enum CreativeTransitionKind: String, CaseIterable {
  case filmBurn = "film-burn"
  case lightLeak = "light-leak"
  case morphWarp = "morph-warp"
  case kaleidoscope
  case beatDropZoom = "beat-drop-zoom"
  case bassShake = "bass-shake"
  case lyricSwipe = "lyric-swipe"
  case strobe = "strobe-cut"
  case vinylSpin = "vinyl-spin"
  case tapeRewind = "tape-rewind"
  case neonTrail = "neon-trail"
  case echoGhost = "echo-ghost"
  case tempoRamp = "tempo-ramp"
  case shutter
  case pageCurl = "page-curl"
}

/// The GPU effect engine. One instance per compositor (CIFilter is
/// not thread-safe; requests arrive serially per compositor, the
/// same discipline as LookGradeFilterCache).
final class CreativeTransitionEngine {
  private let filters = LookGradeFilterCache()
  /// Per-render params, set at the top of render(). Requests
  /// arrive serially per compositor instance (the grade-filter
  /// discipline), so instance state cannot cross frames.
  private var intensity: Double = 0.5
  private var seed: Int = 0
  /// Catalog params (flat string map from the descriptor).
  private var params: [String: String] = [:]
  /// Universal travel direction (left/right/up/down).
  private var direction: String = "left"
  /// Focal pivot in canvas coordinates (centre when unset).
  private var focal: CGPoint? = nil
  private var motionBlur: Double? = nil
  private var colorHex: String? = nil

  private func param(_ key: String, default fallback: Double) -> Double {
    params[key].flatMap { Double($0) } ?? fallback
  }
  private func paramBool(_ key: String, default fallback: Bool = false) -> Bool {
    switch params[key] {
    case "1", "true": return true
    case "0", "false": return false
    default: return fallback
    }
  }
  private func focalPoint(_ e: CGRect) -> CGPoint {
    focal ?? CGPoint(x: e.midX, y: e.midY)
  }
  /// Descriptor colorHex (#RRGGBB) as a colour, when present.
  private func hexColor() -> CIColor? {
    guard var text = colorHex, !text.isEmpty else { return nil }
    if text.hasPrefix("#") { text.removeFirst() }
    guard text.count == 6, let value = UInt32(text, radix: 16) else {
      return nil
    }
    return CIColor(
      red: CGFloat((value >> 16) & 0xFF) / 255,
      green: CGFloat((value >> 8) & 0xFF) / 255,
      blue: CGFloat(value & 0xFF) / 255)
  }

  // MARK: Small pure helpers

  private func clamp01(_ v: Double) -> Double { max(0, min(1, v)) }
  private func smooth(_ p: Double) -> Double {
    let t = clamp01(p)
    return t * t * (3 - 2 * t)
  }
  private func easeIn(_ p: Double) -> Double { let t = clamp01(p); return t * t * t }
  private func easeOut(_ p: Double) -> Double {
    let t = 1 - clamp01(p)
    return 1 - t * t * t
  }
  /// 0 at both ends, 1 at the boundary — the envelope most
  /// creative effects ride, so windows start/end on clean frames.
  private func bell(_ p: Double) -> Double {
    // Intensity scales every envelope: 0.35 floor so the effect
    // still reads at low intensity, 1.0 at full.
    sin(Double.pi * clamp01(p)) * (0.35 + 0.65 * clamp01(intensity))
  }

  /// Deterministic pseudo-random in [0, 1) from an integer frame
  /// index + salt (splitmix64). Same frame → same value, always.
  private func hash01(_ frame: Int, _ salt: UInt64) -> Double {
    var z = UInt64(bitPattern: Int64(frame))
      &+ UInt64(bitPattern: Int64(seed)) &* 0xD1B5_4A32_D192_ED03
      &+ salt &* 0x9E37_79B9_7F4A_7C15
    z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
    z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
    z = z ^ (z >> 31)
    return Double(z >> 11) / Double(1 << 53)
  }

  /// One nil-safe CIFilter step: unknown name / no output = input.
  /// A nil image is the generator-filter shape (gradients, stripes,
  /// noise — no input image key is set for those).
  private func apply(
    _ name: String, _ image: CIImage?, _ params: [(String, Any)] = []
  ) -> CIImage? {
    guard let filter = filters.filter(named: name) else { return image }
    if let image {
      filter.setValue(image, forKey: kCIInputImageKey)
    }
    for (key, value) in params {
      filter.setValue(value, forKey: key)
    }
    return filter.outputImage ?? image
  }

  /// Premultiplied alpha scale (the compositor's opacity trick).
  private func faded(_ image: CIImage, _ alpha: Double) -> CIImage {
    let a = CGFloat(clamp01(alpha))
    if a >= 0.999 { return image }
    return apply("CIColorMatrix", image, [
      ("inputRVector", CIVector(x: a, y: 0, z: 0, w: 0)),
      ("inputGVector", CIVector(x: 0, y: a, z: 0, w: 0)),
      ("inputBVector", CIVector(x: 0, y: 0, z: a, w: 0)),
      ("inputAVector", CIVector(x: 0, y: 0, z: 0, w: a)),
    ]) ?? image
  }

  /// Isolate one colour channel (for RGB-split effects).
  private func channel(_ image: CIImage, _ index: Int) -> CIImage {
    func vec(_ i: Int) -> CIVector {
      CIVector(
        x: i == 0 ? 1 : 0, y: i == 1 ? 1 : 0, z: i == 2 ? 1 : 0,
        w: i == 3 ? 1 : 0)
    }
    // Row `index` keeps its component; alpha row keeps alpha so
    // addition compositing of the three channels reconstructs.
    return apply("CIColorMatrix", image, [
      ("inputRVector", index == 0 ? vec(0) : CIVector(x: 0, y: 0, z: 0, w: 0)),
      ("inputGVector", index == 1 ? vec(1) : CIVector(x: 0, y: 0, z: 0, w: 0)),
      ("inputBVector", index == 2 ? vec(2) : CIVector(x: 0, y: 0, z: 0, w: 0)),
      ("inputAVector", vec(3)),
    ]) ?? image
  }

  /// RGB split: red/blue channels offset opposite ways, green
  /// stays — chromatic aberration for bassShake / tapeRewind.
  private func rgbSplit(_ image: CIImage, dx: CGFloat, dy: CGFloat, extent: CGRect) -> CIImage {
    if abs(dx) < 0.5 && abs(dy) < 0.5 { return image }
    let base = image.clampedToExtent()
    let r = channel(base, 0).transformed(
      by: CGAffineTransform(translationX: dx, y: dy))
    let g = channel(base, 1)
    let b = channel(base, 2).transformed(
      by: CGAffineTransform(translationX: -dx, y: -dy))
    let rg = apply("CIAdditionCompositing", r, [("inputBackgroundImage", g)]) ?? g
    let rgb = apply("CIAdditionCompositing", rg, [("inputBackgroundImage", b)]) ?? rg
    return rgb.cropped(to: extent)
  }

  /// Dissolve outgoing → incoming by `amount` (0 = outgoing).
  private func dissolve(_ out: CIImage, _ into: CIImage, _ amount: Double) -> CIImage {
    let a = clamp01(amount)
    if a <= 0.001 { return out }
    if a >= 0.999 { return into }
    return apply("CIDissolveTransition", out, [
      ("inputTargetImage", into),
      ("inputTime", NSNumber(value: a)),
    ]) ?? faded(into, a).composited(over: out)
  }

  /// Scale/rotate/translate about the frame centre, edge-clamped
  /// so zooms and shakes never reveal transparency.
  private func place(
    _ image: CIImage, extent: CGRect,
    scale: Double = 1, rotate: Double = 0, dx: CGFloat = 0, dy: CGFloat = 0,
    shearX: Double = 0
  ) -> CIImage {
    // Focal pivot when the descriptor carries one (zoom/spin
    // kinds); frame centre otherwise, as before.
    let pivot = focalPoint(extent)
    let cx = pivot.x
    let cy = pivot.y
    var t = CGAffineTransform(translationX: -cx, y: -cy)
    if shearX != 0 {
      t = t.concatenating(CGAffineTransform(a: 1, b: 0, c: CGFloat(shearX), d: 1, tx: 0, ty: 0))
    }
    if rotate != 0 {
      t = t.concatenating(CGAffineTransform(rotationAngle: CGFloat(rotate)))
    }
    if scale != 1 {
      let s = CGFloat(max(0.05, scale))
      t = t.concatenating(CGAffineTransform(scaleX: s, y: s))
    }
    t = t.concatenating(CGAffineTransform(translationX: cx + dx, y: cy + dy))
    return image.clampedToExtent().transformed(by: t).cropped(to: extent)
  }

  private func screen(_ top: CIImage, over base: CIImage, alpha: Double) -> CIImage {
    if alpha <= 0.001 { return base }
    let blended = apply("CIScreenBlendMode", faded(top, alpha), [
      ("inputBackgroundImage", base)
    ])
    return blended ?? base
  }

  private func solid(_ color: CIColor, _ rect: CGRect) -> CIImage {
    CIImage(color: color).cropped(to: rect)
  }

  /// Radial gradient image (centre colour → edge colour).
  private func radial(
    centre: CGPoint, radius0: CGFloat, radius1: CGFloat,
    color0: CIColor, color1: CIColor, extent: CGRect
  ) -> CIImage {
    let img = apply("CIRadialGradient", nil, [
      ("inputCenter", CIVector(x: centre.x, y: centre.y)),
      ("inputRadius0", NSNumber(value: Double(radius0))),
      ("inputRadius1", NSNumber(value: Double(radius1))),
      ("inputColor0", color0),
      ("inputColor1", color1),
    ])
    return (img ?? solid(color0, extent)).cropped(to: extent)
  }

  /// Linear gradient image (point0 colour → point1 colour).
  private func linear(
    _ p0: CGPoint, _ p1: CGPoint, _ c0: CIColor, _ c1: CIColor, extent: CGRect
  ) -> CIImage {
    let img = apply("CILinearGradient", nil, [
      ("inputPoint0", CIVector(x: p0.x, y: p0.y)),
      ("inputPoint1", CIVector(x: p1.x, y: p1.y)),
      ("inputColor0", c0),
      ("inputColor1", c1),
    ])
    return (img ?? solid(c0, extent)).cropped(to: extent)
  }

  private func colorControls(
    _ image: CIImage, saturation: Double = 1, brightness: Double = 0,
    contrast: Double = 1
  ) -> CIImage {
    apply("CIColorControls", image, [
      ("inputSaturation", NSNumber(value: saturation)),
      ("inputBrightness", NSNumber(value: brightness)),
      ("inputContrast", NSNumber(value: contrast)),
    ]) ?? image
  }

  // MARK: Entry point

  /// Render one creative-transition frame. `outgoing`/`incoming`
  /// are already canvas-normalised (the compositor applied each
  /// layer's transform); both are cropped to `extent` here.
  /// Pure in (kind, frames, progress, frameIndex, extent).
  func render(
    kind: CreativeTransitionKind,
    outgoing: CIImage, incoming: CIImage,
    progress p: Double, frameIndex frame: Int,
    intensity: Double = 0.5, seed: Int = 0, extent: CGRect,
    params: [String: String] = [:], direction: String = "left",
    focal: CGPoint? = nil, motionBlur: Double? = nil,
    colorHex: String? = nil
  ) -> CIImage {
    self.intensity = clamp01(intensity)
    self.seed = seed
    self.params = params
    self.direction = direction
    self.focal = focal
    self.motionBlur = motionBlur
    self.colorHex = colorHex
    let out = outgoing.cropped(to: extent)
    let inc = incoming.cropped(to: extent)
    let progress = clamp01(p)
    let result: CIImage
    switch kind {
    case .filmBurn:
      result = filmBurn(out, inc, progress, extent)
    case .lightLeak:
      result = lightLeak(out, inc, progress, extent)
    case .morphWarp:
      result = morphWarp(out, inc, progress, extent)
    case .kaleidoscope:
      result = kaleidoscope(out, inc, progress, extent)
    case .beatDropZoom:
      result = beatDropZoom(out, inc, progress, extent)
    case .bassShake:
      result = bassShake(out, inc, progress, frame, extent)
    case .lyricSwipe:
      result = lyricSwipe(out, inc, progress, extent)
    case .strobe:
      result = strobe(out, inc, progress, extent)
    case .vinylSpin:
      result = vinylSpin(out, inc, progress, extent)
    case .tapeRewind:
      result = tapeRewind(out, inc, progress, frame, extent)
    case .neonTrail:
      result = neonTrail(out, inc, progress, extent)
    case .echoGhost:
      result = echoGhost(out, inc, progress, extent)
    case .tempoRamp:
      result = tempoRamp(out, inc, progress, extent)
    case .shutter:
      result = shutter(out, inc, progress, extent)
    case .pageCurl:
      result = pageCurl(out, inc, progress, extent)
    }
    return result.cropped(to: extent)
  }

  // MARK: The 15 effects

  /// Film burn: dissolve under a blooming orange burn with an
  /// exposure spike and sepia heat at the boundary.
  private func filmBurn(_ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect) -> CIImage {
    let b = bell(p)
    var base = dissolve(out, inc, smooth(p))
    base = apply("CIExposureAdjust", base, [
      ("inputEV", NSNumber(value: 1.4 * b))
    ]) ?? base
    let warmth = clamp01(param("warmth", default: 0.7))
    base = apply("CISepiaTone", base, [
      ("inputIntensity", NSNumber(value: 0.65 * warmth * b))
    ]) ?? base
    let cx = e.minX + e.width * CGFloat(0.25 + 0.5 * p)
    let burn = radial(
      centre: CGPoint(x: cx, y: e.midY),
      radius0: 0, radius1: max(e.width, e.height) * 0.75,
      color0: hexColor() ?? CIColor(red: 1, green: 0.45, blue: 0.08, alpha: 1),
      color1: CIColor(red: 0.35, green: 0.02, blue: 0, alpha: 0),
      extent: e)
    var result = screen(burn, over: base, alpha: 0.85 * b)
    let grain = clamp01(param("grain", default: 0.3))
    if grain > 0.01, let noise = apply("CIRandomGenerator", nil) {
      let offset = CGFloat(hash01(7, 71) * 512)
      let shifted = noise
        .transformed(by: CGAffineTransform(translationX: -offset, y: -offset))
        .cropped(to: e)
      result = screen(shifted, over: result, alpha: grain * 0.22 * b)
    }
    return result
  }

  /// Light leak: warm diagonal leak sweeping across the dissolve,
  /// with a cooler counter-leak from the opposite corner.
  private func lightLeak(_ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect) -> CIImage {
    let b = bell(p)
    let base = dissolve(out, inc, smooth(p))
    // Catalog hue + direction (params direction is the travel
    // direction for this kind; universal direction is fallback).
    let hueColor: (CGFloat, CGFloat, CGFloat) = {
      switch params["hue"] {
      case "red": return (1, 0.25, 0.2)
      case "teal": return (0.1, 0.85, 0.85)
      case "violet": return (0.6, 0.35, 1)
      default: return (1, 0.62, 0.25)  // warm
      }
    }()
    let travel = params["direction"] ?? direction
    let sweepProgress = travel == "left" ? 1 - p : p
    let sweep = e.minX + e.width * CGFloat(-0.4 + 1.8 * sweepProgress)
    let leak = linear(
      CGPoint(x: sweep - e.width * 0.45, y: e.maxY),
      CGPoint(x: sweep + e.width * 0.45, y: e.minY),
      CIColor(red: hueColor.0, green: hueColor.1, blue: hueColor.2, alpha: 0),
      CIColor(red: hueColor.0, green: hueColor.1, blue: hueColor.2, alpha: 1),
      extent: e)
    var result = screen(leak, over: base, alpha: 0.75 * b)
    let counter = radial(
      centre: CGPoint(x: e.maxX, y: e.maxY),
      radius0: 0, radius1: max(e.width, e.height) * 0.8,
      color0: CIColor(red: 0.85, green: 0.25, blue: 0.55, alpha: 1),
      color1: CIColor(red: 0.85, green: 0.25, blue: 0.55, alpha: 0),
      extent: e)
    result = screen(counter, over: result, alpha: 0.4 * b)
    return result
  }

  /// Morph warp (approx): opposite twirl/bump warps on the two
  /// frames under a dissolve — no optical flow, reads as a morph
  /// at transition durations.
  private func morphWarp(_ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect) -> CIImage {
    let b = bell(p)
    let fp = focalPoint(e)
    let centre = CIVector(x: fp.x, y: fp.y)
    let radius = NSNumber(value: Double(max(e.width, e.height)) * 0.72)
    let strength = clamp01(param("strength", default: 0.55))
    let bulge = max(-1, min(1, param("bulge", default: 0.3)))
    let angle = 2.1 * strength * b
    var warpedOut = apply("CITwirlDistortion", out.clampedToExtent(), [
      ("inputCenter", centre), ("inputRadius", radius),
      ("inputAngle", NSNumber(value: angle)),
    ]) ?? out
    warpedOut = place(warpedOut, extent: e, scale: 1 + 0.23 * bulge * b)
    var warpedIn = apply("CITwirlDistortion", inc.clampedToExtent(), [
      ("inputCenter", centre), ("inputRadius", radius),
      ("inputAngle", NSNumber(value: -angle)),
    ]) ?? inc
    warpedIn = place(warpedIn, extent: e, scale: 1 + 0.23 * bulge * b)
    return dissolve(warpedOut, warpedIn, smooth(p))
  }

  /// Kaleidoscope: both frames kaleidoscoped, cross-dissolved,
  /// faded in/out over the plain dissolve so the window endpoints
  /// are clean frames.
  private func kaleidoscope(_ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect) -> CIImage {
    let b = bell(p)
    let base = dissolve(out, inc, smooth(p))
    let segments = Int(max(4, min(16, param("segments", default: 8))))
    let rotation = clamp01(param("rotation", default: 0.5))
    let zoom = clamp01(param("zoom", default: 0.4))
    let fp = focalPoint(e)
    func kal(_ image: CIImage) -> CIImage {
      let img = apply("CIKaleidoscope", image.clampedToExtent(), [
        ("inputCount", NSNumber(value: segments)),
        ("inputCenter", CIVector(x: fp.x, y: fp.y)),
        ("inputAngle", NSNumber(value: p * Double.pi * (0.25 + rotation * 1.5))),
      ]) ?? image
      return place(img.cropped(to: e), extent: e, scale: 1 + zoom * 0.5 * b)
    }
    let kaleido = dissolve(kal(out), kal(inc), smooth(p))
    return faded(kaleido, b).composited(over: base)
  }

  /// Beat drop zoom: outgoing punches in accelerating to the
  /// boundary, incoming lands oversized and settles, white flash
  /// on the drop frame.
  private func beatDropZoom(_ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect) -> CIImage {
    let fp = focalPoint(e)
    let centre = CIVector(x: fp.x, y: fp.y)
    let zoom = max(1.1, min(3, param("zoom", default: 2)))
    let blurScale = motionBlur ?? 1
    var result: CIImage
    if p < 0.5 {
      let t = easeIn(p * 2)
      result = place(out, extent: e, scale: 1 + (zoom - 1) * 0.85 * t)
      result = apply("CIZoomBlur", result.clampedToExtent(), [
        ("inputCenter", centre),
        ("inputAmount", NSNumber(value: 36 * blurScale * t)),
      ])?.cropped(to: e) ?? result
    } else {
      let t = easeOut((p - 0.5) * 2)
      let startScale = 1 + (zoom - 1) * 0.65
      result = place(inc, extent: e, scale: startScale - (startScale - 1) * t)
      result = apply("CIZoomBlur", result.clampedToExtent(), [
        ("inputCenter", centre),
        ("inputAmount", NSNumber(value: 36 * blurScale * (1 - t))),
      ])?.cropped(to: e) ?? result
    }
    // Catalog impact shake (deterministic, frame-hashed) + flash.
    let shake = clamp01(param("shake", default: 0.35))
    if shake > 0.01 {
      let step = Int(p * 48)
      let amp = Double(e.width) * 0.02 * shake * bell(p)
      result = place(
        result, extent: e, scale: 1.04,
        dx: CGFloat((hash01(step, 91) * 2 - 1) * amp),
        dy: CGFloat((hash01(step, 97) * 2 - 1) * amp))
    }
    let flashParam = clamp01(param("flash", default: 0.25))
    let flash = max(0, 1 - abs(p - 0.5) * 8) * (0.2 + flashParam)
    return screen(solid(CIColor(red: 1, green: 1, blue: 1), e), over: result, alpha: flash)
  }

  /// Bass shake: hard switch on the boundary, deterministic
  /// hash-driven shake + RGB split riding the bell envelope.
  private func bassShake(
    _ out: CIImage, _ inc: CIImage, _ p: Double, _ frame: Int, _ e: CGRect
  ) -> CIImage {
    let b = bell(p)
    let img = p < 0.5 ? out : inc
    let amplitude = clamp01(param("amplitude", default: 0.5))
    let frequency = max(0.5, min(4, param("frequency", default: 1.5)))
    let rgbOffset = clamp01(param("rgbOffset", default: 0.2))
    let amp = Double(e.width) * 0.056 * amplitude * b
    let step = Int(Double(frame) * frequency)
    let dx = CGFloat((hash01(step, 11) * 2 - 1) * amp)
    let dy = CGFloat((hash01(step, 23) * 2 - 1) * amp)
    let shaken = place(img, extent: e, scale: 1.1, dx: dx, dy: dy)
    return rgbSplit(
      shaken, dx: CGFloat(amp * rgbOffset * 1.6),
      dy: CGFloat(amp * rgbOffset * 0.7), extent: e)
  }

  /// Lyric swipe: incoming panel swipes in over a parallaxing,
  /// dimming outgoing frame, teal accent edge on the panel.
  private func lyricSwipe(_ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect) -> CIImage {
    // Catalog direction + trail. followLyric is INERT: no lyric
    // geometry reaches native, the panel never follows text.
    let s = easeOut(p)
    let travel = params["direction"] ?? direction
    let sign: Double = travel == "right" ? -1 : 1
    let vertical = travel == "up" || travel == "down"
    let vSign: Double = travel == "down" ? -1 : 1
    let outPlaced = place(
      colorControls(out, brightness: -0.16 * s), extent: e,
      scale: 1.04,
      dx: vertical ? 0 : CGFloat(-sign * Double(e.width) * 0.32 * s),
      dy: vertical ? CGFloat(-vSign * Double(e.height) * 0.32 * s) : 0)
    let inOffset = CGFloat(sign * Double(e.width) * (1 - s))
    let inOffsetY = CGFloat(vSign * Double(e.height) * (1 - s))
    let inPlaced = inc.clampedToExtent()
      .transformed(by: CGAffineTransform(
        translationX: vertical ? 0 : inOffset,
        y: vertical ? inOffsetY : 0))
      .cropped(to: e)
    var result = inPlaced.composited(over: outPlaced)
    let trail = clamp01(param("trail", default: 0.6))
    if trail > 0.01 {
      for k in 1...2 {
        let ghost = inc.clampedToExtent()
          .transformed(by: CGAffineTransform(
            translationX: vertical ? 0 : inOffset + CGFloat(sign * Double(e.width) * 0.03 * Double(k)),
            y: vertical ? inOffsetY + CGFloat(vSign * Double(e.height) * 0.03 * Double(k)) : 0))
          .cropped(to: e)
        result = faded(ghost, trail * 0.22 / Double(k)).composited(over: result)
      }
    }
    // Accent edge riding the panel's leading edge (teal #0CA6B5,
    // the record-button teal). Off-frame at both endpoints.
    let barWidth = max(2, e.width * CGFloat(0.004 + 0.02 * clamp01(param("trail", default: 0.6))))
    let bar = solid(
      CIColor(red: 0.047, green: 0.651, blue: 0.710),
      CGRect(x: e.minX + inOffset - barWidth, y: e.minY, width: barWidth, height: e.height))
    result = bar.composited(over: result)
    return result
  }

  /// Strobe: accelerating flash frames alternating the two cuts
  /// with black/white, settling on the incoming frame. Pure
  /// function of progress — same frame, same flash, every render.
  private func strobe(_ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect) -> CIImage {
    if p <= 0.001 { return out }
    if p >= 0.92 { return inc }
    // Catalog flashes/duty/invert; flash count is capped
    // (photosafety, docs/TRANSITION-ENGINE.md §9).
    let flashes = max(1, min(6, param("flashes", default: 3) * (0.5 + clamp01(intensity))))
    let duty = max(0.1, min(0.9, param("duty", default: 0.5)))
    let invert = paramBool("invert")
    let phase = p * p * flashes * 2
    let step = Int(phase)
    let withinStep = phase - Double(step)
    if step % 2 == 1 && withinStep < duty * 2 - 0.0 {
      let white = (step % 4 == 1) != invert
      return solid(
        white ? CIColor(red: 1, green: 1, blue: 1) : CIColor(red: 0, green: 0, blue: 0), e)
    }
    return p < 0.5 ? out : inc
  }

  /// Vinyl spin: outgoing spins down and shrinks, incoming
  /// counter-spins in to rest, over black with a groove vignette.
  private func vinylSpin(_ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect) -> CIImage {
    let s = smooth(p)
    let black = solid(CIColor(red: 0, green: 0, blue: 0), e)
    let sign: Double = params["direction"] == "counter" ? -1 : 1
    let turns = max(0.5, min(3, param("turns", default: 1)))
    let wobble = clamp01(param("wobble", default: 0.3))
    let wobbleScale = 1 + wobble * 0.05 * sin(p * Double.pi * 6) * bell(p)
    let spunOut = place(
      out, extent: e, scale: (1 - 0.45 * s) * wobbleScale,
      rotate: sign * turns * 2 * Double.pi * easeIn(p) * 0.8)
    let spunIn = place(
      inc, extent: e, scale: (0.55 + 0.45 * s) * wobbleScale,
      rotate: -sign * turns * 2 * Double.pi * (1 - easeOut(p)) * 0.8)
    var result = dissolve(
      spunOut.composited(over: black), spunIn.composited(over: black), s)
    result = apply("CIVignette", result, [
      ("inputRadius", NSNumber(value: Double(max(e.width, e.height)) * 0.62)),
      ("inputIntensity", NSNumber(value: 1.1 * bell(p))),
    ])?.cropped(to: e) ?? result
    return result
  }

  /// Tape rewind: horizontal squeeze oscillation, RGB split, a
  /// deterministic noise tracking bar, desaturation + flicker.
  private func tapeRewind(
    _ out: CIImage, _ inc: CIImage, _ p: Double, _ frame: Int, _ e: CGRect
  ) -> CIImage {
    let b = bell(p)
    var img = p < 0.5 ? out : inc
    let streaks = clamp01(param("streaks", default: 0.6))
    let squeeze = 1 + 0.37 * streaks * sin(p * Double.pi * 4) * b
    let cx = e.midX
    let t = CGAffineTransform(translationX: -cx, y: 0)
      .concatenating(CGAffineTransform(scaleX: CGFloat(squeeze), y: 1))
      .concatenating(CGAffineTransform(translationX: cx, y: 0))
    img = img.clampedToExtent().transformed(by: t).cropped(to: e)
    let flicker = (hash01(frame, 37) - 0.5) * 0.14 * b
    img = colorControls(img, saturation: 1 - 0.65 * b, brightness: flicker)
    img = rgbSplit(img, dx: CGFloat(Double(e.width) * 0.02 * streaks * b), dy: 0, extent: e)
    // Tracking bar: a strip of generated noise travelling down
    // the frame; the crop offset is frame-hashed, so the noise
    // pattern is deterministic per frame.
    if let noise = apply("CIRandomGenerator", nil) {
      let tracking = clamp01(param("tracking", default: 0.5))
      let barHeight = e.height * CGFloat(0.02 + tracking * 0.14)
      let barY = e.minY + e.height * CGFloat(1 - p) - barHeight / 2
      let noiseOffset = CGFloat(hash01(frame, 53) * 512)
      let strip = noise
        .transformed(by: CGAffineTransform(translationX: -noiseOffset, y: -noiseOffset))
        .cropped(to: CGRect(x: e.minX, y: barY, width: e.width, height: barHeight))
      img = screen(strip, over: img, alpha: (0.1 + 0.6 * clamp01(param("tracking", default: 0.5))) * b)
    }
    return img
  }

  /// Neon trail: edge-detected neon glow of the incoming frame
  /// trailing offset copies over the dissolve.
  private func neonTrail(_ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect) -> CIImage {
    let b = bell(p)
    var result = dissolve(out, inc, smooth(p))
    var edges = apply("CIEdges", inc.clampedToExtent(), [
      ("inputIntensity", NSNumber(value: 2.2)),
    ])?.cropped(to: e) ?? inc
    edges = colorControls(edges, saturation: 2.4, contrast: 1.15)
    let hueAngle: Double = {
      switch params["hue"] {
      case "magenta": return 4.2
      case "violet": return 3.4
      case "amber": return 0.6
      default: return 2.6  // teal
      }
    }()
    edges = apply("CIHueAdjust", edges, [
      ("inputAngle", NSNumber(value: hueAngle)),
    ]) ?? edges
    let trailParam = clamp01(param("trail", default: 0.6))
    let trailCount = max(1, Int((trailParam * 4).rounded()))
    for k in 1...trailCount {
      let offset = CGFloat(Double(e.width) * 0.023 * trailParam * Double(k) * b)
      let trail = edges.transformed(
        by: CGAffineTransform(translationX: -offset, y: offset * 0.4))
      result = screen(trail.cropped(to: e), over: result, alpha: 0.45 * b / Double(k))
    }
    let glowParam = clamp01(param("glow", default: 0.6))
    let glow = apply("CIGaussianBlur", edges.clampedToExtent(), [
      ("inputRadius", NSNumber(value: 12 * glowParam * b)),
    ])?.cropped(to: e) ?? edges
    result = screen(glow, over: result, alpha: 0.9 * glowParam * b)
    return result
  }

  /// Echo ghost: translucent scaled/offset echoes of both frames
  /// trailing through the dissolve.
  private func echoGhost(_ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect) -> CIImage {
    // Catalog echoes/spacing/mode. Mode 'time' has no temporal
    // taps to read, so it renders as 'drift' (renderNote says so).
    var result = dissolve(out, inc, smooth(p))
    let echoes = Int(max(1, min(6, param("echoes", default: 3))))
    let spacing = clamp01(param("spacing", default: 0.45))
    let driftMode = params["mode"] == "drift" || params["mode"] == "time"
    for k in 1...echoes {
      let kd = Double(k)
      let ghostScale = driftMode ? 1.0 : 1 + 0.11 * spacing * kd
      let ghostOffset = Double(e.width) * 0.04 * spacing * kd
      let outGhost = place(
        out, extent: e, scale: ghostScale,
        dx: CGFloat(-ghostOffset))
      result = faded(outGhost, (1 - p) * 0.34 / kd).composited(over: result)
      let inGhost = place(
        inc, extent: e, scale: ghostScale,
        dx: CGFloat(ghostOffset))
      result = faded(inGhost, p * 0.34 / kd).composited(over: result)
    }
    return result
  }

  /// Tempo ramp (visual only — the song is never retimed): zoom /
  /// blur / flash steps that accelerate toward the boundary and
  /// decelerate out of it, hard switch on the drop.
  private func tempoRamp(_ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect) -> CIImage {
    let b = bell(p)
    // Step phase accelerates then decelerates: derivative of the
    // phase curve peaks at the boundary.
    // Catalog slow (deepest stretch) + snap (flash/return snap).
    let slow = max(0.1, min(1, param("slow", default: 0.35)))
    let snap = clamp01(param("snap", default: 0.7))
    let phase = p + (1 - slow) * 0.54 * sin(Double.pi * p) / Double.pi
    let steps = 10.0
    let frac = (phase * steps).truncatingRemainder(dividingBy: 1)
    let img = p < 0.5 ? out : inc
    var result = place(
      img, extent: e, scale: 1 + 0.25 * (1 - slow) * b * (1 - frac))
    let fp = focalPoint(e)
    result = apply("CIZoomBlur", result.clampedToExtent(), [
      ("inputCenter", CIVector(x: fp.x, y: fp.y)),
      ("inputAmount", NSNumber(value: 40 * (1 - slow) * b * frac)),
    ])?.cropped(to: e) ?? result
    let flash = max(0, 1 - frac * 5) * 0.5 * snap * b
    return screen(solid(CIColor(red: 1, green: 1, blue: 1), e), over: result, alpha: flash)
  }

  /// Shutter: horizontal slats open across the boundary — a
  /// stripes mask whose contrast/brightness ramp widens the
  /// incoming bands until they merge.
  private func shutter(_ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect) -> CIImage {
    let s = smooth(p)
    if s <= 0.001 { return out }
    if s >= 0.999 { return inc }
    let slats = max(1, min(24, param("slats", default: 8)))
    let verticalSlats = params["direction"] == "vertical"
    let slat = max(8, (verticalSlats ? e.width : e.height) / CGFloat(slats))
    var mask = apply("CIStripesGenerator", nil, [
      ("inputCenter", CIVector(x: e.midX, y: e.midY)),
      ("inputColor0", CIColor(red: 1, green: 1, blue: 1)),
      ("inputColor1", CIColor(red: 0, green: 0, blue: 0)),
      ("inputWidth", NSNumber(value: Double(slat))),
      ("inputSharpness", NSNumber(
        value: 1 - clamp01(param("softness", default: 0.06)))),
    ]) ?? solid(CIColor(red: 1, green: 1, blue: 1), e)
    // Stripes vary along x; rotate the mask so slats run
    // horizontally (catalog direction vertical keeps them
    // vertical), then ramp it so white bands widen with s.
    // Catalog stagger offsets the ramp per band via contrast.
    if !verticalSlats {
      let rotate = CGAffineTransform(translationX: -e.midX, y: -e.midY)
        .concatenating(CGAffineTransform(rotationAngle: CGFloat(Double.pi / 2)))
        .concatenating(CGAffineTransform(translationX: e.midX, y: e.midY))
      mask = mask.transformed(by: rotate)
    }
    let stagger = clamp01(param("stagger", default: 0.35))
    mask = colorControls(
      mask, saturation: 0, brightness: s - 0.5,
      contrast: 1.4 + stagger * 2.2)
    mask = mask.cropped(to: e)
    let blended = apply("CIBlendWithMask", inc, [
      ("inputBackgroundImage", out),
      ("inputMaskImage", mask),
    ])
    return blended?.cropped(to: e) ?? dissolve(out, inc, s)
  }

  /// Page curl (approx): incoming page revealed from the right
  /// with a shaded fold band; outgoing shears/dims away under it.
  /// No mesh — fold gradient + shear read as a curl at speed.
  private func pageCurl(_ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect) -> CIImage {
    let s = easeOut(p)
    let b = bell(p)
    // Catalog corner/curl/shadow. Left corners mirror the fold;
    // top corners flip the shear sign.
    let corner = params["corner"] ?? "bottom-right"
    let fromLeft = corner.hasSuffix("left")
    let fromTop = corner.hasPrefix("top")
    let curl = clamp01(param("curl", default: 0.5))
    let shadow = clamp01(param("shadow", default: 0.5))
    let outPlaced = place(
      colorControls(out, brightness: -0.22 * s), extent: e,
      scale: 1 - 0.06 * s,
      shearX: (fromTop ? 0.22 : -0.22) * (0.4 + curl) * b)
    let foldX = fromLeft
      ? e.minX + e.width * CGFloat(s)
      : e.minX + e.width * CGFloat(1 - s)
    let pageRect = fromLeft
      ? CGRect(x: e.minX, y: e.minY, width: foldX - e.minX, height: e.height)
      : CGRect(x: foldX, y: e.minY, width: e.maxX - foldX, height: e.height)
    let page = inc.cropped(to: pageRect)
    var result = page.composited(over: outPlaced)
    // Fold shading: dark crease trailing into a bright page edge.
    let bandWidth = e.width * CGFloat(0.04 + curl * 0.24)
    let shade = linear(
      CGPoint(x: foldX - bandWidth, y: e.midY),
      CGPoint(x: foldX + bandWidth * 0.35, y: e.midY),
      CIColor(red: 0, green: 0, blue: 0, alpha: 0),
      CIColor(red: 0, green: 0, blue: 0, alpha: CGFloat(1.1 * shadow)),
      extent: e)
    result = faded(shade, b).composited(over: result)
    let edge = solid(
      CIColor(red: 1, green: 1, blue: 1),
      CGRect(x: foldX, y: e.minY, width: max(2, e.width * 0.008), height: e.height))
    result = faded(edge, 0.55 * b).composited(over: result)
    return result
  }
}
