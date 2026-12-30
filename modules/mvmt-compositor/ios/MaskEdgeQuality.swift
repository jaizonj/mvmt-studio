import CoreImage
import Foundation

// MARK: - Mask edge quality (docs/audits/mask-edge-quality.md)
//
// The refinement pipeline that turns a raw Vision person mask into a
// clean cutout over a new background. It exists because "background
// fading through" is three defects, not one:
//
//   1. Semi-transparent core (alpha < 1 inside the body) → alpha
//      levels + a solid CORE matte maxed with the soft matte.
//   2. Fringe/halo (old-room colour clinging outside the edge) →
//      choke + colour decontamination (despill/unmix), then light
//      wrap from the NEW background so the edge looks lit by it.
//   3. Edge crawl → temporal EMA at mask precompute
//      (PersonMaskEngine.swift); this file is per-frame and stateless
//      across frames, so it cannot add crawl of its own.
//
// Order is load-bearing: levels before choke (choking a soft mask
// just moves the fringe), decontamination before light wrap (wrap
// adds new-bg colour, despill removes old-bg colour), feather last
// among alpha ops, blend premultiplied at the very end.
//
// PARITY / DETERMINISM: preview and export call this same code with
// params resolved only from the request's Edge value and the canvas
// width. No time, no randomness, no global mutable state, no
// per-frame adaptation — same foreground/mask/background/params in,
// same pixels out, in both homes. Radii are authored at a 1080-wide
// canvas and scale by canvasWidth/1080, so a 4K export gets the same
// edge position (fractionally) as the 1080 preview, just sharper.
//
// FAILURE DISCIPLINE (same as LookVideoCompositor): every stage is
// optional. A stage that fails keeps the previous alpha/foreground;
// total refinement failure returns the PLAIN alpha-masked subject
// over the plate (raw matte, no refinement) — never the raw
// unmasked foreground, which would silently drop the background
// replacement the user asked for. Only a matte/extent so broken
// that even the plain cut cannot be built returns the foreground.
// Never black, never a crash, never a throw across the queue.
//
// ALPHA REPRESENTATION: inside the pipeline alpha is a grayscale
// image (rgb = alpha, a = 1), cropped to the canvas extent. Keeping
// a = 1 means morphology/blur filters erode and soften the rgb
// matte itself instead of premultiplying it away, and the final
// blend kernel is the one place alpha is applied to colour — no
// double-premultiply dark fringe, no un-premultiply bright fringe.

/// User-facing + internal parameters. `edge` is the primary user
/// control (the one Edge slider, −2 tight … +2 soft); the pro
/// "Edge detail" disclosure overrides contractPx / softenScale /
/// despillStrength / snapStrength / wrapStrength sparsely
/// (src/lib/maskEdge.ts EdgeDetail) — every default below is the
/// spec value, so an absent override renders exactly as before.
struct MaskEdgeParams {
  /// Edge slider, −2 (tight: more choke, less feather) … +2 (soft:
  /// slight spread, more feather). 0 = spec defaults.
  var edge: Double = 0
  /// Contract (+) / expand (−): extra choke px at a 1080-wide
  /// canvas on top of the Edge slider's choke. −2…+2, default 0.
  var contractPx: Double = 0
  /// Feather multiplier on the Edge slider's sigma. 0…2
  /// (0 = hard edge), default 1.
  var softenScale: Double = 1
  /// Light-wrap strength 0…1 (spec default 0.25 = Light match
  /// 0.5 × 0.5). Edge detail `wrap` sets it absolutely, separate
  /// from Light match; absent keeps the Light-match derivation
  /// (Transitions.swift).
  var wrapStrength: Double = 0.25
  /// Decontamination strength 0…1 (spec default 0.8; Edge detail
  /// `decontaminate`).
  var despillStrength: Double = 0.8
  /// Guided-snap strength 0…1 (Edge detail `snap`): scales the
  /// edge-band blend of the guided matte. Default 1 = full snap
  /// (historical); 0 skips the guided pass entirely.
  var snapStrength: Double = 1
  /// Guided-filter edge snap (quality tier). Band-only, so turning
  /// it off for preview thermals must not move the edge — it only
  /// sharpens alpha transitions inside the existing edge band.
  var guidedRefinement: Bool = true
  /// CIEdgePreserveUpsampleFilter mask upscale guided by the
  /// foreground. Validate on device footage; if it halos, set false
  /// and the Lanczos upscale + guided refinement carries the edge.
  var edgePreserveUpsample: Bool = true
  /// True when the mask already went through the soft levels curve
  /// before temporal blending (spec §7). Prevents
  /// double-crunching the matte.
  var inputAlreadyLeveled: Bool = false
  /// Hair / fine-detail matte (person isolation, docs/audits/
  /// ai-isolation-segmentation.md): true only when the matte came
  /// from the HQ precompute ladder (instance-union / accurate),
  /// never for the fast live interim matte (different fringe
  /// physics). Gentler levels, less choke
  /// and feather, tighter guided snap — strands the HQ engine
  /// resolved must not be eaten by radii tuned for a soft matte.
  /// Resolved by the caller from the clip recipe + cache hit, so
  /// preview (once ready) and export agree exactly.
  var fineDetail: Bool = false
}

/// Edge slider → concrete radii, resolved once per frame from the
/// slider value and canvas width only. Mirrored in
/// src/lib/maskEdge.ts (edgeMapping) — keep the two in sync; the TS
/// side is unit-tested, this side is the one that renders.
struct MaskEdgeResolved {
  /// canvasWidth / 1080.
  let scale: Double
  /// Erode radius in px (negative = spread/dilate).
  let chokePx: Double
  /// Feather gaussian sigma in px.
  let featherSigma: Double

