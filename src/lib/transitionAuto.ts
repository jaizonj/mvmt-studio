import type { LyricLine, MusicalSection } from '../types';
import { DEFAULT_BPM } from './analysis';
import {
  SHIPPED_TRANSITION_IDS,
  getTransition,
  transitionIdForStoredKind,
  type TransitionId,
} from './transitions';
import {
  MAX_TRANSITION_DURATION_FRAMES,
  MIN_TRANSITION_DURATION_FRAMES,
  segmentSpeed,
  segmentTimelineDurationFrames,
  sanitizeTransitionIn,
  type Edl,
  type EdlSegmentTransition,
  type TransitionDirection,
  type TransitionKind,
} from './edl';

/**
 * Auto eligibility = the SHIPPED catalog set (transitions.ts
 * kernelStatus audit — all 32 kinds render today). Stored ids:
 * 'crossfade' is the legacy alias of catalog 'cross-dissolve', so
 * the default list carries that spelling. Feature scoring below
 * only ever *picks* from AUTO_SCORED_KINDS (the kinds it knows how
 * to direct); `allowedKinds` narrows eligibility, it cannot make
 * an unscored or unshipped kind pickable.
 */
export type AutoTransitionKind = TransitionId | 'crossfade';

/** Kinds the feature scorer knows how to direct. */
type AutoScoredKind =
  | 'crossfade' | 'dip' | 'slide' | 'push' | 'whip-pan'
  | 'zoom-blur' | 'spin' | 'glitch' | 'film-burn' | 'echo-ghost';

export const AUTO_DEFAULT_KINDS: readonly AutoTransitionKind[] = SHIPPED_TRANSITION_IDS.map(
  (id) => (id === 'cross-dissolve' ? 'crossfade' : id),
);
const AUTO_SCORED_KINDS: readonly AutoScoredKind[] = [
  'crossfade', 'dip', 'slide', 'push', 'whip-pan',
  'zoom-blur', 'spin', 'glitch', 'film-burn', 'echo-ghost',
];

/**
 * Transition AUTO mode + beat sync — pure TypeScript, no RN imports.
 *
 * Given a finished cut (an EDL whose boundaries are already decided —
 * shuffle, rhythm modes, manual trims, whatever), decide per boundary
 * whether a transition belongs there at all, and if so which catalog
 * kind (dip / crossfade / whip / zoom / … — see TransitionKind in
 * edl.ts), how wide, and at what intensity/direction. The chosen
 * kind is stored RESOLVED: the shipped Auto Mode toggle commits
 * this plan (see `applyAutoTransitionAt` / the editor hook) and
 * stores the pick with `auto` + `autoScored` provenance, which
 * edl.ts resolves to the stored kind — never the legacy hash
 * rotation, which only survives for pre-scorer `auto` flags until
 * they are re-picked. The result is written back as ordinary
 * `EdlSegment.transitionIn`, so preview and export inherit it through
 * the existing `transitionWindows` / `edlToCompositeRequest` path with
 * NO native change and NO timing change: a transition only overlaps
 * its boundary (half on each side), segment starts/durations and
 * `totalFrames` are byte-identical before and after. Shuffle cut
 * timing and music sync are untouched by construction.
 *
 * BEAT-ALIGNED START. The stored transition is centred on the
 * boundary, so its start frame is `boundary - durationFrames / 2`.
 * Auto mode therefore chooses the duration FROM the beat grid: the
 * half-width is picked so the start lands exactly on a beat or
 * half-beat grid frame (nearest frame to the ideal grid position at
 * the project fps — see `beatGridFrame`). If no grid-aligned width
 * fits inside the neighbouring cuts, the boundary stays a hard cut
 * rather than getting a misaligned transition.
 *
 * The beat grid is the app's existing assumed grid (analysis.ts:
 * DEFAULT_BPM, phrases of 8 beats anchored at the region start)
 * unless the caller supplies a measured bpm / anchor. This module
 * never claims real beat detection — it aligns to the grid it is
 * given, and a future beat tracker only has to pass better numbers.
 *
 * SELECTION is feature-scored per boundary, then seeded:
 * - cut energy: music-section energy before/after (falling back to
 *   take energy, then neutral) — surges keep the hard cut's punch,
 *   falls and calm stretches earn dissolves, big drops at phrase
 *   boundaries earn a dip;
 * - beat position: downbeat (every 4 beats) / phrase (every 8)
 *   boundaries are structural moments; off-beat boundaries are
 *   treated more cautiously;
 * - take change: a new take can carry a transition; the same take
 *   continuing seamlessly must not get one (it would invent a cut),
 *   the same take jump-cutting gets a short masking dissolve;
 * - lyric boundary: a line starting/ending at the cut is a natural
 *   transition point; mid-line cuts stay clean so the words are
 *   never smeared;
 * - neighbouring cut lengths + clustering: rapid cuts and
 *   back-to-back transitions read as mud, so short neighbours and a
 *   recent transition suppress the next one.
 * The seed only breaks near-ties and rolls the density dice — strong
 * features win regardless of seed, and the same seed + same EDL
 * always produce the identical plan (per-boundary hashing, so a
 * skipped boundary never reshuffles the rolls after it).
 */

