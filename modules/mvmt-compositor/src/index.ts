import { requireNativeView, requireOptionalNativeModule } from 'expo';
import { createElement, type ComponentType } from 'react';
import type { ViewStyle } from 'react-native';

// Matte-cache recipe single source (src/lib/matteCache.ts); the
// Swift engine mirrors it and tests/matte-cache.test.cjs fails on
// drift. Bridge defaults below read from it — no second literals.
import { PERSON_MASK_RECIPE } from '../../../src/lib/matteCache';
import type { VideoEffectKind } from '../../../src/lib/videoEffects';

/**
 * MvmtCompositor — MVMT Studio's native media engine (iOS only).
 *
 * ONE AVFoundation composition builder powers BOTH the native preview
 * player and the exporter, so what you preview is exactly what renders
 * (Overhaul Phase 1 contract — see modules/mvmt-compositor/README.md
 * for the full v2 spec the Swift side implements).
 *
 * This is a LOCAL Expo module with custom native code: it only exists in
 * development / EAS / sideload builds. In Expo Go the module is not
 * linked — `isCompositorAvailable()` is false and every function throws
 * or no-ops with a clear error instead of crashing.
 */

/**
 * Person-masking background for ONE clip (Editor → Background): the
 * engine segments the person out of the clip and composites them
 * over this background. Resolved by src/lib/backgrounds.ts from the
 * take's stored TakeBackground — catalog entries with bundled
 * artwork arrive as catalogId + the entry's require()d still/loop
 * resolved to a local file `uri` (expo-asset, src/lib/backgrounds.ts)
 * + gradient colours/poster title as the fallback plate; user
 * media as a sandbox `uri`. Absent on a clip = no masking,
 * original footage. Consumed natively by the Transitions.swift
 * per-clip stage (preview + export first pass, same code): the
 * person is cut out with the PRECOMPUTED per-take mask cache
 * (preparePersonMasksNative; live segmentation only as interim
 * fallback while a cache prepares), refined through
 * MaskEdgeRefiner (levels/core/guided-snap/choke/feather/
 * despill/light-wrap), and composited over this plate BEFORE
 * any transition blend.
 */
export interface CompositeClipBackground {
  kind:
    | 'location'
    | 'poster'
    | 'video'
    | 'photo'
    | 'solid'
    | 'gradient'
    | 'blurred'
    | 'transparent'
    | 'clip';
  /** Catalog id for bundled locations/posters. */
  catalogId?: string;
  /** file:// URI: user video/photo/poster image, or a bundled
   *  catalog still/animated loop resolved via expo-asset. Native
   *  picks the video plate by kind 'video' or mp4/mov/m4v
   *  extension, so bundled loops keep their picker kind. */
  uri?: string;
  /** Fallback gradient, top → bottom (#RRGGBB) — rendered only
   *  when no `uri` plate loads; never black. */
  gradientTop?: string;
  gradientBottom?: string;
  /** Poster title text, drawn on the gradient fallback plate
   *  only — never over loaded artwork. */
  posterTitle?: string;
  /** Solid plate colour (#RRGGBB, kind 'solid'); for kind
   *  'transparent' the solid colour EXPORT builds render (the
   *  MP4 writer carries no alpha). */
  color?: string;
  /** Two-colour gradient plate (kind 'gradient'). */
  gradientStart?: string;
  gradientEnd?: string;
  gradientDirection?: 'vertical' | 'horizontal' | 'diagonal' | 'diagonal-up';
  /** Blurred-original plate (kind 'blurred'): blur + dim amounts
   *  0..1 applied to the clip's own frame behind the sharp
   *  masked person. */
  blurAmount?: number;
  dimAmount?: number;
  /** Timeline-clip plate (kind 'clip'): source take id, for
   *  identity/diagnostics — the plate itself is `uri`, resolved
   *  by JS from the take reference and sampled like user video. */
  sourceTakeId?: string;
  /** Kind 'transparent' only: render the checkerboard plate in
   *  PREVIEW builds. Export builds ignore it and render the
   *  solid `color` fallback — preview/export differ here by
   *  design and the UI discloses it before rendering. */
  transparentPreview?: boolean;
  /** Mask Edge slider, -2 (tight) .. +2 (soft), default 0. Native
   *  resolves it to choke/feather radii in MaskEdgeQuality.swift
   *  (MaskEdgeResolved) — preview and export identically. */
  edge: number;
  /** Light match 0..1: edge light wrap only (wrap =
   *  lightMatch x 0.5 unless edgeDetail.wrap overrides).
   *  Subject colour match is composite.colorMatch. */
  lightMatch: number;
  /** Pro edge overrides (BackgroundPanel "Edge detail"), SPARSE:
   *  absent field = spec default, absent object = untouched edge
   *  (payload byte-identical to pre-expansion). Mirrors EdgeDetail
   *  in src/lib/maskEdge.ts; native record
   *  CompositeEdgeDetailRecord (Transitions.swift) maps them onto
   *  MaskEdgeParams. contract: extra choke px@1080w, −2 (expand)
   *  ..+2 (contract), default 0. soften: feather-sigma multiplier
   *  0..2, default 1. decontaminate: despill strength 0..1,
   *  default 0.8. snap: guided-snap strength 0..1, default 1.
   *  wrap: light-wrap amount 0..1 SEPARATE from lightMatch —
   *  absent = derived clamp(lightMatch)×0.5 (historical), present
   *  = absolute. */
  edgeDetail?: {
    contract?: number;
    soften?: number;
    decontaminate?: number;
    snap?: number;
    wrap?: number;
  };
  /** Pro compositing match (BackgroundPanel "Composite"):
   *  ABSENT = OFF (pre-existing projects unchanged); present
   *  = absent fields take subtle defaults (shadow 0.35 /
   *  shadowOffset 0.35 / colorMatch 0.3), new backgrounds
   *  stamp them explicitly. Mirrors
   *  BackgroundCompositeConfig in src/lib/compositeMatch.ts;
   *  native CompositeMatchRecord + ProCompositor
   *  (CompositeMatch.swift) render contact/ambient shadow
   *  from the matte and plate-temperature gains on the person.
   *  Light wrap is edgeDetail.wrap, not duplicated here. */
  composite?: {
    shadow?: number;
    shadowOffset?: number;
    colorMatch?: number;
  };
  /** Masked-person scale (Editor → Frame), 0.5..1.6, default 1. */
  personScale?: number;
  /** Person offset, fractions of canvas w/h (+right/+down). */
  personOffsetX?: number;
  personOffsetY?: number;
  /** Background plate fit: 'fill' (crop, default) | 'fit' (letterbox). */
  backgroundFit?: 'fill' | 'fit';
  /** Background plate opacity 0..1; absent = 1 (fully opaque).
   *  Native blends the plate over the clip's original frame at
   *  this alpha BEFORE the person composite (Transitions.swift
   *  stageClip), so the room shows through behind the sharp
   *  masked person; on the exact-original outline plate it is
   *  the identity. Resolved JS-side (segment override > take
   *  plate), emitted only when < 1 so untouched requests stay
   *  byte-identical. Preview and export carry it identically
   *  (one builder, one native stage). */
  backgroundOpacity?: number;
  /** Clone-from-another-take (clone person modes): the take whose
   *  masked person fills the extra copies, + its current file URI
   *  resolved JS-side. Absent = copies of the clip's own person.
   *  Native samples the clone at the same clip-local source time
   *  as the main clip (takes share the song region) and reads its
   *  precomputed mask under cloneTakeId; any failure (missing
   *  file/mask, no person) falls back to own-person copies. */
  cloneTakeId?: string;
  cloneUri?: string;
  /** Seamless-loop period (seconds) for bundled animated
   *  backgrounds (kind 'poster' + bundled mp4 `uri`, catalog
   *  animated-* in src/lib/backgrounds.ts). Native reads the
   *  plate on the poster-run-local clock and wraps sampling
   *  bucket-exactly at this period, so the loop never restarts
   *  at a cut and never holds its last frame. Absent = not a
   *  loop plate (user video loops by its own duration,
   *  clip-local, as before). */
  loopSeconds?: number;
  /** Effective animated-loop speed 0.25..2 (slider speed, or the
   *  beat-sync-quantized value — src/lib/loopSpeed.ts). Sent
   *  explicitly with loopSeconds, even at 1. Native plate phase
   *  = runLocalClock * amount * loopSpeed modulo loopSeconds
   *  (amount = morph/bloom; 1 settled, 0 frozen poster frame)
   *  (Transitions.swift videoBackgroundFrame); the same value
   *  rides poster.speed for the shader layer — one speed. */
  loopSpeed?: number;
  /** Precomputed-mask recipe the take's cache was built with
   *  (preparePersonMasksNative). Must match or the stage finds
   *  no cache and falls back to live segmentation. Defaults
   *  15 fps / 'auto' (HQ ladder; matteCache.ts recipe, emitted
   *  explicitly by backgrounds.ts). */
  maskFps?: number;
  maskQuality?: PersonMaskQuality;
  /** Stored mask short edge of the recipe (540 standard, 1080
   *  Max hi-res — src/lib/exportTiers.ts). Part of the cache key;
   *  absent = 540. */
  maskShortEdge?: number;
  /** Moving-poster animation; only when kind is 'poster'. All
   *  motion is a pure function of composition/clip time
   *  (Ken Burns zoom/pan, parallax + person counter-parallax,
   *  grain/light sweep, beat pulse) — preview == export. */
  poster?: {
    /** Slow pan/zoom drift amount, 0..1. */
    drift: number;
    grainLightSweep: boolean;
    beatPulse: boolean;
    /** Decor-element parallax drift 0..1, subtle (default 0.25). */
    elementDrift: number;
    /** Beat-pulse strength 0..1, subtle-capped natively (~2% scale). */
    beatPulseAmount: number;
    /** Parallax amplitude 0..1; absent = elementDrift. */
    parallax?: number;
    /** Song tempo for the beat pulse; absent = no pulse. */
    bpm?: number;
    /** Phase-clock seconds of a beat. */
    beatOffsetSeconds?: number;
    /** Master animate switch, resolved by JS (absent stored =
     *  true). false = still plate: shader layer off and loop
     *  plates freeze on their poster frame. */
    animate?: boolean;
    /** JS-driven shader morph amount 0..1 (preview switch);
     *  omit in export so the native bloom ramp plays. */
    animationAmount?: number;
    /** Effective animation speed 0.25..2 — the ONE speed slider:
     *  shader phase clock here, loop plate phase via loopSpeed
     *  (same value). Resolved by JS, absent = 1. */
    speed?: number;
    /** Bloom-in duration seconds (JS-resolved, default 0.8). */
    bloomSeconds?: number;
    /** Shader glow/depth/shimmer/halftone strengths 0..1
     *  (native defaults when absent). */
    glow?: number;
    depth?: number;
    shimmer?: number;
    halftone?: number;
    /** Beat-sync was applied to speed/loopSpeed (informational;
     *  native only reads the effective speed). */
    beatSync?: boolean;
  };
  /** Poster/stencil person render mode over this plate; absent =
   *  person as filmed. Translated from the stored config by
   *  personRenderPayload (src/lib/posterStencil.ts — the single
   *  JS→native translation point), rendered natively by
   *  PosterStencil.swift through the core/soft matte. */
  render?: CompositePersonRender;
  /** Layered person-effect stack (<= 3, bottom first), sent ONLY
   *  for a real stack — a legacy single effect / equivalent
   *  one-layer stack collapses to `render` above, byte-identical
   *  (personEffectPayload, src/lib/posterStencil.ts). Each layer's
   *  render block is translated by personRenderPayload, the same
   *  single translation point. Native chains the layers through
   *  PosterStencilRenderer, blending each premultiplied subject
   *  over the accumulated frame (alpha-weighted; plate outside
   *  the matte untouched). When present it is authoritative and
   *  `render` is omitted. */
  renderLayers?: CompositePersonEffectLayer[];
  /** Keyframe automation for this clip (docs/KEYFRAMES.md):
   *  sparse song-frame tracks the native stage evaluates per
   *  frame (personScale / effectIntensity / posterGlow /
   *  posterDepth / edge / lightMatch). Stamped per segment by
   *  edlToCompositeRequest with the segment's song frame; absent
   *  = every param static (byte-identical legacy payload). Speed
   *  keyframes never ride here — JS resolves them at the segment
   *  frame into clip.speed. */
  keyframes?: CompositeKeyframes;
  // No matte-engine override: the matte is always person
  // segmentation. Payloads from old builds/projects may still
  // carry a legacy matte-engine entry here at runtime; the
  // native record does not declare it, so bridge conversion
  // ignores it on decode.
}