  static func resolve(
    edge: Double, contractPx: Double = 0, softenScale: Double = 1,
    fineDetail: Bool = false, canvasWidth: Double
  ) -> MaskEdgeResolved {
    let e = max(-2, min(2, edge.isFinite ? edge : 0))
    let contract = max(-2, min(2, contractPx.isFinite ? contractPx : 0))
    let soften = max(0, min(2, softenScale.isFinite ? softenScale : 1))
    // Scale capped at 4 (3840-wide canvas): radii derived from
    // it size morphology/blur kernels, so an unbounded scale is
    // an unbounded GPU allocation (jetsam hardening).
    let scale = canvasWidth.isFinite && canvasWidth > 0
      ? max(0.25, min(4, canvasWidth / 1080)) : 1
    // −2 → choke 3.5px, 0 → 1.5px, +2 → −0.5px (spec table);
    // Edge detail contract shifts it ±2px (expand … contract).
    // Fine detail scales only the slider's choke (×0.55: hair
    // strands sit inside the 1.5px a soft matte needs choked);
    // an explicit user contract is honoured unscaled.
    let choke = ((1.5 - e) * (fineDetail ? 0.55 : 1) + contract) * scale
    // −2 → σ0.4, 0 → σ0.8, +2 → σ1.6: tighter edge, less feather;
    // Edge detail soften scales the sigma (0 = hard, 2 = double);
    // fine detail feathers ×0.8 so strand separation survives.
    let feather = (e < 0 ? 0.8 + 0.2 * e : 0.8 + 0.4 * e)
      * soften * (fineDetail ? 0.8 : 1) * scale
    return MaskEdgeResolved(scale: scale, chokePx: choke, featherSigma: feather)
  }
}

/// Owns the cached CIFilter instances for one compositor. CIFilter
/// is not thread-safe and a filter's outputImage is a lazy graph
/// node that reads the filter's CURRENT parameters — so each
/// pipeline purpose gets its own cached instance, used exactly once
/// per frame graph (the same discipline as LookGradeFilterCache,
/// extended: reusing one blur instance for core-blur AND feather in
/// the same graph would retroactively change the core). One refiner
/// per compositor instance; requests arrive serially per instance.
final class MaskEdgeRefiner {
  /// Hard canvas bounds (jetsam hardening): 2160×3840 / 3840×2160
  /// exports pass; anything larger is a corrupt extent and the
  /// composite degrades to the plain alpha-masked subject.
  static let maxCanvasEdge: CGFloat = 4096
  static let maxCanvasPixels: CGFloat = 16_777_216
  /// Alpha-pipeline working-resolution cap (~1080×1920 + slack).
  /// The ~25-pass refinement runs at or below this many pixels
  /// even on a 4K canvas; only despill/wrap/blend stay full-res.
  static let maxAlphaPixels: CGFloat = 2_600_000

  private var filters: [String: CIFilter] = [:]

  private func filter(purpose: String, name: String) -> CIFilter? {
    if let cached = filters[purpose] { return cached }
    let created = CIFilter(name: name)
    // Bounded cache: purpose strings are fixed call-site literals
    // today, but a future dynamic purpose must not grow this
    // dictionary (and its retained input graphs) without limit.
    // Past the cap the fresh filter is used uncached — still
    // correct, and never shared across graph nodes.
    if let created, filters.count < 64 { filters[purpose] = created }
    return created
  }

  /// Run one cached filter and crop its output to the canvas.
  /// Blurs/morphology expand the extent and read transparent black
  /// outside it, so callers pass `clampedToExtent()` inputs where
  /// the subject may touch the frame edge. CIFilter setValue /
  /// outputImage validate-and-RAISE on bad state, so the whole
  /// configure runs under the exception guard: a raise reads as
  /// a failed stage (nil), never a process abort.
  private func apply(
    purpose: String,
    name: String,
    extent: CGRect,
    configure: @escaping (CIFilter) -> Void
  ) -> CIImage? {
    guard let filter = filter(purpose: purpose, name: name) else { return nil }
    var output: CIImage?
    let exception = MvmtExceptionGuard.catching {
      configure(filter)
      output = filter.outputImage?.cropped(to: extent)
    }
    return exception == nil ? output : nil
  }

  private func blur(purpose: String, _ image: CIImage, sigma: Double, extent: CGRect) -> CIImage? {
    guard sigma.isFinite, sigma > 0.05 else { return image }
    // Sigma sizes the blur kernel's intermediate allocation;
    // authored radii stay under ~24px at scale 4, so 64 is slack.
    let clamped = min(sigma, 64)
    return apply(purpose: purpose, name: "CIGaussianBlur", extent: extent) { filter in
      filter.setValue(image.clampedToExtent(), forKey: kCIInputImageKey)
      filter.setValue(NSNumber(value: clamped), forKey: kCIInputRadiusKey)
    }
  }

  private func boxBlur(purpose: String, _ image: CIImage, radius: Double, extent: CGRect) -> CIImage? {
    guard radius.isFinite, radius > 0 else { return nil }
    let clamped = min(radius, 64)
    return apply(purpose: purpose, name: "CIBoxBlur", extent: extent) { filter in
      filter.setValue(image.clampedToExtent(), forKey: kCIInputImageKey)
      filter.setValue(NSNumber(value: clamped), forKey: kCIInputRadiusKey)
    }
  }

  /// Erode (minimum) or dilate (maximum) the grayscale matte.
  private func morphology(
    purpose: String, _ image: CIImage, radius: Double, dilate: Bool, extent: CGRect
  ) -> CIImage? {
    guard radius.isFinite, radius > 0.05 else { return image }
    let clamped = min(radius, 64)
    return apply(
      purpose: purpose,
      name: dilate ? "CIMorphologyMaximum" : "CIMorphologyMinimum",
      extent: extent
    ) { filter in
      filter.setValue(image.clampedToExtent(), forKey: kCIInputImageKey)
      filter.setValue(NSNumber(value: clamped), forKey: kCIInputRadiusKey)
    }
  }

