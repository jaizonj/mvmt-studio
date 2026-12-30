import CoreGraphics
import CoreImage
import Foundation

// MARK: - Per-clip video effects (native kernels)
//
// Whole-frame effects applied to one staged clip frame at a
// clip-local time, on the same preview/export path as the rest
// of the compositor: the caller stages the frame (mask /
// background / Look already applied, or not — this file neither
// knows nor cares), hands it here with the clip's effect list,
// and renders the returned graph. Preview and export therefore
// run byte-identical effect code over the same frame: parity by
// construction, exactly as TransitionCreative.swift.
//
// DETERMINISM: every effect is a pure function of (frame,
// clipLocalTime, spec). No Date, no SystemRandom, no accumulated
// state, no feedback/history buffers. All pseudo-randomness is a
// splitmix64 hash of (seed, quantised step or particle index,
// salt), and particle placement is hashed per index with motion
// derived from local time, so scrubbing to a frame in preview
// and rendering it in export produce the same pixels (modulo
// encoder loss). Effects apply in list order, each over the
// previous effect's output.
//
// WINDOW SEMANTICS: a spec is active on
// [startSeconds, startSeconds + durationSeconds] in clip-local
// time. Sustained effects (everything except the hold set below)
// are identity outside the window and ride an envelope that
// smoothsteps in/out over min(0.1s, 20% of duration) —
// the catalog's 3-frame fade on the 30fps grid — at each
// edge, so windows start and end on clean frames with no pop. The hold set — fade-in, zoom-in,
// slide-in, spin-in, bounce-in, glitch-in, fade-out, zoom-out,
// slide-out, tv-off, ken-burns — instead clamps progress
// outside the window: an entrance holds its initial state
// before its window and identity after it; an exit holds
// identity before and its final state after. That keeps a
// window that does not span the whole clip from popping.
// A non-positive duration makes sustained effects identity and
// hold effects an instant jump at startSeconds. Intensity is
// clamped to 0...1; 0 (or an unknown kind) is identity, and the
// amount every effect applies scales with intensity^0.75 so
// low settings still read while 0 is exactly off. For entrances
// and exits intensity scales the distance / depth travelled,
// not completeness: a fade-in always arrives.
//
// PARAMS follow the catalog contract (src/lib/videoEffects.ts):
// numeric knobs are normalised 0...1 unless the catalog gives
// them a real range (posterize "levels" 2...12, kaleidoscope
// "segments" 2...12, repeat-shake "repeats" 2...8). "speed"
// 0.5 = normal rate, 0 / 1 = half / double. "amount" is the
// primary strength knob and multiplies intensity (0.5 =
// neutral). Particle "count" / "size" are normalised densities
// (values > 1 are taken as absolute count / multiplier, for
// hand-built specs). Enum params cannot cross this API as
// strings, so the bridge encodes them: "direction" as a sign
// (+1 / absent = the catalog default direction for the kind —
// spin clockwise, slide-in from the left, slide-out to the
// right, ken-burns pushing in; -1 reverses it), axis enums as
// "vertical" (0 horizontal, 1 vertical, 0.5 diagonal for
// rgb-split; absent = catalog default axis: stretch vertical,
// squeeze and slides horizontal), and every remaining enum as
// its catalog option index under its own key: thermal "palette"
// (0 iron, 1 rainbow, 2 arctic), flash-pulse "color" (0 white,
// 1 warm, 2 black), fade/zoom "curve" (0 smooth, 1 linear,
// 2 snap), and "mode" (mirror-split 0 left-right / 1 top-bottom
// / 2 quad — which also arrives as "vertical" 0 / 1 / 0.5 and
// is honoured when "mode" is absent — radial-blur 0 zoom /
// 1 spin, speed-lines 0 radial / 1 horizontal; ken-burns mode
// rides the direction sign above). Other catalog knobs (offset,
// rate, density,
// tracking, dotSize, shadowHue, ...) are read by name where
// the kind has them; unknown params are ignored.
//
// FAILURE DISCIPLINE: every CIFilter step is nil-safe — a
// missing filter name degrades that step to its input, never a
// crash and never a failed frame. Each step builds a FRESH
// CIFilter instance: a filter's outputImage is a lazy node
// reading the filter's current params, so a cached instance
// reused twice in one graph would silently take the last
// params set (the masking QA P0-4 discipline). This API is
// static and stateless, so it cannot own a slot cache the way
// CreativeTransitionEngine does; fresh instances are the safe
// equivalent. The graph is lazy — ciContext is accepted for
// call-site symmetry and future use, but rendering stays with
// the caller, which is what keeps preview/export identical.
//
// PERF: particle counts are hard-capped (<= 160) and drawn into
// one shape bitmap capped at a 640px long edge; noise is
// generated on a <= 288px tile and scaled up rather than
// evaluated per output pixel; slice effects use <= 24 bands;
// the effect list is capped at 24 per frame. Graph
// construction temporaries drain in an autoreleasepool.
//
// APPROXIMATIONS (no history, no optical flow, by design):
// datamosh is pixelate + horizontal smear + displaced slices,
// not motion-vector corruption. fisheye is a large-radius bump
// (Core Image has no fisheye filter). chromatic is per-channel
// scaled copies, not a radial lens model. wave displaces by a
// drawn sine-band field; ripple is expanding torus-lens rings.
// thermal is a luminance palette map. glow / dreamy-blur are
// blurred-copy screen blends.

/// One per-clip video effect. `kind` is a catalog id such as
/// "shake", "rgb-split" or "fade-in" (see MvmtVideoEffects);
/// unknown kinds are identity. Times are clip-local seconds.
public struct MvmtVideoEffectSpec {
  public var kind: String
  public var intensity: Double
  public var startSeconds: Double
  public var durationSeconds: Double
  public var seed: Int
  public var params: [String: Double]

  public init(
    kind: String, intensity: Double, startSeconds: Double,
    durationSeconds: Double, seed: Int, params: [String: Double] = [:]
  ) {
    self.kind = kind
    self.intensity = intensity
    self.startSeconds = startSeconds
    self.durationSeconds = durationSeconds
    self.seed = seed
    self.params = params
  }
}

public enum MvmtVideoEffects {

  /// Kinds whose progress clamps (holds) outside the window
  /// instead of switching off. See the header for semantics.
  private static let holdKinds: Set<String> = [
    "fade-in", "zoom-in", "slide-in", "spin-in", "bounce-in",
    "glitch-in", "fade-out", "zoom-out", "slide-out", "tv-off",
    "ken-burns",
  ]

  /// Apply `effects` to `image` at `clipLocalTime` seconds into
  /// the clip. `canvasSize` is the staged frame size; the
  /// result is cropped to that size at the image's origin, so
  /// an image whose extent starts away from (0, 0) keeps its
  /// registration. Pure in (image, effects, clipLocalTime).
  public static func apply(
    _ image: CIImage, effects: [MvmtVideoEffectSpec],
    clipLocalTime: Double, canvasSize: CGSize, ciContext: CIContext?
  ) -> CIImage {
    guard canvasSize.width.isFinite, canvasSize.height.isFinite,
      canvasSize.width > 0, canvasSize.height > 0,
      clipLocalTime.isFinite, !effects.isEmpty
    else { return image }
    // ciContext is intentionally unused: the returned graph is
    // lazy and the caller renders it (see header).
    _ = ciContext
    let originX = image.extent.width.isFinite && image.extent.width > 0
      ? image.extent.minX : 0
    let originY = image.extent.height.isFinite && image.extent.height > 0
      ? image.extent.minY : 0
    let extent = CGRect(
      x: originX, y: originY,
      width: canvasSize.width, height: canvasSize.height)
    let base = image.cropped(to: extent)
    let result: CIImage = autoreleasepool {
      var current = base
      // Bounded graph: past 24 stacked effects the frame cost
      // dominates any creative gain.
      for spec in effects.prefix(24) {
        guard spec.intensity.isFinite, spec.startSeconds.isFinite,
          spec.durationSeconds.isFinite
        else { continue }
        let inten = clamp01(spec.intensity)
        if inten <= 0.001 { continue }
        let kind = spec.kind.lowercased()
          .trimmingCharacters(in: .whitespaces)
        let local = clipLocalTime - spec.startSeconds
        let duration = spec.durationSeconds
        let isHold = holdKinds.contains(kind)
        if duration <= 0 {
          // Instant jump for hold kinds; sustained kinds have
          // no window to ride and stay identity.
          if !isHold { continue }
          let frame = Frame(
            e: extent, p: local >= 0 ? 1 : 0, t: 0, duration: 0,
            env: 1, inten: inten, seed: spec.seed,
            params: spec.params)
          current = applyOne(current, frame, kind)
          continue
        }
        if (local < 0 || local > duration) && !isHold { continue }
        let t = clamp(local, 0, duration)
        let edge = min(0.1, duration * 0.2)
        let env = isHold
          ? 1.0
          : smooth01(min(t / edge, (duration - t) / edge))
        let frame = Frame(
          e: extent, p: t / duration, t: t, duration: duration,
          env: env, inten: inten,
          seed: spec.seed, params: spec.params)
        current = applyOne(current, frame, kind)
      }
      return current
    }
    return result.cropped(to: extent)
  }

  /// Per-effect, per-frame derived values. Everything an effect
  /// function needs, computed once in apply().
  private struct Frame {
    let e: CGRect
    /// Window progress, clamped 0...1.
    let p: Double
    /// Seconds into the window, clamped 0...duration.
    let t: Double
    let duration: Double
    /// Edge envelope 0...1 (1 on the plateau / for hold kinds).
    let env: Double
    let inten: Double
    let seed: Int
    let params: [String: Double]

    /// Intensity gain: 0 at 0, ~0.59 at 0.5, 1 at 1.
    var gain: Double { pow(inten, 0.75) }
    /// Catalog "amount" knob as a multiplier: 0.5 is neutral,
    /// 0 / 1 scale to 0.4 / 1.6. Absent = neutral.
    var amountFactor: Double {
      guard let v = params["amount"], v.isFinite else { return 1 }
      return 0.4 + 1.2 * max(0, min(1, v))
    }
    /// Sustained amount: envelope x gain x amount knob.
    var amp: Double { env * gain * amountFactor }
    /// Short edge in points — the unit most amounts scale by.
    var unit: Double { Double(min(e.width, e.height)) }
    var centre: CGPoint { CGPoint(x: e.midX, y: e.midY) }
    var centreVec: CIVector { CIVector(x: e.midX, y: e.midY) }
    /// Catalog speed is normalised: 0.5 = normal rate,
    /// 0 / 1 = half / double. Values > 1 are taken as a raw
    /// multiplier for hand-built specs.
    var speed: Double {
      guard let v = params["speed"], v.isFinite else { return 1 }
      if v > 1 { return max(0.1, min(4, v)) }
      return pow(2, (max(0, v) - 0.5) * 2)
    }
    /// A normalised 0...1 catalog knob as a multiplier:
    /// 0.5 is neutral (1), 0 / 1 scale to 0.4 / 1.6.
    /// Absent = neutral.
    func knob(_ key: String) -> Double {
      guard let v = params[key], v.isFinite else { return 1 }
      return 0.4 + 1.2 * max(0, min(1, v))
    }
    var dir: Double { param("direction", 1) < 0 ? -1 : 1 }
    /// Catalog enum option index (see header), clamped into
    /// 0..<count; absent / junk reads as option 0, which is the
    /// catalog default for palette / color / curve / mode.
    func optionIndex(_ key: String, _ count: Int) -> Int {
      Int(MvmtVideoEffects.clamp(
        param(key, 0).rounded(), 0, Double(max(0, count - 1))))
    }
    /// Angular phase for time-based oscillation.
    var w: Double { 2 * Double.pi * t * speed }

    func param(_ key: String, _ fallback: Double) -> Double {
      // Finite-guarded: a payload sending nan/inf must not
      // reach an Int() conversion downstream (trap).
      guard let value = params[key], value.isFinite else {
        return fallback
      }
      return value
    }

    /// Deterministic pseudo-random in [0, 1) from an index +
    /// salt (splitmix64, same construction as
    /// TransitionCreative). Same frame -> same value, always.
    func hash(_ index: Int, _ salt: UInt64) -> Double {
      var z = UInt64(bitPattern: Int64(index))
        &+ UInt64(bitPattern: Int64(seed)) &* 0xD1B5_4A32_D192_ED03
        &+ salt &* 0x9E37_79B9_7F4A_7C15
      z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
      z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
      z = z ^ (z >> 31)
      return Double(z >> 11) / Double(1 << 53)
    }

    /// Quantised time step for hash-driven effects (shake,
    /// glitch, grain). Bounded so Int() can never trap.
    func step(_ hz: Double) -> Int {
      Int((t * hz * speed).truncatingRemainder(dividingBy: 1_000_000))
    }
  }

  // MARK: Small pure helpers

