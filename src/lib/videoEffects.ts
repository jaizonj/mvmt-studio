/**
 * Video effects catalog — CapCut-style sustained per-cut effects.
 *
 * Pure catalog + resolution logic, deliberately dependency-free (no React,
 * no native bridge, no EDL import) so the editor picker, preview, export
 * request builder and plain-Node tests all share one contract without
 * import cycles — same discipline as `transitions.ts`.
 *
 * Model:
 * - A cut (segment) carries a stack of `VideoEffectInstance`s. Sustained
 *   effects run for the whole cut by default (`defaultDurationFrames:
 *   null`); Animation in/out effects run for a short window anchored to
 *   the cut start (`anchor: 'start'`) or cut end (`anchor: 'end'`).
 * - `intensity` (0..1) is the universal strength slider every effect
 *   honours. `params` are the effect-specific knobs; the `primary` param
 *   is the one real slider worth surfacing first in the picker (where an
 *   effect has one — pure mixes like `negative` are intensity-only).
 * - `seed` is assigned once when the effect is applied and never
 *   re-rolled by shuffle/render, so glitch/particle layouts are stable
 *   frame-for-frame between preview and export.
 * - Progress/envelope are pure functions of integer frame-in-cut — never
 *   wall clock — so scrubbing into the middle of a window agrees with
 *   playing through it.
 *
 * This module is the catalog contract only: it does not claim a native
 * kernel renders any given kind yet. Renderers consume
 * `resolveVideoEffect` output; kinds without a kernel must be badged by
 * the picker, never silently substituted.
 */

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

export type VideoEffectCategory =
  | 'Motion'
  | 'Glitch'
  | 'Retro'
  | 'Color'
  | 'Distort'
  | 'Particles'
  | 'Overlay'
  | 'Animation';

export const VIDEO_EFFECT_CATEGORIES: readonly VideoEffectCategory[] = [
  'Motion',
  'Glitch',
  'Retro',
  'Color',
  'Distort',
  'Particles',
  'Overlay',
  'Animation',
];

export type VideoEffectKind =
  // Motion
  | 'shake'
  | 'repeat-shake'
  | 'zoom-pulse'
  | 'zoom-punch'
  | 'bounce'
  | 'swing'
  | 'float'
  | 'spin-loop'
  | 'ken-burns'
  | 'whip-move'
  // Glitch
  | 'rgb-split'
  | 'chromatic'
  | 'glitch-blocks'
  | 'vhs'
  | 'scanlines'
  | 'datamosh'
  | 'signal-roll'
  | 'strobe'
  | 'negative-strobe'
  | 'flash-pulse'
  // Retro / Color
  | 'film-grain'
  | 'vignette'
  | 'glow'
  | 'dreamy-blur'
  | 'thermal'
  | 'negative'
  | 'posterize'
  | 'halftone'
  | 'duotone'
  | 'hue-cycle'
  | 'solarize'
  | 'xray'
  // Distort
  | 'fisheye'
  | 'bulge'
  | 'pinch'
  | 'swirl'
  | 'wave'
  | 'ripple'
  | 'kaleidoscope'
  | 'mirror-split'
  | 'four-screens'
  | 'mosaic'
  | 'stretch'
  | 'squeeze'
  | 'tilt-shift'
  | 'radial-blur'
  // Particles / Overlay
  | 'hearts'
  | 'stars'
  | 'confetti'
  | 'snow'
  | 'rain'
  | 'sparkles'
  | 'bokeh'
  | 'embers'
  | 'bubbles'
  | 'petals'
  | 'dust'
  | 'light-leak'
  | 'speed-lines'
  // Animation (in/out)
  | 'fade-in'
  | 'zoom-in'
  | 'slide-in'
  | 'spin-in'
  | 'bounce-in'
  | 'glitch-in'
  | 'fade-out'
  | 'zoom-out'
  | 'slide-out'
  | 'tv-off'
  // Motion (looping)
  | 'pulse'
  | 'heartbeat'
  | 'jitter'
  | 'wobble';

/** Which cut edge a windowed effect hugs when no explicit start is set. */
export type VideoEffectAnchor = 'start' | 'end';

// ---------------------------------------------------------------------------
// Parameters
// ---------------------------------------------------------------------------

export type VideoEffectParamValue = number | string | boolean;

export interface VideoEffectParamSpec {
  key: string;
  label: string;
  kind: 'number' | 'enum' | 'boolean';
  /** Number params: legal range + slider step. Values clamp, never throw. */
  min?: number;
  max?: number;
  step?: number;
  /** Enum params: legal values; anything else falls back to `default`. */
  options?: readonly string[];
  default: VideoEffectParamValue;
  /** The one real slider to surface first in the picker (max one per effect). */
  primary?: boolean;
}

export type VideoEffectParams = Record<string, VideoEffectParamValue>;

const num = (
  key: string,
  label: string,
  def: number,
  primary = false,
  min = 0,
  max = 1,
  step = 0.01,
): VideoEffectParamSpec => ({ key, label, kind: 'number', min, max, step, default: def, primary });

const enm = (
  key: string,
  label: string,
  options: readonly string[],
  def: string,
  primary = false,
): VideoEffectParamSpec => ({ key, label, kind: 'enum', options, default: def, primary });

