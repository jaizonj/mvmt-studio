import type {
  CompositeClipBackground,
  CompositeClipInput,
  CompositeClipVideoEffect,
  CompositeRequest,
  ResolvedLookParams,
} from '../../modules/mvmt-compositor/src/index';
import { renderCanvasForAspect, resolvePersonTransform } from './framing';
import {
  hasKeyframeTrack,
  nativeKeyframeList,
  resolveKeyframeParam,
  sanitizeKeyframeTracks,
  type KeyframeTracks,
} from './keyframes';
import type {
  AspectRatioId,
  MaskEnabledOverride,
  PersonTransform,
  ProjectFraming,
} from '../types';
import { DEFAULT_MASK_POSTER, DEFAULT_MASK_POSTER_ANIMATION } from './backgroundKinds';
import { PERSON_MASK_RECIPE } from './matteCache';
import {
  personRenderPayload,
  sanitizePersonRender,
  type PersonRenderConfig,
} from './posterStencil';
import {
  getTransition,
  resolveTransition,
  sanitizeTransitionParams,
  transitionIdForStoredKind,
  TRANSITION_BACKGROUND_MODES,
  type TransitionBackgroundMode,
  type TransitionId,
  type TransitionParams,
} from './transitions';
import {
  assumedBeatGrid,
  nearestBeatFrameOnGrid,
  peakFrameForBoundary,
  sanitizeBeatGrid,
  type BeatGrid,
} from './beatGrid';
import {
  getVideoEffectDef,
  resolveVideoEffects,
  sanitizeVideoEffects,
  type ResolvedVideoEffect,
  type VideoEffectInstance,
} from './videoEffects';
// Type-only: autoEffects.ts imports values from this module, so a
// runtime import back would cycle. The placement stack's runtime
// sanitisation (preset-id validation, cap) lives at the trust
// boundary in persistence.ts; layout only carries the stack.
import type { AutoPlacement } from './autoEffects';

export type { BeatGrid } from './beatGrid';

/**
 * Canonical Edit Decision List (EDL) — the ONE timeline representation
 * for the whole app (Overhaul Phase 1 contract; see docs/IMPLEMENTATION.md).
 *
 * Rules:
 * - INTEGER FRAMES are the editing source of truth. Seconds exist only
 *   at the native boundary (converted to CMTime by the Swift engine).
 * - Segments are sequential and gapless: segment N starts exactly where
 *   segment N-1 ended. `timelineStartFrame` is stored explicitly (not
 *   just implied by order) so partial selections, exports and native
 *   instructions never re-derive it differently.
 * - Every segment's source range is expressed in frames INSIDE its take,
 *   with the take's synchronization offset already applied by
 *   `sourceFrameForTimelineFrame` — the single shared mapping, so the
 *   shuffle, the editor, the preview and the exporter can never disagree
 *   about where a cut's footage comes from.
 * - The EDL is validated against MEASURED asset durations before it is
 *   allowed anywhere near a player or an exporter (`validateEdl`).
 * - Audio policy lives here too: by default the EDL renders the master
 *   song ONLY (take audio muted). Take audio is an explicit opt-in.
 */

export const EDL_VERSION = 1 as const;
/** Project frame rate — editing grid and native frameDuration. */
export const DEFAULT_FPS = 30;

/** Playback-rate bounds for a segment's video (Edit Modes Stage 1). */
export const MIN_SEGMENT_SPEED = 0.25;
export const MAX_SEGMENT_SPEED = 2;

export interface EdlSegment {
  id: string;
  takeId: string;
  /** First frame of this segment on the project timeline. */
  timelineStartFrame: number;
  /** First frame inside the source take (sync offset already applied). */
  sourceStartFrame: number;
  /** Length of the segment IN SOURCE FRAMES. Always > 0 in a valid EDL.
   *  The length it occupies ON THE TIMELINE is
   *  `segmentTimelineDurationFrames` — source frames divided by speed. */
  durationFrames: number;
  /**
   * Playback rate of the segment's VIDEO (0.25–2, undefined = 1):
   * 0.5 plays the source at half speed (twice as long on the
   * timeline), 2 at double speed. Video-only — the master song
   * always plays at 1x over the whole cut, so speed never touches
   * audio sync. The source range (`sourceStartFrame`,
   * `durationFrames`) is unchanged; only the mapping stretches.
   */
  speed?: number;
  /**
   * When true, the editor's sync re-anchor leaves this segment's
   * `sourceStartFrame` alone (Edit Modes Stage 2 — Repeat /
   * Stutter). A looped slice deliberately replays the SAME source
   * range at a later song position, which the anchor would
   * otherwise undo by re-deriving the source from the timeline
   * position — and the remainder after a loop is pinned too, so it
   * continues from where the slice ends instead of skipping ahead.
   * Only loops set this; every other segment stays song-anchored,
   * and swapping a pinned segment's take clears it (the new take
   * re-anchors to its performance at that song position).
   */
  fixedSource?: boolean;
  /**
   * Transition INTO this segment, across its entry boundary
   * (Edit Modes Stage 3; inspector catalog 2026-12-24). Lives on
   * the segment the transition leads into, so the first segment's
   * entry (no boundary) is meaningless — `layoutSegments` strips
   * it. A transition never changes the cut's total length or the
   * song sync — it overlaps the boundary (half on each side) and
   * is video-only. Absent = hard cut with default boundary
   * behaviour; an explicit `kind: 'none'` object is how the
   * inspector stores boundary settings (background continuity /
   * location jump-cut) on a hard cut.
   */
  transitionIn?: EdlSegmentTransition;
  /**
   * Per-clip person placement override (Editor → Frame): scale /
   * position of this segment's subject layer in the composite.
   * Wins over the take's and the project's (resolvePersonTransform
   * in src/lib/framing.ts). With a person-masking background only
   * the cut-out subject moves; without one the whole clip
   * reframes. Undefined = inherit; identity is never stored.
   */
  personTransform?: PersonTransform;
  /**
   * Per-cut mask override (Editor → Mask toggle / pair / swap;
   * see MaskEnabledOverride in src/types.ts). Absent = inherit
   * the take (masked iff the take has a background plate —
   * untouched cuts store and render byte-identically); true =
   * this cut renders masked (the take's plate/effect stack, or
   * the default poster plate with the take's dormant stack when
   * the take has no plate); false = this cut renders the
   * original room even when the take is masked. A mask pair is
   * just adjacent sub-segments carrying opposite values — no
   * timing field, so total length and song sync never move.
   * Carried by layoutSegments / validateEdl / persistence and
   * honoured by edlToCompositeRequest, the one preview=export
   * request builder.
   */
  maskEnabled?: boolean;
  /**
   * Per-cut mask/outline effect (Editor → Mask outline effects /
   * Auto presets; 2026-12-26 contract). Absent = inherit the
   * take's person effect; null = explicit NONE on this cut (the
   * take's effect is suppressed here, plate otherwise as
   * resolved); a config = this cut's effect. A config renders
   * over the resolved plate (poster/ambient/yours) — a resolved
   * plate always wins, including over a legacy
   * `outlineOnly: true`; only a config with no plate to resolve
   * (legacy orphan) keeps the exact original room plate
   * (kind 'blurred', blurAmount 0, dimAmount 0).
   * `maskEnabled: false` still suppresses
   * everything on the cut. Carried by layoutSegments /
   * validateEdl / persistence and honoured by
   * edlToCompositeRequest (preview = export, one builder).
   */
  maskEffect?: PersonRenderConfig | null;
  /**
   * Legacy outline flag. A resolved poster/ambient/user plate
   * WINS over it (backgrounds render over anything); it only
   * selects the original room plate (kind 'blurred', blur 0,
   * dim 0) when no plate resolves (orphan), with the cut
   * effect (or the take's effect when maskEffect is absent).
   * Absent/false = the take's plate as resolved.
   * Only `true` is ever stored.
   */
  outlineOnly?: boolean;
  /**
   * Provenance: id of the Auto preset that set this cut's mask
   * effect. Bookkeeping only — rendering never reads it.
   * Absent = not set by an Auto preset (legacy cuts store
   * byte-identically). Only a sane string survives layout /
   * validation (see sanitizeAutoPresetId).
   */
  maskAutoPresetId?: string;
  /**
   * Per-cut background plate opacity override 0..1 (2026-12-26
   * clone+opacity contract). Absent = inherit the take plate's
   * TakeBackground.backgroundOpacity (absent there = 1); a value
   * — including an explicit 1 forcing opaque over a faded take
   * plate — wins for this cut. Resolved in edlToCompositeRequest
   * into payload background.backgroundOpacity (omitted at 1, so
   * untouched cuts stay byte-identical), preview = export.
   * Carried by layoutSegments / validateEdl / persistence.
   */
  backgroundOpacity?: number;
  /**
   * Clone-from-another-take (2026-12-26): with a clone person
   * effect on this cut (maskEffect twin/triple/mirror/echo, or
   * the take's clone effect), the extra copies are THIS take's
   * masked person instead of copies of the cut's own. Absent =
   * own-person clones. Resolved at request build to payload
   * background.cloneTakeId + cloneUri (the take's current URI via
   * the same takeUri lookup as clips; a missing/self reference
   * drops to own-person clones, never a stale file). Native
   * samples the clone at the same clip-local source time as the
   * main clip — takes share the song region, so the clone
   * performs the same song moment (per-take sync calibration of
   * the clone take is NOT applied; that would need a sync lookup
   * in the request builder). Inert without a masked plate/effect
   * on the cut (maskEnabled false suppresses it with everything).
   * Carried by layoutSegments / validateEdl / persistence;
   * maskRequiredTakeIds includes it so its mask is prepared.
   */
  cloneTakeId?: string;
  /**
   * Per-cut video effects stack (CapCut-style sustained /
   * animation effects; catalog + instance contract in
   * src/lib/videoEffects.ts). Whole-frame effects over the staged
   * clip — they need NO person mask, so they never add the take
   * to maskRequiredTakeIds and render on masked and unmasked cuts
   * alike (`maskEnabled: false` suppresses the plate/effect
   * layer, not these). Windows are cut-local TIMELINE frames
   * (startOffsetFrames from the cut start; absent = catalog
   * anchor, absent duration = catalog default / whole cut).
   * Absent = no effects (legacy cuts store and request
   * byte-identically; an empty stack is never stored — layout
   * drops it back to absent). Carried by layoutSegments (copied,
   * explicit offsets clamped into the cut) / validateEdl /
   * editModes splits / persistence and honoured by
   * edlToCompositeRequest, the one preview=export request
   * builder.
   */
  videoEffects?: VideoEffectInstance[];
}

/** The per-cut mask fields forwarded to the take-background
 *  resolver (third argument of `takeBackground`): the segment's
 *  sanitised maskEffect (absent = inherit, null = explicit
 *  none, config = this cut's effect) and legacy outlineOnly
 *  flag (a resolved plate wins over it; it only selects the
 *  room when no plate resolves). backgroundRequestForTake
 *  accepts the same shape in its options, so the
 *  editor/export wiring forwards it verbatim. */
export interface CutMaskOverride {
  maskEffect?: PersonRenderConfig | null;
  outlineOnly?: boolean;
  /** Segment backgroundOpacity override (sanitised), forwarded so
   *  the resolver can fold it over the take plate's opacity. */
  backgroundOpacity?: number;
  /** Segment cloneTakeId (sanitised), forwarded so the resolver
   *  can resolve cloneUri from its takes list. */
  cloneTakeId?: string;
}

/**
 * Sanitised per-cut mask override: only a literal boolean
 * survives; anything else (absent, null, junk from an old or
 * hand-edited file) reads as inherit. The single sanitisation
 * point — layout, validation, persistence and the request
 * builder all read the field through here, so a malformed
 * stored value can never force or suppress a plate.
 */
export function sanitizeMaskEnabled(value: unknown): MaskEnabledOverride {
  return typeof value === 'boolean' ? value : undefined;
}

/**
 * Sanitised per-cut mask effect: absent/junk reads as inherit
 * (undefined), an explicit null stays null (explicit none this
 * cut), and a config resolves through sanitizePersonRender
 * (fully resolved, clamped; 'normal'/unknown mode = inherit,
 * never a forced none — the UI stores null for none). The
 * single sanitisation point — layout, validation, persistence
 * and the request builder all read the field through here.
 */
export function sanitizeMaskEffect(
  value: unknown,
): PersonRenderConfig | null | undefined {
  if (value === null) return null;
  if (value === undefined) return undefined;
  return sanitizePersonRender(value);
}

/** Sanitised outlineOnly: only literal `true` survives (false
 *  and junk read as absent, so untouched cuts stay
 *  byte-identical). */