/** One layer of a person-effect stack (mirrors
 *  PersonEffectLayerRecord in ios/Transitions.swift). */
export interface CompositePersonEffectLayer {
  render: CompositePersonRender;
  /** Layer opacity 0..1 (multiplies subject alpha). */
  opacity: number;
  blend: 'normal' | 'screen' | 'multiply' | 'overlay';
}

/** Keyframe tracks for one clip (mirrors KeyframesRecord in
 *  ios/Transitions.swift; spec src/lib/keyframes.ts). Keys are
 *  song frames; the stage evaluates at
 *  songFrameAtClipStart + (compositionTime - clipStart) * fps. */
export interface CompositeKeyframes {
  /** Project fps the song frames are counted at (30). */
  fps: number;
  /** Song frame at this segment's timeline start
   *  (regionStartFrame + timelineStartFrame). */
  songFrameAtClipStart: number;
  keys: CompositeKeyframe[];
}

export interface CompositeKeyframe {
  param:
    | 'personScale'
    | 'effectIntensity'
    | 'posterGlow'
    | 'posterDepth'
    | 'edge'
    | 'lightMatch';
  /** Song frame (integer >= 0). */
  frame: number;
  value: number;
  /** Curve arriving at this key from the previous one. */
  easing: 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'hold';
}

/**
 * How the masked person is rendered over the background plate
 * (mirrors PersonRenderRecord in ios/PosterStencil.swift
 * field-for-field; the Swift file header is the exact contract).
 * This is the NATIVE vocabulary — the stored/UI config
 * (src/lib/posterStencil.ts PersonRenderConfig) uses different
 * mode ids ('neon-outline'/'ink-splatter'/'echo-clone') and
 * per-mode prefixed fields, and personRenderPayload there is the
 * single translation point into this shape. Never send a stored
 * config across the bridge as-is.
 * 'silhouette' = solid `color`; 'stencil' = luminance posterized
 * into `levels` bands around `threshold`, mapped
 * shadow→highlight; 'duotone' = smooth shadow→highlight;
 * 'posterize' = bands over the exact `palette` stops (2..8;
 * shadow/mid/highlight carry nearest stops for the fallback
 * 3-stop ramp when palette is empty/short);
 * 'halftone' = dot grid (ink `color`, paper `highlightColor`
 * when `paperFill`); 'neon' = outline ring + glow in `color`
 * around the filmed subject (`filmedSubject`), or a dark
 * `shadowColor` / hollow interior when filmedSubject is false;
 * 'rgb-split' = matte-gated channel offset;
 * 'splatter' = filmed subject (or stencil ramp when
 * filmedSubject is false) with hash-dissolved edge + ink
 * droplets (`color`); 'sticker' = filmed subject in an outline
 * ring (`color`), drop shadow `shadowStrength`;
 * 'echo' = filmed subject over offset silhouette clones
 * (`color`, nearest-clone opacity `echoOpacity`, fading
 * ×`echoDecay` per step);
 * 'recursive-inset' = 2-3 nested centred copies of the whole
 * frame/person composite in bordered boxes (`echoCount` =
 * levels, clamped 2..3, slow zoom pulse on the EDL clock);
 * 'inset-clone' = offset bordered box copy/copies
 * (`echoCount` 1..3) tracking the matte centroid (fixed
 * drift without a usable matte). Inset aliases:
 * `splatterAmount` = box scale fraction, `splatterScale` =
 * 18 x zoom speed, `echoOffset`/`echoAngle` = centre offset,
 * `echoOpacity` = inset opacity, border = `color`
 * (near-black becomes white) at `outlineWidth` px with the
 * glow fields as border glow; `opacity` = subject opacity
 * in the base composite.
 * 'twin-clone'/'triple-clone'/'mirror-clone' = the filmed masked
 * person duplicated side-by-side (2 / 3 / flipped pair; aliases:
 * `echoCount` = copies, `splatterAmount` = centre spacing as a
 * fraction of canvas width, `splatterScale` px = 18 x per-copy
 * scale, `echoOffset`/`echoAngle` = group offset, `echoOpacity`
 * = copy opacity, `color`/`outlineWidth`/glow = per-copy
 * outline, `filmedSubject` true; geometry clonePersonLayers in
 * src/lib/posterStencil.ts).
 * Every field is required: app payloads always send the uniform
 * fully-resolved block (native record defaults exist only for
 * hand-built/legacy requests, where absent fields default).
 * Native clamps every field again defensively. Pixel params are
 * authored at a 1080-wide canvas and scaled natively; angles are
 * screen-space degrees (0 = frame right, positive toward frame
 * bottom).
 */
export interface CompositePersonRender {
  mode:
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
    // Artistic person modes (2026-12-30): native mode strings are
    // the stored ids verbatim (posterStencil.ts PERSON_EFFECT_MODES
    // / NATIVE_PERSON_RENDER_MODE) — the full artistic set must be
    // spellable here or personRenderPayload needs a cast to cross.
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
  /** Primary effect colour (#RRGGBB): silhouette fill, halftone
   *  ink, neon line/glow, splatter droplets, sticker outline,
   *  echo clones. */
  color: string;
  /** Ramp shadow colour / neon dark interior (#RRGGBB);
   *  posterize = darkest palette stop. */
  shadowColor: string;
  /** Posterize fallback-ramp mid colour (#RRGGBB) = palette
   *  stop nearest 0.5. */
  midColor: string;
  /** Ramp highlight / halftone paper colour (#RRGGBB);
   *  posterize = lightest palette stop. */
  highlightColor: string;
  /** Exact posterize palette stops, darkest → lightest,
   *  #RRGGBB each, 2..8. Read only in posterize mode; empty
   *  falls back to the shadow→mid→highlight ramp. */
  palette: string[];
  /** Luminance pivot 0..1. */
  threshold: number;
  /** Contrast around the threshold, 0.25..4. */
  contrast: number;
  /** Posterize bands: stencil/splatter 2..8, posterize 2..12
   *  (app sends 2..8). */
  levels: number;
  /** Band-edge anti-aliasing, fraction of one band, 0..0.5. */
  softness: number;
  /** Swap shadow/highlight; halftone flips dot coverage. */
  invert: boolean;
  /** Subject opacity over the plate, 0..1. */
  opacity: number;
  /** Halftone dot cell px @1080w, 4..48. */
  halftoneScale: number;
  /** Halftone grid rotation degrees, -90..90. */
  halftoneAngle: number;
  /** Halftone paper-filled dot gaps inside the matte. */
  paperFill: boolean;
  /** Neon ring / sticker outline px @1080w, 0..48
   *  (0 = no sticker outline). */
  outlineWidth: number;
  /** Neon glow, legacy single-knob approximation 0..1 — used
   *  only when glowRadius/glowIntensity are absent natively
   *  (sentinel defaults); app payloads carry the exact pair. */
  glowStrength: number;
  /** Neon glow falloff radius px @1080w, 0..80 (0 = no glow). */
  glowRadius: number;
  /** Neon glow strength at the ring, 0..1. */
  glowIntensity: number;
  /** Neon transparent interior (ignored when filmedSubject). */
  hollow: boolean;
  /** Neon/splatter subject is the person as filmed (app
   *  payloads: true; false = dark neon interior / stencil-ramp
   *  splatter subject, the pre-reconciliation native look). */
  filmedSubject: boolean;
  /** RGB-split offset px @1080w, 0..64. */
  splitAmount: number;
  /** RGB-split direction degrees, -180..180. */
  splitAngle: number;
  /** Splatter noise cell px @1080w, 4..64. */
  splatterScale: number;
  /** Splatter dissolve/droplet amount 0..1. */
  splatterAmount: number;
  /** Splatter hash seed, integer 0..9999. */
  seed: number;
  /** Echo clone count, integer 1..6. */
  echoCount: number;
  /** Echo clone step px @1080w, 0..170. */
  echoOffset: number;
  /** Echo clone direction degrees, -180..180. */
  echoAngle: number;
  /** Echo opacity fade multiplier per step, 0.1..0.95
   *  (app sends the JS factor 0.65). */
  echoDecay: number;
  /** Echo nearest-clone opacity 0..1, exact. */
  echoOpacity: number;
  /** Sticker drop-shadow strength 0..1 (app sends 0). */
  shadowStrength: number;
}

/**
 * One resolved per-cut video effect (CapCut-style sustained /
 * animation effect, src/lib/videoEffects.ts catalog), as resolved
 * by edlToCompositeRequest against the segment's TIMELINE length:
 * the window is concrete clip-local seconds (catalog anchor /
 * whole-cut defaults already folded in, clamped into the cut), so
 * the native kernel (VideoEffects.swift MvmtVideoEffectSpec) never
 * re-derives edit decisions. Preview and export carry the identical
 * list through the one request builder.
 *
 * `paramsJson` is the numeric param dictionary as JSON (Expo
 * records have no mixed-value dictionary field — same discipline
 * as transitionInParamsJson): catalog number params ride by name,
 * booleans as 1/0, and enum params are encoded numerically per the
 * VideoEffects.swift header — direction-like enums as `direction`
 * sign (+1 = the catalog default direction for the kind, -1 =
 * reversed), axis-like enums as `vertical` (1 = vertical axis,
 * 0 = horizontal, 0.5 = diagonal/quad where the catalog offers
 * it), remaining enums as their catalog option index under their
 * own key (unknown params are ignored natively until a kernel
 * reads them). Encoding lives in src/lib/edl.ts
 * (videoEffectParamsJson), driven by the catalog param specs.
 */