  private func composite(
    purpose: String, _ image: CIImage, over background: CIImage,
    maximum: Bool, extent: CGRect
  ) -> CIImage? {
    apply(
      purpose: purpose,
      name: maximum ? "CIMaximumCompositing" : "CIMinimumCompositing",
      extent: extent
    ) { filter in
      filter.setValue(image, forKey: kCIInputImageKey)
      filter.setValue(background, forKey: kCIInputBackgroundImageKey)
    }
  }

  private func lanczos(
    purpose: String, _ image: CIImage, scaleX: Double, scaleY: Double, extent: CGRect
  ) -> CIImage? {
    // A non-finite / extreme scale asks the GPU for an unbounded
    // intermediate; authored scales stay within 0.25…4.
    guard scaleX.isFinite, scaleY.isFinite,
      scaleX >= 0.05, scaleX <= 8, scaleY >= 0.05, scaleY <= 8
    else { return nil }
    return apply(purpose: purpose, name: "CILanczosScaleTransform", extent: extent) { filter in
      filter.setValue(image, forKey: kCIInputImageKey)
      filter.setValue(NSNumber(value: scaleX), forKey: kCIInputScaleKey)
      filter.setValue(NSNumber(value: scaleY / scaleX), forKey: kCIInputAspectRatioKey)
    }
  }

  // MARK: Public entry

  /// Composite `foreground` over `background` through the refined
  /// person `mask`. All three images are cropped to `extent`
  /// (the render canvas); the mask may be smaller (it is upscaled
  /// guided by the foreground) but must share the canvas aspect and
  /// origin. Returns an opaque image at `extent`; refinement
  /// failure degrades to the plain alpha-masked subject over
  /// the background, not the raw foreground.
  func composite(
    foreground: CIImage,
    mask: CIImage,
    background: CIImage,
    params: MaskEdgeParams,
    extent: CGRect
  ) -> CIImage {
    compositeWithAlpha(
      foreground: foreground, mask: mask, background: background,
      params: params, extent: extent).composited
  }

  /// `composite` plus the refined alpha it cut with, so a caller
  /// that also needs the split foreground (continuity) reuses
  /// THIS alpha instead of running the ~25-pass refinedAlpha
  /// pipeline a second time on identical inputs (masking critic
  /// P1-7). On refinement failure alpha is the raw matte the
  /// plain fallback cut with; nil only when even that cut
  /// could not be built (foreground returned untouched).
  func compositeWithAlpha(
    foreground: CIImage,
    mask: CIImage,
    background: CIImage,
    params: MaskEdgeParams,
    extent: CGRect
  ) -> (composited: CIImage, alpha: CIImage?) {
    // Per-frame autoreleasepool + exception guard: graph-build
    // temporaries drain every frame instead of accumulating in
    // the compositor queue's pool, and any validate-and-raise
    // from a filter/kernel apply degrades to the plain
    // alpha-masked subject over the plate — never the raw
    // unmasked foreground, never black, never an abort.
    var result: (composited: CIImage, alpha: CIImage?)?
    let exception = MvmtExceptionGuard.catching {
      result = autoreleasepool {
        self.compositeWithAlphaImpl(
          foreground: foreground, mask: mask, background: background,
          params: params, extent: extent)
      }
    }
    if exception == nil, let result { return result }
    // The impl raised: retry only the plain cut, under its
    // own guard (the raise may have come from a stage the
    // plain path never touches).
    var plain: (composited: CIImage, alpha: CIImage?)?
    let plainException = MvmtExceptionGuard.catching {
      plain = autoreleasepool {
        self.plainAlphaMasked(
          foreground: foreground, mask: mask,
          background: background, extent: extent)
      }
    }
    if plainException == nil, let plain { return plain }
    return (foreground.cropped(to: extent), nil)
  }

  /// Plain alpha-masked subject over the plate: the raw matte
  /// normalised + scaled to the canvas, one blend pass, no
  /// refinement. The failure floor for every refiner stage —
  /// a rougher edge over the chosen background beats silently
  /// showing the original room. Nil only when the matte or
  /// extent is too broken to cut with at all.
  private func plainAlphaMasked(
    foreground: CIImage,
    mask: CIImage,
    background: CIImage,
    extent: CGRect
  ) -> (composited: CIImage, alpha: CIImage?)? {
    guard extent.origin.x.isFinite, extent.origin.y.isFinite,
      extent.width.isFinite, extent.height.isFinite,
      extent.width > 0, extent.height > 0,
      extent.width <= Self.maxCanvasEdge,
      extent.height <= Self.maxCanvasEdge,
      extent.width * extent.height <= Self.maxCanvasPixels,
      mask.extent.origin.x.isFinite, mask.extent.origin.y.isFinite,
      mask.extent.width.isFinite, mask.extent.height.isFinite,
      mask.extent.width > 0, mask.extent.height > 0,
      mask.extent.width <= Self.maxCanvasEdge,
      mask.extent.height <= Self.maxCanvasEdge
    else { return nil }
    let fg = foreground.cropped(to: extent)
    let bg = background.cropped(to: extent)
    // Any matte convention -> grayscale rgb = alpha, a = 1,
    // then a lazy affine scale onto the canvas (the placed
    // matte is normally canvas-sized already; a smaller one
    // scales exactly as the refined path's upscale would
    // place it, minus the guided snap).
    let normalized = MaskEdgeKernels.normalizeMask?.apply(
      extent: mask.extent, roiCallback: { _, rect in rect },
      arguments: [mask]
    )?.cropped(to: mask.extent) ?? mask
    let scaleX = extent.width / mask.extent.width
    let scaleY = extent.height / mask.extent.height
    let alpha = normalized.transformed(
      by: CGAffineTransform(scaleX: scaleX, y: scaleY)
        .concatenating(CGAffineTransform(
          translationX: extent.origin.x - mask.extent.origin.x * scaleX,
          y: extent.origin.y - mask.extent.origin.y * scaleY))
    ).cropped(to: extent)
    if let blended = MaskEdgeKernels.blend?.apply(
      extent: extent, roiCallback: { _, rect in rect },
      arguments: [fg, alpha, bg])
    {
      return (blended.cropped(to: extent), alpha)
    }
    // Blend kernel unavailable: CIBlendWithAlphaMask reads
    // the mask's ALPHA channel, so move the grayscale matte
    // value (red) into alpha first.
    guard
      let alphaMatte = apply(
        purpose: "plainAlphaMatte", name: "CIColorMatrix",
        extent: extent,
        configure: { filter in
          filter.setValue(alpha, forKey: kCIInputImageKey)
          filter.setValue(
            CIVector(x: 0, y: 0, z: 0, w: 0), forKey: "inputRVector")
          filter.setValue(
            CIVector(x: 0, y: 0, z: 0, w: 0), forKey: "inputGVector")
          filter.setValue(
            CIVector(x: 0, y: 0, z: 0, w: 0), forKey: "inputBVector")
          filter.setValue(
            CIVector(x: 1, y: 0, z: 0, w: 0), forKey: "inputAVector")
        }),
      let cut = apply(
        purpose: "plainAlphaMask", name: "CIBlendWithAlphaMask",
        extent: extent,
        configure: { filter in
          filter.setValue(fg, forKey: kCIInputImageKey)
          filter.setValue(bg, forKey: kCIInputBackgroundImageKey)
          filter.setValue(alphaMatte, forKey: "inputMaskImage")
        })
    else { return nil }
    return (cut, alpha)
  }