export function sanitizeOutlineOnly(value: unknown): true | undefined {
  return value === true ? true : undefined;
}

/**
 * Sanitised background opacity (segment override or take plate):
 * a finite number clamps to 0..1 — an explicit 1 SURVIVES on a
 * segment (it forces opaque over a faded take plate); anything
 * else (absent, NaN, junk) reads as absent = inherit / opaque.
 * The single sanitisation point for the segment field; the take
 * plate field goes through backgrounds.ts with the same rule.
 */
export function sanitizeBackgroundOpacity(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(1, Math.max(0, value))
    : undefined;
}

/**
 * Sanitised cloneTakeId: a non-empty string survives verbatim
 * (take ids are exact); anything else reads as absent =
 * own-person clones.
 */
export function sanitizeCloneTakeId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Sanitised provenance / base string (maskAutoPresetId,
 * transition autoPresetId, autoBase shuffleFrequency/lookId):
 * only a sane string survives — a string that is non-empty
 * after trimming, at most 128 chars, with no control
 * characters. Anything else (absent, junk from an old or
 * hand-edited file) reads as absent, so legacy cuts store and
 * request byte-identically. The single sanitisation point —
 * layout, validation and the segment copy paths all read
 * these fields through here. (Preset-id validity against the
 * Auto catalog is not checked here: that would cycle into
 * autoEffects.ts, and provenance must survive a preset being
 * renamed/removed.)
 */
export function sanitizeAutoPresetId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 128) return undefined;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return undefined;
  return trimmed;
}

/**
 * Sanitised per-cut video effects stack: the catalog sanitiser
 * (src/lib/videoEffects.ts — unknown kinds dropped, params
 * completed/clamped, duplicate ids keep the first, capped per
 * cut) plus the EDL-level rules: absent/junk/empty reads as
 * absent (undefined — a legacy cut stores and requests
 * byte-identically, an empty stack is never stored), the result
 * is always a fresh copy (instances and params cloned, so layout
 * never aliases the caller's objects), and an explicit
 * `startOffsetFrames` clamps into the cut when its timeline
 * length is known — an offset at/past the cut end would never
 * start, so it lands on the last frame instead of silently
 * vanishing after a trim/split. Anchor-default windows (no
 * explicit offset) are untouched: they re-resolve against
 * whatever length the cut ends up. The single sanitisation
 * point — layout, validation and the request builder all read
 * the field through here (persistence reads the catalog
 * sanitiser directly; hydration doesn't know the laid-out
 * timeline length, layout clamps on the next commit).
 */
export function sanitizeSegmentVideoEffects(
  value: unknown,
  timelineDurationFrames?: number,
): VideoEffectInstance[] | undefined {
  const clean = sanitizeVideoEffects(value);
  if (clean.length === 0) return undefined;
  if (
    timelineDurationFrames === undefined ||
    !Number.isFinite(timelineDurationFrames) ||
    timelineDurationFrames < 1
  ) {
    return clean;
  }
  const maxOffset = Math.floor(timelineDurationFrames) - 1;
  return clean.map((effect) =>
    effect.startOffsetFrames !== undefined && effect.startOffsetFrames > maxOffset
      ? { ...effect, startOffsetFrames: maxOffset }
      : effect,
  );
}

/**
 * Carried Auto placement stack for a layout rebuild: a fresh copy
 * (array + entries) when the base EDL carries placements, absent
 * when it carries none/an empty stack (legacy byte-identical).
 * Structural only — preset-id validation and the 24 cap are
 * hydration's job (persistence.ts); layout is internal and must
 * not drop a placement the editor just recorded.
 */
function carriedAutoPlacements(base: Edl): AutoPlacement[] | undefined {
  const placements = base.autoPlacements;
  if (!Array.isArray(placements) || placements.length === 0) return undefined;
  return placements.map((placement) => ({ ...placement }));
}

/** One autoBase segment, copied (never aliased — nested
 *  transition/mask/person/effect objects copied too) with its
 *  provenance strings sanitised. Structural otherwise: the
 *  snapshot's timing/source fields ride verbatim, exactly as
 *  autoPlacements entries do. */
function copiedAutoBaseSegment(segment: EdlSegment): EdlSegment {
  const copy: EdlSegment = { ...segment };
  const maskAutoPresetId = sanitizeAutoPresetId(segment.maskAutoPresetId);
  if (maskAutoPresetId) copy.maskAutoPresetId = maskAutoPresetId;
  else delete copy.maskAutoPresetId;
  if (segment.transitionIn && typeof segment.transitionIn === 'object') {
    const transitionIn = { ...segment.transitionIn };
    if (transitionIn.params && typeof transitionIn.params === 'object') {
      transitionIn.params = { ...transitionIn.params };
    }
    const autoPresetId = sanitizeAutoPresetId(transitionIn.autoPresetId);
    if (autoPresetId) transitionIn.autoPresetId = autoPresetId;
    else delete transitionIn.autoPresetId;
    copy.transitionIn = transitionIn;
  }
  if (segment.maskEffect && typeof segment.maskEffect === 'object') {
    copy.maskEffect = { ...segment.maskEffect };
  }
  if (segment.personTransform && typeof segment.personTransform === 'object') {
    copy.personTransform = { ...segment.personTransform };
  }
  if (Array.isArray(segment.videoEffects)) {
    copy.videoEffects = segment.videoEffects.map((effect) => ({
      ...effect,
      ...(effect.params && typeof effect.params === 'object'
        ? { params: { ...effect.params } }
        : {}),
    }));
  }
  return copy;
}

/**
 * Carried Auto base snapshot for a layout rebuild: a fresh copy
 * (segments copied, never aliased) when the base EDL carries
 * one, absent when it carries none / an empty or malformed
 * snapshot (legacy byte-identical). shuffleFrequency/lookId
 * keep only sane strings and lookIntensity only a finite
 * number (clamped 0..1, mirroring persistence hydration),
 * independently — a junk value drops that field, never the
 * snapshot. Dropping lookIntensity here would lose the
 * persisted field on every layout rebuild.
 */
function carriedAutoBase(base: Edl): Edl['autoBase'] {
  const raw = base.autoBase;
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.segments)) {
    return undefined;
  }
  const segments = raw.segments
    .filter((segment) => segment && typeof segment === 'object')
    .map(copiedAutoBaseSegment);
  if (segments.length === 0) return undefined;
  const shuffleFrequency = sanitizeAutoPresetId(raw.shuffleFrequency);
  const lookId = sanitizeAutoPresetId(raw.lookId);
  const lookIntensity =
    typeof raw.lookIntensity === 'number' && Number.isFinite(raw.lookIntensity)
      ? Math.min(1, Math.max(0, raw.lookIntensity))
      : undefined;
  return {
    segments,
    ...(shuffleFrequency ? { shuffleFrequency } : {}),
    ...(lookId ? { lookId } : {}),
    ...(lookIntensity !== undefined ? { lookIntensity } : {}),
  };
}

/**
 * Stored transition kind: a catalog id from src/lib/transitions.ts
 * (32 entries — classic / music / masked), the legacy Edit Modes
 * Stage 3 alias 'crossfade' (= 'cross-dissolve'; 'dip' is already
 * a catalog id), or 'none' — an explicit hard cut carrying
 * boundary settings. Legacy projects migrate by identity: stored
 * dip/crossfade objects hydrate unchanged and the inspector shows
 * them as Dip / Cross Dissolve.
 */
export type TransitionKind = TransitionId | 'crossfade' | 'none';

/** Travel direction for directional kinds (slide / push / whip…). */
export type TransitionDirection = 'left' | 'right' | 'up' | 'down';

/** Progress curves (architecture §3); 'bounce-soft' overshoots gently. */
export type TransitionEasingName =
  | 'linear'
  | 'ease-in'
  | 'ease-out'
  | 'ease-in-out'
  | 'snap'
  | 'bounce-soft';

export const TRANSITION_EASINGS: readonly TransitionEasingName[] = [
  'linear',
  'ease-in',
  'ease-out',
  'ease-in-out',
  'snap',
  'bounce-soft',
];

/**
 * A transition into a segment (docs/TRANSITION-ENGINE.md §3.1).
 * `durationFrames` is the FULL width — it spans half on each side
 * of the boundary; the effective half-width is computed by
 * `transitionWindows` (clamped so windows never overlap and never
 * exceed the neighbouring cuts) and handed to the native builder.
 *
 * Sparse: every field beyond kind/duration is optional and only
 * stored when it differs from the catalog default, so a legacy
 * `{ kind: 'dip', durationFrames: 12 }` hydrates byte-identical.
 */
export interface EdlSegmentTransition {
  kind: TransitionKind;
  /** Full transition width in frames. */
  durationFrames: number;
  /** Catalog params (sparse; absent keys = catalog defaults). */
  params?: TransitionParams;
  /**
   * What the person-masking background does across this boundary
   * (transitions.ts TransitionBackgroundMode): 'with-clip'
   * (default — the location transitions with the clip) vs
   * 'continuity' (stable location — one shared background holds
   * still, only the performer transitions), plus the masked
   * person-only / background-only / background-cut modes. Absent
   * = the catalog entry's default.
   */
  backgroundMode?: TransitionBackgroundMode;
  /** Deterministic noise seed, assigned once on apply. */
  seed?: number;
  /**
   * Universal inspector controls, kept top-level (not in params)
   * because not every catalog entry declares them: effect
   * strength 0..1 (absent = DEFAULT_TRANSITION_INTENSITY) and
   * travel direction (absent = 'left'). Both merge into the
   * resolved params the native request carries.
   */
  intensity?: number;
  direction?: TransitionDirection;
  /** Progress curve. Absent = the catalog entry's easing. */
  easing?: TransitionEasingName;
  /** Motion-blur strength 0..1 for blur-bearing kinds. Absent = kind default. */
  motionBlur?: number;
  /** Focal point in 0..1 canvas space (zoom / iris / spin pivot). */
  focalX?: number;
  focalY?: number;
  /** Colour treatment (#RRGGBB) for dip / flash / burn variants. */
  colorHex?: string;
  /** Beat alignment of the effect peak: 0 = on the boundary
   *  (default), -1/+1 = nearest beat before/after, inside the
   *  window (beatGrid.ts). The window never moves. */
  beatAlign?: -1 | 0 | 1;
  /** Locked: Auto Mode regenerate / shuffle re-pick leaves this
   *  boundary untouched. */
  locked?: boolean;
  /**
   * Auto Mode for this boundary: MVMT picked the transition.
   * With `autoScored` the stored `kind` IS the feature-scored pick
   * (transitionAuto.ts, committed by the inspector toggle /
   * apply-to-all) and renders as stored. Without it the flag is a
   * legacy pre-scorer Auto boundary and `resolvedTransitionKind`
   * hash-rotates until the user re-picks Auto. Turning Auto off
   * keeps the resolved kind as the manual choice. (Shuffle itself
   * never invents transitions — Auto is an explicit opt-in, §9.)
   */
  auto?: boolean;
  /** Stored kind/duration/intensity came from the feature scorer. */
  autoScored?: boolean;
  /**
   * Provenance: id of the Auto preset that set this boundary's
   * transition. Bookkeeping only — rendering never reads it.
   * Absent = not set by an Auto preset (legacy transitions
   * store byte-identically). Only a sane string survives
   * sanitisation (see sanitizeAutoPresetId).
   */
  autoPresetId?: string;
  /**
   * Location jump-cut on the beat: the background location swaps
   * hard on the beat nearest the boundary instead of blending
   * through the transition (paired with backgroundMode
   * 'background-cut' by the inspector). Absent/false = the
   * location follows the transition like everything else.
   */
  locationJumpCutOnBeat?: boolean;
}

/** Default transition width: 12 frames (0.4 s at 30fps). */
export const DEFAULT_TRANSITION_DURATION_FRAMES = 12;
/** Stored transition widths are clamped to [4, 90] frames globally;
 *  each catalog entry narrows that further (transitions.ts). */
export const MIN_TRANSITION_DURATION_FRAMES = 4;
export const MAX_TRANSITION_DURATION_FRAMES = 90;
/** Default effect strength when `intensity` is absent. */
export const DEFAULT_TRANSITION_INTENSITY = 0.5;
/** Assumed tempo for the beat grid (matches analysis.ts DEFAULT_BPM). */
export const TRANSITION_BEAT_BPM = 120;

/**
 * Sanitised playback rate for a segment: finite, clamped to
 * [0.25, 2], default 1. The single sanitisation point — every
 * consumer (layout, validation, the composition request) reads
 * speed through here, so a stale or out-of-range stored value can
 * never break the timeline math.
 */
