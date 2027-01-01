import {
  layoutSegments,
  sanitizeSegmentVideoEffects,
  segmentSpeed,
  segmentTimelineDurationFrames,
  type Edl,
  type EdlSegment,
} from './edl';
import type { VideoEffectInstance } from './videoEffects';

/**
 * Edit Modes Stage 2 — rhythm modes (docs/EDIT-MODES.md §3).
 *
 * Pure functions `Edl → Edl`, applied ONCE when the user taps a mode
 * card in Edit mode, through the editor's normal `commitEdl` path
 * (undo snapshot → re-layout → re-anchor → validate → store), so a
 * mode is undoable and preview/export stay identical by construction:
 * modes only change the EDL, and both sides build from the same one.
 *
 * Rules every mode follows:
 * - A segment's SOURCE range is never changed except by splitting it
 *   (a split divides a source range at the cut point); splits keep
 *   source continuity — concatenated pieces cover the original range
 *   exactly.
 * - The audio track is never touched (master song, 1x).
 * - `syncAdjustFrames` lives in source space and survives splits:
 *   each piece keeps its take + source start, and the editor's
 *   re-anchor re-derives the same value for song-anchored pieces.
 * - Repeat / Stutter are the one exception to re-anchoring: a looped
 *   slice replays the SAME source range at a later song position, so
 *   its pieces (and the remainder after them) carry `fixedSource`
 *   and the anchor leaves them pinned — see `EdlSegment.fixedSource`.
 * - Transitions (Edit Modes Stage 3) are STRIPPED by every mode: a
 *   mode re-cuts the timeline, so the boundaries a transition was
 *   set on may not exist afterwards — carrying one onto a rebuilt
 *   boundary would put a dip/dissolve somewhere the user never
 *   chose. Transitions are a finishing touch: set them after the
 *   cut's shape is settled. (`partialOf` below copies only the
 *   listed fields, so a mode's rebuild drops `transitionIn`.)
 * - The per-cut mask override (`maskEnabled`) is a property of
 *   the cut, not the boundary, so it survives wherever the
 *   segment's identity does: splits and loop copies of the same
 *   take keep it, and a fast-cut piece keeps it only when the
 *   round-robin leaves it on its original take — a piece handed
 *   to a different take inherits that take's plate state, since
 *   the override was chosen against the original take's. The
 *   rest of the per-cut layer — `maskEffect`/`outlineOnly`,
 *   its Auto provenance stamp `maskAutoPresetId`,
 *   `backgroundOpacity` and `cloneTakeId` — renders on any
 *   take, so every piece/loop copy carries it via `partialOf`
 *   (dropping the stamp would make an Auto layer look manual
 *   and survive a later whole-preset replace). `personTransform`
 *   and `speed` ride the same way (the one deliberate speed
 *   override is Fast–Slow–Fast's 0.5x middle stretch).
 * - Per-cut video effects (`videoEffects`, whole-frame) likewise
 *   survive every re-cut: each piece/loop copy gets its own copy
 *   of the stack (they render on any take, so fast-cut pieces
 *   keep them even when reassigned), with an explicit window
 *   offset shifted by the piece's position in the original cut
 *   and clamped into the piece — a window that started before
 *   the piece replays from the piece start, one starting after
 *   it lands on the piece's last frame rather than vanishing.
 *   Anchor-default windows (no explicit offset) copy verbatim
 *   and re-anchor per piece (a fade-in replays per fast-cut
 *   piece / loop play — that is the mode's rhythm).
 */

export type RhythmModeId = 'fast-cuts' | 'fast-slow-fast' | 'repeat' | 'stutter';

export interface RhythmMode {
  id: RhythmModeId;
  name: string;
  description: string;
  /** Needs a target cut (the selected one, or the one under the playhead). */
  needsTarget: boolean;
  /** Needs 2+ takes to alternate between. */
  needsTwoTakes: boolean;
}