  private func compositeWithAlphaImpl(
    foreground: CIImage,
    mask: CIImage,
    background: CIImage,
    params: MaskEdgeParams,
    extent: CGRect
  ) -> (composited: CIImage, alpha: CIImage?) {
    let fg = foreground.cropped(to: extent)
    let bg = background.cropped(to: extent)
    // Finite + bounded extent: an infinite/huge canvas extent
    // passes a plain > 0 check and then asks the GPU for an
    // unbounded allocation. Failure degrades to the plain
    // alpha-masked subject (which re-checks the same bounds
    // and only then gives up to the foreground).
    guard extent.origin.x.isFinite, extent.origin.y.isFinite,
      extent.width.isFinite, extent.height.isFinite,
      extent.width > 0, extent.height > 0,
      extent.width <= Self.maxCanvasEdge,
      extent.height <= Self.maxCanvasEdge,
      extent.width * extent.height <= Self.maxCanvasPixels
    else {
      return plainAlphaMasked(
        foreground: fg, mask: mask, background: bg, extent: extent)
        ?? (fg, nil)
    }

    let resolved = MaskEdgeResolved.resolve(
      edge: params.edge, contractPx: params.contractPx,
      softenScale: params.softenScale, fineDetail: params.fineDetail,
      canvasWidth: Double(extent.width))

    guard let alpha = refinedAlpha(
      mask: mask, guide: fg, params: params, resolved: resolved, extent: extent)
    else {
      return plainAlphaMasked(
        foreground: fg, mask: mask, background: bg, extent: extent)
        ?? (fg, nil)
    }

    // Colour work on the foreground edge band, in spec order:
    // decontaminate (remove old room) BEFORE light wrap (add new
    // background light). Reversing them reintroduces the old colour.
    var subject = fg
    // Non-finite strengths read as 0 (stage skipped), never as a
    // NaN kernel argument.
    let despill = params.despillStrength.isFinite
      ? max(0, min(1, params.despillStrength)) : 0
    let wrap = params.wrapStrength.isFinite
      ? max(0, min(1, params.wrapStrength)) : 0
    if despill > 0.01 {
      subject = decontaminated(
        foreground: subject, alpha: alpha, resolved: resolved,
        strength: despill, extent: extent) ?? subject
    }
    if wrap > 0.01 {
      subject = lightWrapped(
        foreground: subject, alpha: alpha, background: bg, resolved: resolved,
        strength: wrap, extent: extent) ?? subject
    }

    // Final premultiplied blend, one GPU pass:
    // out = fg·alpha + bg·(1−alpha), alpha forced opaque.
    if let blended = MaskEdgeKernels.blend?.apply(
      extent: extent,
      roiCallback: { _, rect in rect },
      arguments: [subject, alpha, bg])
    {
      return (blended.cropped(to: extent), alpha)
    }
    // Blend kernel unavailable/failed: plain cut with the
    // REFINED alpha (normalising it is the identity) over the
    // plate — still the masked subject, never raw foreground.
    return plainAlphaMasked(
      foreground: subject, mask: alpha, background: bg, extent: extent)
      ?? (fg, nil)
  }

  // MARK: Alpha pipeline (spec steps 1–6)

  /// Raw mask → refined grayscale alpha (rgb = alpha, a = 1).
  /// Exposed for the integrator's alpha-only debug view and for
  /// tests; `composite` is the normal entry.
  func refinedAlpha(
    mask: CIImage,
    guide: CIImage,
    params: MaskEdgeParams,
    resolved: MaskEdgeResolved,
    extent: CGRect
  ) -> CIImage? {
    // Same per-frame discipline as compositeWithAlpha: drain
    // temporaries, and any raise reads as "no matte" so the
    // caller renders the original/normal composite.
    var result: CIImage?
    let exception = MvmtExceptionGuard.catching {
      result = autoreleasepool {
        self.refinedAlphaImpl(
          mask: mask, guide: guide, params: params,
          resolved: resolved, extent: extent)
      }
    }
    return exception == nil ? result : nil
  }