const DIRECTIONS = ['left', 'right', 'up', 'down'] as const;
const direction = (def: string = 'left', primary = false): VideoEffectParamSpec =>
  enm('direction', 'Direction', DIRECTIONS, def, primary);
const speed = (def: number, primary = false): VideoEffectParamSpec => num('speed', 'Speed', def, primary);
const amount = (def: number, primary = true): VideoEffectParamSpec => num('amount', 'Amount', def, primary);
const count = (def: number): VideoEffectParamSpec => num('count', 'Count', def, true);
const size = (def: number): VideoEffectParamSpec => num('size', 'Size', def);
const curve = (primary = true): VideoEffectParamSpec =>
  enm('curve', 'Curve', ['smooth', 'linear', 'snap'], 'smooth', primary);

// ---------------------------------------------------------------------------
// Catalog entry
// ---------------------------------------------------------------------------

export interface VideoEffectDef {
  kind: VideoEffectKind;
  name: string;
  category: VideoEffectCategory;
  /** One-line character note for the picker. */
  blurb: string;
  /** Ionicons glyph name (e.g. 'flash-outline') for the picker tile. */
  icon: string;
  /** Universal strength the effect is applied at, 0..1. */
  defaultIntensity: number;
  /** Window length in EDL frames (30fps grid), or null = whole cut. */
  defaultDurationFrames: number | null;
  /** Edge a windowed effect hugs absent an explicit start offset. */
  anchor: VideoEffectAnchor;
  params: readonly VideoEffectParamSpec[];
}

const fx = (
  kind: VideoEffectKind,
  name: string,
  category: VideoEffectCategory,
  icon: string,
  blurb: string,
  defaultIntensity: number,
  params: readonly VideoEffectParamSpec[] = [],
  defaultDurationFrames: number | null = null,
): VideoEffectDef => ({
  kind,
  name,
  category,
  blurb,
  icon,
  defaultIntensity,
  defaultDurationFrames,
  anchor: kind.endsWith('-out') || kind === 'tv-off' ? 'end' : 'start',
  params,
});

