import {
  sanitizeBackgroundOpacity,
  sanitizeCloneTakeId,
  sanitizeMaskEffect,
  sanitizeOutlineOnly,
  sanitizeSegmentVideoEffects,
  sanitizeTransitionIn,
  segmentTimelineDurationFrames,
  type EdlSegment,
  type EdlSegmentTransition,
  type TransitionDirection,
  type TransitionEasingName,
} from './edl';
import type { RhythmModeId } from './editModes';
import {
  PERSON_RENDER_DEFAULTS,
  type PersonEffectMode,
} from './posterStencil';
import type { TransitionId } from './transitions';
import type { ShuffleFrequency } from '../types';

/**
 * Auto Effects vibe presets (Editor → Auto; 2026-12-26 contract).
 *
 * One tap applies a whole vibe across the other tabs: a varied
 * transition combo on EVERY cut boundary (except the first
 * segment, which has no entry boundary), a shuffle pace (never a look/grade — raw),
 * an optional rhythm mode, and — on the outline presets — a
 * per-cut outline mask-effect pattern. The pattern writes
 * `maskEffect` ONLY (never `outlineOnly`): a per-cut effect
 * renders over the RESOLVED plate (poster/ambient/yours), so
 * applying a vibe never discards the plate the user picked;
 * a null pattern step is `maskEffect: null` (explicit none —
 * plate stays, take effect suppressed on that cut). The
 * 'inset-flash' preset's pattern also cycles non-outline
 * person modes (duotone) — same plate rule either way.
 *
 * Deterministic by construction: patterns cycle by segment
 * index, transition seeds derive from preset + index, and there
 * is no randomness or clock anywhere — applying the same preset
 * to the same segments always returns the same result, so
 * preview, export and undo (the editor's existing commit /
 * history path) all agree. Segment timing, source ranges, take
 * assignment and sync are never touched: this only writes
 * `transitionIn` and the mask layer (`maskEffect`, clearing any
 * `outlineOnly`) on copies of the segments, and RETURNS the
 * shuffle/rhythm choices for the editor to apply through its
 * normal setters.
 *
 * Provenance / replace semantics: every field Auto writes is
 * stamped — `segment.maskAutoPresetId` when it writes the mask
 * layer, `transitionIn.autoPresetId` when it writes a
 * transition — so a later whole-timeline apply can strip the
 * previous vibe's fields first (`stripAutoPresetFields`) and
 * REPLACE it instead of stacking: Hype → Smooth/Raw leaves no
 * Hype outline, stamp or transition behind (a no-pattern whole
 * preset clears only the STAMPED mask layer to explicit
 * `maskEffect: null` — the chosen plate stays, only the take
 * effect is suppressed on that cut — stamped with its own id;
 * where no stamped/manual layer existed it leaves the layer
 * absent (inherit the take effect) and unstamped, and an
 * unstamped manual mask layer is preserved). Manual fields
 * (no stamp) and locked transitions survive stripping;
 * `preserveOverrides` additionally keeps manual fields through
 * a whole apply. The captured autoBase is the restore target:
 * its segments are the pre-Auto structure (pre-rhythm, when a
 * rhythm preset re-cut the timeline), so a whole swap / None
 * starts from `restoreAutoBaseSegments` — base structure when
 * it differs from the current (Auto-rhythm-derived) one, the
 * manual-merge when it matches. That structure difference IS
 * the provenance, and it survives reopen because both segment
 * lists persist. On every non-Auto commit the editor maintains
 * the base (`maintainAutoBaseOnManualCommit`): a manual
 * STRUCTURAL edit (trim/speed/take swap/reorder/delete/split,
 * or a transition edit on a rhythm-only boundary) adopts the
 * current structure into the base — None then returns to the
 * adopted structure minus Auto fields — while a non-structural
 * field edit (mask/transition on a base boundary, extras)
 * overlays onto the matching base cut and the pre-rhythm
 * restore survives. A manual transition/mask that a pattern
 * preset overwrites is restored by None, not kept through the
 * swap (locked transitions and manual masks under no-pattern
 * presets are kept through).
 *
 * Overrides: a boundary whose transitionIn is `locked` is never
 * overwritten. With `opts.preserveOverrides`, any existing
 * MANUAL transitionIn and any existing manual per-cut mask
 * override (maskEffect / outlineOnly present, no auto stamp)
 * are also kept as-is; auto-stamped fields from a previous
 * whole apply are stripped first either way (replace, above).
 * A whole preset without an outline pattern clears the
 * STAMPED mask layer (explicit null, no outlineOnly, plate
 * kept), preserves an unstamped manual mask layer, and leaves
 * a cut with no layer at all inheriting (absent, unstamped).
 * That is also the per-cut override path for the creative
 * kinds below: apply a preset, hand-pick a different kind on
 * one boundary (locked, or preserved on re-apply), and only
 * that cut changes.
 *
 * The four creative presets (sticker-book / ink-doodle /
 * clone-echo / outline-neon) assign the 20 designed kinds from
 * transitions.ts CREATIVE_TRANSITION_IDS in combos — each kind
 * exactly once across the four patterns. Designed kinds have
 * no Swift kernel yet (picker badges them PREVIEW, fallback
 * disclosed); they are stored verbatim here so the same cuts
 * render for real when the kernels ship, with no re-apply.
 *
 * Range-scoped apply (Auto placement core): passing
 * `opts.range` restyles only the segments whose
 * `timelineStartFrame` falls in `[startFrame, endFrame)`;
 * every outside segment is returned verbatim (same object, no
 * sanitising), so scoped presets stack field-by-field over
 * earlier ones. Inside the range the pattern phase is LOCAL:
 * the entry segment (first in scope) takes
 * `transitionPattern[0]` — the preset's main transition — on
 * its entry boundary and `outlinePattern[0]` on its cut, and
 * interior segments cycle from step 1 by their position in
 * scope, whether or not a locked cut in between was skipped.
 * Transition seeds derive from preset + range start + segment
 * start, so the same scoped tap is byte-identical on re-apply
 * (idempotent) while a different range start re-seeds. Locked
 * transitions are never overwritten in either mode. One
 * scoped/whole difference, deliberate: in SCOPED mode
 * `maskEnabled: false` is a locked mask override — the cut's
 * mask layer (maskEffect / outlineOnly / maskEnabled) is kept
 * verbatim and counted in `skippedLockedCount`, because a
 * scoped tap must not silently un-suppress a cut the user
 * turned off; in WHOLE mode assigning an outline pattern lifts
 * the suppression so the tapped vibe actually shows. A preset
 * without an outlinePattern never writes the mask layer in
 * SCOPED mode, which is what lets a transition-only placement
 * stack over an earlier outline placement (field merge) —
 * whole mode instead clears it (replace semantics, above).
 * Scoped writes carry the same provenance stamps; scoped mode
 * does NOT strip first, so placements stack. Presets never
 * carry a Look:
 * `lookId` is always 'original' (raw footage). The result is
 * plain data — the editor commits `segments` through its
 * existing commit/history path, so scoped applies are undoable
 * exactly like whole ones.
 */

export type AutoEffectPresetId =
  | 'smooth'
  | 'hype'
  | 'glitch'
  | 'dreamy'
  | 'raw'
  | 'poster-pop'
  | 'neon-nights'
  | 'doodle-pop'
  | 'freeze-frame'
  | 'sparkle'
  | 'inset-flash'
  | 'clone-pop'
  | 'sticker-book'
  | 'ink-doodle'
  | 'clone-echo'
  | 'outline-neon'
  | 'midnight-drive'
  | 'tape-deck'
  | 'bedroom-pop'
  | 'strobe-heart'
  | 'paper-cuts'
  | 'mirror-room'
  | 'static-bloom'
  | 'chalk-dust'
  | 'bass-face'
  | 'polaroid-summer'
  | 'ink-rain'
  | 'clone-army'
  | 'neon-rain'
  | 'ghost-loop'
  | 'sticker-slap'
  | 'halftone-hero'
  | 'echo-chamber'
  | 'film-grain-raw'
  | 'spray-can'
  | 'heart-attack'
  | 'inset-world'
  | 'outline-only'
  | 'silhouette-city'
  | 'doodle-diary'
  | 'electric-boy'
  | 'freeze-pop'
  | 'kaleido-kid'
  | 'vinyl-rewind'
  | 'flash-photo'
  | 'raw-energy';

/** One step of a preset's transition combo (cycled by boundary). */
export interface AutoEffectTransitionStep {
  kind: TransitionId;
  durationFrames: number;
  intensity?: number;
  direction?: TransitionDirection;
  easing?: TransitionEasingName;
}

export interface AutoEffectPreset {
  id: AutoEffectPresetId;
  label: string;
  blurb: string;
  /** Shuffle pace the editor applies with the preset. */
  shuffleFrequency: ShuffleFrequency;
  /** Rhythm mode id (src/lib/editModes.ts), when the vibe has one. */
  rhythmModeId?: RhythmModeId;
  /** Varied transition combo, cycled across every boundary. */
  transitionPattern: readonly AutoEffectTransitionStep[];
  /**
   * Per-cut outline pattern, cycled by segment index (first cut
   * included): a mode assigns that effect over the resolved
   * plate (maskEffect only, outlineOnly cleared), null is
   * explicit none (maskEffect: null only). Absent = no pattern:
   * whole apply clears only a stamped mask layer (a cut with
   * no layer stays inheriting), scoped apply leaves it
   * untouched so placements stack (file header).
   */
  outlinePattern?: readonly (PersonEffectMode | null)[];
}

