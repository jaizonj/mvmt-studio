import AVFoundation
import CoreImage
import ExpoModulesCore
import Foundation
import Vision

// MARK: - Person-mask precompute engine
//
// Offline per-take masks for background replacement. The
// composite itself lives in Transitions.swift (per-clip stage:
// precomputed mask -> MaskEdgeRefiner -> plate, before any
// transition blend, same code in preview and the export first
// pass); this file owns preparation + the runtime provider.
// No process-global config slot: per-clip config and the
// take-local source-time mapping ride on the composition
// instruction (MvmtClipLayerDescriptor).
//
// MARK: - Mask precompute engine (docs/audits/mask-temporal-stability.md)
//
// Per take, offline, recipe v4 (temporal consistency,
// docs/audits/ai-isolation-temporal.md; decision logic mirrored
// + unit-tested in src/lib/maskTemporal.ts):
//   1. Sample Vision segmentation at 15 fps (default) on the
//      person-isolation ladder (docs/audits/ai-isolation-
//      segmentation.md): quality "auto" (default) = person
//      INSTANCE mask union (iOS 17+, up to 4 people) with
//      semantic .accurate verification on EVERY empty frame
//      (an unverified empty must never bake as authoritative —
//      recipe v6) and on the first crowded frame of a run, then
//      ~1 s periodic (every frame only while crowd truncation
//      is proven);
//      pre-iOS 17 "auto" = semantic .accurate; explicit
//      accurate/balanced/fast pin the semantic tier. All
//      on-device, revisions pinned, one matte format out.
//      RAW source frame (orientation .up, no preferred-transform —
//      the mask must align with the raw source buffer the compositor
//      receives, whose layer transform applies rotation/framing
//      afterwards), stored short-edge 540 / long-edge >= 960
//      (540×960 for a 9:16 take, 960×540 for a rotated raw buffer).
//   2. Optical flow (VNGenerateOpticalFlowRequest, half mask res,
//      both directions) between adjacent samples, same decode
//      pass — skipped (zero flow, valid) on authoritative-empty
//      and near-static-mask intervals, where identity warp is
//      the correct matte motion. Low Power bakes shed the flow
//      + crowd-verify rungs under a distinct cache key
//      (lp-shed); empty-frame verification is never shed.
//   3. Stabilize at precompute: dropout repair (single/partial/
//      double + held frames) -> median-of-3 -> bidirectional
//      motion-compensated EMA, motion-adaptive + confidence-
//      weighted alpha (still ~0.35, fast ~0.85, no-flow 0.75,
//      sustained disagreement -> 0.95), reset only on a true
//      scene cut measured against the WARPED history (fast
//      motion alone never resets). Forward/backward EMAs combine
//      by median with the current mask, not a plain average, so
//      a one-sided ghost loses instead of halving.
//   4. Bake flow-warped intermediates -> 30 fps mask sequence
//      (sample frames + bidirectional-warp midpoints weighted by
//      forward-backward flow consistency; plain alpha blend only
//      where both flows failed; a cut interval bakes the post-
//      cut side and the provider snaps across it, never a
//      dissolved ghost person).
//   5. Cache as ONE HEVC grayscale mask video (~0.9 Mbps at
//      540×960×30 ≈ 1-4 MB per 30 s take, keyframe every 1 s for
//      scrub seeks) + index.json, keyed by take id + source hash
//      (path+size+mtime+recipe+rate+quality). Application Support,
//      excluded from backup, LRU-pruned to a ceiling.
//
// TIME INVARIANT: a mask is a function of TAKE-LOCAL SOURCE TIME
// only. The builder folds trim/speed/shuffle into
// PersonMaskSegment.sourceStart/speed, so mask time =
// sourceStart + (compositionTime - compStart) * speed — the same
// expression that picks the video frame. Never timeline/song time.
//
// Failure discipline: preparation never throws into the bridge,
// per-frame failures are repaired/held, whole-take failure returns
// nil and the compositor renders unmasked. Temp files are deleted
// on cancel/failure; index.json written last is the commit point.
//
// FLOW DIRECTION: per Apple, the request determines vectors for
// each pixel in the TARGETED image that transform it into the
// handler image — so flow A->B is targeted=A, handler=B, vectors
// at A positions pointing toward B (warp: mask_t(x) =
// mask_A(x - f * flow(x))). If device testing shows warps
// trailing the wrong way, flip `flowSign` — the single place the
// convention lives.

private func personMaskAvTry(_ block: @escaping () -> Void) -> NSException? {
  MvmtExceptionGuard.catching(block)
}

/// Serializes every Vision perform in this file. The compute
/// gate already runs one take at a time, but the semantic
/// request object is reused/stateful and Vision's GPU/ANE
/// working set is the precompute peak — this lock makes
/// "never two Vision requests in flight" structural, not a
/// caller convention, even if a future caller parallelizes.
private let personMaskVisionLock = NSLock()

private func personMaskVisionPerform(
  _ handler: VNImageRequestHandler, _ request: VNRequest
) -> Bool {
  personMaskVisionLock.lock()
  defer { personMaskVisionLock.unlock() }
  var failed = false
  let exception = personMaskAvTry {
    do { try handler.perform([request]) } catch { failed = true }
  }
  return exception == nil && !failed
}

/// FNV-1a 64-bit hash, hex — the cache-key hash. Stable across
/// launches. (Salvaged from the deleted Extra Styles engine,
/// 2026-12-24 Phase B; algorithm unchanged so existing mask
/// cache keys still hit.)
private func personMaskFnv1aHex(_ input: String) -> String {
  var hash: UInt64 = 0xcbf2_9ce4_8422_2325
  for byte in input.utf8 {
    hash ^= UInt64(byte)
    hash = hash &* 0x0000_0100_0000_01b3
  }
  return String(format: "%016llx", hash)
}

/// Encode a JSON-safe value into a string. Returns "{}" on failure.
/// (Salvaged with personMaskFnv1aHex; behaviour unchanged.)
private func personMaskJSONString(_ value: Any) -> String {
  guard JSONSerialization.isValidJSONObject(value),
    let data = try? JSONSerialization.data(withJSONObject: value),
    let text = String(data: data, encoding: .utf8)
  else { return "{}" }
  return text
}

/// One-at-a-time gate: Vision + flow are GPU/ANE-heavy, parallel
/// takes are thermal contention. Queued jobs are cancellable.
private final class PersonMaskGate {
  private let lock = NSLock()
  private var busy = false
  private var waiters: [(UUID, CheckedContinuation<Bool, Never>)] = []

  func acquire(id: UUID) async -> Bool {
    await withCheckedContinuation { continuation in
      lock.lock()
      if !busy {
        busy = true
        lock.unlock()
        continuation.resume(returning: true)
      } else if waiters.count >= 8 {
        // Bounded queue (jetsam hardening): each waiter pins its
        // job/asset state while Vision runs one take at a time.
        // Past the cap the preparation fails fast and the caller
        // renders unmasked / retries later, instead of stacking
        // unbounded queued work behind a thermal pause.
        lock.unlock()
        continuation.resume(returning: false)
      } else {
        waiters.append((id, continuation))
        lock.unlock()
      }
    }
  }

  func cancel(id: UUID) {
    lock.lock()
    let index = waiters.firstIndex { $0.0 == id }
    var continuation: CheckedContinuation<Bool, Never>?
    if let index {
      continuation = waiters.remove(at: index).1
    }
    lock.unlock()
    continuation?.resume(returning: false)
  }

  func release() {
    lock.lock()
    if waiters.isEmpty {
      busy = false
      lock.unlock()
    } else {
      let next = waiters.removeFirst().1
      lock.unlock()
      next.resume(returning: true)
    }
  }
}

/// One-shot flag for AVFoundation completions that may fire
/// after (or never after) a caught NSException: first caller
/// wins, so a CheckedContinuation is never resumed twice and
/// never left hanging by a raise.
private final class PersonMaskOnceFlag {
  private let lock = NSLock()
  private var claimed = false
  func claim() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    if claimed { return false }
    claimed = true
    return true
  }
}

enum PersonMaskEngine {
  /// Bump when the recipe changes shape; old caches miss + prune.
  /// v4: temporal-consistency pass (warped cut detection,
  /// flow-validity + confidence weighting, dropout runs,
  /// cut-frame snap, sample-phase correction, HEVC bitrate).
  /// v5: person-isolation ladder ("auto" instance-union/accurate,
  /// pinned revisions, authoritative-empty handling).
  /// v6: every instance-empty sample is semantic-verified before
  /// it may bake authoritative-empty (periodic/Low-Power-shed
  /// empties previously baked unverified zero mattes — poisoned
  /// caches must re-prepare, hence the bump).
  static let recipeVersion = 6
  /// Mirrors PERSON_MASK_RECIPE in src/lib/matteCache.ts — the JS
  /// recipe is the single source; tests/matte-cache.test.cjs
  /// fails on drift. Bump recipeVersion for baked-shape changes
  /// with no constant to fold into the key.
  /// Default segmentation sample rate / Vision tier. The ONLY
  /// native literals: bridge records and fallbacks read these.
  static let defaultFps = 15.0
  /// "auto" = HQ ladder (instance union iOS 17+, semantic
  /// .accurate below; segmentFrame). Mirrors matteCache.ts.
  static let defaultQuality = "auto"
  /// Baked stabilization/encode constants — folded into
  /// Recipe.keyPart, so editing one auto-invalidates every
  /// cached matte instead of silently serving the old recipe.
  static let emaAlphaStill = 0.35
  static let emaAlphaFast = 0.85
  static let emaAlphaNoFlow = 0.75
  static let emaAlphaDisagree = 0.95
  /// HEVC mask-video bitrate: clamp(w*h*bakedFps*factor, min, max).
  static let bitrateFactor = 0.11
  static let bitrateMin = 600_000
  static let bitrateMax = 4_000_000
  /// Stored mask short edge (540×960 for a 9:16 take).
  static let maskShortEdge = 540
  /// Stored mask long edge floor / cap.
  static let maskLongEdge = 960
  static let maskLongEdgeCap = 1280
  /// Temporal thresholds — mirrored in src/lib/maskTemporal.ts
  /// (MASK_TEMPORAL), unit-tested there; keep in sync.
  /// Warped mean-abs-diff (0..255) that alone means scene cut.
  static let cutDiffThreshold = 28.0
  static let cutDiffWithAreaJump = 14.0
  static let cutAreaJumpRatio = 0.375
  static let cutDiffWithFlowInconsistency = 12.0
  static let cutFbErrorPx = 6.0
  static let dropoutAreaRatio = 0.5
  static let dropoutFloorArea = 0.01
  static let dropoutRepairReach = 4
  /// Cache ceiling; oldest takes evict past this.
  static let cacheCeilingBytes = 600_000_000
  /// Flip to -1 if device testing shows flow warps going the
  /// wrong way (see header).
  static let flowSign: Float = 1
  /// Vertical flow sign, separate in case Vision's dy convention
  /// (y-up vs pixel-row y-down) disagrees with mask rows on
  /// device — check with a vertical-motion warp test.
  static let flowSignY: Float = 1
  /// Flow-skip / crowd-verify thresholds (perf pass
  /// 2026-12-28). Deliberately NOT folded into Recipe.keyPart:
  /// they only skip work whose result is provably unchanged
  /// (near-static flow) or re-check a non-empty crowd matte,
  /// so tuning them must not force a mass reprepare. (The
  /// empty-frame verify cadence that used to live here DID
  /// change baked mattes — recipe v6 removed it and bumped
  /// recipeVersion instead.) The low-power shed IS
  /// folded into the key (Recipe.lowPowerShed): a shed matte
  /// is a subset and must never pose as the full recipe.
  /// Sampled mean-abs mask diff (0...255, stride 4) at or
  /// below which an interval is near-static: ~1 px of edge
  /// motion at stored size, so zero flow warps identically.
  static let flowSkipStaticDiff = 0.35
  /// Semantic re-verification cadence while a take stays at
  /// the 4-instance crowd cap (the first such frame always
  /// verifies; see segmentFrame). Instance-empty frames verify
  /// EVERY sample (recipe v6) — no cadence applies to them.
  static let verifyIntervalSeconds = 1.0
  /// Cumulative thermal-pause budget per bake: past this the
  /// job fails to the live fallback instead of freezing
  /// unbounded on a hot phone (and instead of shedding work
  /// mid-bake, which would store a subset matte under the
  /// full recipe key). Under the JS export gate's 90 s
  /// paused-thermal watchdog, so the native failure — not a
  /// watchdog timeout — is what the gate sees. Failure
  /// behaviour only, deliberately not folded into the key.
  static let thermalPauseCapSeconds = 60.0

  struct Recipe {
    var fps: Double
    var quality: String
    /// Stored mask short edge: 540 standard, 1080 Max hi-res
    /// (docs/HQ-EXPORT.md). Long edge/cap derive from it so the
    /// standard recipe's key string is byte-identical to before
    /// (540|960|1280) and existing caches stay valid.
    var maskShortEdge: Int = PersonMaskEngine.maskShortEdge
    /// Baked under Low Power Mode shedding (no optical flow,
    /// no crowd-verify rung; empty-frame semantic verification
    /// is never shed). Part of the cache key when
    /// true — appended as a suffix so the full recipe's key
    /// string stays byte-identical and existing full caches
    /// keep hitting. Snapshotted by recipe() at prepare time
    /// and held for the whole job: a mid-job Low Power flip
    /// neither sheds a full bake nor upgrades a shed one
    /// halfway (thermal pause still protects the device).
    /// Readers fall back to the alternate shed/full cache
    /// (provider/pin), so a flip between gate and render
    /// degrades to the other matte, never to a dead end; a
    /// later full prepare upgrades a shed cache in place.
    var lowPowerShed: Bool = false
    /// The same recipe with the shed flag flipped.
    var shedAlternate: Recipe {
      var copy = self
      copy.lowPowerShed.toggle()
      return copy
    }
    var maskLongEdge: Int { maskShortEdge * 16 / 9 }
    var maskLongEdgeCap: Int { max(PersonMaskEngine.maskLongEdgeCap, maskLongEdge) }
    /// Encode ceiling scales with stored area: the 4 Mbps cap
    /// that suits 540x960@30 would starve 1080x1920@60.
    var bitrateMax: Int {
      let ratio = Double(maskShortEdge) / Double(PersonMaskEngine.maskShortEdge)
      return Int(Double(PersonMaskEngine.bitrateMax) * ratio * ratio)
    }
    /// Baked mask rate: sample frames + flow-warped midpoints.
    var bakedFps: Double { min(60, fps * 2) }
    /// Every baked-in constant, folded in: segmentation tier/rate,
    /// stored size, temporal thresholds, EMA alphas, flow signs,
    /// encode bitrate. Changing any of them changes the directory
    /// name, so a stale matte can never be served. Composite-time
    /// edge refinement (MaskEdgeRefiner) is NOT baked and
    /// deliberately absent — it re-runs per frame.
    var keyPart: String {
      let e = PersonMaskEngine.self
      return "\(fps)|\(quality)|\(e.recipeVersion)"
        + "|\(maskShortEdge)|\(maskLongEdge)|\(maskLongEdgeCap)"
        + "|\(e.cutDiffThreshold)|\(e.cutDiffWithAreaJump)"
        + "|\(e.cutAreaJumpRatio)|\(e.cutDiffWithFlowInconsistency)"
        + "|\(e.cutFbErrorPx)|\(e.dropoutAreaRatio)"
        + "|\(e.dropoutFloorArea)|\(e.dropoutRepairReach)"
        + "|\(e.emaAlphaStill)|\(e.emaAlphaFast)|\(e.emaAlphaNoFlow)"
        + "|\(e.emaAlphaDisagree)"
        + "|\(e.flowSign)|\(e.flowSignY)"
        + "|\(e.bitrateFactor)|\(e.bitrateMin)|\(bitrateMax)"
        + (lowPowerShed ? "|lp-shed" : "")
    }
  }

  static func recipe(
    fps: Double, quality: String,
    maskShortEdge: Double = Double(PersonMaskEngine.maskShortEdge)
  ) -> Recipe {
    let requestedFps = fps.isFinite ? min(30, max(5, fps)) : defaultFps
    // "auto" is the default HQ ladder (instance union on
    // iOS 17+, semantic .accurate below it — segmentFrame);
    // explicit tiers pin semantic Vision (hq/live escape
    // hatches, src/lib/maskEdge.ts resolvePersonMaskQuality).
    // Unknown strings resolve to the ladder, never silently to
    // a lower tier than the caller asked for.
    let clampedQuality = ["auto", "accurate", "balanced", "fast"].contains(quality)
      ? quality : "auto"
    // Clamp in Double BEFORE Int(): a huge-but-finite bridge
    // value (1e308) traps Int() conversion outright. Short edge
    // caps at 1080 (the Max export tier): 1440×2560 mattes made
    // every per-sample byte array, flow field and provider frame
    // 1.8× the Max tier for no visible edge gain (jetsam).
    let clampedShortEdge = maskShortEdge.isFinite
      ? Int(min(1080, max(360, maskShortEdge.rounded())) / 2) * 2
      : PersonMaskEngine.maskShortEdge
    // Adaptive sampling: sample rate caps fall as stored
    // resolution rises, bounding Vision calls × matte pixels
    // per second (1080-short-edge at 30 fps was 4× the standard
    // recipe's per-second working set, baked to 60 fps). The
    // cap lives in recipe() so prepare/status/provider/pin all
    // derive the same cache key.
    let fpsCap = clampedShortEdge >= 1080 ? 15.0
      : clampedShortEdge >= 720 ? 20.0 : 30.0
    return Recipe(
      fps: min(requestedFps, fpsCap), quality: clampedQuality,
      maskShortEdge: clampedShortEdge,
      // Snapshot Low Power at recipe derivation: prepare bakes
      // exactly this flag into the key, status/provider/pin
      // derive the same flag while the mode holds, and their
      // alternate-cache fallback covers a flip in between.
      lowPowerShed: ProcessInfo.processInfo.isLowPowerModeEnabled)
  }

  /// Take-local source time for a composition time inside one
  /// segment — the same expression that picks the video frame.
  static func sourceTime(
    segmentSourceStart: Double,
    compositionTime: Double,
    segmentCompStart: Double,
    speed: Double
  ) -> Double {
    guard segmentSourceStart.isFinite, compositionTime.isFinite,
      segmentCompStart.isFinite, speed.isFinite
    else { return 0 }
    let time = segmentSourceStart
      + (compositionTime - segmentCompStart) * speed
    return time.isFinite ? time : 0
  }

  // -- Cache locations --

  private static func sanitizedTakeId(_ takeId: String) -> String {
    let cleaned = takeId.unicodeScalars.map { scalar -> Character in
      CharacterSet.alphanumerics.contains(scalar) || scalar == "-" || scalar == "_"
        ? Character(scalar) : "_"
    }
    return String(cleaned.prefix(64))
  }

