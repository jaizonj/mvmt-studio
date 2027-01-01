import AVFoundation
import ExpoModulesCore
import Foundation

// MARK: - Drum band-energy analysis (kick / snare cutting)
//
// Native half of `analyzeDrumBands` (modules/mvmt-compositor/src/
// index.ts). Streams the song through AVAssetReader as 22050 Hz
// mono 16-bit LinearPCM — the same streaming setup as
// `waveformPeaks` in MvmtCompositorModule.swift, at a rate high
// enough to keep the 2–8 kHz band honest — and runs every sample
// through three RBJ bandpass biquads:
//
//   low   ~60–150 Hz    kick fundamental / weight
//   mid   ~180–500 Hz   snare body (and kick click's lower half)
//   high  ~2–8 kHz      snare snap / hats
//
// Per ~10 ms hop the RMS of each band's output is appended to that
// band's array, so JS gets three equal-length energy envelopes it
// can run onset (flux / peak-pick) detection over per band — kick
// cuts from `low`, snare cuts from `mid` + `high` — without the
// whole song ever being decoded into memory: one sample buffer,
// three filter states, three hop accumulators, and the output
// arrays are all that is held.
//
// Values are RAW band RMS (input scaled to ±1.0, filters at 0 dB
// peak gain), deliberately NOT normalised per band: relative band
// levels and dynamics survive, and normalisation is a one-liner
// on the JS side if a detector wants it. A single biquad's skirts
// are gentle, so the bands overlap — these are energy envelopes
// for onset timing, not brickwall separation.
//
// Every failure (no audio track, unreadable/undecodable file,
// a decode that does not complete over the analysed span)
// returns nil rather than throwing: the JS side resolves null and
// cutting falls back to whatever it did before this existed. A
// partial decode is never returned as if complete — JS caches
// by song, so a truncated envelope would poison every later cut.

/// Bridge record — mirrors `DrumBandPayload` in src/index.ts
/// exactly. Hop i covers song time
/// [i × hopSeconds, (i + 1) × hopSeconds) on the asset/song
/// timeline: a track whose timeRange starts after zero is
/// padded with silent hops up to its start, and samples before
/// zero are skipped, so hop indices never shift by the track's
/// start offset.
struct DrumBandPayloadRecord: Record {
  /// Seconds between successive hops (~0.01; the exact value is
  /// hopSamples / sampleRate, sent so JS never hardcodes it).
  @Field
  var hopSeconds: Double = 0

  /// Per-hop RMS of the ~60–150 Hz band (kick).
  @Field
  var low: [Double] = []

  /// Per-hop RMS of the ~180–500 Hz band (snare body).
  @Field
  var mid: [Double] = []

  /// Per-hop RMS of the ~2–8 kHz band (snare snap / hats).
  @Field
  var high: [Double] = []

  /// Span the arrays cover, in seconds, from song time zero:
  /// the start offset plus the span actually decoded, capped
  /// at the analysis cap (see `maxDurationSeconds`). Never
  /// the metadata duration when fewer samples arrived.
  @Field
  var durationSeconds: Double = 0
}

/// File-local copy of the module's `avTry` (private to
/// MvmtCompositorModule.swift; PersonMaskEngine.swift keeps its
/// own the same way): runs `block` inside an ObjC @try/@catch and
/// returns whatever NSException it raised, so a validate-and-throw
/// AVFoundation call degrades to nil instead of aborting.
private func drumAvTry(_ block: @escaping () -> Void) -> NSException? {
  MvmtExceptionGuard.catching(block)
}

/// RBJ bandpass biquad (constant 0 dB peak gain) for one channel.
/// Same form as `BandpassFilter` in MvmtCompositorModule.swift
/// (private to that file, and fixed at Q = 1 for the Auto EQ
/// filterbank); here Q is a parameter because each drum band's
/// width is set by its edges: centre = geometric mean of the
/// edges, Q from the octave bandwidth
/// (1/Q = 2·sinh(ln2/2 · bandwidthInOctaves)).
private final class DrumBandpassFilter {
  private let b0: Double
  private let b2: Double
  private let a1: Double
  private let a2: Double
  private var x1 = 0.0, x2 = 0.0, y1 = 0.0, y2 = 0.0

