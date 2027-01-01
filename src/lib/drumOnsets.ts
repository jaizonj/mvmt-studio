import type { MusicalSection } from '../types';

/**
 * Drum onsets — kick/snare detection for cutting on the drums.
 *
 * The native engine decodes the track into three band-energy envelopes
 * (low / mid / high, one value per hop — `analyzeDrumBands` in
 * ./compositor); everything here is pure JS over those envelopes, so
 * the classifier is unit-testable in Node (tests/drum-onsets.test.cjs)
 * and the loader is the only part that touches the native side.
 *
 * How classification works, honestly:
 * - The low envelope is smoothed with a ~50ms (5-hop at the native
 *   ~10ms hop) moving average BEFORE flux. Below ~100Hz the hop is
 *   shorter than one period, so per-hop RMS of a sustained bass tone
 *   oscillates and raw flux manufactures a kick every ~100ms; the
 *   average attenuates that ripple while a real attack still rises
 *   in the first hop. (Trailing rather than centered average: same
 *   ripple attenuation, and the flux rise lands ON the attack frame
 *   instead of half a window early, so kick/snare gates compare
 *   fluxes from the same frame.) Low flux is rescaled by the tap
 *   count so its magnitude stays comparable to the raw mid/high
 *   fluxes the ratio gates use.
 * - Per-band spectral flux (positive frame-to-frame delta) finds
 *   transients. A candidate must clear an adaptive threshold
 *   (median + 5·MAD-σ of its score series, floored at 3.5% of the
 *   series peak so sparse hits over silence still need real energy,
 *   but a quiet intro at ~5% of the drop's peak still registers),
 *   be a local peak, beat 2× the local flux baseline (lower quartile), be SHARP (the
 *   single-hop rise is at least 35% of the total rise over the
 *   previous 250ms — rejects swells/sustained notes), and be a real
 *   RELATIVE jump: flux at least 10% of the band level it lands on
 *   (envelope ripple is 4–9% before smoothing, far less after; a
 *   kick attack is ~90%).
 * - Gates compare peak flux RATES over a context window, not fluxes
 *   at one frame. Filter-realistic envelopes ring up at different
 *   speeds (low slowest), so a snare's low flux peaks ~50ms after
 *   its mid/high flux: same-frame comparison at the delayed low
 *   peak sees no broadband left and calls every snare (and every
 *   hat's low bleed) a kick. Calibration fixtures
 *   (tests/drum-onsets.test.cjs, ring-up envelopes) put peak fluxes
 *   at snare l/m/h ≈ 0.13/0.17/0.16, kick ≈ 1.0/0.12/0.04, hat
 *   ≈ 0.03/0.10/0.39 — the bands barely separate, and the snare's
 *   low envelope PEAK is actually its largest band; only the flux
 *   rate (low share ≈ 29%) separates it from a kick. The low rate
 *   is the max raw low delta in the window minus a ripple
 *   allowance (28% of the pre-hit low level — a sustained 36Hz
 *   tone's per-hop RMS delta reaches ~27% of its level and must
 *   not count as low attack rate over a snare).
 * - Kick = low rate dominant over the broadband context (mid/high
 *   peak rates in [frame−70ms, frame+20ms]; the kick candidate
 *   frame itself lags the attack by the ring-up): low share of
 *   total rate ≥ 32%, tightened when the broadband is snare-shaped
 *   (min/max mid/high ≥ 50% ⇒ low ≥ 52% of mid+high, i.e. share
 *   ≥ ~34% — a realistic snare sits at low/(mid+high) ≈ 0.39, an
 *   extreme clap-on-kick at ≈ 0.57), AND low rate at least 4% of
 *   the track's global peak flux rate in any band (cross-band
 *   floor: hat-only low bleed under it never becomes a kick even
 *   when its context window misses the hat; a quiet-intro kick at
 *   5% of the drop peak still clears it).
 * - Snare = broadband mid+high flux: mid/high shape min/max ≥ 40%
 *   (realistic snare ≈ 94%, layered-on-kick ≈ 69%, kick+hat ≈ 28%,
 *   pure kick ≈ 33%, hat ≈ 25%) and high rate at least 6% of the
 *   low rate in [frame−20ms, frame+60ms] (the low peak lags the
 *   snare frame). The low 6% bound is what lets a moderate snare
 *   layered ON a kick keep its label: at 0.45× the realistic
 *   snare over a full kick, high/low ≈ 0.11; down to ~0.2×
 *   (≈ 0.07) still registers, while a pure kick's high/low
 *   ≈ 0.04 fails — and the shape gate rejects kick+hat anyway.
 * - The gates are independent, so a simultaneous kick+snare keeps
 *   BOTH labels at the same time; a ~90ms refractory applies per kind.
 *
 * Heuristic limits (this is three envelopes, not a drum model):
 * - Anything broadband reads as snare: claps, crash cymbals, a kick
 *   layered with a loud hat. Anything low and sharp reads as kick:
 *   808 attacks, low tom, a bass note plucked hard. A sustained bass
 *   tone reads as at most its initial attack, never repeats.
 * - The snare/kick boundary is calibrated, not physical: a snare
 *   whose low flux rate exceeds ~0.17 against mid/high ≈ 0.17/0.16
 *   (low/(mid+high) > 0.52) also reads as a kick, and a clap
 *   layered on a kick below that ratio loses the kick label.
 * - A hit buried under a loud sustained sound in the same band (kick
 *   over a held sub that barely dips between hits) has little flux
 *   and will be missed; ghost notes under ~3.5% of the loudest hit's
 *   flux fall under the threshold floor, and a kick whose low rate
 *   is under 4% of the track's loudest flux in any band (e.g. a
 *   quiet kick in a track with one huge crash) falls under the
 *   cross-band floor. A very bright snare with almost no mid body
 *   reads as a hat and is missed. Reported kick times lag the
 *   attack by the low band's ring-up (~50ms on realistic
 *   envelopes); snare times lag by ~10ms.
 * - Bands are assumed to be comparable linear magnitudes ≥ 0 on the
 *   same scale (not dB). If the native side ever changes units, the
 *   ratio gates need re-tuning. Frame i is taken to start at
 *   i·hopSeconds; a hit in the very first frame has no previous
 *   frame to rise from and is not reported.
 */