  private static func cacheKey(for url: URL, takeId: String, recipe: Recipe) -> String? {
    guard
      let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
      let size = attributes[.size] as? NSNumber,
      let mtime = attributes[.modificationDate] as? Date
    else { return nil }
    // take id + source identity: a replaced file (size/mtime
    // change) or a different take invalidates by construction.
    return "\(takeId)|\(url.path)|\(size.int64Value)|\(mtime.timeIntervalSince1970)|\(recipe.keyPart)"
  }

  private static func directoryName(key: String, takeId: String) -> String {
    let hash = personMaskFnv1aHex(key)
    let clean = sanitizedTakeId(takeId)
    return clean.isEmpty ? hash : "\(clean)--\(hash)"
  }

  private static func cacheRoot() -> URL? {
    guard
      let support = try? FileManager.default.url(
        for: .applicationSupportDirectory,
        in: .userDomainMask,
        appropriateFor: nil,
        create: true
      )
    else { return nil }
    var root = support.appendingPathComponent("MVMTStudio/person-masks", isDirectory: true)
    try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    // Regenerable data: keep masks out of iCloud backup.
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? root.setResourceValues(values)
    return root
  }

  private static func cacheDirectory(key: String, takeId: String, create: Bool) -> URL? {
    guard let root = cacheRoot() else { return nil }
    let directory = root.appendingPathComponent(
      directoryName(key: key, takeId: takeId), isDirectory: true)
    if create {
      try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }
    return directory
  }

  /// Cache directory for a take+recipe, or nil when the source
  /// file cannot be stat'ed (cacheKey needs size+mtime).
  private static func directory(
    for url: URL, takeId: String, recipe: Recipe, create: Bool = false
  ) -> URL? {
    guard let key = cacheKey(for: url, takeId: takeId, recipe: recipe)
    else { return nil }
    return cacheDirectory(key: key, takeId: takeId, create: create)
  }

  /// Manifest + mask-file consistency (mirror:
  /// isValidMatteIndex in src/lib/matteCache.ts). A truncated or
  /// half-written cache must read as missing so prepare
  /// recomputes — never as ready-forever with undecodable frames.
  private static func readIndex(directory: URL) -> [String: Any]? {
    let maskURL = directory.appendingPathComponent("mask.mov")
    // Bound the manifest read itself: coverage arrays make a
    // legit index well under 1 MB; a huge file is corrupt and
    // must not be slurped whole on a per-frame status path.
    let indexURL = directory.appendingPathComponent("index.json")
    guard
      let indexBytes = (try? FileManager.default.attributesOfItem(
        atPath: indexURL.path))?[.size] as? NSNumber,
      indexBytes.int64Value > 0, indexBytes.int64Value <= 8_000_000,
      let data = try? Data(contentsOf: indexURL),
      let value = try? JSONSerialization.jsonObject(with: data),
      let dict = value as? [String: Any],
      (dict["version"] as? NSNumber)?.intValue == recipeVersion,
      // Bounded, not just positive: a corrupt/hand-edited index
      // with width 1e9 otherwise reaches CGContext / width*height
      // arithmetic in the provider and traps or OOMs. Out of
      // bounds reads as missing, so prepare recomputes.
      // Stored mattes cap at 1080×1920 (recipe()); a larger
      // manifest is corrupt. Counts bound the provider's
      // coverage/cut arrays (900 s take at 60 baked fps = 54k).
      ((dict["width"] as? NSNumber)?.intValue ?? 0) > 0,
      ((dict["width"] as? NSNumber)?.intValue ?? 0) <= 1920,
      ((dict["height"] as? NSNumber)?.intValue ?? 0) > 0,
      ((dict["height"] as? NSNumber)?.intValue ?? 0) <= 1920,
      ((dict["sampleCount"] as? NSNumber)?.intValue ?? 0) > 0,
      ((dict["sampleCount"] as? NSNumber)?.intValue ?? 0) <= 100_000,
      let bakedFps = (dict["bakedFps"] as? NSNumber)?.doubleValue,
      bakedFps.isFinite, bakedFps > 0, bakedFps <= 60,
      let duration = (dict["durationSeconds"] as? NSNumber)?.doubleValue,
      duration.isFinite, duration > 0, duration <= 900,
      let frameCount = (dict["frameCount"] as? NSNumber)?.intValue,
      frameCount > 0, frameCount <= 100_000,
      // Baked frames span the take (tail pad / missing final
      // midpoint allow one second of slack).
      abs(Double(frameCount) - duration * bakedFps) <= bakedFps,
      let maskBytes = (try? FileManager.default.attributesOfItem(
        atPath: maskURL.path))?[.size] as? NSNumber,
      maskBytes.int64Value >= 1024
    else { return nil }
    return dict
  }

  /// LRU stamp: index.json mtime is the last-used clock prune
  /// reads. Stamped on prepare-cache-hit, status-ready, pin and
  /// provider creation/refresh — a matte in active use must not
  /// look like the oldest entry.
  private static func stampUsed(directory: URL) {
    try? FileManager.default.setAttributes(
      [.modificationDate: Date()],
      ofItemAtPath: directory.appendingPathComponent("index.json").path)
  }

  // -- In-flight registry (progress + cancellation) --

  private final class JobBox {
    let id = UUID()
    let takeId: String
    let directoryName: String
    private let lock = NSLock()
    private var cancelled = false
    private var progressValue = 0.0
    private var stageValue = "queued"
    init(takeId: String, directoryName: String) {
      self.takeId = takeId
      self.directoryName = directoryName
    }
    func cancel() {
      lock.lock()
      cancelled = true
      lock.unlock()
    }
    var isCancelled: Bool {
      lock.lock()
      defer { lock.unlock() }
      return cancelled
    }
    func setProgress(_ value: Double, stage: String) {
      lock.lock()
      progressValue = value
      stageValue = stage
      lock.unlock()
    }
    var progress: Double {
      lock.lock()
      defer { lock.unlock() }
      return progressValue
    }
    var stage: String {
      lock.lock()
      defer { lock.unlock() }
      return stageValue
    }
  }

  private static let jobsLock = NSLock()
  private static var jobs: [String: JobBox] = [:]
  /// Last mask failure per take (diagnostics): JS used to
  /// see only "failed". Bounded. Retained while the take's
  /// cache is missing/preparing so a real failure surfaces
  /// as statusJSON's failureReason, and cleared when the
  /// cache reports ready (clearFailure, called from
  /// statusJSON's ready branch — every prepare() success
  /// exit returns through it), so a transient interim
  /// live-miss recorded while the cache was still preparing
  /// cannot stick and later masquerade as a prep failure
  /// when the cache is missing again.
  private static var lastFailureByTake: [String: String] = [:]
  static func recordFailure(takeId: String, reason: String) {
    guard !takeId.isEmpty else { return }
    jobsLock.lock()
    if lastFailureByTake.count > 64 { lastFailureByTake.removeAll() }
    lastFailureByTake[takeId] = reason
    jobsLock.unlock()
    NSLog("[MVMT] person mask prep failed take=%@ reason=%@", takeId, reason)
  }
  static func lastFailure(takeId: String) -> String? {
    jobsLock.lock(); defer { jobsLock.unlock() }
    return lastFailureByTake[takeId]
  }
  /// Forget a take's recorded failure: its matte is ready,
  /// so whatever failed before (prep error, interim live
  /// miss) no longer describes the take. Only the ready
  /// transition calls this — a missing/preparing status
  /// must keep surfacing the failure until a success.
  static func clearFailure(takeId: String) {
    guard !takeId.isEmpty else { return }
    jobsLock.lock()
    lastFailureByTake.removeValue(forKey: takeId)
    jobsLock.unlock()
  }
  private static let gate = PersonMaskGate()

  private static func job(for key: String) -> JobBox? {
    jobsLock.lock()
    defer { jobsLock.unlock() }
    return jobs[key]
  }

  private static func inFlightDirectoryNames() -> Set<String> {
    jobsLock.lock()
    defer { jobsLock.unlock() }
    return Set(jobs.values.map { $0.directoryName })
  }

  /// Cancel an in-flight preparation for a take (no-op otherwise).
  static func cancel(takeUri: String, takeId: String = "", fps: Double, quality: String, maskShortEdge: Double = Double(PersonMaskEngine.maskShortEdge)) {
    let url = PersonMaskEngineSupport.resolveURL(takeUri)
    let recipe = recipe(fps: fps, quality: quality, maskShortEdge: maskShortEdge)
    // Both shed variants: the job may have been claimed under
    // the other Low Power state than this call derives.
    for candidate in [recipe, recipe.shedAlternate] {
      guard let key = cacheKey(for: url, takeId: takeId, recipe: candidate),
        let box = job(for: key)
      else { continue }
      box.cancel()
      gate.cancel(id: box.id)
    }
  }

  /// Cancel every queued/running preparation for a take id.
  static func cancel(takeId: String) {
    guard !takeId.isEmpty else { return }
    jobsLock.lock()
    let boxes = jobs.values.filter { $0.takeId == takeId }
    jobsLock.unlock()
    for box in boxes {
      box.cancel()
      gate.cancel(id: box.id)
    }
  }

  // -- Export pin/lease (matte-cache audit P1) --
  //
  // A render pins every matte it gated on; prune/invalidate skip
  // pinned directories, so a concurrent precompute sweep cannot
  // delete a matte between the export gate and the last frame
  // (the provider would decode nil and the frame would silently
  // fall back to live/unmasked). Refcounted by directory name;
  // unpin re-runs prune so a deferred eviction still happens.
  private static let pinsLock = NSLock()
  private static var pinnedDirectories: [String: Int] = [:]

  private static func pinnedDirectoryNames() -> Set<String> {
    pinsLock.lock()
    defer { pinsLock.unlock() }
    return Set(pinnedDirectories.keys)
  }

  /// Pin a take's complete cache. False when no valid cache
  /// exists to pin (evicted/corrupt since the gate checked).
  static func pin(takeUri: String, takeId: String, fps: Double, quality: String, maskShortEdge: Double = Double(PersonMaskEngine.maskShortEdge)) -> Bool {
    let recipe = recipe(fps: fps, quality: quality, maskShortEdge: maskShortEdge)
    let url = PersonMaskEngineSupport.resolveURL(takeUri)
    // Full matte first, shed as fallback — the same preference
    // provider() serves, so the lease covers the directory
    // actually read. Low Power may have flipped between the
    // export gate's prepare and this pin; pinning the matte
    // that exists beats failing the lease.
    var directory: URL?
    for candidate in recipe.lowPowerShed
      ? [recipe.shedAlternate, recipe] : [recipe, recipe.shedAlternate]
    {
      if let dir = self.directory(for: url, takeId: takeId, recipe: candidate),
        readIndex(directory: dir) != nil
      {
        directory = dir
        break
      }
    }
    guard let directory else { return false }
    pinsLock.lock()
    // Bounded registry: a pin leak must not grow this dictionary
    // (and block pruning) without limit. 64 concurrent pinned
    // mattes is far past any real render's clip count.
    if pinnedDirectories[directory.lastPathComponent] == nil,
      pinnedDirectories.count >= 64
    {
      pinsLock.unlock()
      return false
    }
    pinnedDirectories[directory.lastPathComponent, default: 0] += 1
    pinsLock.unlock()
    stampUsed(directory: directory)
    return true
  }

  static func unpin(takeUri: String, takeId: String, fps: Double, quality: String, maskShortEdge: Double = Double(PersonMaskEngine.maskShortEdge)) {
    let recipe = recipe(fps: fps, quality: quality, maskShortEdge: maskShortEdge)
    let url = PersonMaskEngineSupport.resolveURL(takeUri)
    // Decrement whichever shed variant is actually pinned (pin
    // may have chosen the alternate; Low Power may have flipped
    // since). One unpin releases one pin.
    let names = (recipe.lowPowerShed
      ? [recipe.shedAlternate, recipe] : [recipe, recipe.shedAlternate]
    ).compactMap {
      self.directory(for: url, takeId: takeId, recipe: $0)?.lastPathComponent
    }
    pinsLock.lock()
    for name in names {
      if let count = pinnedDirectories[name] {
        if count <= 1 { pinnedDirectories.removeValue(forKey: name) }
        else { pinnedDirectories[name] = count - 1 }
        break
      }
    }
    pinsLock.unlock()
    // Deferred eviction: whatever prune skipped while pinned
    // gets its chance now (still skips in-flight/provider dirs).
    pruneCache()
  }

  /// Delete every cached mask sequence for a take id (take/project
  /// deletion). Pinned directories survive until unpin+prune.
  /// Returns directories removed.
  @discardableResult
  static func invalidate(takeId: String) -> Int {
    cancel(takeId: takeId)
    let clean = sanitizedTakeId(takeId)
    guard !clean.isEmpty, let root = cacheRoot(),
      let entries = try? FileManager.default.contentsOfDirectory(
        at: root, includingPropertiesForKeys: nil)
    else { return 0 }
    // Drop live providers FIRST: a frame already holding one
    // decodes through the exception guard and degrades to
    // unmasked, but no NEW frame should fetch a provider whose
    // mask.mov is about to be deleted under it.
    invalidateProviders(takeId: takeId)
    let pinned = pinnedDirectoryNames()
    var removed = 0
    for entry in entries {
      // "<takeId>--<16-hex hash>" exactly: a bare prefix match
      // let take "x" delete take "x--y"'s cache too.
      let name = entry.lastPathComponent
      guard name.hasPrefix(clean + "--") else { continue }
      let suffix = name.dropFirst(clean.count + 2)
      guard suffix.count == 16, suffix.allSatisfy({ $0.isHexDigit }) else { continue }
      if pinned.contains(name) { continue }
      if (try? FileManager.default.removeItem(at: entry)) != nil { removed += 1 }
    }
    return removed
  }

  /// Status JSON: {"status":"ready"|"preparing"|"missing", ...}.
  static func statusJSON(takeUri: String, takeId: String = "", fps: Double, quality: String, maskShortEdge: Double = Double(PersonMaskEngine.maskShortEdge)) -> String {
    statusJSON(
      recipe: recipe(fps: fps, quality: quality, maskShortEdge: maskShortEdge),
      url: PersonMaskEngineSupport.resolveURL(takeUri), takeId: takeId)
  }

  /// Status for an already-derived recipe. prepare() reports
  /// through this with its snapshotted recipe: re-deriving at
  /// return time would read a Low Power flip during the bake
  /// as "missing" for the matte that just landed.
  private static func statusJSON(recipe: Recipe, url: URL, takeId: String) -> String {
    guard cacheKey(for: url, takeId: takeId, recipe: recipe) != nil
    else {
      return personMaskJSONString(["status": "missing"])
    }
    // A shed (Low Power) request is satisfied by the full cache
    // when one exists — no reason to bake a lesser matte. The
    // reverse is NOT ready: a full request with only a shed
    // cache must read missing so prepare upgrades it (provider()
    // still serves the shed matte meanwhile, so preview never
    // waits on the upgrade).
    let readyCandidates = recipe.lowPowerShed
      ? [recipe.shedAlternate, recipe] : [recipe]
    for candidate in readyCandidates {
      guard let directory = self.directory(for: url, takeId: takeId, recipe: candidate),
        let index = readIndex(directory: directory)
      else { continue }
      // Ready transition: any failure recorded before this
      // matte landed (prep error, transient interim live
      // miss) is stale now — clear it so it cannot stick
      // as failureReason if the cache is missing again
      // later. Every prepare() success exit (cache hit,
      // waited/twin job, fresh bake) returns through this
      // branch; missing/preparing below deliberately do
      // not clear, so a real failure keeps surfacing
      // until a success.
      clearFailure(takeId: takeId)
      stampUsed(directory: directory)
      let videoURL = directory.appendingPathComponent("mask.mov")
      let bytes = (try? FileManager.default.attributesOfItem(atPath: videoURL.path))?[.size] as? NSNumber
      return personMaskJSONString([
        "status": "ready",
        "sampleCount": (index["sampleCount"] as? NSNumber)?.intValue ?? 0,
        "frameCount": (index["frameCount"] as? NSNumber)?.intValue ?? 0,
        "fps": recipe.fps,
        "bakedFps": (index["bakedFps"] as? NSNumber)?.doubleValue ?? recipe.bakedFps,
        "quality": recipe.quality,
        "maskShortEdge": recipe.maskShortEdge,
        "segmentationSources": index["segmentationSources"] as? [String: Any] ?? [:],
        "width": (index["width"] as? NSNumber)?.intValue ?? 0,
        "height": (index["height"] as? NSNumber)?.intValue ?? 0,
        "durationSeconds": (index["durationSeconds"] as? NSNumber)?.doubleValue ?? 0,
        "cacheBytes": bytes?.int64Value ?? 0,
        "maskVideoUri": videoURL.absoluteString,
        "cached": true,
      ])
    }
    // In-flight under either shed variant (Low Power may have
    // flipped since the job was claimed).
    for candidate in [recipe, recipe.shedAlternate] {
      guard let candidateKey = cacheKey(for: url, takeId: takeId, recipe: candidate),
        let box = job(for: candidateKey)
      else { continue }
      return personMaskJSONString([
        "status": "preparing", "progress": box.progress, "stage": box.stage,
      ])
    }
    var missing: [String: Any] = ["status": "missing"]
    if let reason = lastFailure(takeId: takeId) { missing["failureReason"] = reason }
    return personMaskJSONString(missing)
  }

  // -- Preparation --