export const RHYTHM_MODES: RhythmMode[] = [
  {
    id: 'fast-cuts',
    name: 'Fast Cuts',
    description: 'Rapid-fire cuts, alternating takes.',
    needsTarget: false,
    needsTwoTakes: true,
  },
  {
    id: 'fast-slow-fast',
    name: 'Fast–Slow–Fast',
    description: 'Quick cuts, one long slow stretch, quick cuts again.',
    needsTarget: false,
    // The slow middle stretch is visible with one take too — only
    // Fast Cuts (pure take alternation) needs 2+ takes.
    needsTwoTakes: false,
  },
  {
    id: 'repeat',
    name: 'Repeat',
    description: 'Loop the first second of a cut — it plays four times.',
    needsTarget: true,
    needsTwoTakes: false,
  },
  {
    id: 'stutter',
    name: 'Stutter',
    description: 'The first 0.3 seconds plays three times, then it continues.',
    needsTarget: true,
    needsTwoTakes: false,
  },
];

/** Repeat: 1 s slice, 3 extra plays (4 total). */
export const REPEAT_MODE = { sliceSeconds: 1, repeatCount: 3 } as const;
/** Stutter: 0.3 s slice, 2 extra plays (3 total). */
export const STUTTER_MODE = { sliceSeconds: 0.3, repeatCount: 2 } as const;

/**
 * Ceiling piece length for Fast Cuts, seconds of timeline — the
 * 0.5 s low end of the docs/EDIT-MODES.md §3 range, below the
 * shuffle's own fast pace (1 s minimum shot,
 * SHUFFLE_FREQUENCY_LENGTHS). The effective target adapts down
 * from here (see fastCutPartials): at the old fixed 0.75 s piece
 * with a tail-merge floor, a segment needed ≥33f to split at all,
 * so Fast Cuts on a fast (30f) or rapid (15f) shuffle produced
 * zero new cuts — an identical EDL, no visible change (Jaizon,
 * 2026-12-24: "fast/rhythm modes don't work for video cuts";
 * docs/audits/fast-modes-diagnosis.md).
 */
export const FAST_CUT_PIECE_SECONDS = 0.5;
/** Floor for the adaptive piece target (~0.27 s): rapid-pace 15f
 *  segments still subdivide (into ~8f pieces), shorter slivers
 *  are left alone. */
const MIN_FAST_CUT_PIECE_FRAMES = 8;

export interface RepeatOptions {
  /** Length of the looped slice, in seconds of SOURCE footage. */
  sliceSeconds: number;
  /** Extra plays beyond the first (3 → the slice plays 4 times). */
  repeatCount: number;
}

/** The layoutSegments input shape for one existing segment.
 *  Deliberately no `transitionIn`: modes re-cut the timeline and
 *  strip transitions (see the header) — a rebuilt boundary must
 *  never inherit a dip/dissolve set on the old one. */
type Partial = {
  id: string;
  takeId: string;
  sourceStartFrame: number;
  durationFrames: number;
  speed?: number;
  fixedSource?: boolean;
  personTransform?: EdlSegment['personTransform'];
  maskEnabled?: boolean;
  maskEffect?: EdlSegment['maskEffect'];
  outlineOnly?: boolean;
  maskAutoPresetId?: string;
  backgroundOpacity?: number;
  cloneTakeId?: string;
  videoEffects?: VideoEffectInstance[];
};

/**
 * A piece's copy of a cut's video-effects stack: sanitised fresh
 * copy, explicit window offsets shifted by the piece's timeline
 * offset inside the original cut and clamped into the piece
 * (see the header). Undefined when the cut carries no effects,
 * so pieces of an untouched cut store exactly what they always
 * did.
 */
function videoEffectsForPiece(
  effects: VideoEffectInstance[] | undefined,
  pieceTimelineOffsetFrames: number,
  pieceTimelineFrames: number,
): VideoEffectInstance[] | undefined {
  const clean = sanitizeSegmentVideoEffects(effects);
  if (!clean) return undefined;
  const maxOffset = Math.max(0, Math.floor(pieceTimelineFrames) - 1);
  return clean.map((effect) =>
    effect.startOffsetFrames !== undefined
      ? {
          ...effect,
          startOffsetFrames: Math.min(
            maxOffset,
            Math.max(0, effect.startOffsetFrames - pieceTimelineOffsetFrames),
          ),
        }
      : effect,
  );
}

