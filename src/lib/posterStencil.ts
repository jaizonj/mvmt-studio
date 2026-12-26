/**
 * Person render effects (Editor → Background → Person).
 *
 * How the masked person themselves is rendered over the replacement
 * background (poster, location, photo or video plate):
 *
 *   'normal'       — the person as filmed (light-matched). Default;
 *                    stored config omits `render` entirely, and the
 *                    bridge payload omits it too (byte-identical to
 *                    the pre-feature shape).
 *   'silhouette'   — one solid colour (the colour picker value),
 *                    shape only. No facial/clothing detail at all.
 *   'stencil'      — high-contrast posterize: foreground luminance is
 *                    contrasted around `threshold` and quantised into
 *                    `levels` flat bands (2 = pure two-tone stencil),
 *                    each band mapped shadow → highlight colour.
 *   'duotone'      — smooth version: luminance through a gentle
 *                    S-curve, mapped shadow → highlight colour.
 *   'halftone'     — newsprint dots: luminance → ink coverage, dots
 *                    of `halftoneInkColor` on `halftonePaperColor`
 *                    inside the matte (dot grid `halftoneDotSize` px
 *                    at 1080 canvas width, rotated `halftoneAngle`°).
 *   'neon-outline' — person as filmed, ringed by a `neonColor`
 *                    outline (`neonOutlineWidth`) with an outer glow
 *                    (`neonGlowRadius` / `neonGlowIntensity`).
 *   'rgb-split'    — person as filmed with the red/blue channels
 *                    shifted ±`rgbOffset` px (at 1080w) along
 *                    `rgbAngle`° (green stays put) — chromatic fringe.
 *   'posterize'    — luminance quantised into `levels` bands, each
 *                    band a flat `posterizePalette` colour (bands
 *                    sample the palette stops, darkest → lightest).
 *   'ink-splatter' — person as filmed, matte edge dissolving into
 *                    deterministic `splatterColor` ink droplets:
 *                    `splatterAmount` = how far the erosion eats in /
 *                    how far droplets scatter, `splatterScale` =
 *                    droplet size multiplier. No randomness / time —
 *                    a fixed hash of position, so preview == export.
 *   'sticker'      — person as filmed with a die-cut outline ring
 *                    (`stickerOutlineColor`, `stickerOutlineWidth` px
 *                    at 1080w) hugging the matte.
 *   'echo-clone'   — `echoCount` solid `echoColor` silhouette clones
 *                    trailing behind the person as filmed, each step
 *                    offset (`echoOffsetX`, `echoOffsetY`) px at 1080w
 *                    from the previous, fading from `echoOpacity`.
 *
 * Outline effects (2026-12-26, mask outline contract): the person
 * as filmed over the ORIGINAL room plate (backgrounds.ts forces
 * kind 'blurred', blur 0, dim 0 — the exact plate, untouched),
 * with graphics drawn on/around the matte edge. All twelve reuse
 * the existing config fields — `neonColor` is the primary graphic
 * colour, `neonOutlineWidth` the ring/stroke width, the glow pair
 * the outer glow — plus the per-mode alias fields their defaults
 * tune (splatter density for hearts/scribble, echo trail for
 * freeze-ghost/sparkle-trail, rgbOffset for rgb-outline,
 * halftoneDotSize for dotted-contour):
 *   'hearts'           — heart shapes scattered along the outline
 *   'chalk-outline'    — rough white chalk stroke on the edge
 *   'freeze-ghost'     — translucent frozen silhouette echoes
 *   'scribble'         — frantic scribbled stroke around the edge
 *   'doodle'           — playful hand-drawn doodle stroke + marks
 *   'rgb-outline'      — red/blue offset outline rings
 *   'dotted-contour'   — dotted line tracing the contour
 *   'flame-outline'    — flame licks rising off the outline
 *   'electric-outline' — crackling electric arcs on the edge
 *   'sparkle-trail'    — sparkles trailing the moving outline
 *   'outline-pulse'    — outline ring pulsing in width/glow
 *   'silhouette-flash' — silhouette fill flashing over the person
 * Native mode strings for these twelve are the SAME ids (no
 * short alias); the five older outline-capable modes
 * (neon-outline/sticker/halftone/echo-clone/rgb-split) join them
 * in OUTLINE_EFFECT_MODES for the Mask panel's outline-first list.
 *
 * Inset effects (2026-12-26, reference-video contract): the same
 * clip composited inside itself over the original room plate,
 * per-cut like the outline effects (they join OUTLINE_EFFECT_MODES
 * so a per-cut maskEffect renders over the exact plate). Native
 * mode strings are again the SAME ids. No new config/payload
 * fields — the existing fields alias as: `echoCount` = inset
 * depth / clone count (1..6), `splatterAmount` = inset box scale
 * as a fraction of frame width (0..1), `splatterScale` = zoom
 * speed multiplier over the cut, `echoOffsetX/Y` = inset centre
 * offset px at 1080w, `echoOpacity` = inset opacity, and
 * `neonColor`/`neonOutlineWidth`/glow = the inset border:
 *   'recursive-inset' — the clip smaller inside itself, nested
 *                       `echoCount` deep, the inset zooming over
 *                       the cut (Droste-style, centred by default)
 *   'inset-clone'     — one (or `echoCount`) bordered inset clone
 *                       box of the same clip, offset from centre
 *
 * Clone effects (2026-12-26, clone+opacity contract): the masked
 * person AS FILMED duplicated side-by-side over the plate (per-cut
 * maskEffect renders over the exact original room, like the
 * outline/inset effects — they join OUTLINE_EFFECT_MODES; as a
 * take effect they render over the take's plate). Native mode
 * strings are the SAME ids. No new config/payload fields — the
 * existing fields alias as: `echoCount` = total copies (fixed by
 * the mode: twin/mirror 2, triple 3 — sanitize pins it),
 * `splatterAmount` = centre-to-centre spacing between adjacent
 * copies as a fraction of canvas width (0..1), `splatterScale` =
 * per-copy scale multiplier (payload splatterScale px = 18 x
 * scale, native divides by 18), `echoOffsetX/Y` = whole-group
 * offset px at 1080w, `echoOpacity` = copy opacity (multiplies
 * `opacity`), and `neonColor`/`neonOutlineWidth`/glow = an
 * optional outline ring around each copy. Geometry spec:
 * clonePersonLayers below (mirrored natively). The copies are the
 * SAME take's person unless the segment carries `cloneTakeId`
 * (src/lib/edl.ts) — then the extra copies are that take's masked
 * person (payload background.cloneTakeId/cloneUri), sampled at the
 * same clip-local source time as the main clip.
 *   'twin-clone'      — two copies side-by-side, centred as a pair
 *   'triple-clone'    — three copies in a row, centre copy centred
 *   'mirror-clone'    — a pair, the right copy horizontally flipped
 * ('echo-clone' above is the offset silhouette trail.)

 * Standalone artistic effects (2026-12-26, Mask-tab contract):
 * fourteen more per-cut maskEffects over the ORIGINAL room plate
 * (they join OUTLINE_EFFECT_MODES, so the Mask tab lists them and
 * a cut carrying one renders over the exact plate; as a take
 * effect they render over the take's plate). Native mode strings
 * are the SAME ids. No new config/payload fields — the existing
 * fields alias uniformly (artisticEffectSpec below is the
 * normalised read; native mirrors it):
 *   neonColor = primary graphic/paper/frame/ink colour (payload
 *     `color`), neonOutlineWidth = edge/stroke/frame width px
 *     @1080w, glow pair = outer glow or soft drop-shadow,
 *     splatterAmount = intensity/coverage 0..1 (photo modes:
 *     print scale as a fraction of frame width), splatterScale =
 *     texture/feature scale, echoCount = repeats (steps, traces,
 *     shards, frames, stacked prints), echoOffsetX/Y = repeat /
 *     shadow / peel direction px @1080w, echoOpacity = repeat /
 *     shadow opacity, echoColor = secondary colour,
 *     stickerOutlineColor/Width mirror the frame/die-cut edge,
 *     shadow/highlight = ink/paper tones, threshold/contrast/
 *     levels/softness/invert = tone curve (chalk/spray/halftone/
 *     step-print), halftone* = halftone-dissolve screen,
 *     rgbOffset/rgbAngle = shard facet offset / photo tilt deg.
 *   'torn-paper'       — filmed person on a torn cream paper
 *                        cut-out, ragged edge + lifted shadow
 *   'sticker-peel'     — die-cut sticker, one corner peeling up
 *   'chalk-sketch'     — chalk hatch sketch of the person
 *   'ink-splash'       — ink splash bursting from the silhouette
 *   'halftone-dissolve'— person dissolving into halftone dots
 *   'neon-trace'       — neon line tracing + trailing the outline
 *   'mirror-shard'     — person fractured into mirror shards
 *   'film-strip'       — person repeated down a film strip frame
 *   'spray-stencil'    — spray-paint stencil, overspray grain
 *   'echo-step-print'  — stepped poster-print echo copies
 *   'photo-polaroid'   — instant-photo print, thick bottom frame
 *   'photo-stamp'      — postage-stamp print, perforated edge
 *   'photo-stack'      — fanned stack of photo prints
 *   'outline-flash'    — bright outline flash ring (distinct
 *                        from silhouette-flash's fill flash and
 *                        outline-pulse's breathing ring)
 * (hearts / freeze-ghost / scribble / twin-triple-mirror clone /
 * recursive-inset + inset-clone / silhouette already existed and
 * stay as they are.)
 *
 * This file is the shared spec: config shape, defaults, hydration
 * guard, colour presets for the picker, and the exact tone math.
 * The native record uses different mode ids / field names —
 * personRenderPayload (below) is the single JS→native translation
 * point; never send this config shape across the bridge as-is.
 * The native renderer (modules/mvmt-compositor/ios/
 * PosterStencil.swift) implements the same math and composites
 * through the refined core/soft matte (MaskEdgeQuality.swift), so
 * preview and export are pixel-identical for the same frame/config —
 * the math here exists for UI previews (swatch gradients) and tests.
 * Keep the two in sync. All px sizes are at a 1080-wide canvas;
 * native scales by canvasWidth/1080 so the look is resolution-
 * independent and preview/export agree at any render size.
 *
 * NO-BLEED INVARIANT (native side): for the synthesised-colour modes
 * (silhouette/stencil/duotone/halftone/posterize, echo clones)
 * subject colour comes from luminance only (or a constant) —
 * foreground chroma never reaches the output, so the old room cannot
 * fringe through. The matte core is solid (alpha exactly 1 inside
 * the body), so the background contributes nothing there; only the
 * anti-aliased edge band mixes subject colour with the NEW
 * background. Photo modes (neon-outline/rgb-split/ink-splatter/
 * sticker/echo-clone subject) keep the filmed person inside the
 * matte core exactly like 'normal' — their added graphics (outline,
 * glow, droplets, clones) are synthesised constants outside it.
 */

export type PersonRenderMode =
  | 'normal'
  | 'silhouette'
  | 'stencil'
  | 'duotone'
  | 'halftone'
  | 'neon-outline'
  | 'rgb-split'
  | 'posterize'
  | 'ink-splatter'
  | 'sticker'
  | 'echo-clone'
  | 'hearts'
  | 'chalk-outline'
  | 'freeze-ghost'
  | 'scribble'
  | 'doodle'
  | 'rgb-outline'
  | 'dotted-contour'
  | 'flame-outline'
  | 'electric-outline'
  | 'sparkle-trail'
  | 'outline-pulse'
  | 'silhouette-flash'
  | 'recursive-inset'
  | 'inset-clone'
  | 'twin-clone'
  | 'triple-clone'
  | 'mirror-clone'
  | 'torn-paper'
  | 'sticker-peel'
  | 'chalk-sketch'
  | 'ink-splash'
  | 'halftone-dissolve'
  | 'neon-trace'
  | 'mirror-shard'
  | 'film-strip'
  | 'spray-stencil'
  | 'echo-step-print'
  | 'photo-polaroid'
  | 'photo-stamp'
  | 'photo-stack'
  | 'outline-flash';

