import AVFoundation
import CoreImage
import ExpoModulesCore
import Foundation
import Vision

// MARK: - GPU transitions + per-clip mask/background stage
//
// TRANSITION GPU ENGINE (core). One two-input blend per boundary,
// rendered inside the custom compositors (LookVideoCompositor for
// preview + export) so
// preview == export. The builder (MvmtCompositorModule.swift)
// guarantees BOTH source frames exist for the whole transition
// window [boundary-h, boundary+h]: the incoming clip's head rides
// overlay track 2 and the outgoing clip's tail rides overlay
// track 3, each time-aligned with the main track. The descriptor
// below (kind, window, params, per-clip layer descriptors) rides
// on the instruction ONLY — per-instruction params, no global
// slot (docs/audits/transition-engine-architecture.md §4.1, the
// audit P0-1 lesson).
//
// PIPELINE ORDER (binding): per clip, person-mask + background
// compositing happens FIRST (MvmtTransitionRenderer.stage), and
// the transition blends the two STAGED results. A transition never
// sees raw footage when a background is set. With
// backgroundContinuity the stage is split into foreground
// (masked person, alpha) and background; only the foreground
// pair runs through the transition effect while the background
// pair crossfades (or, when both clips share one background, a
// single background on the composition clock runs unbroken under
// the whole window — no restart, no geometric transform).
// Per-clip video effects are whole-frame: body spans and
// non-continuity blends effect the staged composite, and a
// continuity window effects the foreground-over-plate composite
// AFTER the split blend (renderTransition) — never the split
// foreground alone over a clean plate, which popped against the
// effected body frame at both window edges.
//
// LEGACY PRESERVATION: plain 'dip' and 'crossfade' (black, no
// hold, gamma 1, linear easing, no colour) with no background on
// either neighbour never reach this file — the builder keeps
// their historical opacity-ramp instructions byte-identical.
// They route here when non-default params (dip colour/hold,
// dissolve gamma), a colorHex, an explicit easing, a background,
// or continuity make the ramp form unable to express the request
// (a ramp blends raw frames, which would transition BEFORE the
// mask/background stage, and cannot fade through white/colour).
// See MvmtTransitionKind.legacyNeedsGpuParams.
//
// DETERMINISM: every effect is a pure function of (kind, eased
// progress, params incl. seed, extent, composition time). No
// wall-clock, no unseeded randomness: glitch offsets hash the
// seed + a progress-quantised step, poster drift/sweep read the
// composition clock, video backgrounds sample by time bucket.
// Same request + same frame time = same pixels, preview or export.
//
// FAILURE DISCIPLINE: startRequest runs on AVFoundation's
// compositor queue where an uncaught NSException aborts the
// process. The whole render is wrapped in MvmtExceptionGuard;
// any exception / missing frame / failed Vision pass degrades to
// nil (caller falls back to the legacy layer composite) or to a
// plainer blend — never a crash, never an unfinished request.
// Builder-side construction stays validate-and-throw via avTry in
// MvmtCompositorModule.swift.

// MARK: Bridge records (mirror src/index.ts exactly)

/// Moving-poster animation (kind 'poster' backgrounds only).
struct CompositePosterAnimationRecord: Record {
  @Field
  var drift: Double = 0.4

  @Field
  var grainLightSweep: Bool = false

  @Field
  var beatPulse: Bool = false

  /// Parallax drift amplitude 0..1 (background drifts, masked
  /// person counter-drifts at 35% opposite). Absent = drift.
  @Field
  var parallax: Double? = nil

  /// Song tempo for the beat pulse; absent/<=0 = no pulse (the
  /// compositor never invents a tempo).
  @Field
  var bpm: Double? = nil

  /// Phase-clock seconds of a beat (same clock the plate reads:
  /// clip-local, or composition when continuity is stable).
  @Field
  var beatOffsetSeconds: Double? = nil

  /// Beat-pulse strength 0..1 (subtle-capped natively to
  /// ~2% scale at the 0.3 default). Absent = 0.3.
  @Field
  var beatPulseAmount: Double? = nil

  /// Decor-element parallax drift 0..1; also the parallax
  /// amplitude fallback when `parallax` is absent.
  @Field
  var elementDrift: Double? = nil

  // Animated still posters (PosterAnimation.swift — the full
  // JS contract lives in that file's header). All additive /
  // sparse: absent `animate` AND absent `animationAmount` =
  // legacy moving poster, byte-identical to before the shader
  // layer existed.
  /// The animation switch: true = shader layer on (native
  /// bloom-in), false = still plate (all poster motion off).
  @Field
  var animate: Bool? = nil

  /// JS-driven morph amount 0..1; overrides the native bloom
  /// ramp when present (preview switch morph; omit in export).
  @Field
  var animationAmount: Double? = nil

  /// Animation speed 0.25..2 (default 1) — same slider as the
  /// animated-loop speed; multiplies the shader phase clock.
  @Field
  var speed: Double? = nil

  /// Bloom-in duration seconds (default 0.8, clamped 0.05..3).
  @Field
  var bloomSeconds: Double? = nil

  /// Bright-element glow/bloom strength 0..1 (default 0.55).
  @Field
  var glow: Double? = nil

  /// Layered pseudo-depth drift strength 0..1 (default 0.6).
  @Field
  var depth: Double? = nil

  /// Chromatic shimmer strength 0..1 (default 0.35).
  @Field
  var shimmer: Double? = nil

  /// Halftone pulse strength 0..1 (default 0 = off; JS sets it
  /// only where the poster style suits it).
  @Field
  var halftone: Double? = nil

  /// Beat-sync was applied to speed/loopSpeed by JS
  /// (informational; native reads the effective speed). Part of
  /// poster-run identity only.
  @Field
  var beatSync: Bool? = nil
}

/// Pro edge overrides (BackgroundPanel "Edge detail") — mirrors
/// CompositeClipBackground.edgeDetail in src/index.ts /
/// EdgeDetail in src/lib/maskEdge.ts. SPARSE: every field absent
/// = spec default, whole record absent = untouched edge. Mapped
/// onto MaskEdgeParams in the stage below (and the matte fields
/// in PosterStencilRenderer.staged).
struct CompositeEdgeDetailRecord: Record {
  /// Extra choke px@1080w, −2 (expand) … +2 (contract). Default 0.
  @Field
  var contract: Double? = nil

  /// Feather-sigma multiplier 0…2. Default 1.
  @Field
  var soften: Double? = nil

  /// Decontamination (despill) strength 0…1. Default 0.8.
  @Field
  var decontaminate: Double? = nil

  /// Guided-snap strength 0…1. Default 1.
  @Field
  var snap: Double? = nil

  /// Light-wrap amount 0…1, separate from lightMatch. Absent =
  /// derived clamp(lightMatch) × 0.5 (historical); present =
  /// absolute.
  @Field
  var wrap: Double? = nil

  /// Finite-guarded clamp of one sparse field to its range,
  /// falling back to the spec default when absent/unusable.
  static func clamped(_ value: Double?, _ fallback: Double, _ range: ClosedRange<Double>) -> Double {
    guard let value, value.isFinite else { return fallback }
    return max(range.lowerBound, min(range.upperBound, value))
  }

  var contractPx: Double { Self.clamped(contract, 0, -2...2) }
  var softenScale: Double { Self.clamped(soften, 1, 0...2) }
  var despillStrength: Double { Self.clamped(decontaminate, 0.8, 0...1) }
  var snapStrength: Double { Self.clamped(snap, 1, 0...1) }
}

/// Person-masking background for ONE clip — mirrors
/// CompositeClipBackground in src/index.ts field-for-field (the
/// bridge converts by name; a mismatch silently empties the field).
/// One layer of a person-effect stack (<= 3, bottom first) —
/// mirrors CompositePersonEffectLayer in src/index.ts. Sent only
/// for a real stack; legacy single effects keep `render`.
struct PersonEffectLayerRecord: Record {
  @Field
  var render: PersonRenderRecord

  /// Layer opacity 0..1 (multiplies subject alpha).
  @Field
  var opacity: Double = 1

  /// 'normal' | 'screen' | 'multiply' | 'overlay'.
  @Field
  var blend: String = "normal"

  var blendMode: Float {
    switch blend {
    case "screen": return 1
    case "multiply": return 2
    case "overlay": return 3
    default: return 0
    }
  }
}

/// One keyframe (docs/KEYFRAMES.md; spec src/lib/keyframes.ts).
struct KeyframeRecord: Record {
  /// 'personScale' | 'effectIntensity' | 'posterGlow' |
  /// 'posterDepth' | 'edge' | 'lightMatch' (speed resolves in JS).
  @Field
  var param: String = ""

  /// Song frame (integer >= 0).
  @Field
  var frame: Double = 0

  @Field
  var value: Double = 0

  /// Curve arriving at this key from the previous one.
  @Field
  var easing: String = "ease-in-out"
}

/// Keyframe tracks stamped on one clip by edlToCompositeRequest.
struct KeyframesRecord: Record {
  @Field
  var fps: Double = 30

  /// Song frame at the segment's timeline start.
  @Field
  var songFrameAtClipStart: Double = 0

  @Field
  var keys: [KeyframeRecord] = []

  /// Evaluate one param's track at a song frame; nil = no track
  /// (static value stands). Mirrors evaluateKeyframeTrack in
  /// src/lib/keyframes.ts exactly: hold ends, destination easing.
  func value(param: String, atSongFrame frame: Double) -> Double? {
    let track = keys
      .filter { $0.param == param && $0.frame.isFinite && $0.value.isFinite }
      .sorted { $0.frame < $1.frame }
    guard let first = track.first, let last = track.last else { return nil }
    if frame <= first.frame { return first.value }
    if frame >= last.frame { return last.value }
    for i in 1..<track.count where frame < track[i].frame {
      let prev = track[i - 1]
      let next = track[i]
      let span = next.frame - prev.frame
      if span <= 0 { return next.value }
      let t = Self.eased(next.easing, (frame - prev.frame) / span)
      return prev.value + (next.value - prev.value) * t
    }
    return last.value
  }

  static func eased(_ easing: String, _ t: Double) -> Double {
    let x = max(0, min(1, t))
    switch easing {
    case "linear": return x
    case "ease-in": return x * x
    case "ease-out": return 1 - (1 - x) * (1 - x)
    case "hold": return x >= 1 ? 1 : 0
    default: return x * x * (3 - 2 * x) // ease-in-out
    }
  }
}

struct CompositeClipBackgroundRecord: Record {
  /// 'location' | 'poster' | 'video' | 'photo' | 'solid' |
  /// 'gradient' | 'blurred' | 'transparent' | 'clip'
  @Field
  var kind: String

  @Field
  var catalogId: String? = nil

  @Field
  var uri: String? = nil

  @Field
  var gradientTop: String? = nil

  @Field
  var gradientBottom: String? = nil

  @Field
  var posterTitle: String? = nil

  /// Solid plate colour (#RRGGBB, kind 'solid'); kind
  /// 'transparent' export fallback colour.
  @Field
  var color: String? = nil

  /// Two-colour gradient plate (kind 'gradient').
  @Field
  var gradientStart: String? = nil

  @Field
  var gradientEnd: String? = nil

  /// 'vertical' | 'horizontal' | 'diagonal' | 'diagonal-up'.
  @Field
  var gradientDirection: String? = nil

  /// Blurred-original plate amounts 0..1 (kind 'blurred').
  @Field
  var blurAmount: Double? = nil

  @Field
  var dimAmount: Double? = nil

  /// Timeline-clip source take id (kind 'clip'); plate is `uri`.
  @Field
  var sourceTakeId: String? = nil

  /// Kind 'transparent': checkerboard in preview builds only;
  /// export builds render the solid `color` fallback (MP4 has
  /// no alpha). Absent/false = solid fallback everywhere.
  @Field
  var transparentPreview: Bool? = nil

  /// Mask edge feather, 0..1.
  @Field
  var feather: Double = 0.35

  /// Legacy Light match slider, 0..1. Drives EDGE LIGHT WRAP
  /// only (wrap = lightMatch x 0.5 unless edgeDetail.wrap
  /// overrides) — QA P1-5 removed its fixed subject
  /// brightness/contrast/saturation tweak so it no longer
  /// stacks with composite.colorMatch, the only subject
  /// colour match.
  @Field
  var lightMatch: Double = 0.5

  /// Pro edge overrides, sparse (absent = spec defaults).
  @Field
  var edgeDetail: CompositeEdgeDetailRecord? = nil

  /// Pro compositing match (contact/ambient shadow + plate
  /// colour match, CompositeMatch.swift): ABSENT = OFF
  /// (pre-existing projects keep their look); present =
  /// absent fields take subtle defaults (shadow 0.35 /
  /// offset 0.35 / colorMatch 0.3). New backgrounds stamp
  /// the defaults explicitly from JS.
  /// Per-clip subject setting, not background identity.
  @Field
  var composite: CompositeMatchRecord? = nil

  @Field
  var poster: CompositePosterAnimationRecord? = nil

  /// Masked-person scale (Editor → Frame), 0.2..1.6. Absent = 1.
  @Field
  var personScale: Double? = nil

  /// Person offset, fractions of canvas w/h (+right/+down in UI
  /// space; CI y is up, so the stage negates Y). Absent = 0.
  @Field
  var personOffsetX: Double? = nil

  @Field
  var personOffsetY: Double? = nil

  /// Background plate fit: 'fill' (crop, default) | 'fit'
  /// (letterbox over black). User media only — gradient/poster
  /// plates are already full-frame.
  @Field
  var backgroundFit: String? = nil

  /// Background plate opacity 0..1 (2026-12-26 clone+opacity
  /// contract): the plate blends over the clip's original
  /// frame at this alpha BEFORE the person composite, so a
  /// faded plate lets the room show through behind the sharp
  /// masked person. Absent = 1 (JS omits it at 1, untouched
  /// payloads byte-identical). Per-clip subject setting, not
  /// background identity — but the shared continuity plate is
  /// only used when both sides are opaque (renderTransition).
  @Field
  var backgroundOpacity: Double? = nil

  /// Clone-from-another-take (clone person modes): the take
  /// whose masked person fills the extra copies + its current
  /// file URI, resolved JS-side. Absent = copies of the
  /// clip's own person. Native samples the clone at this
  /// clip's source time (cloneSubject below) and reads its
  /// precomputed mask under cloneTakeId; any failure drops
  /// back to own-person copies.
  @Field
  var cloneTakeId: String? = nil

  @Field
  var cloneUri: String? = nil

  /// Clamped plate opacity; absent/non-finite = opaque.
  var resolvedBackgroundOpacity: Double {
    guard let backgroundOpacity, backgroundOpacity.isFinite else { return 1 }
    return max(0, min(1, backgroundOpacity))
  }

  /// Mask Edge slider, -2 (tight) .. +2 (soft), default 0. The
  /// poster/stencil stage resolves it to choke/feather radii via
  /// MaskEdgeResolved (MaskEdgeQuality.swift); the legacy feather
  /// blur above remains the normal path's edge until it migrates.
  @Field
  var edge: Double = 0

  /// Precomputed-mask recipe this clip's cache was built with
  /// (preparePersonMasks). Must match, or the stage finds no
  /// cache and falls back to live segmentation for that frame.
  @Field
  var maskFps: Double = PersonMaskEngine.defaultFps

  /// 'auto' (default HQ ladder) | 'accurate' | 'balanced' |
  /// 'fast' — PersonMaskEngine.defaultQuality, JS recipe
  /// (matteCache.ts) emitted explicitly by backgrounds.ts.
  @Field
  var maskQuality: String = PersonMaskEngine.defaultQuality

  /// Stored mask short edge of the recipe: 540 standard, 1080
  /// Max hi-res (docs/HQ-EXPORT.md). Part of the cache key.
  @Field
  var maskShortEdge: Double = Double(PersonMaskEngine.maskShortEdge)

  /// Poster/stencil person render mode (silhouette / stencil /
  /// duotone over the plate — PosterStencil.swift). Absent =
  /// person as filmed. Per-clip subject setting, not background
  /// identity (continuity sharing ignores it, like feather).
  @Field
  var render: PersonRenderRecord? = nil

  /// Layered person-effect stack (<= 3, bottom first). When
  /// present and non-empty it is authoritative over `render`
  /// (JS omits render then). Per-clip subject setting, not
  /// background identity.
  @Field
  var renderLayers: [PersonEffectLayerRecord]? = nil

  /// Keyframe automation for this clip (docs/KEYFRAMES.md),
  /// evaluated per frame in stageClip. Absent = static.
  @Field
  var keyframes: KeyframesRecord? = nil

  // No matte-engine override field: the matte is always
  // person segmentation. Payloads from old builds/projects
  // may still carry a legacy matte-engine entry on this
  // record; bridge conversion iterates declared fields only,
  // so undeclared keys are ignored on decode and the clip
  // renders with the person matte.

  /// Seamless-loop period (seconds) for bundled animated
  /// backgrounds (kind 'poster' + mp4 `uri`, catalog animated-*).
  /// Absent/<=0 = not a loop plate (user video loops by its own
  /// asset duration on the clip-local clock, as before). When set,
  /// the plate clock is the COMPOSITION clock and sampling wraps
  /// bucket-exactly at this period (videoBackgroundFrame), so the
  /// loop never restarts at a cut and wraps with no held last
  /// frame — identical in preview and export.
  @Field
  var loopSeconds: Double? = nil

  /// Effective animated-loop speed 0.25..2 (JS-resolved slider /
  /// beat-sync value, src/lib/loopSpeed.ts; same value as
  /// poster.speed). Plate phase = compositionClock * loopSpeed
  /// modulo loopSeconds — speed scales the clock BEFORE the
  /// bucket modulo in videoBackgroundFrame, so the wrap lands
  /// at loopSeconds / loopSpeed and phase never restarts at a
  /// cut. Absent = 1 (legacy payloads unchanged).
  @Field
  var loopSpeed: Double? = nil

  /// Resolve keyframe tracks at this frame into the record's
  /// static fields (personScale / edge / lightMatch / poster
  /// glow+depth), returning effect intensity (1 = full effect).
  /// Song frame = segment anchor + composition offset at fps —
  /// the same clock preview and export share, so interpolation
  /// is identical in both. No tracks = identity, intensity 1.
  mutating func applyKeyframes(
    clipStartSeconds: Double, compositionSeconds: Double
  ) -> Double {
    guard let keyframes, !keyframes.keys.isEmpty else { return 1 }
    let fps = keyframes.fps.isFinite && keyframes.fps > 0 ? keyframes.fps : 30
    let songFrame = keyframes.songFrameAtClipStart
      + (compositionSeconds - clipStartSeconds) * fps
    func clamp(_ v: Double, _ range: ClosedRange<Double>) -> Double {
      v.isFinite ? max(range.lowerBound, min(range.upperBound, v)) : range.lowerBound
    }
    if let v = keyframes.value(param: "personScale", atSongFrame: songFrame) {
      personScale = clamp(v, 0.2...1.6)
    }
    if let v = keyframes.value(param: "edge", atSongFrame: songFrame) {
      edge = clamp(v, -2...2)
    }
    if let v = keyframes.value(param: "lightMatch", atSongFrame: songFrame) {
      lightMatch = clamp(v, 0...1)
    }
    if poster != nil {
      if let v = keyframes.value(param: "posterGlow", atSongFrame: songFrame) {
        poster?.glow = clamp(v, 0...1)
      }
      if let v = keyframes.value(param: "posterDepth", atSongFrame: songFrame) {
        poster?.depth = clamp(v, 0...1)
      }
    }
    if let v = keyframes.value(param: "effectIntensity", atSongFrame: songFrame) {
      return clamp(v, 0...1)
    }
    return 1
  }

  /// Identity for background-continuity sharing AND poster-run
  /// grouping: two clips share a background / poster run when
  /// kind + source + gradient + POSTER CONFIG all match (same
  /// plate with different animate/speed/drift is a different
  /// poster — sharing it would restart or freeze the wrong
  /// motion). Feather / lightMatch stay per-clip subject
  /// settings. animationAmount / bpm / beatOffsetSeconds are
  /// excluded: morph and beat phase must not break a run.
  /// Mirrors posterRunIdentity in src/lib/backgrounds.ts.
  var continuityIdentity: String {
    let p = poster
    return [
      kind, catalogId ?? "", uri ?? "", posterTitle ?? "",
      gradientTop ?? "", gradientBottom ?? "",
      backgroundFit ?? "fill",
      String(loopSeconds ?? 0), String(loopSpeed ?? 1),
      color ?? "", gradientStart ?? "", gradientEnd ?? "",
      gradientDirection ?? "", String(blurAmount ?? -1),
      String(dimAmount ?? -1), sourceTakeId ?? "",
      p == nil ? "noposter" : "poster",
      String(p?.drift ?? -1), String(p?.grainLightSweep ?? false),
      String(p?.beatPulse ?? false), String(p?.parallax ?? -1),
      String(p?.beatPulseAmount ?? -1), String(p?.elementDrift ?? -1),
      p?.animate.map { String($0) } ?? "legacy",
      String(p?.speed ?? -1), String(p?.bloomSeconds ?? -1),
      String(p?.glow ?? -1), String(p?.depth ?? -1),
      String(p?.shimmer ?? -1), String(p?.halftone ?? -1),
      String(p?.beatSync ?? false),
    ].joined(separator: "|")
  }
}

// MARK: Transition kinds

/// The first 15 catalog transitions (src/lib/transitions.ts ids)
/// + Object Mask / Occlusion Wipe + the inspector kinds the EDL
/// already emits (blur / flash). Legacy stored ids 'dip' /
/// 'crossfade' stay accepted forever; 'whip'/'zoom' are the EDL
/// spellings of whip-pan / zoom-blur.
enum MvmtTransitionKind: String {
  case crossDissolve = "cross-dissolve"
  case crossfade
  case dip
  case slide
  case push
  case wipe
  case zoomBlur = "zoom-blur"
  case whipPan = "whip-pan"
  case spin
  case iris
  case glitch
  case rgbSplit = "rgb-split"
  case pixelate
  case swirl
  case mirrorFlip = "mirror-flip"
  case prismSplit = "prism-split"
  case occlusionWipe = "occlusion-wipe"
  case locationJumpCut = "location-jump-cut"
  case blur
  case flash
  // Creative catalog (Engineer B, TransitionCreative.swift):
  // whole-frame GPU effects over the staged pair.
  case filmBurn = "film-burn"
  case lightLeak = "light-leak"
  case morphWarp = "morph-warp"
  case kaleidoscope
  case beatDropZoom = "beat-drop-zoom"
  case bassShake = "bass-shake"
  case lyricSwipe = "lyric-swipe"
  case strobeCut = "strobe-cut"
  case vinylSpin = "vinyl-spin"
  case tapeRewind = "tape-rewind"
  case neonTrail = "neon-trail"
  case echoGhost = "echo-ghost"
  case tempoRamp = "tempo-ramp"
  case shutter
  case pageCurl = "page-curl"
  // Reference effects (2026-12-26): rendered in blend() below
  // from the existing wipe/flash primitives, not the creative
  // engine. 'flash-burst' = sharper white burst peaking at the
  // boundary (p = 0.5, beat-warped) hiding the swap;
  // 'split-wipe' = split-screen barn-door wipe (incoming
  // enters from both sides, outgoing centre band shrinks).
  case flashBurst = "flash-burst"
  case splitWipe = "split-wipe"
  // Mask/photo set (2026-12-26, TransitionCreative.swift):
  // person-mask effects with whole-frame fallbacks when no
  // matte is usable. Photo kinds flash + masked snapshot card
  // over the revealing incoming shot.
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
  // 2026-12-29 set (TransitionCreative.swift): whole-frame GPU
  // effects over the staged pair. None of these reads a person
  // mask, so none is in needsPersonMask below — staging them
  // never forces Vision / a precomputed matte.
  case clockWipe = "clock-wipe"
  case blinds
  case checkerboard
  case heartWipe = "heart-wipe"
  case starWipe = "star-wipe"
  case diagonalSlide = "diagonal-slide"
  case stretchSqueeze = "stretch-squeeze"
  case roll
  case bounceDrop = "bounce-drop"
  case swing
  case doorSplit = "door-split"
  case zoomRotate = "zoom-rotate"
  case tvOff = "tv-off"
  case confettiBurst = "confetti-burst"
  case bokehDissolve = "bokeh-dissolve"
  case smokeDissolve = "smoke-dissolve"
  case ripple
  case fisheyeWarp = "fisheye-warp"
  case cubeFold = "cube-fold"
  case gradientBlurWipe = "gradient-blur-wipe"

  /// The creative subset, delegated to CreativeTransitionEngine.
  /// Raw values are shared with CreativeTransitionKind, so every
  /// creative case above (incl. the 2026-12-29 whole-frame set)
  /// maps by rawValue with no per-kind table to drift.
  var creativeKind: CreativeTransitionKind? {
    CreativeTransitionKind(rawValue: rawValue)
  }

  /// Bridge spelling → kind, folding EDL aliases onto catalog ids.
  init?(bridgeValue: String) {
    switch bridgeValue {
    case "whip": self = .whipPan
    case "zoom": self = .zoomBlur
    case "dissolve": self = .crossDissolve
    case "mirror": self = .mirrorFlip
    case "prism": self = .prismSplit
    case "object-mask": self = .occlusionWipe
    default:
      guard let kind = MvmtTransitionKind(rawValue: bridgeValue) else {
        return nil
      }
      self = kind
    }
  }

  /// Legacy ramp kinds: plain dip/crossfade (and its catalog
  /// spelling) stay on the historical opacity-ramp instructions
  /// unless a background / continuity / jump-cut forces the GPU
  /// path (a ramp would blend raw frames, before the
  /// mask/background stage). Every other kind is GPU by default.
  var isLegacyRampKind: Bool {
    switch self {
    case .dip, .crossfade, .crossDissolve: return true
    default: return false
    }
  }

  /// Kinds whose blend reads the staged person masks. The
  /// 2026-12-26 set requests BOTH sides where the effect's
  /// identity is the subject (masked family + photo cards,
  /// whose snapshot is the masked subject) and falls back to
  /// whole-frame when a matte is unusable, so a missing mask
  /// degrades the look, never the frame. The remaining kinds
  /// (scribble/inset/torn/sticker/chalk/ink/halftone/mirror/
  /// film) only accent with a mask when the stage already
  /// produced one (background/continuity) — forcing Vision for
  /// an accent would break the prepare-gate discipline. JS
  /// must mirror this set in MASKED_TRANSITION_KINDS
  /// (src/lib/edl.ts) or these windows pay live Vision and
  /// export is not gated on the precomputed matte.
  var needsPersonMask: Bool {
    switch self {
    case .occlusionWipe, .locationJumpCut,
      .outlineFlash, .heartsBurst, .freezeGhost, .cloneSplit,
      .silhouette, .photoPolaroid, .photoStamp, .photoStack,
      .neonTrace, .sprayStencil, .echoStepPrint:
      return true
    default:
      return false
    }
  }