export function segmentSpeed(segment: { speed?: number }): number {
  const s = segment.speed;
  // Non-positive speeds are meaningless (0x = an infinitely long
  // cut) — they fall back to 1x, not up to the 0.25 minimum.
  if (typeof s !== 'number' || !Number.isFinite(s) || s <= 0) return 1;
  return Math.min(MAX_SEGMENT_SPEED, Math.max(MIN_SEGMENT_SPEED, s));
}

/**
 * Length of a segment ON THE TIMELINE, in frames — what the cut
 * actually occupies. Slow segments stretch (source / 0.5 = 2× the
 * frames), fast segments compress. Always ≥ 1.
 */
export function segmentTimelineDurationFrames(segment: EdlSegment): number {
  return Math.max(1, Math.round(segment.durationFrames / segmentSpeed(segment)));
}

/**
 * Sanitised transition — the single sanitisation point, and the
 * hydration/migration path: every consumer (layout, validation,
 * persistence, the inspector, the composition request) reads
 * transitions through here, so a stale or malformed stored value
 * can never break the render or the UI.
 *
 * - Unknown/missing kind drops the transition entirely (hard cut).
 * - Legacy dip/crossfade objects pass through unchanged — new
 *   fields are only kept when present and valid, never invented.
 * - Duration clamps to the catalog entry's range inside [2, 90]
 *   (resolveTransition); params keep only catalog keys, clamped,
 *   with default-valued keys dropped back to sparse.
 * - backgroundMode keeps only modes the entry supports, and only
 *   when it differs from the entry default.
 * - intensity clamps to 0..1; direction keeps known values;
 *   auto / jump-cut keep only literal `true`; seed keeps finite.
 */
export function sanitizeTransitionIn(
  t: EdlSegmentTransition | undefined | null,
): EdlSegmentTransition | undefined {
  if (!t || typeof t !== 'object') return undefined;
  const raw = t as unknown as Record<string, unknown>;
  const extras: Partial<EdlSegmentTransition> = {};
  if (typeof raw.intensity === 'number' && Number.isFinite(raw.intensity)) {
    extras.intensity = Math.min(1, Math.max(0, raw.intensity));
  }
  if (
    raw.direction === 'left' ||
    raw.direction === 'right' ||
    raw.direction === 'up' ||
    raw.direction === 'down'
  ) {
    extras.direction = raw.direction;
  }
  if (raw.auto === true) extras.auto = true;
  // Scored provenance only means anything alongside Auto.
  if (raw.auto === true && raw.autoScored === true) extras.autoScored = true;
  // Auto-preset provenance: only a sane string survives,
  // independent of the auto flag (a preset can leave a hard
  // cut / a later manual tweak keeps its origin recorded).
  const autoPresetId = sanitizeAutoPresetId(raw.autoPresetId);
  if (autoPresetId) extras.autoPresetId = autoPresetId;
  if (raw.locked === true) extras.locked = true;
  if (
    typeof raw.easing === 'string' &&
    TRANSITION_EASINGS.includes(raw.easing as TransitionEasingName)
  ) {
    extras.easing = raw.easing as TransitionEasingName;
  }
  const clamp01Field = (key: 'motionBlur' | 'focalX' | 'focalY') => {
    const v = raw[key];
    if (typeof v === 'number' && Number.isFinite(v)) {
      extras[key] = Math.min(1, Math.max(0, v));
    }
  };
  clamp01Field('motionBlur');
  clamp01Field('focalX');
  clamp01Field('focalY');
  if (typeof raw.colorHex === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.colorHex)) {
    extras.colorHex = raw.colorHex.toUpperCase();
  }
  if (raw.beatAlign === -1 || raw.beatAlign === 1) extras.beatAlign = raw.beatAlign;
  if (raw.locationJumpCutOnBeat === true) extras.locationJumpCutOnBeat = true;
  if (typeof raw.seed === 'number' && Number.isFinite(raw.seed)) {
    extras.seed = Math.floor(Math.abs(raw.seed)) % 2_147_483_647;
  }
  const backgroundMode =
    typeof raw.backgroundMode === 'string' &&
    TRANSITION_BACKGROUND_MODES.includes(raw.backgroundMode as TransitionBackgroundMode)
      ? (raw.backgroundMode as TransitionBackgroundMode)
      : undefined;

  if (raw.kind === 'none') {
    // Explicit hard cut: no catalog entry, so duration clamps to
    // the global range and params pass as a plain sparse record
    // (kept so re-picking a kind restores its settings).
    const d =
      typeof raw.durationFrames === 'number' && Number.isFinite(raw.durationFrames)
        ? Math.round(raw.durationFrames)
        : DEFAULT_TRANSITION_DURATION_FRAMES;
    const params: TransitionParams = {};
    if (raw.params && typeof raw.params === 'object' && !Array.isArray(raw.params)) {
      for (const [k, v] of Object.entries(raw.params as Record<string, unknown>)) {
        if (
          (typeof v === 'number' && Number.isFinite(v)) ||
          typeof v === 'string' ||
          typeof v === 'boolean'
        ) {
          params[k] = v;
        }
      }
    }
    return {
      kind: 'none',
      durationFrames: Math.min(
        MAX_TRANSITION_DURATION_FRAMES,
        Math.max(MIN_TRANSITION_DURATION_FRAMES, d),
      ),
      ...(Object.keys(params).length > 0 ? { params } : {}),
      ...(backgroundMode && backgroundMode !== 'with-clip' ? { backgroundMode } : {}),
      ...extras,
    };
  }

  const id = transitionIdForStoredKind(raw.kind);
  if (!id) return undefined;
  const def = getTransition(id);
  const resolved = resolveTransition({
    kind: raw.kind as TransitionId | 'crossfade',
    durationFrames: raw.durationFrames as number,
    params: raw.params as TransitionParams | undefined,
    backgroundMode,
    seed: raw.seed as number | undefined,
  });
  if (!resolved) return undefined;
  // Back to sparse: drop params sitting at their catalog default.
  const complete = sanitizeTransitionParams(def, raw.params as TransitionParams | undefined);
  const params: TransitionParams = {};
  for (const spec of def.params) {
    if (complete[spec.key] !== spec.default) params[spec.key] = complete[spec.key];
  }
  return {
    // Keep the stored kind verbatim ('crossfade' stays 'crossfade')
    // — migration is identity, resolution aliases it.
    kind: raw.kind as TransitionKind,
    durationFrames: resolved.durationFrames,
    ...(Object.keys(params).length > 0 ? { params } : {}),
    ...(resolved.backgroundMode !== def.defaultBackgroundMode
      ? { backgroundMode: resolved.backgroundMode }
      : {}),
    ...extras,
  };
}

/** Effective intensity (stored value or the default). */
export function transitionIntensity(t: EdlSegmentTransition | undefined): number {
  return t?.intensity ?? DEFAULT_TRANSITION_INTENSITY;
}

/** Effective direction (stored value, params direction, or 'left'). */
export function transitionDirection(t: EdlSegmentTransition | undefined): TransitionDirection {
  if (t?.direction) return t.direction;
  const p = t?.params?.direction;
  return p === 'right' || p === 'up' || p === 'down' ? p : 'left';
}

/** Effective background mode (stored value or the entry default). */
export function transitionBackgroundMode(
  t: EdlSegmentTransition | undefined,
): TransitionBackgroundMode {
  if (!t) return 'with-clip';
  if (t.backgroundMode) return t.backgroundMode;
  const id = transitionIdForStoredKind(t.kind);
  return id ? getTransition(id).defaultBackgroundMode : 'with-clip';
}

/** LEGACY Auto rotation — only for pre-scorer `auto` flags with no
 *  `autoScored` provenance (stored projects). Shipped Auto commits
 *  the feature-scored pick from transitionAuto.ts instead; this
 *  hash survives so old projects render unchanged until re-picked. */
export const AUTO_ROTATION_KINDS: readonly TransitionId[] = [
  'cross-dissolve',
  'whip-pan',
  'zoom-blur',
  'slide',
  'beat-drop-zoom',
  'dip',
  'push',
  'glitch',
];

/**
 * The catalog id that actually renders at a boundary: the stored
 * kind (legacy 'crossfade' aliased). Scored Auto (`autoScored`)
 * stores its feature-scored pick as that kind — including a
 * scored hard cut ('none') — so preview and export resolve it
 * identically with no render-time choice. Only a legacy `auto`
 * flag without provenance hash-rotates (deterministic per
 * segment+take) until the user re-picks Auto in the inspector.
 * Turning Auto off stores this resolved kind as the manual
 * choice, so the picture doesn't change.
 */
export function resolvedTransitionKind(
  t: EdlSegmentTransition,
  seed: string,
): TransitionId | 'none' {
  if (!t.auto || t.autoScored) return transitionIdForStoredKind(t.kind) ?? 'none';
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AUTO_ROTATION_KINDS[hash % AUTO_ROTATION_KINDS.length];
}

/**
 * Nearest beat frame to a boundary on the assumed beat grid
 * (TRANSITION_BEAT_BPM from timeline frame 0 — the same assumed
 * grid analysis.ts builds sections on; there is no measured beat
 * track yet). Used by the location jump-cut: the location swaps
 * on this frame instead of at the boundary.
 */
export function nearestBeatFrame(
  boundaryFrame: number,
  fps: number,
  grid: BeatGrid = assumedBeatGrid({ fps, durationFrames: 0 }),
): number {
  return nearestBeatFrameOnGrid(sanitizeBeatGrid(grid), boundaryFrame, fps);
}

export interface TransitionWindow {
  /** Timeline frame of the boundary. */
  boundaryFrame: number;
  /** Resolved catalog id (Auto Mode applied; never 'none'). */
  kind: TransitionId;
  /** Effective half-width in frames, after clamping. */
  halfFrames: number;
  /** Index of the segment the transition leaves. */
  outIndex: number;
  /** Index of the segment the transition enters. */
  inIndex: number;
  /** Effect strength 0..1 (default folded in). */
  intensity: number;
  direction: TransitionDirection;
  auto: boolean;
  backgroundMode: TransitionBackgroundMode;
  /** Complete resolved catalog params (+ intensity/direction). */
  params: TransitionParams;
  seed: number;
  locationJumpCutOnBeat: boolean;
  /** Beat frame the location jump-cuts on (only when enabled). */
  locationJumpCutFrame?: number;
  /** Resolved progress curve (stored easing or catalog default). */
  easing: TransitionEasingName;
  motionBlur?: number;
  focalX?: number;
  focalY?: number;
  colorHex?: string;
  beatAlign: -1 | 0 | 1;
  /** Frame the effect peaks on (beat-aligned; = boundary by default). */
  peakFrame: number;
  locked: boolean;
}

/**
 * The effective transition windows of an EDL — the resolved form
 * of every segment's `transitionIn`, ready for the native builder.
 * A window spans [boundary − half, boundary + half]; the half is
 * the requested duration / 2, capped at a third of the shorter
 * neighbouring cut's TIMELINE length (floor(minNeighbour / 3))
 * so every cut keeps a masked body outside its transitions:
 * a 15f cut in a fast/rapid shuffle hosts at most a 5f half on
 * each side (5f in + 5f body + 5f out), 8f/7f cuts a 2f half,
 * and a 30f cut is unchanged for a 15f transition (half 7f).
 * The cap also makes neighbouring windows non-overlapping by
 * construction (each side takes at most a third of the shared
 * cut). A window is never dropped for shrinking — its
 * effective duration may fall below the catalog minimum —
 * except when the shorter neighbour is under 3 frames, where
 * the cap is 0 and the boundary hard-cuts. A transition on
 * the first segment (no boundary) produces nothing. Total
 * timeline length is unchanged — windows overlap the boundary,
 * they never extend the cut. Preview and export share this
 * builder, so both reserve the same body.
 */