/** Every mode that actually restyles the person ('normal' = off). */
export type PersonEffectMode = Exclude<PersonRenderMode, 'normal'>;

export interface PersonRenderConfig {
  mode: PersonRenderMode;
  /** Silhouette fill colour, #RRGGBB (colour picker). */
  color: string;
  /** Stencil/duotone colour for the darkest band / shadows. */
  shadowColor: string;
  /** Stencil/duotone colour for the lightest band / highlights. */
  highlightColor: string;
  /** Luminance pivot 0..1 the contrast curve turns around
   *  (stencil/duotone/halftone/posterize). */
  threshold: number;
  /** Contrast multiplier around the threshold (0.25..4). Stencil
   *  defaults high (hard bands), duotone gentle. */
  contrast: number;
  /** Band count for stencil/posterize, 2..8 (stencil 2 = two-tone). */
  levels: number;
  /** Band/dot-edge anti-aliasing width, fraction of one band
   *  (0..0.5). 0 = razor-hard, higher = softer steps. */
  softness: number;
  /** Swap shadow/highlight (negative stencil); halftone/posterize
   *  invert their tone/palette order the same way. */
  invert: boolean;
  /** Subject opacity over the plate, 0..1 (ghost silhouette < 1). */
  opacity: number;
  /** Halftone dot ink, #RRGGBB. */
  halftoneInkColor: string;
  /** Halftone paper (light areas inside the matte), #RRGGBB. */
  halftonePaperColor: string;
  /** Halftone dot grid pitch, px at 1080 canvas width (4..48). */
  halftoneDotSize: number;
  /** Halftone screen angle, degrees (-90..90; 45 = classic). */
  halftoneAngle: number;
  /** Neon outline + glow colour, #RRGGBB. */
  neonColor: string;
  /** Neon outline ring width, px at 1080w (1..24). */
  neonOutlineWidth: number;
  /** Neon outer-glow falloff radius, px at 1080w (0..80; 0 = none). */
  neonGlowRadius: number;
  /** Neon glow strength at the outline, 0..1. */
  neonGlowIntensity: number;
  /** RGB-split channel shift, px at 1080w (0..48; R +offset, B −offset). */
  rgbOffset: number;
  /** RGB-split axis angle, degrees (-180..180; 0 = horizontal). */
  rgbAngle: number;
  /** Posterize palette stops, darkest → lightest, #RRGGBB each
   *  (2..8 stops). Bands sample the nearest stop, so changing
   *  `levels` never destroys the palette; applying a palette preset
   *  sets levels = stops for exact flat bands. */
  posterizePalette: string[];
  /** Ink-splatter droplet colour, #RRGGBB. */
  splatterColor: string;
  /** Ink-splatter edge erosion / scatter amount, 0..1. */
  splatterAmount: number;
  /** Ink-splatter droplet size multiplier, 0.25..3. */
  splatterScale: number;
  /** Sticker die-cut outline colour, #RRGGBB. */
  stickerOutlineColor: string;
  /** Sticker outline width, px at 1080w (0..48; 0 = no outline). */
  stickerOutlineWidth: number;
  /** Echo clone count behind the subject, 1..6. */
  echoCount: number;
  /** Echo per-step x offset, px at 1080w (-120..120, +right). */
  echoOffsetX: number;
  /** Echo per-step y offset, px at 1080w (-120..120, +down). */
  echoOffsetY: number;
  /** Echo nearest-clone opacity, 0..1 (farther clones fade ×0.65/step). */
  echoOpacity: number;
  /** Echo clone silhouette colour, #RRGGBB. */
  echoColor: string;
}

export const PERSON_RENDER_MODES: readonly PersonRenderMode[] = [
  'normal',
  'silhouette',
  'stencil',
  'duotone',
  'halftone',
  'neon-outline',
  'rgb-split',
  'posterize',
  'ink-splatter',
  'sticker',
  'echo-clone',
  'hearts',
  'chalk-outline',
  'freeze-ghost',
  'scribble',
  'doodle',
  'rgb-outline',
  'dotted-contour',
  'flame-outline',
  'electric-outline',
  'sparkle-trail',
  'outline-pulse',
  'silhouette-flash',
  'recursive-inset',
  'inset-clone',
  'twin-clone',
  'triple-clone',
  'mirror-clone',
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
  'photo-polaroid',
  'photo-stamp',
  'photo-stack',
  'outline-flash',
];

export const PERSON_EFFECT_MODES: readonly PersonEffectMode[] = [
  'silhouette',
  'stencil',
  'duotone',
  'halftone',
  'neon-outline',
  'rgb-split',
  'posterize',
  'ink-splatter',
  'sticker',
  'echo-clone',
  'hearts',
  'chalk-outline',
  'freeze-ghost',
  'scribble',
  'doodle',
  'rgb-outline',
  'dotted-contour',
  'flame-outline',
  'electric-outline',
  'sparkle-trail',
  'outline-pulse',
  'silhouette-flash',
  'recursive-inset',
  'inset-clone',
  'twin-clone',
  'triple-clone',
  'mirror-clone',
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
  'photo-polaroid',
  'photo-stamp',
  'photo-stack',
  'outline-flash',
];

export function isPersonEffectMode(value: unknown): value is PersonEffectMode {
  return (
    typeof value === 'string' &&
    (PERSON_EFFECT_MODES as readonly string[]).includes(value)
  );
}

/**
 * Outline-capable effect modes — the Mask panel's outline-first
 * list (2026-12-26 contract): the twelve outline effects, the
 * two inset effects, plus the five older modes that read as an
 * outline/trail over the original room (neon-outline, sticker,
 * halftone, echo-clone, rgb-split). Order is picker order: new
 * outline effects first, then the insets, then the older five.
 * A per-cut maskEffect in any of these (or outlineOnly) renders
 * over the exact original plate — see backgroundRequestForTake
 * in src/lib/backgrounds.ts.
 */
/** The twelve outline effects added 2026-12-26 (native mode
 *  strings are these same ids). */
export const NEW_OUTLINE_EFFECT_MODES: readonly PersonEffectMode[] = [
  'hearts',
  'chalk-outline',
  'freeze-ghost',
  'scribble',
  'doodle',
  'rgb-outline',
  'dotted-contour',
  'flame-outline',
  'electric-outline',
  'sparkle-trail',
  'outline-pulse',
  'silhouette-flash',
];

/** The two inset effects added 2026-12-26 (native mode strings
 *  are these same ids; alias fields in the file header). */
export const INSET_EFFECT_MODES: readonly PersonEffectMode[] = [
  'recursive-inset',
  'inset-clone',
];

/** The three side-by-side clone effects added 2026-12-26 (native
 *  mode strings are these same ids; alias fields in the file
 *  header). 'echo-clone' is the older offset-trail clone. */
export type CloneEffectMode = 'twin-clone' | 'triple-clone' | 'mirror-clone';

export const CLONE_EFFECT_MODES: readonly CloneEffectMode[] = [
  'twin-clone',
  'triple-clone',
  'mirror-clone',
];

export function isCloneEffectMode(value: unknown): value is CloneEffectMode {
  return (
    typeof value === 'string' &&
    (CLONE_EFFECT_MODES as readonly string[]).includes(value)
  );
}

/** Total person copies a clone mode renders (mode-fixed). */
export const CLONE_COPY_COUNT: Readonly<Record<CloneEffectMode, number>> = {
  'twin-clone': 2,
  'triple-clone': 3,
  'mirror-clone': 2,
};

/** The fourteen standalone artistic effects added 2026-12-26
 *  (native mode strings are these same ids; alias fields in the
 *  file header). Mask-tab first group. */
export type ArtisticEffectMode =
  | 'torn-paper'
  | 'sticker-peel'
  | 'chalk-sketch'
  | 'ink-splash'
  | 'halftone-dissolve'
  | 'neon-trace'
  | 'mirror-shard'
  | 'film-strip'
  | 'spray-stencil'
  | 'echo-step-print'
  | 'photo-polaroid'
  | 'photo-stamp'
  | 'photo-stack'
  | 'outline-flash';

export const ARTISTIC_EFFECT_MODES: readonly ArtisticEffectMode[] = [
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
  'photo-polaroid',
  'photo-stamp',
  'photo-stack',
  'outline-flash',
];

export function isArtisticEffectMode(
  value: unknown,
): value is ArtisticEffectMode {
  return (
    typeof value === 'string' &&
    (ARTISTIC_EFFECT_MODES as readonly string[]).includes(value)
  );
}

/** Every Mask-tab per-cut effect, picker order: artistic first,
 *  then outline, inset, clone, and the older outline-capable
 *  five. Same list as OUTLINE_EFFECT_MODES (kept name). */
export const OUTLINE_EFFECT_MODES: readonly PersonEffectMode[] = [
  ...ARTISTIC_EFFECT_MODES,
  ...NEW_OUTLINE_EFFECT_MODES,
  ...INSET_EFFECT_MODES,
  ...CLONE_EFFECT_MODES,
  'neon-outline',
  'sticker',
  'halftone',
  'echo-clone',
  'rgb-split',
];

export interface MaskTabEffectGroup {
  title: string;
  modes: readonly PersonEffectMode[];
}

/** Mask-tab picker groups (simple UI): artistic, outline,
 *  clone & inset. Union is exactly OUTLINE_EFFECT_MODES. */
export const MASK_TAB_EFFECT_GROUPS: readonly MaskTabEffectGroup[] = [
  { title: 'Artistic', modes: ARTISTIC_EFFECT_MODES },
  {
    title: 'Outline',
    modes: [
      ...NEW_OUTLINE_EFFECT_MODES,
      'neon-outline',
      'sticker',
      'halftone',
      'echo-clone',
      'rgb-split',
    ],
  },
  { title: 'Clone & inset', modes: [...CLONE_EFFECT_MODES, ...INSET_EFFECT_MODES] },
];

export function isOutlineEffectMode(value: unknown): value is PersonEffectMode {
  return (
    typeof value === 'string' &&
    (OUTLINE_EFFECT_MODES as readonly string[]).includes(value)
  );
}

export interface PersonRenderModeMeta {
  mode: PersonRenderMode;
  label: string;
  blurb: string;
}