export const VIDEO_EFFECT_CATALOG: readonly VideoEffectDef[] = [
  // -- Motion -------------------------------------------------------------
  fx('shake', 'Shake', 'Motion', 'move-outline', 'Hard camera shake, like the bass hit the tripod.', 0.6, [
    speed(0.6, true),
    num('roll', 'Roll', 0.3),
  ]),
  fx('repeat-shake', 'Repeat Shake', 'Motion', 'repeat-outline', 'Rhythmic shake that snaps back on every hit.', 0.6, [
    num('repeats', 'Repeats', 4, true, 2, 8, 1),
    speed(0.5),
  ]),
  fx('zoom-pulse', 'Zoom Pulse', 'Motion', 'resize-outline', 'Breathing zoom in and out on a loop.', 0.55, [
    amount(0.5),
    speed(0.5),
  ]),
  fx('zoom-punch', 'Zoom Punch', 'Motion', 'expand-outline', 'Fast punch-in that settles back, over and over.', 0.7, [
    amount(0.7),
    num('snap', 'Snap', 0.8),
  ]),
  fx('bounce', 'Bounce', 'Motion', 'basketball-outline', 'Frame bounces like it is riding the beat.', 0.6, [
    num('height', 'Height', 0.6, true),
    speed(0.5),
  ]),
  fx('swing', 'Swing', 'Motion', 'swap-horizontal-outline', 'Pendulum sway from the top of the frame.', 0.55, [
    num('angle', 'Angle', 0.5, true),
    speed(0.45),
  ]),
  fx('float', 'Float', 'Motion', 'cloud-outline', 'Slow dreamy drift, handheld in zero gravity.', 0.5, [
    num('drift', 'Drift', 0.5, true),
    speed(0.35),
  ]),
  fx('spin-loop', 'Spin Loop', 'Motion', 'sync-outline', 'Continuous rotation, seamless loop.', 0.6, [
    speed(0.5, true),
    enm('direction', 'Direction', ['clockwise', 'counter'], 'clockwise'),
  ]),
  fx('ken-burns', 'Ken Burns', 'Motion', 'image-outline', 'Slow push-in or pull-back across the cut.', 0.5, [
    num('zoom', 'Zoom', 0.5, true),
    enm('mode', 'Mode', ['in', 'out'], 'in'),
  ]),
  fx('whip-move', 'Whip Move', 'Motion', 'play-forward-outline', 'Whip-pan smear that keeps snapping across.', 0.7, [
    num('distance', 'Distance', 0.7, true),
    direction('left'),
    num('blur', 'Motion blur', 0.6),
  ]),
  fx('pulse', 'Pulse', 'Motion', 'disc-outline', 'Soft scale pulse, steady as a metronome.', 0.5, [
    amount(0.5),
    speed(0.5),
  ]),
  fx('heartbeat', 'Heartbeat', 'Motion', 'pulse-outline', 'Double-thump zoom, lub-dub on loop.', 0.6, [
    amount(0.6),
    num('rate', 'Rate', 0.5),
  ]),
  fx('jitter', 'Jitter', 'Motion', 'thunderstorm-outline', 'Nervous micro-jumps, never sitting still.', 0.55, [
    amount(0.5),
    speed(0.8),
  ]),
  fx('wobble', 'Wobble', 'Motion', 'analytics-outline', 'Jelly wobble through the whole frame.', 0.55, [
    amount(0.5),
    speed(0.5),
  ]),

  // -- Glitch -------------------------------------------------------------
  fx('rgb-split', 'RGB Split', 'Glitch', 'color-filter-outline', 'Channels torn apart into red and cyan ghosts.', 0.65, [
    num('offset', 'Offset', 0.6, true),
    enm('axis', 'Axis', ['horizontal', 'vertical', 'diagonal'], 'horizontal'),
  ]),
  fx('chromatic', 'Chromatic', 'Glitch', 'prism-outline', 'Lens fringing that grows toward the edges.', 0.55, [
    num('offset', 'Offset', 0.5, true),
    num('falloff', 'Edge falloff', 0.5),
  ]),
  fx('glitch-blocks', 'Glitch Blocks', 'Glitch', 'grid-outline', 'Digital blocks tear and scramble the picture.', 0.65, [
    amount(0.6),
    num('blockSize', 'Block size', 0.5),
    speed(0.7),
  ]),
  fx('datamosh', 'Datamosh', 'Glitch', 'layers-outline', 'Pixels smear and melt between frames.', 0.7, [
    amount(0.7),
    num('smear', 'Smear', 0.6),
  ]),
  fx('signal-roll', 'Signal Roll', 'Glitch', 'tv-outline', 'Picture rolls with a torn sync bar, bad antenna.', 0.6, [
    speed(0.5, true),
    num('tear', 'Tear', 0.5),
  ]),
  fx('strobe', 'Strobe', 'Glitch', 'flash-outline', 'Club strobe flashing to black.', 0.7, [
    num('rate', 'Rate', 0.6, true),
    num('darkness', 'Darkness', 0.85),
  ]),
  fx('negative-strobe', 'Negative Strobe', 'Glitch', 'contrast-outline', 'Strobe that flips to negative on every flash.', 0.7, [
    num('rate', 'Rate', 0.6, true),
  ]),
  fx('flash-pulse', 'Flash Pulse', 'Glitch', 'flash', 'White flash breathing over the cut.', 0.6, [
    amount(0.7),
    speed(0.5),
    enm('color', 'Colour', ['white', 'warm', 'black'], 'white'),
  ]),

  // -- Retro --------------------------------------------------------------
  fx('vhs', 'VHS', 'Retro', 'videocam-outline', 'Tape tracking errors, noise and colour bleed.', 0.65, [
    num('tracking', 'Tracking', 0.6, true),
    num('noise', 'Noise', 0.5),
    num('bleed', 'Colour bleed', 0.5),
  ]),
  fx('scanlines', 'Scanlines', 'Retro', 'reorder-three-outline', 'CRT scanlines over everything.', 0.55, [
    num('density', 'Density', 0.5, true),
    num('darkness', 'Darkness', 0.6),
  ]),
  fx('film-grain', 'Film Grain', 'Retro', 'film-outline', 'Living grain, shot-on-film texture.', 0.45, [
    amount(0.5),
    size(0.4),
  ]),
  fx('halftone', 'Halftone', 'Retro', 'apps-outline', 'Printed dot screen, comic-book ink.', 0.6, [
    num('dotSize', 'Dot size', 0.5, true),
    num('contrast', 'Contrast', 0.5),
  ]),

  // -- Color --------------------------------------------------------------
  fx('glow', 'Glow', 'Color', 'bulb-outline', 'Highlights bloom into a soft halo.', 0.55, [
    amount(0.6),
    num('radius', 'Radius', 0.5),
  ]),
  fx('dreamy-blur', 'Dreamy Blur', 'Color', 'moon-outline', 'Soft-focus haze, memory-sequence look.', 0.55, [
    amount(0.6),
    num('glow', 'Glow', 0.5),
  ]),
  fx('thermal', 'Thermal', 'Color', 'thermometer-outline', 'Heat-camera false colour.', 0.85, [
    enm('palette', 'Palette', ['iron', 'rainbow', 'arctic'], 'iron', true),
    num('contrast', 'Contrast', 0.5),
  ]),
  fx('negative', 'Negative', 'Color', 'invert-mode-outline', 'Full colour inversion, film negative.', 1),
  fx('posterize', 'Posterize', 'Color', 'color-palette-outline', 'Colours crushed into flat bands.', 0.8, [
    num('levels', 'Levels', 5, true, 2, 12, 1),
  ]),
  fx('duotone', 'Duotone', 'Color', 'color-wand-outline', 'Two-colour print, shadows to highlights.', 0.85, [
    num('shadowHue', 'Shadow hue', 0.55, true),
    num('highlightHue', 'Highlight hue', 0.08),
    num('contrast', 'Contrast', 0.5),
  ]),
  fx('hue-cycle', 'Hue Cycle', 'Color', 'color-fill-outline', 'Colours rotate through the spectrum.', 0.7, [
    speed(0.4, true),
    num('range', 'Range', 0.8),
  ]),
  fx('solarize', 'Solarize', 'Color', 'partly-sunny-outline', 'Tones flip past a threshold, darkroom accident.', 0.8, [
    num('threshold', 'Threshold', 0.5, true),
  ]),
  fx('xray', 'X-Ray', 'Color', 'scan-outline', 'Inverted monochrome, bones-and-all.', 0.9, [
    num('contrast', 'Contrast', 0.6, true),
  ]),

  // -- Distort ------------------------------------------------------------
  fx('fisheye', 'Fisheye', 'Distort', 'eye-outline', 'Skate-video bulging wide lens.', 0.65, [amount(0.6)]),
  fx('bulge', 'Bulge', 'Distort', 'balloon-outline', 'Centre balloons toward the camera.', 0.6, [
    amount(0.6),
    num('radius', 'Radius', 0.5),
  ]),
  fx('pinch', 'Pinch', 'Distort', 'contract-outline', 'Centre pinched into a point.', 0.6, [
    amount(0.6),
    num('radius', 'Radius', 0.5),
  ]),
  fx('swirl', 'Swirl', 'Distort', 'reload-outline', 'Frame twisted around its centre.', 0.6, [
    amount(0.6),
    num('radius', 'Radius', 0.6),
  ]),
  fx('wave', 'Wave', 'Distort', 'water-outline', 'Rolling wave through the picture.', 0.55, [
    amount(0.5),
    num('wavelength', 'Wavelength', 0.5),
    speed(0.5),
  ]),
  fx('ripple', 'Ripple', 'Distort', 'radio-outline', 'Pond ripples spreading from the centre.', 0.55, [
    amount(0.5),
    speed(0.5),
    num('rings', 'Rings', 0.5),
  ]),
  fx('kaleidoscope', 'Kaleidoscope', 'Distort', 'flower-outline', 'Mirrored segments, endless symmetry.', 0.75, [
    num('segments', 'Segments', 6, true, 2, 12, 1),
    num('rotation', 'Rotation', 0.3),
  ]),
  fx('mirror-split', 'Mirror Split', 'Distort', 'copy-outline', 'One half mirrored onto the other.', 0.8, [
    enm('mode', 'Mode', ['left-right', 'top-bottom', 'quad'], 'left-right', true),
    num('offset', 'Offset', 0.5),
  ]),
  fx('four-screens', 'Four Screens', 'Distort', 'albums-outline', 'Same cut tiled four-up.', 0.85, [
    num('gap', 'Gap', 0.2, true),
  ]),
  fx('mosaic', 'Mosaic', 'Distort', 'square-outline', 'Pixelated blocks, censored-energy.', 0.65, [
    num('blockSize', 'Block size', 0.5, true),
  ]),
  fx('stretch', 'Stretch', 'Distort', 'swap-vertical-outline', 'Frame stretched tall or wide.', 0.55, [
    amount(0.5),
    enm('axis', 'Axis', ['vertical', 'horizontal'], 'vertical'),
  ]),
  fx('squeeze', 'Squeeze', 'Distort', 'chevron-collapse-outline', 'Frame squeezed in from the sides.', 0.55, [
    amount(0.5),
    enm('axis', 'Axis', ['horizontal', 'vertical'], 'horizontal'),
  ]),
  fx('tilt-shift', 'Tilt Shift', 'Distort', 'camera-outline', 'Miniature blur, one sharp band.', 0.6, [
    num('blur', 'Blur', 0.6, true),
    num('focus', 'Focus band', 0.5),
  ]),
  fx('radial-blur', 'Radial Blur', 'Distort', 'radio-button-off-outline', 'Blur streaking out from the centre.', 0.6, [
    amount(0.6),
    enm('mode', 'Mode', ['zoom', 'spin'], 'zoom'),
  ]),

  // -- Particles ----------------------------------------------------------
  fx('hearts', 'Hearts', 'Particles', 'heart-outline', 'Hearts floating up over the cut.', 0.7, [
    count(0.6),
    size(0.5),
    speed(0.4),
  ]),
  fx('stars', 'Stars', 'Particles', 'star-outline', 'Twinkling stars drifting down.', 0.65, [
    count(0.6),
    size(0.45),
    num('twinkle', 'Twinkle', 0.5),
  ]),
  fx('confetti', 'Confetti', 'Particles', 'sparkles-outline', 'Confetti raining through the frame.', 0.75, [
    count(0.65),
    size(0.5),
    speed(0.5),
  ]),
  fx('snow', 'Snow', 'Particles', 'snow-outline', 'Snowfall with a gentle sideways drift.', 0.65, [
    count(0.6),
    size(0.45),
    num('drift', 'Drift', 0.4),
  ]),
  fx('rain', 'Rain', 'Particles', 'rainy-outline', 'Rain streaks slanting through.', 0.65, [
    count(0.6),
    speed(0.7),
    num('angle', 'Angle', 0.35),
  ]),
  fx('sparkles', 'Sparkles', 'Particles', 'sparkles', 'Glitter sparkles popping on highlights.', 0.65, [
    count(0.55),
    size(0.45),
    num('twinkle', 'Twinkle', 0.6),
  ]),
  fx('bokeh', 'Bokeh', 'Particles', 'ellipse-outline', 'Out-of-focus light orbs floating by.', 0.55, [
    count(0.5),
    size(0.6),
    num('blur', 'Blur', 0.6),
  ]),
  fx('embers', 'Embers', 'Particles', 'flame-outline', 'Embers rising like a campfire.', 0.65, [
    count(0.55),
    size(0.4),
    speed(0.45),
  ]),
  fx('bubbles', 'Bubbles', 'Particles', 'beaker-outline', 'Bubbles wobbling upward.', 0.6, [
    count(0.55),
    size(0.5),
    speed(0.4),
  ]),
  fx('petals', 'Petals', 'Particles', 'leaf-outline', 'Petals swaying down on the breeze.', 0.6, [
    count(0.55),
    size(0.5),
    num('sway', 'Sway', 0.5),
  ]),
  fx('dust', 'Dust', 'Particles', 'cloudy-outline', 'Dust motes hanging in the light.', 0.4, [
    count(0.5),
    size(0.35),
    num('drift', 'Drift', 0.3),
  ]),

  // -- Overlay ------------------------------------------------------------
  fx('vignette', 'Vignette', 'Overlay', 'aperture-outline', 'Edges fall off into shadow.', 0.55, [
    amount(0.6),
    num('softness', 'Softness', 0.6),
  ]),
  fx('light-leak', 'Light Leak', 'Overlay', 'sunny-outline', 'Warm film leak washing across a corner.', 0.6, [
    amount(0.7),
    num('warmth', 'Warmth', 0.6),
    speed(0.3),
  ]),
  fx('speed-lines', 'Speed Lines', 'Overlay', 'speedometer-outline', 'Anime speed lines bursting past.', 0.65, [
    amount(0.6),
    num('length', 'Length', 0.6),
    enm('mode', 'Mode', ['radial', 'horizontal'], 'radial'),
  ]),

  // -- Animation (in/out windows, ~15 frames) -----------------------------
  fx('fade-in', 'Fade In', 'Animation', 'log-in-outline', 'Cut fades up from black.', 1, [curve()], 15),
  fx('zoom-in', 'Zoom In', 'Animation', 'search-outline', 'Cut zooms in and settles.', 0.8, [
    amount(0.6),
    curve(false),
  ], 15),
  fx('slide-in', 'Slide In', 'Animation', 'arrow-forward-outline', 'Cut slides in from an edge.', 0.85, [
    direction('left', true),
    num('distance', 'Distance', 0.7),
  ], 15),
  fx('spin-in', 'Spin In', 'Animation', 'refresh-circle-outline', 'Cut spins in and lands square.', 0.8, [
    num('turns', 'Turns', 0.5, true),
    enm('direction', 'Direction', ['clockwise', 'counter'], 'clockwise'),
  ], 18),
  fx('bounce-in', 'Bounce In', 'Animation', 'arrow-down-outline', 'Cut drops in with a bounce.', 0.85, [
    num('height', 'Height', 0.6, true),
    num('bounces', 'Bounces', 3, false, 1, 5, 1),
  ], 18),
  fx('glitch-in', 'Glitch In', 'Animation', 'bug-outline', 'Cut tears in through digital glitch.', 0.85, [
    amount(0.8),
    num('offset', 'RGB offset', 0.6),
  ], 12),
  fx('fade-out', 'Fade Out', 'Animation', 'log-out-outline', 'Cut fades down to black.', 1, [curve()], 15),
  fx('zoom-out', 'Zoom Out', 'Animation', 'remove-circle-outline', 'Cut zooms away and shrinks.', 0.8, [
    amount(0.6),
    curve(false),
  ], 15),
  fx('slide-out', 'Slide Out', 'Animation', 'arrow-back-outline', 'Cut slides off an edge.', 0.85, [
    direction('right', true),
    num('distance', 'Distance', 0.7),
  ], 15),
  fx('tv-off', 'TV Off', 'Animation', 'power-outline', 'Picture collapses to a line, then a dot.', 0.9, [
    num('glow', 'Dot glow', 0.7, true),
  ], 12),
];