  private func refinedAlphaImpl(
    mask: CIImage,
    guide: CIImage,
    params: MaskEdgeParams,
    resolved: MaskEdgeResolved,
    extent: CGRect
  ) -> CIImage? {
    guard extent.origin.x.isFinite, extent.origin.y.isFinite,
      extent.width.isFinite, extent.height.isFinite,
      extent.width > 0, extent.height > 0,
      extent.width <= Self.maxCanvasEdge,
      extent.height <= Self.maxCanvasEdge,
      extent.width * extent.height <= Self.maxCanvasPixels
    else { return nil }
    // Working-resolution cap (jetsam): on a canvas above
    // ~2.6 MP (4K export) the ~25-pass alpha pipeline runs on a
    // downscaled guide at the cap and the finished alpha is
    // Lanczos-upscaled back to the canvas — edge position is
    // fractional-identical, only the matte's own resolution is
    // capped (the stored matte is 540–1080 short-edge anyway).
    // Preview (≤1080×1920) is untouched. Origin must be zero for
    // the scale-about-origin math; a huge offset canvas fails
    // safe to no-matte instead of allocating unbounded.
    let pixels = extent.width * extent.height
    if pixels > Self.maxAlphaPixels {
      guard extent.origin == .zero else { return nil }
      let factor = (Self.maxAlphaPixels / pixels).squareRoot()
      let workingExtent = CGRect(
        x: 0, y: 0,
        width: max(2, (extent.width * factor).rounded(.down)),
        height: max(2, (extent.height * factor).rounded(.down)))
      let workingResolved = MaskEdgeResolved.resolve(
        edge: params.edge, contractPx: params.contractPx,
        softenScale: params.softenScale, fineDetail: params.fineDetail,
        canvasWidth: Double(workingExtent.width))
      guard
        let guideDown = lanczos(
          purpose: "alphaGuideDown", guide.cropped(to: extent),
          scaleX: Double(factor), scaleY: Double(factor),
          extent: workingExtent),
        let alphaDown = refinedAlphaImpl(
          mask: mask, guide: guideDown, params: params,
          resolved: workingResolved, extent: workingExtent),
        let alphaUp = lanczos(
          purpose: "alphaUp", alphaDown,
          scaleX: Double(extent.width / workingExtent.width),
          scaleY: Double(extent.height / workingExtent.height),
          extent: extent)
      else { return nil }
      return alphaUp
    }
    let s = resolved.scale

    // 1. Upscale to canvas, snapping to foreground edges.
    guard var alpha = upscaledMask(
      mask, guide: guide, params: params, extent: extent)
    else { return nil }

    // 2. Alpha levels — solidify the core, kill background haze.
    //    ≥0.82 → fully opaque (no fade-through the body),
    //    ≤0.08 → fully transparent (no ghost around the subject).
    //    Fine detail: black 0.05 / white 0.88 — faint strands
    //    (alpha 0.1–0.4) survive and the ramp stays gradual; the
    //    core split below still solidifies the interior.
    let levelsBlack = params.fineDetail ? 0.05 : 0.08
    let levelsWhite = params.fineDetail ? 0.88 : 0.82
    let soft: CIImage
    if params.inputAlreadyLeveled {
      soft = alpha
    } else if let leveled = MaskEdgeKernels.levels?.apply(
      extent: extent, roiCallback: { _, rect in rect },
      arguments: [alpha, NSNumber(value: levelsBlack), NSNumber(value: levelsWhite)])
    {
      soft = leveled.cropped(to: extent)
    } else {
      soft = alpha
    }

    // 3. Core/soft split. Core = harder levels (white 0.55),
    //    eroded 3px, blurred σ2 but min-composited against the
    //    unblurred core so the blur only ever ramps INWARD — it can
    //    never expand alpha into the background. alpha = max(core,
    //    soft): solid interior, original soft gradient (hair, locs,
    //    motion-blurred hands) preserved in the edge band. Thin
    //    blurred fingers erode out of the core and stay soft, which
    //    is exactly what motion blur wants.
    let coreBlack = params.inputAlreadyLeveled ? 0.0 : levelsBlack
    let coreWhite = params.inputAlreadyLeveled
      ? (0.55 - levelsBlack) / (levelsWhite - levelsBlack) : 0.55
    if let coreRaw = MaskEdgeKernels.levels?.apply(
      extent: extent, roiCallback: { _, rect in rect },
      arguments: [alpha, NSNumber(value: coreBlack), NSNumber(value: coreWhite)])
      .map({ $0.cropped(to: extent) }),
      let coreEroded = morphology(
        purpose: "coreErode", coreRaw,
        radius: (params.fineDetail ? 2.2 : 3) * s, dilate: false, extent: extent),
      let coreBlurred = blur(purpose: "coreBlur", coreEroded, sigma: 2 * s, extent: extent),
      let core = composite(
        purpose: "coreInward", coreBlurred, over: coreEroded,
        maximum: false, extent: extent),
      let merged = composite(
        purpose: "coreSoftMax", core, over: soft, maximum: true, extent: extent)
    {
      alpha = merged
    } else {
      alpha = soft
    }

    // 4. Guided refinement: snap alpha transitions to real colour
    //    edges (locs, shoulders, hands), edge band only.
    if params.guidedRefinement, params.snapStrength > 0.01,
      let snapped = guidedSnap(
        alpha: alpha, guide: guide, resolved: resolved,
        fineDetail: params.fineDetail,
        strength: max(0, min(1, params.snapStrength.isFinite ? params.snapStrength : 1)),
        extent: extent)
    {
      alpha = snapped
    }

    // 5. Choke: erode the matte inside the fringe (negative choke
    //    spreads). After levels, so it cuts colour-contaminated
    //    edge pixels instead of just moving a soft ramp.
    if resolved.chokePx >= 0 {
      alpha = morphology(
        purpose: "choke", alpha, radius: resolved.chokePx,
        dilate: false, extent: extent) ?? alpha
    } else {
      alpha = morphology(
        purpose: "spread", alpha, radius: -resolved.chokePx,
        dilate: true, extent: extent) ?? alpha
    }

    // 6. Feather last among alpha ops, capped so the blur ramp can
    //    soften inward but never bleed outward past ~σ: the result
    //    is min(blurred, dilated-by-σ). Then a gentle levels pass
    //    zeroes the faint haze a gaussian tail leaves behind.
    if let feathered = blur(
      purpose: "feather", alpha, sigma: resolved.featherSigma, extent: extent),
      let cap = morphology(
        purpose: "featherCap", alpha,
        radius: max(resolved.featherSigma, 0.5 * s), dilate: true, extent: extent),
      let capped = composite(
        purpose: "featherMin", feathered, over: cap, maximum: false, extent: extent)
    {
      alpha = capped
    }
    if let cleaned = MaskEdgeKernels.levels?.apply(
      extent: extent, roiCallback: { _, rect in rect },
      arguments: [alpha, NSNumber(value: 0.02), NSNumber(value: 0.98)])
    {
      alpha = cleaned.cropped(to: extent)
    }
    return alpha
  }

