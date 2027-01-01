import type { AspectRatioId, MusicalSection, ShuffleFrequency } from '../types';
import { SHUFFLE_FREQUENCY_LENGTHS } from '../types';
import { buildSections, subdivideSections } from './analysis';
import {
  DEFAULT_FPS,
  emptyEdl,
  layoutSegments,
  secondsToFrames,
  sourceFrameForTimelineFrame,
  takeSyncOffsetSeconds,
  validateEdl,
  type AssetMeasure,
  type Edl,
  type EdlValidation,
} from './edl';
import { renderCanvasForAspect } from './framing';
import { generateShuffle, seededRandom, type ShuffleSlot } from './shuffle';

/**
 * Shuffle → EDL bridge (Overhaul Wave 1).
 *
 * The shuffle engine (src/lib/shuffle.ts) works in SECONDS and musical
 * sections; the rest of the overhauled app works on the canonical EDL
 * (src/lib/edl.ts) in INTEGER FRAMES. This module is the only place the
 * two meet:
 *
 *   sections ──subdivide──▶ generateShuffle ──slots──▶ frame conversion ──▶ Edl
 *   onsetSections ──verbatim, long gaps hybrid-subdivided──▶ generateShuffle ──▶ …
 *
 * The engine path mirrors src/app/shuffle.tsx's handleShuffle exactly
 * (same subdivision, same minShotSeconds = frequency length, same 32
 * candidates, same previousSequence novelty input) so the screen and any
 * future caller produce identical edits from identical inputs. When a
 * `seed` is supplied the whole pipeline is deterministic: same inputs ⇒
 * byte-for-byte identical EDL (segment ids are positional, no clocks,
 * no Math.random).
 *
 * This module produces an UNVALIDATED edit — run it through
 * `validateAgainstAssets` (or validateEdl with native measures) before
 * handing it to a player or the exporter, per the EDL contract.
 *
 * A shuffle is a NEW cut: its segments carry no per-cut mask
 * override (`maskEnabled` absent = inherit each take's plate).
 * Overrides belong to the cut they were set on and do not
 * survive a re-shuffle — segment identity does not either
 * (ids here are positional). Rhythm re-cuts are the opposite:
 * they split existing segments, so editModes.ts preserves the
 * override wherever a piece keeps its segment's take.
 */

/**
 * The take shape this bridge needs. Structurally compatible with the
 * app's `Take` (src/types.ts) plus the analysis energy the screen
 * currently computes separately — the store integration wave adapts.
 */
export interface ShuffleEdlTake {
  id: string;
  /** Overall energy 0..1 for the shuffle engine. Defaults to 0.5. */
  energy?: number;
  /** Optional per-section energy; overrides `energy` where present. */
  energyBySection?: number[];
  /**
   * Absolute track time (seconds) at which this take's recording window
   * began — `Take.trackOffsetSeconds`. The base of the sync mapping.
   */
  trackOffsetSeconds: number;
  /**
   * Optional MEASURED sync correction in seconds (positive = capture
   * actually started late) — `Take.syncOffsetSeconds`. Consumed only
   * through `takeSyncOffsetSeconds` (src/lib/edl.ts), never inline.
   */
  syncOffsetSeconds?: number;
  /**
   * Optional manual sync calibration in integer frames at the project
   * fps — `Take.syncAdjustFrames`. Added inside the shared offset
   * function, like the measured correction.
   */
  syncAdjustFrames?: number;
  /**
   * Recorded length in seconds. Only used to size the fallback section
   * grid when the caller supplies no sections.
   */
  durationSeconds?: number;
}