export function transitionWindows(
  edl: Edl,
  beatGrid: BeatGrid = assumedBeatGrid({ fps: edl.fps, durationFrames: edl.totalFrames }),
): TransitionWindow[] {
  const grid = sanitizeBeatGrid(beatGrid);
  const raw: TransitionWindow[] = [];
  for (let i = 1; i < edl.segments.length; i += 1) {
    const t = sanitizeTransitionIn(edl.segments[i].transitionIn);
    if (!t) continue;
    const kind = resolvedTransitionKind(t, `${edl.segments[i].id}:${edl.segments[i].takeId}`);
    // Explicit hard cut: no window — its boundary settings ride
    // the composition request directly (edlToCompositeRequest).
    if (kind === 'none') continue;
    const prevDur = segmentTimelineDurationFrames(edl.segments[i - 1]);
    const nextDur = segmentTimelineDurationFrames(edl.segments[i]);
    // Clamp duration to the RESOLVED kind's catalog range, not just
    // the stored kind's: a legacy Auto boundary stored as a 60f
    // cross-dissolve resolving to whip-pan (max 24f) must not
    // render a 60f whip window (transitions audit P1).
    const resolvedDef = getTransition(kind);
    const clampedDuration = Math.min(
      resolvedDef.maxDurationFrames,
      Math.max(resolvedDef.minDurationFrames, t.durationFrames),
    );
    // Masked-body reserve: cap the half at a third of the
    // shorter neighbour (see the function doc). The catalog
    // minimum clamps the REQUESTED duration above; the
    // effective window may still shrink below it here rather
    // than swallowing a fast cut whole or being dropped.
    const bodyReserveCap = Math.floor(Math.min(prevDur, nextDur) / 3);
    const half = Math.min(Math.floor(clampedDuration / 2), bodyReserveCap);
    if (half < 1) continue;
    raw.push({
      boundaryFrame: edl.segments[i].timelineStartFrame,
      kind,
      halfFrames: half,
      outIndex: i - 1,
      inIndex: i,
      intensity: transitionIntensity(t),
      direction: transitionDirection(t),
      auto: t.auto === true,
      backgroundMode: transitionBackgroundMode(t),
      params: (() => {
        const def = getTransition(kind);
        const params = sanitizeTransitionParams(def, t.params);
        // Universal intensity shadows a catalog `intensity` param
        // (glitch / film-burn / …): one strength control, consumed
        // natively as descriptor intensity.
        if (def.params.some((spec) => spec.key === 'intensity')) {
          params.intensity = transitionIntensity(t);
        }
        // Universal direction shadows a catalog `direction` param
        // ONLY when that param is the left/right/up/down travel
        // direction. Enum directions (zoom in/out, spin clockwise,
        // shutter horizontal…) keep their catalog value — the old
        // unconditional overwrite silently destroyed them.
        const directionSpec = def.params.find((spec) => spec.key === 'direction');
        if (
          directionSpec?.options?.every((option) =>
            ['left', 'right', 'up', 'down'].includes(option),
          )
        ) {
          params.direction = transitionDirection(t);
        }
        return params;
      })(),
      seed: t.seed ?? 0,
      locationJumpCutOnBeat: t.locationJumpCutOnBeat === true,
      ...(t.locationJumpCutOnBeat
        ? {
            locationJumpCutFrame: nearestBeatFrame(
              edl.segments[i].timelineStartFrame,
              edl.fps,
              grid,
            ),
          }
        : {}),
      easing: t.easing ?? getTransition(kind).easing,
      ...(t.motionBlur !== undefined ? { motionBlur: t.motionBlur } : {}),
      ...(t.focalX !== undefined ? { focalX: t.focalX } : {}),
      ...(t.focalY !== undefined ? { focalY: t.focalY } : {}),
      ...(t.colorHex ? { colorHex: t.colorHex } : {}),
      beatAlign: t.beatAlign ?? 0,
      peakFrame: peakFrameForBoundary(
        grid,
        edl.segments[i].timelineStartFrame,
        half,
        t.beatAlign ?? 0,
        edl.fps,
      ),
      locked: t.locked === true,
    });
  }
  // Neighbouring windows cannot overlap on a gapless EDL (the
  // body-reserve cap gives each side at most a third of the
  // shared cut). This stays as a safety net for malformed
  // timeline starts: two windows [B1−h1, B1+h1] and
  // [B2−h2, B2+h2] overlap exactly when h1 + h2 > B2 − B1, so
  // cap each half at half the gap.
  for (let i = 0; i + 1 < raw.length; i += 1) {
    const gap = raw[i + 1].boundaryFrame - raw[i].boundaryFrame;
    if (raw[i].halfFrames + raw[i + 1].halfFrames > gap) {
      const cap = Math.floor(gap / 2);
      raw[i].halfFrames = Math.min(raw[i].halfFrames, cap);
      raw[i + 1].halfFrames = Math.min(raw[i + 1].halfFrames, cap);
    }
  }
  return raw.filter((w) => w.halfFrames >= 1);
}

/**
 * Source frame inside `segment` shown at timeline frame `frame`
 * (which must lie inside the segment): the source advances `speed`
 * frames per timeline frame, starting at `sourceStartFrame`. The
 * segment's START still comes from the shared absolute mapping
 * (`sourceFrameForTimelineFrame` at `timelineStartFrame`) — speed
 * only changes how fast the source runs on from there.
 */
export function sourceFrameForSegmentFrame(segment: EdlSegment, timelineFrame: number): number {
  return segment.sourceStartFrame + (timelineFrame - segment.timelineStartFrame) * segmentSpeed(segment);
}

export interface EdlAudio {
  /** Master track file URI, or null for a silent project. */
  uri: string | null;
  /** Frame (on the track's own timeline, at the project fps) where the used region starts. */
  regionStartFrame: number;
  /** 0..1, default 1. */
  volume: number;
}

export interface Edl {
  version: typeof EDL_VERSION;
  fps: number;
  /** Project output canvas — every segment is normalised into it natively. */
  canvas: { width: number; height: number };
  /**
   * Output aspect mode (Editor → Frame). Undefined = '9:16', the
   * historical canvas behaviour (take canvas may raise it). A
   * non-default mode pins the render canvas to its exact export
   * resolution (EXPORT_CANVAS in src/lib/framing.ts) — the stored
   * `canvas` is kept in sync by edlWithAspect, and the request
   * builder re-derives it so a stale stored canvas can never
   * render the wrong shape.
   */
  aspect?: AspectRatioId;
  segments: EdlSegment[];
  /** Sum of segment durations; kept explicit and checked by validateEdl. */
  totalFrames: number;
  audio: EdlAudio;
  /**
   * Recorded Auto placements (src/lib/autoEffects.ts): which vibe
   * preset was applied to which timeline frames, stacking in
   * apply order. Bookkeeping for labelling / re-applying scoped
   * vibes — the placements' effects already live on the segments
   * (transitionIn / maskEffect), so rendering never reads this.
   * Absent = no scoped placements recorded (legacy EDLs hydrate
   * and store byte-identically; an empty stack is never stored).
   * Carried by layoutSegments (copied; every rebuild through
   * layout — validate, rhythm modes, keyframe speeds, editor
   * commits — keeps it), sanitised at hydration in
   * persistence.ts (known presets only, capped at 24).
   */
  autoPlacements?: AutoPlacement[];
  /**
   * Snapshot of the edit Auto was applied over (the pre-Auto
   * segments, plus the shuffle frequency / look in effect), so
   * a scoped vibe can be re-applied from — or undone back to —
   * the base instead of stacking on its own output.
   * Bookkeeping only — rendering never reads it. Absent = no
   * Auto base recorded (legacy EDLs hydrate and store
   * byte-identically; an empty/malformed snapshot is never
   * stored). Carried by layoutSegments like autoPlacements
   * (segments copied, never aliased; shuffleFrequency/lookId
   * keep only sane strings, lookIntensity a finite 0..1).
   */
  autoBase?: {
    segments: EdlSegment[];
    shuffleFrequency?: string;
    lookId?: string;
    lookIntensity?: number;
  };
}

/** Measured facts about one source asset (from native inspectAsset). */
export interface AssetMeasure {
  takeId: string;
  durationFrames: number;
}

export const secondsToFrames = (seconds: number, fps: number): number => Math.round(seconds * fps);
export const framesToSeconds = (frames: number, fps: number): number => frames / fps;

export const DEFAULT_CANVAS = { width: 1080, height: 1920 } as const;

export function emptyEdl(fps: number = DEFAULT_FPS): Edl {
  return {
    version: EDL_VERSION,
    fps,
    canvas: { ...DEFAULT_CANVAS },
    segments: [],
    totalFrames: 0,
    audio: { uri: null, regionStartFrame: 0, volume: 1 },
  };
}

/**
 * The single timeline→source mapping for synced takes.
 *
 * A take was recorded while the song played from the region start. If the
 * camera's first frame actually landed when the song was at
 * (regionStart + syncOffsetSeconds) — the MEASURED offset, positive when
 * capture started late — then timeline frame F shows song position
 * regionStart + F/fps, which lives at take frame F − syncOffset·fps.
 * Callers pass the take's measured values; nobody else does this math.
 *
 * This mapping holds at SEGMENT STARTS (the shuffle bridge, the
 * editor's re-anchor): a segment's first frame is its take's
 * performance at that song position. INSIDE a segment the source
 * advances at the segment's speed — see `sourceFrameForSegmentFrame`.
 */
export function sourceFrameForTimelineFrame(
  timelineFrame: number,
  syncOffsetSeconds: number,
  fps: number,
): number {
  return timelineFrame - secondsToFrames(syncOffsetSeconds, fps);
}

/**
 * THE one shared per-take sync offset, in seconds:
 *
 *   takeSyncOffsetSeconds
 *     = take.trackOffsetSeconds − regionStartSeconds
 *       + (take.syncOffsetSeconds ?? 0)
 *       + framesToSeconds(take.syncAdjustFrames ?? 0, fps)
 *
 * i.e. where the take's recording window sat relative to the region
 * start, corrected by the take's MEASURED capture error
 * (syncOffsetSeconds — player-sampled or file-correlated) and by
 * Jaizon's manual frame calibration (syncAdjustFrames). Positive =
 * capture started late, so the footage for a given timeline frame
 * lives earlier inside the file (see sourceFrameForTimelineFrame).
 *
 * The shuffle→EDL bridge, the editor's sync anchor and the calibration
 * UI all read THIS function; record.tsx is the write side only (it
 * produces the measured fields, it never maps with them). Nobody else
 * does this math. `syncDriftSeconds` deliberately never enters here:
 * it is a diagnostic dominated by capture-start latency, not clock
 * drift (2026-11-09 audit).
 */
export function takeSyncOffsetSeconds(
  take: { trackOffsetSeconds: number; syncOffsetSeconds?: number; syncAdjustFrames?: number },
  regionStartSeconds: number,
  fps: number,
): number {
  return (
    take.trackOffsetSeconds -
    regionStartSeconds +
    (take.syncOffsetSeconds ?? 0) +
    framesToSeconds(take.syncAdjustFrames ?? 0, fps)
  );
}

export interface ReanchorOptions {
  /**
   * Segment IDs that are the DIRECT target of the edit (trim target /
   * take-swap target). These are always re-anchored from their timeline
   * start — their handler set their source explicitly. The stretch
   * guard below applies only to incidental followers.
   */
  editTargetIds?: ReadonlySet<string>;
}

/**
 * Pure core of the editor's sync anchor (src/app/project/editor.tsx):
 * re-derive every segment's source start from its timeline position
 * via the single shared mapping, so a cut always shows each take's
 * performance AT that song position. Segments must already be laid
 * out (see layoutSegments).
 *
 * Two exceptions keep their stored source start:
 * - `fixedSource` loop pieces (Repeat / Stutter) replay the SAME
 *   source range at a later song position — the anchor would undo
 *   the loop.
 * - Segments DOWNSTREAM of a segment running at speed !== 1: the
 *   timeline no longer maps 1:1 to the song — a slowed cut stretches
 *   the timeline, so re-deriving a follower's source from its
 *   timeline start would push it past the end of its take and
 *   validation would silently delete it (slow-mo bug, 2026-11-13:
 *   slowing any non-final segment deleted every segment after it).
 *   Followers keep their footage instead — the cut is desynced past
 *   the stretch by design (the slowed cut itself already is), but
 *   no footage is lost. The slowed segment itself is still anchored:
 *   its own start is set by earlier segments only.
 *
 * Segments referencing a take the lookup doesn't know pass through
 * untouched (validation drops them).
 */
export function reanchorSegments(
  segments: EdlSegment[],
  offsetSecondsByTakeId: (takeId: string) => number | undefined,
  fps: number,
  options: ReanchorOptions = {},
): EdlSegment[] {
  let stretched = false;
  return segments.map((s) => {
    const isTarget = options.editTargetIds?.has(s.id) ?? false;
    let next = s;
    // The guard applies only to incidental followers, never to the
    // segment being directly edited and never to pinned loops.
    if (!s.fixedSource && !(stretched && !isTarget)) {
      const offset = offsetSecondsByTakeId(s.takeId);
      if (offset !== undefined) {
        next = {
          ...s,
          sourceStartFrame: Math.max(
            0,
            sourceFrameForTimelineFrame(s.timelineStartFrame, offset, fps),
          ),
        };
      }
    }
    // A segment at any other speed stretches every timeline position
    // after it — including when the segment itself is a pinned loop
    // or passes through untouched above.
    if (segmentSpeed(s) !== 1) stretched = true;
    return next;
  });
}

