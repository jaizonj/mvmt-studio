/**
 * Person-mask temporal consistency — pure decision logic
 * (docs/audits/ai-isolation-temporal.md).
 *
 * Mirrored in PersonMaskEngine.swift (emaAlpha / isSceneCut /
 * classifyDropouts / midpointForwardWeight / provider frame
 * selection), which is the side that renders; this side exists so
 * the thresholds and time mapping are unit-tested. Keep the two in
 * sync — a constant changed here must change there, and the mask
 * recipe version must bump so stale caches miss.
 *
 * Invariant: a mask is a function of TAKE-LOCAL SOURCE TIME only.
 * Trim/speed/shuffle/transition head+extension all fold into
 * sourceTime = sourceStart + (compositionTime - segmentCompStart)
 * * speed, the same expression that picks the video frame, so the
 * matte cannot drift from the body by construction.
 */

export const MASK_TEMPORAL = {
  /** EMA alpha on a still pixel (strong smoothing, kills boil). */
  emaAlphaStill: 0.35,
  /** EMA alpha at/above emaFlowSpanPx of flow (trust current). */
  emaAlphaFast: 0.85,
  /** Flow magnitude (mask px/sample) where alpha saturates. */
  emaFlowSpanPx: 20,
  /** Alpha when flow is missing/invalid: no warp to trust, so
   *  lean on the current frame instead of ghosting history. */
  emaAlphaNoFlow: 0.75,
  /** Alpha ceiling when warped history strongly disagrees with
   *  the (median-filtered) current mask: history is wrong
   *  (occlusion reveal, hair whip), suppress the ghost. */
  emaAlphaDisagree: 0.95,
  /** Warped mean-abs-diff (0..255) that alone means scene cut. */
  cutDiffThreshold: 28,
  /** Lower diff that means cut when area also jumps hard. */
  cutDiffWithAreaJump: 14,
  /** |curr-prev| / max(curr,prev) above this = hard area jump. */
  cutAreaJumpRatio: 0.375,
  /** Lower diff that means cut when flow is self-inconsistent. */
  cutDiffWithFlowInconsistency: 12,
  /** Mean forward-backward flow error (mask px) at a cut. */
  cutFbErrorPx: 6,
  /** Sample area below this fraction of both-side reference
   *  area = Vision dropout (partial dropouts included). */
  dropoutAreaRatio: 0.5,
  /** Reference area floor: below this there is no person whose
   *  disappearance could be a dropout. */
  dropoutFloorArea: 0.01,
  /** How far (samples) a dropout may borrow a repair neighbour. */
  dropoutRepairReach: 4,
} as const;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function smoothstep01(t: number): number {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
}

/**
 * Motion-adaptive, confidence-weighted EMA alpha for one pixel.
 * `disagreement` is |current - warpedHistory| / 255 AFTER
 * median-of-3, so a large value is a sustained change (the median
 * already killed single-frame boil), not noise.
 */
export function emaAlpha(
  flowMagnitudePx: number,
  flowValid: boolean,
  disagreement: number,
): number {
  const base = flowValid
    ? MASK_TEMPORAL.emaAlphaStill +
      (MASK_TEMPORAL.emaAlphaFast - MASK_TEMPORAL.emaAlphaStill) *
        smoothstep01(
          (Number.isFinite(flowMagnitudePx) ? Math.max(0, flowMagnitudePx) : 0) /
            MASK_TEMPORAL.emaFlowSpanPx,
        )
    : MASK_TEMPORAL.emaAlphaNoFlow;
  const d = Number.isFinite(disagreement) ? clamp01(disagreement) : 0;
  if (d <= 0.45) return base;
  const boost = smoothstep01((d - 0.45) / 0.4);
  return base + (MASK_TEMPORAL.emaAlphaDisagree - base) * boost;
}

/** Confidence in a flow warp from its forward-backward error. */
export function flowConfidence(fbErrorPx: number): number {
  const err = Number.isFinite(fbErrorPx) ? Math.max(0, fbErrorPx) : 0;
  return 1 / (1 + err / 3);
}

