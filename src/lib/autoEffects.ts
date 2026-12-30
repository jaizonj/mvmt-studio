import {
  sanitizeBackgroundOpacity,
  sanitizeCloneTakeId,
  sanitizeMaskEffect,
  sanitizeOutlineOnly,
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
 * per-cut outline mask-effect pattern over the original room.
 * The 'inset-flash' preset's pattern also cycles non-outline
 * person modes (duotone) — any per-cut maskEffect renders over
 * the exact original plate either way (backgrounds.ts).
 *
 * Deterministic by construction: patterns cycle by segment
 * index, transition seeds derive from preset + index, and there
 * is no randomness or clock anywhere — applying the same preset
 * to the same segments always returns the same result, so
 * preview, export and undo (the editor's existing commit /
 * history path) all agree. Segment timing, source ranges, take
 * assignment and sync are never touched: this only writes
 * `transitionIn`, `maskEffect` and `outlineOnly` on copies of
 * the segments, and RETURNS the shuffle/rhythm choices
 * for the editor to apply through its normal setters.
 *
 * Overrides: a boundary whose transitionIn is `locked` is never
 * overwritten. With `opts.preserveOverrides`, any existing
 * transitionIn and any existing per-cut mask override
 * (maskEffect / outlineOnly present) are also kept as-is.
 * Presets without an outline pattern leave mask fields alone.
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
 * turned off; in WHOLE mode the historical behaviour stands
 * (assigning an outline pattern lifts the suppression so the
 * tapped vibe actually shows). A preset without an
 * outlinePattern never writes the mask layer in scoped mode,
 * which is what lets a transition-only preset stack over an
 * earlier outline placement. Presets never carry a Look:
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
   * included): a mode assigns that outline effect over the
   * original room (maskEffect + outlineOnly), null is a clean
   * original-room cut (explicit none + outlineOnly). Absent =
   * the preset leaves mask fields untouched.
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
   * Keep the user's existing per-cut choices: any existing
   * transitionIn and any existing maskEffect/outlineOnly
   * override survive; the preset fills only untouched cuts.
   * Locked transitions are kept either way.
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

/**
 * Apply a vibe preset to segments, deterministically. Whole
 * mode (no `opts.range`): every boundary except the first
 * segment's gets the preset's transition combo (cycled, with
 * durations/intensity/direction and a deterministic seed);
 * outline presets also cycle their per-cut outline pattern
 * over every segment. Scoped mode (`opts.range`): only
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
        skippedLocked = true; // kept verbatim via the shallow copy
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
          next.transitionIn = assigned;
          wrote = true;
        } else delete next.transitionIn;
      }

      // Outline layer: only an outline-pattern preset writes it.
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
          next.outlineOnly = true;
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

  // ---- Whole-timeline apply (historical behaviour) -----------
  let appliedCount = 0;
  let skippedLockedCount = 0;
  const nextSegments = segments.map((segment, index) => {
    const next: EdlSegment = { ...segment };
    let wrote = false;

    // Transitions: every cut except the first. Locked always
    // respected; preserveOverrides keeps any existing boundary.
    const existing = sanitizeTransitionIn(segment.transitionIn);
    if (index === 0) {
      delete next.transitionIn;
    } else if (existing?.locked || (preserve && existing)) {
      next.transitionIn = existing;
      if (existing?.locked) skippedLockedCount += 1;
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
        next.transitionIn = assigned;
        wrote = true;
      } else delete next.transitionIn;
    }

    // Per-cut outline pattern (some presets): cycle by segment
    // index, first cut included. A mode is that effect over the
    // original room; null is a clean original-room cut.
    // preserveOverrides keeps an existing mask override.
    const existingMaskEffect = sanitizeMaskEffect(segment.maskEffect);
    const existingOutlineOnly = sanitizeOutlineOnly(segment.outlineOnly);
    const hasMaskOverride =
      existingMaskEffect !== undefined || existingOutlineOnly !== undefined;
    if (preset.outlinePattern && !(preserve && hasMaskOverride)) {
      const mode = preset.outlinePattern[index % preset.outlinePattern.length];
      next.maskEffect = outlineAssignment(mode);
      next.outlineOnly = true;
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
    } else {
      // No pattern (or preserved override): normalise the stored
      // fields so junk never rides through an apply.
      if (existingMaskEffect !== undefined) next.maskEffect = existingMaskEffect;
      else delete next.maskEffect;
      if (existingOutlineOnly) next.outlineOnly = true;
      else delete next.outlineOnly;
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