/**
 * Lay out segments back-to-back from frame 0, assigning timeline
 * starts. The cursor advances by each segment's TIMELINE length
 * (`segmentTimelineDurationFrames`) — a slowed segment pushes the
 * cuts after it later, a sped-up one pulls them earlier. `speed`
 * rides along on the partials (undefined = 1x), and so does the
 * entry transition (sanitised here, so a stored EDL is always
 * clean after any layout).
 */
export function layoutSegments(
  partials: {
    id: string;
    takeId: string;
    sourceStartFrame: number;
    durationFrames: number;
    speed?: number;
    fixedSource?: boolean;
    transitionIn?: EdlSegmentTransition;
    personTransform?: PersonTransform;
    maskEnabled?: boolean;
    maskEffect?: PersonRenderConfig | null;
    outlineOnly?: boolean;
    maskAutoPresetId?: string;
    backgroundOpacity?: number;
    cloneTakeId?: string;
    videoEffects?: VideoEffectInstance[];
  }[],
  base: Edl,
): Edl {
  let cursor = 0;
  const segments: EdlSegment[] = partials
    .filter((p) => p.durationFrames > 0)
    .map((p, index) => {
      const {
        transitionIn: _raw,
        personTransform: _rawPerson,
        maskEnabled: _rawMask,
        maskEffect: _rawMaskEffect,
        outlineOnly: _rawOutlineOnly,
        maskAutoPresetId: _rawMaskAutoPresetId,
        backgroundOpacity: _rawBackgroundOpacity,
        cloneTakeId: _rawCloneTakeId,
        videoEffects: _rawVideoEffects,
        ...rest
      } = p;
      // The first segment has no entry boundary — its transition
      // is meaningless and stripped, so a stored EDL never carries
      // boundary settings that can't apply.
      const transitionIn = index === 0 ? undefined : sanitizeTransitionIn(_raw);
      // Person placement rides layout like speed/transition;
      // sanitised here, identity dropped so a reset clip stores
      // (and requests) exactly what a never-framed clip does.
      const personTransform = resolvePersonTransform(_rawPerson, undefined, undefined);
      // Per-cut mask override rides layout like person placement;
      // only a literal boolean is stored, so an inherit cut (and
      // a junk value) stores exactly what it always did.
      const maskEnabled = sanitizeMaskEnabled(_rawMask);
      // Per-cut mask effect / outline flag ride layout the same
      // way: inherit (absent) and junk store nothing, explicit
      // null and a resolved config round-trip, outlineOnly only
      // ever stores `true`.
      const maskEffect = sanitizeMaskEffect(_rawMaskEffect);
      const outlineOnly = sanitizeOutlineOnly(_rawOutlineOnly);
      // Mask Auto provenance rides layout the same way: only a
      // sane string is stored, absent/junk store nothing.
      const maskAutoPresetId = sanitizeAutoPresetId(_rawMaskAutoPresetId);
      // Background opacity override + clone source ride layout
      // the same way: absent/junk store nothing, a clamped value
      // (incl. explicit 1) and a take id round-trip.
      const backgroundOpacity = sanitizeBackgroundOpacity(_rawBackgroundOpacity);
      const cloneTakeId = sanitizeCloneTakeId(_rawCloneTakeId);
      // Per-cut video effects ride layout the same way: absent/
      // junk/empty store nothing, a stack is copied (never
      // aliased) with explicit window offsets clamped into this
      // cut's timeline length.
      const videoEffects = sanitizeSegmentVideoEffects(
        _rawVideoEffects,
        segmentTimelineDurationFrames({ ...rest, timelineStartFrame: 0 }),
      );
      const segment: EdlSegment = {
        ...rest,
        ...(transitionIn ? { transitionIn } : {}),
        ...(personTransform ? { personTransform } : {}),
        ...(maskEnabled !== undefined ? { maskEnabled } : {}),
        ...(maskEffect !== undefined ? { maskEffect } : {}),
        ...(outlineOnly ? { outlineOnly } : {}),
        ...(maskAutoPresetId ? { maskAutoPresetId } : {}),
        ...(backgroundOpacity !== undefined ? { backgroundOpacity } : {}),
        ...(cloneTakeId ? { cloneTakeId } : {}),
        ...(videoEffects ? { videoEffects } : {}),
        timelineStartFrame: cursor,
      };
      cursor += segmentTimelineDurationFrames(segment);
      return segment;
    });
  // The Auto placement stack and Auto base snapshot ride every
  // layout rebuild (copied, never aliased; absent/empty stays
  // absent so a legacy EDL round-trips byte-identically).
  const autoPlacements = carriedAutoPlacements(base);
  const autoBase = carriedAutoBase(base);
  const {
    autoPlacements: _basePlacements,
    autoBase: _baseAutoBase,
    ...baseRest
  } = base;
  return {
    ...baseRest,
    segments,
    totalFrames: cursor,
    ...(autoPlacements ? { autoPlacements } : {}),
    ...(autoBase ? { autoBase } : {}),
  };
}

export interface EdlValidation {
  ok: boolean;
  errors: string[];
  /** The EDL with out-of-range source ranges clamped; empty segments dropped. */
  edl: Edl;
}

/**
 * Validate an EDL against measured asset durations. This is the gate
 * between editing-land and the native engine: ranges are clamped to what
 * actually exists in each take file, segments that clamp to nothing are
 * dropped (and reported), and timeline starts are re-laid-out so the
 * result is always gapless and self-consistent.
 */
export function validateEdl(edl: Edl, assets: AssetMeasure[]): EdlValidation {
  const errors: string[] = [];
  const byId = new Map(assets.map((a) => [a.takeId, a.durationFrames]));
  const kept: {
    id: string;
    takeId: string;
    sourceStartFrame: number;
    durationFrames: number;
    speed?: number;
    fixedSource?: boolean;
    transitionIn?: EdlSegmentTransition;
    personTransform?: PersonTransform;
    maskEnabled?: boolean;
    maskEffect?: PersonRenderConfig | null;
    outlineOnly?: boolean;
    maskAutoPresetId?: string;
    backgroundOpacity?: number;
    cloneTakeId?: string;
    videoEffects?: VideoEffectInstance[];
  }[] = [];

  for (const segment of edl.segments) {
    const assetFrames = byId.get(segment.takeId);
    if (assetFrames === undefined) {
      errors.push(`Segment ${segment.id}: unknown take ${segment.takeId} — dropped.`);
      continue;
    }
    const start = Math.max(0, Math.floor(segment.sourceStartFrame));
    const end = Math.min(assetFrames, Math.floor(segment.sourceStartFrame + segment.durationFrames));
    if (end - start <= 0) {
      errors.push(
        `Segment ${segment.id}: source range [${segment.sourceStartFrame}, +${segment.durationFrames}f) ` +
          `falls outside take ${segment.takeId} (${assetFrames}f) — dropped.`,
      );
      continue;
    }
    if (start !== segment.sourceStartFrame || end - start !== segment.durationFrames) {
      errors.push(`Segment ${segment.id}: source range clamped to the take's real length.`);
    }
    // Speed rides through validation untouched: it changes only the
    // timeline length, never which source frames exist. The key is
    // only set when present, so a 1x edit stays byte-identical
    // through validation (the contract tests assert deepEqual).
    // fixedSource rides through the same way: validation clamps
    // source ranges, it never re-anchors them. So does the entry
    // transition — it is a property of the boundary, not of the
    // source range, and it survives clamping (layoutSegments
    // sanitises it on the way through). The per-cut mask
    // override rides the same way: clamping a source range
    // never changes whether the cut renders masked.
    const maskEnabled = sanitizeMaskEnabled(segment.maskEnabled);
    // Per-cut mask effect / outline flag ride validation too:
    // clamping a source range never changes this cut's effect.
    const maskEffect = sanitizeMaskEffect(segment.maskEffect);
    const outlineOnly = sanitizeOutlineOnly(segment.outlineOnly);
    // Mask Auto provenance rides validation too (only a sane
    // string; the transition's autoPresetId and the EDL's
    // autoBase ride via layoutSegments below).
    const maskAutoPresetId = sanitizeAutoPresetId(segment.maskAutoPresetId);
    // Opacity override + clone source ride validation too.
    const backgroundOpacity = sanitizeBackgroundOpacity(segment.backgroundOpacity);
    const cloneTakeId = sanitizeCloneTakeId(segment.cloneTakeId);
    // Per-cut video effects ride validation too (copied;
    // layoutSegments clamps explicit offsets into the clamped
    // cut's timeline length on the way through).
    const videoEffects = sanitizeSegmentVideoEffects(segment.videoEffects);
    kept.push({
      id: segment.id,
      takeId: segment.takeId,
      sourceStartFrame: start,
      durationFrames: end - start,
      ...(segment.speed !== undefined ? { speed: segment.speed } : {}),
      ...(segment.fixedSource ? { fixedSource: true } : {}),
      ...(segment.transitionIn ? { transitionIn: segment.transitionIn } : {}),
      ...(segment.personTransform ? { personTransform: segment.personTransform } : {}),
      ...(maskEnabled !== undefined ? { maskEnabled } : {}),
      ...(maskEffect !== undefined ? { maskEffect } : {}),
      ...(outlineOnly ? { outlineOnly } : {}),
      ...(maskAutoPresetId ? { maskAutoPresetId } : {}),
      ...(backgroundOpacity !== undefined ? { backgroundOpacity } : {}),
      ...(cloneTakeId ? { cloneTakeId } : {}),
      ...(videoEffects ? { videoEffects } : {}),
    });
  }

  const laidOut = layoutSegments(kept, edl);
  return { ok: errors.length === 0, errors, edl: laidOut };
}

/**
 * Convert a validated EDL into the native engine's request shape
 * (seconds at the boundary; the engine builds CMTime from them).
 * Preview and export MUST both go through this function — identical
 * input is what makes preview and export the same edit.
 *
 * Audio policy: master song only, unless `includeTakeAudio` is set —
 * takes are muted by default (Overhaul directive §2.5).
 */
/**
 * The output canvas a cut should render at: the largest recorded
 * frame among the takes (their measured display sizes), so a project
 * shot at 4K exports at 4K instead of silently downscaling to the
 * 1080×1920 default. Takes without measured dimensions (expo path,
 * legacy) simply don't vote. Never shrinks the EDL's stored canvas.
 *
 * IMPORTED takes never vote: the canvas follows what was SHOT for
 * the project, and an imported video (landscape, 4K, anything)
 * conforms to it — the native builder aspect-fills every clip into
 * the canvas, so an import can fill the frame but never redefine it.
 */
export function canvasForTakes(
  takes: readonly import('../types').Take[],
): { width: number; height: number } | null {
  let best: { width: number; height: number } | null = null;
  for (const t of takes) {
    if (t.source === 'imported') continue;
    if (!t.width || !t.height) continue;
    if (!best || t.width * t.height > best.width * best.height) {
      best = { width: t.width, height: t.height };
    }
  }
  return best;
}

/** `edl` with its canvas raised to the takes' canvas when larger.
 *  9:16 only: a non-default aspect renders at its exact export
 *  canvas — a 4K portrait take conforms into it, never redefines
 *  it (renderCanvasForAspect). */
export function edlWithTakeCanvas(edl: Edl, takes: readonly import('../types').Take[]): Edl {
  const aspect = edl.aspect ?? '9:16';
  if (aspect !== '9:16') {
    const canvas = renderCanvasForAspect(aspect);
    return edl.canvas.width === canvas.width && edl.canvas.height === canvas.height
      ? edl
      : { ...edl, canvas };
  }
  const canvas = canvasForTakes(takes);
  if (!canvas) return edl;
  if (canvas.width * canvas.height <= edl.canvas.width * edl.canvas.height) return edl;
  return { ...edl, canvas };
}

/**
 * `edl` switched to an output aspect: the mode is stored on the
 * EDL and the canvas becomes the mode's render canvas (exact
 * export resolution; 9:16 back to the 1080×1920 floor, which
 * edlWithTakeCanvas may raise again for 4K takes). Segments,
 * timing and sync are untouched — aspect is framing only.
 * Switching to the current mode returns the EDL unchanged.
 */
export function edlWithAspect(edl: Edl, aspect: AspectRatioId): Edl {
  if ((edl.aspect ?? '9:16') === aspect) return edl;
  return { ...edl, aspect, canvas: renderCanvasForAspect(aspect) };
}

/** The EDL's effective aspect mode (absent = '9:16'). */
export function edlAspect(edl: Pick<Edl, 'aspect'>): AspectRatioId {
  return edl.aspect ?? '9:16';
}