export type DrumOnsetKind = 'kick' | 'snare';
/** Which onsets cut the sections: kicks only, snares only, or either. */
export type DrumSectionMode = DrumOnsetKind | 'both';

export interface DrumOnset {
  /** Absolute track time of the hit, seconds. */
  timeSeconds: number;
  kind: DrumOnsetKind;
  /** 0..1, flux relative to the strongest hit of the same kind (sqrt-softened). */
  strength: number;
  /** 0..1 heuristic confidence: margin over threshold × band purity. */
  confidence: number;
}

/**
 * Payload contract with the native analyser (`analyzeDrumBands`):
 * band envelopes sampled every `hopSeconds`, or null when the engine
 * is unavailable / the file can't be decoded. Never throws.
 */
export interface DrumBandPayload {
  hopSeconds: number;
  low: number[];
  mid: number[];
  high: number[];
  durationSeconds: number;
}

/** Same-kind hits closer than this collapse to the stronger one. */
export const DRUM_REFRACTORY_SECONDS = 0.09;
/** Shortest section drumSectionsForRegion will emit (3 frames @30fps). */
export const DRUM_MIN_SECTION_SECONDS = 0.1;

const PEAK_WINDOW_SECONDS = 0.03;
const LOCAL_MEDIAN_WINDOW_SECONDS = 0.3;
const SHARPNESS_WINDOW_SECONDS = 0.25;
const SHARPNESS_MIN_RATIO = 0.35;
/** Flux must be at least this fraction of the level it lands on. */
const RELATIVE_FLUX_MIN = 0.1;
const THRESHOLD_PEAK_FLOOR = 0.035;
const KICK_MIN_LOW_SHARE = 0.32;
/** Broadband counts as snare-shaped when min/max mid/high reaches this. */
const KICK_SNARE_SHAPE_MIN_RATIO = 0.5;
/**
 * Low rate vs mid+high rate required when the broadband context is
 * snare-shaped (realistic snare alone ≈ 0.39, extreme clap-on-kick
 * ≈ 0.57 — the gate sits between, closer to the clap).
 */
const KICK_MIN_LOW_TO_BROADBAND_SNARE_SHAPED = 0.52;
/**
 * Cross-band floor: kick low rate must reach this fraction of the
 * track's global peak flux rate (any band). Hat low bleed sits
 * under it in a full mix; a quiet-intro kick at 5% of the drop
 * peak stays over it.
 */
const KICK_MIN_GLOBAL_FLUX_SHARE = 0.04;
/**
 * Sustained-tone RMS ripple allowance subtracted from the raw low
 * delta peak, as a fraction of the pre-hit low level (36Hz ripple
 * delta peaks at ~27% of level; see header).
 */
const LOW_RIPPLE_ALLOWANCE = 0.28;
/**
 * Gate context windows (seconds, relative to the candidate frame).
 * Asymmetric because the low band rings up slowest: a kick
 * candidate frame lags its attack ~50ms, so its broadband context
 * looks mostly BACK; a snare frame lags ~10ms, so its low context
 * looks mostly FORWARD to where the low rate peaks. Neighbouring
 * hits ≥ ~90ms away stay outside both windows.
 */
const KICK_CONTEXT_BACK_SECONDS = 0.07;
const KICK_CONTEXT_FORWARD_SECONDS = 0.02;
const SNARE_CONTEXT_BACK_SECONDS = 0.02;
const SNARE_CONTEXT_FORWARD_SECONDS = 0.06;
/** Mid/high shape window around a snare frame (both ring up fast). */
const SNARE_SHAPE_CONTEXT_SECONDS = 0.03;
/**
 * Snare high rate vs low rate (0.45× realistic snare on a full
 * kick ≈ 0.11, pure kick ≈ 0.04 — see header).
 */