  init(centerHz: Double, q: Double, sampleRate: Double) {
    let w0 = 2.0 * Double.pi * centerHz / sampleRate
    let alpha = sin(w0) / (2.0 * q)
    let a0 = 1.0 + alpha
    b0 = alpha / a0
    b2 = -alpha / a0
    a1 = -2.0 * cos(w0) / a0
    a2 = (1.0 - alpha) / a0
  }

  func process(_ x: Double) -> Double {
    let y = b0 * x + b2 * x2 - a1 * y1 - a2 * y2
    x2 = x1
    x1 = x
    y2 = y1
    y1 = y
    return y
  }
}

enum DrumOnsetAnalysis {
  /// Decode rate. 22050 Hz keeps Nyquist (11025 Hz) clear of the
  /// high band's 8 kHz top edge while decoding at half the cost
  /// of 44.1 kHz; nothing above 8 kHz is measured.
  private static let sampleRate: Double = 22050
  /// Samples per hop: 220 / 22050 ≈ 9.98 ms — the ~10 ms hop,
  /// reported exactly as `hopSeconds` so JS timing never drifts
  /// against a nominal 0.01.
  private static let hopSamples = 220
  /// Analysis cap: only the first 15 minutes are measured, so a
  /// pathological file (hour-long mix, mislabelled duration)
  /// cannot produce unbounded arrays or bridge payloads. At the
  /// cap each band holds ~90k values.
  private static let maxDurationSeconds: Double = 900

  /// File paths may arrive as `file://` URIs or plain paths —
  /// same resolution as the engine's `resolveURL` (private to
  /// MvmtCompositorModule.swift; Transitions.swift duplicates it
  /// the same way).
  private static func resolveURL(_ raw: String) -> URL {
    if raw.hasPrefix("/") {
      return URL(fileURLWithPath: raw)
    }
    return URL(string: raw) ?? URL(fileURLWithPath: raw)
  }

  /// Entry point: the decode is a long synchronous loop, so it
  /// runs detached at utility priority instead of occupying a
  /// cooperative-pool thread at the caller's priority for the
  /// whole song. Cancellation of the calling task is forwarded
  /// to the detached task (a detached task does not inherit
  /// it) and checked per sample buffer inside the loop.
  static func analyze(uri: String) async -> DrumBandPayloadRecord? {
    let work = Task.detached(priority: .utility) {
      await analyzeImpl(uri: uri)
    }
    return await withTaskCancellationHandler(
      operation: { await work.value },
      onCancel: { work.cancel() })
  }