  /// Precompute (or return the cached) masks for a take. Resolves
  /// to the status JSON on success, nil on failure/cancellation/
  /// deferral — preparation never throws into the bridge. Cache
  /// hit is instant; duplicate calls wait on the in-flight job;
  /// different takes queue one at a time behind the gate.
  /// Progress stages: queued | segmenting | paused-thermal |
  /// stabilizing | baking | cached | done | cancelled | failed |
  /// deferred-low-power.
  static func prepare(
    takeUri: String,
    takeId: String = "",
    fps: Double,
    quality: String,
    maskShortEdge: Double = Double(PersonMaskEngine.maskShortEdge),
    deferInLowPower: Bool = false,
    progress: @escaping (Double, String) -> Void
  ) async -> String? {
    guard #available(iOS 15.0, *) else { return nil }
    let recipe = recipe(fps: fps, quality: quality, maskShortEdge: maskShortEdge)
    let url = PersonMaskEngineSupport.resolveURL(takeUri)
    guard let key = cacheKey(for: url, takeId: takeId, recipe: recipe),
      let directory = cacheDirectory(key: key, takeId: takeId, create: false)
    else {
      recordFailure(takeId: takeId, reason: "cache-key-or-directory")
      progress(0, "failed")
      return nil
    }
    // Cache hit: the exact recipe, or — under Low Power — the
    // full cache (never bake a shed matte over a full one). A
    // full request with only a shed cache falls through and
    // upgrades it; the shed directory stays for provider()
    // until the full bake lands.
    let hitCandidates = recipe.lowPowerShed
      ? [recipe.shedAlternate, recipe] : [recipe]
    for candidate in hitCandidates {
      guard let candidateDirectory = self.directory(
        for: url, takeId: takeId, recipe: candidate),
        let index = readIndex(directory: candidateDirectory)
      else { continue }
      // Verify the mask video itself, not just the manifest: a
      // truncated/corrupt mask.mov (crash, disk pressure, partial
      // restore) otherwise reports ready forever while every
      // frame decode fails into the live/unmasked fallback.
      // Duration mismatch -> delete + recompute below.
      let manifestDuration =
        (index["durationSeconds"] as? NSNumber)?.doubleValue ?? 0
      let maskAsset = AVURLAsset(
        url: candidateDirectory.appendingPathComponent("mask.mov"))
      let maskDuration = (try? await maskAsset.load(.duration))?.seconds ?? 0
      if maskDuration.isFinite, maskDuration > 0,
        abs(maskDuration - manifestDuration) <= 1.0
      {
        stampUsed(directory: candidateDirectory)
        // Mask is on disk: no negative-cache entry (recorded
        // under any takeId form while it was missing/preparing)
        // may keep provider() returning nil for it.
        clearProviderMisses()
        progress(1, "cached")
        return statusJSON(recipe: recipe, url: url, takeId: takeId)
      }
      try? FileManager.default.removeItem(
        at: candidateDirectory.appendingPathComponent("mask.mov"))
      try? FileManager.default.removeItem(
        at: candidateDirectory.appendingPathComponent("index.json"))
      invalidateProviders(takeId: takeId)
    }
    try? FileManager.default.createDirectory(
      at: directory, withIntermediateDirectories: true)
    if deferInLowPower && ProcessInfo.processInfo.isLowPowerModeEnabled {
      progress(0, "deferred-low-power")
      return nil
    }
    // Claim the job, or wait on the existing one (then re-check
    // the cache; a cancelled job lets us claim our own).
    var box: JobBox?
    var waitTicks = 0
    while box == nil {
      jobsLock.lock()
      if let existing = jobs[key] {
        jobsLock.unlock()
        progress(existing.progress, existing.stage)
        while job(for: key) != nil {
          progress(existing.progress, existing.stage)
          try? await Task.sleep(nanoseconds: 250_000_000)
          if Task.isCancelled { return nil }
          // Bounded wait (~10 min): a wedged job (thermal pause
          // that never clears) must not pin this task forever.
          waitTicks += 1
          if waitTicks > 2400 {
            recordFailure(takeId: takeId, reason: "wait-timeout")
            progress(0, "failed")
            return nil
          }
        }
        if readIndex(directory: directory) != nil {
          // The job we waited on completed: same negative-cache
          // clear as the other prepare success exits.
          clearProviderMisses()
          progress(1, "cached")
          return statusJSON(recipe: recipe, url: url, takeId: takeId)
        }
        continue
      }
      // Bounded registry, matching the gate's waiter cap: past
      // 16 queued/running jobs, fail fast (unmasked fallback)
      // instead of pinning unbounded job state.
      guard jobs.count < 16 else {
        jobsLock.unlock()
        recordFailure(takeId: takeId, reason: "registry-full")
        progress(0, "failed")
        return nil
      }
      let created = JobBox(takeId: takeId, directoryName: directory.lastPathComponent)
      jobs[key] = created
      jobsLock.unlock()
      box = created
    }
    guard let box else { return nil }
    defer {
      jobsLock.lock()
      if jobs[key] === box { jobs.removeValue(forKey: key) }
      jobsLock.unlock()
    }
    progress(0, "queued")
    let acquired = await gate.acquire(id: box.id)
    guard acquired, !box.isCancelled, !Task.isCancelled else {
      if acquired { gate.release() }
      progress(0, "cancelled")
      return nil
    }
    // A twin job under the other shed variant may have landed
    // while this one queued on the gate: re-check the hit
    // candidates before paying for a second bake.
    for candidate in hitCandidates {
      if let candidateDirectory = self.directory(
        for: url, takeId: takeId, recipe: candidate),
        readIndex(directory: candidateDirectory) != nil
      {
        gate.release()
        clearProviderMisses()
        progress(1, "cached")
        return statusJSON(recipe: recipe, url: url, takeId: takeId)
      }
    }
    sweepCache(excluding: directory)
    let ok = await compute(
      url: url, takeId: takeId, directory: directory, recipe: recipe, box: box
    ) { value, stage in
      box.setProgress(value, stage: stage)
      progress(value, stage)
    }
    gate.release()
    guard ok else {
      if !box.isCancelled {
        recordFailure(
          takeId: takeId,
          reason: "compute-failed-at-\(box.stage)-\(Int(box.progress * 100))pct")
      }
      progress(box.progress, box.isCancelled ? "cancelled" : "failed")
      return nil
    }
    // compute() already invalidated live providers for the
    // take; clear the negative cache whole as well so a miss
    // recorded under a different takeId form cannot delay the
    // freshly baked mask reaching the compositor.
    clearProviderMisses()
    progress(1, "done")
    return statusJSON(recipe: recipe, url: url, takeId: takeId)
  }

  // -- Compute pipeline --

  private static func compute(
    url: URL,
    takeId: String,
    directory: URL,
    recipe: Recipe,
    box: JobBox,
    progress: (Double, String) -> Void
  ) async -> Bool {
    let asset = AVURLAsset(url: url)
    guard
      let duration = try? await asset.load(.duration),
      duration.seconds.isFinite, duration.seconds > 0,
      // A take is song-length. A corrupt container reporting
      // hours/days (or a giant natural size) must fail here —
      // downstream it becomes targetSamples / width*height
      // allocations and an OOM kill, not a graceful nil.
      // 900 s cap also bounds temp-blob disk + per-sample arrays
      // (13.5k samples at 15 fps); takes are song-length.
      duration.seconds <= 900,
      let track = (try? await asset.loadTracks(withMediaType: .video))?.first,
      let naturalSize = try? await track.load(.naturalSize),
      naturalSize.width.isFinite, naturalSize.height.isFinite,
      naturalSize.width > 0, naturalSize.height > 0,
      naturalSize.width <= 8192, naturalSize.height <= 8192
    else { return false }
    let durationSeconds = duration.seconds
    // Stored mask size in raw-source coordinates: short edge 540,
    // long edge >= 960 (cap 1280), aspect preserved, even dims
    // (HEVC-friendly).
    let naturalW = Double(naturalSize.width)
    let naturalH = Double(naturalSize.height)
    var scale = max(
      Double(recipe.maskShortEdge) / min(naturalW, naturalH),
      Double(recipe.maskLongEdge) / max(naturalW, naturalH))
    if max(naturalW, naturalH) * scale > Double(recipe.maskLongEdgeCap) {
      scale = Double(recipe.maskLongEdgeCap) / max(naturalW, naturalH)
    }
    func even(_ value: Double) -> Int { max(2, Int((value / 2).rounded()) * 2) }
    // Hard caps independent of the scale math above (extreme
    // aspect ratios): stored matte never exceeds the recipe's
    // long-edge cap on either axis.
    let width = min(recipe.maskLongEdgeCap, even(naturalW * scale))
    let height = min(recipe.maskLongEdgeCap, even(naturalH * scale))
    let flowWidth = max(2, width / 2)
    let flowHeight = max(2, height / 2)
    // Decode cap (the big jetsam lever): the reader used to hand
    // Vision full-resolution BGRA frames — a 2160×3840 take is
    // ~33 MB per frame before Vision's own working set, and the
    // instance mask was generated at that size too. Vision's
    // models internally work far below source resolution, so
    // decode is capped to a 720 short edge (1080 for the Max
    // tier, matching its stored matte), aspect preserved. If
    // the reader ignores the size keys the buffers stay
    // full-res and everything downstream still works — the cap
    // is an allocation bound, not a correctness assumption.
    let decodeShortCap = Double(min(1080, max(720, recipe.maskShortEdge)))
    let decodeScale = min(
      1,
      min(
        decodeShortCap / min(naturalW, naturalH),
        (decodeShortCap * 16 / 9) / max(naturalW, naturalH)))
    let decodeWidth = min(1920, even(naturalW * decodeScale))
    let decodeHeight = min(1920, even(naturalH * decodeScale))

    // Reader setup with fallback: the decode-cap size keys
    // (197b4d0) are a prime suspect for whole-take prep failure
    // (canAdd/startReading/short decode) while live preview
    // works. Retry once format-only before failing.
    var reader: AVAssetReader?
    var output: AVAssetReaderTrackOutput?
    let settingsAttempts: [[String: Any]] = [
      [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        AVVideoWidthKey: decodeWidth,
        AVVideoHeightKey: decodeHeight,
        kCVPixelBufferWidthKey as String: decodeWidth,
        kCVPixelBufferHeightKey as String: decodeHeight,
      ],
      [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA],
    ]
    for settings in settingsAttempts {
      var setupError: Error?
      var candidateReader: AVAssetReader?
      var candidateOutput: AVAssetReaderTrackOutput?
      let setupException = personMaskAvTry {
        do {
          let createdReader = try AVAssetReader(asset: asset)
          let createdOutput = AVAssetReaderTrackOutput(
            track: track, outputSettings: settings)
          createdOutput.alwaysCopiesSampleData = false
          guard createdReader.canAdd(createdOutput) else {
            throw NSError(domain: "MVMTPersonMask", code: 1, userInfo: nil)
          }
          createdReader.add(createdOutput)
          candidateReader = createdReader
          candidateOutput = createdOutput
        } catch {
          setupError = error
        }
      }
      guard setupException == nil, setupError == nil,
        let candidateReader, let candidateOutput
      else { continue }
      var started = false
      let startException = personMaskAvTry {
        started = candidateReader.startReading()
      }
      if startException == nil, started {
        reader = candidateReader
        output = candidateOutput
        break
      }
      NSLog(
        "[MVMT] mask reader start failed, retrying format-only: %@",
        candidateReader.error?.localizedDescription ?? "unknown")
    }
    guard let reader, let output else {
      recordFailure(takeId: takeId, reason: "reader-setup-or-start")
      return false
    }
    defer { _ = personMaskAvTry { reader.cancelReading() } }

    // Temp work files inside the cache dir; index.json last.
    let rawBlobURL = directory.appendingPathComponent("raw.blob.tmp")
    let fwdBlobURL = directory.appendingPathComponent("fwd.blob.tmp")
    let bwdBlobURL = directory.appendingPathComponent("bwd.blob.tmp")
    let fwdFlowURL = directory.appendingPathComponent("fwd.flow.tmp")
    let bwdFlowURL = directory.appendingPathComponent("bwd.flow.tmp")
    let maskTmpURL = directory.appendingPathComponent("mask.mov.tmp")
    let maskFinalURL = directory.appendingPathComponent("mask.mov")
    let indexTmpURL = directory.appendingPathComponent("index.json.tmp")
    let indexFinalURL = directory.appendingPathComponent("index.json")
    let tempURLs = [rawBlobURL, fwdBlobURL, bwdBlobURL, fwdFlowURL, bwdFlowURL, maskTmpURL, indexTmpURL]
    func cleanupTemps() {
      for temp in tempURLs { try? FileManager.default.removeItem(at: temp) }
    }
    cleanupTemps()
    guard
      let rawWriter = MaskBlobWriter(url: rawBlobURL),
      let fwdFlowWriter = MaskFlowWriter(url: fwdFlowURL),
      let bwdFlowWriter = MaskFlowWriter(url: bwdFlowURL)
    else { return false }

    // Semantic request, reused across samples (stateful: the
    // fast tier temporally smooths only when the same request
    // object sees the sequence). In "auto" this is the
    // verification/fallback tier, so it runs .accurate — it
    // only executes on empty, crowded (4-instance cap), or
    // instance-failed frames, plus every frame pre-iOS 17.
    let request = VNGeneratePersonSegmentationRequest()
    // Pin revision 1 (only revision that exists): a future SDK
    // default must not silently change mattes under a cache key.
    request.revision = VNGeneratePersonSegmentationRequestRevision1
    switch recipe.quality {
    case "fast": request.qualityLevel = .fast
    case "balanced": request.qualityLevel = .balanced
    default: request.qualityLevel = .accurate
    }
    request.outputPixelFormat = kCVPixelFormatType_OneComponent8
    /// Per-source sample counts for the index (which rung of
    /// the ladder actually produced this take's mattes).
    var segmentationSources: [String: Int] = [:]
    // No intermediate caching: per-sample CI temporaries must be
    // releasable at each autoreleasepool drain, not pinned in
    // the context cache for the whole take.
    let ciContext = CIContext(options: [
      .useSoftwareRenderer: false, .cacheIntermediates: false,
    ])
    // Per-job Vision lane: reused instance request + periodic-
    // verify state, touched only on this serial compute loop
    // (and every perform additionally holds
    // personMaskVisionLock), so reuse is thread-safe by
    // construction. The flow request cannot join the lane: its
    // targeted image is bound at init with no public setter,
    // so reusing it across buffer pairs would risk warping
    // against a stale target — it stays per-call (computeFlow).
    let lane = MaskVisionLane(
      verifyEverySamples: max(
        1, Int((recipe.fps * verifyIntervalSeconds).rounded())))
    // Pooled flow-resolution buffers: previous + current are
    // held simultaneously, the pool recycles the rest instead
    // of an IOSurface allocation per sample.
    let flowBufferPool = makeFlowBufferPool(
      width: flowWidth, height: flowHeight)
    let zeroMask = [UInt8](repeating: 0, count: width * height)
    let zeroFlow = [Int8](repeating: 0, count: flowWidth * flowHeight * 2)
    let targetSamples = max(1, Int((durationSeconds * recipe.fps).rounded()))

    // Pass 1: segment + flow on a uniform sample grid (sample i
    // at take-local time i/fps; baked frame k at k/bakedFps).
    var areas: [Double] = []
    /// Per-sample: segmentation failed and the previous mask was
    /// held (fabricated area — dropout repair must replace it).
    var heldFlags: [Bool] = []
    /// Per-interval (sample i -> i+1) flow validity + mean
    /// forward-backward error. A failed flow used to be stored
    /// as zeros, indistinguishable from a static shot, so the
    /// EMA ghosted at still-alpha and midpoints alpha-blended.
    var fwdFlowValid: [Bool] = []
    var bwdFlowValid: [Bool] = []
    var intervalFbError: [Double] = []
    /// Measured sample-phase offset (actual pts - nominal grid),
    /// averaged over single-slot emits; provider subtracts it.
    var phaseSum = 0.0
    var phaseCount = 0
    var sampleCount = 0
    var previousRaw: [UInt8]?
    var previousAuthoritativeEmpty = false
    var previousHeld = false
    var previousFlowBuffer: CVPixelBuffer?
    /// Previous source frame whose flow-resolution downscale
    /// is deferred (lazy flow prep, below): set instead of
    /// previousFlowBuffer when the interval that produced it
    /// skipped flow, materialized only if the next interval
    /// actually computes flow. At most one of the two is set;
    /// both nil = shed, or that frame's downscale already
    /// attempted and failed.
    var previousFlowSource: CVPixelBuffer?
    /// Cumulative seconds spent in thermal pause this bake
    /// (see thermalPauseCapSeconds): bounded, never a freeze.
    var thermalWaitedSeconds = 0.0
    var lastProgressAt = Date.distantPast
    func report(_ value: Double, _ stage: String, force: Bool = false) {
      let now = Date()
      if force || now.timeIntervalSince(lastProgressAt) >= 0.25 {
        lastProgressAt = now
        progress(min(1, max(0, value)), stage)
      }
    }
    report(0, "segmenting", force: true)

    // copyNextSampleBuffer is validate-and-throw territory once
    // the reader has failed/cancelled under us (disk pressure,
    // corrupt tail): a raise must end the pass as a short take
    // (held/padded or failed below), never abort the process.
    while true {
      var nextBuffer: CMSampleBuffer?
      let copyException = personMaskAvTry {
        nextBuffer = output.copyNextSampleBuffer()
      }
      guard copyException == nil, let sampleBuffer = nextBuffer else { break }
      if box.isCancelled || Task.isCancelled {
        cleanupTemps()
        return false
      }
      // Thermal pause: precompute is the most expensive thing the
      // app does; cool down rather than cook the phone. Bounded
      // by thermalPauseCapSeconds (cumulative across episodes):
      // past the cap the bake FAILS to the live fallback rather
      // than freezing unbounded holding the one-at-a-time gate,
      // and rather than shedding work mid-bake under the full
      // recipe key (a subset matte posing as the full recipe).
      // A later prepare re-bakes once the phone has cooled.
      if ProcessInfo.processInfo.thermalState == .serious
        || ProcessInfo.processInfo.thermalState == .critical
      {
        report(Double(sampleCount) / Double(max(1, targetSamples)) * 0.55,
               "paused-thermal", force: true)
        while ProcessInfo.processInfo.thermalState == .serious
          || ProcessInfo.processInfo.thermalState == .critical
        {
          if box.isCancelled || Task.isCancelled {
            cleanupTemps()
            return false
          }
          if thermalWaitedSeconds >= thermalPauseCapSeconds {
            cleanupTemps()
            return false
          }
          try? await Task.sleep(nanoseconds: 2_000_000_000)
          thermalWaitedSeconds += 2
        }
        report(Double(sampleCount) / Double(max(1, targetSamples)) * 0.55,
               "segmenting", force: true)
      }
      let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer).seconds
      guard pts.isFinite else { continue }
      // A corrupt/huge finite PTS must not mint unbounded due
      // slots (duplicate blob writes + array growth -> disk fill /
      // jetsam while holding the mask gate). Past the take's end
      // (+ slack) the pass is done; due is capped below too.
      if pts > durationSeconds + 1.0 { break }
      let nextTarget = Double(sampleCount) / recipe.fps
      if pts < nextTarget - 0.001 { continue }
      guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { continue }
      // Slots due at or before this frame (usually 1; >1 after a
      // decode gap — duplicates with zero flow, never a time shift).
      var due = 0
      let maxDue = max(1, targetSamples - sampleCount)
      while due < maxDue,
        Double(sampleCount + due) / recipe.fps <= pts + 0.001 { due += 1 }
      due = max(1, due)
      // Per-sample autoreleasepool (memory audit): Vision/CI
      // temporaries from one sample must not accumulate across a
      // long take's decode loop — the async task's pool drains
      // far too rarely. Results are value bytes, safe to escape.
      // Adaptive shedding in Low Power Mode: no crowd-verify
      // rung and no optical flow. Empty-frame semantic
      // verification is NEVER shed (recipe v6): a shed empty
      // baked authoritative-empty is exactly the poisoned
      // matte this recipe exists to kill.
      // Invalid flow already degrades to no-flow EMA alpha +
      // alpha-blend midpoints, so the matte stays usable; the
      // alternative is jetsam/thermal death mid-take. The shed
      // decision is the recipe's snapshot (folded into the
      // cache key), held for the whole job — not re-read per
      // sample, so a mid-job flip cannot bake a half-shed
      // matte under either key.
      let shedWork = recipe.lowPowerShed
      let segmented = autoreleasepool {
        segmentFrame(
          pixelBuffer: pixelBuffer, request: request, quality: recipe.quality,
          ciContext: ciContext, width: width, height: height,
          shedCrowdVerify: shedWork, lane: lane)
      }
      if let segmented {
        segmentationSources[segmented.source, default: 0] += 1
      }
      let raw = segmented?.bytes ?? previousRaw ?? zeroMask
      let rawHeld = segmented == nil
      var forwardFlow = zeroFlow
      var backwardFlow = zeroFlow
      var forwardValid = false
      var backwardValid = false
      // Flow skip: zero flow, marked VALID (identity warp,
      // still-alpha EMA, midpoint = blend of near-identical
      // masks) when the interval cannot move the matte —
      // both sides authoritative-empty, or the mask itself is
      // near-static (sampled diff <= flowSkipStaticDiff; a
      // panning camera over a frame-static person is exactly
      // this, and background flow would warp the mask wrongly).
      // Never on held/fabricated samples or decode-gap slots:
      // those keep invalid flow so cut/dropout logic sees the
      // gap.
      let currentEmpty = segmented?.authoritativeEmpty ?? false
      let skipFlow = !shedWork && sampleCount > 0 && due == 1
        && !rawHeld && !previousHeld
        && ((previousAuthoritativeEmpty && currentEmpty)
          || (previousRaw.map {
            sampledMeanAbsDiff($0, raw) <= flowSkipStaticDiff
          } ?? false))
      // Lazy flow downscale: the skip decision needs only the
      // raw masks, so the CI downscale render (previously paid
      // on EVERY sample, skipped intervals included, because
      // the next interval might need this frame as its flow
      // source) now runs only for an interval that actually
      // computes flow. A skipped/first frame is retained as
      // the pending source (one decode-capped frame, bounded)
      // and downscaled at the next flow interval if one comes;
      // a run of skipped intervals never renders at all.
      // Outcomes are unchanged, failure propagation included:
      // a frame whose downscale fails invalidates exactly the
      // attempted intervals touching it — materializing it one
      // interval later discovers the same failure at the first
      // interval that would have read it, and a failed frame
      // is never retained for a retry the old code (which set
      // previousFlowBuffer = nil) would not have made.
      var nextFlowBuffer: CVPixelBuffer?
      var nextFlowSource: CVPixelBuffer?
      if skipFlow {
        forwardValid = true
        backwardValid = true
        nextFlowSource = pixelBuffer
      } else if shedWork {
        // Shed: no flow, nothing retained for a later interval.
      } else if sampleCount == 0 {
        nextFlowSource = pixelBuffer
      } else {
        let previousBuffer = previousFlowBuffer
          ?? previousFlowSource.flatMap { source in
            autoreleasepool {
              downscaleBuffer(
                source, width: flowWidth, height: flowHeight,
                ciContext: ciContext, pool: flowBufferPool)
            }
          }
        if let previousBuffer {
          let flowBuffer = autoreleasepool {
            downscaleBuffer(
              pixelBuffer, width: flowWidth, height: flowHeight,
              ciContext: ciContext, pool: flowBufferPool)
          }
          if let flowBuffer {
            nextFlowBuffer = flowBuffer
            if let flow = autoreleasepool(invoking: { computeFlow(
              from: previousBuffer, to: flowBuffer,
              flowWidth: flowWidth, flowHeight: flowHeight,
              displacementScaleX: Double(width) / Double(flowWidth),
              displacementScaleY: Double(height) / Double(flowHeight)) })
            {
              forwardFlow = flow
              forwardValid = true
            }
            if let flow = autoreleasepool(invoking: { computeFlow(
              from: flowBuffer, to: previousBuffer,
              flowWidth: flowWidth, flowHeight: flowHeight,
              displacementScaleX: Double(width) / Double(flowWidth),
              displacementScaleY: Double(height) / Double(flowHeight)) })
            {
              backwardFlow = flow
              backwardValid = true
            }
          }
          // Current downscale attempted and failed: both next*
          // stay nil, so the next interval reads invalid flow —
          // identical to previousFlowBuffer = nil before.
        } else {
          // Previous frame unavailable (its downscale failed,
          // then or just now): this interval is invalid-flow,
          // and the current frame stays pending so the next
          // interval still gets its flow source, as it did
          // when the current buffer was produced up front.
          nextFlowSource = pixelBuffer
        }
      }
      let fbError = forwardValid && backwardValid
        ? meanFbError(
          forward: forwardFlow, backward: backwardFlow,
          flowWidth: flowWidth, flowHeight: flowHeight,
          width: width, height: height)
        : 0
      if due == 1 {
        // Phase of this sample vs its nominal grid time, capped
        // so one decode gap cannot drag the correction.
        let cap = 1.0 / recipe.fps
        phaseSum += min(cap, max(-cap, pts - Double(sampleCount) / recipe.fps))
        phaseCount += 1
      }
      let area = maskArea(raw)
      for slot in 0..<due {
        if sampleCount > 0 {
          let fwd = slot == 0 ? forwardFlow : zeroFlow
          let bwd = slot == 0 ? backwardFlow : zeroFlow
          guard fwdFlowWriter.append(fwd), bwdFlowWriter.append(bwd) else {
            cleanupTemps()
            return false
          }
          // Duplicate slots after a decode gap carry no measured
          // motion: invalid flow, not "static".
          fwdFlowValid.append(slot == 0 && forwardValid)
          bwdFlowValid.append(slot == 0 && backwardValid)
          intervalFbError.append(slot == 0 ? fbError : 0)
        }
        guard rawWriter.append(raw) != nil else {
          cleanupTemps()
          return false
        }
        areas.append(area)
        heldFlags.append(rawHeld)
        sampleCount += 1
      }
      previousRaw = raw
      previousAuthoritativeEmpty = currentEmpty
      previousHeld = rawHeld
      previousFlowBuffer = nextFlowBuffer
      previousFlowSource = nextFlowSource
      report(Double(sampleCount) / Double(max(1, targetSamples)) * 0.55, "segmenting")
      if sampleCount >= targetSamples && pts >= durationSeconds - 1.0 / recipe.fps {
        break
      }
    }
    // Pad a short tail (rounding/EOF) by holding the last mask;
    // a take that decoded less than half is a failure, not a
    // cache entry.
    guard sampleCount >= max(1, targetSamples / 2), let lastRaw = previousRaw else {
      cleanupTemps()
      return false
    }
    while sampleCount < targetSamples {
      guard fwdFlowWriter.append(zeroFlow), bwdFlowWriter.append(zeroFlow),
        rawWriter.append(lastRaw) != nil
      else {
        cleanupTemps()
        return false
      }
      areas.append(areas.last ?? 0)
      heldFlags.append(true)
      fwdFlowValid.append(false)
      bwdFlowValid.append(false)
      intervalFbError.append(0)
      sampleCount += 1
    }
    rawWriter.close()
    fwdFlowWriter.close()
    bwdFlowWriter.close()
    guard
      let rawReader = MaskBlobReader(
        url: rawBlobURL, offsets: rawWriter.offsets, lengths: rawWriter.lengths),
      let fwdFlowReader = MaskFlowReader(
        url: fwdFlowURL, recordBytes: flowWidth * flowHeight * 2),
      let bwdFlowReader = MaskFlowReader(
        url: bwdFlowURL, recordBytes: flowWidth * flowHeight * 2)
    else {
      cleanupTemps()
      return false
    }

