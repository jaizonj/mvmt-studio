import Foundation
import UIKit
import os

// MARK: - Adaptive preview quality (docs/audits/ai-isolation-adaptive.md)
//
// Preview is realtime; export is not. This controller sheds PREVIEW
// work when the device is hot or preview frames measurably overrun,
// and restores it slowly when cool. Export NEVER adapts: callers pass
// `isPreview` from the composition instruction (`mvmtIsPreview`,
// default false), and anything that is not provably a preview —
// export first pass, grade/scene transcode, an instruction
// AVFoundation copied without our fields — renders at `.full` with
// the full mask refiner over the precomputed matte. No live Vision
// is added anywhere by this file; the interim live-segmentation
// fallback in Transitions.swift is unchanged.
//
// HYSTERESIS (no oscillation): stepping DOWN is comparatively fast
// (thermal serious/critical immediately; measured frame-time EMA
// over the high threshold sustained 2 s), stepping UP is slow (EMA
// under a much lower threshold sustained 20 s, thermal nominal —
// fair caps recovery at `.balanced` — and at least 20 s since the
// last change, one tier at a time). The 14 ms / 8 ms threshold gap
// is the dead band: a workload sitting between them holds its tier.
//
// MEASUREMENT, NOT CLAIMS: the only performance numbers this file
// produces are counted here — compositor `startRequest` durations
// fed in by the two compositors (graph build + synchronous
// CIContext render; decode and display are NOT in the number).
// Diagnostics expose the raw counters; UI/docs must quote those or
// nothing.

/// User setting (Settings → Preview quality). Preview only.
enum PreviewQualityMode: String {
  case auto
  case performance
  case quality
}

/// Internal preview tier. Raw value orders cost: higher = cheaper.
enum PreviewQualityTier: Int, Comparable {
  case full = 0
  case balanced = 1
  case saver = 2

  static func < (lhs: PreviewQualityTier, rhs: PreviewQualityTier) -> Bool {
    lhs.rawValue < rhs.rawValue
  }

  var name: String {
    switch self {
    case .full: return "full"
    case .balanced: return "balanced"
    case .saver: return "saver"
    }
  }

  /// Preview canvas scale, applied by JS at preview build time
  /// (NativePreview reads diagnostics before createPreview). A tier
  /// change mid-playback sheds passes immediately (below) and the
  /// canvas follows at the next rebuild — rebuilding the player
  /// under the user to shrink the canvas would reset position for
  /// a thermal event they did not ask about.
  var canvasScale: Double {
    switch self {
    case .full: return 1
    case .balanced: return 0.75
    case .saver: return 0.5
    }
  }

  /// Shed mask-refine passes for this tier. Edge position is
  /// preserved by construction: levels/core/choke/feather (the
  /// passes that decide where the edge IS) run at every tier;
  /// guided snap and edge-preserve upscale only sharpen inside the
  /// existing edge band (MaskEdgeQuality.swift), and despill/wrap
  /// are colour cleanup. Export always gets the unmodified params.
  func applying(to params: MaskEdgeParams) -> MaskEdgeParams {
    var params = params
    switch self {
    case .full:
      break
    case .balanced:
      params.edgePreserveUpsample = false
    case .saver:
      params.edgePreserveUpsample = false
      params.guidedRefinement = false
      params.despillStrength = 0
      params.wrapStrength = 0
    }
    return params
  }

  /// Animated-poster shader layer + light sweep (plate decoration,
  /// not subject isolation): shed only at `.saver`. The plate's
  /// drift/zoom motion is a transform and stays.
  var posterDecorationEnabled: Bool { self != .saver }
}

final class AdaptivePreviewQuality {
  static let shared = AdaptivePreviewQuality()

  // Frame-time thresholds (preview is floored at 60 fps in
  // NativePreview, so the frame budget is 16.7 ms; 14 leaves
  // headroom for decode/display, which this measurement excludes).
  private static let overThresholdMs = 14.0
  private static let underThresholdMs = 8.0
  private static let overSustainSeconds = 2.0
  private static let underSustainSeconds = 20.0
  private static let minDwellSeconds = 5.0
  private static let stepUpDwellSeconds = 20.0

  private let lock = NSLock()
  private var started = false
  private var mode: PreviewQualityMode = .auto
  /// Auto-mode tier before the thermal floor is applied. A rising
  /// floor is folded INTO this value (see evaluateLocked) so
  /// recovery always goes through the slow step-up path instead of
  /// snapping back the moment the thermal state drops.
  private var autoTier: PreviewQualityTier = .full
  private var lastChangeAt = Date.distantPast
  private var lastChangeReason = "initial"
  private var overSince: Date?
  private var underSince: Date?
  private var lastFrameEvaluateAt = Date.distantPast