export interface BuildEdlFromShuffleInput {
  /** Base (phrase-length) sections over the region, in absolute track time. May be empty — see fallback below. */
  sections: MusicalSection[];
  /**
   * Optional drum-onset sections over the region, in absolute track
   * time: contiguous sections whose boundaries are detected onsets
   * (kicks), covering the region like `sections` does. When provided
   * and usable, they REPLACE the subdivided phrase sections as the
   * engine input. The pace (`frequency`) still gates shot length:
   * `minShotSeconds` stays the pace target, so the engine's
   * accumulate-and-close windows cut on the first onset at/after the
   * pace length (its random window-merging may skip an onset, and
   * no shot but a possible final tail is shorter than the pace).
   * One exception to "boundaries are onsets": a sparse section
   * (≥1.5× the pace, ≥1.75× at rapid pace where 1.5× is an
   * ordinary dotted-beat gap — a breakdown, a quiet intro) is
   * hybrid-subdivided into pieces of at most 1.25× the pace ENDING
   * on its onset boundary, so a 13s onset gap at Normal pace
   * becomes ~2s shots landing back on the next onset instead of
   * one giant shot — including a gap of exactly 2× the pace (4s at
   * Normal), which subdivides into two pace pieces. The engine's
   * random window-merging (cap 2.2× min-shot) would happily
   * re-merge those pieces into the giant shot — its scoring
   * rewards the variety, so the winner essentially always does —
   * therefore any resulting slot longer than 1.25× the pace that
   * spans a subdivided piece boundary is split back at those
   * boundaries after the engine runs (see splitMergedSparseSlots).
   * Absent, null, or degenerate onset sections (fewer than 2,
   * non-contiguous, sub-0.1s, non-finite, or not covering the
   * region) fall back to the legacy beat path, byte-identical to
   * before.
   */
  onsetSections?: MusicalSection[] | null;
  /**
   * Absolute track time where the used region ends, when the caller
   * knows it. Only used to verify onsetSections actually cover the
   * region (their end must match); absent, only the start coverage
   * against `regionStartSeconds` is checked.
   */
  regionEndSeconds?: number;
  takes: ShuffleEdlTake[];
  frequency: ShuffleFrequency;
  /** Deterministic seed. When provided, the same inputs reproduce the same EDL byte-for-byte. */
  seed?: number;
  /** Take-id sequence of the previous edit, so successive shuffles differ. */
  previousSequence?: string[];
  /** Absolute track time (seconds) where the used region starts. Slot times are made relative to this. */
  regionStartSeconds: number;
  /** Master track URI for the EDL's audio (null = silent project). */
  audioUri: string | null;
  /** Project output canvas. Defaults to the EDL default (1080×1920). */
  canvas?: { width: number; height: number };
  /** Output aspect mode (Editor → Frame); absent = '9:16'. A
   *  non-default mode pins the built EDL's canvas to the mode's
   *  exact export resolution, whatever `canvas` says. */
  aspect?: AspectRatioId;
}

export interface ShuffleEdlInfo {
  /** Engine score of the winning candidate (internal — the UI never shows it). */
  score: number;
  candidatesEvaluated: number;
  isRepeatOfPrevious: boolean;
  /** Winning take-id sequence, in slot order — feed back as `previousSequence` next time. */
  takeSequence: string[];
}

export interface BuildEdlFromShuffleResult {
  edl: Edl;
  /** Null when no shuffle could be generated (no sections, or fewer than 2 takes). The EDL is then empty. */
  shuffleInfo: ShuffleEdlInfo | null;
}

/**
 * Onset sections are usable only as a clean contiguous tiling of
 * the region: at least 2 sections (one section = no cuts, which
 * must not silently replace the beat grid with a single shot),
 * finite, every section at least 0.1s (anything shorter is
 * detector noise, not a kick), each starting where the previous
 * ended, starting at the region start and — when the caller
 * supplies it — ending at the region end. Energies are clamped to
 * 0..1 and sections re-indexed on the way through. Anything else
 * returns null and the caller takes the legacy beat path — a
 * malformed onset grid must never produce gaps, overlaps, stub
 * shots, or a cut that covers only part of the region.
 */
const ONSET_COVERAGE_TOLERANCE_SECONDS = 0.1;

