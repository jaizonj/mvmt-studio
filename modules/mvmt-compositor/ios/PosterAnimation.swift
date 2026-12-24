import CoreImage
import Foundation

// MARK: - Animated still posters (realtime shader layer)
//
// Every STILL poster plate (poster-hq / poster-art / posters /
// user image / gradient fallback — anything that is not a video
// loop plate) can come alive through this layer, applied to the
// PLATE ONLY inside MvmtTransitionRenderer.backgroundImage,
// before the person mask composite. It never touches the person,
// so nothing bleeds into the subject; the stencil modes and the
// MaskEdgeRefiner composite downstream are unchanged.
//
// JS CONTRACT (additive/sparse fields on the existing `poster`
// bridge record — CompositePosterAnimationRecord in
// Transitions.swift; the JS agent owns sending them):
//   poster.animate: Bool?        the cool switch. Absent (with
//                                animationAmount also absent) =
//                                LEGACY moving poster, exactly as
//                                before this layer existed —
//                                untouched projects unchanged.
//                                true = shader layer on, false =
//                                still plate (all poster motion
//                                off, incl. Ken Burns / drift /
//                                sweep / beat / counter-parallax).
//   poster.animationAmount: Double?  0..1 morph amount. When
//                                present it OVERRIDES the native
//                                bloom ramp: JS drives it 0->1
//                                (switch on) or 1->0 (switch off)
//                                in preview through the LIVE
//                                morph channel (setPreviewPoster-
//                                Morph, rAF rate, no rebuild —
//                                Transitions.swift), and OMITS
//                                it in export so the native bloom
//                                ramp below plays once per poster
//                                run. Amount 0 is the exact still
//                                plate (loop plates freeze on
//                                their poster frame: the plate
//                                clock scales by amount in
//                                backgroundImage); amount 1 is
//                                full animation. Presence alone
//                                (even with animate absent/false)
//                                turns the layer on at that
//                                amount — that is what makes the
//                                switch-off morph expressible,
//                                for loop plates too.
//   poster.speed: Double?        0.25..2, default 1. Same slider
//                                as the animated-loop speed: on a
//                                still poster it multiplies the
//                                shader phase clock. (Beat pulse
//                                still reads the unsped plate
//                                clock — speed must not desync
//                                the beat from the song.)
//   poster.bloomSeconds: Double? bloom-in duration, default 0.8,
//                                clamped 0.05..3. Native amount
//                                when animationAmount is absent:
//                                easeOutCubic(min(plateTime /
//                                bloomSeconds, 1)) — a pure
//                                frame-time function, identical
//                                in preview and export. plateTime
//                                is the RUN-LOCAL poster clock
//                                (composition time minus the
//                                poster run's start — adjacent
//                                clips sharing plate + poster
//                                config form one run), so the
//                                same poster across cuts blooms
//                                ONCE at the run start and phase
//                                never restarts mid-location; a
//                                single clip blooms at its start.
//   poster.glow / poster.depth / poster.shimmer: Double? 0..1,
//                                defaults 0.55 / 0.6 / 0.35.
//   poster.halftone: Double?     0..1, default 0 (off). JS sets
//                                it only where the poster style
//                                suits a halftone pulse (graphic /
//                                print posters), never by default.
// Existing fields keep their meanings and are folded into the
// amount in animate mode: drift / parallax / elementDrift scale
// by amount, grainLightSweep gates the finish kernel's sweep +
// grain, beatPulse/bpm/beatOffsetSeconds/beatPulseAmount drive
// both the legacy scale pulse and the glow pulse.
//
// DETERMINISM / LOOPING: every phase is a pure function of the
// plate clock (never wall clock). Phase time t = clock * speed
// * amount (amount = 1 settled, so looping is as authored),
// reduced modulo the loop period L (background.loopSeconds when
// set, else 12s); every oscillator runs an INTEGER number of
// cycles per L (drift 1, near-layer detail 2, shimmer 2, sweep
// 2, halftone 3, grain step modulo L*12), so the layer wraps
// seamlessly at L/speed seconds of plate clock. The one
// exception is the beat pulse, which is locked to the song
// clock on purpose. Preview and export run this same code on
// the same frame times; pixel params are authored at a
// 1080-wide canvas and scaled by extent.width/1080, so the
// preview canvas cap changes resolution, never the look.
//
// PASS BUDGET (60fps): at most FOUR passes over the plate, and
// only while amount > 0 —
//   1. depth blend kernel        full res  (two transformed
//      layers of the same plate mixed by luma+radial mask,
//      chromatic shimmer + halftone pulse folded in)
//   2. bright-pass kernel        HALF res  (glow threshold)
//   3. CIGaussianBlur            HALF res  (glow spread)
//   4. finish kernel             full res  (screen-blend glow,
//      light sweep, vignette breathing, grain)
// = 2 full-res + 2 quarter-area passes ≈ 2.5 full-res
// equivalents per staged clip (x2 only inside a transition
// window where both sides stage; a continuity-shared plate
// pays once). Layer transforms are graph nodes CI fuses into
// sampling. Sub-effects switch off by param (depth+shimmer+
// halftone all 0 skips pass 1; glow 0 skips passes 2-3), and
// amount 0 skips everything and returns the still plate.
// Kernels compile once (static); the one CIFilter (blur) is
// cached per PosterAnimator instance, and the renderer owns
// one instance per side (out / in / continuity plate) so two
// staged clips in one frame graph never share a filter slot
// (masking QA P0-4 discipline, same as PosterStencilRenderer).
//
// FAILURE: any kernel/filter failure drops that stage only
// (no glow, or no finish, or the unmodified plate) — the frame
// always renders, worst case as the still poster. Video loop
// plates skip the layer entirely: they are already moving
// (the pre-rendered-loop path), and stacking shader motion on
// them would fight the authored loop.