/** Picker labels/order — Natural first, then every effect. */
export const PERSON_RENDER_MODE_META: readonly PersonRenderModeMeta[] = [
  { mode: 'normal', label: 'Natural', blurb: 'Person as filmed' },
  { mode: 'silhouette', label: 'Silhouette', blurb: 'One solid colour, shape only' },
  { mode: 'stencil', label: 'Stencil', blurb: 'Hard two-tone poster bands' },
  { mode: 'duotone', label: 'Duotone', blurb: 'Smooth shadow-to-highlight wash' },
  { mode: 'halftone', label: 'Halftone', blurb: 'Newsprint ink dots on paper' },
  { mode: 'neon-outline', label: 'Neon', blurb: 'Glowing outline around you' },
  { mode: 'rgb-split', label: 'RGB Split', blurb: 'Chromatic channel fringe' },
  { mode: 'posterize', label: 'Posterize', blurb: 'Flat multi-colour palette bands' },
  { mode: 'ink-splatter', label: 'Splatter', blurb: 'Edges dissolve into ink' },
  { mode: 'sticker', label: 'Sticker', blurb: 'Die-cut outline, peel-and-stick' },
  { mode: 'echo-clone', label: 'Echo', blurb: 'Shadow clones trailing behind' },
  { mode: 'hearts', label: 'Hearts', blurb: 'Hearts scattered along your outline' },
  { mode: 'chalk-outline', label: 'Chalk Outline', blurb: 'Rough chalk stroke tracing you' },
  { mode: 'freeze-ghost', label: 'Freeze Ghost', blurb: 'Frozen ghost echoes behind you' },
  { mode: 'scribble', label: 'Scribble', blurb: 'Frantic scribble around your edge' },
  { mode: 'doodle', label: 'Doodle', blurb: 'Hand-drawn doodle outline and marks' },
  { mode: 'rgb-outline', label: 'RGB Outline', blurb: 'Red and blue offset outline rings' },
  { mode: 'dotted-contour', label: 'Dotted Contour', blurb: 'Dotted line tracing your contour' },
  { mode: 'flame-outline', label: 'Flame Outline', blurb: 'Flames licking off your outline' },
  { mode: 'electric-outline', label: 'Electric Outline', blurb: 'Crackling arcs on your edge' },
  { mode: 'sparkle-trail', label: 'Sparkle Trail', blurb: 'Sparkles trailing your outline' },
  { mode: 'outline-pulse', label: 'Outline Pulse', blurb: 'Pulsing glowing outline ring' },
  { mode: 'silhouette-flash', label: 'Silhouette Flash', blurb: 'Silhouette flashing over you' },
  { mode: 'recursive-inset', label: 'Recursive Inset', blurb: 'You, smaller inside yourself, zooming' },
  { mode: 'inset-clone', label: 'Inset Clone', blurb: 'A bordered clone box of the same clip' },
  { mode: 'twin-clone', label: 'Twin Clone', blurb: 'You, duplicated side by side' },
  { mode: 'triple-clone', label: 'Triple Clone', blurb: 'Three of you in a row' },
  { mode: 'mirror-clone', label: 'Mirror Clone', blurb: 'A flipped twin beside you' },
  { mode: 'torn-paper', label: 'Torn Paper', blurb: 'Torn paper cut-out of you' },
  { mode: 'sticker-peel', label: 'Sticker Peel', blurb: 'Die-cut sticker peeling up' },
  { mode: 'chalk-sketch', label: 'Chalk Sketch', blurb: 'Chalk hatch sketch of you' },
  { mode: 'ink-splash', label: 'Ink Splash', blurb: 'Ink bursting from your shape' },
  { mode: 'halftone-dissolve', label: 'Halftone Fade', blurb: 'Dissolving into halftone dots' },
  { mode: 'neon-trace', label: 'Neon Trace', blurb: 'Neon line tracing your outline' },
  { mode: 'mirror-shard', label: 'Mirror Shard', blurb: 'Fractured into mirror shards' },
  { mode: 'film-strip', label: 'Film Strip', blurb: 'You repeated down a film strip' },
  { mode: 'spray-stencil', label: 'Spray Stencil', blurb: 'Spray-paint stencil with overspray' },
  { mode: 'echo-step-print', label: 'Echo Print', blurb: 'Stepped poster-print echoes' },
  { mode: 'photo-polaroid', label: 'Polaroid', blurb: 'Instant-photo print of you' },
  { mode: 'photo-stamp', label: 'Photo Stamp', blurb: 'Postage-stamp print of you' },
  { mode: 'photo-stack', label: 'Photo Stack', blurb: 'A fanned stack of photo prints' },
  { mode: 'outline-flash', label: 'Outline Flash', blurb: 'Bright flash ring on your outline' },
];

/** Default posterize palette — black/red/orange/cream poster ramp. */
export const DEFAULT_POSTERIZE_PALETTE: readonly string[] = [
  '#101014',
  '#6E1423',
  '#E63946',
  '#F2994A',
  '#F4E9D8',
];

/**
 * Shared base every mode starts from; per-mode defaults override the
 * fields that mode actually uses. A resolved config always carries
 * every field, so switching modes keeps the other modes' tweaks and
 * the bridge payload is one uniform fully-resolved block.
 */
const BASE_DEFAULTS: PersonRenderConfig = {
  mode: 'normal',
  color: '#101014',
  shadowColor: '#0A0A0C',
  highlightColor: '#F4E9D8',
  threshold: 0.5,
  contrast: 1,
  levels: 2,
  softness: 0.15,
  invert: false,
  opacity: 1,
  halftoneInkColor: '#101014',
  halftonePaperColor: '#F4E9D8',
  halftoneDotSize: 14,
  halftoneAngle: 45,
  neonColor: '#FF2E88',
  neonOutlineWidth: 6,
  neonGlowRadius: 28,
  neonGlowIntensity: 0.85,
  rgbOffset: 14,
  rgbAngle: 0,
  posterizePalette: [...DEFAULT_POSTERIZE_PALETTE],
  splatterColor: '#E63946',
  splatterAmount: 0.55,
  splatterScale: 1,
  stickerOutlineColor: '#FFFFFF',
  stickerOutlineWidth: 14,
  echoCount: 3,
  echoOffsetX: -36,
  echoOffsetY: 18,
  echoOpacity: 0.45,
  echoColor: '#2D1B4E',
};

const withMode = (
  mode: PersonRenderMode,
  patch: Partial<PersonRenderConfig>,
): PersonRenderConfig => ({
  ...BASE_DEFAULTS,
  posterizePalette: [...BASE_DEFAULTS.posterizePalette],
  ...patch,
  mode,
});

/** Defaults per mode — what selecting the mode in the UI starts from.
 *  Tuned to the reference vibe: hard black/cream stencil, red ink
 *  splatter + halftone dots, black silhouette over neon colour. */