const SNARE_MIN_HIGH_TO_LOW = 0.06;
/** Snare mid/high shape min/max (kick+hat ≈ 0.28, layered ≈ 0.69). */
const SNARE_MIN_BROADBAND_RATIO = 0.4;
/** Low-envelope smoothing span; ~5 hops at the native ~10ms hop. */
const LOW_SMOOTH_SECONDS = 0.05;
/** Payload sanity bounds (native hop is ~0.01, cap is 15 minutes). */
const MIN_HOP_SECONDS = 0.001;
const MAX_HOP_SECONDS = 0.1;
const MAX_FRAMES = 250_000;

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}

/** Median of a typed array (copies before sorting; input untouched). */
function median(values: Float64Array): number {
  if (values.length === 0) return 0;
  const sorted = Float64Array.from(values).sort();
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Coerce an unknown band into clean magnitudes, or null if it isn't array-like. */
function sanitizeBand(value: unknown, frames: number): Float64Array | null {
  if (!Array.isArray(value) && !ArrayBuffer.isView(value)) return null;
  const raw = value as ArrayLike<unknown>;
  const out = new Float64Array(frames);
  for (let i = 0; i < frames; i++) {
    const v = raw[i];
    // Cap magnitude too: band RMS is ~0..1, and uncapped 1e308
    // junk would overflow flux/prefix sums into Infinity/NaN.
    out[i] = typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(v, 1e6) : 0;
  }
  return out;
}

interface SanitizedPayload {
  hopSeconds: number;
  low: Float64Array;
  mid: Float64Array;
  high: Float64Array;
  frames: number;
}

function sanitizePayload(payload: unknown): SanitizedPayload | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  const hop = p.hopSeconds;
  if (
    typeof hop !== 'number' ||
    !Number.isFinite(hop) ||
    hop < MIN_HOP_SECONDS ||
    hop > MAX_HOP_SECONDS
  ) {
    return null;
  }
  const bands = [p.low, p.mid, p.high];
  for (const band of bands) {
    if (!Array.isArray(band) && !ArrayBuffer.isView(band)) return null;
  }
  let frames = Math.min(
    (p.low as ArrayLike<unknown>).length,
    (p.mid as ArrayLike<unknown>).length,
    (p.high as ArrayLike<unknown>).length,
    MAX_FRAMES,
  );
  const duration = p.durationSeconds;
  if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) {
    frames = Math.min(frames, Math.floor(duration / hop) + 1);
  }
  if (frames < 3) return null;
  const low = sanitizeBand(p.low, frames);
  const mid = sanitizeBand(p.mid, frames);
  const high = sanitizeBand(p.high, frames);
  if (!low || !mid || !high) return null;
  return { hopSeconds: hop, low, mid, high, frames };
}

/** Positive frame-to-frame deltas; frame 0 has no predecessor, flux 0. */
function fluxOf(band: Float64Array): Float64Array {
  const flux = new Float64Array(band.length);
  for (let i = 1; i < band.length; i++) {
    const delta = band[i] - band[i - 1];
    if (delta > 0) flux[i] = delta;
  }
  return flux;
}

/**
 * Trailing moving average over `taps` frames (prefix sums, O(n);
 * the window shrinks at the head rather than padding with zeros,
 * so a tone already sounding at frame 0 stays flat, not a ramp).
 */
function movingAverage(band: Float64Array, taps: number): Float64Array {
  const n = band.length;
  const out = new Float64Array(n);
  if (taps <= 1) {
    out.set(band);
    return out;
  }
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + band[i];
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - taps + 1);
    out[i] = (prefix[i + 1] - prefix[lo]) / (i + 1 - lo);
  }
  return out;
}

/**
 * Adaptive onset threshold for a score series: median + 5·MAD-σ,
 * floored at a fraction of the peak. The floor matters when hits are
 * sparse (median and MAD are both 0 over silence) — without it, any
 * nonzero wiggle would count as a drum.
 */
function adaptiveThreshold(score: Float64Array): { threshold: number; peak: number } {
  let peak = 0;
  for (let i = 0; i < score.length; i++) if (score[i] > peak) peak = score[i];
  if (peak <= 1e-9) return { threshold: Infinity, peak };
  const med = median(score);
  const deviations = new Float64Array(score.length);
  for (let i = 0; i < score.length; i++) deviations[i] = Math.abs(score[i] - med);
  const mad = median(deviations);
  const threshold = Math.max(med + 5 * 1.4826 * mad, THRESHOLD_PEAK_FLOOR * peak);
  return { threshold, peak };
}

interface Candidate {
  frame: number;
  score: number;
}