/// Resolved animate-mode parameters for one plate-clock instant.
/// Shared by the plate shader (PosterAnimator) and the person's
/// counter-parallax (MvmtTransitionRenderer.posterDrift) so the
/// two always agree on amount/speed/phase.
struct PosterAnimationResolved {
  /// True when neither `animate` nor `animationAmount` was sent:
  /// legacy moving poster, shader layer off, motion unscaled.
  var legacy: Bool
  /// 0 = exact still plate, 1 = full animation. Legacy = 1
  /// (motion unscaled; the shader layer checks `legacy`).
  var amount: Double
  /// Phase-clock multiplier, 0.25..2. Legacy = 1.
  var speed: Double
  /// Loop period L in seconds (integer cycles per L wrap).
  var loopSeconds: Double
  /// Phase time reduced modulo L: (clock * speed * amount)
  /// mod L — amount scales the effective phase speed too, so
  /// morph/bloom sweeps phase motion<->still and amount 0 sits
  /// on the anchor phase (legacy amount = 1, unchanged).
  var phaseTime: Double
  var glow: Double
  var depth: Double
  var shimmer: Double
  var halftone: Double

  static func resolve(
    poster: CompositePosterAnimationRecord?,
    clockSeconds: Double,
    loopSecondsHint: Double?
  ) -> PosterAnimationResolved {
    let legacy = poster?.animate == nil && poster?.animationAmount == nil
    let clock = clockSeconds.isFinite ? max(0, clockSeconds) : 0
    let loop: Double = {
      guard let hint = loopSecondsHint, hint.isFinite, hint > 0.2 else {
        return 12
      }
      return max(2, min(60, hint))
    }()
    let amount: Double
    if legacy {
      amount = 1
    } else if let driven = poster?.animationAmount, driven.isFinite {
      // JS-driven morph (preview switch): amount is the amount.
      amount = max(0, min(1, driven))
    } else if poster?.animate == true {
      // Native bloom-in: ease over bloomSeconds of plate clock.
      let bloom = clampFinite(poster?.bloomSeconds, fallback: 0.8, 0.05, 3)
      let t = min(1, clock / bloom)
      amount = 1 - pow(1 - t, 3)  // easeOutCubic
    } else {
      amount = 0  // animate == false, no morph amount: still.
    }
    let speed = legacy
      ? 1
      : clampFinite(poster?.speed, fallback: 1, 0.25, 2)
    return PosterAnimationResolved(
      legacy: legacy,
      amount: amount,
      speed: speed,
      loopSeconds: loop,
      phaseTime: (clock * speed * amount)
        .truncatingRemainder(dividingBy: loop),
      glow: clampFinite(poster?.glow, fallback: 0.55, 0, 1),
      depth: clampFinite(poster?.depth, fallback: 0.6, 0, 1),
      shimmer: clampFinite(poster?.shimmer, fallback: 0.35, 0, 1),
      halftone: clampFinite(poster?.halftone, fallback: 0, 0, 1))
  }