  private static func clamp(_ v: Double, _ lo: Double, _ hi: Double) -> Double {
    max(lo, min(hi, v))
  }
  private static func clamp01(_ v: Double) -> Double { clamp(v, 0, 1) }
  private static func smooth01(_ v: Double) -> Double {
    let t = clamp01(v)
    return t * t * (3 - 2 * t)
  }
  private static func smoothstep(_ edge0: Double, _ edge1: Double, _ x: Double) -> Double {
    smooth01((x - edge0) / max(0.0001, edge1 - edge0))
  }
  private static func easeOut(_ p: Double) -> Double {
    let t = 1 - clamp01(p)
    return 1 - t * t * t
  }
  private static func easeIn(_ p: Double) -> Double {
    let t = clamp01(p)
    return t * t * t
  }
  private static func easeOutBack(_ p: Double) -> Double {
    let t = clamp01(p) - 1
    let c1 = 1.70158
    return 1 + (c1 + 1) * t * t * t + c1 * t * t
  }
  /// Bounce-out with `bounces` rebounds (catalog 1...5,
  /// default 3): first drop lands at 1, each rebound dips to
  /// 1 - 0.25^k at its midpoint. Segment widths follow the
  /// classic easeOutBounce proportions (4:4:2:1 at 3 bounces),
  /// so the default curve is the standard one.
  private static func easeOutBounce(_ p: Double, bounces: Int = 3) -> Double {
    let t = clamp01(p)
    if t >= 1 { return 1 }
    let n = Int(clamp(Double(bounces), 1, 5))
    // Width weights: [2^(n-1), 2^(n-1), 2^(n-2), ..., 1].
    var weights: [Double] = []
    for i in 0...n {
      weights.append(pow(2, Double(max(0, n - 1 - max(0, i - 1)))))
    }
    let total = weights.reduce(0, +)
    var start = 0.0
    for i in 0...n {
      let width = weights[i] / total
      if t < start + width || i == n {
        let u = clamp01((t - start) / width)
        if i == 0 { return u * u }
        let dip = 1 - pow(0.25, Double(i))
        let centred = 2 * u - 1
        return 1 - (1 - dip) * (1 - centred * centred)
      }
      start += width
    }
    return 1
  }
  /// Catalog "curve" easing (fade-in/out, zoom-in/out):
  /// 0 smooth keeps the kind's own easing (`fallback`),
  /// 1 linear is raw progress, 2 snap rushes most of the
  /// travel early then settles (quartic ease-out).
  private static func curved(
    _ f: Frame, _ fallback: (Double) -> Double
  ) -> Double {
    switch f.optionIndex("curve", 3) {
    case 1: return clamp01(f.p)
    case 2:
      let rest = 1 - clamp01(f.p)
      return 1 - rest * rest * rest * rest
    default: return fallback(f.p)
    }
  }
  private static func fract(_ v: Double) -> Double { v - floor(v) }
  private static func lerp(_ a: Double, _ b: Double, _ t: Double) -> Double {
    a + (b - a) * t
  }
  /// Structural-effect mix factor: saturates so mirror /
  /// kaleidoscope / grade replacements read fully at moderate
  /// intensity while still fading at the window edges.
  private static func structMix(_ f: Frame) -> Double {
    clamp01(f.amp * 1.6)
  }

  // MARK: Image helpers (nil-safe, fresh filter per node)

  /// One nil-safe CIFilter step: unknown name / no output =
  /// input. A nil image is the generator-filter shape
  /// (gradients, stripes, noise — no input image key is set).
  private static func filter(
    _ name: String, _ image: CIImage?, _ params: [(String, Any)] = []
  ) -> CIImage? {
    guard let f = CIFilter(name: name) else { return image }
    if let image {
      f.setValue(image, forKey: kCIInputImageKey)
    }
    for (key, value) in params {
      f.setValue(value, forKey: key)
    }
    return f.outputImage ?? image
  }

  /// Premultiplied alpha scale (the compositor's opacity trick).
  private static func faded(_ image: CIImage, _ alpha: Double) -> CIImage {
    let a = CGFloat(clamp01(alpha))
    if a >= 0.999 { return image }
    return filter("CIColorMatrix", image, [
      ("inputRVector", CIVector(x: a, y: 0, z: 0, w: 0)),
      ("inputGVector", CIVector(x: 0, y: a, z: 0, w: 0)),
      ("inputBVector", CIVector(x: 0, y: 0, z: a, w: 0)),
      ("inputAVector", CIVector(x: 0, y: 0, z: 0, w: a)),
    ]) ?? image
  }

  /// Dissolve a -> b by amount (0 = a). b is faded over a, so
  /// a must be opaque where the mix should read as a dissolve;
  /// every caller passes the staged frame or a filled variant.
  private static func mix(
    _ a: CIImage, _ b: CIImage, _ amount: Double, _ f: Frame
  ) -> CIImage {
    let m = clamp01(amount)
    if m <= 0.001 { return a.cropped(to: f.e) }
    if m >= 0.999 { return b.cropped(to: f.e) }
    return faded(b, m).composited(over: a).cropped(to: f.e)
  }

  private static func screen(
    _ top: CIImage, over base: CIImage, alpha: Double, _ f: Frame
  ) -> CIImage {
    if alpha <= 0.001 { return base.cropped(to: f.e) }
    let blended = filter("CIScreenBlendMode", faded(top, alpha), [
      ("inputBackgroundImage", base)
    ])
    return (blended ?? base).cropped(to: f.e)
  }

  /// Blend-mode mix that interpolates explicitly (multiply /
  /// overlay with a faded top does not interpolate linearly).
  private static func blendMix(
    _ mode: String, top: CIImage, over base: CIImage,
    alpha: Double, _ f: Frame
  ) -> CIImage {
    if alpha <= 0.001 { return base.cropped(to: f.e) }
    let full = filter(mode, top, [("inputBackgroundImage", base)])
      ?? base
    return mix(base, full.cropped(to: f.e), alpha, f)
  }

  private static func solid(_ color: CIColor, _ rect: CGRect) -> CIImage {
    CIImage(color: color).cropped(to: rect)
  }

  private static func linear(
    _ p0: CGPoint, _ p1: CGPoint, _ c0: CIColor, _ c1: CIColor,
    _ f: Frame
  ) -> CIImage {
    let img = filter("CILinearGradient", nil, [
      ("inputPoint0", CIVector(x: p0.x, y: p0.y)),
      ("inputPoint1", CIVector(x: p1.x, y: p1.y)),
      ("inputColor0", c0),
      ("inputColor1", c1),
    ])
    return (img ?? solid(c0, f.e)).cropped(to: f.e)
  }

  private static func radial(
    centre: CGPoint, radius0: CGFloat, radius1: CGFloat,
    color0: CIColor, color1: CIColor, _ f: Frame
  ) -> CIImage {
    let img = filter("CIRadialGradient", nil, [
      ("inputCenter", CIVector(x: centre.x, y: centre.y)),
      ("inputRadius0", NSNumber(value: Double(radius0))),
      ("inputRadius1", NSNumber(value: Double(radius1))),
      ("inputColor0", color0),
      ("inputColor1", color1),
    ])
    return (img ?? solid(color0, f.e)).cropped(to: f.e)
  }

  private static func controls(
    _ image: CIImage, saturation: Double = 1, brightness: Double = 0,
    contrast: Double = 1
  ) -> CIImage {
    filter("CIColorControls", image, [
      ("inputSaturation", NSNumber(value: saturation)),
      ("inputBrightness", NSNumber(value: brightness)),
      ("inputContrast", NSNumber(value: contrast)),
    ]) ?? image
  }

  private static func blur(
    _ image: CIImage, radius: Double, _ f: Frame
  ) -> CIImage {
    if radius <= 0.25 { return image.cropped(to: f.e) }
    return filter("CIGaussianBlur", image.clampedToExtent(), [
      ("inputRadius", NSNumber(value: min(120, radius)))
    ])?.cropped(to: f.e) ?? image.cropped(to: f.e)
  }

  /// Scale / rotate / translate / shear about a pivot (frame
  /// centre by default). Edge-clamped by default so zooms and
  /// shakes never reveal transparency; clampEdges: false keeps
  /// real transparency for entrances / exits / squeeze.
  private static func place(
    _ image: CIImage, _ f: Frame,
    scaleX: Double = 1, scaleY: Double? = nil, rotate: Double = 0,
    dx: CGFloat = 0, dy: CGFloat = 0, shearX: Double = 0,
    pivot: CGPoint? = nil, clampEdges: Bool = true
  ) -> CIImage {
    let p = pivot ?? f.centre
    var t = CGAffineTransform(translationX: -p.x, y: -p.y)
    if shearX != 0 {
      t = t.concatenating(CGAffineTransform(
        a: 1, b: 0, c: CGFloat(shearX), d: 1, tx: 0, ty: 0))
    }
    if rotate != 0 {
      t = t.concatenating(
        CGAffineTransform(rotationAngle: CGFloat(rotate)))
    }
    let sx = CGFloat(max(0.02, scaleX))
    let sy = CGFloat(max(0.02, scaleY ?? scaleX))
    if sx != 1 || sy != 1 {
      t = t.concatenating(CGAffineTransform(scaleX: sx, y: sy))
    }
    t = t.concatenating(
      CGAffineTransform(translationX: p.x + dx, y: p.y + dy))
    let source = clampEdges
      ? image.clampedToExtent() : image.cropped(to: f.e)
    return source.transformed(by: t).cropped(to: f.e)
  }

  /// Map a source rect onto a destination rect, optionally
  /// mirrored. Used for noise tiles and split screens.
  private static func mapped(
    _ image: CIImage, from src: CGRect, into dst: CGRect,
    flipX: Bool = false, flipY: Bool = false
  ) -> CIImage {
    let a = dst.width / max(1, src.width) * (flipX ? -1 : 1)
    let d = dst.height / max(1, src.height) * (flipY ? -1 : 1)
    let tx = flipX ? dst.maxX - src.minX * a : dst.minX - src.minX * a
    let ty = flipY ? dst.maxY - src.minY * d : dst.minY - src.minY * d
    return image.transformed(by: CGAffineTransform(
      a: a, b: 0, c: 0, d: d, tx: tx, ty: ty)).cropped(to: dst)
  }

  /// Isolate one colour channel (for RGB-split effects). Alpha
  /// is kept so addition compositing reconstructs the frame.
  private static func channel(_ image: CIImage, _ index: Int) -> CIImage {
    func vec(_ i: Int) -> CIVector {
      CIVector(
        x: i == 0 ? 1 : 0, y: i == 1 ? 1 : 0, z: i == 2 ? 1 : 0,
        w: i == 3 ? 1 : 0)
    }
    let zero = CIVector(x: 0, y: 0, z: 0, w: 0)
    return filter("CIColorMatrix", image, [
      ("inputRVector", index == 0 ? vec(0) : zero),
      ("inputGVector", index == 1 ? vec(1) : zero),
      ("inputBVector", index == 2 ? vec(2) : zero),
      ("inputAVector", vec(3)),
    ]) ?? image
  }

  /// RGB split: red / blue offset opposite ways, green stays.
  private static func rgbSplit(
    _ image: CIImage, _ f: Frame, dx: CGFloat, dy: CGFloat
  ) -> CIImage {
    if abs(dx) < 0.4 && abs(dy) < 0.4 { return image.cropped(to: f.e) }
    let base = image.clampedToExtent()
    let r = channel(base, 0).transformed(
      by: CGAffineTransform(translationX: dx, y: dy))
    let g = channel(base, 1)
    let b = channel(base, 2).transformed(
      by: CGAffineTransform(translationX: -dx, y: -dy))
    let rg = filter("CIAdditionCompositing", r, [
      ("inputBackgroundImage", g)
    ]) ?? g
    let rgb = filter("CIAdditionCompositing", rg, [
      ("inputBackgroundImage", b)
    ]) ?? rg
    return rgb.cropped(to: f.e)
  }

  /// Deterministic noise on a small tile (<= 288px long edge),
  /// scaled to the canvas — never full-res random per frame.
  /// The tile window moves on a hashed offset per step, so
  /// successive steps show unrelated grain.
  private static func noise(
    _ f: Frame, step: Int, salt: UInt64, color: Bool
  ) -> CIImage {
    guard let generator = filter("CIRandomGenerator", nil) else {
      return solid(CIColor(red: 0.5, green: 0.5, blue: 0.5), f.e)
    }
    let scale = min(1, 288 / max(f.e.width, f.e.height))
    let tw = max(64, f.e.width * scale)
    let th = max(64, f.e.height * scale)
    let tile = CGRect(
      x: CGFloat(f.hash(step, salt) * 768),
      y: CGFloat(f.hash(step, salt &+ 1) * 768),
      width: tw, height: th)
    var img = mapped(generator.cropped(to: tile), from: tile, into: f.e)
    if !color {
      img = controls(img, saturation: 0)
    }
    return img.cropped(to: f.e)
  }