/**
 * Weight of the forward warp in a flow-warped midpoint.
 * Where both warps agree the weight barely matters; where they
 * disagree (occlusion boundary) it sharpens toward the warp
 * whose flow is forward-backward consistent, instead of the
 * half-strength double edge a plain 50/50 average bakes in.
 * A missing flow side gets zero weight; both missing = plain
 * alpha blend (the documented fallback).
 */
export function midpointForwardWeight(
  fbErrorForwardPx: number,
  fbErrorBackwardPx: number,
  warpDisagreement: number,
  forwardValid: boolean = true,
  backwardValid: boolean = true,
): number {
  if (!forwardValid && !backwardValid) return 0.5;
  if (!forwardValid) return 0;
  if (!backwardValid) return 1;
  const confF = flowConfidence(fbErrorForwardPx);
  const confB = flowConfidence(fbErrorBackwardPx);
  const w = confF / (confF + confB);
  const d = Number.isFinite(warpDisagreement) ? clamp01(warpDisagreement) : 0;
  return Math.min(0.95, Math.max(0.05, 0.5 + (w - 0.5) * (1 + d)));
}

export interface SceneCutInput {
  /** Mean |current - warpedHistory| (0..255). MUST be measured
   *  against the motion-compensated history: against the raw
   *  previous mask, ordinary fast dance exceeds any cut
   *  threshold and resets the EMA exactly when smoothing is
   *  needed most (the pre-v4 bug). */
  warpedMeanAbsDiff: number;
  prevArea: number;
  currArea: number;
  /** Mean forward-backward flow error for the interval, mask px. */
  meanFbErrorPx: number;
  flowValid: boolean;
}

export function isMaskSceneCut(input: SceneCutInput): boolean {
  const diff = Number.isFinite(input.warpedMeanAbsDiff)
    ? input.warpedMeanAbsDiff
    : 255;
  if (diff > MASK_TEMPORAL.cutDiffThreshold) return true;
  const prev = Math.max(0, input.prevArea || 0);
  const curr = Math.max(0, input.currArea || 0);
  const jump = Math.abs(curr - prev) / Math.max(prev, curr, 1e-9);
  if (
    diff > MASK_TEMPORAL.cutDiffWithAreaJump &&
    jump > MASK_TEMPORAL.cutAreaJumpRatio &&
    Math.max(prev, curr) > 0.02
  ) {
    return true;
  }
  if (
    input.flowValid &&
    input.meanFbErrorPx > MASK_TEMPORAL.cutFbErrorPx &&
    diff > MASK_TEMPORAL.cutDiffWithFlowInconsistency
  ) {
    return true;
  }
  return false;
}

export interface DropoutClassification {
  dropout: boolean[];
  /** Nearest non-dropout sample index to the left, -1 if none
   *  within reach. */
  left: number[];
  right: number[];
  /** Area with dropout samples replaced by their repair
   *  neighbours' mean — cut/area-jump logic must read this, not
   *  raw areas, or one dropout triggers two EMA resets. */
  effectiveAreas: number[];
}

/**
 * Classify Vision dropouts from per-sample mask areas.
 * Reference area per side is the max of the two nearest samples
 * on that side, so a two-sample dropout still sees the person on
 * both sides, while a genuine entrance/exit/crouch (sustained on
 * one side) keeps a low reference on that side and is untouched.
 * `held` samples (segmentation failed, previous mask copied) are
 * always dropouts: their area is fabricated.
 */
export function classifyMaskDropouts(
  areas: readonly number[],
  held: readonly boolean[] = [],
): DropoutClassification {
  const n = areas.length;
  const dropout = new Array<boolean>(n).fill(false);
  for (let i = 0; i < n; i += 1) {
    if (held[i]) {
      dropout[i] = true;
      continue;
    }
    const leftRef = Math.max(areas[i - 1] ?? 0, areas[i - 2] ?? 0);
    const rightRef = Math.max(areas[i + 1] ?? 0, areas[i + 2] ?? 0);
    const hasLeft = i > 0;
    const hasRight = i < n - 1;
    if (!hasLeft || !hasRight) continue;
    const floor = Math.min(leftRef, rightRef);
    dropout[i] =
      floor > MASK_TEMPORAL.dropoutFloorArea &&
      areas[i] < MASK_TEMPORAL.dropoutAreaRatio * floor;
  }
  const left = new Array<number>(n).fill(-1);
  const right = new Array<number>(n).fill(-1);
  for (let i = 0; i < n; i += 1) {
    for (let j = i - 1; j >= Math.max(0, i - MASK_TEMPORAL.dropoutRepairReach); j -= 1) {
      if (!dropout[j]) {
        left[i] = j;
        break;
      }
    }
    for (
      let j = i + 1;
      j <= Math.min(n - 1, i + MASK_TEMPORAL.dropoutRepairReach);
      j += 1
    ) {
      if (!dropout[j]) {
        right[i] = j;
        break;
      }
    }
  }
  const effectiveAreas = areas.map((area, i) => {
    if (!dropout[i]) return area;
    const refs = [left[i], right[i]].filter((j) => j >= 0);
    if (refs.length === 0) return area;
    return refs.reduce((sum, j) => sum + areas[j], 0) / refs.length;
  });
  return { dropout, left, right, effectiveAreas };
}