export const AUTO_EFFECT_PRESETS: readonly AutoEffectPreset[] = [
  {
    id: 'smooth',
    label: 'Smooth',
    blurb: 'Soft blends, chill pace, gentle grade',
    shuffleFrequency: 'chill',
    transitionPattern: [
      { kind: 'cross-dissolve', durationFrames: 18, intensity: 0.4, easing: 'ease-in-out' },
      { kind: 'morph-warp', durationFrames: 24, intensity: 0.4, easing: 'ease-in-out' },
      { kind: 'light-leak', durationFrames: 18, intensity: 0.45 },
      { kind: 'wipe', durationFrames: 15, intensity: 0.4, direction: 'right', easing: 'ease-in-out' },
    ],
  },
  {
    id: 'hype',
    label: 'Hype',
    blurb: 'Beat hits, rapid cuts, pulsing outline',
    shuffleFrequency: 'rapid',
    rhythmModeId: 'fast-cuts',
    transitionPattern: [
      { kind: 'beat-drop-zoom', durationFrames: 9, intensity: 0.85, easing: 'snap' },
      { kind: 'whip-pan', durationFrames: 8, intensity: 0.8, direction: 'left' },
      { kind: 'bass-shake', durationFrames: 9, intensity: 0.85 },
      { kind: 'strobe-cut', durationFrames: 6, intensity: 0.8, easing: 'snap' },
      { kind: 'zoom-blur', durationFrames: 9, intensity: 0.8, direction: 'right' },
    ],
    outlinePattern: ['outline-pulse', null, 'electric-outline', null],
  },
  {
    id: 'glitch',
    label: 'Glitch',
    blurb: 'Digital break-up, RGB outlines, stutter rhythm',
    shuffleFrequency: 'fast',
    rhythmModeId: 'stutter',
    transitionPattern: [
      { kind: 'glitch', durationFrames: 8, intensity: 0.85, easing: 'snap' },
      { kind: 'rgb-split', durationFrames: 8, intensity: 0.8 },
      { kind: 'pixelate', durationFrames: 10, intensity: 0.7 },
      { kind: 'shutter', durationFrames: 8, intensity: 0.75, direction: 'down' },
      { kind: 'mirror-flip', durationFrames: 10, intensity: 0.7 },
    ],
    outlinePattern: ['rgb-outline', 'silhouette-flash', 'rgb-outline', null],
  },
  {
    id: 'dreamy',
    label: 'Dreamy',
    blurb: 'Slow dissolves, sparkle and ghost outlines',
    shuffleFrequency: 'chill',
    transitionPattern: [
      { kind: 'cross-dissolve', durationFrames: 24, intensity: 0.35, easing: 'ease-in-out' },
      { kind: 'light-leak', durationFrames: 24, intensity: 0.5 },
      { kind: 'morph-warp', durationFrames: 30, intensity: 0.35, easing: 'ease-in-out' },
      { kind: 'iris', durationFrames: 24, intensity: 0.4, easing: 'ease-in-out' },
    ],
    outlinePattern: ['sparkle-trail', null, 'freeze-ghost', null],
  },
  {
    id: 'raw',
    label: 'Raw',
    blurb: 'Clean hard-feeling cuts, no grade, room as shot',
    shuffleFrequency: 'normal',
    transitionPattern: [
      { kind: 'cross-dissolve', durationFrames: 6, intensity: 0.3, easing: 'linear' },
      { kind: 'dip', durationFrames: 8, intensity: 0.35 },
      { kind: 'slide', durationFrames: 9, intensity: 0.35, direction: 'left' },
      { kind: 'push', durationFrames: 9, intensity: 0.35, direction: 'right' },
    ],
  },
  {
    id: 'poster-pop',
    label: 'Poster Pop',
    blurb: 'Bold poster energy, sticker and heart outlines',
    shuffleFrequency: 'fast',
    rhythmModeId: 'fast-cuts',
    transitionPattern: [
      { kind: 'zoom-blur', durationFrames: 10, intensity: 0.75, easing: 'snap' },
      { kind: 'spin', durationFrames: 12, intensity: 0.7 },
      { kind: 'kaleidoscope', durationFrames: 18, intensity: 0.65 },
      { kind: 'prism-split', durationFrames: 12, intensity: 0.7 },
      { kind: 'slide', durationFrames: 10, intensity: 0.7, direction: 'up' },
    ],
    outlinePattern: ['sticker', 'hearts', 'neon-outline', 'doodle'],
  },
  {
    id: 'neon-nights',
    label: 'Neon Nights',
    blurb: 'Neon trails and electric outlines after dark',
    shuffleFrequency: 'fast',
    rhythmModeId: 'fast-slow-fast',
    transitionPattern: [
      { kind: 'neon-trail', durationFrames: 12, intensity: 0.8 },
      { kind: 'zoom-blur', durationFrames: 10, intensity: 0.75, direction: 'left' },
      { kind: 'prism-split', durationFrames: 12, intensity: 0.75 },
      { kind: 'echo-ghost', durationFrames: 15, intensity: 0.7 },
    ],
    outlinePattern: ['neon-outline', 'electric-outline', 'outline-pulse', 'rgb-outline'],
  },
  {
    id: 'doodle-pop',
    label: 'Doodle Pop',
    blurb: 'Hand-drawn outlines, playful slides and spins',
    shuffleFrequency: 'normal',
    rhythmModeId: 'fast-slow-fast',
    transitionPattern: [
      { kind: 'slide', durationFrames: 12, intensity: 0.6, direction: 'right', easing: 'bounce-soft' },
      { kind: 'wipe', durationFrames: 12, intensity: 0.55, direction: 'down' },
      { kind: 'spin', durationFrames: 12, intensity: 0.6, easing: 'bounce-soft' },
      { kind: 'iris', durationFrames: 15, intensity: 0.55 },
    ],
    outlinePattern: ['doodle', 'chalk-outline', 'scribble', 'hearts'],
  },
  {
    id: 'freeze-frame',
    label: 'Freeze Frame',
    blurb: 'Frozen ghosts, tempo ramps, repeat rhythm',
    shuffleFrequency: 'normal',
    rhythmModeId: 'repeat',
    transitionPattern: [
      { kind: 'tempo-ramp', durationFrames: 24, intensity: 0.65 },
      { kind: 'echo-ghost', durationFrames: 18, intensity: 0.65 },
      { kind: 'dip', durationFrames: 12, intensity: 0.5 },
      { kind: 'morph-warp', durationFrames: 18, intensity: 0.55, easing: 'ease-in-out' },
    ],
    outlinePattern: ['freeze-ghost', null, 'freeze-ghost', 'silhouette-flash'],
  },
  {
    id: 'sparkle',
    label: 'Sparkle',
    blurb: 'Sparkle trails, hearts and dotted contours',
    shuffleFrequency: 'chill',
    transitionPattern: [
      { kind: 'light-leak', durationFrames: 18, intensity: 0.55 },
      { kind: 'cross-dissolve', durationFrames: 18, intensity: 0.4, easing: 'ease-in-out' },
      { kind: 'iris', durationFrames: 18, intensity: 0.45 },
      { kind: 'swirl', durationFrames: 15, intensity: 0.5 },
    ],
    outlinePattern: ['sparkle-trail', 'hearts', 'dotted-contour', null],
  },
  {
    // Reference-video vibe: white flash bursts and split-screen
    // wipes on the boundaries, inset/halftone/duotone person
    // treatments cycling per cut over the original room.
    id: 'inset-flash',
    label: 'Inset Flash',
    blurb: 'Flash bursts, split wipes, inset and halftone cuts',
    shuffleFrequency: 'fast',
    rhythmModeId: 'fast-cuts',
    transitionPattern: [
      { kind: 'flash-burst', durationFrames: 6, intensity: 0.9, easing: 'snap' },
      { kind: 'split-wipe', durationFrames: 12, intensity: 0.8, direction: 'left' },
      { kind: 'flash-burst', durationFrames: 6, intensity: 0.85, easing: 'snap' },
      { kind: 'split-wipe', durationFrames: 12, intensity: 0.8, direction: 'right' },
    ],
    outlinePattern: ['recursive-inset', 'halftone', 'duotone', 'inset-clone'],
  },
  {
    // Clone vibe: the person multiplies per cut over the
    // original room — twin, triple, flipped mirror, then the
    // offset echo trail — with flash/split/mirror boundaries.
    id: 'clone-pop',
    label: 'Clone Pop',
    blurb: 'Twin, triple and mirror clones of you, cut to cut',
    shuffleFrequency: 'fast',
    rhythmModeId: 'fast-cuts',
    transitionPattern: [
      { kind: 'flash-burst', durationFrames: 6, intensity: 0.85, easing: 'snap' },
      { kind: 'split-wipe', durationFrames: 12, intensity: 0.8, direction: 'left' },
      { kind: 'mirror-flip', durationFrames: 10, intensity: 0.75 },
      { kind: 'echo-ghost', durationFrames: 15, intensity: 0.7 },
    ],
    outlinePattern: ['twin-clone', 'triple-clone', 'mirror-clone', 'echo-clone'],
  },
  {
    // Creative photo/paper combo (designed kinds — header).
    id: 'sticker-book',
    label: 'Sticker Book',
    blurb: 'Polaroids, stamps, torn paper and peeling stickers',
    shuffleFrequency: 'fast',
    rhythmModeId: 'fast-cuts',
    transitionPattern: [
      { kind: 'photo-polaroid', durationFrames: 18, intensity: 0.7, easing: 'ease-out' },
      { kind: 'sticker-peel', durationFrames: 15, intensity: 0.7 },
      { kind: 'photo-stamp', durationFrames: 12, intensity: 0.75, easing: 'snap' },
      { kind: 'torn-paper', durationFrames: 15, intensity: 0.65, direction: 'left' },
      { kind: 'photo-stack', durationFrames: 18, intensity: 0.65, direction: 'right' },
    ],
    outlinePattern: ['sticker', 'hearts', 'doodle', null],
  },
  {
    // Creative hand-drawn / print combo (designed kinds).
    id: 'ink-doodle',
    label: 'Ink Doodle',
    blurb: 'Scribbles, chalk, ink splashes and spray stencil',
    shuffleFrequency: 'normal',
    rhythmModeId: 'fast-slow-fast',
    transitionPattern: [
      { kind: 'scribble-wipe', durationFrames: 12, intensity: 0.65, direction: 'right' },
      { kind: 'chalk-sketch', durationFrames: 18, intensity: 0.6, easing: 'ease-in-out' },
      { kind: 'ink-splash', durationFrames: 12, intensity: 0.75, easing: 'snap' },
      { kind: 'spray-stencil', durationFrames: 15, intensity: 0.7 },
      { kind: 'halftone-dissolve', durationFrames: 15, intensity: 0.65 },
    ],
    outlinePattern: ['scribble', 'chalk-outline', 'doodle', 'halftone'],
  },
  {
    // Creative clone/echo combo (designed kinds).
    id: 'clone-echo',
    label: 'Clone Echo',
    blurb: 'Clone splits, echo steps, freeze ghosts and insets',
    shuffleFrequency: 'fast',
    rhythmModeId: 'fast-cuts',
    transitionPattern: [
      { kind: 'clone-split', durationFrames: 15, intensity: 0.8 },
      { kind: 'echo-step-print', durationFrames: 15, intensity: 0.7 },
      { kind: 'freeze-ghost', durationFrames: 15, intensity: 0.65, easing: 'ease-out' },
      { kind: 'inset-zoom', durationFrames: 12, intensity: 0.8, easing: 'snap' },
      { kind: 'mirror-shard', durationFrames: 15, intensity: 0.75 },
    ],
    outlinePattern: ['twin-clone', 'echo-clone', 'freeze-ghost', 'mirror-clone'],
  },
  {
    // Creative outline/neon combo (designed kinds).
    id: 'outline-neon',
    label: 'Outline Neon',
    blurb: 'Outline flashes, neon traces, hearts and film strip',
    shuffleFrequency: 'fast',
    rhythmModeId: 'fast-slow-fast',
    transitionPattern: [
      { kind: 'outline-flash', durationFrames: 8, intensity: 0.85, easing: 'snap' },
      { kind: 'neon-trace', durationFrames: 15, intensity: 0.8 },
      { kind: 'silhouette', durationFrames: 12, intensity: 0.75 },
      { kind: 'hearts-burst', durationFrames: 12, intensity: 0.75, easing: 'ease-out' },
      { kind: 'film-strip', durationFrames: 15, intensity: 0.7, direction: 'up' },
    ],
    outlinePattern: ['neon-outline', 'electric-outline', 'hearts', 'sparkle-trail'],
  },
  {
    id: 'midnight-drive',
    label: 'Midnight Drive',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'chill',
    transitionPattern: [
      { kind: 'whip-pan', durationFrames: 15, intensity: 0.45 },
      { kind: 'morph-warp', durationFrames: 15, intensity: 0.55 },
      { kind: 'neon-trail', durationFrames: 15, intensity: 0.65 },
      { kind: 'scribble-wipe', durationFrames: 15, intensity: 0.75 },
      { kind: 'halftone-dissolve', durationFrames: 15, intensity: 0.85 },
    ],
    outlinePattern: ['neon-outline', 'rgb-outline', 'halftone', null],
  },
  {
    id: 'tape-deck',
    label: 'Tape Deck',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'normal',
    rhythmModeId: 'fast-cuts',
    transitionPattern: [
      { kind: 'glitch', durationFrames: 15, intensity: 0.55 },
      { kind: 'lyric-swipe', durationFrames: 15, intensity: 0.65 },
      { kind: 'split-wipe', durationFrames: 15, intensity: 0.75 },
      { kind: 'torn-paper', durationFrames: 15, intensity: 0.85 },
      { kind: 'dip', durationFrames: 15, intensity: 0.45 },
    ],
    outlinePattern: ['scribble', 'outline-pulse', 'recursive-inset', 'freeze-ghost'],
  },
  {
    id: 'bedroom-pop',
    label: 'Bedroom Pop',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'fast',
    rhythmModeId: 'fast-slow-fast',
    transitionPattern: [
      { kind: 'swirl', durationFrames: 15, intensity: 0.65 },
      { kind: 'echo-ghost', durationFrames: 15, intensity: 0.75 },
      { kind: 'silhouette', durationFrames: 15, intensity: 0.85 },
      { kind: 'film-strip', durationFrames: 15, intensity: 0.45 },
      { kind: 'iris', durationFrames: 15, intensity: 0.55 },
    ],
    outlinePattern: ['electric-outline', 'triple-clone', 'hearts', 'flame-outline'],
  },
  {
    id: 'strobe-heart',
    label: 'Strobe Heart',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'rapid',
    rhythmModeId: 'repeat',
    transitionPattern: [
      { kind: 'tape-rewind', durationFrames: 15, intensity: 0.75 },
      { kind: 'freeze-ghost', durationFrames: 15, intensity: 0.85 },
      { kind: 'ink-splash', durationFrames: 15, intensity: 0.45 },
      { kind: 'spin', durationFrames: 15, intensity: 0.55 },
      { kind: 'pixelate', durationFrames: 15, intensity: 0.65 },
    ],
    outlinePattern: ['echo-clone', 'neon-outline', 'rgb-outline', 'halftone'],
  },
  {
    id: 'paper-cuts',
    label: 'Paper Cuts',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'chill',
    rhythmModeId: 'stutter',
    transitionPattern: [
      { kind: 'flash-burst', durationFrames: 8, intensity: 0.85 },
      { kind: 'photo-stack', durationFrames: 15, intensity: 0.45 },
      { kind: 'cross-dissolve', durationFrames: 15, intensity: 0.55 },
      { kind: 'film-burn', durationFrames: 15, intensity: 0.65 },
      { kind: 'vinyl-spin', durationFrames: 15, intensity: 0.75 },
    ],
    outlinePattern: ['inset-clone', 'scribble', 'outline-pulse', 'recursive-inset'],
  },
  {
    id: 'mirror-room',
    label: 'Mirror Room',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'normal',
    transitionPattern: [
      { kind: 'inset-zoom', durationFrames: 15, intensity: 0.45 },
      { kind: 'mirror-shard', durationFrames: 15, intensity: 0.55 },
      { kind: 'wipe', durationFrames: 15, intensity: 0.65 },
      { kind: 'beat-drop-zoom', durationFrames: 15, intensity: 0.75 },
      { kind: 'shutter', durationFrames: 15, intensity: 0.85 },
    ],
    outlinePattern: ['chalk-outline', 'electric-outline', 'triple-clone', 'hearts'],
  },
  {
    id: 'static-bloom',
    label: 'Static Bloom',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'fast',
    rhythmModeId: 'fast-cuts',
    transitionPattern: [
      { kind: 'chalk-sketch', durationFrames: 15, intensity: 0.55 },
      { kind: 'zoom-blur', durationFrames: 15, intensity: 0.65 },
      { kind: 'kaleidoscope', durationFrames: 15, intensity: 0.75 },
      { kind: 'mirror-flip', durationFrames: 15, intensity: 0.85 },
      { kind: 'clone-split', durationFrames: 15, intensity: 0.45 },
    ],
    outlinePattern: ['dotted-contour', 'echo-clone', 'neon-outline', 'rgb-outline'],
  },
  {
    id: 'chalk-dust',
    label: 'Chalk Dust',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'rapid',
    rhythmModeId: 'fast-slow-fast',
    transitionPattern: [
      { kind: 'echo-step-print', durationFrames: 15, intensity: 0.65 },
      { kind: 'rgb-split', durationFrames: 15, intensity: 0.75 },
      { kind: 'strobe-cut', durationFrames: 8, intensity: 0.85 },
      { kind: 'outline-flash', durationFrames: 8, intensity: 0.45 },
      { kind: 'sticker-peel', durationFrames: 15, intensity: 0.55 },
    ],
    outlinePattern: ['silhouette-flash', 'inset-clone', 'scribble', 'outline-pulse'],
  },
  {
    id: 'bass-face',
    label: 'Bass Face',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'chill',
    rhythmModeId: 'repeat',
    transitionPattern: [
      { kind: 'push', durationFrames: 15, intensity: 0.75 },
      { kind: 'page-curl', durationFrames: 15, intensity: 0.85 },
      { kind: 'tempo-ramp', durationFrames: 15, intensity: 0.45 },
      { kind: 'photo-polaroid', durationFrames: 15, intensity: 0.55 },
      { kind: 'spray-stencil', durationFrames: 15, intensity: 0.65 },
    ],
    outlinePattern: ['mirror-clone', 'chalk-outline', 'electric-outline', 'triple-clone'],
  },
  {
    id: 'polaroid-summer',
    label: 'Polaroid Summer',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'normal',
    rhythmModeId: 'stutter',
    transitionPattern: [
      { kind: 'morph-warp', durationFrames: 15, intensity: 0.85 },
      { kind: 'neon-trail', durationFrames: 15, intensity: 0.45 },
      { kind: 'scribble-wipe', durationFrames: 15, intensity: 0.55 },
      { kind: 'halftone-dissolve', durationFrames: 15, intensity: 0.65 },
      { kind: 'slide', durationFrames: 15, intensity: 0.75 },
    ],
    outlinePattern: ['sticker', 'dotted-contour', 'echo-clone', 'neon-outline'],
  },
  {
    id: 'ink-rain',
    label: 'Ink Rain',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'fast',
    transitionPattern: [
      { kind: 'lyric-swipe', durationFrames: 15, intensity: 0.45 },
      { kind: 'split-wipe', durationFrames: 15, intensity: 0.55 },
      { kind: 'torn-paper', durationFrames: 15, intensity: 0.65 },
      { kind: 'dip', durationFrames: 15, intensity: 0.75 },
      { kind: 'light-leak', durationFrames: 15, intensity: 0.85 },
    ],
    outlinePattern: ['doodle', 'silhouette-flash', 'inset-clone', 'scribble'],
  },
  {
    id: 'clone-army',
    label: 'Clone Army',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'rapid',
    rhythmModeId: 'fast-cuts',
    transitionPattern: [
      { kind: 'echo-ghost', durationFrames: 15, intensity: 0.55 },
      { kind: 'silhouette', durationFrames: 15, intensity: 0.65 },
      { kind: 'film-strip', durationFrames: 15, intensity: 0.75 },
      { kind: 'iris', durationFrames: 15, intensity: 0.85 },
      { kind: 'bass-shake', durationFrames: 15, intensity: 0.45 },
    ],
    outlinePattern: ['sparkle-trail', 'mirror-clone', 'chalk-outline', 'electric-outline'],
  },
  {
    id: 'neon-rain',
    label: 'Neon Rain',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'chill',
    rhythmModeId: 'fast-slow-fast',
    transitionPattern: [
      { kind: 'freeze-ghost', durationFrames: 15, intensity: 0.65 },
      { kind: 'ink-splash', durationFrames: 15, intensity: 0.75 },
      { kind: 'spin', durationFrames: 15, intensity: 0.85 },
      { kind: 'pixelate', durationFrames: 15, intensity: 0.45 },
      { kind: 'prism-split', durationFrames: 15, intensity: 0.55 },
    ],
    outlinePattern: ['twin-clone', 'sticker', 'dotted-contour', 'echo-clone'],
  },
  {
    id: 'ghost-loop',
    label: 'Ghost Loop',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'normal',
    rhythmModeId: 'repeat',
    transitionPattern: [
      { kind: 'photo-stack', durationFrames: 15, intensity: 0.75 },
      { kind: 'cross-dissolve', durationFrames: 15, intensity: 0.85 },
      { kind: 'film-burn', durationFrames: 15, intensity: 0.45 },
      { kind: 'vinyl-spin', durationFrames: 15, intensity: 0.55 },
      { kind: 'hearts-burst', durationFrames: 15, intensity: 0.65 },
    ],
    outlinePattern: [null, 'doodle', 'silhouette-flash', 'inset-clone'],
  },
  {
    id: 'sticker-slap',
    label: 'Sticker Slap',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'fast',
    rhythmModeId: 'stutter',
    transitionPattern: [
      { kind: 'mirror-shard', durationFrames: 15, intensity: 0.85 },
      { kind: 'wipe', durationFrames: 15, intensity: 0.45 },
      { kind: 'beat-drop-zoom', durationFrames: 15, intensity: 0.55 },
      { kind: 'shutter', durationFrames: 15, intensity: 0.65 },
      { kind: 'photo-stamp', durationFrames: 15, intensity: 0.75 },
    ],
    outlinePattern: ['freeze-ghost', 'sparkle-trail', 'mirror-clone', 'chalk-outline'],
  },
  {
    id: 'halftone-hero',
    label: 'Halftone Hero',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'rapid',
    transitionPattern: [
      { kind: 'zoom-blur', durationFrames: 15, intensity: 0.45 },
      { kind: 'kaleidoscope', durationFrames: 15, intensity: 0.55 },
      { kind: 'mirror-flip', durationFrames: 15, intensity: 0.65 },
      { kind: 'clone-split', durationFrames: 15, intensity: 0.75 },
      { kind: 'neon-trace', durationFrames: 15, intensity: 0.85 },
    ],
    outlinePattern: ['flame-outline', 'twin-clone', 'sticker', 'dotted-contour'],
  },
  {
    id: 'echo-chamber',
    label: 'Echo Chamber',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'chill',
    rhythmModeId: 'fast-cuts',
    transitionPattern: [
      { kind: 'rgb-split', durationFrames: 15, intensity: 0.55 },
      { kind: 'strobe-cut', durationFrames: 8, intensity: 0.65 },
      { kind: 'outline-flash', durationFrames: 8, intensity: 0.75 },
      { kind: 'sticker-peel', durationFrames: 15, intensity: 0.85 },
      { kind: 'whip-pan', durationFrames: 15, intensity: 0.45 },
    ],
    outlinePattern: ['halftone', null, 'doodle', 'silhouette-flash'],
  },
  {
    id: 'film-grain-raw',
    label: 'Film Strip Raw',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'normal',
    rhythmModeId: 'fast-slow-fast',
    transitionPattern: [
      { kind: 'page-curl', durationFrames: 15, intensity: 0.65 },
      { kind: 'tempo-ramp', durationFrames: 15, intensity: 0.75 },
      { kind: 'photo-polaroid', durationFrames: 15, intensity: 0.85 },
      { kind: 'spray-stencil', durationFrames: 15, intensity: 0.45 },
      { kind: 'glitch', durationFrames: 15, intensity: 0.55 },
    ],
    outlinePattern: ['recursive-inset', 'freeze-ghost', 'sparkle-trail', 'mirror-clone'],
  },
  {
    id: 'spray-can',
    label: 'Spray Can',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'fast',
    rhythmModeId: 'repeat',
    transitionPattern: [
      { kind: 'neon-trail', durationFrames: 15, intensity: 0.75 },
      { kind: 'scribble-wipe', durationFrames: 15, intensity: 0.85 },
      { kind: 'halftone-dissolve', durationFrames: 15, intensity: 0.45 },
      { kind: 'slide', durationFrames: 15, intensity: 0.55 },
      { kind: 'swirl', durationFrames: 15, intensity: 0.65 },
    ],
    outlinePattern: ['hearts', 'flame-outline', 'twin-clone', 'sticker'],
  },
  {
    id: 'heart-attack',
    label: 'Heart Attack',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'rapid',
    rhythmModeId: 'stutter',
    transitionPattern: [
      { kind: 'split-wipe', durationFrames: 15, intensity: 0.85 },
      { kind: 'torn-paper', durationFrames: 15, intensity: 0.45 },
      { kind: 'dip', durationFrames: 15, intensity: 0.55 },
      { kind: 'light-leak', durationFrames: 15, intensity: 0.65 },
      { kind: 'tape-rewind', durationFrames: 15, intensity: 0.75 },
    ],
    outlinePattern: ['rgb-outline', 'halftone', null, 'doodle'],
  },
  {
    id: 'inset-world',
    label: 'Inset World',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'chill',
    transitionPattern: [
      { kind: 'silhouette', durationFrames: 15, intensity: 0.45 },
      { kind: 'film-strip', durationFrames: 15, intensity: 0.55 },
      { kind: 'iris', durationFrames: 15, intensity: 0.65 },
      { kind: 'bass-shake', durationFrames: 15, intensity: 0.75 },
      { kind: 'flash-burst', durationFrames: 8, intensity: 0.85 },
    ],
    outlinePattern: ['outline-pulse', 'recursive-inset', 'freeze-ghost', 'sparkle-trail'],
  },
  {
    id: 'outline-only',
    label: 'Outline Only',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'normal',
    rhythmModeId: 'fast-cuts',
    transitionPattern: [
      { kind: 'ink-splash', durationFrames: 15, intensity: 0.55 },
      { kind: 'spin', durationFrames: 15, intensity: 0.65 },
      { kind: 'pixelate', durationFrames: 15, intensity: 0.75 },
      { kind: 'prism-split', durationFrames: 15, intensity: 0.85 },
      { kind: 'inset-zoom', durationFrames: 15, intensity: 0.45 },
    ],
    outlinePattern: ['triple-clone', 'hearts', 'flame-outline', 'twin-clone'],
  },
  {
    id: 'silhouette-city',
    label: 'Silhouette City',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'fast',
    rhythmModeId: 'fast-slow-fast',
    transitionPattern: [
      { kind: 'cross-dissolve', durationFrames: 15, intensity: 0.65 },
      { kind: 'film-burn', durationFrames: 15, intensity: 0.75 },
      { kind: 'vinyl-spin', durationFrames: 15, intensity: 0.85 },
      { kind: 'hearts-burst', durationFrames: 15, intensity: 0.45 },
      { kind: 'chalk-sketch', durationFrames: 15, intensity: 0.55 },
    ],
    outlinePattern: ['neon-outline', 'rgb-outline', 'halftone', null],
  },
  {
    id: 'doodle-diary',
    label: 'Doodle Diary',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'rapid',
    rhythmModeId: 'repeat',
    transitionPattern: [
      { kind: 'wipe', durationFrames: 15, intensity: 0.75 },
      { kind: 'beat-drop-zoom', durationFrames: 15, intensity: 0.85 },
      { kind: 'shutter', durationFrames: 15, intensity: 0.45 },
      { kind: 'photo-stamp', durationFrames: 15, intensity: 0.55 },
      { kind: 'echo-step-print', durationFrames: 15, intensity: 0.65 },
    ],
    outlinePattern: ['scribble', 'outline-pulse', 'recursive-inset', 'freeze-ghost'],
  },
  {
    id: 'electric-boy',
    label: 'Electric Boy',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'chill',
    rhythmModeId: 'stutter',
    transitionPattern: [
      { kind: 'kaleidoscope', durationFrames: 15, intensity: 0.85 },
      { kind: 'mirror-flip', durationFrames: 15, intensity: 0.45 },
      { kind: 'clone-split', durationFrames: 15, intensity: 0.55 },
      { kind: 'neon-trace', durationFrames: 15, intensity: 0.65 },
      { kind: 'push', durationFrames: 15, intensity: 0.75 },
    ],
    outlinePattern: ['electric-outline', 'triple-clone', 'hearts', 'flame-outline'],
  },
  {
    id: 'freeze-pop',
    label: 'Freeze Pop',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'normal',
    transitionPattern: [
      { kind: 'strobe-cut', durationFrames: 8, intensity: 0.45 },
      { kind: 'outline-flash', durationFrames: 8, intensity: 0.55 },
      { kind: 'sticker-peel', durationFrames: 15, intensity: 0.65 },
      { kind: 'whip-pan', durationFrames: 15, intensity: 0.75 },
      { kind: 'morph-warp', durationFrames: 15, intensity: 0.85 },
    ],
    outlinePattern: ['echo-clone', 'neon-outline', 'rgb-outline', 'halftone'],
  },
  {
    id: 'kaleido-kid',
    label: 'Kaleido Kid',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'fast',
    rhythmModeId: 'fast-cuts',
    transitionPattern: [
      { kind: 'tempo-ramp', durationFrames: 15, intensity: 0.55 },
      { kind: 'photo-polaroid', durationFrames: 15, intensity: 0.65 },
      { kind: 'spray-stencil', durationFrames: 15, intensity: 0.75 },
      { kind: 'glitch', durationFrames: 15, intensity: 0.85 },
      { kind: 'lyric-swipe', durationFrames: 15, intensity: 0.45 },
    ],
    outlinePattern: ['inset-clone', 'scribble', 'outline-pulse', 'recursive-inset'],
  },
  {
    id: 'vinyl-rewind',
    label: 'Vinyl Rewind',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'rapid',
    rhythmModeId: 'fast-slow-fast',
    transitionPattern: [
      { kind: 'scribble-wipe', durationFrames: 15, intensity: 0.65 },
      { kind: 'halftone-dissolve', durationFrames: 15, intensity: 0.75 },
      { kind: 'slide', durationFrames: 15, intensity: 0.85 },
      { kind: 'swirl', durationFrames: 15, intensity: 0.45 },
      { kind: 'echo-ghost', durationFrames: 15, intensity: 0.55 },
    ],
    outlinePattern: ['chalk-outline', 'electric-outline', 'triple-clone', 'hearts'],
  },
  {
    id: 'flash-photo',
    label: 'Flash Photo',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'chill',
    rhythmModeId: 'repeat',
    transitionPattern: [
      { kind: 'torn-paper', durationFrames: 15, intensity: 0.75 },
      { kind: 'dip', durationFrames: 15, intensity: 0.85 },
      { kind: 'light-leak', durationFrames: 15, intensity: 0.45 },
      { kind: 'tape-rewind', durationFrames: 15, intensity: 0.55 },
      { kind: 'freeze-ghost', durationFrames: 15, intensity: 0.65 },
    ],
    outlinePattern: ['dotted-contour', 'echo-clone', 'neon-outline', 'rgb-outline'],
  },
  {
    id: 'raw-energy',
    label: 'Raw Energy',
    blurb: 'Raw look, effects + transitions + shuffle only',
    shuffleFrequency: 'normal',
    rhythmModeId: 'stutter',
    transitionPattern: [
      { kind: 'film-strip', durationFrames: 15, intensity: 0.85 },
      { kind: 'iris', durationFrames: 15, intensity: 0.45 },
      { kind: 'bass-shake', durationFrames: 15, intensity: 0.55 },
      { kind: 'flash-burst', durationFrames: 8, intensity: 0.65 },
      { kind: 'photo-stack', durationFrames: 15, intensity: 0.75 },
    ],
    outlinePattern: ['silhouette-flash', 'inset-clone', 'scribble', 'outline-pulse'],
  },
];