function partialOf(s: EdlSegment): Partial {
  return {
    id: s.id,
    takeId: s.takeId,
    sourceStartFrame: s.sourceStartFrame,
    durationFrames: s.durationFrames,
    ...(s.speed !== undefined ? { speed: s.speed } : {}),
    ...(s.fixedSource ? { fixedSource: true } : {}),
    // Person placement is a property of the clip, not the
    // boundary — modes re-cut timing, they never unframe a cut.
    ...(s.personTransform ? { personTransform: s.personTransform } : {}),
    // Per-cut mask override likewise (see the header): a split
    // piece is still the same cut on the same take.
    ...(typeof s.maskEnabled === 'boolean' ? { maskEnabled: s.maskEnabled } : {}),
    ...(s.maskEffect !== undefined ? { maskEffect: s.maskEffect } : {}),
    ...(s.outlineOnly ? { outlineOnly: true } : {}),
    // Auto provenance rides with the mask layer it stamped.
    ...(s.maskAutoPresetId ? { maskAutoPresetId: s.maskAutoPresetId } : {}),
    ...(s.backgroundOpacity !== undefined ? { backgroundOpacity: s.backgroundOpacity } : {}),
    ...(s.cloneTakeId ? { cloneTakeId: s.cloneTakeId } : {}),
    // Per-cut video effects copy (fresh instances/params — a
    // mode rebuild never aliases the stored stack).
    ...(sanitizeSegmentVideoEffects(s.videoEffects)
      ? { videoEffects: sanitizeSegmentVideoEffects(s.videoEffects) }
      : {}),
  };
}

/**
 * Make every partial's id unique within the rebuilt cut, suffixing
 * later collisions `-2`, `-3`, … (first occurrence keeps its id, so
 * selection/undo targeting the opening piece still lands). Split
 * ids are derived from the parent id (`-s1`, `-s2`, …), which
 * collides whenever a mode splits an already-split segment —
 * Fast–Slow–Fast splitting at the thirds and then fast-cutting the
 * first piece re-minted the middle piece's id, and re-applying any
 * mode did the same. Duplicate ids break selection, trim and
 * take-swap (all find-by-id) and React keys on the timeline.
 */
function uniqueIds(partials: Partial[]): Partial[] {
  const seen = new Set<string>();
  return partials.map((p) => {
    if (!seen.has(p.id)) {
      seen.add(p.id);
      return p;
    }
    let n = 2;
    while (seen.has(`${p.id}-${n}`)) n += 1;
    const id = `${p.id}-${n}`;
    seen.add(id);
    return { ...p, id };
  });
}

/**
 * Split one segment at the given ABSOLUTE timeline frames. Points
 * outside the segment are ignored; a point that would create a
 * zero-length source piece (a boundary inside the first source
 * frame of a slowed segment) is skipped. Pieces keep the segment's
 * take, speed and pinned flag; the first piece keeps the segment's
 * id, later pieces get `-s1`, `-s2`, … Source continuity is exact:
 * piece N's source end is piece N+1's source start.
 */