  /// Black / white stripes. Stripes vary along x; horizontal
  /// rotates them so the bands run horizontally (scanlines).
  /// `phase` shifts the pattern along its variation axis.
  private static func stripes(
    _ f: Frame, width: CGFloat, horizontal: Bool,
    sharpness: Double, phase: CGFloat = 0
  ) -> CIImage {
    var img = filter("CIStripesGenerator", nil, [
      ("inputCenter", CIVector(x: f.e.midX + phase, y: f.e.midY)),
      ("inputColor0", CIColor(red: 1, green: 1, blue: 1)),
      ("inputColor1", CIColor(red: 0, green: 0, blue: 0)),
      ("inputWidth", NSNumber(value: Double(max(1, width)))),
      ("inputSharpness", NSNumber(value: clamp01(sharpness))),
    ]) ?? solid(CIColor(red: 1, green: 1, blue: 1), f.e)
    if horizontal {
      let rotate = CGAffineTransform(
        translationX: -f.e.midX, y: -f.e.midY)
        .concatenating(CGAffineTransform(
          rotationAngle: CGFloat(Double.pi / 2)))
        .concatenating(CGAffineTransform(
          translationX: f.e.midX, y: f.e.midY))
      img = img.transformed(by: rotate)
    }
    return img.cropped(to: f.e)
  }

  /// Scanline darkening shared by scanlines / vhs / tv-off.
  private static func scanlineOverlay(
    _ image: CIImage, _ f: Frame, alpha: Double, density: Double = 0.5
  ) -> CIImage {
    if alpha <= 0.001 { return image.cropped(to: f.e) }
    // Density knob: higher = finer lines.
    let width = max(1.5, CGFloat(f.unit * (0.008 - 0.006 * density)))
    let pattern = stripes(f, width: width, horizontal: true, sharpness: 0.9)
    return blendMix(
      "CIMultiplyBlendMode", top: pattern, over: image,
      alpha: 0.6 * clamp01(alpha), f)
  }

  /// Horizontal slice displacement shared by glitch-blocks,
  /// datamosh and glitch-in. <= 16 bands, step-quantised.
  private static func glitchSlices(
    _ image: CIImage, _ f: Frame, amount: Double, hz: Double = 12
  ) -> CIImage {
    let a = clamp01(amount)
    if a <= 0.003 { return image.cropped(to: f.e) }
    var result = rgbSplit(
      image, f, dx: CGFloat(f.unit * 0.012 * a), dy: 0)
    // blockSize knob: larger blocks = fewer, taller bands.
    let blockSize = clamp01(f.param("blockSize", 0.5))
    let bands = Int(clamp((22 - 14 * blockSize).rounded(), 6, 24))
    let step = f.step(hz)
    let bandH = f.e.height / CGFloat(bands)
    for i in 0..<bands {
      if f.hash(step * 64 + i, 701) > 0.25 + 0.65 * a { continue }
      let rect = CGRect(
        x: f.e.minX, y: f.e.minY + bandH * CGFloat(i),
        width: f.e.width, height: bandH + 1)
      let dx = CGFloat(
        (f.hash(step * 64 + i, 709) * 2 - 1)
          * Double(f.e.width) * 0.14 * a)
      var slice = image.cropped(to: rect).transformed(
        by: CGAffineTransform(translationX: dx, y: 0))
      if f.hash(step * 64 + i, 719) < 0.3 {
        slice = filter("CIHueAdjust", slice, [
          ("inputAngle", NSNumber(
            value: (f.hash(step * 64 + i, 727) - 0.5) * 2.4 * a))
        ]) ?? slice
      }
      result = slice.composited(over: result)
    }
    return result.cropped(to: f.e)
  }