  private static func analyzeImpl(uri: String) async -> DrumBandPayloadRecord? {
    do {
      let asset = AVURLAsset(url: resolveURL(uri))
      let audioTracks = try await asset.loadTracks(withMediaType: .audio)
      guard !Task.isCancelled, let track = audioTracks.first else { return nil }
      let timeRange = try await track.load(.timeRange)
      let duration = CMTimeGetSeconds(timeRange.duration)
      let startSeconds = CMTimeGetSeconds(timeRange.start)
      guard duration.isFinite, duration > 0, startSeconds.isFinite else { return nil }
      // Song-timeline origin: a track starting after zero pads
      // silent hops up to its start; samples before zero are
      // skipped. The 15-minute cap bounds the total span from
      // song time zero, padding included.
      let startOffsetSeconds = max(0, startSeconds)
      guard startOffsetSeconds < maxDurationSeconds else { return nil }
      let analyzedDuration = min(duration, maxDurationSeconds - startOffsetSeconds)
      guard analyzedDuration > 0 else { return nil }
      var skipSamples =
        startSeconds < 0 ? Int((-startSeconds * sampleRate).rounded()) : 0

      let reader = try AVAssetReader(asset: asset)
      // Guarded like the waveform reader's: an invalid range
      // degrades to no analysis, never an abort. The range is
      // capped here, so the decode itself stops at the cap.
      let cappedRange = CMTimeRange(
        start: timeRange.start,
        duration: CMTime(seconds: analyzedDuration, preferredTimescale: 600)
      )
      guard drumAvTry({ reader.timeRange = cappedRange }) == nil else { return nil }
      let outputSettings: [String: Any] = [
        AVFormatIDKey: kAudioFormatLinearPCM,
        AVLinearPCMBitDepthKey: 16,
        AVLinearPCMIsBigEndianKey: false,
        AVLinearPCMIsFloatKey: false,
        AVLinearPCMIsNonInterleaved: false,
        AVSampleRateKey: Int(sampleRate),
        AVNumberOfChannelsKey: 1,
      ]
      let output = AVAssetReaderTrackOutput(track: track, outputSettings: outputSettings)
      output.alwaysCopiesSampleData = false
      guard reader.canAdd(output) else { return nil }
      var readerStarted = false
      let readerStartException = drumAvTry {
        reader.add(output)
        readerStarted = reader.startReading()
      }
      guard readerStartException == nil, readerStarted else { return nil }

      // Band edges -> (centre, Q): low 60–150 Hz, mid 180–500 Hz,
      // high 2–8 kHz (see DrumBandpassFilter for the derivation).
      let lowFilter = DrumBandpassFilter(centerHz: 95, q: 1.05, sampleRate: sampleRate)
      let midFilter = DrumBandpassFilter(centerHz: 300, q: 0.94, sampleRate: sampleRate)
      let highFilter = DrumBandpassFilter(centerHz: 4000, q: 0.67, sampleRate: sampleRate)

      let hopSeconds = Double(hopSamples) / sampleRate
      // Silent hops covering [0, startOffsetSeconds) so hop i
      // stays aligned to song time when the track starts late.
      let padHops = Int((startOffsetSeconds / hopSeconds).rounded())
      var low = [Double](repeating: 0, count: padHops)
      var mid = [Double](repeating: 0, count: padHops)
      var high = [Double](repeating: 0, count: padHops)
      let expectedHops = padHops + Int(analyzedDuration / hopSeconds) + 1
      low.reserveCapacity(expectedHops)
      mid.reserveCapacity(expectedHops)
      high.reserveCapacity(expectedHops)

      var lowSumSquares = 0.0
      var midSumSquares = 0.0
      var highSumSquares = 0.0
      var hopSampleCount = 0
      var decodedSamples = 0
      var skippedSamples = 0
      // Per-iteration autoreleasepool, as in waveformPeaks:
      // sample/block buffers and ObjC temporaries drain each
      // iteration instead of accumulating in the caller's pool
      // for the whole file (the classic reader OOM).
      var decodeFailed = false
      var consecutiveEmptyBuffers = 0
      var iterationWasEmpty = false
      while true {
        if Task.isCancelled {
          reader.cancelReading()
          return nil
        }
        iterationWasEmpty = false
        let iterationDone: Bool = autoreleasepool {
          guard let sampleBuffer = output.copyNextSampleBuffer() else { return true }
          // The sample walk below assumes exactly the requested
          // format (16-bit signed little-endian mono LinearPCM
          // at sampleRate). Verify the buffer's own ASBD rather
          // than trusting the request: a mismatch would read
          // garbage energies at the wrong rate, silently.
          guard let formatDescription = CMSampleBufferGetFormatDescription(sampleBuffer),
            let asbd = CMAudioFormatDescriptionGetStreamBasicDescription(
              formatDescription)?.pointee,
            asbd.mFormatID == kAudioFormatLinearPCM,
            asbd.mChannelsPerFrame == 1,
            asbd.mBitsPerChannel == 16,
            asbd.mBytesPerFrame == 2,
            abs(asbd.mSampleRate - sampleRate) < 0.5,
            asbd.mFormatFlags & kAudioFormatFlagIsFloat == 0,
            asbd.mFormatFlags & kAudioFormatFlagIsBigEndian == 0,
            asbd.mFormatFlags & kAudioFormatFlagIsSignedInteger != 0
          else { decodeFailed = true; return true }
          guard let blockBuffer = CMSampleBufferGetDataBuffer(sampleBuffer) else {
            iterationWasEmpty = true
            return false
          }
          let byteLength = CMBlockBufferGetDataLength(blockBuffer)
          let sampleCount = byteLength / 2 // 16-bit mono
          guard sampleCount > 0 else { iterationWasEmpty = true; return false }
          var int16Samples = [Int16](repeating: 0, count: sampleCount)
          let copyStatus = int16Samples.withUnsafeMutableBytes { pointer -> OSStatus in
            guard let baseAddress = pointer.baseAddress else { return OSStatus(-1) }
            return CMBlockBufferCopyDataBytes(
              blockBuffer,
              atOffset: 0,
              dataLength: sampleCount * 2,
              destination: baseAddress
            )
          }
          guard copyStatus == noErr else { decodeFailed = true; return true }
          for value in int16Samples {
            decodedSamples += 1
            if skipSamples > 0 {
              skipSamples -= 1
              skippedSamples += 1
              continue
            }
            let sample = Double(value) / 32768.0
            let lowSample = lowFilter.process(sample)
            let midSample = midFilter.process(sample)
            let highSample = highFilter.process(sample)
            lowSumSquares += lowSample * lowSample
            midSumSquares += midSample * midSample
            highSumSquares += highSample * highSample
            hopSampleCount += 1
            if hopSampleCount == hopSamples {
              low.append((lowSumSquares / Double(hopSamples)).squareRoot())
              mid.append((midSumSquares / Double(hopSamples)).squareRoot())
              high.append((highSumSquares / Double(hopSamples)).squareRoot())
              lowSumSquares = 0
              midSumSquares = 0
              highSumSquares = 0
              hopSampleCount = 0
            }
          }
          return false
        }
        if iterationDone { break }
        // An empty buffer (no block buffer / zero samples) is
        // not end-of-stream — copyNextSampleBuffer returning a
        // buffer says more may come — but an unbounded run of
        // them would spin this loop forever. Fail after ~64
        // consecutive empties; any real sample resets the count.
        consecutiveEmptyBuffers = iterationWasEmpty ? consecutiveEmptyBuffers + 1 : 0
        if consecutiveEmptyBuffers > 64 {
          reader.cancelReading()
          return nil
        }
      }
      if decodeFailed { return nil }
      // Completeness: only a reader that finished the capped
      // range AND delivered (nearly) every sample that span
      // holds counts as analysed. A partial decode returned
      // here would be cached JS-side as the whole song. The
      // 2% slack absorbs metadata durations that slightly
      // overstate the sample count; a file capped at 15
      // minutes is complete-for-the-cap by construction
      // (analyzedDuration is the capped span).
      guard reader.status == .completed,
        Double(decodedSamples) >= 0.98 * analyzedDuration * sampleRate
      else { return nil }
      let usableSamples = decodedSamples - skippedSamples
      guard usableSamples > 0 else { return nil }

      // Flush the trailing partial hop (RMS over the samples it
      // actually holds) so the arrays cover the decoded tail
      // instead of dropping up to ~10 ms.
      if hopSampleCount > 0 {
        low.append((lowSumSquares / Double(hopSampleCount)).squareRoot())
        mid.append((midSumSquares / Double(hopSampleCount)).squareRoot())
        high.append((highSumSquares / Double(hopSampleCount)).squareRoot())
      }
      guard low.count > padHops else { return nil }

      let record = DrumBandPayloadRecord()
      record.hopSeconds = hopSeconds
      record.low = low
      record.mid = mid
      record.high = high
      // Honest span from song time zero: start offset plus
      // what actually decoded, never past the analysed end.
      record.durationSeconds = min(
        startSeconds + analyzedDuration,
        startOffsetSeconds + Double(usableSamples) / sampleRate)
      guard record.durationSeconds > 0 else { return nil }
      return record
    } catch {
      return nil
    }
  }
}