function splitSegmentAt(segment: EdlSegment, timelinePoints: number[]): Partial[] {
  const segStart = segment.timelineStartFrame;
  const segTimeline = segmentTimelineDurationFrames(segment);
  const speed = segmentSpeed(segment);
  const offsets = timelinePoints
    .map((b) => b - segStart)
    .filter((d) => d > 0 && d < segTimeline)
    .sort((a, b) => a - b);
  const cuts: { dTimeline: number; dSource: number }[] = [];
  let prevSource = 0;
  for (const d of offsets) {
    const dSource = Math.round(d * speed);
    if (dSource <= prevSource) continue;
    cuts.push({ dTimeline: d, dSource });
    prevSource = dSource;
  }
  if (cuts.length === 0) return [partialOf(segment)];
  const pieces: Partial[] = [];
  let cursorSrc = 0;
  let cursorTimeline = 0;
  cuts.forEach((cut, i) => {
    // Video effects copy per piece, explicit offsets shifted by
    // the piece's position in the original cut and clamped into
    // the piece (header contract).
    const videoEffects = videoEffectsForPiece(
      segment.videoEffects,
      cursorTimeline,
      cut.dTimeline - cursorTimeline,
    );
    pieces.push({
      ...partialOf(segment),
      id: i === 0 ? segment.id : `${segment.id}-s${i}`,
      sourceStartFrame: segment.sourceStartFrame + cursorSrc,
      durationFrames: cut.dSource - cursorSrc,
      ...(videoEffects ? { videoEffects } : {}),
    });
    cursorSrc = cut.dSource;
    cursorTimeline = cut.dTimeline;
  });
  const tailSource = segment.durationFrames - cursorSrc;
  if (tailSource > 0) {
    const videoEffects = videoEffectsForPiece(
      segment.videoEffects,
      cursorTimeline,
      segTimeline - cursorTimeline,
    );
    pieces.push({
      ...partialOf(segment),
      id: `${segment.id}-s${cuts.length}`,
      sourceStartFrame: segment.sourceStartFrame + cursorSrc,
      durationFrames: tailSource,
      ...(videoEffects ? { videoEffects } : {}),
    });
  }
  return pieces;
}

/**
 * Cut `edl` to at most `maxFrames` of timeline: segments are kept
 * whole until the budget runs out, then the last one is truncated
 * (its source range shrinks so its timeline length fits exactly —
 * floored, so a slowed segment never overshoots by a frame) and
 * everything after it is dropped. A non-positive budget means "no
 * region known" and leaves the cut untouched.
 */
export function clipEdlToFrames(edl: Edl, maxFrames: number): Edl {
  if (maxFrames <= 0 || edl.totalFrames <= maxFrames) return edl;
  const kept: Partial[] = [];
  let used = 0;
  for (const segment of edl.segments) {
    if (used >= maxFrames) break;
    const timeline = segmentTimelineDurationFrames(segment);
    const remaining = maxFrames - used;
    if (timeline <= remaining) {
      kept.push(partialOf(segment));
      used += timeline;
    } else {
      const sourceFrames = Math.max(1, Math.floor(remaining * segmentSpeed(segment)));
      const videoEffects = videoEffectsForPiece(segment.videoEffects, 0, remaining);
      kept.push({
        ...partialOf(segment),
        durationFrames: Math.min(segment.durationFrames, sourceFrames),
        ...(videoEffects ? { videoEffects } : {}),
      });
      used += remaining;
    }
  }
  return layoutSegments(kept, edl);
}

/**
 * The Fast Cuts treatment, shared by applyFastCuts and the outer
 * thirds of applyFastSlowFast: split each segment into even
 * ≤0.5 s pieces and hand them round-robin to the takes in
 * recording order, continuing `startCounter` so the cycle runs
 * across the whole cut. A piece that keeps its take keeps its
 * pinned source; a piece handed to a different take re-anchors to
 * that take's performance at its timeline position.
 *
 * The split is EVEN — `ceil(timeline / piece)` pieces of near-equal
 * length — never fixed-size pieces plus a tail. Fixed pieces with
 * a tail-merge floor meant any segment up to piece+floor long
 * (1 s at the old 0.75 s target: exactly the shuffle's fast pace)
 * got no cut point at all, so the mode silently did nothing to
 * the cuts. Even splitting guarantees: a segment longer than the
 * piece target always gains cuts, no piece exceeds the target,
 * and there is no sliver/overshoot tail piece.
 *
 * The piece target ADAPTS to the cut being re-cut: half the median
 * segment length, capped at FAST_CUT_PIECE_SECONDS and floored at
 * MIN_FAST_CUT_PIECE_FRAMES. A rapid-pace cut (15f segments) thus
 * subdivides into ~8f pieces instead of no-oping, while a
 * chill/normal cut gets the full 0.5 s pieces.
 */