/**
 * Bake speed keyframes into segment speeds + re-layout. Speed is
 * composition timing, so the timeline itself must reflect it:
 * each segment's speed becomes the track value at its (new) song
 * frame, resolved sequentially as earlier segments stretch/
 * compress. The editor calls this whenever the speed track
 * changes; the request builder then resolves the same value at
 * the same frame (fixed point), so layout, playhead, preview and
 * export all agree. No speed track = the EDL unchanged (same
 * object). Source ranges/transitions/person placement ride
 * layoutSegments untouched.
 */
export function edlWithKeyframeSpeeds(
  edl: Edl,
  tracks: KeyframeTracks | undefined,
): Edl {
  const clean = sanitizeKeyframeTracks(tracks);
  if (!hasKeyframeTrack(clean, 'speed')) return edl;
  let cursor = 0;
  const partials = edl.segments.map((segment) => {
    const speed = resolveKeyframeParam(
      clean,
      'speed',
      edl.audio.regionStartFrame + cursor,
      segmentSpeed(segment),
    );
    cursor += Math.max(1, Math.round(segment.durationFrames / speed));
    return {
      id: segment.id,
      takeId: segment.takeId,
      sourceStartFrame: segment.sourceStartFrame,
      durationFrames: segment.durationFrames,
      ...(speed !== 1 ? { speed } : {}),
      ...(segment.fixedSource ? { fixedSource: true } : {}),
      ...(segment.transitionIn ? { transitionIn: segment.transitionIn } : {}),
      ...(segment.personTransform ? { personTransform: segment.personTransform } : {}),
      ...(sanitizeMaskEnabled(segment.maskEnabled) !== undefined
        ? { maskEnabled: segment.maskEnabled }
        : {}),
      ...(sanitizeMaskEffect(segment.maskEffect) !== undefined
        ? { maskEffect: sanitizeMaskEffect(segment.maskEffect) }
        : {}),
      ...(sanitizeOutlineOnly(segment.outlineOnly) ? { outlineOnly: true } : {}),
      ...(sanitizeAutoPresetId(segment.maskAutoPresetId)
        ? { maskAutoPresetId: sanitizeAutoPresetId(segment.maskAutoPresetId) }
        : {}),
      ...(sanitizeBackgroundOpacity(segment.backgroundOpacity) !== undefined
        ? { backgroundOpacity: sanitizeBackgroundOpacity(segment.backgroundOpacity) }
        : {}),
      ...(sanitizeCloneTakeId(segment.cloneTakeId)
        ? { cloneTakeId: sanitizeCloneTakeId(segment.cloneTakeId) }
        : {}),
      ...(sanitizeSegmentVideoEffects(segment.videoEffects)
        ? { videoEffects: sanitizeSegmentVideoEffects(segment.videoEffects) }
        : {}),
    };
  });
  return layoutSegments(partials, edl);
}

/**
 * The default poster plate a forced-mask cut (`maskEnabled ===
 * true`) renders over when its take has no plate of its own and
 * the caller's resolver supplied none. Identity and animation
 * defaults are the pure constants in backgroundKinds.ts (the
 * Mask panel's starting plate); edge/lightMatch are the stack
 * defaults and the mask recipe is emitted explicitly, exactly
 * like backgrounds.ts stamps every masked clip. No `uri`: the
 * catalog artwork resolves through the same bundled-asset path
 * as any catalog plate (preview version-bump rebuild; the
 * export gate resolves it or stops visibly) — the gradient +
 * title are only the in-flight fallback, never the shipped
 * plate. The wired preview/export resolver
 * (backgroundRequestForTake with the override forwarded)
 * produces this same plate PLUS the take's dormant mask/effect
 * stack and the resolved artwork URI; this fallback exists so
 * the builder's `true` contract holds for every caller.
 */
export function defaultMaskEnabledBackground(): CompositeClipBackground {
  return {
    kind: 'poster',
    catalogId: DEFAULT_MASK_POSTER.posterId,
    gradientTop: DEFAULT_MASK_POSTER.gradientTop,
    gradientBottom: DEFAULT_MASK_POSTER.gradientBottom,
    posterTitle: DEFAULT_MASK_POSTER.label,
    edge: 0,
    lightMatch: 0.5,
    maskFps: PERSON_MASK_RECIPE.fps,
    maskQuality: PERSON_MASK_RECIPE.quality,
    poster: { ...DEFAULT_MASK_POSTER_ANIMATION },
  };
}

/**
 * The exact-original-room plate an orphan outline cut renders
 * over — only when NO poster/ambient/user plate resolves (a
 * resolved plate always wins over legacy outlineOnly): kind
 * 'blurred' with blurAmount 0 and dimAmount 0 — native radius
 * 0 at blur 0, so the plate is the clip's own frame untouched
 * and only the outline graphics are added. Mask settings
 * (edge/lightMatch/recipe/pro overrides) carry from the
 * resolver's plate when there is one; plate identity fields
 * (catalog/uri/poster/gradient/colour) never ride — there is
 * no replacement background to identify. `effect` is the
 * render block to stamp: a cut effect payload, the take's
 * render/renderLayers (inherit), or {} (explicit none).
 * backgroundRequestForTake builds the same plate from the
 * take stack; this builder-side copy guarantees the contract
 * even for an unwired resolver.
 */
export function outlinePlateBackground(
  base: CompositeClipBackground | undefined,
  effect: Pick<CompositeClipBackground, 'render' | 'renderLayers'>,
): CompositeClipBackground {
  return {
    kind: 'blurred',
    blurAmount: 0,
    dimAmount: 0,
    edge: base?.edge ?? 0,
    lightMatch: base?.lightMatch ?? 0.5,
    maskFps: base?.maskFps ?? PERSON_MASK_RECIPE.fps,
    maskQuality: base?.maskQuality ?? PERSON_MASK_RECIPE.quality,
    ...(base?.maskShortEdge !== undefined
      ? { maskShortEdge: base.maskShortEdge }
      : {}),
    ...(base?.edgeDetail ? { edgeDetail: { ...base.edgeDetail } } : {}),
    ...(base?.composite ? { composite: { ...base.composite } } : {}),
    // Plate opacity + clone source survive onto the room plate;
    // edlToCompositeRequest re-resolves both authoritatively.
    ...(base?.backgroundOpacity !== undefined
      ? { backgroundOpacity: base.backgroundOpacity }
      : {}),
    ...(base?.cloneTakeId ? { cloneTakeId: base.cloneTakeId } : {}),
    ...(base?.cloneUri ? { cloneUri: base.cloneUri } : {}),
    ...effect,
  };
}

/**
 * Resolved video-effect params → the bridge's numeric dictionary
 * (JSON), driven by the catalog param specs
 * (src/lib/videoEffects.ts) and the VideoEffects.swift header
 * contract — enum params cannot cross as strings:
 * - number params ride by name, clamped by the catalog sanitiser;
 * - boolean params ride as 1/0;
 * - `direction` enums encode as the `direction` SIGN: +1 = the
 *   catalog default direction for the kind (spin clockwise,
 *   slide-in from the left, slide-out to the right), -1 =
 *   reversed. Compass directions (left/right/up/down) also emit
 *   `vertical` (1 for up/down, 0 for left/right — Swift reads
 *   `vertical > 0.5` for the axis); the sign follows screen
 *   polarity relative to the default, so slide-in up is +1
 *   vertical (from the top, like from the left) and slide-out
 *   down is +1 vertical (to the bottom, like to the right).
 *   whip-move additionally emits `angle` (radians) for vertical
 *   whips — its kernel rotates the whip axis by `angle` and does
 *   not read direction/vertical yet;
 * - ken-burns `mode` in/out encodes as the same direction sign
 *   (+1 pushing in, -1 pulling out — the kernel's `dir`);
 * - `axis` enums (rgb-split / stretch / squeeze) and mirror-split
 *   `mode` encode as `vertical`: 1 vertical/top-bottom, 0
 *   horizontal/left-right, 0.5 diagonal/quad (no Swift axis
 *   support yet — 0.5 is not > 0.5, so those render on the
 *   horizontal/default axis until a kernel reads them);
 * - every remaining enum (curve / colour / palette / mode)
 *   encodes as its catalog option index under its own key —
 *   lossless, and unknown params are ignored natively until a
 *   kernel reads them.
 * Exported for tests; the request builder is the only caller.
 */
export function videoEffectParamsJson(effect: ResolvedVideoEffect): string {
  const def = getVideoEffectDef(effect.kind);
  const params: Record<string, number> = {};
  const polarity = (value: string): number =>
    value === 'right' || value === 'down' ? 1 : -1;
  for (const spec of def.params) {
    const value = effect.params[spec.key];
    if (spec.kind === 'number') {
      if (typeof value === 'number' && Number.isFinite(value)) {
        params[spec.key] = value;
      }
      continue;
    }
    if (spec.kind === 'boolean') {
      params[spec.key] = value === true ? 1 : 0;
      continue;
    }
    // Enum: resolved params always carry a legal option (the
    // catalog sanitiser defaults anything else).
    const option = typeof value === 'string' ? value : String(spec.default);
    const options = spec.options ?? [];
    if (spec.key === 'direction') {
      const compass = options.every((o) =>
        ['left', 'right', 'up', 'down'].includes(o),
      );
      if (compass) {
        params.direction = polarity(option) * polarity(String(spec.default));
        params.vertical = option === 'up' || option === 'down' ? 1 : 0;
        if (effect.kind === 'whip-move' && params.vertical === 1) {
          params.angle = Math.PI / 2;
        }
      } else {
        // clockwise/counter: default is +1, the other way -1.
        params.direction = option === spec.default ? 1 : -1;
      }
    } else if (
      spec.key === 'mode' &&
      options.length === 2 &&
      options.includes('in') &&
      options.includes('out')
    ) {
      // ken-burns push-in / pull-back rides the direction sign.
      params.direction = option === spec.default ? 1 : -1;
    } else if (spec.key === 'axis' || (spec.key === 'mode' && options.includes('left-right'))) {
      params.vertical =
        option === 'vertical' || option === 'top-bottom'
          ? 1
          : option === 'diagonal' || option === 'quad'
            ? 0.5
            : 0;
      if (spec.key === 'mode') params.mode = options.indexOf(option);
    } else {
      params[spec.key] = options.indexOf(option);
    }
  }
  return JSON.stringify(params);
}

/**
 * A segment's video effects resolved for the bridge: catalog
 * windows resolved against the segment's TIMELINE length (a
 * slowed cut's effects span its stretched timeline, matching
 * what plays), frames converted to clip-local seconds at the
 * project fps. Effects whose window starts at/past the cut end
 * never play and drop; absent/junk/empty = undefined, so the
 * clip carries no `videoEffects` key and legacy requests stay
 * byte-identical. Whole-frame effects — no person mask needed
 * (maskRequiredTakeIds deliberately never reads this).
 */
export function compositeVideoEffectsForSegment(
  segment: EdlSegment,
  fps: number,
): CompositeClipVideoEffect[] | undefined {
  const instances = sanitizeSegmentVideoEffects(segment.videoEffects);
  if (!instances) return undefined;
  const timelineFrames = segmentTimelineDurationFrames(segment);
  const resolved = resolveVideoEffects(instances, timelineFrames).filter(
    (effect) =>
      effect.startOffsetFrames < timelineFrames &&
      effect.durationFrames !== null &&
      effect.durationFrames > 0,
  );
  if (resolved.length === 0) return undefined;
  return resolved.map((effect) => ({
    kind: effect.kind,
    intensity: effect.intensity,
    startOffsetSeconds: framesToSeconds(effect.startOffsetFrames, fps),
    durationSeconds: framesToSeconds(effect.durationFrames as number, fps),
    seed: effect.seed,
    paramsJson: videoEffectParamsJson(effect),
  }));
}