  /// Easing host-side (architecture §4.2): legacy kinds keep
  /// their historical linear timing even on the GPU path.
  var defaultEasing: String {
    isLegacyRampKind ? "linear" : "easeInOut"
  }

  /// Stable per-kind hash for the deterministic seed
  /// (boundaryFrame XOR kindHash, architecture §4.2).
  var seedHash: Int {
    var hash = 5381
    for byte in rawValue.utf8 {
      hash = (hash &* 33) ^ Int(byte)
    }
    return hash
  }

  /// Resolve one boundary from the bridge fields: the true
  /// catalog kind (transitionInStyleKind) wins over the legacy
  /// fallback (transitionInKind). Returns the kind only when the
  /// boundary must render on the GPU core path — a non-legacy
  /// kind, or a legacy kind whose neighbours carry a background /
  /// video effects / continuity / jump-cut (stage order, see
  /// header: a ramp blends raw frames, so it can express neither
  /// the mask/background stage nor a per-clip video effect, and
  /// staging an effect clip under a dip ramp would swallow the
  /// ramp). Plain dip/crossfade returns nil and keeps its
  /// opacity ramps.
  static func gpuKind(
    styleKind: String?, legacyKind: String?,
    outgoingHasBackground: Bool, incomingHasBackground: Bool,
    backgroundContinuityStable: Bool, locationJumpCut: Bool,
    needsGpuParams: Bool = false,
    outgoingHasVideoEffects: Bool = false,
    incomingHasVideoEffects: Bool = false
  ) -> MvmtTransitionKind? {
    guard let raw = styleKind ?? legacyKind,
      let kind = MvmtTransitionKind(bridgeValue: raw)
    else { return nil }
    if !kind.isLegacyRampKind { return kind }
    if outgoingHasBackground || incomingHasBackground
      || outgoingHasVideoEffects || incomingHasVideoEffects
      || backgroundContinuityStable || locationJumpCut
      || needsGpuParams
    {
      return kind
    }
    return nil
  }

  /// True when a legacy dip/dissolve carries params the opacity
  /// ramp cannot express: dip-to-white/colour, a hold at colour,
  /// dissolve gamma != 1, a colorHex, or a non-linear easing.
  /// Params arrive as the bridge JSON (complete resolved set, so
  /// defaults are present and compared, not just presence).
  static func legacyNeedsGpuParams(
    styleKind: String?, legacyKind: String?,
    paramsJson: String?, colorHex: String?, easing: String?
  ) -> Bool {
    guard let raw = styleKind ?? legacyKind,
      let kind = MvmtTransitionKind(bridgeValue: raw),
      kind.isLegacyRampKind
    else { return false }
    if let colorHex, !colorHex.isEmpty { return true }
    if let easing, easing != "linear" { return true }
    guard let paramsJson,
      let data = paramsJson.data(using: .utf8),
      let obj = try? JSONSerialization.jsonObject(with: data),
      let dict = obj as? [String: Any]
    else { return false }
    if kind == .dip {
      if (dict["color"] as? String) == "white" { return true }
      if let hold = (dict["hold"] as? NSNumber)?.doubleValue, hold > 0.001 {
        return true
      }
    } else {
      // crossfade / cross-dissolve
      if let gamma = (dict["gamma"] as? NSNumber)?.doubleValue,
        abs(gamma - 1) > 0.001
      {
        return true
      }
    }
    return false
  }
}

// MARK: Instruction descriptors

/// One clip's layer as the transition engine needs it: which
/// composition track carries its frames in this span, the canvas
/// transform the builder normalised it with, and its
/// mask/background stage config. Built by the composition builder;
/// read only on the compositor queue.
struct MvmtClipLayerDescriptor {
  var trackID: CMPersistentTrackID
  /// AV-space (top-left, y-down) canvas transform, as set on the
  /// layer instruction.
  var avTransform: CGAffineTransform
  var background: CompositeClipBackgroundRecord?
  /// Composition seconds at which this clip's segment starts —
  /// the clip-local clock for background phase.
  var clipStartSeconds: Double
  /// True when an adjacent boundary asked for background
  /// continuity: this clip's background phase reads the
  /// composition clock for its whole segment, so the plate does
  /// not jump when the transition window ends.
  var backgroundClockContinuous: Bool
  /// Composition seconds at which this clip's POSTER RUN starts
  /// (maximal adjacent span sharing one continuityIdentity with
  /// a poster config; builder-computed). Animate-mode poster
  /// phase/bloom read the run-local clock (seconds minus this),
  /// so the same poster across cuts blooms once and never
  /// restarts mid-location; a single clip's run start is its
  /// own start, so it still blooms at its start.
  var posterRunStartSeconds: Double = 0
  /// Precomputed-mask source mapping: mask time for composition
  /// time t is sourceStartSeconds + (t - clipStartSeconds) *
  /// speed (take-local source time — trim/speed/shuffle folded
  /// in by the builder; transition head/extension frames map
  /// outside the segment range correctly by the same formula).
  var takeUri: String = ""
  var takeId: String = ""
  var sourceStartSeconds: Double = 0
  var speed: Double = 1
  /// Per-clip whole-frame video effects (VideoEffects.swift),
  /// parsed by the builder from the clip's bridge `videoEffects`
  /// and applied to this clip's staged composite in stageClip —
  /// on body spans and before any non-continuity blend. A
  /// continuity window instead applies them after its
  /// foreground-over-plate composite (renderTransition), so the
  /// plate is effected exactly as it is in the body spans. They ride
  /// INSIDE this descriptor, so they inherit its transport for
  /// free: mvmtSingleClip / mvmtCoreTransition on the instruction
  /// (carriedCopy in MvmtCompositorModule.swift, copy AND
  /// mutableCopy) and the preview span registry's fallback copy
  /// of those same descriptors. No separate instruction field,
  /// no global slot. Empty = no effects, historical path.
  var videoEffects: [MvmtVideoEffectSpec] = []
}

/// One boundary's GPU transition, spanning [start, end] =
/// [boundary-h, boundary+h] composition seconds. Progress is
/// derived from the request's composition time — frame-exact and
/// identical in preview and export.
struct MvmtTransitionDescriptor {
  var kind: MvmtTransitionKind
  var startSeconds: Double
  var endSeconds: Double
  /// Effect strength 0..1 (bridge transitionInIntensity).
  var intensity: Double
  /// Travel direction (bridge transitionInDirection).
  var direction: String
  /// Deterministic seed: boundaryFrame XOR kindHash.
  var seed: Int
  /// backgroundContinuity == 'stable' on the bridge.
  var backgroundContinuity: Bool
  /// Absolute composition seconds at which the background plate
  /// hard-swaps (location jump-cut on the beat), nil = blend.
  var locationJumpCutSeconds: Double?
  /// Resolved catalog params (bridge transitionInParamsJson, parsed
  /// by the builder). Numbers/strings/bools flattened to strings +
  /// numeric accessor — kernels read only the keys they declare.
  var params: [String: String] = [:]
  /// Stored easing name (kebab, architecture §3); nil = kind default.
  var easing: String? = nil
  var motionBlur: Double? = nil
  var focalX: Double? = nil
  var focalY: Double? = nil
  var colorHex: String? = nil
  /// Beat-aligned peak time (architecture §5); nil = window centre.
  /// Progress warps so p = 0.5 exactly here; endpoints unchanged.
  var peakSeconds: Double? = nil
  /// Background mode bridge value ('continuity' etc.); the
  /// continuity Bool above is the resolved stable-plate form.
  var backgroundMode: String? = nil
  var outgoing: MvmtClipLayerDescriptor

  func paramNumber(_ key: String) -> Double? {
    params[key].flatMap { Double($0) }
  }

  func param(_ key: String, default fallback: Double) -> Double {
    paramNumber(key) ?? fallback
  }

  func paramBool(_ key: String, default fallback: Bool = false) -> Bool {
    // Bridge JSON bools flatten to "1"/"0" via "\(v)" on NSNumber,
    // and to "true"/"false" if a hand-built request sends strings.
    switch params[key] {
    case "1", "true": return true
    case "0", "false": return false
    default: return fallback
    }
  }

  /// Focal point in canvas coordinates (bridge focalX/focalY are
  /// 0..1, y DOWN in UI space; CI is y-up, so Y flips). Absent =
  /// frame centre, the historical pivot for every kernel.
  func focalPoint(extent: CGRect) -> CGPoint {
    let fx = max(0, min(1, focalX ?? 0.5))
    let fy = max(0, min(1, focalY ?? 0.5))
    return CGPoint(
      x: extent.minX + CGFloat(fx) * extent.width,
      y: extent.minY + CGFloat(1 - fy) * extent.height)
  }
  var incoming: MvmtClipLayerDescriptor

  func progress(at seconds: Double) -> Double {
    let span = endSeconds - startSeconds
    guard span > 0, seconds.isFinite else { return 0 }
    var raw = max(0, min(1, (seconds - startSeconds) / span))
    if let peakSeconds {
      // Piecewise-linear warp: peak lands at p = 0.5, endpoints fixed.
      let peakRaw = max(0.05, min(0.95, (peakSeconds - startSeconds) / span))
      raw = raw < peakRaw
        ? 0.5 * raw / peakRaw
        : 0.5 + 0.5 * (raw - peakRaw) / (1 - peakRaw)
    }
    return MvmtTransitionRenderer.eased(raw, easing: easing ?? kind.defaultEasing)
  }
}

// MARK: Preview before/after compare (Scene tab, preview-only)

/// Scene-tab compare mode: hold-to-view-original, or the latched
/// Original / Matte / Split chips (src/lib/previewCompare.ts).
/// PREVIEW-ONLY by construction: the builder creates the state
/// only for preview builds and installs it on that preview's own
/// instructions (audit P0-1 discipline — no global slot, so a
/// concurrent export or second preview can never read it); export
/// instructions carry nil and the renderer additionally forces
/// .off on mvmtForExport instructions. The stage already builds
/// original + matte + composite in one frame graph, so compare
/// costs no second preview instance and no second decode: split
/// composites original-left / composite-right in the same frame.
enum MvmtPreviewCompareMode: String {
  case off
  case original
  case matte
  case split
}

/// One frame's compare reading (value copy — a divider drag
/// mid-frame can never tear a single render).
struct MvmtPreviewCompareSnapshot {
  var mode: MvmtPreviewCompareMode = .off
  /// Divider position, fraction of canvas width (original left).
  var splitX: Double = 0.5

  static let off = MvmtPreviewCompareSnapshot()
}

/// Live compare state for ONE preview composition. JS mutates it
/// through setPreviewCompare (chip tap / press-hold / divider
/// drag); the compositor queue reads a snapshot per frame.
/// Lock-guarded: writers are bridge calls, readers render frames.
final class MvmtPreviewCompareState {
  private let lock = NSLock()
  private var snapshot: MvmtPreviewCompareSnapshot

  init(mode: String?, splitX: Double) {
    snapshot = MvmtPreviewCompareSnapshot(
      mode: mode.flatMap { MvmtPreviewCompareMode(rawValue: $0) } ?? .off,
      splitX: Self.clampedSplitX(splitX))
  }

  func set(mode: String, splitX: Double) {
    lock.lock()
    snapshot = MvmtPreviewCompareSnapshot(
      mode: MvmtPreviewCompareMode(rawValue: mode) ?? .off,
      splitX: Self.clampedSplitX(splitX))
    lock.unlock()
  }

  func current() -> MvmtPreviewCompareSnapshot {
    lock.lock()
    defer { lock.unlock() }
    return snapshot
  }

  private static func clampedSplitX(_ value: Double) -> Double {
    value.isFinite ? max(0, min(1, value)) : 0.5
  }
}

/// Animate-switch morph snapshot (value copy per frame).
/// amount nil = no morph (animate bool + native per-run bloom);
/// takeIds empty = every poster clip, else only those takes.
struct MvmtPosterMorphSnapshot {
  var amount: Double? = nil
  var takeIds: Set<String> = []

  func applies(toTakeId takeId: String) -> Bool {
    amount != nil && (takeIds.isEmpty || takeIds.contains(takeId))
  }
}

/// Live animate-switch morph state for ONE preview composition.
/// JS mutates it through setPreviewPosterMorph at rAF rate while
/// the Background panel switch flips (still AND loop posters);
/// the compositor reads a snapshot per frame and overrides
/// poster.animationAmount on in-scope clips. Preview-only by
/// construction, exactly like MvmtPreviewCompareState: the
/// builder creates it only for preview builds, export
/// instructions carry nil, and the renderer forces nil on
/// mvmtForExport instructions. Lock-guarded.
final class MvmtPosterMorphState {
  private let lock = NSLock()
  private var snapshot: MvmtPosterMorphSnapshot

  init(amount: Double?, takeIds: [String]) {
    snapshot = MvmtPosterMorphSnapshot(
      amount: Self.clampedAmount(amount), takeIds: Set(takeIds))
  }

  func set(amount: Double?, takeIds: [String]) {
    lock.lock()
    snapshot = MvmtPosterMorphSnapshot(
      amount: Self.clampedAmount(amount), takeIds: Set(takeIds))
    lock.unlock()
  }

  func current() -> MvmtPosterMorphSnapshot {
    lock.lock()
    defer { lock.unlock() }
    return snapshot
  }

  private static func clampedAmount(_ value: Double?) -> Double? {
    guard let value, value.isFinite, value >= 0 else { return nil }
    return min(1, value)
  }
}

// MARK: Renderer

/// Per-compositor-instance transition renderer. Owns the reused
/// CIFilter cache, the Vision segmentation request, background
/// image/video-frame caches and the mask cache — nothing is
/// allocated per frame beyond CIImage graph nodes (audit P1-4
/// discipline). Requests arrive serially per compositor instance,
/// the same assumption the grade filter cache already relies on;
/// shared caches are lock-guarded regardless.
///
/// Byte-budgeted LRU for retained CIImage graphs (adaptive/memory
/// audit, docs/audits/ai-isolation-adaptive.md). The renderer's
/// caches used to cap by ENTRY COUNT with a removeAll cliff — 32
/// video plate frames is ~266 MB at a 1080×1920 preview canvas
/// and ~1 GB at a 4K export canvas, and 16 still plates can pin
/// 16 full-res user photos. Entries now carry an estimated
/// decoded byte cost (extent × 4; source extent for stills) and
/// evict oldest-first past the budget; a single entry larger than
/// the budget is still kept (evicting the frame being rendered
/// helps no one). CIImage graphs are lazy, so the estimate is
/// the retained source's decoded size, not a guarantee of
/// resident bytes — the budget bounds retention, which is what
/// the count cap failed to do.
final class MvmtByteCache<Value> {
  private let lock = NSLock()
  private var entries: [String: Value] = [:]
  private var costs: [String: Int] = [:]
  private var order: [String] = []
  private var totalBytes = 0
  let budgetBytes: Int

  init(budgetBytes: Int) {
    self.budgetBytes = budgetBytes
  }

  func get(_ key: String) -> Value? {
    lock.lock()
    defer { lock.unlock() }
    guard let value = entries[key] else { return nil }
    // Touch: a hit is the most-recently-used entry now.
    if let index = order.firstIndex(of: key) {
      order.remove(at: index)
      order.append(key)
    }
    return value
  }

  func set(_ key: String, _ value: Value, estimatedBytes: Int) {
    lock.lock()
    defer { lock.unlock() }
    if let old = costs[key] {
      totalBytes -= old
      if let index = order.firstIndex(of: key) { order.remove(at: index) }
    }
    entries[key] = value
    costs[key] = max(1, estimatedBytes)
    order.append(key)
    totalBytes += max(1, estimatedBytes)
    // Entry cap too: tiny-cost negative entries (live-mask
    // misses at 1 KB) could otherwise accumulate ~24k entries
    // against the byte budget, making every get/set O(n).
    while (totalBytes > budgetBytes || order.count > 512), order.count > 1 {
      let oldest = order.removeFirst()
      entries.removeValue(forKey: oldest)
      totalBytes -= costs.removeValue(forKey: oldest) ?? 0
    }
  }

  func purge() {
    lock.lock()
    entries.removeAll()
    costs.removeAll()
    order.removeAll()
    totalBytes = 0
    lock.unlock()
  }

  /// Estimated decoded cost of a canvas-sized RGBA image.
  /// Clamped in Double first: Int() of a huge/infinite extent
  /// product traps, and this is only cache accounting.
  static func rgbaBytes(width: Double, height: Double) -> Int {
    let w = width.isFinite ? min(16384, max(1, width)) : 1
    let h = height.isFinite ? min(16384, max(1, height)) : 1
    return Int(w * h) * 4
  }
}

final class MvmtTransitionRenderer {
  /// Serializes frame renders on THIS instance. Every slot in
  /// here (filter caches, per-side refiners/engines, the shared
  /// live segmentation request) assumes one frame graph at a
  /// time; AVFoundation does not guarantee startRequest calls
  /// on one compositor instance are serial, and two concurrent
  /// frames would race the dictionaries and the Vision request
  /// (results overwritten mid-read) — a crash/corruption race
  /// that only appears once masking makes frames expensive
  /// enough to overlap. Preview and export own separate
  /// renderer instances, so this never serializes across them.
  private let renderLock = NSLock()
  /// Serializes the LIVE interim Vision perform across ALL
  /// renderer instances (preview + export + a second preview):
  /// renderLock is per instance, so two instances could run
  /// live segmentation concurrently and contend for GPU/ANE
  /// with each other. PersonMaskEngine's personMaskVisionLock
  /// is private to that file, so this cannot join the HQ
  /// precompute's lock — live-vs-precompute concurrency is
  /// unchanged; only duplicate live requests are serialized.
  /// Blocking (never try-lock-and-drop): a dropped live mask
  /// would flash the unmasked frame, an output change. Held
  /// only around handler.perform; the per-instance request's
  /// results are read afterwards under renderLock, before any
  /// next perform on that request can start.
  private static let liveVisionLock = NSLock()
  private var filters: [String: CIFilter] = [:]
  /// Creative-catalog effects (TransitionCreative.swift), same
  /// per-instance serial discipline as the filter cache above.
  private let creativeEngine = CreativeTransitionEngine()
  private var segmentationRequest: VNGeneratePersonSegmentationRequest?
  /// Downscales oversized source frames before live Vision
  /// (see segmentationInput). Only touched under renderLock.
  private let segmentationContext = CIContext(options: [.useSoftwareRenderer: false])
  /// Live-mask cache; a nil image is a NEGATIVE entry (Vision
  /// found no person / failed for that source bucket) so an
  /// empty room does not re-run full-res Vision every frame.
  private struct CachedLiveMask {
    var image: CIImage?
    var coverage: Double
    /// When this entry was stored. NEGATIVE entries (image
    /// nil) expire after `liveNegativeTTLSeconds`: a transient
    /// Vision failure / momentarily-missed person must not pin
    /// that source bucket unmasked for the renderer's lifetime.
    /// Positive entries are a deterministic function of the
    /// source frame and do not expire.
    var storedAt = Date()
  }
  /// Negative live-mask TTL (aligns with the plate-miss TTL).
  static let liveNegativeTTLSeconds = 5.0
  /// Per-instance byte budgets (see MvmtByteCache): live
  /// compositors are few (preview + export), and the memory-
  /// warning purge reaches every registered instance below.
  private let maskCache = MvmtByteCache<CachedLiveMask>(budgetBytes: 24_000_000)
  /// Live no-person hysteresis per take (masking critic P1-6):
  /// true while the live matte is trusted. Enter unmasked below
  /// `maskCoverageFloor`, re-enter masked above
  /// `maskCoverageRecover` — the band between keeps the previous
  /// decision, so a borderline matte cannot flicker. Live is
  /// the interim path while a cache prepares (export gates on
  /// precomputed masks, whose guard is a deterministic
  /// function of source time) and the fallback when a present
  /// cache fails to DECODE (precomputedMask); a healthy cache
  /// — including a valid empty matte, which stages plate-only
  /// with no live churn — never reaches this state. Reset in
  /// purgeCaches so stale distrust cannot outlive its matte.
  private var liveMaskTrustedByTake: [String: Bool] = [:]
  /// Coverage (mean matte alpha) below which a matte is treated
  /// as no-person: 0.3% of frame is a sliver, not a performer.
  /// What that means depends on the matte's provenance: a valid
  /// PRECOMPUTED matte under the floor (with smoothed coverage
  /// also low) is believed — nobody there, plate-only stage; a
  /// LIVE interim matte under the floor is distrusted instead
  /// (fast Vision false negatives must not erase a performer
  /// while the cache prepares), so live degrades to the
  /// unmasked frame via the hysteresis above.
  static let maskCoverageFloor = 0.003
  /// Smoothed (±0.2 s) coverage must also be under this for the
  /// precomputed guard to trip — sustained absence, not a dip.
  static let maskCoverageSmoothedFloor = 0.006
  /// Live hysteresis recovery threshold (see liveMaskTrusted).
  static let maskCoverageRecover = 0.012
  /// Guards liveMaskTrustedByTake (the byte caches lock themselves).
  private let cacheLock = NSLock()
  private let backgroundImageCache = MvmtByteCache<CIImage>(budgetBytes: 48_000_000)
  private let videoFrameCache = MvmtByteCache<CIImage>(budgetBytes: 64_000_000)
  /// Short-TTL negative cache for failed background plates: a
  /// corrupt/missing plate otherwise re-opens the file every
  /// frame. 5s TTL so a plate that lands (bundled URI resolves)
  /// recovers quickly; capped so keys cannot grow unbounded.
  private var plateMisses: [String: Date] = [:]
  private func plateMissed(_ key: String) -> Bool {
    cacheLock.lock(); defer { cacheLock.unlock() }
    guard let at = plateMisses[key] else { return false }
    if Date().timeIntervalSince(at) > 5 { plateMisses[key] = nil; return false }
    return true
  }
  private func notePlateMiss(_ key: String) {
    cacheLock.lock(); defer { cacheLock.unlock() }
    if plateMisses.count > 512 { plateMisses.removeAll() }
    plateMisses[key] = Date()
  }
  /// Render-time mask failures already surfaced, by
  /// take|reason, so a per-frame failure reports once per
  /// renderer instead of logging at frame rate. Guarded by
  /// cacheLock; cleared with the caches on memory pressure.
  private var reportedMaskFailures: Set<String> = []
  /// Surface a render-time mask failure through the existing
  /// mask status channel: PersonMaskEngine.recordFailure is
  /// what statusJSON reports as failureReason when the take's
  /// cache is missing (the JS retry/detail path reads it), and
  /// it NSLogs. The record is cleared once the take's cache
  /// reports ready, so a transient interim live-miss does not
  /// stick as a prep failure after a successful bake; until
  /// then it keeps surfacing. Proven nobody-there never
  /// reaches here — only failures do — so plate-only pixels
  /// are never a quiet fallback. Throttled to once per
  /// take+reason per renderer.
  private func noteMaskFailure(takeId: String, reason: String) {
    let key = "\(takeId)|\(reason)"
    cacheLock.lock()
    if reportedMaskFailures.count > 512 { reportedMaskFailures.removeAll() }
    let firstReport = reportedMaskFailures.insert(key).inserted
    cacheLock.unlock()
    guard firstReport else { return }
    if takeId.isEmpty {
      NSLog("[MVMT] person mask render failure reason=%@", reason)
    } else {
      PersonMaskEngine.recordFailure(takeId: takeId, reason: reason)
    }
  }
  /// Clone-take asset metadata (duration + natural size +
  /// preferred transform) by URI: sandbox take files are
  /// immutable, so this never invalidates; capped like the
  /// negative cache. Guarded by cacheLock.
  private var cloneMetaCache: [String: (duration: Double, naturalSize: CGSize, preferredTransform: CGAffineTransform)] = [:]
  /// Cached AVURLAsset + AVAssetImageGenerator per video /
  /// clone plate URI (bounded LRU, 4 entries): every uncached
  /// 30fps bucket used to build a fresh asset + generator and
  /// re-read duration / track size synchronously. The key
  /// carries a file fingerprint (modification time + size for
  /// file URLs) so a plate file replaced in place at the same
  /// URI misses and rebuilds instead of serving the old asset
  /// until eviction. Generator settings (preferred-transform,
  /// maximumSize, tolerances) differ between the video-plate
  /// and clone paths and are re-applied by each caller before
  /// every copy; renders are serial per instance (renderLock)
  /// and each instance owns its cache, so no two callers can
  /// mutate one generator concurrently. Guarded by cacheLock;
  /// a decode/load failure evicts the entry so the next frame
  /// retries with a fresh asset exactly as before.
  private struct PlateGeneratorEntry {
    var key: String
    var asset: AVURLAsset
    var generator: AVAssetImageGenerator
    var duration: Double?
    var trackDisplaySize: CGSize?
    var metadataLoaded: Bool
  }
  private var plateGenerators: [String: PlateGeneratorEntry] = [:]
  private var plateGeneratorOrder: [String] = []
  /// Pixel-buffer pools for the live-Vision downscale
  /// (segmentationInput), keyed by target size, bounded to 2
  /// sizes. The pooled buffer is only lent to Vision for one
  /// perform and released back to the pool when the caller's
  /// reference drops; maximum buffer age lets the pool shed
  /// idle buffers instead of pinning a 1920-edge BGRA frame
  /// for the renderer's lifetime. Guarded by cacheLock.
  private var segmentationPools: [String: CVPixelBufferPool] = [:]
  private var segmentationPoolOrder: [String] = []

  // Weak registry so a memory warning can purge every live
  // renderer's retained graphs (AdaptivePreviewQuality observer).
  private static let registryLock = NSLock()
  private static var registry: [ObjectIdentifier: WeakRendererBox] = [:]

  private final class WeakRendererBox {
    weak var renderer: MvmtTransitionRenderer?
    init(_ renderer: MvmtTransitionRenderer) { self.renderer = renderer }
  }

  init() {
    Self.registryLock.lock()
    Self.registry = Self.registry.filter { $0.value.renderer != nil }
    Self.registry[ObjectIdentifier(self)] = WeakRendererBox(self)
    Self.registryLock.unlock()
  }