/** Median of the forward EMA, backward EMA and current median
 *  mask at one pixel: kills a one-sided ghost (the other two
 *  estimates agree against it) without diluting agreed edges
 *  the way a plain bidirectional average does. */
export function combineBidirectional(
  forward: number,
  backward: number,
  current: number,
): number {
  return Math.max(
    Math.min(forward, backward),
    Math.min(Math.max(forward, backward), current),
  );
}

/** Take-local source time for a composition time in one segment. */
export function maskSourceTime(input: {
  sourceStartSeconds: number;
  compositionTimeSeconds: number;
  segmentCompStartSeconds: number;
  speed: number;
}): number {
  return (
    input.sourceStartSeconds +
    (input.compositionTimeSeconds - input.segmentCompStartSeconds) * input.speed
  );
}

/**
 * Mean sample-phase offset (actual frame pts minus nominal grid
 * time), clamped per sample and overall. Sampling picks the
 * first frame at/after each grid time, so a source whose fps is
 * not a multiple of the sample rate (24/25fps imports) bakes a
 * systematic mask lead of up to one source frame; the provider
 * subtracts this measured phase instead. Aligned 30/60fps
 * capture measures ~0 and is untouched.
 */
export function estimateSamplePhase(
  phasesSeconds: readonly number[],
  sampleFps: number,
): number {
  if (phasesSeconds.length === 0 || !(sampleFps > 0)) return 0;
  const perSampleCap = 1 / sampleFps;
  const mean =
    phasesSeconds.reduce(
      (sum, phase) =>
        sum +
        (Number.isFinite(phase)
          ? Math.min(perSampleCap, Math.max(-perSampleCap, phase))
          : 0),
      0,
    ) / phasesSeconds.length;
  const cap = 0.5 / sampleFps;
  return Math.min(cap, Math.max(-cap, mean));
}

export interface ProviderFrameSelection {
  lower: number;
  upper: number;
  fraction: number;
  /** True when the interval crosses a baked scene cut: snap to
   *  the nearer side instead of dissolve-blending two shots
   *  into a one-frame ghost person. */
  snap: boolean;
}

/** Baked-frame bracketing for a take-local source time. */
export function providerFrameSelection(input: {
  sourceTimeSeconds: number;
  bakedFps: number;
  frameCount: number;
  samplePhaseSeconds?: number;
  cutFrames?: ReadonlySet<number> | readonly number[];
}): ProviderFrameSelection {
  const frameCount = Math.max(1, Math.floor(input.frameCount) || 1);
  const bakedFps = input.bakedFps > 0 ? input.bakedFps : 30;
  const phase = Number.isFinite(input.samplePhaseSeconds)
    ? (input.samplePhaseSeconds as number)
    : 0;
  const time = Number.isFinite(input.sourceTimeSeconds)
    ? input.sourceTimeSeconds
    : 0;
  const frameFloat = Math.min(
    frameCount - 1,
    Math.max(0, (time - phase) * bakedFps),
  );
  const lower = Math.floor(frameFloat);
  const upper = Math.min(lower + 1, frameCount - 1);
  const cuts =
    input.cutFrames instanceof Set
      ? input.cutFrames
      : new Set(input.cutFrames ?? []);
  return {
    lower,
    upper,
    fraction: frameFloat - lower,
    snap: upper !== lower && cuts.has(upper),
  };
}