/** Frames clearing the threshold that are the max within ±peakWindow (first wins ties). */
function peakPick(score: Float64Array, threshold: number, peakWindow: number): Candidate[] {
  const out: Candidate[] = [];
  for (let i = 1; i < score.length; i++) {
    const v = score[i];
    if (v <= threshold) continue;
    let isPeak = true;
    const lo = Math.max(0, i - peakWindow);
    const hi = Math.min(score.length - 1, i + peakWindow);
    for (let j = lo; j <= hi; j++) {
      // 2% plateau tolerance: smoothing spreads a step attack's flux
      // over several hops at near-equal height, and float noise must
      // not move the reported onset to a random plateau frame — the
      // first near-max frame (the attack) wins.
      if (j < i && score[j] >= v * 0.98) { isPeak = false; break; }
      if (j > i && score[j] > v * 1.02) { isPeak = false; break; }
    }
    if (isPeak) out.push({ frame: i, score: v });
  }
  return out;
}

/**
 * Lower-quartile score in ±window around a frame, excluding the
 * peak neighbourhood — the neighbourhood's flux baseline. A quartile
 * rather than the median because low-band smoothing spreads each
 * hit's flux over ~5 hops: in dense material (hits every 40ms) the
 * median itself is hit flux and would reject every hit after the
 * first, while the quartile still reads the between-hit floor.
 * Constant-flux busy passages have quartile ≈ median, so they are
 * still rejected. Writes into a caller-owned scratch buffer (sized
 * 2·window+1) so dense material doesn't allocate per candidate.
 */
function localBaseline(
  score: Float64Array,
  frame: number,
  window: number,
  exclude: number,
  scratch: Float64Array,
): number {
  let count = 0;
  const lo = Math.max(0, frame - window);
  const hi = Math.min(score.length - 1, frame + window);
  for (let j = lo; j <= hi; j++) {
    if (Math.abs(j - frame) > exclude) scratch[count++] = score[j];
  }
  if (count === 0) return 0;
  const sorted = scratch.subarray(0, count).sort();
  return sorted[Math.floor((count - 1) * 0.25)];
}

/**
 * Sharpness: this hop's flux as a fraction of the band's total rise
 * from its minimum over the previous window. ~1 for a hit, ~0 for a
 * swell. `level` is the band (or band sum) the flux came from. For
 * kick the level is the RAW low envelope and the flux the rescaled
 * smoothed flux: smoothing spreads a step attack over `taps` hops,
 * so the plateau's peak frame can sit mid-ramp where smoothed
 * flux/rise is ~1/taps-of-the-rise-so-far and would reject a real
 * sustained-bass attack; raw rise + rescaled flux keeps the ratio
 * ~1 for attacks and ~0.2 for ramps slower than ~150ms.
 */
function sharpness(level: Float64Array, frame: number, flux: number, window: number): number {
  let min = Infinity;
  const lo = Math.max(0, frame - window);
  for (let j = lo; j < frame; j++) if (level[j] < min) min = level[j];
  const rise = level[frame] - (min === Infinity ? level[frame] : min);
  if (rise <= 0) return 0;
  return flux / rise;
}

/** Collapse same-kind candidates inside the refractory, keeping the stronger. */
function applyRefractory(onsets: DrumOnset[]): DrumOnset[] {
  const kept: DrumOnset[] = [];
  for (const onset of onsets) {
    const last = kept[kept.length - 1];
    if (last && onset.timeSeconds - last.timeSeconds < DRUM_REFRACTORY_SECONDS - 1e-9) {
      if (onset.strength > last.strength) kept[kept.length - 1] = onset;
    } else {
      kept.push(onset);
    }
  }
  return kept;
}

/**
 * Classify kick/snare onsets from a native band payload. Pure and
 * total: junk in (null, wrong shapes, NaNs, mismatched lengths)
 * yields [] or a best-effort read of the common prefix — never throws.
 * Result is sorted by time; simultaneous kick+snare both appear.
 */