    let dropouts = classifyDropouts(areas: areas, held: heldFlags)
    let samplePhaseSeconds: Double = {
      guard phaseCount > 0 else { return 0 }
      let cap = 0.5 / recipe.fps
      return min(cap, max(-cap, phaseSum / Double(phaseCount)))
    }()
    /// Intervals (i -> i+1) where either EMA direction reset:
    /// pass 3 bakes the post-cut side and the provider snaps.
    var cutIntervals = [Bool](repeating: false, count: max(0, sampleCount - 1))

    // Pass 2: stabilize. Forward + backward motion-compensated
    // EMA over repaired/median-filtered samples; median-combined
    // in pass 3, so directional EMA lag cancels.
    report(0.55, "stabilizing", force: true)
    guard
      let fwdWriter = MaskBlobWriter(url: fwdBlobURL),
      let bwdWriter = MaskBlobWriter(url: bwdBlobURL)
    else {
      cleanupTemps()
      return false
    }
    var fwdOffsets = [Int](repeating: 0, count: sampleCount)
    var fwdLengths = [Int](repeating: 0, count: sampleCount)
    var bwdOffsets = [Int](repeating: 0, count: sampleCount)
    var bwdLengths = [Int](repeating: 0, count: sampleCount)
    for direction in 0..<2 {
      var state: [UInt8]?
      var previousArea: Double?
      for step in 0..<sampleCount {
        if box.isCancelled || Task.isCancelled {
          cleanupTemps()
          return false
        }
        let i = direction == 0 ? step : sampleCount - 1 - step
        guard let median = repairedMedian(
          rawReader: rawReader, index: i, sampleCount: sampleCount, dropouts: dropouts)
        else {
          cleanupTemps()
          return false
        }
        // Interval this step crosses (nil at the first sample of
        // each direction) and its flow, validity included: an
        // invalid flow must not warp or smooth as if static.
        let interval: Int? = direction == 0
          ? (i > 0 ? i - 1 : nil)
          : (i < sampleCount - 1 ? i : nil)
        var flow: [Int8]?
        var flowValid = false
        if let interval {
          if direction == 0 {
            flowValid = interval < fwdFlowValid.count && fwdFlowValid[interval]
            flow = flowValid ? fwdFlowReader.record(interval) : nil
          } else {
            flowValid = interval < bwdFlowValid.count && bwdFlowValid[interval]
            flow = flowValid ? bwdFlowReader.record(interval) : nil
          }
          if flow == nil { flowValid = false }
        }
        let smoothed: [UInt8]
        if let state {
          // Cut detection against the WARPED history. Against
          // the raw previous state (pre-v4), fast dance alone
          // exceeded the threshold and reset the EMA exactly
          // when smoothing mattered, in flicker bursts. Areas
          // are dropout-effective so one dropout cannot reset
          // the EMA twice (in and back out).
          let warpedState = flowValid
            ? warpMask(
              state, flow: flow, scale: 1,
              width: width, height: height, flowWidth: flowWidth, flowHeight: flowHeight)
            : state
          let cut = isSceneCut(
            warpedMeanAbsDiff: meanAbsDiff(median, warpedState),
            prevArea: previousArea ?? dropouts.effectiveAreas[i],
            currArea: dropouts.effectiveAreas[i],
            meanFbErrorPx: interval.map {
              $0 < intervalFbError.count ? intervalFbError[$0] : 0
            } ?? 0,
            flowValid: flowValid)
          if cut {
            if let interval, interval < cutIntervals.count {
              cutIntervals[interval] = true
            }
            smoothed = median
          } else {
            smoothed = warpEMA(
              current: median, warpedState: warpedState, flow: flowValid ? flow : nil,
              width: width, height: height, flowWidth: flowWidth, flowHeight: flowHeight)
          }
        } else {
          smoothed = median
        }
        state = smoothed
        previousArea = dropouts.effectiveAreas[i]
        if direction == 0 {
          guard let placed = fwdWriter.append(smoothed) else {
            cleanupTemps()
            return false
          }
          fwdOffsets[i] = placed.offset
          fwdLengths[i] = placed.length
        } else {
          guard let placed = bwdWriter.append(smoothed) else {
            cleanupTemps()
            return false
          }
          bwdOffsets[i] = placed.offset
          bwdLengths[i] = placed.length
        }
        report(0.55 + 0.20 * Double(direction * sampleCount + step + 1)
          / Double(2 * sampleCount), "stabilizing")
      }
    }
    fwdWriter.close()
    bwdWriter.close()
    guard
      let fwdReader = MaskBlobReader(url: fwdBlobURL, offsets: fwdOffsets, lengths: fwdLengths),
      let bwdReader = MaskBlobReader(url: bwdBlobURL, offsets: bwdOffsets, lengths: bwdLengths)
    else {
      cleanupTemps()
      return false
    }