function usableOnsetSections(
  onsetSections: MusicalSection[] | null | undefined,
  regionStartSeconds: number,
  regionEndSeconds: number | undefined,
): MusicalSection[] | null {
  if (!Array.isArray(onsetSections) || onsetSections.length < 2) return null;
  if (!Number.isFinite(regionStartSeconds)) return null;
  const expectedStart = Math.max(0, regionStartSeconds);
  if (
    !onsetSections[0] ||
    !Number.isFinite(onsetSections[0].startSeconds) ||
    Math.abs(onsetSections[0].startSeconds - expectedStart) >
    ONSET_COVERAGE_TOLERANCE_SECONDS + 1e-9
  ) {
    return null;
  }
  if (regionEndSeconds !== undefined) {
    if (!Number.isFinite(regionEndSeconds)) return null;
    const lastEnd = onsetSections[onsetSections.length - 1]?.endSeconds;
    if (
      typeof lastEnd !== 'number' ||
      !Number.isFinite(lastEnd) ||
      Math.abs(lastEnd - regionEndSeconds) > ONSET_COVERAGE_TOLERANCE_SECONDS + 1e-9
    ) {
      return null;
    }
  }
  const out: MusicalSection[] = [];
  for (let i = 0; i < onsetSections.length; i++) {
    const section = onsetSections[i];
    if (
      !section ||
      !Number.isFinite(section.startSeconds) ||
      !Number.isFinite(section.endSeconds) ||
      !Number.isFinite(section.energy)
    ) {
      return null;
    }
    // 1e-9 slack: a nominal 0.1s section (0.3 − 0.2) must not
    // fall back on float representation alone.
    if (section.endSeconds - section.startSeconds < 0.1 - 1e-9) return null;
    if (i > 0 && Math.abs(section.startSeconds - onsetSections[i - 1].endSeconds) > 1e-6) {
      return null;
    }
    out.push({
      index: i,
      startSeconds: section.startSeconds,
      endSeconds: section.endSeconds,
      energy: Math.min(1, Math.max(0, section.energy)),
    });
  }
  return out;
}

/**
 * Sparse-gap subdivision thresholds, as multiples of the pace: a
 * section at least 1.5× pace subdivides into pieces of at most
 * 1.25× pace (ceil(length / 1.25·pace) pieces, each at least
 * ~0.75× pace), so no sparse shot needs to exceed ~1.25× pace.
 * Exactly 2× pace (4s at Normal) subdivides into two pace pieces;
 * a section under 1.5× pace stays a single onset-to-onset shot
 * (at most 1.5× pace). At rapid pace the threshold rises to
 * 1.75×: 1.5× of 0.5s is an ordinary dotted-beat onset gap, not
 * a breakdown, and subdividing those would put cuts off-onset in
 * dense material. Pieces can be shorter than the pace (the
 * engine's min-shot accumulate would merge them back), which is
 * why the piece boundaries are returned for the post-engine split.
 */
const SPARSE_SECTION_PACE_MULTIPLE = 1.5;
const SPARSE_SECTION_RAPID_PACE_MULTIPLE = 1.75;
/** Paces under this (rapid, 0.5s) use the higher sparse threshold. */
const SPARSE_RAPID_PACE_CEILING_SECONDS = 1;
const SPARSE_PIECE_MAX_PACE_MULTIPLE = 1.25;
/** Shortest part the post-engine split will cut (fraction of pace). */
const SPARSE_SPLIT_MIN_PACE_FRACTION = 0.5;

/**
 * Hybrid grid for sparse onsets (see thresholds above): the last
 * piece ends exactly on the section's onset boundary. Returns the
 * engine sections plus every subdivided piece edge (starts and
 * ends) as split boundaries for splitMergedSparseSlots. Sections
 * within 1.75× pace pass through untouched — their boundaries
 * stay pure onsets and are never split points.
 */
function subdivideLongOnsetSections(
  onsetSections: MusicalSection[],
  paceSeconds: number,
): { sections: MusicalSection[]; splitBoundaries: number[] } {
  if (!Number.isFinite(paceSeconds) || paceSeconds <= 0) {
    return { sections: onsetSections, splitBoundaries: [] };
  }
  const sparseMultiple =
    paceSeconds < SPARSE_RAPID_PACE_CEILING_SECONDS
      ? SPARSE_SECTION_RAPID_PACE_MULTIPLE
      : SPARSE_SECTION_PACE_MULTIPLE;
  const out: MusicalSection[] = [];
  const splitBoundaries: number[] = [];
  for (const section of onsetSections) {
    const length = section.endSeconds - section.startSeconds;
    if (length < sparseMultiple * paceSeconds - 1e-9) {
      out.push({ ...section, index: out.length });
      continue;
    }
    const pieces = Math.max(
      2,
      Math.ceil(length / (SPARSE_PIECE_MAX_PACE_MULTIPLE * paceSeconds) - 1e-9),
    );
    const pieceLength = length / pieces;
    for (let i = 0; i < pieces; i++) {
      const startSeconds = section.startSeconds + i * pieceLength;
      const endSeconds =
        i === pieces - 1 ? section.endSeconds : section.startSeconds + (i + 1) * pieceLength;
      out.push({ index: out.length, startSeconds, endSeconds, energy: section.energy });
      splitBoundaries.push(startSeconds, endSeconds);
    }
  }
  return { sections: out, splitBoundaries };
}