export function classifyDrumOnsets(payload: unknown): DrumOnset[] {
  const clean = sanitizePayload(payload);
  if (!clean) return [];
  const { hopSeconds: hop, low, mid, high } = clean;

  // Low band: smooth first (sustained-tone RMS ripple), then flux.
  // `lowFlux` is rescaled by the tap count for the ratio gates;
  // `lowFluxRaw` (smoothed scale) is what sharpness/relative gates
  // compare against the smoothed level.
  const taps = Math.max(1, Math.round(LOW_SMOOTH_SECONDS / hop));
  const lowLevel = movingAverage(low, taps);
  const lowFluxRaw = fluxOf(lowLevel);
  const lowFlux = new Float64Array(lowFluxRaw.length);
  for (let i = 0; i < lowFlux.length; i++) lowFlux[i] = lowFluxRaw[i] * taps;
  const midFlux = fluxOf(mid);
  const highFlux = fluxOf(high);
  // Snare score weights high fully, mid half: broadband, high-led.
  const snareScore = new Float64Array(mid.length);
  const midHighLevel = new Float64Array(mid.length);
  for (let i = 0; i < mid.length; i++) {
    snareScore[i] = highFlux[i] + 0.5 * midFlux[i];
    midHighLevel[i] = mid[i] + high[i];
  }

  const peakWindow = Math.max(1, Math.round(PEAK_WINDOW_SECONDS / hop));
  const localWindow = Math.max(peakWindow + 1, Math.round(LOCAL_MEDIAN_WINDOW_SECONDS / hop));
  const sharpWindow = Math.max(2, Math.round(SHARPNESS_WINDOW_SECONDS / hop));
  const scratch = new Float64Array(2 * localWindow + 1);

  // Gate rates: peak RAW flux in a context window around the
  // candidate (see header — same-frame fluxes misread ring-up
  // delays, and the smoothed/rescaled low flux integrates the
  // slow low rise, inflating it against mid/high rates).
  const rawLowFlux = fluxOf(low);
  let globalPeakRate = 0;
  for (const series of [rawLowFlux, midFlux, highFlux]) {
    for (let i = 0; i < series.length; i++) {
      if (series[i] > globalPeakRate) globalPeakRate = series[i];
    }
  }
  const framesFor = (seconds: number) => Math.max(0, Math.round(seconds / hop));
  const peakRateIn = (series: Float64Array, frame: number, back: number, forward: number) => {
    let peak = 0;
    const lo = Math.max(0, frame - back);
    const hi = Math.min(series.length - 1, frame + forward);
    for (let j = lo; j <= hi; j++) if (series[j] > peak) peak = series[j];
    return peak;
  };
  /**
   * Low attack rate in a window: peak raw low delta minus the
   * sustained-tone ripple allowance on the pre-window low level,
   * so ripple over a held sub cannot inflate a snare's low rate
   * into kick territory (and a ripple-only candidate rates ~0).
   */
  const lowRateIn = (frame: number, back: number, forward: number) => {
    const preLevel = lowLevel[Math.max(0, frame - back)];
    return Math.max(
      0,
      peakRateIn(rawLowFlux, frame, back, forward) - LOW_RIPPLE_ALLOWANCE * preLevel,
    );
  };
  const kickBack = framesFor(KICK_CONTEXT_BACK_SECONDS);
  const kickForward = framesFor(KICK_CONTEXT_FORWARD_SECONDS);
  const snareBack = framesFor(SNARE_CONTEXT_BACK_SECONDS);
  const snareForward = framesFor(SNARE_CONTEXT_FORWARD_SECONDS);
  const shapeContext = framesFor(SNARE_SHAPE_CONTEXT_SECONDS);

  const collect = (
    kind: DrumOnsetKind,
    score: Float64Array,
    level: Float64Array,
    sharpFlux: Float64Array,
    relativeRatio: (frame: number) => number,
    gate: (frame: number) => number | null,
  ): DrumOnset[] => {
    const { threshold, peak } = adaptiveThreshold(score);
    if (!Number.isFinite(threshold)) return [];
    const accepted: DrumOnset[] = [];
    for (const { frame, score: value } of peakPick(score, threshold, peakWindow)) {
      const purity = gate(frame);
      if (purity === null) continue;
      // Must stand out from its neighbourhood, not just the track:
      // rejects busy passages where flux is constantly elevated.
      if (value <= 2 * localBaseline(score, frame, localWindow, peakWindow, scratch) + 0.03 * peak) continue;
      if (sharpness(level, frame, sharpFlux[frame], sharpWindow) < SHARPNESS_MIN_RATIO) continue;
      // A real jump relative to what's already sounding, not ripple
      // on a sustained tone/pad.
      if (relativeRatio(frame) < RELATIVE_FLUX_MIN) continue;
      const margin = 0.5 + 0.5 * (1 - threshold / value);
      accepted.push({
        timeSeconds: frame * hop,
        kind,
        strength: clamp01(Math.sqrt(value / peak)),
        confidence: clamp01(margin * (0.6 + 0.4 * purity)),
      });
    }
    return applyRefractory(accepted);
  };

  const kicks = collect(
    'kick',
    lowFlux,
    low,
    lowFlux,
    // Smoothed flux vs smoothed level, UN-rescaled: sustained-tone
    // ripple after smoothing is a few percent of level, while a
    // kick attack's first-hop smoothed rise is ~20% of its own
    // height (≈17% of level even over equally loud sustained bass).
    (frame) => (lowLevel[frame] > 0 ? lowFluxRaw[frame] / lowLevel[frame] : 0),
    (frame) => {
      const l = lowRateIn(frame, kickBack, kickForward);
      if (l < KICK_MIN_GLOBAL_FLUX_SHARE * globalPeakRate) return null;
      const m = peakRateIn(midFlux, frame, kickBack, kickForward);
      const h = peakRateIn(highFlux, frame, kickBack, kickForward);
      const broadband = m + h;
      const total = l + broadband;
      if (total <= 0 || l / total < KICK_MIN_LOW_SHARE) return null;
      // Snare-shaped broadband (mid ≈ high) demands stronger low
      // dominance: that is exactly the realistic-snare signature,
      // whose low share alone sits just under the base gate.
      const shape = Math.max(m, h) > 0 ? Math.min(m, h) / Math.max(m, h) : 0;
      if (
        shape >= KICK_SNARE_SHAPE_MIN_RATIO &&
        l < KICK_MIN_LOW_TO_BROADBAND_SNARE_SHAPED * broadband
      ) {
        return null;
      }
      return clamp01(l / (l + 0.5 * broadband));
    },
  );

  const snares = collect(
    'snare',
    snareScore,
    midHighLevel,
    snareScore,
    (frame) => (midHighLevel[frame] > 0 ? snareScore[frame] / midHighLevel[frame] : 0),
    (frame) => {
      const m = peakRateIn(midFlux, frame, shapeContext, shapeContext);
      const h = peakRateIn(highFlux, frame, shapeContext, shapeContext);
      const broadband = Math.max(m, h) > 0 ? Math.min(m, h) / Math.max(m, h) : 0;
      if (broadband < SNARE_MIN_BROADBAND_RATIO) return null;
      // Low rate over the forward window: the low peak lags the
      // snare frame, and a layered kick's low rate must be counted
      // at its peak, not at the snare's first hop.
      const l = lowRateIn(frame, snareBack, snareForward);
      if (h < SNARE_MIN_HIGH_TO_LOW * l) return null;
      const own = h + 0.5 * m;
      return clamp01(own / (own + 0.5 * l));
    },
  );

  return [...kicks, ...snares].sort(
    (a, b) => a.timeSeconds - b.timeSeconds || (a.kind === b.kind ? 0 : a.kind === 'kick' ? -1 : 1),
  );
}