  // Measured counters (diagnostics; since launch).
  private var previewFrames = 0
  private var exportFrames = 0
  private var previewEmaMs = 0.0
  private var previewMaxMs = 0.0
  private var previewOverBudgetFrames = 0
  /// Histogram buckets: ≤4, ≤8, ≤12, ≤16.7, ≤25, ≤33, ≤50, >50 ms.
  private var previewHistogram = [Int](repeating: 0, count: 8)
  private var tierChanges = 0
  private var memoryWarnings = 0

  private let log = Logger(subsystem: "MVMTStudio", category: "PreviewQuality")

  private init() {}

  /// Install thermal / low-power / memory-warning observers.
  /// Idempotent; called from the module's OnCreate.
  func start() {
    lock.lock()
    let already = started
    started = true
    lock.unlock()
    guard !already else { return }
    let center = NotificationCenter.default
    // Raw notification names: exact ObjC names, no dependence on
    // Swift overlay spellings for these two ProcessInfo posts.
    center.addObserver(
      forName: Notification.Name(
        rawValue: "NSProcessInfoThermalStateDidChangeNotification"),
      object: nil, queue: nil
    ) { [weak self] _ in
      self?.evaluate(reason: "thermal")
    }
    center.addObserver(
      forName: Notification.Name(
        rawValue: "NSProcessInfoPowerStateDidChangeNotification"),
      object: nil, queue: nil
    ) { [weak self] _ in
      self?.evaluate(reason: "low-power")
    }
    center.addObserver(
      forName: UIApplication.didReceiveMemoryWarningNotification,
      object: nil, queue: nil
    ) { [weak self] _ in
      // Shed retained plate/mask graphs first; they rebuild lazily
      // on the next frame that needs them. No tier change: memory
      // pressure is not a frame-time signal.
      MvmtTransitionRenderer.purgeAllCaches()
      PersonMaskEngine.purgeProviderFrameCaches()
      guard let self else { return }
      self.lock.lock()
      self.memoryWarnings += 1
      self.lock.unlock()
      self.log.notice("memory warning: plate/mask caches purged")
    }
    evaluate(reason: "start")
  }

  func setMode(_ raw: String) {
    lock.lock()
    mode = PreviewQualityMode(rawValue: raw) ?? .auto
    // A mode flip is a user decision: it applies immediately and
    // resets the sustain timers so Auto re-earns its tier from
    // fresh measurements instead of stale streaks.
    overSince = nil
    underSince = nil
    lock.unlock()
    log.notice("preview quality mode set to \(raw, privacy: .public)")
  }

  /// The tier a frame renders at. Export (and anything not provably
  /// preview) is always `.full` — this is the HQ guarantee, and it
  /// does not consult mode, thermal state, or frame times.
  func tier(isPreview: Bool) -> PreviewQualityTier {
    guard isPreview else { return .full }
    lock.lock()
    defer { lock.unlock() }
    switch mode {
    case .quality: return .full
    case .performance: return .saver
    case .auto: return max(autoTier, thermalFloorLocked())
    }
  }

  /// Feed one measured compositor frame. Preview frames drive
  /// adaptation; export frames are counted only (their duration is
  /// offline work and must never shed preview quality — a long
  /// export is exactly when the preview should stay honest).
  func recordFrame(durationMs: Double, isPreview: Bool) {
    guard durationMs.isFinite, durationMs >= 0 else { return }
    lock.lock()
    if isPreview {
      previewFrames += 1
      previewEmaMs = previewFrames == 1
        ? durationMs
        : previewEmaMs + 0.05 * (durationMs - previewEmaMs)
      previewMaxMs = max(previewMaxMs, durationMs)
      if durationMs > 1000.0 / 60.0 { previewOverBudgetFrames += 1 }
      let edges = [4.0, 8.0, 12.0, 1000.0 / 60.0, 25.0, 33.0, 50.0]
      let bucket = edges.firstIndex { durationMs <= $0 } ?? 7
      previewHistogram[bucket] += 1
    } else {
      exportFrames += 1
    }
    lock.unlock()
    if isPreview { evaluate(reason: "frame-time") }
  }

  // MARK: Tier state machine

  /// Cheapest tier the current thermal/low-power state forces in
  /// Auto. Fair forces nothing by itself (it is common under load
  /// and the frame-time path is the honest signal there); it only
  /// caps step-up recovery, below.
  private func thermalFloorLocked() -> PreviewQualityTier {
    var floor: PreviewQualityTier
    switch ProcessInfo.processInfo.thermalState {
    case .serious: floor = .balanced
    case .critical: floor = .saver
    default: floor = .full
    }
    if ProcessInfo.processInfo.isLowPowerModeEnabled {
      floor = max(floor, .balanced)
    }
    return floor
  }