  /// Mask at canvas size, normalised to grayscale rgb = alpha.
  private func upscaledMask(
    _ mask: CIImage, guide: CIImage, params: MaskEdgeParams, extent: CGRect
  ) -> CIImage? {
    guard mask.extent.origin.x.isFinite, mask.extent.origin.y.isFinite,
      mask.extent.width.isFinite, mask.extent.height.isFinite,
      mask.extent.width > 0, mask.extent.height > 0,
      mask.extent.width <= Self.maxCanvasEdge,
      mask.extent.height <= Self.maxCanvasEdge,
      // The placed matte's extent is canvas-sized (its decode is
      // small, the graph scales it), so the bound is the canvas
      // pixel cap; intermediates are bounded by the working-
      // resolution cap in refinedAlphaImpl.
      mask.extent.width * mask.extent.height <= Self.maxCanvasPixels,
      extent.width / mask.extent.width <= 8,
      extent.height / mask.extent.height <= 8
    else { return nil }
    let normalized = MaskEdgeKernels.normalizeMask?.apply(
      extent: mask.extent, roiCallback: { _, rect in rect }, arguments: [mask]
    )?.cropped(to: mask.extent) ?? mask

    if abs(mask.extent.width - extent.width) < 1,
      abs(mask.extent.height - extent.height) < 1
    {
      return normalized.cropped(to: extent)
    }

    // Guided upscale: the foreground is the full-res guide, the
    // mask is the small image — alpha transitions land on real
    // image edges instead of bilinear blobs. Only for upscaling;
    // downscaling takes the Lanczos path.
    if params.edgePreserveUpsample,
      mask.extent.width < extent.width,
      let upsampled = apply(
        purpose: "edgePreserveUpsample",
        name: "CIEdgePreserveUpsampleFilter",
        extent: extent,
        configure: { filter in
          filter.setValue(guide, forKey: kCIInputImageKey)
          filter.setValue(normalized, forKey: "inputSmallImage")
          filter.setValue(NSNumber(value: 3.0), forKey: "inputSpatialSigma")
          filter.setValue(NSNumber(value: 0.15), forKey: "inputLumaSigma")
        }),
      let renormalized = MaskEdgeKernels.normalizeMask?.apply(
        extent: extent, roiCallback: { _, rect in rect }, arguments: [upsampled])
    {
      return renormalized.cropped(to: extent)
    }

    return lanczos(
      purpose: "maskScale", normalized,
      scaleX: Double(extent.width / mask.extent.width),
      scaleY: Double(extent.height / mask.extent.height),
      extent: extent)
  }

  // MARK: Guided filter (spec step 4)

  /// Guided filter with a diagonal-RGB guide (chroma-aware: dark
  /// locs against a warm dark background separate on hue even where
  /// luma matches), computed at half resolution with box blurs —
  /// O(1) per pixel, six box passes at 540×960 for a 1080 canvas —
  /// then blended back ONLY inside the edge band, so the solid core
  /// and empty background are untouched and no foreground texture
  /// can imprint into them.
  ///
  /// Classic guided filter (He et al.): q = meanA·I + meanB, where
  /// a = cov(I,p)/(var(I)+eps), b = meanP − a·meanI, means taken
  /// over a radius-r window. The diagonal form computes a/b per
  /// colour channel and averages the three q estimates; for a gray
  /// guide it reduces to the scalar filter exactly.
  private func guidedSnap(
    alpha: CIImage, guide: CIImage, resolved: MaskEdgeResolved,
    fineDetail: Bool = false, strength: Double, extent: CGRect
  ) -> CIImage? {
    let halfExtent = CGRect(
      x: 0, y: 0, width: extent.width / 2, height: extent.height / 2)
    // Radius 4px at 1080 wide → 2px at half res, scaled with canvas.
    let radius = max(1.0, 2.0 * resolved.scale)
    // Fine detail: smaller eps trusts the guide's hair-strand
    // colour edges instead of smoothing across them; the blend
    // band narrows (6px → 4.5px) so snap cannot pull alpha into
    // background texture beyond the strand zone.
    let eps = fineDetail ? 0.004 : 0.01
    let bandPx = (fineDetail ? 4.5 : 6) * resolved.scale

    guard
      let guideHalf = lanczos(
        purpose: "guideHalf", guide, scaleX: 0.5, scaleY: 0.5, extent: halfExtent),
      let alphaHalf = lanczos(
        purpose: "alphaHalf", alpha, scaleX: 0.5, scaleY: 0.5, extent: halfExtent),
      let meanI = boxBlur(purpose: "meanI", guideHalf, radius: radius, extent: halfExtent),
      let meanP = boxBlur(purpose: "meanP", alphaHalf, radius: radius, extent: halfExtent),
      let squared = MaskEdgeKernels.square?.apply(
        extent: halfExtent, roiCallback: { _, rect in rect }, arguments: [guideHalf]),
      let corrII = boxBlur(
        purpose: "corrII", squared.cropped(to: halfExtent),
        radius: radius, extent: halfExtent),
      let product = MaskEdgeKernels.multiplyByMask?.apply(
        extent: halfExtent, roiCallback: { _, rect in rect },
        arguments: [guideHalf, alphaHalf]),
      let corrIp = boxBlur(
        purpose: "corrIp", product.cropped(to: halfExtent),
        radius: radius, extent: halfExtent),
      let coeffA = MaskEdgeKernels.guidedCoeffA?.apply(
        extent: halfExtent, roiCallback: { _, rect in rect },
        arguments: [meanI, meanP, corrII, corrIp, NSNumber(value: eps)]),
      let coeffB = MaskEdgeKernels.guidedCoeffB?.apply(
        extent: halfExtent, roiCallback: { _, rect in rect },
        arguments: [coeffA.cropped(to: halfExtent), meanI, meanP]),
      let meanA = boxBlur(
        purpose: "meanA", coeffA.cropped(to: halfExtent),
        radius: radius, extent: halfExtent),
      let meanB = boxBlur(
        purpose: "meanB", coeffB.cropped(to: halfExtent),
        radius: radius, extent: halfExtent),
      let qHalf = MaskEdgeKernels.guidedApply?.apply(
        extent: halfExtent, roiCallback: { _, rect in rect },
        arguments: [guideHalf, meanA, meanB]),
      let q = lanczos(
        purpose: "qFull", qHalf.cropped(to: halfExtent),
        scaleX: 2, scaleY: 2, extent: extent),
      // Edge band: dilate(alpha) − erode(alpha) is wide exactly
      // where the matte is uncertain; zero in solid/empty areas.
      let dilated = morphology(
        purpose: "bandDilate", alpha, radius: bandPx,
        dilate: true, extent: extent),
      let eroded = morphology(
        purpose: "bandErode", alpha, radius: bandPx,
        dilate: false, extent: extent),
      let blended = MaskEdgeKernels.bandBlend?.apply(
        extent: extent, roiCallback: { _, rect in rect },
        arguments: [alpha, q, dilated, eroded, NSNumber(value: strength)])
    else { return nil }
    return blended.cropped(to: extent)
  }