  private static func clampFinite(
    _ value: Double?, fallback: Double, _ lo: Double, _ hi: Double
  ) -> Double {
    guard let value, value.isFinite else { return fallback }
    return max(lo, min(hi, value))
  }
}

/// Per-side poster shader stage. One instance per staged side
/// (out / in / continuity plate) — owns the cached blur filter
/// so simultaneous sides never share a CIFilter slot.
final class PosterAnimator {
  private var blurFilter: CIFilter?

  /// Apply the animation layer to a still plate. Returns the
  /// plate unchanged when legacy, still (amount ~0), a video
  /// loop plate, or on any failure.
  func apply(
    to image: CIImage,
    poster: CompositePosterAnimationRecord?,
    clockSeconds: Double,
    loopSecondsHint: Double?,
    extent: CGRect,
    isVideoPlate: Bool
  ) -> CIImage {
    let anim = PosterAnimationResolved.resolve(
      poster: poster, clockSeconds: clockSeconds,
      loopSecondsHint: loopSecondsHint)
    guard !anim.legacy, !isVideoPlate, anim.amount > 0.001,
      clockSeconds.isFinite, extent.width > 0, extent.height > 0
    else { return image }

    let amount = anim.amount
    let phase = 2 * Double.pi * anim.phaseTime / anim.loopSeconds
    let px = Double(extent.width) / 1080  // authored-px scale

    // Pass 1 — layered pseudo-depth drift: the same plate at
    // two scales/offsets, mixed by a luma+radial mask (bright /
    // central elements ride the near layer and move more, dark
    // edges stay on the far layer). Chromatic shimmer and the
    // halftone pulse fold into the same kernel. Skipped when
    // all three params are off.
    var base = image
    if anim.depth > 0.01 || anim.shimmer > 0.01 || anim.halftone > 0.01 {
      let depthAmp = anim.depth * amount
      let farDX = sin(phase) * Double(extent.width) * 0.010 * depthAmp
      let farDY = cos(phase) * Double(extent.height) * 0.007 * depthAmp
      // Near layer counter-drifts 1.7x plus a 2-cycle detail
      // wobble, and sits slightly larger (foreground scale).
      let nearDX = -farDX * 1.7
        + sin(2 * phase + 1.3) * Double(extent.width) * 0.003 * depthAmp
      let nearDY = -farDY * 1.7
        + cos(2 * phase) * Double(extent.height) * 0.002 * depthAmp
      // clampedToExtent: layer offsets replicate edge pixels
      // instead of revealing transparency (also keeps the
      // letterbox bars of a 'fit' plate black).
      let far = image.clampedToExtent().transformed(
        by: MvmtTransitionRenderer.aboutCenter(
          extent: extent, scale: CGFloat(1 + 0.012 * depthAmp),
          translation: CGPoint(x: farDX, y: farDY)))
      let near = image.clampedToExtent().transformed(
        by: MvmtTransitionRenderer.aboutCenter(
          extent: extent, scale: CGFloat(1 + 0.055 * depthAmp),
          translation: CGPoint(x: nearDX, y: nearDY)))
      // Shimmer breathes 2 cycles per loop, never fully off
      // while amount > 0; ~2px at full strength on 1080w.
      let shimmerPx = anim.shimmer * amount * px * 2.2
        * (0.35 + 0.65 * (0.5 + 0.5 * sin(2 * phase + 0.7)))
      let halftonePulse = 0.5 + 0.5 * sin(3 * phase)
      if let blended = PosterAnimationKernels.depth?.apply(
        extent: extent,
        roiCallback: { _, rect in
          rect.insetBy(dx: -CGFloat(shimmerPx) - 2, dy: -2)
        },
        arguments: [
          CISampler(image: far),
          CISampler(image: near),
          CIVector(x: extent.origin.x, y: extent.origin.y),
          CIVector(x: 1 / extent.width, y: 1 / extent.height),
          NSNumber(value: Double(extent.width / extent.height)),
          NSNumber(value: shimmerPx),
          NSNumber(value: anim.halftone * amount),
          NSNumber(value: halftonePulse),
          NSNumber(value: max(3, 9 * px)),
        ])
      {
        base = blended.cropped(to: extent)
      }
    }

    // Passes 2-3 — glow/bloom on bright elements: soft-knee
    // threshold + gaussian at HALF resolution, screen-blended
    // in the finish kernel. Pulse is beat-aware when JS sent a
    // real tempo (read on the unsped plate clock), otherwise a
    // slow 2-cycle breathing. Any failure = no glow.
    var glowImage = base
    var glowStrength = 0.0
    if anim.glow > 0.01 {
      let pulse: Double
      if poster?.beatPulse == true, let bpm = poster?.bpm,
        bpm.isFinite, bpm > 20, bpm < 300
      {
        let beats = (clockSeconds - (poster?.beatOffsetSeconds ?? 0))
          * bpm / 60
        let beatPhase = beats - floor(beats)
        pulse = min(1.25, 0.55 + 0.7 * exp(-4 * beatPhase))
      } else {
        pulse = 0.78 + 0.22 * sin(2 * phase + Double.pi / 3)
      }
      if let glow = brightGlow(of: base, extent: extent) {
        glowImage = glow
        glowStrength = anim.glow * amount * 0.85 * pulse
      }
    }

    // Pass 4 — finish: screen glow + diagonal light sweep
    // (2 cycles/loop, band fully off-frame at the wrap) +
    // vignette breathing (1 cycle) + deterministic grain
    // (hash of cell + step, step wraps with the loop). Sweep
    // and grain keep the existing grainLightSweep gate.
    let sweepGrain = poster?.grainLightSweep == true
    let sweepPhase = (2 * anim.phaseTime / anim.loopSeconds)
      .truncatingRemainder(dividingBy: 1)
    let grainSteps = max(1, (anim.loopSeconds * 12).rounded())
    let grainStep = (anim.phaseTime * 12).rounded(.down)
      .truncatingRemainder(dividingBy: grainSteps)
    guard
      let finished = PosterAnimationKernels.finish?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: [
          CISampler(image: base),
          CISampler(image: glowImage.clampedToExtent()),
          CIVector(x: extent.origin.x, y: extent.origin.y),
          CIVector(x: 1 / extent.width, y: 1 / extent.height),
          NSNumber(value: Double(extent.width / extent.height)),
          NSNumber(value: glowStrength),
          NSNumber(value: -0.35 + 1.9 * sweepPhase),
          NSNumber(value: sweepGrain ? 0.11 * amount : 0),
          NSNumber(
            value: amount * (0.15 + 0.045 * sin(phase + Double.pi / 2))),
          NSNumber(value: sweepGrain ? 0.05 * amount : 0),
          NSNumber(value: grainStep),
          NSNumber(value: max(1, px)),
        ])
    else { return base }
    return finished.cropped(to: extent)
  }

  /// Half-res bright pass + blur, upscaled back to extent.
  /// Nil on any failure (caller renders without glow).
  private func brightGlow(of image: CIImage, extent: CGRect) -> CIImage? {
    let halfExtent = CGRect(
      x: extent.origin.x / 2, y: extent.origin.y / 2,
      width: extent.width / 2, height: extent.height / 2)
    let down = image.transformed(
      by: CGAffineTransform(scaleX: 0.5, y: 0.5))
    guard
      let bright = PosterAnimationKernels.brightPass?.apply(
        extent: halfExtent,
        roiCallback: { _, rect in rect },
        arguments: [down])
    else { return nil }
    if blurFilter == nil {
      blurFilter = CIFilter(name: "CIGaussianBlur")
    }
    guard let blurFilter else { return nil }
    blurFilter.setValue(
      bright.cropped(to: halfExtent).clampedToExtent(),
      forKey: kCIInputImageKey)
    // ~15px sigma at 1080w, expressed in half-res pixels.
    blurFilter.setValue(
      max(2, extent.width * 0.014 / 2), forKey: kCIInputRadiusKey)
    guard let blurred = blurFilter.outputImage else { return nil }
    return blurred
      .transformed(by: CGAffineTransform(scaleX: 2, y: 2))
      .cropped(to: extent)
  }
}