/**
 * Undo the engine's re-merge of subdivided sparse pieces. The
 * engine randomly merges adjacent windows up to 2.2× min-shot and
 * its scoring rewards the length variety, so with repeated 4s
 * sections at Normal pace the winning candidate essentially
 * always contains a re-merged 4s shot (verified over 50 seeds:
 * subdivision alone never kept shots ≤2.5s, and retrying with
 * derived seeds never helped either). Any slot longer than
 * 1.25× pace spanning a subdivided piece boundary is therefore
 * split back at those boundaries, greedily left to right, never
 * cutting a part shorter than 0.5× pace. The first part keeps the
 * engine's take; later parts take the best energy-matching take
 * that differs from the previous part (deterministic, input-order
 * tie-break), judged against the engine section the part starts
 * in. Slots at or under the cap, and over-cap slots with no piece
 * boundary inside (dense onset accumulation), pass through
 * untouched — so a part can still exceed the cap when it spans
 * dense sections plus a piece with no boundary in between.
 */
function splitMergedSparseSlots(
  slots: ShuffleSlot[],
  engineSections: MusicalSection[],
  splitBoundaries: number[],
  takes: ShuffleEdlTake[],
  paceSeconds: number,
): ShuffleSlot[] {
  if (splitBoundaries.length === 0 || takes.length < 2) return slots;
  const cap = SPARSE_PIECE_MAX_PACE_MULTIPLE * paceSeconds;
  const minPart = SPARSE_SPLIT_MIN_PACE_FRACTION * paceSeconds;
  const boundaries = [...new Set(splitBoundaries)].sort((a, b) => a - b);
  const sectionAt = (timeSeconds: number): MusicalSection | undefined =>
    engineSections.find((s) => timeSeconds >= s.startSeconds && timeSeconds < s.endSeconds) ??
    engineSections[engineSections.length - 1];
  const pickTake = (
    partStart: number,
    previousTakeId: string,
    nextSlotTakeId: string | undefined,
  ): string => {
    const section = sectionAt(partStart);
    let bestId = previousTakeId;
    let bestScore = -Infinity;
    for (const take of takes) {
      if (take.id === previousTakeId) continue;
      // Avoid running into the following slot's take as well when
      // a third take exists (with two takes it is unavoidable).
      if (take.id === nextSlotTakeId && takes.length > 2) continue;
      const takeEnergy =
        (section ? take.energyBySection?.[section.index] : undefined) ?? take.energy ?? 0.5;
      const score = -Math.abs((section?.energy ?? 0.5) - takeEnergy);
      if (score > bestScore) {
        bestScore = score;
        bestId = take.id;
      }
    }
    return bestId;
  };

  const out: ShuffleSlot[] = [];
  for (let slotIndex = 0; slotIndex < slots.length; slotIndex++) {
    const slot = slots[slotIndex];
    const length = slot.endSeconds - slot.startSeconds;
    const interior = boundaries.filter(
      (b) => b > slot.startSeconds + 1e-9 && b < slot.endSeconds - 1e-9,
    );
    if (length <= cap + 1e-9 || interior.length === 0) {
      out.push(slot);
      continue;
    }
    let partStart = slot.startSeconds;
    let partTakeId = slot.takeId;
    for (const boundary of interior) {
      if (boundary - partStart < minPart - 1e-9) continue;
      if (slot.endSeconds - boundary < minPart - 1e-9) continue;
      out.push({ takeId: partTakeId, startSeconds: partStart, endSeconds: boundary });
      partStart = boundary;
      partTakeId = pickTake(partStart, partTakeId, slots[slotIndex + 1]?.takeId);
    }
    out.push({ takeId: partTakeId, startSeconds: partStart, endSeconds: slot.endSeconds });
  }
  return out;
}