  // MARK: Colour cleanup (spec steps 8–9)

  /// Despill/unmix: edge pixels are observed = fg·a + oldBg·(1−a);
  /// using the observed colour double-counts the old room. Estimate
  /// the old background LOCALLY by normalised convolution — blur the
  /// foreground weighted by "outside the subject" and divide by the
  /// blurred weight — which extrapolates the ring colour just
  /// outside the mask inward across the edge band. Then unmix,
  /// weighted by 4a(1−a) (peak mid-edge, zero in solid/empty),
  /// correction capped, and reduced on warm skin-like pixels so
  /// faces/hands at the edge never go gray.
  private func decontaminated(
    foreground: CIImage, alpha: CIImage, resolved: MaskEdgeResolved,
    strength: Double, extent: CGRect
  ) -> CIImage? {
    let s = resolved.scale
    guard
      let dilated = morphology(
        purpose: "despillDilate", alpha, radius: 2 * s, dilate: true, extent: extent),
      let outer = MaskEdgeKernels.outerWeight?.apply(
        extent: extent, roiCallback: { _, rect in rect }, arguments: [dilated]),
      let weighted = MaskEdgeKernels.multiplyByMask?.apply(
        extent: extent, roiCallback: { _, rect in rect },
        arguments: [foreground, outer.cropped(to: extent)]),
      let blurredColour = blur(
        purpose: "oldBgColour", weighted.cropped(to: extent),
        sigma: 6 * s, extent: extent),
      let blurredWeight = blur(
        purpose: "oldBgWeight", outer.cropped(to: extent),
        sigma: 6 * s, extent: extent),
      let oldBg = MaskEdgeKernels.normalizedColour?.apply(
        extent: extent, roiCallback: { _, rect in rect },
        arguments: [blurredColour, blurredWeight]),
      let cleaned = MaskEdgeKernels.decontaminate?.apply(
        extent: extent, roiCallback: { _, rect in rect },
        arguments: [
          foreground, alpha, oldBg.cropped(to: extent), NSNumber(value: strength),
        ])
    else { return nil }
    return cleaned.cropped(to: extent)
  }

  /// Light wrap: the new background's blurred colour bleeds into
  /// the inner edge band (alpha high, within ~4px of the boundary),
  /// so the subject looks lit by the scene it now sits in. The wrap
  /// colour comes from the actual background frame — video/poster
  /// included — never a fixed tint.
  private func lightWrapped(
    foreground: CIImage, alpha: CIImage, background: CIImage,
    resolved: MaskEdgeResolved, strength: Double, extent: CGRect
  ) -> CIImage? {
    let s = resolved.scale
    guard
      let wrapColour = blur(
        purpose: "wrapBlur", background, sigma: 6 * s, extent: extent),
      let eroded = morphology(
        purpose: "wrapErode", alpha, radius: 4 * s, dilate: false, extent: extent),
      let wrapped = MaskEdgeKernels.lightWrap?.apply(
        extent: extent, roiCallback: { _, rect in rect },
        arguments: [foreground, alpha, eroded, wrapColour, NSNumber(value: strength)])
    else { return nil }
    return wrapped.cropped(to: extent)
  }
}

// MARK: - CI kernels (GPU, compiled once)
//
// CIColorKernels: point operations, Metal-backed, deterministic.
// Compiled lazily once per process; a kernel that fails to compile
// is nil and its stage is skipped (failure discipline above).
// Inputs are premultiplied by CI convention; every image fed here
// is opaque (a = 1) except where noted, so rgb is the true colour.

enum MaskEdgeKernels {
  /// Any mask convention → grayscale rgb = alpha, a = 1. Handles
  /// opaque gray (rgb = v, a = 1), premultiplied white matte
  /// (rgb = v, a = v) and premultiplied black matte (rgb = 0,
  /// a = v) without the caller having to know which it holds.
  static let normalizeMask = CIColorKernel(source: """
    kernel vec4 normalizeMask(__sample s) {
      float rgb = max(s.r, max(s.g, s.b));
      float a = s.a < 0.999 ? s.a : 0.0;
      float v = clamp(max(rgb, a), 0.0, 1.0);
      return vec4(v, v, v, 1.0);
    }
    """)