    // Pass 3: bake sample frames + flow-warped midpoints into an
    // HEVC mask video at 2x the sample rate.
    report(0.75, "baking", force: true)
    let bakedFps = recipe.bakedFps
    // ~0.11 bits/px/frame: at the old 0.055 the encoder starved
    // on fast motion and edge sharpness pumped at the 1 s
    // keyframe cadence (temporal crawl the EMA cannot fix).
    // Masks are mostly flat, so easy takes stay far under this.
    let bitrate = Int(min(Double(recipe.bitrateMax), max(Double(bitrateMin),
      Double(width * height) * bakedFps * bitrateFactor)))
    guard let writer = MaskVideoWriter(
      url: maskTmpURL, width: width, height: height, fps: bakedFps, bitrate: bitrate)
    else {
      cleanupTemps()
      return false
    }
    func stabilized(_ i: Int) -> [UInt8]? {
      guard let fwd = fwdReader.frame(i, expectedBytes: width * height),
        let bwd = bwdReader.frame(i, expectedBytes: width * height)
      else { return nil }
      // Median of forward EMA / backward EMA / current median
      // mask: a one-sided lag ghost loses to the other two
      // estimates instead of surviving at half strength (the
      // plain average's double edge). Falls back to the average
      // if the raw median cannot be re-read.
      guard let current = repairedMedian(
        rawReader: rawReader, index: i, sampleCount: sampleCount, dropouts: dropouts),
        current.count == fwd.count
      else { return averageMasks(fwd, bwd) }
      return combineMasks(forward: fwd, backward: bwd, current: current)
    }
    /// Baked frame indices that begin a post-cut shot; the
    /// provider snaps across these instead of dissolving.
    var cutFrames: [Int] = []
    var frameIndex = 0
    // Per-baked-frame matte coverage (mean alpha), stored in the
    // index for the no-person guard (masking critic P1-6): the
    // stage degrades to the unmasked frame when coverage is
    // sustained near-zero instead of erasing the performer.
    // Measured here, where the bytes already are — zero render-
    // thread cost, and a pure function of source time, so the
    // guard decision is identical in preview and export.
    var coverages: [Double] = []
    var current = stabilized(0)
    for i in 0..<sampleCount {
      if box.isCancelled || Task.isCancelled {
        cleanupTemps()
        return false
      }
      guard let mask = current else {
        cleanupTemps()
        return false
      }
      guard await writer.append(bytes: mask, frameIndex: frameIndex) else {
        cleanupTemps()
        return false
      }
      coverages.append(Self.sampledCoverage(mask))
      frameIndex += 1
      if i < sampleCount - 1 {
        guard let next = stabilized(i + 1) else {
          cleanupTemps()
          return false
        }
        current = next
        let midpoint: [UInt8]
        if i < cutIntervals.count, cutIntervals[i] {
          // Scene cut inside this interval: bake the post-cut
          // side, never a warped blend of two shots (a half-
          // strength ghost person for one baked frame, repeated
          // by the provider dissolve). The cut lands at most
          // half a sample early; the provider snaps across it.
          midpoint = next
          cutFrames.append(frameIndex)
        } else {
          let fwdFlow = i < fwdFlowValid.count && fwdFlowValid[i]
            ? fwdFlowReader.record(i) : nil
          let bwdFlow = i < bwdFlowValid.count && bwdFlowValid[i]
            ? bwdFlowReader.record(i) : nil
          let forwardWarp = warpMask(
            mask, flow: fwdFlow, scale: 0.5,
            width: width, height: height, flowWidth: flowWidth, flowHeight: flowHeight)
          let backwardWarp = warpMask(
            next, flow: bwdFlow, scale: 0.5,
            width: width, height: height, flowWidth: flowWidth, flowHeight: flowHeight)
          // Confidence-weighted bidirectional warp blend; a
          // missing flow side gets zero weight, both missing
          // degrades to a plain alpha blend.
          midpoint = midpointMask(
            forwardWarp: forwardWarp, backwardWarp: backwardWarp,
            forwardFlow: fwdFlow, backwardFlow: bwdFlow,
            width: width, height: height, flowWidth: flowWidth, flowHeight: flowHeight)
        }
        guard await writer.append(bytes: midpoint, frameIndex: frameIndex) else {
          cleanupTemps()
          return false
        }
        coverages.append(Self.sampledCoverage(midpoint))
        frameIndex += 1
      }
      report(0.75 + 0.25 * Double(i + 1) / Double(sampleCount), "baking")
    }
    guard await writer.finish() else {
      cleanupTemps()
      return false
    }
    // Mask video first, index last (index presence = complete).
    try? FileManager.default.removeItem(at: maskFinalURL)
    do {
      try FileManager.default.moveItem(at: maskTmpURL, to: maskFinalURL)
    } catch {
      cleanupTemps()
      return false
    }
    let index: [String: Any] = [
      "version": recipeVersion,
      "takeId": takeId,
      "width": width,
      "height": height,
      "sampleFps": recipe.fps,
      "bakedFps": bakedFps,
      "quality": recipe.quality,
      // Baked under Low Power shedding (diagnostics; the shed
      // flag itself lives in the cache directory key).
      "lowPowerShed": recipe.lowPowerShed,
      // Which ladder rung produced the samples (instance /
      // instance+crowd-semantic / semantic / empty-verified…).
      "segmentationSources": segmentationSources,
      "durationSeconds": durationSeconds,
      "sampleCount": sampleCount,
      "frameCount": frameIndex,
      // No-person guard input (see coverages above); absent in
      // older caches — the provider then measures decoded frames.
      "coverage": coverages.map { ($0 * 10000).rounded() / 10000 },
      // Baked frames beginning a post-cut shot (provider snaps
      // across them) + measured sampling phase (provider
      // subtracts it; ~0 for aligned 30/60fps capture).
      "cutFrames": cutFrames,
      "samplePhaseSeconds": samplePhaseSeconds,
      "startTimeSeconds": 0,
      "codec": writer.codecName,
    ]
    do {
      try personMaskJSONString(index).write(to: indexTmpURL, atomically: false, encoding: .utf8)
      try? FileManager.default.removeItem(at: indexFinalURL)
      try FileManager.default.moveItem(at: indexTmpURL, to: indexFinalURL)
    } catch {
      return false
    }
    cleanupTemps()
    invalidateProviders(takeId: takeId)
    return true
  }

  // -- Frame helpers --

  /// One segmented sample: stored-size grayscale bytes plus
  /// which ladder rung produced them (index diagnostics).
  /// `authoritativeEmpty` = this sample confidently has no
  /// person (semantic-verified empty, or a semantic matte
  /// with ~zero coverage — never an unverified instance
  /// empty) — the flow-skip and
  /// coverage logic key off it; a held/fabricated sample is
  /// never authoritative (caller sets that side).
  private struct SegmentedFrame {
    var bytes: [UInt8]
    var source: String
    var authoritativeEmpty: Bool = false
  }

  /// Per-job Vision lane (serial compute loop only; every
  /// perform also holds personMaskVisionLock). Holds the
  /// reused person-instance request — creating it per sample
  /// was pure allocation churn, and results are consumed
  /// (bytes extracted) before the next perform overwrites
  /// them — plus the periodic-verify state below. Stored as
  /// AnyObject because the request type is iOS 17+ and the
  /// lane itself must exist on older systems.
  private final class MaskVisionLane {
    var instanceRequest: AnyObject?
    /// Samples between crowd semantic re-verifications (~1 s).
    let verifyEverySamples: Int
    /// Consecutive crowd-cap samples in the current run, and
    /// samples since the last crowd verification. The FIRST
    /// crowd frame always verifies; a steady crowd re-verifies
    /// on the cadence, so a 5th person past the cap is caught
    /// within ~1 s instead of paying a semantic .accurate pass
    /// on every sample of a steady crowd. (Instance-EMPTY
    /// frames have no cadence: every one verifies, recipe v6 —
    /// an unverified empty baked as authoritative-empty is a
    /// poisoned matte, not a perf saving.)
    var crowdRun = 0
    var sinceCrowdVerify = 0
    /// Crowd verification added real area past the instance
    /// union (someone IS truncated at the cap): verify every
    /// crowd sample while the crowd persists.
    var crowdTruncated = false
    init(verifyEverySamples: Int) {
      self.verifyEverySamples = max(1, verifyEverySamples)
    }
    /// A normal 1-3 instance frame ends the crowd run.
    func resetRuns() {
      crowdRun = 0
      sinceCrowdVerify = 0
      crowdTruncated = false
    }
  }

  /// Vision on one raw frame → stored-size grayscale matte
  /// (white = person, the ONE matte format every source —
  /// instance or semantic — must emit before
  /// MaskEdgeRefiner). Nil only on total Vision/CI failure
  /// (caller holds the last mask + marks it held for dropout
  /// repair). An authoritative no-person frame returns a zero
  /// matte, NOT nil: holding the previous matte would ghost a
  /// performer who left, and the temporal pass + coverage
  /// guard already distinguish a one-sample dropout (repaired)
  /// from sustained absence (guard degrades to unmasked).
  ///
  /// Ladder for quality "auto" (docs/audits/ai-isolation-
  /// segmentation.md), all on-device:
  ///   iOS 17+  VNGeneratePersonInstanceMaskRequest, union of
  ///            ALL instances (multi-person; generateScaledMask-
  ///            ForImage at input resolution, not the low-res
  ///            generateMask). No qualityLevel exists on this
  ///            request — it is the HQ rung by construction.
  ///            • 1–3 instances → instance matte alone.
  ///            • 4 instances (the API cap; a 5th person may
  ///              be truncated) → max(instance, semantic
  ///              .accurate) so nobody is cut out of the union,
  ///              verified on the first crowd frame, then
  ///              periodically (MaskVisionLane) — every frame
  ///              only while truncation is proven.
  ///            • 0 instances (or an instance matte with ~zero
  ///              coverage) → semantic .accurate verifies EVERY
  ///              such frame, Low Power shed included: real
  ///              coverage wins (instance model missed),
  ///              semantic-empty is authoritative empty, and a
  ///              semantic FAILURE returns nil (held + dropout-
  ///              repaired from neighbours) — never a baked
  ///              unverified zero matte (recipe v6).
  ///            • throw/no result → semantic .accurate.
  ///   < iOS 17 semantic .accurate (request preconfigured).
  /// Explicit accurate/balanced/fast skip the instance rung
  /// and pin the semantic tier (live = fast, hq = accurate).
  private static func segmentFrame(
    pixelBuffer: CVPixelBuffer,
    request: VNGeneratePersonSegmentationRequest,
    quality: String,
    ciContext: CIContext,
    width: Int,
    height: Int,
    shedCrowdVerify: Bool = false,
    lane: MaskVisionLane
  ) -> SegmentedFrame? {
    func semantic() -> [UInt8]? {
      semanticMaskBytes(
        pixelBuffer: pixelBuffer, request: request,
        ciContext: ciContext, width: width, height: height)
    }
    /// Semantic verdict on an instance-empty sample. Runs on
    /// EVERY empty, shed or not (recipe v6): the periodic /
    /// Low-Power-shed cadence baked unverified zero mattes as
    /// authoritative-empty, poisoning the cache for every
    /// frame the instance rung happened to miss. Nil (semantic
    /// failure) = held sample: the caller holds the previous
    /// matte and dropout repair replaces it from neighbours —
    /// a fabricated zero must never enter the bake as data.
    func verifyEmpty() -> SegmentedFrame? {
      lane.crowdRun = 0
      lane.crowdTruncated = false
      guard let verified = semantic() else { return nil }
      if maskArea(verified) > 0.0005 {
        return SegmentedFrame(
          bytes: verified, source: "semantic-verify-empty")
      }
      return SegmentedFrame(
        bytes: [UInt8](repeating: 0, count: width * height),
        source: "empty-verified", authoritativeEmpty: true)
    }
    if quality == "auto", #available(iOS 17.0, *) {
      switch instanceMaskBytes(
        pixelBuffer: pixelBuffer, ciContext: ciContext,
        width: width, height: height, lane: lane)
      {
      case .mask(let bytes, let instanceCount):
        // Instances reported but the matte itself is ~zero:
        // an unverified empty wearing a mask's clothes. Same
        // semantic verdict as a 0-instance frame.
        if sampledCoverage(bytes) <= 0.0005 {
          return verifyEmpty()
        }
        if instanceCount >= 4 {
          lane.crowdRun += 1
          let verifyDue = lane.crowdTruncated || lane.crowdRun == 1
            || lane.sinceCrowdVerify >= lane.verifyEverySamples
          if !shedCrowdVerify, verifyDue, let verified = semantic() {
            lane.sinceCrowdVerify = 0
            let union = unionMasks(bytes, verified)
            // Proven truncation keeps per-sample verification;
            // a union that adds nothing returns to the cadence.
            lane.crowdTruncated =
              maskArea(union) > maskArea(bytes) + 0.0005
            return SegmentedFrame(
              bytes: union, source: "instance+crowd-semantic")
          }
          lane.sinceCrowdVerify += 1
          return SegmentedFrame(bytes: bytes, source: "instance-crowd")
        }
        lane.resetRuns()
        return SegmentedFrame(bytes: bytes, source: "instance")
      case .empty:
        return verifyEmpty()
      case .failed:
        // Next crowd frame verifies afresh: a failure breaks
        // the run evidence the cadence relies on.
        lane.crowdRun = 0
        break
      }
    }
    guard let bytes = semantic() else { return nil }
    return SegmentedFrame(
      bytes: bytes,
      source: quality == "auto" ? "semantic-accurate-fallback" : "semantic-\(quality)",
      authoritativeEmpty: sampledCoverage(bytes) <= 0.0005)
  }

  private enum InstanceOutcome {
    case mask([UInt8], instanceCount: Int)
    case empty
    case failed
  }

  /// Person-instance union matte for one frame (iOS 17+).
  /// The request is reused per job via the lane (serial loop +
  /// personMaskVisionLock; results are extracted to bytes
  /// before the next perform, so nothing reads a stale
  /// observation). Revision pinned once at creation.
  @available(iOS 17.0, *)
  private static func instanceMaskBytes(
    pixelBuffer: CVPixelBuffer,
    ciContext: CIContext,
    width: Int,
    height: Int,
    lane: MaskVisionLane
  ) -> InstanceOutcome {
    let request: VNGeneratePersonInstanceMaskRequest
    if let reused = lane.instanceRequest
      as? VNGeneratePersonInstanceMaskRequest
    {
      request = reused
    } else {
      request = VNGeneratePersonInstanceMaskRequest()
      request.revision = VNGeneratePersonInstanceMaskRequestRevision1
      lane.instanceRequest = request
    }
    let handler = VNImageRequestHandler(
      cvPixelBuffer: pixelBuffer, orientation: .up, options: [:])
    // Vision throws Swift errors for ordinary failures but can
    // RAISE NSExceptions on degenerate buffers — uncaught, that
    // is a process abort mid-precompute. Guard both spellings.
    guard personMaskVisionPerform(handler, request),
      let observation = request.results?.first
    else { return .failed }
    let instances = observation.allInstances
    if instances.isEmpty { return .empty }
    // High-resolution scaled mask for the union of every
    // instance (multi-person in one matte; per-person mattes
    // are a future feature, not a different format).
    var scaledMask: CVPixelBuffer?
    let generateException = personMaskAvTry {
      scaledMask = try? observation.generateScaledMaskForImage(
        forInstances: instances, from: handler)
    }
    guard generateException == nil, let maskBuffer = scaledMask,
      let bytes = maskBytes(
        pixelBuffer: maskBuffer, ciContext: ciContext,
        width: width, height: height)
    else { return .failed }
    return .mask(bytes, instanceCount: instances.count)
  }

  /// Semantic person matte for one frame via the reused,
  /// preconfigured request (quality/revision set by caller).
  private static func semanticMaskBytes(
    pixelBuffer: CVPixelBuffer,
    request: VNGeneratePersonSegmentationRequest,
    ciContext: CIContext,
    width: Int,
    height: Int
  ) -> [UInt8]? {
    let handler = VNImageRequestHandler(
      cvPixelBuffer: pixelBuffer, orientation: .up, options: [:])
    guard personMaskVisionPerform(handler, request),
      let observation = request.results?.first
    else { return nil }
    return maskBytes(
      pixelBuffer: observation.pixelBuffer, ciContext: ciContext,
      width: width, height: height)
  }

  /// Any Vision matte buffer → stored-size L8 bytes. The
  /// normalize kernel first collapses every convention
  /// (opaque gray rgb=v, premultiplied white, transparent-
  /// black alpha matte from generateScaledMaskForImage) to
  /// rgb=alpha, a=1 — without it an alpha-only matte would
  /// read as black and erase the subject.
  private static func maskBytes(
    pixelBuffer: CVPixelBuffer,
    ciContext: CIContext,
    width: Int,
    height: Int
  ) -> [UInt8]? {
    guard width > 0, height > 0, width <= 1920, height <= 1920 else { return nil }
    let rawImage = CIImage(cvPixelBuffer: pixelBuffer)
    let extent = rawImage.extent
    guard extent.width.isFinite, extent.height.isFinite,
      extent.width > 0, extent.height > 0,
      extent.width <= 4096, extent.height <= 4096
    else { return nil }
    let maskImage = MaskEdgeKernels.normalizeMask?.apply(
      extent: extent, roiCallback: { _, rect in rect }, arguments: [rawImage]
    )?.cropped(to: extent) ?? rawImage
    let scaled = maskImage.transformed(
      by: CGAffineTransform(
        scaleX: CGFloat(width) / extent.width,
        y: CGFloat(height) / extent.height
      )
    )
    // createCGImage can raise on a pathological graph/extent;
    // a raise reads as a failed sample (held + repaired), the
    // same as a nil image.
    var created: CGImage?
    let createException = personMaskAvTry {
      created = ciContext.createCGImage(
        scaled,
        from: CGRect(x: 0, y: 0, width: width, height: height),
        format: .L8,
        colorSpace: CGColorSpaceCreateDeviceGray())
    }
    guard createException == nil, let gray = created,
      let data = gray.dataProvider?.data as Data?
    else { return nil }
    let bytesPerRow = gray.bytesPerRow
    guard bytesPerRow >= width, data.count >= bytesPerRow * height else { return nil }
    var bytes = [UInt8](repeating: 0, count: width * height)
    data.withUnsafeBytes { (rawBuffer: UnsafeRawBufferPointer) in
      guard let base = rawBuffer.baseAddress else { return }
      bytes.withUnsafeMutableBytes { destination in
        guard let destinationBase = destination.baseAddress else { return }
        for row in 0..<height {
          destinationBase.advanced(by: row * width)
            .copyMemory(from: base.advanced(by: row * bytesPerRow), byteCount: width)
        }
      }
    }
    return bytes
  }

  /// Per-pixel max of two same-size mattes (crowd union).
  private static func unionMasks(_ a: [UInt8], _ b: [UInt8]) -> [UInt8] {
    guard a.count == b.count else { return a }
    var out = [UInt8](repeating: 0, count: a.count)
    for i in 0..<a.count { out[i] = max(a[i], b[i]) }
    return out
  }

  /// Pool for flow-resolution downscale buffers (one per job).
  /// Minimum count 2 = previous + current held at once; the
  /// pool grows past that only while buffers are retained and
  /// recycles them on release. Nil on failure — downscaleBuffer
  /// falls back to a direct allocation.
  private static func makeFlowBufferPool(
    width: Int, height: Int
  ) -> CVPixelBufferPool? {
    guard width > 0, height > 0, width <= 1920, height <= 1920
    else { return nil }
    let poolAttributes: [String: Any] = [
      kCVPixelBufferPoolMinimumBufferCountKey as String: 2
    ]
    let bufferAttributes: [String: Any] = [
      kCVPixelBufferPixelFormatTypeKey as String:
        kCVPixelFormatType_32BGRA,
      kCVPixelBufferWidthKey as String: width,
      kCVPixelBufferHeightKey as String: height,
      kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any](),
    ]
    var pool: CVPixelBufferPool?
    let status = CVPixelBufferPoolCreate(
      nil, poolAttributes as CFDictionary,
      bufferAttributes as CFDictionary, &pool)
    guard status == kCVReturnSuccess else { return nil }
    return pool
  }

  private static func downscaleBuffer(
    _ pixelBuffer: CVPixelBuffer, width: Int, height: Int,
    ciContext: CIContext, pool: CVPixelBufferPool? = nil
  ) -> CVPixelBuffer? {
    guard width > 0, height > 0, width <= 1920, height <= 1920 else { return nil }
    var created: CVPixelBuffer?
    if let pool {
      // Pooled buffers are distinct while retained, so writing
      // the current frame can never overwrite the previous
      // frame the flow pair still reads.
      CVPixelBufferPoolCreatePixelBuffer(nil, pool, &created)
    }
    if created == nil {
      let attributes: [String: Any] = [
        kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any]()
      ]
      let status = CVPixelBufferCreate(
        nil, width, height, kCVPixelFormatType_32BGRA,
        attributes as CFDictionary, &created)
      guard status == kCVReturnSuccess else { return nil }
    }
    guard let buffer = created else { return nil }
    let image = CIImage(cvPixelBuffer: pixelBuffer)
    guard image.extent.width.isFinite, image.extent.height.isFinite,
      image.extent.width > 0, image.extent.height > 0
    else { return nil }
    let scaled = image.transformed(
      by: CGAffineTransform(
        scaleX: CGFloat(width) / image.extent.width,
        y: CGFloat(height) / image.extent.height)
    ).cropped(to: CGRect(x: 0, y: 0, width: width, height: height))
    let renderException = personMaskAvTry {
      ciContext.render(scaled, to: buffer)
    }
    guard renderException == nil else { return nil }
    return buffer
  }

  /// Optical flow from `source` to `target` at flow resolution,
  /// quantized to Int8 mask-pixel displacements (dx, dy pairs).
  /// Nil on any failure — callers fall back to alpha blending.
  /// The request is created per call on purpose: the targeted
  /// image is bound at init (VNTargetedImageRequest has no
  /// public setter), so a reused request could warp against a
  /// stale target once pooled buffers recycle. Only the
  /// instance/semantic requests join the per-job lane.
  private static func computeFlow(
    from source: CVPixelBuffer,
    to target: CVPixelBuffer,
    flowWidth: Int,
    flowHeight: Int,
    displacementScaleX: Double,
    displacementScaleY: Double
  ) -> [Int8]? {
    // Targeted = source frame, handler = target frame (see the
    // flow-direction note in the engine header).
    let request = VNGenerateOpticalFlowRequest(
      targetedCVPixelBuffer: source, options: [:])
    request.computationAccuracy = .medium
    // Default output is TwoComponent32Float; ask for half-float.
    request.outputPixelFormat = kCVPixelFormatType_TwoComponent16Half
    if #available(iOS 16.0, *) {
      // Revision 2 (ML model) separates subject motion from a
      // static background better than revision 1.
      request.revision = 2
    }
    let handler = VNImageRequestHandler(cvPixelBuffer: target, options: [:])
    guard personMaskVisionPerform(handler, request),
      let observation = request.results?.first
    else { return nil }
    let buffer = observation.pixelBuffer
    let bufferWidth = CVPixelBufferGetWidth(buffer)
    let bufferHeight = CVPixelBufferGetHeight(buffer)
    guard bufferWidth > 0, bufferHeight > 0,
      bufferWidth <= 4096, bufferHeight <= 4096,
      flowWidth > 0, flowHeight > 0,
      flowWidth <= 1024, flowHeight <= 1024,
      displacementScaleX.isFinite, displacementScaleY.isFinite,
      CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_TwoComponent16Half
    else { return nil }
    CVPixelBufferLockBaseAddress(buffer, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddress(buffer) else { return nil }
    let bytesPerRow = CVPixelBufferGetBytesPerRow(buffer)
    // TwoComponent16Half = 4 bytes/px; a short row stride would
    // read past the buffer in the sampling loop below.
    guard bytesPerRow >= bufferWidth * 4 else { return nil }
    var flow = [Int8](repeating: 0, count: flowWidth * flowHeight * 2)
    for y in 0..<flowHeight {
      let sourceY = min(bufferHeight - 1, y * bufferHeight / flowHeight)
      let row = base.advanced(by: sourceY * bytesPerRow)
        .assumingMemoryBound(to: Float16.self)
      for x in 0..<flowWidth {
        let sourceX = min(bufferWidth - 1, x * bufferWidth / flowWidth)
        let dx = Double(Float(row[sourceX * 2])) * displacementScaleX
        let dy = Double(Float(row[sourceX * 2 + 1])) * displacementScaleY
        let offset = (y * flowWidth + x) * 2
        // Vision flow can carry NaN/Inf on degenerate frames;
        // Int(NaN) / Int(Inf) TRAPS — clamp in Double first and
        // read non-finite as zero motion.
        flow[offset] = Int8(
          dx.isFinite ? min(127, max(-127, dx.rounded())) : 0)
        flow[offset + 1] = Int8(
          dy.isFinite ? min(127, max(-127, dy.rounded())) : 0)
      }
    }
    return flow
  }

  private static func maskArea(_ mask: [UInt8]) -> Double {
    guard !mask.isEmpty else { return 0 }
    var sum = 0
    for value in mask { sum += Int(value) }
    return Double(sum) / Double(mask.count * 255)
  }

  /// Matte coverage (mean alpha 0...1) sampled every 4th byte —
  /// the no-person guard only needs near-zero vs present, and
  /// stride sampling keeps bake/provider measurement cheap.
  /// Deterministic for identical bytes.
  static func sampledCoverage(_ mask: [UInt8]) -> Double {
    guard !mask.isEmpty else { return 0 }
    var sum = 0
    var count = 0
    var i = 0
    while i < mask.count {
      sum += Int(mask[i])
      count += 1
      i += 4
    }
    return Double(sum) / Double(count * 255)
  }

  /// Stride-4 sampled mean-abs diff (0...255) for the
  /// near-static flow skip: the decision only needs
  /// ~1.0-vs-clearly-moving, and a full pass over a
  /// 1080x1920 matte per sample would eat the saving.
  /// Mismatched/empty inputs read as maximally different
  /// (never skip on doubt).
  private static func sampledMeanAbsDiff(
    _ a: [UInt8], _ b: [UInt8]
  ) -> Double {
    guard a.count == b.count, !a.isEmpty else { return 255 }
    var sum = 0
    var count = 0
    var i = 0
    while i < a.count {
      sum += abs(Int(a[i]) - Int(b[i]))
      count += 1
      i += 4
    }
    return Double(sum) / Double(count)
  }

  private static func meanAbsDiff(_ a: [UInt8], _ b: [UInt8]) -> Double {
    guard a.count == b.count, !a.isEmpty else { return 255 }
    var sum = 0
    for i in 0..<a.count { sum += abs(Int(a[i]) - Int(b[i])) }
    return Double(sum) / Double(a.count)
  }

  /// Dropout classification for a whole take — mirrored in
  /// src/lib/maskTemporal.ts (classifyMaskDropouts). Reference
  /// area per side is the max of the two nearest samples, so a
  /// two-sample dropout still sees the person on both sides
  /// while a genuine entrance/exit/crouch (sustained on one
  /// side) is untouched. Held frames are always dropouts.
  struct DropoutInfo {
    var dropout: [Bool]
    var left: [Int]
    var right: [Int]
    var effectiveAreas: [Double]
  }

  private static func classifyDropouts(areas: [Double], held: [Bool]) -> DropoutInfo {
    let n = areas.count
    var dropout = [Bool](repeating: false, count: n)
    for i in 0..<n {
      if i < held.count, held[i] {
        dropout[i] = true
        continue
      }
      guard i > 0, i < n - 1 else { continue }
      let leftRef = max(areas[i - 1], i >= 2 ? areas[i - 2] : 0)
      let rightRef = max(areas[i + 1], i + 2 < n ? areas[i + 2] : 0)
      let floor = min(leftRef, rightRef)
      dropout[i] = floor > dropoutFloorArea && areas[i] < dropoutAreaRatio * floor
    }
    var left = [Int](repeating: -1, count: n)
    var right = [Int](repeating: -1, count: n)
    for i in 0..<n {
      var j = i - 1
      while j >= max(0, i - dropoutRepairReach) {
        if !dropout[j] { left[i] = j; break }
        j -= 1
      }
      j = i + 1
      while j <= min(n - 1, i + dropoutRepairReach) {
        if !dropout[j] { right[i] = j; break }
        j += 1
      }
    }
    let effectiveAreas = (0..<n).map { i -> Double in
      guard dropout[i] else { return areas[i] }
      let refs = [left[i], right[i]].filter { $0 >= 0 }
      guard !refs.isEmpty else { return areas[i] }
      return refs.reduce(0) { $0 + areas[$1] } / Double(refs.count)
    }
    return DropoutInfo(
      dropout: dropout, left: left, right: right, effectiveAreas: effectiveAreas)
  }

  /// Scene-cut decision — mirrored in maskTemporal.ts
  /// (isMaskSceneCut). `warpedMeanAbsDiff` is measured against
  /// the motion-compensated history, never the raw previous
  /// mask, so fast motion alone cannot reset the EMA.
  private static func isSceneCut(
    warpedMeanAbsDiff: Double, prevArea: Double, currArea: Double,
    meanFbErrorPx: Double, flowValid: Bool
  ) -> Bool {
    let diff = warpedMeanAbsDiff.isFinite ? warpedMeanAbsDiff : 255
    if diff > cutDiffThreshold { return true }
    let prev = max(0, prevArea)
    let curr = max(0, currArea)
    let jump = abs(curr - prev) / max(prev, curr, 1e-9)
    if diff > cutDiffWithAreaJump, jump > cutAreaJumpRatio, max(prev, curr) > 0.02 {
      return true
    }
    if flowValid, meanFbErrorPx > cutFbErrorPx,
      diff > cutDiffWithFlowInconsistency
    {
      return true
    }
    return false
  }

  /// Dropout repair + median-of-3 for sample `index`: a dropout
  /// sample is replaced by the average of its nearest healthy
  /// neighbours before the median, so bad frames never blink
  /// the performer out; dropout neighbours are excluded from
  /// the median window for the same reason.
  private static func repairedMedian(
    rawReader: MaskBlobReader, index: Int, sampleCount: Int, dropouts: DropoutInfo
  ) -> [UInt8]? {
    guard let current = rawReader.frame(index) else { return nil }
    var center = current
    if index < dropouts.dropout.count, dropouts.dropout[index] {
      let leftFrame = dropouts.left[index] >= 0
        ? rawReader.frame(dropouts.left[index]) : nil
      let rightFrame = dropouts.right[index] >= 0
        ? rawReader.frame(dropouts.right[index]) : nil
      switch (leftFrame, rightFrame) {
      case let (left?, right?) where left.count == current.count
        && right.count == current.count:
        center = averageMasks(left, right)
      case let (left?, _) where left.count == current.count:
        center = left
      case let (_, right?) where right.count == current.count:
        center = right
      default:
        break
      }
    }
    func windowFrame(_ j: Int) -> [UInt8]? {
      guard j >= 0, j < sampleCount else { return nil }
      if j < dropouts.dropout.count, dropouts.dropout[j] { return center }
      guard let frame = rawReader.frame(j), frame.count == current.count
      else { return nil }
      return frame
    }
    guard let previous = windowFrame(index - 1),
      let next = windowFrame(index + 1)
    else { return center }
    var out = [UInt8](repeating: 0, count: current.count)
    for i in 0..<current.count {
      let a = previous[i]
      let b = center[i]
      let c = next[i]
      out[i] = max(min(a, b), min(max(a, b), c))
    }
    return out
  }

  /// Median of forward EMA / backward EMA / current mask per
  /// pixel (combineBidirectional in maskTemporal.ts).
  private static func combineMasks(
    forward: [UInt8], backward: [UInt8], current: [UInt8]
  ) -> [UInt8] {
    guard forward.count == backward.count, forward.count == current.count
    else { return forward }
    var out = [UInt8](repeating: 0, count: forward.count)
    for i in 0..<forward.count {
      let a = forward[i]
      let b = backward[i]
      let c = current[i]
      out[i] = max(min(a, b), min(max(a, b), c))
    }
    return out
  }

  private static func averageMasks(_ a: [UInt8], _ b: [UInt8]) -> [UInt8] {
    guard a.count == b.count else { return a }
    var out = [UInt8](repeating: 0, count: a.count)
    for i in 0..<a.count {
      out[i] = UInt8((Int(a[i]) + Int(b[i]) + 1) / 2)
    }
    return out
  }

  /// Bilinear sample of a mask at fractional coordinates.
  private static func sampleMask(
    _ mask: [UInt8], width: Int, height: Int, x: Float, y: Float
  ) -> Float {
    guard width > 0, height > 0, mask.count >= width * height,
      x.isFinite, y.isFinite
    else { return 0 }
    let clampedX = min(Float(width - 1), max(0, x))
    let clampedY = min(Float(height - 1), max(0, y))
    let x0 = Int(clampedX)
    let y0 = Int(clampedY)
    let x1 = min(width - 1, x0 + 1)
    let y1 = min(height - 1, y0 + 1)
    let fx = clampedX - Float(x0)
    let fy = clampedY - Float(y0)
    let top = Float(mask[y0 * width + x0]) * (1 - fx) + Float(mask[y0 * width + x1]) * fx
    let bottom = Float(mask[y1 * width + x0]) * (1 - fx) + Float(mask[y1 * width + x1]) * fx
    return top * (1 - fy) + bottom * fy
  }

  /// Bilinear flow sample at a mask pixel. Nearest-cell sampling
  /// (pre-v4) made the warp and the EMA alpha jump in 2px blocks
  /// at flow-cell boundaries — visible as block crawl along
  /// motion edges even when the mask itself was stable.
  private static func flowAt(
    _ flow: [Int8], x: Int, y: Int,
    width: Int, height: Int, flowWidth: Int, flowHeight: Int
  ) -> (Float, Float) {
    guard flow.count >= flowWidth * flowHeight * 2, flowWidth > 0, flowHeight > 0
    else { return (0, 0) }
    let fx = min(
      Float(flowWidth - 1),
      max(0, (Float(x) + 0.5) * Float(flowWidth) / Float(max(1, width)) - 0.5))
    let fy = min(
      Float(flowHeight - 1),
      max(0, (Float(y) + 0.5) * Float(flowHeight) / Float(max(1, height)) - 0.5))
    let x0 = Int(fx)
    let y0 = Int(fy)
    let x1 = min(flowWidth - 1, x0 + 1)
    let y1 = min(flowHeight - 1, y0 + 1)
    let tx = fx - Float(x0)
    let ty = fy - Float(y0)
    func component(_ cx: Int, _ cy: Int, _ channel: Int) -> Float {
      Float(flow[(cy * flowWidth + cx) * 2 + channel])
    }
    func bilinear(_ channel: Int) -> Float {
      let top = component(x0, y0, channel) * (1 - tx) + component(x1, y0, channel) * tx
      let bottom = component(x0, y1, channel) * (1 - tx) + component(x1, y1, channel) * tx
      return top * (1 - ty) + bottom * ty
    }
    return (bilinear(0) * flowSign, bilinear(1) * flowSign * flowSignY)
  }

  /// Forward-backward consistency error (mask px) of the forward
  /// flow at a flow cell: |fwd(x) + bwd(x + fwd(x))|. Zero for a
  /// perfectly invertible field; large at occlusions and cuts.
  private static func fbErrorAt(
    forward: [Int8], backward: [Int8], cellX: Int, cellY: Int,
    flowWidth: Int, flowHeight: Int, width: Int, height: Int
  ) -> Float {
    guard flowWidth > 0, flowHeight > 0,
      cellX >= 0, cellX < flowWidth, cellY >= 0, cellY < flowHeight,
      forward.count >= flowWidth * flowHeight * 2,
      backward.count >= flowWidth * flowHeight * 2
    else { return 0 }
    let offset = (cellY * flowWidth + cellX) * 2
    let dx = Float(forward[offset])
    let dy = Float(forward[offset + 1])
    // Displacement in flow cells (flow is stored in mask px).
    let sampleX = min(
      flowWidth - 1,
      max(0, cellX + Int((dx * Float(flowWidth) / Float(max(1, width))).rounded())))
    let sampleY = min(
      flowHeight - 1,
      max(0, cellY + Int((dy * Float(flowHeight) / Float(max(1, height))).rounded())))
    let backOffset = (sampleY * flowWidth + sampleX) * 2
    let ex = dx + Float(backward[backOffset])
    let ey = dy + Float(backward[backOffset + 1])
    return (ex * ex + ey * ey).squareRoot()
  }

  /// Mean FB error over the flow grid (stride 2), for cut
  /// detection: garbage-everywhere flow is a cut signature.
  private static func meanFbError(
    forward: [Int8], backward: [Int8],
    flowWidth: Int, flowHeight: Int, width: Int, height: Int
  ) -> Double {
    guard flowWidth > 0, flowHeight > 0 else { return 0 }
    var sum = 0.0
    var count = 0
    var y = 0
    while y < flowHeight {
      var x = 0
      while x < flowWidth {
        sum += Double(fbErrorAt(
          forward: forward, backward: backward, cellX: x, cellY: y,
          flowWidth: flowWidth, flowHeight: flowHeight, width: width, height: height))
        count += 1
        x += 2
      }
      y += 2
    }
    return count > 0 ? sum / Double(count) : 0
  }

  /// Confidence in a flow warp from its FB error (maskTemporal.ts).
  private static func flowConfidence(_ fbErrorPx: Float) -> Float {
    1 / (1 + max(0, fbErrorPx) / 3)
  }

  /// Forward-warp weight in a midpoint (maskTemporal.ts
  /// midpointForwardWeight): sharpens toward the consistent
  /// warp where the two warps disagree.
  private static func midpointForwardWeight(
    fbErrorForward: Float, fbErrorBackward: Float, disagreement: Float
  ) -> Float {
    let confF = flowConfidence(fbErrorForward)
    let confB = flowConfidence(fbErrorBackward)
    let w = confF / (confF + confB)
    let d = min(1, max(0, disagreement))
    return min(0.95, max(0.05, 0.5 + (w - 0.5) * (1 + d)))
  }

  /// Confidence-weighted midpoint of the two directional warps.
  /// A missing flow side gets zero weight; both missing is the
  /// plain alpha-blend fallback.
  private static func midpointMask(
    forwardWarp: [UInt8], backwardWarp: [UInt8],
    forwardFlow: [Int8]?, backwardFlow: [Int8]?,
    width: Int, height: Int, flowWidth: Int, flowHeight: Int
  ) -> [UInt8] {
    guard width > 0, height > 0, flowWidth > 0, flowHeight > 0,
      forwardWarp.count == width * height,
      backwardWarp.count == width * height
    else { return forwardWarp }
    guard let forwardFlow, let backwardFlow else {
      if forwardFlow != nil { return forwardWarp }
      if backwardFlow != nil { return backwardWarp }
      return averageMasks(forwardWarp, backwardWarp)
    }
    // Per-cell FB error for both directions, computed once.
    var errF = [Float](repeating: 0, count: flowWidth * flowHeight)
    var errB = [Float](repeating: 0, count: flowWidth * flowHeight)
    for cy in 0..<flowHeight {
      for cx in 0..<flowWidth {
        errF[cy * flowWidth + cx] = fbErrorAt(
          forward: forwardFlow, backward: backwardFlow, cellX: cx, cellY: cy,
          flowWidth: flowWidth, flowHeight: flowHeight, width: width, height: height)
        errB[cy * flowWidth + cx] = fbErrorAt(
          forward: backwardFlow, backward: forwardFlow, cellX: cx, cellY: cy,
          flowWidth: flowWidth, flowHeight: flowHeight, width: width, height: height)
      }
    }
    var out = [UInt8](repeating: 0, count: forwardWarp.count)
    for y in 0..<height {
      let cy = min(flowHeight - 1, y * flowHeight / max(1, height))
      for x in 0..<width {
        let cx = min(flowWidth - 1, x * flowWidth / max(1, width))
        let index = y * width + x
        let f = Float(forwardWarp[index])
        let b = Float(backwardWarp[index])
        let w = midpointForwardWeight(
          fbErrorForward: errF[cy * flowWidth + cx],
          fbErrorBackward: errB[cy * flowWidth + cx],
          disagreement: abs(f - b) / 255)
        out[index] = UInt8(min(255, max(0, Int((w * f + (1 - w) * b).rounded()))))
      }
    }
    return out
  }

  /// Warp a mask along flow by `scale` (0.5 = midpoint):
  /// out(x) = mask(x - scale * flow(x)), bilinear.
  private static func warpMask(
    _ mask: [UInt8], flow: [Int8]?, scale: Float,
    width: Int, height: Int, flowWidth: Int, flowHeight: Int
  ) -> [UInt8] {
    guard width > 0, height > 0, mask.count == width * height,
      let flow, flow.count >= flowWidth * flowHeight * 2
    else { return mask }
    var out = [UInt8](repeating: 0, count: mask.count)
    for y in 0..<height {
      for x in 0..<width {
        let (dx, dy) = flowAt(
          flow, x: x, y: y, width: width, height: height,
          flowWidth: flowWidth, flowHeight: flowHeight)
        let value = sampleMask(
          mask, width: width, height: height,
          x: Float(x) - scale * dx, y: Float(y) - scale * dy)
        out[y * width + x] = UInt8(min(255, max(0, Int(value.rounded()))))
      }
    }
    return out
  }

  /// Motion-adaptive, confidence-weighted EMA alpha for one
  /// pixel (emaAlpha in maskTemporal.ts). Disagreement is
  /// measured after median-of-3, so a large value is a sustained
  /// change (occlusion reveal, hair whip), not boil.
  private static func emaAlpha(
    flowMagnitudePx: Float, flowValid: Bool, disagreement: Float
  ) -> Float {
    let base: Float
    if flowValid {
      let t = min(1, max(0, flowMagnitudePx) / 20)
      base = Float(emaAlphaStill)
        + Float(emaAlphaFast - emaAlphaStill) * (t * t * (3 - 2 * t))
    } else {
      // No warp to trust: lean on the current frame instead of
      // ghosting unwarped history at still-alpha.
      base = Float(emaAlphaNoFlow)
    }
    let d = min(1, max(0, disagreement))
    guard d > 0.45 else { return base }
    let t = min(1, (d - 0.45) / 0.4)
    return base + (Float(emaAlphaDisagree) - base) * (t * t * (3 - 2 * t))
  }

  /// Motion-compensated EMA over a pre-warped state (the caller
  /// warps once and reuses it for cut detection): blend with
  /// motion-adaptive, confidence-weighted alpha — still regions
  /// smooth hard, fast regions trust the current frame, and
  /// pixels where warped history strongly disagrees with the
  /// median-filtered current mask suppress the ghost.
  private static func warpEMA(
    current: [UInt8], warpedState: [UInt8], flow: [Int8]?,
    width: Int, height: Int, flowWidth: Int, flowHeight: Int
  ) -> [UInt8] {
    guard width > 0, height > 0, current.count == width * height,
      warpedState.count == width * height
    else { return current }
    var out = [UInt8](repeating: 0, count: current.count)
    let flowValid = flow != nil && (flow?.count ?? 0) >= flowWidth * flowHeight * 2
    for y in 0..<height {
      for x in 0..<width {
        let index = y * width + x
        var magnitude: Float = 0
        if flowValid, let flow {
          let (dx, dy) = flowAt(
            flow, x: x, y: y, width: width, height: height,
            flowWidth: flowWidth, flowHeight: flowHeight)
          magnitude = (dx * dx + dy * dy).squareRoot()
        }
        let disagreement = abs(Float(current[index]) - Float(warpedState[index])) / 255
        let alpha = emaAlpha(
          flowMagnitudePx: magnitude, flowValid: flowValid, disagreement: disagreement)
        let value = alpha * Float(current[index]) + (1 - alpha) * Float(warpedState[index])
        out[index] = UInt8(min(255, max(0, Int(value.rounded()))))
      }
    }
    return out
  }

  // -- Cache stats (diagnostics readout, QA P1-2) --

  /// Read-only measured cache totals for the diagnostics UI:
  /// entry count, valid-manifest count, total bytes. Never
  /// deletes (pruneCache would evict invalid entries even
  /// under the ceiling, so it must not double as a readout).
  static func cacheStats() -> String {
    guard let root = cacheRoot(),
      let entries = try? FileManager.default.contentsOfDirectory(
        at: root, includingPropertiesForKeys: nil)
    else {
      return personMaskJSONString(["entries": 0, "validEntries": 0, "totalBytes": 0])
    }
    var valid = 0
    var total = 0
    for entry in entries {
      autoreleasepool {
        if let enumerator = FileManager.default.enumerator(
          at: entry, includingPropertiesForKeys: [.fileSizeKey])
        {
          for case let file as URL in enumerator {
            total += (try? file.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
          }
        }
        if readIndex(directory: entry) != nil { valid += 1 }
      }
    }
    return personMaskJSONString([
      "entries": entries.count, "validEntries": valid, "totalBytes": total,
    ])
  }

  // -- Cache pruning --

  /// LRU-prune to `maxBytes`: stale-recipe/invalid entries first,
  /// then oldest last-used. In-flight, export-pinned,
  /// live-provider and `excluding` entries survive — the ceiling
  /// is soft rather than deleting a matte in use (mirror:
  /// planMatteEviction in src/lib/matteCache.ts).
  /// Returns a stats JSON string.
  @discardableResult
  static func pruneCache(maxBytes: Int = cacheCeilingBytes, excluding: URL? = nil) -> String {
    // Bridge-supplied ceiling clamped: negative would evict
    // everything evictable, huge is meaningless past the cap.
    let maxBytes = min(2_000_000_000, max(0, maxBytes))
    var removed = 0
    var freed = 0
    var remaining = 0
    guard let root = cacheRoot(),
      let entries = try? FileManager.default.contentsOfDirectory(
        at: root, includingPropertiesForKeys: [.contentModificationDateKey])
    else {
      return personMaskJSONString(["removed": 0, "bytesFreed": 0, "bytesRemaining": 0])
    }
    let protected = inFlightDirectoryNames()
      .union(pinnedDirectoryNames())
      .union(providerDirectoryNames())
    struct Entry { let url: URL; let bytes: Int; let modified: Date; let valid: Bool }
    var sized: [Entry] = []
    var total = 0
    for entry in entries {
      var bytes = 0
      if let enumerator = FileManager.default.enumerator(
        at: entry, includingPropertiesForKeys: [.fileSizeKey])
      {
        for case let file as URL in enumerator {
          bytes += (try? file.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
        }
      }
      let indexURL = entry.appendingPathComponent("index.json")
      let modified = (try? FileManager.default.attributesOfItem(
        atPath: indexURL.path))?[.modificationDate] as? Date
        ?? (try? entry.resourceValues(forKeys: [.contentModificationDateKey]))?
          .contentModificationDate
        ?? Date.distantPast
      sized.append(Entry(
        url: entry, bytes: bytes, modified: modified,
        valid: readIndex(directory: entry) != nil))
      total += bytes
    }
    let evictable = sized.sorted {
      if $0.valid != $1.valid { return !$0.valid }
      return $0.modified < $1.modified
    }
    for entry in evictable {
      if entry.valid && total <= maxBytes { break }
      if entry.url == excluding { continue }
      if protected.contains(entry.url.lastPathComponent) { continue }
      if (try? FileManager.default.removeItem(at: entry.url)) != nil {
        removed += 1
        freed += entry.bytes
        total -= entry.bytes
      }
    }
    remaining = total
    return personMaskJSONString([
      "removed": removed, "bytesFreed": freed, "bytesRemaining": remaining,
    ])
  }

  private static func sweepCache(excluding current: URL) {
    _ = pruneCache(excluding: current)
  }

  // -- Runtime providers --

  private static let providersLock = NSLock()
  private static var providers: [String: PersonMaskProvider] = [:]
  private static var providerOrder: [String] = []
  /// Short-TTL negative cache: a missing/preparing mask otherwise
  /// paid file-attribute + directory + index.json parse work on
  /// EVERY compositor frame (both transition sides). Cleared
  /// whenever preparation completes (clearProviderMisses, called
  /// on every prepare success exit) and by invalidateProviders.
  ///
  /// Pass-3 stale windows closed here:
  /// - A miss is keyed takeId|takeUri|recipe, but preparation
  ///   completes under whatever takeId/uri form JS passed it;
  ///   a prefix clear by that takeId left misses recorded under
  ///   a different (e.g. empty) takeId serving nil for up to the
  ///   TTL after the mask was ready. Clearing is now whole-cache:
  ///   at most ~65 entries, and the only cost is one disk
  ///   recheck per still-missing take on its next frame.
  /// - provider() checks the disk OUTSIDE the lock, so a miss
  ///   decided before completion could be RECORDED after the
  ///   completion clear, resurrecting the stale window.
  ///   providerMissGeneration bumps on every clear; a miss is
  ///   recorded only if the generation it was decided under is
  ///   still current.
  private static var providerMisses: [String: Date] = [:]
  private static var providerMissGeneration = 0

  /// Drop every negative-cache entry and invalidate any miss
  /// currently being decided outside the lock. Called when
  /// preparation completes (mask now on disk) — the next
  /// provider() call rechecks the disk immediately instead of
  /// waiting out the TTL.
  private static func clearProviderMisses() {
    providersLock.lock()
    providerMisses.removeAll()
    providerMissGeneration += 1
    providersLock.unlock()
  }

  private static func providerKey(takeUri: String, takeId: String, recipe: Recipe) -> String {
    "\(takeId)|\(takeUri)|\(recipe.keyPart)"
  }

  private static func providerDirectoryNames() -> Set<String> {
    providersLock.lock()
    defer { providersLock.unlock() }
    return Set(providers.values.map { $0.directoryName })
  }

  private static func invalidateProviders(takeId: String) {
    providersLock.lock()
    let keys = providers.keys.filter { $0.hasPrefix("\(takeId)|") }
    for key in keys { providers.removeValue(forKey: key) }
    providerOrder.removeAll { keys.contains($0) }
    // Whole negative cache, not just this takeId's prefix: a
    // miss recorded under another takeId form for the same take
    // must not outlive the invalidation (see providerMisses).
    providerMisses.removeAll()
    providerMissGeneration += 1
    providersLock.unlock()
  }

  /// Drop the live provider(s) for one take+uri after the
  /// compositor found the cached matte unusable (maskImage
  /// nil / decode failure / no-person coverage guard): the
  /// stage falls through to live segmentation instead of
  /// rendering silently unmasked behind a present-but-broken
  /// cache forever. A short provider-miss entry (the 1 s TTL
  /// in provider()) keeps the next frames on the live path
  /// without re-parsing the index + re-decoding the same
  /// broken matte every frame; after it expires provider()
  /// rechecks the disk, so a re-prepared matte is picked up
  /// (prepare completion also clears misses whole). The
  /// on-disk cache is untouched — re-prepare/prune own that.
  static func invalidateProvider(
    takeUri: String, takeId: String, fps: Double, quality: String,
    maskShortEdge: Double = Double(PersonMaskEngine.maskShortEdge)
  ) {
    let recipe = recipe(fps: fps, quality: quality, maskShortEdge: maskShortEdge)
    let key = providerKey(takeUri: takeUri, takeId: takeId, recipe: recipe)
    let prefix = "\(takeId)|\(takeUri)|"
    providersLock.lock()
    let keys = providers.keys.filter { $0.hasPrefix(prefix) }
    for stale in keys { providers.removeValue(forKey: stale) }
    providerOrder.removeAll { keys.contains($0) }
    if providerMisses.count > 64 { providerMisses.removeAll() }
    providerMisses[key] = Date()
    providersLock.unlock()
  }

  /// The cached-mask provider for a take+recipe, or nil when no
  /// complete cache exists (compositor renders unmasked).
  static func provider(
    takeUri: String, takeId: String = "", fps: Double, quality: String,
    maskShortEdge: Double = Double(PersonMaskEngine.maskShortEdge)
  ) -> PersonMaskProvider? {
    let recipe = recipe(fps: fps, quality: quality, maskShortEdge: maskShortEdge)
    let key = providerKey(takeUri: takeUri, takeId: takeId, recipe: recipe)
    providersLock.lock()
    if let cached = providers[key] {
      // LRU refresh: a provider read every frame must not be the
      // eviction candidate, and its directory's last-used stamp
      // must stay fresh (throttled — this runs per frame).
      providerOrder.removeAll { $0 == key }
      providerOrder.append(key)
      providersLock.unlock()
      if cached.shouldStampUsed() {
        if let root = cacheRoot() {
          stampUsed(
            directory: root.appendingPathComponent(
              cached.directoryName, isDirectory: true))
        }
      }
      return cached
    }
    if let missAt = providerMisses[key],
      Date().timeIntervalSince(missAt) < 1.0
    {
      providersLock.unlock()
      return nil
    }
    // Generation this disk check is decided under: if a prepare
    // completes (and clears) while the check runs unlocked, the
    // miss must not be recorded over the clear.
    let missGeneration = providerMissGeneration
    providersLock.unlock()
    let url = PersonMaskEngineSupport.resolveURL(takeUri)
    // Full matte first, shed as fallback: a Low Power flip
    // must not drop a baked matte to live segmentation, and a
    // shed bake must not shadow a full one. Registered under
    // the requested key, so per-frame calls stay on the
    // in-memory path; preview and export run this same
    // lookup, so they serve the same matte either way.
    var found: (directory: URL, provider: PersonMaskProvider)?
    for candidate in recipe.lowPowerShed
      ? [recipe.shedAlternate, recipe] : [recipe, recipe.shedAlternate]
    {
      if let dir = self.directory(for: url, takeId: takeId, recipe: candidate),
        let provider = PersonMaskProvider(directory: dir)
      {
        found = (dir, provider)
        break
      }
    }
    guard let (directory, created) = found else {
      providersLock.lock()
      if providerMissGeneration == missGeneration {
        if providerMisses.count > 64 { providerMisses.removeAll() }
        providerMisses[key] = Date()
      }
      providersLock.unlock()
      return nil
    }
    stampUsed(directory: directory)
    providersLock.lock()
    // Two render threads can miss + create concurrently; keep
    // the first registered provider so prune protection and
    // the frame cache stay singular per take+recipe.
    if let existing = providers[key] {
      providerOrder.removeAll { $0 == key }
      providerOrder.append(key)
      providersLock.unlock()
      return existing
    }
    providers[key] = created
    providerMisses.removeValue(forKey: key)
    providerOrder.removeAll { $0 == key }
    providerOrder.append(key)
    // 4 live providers max (two transition sides + clone +
    // spare): each pins a decoded-frame cache, so the provider
    // count multiplies the frame-cache budget below.
    while providerOrder.count > 4, let oldest = providerOrder.first {
      providerOrder.removeFirst()
      providers.removeValue(forKey: oldest)
    }
    providersLock.unlock()
    return created
  }

  /// Memory-warning purge (AdaptivePreviewQuality observer):
  /// drop every provider's decoded mask frames. Providers
  /// themselves stay registered — frames re-decode lazily from
  /// the on-disk mask video on next use.
  static func purgeProviderFrameCaches() {
    providersLock.lock()
    let live = Array(providers.values)
    providersLock.unlock()
    live.forEach { $0.purgeFrameCache() }
  }
}

// MARK: - Temp blob/flow storage (precompute only, deleted after)

/// Sequential LZ4-compressed L8 frames with an offset index.
/// LZ4 over zlib: these blobs are precompute-internal scratch
/// (raw/fwd/bwd .blob.tmp inside the cache dir), written and
/// read only by MaskBlobWriter/Reader within one compute()
/// call and deleted on every exit (cleanupTemps; leftovers
/// from a killed bake are wiped at the next compute() start
/// and again by the writer's init). Nothing persisted reads
/// them — the durable cache is mask.mov + index.json — so
/// the format needs no versioning and recipeVersion does not
/// move for this: old caches keep serving, and no old blob
/// can ever be read by new code. Decompressed bytes are
/// identical (lossless); LZ4 just trades a larger temp file
/// for much cheaper compress/decompress on flat mattes.
private final class MaskBlobWriter {
  private let handle: FileHandle
  private var offset = 0
  private(set) var offsets: [Int] = []
  private(set) var lengths: [Int] = []

  init?(url: URL) {
    try? FileManager.default.removeItem(at: url)
    guard FileManager.default.createFile(atPath: url.path, contents: nil),
      let handle = try? FileHandle(forWritingTo: url)
    else { return nil }
    self.handle = handle
  }

  @discardableResult
  func append(_ bytes: [UInt8]) -> (offset: Int, length: Int)? {
    // One matte frame, capped at the Max tier's pixel count; a
    // larger payload is a bug/corruption, not a frame to store.
    guard bytes.count <= 1920 * 1920 else { return nil }
    // Per-frame pool: NSData compression temporaries drain here
    // instead of accumulating across a long take's passes.
    let compressed = autoreleasepool {
      try? (Data(bytes) as NSData).compressed(using: .lz4)
    }
    guard let compressed else { return nil }
    do {
      try handle.write(contentsOf: compressed)
    } catch {
      return nil
    }
    let placed = (offset: offset, length: compressed.count)
    offsets.append(placed.offset)
    lengths.append(placed.length)
    offset += compressed.count
    return placed
  }

  func close() {
    try? handle.close()
  }
}

private final class MaskBlobReader {
  private let data: Data
  private let offsets: [Int]
  private let lengths: [Int]

  init?(url: URL, offsets: [Int], lengths: [Int]) {
    guard offsets.count == lengths.count,
      let data = try? Data(contentsOf: url, options: [.mappedIfSafe])
    else { return nil }
    self.data = data
    self.offsets = offsets
    self.lengths = lengths
  }

  func frame(_ index: Int, expectedBytes: Int? = nil) -> [UInt8]? {
    guard index >= 0, index < offsets.count else { return nil }
    let offset = offsets[index]
    let length = lengths[index]
    // Overflow-safe bounds (offset + length can trap on corrupt
    // index values before the comparison ever runs).
    guard offset >= 0, length > 0, offset <= data.count,
      length <= data.count - offset
    else { return nil }
    let decompressed = autoreleasepool {
      try? (data.subdata(in: offset..<(offset + length)) as NSData)
        .decompressed(using: .lz4)
    }
    guard let decompressed,
      // Decompression-bomb bound: one matte frame max.
      decompressed.count <= 1920 * 1920
    else { return nil }
    if let expectedBytes, decompressed.count != expectedBytes { return nil }
    return [UInt8](decompressed)
  }
}

/// Fixed-size Int8 flow records, sequential.
private final class MaskFlowWriter {
  private let handle: FileHandle

  init?(url: URL) {
    try? FileManager.default.removeItem(at: url)
    guard FileManager.default.createFile(atPath: url.path, contents: nil),
      let handle = try? FileHandle(forWritingTo: url)
    else { return nil }
    self.handle = handle
  }

  func append(_ flow: [Int8]) -> Bool {
    guard flow.count <= 1920 * 1920 else { return false }
    let data = Data(flow.map { UInt8(bitPattern: $0) })
    do {
      try handle.write(contentsOf: data)
      return true
    } catch {
      return false
    }
  }

  func close() {
    try? handle.close()
  }
}

private final class MaskFlowReader {
  private let data: Data
  private let recordBytes: Int

  init?(url: URL, recordBytes: Int) {
    guard recordBytes > 0, recordBytes <= 1920 * 1920,
      let data = try? Data(contentsOf: url, options: [.mappedIfSafe])
    else { return nil }
    self.data = data
    self.recordBytes = recordBytes
  }

  func record(_ index: Int) -> [Int8]? {
    // Index validated BEFORE the multiply: index * recordBytes
    // traps on overflow for a corrupt/huge index.
    guard index >= 0, index <= data.count / recordBytes else { return nil }
    let offset = index * recordBytes
    guard recordBytes <= data.count - offset else { return nil }
    return autoreleasepool {
      data.subdata(in: offset..<(offset + recordBytes))
        .map { Int8(bitPattern: $0) }
    }
  }
}

// MARK: - HEVC mask video writer

/// Writes the baked mask sequence as a grayscale HEVC .mov
/// (H.264 fallback where HEVC encode is unavailable). No frame
/// reordering and a 1 s keyframe interval keep scrub seeks exact
/// and cheap; the bitrate targets ~1-4 MB per 30 s take.
private final class MaskVideoWriter {
  let codecName: String
  private let writer: AVAssetWriter
  private let input: AVAssetWriterInput
  private let adaptor: AVAssetWriterInputPixelBufferAdaptor
  private let width: Int
  private let height: Int
  private let fps: Double

  init?(url: URL, width: Int, height: Int, fps: Double, bitrate: Int) {
    // Every AVFoundation call in this writer is validate-and-
    // THROW territory (the writer/input initialisers validate
    // settings, add/startWriting/startSession validate state):
    // a raise here previously aborted the whole app during mask
    // bake. All of it runs inside personMaskAvTry; any raise
    // reads as "writer unavailable" and preparation fails into
    // the unmasked fallback.
    guard width > 0, height > 0, width <= 1920, height <= 1920,
      fps.isFinite, fps > 0, fps <= 60,
      bitrate > 0, bitrate <= 32_000_000
    else { return nil }
    try? FileManager.default.removeItem(at: url)
    var createdWriter: AVAssetWriter?
    let writerException = personMaskAvTry {
      createdWriter = try? AVAssetWriter(outputURL: url, fileType: .mov)
    }
    guard writerException == nil, let writer = createdWriter else { return nil }
    func settings(codec: AVVideoCodecType) -> [String: Any] {
      [
        AVVideoCodecKey: codec,
        AVVideoWidthKey: width,
        AVVideoHeightKey: height,
        AVVideoCompressionPropertiesKey: [
          AVVideoAverageBitRateKey: bitrate,
          AVVideoMaxKeyFrameIntervalKey: max(1, Int(fps.rounded())),
          AVVideoAllowFrameReorderingKey: false,
        ],
      ]
    }
    var codec = AVVideoCodecType.hevc
    var outputSettings = settings(codec: codec)
    var canApply = false
    _ = personMaskAvTry {
      canApply = writer.canApply(outputSettings: outputSettings, forMediaType: .video)
    }
    if !canApply {
      codec = .h264
      outputSettings = settings(codec: codec)
      canApply = false
      _ = personMaskAvTry {
        canApply = writer.canApply(outputSettings: outputSettings, forMediaType: .video)
      }
      guard canApply else { return nil }
    }
    var createdInput: AVAssetWriterInput?
    var createdAdaptor: AVAssetWriterInputPixelBufferAdaptor?
    var started = false
    let setupException = personMaskAvTry {
      let input = AVAssetWriterInput(mediaType: .video, outputSettings: outputSettings)
      input.expectsMediaDataInRealTime = false
      let adaptor = AVAssetWriterInputPixelBufferAdaptor(
        assetWriterInput: input,
        sourcePixelBufferAttributes: [
          kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
          kCVPixelBufferWidthKey as String: width,
          kCVPixelBufferHeightKey as String: height,
        ])
      guard writer.canAdd(input) else { return }
      writer.add(input)
      guard writer.startWriting() else { return }
      writer.startSession(atSourceTime: .zero)
      createdInput = input
      createdAdaptor = adaptor
      started = true
    }
    guard setupException == nil, started,
      let input = createdInput, let adaptor = createdAdaptor
    else { return nil }
    self.writer = writer
    self.input = input
    self.adaptor = adaptor
    self.width = width
    self.height = height
    self.fps = fps
    self.codecName = codec == .hevc ? "hevc" : "h264"
  }

  func append(bytes: [UInt8], frameIndex: Int) async -> Bool {
    guard bytes.count == width * height,
      frameIndex >= 0, frameIndex <= 100_000
    else { return false }
    var pixelBuffer: CVPixelBuffer?
    if let pool = adaptor.pixelBufferPool {
      CVPixelBufferPoolCreatePixelBuffer(nil, pool, &pixelBuffer)
    }
    if pixelBuffer == nil {
      CVPixelBufferCreate(
        nil, width, height, kCVPixelFormatType_32BGRA, nil, &pixelBuffer)
    }
    guard let buffer = pixelBuffer else { return false }
    guard CVPixelBufferLockBaseAddress(buffer, []) == kCVReturnSuccess
    else { return false }
    // Lock held from here: EVERY exit must unlock. A nil base
    // address after a successful lock previously returned
    // without unlocking —
    // a leaked lock count on a pooled buffer, which then can
    // never be recycled cleanly (pass-3).
    guard let base = CVPixelBufferGetBaseAddress(buffer) else {
      CVPixelBufferUnlockBaseAddress(buffer, [])
      return false
    }
    let bytesPerRow = CVPixelBufferGetBytesPerRow(buffer)
    guard bytesPerRow >= width * 4,
      CVPixelBufferGetWidth(buffer) >= width,
      CVPixelBufferGetHeight(buffer) >= height
    else {
      CVPixelBufferUnlockBaseAddress(buffer, [])
      return false
    }
    // Expand L8 -> BGRA (B=G=R=value, A=255) as UInt32 words:
    // little-endian (every iOS target) word 0xFF000000 |
    // value * 0x010101 lays down exactly [value, value,
    // value, 255] — bit-identical to the per-byte fill, one
    // store per pixel instead of four, SIMD4-wide where the
    // row stride/base alignment allow a 16-byte store.
    // Rows split into <= 4 disjoint bands run concurrently
    // (bake is otherwise single-threaded between encoder
    // waits); bands write disjoint rows and only read the
    // shared source bytes, so output cannot depend on
    // scheduling. The base address crosses into the bands as
    // an Int so no non-Sendable pointer is captured.
    let baseAddress = Int(bitPattern: base)
    // Locals for the escaping band closure (no implicit self).
    let frameWidth = width
    let frameHeight = height
    let bandCount = min(4, frameHeight)
    let simdAligned = bytesPerRow % 16 == 0 && baseAddress % 16 == 0
    let wordAligned = bytesPerRow % 4 == 0 && baseAddress % 4 == 0
    DispatchQueue.concurrentPerform(iterations: bandCount) { band in
      guard let bandBase = UnsafeMutableRawPointer(bitPattern: baseAddress)
      else { return }
      let yStart = frameHeight * band / bandCount
      let yEnd = frameHeight * (band + 1) / bandCount
      bytes.withUnsafeBufferPointer { source in
        guard let sourceBase = source.baseAddress else { return }
        for y in yStart..<yEnd {
          let rowBytes = bandBase.advanced(by: y * bytesPerRow)
          let rowSource = sourceBase.advanced(by: y * frameWidth)
          if simdAligned {
            let rowWords = rowBytes.assumingMemoryBound(to: UInt32.self)
            var x = 0
            while x + 4 <= frameWidth {
              let values = SIMD4<UInt32>(
                UInt32(rowSource[x]), UInt32(rowSource[x + 1]),
                UInt32(rowSource[x + 2]), UInt32(rowSource[x + 3]))
              let words = (values &* SIMD4<UInt32>(repeating: 0x0001_0101))
                | SIMD4<UInt32>(repeating: 0xFF00_0000)
              rowBytes.advanced(by: x * 4)
                .assumingMemoryBound(to: SIMD4<UInt32>.self).pointee = words
              x += 4
            }
            while x < frameWidth {
              rowWords[x] = 0xFF00_0000
                | (UInt32(rowSource[x]) &* 0x0001_0101)
              x += 1
            }
          } else if wordAligned {
            let rowWords = rowBytes.assumingMemoryBound(to: UInt32.self)
            for x in 0..<frameWidth {
              rowWords[x] = 0xFF00_0000
                | (UInt32(rowSource[x]) &* 0x0001_0101)
            }
          } else {
            let row = rowBytes.assumingMemoryBound(to: UInt8.self)
            for x in 0..<frameWidth {
              let value = rowSource[x]
              let pixel = row.advanced(by: x * 4)
              pixel[0] = value
              pixel[1] = value
              pixel[2] = value
              pixel[3] = 255
            }
          }
        }
      }
    }
    CVPixelBufferUnlockBaseAddress(buffer, [])
    // Bounded wait: a wedged writer (disk full, encoder fault)
    // must fail the bake, not hang preparation forever holding
    // the one-at-a-time gate.
    var waitedMs = 0
    while !input.isReadyForMoreMediaData {
      if writer.status == .failed || writer.status == .cancelled { return false }
      if waitedMs >= 30_000 { return false }
      try? await Task.sleep(nanoseconds: 5_000_000)
      waitedMs += 5
    }
    guard writer.status == .writing, frameIndex >= 0 else { return false }
    let time = CMTime(seconds: Double(frameIndex) / fps, preferredTimescale: 600)
    // adaptor.append RAISES when the writer is no longer writing
    // or the time is invalid for the session — exactly the
    // states a failing bake is in. A raise reads as false.
    var appended = false
    let appendException = personMaskAvTry {
      appended = self.adaptor.append(buffer, withPresentationTime: time)
    }
    return appendException == nil && appended
  }

  func finish() async -> Bool {
    _ = personMaskAvTry { self.input.markAsFinished() }
    // finishWriting can raise; if it does, its completion may
    // never fire (hang) or may still fire later (double-resume
    // crash). Resume through a once-flag either way.
    let once = PersonMaskOnceFlag()
    await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
      let finishException = personMaskAvTry {
        self.writer.finishWriting {
          if once.claim() { continuation.resume() }
        }
      }
      if finishException != nil, once.claim() {
        continuation.resume()
      }
      // Bounded wait, same discipline as append: a wedged writer
      // whose completion never fires must fail the bake (status
      // reads non-completed below), not hang preparation forever
      // holding the one-at-a-time gate.
      DispatchQueue.global().asyncAfter(deadline: .now() + 30) {
        if once.claim() { continuation.resume() }
      }
    }
    return writer.status == .completed
  }
}