  func purgeCaches() {
    maskCache.purge()
    backgroundImageCache.purge()
    videoFrameCache.purge()
    cacheLock.lock()
    // Hysteresis state must not outlive the caches it judged:
    // a take left "untrusted" by a purged live matte would
    // otherwise stay unmasked until coverage cleared the
    // higher recover threshold on some later frame.
    liveMaskTrustedByTake.removeAll()
    reportedMaskFailures.removeAll()
    cloneMetaCache.removeAll()
    // Dropping the references is enough: a generator / pool
    // buffer a render is holding right now stays alive on its
    // local reference and is released when that frame finishes.
    plateGenerators.removeAll()
    plateGeneratorOrder.removeAll()
    segmentationPools.removeAll()
    segmentationPoolOrder.removeAll()
    cacheLock.unlock()
  }

  /// The cached asset + generator for one plate URI, building
  /// (and LRU-bounding) the entry on a miss. See
  /// plateGenerators for the key / mutation discipline.
  private func plateGeneratorEntry(uri: String) -> PlateGeneratorEntry {
    let url = Self.resolveURL(uri)
    var key = uri
    if url.isFileURL,
      let attributes = try? FileManager.default.attributesOfItem(
        atPath: url.path)
    {
      let modified = (attributes[.modificationDate] as? Date)?
        .timeIntervalSince1970 ?? 0
      let size = (attributes[.size] as? NSNumber)?.int64Value ?? -1
      key = "\(uri)|\(modified)|\(size)"
    }
    cacheLock.lock()
    if let hit = plateGenerators[key] {
      if let index = plateGeneratorOrder.firstIndex(of: key) {
        plateGeneratorOrder.remove(at: index)
        plateGeneratorOrder.append(key)
      }
      cacheLock.unlock()
      return hit
    }
    cacheLock.unlock()
    // Build outside the lock: asset/generator construction on
    // a pathological URL must never raise with cacheLock held
    // (the render exception guard would catch it and every
    // later plate call would deadlock on the stranded lock).
    let asset = AVURLAsset(url: url)
    let entry = PlateGeneratorEntry(
      key: key, asset: asset,
      generator: AVAssetImageGenerator(asset: asset),
      duration: nil, trackDisplaySize: nil, metadataLoaded: false)
    cacheLock.lock()
    defer { cacheLock.unlock() }
    // Another path may have inserted while we built; keep the
    // stored entry so one key never has two live generators.
    if let hit = plateGenerators[key] { return hit }
    plateGenerators[key] = entry
    plateGeneratorOrder.append(key)
    while plateGeneratorOrder.count > 4 {
      let oldest = plateGeneratorOrder.removeFirst()
      plateGenerators.removeValue(forKey: oldest)
    }
    return entry
  }

  /// Record duration / track display size on a cached entry
  /// (video-plate path) so later buckets skip the synchronous
  /// asset property reads. Identity-checked: a purged or
  /// evicted entry is not resurrected.
  private func notePlateMetadata(
    entry: PlateGeneratorEntry, duration: Double,
    trackDisplaySize: CGSize?
  ) {
    cacheLock.lock()
    defer { cacheLock.unlock() }
    guard var stored = plateGenerators[entry.key],
      stored.generator === entry.generator
    else { return }
    stored.duration = duration
    stored.trackDisplaySize = trackDisplaySize
    stored.metadataLoaded = true
    plateGenerators[entry.key] = stored
  }

  /// Drop a cached entry after a load/decode failure so the
  /// next attempt builds a fresh asset + generator, matching
  /// the pre-cache retry behaviour.
  private func evictPlateGenerator(entry: PlateGeneratorEntry) {
    cacheLock.lock()
    defer { cacheLock.unlock() }
    guard plateGenerators[entry.key]?.generator === entry.generator
    else { return }
    plateGenerators.removeValue(forKey: entry.key)
    if let index = plateGeneratorOrder.firstIndex(of: entry.key) {
      plateGeneratorOrder.remove(at: index)
    }
  }