export function buildEdlFromShuffle(input: BuildEdlFromShuffleInput): BuildEdlFromShuffleResult {
  const { sections, onsetSections, takes, frequency, seed, previousSequence, regionStartSeconds, regionEndSeconds, audioUri, canvas, aspect } = input;
  const fps = DEFAULT_FPS;
  const targetLength = SHUFFLE_FREQUENCY_LENGTHS[frequency];

  // Engine path — mirrors the Shuffle screen: sampled sections are
  // phrase-length, so subdivide them to the frequency's cut length
  // (energies inherited); with no sampled sections, build the grid at
  // the target length directly, sized by the longest take (takes were
  // recorded over this region, so their length bounds it).
  //
  // Drum-onset mode: onset sections go to the engine as-is, except
  // sparse sections (≥1.5× pace, ≥1.75× at rapid), which subdivide
  // into ≤1.25×-pace pieces ending on the onset (sparse onsets
  // must not collapse the cut into one giant shot — exactly 2×
  // pace included). The pace also applies below as
  // minShotSeconds — a minimum-shot gate (cut on the first onset
  // at/after the pace length), not a slicing length. After the
  // engine runs, slots it re-merged across piece boundaries are
  // split back (splitMergedSparseSlots).
  const usableOnsets = usableOnsetSections(onsetSections, regionStartSeconds, regionEndSeconds);
  const subdivided = usableOnsets
    ? subdivideLongOnsetSections(usableOnsets, targetLength)
    : null;
  const onsets = subdivided?.sections ?? null;
  const engineSections =
    onsets ??
    (sections.length > 0
      ? subdivideSections(sections, targetLength)
      : buildSections(
          Math.max(0, ...takes.map((t) => t.durationSeconds ?? 0)),
          120,
          regionStartSeconds,
          targetLength,
        ));

  const result = generateShuffle(
    engineSections,
    takes.map((t) => ({ id: t.id, energy: t.energy ?? 0.5, energyBySection: t.energyBySection })),
    {
      candidates: 32,
      // The chosen frequency IS the minimum shot length (the screen's
      // 2026-11-08 fix — the engine default silently swallowed it).
      minShotSeconds: targetLength,
      previousSequence,
      ...(seed !== undefined ? { random: seededRandom(seed) } : {}),
    },
  );

  const base: Edl = {
    ...emptyEdl(fps),
    ...(canvas ? { canvas: { width: canvas.width, height: canvas.height } } : {}),
    ...(aspect && aspect !== '9:16'
      ? { aspect, canvas: renderCanvasForAspect(aspect) }
      : aspect
        ? { aspect }
        : {}),
    audio: { uri: audioUri, regionStartFrame: secondsToFrames(regionStartSeconds, fps), volume: 1 },
  };

  if (!result) return { edl: base, shuffleInfo: null };

  // Sparse-gap guard: split back any slot the engine re-merged
  // across subdivided piece boundaries (onset mode only; the
  // legacy path has no split boundaries and is byte-identical).
  const slots = subdivided
    ? splitMergedSparseSlots(
        result.slots,
        engineSections,
        subdivided.splitBoundaries,
        takes,
        targetLength,
      )
    : result.slots;
  const takeSequence = slots.map((s) => s.takeId);

  const takeById = new Map(takes.map((t) => [t.id, t]));

  // Slot → segment conversion. Slots are contiguous in absolute track
  // time; converting both endpoints through secondsToFrames (monotonic)
  // keeps them contiguous in frames, so layoutSegments' cumulative
  // timeline starts equal each slot's own start frame exactly.
  const partials = slots.map((slot, i) => {
    const take = takeById.get(slot.takeId);
    const startFrame = secondsToFrames(Math.max(0, slot.startSeconds - regionStartSeconds), fps);
    const endFrame = secondsToFrames(Math.max(0, slot.endSeconds - regionStartSeconds), fps);
    // SYNC OFFSET — the value handed to sourceFrameForTimelineFrame
    // for this take comes from the ONE shared definition,
    // takeSyncOffsetSeconds (src/lib/edl.ts): the take's window
    // relative to the region start, corrected by its MEASURED capture
    // error and its manual frame calibration. Preview, export and the
    // editor all inherit it via the EDL.
    const offsetSeconds = take ? takeSyncOffsetSeconds(take, regionStartSeconds, fps) : 0;
    return {
      // Positional ids: stable across identical runs (determinism) and
      // unique within the edit.
      id: `seg-${i + 1}`,
      takeId: slot.takeId,
      sourceStartFrame: Math.max(
        0,
        sourceFrameForTimelineFrame(startFrame, offsetSeconds, fps),
      ),
      durationFrames: endFrame - startFrame,
    };
  });

  const edl = layoutSegments(partials, base);
  return {
    edl,
    shuffleInfo: {
      // Engine candidate score, before any sparse-slot split.
      score: result.score,
      candidatesEvaluated: result.candidatesEvaluated,
      // Recomputed on the final sequence: a split edit is not the
      // engine candidate the repeat check ran on.
      isRepeatOfPrevious:
        !!previousSequence && takeSequence.join('|') === previousSequence.join('|'),
      takeSequence,
    },
  };
}