// MARK: - Runtime mask provider

/// Serves baked mask CIImages by TAKE-LOCAL SOURCE TIME from the
/// HEVC mask video. Bracketing baked frames blend on the GPU
/// (CIDissolveTransition) so slow-motion/60 fps fetches stay
/// smooth; decodes are exact-frame (tolerance just under half a
/// baked frame — only the requested frame can qualify, so the
/// returned frame is unchanged, but the generator need not do a
/// zero-tolerance seek on the render thread) and LRU-cached.
/// Hardware decode, random access, tiny cache.
final class PersonMaskProvider {
  /// Cache directory name — prune protects live providers.
  let directoryName: String
  private var lastStampAt = Date()
  let width: Int
  let height: Int
  let sampleFps: Double
  let bakedFps: Double
  let frameCount: Int
  let durationSeconds: Double
  private let generator: AVAssetImageGenerator
  private let decodeLock = NSLock()
  private let lock = NSLock()
  private var frameCache: [Int: CIImage] = [:]
  private var frameOrder: [Int] = []
  /// Per-baked-frame coverage from the index (no-person guard);
  /// empty for caches baked before it existed — coverage then
  /// falls back to measuring decoded frames (frameCoverage).
  private let bakedCoverage: [Double]
  private var measuredCoverage: [Int: Double] = [:]
  /// Baked frames beginning a post-cut shot: snap across them,
  /// never dissolve two shots into a ghost person.
  private let cutFrames: Set<Int>
  /// Measured sampling phase (actual frame pts - nominal grid);
  /// subtracted so a non-multiple source fps (24/25fps import)
  /// does not bake a systematic mask lead. ~0 when aligned.
  private let samplePhaseSeconds: Double