function fastCutPartials(
  segments: EdlSegment[],
  takeIds: string[],
  startCounter: number,
  fps: number,
): { partials: Partial[]; counter: number } {
  const lengths = segments.map(segmentTimelineDurationFrames).sort((a, b) => a - b);
  const median = lengths.length > 0 ? lengths[Math.floor(lengths.length / 2)] : 0;
  const pieceFrames = Math.max(
    MIN_FAST_CUT_PIECE_FRAMES,
    Math.min(Math.round(FAST_CUT_PIECE_SECONDS * fps), Math.floor(median / 2)),
  );
  let counter = startCounter;
  const partials: Partial[] = [];
  for (const segment of segments) {
    const segStart = segment.timelineStartFrame;
    const segTimeline = segmentTimelineDurationFrames(segment);
    const count = Math.max(1, Math.ceil(segTimeline / pieceFrames));
    const points: number[] = [];
    for (let i = 1; i < count; i += 1) {
      points.push(segStart + Math.round((i * segTimeline) / count));
    }
    for (const piece of splitSegmentAt(segment, points)) {
      const takeId = takeIds[counter % takeIds.length];
      counter += 1;
      // Spread the split piece (partialOf output) so the whole
      // per-cut layer rides every piece — maskEffect/outlineOnly
      // and its maskAutoPresetId stamp, backgroundOpacity,
      // cloneTakeId, personTransform, videoEffects (offsets
      // already shifted/clamped per piece by the split). Only
      // the take-specific fields adjust on reassignment: a
      // pinned source and the plate-specific maskEnabled belong
      // to the original take (see the header), so a piece handed
      // to a different take drops both and inherits that take's
      // plate state.
      const next: Partial = { ...piece, takeId };
      if (takeId !== segment.takeId) {
        delete next.fixedSource;
        delete next.maskEnabled;
      }
      partials.push(next);
    }
  }
  return { partials, counter };
}

/**
 * FAST CUTS — split the timeline into even ≤0.5 s pieces,
 * alternating takes. The round-robin starts at the first segment's
 * take so the opening shot doesn't change, then cycles through the
 * take list in recording order; with 2+ takes consecutive pieces
 * always differ. Pieces keep their source positions (no re-timing)
 * and their speed, so the total timeline length is unchanged.
 * Returns null when there is nothing to alternate between (fewer
 * than 2 takes) or no cut.
 */
export function applyFastCuts(edl: Edl, takeIds: string[]): Edl | null {
  if (edl.segments.length === 0 || takeIds.length < 2) return null;
  const startCounter = Math.max(0, takeIds.indexOf(edl.segments[0].takeId));
  const { partials } = fastCutPartials(edl.segments, takeIds, startCounter, edl.fps);
  return layoutSegments(uniqueIds(partials), edl);
}

/**
 * FAST–SLOW–FAST — first third fast cuts, middle third one long
 * 0.5x stretch, final third fast cuts again. The speed change itself
 * is the transition. The middle third is the segment(s) covering it,
 * each set to 0.5x — they play consecutively as one slow stretch
 * (segments of different takes can't merge into one).
 *
 * Slowing stretches the timeline past the region, so the MIDDLE
 * stretch gives the time back: its source is trimmed from its end
 * until first + middle + last fits the region exactly. (The old
 * behaviour re-clipped the whole cut to the region, which on a
 * normal full-region cut deleted the entire final third — the
 * mode never got to its second "fast".) The final third keeps its
 * source positions, so it still lands on its song position; only
 * the slow stretch shows less of its footage, slower. With no
 * region known (regionFrames ≤ 0) nothing is trimmed. Works with a
 * single take — the slow stretch is the visible effect; the outer
 * thirds still split (and alternate when 2+ takes exist). Returns
 * null only when there is no cut or no takes at all.
 */