export interface CompositeClipVideoEffect {
  /** Catalog kind id (src/lib/videoEffects.ts VideoEffectKind). */
  kind: VideoEffectKind;
  /** Universal strength 0..1. */
  intensity: number;
  /** Window start, clip-local seconds from the cut start. */
  startOffsetSeconds: number;
  /** Window length in seconds (whole-cut effects carry the cut's
   *  full timeline length). */
  durationSeconds: number;
  /** Deterministic noise seed, assigned once on apply. */
  seed: number;
  /** Numeric params as JSON — see the interface header. */
  paramsJson: string;
}

export interface CompositeClipInput {
  /** Clip source: a `file://` URI or an absolute file path. */
  uri: string;
  /** Where the used range starts inside the source clip, in seconds. */
  startSeconds: number;
  /** How much of the clip to use, in seconds. */
  durationSeconds: number;
  /**
   * Playback rate of the clip's VIDEO (0.25–2, default 1): 0.5 plays
   * the source at half speed (twice as long on the timeline), 2 at
   * double speed. The native builder re-times the range with
   * `scaleTimeRange`, so preview and export honour it identically.
   * The master song is untouched — it always plays at 1x over the
   * whole cut. When the clip's own audio is included it is retimed
   * with the video, so A/V stay in sync (pitch follows the rate,
   * as in any slow-mo/fast-mo).
   */
  speed?: number;
  /**
   * Transition INTO this clip from the previous one (Edit Modes
   * Stage 3): 'dip' fades the outgoing clip to black and this one
   * in from black; 'crossfade' dissolves between them on a second
   * video track. The half-width below is the EFFECTIVE one,
   * computed by `transitionWindows` in src/lib/edl.ts (clamped so
   * windows never overlap and never exceed the neighbouring cuts)
   * — the native builder renders what it is told. Absent = hard
   * cut. The first clip's fields are ignored (no boundary there).
   */
  transitionInKind?: 'dip' | 'crossfade';
  /** Effective half-width of the transition, seconds. */
  transitionInHalfSeconds?: number;
  /**
   * True catalog id chosen in the transition inspector
   * (src/lib/transitions.ts — 32 classic/music/masked entries).
   * `transitionInKind` above is the renderable fallback the
   * current Swift builder understands (dip, else crossfade);
   * when the builder learns the catalog kernels it should prefer
   * this id + the resolved fields below (spec
   * docs/TRANSITION-ENGINE.md §3.2); the Swift builder prefers it
   * and routes the boundary through the GPU transition engine,
   * keeping `transitionInKind` as the legacy fallback spelling.
   */
  transitionInStyleKind?: string;
  /** Complete resolved catalog params (+ intensity/direction). */
  transitionInParams?: Record<string, number | string | boolean>;
  /** Same params as JSON — the form the Swift Record consumes
   *  (Expo records have no mixed-value dictionary field). */
  transitionInParamsJson?: string;
  /** Resolved progress curve name. */
  transitionInEasing?: string;
  transitionInMotionBlur?: number;
  transitionInFocalX?: number;
  transitionInFocalY?: number;
  transitionInColorHex?: string;
  /** Beat-aligned peak offset from the boundary, EDL frames
   *  (absent = peak on the boundary). */
  transitionInPeakOffsetFrames?: number;
  /** Deterministic noise seed for glitch/burn-style kernels. */
  transitionInSeed?: number;
  /** Effect strength 0..1 (inspector Intensity slider). */
  transitionInIntensity?: number;
  /** Travel direction for slide / push / whip. */
  transitionInDirection?: 'left' | 'right' | 'up' | 'down';
  /** Auto Mode picked this transition (kind already resolved). */
  transitionInAuto?: boolean;
  /**
   * Background mode across this clip's entry boundary
   * (transitions.ts): 'continuity' = stable location, one shared
   * background holds still while only the performer transitions;
   * 'person-only' / 'background-only' / 'background-cut' are the
   * other masked modes. Absent = 'with-clip' (the background
   * transitions with the clip). Sent even on a hard cut — it is a
   * boundary property, not an effect property.
   */
  transitionBackgroundMode?: 'with-clip' | 'continuity' | 'person-only' | 'background-only' | 'background-cut';
  /**
   * Location jump-cut on the beat: swap the background location
   * hard on the beat nearest the boundary instead of blending.
   * `locationJumpCutOffsetFrames` is that beat's offset from the
   * boundary in EDL frames (negative = just before the cut).
   */
  locationJumpCutOnBeat?: boolean;
  locationJumpCutOffsetFrames?: number;
  /** Person-masking background for this clip; absent = None. */
  background?: CompositeClipBackground;
  /**
   * Per-cut video effects stack (<= 8, applied in order over the
   * staged frame — mask/background/Look already applied), resolved
   * by edlToCompositeRequest. Whole-frame effects: they need NO
   * person mask, so their presence never adds the take to
   * maskRequiredTakeIds. Absent = no effects, the historical
   * request byte-identical.
   */
  videoEffects?: CompositeClipVideoEffect[];
  /**
   * This clip's OWN resolved look (per-take look, stamped by
   * withPerTakeLooks in src/lib/backgrounds.ts). Only read when
   * `lookIsOverride` is true: then it REPLACES the request-level
   * `look` (the project grade) for this clip's span, and null is
   * an explicit no-grade (the take's Original) even when the
   * project is graded. Absent/false `lookIsOverride` = inherit
   * the request grade, the historical behaviour.
   */
  look?: ResolvedLookParams | null;
  /** True = `look` above (incl. null) overrides the request grade. */
  lookIsOverride?: boolean;
  /** Stable take id the precomputed mask cache is keyed by
   *  (preparePersonMasksNative must use the same id). */
  takeId?: string;
  /**
   * Person placement for this clip (Editor → Frame), resolved
   * segment > take > project by src/lib/edl.ts: subject scale
   * 0.5..1.6 and offsets as fractions of canvas width/height
   * (+right/+down). The builder folds it into the clip's layer
   * transform ONCE — with a masking background that layer is the
   * cut-out person (the background plate stays full-canvas and
   * untransformed); without one it reframes the whole clip.
   * Absent = identity, the historical aspect-fill transform.
   * (CompositeClipBackground carries the same fields for the
   * background payload; the clip-level fields win and the
   * transform is never applied twice.)
   */
  personScale?: number;
  personOffsetX?: number;
  personOffsetY?: number;
  /** When true, the clip's own audio is dropped entirely. */
  muted: boolean;
  /** Volume of the clip's own audio when not muted (0–1). */
  volume: number;
}

/** One timed word inside a composite lyric line (composition seconds). */
export interface CompositeLyricWord {
  text: string;
  startSeconds: number;
  endSeconds: number;
}

/** One lyric line in COMPOSITION seconds (already song→timeline mapped). */
export interface CompositeLyricLine {
  text: string;
  startSeconds: number;
  endSeconds: number;
  words?: CompositeLyricWord[];
  /**
   * Stored lyric intelligence (Styles Redesign Stage 2) — only
   * emitted when an Extra Style template is active. Renderers read
   * these, they never compute them.
   */
  emoji?: string;
  tone?: 'joy' | 'sad' | 'anger' | 'love' | 'hype';
  /** Word indices (into `words`, or into the line's whitespace
   *  tokens when it has none) to emphasize. */
  emphasisWordIndices?: number[];
}

/**
 * The animation parameters a lyric style resolves to — the full
 * parametric model from src/lib/lyricAnimations.ts, whose header is
 * the shared renderer spec both the JS overlay and the native text
 * renderer implement. The native side applies these generically; it
 * has no preset catalog.
 */
export interface LyricAnimationParams {
  enterSecs: number;
  exitSecs: number;
  fromOpacity: number;
  fromXOffsetFrac: number;
  fromYOffsetFrac: number;
  fromScale: number;
  fromRotateDeg: number;
  wordMode: 'none' | 'stagger' | 'karaoke' | 'typewriter';
  wordStaggerSecs: number;
  emphasisScale: number;
}

/**
 * A lyric style with every choice RESOLVED: the font is a PostScript
 * name (the native renderer looks it up directly; bold already folded
 * in when the family has a real bold face), and the animation is the
 * parameter set above.
 */
export interface ResolvedLyricStyle {
  fontPostScriptName: string;
  /** Font size as a fraction of the canvas WIDTH. */
  sizeRatio: number;
  color: string;
  strokeColor?: string;
  /** Outline width as a fraction of the font size. */
  strokeWidthRatio?: number;
  background: 'none' | 'pill';
  backgroundColor?: string;
  position: 'top' | 'center' | 'bottom';
  /** Fine vertical nudge, fraction of the canvas height,
   * positive = up. Always emitted (0 when unset). */
  verticalOffsetRatio: number;
  /** Maximum line width, fraction of the canvas width.
   * Always emitted (0.88 when unset). */
  maxWidthRatio: number;
  bold: boolean;
  animation: LyricAnimationParams;
}

/**
 * An Extra Style template's decor, RESOLVED (Styles Redesign
 * Stage 2): every field present, defaults folded in by
 * `resolveLyricDecor`. The native side applies it generically —
 * one CALayer-subtree builder per `kind` — it has no template
 * catalog. Absent = classic style, no decor.
 */
export interface ResolvedLyricDecor {
  kind:
    | 'emoji-row'
    | 'chat-bubble'
    | 'comic-burst'
    | 'sticker-frame'
    | 'scanlines'
    | 'glow'
    | 'cursor'
    | 'burst'
    | 'pill'
    | 'rule'
    | 'spray'
    | 'shadow'
    | 'duet'
    | 'ghost-trail'
    | 'rain'
    | 'bounce'
    | 'wave-path'
    | 'typing-dots'
    | 'split-screen'
    | 'none';
  /** Accent colour (#RRGGBB or rgba()). */
  color: string;
  /** Second colour. */
  secondaryColor: string;
  /** 0..1. For kind 'none' it is the line's text opacity. */
  opacity: number;
  /** Size multiplier. */
  scale: number;
  /** Free text (e.g. the comic burst word). */
  text: string;
  /** Static rotation of the whole line, degrees. */
  rotationDeg: number;
  /** Letter-spacing as a fraction of the font size. */
  tracking: number;
  /** Horizontal alignment of the line. */
  align: 'left' | 'center' | 'right';
}

/** The lyrics payload of a composite request (composition seconds). */
export interface CompositeLyrics {
  lines: CompositeLyricLine[];
  style: ResolvedLyricStyle;
  /** Extra Style decor — present only when a template is active. */
  decor?: ResolvedLyricDecor;
}