export const VIDEO_EFFECT_BY_KIND: ReadonlyMap<VideoEffectKind, VideoEffectDef> = new Map(
  VIDEO_EFFECT_CATALOG.map((e) => [e.kind, e]),
);

export const VIDEO_EFFECT_KINDS: readonly VideoEffectKind[] = VIDEO_EFFECT_CATALOG.map((e) => e.kind);

export function getVideoEffectDef(kind: VideoEffectKind): VideoEffectDef {
  const found = VIDEO_EFFECT_BY_KIND.get(kind);
  if (!found) throw new Error(`Unknown video effect kind: ${kind}`);
  return found;
}

export function isVideoEffectKind(value: unknown): value is VideoEffectKind {
  return typeof value === 'string' && VIDEO_EFFECT_BY_KIND.has(value as VideoEffectKind);
}

export function videoEffectsInCategory(category: VideoEffectCategory): VideoEffectDef[] {
  return VIDEO_EFFECT_CATALOG.filter((e) => e.category === category);
}

/** The primary slider spec for a kind, if it has a real one. */
export function primaryVideoEffectParam(
  kind: VideoEffectKind,
): VideoEffectParamSpec | undefined {
  return getVideoEffectDef(kind).params.find((p) => p.primary);
}

// ---------------------------------------------------------------------------
// Stored instance + resolved form
// ---------------------------------------------------------------------------

