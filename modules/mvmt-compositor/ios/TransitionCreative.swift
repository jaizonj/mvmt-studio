import AVFoundation
import CoreGraphics
import CoreImage
import Foundation

// MARK: - Creative transitions (Transition GPU Engineer B)
//
// The 15 catalog transitions (docs/TRANSITION-ENGINE.md §7):
// film-burn, light-leak, morph-warp, kaleidoscope,
// beat-drop-zoom, bass-shake, lyric-swipe, strobe-cut, vinyl-spin,
// tape-rewind, neon-trail, echo-ghost, tempo-ramp, shutter,
// page-curl — plus the 2026-12-26 mask/photo set: outline-flash,
// hearts-burst, freeze-ghost, scribble-wipe, clone-split,
// inset-zoom, silhouette, photo-polaroid, photo-stamp,
// photo-stack, torn-paper, sticker-peel, chalk-sketch,
// ink-splash, halftone-dissolve, neon-trace, mirror-shard,
// film-strip, spray-stencil, echo-step-print. The new set reads
// the staged person masks when the stage produced them
// (Transitions.swift requests both sides for these kinds) and
// degrades to a whole-frame version of the same effect when a
// mask is absent (no person / Vision failure) — never a hole,
// never a crash. GPU Core Image effects, called from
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
  // 2026-12-26 mask/photo set (mask when available, whole-frame
  // fallback otherwise; see the section at the end of the engine).
  case outlineFlash = "outline-flash"
  case heartsBurst = "hearts-burst"
  case freezeGhost = "freeze-ghost"
  case scribbleWipe = "scribble-wipe"
  case cloneSplit = "clone-split"
  case insetZoom = "inset-zoom"
  case silhouette
  case photoPolaroid = "photo-polaroid"
  case photoStamp = "photo-stamp"
  case photoStack = "photo-stack"
  case tornPaper = "torn-paper"
  case stickerPeel = "sticker-peel"
  case chalkSketch = "chalk-sketch"
  case inkSplash = "ink-splash"
  case halftoneDissolve = "halftone-dissolve"
  case neonTrace = "neon-trace"
  case mirrorShard = "mirror-shard"
  case filmStrip = "film-strip"
  case sprayStencil = "spray-stencil"
  case echoStepPrint = "echo-step-print"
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
  /// Staged person masks for the 2026-12-26 set (canvas space,
  /// luminance in R), set at the top of render(). Nil = no usable
  /// matte that side; effects fall back to whole-frame.
  private var outgoingMask: CIImage? = nil
  private var incomingMask: CIImage? = nil
  private var frameIndex: Int = 0
  /// Slot-keyed filters for the new set. A CIFilter's outputImage
  /// is a lazy node reading the filter's CURRENT params, so one
  /// instance may appear at most once per frame graph (the
  /// masking QA P0-4 discipline Transitions.swift documents).
  /// Slot names are a fixed set (loop indices are bounded), so
  /// retention is bounded by construction; past the hard cap a
  /// fresh uncached filter is used instead of growing the cache.
  private var slotFilters: [String: CIFilter] = [:]

  private func param(_ key: String, default fallback: Double) -> Double {
    // Finite-guarded: a hand-built payload sending "nan"/"inf"
    // must not reach an Int() conversion downstream (trap).
    guard let value = params[key].flatMap({ Double($0) }), value.isFinite
    else { return fallback }
    return value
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
    colorHex: String? = nil,
    outgoingMask: CIImage? = nil, incomingMask: CIImage? = nil
  ) -> CIImage {
    self.intensity = clamp01(intensity.isFinite ? intensity : 0.5)
    self.seed = seed
    self.params = params
    self.direction = direction
    self.focal = focal
    self.motionBlur = motionBlur
    self.colorHex = colorHex
    self.frameIndex = frame
    self.outgoingMask = Self.usableMask(outgoingMask, extent: extent)
    self.incomingMask = Self.usableMask(incomingMask, extent: extent)
    let out = outgoing.cropped(to: extent)
    let inc = incoming.cropped(to: extent)
    let progress = clamp01(p.isFinite ? p : 0)
    // Graph construction allocates bounded temporaries per frame
    // (filter params, capped shape-mask bitmaps); drain them here
    // instead of letting them ride the compositor queue's pool.
    // The returned CIImage graph is retained by ARC across the
    // pool boundary — only unretained temporaries drain.
    let result: CIImage = autoreleasepool {
      var result: CIImage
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
      case .outlineFlash:
        result = outlineFlash(out, inc, progress, extent)
      case .heartsBurst:
        result = heartsBurst(out, inc, progress, extent)
      case .freezeGhost:
        result = freezeGhost(out, inc, progress, extent)
      case .scribbleWipe:
        result = scribbleWipe(out, inc, progress, extent)
      case .cloneSplit:
        result = cloneSplit(out, inc, progress, extent)
      case .insetZoom:
        result = insetZoom(out, inc, progress, extent)
      case .silhouette:
        result = silhouette(out, inc, progress, extent)
      case .photoPolaroid:
        result = photoPolaroid(out, inc, progress, extent)
      case .photoStamp:
        result = photoStamp(out, inc, progress, extent)
      case .photoStack:
        result = photoStack(out, inc, progress, extent)
      case .tornPaper:
        result = tornPaper(out, inc, progress, extent)
      case .stickerPeel:
        result = stickerPeel(out, inc, progress, extent)
      case .chalkSketch:
        result = chalkSketch(out, inc, progress, extent)
      case .inkSplash:
        result = inkSplash(out, inc, progress, extent)
      case .halftoneDissolve:
        result = halftoneDissolve(out, inc, progress, extent)
      case .neonTrace:
        result = neonTrace(out, inc, progress, extent)
      case .mirrorShard:
        result = mirrorShard(out, inc, progress, extent)
      case .filmStrip:
        result = filmStrip(out, inc, progress, extent)
      case .sprayStencil:
        result = sprayStencil(out, inc, progress, extent)
      case .echoStepPrint:
        result = echoStepPrint(out, inc, progress, extent)
      }
      return result
    }
    return result.cropped(to: extent)
  }

  /// A staged mask is usable only with a sane extent; anything
  /// else reads as "no mask" and the effect uses its whole-frame
  /// fallback. Cropped to the canvas here so every consumer can
  /// assume registration with the staged frames.
  private static func usableMask(_ mask: CIImage?, extent: CGRect) -> CIImage? {
    guard let mask,
      mask.extent.width.isFinite, mask.extent.height.isFinite,
      mask.extent.width > 0, mask.extent.height > 0,
      mask.extent.width <= 16384, mask.extent.height <= 16384
    else { return nil }
    return mask.cropped(to: extent)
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
      switch self.params["hue"] {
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

  // MARK: 2026-12-26 mask/photo set — shared helpers
  //
  // Every filter below goes through applyS with a per-purpose
  // slot (P0-4: one filter instance per frame graph). Loops are
  // hard-bounded (hearts <= 24, shards <= 8, echoes <= 5, cards
  // <= 3, spray dots <= ~1400 paths in one capped bitmap), shape
  // bitmaps are capped at a 640px long edge, and render() drains
  // construction temporaries in an autoreleasepool. All effects
  // are pure functions of (frames, masks, progress, frameIndex,
  // seed, params) on the one blend() path preview and export
  // share, so parity holds by construction. Envelopes are bell /
  // smoothstep based: window endpoints stay clean frames.

  /// Nil-safe CIFilter step on a slot-keyed instance. Unknown
  /// filter name / no output degrades to the input image.
  private func applyS(
    _ name: String, _ slot: String, _ image: CIImage?,
    _ params: [(String, Any)] = []
  ) -> CIImage? {
    let key = "\(name)|\(slot)"
    let filter: CIFilter?
    if let cached = slotFilters[key] {
      filter = cached
    } else if let created = CIFilter(name: name) {
      if slotFilters.count < 512 { slotFilters[key] = created }
      filter = created
    } else {
      filter = nil
    }
    guard let filter else { return image }
    if let image {
      filter.setValue(image, forKey: kCIInputImageKey)
    }
    for (paramKey, value) in params {
      filter.setValue(value, forKey: paramKey)
    }
    return filter.outputImage ?? image
  }

  private func fadedS(_ image: CIImage, _ alpha: Double, _ slot: String) -> CIImage {
    let a = CGFloat(clamp01(alpha))
    if a >= 0.999 { return image }
    return applyS("CIColorMatrix", slot, image, [
      ("inputRVector", CIVector(x: a, y: 0, z: 0, w: 0)),
      ("inputGVector", CIVector(x: 0, y: a, z: 0, w: 0)),
      ("inputBVector", CIVector(x: 0, y: 0, z: a, w: 0)),
      ("inputAVector", CIVector(x: 0, y: 0, z: 0, w: a)),
    ]) ?? image
  }

  private func dissolveS(
    _ out: CIImage, _ inc: CIImage, _ amount: Double, _ slot: String
  ) -> CIImage {
    let a = clamp01(amount)
    if a <= 0.001 { return out }
    if a >= 0.999 { return inc }
    return applyS("CIDissolveTransition", slot, out, [
      ("inputTargetImage", inc),
      ("inputTime", NSNumber(value: a)),
    ]) ?? fadedS(inc, a, slot + "|fb").composited(over: out)
  }

  private func screenS(
    _ top: CIImage, over base: CIImage, alpha: Double, _ slot: String
  ) -> CIImage {
    if alpha <= 0.001 { return base }
    return applyS("CIScreenBlendMode", slot, fadedS(top, alpha, slot + "|a"), [
      ("inputBackgroundImage", base)
    ]) ?? base
  }

  private func controlsS(
    _ image: CIImage, saturation: Double = 1, brightness: Double = 0,
    contrast: Double = 1, _ slot: String
  ) -> CIImage {
    applyS("CIColorControls", slot, image, [
      ("inputSaturation", NSNumber(value: saturation)),
      ("inputBrightness", NSNumber(value: brightness)),
      ("inputContrast", NSNumber(value: contrast)),
    ]) ?? image
  }

  private func blurS(
    _ image: CIImage, radius: Double, _ slot: String, _ e: CGRect
  ) -> CIImage {
    if radius <= 0.25 { return image.cropped(to: e) }
    return applyS("CIGaussianBlur", slot, image.clampedToExtent(), [
      ("inputRadius", NSNumber(value: min(120, radius)))
    ])?.cropped(to: e) ?? image.cropped(to: e)
  }

  /// CIBlendWithMask on a slot; filter failure degrades to a
  /// half dissolve rather than a hole.
  private func blendMaskS(
    _ inc: CIImage, over out: CIImage, mask: CIImage, _ slot: String,
    _ e: CGRect
  ) -> CIImage {
    applyS("CIBlendWithMask", slot, inc, [
      ("inputBackgroundImage", out),
      ("inputMaskImage", mask.cropped(to: e)),
    ])?.cropped(to: e) ?? dissolveS(out, inc, 0.5, slot + "|fb")
  }

  /// Matte luminance (R) moved into alpha for
  /// CIBlendWithAlphaMask, which reads the mask's alpha channel
  /// (same conversion as Transitions.swift's split foreground).
  private func alphaMatte(_ mask: CIImage, _ slot: String, _ e: CGRect) -> CIImage {
    applyS("CIColorMatrix", slot, mask.cropped(to: e), [
      ("inputRVector", CIVector(x: 0, y: 0, z: 0, w: 0)),
      ("inputGVector", CIVector(x: 0, y: 0, z: 0, w: 0)),
      ("inputBVector", CIVector(x: 0, y: 0, z: 0, w: 0)),
      ("inputAVector", CIVector(x: 1, y: 0, z: 0, w: 0)),
    ])?.cropped(to: e) ?? mask.cropped(to: e)
  }

  /// Frame cut by the person mask over transparency. Filter
  /// failure returns the whole frame (fallback, never a hole).
  private func subject(
    _ frame: CIImage, mask: CIImage, _ slot: String, _ e: CGRect
  ) -> CIImage {
    applyS("CIBlendWithAlphaMask", slot, frame.cropped(to: e), [
      ("inputBackgroundImage", solid(CIColor(red: 0, green: 0, blue: 0, alpha: 0), e)),
      ("inputMaskImage", alphaMatte(mask, slot + "|m", e)),
    ])?.cropped(to: e) ?? frame.cropped(to: e)
  }

  private func silhouetteFill(
    _ color: CIColor, mask: CIImage, _ slot: String, _ e: CGRect
  ) -> CIImage {
    subject(solid(color, e), mask: mask, slot, e)
  }

  /// Dilated matte (morphology maximum); blur fallback.
  private func dilated(
    _ mask: CIImage, radius: Double, _ slot: String, _ e: CGRect
  ) -> CIImage {
    let r = max(0.5, min(64, radius))
    return applyS("CIMorphologyMaximum", slot, mask.clampedToExtent(), [
      ("inputRadius", NSNumber(value: r))
    ])?.cropped(to: e) ?? blurS(mask, radius: r, slot + "|fb", e)
  }

  /// Coloured outline ring: |dilated - mask| as the ring matte,
  /// filled with `color`. The difference blend is exact here
  /// because dilation >= mask everywhere.
  private func outlineRing(
    _ mask: CIImage, radius: Double, color: CIColor, _ slot: String,
    _ e: CGRect
  ) -> CIImage {
    let grown = dilated(mask, radius: radius, slot + "|d", e)
    let ring = applyS("CIDifferenceBlendMode", slot + "|diff", grown, [
      ("inputBackgroundImage", mask.cropped(to: e))
    ])?.cropped(to: e) ?? grown
    return silhouetteFill(color, mask: ring, slot + "|fill", e)
  }

  /// Edge-detected frame (whole-frame outline fallback).
  private func edgesS(
    _ frame: CIImage, intensity: Double, _ slot: String, _ e: CGRect
  ) -> CIImage {
    applyS("CIEdges", slot, frame.clampedToExtent(), [
      ("inputIntensity", NSNumber(value: max(0.1, min(8, intensity))))
    ])?.cropped(to: e) ?? frame.cropped(to: e)
  }

  private func accent() -> CIColor {
    hexColor() ?? CIColor(red: 0.05, green: 0.78, blue: 0.85)
  }

  /// Catalog hue/colour enum params (transitions.ts contract);
  /// colorHex wins when the descriptor carries one.
  private func namedColor(_ key: String = "hue", default fallback: CIColor) -> CIColor {
    if let hex = hexColor() { return hex }
    switch params[key] {
    case "teal": return CIColor(red: 0.05, green: 0.78, blue: 0.85)
    case "magenta": return CIColor(red: 1, green: 0.18, blue: 0.62)
    case "amber": return CIColor(red: 1, green: 0.62, blue: 0.15)
    case "white": return CIColor(red: 1, green: 1, blue: 1)
    case "black": return CIColor(red: 0.04, green: 0.04, blue: 0.08)
    case "pink": return CIColor(red: 1, green: 0.35, blue: 0.55)
    case "red": return CIColor(red: 0.95, green: 0.16, blue: 0.22)
    case "violet": return CIColor(red: 0.58, green: 0.32, blue: 1)
    default: return fallback
    }
  }

  /// The mask an effect should feature at progress p: outgoing
  /// before the boundary, incoming after, whichever exists.
  private func featuredMask(_ p: Double) -> CIImage? {
    p < 0.5 ? (outgoingMask ?? incomingMask) : (incomingMask ?? outgoingMask)
  }

  /// Drawn shape/mask bitmap in extent coordinates (CI y-up),
  /// capped at a 640px long edge so per-frame allocation is
  /// bounded (~1 MB worst case, drained by render's pool; the
  /// CGImage itself is retained by the returned graph node).
  /// Nil on any allocation failure — callers fall back.
  private func shapeImage(
    _ e: CGRect, draw: (CGContext) -> Void
  ) -> CIImage? {
    guard e.width > 1, e.height > 1 else { return nil }
    let scale = min(1, 640 / max(e.width, e.height))
    let w = max(2, Int((e.width * scale).rounded()))
    let h = max(2, Int((e.height * scale).rounded()))
    guard let context = CGContext(
      data: nil, width: w, height: h, bitsPerComponent: 8,
      bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { return nil }
    let sx = CGFloat(w) / e.width
    let sy = CGFloat(h) / e.height
    context.concatenate(CGAffineTransform(
      a: sx, b: 0, c: 0, d: sy, tx: -e.minX * sx, ty: -e.minY * sy))
    draw(context)
    guard let cgImage = context.makeImage() else { return nil }
    return CIImage(cgImage: cgImage)
      .transformed(by: CGAffineTransform(
        a: e.width / CGFloat(w), b: 0, c: 0, d: e.height / CGFloat(h),
        tx: e.minX, ty: e.minY))
      .cropped(to: e)
  }

  /// Parametric heart path centred at `c`, `size` tall (y-up:
  /// lobes at top, tip at bottom). 28 bounded segments.
  private func heartPath(centre c: CGPoint, size: CGFloat) -> CGPath {
    let path = CGMutablePath()
    let unit = size / 34
    for i in 0...28 {
      let t = Double(i) / 28 * 2 * Double.pi
      let x = 16 * pow(sin(t), 3)
      let y = 13 * cos(t) - 5 * cos(2 * t) - 2 * cos(3 * t) - cos(4 * t)
      let point = CGPoint(
        x: c.x + CGFloat(x) * unit, y: c.y + CGFloat(y + 2) * unit)
      if i == 0 { path.move(to: point) } else { path.addLine(to: point) }
    }
    path.closeSubpath()
    return path
  }

  /// Raise a reveal mask's floor so coverage completes by the
  /// window end even where the drawn shapes never reach.
  private func maskWithFloor(
    _ mask: CIImage, floor: Double, _ slot: String, _ e: CGRect
  ) -> CIImage {
    if floor <= 0.001 { return mask }
    return fadedS(solid(CIColor(red: 1, green: 1, blue: 1), e), floor, slot)
      .composited(over: mask).cropped(to: e)
  }

  private func smoothstep(_ edge0: Double, _ edge1: Double, _ x: Double) -> Double {
    smooth((x - edge0) / max(0.0001, edge1 - edge0))
  }

  /// Map the whole canvas into `rect` (extent -> rect affine).
  private func mapped(_ image: CIImage, into rect: CGRect, _ e: CGRect) -> CIImage {
    let a = rect.width / e.width
    let d = rect.height / e.height
    return image.transformed(by: CGAffineTransform(
      a: a, b: 0, c: 0, d: d,
      tx: rect.minX - e.minX * a, ty: rect.minY - e.minY * d))
      .cropped(to: rect)
  }

  private func rotated(
    _ image: CIImage, about centre: CGPoint, angle: Double, _ e: CGRect
  ) -> CIImage {
    if abs(angle) < 0.0005 { return image.cropped(to: e) }
    let t = CGAffineTransform(translationX: -centre.x, y: -centre.y)
      .concatenating(CGAffineTransform(rotationAngle: CGFloat(angle)))
      .concatenating(CGAffineTransform(translationX: centre.x, y: centre.y))
    return image.transformed(by: t).cropped(to: e)
  }

  /// Photo card: white border (thick bottom for polaroid,
  /// perforated for stamp), backdrop, and the snapshot — the
  /// masked subject over the backdrop when a mask exists, the
  /// whole frame otherwise — plus a soft offset shadow. Built
  /// over transparency so it composites over the revealing
  /// incoming frame. Inner rect keeps the canvas aspect, so the
  /// snapshot is never squashed.
  private func photoCard(
    frame: CIImage, mask: CIImage?, centre: CGPoint, scale: Double,
    rotation: Double, bottomExtra: Double, perforated: Bool,
    backdrop: CIColor, slot: String, shadowAlpha: Double = 0.38,
    perforationScale: Double = 1, _ e: CGRect
  ) -> CIImage {
    let unit = min(e.width, e.height)
    let s = CGFloat(max(0.05, min(1.6, scale)))
    let inner = CGRect(
      x: centre.x - e.width * 0.34 * s, y: centre.y - e.height * 0.34 * s,
      width: e.width * 0.68 * s, height: e.height * 0.68 * s)
    let border = unit * 0.038 * s
    let extra = unit * CGFloat(max(0, min(0.3, bottomExtra))) * s
    let card = CGRect(
      x: inner.minX - border, y: inner.minY - border - extra,
      width: inner.width + border * 2,
      height: inner.height + border * 2 + extra)
    let shadow = fadedS(
      solid(CIColor(red: 0, green: 0, blue: 0),
        card.offsetBy(dx: unit * 0.014, dy: -unit * 0.02)),
      clamp01(shadowAlpha), slot + "|shadow")
    var result = shadow
    if perforated,
      let stamp = shapeImage(e, draw: { context in
        context.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
        context.fill(card)
        // Perforation holes punched along the card edge.
        context.setBlendMode(.clear)
        let hole = max(2, border * 0.52 * CGFloat(max(0.1, min(2, perforationScale))))
        let step = hole * 2.6
        var x = card.minX + step * 0.5
        while x < card.maxX {
          context.fillEllipse(in: CGRect(
            x: x - hole / 2, y: card.minY - hole / 2,
            width: hole, height: hole))
          context.fillEllipse(in: CGRect(
            x: x - hole / 2, y: card.maxY - hole / 2,
            width: hole, height: hole))
          x += step
        }
        var y = card.minY + step * 0.5
        while y < card.maxY {
          context.fillEllipse(in: CGRect(
            x: card.minX - hole / 2, y: y - hole / 2,
            width: hole, height: hole))
          context.fillEllipse(in: CGRect(
            x: card.maxX - hole / 2, y: y - hole / 2,
            width: hole, height: hole))
          y += step
        }
      }) {
      result = stamp.composited(over: result)
    } else {
      result = solid(CIColor(red: 1, green: 1, blue: 1), card)
        .composited(over: result)
    }
    let snapshot: CIImage
    if let mask {
      let cut = subject(frame, mask: mask, slot + "|subj", e)
      snapshot = mapped(cut, into: inner, e)
        .composited(over: solid(backdrop, inner))
    } else {
      snapshot = mapped(frame.cropped(to: e), into: inner, e)
    }
    result = snapshot.composited(over: result)
    return rotated(result, about: centre, angle: rotation, e)
  }

  // MARK: The 20 effects (2026-12-26)

  /// Outline flash: the subject's outline ignites at the
  /// boundary over the dissolve, with a silhouette fill flash
  /// under it. No mask: edge-detected frame glow instead.
  private func outlineFlash(
    _ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect
  ) -> CIImage {
    let base = dissolveS(out, inc, smooth(p), "of|mix")
    // Catalog flashes: strobe the outline N times across the
    // window, strongest at the boundary (bell envelope).
    let flashes = max(1, min(6, param("flashes", default: 2)))
    let strobe = 0.45 + 0.55 * abs(sin(p * Double.pi * flashes))
    let flash = pow(bell(p), 1.5) * strobe
    if flash <= 0.002 { return base }
    let glowParam = clamp01(param("glow", default: 0.8))
    let outlineColor = namedColor(default: accent())
    let width = Double(min(e.width, e.height)) * 0.006
      * (0.5 + glowParam)
    var result = base
    if let mask = featuredMask(p) {
      let fill = silhouetteFill(outlineColor, mask: mask, "of|fill", e)
      result = screenS(fill, over: result, alpha: 0.35 * flash, "of|fillScr")
      let ring = outlineRing(
        mask, radius: max(2, width * (1 + flash)), color: outlineColor,
        "of|ring", e)
      let glow = blurS(ring, radius: width * 2.2, "of|glow", e)
      result = screenS(glow, over: result, alpha: (0.2 + 0.8 * glowParam) * flash, "of|glowScr")
      result = fadedS(ring, flash, "of|ringA").composited(over: result)
    } else {
      let frame = p < 0.5 ? out : inc
      var edge = edgesS(frame, intensity: 2.4, "of|edges", e)
      edge = controlsS(edge, saturation: 2.2, contrast: 1.2, "of|edgeCtl")
      result = screenS(edge, over: result, alpha: 0.9 * flash, "of|edgeScr")
    }
    return result.cropped(to: e)
  }

  /// Hearts burst: hearts pop out of the focal point (the
  /// subject when masked — the outline rings faintly under
  /// them) over the dissolve. Deterministic hashed placement.
  private func heartsBurst(
    _ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect
  ) -> CIImage {
    var result = dissolveS(out, inc, smooth(p), "hb|mix")
    let b = bell(p)
    if b <= 0.002 { return result }
    if let mask = featuredMask(p) {
      let ring = outlineRing(
        mask, radius: Double(min(e.width, e.height)) * 0.008,
        color: CIColor(red: 1, green: 0.35, blue: 0.55), "hb|ring", e)
      result = screenS(ring, over: result, alpha: 0.45 * b, "hb|ringScr")
    }
    let count = Int(max(4, min(48, param("count", default: 18))))
    let sizeParam = 0.5 + clamp01(param("size", default: 0.5))
    let spread = 0.35 + clamp01(param("spread", default: 0.65))
    let centre = focalPoint(e)
    let unit = min(e.width, e.height)
    let burst = easeOut(min(1, p * 1.6))
    let palette: [(CGFloat, CGFloat, CGFloat)] = {
      switch self.params["hue"] {
      case "red": return [(0.95, 0.16, 0.22), (1, 0.3, 0.3), (0.85, 0.1, 0.2)]
      case "violet": return [(0.58, 0.32, 1), (0.75, 0.5, 1), (0.45, 0.25, 0.9)]
      case "white": return [(1, 1, 1), (0.95, 0.95, 1), (1, 0.9, 0.95)]
      default: return [(1, 0.25, 0.45), (1, 0.45, 0.65), (0.95, 0.2, 0.35), (1, 0.6, 0.75)]
      }
    }()
    let hearts = shapeImage(e) { context in
      for i in 0..<count {
        let angle = hash01(i, 401) * 2 * Double.pi
        let dist = (0.12 + 0.5 * hash01(i, 409)) * burst * spread
        let cx = centre.x + CGFloat(cos(angle) * dist) * e.width * 0.72
        let cy = centre.y + CGFloat(sin(angle) * dist) * e.height * 0.72
          + CGFloat(burst) * unit * 0.05
        let pop = sin(Double.pi * min(1, burst * (0.7 + 0.6 * hash01(i, 419))))
        let size = unit * CGFloat(0.05 + 0.09 * hash01(i, 421))
          * CGFloat(sizeParam) * CGFloat(max(0.05, pop))
        let color = palette[i % palette.count]
        context.setFillColor(
          red: color.0, green: color.1, blue: color.2,
          alpha: CGFloat(0.9 * b))
        context.addPath(heartPath(centre: CGPoint(x: cx, y: cy), size: size))
        context.fillPath()
      }
    }
    if let hearts {
      result = hearts.composited(over: result)
    }
    return result.cropped(to: e)
  }

  /// Freeze ghost: frozen echoes of the outgoing subject (or
  /// frame) hang stepped behind the incoming shot, cooling and
  /// fading out. Same-frame copies — no history buffer, so a
  /// scrubbed preview frame matches export exactly.
  private func freezeGhost(
    _ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect
  ) -> CIImage {
    var result = dissolveS(out, inc, smoothstep(0.15, 0.9, p), "fg|mix")
    let echoes = Int(max(1, min(6, param("echoes", default: 3))))
    let spacing = 0.3 + clamp01(param("spacing", default: 0.5))
    let ghostSource: CIImage
    if let mask = outgoingMask {
      ghostSource = subject(out, mask: mask, "fg|subj", e)
    } else {
      ghostSource = out.cropped(to: e)
    }
    let cooled = controlsS(
      ghostSource, saturation: 0.25, brightness: 0.06, contrast: 1.05,
      "fg|cool")
    for k in 1...echoes {
      let kd = Double(k)
      let alpha = smoothstep(0, 0.22, p) * (1 - p) * (0.15 + 0.6 * clamp01(param("opacity", default: 0.55))) / kd
      if alpha <= 0.003 { continue }
      let ghost = place(
        cooled, extent: e, scale: 1 + 0.03 * spacing * kd,
        dx: CGFloat(-Double(e.width) * 0.035 * spacing * kd * p),
        dy: CGFloat(Double(e.height) * 0.012 * kd * p))
      result = fadedS(ghost, alpha, "fg|ghost\(k)").composited(over: result)
    }
    return result.cropped(to: e)
  }

  /// Scribble wipe: hand-drawn strokes scribble the incoming
  /// shot in along the travel direction; the frontier strokes
  /// stay visible in the accent colour. Stroke coverage is a
  /// hashed threshold on progress, floored to full by p = 1.
  private func scribbleWipe(
    _ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect
  ) -> CIImage {
    let vertical = direction == "up" || direction == "down"
    let reverse = direction == "right" || direction == "down"
    // Catalog strokes 3...24 marker passes; each pass is 3 lanes.
    let strokes = Int(max(3, min(24, param("strokes", default: 10)))) * 3
    let roughness = 0.3 + clamp01(param("roughness", default: 0.6))
    let unit = min(e.width, e.height)
    func scribbleMask(upTo limit: Double, widthScale: CGFloat) -> CIImage? {
      shapeImage(e) { context in
        context.setStrokeColor(red: 1, green: 1, blue: 1, alpha: 1)
        context.setLineCap(.round)
        context.setLineJoin(.round)
        for i in 0..<strokes {
          let lane = (Double(i) + 0.5) / Double(strokes)
          let reach = hash01(i, 503)
          // A stroke is drawn once progress passes its hashed
          // start; its length then grows across the frame.
          let start = reach * 0.55
          let grown = clamp01((limit - start) / 0.45)
          if grown <= 0.001 { continue }
          context.setLineWidth(
            unit * widthScale * CGFloat(0.9 + 0.5 * hash01(i, 509)))
          let path = CGMutablePath()
          let segments = 14
          for j in 0...segments {
            let t = Double(j) / Double(segments) * grown
            let along = reverse ? 1 - t : t
            let wobble = (hash01(i * 31 + j, 521) - 0.5) * 0.05 * roughness
            let across = lane + wobble + sin(t * 9 + Double(i)) * 0.012
            let point = vertical
              ? CGPoint(
                x: e.minX + CGFloat(across) * e.width,
                y: e.minY + CGFloat(along) * e.height)
              : CGPoint(
                x: e.minX + CGFloat(along) * e.width,
                y: e.minY + CGFloat(across) * e.height)
            if j == 0 { path.move(to: point) } else { path.addLine(to: point) }
          }
          context.addPath(path)
          context.strokePath()
        }
      }
    }
    guard var mask = scribbleMask(upTo: p, widthScale: 0.055) else {
      return dissolveS(out, inc, smooth(p), "sw|fb")
    }
    mask = maskWithFloor(mask, floor: smoothstep(0.82, 1, p), "sw|floor", e)
    var result = blendMaskS(inc, over: out, mask: mask, "sw|blend", e)
    // Accent ink on the newest strokes (drawn at a slightly
    // earlier progress, differenced by alpha overlay).
    let b = bell(p)
    if b > 0.01, let ink = scribbleMask(upTo: p, widthScale: 0.016) {
      let tinted = subject(solid(accent(), e), mask: ink, "sw|ink", e)
      result = fadedS(tinted, 0.55 * b, "sw|inkA").composited(over: result)
    }
    return result.cropped(to: e)
  }

  /// Clone split: the outgoing subject clones apart left/right
  /// (tinted) while the incoming subject lands centre. No mask:
  /// the frame itself splits into halves that slide apart.
  private func cloneSplit(
    _ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect
  ) -> CIImage {
    let s = smooth(p)
    let spread = sin(Double.pi * clamp01(p))
    var result = dissolveS(
      controlsS(out, brightness: -0.18 * s, "cs|dim"), inc, s, "cs|mix")
    if let outMask = outgoingMask {
      let clone = subject(out, mask: outMask, "cs|subj", e)
      let tinted = controlsS(clone, saturation: 1.5, contrast: 1.08, "cs|tint")
      // Catalog clones 2...4 / spread / axis.
      let clones = Int(max(2, min(4, param("clones", default: 3))))
      let spreadParam = 0.4 + clamp01(param("spread", default: 0.5))
      let verticalAxis = params["axis"] == "vertical"
      for index in 0..<clones {
        // Offsets fan symmetrically: -1...+1 across the clones.
        let lane = clones == 1 ? 0
          : (Double(index) / Double(clones - 1)) * 2 - 1
        if abs(lane) < 0.01 { continue }  // centre is the landing shot
        let placed = place(
          tinted, extent: e, scale: 1 - 0.08 * spread,
          dx: verticalAxis ? 0
            : CGFloat(lane * Double(e.width) * 0.30 * spreadParam * spread),
          dy: verticalAxis
            ? CGFloat(lane * Double(e.height) * 0.22 * spreadParam * spread)
            : CGFloat(Double(e.height) * 0.02 * spread))
        result = fadedS(placed, 0.85 * spread, "cs|clone\(index)")
          .composited(over: result)
      }
      if let inMask = incomingMask {
        let landing = subject(inc, mask: inMask, "cs|land", e)
        let placed = place(landing, extent: e, scale: 0.92 + 0.08 * s)
        result = fadedS(placed, s, "cs|landA").composited(over: result)
      }
    } else {
      let half = e.width / 2
      let shift = CGFloat(spread) * half * 0.92
      let left = out.cropped(to: CGRect(
        x: e.minX, y: e.minY, width: half, height: e.height))
        .transformed(by: CGAffineTransform(translationX: -shift, y: 0))
      let right = out.cropped(to: CGRect(
        x: e.minX + half, y: e.minY, width: half, height: e.height))
        .transformed(by: CGAffineTransform(translationX: shift, y: 0))
      result = fadedS(left, 1 - s * 0.6, "cs|leftA").composited(over: result)
      result = fadedS(right, 1 - s * 0.6, "cs|rightA").composited(over: result)
    }
    return result.cropped(to: e)
  }

  /// Inset zoom: the incoming shot lands as a bordered inset
  /// card over the dimming outgoing frame and grows to fill
  /// the canvas. Masked: the subject rides the card with its
  /// outline lit.
  private func insetZoom(
    _ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect
  ) -> CIImage {
    let s = easeOut(p)
    let zoomParam = max(1.2, min(3, param("zoom", default: 1.8)))
    let cardScale = (1 / zoomParam) + (1 - 1 / zoomParam) * s
    var result = place(
      controlsS(
        out,
        brightness: (-0.22 * (1 - s) - 0.05) * smoothstep(0, 0.3, p),
        "iz|dim"),
      extent: e, scale: 1 + 0.06 * s)
    result = blurS(result, radius: 14 * bell(p) * (1 - s), "iz|blur", e)
    // Catalog origin: inset grows from a corner or centre.
    let originCentre: CGPoint = {
      switch self.params["origin"] {
      case "bottom-right": return CGPoint(x: e.maxX - e.width * 0.22, y: e.minY + e.height * 0.22)
      case "bottom-left": return CGPoint(x: e.minX + e.width * 0.22, y: e.minY + e.height * 0.22)
      case "top-right": return CGPoint(x: e.maxX - e.width * 0.22, y: e.maxY - e.height * 0.22)
      case "top-left": return CGPoint(x: e.minX + e.width * 0.22, y: e.maxY - e.height * 0.22)
      default: return self.focalPoint(e)
      }
    }()
    let focal = focalPoint(e)
    let centre = CGPoint(
      x: originCentre.x + (focal.x - originCentre.x) * CGFloat(s),
      y: originCentre.y + (focal.y - originCentre.y) * CGFloat(s))
    let inner = CGRect(
      x: centre.x - e.width * CGFloat(cardScale) / 2,
      y: centre.y - e.height * CGFloat(cardScale) / 2,
      width: e.width * CGFloat(cardScale),
      height: e.height * CGFloat(cardScale))
    let border = min(e.width, e.height) * CGFloat(max(0, min(0.12, param("borderWidth", default: 0.035)))) * CGFloat(1 - s * 0.7)
    let shadow = fadedS(
      solid(CIColor(red: 0, green: 0, blue: 0),
        inner.insetBy(dx: -border, dy: -border)
          .offsetBy(dx: 0, dy: -min(e.width, e.height) * 0.016)),
      0.45 * (1 - s), "iz|shadow")
    result = shadow.composited(over: result)
    result = solid(accent(), inner.insetBy(dx: -border, dy: -border))
      .composited(over: result)
    result = mapped(inc.cropped(to: e), into: inner, e)
      .composited(over: result)
    if let mask = incomingMask, s < 0.98 {
      let ring = outlineRing(
        mask, radius: Double(min(e.width, e.height)) * 0.007,
        color: accent(), "iz|ring", e)
      result = fadedS(mapped(ring, into: inner, e), bell(p), "iz|ringA")
        .composited(over: result)
    }
    return result.cropped(to: e)
  }

  /// Silhouette: the outgoing subject flattens to a solid
  /// silhouette over the incoming shot, swelling and dissolving
  /// away; the incoming silhouette flashes through at the peak.
  /// No mask: the whole frame crushes to a two-tone silhouette.
  private func silhouette(
    _ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect
  ) -> CIImage {
    let s = smooth(p)
    let hold = max(0, min(0.6, param("hold", default: 0.25)))
    var result = dissolveS(
      out, inc, smoothstep(0.1 + hold * 0.5, 0.85, p), "sil|mix")
    let dark = namedColor(
      "color", default: CIColor(red: 0.04, green: 0.04, blue: 0.08))
    let feather = clamp01(param("feather", default: 0.2))
    if let outMask = outgoingMask {
      var flat = silhouetteFill(dark, mask: outMask, "sil|out", e)
      if feather > 0.01 {
        flat = blurS(flat, radius: Double(min(e.width, e.height)) * 0.012 * feather, "sil|feather", e)
      }
      let swollen = place(flat, extent: e, scale: 1 + 0.10 * s)
      result = fadedS(swollen, smoothstep(0, 0.18, p) * (1 - s), "sil|outA").composited(over: result)
      if let inMask = incomingMask {
        let flash = silhouetteFill(accent(), mask: inMask, "sil|in", e)
        result = screenS(flash, over: result, alpha: 0.5 * bell(p), "sil|inScr")
      }
    } else {
      let crushed = controlsS(
        out, saturation: 0, brightness: -0.32, contrast: 2.4, "sil|crush")
      result = fadedS(crushed, smoothstep(0, 0.18, p) * (1 - s) * 0.9, "sil|crushA")
        .composited(over: result)
    }
    return result.cropped(to: e)
  }

  /// Photo polaroid: camera flash, the masked outgoing subject
  /// snaps into a polaroid over the revealing incoming shot,
  /// holds, then drifts off as the next shot takes the frame.
  /// No mask: the whole outgoing frame is the snapshot.
  private func photoPolaroid(
    _ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect
  ) -> CIImage {
    // Incoming reveals underneath from just after the flash.
    var result = dissolveS(
      out, place(inc, extent: e, scale: 1.06 - 0.06 * smooth(p)),
      smoothstep(0.18, 0.75, p), "pp|mix")
    let centre = focalPoint(e)
    let pop = easeOut(smoothstep(0.08, 0.34, p))
    let leave = smoothstep(0.68, 1, p)
    if pop > 0.001, leave < 0.999 {
      let cardCentre = CGPoint(
        x: centre.x + CGFloat(leave) * e.width * 0.18,
        y: centre.y + CGFloat(leave) * e.height * 0.30
          - CGFloat(1 - pop) * e.height * 0.04)
      let card = photoCard(
        frame: out, mask: outgoingMask, centre: cardCentre,
        scale: (0.82 + 0.18 * pop) * (1 - 0.12 * leave),
        rotation: max(-12, min(12, param("tilt", default: -4))) * Double.pi / 180 + 0.16 * leave, bottomExtra: 0.13,
        perforated: false,
        backdrop: CIColor(red: 0.10, green: 0.12, blue: 0.18),
        slot: "pp|card",
        shadowAlpha: 0.75 * clamp01(param("shadow", default: 0.5)), e)
      result = fadedS(card, pop * (1 - leave), "pp|cardA")
        .composited(over: result)
    }
    // The flash itself: sharp peak early, gone by mid-window.
    let flash = paramBool("flash", default: true)
      ? max(0, 1 - abs(p - 0.10) * 7) * (0.45 + 0.55 * clamp01(intensity)) : 0
    result = screenS(
      solid(CIColor(red: 1, green: 1, blue: 1), e), over: result,
      alpha: flash, "pp|flash")
    return result.cropped(to: e)
  }

  /// Photo stamp: the snapshot stamps down as a perforated
  /// postage stamp (flash + settle bounce), holds, then peels
  /// away rotating as the incoming shot reveals.
  private func photoStamp(
    _ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect
  ) -> CIImage {
    var result = dissolveS(
      out, inc, smoothstep(0.22, 0.8, p), "ps|mix")
    let centre = focalPoint(e)
    let stampIn = smoothstep(0.06, 0.30, p)
    let leave = smoothstep(0.70, 1, p)
    if stampIn > 0.001, leave < 0.999 {
      // Overshoot settle: lands big, stamps to rest.
      let stamps = max(1, min(6, param("stamps", default: 3)))
      let settle = 1.28 - 0.28 * easeOut(stampIn)
        + 0.03 * sin(stampIn * Double.pi * 2 * stamps) * (1 - stampIn)
      let cardCentre = CGPoint(
        x: centre.x - CGFloat(leave) * e.width * 0.22,
        y: centre.y + CGFloat(leave) * e.height * 0.26)
      let card = photoCard(
        frame: out, mask: outgoingMask, centre: cardCentre,
        scale: 0.86 * settle * (1 - 0.1 * leave),
        rotation: max(-15, min(15, param("tilt", default: 6))) * Double.pi / 180 - 0.20 * leave, bottomExtra: 0,
        perforated: true,
        backdrop: CIColor(red: 0.92, green: 0.88, blue: 0.78),
        slot: "ps|card",
        perforationScale: 0.4 + clamp01(param("perforation", default: 0.6)), e)
      result = fadedS(card, stampIn * (1 - leave), "ps|cardA")
        .composited(over: result)
    }
    let flash = max(0, 1 - abs(p - 0.26) * 9) * (0.4 + 0.6 * clamp01(intensity))
    result = screenS(
      solid(CIColor(red: 1, green: 1, blue: 1), e), over: result,
      alpha: flash, "ps|flash")
    return result.cropped(to: e)
  }

  /// Photo stack: three polaroids — outgoing on top, incoming
  /// beneath, a tinted spare at the back. The top card slides
  /// off, the incoming card settles to centre and grows into
  /// the full frame. Masked snapshots when masks exist.
  private func photoStack(
    _ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect
  ) -> CIImage {
    let s = smooth(p)
    var result = dissolveS(
      controlsS(out, brightness: -0.25 * smoothstep(0, 0.3, p), "pk|dim"),
      place(inc, extent: e, scale: 1.05 - 0.05 * s),
      smoothstep(0.35, 0.95, p), "pk|mix")
    let centre = focalPoint(e)
    let flash = max(0, 1 - abs(p - 0.08) * 8) * 0.7
    // Back spare (tinted incoming) and incoming card settle in;
    // outgoing card leaves across the second half.
    let settle = easeOut(smoothstep(0.05, 0.5, p))
    let spare = photoCard(
      frame: controlsS(inc, saturation: 0.4, brightness: 0.08, "pk|spareCtl"),
      mask: incomingMask,
      centre: CGPoint(
        x: centre.x - e.width * 0.05, y: centre.y - e.height * 0.03),
      scale: 0.9, rotation: 0.10 - 0.04 * s, bottomExtra: 0.13,
      perforated: false,
      backdrop: CIColor(red: 0.16, green: 0.14, blue: 0.20),
      slot: "pk|spare", e)
    result = fadedS(spare, settle * (1 - smoothstep(0.6, 1, p)), "pk|spareA")
      .composited(over: result)
    // Catalog cards 2...6 / fan: extra prints fan behind.
    let cards = Int(max(2, min(6, param("cards", default: 4))))
    let fan = clamp01(param("fan", default: 0.5))
    let fanSign: CGFloat = direction == "left" ? -1 : 1
    if cards > 3 {
      for index in 0..<(cards - 3) {
        let kd = CGFloat(index + 1)
        let extra = photoCard(
          frame: controlsS(out, saturation: 0.5, brightness: 0.05, "pk|extraCtl\(index)"),
          mask: outgoingMask,
          centre: CGPoint(
            x: centre.x + fanSign * kd * e.width * 0.045 * CGFloat(fan),
            y: centre.y - kd * e.height * 0.02 * CGFloat(fan)),
          scale: 0.88, rotation: Double(fanSign) * (0.14 + 0.07 * Double(index)) * (0.4 + fan),
          bottomExtra: 0.13, perforated: false,
          backdrop: CIColor(red: 0.14, green: 0.12, blue: 0.18),
          slot: "pk|extra\(index)", e)
        result = fadedS(
          extra, settle * (1 - smoothstep(0.55, 0.95, p)), "pk|extraA\(index)")
          .composited(over: result)
      }
    }
    let incomingCard = photoCard(
      frame: inc, mask: incomingMask,
      centre: CGPoint(
        x: centre.x + CGFloat(1 - settle) * e.width * 0.06,
        y: centre.y - CGFloat(1 - settle) * e.height * 0.02),
      scale: 0.94 + 0.5 * smoothstep(0.62, 1, p),
      rotation: -0.045 * (1 - s), bottomExtra: 0.13,
      perforated: false,
      backdrop: CIColor(red: 0.10, green: 0.12, blue: 0.18),
      slot: "pk|in", e)
    result = fadedS(
      incomingCard, settle * (1 - smoothstep(0.88, 1, p)), "pk|inA")
      .composited(over: result)
    let leave = smoothstep(0.38, 0.82, p)
    if leave < 0.999 {
      let outgoingCard = photoCard(
        frame: out, mask: outgoingMask,
        centre: CGPoint(
          x: centre.x + CGFloat(leave) * e.width * 0.55,
          y: centre.y + CGFloat(leave) * e.height * 0.18),
        scale: 0.98, rotation: 0.06 + 0.22 * leave, bottomExtra: 0.13,
        perforated: false,
        backdrop: CIColor(red: 0.12, green: 0.10, blue: 0.16),
        slot: "pk|out", e)
      result = fadedS(outgoingCard, 1 - leave, "pk|outA")
        .composited(over: result)
    }
    result = screenS(
      solid(CIColor(red: 1, green: 1, blue: 1), e), over: result,
      alpha: flash, "pk|flash")
    return result.cropped(to: e)
  }

  /// Torn paper: the incoming shot tears in behind a jagged
  /// paper edge with a white fibrous fringe; the outgoing
  /// frame dims and twists slightly under the tear.
  private func tornPaper(
    _ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect
  ) -> CIImage {
    let s = smooth(p)
    let vertical = direction == "up" || direction == "down"
    let reverse = direction == "right" || direction == "down"
    let teeth = 26
    let unit = min(e.width, e.height)
    // Jagged edge positions along the tear, hashed once per
    // tooth so the tear shape is stable while it travels.
    func edgePoint(_ i: Int, inset: CGFloat) -> CGPoint {
      let t = Double(i) / Double(teeth)
      let jitter = CGFloat(hash01(i, 601) - 0.5) * unit * 0.08 * CGFloat(0.25 + clamp01(param("roughness", default: 0.65))) * CGFloat(0.25 + 0.75 * s)
      let travel = CGFloat(reverse ? 1 - s : s)
      if vertical {
        return CGPoint(
          x: e.minX + CGFloat(t) * e.width,
          y: e.minY + travel * e.height + jitter + inset)
      }
      return CGPoint(
        x: e.minX + travel * e.width + jitter + inset,
        y: e.minY + CGFloat(t) * e.height)
    }
    func tearMask(inset: CGFloat) -> CIImage? {
      shapeImage(e) { context in
        context.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
        let path = CGMutablePath()
        // Entered side: from the start edge to the jagged line.
        if vertical {
          let startY = reverse ? e.maxY : e.minY
          path.move(to: CGPoint(x: e.minX, y: startY))
          path.addLine(to: CGPoint(x: e.maxX, y: startY))
          for i in stride(from: teeth, through: 0, by: -1) {
            path.addLine(to: edgePoint(i, inset: inset))
          }
        } else {
          let startX = reverse ? e.maxX : e.minX
          path.move(to: CGPoint(x: startX, y: e.minY))
          path.addLine(to: CGPoint(x: startX, y: e.maxY))
          for i in stride(from: teeth, through: 0, by: -1) {
            path.addLine(to: edgePoint(i, inset: inset))
          }
        }
        path.closeSubpath()
        context.addPath(path)
        context.fillPath()
      }
    }
    let under = place(
      controlsS(out, brightness: -0.14 * s, "tp|dim"),
      extent: e, scale: 1.02, rotate: 0.012 * bell(p))
    guard var mask = tearMask(inset: 0) else {
      return dissolveS(out, inc, s, "tp|fb")
    }
    mask = maskWithFloor(mask, floor: smoothstep(0.9, 1, p), "tp|floor", e)
    var result = blendMaskS(inc, over: under, mask: mask, "tp|blend", e)
    // White fringe just ahead of the tear.
    if bell(p) > 0.01,
      let fringeMask = tearMask(inset: unit * 0.036 * CGFloat(clamp01(param("edgeWidth", default: 0.5))) * (reverse ? -1 : 1))
    {
      let fringe = subject(
        solid(CIColor(red: 0.97, green: 0.95, blue: 0.90), e),
        mask: fringeMask, "tp|fringe", e)
      result = fadedS(fringe, 0.75 * bell(p), "tp|fringeA")
        .composited(over: result)
      // Re-lay the incoming side over the fringe's inner half
      // so the fringe reads as an edge, not a wash.
      result = blendMaskS(inc, over: result, mask: mask, "tp|relay", e)
    }
    return result.cropped(to: e)
  }

  /// Sticker peel: the outgoing subject as a die-cut sticker
  /// (white border from the dilated mask) peels off toward a
  /// corner, curling shadow beneath, revealing the incoming
  /// shot. No mask: the whole frame peels as a bordered card.
  private func stickerPeel(
    _ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect
  ) -> CIImage {
    let s = easeOut(p)
    var result = dissolveS(
      out, place(inc, extent: e, scale: 1.05 - 0.05 * s),
      smoothstep(0.08, 0.72, p), "sp|mix")
    let corner = params["corner"] ?? "bottom-right"
    let cornerX: CGFloat = corner.hasSuffix("left") ? -1 : 1
    let cornerY: CGFloat = corner.hasPrefix("top") ? 1 : -1
    let curl = 0.3 + clamp01(param("curl", default: 0.55))
    let dx = cornerX * e.width * CGFloat(0.55 * s)
    let dy = cornerY * e.height * CGFloat(0.34 * s)
    let unit = min(e.width, e.height)
    let sticker: CIImage
    if let mask = outgoingMask {
      let border = silhouetteFill(
        CIColor(red: 1, green: 1, blue: 1),
        mask: dilated(mask, radius: Double(unit) * 0.016, "sp|dil", e),
        "sp|border", e)
      let cut = subject(out, mask: mask, "sp|subj", e)
      sticker = cut.composited(over: border)
    } else {
      let border = solid(
        CIColor(red: 1, green: 1, blue: 1),
        e.insetBy(dx: unit * 0.02, dy: unit * 0.02))
      let inner = e.insetBy(dx: unit * 0.045, dy: unit * 0.045)
      sticker = mapped(out.cropped(to: e), into: inner, e)
        .composited(over: border)
    }
    // Curl shadow trailing the peel.
    let shadow = blurS(
      fadedS(
        place(sticker, extent: e, scale: 1 - 0.1 * s,
          dx: dx * 0.92, dy: dy - unit * 0.03),
        0.4, "sp|shadowA"),
      radius: Double(unit) * 0.02, "sp|shadowBlur", e)
    let shadowDark = controlsS(
      shadow, saturation: 0, brightness: -0.85, "sp|shadowCtl")
    result = fadedS(shadowDark, 1 - s, "sp|shadowFade")
      .composited(over: result)
    var peeled = rotated(
      place(sticker, extent: e, scale: 1 - 0.16 * curl * s, dx: dx, dy: dy),
      about: focalPoint(e), angle: Double(cornerX * cornerY) * 0.28 * curl * s, e)
    // Gloss sheen sweeping the sticker as it peels.
    let gloss = clamp01(param("gloss", default: 0.5))
    if gloss > 0.01 {
      let sheen = applyS("CILinearGradient", "sp|gloss", nil, [
        ("inputPoint0", CIVector(x: e.minX + e.width * CGFloat(s - 0.4), y: e.maxY)),
        ("inputPoint1", CIVector(x: e.minX + e.width * CGFloat(s + 0.2), y: e.minY)),
        ("inputColor0", CIColor(red: 1, green: 1, blue: 1, alpha: 0)),
        ("inputColor1", CIColor(red: 1, green: 1, blue: 1, alpha: CGFloat(0.35 * gloss))),
      ])?.cropped(to: e)
      if let sheen {
        // Clip the sheen to the sticker's own alpha.
        let clipped = applyS("CIBlendWithAlphaMask", "sp|glossClip", sheen, [
          ("inputBackgroundImage", solid(CIColor(red: 0, green: 0, blue: 0, alpha: 0), e)),
          ("inputMaskImage", peeled),
        ])?.cropped(to: e) ?? sheen
        peeled = fadedS(clipped, bell(p), "sp|glossA").composited(over: peeled)
      }
    }
    result = fadedS(peeled, 1 - smoothstep(0.75, 1, p), "sp|peelA")
      .composited(over: result)
    return result.cropped(to: e)
  }

  /// Chalk sketch: the dissolve passes through a chalkboard
  /// drawing — white edge chalk on a darkened, desaturated
  /// frame, dust strokes, and a chalk outline around the
  /// subject when masked. Bell envelope: clean endpoints.
  private func chalkSketch(
    _ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect
  ) -> CIImage {
    let base = dissolveS(out, inc, smooth(p), "ch|mix")
    let b = bell(p)
    if b <= 0.002 { return base }
    let invert = paramBool("invert")
    let density = clamp01(param("density", default: 0.6))
    let board = controlsS(
      base, saturation: 0.12,
      brightness: invert ? 0.28 : -0.30, contrast: 1.25, "ch|board")
    var sketch = fadedS(board, b, "ch|boardA").composited(over: base)
    let frame = p < 0.5 ? out : inc
    var chalk = edgesS(frame, intensity: 3.2, "ch|edges", e)
    chalk = controlsS(chalk, saturation: 0, brightness: 0.12, "ch|chalkCtl")
    chalk = blurS(chalk, radius: 1.2, "ch|chalkBlur", e)
    sketch = screenS(chalk, over: sketch, alpha: (0.3 + 0.7 * density) * b, "ch|chalkScr")
    if let mask = featuredMask(p) {
      let ring = outlineRing(
        mask, radius: Double(min(e.width, e.height)) * 0.009,
        color: CIColor(red: 1, green: 1, blue: 1), "ch|ring", e)
      let dusty = blurS(ring, radius: 2.4, "ch|ringBlur", e)
      sketch = screenS(dusty, over: sketch, alpha: 0.9 * b, "ch|ringScr")
    }
    // Chalk dust hatching, hashed per frame step.
    let unit = min(e.width, e.height)
    if let dust = shapeImage(e, draw: { context in
      context.setStrokeColor(red: 1, green: 1, blue: 1, alpha: 0.35)
      context.setLineCap(.round)
      context.setLineWidth(unit * 0.004)
      for i in 0..<Int(12 + 48 * clamp01(param("dust", default: 0.4))) {
        let x = e.minX + CGFloat(hash01(i, 701)) * e.width
        let y = e.minY + CGFloat(hash01(i, 709)) * e.height
        let len = unit * CGFloat(0.03 + 0.07 * hash01(i, 719))
        let angle = hash01(i, 727) * Double.pi
        context.move(to: CGPoint(x: x, y: y))
        context.addLine(to: CGPoint(
          x: x + CGFloat(cos(angle)) * len,
          y: y + CGFloat(sin(angle)) * len))
        context.strokePath()
      }
    }) {
      sketch = screenS(dust, over: sketch, alpha: (0.15 + 0.6 * clamp01(param("dust", default: 0.4))) * b, "ch|dustScr")
    }
    return sketch.cropped(to: e)
  }

  /// Ink splash: ink blots bloom from the focal point and the
  /// incoming shot shows through them; dark splatter rides the
  /// blot edges. Coverage floors to full by the window end.
  private func inkSplash(
    _ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect
  ) -> CIImage {
    let centre = focalPoint(e)
    let blots = Int(max(5, min(16, param("blots", default: 10))))
    let unit = min(e.width, e.height)
    func blotMask(scale: CGFloat) -> CIImage? {
      shapeImage(e) { context in
        context.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
        for i in 0..<blots {
          let angle = hash01(i, 801) * 2 * Double.pi
          let dist = CGFloat(hash01(i, 809)) * unit * 0.6 * CGFloat(0.3 + clamp01(param("spread", default: 0.7)))
          let cx = centre.x + CGFloat(cos(angle)) * dist * 1.3
          let cy = centre.y + CGFloat(sin(angle)) * dist * 1.7
          let grow = easeOut(clamp01(p * 1.25 - hash01(i, 811) * 0.25))
          let radius = unit * CGFloat(0.10 + 0.30 * hash01(i, 821))
            * CGFloat(grow) * scale
          if radius <= 0.5 { continue }
          // Irregular blot: 9-gon with hashed radii.
          let path = CGMutablePath()
          for j in 0...9 {
            let a = Double(j) / 9 * 2 * Double.pi
            let r = radius * CGFloat(0.72 + 0.5 * hash01(i * 17 + j, 823))
            let point = CGPoint(
              x: cx + CGFloat(cos(a)) * r, y: cy + CGFloat(sin(a)) * r)
            if j == 0 { path.move(to: point) } else { path.addLine(to: point) }
          }
          path.closeSubpath()
          context.addPath(path)
          context.fillPath()
        }
        // Satellite droplets.
        for i in 0..<Int(max(8, min(64, param("droplets", default: 28)))) {
          let angle = hash01(i, 827) * 2 * Double.pi
          let dist = CGFloat(0.25 + 0.85 * hash01(i, 829)) * unit
            * CGFloat(easeOut(p)) * scale
          let cx = centre.x + CGFloat(cos(angle)) * dist * 1.2
          let cy = centre.y + CGFloat(sin(angle)) * dist * 1.6
          let r = unit * CGFloat(0.004 + 0.016 * hash01(i, 839))
          context.fillEllipse(in: CGRect(
            x: cx - r, y: cy - r, width: r * 2, height: r * 2))
        }
      }
    }
    guard var mask = blotMask(scale: 1) else {
      return dissolveS(out, inc, smooth(p), "ink|fb")
    }
    mask = maskWithFloor(mask, floor: smoothstep(0.78, 1, p), "ink|floor", e)
    var result = blendMaskS(inc, over: out, mask: mask, "ink|blend", e)
    // Dark ink rim: the slightly larger blot field in near-black,
    // with the reveal re-laid over its centre.
    if bell(p) > 0.01, let rimMask = blotMask(scale: 1.07) {
      let ink = subject(
        solid(namedColor(default: CIColor(red: 0.03, green: 0.03, blue: 0.06)), e),
        mask: rimMask, "ink|rim", e)
      result = fadedS(ink, 0.8 * bell(p), "ink|rimA").composited(over: result)
      result = blendMaskS(inc, over: result, mask: mask, "ink|relay", e)
    }
    return result.cropped(to: e)
  }

  /// Halftone dissolve: the mix passes through a dot screen
  /// whose pitch swells at the boundary; the subject outline
  /// prints in accent over the dots when masked.
  private func halftoneDissolve(
    _ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect
  ) -> CIImage {
    let base = dissolveS(out, inc, smooth(p), "ht|mix")
    let b = bell(p)
    if b <= 0.002 { return base }
    let unit = Double(min(e.width, e.height))
    let pitch = unit * (0.006 + 0.030 * clamp01(param("dotSize", default: 0.55))) * b
    let centre = focalPoint(e)
    var dotted = applyS("CIDotScreen", "ht|dots", base.clampedToExtent(), [
      ("inputCenter", CIVector(x: centre.x, y: centre.y)),
      ("inputAngle", NSNumber(value: max(0, min(90, param("angle", default: 15))) * Double.pi / 180 + p * 0.3)),
      ("inputWidth", NSNumber(value: max(2, pitch))),
      ("inputSharpness", NSNumber(value: 0.7)),
    ])?.cropped(to: e) ?? base
    dotted = controlsS(dotted, saturation: 1.25, contrast: 0.85 + 0.6 * clamp01(param("contrast", default: 0.6)), "ht|ctl")
    var result = fadedS(dotted, b, "ht|dotsA").composited(over: base)
    if let mask = featuredMask(p) {
      let ring = outlineRing(
        mask, radius: unit * 0.008, color: accent(), "ht|ring", e)
      result = fadedS(ring, 0.8 * b, "ht|ringA").composited(over: result)
    }
    return result.cropped(to: e)
  }

  /// Neon trace: a neon tube traces the subject outline —
  /// bright core, coloured halo, slight flicker on the frame
  /// grid — over a darkened dissolve. No mask: neon edges.
  private func neonTrace(
    _ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect
  ) -> CIImage {
    let base = dissolveS(out, inc, smooth(p), "nt|mix")
    let b = bell(p)
    if b <= 0.002 { return base }
    let flicker = 0.88 + 0.12 * hash01(frameIndex, 901)
    var result = fadedS(
      controlsS(base, saturation: 0.7, brightness: -0.16, "nt|dim"),
      b, "nt|dimA").composited(over: base)
    let unit = Double(min(e.width, e.height))
    let tube: CIImage
    if let mask = featuredMask(p) {
      tube = outlineRing(
        mask, radius: unit * 0.007, color: namedColor(default: accent()), "nt|ring", e)
    } else {
      var edge = edgesS(p < 0.5 ? out : inc, intensity: 2.6, "nt|edges", e)
      edge = controlsS(edge, saturation: 2.4, contrast: 1.2, "nt|edgeCtl")
      tube = edge
    }
    let glowParam = clamp01(param("glow", default: 0.75))
    let halo = blurS(tube, radius: unit * (0.006 + 0.024 * glowParam), "nt|halo", e)
    result = screenS(halo, over: result, alpha: b * flicker * (0.3 + 0.7 * glowParam), "nt|haloScr")
    // Trail: offset tube echoes trailing the trace.
    let trail = clamp01(param("trail", default: 0.55))
    if trail > 0.01 {
      for k in 1...3 {
        let echo = place(
          tube, extent: e, scale: 1,
          dx: CGFloat(-Double(e.width) * 0.02 * trail * Double(k)),
          dy: CGFloat(Double(e.height) * 0.008 * trail * Double(k)))
        result = screenS(
          echo, over: result, alpha: 0.35 * b / Double(k), "nt|trail\(k)")
      }
    }
    let core = controlsS(tube, brightness: 0.25, "nt|core")
    result = screenS(core, over: result, alpha: 0.95 * b * flicker, "nt|coreScr")
    return result.cropped(to: e)
  }

  /// Mirror shard: the frame fractures into jagged vertical
  /// shards; each shard carries the incoming shot offset and
  /// settling into registration, seams lit at the peak.
  private func mirrorShard(
    _ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect
  ) -> CIImage {
    // Catalog shards 4...32; native cap 10 (one shape mask +
    // blend per shard per frame — bounded graph, see header).
    let shards = Int(max(3, min(10, param("shards", default: 12))))
    let s = smooth(p)
    var result = out.cropped(to: e)
    // Shard boundaries: hashed x positions, jagged in y.
    var bounds: [CGFloat] = [e.minX]
    for i in 1..<shards {
      bounds.append(
        e.minX + e.width * CGFloat(
          (Double(i) + (hash01(i, 1001) - 0.5) * 0.5) / Double(shards)))
    }
    bounds.append(e.maxX)
    for i in 0..<shards {
      let jag = CGFloat(hash01(i, 1009) - 0.5) * e.width * 0.05
      let mask = shapeImage(e) { context in
        context.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
        let path = CGMutablePath()
        path.move(to: CGPoint(x: bounds[i], y: e.minY))
        path.addLine(to: CGPoint(x: bounds[i + 1], y: e.minY))
        path.addLine(to: CGPoint(
          x: bounds[i + 1] + jag, y: e.midY))
        path.addLine(to: CGPoint(x: bounds[i + 1], y: e.maxY))
        path.addLine(to: CGPoint(x: bounds[i], y: e.maxY))
        path.addLine(to: CGPoint(x: bounds[i] - jag, y: e.midY))
        path.closeSubpath()
        context.addPath(path)
        context.fillPath()
      }
      guard let mask else { continue }
      // Each shard reveals on its own hashed schedule and the
      // incoming image inside it settles from a hashed offset.
      let reveal = smoothstep(
        hash01(i, 1013) * 0.45, 0.55 + hash01(i, 1019) * 0.45, p)
      if reveal <= 0.001 { continue }
      let settle = 1 - easeOut(reveal)
      let dispersion = 0.3 + clamp01(param("dispersion", default: 0.5))
      let shifted = place(
        inc, extent: e, scale: 1 + 0.05 * settle,
        rotate: (hash01(i, 1033) - 0.5) * 0.12
          * clamp01(param("rotation", default: 0.4)) * settle,
        dx: CGFloat((hash01(i, 1021) - 0.5) * Double(e.width) * 0.09 * dispersion * settle),
        dy: CGFloat((hash01(i, 1031) - 0.5) * Double(e.height) * 0.05 * dispersion * settle))
      let shardMask = maskWithFloor(
        fadedS(mask, reveal, "ms|maskA\(i)"), floor: 0, "ms|floor\(i)", e)
      result = blendMaskS(
        shifted, over: result, mask: shardMask, "ms|blend\(i)", e)
    }
    // Lit seams at the peak.
    let b = bell(p)
    if b > 0.01 {
      let seams = shapeImage(e) { context in
        context.setStrokeColor(red: 1, green: 1, blue: 1, alpha: 0.8)
        context.setLineWidth(min(e.width, e.height) * 0.003)
        for i in 1..<shards {
          context.move(to: CGPoint(x: bounds[i], y: e.minY))
          context.addLine(to: CGPoint(x: bounds[i], y: e.maxY))
          context.strokePath()
        }
      }
      if let seams {
        result = screenS(seams, over: result, alpha: 0.7 * b, "ms|seamScr")
      }
    }
    if s >= 0.999 { return inc.cropped(to: e) }
    return result.cropped(to: e)
  }

  /// Film strip: outgoing and incoming panels ride a sprocketed
  /// film strip across the frame (direction sets travel),
  /// with gate jitter and grain at the peak.
  private func filmStrip(
    _ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect
  ) -> CIImage {
    let vertical = direction == "up" || direction == "down"
    let reverse = direction == "right" || direction == "down"
    let s = smooth(p)
    let travel = CGFloat(reverse ? 1 - s : s)
    let jitter = CGFloat(hash01(frameIndex, 1101) - 0.5)
      * min(e.width, e.height) * 0.004 * CGFloat(bell(p))
    var result = solid(CIColor(red: 0.02, green: 0.02, blue: 0.03), e)
    // Two panels (outgoing, incoming) plus the neighbours
    // peeking at the edges, separated by black frame lines.
    // Catalog frames 3...9: frame-line density on the strip.
    // Panel pitch stays one full frame so endpoints are clean.
    let frames = Int(max(3, min(9, param("frames", default: 5))))
    let panels: [(CIImage, CGFloat)] = [
      (out, -1), (out, 0), (inc, 1), (inc, 2),
    ]
    for (index, panel) in panels.enumerated() {
      let offset = (panel.1 - travel) * (vertical ? e.height : e.width)
      let placed = panel.0.cropped(to: e).transformed(by: CGAffineTransform(
        translationX: vertical ? jitter : offset,
        y: vertical ? offset : jitter))
      result = placed.composited(over: result)
      _ = index
    }
    // Sprocket bars + frame lines, travelling with the strip.
    let unit = min(e.width, e.height)
    let strip = shapeImage(e) { context in
      context.setFillColor(red: 0.02, green: 0.02, blue: 0.03, alpha: 1)
      let bar = unit * 0.075
      if vertical {
        context.fill(CGRect(x: e.minX, y: e.minY, width: bar, height: e.height))
        context.fill(CGRect(
          x: e.maxX - bar, y: e.minY, width: bar, height: e.height))
      } else {
        context.fill(CGRect(x: e.minX, y: e.minY, width: e.width, height: bar))
        context.fill(CGRect(
          x: e.minX, y: e.maxY - bar, width: e.width, height: bar))
      }
      // Frame line at the panel boundary.
      let boundary = vertical
        ? e.minY + (1 - travel) * e.height
        : e.minX + (1 - travel) * e.width
      if vertical {
        context.fill(CGRect(
          x: e.minX, y: boundary - unit * 0.006,
          width: e.width, height: unit * 0.012))
      } else {
        context.fill(CGRect(
          x: boundary - unit * 0.006, y: e.minY,
          width: unit * 0.012, height: e.height))
      }
      // Extra frame lines at the catalog frame density.
      if frames > 3 {
        for k in 1..<frames {
          let linePos = boundary + CGFloat(k) * (vertical ? e.height : e.width) / CGFloat(frames)
          if vertical {
            context.fill(CGRect(x: e.minX, y: linePos, width: e.width, height: unit * 0.006))
          } else {
            context.fill(CGRect(x: linePos, y: e.minY, width: unit * 0.006, height: e.height))
          }
        }
      }
      // Sprocket holes marching with the strip phase.
      if !paramBool("sprockets", default: true) { return }
      context.setFillColor(red: 0.92, green: 0.92, blue: 0.90, alpha: 1)
      let holeW = bar * 0.52
      let holeH = bar * 0.62
      let step = unit * 0.11
      let phase = (travel * (vertical ? e.height : e.width))
        .truncatingRemainder(dividingBy: step)
      var pos = -step + phase
      let span = vertical ? e.height : e.width
      while pos < span + step {
        if vertical {
          context.fill(CGRect(
            x: e.minX + (bar - holeH) / 2, y: e.minY + pos,
            width: holeH, height: holeW))
          context.fill(CGRect(
            x: e.maxX - bar + (bar - holeH) / 2, y: e.minY + pos,
            width: holeH, height: holeW))
        } else {
          context.fill(CGRect(
            x: e.minX + pos, y: e.minY + (bar - holeH) / 2,
            width: holeW, height: holeH))
          context.fill(CGRect(
            x: e.minX + pos, y: e.maxY - bar + (bar - holeH) / 2,
            width: holeW, height: holeH))
        }
        pos += step
      }
    }
    if let strip {
      // Bars fade in/out with the envelope so endpoints are
      // clean full frames.
      result = fadedS(strip, bell(p), "fs|stripA").composited(over: result)
    }
    if let mask = featuredMask(p), bell(p) > 0.01 {
      let ring = outlineRing(
        mask, radius: Double(unit) * 0.006, color: accent(), "fs|ring", e)
      result = screenS(ring, over: result, alpha: 0.35 * bell(p), "fs|ringScr")
    }
    return result.cropped(to: e)
  }

  /// Spray stencil: spray-paint dots stencil the incoming shot
  /// in (hashed dot field, density rides progress); the
  /// outgoing silhouette gets a coat of accent spray that
  /// fades as the stencil fills.
  private func sprayStencil(
    _ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect
  ) -> CIImage {
    let cols = 30
    let rows = 46
    let unit = min(e.width, e.height)
    let dots = shapeImage(e) { context in
      context.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
      for row in 0..<rows {
        for col in 0..<cols {
          let index = row * cols + col
          let threshold = hash01(index, 1201)
          // Dot appears when progress passes its threshold and
          // grows to full cell coverage shortly after.
          let grown = clamp01((p * 1.15 - threshold * 0.9) / 0.18)
          if grown <= 0.001 { continue }
          let cx = e.minX + (CGFloat(col) + 0.5
            + CGFloat(hash01(index, 1207) - 0.5) * 0.7)
            * e.width / CGFloat(cols)
          let cy = e.minY + (CGFloat(row) + 0.5
            + CGFloat(hash01(index, 1213) - 0.5) * 0.7)
            * e.height / CGFloat(rows)
          let r = max(e.width / CGFloat(cols), e.height / CGFloat(rows))
            * 0.85 * CGFloat(grown)
          context.fillEllipse(in: CGRect(
            x: cx - r, y: cy - r, width: r * 2, height: r * 2))
        }
      }
    }
    guard var mask = dots else {
      return dissolveS(out, inc, smooth(p), "ss|fb")
    }
    // Soft spray edge + completion floor.
    mask = blurS(mask, radius: Double(unit) * (0.002 + 0.014 * clamp01(param("overspray", default: 0.45))), "ss|soft", e)
    mask = maskWithFloor(mask, floor: smoothstep(0.85, 1, p), "ss|floor", e)
    var result = blendMaskS(inc, over: out, mask: mask, "ss|blend", e)
    if let outMask = outgoingMask, bell(p) > 0.01 {
      let coat = silhouetteFill(namedColor(default: CIColor(red: 1, green: 0.18, blue: 0.62)), mask: outMask, "ss|coat", e)
      let sprayed = blurS(coat, radius: Double(unit) * 0.01, "ss|coatBlur", e)
      result = screenS(
        sprayed, over: result, alpha: (0.15 + 0.45 * clamp01(param("grain", default: 0.6))) * bell(p), "ss|coatScr")
    }
    return result.cropped(to: e)
  }

  /// Echo step print: the subject (or frame) prints in stepped
  /// offset copies like a misregistered screen print — discrete
  /// steps, duotone tints, registration marks — resolving into
  /// the incoming shot.
  private func echoStepPrint(
    _ out: CIImage, _ inc: CIImage, _ p: Double, _ e: CGRect
  ) -> CIImage {
    let steps = Int(max(2, min(8, param("steps", default: 4))))
    var result = dissolveS(out, inc, smoothstep(0.2, 0.95, p), "ep|mix")
    let source: CIImage
    if let mask = featuredMask(p) {
      source = subject(p < 0.5 ? out : inc, mask: mask, "ep|subj", e)
    } else {
      source = (p < 0.5 ? out : inc).cropped(to: e)
    }
    // Stepped phase: copies jump on a fixed grid, not smoothly.
    let phase = (p * Double(steps)).rounded(.down) / Double(steps)
    let tints: [(Double, Double)] = [
      (0.25, 1.35), (0.55, 1.15), (0.85, 0.95), (1.1, 0.8),
      (1.3, 0.65), (1.5, 0.55), (1.7, 0.45), (1.9, 0.4),
    ]
    let spacing = 0.3 + clamp01(param("spacing", default: 0.5))
    let fade = clamp01(param("fade", default: 0.6))
    for k in 1...steps {
      let kd = Double(k)
      let alpha = bell(p) * (0.85 - 0.5 * fade) / kd
      if alpha <= 0.003 { continue }
      var copy = controlsS(
        source, saturation: tints[k - 1].1, contrast: 1.1, "ep|ctl\(k)")
      copy = applyS("CIHueAdjust", "ep|hue\(k)", copy, [
        ("inputAngle", NSNumber(value: tints[k - 1].0 * bell(p)))
      ]) ?? copy
      let placed = place(
        copy, extent: e, scale: 1 + 0.015 * kd,
        dx: CGFloat(Double(e.width) * 0.045 * spacing * kd * (0.4 + phase)),
        dy: CGFloat(-Double(e.height) * 0.02 * spacing * kd * (0.4 + phase)))
      result = fadedS(placed, alpha, "ep|copy\(k)").composited(over: result)
    }
    // Registration crosshairs in the corners at the peak.
    let b = bell(p)
    if b > 0.01 {
      let unit = min(e.width, e.height)
      let marks = shapeImage(e) { context in
        context.setStrokeColor(red: 1, green: 1, blue: 1, alpha: 0.85)
        context.setLineWidth(unit * 0.003)
        let inset = unit * 0.07
        let arm = unit * 0.035
        for corner in [
          CGPoint(x: e.minX + inset, y: e.minY + inset),
          CGPoint(x: e.maxX - inset, y: e.minY + inset),
          CGPoint(x: e.minX + inset, y: e.maxY - inset),
          CGPoint(x: e.maxX - inset, y: e.maxY - inset),
        ] {
          context.move(to: CGPoint(x: corner.x - arm, y: corner.y))
          context.addLine(to: CGPoint(x: corner.x + arm, y: corner.y))
          context.move(to: CGPoint(x: corner.x, y: corner.y - arm))
          context.addLine(to: CGPoint(x: corner.x, y: corner.y + arm))
          context.strokePath()
        }
      }
      if let marks {
        result = screenS(marks, over: result, alpha: 0.8 * b, "ep|markScr")
      }
    }
    return result.cropped(to: e)
  }
}