/**
 * Turn onsets into contiguous MusicalSections covering
 * [regionStartSeconds, regionEndSeconds] (absolute track seconds, the
 * same convention as analysis.buildSections with a start offset):
 * boundaries at the region ends and at every selected onset inside
 * the region, merged so no section is shorter than
 * DRUM_MIN_SECTION_SECONDS (3 frames at 30fps). Section energy is
 * the strongest selected onset inside it (the onset at its closing
 * boundary for a lead-in section with none). Returns null — caller
 * falls back to phrase sections — when the region is invalid/shorter
 * than one minimum section, fewer than 2 selected onsets fall in
 * [start, end), or merging would leave a single section (no cuts).
 */
export function drumSectionsForRegion(
  onsets: DrumOnset[],
  mode: DrumSectionMode,
  regionStartSeconds: number,
  regionEndSeconds: number,
): MusicalSection[] | null {
  if (!Array.isArray(onsets)) return null;
  if (!Number.isFinite(regionStartSeconds) || !Number.isFinite(regionEndSeconds)) return null;
  const start = Math.max(0, regionStartSeconds);
  const end = regionEndSeconds;
  if (end - start < DRUM_MIN_SECTION_SECONDS - 1e-9) return null;

  const usable = onsets
    .filter(
      (o) =>
        o &&
        (mode === 'both' || o.kind === mode) &&
        Number.isFinite(o.timeSeconds) &&
        o.timeSeconds >= start &&
        o.timeSeconds < end,
    )
    .map((o) => ({
      timeSeconds: o.timeSeconds,
      strength: Number.isFinite(o.strength) ? clamp01(o.strength) : 0.5,
    }))
    .sort((a, b) => a.timeSeconds - b.timeSeconds);
  if (usable.length < 2) return null;

  // Keep an interior boundary only if both neighbouring sections can
  // still meet the minimum length; dropped boundaries merge away.
  // A stronger onset inside the minimum window after a weaker
  // boundary REPLACES it (the weak one was likely spurious/pre-echo
  // and must not block the real hit 50ms later); the region start
  // itself is fixed and can never be replaced.
  const boundaries: { timeSeconds: number; strength: number }[] = [
    { timeSeconds: start, strength: Infinity },
  ];
  for (const onset of usable) {
    const t = onset.timeSeconds;
    if (t <= start) continue;
    if (end - t < DRUM_MIN_SECTION_SECONDS - 1e-9) continue;
    const last = boundaries[boundaries.length - 1];
    if (t - last.timeSeconds < DRUM_MIN_SECTION_SECONDS - 1e-9) {
      if (onset.strength > last.strength) {
        boundaries[boundaries.length - 1] = { timeSeconds: t, strength: onset.strength };
      }
      continue;
    }
    boundaries.push({ timeSeconds: t, strength: onset.strength });
  }
  boundaries.push({ timeSeconds: end, strength: 0 });
  if (boundaries.length < 3) return null;

  // Energy per section in one sweep (onsets and boundaries are both
  // sorted): strongest onset inside the section, else the onset at
  // its closing boundary (lead-in), else neutral.
  const sections: MusicalSection[] = [];
  let cursor = 0;
  for (let i = 0; i + 1 < boundaries.length; i++) {
    const sectionStart = boundaries[i].timeSeconds;
    const sectionEnd = boundaries[i + 1].timeSeconds;
    while (cursor < usable.length && usable[cursor].timeSeconds < sectionStart) cursor++;
    let energy: number | null = null;
    let scan = cursor;
    while (scan < usable.length && usable[scan].timeSeconds < sectionEnd) {
      energy = energy === null ? usable[scan].strength : Math.max(energy, usable[scan].strength);
      scan++;
    }
    if (energy === null) {
      // Lead-in: strongest onset at the closing boundary (a
      // simultaneous kick+snare pair counts at its stronger label).
      let closing: number | null = null;
      for (let j = scan; j < usable.length && usable[j].timeSeconds === sectionEnd; j++) {
        closing = closing === null ? usable[j].strength : Math.max(closing, usable[j].strength);
      }
      energy = closing ?? 0.5;
    }
    sections.push({ index: i, startSeconds: sectionStart, endSeconds: sectionEnd, energy });
  }
  return sections;
}