  init?(directory: URL) {
    let indexURL = directory.appendingPathComponent("index.json")
    guard
      let indexBytes = (try? FileManager.default.attributesOfItem(
        atPath: indexURL.path))?[.size] as? NSNumber,
      indexBytes.int64Value > 0, indexBytes.int64Value <= 8_000_000,
      let data = try? Data(contentsOf: indexURL),
      let value = try? JSONSerialization.jsonObject(with: data),
      let dict = value as? [String: Any],
      (dict["version"] as? NSNumber)?.intValue == PersonMaskEngine.recipeVersion,
      // Same bounds as readIndex: a corrupt index must not
      // reach CGContext / width*height in frameImage.
      let width = (dict["width"] as? NSNumber)?.intValue,
      width > 0, width <= 1920,
      let height = (dict["height"] as? NSNumber)?.intValue,
      height > 0, height <= 1920,
      let bakedFps = (dict["bakedFps"] as? NSNumber)?.doubleValue,
      bakedFps.isFinite, bakedFps > 0, bakedFps <= 60,
      let frameCount = (dict["frameCount"] as? NSNumber)?.intValue,
      frameCount > 0, frameCount <= 100_000
    else { return nil }
    let videoURL = directory.appendingPathComponent("mask.mov")
    guard FileManager.default.fileExists(atPath: videoURL.path) else { return nil }
    self.directoryName = directory.lastPathComponent
    self.width = width
    self.height = height
    let manifestSampleFps = (dict["sampleFps"] as? NSNumber)?.doubleValue
    self.sampleFps = manifestSampleFps.flatMap {
      $0.isFinite && $0 > 0 && $0 <= 60 ? $0 : nil
    } ?? bakedFps / 2
    self.bakedFps = bakedFps
    self.frameCount = frameCount
    let manifestDuration = (dict["durationSeconds"] as? NSNumber)?.doubleValue
    self.durationSeconds =
      manifestDuration.flatMap {
        $0.isFinite && $0 > 0 && $0 <= 900 ? $0 : nil
      } ?? Double(frameCount) / bakedFps
    // Cap/clamp index arrays: a corrupt/hand-edited index must
    // not allocate unbounded arrays, and NaN coverage would make
    // every no-person comparison false (mask trusted blindly).
    self.bakedCoverage = Array(
      ((dict["coverage"] as? [Any]) ?? []).prefix(frameCount).map {
        let value = ($0 as? NSNumber)?.doubleValue ?? 1
        return value.isFinite ? min(1, max(0, value)) : 1
      })
    self.cutFrames = Set(
      ((dict["cutFrames"] as? [Any]) ?? []).prefix(frameCount).compactMap {
        ($0 as? NSNumber)?.intValue
      }.filter { $0 >= 0 && $0 < frameCount })
    let phase = (dict["samplePhaseSeconds"] as? NSNumber)?.doubleValue ?? 0
    self.samplePhaseSeconds = phase.isFinite
      ? min(1, max(-1, phase)) : 0
    let generator = AVAssetImageGenerator(asset: AVURLAsset(url: videoURL))
    generator.appliesPreferredTrackTransform = false
    // Just under half a baked frame: the requested frame is the
    // only one inside the window, so exactness is preserved.
    let tolerance = CMTime(seconds: 0.49 / bakedFps, preferredTimescale: 600)
    generator.requestedTimeToleranceBefore = tolerance
    generator.requestedTimeToleranceAfter = tolerance
    generator.maximumSize = CGSize(width: width, height: height)
    self.generator = generator
  }