export function edlToCompositeRequest(
  edl: Edl,
  takeUri: (takeId: string) => string | undefined,
  options: {
    includeTakeAudio?: boolean;
    /** Stamp the MVMT studio logo watermark on the composition. */
    watermarkEnabled?: boolean;
    /** On-device file URI of the watermark image (see src/lib/watermark.ts). */
    watermarkImageUri?: string | null;
    /**
     * Render frame rate for the composition (Jaizon, 2026-11-09:
     * export High = 60fps; Balanced/Small = 30fps so files stay
     * small enough to share, e.g. Discord <20MB). Defaults to the
     * EDL's own fps. Cut boundaries live on the EDL's 30-grid and 30
     * divides 60, so they land exactly at either rate — only the
     * sampling of 60fps-shot takes differs.
     */
    frameRate?: number;
    /**
     * The project's resolved video look (src/lib/looks.ts), or null
     * for no grade. Unlike the watermark this rides BOTH preview and
     * export requests: the grade is part of the composition, so the
     * editor preview must carry it to stay truthful.
     */
    look?: ResolvedLookParams | null;
    /**
     * Auto volume: the engine measures the song and gains it to the
     * platform loudness (−14 LUFS) inside the composition. Like the
     * look it rides preview AND export — what you hear is what ships.
     */
    normalizeVolume?: boolean;
    /**
     * Override for the master song URI (composition builds only).
     * Auto EQ passes the EQ-rendered copy of the song here once it
     * has been prepared (src/lib/autoEq.ts); the EDL itself always
     * keeps the original URI, so recording, record-time playback and
     * sync measurement are never affected. The processed file is the
     * full song at the identical duration, so every region/start
     * semantic of the request is unchanged.
     */
    audioUri?: string | null;
    /**
     * Per-take person-masking background (Editor → Background),
     * resolved by src/lib/backgrounds.ts. Rides preview AND export
     * like the look; undefined per take = None, and callers that
     * omit it send exactly the request they always did. The
     * segment's per-cut mask override rides along as the second
     * argument: backgrounds.ts answers `true` on a plate-less
     * take with the default poster plate carrying the take's
     * dormant mask/effect stack, so preview and export force
     * identically through this one builder. The builder enforces
     * the override itself either way — `false` suppresses any
     * plate the callback returns, and `true` with no cut effect
     * falls back to `defaultMaskEnabledBackground()` when the
     * callback yields none — so an unwired caller can never
     * silently render the opposite of what the cut says. With a
     * cut effect present the fallback does NOT invent that
     * poster: the orphan branch below returns the exact-room
     * plate, so the outline/effect renders over the untouched
     * original exactly as the wired path resolves it.
     *
     * The segment's per-cut mask effect / outline flag ride as
     * the third argument (CutMaskOverride, sanitised): a
     * resolved poster/ambient/user plate WINS over a legacy
     * outlineOnly — backgrounds render over anything — and
     * only a cut with no plate to resolve (legacy orphan)
     * keeps the exact original-room plate (kind 'blurred',
     * blur 0, dim 0). A maskEffect config renders over the
     * resolved plate, render = the cut effect (or the take's
     * effect when inheriting), and maskEffect null suppresses
     * the take's effect on this cut. The builder enforces all
     * of it itself (outlinePlateBackground for the orphan
     * room) whether or not the resolver honours the third
     * argument — backgroundRequestForTake does, so the wired
     * path and the fallback agree.
     *
     * The segment's backgroundOpacity override and cloneTakeId
     * ride the same third argument, and the builder likewise
     * enforces both itself: resolved opacity = segment override
     * ?? resolver payload (the take plate) ?? 1, emitted only
     * when < 1; cloneTakeId/cloneUri are set from the segment +
     * takeUri lookup (missing/self drops both), never trusted
     * from the resolver alone.
     */
    takeBackground?: (
      takeId: string,
      maskEnabled?: MaskEnabledOverride,
      cutMask?: CutMaskOverride,
    ) => CompositeClipBackground | undefined;
    /**
     * Project framing (Editor → Frame): aspect + project-level
     * person placement. The aspect normally rides the EDL itself
     * (edl.aspect, set by edlWithAspect); this is the fallback for
     * an EDL built before the mode was chosen. Person placement
     * resolves segment > take > project per clip.
     */
    framing?: ProjectFraming;
    /** Per-take person placement override lookup. */
    takePersonTransform?: (takeId: string) => PersonTransform | undefined;
    /** Beat grid for beat-aligned peaks / location jump-cuts
     *  (beatGrid.ts — swappable; absent = assumed 120 BPM grid). */
    beatGrid?: BeatGrid;
    /** Keyframe automation (src/lib/keyframes.ts): sparse
     *  song-frame tracks. Speed + person scale resolve HERE at
     *  each segment's song frame; the visual tracks stamp into
     *  the clip background for per-frame native evaluation.
     *  Absent = static, request byte-identical. Preview and
     *  export pass the same tracks through this one builder. */
    keyframes?: KeyframeTracks;
  } = {},
): CompositeRequest {
  // Effective transition windows (Edit Modes Stage 3), resolved
  // once here: the native builder renders what it is told — it
  // never re-derives edit decisions. A clip's transition fields
  // are only set when a window exists, so a cut with no
  // transitions sends exactly the request it always did.
  const windows = transitionWindows(edl, options.beatGrid);
  const windowByInIndex = new Map(windows.map((w) => [w.inIndex, w]));
  // Annotated so the bridge contract is checked at construction:
  // background keyframe keys carry only native-per-frame params
  // (speed is resolved in JS into clip.speed and never rides the
  // bridge — NativeKeyframeParam excludes it), and any drift
  // between keyframes.ts and the compositor types errors here,
  // not as an opaque TS2322 on the returned request.
  const clips: CompositeClipInput[] = edl.segments.map((segment, index) => {
    const uri = takeUri(segment.takeId);
    if (!uri) throw new Error(`EDL segment ${segment.id} references take ${segment.takeId}, which has no file URI.`);
    const window = windowByInIndex.get(index);
    // Person placement, resolved segment > take > project.
    // Identity emits NO fields: the clip is byte-identical to the
    // pre-framing request, and the native builder's transform is
    // the historical aspect-fill, untouched.
    const placedPerson = resolvePersonTransform(
      segment.personTransform,
      options.takePersonTransform?.(segment.takeId),
      options.framing,
    );
    // Keyframes: this segment's song frame is the resolution
    // anchor. Speed resolves here (composition timing); person
    // scale resolves here as the static/base value and ALSO rides
    // the native tracks for per-frame animation in the masked
    // stage. No tracks = placedPerson/segmentSpeed untouched.
    const keyframeTracks = sanitizeKeyframeTracks(options.keyframes);
    const segmentSongFrame = edl.audio.regionStartFrame + segment.timelineStartFrame;
    const resolvedSpeed = resolveKeyframeParam(
      keyframeTracks,
      'speed',
      segmentSongFrame,
      segmentSpeed(segment),
    );
    const person = hasKeyframeTrack(keyframeTracks, 'personScale')
      ? {
          scale: resolveKeyframeParam(
            keyframeTracks,
            'personScale',
            segmentSongFrame,
            placedPerson?.scale ?? 1,
          ),
          offsetX: placedPerson?.offsetX ?? 0,
          offsetY: placedPerson?.offsetY ?? 0,
        }
      : placedPerson;
    const nativeKeys = nativeKeyframeList(keyframeTracks);
    // Boundary settings that apply even on a hard cut (no window):
    // a stable location / beat jump-cut is a property of the
    // boundary, not of the effect. Only non-default values ride
    // the request, so a legacy cut sends exactly what it always did.
    const boundary = index > 0 ? sanitizeTransitionIn(segment.transitionIn) : undefined;
    const boundaryMode = boundary ? transitionBackgroundMode(boundary) : 'with-clip';
    // Per-cut mask override (Mask toggle / pair / swap): absent
    // inherits the take's plate exactly as before; false renders
    // the original room — the background/effect plate is
    // suppressed for THIS clip only, whatever the take carries;
    // true renders masked — the take's plate when it has one,
    // else the default poster plate (the wired resolver adds the
    // take's dormant mask/effect stack; the builder fallback
    // below guarantees a plate even unwired — except with a cut
    // effect, where the orphan room plate below is the plate,
    // never an invented poster). Either way the
    // clip's background presence is what maskRequiredTakeIds
    // reads, so a forced cut's take is prepared/gated and a
    // suppressed cut's is not (a masked transition window still
    // requires both sides' masks — that is the boundary's need,
    // not the plate's).
    const maskEnabled = sanitizeMaskEnabled(segment.maskEnabled);
    // Per-cut mask effect / outline flag (2026-12-26, decoupled
    // 2026-12-30): sanitised here like maskEnabled. maskEnabled
    // false suppresses ALL of it (original room, no plate, no
    // effect). A resolved poster/ambient/user plate WINS over
    // a legacy outlineOnly — backgrounds render over anything;
    // only a legacy orphan (outline/effect, no plate to
    // resolve) keeps the exact original room — enforced below
    // even if the resolver ignored the forwarded
    // CutMaskOverride or yielded no plate at all (a cut effect
    // on a plate-less take still renders). maskEffect null is
    // explicit none: the take's plate stays, its effect is
    // stripped for this cut.
    const maskEffect = sanitizeMaskEffect(segment.maskEffect);
    const outlineOnly = sanitizeOutlineOnly(segment.outlineOnly);
    // Per-cut plate opacity override + clone source, sanitised
    // here like the mask fields and forwarded to the resolver.
    const backgroundOpacity = sanitizeBackgroundOpacity(segment.backgroundOpacity);
    const cloneTakeId = sanitizeCloneTakeId(segment.cloneTakeId);
    // Per-cut video effects: resolved against the segment's
    // timeline length, whole-frame — maskEnabled false does NOT
    // suppress them (that switch is the plate/person layer), and
    // they need no person mask. Absent = no key, legacy request
    // byte-identical.
    const videoEffects = compositeVideoEffectsForSegment(segment, edl.fps);
    const resolvedBackground =
      maskEnabled === false
        ? undefined
        : (options.takeBackground?.(segment.takeId, maskEnabled, {
            ...(maskEffect !== undefined ? { maskEffect } : {}),
            ...(outlineOnly ? { outlineOnly } : {}),
            ...(backgroundOpacity !== undefined ? { backgroundOpacity } : {}),
            ...(cloneTakeId ? { cloneTakeId } : {}),
          }) ??
          // Unwired fallback: maskEnabled true with NO cut
          // effect forces the default poster plate. With a cut
          // effect the resolver yielding none means orphan —
          // leave resolvedBackground undefined so the orphan
          // branch below returns the exact-room plate (outline
          // over the untouched original), matching the wired
          // path instead of inventing a poster behind it.
          (maskEnabled === true && !maskEffect
            ? defaultMaskEnabledBackground()
            : undefined));
    const rawClipBackground = ((): CompositeClipBackground | undefined => {
      if (maskEnabled === false) return undefined;
      if (resolvedBackground) {
        // A resolved poster/ambient/user plate WINS over a
        // legacy outlineOnly:true — backgrounds render over
        // anything; the room plate below is only for cuts
        // with no plate to resolve. The cut effect (or its
        // explicit absence) still applies over that plate:
        // a config replaces the take's effect stack for this
        // cut only (opacity/clone re-resolved authoritatively
        // below), null strips it, inherit keeps the plate —
        // and its render stack — exactly as resolved.
        if (maskEffect) {
          const { render: _takeRender, renderLayers: _takeLayers, ...plate } =
            resolvedBackground;
          return {
            ...plate,
            render: personRenderPayload(maskEffect) as CompositeClipBackground['render'],
          };
        }
        if (maskEffect === null) {
          const { render: _render, renderLayers: _layers, ...plate } =
            resolvedBackground;
          return plate;
        }
        return resolvedBackground;
      }
      if (outlineOnly || maskEffect) {
        // No resolved plate — legacy orphan: exact original
        // room, so the outline/effect still renders instead
        // of vanishing or inventing a poster. A cut config
        // stamps its render; inherit/null have no take stack
        // to keep here (the resolver yielded no plate), so
        // the room is clean.
        const effect: Pick<CompositeClipBackground, 'render' | 'renderLayers'> =
          maskEffect
            ? {
                // Cast: the bridge mode union widens with the
                // native outline modes (wave 2); the payload
                // mode string is already the native id.
                render: personRenderPayload(maskEffect) as CompositeClipBackground['render'],
              }
            : {};
        return outlinePlateBackground(undefined, effect);
      }
      return undefined;
    })();
    // Enforce plate opacity + clone source authoritatively (the
    // resolver folds the same values in the wired path; an
    // unwired/legacy resolver cannot silently render the
    // opposite of what the cut says). Opacity: segment override
    // wins, else the resolver's (take plate) value sanitised,
    // else 1 — emitted only when < 1 (absent = 1, byte-identical
    // untouched payloads). Clone: segment cloneTakeId resolved
    // through takeUri; missing/self/absent drops both fields
    // (own-person clones). No plate = neither field exists.
    const clipBackground = ((): CompositeClipBackground | undefined => {
      if (!rawClipBackground) return undefined;
      const {
        backgroundOpacity: _resolverOpacity,
        cloneTakeId: _resolverCloneTakeId,
        cloneUri: _resolverCloneUri,
        ...plate
      } = rawClipBackground;
      const resolvedOpacity =
        backgroundOpacity ?? sanitizeBackgroundOpacity(_resolverOpacity) ?? 1;
      const cloneUri =
        cloneTakeId && cloneTakeId !== segment.takeId
          ? takeUri(cloneTakeId)
          : undefined;
      return {
        ...plate,
        ...(resolvedOpacity < 1 ? { backgroundOpacity: resolvedOpacity } : {}),
        ...(cloneTakeId && cloneUri ? { cloneTakeId, cloneUri } : {}),
      };
    })();
    const jumpCut =
      boundary?.locationJumpCutOnBeat && !window
        ? {
            locationJumpCutOnBeat: true as const,
            locationJumpCutOffsetFrames:
              nearestBeatFrame(segment.timelineStartFrame, edl.fps, options.beatGrid) -
              segment.timelineStartFrame,
          }
        : {};
    return {
      uri,
      // Stable take id on EVERY clip: the native precomputed
      // person-mask cache is keyed by it (preparePersonMasks was
      // called with the real id), so omitting it keyed the lookup
      // with "" and the cache missed every time — all masking
      // silently fell back to live Vision (masking QA P0-1).
      // Continuity/occlusion masks on background-less clips use
      // it too. Identity only; no timing/render field changes.
      takeId: segment.takeId,
      startSeconds: framesToSeconds(segment.sourceStartFrame, edl.fps),
      durationSeconds: framesToSeconds(segment.durationFrames, edl.fps),
      // The native builder re-times this source range to
      // durationSeconds / speed on the composition timeline — the
      // SAME request feeds preview and export, so the speed is
      // honoured identically in both. The master song is untouched.
      speed: resolvedSpeed,
      ...(window
        ? {
            // Every catalog kind has a routed Swift kernel
            // (transitions.ts audit); transitionInStyleKind is
            // the kind that renders. transitionInKind is only
            // the legacy ramp spelling for plain dip/crossfade
            // (and the defined degradation if a GPU span's frames
            // are missing) — not a silent substitute effect.
            transitionInKind: window.kind === 'dip' ? ('dip' as const) : ('crossfade' as const),
            transitionInStyleKind: window.kind,
            transitionInHalfSeconds: framesToSeconds(window.halfFrames, edl.fps),
            transitionInIntensity: window.intensity,
            transitionInDirection: window.direction,
            ...(window.auto ? { transitionInAuto: true as const } : {}),
            transitionInParams: window.params,
            transitionInParamsJson: JSON.stringify(window.params),
            transitionInSeed: window.seed,
            // Plain dip/cross-dissolve keep the historical linear
            // ramp request byte-identical: easing rides only when
            // it is non-linear (explicit) or the kind is GPU-native.
            // The builder routes legacy kinds to the GPU kernel
            // when easing/params/colorHex require it.
            ...(window.kind === 'dip' || window.kind === 'cross-dissolve'
              ? window.easing !== 'linear'
                ? { transitionInEasing: window.easing }
                : {}
              : { transitionInEasing: window.easing }),
            ...(window.motionBlur !== undefined
              ? { transitionInMotionBlur: window.motionBlur }
              : {}),
            ...(window.focalX !== undefined ? { transitionInFocalX: window.focalX } : {}),
            ...(window.focalY !== undefined ? { transitionInFocalY: window.focalY } : {}),
            ...(window.colorHex ? { transitionInColorHex: window.colorHex } : {}),
            ...(window.peakFrame !== window.boundaryFrame
              ? { transitionInPeakOffsetFrames: window.peakFrame - window.boundaryFrame }
              : {}),
            ...(window.backgroundMode !== 'with-clip'
              ? { transitionBackgroundMode: window.backgroundMode as Exclude<TransitionBackgroundMode, 'with-clip'> }
              : {}),
            ...(window.locationJumpCutOnBeat
              ? {
                  locationJumpCutOnBeat: true as const,
                  locationJumpCutOffsetFrames:
                    (window.locationJumpCutFrame ?? window.boundaryFrame) - window.boundaryFrame,
                }
              : {}),
          }
        : {
            ...(boundaryMode !== 'with-clip'
              ? { transitionBackgroundMode: boundaryMode as Exclude<TransitionBackgroundMode, 'with-clip'> }
              : {}),
            ...jumpCut,
          }),
      // Background only when the take has one — a None take's clip
      // carries no background payload (takeId above aside). When the
      // clip is masked, the resolved person placement rides the
      // background payload (the native stage applies it to the
      // cut-out subject + mask there, plate untouched) and wins
      // over the project values backgroundRequestForTake mirrored
      // in; the clip-level fields below are for unmasked clips,
      // where the builder folds them into the layer transform.
      // Exactly one application either way — never both.
      ...(clipBackground
        ? {
            background: {
              ...clipBackground,
              ...(person
                ? {
                    personScale: person.scale,
                    personOffsetX: person.offsetX,
                    personOffsetY: person.offsetY,
                  }
                : {}),
              // Visual keyframe tracks for per-frame native
              // evaluation, anchored at this segment's song
              // frame. Only when a native track exists — absent
              // keeps the legacy payload byte-identical.
              ...(nativeKeys.length > 0
                ? {
                    keyframes: {
                      fps: edl.fps,
                      songFrameAtClipStart: segmentSongFrame,
                      keys: nativeKeys,
                    },
                  }
                : {}),
            },
          }
        : {}),
      ...(person
        ? {
            personScale: person.scale,
            personOffsetX: person.offsetX,
            personOffsetY: person.offsetY,
          }
        : {}),
      ...(videoEffects ? { videoEffects } : {}),
      muted: !options.includeTakeAudio,
      volume: 1,
    };
  });
  // Aspect: the EDL's stored mode wins, then the project
  // framing's. A non-default mode pins the canvas to its exact
  // export resolution (renderSize per aspect) whatever stale
  // canvas the EDL carries; 9:16 keeps the EDL canvas exactly as
  // before (take-canvas raise included) and emits no aspect
  // field, so default requests are byte-identical.
  const aspect = edl.aspect ?? options.framing?.aspect ?? '9:16';
  const canvas = aspect === '9:16' ? edl.canvas : renderCanvasForAspect(aspect);
  return {
    clips,
    audioUri: options.audioUri ?? edl.audio.uri,
    audioStartSeconds: framesToSeconds(edl.audio.regionStartFrame, edl.fps),
    audioVolume: edl.audio.volume,
    canvasWidth: canvas.width,
    canvasHeight: canvas.height,
    ...(aspect !== '9:16' ? { aspect } : {}),
    frameRate: options.frameRate ?? edl.fps,
    // Watermark: passed through untouched — the native engine decides
    // how to stamp it. Only the Editor preview and the Export render
    // set these; other callers (e.g. the Record screen's per-take
    // calibration preview) omit them and stay unwatermarked.
    watermarkEnabled: options.watermarkEnabled ?? false,
    watermarkImageUri: options.watermarkImageUri ?? null,
    // Look: passed through untouched — null (the default for callers
    // that don't grade, like the Record screen's calibration preview)
    // renders unfiltered.
    look: options.look ?? null,
    normalizeVolume: options.normalizeVolume ?? false,
  };
}