export const PERSON_RENDER_DEFAULTS: Record<PersonRenderMode, PersonRenderConfig> = {
  normal: withMode('normal', {}),
  silhouette: withMode('silhouette', {}),
  stencil: withMode('stencil', { contrast: 2.2, softness: 0.12 }),
  duotone: withMode('duotone', {
    shadowColor: '#2D1B4E',
    highlightColor: '#FFD9A0',
    contrast: 1.15,
  }),
  halftone: withMode('halftone', { contrast: 1.35, softness: 0.2 }),
  'neon-outline': withMode('neon-outline', {}),
  'rgb-split': withMode('rgb-split', {}),
  posterize: withMode('posterize', { contrast: 1.25, levels: 5, softness: 0.08 }),
  'ink-splatter': withMode('ink-splatter', {}),
  sticker: withMode('sticker', {}),
  'echo-clone': withMode('echo-clone', {}),
  // Outline effects: neonColor/neonOutlineWidth/glow are the
  // primary graphic controls for all twelve (payload primary
  // colour + outlineWidth); the alias fields each mode's native
  // kernel may read (splatter density, echo trail, rgb offset,
  // dot pitch, silhouette fill) are tuned to the same colour/feel
  // so every generic payload field is meaningful for the mode.
  hearts: withMode('hearts', {
    color: '#FF2E88', neonColor: '#FF2E88', splatterColor: '#FF2E88',
    stickerOutlineColor: '#FF2E88', echoColor: '#FF2E88',
    neonOutlineWidth: 8, neonGlowRadius: 18, neonGlowIntensity: 0.5,
    splatterAmount: 0.6, splatterScale: 1.2,
  }),
  'chalk-outline': withMode('chalk-outline', {
    color: '#FFFFFF', neonColor: '#FFFFFF', splatterColor: '#FFFFFF',
    stickerOutlineColor: '#FFFFFF', echoColor: '#FFFFFF',
    neonOutlineWidth: 7, neonGlowRadius: 0, neonGlowIntensity: 0,
    splatterAmount: 0.35, splatterScale: 0.7,
  }),
  'freeze-ghost': withMode('freeze-ghost', {
    color: '#BFE3FF', neonColor: '#BFE3FF', echoColor: '#BFE3FF',
    stickerOutlineColor: '#BFE3FF',
    neonOutlineWidth: 4, neonGlowRadius: 16, neonGlowIntensity: 0.4,
    echoCount: 4, echoOffsetX: -30, echoOffsetY: 10, echoOpacity: 0.5,
    opacity: 0.9,
  }),
  scribble: withMode('scribble', {
    color: '#101014', neonColor: '#101014', splatterColor: '#101014',
    stickerOutlineColor: '#101014',
    neonOutlineWidth: 5, neonGlowRadius: 0, neonGlowIntensity: 0,
    splatterAmount: 0.8, splatterScale: 0.8,
  }),
  doodle: withMode('doodle', {
    color: '#FFE93D', neonColor: '#FFE93D', splatterColor: '#FFE93D',
    stickerOutlineColor: '#FFE93D',
    neonOutlineWidth: 6, neonGlowRadius: 10, neonGlowIntensity: 0.35,
    splatterAmount: 0.5, splatterScale: 1,
  }),
  'rgb-outline': withMode('rgb-outline', {
    color: '#FFFFFF', neonColor: '#FFFFFF', stickerOutlineColor: '#FFFFFF',
    neonOutlineWidth: 6, neonGlowRadius: 14, neonGlowIntensity: 0.45,
    rgbOffset: 16, rgbAngle: 0,
  }),
  'dotted-contour': withMode('dotted-contour', {
    color: '#00E5FF', neonColor: '#00E5FF', halftoneInkColor: '#00E5FF',
    stickerOutlineColor: '#00E5FF',
    neonOutlineWidth: 6, neonGlowRadius: 12, neonGlowIntensity: 0.4,
    halftoneDotSize: 16,
  }),
  'flame-outline': withMode('flame-outline', {
    color: '#FF7E3D', neonColor: '#FF7E3D', splatterColor: '#FF7E3D',
    stickerOutlineColor: '#FF7E3D', echoColor: '#E63946',
    neonOutlineWidth: 9, neonGlowRadius: 36, neonGlowIntensity: 0.9,
    splatterAmount: 0.7, splatterScale: 1.3,
  }),
  'electric-outline': withMode('electric-outline', {
    color: '#00E5FF', neonColor: '#00E5FF', splatterColor: '#00E5FF',
    stickerOutlineColor: '#00E5FF',
    neonOutlineWidth: 5, neonGlowRadius: 32, neonGlowIntensity: 0.95,
    splatterAmount: 0.65, splatterScale: 0.9,
  }),
  'sparkle-trail': withMode('sparkle-trail', {
    color: '#FFE93D', neonColor: '#FFE93D', splatterColor: '#FFE93D',
    stickerOutlineColor: '#FFE93D', echoColor: '#FFE93D',
    neonOutlineWidth: 5, neonGlowRadius: 24, neonGlowIntensity: 0.7,
    splatterAmount: 0.55, splatterScale: 0.8,
    echoCount: 3, echoOffsetX: -28, echoOffsetY: 14, echoOpacity: 0.4,
  }),
  'outline-pulse': withMode('outline-pulse', {
    color: '#FF2E88', neonColor: '#FF2E88', stickerOutlineColor: '#FF2E88',
    neonOutlineWidth: 7, neonGlowRadius: 40, neonGlowIntensity: 0.9,
  }),
  'silhouette-flash': withMode('silhouette-flash', {
    color: '#101014', neonColor: '#101014', echoColor: '#101014',
    stickerOutlineColor: '#FFFFFF',
    neonOutlineWidth: 6, neonGlowRadius: 12, neonGlowIntensity: 0.4,
    opacity: 0.85,
  }),
  // Inset effects: alias fields per the file header — echoCount
  // depth/clones, splatterAmount box scale (fraction of frame
  // width), splatterScale zoom speed, echoOffset centre offset,
  // echoOpacity inset opacity, neon fields the inset border.
  'recursive-inset': withMode('recursive-inset', {
    color: '#FFFFFF', neonColor: '#FFFFFF', echoColor: '#FFFFFF',
    stickerOutlineColor: '#FFFFFF',
    neonOutlineWidth: 6, neonGlowRadius: 18, neonGlowIntensity: 0.35,
    echoCount: 3, echoOffsetX: 0, echoOffsetY: 0, echoOpacity: 1,
    splatterAmount: 0.62, splatterScale: 1.2,
  }),
  'inset-clone': withMode('inset-clone', {
    color: '#FFFFFF', neonColor: '#FFFFFF', echoColor: '#FFFFFF',
    stickerOutlineColor: '#FFFFFF',
    neonOutlineWidth: 8, neonGlowRadius: 12, neonGlowIntensity: 0.3,
    echoCount: 1, echoOffsetX: 96, echoOffsetY: -72, echoOpacity: 1,
    splatterAmount: 0.42, splatterScale: 1,
  }),
  // Clone effects: alias fields per the file header — echoCount
  // total copies (mode-fixed), splatterAmount centre spacing as
  // a fraction of canvas width, splatterScale per-copy scale,
  // echoOffset group offset (centred), echoOpacity copy opacity,
  // neon fields the optional per-copy outline (white, subtle).
  'twin-clone': withMode('twin-clone', {
    color: '#FFFFFF', neonColor: '#FFFFFF', echoColor: '#FFFFFF',
    stickerOutlineColor: '#FFFFFF',
    neonOutlineWidth: 4, neonGlowRadius: 12, neonGlowIntensity: 0.3,
    echoCount: 2, echoOffsetX: 0, echoOffsetY: 0, echoOpacity: 1,
    splatterAmount: 0.42, splatterScale: 0.9,
  }),
  'triple-clone': withMode('triple-clone', {
    color: '#FFFFFF', neonColor: '#FFFFFF', echoColor: '#FFFFFF',
    stickerOutlineColor: '#FFFFFF',
    neonOutlineWidth: 4, neonGlowRadius: 12, neonGlowIntensity: 0.3,
    echoCount: 3, echoOffsetX: 0, echoOffsetY: 0, echoOpacity: 1,
    splatterAmount: 0.3, splatterScale: 0.8,
  }),
  'mirror-clone': withMode('mirror-clone', {
    color: '#FFFFFF', neonColor: '#FFFFFF', echoColor: '#FFFFFF',
    stickerOutlineColor: '#FFFFFF',
    neonOutlineWidth: 4, neonGlowRadius: 12, neonGlowIntensity: 0.3,
    echoCount: 2, echoOffsetX: 0, echoOffsetY: 0, echoOpacity: 1,
    splatterAmount: 0.42, splatterScale: 0.9,
  }),
  // Standalone artistic effects: alias fields per the file
  // header — neon = primary colour + edge/frame width + glow/
  // shadow, splatterAmount intensity (photo: print scale),
  // splatterScale texture scale, echo repeats/offset/opacity.
  'torn-paper': withMode('torn-paper', {
    color: '#F4E9D8', neonColor: '#F4E9D8', echoColor: '#101014',
    stickerOutlineColor: '#F4E9D8', stickerOutlineWidth: 10,
    neonOutlineWidth: 10, neonGlowRadius: 18, neonGlowIntensity: 0.35,
    splatterAmount: 0.65, splatterScale: 1.1,
    echoCount: 1, echoOffsetX: 18, echoOffsetY: 12, echoOpacity: 0.35,
  }),
  'sticker-peel': withMode('sticker-peel', {
    color: '#FFFFFF', neonColor: '#FFFFFF', echoColor: '#101014',
    stickerOutlineColor: '#FFFFFF', stickerOutlineWidth: 16,
    neonOutlineWidth: 16, neonGlowRadius: 22, neonGlowIntensity: 0.4,
    splatterAmount: 0.45, splatterScale: 1,
    echoCount: 1, echoOffsetX: 36, echoOffsetY: -28, echoOpacity: 0.45,
  }),
  'chalk-sketch': withMode('chalk-sketch', {
    color: '#FFFFFF', neonColor: '#FFFFFF', echoColor: '#FFFFFF',
    shadowColor: '#20242A', highlightColor: '#FFFFFF',
    stickerOutlineColor: '#FFFFFF', stickerOutlineWidth: 5,
    neonOutlineWidth: 5, neonGlowRadius: 0, neonGlowIntensity: 0,
    threshold: 0.5, contrast: 1.6, levels: 3, softness: 0.3,
    splatterAmount: 0.7, splatterScale: 0.7,
    echoCount: 1, echoOffsetX: 0, echoOffsetY: 0, echoOpacity: 0.8,
  }),
  'ink-splash': withMode('ink-splash', {
    color: '#101014', neonColor: '#101014', splatterColor: '#101014',
    echoColor: '#101014', stickerOutlineColor: '#101014',
    stickerOutlineWidth: 6,
    neonOutlineWidth: 6, neonGlowRadius: 8, neonGlowIntensity: 0.25,
    splatterAmount: 0.8, splatterScale: 1.5,
    echoCount: 5, echoOffsetX: 0, echoOffsetY: 0, echoOpacity: 0.85,
  }),
  'halftone-dissolve': withMode('halftone-dissolve', {
    color: '#101014', neonColor: '#101014', echoColor: '#101014',
    halftoneInkColor: '#101014', halftonePaperColor: '#F4E9D8',
    halftoneDotSize: 16, halftoneAngle: 45,
    stickerOutlineColor: '#101014', stickerOutlineWidth: 4,
    neonOutlineWidth: 4, neonGlowRadius: 0, neonGlowIntensity: 0,
    contrast: 1.35, softness: 0.2,
    splatterAmount: 0.75, splatterScale: 1,
    echoCount: 1, echoOffsetX: -48, echoOffsetY: 0, echoOpacity: 0.9,
  }),
  'neon-trace': withMode('neon-trace', {
    color: '#00E5FF', neonColor: '#00E5FF', echoColor: '#00E5FF',
    stickerOutlineColor: '#00E5FF', stickerOutlineWidth: 5,
    neonOutlineWidth: 5, neonGlowRadius: 44, neonGlowIntensity: 1,
    splatterAmount: 0.55, splatterScale: 0.8,
    echoCount: 4, echoOffsetX: -42, echoOffsetY: 0, echoOpacity: 0.55,
  }),
  'mirror-shard': withMode('mirror-shard', {
    color: '#FFFFFF', neonColor: '#FFFFFF', echoColor: '#BFE3FF',
    stickerOutlineColor: '#FFFFFF', stickerOutlineWidth: 4,
    neonOutlineWidth: 4, neonGlowRadius: 20, neonGlowIntensity: 0.5,
    rgbOffset: 18, rgbAngle: -30,
    splatterAmount: 0.65, splatterScale: 1.2,
    echoCount: 6, echoOffsetX: 0, echoOffsetY: 0, echoOpacity: 0.75,
  }),
  'film-strip': withMode('film-strip', {
    color: '#101014', neonColor: '#101014', echoColor: '#101014',
    stickerOutlineColor: '#F4E9D8', stickerOutlineWidth: 6,
    neonOutlineWidth: 14, neonGlowRadius: 12, neonGlowIntensity: 0.3,
    splatterAmount: 0.5, splatterScale: 1,
    echoCount: 4, echoOffsetX: 0, echoOffsetY: 0, echoOpacity: 1,
  }),
  'spray-stencil': withMode('spray-stencil', {
    color: '#101014', neonColor: '#101014', splatterColor: '#101014',
    echoColor: '#101014', shadowColor: '#101014',
    highlightColor: '#F4E9D8',
    stickerOutlineColor: '#101014', stickerOutlineWidth: 3,
    neonOutlineWidth: 3, neonGlowRadius: 6, neonGlowIntensity: 0.2,
    threshold: 0.5, contrast: 2.4, levels: 2, softness: 0.25,
    splatterAmount: 0.7, splatterScale: 1.3,
    echoCount: 1, echoOffsetX: 0, echoOffsetY: 0, echoOpacity: 0.85,
  }),
  'echo-step-print': withMode('echo-step-print', {
    color: '#FF2E88', neonColor: '#FF2E88', echoColor: '#FF2E88',
    shadowColor: '#2D1B4E', highlightColor: '#FFD9A0',
    stickerOutlineColor: '#FF2E88', stickerOutlineWidth: 4,
    neonOutlineWidth: 4, neonGlowRadius: 10, neonGlowIntensity: 0.25,
    contrast: 1.8, levels: 4, softness: 0.1,
    splatterAmount: 0.6, splatterScale: 1,
    echoCount: 5, echoOffsetX: -44, echoOffsetY: 20, echoOpacity: 0.5,
  }),
  'photo-polaroid': withMode('photo-polaroid', {
    color: '#FFFFFF', neonColor: '#FFFFFF', echoColor: '#101014',
    stickerOutlineColor: '#FFFFFF', stickerOutlineWidth: 18,
    neonOutlineWidth: 18, neonGlowRadius: 24, neonGlowIntensity: 0.35,
    rgbOffset: 0, rgbAngle: -4,
    splatterAmount: 0.62, splatterScale: 1,
    echoCount: 1, echoOffsetX: 0, echoOffsetY: 8, echoOpacity: 1,
  }),
  'photo-stamp': withMode('photo-stamp', {
    color: '#FFFFFF', neonColor: '#FFFFFF', echoColor: '#101014',
    stickerOutlineColor: '#FFFFFF', stickerOutlineWidth: 10,
    neonOutlineWidth: 10, neonGlowRadius: 10, neonGlowIntensity: 0.25,
    rgbOffset: 0, rgbAngle: 3,
    splatterAmount: 0.5, splatterScale: 0.8,
    echoCount: 1, echoOffsetX: 0, echoOffsetY: 0, echoOpacity: 1,
  }),
  'photo-stack': withMode('photo-stack', {
    color: '#FFFFFF', neonColor: '#FFFFFF', echoColor: '#101014',
    stickerOutlineColor: '#FFFFFF', stickerOutlineWidth: 14,
    neonOutlineWidth: 14, neonGlowRadius: 20, neonGlowIntensity: 0.3,
    rgbOffset: 0, rgbAngle: -6,
    splatterAmount: 0.58, splatterScale: 1,
    echoCount: 3, echoOffsetX: 28, echoOffsetY: -18, echoOpacity: 1,
  }),
  'outline-flash': withMode('outline-flash', {
    color: '#FFE93D', neonColor: '#FFE93D', echoColor: '#FFE93D',
    stickerOutlineColor: '#FFE93D', stickerOutlineWidth: 8,
    neonOutlineWidth: 8, neonGlowRadius: 48, neonGlowIntensity: 1,
    splatterAmount: 0.7, splatterScale: 1,
    echoCount: 2, echoOffsetX: 0, echoOffsetY: 0, echoOpacity: 0.8,
  }),
};

/** Silhouette colour-picker swatches (free hex still allowed). */
export const SILHOUETTE_COLORS: readonly string[] = [
  '#101014', '#F4E9D8', '#FF2E88', '#00C2D1', '#FF7E3D',
  '#C9F36B', '#6E1423', '#1B2A6B', '#FFFFFF', '#000000',
];

/** Neon outline/glow swatches. */
export const NEON_COLORS: readonly string[] = [
  '#FF2E88', '#00E5FF', '#C9F36B', '#FF7E3D', '#B26BFF',
  '#FFE93D', '#FF3B30', '#3DFF88', '#FFFFFF',
];

/** Sticker outline swatches (white first — the classic die-cut). */
export const STICKER_OUTLINE_COLORS: readonly string[] = [
  '#FFFFFF', '#101014', '#F4E9D8', '#FF2E88', '#00C2D1',
  '#C9F36B', '#FF7E3D', '#FFE93D',
];

export interface DuotonePreset {
  id: string;
  label: string;
  shadowColor: string;
  highlightColor: string;
}

/** Shadow/highlight pairs for stencil + duotone (picker presets). */
export const DUOTONE_PRESETS: readonly DuotonePreset[] = [
  { id: 'noir', label: 'Noir', shadowColor: '#0A0A0C', highlightColor: '#F4E9D8' },
  { id: 'sunset', label: 'Sunset', shadowColor: '#2D1B4E', highlightColor: '#FFD9A0' },
  { id: 'teal-pop', label: 'Teal Pop', shadowColor: '#00333A', highlightColor: '#FF7E3D' },
  { id: 'rose', label: 'Rose', shadowColor: '#6E1423', highlightColor: '#F7A8B8' },
  { id: 'acid', label: 'Acid', shadowColor: '#101408', highlightColor: '#C9F36B' },
  { id: 'blueprint', label: 'Blueprint', shadowColor: '#0B1E4B', highlightColor: '#BFE3FF' },
  { id: 'newsprint', label: 'Newsprint', shadowColor: '#1A1A1A', highlightColor: '#EDE6D6' },
  { id: 'neon', label: 'Neon', shadowColor: '#12002E', highlightColor: '#FF2E88' },
];

export interface HalftonePreset {
  id: string;
  label: string;
  halftoneInkColor: string;
  halftonePaperColor: string;
  halftoneDotSize: number;
  halftoneAngle: number;
}

