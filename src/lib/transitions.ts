/**
 * Professional Cinematic Transition Engine — catalog + pure resolution logic.
 *
 * Spec: docs/TRANSITION-ENGINE.md. This module is deliberately dependency-free
 * (no React, no EDL, no native bridge) so the catalog, sanitisation,
 * progress maths, handle clamping and background-mode resolution can be
 * unit-tested in plain Node and shared by the editor UI, `edl.ts` and the
 * composition-request builder without import cycles.
 *
 * STATUS (audited 2026-12-29 against the Swift sources): all
 * 74 catalog ids are 'shipped'. The first 34 (core 15 +
 * occlusion / location jump-cut + flash-burst / split-wipe in
 * Transitions.swift, creative 15 in TransitionCreative.swift)
 * were audited 2026-12-26. The 20 creative kinds appended
 * 2026-12-26 (CREATIVE_TRANSITION_IDS: outline-flash …
 * echo-step-print) flipped designed → shipped 2026-12-29:
 * kernels exist in TransitionCreative.swift, routes exist in
 * Transitions.swift (`transitionInStyleKind` →
 * `MvmtTransitionKind.gpuKind` → `MvmtTransitionRenderer.blend`),
 * and each entry's `nativeParams` now lists exactly the param
 * keys its kernel reads (verified against the Swift `param(` /
 * `paramBool(` / `params[…]` / `namedColor` reads; travel
 * `direction` rides the universal descriptor field the builder
 * shadows from the catalog param). Masked creative kinds read
 * the staged person masks when present and degrade to a
 * whole-frame version of the same effect without one — never
 * a hole, never their `fallbackId` (that stays the
 * kernel-unavailable degradation). The 20 expansion kinds
 * appended 2026-12-29 (EXPANSION_TRANSITION_IDS: clock-wipe …
 * gradient-blur-wipe) are likewise 'shipped'. Their kernels
 * read ONLY the generic keys count / spread / softness /
 * direction (per-kind meaning, clamp range and default in
 * each kernel's doc comment in TransitionCreative.swift —
 * e.g. clock-wipe count = dial ticks), plus universal
 * descriptor intensity; catalog params + `nativeParams` for
 * those 20 are exactly that subset (heart-wipe / star-wipe
 * have no direction; diagonal-slide / roll / door-split /
 * fisheye-warp / cube-fold / gradient-blur-wipe have no
 * count). Travel direction (left/right/up/down) rides the
 * universal descriptor field the builder shadows from the
 * catalog param; the non-travel direction enums
 * (clock-wipe clockwise/counter, blinds + tv-off
 * horizontal/vertical, confetti-burst center + travel) reach
 * the kernel verbatim via `transitionInParamsJson`.
 * heart-wipe / star-wipe rims also read a `hue` name via
 * `namedColor` with pink / gold defaults — no catalog param
 * (generic contract only); universal `colorHex` tints them.
 *
 * Plain dip / cross-dissolve keep the legacy opacity ramps (linear,
 * byte-identical); non-default dip colour/hold, dissolve gamma, an
 * explicit easing or a `colorHex` routes them onto the GPU kernel
 * instead (builder `legacyNeedsGpuParams`).
 *
 * `kernelStatus: 'shipped'` therefore means exactly: kernel exists,
 * builder routes it, and the defining effect renders — never a
 * silent fallback to another kind. It does NOT claim every catalog
 * param is wired: `nativeParams` lists the param keys the Swift
 * kernel actually reads (via `transitionInParamsJson`); any catalog
 * param NOT listed there is inert (defaults-only, no UI control may
 * expose it). Conditional kinds carry a `renderNote` the picker
 * shows (masked kinds need a person; approximations say so).
 * A future `'designed'` entry must be badged PREVIEW in the picker
 * with its `fallbackId` disclosed — never offered as if it renders.
 * On-device parity QA (spec §11) is still Jaizon's verdict; shipped
 * here is a code audit, not a device claim.
 *
 * Invariants (spec §2):
 * - A transition lives on the boundary INTO a segment (`transitionIn`),
 *   centred on that boundary, half its width on each side. It never changes
 *   total timeline length, segment starts, or song sync.
 * - Progress is a pure function of integer timeline frame — never wall
 *   clock, never accumulated state — so preview, export, scrubbing and
 *   seeking into the middle of a window all agree frame-for-frame.
 * - Masked ("green screen") clips are composited per clip FIRST
 *   (person mask + background), and transitions blend the composited
 *   frames — except in the explicit background modes below, which say
 *   exactly which layer transitions and which stays put.
 */

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

/** The 18 classic transitions. `dip` covers dip-to-black and dip-to-white
 *  via its `color` param; legacy stored `dip` maps onto it unchanged. */
export type ClassicTransitionId =
  | 'cross-dissolve'
  | 'dip'
  | 'whip-pan'
  | 'zoom-blur'
  | 'spin'
  | 'slide'
  | 'push'
  | 'wipe'
  | 'iris'
  | 'glitch'
  | 'rgb-split'
  | 'film-burn'
  | 'light-leak'
  | 'morph-warp'
  | 'kaleidoscope'
  | 'pixelate'
  | 'swirl'
  | 'page-curl'
  // Creative batch 2026-12-26 (shipped — see header).
  | 'photo-polaroid'
  | 'photo-stamp'
  | 'photo-stack'
  | 'torn-paper'
  | 'sticker-peel'
  // Expansion batch 2026-12-29 (shipped — see header).
  | 'clock-wipe'
  | 'blinds'
  | 'checkerboard'
  | 'heart-wipe'
  | 'star-wipe'
  | 'diagonal-slide'
  | 'door-split'
  | 'cube-fold'
  | 'gradient-blur-wipe';

/** The 12 original music-native transitions + 2 reference-video
 *  entries (2026-12-26, designed — see header). */
export type MusicTransitionId =
  | 'beat-drop-zoom'
  | 'bass-shake'
  | 'lyric-swipe'
  | 'strobe-cut'
  | 'vinyl-spin'
  | 'tape-rewind'
  | 'neon-trail'
  | 'mirror-flip'
  | 'prism-split'
  | 'echo-ghost'
  | 'tempo-ramp'
  | 'shutter'
  | 'flash-burst'
  | 'split-wipe'
  // Creative batch 2026-12-26 (shipped — see header).
  | 'scribble-wipe'
  | 'inset-zoom'
  | 'chalk-sketch'
  | 'ink-splash'
  | 'halftone-dissolve'
  | 'mirror-shard'
  | 'film-strip'
  // Expansion batch 2026-12-29 (shipped — see header).
  | 'stretch-squeeze'
  | 'roll'
  | 'bounce-drop'
  | 'swing'
  | 'zoom-rotate'
  | 'tv-off'
  | 'confetti-burst'
  | 'bokeh-dissolve'
  | 'smoke-dissolve'
  | 'ripple'
  | 'fisheye-warp';

/** Transitions that only exist because of person masking. */
export type MaskedTransitionId =
  | 'occlusion-wipe'
  | 'location-jump-cut'
  // Creative batch 2026-12-26 (shipped — see header). These
  // read the person mask on either side; without a person they
  // degrade to a whole-frame version of the same effect, never
  // a black frame.
  | 'outline-flash'
  | 'hearts-burst'
  | 'freeze-ghost'
  | 'clone-split'
  | 'silhouette'
  | 'neon-trace'
  | 'spray-stencil'
  | 'echo-step-print';

/**
 * The 20 creative kinds added 2026-12-26, in catalog order.
 * 'designed' on arrival; flipped to 'shipped' 2026-12-29 once
 * their TransitionCreative.swift kernels + builder routes were
 * audited and `nativeParams` populated (header). Auto vibe
 * presets (autoEffects.ts) assign them in combos; the
 * feature-scored Auto picker (transitionAuto.ts) is
 * shipped-only, so they are scorer-eligible now too.
 */
export const CREATIVE_TRANSITION_IDS: readonly TransitionId[] = [
  'outline-flash', 'hearts-burst', 'freeze-ghost', 'scribble-wipe',
  'clone-split', 'inset-zoom', 'silhouette', 'photo-polaroid',
  'photo-stamp', 'photo-stack', 'torn-paper', 'sticker-peel',
  'chalk-sketch', 'ink-splash', 'halftone-dissolve', 'neon-trace',
  'mirror-shard', 'film-strip', 'spray-stencil', 'echo-step-print',
];

/**
 * The 20 expansion kinds added 2026-12-29, in catalog order.
 * All 'shipped' (header); catalog params + `nativeParams` on
 * each entry are exactly the generic count / spread /
 * softness / direction subset its kernel reads.
 */
export const EXPANSION_TRANSITION_IDS: readonly TransitionId[] = [
  'clock-wipe', 'blinds', 'checkerboard', 'heart-wipe',
  'star-wipe', 'diagonal-slide', 'stretch-squeeze', 'roll',
  'bounce-drop', 'swing', 'door-split', 'zoom-rotate', 'tv-off',
  'confetti-burst', 'bokeh-dissolve', 'smoke-dissolve', 'ripple',
  'fisheye-warp', 'cube-fold', 'gradient-blur-wipe',
];

export type TransitionId = ClassicTransitionId | MusicTransitionId | MaskedTransitionId;

export type TransitionFamily = 'classic' | 'music' | 'masked';

/** Stored kinds from Edit Modes Stage 3, still valid in persisted EDLs. */
export type LegacyTransitionKind = 'dip' | 'crossfade';

/** Legacy kind → catalog id. `dip` is already a catalog id (black default). */
export const LEGACY_TRANSITION_ALIASES: Record<LegacyTransitionKind, TransitionId> = {
  dip: 'dip',
  crossfade: 'cross-dissolve',
};

// ---------------------------------------------------------------------------
// Background ("green screen") modes — spec §6
// ---------------------------------------------------------------------------