/**
 * SINGLE-TAKE PASSTHROUGH (Jaizon, 2026-11-12): a project with
 * exactly one take can't shuffle — the engine needs 2+ takes — but
 * the take IS the cut. One segment, the take's full duration laid
 * end-to-end and clipped to the song region, with its source start
 * from the SAME shared mapping the shuffle bridge uses
 * (`sourceFrameForTimelineFrame` with `takeSyncOffsetSeconds`), so
 * the editor, preview and export all see a valid, anchored EDL.
 * A take with no usable duration yields an empty EDL.
 */
export interface BuildEdlFromSingleTakeInput {
  take: ShuffleEdlTake;
  /** Absolute track time (seconds) where the used region starts. */
  regionStartSeconds: number;
  /** Length of the used region, seconds — the cut never runs past it. */
  regionLengthSeconds: number;
  /** Master track URI for the EDL's audio (null = silent project). */
  audioUri: string | null;
  /** Project output canvas. Defaults to the EDL default (1080×1920). */
  canvas?: { width: number; height: number };
  /** Output aspect mode (Editor → Frame); absent = '9:16'. A
   *  non-default mode pins the built EDL's canvas to the mode's
   *  exact export resolution, whatever `canvas` says. */
  aspect?: AspectRatioId;
}

export function buildEdlFromSingleTake(input: BuildEdlFromSingleTakeInput): Edl {
  const { take, regionStartSeconds, regionLengthSeconds, audioUri, canvas, aspect } = input;
  const fps = DEFAULT_FPS;
  const regionFrames = Math.max(0, secondsToFrames(regionLengthSeconds, fps));
  const base: Edl = {
    ...emptyEdl(fps),
    ...(canvas ? { canvas: { width: canvas.width, height: canvas.height } } : {}),
    ...(aspect && aspect !== '9:16'
      ? { aspect, canvas: renderCanvasForAspect(aspect) }
      : aspect
        ? { aspect }
        : {}),
    audio: { uri: audioUri, regionStartFrame: secondsToFrames(regionStartSeconds, fps), volume: 1 },
  };
  const takeFrames = secondsToFrames(take.durationSeconds ?? 0, fps);
  const durationFrames = Math.min(takeFrames, regionFrames);
  if (durationFrames <= 0) return base;
  const offsetSeconds = takeSyncOffsetSeconds(take, regionStartSeconds, fps);
  return layoutSegments(
    [
      {
        id: 'seg-1',
        takeId: take.id,
        sourceStartFrame: Math.max(0, sourceFrameForTimelineFrame(0, offsetSeconds, fps)),
        durationFrames,
      },
    ],
    base,
  );
}

/**
 * Novelty key for an EDL: its take ids in segment order, joined with
 * '|'. Compare keys (or feed `shuffleInfo.takeSequence` back as
 * `previousSequence`) to guarantee successive shuffles differ.
 */
export function sequenceKey(edl: Edl): string {
  return edl.segments.map((s) => s.takeId).join('|');
}

/**
 * Validate an EDL against take durations known on the JS side
 * (seconds → frames at `fps`), via the canonical validateEdl.
 *
 * These durations are an approximation (record-time measurement /
 * best-effort probe). Native `inspectAsset` measures SUPERSEDE them:
 * when native measures are available, build AssetMeasure[] from those
 * and call validateEdl directly instead. A take with no known duration
 * is treated as zero-length — its segments are dropped with errors
 * rather than passed through unchecked.
 */
export function validateAgainstAssets(
  edl: Edl,
  takes: { id: string; durationSeconds?: number }[],
  fps: number,
): EdlValidation {
  const assets: AssetMeasure[] = takes.map((t) => ({
    takeId: t.id,
    durationFrames: Math.max(0, secondsToFrames(t.durationSeconds ?? 0, fps)),
  }));
  return validateEdl(edl, assets);
}