// MARK: CI kernels (GPU, compiled once, stateless)
//
// CIKernel (destCoord) for depth/finish, CIColorKernel for the
// bright pass — same pattern as PosterStencilKernels. Inputs
// are opaque plates (a = 1), so rgb is the true colour and
// every kernel returns alpha 1. No helper functions (CIKL
// discipline in this codebase): math is inlined.

enum PosterAnimationKernels {
  /// far/near mix by luma+radial mask + chromatic shimmer
  /// (near-layer R/B offset, gated by the near mask so fringe
  /// only appears on foreground elements) + halftone pulse
  /// (dot grid darkening, stronger in shadow, pulsing).
  static let depth = CIKernel(source: """
    kernel vec4 posterDepth(sampler far, sampler near,
                            vec2 origin, vec2 invSize, float aspect,
                            float shimmerPx, float halftoneAmt,
                            float halftonePulse, float cellPx) {
      vec2 uv = (destCoord() - origin) * invSize;
      vec2 p = vec2((uv.x - 0.5) * aspect, uv.y - 0.5) * 2.0;
      float centerW = 1.0 - smoothstep(0.25, 0.95, length(p));
      vec4 farC = sample(far, samplerCoord(far));
      vec2 nearCoord = samplerCoord(near);
      vec4 nearC = sample(near, nearCoord);
      float luma = dot(nearC.rgb, vec3(0.2126, 0.7152, 0.0722));
      float m = clamp((0.18 + 0.82 * smoothstep(0.28, 0.85, luma))
                      * (0.45 + 0.55 * centerW), 0.0, 1.0);
      vec3 rgb = mix(farC.rgb, nearC.rgb, m);
      float chromaAmt = clamp(shimmerPx * 0.4, 0.0, 0.6) * m;
      if (chromaAmt > 0.001) {
        float r = sample(near, nearCoord + vec2(shimmerPx, 0.0)).r;
        float b = sample(near, nearCoord - vec2(shimmerPx, 0.0)).b;
        rgb = mix(rgb, vec3(r, rgb.g, b), chromaAmt);
      }
      if (halftoneAmt > 0.001) {
        vec2 q = (destCoord() - origin) / cellPx;
        float d = length(fract(q) - vec2(0.5, 0.5));
        float dotCov = 1.0 - smoothstep(0.30, 0.48, d);
        float darken = 1.0 - halftoneAmt * 0.16 * halftonePulse
          * dotCov * (0.35 + 0.65 * (1.0 - luma));
        rgb = rgb * darken;
      }
      return vec4(clamp(rgb, 0.0, 1.0), 1.0);
    }
    """)