/**
 * What happens to the person-mask background across a transition.
 *
 * - `with-clip` (default): each clip is fully composited first
 *   (background + masked person), then the transition blends the two
 *   finished frames. The background transitions exactly like footage.
 * - `continuity`: both sides share ONE background (same identity), rendered
 *   once on a continuous timeline phase; only the person layers transition
 *   over it. The location holds still while the performer changes —
 *   no background restart, drift jump or double-exposure of the room.
 * - `person-only`: the incoming background is already in place from the
 *   start of the window; only the person transitions over it.
 * - `background-only`: the person hard-cuts at the boundary; only the
 *   background transitions behind them.
 * - `background-cut`: the person transitions (or holds) while the
 *   background hard-switches exactly on the boundary frame — the
 *   location jump-cut. `location-jump-cut` is this mode as a transition.
 */
export type TransitionBackgroundMode =
  | 'with-clip'
  | 'continuity'
  | 'person-only'
  | 'background-only'
  | 'background-cut';

export const TRANSITION_BACKGROUND_MODES: readonly TransitionBackgroundMode[] = [
  'with-clip',
  'continuity',
  'person-only',
  'background-only',
  'background-cut',
];

/** Modes that need a person mask on at least one side to mean anything. */
const MASKED_BACKGROUND_MODES: readonly TransitionBackgroundMode[] = [
  'continuity',
  'person-only',
  'background-only',
  'background-cut',
];

// ---------------------------------------------------------------------------
// Parameters
// ---------------------------------------------------------------------------

export type TransitionParamValue = number | string | boolean;

export interface TransitionParamSpec {
  key: string;
  label: string;
  kind: 'number' | 'enum' | 'boolean';
  /** Number params: legal range + slider step. Values clamp, never throw. */
  min?: number;
  max?: number;
  step?: number;
  /** Enum params: legal values; anything else falls back to `default`. */
  options?: readonly string[];
  default: TransitionParamValue;
  /** Show in the picker's first row (max ~3 per transition, spec §10). */
  primary?: boolean;
}

export type TransitionParams = Record<string, TransitionParamValue>;

const num = (
  key: string,
  label: string,
  min: number,
  max: number,
  def: number,
  step = 0.01,
  primary = false,
): TransitionParamSpec => ({ key, label, kind: 'number', min, max, step, default: def, primary });

const enm = (
  key: string,
  label: string,
  options: readonly string[],
  def: string,
  primary = false,
): TransitionParamSpec => ({ key, label, kind: 'enum', options, default: def, primary });

const bool = (key: string, label: string, def: boolean): TransitionParamSpec => ({
  key,
  label,
  kind: 'boolean',
  default: def,
});

const DIRECTIONS = ['left', 'right', 'up', 'down'] as const;
const direction = (def: string = 'left'): TransitionParamSpec =>
  enm('direction', 'Direction', DIRECTIONS, def, true);
const intensity = (def = 0.6): TransitionParamSpec => num('intensity', 'Intensity', 0, 1, def, 0.01, true);
const softness = (def = 0.15): TransitionParamSpec => num('softness', 'Softness', 0, 1, def);
// Expansion-batch generic contract (2026-12-29 kernels in
// TransitionCreative.swift): every kernel reads some subset of
// count / spread / softness / direction — no per-kind key names.
// Labels and count ranges/defaults below are per kind, taken
// from each kernel's clamp + `param(..., default:)` read, so the
// catalog default is the kernel default. `intensity` is NOT a
// catalog param for these kinds: it rides the universal
// descriptor field (bell envelope + explicit reads).
const count = (label: string, min: number, max: number, def: number, step = 1): TransitionParamSpec =>
  num('count', label, min, max, def, step, true);
const spread = (label: string, def: number): TransitionParamSpec =>
  num('spread', label, 0, 1, def, 0.01, true);
const softnessAs = (label: string, def: number, primary = false): TransitionParamSpec =>
  num('softness', label, 0, 1, def, 0.01, primary);

// ---------------------------------------------------------------------------
// Catalog entry
// ---------------------------------------------------------------------------

export type TransitionEasing = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'snap';

/**
 * Which source handles the kernel consumes. A centred window needs the
 * outgoing clip's post-roll and the incoming clip's pre-roll (spec §4);
 * `none` kernels (dip, strobe, location jump) work on the frames already
 * inside the segments and never degrade for lack of handles.
 */
export type TransitionHandleNeed = 'both' | 'out' | 'in' | 'none';

export type TransitionMaskNeed = 'none' | 'either' | 'both' | 'incoming' | 'outgoing';

/** Rough GPU cost class, for the preview quality tier (spec §8). */
export type TransitionGpuTier = 'blend' | 'affine' | 'warp' | 'multi-sample' | 'mask';

export interface TransitionCatalogEntry {
  id: TransitionId;
  name: string;
  family: TransitionFamily;
  /** One-line character note for the picker. */
  blurb: string;
  /** Native kernel family that renders this id (spec §8). */
  kernel: string;
  /** 'shipped' = Swift kernel exists + builder routes it + defining
   *  effect renders (see header). 'designed' = spec only; picker
   *  must badge it PREVIEW and disclose `fallbackId`. */
  kernelStatus: 'shipped' | 'designed';
  /** Catalog param keys the Swift kernel actually reads. Params not
   *  listed are INERT — defaults-only, never expose a control for
   *  them. Universal controls (duration, intensity, direction,
   *  easing, seed, focal, motionBlur, colorHex) ride descriptor
   *  fields, not this list, except where a catalog param of the
   *  same name is the one consumed. */
  nativeParams: readonly string[];
  /** Picker disclosure for conditional / approximate rendering
   *  (needs a person mask, visual-only, no optical flow…). */
  renderNote?: string;
  gpuTier: TransitionGpuTier;
  /** Durations are FULL window width in EDL frames (30fps grid). */
  defaultDurationFrames: number;
  minDurationFrames: number;
  maxDurationFrames: number;
  easing: TransitionEasing;
  handleNeed: TransitionHandleNeed;
  maskNeed: TransitionMaskNeed;
  /** Background modes this transition can honour; others resolve to
   *  `with-clip` (see `resolveBackgroundMode`). */
  backgroundModes: readonly TransitionBackgroundMode[];
  defaultBackgroundMode: TransitionBackgroundMode;
  /** Effect peaks exactly on the boundary frame (dip, whip, beat drop) —
   *  the cut/beat stays legible at the centre of the window. */
  peaksAtBoundary: boolean;
  /** Deterministic fallback when a prerequisite is missing (no mask,
   *  no handles, kernel unavailable). Never a silent hard cut. */
  fallbackId: TransitionId;
  params: readonly TransitionParamSpec[];
}

const ALL_BG_MODES = TRANSITION_BACKGROUND_MODES;
/** Full-frame warps read wrong applied to a person layer alone; they may
 *  still run over a continuous background as a whole-frame effect. */
const FRAME_BG_MODES: readonly TransitionBackgroundMode[] = ['with-clip', 'continuity'];

type EntryInit = Omit<
  TransitionCatalogEntry,
  'kernelStatus' | 'backgroundModes' | 'defaultBackgroundMode'
> &
  Partial<Pick<TransitionCatalogEntry, 'kernelStatus' | 'backgroundModes' | 'defaultBackgroundMode'>>;

const entry = (init: EntryInit): TransitionCatalogEntry => ({
  // Audited 2026-12-29: all 74 catalog ids have a routed Swift
  // kernel (header). A new entry without one MUST pass
  // kernelStatus: 'designed' explicitly and list
  // `nativeParams: []` until its kernel + route are audited.
  kernelStatus: 'shipped',
  backgroundModes: ALL_BG_MODES,
  defaultBackgroundMode: 'with-clip',
  ...init,
});

// ---------------------------------------------------------------------------
// The catalog: 18 classic + 14 music-native + 2 masked-native,
// then the 20 creative entries (2026-12-26) and the 20
// expansion entries (2026-12-29) — 74 total, all shipped
// ---------------------------------------------------------------------------