  /// alpha' = clamp((alpha − black) / (white − black)).
  static let levels = CIColorKernel(source: """
    kernel vec4 levels(__sample s, float black, float white) {
      float v = clamp((s.r - black) / max(white - black, 0.001), 0.0, 1.0);
      return vec4(v, v, v, 1.0);
    }
    """)

  static let square = CIColorKernel(source: """
    kernel vec4 square(__sample s) {
      return vec4(s.rgb * s.rgb, 1.0);
    }
    """)

  /// Guide colour scaled by the matte value (corr(I,p) / weighted
  /// colour for normalised convolution).
  static let multiplyByMask = CIColorKernel(source: """
    kernel vec4 multiplyByMask(__sample colour, __sample mask) {
      return vec4(colour.rgb * mask.r, 1.0);
    }
    """)

  /// Guided-filter coefficient a, per guide channel, clamped so a
  /// pathological window can never explode the matte.
  static let guidedCoeffA = CIColorKernel(source: """
    kernel vec4 guidedCoeffA(__sample meanI, __sample meanP,
                             __sample corrII, __sample corrIp, float eps) {
      vec3 cov = corrIp.rgb - meanI.rgb * meanP.r;
      vec3 variance = corrII.rgb - meanI.rgb * meanI.rgb;
      vec3 a = cov / (variance + vec3(eps));
      return vec4(clamp(a, vec3(-2.0), vec3(2.0)), 1.0);
    }
    """)

  static let guidedCoeffB = CIColorKernel(source: """
    kernel vec4 guidedCoeffB(__sample a, __sample meanI, __sample meanP) {
      return vec4(vec3(meanP.r) - a.rgb * meanI.rgb, 1.0);
    }
    """)

  /// q = average over channels of (a_c·I_c + b_c), clamped.
  static let guidedApply = CIColorKernel(source: """
    kernel vec4 guidedApply(__sample guide, __sample meanA, __sample meanB) {
      float q = (dot(meanA.rgb, guide.rgb)
                 + meanB.r + meanB.g + meanB.b) / 3.0;
      q = clamp(q, 0.0, 1.0);
      return vec4(q, q, q, 1.0);
    }
    """)

  /// Blend the guided matte in only where the edge band
  /// (dilated − eroded) says the matte is uncertain; `strength`
  /// (Edge detail snap, default 1) scales the blend — at 1 this
  /// is exactly the historical band blend.
  static let bandBlend = CIColorKernel(source: """
    kernel vec4 bandBlend(__sample alpha, __sample q,
                          __sample dilated, __sample eroded, float strength) {
      float band = smoothstep(0.02, 0.25, dilated.r - eroded.r) * strength;
      float v = mix(alpha.r, clamp(q.r, 0.0, 1.0), band);
      return vec4(v, v, v, 1.0);
    }
    """)

  /// 1 − dilated alpha: weight of "definitely outside the subject".
  static let outerWeight = CIColorKernel(source: """
    kernel vec4 outerWeight(__sample dilated) {
      float w = clamp(1.0 - dilated.r, 0.0, 1.0);
      return vec4(w, w, w, 1.0);
    }
    """)

  /// Normalised convolution result: blurred weighted colour over
  /// blurred weight = local old-background colour estimate.
  static let normalizedColour = CIColorKernel(source: """
    kernel vec4 normalizedColour(__sample blurredColour, __sample blurredWeight) {
      vec3 c = blurredColour.rgb / max(blurredWeight.r, 0.05);
      return vec4(clamp(c, vec3(0.0), vec3(1.0)), 1.0);
    }
    """)

  /// Unmix old-background colour from edge pixels. Weight peaks at
  /// a = 0.5 and vanishes in solid/empty areas; the correction is
  /// capped so low-alpha pixels cannot colour-explode; warm
  /// skin-like pixels get a gentler correction.
  static let decontaminate = CIColorKernel(source: """
    kernel vec4 decontaminate(__sample fg, __sample alpha,
                              __sample oldBg, float strength) {
      float a = clamp(alpha.r, 0.0, 1.0);
      float w = 4.0 * a * (1.0 - a);
      vec3 unmixed = (fg.rgb - oldBg.rgb * (1.0 - a)) / max(a, 0.15);
      vec3 delta = clamp(unmixed - fg.rgb, vec3(-0.35), vec3(0.35));
      float skin = clamp((fg.r - fg.g) * 4.0, 0.0, 1.0)
                 * clamp((fg.g - fg.b) * 4.0, 0.0, 1.0);
      float k = strength * w * (1.0 - 0.6 * skin);
      return vec4(clamp(fg.rgb + delta * k, vec3(0.0), vec3(1.0)), 1.0);
    }
    """)

  /// Mix the blurred new-background colour into the inner edge
  /// band: (alpha − eroded alpha) is positive only within ~4px
  /// inside the boundary.
  static let lightWrap = CIColorKernel(source: """
    kernel vec4 lightWrap(__sample fg, __sample alpha, __sample eroded,
                          __sample wrapColour, float strength) {
      float a = clamp(alpha.r, 0.0, 1.0);
      float band = clamp((a - eroded.r) * 1.5, 0.0, 1.0) * a;
      vec3 c = mix(fg.rgb, wrapColour.rgb, strength * band);
      return vec4(clamp(c, vec3(0.0), vec3(1.0)), 1.0);
    }
    """)

  /// out = fg·alpha + bg·(1−alpha), opaque. The single place alpha
  /// meets colour.
  static let blend = CIColorKernel(source: """
    kernel vec4 blend(__sample fg, __sample alpha, __sample bg) {
      float a = clamp(alpha.r, 0.0, 1.0);
      return vec4(fg.rgb * a + bg.rgb * (1.0 - a), 1.0);
    }
    """)
}