  /// Luminance palette map (thermal). The gradient image is a
  /// tiny 256x8 bitmap built per call — allocation is trivial
  /// next to the render, and statelessness is preserved.
  private static func paletteMapped(
    _ image: CIImage, _ f: Frame,
    stops: [(Double, Double, Double, Double)],
    contrast: Double = 1.08
  ) -> CIImage {
    let mono = controls(image, saturation: 0, contrast: contrast)
    guard let context = CGContext(
      data: nil, width: 256, height: 8, bitsPerComponent: 8,
      bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { return mono.cropped(to: f.e) }
    let colors = stops.map {
      CGColor(
        red: CGFloat($0.1), green: CGFloat($0.2),
        blue: CGFloat($0.3), alpha: 1)
    }
    let locations = stops.map { CGFloat(clamp01($0.0)) }
    guard let gradient = CGGradient(
      colorsSpace: CGColorSpaceCreateDeviceRGB(),
      colors: colors as CFArray, locations: locations)
    else { return mono.cropped(to: f.e) }
    context.drawLinearGradient(
      gradient, start: CGPoint(x: 0, y: 0),
      end: CGPoint(x: 256, y: 0), options: [])
    guard let cgImage = context.makeImage() else {
      return mono.cropped(to: f.e)
    }
    let mapped = filter("CIColorMap", mono, [
      ("inputGradientImage", CIImage(cgImage: cgImage))
    ]) ?? mono
    return mapped.cropped(to: f.e)
  }

  /// Drawn shape bitmap in extent coordinates (CI y-up), capped
  /// at a 640px long edge so per-frame allocation is bounded
  /// (~1 MB worst case, drained by apply()'s pool). Nil on any
  /// allocation failure — callers fall back to the base frame.
  private static func shapeImage(
    _ f: Frame, maxEdge: CGFloat = 640,
    draw: (CGContext) -> Void
  ) -> CIImage? {
    let e = f.e
    guard e.width > 1, e.height > 1 else { return nil }
    let scale = min(1, maxEdge / max(e.width, e.height))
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
        a: e.width / CGFloat(w), b: 0, c: 0,
        d: e.height / CGFloat(h), tx: e.minX, ty: e.minY))
      .cropped(to: e)
  }

  /// Parametric heart centred at `c`, `size` tall (y-up: lobes
  /// at top, tip at bottom). 28 bounded segments.
  private static func heartPath(centre c: CGPoint, size: CGFloat) -> CGPath {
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

  private static func starPath(
    centre c: CGPoint, radius: CGFloat, rotation: Double
  ) -> CGPath {
    let path = CGMutablePath()
    for i in 0..<10 {
      let r = i % 2 == 0 ? radius : radius * 0.48
      let angle = rotation + Double(i) / 10 * 2 * Double.pi
        + Double.pi / 2
      let point = CGPoint(
        x: c.x + CGFloat(cos(angle)) * r,
        y: c.y + CGFloat(sin(angle)) * r)
      if i == 0 { path.move(to: point) } else { path.addLine(to: point) }
    }
    path.closeSubpath()
    return path
  }

  /// Four-point sparkle (concave diamond star).
  private static func sparklePath(
    centre c: CGPoint, radius: CGFloat, rotation: Double
  ) -> CGPath {
    let path = CGMutablePath()
    let spokes: [(Double, Double)] = [
      (0, 1), (0.16, 0.16), (1, 0), (0.16, -0.16),
      (0, -1), (-0.16, -0.16), (-1, 0), (-0.16, 0.16),
    ]
    let cosR = cos(rotation)
    let sinR = sin(rotation)
    for (i, spoke) in spokes.enumerated() {
      let x = spoke.0 * cosR - spoke.1 * sinR
      let y = spoke.0 * sinR + spoke.1 * cosR
      let point = CGPoint(
        x: c.x + CGFloat(x) * radius, y: c.y + CGFloat(y) * radius)
      if i == 0 { path.move(to: point) } else { path.addLine(to: point) }
    }
    path.closeSubpath()
    return path
  }

  // MARK: Particles / overlays
  //
  // One renderer for every particle kind: hashed per-index
  // placement, motion from local time (fall / rise / static
  // twinkle), shapes drawn into a single capped bitmap. Counts
  // scale with intensity and are hard-capped per kind; alpha
  // rides the envelope so overlays fade at the window edges.

  private static func particleOverlay(
    _ image: CIImage, _ f: Frame, style: String
  ) -> CIImage {
    if f.env <= 0.001 { return image.cropped(to: f.e) }
    var baseCount = 60
    var maxCount = 90
    // Cycles per second along y; positive falls, negative rises.
    var fallSpeed = 0.1
    var sway = 0.02
    var sizeLo = 0.01
    var sizeHi = 0.03
    var alphaBase = 0.8
    var palette: [(Double, Double, Double)] = [(1, 1, 1)]
    var screenBlend = false
    switch style {
    case "hearts":
      baseCount = 30; maxCount = 48; fallSpeed = -0.14; sway = 0.035
      sizeLo = 0.028; sizeHi = 0.065; alphaBase = 0.92
      palette = [(1, 0.25, 0.45), (1, 0.45, 0.65), (0.95, 0.2, 0.35), (1, 0.6, 0.75)]
    case "stars":
      baseCount = 64; maxCount = 96; fallSpeed = 0.008; sway = 0.004
      sizeLo = 0.008; sizeHi = 0.026; alphaBase = 0.95
      palette = [(1, 0.85, 0.35), (1, 0.95, 0.7), (1, 1, 1)]
      screenBlend = true
    case "confetti":
      baseCount = 84; maxCount = 120; fallSpeed = 0.22; sway = 0.03
      sizeLo = 0.012; sizeHi = 0.028; alphaBase = 0.95
      palette = [(1, 0.3, 0.4), (0.2, 0.8, 0.9), (1, 0.8, 0.2), (0.45, 0.9, 0.4), (0.7, 0.45, 1)]
    case "snow":
      baseCount = 110; maxCount = 150; fallSpeed = 0.09; sway = 0.025
      sizeLo = 0.004; sizeHi = 0.014; alphaBase = 0.9
      palette = [(1, 1, 1), (0.92, 0.96, 1)]
    case "rain":
      baseCount = 120; maxCount = 160; fallSpeed = 0.85; sway = 0
      sizeLo = 0.05; sizeHi = 0.11; alphaBase = 0.5
      palette = [(0.75, 0.85, 1), (0.9, 0.95, 1)]
    case "sparkles":
      baseCount = 52; maxCount = 80; fallSpeed = 0.015; sway = 0.006
      sizeLo = 0.012; sizeHi = 0.04; alphaBase = 0.95
      palette = [(1, 0.9, 0.5), (1, 1, 1), (0.75, 0.95, 1)]
      screenBlend = true
    case "bokeh":
      baseCount = 26; maxCount = 40; fallSpeed = -0.02; sway = 0.015
      sizeLo = 0.05; sizeHi = 0.14; alphaBase = 0.34
      palette = [(1, 0.75, 0.45), (1, 0.55, 0.65), (0.55, 0.8, 1), (1, 0.9, 0.65)]
      screenBlend = true
    case "embers":
      baseCount = 70; maxCount = 100; fallSpeed = -0.18; sway = 0.02
      sizeLo = 0.003; sizeHi = 0.01; alphaBase = 0.95
      palette = [(1, 0.45, 0.1), (1, 0.65, 0.2), (1, 0.85, 0.4)]
      screenBlend = true
    case "bubbles":
      baseCount = 36; maxCount = 56; fallSpeed = -0.1; sway = 0.02
      sizeLo = 0.014; sizeHi = 0.045; alphaBase = 0.75
      palette = [(0.8, 0.93, 1), (1, 1, 1), (0.75, 1, 0.95)]
    case "petals":
      baseCount = 48; maxCount = 72; fallSpeed = 0.12; sway = 0.045
      sizeLo = 0.016; sizeHi = 0.04; alphaBase = 0.9
      palette = [(1, 0.62, 0.75), (1, 0.78, 0.85), (0.98, 0.5, 0.65)]
    case "dust":
      baseCount = 90; maxCount = 130; fallSpeed = 0.02; sway = 0.012
      sizeLo = 0.002; sizeHi = 0.007; alphaBase = 0.4
      palette = [(1, 0.95, 0.85), (1, 1, 1)]
      screenBlend = true
    default:
      return image.cropped(to: f.e)
    }
    // Catalog count is a normalised density (0.6 default);
    // values > 1 are an absolute count. Intensity also scales
    // density, so the slider thins the field as it weakens it.
    let countParam = f.param("count", -1)
    let count: Int
    if countParam > 1 {
      count = Int(clamp(countParam, 0, Double(maxCount)))
    } else if countParam >= 0 {
      count = Int(clamp(
        Double(baseCount) * (0.15 + 1.35 * clamp01(countParam))
          * (0.45 + 0.55 * f.inten),
        0, Double(maxCount)))
    } else {
      count = Int(clamp(
        Double(baseCount) * (0.35 + 0.65 * f.inten),
        1, Double(maxCount)))
    }
    if count <= 0 { return image.cropped(to: f.e) }
    // Catalog size is normalised (0.5 neutral); > 1 is a raw
    // multiplier.
    let sizeParam = f.param("size", -1)
    let sizeScale = sizeParam < 0
      ? 1.0
      : (sizeParam > 1
        ? clamp(sizeParam, 0.25, 3)
        : 0.4 + 1.2 * clamp01(sizeParam))
    // Petals "sway" scales the sideways drift (0.5 = the
    // built-in amplitude); stars/sparkles "twinkle" is the
    // depth of the brightness pulse (0 = steady). Other kinds
    // keep their built-in behaviour (full twinkle depth).
    let swayScale = style == "petals"
      ? 0.15 + 1.7 * clamp01(f.param("sway", 0.5)) : 1.0
    let twinkleDepth = (style == "stars" || style == "sparkles")
      ? clamp01(f.param("twinkle", 0.5)) : 1.0
    let unit = CGFloat(f.unit)
    let overlay = shapeImage(f) { context in
      context.setLineCap(.round)
      for i in 0..<count {
        let h1 = f.hash(i, 1101)
        let h2 = f.hash(i, 1109)
        let h3 = f.hash(i, 1117)
        let h4 = f.hash(i, 1123)
        let speedI = fallSpeed * f.speed * (0.55 + 0.9 * h3)
        // yFrac 0 = bottom, 1 = top (CI y-up). Falling kinds
        // travel top -> bottom, rising kinds the reverse; the
        // fract() cycle wraps each particle independently.
        let cycle = fract(h2 + f.t * abs(speedI))
        let yFrac = speedI >= 0 ? 1 - cycle : cycle
        let swayX = sway * swayScale * sin(f.w * (0.35 + 0.4 * h4) + h1 * 6.28)
        let xFrac = fract(h1 + swayX + 1)
        let cx = f.e.minX + CGFloat(xFrac) * f.e.width
        let cy = f.e.minY + CGFloat(yFrac) * f.e.height
        // Fade particles at the top/bottom wrap so none pop.
        var alpha = alphaBase * f.env * (0.3 + 0.7 * f.gain)
        alpha *= smoothstep(0, 0.07, yFrac)
          * smoothstep(1, 0.93, yFrac)
        if style == "stars" || style == "sparkles"
          || style == "embers" || style == "dust" {
          let wave = 0.3 + 0.7 * pow(
            0.5 + 0.5 * sin(f.w * (0.7 + h4) + h2 * 6.28), 2)
          alpha *= (1 - twinkleDepth) + twinkleDepth * wave
        }
        if alpha <= 0.004 { continue }
        let size = unit * CGFloat(
          lerp(sizeLo, sizeHi, h4) * sizeScale)
        let color = palette[i % palette.count]
        let r = CGFloat(color.0)
        let g = CGFloat(color.1)
        let b = CGFloat(color.2)
        let a = CGFloat(clamp01(alpha * (0.55 + 0.45 * h3)))
        switch style {
        case "hearts":
          context.setFillColor(red: r, green: g, blue: b, alpha: a)
          context.addPath(heartPath(
            centre: CGPoint(x: cx, y: cy), size: size * 2))
          context.fillPath()
        case "stars":
          context.setFillColor(red: r, green: g, blue: b, alpha: a)
          context.addPath(starPath(
            centre: CGPoint(x: cx, y: cy), radius: size,
            rotation: h1 * 6.28 + f.t * 0.15 * f.dir))
          context.fillPath()
        case "sparkles":
          let pulse = (1 - twinkleDepth)
            + twinkleDepth
            * (0.55 + 0.45 * sin(f.w * (0.7 + h4) + h2 * 6.28))
          context.setFillColor(red: r, green: g, blue: b, alpha: a)
          context.addPath(sparklePath(
            centre: CGPoint(x: cx, y: cy),
            radius: size * CGFloat(max(0.15, pulse)),
            rotation: h1 * 3.14))
          context.fillPath()
        case "confetti", "petals":
          context.saveGState()
          context.translateBy(x: cx, y: cy)
          context.rotate(by: CGFloat(
            h1 * 6.28 + f.t * f.speed * (1.5 + 3 * h3) * f.dir))
          context.setFillColor(red: r, green: g, blue: b, alpha: a)
          if style == "confetti" {
            // Flutter: width oscillates as the piece tumbles.
            let flutter = CGFloat(
              abs(cos(f.w * (0.8 + h4) + h2 * 6.28)) * 0.85 + 0.15)
            context.fill(CGRect(
              x: -size * flutter, y: -size * 0.45,
              width: size * 2 * flutter, height: size * 0.9))
          } else {
            let petal = CGMutablePath()
            petal.move(to: CGPoint(x: 0, y: -size))
            petal.addQuadCurve(
              to: CGPoint(x: 0, y: size),
              control: CGPoint(x: size * 0.85, y: 0))
            petal.addQuadCurve(
              to: CGPoint(x: 0, y: -size),
              control: CGPoint(x: -size * 0.85, y: 0))
            petal.closeSubpath()
            context.addPath(petal)
            context.fillPath()
          }
          context.restoreGState()
        case "rain":
          let length = size * CGFloat(f.e.height) / max(1, unit)
          context.setStrokeColor(red: r, green: g, blue: b, alpha: a)
          context.setLineWidth(max(1, unit * 0.0022))
          context.move(to: CGPoint(x: cx, y: cy))
          context.addLine(to: CGPoint(
            x: cx + length * CGFloat(0.5 * clamp01(f.param("angle", 0.35))),
            y: cy + length))
          context.strokePath()
        case "bubbles":
          context.setStrokeColor(red: r, green: g, blue: b, alpha: a)
          context.setLineWidth(max(1, unit * 0.0028))
          context.strokeEllipse(in: CGRect(
            x: cx - size, y: cy - size,
            width: size * 2, height: size * 2))
          context.setFillColor(
            red: 1, green: 1, blue: 1, alpha: a * 0.8)
          context.fillEllipse(in: CGRect(
            x: cx - size * 0.45, y: cy + size * 0.3,
            width: size * 0.32, height: size * 0.32))
        case "bokeh":
          context.setFillColor(red: r, green: g, blue: b, alpha: a * 0.55)
          context.fillEllipse(in: CGRect(
            x: cx - size, y: cy - size,
            width: size * 2, height: size * 2))
          context.setStrokeColor(red: r, green: g, blue: b, alpha: a)
          context.setLineWidth(max(1, unit * 0.004))
          context.strokeEllipse(in: CGRect(
            x: cx - size, y: cy - size,
            width: size * 2, height: size * 2))
        default:
          // snow, embers, dust: soft dots.
          context.setFillColor(red: r, green: g, blue: b, alpha: a)
          context.fillEllipse(in: CGRect(
            x: cx - size, y: cy - size,
            width: size * 2, height: size * 2))
        }
      }
    }
    guard var overlay else { return image.cropped(to: f.e) }
    if style == "bokeh" {
      overlay = blur(overlay, radius: f.unit * 0.008, f)
    }
    if screenBlend {
      return screen(overlay, over: image, alpha: 1, f)
    }
    return overlay.composited(over: image).cropped(to: f.e)
  }

  /// Radial speed lines bursting from the centre, length and
  /// alpha pulsing per line. Centre stays clear.
  private static func speedLines(_ image: CIImage, _ f: Frame) -> CIImage {
    if f.env <= 0.001 { return image.cropped(to: f.e) }
    let countParam = f.param("count", -1)
    let count = countParam > 1
      ? Int(clamp(countParam, 0, 120))
      : Int(clamp(72 * (0.35 + 0.65 * f.inten), 8, 120))
    // Mode 1 (horizontal): streaks race sideways across the
    // frame instead of bursting from the centre.
    if f.optionIndex("mode", 2) == 1 {
      let streaks = shapeImage(f) { context in
        context.setLineCap(.round)
        for i in 0..<count {
          let h1 = f.hash(i, 1319)
          let h2 = f.hash(i, 1327)
          let y = f.e.minY + CGFloat(h1) * f.e.height
          let travel = fract(h2 + f.t * f.speed * 0.45)
          let cx = f.e.minX + CGFloat(travel) * f.e.width
          let half = CGFloat(
            f.unit * (0.16 + 0.3 * h1) * f.knob("length"))
          let alpha = (0.2 + 0.7 * h2) * f.amp
          context.setStrokeColor(
            red: 1, green: 1, blue: 1,
            alpha: CGFloat(clamp01(alpha)))
          context.setLineWidth(
            max(1, CGFloat(f.unit * 0.0035 * (0.6 + h2))))
          context.move(to: CGPoint(x: cx - half, y: y))
          context.addLine(to: CGPoint(x: cx + half, y: y))
          context.strokePath()
        }
      }
      guard let streaks else { return image.cropped(to: f.e) }
      return screen(streaks, over: image, alpha: 1, f)
    }
    let diag = Double(hypot(f.e.width, f.e.height))
    let lines = shapeImage(f) { context in
      context.setLineCap(.round)
      for i in 0..<count {
        let h1 = f.hash(i, 1301)
        let h2 = f.hash(i, 1309)
        let angle = Double(i) / Double(max(1, count)) * 2 * Double.pi
          + (h1 - 0.5) * 0.12 + f.t * 0.04 * f.dir
        let pulse = 0.8 + 0.35 * sin(f.w * 1.4 + h2 * 6.28)
        let r0 = f.unit * (0.3 + 0.2 * h1)
        let r1 = diag * 0.62 * (0.65 + 0.5 * h2) * pulse * f.knob("length")
        if r1 <= r0 { continue }
        let alpha = (0.2 + 0.7 * h2) * f.amp
        context.setStrokeColor(
          red: 1, green: 1, blue: 1, alpha: CGFloat(clamp01(alpha)))
        context.setLineWidth(
          max(1, CGFloat(f.unit * 0.0035 * (0.6 + h1))))
        context.move(to: CGPoint(
          x: f.e.midX + CGFloat(cos(angle) * r0),
          y: f.e.midY + CGFloat(sin(angle) * r0)))
        context.addLine(to: CGPoint(
          x: f.e.midX + CGFloat(cos(angle) * r1),
          y: f.e.midY + CGFloat(sin(angle) * r1)))
        context.strokePath()
      }
    }
    guard let lines else { return image.cropped(to: f.e) }
    return screen(lines, over: image, alpha: 1, f)
  }

  /// Warm diagonal leak sweeping across the window with a
  /// cooler counter-leak — sustained version of the transition.
  private static func lightLeak(_ image: CIImage, _ f: Frame) -> CIImage {
    let sweep = f.e.minX + f.e.width * CGFloat(-0.35 + 1.7 * f.p)
    // Warmth knob: cooler (more green/blue) to hotter orange.
    let warmth = clamp01(f.param("warmth", 0.6))
    let leakGreen = CGFloat(0.85 - 0.45 * warmth)
    let leakBlue = CGFloat(0.55 - 0.45 * warmth)
    let leak = linear(
      CGPoint(x: sweep - f.e.width * 0.45, y: f.e.maxY),
      CGPoint(x: sweep + f.e.width * 0.45, y: f.e.minY),
      CIColor(red: 1, green: leakGreen, blue: leakBlue, alpha: 0),
      CIColor(red: 1, green: leakGreen, blue: leakBlue, alpha: 1), f)
    var result = screen(leak, over: image, alpha: 0.8 * f.amp, f)
    let counter = radial(
      centre: CGPoint(x: f.e.maxX, y: f.e.maxY), radius0: 0,
      radius1: max(f.e.width, f.e.height) * 0.8,
      color0: CIColor(red: 0.85, green: 0.25, blue: 0.55, alpha: 1),
      color1: CIColor(red: 0.85, green: 0.25, blue: 0.55, alpha: 0), f)
    result = screen(counter, over: result, alpha: 0.38 * f.amp, f)
    result = filter("CIExposureAdjust", result, [
      ("inputEV", NSNumber(value: 0.3 * f.amp))
    ]) ?? result
    return result.cropped(to: f.e)
  }

  // MARK: Motion

  /// Hard sustained camera shake for the whole window.
  /// "roll" scales the rotational component.
  private static func shake(_ image: CIImage, _ f: Frame) -> CIImage {
    if f.amp <= 0.003 { return image.cropped(to: f.e) }
    let step = f.step(24)
    let ampPx = f.unit * 0.04 * f.amp
    return place(
      image, f, scaleX: 1.1 + 0.08 * f.amp,
      rotate: (f.hash(step, 201) - 0.5) * 0.06 * f.amp
        * f.knob("roll"),
      dx: CGFloat((f.hash(step, 211) * 2 - 1) * ampPx),
      dy: CGFloat((f.hash(step, 223) * 2 - 1) * ampPx))
  }

  /// Rhythmic shake: bursts that snap back between hits.
  /// "repeats" (2...8) is the hit count across the window;
  /// without it the hits run at ~1.2Hz.
  private static func repeatShake(_ image: CIImage, _ f: Frame) -> CIImage {
    let repeats = f.param("repeats", -1)
    let burstPhase = repeats > 0
      ? clamp(repeats, 2, 8) * f.p
      : f.t * f.speed * 1.2
    let swell = 0.2 + 0.8 * pow(abs(sin(Double.pi * burstPhase)), 1.5)
    let amount = f.amp * swell
    if amount <= 0.003 { return image.cropped(to: f.e) }
    let step = f.step(18)
    let ampPx = f.unit * 0.032 * amount
    return place(
      image, f, scaleX: 1.1 + 0.06 * amount,
      rotate: (f.hash(step, 231) - 0.5) * 0.04 * amount,
      dx: CGFloat((f.hash(step, 239) * 2 - 1) * ampPx),
      dy: CGFloat((f.hash(step, 241) * 2 - 1) * ampPx))
  }

  /// Small, fast, constant positional jitter (finer than shake).
  private static func jitter(_ image: CIImage, _ f: Frame) -> CIImage {
    if f.amp <= 0.003 { return image.cropped(to: f.e) }
    let step = f.step(30)
    let ampPx = f.unit * 0.009 * f.amp
    return place(
      image, f, scaleX: 1.04,
      rotate: (f.hash(step, 251) - 0.5) * 0.012 * f.amp,
      dx: CGFloat((f.hash(step, 257) * 2 - 1) * ampPx),
      dy: CGFloat((f.hash(step, 263) * 2 - 1) * ampPx))
  }

  /// Rhythmic zoom pulses that return to rest between beats.
  private static func zoomPulse(_ image: CIImage, _ f: Frame) -> CIImage {
    let pulse = 0.5 - 0.5 * cos(f.w * 1.3)
    let placed = place(image, f, scaleX: 1 + 0.16 * f.amp * pulse)
    return controls(
      placed, brightness: 0.03 * f.amp * pulse).cropped(to: f.e)
  }

  /// Punch-in that settles back, over and over (~0.9Hz).
  /// "snap" sharpens the settle.
  private static func zoomPunch(_ image: CIImage, _ f: Frame) -> CIImage {
    let phase = fract(f.t * f.speed * 0.9)
    let snap = clamp01(f.param("snap", 0.8))
    let decay = exp(-(1.6 + 3.2 * snap) * phase)
    let amount = f.amp * decay
    if amount <= 0.003 { return image.cropped(to: f.e) }
    var result = place(image, f, scaleX: 1 + 0.38 * amount)
    result = filter("CIZoomBlur", result.clampedToExtent(), [
      ("inputCenter", f.centreVec),
      ("inputAmount", NSNumber(value: f.unit * 0.045 * amount)),
    ])?.cropped(to: f.e) ?? result
    return screen(
      solid(CIColor(red: 1, green: 1, blue: 1), f.e),
      over: result, alpha: 0.18 * amount, f)
  }

  /// Breathing scale pulse.
  private static func pulse(_ image: CIImage, _ f: Frame) -> CIImage {
    let phase = 0.5 - 0.5 * cos(f.w * 0.9)
    let placed = place(image, f, scaleX: 1 + 0.07 * f.amp * phase)
    return controls(
      placed, saturation: 1 + 0.12 * f.amp * phase,
      brightness: 0.02 * f.amp * phase).cropped(to: f.e)
  }

  /// Double-thump heartbeat scale with a faint red bloom.
  private static func heartbeat(_ image: CIImage, _ f: Frame) -> CIImage {
    let phase = fract(f.t * f.speed * (0.6 + clamp01(f.param("rate", 0.5))))
    func thump(_ centre: Double, _ width: Double) -> Double {
      let d = (phase - centre) / width
      return exp(-d * d)
    }
    let beat = thump(0.12, 0.06) + 0.6 * thump(0.32, 0.05)
    var result = place(image, f, scaleX: 1 + 0.09 * f.amp * beat)
    let bloom = radial(
      centre: f.centre, radius0: 0,
      radius1: max(f.e.width, f.e.height) * 0.7,
      color0: CIColor(red: 0.9, green: 0.15, blue: 0.2, alpha: 1),
      color1: CIColor(red: 0.9, green: 0.15, blue: 0.2, alpha: 0), f)
    result = screen(bloom, over: result, alpha: 0.1 * f.amp * beat, f)
    return result
  }

  /// Vertical bounce with squash on each landing.
  private static func bounce(_ image: CIImage, _ f: Frame) -> CIImage {
    let phase = Double.pi * f.t * f.speed * 1.8
    let hop = abs(sin(phase))
    let land = pow(abs(cos(phase)), 8)
    return place(
      image, f,
      scaleX: 1.1 * (1 + 0.04 * f.amp * land),
      scaleY: 1.1 * (1 - 0.06 * f.amp * land),
      dy: CGFloat(hop * f.unit * 0.07 * f.amp * f.knob("height")))
  }

  /// Pendulum swing about the top-centre pivot.
  private static func swing(_ image: CIImage, _ f: Frame) -> CIImage {
    place(
      image, f, scaleX: 1.12,
      rotate: 0.12 * f.amp * f.knob("angle") * sin(f.w * 0.55) * f.dir,
      pivot: CGPoint(x: f.e.midX, y: f.e.maxY))
  }

  /// Slow buoyant drift: rise, sway, slight roll.
  private static func floatDrift(_ image: CIImage, _ f: Frame) -> CIImage {
    place(
      image, f, scaleX: 1.08,
      rotate: 0.02 * f.amp * sin(f.w * 0.3),
      dx: CGFloat(cos(f.w * 0.27) * f.unit * 0.02 * f.amp * f.knob("drift")),
      dy: CGFloat(sin(f.w * 0.35) * f.unit * 0.03 * f.amp * f.knob("drift")))
  }

  /// Jelly wobble: shear + anisotropic scale, out of phase.
  private static func wobble(_ image: CIImage, _ f: Frame) -> CIImage {
    place(
      image, f,
      scaleX: 1.06 * (1 + 0.02 * f.amp * cos(f.w * 1.2)),
      scaleY: 1.06 * (1 + 0.035 * f.amp * sin(f.w * 1.2 + Double.pi / 2)),
      rotate: 0.015 * f.amp * sin(f.w * 0.9),
      shearX: 0.07 * f.amp * sin(f.w * 1.2))
  }

  /// Whole turns across the window (integer count, so the
  /// window ends exactly on a clean frame). Cover zoom rides
  /// the envelope; clamped edges smear at the corners rather
  /// than revealing transparency.
  private static func spinLoop(_ image: CIImage, _ f: Frame) -> CIImage {
    let turns = max(
      1, (f.duration * 0.4 * f.speed * (0.5 + 0.5 * f.inten)).rounded())
    return place(
      image, f, scaleX: 1 + 0.55 * f.amp,
      rotate: -f.dir * 2 * Double.pi * turns * f.p)
  }

  /// Slow zoom + pan across the window (progress kind: holds
  /// its final framing after the window). Direction -1 zooms
  /// out instead of in.
  private static func kenBurns(_ image: CIImage, _ f: Frame) -> CIImage {
    let q = smooth01(f.p)
    let zoom = (0.1 + 0.28 * f.gain) * f.knob("zoom")
    let scale = f.dir > 0 ? 1 + zoom * q : 1 + zoom * (1 - q)
    return place(
      image, f, scaleX: scale,
      dx: CGFloat((q - 0.5) * Double(f.e.width) * 0.07 * f.gain * f.dir),
      dy: CGFloat((q - 0.5) * Double(f.e.height) * 0.04 * f.gain))
  }

  /// Fast lateral whip pan with directional motion blur.
  /// "angle" rotates the whip axis (default horizontal).
  private static func whipMove(_ image: CIImage, _ f: Frame) -> CIImage {
    let angleParam = f.param("angle", 0)
    let angle = abs(angleParam) > 1 ? angleParam : 0
    let travel = sin(f.w * 1.1) * f.unit * 0.22 * f.amp * f.knob("distance")
    var result = place(
      image, f, scaleX: 1 + 0.3 * f.amp,
      dx: CGFloat(cos(angle) * travel),
      dy: CGFloat(sin(angle) * travel))
    let blurRadius = f.unit * 0.05 * f.amp * f.knob("blur") * abs(cos(f.w * 1.1))
    if blurRadius > 0.5 {
      result = filter("CIMotionBlur", result.clampedToExtent(), [
        ("inputRadius", NSNumber(value: blurRadius)),
        ("inputAngle", NSNumber(value: angle)),
      ])?.cropped(to: f.e) ?? result
    }
    return result
  }

  // MARK: Glitch / signal

  private static func rgbSplitEffect(_ image: CIImage, _ f: Frame) -> CIImage {
    let breathe = 0.75 + 0.25 * sin(f.w * 1.5)
    // Axis rides "vertical": 0 horizontal, 1 vertical,
    // 0.5 diagonal (equal split on both axes).
    let axis = f.param("vertical", 0)
    let xFactor = axis > 0.75 ? 0.2 : (axis > 0.25 ? 0.75 : 1.0)
    let yFactor = axis > 0.75 ? 1.0 : (axis > 0.25 ? 0.75 : 0.2)
    let base = f.unit * 0.02 * f.amp * f.knob("offset")
    return rgbSplit(
      image, f,
      dx: CGFloat(base * xFactor * breathe),
      dy: CGFloat(base * yFactor * breathe))
  }

  /// Chromatic aberration approximation: red / blue channels
  /// scaled oppositely about the centre, green anchored, so
  /// fringing grows toward the edges like a real lens.
  private static func chromatic(_ image: CIImage, _ f: Frame) -> CIImage {
    if f.amp <= 0.003 { return image.cropped(to: f.e) }
    // "falloff" concentrates the fringe toward the edges:
    // 0 fringes almost everywhere, 1 only the outer corners
    // (and stronger there). A radial mask blends the fringed
    // copy over the clean centre.
    let falloff = clamp01(f.param("falloff", 0.5))
    let spread = 0.7 + 0.6 * falloff
    let base = image.clampedToExtent()
    let r = place(
      channel(base, 0), f,
      scaleX: 1 + 0.018 * spread * f.amp * f.knob("offset"))
    let g = channel(base, 1).cropped(to: f.e)
    let b = place(
      channel(base, 2), f,
      scaleX: 1 - 0.012 * spread * f.amp * f.knob("offset"))
    let rg = filter("CIAdditionCompositing", r, [
      ("inputBackgroundImage", g)
    ]) ?? g
    let rgb = filter("CIAdditionCompositing", rg, [
      ("inputBackgroundImage", b)
    ]) ?? rg
    let maxRadius = CGFloat(hypot(f.e.width, f.e.height)) / 2
    let mask = radial(
      centre: f.centre,
      radius0: maxRadius * CGFloat(0.8 * falloff),
      radius1: maxRadius * CGFloat(0.45 + 0.55 * falloff),
      color0: CIColor(red: 0, green: 0, blue: 0),
      color1: CIColor(red: 1, green: 1, blue: 1), f)
    let blended = filter("CIBlendWithMask", rgb.cropped(to: f.e), [
      ("inputBackgroundImage", image.cropped(to: f.e)),
      ("inputMaskImage", mask),
    ]) ?? rgb
    return blended.cropped(to: f.e)
  }

  private static func glitchBlocks(_ image: CIImage, _ f: Frame) -> CIImage {
    glitchSlices(image, f, amount: min(1, f.amp * 1.3))
  }

  /// VHS: desaturation, horizontal smear, RGB fringe,
  /// scanlines, a travelling noise tracking bar, frame jitter.
  private static func vhs(_ image: CIImage, _ f: Frame) -> CIImage {
    let step = f.step(12)
    let flicker = (f.hash(step, 301) - 0.5) * 0.05 * f.amp
    var result = controls(
      image, saturation: 1 - 0.45 * f.amp,
      brightness: flicker, contrast: 1 + 0.08 * f.amp)
    result = place(
      result, f, scaleX: 1.03,
      dy: CGFloat((f.hash(step, 307) - 0.5) * f.unit * 0.012 * f.amp))
    result = filter("CIMotionBlur", result.clampedToExtent(), [
      ("inputRadius", NSNumber(value: f.unit * 0.006 * f.amp)),
      ("inputAngle", NSNumber(value: 0)),
    ])?.cropped(to: f.e) ?? result
    result = rgbSplit(
      result, f,
      dx: CGFloat(f.unit * 0.008 * f.amp * f.knob("bleed")), dy: 0)
    result = scanlineOverlay(result, f, alpha: 0.55 * f.amp)
    // Tracking bar: a strip of tile noise travelling down the
    // frame, step-hashed so it is deterministic per frame.
    let barH = f.e.height * 0.06
    let barY = f.e.minY
      + f.e.height * CGFloat(fract(1 - f.t * 0.22 * f.speed))
      - barH / 2
    let strip = noise(f, step: step, salt: 311, color: true)
      .cropped(to: CGRect(
        x: f.e.minX, y: barY, width: f.e.width, height: barH))
    result = screen(
      strip, over: result,
      alpha: 0.5 * f.amp * f.knob("tracking") * f.knob("noise"), f)
    return result
  }

  private static func scanlines(_ image: CIImage, _ f: Frame) -> CIImage {
    let graded = controls(
      image, brightness: -0.03 * f.amp, contrast: 1 + 0.05 * f.amp)
    return scanlineOverlay(
      graded, f, alpha: f.amp * f.knob("darkness"),
      density: clamp01(f.param("density", 0.5)))
  }

  /// Datamosh approximation (no motion vectors / history):
  /// blocky pixelate, horizontal smear, step-quantised hue
  /// jumps and displaced slices, mixed over the clean frame.
  private static func datamosh(_ image: CIImage, _ f: Frame) -> CIImage {
    if f.amp <= 0.003 { return image.cropped(to: f.e) }
    var effected = filter("CIPixellate", image.clampedToExtent(), [
      ("inputCenter", f.centreVec),
      ("inputScale", NSNumber(value: max(1, f.unit * 0.018 * f.amp))),
    ])?.cropped(to: f.e) ?? image
    effected = filter("CIMotionBlur", effected.clampedToExtent(), [
      ("inputRadius", NSNumber(value: f.unit * 0.035 * f.amp * f.knob("smear"))),
      ("inputAngle", NSNumber(value: 0)),
    ])?.cropped(to: f.e) ?? effected
    let hueJump = (f.hash(f.step(4), 401) - 0.5) * 1.2 * f.amp
    effected = filter("CIHueAdjust", effected, [
      ("inputAngle", NSNumber(value: hueJump))
    ]) ?? effected
    effected = glitchSlices(effected, f, amount: 0.7 * f.amp, hz: 6)
    return mix(image, effected, min(1, f.amp * 1.4), f)
  }

  /// Vertical signal roll: the frame wraps around with a dark
  /// seam bar. Integer roll count, so the window ends clean.
  private static func signalRoll(_ image: CIImage, _ f: Frame) -> CIImage {
    let rolls = max(
      1, (f.duration * 0.45 * f.speed * (0.5 + 0.5 * f.inten)).rounded())
    let offset = CGFloat(fract(f.p * rolls)) * f.e.height
    let black = solid(CIColor(red: 0, green: 0, blue: 0), f.e)
    let base = image.cropped(to: f.e)
    var result = base
      .transformed(by: CGAffineTransform(translationX: 0, y: offset))
      .composited(over: black)
    result = base
      .transformed(by: CGAffineTransform(
        translationX: 0, y: offset - f.e.height))
      .composited(over: result)
      .cropped(to: f.e)
    result = rgbSplit(
      result, f, dx: CGFloat(f.unit * 0.006 * f.amp), dy: 0)
    // Dark seam bar riding the wrap point.
    let seamY = f.e.minY + offset
    let bar = linear(
      CGPoint(x: f.e.midX, y: seamY - f.e.height * 0.05),
      CGPoint(x: f.e.midX, y: seamY + f.e.height * 0.05),
      CIColor(red: 0, green: 0, blue: 0, alpha: 0),
      CIColor(red: 0, green: 0, blue: 0, alpha: 1), f)
    result = faded(bar, 0.55 * f.env * f.knob("tear")).composited(over: result)
    return result.cropped(to: f.e)
  }

  /// Alternating white / black flash frames. Frequency is
  /// capped (photosafety, as in the transition strobe).
  private static func strobe(_ image: CIImage, _ f: Frame) -> CIImage {
    // Catalog "rate" is normalised; "frequency" (Hz) wins if set.
    let hz = min(10, f.param(
      "frequency", (2 + 8 * clamp01(f.param("rate", 0.6))) * f.speed))
    let phase = fract(f.t * hz)
    if phase >= 0.5 { return image.cropped(to: f.e) }
    let cycle = Int(floor(f.t * hz).truncatingRemainder(dividingBy: 2))
    let flashColor = cycle == 0
      ? CIColor(red: 1, green: 1, blue: 1)
      : CIColor(red: 0, green: 0, blue: 0)
    return mix(
      image, solid(flashColor, f.e),
      0.92 * f.amp * f.knob("darkness"), f)
  }

  /// Colour-negative on alternating beats.
  private static func negativeStrobe(_ image: CIImage, _ f: Frame) -> CIImage {
    let hz = min(8, f.param(
      "frequency", (1.5 + 5.5 * clamp01(f.param("rate", 0.6))) * f.speed))
    if fract(f.t * hz) >= 0.5 { return image.cropped(to: f.e) }
    let inverted = filter("CIColorInvert", image) ?? image
    return mix(image, inverted, structMix(f), f)
  }

  /// Soft periodic flash pulse. "color" index: 0 white,
  /// 1 warm (amber screen, gentler exposure lift), 2 black
  /// (a dark pulse — exposure pulled down and black mixed
  /// over, since screening black would do nothing).
  private static func flashPulse(_ image: CIImage, _ f: Frame) -> CIImage {
    let pulse = pow(0.5 + 0.5 * sin(f.w * 0.8 - Double.pi / 2), 8)
    switch f.optionIndex("color", 3) {
    case 2:
      let darkened = filter("CIExposureAdjust", image, [
        ("inputEV", NSNumber(value: -0.6 * f.amp * pulse))
      ]) ?? image
      return mix(
        darkened, solid(CIColor(red: 0, green: 0, blue: 0), f.e),
        0.65 * f.amp * pulse, f)
    case 1:
      var result = filter("CIExposureAdjust", image, [
        ("inputEV", NSNumber(value: 0.35 * f.amp * pulse))
      ]) ?? image
      result = screen(
        solid(CIColor(red: 1, green: 0.72, blue: 0.38), f.e),
        over: result, alpha: 0.65 * f.amp * pulse, f)
      return result
    default:
      var result = filter("CIExposureAdjust", image, [
        ("inputEV", NSNumber(value: 0.6 * f.amp * pulse))
      ]) ?? image
      result = screen(
        solid(CIColor(red: 1, green: 1, blue: 1), f.e),
        over: result, alpha: 0.65 * f.amp * pulse, f)
      return result
    }
  }

  // MARK: Grade

  /// Animated film grain from a small noise tile, overlay
  /// blended so it darkens and lightens like real grain.
  private static func filmGrain(_ image: CIImage, _ f: Frame) -> CIImage {
    let grain = noise(f, step: f.step(24), salt: 501, color: false)
    return blendMix(
      "CIOverlayBlendMode", top: grain, over: image,
      alpha: 0.34 * f.amp * f.knob("size"), f)
  }

  private static func vignette(_ image: CIImage, _ f: Frame) -> CIImage {
    // Softness knob widens the falloff radius.
    let result = filter("CIVignette", image, [
      ("inputRadius", NSNumber(
        value: Double(max(f.e.width, f.e.height))
          * (0.45 + 0.55 * clamp01(f.param("softness", 0.6))))),
      ("inputIntensity", NSNumber(value: 1.8 * f.amp)),
    ]) ?? image
    return result.cropped(to: f.e)
  }

  /// Bloom: blurred, saturated copy screened over the frame.
  private static func glow(_ image: CIImage, _ f: Frame) -> CIImage {
    let blurred = blur(
      controls(image, saturation: 1.3),
      radius: f.unit * 0.018 * (0.4 + f.gain) * f.knob("radius"), f)
    return screen(blurred, over: image, alpha: 0.75 * f.amp, f)
  }

  /// Dreamy soft-focus: partial blur mix plus a bright bloom.
  private static func dreamyBlur(_ image: CIImage, _ f: Frame) -> CIImage {
    let soft = controls(
      image, saturation: 1.12, brightness: 0.04 * f.amp)
    let blurred = blur(
      soft, radius: f.unit * 0.014 * (0.4 + f.gain), f)
    var result = mix(image, blurred, 0.55 * f.amp, f)
    result = screen(
      blurred, over: result, alpha: 0.35 * f.amp * f.knob("glow"), f)
    return result
  }

  /// Thermal false colour via a luminance palette map.
  /// "palette" index: 0 iron (black -> purple -> red ->
  /// orange -> white-hot), 1 rainbow (blue -> cyan -> green
  /// -> yellow -> red), 2 arctic (navy -> ice blue -> white).
  /// "contrast" (0.5 neutral) steepens the luminance ramp.
  private static func thermal(_ image: CIImage, _ f: Frame) -> CIImage {
    let stops: [(Double, Double, Double, Double)]
    switch f.optionIndex("palette", 3) {
    case 1:
      stops = [
        (0, 0.02, 0, 0.35),
        (0.25, 0, 0.35, 1),
        (0.45, 0, 0.9, 0.75),
        (0.65, 0.2, 0.95, 0.2),
        (0.82, 1, 0.85, 0),
        (0.93, 1, 0.2, 0),
        (1, 1, 1, 0.92),
      ]
    case 2:
      stops = [
        (0, 0.01, 0.03, 0.12),
        (0.3, 0, 0.2, 0.55),
        (0.55, 0, 0.55, 0.85),
        (0.8, 0.35, 0.85, 1),
        (1, 0.95, 1, 1),
      ]
    default:
      stops = [
        (0, 0, 0, 0),
        (0.25, 0.25, 0, 0.45),
        (0.5, 0.75, 0.1, 0.05),
        (0.75, 1, 0.55, 0),
        (0.9, 1, 0.85, 0.25),
        (1, 1, 1, 0.95),
      ]
    }
    let mapped = paletteMapped(
      image, f, stops: stops,
      contrast: 0.7 + 0.76 * clamp01(f.param("contrast", 0.5)))
    return mix(image, mapped, structMix(f), f)
  }

  private static func negative(_ image: CIImage, _ f: Frame) -> CIImage {
    let inverted = filter("CIColorInvert", image) ?? image
    return mix(image, inverted, structMix(f), f)
  }

  private static func posterize(_ image: CIImage, _ f: Frame) -> CIImage {
    // Catalog "levels" is a real 2...12 range and wins when set.
    let levelsParam = f.param("levels", -1)
    let levels = levelsParam > 0
      ? clamp(levelsParam, 2, 12)
      : max(4, 20 - 16 * min(1, f.amp * 1.5))
    let graded = controls(image, saturation: 1 + 0.15 * f.amp)
    let result = filter("CIColorPosterize", graded, [
      ("inputLevels", NSNumber(value: levels))
    ]) ?? graded
    return mix(image, result, f.env, f)
  }

  /// CMYK halftone dots. "angle" sets the screen angle.
  private static func halftone(_ image: CIImage, _ f: Frame) -> CIImage {
    let graded = controls(
      image, saturation: 1.2,
      contrast: 1.05 * f.knob("contrast"))
    let dots = filter("CICMYKHalftone", graded.clampedToExtent(), [
      ("inputCenter", f.centreVec),
      ("inputWidth", NSNumber(
        value: max(2, f.unit * (0.006 + 0.014 * f.amp)
          * f.knob("dotSize")))),
      ("inputAngle", NSNumber(value: f.param("angle", 0.42))),
      ("inputSharpness", NSNumber(value: 0.65)),
      ("inputGCR", NSNumber(value: 0.4)),
      ("inputUCR", NSNumber(value: 0.2)),
    ])?.cropped(to: f.e) ?? graded
    return mix(image, dots, structMix(f), f)
  }

  /// Two-tone false colour. Catalog shadowHue / highlightHue
  /// are normalised hue turns (defaults: deep teal shadows,
  /// warm cream highlights).
  private static func duotone(_ image: CIImage, _ f: Frame) -> CIImage {
    let graded = controls(image, contrast: f.knob("contrast"))
    let shadow = hueColor(
      turns: f.param("shadowHue", 0.55), saturation: 0.85, value: 0.28)
    let highlight = hueColor(
      turns: f.param("highlightHue", 0.08), saturation: 0.42, value: 1)
    let mapped = filter("CIFalseColor", graded, [
      ("inputColor0", shadow),
      ("inputColor1", highlight),
    ]) ?? graded
    return mix(image, mapped, structMix(f), f)
  }

  /// HSV -> CIColor, hue in turns (0...1 wraps).
  private static func hueColor(
    turns: Double, saturation: Double, value: Double
  ) -> CIColor {
    let h = fract(turns) * 6
    let sector = Int(floor(h)) % 6
    let frac = h - floor(h)
    let p = value * (1 - saturation)
    let q = value * (1 - saturation * frac)
    let t = value * (1 - saturation * (1 - frac))
    let rgb: (Double, Double, Double)
    switch sector {
    case 0: rgb = (value, t, p)
    case 1: rgb = (q, value, p)
    case 2: rgb = (p, value, t)
    case 3: rgb = (p, q, value)
    case 4: rgb = (t, p, value)
    default: rgb = (value, p, q)
    }
    return CIColor(
      red: CGFloat(rgb.0), green: CGFloat(rgb.1),
      blue: CGFloat(rgb.2))
  }

  /// Full hue rotations across the window (integer cycle
  /// count, so the window ends on the original colours).
  private static func hueCycle(_ image: CIImage, _ f: Frame) -> CIImage {
    let cycles = max(
      1, (f.duration * 0.3 * f.speed * (0.5 + 0.5 * f.inten)).rounded())
    // Range knob: fraction of a full spectrum sweep per cycle.
    let range = clamp01(f.param("range", 1))
    let angle = f.dir * 2 * Double.pi * cycles * f.p * range
      + f.param("hue", 0)
    var result = filter("CIHueAdjust", image, [
      ("inputAngle", NSNumber(value: angle))
    ]) ?? image
    result = controls(result, saturation: 1 + 0.2 * f.amp)
    return mix(image, result, f.env, f)
  }

  /// Solarize: V-shaped tone curve (bright folds back to dark).
  private static func solarize(_ image: CIImage, _ f: Frame) -> CIImage {
    // Threshold knob moves the fold point of the V curve.
    let threshold = clamp(f.param("threshold", 0.5), 0.15, 0.85)
    let curved = filter("CIToneCurve", image, [
      ("inputPoint0", CIVector(x: 0, y: 0)),
      ("inputPoint1", CIVector(
        x: CGFloat(threshold / 2), y: 0.5)),
      ("inputPoint2", CIVector(x: CGFloat(threshold), y: 1)),
      ("inputPoint3", CIVector(
        x: CGFloat((1 + threshold) / 2), y: 0.5)),
      ("inputPoint4", CIVector(x: 1, y: 0)),
    ]) ?? image
    let graded = controls(curved, saturation: 1 + 0.3 * f.amp)
    return mix(image, graded, structMix(f), f)
  }

  /// X-ray: inverted, desaturated, blue-tinted, hard contrast.
  private static func xray(_ image: CIImage, _ f: Frame) -> CIImage {
    let inverted = filter("CIColorInvert", image) ?? image
    let mono = controls(
      inverted, saturation: 0, brightness: 0.02,
      contrast: 1.25 * f.knob("contrast"))
    let tinted = filter("CIColorMatrix", mono, [
      ("inputRVector", CIVector(x: 0.72, y: 0, z: 0, w: 0)),
      ("inputGVector", CIVector(x: 0, y: 0.88, z: 0, w: 0)),
      ("inputBVector", CIVector(x: 0, y: 0, z: 1.08, w: 0)),
      ("inputAVector", CIVector(x: 0, y: 0, z: 0, w: 1)),
    ]) ?? mono
    return mix(image, tinted, structMix(f), f)
  }

  // MARK: Distortion

  private static func distortion(
    _ name: String, _ image: CIImage, _ f: Frame,
    radius: Double, extra: [(String, Any)]
  ) -> CIImage {
    var params: [(String, Any)] = [
      ("inputCenter", f.centreVec),
      ("inputRadius", NSNumber(value: max(1, radius))),
    ]
    params.append(contentsOf: extra)
    return filter(name, image.clampedToExtent(), params)?
      .cropped(to: f.e) ?? image.cropped(to: f.e)
  }

  /// Fisheye approximation: large-radius bump (Core Image has
  /// no fisheye filter) plus a slight cover zoom.
  private static func fisheye(_ image: CIImage, _ f: Frame) -> CIImage {
    let warped = distortion(
      "CIBumpDistortion", image, f,
      radius: Double(max(f.e.width, f.e.height)) * 0.62,
      extra: [("inputScale", NSNumber(value: 0.85 * f.amp))])
    return place(warped, f, scaleX: 1 + 0.06 * f.amp)
  }

  /// Centre bulge. "radius" is a fraction of the short edge.
  private static func bulge(_ image: CIImage, _ f: Frame) -> CIImage {
    let radius = clamp(f.param("radius", 0.55), 0.15, 1.2) * f.unit
    return distortion(
      "CIBumpDistortion", image, f, radius: radius,
      extra: [("inputScale", NSNumber(value: 0.7 * f.amp))])
  }

  private static func pinch(_ image: CIImage, _ f: Frame) -> CIImage {
    let radius = clamp(f.param("radius", 0.62), 0.15, 1.2) * f.unit
    return distortion(
      "CIPinchDistortion", image, f, radius: radius,
      extra: [("inputScale", NSNumber(value: 0.75 * f.amp))])
  }

  private static func swirl(_ image: CIImage, _ f: Frame) -> CIImage {
    let angle = f.dir * 2.4 * f.amp
      * (0.85 + 0.15 * sin(f.w * 0.35)) + f.param("angle", 0)
    return distortion(
      "CITwirlDistortion", image, f,
      radius: f.unit * clamp(f.param("radius", 0.6), 0.15, 1.2) * 1.3,
      extra: [("inputAngle", NSNumber(value: angle))])
  }

  /// Wave: displacement by a drawn sine-band field (red varies
  /// with y and time, green neutral, so displacement is
  /// horizontal and travels vertically). The field bitmap is
  /// capped at 320px — displacement does not need full res.
  private static func wave(_ image: CIImage, _ f: Frame) -> CIImage {
    let field = shapeImage(f, maxEdge: 320) { context in
      let bands = 48
      let bandH = f.e.height / CGFloat(bands)
      for i in 0..<bands {
        let frac = Double(i) / Double(bands)
        let red = 0.5 + 0.5 * sin(
          2 * Double.pi * (frac * (1.5 + 3 * clamp01(f.param("wavelength", 0.5)))
            - f.t * f.speed * 0.8))
        context.setFillColor(
          red: CGFloat(red), green: 0.5, blue: 0.5, alpha: 1)
        context.fill(CGRect(
          x: f.e.minX, y: f.e.minY + bandH * CGFloat(i),
          width: f.e.width, height: bandH + 1))
      }
    }
    guard let field else { return image.cropped(to: f.e) }
    let warped = filter(
      "CIDisplacementDistortion", image.clampedToExtent(), [
        ("inputDisplacementImage", field),
        ("inputScale", NSNumber(value: f.unit * 0.035 * f.amp)),
      ])?.cropped(to: f.e) ?? image
    return place(warped, f, scaleX: 1 + 0.05 * f.amp)
  }

  /// Ripple: two expanding torus-lens rings from the centre.
  private static func ripple(_ image: CIImage, _ f: Frame) -> CIImage {
    var result = image
    // Rings knob: 1...4 expanding rings.
    let rings = Int(clamp(
      (1 + 3 * clamp01(f.param("rings", 0.5))).rounded(), 1, 4))
    for k in 0..<rings {
      let phase = fract(
        f.t * f.speed * 0.55 + Double(k) / Double(rings))
      let radius = f.unit * (0.08 + 0.62 * phase)
      let strength = (1 - phase) * f.amp
      result = distortion(
        "CITorusLensDistortion", result, f, radius: radius,
        extra: [
          ("inputWidth", NSNumber(value: f.unit * 0.14)),
          ("inputRefraction", NSNumber(value: 1 + 0.9 * strength)),
        ])
    }
    return result.cropped(to: f.e)
  }

  private static func kaleidoscope(_ image: CIImage, _ f: Frame) -> CIImage {
    // Catalog "segments" is a real 2...12 range.
    let segmentsParam = f.param("segments", f.param("count", -1))
    let segments = segmentsParam > 0
      ? Int(clamp(segmentsParam, 2, 16))
      : Int(clamp((6 + 6 * f.inten).rounded(), 4, 16))
    let angle = f.dir * Double.pi * f.p
      * (0.3 + 1.4 * clamp01(f.param("rotation", 0.3)))
      + f.param("angle", 0)
    let kal = filter("CIKaleidoscope", image.clampedToExtent(), [
      ("inputCount", NSNumber(value: segments)),
      ("inputCenter", f.centreVec),
      ("inputAngle", NSNumber(value: angle)),
    ])?.cropped(to: f.e) ?? image
    return mix(image, kal, structMix(f), f)
  }

  /// Mirror split. "mode" index: 0 left-right (whole frame
  /// left, mirrored right), 1 top-bottom, 2 quad (four
  /// quadrants mirrored toward the centre). The bridge also
  /// encodes the mode as "vertical" 0 / 1 / 0.5, honoured
  /// when "mode" itself is absent. "offset" (0.5 neutral)
  /// slides the sampled framing along the split axis.
  private static func mirrorSplit(_ image: CIImage, _ f: Frame) -> CIImage {
    let modeParam = f.param("mode", -1)
    let mode: Int
    if modeParam >= 0 {
      mode = f.optionIndex("mode", 3)
    } else {
      let vertical = f.param("vertical", 0)
      mode = vertical > 0.75 ? 1 : (vertical > 0.25 ? 2 : 0)
    }
    let offset = clamp01(f.param("offset", 0.5)) - 0.5
    // Identity at offset 0.5; extremes zoom just enough that
    // the shift never reveals an edge.
    let shiftScale = 1 + 0.6 * abs(offset)
    let base = place(
      image.cropped(to: f.e), f, scaleX: shiftScale,
      dx: mode == 1 ? 0 : CGFloat(offset * Double(f.e.width) * 0.3),
      dy: mode == 0 ? 0 : CGFloat(offset * Double(f.e.height) * 0.3))
    var split = solid(CIColor(red: 0, green: 0, blue: 0), f.e)
    let halfW = f.e.width / 2
    let halfH = f.e.height / 2
    func quadrant(
      _ rect: CGRect, flipX: Bool = false, flipY: Bool = false
    ) {
      split = mapped(base, from: f.e, into: rect, flipX: flipX, flipY: flipY)
        .composited(over: split)
    }
    switch mode {
    case 1:
      // CI y-up: top half is the upper rect.
      quadrant(CGRect(
        x: f.e.minX, y: f.e.midY, width: f.e.width, height: halfH))
      quadrant(
        CGRect(
          x: f.e.minX, y: f.e.minY, width: f.e.width, height: halfH),
        flipY: true)
      split = solid(
        CIColor(red: 0, green: 0, blue: 0),
        CGRect(
          x: f.e.minX, y: f.e.midY - 1, width: f.e.width, height: 2))
        .composited(over: split)
    case 2:
      quadrant(CGRect(
        x: f.e.minX, y: f.e.minY, width: halfW, height: halfH))
      quadrant(
        CGRect(x: f.e.midX, y: f.e.minY, width: halfW, height: halfH),
        flipX: true)
      quadrant(
        CGRect(x: f.e.minX, y: f.e.midY, width: halfW, height: halfH),
        flipY: true)
      quadrant(
        CGRect(x: f.e.midX, y: f.e.midY, width: halfW, height: halfH),
        flipX: true, flipY: true)
      split = solid(
        CIColor(red: 0, green: 0, blue: 0),
        CGRect(
          x: f.e.midX - 1, y: f.e.minY, width: 2, height: f.e.height))
        .composited(over: split)
      split = solid(
        CIColor(red: 0, green: 0, blue: 0),
        CGRect(
          x: f.e.minX, y: f.e.midY - 1, width: f.e.width, height: 2))
        .composited(over: split)
    default:
      quadrant(CGRect(
        x: f.e.minX, y: f.e.minY, width: halfW, height: f.e.height))
      quadrant(
        CGRect(x: f.e.midX, y: f.e.minY, width: halfW, height: f.e.height),
        flipX: true)
      split = solid(
        CIColor(red: 0, green: 0, blue: 0),
        CGRect(
          x: f.e.midX - 1, y: f.e.minY, width: 2, height: f.e.height))
        .composited(over: split)
    }
    return mix(image, split.cropped(to: f.e), structMix(f), f)
  }

  /// Four screens: 2x2 grid of the whole frame with dark seams.
  private static func fourScreens(_ image: CIImage, _ f: Frame) -> CIImage {
    let base = image.cropped(to: f.e)
    var grid = solid(CIColor(red: 0, green: 0, blue: 0), f.e)
    for row in 0..<2 {
      for col in 0..<2 {
        let rect = CGRect(
          x: f.e.minX + f.e.width / 2 * CGFloat(col),
          y: f.e.minY + f.e.height / 2 * CGFloat(row),
          width: f.e.width / 2, height: f.e.height / 2)
        grid = mapped(base, from: f.e, into: rect)
          .composited(over: grid)
      }
    }
    // Gap knob widens the dark cross between quadrants.
    let gap = max(2, CGFloat(f.unit * 0.03
      * clamp01(f.param("gap", 0.2))))
    let seamV = solid(
      CIColor(red: 0, green: 0, blue: 0),
      CGRect(
        x: f.e.midX - gap / 2, y: f.e.minY,
        width: gap, height: f.e.height))
    let seamH = solid(
      CIColor(red: 0, green: 0, blue: 0),
      CGRect(
        x: f.e.minX, y: f.e.midY - gap / 2,
        width: f.e.width, height: gap))
    grid = seamH.composited(over: seamV.composited(over: grid))
      .cropped(to: f.e)
    return mix(image, grid, structMix(f), f)
  }

  private static func mosaic(_ image: CIImage, _ f: Frame) -> CIImage {
    let scale = max(1, f.unit * (0.004 + 0.045 * f.amp)
      * f.knob("blockSize"))
    let pixellated = filter("CIPixellate", image.clampedToExtent(), [
      ("inputCenter", f.centreVec),
      ("inputScale", NSNumber(value: scale)),
    ])?.cropped(to: f.e) ?? image
    return mix(image, pixellated, f.env, f)
  }

  /// Anisotropic stretch, edge-clamped so it always fills.
  /// Catalog default axis is vertical; "vertical" = 0 selects
  /// horizontal (absent keeps the catalog default).
  private static func stretch(_ image: CIImage, _ f: Frame) -> CIImage {
    if f.param("vertical", 1) > 0.5 {
      return place(image, f, scaleX: 1, scaleY: 1 + 0.5 * f.amp)
    }
    return place(image, f, scaleX: 1 + 0.5 * f.amp, scaleY: 1)
  }

  /// Squeeze toward the centre over a blurred, darkened fill
  /// of the same frame, so the sides never show holes.
  private static func squeeze(_ image: CIImage, _ f: Frame) -> CIImage {
    let background = controls(
      blur(image, radius: f.unit * 0.03, f),
      saturation: 0.8, brightness: -0.18)
    // Catalog default axis is horizontal; "vertical" > 0.5
    // squeezes top/bottom instead.
    let vertical = f.param("vertical", 0) > 0.5
    let foreground = place(
      image, f,
      scaleX: vertical ? 1 + 0.1 * f.amp : 1 - 0.42 * f.amp,
      scaleY: vertical ? 1 - 0.42 * f.amp : 1 + 0.1 * f.amp,
      clampEdges: false)
    return foreground.composited(over: background).cropped(to: f.e)
  }

  /// Tilt-shift: sharp horizontal band, blurred above/below.
  /// "position" (0...1) moves the band centre.
  private static func tiltShift(_ image: CIImage, _ f: Frame) -> CIImage {
    let blurred = blur(
      image, radius: f.unit * 0.02 * (0.4 + f.gain) * f.knob("blur"), f)
    let position = clamp01(f.param("position", 0.5))
    let bandCentre = f.e.minY + f.e.height * CGFloat(position)
    let halfBand = f.e.height * CGFloat(
      (0.08 + 0.2 * clamp01(f.param("focus", 0.5)))
        + 0.06 * (1 - f.amp))
    let mask = shapeImage(f, maxEdge: 512) { context in
      let stops: [(Double, Double)] = [
        (0, 0), (0.32, 0), (0.5, 1), (0.68, 0), (1, 0),
      ]
      let colors = stops.map {
        CGColor(
          red: CGFloat($0.1), green: CGFloat($0.1),
          blue: CGFloat($0.1), alpha: 1)
      }
      let locations = stops.map { CGFloat($0.0) }
      guard let gradient = CGGradient(
        colorsSpace: CGColorSpaceCreateDeviceRGB(),
        colors: colors as CFArray, locations: locations)
      else { return }
      // Gradient spans the band neighbourhood; outside it the
      // end colours (black = blurred) extend to the edges.
      context.drawLinearGradient(
        gradient,
        start: CGPoint(x: f.e.midX, y: bandCentre - halfBand * 2.4),
        end: CGPoint(x: f.e.midX, y: bandCentre + halfBand * 2.4),
        options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
    }
    guard let mask else { return image.cropped(to: f.e) }
    let blended = filter("CIBlendWithMask", image.cropped(to: f.e), [
      ("inputBackgroundImage", blurred),
      ("inputMaskImage", mask),
    ])?.cropped(to: f.e) ?? image
    return mix(image, blended, f.env, f)
  }

  /// Radial blur from the centre. "mode" index: 0 zoom
  /// (CIZoomBlur streaks), 1 spin (rotated copies averaged —
  /// Core Image has no spin blur, so four small rotations
  /// faded over the frame approximate the arc smear).
  private static func radialBlur(_ image: CIImage, _ f: Frame) -> CIImage {
    if f.optionIndex("mode", 2) == 1 {
      if f.amp <= 0.003 { return image.cropped(to: f.e) }
      var spun = image.cropped(to: f.e)
      for step in [-2.0, -1.0, 1.0, 2.0] {
        let rotated = place(
          image, f, scaleX: 1.04,
          rotate: step * 0.016 * f.amp)
        spun = faded(rotated, 0.38).composited(over: spun)
      }
      return spun.cropped(to: f.e)
    }
    let blurred = filter("CIZoomBlur", image.clampedToExtent(), [
      ("inputCenter", f.centreVec),
      ("inputAmount", NSNumber(value: f.unit * 0.07 * f.amp)),
    ])?.cropped(to: f.e) ?? image
    return mix(image, blurred, min(1, f.amp * 1.3), f)
  }

  // MARK: Entrances / exits
  //
  // Progress kinds: p is clamped outside the window (hold
  // semantics), intensity scales how far the frame travels,
  // and every entrance ends exactly on the clean frame.
  // Entrances / exits reveal real transparency where the frame
  // has not arrived / has left, so the compositor's background
  // (poster, black, previous layer) shows through.

  /// Entrance alpha: partial at low intensity, full arrival.
  private static func entranceAlpha(_ f: Frame) -> Double {
    (1 - f.gain) + f.gain * min(1, f.p * 2.5)
  }

  private static func fadeIn(_ image: CIImage, _ f: Frame) -> CIImage {
    let alpha = (1 - f.gain) + f.gain * curved(f, easeOut)
    return faded(image.cropped(to: f.e), alpha).cropped(to: f.e)
  }

  private static func zoomIn(_ image: CIImage, _ f: Frame) -> CIImage {
    let q = curved(f, easeOutBack)
    let scale = (1 - 0.6 * f.gain) + 0.6 * f.gain * q
    var source = image
    let blurAmount = f.unit * 0.03 * f.gain * (1 - f.p)
    if blurAmount > 0.5 {
      source = filter("CIZoomBlur", image.clampedToExtent(), [
        ("inputCenter", f.centreVec),
        ("inputAmount", NSNumber(value: blurAmount)),
      ])?.cropped(to: f.e) ?? image
    }
    let placed = place(source, f, scaleX: scale, clampEdges: false)
    return faded(placed, entranceAlpha(f)).cropped(to: f.e)
  }

  private static func slideIn(_ image: CIImage, _ f: Frame) -> CIImage {
    // Catalog default: in from the left. Direction -1 flips it.
    let remaining = (1 - easeOut(f.p)) * (0.35 + 0.65 * f.gain)
      * f.knob("distance")
    let placed: CIImage
    if f.param("vertical", 0) > 0.5 {
      placed = place(
        image, f,
        dy: CGFloat(-remaining * Double(f.e.height) * 1.05 * f.dir),
        clampEdges: false)
    } else {
      placed = place(
        image, f,
        dx: CGFloat(-remaining * Double(f.e.width) * 1.05 * f.dir),
        clampEdges: false)
    }
    return faded(placed, entranceAlpha(f)).cropped(to: f.e)
  }

  private static func spinIn(_ image: CIImage, _ f: Frame) -> CIImage {
    let q = easeOut(f.p)
    let placed = place(
      image, f,
      scaleX: (1 - 0.65 * f.gain) + 0.65 * f.gain * q,
      rotate: -f.dir * (1 - q) * Double.pi
        * (0.6 + 0.9 * f.gain) * f.knob("turns"),
      clampEdges: false)
    return faded(placed, entranceAlpha(f)).cropped(to: f.e)
  }

  private static func bounceIn(_ image: CIImage, _ f: Frame) -> CIImage {
    // "bounces" is a real 1...5 count (catalog default 3).
    let bounces = Int(clamp(f.param("bounces", 3).rounded(), 1, 5))
    let q = easeOutBounce(f.p, bounces: bounces)
    let placed = place(
      image, f,
      scaleX: (1 - 0.55 * f.gain) + 0.55 * f.gain * q,
      dy: CGFloat((1 - q) * Double(f.e.height) * 0.35 * f.gain
        * f.knob("height")),
      clampEdges: false)
    return faded(placed, entranceAlpha(f)).cropped(to: f.e)
  }

  /// Glitch entrance: slice displacement, RGB fringe and alpha
  /// flicker that resolve to the exact clean frame at p = 1.
  private static func glitchIn(_ image: CIImage, _ f: Frame) -> CIImage {
    if f.p >= 0.999 { return image.cropped(to: f.e) }
    let amount = (1 - f.p) * f.gain * f.knob("offset")
    var result = glitchSlices(image, f, amount: amount, hz: 16)
    let flicker = 0.55 + 0.45 * f.hash(f.step(24), 601)
    let alpha = (1 - f.gain) + f.gain * flicker
    result = faded(result, alpha)
    return result.cropped(to: f.e)
  }

  private static func fadeOut(_ image: CIImage, _ f: Frame) -> CIImage {
    let alpha = 1 - f.gain * curved(f) { pow(clamp01($0), 1.5) }
    return faded(image.cropped(to: f.e), alpha).cropped(to: f.e)
  }

  /// Zoom-out exit: shrink away with zoom blur and fade
  /// (symmetric with zoom-in growing from small).
  private static func zoomOut(_ image: CIImage, _ f: Frame) -> CIImage {
    let q = curved(f, easeIn)
    var source = image
    let blurAmount = f.unit * 0.03 * f.gain * q
    if blurAmount > 0.5 {
      source = filter("CIZoomBlur", image.clampedToExtent(), [
        ("inputCenter", f.centreVec),
        ("inputAmount", NSNumber(value: blurAmount)),
      ])?.cropped(to: f.e) ?? image
    }
    let placed = place(
      source, f, scaleX: 1 - 0.6 * f.gain * q, clampEdges: false)
    return faded(placed, 1 - f.gain * q).cropped(to: f.e)
  }

  private static func slideOut(_ image: CIImage, _ f: Frame) -> CIImage {
    // Catalog default: out to the right. Direction -1 flips it.
    let q = easeIn(f.p)
    let travel = q * (0.35 + 0.65 * f.gain) * f.knob("distance")
    let placed: CIImage
    if f.param("vertical", 0) > 0.5 {
      placed = place(
        image, f,
        dy: CGFloat(travel * Double(f.e.height) * 1.05 * f.dir),
        clampEdges: false)
    } else {
      placed = place(
        image, f,
        dx: CGFloat(travel * Double(f.e.width) * 1.05 * f.dir),
        clampEdges: false)
    }
    return faded(placed, 1 - 0.85 * f.gain * q).cropped(to: f.e)
  }

  /// TV switch-off: collapse vertically to a bright line, then
  /// horizontally to a point, with scanlines and a line glow.
  private static func tvOff(_ image: CIImage, _ f: Frame) -> CIImage {
    let vCollapse = smooth01(min(1, f.p / 0.65))
    let hCollapse = smooth01(max(0, (f.p - 0.6) / 0.4))
    let scaleY = 1 - 0.99 * f.gain * vCollapse
    let scaleX = 1 - 0.97 * f.gain * hCollapse
    let graded = controls(
      image,
      brightness: 0.35 * f.gain * vCollapse,
      contrast: 1 + 0.2 * f.gain * vCollapse)
    var result = place(
      graded, f, scaleX: scaleX, scaleY: scaleY, clampEdges: false)
    result = scanlineOverlay(result, f, alpha: 0.5 * f.gain * f.p)
    // Bright centre line while the frame is collapsed.
    let lineWidth = f.e.width * CGFloat(max(0.02, scaleX))
    let line = solid(
      CIColor(red: 1, green: 1, blue: 1),
      CGRect(
        x: f.e.midX - lineWidth / 2, y: f.e.midY - 1,
        width: lineWidth, height: max(2, CGFloat(f.unit * 0.004))))
    result = screen(
      line, over: result,
      alpha: f.gain * f.knob("glow") * vCollapse
        * (1 - 0.5 * hCollapse), f)
    let alpha = 1 - f.gain * smooth01((f.p - 0.85) / 0.15)
    return faded(result, alpha).cropped(to: f.e)
  }

  // MARK: Dispatch

  private static func applyOne(
    _ image: CIImage, _ f: Frame, _ kind: String
  ) -> CIImage {
    switch kind {
    // Motion
    case "shake": return shake(image, f)
    case "repeat-shake": return repeatShake(image, f)
    case "zoom-pulse": return zoomPulse(image, f)
    case "zoom-punch": return zoomPunch(image, f)
    case "bounce": return bounce(image, f)
    case "swing": return swing(image, f)
    case "float": return floatDrift(image, f)
    case "spin-loop": return spinLoop(image, f)
    case "ken-burns": return kenBurns(image, f)
    case "whip-move": return whipMove(image, f)
    case "pulse": return pulse(image, f)
    case "heartbeat": return heartbeat(image, f)
    case "jitter": return jitter(image, f)
    case "wobble": return wobble(image, f)
    // Glitch / signal
    case "rgb-split": return rgbSplitEffect(image, f)
    case "chromatic": return chromatic(image, f)
    case "glitch-blocks": return glitchBlocks(image, f)
    case "vhs": return vhs(image, f)
    case "scanlines": return scanlines(image, f)
    case "datamosh": return datamosh(image, f)
    case "signal-roll": return signalRoll(image, f)
    case "strobe": return strobe(image, f)
    case "negative-strobe": return negativeStrobe(image, f)
    case "flash-pulse": return flashPulse(image, f)
    // Grade
    case "film-grain": return filmGrain(image, f)
    case "vignette": return vignette(image, f)
    case "glow": return glow(image, f)
    case "dreamy-blur": return dreamyBlur(image, f)
    case "thermal": return thermal(image, f)
    case "negative": return negative(image, f)
    case "posterize": return posterize(image, f)
    case "halftone": return halftone(image, f)
    case "duotone": return duotone(image, f)
    case "hue-cycle": return hueCycle(image, f)
    case "solarize": return solarize(image, f)
    case "xray": return xray(image, f)
    // Distortion
    case "fisheye": return fisheye(image, f)
    case "bulge": return bulge(image, f)
    case "pinch": return pinch(image, f)
    case "swirl": return swirl(image, f)
    case "wave": return wave(image, f)
    case "ripple": return ripple(image, f)
    case "kaleidoscope": return kaleidoscope(image, f)
    case "mirror-split": return mirrorSplit(image, f)
    case "four-screens": return fourScreens(image, f)
    case "mosaic": return mosaic(image, f)
    case "stretch": return stretch(image, f)
    case "squeeze": return squeeze(image, f)
    case "tilt-shift": return tiltShift(image, f)
    case "radial-blur": return radialBlur(image, f)
    // Particles / overlays
    case "hearts", "stars", "confetti", "snow", "rain",
      "sparkles", "bokeh", "embers", "bubbles", "petals", "dust":
      return particleOverlay(image, f, style: kind)
    case "light-leak": return lightLeak(image, f)
    case "speed-lines": return speedLines(image, f)
    // Entrances / exits
    case "fade-in": return fadeIn(image, f)
    case "zoom-in": return zoomIn(image, f)
    case "slide-in": return slideIn(image, f)
    case "spin-in": return spinIn(image, f)
    case "bounce-in": return bounceIn(image, f)
    case "glitch-in": return glitchIn(image, f)
    case "fade-out": return fadeOut(image, f)
    case "zoom-out": return zoomOut(image, f)
    case "slide-out": return slideOut(image, f)
    case "tv-off": return tvOff(image, f)
    default:
      // Unknown kind = identity, never a failed frame.
      return image.cropped(to: f.e)
    }
  }
}