export const TRANSITION_CATALOG: readonly TransitionCatalogEntry[] = [
  // ---- Classic -----------------------------------------------------------
  entry({
    id: 'cross-dissolve', name: 'Cross Dissolve', family: 'classic',
    nativeParams: ['gamma'],
    blurb: 'One shot melts into the next.',
    kernel: 'blend', kernelStatus: 'shipped', gpuTier: 'blend',
    defaultDurationFrames: 15, minDurationFrames: 4, maxDurationFrames: 90,
    // Legacy ramp is linear; explicit easing / gamma != 1 routes GPU.
    easing: 'linear', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: false, fallbackId: 'dip',
    params: [num('gamma', 'Blend curve', 0.5, 2, 1, 0.05, true)],
  }),
  entry({
    id: 'dip', name: 'Dip', family: 'classic',
    nativeParams: ['color', 'hold'],
    blurb: 'Fade through black — or white — and back.',
    kernel: 'blend', kernelStatus: 'shipped', gpuTier: 'blend',
    defaultDurationFrames: 12, minDurationFrames: 4, maxDurationFrames: 60,
    // Legacy ramp is linear; colour/hold/explicit easing routes GPU.
    easing: 'linear', handleNeed: 'none', maskNeed: 'none',
    peaksAtBoundary: true, fallbackId: 'cross-dissolve',
    params: [
      enm('color', 'Through', ['black', 'white'], 'black', true),
      num('hold', 'Hold at colour', 0, 0.6, 0, 0.01, true),
    ],
  }),
  entry({
    id: 'whip-pan', name: 'Whip Pan', family: 'classic',
    nativeParams: ['direction', 'blur', 'overshoot'],
    blurb: 'The camera whips sideways into the next shot.',
    kernel: 'affine-blur', gpuTier: 'multi-sample',
    defaultDurationFrames: 9, minDurationFrames: 4, maxDurationFrames: 24,
    easing: 'snap', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: true, fallbackId: 'slide',
    params: [direction(), num('blur', 'Motion blur', 0, 1, 0.8, 0.01, true), num('overshoot', 'Overshoot', 0, 0.3, 0.06)],
  }),
  entry({
    id: 'zoom-blur', name: 'Zoom Blur', family: 'classic',
    nativeParams: ['direction', 'zoom', 'blur'],
    blurb: 'Punch in through a radial blur, land on the next shot.',
    kernel: 'affine-blur', gpuTier: 'multi-sample',
    defaultDurationFrames: 12, minDurationFrames: 4, maxDurationFrames: 30,
    easing: 'snap', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: true, fallbackId: 'cross-dissolve',
    params: [
      enm('direction', 'Direction', ['in', 'out'], 'in', true),
      num('zoom', 'Zoom amount', 1.1, 3, 1.8, 0.05, true),
      num('blur', 'Radial blur', 0, 1, 0.7),
    ],
  }),
  entry({
    id: 'spin', name: 'Spin', family: 'classic',
    nativeParams: ['direction', 'turns', 'blur'],
    blurb: 'The frame rotates through a blur into the next take.',
    kernel: 'affine-blur', gpuTier: 'multi-sample',
    defaultDurationFrames: 12, minDurationFrames: 6, maxDurationFrames: 36,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: true, fallbackId: 'cross-dissolve',
    params: [
      enm('direction', 'Direction', ['clockwise', 'counter'], 'clockwise', true),
      num('turns', 'Turns', 0.25, 2, 0.5, 0.25, true),
      num('blur', 'Motion blur', 0, 1, 0.6),
    ],
  }),
  entry({
    id: 'slide', name: 'Slide', family: 'classic',
    nativeParams: ['direction', 'parallax', 'softness'],
    blurb: 'The next shot slides over the last, like a card.',
    kernel: 'affine', gpuTier: 'affine',
    defaultDurationFrames: 12, minDurationFrames: 4, maxDurationFrames: 45,
    easing: 'ease-in-out', handleNeed: 'in', maskNeed: 'none',
    peaksAtBoundary: false, fallbackId: 'push',
    params: [direction(), num('parallax', 'Parallax', 0, 0.5, 0.15, 0.01, true), softness(0.05)],
  }),
  entry({
    id: 'push', name: 'Push', family: 'classic',
    nativeParams: ['direction', 'gap'],
    blurb: 'The next shot shoves the last one off screen.',
    kernel: 'affine', gpuTier: 'affine',
    defaultDurationFrames: 12, minDurationFrames: 4, maxDurationFrames: 45,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: false, fallbackId: 'slide',
    params: [direction(), num('gap', 'Gap', 0, 0.1, 0, 0.005, true)],
  }),
  entry({
    id: 'wipe', name: 'Wipe', family: 'classic',
    nativeParams: ['direction', 'angle', 'softness', 'border'],
    blurb: 'A clean edge sweeps the new shot across.',
    kernel: 'mask-wipe', gpuTier: 'blend',
    defaultDurationFrames: 15, minDurationFrames: 4, maxDurationFrames: 60,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: false, fallbackId: 'cross-dissolve',
    params: [
      direction(),
      num('angle', 'Angle', -45, 45, 0, 1, true),
      softness(0.08),
      num('border', 'Edge line', 0, 0.05, 0, 0.002),
    ],
  }),
  entry({
    id: 'iris', name: 'Iris', family: 'classic',
    nativeParams: ['shape', 'softness', 'invert'],
    blurb: 'The next shot opens from the centre, old-Hollywood style.',
    kernel: 'mask-wipe', gpuTier: 'blend',
    defaultDurationFrames: 18, minDurationFrames: 6, maxDurationFrames: 60,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: false, fallbackId: 'wipe',
    params: [
      enm('shape', 'Shape', ['circle', 'diamond', 'rectangle'], 'circle', true),
      softness(0.1),
      bool('invert', 'Close instead of open', false),
    ],
  }),
  entry({
    id: 'glitch', name: 'Glitch', family: 'classic',
    nativeParams: ['intensity', 'slices', 'rgbOffset'],
    blurb: 'Signal breaks up, slices jump, the next shot locks in.',
    kernel: 'slice-displace', gpuTier: 'warp',
    defaultDurationFrames: 9, minDurationFrames: 3, maxDurationFrames: 24,
    easing: 'linear', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: true, fallbackId: 'rgb-split',
    params: [
      intensity(0.7),
      num('slices', 'Slices', 4, 48, 18, 1, true),
      num('rgbOffset', 'Colour split', 0, 1, 0.4),
    ],
  }),
  entry({
    id: 'rgb-split', name: 'RGB Split', family: 'classic',
    nativeParams: ['offset', 'angle'],
    blurb: 'Colour channels tear apart, then snap back together.',
    kernel: 'channel-offset', gpuTier: 'blend',
    defaultDurationFrames: 9, minDurationFrames: 3, maxDurationFrames: 30,
    easing: 'snap', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: true, fallbackId: 'cross-dissolve',
    params: [
      num('offset', 'Offset', 0, 1, 0.5, 0.01, true),
      num('angle', 'Angle', 0, 360, 0, 1, true),
    ],
  }),
  entry({
    id: 'film-burn', name: 'Film Burn', family: 'classic',
    nativeParams: ['intensity', 'warmth', 'grain'],
    blurb: 'The frame burns away at the edges, warm and blown out.',
    kernel: 'overlay-burn', gpuTier: 'blend',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 45,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: true, fallbackId: 'light-leak',
    params: [intensity(0.7), num('warmth', 'Warmth', 0, 1, 0.7, 0.01, true), num('grain', 'Grain', 0, 1, 0.3)],
  }),
  entry({
    id: 'light-leak', name: 'Light Leak', family: 'classic',
    nativeParams: ['hue', 'intensity', 'direction'],
    blurb: 'A wash of leaked light carries you into the next shot.',
    kernel: 'overlay-leak', gpuTier: 'blend',
    defaultDurationFrames: 18, minDurationFrames: 6, maxDurationFrames: 60,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: true, fallbackId: 'cross-dissolve',
    params: [
      enm('hue', 'Colour', ['warm', 'red', 'teal', 'violet'], 'warm', true),
      intensity(0.6),
      direction('right'),
    ],
  }),
  entry({
    id: 'morph-warp', name: 'Morph Warp', family: 'classic',
    nativeParams: ['strength', 'bulge'],
    renderNote: 'Approximation: warp + dissolve, no optical flow.',
    blurb: 'The image liquefies and re-forms as the next shot.',
    kernel: 'warp-displace', gpuTier: 'warp',
    defaultDurationFrames: 18, minDurationFrames: 8, maxDurationFrames: 60,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: true, fallbackId: 'cross-dissolve',
    params: [num('strength', 'Warp', 0, 1, 0.55, 0.01, true), num('bulge', 'Bulge', -1, 1, 0.3, 0.01, true)],
  }),
  entry({
    id: 'kaleidoscope', name: 'Kaleidoscope', family: 'classic',
    nativeParams: ['segments', 'rotation', 'zoom'],
    blurb: 'The frame folds into a turning mandala, then unfolds.',
    kernel: 'warp-kaleido', gpuTier: 'warp',
    defaultDurationFrames: 24, minDurationFrames: 12, maxDurationFrames: 60,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: true, fallbackId: 'mirror-flip',
    params: [
      num('segments', 'Segments', 4, 16, 8, 2, true),
      num('rotation', 'Rotation', 0, 1, 0.5, 0.01, true),
      num('zoom', 'Zoom', 0, 1, 0.4),
    ],
  }),
  entry({
    id: 'pixelate', name: 'Pixelate', family: 'classic',
    nativeParams: ['block', 'dither'],
    blurb: 'Blocks grow until the shot is abstract, then resolve.',
    kernel: 'pixelate', gpuTier: 'blend',
    defaultDurationFrames: 12, minDurationFrames: 4, maxDurationFrames: 36,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: true, fallbackId: 'cross-dissolve',
    params: [num('block', 'Block size', 0, 1, 0.7, 0.01, true), bool('dither', 'Dither', false)],
  }),
  entry({
    id: 'swirl', name: 'Swirl', family: 'classic',
    nativeParams: ['direction', 'strength', 'radius'],
    blurb: 'The centre twists into a vortex and unwinds as the next shot.',
    kernel: 'warp-swirl', gpuTier: 'warp',
    defaultDurationFrames: 18, minDurationFrames: 8, maxDurationFrames: 45,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: true, fallbackId: 'spin',
    params: [
      enm('direction', 'Direction', ['clockwise', 'counter'], 'clockwise', true),
      num('strength', 'Twist', 0, 1, 0.6, 0.01, true),
      num('radius', 'Radius', 0.2, 1.5, 0.9, 0.05),
    ],
  }),
  entry({
    id: 'page-curl', name: 'Page Curl', family: 'classic',
    nativeParams: ['corner', 'curl', 'shadow'],
    renderNote: 'Approximation: fold reveal, no page mesh.',
    blurb: 'The shot peels away like a page (2.5D approximation).',
    kernel: 'warp-curl', gpuTier: 'warp',
    defaultDurationFrames: 18, minDurationFrames: 8, maxDurationFrames: 45,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: false, fallbackId: 'slide',
    params: [
      enm('corner', 'Corner', ['bottom-right', 'bottom-left', 'top-right', 'top-left'], 'bottom-right', true),
      num('curl', 'Curl radius', 0, 1, 0.5, 0.01, true),
      num('shadow', 'Shadow', 0, 1, 0.5),
    ],
  }),

  // ---- Music-native ------------------------------------------------------
  entry({
    id: 'beat-drop-zoom', name: 'Beat Drop Zoom', family: 'music',
    nativeParams: ['zoom', 'shake', 'flash'],
    blurb: 'Slow push, then the drop slams into the next shot.',
    kernel: 'affine-blur', gpuTier: 'multi-sample',
    defaultDurationFrames: 12, minDurationFrames: 4, maxDurationFrames: 30,
    easing: 'snap', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: true, fallbackId: 'zoom-blur',
    params: [
      num('zoom', 'Slam zoom', 1.1, 3, 2, 0.05, true),
      num('shake', 'Impact shake', 0, 1, 0.35, 0.01, true),
      num('flash', 'Impact flash', 0, 1, 0.25),
    ],
  }),
  entry({
    id: 'bass-shake', name: 'Bass Shake', family: 'music',
    nativeParams: ['amplitude', 'frequency', 'rgbOffset'],
    blurb: 'The frame rattles with the low end across the cut.',
    kernel: 'shake', gpuTier: 'affine',
    defaultDurationFrames: 12, minDurationFrames: 4, maxDurationFrames: 36,
    easing: 'linear', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: true, fallbackId: 'rgb-split',
    params: [
      num('amplitude', 'Shake', 0, 1, 0.5, 0.01, true),
      num('frequency', 'Frequency', 0.5, 4, 1.5, 0.1, true),
      num('rgbOffset', 'Colour split', 0, 1, 0.2),
    ],
  }),
  entry({
    id: 'lyric-swipe', name: 'Lyric Swipe', family: 'music',
    nativeParams: ['direction', 'trail'],
    renderNote: 'Panel swipe only — it does not follow the lyric line.',
    blurb: 'A bright band sweeps with the lyric line into the next shot.',
    kernel: 'mask-wipe', gpuTier: 'blend',
    defaultDurationFrames: 9, minDurationFrames: 3, maxDurationFrames: 24,
    easing: 'snap', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: false, fallbackId: 'wipe',
    params: [
      direction(),
      num('trail', 'Light trail', 0, 1, 0.6, 0.01, true),
      bool('followLyric', 'Follow lyric line', true),
    ],
  }),
  entry({
    id: 'strobe-cut', name: 'Strobe Cut', family: 'music',
    nativeParams: ['flashes', 'duty', 'invert'],
    blurb: 'Hard flashes alternate the two shots, then lock.',
    kernel: 'strobe', gpuTier: 'blend',
    defaultDurationFrames: 8, minDurationFrames: 2, maxDurationFrames: 18,
    easing: 'linear', handleNeed: 'none', maskNeed: 'none',
    peaksAtBoundary: true, fallbackId: 'dip',
    params: [
      num('flashes', 'Flashes', 1, 6, 3, 1, true),
      num('duty', 'Flash width', 0.1, 0.9, 0.5, 0.05, true),
      bool('invert', 'Invert flashes', false),
    ],
  }),
  entry({
    id: 'vinyl-spin', name: 'Vinyl Spin', family: 'music',
    nativeParams: ['direction', 'turns', 'wobble'],
    blurb: 'The shot spins up like a record, scratches into the next.',
    kernel: 'affine-blur', gpuTier: 'multi-sample',
    defaultDurationFrames: 18, minDurationFrames: 8, maxDurationFrames: 45,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: true, fallbackId: 'spin',
    params: [
      enm('direction', 'Direction', ['clockwise', 'counter'], 'clockwise', true),
      num('turns', 'Turns', 0.5, 3, 1, 0.25, true),
      num('wobble', 'Wobble', 0, 1, 0.3),
    ],
  }),
  entry({
    id: 'tape-rewind', name: 'Tape Rewind', family: 'music',
    nativeParams: ['intensity', 'tracking', 'streaks'],
    blurb: 'Tracking lines and speed streaks, like a rewound tape.',
    kernel: 'slice-displace', gpuTier: 'warp',
    defaultDurationFrames: 12, minDurationFrames: 4, maxDurationFrames: 30,
    easing: 'linear', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: true, fallbackId: 'glitch',
    params: [
      intensity(0.65),
      num('tracking', 'Tracking band', 0, 1, 0.5, 0.01, true),
      num('streaks', 'Speed streaks', 0, 1, 0.6),
    ],
  }),
  entry({
    id: 'neon-trail', name: 'Neon Trail', family: 'music',
    nativeParams: ['hue', 'trail', 'glow'],
    blurb: 'Motion leaves glowing after-images across the cut.',
    kernel: 'temporal-taps', gpuTier: 'multi-sample',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 45,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: false, fallbackId: 'echo-ghost',
    params: [
      enm('hue', 'Colour', ['teal', 'magenta', 'violet', 'amber'], 'teal', true),
      num('trail', 'Trail length', 0, 1, 0.6, 0.01, true),
      num('glow', 'Glow', 0, 1, 0.6),
    ],
  }),
  entry({
    id: 'mirror-flip', name: 'Mirror Flip', family: 'music',
    nativeParams: ['axis', 'segments'],
    blurb: 'The frame folds over its own mirror image.',
    kernel: 'warp-mirror', gpuTier: 'warp',
    defaultDurationFrames: 12, minDurationFrames: 4, maxDurationFrames: 36,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: true, fallbackId: 'kaleidoscope',
    params: [
      enm('axis', 'Axis', ['vertical', 'horizontal'], 'vertical', true),
      num('segments', 'Folds', 2, 8, 2, 1, true),
    ],
  }),
  entry({
    id: 'prism-split', name: 'Prism Split', family: 'music',
    nativeParams: ['facets', 'dispersion', 'rotation'],
    blurb: 'The image fractures into glass facets with colour fringes.',
    kernel: 'warp-prism', gpuTier: 'warp',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 45,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: true, fallbackId: 'rgb-split',
    params: [
      num('facets', 'Facets', 3, 24, 9, 1, true),
      num('dispersion', 'Dispersion', 0, 1, 0.5, 0.01, true),
      num('rotation', 'Rotation', 0, 1, 0.4),
    ],
  }),
  entry({
    id: 'echo-ghost', name: 'Echo Ghost', family: 'music',
    nativeParams: ['echoes', 'spacing', 'mode'],
    renderNote: "Same-frame echoes; 'time' mode renders as drift.",
    blurb: 'Ghost copies of the performer echo out, then settle.',
    kernel: 'temporal-taps', gpuTier: 'multi-sample',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 45,
    easing: 'ease-out', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: false, fallbackId: 'cross-dissolve',
    params: [
      num('echoes', 'Echoes', 1, 6, 3, 1, true),
      num('spacing', 'Spacing', 0, 1, 0.45, 0.01, true),
      enm('mode', 'Mode', ['scale', 'drift', 'time'], 'scale'),
    ],
  }),
  entry({
    id: 'tempo-ramp', name: 'Tempo Ramp', family: 'music',
    nativeParams: ['slow', 'snap'],
    renderNote: 'Visual only — the song is never retimed.',
    blurb: 'Time stretches, then snaps back to tempo on the next shot.',
    kernel: 'time-remap', gpuTier: 'blend',
    defaultDurationFrames: 24, minDurationFrames: 8, maxDurationFrames: 60,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: true, fallbackId: 'cross-dissolve',
    params: [
      num('slow', 'Slowest point', 0.1, 1, 0.35, 0.05, true),
      num('snap', 'Snap back', 0, 1, 0.7, 0.01, true),
    ],
  }),
  entry({
    id: 'flash-burst', name: 'Flash Burst', family: 'music',
    // Native blend() flashBurst: one white flash (flashes 1,
    // invert off = white first) bursting over the cut.
    kernelStatus: 'shipped',
    nativeParams: ['flashes', 'duty', 'invert'],
    blurb: 'A single white burst blows out the cut, then lands.',
    kernel: 'strobe', gpuTier: 'blend',
    defaultDurationFrames: 6, minDurationFrames: 2, maxDurationFrames: 18,
    easing: 'linear', handleNeed: 'none', maskNeed: 'none',
    peaksAtBoundary: true, fallbackId: 'strobe-cut',
    params: [
      num('flashes', 'Bursts', 1, 6, 1, 1, true),
      num('duty', 'Burst width', 0.1, 0.9, 0.45, 0.05, true),
      bool('invert', 'Black burst instead', false),
    ],
  }),
  entry({
    id: 'split-wipe', name: 'Split Wipe', family: 'music',
    // Native blend() splitWipe: hard-edged split-screen reveal
    // with bright seams; direction left/up = incoming from both
    // sides, right/down = incoming centre band expanding.
    kernelStatus: 'shipped',
    nativeParams: ['direction', 'angle', 'softness', 'border'],
    blurb: 'The frame splits and the next shot wipes in behind the seam.',
    kernel: 'mask-wipe', gpuTier: 'blend',
    defaultDurationFrames: 12, minDurationFrames: 4, maxDurationFrames: 36,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: false, fallbackId: 'wipe',
    params: [
      direction(),
      num('angle', 'Angle', -45, 45, 0, 1, true),
      softness(0.04),
      num('border', 'Seam line', 0, 0.05, 0.012, 0.002, true),
    ],
  }),
  entry({
    id: 'shutter', name: 'Shutter', family: 'music',
    nativeParams: ['slats', 'direction', 'stagger', 'softness'],
    blurb: 'Slats snap shut and reopen on the next shot.',
    kernel: 'mask-wipe', gpuTier: 'blend',
    defaultDurationFrames: 12, minDurationFrames: 4, maxDurationFrames: 36,
    easing: 'snap', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: true, fallbackId: 'wipe',
    params: [
      num('slats', 'Slats', 1, 24, 8, 1, true),
      enm('direction', 'Direction', ['horizontal', 'vertical'], 'horizontal', true),
      num('stagger', 'Stagger', 0, 1, 0.35),
      softness(0.06),
    ],
  }),

  // ---- Masked-native -----------------------------------------------------
  entry({
    id: 'occlusion-wipe', name: 'Occlusion Wipe', family: 'masked',
    nativeParams: ['reveal', 'direction', 'feather', 'grow', 'edgeGlow'],
    renderNote: 'Needs a person in frame; without one it renders as a wipe.',
    blurb: 'Your own silhouette wipes the next shot in — walk through yourself.',
    kernel: 'mask-occlusion', gpuTier: 'mask',
    defaultDurationFrames: 15, minDurationFrames: 4, maxDurationFrames: 45,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'either',
    defaultBackgroundMode: 'continuity',
    peaksAtBoundary: false, fallbackId: 'wipe',
    params: [
      enm('reveal', 'Reveal with', ['outgoing', 'incoming'], 'outgoing', true),
      direction(),
      num('feather', 'Edge feather', 0, 1, 0.25, 0.01, true),
      num('grow', 'Silhouette grow', 0, 1, 0.4),
      num('edgeGlow', 'Edge glow', 0, 1, 0),
    ],
  }),
  entry({
    id: 'location-jump-cut', name: 'Location Jump-Cut', family: 'masked',
    nativeParams: ['punch', 'flash'],
    renderNote: 'Needs a background location on both cuts to jump the world; otherwise it crossfades with a punch.',
    blurb: 'You hold the pose, the world jumps — on the beat.',
    kernel: 'mask-background-cut', gpuTier: 'mask',
    defaultDurationFrames: 4, minDurationFrames: 2, maxDurationFrames: 12,
    easing: 'linear', handleNeed: 'none', maskNeed: 'both',
    defaultBackgroundMode: 'background-cut',
    peaksAtBoundary: true, fallbackId: 'dip',
    params: [
      num('punch', 'Scale punch', 0, 0.3, 0.06, 0.01, true),
      num('flash', 'Beat flash', 0, 1, 0),
      bool('holdPerson', 'Hold performer frame', false),
    ],
  }),
  // ---- Creative batch 2026-12-26 (shipped 2026-12-29 — header) -------
  // Kernels in TransitionCreative.swift, routes in
  // Transitions.swift; `nativeParams` lists exactly the param
  // keys each kernel reads, so every catalog param below is a
  // live control. Masked kinds default to continuity (same
  // room, person layer transitions), degrade to with-clip when
  // backgrounds differ or masks are not ready
  // (resolveBackgroundMode), and render whole-frame when no
  // person mask is staged — never black.
  entry({
    id: 'outline-flash', name: 'Outline Flash', family: 'masked',
    nativeParams: ['flashes', 'glow', 'hue'],
    renderNote: 'Needs a person for the masked version; without one it renders whole-frame.',
    blurb: 'Your outline strobes bright, then the next shot lands.',
    kernel: 'mask-outline', gpuTier: 'mask',
    defaultDurationFrames: 8, minDurationFrames: 4, maxDurationFrames: 18,
    easing: 'snap', handleNeed: 'none', maskNeed: 'either',
    defaultBackgroundMode: 'continuity',
    peaksAtBoundary: true, fallbackId: 'flash-burst',
    params: [
      num('flashes', 'Flashes', 1, 6, 2, 1, true),
      num('glow', 'Outline glow', 0, 1, 0.8, 0.01, true),
      enm('hue', 'Colour', ['teal', 'magenta', 'amber', 'white'], 'teal'),
    ],
  }),
  entry({
    id: 'hearts-burst', name: 'Hearts Burst', family: 'masked',
    nativeParams: ['count', 'spread', 'hue'],
    renderNote: 'Needs a person for the masked version; without one it renders whole-frame.',
    blurb: 'Hearts burst out from you and carry the cut.',
    kernel: 'mask-particles', gpuTier: 'mask',
    defaultDurationFrames: 12, minDurationFrames: 6, maxDurationFrames: 30,
    easing: 'ease-out', handleNeed: 'both', maskNeed: 'either',
    defaultBackgroundMode: 'continuity',
    peaksAtBoundary: true, fallbackId: 'flash-burst',
    params: [
      num('count', 'Hearts', 6, 48, 18, 1, true),
      num('spread', 'Spread', 0, 1, 0.65, 0.01, true),
      enm('hue', 'Colour', ['pink', 'red', 'violet', 'white'], 'pink'),
    ],
  }),
  entry({
    id: 'freeze-ghost', name: 'Freeze Ghost', family: 'masked',
    nativeParams: ['echoes', 'spacing', 'opacity'],
    renderNote: 'Needs a person for the masked version; without one it renders whole-frame.',
    blurb: 'Frozen ghost copies of you hang, then melt into the next shot.',
    kernel: 'mask-temporal', gpuTier: 'mask',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 36,
    easing: 'ease-out', handleNeed: 'both', maskNeed: 'either',
    defaultBackgroundMode: 'continuity',
    peaksAtBoundary: false, fallbackId: 'echo-ghost',
    params: [
      num('echoes', 'Ghosts', 1, 6, 3, 1, true),
      num('spacing', 'Spacing', 0, 1, 0.45, 0.01, true),
      num('opacity', 'Ghost opacity', 0, 1, 0.55),
    ],
  }),
  entry({
    id: 'scribble-wipe', name: 'Scribble Wipe', family: 'music',
    nativeParams: ['direction', 'strokes', 'roughness'],
    blurb: 'A marker scribbles across and wipes the next shot in.',
    kernel: 'mask-wipe', gpuTier: 'blend',
    defaultDurationFrames: 12, minDurationFrames: 6, maxDurationFrames: 30,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: false, fallbackId: 'wipe',
    params: [
      direction(),
      num('strokes', 'Strokes', 3, 24, 10, 1, true),
      num('roughness', 'Roughness', 0, 1, 0.6),
    ],
  }),
  entry({
    id: 'clone-split', name: 'Clone Split', family: 'masked',
    nativeParams: ['clones', 'spread', 'axis'],
    renderNote: 'Needs a person for the masked version; without one it renders whole-frame.',
    blurb: 'You split into clones, then snap back as the next shot.',
    kernel: 'mask-clone', gpuTier: 'mask',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 36,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'either',
    defaultBackgroundMode: 'continuity',
    peaksAtBoundary: true, fallbackId: 'mirror-flip',
    params: [
      num('clones', 'Clones', 2, 4, 3, 1, true),
      num('spread', 'Spread', 0, 1, 0.5, 0.01, true),
      enm('axis', 'Axis', ['horizontal', 'vertical'], 'horizontal'),
    ],
  }),
  entry({
    id: 'inset-zoom', name: 'Inset Zoom', family: 'music',
    nativeParams: ['zoom', 'origin', 'borderWidth'],
    blurb: 'The next shot starts as a framed inset and zooms full.',
    kernel: 'affine-inset', gpuTier: 'affine',
    defaultDurationFrames: 12, minDurationFrames: 4, maxDurationFrames: 30,
    easing: 'snap', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: true, fallbackId: 'zoom-blur',
    params: [
      num('zoom', 'Zoom amount', 1.2, 3, 1.8, 0.05, true),
      enm('origin', 'Inset from', ['center', 'bottom-right', 'bottom-left', 'top-right', 'top-left'], 'center', true),
      num('borderWidth', 'Frame border', 0, 0.12, 0.035, 0.005),
    ],
  }),
  entry({
    id: 'silhouette', name: 'Silhouette', family: 'masked',
    nativeParams: ['color', 'hold', 'feather'],
    renderNote: 'Needs a person for the masked version; without one it renders whole-frame.',
    blurb: 'You flatten to a solid silhouette, then the next shot fills in.',
    kernel: 'mask-silhouette', gpuTier: 'mask',
    defaultDurationFrames: 12, minDurationFrames: 4, maxDurationFrames: 30,
    easing: 'ease-in-out', handleNeed: 'none', maskNeed: 'either',
    defaultBackgroundMode: 'continuity',
    peaksAtBoundary: true, fallbackId: 'dip',
    params: [
      enm('color', 'Fill', ['black', 'white', 'magenta', 'teal'], 'black', true),
      num('hold', 'Hold silhouette', 0, 0.6, 0.25, 0.01, true),
      num('feather', 'Edge feather', 0, 1, 0.2),
    ],
  }),
  entry({
    id: 'photo-polaroid', name: 'Photo Polaroid', family: 'classic',
    nativeParams: ['tilt', 'shadow', 'flash'],
    blurb: 'The shot drops in as a tilted polaroid, flash and all.',
    kernel: 'photo-card', gpuTier: 'affine',
    defaultDurationFrames: 18, minDurationFrames: 8, maxDurationFrames: 45,
    easing: 'ease-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: false, fallbackId: 'slide',
    params: [
      num('tilt', 'Tilt', -12, 12, -4, 0.5, true),
      num('shadow', 'Drop shadow', 0, 1, 0.5, 0.01, true),
      bool('flash', 'Camera flash', true),
    ],
  }),
  entry({
    id: 'photo-stamp', name: 'Photo Stamp', family: 'classic',
    nativeParams: ['stamps', 'tilt', 'perforation'],
    blurb: 'The next shot stamps down like a postage stamp.',
    kernel: 'photo-card', gpuTier: 'affine',
    defaultDurationFrames: 12, minDurationFrames: 4, maxDurationFrames: 30,
    easing: 'snap', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: true, fallbackId: 'zoom-blur',
    params: [
      num('stamps', 'Stamps', 1, 6, 3, 1, true),
      num('tilt', 'Tilt', -15, 15, 6, 0.5, true),
      num('perforation', 'Perforated edge', 0, 1, 0.6),
    ],
  }),
  entry({
    id: 'photo-stack', name: 'Photo Stack', family: 'classic',
    nativeParams: ['cards', 'fan', 'direction'],
    blurb: 'Prints fan out in a stack and settle on the next shot.',
    kernel: 'photo-card', gpuTier: 'affine',
    defaultDurationFrames: 18, minDurationFrames: 8, maxDurationFrames: 45,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: false, fallbackId: 'slide',
    params: [
      num('cards', 'Prints', 2, 6, 4, 1, true),
      num('fan', 'Fan spread', 0, 1, 0.5, 0.01, true),
      direction('right'),
    ],
  }),
  entry({
    id: 'torn-paper', name: 'Torn Paper', family: 'classic',
    nativeParams: ['direction', 'roughness', 'edgeWidth'],
    blurb: 'The frame tears like paper and the next shot shows through.',
    kernel: 'mask-tear', gpuTier: 'warp',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 36,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: false, fallbackId: 'wipe',
    params: [
      direction(),
      num('roughness', 'Tear roughness', 0, 1, 0.65, 0.01, true),
      num('edgeWidth', 'White edge', 0, 1, 0.5),
    ],
  }),
  entry({
    id: 'sticker-peel', name: 'Sticker Peel', family: 'classic',
    nativeParams: ['corner', 'curl', 'gloss'],
    blurb: 'The shot peels off like a sticker, glossy curl and all.',
    kernel: 'warp-peel', gpuTier: 'warp',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 36,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: false, fallbackId: 'page-curl',
    params: [
      enm('corner', 'Corner', ['bottom-right', 'bottom-left', 'top-right', 'top-left'], 'bottom-right', true),
      num('curl', 'Curl radius', 0, 1, 0.55, 0.01, true),
      num('gloss', 'Gloss', 0, 1, 0.5),
    ],
  }),
  entry({
    id: 'chalk-sketch', name: 'Chalk Sketch', family: 'music',
    nativeParams: ['density', 'dust', 'invert'],
    blurb: 'The shot redraws itself in chalk, then fills back in.',
    kernel: 'overlay-sketch', gpuTier: 'multi-sample',
    defaultDurationFrames: 18, minDurationFrames: 8, maxDurationFrames: 45,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: true, fallbackId: 'cross-dissolve',
    params: [
      num('density', 'Chalk density', 0, 1, 0.6, 0.01, true),
      num('dust', 'Chalk dust', 0, 1, 0.4, 0.01, true),
      bool('invert', 'Chalkboard instead', false),
    ],
  }),
  entry({
    id: 'ink-splash', name: 'Ink Splash', family: 'music',
    nativeParams: ['droplets', 'spread', 'hue'],
    blurb: 'Ink splashes across the frame and reveals the next shot.',
    kernel: 'overlay-ink', gpuTier: 'warp',
    defaultDurationFrames: 12, minDurationFrames: 4, maxDurationFrames: 30,
    easing: 'snap', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: true, fallbackId: 'iris',
    params: [
      num('droplets', 'Droplets', 8, 64, 28, 1, true),
      num('spread', 'Spread', 0, 1, 0.7, 0.01, true),
      enm('hue', 'Ink', ['black', 'magenta', 'teal', 'red'], 'black'),
    ],
  }),
  entry({
    id: 'halftone-dissolve', name: 'Halftone Dissolve', family: 'music',
    nativeParams: ['dotSize', 'angle', 'contrast'],
    blurb: 'The shot breaks into print dots, then the next resolves.',
    kernel: 'halftone', gpuTier: 'blend',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 36,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: true, fallbackId: 'pixelate',
    params: [
      num('dotSize', 'Dot size', 0, 1, 0.55, 0.01, true),
      num('angle', 'Screen angle', 0, 90, 15, 1, true),
      num('contrast', 'Contrast', 0, 1, 0.6),
    ],
  }),
  entry({
    id: 'neon-trace', name: 'Neon Trace', family: 'masked',
    nativeParams: ['hue', 'glow', 'trail'],
    renderNote: 'Needs a person for the masked version; without one it renders whole-frame.',
    blurb: 'A neon line traces your outline into the next shot.',
    kernel: 'mask-outline', gpuTier: 'mask',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 36,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'either',
    defaultBackgroundMode: 'continuity',
    peaksAtBoundary: false, fallbackId: 'neon-trail',
    params: [
      enm('hue', 'Colour', ['teal', 'magenta', 'violet', 'amber'], 'teal', true),
      num('glow', 'Glow', 0, 1, 0.75, 0.01, true),
      num('trail', 'Trail length', 0, 1, 0.55),
    ],
  }),
  entry({
    id: 'mirror-shard', name: 'Mirror Shard', family: 'music',
    nativeParams: ['shards', 'dispersion', 'rotation'],
    blurb: 'The frame cracks into mirror shards and reassembles.',
    kernel: 'warp-shard', gpuTier: 'warp',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 36,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: true, fallbackId: 'prism-split',
    params: [
      num('shards', 'Shards', 4, 32, 12, 1, true),
      num('dispersion', 'Dispersion', 0, 1, 0.5, 0.01, true),
      num('rotation', 'Rotation', 0, 1, 0.4),
    ],
  }),
  entry({
    id: 'film-strip', name: 'Film Strip', family: 'music',
    nativeParams: ['frames', 'direction', 'sprockets'],
    blurb: 'Frames scroll past on a film strip into the next shot.',
    kernel: 'affine-strip', gpuTier: 'affine',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 36,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: false, fallbackId: 'slide',
    params: [
      num('frames', 'Strip frames', 3, 9, 5, 1, true),
      direction('up'),
      bool('sprockets', 'Sprocket holes', true),
    ],
  }),
  entry({
    id: 'spray-stencil', name: 'Spray Stencil', family: 'masked',
    nativeParams: ['overspray', 'grain', 'hue'],
    renderNote: 'Needs a person for the masked version; without one it renders whole-frame.',
    blurb: 'Spray paint stencils your shape, then the next shot fills it.',
    kernel: 'mask-stencil', gpuTier: 'mask',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 36,
    easing: 'ease-out', handleNeed: 'both', maskNeed: 'either',
    defaultBackgroundMode: 'continuity',
    peaksAtBoundary: true, fallbackId: 'occlusion-wipe',
    params: [
      num('overspray', 'Overspray', 0, 1, 0.45, 0.01, true),
      num('grain', 'Paint grain', 0, 1, 0.6, 0.01, true),
      enm('hue', 'Paint', ['magenta', 'teal', 'amber', 'white'], 'magenta'),
    ],
  }),
  entry({
    id: 'echo-step-print', name: 'Echo Step Print', family: 'masked',
    nativeParams: ['steps', 'spacing', 'fade'],
    renderNote: 'Needs a person for the masked version; without one it renders whole-frame.',
    blurb: 'Printed echo steps trail you across the cut.',
    kernel: 'mask-temporal', gpuTier: 'mask',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 36,
    easing: 'ease-out', handleNeed: 'both', maskNeed: 'either',
    defaultBackgroundMode: 'continuity',
    peaksAtBoundary: false, fallbackId: 'echo-ghost',
    params: [
      num('steps', 'Echo steps', 2, 8, 4, 1, true),
      num('spacing', 'Spacing', 0, 1, 0.5, 0.01, true),
      num('fade', 'Fade', 0, 1, 0.6),
    ],
  }),
  // ---- Expansion batch 2026-12-29 (shipped — header) ------------------
  // 9 classic + 11 music-native. Generic contract only: params
  // are the count / spread / softness / direction subset each
  // TransitionCreative.swift kernel reads, with per-kind labels
  // and the kernel's own clamp range + default (count/spread/
  // softnessAs helpers above). Travel `direction` rides the
  // universal descriptor field the builder shadows from the
  // catalog param (default 'left', as rendered); non-travel
  // direction enums (clock/blinds/tv-off/confetti) are sent
  // verbatim. Frame-graphic warps/overlays are frame-only
  // background modes (spec §6.2); wipes and affine moves
  // honour every mode.
  entry({
    id: 'clock-wipe', name: 'Clock Wipe', family: 'classic',
    nativeParams: ['direction', 'count', 'spread', 'softness'],
    blurb: 'A clock hand sweeps the next shot in around the centre.',
    kernel: 'mask-wipe', gpuTier: 'blend',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 45,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: false, fallbackId: 'wipe',
    params: [
      enm('direction', 'Direction', ['clockwise', 'counter'], 'clockwise', true),
      count('Dial ticks', 0, 24, 12),
      spread('Hand weight', 0.5),
      softnessAs('Edge feather', 0.15),
    ],
  }),
  entry({
    id: 'blinds', name: 'Blinds', family: 'classic',
    nativeParams: ['direction', 'count', 'spread', 'softness'],
    blurb: 'Venetian slats open one by one onto the next shot.',
    kernel: 'mask-wipe', gpuTier: 'blend',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 45,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: false, fallbackId: 'shutter',
    params: [
      enm('direction', 'Orientation', ['horizontal', 'vertical'], 'horizontal', true),
      count('Slats', 3, 24, 9),
      spread('Stagger', 0.45),
      softnessAs('Edge feather', 0.2),
    ],
  }),
  entry({
    id: 'checkerboard', name: 'Checkerboard', family: 'classic',
    nativeParams: ['direction', 'count', 'spread', 'softness'],
    blurb: 'Checker squares flip over in a wave to the next shot.',
    kernel: 'mask-wipe', gpuTier: 'blend',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 45,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: false, fallbackId: 'pixelate',
    params: [
      direction(),
      count('Squares across', 4, 16, 8),
      spread('Wave strength', 0.5),
      softnessAs('Edge feather', 0.15),
    ],
  }),
  entry({
    id: 'heart-wipe', name: 'Heart Wipe', family: 'classic',
    nativeParams: ['count', 'spread', 'softness'],
    blurb: 'The next shot opens inside a growing heart.',
    kernel: 'mask-wipe', gpuTier: 'blend',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 45,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: false, fallbackId: 'iris',
    params: [
      count('Satellite hearts', 0, 12, 6),
      spread('Satellite reach', 0.6),
      softnessAs('Edge feather', 0.25, true),
    ],
  }),
  entry({
    id: 'star-wipe', name: 'Star Wipe', family: 'classic',
    nativeParams: ['direction', 'count', 'spread', 'softness'],
    blurb: 'A star bursts open from the centre into the next shot.',
    kernel: 'mask-wipe', gpuTier: 'blend',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 45,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: false, fallbackId: 'iris',
    params: [
      direction(),
      count('Points', 4, 12, 5),
      spread('Inner radius', 0.5),
      softnessAs('Edge feather', 0.2),
    ],
  }),
  entry({
    id: 'diagonal-slide', name: 'Diagonal Slide', family: 'classic',
    nativeParams: ['direction', 'spread', 'softness'],
    blurb: 'The next shot slides in on a diagonal, card over card.',
    kernel: 'affine', gpuTier: 'affine',
    defaultDurationFrames: 12, minDurationFrames: 4, maxDurationFrames: 45,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: false, fallbackId: 'slide',
    params: [
      direction(),
      spread('Parallax', 0.5),
      softnessAs('Motion blur', 0.4, true),
    ],
  }),
  entry({
    id: 'stretch-squeeze', name: 'Stretch Squeeze', family: 'music',
    nativeParams: ['direction', 'count', 'spread', 'softness'],
    blurb: 'The frame stretches like taffy, then snaps into the next shot.',
    kernel: 'warp-stretch', gpuTier: 'warp',
    defaultDurationFrames: 12, minDurationFrames: 4, maxDurationFrames: 30,
    easing: 'snap', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: true, fallbackId: 'zoom-blur',
    // direction up/down stretches vertically; left/right
    // (default) horizontally — the kernel's travel axis.
    params: [
      direction(),
      count('Settle wobbles', 1, 6, 2),
      spread('Stretch', 0.6),
      softnessAs('Motion blur', 0.45),
    ],
  }),
  entry({
    id: 'roll', name: 'Roll', family: 'music',
    nativeParams: ['direction', 'spread', 'softness'],
    blurb: 'The shot rolls over like a barrel into the next take.',
    kernel: 'warp-roll', gpuTier: 'multi-sample',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 36,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: false, fallbackId: 'spin',
    params: [
      direction(),
      spread('Cylinder width', 0.5),
      softnessAs('Shadow reach', 0.5, true),
    ],
  }),
  entry({
    id: 'bounce-drop', name: 'Bounce Drop', family: 'music',
    nativeParams: ['direction', 'count', 'spread', 'softness'],
    blurb: 'The next shot drops in and bounces to a settle.',
    kernel: 'affine-bounce', gpuTier: 'affine',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 36,
    easing: 'ease-out', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: true, fallbackId: 'slide',
    // Travel direction: up rises from below, anything else
    // drops in; left/right also set the drift side.
    params: [
      direction(),
      count('Dust puffs', 0, 24, 10),
      spread('Drift', 0.55),
      softnessAs('Shadow blur', 0.5),
    ],
  }),
  entry({
    id: 'swing', name: 'Swing', family: 'music',
    nativeParams: ['direction', 'count', 'spread', 'softness'],
    blurb: 'The frame swings on a hinge and lands on the next shot.',
    kernel: 'affine-swing', gpuTier: 'multi-sample',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 36,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: true, fallbackId: 'spin',
    params: [
      direction(),
      count('Half-swings', 1, 6, 3),
      spread('Swing amplitude', 0.6),
      softnessAs('Motion blur', 0.35),
    ],
  }),
  entry({
    id: 'door-split', name: 'Door Split', family: 'classic',
    nativeParams: ['direction', 'spread', 'softness'],
    blurb: 'Double doors swing open onto the next shot.',
    kernel: 'mask-wipe', gpuTier: 'affine',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 45,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: false, fallbackId: 'split-wipe',
    // Travel direction: up/down hinges the doors top/bottom,
    // left/right (default) at the sides.
    params: [
      direction(),
      spread('Light spill', 0.55),
      softnessAs('Seam feather', 0.4, true),
    ],
  }),
  entry({
    id: 'zoom-rotate', name: 'Zoom Rotate', family: 'music',
    nativeParams: ['direction', 'count', 'spread', 'softness'],
    blurb: 'Punch in while the frame twists, land on the next shot.',
    kernel: 'affine-blur', gpuTier: 'multi-sample',
    defaultDurationFrames: 12, minDurationFrames: 4, maxDurationFrames: 30,
    easing: 'snap', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: true, fallbackId: 'zoom-blur',
    params: [
      direction(),
      count('Echoes', 0, 4, 2),
      spread('Twist', 0.6),
      softnessAs('Zoom blur', 0.45),
    ],
  }),
  entry({
    id: 'tv-off', name: 'TV Off', family: 'music',
    nativeParams: ['direction', 'count', 'spread', 'softness'],
    blurb: 'The picture collapses to a line and a dot, then the next shot powers on.',
    kernel: 'overlay-tv', gpuTier: 'blend',
    defaultDurationFrames: 12, minDurationFrames: 4, maxDurationFrames: 30,
    easing: 'snap', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: true, fallbackId: 'dip',
    params: [
      enm('direction', 'Orientation', ['horizontal', 'vertical'], 'horizontal', true),
      count('Scanlines', 8, 80, 40),
      spread('Line glow', 0.55),
      softnessAs('Glow blur', 0.5),
    ],
  }),
  entry({
    id: 'confetti-burst', name: 'Confetti Burst', family: 'music',
    nativeParams: ['direction', 'count', 'spread', 'softness'],
    blurb: 'Confetti explodes across the cut and settles on the next shot.',
    kernel: 'particles', gpuTier: 'multi-sample',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 36,
    easing: 'ease-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: true, fallbackId: 'flash-burst',
    // direction center bursts from the focal point; a travel
    // direction launches from the opposite frame edge.
    params: [
      enm('direction', 'Burst direction', ['center', 'left', 'right', 'up', 'down'], 'center', true),
      count('Confetti pieces', 20, 220, 90, 5),
      spread('Burst radius', 0.65),
      softnessAs('Flutter', 0.4),
    ],
  }),
  entry({
    id: 'bokeh-dissolve', name: 'Bokeh Dissolve', family: 'music',
    nativeParams: ['direction', 'count', 'spread', 'softness'],
    blurb: 'Soft bokeh orbs bloom over the cut and clear on the next shot.',
    kernel: 'overlay-bokeh', gpuTier: 'multi-sample',
    defaultDurationFrames: 18, minDurationFrames: 8, maxDurationFrames: 45,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: false, fallbackId: 'cross-dissolve',
    params: [
      direction(),
      count('Orbs', 6, 60, 26),
      spread('Orb size', 0.6),
      softnessAs('Orb softness', 0.65),
    ],
  }),
  entry({
    id: 'smoke-dissolve', name: 'Smoke Dissolve', family: 'music',
    nativeParams: ['direction', 'count', 'spread', 'softness'],
    blurb: 'Smoke drifts through the frame and the next shot emerges.',
    kernel: 'overlay-smoke', gpuTier: 'multi-sample',
    defaultDurationFrames: 18, minDurationFrames: 8, maxDurationFrames: 45,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: false, fallbackId: 'cross-dissolve',
    params: [
      direction(),
      count('Smoke puffs', 0, 28, 14),
      spread('Billow scale', 0.6),
      softnessAs('Edge softness', 0.55),
    ],
  }),
  entry({
    id: 'ripple', name: 'Ripple', family: 'music',
    nativeParams: ['direction', 'count', 'spread', 'softness'],
    blurb: 'A ripple spreads from the centre and settles on the next shot.',
    kernel: 'warp-ripple', gpuTier: 'warp',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 36,
    easing: 'ease-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: true, fallbackId: 'morph-warp',
    params: [
      direction(),
      count('Rings', 2, 14, 6),
      spread('Wave height', 0.6),
      softnessAs('Wave smoothing', 0.5),
    ],
  }),
  entry({
    id: 'fisheye-warp', name: 'Fisheye Warp', family: 'music',
    nativeParams: ['direction', 'spread', 'softness'],
    blurb: 'The frame bulges through a fisheye lens into the next shot.',
    kernel: 'warp-fisheye', gpuTier: 'warp',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 36,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: true, fallbackId: 'morph-warp',
    params: [
      direction(),
      spread('Bulge', 0.65),
      softnessAs('Lens radius', 0.5, true),
    ],
  }),
  entry({
    id: 'cube-fold', name: 'Cube Fold', family: 'classic',
    nativeParams: ['direction', 'spread', 'softness'],
    blurb: 'The frame folds like a cube face turning to the next shot.',
    kernel: 'warp-cube', gpuTier: 'affine',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 36,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    backgroundModes: FRAME_BG_MODES,
    peaksAtBoundary: false, fallbackId: 'mirror-flip',
    params: [
      direction(),
      spread('Fold depth', 0.55),
      softnessAs('Fold feather', 0.4, true),
    ],
  }),
  entry({
    id: 'gradient-blur-wipe', name: 'Gradient Blur Wipe', family: 'classic',
    nativeParams: ['direction', 'spread', 'softness'],
    blurb: 'A soft band of blur sweeps the next shot in behind it.',
    kernel: 'blur-wipe', gpuTier: 'multi-sample',
    defaultDurationFrames: 15, minDurationFrames: 6, maxDurationFrames: 45,
    easing: 'ease-in-out', handleNeed: 'both', maskNeed: 'none',
    peaksAtBoundary: false, fallbackId: 'wipe',
    params: [
      direction(),
      spread('Blur', 0.6),
      softnessAs('Band width', 0.55, true),
    ],
  }),
];