export function isAutoEffectPresetId(value: unknown): value is AutoEffectPresetId {
  return (
    typeof value === 'string' &&
    AUTO_EFFECT_PRESETS.some((preset) => preset.id === value)
  );
}

export function getAutoEffectPreset(
  presetId: AutoEffectPresetId,
): AutoEffectPreset | undefined {
  return AUTO_EFFECT_PRESETS.find((preset) => preset.id === presetId);
}

/** Timeline frame range, `endFrame` exclusive. */
export interface AutoEffectRange {
  startFrame: number;
  endFrame: number;
}

/**
 * One recorded Auto placement: which preset was applied to
 * which timeline frames. Placements stack in apply order (a
 * later placement's fields win where scopes overlap — see the
 * scoped-apply contract in the file header); the stack is how
 * the editor labels/re-applies scoped vibes without touching
 * segment data. Frames are timeline frames, end exclusive.
 */
export interface AutoPlacement extends AutoEffectRange {
  presetId: AutoEffectPresetId;
}

/** How a placement's frames are picked from the cut. */
export interface AutoPlacementScope {
  /**
   * Frames span exactly these segments (min start, max timeline
   * end). Unknown ids are ignored; no match = no placement
   * (never a silent whole-timeline fallback).
   */
  segmentIds?: readonly string[];
  /**
   * Frames snap OUTWARD to the segments overlapping this range,
   * so the placement covers whole cuts and the scoped apply's
   * start-frame membership includes exactly those cuts.
   */
  range?: AutoEffectRange;
}