/**
 * What a segment stores per applied effect. Sparse: absent
 * `startOffsetFrames` means the catalog anchor (cut start, or cut end for
 * out-effects), absent `durationFrames` means the catalog default (null
 * default = whole cut), absent `params` means catalog defaults.
 */
export interface VideoEffectInstance {
  id: string;
  kind: VideoEffectKind;
  /** Universal strength, 0..1. */
  intensity: number;
  /** Frames from cut start where the window begins. Absent = anchor. */
  startOffsetFrames?: number;
  /** Window length in frames. Absent = catalog default / whole cut. */
  durationFrames?: number;
  /** Deterministic noise seed; assigned once, never re-rolled. */
  seed: number;
  params?: VideoEffectParams;
}

/** Fully-defaulted effect the preview/export request carries. */
export interface ResolvedVideoEffect {
  id: string;
  kind: VideoEffectKind;
  name: string;
  category: VideoEffectCategory;
  intensity: number;
  /** Concrete window start, frames from cut start. */
  startOffsetFrames: number;
  /** Concrete window length, or null when the cut length is unknown and
   *  the effect runs whole-cut. */
  durationFrames: number | null;
  /** Exclusive window end, or null when duration is unresolved. */
  endOffsetFrames: number | null;
  seed: number;
  /** Complete param set: every catalog key present, clamped. */
  params: VideoEffectParams;
}