export const TRANSITION_BY_ID: ReadonlyMap<TransitionId, TransitionCatalogEntry> = new Map(
  TRANSITION_CATALOG.map((t) => [t.id, t]),
);

export function getTransition(id: TransitionId): TransitionCatalogEntry {
  const found = TRANSITION_BY_ID.get(id);
  if (!found) throw new Error(`Unknown transition id: ${id}`);
  return found;
}

export function isTransitionId(value: unknown): value is TransitionId {
  return typeof value === 'string' && TRANSITION_BY_ID.has(value as TransitionId);
}

/** Catalog id for a stored kind (new id or legacy), or undefined if unknown. */
export function transitionIdForStoredKind(kind: unknown): TransitionId | undefined {
  if (isTransitionId(kind)) return kind;
  if (kind === 'crossfade') return 'cross-dissolve';
  return undefined;
}

/** Ids whose kernel + routing are verified in Swift (header audit). */
export const SHIPPED_TRANSITION_IDS: readonly TransitionId[] = TRANSITION_CATALOG.filter(
  (e) => e.kernelStatus === 'shipped',
).map((e) => e.id);

/** Ids that are spec-only (none since the 2026-12-29 audit —
 *  header). The picker badges these PREVIEW and discloses the
 *  fallback; the feature-scored Auto picker (transitionAuto.ts,
 *  AUTO_DEFAULT_KINDS) must never pick one. Explicit Auto vibe
 *  presets (autoEffects.ts) DO assign them — a deliberate user
 *  tap on a named combo, stored verbatim so the cut renders
 *  for real once its kernel ships. */