export interface CompositeRequest {
  /** The timeline: clips are laid end-to-end in array order. */
  clips: CompositeClipInput[];
  /** Master audio track (music) laid over the whole cut. Optional. */
  audioUri?: string | null;
  /** Where to start inside the master track, in seconds. Default 0. */
  audioStartSeconds?: number;
  /** Master track volume (0–1). Default 1. */
  audioVolume?: number;
  /** Output canvas width in pixels. Default 1080 (9:16 portrait). */
  canvasWidth?: number;
  /** Output canvas height in pixels. Default 1920. */
  canvasHeight?: number;
  /**
   * Output aspect mode ('9:16' | '16:9' | '4:5' | '1:1' |
   * '21:9'). Absent = '9:16' (historical). JS sends the mode's
   * exact export canvas in canvasWidth/Height (1080×1920 /
   * 1920×1080 / 1080×1350 / 1080×1080 / 2520×1080, tier-scaled
   * for Balanced/Small); the builder uses it to validate/repair
   * the canvas ratio and for overlay safe areas, never to
   * override a tier-scaled canvas back to full size.
   */
  aspect?: '9:16' | '16:9' | '4:5' | '1:1' | '21:9';
  /**
   * Requested frame rate. Default 30 (the EDL grid). The native
   * builder renders EXACTLY this cadence
   * (videoComposition.frameDuration = 1/frameRate) — there is no
   * native 60fps floor (that floor was reverted with the Edit-screen
   * crash fix). Callers that want 60 must ask for it: High/TikTok
   * exports do, and NativePreview floors preview requests at 60.
   */
  frameRate?: number;
  /** Caller-chosen id for progress events + cancellation. Optional. */
  exportId?: string;
  /**
   * Watermark overlay (the MVMT studio logo lockup) on the rendered
   * video: semi-transparent, flipping between the top-left and
   * bottom-right corners every 5 seconds. Applies to preview and
   * export identically. Default off.
   */
  watermarkEnabled?: boolean;
  /**
   * `file://` URI or path of the transparent watermark PNG. Only used
   * when `watermarkEnabled` is true; if the image cannot be loaded
   * the video renders without a watermark rather than failing.
   */
  watermarkImageUri?: string | null;
  /**
   * Lyrics burned into the EXPORT render (timed text layers in the
   * same animation tool as the watermark). Like the watermark, this
   * is EXPORT-ONLY: preview compositions are built tool-free (a
   * composition carrying the tool throws when assigned to a player
   * item), and previews draw the identical payload through the JS
   * LyricsOverlay instead. Null/absent = no lyrics.
   */
  lyrics?: CompositeLyrics | null;
  /**
   * A resolved video look (src/lib/looks.ts — preset + intensity +
   * overrides already folded into ONE numeric param set by the JS
   * side; the engine applies the numbers blindly as a CI filter
   * chain). Unlike the watermark/lyrics this DOES apply to previews:
   * the grade is part of the composition itself, so the editor
   * preview and the export render show the same picture. Null/absent
   * (or the identity set) = no filtering.
   */
  look?: ResolvedLookParams | null;
  /**
   * EXPORT SIZE CONTROL — render-only fields: they never touch the
   * composition, so the preview built from this same request stays a
   * truthful picture of the cut; they only change how the rendered
   * FILE is encoded. AVAssetExportSession can't take a bitrate, so
   * when either field is set the engine renders as usual and then
   * transcodes the finished file (reader → writer) at an explicit
   * video bitrate: `exportVideoBitrate` directly, or one computed
   * from `exportTargetSizeMB` and the measured duration. Absent =
   * the render is delivered exactly as the export session wrote it.
   */
  exportVideoBitrate?: number | null;
  /** Target TOTAL file size in MB (1 MB = 1,000,000 bytes). */
  exportTargetSizeMB?: number | null;
  /** Codec for the size-control transcode. Default 'h264'. */
  exportCodec?: 'h264' | 'hevc' | null;
  /**
   * HQ export tier (docs/HQ-EXPORT.md, src/lib/exportTiers.ts) —
   * RENDER-ONLY. 'standard'/absent = historical single pass.
   * 'hq' = multi-pass: clean stage, then grade+lyrics+watermark
   * burn-in pass at exportVideoBitrate. 'max' = hq plus a
   * supersampled stage (exportSupersample) Lanczos-downscaled to
   * canvasWidth/Height in pass 2. A failed pass 2 on hq/max fails
   * the export visibly instead of delivering the clean stage.
   */
  exportTier?: 'standard' | 'hq' | 'max' | null;
  /** Stage supersample factor per axis (Max: 1.25). Absent = 1. */
  exportSupersample?: number | null;
  /**
   * Auto volume: when true, the engine measures the master song's
   * loudness (K-weighted LUFS + sample peak, BS.1770-style) and gains
   * the song inside the composition to the platform level (−14 LUFS,
   * peaks capped at −1 dBFS). Part of the composition, so previews
   * and exports agree. Absent/false = unity gain, the historical
   * behaviour. Measurement failure or silence leaves the gain at
   * unity, silently. Record-time playback and sync measurement are
   * never affected — only the built composition.
   */
  normalizeVolume?: boolean;
  /**
   * Before/after compare INITIAL state (Editor → Scene, src/lib/
   * previewCompare.ts) — PREVIEW-ONLY. createPreview seeds the new
   * preview's live compare state from it (so a rebuild mid-compare
   * never flashes the composite); later changes go through
   * setPreviewCompare on the existing preview, never a rebuild.
   * renderVideo strips this field before the bridge and the native
   * builder installs compare state only on preview builds, so an
   * export can never render original/matte/split. Absent = off.
   */
  previewCompare?: PreviewComparePayload | null;
  /**
   * Animate-switch morph INITIAL state — PREVIEW-ONLY, same
   * discipline as previewCompare: createPreview seeds the new
   * preview's live morph state from it (a rebuild mid-morph
   * never flashes the un-morphed poster); later amount updates
   * go through setPreviewPosterMorph at rAF rate, never a
   * rebuild. renderVideo strips it and the native builder
   * installs morph state only on preview builds, so export
   * always renders the animate bool + native per-run bloom.
   * Absent = no morph.
   */
  previewPosterMorph?: PreviewPosterMorphPayload | null;
}

/** Scene-tab compare state as it crosses the bridge. 'original' =
 *  unmasked footage, 'matte' = refined alpha as B/W, 'split' =
 *  original left of `splitX` (fraction of canvas width), composite
 *  right, in the same staged frame. */
export interface PreviewComparePayload {
  mode: 'off' | 'original' | 'matte' | 'split';
  splitX: number;
}

/** Animate-switch morph state as it crosses the bridge:
 *  amount 0..1 (0 = frozen poster frame / exact still, 1 =
 *  full animation; native scales plate clock + drift by it),
 *  scoped to takeIds (empty = every poster clip). */
export interface PreviewPosterMorphPayload {
  amount: number;
  takeIds: string[];
}

/**
 * A video look with every choice RESOLVED to numbers (src/lib/looks.ts
 * does the resolving; this mirrors types.ts LookParams). The native
 * side maps the set onto a Core Image chain: CIExposureAdjust →
 * CITemperatureAndTint → CIColorControls → CIVibrance →
 * CISharpenLuminance → CIVignette, skipping stages at identity.
 */
export interface ResolvedLookParams {
  brightness: number;
  contrast: number;
  saturation: number;
  exposureEV: number;
  /** Warmth offset on the 6500K CI neutral (positive = warmer). */
  temperature: number;
  vibrance: number;
  sharpen: number;
  vignette: number;
}

export interface CompositeResult {
  /** `file://` URI of the rendered mp4 (in the app caches directory). */
  uri: string;
  /**
   * MEASURED duration of the written file, in seconds — read back from
   * the rendered asset, never the requested duration.
   */
  durationSeconds: number;
  /** Measured frame width of the written file (display size). */
  width: number;
  /** Measured frame height of the written file (display size). */
  height: number;
  /**
   * MEASURED byte size of the delivered file (after any size-control
   * transcode). Optional: absent in older native builds.
   */
  fileSizeBytes?: number;
  /**
   * The video bitrate (bps) the size-control transcode actually
   * applied, when one ran — including a corrective second pass.
   * Null/absent when the file is the untouched export-session render.
   */
  appliedVideoBitrate?: number | null;
  /**
   * The loudness gain (dB) auto volume applied to the song inside
   * the composition, when the request asked for normalization and a
   * measurement produced one. Null/absent when the toggle was off,
   * the song couldn't be measured, or it counted as silence.
   */
  appliedGainDb?: number | null;
  /** Tier that actually rendered the delivered file (echoed from
   *  the request after pass 2 succeeded; absent in older builds). */
  appliedExportTier?: string | null;
  /** Stage supersample actually applied (Max: 1.25). */
  appliedSupersample?: number | null;
}

/** Measured facts about a media file, from the native inspector. */
export interface AssetInfo {
  durationSeconds: number;
  /** Display size (rotation applied). 0 when the file has no video track. */
  width: number;
  height: number;
  /** Nominal frame rate of the first video track, 0 when unknown. */
  frameRate: number;
  hasVideo: boolean;
  hasAudio: boolean;
  /**
   * Start time of the first video track inside the file, in seconds (its
   * timeRange start — where the first frame sits on the asset timeline).
   * Optional: absent in older native builds; 0 when there is no video track.
   */
  videoStartSeconds?: number;
  /**
   * Start time of the first audio track inside the file, in seconds.
   * Optional: absent in older native builds; 0 when there is no audio track.
   */
  audioStartSeconds?: number;
  /**
   * Duration of the first video track's timeRange, in seconds.
   * Optional: absent in older native builds; 0 when there is no video track.
   */
  videoDurationSeconds?: number;
  /**
   * Duration of the first audio track's timeRange, in seconds.
   * Optional: absent in older native builds; 0 when there is no audio track.
   */
  audioDurationSeconds?: number;
}

/**
 * Outcome of a native per-take sync measurement (`measureTakeSync`).
 *
 * - `measured` — the mic audio correlated confidently with the master
 *   song; `songPositionAtFirstFrameSeconds` is set.
 * - `noSongInMic` — the take has no audio track, or its audio is too
 *   quiet to contain the song (e.g. recorded with earbuds).
 * - `lowConfidence` — a best alignment was found but failed the
 *   confidence gates; the numbers are diagnostics only and
 *   `songPositionAtFirstFrameSeconds` is null so callers cannot
 *   accidentally apply the correction.
 * - `outOfWindow` — the best alignment falls outside the search window
 *   around the expected position.
 * - `error` — the measurement could not run (missing/unreadable file,
 *   decode failure).
 */
export type TakeSyncStatus = 'measured' | 'noSongInMic' | 'lowConfidence' | 'outOfWindow' | 'error';