export interface TransitionAutoOptions {
  /** Deterministic seed. Same seed + same inputs ⇒ identical plan. Default 1. */
  seed?: number;
  /** Beat grid tempo. Invalid/out-of-range falls back to DEFAULT_BPM. */
  bpm?: number;
  /**
   * Song-absolute frame of beat 0. Defaults to the EDL's region start
   * (`audio.regionStartFrame`), matching how analysis.ts anchors its
   * phrase grid at the region start.
   */
  beatAnchorSongFrame?: number;
  /** Music sections (absolute track seconds) for cut-energy lookup. */
  sections?: readonly MusicalSection[];
  /** Lyric lines (song-absolute frames) for lyric-boundary detection. */
  lyricLines?: readonly Pick<LyricLine, 'startFrame' | 'endFrame'>[];
  /** Global lyric offset (ProjectLyrics.offsetFrames), added to line frames. */
  lyricOffsetFrames?: number;
  /** Per-take energy 0..1, used when no section covers the boundary. */
  takeEnergies?: ReadonlyMap<string, number> | Readonly<Record<string, number>>;
  /**
   * How transition-happy auto mode is, 0..1 (default 0.5). Scales the
   * density roll only — feature-forced outcomes (seamless same-take,
   * mid-lyric, too-short neighbours) hold at any intensity.
   */
  intensity?: number;
  /**
   * Keep boundaries that already carry a manual transition exactly as
   * they are (decision reason 'preserved-existing'; such a start is
   * NOT re-aligned to the grid). Default false: auto replaces all.
   */
  preserveExisting?: boolean;
  /**
   * Kinds auto may choose. Default AUTO_DEFAULT_KINDS (the full
   * shipped set). Picks are the intersection with the scored
   * kinds; unknown/empty lists fall back to the default.
   */
  allowedKinds?: readonly AutoTransitionKind[];
  /**
   * Skip the density roll (hard gates still hold). For an explicit
   * per-boundary Auto tap: the user asked MVMT to pick, so only a
   * feature gate (seamless same-take, mid-lyric, too-short
   * neighbours, no grid-aligned width) may answer "hard cut".
   */
  bypassDensityRoll?: boolean;
  /**
   * Store committed picks with `auto` + `autoScored` provenance so
   * the inspector toggle/badge reflect Auto while edl.ts resolves
   * the stored scored kind (a scored hard cut stores kind 'none'
   * the same way). Default false: plain resolved transitions.
   */
  markAutoBoundaries?: boolean;
}

export type LyricBoundaryKind = 'line-start' | 'line-end' | 'mid-line' | 'between-lines' | 'none';

export interface TransitionAutoDecision {
  /** Index of the segment the transition leads into (always >= 1). */
  segmentIndex: number;
  /** Timeline frame of the boundary. Never moved by auto mode. */
  boundaryFrame: number;
  /** 'none' = hard cut, the deliberate choice for many boundaries. */
  /** Auto-chosen kinds are AutoTransitionKind; a preserved manual kind may be any catalog kind. */
  kind: TransitionKind;
  /** Full transition width in frames (0 when kind is 'none'). Even, so the window is symmetric. */
  durationFrames: number;
  /** Effect strength 0..1 for the chosen kind (0 when 'none'). */
  intensity: number;
  /** Travel direction for slide/push/whip-pan; undefined for other kinds. */
  direction?: TransitionDirection;
  /** Deterministic noise seed stored on the transition (edl.ts `seed`). */
  seed: number;
  /** Timeline frame the transition starts on (= boundary when 'none'). */
  startFrame: number;
  /** Timeline frame the transition ends on (= boundary when 'none'). */
  endFrame: number;
  /** True when startFrame sits on the beat/half-beat grid (always true for auto-chosen transitions). */
  beatAlignedStart: boolean;
  /** Beat index of the boundary on the grid (fractional when off-beat). */
  beatPosition: number;
  /** 0..0.5 — distance from the boundary to the nearest beat, in beats. */
  beatPhaseError: number;
  onDownbeat: boolean;
  onPhraseBoundary: boolean;
  /** Music/take energy either side of the cut, 0..1. */
  energyBefore: number;
  energyAfter: number;
  energyDelta: number;
  takeChanged: boolean;
  /** Same take, source-continuous across the boundary — no visible cut exists. */
  seamlessSameTake: boolean;
  lyricBoundary: LyricBoundaryKind;
  /** Internal explanation codes (never shown in UI — shuffle hides its scoring, so does this). */
  reasons: string[];
}

export interface TransitionAutoResult {
  /** New EDL; identical to the input except segment `transitionIn` fields. */
  edl: Edl;
  decisions: TransitionAutoDecision[];
}