export const HALFTONE_PRESETS: readonly HalftonePreset[] = [
  { id: 'newsprint', label: 'Newsprint', halftoneInkColor: '#101014', halftonePaperColor: '#F4E9D8', halftoneDotSize: 14, halftoneAngle: 45 },
  { id: 'red-ink', label: 'Red Ink', halftoneInkColor: '#E63946', halftonePaperColor: '#FFFFFF', halftoneDotSize: 16, halftoneAngle: 30 },
  { id: 'cyan-pop', label: 'Cyan Pop', halftoneInkColor: '#00A0AF', halftonePaperColor: '#FFF3D6', halftoneDotSize: 18, halftoneAngle: 15 },
  { id: 'fine', label: 'Fine', halftoneInkColor: '#1A1A1A', halftonePaperColor: '#EDE6D6', halftoneDotSize: 8, halftoneAngle: 45 },
  { id: 'chunky', label: 'Chunky', halftoneInkColor: '#101014', halftonePaperColor: '#FFD9A0', halftoneDotSize: 26, halftoneAngle: 45 },
  { id: 'acid-dots', label: 'Acid Dots', halftoneInkColor: '#101408', halftonePaperColor: '#C9F36B', halftoneDotSize: 16, halftoneAngle: 60 },
];

export interface NeonPreset {
  id: string;
  label: string;
  neonColor: string;
  neonOutlineWidth: number;
  neonGlowRadius: number;
  neonGlowIntensity: number;
}

export const NEON_PRESETS: readonly NeonPreset[] = [
  { id: 'hot-pink', label: 'Hot Pink', neonColor: '#FF2E88', neonOutlineWidth: 6, neonGlowRadius: 28, neonGlowIntensity: 0.85 },
  { id: 'cyan-sign', label: 'Cyan Sign', neonColor: '#00E5FF', neonOutlineWidth: 5, neonGlowRadius: 34, neonGlowIntensity: 0.9 },
  { id: 'acid-glow', label: 'Acid Glow', neonColor: '#C9F36B', neonOutlineWidth: 6, neonGlowRadius: 24, neonGlowIntensity: 0.8 },
  { id: 'violet', label: 'Violet', neonColor: '#B26BFF', neonOutlineWidth: 7, neonGlowRadius: 40, neonGlowIntensity: 0.95 },
  { id: 'thin-line', label: 'Thin Line', neonColor: '#FFFFFF', neonOutlineWidth: 3, neonGlowRadius: 12, neonGlowIntensity: 0.55 },
];

export interface RgbSplitPreset {
  id: string;
  label: string;
  rgbOffset: number;
  rgbAngle: number;
}

export const RGB_SPLIT_PRESETS: readonly RgbSplitPreset[] = [
  { id: 'classic', label: 'Classic', rgbOffset: 14, rgbAngle: 0 },
  { id: 'subtle', label: 'Subtle', rgbOffset: 6, rgbAngle: 0 },
  { id: 'glitch', label: 'Glitch', rgbOffset: 28, rgbAngle: 0 },
  { id: 'diagonal', label: 'Diagonal', rgbOffset: 18, rgbAngle: -30 },
  { id: 'vertical', label: 'Vertical', rgbOffset: 16, rgbAngle: 90 },
];

export interface PosterizePalettePreset {
  id: string;
  label: string;
  /** Applying a palette also sets levels = palette.length. */
  posterizePalette: string[];
}

export const POSTERIZE_PALETTES: readonly PosterizePalettePreset[] = [
  { id: 'poster-red', label: 'Poster Red', posterizePalette: [...DEFAULT_POSTERIZE_PALETTE] },
  { id: 'newsprint', label: 'Newsprint', posterizePalette: ['#0A0A0C', '#5A5A5E', '#A8A29A', '#F4E9D8'] },
  { id: 'sunset', label: 'Sunset', posterizePalette: ['#2D1B4E', '#6E1423', '#E63946', '#FF7E3D', '#FFD9A0'] },
  { id: 'acid', label: 'Acid', posterizePalette: ['#101408', '#3E6212', '#84CC16', '#C9F36B'] },
  { id: 'blueprint', label: 'Blueprint', posterizePalette: ['#0B1E4B', '#155E9C', '#00C2D1', '#BFE3FF'] },
  { id: 'candy', label: 'Candy', posterizePalette: ['#12002E', '#FF2E88', '#FF7E3D', '#FFE93D', '#FFFFFF'] },
  { id: 'teal-pop', label: 'Teal Pop', posterizePalette: ['#00333A', '#00A0AF', '#7FE7DC', '#FF7E3D', '#FFF3D6'] },
];

export interface SplatterPreset {
  id: string;
  label: string;
  splatterColor: string;
  splatterAmount: number;
  splatterScale: number;
}

export const SPLATTER_PRESETS: readonly SplatterPreset[] = [
  { id: 'red-ink', label: 'Red Ink', splatterColor: '#E63946', splatterAmount: 0.55, splatterScale: 1 },
  { id: 'black-ink', label: 'Black Ink', splatterColor: '#101014', splatterAmount: 0.6, splatterScale: 1.1 },
  { id: 'light-dust', label: 'Light Dust', splatterColor: '#101014', splatterAmount: 0.3, splatterScale: 0.6 },
  { id: 'heavy', label: 'Heavy', splatterColor: '#6E1423', splatterAmount: 0.85, splatterScale: 1.6 },
  { id: 'cyan-spray', label: 'Cyan Spray', splatterColor: '#00A0AF', splatterAmount: 0.5, splatterScale: 0.8 },
];

export interface StickerPreset {
  id: string;
  label: string;
  stickerOutlineColor: string;
  stickerOutlineWidth: number;
}

export const STICKER_PRESETS: readonly StickerPreset[] = [
  { id: 'classic', label: 'Classic', stickerOutlineColor: '#FFFFFF', stickerOutlineWidth: 14 },
  { id: 'bold', label: 'Bold', stickerOutlineColor: '#FFFFFF', stickerOutlineWidth: 24 },
  { id: 'thin', label: 'Thin', stickerOutlineColor: '#FFFFFF', stickerOutlineWidth: 7 },
  { id: 'black-edge', label: 'Black Edge', stickerOutlineColor: '#101014', stickerOutlineWidth: 12 },
  { id: 'pink-pop', label: 'Pink Pop', stickerOutlineColor: '#FF2E88', stickerOutlineWidth: 16 },
];

export interface EchoPreset {
  id: string;
  label: string;
  echoColor: string;
  echoCount: number;
  echoOffsetX: number;
  echoOffsetY: number;
  echoOpacity: number;
}

export const ECHO_PRESETS: readonly EchoPreset[] = [
  { id: 'violet-trail', label: 'Violet Trail', echoColor: '#2D1B4E', echoCount: 3, echoOffsetX: -36, echoOffsetY: 18, echoOpacity: 0.45 },
  { id: 'pink-echo', label: 'Pink Echo', echoColor: '#FF2E88', echoCount: 3, echoOffsetX: -40, echoOffsetY: 0, echoOpacity: 0.4 },
  { id: 'cyan-echo', label: 'Cyan Echo', echoColor: '#00C2D1', echoCount: 4, echoOffsetX: 34, echoOffsetY: 14, echoOpacity: 0.38 },
  { id: 'ghost-stack', label: 'Ghost Stack', echoColor: '#101014', echoCount: 5, echoOffsetX: -22, echoOffsetY: -16, echoOpacity: 0.32 },
  { id: 'single-shadow', label: 'Single Shadow', echoColor: '#101014', echoCount: 1, echoOffsetX: -28, echoOffsetY: 24, echoOpacity: 0.55 },
];

const HEX = /^#[0-9a-fA-F]{6}$/;

export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX.test(value);
}

const clamp = (v: unknown, fallback: number, lo: number, hi: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;

const clampInt = (v: unknown, fallback: number, lo: number, hi: number): number =>
  Math.round(clamp(v, fallback, lo, hi));

const hexOr = (v: unknown, fallback: string): string =>
  isHexColor(v) ? v.toUpperCase() : fallback;

export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const n = Number.parseInt(hex.slice(1), 16);
  return { r: ((n >> 16) & 0xff) / 255, g: ((n >> 8) & 0xff) / 255, b: (n & 0xff) / 255 };
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

export function rgbToHex(r: number, g: number, b: number): string {
  const channel = (v: number): string =>
    Math.round(clamp01(v) * 255)
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  return `#${channel(r)}${channel(g)}${channel(b)}`;
}

/**
 * Resolve stored posterize palette stops: valid hex entries kept
 * (uppercased, capped at 8); a single stop duplicates to a pair;
 * nothing usable falls back to the default palette. Stops are
 * independent of `levels` — bands sample them (paletteColorForBand)
 * so the levels slider never destroys a chosen palette. Idempotent.
 */
export function resolvePosterizePalette(raw: unknown): string[] {
  const valid = Array.isArray(raw)
    ? raw.filter(isHexColor).map((c) => c.toUpperCase()).slice(0, 8)
    : [];
  if (valid.length === 0) return [...DEFAULT_POSTERIZE_PALETTE];
  if (valid.length === 1) return [valid[0], valid[0]];
  return valid;
}

/** Palette colour for band `band` of `levels`: nearest stop along
 *  the darkest→lightest ramp (exact stop when stops === levels). */
export function paletteColorForBand(
  palette: readonly string[],
  band: number,
  levels: number,
): string {
  const stops = resolvePosterizePalette(palette);
  const bands = Math.max(2, Math.round(levels));
  const clampedBand = Math.min(bands - 1, Math.max(0, Math.round(band)));
  const idx = Math.round((clampedBand / (bands - 1)) * (stops.length - 1));
  return stops[idx];
}

/**
 * Hydration guard: malformed stored render config is dropped
 * (undefined = normal person), never trusted. A valid config comes
 * back fully resolved — every field present, numbers clamped,
 * colours validated against the mode defaults, palette stops
 * validated to 2..8 hex colours. 'normal'/absent/unknown resolves
 * to undefined so stored
 * projects and bridge requests stay byte-identical to the
 * pre-feature shape when the feature is off.
 */
export function sanitizePersonRender(raw: unknown): PersonRenderConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (!isPersonEffectMode(r.mode)) return undefined;
  const mode = r.mode;
  const d = PERSON_RENDER_DEFAULTS[mode];
  const levels = clampInt(r.levels, d.levels, 2, 8);
  return {
    mode,
    color: hexOr(r.color, d.color),
    shadowColor: hexOr(r.shadowColor, d.shadowColor),
    highlightColor: hexOr(r.highlightColor, d.highlightColor),
    threshold: clamp(r.threshold, d.threshold, 0, 1),
    contrast: clamp(r.contrast, d.contrast, 0.25, 4),
    levels,
    softness: clamp(r.softness, d.softness, 0, 0.5),
    invert: typeof r.invert === 'boolean' ? r.invert : d.invert,
    opacity: clamp(r.opacity, d.opacity, 0, 1),
    halftoneInkColor: hexOr(r.halftoneInkColor, d.halftoneInkColor),
    halftonePaperColor: hexOr(r.halftonePaperColor, d.halftonePaperColor),
    halftoneDotSize: clamp(r.halftoneDotSize, d.halftoneDotSize, 4, 48),
    halftoneAngle: clamp(r.halftoneAngle, d.halftoneAngle, -90, 90),
    neonColor: hexOr(r.neonColor, d.neonColor),
    neonOutlineWidth: clamp(r.neonOutlineWidth, d.neonOutlineWidth, 1, 24),
    neonGlowRadius: clamp(r.neonGlowRadius, d.neonGlowRadius, 0, 80),
    neonGlowIntensity: clamp(r.neonGlowIntensity, d.neonGlowIntensity, 0, 1),
    rgbOffset: clamp(r.rgbOffset, d.rgbOffset, 0, 48),
    rgbAngle: clamp(r.rgbAngle, d.rgbAngle, -180, 180),
    posterizePalette: resolvePosterizePalette(r.posterizePalette),
    splatterColor: hexOr(r.splatterColor, d.splatterColor),
    splatterAmount: clamp(r.splatterAmount, d.splatterAmount, 0, 1),
    splatterScale: clamp(r.splatterScale, d.splatterScale, 0.25, 3),
    stickerOutlineColor: hexOr(r.stickerOutlineColor, d.stickerOutlineColor),
    stickerOutlineWidth: clamp(r.stickerOutlineWidth, d.stickerOutlineWidth, 0, 48),
    // Clone modes pin the copy count (twin/mirror 2, triple 3)
    // so a stale echo tweak can never turn a twin into a crowd.
    echoCount: isCloneEffectMode(mode)
      ? CLONE_COPY_COUNT[mode]
      : clampInt(r.echoCount, d.echoCount, 1, 6),
    echoOffsetX: clamp(r.echoOffsetX, d.echoOffsetX, -120, 120),
    echoOffsetY: clamp(r.echoOffsetY, d.echoOffsetY, -120, 120),
    echoOpacity: clamp(r.echoOpacity, d.echoOpacity, 0, 1),
    echoColor: hexOr(r.echoColor, d.echoColor),
  };
}