/** Result of measuring a take's true sync offset from its recorded file. */
export interface TakeSyncMeasurement {
  status: TakeSyncStatus;
  /**
   * Song position (seconds into the master song) at the take's first
   * VIDEO frame. Only set when `status` is `'measured'`.
   */
  songPositionAtFirstFrameSeconds: number | null;
  /**
   * Intra-file A/V offset δ = audioTrack.start − videoTrack.start, in
   * seconds — a pure file fact, set whenever both tracks exist, even
   * when the correlation itself was not confident.
   */
  intraFileAvOffsetSeconds: number | null;
  /** Normalised correlation ρ ∈ [0, 1] at the refined peak. */
  confidence: number | null;
  /** Peak / second-peak ratio (second peak ≥ 50 ms from the winner). */
  peakRatio: number | null;
}

/** Result of `waveformPeaks` — real decoded waveform peaks. */
export interface WaveformPeaks {
  /**
   * Normalised per-bucket peak amplitudes (0..1, floored natively at
   * ~0.06 so quiet sections still render), evenly spaced across the
   * track's duration.
   */
  peaks: number[];
  /** Track duration in seconds — the span the buckets cover. */
  durationSeconds: number;
}

/** Result of `analyzeDrumBands` — per-hop drum band energies. */
export interface DrumBandPayload {
  /**
   * Seconds between successive hops (~0.01; the exact native
   * value — use it, never a hardcoded 0.01). Hop i covers song
   * time [i × hopSeconds, (i + 1) × hopSeconds), from the audio
   * track's start.
   */
  hopSeconds: number;
  /** Per-hop RMS of the ~60–150 Hz band (kick fundamental). */
  low: number[];
  /** Per-hop RMS of the ~180–500 Hz band (snare body). */
  mid: number[];
  /** Per-hop RMS of the ~2–8 kHz band (snare snap / hats). */
  high: number[];
  /**
   * Span the arrays cover, in seconds: the track duration,
   * capped natively at 15 minutes (longer files are analyzed
   * over their first 15 minutes only).
   */
  durationSeconds: number;
}

/** Arguments for `startCapture` (the native song-synced recorder). */
export interface CaptureStartArgs {
  /**
   * Master song file (`file://` URI or absolute path), or null to
   * record without a song clock (video + mic only — the result's
   * `firstFrameSongPositionSeconds` will be null).
   */
  songUri: string | null;
  /** Where to start inside the master song, in seconds. */
  songStartSeconds: number;
  /**
   * Native safety stop: the capture finishes itself at this duration
   * so a hung JS side can never record forever. <= 0 = no limit.
   */
  maxDurationSeconds: number;
}

/** Result of `stopCapture` — measured from the written file. */
export interface CaptureResult {
  /** `file://` URI of the recorded mp4 (app caches directory). */
  uri: string;
  /** MEASURED duration of the written file, in seconds. */
  durationSeconds: number;
  /** Measured frame width of the written file (display size). */
  width: number;
  /** Measured frame height of the written file (display size). */
  height: number;
  /**
   * The master song's position (seconds, same timeline as
   * `CaptureStartArgs.songStartSeconds`) at the FIRST captured video
   * frame — measured natively: the coordinator owns both clocks (an
   * AVPlayer for the song and the capture session), and converts the
   * first frame's host-clock presentation timestamp through the
   * player item's host-time mapping. Null when no song was supplied
   * or the player wasn't ready/playing when the first frame landed.
   */
  firstFrameSongPositionSeconds: number | null;
  /**
   * Intra-file A/V offset of the written file:
   * audioTrack.start − videoTrack.start, in seconds. Null when the
   * file has no audio track.
   */
  intraFileAvOffsetSeconds: number | null;
}

/** Props for the `CapturePreview` native view. */
export interface CapturePreviewProps {
  facing: 'front' | 'back';
  torch: boolean;
  /**
   * Expo-style zoom 0..1 — mapped natively to a device zoom factor of
   * 1 + zoom × 5, clamped to the device's maximum.
   */
  zoom: number;
  /**
   * Front-camera mirroring, applied consistently to the preview and
   * the recorded file (matching expo-camera's mirror preference).
   */
  mirrored: boolean;
  /** Keeps the capture session running (live preview) while true. */
  active: boolean;
  style?: ViewStyle;
}

export interface ExportProgressEvent {
  exportId: string;
  /** Overall 0..1, stage-weighted by the engine. */
  progress: number;
  /** 'rendering' | 'finishing' | 'repairing' | 'preparing'. */
  stage?: string;
  /** Frames done in the current stage (real appended buffers in
   * the transcode; session fraction x total in the render pass). */
  framesDone?: number;
  framesTotal?: number;
}

export type PreviewStatus = 'loading' | 'ready' | 'playing' | 'paused' | 'ended' | 'error';

export interface PreviewProgressEvent {
  previewId: string;
  positionSeconds: number;
  durationSeconds: number;
  playing: boolean;
}

export interface PreviewStatusEvent {
  previewId: string;
  status: PreviewStatus;
  message?: string;
}

type Listener<T> = (event: T) => void;
interface Subscription {
  remove(): void;
}

/**
 * Person-mask precompute (Editor -> Background): masks are computed
 * OFFLINE per take — Vision segmentation sampled at `fps` (default
 * 15) at 540x960, stabilized (bidirectional motion-compensated EMA),
 * optical-flow intermediates baked to 2x fps (30), cached on disk as
 * an HEVC mask video (~1-4 MB per 30 s take) keyed by take id +
 * source hash. Preview and export read the same cache; mask lookup
 * is by TAKE-LOCAL SOURCE TIME only. See
 * docs/audits/mask-temporal-stability.md and src/lib/personMasks.ts
 * (queue + progress hook + triggers).
 */
export type PersonMaskQuality = 'auto' | 'balanced' | 'accurate' | 'fast';

/** Sparse quality mode (absent = 'auto'): auto = HQ ladder
 *  (instance union iOS 17+ / semantic accurate below),
 *  hq = pin semantic accurate, live = pin semantic fast.
 *  Resolved to PersonMaskQuality in personMasks.ts. */
export type PersonMaskQualityMode = 'auto' | 'live' | 'hq';

export type PersonMaskStage =
  | 'queued'
  | 'segmenting'
  | 'paused-thermal'
  | 'stabilizing'
  | 'baking'
  | 'cached'
  | 'done'
  | 'cancelled'
  | 'failed'
  | 'deferred-low-power';

export interface PersonMaskProgressEvent {
  takeId: string;
  /** 0..1 across segmenting/stabilizing/baking. */
  progress: number;
  stage: PersonMaskStage;
}

export interface PersonMaskStatus {
  status: 'ready' | 'preparing' | 'missing';
  progress?: number;
  stage?: PersonMaskStage;
  failureReason?: string;
  sampleCount?: number;
  frameCount?: number;
  /** Segmentation sample rate the cache was built with. */
  fps?: number;
  /** Baked mask rate (2x sample rate). */
  bakedFps?: number;
  quality?: PersonMaskQuality;
  /** Stored mask short edge of the recipe (540 / 1080 Max). */
  maskShortEdge?: number;
  /** Which ladder rung produced the samples, by count
   *  (instance / instance+crowd-semantic / semantic-* /
   *  empty-verified) — diagnostics, absent on old caches. */
  segmentationSources?: Record<string, number>;
  width?: number;
  height?: number;
  durationSeconds?: number;
  cacheBytes?: number;
  maskVideoUri?: string;
  cached?: boolean;
}

export interface PersonMaskPrepareOptions {
  /** Segmentation sample rate, 5..30 (default 15 -> baked 30). */
  fps?: number;
  /** Vision quality tier (default 'auto', the HQ ladder). */
  quality?: PersonMaskQuality;
  /** Sparse mode sugar for quality (auto/live/hq); an explicit
   *  quality wins. Absent = auto. */
  qualityMode?: PersonMaskQualityMode;
  /** Stored mask short edge (540 standard; 1080 = Max hi-res
   *  recipe, src/lib/exportTiers.ts). Part of the cache key. */
  maskShortEdge?: number;
  /** Defer instead of running in Low Power Mode. */
  deferInLowPower?: boolean;
}

interface NativeMvmtCompositorModule {
  renderVideo(request: CompositeRequest): Promise<CompositeResult>;
  cancelExport(exportId: string): Promise<void>;
  inspectAsset(uri: string): Promise<AssetInfo>;
  measureTakeSync(
    takeUri: string,
    songUri: string,
    expectedSongPositionAtTakeStartSeconds: number,
    searchWindowSeconds: number,
  ): Promise<TakeSyncMeasurement>;
  waveformPeaks(uri: string, buckets: number): Promise<WaveformPeaks | null>;
  // Optional: builds predating drum band analysis don't link it.
  analyzeDrumBands?(uri: string): Promise<DrumBandPayload | null>;
  prepareEqSong(uri: string): Promise<string>;
  prepareMixMasterSong(
    uri: string,
    correctiveEnabled: boolean,
    correctiveIntensity: number,
    masterEnabled: boolean,
    masterIntensity: number,
  ): Promise<string>;
  getMixMasterProfile(
    uri: string,
    correctiveEnabled: boolean,
    correctiveIntensity: number,
    masterEnabled: boolean,
    masterIntensity: number,
  ): Promise<string | null>;
  exportMixMasterAac(sourceUri: string, destinationUri: string): Promise<string | null>;
  isCaptureAvailable(): boolean;
  startCapture(args: CaptureStartArgs): Promise<void>;
  stopCapture(): Promise<CaptureResult>;
  prepareSong(songUri: string | null): Promise<void>;
  setCaptureQuality(quality: string): Promise<void>;
  setCaptureStabilization(enabled: boolean): Promise<void>;
  setCaptureExposureLock(enabled: boolean): Promise<void>;
  createPreview(request: CompositeRequest): Promise<string>;
  setPreviewQualityMode?(mode: string): Promise<void>;
  getPreviewQualityDiagnostics?(): Promise<string>;
  setPreviewPaused(previewId: string, paused: boolean): Promise<void>;
  setPreviewCompare?(previewId: string, mode: string, splitX: number): Promise<void>;
  setPreviewPosterMorph?(
    previewId: string,
    amount: number,
    takeIdsJson: string,
  ): Promise<void>;
  seekPreview(previewId: string, seconds: number): Promise<void>;
  releasePreview(previewId: string): Promise<void>;
  preparePersonMasks?(
    takeId: string,
    takeUri: string,
    fps: number,
    quality: string,
    deferInLowPower: boolean,
    maskShortEdge: number,
  ): Promise<string | null>;
  personMaskStatus?(
    takeId: string,
    takeUri: string,
    fps: number,
    quality: string,
    maskShortEdge: number,
  ): Promise<string>;
  cancelPersonMaskPrepare?(takeId: string): Promise<void>;
  invalidatePersonMaskCache?(takeId: string): Promise<number>;
  prunePersonMaskCache?(maxBytes: number): Promise<string>;
  personMaskCacheStats?(): Promise<string>;
  pinPersonMaskCache?(
    takeId: string,
    takeUri: string,
    fps: number,
    quality: string,
    maskShortEdge: number,
  ): Promise<boolean>;
  unpinPersonMaskCache?(
    takeId: string,
    takeUri: string,
    fps: number,
    quality: string,
    maskShortEdge: number,
  ): Promise<void>;
  addListener(eventName: 'onExportProgress', listener: Listener<ExportProgressEvent>): Subscription;
  addListener(eventName: 'onPreviewProgress', listener: Listener<PreviewProgressEvent>): Subscription;
  addListener(eventName: 'onPreviewStatus', listener: Listener<PreviewStatusEvent>): Subscription;
  addListener(eventName: 'onPersonMaskProgress', listener: Listener<PersonMaskProgressEvent>): Subscription;
}