  /// Pool for one segmentation downscale target size, or nil
  /// when pool creation fails (caller falls back to a direct
  /// CVPixelBufferCreate, then to the source buffer).
  private func segmentationPool(
    width: Int, height: Int
  ) -> CVPixelBufferPool? {
    let key = "\(width)x\(height)"
    cacheLock.lock()
    if let hit = segmentationPools[key] {
      if let index = segmentationPoolOrder.firstIndex(of: key) {
        segmentationPoolOrder.remove(at: index)
        segmentationPoolOrder.append(key)
      }
      cacheLock.unlock()
      return hit
    }
    cacheLock.unlock()
    var created: CVPixelBufferPool?
    let poolAttributes: [String: Any] = [
      kCVPixelBufferPoolMaximumBufferAgeKey as String: 5.0
    ]
    let bufferAttributes: [String: Any] = [
      kCVPixelBufferWidthKey as String: width,
      kCVPixelBufferHeightKey as String: height,
      kCVPixelBufferPixelFormatTypeKey as String:
        kCVPixelFormatType_32BGRA,
      kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any](),
    ]
    guard
      CVPixelBufferPoolCreate(
        nil, poolAttributes as CFDictionary,
        bufferAttributes as CFDictionary, &created)
        == kCVReturnSuccess,
      let pool = created
    else { return nil }
    cacheLock.lock()
    defer { cacheLock.unlock() }
    if let hit = segmentationPools[key] { return hit }
    segmentationPools[key] = pool
    segmentationPoolOrder.append(key)
    while segmentationPoolOrder.count > 2 {
      let oldest = segmentationPoolOrder.removeFirst()
      segmentationPools.removeValue(forKey: oldest)
    }
    return pool
  }

  static func purgeAllCaches() {
    registryLock.lock()
    let live = registry.values.compactMap { $0.renderer }
    registry = registry.filter { $0.value.renderer != nil }
    registryLock.unlock()
    live.forEach { $0.purgeCaches() }
  }
  /// Poster/stencil person modes (PosterStencil.swift) — owns its
  /// own MaskEdgeRefiner; used only when a clip's background
  /// carries an active render mode. PER SIDE (index 0 outgoing /
  /// single, 1 incoming): a transition stages BOTH clips into one
  /// lazy CI graph, and a CIFilter's outputImage reads the
  /// filter's CURRENT params at render time — one shared refiner
  /// would retroactively restage the outgoing clip with the
  /// incoming clip's mask/params (masking QA P0-4).
  private let posterStencils = [PosterStencilRenderer(), PosterStencilRenderer()]
  /// Normal masked composite refinement (MaskEdgeQuality.swift):
  /// levels + solid core (no fade-through), guided edge snap,
  /// choke, feather, despill, light wrap, premultiplied blend
  /// (no background bleed). Per side, same P0-4 discipline.
  private let edgeRefiners = [MaskEdgeRefiner(), MaskEdgeRefiner()]
  /// Pro compositing match (CompositeMatch.swift): contact/
  /// ambient shadow + plate colour match. Per side, same
  /// P0-4 discipline as the refiners.
  private let proCompositors = [ProCompositor(), ProCompositor()]
  /// Animated still-poster shader stage (PosterAnimation.swift).
  /// Per side like the refiners above, plus a third instance for
  /// the continuity-shared plate (slotSide "plate"), which is
  /// built in the same graph as both staged sides.
  private let posterAnimators = [
    PosterAnimator(), PosterAnimator(), PosterAnimator(),
  ]

  // MARK: Entry points (called from the compositors)

  /// Render this request's frame if it falls in a GPU transition
  /// window or a mask/background body span; nil = not ours, the
  /// caller runs its legacy layer composite. Never throws, never
  /// raises: the whole body is exception-guarded.
  func render(
    request: AVAsynchronousVideoCompositionRequest, extent: CGRect
  ) -> CIImage? {
    renderLock.lock()
    defer { renderLock.unlock() }
    var result: CIImage?
    let exception = MvmtExceptionGuard.catching { [self] in
      result = renderGuarded(request: request, extent: extent)
    }
    // Nil = caller falls through to the legacy layer composite:
    // the unmasked foreground, never black, never a crash.
    if exception != nil { return nil }
    return result?.cropped(to: extent)
  }

  private func renderGuarded(
    request: AVAsynchronousVideoCompositionRequest, extent: CGRect
  ) -> CIImage? {
    let seconds = request.compositionTime.seconds
    guard seconds.isFinite,
      extent.width.isFinite, extent.height.isFinite,
      extent.width > 0, extent.height > 0,
      extent.width <= 8192, extent.height <= 8192
    else { return nil }

    var transition: MvmtTransitionDescriptor?
    var single: MvmtClipLayerDescriptor?
    var forExport = false
    var paramsInstalled = false
    var compare = MvmtPreviewCompareSnapshot.off
    var morph = MvmtPosterMorphSnapshot()
    if let instruction =
      request.videoCompositionInstruction as? MvmtVideoCompositionInstruction,
      instruction.mvmtParamsInstalled
    {
      transition = instruction.mvmtCoreTransition
      single = instruction.mvmtSingleClip
      forExport = instruction.mvmtForExport
      paramsInstalled = true
      // Compare state exists only on preview instructions; the
      // forExport force-off is the belt to that braces — an export
      // frame renders the composite whatever it was handed.
      if !forExport {
        compare = instruction.mvmtCompare?.current() ?? .off
        morph = instruction.mvmtPosterMorph?.current() ?? MvmtPosterMorphSnapshot()
      }
    }
    if !paramsInstalled,
      let base =
        request.videoCompositionInstruction as? AVVideoCompositionInstruction,
      let span = MvmtPreviewSpanStore.lookup(
        instruction: base, renderSize: extent.size)
    {
      // Player-item copy stripped the subclass fields (device
      // 2026-12-25: transitions rendered in export, hard cuts in
      // preview). Recover THIS span's descriptor from the preview
      // registry — keyed by exact time range + tracks + transforms
      // + render size, installed only by preview builds — instead
      // of degrading to the plain layer composite. Export
      // instructions carry paramsInstalled and never reach here.
      transition = span.transition
      single = span.singleClip
      forExport = false
      paramsInstalled = true
      compare = span.compare?.current() ?? .off
      morph = span.posterMorph?.current() ?? MvmtPosterMorphSnapshot()
    }
    // Adaptive preview tier (AdaptivePreviewQuality.swift): only a
    // provable preview adapts. Export and transcode render .full —
    // the delivered file always gets the full refiner.
    let tier = AdaptivePreviewQuality.shared.tier(
      isPreview: paramsInstalled && !forExport)

    if let transition {
      return renderTransition(
        transition, request: request, seconds: seconds, extent: extent,
        forExport: forExport, tier: tier, compare: compare, morph: morph)
    }
    if let single {
      guard let staged = stageClip(
        single, request: request, seconds: seconds, extent: extent,
        splitForeground: false,
        // Matte view needs the mask even on a background-less clip
        // (the builder gives those body spans a descriptor in
        // preview builds when any clip carries a background).
        needsMask: single.background != nil || compare.mode == .matte, side: 0,
        forExport: forExport, tier: tier, compare: compare, morph: morph)
      else { return nil }
      return applyCompare(staged, compare: compare, extent: extent)
    }
    return nil
  }

  // MARK: Per-clip stage (mask + background FIRST)

  /// One clip after its mask/background stage. `foreground` is
  /// premultiplied with the person mask as alpha (opaque when no
  /// split was requested); `background` is the plate behind it
  /// (the replacement background, or the raw frame when splitting
  /// a clip with no background set); `composited` is the finished
  /// clip frame transitions normally blend.
  private struct StagedClip {
    var foreground: CIImage
    var background: CIImage
    var composited: CIImage
    var mask: CIImage?
    /// Unmasked footage as filmed (canvas transform only — no
    /// light match, placement or counter-parallax):
    /// the "before" of the Scene-tab compare. Always the raw frame.
    var original: CIImage
    /// B/W matte for the compare Matte chip (white = person),
    /// built only while matte mode is on: the refined alpha the
    /// composite cut with (normal path), else the placed input
    /// matte (person-effect modes / background-less clips). Nil =
    /// no usable matte this frame (compare shows black).
    var matte: CIImage? = nil
  }

  /// Stage one clip, then apply its whole-frame video effects
  /// (VideoEffects.swift) to the staged composite. Body spans
  /// (renderGuarded's single clip), transition endpoints, a
  /// degraded one-sided window, and both sides of a
  /// non-continuity blend all read that effected `composited`,
  /// so an effect can never show in the body and vanish inside
  /// a transition window, in preview or export. The ONE
  /// exception is a continuity window's interior pair:
  /// renderTransition passes applyVideoEffects=false, blends
  /// the uneffected split foregrounds over the plate, and only
  /// then effects the finished foreground-over-plate composite
  /// (crossfading the two clips' effect lists by progress).
  /// Effecting the split foreground alone left the plate clean
  /// inside the window while the body spans effect plate +
  /// person together — a visible pop at both edges for any
  /// colour/blur/grain/shake effect.
  ///
  /// Pipeline order: mask/background stage FIRST, video effects
  /// over the finished staged frame, transition blend after, Look
  /// grade last (the compositor grades the core image). Effects
  /// land on `composited` only; `foreground` is the uneffected
  /// premultiplied person layer the continuity blend reads.
  /// `original` / `matte` are never effected: compare Original is
  /// the raw frame by definition, and split compare's right half
  /// is the effected composite. Original/matte compare frames
  /// never read `composited`, so effects are skipped outright
  /// there rather than building a graph nobody renders.
  ///
  /// Clip-local time is composition seconds minus the segment
  /// start, UNCLAMPED: inside a transition window the incoming
  /// head reads negative local time and the outgoing tail
  /// extension reads past the segment end, which is exactly the
  /// window semantics VideoEffects.swift defines (sustained
  /// effects identity outside their window, entrance/exit holds
  /// clamp) — clamping here would restart/freeze an effect at
  /// the window edge instead of letting it ride through.
  private func stageClip(
    _ clip: MvmtClipLayerDescriptor,
    request: AVAsynchronousVideoCompositionRequest,
    seconds: Double,
    extent: CGRect,
    splitForeground: Bool,
    needsMask: Bool,
    side: Int,
    forExport: Bool = false,
    tier: PreviewQualityTier = .full,
    compare: MvmtPreviewCompareSnapshot = .off,
    morph: MvmtPosterMorphSnapshot = MvmtPosterMorphSnapshot(),
    applyVideoEffects: Bool = true
  ) -> StagedClip? {
    guard
      var staged = stageClipMaskBackground(
        clip, request: request, seconds: seconds, extent: extent,
        splitForeground: splitForeground, needsMask: needsMask,
        side: side, forExport: forExport, tier: tier,
        compare: compare, morph: morph)
    else { return nil }
    guard applyVideoEffects, !clip.videoEffects.isEmpty,
      compare.mode != .original, compare.mode != .matte
    else { return staged }
    let clipLocalSeconds = seconds - clip.clipStartSeconds
    // ciContext nil: apply() returns a lazy graph and the caller
    // (LookVideoCompositor) renders it — see VideoEffects.swift.
    staged.composited = MvmtVideoEffects.apply(
      staged.composited, effects: clip.videoEffects,
      clipLocalTime: clipLocalSeconds, canvasSize: extent.size,
      ciContext: nil)
    return staged
  }

  /// Plate-only stage with NO source frame (the degenerate
  /// metadata bail in stageClipMaskBackground): the same keyframed/morphed plate
  /// construction the mask stage runs — keyframes, morph,
  /// plate clock — with sourceFrame nil (a blurred plate
  /// degrades to its dim neutral, backgroundImage's no-frame
  /// spelling). backgroundOpacity is NOT applied: it is a
  /// plate-over-room blend and there is no trustworthy room
  /// frame to blend over, so the plate stands opaque rather
  /// than ghosting a broken frame through. Foreground empty,
  /// mask nil, original = plate (compare has no honest raw
  /// frame to show for this clip).
  private func plateOnlyStage(
    _ clip: MvmtClipLayerDescriptor,
    seconds: Double,
    extent: CGRect,
    slot: String,
    forExport: Bool,
    tier: PreviewQualityTier,
    morph: MvmtPosterMorphSnapshot
  ) -> StagedClip? {
    guard var background = clip.background else { return nil }
    _ = background.applyKeyframes(
      clipStartSeconds: clip.clipStartSeconds, compositionSeconds: seconds)
    if morph.applies(toTakeId: clip.takeId), background.poster != nil {
      background.poster?.animationAmount = morph.amount
    }
    let posterAnimateMode = background.poster?.animate != nil
      || background.poster?.animationAmount != nil
    let clock = posterAnimateMode
      ? max(0, seconds - clip.posterRunStartSeconds)
      : clip.backgroundClockContinuous || (background.loopSeconds ?? 0) > 0
        ? seconds : max(0, seconds - clip.clipStartSeconds)
    let plate = backgroundImage(
      background, clockSeconds: clock, extent: extent, slotSide: slot,
      sourceFrame: nil, forExport: forExport, tier: tier)
    return StagedClip(
      foreground: CIImage(color: .clear).cropped(to: extent),
      background: plate, composited: plate, mask: nil,
      original: plate)
  }

  /// The mask/background stage proper (stageClip above wraps it
  /// with video effects). `side` is 0 for the outgoing/single
  /// clip, 1 for the incoming clip of a transition. It selects
  /// the per-side filter slots / refiner instances so the two
  /// staged clips in one frame graph never share a CIFilter
  /// instance (masking QA P0-4).
  private func stageClipMaskBackground(
    _ clip: MvmtClipLayerDescriptor,
    request: AVAsynchronousVideoCompositionRequest,
    seconds: Double,
    extent: CGRect,
    splitForeground: Bool,
    needsMask: Bool,
    side: Int,
    forExport: Bool = false,
    tier: PreviewQualityTier = .full,
    compare: MvmtPreviewCompareSnapshot = .off,
    morph: MvmtPosterMorphSnapshot = MvmtPosterMorphSnapshot()
  ) -> StagedClip? {
    let sideIndex = max(0, min(1, side))
    let slot = sideIndex == 0 ? "out" : "in"
    let edgeRefiner = edgeRefiners[sideIndex]
    let proCompositor = proCompositors[sideIndex]
    let posterStencil = posterStencils[sideIndex]
    guard let buffer = request.sourceFrame(byTrackID: clip.trackID) else {
      return nil
    }
    // Degenerate source/transform (corrupt take metadata, a
    // hand-built payload): never build a graph with
    // infinite/NaN extents for the render to choke on. With a
    // background set the plate does not depend on the broken
    // frame, so stage plate-only (below) instead of returning
    // nil — nil dropped the plate entirely and the legacy
    // composite flashed the raw room. Without a background
    // there is no plate to save: nil, legacy composite.
    let bufferWidth = CVPixelBufferGetWidth(buffer)
    let bufferHeight = CVPixelBufferGetHeight(buffer)
    let av = clip.avTransform
    guard bufferWidth > 0, bufferHeight > 0,
      bufferWidth <= 8192, bufferHeight <= 8192,
      av.a.isFinite, av.b.isFinite, av.c.isFinite, av.d.isFinite,
      av.tx.isFinite, av.ty.isFinite
    else {
      guard clip.background != nil,
        extent.width.isFinite, extent.height.isFinite,
        extent.width > 0, extent.height > 0,
        extent.width <= 8192, extent.height <= 8192
      else { return nil }
      noteMaskFailure(takeId: clip.takeId, reason: "render-degenerate-metadata")
      return plateOnlyStage(
        clip, seconds: seconds, extent: extent, slot: slot,
        forExport: forExport, tier: tier, morph: morph)
    }
    let source = CIImage(cvPixelBuffer: buffer)
    let ciTransform = Self.ciTransform(
      avTransform: clip.avTransform,
      sourceExtent: source.extent, renderSize: extent.size)
    // Uncropped placed frame: aspect-fill into a wider canvas
    // (portrait take -> 16:9/21:9) crops head/feet off `frame`;
    // a non-identity person placement (scale down / offset) can
    // only recover them from the uncropped subject + mask, so
    // those ride through placement and crop AFTER it (below).
    // Identity placement keeps the historical cropped graph.
    let fullFrame = source.transformed(by: ciTransform)
    let frame = fullFrame.cropped(to: extent)
    let placementRecovers: Bool = {
      guard let bg = clip.background else { return false }
      if (bg.personScale ?? 1) != 1 || (bg.personOffsetX ?? 0) != 0
        || (bg.personOffsetY ?? 0) != 0
      {
        return true
      }
      // Keyframed personScale: any frame may scale down.
      return bg.keyframes?.keys.contains { $0.param == "personScale" } ?? false
    }()

    // Compare Original (press-hold / chip): the raw frame IS the
    // answer — skip mask, plate and cleanup entirely, so holding
    // is cheaper than the composite it replaces. Transition
    // windows crossfade these originals (renderTransition).
    if compare.mode == .original {
      return StagedClip(
        foreground: frame, background: frame, composited: frame,
        mask: nil, original: frame)
    }

    // The matte is always person segmentation: read it
    // whenever a background, a split, or the transition
    // needs it.
    let wantsMask = needsMask || clip.background != nil || splitForeground
    var mask: CIImage?
    /// True when `mask` is the precomputed HQ matte (not the
    /// fast live interim): gates MaskEdgeParams.fineDetail.
    var maskFromCache = false
    /// True only for a VALID precomputed matte whose coverage
    /// guard tripped: the bake decoded fine and found nobody
    /// there (sustained near-zero). Distinct from every failure
    /// spelling (no cache / decode failure / live miss) in how
    /// it is reached, though both stage plate-only when a
    /// background is set (below). A nobody
    /// frame stages as plate-only (background set) or an empty
    /// split foreground over the raw frame (no background) —
    /// never the raw room behind a replacement background, and
    /// never live-Vision churn / provider invalidation for a
    /// matte that is telling the truth.
    var maskNobodyThere = false
    if wantsMask {
      // Precomputed masks first (PersonMaskEngine: offline
      // segmentation, temporally stabilised, cached — preview
      // and export read the same matte, zero per-frame Vision).
      // Live segmentation is only the interim fallback while a
      // take's cache is still preparing; once ready, both homes
      // use the cache. No feather blur here: MaskEdgeRefiner
      // (normal composite) and PosterStencilRenderer (stencil
      // modes) own choke/feather from the Edge slider —
      // pre-blurring would soften the core and let the plate
      // bleed through the subject.
      let precomputed = precomputedMask(
        clip: clip, seconds: seconds,
        sourceExtent: source.extent, ciTransform: ciTransform, extent: extent,
        cropToExtent: !placementRecovers)
      if precomputed.cachePresent {
        // Authoritative cache answer: a person matte, or
        // nobodyThere (valid empty matte — mask stays nil and
        // the stage below shows the plate, not the raw room).
        mask = precomputed.mask
        maskFromCache = precomputed.mask != nil
        maskNobodyThere = precomputed.nobodyThere
      } else {
        // No cache, OR a present-but-unusable one (maskImage
        // nil / decode failure — precomputedMask invalidates
        // that provider): live segmentation serves instead of
        // silently rendering unmasked behind a broken matte
        // forever. A coverage-guard trip is NOT in this branch:
        // a decoded matte that found nobody is believed (see
        // precomputedMask), so an empty room pays no live
        // Vision and never invalidates its own cache.
        // Same code path in preview and export; export's
        // prepare gate means a healthy cache is the norm there.
        mask = personMask(
          buffer: buffer, clip: clip, seconds: seconds,
          sourceExtent: source.extent, ciTransform: ciTransform, extent: extent,
          cropToExtent: !placementRecovers)
      }
    }

    guard var background = clip.background else {
      if maskNobodyThere {
        // No plate to show: the raw frame IS the background.
        // The split foreground is empty (transparent), so a
        // continuity blend crossfades the rooms/plates with no
        // phantom opaque person layer; composited is the frame
        // body spans and masked-kind fallbacks read.
        return StagedClip(
          foreground: CIImage(color: .clear).cropped(to: extent),
          background: frame, composited: frame, mask: nil,
          original: frame)
      }
      if splitForeground, let mask {
        let foreground = alphaMasked(
          frame, mask: mask, extent: extent, slot: "alphaMask|\(slot)")
        return StagedClip(
          foreground: foreground, background: frame,
          composited: frame, mask: mask, original: frame,
          matte: compareMatte(mask, compare: compare, extent: extent, slot: slot))
      }
      return StagedClip(
        foreground: frame, background: frame, composited: frame, mask: mask,
        original: frame,
        matte: compareMatte(mask, compare: compare, extent: extent, slot: slot))
    }

    // Background set but no person mask — a FAILURE (no cache
    // and live Vision failed/missed, or a decode failure whose
    // live fallback also missed) exactly like maskNobodyThere
    // (a valid matte proved nobody is there): fall through to
    // plate construction and return plate-only below. The
    // replacement background stays up with nobody in front of
    // it instead of the raw room flashing back for the frames
    // the matte could not be read. The pixels match the
    // nobody-there stage, but the failure is NOT silent: it
    // surfaces through the mask status channel (once per take
    // per renderer), where proven nobody-there never reports.
    if mask == nil, !maskNobodyThere {
      noteMaskFailure(takeId: clip.takeId, reason: "render-mask-unavailable")
    }

    // Keyframe automation: resolve this frame's values into the
    // background record before plate/subject read them (poster
    // glow/depth, person scale, edge, light match), and capture
    // effect intensity for the styled/natural mix below. Pure
    // function of composition time — preview == export.
    let effectIntensity = background.applyKeyframes(
      clipStartSeconds: clip.clipStartSeconds, compositionSeconds: seconds)

    // Live animate-switch morph (preview only): override the
    // amount on in-scope poster clips. Presence turns the
    // animate layer on at that amount even with animate:false —
    // that is what makes the switch-off settle expressible, for
    // loop plates too (plate clock scales by amount below).
    if morph.applies(toTakeId: clip.takeId), background.poster != nil {
      background.poster?.animationAmount = morph.amount
    }
    // Poster clock: animate-mode posters (still AND loop) read
    // the RUN-LOCAL clock — composition time minus the poster
    // run's start — so the same poster across adjacent clips
    // blooms once at the run start and its phase never restarts
    // at a cut, while a single clip (run start = clip start)
    // still blooms at its start. The shared continuity plate in
    // renderTransition reads the same run-local clock. Legacy
    // backgrounds keep their historical clocks: composition
    // under continuity / for loop plates, clip-local otherwise.
    let posterAnimateMode = background.poster?.animate != nil
      || background.poster?.animationAmount != nil
    let clock = posterAnimateMode
      ? max(0, seconds - clip.posterRunStartSeconds)
      : clip.backgroundClockContinuous || (background.loopSeconds ?? 0) > 0
        ? seconds : max(0, seconds - clip.clipStartSeconds)
    var plate = backgroundImage(
      background, clockSeconds: clock, extent: extent, slotSide: slot,
      sourceFrame: frame, forExport: forExport, tier: tier)
    // Background opacity: plate over the ORIGINAL frame,
    // before shadow/colour-match/person composite — everything
    // downstream (plate stats, contact shadow, light wrap,
    // StagedClip.background for continuity) reads the blended
    // plate the viewer actually sees. Premultiplied alpha
    // scale + over is the exact mix; opacity 1 (absent) adds
    // no graph node, untouched clips render byte-identically.
    // On the exact-original outline plate this is the identity
    // (plate == frame), so outline/clone cuts are unaffected.
    // EXCEPTION: mask FAILURE (mask nil, not proven
    // nobody-there) skips the blend — plate-over-frame at
    // opacity < 1 ghosted the unmasked person/room through
    // the plate-only stage. The plate stands opaque until a
    // matte (or a proven-empty one, whose room blend is the
    // intended translucency) exists again.
    let backgroundOpacity = background.resolvedBackgroundOpacity
    if backgroundOpacity < 0.999, mask != nil || maskNobodyThere {
      plate = alphaScaled(
        plate, factor: backgroundOpacity, slot: "bgOpacity|\(slot)")
        .composited(over: frame).cropped(to: extent)
    }
    if maskNobodyThere || mask == nil {
      // Plate-only stage: foreground empty, background and
      // composited are the plate exactly as built above
      // (keyframed poster values, morph and plate clock
      // applied; backgroundOpacity-over-frame only for proven
      // nobody-there — a mask failure's plate is opaque, see
      // the opacity note above).
      // No subject colour match, contact shadow, refiner or
      // person-effect/outline decor runs on a near-zero matte:
      // levels/dilation would amplify a sliver into a ghost.
      // Outline-only cuts are preserved by construction —
      // their plate is the exact original frame (blurred kind,
      // blur 0 + dim 0), so plate-only IS the untouched room
      // with no outline, as before. mask stays nil so masked
      // transition kinds take their whole-frame fallback over
      // the plate and compare Matte shows black.
      return StagedClip(
        foreground: CIImage(color: .clear).cropped(to: extent),
        background: plate, composited: plate, mask: nil,
        original: frame)
    }
    // Pro compositing match (CompositeMatch.swift): plate
    // statistics (16x16 downsample, cached per plate identity
    // + 0.5s plate-clock bucket) drive the person's colour-
    // temperature gains below and the shadow throw/intensity
    // once the final matte exists. Nil stats (failure) skip
    // colour match and use the fallback light direction.
    // Blurred-original plates skip colour match — the plate
    // IS the person's own room, its average would tint them
    // toward themselves.
    let compositeConfig = CompositeMatchResolved(record: background.composite)
    let plateStats: PlateStats? =
      compositeConfig.shadow > 0.001 || compositeConfig.colorMatch > 0.001
      ? proCompositor.plateStats(
        plate: plate,
        cacheKey: background.continuityIdentity
          + "|op\(Int((backgroundOpacity * 20).rounded()))"
          + "|\(clock.isFinite ? Int(floor(min(86_400, max(0, clock)) * 2)) : 0)"
          + "|\(Int(extent.width))x\(Int(extent.height))"
          + "|\(background.transparentPreview ?? false)|\(forExport)",
        extent: extent)
      : nil
    // Person placement (Editor → Frame): scale about the canvas
    // centre + offset, applied to subject AND mask together before
    // the alpha cut, so the silhouette moves as one layer. Identity
    // at defaults — untouched projects render exactly as before.
    let personScale = CGFloat(max(0.2, min(1.6, background.personScale ?? 1)))
    let personDX = CGFloat(max(-0.4, min(0.4, background.personOffsetX ?? 0))) * extent.width
    let personDY = -CGFloat(max(-0.4, min(0.4, background.personOffsetY ?? 0))) * extent.height
    // Subject starts uncropped when placement may recover the
    // aspect-fill crop (see fullFrame); colour match runs AFTER
    // placement+parallax below because it crops to extent — a
    // pointwise matrix, so the pixels inside extent are identical
    // either way, but cropping first would re-amputate the
    // recovered head/feet.
    var subject = placementRecovers ? fullFrame : frame
    var placedMask = mask
    // Placement + counter-parallax transforms, replayed onto a
    // clone-from-another-take subject below so both persons
    // ride the same framing (the clone layout then anchors
    // copies by centroid, PosterStencil stagedClone).
    var subjectTransforms: [CGAffineTransform] = []
    if personScale != 1 || personDX != 0 || personDY != 0 {
      let transform = Self.aboutCenter(
        extent: extent, scale: personScale,
        translation: CGPoint(x: personDX, y: personDY))
      subjectTransforms.append(transform)
      subject = subject.transformed(by: transform)
      placedMask = placedMask?.transformed(by: transform).cropped(to: extent)
    }
    // Keyframed scale can evaluate to exactly 1 on a frame whose
    // mask arrived uncropped: the refiner must only ever see an
    // extent-sized matte (a larger extent reads as a small mask
    // to upscale and would squash). No-op on the cropped path.
    placedMask = placedMask?.cropped(to: extent)
    // Moving-poster counter-parallax: the plate drifts one way
    // (backgroundImage), the masked person drifts 35% as far the
    // other way with a touch of scale so the subject's frame
    // edge never reveals. Pure function of the plate clock —
    // same phase in preview and export.
    if background.kind == "poster" || background.poster?.animate != nil
      || background.poster?.animationAmount != nil
    {
      let drift = Self.posterDrift(
        poster: background.poster, clockSeconds: clock, extent: extent,
        loopSeconds: background.loopSeconds)
      if drift != .zero {
        // Overscan scale eases with the amount (1 + 2%*amount):
        // a fixed 1.02 whenever drift was nonzero stepped the
        // subject ~2% at morph start/end. Legacy keeps 1.02.
        let anim = PosterAnimationResolved.resolve(
          poster: background.poster, clockSeconds: clock,
          loopSecondsHint: background.loopSeconds)
        let counter = Self.aboutCenter(
          extent: extent,
          scale: anim.legacy ? 1.02 : CGFloat(1 + 0.02 * anim.amount),
          translation: CGPoint(x: -drift.width * 0.35, y: -drift.height * 0.35))
        subjectTransforms.append(counter)
        subject = subject.transformed(by: counter)
        placedMask = placedMask?.transformed(by: counter).cropped(to: extent)
      }
    }
    // Subject colour: composite.colorMatch ONLY (plate-sampled).
    // lightMatch no longer tweaks the subject — it scales the
    // edge light wrap below (QA P1-5, one system each). After
    // placement (see above); cropped to extent here.
    if background.kind != "blurred" {
      subject = proCompositor.colorMatched(
        subject.cropped(to: extent), stats: plateStats,
        amount: compositeConfig.colorMatch, extent: extent)
    } else {
      subject = subject.cropped(to: extent)
    }
    // Defensive unwrap only: mask is non-nil by here (the
    // plate-only return above took every nil) and the
    // placement/parallax transforms preserve non-nil, so this
    // guard is unreachable in practice. If it ever trips,
    // plate-only — a set background never flashes the raw
    // room back.
    guard let finalMask = placedMask else {
      return StagedClip(
        foreground: CIImage(color: .clear).cropped(to: extent),
        background: plate, composited: plate, mask: nil,
        original: frame)
    }
    // Contact + ambient shadow over the plate, under the
    // person (CompositeMatch.swift). The grounded plate is
    // what every path below composites over AND what
    // StagedClip.background carries, so continuity/occlusion
    // splits keep the shadow; light wrap samples the grounded
    // plate, so the edge wrap darkens where the shadow falls
    // — physically consistent. Shadow off/failure = plate.
    // Exact-original plate (blurred kind, blur 0 + dim 0 — the
    // outline-only request): the room stays untouched, so no
    // contact/ambient shadow is burned into it either.
    let exactOriginalPlate = background.kind == "blurred"
      && (background.blurAmount ?? 0.65) <= 0
      && (background.dimAmount ?? 0.35) <= 0
    let groundedPlate = exactOriginalPlate
      ? plate
      : proCompositor.shadowedPlate(
        plate, mask: finalMask, stats: plateStats,
        config: compositeConfig, extent: extent)
    // Hair/fine-detail refinement only for a cached HQ person
    // matte (auto/accurate recipe): the fast live interim
    // keeps the legacy radii its fringe physics were tuned
    // for. Deterministic from the request + cache presence —
    // export always has the cache (prepare gate), ready
    // preview matches it exactly.
    let fineDetail = maskFromCache
      && (background.maskQuality == "auto" || background.maskQuality == "accurate")
    // Poster/stencil person modes through the refined core/soft
    // matte over the same plate — poster backgrounds included.
    // Foreground is `subject` (colour-matched, exactly what
    // the normal composite below uses), NOT the raw frame:
    // filmed-subject modes
    // (neon/splatter/sticker/echo/rgb-split) must respond to the
    // Light match slider like Natural does, and luminance modes
    // read the matched luminance (silhouette's constant fill is
    // the only mode the slider cannot move). Nil (kernel/matte
    // failure) falls through to the normal masked composite.
    // Layered stack (<= 3) when sent, else the legacy single
    // render as a one-layer stack — one chain either way. Each
    // layer stages its premultiplied subject through the same
    // matte (slot = layer index, P0-4) and blends over the
    // accumulated frame; a failed layer drops out, never black.
    // Effect intensity < 1 (keyframed) mixes the styled stack
    // toward the natural composite below instead of returning.
    var styledStack: (foreground: CIImage, composited: CIImage)?
    let effectLayers: [(render: PersonRenderRecord, opacity: Double, blendMode: Float)] = {
      if let layers = background.renderLayers, !layers.isEmpty {
        return layers.prefix(3).compactMap { layer in
          layer.render.isActive
            ? (layer.render, max(0, min(1, layer.opacity)), layer.blendMode)
            : nil
        }
      }
      if let render = background.render, render.isActive {
        return [(render, 1, 0)]
      }
      return []
    }()
    if !effectLayers.isEmpty {
      var accumulated = groundedPlate
      var topForeground: CIImage?
      var stagedAny = false
      // Clone-from-another-take: sampled once per staged clip
      // (only when a clone mode is in the stack and JS sent a
      // clone source), replaying the subject placement /
      // counter-parallax transforms. Nil = own-person copies.
      // Colour match is not applied to the clone (the plate
      // stats describe the main subject's match); the clone
      // renders as filmed.
      var cloneSubject: (foreground: CIImage, mask: CIImage)?
      if effectLayers.contains(where: {
        ["twin-clone", "triple-clone", "mirror-clone"]
          .contains($0.render.mode)
      }), let sampled = cloneTakeSubject(
        clip: clip, background: background, seconds: seconds,
        extent: extent)
      {
        var cloneFg = sampled.foreground
        var cloneMask = sampled.mask
        for transform in subjectTransforms {
          cloneFg = cloneFg.transformed(by: transform).cropped(to: extent)
          cloneMask = cloneMask.transformed(by: transform).cropped(to: extent)
        }
        cloneSubject = (cloneFg, cloneMask)
      }
      for (index, layer) in effectLayers.enumerated() {
        guard let styled = posterStencil.staged(
          foreground: subject, mask: finalMask, background: accumulated,
          render: layer.render, edge: background.edge,
          edgeDetail: background.edgeDetail, fineDetail: fineDetail,
          tier: tier, slot: index,
          // Outline decor animation clock: the plate clock
          // (same in preview/export, and the clock the poster
          // beat grid's offset is expressed in) + bpm if sent.
          timeSeconds: clock, bpm: background.poster?.bpm,
          beatOffsetSeconds: background.poster?.beatOffsetSeconds ?? 0,
          cloneForeground: cloneSubject?.foreground,
          cloneMask: cloneSubject?.mask,
          extent: extent)
        else { continue }
        stagedAny = true
        topForeground = styled.foreground
        if index == 0 && layer.opacity >= 1 && layer.blendMode == 0 {
          // Legacy-equivalent bottom layer: its composited frame
          // IS the accumulation (byte-identical single effect).
          accumulated = styled.composited
        } else if let blended = posterStencil.blendLayer(
          accumulated: accumulated,
          premultipliedSubject: styled.foreground,
          opacity: layer.opacity, blendMode: layer.blendMode,
          extent: extent)
        {
          accumulated = blended
        } else {
          accumulated = styled.composited
        }
      }
      if stagedAny, let topForeground {
        // Single legacy layer keeps its exact premultiplied
        // foreground; a real stack's split foreground is the
        // finished frame cut by the matte (the styled person as
        // one layer for continuity/occlusion blends).
        let foreground = effectLayers.count == 1
          ? topForeground
          : alphaMasked(
            accumulated, mask: finalMask, extent: extent,
            slot: "layerForeground|\(slot)")
        styledStack = (foreground, accumulated)
      }
    }
    if let styledStack, effectIntensity >= 0.999 {
      return StagedClip(
        foreground: styledStack.foreground, background: groundedPlate,
        composited: styledStack.composited, mask: finalMask, original: frame,
        // Person-effect modes refine inside PosterStencilRenderer;
        // the matte chip shows the placed input matte they cut from.
        matte: compareMatte(finalMask, compare: compare, extent: extent, slot: slot))
    }
    // Normal masked composite through MaskEdgeRefiner: alpha
    // levels + solid core (no semi-transparent fade-through),
    // guided edge snap, choke, feather, despill, light wrap,
    // premultiplied blend (no background bleed). The Edge
    // slider drives choke/feather; lightMatch scales the wrap.
    // Edge detail (sparse, absent = defaults) overrides each
    // stage: contract/soften shift the radii, decontaminate is
    // the despill strength, snap scales the guided band blend,
    // and wrap — when set — replaces the lightMatch-derived
    // wrap amount outright (separate control).
    var edgeParams = MaskEdgeParams()
    edgeParams.edge = background.edge
    edgeParams.fineDetail = fineDetail
    if let detail = background.edgeDetail {
      edgeParams.contractPx = detail.contractPx
      edgeParams.softenScale = detail.softenScale
      edgeParams.despillStrength = detail.despillStrength
      edgeParams.snapStrength = detail.snapStrength
    }
    edgeParams.wrapStrength =
      background.edgeDetail?.wrap.map {
        CompositeEdgeDetailRecord.clamped($0, 0.25, 0...1)
      } ?? max(0, min(1, background.lightMatch)) * 0.5
    // Preview tier sheds refine passes (export tier is .full, so
    // this is identity there). Applied last so it wins over the
    // edge-detail strengths it disables.
    edgeParams = tier.applying(to: edgeParams)
    let (composited, refinedAlpha) = edgeRefiner.compositeWithAlpha(
      foreground: subject.cropped(to: extent), mask: finalMask,
      background: groundedPlate, params: edgeParams, extent: extent)
    // Effect intensity (keyframed, < 1): mix natural -> styled.
    // Intensity 0 is exactly the natural composite; the styled
    // stack was still staged above so the mix is per-frame exact
    // in preview and export alike.
    if let styledStack {
      let mixed = posterStencil.mixFrames(
        composited, styledStack.composited,
        amount: effectIntensity, extent: extent) ?? composited
      return StagedClip(
        foreground: splitForeground
          ? alphaMasked(
            mixed, mask: finalMask, extent: extent,
            slot: "layerForeground|\(slot)")
          : mixed,
        background: groundedPlate,
        composited: mixed, mask: finalMask, original: frame,
        matte: compareMatte(
          refinedAlpha ?? finalMask, compare: compare, extent: extent, slot: slot))
    }
    // Split foreground (continuity/occlusion): premultiplied
    // person over transparency, cut by the SAME refined alpha
    // the composite just used — previously refinedAlpha ran a
    // second time on identical inputs, doubling the ~25-pass
    // edge pipeline per clip per frame (masking critic P1-7).
    let foreground: CIImage
    if splitForeground {
      // Refined alpha is grayscale (rgb = alpha, a = 1);
      // CIBlendWithAlphaMask reads the mask's alpha channel, so
      // move red into alpha first.
      let alphaMatte = refinedAlpha.flatMap { alpha in
        run("CIColorMatrix", slot: "alphaMatte|\(slot)", inputs: [
          kCIInputImageKey: alpha,
          "inputRVector": CIVector(x: 0, y: 0, z: 0, w: 0),
          "inputGVector": CIVector(x: 0, y: 0, z: 0, w: 0),
          "inputBVector": CIVector(x: 0, y: 0, z: 0, w: 0),
          "inputAVector": CIVector(x: 1, y: 0, z: 0, w: 0),
        ])?.cropped(to: extent)
      }
      foreground = alphaMasked(
        subject, mask: alphaMatte ?? finalMask, extent: extent,
        slot: "alphaMask|\(slot)")
    } else {
      foreground = composited
    }
    return StagedClip(
      foreground: foreground, background: groundedPlate,
      composited: composited, mask: finalMask, original: frame,
      // Matte chip: the refined alpha THIS composite cut with
      // (Edge slider included), falling back to the input matte
      // when refinement produced none.
      matte: compareMatte(
        refinedAlpha ?? finalMask, compare: compare, extent: extent, slot: slot))
  }

  // MARK: Preview compare application

  /// B/W display form of a matte (white = person, opaque), built
  /// only while the Matte chip is on — off/split/original frames
  /// pay no graph node for it. RGB := R (premultiplied CI carries
  /// the matte value in R whether the source stored it as
  /// luminance or alpha), A := 1. Per-side slot (P0-4): both
  /// transition sides' mattes live in one graph.
  private func compareMatte(
    _ mask: CIImage?, compare: MvmtPreviewCompareSnapshot,
    extent: CGRect, slot: String
  ) -> CIImage? {
    guard compare.mode == .matte, let mask else { return nil }
    return run("CIColorMatrix", slot: "compareMatte|\(slot)", inputs: [
      kCIInputImageKey: mask.cropped(to: extent),
      "inputRVector": CIVector(x: 1, y: 0, z: 0, w: 0),
      "inputGVector": CIVector(x: 1, y: 0, z: 0, w: 0),
      "inputBVector": CIVector(x: 1, y: 0, z: 0, w: 0),
      "inputAVector": CIVector(x: 0, y: 0, z: 0, w: 0),
      "inputBiasVector": CIVector(x: 0, y: 0, z: 0, w: 1),
    ])?.cropped(to: extent)
  }

  /// One staged clip through the compare mode. Off returns the
  /// composite untouched (the historical frame, byte-identical).
  private func applyCompare(
    _ staged: StagedClip, compare: MvmtPreviewCompareSnapshot, extent: CGRect
  ) -> CIImage {
    switch compare.mode {
    case .off:
      return staged.composited
    case .original:
      return staged.original
    case .matte:
      return staged.matte ?? CIImage(color: .black).cropped(to: extent)
    case .split:
      return splitCompareImage(
        original: staged.original, composited: staged.composited,
        splitX: compare.splitX, extent: extent)
    }
  }

  /// Split view: original left of the divider, composite right,
  /// same staged frame — a crop + over, no second render. The JS
  /// overlay draws the divider handle on top of this hard edge.
  private func splitCompareImage(
    original: CIImage, composited: CIImage, splitX: Double, extent: CGRect
  ) -> CIImage {
    let x = max(0, min(1, splitX.isFinite ? splitX : 0.5))
    let left = CGRect(
      x: extent.minX, y: extent.minY,
      width: extent.width * CGFloat(x), height: extent.height)
    return original.cropped(to: left)
      .composited(over: composited.cropped(to: extent))
      .cropped(to: extent)
  }

  /// AV-space layer transform → CI space, conjugated by the
  /// source/render flips exactly as LookVideoCompositor does, so
  /// staged frames land where the default compositor puts them.
  static func ciTransform(
    avTransform: CGAffineTransform, sourceExtent: CGRect, renderSize: CGSize
  ) -> CGAffineTransform {
    let flipSource = CGAffineTransform(
      a: 1, b: 0, c: 0, d: -1, tx: 0, ty: sourceExtent.height)
    let flipRender = CGAffineTransform(
      a: 1, b: 0, c: 0, d: -1, tx: 0, ty: renderSize.height)
    return flipSource.concatenating(avTransform).concatenating(flipRender)
  }

  // MARK: Person mask (precomputed cache first, live fallback)

  /// Mask from the precomputed per-take cache (PersonMaskEngine)
  /// in canvas space. Three outcomes, kept distinct because
  /// they need opposite handling (masking critic P1):
  ///  - person matte served: (mask, cachePresent, !nobodyThere)
  ///  - VALID matte, coverage guard tripped (decoded fine,
  ///    sustained near-zero current AND smoothed): nobody is
  ///    there. (nil, cachePresent, nobodyThere) — the caller
  ///    stages plate-only. NO invalidation (the cache is
  ///    healthy; invalidating it made every empty frame drop
  ///    the provider, churn live Vision, and flash the raw
  ///    room behind the replacement background) and NO live
  ///    arbitration.
  ///  - no complete cache, or maskImage/decode failure:
  ///    (nil, !cachePresent, !nobodyThere) — the caller falls
  ///    through to live segmentation, and a present-but-broken
  ///    provider is invalidated so it cannot pin the clip
  ///    silently unmasked.
  /// The guard's sustained (current + ±0.2 s smoothed) shape is
  /// what makes believing it safe: a one-frame dip never trips
  /// it, and the HQ bake is the same matte export's prepare
  /// gate vouched for. Mask time is take-local
  /// source time — the same expression that picks the video
  /// frame, so trim/speed/shuffle and transition head/extension
  /// frames all stay in sync.
  private func precomputedMask(
    clip: MvmtClipLayerDescriptor,
    seconds: Double,
    sourceExtent: CGRect,
    ciTransform: CGAffineTransform,
    extent: CGRect,
    // False when person placement may recover the aspect-fill
    // crop: the caller crops after placement instead.
    cropToExtent: Bool = true
  ) -> (mask: CIImage?, cachePresent: Bool, nobodyThere: Bool) {
    guard !clip.takeUri.isEmpty, sourceExtent.width > 0, sourceExtent.height > 0
    else { return (nil, false, false) }
    let background = clip.background
    let maskFps = background?.maskFps ?? PersonMaskEngine.defaultFps
    let maskQuality = background?.maskQuality ?? PersonMaskEngine.defaultQuality
    let maskShortEdge = background?.maskShortEdge
      ?? Double(PersonMaskEngine.maskShortEdge)
    guard
      let provider = PersonMaskEngine.provider(
        takeUri: clip.takeUri, takeId: clip.takeId,
        fps: maskFps, quality: maskQuality,
        maskShortEdge: maskShortEdge)
    else { return (nil, false, false) }
    // Present-but-broken cache (decode failure only — the
    // coverage guard below never reaches here): drop the
    // provider (short miss TTL inside the engine bounds disk
    // rechecks) and report cachePresent=false so the caller
    // serves the live matte instead of silently unmasked
    // forever.
    func unusable() -> (mask: CIImage?, cachePresent: Bool, nobodyThere: Bool) {
      PersonMaskEngine.invalidateProvider(
        takeUri: clip.takeUri, takeId: clip.takeId,
        fps: maskFps, quality: maskQuality,
        maskShortEdge: maskShortEdge)
      return (nil, false, false)
    }
    let sourceTime = PersonMaskEngine.sourceTime(
      segmentSourceStart: clip.sourceStartSeconds,
      compositionTime: seconds,
      segmentCompStart: clip.clipStartSeconds,
      speed: clip.speed)
    guard let rawMask = provider.maskImage(atSourceTime: sourceTime),
      rawMask.extent.width.isFinite, rawMask.extent.height.isFinite,
      rawMask.extent.width > 0, rawMask.extent.height > 0,
      rawMask.extent.width <= 8192, rawMask.extent.height <= 8192
    else { return unusable() }
    // No-person guard: sustained near-zero coverage (current
    // AND ±0.2 s smoothed — the smoothing is the hysteresis, a
    // pure function of source time) on a matte that decoded
    // fine means nobody is there. Believe it: mask nil +
    // nobodyThere, provider left intact, no live fallback.
    // (The old spelling routed this through unusable() —
    // invalidate + live Vision on every empty frame, then the
    // raw room when live also found nobody, so the background
    // replacement vanished exactly when the performer stepped
    // out. A genuinely poisoned all-zero bake now shows the
    // plate with nobody in front of it rather than the room;
    // that is the prepare gate's / bake's failure to surface,
    // not something per-frame live churn can repair.)
    let coverage = provider.coverage(atSourceTime: sourceTime)
    if coverage.current < Self.maskCoverageFloor,
      coverage.smoothed < Self.maskCoverageSmoothedFloor
    {
      return (nil, true, true)
    }
    // Stored mask is raw-source coordinates at stored size:
    // scale onto the source extent, then ride the frame's
    // ciTransform into canvas space.
    let atSource = rawMask.transformed(
      by: CGAffineTransform(
        scaleX: sourceExtent.width / rawMask.extent.width,
        y: sourceExtent.height / rawMask.extent.height))
    let placedMask = atSource.transformed(by: ciTransform)
    return (cropToExtent ? placedMask.cropped(to: extent) : placedMask, true, false)
  }

  /// Clone-from-another-take subject (clone person modes):
  /// the other take's frame + raw matte in canvas space,
  /// sampled at THIS clip's source time — takes share the
  /// song region, so the clone performs the same song moment
  /// (the clone take's own sync calibration is not applied;
  /// JS contract in src/lib/edl.ts). Frame and matte sample
  /// the same 1/30s bucket (floor, pure function of source
  /// time — preview and export request the identical pair),
  /// wrapping modulo the clone asset's duration like a user
  /// video plate when the clone take is shorter. Placement
  /// is the builder's aspect-fill (AspectFraming.clipTransform
  /// over the clone track's preferred transform), so the raw
  /// matte rides the same ciTransform as the raw frame and
  /// the two stay registered at any orientation. Decoded
  /// frames cache per bucket in videoFrameCache; asset
  /// metadata caches per URI. Any FAILURE — missing/self
  /// reference, undecodable file, no mask cache, matte decode
  /// failure — returns nil and the clone modes duplicate the
  /// clip's own person instead. A VALID clone matte tripping
  /// the no-person coverage guard is not a failure: nobody is
  /// in the clone take at this moment, so it returns an empty
  /// subject (clear foreground, black mask) and the clone
  /// copies render invisible — no provider invalidation, no
  /// own-person substitution for a person who is not there.
  /// Never black, never a hole.
  private func cloneTakeSubject(
    clip: MvmtClipLayerDescriptor,
    background: CompositeClipBackgroundRecord,
    seconds: Double,
    extent: CGRect
  ) -> (foreground: CIImage, mask: CIImage)? {
    guard let cloneTakeId = background.cloneTakeId,
      !cloneTakeId.isEmpty, cloneTakeId != clip.takeId,
      let cloneUri = background.cloneUri, !cloneUri.isEmpty,
      extent.width > 0, extent.height > 0
    else { return nil }
    if plateMissed("clone|\(cloneUri)") { return nil }

    // Asset metadata, cached per URI (immutable sandbox file).
    let meta: (duration: Double, naturalSize: CGSize, preferredTransform: CGAffineTransform)
    cacheLock.lock()
    let cachedMeta = cloneMetaCache[cloneUri]
    cacheLock.unlock()
    if let cachedMeta {
      meta = cachedMeta
    } else {
      let asset = plateGeneratorEntry(uri: cloneUri).asset
      var loaded: (duration: Double, naturalSize: CGSize, preferredTransform: CGAffineTransform)?
      let loadException = MvmtExceptionGuard.catching {
        if let track = asset.tracks(withMediaType: .video).first {
          loaded = (
            asset.duration.seconds, track.naturalSize,
            track.preferredTransform)
        }
      }
      guard loadException == nil, let loaded,
        loaded.naturalSize.width.isFinite,
        loaded.naturalSize.height.isFinite,
        loaded.naturalSize.width > 0, loaded.naturalSize.height > 0,
        loaded.naturalSize.width <= 8192,
        loaded.naturalSize.height <= 8192
      else {
        notePlateMiss("clone|\(cloneUri)")
        return nil
      }
      meta = loaded
      cacheLock.lock()
      if cloneMetaCache.count > 64 { cloneMetaCache.removeAll() }
      cloneMetaCache[cloneUri] = meta
      cacheLock.unlock()
    }

    let sourceTime = PersonMaskEngine.sourceTime(
      segmentSourceStart: clip.sourceStartSeconds,
      compositionTime: seconds,
      segmentCompStart: clip.clipStartSeconds,
      speed: clip.speed)
    guard sourceTime.isFinite else { return nil }
    let bucket = Int(
      max(-3_600_000, min(3_600_000, (max(0, sourceTime) * 30).rounded(.down))))
    var sample = Double(bucket) / 30
    if meta.duration.isFinite, meta.duration > 0.2, sample >= meta.duration {
      sample = sample.truncatingRemainder(dividingBy: meta.duration)
    }

    // Matte first (cheap cache read): no usable clone matte
    // means own-person copies, so don't decode a frame either.
    guard
      let provider = PersonMaskEngine.provider(
        takeUri: cloneUri, takeId: cloneTakeId,
        fps: background.maskFps, quality: background.maskQuality,
        maskShortEdge: background.maskShortEdge)
    else { return nil }
    // Present-but-broken clone matte (decode failure only):
    // invalidate like the main stage does, so a broken clone
    // cache cannot silently pin the clone modes to own-person
    // copies forever; own-person copies still serve this
    // frame. The coverage guard below never reaches here.
    func unusableClone() -> (foreground: CIImage, mask: CIImage)? {
      PersonMaskEngine.invalidateProvider(
        takeUri: cloneUri, takeId: cloneTakeId,
        fps: background.maskFps, quality: background.maskQuality,
        maskShortEdge: background.maskShortEdge)
      return nil
    }
    guard let rawMask = provider.maskImage(atSourceTime: sample),
      rawMask.extent.width.isFinite, rawMask.extent.height.isFinite,
      rawMask.extent.width > 0, rawMask.extent.height > 0,
      rawMask.extent.width <= 8192, rawMask.extent.height <= 8192
    else { return unusableClone() }
    // Valid matte, nobody in the clone take right now: empty
    // subject, provider intact, and no frame decode (the
    // matte-first order above already saved it). The black
    // mask is the signal PosterStencil's stagedClone reads —
    // refined alpha stays zero, centroid falls back to the
    // own centre, and every clone copy composites invisible
    // while the clip's own person keeps their slot. Returning
    // nil here would substitute own-person copies instead.
    let coverage = provider.coverage(atSourceTime: sample)
    if coverage.current < Self.maskCoverageFloor,
      coverage.smoothed < Self.maskCoverageSmoothedFloor
    {
      return (
        CIImage(color: .clear).cropped(to: extent),
        CIImage(color: .black).cropped(to: extent))
    }

    // Placed frame, cached per bucket + canvas size. Decode
    // RAW (no preferred transform) so frame and matte share
    // raw-source coordinates; placement applies orientation.
    let frameKey = "clone|\(cloneUri)|\(bucket)|\(Int(extent.width))x\(Int(extent.height))"
    let placedFrame: CIImage
    if let cached = videoFrameCache.get(frameKey) {
      placedFrame = cached
    } else {
      let plateEntry = plateGeneratorEntry(uri: cloneUri)
      let generator = plateEntry.generator
      generator.appliesPreferredTrackTransform = false
      // Fit-inside box at the canvas long edge: covers the
      // aspect-fill placement without decoding full 4K.
      let longEdge = max(extent.width, extent.height)
      generator.maximumSize = CGSize(width: longEdge, height: longEdge)
      generator.requestedTimeToleranceBefore = CMTime(
        seconds: 0.02, preferredTimescale: 600)
      generator.requestedTimeToleranceAfter = CMTime(
        seconds: 0.02, preferredTimescale: 600)
      var decoded: CGImage?
      let decodeException = MvmtExceptionGuard.catching {
        decoded = try? generator.copyCGImage(
          at: CMTime(seconds: sample, preferredTimescale: 600),
          actualTime: nil)
      }
      guard decodeException == nil, let cgImage = decoded,
        cgImage.width > 0, cgImage.height > 0,
        cgImage.width <= 8192, cgImage.height <= 8192
      else {
        evictPlateGenerator(entry: plateEntry)
        return nil
      }
      // Scale the decode back to natural extent (affine, lazy)
      // so the builder transform below sees natural coords.
      let naturalExtent = CGRect(origin: .zero, size: meta.naturalSize)
      let atNatural = CIImage(cgImage: cgImage).transformed(
        by: CGAffineTransform(
          scaleX: naturalExtent.width / CGFloat(cgImage.width),
          y: naturalExtent.height / CGFloat(cgImage.height)))
      let displayRect = naturalExtent.applying(meta.preferredTransform)
      let displaySize = CGSize(
        width: abs(displayRect.width), height: abs(displayRect.height))
      guard displaySize.width > 0, displaySize.height > 0 else { return nil }
      let avTransform = AspectFraming.clipTransform(
        preferredTransform: meta.preferredTransform,
        displayRect: displayRect, displaySize: displaySize,
        canvasSize: extent.size, person: AspectFraming.PersonTransform())
      let ciTransform = Self.ciTransform(
        avTransform: avTransform, sourceExtent: naturalExtent,
        renderSize: extent.size)
      placedFrame = atNatural.transformed(by: ciTransform)
        .cropped(to: extent)
      videoFrameCache.set(
        frameKey, placedFrame,
        estimatedBytes: MvmtByteCache<CIImage>.rgbaBytes(
          width: Double(cgImage.width), height: Double(cgImage.height)))
    }

    // Matte: stored raw-source coordinates at stored size —
    // scale onto the natural extent, ride the same placement.
    let naturalExtent = CGRect(origin: .zero, size: meta.naturalSize)
    let displayRect = naturalExtent.applying(meta.preferredTransform)
    let displaySize = CGSize(
      width: abs(displayRect.width), height: abs(displayRect.height))
    guard displaySize.width > 0, displaySize.height > 0 else { return nil }
    let avTransform = AspectFraming.clipTransform(
      preferredTransform: meta.preferredTransform,
      displayRect: displayRect, displaySize: displaySize,
      canvasSize: extent.size, person: AspectFraming.PersonTransform())
    let ciTransform = Self.ciTransform(
      avTransform: avTransform, sourceExtent: naturalExtent,
      renderSize: extent.size)
    let placedMask = rawMask
      .transformed(
        by: CGAffineTransform(
          scaleX: naturalExtent.width / rawMask.extent.width,
          y: naturalExtent.height / rawMask.extent.height))
      .transformed(by: ciTransform)
      .cropped(to: extent)
    return (placedFrame, placedMask)
  }

  /// Moving-poster parallax drift vector at a plate-clock time
  /// (shared by the plate transform and the person's
  /// counter-parallax, opposite sign). Deterministic.
  static func posterDrift(
    poster: CompositePosterAnimationRecord?,
    clockSeconds: Double,
    extent: CGRect,
    loopSeconds: Double? = nil
  ) -> CGSize {
    let drift = max(0, min(1, poster?.drift ?? 0))
    let parallax = max(0, min(1, poster?.parallax ?? poster?.elementDrift ?? drift))
    guard parallax > 0.001, clockSeconds.isFinite else { return .zero }
    // Animate mode (PosterAnimation.swift): amount-scaled (the
    // counter-parallax blooms/morphs with the plate, and is
    // exactly zero on a still plate), speed-driven, and one
    // integer cycle per loop period so it wraps seamlessly.
    // Legacy keeps its historical frequencies untouched.
    let anim = PosterAnimationResolved.resolve(
      poster: poster, clockSeconds: clockSeconds,
      loopSecondsHint: loopSeconds)
    if !anim.legacy {
      guard anim.amount > 0.001 else { return .zero }
      let phase = 2 * Double.pi * anim.phaseTime / anim.loopSeconds
      return CGSize(
        width: sin(phase) * extent.width * 0.02 * parallax * anim.amount,
        height: cos(phase) * extent.height * 0.015 * parallax * anim.amount)
    }
    return CGSize(
      width: sin(clockSeconds * 0.11) * extent.width * 0.02 * parallax,
      height: cos(clockSeconds * 0.09) * extent.height * 0.015 * parallax)
  }

  // MARK: Person mask (Vision, reused request, cached per frame)

  /// Person mask in canvas space (white = person), or nil when
  /// Vision finds no person / fails. Runs on the raw source
  /// buffer so the mask inherits the clip's orientation through
  /// the same ciTransform as the frame. Only called for clips
  /// with a background, continuity, or occlusion — plain cuts
  /// never pay for segmentation.
  private func personMask(
    buffer: CVPixelBuffer,
    clip: MvmtClipLayerDescriptor,
    seconds: Double,
    sourceExtent: CGRect,
    ciTransform: CGAffineTransform,
    extent: CGRect,
    cropToExtent: Bool = true
  ) -> CIImage? {
    // Cache by CLIP IDENTITY + take-local source time (1/30s
    // bucket) + canvas extent + placement transform — never by
    // track/composition time (masking QA P0-2): track IDs are
    // small integers reused by every composition build and this
    // renderer outlives one composition, so a track|bucket key
    // served the PREVIOUS cut's matte after a shuffle/trim/
    // background change. Take id + uri + source time names the
    // actual source frame; extent + transform name where the
    // cached placed mask sits, so a reframed preview cannot
    // reuse a mask placed for the old framing either.
    let sourceTime = PersonMaskEngine.sourceTime(
      segmentSourceStart: clip.sourceStartSeconds,
      compositionTime: seconds,
      segmentCompStart: clip.clipStartSeconds,
      speed: clip.speed)
    let bucket = sourceTime.isFinite
      ? Int(max(-3_600_000, min(3_600_000, (sourceTime * 30).rounded()))) : 0
    let t = ciTransform
    let key =
      "\(clip.takeId)|\(clip.takeUri)|\(bucket)"
      + "|\(Int(extent.minX)),\(Int(extent.minY)),\(Int(extent.width))x\(Int(extent.height))"
      + "|\(t.a),\(t.b),\(t.c),\(t.d),\(t.tx),\(t.ty)"
      + (cropToExtent ? "" : "|uncropped")
    // Negative entries (no person found / Vision failed)
    // return nil without re-running Vision — but only within
    // their TTL; an expired negative misses here and re-runs
    // Vision below (overwriting the entry), so a transient
    // failure cannot pin this bucket unmasked forever.
    // Positive entries still pass the no-person hysteresis.
    if let cached = maskCache.get(key),
      cached.image != nil
        || Date().timeIntervalSince(cached.storedAt)
          <= Self.liveNegativeTTLSeconds
    {
      guard let image = cached.image else { return nil }
      return liveMaskTrusted(takeId: clip.takeId, coverage: cached.coverage)
        ? image : nil
    }

    if segmentationRequest == nil {
      // Live interim tier = .fast (real-time): this runs on
      // the compositor's serial queue per uncached frame while
      // the HQ precompute runs, and export never reaches it
      // (prepare gate waits for the cache). The guided
      // upscale + refiner carry the low-res matte; once the
      // cache lands preview switches to the HQ matte and
      // fine-detail radii. Revision pinned like the engine.
      let segmentation = VNGeneratePersonSegmentationRequest()
      segmentation.revision = VNGeneratePersonSegmentationRequestRevision1
      segmentation.qualityLevel = .fast
      segmentation.outputPixelFormat = kCVPixelFormatType_OneComponent8
      segmentationRequest = segmentation
    }
    guard let segmentationRequest else { return nil }
    func cacheNegative() {
      // Negative entries retain no image: nominal cost so the
      // byte budget still bounds how many accumulate.
      maskCache.set(
        key, CachedLiveMask(image: nil, coverage: 0), estimatedBytes: 1024)
    }
    // Live Vision input is capped at 1920 on the long edge: a
    // 4K take otherwise runs segmentation (plus its internal
    // full-res buffers) on the compositor queue every uncached
    // frame WHILE the HQ precompute runs its own Vision + flow
    // — the memory/thermal peak that gets the app jetsam-killed
    // right after a mask is first applied. The .fast tier
    // downsamples internally anyway and the matte is scaled
    // onto the source extent below, so alignment is unchanged.
    let visionBuffer = segmentationInput(buffer)
    let handler = VNImageRequestHandler(cvPixelBuffer: visionBuffer, options: [:])
    // Vision throws Swift errors for ordinary failures but can
    // RAISE NSExceptions on degenerate buffers; both spellings
    // read as "no live mask" (unmasked frame), never an abort.
    var performFailed = false
    // Serialize duplicate live requests across renderer
    // instances (see liveVisionLock). No return between lock
    // and unlock; the exception guard contains ObjC raises.
    Self.liveVisionLock.lock()
    let performException = MvmtExceptionGuard.catching {
      do { try handler.perform([segmentationRequest]) } catch { performFailed = true }
    }
    Self.liveVisionLock.unlock()
    guard performException == nil, !performFailed,
      let observation = segmentationRequest.results?.first
    else {
      cacheNegative()
      return nil
    }
    var mask = CIImage(cvPixelBuffer: observation.pixelBuffer)
    guard mask.extent.width.isFinite, mask.extent.height.isFinite,
      mask.extent.width > 0, mask.extent.height > 0,
      mask.extent.width <= 8192, mask.extent.height <= 8192
    else {
      cacheNegative()
      return nil
    }
    let coverage = Self.maskCoverage(of: observation.pixelBuffer)
    // Vision's mask is source-sized or smaller; scale it onto the
    // source extent first so ciTransform aligns it with the frame.
    if mask.extent.size != sourceExtent.size {
      mask = mask.transformed(by: CGAffineTransform(
        scaleX: sourceExtent.width / mask.extent.width,
        y: sourceExtent.height / mask.extent.height))
    }
    let placedFull = mask.transformed(by: ciTransform)
    let placed = cropToExtent ? placedFull.cropped(to: extent) : placedFull
    // Cost = the retained mask at source extent (conservative:
    // the Vision buffer itself is OneComponent8, possibly
    // smaller), not the canvas it is placed onto.
    maskCache.set(
      key, CachedLiveMask(image: placed, coverage: coverage),
      estimatedBytes: MvmtByteCache<CachedLiveMask>.rgbaBytes(
        width: Double(mask.extent.width), height: Double(mask.extent.height)) / 4)
    // No-person guard (live hysteresis): a near-zero matte
    // degrades to the unmasked frame instead of erasing the
    // performer; recovery needs clearly-present coverage.
    return liveMaskTrusted(takeId: clip.takeId, coverage: coverage)
      ? placed : nil
  }

  /// The buffer live Vision actually sees: the source frame,
  /// downscaled to a 1920 long edge when it is larger. Any
  /// failure returns the original buffer (Vision then runs at
  /// source size exactly as before — degraded, not broken).
  private func segmentationInput(_ buffer: CVPixelBuffer) -> CVPixelBuffer {
    let width = CVPixelBufferGetWidth(buffer)
    let height = CVPixelBufferGetHeight(buffer)
    let longEdge = max(width, height)
    guard width > 0, height > 0, longEdge > 1920 else { return buffer }
    let scale = 1920.0 / Double(longEdge)
    let targetWidth = max(2, Int((Double(width) * scale).rounded()))
    let targetHeight = max(2, Int((Double(height) * scale).rounded()))
    // Pooled target (see segmentationPools): the buffer is
    // lent to Vision for this one perform and returns to the
    // pool when the caller's reference drops, instead of a
    // fresh IOSurface allocation per oversized frame. The
    // render below overwrites the full target extent (the
    // scaled image is cropped to exactly that rect), so a
    // recycled buffer's previous contents never show. Any
    // pool failure falls back to the direct create, then to
    // the source buffer, exactly as before.
    var created: CVPixelBuffer?
    if let pool = segmentationPool(width: targetWidth, height: targetHeight) {
      CVPixelBufferPoolCreatePixelBuffer(nil, pool, &created)
    }
    if created == nil {
      let attributes: [String: Any] = [
        kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any]()
      ]
      let status = CVPixelBufferCreate(
        nil, targetWidth, targetHeight, kCVPixelFormatType_32BGRA,
        attributes as CFDictionary, &created)
      guard status == kCVReturnSuccess else { return buffer }
    }
    guard let target = created else { return buffer }
    let image = CIImage(cvPixelBuffer: buffer)
    guard image.extent.width > 0, image.extent.height > 0 else { return buffer }
    let scaled = image.transformed(
      by: CGAffineTransform(
        scaleX: CGFloat(targetWidth) / image.extent.width,
        y: CGFloat(targetHeight) / image.extent.height)
    ).cropped(to: CGRect(x: 0, y: 0, width: targetWidth, height: targetHeight))
    let renderException = MvmtExceptionGuard.catching { [self] in
      segmentationContext.render(scaled, to: target)
    }
    return renderException == nil ? target : buffer
  }

  /// Hysteresis decision for the live matte (see
  /// liveMaskTrustedByTake): below the floor unmask, above the recover
  /// threshold mask, between them keep the previous decision.
  private func liveMaskTrusted(takeId: String, coverage: Double) -> Bool {
    cacheLock.lock()
    defer { cacheLock.unlock() }
    var trusted = liveMaskTrustedByTake[takeId] ?? true
    if coverage < Self.maskCoverageFloor {
      trusted = false
    } else if coverage > Self.maskCoverageRecover {
      trusted = true
    }
    liveMaskTrustedByTake[takeId] = trusted
    return trusted
  }

  /// Mean alpha of a OneComponent8 mask buffer, stride-sampled
  /// (every 4th pixel each axis) — coverage only needs
  /// near-zero vs present. 1 on any layout surprise (fail toward
  /// using the matte Vision returned, never toward erasing).
  private static func maskCoverage(of pixelBuffer: CVPixelBuffer) -> Double {
    guard CVPixelBufferGetPixelFormatType(pixelBuffer)
      == kCVPixelFormatType_OneComponent8
    else { return 1 }
    CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddress(pixelBuffer) else { return 1 }
    let width = CVPixelBufferGetWidth(pixelBuffer)
    let height = CVPixelBufferGetHeight(pixelBuffer)
    let bytesPerRow = CVPixelBufferGetBytesPerRow(pixelBuffer)
    guard width > 0, height > 0, width <= 16384, height <= 16384,
      bytesPerRow >= width
    else { return 1 }
    let bytes = base.assumingMemoryBound(to: UInt8.self)
    var sum = 0
    var count = 0
    var y = 0
    while y < height {
      var x = 0
      let row = y * bytesPerRow
      while x < width {
        sum += Int(bytes[row + x])
        count += 1
        x += 4
      }
      y += 4
    }
    guard count > 0 else { return 1 }
    return Double(sum) / Double(count * 255)
  }

  // MARK: Background plate

  /// The replacement background for one clip at a phase clock:
  /// the `uri` plate (user photo/poster/video, or bundled
  /// still/animated loop JS resolved from the catalog entry via
  /// expo-asset), else the bundled gradient (+ poster
  /// title/drift/sweep). Any load failure degrades to the
  /// gradient — a background problem never fails a frame and
  /// never renders black while gradient colours are present.
  private func backgroundImage(
    _ background: CompositeClipBackgroundRecord,
    clockSeconds: Double,
    extent: CGRect,
    slotSide: String,
    sourceFrame: CIImage? = nil,
    forExport: Bool = false,
    tier: PreviewQualityTier = .full
  ) -> CIImage {
    // Colour/effect plates: pure functions of the payload (and,
    // for blurred, this clip's own frame) — no uri, no poster
    // motion, identical in preview and export except transparent
    // (checkerboard preview vs solid export fallback, disclosed
    // in the UI; the MP4 writer carries no alpha).
    switch background.kind {
    case "solid":
      return CIImage(
        color: Self.color(hex: background.color) ?? .black
      ).cropped(to: extent)
    case "gradient":
      return gradientPlate(
        top: Self.color(hex: background.gradientStart) ?? CIColor(red: 1, green: 0.18, blue: 0.53),
        bottom: Self.color(hex: background.gradientEnd) ?? CIColor(red: 0.07, green: 0, blue: 0.18),
        extent: extent, slotSide: slotSide,
        direction: background.gradientDirection ?? "vertical")
        ?? CIImage(color: .black).cropped(to: extent)
    case "transparent":
      if !forExport, background.transparentPreview == true {
        return checkerboardPlate(extent: extent, slotSide: slotSide)
      }
      return CIImage(
        color: Self.color(hex: background.color) ?? .black
      ).cropped(to: extent)
    case "blurred":
      if let sourceFrame {
        return blurredOriginalPlate(
          sourceFrame, background: background, extent: extent, slotSide: slotSide)
      }
      // No source frame (shared continuity plate — excluded in
      // renderTransition, defensive only): dim neutral, never black-hole.
      return CIImage(color: CIColor(red: 0.08, green: 0.08, blue: 0.09))
        .cropped(to: extent)
    default:
      break
    }
    // Resolved before the plate loads: the video plate clock
    // scales by amount (below), so the resolve cannot wait for
    // the poster-motion section.
    let anim = PosterAnimationResolved.resolve(
      poster: background.poster, clockSeconds: clockSeconds,
      loopSecondsHint: background.loopSeconds)
    var plate: CIImage?
    // True when the plate is real artwork/media loaded from `uri`
    // (user media or a bundled still/loop JS resolved via
    // expo-asset); false on the gradient fallback. The poster
    // title belongs to the gradient plate only — never stamped
    // over bundled artwork.
    var plateFromUri = false
    // True when the plate actually loaded is a video loop — the
    // still-poster shader layer (PosterAnimation.swift) skips
    // those; they are already moving.
    var plateIsVideo = false
    if let uri = background.uri, !uri.isEmpty {
      let fit = background.backgroundFit == "fit"
      // Video plate by kind OR file extension: a bundled animated
      // loop keeps its picker kind ('location'/'poster', so poster
      // drift/pulse still apply) and arrives as an mp4/mov `uri`.
      let ext = (uri as NSString).pathExtension.lowercased()
      let isVideo = background.kind == "video" || background.kind == "clip"
        || ext == "mp4" || ext == "mov" || ext == "m4v"
      plateIsVideo = isVideo
      // Amount scales the plate clock (posterPlateClockSeconds
      // in src/lib/loopSpeed.ts): amount 0 freezes a loop plate
      // on its poster frame (the bloom anchor — JS normally
      // sends the still image for animate-off, this keeps the
      // guarantee if a video uri arrives, and it is what the
      // switch morph settles onto), amount 1 is the full
      // run-local clock, and the bloom/morph in between sweeps
      // motion<->still deterministically — identical formula in
      // preview morph and export bloom. Legacy plates (no
      // animate fields: ambient/user video) keep the raw clock.
      let plateClock = anim.legacy ? clockSeconds : clockSeconds * anim.amount
      plate = isVideo
        ? videoBackgroundFrame(
          uri: uri, clockSeconds: plateClock, extent: extent, fit: fit,
          loopSeconds: background.loopSeconds,
          loopSpeed: background.loopSpeed)
        : stillBackgroundImage(uri: uri, extent: extent, fit: fit)
      plateFromUri = plate != nil
      // A failed video load falls back to the gradient still
      // below, which the shader layer may animate.
      plateIsVideo = isVideo && plate != nil
    }
    if plate == nil {
      plate = gradientPlate(
        top: Self.color(hex: background.gradientTop) ?? CIColor(red: 0.12, green: 0.12, blue: 0.14),
        bottom: Self.color(hex: background.gradientBottom) ?? CIColor.black,
        extent: extent, slotSide: slotSide)
    }
    guard var image = plate else {
      return CIImage(color: .black).cropped(to: extent)
    }

    // Poster motion: legacy moving poster (kind 'poster', no
    // animate fields — unchanged), or the animated still-poster
    // shader layer (PosterAnimation.swift) whenever JS sent
    // animate/animationAmount, on ANY kind carrying a poster
    // config (user-image posters included). In animate mode
    // every legacy motion term scales by the resolved amount,
    // so amount 0 is the exact still plate and the bloom/morph
    // ramps all of it together.
    if background.kind == "poster" || !anim.legacy {
      let poster = background.poster
      let drift = max(0, min(1, poster?.drift ?? 0))
      let motion = anim.legacy ? 1 : anim.amount
      // Moving poster, pure function of the plate clock (clip or
      // composition time — never wall clock, so preview and
      // export render the same frame): Ken Burns slow zoom/pan
      // ping-ponging (14s legacy; one loop period in animate
      // mode so it wraps with the shader phases), parallax
      // drift (the person counter-drifts in stageClip), optional
      // beat pulse when JS supplies a real tempo. Overscan
      // margin means the motion never reveals a plate edge.
      let phaseValue = anim.legacy
        ? clockSeconds / 14.0
        : anim.phaseTime / anim.loopSeconds
      let phase = phaseValue - floor(phaseValue)
      let pingPong = phase < 0.5 ? phase * 2 : 2 - 2 * phase
      let eased = pingPong * pingPong * (3 - 2 * pingPong)
      let parallaxDrift = Self.posterDrift(
        poster: poster, clockSeconds: clockSeconds, extent: extent,
        loopSeconds: background.loopSeconds)
      let motionPresent = drift > 0.001 || parallaxDrift != .zero
        || (poster?.beatPulse == true && (poster?.bpm ?? 0) > 20)
      var scale: Double
      if anim.legacy {
        scale = motionPresent ? 1.05 + 0.09 * drift * eased : 1.0
      } else {
        // Overscan sized to the motion that needs it (depth
        // layers / drift), all amount-scaled, plus the bloom
        // scale-settle: a gentle overshoot peaking mid-morph
        // (sin(pi*amount)) that is exactly 1 at both ends, so
        // the still plate and the settled animation are exact.
        let overscanNeed = max(anim.depth, drift)
        scale = 1 + (0.05 * overscanNeed + 0.09 * drift * eased) * motion
          + 0.03 * sin(Double.pi * anim.amount)
      }
      if poster?.beatPulse == true, let bpm = poster?.bpm,
        bpm.isFinite, bpm > 20, bpm < 300
      {
        let offset = poster?.beatOffsetSeconds ?? 0
        let beats = (clockSeconds - offset) * bpm / 60
        let beatPhase = beats - floor(beats)
        let amount = max(0, min(1, poster?.beatPulseAmount ?? 0.3))
          * 0.065 * motion
        scale *= 1 + amount * exp(-4 * beatPhase)
      }
      let panX = (eased - 0.5) * extent.width * 0.03 * drift * motion
      let panY = (0.5 - eased) * extent.height * 0.02 * drift * motion
      image = image
        .transformed(by: Self.aboutCenter(
          extent: extent, scale: CGFloat(scale),
          translation: CGPoint(
            x: panX + parallaxDrift.width,
            y: panY + parallaxDrift.height)))
        .cropped(to: extent)
      if !plateFromUri, let title = background.posterTitle, !title.isEmpty {
        if let text = posterTitleImage(title, extent: extent) {
          image = text.composited(over: image).cropped(to: extent)
        }
      }
      if anim.legacy {
        if poster?.grainLightSweep == true, tier.posterDecorationEnabled {
          image = lightSweep(
            over: image, clockSeconds: clockSeconds, extent: extent, slotSide: slotSide)
        }
      } else {
        // Shader layer over the plate (title included — it is
        // part of the poster), before the mask composite in
        // stageClip. Per-side animator: out / in / plate.
        let animator = posterAnimators[
          slotSide == "in" ? 1 : slotSide == "plate" ? 2 : 0]
        if tier.posterDecorationEnabled {
          image = animator.apply(
            to: image, poster: poster, clockSeconds: clockSeconds,
            loopSecondsHint: background.loopSeconds, extent: extent,
            isVideoPlate: plateIsVideo)
        }
      }
    }
    return image.cropped(to: extent)
  }

  private func gradientPlate(
    top: CIColor, bottom: CIColor, extent: CGRect, slotSide: String,
    direction: String = "vertical"
  ) -> CIImage? {
    // CI space is y-up: vertical point0 is the TOP of the canvas
    // (start colour) running to the bottom (end colour), matching
    // the JS tile (LinearGradient top→bottom). Per-side slot: both
    // transition sides build a plate in one graph.
    let points: (CGPoint, CGPoint)
    switch direction {
    case "horizontal":
      points = (
        CGPoint(x: extent.minX, y: extent.midY),
        CGPoint(x: extent.maxX, y: extent.midY))
    case "diagonal":
      points = (
        CGPoint(x: extent.minX, y: extent.maxY),
        CGPoint(x: extent.maxX, y: extent.minY))
    case "diagonal-up":
      points = (
        CGPoint(x: extent.minX, y: extent.minY),
        CGPoint(x: extent.maxX, y: extent.maxY))
    default:
      points = (
        CGPoint(x: extent.midX, y: extent.maxY),
        CGPoint(x: extent.midX, y: extent.minY))
    }
    return run("CILinearGradient", slot: "bg|\(slotSide)", inputs: [
      "inputPoint0": CIVector(x: points.0.x, y: points.0.y),
      "inputPoint1": CIVector(x: points.1.x, y: points.1.y),
      "inputColor0": top,
      "inputColor1": bottom,
    ])?.cropped(to: extent)
  }

  /// Transparent preview plate: neutral checkerboard (the
  /// universal alpha cue). Cell ~1/12 canvas width, sharp edges.
  private func checkerboardPlate(extent: CGRect, slotSide: String) -> CIImage {
    let cell = max(8, extent.width / 12)
    return run("CICheckerboardGenerator", slot: "checker|\(slotSide)", inputs: [
      "inputCenter": CIVector(x: extent.midX, y: extent.midY),
      "inputColor0": CIColor(red: 0.85, green: 0.85, blue: 0.87),
      "inputColor1": CIColor(red: 0.45, green: 0.45, blue: 0.48),
      "inputWidth": cell,
      "inputSharpness": 1.0,
    ])?.cropped(to: extent)
      ?? CIImage(color: CIColor(red: 0.6, green: 0.6, blue: 0.62)).cropped(to: extent)
  }

  /// Blurred-original plate: this clip's own frame, gaussian
  /// blurred + dimmed/desaturated, behind the sharp masked
  /// person (portrait/privacy look). Radius scales with canvas
  /// width so preview and export match at any tier; clamped
  /// edges so the blur never darkens the frame border.
  private func blurredOriginalPlate(
    _ frame: CIImage, background: CompositeClipBackgroundRecord,
    extent: CGRect, slotSide: String
  ) -> CIImage {
    let blurRaw = background.blurAmount ?? 0.65
    let dimRaw = background.dimAmount ?? 0.35
    let blur = blurRaw.isFinite ? max(0, min(1, blurRaw)) : 0.65
    let dim = dimRaw.isFinite ? max(0, min(1, dimRaw)) : 0.35
    // Outline-only contract (2026-12-26): blurAmount 0 is the
    // EXACT original plate — radius 0, no gaussian node at all.
    // Any positive blur keeps the historical 4...80px ramp.
    let radius = blur <= 0
      ? 0 : (4 + blur * 76) * Double(extent.width) / 1080
    var plate = frame.cropped(to: extent)
    if radius > 0.5,
      let blurred = run("CIGaussianBlur", slot: "blurBg|\(slotSide)", inputs: [
        kCIInputImageKey: plate.clampedToExtent(),
        kCIInputRadiusKey: radius,
      ])
    {
      plate = blurred.cropped(to: extent)
    }
    if dim > 0.001,
      let dimmed = run("CIColorControls", slot: "dimBg|\(slotSide)", inputs: [
        kCIInputImageKey: plate,
        kCIInputBrightnessKey: -0.35 * dim,
        kCIInputContrastKey: 1 - 0.1 * dim,
        kCIInputSaturationKey: 1 - 0.35 * dim,
      ])
    {
      plate = dimmed.cropped(to: extent)
    }
    return plate.cropped(to: extent)
  }

  /// Plate overscan factor. Poster motion peaks at ~1.21x
  /// (1.05-1.14 drift/zoom x up to ~1.065 beat pulse); a plate
  /// materialised at exactly canvas size is upscaled that far at
  /// peak. Plates are therefore placed at 1.25x canvas and the
  /// graph scaled back to canvas extent, so motion zoom samples
  /// the overscan instead of interpolating canvas pixels, and
  /// the resting plate downsamples 1.25 -> 1 (cleaner AA).
  /// Shared preview/export path only — parity is structural.
  static let plateOverscan: CGFloat = 1.25

  /// Canvas extent grown by plateOverscan about its centre.
  private func plateExtent(_ extent: CGRect) -> CGRect {
    let w = extent.width * Self.plateOverscan
    let h = extent.height * Self.plateOverscan
    return CGRect(
      x: extent.midX - w / 2, y: extent.midY - h / 2, width: w, height: h)
  }

  /// Place a source image/video frame into the 1.25x plate, then
  /// scale the graph back so the result's extent is exactly the
  /// canvas (downstream shader/title/motion code is extent-sized
  /// and unchanged; the overscan lives in the graph's sampling).
  private func placedPlate(_ image: CIImage, extent: CGRect, fit: Bool) -> CIImage {
    let plate = plateExtent(extent)
    let placed = fit
      ? Self.aspectFit(image, extent: plate)
      : Self.aspectFill(image, extent: plate)
    return placed
      .transformed(by: Self.aboutCenter(
        extent: extent, scale: 1 / Self.plateOverscan))
      .cropped(to: extent)
  }

  /// Lanczos pre-scale a still toward its placed-plate size.
  /// Plain CI affine sampling is bilinear-class: a 2160x3840
  /// still affine-sampled straight to canvas aliases on
  /// halftone/grain detail and shimmers under drift. Pre-scaling
  /// once with CILanczosScaleTransform to the 1.25x plate size
  /// (cached with the plate graph) makes every later sample a
  /// <=1.25x step. Downscale only — a source at/below plate size
  /// is returned untouched (never Lanczos-upscale a small still;
  /// the affine placement handles it as before). Slot is keyed
  /// by the plate cache key: the cached lazy graph must not be
  /// rewritten by a later still sharing the filter (title rule).
  private func lanczosPrescaledStill(
    _ image: CIImage, extent: CGRect, fit: Bool, slotKey: String
  ) -> CIImage {
    let plate = plateExtent(extent)
    let source = image.extent
    guard source.width > 0, source.height > 0 else { return image }
    let scale = fit
      ? min(plate.width / source.width, plate.height / source.height)
      : max(plate.width / source.width, plate.height / source.height)
    guard scale < 0.999 else { return image }
    return run("CILanczosScaleTransform", slot: "plateLanczos|\(slotKey)", inputs: [
      kCIInputImageKey: image,
      kCIInputScaleKey: Double(scale),
      kCIInputAspectRatioKey: 1.0,
    ]) ?? image
  }

  private func stillBackgroundImage(uri: String, extent: CGRect, fit: Bool) -> CIImage? {
    let key = "still|\(uri)|\(Int(extent.width))x\(Int(extent.height))|\(fit ? "fit" : "fill")"
    if let cached = backgroundImageCache.get(key) { return cached }
    if plateMissed(key) { return nil }
    let url = Self.resolveURL(uri)
    guard
      let image = CIImage(
        contentsOf: url, options: [.applyOrientationProperty: true]),
      image.extent.width.isFinite, image.extent.height.isFinite,
      image.extent.width > 0, image.extent.height > 0,
      // A pathological plate (100MP+ / corrupt header) must not
      // materialise in the render graph; gradient fallback.
      image.extent.width <= 8192, image.extent.height <= 8192
    else {
      notePlateMiss(key)
      return nil
    }
    let prescaled = lanczosPrescaledStill(
      image, extent: extent, fit: fit, slotKey: key)
    let filled = placedPlate(prescaled, extent: extent, fit: fit)
    // Cost = the 1.25x plate the graph materialises (the Lanczos
    // node caps retention there; the file-backed source is lazy),
    // byte-budgeted LRU — a 4K user photo no longer pins 33 MB
    // of cache accounting per plate.
    let plate = plateExtent(extent)
    backgroundImageCache.set(
      key, filled,
      estimatedBytes: MvmtByteCache<CIImage>.rgbaBytes(
        width: Double(plate.width), height: Double(plate.height)))
    return filled
  }

  /// Video background plate: frames sampled on a 30fps bucket
  /// (1/30s) of the phase clock. Synchronous generator copy,
  /// cached per bucket — the first frame of a bucket pays,
  /// repeats are free. Bucketing is a pure function of the
  /// composition clock (floor, never wall clock), so preview
  /// and export request the identical bucket/sample pair and
  /// plate motion is deterministic across renders. (Was 0.1s
  /// buckets: plate motion capped at 10fps regardless of the
  /// source frame rate.) A composition track would be smoother
  /// still; bucketed sampling keeps the builder's track layout
  /// (and legacy instructions) untouched.
  ///
  /// Seamless loops (loopSeconds set — bundled animated
  /// backgrounds): the wrap is BUCKET-EXACT. The bucket index is
  /// taken modulo round(loopSeconds * 30) BEFORE the cache key
  /// and the sample time are derived, so the bucket at the wrap
  /// (e.g. 300 for a 10s loop) maps to bucket 0 / sample 0.0 —
  /// never a clamped or repeated last frame, never a sample at
  /// exactly the asset duration (which can fail or hold), and
  /// the wrapped frame is the very cache entry frame 0 used.
  /// If the container is a hair shorter than the nominal loop,
  /// the effective period shrinks to whole buckets inside the
  /// asset, so no sample ever lands past the last frame.
  /// User video (no loopSeconds) keeps the legacy behaviour:
  /// sample = bucket time modulo the asset's own duration.
  private func videoBackgroundFrame(
    uri: String, clockSeconds: Double, extent: CGRect, fit: Bool,
    loopSeconds: Double? = nil, loopSpeed: Double? = nil
  ) -> CIImage? {
    // Speed scales the composition clock BEFORE the bucket
    // modulo (loop plates only; user video keeps its authored
    // rate). Clamped to the JS slider range; absent = 1.
    let speed = (loopSeconds ?? 0) > 0.2
      ? max(0.25, min(2, (loopSpeed?.isFinite == true ? loopSpeed! : 1)))
      : 1
    // Clamp in Double before Int(): a non-finite or absurd
    // clock/loop value traps Int() conversion outright, and
    // this runs on the compositor queue per plate frame.
    let safeClock = clockSeconds.isFinite
      ? min(86_400, max(0, clockSeconds)) : 0
    let rawBucket = Int((safeClock * speed * 30).rounded(.down))
    // Bucket-exact wrap for loop plates; the cache key carries
    // the wrapped bucket so loop repeats hit frame 0's entry.
    let safeLoopSeconds = (loopSeconds?.isFinite == true)
      ? min(3600, max(0, loopSeconds ?? 0)) : 0
    let loopBuckets = safeLoopSeconds > 0.2
      ? max(1, Int((safeLoopSeconds * 30).rounded())) : 0
    let bucket = loopBuckets > 0 ? rawBucket % loopBuckets : rawBucket
    let key = "video|\(uri)|\(bucket)|\(Int(extent.width))x\(Int(extent.height))|\(fit ? "fit" : "fill")"
    if let cached = videoFrameCache.get(key) { return cached }
    // Negative entry is per-URI (not per bucket): a corrupt file
    // fails every bucket, and bucket keys would re-miss at 30fps.
    if plateMissed("video|\(uri)") { return nil }
    let plateEntry = plateGeneratorEntry(uri: uri)
    let asset = plateEntry.asset
    // Synchronous asset property access can raise on a corrupt
    // plate file; a raise reads as a failed plate (gradient).
    // Cached on the entry after the first successful read, so
    // later buckets skip both property loads.
    var loadedDuration = plateEntry.duration ?? 0
    var loadedTrackSize = plateEntry.trackDisplaySize
    if !plateEntry.metadataLoaded {
      let loadException = MvmtExceptionGuard.catching {
        loadedDuration = asset.duration.seconds
        if let track = asset.tracks(withMediaType: .video).first {
          loadedTrackSize = track.naturalSize.applying(track.preferredTransform)
        }
      }
      guard loadException == nil else {
        evictPlateGenerator(entry: plateEntry)
        notePlateMiss("video|\(uri)")
        return nil
      }
      // Only cache a complete read: a zero/indefinite duration
      // or missing track may just mean the asset had not
      // finished loading on first access, and the pre-cache
      // code re-read (and could recover) on the next bucket.
      if loadedDuration.isFinite, loadedDuration > 0,
        loadedTrackSize != nil
      {
        notePlateMetadata(
          entry: plateEntry, duration: loadedDuration,
          trackDisplaySize: loadedTrackSize)
      }
    }
    let duration = loadedDuration
    var sample = Double(bucket) / 30
    if loopBuckets > 0 {
      // Container shorter than the nominal loop: pull the sample
      // back inside the asset by whole buckets (the wrap bucket
      // was already mapped to 0 above; this only trims the tail
      // buckets a short container cannot serve).
      if duration.isFinite, duration > 0.2, sample >= duration {
        let usableBuckets = max(1, Int((duration * 30).rounded(.down)))
        sample = Double(bucket % usableBuckets) / 30
      }
    } else if duration.isFinite, duration > 0.2 {
      sample = sample.truncatingRemainder(dividingBy: duration)
    }
    let generator = plateEntry.generator
    generator.appliesPreferredTrackTransform = true
    // Decode at 1.25x plate size, not exactly canvas: poster
    // motion then zooms into real pixels (plateOverscan) instead
    // of upscaling a canvas-sized frame. maximumSize is a
    // fit-inside box, so compute it from the track's display
    // size and the placement mode — for fill, the box must
    // COVER the plate (a landscape source in a portrait canvas
    // would otherwise shrink to plate width and be upscaled
    // ~3x by aspectFill). Capped at natural size: never ask the
    // generator to upscale.
    let plate = plateExtent(extent)
    var maximumSize = plate.size
    if let natural = loadedTrackSize {
      let srcW = abs(natural.width)
      let srcH = abs(natural.height)
      if srcW.isFinite, srcH.isFinite, srcW > 0, srcH > 0,
        srcW <= 8192, srcH <= 8192
      {
        let placementScale = fit
          ? min(plate.width / srcW, plate.height / srcH)
          : max(plate.width / srcW, plate.height / srcH)
        let decodeScale = min(1, placementScale)
        // Floor at 2px: an extreme-aspect plate can round a
        // dimension to 0, and a zero maximumSize is invalid
        // generator input.
        maximumSize = CGSize(
          width: max(2, (srcW * decodeScale).rounded()),
          height: max(2, (srcH * decodeScale).rounded()))
      }
    }
    generator.maximumSize = maximumSize
    // Tolerance just over half a 30fps bucket (1/60s): the
    // default (unbounded) lets the generator return a distant
    // keyframe, which would smear the loop seam; a tighter
    // window could miss the nearest frame of a 24/25fps source
    // (its frame grid sits up to 1/60s off the bucket grid).
    // 0.02s always contains the nearest source frame and never
    // a neighbouring bucket's frame, so the same bucket yields
    // the same frame in preview and export.
    generator.requestedTimeToleranceBefore = CMTime(seconds: 0.02, preferredTimescale: 600)
    generator.requestedTimeToleranceAfter = CMTime(seconds: 0.02, preferredTimescale: 600)
    guard sample.isFinite, sample >= 0 else { return nil }
    // copyCGImage can RAISE as well as throw (corrupt plate,
    // invalid sample time): a raise reads as a failed plate.
    var decodedPlate: CGImage?
    let decodeException = MvmtExceptionGuard.catching {
      decodedPlate = try? generator.copyCGImage(
        at: CMTime(seconds: sample, preferredTimescale: 600), actualTime: nil)
    }
    guard decodeException == nil, let cgImage = decodedPlate,
      cgImage.width > 0, cgImage.height > 0,
      cgImage.width <= 8192, cgImage.height <= 8192
    else {
      evictPlateGenerator(entry: plateEntry)
      return nil
    }
    let filled = placedPlate(CIImage(cgImage: cgImage), extent: extent, fit: fit)
    // Cost = the decoded frame actually retained (up to the
    // 1.25x plate, more in one dimension for fill mismatches),
    // byte-budgeted LRU — 30fps buckets cycle far more distinct
    // frames than the old 10fps grid, so the budget, not a
    // count, is what bounds retention.
    videoFrameCache.set(
      key, filled,
      estimatedBytes: MvmtByteCache<CIImage>.rgbaBytes(
        width: Double(cgImage.width), height: Double(cgImage.height)))
    return filled
  }

  private func posterTitleImage(_ title: String, extent: CGRect) -> CIImage? {
    let key = "title|\(title)|\(Int(extent.width))"
    if let cached = backgroundImageCache.get(key) { return cached }
    guard
      // Slot keyed by title+width: the placed title is CACHED as
      // a lazy graph, so a shared slot would let a later title
      // retroactively rewrite the cached one. Same title+width
      // reuses identical params, which is harmless.
      let text = run(
        "CITextImageGenerator", slot: "title|\(title)|\(Int(extent.width))", inputs: [
        "inputText": title.uppercased(),
        "inputFontName": "Helvetica-Bold",
        "inputFontSize": extent.width * 0.09,
        "inputScaleFactor": 1.0,
      ])
    else { return nil }
    // White text at 90% over the plate, centred near the bottom.
    let tinted = alphaScaled(
      text, factor: 0.9, slot: "title|\(title)|\(Int(extent.width))")
    let x = extent.midX - text.extent.width / 2 - text.extent.minX
    let y = extent.minY + extent.height * 0.08 - text.extent.minY
    let placed = tinted.transformed(
      by: CGAffineTransform(translationX: x, y: y))
    backgroundImageCache.set(
      key, placed,
      estimatedBytes: MvmtByteCache<CIImage>.rgbaBytes(
        width: Double(max(1, text.extent.width)),
        height: Double(max(1, text.extent.height))))
    return placed
  }

  /// Periodic soft light band + fine grain, phase-locked to the
  /// clock (6s sweep period). Deterministic: the grain field is
  /// the static CIRandomGenerator image offset by clock bucket.
  private func lightSweep(
    over image: CIImage, clockSeconds: Double, extent: CGRect, slotSide: String
  ) -> CIImage {
    var output = image
    let phase = (clockSeconds / 6).truncatingRemainder(dividingBy: 1)
    let bandX = extent.minX + CGFloat(phase) * extent.width * 1.4 - extent.width * 0.2
    if let band = run("CILinearGradient", slot: "sweep|\(slotSide)", inputs: [
      "inputPoint0": CIVector(x: bandX - extent.width * 0.18, y: extent.midY),
      "inputPoint1": CIVector(x: bandX + extent.width * 0.18, y: extent.midY),
      "inputColor0": CIColor(red: 1, green: 1, blue: 1, alpha: 0),
      "inputColor1": CIColor(red: 1, green: 1, blue: 1, alpha: 0.10),
    ]) {
      // Fade the band's trailing edge with a second gradient via
      // alpha mask so it reads as a sweep, not a hard step.
      if let falloff = run("CILinearGradient", slot: "sweepMask|\(slotSide)", inputs: [
        "inputPoint0": CIVector(x: bandX, y: extent.midY),
        "inputPoint1": CIVector(x: bandX + extent.width * 0.36, y: extent.midY),
        "inputColor0": CIColor.white,
        "inputColor1": CIColor.black,
      ]), let masked = run("CIBlendWithAlphaMask", slot: "sweep|\(slotSide)", inputs: [
        kCIInputImageKey: band.cropped(to: extent),
        "inputBackgroundImage": CIImage(color: .clear).cropped(to: extent),
        "inputMaskImage": falloff.cropped(to: extent),
      ]) {
        output = masked.composited(over: output).cropped(to: extent)
      }
    }
    let sweepStep = clockSeconds.isFinite
      ? Int(min(1_000_000, max(0, clockSeconds * 12))) : 0
    if let noise = noiseImage(seed: 7, step: sweepStep, extent: extent) {
      let grain = alphaScaled(noise, factor: 0.05, slot: "grain|\(slotSide)")
      output = grain.composited(over: output).cropped(to: extent)
    }
    return output
  }

  // MARK: Transition blend (after staging)

  private func renderTransition(
    _ transition: MvmtTransitionDescriptor,
    request: AVAsynchronousVideoCompositionRequest,
    seconds: Double,
    extent: CGRect,
    forExport: Bool = false,
    tier: PreviewQualityTier = .full,
    compare: MvmtPreviewCompareSnapshot = .off,
    morph: MvmtPosterMorphSnapshot = MvmtPosterMorphSnapshot()
  ) -> CIImage? {
    let continuity = transition.backgroundContinuity
    // Per-side mask need (mirrors JS maskRequiredTakeIds, the
    // prepare/export-gate set): continuity and masked kinds read
    // BOTH sides' masks; a background reads only its own side's.
    // Previously either side's background forced mask computation
    // on both, so the background-less side of a plain transition
    // paid live Vision for a matte nothing consumed.
    // Matte compare reads both sides' mattes, background or not.
    let boundaryNeedsMask = continuity || transition.kind.needsPersonMask
      || compare.mode == .matte
    let p = transition.progress(at: seconds)
    // Endpoint frames (at / outside the window edges, where
    // eased progress is exactly 0 or 1) render ONE side only —
    // staging the other side paid its mask / plate / stencil
    // graph for pixels the endpoint branch below discarded.
    // Stage just the needed side with the identical side /
    // split / mask-need arguments it would get in the pair;
    // applyCompare on it is the endpoint result in every
    // compare mode (original/matte crossfades at p 0/1 are the
    // opaque endpoint image itself). If the needed side is
    // missing, fall through to the pair staging so the
    // degrade-to-the-side-that-exists behaviour is unchanged.
    if p <= 0 || p >= 1 {
      let neededOutgoing = p <= 0
      let neededClip = neededOutgoing
        ? transition.outgoing : transition.incoming
      if let needed = stageClip(
        neededClip, request: request, seconds: seconds,
        extent: extent, splitForeground: continuity,
        needsMask: boundaryNeedsMask || neededClip.background != nil,
        side: neededOutgoing ? 0 : 1,
        forExport: forExport, tier: tier, compare: compare, morph: morph)
      {
        return applyCompare(needed, compare: compare, extent: extent)
      }
    }
    // Continuity interior: stage both sides WITHOUT video
    // effects — they are applied once, after the foreground-
    // over-plate composite below, matching the body spans
    // (whole effected frame). Non-continuity blends read each
    // side's effected composited, as before. Endpoints above
    // keep the effected single-side stage, which is exactly
    // the limit the interior composite approaches.
    let outgoing = stageClip(
      transition.outgoing, request: request, seconds: seconds,
      extent: extent, splitForeground: continuity,
      needsMask: boundaryNeedsMask || transition.outgoing.background != nil, side: 0,
      forExport: forExport, tier: tier, compare: compare, morph: morph,
      applyVideoEffects: !continuity)
    let incoming = stageClip(
      transition.incoming, request: request, seconds: seconds,
      extent: extent, splitForeground: continuity,
      needsMask: boundaryNeedsMask || transition.incoming.background != nil, side: 1,
      forExport: forExport, tier: tier, compare: compare, morph: morph,
      applyVideoEffects: !continuity)
    // A missing side (no handle footage) degrades to the
    // side that exists — the boundary reads as a cut at the
    // window edge instead of a hole. A continuity pair staged
    // uneffected above, so the surviving side's effects land
    // here (whole composite, as its body span reads) instead
    // of popping off for the degraded window; non-continuity
    // sides already carry theirs from stageClip.
    guard let outgoing, let incoming else {
      func degraded(
        _ staged: StagedClip, _ clip: MvmtClipLayerDescriptor
      ) -> StagedClip {
        var result = staged
        guard continuity, !clip.videoEffects.isEmpty,
          compare.mode != .original, compare.mode != .matte
        else { return result }
        result.composited = MvmtVideoEffects.apply(
          result.composited, effects: clip.videoEffects,
          clipLocalTime: seconds - clip.clipStartSeconds,
          canvasSize: extent.size, ciContext: nil)
        return result
      }
      if let outgoing {
        return applyCompare(
          degraded(outgoing, transition.outgoing),
          compare: compare, extent: extent)
      }
      if let incoming {
        return applyCompare(
          degraded(incoming, transition.incoming),
          compare: compare, extent: extent)
      }
      return nil
    }

    // Preview compare inside a transition window. The composite
    // side (split's right half) runs the exact blend below; the
    // original/matte side crossfades at the same progress —
    // running blend() twice in one graph would collide on its
    // fixed filter slots (P0-4), and compare is a mask-quality
    // aid, not a transition-fidelity one. Body spans (the vast
    // majority of frames) are exact in every mode. The compare
    // crossfade's own slot keeps it clear of the blend's slots.
    if compare.mode == .original || compare.mode == .matte {
      let black = CIImage(color: .black).cropped(to: extent)
      let outImage = compare.mode == .original ? outgoing.original : (outgoing.matte ?? black)
      let inImage = compare.mode == .original ? incoming.original : (incoming.matte ?? black)
      return crossfade(outImage, inImage, progress: p, extent: extent, slot: "compare")
    }

    // Interior progress only here: endpoints returned above
    // (single-side stage), or degraded through the guard.
    if continuity {
      // Foregrounds run the effect over transparency; backgrounds
      // crossfade untransformed — or run as ONE shared plate on
      // the composition clock when both clips carry the same
      // background (true continuity: no restart, no blend seam).
      // background-only: performer hard-cuts on the boundary while
      // the plate transitions behind them (spec §6.2).
      let foreground: CIImage =
        transition.backgroundMode == "background-only"
        ? (seconds < (transition.startSeconds + transition.endSeconds) / 2
          ? outgoing.foreground : incoming.foreground)
        : blend(
          kind: transition.kind, outgoing: outgoing.foreground,
          incoming: incoming.foreground, progress: p,
          transition: transition, extent: extent,
          base: CIImage(color: .clear).cropped(to: extent),
          outgoingMask: outgoing.mask, incomingMask: incoming.mask)
      let plate: CIImage
      if let jump = transition.locationJumpCutSeconds {
        // Location jump-cut: plate swaps hard on the beat,
        // foreground transition runs uninterrupted over it.
        plate = seconds < jump ? outgoing.background : incoming.background
      } else if let outBg = transition.outgoing.background,
        let inBg = transition.incoming.background,
        outBg.kind != "blurred",
        outBg.continuityIdentity == inBg.continuityIdentity,
        // With a contact shadow on either side, the shared
        // plate would drop it for the window and pop at the
        // edges: crossfade the grounded backgrounds instead
        // (same plate identity + composition clock, so only
        // the shadow morphs between performers). Same for a
        // faded plate (backgroundOpacity < 1): the blend is
        // over each side's own original frame, which a single
        // shared plate cannot reproduce.
        CompositeMatchResolved(record: outBg.composite).shadow <= 0.001
          && CompositeMatchResolved(record: inBg.composite).shadow <= 0.001
          && outBg.resolvedBackgroundOpacity >= 0.999
          && inBg.resolvedBackgroundOpacity >= 0.999
      {
        // Same run-local poster clock + live morph override the
        // body spans read, so the shared plate agrees with both
        // sides at the window edges (no bloom restart, no morph
        // drop inside the window). Keyframes resolve on the
        // outgoing anchor like its body span (stageClip order:
        // keyframes, then morph) — the song-frame clock
        // extrapolates across the window, so a keyframed
        // glow/depth does not pop to its static value inside
        // the transition and back out at the edges.
        var sharedBg = outBg
        _ = sharedBg.applyKeyframes(
          clipStartSeconds: transition.outgoing.clipStartSeconds,
          compositionSeconds: seconds)
        if morph.applies(toTakeId: transition.outgoing.takeId),
          sharedBg.poster != nil
        {
          sharedBg.poster?.animationAmount = morph.amount
        }
        let sharedAnimateMode = sharedBg.poster?.animate != nil
          || sharedBg.poster?.animationAmount != nil
        plate = backgroundImage(
          sharedBg,
          clockSeconds: sharedAnimateMode
            ? max(0, seconds - transition.outgoing.posterRunStartSeconds)
            : seconds,
          extent: extent, slotSide: "plate",
          forExport: forExport, tier: tier)
      } else {
        // Own slot: the foreground blend above may crossfade in
        // the same graph (continuity + crossfade kind).
        plate = crossfade(
          outgoing.background, incoming.background, progress: p, extent: extent,
          slot: "plate")
      }
      var composited = foreground.composited(over: plate).cropped(to: extent)
      // Video effects AFTER the foreground-over-plate
      // composite (see stageClip): the body spans effect
      // plate + person together, so the window must too, or
      // the plate pops clean at both edges. Both clips'
      // effect lists are applied to the SAME finished
      // composite — each at its own unclamped clip-local time,
      // exactly as its body span reads — and crossfaded by
      // progress: p→0 is the outgoing body frame, p→1 the
      // incoming one, a one-sided effect fades in/out across
      // the window instead of snapping on the person only, and
      // the common same-preset-both-sides case keeps the plate
      // effected throughout (two effect graphs + one crossfade,
      // continuity-with-effects windows only; no effects on
      // either side adds no graph node). background-only
      // hard-cuts the performer at the midpoint, so its effect
      // mix steps there too rather than pre-blending the
      // incoming effect over the outgoing performer.
      // Original/matte compare returned above, so split
      // compare's right half is this effected composite.
      let outgoingEffects = transition.outgoing.videoEffects
      let incomingEffects = transition.incoming.videoEffects
      if !outgoingEffects.isEmpty || !incomingEffects.isEmpty {
        let effectMix: Double =
          transition.backgroundMode == "background-only"
          ? (seconds < (transition.startSeconds + transition.endSeconds) / 2
            ? 0 : 1)
          : p
        func effected(_ effects: [MvmtVideoEffectSpec], clipStart: Double) -> CIImage {
          effects.isEmpty
            ? composited
            : MvmtVideoEffects.apply(
              composited, effects: effects,
              clipLocalTime: seconds - clipStart,
              canvasSize: extent.size, ciContext: nil)
        }
        if effectMix <= 0 {
          composited = effected(
            outgoingEffects, clipStart: transition.outgoing.clipStartSeconds)
        } else if effectMix >= 1 {
          composited = effected(
            incomingEffects, clipStart: transition.incoming.clipStartSeconds)
        } else {
          composited = crossfade(
            effected(
              outgoingEffects, clipStart: transition.outgoing.clipStartSeconds),
            effected(
              incomingEffects, clipStart: transition.incoming.clipStartSeconds),
            progress: effectMix, extent: extent, slot: "continuityEffects")
        }
      }
      return splitCompareIfNeeded(
        composited, outgoing: outgoing, incoming: incoming,
        progress: p, compare: compare, extent: extent)
    }

    let composited = blend(
      kind: transition.kind, outgoing: outgoing.composited,
      incoming: incoming.composited, progress: p,
      transition: transition, extent: extent,
      base: CIImage(color: .black).cropped(to: extent),
      outgoingMask: outgoing.mask, incomingMask: incoming.mask)
    return splitCompareIfNeeded(
      composited, outgoing: outgoing, incoming: incoming,
      progress: p, compare: compare, extent: extent)
  }

  /// Split compare over a finished transition blend: originals
  /// crossfade at the window progress (see renderTransition),
  /// composite side is the exact blend. Off returns it untouched.
  private func splitCompareIfNeeded(
    _ composited: CIImage, outgoing: StagedClip, incoming: StagedClip,
    progress p: Double, compare: MvmtPreviewCompareSnapshot, extent: CGRect
  ) -> CIImage {
    guard compare.mode == .split else { return composited }
    let original = crossfade(
      outgoing.original, incoming.original, progress: p, extent: extent,
      slot: "compare")
    return splitCompareImage(
      original: original, composited: composited,
      splitX: compare.splitX, extent: extent)
  }

  /// The 16 two-input blends. `base` is what shows through gaps
  /// (black normally, transparency for continuity foregrounds).
  private func blend(
    kind: MvmtTransitionKind,
    outgoing out: CIImage,
    incoming inc: CIImage,
    progress p: Double,
    transition: MvmtTransitionDescriptor,
    extent: CGRect,
    base: CIImage,
    outgoingMask: CIImage?,
    incomingMask: CIImage?
  ) -> CIImage {
    let intensity = max(0, min(1, transition.intensity))
    let seed = transition.seed
    let direction = transition.direction
    let peak = sin(p * Double.pi)  // 0 at both ends, 1 mid-window
    let w = extent.width
    let h = extent.height

    // Creative catalog: effects over the staged pair (the
    // mask/photo set also reads the staged person masks; nil
    // mask = whole-frame fallback inside the engine).
    // frameIndex is progress on a fixed 48-step grid —
    // deterministic frame time, identical preview/export. This
    // is the ONE blend path both preview and export run.
    if let creative = kind.creativeKind {
      return creativeEngine.render(
        kind: creative, outgoing: out, incoming: inc,
        progress: p, frameIndex: Int(p * 48),
        intensity: intensity, seed: seed, extent: extent,
        params: transition.params, direction: direction,
        focal: transition.focalPoint(extent: extent),
        motionBlur: transition.motionBlur,
        colorHex: transition.colorHex,
        outgoingMask: outgoingMask, incomingMask: incomingMask
      ).composited(over: base).cropped(to: extent)
    }

    switch kind {
    case .crossDissolve, .crossfade:
      // Catalog gamma bends the blend curve (1 = linear dissolve).
      let gamma = max(0.5, min(2, transition.param("gamma", default: 1)))
      return crossfade(out, inc, progress: pow(p, gamma), extent: extent)

    case .locationJumpCut:
      // The plate swap itself happens in renderTransition
      // (continuity + locationJumpCutSeconds); here the person
      // layer crossfades with the catalog punch/flash on top.
      // Without backgrounds/masks this is the disclosed fallback:
      // crossfade + punch + flash, no world jump.
      let punch = max(0, min(0.3, transition.param("punch", default: 0.06)))
      let mixed = crossfade(out, inc, progress: p, extent: extent)
      var result = mixed.transformed(by: Self.aboutCenter(
        extent: extent, scale: CGFloat(1 + punch * peak)))
        .cropped(to: extent)
      let flashAmount = max(0, min(1, transition.param("flash", default: 0)))
      if flashAmount > 0.001 {
        let flashColor =
          transition.colorHex.flatMap { Self.color(hex: $0) } ?? .white
        result = alphaScaled(
          CIImage(color: flashColor).cropped(to: extent),
          factor: peak * flashAmount, slot: "jumpFlash")
          .composited(over: result).cropped(to: extent)
      }
      return result

    case .dip:
      // Through the base (black; transparency under continuity,
      // so the plate shows through the dip). Dip-to-white / colour
      // via catalog param or colorHex, never under continuity.
      let dipBase: CIImage = {
        if transition.backgroundContinuity { return base }
        if let hex = transition.colorHex, let c = Self.color(hex: hex) {
          return CIImage(color: c).cropped(to: extent)
        }
        if transition.params["color"] == "white" {
          return CIImage(color: .white).cropped(to: extent)
        }
        return base
      }()
      // Catalog hold: fraction of the window spent AT the colour,
      // centred on the boundary (0 = touch and return).
      let hold = max(0, min(0.6, transition.param("hold", default: 0)))
      let fadeSpan = max(0.01, 0.5 - hold / 2)
      if p < fadeSpan {
        return alphaScaled(out, factor: 1 - p / fadeSpan, slot: "dip")
          .composited(over: dipBase).cropped(to: extent)
      }
      if p > 1 - fadeSpan {
        return alphaScaled(inc, factor: (p - (1 - fadeSpan)) / fadeSpan, slot: "dip")
          .composited(over: dipBase).cropped(to: extent)
      }
      return dipBase

    case .slide:
      let offset = Self.entryOffset(direction: direction, extent: extent)
      // Catalog parallax: outgoing drifts against the slide;
      // softness blurs the incoming card's leading edge (whole-
      // card blur peaking mid-window, the cheap approximation).
      let parallax = max(0, min(0.5, transition.param("parallax", default: 0.15)))
      let outMoved = out.transformed(by: CGAffineTransform(
        translationX: -offset.x * CGFloat(parallax * p),
        y: -offset.y * CGFloat(parallax * p)))
      var moved = inc.transformed(by: CGAffineTransform(
        translationX: offset.x * CGFloat(1 - p),
        y: offset.y * CGFloat(1 - p)))
      let softness = max(0, min(1, transition.param("softness", default: 0.05)))
      if softness > 0.01 {
        moved = blurred(
          moved, radius: CGFloat(peak * softness * 24),
          extent: extent, slot: "blur|slide")
      }
      return moved.composited(over: outMoved)
        .composited(over: base).cropped(to: extent)

    case .push, .whipPan:
      let offset = Self.entryOffset(direction: direction, extent: extent)
      // Push catalog gap: a sliver of base between the two cards.
      // Whip catalog overshoot: travel overshoots past rest at the
      // peak, settling by p = 1.
      let gap = kind == .push
        ? max(0, min(0.1, transition.param("gap", default: 0))) : 0
      let overshoot = kind == .whipPan
        ? max(0, min(0.3, transition.param("overshoot", default: 0.06))) : 0
      let travel = p + overshoot * peak * (p - 0.5) * 2
      var outMoved = out.transformed(by: CGAffineTransform(
        translationX: -offset.x * CGFloat(travel + gap / 2),
        y: -offset.y * CGFloat(travel + gap / 2)))
      var incMoved = inc.transformed(by: CGAffineTransform(
        translationX: offset.x * CGFloat(1 - travel + gap / 2),
        y: offset.y * CGFloat(1 - travel + gap / 2)))
      if kind == .whipPan {
        // Descriptor motionBlur wins; catalog blur param is the
        // default when the inspector slider was never touched.
        let blurAmount = transition.motionBlur
          ?? transition.param("blur", default: 0.8)
        let radius = peak * 48 * intensity * (0.25 + 0.75 * blurAmount)
        let angle = (direction == "up" || direction == "down")
          ? Double.pi / 2 : 0
        outMoved = motionBlurred(outMoved, radius: radius, angle: angle, slot: "whipOut")
        incMoved = motionBlurred(incMoved, radius: radius, angle: angle, slot: "whipIn")
      }
      return incMoved.composited(over: outMoved)
        .composited(over: base).cropped(to: extent)

    case .wipe:
      // Catalog softness = edge band, angle tilts the edge,
      // border draws a bright line on the travelling edge.
      let softness = max(0, min(1, transition.param("softness", default: 0.08)))
      let angle = max(-45, min(45, transition.param("angle", default: 0)))
      let mask = wipeMask(
        direction: direction, progress: p, extent: extent,
        soft: CGFloat(8 + softness * 220), angleDegrees: angle)
      var result = maskedBlend(incoming: inc, outgoing: out, mask: mask, extent: extent)
      let border = max(0, min(0.05, transition.param("border", default: 0)))
      if border > 0.0005 {
        let edgeMask = wipeMask(
          direction: direction, progress: p, extent: extent,
          soft: CGFloat(max(2, border * Double(min(w, h)))),
          angleDegrees: angle, slot: "wipeEdge")
        let line = maskedBlend(
          incoming: CIImage(color: .white).cropped(to: extent),
          outgoing: CIImage(color: .clear).cropped(to: extent),
          mask: edgeMask, extent: extent, slot: "blend|wipeBorder")
        result = alphaScaled(line, factor: 0.85, slot: "wipeBorderAlpha")
          .composited(over: result).cropped(to: extent)
      }
      return result

    case .zoomBlur:
      // Catalog direction in/out, zoom amount, blur; focal point
      // is the zoom pivot (descriptor focalX/focalY).
      let zoomAmount = max(1.1, min(3, transition.param("zoom", default: 1.8)))
      let zoomOut = transition.params["direction"] == "out"
      let focal = transition.focalPoint(extent: extent)
      let outScale = zoomOut
        ? 1 + (zoomAmount - 1) * (1 - p) * intensity
        : 1 + 0.18 * p * intensity
      let incScale = zoomOut
        ? 1 + 0.18 * (1 - p) * intensity
        : 1 + (zoomAmount - 1) * (1 - p) * intensity
      var outZoom = out.transformed(by: Self.aboutPoint(
        focal, extent: extent, scale: CGFloat(outScale)))
      var incZoom = inc.transformed(by: Self.aboutPoint(
        focal, extent: extent, scale: CGFloat(incScale)))
      let blurAmount = transition.motionBlur
        ?? transition.param("blur", default: 0.7)
      if blurAmount > 0.01 {
        let radius = CGFloat(peak * blurAmount * 28 * intensity)
        outZoom = blurred(outZoom, radius: radius, extent: extent, slot: "blur|zoomOut")
        incZoom = blurred(incZoom, radius: radius, extent: extent, slot: "blur|zoomIn")
      }
      return alphaScaled(incZoom, factor: p, slot: "zoom")
        .composited(over: outZoom).cropped(to: extent)

    case .spin:
      // Catalog direction clockwise/counter (params, preserved by
      // edl.ts), turns, blur; focal point is the pivot. Legacy
      // top-level direction 'right' still flips the sign.
      let counter = transition.params["direction"] == "counter"
        || direction == "right"
      let sign: Double = counter ? -1 : 1
      let turns = max(0.25, min(2, transition.param("turns", default: 0.5)))
      let focal = transition.focalPoint(extent: extent)
      var outSpin = out.transformed(by: Self.aboutPoint(
        focal, extent: extent, scale: CGFloat(1 - 0.25 * p),
        rotation: CGFloat(sign * p * turns * Double.pi * intensity)))
      var incSpin = inc.transformed(by: Self.aboutPoint(
        focal, extent: extent, scale: CGFloat(0.45 + 0.55 * p),
        rotation: CGFloat(-sign * (1 - p) * turns * 2 * Double.pi * intensity)))
      let blurAmount = transition.motionBlur
        ?? transition.param("blur", default: 0.6)
      if blurAmount > 0.01 {
        let radius = CGFloat(peak * blurAmount * 20 * intensity)
        outSpin = blurred(outSpin, radius: radius, extent: extent, slot: "blur|spinOut")
        incSpin = blurred(incSpin, radius: radius, extent: extent, slot: "blur|spinIn")
      }
      return alphaScaled(incSpin, factor: p, slot: "spin")
        .composited(over: outSpin)
        .composited(over: base).cropped(to: extent)

    case .iris:
      // Catalog shape/softness/invert; focal point is the iris
      // centre. Diamond/rectangle stretch the radial mask
      // (anisotropic scale about the focal point) — a shaped
      // reveal, not a true polygon clip.
      let invert = transition.paramBool("invert")
      let progress = invert ? 1 - p : p
      let focal = transition.focalPoint(extent: extent)
      let maxRadius = sqrt(w * w + h * h) / 2
      let radius = CGFloat(progress) * maxRadius
      let softness = max(0, min(1, transition.param("softness", default: 0.1)))
      let soft = CGFloat(4 + softness * 180)
      guard var mask = run("CIRadialGradient", slot: "iris", inputs: [
        "inputCenter": CIVector(x: focal.x, y: focal.y),
        "inputRadius0": max(0, radius - soft),
        "inputRadius1": radius + soft,
        "inputColor0": CIColor.white,
        "inputColor1": CIColor.black,
      ]) else { return crossfade(out, inc, progress: p, extent: extent) }
      switch transition.params["shape"] {
      case "diamond":
        mask = mask.transformed(by: Self.aboutPoint(
          focal, extent: extent, scaleX: 1.35, scaleY: 0.75, rotation: .pi / 4))
      case "rectangle":
        mask = mask.transformed(by: Self.aboutPoint(
          focal, extent: extent, scaleX: 1.5, scaleY: 0.8))
      default:
        break
      }
      return maskedBlend(
        incoming: inc, outgoing: out, mask: mask.cropped(to: extent),
        extent: extent)

    case .glitch:
      var mixed = crossfade(out, inc, progress: p, extent: extent)
      // Deterministic slice displacement: noise field offset by
      // seed + progress step (24 steps across the window), amount
      // peaking mid-transition.
      let slices = max(4, min(48, transition.param("slices", default: 18)))
      let step = Int(p * slices)
      if let noise = noiseImage(seed: seed, step: step, extent: extent),
        let displaced = run("CIDisplacementDistortion", slot: "glitch", inputs: [
          kCIInputImageKey: mixed.clampedToExtent(),
          "inputDisplacementImage": noise,
          "inputScale": peak * (12 + slices) * intensity,
        ])
      {
        mixed = displaced.cropped(to: extent)
      }
      let jitter = (Self.hash01(seed: seed, step: step, salt: 3) - 0.5)
        * peak * 18 * intensity
      mixed = mixed.transformed(
        by: CGAffineTransform(translationX: CGFloat(jitter), y: 0))
        .cropped(to: extent)
      let rgbOffset = max(0, min(1, transition.param("rgbOffset", default: 0.4)))
      return rgbSplit(
        mixed, amount: peak * 28 * rgbOffset * intensity, extent: extent)

    case .rgbSplit:
      let mixed = crossfade(out, inc, progress: p, extent: extent)
      let offset = max(0, min(1, transition.param("offset", default: 0.5)))
      let angle = transition.param("angle", default: 0) * Double.pi / 180
      return rgbSplit(
        mixed, amount: peak * 52 * offset * intensity,
        angle: angle, extent: extent)

    case .pixelate:
      let mixed = crossfade(out, inc, progress: p, extent: extent)
      let block = max(0, min(1, transition.param("block", default: 0.7)))
      let scale = 1 + peak * 60 * block * intensity
      let focal = transition.focalPoint(extent: extent)
      guard var pixelated = run("CIPixellate", slot: "pixelate", inputs: [
        kCIInputImageKey: mixed,
        "inputCenter": CIVector(x: focal.x, y: focal.y),
        "inputScale": scale,
      ]) else { return mixed }
      pixelated = pixelated.cropped(to: extent)
      if transition.paramBool("dither"),
        let noise = noiseImage(seed: seed, step: 7, extent: extent)
      {
        pixelated = alphaScaled(
          noise, factor: peak * 0.18, slot: "pixelDither")
          .composited(over: pixelated).cropped(to: extent)
      }
      return pixelated

    case .swirl:
      // Catalog direction/strength/radius; focal = vortex centre.
      let sign: Double = transition.params["direction"] == "counter" ? -1 : 1
      let strength = max(0, min(1, transition.param("strength", default: 0.6)))
      let radiusParam = max(0.2, min(1.5, transition.param("radius", default: 0.9)))
      let radius = Double(sqrt(w * w + h * h) / 2) * radiusParam
      let focal = transition.focalPoint(extent: extent)
      let angle = sign * 5.3 * strength * intensity
      let outTwirl = twirled(
        out, angle: p * angle, radius: radius, center: focal,
        slot: "swirlOut", extent: extent)
      let incTwirl = twirled(
        inc, angle: -(1 - p) * angle, radius: radius, center: focal,
        slot: "swirlIn", extent: extent)
      return crossfade(outTwirl, incTwirl, progress: p, extent: extent)

    case .mirrorFlip:
      // Fold: outgoing crossfades into a mirrored incoming, which
      // un-flips (scaleX -1 → 1 about the centre) into the true
      // incoming. Direction 'up'/'down' folds vertically.
      // Catalog axis param wins; legacy direction up/down = vertical.
      let vertical = transition.params["axis"] == "horizontal"
        || direction == "up" || direction == "down"
      let flip = 1 - 2 * (1 - p)  // -1 at p=0 … 1 at p=1
      let folded = inc.transformed(by: Self.aboutCenter(
        extent: extent,
        scaleX: vertical ? 1 : CGFloat(flip),
        scaleY: vertical ? CGFloat(flip) : 1))
      let reveal = min(1, p * 1.6)
      var result = alphaScaled(folded, factor: reveal, slot: "mirror")
        .composited(over: out)
        .composited(over: base).cropped(to: extent)
      // Catalog segments > 2 folds further via kaleidoscope at
      // the peak (2 = the plain fold above).
      let segments = Int(max(2, min(8, transition.param("segments", default: 2))))
      if segments > 2,
        let kaleido = run("CIKaleidoscope", slot: "mirrorKaleido", inputs: [
          kCIInputImageKey: result.clampedToExtent(),
          "inputCount": segments,
          "inputCenter": CIVector(x: extent.midX, y: extent.midY),
          "inputAngle": p * Double.pi * intensity,
        ])
      {
        result = alphaScaled(
          kaleido.cropped(to: extent), factor: peak * 0.7, slot: "mirrorKaleidoAlpha")
          .composited(over: result).cropped(to: extent)
      }
      return result

    case .prismSplit:
      var mixed = crossfade(out, inc, progress: p, extent: extent)
      let facets = Int(max(3, min(24, transition.param("facets", default: 9))))
      let rotation = max(0, min(1, transition.param("rotation", default: 0.4)))
      let focal = transition.focalPoint(extent: extent)
      if let kaleido = run("CIKaleidoscope", slot: "prism", inputs: [
        kCIInputImageKey: mixed.clampedToExtent(),
        "inputCount": facets,
        "inputCenter": CIVector(x: focal.x, y: focal.y),
        "inputAngle": p * Double.pi * (0.25 + rotation) * intensity,
      ]) {
        mixed = alphaScaled(
          kaleido.cropped(to: extent), factor: peak * 0.85, slot: "prism")
          .composited(over: mixed).cropped(to: extent)
      }
      let dispersion = max(0, min(1, transition.param("dispersion", default: 0.5)))
      return rgbSplit(
        mixed, amount: peak * 20 * dispersion * intensity, extent: extent)

    case .blur:
      // Blur dissolve: both sides soften toward the midpoint
      // (radius peaks mid-window), crossfading through the blur.
      let radius = CGFloat(peak * 36 * intensity)
      let outBlur = radius > 0.5
        ? blurred(out, radius: radius, extent: extent, slot: "blur|out") : out
      let incBlur = radius > 0.5
        ? blurred(inc, radius: radius, extent: extent, slot: "blur|in") : inc
      return crossfade(outBlur, incBlur, progress: p, extent: extent)

    case .flash:
      // Flash burst: exposure envelope to white at the midpoint,
      // incoming revealed as the flash decays. Intensity scales
      // the white peak (0 = plain crossfade).
      let mixed = crossfade(out, inc, progress: p, extent: extent)
      let flashColor = transition.colorHex.flatMap { Self.color(hex: $0) } ?? .white
      let white = CIImage(color: flashColor).cropped(to: extent)
      return alphaScaled(white, factor: peak * intensity, slot: "flash")
        .composited(over: mixed).cropped(to: extent)

    case .flashBurst:
      // White burst peaking AT the boundary: progress already
      // warps p = 0.5 onto the beat peak, and the cubed sine
      // envelope is narrower than .flash's, so the frame blows
      // out briefly and the swap hides under it (the underlying
      // mix is compressed into the middle of the window). A
      // radial white core over a uniform wash sells the burst;
      // a small zoom punch rides the envelope. Catalog params:
      // flashes 1..6 (extra bursts across the window, the
      // boundary burst always strongest), duty 0.1..0.9 burst
      // width (default 0.45), invert = black burst; plus
      // amount 0..1 / zoom 0..0.2, colorHex overrides the
      // colour. Intensity 0 = plain crossfade. Every term is
      // 0 at both ends, so the window edges match the body
      // spans exactly.
      let amount = max(0, min(1, transition.param("amount", default: 1)))
      let duty = max(0.1, min(0.9, transition.param("duty", default: 0.45)))
      let flashes = Int(max(1, min(6, transition.param("flashes", default: 1))))
      let envelope = pow(peak, max(0.5, min(4, (1 - duty) * 4)))
      let extraBursts = flashes > 1
        ? pow(abs(sin(p * Double.pi * Double(flashes))), 3) * 0.85 : 0
      let burst = max(envelope, extraBursts) * intensity * amount
      var mixed = crossfade(
        out, inc, progress: Self.smoothstep(0.25, 0.75, p),
        extent: extent, slot: "flashBurstMix")
      let zoom = max(0, min(0.2, transition.param("zoom", default: 0.06)))
      if zoom > 0.001, burst > 0.001 {
        mixed = mixed.transformed(by: Self.aboutCenter(
          extent: extent, scale: CGFloat(1 + zoom * burst)))
          .cropped(to: extent)
      }
      guard burst > 0.001 else { return mixed }
      let burstColor = transition.colorHex.flatMap { Self.color(hex: $0) }
        ?? (transition.paramBool("invert") ? .black : .white)
      var result = alphaScaled(
        CIImage(color: burstColor).cropped(to: extent),
        factor: burst * 0.85, slot: "flashBurst")
        .composited(over: mixed).cropped(to: extent)
      // Radial core; filter failure keeps the uniform burst.
      let focal = transition.focalPoint(extent: extent)
      let coreRadius = sqrt(w * w + h * h) / 2
      if let core = run("CIRadialGradient", slot: "flashBurstCore", inputs: [
        "inputCenter": CIVector(x: focal.x, y: focal.y),
        "inputRadius0": 0,
        "inputRadius1": coreRadius,
        "inputColor0": CIColor(
          red: burstColor.red, green: burstColor.green,
          blue: burstColor.blue, alpha: CGFloat(burst)),
        "inputColor1": CIColor(
          red: burstColor.red, green: burstColor.green,
          blue: burstColor.blue, alpha: 0),
      ]) {
        result = core.cropped(to: extent)
          .composited(over: result).cropped(to: extent)
      }
      return result

    case .splitWipe:
      // Split-screen wipe, two shapes by direction (the Auto
      // inset-flash preset alternates left/right, so they must
      // not render identically): left/up = incoming enters from
      // BOTH sides, outgoing centre band shrinking to a seam;
      // right/down = incoming CENTRE band expanding, outgoing
      // pushed to both sides (outgoing bands of (1-p)/2 laid
      // over the incoming frame). Either way the edges meet
      // exactly at p = 1 and the frame is pure outgoing at
      // p = 0. Direction up/down (or param orientation
      // "horizontal") splits top/bottom instead of left/right.
      // Catalog params: angle -45..45
      // tilts both edges (seam rects rotate to match),
      // softness 0..1 like wipe (default 0.04 — split-screen
      // edges read hard), border 0..0.05 seam width fraction
      // (default 0.01, 0 = none), seam fades with the peak so
      // it never pops at the edges.
      let horizontal = direction == "up" || direction == "down"
        || transition.params["orientation"] == "horizontal"
      let softness = max(0, min(1, transition.param("softness", default: 0.04)))
      let soft = CGFloat(4 + softness * 160)
      let angle = max(-45, min(45, transition.param("angle", default: 0)))
      let centreExpand = direction == "right" || direction == "down"
      let bandProgress = centreExpand ? (1 - p) / 2 : p / 2
      let firstMask = wipeMask(
        direction: horizontal ? "up" : "right", progress: bandProgress,
        extent: extent, soft: soft, angleDegrees: angle,
        slot: "splitWipeFirst")
      var result = maskedBlend(
        incoming: centreExpand ? out : inc,
        outgoing: centreExpand ? inc : out, mask: firstMask,
        extent: extent, slot: "blend|splitWipeFirst")
      let secondMask = wipeMask(
        direction: horizontal ? "down" : "left", progress: bandProgress,
        extent: extent, soft: soft, angleDegrees: angle,
        slot: "splitWipeSecond")
      result = maskedBlend(
        incoming: centreExpand ? out : inc, outgoing: result, mask: secondMask,
        extent: extent, slot: "blend|splitWipeSecond")
      let border = max(0, min(0.05, transition.param("border", default: 0.01)))
      if border > 0.0005 {
        let seamPx = max(2, border * Double(min(w, h)))
        let seamColor = transition.colorHex.flatMap { Self.color(hex: $0) } ?? .white
        // Seam rects on both travelling edges (sharp rects, no
        // extra mask passes). Edge positions mirror wipeMask's
        // travel at progress p/2, centred on the edge.
        let firstEdge = horizontal
          ? extent.minY + CGFloat(bandProgress) * extent.height
          : extent.minX + CGFloat(bandProgress) * extent.width
        let secondEdge = horizontal
          ? extent.maxY - CGFloat(bandProgress) * extent.height
          : extent.maxX - CGFloat(bandProgress) * extent.width
        func seamRect(edge: CGFloat) -> CGRect {
          horizontal
            ? CGRect(
              x: extent.minX, y: edge - CGFloat(seamPx) / 2,
              width: extent.width, height: CGFloat(seamPx))
            : CGRect(
              x: edge - CGFloat(seamPx) / 2, y: extent.minY,
              width: CGFloat(seamPx), height: extent.height)
        }
        var seams = CIImage(color: seamColor)
          .cropped(to: seamRect(edge: secondEdge))
          .composited(over: CIImage(color: seamColor)
            .cropped(to: seamRect(edge: firstEdge)))
        if angle != 0 {
          seams = seams.transformed(by: Self.aboutCenter(
            extent: extent, scale: 1,
            rotation: CGFloat(angle * Double.pi / 180)))
        }
        result = alphaScaled(
          seams, factor: peak * 0.9, slot: "splitWipeSeam")
          .composited(over: result).cropped(to: extent)
      }
      return result

    case .filmBurn, .lightLeak, .morphWarp, .kaleidoscope,
      .beatDropZoom, .bassShake, .lyricSwipe, .strobeCut,
      .vinylSpin, .tapeRewind, .neonTrail, .echoGhost,
      .tempoRamp, .shutter, .pageCurl,
      .outlineFlash, .heartsBurst, .freezeGhost, .scribbleWipe,
      .cloneSplit, .insetZoom, .silhouette, .photoPolaroid,
      .photoStamp, .photoStack, .tornPaper, .stickerPeel,
      .chalkSketch, .inkSplash, .halftoneDissolve, .neonTrace,
      .mirrorShard, .filmStrip, .sprayStencil, .echoStepPrint,
      .clockWipe, .blinds, .checkerboard, .heartWipe, .starWipe,
      .diagonalSlide, .stretchSqueeze, .roll, .bounceDrop, .swing,
      .doorSplit, .zoomRotate, .tvOff, .confettiBurst,
      .bokehDissolve, .smokeDissolve, .ripple, .fisheyeWarp,
      .cubeFold, .gradientBlurWipe:
      // Unreachable: delegated above. Crossfade is the defined
      // fallback if that ever changes.
      return crossfade(out, inc, progress: p, extent: extent)

    case .occlusionWipe:
      // Object Mask / Occlusion Wipe: the incoming subject's
      // silhouette grows out of itself (blurred person mask,
      // threshold sweeping down with progress), delayed where
      // the outgoing subject occludes it; a final smoothstep
      // guarantees full reveal by p=1. No mask (no person found)
      // degrades to a plain wipe.
      // Catalog reveal/feather/grow/edgeGlow; direction drives
      // the no-mask wipe fallback below.
      let revealWithOutgoing = transition.params["reveal"] != "incoming"
      let primaryMask = revealWithOutgoing ? (outgoingMask ?? incomingMask) : incomingMask
      guard let primaryMask else {
        let mask = wipeMask(direction: direction, progress: p, extent: extent)
        return maskedBlend(incoming: inc, outgoing: out, mask: mask, extent: extent)
      }
      let feather = max(0, min(1, transition.param("feather", default: 0.25)))
      let grow = max(0, min(1, transition.param("grow", default: 0.4)))
      let grown = blurred(
        primaryMask,
        radius: CGFloat((1 - p) * (24 + grow * 80) + 2 + feather * 24),
        extent: extent, slot: "blur|occlusion")
      var reveal = thresholded(
        grown, gain: 2.2 - feather,
        bias: -(1 - p) * (1.2 + grow * 2.4), extent: extent,
        slot: "threshold|reveal")
      if revealWithOutgoing == false, let outgoingMask {
        // Occlusion: reveal is suppressed inside the outgoing
        // silhouette early in the window, releasing as p → 1.
        let suppress = thresholded(
          outgoingMask, gain: -0.7 * (1 - p), bias: 1, extent: extent,
          slot: "threshold|suppress")
        if let multiplied = run("CIMultiplyCompositing", slot: "occlusion", inputs: [
          kCIInputImageKey: reveal,
          "inputBackgroundImage": suppress,
        ]) {
          reveal = multiplied.cropped(to: extent)
        }
      }
      let floor = Self.smoothstep(0.8, 1, p)
      if floor > 0.001 {
        let floorImage = CIImage(
          color: CIColor(red: floor, green: floor, blue: floor))
          .cropped(to: extent)
        if let maxed = run("CIMaximumCompositing", slot: "occlusionFloor", inputs: [
          kCIInputImageKey: reveal,
          "inputBackgroundImage": floorImage,
        ]) {
          reveal = maxed.cropped(to: extent)
        }
      }
      var result = maskedBlend(incoming: inc, outgoing: out, mask: reveal, extent: extent)
      let edgeGlow = max(0, min(1, transition.param("edgeGlow", default: 0)))
      if edgeGlow > 0.001 {
        let glow = blurred(
          reveal, radius: 18, extent: extent, slot: "blur|occlusionGlow")
        result = alphaScaled(glow, factor: peak * edgeGlow * 0.6, slot: "occlusionGlow")
          .composited(over: result).cropped(to: extent)
      }
      return result
    }
  }

  // MARK: Blend primitives (reused filters)

  /// SLOT DISCIPLINE (masking QA P0-4): a CIFilter's outputImage
  /// is a lazy graph node reading the filter's CURRENT params, so
  /// a slot may be used at most ONCE per frame graph. Any helper
  /// that can run twice in one graph (both transition sides, both
  /// blur/threshold purposes, plate + foreground crossfade, the
  /// two rgbSplit adds) takes an explicit per-side/per-purpose
  /// slot; the cache key is name|slot. Same discipline
  /// MaskEdgeRefiner documents for its purposes.
  private func filter(_ name: String, slot: String) -> CIFilter? {
    let key = "\(name)|\(slot)"
    if let cached = filters[key] { return cached }
    let created = CIFilter(name: name)
    if let created { filters[key] = created }
    return created
  }

  private func run(
    _ name: String, slot: String, inputs: [String: Any]
  ) -> CIImage? {
    guard let filter = filter(name, slot: slot) else { return nil }
    for (key, value) in inputs {
      filter.setValue(value, forKey: key)
    }
    return filter.outputImage
  }

  /// Premultiplied alpha scale (all four components).
  private func alphaScaled(_ image: CIImage, factor: Double, slot: String) -> CIImage {
    let f = CGFloat(max(0, min(1, factor)))
    if f >= 0.999 { return image }
    return run("CIColorMatrix", slot: "alpha|\(slot)", inputs: [
      kCIInputImageKey: image,
      "inputRVector": CIVector(x: f, y: 0, z: 0, w: 0),
      "inputGVector": CIVector(x: 0, y: f, z: 0, w: 0),
      "inputBVector": CIVector(x: 0, y: 0, z: f, w: 0),
      "inputAVector": CIVector(x: 0, y: 0, z: 0, w: f),
    ]) ?? image
  }

  private func crossfade(
    _ out: CIImage, _ inc: CIImage, progress p: Double, extent: CGRect,
    slot: String = "crossfade"
  ) -> CIImage {
    alphaScaled(inc, factor: p, slot: slot)
      .composited(over: out).cropped(to: extent)
  }

  private func maskedBlend(
    incoming inc: CIImage, outgoing out: CIImage, mask: CIImage, extent: CGRect,
    slot: String = "blend"
  ) -> CIImage {
    run("CIBlendWithMask", slot: slot, inputs: [
      kCIInputImageKey: inc,
      "inputBackgroundImage": out,
      "inputMaskImage": mask,
    ])?.cropped(to: extent) ?? crossfade(out, inc, progress: 0.5, extent: extent)
  }

  private func alphaMasked(
    _ image: CIImage, mask: CIImage, extent: CGRect, slot: String
  ) -> CIImage {
    run("CIBlendWithAlphaMask", slot: slot, inputs: [
      kCIInputImageKey: image,
      "inputBackgroundImage": CIImage(color: .clear).cropped(to: extent),
      "inputMaskImage": mask,
    ])?.cropped(to: extent) ?? image
  }

  private func blurred(
    _ image: CIImage, radius: CGFloat, extent: CGRect, slot: String
  ) -> CIImage {
    run("CIGaussianBlur", slot: slot, inputs: [
      kCIInputImageKey: image.clampedToExtent(),
      "inputRadius": radius,
    ])?.cropped(to: extent) ?? image
  }

  private func motionBlurred(
    _ image: CIImage, radius: Double, angle: Double, slot: String
  ) -> CIImage {
    guard radius > 0.5 else { return image }
    return run("CIMotionBlur", slot: slot, inputs: [
      kCIInputImageKey: image.clampedToExtent(),
      "inputRadius": radius,
      "inputAngle": angle,
    ]) ?? image
  }

  private func twirled(
    _ image: CIImage, angle: Double, radius: Double,
    center: CGPoint? = nil, slot: String, extent: CGRect
  ) -> CIImage {
    run("CITwirlDistortion", slot: slot, inputs: [
      kCIInputImageKey: image.clampedToExtent(),
      "inputCenter": CIVector(
        x: center?.x ?? extent.midX, y: center?.y ?? extent.midY),
      "inputRadius": radius,
      "inputAngle": angle,
    ])?.cropped(to: extent) ?? image
  }

  /// value' = clamp(value * gain + bias) per colour channel.
  private func thresholded(
    _ image: CIImage, gain: Double, bias: Double, extent: CGRect, slot: String
  ) -> CIImage {
    run("CIColorMatrix", slot: slot, inputs: [
      kCIInputImageKey: image,
      "inputRVector": CIVector(x: CGFloat(gain), y: 0, z: 0, w: 0),
      "inputGVector": CIVector(x: 0, y: CGFloat(gain), z: 0, w: 0),
      "inputBVector": CIVector(x: 0, y: 0, z: CGFloat(gain), w: 0),
      "inputAVector": CIVector(x: 0, y: 0, z: 0, w: 1),
      "inputBiasVector": CIVector(
        x: CGFloat(bias), y: CGFloat(bias), z: CGFloat(bias), w: 0),
    ])?.cropped(to: extent) ?? image
  }

  /// Channel split: R shifted one way, B the other, G centred,
  /// summed. Amount 0 returns the image untouched.
  private func rgbSplit(
    _ image: CIImage, amount: Double, angle: Double = 0, extent: CGRect
  ) -> CIImage {
    guard amount > 0.5 else { return image.cropped(to: extent) }
    func channel(_ slot: String, _ r: CGFloat, _ g: CGFloat, _ b: CGFloat) -> CIImage? {
      run("CIColorMatrix", slot: "rgb|\(slot)", inputs: [
        kCIInputImageKey: image,
        "inputRVector": CIVector(x: r, y: 0, z: 0, w: 0),
        "inputGVector": CIVector(x: 0, y: g, z: 0, w: 0),
        "inputBVector": CIVector(x: 0, y: 0, z: b, w: 0),
        "inputAVector": CIVector(x: 0, y: 0, z: 0, w: 1),
      ])
    }
    guard let red = channel("r", 1, 0, 0),
      let green = channel("g", 0, 1, 0),
      let blue = channel("b", 0, 0, 1)
    else { return image.cropped(to: extent) }
    let dx = CGFloat(amount * cos(angle))
    let dy = CGFloat(amount * sin(angle))
    let shiftedRed = red.transformed(
      by: CGAffineTransform(translationX: dx, y: dy))
    let shiftedBlue = blue.transformed(
      by: CGAffineTransform(translationX: -dx, y: -dy))
    var summed = green
    // Per-part slot: both adds live in the same graph.
    for (part, partSlot) in [(shiftedRed, "rgbAdd|r"), (shiftedBlue, "rgbAdd|b")] {
      if let added = run("CIAdditionCompositing", slot: partSlot, inputs: [
        kCIInputImageKey: part.clampedToExtent(),
        "inputBackgroundImage": summed.clampedToExtent(),
      ]) {
        summed = added
      }
    }
    return summed.cropped(to: extent)
  }

  /// Linear-gradient reveal mask for wipe: white (incoming) on
  /// the entered side, black ahead of the edge, soft band.
  private func wipeMask(
    direction: String, progress p: Double, extent: CGRect,
    soft: CGFloat = 64, angleDegrees: Double = 0, slot: String = "wipe"
  ) -> CIImage {
    var point0: CIVector
    var point1: CIVector
    switch direction {
    case "right":  // edge travels right, incoming from the left
      let edge = extent.minX - soft + CGFloat(p) * (extent.width + 2 * soft)
      point0 = CIVector(x: edge - soft, y: extent.midY)
      point1 = CIVector(x: edge + soft, y: extent.midY)
    case "up":  // edge travels up (CI y-up), incoming from below
      let edge = extent.minY - soft + CGFloat(p) * (extent.height + 2 * soft)
      point0 = CIVector(x: extent.midX, y: edge - soft)
      point1 = CIVector(x: extent.midX, y: edge + soft)
    case "down":
      let edge = extent.maxY + soft - CGFloat(p) * (extent.height + 2 * soft)
      point0 = CIVector(x: extent.midX, y: edge + soft)
      point1 = CIVector(x: extent.midX, y: edge - soft)
    default:  // "left": edge travels left, incoming from the right
      let edge = extent.maxX + soft - CGFloat(p) * (extent.width + 2 * soft)
      point0 = CIVector(x: edge + soft, y: extent.midY)
      point1 = CIVector(x: edge - soft, y: extent.midY)
    }
    if angleDegrees != 0 {
      // Catalog angle tilts the edge about the frame centre.
      let radians = CGFloat(angleDegrees * Double.pi / 180)
      let rotate = CGAffineTransform(translationX: -extent.midX, y: -extent.midY)
        .concatenating(CGAffineTransform(rotationAngle: radians))
        .concatenating(CGAffineTransform(translationX: extent.midX, y: extent.midY))
      let p0 = CGPoint(x: point0.x, y: point0.y).applying(rotate)
      let p1 = CGPoint(x: point1.x, y: point1.y).applying(rotate)
      point0 = CIVector(x: p0.x, y: p0.y)
      point1 = CIVector(x: p1.x, y: p1.y)
    }
    return run("CILinearGradient", slot: slot, inputs: [
      "inputPoint0": point0,
      "inputPoint1": point1,
      "inputColor0": CIColor.white,
      "inputColor1": CIColor.black,
    ])?.cropped(to: extent)
      ?? CIImage(color: .white).cropped(to: extent)
  }

  /// Static noise field offset deterministically by seed + step.
  private func noiseImage(seed: Int, step: Int, extent: CGRect) -> CIImage? {
    guard let noise = filter("CIRandomGenerator", slot: "noise")?.outputImage
    else { return nil }
    let dx = CGFloat(Self.hash01(seed: seed, step: step, salt: 1)) * 1024
    let dy = CGFloat(Self.hash01(seed: seed, step: step, salt: 2)) * 1024
    return noise
      .transformed(by: CGAffineTransform(translationX: -dx, y: -dy))
      .cropped(to: extent)
  }

  // MARK: Pure helpers

  static func eased(_ raw: Double, easing: String) -> Double {
    let t = max(0, min(1, raw))
    switch easing {
    case "easeIn", "ease-in": return t * t * t
    case "easeOut", "ease-out": return 1 - pow(1 - t, 3)
    case "easeInOut", "ease-in-out":
      return t < 0.5 ? 4 * t * t * t : 1 - pow(-2 * t + 2, 3) / 2
    case "snap":
      return t < 0.5 ? 16 * pow(t, 5) : 1 - pow(-2 * t + 2, 5) / 2
    case "bounce-soft":
      // Gentle overshoot past 1, settling exactly at the endpoint.
      return max(0, min(1.04, 1 - pow(1 - t, 3) + 0.06 * sin(t * Double.pi) * t))
    default: return t  // linear + unknown
    }
  }

  static func smoothstep(_ edge0: Double, _ edge1: Double, _ x: Double) -> Double {
    let t = max(0, min(1, (x - edge0) / (edge1 - edge0)))
    return t * t * (3 - 2 * t)
  }

  /// Deterministic 0..1 hash of (seed, step, salt) — xorshift64.
  static func hash01(seed: Int, step: Int, salt: Int) -> Double {
    var x = UInt64(bitPattern: Int64(seed &* 2_654_435_761))
    x ^= UInt64(bitPattern: Int64(step &* 40_503 &+ salt &* 97)) &+ 0x9E37_79B9_7F4A_7C15
    x ^= x >> 12
    x ^= x << 25
    x ^= x >> 27
    let mixed = x &* 0x2545_F491_4F6C_DD1D
    return Double(mixed >> 11) / Double(1 << 53)
  }

  /// Where the incoming clip starts, relative to its rest
  /// position, for slide/push/whip. Direction is the travel
  /// direction; CI space is y-up.
  static func entryOffset(direction: String, extent: CGRect) -> CGPoint {
    switch direction {
    case "right": return CGPoint(x: -extent.width, y: 0)
    case "up": return CGPoint(x: 0, y: -extent.height)
    case "down": return CGPoint(x: 0, y: extent.height)
    default: return CGPoint(x: extent.width, y: 0)  // left
    }
  }

  static func aboutCenter(
    extent: CGRect, scale: CGFloat,
    rotation: CGFloat = 0, translation: CGPoint = .zero
  ) -> CGAffineTransform {
    aboutCenter(
      extent: extent, scaleX: scale, scaleY: scale,
      rotation: rotation, translation: translation)
  }

  static func aboutCenter(
    extent: CGRect, scaleX: CGFloat, scaleY: CGFloat,
    rotation: CGFloat = 0, translation: CGPoint = .zero
  ) -> CGAffineTransform {
    var transform = CGAffineTransform(
      translationX: -extent.midX, y: -extent.midY)
    transform = transform.concatenating(
      CGAffineTransform(scaleX: scaleX, y: scaleY))
    if rotation != 0 {
      transform = transform.concatenating(
        CGAffineTransform(rotationAngle: rotation))
    }
    transform = transform.concatenating(CGAffineTransform(
      translationX: extent.midX + translation.x,
      y: extent.midY + translation.y))
    return transform
  }

  /// Scale/rotate about an arbitrary pivot (focal point).
  static func aboutPoint(
    _ point: CGPoint, extent: CGRect,
    scale: CGFloat = 1, scaleX: CGFloat? = nil, scaleY: CGFloat? = nil,
    rotation: CGFloat = 0
  ) -> CGAffineTransform {
    var transform = CGAffineTransform(translationX: -point.x, y: -point.y)
    transform = transform.concatenating(CGAffineTransform(
      scaleX: scaleX ?? scale, y: scaleY ?? scale))
    if rotation != 0 {
      transform = transform.concatenating(
        CGAffineTransform(rotationAngle: rotation))
    }
    transform = transform.concatenating(
      CGAffineTransform(translationX: point.x, y: point.y))
    return transform
  }

  static func aspectFill(_ image: CIImage, extent: CGRect) -> CIImage {
    let source = image.extent
    guard source.width > 0, source.height > 0 else {
      return image.cropped(to: extent)
    }
    let scale = max(extent.width / source.width, extent.height / source.height)
    let scaledWidth = source.width * scale
    let scaledHeight = source.height * scale
    let transform = CGAffineTransform(
      a: scale, b: 0, c: 0, d: scale,
      tx: extent.midX - scaledWidth / 2 - source.minX * scale,
      ty: extent.midY - scaledHeight / 2 - source.minY * scale)
    return image.transformed(by: transform).cropped(to: extent)
  }

  /// Letterbox: whole plate visible, black bars (backgroundFit).
  static func aspectFit(_ image: CIImage, extent: CGRect) -> CIImage {
    let source = image.extent
    guard source.width > 0, source.height > 0 else {
      return image.cropped(to: extent)
    }
    let scale = min(extent.width / source.width, extent.height / source.height)
    let transform = CGAffineTransform(
      a: scale, b: 0, c: 0, d: scale,
      tx: extent.midX - source.width * scale / 2 - source.minX * scale,
      ty: extent.midY - source.height * scale / 2 - source.minY * scale)
    return image.transformed(by: transform)
      .composited(over: CIImage(color: .black).cropped(to: extent))
      .cropped(to: extent)
  }

  static func color(hex: String?) -> CIColor? {
    guard var text = hex, !text.isEmpty else { return nil }
    if text.hasPrefix("#") { text.removeFirst() }
    guard text.count == 6, let value = UInt32(text, radix: 16) else {
      return nil
    }
    return CIColor(
      red: CGFloat((value >> 16) & 0xFF) / 255,
      green: CGFloat((value >> 8) & 0xFF) / 255,
      blue: CGFloat(value & 0xFF) / 255)
  }

  static func resolveURL(_ raw: String) -> URL {
    if raw.hasPrefix("/") { return URL(fileURLWithPath: raw) }
    return URL(string: raw) ?? URL(fileURLWithPath: raw)
  }
}