export const DESIGNED_TRANSITION_IDS: readonly TransitionId[] = TRANSITION_CATALOG.filter(
  (e) => e.kernelStatus === 'designed',
).map((e) => e.id);

export function isTransitionShipped(id: TransitionId): boolean {
  return getTransition(id).kernelStatus === 'shipped';
}

/** Catalog params the native kernel does NOT read (inert). */
export function inertTransitionParams(def: TransitionCatalogEntry): string[] {
  return def.params.map((p) => p.key).filter((key) => !def.nativeParams.includes(key));
}

/**
 * Picker disclosure line for an entry, or undefined when it renders
 * exactly as named with no conditions. Designed entries disclose
 * their fallback; shipped conditional entries show `renderNote`.
 */
export function transitionStatusNote(def: TransitionCatalogEntry): string | undefined {
  if (def.kernelStatus === 'designed') {
    return `Preview — renders as ${getTransition(def.fallbackId).name} until its kernel ships.`;
  }
  return def.renderNote;
}

// ---------------------------------------------------------------------------
// Stored + resolved forms (spec §3)
// ---------------------------------------------------------------------------

/**
 * What the EDL stores on the incoming segment (`EdlSegment.transitionIn`).
 * Sparse: absent params/backgroundMode/seed mean catalog defaults, so a
 * plain `{ kind: 'whip-pan', durationFrames: 9 }` is a complete transition
 * and old persisted EDLs (`dip`/`crossfade`, no params) hydrate unchanged.
 */