export function applyFastSlowFast(edl: Edl, takeIds: string[], regionFrames: number): Edl | null {
  if (edl.segments.length === 0 || takeIds.length === 0) return null;
  const total = edl.totalFrames;
  const third = Math.floor(total / 3);
  const split = layoutSegments(
    edl.segments.flatMap((s) => splitSegmentAt(s, [third, 2 * third])),
    edl,
  );
  const startCounter = Math.max(0, takeIds.indexOf(split.segments[0].takeId));
  const first = split.segments.filter((s) => s.timelineStartFrame < third);
  const middle = split.segments.filter((s) => s.timelineStartFrame >= third && s.timelineStartFrame < 2 * third);
  const last = split.segments.filter((s) => s.timelineStartFrame >= 2 * third);
  // First third — fast cuts; the round-robin then runs on through
  // the final third (the middle keeps its takes, so it doesn't
  // consume the cycle).
  const firstCut = fastCutPartials(first, takeIds, startCounter, edl.fps);
  const lastCut = fastCutPartials(last, takeIds, firstCut.counter, edl.fps);
  // Middle third — the slow stretch, each segment at 0.5x, trimmed
  // from the end so the whole cut fits the region (see header).
  const timelineOf = (partials: Partial[]) =>
    partials.reduce(
      (sum, p) => sum + segmentTimelineDurationFrames({ ...p, timelineStartFrame: 0 }),
      0,
    );
  let middlePartials: Partial[] = middle.map((s) => ({ ...partialOf(s), speed: 0.5 }));
  if (regionFrames > 0) {
    const outerTimeline = timelineOf(firstCut.partials) + timelineOf(lastCut.partials);
    const middleBudget = regionFrames - outerTimeline;
    if (middleBudget >= 1 && timelineOf(middlePartials) > middleBudget) {
      // Source frames the slow stretch may show: budget × speed,
      // taken from the front of the stretch in order.
      let sourceLeft = Math.max(1, Math.floor(middleBudget * 0.5));
      const trimmed: Partial[] = [];
      for (const p of middlePartials) {
        if (sourceLeft <= 0) break;
        const durationFrames = Math.min(p.durationFrames, sourceLeft);
        // Trimming the slow stretch clamps explicit effect
        // offsets into the piece's (stretched) timeline length.
        const videoEffects = videoEffectsForPiece(
          p.videoEffects,
          0,
          segmentTimelineDurationFrames({
            ...p,
            durationFrames,
            timelineStartFrame: 0,
          }),
        );
        trimmed.push({
          ...p,
          durationFrames,
          ...(videoEffects ? { videoEffects } : {}),
        });
        sourceLeft -= durationFrames;
      }
      middlePartials = trimmed;
    }
  }
  const partials: Partial[] = [...firstCut.partials, ...middlePartials, ...lastCut.partials];
  return clipEdlToFrames(layoutSegments(uniqueIds(partials), edl), regionFrames);
}

/**
 * REPEAT / STUTTER — loop a short slice of one segment: the first
 * `sliceSeconds` of SOURCE footage plays `repeatCount + 1` times in
 * a row (same take, same source range), then the remainder of the
 * segment continues from where the slice ends. If the segment is
 * shorter than the slice, its whole length is looped. Every piece
 * is pinned (`fixedSource`): the copies replay the same range at
 * later song positions, and the remainder is pinned so it continues
 * from the slice's end instead of skipping ahead to the footage at
 * its new timeline position. The cut is re-clipped to the region.
 * Returns null when the segment isn't in the cut.
 */