/** Integer, non-negative, non-empty range — or null. */
function normalizeAutoRange(
  range: AutoEffectRange | undefined,
): AutoEffectRange | null {
  if (!range) return null;
  const { startFrame, endFrame } = range;
  if (!Number.isFinite(startFrame) || !Number.isFinite(endFrame)) return null;
  const start = Math.max(0, Math.floor(startFrame));
  const end = Math.ceil(endFrame);
  return end > start ? { startFrame: start, endFrame: end } : null;
}

function segmentTimelineEndFrame(segment: EdlSegment): number {
  return segment.timelineStartFrame + segmentTimelineDurationFrames(segment);
}

/**
 * Derive a placement's frames from segments: the whole cut by
 * default, the named segments with `scope.segmentIds`, or the
 * segments overlapping `scope.range` (snapped outward to whole
 * cuts). Returns null for an unknown preset, an empty cut, or
 * a scope matching no segment — callers treat null as "nothing
 * to place", never as whole-timeline.
 */
export function placementForScope(
  presetId: AutoEffectPresetId | (string & {}),
  segments: readonly EdlSegment[],
  scope: AutoPlacementScope = {},
): AutoPlacement | null {
  if (!isAutoEffectPresetId(presetId)) return null;
  let selected: readonly EdlSegment[];
  if (scope.segmentIds && scope.segmentIds.length > 0) {
    const ids = new Set(scope.segmentIds);
    selected = segments.filter((segment) => ids.has(segment.id));
  } else if (scope.range) {
    const range = normalizeAutoRange(scope.range);
    if (!range) return null;
    selected = segments.filter(
      (segment) =>
        segment.timelineStartFrame < range.endFrame &&
        segmentTimelineEndFrame(segment) > range.startFrame,
    );
  } else {
    selected = segments;
  }
  if (selected.length === 0) return null;
  const startFrame = Math.max(
    0,
    Math.floor(Math.min(...selected.map((s) => s.timelineStartFrame))),
  );
  const endFrame = Math.ceil(
    Math.max(...selected.map(segmentTimelineEndFrame)),
  );
  if (endFrame <= startFrame) return null;
  return { presetId, startFrame, endFrame };
}

/** Same preset over the same frames. */
export function isSameAutoPlacement(
  a: AutoPlacement,
  b: AutoPlacement,
): boolean {
  return (
    a.presetId === b.presetId &&
    a.startFrame === b.startFrame &&
    a.endFrame === b.endFrame
  );
}

/**
 * Append a placement to the stack. An identical placement on
 * TOP of the stack is deduped (re-tapping the same scoped
 * preset is idempotent — the same stack reference is returned,
 * so callers can skip a state update); the same placement
 * deeper in the stack is a genuine new layer and appends.
 * Invalid placements (unknown preset, empty/inverted frames)
 * return the stack unchanged rather than throwing into a tap
 * handler. Frames are normalised to integers on the copy.
 */
export function appendAutoPlacement(
  stack: readonly AutoPlacement[],
  placement: AutoPlacement,
): AutoPlacement[] {
  const range = normalizeAutoRange(placement);
  if (!range || !isAutoEffectPresetId(placement.presetId)) {
    return stack as AutoPlacement[];
  }
  const next: AutoPlacement = { presetId: placement.presetId, ...range };
  const top = stack[stack.length - 1];
  if (top && isSameAutoPlacement(top, next)) return stack as AutoPlacement[];
  return [...stack, next];
}

export interface ApplyAutoEffectOptions {
  /**
   * Keep the user's existing MANUAL per-cut choices: any
   * unstamped transitionIn and any unstamped maskEffect/
   * outlineOnly override survive; the preset fills the rest.
   * Auto-stamped fields are replaced either way (whole mode
   * strips them first). Locked transitions are kept either way.
   */
  preserveOverrides?: boolean;
  /**
   * Range-scoped apply: only segments whose timelineStartFrame
   * is in [startFrame, endFrame) are restyled (a segment
   * starting before the range is outside even if it plays into
   * it; one starting inside is in even if it plays past the
   * end). Outside segments return verbatim. Pattern phase is
   * local to the range — see the file header. An invalid/empty
   * range applies to nothing (all segments verbatim, counts 0,
   * placement null); it never falls back to whole-timeline.
   * Scoped callers should commit `segments` only: the returned
   * shuffleFrequency/rhythmModeId describe the preset, and
   * running a rhythm re-cut would break the scope.
   */
  range?: AutoEffectRange;
}