// Optional require: null (never throws) in Expo Go or any build where the
// native module was not linked.
const nativeModule = requireOptionalNativeModule<NativeMvmtCompositorModule>('MvmtCompositor');

/**
 * True only when the native MvmtCompositor module is linked into the
 * running binary — i.e. in a development/EAS/sideload build, never in
 * Expo Go.
 */
export function isCompositorAvailable(): boolean {
  return nativeModule != null;
}

function requireModule(): NativeMvmtCompositorModule {
  if (!nativeModule) {
    throw new Error(
      'MvmtCompositor is not available in this build. The native media engine needs a ' +
        'development or sideload build of MVMT Studio — it cannot run in Expo Go.',
    );
  }
  return nativeModule;
}

/**
 * Render the timeline described by `request` into a single mp4.
 * The result's duration/size are MEASURED from the written file.
 * Progress arrives via `addExportProgressListener` (keyed by the
 * request's `exportId`); `cancelExport(exportId)` aborts the render.
 */
export async function renderVideo(request: CompositeRequest): Promise<CompositeResult> {
  const mod = requireModule();
  if (!request.clips || request.clips.length === 0) {
    throw new Error('MvmtCompositor.renderVideo requires at least one clip.');
  }
  // Export safety: previewCompare is a preview-only field (Scene-tab
  // before/after). Strip it here so it never crosses the bridge on
  // an export; native also ignores it on export builds (second lock).
  if (request.previewCompare !== undefined || request.previewPosterMorph !== undefined) {
    const stripped = { ...request };
    delete stripped.previewCompare;
    delete stripped.previewPosterMorph;
    return mod.renderVideo(stripped);
  }
  return mod.renderVideo(request);
}

export async function cancelExport(exportId: string): Promise<void> {
  if (!nativeModule) return;
  return nativeModule.cancelExport(exportId);
}

/** Measure a media file natively (true duration, display size, fps, tracks). */
export async function inspectAsset(uri: string): Promise<AssetInfo> {
  return requireModule().inspectAsset(uri);
}

/**
 * Measure a take's TRUE sync offset from the recorded file itself —
 * the replacement for the JS player-position estimate sampled before
 * `recordAsync` (which misses the camera's variable spin-up time).
 *
 * Natively: the take's per-track timeRanges give the intra-file A/V
 * offset, and the take's mic audio (which captured the song playing
 * aloud) is cross-correlated against the master song — a coarse
 * envelope pass over the search window, then a sample-accurate raw-PCM
 * refinement. The result is the song position at the take's first
 * video frame.
 *
 * Expected failure modes (no song in the mic track, low correlation
 * confidence, alignment outside the window, unreadable files) are
 * reported via `TakeSyncMeasurement.status`, NOT thrown. Only call
 * this when `isCompositorAvailable()` — like `inspectAsset`, it throws
 * the "not available in this build" error when the module is missing.
 *
 * @param takeUri  The recorded take (`file://` URI or absolute path).
 * @param songUri  The master song file.
 * @param expectedSongPositionAtTakeStartSeconds  The existing JS
 *   estimate of the song position at the take's audio-track start —
 *   the centre of the search window.
 * @param searchWindowSeconds  ± window around the estimate to search.
 *   Default 2. Local searches clamp at ±10s. A request BEYOND 10
 *   switches the engine to a full-song search (for imported videos,
 *   whose song can begin anywhere): pass the song's duration as both
 *   this and the expected position — the engine recentres the search
 *   on the whole song. The confidence gates are unchanged.
 */
export async function measureTakeSync(
  takeUri: string,
  songUri: string,
  expectedSongPositionAtTakeStartSeconds: number,
  searchWindowSeconds = 2,
): Promise<TakeSyncMeasurement> {
  return requireModule().measureTakeSync(
    takeUri,
    songUri,
    expectedSongPositionAtTakeStartSeconds,
    searchWindowSeconds,
  );
}

/**
 * Decode a track's REAL waveform peaks: per-bucket max-abs amplitudes
 * (normalised, small floor applied), streamed natively through
 * AVAssetReader at 8kHz mono so even long songs never sit fully
 * decoded in memory.
 *
 * Unlike `measureTakeSync` this NEVER throws: every failure — the
 * module not being linked (Expo Go), an older build without the
 * function, or an unreadable/undecodable file — resolves to null, and
 * callers fall back to deterministic stand-in bars (src/lib/waveform).
 *
 * @param uri     The audio file (`file://` URI or absolute path).
 * @param buckets How many evenly spaced buckets to return.
 */
export async function waveformPeaks(uri: string, buckets: number): Promise<WaveformPeaks | null> {
  if (!nativeModule || typeof nativeModule.waveformPeaks !== 'function') return null;
  try {
    const result = await nativeModule.waveformPeaks(uri, Math.round(buckets));
    if (!result || !Array.isArray(result.peaks) || result.peaks.length === 0) return null;
    return result;
  } catch {
    return null;
  }
}

/**
 * Extract per-hop drum band energies for kick/snare cutting:
 * the song is streamed natively through AVAssetReader at
 * 22050 Hz mono and three RBJ bandpass biquads (low ~60–150 Hz,
 * mid ~180–500 Hz, high ~2–8 kHz), returning each band's RMS
 * per ~10 ms hop. The three arrays are equal-length; values are
 * RAW RMS (input scaled to ±1.0, 0 dB peak-gain filters), not
 * normalised per band, so relative band levels survive — a
 * detector that wants per-band normalisation does it here in JS.
 * Only the first 15 minutes are analyzed.
 *
 * Like `waveformPeaks` this NEVER throws: every failure — the
 * module not being linked (Expo Go), an older build without the
 * function, or an unreadable/undecodable file — resolves to
 * null, and callers fall back to cutting without drum bands.
 *
 * @param uri The audio file (`file://` URI or absolute path).
 */
export async function analyzeDrumBands(uri: string): Promise<DrumBandPayload | null> {
  if (!nativeModule || typeof nativeModule.analyzeDrumBands !== 'function') return null;
  if (typeof uri !== 'string' || uri.length === 0) return null;
  try {
    const result = await nativeModule.analyzeDrumBands(uri);
    if (!result) return null;
    const { hopSeconds, low, mid, high, durationSeconds } = result;
    if (!Number.isFinite(hopSeconds) || hopSeconds <= 0) return null;
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return null;
    if (!Array.isArray(low) || !Array.isArray(mid) || !Array.isArray(high)) return null;
    if (low.length === 0 || mid.length !== low.length || high.length !== low.length) return null;
    return result;
  } catch {
    return null;
  }
}

/**
 * Auto EQ: asks the engine to analyze the song and, when its harsh
 * bands (2–8 kHz) measure hot against the song's own average band
 * level, render a copy with those bands pulled down (cuts only,
 * never boosts). Resolves to the URI composition builds should use:
 * the processed copy (full song, exact same duration, cached on
 * disk across launches) or — for a balanced song, an unreadable
 * file, Expo Go, or any failure — the ORIGINAL uri. Never rejects:
 * EQ must never block a preview or an export.
 *
 * Only composition builds consume the result. The recording path
 * (capture, record-time playback, sync measurement) always keeps
 * the original file.
 *
 * @param uri The original song file (`file://` URI or absolute path).
 */
export async function prepareEqSong(uri: string): Promise<string> {
  if (!nativeModule || typeof nativeModule.prepareEqSong !== 'function') return uri;
  try {
    const result = await nativeModule.prepareEqSong(uri);
    return typeof result === 'string' && result.length > 0 ? result : uri;
  } catch {
    return uri;
  }
}

/**
 * Mix & Master Stage 1: asks the engine to analyze the song in
 * 1.0 s windows (50% overlap) and render a copy with the harsh /
 * muddy bands pulled down per window, the gains smoothed across
 * windows (cuts only, never boosts). Resolves to the URI
 * composition builds should use: the processed copy (full song,
 * exact same duration, cached on disk across launches) or — for a
 * balanced song, an unreadable file, Expo Go, or any failure — the
 * ORIGINAL uri. Never rejects: Mix & Master must never block a
 * preview or an export. The smoothed profile (windows + findings)
 * is stored as JSON beside the render for the Stage 3 UI.
 *
 * Only composition builds consume the result. The recording path
 * (capture, record-time playback, sync measurement) always keeps
 * the original file.
 *
 * @param uri The original song file (`file://` URI or absolute path).
 * @param correctiveEnabled / correctiveIntensity / masterEnabled /
 *   masterIntensity Per-stage controls (Stage 2): each stage's
 *   toggle and intensity (0–100, scaling that stage's gains
 *   toward 0). The native side clamps them; the cache key
 *   includes them, so a settings change re-renders.
 */
export async function prepareMixMasterSong(
  uri: string,
  correctiveEnabled: boolean,
  correctiveIntensity: number,
  masterEnabled: boolean,
  masterIntensity: number,
): Promise<string> {
  if (!nativeModule || typeof nativeModule.prepareMixMasterSong !== 'function') return uri;
  try {
    const result = await nativeModule.prepareMixMasterSong(
      uri,
      correctiveEnabled,
      correctiveIntensity,
      masterEnabled,
      masterIntensity,
    );
    return typeof result === 'string' && result.length > 0 ? result : uri;
  } catch {
    return uri;
  }
}

/**
 * Mix & Master Stage 3: reads the stored profile JSON for this song
 * + stage settings (windows, findings, master gains) — the data the
 * Mix & Master screen draws. Resolves to the JSON string, or null
 * when the engine has nothing for it (Expo Go, an older build
 * without the function, or an undecodable file). Never rejects.
 */
export async function getMixMasterProfile(
  uri: string,
  correctiveEnabled: boolean,
  correctiveIntensity: number,
  masterEnabled: boolean,
  masterIntensity: number,
): Promise<string | null> {
  if (!nativeModule || typeof nativeModule.getMixMasterProfile !== 'function') return null;
  try {
    const result = await nativeModule.getMixMasterProfile(
      uri,
      correctiveEnabled,
      correctiveIntensity,
      masterEnabled,
      masterIntensity,
    );
    return typeof result === 'string' && result.length > 0 ? result : null;
  } catch {
    return null;
  }
}

/**
 * Mix & Master Stage 4: transcode a processed (Float32 WAV)
 * render to AAC (.m4a, 256 kbps) at the given destination URI.
 * Resolves to the destination URI on success, null when the
 * engine is unavailable, the function is missing, or the transcode
 * fails. Never rejects. The WAV export needs no native code (a
 * plain file copy); only the compressed format comes through here.
 */