  /// True at most once a minute: provider() runs per frame, the
  /// LRU stamp only needs minute freshness.
  func shouldStampUsed() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    guard Date().timeIntervalSince(lastStampAt) >= 60 else { return false }
    lastStampAt = Date()
    return true
  }

  /// Interpolated mask at a take-local source time (seconds into
  /// the take file — never timeline/song time).
  func maskImage(atSourceTime time: Double) -> CIImage? {
    guard frameCount > 0, time.isFinite else { return nil }
    let frameFloat = min(
      Double(frameCount - 1), max(0, (time - samplePhaseSeconds) * bakedFps))
    let lower = Int(frameFloat.rounded(.down))
    let upper = min(lower + 1, frameCount - 1)
    let fraction = frameFloat - Double(lower)
    guard let lowerImage = frameImage(index: lower) else { return nil }
    if upper == lower || fraction <= 0.001 { return lowerImage }
    if cutFrames.contains(upper) {
      // Interval crosses a baked scene cut: nearer side wins.
      if fraction < 0.5 { return lowerImage }
      return frameImage(index: upper) ?? lowerImage
    }
    guard let upperImage = frameImage(index: upper) else { return lowerImage }
    if fraction >= 0.999 { return upperImage }
    let blended = lowerImage.applyingFilter(
      "CIDissolveTransition",
      parameters: [
        "inputTargetImage": upperImage,
        "inputTime": fraction,
      ]
    )
    return blended.cropped(to: lowerImage.extent)
  }

  /// Matte coverage at a source time for the no-person guard:
  /// `current` interpolates the bracketing baked frames (matching
  /// maskImage's blend); `smoothed` means coverage over ±0.2 s.
  /// Both are pure functions of source time — the guard decision
  /// cannot flicker with scrub direction or differ preview vs
  /// export, and the smoothing window is the hysteresis: a
  /// borderline matte must stay near-zero for ~0.4 s before the
  /// stage degrades, and recover the same way. Older caches
  /// without baked coverage measure the bracketing decoded
  /// frames instead (smoothed = their mean; still deterministic).
  func coverage(atSourceTime time: Double) -> (current: Double, smoothed: Double) {
    guard frameCount > 0, time.isFinite else { return (1, 1) }
    // Same phase-corrected bracketing as maskImage, so the
    // guard reads the matte that is actually being shown.
    let frameFloat = min(
      Double(frameCount - 1), max(0, (time - samplePhaseSeconds) * bakedFps))
    let lower = Int(frameFloat.rounded(.down))
    let upper = min(lower + 1, frameCount - 1)
    let fraction = frameFloat - Double(lower)
    if bakedCoverage.count >= frameCount {
      let current =
        bakedCoverage[lower] * (1 - fraction) + bakedCoverage[upper] * fraction
      let radius = max(1, Int((0.2 * bakedFps).rounded()))
      let lo = max(0, lower - radius)
      let hi = min(frameCount - 1, upper + radius)
      var sum = 0.0
      for i in lo...hi { sum += bakedCoverage[i] }
      return (current, sum / Double(hi - lo + 1))
    }
    // Measured fallback: ensure bracketing frames are decoded
    // (maskImage normally just did), then read their coverage.
    _ = frameImage(index: lower)
    if upper != lower { _ = frameImage(index: upper) }
    lock.lock()
    let lowerCoverage = measuredCoverage[lower] ?? 1
    let upperCoverage = measuredCoverage[upper] ?? lowerCoverage
    lock.unlock()
    let current = lowerCoverage * (1 - fraction) + upperCoverage * fraction
    return (current, (lowerCoverage + upperCoverage) / 2)
  }

  private func frameImage(index: Int) -> CIImage? {
    lock.lock()
    if let cached = frameCache[index] {
      // LRU touch: a hit must not leave the frame first in line
      // for eviction (re-decode churn while scrubbing a loop).
      frameOrder.removeAll { $0 == index }
      frameOrder.append(index)
      lock.unlock()
      return cached
    }
    lock.unlock()
    guard index >= 0, index < frameCount else { return nil }
    // Per-frame pool: decode + gray-conversion temporaries drain
    // here; only the finished CIImage (and coverage) escapes.
    let decodedFrame: (image: CIImage, coverage: Double?)? = autoreleasepool {
      // Exact-frame decode; the generator is not thread-safe.
      // copyCGImage can RAISE (deleted/corrupt mask.mov under a
      // live provider — invalidate during playback) as well as
      // throw; a raise reads as a missing frame, and the stage
      // degrades to the unmasked foreground.
      decodeLock.lock()
      let time = CMTime(seconds: Double(index) / bakedFps, preferredTimescale: 600)
      var decodedImage: CGImage?
      let decodeException = personMaskAvTry {
        decodedImage = try? self.generator.copyCGImage(at: time, actualTime: nil)
      }
      decodeLock.unlock()
      let decoded = decodeException == nil ? decodedImage : nil
      guard let decoded,
        decoded.width > 0, decoded.width <= 1920,
        decoded.height > 0, decoded.height <= 1920,
        let context = CGContext(
          data: nil, width: width, height: height,
          bitsPerComponent: 8, bytesPerRow: width,
          space: CGColorSpaceCreateDeviceGray(),
          bitmapInfo: CGImageAlphaInfo.none.rawValue)
      else { return nil }
      context.draw(decoded, in: CGRect(x: 0, y: 0, width: width, height: height))
      // Coverage for old caches without baked values, measured on
      // the gray bytes already in hand (stride-sampled).
      var coverage: Double?
      if bakedCoverage.count < frameCount, let data = context.data {
        let bytes = data.assumingMemoryBound(to: UInt8.self)
        var sum = 0
        var count = 0
        var i = 0
        let total = width * height
        while i < total {
          sum += Int(bytes[i])
          count += 1
          i += 4
        }
        coverage = count > 0 ? Double(sum) / Double(count * 255) : nil
      }
      guard let gray = context.makeImage() else { return nil }
      return (CIImage(cgImage: gray), coverage)
    }
    guard let decodedFrame else { return nil }
    let image = decodedFrame.image
    let coverage = decodedFrame.coverage
    lock.lock()
    // A racing thread may have decoded + cached this index
    // while we decoded: keep ONE order entry (duplicates made
    // eviction remove a live frame and churn re-decodes).
    if let existing = frameCache[index] {
      frameOrder.removeAll { $0 == index }
      frameOrder.append(index)
      lock.unlock()
      return existing
    }
    if let coverage { measuredCoverage[index] = coverage }
    frameCache[index] = image
    frameOrder.append(index)
    // Byte-budgeted decoded-frame cache, jetsam-capped: ~8 MB
    // of gray frames per provider (540x960 standard matte ->
    // 15 frames, enough for bracketing + transition re-reads;
    // 1080x1920 Max matte -> floored at 4), providers cap at 4,
    // so the worst-case decoded-matte footprint is ~32 MB
    // instead of the previous ~192 MB (8 x 24 MB) sitting
    // alongside the render graph. purgeFrameCache still drops
    // everything on memory warning.
    let frameCacheLimit = max(4, min(24, 8_000_000 / max(1, width * height)))
    while frameOrder.count > frameCacheLimit, let oldest = frameOrder.first {
      frameOrder.removeFirst()
      frameCache.removeValue(forKey: oldest)
      measuredCoverage.removeValue(forKey: oldest)
    }
    lock.unlock()
    return image
  }

  /// Drop decoded mask frames (memory warning). The byte budget
  /// bounds this cache at ~8 MB gray per provider; purging is
  /// still the cheapest memory to hand back.
  func purgeFrameCache() {
    lock.lock()
    frameCache.removeAll()
    frameOrder.removeAll()
    measuredCoverage.removeAll()
    lock.unlock()
  }
}