export interface ApplyAutoEffectResult {
  /**
   * Segment copies for restyled cuts — timing/source/takes
   * untouched. In scoped mode, outside segments are the SAME
   * objects passed in (verbatim).
   */
  segments: EdlSegment[];
  shuffleFrequency: ShuffleFrequency;
  /** Always 'original': presets never grade, footage stays raw. */
  lookId: string;
  rhythmModeId?: RhythmModeId;
  /**
   * In-scope segments that received at least one preset field
   * (a transition and/or an outline-pattern assignment). A
   * segment can count here AND in skippedLockedCount (e.g.
   * locked transition kept, outline assigned).
   */
  appliedCount: number;
  /**
   * In-scope segments where a locked choice was kept instead of
   * overwritten: a locked transitionIn in either mode, plus —
   * scoped mode only — a `maskEnabled: false` mask override
   * under an outline-pattern preset. Counted once per segment.
   * preserveOverrides keeps are user overrides, not locks, and
   * are not counted here.
   */
  skippedLockedCount: number;
  /**
   * The placement this apply represents (preset + frames), for
   * appendAutoPlacement — null when nothing was applied, so a
   * no-op tap never pollutes the stack.
   */
  placement: AutoPlacement | null;
}

/** A provenance stamp Auto wrote (preset id), vs manual/absent. */
function isAutoStamp(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/** Any Auto-stamped field on any segment (mask or transition).
 *  Clear/highlight must trigger on stamps alone: placements can
 *  be dropped at hydration while the stamped fields remain. */
export function hasAutoStampedFields(
  segments: readonly EdlSegment[],
): boolean {
  return segments.some(
    (segment) =>
      isAutoStamp(segment.maskAutoPresetId) ||
      isAutoStamp(segment.transitionIn?.autoPresetId),
  );
}

/** Stamp ids present, in segment order (mask stamp, then
 *  transition stamp per segment). Highlight derivation reads
 *  this when placements were dropped. */
export function autoStampPresetIds(
  segments: readonly EdlSegment[],
): string[] {
  const ids: string[] = [];
  for (const segment of segments) {
    if (isAutoStamp(segment.maskAutoPresetId)) ids.push(segment.maskAutoPresetId);
    if (isAutoStamp(segment.transitionIn?.autoPresetId)) {
      ids.push(segment.transitionIn.autoPresetId);
    }
  }
  return ids;
}

function segmentStartsInRange(
  segment: EdlSegment,
  range: AutoEffectRange,
): boolean {
  return (
    segment.timelineStartFrame >= range.startFrame &&
    segment.timelineStartFrame < range.endFrame
  );
}

/**
 * Legacy placements: recorded before provenance stamps (or
 * whose stamps were lost), so no segment inside the placed
 * range carries that preset's stamp. Their unstamped
 * transition/mask fields inside the range are Auto-owned —
 * indistinguishable from manual fields, which is exactly why
 * capturing a base or clearing must strip them rather than
 * resurrect them as "your cut". A placement with any matching
 * stamp inside its range is modern: unstamped fields there are
 * manual and survive. Callers pass the placement stack on
 * EVERY merge/rebase/restore until a whole apply or Clear
 * replaces/clears it — capturing a base does not clear the
 * legacy fields still showing on the current cut, so dropping
 * the placements once a base exists would re-read them as
 * manual and resurrect them. Adopted manual work inside a
 * legacy range is protected by the base fallback (the edited
 * value was overlaid/rebased into the base; the legacy-owned
 * current field falls back to it).
 */
function legacyPlacementRanges(
  segments: readonly EdlSegment[],
  placements: readonly AutoPlacement[] | undefined,
): AutoEffectRange[] {
  if (!placements?.length) return [];
  const ranges: AutoEffectRange[] = [];
  for (const placement of placements) {
    const range = normalizeAutoRange(placement);
    if (!range) continue;
    const stamped = segments.some(
      (segment) =>
        segmentStartsInRange(segment, range) &&
        (segment.maskAutoPresetId === placement.presetId ||
          segment.transitionIn?.autoPresetId === placement.presetId),
    );
    if (!stamped) ranges.push(range);
  }
  return ranges;
}

export interface StripAutoPresetOptions {
  /** Placements recorded without stamps/base (legacy): their
   *  unstamped transition/mask fields inside the placed ranges
   *  strip as Auto-owned (see legacyPlacementRanges). */
  legacyPlacements?: readonly AutoPlacement[];
}

/**
 * Shared strip core. `maskClearsToNull` is the exported
 * contract (explicit none — the chosen plate stays, the take
 * effect cannot re-inherit); whole apply passes false because
 * it rewrites the mask layer itself, and a cleared-to-null
 * layer would read as a manual override.
 */
function stripAutoPresetFieldsInternal(
  segments: readonly EdlSegment[],
  range: AutoEffectRange | undefined,
  maskClearsToNull: boolean,
  opts: StripAutoPresetOptions = {},
): EdlSegment[] {
  const normalized = range === undefined ? undefined : normalizeAutoRange(range);
  const legacyRanges = legacyPlacementRanges(segments, opts.legacyPlacements);
  return segments.map((segment) => {
    if (
      normalized !== undefined &&
      (normalized === null || !segmentStartsInRange(segment, normalized))
    ) {
      return segment; // outside (or invalid range): verbatim
    }
    const inLegacyRange = legacyRanges.some((legacy) =>
      segmentStartsInRange(segment, legacy),
    );
    const stripMask =
      isAutoStamp(segment.maskAutoPresetId) ||
      (inLegacyRange &&
        (segment.maskEffect !== undefined || segment.outlineOnly !== undefined));
    const stripTransition =
      segment.transitionIn?.locked !== true &&
      (isAutoStamp(segment.transitionIn?.autoPresetId) ||
        (inLegacyRange && segment.transitionIn !== undefined));
    // A locked transition is manual adoption: keep it, but its
    // Auto stamp goes — it must not survive Clear as Auto's.
    const unstampLockedTransition =
      segment.transitionIn?.locked === true &&
      isAutoStamp(segment.transitionIn?.autoPresetId);
    if (!stripMask && !stripTransition && !unstampLockedTransition) {
      return segment;
    }
    const next: EdlSegment = { ...segment };
    if (stripMask) {
      // Explicit null, NOT deleted (exported contract): the
      // chosen plate stays; only the take's person effect is
      // suppressed on this cut instead of re-inheriting.
      if (maskClearsToNull) next.maskEffect = null;
      else delete next.maskEffect;
      delete next.outlineOnly;
      delete next.maskAutoPresetId;
    }
    if (stripTransition) delete next.transitionIn;
    else if (unstampLockedTransition && next.transitionIn) {
      const { autoPresetId: _stamp, ...rest } = next.transitionIn;
      next.transitionIn = rest;
    }
    // Everything else rides through untouched: manual mask /
    // locked transition, videoEffects, backgroundOpacity,
    // cloneTakeId, personTransform, maskEnabled.
    return next;
  });
}

/**
 * Remove the fields Auto stamped (provenance: `maskAutoPresetId`
 * / `transitionIn.autoPresetId`), optionally only inside
 * `range` (segments starting in [startFrame, endFrame);
 * outside segments — and every segment for an invalid range —
 * return verbatim, same objects). An auto-stamped mask layer
 * becomes explicit `maskEffect: null` with `outlineOnly` and
 * the stamp deleted: null, not absent, so the take's effect
 * does not re-inherit on that cut, while the chosen plate
 * stays. An auto-stamped transition is deleted unless locked
 * (locked = manual adoption: kept, stamp deleted). With
 * `opts.legacyPlacements`, unstamped transition/mask fields
 * inside a legacy (unstamped) placed range strip the same way.
 * Manual (unstamped) mask/transitions outside legacy ranges
 * and `videoEffects`, `backgroundOpacity`, `cloneTakeId`,
 * `personTransform`, `maskEnabled` are always preserved.
 * Untouched segments return as the same objects.
 */
export function stripAutoPresetFields(
  segments: readonly EdlSegment[],
  range?: AutoEffectRange,
  opts: StripAutoPresetOptions = {},
): EdlSegment[] {
  return stripAutoPresetFieldsInternal(segments, range, true, opts);
}

/**
 * Placements with `range` cut out of them: a placement wholly
 * inside drops, a partial overlap trims to the surviving
 * side, a placement spanning the range splits into its two
 * surviving sides (same preset). Scoped replace uses this so
 * an overlapped earlier placement no longer claims frames the
 * new preset just restyled — replace is not exact-top only.
 * Non-overlapping placements return as the same objects.
 */
export function trimAutoPlacementsForRange(
  placements: readonly AutoPlacement[],
  range: AutoEffectRange,
): AutoPlacement[] {
  const normalized = normalizeAutoRange(range);
  if (!normalized) return [...placements];
  const out: AutoPlacement[] = [];
  for (const placement of placements) {
    const placed = normalizeAutoRange(placement);
    if (!placed) continue;
    if (
      placed.endFrame <= normalized.startFrame ||
      placed.startFrame >= normalized.endFrame
    ) {
      out.push(placement);
      continue;
    }
    if (placed.startFrame < normalized.startFrame) {
      out.push({
        presetId: placement.presetId,
        startFrame: placed.startFrame,
        endFrame: normalized.startFrame,
      });
    }
    if (placed.endFrame > normalized.endFrame) {
      out.push({
        presetId: placement.presetId,
        startFrame: normalized.endFrame,
        endFrame: placed.endFrame,
      });
    }
  }
  return out;
}

export interface RebaseAutoBaseOptions {
  /** The placement stack, passed on every merge/rebase until
   *  a whole apply / Clear replaces it: unstamped fields
   *  inside a legacy (unstamped) placed range are Auto-owned,
   *  and an unstamped null/absent mask inside any placed range
   *  is strip residue falling back to the base layer. */
  legacyPlacements?: readonly AutoPlacement[];
  /** Segment ids whose mask layer changed in the manual commit
   *  being rebased — protected from legacy stripping. */
  manualMaskIds?: ReadonlySet<string>;
  /** Segment ids whose transition changed in the manual commit
   *  being rebased — protected from legacy stripping. */
  manualTransitionIds?: ReadonlySet<string>;
}

function copiedTransition(
  transition: EdlSegmentTransition | undefined,
): EdlSegmentTransition | undefined {
  if (!transition) return undefined;
  const copy: EdlSegmentTransition = { ...transition };
  if (transition.params) copy.params = { ...transition.params };
  return copy;
}

/**
 * The autoBase for `currentSegments`: the current cut's own
 * structure (order, ids, takes, timing, source, speed,
 * fixedSource, videoEffects, backgroundOpacity, cloneTakeId,
 * personTransform — all current, so trims/speed/take swaps/
 * reorders/deletions/manual extras survive) minus Auto-owned
 * fields. A stamped mask/transition is replaced by the
 * matched previous-base segment's value (the pre-Auto manual
 * field, including absence), or by absence when no base
 * segment matches (mask absence = inherit the take over its
 * chosen plate). Unstamped fields are manual and win as-is,
 * including absence and unlocked transitions; a locked
 * transition wins with its stamp deleted (manual adoption).
 * An explicit current `maskEnabled` boolean always wins (pair
 * splits / toggles); an absent one falls back to the base
 * value when the mask layer is stamped (whole apply lifts
 * `false` to absent — the base must remember the suppression).
 * Legacy unstamped fields inside legacy placed ranges count
 * as Auto-owned unless the id is manual-protected. Previous
 * base segments match by id, else timeline-start + take, else
 * the base segment covering the current start (rhythm pieces);
 * each base segment matches once for id/position, overlap
 * matches may repeat (pieces of one cut share its base layer).
 */
export function rebaseAutoBaseSegments(
  baseSegments: readonly EdlSegment[],
  currentSegments: readonly EdlSegment[],
  opts: RebaseAutoBaseOptions = {},
): EdlSegment[] {
  const legacyRanges = legacyPlacementRanges(
    currentSegments,
    opts.legacyPlacements,
  );
  const placementRanges = (opts.legacyPlacements ?? [])
    .map((placement) => normalizeAutoRange(placement))
    .filter((range): range is AutoEffectRange => range !== null);
  const byId = new Map<string, EdlSegment>();
  const byPosition = new Map<string, EdlSegment[]>();
  for (const base of baseSegments) {
    if (!byId.has(base.id)) byId.set(base.id, base);
    const key = `${base.timelineStartFrame}|${base.takeId}`;
    const queue = byPosition.get(key) ?? [];
    queue.push(base);
    byPosition.set(key, queue);
  }
  const consumed = new Set<EdlSegment>();
  const matchBase = (current: EdlSegment): EdlSegment | undefined => {
    const idMatch = byId.get(current.id);
    if (idMatch && !consumed.has(idMatch)) {
      consumed.add(idMatch);
      return idMatch;
    }
    const queue = byPosition.get(
      `${current.timelineStartFrame}|${current.takeId}`,
    );
    while (queue && queue.length > 0) {
      const candidate = queue.shift() as EdlSegment;
      if (!consumed.has(candidate)) {
        consumed.add(candidate);
        return candidate;
      }
    }
    // Rhythm pieces / split parts: the base cut covering this
    // start. Not consumed — every piece shares the parent layer.
    return baseSegments.find(
      (base) =>
        current.timelineStartFrame >= base.timelineStartFrame &&
        current.timelineStartFrame < segmentTimelineEndFrame(base),
    );
  };
  return currentSegments.map((current, index) => {
    const base = matchBase(current);
    const next: EdlSegment = { ...current };
    // Nested manual extras copied, never aliased.
    const videoEffects = sanitizeSegmentVideoEffects(current.videoEffects);
    if (videoEffects) next.videoEffects = videoEffects;
    else delete next.videoEffects;
    const backgroundOpacity = sanitizeBackgroundOpacity(
      current.backgroundOpacity,
    );
    if (backgroundOpacity !== undefined) {
      next.backgroundOpacity = backgroundOpacity;
    } else delete next.backgroundOpacity;
    const cloneTakeId = sanitizeCloneTakeId(current.cloneTakeId);
    if (cloneTakeId) next.cloneTakeId = cloneTakeId;
    else delete next.cloneTakeId;
    if (current.personTransform) {
      next.personTransform = { ...current.personTransform };
    } else delete next.personTransform;

    const inLegacyRange = legacyRanges.some((legacy) =>
      segmentStartsInRange(current, legacy),
    );
    // Transition: stamped (or legacy-owned) -> base value;
    // manual/locked -> current (locked loses its stamp).
    const transitionAutoOwned =
      current.transitionIn?.locked !== true &&
      !opts.manualTransitionIds?.has(current.id) &&
      (isAutoStamp(current.transitionIn?.autoPresetId) ||
        (inLegacyRange && current.transitionIn !== undefined));
    if (index === 0) {
      delete next.transitionIn;
    } else if (transitionAutoOwned) {
      const baseTransition = copiedTransition(base?.transitionIn);
      if (baseTransition) {
        delete baseTransition.autoPresetId;
        next.transitionIn = baseTransition;
      } else delete next.transitionIn;
    } else if (current.transitionIn) {
      const kept = copiedTransition(current.transitionIn);
      if (kept && (kept.locked || opts.manualTransitionIds?.has(current.id))) {
        delete kept.autoPresetId;
      }
      next.transitionIn = kept;
    } else delete next.transitionIn;

    // Mask layer: stamped (or legacy-owned) -> base layer;
    // manual -> current layer, stamp already absent. Strip
    // residue also falls back: an unstamped null/absent mask
    // inside a placed range is what a scoped replace strip
    // leaves behind, not a manual choice — a manual explicit
    // none / clear reaches the base through
    // maintainAutoBaseOnManualCommit, so the base layer is
    // the value to restore (null base = manual none, kept;
    // absent base = inherit, the residue null drops).
    const baseMaskEffect = sanitizeMaskEffect(base?.maskEffect);
    const inPlacementRange = placementRanges.some((placed) =>
      segmentStartsInRange(current, placed),
    );
    const stripResidueMask =
      inPlacementRange &&
      !isAutoStamp(current.maskAutoPresetId) &&
      current.outlineOnly === undefined &&
      ((current.maskEffect === null && baseMaskEffect !== null) ||
        (current.maskEffect === undefined &&
          baseMaskEffect !== undefined &&
          baseMaskEffect !== null) ||
        (current.maskEffect === undefined &&
          sanitizeOutlineOnly(base?.outlineOnly) === true));
    const maskAutoOwned =
      !opts.manualMaskIds?.has(current.id) &&
      (isAutoStamp(current.maskAutoPresetId) ||
        stripResidueMask ||
        (inLegacyRange &&
          (current.maskEffect !== undefined ||
            current.outlineOnly !== undefined)));
    if (maskAutoOwned) {
      const baseMask = sanitizeMaskEffect(base?.maskEffect);
      if (baseMask !== undefined) {
        next.maskEffect =
          baseMask === null ? null : { ...baseMask };
      } else delete next.maskEffect;
      if (sanitizeOutlineOnly(base?.outlineOnly)) next.outlineOnly = true;
      else delete next.outlineOnly;
      delete next.maskAutoPresetId;
      if (typeof current.maskEnabled !== 'boolean') {
        if (typeof base?.maskEnabled === 'boolean') {
          next.maskEnabled = base.maskEnabled;
        } else delete next.maskEnabled;
      }
    } else {
      const maskEffect = sanitizeMaskEffect(current.maskEffect);
      if (maskEffect !== undefined) {
        next.maskEffect = maskEffect === null ? null : { ...maskEffect };
      } else delete next.maskEffect;
      if (sanitizeOutlineOnly(current.outlineOnly)) next.outlineOnly = true;
      else delete next.outlineOnly;
      delete next.maskAutoPresetId;
    }
    return next;
  });
}

/**
 * Manual work from `currentSegments` over the captured
 * `baseSegments` — the same-structure swap/None merge (use
 * `restoreAutoBaseSegments` for the swap/None start point;
 * it routes rhythm-derived structures to the base structure).
 * This is the rebase above: current structure and manual
 * fields win (including absence, unlocked transitions, mask
 * layer and
 * maskEnabled), Auto-stamped fields fall back to the base's
 * pre-Auto values. Kept under its original name for callers;
 * see `rebaseAutoBaseSegments` for the full contract.
 */
export function mergeManualOntoBase(
  baseSegments: readonly EdlSegment[],
  currentSegments: readonly EdlSegment[],
  opts: RebaseAutoBaseOptions = {},
): EdlSegment[] {
  return rebaseAutoBaseSegments(baseSegments, currentSegments, opts);
}

/**
 * The autoBase snapshot shape (mirrors Edl['autoBase'] in
 * edl.ts, structurally — no import cycle): the restore-target
 * segments plus the shuffle pace / look in effect before Auto
 * changed them. Pace/look are absent only on bases captured
 * before they were recorded; whole apply fills them in.
 */
export interface AutoBaseSnapshot {
  segments: EdlSegment[];
  shuffleFrequency?: string;
  lookId?: string;
  lookIntensity?: number;
}

/** Pace/look snapshot for a base capture / whole apply. */
export interface AutoBasePaceLook {
  shuffleFrequency?: string;
  lookId?: string;
  lookIntensity?: number;
}

function cleanPaceLook(paceLook: AutoBasePaceLook): AutoBasePaceLook {
  const out: AutoBasePaceLook = {};
  if (
    typeof paceLook.shuffleFrequency === 'string' &&
    paceLook.shuffleFrequency.length > 0
  ) {
    out.shuffleFrequency = paceLook.shuffleFrequency;
  }
  if (typeof paceLook.lookId === 'string' && paceLook.lookId.length > 0) {
    out.lookId = paceLook.lookId;
  }
  if (
    typeof paceLook.lookIntensity === 'number' &&
    Number.isFinite(paceLook.lookIntensity)
  ) {
    out.lookIntensity = Math.min(1, Math.max(0, paceLook.lookIntensity));
  }
  return out;
}

/**
 * Capture the autoBase BEFORE an apply (scoped-first taps
 * included): the pre-apply segments cleaned of Auto-owned
 * fields (stamped fields fall back to absence, legacy
 * unstamped fields inside placed ranges strip, manual fields
 * survive) plus the pace/look snapshot. Capturing after the
 * apply instead would bake the overwritten manual fields'
 * absence into the base, and Clear could never restore them.
 */
export function captureAutoBaseSnapshot(
  segments: readonly EdlSegment[],
  opts: { legacyPlacements?: readonly AutoPlacement[] } & AutoBasePaceLook = {},
): AutoBaseSnapshot {
  return {
    segments: rebaseAutoBaseSegments([], segments, {
      legacyPlacements: opts.legacyPlacements,
    }),
    ...cleanPaceLook(opts),
  };
}

/**
 * The autoBase a whole apply commits: segments = the restored
 * start point (pre-rhythm structure — the rhythm re-cut lands
 * on the live segments, never in the base). Pace/look: when no
 * whole preset was active yet (`refreshPaceLook` — a scoped
 * tap never changed pace/look, so the current values are the
 * user's own, including any manual change since the scoped
 * capture) the snapshot refreshes to current; when a whole
 * preset is already active the captured values are the restore
 * target and ride through, with any missing field filled from
 * the snapshot (old bases captured without pace/look).
 */
export function autoBaseForWholeApply(
  existingBase: AutoBaseSnapshot | undefined,
  wholeStart: EdlSegment[],
  paceLook: AutoBasePaceLook,
  opts: { refreshPaceLook?: boolean } = {},
): AutoBaseSnapshot {
  const snapshot = cleanPaceLook(paceLook);
  if (!existingBase) return { segments: wholeStart, ...snapshot };
  const pick = <K extends keyof AutoBasePaceLook>(key: K) =>
    opts.refreshPaceLook
      ? (snapshot[key] ?? existingBase[key])
      : (existingBase[key] ?? snapshot[key]);
  const shuffleFrequency = pick('shuffleFrequency');
  const lookId = pick('lookId');
  const lookIntensity = pick('lookIntensity');
  return {
    segments: wholeStart,
    ...(shuffleFrequency !== undefined ? { shuffleFrequency } : {}),
    ...(lookId !== undefined ? { lookId } : {}),
    ...(lookIntensity !== undefined ? { lookIntensity } : {}),
  };
}

/**
 * Same cut structure: same ids in the same order with the same
 * takes, timeline/source starts, durations, speeds and
 * pinned-source flags. Field-only differences (mask,
 * transition, extras) do not count. This comparison is the
 * rhythm provenance: base structure != current structure means
 * the current structure is Auto-rhythm-derived and unadopted
 * (a manual structural edit rebases the base onto it — see
 * maintainAutoBaseOnManualCommit — making them match again).
 */
export function hasSameSegmentStructure(
  a: readonly EdlSegment[],
  b: readonly EdlSegment[],
): boolean {
  if (a.length !== b.length) return false;
  return a.every((segment, index) => {
    const other = b[index];
    return (
      segment.id === other.id &&
      segment.takeId === other.takeId &&
      segment.timelineStartFrame === other.timelineStartFrame &&
      segment.sourceStartFrame === other.sourceStartFrame &&
      segment.durationFrames === other.durationFrames &&
      (segment.speed ?? 1) === (other.speed ?? 1) &&
      (segment.fixedSource === true) === (other.fixedSource === true)
    );
  });
}

export interface ManualFieldChanges {
  /** Ids whose mask layer (maskEffect/outlineOnly) changed. */
  maskIds: Set<string>;
  /** Ids whose transitionIn changed. */
  transitionIds: Set<string>;
  /** Ids whose per-cut extras changed (maskEnabled,
   *  videoEffects, backgroundOpacity, cloneTakeId,
   *  personTransform). */
  extraIds: Set<string>;
}

function fieldEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * Which segments' manual fields changed between two versions
 * of the cut, matched by id (new ids are structural, not field
 * changes, and are not reported). maskEnabled alone is an
 * extra, not mask adoption: the toggle helper deletes the
 * stamp itself, and the pair split re-stamps structurally.
 */
export function manualFieldChanges(
  prevSegments: readonly EdlSegment[],
  nextSegments: readonly EdlSegment[],
): ManualFieldChanges {
  const prevById = new Map(prevSegments.map((segment) => [segment.id, segment]));
  const maskIds = new Set<string>();
  const transitionIds = new Set<string>();
  const extraIds = new Set<string>();
  for (const segment of nextSegments) {
    const prev = prevById.get(segment.id);
    if (!prev) continue;
    if (!fieldEqual(segment.transitionIn, prev.transitionIn)) {
      transitionIds.add(segment.id);
    }
    if (
      !fieldEqual(segment.maskEffect, prev.maskEffect) ||
      (segment.outlineOnly ?? false) !== (prev.outlineOnly ?? false)
    ) {
      maskIds.add(segment.id);
    }
    if (
      (segment.maskEnabled ?? null) !== (prev.maskEnabled ?? null) ||
      !fieldEqual(segment.videoEffects, prev.videoEffects) ||
      (segment.backgroundOpacity ?? null) !==
        (prev.backgroundOpacity ?? null) ||
      (segment.cloneTakeId ?? null) !== (prev.cloneTakeId ?? null) ||
      !fieldEqual(segment.personTransform, prev.personTransform)
    ) {
      extraIds.add(segment.id);
    }
  }
  return { maskIds, transitionIds, extraIds };
}

/**
 * Delete Auto stamps from exactly the segments whose field
 * changed — manual adoption. Narrow by construction: a bulk
 * change (apply-to-all, an edit-mode re-cut stripping
 * transitions) adopts only the segments it actually changed
 * vs the previous cut, never every segment; the unchanged
 * source of an apply-to-all stays Auto's.
 */
export function unstampManualAdoptions(
  segments: readonly EdlSegment[],
  changes: Pick<ManualFieldChanges, 'maskIds' | 'transitionIds'>,
): EdlSegment[] {
  if (changes.maskIds.size === 0 && changes.transitionIds.size === 0) {
    return [...segments];
  }
  return segments.map((segment) => {
    const adoptMask = changes.maskIds.has(segment.id);
    const adoptTransition = changes.transitionIds.has(segment.id);
    if (!adoptMask && !adoptTransition) return segment;
    const next = { ...segment };
    if (adoptMask) delete next.maskAutoPresetId;
    if (adoptTransition && next.transitionIn?.autoPresetId) {
      const { autoPresetId: _stamp, ...rest } = next.transitionIn;
      next.transitionIn = rest;
    }
    return next;
  });
}

/** The base segment a current segment's manual fields belong
 *  to: same id, else the base cut starting at the same frame,
 *  else the base cut covering its start (a rhythm piece maps
 *  to its parent cut). Undefined past the base timeline. */
function baseSegmentIndexFor(
  baseSegments: readonly EdlSegment[],
  segment: EdlSegment,
): number {
  const byId = baseSegments.findIndex((base) => base.id === segment.id);
  if (byId >= 0) return byId;
  const byStart = baseSegments.findIndex(
    (base) => base.timelineStartFrame === segment.timelineStartFrame,
  );
  if (byStart >= 0) return byStart;
  return baseSegments.findIndex(
    (base) =>
      segment.timelineStartFrame >= base.timelineStartFrame &&
      segment.timelineStartFrame < segmentTimelineEndFrame(base),
  );
}

/** Copy the named manual field groups from `source` onto
 *  `target` (mutated; callers pass a copy), sanitised, stamps
 *  never carried. Absence copies as absence. */
function applyManualFieldGroups(
  target: EdlSegment,
  targetIndex: number,
  source: EdlSegment,
  groups: { mask?: boolean; transition?: boolean; extras?: boolean },
): void {
  if (groups.transition) {
    const transition = copiedTransition(source.transitionIn);
    if (transition && targetIndex > 0) {
      delete transition.autoPresetId;
      target.transitionIn = transition;
    } else delete target.transitionIn;
  }
  if (groups.mask) {
    const maskEffect = sanitizeMaskEffect(source.maskEffect);
    if (maskEffect !== undefined) {
      target.maskEffect = maskEffect === null ? null : { ...maskEffect };
    } else delete target.maskEffect;
    if (sanitizeOutlineOnly(source.outlineOnly)) target.outlineOnly = true;
    else delete target.outlineOnly;
    delete target.maskAutoPresetId;
  }
  if (groups.extras) {
    if (typeof source.maskEnabled === 'boolean') {
      target.maskEnabled = source.maskEnabled;
    } else delete target.maskEnabled;
    const videoEffects = sanitizeSegmentVideoEffects(source.videoEffects);
    if (videoEffects) target.videoEffects = videoEffects;
    else delete target.videoEffects;
    const backgroundOpacity = sanitizeBackgroundOpacity(
      source.backgroundOpacity,
    );
    if (backgroundOpacity !== undefined) {
      target.backgroundOpacity = backgroundOpacity;
    } else delete target.backgroundOpacity;
    const cloneTakeId = sanitizeCloneTakeId(source.cloneTakeId);
    if (cloneTakeId) target.cloneTakeId = cloneTakeId;
    else delete target.cloneTakeId;
    if (source.personTransform) {
      target.personTransform = { ...source.personTransform };
    } else delete target.personTransform;
  }
}

export interface MaintainAutoBaseOptions {
  /** Placement stack, passed on every maintain until a whole
   *  apply / Clear replaces it (legacy ranges strip as
   *  Auto-owned; modern stamped ranges protect manual work). */
  legacyPlacements?: readonly AutoPlacement[];
  /** Capture a base from the next cut when none exists (an
   *  Auto layer — placements or stamps — is on the cut). */
  captureIfMissing?: boolean;
}

/**
 * One non-Auto commit against the autoBase: unstamp the manual
 * adoptions (changed segments only), then maintain the base.
 * A manual STRUCTURAL edit (structure changed vs the previous
 * cut, or a transition edit on a boundary the base does not
 * have — keeping that boundary means keeping the rhythm
 * structure) adopts the current structure: the base rebases
 * onto it, stamped fields falling back to the old base,
 * legacy fields stripping. A non-structural field edit
 * overlays just the changed field groups onto the matching
 * base cut, so the pre-rhythm structure (and its restore)
 * survives a mask/extra tweak. With no base and
 * `captureIfMissing`, the base captures from the next cut
 * cleaned (legacy/stamped stripped, manual edits protected) —
 * the current cut keeps showing its legacy/stamped fields,
 * and later restores pass the placements through so they
 * still strip instead of reading as manual.
 */
export function maintainAutoBaseOnManualCommit(
  base: AutoBaseSnapshot | undefined,
  prevSegments: readonly EdlSegment[],
  nextSegments: readonly EdlSegment[],
  opts: MaintainAutoBaseOptions = {},
): { segments: EdlSegment[]; autoBase?: AutoBaseSnapshot } {
  const changes = manualFieldChanges(prevSegments, nextSegments);
  const segments = unstampManualAdoptions(nextSegments, changes);
  if (!base) {
    if (!opts.captureIfMissing || segments.length === 0) return { segments };
    return {
      segments,
      autoBase: {
        segments: rebaseAutoBaseSegments([], segments, {
          legacyPlacements: opts.legacyPlacements,
          manualMaskIds: changes.maskIds,
          manualTransitionIds: changes.transitionIds,
        }),
      },
    };
  }
  const transitionOnNewBoundary = segments.some((segment, index) => {
    if (index === 0 || !changes.transitionIds.has(segment.id)) return false;
    return !base.segments.some(
      (baseSegment) =>
        baseSegment.id === segment.id ||
        baseSegment.timelineStartFrame === segment.timelineStartFrame,
    );
  });
  if (
    !hasSameSegmentStructure(prevSegments, segments) ||
    transitionOnNewBoundary
  ) {
    return {
      segments,
      autoBase: {
        ...base,
        segments: rebaseAutoBaseSegments(base.segments, segments, {
          legacyPlacements: opts.legacyPlacements,
          manualMaskIds: changes.maskIds,
          manualTransitionIds: changes.transitionIds,
        }),
      },
    };
  }
  // Non-structural: overlay changed groups onto base copies
  // (rebase(base, base) = sanitised copies, stamps gone, first
  // transition deleted; legacy placements deliberately NOT
  // passed — the base's own manual fields are the restore
  // target, never legacy-owned).
  const baseSegments = rebaseAutoBaseSegments(base.segments, base.segments);
  for (const segment of segments) {
    const groups = {
      mask: changes.maskIds.has(segment.id),
      transition: changes.transitionIds.has(segment.id),
      extras: changes.extraIds.has(segment.id),
    };
    if (!groups.mask && !groups.transition && !groups.extras) continue;
    const targetIndex = baseSegmentIndexFor(baseSegments, segment);
    if (targetIndex < 0) continue;
    applyManualFieldGroups(baseSegments[targetIndex], targetIndex, segment, groups);
  }
  return { segments, autoBase: { ...base, segments: baseSegments } };
}

/**
 * The whole-swap / None start point from a captured base.
 * Same structure as the current cut: the manual merge (current
 * manual fields win, stamped/legacy fields fall back to the
 * base). Different structure: the current structure is
 * Auto-rhythm-derived and unadopted, so the BASE structure is
 * restored — rhythm A → None returns the pre-rhythm cut,
 * A → A re-cuts from the same base (no compounding), A → B
 * rhythms from the base. Present unstamped manual fields on
 * the current cut overlay onto their base cut (legacy-range
 * fields excluded — they are Auto-owned; absence/null never
 * overlays, since a scoped strip also produces unstamped null
 * and the base value must win there; manual clears reach the
 * base through maintainAutoBaseOnManualCommit). No base:
 * the cleaned current cut (stamped/legacy stripped).
 */
export function restoreAutoBaseSegments(
  baseSegments: readonly EdlSegment[],
  currentSegments: readonly EdlSegment[],
  opts: RebaseAutoBaseOptions = {},
): EdlSegment[] {
  if (
    baseSegments.length === 0 ||
    hasSameSegmentStructure(baseSegments, currentSegments)
  ) {
    return mergeManualOntoBase(baseSegments, currentSegments, opts);
  }
  const restored = rebaseAutoBaseSegments(baseSegments, baseSegments);
  const legacyRanges = legacyPlacementRanges(
    currentSegments,
    opts.legacyPlacements,
  );
  currentSegments.forEach((segment, index) => {
    const inLegacyRange = legacyRanges.some((legacy) =>
      segmentStartsInRange(segment, legacy),
    );
    const maskEffect = sanitizeMaskEffect(segment.maskEffect);
    const groups = {
      mask:
        !isAutoStamp(segment.maskAutoPresetId) &&
        !inLegacyRange &&
        ((maskEffect !== undefined && maskEffect !== null) ||
          sanitizeOutlineOnly(segment.outlineOnly) === true),
      transition:
        index > 0 &&
        segment.transitionIn !== undefined &&
        (segment.transitionIn.locked === true ||
          !isAutoStamp(segment.transitionIn.autoPresetId)) &&
        !(inLegacyRange && segment.transitionIn.locked !== true),
      extras:
        typeof segment.maskEnabled === 'boolean' ||
        segment.videoEffects !== undefined ||
        segment.backgroundOpacity !== undefined ||
        segment.cloneTakeId !== undefined ||
        segment.personTransform !== undefined,
    };
    if (!groups.mask && !groups.transition && !groups.extras) return;
    const targetIndex = baseSegmentIndexFor(restored, segment);
    if (targetIndex < 0) return;
    // Extras overlay only fields actually present, so an
    // absent extra on a rhythm piece cannot clear the base's.
    const target = restored[targetIndex];
    const before = { ...target };
    applyManualFieldGroups(target, targetIndex, segment, groups);
    if (groups.extras) {
      if (typeof segment.maskEnabled !== 'boolean') {
        if (typeof before.maskEnabled === 'boolean') {
          target.maskEnabled = before.maskEnabled;
        } else delete target.maskEnabled;
      }
      if (segment.videoEffects === undefined) {
        if (before.videoEffects) target.videoEffects = before.videoEffects;
        else delete target.videoEffects;
      }
      if (segment.backgroundOpacity === undefined) {
        if (before.backgroundOpacity !== undefined) {
          target.backgroundOpacity = before.backgroundOpacity;
        } else delete target.backgroundOpacity;
      }
      if (segment.cloneTakeId === undefined) {
        if (before.cloneTakeId) target.cloneTakeId = before.cloneTakeId;
        else delete target.cloneTakeId;
      }
      if (segment.personTransform === undefined) {
        if (before.personTransform) {
          target.personTransform = before.personTransform;
        } else delete target.personTransform;
      }
    }
  });
  return restored;
}

/**
 * Apply a vibe preset to segments, deterministically. Whole
 * mode (no `opts.range`) REPLACES the previous vibe: prior
 * auto-stamped fields are stripped first, every boundary
 * except the first segment's gets the preset's transition
 * combo (cycled, with durations/intensity/direction and a
 * deterministic seed), outline presets cycle their per-cut
 * pattern over every segment, and a no-pattern preset clears
 * a stamped mask layer to explicit null (no layer = inherit,
 * unstamped). Written fields are stamped
 * (`maskAutoPresetId` / `transitionIn.autoPresetId`).
 * Scoped mode (`opts.range`): only
 * in-range segments are restyled, with local pattern phase —
 * entry boundary takes transitionPattern[0], interior cycles
 * from step 1 — and outside segments return verbatim (file
 * header has the full contract). Returns the shuffle pace /
 * rhythm for the editor to apply through its normal setters
 * and commit path (undoable there), plus applied/skipped-locked
 * counts and the placement for the stack. Throws on an unknown
 * preset id — a silent no-op would read as a broken tap.
 */
export function applyAutoEffectPreset(
  segments: readonly EdlSegment[],
  // String, not just AutoEffectPresetId: the editor holds the
  // tapped card's id as a plain string and catches the unknown-
  // preset throw below.
  presetId: AutoEffectPresetId | (string & {}),
  opts: ApplyAutoEffectOptions = {},
): ApplyAutoEffectResult {
  const presetIndex = AUTO_EFFECT_PRESETS.findIndex((p) => p.id === presetId);
  if (presetIndex < 0) {
    throw new Error(`Unknown auto effect preset: ${String(presetId)}`);
  }
  const preset = AUTO_EFFECT_PRESETS[presetIndex];
  const preserve = opts.preserveOverrides === true;

  const outlineAssignment = (mode: PersonEffectMode | null) =>
    mode
      ? {
          ...PERSON_RENDER_DEFAULTS[mode],
          posterizePalette: [...PERSON_RENDER_DEFAULTS[mode].posterizePalette],
        }
      : null;

  const finish = (
    nextSegments: EdlSegment[],
    appliedCount: number,
    skippedLockedCount: number,
    placement: AutoPlacement | null,
  ): ApplyAutoEffectResult => ({
    segments: nextSegments,
    shuffleFrequency: preset.shuffleFrequency,
    lookId: 'original', // presets never grade: raw/original always
    ...(preset.rhythmModeId ? { rhythmModeId: preset.rhythmModeId } : {}),
    appliedCount,
    skippedLockedCount,
    placement: appliedCount > 0 ? placement : null,
  });

  // ---- Range-scoped apply ------------------------------------
  if (opts.range !== undefined) {
    const range = normalizeAutoRange(opts.range);
    let appliedCount = 0;
    let skippedLockedCount = 0;
    // Position within scope drives BOTH pattern phases; it
    // advances for every in-scope segment, locked or not, so a
    // skipped cut never shifts its neighbours' steps.
    let localIndex = -1;
    const nextSegments = segments.map((segment, index) => {
      const inScope =
        range !== null &&
        segment.timelineStartFrame >= range.startFrame &&
        segment.timelineStartFrame < range.endFrame;
      // Outside (or empty range): verbatim, same object — no
      // sanitising, no copy. This is what makes placements
      // stack without disturbing each other.
      if (!inScope) return segment;
      localIndex += 1;
      const local = localIndex;
      const next: EdlSegment = { ...segment };
      let wrote = false;
      let skippedLocked = false;

      // Transition: entry segment (local 0) takes the preset's
      // main step, interior cycles from step 1. The timeline's
      // first segment has no entry boundary even when it is in
      // scope — it stores no transition, and the next in-scope
      // segment still takes step 1 (phase is positional).
      const existing = sanitizeTransitionIn(segment.transitionIn);
      if (index === 0) {
        delete next.transitionIn;
      } else if (existing?.locked) {
        skippedLocked = true;
        // Locked = manual adoption: keep the boundary, drop any
        // Auto stamp so Clear cannot claim it. Copy first —
        // `next` shallow-copies the segment, not the transition.
        next.transitionIn = { ...existing };
        delete next.transitionIn.autoPresetId;
      } else if (preserve && existing) {
        // User override kept verbatim.
      } else {
        const step =
          preset.transitionPattern[local % preset.transitionPattern.length];
        const assigned: EdlSegmentTransition | undefined =
          sanitizeTransitionIn({
            kind: step.kind,
            durationFrames: step.durationFrames,
            ...(step.intensity !== undefined
              ? { intensity: step.intensity }
              : {}),
            ...(step.direction ? { direction: step.direction } : {}),
            ...(step.easing ? { easing: step.easing } : {}),
            // Deterministic from preset + range start + segment
            // start: same scoped tap re-seeds identically
            // (idempotent), a different range start re-seeds.
            seed:
              ((presetIndex + 1) * 1_000_003 +
                range.startFrame * 9_176 +
                Math.floor(segment.timelineStartFrame) * 137) %
              2_147_483_647,
          });
        if (assigned) {
          assigned.autoPresetId = preset.id; // provenance stamp
          next.transitionIn = assigned;
          wrote = true;
        } else delete next.transitionIn;
      }

      // Outline layer: only an outline-pattern preset writes it
      // (maskEffect only — outlineOnly cleared so the effect
      // renders over the resolved plate; stamped for replace).
      // No pattern = the layer rides through verbatim, so a
      // transition-only placement stacks over an earlier outline
      // placement (field merge). maskEnabled:false is a LOCKED
      // mask override in scoped mode (whole mode differs — file
      // header): layer kept verbatim, counted as skipped-locked.
      if (preset.outlinePattern) {
        const hasMaskOverride =
          sanitizeMaskEffect(segment.maskEffect) !== undefined ||
          sanitizeOutlineOnly(segment.outlineOnly) !== undefined;
        if (segment.maskEnabled === false) {
          skippedLocked = true;
        } else if (preserve && hasMaskOverride) {
          // User override kept verbatim.
        } else {
          const mode =
            preset.outlinePattern[local % preset.outlinePattern.length];
          next.maskEffect = outlineAssignment(mode);
          delete next.outlineOnly;
          next.maskAutoPresetId = preset.id;
          wrote = true;
        }
      }

      if (wrote) appliedCount += 1;
      if (skippedLocked) skippedLockedCount += 1;
      return next;
    });
    return finish(
      nextSegments,
      appliedCount,
      skippedLockedCount,
      range ? { presetId: preset.id, ...range } : null,
    );
  }

  // ---- Whole-timeline apply (replace semantics) --------------
  // Strip the previous vibe's auto-stamped fields first, so
  // A → B never stacks: B's transitions/mask layer replace
  // A's, and a no-pattern B clears A's outline instead of
  // leaving it. Manual fields and locked transitions survive
  // the strip (preserveOverrides then keeps the manual ones).
  // Which cuts carried a STAMPED mask layer before the strip:
  // a no-pattern preset clears exactly those to explicit null
  // (below); a cut that had no layer at all stays inheriting.
  const stampedMaskIndices = new Set<number>();
  segments.forEach((segment, index) => {
    if (isAutoStamp(segment.maskAutoPresetId)) stampedMaskIndices.add(index);
  });
  const baseSegments = stripAutoPresetFieldsInternal(
    segments,
    undefined,
    false,
  );
  let appliedCount = 0;
  let skippedLockedCount = 0;
  const nextSegments = baseSegments.map((segment, index) => {
    const next: EdlSegment = { ...segment };
    let wrote = false;

    // Transitions: every cut except the first. Locked always
    // respected; preserveOverrides keeps any existing boundary.
    const existing = sanitizeTransitionIn(segment.transitionIn);
    if (index === 0) {
      delete next.transitionIn;
    } else if (existing?.locked || (preserve && existing)) {
      next.transitionIn = existing;
      // Locked = manual adoption: the boundary is the user's
      // now, so an Auto stamp on it must not survive Clear.
      if (existing?.locked) {
        delete next.transitionIn.autoPresetId;
        skippedLockedCount += 1;
      }
    } else {
      const step =
        preset.transitionPattern[(index - 1) % preset.transitionPattern.length];
      const assigned: EdlSegmentTransition | undefined = sanitizeTransitionIn({
        kind: step.kind,
        durationFrames: step.durationFrames,
        ...(step.intensity !== undefined ? { intensity: step.intensity } : {}),
        ...(step.direction ? { direction: step.direction } : {}),
        ...(step.easing ? { easing: step.easing } : {}),
        // Deterministic per preset + boundary: noise-bearing
        // kinds vary cut to cut, identically on every apply.
        seed: (presetIndex + 1) * 10_000 + index * 137,
      });
      if (assigned) {
        assigned.autoPresetId = preset.id; // provenance stamp
        next.transitionIn = assigned;
        wrote = true;
      } else delete next.transitionIn;
    }

    // Per-cut outline pattern (some presets): cycle by segment
    // index, first cut included. A mode is that effect over the
    // resolved plate; a null step is explicit none over that
    // same plate (plate kept, take effect suppressed). Either
    // way only maskEffect is written — outlineOnly is deleted,
    // never stamped — and the layer is stamped with this
    // preset. preserveOverrides keeps a MANUAL mask override
    // (the strip above already removed any auto-stamped layer),
    // and a no-pattern preset preserves a manual layer too:
    // it clears only stamped layers, so Smooth/Raw over a
    // hand-picked outline keeps the outline, while Hype →
    // Smooth still clears Hype's stamped outline.
    const existingMaskEffect = sanitizeMaskEffect(segment.maskEffect);
    const existingOutlineOnly = sanitizeOutlineOnly(segment.outlineOnly);
    const hasMaskOverride =
      existingMaskEffect !== undefined || existingOutlineOnly !== undefined;
    if (preset.outlinePattern && !(preserve && hasMaskOverride)) {
      const mode = preset.outlinePattern[index % preset.outlinePattern.length];
      next.maskEffect = outlineAssignment(mode);
      delete next.outlineOnly;
      next.maskAutoPresetId = preset.id;
      wrote = true;
      // The pattern is the point of the tap: a cut previously
      // suppressed with maskEnabled:false would silently hide
      // every assigned outline (request builder suppresses all),
      // so assigning the pattern lifts the suppression — same
      // rule as the Mask tab's withOutline. Preserved overrides
      // (branch above not taken) keep their suppression. NOTE:
      // scoped mode deliberately does NOT lift it — there
      // maskEnabled:false is a locked mask override.
      if (next.maskEnabled === false) delete next.maskEnabled;
    } else if (hasMaskOverride && (preserve || !preset.outlinePattern)) {
      // Preserved manual override: normalise the stored fields
      // so junk never rides through an apply; no auto stamp —
      // this layer is the user's, and strip must keep it.
      if (existingMaskEffect !== undefined) next.maskEffect = existingMaskEffect;
      else delete next.maskEffect;
      if (existingOutlineOnly) next.outlineOnly = true;
      else delete next.outlineOnly;
      delete next.maskAutoPresetId;
    } else if (stampedMaskIndices.has(index)) {
      // No pattern, and a stamped layer existed before the
      // strip: clear to explicit null (chosen plate stays,
      // take effect suppressed rather than re-inherited),
      // outlineOnly deleted, stamped as this preset's write.
      // Hype → Smooth/Raw lands here.
      next.maskEffect = null;
      delete next.outlineOnly;
      next.maskAutoPresetId = preset.id;
      wrote = true;
    } else {
      // No pattern and no layer ever existed on this cut:
      // leave it ABSENT and unstamped — inherit the take's
      // effect. Stamping explicit null here would suppress
      // the take effect on every cut of a Smooth/Raw whole
      // apply over a raw cut, which the tap never asked for.
      delete next.maskEffect;
      delete next.outlineOnly;
      delete next.maskAutoPresetId;
    }

    // Plate opacity override + clone source are the user's
    // per-cut choices: presets never write them, but junk must
    // not ride through an apply either.
    const backgroundOpacity = sanitizeBackgroundOpacity(segment.backgroundOpacity);
    if (backgroundOpacity !== undefined) next.backgroundOpacity = backgroundOpacity;
    else delete next.backgroundOpacity;
    const cloneTakeId = sanitizeCloneTakeId(segment.cloneTakeId);
    if (cloneTakeId) next.cloneTakeId = cloneTakeId;
    else delete next.cloneTakeId;

    if (wrote) appliedCount += 1;
    return next;
  });

  return finish(
    nextSegments,
    appliedCount,
    skippedLockedCount,
    placementForScope(preset.id, segments),
  );
}