export interface StoredTransition {
  kind: TransitionId | LegacyTransitionKind;
  /** Full window width in EDL frames, centred on the boundary. */
  durationFrames: number;
  params?: TransitionParams;
  backgroundMode?: TransitionBackgroundMode;
  /** Deterministic noise seed (glitch, burn, prism…). Assigned once when
   *  the transition is applied; never re-rolled by shuffle/render. */
  seed?: number;
}

/** Fully-defaulted transition the native request carries. */
export interface ResolvedTransition {
  id: TransitionId;
  durationFrames: number;
  /** Half the window: frames on each side of the boundary. */
  halfFrames: number;
  params: TransitionParams;
  backgroundMode: TransitionBackgroundMode;
  seed: number;
  easing: TransitionEasing;
  kernel: string;
}

export const MIN_TRANSITION_DURATION_FRAMES = 2;
export const MAX_TRANSITION_DURATION_FRAMES = 90;

const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

/** Complete, clamped param set for an entry: unknown keys dropped,
 *  missing/invalid values replaced by catalog defaults. */
export function sanitizeTransitionParams(
  entryDef: TransitionCatalogEntry,
  raw: TransitionParams | undefined,
): TransitionParams {
  const out: TransitionParams = {};
  for (const spec of entryDef.params) {
    const value = raw?.[spec.key];
    if (spec.kind === 'number') {
      out[spec.key] =
        typeof value === 'number' && Number.isFinite(value)
          ? clamp(value, spec.min ?? -Infinity, spec.max ?? Infinity)
          : spec.default;
    } else if (spec.kind === 'enum') {
      out[spec.key] =
        typeof value === 'string' && spec.options?.includes(value) ? value : spec.default;
    } else {
      out[spec.key] = typeof value === 'boolean' ? value : spec.default;
    }
  }
  return out;
}