// MARK: JS config → native bridge payload (THE translation point)
//
// The stored/UI config above and the native record
// (PersonRenderRecord in PosterStencil.swift, mirrored by
// CompositePersonRender in modules/mvmt-compositor/src/index.ts)
// deliberately use different vocabularies: JS ids are descriptive
// ('neon-outline', 'ink-splatter', 'echo-clone') with per-mode
// prefixed fields; native ids are short ('neon', 'splatter',
// 'echo') with generic fields. personRenderPayload below is the
// ONLY place the two meet — backgroundRequestForTake
// (src/lib/backgrounds.ts) sends exactly what it returns, for
// preview and export alike. Never spread a PersonRenderConfig
// into a bridge request: native would silently ignore the
// mismatched fields and treat unknown mode ids as 'normal'
// (the P0 seam this section exists to close; the bridge-contract
// test in tests/poster-stencil.test.cjs pins payload keys/mode
// ids against the Swift record + bridge type so it cannot
// regress silently).
//
// Semantic alignment choice (per mode, QA 2026-12-24): the
// PICKER promise wins — native was extended to match this file,
// not the other way round, wherever the gap was cheap to close:
//   neon-outline  filmed person + outside ring (native gained
//                 `filmedSubject`; dark/hollow interior remains
//                 available to hand-built payloads only)
//   ink-splatter  filmed person, dissolving edge (`filmedSubject`;
//                 native stencil-ramp subject is now opt-in only)
//   halftone      paper inside the matte (`paperFill: true`)
//   posterize     exact per-band palette (native gained
//                 `palette`; shadow/mid/highlight still sent as
//                 nearest stops for the 3-stop fallback ramp)
//   echo-clone    exact count 1..6, offset magnitude/angle, and
//                 nearest-clone opacity (native gained
//                 `echoOpacity` + a 6th clone slot; decay is the
//                 JS fade factor 0.65/step)
//   sticker       no drop shadow (`shadowStrength: 0`); outline
//                 width 0..48 exact (native clamp widened)
//   silhouette / stencil / duotone / rgb-split were already
//                 semantically identical on both sides.
//
// Remaining lossy / approximate conversions (documented, tested):
//   glowStrength  legacy single-knob approximation of
//                 neonGlowRadius+neonGlowIntensity for older
//                 native binaries: clamp01(intensity × radius/40)
//                 (40px radius = full strength). New native reads
//                 the exact `glowRadius`/`glowIntensity` fields
//                 and ignores glowStrength when they are present.
//   splatterScale JS droplet-size multiplier 0.25..3 → native
//                 noise-cell px: clamp(18 × scale, 4, 64), where
//                 18px is the native default cell (scale 1).
//                 The droplet PATTERN is native's seeded hash
//                 (seed fixed at 7), not splatterHash01 below —
//                 same look family, different exact specks.
//   echoDecay     exact JS fade (0.65) for new native; an older
//                 binary without `echoOpacity` would render
//                 nearest-clone alpha ≈ 0.9 × 0.65 = 0.585
//                 regardless of echoOpacity (approximation).
//   halftone dot radius: native 0.56·cell·√coverage vs JS spec
//                 0.5·pitch·√coverage (kernel detail, ~12% fatter
//                 dots natively; payload values are exact).

/** Native mode ids (PersonRenderRecord.mode / CompositePersonRender). */
export type NativePersonRenderMode =
  | 'silhouette'
  | 'stencil'
  | 'duotone'
  | 'posterize'
  | 'halftone'
  | 'neon'
  | 'rgb-split'
  | 'splatter'
  | 'sticker'
  | 'echo'
  // Outline effects (2026-12-26): native strings are the SAME
  // ids as the JS modes — no short alias.
  | 'hearts'
  | 'chalk-outline'
  | 'freeze-ghost'
  | 'scribble'
  | 'doodle'
  | 'rgb-outline'
  | 'dotted-contour'
  | 'flame-outline'
  | 'electric-outline'
  | 'sparkle-trail'
  | 'outline-pulse'
  | 'silhouette-flash'
  // Inset effects (2026-12-26): same ids natively, no alias.
  | 'recursive-inset'
  | 'inset-clone'
  // Clone effects (2026-12-26): same ids natively, no alias.
  | 'twin-clone'
  | 'triple-clone'
  | 'mirror-clone'
  // Standalone artistic effects (2026-12-26): same ids.
  | 'torn-paper'
  | 'sticker-peel'
  | 'chalk-sketch'
  | 'ink-splash'
  | 'halftone-dissolve'
  | 'neon-trace'
  | 'mirror-shard'
  | 'film-strip'
  | 'spray-stencil'
  | 'echo-step-print'
  | 'photo-polaroid'
  | 'photo-stamp'
  | 'photo-stack'
  | 'outline-flash';

/** JS effect mode → native mode id. Identity except the three
 *  descriptive JS ids (neon-outline/ink-splatter/echo-clone);
 *  the twelve outline effects and two inset effects keep their
 *  JS id natively. */
export const NATIVE_PERSON_RENDER_MODE: Record<
  PersonEffectMode,
  NativePersonRenderMode
> = {
  silhouette: 'silhouette',
  stencil: 'stencil',
  duotone: 'duotone',
  halftone: 'halftone',
  'neon-outline': 'neon',
  'rgb-split': 'rgb-split',
  posterize: 'posterize',
  'ink-splatter': 'splatter',
  sticker: 'sticker',
  'echo-clone': 'echo',
  hearts: 'hearts',
  'chalk-outline': 'chalk-outline',
  'freeze-ghost': 'freeze-ghost',
  scribble: 'scribble',
  doodle: 'doodle',
  'rgb-outline': 'rgb-outline',
  'dotted-contour': 'dotted-contour',
  'flame-outline': 'flame-outline',
  'electric-outline': 'electric-outline',
  'sparkle-trail': 'sparkle-trail',
  'outline-pulse': 'outline-pulse',
  'silhouette-flash': 'silhouette-flash',
  'recursive-inset': 'recursive-inset',
  'inset-clone': 'inset-clone',
  'twin-clone': 'twin-clone',
  'triple-clone': 'triple-clone',
  'mirror-clone': 'mirror-clone',
  'torn-paper': 'torn-paper',
  'sticker-peel': 'sticker-peel',
  'chalk-sketch': 'chalk-sketch',
  'ink-splash': 'ink-splash',
  'halftone-dissolve': 'halftone-dissolve',
  'neon-trace': 'neon-trace',
  'mirror-shard': 'mirror-shard',
  'film-strip': 'film-strip',
  'spray-stencil': 'spray-stencil',
  'echo-step-print': 'echo-step-print',
  'photo-polaroid': 'photo-polaroid',
  'photo-stamp': 'photo-stamp',
  'photo-stack': 'photo-stack',
  'outline-flash': 'outline-flash',
};

/**
 * Exact bridge payload — field-for-field mirror of
 * CompositePersonRender (modules/mvmt-compositor/src/index.ts)
 * and PersonRenderRecord (PosterStencil.swift). Every field is
 * always sent fully resolved (uniform block, like the stored
 * config), so native record defaults are never load-bearing for
 * app payloads; they exist only for hand-built/legacy requests.
 * backgrounds.ts assigns this to CompositeClipBackground['render']
 * with a typed binding, so drift between this interface and the
 * bridge type fails typecheck.
 */
export interface NativePersonRenderPayload {
  mode: NativePersonRenderMode;
  /** Primary effect colour: silhouette fill, halftone ink, neon
   *  line/glow, splatter droplets, sticker outline, echo clones
   *  (per-mode source field — see personRenderPayload). */
  color: string;
  /** Ramp shadow; posterize = darkest palette stop. */
  shadowColor: string;
  /** Posterize 3-stop-ramp mid = palette stop nearest 0.5. */
  midColor: string;
  /** Ramp highlight; halftone paper; posterize = lightest stop. */
  highlightColor: string;
  /** Exact posterize palette stops, darkest → lightest (2..8).
   *  Native reads it only in posterize mode. */
  palette: string[];
  threshold: number;
  contrast: number;
  levels: number;
  softness: number;
  invert: boolean;
  opacity: number;
  /** Halftone dot cell px @1080w (= halftoneDotSize). */
  halftoneScale: number;
  halftoneAngle: number;
  /** True in halftone mode (JS paper always fills the matte). */
  paperFill: boolean;
  /** Neon ring / sticker outline px @1080w, 0..48. */
  outlineWidth: number;
  /** Legacy glow approximation — see header. 0..1. */
  glowStrength: number;
  /** Exact neon glow falloff radius px @1080w, 0..80. */
  glowRadius: number;
  /** Exact neon glow strength at the ring, 0..1. */
  glowIntensity: number;
  /** Neon transparent interior — never from JS (filmed instead). */
  hollow: boolean;
  /** Neon/splatter subject is the filmed person (picker promise). */
  filmedSubject: boolean;
  /** RGB-split channel offset px @1080w (= rgbOffset). */
  splitAmount: number;
  /** RGB-split axis degrees (= rgbAngle). */
  splitAngle: number;
  /** Splatter noise cell px @1080w (= clamp(18 × JS scale)). */
  splatterScale: number;
  splatterAmount: number;
  /** Splatter hash seed — fixed 7 (JS pattern is unseeded). */
  seed: number;
  echoCount: number;
  /** Echo per-step offset magnitude px @1080w, 0..~170. */
  echoOffset: number;
  /** Echo direction degrees, screen-space (+down = positive). */
  echoAngle: number;
  /** Echo opacity fade per step — the JS factor, 0.65. */
  echoDecay: number;
  /** Echo nearest-clone opacity, exact (= echoOpacity). */
  echoOpacity: number;
  /** Sticker drop shadow — 0 from JS (no shadow in the spec). */
  shadowStrength: number;
}

/** JS echo fade factor per clone step (echoCloneLayers). */
export const ECHO_FADE_PER_STEP = 0.65;
/** Native splatter cell px at JS splatterScale 1. */
export const SPLATTER_CELL_PX_AT_SCALE_1 = 18;
/** Fixed native splatter hash seed for app payloads. */
export const SPLATTER_SEED = 7;

/**
 * Bridge payload block for a stored render config: the resolved
 * config TRANSLATED into the native record shape (see the MARK
 * header above for the full mapping + lossy conversions), or
 * undefined when the effect is off — the caller omits the
 * `render` key entirely then, keeping off payloads
 * byte-identical. Preview and export both build through
 * backgroundRequestForTake, so this one block is what both send.
 */