// ---------------------------------------------------------------------------
// Session cache + native loader
//
// The compositor import is LAZY (require inside the loader, not a
// top-level import) on purpose: ./compositor pulls in the native
// module / React Native, which would break compiling this file for
// the Node test suite, and waveform.ts-style top-level import is
// exactly what loudness.ts avoids by staying pure. Metro still
// bundles the literal require; in Node it simply fails and the
// loader resolves null. Treat returned arrays as read-only.
//
// Cache key is the track URI alone: AudioTrack carries no size or
// mtime to key on, and picked songs are copied into the app sandbox
// under their own URI, so a URI naming different audio later in the
// same session would serve stale onsets until LRU eviction. If
// track files ever get overwritten in place, the key must grow a
// size/mtime component (and peek/load callers must pass it).
// ---------------------------------------------------------------------------

declare const require: (id: string) => unknown;

type AnalyzeDrumBands = (uri: string) => Promise<DrumBandPayload | null>;

interface ResolvedAnalyzer {
  analyze: AnalyzeDrumBands;
  /** Native module linked? Absent export = assume yes. */
  isAvailable: (() => boolean) | null;
}

let resolvedAnalyzer: ResolvedAnalyzer | null | undefined;
/** Test seam override; undefined = resolve for real. */
let analyzerOverride: AnalyzeDrumBands | null | undefined;