/**
 * Stored → resolved, or undefined for an unknown kind (the transition is
 * dropped, the boundary hard-cuts — same discipline as today's
 * `sanitizeTransitionIn`). Duration clamps to the entry's range inside the
 * global [2, 90]; legacy stored widths (4–90) are unaffected.
 */
export function resolveTransition(stored: StoredTransition | undefined): ResolvedTransition | undefined {
  if (!stored) return undefined;
  const id = transitionIdForStoredKind(stored.kind);
  if (!id) return undefined;
  const def = getTransition(id);
  const rawDuration =
    typeof stored.durationFrames === 'number' && Number.isFinite(stored.durationFrames)
      ? Math.round(stored.durationFrames)
      : def.defaultDurationFrames;
  const durationFrames = clamp(
    rawDuration,
    Math.max(MIN_TRANSITION_DURATION_FRAMES, def.minDurationFrames),
    Math.min(MAX_TRANSITION_DURATION_FRAMES, def.maxDurationFrames),
  );
  const backgroundMode =
    stored.backgroundMode && def.backgroundModes.includes(stored.backgroundMode)
      ? stored.backgroundMode
      : def.defaultBackgroundMode;
  return {
    id,
    durationFrames,
    halfFrames: Math.floor(durationFrames / 2),
    params: sanitizeTransitionParams(def, stored.params),
    backgroundMode,
    seed:
      typeof stored.seed === 'number' && Number.isFinite(stored.seed)
        ? Math.floor(Math.abs(stored.seed)) % 2_147_483_647
        : 0,
    easing: def.easing,
    kernel: def.kernel,
  };
}