export function applyRepeat(edl: Edl, segmentId: string, regionFrames: number, options: RepeatOptions): Edl | null {
  const index = edl.segments.findIndex((s) => s.id === segmentId);
  if (index < 0) return null;
  const segment = edl.segments[index];
  const sliceFrames = Math.min(segment.durationFrames, Math.max(1, Math.round(options.sliceSeconds * edl.fps)));
  const totalPlays = options.repeatCount + 1;
  const partials: Partial[] = [];
  for (let i = 0; i < index; i += 1) partials.push(partialOf(edl.segments[i]));
  // Loop copies and the remainder are the same cut on the same
  // take, so the whole per-cut layer rides every piece via
  // partialOf — maskEnabled, maskEffect/outlineOnly with its
  // maskAutoPresetId stamp, backgroundOpacity, cloneTakeId and
  // personTransform. They are the same cut replayed, not a new
  // styling decision.
  // Video effects copy onto every loop play (replaying with the
  // slice) and the remainder, offsets clamped into each piece;
  // the remainder's offsets shift past the slice it follows.
  const sliceTimeline = segmentTimelineDurationFrames({
    ...segment,
    durationFrames: sliceFrames,
  });
  for (let play = 0; play < totalPlays; play += 1) {
    const videoEffects = videoEffectsForPiece(
      segment.videoEffects,
      0,
      sliceTimeline,
    );
    const piece: Partial = {
      ...partialOf(segment),
      id: play === 0 ? segment.id : `${segment.id}-r${play + 1}`,
      durationFrames: sliceFrames,
      fixedSource: true,
    };
    if (videoEffects) piece.videoEffects = videoEffects;
    else delete piece.videoEffects;
    partials.push(piece);
  }
  const restFrames = segment.durationFrames - sliceFrames;
  if (restFrames > 0) {
    const videoEffects = videoEffectsForPiece(
      segment.videoEffects,
      sliceTimeline,
      segmentTimelineDurationFrames({ ...segment, durationFrames: restFrames }),
    );
    const piece: Partial = {
      ...partialOf(segment),
      id: `${segment.id}-rest`,
      sourceStartFrame: segment.sourceStartFrame + sliceFrames,
      durationFrames: restFrames,
      fixedSource: true,
    };
    if (videoEffects) piece.videoEffects = videoEffects;
    else delete piece.videoEffects;
    partials.push(piece);
  }
  for (let i = index + 1; i < edl.segments.length; i += 1) partials.push(partialOf(edl.segments[i]));
  return clipEdlToFrames(layoutSegments(uniqueIds(partials), edl), regionFrames);
}

/**
 * Which segment Repeat / Stutter should loop when the cut has
 * been REBUILT since the selection was made — the whole-preset
 * path restores the pre-Auto base (pre-rhythm ids) and then
 * re-applies rhythm, so the selected segment may be a rhythm
 * piece (`-r2`, `-s1`, …) whose id does not exist in the
 * restored list. Mapping by id alone silently fell back to
 * the first cut and looped the wrong shot. Timeline frames
 * are stable across the restore (same region length), so:
 * exact id first, else the segment containing the selection's
 * timeline start frame, else the nearest end segment when the
 * frame sits past the rebuilt cut. No selection = the first
 * segment (the historical fallback); an empty list = undefined.
 */
export function repeatTargetSegmentId(
  segments: readonly EdlSegment[],
  selected: Pick<EdlSegment, 'id' | 'timelineStartFrame'> | null | undefined,
): string | undefined {
  if (segments.length === 0) return undefined;
  if (!selected) return segments[0].id;
  const exact = segments.find((s) => s.id === selected.id);
  if (exact) return exact.id;
  const frame = selected.timelineStartFrame;
  for (const segment of segments) {
    if (
      frame >= segment.timelineStartFrame &&
      frame < segment.timelineStartFrame + segmentTimelineDurationFrames(segment)
    ) {
      return segment.id;
    }
  }
  return frame < segments[0].timelineStartFrame
    ? segments[0].id
    : segments[segments.length - 1].id;
}

/**
 * How many timeline frames `applyRepeat` will clip off the end of
 * the cut to fit the region (0 = nothing clipped, or no region
 * known). Looping ADDS `repeatCount × slice` of timeline; on a
 * full-region cut that time comes off the end — followers first,
 * then the remainder, and on the final segment even later plays.
 * That trade is inherent (the song region is fixed), but it must
 * never be silent: the editor surfaces this as a notice instead
 * of letting the ending vanish unexplained
 * (docs/audits/fast-modes-diagnosis.md, root cause 3).
 */
export function repeatClippedFrames(
  edl: Edl,
  segmentId: string,
  regionFrames: number,
  options: RepeatOptions,
): number {
  if (regionFrames <= 0) return 0;
  const segment = edl.segments.find((s) => s.id === segmentId);
  if (!segment) return 0;
  const sliceFrames = Math.min(
    segment.durationFrames,
    Math.max(1, Math.round(options.sliceSeconds * edl.fps)),
  );
  const sliceTimeline = segmentTimelineDurationFrames({
    ...segment,
    durationFrames: sliceFrames,
  });
  const unclippedTotal = edl.totalFrames + options.repeatCount * sliceTimeline;
  return Math.max(0, unclippedTotal - regionFrames);
}