  private func evaluate(reason: String) {
    lock.lock()
    defer { lock.unlock() }
    guard mode == .auto else { return }
    let now = Date()
    // Frame-time evaluation is throttled: sustain windows are
    // seconds long, so 4 Hz loses nothing and keeps the per-frame
    // cost to the EMA update. Thermal/low-power posts evaluate
    // immediately.
    if reason == "frame-time" {
      if now.timeIntervalSince(lastFrameEvaluateAt) < 0.25 { return }
      lastFrameEvaluateAt = now
    }
    let floor = thermalFloorLocked()
    if floor > autoTier {
      // Thermal step-down is immediate and sticky: fold the floor
      // into autoTier so cooling down does not snap straight back.
      autoTier = floor
      lastChangeAt = now
      lastChangeReason = reason
      tierChanges += 1
      overSince = nil
      underSince = nil
      log.notice(
        "preview tier -> \(self.autoTier.name, privacy: .public) (\(reason, privacy: .public))")
      return
    }
    guard previewFrames > 0 else { return }
    if previewEmaMs > Self.overThresholdMs {
      underSince = nil
      if overSince == nil { overSince = now }
      if let since = overSince,
        now.timeIntervalSince(since) >= Self.overSustainSeconds,
        now.timeIntervalSince(lastChangeAt) >= Self.minDwellSeconds,
        autoTier < .saver
      {
        autoTier = PreviewQualityTier(rawValue: autoTier.rawValue + 1) ?? .saver
        lastChangeAt = now
        lastChangeReason = "frame-time"
        tierChanges += 1
        overSince = nil
        log.notice(
          "preview tier -> \(self.autoTier.name, privacy: .public) (frame-time EMA \(self.previewEmaMs, format: .fixed(precision: 1)) ms)")
      }
    } else if previewEmaMs < Self.underThresholdMs {
      overSince = nil
      if underSince == nil { underSince = now }
      // Recovery ceiling: fair thermal recovers only to balanced;
      // full requires nominal. Low Power never steps up (its floor
      // already blocks balanced→full; this blocks saver→balanced
      // churn while the floor is balanced).
      let thermal = ProcessInfo.processInfo.thermalState
      let recoveryCeiling: PreviewQualityTier =
        thermal == .nominal ? .full : .balanced
      if let since = underSince,
        now.timeIntervalSince(since) >= Self.underSustainSeconds,
        now.timeIntervalSince(lastChangeAt) >= Self.stepUpDwellSeconds,
        autoTier > max(floor, recoveryCeiling),
        !ProcessInfo.processInfo.isLowPowerModeEnabled
      {
        autoTier = PreviewQualityTier(rawValue: autoTier.rawValue - 1) ?? .full
        lastChangeAt = now
        lastChangeReason = "recovered"
        tierChanges += 1
        underSince = nil
        log.notice(
          "preview tier -> \(self.autoTier.name, privacy: .public) (recovered, EMA \(self.previewEmaMs, format: .fixed(precision: 1)) ms)")
      }
    } else {
      // Dead band between the thresholds: hold the tier.
      overSince = nil
      underSince = nil
    }
  }

  // MARK: Diagnostics

  /// Measured counters as JSON for Settings → Preview. Numbers are
  /// exactly what was counted; `previewEmaMs` is 0 with
  /// `previewFrames` 0 when nothing has been measured yet, and the
  /// UI must say so instead of showing a rate.
  func diagnosticsJSON() -> String {
    lock.lock()
    let effective: PreviewQualityTier
    switch mode {
    case .quality: effective = .full
    case .performance: effective = .saver
    case .auto: effective = max(autoTier, thermalFloorLocked())
    }
    let thermal: String
    switch ProcessInfo.processInfo.thermalState {
    case .nominal: thermal = "nominal"
    case .fair: thermal = "fair"
    case .serious: thermal = "serious"
    case .critical: thermal = "critical"
    @unknown default: thermal = "unknown"
    }
    let payload: [String: Any] = [
      "mode": mode.rawValue,
      "tier": effective.name,
      "canvasScale": effective.canvasScale,
      "thermalState": thermal,
      "lowPowerMode": ProcessInfo.processInfo.isLowPowerModeEnabled,
      "previewFrames": previewFrames,
      "exportFrames": exportFrames,
      "previewEmaMs": previewEmaMs,
      "previewMaxMs": previewMaxMs,
      "previewOverBudgetFrames": previewOverBudgetFrames,
      "previewHistogramMs": previewHistogram,
      "tierChanges": tierChanges,
      "lastChangeReason": lastChangeReason,
      "memoryWarnings": memoryWarnings,
    ]
    lock.unlock()
    guard let data = try? JSONSerialization.data(withJSONObject: payload),
      let json = String(data: data, encoding: .utf8)
    else { return "{}" }
    return json
  }
}