/** Shortest auto transition: 6 frames full width (0.2s @30fps). Below this a fade is just a glitch. */
export const AUTO_MIN_DURATION_FRAMES = 6;
/** Longest auto transition: 1s @30fps, matching the widest manual option. */
export const AUTO_MAX_DURATION_FRAMES = 30;
/** A lyric edge this close to the boundary (frames) counts as a lyric boundary. */
export const LYRIC_BOUNDARY_TOLERANCE_FRAMES = 6;

const clamp01 = (v: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.5;

function saneBpm(bpm: number | undefined): number {
  return typeof bpm === 'number' && Number.isFinite(bpm) && bpm >= 40 && bpm <= 240
    ? bpm
    : DEFAULT_BPM;
}

/** Exact (fractional) frames per beat at this tempo/fps. */
export function beatFrames(bpm: number, fps: number): number {
  return (60 / saneBpm(bpm)) * fps;
}

/**
 * Timeline/song frame of grid step `step` (step = half-beats since the
 * anchor; even steps are beats). Rounded to the nearest frame — at
 * tempos that don't divide the fps evenly this is the closest a
 * frame-based EDL can sit to the ideal grid position.
 */
export function beatGridFrame(anchorFrame: number, bpm: number, fps: number, step: number): number {
  return anchorFrame + Math.round(step * (beatFrames(bpm, fps) / 2));
}

/** Per-boundary deterministic roll in [0,1): hash of (seed, index, boundary). */
function boundaryRoll(seed: number, segmentIndex: number, boundaryFrame: number, salt: number): number {
  let h = (seed >>> 0) ^ Math.imul(segmentIndex + 1, 0x9e3779b1) ^ Math.imul(boundaryFrame + 1, 0x85ebca6b) ^ Math.imul(salt + 1, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x27d4eb2f);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

function sectionEnergyAt(
  sections: readonly MusicalSection[] | undefined,
  songSeconds: number,
): number | undefined {
  if (!sections) return undefined;
  for (const s of sections) {
    if (songSeconds >= s.startSeconds && songSeconds < s.endSeconds) return clamp01(s.energy);
  }
  return undefined;
}

function takeEnergy(
  takeEnergies: TransitionAutoOptions['takeEnergies'],
  takeId: string,
): number | undefined {
  if (!takeEnergies) return undefined;
  const v =
    takeEnergies instanceof Map
      ? takeEnergies.get(takeId)
      : (takeEnergies as Readonly<Record<string, number>>)[takeId];
  return typeof v === 'number' && Number.isFinite(v) ? clamp01(v) : undefined;
}

function lyricBoundaryAt(
  lines: TransitionAutoOptions['lyricLines'],
  offsetFrames: number,
  songBoundaryFrame: number,
): LyricBoundaryKind {
  if (!lines || lines.length === 0) return 'none';
  let inside = false;
  for (const line of lines) {
    const start = line.startFrame + offsetFrames;
    const end = line.endFrame + offsetFrames;
    if (Math.abs(songBoundaryFrame - start) <= LYRIC_BOUNDARY_TOLERANCE_FRAMES) return 'line-start';
    if (Math.abs(songBoundaryFrame - end) <= LYRIC_BOUNDARY_TOLERANCE_FRAMES) return 'line-end';
    if (songBoundaryFrame > start && songBoundaryFrame < end) inside = true;
  }
  return inside ? 'mid-line' : 'between-lines';
}

/**
 * Pick a half-width whose start (boundary − half) is a grid frame,
 * closest to `targetHalf`, within [minHalf, maxHalf]. Null when no
 * grid frame is reachable — the caller keeps the hard cut.
 */
function alignedHalfWidth(args: {
  boundaryFrame: number;
  anchorTimelineFrame: number;
  bpm: number;
  fps: number;
  targetHalf: number;
  minHalf: number;
  maxHalf: number;
}): number | null {
  const { boundaryFrame, anchorTimelineFrame, bpm, fps, targetHalf, minHalf, maxHalf } = args;
  if (maxHalf < minHalf) return null;
  const halfBeat = beatFrames(bpm, fps) / 2;
  // Grid steps whose frame could fall in [boundary-maxHalf, boundary-minHalf].
  const loStep = Math.floor((boundaryFrame - maxHalf - anchorTimelineFrame) / halfBeat) - 1;
  const hiStep = Math.ceil((boundaryFrame - minHalf - anchorTimelineFrame) / halfBeat) + 1;
  let best: number | null = null;
  for (let step = loStep; step <= hiStep; step += 1) {
    const start = beatGridFrame(anchorTimelineFrame, bpm, fps, step);
    const half = boundaryFrame - start;
    if (half < minHalf || half > maxHalf) continue;
    if (best === null || Math.abs(half - targetHalf) < Math.abs(best - targetHalf)) best = half;
  }
  return best;
}

/** Plan auto transitions for every boundary of `edl`. Pure; does not mutate. */
export function planAutoTransitions(
  edl: Edl,
  options: TransitionAutoOptions = {},
): TransitionAutoDecision[] {
  const fps = edl.fps > 0 ? edl.fps : 30;
  const bpm = saneBpm(options.bpm);
  const seed = typeof options.seed === 'number' && Number.isFinite(options.seed) ? options.seed : 1;
  const intensity = clamp01(options.intensity ?? 0.5);
  const regionStartFrame = edl.audio?.regionStartFrame ?? 0;
  const anchorSongFrame =
    typeof options.beatAnchorSongFrame === 'number' && Number.isFinite(options.beatAnchorSongFrame)
      ? Math.round(options.beatAnchorSongFrame)
      : regionStartFrame;
  // Grid in timeline frames: song frame = timeline frame + region start.
  const anchorTimelineFrame = anchorSongFrame - regionStartFrame;
  const lyricOffset = Math.round(options.lyricOffsetFrames ?? 0) || 0;
  const beat = beatFrames(bpm, fps);

  const decisions: TransitionAutoDecision[] = [];
  let lastTransitionBoundary = -Infinity;
  let lastKinds: AutoScoredKind[] = [];
  let lastDirection: TransitionDirection | undefined;

  for (let i = 1; i < edl.segments.length; i += 1) {
    const prev = edl.segments[i - 1];
    const next = edl.segments[i];
    const boundaryFrame = next.timelineStartFrame;
    const songBoundaryFrame = boundaryFrame + regionStartFrame;
    const prevDur = segmentTimelineDurationFrames(prev);
    const nextDur = segmentTimelineDurationFrames(next);
    const minNeighbour = Math.min(prevDur, nextDur);

    const beatPosition = (boundaryFrame - anchorTimelineFrame) / beat;
    const nearestBeat = Math.round(beatPosition);
    const beatPhaseError = Math.abs(beatPosition - nearestBeat);
    const onBeat = beatPhaseError <= 1 / beat; // within ~1 frame
    const onDownbeat = onBeat && ((nearestBeat % 4) + 4) % 4 === 0;
    const onPhraseBoundary = onBeat && ((nearestBeat % 8) + 8) % 8 === 0;

    const songSeconds = songBoundaryFrame / fps;
    const energyBefore =
      sectionEnergyAt(options.sections, songSeconds - 1 / fps) ??
      takeEnergy(options.takeEnergies, prev.takeId) ??
      0.5;
    const energyAfter =
      sectionEnergyAt(options.sections, songSeconds) ??
      takeEnergy(options.takeEnergies, next.takeId) ??
      0.5;
    const energyDelta = energyAfter - energyBefore;
    const meanEnergy = (energyBefore + energyAfter) / 2;

    const takeChanged = prev.takeId !== next.takeId;
    // Same take whose source runs straight through the boundary at the
    // same speed: there is no visible cut to transition across.
    const prevSourceEnd = prev.sourceStartFrame + prev.durationFrames;
    const seamlessSameTake =
      !takeChanged &&
      Math.abs(prevSourceEnd - next.sourceStartFrame) <= 1 &&
      segmentSpeed(prev) === segmentSpeed(next) &&
      !next.fixedSource;

    const lyricBoundary = lyricBoundaryAt(options.lyricLines, lyricOffset, songBoundaryFrame);
    const reasons: string[] = [];

    const base: Omit<TransitionAutoDecision, 'kind' | 'durationFrames' | 'intensity' | 'direction' | 'seed' | 'startFrame' | 'endFrame' | 'beatAlignedStart' | 'reasons'> = {
      segmentIndex: i,
      boundaryFrame,
      beatPosition,
      beatPhaseError,
      onDownbeat,
      onPhraseBoundary,
      energyBefore,
      energyAfter,
      energyDelta,
      takeChanged,
      seamlessSameTake,
      lyricBoundary,
    };
    const none = (reason: string): TransitionAutoDecision => ({
      ...base,
      kind: 'none',
      durationFrames: 0,
      intensity: 0,
      seed: 0,
      startFrame: boundaryFrame,
      endFrame: boundaryFrame,
      beatAlignedStart: false,
      reasons: [...reasons, reason],
    });

    // Manual transition the caller asked to keep — or a LOCKED
    // boundary, which Auto regenerate must never touch (edl.ts
    // `locked` contract): report it as-is.
    const existingSanitized = sanitizeTransitionIn(next.transitionIn);
    if (options.preserveExisting || existingSanitized?.locked) {
      const existing = existingSanitized;
      if (existing) {
        const half = Math.floor(existing.durationFrames / 2);
        const startFrame = boundaryFrame - half;
        // Aligned iff the start is a grid frame.
        const step = Math.round((startFrame - anchorTimelineFrame) / (beat / 2));
        decisions.push({
          ...base,
          kind: existing.kind,
          durationFrames: existing.kind === 'none' ? 0 : existing.durationFrames,
          intensity: existing.intensity ?? 0.5,
          seed: existing.seed ?? 0,
          ...(existing.direction ? { direction: existing.direction } : {}),
          startFrame: existing.kind === 'none' ? boundaryFrame : startFrame,
          endFrame: existing.kind === 'none' ? boundaryFrame : boundaryFrame + half,
          beatAlignedStart:
            existing.kind !== 'none' &&
            beatGridFrame(anchorTimelineFrame, bpm, fps, step) === startFrame,
          reasons: existing.locked ? ['preserved-existing', 'locked'] : ['preserved-existing'],
        });
        if (existing.kind !== 'none') {
          lastTransitionBoundary = boundaryFrame;
          if (AUTO_SCORED_KINDS.includes(existing.kind as AutoScoredKind)) {
            lastKinds = [...lastKinds.slice(-1), existing.kind as AutoScoredKind];
          }
          lastDirection = existing.direction;
        }
        continue;
      }
    }

    // --- Hard gates: no seed or intensity overrides these. ---
    if (seamlessSameTake) {
      decisions.push(none('seamless-same-take'));
      continue;
    }
    // Half-width cap: at most half of either neighbouring cut, so the
    // effective window (transitionWindows) equals the planned window
    // and neighbouring windows can never overlap.
    const maxHalf = Math.min(
      Math.floor(minNeighbour / 2),
      Math.floor(AUTO_MAX_DURATION_FRAMES / 2),
      Math.floor(MAX_TRANSITION_DURATION_FRAMES / 2),
    );
    const minHalf = Math.ceil(Math.max(AUTO_MIN_DURATION_FRAMES, MIN_TRANSITION_DURATION_FRAMES) / 2);
    if (maxHalf < minHalf) {
      decisions.push(none('neighbour-too-short'));
      continue;
    }
    if (lyricBoundary === 'mid-line' && meanEnergy >= 0.35) {
      // Don't smear a sung line; only a very calm mid-line cut may
      // still dissolve (handled by the scoring below).
      decisions.push(none('mid-lyric'));
      continue;
    }

    // --- Score the boundary. ---
    // Probability a transition belongs here at all.
    let p = 0.28;
    if (takeChanged) { p += 0.18; reasons.push('take-change'); }
    else { p += 0.05; reasons.push('same-take-jump'); } // masking a jump cut
    if (onPhraseBoundary) { p += 0.22; reasons.push('phrase-boundary'); }
    else if (onDownbeat) { p += 0.14; reasons.push('downbeat'); }
    else if (onBeat) { p += 0.06; reasons.push('on-beat'); }
    else if (beatPhaseError > 0.25) { p -= 0.18; reasons.push('off-beat'); }
    if (lyricBoundary === 'line-start' || lyricBoundary === 'line-end') {
      p += 0.2; reasons.push(`lyric-${lyricBoundary}`);
    } else if (lyricBoundary === 'between-lines') {
      p += 0.08; reasons.push('lyric-gap');
    } else if (lyricBoundary === 'mid-line') {
      p -= 0.25; reasons.push('mid-lyric-calm');
    }
    if (energyDelta >= 0.3) { p -= 0.45; reasons.push('energy-surge-hard-cut'); }
    else if (energyDelta <= -0.3) { p += 0.18; reasons.push('energy-fall'); }
    if (energyAfter >= 0.8 && energyDelta > 0.1) { p -= 0.2; reasons.push('energy-peak'); }
    if (meanEnergy >= 0.8) { p -= 0.22; reasons.push('high-energy'); }
    else if (meanEnergy <= 0.3) { p += 0.16; reasons.push('calm'); }
    if (minNeighbour < beat) { p -= 0.3; reasons.push('rapid-cut'); }
    else if (minNeighbour < beat * 2) { p -= 0.12; reasons.push('short-cuts'); }
    else if (minNeighbour >= beat * 8) { p += 0.08; reasons.push('long-cuts'); }
    // Clustering: a transition every cut reads as mud. Suppress by
    // beats since the last one — at normal (2s) cut rate this lands
    // roughly one transition in three boundaries, at chill (4s) most
    // structural boundaries still earn theirs.
    const beatsSinceTransition = (boundaryFrame - lastTransitionBoundary) / beat;
    if (beatsSinceTransition < 2) { p *= 0.1; reasons.push('recent-transition'); }
    else if (beatsSinceTransition < 4) { p *= 0.2; reasons.push('recent-transition'); }
    else if (beatsSinceTransition < 8) { p *= 0.4; reasons.push('recent-transition'); }
    if (segmentSpeed(prev) !== segmentSpeed(next)) { p += 0.06; reasons.push('speed-change'); }

    p = Math.min(0.97, Math.max(0.02, p * (0.35 + intensity * 1.3)));
    if (!options.bypassDensityRoll && boundaryRoll(seed, i, boundaryFrame, 0) >= p) {
      decisions.push(none('density-roll'));
      continue;
    }

    // --- Kind: feature-scored across the catalog, seeded weighted pick.
    // dip = structural (phrase / lyric edge / big fall); crossfade+blur =
    // smooth (calm, even energy, jump mask); whip/slide/push/zoom/flash/
    // glitch = kinetic (high or rising energy, downbeat, take change);
    // spin is a rare phrase-boundary flourish, never a staple.
    const scores: Record<AutoScoredKind, number> = {
      crossfade: 0.45, dip: 0.22, slide: 0.08, push: 0.08, 'whip-pan': 0.06,
      'zoom-blur': 0.1, 'echo-ghost': 0.12, spin: 0.02, glitch: 0.04, 'film-burn': 0.05,
    };
    if (onPhraseBoundary) { scores.dip += 0.5; scores.spin += 0.08; scores['zoom-blur'] += 0.1; }
    else if (onDownbeat) { scores.dip += 0.25; scores['zoom-blur'] += 0.18; scores['film-burn'] += 0.12; }
    if (lyricBoundary === 'line-start' || lyricBoundary === 'line-end') {
      scores.dip += 0.32; scores.crossfade += 0.1;
      scores['whip-pan'] *= 0.3; scores.glitch *= 0.3; scores.spin *= 0.3;
    }
    if (energyDelta <= -0.3) { scores.dip += 0.32; scores['echo-ghost'] += 0.15; }
    if (energyDelta >= 0.2) { scores['zoom-blur'] += 0.25; scores['film-burn'] += 0.2; scores['whip-pan'] += 0.15; }
    if (meanEnergy <= 0.3) {
      scores.crossfade += 0.3; scores['echo-ghost'] += 0.3;
      scores['whip-pan'] *= 0.2; scores.glitch *= 0.2; scores['film-burn'] *= 0.3; scores.spin *= 0.3;
    } else if (meanEnergy >= 0.65) {
      scores['whip-pan'] += 0.3; scores.slide += 0.18; scores.push += 0.18;
      scores['zoom-blur'] += 0.18; scores.glitch += 0.12;
      scores.crossfade *= 0.5; scores['echo-ghost'] *= 0.4;
    }
    if (Math.abs(energyDelta) <= 0.12) { scores.crossfade += 0.22; scores['echo-ghost'] += 0.12; }
    if (!takeChanged) {
      // Masking a same-take jump cut: only smooth kinds make sense.
      scores.crossfade += 0.5; scores['echo-ghost'] += 0.2;
      scores['whip-pan'] = scores.slide = scores.push = scores.spin = scores.glitch = scores['film-burn'] = 0;
      scores['zoom-blur'] *= 0.3; scores.dip *= 0.5;
    }
    if (lyricBoundary === 'mid-line' || lyricBoundary === 'between-lines') {
      scores.crossfade += 0.15; scores['echo-ghost'] += 0.1;
    }
    if (segmentSpeed(prev) !== segmentSpeed(next)) { scores.glitch += 0.15; scores['zoom-blur'] += 0.1; }
    if (minNeighbour < beat * 2) { scores['whip-pan'] += 0.12; scores['film-burn'] += 0.1; scores['echo-ghost'] *= 0.5; }
    // No kind three times running, and no immediate repeat of a
    // kinetic kind — variety is what makes auto feel directed.
    if (lastKinds.length === 2 && lastKinds[0] === lastKinds[1]) scores[lastKinds[0]] *= 0.25;
    const prevKind = lastKinds[lastKinds.length - 1];
    if (prevKind && prevKind !== 'crossfade' && prevKind !== 'dip') scores[prevKind] *= 0.4;

    const allowed = (options.allowedKinds ?? AUTO_DEFAULT_KINDS).filter(
      (k): k is AutoScoredKind => AUTO_SCORED_KINDS.includes(k as AutoScoredKind),
    );
    const eligible: readonly AutoScoredKind[] =
      allowed.length > 0
        ? allowed
        : AUTO_SCORED_KINDS.filter((k) => AUTO_DEFAULT_KINDS.includes(k));
    const kindEntries = (Object.entries(scores) as [AutoScoredKind, number][])
      .filter(([k, v]) => v > 0 && eligible.includes(k));
    // Squared weights: a dominant feature signal (phrase+fall+lyric
    // => dip) wins almost regardless of seed; the seed only decides
    // genuinely close calls.
    const totalScore = kindEntries.reduce((a, [, v]) => a + v * v, 0);
    let kindRoll = boundaryRoll(seed, i, boundaryFrame, 1) * totalScore;
    let kind: AutoScoredKind = 'crossfade';
    for (const [k, v] of kindEntries) {
      kindRoll -= v * v;
      if (kindRoll <= 0) { kind = k; break; }
    }
    reasons.push(`kind-${kind}`);

    // Intensity follows energy + kind family; direction alternates
    // (seeded) so consecutive directional moves don't all travel
    // the same way.
    const kinetic = kind === 'whip-pan' || kind === 'film-burn' || kind === 'glitch' || kind === 'spin';
    const effectIntensity = Math.round(
      Math.min(0.95, Math.max(0.25,
        0.35 + meanEnergy * 0.35 + (kinetic ? 0.2 : 0) + (kind === 'echo-ghost' || kind === 'crossfade' ? -0.1 : 0),
      )) * 100,
    ) / 100;
    let direction: TransitionDirection | undefined;
    if (kind === 'slide' || kind === 'push' || kind === 'whip-pan') {
      const dirs: TransitionDirection[] = ['left', 'right', 'up', 'down'];
      const pick = dirs[Math.floor(boundaryRoll(seed, i, boundaryFrame, 3) * dirs.length)];
      direction = pick === lastDirection
        ? dirs[(dirs.indexOf(pick) + 1) % dirs.length]
        : pick;
    }

    // --- Width: in beats by kind family, then snapped so the START
    // is on the grid. Kinetic kinds are tight, dissolves breathe,
    // high energy tightens everything.
    let targetBeats: number;
    if (kind === 'film-burn' || kind === 'glitch' || kind === 'whip-pan') targetBeats = 0.5;
    else if (kind === 'dip') targetBeats = onPhraseBoundary || energyDelta <= -0.3 ? 1 : 0.5;
    else if (kind === 'crossfade' || kind === 'echo-ghost')
      targetBeats = meanEnergy <= 0.3 ? 2 : meanEnergy >= 0.65 ? 0.5 : 1;
    else targetBeats = meanEnergy >= 0.65 ? 0.5 : 1; // slide/push/zoom/spin
    if (!takeChanged) targetBeats = Math.min(targetBeats, 0.5);
    // Seeded ±half-beat variety, only where features are not forcing.
    const variety = boundaryRoll(seed, i, boundaryFrame, 2);
    if (variety < 0.2) targetBeats = Math.max(0.5, targetBeats - 0.5);
    else if (variety > 0.85 && !kinetic) targetBeats += 0.5;

    const targetHalf = (targetBeats * beat) / 2;
    // Clamp to the CHOSEN kind's catalog range before snapping, so
    // the beat-aligned start survives the clamp (a 30f plan for
    // whip-pan/glitch, catalog max 24f, must not render 30f wide —
    // transitions audit P1). Even widths only: half bounds.
    const kindDef = getTransition(transitionIdForStoredKind(kind) ?? 'cross-dissolve');
    const half = alignedHalfWidth({
      boundaryFrame,
      anchorTimelineFrame,
      bpm,
      fps,
      targetHalf,
      minHalf: Math.max(minHalf, Math.ceil(kindDef.minDurationFrames / 2)),
      maxHalf: Math.min(maxHalf, Math.floor(kindDef.maxDurationFrames / 2)),
    });
    if (half === null) {
      decisions.push(none('no-grid-aligned-width'));
      continue;
    }

    decisions.push({
      ...base,
      kind,
      durationFrames: half * 2,
      intensity: effectIntensity,
      seed: Math.floor(boundaryRoll(seed, i, boundaryFrame, 4) * 0xffffffff) >>> 0,
      ...(direction ? { direction } : {}),
      startFrame: boundaryFrame - half,
      endFrame: boundaryFrame + half,
      beatAlignedStart: true,
      reasons,
    });
    lastTransitionBoundary = boundaryFrame;
    lastKinds = [...lastKinds.slice(-1), kind];
    if (direction) lastDirection = direction;
  }

  return decisions;
}

/**
 * Apply the auto plan: a NEW EDL whose segments differ from the input
 * only in `transitionIn` (first segment's is always stripped — it has
 * no entry boundary). Timeline starts, durations, source ranges,
 * speed, audio and `totalFrames` are untouched, so total length and
 * song sync cannot change. Undoable by the caller like any EDL commit.
 */
export function applyAutoTransitions(
  edl: Edl,
  options: TransitionAutoOptions = {},
): TransitionAutoResult {
  const decisions = planAutoTransitions(edl, options);
  const byIndex = new Map(decisions.map((d) => [d.segmentIndex, d]));
  const segments = edl.segments.map((segment, i) => {
    const decision = byIndex.get(i);
    // A preserved manual / locked transition rides through verbatim
    // (intensity, direction, auto flag, background settings and all).
    if (decision?.reasons.includes('preserved-existing')) return segment;
    const { transitionIn: _dropped, ...rest } = segment;
    if (!decision) return rest;
    const carried = carriedBoundarySettings(segment.transitionIn, decision.kind);
    if (decision.kind === 'none') {
      // Plain plan: hard cut stores nothing. Marked plan (shipped
      // Auto toggle): keep the scored hard cut + boundary settings
      // so the toggle stays on and Stable-location / jump survive.
      if (!options.markAutoBoundaries && !carried) return rest;
      const existing = sanitizeTransitionIn(segment.transitionIn);
      return {
        ...rest,
        transitionIn: {
          kind: 'none' as const,
          durationFrames: existing?.durationFrames ?? 12,
          ...(carried ?? {}),
          ...(options.markAutoBoundaries ? { auto: true, autoScored: true } : {}),
        },
      };
    }
    const transitionIn: EdlSegmentTransition = {
      kind: decision.kind,
      durationFrames: decision.durationFrames,
      intensity: decision.intensity,
      seed: decision.seed,
      ...(decision.direction ? { direction: decision.direction } : {}),
      ...(carried ?? {}),
      ...(options.markAutoBoundaries ? { auto: true, autoScored: true } : {}),
    };
    return { ...rest, transitionIn };
  });
  return { edl: { ...edl, segments }, decisions };
}

/**
 * Boundary settings an Auto re-pick must not silently drop
 * (transitions audit P2): background continuity / jump-cut, lock,
 * easing, focal, motion blur, beat alignment, and catalog params
 * the new kind also declares (sanitisation clamps them on read).
 * `colorHex` only carries into dip — elsewhere it would tint a
 * flash/burn the user never asked for. Undefined when nothing
 * carries, so stored transitions stay sparse.
 */
function carriedBoundarySettings(
  existingRaw: EdlSegmentTransition | undefined,
  nextKind: TransitionKind,
): Partial<EdlSegmentTransition> | undefined {
  const existing = sanitizeTransitionIn(existingRaw);
  if (!existing) return undefined;
  const out: Partial<EdlSegmentTransition> = {};
  const nextDefId = transitionIdForStoredKind(nextKind);
  const modeSupported =
    !existing.backgroundMode ||
    !nextDefId ||
    getTransition(nextDefId).backgroundModes.includes(existing.backgroundMode);
  if (existing.backgroundMode && modeSupported) out.backgroundMode = existing.backgroundMode;
  // Never carry a jump flag into a kind that cannot honour
  // background-cut — that is the inert-toggle state (audit P1).
  if (existing.locationJumpCutOnBeat && modeSupported) out.locationJumpCutOnBeat = true;
  if (existing.locked) out.locked = true;
  if (existing.easing) out.easing = existing.easing;
  if (existing.focalX !== undefined) out.focalX = existing.focalX;
  if (existing.focalY !== undefined) out.focalY = existing.focalY;
  if (existing.motionBlur !== undefined) out.motionBlur = existing.motionBlur;
  if (existing.beatAlign !== undefined) out.beatAlign = existing.beatAlign;
  if (existing.colorHex && nextKind === 'dip') out.colorHex = existing.colorHex;
  const nextId = transitionIdForStoredKind(nextKind);
  if (nextId && existing.params) {
    const keys = new Set(getTransition(nextId).params.map((spec) => spec.key));
    const params: Record<string, number | string | boolean> = {};
    for (const [key, value] of Object.entries(existing.params)) {
      // Universal intensity/direction are re-decided by the scorer.
      if (keys.has(key) && key !== 'intensity' && key !== 'direction') params[key] = value;
    }
    if (Object.keys(params).length > 0) out.params = params;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export interface TransitionAutoAtResult {
  edl: Edl;
  decision: TransitionAutoDecision | undefined;
}

/**
 * Shipped per-boundary Auto: feature-score ONE boundary in the
 * context of the whole cut (neighbouring manual transitions are
 * preserved and count toward clustering; the target's own manual
 * pick does not), then commit only that boundary — marked
 * `auto` + `autoScored`, duration already clamped to the picked
 * kind. The density roll is bypassed (explicit tap); hard gates
 * may still answer a scored hard cut. Other segments are returned
 * untouched (same objects).
 */
export function applyAutoTransitionAt(
  edl: Edl,
  segmentIndex: number,
  options: TransitionAutoOptions = {},
): TransitionAutoAtResult {
  if (segmentIndex < 1 || segmentIndex >= edl.segments.length) {
    return { edl, decision: undefined };
  }
  // Locked target: Auto must not touch it.
  if (sanitizeTransitionIn(edl.segments[segmentIndex].transitionIn)?.locked) {
    const decisions = planAutoTransitions(edl, { ...options, preserveExisting: true });
    return { edl, decision: decisions.find((d) => d.segmentIndex === segmentIndex) };
  }
  const planningEdl: Edl = {
    ...edl,
    segments: edl.segments.map((segment, i) => {
      if (i !== segmentIndex) return segment;
      const { transitionIn: _dropped, ...rest } = segment;
      return rest;
    }),
  };
  const { edl: planned, decisions } = applyAutoTransitions(planningEdl, {
    ...options,
    preserveExisting: true,
    bypassDensityRoll: true,
    markAutoBoundaries: true,
  });
  const decision = decisions.find((d) => d.segmentIndex === segmentIndex);
  // Re-attach the target's carried boundary settings (the planning
  // EDL stripped them with its manual transition).
  const target = edl.segments[segmentIndex];
  const plannedTarget = planned.segments[segmentIndex];
  const carried = decision
    ? carriedBoundarySettings(target.transitionIn, decision.kind)
    : undefined;
  const segments = edl.segments.map((segment, i) => {
    if (i !== segmentIndex) return segment;
    if (!plannedTarget.transitionIn) {
      const { transitionIn: _dropped, ...rest } = segment;
      return carried
        ? { ...rest, transitionIn: { kind: 'none' as const, durationFrames: 12, ...carried, auto: true, autoScored: true } }
        : { ...rest, transitionIn: { kind: 'none' as const, durationFrames: 12, auto: true, autoScored: true } };
    }
    return {
      ...segment,
      transitionIn: { ...plannedTarget.transitionIn, ...(carried ?? {}) },
    };
  });
  return { edl: { ...edl, segments }, decision };
}