/** Stacking cap per cut — preview cost guard, oldest effects win. */
export const MAX_VIDEO_EFFECTS_PER_CUT = 8;
export const MIN_VIDEO_EFFECT_DURATION_FRAMES = 1;
export const MAX_VIDEO_EFFECT_DURATION_FRAMES = 3600;

const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

const sanitizeSeed = (v: unknown): number =>
  finite(v) ? Math.floor(Math.abs(v)) % 2_147_483_647 : 0;

/** Deterministic seed for a newly applied effect (FNV-1a over the cut
 *  identity + kind + optional salt). Same cut + kind → same layout. */
export function videoEffectSeedForCut(cutId: string, kind: VideoEffectKind, salt = 0): number {
  let hash = 0x811c9dc5;
  const text = `${cutId}:${kind}:${salt}`;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % 2_147_483_647;
}

/** Complete, clamped param set for a def: unknown keys dropped,
 *  missing/invalid values replaced by catalog defaults. */
export function sanitizeVideoEffectParams(
  def: VideoEffectDef,
  raw: VideoEffectParams | undefined,
): VideoEffectParams {
  const out: VideoEffectParams = {};
  for (const spec of def.params) {
    const value = raw?.[spec.key];
    if (spec.kind === 'number') {
      out[spec.key] = finite(value)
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
 * Untrusted stored value → clean instance, or undefined when the kind is
 * unknown (the effect is dropped, the cut renders without it — never a
 * silent substitution). Numeric fields clamp; params complete to the
 * catalog set so downstream code never re-checks keys.
 */
export function sanitizeVideoEffect(raw: unknown): VideoEffectInstance | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (!isVideoEffectKind(r.kind)) return undefined;
  const def = getVideoEffectDef(r.kind);
  const seed = sanitizeSeed(r.seed);
  const instance: VideoEffectInstance = {
    id: typeof r.id === 'string' && r.id.length > 0 ? r.id : `${def.kind}-${seed}`,
    kind: def.kind,
    intensity: finite(r.intensity) ? clamp(r.intensity, 0, 1) : def.defaultIntensity,
    seed,
    params: sanitizeVideoEffectParams(
      def,
      r.params && typeof r.params === 'object' ? (r.params as VideoEffectParams) : undefined,
    ),
  };
  if (finite(r.startOffsetFrames)) {
    instance.startOffsetFrames = Math.max(0, Math.round(r.startOffsetFrames));
  }
  if (finite(r.durationFrames)) {
    instance.durationFrames = clamp(
      Math.round(r.durationFrames),
      MIN_VIDEO_EFFECT_DURATION_FRAMES,
      MAX_VIDEO_EFFECT_DURATION_FRAMES,
    );
  }
  return instance;
}

/** Untrusted stored list → clean stack: unknown kinds dropped, duplicate
 *  ids keep the first, capped at MAX_VIDEO_EFFECTS_PER_CUT. */
export function sanitizeVideoEffects(raw: unknown): VideoEffectInstance[] {
  if (!Array.isArray(raw)) return [];
  const out: VideoEffectInstance[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const instance = sanitizeVideoEffect(entry);
    if (!instance || seen.has(instance.id)) continue;
    seen.add(instance.id);
    out.push(instance);
    if (out.length >= MAX_VIDEO_EFFECTS_PER_CUT) break;
  }
  return out;
}

export interface CreateVideoEffectOptions {
  id?: string;
  intensity?: number;
  startOffsetFrames?: number;
  durationFrames?: number;
  seed?: number;
  params?: VideoEffectParams;
}

/** New instance at catalog defaults, with optional overrides. Pass a
 *  unique `id`/`seed` (see `videoEffectSeedForCut`) when stacking the
 *  same kind twice on one cut. */
export function createVideoEffect(
  kind: VideoEffectKind,
  options: CreateVideoEffectOptions = {},
): VideoEffectInstance {
  const def = getVideoEffectDef(kind);
  const seed = sanitizeSeed(options.seed ?? videoEffectSeedForCut('', kind));
  const instance: VideoEffectInstance = {
    id: options.id && options.id.length > 0 ? options.id : `${kind}-${seed}`,
    kind,
    intensity: finite(options.intensity)
      ? clamp(options.intensity, 0, 1)
      : def.defaultIntensity,
    seed,
    params: sanitizeVideoEffectParams(def, options.params),
  };
  if (finite(options.startOffsetFrames)) {
    instance.startOffsetFrames = Math.max(0, Math.round(options.startOffsetFrames));
  }
  if (finite(options.durationFrames)) {
    instance.durationFrames = clamp(
      Math.round(options.durationFrames),
      MIN_VIDEO_EFFECT_DURATION_FRAMES,
      MAX_VIDEO_EFFECT_DURATION_FRAMES,
    );
  }
  return instance;
}

// ---------------------------------------------------------------------------
// Window / progress / envelope — pure functions of frame-in-cut
// ---------------------------------------------------------------------------

/** Minimal shape the window maths needs; instances and resolved effects
 *  both satisfy it. */
export interface VideoEffectWindowInput {
  kind: VideoEffectKind;
  startOffsetFrames?: number;
  durationFrames?: number | null;
}

export interface VideoEffectWindow {
  /** Inclusive window start, frames from cut start. */
  startFrame: number;
  /** Exclusive window end. */
  endFrame: number;
  durationFrames: number;
}

/**
 * Concrete window inside a cut of `cutDurationFrames`, or null when the
 * cut has no frames or the window falls entirely outside it. Explicit
 * start/duration win; otherwise the catalog default duration applies,
 * anchored to the cut start (in/sustained) or cut end (out). Whole-cut
 * effects span [0, cutDurationFrames). Windows clamp into the cut, so a
 * 15-frame fade on a 10-frame cut is a 10-frame fade.
 */
export function videoEffectWindow(
  effect: VideoEffectWindowInput,
  cutDurationFrames: number,
): VideoEffectWindow | null {
  if (!finite(cutDurationFrames) || cutDurationFrames < 1) return null;
  if (!isVideoEffectKind(effect.kind)) return null;
  const cut = Math.floor(cutDurationFrames);
  const def = getVideoEffectDef(effect.kind);
  const rawDuration = finite(effect.durationFrames)
    ? Math.round(effect.durationFrames)
    : def.defaultDurationFrames;
  const duration = rawDuration === null ? cut : clamp(rawDuration, 1, cut);
  let start: number;
  if (finite(effect.startOffsetFrames)) {
    start = Math.round(effect.startOffsetFrames);
  } else if (def.anchor === 'end') {
    start = cut - duration;
  } else {
    start = 0;
  }
  start = clamp(start, 0, cut);
  const end = Math.min(cut, start + duration);
  if (end <= start) return null;
  return { startFrame: start, endFrame: end, durationFrames: end - start };
}

/**
 * Raw progress 0..1 at an integer frame-in-cut, or null outside the
 * window. Half-open [start, end): the frame before the window is exactly
 * unaffected, progress never quite reaches 1 inside it — renderers that
 * need a landed end state clamp at the window edge themselves.
 */
export function videoEffectProgressAtFrame(
  effect: VideoEffectWindowInput,
  frameInCut: number,
  cutDurationFrames: number,
): number | null {
  if (!finite(frameInCut)) return null;
  const win = videoEffectWindow(effect, cutDurationFrames);
  if (!win) return null;
  const frame = Math.floor(frameInCut);
  if (frame < win.startFrame || frame >= win.endFrame) return null;
  return (frame - win.startFrame) / win.durationFrames;
}

const smoothstep = (t: number): number => {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};

/**
 * Strength multiplier 0..1 at a frame-in-cut: how strongly the effect
 * applies there (multiply by `intensity` for the final amount).
 *
 * Sustained/windowed effects ramp in and out over `fadeFrames`
 * (smoothstep, capped at half the window) so a window starting or
 * ending mid-cut never pops. Animation in/out effects return exactly 1
 * inside their window — their own progress curve is the ramp, and
 * double-easing would wash the move out. Outside the window: 0.
 */
export function videoEffectEnvelopeAtFrame(
  effect: VideoEffectWindowInput,
  frameInCut: number,
  cutDurationFrames: number,
  fadeFrames = 3,
): number {
  if (!finite(frameInCut)) return 0;
  const win = videoEffectWindow(effect, cutDurationFrames);
  if (!win) return 0;
  const frame = Math.floor(frameInCut);
  if (frame < win.startFrame || frame >= win.endFrame) return 0;
  if (getVideoEffectDef(effect.kind).category === 'Animation') return 1;
  const fade = Math.min(
    finite(fadeFrames) ? Math.max(0, Math.floor(fadeFrames)) : 3,
    Math.floor(win.durationFrames / 2),
  );
  if (fade < 1) return 1;
  const into = frame - win.startFrame;
  const remaining = win.endFrame - 1 - frame;
  return Math.min(smoothstep((into + 1) / (fade + 1)), smoothstep((remaining + 1) / (fade + 1)), 1);
}

/**
 * Stored instance → fully-defaulted resolved effect, or undefined for an
 * unknown kind. Pass `cutDurationFrames` to resolve whole-cut durations
 * and end-anchored starts into concrete frames; without it, whole-cut
 * duration/end stay null and out-effects report start 0 with their
 * catalog duration (callers rendering a real cut should pass the length).
 */
export function resolveVideoEffect(
  instance: VideoEffectInstance | undefined,
  cutDurationFrames?: number,
): ResolvedVideoEffect | undefined {
  const clean = sanitizeVideoEffect(instance);
  if (!clean) return undefined;
  const def = getVideoEffectDef(clean.kind);
  const win =
    cutDurationFrames !== undefined ? videoEffectWindow(clean, cutDurationFrames) : null;
  const durationFrames = win
    ? win.durationFrames
    : (clean.durationFrames ?? def.defaultDurationFrames);
  const startOffsetFrames = win ? win.startFrame : (clean.startOffsetFrames ?? 0);
  return {
    id: clean.id,
    kind: clean.kind,
    name: def.name,
    category: def.category,
    intensity: clean.intensity,
    startOffsetFrames,
    durationFrames,
    endOffsetFrames: durationFrames === null ? null : startOffsetFrames + durationFrames,
    seed: clean.seed,
    params: clean.params ?? sanitizeVideoEffectParams(def, undefined),
  };
}

/** Resolve a whole stack, dropping unknown kinds. */
export function resolveVideoEffects(
  instances: readonly VideoEffectInstance[] | undefined,
  cutDurationFrames?: number,
): ResolvedVideoEffect[] {
  if (!instances) return [];
  const out: ResolvedVideoEffect[] = [];
  for (const instance of sanitizeVideoEffects(instances)) {
    const resolved = resolveVideoEffect(instance, cutDurationFrames);
    if (resolved) out.push(resolved);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Pure apply helpers — segment-like objects, never mutate the input
// ---------------------------------------------------------------------------

/** Structural shape of a cut carrying effects. The real EDL segment
 *  satisfies this once it stores `videoEffects`; helpers stay generic so
 *  this module never imports the EDL. */
export interface VideoEffectSegmentLike {
  videoEffects?: readonly VideoEffectInstance[];
}

/** Clean stack currently on a segment (sanitized copy). */
export function segmentVideoEffects(
  segment: VideoEffectSegmentLike | undefined,
): VideoEffectInstance[] {
  return sanitizeVideoEffects(segment?.videoEffects);
}

export function segmentHasVideoEffect(
  segment: VideoEffectSegmentLike | undefined,
  kind: VideoEffectKind,
): boolean {
  return segmentVideoEffects(segment).some((e) => e.kind === kind);
}

/**
 * New segment with `effect` applied: same-id instance is replaced in
 * place (re-applying adjusts rather than stacks), new ids append up to
 * the per-cut cap. Accepts a kind for the common picker tap. An invalid
 * effect returns the segment unchanged (same reference).
 */
export function applyVideoEffectToSegment<T extends VideoEffectSegmentLike>(
  segment: T,
  effect: VideoEffectInstance | VideoEffectKind,
  options: CreateVideoEffectOptions = {},
): T {
  const instance =
    typeof effect === 'string'
      ? isVideoEffectKind(effect)
        ? createVideoEffect(effect, options)
        : undefined
      : sanitizeVideoEffect(effect);
  if (!instance) return segment;
  const current = segmentVideoEffects(segment);
  const existing = current.findIndex((e) => e.id === instance.id);
  let next: VideoEffectInstance[];
  if (existing >= 0) {
    next = current.slice();
    next[existing] = instance;
  } else if (current.length >= MAX_VIDEO_EFFECTS_PER_CUT) {
    return segment;
  } else {
    next = [...current, instance];
  }
  return { ...segment, videoEffects: next };
}

/** New segment with one instance (by id) removed. */
export function removeVideoEffectFromSegment<T extends VideoEffectSegmentLike>(
  segment: T,
  effectId: string,
): T {
  const current = segmentVideoEffects(segment);
  const next = current.filter((e) => e.id !== effectId);
  if (next.length === current.length) return segment;
  return { ...segment, videoEffects: next };
}

/** New segment with every instance of a kind removed. */
export function removeVideoEffectKindFromSegment<T extends VideoEffectSegmentLike>(
  segment: T,
  kind: VideoEffectKind,
): T {
  const current = segmentVideoEffects(segment);
  const next = current.filter((e) => e.kind !== kind);
  if (next.length === current.length) return segment;
  return { ...segment, videoEffects: next };
}

/** Picker tap semantics: kind present → remove it; absent → apply at
 *  catalog defaults. */
export function toggleVideoEffectOnSegment<T extends VideoEffectSegmentLike>(
  segment: T,
  kind: VideoEffectKind,
  options: CreateVideoEffectOptions = {},
): T {
  return segmentHasVideoEffect(segment, kind)
    ? removeVideoEffectKindFromSegment(segment, kind)
    : applyVideoEffectToSegment(segment, kind, options);
}

/** New segment with one instance patched (intensity/params/window).
 *  `id` and `kind` are identity — patches to them are ignored. */
export function updateVideoEffectOnSegment<T extends VideoEffectSegmentLike>(
  segment: T,
  effectId: string,
  patch: Partial<Omit<VideoEffectInstance, 'id' | 'kind'>>,
): T {
  const current = segmentVideoEffects(segment);
  const index = current.findIndex((e) => e.id === effectId);
  if (index < 0) return segment;
  const merged = sanitizeVideoEffect({
    ...current[index],
    ...patch,
    id: current[index].id,
    kind: current[index].kind,
    params: { ...current[index].params, ...patch.params },
  });
  if (!merged) return segment;
  const next = current.slice();
  next[index] = merged;
  return { ...segment, videoEffects: next };
}

/** New segment with the whole stack cleared. */
export function clearVideoEffectsFromSegment<T extends VideoEffectSegmentLike>(segment: T): T {
  if (!segment.videoEffects || segment.videoEffects.length === 0) return segment;
  return { ...segment, videoEffects: [] };
}