/** Deterministic seed for a newly applied transition (FNV-1a over the
 *  boundary identity). Same boundary → same glitch, forever. */
export function transitionSeedForBoundary(inSegmentId: string, boundaryFrame: number): number {
  let hash = 0x811c9dc5;
  const text = `${inSegmentId}@${boundaryFrame}`;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % 2_147_483_647;
}

// ---------------------------------------------------------------------------
// Progress maths — pure functions of integer frame (spec §5)
// ---------------------------------------------------------------------------

export function applyEasing(easing: TransitionEasing, p: number): number {
  const t = Number.isFinite(p) ? clamp(p, 0, 1) : 0;
  switch (easing) {
    case 'linear':
      return t;
    case 'ease-in':
      return t * t * t;
    case 'ease-out':
      return 1 - Math.pow(1 - t, 3);
    case 'ease-in-out':
      return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    case 'snap':
      // Fast through the middle, gentle landing: quintic ease-in-out.
      return t < 0.5 ? 16 * Math.pow(t, 5) : 1 - Math.pow(-2 * t + 2, 5) / 2;
  }
}

/**
 * Raw progress at an integer timeline frame, or null outside the window.
 * The window is half-open, [boundary − half, boundary + half): the frame
 * before it is exactly the outgoing shot, the frame at boundary + half is
 * exactly the incoming shot, and p = 0.5 lands on the boundary frame for
 * even widths. Endpoints are identity by construction — no bleed, no
 * one-frame flash of the other shot (spec §5.2).
 */
export function transitionProgressAtFrame(
  frame: number,
  boundaryFrame: number,
  halfFrames: number,
): number | null {
  if (!Number.isFinite(frame) || !Number.isFinite(boundaryFrame) || !(halfFrames >= 1)) {
    return null;
  }
  const start = boundaryFrame - halfFrames;
  const end = boundaryFrame + halfFrames;
  if (frame < start || frame >= end) return null;
  return (frame - start) / (2 * halfFrames);
}

/** Peak-at-boundary envelope: exactly 0 at both ends (identity
 *  endpoints, spec §5.2 — sin(π) is 1.2e-16, not 0), 1 on the boundary. */
export function transitionEnvelope(p: number): number {
  if (!Number.isFinite(p) || p <= 0 || p >= 1) return 0;
  return Math.sin(p * Math.PI);
}

// ---------------------------------------------------------------------------
// Handle clamping (spec §4)
// ---------------------------------------------------------------------------

export interface TransitionHandleBudget {
  /** Requested full width in timeline frames. */
  durationFrames: number;
  /** Timeline lengths of the neighbouring segments. */
  prevSegmentFrames: number;
  nextSegmentFrames: number;
  /** Available source handles, expressed in TIMELINE frames (already
   *  divided by segment speed): outgoing post-roll / incoming pre-roll.
   *  Undefined = unbounded (kernel needs no handle, or source is a loop). */
  outHandleFrames?: number;
  inHandleFrames?: number;
}

/**
 * Effective half-width after every clamp: never wider than either
 * neighbour, never wider than the handles the kernel actually consumes.
 * Neighbouring-window overlap is resolved by the caller exactly as
 * `transitionWindows` does today (cap each half at half the gap).
 * Returns 0 when no window survives — the boundary hard-cuts.
 */
export function effectiveTransitionHalfFrames(
  def: TransitionCatalogEntry,
  budget: TransitionHandleBudget,
): number {
  if (
    !Number.isFinite(budget.durationFrames) ||
    !Number.isFinite(budget.prevSegmentFrames) ||
    !Number.isFinite(budget.nextSegmentFrames)
  ) {
    return 0;
  }
  let half = Math.min(
    Math.floor(budget.durationFrames / 2),
    budget.prevSegmentFrames,
    budget.nextSegmentFrames,
  );
  if (def.handleNeed === 'both' || def.handleNeed === 'out') {
    if (budget.outHandleFrames !== undefined) {
      half = Number.isFinite(budget.outHandleFrames)
        ? Math.min(half, Math.floor(budget.outHandleFrames))
        : 0;
    }
  }
  if (def.handleNeed === 'both' || def.handleNeed === 'in') {
    if (budget.inHandleFrames !== undefined) {
      half = Number.isFinite(budget.inHandleFrames)
        ? Math.min(half, Math.floor(budget.inHandleFrames))
        : 0;
    }
  }
  return half >= 1 ? half : 0;
}

// ---------------------------------------------------------------------------
// Background-mode resolution (spec §6.3)
// ---------------------------------------------------------------------------

export interface BackgroundModeContext {
  /** Outgoing / incoming clip has a person-mask background configured. */
  outMasked: boolean;
  inMasked: boolean;
  /** Both backgrounds are the same identity (same catalog id / media URI
   *  and animation settings) — the precondition for `continuity`. */
  sameBackground: boolean;
  /** Mask caches for both sides are ready to render. */
  masksReady: boolean;
}

export interface BackgroundModeResolution {
  mode: TransitionBackgroundMode;
  /** Set when the requested mode could not be honoured; UI may surface it,
   *  rendering proceeds with `mode` regardless. */
  degradedReason?: 'unsupported-by-transition' | 'needs-mask' | 'backgrounds-differ' | 'mask-not-ready';
}

/**
 * Decide the background mode that will actually render. Degradation is
 * always toward `with-clip` (composite each clip, blend finished frames),
 * which is correct for every combination — never toward a black frame,
 * a missing person, or the wrong location.
 */
export function resolveBackgroundMode(
  def: TransitionCatalogEntry,
  requested: TransitionBackgroundMode,
  ctx: BackgroundModeContext,
): BackgroundModeResolution {
  if (!def.backgroundModes.includes(requested)) {
    return { mode: 'with-clip', degradedReason: 'unsupported-by-transition' };
  }
  if (requested === 'with-clip') return { mode: 'with-clip' };
  if (!MASKED_BACKGROUND_MODES.includes(requested)) return { mode: requested };
  if (!ctx.outMasked && !ctx.inMasked) {
    return { mode: 'with-clip', degradedReason: 'needs-mask' };
  }
  if (!ctx.masksReady) {
    return { mode: 'with-clip', degradedReason: 'mask-not-ready' };
  }
  if (requested === 'continuity' && !ctx.sameBackground) {
    return { mode: 'with-clip', degradedReason: 'backgrounds-differ' };
  }
  if (requested === 'background-cut' && !(ctx.outMasked && ctx.inMasked)) {
    // A location jump needs a cut-out person on both sides; with only one
    // masked side the unmasked room would jump too — that is just a cut.
    return { mode: 'with-clip', degradedReason: 'needs-mask' };
  }
  return { mode: requested };
}