/** Transition kinds whose native kernel reads a person mask
 *  (Transitions.swift `needsPersonMask`, incl. the bridge alias). */
const MASKED_TRANSITION_KINDS: ReadonlySet<string> = new Set([
  'occlusion-wipe',
  'location-jump-cut',
  'object-mask',
  'outline-flash',
  'hearts-burst',
  'freeze-ghost',
  'scribble-wipe',
  'clone-split',
  'inset-zoom',
  'silhouette',
  'photo-polaroid',
  'photo-stamp',
  'photo-stack',
  'torn-paper',
  'sticker-peel',
  'chalk-sketch',
  'ink-splash',
  'halftone-dissolve',
  'neon-trace',
  'mirror-shard',
  'film-strip',
  'spray-stencil',
  'echo-step-print',
]);

/**
 * Take ids whose PRECOMPUTED person mask this request will read —
 * the prepare/export-gate set (masking critic P1-1). Mirrors the
 * native stage exactly (MvmtCompositorModule coreKinds +
 * Transitions.swift renderTransition/stageClip):
 *  - a clip with a background reads its own person-isolation
 *    mask (body + windows) — always, no exceptions. The per-cut
 *    mask override is already folded into that presence by
 *    edlToCompositeRequest: a `maskEnabled: true` cut carries a
 *    plate (the take's, or the default poster) so its take is
 *    required here, and a `maskEnabled: false` cut carries none
 *    so its take is required only by a masked boundary below;
 *  - a boundary window (half > 0) whose background mode is masked
 *    (continuity / person-only / background-only / background-cut)
 *    or whose kind is occlusion/location-jump reads BOTH sides'
 *    masks — even when neither clip has a background. Before this,
 *    those takes were never prepared or gated and silently rendered
 *    live Vision in preview AND export, forever.
 * A masked mode on a hard cut (no window) is inert natively (no
 * core descriptor), so it requires nothing here either — gating on
 * it would block exports over a setting that renders nothing.
 * Deduplicated, in clip order.
 */
export function maskRequiredTakeIds(
  clips: readonly Pick<
    CompositeClipInput,
    'takeId' | 'background' | 'transitionInStyleKind' | 'transitionInHalfSeconds' | 'transitionBackgroundMode'
  >[],
): string[] {
  const required: string[] = [];
  const add = (takeId: string | undefined) => {
    if (takeId && !required.includes(takeId)) required.push(takeId);
  };
  // Person isolation is the only matte path: every background
  // clip and both sides of a masked window prepare/gate on the
  // person mask. (A legacy removed field on an old clip's
  // background is ignored — it never suppresses the mask.)
  clips.forEach((clip, index) => {
    if (clip.background) add(clip.takeId);
    // Clone-from-another-take: the clone person's precomputed
    // mask is read under cloneTakeId — prepare/gate it too, or
    // the extra copies silently fall back to live Vision.
    if (clip.background?.cloneTakeId) add(clip.background.cloneTakeId);
    if (index === 0) return;
    const hasWindow = (clip.transitionInHalfSeconds ?? 0) > 0 && !!clip.transitionInStyleKind;
    if (!hasWindow) return;
    const maskedMode =
      !!clip.transitionBackgroundMode && clip.transitionBackgroundMode !== 'with-clip';
    const maskedKind = MASKED_TRANSITION_KINDS.has(clip.transitionInStyleKind as string);
    if (maskedMode || maskedKind) {
      add(clips[index - 1].takeId);
      add(clip.takeId);
    }
  });
  return required;
}

/**
 * Take ids the EDL references that have no file URI (take deleted,
 * file evicted, hydration dropped it). Deduplicated, in segment
 * order. Empty = the EDL is buildable.
 */
export function missingEdlTakeIds(
  edl: Edl,
  takeUri: (takeId: string) => string | undefined,
): string[] {
  const missing: string[] = [];
  for (const segment of edl.segments) {
    if (!takeUri(segment.takeId) && !missing.includes(segment.takeId)) {
      missing.push(segment.takeId);
    }
  }
  return missing;
}

export type EdlRequestResult =
  | { request: CompositeRequest; missingTakeIds: [] }
  | { request: null; missingTakeIds: string[] };

/**
 * Non-throwing `edlToCompositeRequest` for render paths: a segment
 * referencing a missing take yields `{ request: null, missingTakeIds }`
 * instead of a throw inside a useMemo/render (which white-screened
 * the editor before error boundaries, and still loses the whole
 * screen with one). Segments are NOT pruned to force a build:
 * dropping a cut would shift every later segment against the
 * continuous master song and silently break sync — the caller
 * surfaces "a take is missing, re-shuffle" instead.
 */
export function tryEdlToCompositeRequest(
  edl: Edl,
  takeUri: (takeId: string) => string | undefined,
  options: Parameters<typeof edlToCompositeRequest>[2] = {},
): EdlRequestResult {
  const missingTakeIds = missingEdlTakeIds(edl, takeUri);
  if (missingTakeIds.length > 0) return { request: null, missingTakeIds };
  try {
    return { request: edlToCompositeRequest(edl, takeUri, options), missingTakeIds: [] };
  } catch {
    // Belt-and-braces: any other build failure is also a null
    // request, never a render throw.
    return { request: null, missingTakeIds: [] };
  }
}

/** The segment under a timeline frame, or null past the end. Spans
 *  are TIMELINE spans — a slowed segment covers more frames. */
export function segmentAtFrame(edl: Edl, frame: number): EdlSegment | null {
  for (const segment of edl.segments) {
    if (
      frame >= segment.timelineStartFrame &&
      frame < segment.timelineStartFrame + segmentTimelineDurationFrames(segment)
    ) {
      return segment;
    }
  }
  return null;
}

export const edlDurationSeconds = (edl: Edl): number => framesToSeconds(edl.totalFrames, edl.fps);