  /// Soft-knee bright pass with a saturation lift, so glow
  /// blooms from bright elements in their own colour.
  static let brightPass = CIColorKernel(source: """
    kernel vec4 posterBright(__sample s) {
      float luma = dot(s.rgb, vec3(0.2126, 0.7152, 0.0722));
      float knee = smoothstep(0.52, 0.95, luma);
      vec3 sat = mix(vec3(luma, luma, luma), s.rgb, 1.3);
      return vec4(max(sat, vec3(0.0, 0.0, 0.0)) * knee, 1.0);
    }
    """)

  /// Screen-blend glow, diagonal light sweep, vignette
  /// breathing, hash grain. Sweep coordinate u runs 0..~1.3
  /// across the frame; the band centre travels -0.35..1.55 so
  /// the gaussian tail is ~0 at both loop ends (seamless wrap).
  static let finish = CIKernel(source: """
    kernel vec4 posterFinish(sampler base, sampler glow,
                             vec2 origin, vec2 invSize, float aspect,
                             float glowStrength, float sweepCenter,
                             float sweepAmt, float vignetteAmt,
                             float grainAmt, float grainStep,
                             float grainScale) {
      vec3 rgb = sample(base, samplerCoord(base)).rgb;
      if (glowStrength > 0.001) {
        vec3 g = clamp(sample(glow, samplerCoord(glow)).rgb,
                       0.0, 1.0) * glowStrength;
        rgb = vec3(1.0, 1.0, 1.0)
          - (vec3(1.0, 1.0, 1.0) - rgb) * (vec3(1.0, 1.0, 1.0) - g);
      }
      vec2 uv = (destCoord() - origin) * invSize;
      if (sweepAmt > 0.001) {
        float u = uv.x + 0.30 * (1.0 - uv.y);
        float d = (u - sweepCenter) / 0.07;
        float band = exp(-0.5 * d * d);
        rgb = rgb + band * sweepAmt * vec3(1.0, 0.97, 0.92);
      }
      vec2 p = vec2((uv.x - 0.5) * aspect, uv.y - 0.5) * 2.0;
      float vig = smoothstep(0.45, 1.15, length(p));
      rgb = rgb * (1.0 - vignetteAmt * vig);
      if (grainAmt > 0.001) {
        vec2 cell = floor((destCoord() - origin) / grainScale);
        vec2 seed = cell + vec2(grainStep * 17.13, grainStep * 9.71);
        float h = fract(sin(dot(seed, vec2(12.9898, 78.233)))
                        * 43758.5453);
        rgb = rgb + (h - 0.5) * grainAmt;
      }
      return vec4(clamp(rgb, 0.0, 1.0), 1.0);
    }
    """)
}