export function personRenderPayload(
  raw: unknown,
): NativePersonRenderPayload | undefined {
  const c = sanitizePersonRender(raw);
  if (!c) return undefined;
  const mode = NATIVE_PERSON_RENDER_MODE[c.mode as PersonEffectMode];
  const palette = [...c.posterizePalette];
  // Posterize truth is the palette; shadow/mid/highlight carry
  // the nearest stops (darkest / nearest-0.5 / lightest) so the
  // native 3-stop fallback ramp approximates the same palette.
  const paletteMid =
    palette[Math.round(((palette.length - 1) / 2))];
  const primaryColor =
    c.mode === 'halftone'
      ? c.halftoneInkColor
      : c.mode === 'neon-outline' ||
          (NEW_OUTLINE_EFFECT_MODES as readonly string[]).includes(c.mode) ||
          (INSET_EFFECT_MODES as readonly string[]).includes(c.mode) ||
          isCloneEffectMode(c.mode) ||
          isArtisticEffectMode(c.mode)
        ? c.neonColor // outline graphic / inset border / clone outline colour
        : c.mode === 'ink-splatter'
          ? c.splatterColor
          : c.mode === 'sticker'
            ? c.stickerOutlineColor
            : c.mode === 'echo-clone'
              ? c.echoColor
              : c.color; // silhouette fill; unused by stencil/duotone/rgb/posterize
  const echoOffset = Math.hypot(c.echoOffsetX, c.echoOffsetY);
  return {
    mode,
    color: primaryColor,
    shadowColor: c.mode === 'posterize' ? palette[0] : c.shadowColor,
    midColor: paletteMid,
    highlightColor:
      c.mode === 'halftone' || c.mode === 'halftone-dissolve'
        ? c.halftonePaperColor
        : c.mode === 'posterize'
          ? palette[palette.length - 1]
          : c.highlightColor,
    palette,
    threshold: c.threshold,
    contrast: c.contrast,
    levels: c.levels,
    softness: c.softness,
    invert: c.invert,
    opacity: c.opacity,
    halftoneScale: c.halftoneDotSize,
    halftoneAngle: c.halftoneAngle,
    paperFill: c.mode === 'halftone' || c.mode === 'halftone-dissolve',
    outlineWidth:
      c.mode === 'sticker' ? c.stickerOutlineWidth : c.neonOutlineWidth,
    // Legacy approximation; exact fields below win on new native.
    glowStrength: clamp01(c.neonGlowIntensity * (c.neonGlowRadius / 40)),
    glowRadius: c.neonGlowRadius,
    glowIntensity: c.neonGlowIntensity,
    hollow: false,
    // Outline/inset effects draw around the filmed person —
    // never a hollow/dark interior. Older modes keep their exact
    // historical payload value (byte-identical when untouched).
    filmedSubject:
      c.mode === 'neon-outline' ||
      c.mode === 'ink-splatter' ||
      (NEW_OUTLINE_EFFECT_MODES as readonly string[]).includes(c.mode) ||
      (INSET_EFFECT_MODES as readonly string[]).includes(c.mode) ||
      isCloneEffectMode(c.mode) ||
      isArtisticEffectMode(c.mode),
    splitAmount: c.rgbOffset,
    splitAngle: c.rgbAngle,
    splatterScale: Math.min(
      64,
      Math.max(4, SPLATTER_CELL_PX_AT_SCALE_1 * c.splatterScale),
    ),
    splatterAmount: c.splatterAmount,
    seed: SPLATTER_SEED,
    echoCount: c.echoCount,
    echoOffset,
    // Screen-space degrees (+x right, +y down) — matches native.
    // Zero offset has no direction; 0 keeps the payload stable.
    echoAngle:
      echoOffset === 0
        ? 0
        : (Math.atan2(c.echoOffsetY, c.echoOffsetX) * 180) / Math.PI,
    echoDecay: ECHO_FADE_PER_STEP,
    echoOpacity: c.echoOpacity,
    shadowStrength: 0,
  };
}

// MARK: Tone math — mirrored exactly in PosterStencil.swift