function resolveAnalyzer(): ResolvedAnalyzer | null {
  if (analyzerOverride !== undefined) {
    return analyzerOverride ? { analyze: analyzerOverride, isAvailable: null } : null;
  }
  if (resolvedAnalyzer !== undefined) return resolvedAnalyzer;
  try {
    const mod = require('./compositor') as {
      analyzeDrumBands?: unknown;
      isCompositorAvailable?: unknown;
    };
    // Only cache a real function: an older native build without the
    // export must not pin "unavailable" for the whole session.
    if (typeof mod.analyzeDrumBands === 'function') {
      resolvedAnalyzer = {
        analyze: mod.analyzeDrumBands as AnalyzeDrumBands,
        isAvailable:
          typeof mod.isCompositorAvailable === 'function'
            ? (mod.isCompositorAvailable as () => boolean)
            : null,
      };
      return resolvedAnalyzer;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Per-track analysis state, for honest UI copy instead of one
 * conflated "not ready":
 * - idle: never attempted (or evicted from the session cache)
 * - pending: analysis in flight — "shuffle again in a moment"
 * - ready: onsets cached (possibly []: heard, no clear drums)
 * - unavailable: no native engine in this build — retrying the
 *   same build cannot help
 * - failed: engine present but this file didn't decode; passive
 *   retries are suppressed for DRUM_ONSETS_RETRY_COOLDOWN_MS,
 *   an explicit loadDrumOnsets(uri, { force: true }) retries now
 */
export type DrumOnsetsStatus = 'idle' | 'pending' | 'ready' | 'unavailable' | 'failed';

/** How long a decode failure suppresses passive re-decode attempts. */
export const DRUM_ONSETS_RETRY_COOLDOWN_MS = 60_000;

const MAX_CACHED_TRACKS = 24;
const onsetsInFlight = new Map<string, Promise<DrumOnset[] | null>>();
const onsetsResolved = new Map<string, DrumOnset[]>();
const statusByUri = new Map<string, DrumOnsetsStatus>();
const failedAtByUri = new Map<string, number>();
const MAX_TRACKED_STATUSES = 128;

function setStatus(uri: string, status: DrumOnsetsStatus): void {
  statusByUri.delete(uri);
  statusByUri.set(uri, status);
  while (statusByUri.size > MAX_TRACKED_STATUSES) {
    const oldest = statusByUri.keys().next().value as string;
    if (oldest === uri || onsetsResolved.has(oldest) || onsetsInFlight.has(oldest)) break;
    statusByUri.delete(oldest);
    failedAtByUri.delete(oldest);
  }
}

/** Current analysis state for a track (see DrumOnsetsStatus). */
export function drumOnsetsStatus(uri: string): DrumOnsetsStatus {
  if (typeof uri !== 'string' || uri.length === 0) return 'idle';
  if (onsetsResolved.has(uri)) return 'ready';
  if (onsetsInFlight.has(uri)) return 'pending';
  return statusByUri.get(uri) ?? 'idle';
}

export interface LoadDrumOnsetsOptions {
  /**
   * Explicit user-driven retry: bypass the failure cooldown.
   * Passive warm-ups must NOT set this — that is what stops a bad
   * file re-decoding on every editor mount.
   */
  force?: boolean;
}

/**
 * Load (and session-cache) a track's drum onsets. Concurrent callers
 * share one native analysis. Resolves null when the engine is
 * unavailable or decoding fails. A successful result (including []
 * for a track with no detectable drums) is cached for the session;
 * a failure is negative-cached for DRUM_ONSETS_RETRY_COOLDOWN_MS
 * (passive calls resolve null without re-decoding; { force: true }
 * retries immediately). NEVER rejects.
 */
export function loadDrumOnsets(
  uri: string,
  options?: LoadDrumOnsetsOptions,
): Promise<DrumOnset[] | null> {
  if (typeof uri !== 'string' || uri.length === 0) return Promise.resolve(null);
  const resolved = onsetsResolved.get(uri);
  if (resolved) {
    onsetsResolved.delete(uri);
    onsetsResolved.set(uri, resolved);
    return Promise.resolve(resolved);
  }
  const inFlight = onsetsInFlight.get(uri);
  if (inFlight) return inFlight;
  if (!options?.force) {
    const failedAt = failedAtByUri.get(uri);
    if (failedAt !== undefined && Date.now() - failedAt < DRUM_ONSETS_RETRY_COOLDOWN_MS) {
      return Promise.resolve(null);
    }
  }
  const promise = (async (): Promise<DrumOnset[] | null> => {
    try {
      const resolvedAnalyzerNow = resolveAnalyzer();
      if (!resolvedAnalyzerNow || resolvedAnalyzerNow.isAvailable?.() === false) {
        setStatus(uri, 'unavailable');
        return null;
      }
      setStatus(uri, 'pending');
      const payload = await resolvedAnalyzerNow.analyze(uri);
      if (!payload) {
        setStatus(uri, 'failed');
        failedAtByUri.set(uri, Date.now());
        return null;
      }
      const onsets = classifyDrumOnsets(payload);
      failedAtByUri.delete(uri);
      setStatus(uri, 'ready');
      onsetsResolved.delete(uri);
      onsetsResolved.set(uri, onsets);
      while (onsetsResolved.size > MAX_CACHED_TRACKS) {
        const oldest = onsetsResolved.keys().next().value as string;
        onsetsResolved.delete(oldest);
        onsetsInFlight.delete(oldest);
        if (oldest !== uri) statusByUri.delete(oldest);
      }
      return onsets;
    } catch {
      setStatus(uri, 'failed');
      failedAtByUri.set(uri, Date.now());
      return null;
    }
  })();
  onsetsInFlight.set(uri, promise);
  // Cleanup via .then, not finally inside the async body: the
  // unavailable path resolves synchronously, so a finally would run
  // BEFORE the map set above and leave a stale in-flight entry
  // pinning the track at 'pending' forever.
  void promise.then(() => {
    if (onsetsInFlight.get(uri) === promise) onsetsInFlight.delete(uri);
  });
  return promise;
}

/**
 * Fire-and-forget warm-up (e.g. at track selection). Passive: it
 * respects the failure cooldown. Never throws.
 */
export function warmUpDrumOnsets(uri: string): void {
  try {
    void loadDrumOnsets(uri);
  } catch {
    // loadDrumOnsets already never rejects; belt and braces.
  }
}

/**
 * Synchronous peek: cached onsets only, null if not loaded (yet).
 * Touches the LRU — a track being shuffled on is not eviction fodder.
 */
export function peekDrumOnsets(uri: string): DrumOnset[] | null {
  if (typeof uri !== 'string') return null;
  const resolved = onsetsResolved.get(uri);
  if (!resolved) return null;
  onsetsResolved.delete(uri);
  onsetsResolved.set(uri, resolved);
  return resolved;
}

/**
 * Test seam (tests/drum-onsets.test.cjs): inject a fake analyser
 * (or null for "unavailable") and reset all loader state. Pass
 * undefined to restore real resolution. App code must not call this.
 */
export function __setDrumBandAnalyzerForTests(
  analyze: AnalyzeDrumBands | null | undefined,
): void {
  analyzerOverride = analyze;
  onsetsInFlight.clear();
  onsetsResolved.clear();
  statusByUri.clear();
  failedAtByUri.clear();
}