export async function exportMixMasterAac(
  sourceUri: string,
  destinationUri: string,
): Promise<string | null> {
  if (!nativeModule || typeof nativeModule.exportMixMasterAac !== 'function') return null;
  try {
    const result = await nativeModule.exportMixMasterAac(sourceUri, destinationUri);
    return typeof result === 'string' && result.length > 0 ? result : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Native capture (song-synced recorder)
//
// The capture coordinator owns BOTH clocks during recording — an
// AVPlayer playing the master song and the AVCaptureSession — so the
// result reports the song position at the first captured frame as a
// native measurement instead of a JS estimate. The preview surface is
// the `CapturePreview` view below, bound to the same capture session:
// configure it (facing/torch/zoom/mirrored) first, then startCapture
// records with that configuration.
// ---------------------------------------------------------------------------

/**
 * True when the native module is linked AND the capture stack is
 * usable on this device. False in Expo Go, in older builds without
 * the capture functions, and on devices with no camera.
 */
export function isCaptureAvailable(): boolean {
  if (!nativeModule) return false;
  return typeof nativeModule.isCaptureAvailable === 'function'
    ? nativeModule.isCaptureAvailable()
    : false;
}

/**
 * Starts a native capture with the CURRENT `CapturePreview`
 * configuration (facing/torch/zoom/mirrored). Seeks the internal song
 * player to `songStartSeconds` with zero tolerances and plays it in
 * step with capture start. Resolves once capture is actually rolling
 * (the first video frame has been written). Rejects with a clear
 * error on permission/session/writer failure so the caller can fall
 * back to expo-camera.
 */
export async function startCapture(args: CaptureStartArgs): Promise<void> {
  const mod = requireModule();
  if (typeof mod.startCapture !== 'function') {
    throw new Error(
      'Native capture is not available in this build — it needs a newer development or sideload build of MVMT Studio.',
    );
  }
  return mod.startCapture({
    songUri: args.songUri ?? null,
    songStartSeconds: args.songStartSeconds,
    maxDurationSeconds: args.maxDurationSeconds,
  });
}

/**
 * Stops the running capture, finishes the file, and resolves with
 * the measured result. If the capture already auto-finished (the
 * native max-duration safety stop), resolves with that capture's
 * stored result. Rejects when no capture is in progress or no usable
 * file was written.
 */
export async function stopCapture(): Promise<CaptureResult> {
  const mod = requireModule();
  if (typeof mod.stopCapture !== 'function') {
    throw new Error(
      'Native capture is not available in this build — it needs a newer development or sideload build of MVMT Studio.',
    );
  }
  return mod.stopCapture();
}

/**
 * Pre-warms the native song player for a track (or tears the warm
 * player down when passed null). The coordinator keeps ONE standing
 * AVPlayer+item for the song, loaded and prerolled paused, so the
 * next `startCapture` adopts it instead of paying the cold
 * item-load/preroll cost inside the record press — the first takes
 * of a session used to lag until the pipeline "caught up". Call it
 * when the Record screen is focused with a track set, and whenever
 * the track changes. Playback never starts from this call.
 *
 * Best-effort: silently no-ops in Expo Go and in older builds
 * without the function — capture creates its player on demand
 * exactly as before.
 */
export async function prepareSong(songUri: string | null): Promise<void> {
  if (!nativeModule || typeof nativeModule.prepareSong !== 'function') {
    return;
  }
  return nativeModule.prepareSong(songUri ?? null);
}

/**
 * Capture quality for the native recorder, chosen in Settings:
 * - `'1080p30'` — 1920×1080 at 30fps via session-preset steering (the
 *   default; no device format is forced).
 * - `'1080p60'` — 1920×1080 at 60fps via a ranked exact-dimension
 *   device format.
 * - `'4k60'` — 3840×2160 at 60fps, same mechanism.
 * Qualities whose format the current camera doesn't offer fall back
 * to the preset path natively — recording never breaks over a
 * preference. A change made mid-capture applies from the next take.
 */
export type CaptureQuality = '1080p30' | '1080p60' | '4k60';

/**
 * Sets the native recorder's capture quality. The value is stored on
 * the capture coordinator's configuration and the session is
 * reconfigured in place when it is already configured.
 *
 * Best-effort like `prepareSong`: silently no-ops in Expo Go and in
 * older builds without the function — capture then runs at the
 * native default ('1080p30' preset steering).
 */
export async function setCaptureQuality(quality: CaptureQuality): Promise<void> {
  if (!nativeModule || typeof nativeModule.setCaptureQuality !== 'function') {
    return;
  }
  return nativeModule.setCaptureQuality(quality);
}

/**
 * Video stabilization for the native recorder (Settings toggle,
 * default ON): when enabled the capture connections run with
 * `preferredVideoStabilizationMode = .auto` (the device picks the
 * strongest mode the active format supports); disabled = `.off`.
 * Best-effort like `setCaptureQuality`: silently no-ops in Expo Go
 * and in older builds without the function.
 */
export async function setCaptureStabilization(enabled: boolean): Promise<void> {
  if (!nativeModule || typeof nativeModule.setCaptureStabilization !== 'function') {
    return;
  }
  return nativeModule.setCaptureStabilization(enabled);
}

/**
 * Exposure lock for the native recorder (Settings toggle, default
 * ON): while a take records, the camera's exposure and white balance
 * are locked at their armed values so the picture can't breathe
 * mid-performance (walking past a window, stage lights sweeping);
 * continuous auto resumes when the take ends. A device that refuses
 * the lock simply records unlocked. Best-effort like
 * `setCaptureQuality`.
 */
export async function setCaptureExposureLock(enabled: boolean): Promise<void> {
  if (!nativeModule || typeof nativeModule.setCaptureExposureLock !== 'function') {
    return;
  }
  return nativeModule.setCaptureExposureLock(enabled);
}

type NativeCaptureViewComponent = ComponentType<CapturePreviewProps>;
let cachedCaptureView: NativeCaptureViewComponent | null | undefined;

function captureViewComponent(): NativeCaptureViewComponent | null {
  if (cachedCaptureView !== undefined) return cachedCaptureView;
  try {
    cachedCaptureView = nativeModule
      ? (requireNativeView('MvmtCompositor', 'MvmtCaptureView') as NativeCaptureViewComponent)
      : null;
  } catch {
    cachedCaptureView = null;
  }
  return cachedCaptureView;
}

/**
 * Live camera preview for native capture, bound to the same capture
 * session `startCapture` records from — what you see is exactly what
 * records. Renders nothing when the native view is unavailable (gate
 * rendering on `isCaptureAvailable()`).
 */
export function CapturePreview(props: CapturePreviewProps) {
  const Component = captureViewComponent();
  if (!Component) return null;
  return createElement(Component, props);
}

/**
 * Build the composition for `request` and create a native preview
 * player for it. Returns the previewId used by the MvmtPreviewView
 * (`previewId` prop) and the control functions below. Playback position
 * arrives via `addPreviewProgressListener` — informational only; the
 * native player owns timing and cut boundaries.
 */
export async function createPreview(request: CompositeRequest): Promise<string> {
  const mod = requireModule();
  if (!request.clips || request.clips.length === 0) {
    throw new Error('MvmtCompositor.createPreview requires at least one clip.');
  }
  return mod.createPreview(request);
}

/**
 * Preview quality mode (Settings → Preview quality). Preview
 * ONLY: native adaptation sheds preview passes/canvas under
 * thermal or measured frame-time pressure; exports always render
 * full quality. Best-effort: no-ops in Expo Go and older builds.
 */
export type PreviewQualityMode = 'auto' | 'performance' | 'quality';

export async function setPreviewQualityModeNative(
  mode: PreviewQualityMode,
): Promise<void> {
  if (!nativeModule || typeof nativeModule.setPreviewQualityMode !== 'function') return;
  try {
    await nativeModule.setPreviewQualityMode(mode);
  } catch {
    // Older build without the function: preview stays full quality.
  }
}

/**
 * Measured preview frame-time counters from the native
 * compositors (graph build + synchronous render per frame;
 * decode/display excluded). Null when unavailable. Numbers are
 * exactly what was counted — `previewFrames: 0` means nothing
 * measured yet, not a rate.
 */
export interface PreviewQualityDiagnostics {
  mode: PreviewQualityMode;
  tier: 'full' | 'balanced' | 'saver';
  canvasScale: number;
  thermalState: string;
  lowPowerMode: boolean;
  previewFrames: number;
  exportFrames: number;
  previewEmaMs: number;
  previewMaxMs: number;
  previewOverBudgetFrames: number;
  previewHistogramMs: number[];
  tierChanges: number;
  lastChangeReason: string;
  memoryWarnings: number;
  /**
   * Preview span-registry counters (pass-3): how often a
   * stripped instruction copy was recovered from the registry
   * (hits), missed it (misses — residual hard-cut risk), or
   * matched more than one live preview's generation (shadowed
   * — newest won). Generations/spans size the registry;
   * evicted counts generations dropped by its bounds. Zero on
   * builds predating the counters.
   */
  spanFallbackHits: number;
  spanFallbackMisses: number;
  spanFallbackShadowedHits: number;
  spanRegistryInstalls: number;
  spanRegistryGenerations: number;
  spanRegistrySpans: number;
  spanRegistryEvictedGenerations: number;
}

export async function getPreviewQualityDiagnosticsNative(): Promise<PreviewQualityDiagnostics | null> {
  if (
    !nativeModule ||
    typeof nativeModule.getPreviewQualityDiagnostics !== 'function'
  ) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(
      await nativeModule.getPreviewQualityDiagnostics(),
    );
    if (!parsed || typeof parsed !== 'object') return null;
    const d = parsed as Partial<PreviewQualityDiagnostics>;
    if (typeof d.previewFrames !== 'number' || typeof d.canvasScale !== 'number') {
      return null;
    }
    return {
      mode: d.mode === 'performance' || d.mode === 'quality' ? d.mode : 'auto',
      tier: d.tier === 'balanced' || d.tier === 'saver' ? d.tier : 'full',
      canvasScale: Math.min(1, Math.max(0.25, d.canvasScale)),
      thermalState: typeof d.thermalState === 'string' ? d.thermalState : 'unknown',
      lowPowerMode: d.lowPowerMode === true,
      previewFrames: d.previewFrames,
      exportFrames: typeof d.exportFrames === 'number' ? d.exportFrames : 0,
      previewEmaMs: typeof d.previewEmaMs === 'number' ? d.previewEmaMs : 0,
      previewMaxMs: typeof d.previewMaxMs === 'number' ? d.previewMaxMs : 0,
      previewOverBudgetFrames:
        typeof d.previewOverBudgetFrames === 'number' ? d.previewOverBudgetFrames : 0,
      previewHistogramMs: Array.isArray(d.previewHistogramMs)
        ? d.previewHistogramMs.filter((n): n is number => typeof n === 'number')
        : [],
      tierChanges: typeof d.tierChanges === 'number' ? d.tierChanges : 0,
      lastChangeReason:
        typeof d.lastChangeReason === 'string' ? d.lastChangeReason : '',
      memoryWarnings: typeof d.memoryWarnings === 'number' ? d.memoryWarnings : 0,
      spanFallbackHits:
        typeof d.spanFallbackHits === 'number' ? d.spanFallbackHits : 0,
      spanFallbackMisses:
        typeof d.spanFallbackMisses === 'number' ? d.spanFallbackMisses : 0,
      spanFallbackShadowedHits:
        typeof d.spanFallbackShadowedHits === 'number'
          ? d.spanFallbackShadowedHits
          : 0,
      spanRegistryInstalls:
        typeof d.spanRegistryInstalls === 'number' ? d.spanRegistryInstalls : 0,
      spanRegistryGenerations:
        typeof d.spanRegistryGenerations === 'number'
          ? d.spanRegistryGenerations
          : 0,
      spanRegistrySpans:
        typeof d.spanRegistrySpans === 'number' ? d.spanRegistrySpans : 0,
      spanRegistryEvictedGenerations:
        typeof d.spanRegistryEvictedGenerations === 'number'
          ? d.spanRegistryEvictedGenerations
          : 0,
    };
  } catch {
    return null;
  }
}

export async function setPreviewPaused(previewId: string, paused: boolean): Promise<void> {
  if (!nativeModule) return;
  try {
    await nativeModule.setPreviewPaused(previewId, paused);
  } catch {
    // Stale previewId (rebuild raced the control): best-effort.
  }
}

/**
 * Set a live preview's before/after compare state (Scene tab:
 * hold-to-view-original, Original/Matte/Split chips, split divider
 * drag). Mutates the preview's native compare state in place — the
 * next rendered frame reflects it; no composition rebuild, no
 * playhead move. Best-effort: no-ops in Expo Go and older builds.
 */
export async function setPreviewCompare(
  previewId: string,
  compare: PreviewComparePayload,
): Promise<void> {
  if (!nativeModule || typeof nativeModule.setPreviewCompare !== 'function') return;
  const splitX =
    typeof compare.splitX === 'number' && Number.isFinite(compare.splitX)
      ? Math.min(1, Math.max(0, compare.splitX))
      : 0.5;
  try {
    await nativeModule.setPreviewCompare(previewId, compare.mode, splitX);
  } catch {
    // Stale previewId: best-effort, never reject.
  }
}

/**
 * Set a live preview's animate-switch morph amount (still and
 * loop posters; scoped to takeIds, empty = all poster clips).
 * Mutates the preview's native morph state in place — the next
 * rendered frame reflects it; no composition rebuild, no
 * playhead move. amount=null clears the morph (preview returns
 * to the animate bool + native bloom). Best-effort: no-ops in
 * Expo Go and older builds.
 */
export async function setPreviewPosterMorph(
  previewId: string,
  morph: PreviewPosterMorphPayload | null,
): Promise<void> {
  if (!nativeModule || typeof nativeModule.setPreviewPosterMorph !== 'function') return;
  const amount =
    morph === null
      ? -1
      : typeof morph.amount === 'number' && Number.isFinite(morph.amount)
        ? Math.min(1, Math.max(0, morph.amount))
        : -1;
  try {
    await nativeModule.setPreviewPosterMorph(
      previewId,
      amount,
      JSON.stringify(morph?.takeIds ?? []),
    );
  } catch {
    // Stale previewId: best-effort, never reject.
  }
}

export async function seekPreview(previewId: string, seconds: number): Promise<void> {
  if (!nativeModule) return;
  const target =
    typeof seconds === 'number' && Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  try {
    await nativeModule.seekPreview(previewId, target);
  } catch {
    // Stale previewId: best-effort, never reject.
  }
}

export async function releasePreview(previewId: string): Promise<void> {
  if (!nativeModule) return;
  try {
    await nativeModule.releasePreview(previewId);
  } catch {
    // Already released: best-effort, never reject.
  }
}

function parsePersonMaskStatus(json: string | null | undefined): PersonMaskStatus | null {
  if (typeof json !== 'string' || json.length === 0) return null;
  try {
    const parsed = JSON.parse(json) as PersonMaskStatus;
    return parsed && typeof parsed.status === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Precompute (or return the cached) person masks for a take.
 * Cache hit resolves instantly; otherwise this runs the offline
 * pipeline (progress via addPersonMaskProgressListener, one take
 * at a time natively, cancellable via cancelPersonMaskPrepareNative).
 * Resolves to the ready status, or null on failure/cancel/deferral/
 * missing native module. Never rejects.
 */
export async function preparePersonMasksNative(
  takeId: string,
  takeUri: string,
  options: PersonMaskPrepareOptions = {},
): Promise<PersonMaskStatus | null> {
  if (!nativeModule || typeof nativeModule.preparePersonMasks !== 'function') return null;
  try {
    const result = await nativeModule.preparePersonMasks(
      takeId,
      takeUri,
      options.fps ?? PERSON_MASK_RECIPE.fps,
      options.quality ?? PERSON_MASK_RECIPE.quality,
      options.deferInLowPower ?? false,
      options.maskShortEdge ?? PERSON_MASK_RECIPE.maskShortEdge,
    );
    return parsePersonMaskStatus(result);
  } catch {
    return null;
  }
}

/** Cache status for a take without computing. Never rejects. */
export async function personMaskStatusNative(
  takeId: string,
  takeUri: string,
  options: PersonMaskPrepareOptions = {},
): Promise<PersonMaskStatus | null> {
  if (!nativeModule || typeof nativeModule.personMaskStatus !== 'function') return null;
  try {
    return parsePersonMaskStatus(
      await nativeModule.personMaskStatus(
        takeId,
        takeUri,
        options.fps ?? PERSON_MASK_RECIPE.fps,
        options.quality ?? PERSON_MASK_RECIPE.quality,
        options.maskShortEdge ?? PERSON_MASK_RECIPE.maskShortEdge,
      ),
    );
  } catch {
    return null;
  }
}

/** Cancel a queued/running mask preparation. Best-effort. */
export async function cancelPersonMaskPrepareNative(takeId: string): Promise<void> {
  if (!nativeModule || typeof nativeModule.cancelPersonMaskPrepare !== 'function') return;
  try {
    await nativeModule.cancelPersonMaskPrepare(takeId);
  } catch {
    // Nothing to cancel is not an error worth surfacing.
  }
}

/** Delete every cached mask sequence for a take. Returns dirs removed. */
export async function invalidatePersonMaskCacheNative(takeId: string): Promise<number> {
  if (!nativeModule || typeof nativeModule.invalidatePersonMaskCache !== 'function') return 0;
  try {
    return await nativeModule.invalidatePersonMaskCache(takeId);
  } catch {
    return 0;
  }
}

/** LRU-prune the mask cache to `maxBytes` (default 600 MB). */
export async function prunePersonMaskCacheNative(
  maxBytes: number = PERSON_MASK_RECIPE.cacheCeilingBytes,
): Promise<{ removed: number; bytesFreed: number; bytesRemaining: number } | null> {
  if (!nativeModule || typeof nativeModule.prunePersonMaskCache !== 'function') return null;
  try {
    const json = await nativeModule.prunePersonMaskCache(maxBytes);
    return typeof json === 'string' ? JSON.parse(json) : null;
  } catch {
    return null;
  }
}

/** Measured mask-cache totals for the diagnostics readout
 *  (Settings / Scene). Read-only — never prunes. Null when the
 *  native side predates it; the UI says so instead of guessing. */
export interface PersonMaskCacheStats {
  entries: number;
  validEntries: number;
  totalBytes: number;
}

export async function personMaskCacheStatsNative(): Promise<PersonMaskCacheStats | null> {
  if (!nativeModule || typeof nativeModule.personMaskCacheStats !== 'function') return null;
  try {
    const parsed: unknown = JSON.parse(await nativeModule.personMaskCacheStats());
    if (!parsed || typeof parsed !== 'object') return null;
    const d = parsed as Partial<PersonMaskCacheStats>;
    if (
      typeof d.entries !== 'number' ||
      typeof d.validEntries !== 'number' ||
      typeof d.totalBytes !== 'number'
    ) {
      return null;
    }
    return { entries: d.entries, validEntries: d.validEntries, totalBytes: d.totalBytes };
  } catch {
    return null;
  }
}

/**
 * Export lease: pin a take's cached matte against LRU eviction /
 * invalidation until the matching unpin. False when no complete
 * cache exists to pin (or the native side predates pinning — then
 * the export gate's ready check is the only guard, as before).
 */
export async function pinPersonMaskCacheNative(
  takeId: string,
  takeUri: string,
  options: PersonMaskPrepareOptions = {},
): Promise<boolean> {
  if (!nativeModule || typeof nativeModule.pinPersonMaskCache !== 'function') return true;
  try {
    return await nativeModule.pinPersonMaskCache(
      takeId,
      takeUri,
      options.fps ?? PERSON_MASK_RECIPE.fps,
      options.quality ?? PERSON_MASK_RECIPE.quality,
      options.maskShortEdge ?? PERSON_MASK_RECIPE.maskShortEdge,
    );
  } catch {
    return false;
  }
}

export async function unpinPersonMaskCacheNative(
  takeId: string,
  takeUri: string,
  options: PersonMaskPrepareOptions = {},
): Promise<void> {
  if (!nativeModule || typeof nativeModule.unpinPersonMaskCache !== 'function') return;
  try {
    await nativeModule.unpinPersonMaskCache(
      takeId,
      takeUri,
      options.fps ?? PERSON_MASK_RECIPE.fps,
      options.quality ?? PERSON_MASK_RECIPE.quality,
      options.maskShortEdge ?? PERSON_MASK_RECIPE.maskShortEdge,
    );
  } catch {
    // Best-effort: a leaked pin only defers eviction of one take.
  }
}

export function addExportProgressListener(listener: Listener<ExportProgressEvent>): Subscription {
  if (!nativeModule) return { remove: () => {} };
  return nativeModule.addListener('onExportProgress', listener);
}

export function addPreviewProgressListener(listener: Listener<PreviewProgressEvent>): Subscription {
  if (!nativeModule) return { remove: () => {} };
  return nativeModule.addListener('onPreviewProgress', listener);
}

export function addPreviewStatusListener(listener: Listener<PreviewStatusEvent>): Subscription {
  if (!nativeModule) return { remove: () => {} };
  return nativeModule.addListener('onPreviewStatus', listener);
}

export function addPersonMaskProgressListener(
  listener: Listener<PersonMaskProgressEvent>,
): Subscription {
  if (!nativeModule || typeof nativeModule.addListener !== 'function') {
    return { remove: () => {} };
  }
  try {
    return nativeModule.addListener('onPersonMaskProgress', listener);
  } catch {
    return { remove: () => {} };
  }
}