/** Rec.709 luma of an sRGB triple (0..1 each), as the kernel reads it. */
export function luma709(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Contrast around the threshold pivot: t = clamp((l − thr)·c + ½). */
export function toneValue(luma: number, threshold: number, contrast: number): number {
  return clamp01((luma - threshold) * contrast + 0.5);
}

/**
 * Posterize t into `levels` flat bands spanning 0..1, with the last
 * `softness` fraction of each band ramping into the next (band-edge
 * anti-aliasing; softness 0 = hard threshold). Band centres land on
 * i/(levels−1), so 2 levels is exactly {0, 1} away from the edge.
 */
export function posterizeValue(t: number, levels: number, softness: number): number {
  const bands = Math.max(2, Math.round(levels));
  // Band centres sit on i/(bands-1) (2 bands = {0,1} split at the
  // t=0.5 threshold pivot), boundaries midway between centres.
  const x = clamp01(t) * (bands - 1) + 0.5;
  const i = Math.min(bands - 1, Math.floor(x));
  const f = x - Math.floor(x);
  const s = clamp(softness, 0, 0, 0.5);
  let g = 0;
  if (s > 0 && f > 1 - s) {
    const u = (f - (1 - s)) / s;
    g = u * u * (3 - 2 * u);
  }
  return clamp01((i + g) / (bands - 1));
}

/** Hard band index (0..levels−1) for a tone value — posterize palette
 *  lookup and UI band previews. Boundaries match posterizeValue. */
export function posterizeBandIndex(t: number, levels: number): number {
  const bands = Math.max(2, Math.round(levels));
  const x = clamp01(t) * (bands - 1) + 0.5;
  return Math.min(bands - 1, Math.max(0, Math.floor(x)));
}

/** Duotone curve: halfway between linear and smoothstep S-curve. */
export function duotoneValue(t: number): number {
  const x = clamp01(t);
  return clamp01(x + 0.5 * (x * x * (3 - 2 * x) - x));
}

/**
 * Shadow→highlight mix factor for one foreground pixel under a
 * config. Silhouette/normal and the photo modes (neon-outline,
 * rgb-split, ink-splatter, sticker, echo-clone — person as filmed,
 * graphics added around them) return 0; halftone returns ink
 * coverage (paper→ink), posterize its band value. Invert flips it.
 */
export function subjectMixFactor(
  config: PersonRenderConfig,
  r: number,
  g: number,
  b: number,
): number {
  switch (config.mode) {
    case 'stencil':
    case 'duotone':
    case 'halftone':
    case 'posterize':
    case 'chalk-sketch':
    case 'spray-stencil':
    case 'halftone-dissolve':
    case 'echo-step-print': {
      const t = toneValue(luma709(r, g, b), config.threshold, config.contrast);
      const v =
        config.mode === 'stencil' || config.mode === 'posterize'
          ? posterizeValue(t, config.levels, config.softness)
          : config.mode === 'duotone' || config.mode === 'chalk-sketch'
            ? duotoneValue(t)
            : config.mode === 'halftone' ||
                config.mode === 'halftone-dissolve'
              ? 1 - t // halftone ink coverage: dark pixel → full ink
              : posterizeValue(t, config.levels, config.softness);
      return config.invert ? 1 - v : v;
    }
    default:
      return 0;
  }
}

/** Subject colour for one pixel, #RRGGBB — for UI swatch previews.
 *  Photo modes return the filmed pixel itself. */
export function subjectColorHex(
  config: PersonRenderConfig,
  r: number,
  g: number,
  b: number,
): string {
  switch (config.mode) {
    case 'silhouette':
      return config.color;
    case 'halftone':
    case 'halftone-dissolve': {
      // Average ink/paper mix at this coverage (dots average out).
      const coverage = subjectMixFactor(config, r, g, b);
      const paper = hexToRgb(config.halftonePaperColor);
      const ink = hexToRgb(config.halftoneInkColor);
      return rgbToHex(
        paper.r + (ink.r - paper.r) * coverage,
        paper.g + (ink.g - paper.g) * coverage,
        paper.b + (ink.b - paper.b) * coverage,
      );
    }
    case 'posterize': {
      const t = toneValue(luma709(r, g, b), config.threshold, config.contrast);
      const band = posterizeBandIndex(config.invert ? 1 - t : t, config.levels);
      return paletteColorForBand(config.posterizePalette, band, config.levels);
    }
    case 'stencil':
    case 'duotone':
    case 'chalk-sketch':
    case 'spray-stencil':
    case 'echo-step-print': {
      const v = subjectMixFactor(config, r, g, b);
      const shadow = hexToRgb(config.shadowColor);
      const highlight = hexToRgb(config.highlightColor);
      return rgbToHex(
        shadow.r + (highlight.r - shadow.r) * v,
        shadow.g + (highlight.g - shadow.g) * v,
        shadow.b + (highlight.b - shadow.b) * v,
      );
    }
    default:
      return rgbToHex(r, g, b);
  }
}

// MARK: Effect geometry — mirrored in PosterStencil.swift

/** Halftone ink coverage 0..1 for one pixel (dark → 1). */
export function halftoneCoverage(
  config: PersonRenderConfig,
  r: number,
  g: number,
  b: number,
): number {
  const t = toneValue(luma709(r, g, b), config.threshold, config.contrast);
  return config.invert ? t : 1 - t;
}

/**
 * Halftone dot radius in px (at 1080w) for a coverage: dot area ∝
 * coverage, so radius = ½·pitch·√coverage — full black dots touch
 * (radius = half the pitch), white has no dot.
 */
export function halftoneDotRadius(coverage: number, dotSize: number): number {
  return 0.5 * Math.max(0, dotSize) * Math.sqrt(clamp01(coverage));
}

/** Per-channel sample offsets (px at 1080w) for rgb-split: red
 *  shifts +offset along the axis, blue −offset, green stays. */
export function rgbSplitOffsets(config: PersonRenderConfig): {
  r: { x: number; y: number };
  g: { x: number; y: number };
  b: { x: number; y: number };
} {
  const rad = (config.rgbAngle * Math.PI) / 180;
  const x = config.rgbOffset * Math.cos(rad);
  const y = config.rgbOffset * Math.sin(rad);
  const pos = (v: number): number => (v === 0 ? 0 : v); // no -0
  return {
    r: { x: pos(x), y: pos(y) },
    g: { x: 0, y: 0 },
    b: { x: pos(-x), y: pos(-y) },
  };
}

/** Neon glow alpha at `distancePx` (1080w) outside the outline:
 *  gaussian falloff, intensity at the ring, ~0 by the radius. */
export function neonGlowAlpha(
  distancePx: number,
  glowRadius: number,
  glowIntensity: number,
): number {
  if (glowRadius <= 0 || glowIntensity <= 0) return 0;
  const u = Math.max(0, distancePx) / glowRadius;
  return clamp01(glowIntensity) * Math.exp(-u * u * 2.5);
}

/** Outline ring alpha at `distancePx` (1080w) outside the matte for
 *  a ring `widthPx` wide: solid inside the ring, 1px AA at its edge.
 *  Shared by sticker + neon outline. */
export function outlineAlphaAt(distancePx: number, widthPx: number): number {
  if (widthPx <= 0) return 0;
  return clamp01(widthPx + 0.5 - Math.max(0, distancePx));
}

export interface EchoCloneLayer {
  /** 1 = nearest clone behind the subject, count = farthest. */
  index: number;
  /** Offset from the subject, px at 1080w. */
  offsetX: number;
  offsetY: number;
  /** Layer opacity: echoOpacity × 0.65^(index−1). */
  opacity: number;
}

/** Echo clone layers in compositing order (farthest first, so the
 *  nearest clone paints over the farther ones, subject last). */
export function echoCloneLayers(config: PersonRenderConfig): EchoCloneLayer[] {
  const count = clampInt(config.echoCount, 1, 1, 6);
  const layers: EchoCloneLayer[] = [];
  for (let index = count; index >= 1; index -= 1) {
    layers.push({
      index,
      offsetX: config.echoOffsetX * index,
      offsetY: config.echoOffsetY * index,
      opacity:
        clamp01(config.echoOpacity) * Math.pow(ECHO_FADE_PER_STEP, index - 1),
    });
  }
  return layers;
}

export interface ClonePersonLayer {
  /** 0 = leftmost copy, count-1 = rightmost (paint order). */
  index: number;
  /** Copy centre offset from the subject centre, fraction of
   *  canvas width (+right). Adjacent copies are `splatterAmount`
   *  apart; the group is centred, then shifted by echoOffsetX. */
  offsetXFraction: number;
  /** Group vertical offset, px at 1080w (= echoOffsetY). */
  offsetYPx: number;
  /** Per-copy scale multiplier (= splatterScale). */
  scale: number;
  /** Horizontally flipped copy (mirror-clone's right copy). */
  flipped: boolean;
  /** Copy opacity: opacity x echoOpacity, both clamped 0..1. */
  opacity: number;
}

/**
 * Clone geometry spec — mirrored in PosterStencil.swift. Twin =
 * two copies at -/+ spacing/2; triple = three at -spacing/0/
 * +spacing; mirror = twin with the right copy flipped. Spacing
 * is splatterAmount (fraction of canvas width); the whole group
 * additionally shifts by echoOffsetX px at 1080w (converted to a
 * width fraction here) and echoOffsetY px vertically. Non-clone
 * modes return [].
 */
export function clonePersonLayers(config: PersonRenderConfig): ClonePersonLayer[] {
  if (!isCloneEffectMode(config.mode)) return [];
  const count = CLONE_COPY_COUNT[config.mode];
  const spacing = clamp01(config.splatterAmount);
  const groupShiftFraction = config.echoOffsetX / 1080;
  const opacity = clamp01(config.opacity) * clamp01(config.echoOpacity);
  return Array.from({ length: count }, (_, index) => ({
    index,
    offsetXFraction:
      (index - (count - 1) / 2) * spacing + groupShiftFraction,
    offsetYPx: config.echoOffsetY,
    scale: config.splatterScale,
    flipped: config.mode === 'mirror-clone' && index === count - 1,
    opacity,
  }));
}

/** Normalised read of a standalone artistic config — the alias
 *  table in the file header as data, mirrored natively. Null for
 *  non-artistic modes. `intensity` is splatterAmount (photo
 *  modes: print scale fraction), `repeats` echoCount, `tiltDeg`
 *  rgbAngle for photo modes / shard facet angle for
 *  mirror-shard, else 0. */
export interface ArtisticEffectSpec {
  mode: ArtisticEffectMode;
  primaryColor: string;
  secondaryColor: string;
  edgeWidthPx: number;
  glowRadiusPx: number;
  glowIntensity: number;
  intensity: number;
  featureScale: number;
  repeats: number;
  offsetXPx: number;
  offsetYPx: number;
  repeatOpacity: number;
  tiltDeg: number;
  opacity: number;
}

export function artisticEffectSpec(
  config: PersonRenderConfig,
): ArtisticEffectSpec | null {
  if (!isArtisticEffectMode(config.mode)) return null;
  const photo =
    config.mode === 'photo-polaroid' ||
    config.mode === 'photo-stamp' ||
    config.mode === 'photo-stack';
  return {
    mode: config.mode,
    primaryColor: config.neonColor,
    secondaryColor: config.echoColor,
    edgeWidthPx: config.neonOutlineWidth,
    glowRadiusPx: config.neonGlowRadius,
    glowIntensity: clamp01(config.neonGlowIntensity),
    intensity: clamp01(config.splatterAmount),
    featureScale: config.splatterScale,
    repeats: clampInt(config.echoCount, 1, 1, 6),
    offsetXPx: config.echoOffsetX,
    offsetYPx: config.echoOffsetY,
    repeatOpacity: clamp01(config.echoOpacity),
    tiltDeg: photo || config.mode === 'mirror-shard' ? config.rgbAngle : 0,
    opacity: clamp01(config.opacity),
  };
}

/**
 * Deterministic 0..1 hash of an integer lattice point — the
 * ink-splatter droplet field. Fixed formula (no seed, no time) so
 * native can mirror it exactly and preview == export frame-for-frame.
 */
export function splatterHash01(x: number, y: number): number {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Ink-splatter keep factor 0..1 for a pixel whose signed distance
 * from the matte edge is `edgeDistance01` (−1 deep inside …
 * 0 at the edge … +1 far outside, normalised by the scatter reach):
 * inside, erosion eats pixels whose hash exceeds the keep threshold
 * (more amount → deeper bite); outside, only sparse high-hash
 * droplets survive, thinning with distance. Amount 0 keeps the
 * matte exactly (inside 1, outside 0).
 */
export function splatterKeepFactor(
  edgeDistance01: number,
  hash01: number,
  amount: number,
): number {
  const a = clamp01(amount);
  if (a === 0) return edgeDistance01 <= 0 ? 1 : 0;
  const d = Math.max(-1, Math.min(1, edgeDistance01));
  // Threshold the hash must beat to survive: 0 at d = −amount
  // (everything kept deeper than the erosion reach), ½ at the edge,
  // 1 at d = +amount (no droplets scatter farther). Amount is the
  // reach, in the same normalised units as the edge distance.
  const threshold = clamp01(0.5 + d / (2 * a));
  return hash01 >= threshold ? 1 : 0;
}

// MARK: Layered person effects (stack of <= 3)
//
// A stack of person-effect layers over one background plate,
// bottom first: each layer is a full PersonRenderConfig plus a
// layer opacity and blend mode. Native (Transitions.swift stage +
// PosterStencilRenderer) renders each layer's premultiplied subject
// through the same matte and blends it over the accumulated frame
// (normal/screen/multiply/overlay, alpha-weighted so the plate
// outside the person is never blended). Preview == export: one
// chain, one request builder.
//
// MIGRATION / BYTE-IDENTICAL LEGACY: the single-effect config
// (TakeBackground.render) is untouched. renderLayers is absent on
// every pre-layer project, sanitize keeps it absent, and the
// payload builder emits exactly the legacy `render` block. A stack
// that is equivalent to a single effect (one layer, opacity 1,
// blend 'normal') ALSO collapses to the legacy `render` payload —
// only a real stack (2-3 layers, or opacity/blend on one) emits
// `renderLayers`. When a stack is stored, `render` mirrors the
// BOTTOM layer so older builds still show an effect instead of
// dropping to natural.

export type PersonEffectBlend = 'normal' | 'screen' | 'multiply' | 'overlay';

export const PERSON_EFFECT_BLENDS: readonly PersonEffectBlend[] = [
  'normal',
  'screen',
  'multiply',
  'overlay',
];

export const MAX_PERSON_EFFECT_LAYERS = 3;

export interface PersonEffectLayer {
  render: PersonRenderConfig;
  /** Layer opacity 0..1, multiplies the subject alpha. */
  opacity: number;
  blend: PersonEffectBlend;
}

export function isPersonEffectBlend(value: unknown): value is PersonEffectBlend {
  return (
    typeof value === 'string' &&
    (PERSON_EFFECT_BLENDS as readonly string[]).includes(value)
  );
}

/**
 * Hydration guard for a stored stack: invalid layers dropped
 * (a layer whose render sanitises to absent/'normal' is not a
 * layer), opacity clamped, unknown blend -> 'normal', capped at
 * MAX_PERSON_EFFECT_LAYERS (extra layers beyond the cap drop —
 * the cap is a render-cost contract, not a suggestion).
 * Undefined when nothing usable remains.
 */
export function sanitizePersonEffectLayers(
  raw: unknown,
): PersonEffectLayer[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const layers: PersonEffectLayer[] = [];
  for (const entry of raw) {
    if (layers.length >= MAX_PERSON_EFFECT_LAYERS) break;
    if (!entry || typeof entry !== 'object') continue;
    const l = entry as Record<string, unknown>;
    const render = sanitizePersonRender(l.render);
    if (!render) continue;
    layers.push({
      render,
      opacity: clamp(l.opacity, 1, 0, 1),
      blend: isPersonEffectBlend(l.blend) ? l.blend : 'normal',
    });
  }
  return layers.length > 0 ? layers : undefined;
}

/** True when the stack renders exactly as its single legacy
 *  `render` config — the payload then stays byte-identical. */
export function isLegacyEquivalentStack(
  layers: readonly PersonEffectLayer[] | undefined,
): boolean {
  return (
    !!layers &&
    layers.length === 1 &&
    layers[0].opacity === 1 &&
    layers[0].blend === 'normal'
  );
}

/** The effective stack for UI/native: stored layers when present,
 *  else the legacy single render as a one-layer stack, else []. */
export function effectivePersonEffectLayers(
  render: unknown,
  renderLayers: unknown,
): PersonEffectLayer[] {
  const layers = sanitizePersonEffectLayers(renderLayers);
  if (layers) return layers;
  const single = sanitizePersonRender(render);
  return single ? [{ render: single, opacity: 1, blend: 'normal' }] : [];
}

/** Native bridge form of one layer. The render block goes through
 *  personRenderPayload — THE translation point — so a layer can
 *  never drift from the single-effect payload shape. */
export interface NativePersonEffectLayerPayload {
  render: NativePersonRenderPayload;
  opacity: number;
  blend: PersonEffectBlend;
}

/**
 * Payload decision for a background's person effect, in one place:
 *  - no effect            -> {} (keys omitted, byte-identical)
 *  - legacy single / equivalent stack -> { render } (byte-identical
 *    to the pre-layer payload)
 *  - real stack           -> { renderLayers } (render omitted; the
 *    native chain is authoritative, no double-apply)
 */
export function personEffectPayload(
  render: unknown,
  renderLayers: unknown,
): {
  render?: NativePersonRenderPayload;
  renderLayers?: NativePersonEffectLayerPayload[];
} {
  const layers = sanitizePersonEffectLayers(renderLayers);
  if (!layers) {
    const single = personRenderPayload(render);
    return single ? { render: single } : {};
  }
  if (isLegacyEquivalentStack(layers)) {
    const single = personRenderPayload(layers[0].render);
    return single ? { render: single } : {};
  }
  const payloadLayers: NativePersonEffectLayerPayload[] = [];
  for (const layer of layers) {
    const translated = personRenderPayload(layer.render);
    if (translated) {
      payloadLayers.push({
        render: translated,
        opacity: layer.opacity,
        blend: layer.blend,
      });
    }
  }
  return payloadLayers.length > 0 ? { renderLayers: payloadLayers } : {};
}

// Pure stack edits (UI layer list). All return a NEW sanitised
// stack or undefined (= no effect / back to legacy-absent); the
// caller stores renderLayers + mirrors render = bottom layer.

export function withAddedPersonEffectLayer(
  layers: readonly PersonEffectLayer[],
  layer: PersonEffectLayer,
): PersonEffectLayer[] {
  return (
    sanitizePersonEffectLayers([...layers, layer]) ??
    sanitizePersonEffectLayers([layer]) ??
    []
  );
}

export function withoutPersonEffectLayer(
  layers: readonly PersonEffectLayer[],
  index: number,
): PersonEffectLayer[] | undefined {
  return sanitizePersonEffectLayers(layers.filter((_, i) => i !== index));
}

/** Move a layer one step toward the top (+1) or bottom (-1).
 *  Out-of-range moves return the stack unchanged (sanitised). */
export function withMovedPersonEffectLayer(
  layers: readonly PersonEffectLayer[],
  index: number,
  direction: 1 | -1,
): PersonEffectLayer[] | undefined {
  const next = [...layers];
  const target = index + direction;
  if (index < 0 || index >= next.length || target < 0 || target >= next.length) {
    return sanitizePersonEffectLayers(next);
  }
  const [moved] = next.splice(index, 1);
  next.splice(target, 0, moved);
  return sanitizePersonEffectLayers(next);
}

export function withPatchedPersonEffectLayer(
  layers: readonly PersonEffectLayer[],
  index: number,
  patch: Partial<PersonEffectLayer>,
): PersonEffectLayer[] | undefined {
  return sanitizePersonEffectLayers(
    layers.map((layer, i) => (i === index ? { ...layer, ...patch } : layer)),
  );
}

/** Blend math spec (mirrored in PosterStencil.swift blend kernel):
 *  blended colour for one channel, base = accumulated frame,
 *  top = layer subject colour (unpremultiplied), both 0..1. The
 *  kernel mixes base -> blended by subjectAlpha * layerOpacity,
 *  so outside the matte the plate is untouched for every mode. */
export function blendChannel(
  blend: PersonEffectBlend,
  base: number,
  top: number,
): number {
  const b = clamp01(base);
  const t = clamp01(top);
  switch (blend) {
    case 'screen':
      return 1 - (1 - b) * (1 - t);
    case 'multiply':
      return b * t;
    case 'overlay':
      return b < 0.5 ? 2 * b * t : 1 - 2 * (1 - b) * (1 - t);
    case 'normal':
    default:
      return t;
  }
}
