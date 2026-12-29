import CoreImage
import ExpoModulesCore
import Foundation

// MARK: - Poster / stencil person render modes
//
// How the masked PERSON is rendered over the replacement background
// (poster plate, location, photo or video — the plate itself is
// built by the caller, Transitions.swift stageClip):
//
//   'silhouette' — one solid colour (colour-picker value), shape
//                  only, zero facial/clothing detail.
//   'stencil'    — high-contrast posterize: foreground luminance
//                  contrasted around `threshold`, quantised into
//                  `levels` flat bands (2 = pure two-tone stencil),
//                  bands mapped shadow → highlight colour.
//   'duotone'    — smooth: luminance through a gentle S-curve,
//                  mapped shadow → highlight colour.
//   'posterize'  — stencil with more bands (levels 2..12), each
//                  band a flat `palette` stop (nearest stop along
//                  the darkest → lightest ramp); empty/short
//                  palette falls back to the three-stop ramp
//                  shadow → mid → highlight (mid at v = 0.5).
//   'halftone'   — rotated dot grid; dot radius grows with ink
//                  coverage (1 − toned luminance; `invert` flips).
//                  Ink = `color`; gaps show the plate, or paper
//                  (`highlightColor`) when `paperFill` is on.
//   'neon'       — outline ring in neon `color` + gaussian glow.
//                  App payloads set `filmedSubject`: person as
//                  filmed, ring OUTSIDE the matte. Without it the
//                  legacy look: inside-edge band, interior dark
//                  (`shadowColor`) or, with `hollow`, transparent.
//   'rgb-split'  — chromatic channel offset of the subject: red
//                  sampled at +offset, green centred, blue at
//                  −offset, each channel gated by the matte at
//                  its own offset so no old-room colour leaks.
//   'splatter'   — subject (filmed person when `filmedSubject`,
//                  as app payloads send; stencil ramp otherwise)
//                  whose matte edge is dissolved by deterministic
//                  hash-noise chunks, with ink droplets (`color`)
//                  thrown just outside the edge. `seed` picks
//                  the pattern.
//   'sticker'    — subject as filmed inside a dilated-matte
//                  outline ring (`color`, white by default) with
//                  a soft drop shadow over the plate.
//   'echo'       — subject as filmed over `echoCount` offset
//                  silhouette clones (`color`) behind the subject:
//                  nearest clone at `echoOpacity`, fading
//                  ×`echoDecay` per step (legacy payloads without
//                  echoOpacity: 0.9 × echoDecay^copy).
//   outline decor (2026-12-26, audit auto-effects-mask-outline):
//   person as filmed + contour decoration, designed for the
//   outlineOnly exact-original plate (blurred kind, blur 0):
//   'hearts' heart shapes around the contour, 'chalk-outline'
//   grainy chalk ring, 'freeze-ghost' offset desaturated photo
//   ghost + its contour behind the subject (no matte history in
//   this stage — offset ghost), 'scribble' hatched hand-drawn
//   ring, 'doodle' stars/circles/marks around the contour,
//   'rgb-outline' R/G/B offset contour rings, 'dotted-contour'
//   dotted ring, 'flame-outline' flickering flame halo,
//   'electric-outline' flickering electric ring + arcs,
//   'sparkle-trail' rising twinkling sparkles near the contour,
//   'outline-pulse' ring width/glow pulsing on the beat (or a
//   1.5 Hz time pulse without bpm), 'silhouette-flash' periodic
//   solid-silhouette flash (on the beat when bpm is sent).
//   inset modes (2026-12-26, reference effects): the base is
//   the person as filmed over the plate, and the effect is
//   smaller copies of that whole frame/person composite in
//   white-bordered boxes — 'recursive-inset' 2-3 nested copies
//   centred (echoCount = levels, clamped 2..3) with a slow
//   deterministic zoom pulse, 'inset-clone' offset box(es)
//   (echoCount clones, 1..3) tracking the matte centroid
//   (quantised; fixed slow drift when no usable matte).
//   JS alias fields: splatterAmount = box scale fraction,
//   splatterScale = zoom speed (sent 18 x speed),
//   echoOffset/echoAngle = centre offset, echoOpacity =
//   inset opacity; border = `color` (near-black, the generic
//   payload primary, is replaced by white) at outlineWidth
//   px with the neon glow fields as border glow. `opacity`
//   is the subject opacity in the base composite. Because the boxes
//   contain plate pixels, the staged foreground is the opaque
//   finished frame (continuity blends cover the shared plate
//   rather than dropping the insets).
//   clone modes (2026-12-26, clone+opacity contract): the
//   masked person as filmed duplicated side-by-side over the
//   plate (the exact-original room on the outline-only route)
//   — 'twin-clone' two copies, 'triple-clone' three,
//   'mirror-clone' a pair with the right copy flipped
//   horizontally. Geometry mirrors clonePersonLayers in
//   src/lib/posterStencil.ts exactly: copies centred as a
//   group on the subject centre, adjacent centres
//   splatterAmount (fraction of canvas width) apart, per-copy
//   scale splatterScale (payload px = 18 x scale), group
//   offset echoOffset/echoAngle, copy opacity
//   opacity x echoOpacity, optional per-copy outline ring +
//   glow in `color` at outlineWidth. Defaults (spacing
//   0.42/0.30, scale 0.9/0.8) scale copies to fit side by
//   side. When the caller passes a clone subject (another
//   take's frame + matte, background.cloneTakeId/cloneUri)
//   the extra copies are that person — twin/mirror right
//   copy, triple both side copies, centre stays the clip's
//   own — each copy anchored by its own matte centroid onto
//   the group slot. Staged foreground is the clone union
//   premultiplied over transparency, so continuity blends
//   carry every copy. Layout is a pure function of mode +
//   config + quantised matte centroid: deterministic,
//   preview = export.
//   standalone artistic modes (2026-12-26, Mask-tab contract;
//   native ids = JS ids, alias fields per posterStencil.ts
//   header / artisticEffectSpec): 'torn-paper' filmed person
//   on a noise-torn paper cut-out (dilated matte through the
//   splatter dissolve) + lifted shadow, 'sticker-peel'
//   die-cut sticker whose matte edge lifts into a shaded
//   peel flap toward the echo-offset corner, 'chalk-sketch'
//   duotone chalk ramp + hatch/grain + chalk contour,
//   'ink-splash' ink burst layers (splatter dissolve on a
//   wide dilation) behind the filmed person, 'halftone-
//   dissolve' ink dots on paper inside the matte dissolving
//   into scattered dots outside it, 'neon-trace' bright
//   contour ring + fading translated trail rings + glow,
//   'mirror-shard' person fractured into hash-offset mirror
//   facets with bright facet edges (each facet gated by the
//   matte at its own offset), 'film-strip' the finished
//   frame repeated down a sprocket-holed strip over the
//   plate, 'spray-stencil' two-tone stencil + overspray
//   grain outside the edge, 'echo-step-print' posterized
//   person over stepped solid print echoes, 'photo-
//   polaroid' / 'photo-stamp' / 'photo-stack' framed prints
//   of the finished frame (thick polaroid foot / perforated
//   stamp edge / fanned stack, tilt = splitAngle), and
//   'outline-flash' filmed person + white-hot outline ring
//   flashing on the beat/time phase (fill untouched, unlike
//   silhouette-flash). Alias read: color = primary paper/
//   frame/ink, outlineWidth = edge/frame width, glow pair =
//   glow or print shadow, splatterAmount = intensity
//   (photo/film: print/strip scale fraction), splatterScale
//   = texture scale (18 x feature scale), echoCount =
//   repeats (capped per mode: ink layers 3, stack 4, film
//   cells 6, trace trails 6), echoOffset/echoAngle = repeat/
//   shadow/peel direction, echoOpacity = repeat/shadow
//   opacity, shadow/highlight = ink/paper tones, threshold/
//   contrast/levels/softness/invert = tone curve, halftone*
//   = dissolve screen, splitAmount/splitAngle = shard facet
//   offset / photo tilt. Photo/film modes stage like the
//   insets (foreground = opaque finished frame, prints
//   contain plate pixels); the rest are premultiplied
//   subject layers. All hash/geometry inputs are config +
//   canvas + quantised centroid + EDL time: deterministic,
//   preview = export, every loop/radius bounded, any kernel
//   failure returns nil and the caller renders the original
//   masked composite.
//   Animation time arrives as a resolved param from the EDL
//   clock (staged timeSeconds/bpm) — deterministic, preview =
//   export, never wall clock. Near-black `color` is replaced by
//   the mode's designed luminous colour for hearts/chalk/flame/
//   electric/sparkle/pulse (black decor is invisible; scribble
//   and silhouette-flash are designed black and respected).
//   absent / 'normal' — not this file; the caller renders the
//                  person as filmed, exactly as before.
//
// Spec + defaults + tone math live in src/lib/posterStencil.ts and
// are mirrored here exactly (kernels below); the TS side is
// unit-tested (tests/poster-stencil.test.cjs), this side renders.
// The stored/UI config uses DIFFERENT mode ids + field names
// ('neon-outline'/'ink-splatter'/'echo-clone', prefixed fields);
// personRenderPayload in posterStencil.ts is the single JS→native
// translation point into the record below — this file only ever
// sees the native vocabulary.
//
// MARK: Contract for the JS lib / UI agents (exact ids + params)
//
// Mode ids (bridge `mode` string; stored config ids differ for
// neon/splatter/echo — see the translation note above):
//   'normal' | 'silhouette' | 'stencil' | 'duotone' | 'posterize'
//   | 'halftone' | 'neon' | 'rgb-split' | 'splatter' | 'sticker'
//   | 'echo' | outline/inset/clone ids (header) | 'torn-paper'
//   | 'sticker-peel' | 'chalk-sketch' | 'ink-splash'
//   | 'halftone-dissolve' | 'neon-trace' | 'mirror-shard'
//   | 'film-strip' | 'spray-stencil' | 'echo-step-print'
//   | 'photo-polaroid' | 'photo-stamp' | 'photo-stack'
//   | 'outline-flash'
//
// Bridge fields (PersonRenderRecord below; CompositePersonRender
// in modules/mvmt-compositor/src/index.ts). App payloads always
// send EVERY field fully resolved (uniform block from
// personRenderPayload); record defaults exist only so sparse /
// hand-built / legacy payloads degrade to the documented
// fallback instead of failing. Sentinel defaults: glowRadius /
// glowIntensity / echoOpacity default to -1 = absent, which
// selects the legacy glowStrength / 0.9·echoDecay^copy formulas
// so pre-reconciliation payloads render byte-identically.
// Native clamps every field again defensively, so out-of-range
// values degrade, never crash.
//
//   field           type    range        record default  used by
//   --------------  ------  -----------  --------------  ----------------
//   color           hex     #RRGGBB      #101014         silhouette fill;
//                                                         halftone ink;
//                                                         neon line/glow;
//                                                         splatter droplets;
//                                                         sticker outline;
//                                                         echo clones
//   shadowColor     hex     #RRGGBB      #0A0A0C         ramp shadow;
//                                                         neon interior
//   midColor        hex     #RRGGBB      #FF2E88         posterize ramp mid
//   highlightColor  hex     #RRGGBB      #F4E9D8         ramp highlight;
//                                                         halftone paper
//   palette         [hex]   2..8 stops   []              posterize exact
//                                                         band colours
//   threshold       number  0..1         0.5             ramp/halftone pivot
//   contrast        number  0.25..4      per-mode*       ramp/halftone
//   levels          number  2..8 (2..12  2               stencil/splatter
//                           posterize)                   (posterize)
//   softness        number  0..0.5       0.12            band-edge AA
//   invert          bool    —            false           ramp swap;
//                                                         halftone coverage flip
//   opacity         number  0..1         1               whole subject
//   halftoneScale   number  4..48        14              dot cell px @1080w
//   halftoneAngle   number  -90..90      15              grid rotation, deg
//   paperFill       bool    —            false           halftone paper gaps
//   outlineWidth    number  0..48        6               neon ring /
//                                                         sticker ring px @1080w
//   glowStrength    number  0..1         0.7             neon glow (legacy
//                                                         single knob)
//   glowRadius      number  0..80        -1 (absent)     neon glow falloff
//                                                         px @1080w, exact
//   glowIntensity   number  0..1         -1 (absent)     neon glow strength
//                                                         at ring, exact
//   hollow          bool    —            false           neon transparent
//                                                         interior (legacy)
//   filmedSubject   bool    —            false           neon/splatter:
//                                                         filmed person
//   splitAmount     number  0..64        12              rgb-split offset
//                                                         px @1080w
//   splitAngle      number  -180..180    0               offset direction, deg
//   splatterScale   number  4..64        18              noise cell px @1080w
//   splatterAmount  number  0..1         0.7             dissolve/droplet amt
//   seed            number  0..9999 int  7               splatter hash seed
//   echoCount       number  1..6 int     3               clone copies
//   echoOffset      number  0..170       22              clone step px @1080w
//   echoAngle       number  -180..180    35              clone direction, deg
//   echoDecay       number  0.1..0.95    0.55            opacity fade ×/step
//   echoOpacity     number  0..1         -1 (absent)     nearest-clone
//                                                         opacity, exact
//   shadowStrength  number  0..1         0.35            sticker drop shadow
//
//   * contrast fallback when non-finite: stencil/splatter 2.2,
//     posterize 1.6, halftone 1.4, duotone 1.15, others 1.
//     (Finite values are clamped, not replaced — per-mode
//     defaults are the JS defaults table's job, below.)
//
// Pixel params are authored at a 1080-wide canvas and scale by
// canvasWidth/1080 (same convention as MaskEdgeResolved), so
// preview and 4K export get the same fractional geometry.
// Angles are screen-space degrees: 0 = toward frame right,
// positive rotates toward the BOTTOM of the frame (so echoAngle
// 35 = clones trail down-right, splitAngle 90 = red below /
// blue above). Halftone grid rotation follows the same sign.
//
// App payload defaults (PERSON_RENDER_DEFAULTS translated by
// personRenderPayload — the record defaults above are
// mode-agnostic fallbacks, NOT the designed starting points):
//   posterize: palette [#101014,#6E1423,#E63946,#F2994A,#F4E9D8],
//              threshold 0.5, contrast 1.25, levels 5, softness 0.08
//   halftone:  color #101014, highlight #F4E9D8, threshold 0.5,
//              contrast 1.35, halftoneScale 14, halftoneAngle 45,
//              paperFill true
//   neon:      color #FF2E88, outlineWidth 6, glowRadius 28,
//              glowIntensity 0.85, filmedSubject true
//   rgb-split: splitAmount 14, splitAngle 0
//   splatter:  color #E63946, filmedSubject true,
//              splatterScale 18, splatterAmount 0.55, seed 7
//   sticker:   color #FFFFFF, outlineWidth 14, shadowStrength 0
//   echo:      color #2D1B4E, echoCount 3, echoOffset ~40.2,
//              echoAngle ~153.4, echoDecay 0.65, echoOpacity 0.45
//
// PARITY / DETERMINISM: point CIColorKernels, two destCoord
// CIKernels (halftone grid, splatter hash), translated-image
// channel/clone offsets and purpose-slotted morphology/blur
// CIFilters, all over the shared MaskEdgeRefiner core/soft
// matte. Params resolve only from the bridge record and the
// canvas width — no wall clock, no unseeded randomness (the
// splatter hash is seeded from the `seed` param and cell
// coordinates only), no global state, no per-frame adaptation.
// Preview and export run this same code through the same
// per-clip stage, so the same frame + config gives the same
// pixels in both. (Frame-time animation, if ever wanted, must
// arrive as a resolved param from the EDL clock — never read
// here.)
//
// NO BLEED, by construction:
//   • Synthesised modes (silhouette / stencil / duotone /
//     posterize / halftone, plus legacy non-filmed neon /
//     splatter): subject colour is a constant or a palette mix
//     driven by luminance only.
//     Foreground chroma never reaches the output, so the old
//     room cannot fringe through the edge band. (An edge pixel
//     whose luminance is contaminated by the old room can only
//     shift its band/mix/dot, and that pixel is alpha-weighted
//     toward the new background anyway.)
//   • Filmed-subject modes (rgb-split / sticker / echo subject,
//     filmed neon / splatter): foreground colour is only ever
//     multiplied by the matte
//     AT THE POSITION IT WAS SAMPLED (rgb-split gates each
//     channel by its own offset matte; sticker/echo use the
//     centred matte), so colour from outside the person — the
//     old room — is multiplied by ~0. The residual is the same
//     alpha-weighted edge band as the normal composite, minus
//     despill (see below); the refined matte's choke already
//     cuts inside the fringe.
//   • The matte is MaskEdgeRefiner's core/soft alpha: levels +
//     solid core maxed with the soft matte, choke, feather
//     capped so it ramps inward only. Interior alpha is exactly
//     1 where the mode is solid (all but halftone dots, hollow
//     neon interior and the splatter edge band, where partial
//     alpha IS the effect), so the background contributes
//     nothing inside the body — no fade-through, no poster
//     showing through the person.
//   • Despill and light wrap are deliberately OFF here: both
//     exist to blend real foreground colour with room/background
//     colour, which is precisely what a poster subject must not
//     do.
//   • Alpha meets colour in exactly one place per mode: the
//     ramp modes keep the original subject+blend/premultiply
//     pair; the expansion modes each build ONE premultiplied
//     subject layer (rgb already × alpha) that the shared
//     over-plate / opacity kernels composite. No
//     double-premultiply fringe.
//
// SLOT DISCIPLINE (masking QA P0-4): Transitions.swift owns two
// PosterStencilRenderer instances (outgoing/single + incoming).
// Each renderer owns its MaskEdgeRefiner and a purpose-keyed
// CIFilter cache; every purpose is used at most once per frame
// graph, so no CIFilter instance is ever shared across graph
// nodes or across the two staged clips. Kernels are stateless
// and shared safely. Translated images are graph nodes, not
// filters.
//
// FAILURE DISCIPLINE (same as MaskEdgeQuality): kernel compile
// failure or an unusable mask returns nil and the caller falls
// back to the normal masked composite — never black, never a
// crash, never a throw across the compositor queue.

// MARK: Bridge record (mirrors CompositePersonRender in src/index.ts)

/// Person render config for ONE clip's background. App payloads
/// send every field fully resolved (personRenderPayload in
/// src/lib/posterStencil.ts, the single JS→native translation
/// point); defaults + clamps here keep sparse/hand-built/legacy
/// requests in range (sentinels documented in the header).
struct PersonRenderRecord: Record {
  /// 'silhouette' | 'stencil' | 'duotone' | 'posterize' |
  /// 'halftone' | 'neon' | 'rgb-split' | 'splatter' |
  /// 'sticker' | 'echo' | 'hearts' | 'chalk-outline' |
  /// 'freeze-ghost' | 'scribble' | 'doodle' | 'rgb-outline' |
  /// 'dotted-contour' | 'flame-outline' | 'electric-outline' |
  /// 'sparkle-trail' | 'outline-pulse' | 'silhouette-flash' |
  /// 'recursive-inset' | 'inset-clone' | 'twin-clone' |
  /// 'triple-clone' | 'mirror-clone' | 'torn-paper' |
  /// 'sticker-peel' | 'chalk-sketch' | 'ink-splash' |
  /// 'halftone-dissolve' | 'neon-trace' | 'mirror-shard' |
  /// 'film-strip' | 'spray-stencil' | 'echo-step-print' |
  /// 'photo-polaroid' | 'photo-stamp' | 'photo-stack' |
  /// 'outline-flash' ('normal' = absent).
  @Field
  var mode: String = "normal"

  /// Primary effect colour, '#RRGGBB': silhouette fill,
  /// halftone ink, neon line/glow, splatter droplets, sticker
  /// outline, echo clones.
  @Field
  var color: String = "#101014"

  /// Ramp shadow colour / neon interior, '#RRGGBB'.
  @Field
  var shadowColor: String = "#0A0A0C"

  /// Posterize ramp mid colour, '#RRGGBB'.
  @Field
  var midColor: String = "#FF2E88"

  /// Ramp highlight / halftone paper colour, '#RRGGBB'.
  @Field
  var highlightColor: String = "#F4E9D8"

  /// Exact posterize palette stops, darkest → lightest,
  /// '#RRGGBB' each (2..8 used). Empty/short = shadow→mid→
  /// highlight fallback ramp.
  @Field
  var palette: [String] = []

  /// Luminance pivot 0..1 the contrast curve turns around.
  @Field
  var threshold: Double = 0.5

  /// Contrast multiplier around the threshold (0.25..4).
  @Field
  var contrast: Double = 2.2

  /// Posterize band count: stencil/splatter 2..8, posterize 2..12.
  @Field
  var levels: Double = 2

  /// Band-edge anti-aliasing width, fraction of one band (0..0.5).
  @Field
  var softness: Double = 0.12

  /// Swap shadow/highlight (negative stencil); halftone flips
  /// dot coverage to grow with luminance.
  @Field
  var invert: Bool = false

  /// Subject opacity over the plate, 0..1.
  @Field
  var opacity: Double = 1

  /// Halftone dot cell size, px at 1080-wide canvas (4..48).
  @Field
  var halftoneScale: Double = 14

  /// Halftone grid rotation, screen-space degrees (-90..90).
  @Field
  var halftoneAngle: Double = 15

  /// Halftone: fill dot gaps with paper colour inside the matte
  /// instead of letting the plate show through.
  @Field
  var paperFill: Bool = false

  /// Neon ring / sticker outline width, px at 1080w (0..48;
  /// 0 = no sticker outline).
  @Field
  var outlineWidth: Double = 6

  /// Neon glow, legacy single knob 0..1 (drives blur radius +
  /// intensity). Used only when glowRadius/glowIntensity are
  /// absent (sentinel -1).
  @Field
  var glowStrength: Double = 0.7

  /// Neon glow falloff radius, px at 1080w (0..80; 0 = no
  /// glow). -1 = absent (legacy glowStrength formula).
  @Field
  var glowRadius: Double = -1

  /// Neon glow strength at the ring, 0..1. -1 = absent.
  @Field
  var glowIntensity: Double = -1

  /// Neon: transparent interior instead of dark fill (legacy
  /// non-filmed look only).
  @Field
  var hollow: Bool = false

  /// Neon/splatter: subject is the person as filmed (app
  /// payloads). False = legacy dark/hollow neon interior /
  /// stencil-ramp splatter subject.
  @Field
  var filmedSubject: Bool = false

  /// RGB-split channel offset, px at 1080w (0..64).
  @Field
  var splitAmount: Double = 12

  /// RGB-split offset direction, screen-space degrees.
  @Field
  var splitAngle: Double = 0

  /// Splatter noise cell size, px at 1080w (4..64).
  @Field
  var splatterScale: Double = 18

  /// Splatter dissolve/droplet amount 0..1.
  @Field
  var splatterAmount: Double = 0.7

  /// Splatter hash seed, integer 0..9999. Same seed + frame =
  /// same pattern in preview and export, forever.
  @Field
  var seed: Double = 7

  /// Echo clone count, integer 1..6.
  @Field
  var echoCount: Double = 3

  /// Echo clone step, px at 1080w (0..170).
  @Field
  var echoOffset: Double = 22

  /// Echo clone direction, screen-space degrees.
  @Field
  var echoAngle: Double = 35

  /// Echo opacity fade multiplier per step (0.1..0.95).
  @Field
  var echoDecay: Double = 0.55

  /// Echo nearest-clone opacity 0..1, exact (farther clones
  /// fade ×echoDecay per step). -1 = absent (legacy
  /// 0.9 × echoDecay^copy formula).
  @Field
  var echoOpacity: Double = -1

  /// Sticker drop-shadow strength 0..1.
  @Field
  var shadowStrength: Double = 0.35

  /// True when this record actually restyles the person.
  var isActive: Bool {
    switch mode {
    case "silhouette", "stencil", "duotone", "posterize",
      "halftone", "neon", "rgb-split", "splatter", "sticker",
      "echo", "hearts", "chalk-outline", "freeze-ghost",
      "scribble", "doodle", "rgb-outline", "dotted-contour",
      "flame-outline", "electric-outline", "sparkle-trail",
      "outline-pulse", "silhouette-flash", "recursive-inset",
      "inset-clone", "twin-clone", "triple-clone", "mirror-clone",
      "torn-paper", "sticker-peel", "chalk-sketch", "ink-splash",
      "halftone-dissolve", "neon-trace", "mirror-shard",
      "film-strip", "spray-stencil", "echo-step-print",
      "photo-polaroid", "photo-stamp", "photo-stack",
      "outline-flash":
      return true
    default:
      return false
    }
  }
}

// MARK: Resolved config

/// Validated + clamped render params, colours as kernel vectors,
/// pixel params pre-scaled to the canvas. Built once per frame
/// from the record and canvas width (cheap: four hex parses);
/// nil for 'normal'/unknown modes, which is the caller's signal
/// to render the person as filmed.
struct PersonRenderResolved {
  enum Mode: Float {
    case silhouette = 0
    case stencil = 1
    case duotone = 2
    case posterize = 3
    case halftone = 4
    case neon = 5
    case rgbSplit = 6
    case splatter = 7
    case sticker = 8
    case echo = 9
    case hearts = 10
    case chalkOutline = 11
    case freezeGhost = 12
    case scribble = 13
    case doodle = 14
    case rgbOutline = 15
    case dottedContour = 16
    case flameOutline = 17
    case electricOutline = 18
    case sparkleTrail = 19
    case outlinePulse = 20
    case silhouetteFlash = 21
    case recursiveInset = 22
    case insetClone = 23
    case twinClone = 24
    case tripleClone = 25
    case mirrorClone = 26
    case tornPaper = 27
    case stickerPeel = 28
    case chalkSketch = 29
    case inkSplash = 30
    case halftoneDissolve = 31
    case neonTrace = 32
    case mirrorShard = 33
    case filmStrip = 34
    case sprayStencil = 35
    case echoStepPrint = 36
    case photoPolaroid = 37
    case photoStamp = 38
    case photoStack = 39
    case outlineFlash = 40
  }

  var mode: Mode
  /// Primary effect colour (`color`): silhouette fill, halftone
  /// ink, neon, splatter droplets, sticker outline, echo clones.
  var primary: CIVector
  /// Ramp shadow colour; neon interior fill.
  var shadow: CIVector
  /// Posterize ramp mid colour.
  var mid: CIVector
  /// Ramp highlight colour; halftone paper.
  var highlight: CIVector
  /// Exact posterize palette as kernel vectors (0 or 2..8;
  /// <2 = fallback ramp). Padded to 8 slots for the kernel.
  var palette: [CIVector]
  var threshold: Float
  var contrast: Float
  var levels: Float
  var softness: Float
  var invert: Float
  var opacity: Float
  /// canvasWidth / 1080 — pixel params below are pre-scaled.
  var scale: Double
  var halftoneCellPx: Float
  var halftoneCos: Float
  var halftoneSin: Float
  var paperFill: Float
  var outlinePx: Double
  /// Effective glow intensity at the ring (exact glowIntensity,
  /// or legacy glowStrength; 0 when glowRadius is 0).
  var glowStrength: Float
  var glowSigmaPx: Double
  var hollow: Float
  var filmedSubject: Bool
  /// RGB-split offset in canvas px, CoreImage coords (y up):
  /// red samples at +offset, blue at −offset.
  var splitDX: CGFloat
  var splitDY: CGFloat
  /// Raw splitAngle degrees (screen-space): shard facet axis /
  /// photo print tilt, where splitAmount may be 0.
  var angleDeg: Double
  /// Texture/feature scale alias (payload splatterScale px =
  /// 18 x scale), clamped to the JS range.
  var featureScale: Double {
    min(3, max(0.25, Double(splatterCellPx) / (18 * scale)))
  }
  var splatterCellPx: Float
  var splatterAmount: Float
  var seed: Float
  var echoCount: Int
  /// Echo clone step in canvas px, CoreImage coords (y up).
  var echoDX: CGFloat
  var echoDY: CGFloat
  var echoDecay: Float
  /// Nearest-clone opacity; negative = legacy formula.
  var echoOpacity: Float
  var shadowStrength: Float

  init?(_ record: PersonRenderRecord?, canvasWidth: Double) {
    guard let record, record.isActive else { return nil }
    switch record.mode {
    case "silhouette": mode = .silhouette
    case "stencil": mode = .stencil
    case "posterize": mode = .posterize
    case "halftone": mode = .halftone
    case "neon": mode = .neon
    case "rgb-split": mode = .rgbSplit
    case "splatter": mode = .splatter
    case "sticker": mode = .sticker
    case "echo": mode = .echo
    case "hearts": mode = .hearts
    case "chalk-outline": mode = .chalkOutline
    case "freeze-ghost": mode = .freezeGhost
    case "scribble": mode = .scribble
    case "doodle": mode = .doodle
    case "rgb-outline": mode = .rgbOutline
    case "dotted-contour": mode = .dottedContour
    case "flame-outline": mode = .flameOutline
    case "electric-outline": mode = .electricOutline
    case "sparkle-trail": mode = .sparkleTrail
    case "outline-pulse": mode = .outlinePulse
    case "silhouette-flash": mode = .silhouetteFlash
    case "recursive-inset": mode = .recursiveInset
    case "inset-clone": mode = .insetClone
    case "twin-clone": mode = .twinClone
    case "triple-clone": mode = .tripleClone
    case "mirror-clone": mode = .mirrorClone
    case "torn-paper": mode = .tornPaper
    case "sticker-peel": mode = .stickerPeel
    case "chalk-sketch": mode = .chalkSketch
    case "ink-splash": mode = .inkSplash
    case "halftone-dissolve": mode = .halftoneDissolve
    case "neon-trace": mode = .neonTrace
    case "mirror-shard": mode = .mirrorShard
    case "film-strip": mode = .filmStrip
    case "spray-stencil": mode = .sprayStencil
    case "echo-step-print": mode = .echoStepPrint
    case "photo-polaroid": mode = .photoPolaroid
    case "photo-stamp": mode = .photoStamp
    case "photo-stack": mode = .photoStack
    case "outline-flash": mode = .outlineFlash
    default: mode = .duotone
    }
    // Per-mode fallbacks match the header's recommended JS
    // defaults so a malformed colour degrades to the mode's
    // designed palette, not to black.
    let primaryFallback: String
    switch mode {
    case .neon, .splatter, .hearts, .doodle, .outlinePulse,
      .echoStepPrint:
      primaryFallback = "#FF2E88"
    case .sticker, .chalkOutline, .scribble, .dottedContour,
      .recursiveInset, .insetClone, .twinClone, .tripleClone,
      .mirrorClone, .stickerPeel, .chalkSketch, .mirrorShard,
      .photoPolaroid, .photoStamp, .photoStack:
      primaryFallback = "#FFFFFF"
    case .tornPaper: primaryFallback = "#F4E9D8"
    case .flameOutline: primaryFallback = "#FF6A00"
    case .electricOutline, .freezeGhost, .neonTrace:
      primaryFallback = "#33CCFF"
    case .sparkleTrail, .outlineFlash: primaryFallback = "#FFE93D"
    default: primaryFallback = "#101014"
    }
    primary =
      Self.vector(hex: record.color)
      ?? Self.vector(hex: primaryFallback)
      ?? CIVector(x: 0, y: 0, z: 0)
    // Luminous decor in near-black is invisible on the original
    // room plate (and JS payloads may carry the generic #101014
    // primary for these modes): substitute the designed colour.
    switch mode {
    case .hearts, .chalkOutline, .flameOutline, .electricOutline,
      .sparkleTrail, .outlinePulse, .neonTrace, .outlineFlash:
      let luma = 0.2126 * primary.x + 0.7152 * primary.y
        + 0.0722 * primary.z
      if luma < 0.08, let designed = Self.vector(hex: primaryFallback) {
        primary = designed
      }
    default:
      break
    }
    shadow =
      Self.vector(hex: record.shadowColor)
      ?? Self.vector(hex: mode == .duotone ? "#2D1B4E" : "#0A0A0C")
      ?? CIVector(x: 0, y: 0, z: 0)
    mid =
      Self.vector(hex: record.midColor)
      ?? Self.vector(hex: "#FF2E88")
      ?? CIVector(x: 1, y: 0, z: 0.5)
    highlight =
      Self.vector(hex: record.highlightColor)
      ?? Self.vector(hex: mode == .duotone ? "#FFD9A0" : "#F4E9D8")
      ?? CIVector(x: 1, y: 1, z: 1)
    // Exact palette stops (valid hex only, capped at 8). Fewer
    // than 2 usable stops = empty, selecting the fallback ramp.
    let paletteStops = record.palette.prefix(8).compactMap {
      Self.vector(hex: $0)
    }
    palette = paletteStops.count >= 2 ? paletteStops : []
    threshold = Float(Self.clamp(record.threshold, fallback: 0.5, 0...1))
    let contrastFallback: Double
    switch mode {
    case .stencil, .splatter, .sprayStencil: contrastFallback = 2.2
    case .posterize, .chalkSketch, .echoStepPrint:
      contrastFallback = 1.6
    case .halftone, .halftoneDissolve: contrastFallback = 1.4
    case .duotone: contrastFallback = 1.15
    default: contrastFallback = 1
    }
    contrast = Float(
      Self.clamp(record.contrast, fallback: contrastFallback, 0.25...4))
    levels = Float(
      Self.clamp(
        record.levels.rounded(), fallback: 2,
        mode == .posterize ? 2...12 : 2...8))
    softness = Float(Self.clamp(record.softness, fallback: 0.12, 0...0.5))
    invert = record.invert ? 1 : 0
    opacity = Float(Self.clamp(record.opacity, fallback: 1, 0...1))

    // Scale capped at 4: every pixel param below (outline, glow
    // sigma, split/echo offsets) is multiplied by it and sizes
    // morphology/blur kernels — unbounded scale = unbounded GPU
    // allocation on a corrupt canvas width (jetsam hardening).
    scale = min(
      4,
      max(
        0.25,
        (canvasWidth.isFinite && canvasWidth > 0 ? canvasWidth : 1080) / 1080))
    halftoneCellPx = Float(
      Self.clamp(record.halftoneScale, fallback: 14, 4...48) * scale)
    let halftoneRad =
      Self.clamp(record.halftoneAngle, fallback: 15, -90...90) * .pi / 180
    halftoneCos = Float(cos(halftoneRad))
    halftoneSin = Float(sin(halftoneRad))
    paperFill = record.paperFill ? 1 : 0
    outlinePx = Self.clamp(record.outlineWidth, fallback: 6, 0...48) * scale
    if record.glowRadius.isFinite, record.glowRadius >= 0 {
      // Exact glow (app payloads): JS gaussian alpha =
      // intensity·exp(-2.5·(d/radius)²), whose equivalent blur
      // sigma is radius/√5. Radius 0 = no glow at all.
      let radiusPx = Self.clamp(record.glowRadius, fallback: 0, 0...80)
      glowSigmaPx = radiusPx / (5.0).squareRoot() * scale
      glowStrength =
        radiusPx <= 0
        ? 0
        : Float(Self.clamp(record.glowIntensity, fallback: 0.85, 0...1))
    } else {
      // Legacy single-knob glow (pre-reconciliation payloads).
      glowStrength = Float(
        Self.clamp(record.glowStrength, fallback: 0.7, 0...1))
      glowSigmaPx = (3 + 21 * Double(glowStrength)) * scale
    }
    hollow = record.hollow ? 1 : 0
    filmedSubject = record.filmedSubject
    // Screen-space angle (positive toward frame bottom) →
    // CoreImage offset (y up), hence the negated sine.
    let splitPx = Self.clamp(record.splitAmount, fallback: 12, 0...64) * scale
    let splitRad =
      Self.clamp(record.splitAngle, fallback: 0, -180...180) * .pi / 180
    splitDX = CGFloat(splitPx * cos(splitRad))
    splitDY = CGFloat(-splitPx * sin(splitRad))
    angleDeg = Self.clamp(record.splitAngle, fallback: 0, -180...180)
    splatterCellPx = Float(
      Self.clamp(record.splatterScale, fallback: 18, 4...64) * scale)
    splatterAmount = Float(
      Self.clamp(record.splatterAmount, fallback: 0.7, 0...1))
    seed = Float(Self.clamp(record.seed.rounded(), fallback: 7, 0...9999))
    echoCount = Int(Self.clamp(record.echoCount.rounded(), fallback: 3, 1...6))
    let echoPx = Self.clamp(record.echoOffset, fallback: 22, 0...170) * scale
    let echoRad =
      Self.clamp(record.echoAngle, fallback: 35, -180...180) * .pi / 180
    echoDX = CGFloat(echoPx * cos(echoRad))
    echoDY = CGFloat(-echoPx * sin(echoRad))
    echoDecay = Float(Self.clamp(record.echoDecay, fallback: 0.55, 0.1...0.95))
    echoOpacity =
      record.echoOpacity.isFinite && record.echoOpacity >= 0
      ? Float(Self.clamp(record.echoOpacity, fallback: 0.45, 0...1))
      : -1
    shadowStrength = Float(
      Self.clamp(record.shadowStrength, fallback: 0.35, 0...1))
  }

  private static func clamp(
    _ value: Double, fallback: Double, _ range: ClosedRange<Double>
  ) -> Double {
    guard value.isFinite else { return fallback }
    return min(range.upperBound, max(range.lowerBound, value))
  }

  /// '#RRGGBB' → vec3 colour vector, nil when malformed.
  static func vector(hex: String) -> CIVector? {
    // Bound the input before trimming/scanning: a bridge payload
    // carrying a megabyte "hex" string must not be walked per
    // frame. Legit values are '#RRGGBB' plus stray whitespace.
    guard hex.count <= 16 else { return nil }
    var text = hex.trimmingCharacters(in: .whitespaces)
    if text.hasPrefix("#") { text.removeFirst() }
    guard text.count == 6, let value = UInt32(text, radix: 16) else { return nil }
    return CIVector(
      x: CGFloat((value >> 16) & 0xFF) / 255,
      y: CGFloat((value >> 8) & 0xFF) / 255,
      z: CGFloat(value & 0xFF) / 255)
  }
}

// MARK: Renderer

/// Per-compositor-instance poster/stencil renderer. Owns its own
/// MaskEdgeRefiner and purpose-keyed CIFilter cache (CIFilter
/// cache discipline: one renderer per transition side, requests
/// serial per instance, every purpose used at most once per
/// frame graph) so the matte and morphology/blur nodes it builds
/// can never share filter state with another pipeline's graph in
/// the same frame.
final class PosterStencilRenderer {
  private let refiner = MaskEdgeRefiner()
  /// Second refiner for a clone-from-another-take matte: the
  /// refiner's purpose slots are fixed, so refining two mattes
  /// through one instance in a single graph would share filter
  /// instances across nodes (slot discipline, header).
  private let cloneRefiner = MaskEdgeRefiner()
  private var filters: [String: CIFilter] = [:]
  /// Downsample render for the inset-clone matte centroid
  /// (same synchronous-small-render pattern as ProCompositor's
  /// plate stats). Only touched on the compositor queue, under
  /// the transition renderer's render lock. Intermediates are
  /// not cached: a 24×24 stats render must not pin full-canvas
  /// alpha intermediates in the context cache between frames.
  private let centroidContext = CIContext(options: [
    .useSoftwareRenderer: false, .cacheIntermediates: false,
  ])
  /// Last refined alpha(s), keyed by mask/guide object identity
  /// + params fingerprint. A layered stack (≤3 layers) stages
  /// every layer through the SAME matte/guide objects in one
  /// frame graph; without this each layer re-ran the ~25-pass
  /// MaskEdgeRefiner pipeline. Bounded to 2 entries (own +
  /// clone matte); the alpha graph retains its mask/guide, so
  /// an identity can never be recycled while its entry lives,
  /// and the next frame's new objects simply miss + replace.
  private var alphaMemo: [AlphaMemoEntry] = []
  /// Last matte centroid(s), keyed by alpha object identity +
  /// extent. A layered stack stages every layer through the
  /// SAME refined alpha object (alphaMemo above), so inset /
  /// clone / sticker-peel layers otherwise re-ran the 24×24
  /// centroid render per layer for an identical result.
  /// Bounded to 2 entries (own + clone matte, matching
  /// alphaMemo); the entry retains its alpha graph, so an
  /// identity can never be recycled by a different image
  /// while the entry lives, and the next frame's new alpha
  /// simply misses + replaces. A nil centroid (no usable
  /// coverage / render failure) is memoised too — same alpha
  /// + extent would recompute the same nil.
  private var centroidMemo: [CentroidMemoEntry] = []

  private struct CentroidMemoEntry {
    var alphaID: ObjectIdentifier
    var extent: CGRect
    var alpha: CIImage
    var centroid: CGPoint?
  }

  private struct AlphaMemoEntry {
    var maskID: ObjectIdentifier
    var guideID: ObjectIdentifier
    var clone: Bool
    var extent: CGRect
    var edge: Double
    var contractPx: Double
    var softenScale: Double
    var snapStrength: Double
    var guidedRefinement: Bool
    var edgePreserveUpsample: Bool
    var fineDetail: Bool
    var alpha: CIImage
  }

  private func refinedAlphaMemoized(
    mask: CIImage, guide: CIImage, guideKey: CIImage,
    params: MaskEdgeParams,
    resolved: MaskEdgeResolved, clone: Bool, extent: CGRect
  ) -> CIImage? {
    // Key on the UNCROPPED guide object: stagedImpl crops the
    // guide per layer, and each crop is a fresh CIImage whose
    // identity would miss the memo every time.
    let maskID = ObjectIdentifier(mask)
    let guideID = ObjectIdentifier(guideKey)
    if let hit = alphaMemo.first(where: {
      $0.maskID == maskID && $0.guideID == guideID && $0.clone == clone
        && $0.extent == extent && $0.edge == params.edge
        && $0.contractPx == params.contractPx
        && $0.softenScale == params.softenScale
        && $0.snapStrength == params.snapStrength
        && $0.guidedRefinement == params.guidedRefinement
        && $0.edgePreserveUpsample == params.edgePreserveUpsample
        && $0.fineDetail == params.fineDetail
    }) {
      return hit.alpha
    }
    guard
      let alpha = (clone ? cloneRefiner : refiner).refinedAlpha(
        mask: mask, guide: guide, params: params,
        resolved: resolved, extent: extent)
    else { return nil }
    alphaMemo.append(
      AlphaMemoEntry(
        maskID: maskID, guideID: guideID, clone: clone, extent: extent,
        edge: params.edge, contractPx: params.contractPx,
        softenScale: params.softenScale, snapStrength: params.snapStrength,
        guidedRefinement: params.guidedRefinement,
        edgePreserveUpsample: params.edgePreserveUpsample,
        fineDetail: params.fineDetail, alpha: alpha))
    if alphaMemo.count > 2 { alphaMemo.removeFirst(alphaMemo.count - 2) }
    return alpha
  }

  /// One clip after the poster stage: `foreground` is the styled
  /// person premultiplied over transparency (what background-
  /// continuity transitions blend), `composited` is that person
  /// over the plate (the finished clip frame).
  struct Staged {
    var foreground: CIImage
    var composited: CIImage
  }

  /// Style + composite one frame. `foreground` and `background`
  /// are canvas-space and cropped to `extent`; `mask` is the raw
  /// person mask in canvas space (any resolution — the refiner
  /// upscales it guided by the foreground; it must NOT be
  /// pre-feathered, the refiner owns choke/feather). `edge` is the
  /// user's one Edge slider (−2 tight … +2 soft), resolved to
  /// radii by MaskEdgeResolved exactly as the normal path.
  /// Returns nil when the mode is inactive or anything essential
  /// is unavailable — caller renders the normal masked composite.
  func staged(
    foreground: CIImage,
    mask: CIImage,
    background: CIImage,
    render: PersonRenderRecord?,
    edge: Double,
    edgeDetail: CompositeEdgeDetailRecord? = nil,
    fineDetail: Bool = false,
    tier: PreviewQualityTier = .full,
    // Layer slot (layered effects): each layer in a stack stages
    // into the SAME frame graph through this one renderer, so its
    // purpose-slotted filters must not collide with another
    // layer's (slot discipline, header). 0 = single/legacy.
    slot: Int = 0,
    // EDL-clock animation params for the outline decor modes
    // (composition seconds; bpm/beat offset when the caller has
    // them). Defaults keep legacy callers static-but-valid:
    // pulse/flash fall back to their time periods at t = 0.
    timeSeconds: Double = 0,
    bpm: Double? = nil,
    beatOffsetSeconds: Double = 0,
    // Clone-from-another-take subject (clone modes only): the
    // other take's canvas-space frame + raw matte, sampled by
    // the caller at this clip's source time. Nil (or a matte
    // that fails refinement) = extra copies of the clip's own
    // person — graceful, never a hole.
    cloneForeground: CIImage? = nil,
    cloneMask: CIImage? = nil,
    extent: CGRect
  ) -> Staged? {
    // Per-frame discipline: temporaries drain in an
    // autoreleasepool instead of accumulating in the compositor
    // queue's pool, and any validate-and-raise from a filter /
    // kernel apply reads as nil — the caller then renders the
    // normal masked composite / original frame, never black.
    var result: Staged?
    let exception = MvmtExceptionGuard.catching {
      result = autoreleasepool {
        self.stagedImpl(
          foreground: foreground, mask: mask, background: background,
          render: render, edge: edge, edgeDetail: edgeDetail,
          fineDetail: fineDetail, tier: tier, slot: slot,
          timeSeconds: timeSeconds, bpm: bpm,
          beatOffsetSeconds: beatOffsetSeconds,
          cloneForeground: cloneForeground, cloneMask: cloneMask,
          extent: extent)
      }
    }
    return exception == nil ? result : nil
  }

  private func stagedImpl(
    foreground: CIImage,
    mask: CIImage,
    background: CIImage,
    render: PersonRenderRecord?,
    edge: Double,
    edgeDetail: CompositeEdgeDetailRecord? = nil,
    fineDetail: Bool = false,
    tier: PreviewQualityTier = .full,
    slot: Int = 0,
    timeSeconds: Double = 0,
    bpm: Double? = nil,
    beatOffsetSeconds: Double = 0,
    cloneForeground: CIImage? = nil,
    cloneMask: CIImage? = nil,
    extent: CGRect
  ) -> Staged? {
    // Bounded canvas (an infinite extent passes a plain > 0
    // check and sizes unbounded GPU intermediates) and bounded
    // slot (slot keys the purpose-filter cache; an unbounded
    // slot stream would grow it without limit). Layer stacks
    // send slot 0…2; 0…7 leaves headroom.
    guard extent.origin.x.isFinite, extent.origin.y.isFinite,
      extent.width.isFinite, extent.height.isFinite,
      extent.width > 0, extent.height > 0,
      extent.width <= MaskEdgeRefiner.maxCanvasEdge,
      extent.height <= MaskEdgeRefiner.maxCanvasEdge,
      extent.width * extent.height <= MaskEdgeRefiner.maxCanvasPixels,
      let config = PersonRenderResolved(
        render, canvasWidth: Double(extent.width))
    else { return nil }
    let slot = min(7, max(0, slot))
    let timeSeconds = timeSeconds.isFinite
      ? min(86_400, max(0, timeSeconds)) : 0
    let beatOffsetSeconds = beatOffsetSeconds.isFinite
      ? beatOffsetSeconds : 0

    let fg = foreground.cropped(to: extent)
    let bg = background.cropped(to: extent)

    // Core/soft matte. Despill + light wrap off (see header —
    // synthesised colour has no old room to decontaminate and
    // takes no wrap, so Edge detail decontaminate/wrap do not
    // apply here); contract/soften/snap DO apply, same as the
    // normal refined composite, so switching modes never moves
    // the edge.
    var params = MaskEdgeParams()
    params.edge = edge
    params.fineDetail = fineDetail
    if let edgeDetail {
      params.contractPx = edgeDetail.contractPx
      params.softenScale = edgeDetail.softenScale
      params.snapStrength = edgeDetail.snapStrength
    }
    params.wrapStrength = 0
    params.despillStrength = 0
    params.inputAlreadyLeveled = false
    // Preview tier sheds refine passes (export is .full/identity);
    // despill/wrap are already 0 here, so this only drops the
    // guided snap + edge-preserve upscale at cheaper tiers.
    params = tier.applying(to: params)
    let resolved = MaskEdgeResolved.resolve(
      edge: edge, contractPx: params.contractPx,
      softenScale: params.softenScale, fineDetail: fineDetail,
      canvasWidth: Double(extent.width))
    guard
      let refinedAlpha = refinedAlphaMemoized(
        mask: mask, guide: fg, guideKey: foreground, params: params,
        resolved: resolved, clone: false, extent: extent)
    else { return nil }
    // Frame-border suppression (2026-12-26 device screenshot):
    // sticker/outline effects traced the whole screen rectangle.
    // Matte alpha at the frame border (edge-replicated dilation /
    // border-touching matte) must never become an outline: inset
    // the matte so alpha is zero in a border band; dilation then
    // only expands the PERSON toward the edge, never a rectangle.
    let borderBand = max(3, extent.width * 0.004)
    // Zero-fill (not bare crop): cropped extent would be
    // edge-replicated by clamped morphology into a solid strip.
    let alpha = refinedAlpha
      .cropped(to: extent.insetBy(dx: borderBand, dy: borderBand))
      .composited(over: CIImage(color: .black).cropped(to: extent))

    switch config.mode {
    case .silhouette, .stencil, .duotone, .posterize:
      return stagedRamp(
        fg: fg, alpha: alpha, bg: bg, config: config, extent: extent)
    case .recursiveInset, .insetClone:
      return stagedInset(
        fg: fg, alpha: alpha, bg: bg, config: config, slot: slot,
        timeSeconds: timeSeconds, extent: extent)
    case .twinClone, .tripleClone, .mirrorClone:
      // Clone matte through the SAME edge params (switching
      // the clone source never moves the edge), on the second
      // refiner. Failure drops to own-person copies.
      var cloneAlpha: CIImage?
      if let cloneForeground, let cloneMask {
        cloneAlpha = refinedAlphaMemoized(
          mask: cloneMask, guide: cloneForeground.cropped(to: extent),
          guideKey: cloneForeground, params: params,
          resolved: resolved, clone: true, extent: extent)?
          .cropped(to: extent.insetBy(dx: borderBand, dy: borderBand))
          .composited(over: CIImage(color: .black).cropped(to: extent))
      }
      return stagedClone(
        fg: fg, alpha: alpha,
        cloneFg: cloneAlpha != nil ? cloneForeground?.cropped(to: extent) : nil,
        cloneAlpha: cloneAlpha,
        bg: bg, config: config, slot: slot, extent: extent)
    case .filmStrip, .photoPolaroid, .photoStamp, .photoStack:
      return stagedPrint(
        fg: fg, alpha: alpha, bg: bg, config: config, slot: slot,
        extent: extent)
    case .halftone, .neon, .rgbSplit, .splatter, .sticker, .echo,
      .hearts, .chalkOutline, .freezeGhost, .scribble, .doodle,
      .rgbOutline, .dottedContour, .flameOutline, .electricOutline,
      .sparkleTrail, .outlinePulse, .silhouetteFlash,
      .tornPaper, .stickerPeel, .chalkSketch, .inkSplash,
      .halftoneDissolve, .neonTrace, .mirrorShard, .sprayStencil,
      .echoStepPrint, .outlineFlash:
      guard
        let premultiplied = premultipliedSubject(
          fg: fg, alpha: alpha, config: config, slot: slot,
          timeSeconds: timeSeconds, bpm: bpm,
          beatOffsetSeconds: beatOffsetSeconds, extent: extent),
        let composited = PosterStencilKernels.overPlate?.apply(
          extent: extent,
          roiCallback: { _, rect in rect },
          arguments: [premultiplied, bg, NSNumber(value: config.opacity)]),
        let foregroundAlpha = PosterStencilKernels.scaleOpacity?.apply(
          extent: extent,
          roiCallback: { _, rect in rect },
          arguments: [premultiplied, NSNumber(value: config.opacity)])
      else { return nil }
      return Staged(
        foreground: foregroundAlpha.cropped(to: extent),
        composited: composited.cropped(to: extent))
    }
  }

  /// Ramp modes: synthesised subject colour (opaque) through the
  /// matte — the original silhouette/stencil/duotone path, plus
  /// posterize (exact palette kernel when stops were sent, else
  /// the three-stop ramp in the subject kernel).
  private func stagedRamp(
    fg: CIImage, alpha: CIImage, bg: CIImage,
    config: PersonRenderResolved, extent: CGRect
  ) -> Staged? {
    let subject: CIImage?
    if config.mode == .posterize, config.palette.count >= 2 {
      // Pad to the kernel's 8 fixed stop slots with the last
      // stop (slots past paletteCount are never selected).
      var stops = config.palette
      while stops.count < 8 { stops.append(config.palette[config.palette.count - 1]) }
      subject = PosterStencilKernels.paletteSubject?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: [
          fg,
          stops[0], stops[1], stops[2], stops[3],
          stops[4], stops[5], stops[6], stops[7],
          NSNumber(value: Float(config.palette.count)),
          NSNumber(value: config.threshold),
          NSNumber(value: config.contrast),
          NSNumber(value: config.levels),
          NSNumber(value: config.softness),
          NSNumber(value: config.invert),
        ])
    } else {
      subject = PosterStencilKernels.subject?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: [
          fg,
          NSNumber(value: config.mode.rawValue),
          config.mode == .silhouette ? config.primary : config.shadow,
          config.highlight,
          config.mid,
          NSNumber(value: config.threshold),
          NSNumber(value: config.contrast),
          NSNumber(value: config.levels),
          NSNumber(value: config.softness),
          NSNumber(value: config.invert),
        ])
    }
    guard let subject else { return nil }
    let subjectCropped = subject.cropped(to: extent)

    guard
      let composited = PosterStencilKernels.blend?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: [
          subjectCropped, alpha, bg, NSNumber(value: config.opacity),
        ]),
      let foregroundAlpha = PosterStencilKernels.premultiply?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: [
          subjectCropped, alpha, NSNumber(value: config.opacity),
        ])
    else { return nil }

    return Staged(
      foreground: foregroundAlpha.cropped(to: extent),
      composited: composited.cropped(to: extent))
  }

  /// Inset modes: base = person as filmed over the plate (the
  /// ramp modes' blend kernel at the subject opacity), then
  /// bordered smaller copies of that composite composited over
  /// it as transformed/cropped graph nodes — no new kernel, no
  /// filter except the purpose-slotted shadow blur. Copies
  /// read the BASE composite (not the accumulating result), so
  /// the matte graph is never re-evaluated per nesting level;
  /// the nesting reads recursive because each smaller box sits
  /// inside the previous one. Foreground = the opaque finished
  /// frame (boxes contain plate pixels; see header). Animation
  /// is a pure function of the EDL-clock `timeSeconds`.
  private func stagedInset(
    fg: CIImage, alpha: CIImage, bg: CIImage,
    config: PersonRenderResolved, slot: Int,
    timeSeconds: Double, extent: CGRect
  ) -> Staged? {
    guard
      let base = PosterStencilKernels.blend?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: [fg, alpha, bg, NSNumber(value: config.opacity)]
      )?.cropped(to: extent)
    else { return nil }

    let scale = config.scale
    let borderPx = CGFloat(
      config.outlinePx >= 2 * scale
        ? min(config.outlinePx, 24 * scale) : 6 * scale)
    // White border by design; a non-dark picker colour is
    // respected, the generic near-black primary is not.
    let primaryLuma = 0.2126 * config.primary.x
      + 0.7152 * config.primary.y + 0.0722 * config.primary.z
    let borderColor = primaryLuma < 0.08
      ? CIColor.white
      : CIColor(
        red: config.primary.x, green: config.primary.y,
        blue: config.primary.z)
    let time = timeSeconds.isFinite ? max(0, timeSeconds) : 0
    // JS alias fields (posterStencil.ts header): splatterAmount
    // = box scale as a fraction of frame width, splatterScale
    // = zoom-speed multiplier (sent as 18 x speed, the splatter
    // cell convention), echoOffset/echoAngle = inset centre
    // offset from frame centre, echoOpacity = inset opacity,
    // color/outlineWidth/glow = the border. Out-of-alias-range
    // values (generic payloads) fall back to the designed box.
    let boxFraction = (0.15...0.9).contains(Double(config.splatterAmount))
      ? Double(config.splatterAmount)
      : (config.mode == .recursiveInset ? 0.62 : 0.42)
    let zoomSpeed = min(
      3, max(0.25, Double(config.splatterCellPx) / (18 * scale)))
    let insetOpacity = config.echoOpacity >= 0
      ? min(1, max(0, config.echoOpacity)) : 1
    let homeCenter = CGPoint(
      x: extent.midX + config.echoDX, y: extent.midY + config.echoDY)

    var result = base
    if config.mode == .recursiveInset {
      // echoCount = nesting levels (2..3), outermost box at
      // boxFraction, each deeper level x0.66; slow zoom pulse
      // (4 s period at zoom speed 1), ±2.5% per level with a
      // phase offset so the nest breathes instead of scaling
      // as one block.
      let levels = min(3, max(2, config.echoCount))
      var levelScale = boxFraction
      for level in 0..<levels {
        let pulse = 1 + 0.025 * sin(
          time * zoomSpeed * 2 * Double.pi / 4 + Double(level) * 0.7)
        result = insetBox(
          over: result, source: base,
          scale: CGFloat(levelScale * pulse),
          center: homeCenter, borderPx: borderPx,
          borderColor: borderColor, opacity: insetOpacity,
          config: config, purpose: "inset|\(slot)|\(level)",
          extent: extent)
        levelScale *= 0.66
      }
    } else {
      // inset-clone: offset box(es) — echoCount clones (1..3),
      // each stepped further along the centre offset and x0.88
      // smaller. The home centre is frame centre + the echo
      // offset; with a usable matte centroid the box tracks
      // the person at 35% of their displacement from centre
      // (tracking-ish, never fighting the designed offset),
      // without one it drifts slowly around home instead.
      let pulse = 1 + 0.015 * sin(time * zoomSpeed * 2 * Double.pi / 5)
      let centroid = matteCentroid(alpha: alpha, extent: extent)
      let clones = min(3, max(1, config.echoCount))
      var cloneScale = boxFraction * pulse
      for clone in 0..<clones {
        var boxCenter = CGPoint(
          x: extent.midX + config.echoDX * CGFloat(clone + 1),
          y: extent.midY + config.echoDY * CGFloat(clone + 1))
        if let centroid {
          boxCenter.x += (centroid.x - extent.midX) * 0.35
          boxCenter.y += (centroid.y - extent.midY) * 0.35
        } else {
          boxCenter.x += CGFloat(
            0.05 * sin(time * 2 * Double.pi / 6 + Double(clone)))
            * extent.width
          boxCenter.y += CGFloat(
            0.04 * cos(time * 2 * Double.pi / 7.3 + Double(clone)))
            * extent.height
        }
        // Keep the whole bordered box inside the frame.
        let margin = borderPx + CGFloat(10 * scale)
        let halfW = extent.width * CGFloat(cloneScale) / 2 + margin
        let halfH = extent.height * CGFloat(cloneScale) / 2 + margin
        boxCenter.x = min(
          max(boxCenter.x, extent.minX + halfW), extent.maxX - halfW)
        boxCenter.y = min(
          max(boxCenter.y, extent.minY + halfH), extent.maxY - halfH)
        result = insetBox(
          over: result, source: base, scale: CGFloat(cloneScale),
          center: boxCenter, borderPx: borderPx,
          borderColor: borderColor, opacity: insetOpacity,
          config: config, purpose: "inset|\(slot)|\(clone)",
          extent: extent)
        cloneScale *= 0.88
      }
    }
    let composited = result.cropped(to: extent)
    return Staged(foreground: composited, composited: composited)
  }

  /// Clone modes: the masked person as filmed, duplicated
  /// side-by-side over the plate. Geometry mirrors
  /// clonePersonLayers (src/lib/posterStencil.ts): group
  /// centred on the subject centre (quantised matte centroid,
  /// frame centre when the matte has no usable coverage),
  /// adjacent centres splatterAmount x canvas width apart,
  /// per-copy scale splatterScale (payload px / 18), group
  /// offset echoDX/echoDY, copy opacity opacity x echoOpacity
  /// (echoOpacity absent = 1), mirror-clone's right copy
  /// flipped. Alias values outside the designed ranges (a
  /// generic payload carrying another mode's tweaks) fall back
  /// to the mode defaults, like the inset aliases. With a
  /// clone subject the extra copies are that person (twin /
  /// mirror: right; triple: both sides, centre stays own),
  /// each anchored by its own centroid onto the slot centre.
  /// Copies composite left-to-right over the plate; the
  /// foreground is the same union over transparency.
  private func stagedClone(
    fg: CIImage, alpha: CIImage,
    cloneFg: CIImage?, cloneAlpha: CIImage?,
    bg: CIImage, config: PersonRenderResolved, slot: Int,
    extent: CGRect
  ) -> Staged? {
    let count = config.mode == .tripleClone ? 3 : 2
    // JS defaults: twin/mirror spacing 0.42 scale 0.9, triple
    // spacing 0.30 scale 0.8. SplatterAmount is already 0..1
    // clamped in the resolved config; a near-zero spacing is
    // another mode's tweak, not a designed clone layout.
    let spacing = (0.08...0.9).contains(Double(config.splatterAmount))
      ? Double(config.splatterAmount)
      : (count == 3 ? 0.30 : 0.42)
    let rawScale = Double(config.splatterCellPx) / (18 * config.scale)
    let copyScale = (0.25...1.5).contains(rawScale)
      ? rawScale : (count == 3 ? 0.8 : 0.9)
    let copyOpacity = config.opacity
      * (config.echoOpacity >= 0 ? min(1, config.echoOpacity) : 1)

    guard
      let ownLayer = cloneSubjectLayer(
        fg: fg, alpha: alpha, config: config,
        purpose: "clone|\(slot)|own", extent: extent)
    else { return nil }
    // Clone layer is optional: any failure (kernel, matte)
    // drops the extra copies back to the clip's own person.
    let cloneLayer = cloneFg.flatMap { cloneImage in
      cloneAlpha.flatMap { cloneMatte in
        cloneSubjectLayer(
          fg: cloneImage, alpha: cloneMatte, config: config,
          purpose: "clone|\(slot)|clone", extent: extent)
      }
    }

    let ownCenter = matteCentroid(alpha: alpha, extent: extent)
      ?? CGPoint(x: extent.midX, y: extent.midY)
    let cloneCenter = cloneAlpha.flatMap {
      matteCentroid(alpha: $0, extent: extent)
    } ?? ownCenter
    // Group offset (echoOffset/echoAngle aliases), capped so
    // a stale echo trail offset cannot throw the group out of
    // frame; JS defaults send 0.
    let groupDX = min(
      extent.width * 0.25, max(-extent.width * 0.25, config.echoDX))
    let groupDY = min(
      extent.height * 0.25, max(-extent.height * 0.25, config.echoDY))

    var foreground = CIImage(color: .clear).cropped(to: extent)
    var composited = bg
    for index in 0..<count {
      let isCloneCopy = cloneLayer != nil
        && (count == 3 ? index != 1 : index == count - 1)
      // No force-unwrap: a clone copy without a clone layer
      // (impossible by construction) degrades to the own layer.
      let layer = isCloneCopy ? (cloneLayer ?? ownLayer) : ownLayer
      let anchor = isCloneCopy ? cloneCenter : ownCenter
      let offsetX = (Double(index) - Double(count - 1) / 2)
        * spacing * Double(extent.width)
      let target = CGPoint(
        x: ownCenter.x + CGFloat(offsetX) + groupDX,
        y: ownCenter.y + groupDY)
      let flipped = config.mode == .mirrorClone && index == count - 1
      // Scale (and flip) about the copy's own centroid, then
      // land that centroid on the slot centre.
      let transform = CGAffineTransform(
        translationX: -anchor.x, y: -anchor.y)
        .concatenating(CGAffineTransform(
          scaleX: CGFloat(copyScale) * (flipped ? -1 : 1),
          y: CGFloat(copyScale)))
        .concatenating(CGAffineTransform(
          translationX: target.x, y: target.y))
      var copy = layer.transformed(by: transform).cropped(to: extent)
      if copyOpacity < 0.999 {
        guard
          let faded = PosterStencilKernels.scaleOpacity?.apply(
            extent: extent,
            roiCallback: { _, rect in rect },
            arguments: [copy, NSNumber(value: copyOpacity)])
        else { return nil }
        copy = faded.cropped(to: extent)
      }
      foreground = copy.composited(over: foreground).cropped(to: extent)
      composited = copy.composited(over: composited).cropped(to: extent)
    }
    return Staged(foreground: foreground, composited: composited)
  }

  /// One clone copy's premultiplied subject: filmed person
  /// through the matte, plus the optional outline ring + glow
  /// (neon alias fields) built once at source scale so every
  /// copy of the same person shares the layer graph. Ring =
  /// dilated matte minus matte in `color` (sticker kernel,
  /// no shadow); glow = blurred ring band under the subject,
  /// capped like the inset border glow. A near-black primary
  /// is the generic payload colour, not a designed ring —
  /// white instead (inset border rule). Outline failure drops
  /// the ring only; kernel failure drops the layer (nil).
  private func cloneSubjectLayer(
    fg: CIImage, alpha: CIImage, config: PersonRenderResolved,
    purpose: String, extent: CGRect
  ) -> CIImage? {
    let ringPx = config.outlinePx
    guard ringPx >= 1.5 * config.scale, ringPx <= 32 * config.scale else {
      return PosterStencilKernels.premultiply?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: [fg, alpha, NSNumber(value: Float(1))])?
        .cropped(to: extent)
    }
    let primaryLuma = 0.2126 * config.primary.x
      + 0.7152 * config.primary.y + 0.0722 * config.primary.z
    let ringColor = primaryLuma < 0.08
      ? CIVector(x: 1, y: 1, z: 1) : config.primary
    guard
      let dilated = morphology(
        purpose: "\(purpose)|dilate", alpha, radius: ringPx,
        dilate: true, extent: extent),
      let shadow = blur(
        purpose: "\(purpose)|shadow", dilated,
        sigma: max(2, ringPx * 0.8), extent: extent),
      let subject = PosterStencilKernels.sticker?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: [
          fg, alpha, dilated, shadow, ringColor,
          NSNumber(value: Float(0)),
        ])?.cropped(to: extent)
    else { return nil }
    guard config.glowStrength > 0.01, config.glowSigmaPx > 0.5,
      let band = PosterStencilKernels.band?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: [dilated, alpha])?.cropped(to: extent),
      let glowBlur = blur(
        purpose: "\(purpose)|glow", band, sigma: config.glowSigmaPx,
        extent: extent)
    else { return subject }
    // Glow colour: ring colour at band alpha, blurred, capped
    // strength — built with the premultiply kernel over a
    // solid colour frame, then scaled like the inset glow.
    let glowColorFrame = CIImage(
      color: CIColor(
        red: ringColor.x, green: ringColor.y, blue: ringColor.z))
      .cropped(to: extent)
    guard
      let glowLayer = PosterStencilKernels.premultiply?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: [glowColorFrame, glowBlur, NSNumber(value: Float(1))])?
        .cropped(to: extent),
      let glow = PosterStencilKernels.scaleOpacity?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: [
          glowLayer,
          NSNumber(value: min(0.6, config.glowStrength * 0.6)),
        ])?.cropped(to: extent)
    else { return subject }
    return subject.composited(over: glow).cropped(to: extent)
  }

  /// One bordered inset: border glow (the neon glow fields),
  /// soft shadow, border rect, then the source composite
  /// scaled about the frame centre into the box (uniform
  /// scale, so the box keeps the frame aspect). Built over
  /// transparency so the inset opacity (echoOpacity alias)
  /// scales the whole box, then composited over the result.
  private func insetBox(
    over result: CIImage, source: CIImage, scale: CGFloat,
    center: CGPoint, borderPx: CGFloat, borderColor: CIColor,
    opacity: Float, config: PersonRenderResolved,
    purpose: String, extent: CGRect
  ) -> CIImage {
    // Degenerate box geometry drops the inset, keeps the frame.
    guard scale.isFinite, scale >= 0.05, scale <= 1,
      center.x.isFinite, center.y.isFinite,
      borderPx.isFinite, borderPx >= 0, borderPx <= 256
    else { return result }
    let innerRect = CGRect(
      x: center.x - extent.width * scale / 2,
      y: center.y - extent.height * scale / 2,
      width: extent.width * scale, height: extent.height * scale)
    let borderRect = innerRect.insetBy(dx: -borderPx, dy: -borderPx)
    // Shadow rect over a full-frame clear base first: blur()
    // clamps its input to its extent, so a bare rect would
    // smear shadow colour to the frame edges.
    let shadowRect = borderRect.offsetBy(dx: 0, dy: -borderPx * 0.9)
    let shadowBase = CIImage(
      color: CIColor(red: 0, green: 0, blue: 0, alpha: 0.35))
      .cropped(to: shadowRect)
      .composited(over: CIImage(color: .clear).cropped(to: extent))
      .cropped(to: extent)
    let shadow = blur(
      purpose: "\(purpose)|shadow", shadowBase,
      sigma: Double(max(2, borderPx * 0.8)), extent: extent) ?? shadowBase
    var box = shadow
    // Border glow: blurred border rect in the border colour,
    // strength capped so a white border glows softly, never
    // blows out the frame. Kernel/filter failure drops the
    // glow only, never the box.
    if config.glowStrength > 0.01, config.glowSigmaPx > 0.5 {
      let glowBase = CIImage(color: borderColor)
        .cropped(to: borderRect)
        .composited(over: CIImage(color: .clear).cropped(to: extent))
        .cropped(to: extent)
      if let glowBlur = blur(
          purpose: "\(purpose)|glow", glowBase,
          sigma: config.glowSigmaPx, extent: extent),
        let glow = PosterStencilKernels.scaleOpacity?.apply(
          extent: extent,
          roiCallback: { _, rect in rect },
          arguments: [
            glowBlur,
            NSNumber(value: min(0.6, config.glowStrength * 0.6)),
          ])
      {
        box = glow.cropped(to: extent).composited(over: box)
      }
    }
    box = CIImage(color: borderColor).cropped(to: borderRect)
      .composited(over: box)
    let transform = CGAffineTransform(
      translationX: -extent.midX, y: -extent.midY)
      .concatenating(CGAffineTransform(scaleX: scale, y: scale))
      .concatenating(CGAffineTransform(
        translationX: center.x, y: center.y))
    box = source.transformed(by: transform).cropped(to: innerRect)
      .composited(over: box)
    if opacity < 0.999,
      let faded = PosterStencilKernels.scaleOpacity?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: [box.cropped(to: extent), NSNumber(value: opacity)])
    {
      box = faded
    }
    return box.composited(over: result).cropped(to: extent)
  }

  /// Matte centroid in canvas coordinates from a 24×24
  /// downsample of the refined alpha (grayscale rgb = alpha),
  /// quantised to 1/48 of the frame so preview/export tier
  /// differences and per-frame matte noise cannot jitter the
  /// box. Nil when coverage is negligible (no person) or the
  /// render fails — the caller uses the fixed drift home. No
  /// temporal state: same frame + config = same centroid.
  private func matteCentroid(alpha: CIImage, extent: CGRect) -> CGPoint? {
    guard extent.origin.x.isFinite, extent.origin.y.isFinite,
      extent.width.isFinite, extent.height.isFinite,
      extent.width > 0, extent.height > 0,
      extent.width <= MaskEdgeRefiner.maxCanvasEdge,
      extent.height <= MaskEdgeRefiner.maxCanvasEdge,
      extent.width * extent.height <= MaskEdgeRefiner.maxCanvasPixels
    else { return nil }
    let alphaID = ObjectIdentifier(alpha)
    if let hit = centroidMemo.first(where: {
      $0.alphaID == alphaID && $0.extent == extent
    }) {
      return hit.centroid
    }
    let side = 24
    let scaled = alpha
      .transformed(by: CGAffineTransform(
        translationX: -extent.minX, y: -extent.minY))
      .transformed(by: CGAffineTransform(
        scaleX: CGFloat(side) / extent.width,
        y: CGFloat(side) / extent.height))
    var bytes = [UInt8](repeating: 0, count: side * side * 4)
    let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)
    _ = MvmtExceptionGuard.catching { [self] in
      autoreleasepool {
        bytes.withUnsafeMutableBytes { raw in
          guard let base = raw.baseAddress else { return }
          centroidContext.render(
            scaled, toBitmap: base, rowBytes: side * 4,
            bounds: CGRect(x: 0, y: 0, width: side, height: side),
            format: .RGBA8, colorSpace: colorSpace)
        }
      }
    }
    var weightSum = 0.0
    var weightedX = 0.0
    var weightedY = 0.0
    for row in 0..<side {
      for col in 0..<side {
        let weight = Double(bytes[(row * side + col) * 4]) / 255
        weightSum += weight
        weightedX += weight * (Double(col) + 0.5) / Double(side)
        // Bitmap rows are top-down; CI y is up.
        weightedY += weight * (Double(side - 1 - row) + 0.5) / Double(side)
      }
    }
    let result: CGPoint?
    if weightSum / Double(side * side) >= 0.003 {
      func quantised(_ value: Double) -> CGFloat {
        CGFloat((value * 48).rounded() / 48)
      }
      result = CGPoint(
        x: extent.minX + quantised(weightedX / weightSum) * extent.width,
        y: extent.minY + quantised(weightedY / weightSum) * extent.height)
    } else {
      result = nil
    }
    centroidMemo.append(
      CentroidMemoEntry(
        alphaID: alphaID, extent: extent, alpha: alpha, centroid: result))
    if centroidMemo.count > 2 {
      centroidMemo.removeFirst(centroidMemo.count - 2)
    }
    return result
  }

  /// Expansion modes: ONE premultiplied subject layer (rgb
  /// already × alpha, alpha in .a) over transparency. The caller
  /// composites it over the plate / scales opacity. Nil on any
  /// kernel/filter failure — the whole stage falls back to the
  /// normal masked composite, never a degraded half-effect.
  private func premultipliedSubject(
    fg: CIImage, alpha: CIImage,
    config: PersonRenderResolved, slot: Int = 0,
    timeSeconds: Double = 0, bpm: Double? = nil,
    beatOffsetSeconds: Double = 0, extent: CGRect
  ) -> CIImage? {
    switch config.mode {
    case .halftone:
      // Dot grid anchored to the canvas origin; cell size is
      // pre-scaled, so the fractional pattern is identical at
      // preview and export resolutions. ROI expands by one cell
      // diagonal for the cell-centre luminance sample.
      let pad = CGFloat(config.halftoneCellPx) * 1.5
      return PosterStencilKernels.halftone?.apply(
        extent: extent,
        roiCallback: { _, rect in rect.insetBy(dx: -pad, dy: -pad) },
        arguments: [
          CISampler(image: fg),
          CISampler(image: alpha),
          config.primary,
          config.highlight,
          NSNumber(value: config.halftoneCellPx),
          NSNumber(value: config.halftoneCos),
          NSNumber(value: config.halftoneSin),
          NSNumber(value: config.threshold),
          NSNumber(value: config.contrast),
          NSNumber(value: config.invert),
          NSNumber(value: config.paperFill),
          CIVector(x: extent.origin.x, y: extent.origin.y),
        ])?.cropped(to: extent)

    case .neon:
      // Filmed (app payloads): ring OUTSIDE the matte (dilated
      // minus matte, like the sticker outline) around the person
      // as filmed. Legacy: inside-edge band (matte minus eroded
      // matte), interior exactly dark (or exactly transparent
      // when hollow) away from the band. Glow = gaussian of the
      // band/ring either way; its blur tail reaching inside is
      // the glow doing its job.
      let filmed = config.filmedSubject
      guard
        let morphed = morphology(
          purpose: filmed ? "neonDilate|\(slot)" : "neonErode|\(slot)", alpha,
          radius: config.outlinePx, dilate: filmed, extent: extent),
        let band = PosterStencilKernels.band?.apply(
          extent: extent,
          roiCallback: { _, rect in rect },
          arguments: filmed ? [morphed, alpha] : [alpha, morphed]
        )?.cropped(to: extent),
        let glow = blur(
          purpose: "neonGlowBlur|\(slot)", band, sigma: config.glowSigmaPx,
          extent: extent)
      else { return nil }
      return PosterStencilKernels.neon?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: [
          fg, alpha, band, glow, config.primary, config.shadow,
          NSNumber(value: config.glowStrength),
          NSNumber(value: config.hollow),
          NSNumber(value: filmed ? Float(1) : Float(0)),
        ])?.cropped(to: extent)

    case .rgbSplit:
      // Channel offsets as translated graph nodes (no filter
      // instance). Each channel is gated by the matte translated
      // by the SAME offset, so a channel only shows colour from
      // pixels the matte calls person — old-room colour outside
      // the silhouette is multiplied by ~0, never shifted in.
      let fgR = translated(fg, dx: config.splitDX, dy: config.splitDY, extent: extent)
      let fgB = translated(fg, dx: -config.splitDX, dy: -config.splitDY, extent: extent)
      let alphaR = translated(alpha, dx: config.splitDX, dy: config.splitDY, extent: extent)
      let alphaB = translated(alpha, dx: -config.splitDX, dy: -config.splitDY, extent: extent)
      return PosterStencilKernels.rgbSplit?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: [fg, alpha, fgR, alphaR, fgB, alphaB])?.cropped(to: extent)

    case .splatter:
      // Subject colour: the filmed person when filmedSubject
      // (app payloads — picker promise), else the stencil ramp
      // (subject kernel, mode 1). Either way the splatter kernel
      // only reshapes alpha (hash dissolve + droplets) using a
      // blurred matte as edge-proximity proxy, and subject
      // colour is read only where the reshaped alpha keeps it —
      // filmed colour never leaks outside the matte.
      let subject: CIImage?
      if config.filmedSubject {
        subject = fg
      } else {
        subject = PosterStencilKernels.subject?.apply(
          extent: extent,
          roiCallback: { _, rect in rect },
          arguments: [
            fg,
            NSNumber(value: PersonRenderResolved.Mode.stencil.rawValue),
            config.shadow,
            config.highlight,
            config.mid,
            NSNumber(value: config.threshold),
            NSNumber(value: config.contrast),
            NSNumber(value: config.levels),
            NSNumber(value: config.softness),
            NSNumber(value: config.invert),
          ])?.cropped(to: extent)
      }
      guard
        let subject,
        let proximity = blur(
          purpose: "splatterProximityBlur|\(slot)", alpha,
          sigma: Double(config.splatterCellPx) * 0.55, extent: extent)
      else { return nil }
      return PosterStencilKernels.splatter?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: [
          CISampler(image: subject),
          CISampler(image: alpha),
          CISampler(image: proximity),
          config.primary,
          NSNumber(value: config.splatterCellPx),
          NSNumber(value: config.splatterAmount),
          NSNumber(value: config.seed),
          CIVector(x: extent.origin.x, y: extent.origin.y),
        ])?.cropped(to: extent)

    case .sticker:
      // Ring = matte dilated by the outline width, minus the
      // matte. Shadow = blurred dilated matte nudged down-screen
      // (negative y in CoreImage coords), layered under ring and
      // subject by the kernel so it only darkens the plate.
      let shadowOffset = max(2, config.outlinePx * 0.9)
      guard
        let dilated = morphology(
          purpose: "stickerDilate|\(slot)", alpha, radius: config.outlinePx,
          dilate: true, extent: extent),
        let shadow = blur(
          purpose: "stickerShadowBlur|\(slot)",
          translated(dilated, dx: 0, dy: CGFloat(-shadowOffset), extent: extent),
          sigma: max(2, config.outlinePx * 0.8), extent: extent)
      else { return nil }
      return PosterStencilKernels.sticker?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: [
          fg, alpha, dilated, shadow, config.primary,
          NSNumber(value: config.shadowStrength),
        ])?.cropped(to: extent)

    case .echo:
      // Six fixed clone slots (kernel signature is fixed);
      // copies past echoCount get zero weight in the kernel.
      // Clone alpha is the translated matte only — silhouette
      // colour is constant, so no foreground colour (and no old
      // room) ever enters a clone.
      var arguments: [Any] = [fg, alpha]
      for copy in 1...6 {
        arguments.append(
          translated(
            alpha,
            dx: config.echoDX * CGFloat(copy),
            dy: config.echoDY * CGFloat(copy),
            extent: extent))
      }
      arguments.append(config.primary)
      arguments.append(NSNumber(value: Float(config.echoCount)))
      arguments.append(NSNumber(value: config.echoDecay))
      arguments.append(NSNumber(value: config.echoOpacity))
      return PosterStencilKernels.echo?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: arguments)?.cropped(to: extent)

    case .hearts, .chalkOutline, .freezeGhost, .scribble, .doodle,
      .rgbOutline, .dottedContour, .flameOutline, .electricOutline,
      .sparkleTrail, .outlinePulse, .silhouetteFlash:
      return outlineSubject(
        fg: fg, alpha: alpha, config: config, slot: slot,
        timeSeconds: timeSeconds, bpm: bpm,
        beatOffsetSeconds: beatOffsetSeconds, extent: extent)

    case .tornPaper, .stickerPeel, .chalkSketch, .inkSplash,
      .halftoneDissolve, .neonTrace, .mirrorShard, .sprayStencil,
      .echoStepPrint, .outlineFlash:
      return artisticSubject(
        fg: fg, alpha: alpha, config: config, slot: slot,
        timeSeconds: timeSeconds, bpm: bpm,
        beatOffsetSeconds: beatOffsetSeconds, extent: extent)

    case .silhouette, .stencil, .duotone, .posterize,
      .recursiveInset, .insetClone, .twinClone, .tripleClone,
      .mirrorClone, .filmStrip, .photoPolaroid, .photoStamp,
      .photoStack:
      // Ramp modes stage via stagedRamp, inset/clone/print
      // modes via stagedInset/stagedClone/stagedPrint (all
      // need the plate); never reached here.
      return nil
    }
  }

  /// Outline decor modes (2026-12-26): filmed person + contour
  /// decoration over the (usually exact-original) plate. Builds
  /// the shared contour inputs — dilated-matte band outside the
  /// matte (sticker/neon-filmed construction), blurred-matte
  /// proximity and band glow where the mode needs them, offset
  /// bands/ghost for rgb-outline/freeze-ghost, a wide band for
  /// outline-pulse — then ONE kernel: destCoord `outlineDecor`
  /// for hash/SDF modes, point `outlinePoint` for the rest.
  /// Every purpose is mode+slot keyed and used once per graph.
  /// Filmed colour is only ever multiplied by the centred matte
  /// (ghost colour by its own translated matte), so no old-room
  /// colour leaks; decor colour is constant/hash-mixed.
  private func outlineSubject(
    fg: CIImage, alpha: CIImage, config: PersonRenderResolved,
    slot: Int, timeSeconds: Double, bpm: Double?,
    beatOffsetSeconds: Double, extent: CGRect
  ) -> CIImage? {
    let mode = config.mode
    let scale = config.scale
    // Designed ring width when the payload width is absent/tiny
    // (generic JS defaults); a real user width (>= 2px @1080w)
    // is respected, capped so decor never swallows the subject.
    let designedPx: Double
    switch mode {
    case .chalkOutline, .electricOutline, .freezeGhost: designedPx = 5
    case .dottedContour, .rgbOutline: designedPx = 7
    case .flameOutline: designedPx = 8
    case .scribble: designedPx = 9
    default: designedPx = 6
    }
    let widthPx = config.outlinePx >= 2 * scale
      ? min(config.outlinePx, 28 * scale)
      : designedPx * scale
    guard
      let dilated = morphology(
        purpose: "outlineDilate|\(slot)", alpha, radius: widthPx,
        dilate: true, extent: extent),
      let band = PosterStencilKernels.band?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: [dilated, alpha])?.cropped(to: extent)
    else { return nil }

    // Deterministic animation clock: composition seconds only,
    // clamped finite. Beat phase mirrors the poster beat pulse
    // (exp decay from the beat); without bpm, pulse is a 1.5 Hz
    // raised sine and flash a 0.8 s period.
    let time = timeSeconds.isFinite ? max(0, timeSeconds) : 0
    let validBpm = (bpm?.isFinite == true && (bpm ?? 0) > 20
      && (bpm ?? 0) < 300) ? bpm : nil
    let pulse: Float
    let flash: Float
    if let validBpm {
      let beats = (time - beatOffsetSeconds) * validBpm / 60
      let phase = beats - floor(beats)
      pulse = Float(exp(-4 * phase))
      flash = phase < 0.22
        ? Float(pow(sin(.pi * phase / 0.22), 1.5)) : 0
    } else {
      pulse = Float(pow(0.5 + 0.5 * sin(time * 2 * .pi * 1.5), 2))
      let phase = (time / 0.8).truncatingRemainder(dividingBy: 1)
      flash = phase < 0.22
        ? Float(pow(sin(.pi * phase / 0.22), 1.5)) : 0
    }

    switch mode {
    case .hearts, .chalkOutline, .scribble, .doodle,
      .dottedContour, .flameOutline, .electricOutline,
      .sparkleTrail:
      let cellPx: Double
      switch mode {
      case .hearts: cellPx = 56 * scale
      case .doodle: cellPx = 64 * scale
      case .sparkleTrail: cellPx = 44 * scale
      case .dottedContour: cellPx = max(14 * scale, widthPx * 2.4)
      case .chalkOutline: cellPx = 7 * scale
      case .scribble: cellPx = 10 * scale
      case .flameOutline: cellPx = 26 * scale
      default: cellPx = 30 * scale // electric
      }
      guard
        let proximity = blur(
          purpose: "outlineProximityBlur|\(slot)", alpha,
          sigma: max(cellPx * 0.5, widthPx * 1.6), extent: extent),
        let glow = blur(
          purpose: "outlineGlowBlur|\(slot)", band,
          sigma: max(3 * scale, widthPx * 1.4), extent: extent)
      else { return nil }
      let pad = CGFloat(max(cellPx, widthPx * 3))
      return PosterStencilKernels.outlineDecor?.apply(
        extent: extent,
        roiCallback: { _, rect in rect.insetBy(dx: -pad, dy: -pad) },
        arguments: [
          CISampler(image: fg),
          CISampler(image: alpha),
          CISampler(image: band),
          CISampler(image: proximity),
          CISampler(image: glow),
          config.primary,
          config.highlight,
          NSNumber(value: mode.rawValue),
          NSNumber(value: Float(time)),
          NSNumber(value: Float(cellPx)),
          NSNumber(value: config.seed),
          CIVector(x: extent.origin.x, y: extent.origin.y),
        ])?.cropped(to: extent)

    case .freezeGhost, .rgbOutline, .outlinePulse,
      .silhouetteFlash:
      // Offset inputs; unused slots repeat `band` (same graph
      // node sampled again — the kernel ignores them per mode).
      var ghostFg = fg
      var ghostAlpha = alpha
      var ghostBand = band
      var bandR = band
      var bandB = band
      var wideBand = band
      if mode == .freezeGhost {
        // Trailing ghost step: echo step x1.6 when sent, else a
        // designed up-left trail. No matte history reaches this
        // stage, so the ghost is the current frame/matte offset
        // (audit-sanctioned fallback), desaturated in-kernel.
        var dx = config.echoDX * 1.6
        var dy = config.echoDY * 1.6
        if abs(dx) < 4 && abs(dy) < 4 {
          dx = CGFloat(-30 * scale)
          dy = CGFloat(20 * scale)
        }
        ghostFg = translated(fg, dx: dx, dy: dy, extent: extent)
        ghostAlpha = translated(alpha, dx: dx, dy: dy, extent: extent)
        ghostBand = translated(band, dx: dx, dy: dy, extent: extent)
      } else if mode == .rgbOutline {
        let dx = abs(config.splitDX) < 2 && abs(config.splitDY) < 2
          ? CGFloat(10 * scale) : config.splitDX
        let dy = abs(config.splitDX) < 2 && abs(config.splitDY) < 2
          ? CGFloat(0) : config.splitDY
        bandR = translated(band, dx: dx, dy: dy, extent: extent)
        bandB = translated(band, dx: -dx, dy: -dy, extent: extent)
      } else if mode == .outlinePulse {
        guard
          let dilatedWide = morphology(
            purpose: "outlineDilateWide|\(slot)", alpha,
            radius: widthPx * 2.4 + 4 * scale, dilate: true,
            extent: extent),
          let bandWide = PosterStencilKernels.band?.apply(
            extent: extent,
            roiCallback: { _, rect in rect },
            arguments: [dilatedWide, alpha])?.cropped(to: extent)
        else { return nil }
        wideBand = bandWide
      }
      guard
        let glow = blur(
          purpose: "outlinePointGlowBlur|\(slot)",
          mode == .outlinePulse ? wideBand : band,
          sigma: max(3 * scale, widthPx * 1.6), extent: extent)
      else { return nil }
      return PosterStencilKernels.outlinePoint?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: [
          fg, alpha, band, glow, ghostFg, ghostAlpha, ghostBand,
          bandR, bandB, wideBand, config.primary, config.highlight,
          NSNumber(value: mode.rawValue),
          NSNumber(value: pulse),
          NSNumber(value: flash),
        ])?.cropped(to: extent)

    default:
      return nil
    }
  }

  // MARK: Standalone artistic modes (2026-12-26)

  /// Solid colour frame in canvas space (paper / ink / ring
  /// subjects for the premultiply + splatter kernels).
  private func solidFrame(_ color: CIVector, extent: CGRect) -> CIImage {
    CIImage(
      color: CIColor(red: color.x, green: color.y, blue: color.z)
    ).cropped(to: extent)
  }

  /// Solid colour through a grayscale alpha image (rgb = alpha,
  /// the matte convention), premultiplied over transparency.
  private func solidLayer(
    color: CIVector, alpha: CIImage, opacity: Float, extent: CGRect
  ) -> CIImage? {
    PosterStencilKernels.premultiply?.apply(
      extent: extent,
      roiCallback: { _, rect in rect },
      arguments: [
        solidFrame(color, extent: extent), alpha,
        NSNumber(value: opacity),
      ])?.cropped(to: extent)
  }

  /// Filmed person through the matte, premultiplied.
  private func filmedLayer(
    fg: CIImage, alpha: CIImage, extent: CGRect
  ) -> CIImage? {
    PosterStencilKernels.premultiply?.apply(
      extent: extent,
      roiCallback: { _, rect in rect },
      arguments: [fg, alpha, NSNumber(value: Float(1))])?
      .cropped(to: extent)
  }

  /// Matte edge band (dilated minus matte) as grayscale.
  private func bandLayer(
    dilated: CIImage, alpha: CIImage, extent: CGRect
  ) -> CIImage? {
    PosterStencilKernels.band?.apply(
      extent: extent,
      roiCallback: { _, rect in rect },
      arguments: [dilated, alpha])?.cropped(to: extent)
  }

  /// Splatter-kernel layer: subject colour with a hash-dissolved
  /// edge + droplets, driven by a blurred-alpha proximity image.
  /// Reused for the torn-paper cut-out and the ink burst, where
  /// the "subject" is a solid paper/ink frame and the alpha is a
  /// dilated matte — the dissolve then eats the paper/ink edge.
  private func splatterLayer(
    subject: CIImage, alpha: CIImage, prox: CIImage, ink: CIVector,
    cellPx: Float, amount: Float, config: PersonRenderResolved,
    extent: CGRect
  ) -> CIImage? {
    PosterStencilKernels.splatter?.apply(
      extent: extent,
      roiCallback: { _, rect in rect },
      arguments: [
        CISampler(image: subject),
        CISampler(image: alpha),
        CISampler(image: prox),
        ink,
        NSNumber(value: cellPx),
        NSNumber(value: amount),
        NSNumber(value: config.seed),
        CIVector(x: extent.origin.x, y: extent.origin.y),
      ])?.cropped(to: extent)
  }

  /// Standalone artistic subject modes: ONE premultiplied layer
  /// over transparency (caller composites over the plate /
  /// scales opacity), like the expansion modes. Alias fields
  /// per the header; every radius/loop is bounded and any
  /// essential kernel/filter failure returns nil so the caller
  /// renders the original masked composite. Filmed colour is
  /// only ever multiplied by the matte at the position it was
  /// sampled (mirror-shard gates each facet by its own offset
  /// matte); paper/ink/ring colours are synthesised constants.
  private func artisticSubject(
    fg: CIImage, alpha: CIImage, config: PersonRenderResolved,
    slot: Int, timeSeconds: Double, bpm: Double?,
    beatOffsetSeconds: Double, extent: CGRect
  ) -> CIImage? {
    let scale = config.scale
    let intensity = Double(config.splatterAmount)
    let feature = config.featureScale
    // Repeat/shadow opacity alias; absent (legacy payloads)
    // reads as the designed mid value, never invisible.
    let aux: Float = config.echoOpacity >= 0
      ? min(1, config.echoOpacity) : 0.45
    let origin = CIVector(x: extent.origin.x, y: extent.origin.y)
    let tone = CIVector(
      x: CGFloat(config.threshold), y: CGFloat(config.contrast),
      z: CGFloat(config.levels), w: CGFloat(config.softness))

    switch config.mode {
    case .tornPaper:
      // Paper cut-out: matte dilated by a paper margin, its
      // edge torn by the splatter hash dissolve (+ paper
      // flecks), lifted shadow offset along the echo direction
      // (capped so a stale echo offset cannot detach it),
      // filmed person on top.
      let margin = min(
        64 * scale,
        max(config.outlinePx, 20 * scale) * (0.7 + 0.6 * intensity))
      let shadowCap = CGFloat(48 * scale)
      guard
        let dilated = morphology(
          purpose: "art|\(slot)|dilate", alpha, radius: margin,
          dilate: true, extent: extent),
        let prox = blur(
          purpose: "art|\(slot)|prox", dilated,
          sigma: max(4, margin * 0.55), extent: extent),
        let shadowBlur = blur(
          purpose: "art|\(slot)|shadow",
          translated(
            dilated,
            dx: min(shadowCap, max(-shadowCap, config.echoDX)),
            dy: min(shadowCap, max(-shadowCap, config.echoDY)),
            extent: extent),
          sigma: max(3, 10 * scale), extent: extent),
        let shadow = solidLayer(
          color: config.shadow, alpha: shadowBlur, opacity: aux,
          extent: extent),
        let paper = splatterLayer(
          subject: solidFrame(config.primary, extent: extent),
          alpha: dilated, prox: prox, ink: config.primary,
          cellPx: Float(18 * scale * feature),
          amount: config.splatterAmount, config: config,
          extent: extent),
        let person = filmedLayer(fg: fg, alpha: alpha, extent: extent)
      else { return nil }
      return person.composited(over: paper.composited(over: shadow))
        .cropped(to: extent)

    case .stickerPeel:
      // Die-cut sticker (sticker kernel: ring + shadow + filmed
      // person) with a peel flap over the matte edge in the
      // echo-offset corner sector: shaded underside, bright
      // fold crease, lifted tip past the ring, cast shadow on
      // the person just inside the fold (peelFlap kernel).
      let width = config.outlinePx >= 2 * scale
        ? min(config.outlinePx, 32 * scale) : 16 * scale
      guard
        let dilated = morphology(
          purpose: "art|\(slot)|dilate", alpha, radius: width,
          dilate: true, extent: extent),
        let band = bandLayer(
          dilated: dilated, alpha: alpha, extent: extent),
        let prox = blur(
          purpose: "art|\(slot)|prox", alpha,
          sigma: max(4, width * 1.1), extent: extent),
        let shadow = blur(
          purpose: "art|\(slot)|shadow",
          translated(
            dilated, dx: 0, dy: CGFloat(-width * 0.5), extent: extent),
          sigma: max(2, width * 0.7), extent: extent),
        let base = PosterStencilKernels.sticker?.apply(
          extent: extent,
          roiCallback: { _, rect in rect },
          arguments: [
            fg, alpha, dilated, shadow, config.primary,
            NSNumber(value: aux),
          ])?.cropped(to: extent)
      else { return nil }
      let center = matteCentroid(alpha: alpha, extent: extent)
        ?? CGPoint(x: extent.midX, y: extent.midY)
      var dirX = Double(config.echoDX)
      var dirY = Double(config.echoDY)
      let dirLen = (dirX * dirX + dirY * dirY).squareRoot()
      if dirLen < 4 {
        // Designed corner: up-right on screen (CI y up).
        dirX = 0.7
        dirY = 0.7
      } else {
        dirX /= dirLen
        dirY /= dirLen
      }
      guard
        let flap = PosterStencilKernels.peelFlap?.apply(
          extent: extent,
          roiCallback: { _, rect in rect },
          arguments: [
            CISampler(image: alpha),
            CISampler(image: band),
            CISampler(image: prox),
            config.primary,
            config.shadow,
            CIVector(
              x: center.x - extent.origin.x,
              y: center.y - extent.origin.y),
            CIVector(x: CGFloat(dirX), y: CGFloat(dirY)),
            NSNumber(value: aux),
            origin,
          ])?.cropped(to: extent)
      else { return nil }
      return flap.composited(over: base).cropped(to: extent)

    case .chalkSketch, .sprayStencil:
      // Tone-sketch kernel: chalk = duotone ramp + hatch/grain
      // + grain-broken chalk contour; spray = stencil ramp +
      // overspray speckle outside the edge + grain inside.
      let designed = config.mode == .chalkSketch ? 5.0 : 3.0
      let width = config.outlinePx >= 2 * scale
        ? min(config.outlinePx, 28 * scale) : designed * scale
      guard
        let dilated = morphology(
          purpose: "art|\(slot)|dilate", alpha, radius: width,
          dilate: true, extent: extent),
        let band = bandLayer(
          dilated: dilated, alpha: alpha, extent: extent),
        let prox = blur(
          purpose: "art|\(slot)|prox", alpha,
          sigma: config.mode == .sprayStencil
            ? max(6, 26 * scale * feature)
            : max(4, width * 1.6),
          extent: extent)
      else { return nil }
      let cellPx = Float(
        (config.mode == .chalkSketch ? 11 : 7) * scale * feature)
      return PosterStencilKernels.toneSketch?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: [
          CISampler(image: fg),
          CISampler(image: alpha),
          CISampler(image: band),
          CISampler(image: prox),
          config.primary,
          config.shadow,
          config.highlight,
          NSNumber(value: config.mode.rawValue),
          NSNumber(value: cellPx),
          NSNumber(value: config.splatterAmount),
          origin,
          tone,
          NSNumber(value: config.invert),
        ])?.cropped(to: extent)

    case .inkSplash:
      // Ink burst behind the filmed person: up to 3 splatter-
      // dissolved ink layers on wide dilations (echoCount
      // repeats, capped), each smaller/fainter/offset, plus an
      // ink ring over the person's edge so the splash bites
      // into the silhouette instead of only haloing it.
      let layers = min(3, max(1, config.echoCount))
      let offsets: [(Double, Double)] = [(0, 0), (14, -10), (-16, 8)]
      var bursts: CIImage?
      for index in 0..<layers {
        let step = Double(index)
        let radius = min(
          96 * scale,
          (30 + 26 * intensity) * scale * (1 - 0.22 * step))
        guard
          let dilated = morphology(
            purpose: "art|\(slot)|inkDilate\(index)", alpha,
            radius: radius, dilate: true, extent: extent),
          let prox = blur(
            purpose: "art|\(slot)|inkProx\(index)", dilated,
            sigma: max(5, radius * 0.5), extent: extent),
          var burst = splatterLayer(
            subject: solidFrame(config.primary, extent: extent),
            alpha: dilated, prox: prox, ink: config.primary,
            cellPx: Float((30 - 6 * step) * scale * feature),
            amount: config.splatterAmount, config: config,
            extent: extent)
        else { return nil }
        burst = translated(
          burst,
          dx: CGFloat(offsets[index].0 * scale),
          dy: CGFloat(offsets[index].1 * scale),
          extent: extent)
        if index > 0 {
          guard
            let faded = PosterStencilKernels.scaleOpacity?.apply(
              extent: extent,
              roiCallback: { _, rect in rect },
              arguments: [
                burst,
                NSNumber(value: aux * Float(1 - 0.25 * step)),
              ])?.cropped(to: extent)
          else { return nil }
          burst = faded
        }
        bursts = bursts.map {
          burst.composited(over: $0).cropped(to: extent)
        } ?? burst
      }
      guard let bursts,
        let person = filmedLayer(fg: fg, alpha: alpha, extent: extent)
      else { return nil }
      var result = person.composited(over: bursts).cropped(to: extent)
      // Edge ring is garnish: its failure drops the ring only.
      if let dilated = morphology(
          purpose: "art|\(slot)|inkRing", alpha,
          radius: max(3, config.outlinePx), dilate: true,
          extent: extent),
        let band = bandLayer(
          dilated: dilated, alpha: alpha, extent: extent),
        let ring = solidLayer(
          color: config.primary, alpha: band, opacity: 0.85,
          extent: extent)
      {
        result = ring.composited(over: result).cropped(to: extent)
      }
      return result

    case .halftoneDissolve, .mirrorShard:
      // Dissolve/shard kernel: halftone dots on paper inside
      // the matte dissolving into scattered dots outside it,
      // or hash-offset mirror facets with bright facet edges.
      let proxSigma = config.mode == .halftoneDissolve
        ? max(4, Double(config.halftoneCellPx) * 1.1)
        : max(4, 18 * scale)
      guard
        let prox = blur(
          purpose: "art|\(slot)|prox", alpha, sigma: proxSigma,
          extent: extent)
      else { return nil }
      let cellPx = config.mode == .halftoneDissolve
        ? config.halftoneCellPx
        : Float(96 * scale * feature)
      let angleRad = config.angleDeg * .pi / 180
      let misc = CIVector(
        x: CGFloat(config.mode == .halftoneDissolve
          ? Double(config.halftoneCos) : cos(angleRad)),
        y: CGFloat(config.mode == .halftoneDissolve
          ? Double(config.halftoneSin) : sin(angleRad)),
        z: config.splitDX, w: config.splitDY)
      let pad = CGFloat(cellPx) * 1.5
      return PosterStencilKernels.dissolveShard?.apply(
        extent: extent,
        roiCallback: { _, rect in rect.insetBy(dx: -pad, dy: -pad) },
        arguments: [
          CISampler(image: fg),
          CISampler(image: alpha),
          CISampler(image: prox),
          config.primary,
          config.highlight,
          config.shadow,
          NSNumber(value: config.mode.rawValue),
          NSNumber(value: cellPx),
          NSNumber(value: config.splatterAmount),
          origin,
          misc,
          tone,
          NSNumber(value: config.invert),
          NSNumber(value: aux),
        ])?.cropped(to: extent)

    case .neonTrace:
      // Bright contour ring + up to 6 fading trail rings
      // stepped along the echo direction + glow under both,
      // filmed person inside (neonTrace kernel).
      let width = config.outlinePx >= 2 * scale
        ? min(config.outlinePx, 24 * scale) : 5 * scale
      guard
        let dilated = morphology(
          purpose: "art|\(slot)|dilate", alpha, radius: width,
          dilate: true, extent: extent),
        let band = bandLayer(
          dilated: dilated, alpha: alpha, extent: extent),
        let glow = blur(
          purpose: "art|\(slot)|glow", band,
          sigma: config.glowSigmaPx > 0.5
            ? config.glowSigmaPx : max(3, width * 1.6),
          extent: extent)
      else { return nil }
      var arguments: [Any] = [fg, alpha, band, glow]
      for copy in 1...6 {
        arguments.append(
          translated(
            band,
            dx: config.echoDX * CGFloat(copy),
            dy: config.echoDY * CGFloat(copy),
            extent: extent))
      }
      arguments.append(config.primary)
      arguments.append(config.highlight)
      arguments.append(
        NSNumber(value: Float(min(6, max(1, config.echoCount)))))
      arguments.append(NSNumber(value: aux))
      arguments.append(NSNumber(value: config.glowStrength))
      return PosterStencilKernels.neonTrace?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: arguments)?.cropped(to: extent)

    case .echoStepPrint:
      // Stepped poster print: posterized person (subject
      // kernel ramp) over solid print echoes stepped along
      // the echo direction (echo kernel, exact opacity).
      guard
        let subject = PosterStencilKernels.subject?.apply(
          extent: extent,
          roiCallback: { _, rect in rect },
          arguments: [
            fg,
            NSNumber(
              value: PersonRenderResolved.Mode.posterize.rawValue),
            config.shadow,
            config.highlight,
            config.mid,
            NSNumber(value: config.threshold),
            NSNumber(value: config.contrast),
            NSNumber(value: config.levels),
            NSNumber(value: config.softness),
            NSNumber(value: config.invert),
          ])?.cropped(to: extent)
      else { return nil }
      var arguments: [Any] = [subject, alpha]
      for copy in 1...6 {
        arguments.append(
          translated(
            alpha,
            dx: config.echoDX * CGFloat(copy),
            dy: config.echoDY * CGFloat(copy),
            extent: extent))
      }
      arguments.append(config.primary)
      arguments.append(NSNumber(value: Float(config.echoCount)))
      arguments.append(NSNumber(value: config.echoDecay))
      arguments.append(NSNumber(value: config.echoOpacity))
      return PosterStencilKernels.echo?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: arguments)?.cropped(to: extent)

    case .outlineFlash:
      // Filmed person (fill untouched) + outline ring that
      // expands narrow -> wide and flashes white-hot on the
      // beat when bpm is sent, else a 0.8 s time period —
      // same phase math as silhouette-flash, ring only.
      let width = config.outlinePx >= 2 * scale
        ? min(config.outlinePx, 28 * scale) : 8 * scale
      guard
        let dilated = morphology(
          purpose: "art|\(slot)|dilate", alpha, radius: width,
          dilate: true, extent: extent),
        let band = bandLayer(
          dilated: dilated, alpha: alpha, extent: extent),
        let dilatedWide = morphology(
          purpose: "art|\(slot)|dilateWide", alpha,
          radius: width * 2.4 + 4 * scale, dilate: true,
          extent: extent),
        let wideBand = bandLayer(
          dilated: dilatedWide, alpha: alpha, extent: extent),
        let glow = blur(
          purpose: "art|\(slot)|glow", wideBand,
          sigma: config.glowSigmaPx > 0.5
            ? config.glowSigmaPx : max(3, width * 1.6),
          extent: extent)
      else { return nil }
      let time = timeSeconds.isFinite ? max(0, timeSeconds) : 0
      let phase: Double
      if let bpm, bpm.isFinite, bpm > 20, bpm < 300 {
        let beats = (time - beatOffsetSeconds) * bpm / 60
        phase = beats - floor(beats)
      } else {
        phase = (time / 0.8).truncatingRemainder(dividingBy: 1)
      }
      let flash: Float = phase < 0.22
        ? Float(pow(sin(.pi * phase / 0.22), 1.5)) : 0
      return PosterStencilKernels.outlineFlash?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: [
          fg, alpha, band, wideBand, glow, config.primary,
          config.highlight, NSNumber(value: flash),
          NSNumber(value: aux),
          NSNumber(value: config.glowStrength),
        ])?.cropped(to: extent)

    default:
      return nil
    }
  }

  /// Print modes (photo-polaroid / photo-stamp / photo-stack /
  /// film-strip): base = person as filmed over the plate, then
  /// framed print(s) / a film strip of that finished frame
  /// composited over it — the inset construction, so the
  /// foreground is the opaque finished frame (prints contain
  /// plate pixels). splatterAmount = print/strip scale as a
  /// fraction of frame width, outlineWidth = frame width,
  /// glow pair = print shadow, echoCount = stack prints (cap
  /// 4) / film cells (cap 6), echoOffset = print centre
  /// offset / stack fan step, splitAngle = print tilt degrees
  /// (positive = clockwise on screen). Geometry is a pure
  /// function of config + extent: preview = export.
  private func stagedPrint(
    fg: CIImage, alpha: CIImage, bg: CIImage,
    config: PersonRenderResolved, slot: Int, extent: CGRect
  ) -> Staged? {
    guard
      let base = PosterStencilKernels.blend?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: [fg, alpha, bg, NSNumber(value: config.opacity)]
      )?.cropped(to: extent)
    else { return nil }

    let scale = config.scale
    let designedFraction: Double
    switch config.mode {
    case .photoPolaroid: designedFraction = 0.62
    case .photoStamp: designedFraction = 0.5
    case .photoStack: designedFraction = 0.58
    default: designedFraction = 0.5
    }
    let fraction = (0.2...0.9).contains(Double(config.splatterAmount))
      ? Double(config.splatterAmount) : designedFraction
    let framePx = CGFloat(
      config.outlinePx >= 2 * scale
        ? min(config.outlinePx, 32 * scale) : 14 * scale)
    let frameColor = CIColor(
      red: config.primary.x, green: config.primary.y,
      blue: config.primary.z)
    // Glow alias = soft drop shadow strength multiplier.
    let shadowMul = Float(
      min(1, max(0.25, Double(config.glowStrength) + 0.3)))
    // Centre offset (echo alias), capped inside the frame.
    let centerDX = min(
      extent.width * 0.15, max(-extent.width * 0.15, config.echoDX))
    let centerDY = min(
      extent.height * 0.15, max(-extent.height * 0.15, config.echoDY))
    let homeCenter = CGPoint(
      x: extent.midX + centerDX, y: extent.midY + centerDY)

    var result = base
    switch config.mode {
    case .filmStrip:
      result = filmStripLayer(
        base: base, center: homeCenter, fraction: fraction,
        config: config, slot: slot, shadowMul: shadowMul,
        extent: extent
      ).composited(over: result).cropped(to: extent)

    case .photoPolaroid, .photoStamp, .photoStack:
      let prints = config.mode == .photoStack
        ? min(4, max(1, config.echoCount)) : 1
      // Farthest print first so the top print (index 0) lands
      // last; each deeper print fans along the echo step,
      // tilts further and shrinks slightly.
      for index in stride(from: prints - 1, through: 0, by: -1) {
        let step = Double(index)
        var outerW = CGFloat(fraction) * extent.width
          * CGFloat(1 - 0.03 * step)
        var frame = framePx
        var bottom: CGFloat
        var imageH: CGFloat
        switch config.mode {
        case .photoPolaroid:
          imageH = outerW * 0.94
          bottom = frame * 3.4
        case .photoStamp:
          imageH = outerW * 1.22 - frame * 2
          bottom = frame
        default: // photo-stack: classic photo print
          imageH = outerW * 0.9
          bottom = frame * 2.2
        }
        var outerH = imageH + frame + bottom
        let maxH = extent.height * 0.92
        if outerH > maxH {
          let k = maxH / outerH
          outerW *= k
          imageH *= k
          frame *= k
          bottom *= k
          outerH = maxH
        }
        let fanCapX = extent.width * 0.12
        let fanCapY = extent.height * 0.12
        let center = CGPoint(
          x: homeCenter.x + min(
            fanCapX,
            max(-fanCapX, config.echoDX * CGFloat(index))),
          y: homeCenter.y + min(
            fanCapY,
            max(-fanCapY, config.echoDY * CGFloat(index))))
        let print = printLayer(
          base: base, center: center,
          outer: CGSize(width: outerW, height: outerH),
          framePx: frame, bottomPx: bottom,
          frameColor: frameColor,
          tiltDeg: config.angleDeg + step * 5,
          perforate: config.mode == .photoStamp,
          shadowMul: shadowMul,
          purpose: "print|\(slot)|\(index)",
          config: config, extent: extent)
        result = print.composited(over: result).cropped(to: extent)
      }

    default:
      return nil
    }
    let composited = result.cropped(to: extent)
    return Staged(foreground: composited, composited: composited)
  }

  /// Source frame cover-cropped into a rect (uniform scale
  /// about the frame centre, centre crop) — print/strip cells
  /// keep the frame aspect without letterboxing.
  private func coverImage(
    _ source: CIImage, into rect: CGRect, extent: CGRect
  ) -> CIImage {
    guard rect.width > 1, rect.height > 1,
      extent.width > 1, extent.height > 1
    else { return CIImage(color: .clear).cropped(to: extent) }
    let s = max(rect.width / extent.width, rect.height / extent.height)
    let transform = CGAffineTransform(
      translationX: -extent.midX, y: -extent.midY)
      .concatenating(CGAffineTransform(scaleX: s, y: s))
      .concatenating(CGAffineTransform(
        translationX: rect.midX, y: rect.midY))
    return source.transformed(by: transform).cropped(to: rect)
  }

  /// One framed print over transparency: soft shadow, frame
  /// rect, cover-cropped frame image inside it (bottom frame
  /// thicker for polaroid/stack), optional perforated stamp
  /// edge, whole print tilted about its centre. Degenerate
  /// geometry drops the print (clear layer), never the frame.
  private func printLayer(
    base: CIImage, center: CGPoint, outer: CGSize,
    framePx: CGFloat, bottomPx: CGFloat, frameColor: CIColor,
    tiltDeg: Double, perforate: Bool, shadowMul: Float,
    purpose: String, config: PersonRenderResolved, extent: CGRect
  ) -> CIImage {
    let clear = CIImage(color: .clear).cropped(to: extent)
    guard outer.width.isFinite, outer.height.isFinite,
      outer.width >= 40, outer.height >= 40,
      center.x.isFinite, center.y.isFinite,
      framePx.isFinite, framePx >= 0, framePx <= 128,
      bottomPx.isFinite, bottomPx >= 0, bottomPx <= 256
    else { return clear }
    let outerRect = CGRect(
      x: center.x - outer.width / 2, y: center.y - outer.height / 2,
      width: outer.width, height: outer.height)
    // CI y up: the thick foot is the LOW-y frame band.
    let imageRect = CGRect(
      x: outerRect.minX + framePx,
      y: outerRect.minY + bottomPx,
      width: outerRect.width - framePx * 2,
      height: outerRect.height - framePx - bottomPx)
    guard imageRect.width >= 20, imageRect.height >= 20
    else { return clear }

    let scale = config.scale
    let shadowRect = outerRect.offsetBy(
      dx: CGFloat(8 * scale), dy: CGFloat(-10 * scale))
    let shadowBase = CIImage(
      color: CIColor(red: 0, green: 0, blue: 0, alpha: 0.35))
      .cropped(to: shadowRect)
      .composited(over: clear)
      .cropped(to: extent)
    var layer = blur(
      purpose: "\(purpose)|shadow", shadowBase,
      sigma: Double(max(3, framePx * 0.7)), extent: extent)
      ?? shadowBase
    if shadowMul < 0.999,
      let faded = PosterStencilKernels.scaleOpacity?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: [layer, NSNumber(value: shadowMul)])
    {
      layer = faded.cropped(to: extent)
    }
    layer = CIImage(color: frameColor).cropped(to: outerRect)
      .composited(over: layer)
    layer = coverImage(base, into: imageRect, extent: extent)
      .composited(over: layer)
      .cropped(to: extent)
    if perforate {
      // Perforation failure drops the holes only, never the
      // print. Rect is in destCoord-origin space for the
      // kernel; pitch scales with the texture alias.
      let pitch = CGFloat(20 * scale * config.featureScale)
      if let punched = PosterStencilKernels.perforate?.apply(
          extent: extent,
          roiCallback: { _, rect in rect },
          arguments: [
            layer,
            CIVector(
              x: outerRect.minX - extent.origin.x,
              y: outerRect.minY - extent.origin.y,
              z: outerRect.width, w: outerRect.height),
            NSNumber(value: Float(pitch)),
            NSNumber(value: Float(pitch * 0.32)),
            CIVector(x: extent.origin.x, y: extent.origin.y),
          ])?.cropped(to: extent)
      {
        layer = punched
      }
    }
    let tilt = tiltDeg.isFinite
      ? min(45, max(-45, tiltDeg)) : 0
    if abs(tilt) > 0.01 {
      // Positive tilt = clockwise on screen; CI rotation is
      // counter-clockwise in y-up coords, hence the negation.
      let transform = CGAffineTransform(
        translationX: -center.x, y: -center.y)
        .concatenating(CGAffineTransform(
          rotationAngle: CGFloat(-tilt * .pi / 180)))
        .concatenating(CGAffineTransform(
          translationX: center.x, y: center.y))
      layer = layer.transformed(by: transform).cropped(to: extent)
    }
    return layer.cropped(to: extent)
  }

  /// Film strip over transparency: dark strip (primary),
  /// sprocket holes (highlight) down both margins, the
  /// finished frame repeated into echoCount cells (2...6)
  /// with thin highlight cell borders, soft shadow, optional
  /// tilt. Bounded rect loops (<= 6 cells, <= 36 sprockets).
  private func filmStripLayer(
    base: CIImage, center: CGPoint, fraction: Double,
    config: PersonRenderResolved, slot: Int, shadowMul: Float,
    extent: CGRect
  ) -> CIImage {
    let clear = CIImage(color: .clear).cropped(to: extent)
    let scale = config.scale
    let stripW = min(
      extent.width * 0.8,
      max(extent.width * 0.3, CGFloat(fraction) * extent.width))
    let stripH = extent.height * 0.94
    guard stripW >= 60, stripH >= 80,
      center.x.isFinite, center.y.isFinite
    else { return clear }
    let stripRect = CGRect(
      x: center.x - stripW / 2, y: center.y - stripH / 2,
      width: stripW, height: stripH)
    let margin = max(CGFloat(18 * scale), stripW * 0.09)
    let cells = min(6, max(2, config.echoCount))
    let cellH = stripH / CGFloat(cells)
    let gap = CGFloat(6 * scale)
    let stripColor = CIColor(
      red: config.primary.x, green: config.primary.y,
      blue: config.primary.z)
    let holeColor = CIColor(
      red: config.highlight.x, green: config.highlight.y,
      blue: config.highlight.z)

    let shadowRect = stripRect.offsetBy(
      dx: CGFloat(8 * scale), dy: CGFloat(-10 * scale))
    let shadowBase = CIImage(
      color: CIColor(red: 0, green: 0, blue: 0, alpha: 0.35))
      .cropped(to: shadowRect)
      .composited(over: clear)
      .cropped(to: extent)
    var layer = blur(
      purpose: "film|\(slot)|shadow", shadowBase,
      sigma: Double(max(3, 10 * scale)), extent: extent)
      ?? shadowBase
    if shadowMul < 0.999,
      let faded = PosterStencilKernels.scaleOpacity?.apply(
        extent: extent,
        roiCallback: { _, rect in rect },
        arguments: [layer, NSNumber(value: shadowMul)])
    {
      layer = faded.cropped(to: extent)
    }
    layer = CIImage(color: stripColor).cropped(to: stripRect)
      .composited(over: layer)
    // Sprocket holes: 3 per cell down each margin.
    let holeW = margin * 0.45
    let holeH = cellH / 3 * 0.42
    for row in 0..<(cells * 3) {
      let holeY = stripRect.minY
        + (CGFloat(row) + 0.5) * (stripH / CGFloat(cells * 3))
        - holeH / 2
      for side in 0..<2 {
        let holeX = side == 0
          ? stripRect.minX + (margin - holeW) / 2
          : stripRect.maxX - margin + (margin - holeW) / 2
        layer = CIImage(color: holeColor)
          .cropped(
            to: CGRect(
              x: holeX, y: holeY, width: holeW, height: holeH))
          .composited(over: layer)
      }
    }
    // Frame cells, bottom cell first (paint order irrelevant,
    // cells never overlap).
    for cell in 0..<cells {
      let cellRect = CGRect(
        x: stripRect.minX + margin,
        y: stripRect.minY + CGFloat(cell) * cellH + gap / 2,
        width: stripW - margin * 2,
        height: cellH - gap)
      guard cellRect.width >= 20, cellRect.height >= 16
      else { continue }
      layer = CIImage(color: holeColor)
        .cropped(to: cellRect.insetBy(dx: -2, dy: -2))
        .composited(over: layer)
      layer = coverImage(base, into: cellRect, extent: extent)
        .composited(over: layer)
    }
    layer = layer.cropped(to: extent)
    let tilt = config.angleDeg.isFinite
      ? min(45, max(-45, config.angleDeg)) : 0
    if abs(tilt) > 0.01 {
      let transform = CGAffineTransform(
        translationX: -center.x, y: -center.y)
        .concatenating(CGAffineTransform(
          rotationAngle: CGFloat(-tilt * .pi / 180)))
        .concatenating(CGAffineTransform(
          translationX: center.x, y: center.y))
      layer = layer.transformed(by: transform).cropped(to: extent)
    }
    return layer.cropped(to: extent)
  }

  /// Convenience for callers that only need the finished frame
  /// (no continuity split). Same nil-fallback contract.
  func composite(
    foreground: CIImage,
    mask: CIImage,
    background: CIImage,
    render: PersonRenderRecord?,
    edge: Double,
    edgeDetail: CompositeEdgeDetailRecord? = nil,
    extent: CGRect
  ) -> CIImage? {
    staged(
      foreground: foreground, mask: mask, background: background,
      render: render, edge: edge, edgeDetail: edgeDetail,
      extent: extent)?.composited
  }

  /// Layered effects: blend one layer's premultiplied subject
  /// over the accumulated frame. Alpha-weighted (subject alpha x
  /// layer opacity), so the plate outside the matte is untouched
  /// for every blend mode. Math mirrors blendChannel in
  /// src/lib/posterStencil.ts (0 normal, 1 screen, 2 multiply,
  /// 3 overlay). Nil on kernel failure — caller keeps the
  /// accumulated frame (a dropped layer, never black).
  func blendLayer(
    accumulated: CIImage,
    premultipliedSubject: CIImage,
    opacity: Double,
    blendMode: Float,
    extent: CGRect
  ) -> CIImage? {
    guard extent.width.isFinite, extent.height.isFinite,
      extent.width > 0, extent.height > 0,
      extent.width <= MaskEdgeRefiner.maxCanvasEdge,
      extent.height <= MaskEdgeRefiner.maxCanvasEdge,
      extent.width * extent.height <= MaskEdgeRefiner.maxCanvasPixels
    else { return nil }
    let safeOpacity = opacity.isFinite ? max(0, min(1, opacity)) : 0
    let safeBlend = blendMode.isFinite
      ? max(0, min(3, blendMode)) : 0
    var result: CIImage?
    let exception = MvmtExceptionGuard.catching {
      result = autoreleasepool {
        PosterStencilKernels.layerBlend?.apply(
          extent: extent,
          roiCallback: { _, rect in rect },
          arguments: [
            accumulated.cropped(to: extent),
            premultipliedSubject.cropped(to: extent),
            NSNumber(value: Float(safeOpacity)),
            NSNumber(value: safeBlend),
          ])?.cropped(to: extent)
      }
    }
    return exception == nil ? result : nil
  }

  /// Plain mix of two opaque frames (effect-intensity keyframe:
  /// natural composite -> styled stack). Nil on kernel failure.
  func mixFrames(
    _ a: CIImage, _ b: CIImage, amount: Double, extent: CGRect
  ) -> CIImage? {
    guard extent.width.isFinite, extent.height.isFinite,
      extent.width > 0, extent.height > 0,
      extent.width <= MaskEdgeRefiner.maxCanvasEdge,
      extent.height <= MaskEdgeRefiner.maxCanvasEdge,
      extent.width * extent.height <= MaskEdgeRefiner.maxCanvasPixels
    else { return nil }
    let safeAmount = amount.isFinite ? max(0, min(1, amount)) : 0
    var result: CIImage?
    let exception = MvmtExceptionGuard.catching {
      result = autoreleasepool {
        PosterStencilKernels.imageMix?.apply(
          extent: extent,
          roiCallback: { _, rect in rect },
          arguments: [
            a.cropped(to: extent), b.cropped(to: extent),
            NSNumber(value: Float(safeAmount)),
          ])?.cropped(to: extent)
      }
    }
    return exception == nil ? result : nil
  }

  // MARK: Purpose-slotted filters (slot discipline, see header)

  private func filter(purpose: String, name: String) -> CIFilter? {
    if let cached = filters[purpose] { return cached }
    let created = CIFilter(name: name)
    // Bounded cache (slot is clamped in stagedImpl, purposes are
    // fixed literals): past the cap the fresh filter is used
    // uncached rather than growing retained input graphs.
    if let created, filters.count < 128 { filters[purpose] = created }
    return created
  }

  private func apply(
    purpose: String,
    name: String,
    extent: CGRect,
    configure: @escaping (CIFilter) -> Void
  ) -> CIImage? {
    guard let filter = filter(purpose: purpose, name: name) else { return nil }
    // setValue/outputImage validate-and-raise on bad state; a
    // raise reads as a failed stage (nil), never an abort.
    var output: CIImage?
    let exception = MvmtExceptionGuard.catching {
      configure(filter)
      output = filter.outputImage?.cropped(to: extent)
    }
    return exception == nil ? output : nil
  }

  /// Gaussian blur of a grayscale matte/band image. Input is
  /// clamped to its extent so a subject touching the frame edge
  /// glows/shadows against itself, not against transparent
  /// black (same convention as MaskEdgeRefiner).
  private func blur(
    purpose: String, _ image: CIImage, sigma: Double, extent: CGRect
  ) -> CIImage? {
    guard sigma.isFinite, sigma > 0.05 else { return image }
    // Sigma sizes the blur intermediate; the largest authored
    // glow sigma is ~143px at scale 4, capped to 96 here.
    let clamped = min(sigma, 96)
    return apply(purpose: purpose, name: "CIGaussianBlur", extent: extent) { filter in
      filter.setValue(image.clampedToExtent(), forKey: kCIInputImageKey)
      filter.setValue(NSNumber(value: clamped), forKey: kCIInputRadiusKey)
    }
  }

  /// Erode (minimum) or dilate (maximum) the grayscale matte.
  private func morphology(
    purpose: String, _ image: CIImage, radius: Double, dilate: Bool,
    extent: CGRect
  ) -> CIImage? {
    guard radius.isFinite, radius > 0.05 else { return image }
    // Radius sizes the morphology kernel; authored outlines top
    // out at 48px × scale 4 = 192, capped to 128 here.
    let clamped = min(radius, 128)
    return apply(
      purpose: purpose,
      name: dilate ? "CIMorphologyMaximum" : "CIMorphologyMinimum",
      extent: extent
    ) { filter in
      filter.setValue(image.clampedToExtent(), forKey: kCIInputImageKey)
      filter.setValue(NSNumber(value: clamped), forKey: kCIInputRadiusKey)
    }
  }

  /// Translate a canvas-space image; vacated pixels sample as
  /// transparent black (rgb 0), which the kernels only ever read
  /// through a matte gate — never clamped/wrapped old-room colour.
  private func translated(
    _ image: CIImage, dx: CGFloat, dy: CGFloat, extent: CGRect
  ) -> CIImage {
    image
      .transformed(by: CGAffineTransform(translationX: dx, y: dy))
      .cropped(to: extent)
  }
}

// MARK: CI kernels (GPU, compiled once)
//
// Point operations (CIColorKernel) plus two destCoord CIKernels
// (halftone grid, splatter hash), Metal-backed, deterministic.
// Inputs are opaque (a = 1) except the matte (grayscale rgb =
// alpha, a = 1, the MaskEdgeQuality convention) and the
// expansion modes' premultiplied subject layer, so rgb is the
// true colour and each mode has exactly one place where alpha
// meets colour.

enum PosterStencilKernels {
  /// Foreground → synthesised subject colour. Mode 0 silhouette
  /// (constant colorA), 1 stencil (posterized shadow→highlight),
  /// 2 duotone (S-curve shadow→highlight), 3 posterize
  /// (posterized shadow→mid→highlight, mid at v = 0.5). Tone
  /// math mirrors src/lib/posterStencil.ts exactly: Rec.709
  /// luma, contrast around the threshold pivot, band-edge AA
  /// over the last `softness` fraction of each band. Modes 0–2
  /// are byte-identical math to the pre-expansion kernel;
  /// colorMid is read only by mode 3.
  static let subject = CIColorKernel(source: """
    kernel vec4 posterSubject(__sample fg, float mode,
                              vec3 colorA, vec3 colorB, vec3 colorMid,
                              float threshold, float contrast,
                              float levels, float softness,
                              float invert) {
      if (mode < 0.5) {
        return vec4(colorA, 1.0);
      }
      float luma = dot(fg.rgb, vec3(0.2126, 0.7152, 0.0722));
      float t = clamp((luma - threshold) * contrast + 0.5, 0.0, 1.0);
      float v;
      if (mode < 1.5 || (mode > 2.5 && mode < 3.5)) {
        float bands = max(levels, 2.0);
        // Band centres on i/(bands-1): 2 bands = {0,1} split at
        // the t=0.5 threshold pivot, boundaries midway.
        float x = t * (bands - 1.0) + 0.5;
        float i = min(bands - 1.0, floor(x));
        float f = x - floor(x);
        float g = 0.0;
        if (softness > 0.0 && f > 1.0 - softness) {
          float u = (f - (1.0 - softness)) / softness;
          g = u * u * (3.0 - 2.0 * u);
        }
        v = clamp((i + g) / (bands - 1.0), 0.0, 1.0);
      } else {
        v = clamp(t + 0.5 * (t * t * (3.0 - 2.0 * t) - t), 0.0, 1.0);
      }
      if (invert > 0.5) { v = 1.0 - v; }
      if (mode > 2.5 && mode < 3.5) {
        // Three-stop palette ramp, mid pinned at v = 0.5.
        vec3 ramp = mix(mix(colorA, colorMid, clamp(v * 2.0, 0.0, 1.0)),
                        mix(colorMid, colorB, clamp(v * 2.0 - 1.0, 0.0, 1.0)),
                        step(0.5, v));
        return vec4(ramp, 1.0);
      }
      return vec4(mix(colorA, colorB, v), 1.0);
    }
    """)

  /// Posterize with exact palette stops: band index from the
  /// same tone/posterize math as the subject kernel (mode 3),
  /// band colour = nearest palette stop along the darkest →
  /// lightest ramp (mirrors paletteColorForBand in
  /// posterStencil.ts: stop = round(band/(levels−1)·(stops−1))),
  /// softness blends into the next band's stop at the band edge
  /// (band-edge AA, same g as the subject kernel). Invert flips
  /// the tone before banding, matching subjectColorHex.
  /// Stops past paletteCount are padding, never selected.
  static let paletteSubject = CIColorKernel(source: """
    kernel vec4 posterPaletteSubject(__sample fg,
                                     vec3 p0, vec3 p1, vec3 p2,
                                     vec3 p3, vec3 p4, vec3 p5,
                                     vec3 p6, vec3 p7,
                                     float paletteCount,
                                     float threshold, float contrast,
                                     float levels, float softness,
                                     float invert) {
      float luma = dot(fg.rgb, vec3(0.2126, 0.7152, 0.0722));
      float t = clamp((luma - threshold) * contrast + 0.5, 0.0, 1.0);
      if (invert > 0.5) { t = 1.0 - t; }
      float bands = max(levels, 2.0);
      float x = t * (bands - 1.0) + 0.5;
      float i = min(bands - 1.0, floor(x));
      float f = x - floor(x);
      float g = 0.0;
      if (softness > 0.0 && f > 1.0 - softness) {
        float u = (f - (1.0 - softness)) / softness;
        g = u * u * (3.0 - 2.0 * u);
      }
      float stops = max(paletteCount, 2.0);
      float idxA = floor(i / (bands - 1.0) * (stops - 1.0) + 0.5);
      float idxB = floor(min(i + 1.0, bands - 1.0)
                         / (bands - 1.0) * (stops - 1.0) + 0.5);
      vec3 cA = p0;
      cA = mix(cA, p1, step(0.5, idxA));
      cA = mix(cA, p2, step(1.5, idxA));
      cA = mix(cA, p3, step(2.5, idxA));
      cA = mix(cA, p4, step(3.5, idxA));
      cA = mix(cA, p5, step(4.5, idxA));
      cA = mix(cA, p6, step(5.5, idxA));
      cA = mix(cA, p7, step(6.5, idxA));
      vec3 cB = p0;
      cB = mix(cB, p1, step(0.5, idxB));
      cB = mix(cB, p2, step(1.5, idxB));
      cB = mix(cB, p3, step(2.5, idxB));
      cB = mix(cB, p4, step(3.5, idxB));
      cB = mix(cB, p5, step(4.5, idxB));
      cB = mix(cB, p6, step(5.5, idxB));
      cB = mix(cB, p7, step(6.5, idxB));
      return vec4(mix(cA, cB, g), 1.0);
    }
    """)

  /// out = subject·(alpha·opacity) + bg·(1 − alpha·opacity),
  /// opaque. Interior alpha is exactly 1 (solid core), so at
  /// opacity 1 the background contributes nothing inside the body.
  static let blend = CIColorKernel(source: """
    kernel vec4 posterBlend(__sample subject, __sample alpha,
                            __sample bg, float opacity) {
      float a = clamp(alpha.r, 0.0, 1.0) * clamp(opacity, 0.0, 1.0);
      return vec4(subject.rgb * a + bg.rgb * (1.0 - a), 1.0);
    }
    """)

  /// Premultiplied styled person over transparency, for
  /// background-continuity transitions (foreground pair blends
  /// over a separately-handled plate).
  static let premultiply = CIColorKernel(source: """
    kernel vec4 posterPremultiply(__sample subject, __sample alpha,
                                  float opacity) {
      float a = clamp(alpha.r, 0.0, 1.0) * clamp(opacity, 0.0, 1.0);
      return vec4(subject.rgb * a, a);
    }
    """)

  /// Premultiplied expansion subject over the plate, opaque:
  /// out = premult·opacity + bg·(1 − a·opacity). Where the
  /// mode's alpha is exactly 1 (solid interior) at opacity 1
  /// the plate contributes nothing.
  static let overPlate = CIColorKernel(source: """
    kernel vec4 personOverPlate(__sample premult, __sample bg,
                                float opacity) {
      float op = clamp(opacity, 0.0, 1.0);
      float a = clamp(premult.a, 0.0, 1.0) * op;
      return vec4(premult.rgb * op + bg.rgb * (1.0 - a), 1.0);
    }
    """)

  /// Scale a premultiplied layer's opacity (continuity
  /// foreground pair).
  static let scaleOpacity = CIColorKernel(source: """
    kernel vec4 personScaleOpacity(__sample premult, float opacity) {
      float op = clamp(opacity, 0.0, 1.0);
      return vec4(premult.rgb * op, clamp(premult.a, 0.0, 1.0) * op);
    }
    """)

  /// Layered-effect blend: accumulated (opaque) + one layer's
  /// premultiplied subject. Unpremultiply for the blend colour,
  /// mix by subject alpha x layer opacity — outside the matte
  /// (alpha 0) the accumulated frame passes through exactly.
  static let layerBlend = CIColorKernel(source: """
    kernel vec4 personLayerBlend(__sample base, __sample premult,
                                 float opacity, float mode) {
      float a = clamp(premult.a, 0.0, 1.0);
      float w = a * clamp(opacity, 0.0, 1.0);
      vec3 top = a > 0.001 ? clamp(premult.rgb / a, 0.0, 1.0) : vec3(0.0);
      vec3 b = clamp(base.rgb, 0.0, 1.0);
      vec3 blended = top;
      if (mode > 2.5) {
        blended = mix(2.0 * b * top, 1.0 - 2.0 * (1.0 - b) * (1.0 - top),
                      step(0.5, b));
      } else if (mode > 1.5) {
        blended = b * top;
      } else if (mode > 0.5) {
        blended = 1.0 - (1.0 - b) * (1.0 - top);
      }
      return vec4(mix(b, blended, w), 1.0);
    }
    """)

  /// Opaque frame mix (effect intensity).
  static let imageMix = CIColorKernel(source: """
    kernel vec4 personImageMix(__sample a, __sample b, float amount) {
      float t = clamp(amount, 0.0, 1.0);
      return vec4(mix(a.rgb, b.rgb, t), 1.0);
    }
    """)

  /// Matte edge band as grayscale: alpha minus eroded alpha.
  /// Interior (both 1) and far outside (both 0) are exactly 0.
  static let band = CIColorKernel(source: """
    kernel vec4 personBand(__sample alpha, __sample eroded) {
      float b = clamp(alpha.r - eroded.r, 0.0, 1.0);
      return vec4(b, b, b, 1.0);
    }
    """)

  /// Neon: interior (filmed person when `filmed`, else dark or
  /// hollow), glow layered over it, sharpened ring/band layered
  /// over both. Output is premultiplied. Deep interior away
  /// from the glow tail is exactly the filmed colour (or
  /// interior colour) at alpha 1, or exactly transparent when
  /// hollow. Filmed colour is multiplied by the centred matte,
  /// so no old-room colour enters outside the silhouette.
  static let neon = CIColorKernel(source: """
    kernel vec4 personNeon(__sample fg, __sample alpha,
                           __sample band, __sample glow,
                           vec3 neonColor, vec3 interiorColor,
                           float glowStrength, float hollow,
                           float filmed) {
      float a = clamp(alpha.r, 0.0, 1.0);
      float b = smoothstep(0.04, 0.55, clamp(band.r, 0.0, 1.0));
      float g = clamp(glow.r, 0.0, 1.0) * clamp(glowStrength, 0.0, 1.0);
      float interiorA = a * mix(1.0 - hollow, 1.0, filmed);
      vec3 premult = mix(interiorColor, fg.rgb, filmed) * interiorA;
      float outA = interiorA;
      premult = neonColor * g + premult * (1.0 - g);
      outA = g + outA * (1.0 - g);
      premult = neonColor * b + premult * (1.0 - b);
      outA = b + outA * (1.0 - b);
      return vec4(premult, clamp(outA, 0.0, 1.0));
    }
    """)

  /// RGB split: red from the +offset sample gated by the
  /// +offset matte, green centred, blue from −offset gated by
  /// the −offset matte. Interior (all mattes 1) is the filmed
  /// colour exactly; fringe channels exist only where the
  /// shifted matte says person, so no old-room colour is ever
  /// shifted into frame. Output premultiplied, alpha = max of
  /// the three mattes.
  static let rgbSplit = CIColorKernel(source: """
    kernel vec4 personRgbSplit(__sample fg, __sample alpha,
                               __sample fgR, __sample alphaR,
                               __sample fgB, __sample alphaB) {
      float a = clamp(alpha.r, 0.0, 1.0);
      float aR = clamp(alphaR.r, 0.0, 1.0);
      float aB = clamp(alphaB.r, 0.0, 1.0);
      vec3 premult = vec3(fgR.r * aR, fg.g * a, fgB.b * aB);
      return vec4(premult, max(a, max(aR, aB)));
    }
    """)

  /// Sticker: drop shadow under a dilated-matte outline ring
  /// under the filmed subject. Interior (alpha 1) is the filmed
  /// colour exactly; the ring is solid outline colour; the
  /// shadow only darkens plate pixels outside both. Output
  /// premultiplied (shadow is black at partial alpha, which
  /// darkens whatever plate it composites over).
  static let sticker = CIColorKernel(source: """
    kernel vec4 personSticker(__sample fg, __sample alpha,
                              __sample dilated, __sample shadow,
                              vec3 outlineColor,
                              float shadowStrength) {
      float a = clamp(alpha.r, 0.0, 1.0);
      float ring = smoothstep(0.08, 0.65,
                              clamp(dilated.r - a, 0.0, 1.0));
      float sh = clamp(shadow.r, 0.0, 1.0)
        * clamp(shadowStrength, 0.0, 1.0);
      vec3 premult = vec3(0.0, 0.0, 0.0);
      float outA = sh;
      premult = outlineColor * ring + premult * (1.0 - ring);
      outA = ring + outA * (1.0 - ring);
      premult = fg.rgb * a + premult * (1.0 - a);
      outA = a + outA * (1.0 - a);
      return vec4(premult, clamp(outA, 0.0, 1.0));
    }
    """)

  /// Echo: silhouette clones (translated mattes e1…e6, constant
  /// clone colour) layered farthest-first behind the filmed
  /// subject; copies past `count` weigh zero. Clone opacity:
  /// exact `opacity` (nearest) fading ×`decay` per step when
  /// opacity >= 0 (app payloads), else the legacy
  /// 0.9 × decay^copy. Subject interior (alpha 1) is the filmed
  /// colour exactly and fully covers clones behind it. Output
  /// premultiplied.
  static let echo = CIColorKernel(source: """
    kernel vec4 personEcho(__sample fg, __sample alpha,
                           __sample e1, __sample e2, __sample e3,
                           __sample e4, __sample e5, __sample e6,
                           vec3 cloneColor, float count,
                           float decay, float opacity) {
      vec3 premult = vec3(0.0, 0.0, 0.0);
      float outA = 0.0;
      float ca;
      float base = mix(0.9 * decay, opacity, step(0.0, opacity));
      ca = clamp(e6.r, 0.0, 1.0) * step(6.0, count)
        * base * pow(decay, 5.0);
      premult = cloneColor * ca + premult * (1.0 - ca);
      outA = ca + outA * (1.0 - ca);
      ca = clamp(e5.r, 0.0, 1.0) * step(5.0, count)
        * base * pow(decay, 4.0);
      premult = cloneColor * ca + premult * (1.0 - ca);
      outA = ca + outA * (1.0 - ca);
      ca = clamp(e4.r, 0.0, 1.0) * step(4.0, count)
        * base * pow(decay, 3.0);
      premult = cloneColor * ca + premult * (1.0 - ca);
      outA = ca + outA * (1.0 - ca);
      ca = clamp(e3.r, 0.0, 1.0) * step(3.0, count)
        * base * pow(decay, 2.0);
      premult = cloneColor * ca + premult * (1.0 - ca);
      outA = ca + outA * (1.0 - ca);
      ca = clamp(e2.r, 0.0, 1.0) * step(2.0, count)
        * base * pow(decay, 1.0);
      premult = cloneColor * ca + premult * (1.0 - ca);
      outA = ca + outA * (1.0 - ca);
      ca = clamp(e1.r, 0.0, 1.0) * step(1.0, count)
        * base * pow(decay, 0.0);
      premult = cloneColor * ca + premult * (1.0 - ca);
      outA = ca + outA * (1.0 - ca);
      float a = clamp(alpha.r, 0.0, 1.0);
      premult = fg.rgb * a + premult * (1.0 - a);
      outA = a + outA * (1.0 - a);
      return vec4(premult, clamp(outA, 0.0, 1.0));
    }
    """)

  /// Halftone: rotated dot grid anchored to the canvas origin.
  /// Dot radius comes from the toned luminance at the CELL
  /// CENTRE (classic screen: one dot size per cell), coverage
  /// is gated by the matte at the destination pixel so the
  /// silhouette edge stays exact. Ink coverage = 1 − toned
  /// luminance (dark areas grow dots); `invert` flips it.
  /// Gaps are transparent (plate shows) unless paperFill fills
  /// them with paper colour inside the matte. Output
  /// premultiplied. A cell straddling the silhouette edge reads
  /// centre luminance that may include old-room pixels — that
  /// can only resize that cell's dot, and the dot is
  /// matte-gated, so no old-room colour reaches the output.
  static let halftone = CIKernel(source: """
    kernel vec4 personHalftone(sampler fg, sampler alpha,
                               vec3 inkColor, vec3 paperColor,
                               float cellPx, float cosA, float sinA,
                               float threshold, float contrast,
                               float invert, float paperFill,
                               vec2 origin) {
      vec2 dc = destCoord() - origin;
      vec2 q = vec2(dc.x * cosA - dc.y * sinA,
                    dc.x * sinA + dc.y * cosA) / cellPx;
      vec2 cell = floor(q);
      vec2 centerQ = (cell + vec2(0.5, 0.5)) * cellPx;
      vec2 center = vec2(centerQ.x * cosA + centerQ.y * sinA,
                         -centerQ.x * sinA + centerQ.y * cosA);
      vec4 centerFg = sample(fg, samplerTransform(fg, origin + center));
      float luma = dot(centerFg.rgb, vec3(0.2126, 0.7152, 0.0722));
      float t = clamp((luma - threshold) * contrast + 0.5, 0.0, 1.0);
      float inkAmt = mix(1.0 - t, t, invert);
      float radius = 0.56 * sqrt(clamp(inkAmt, 0.0, 1.0));
      float d = length(q - (cell + vec2(0.5, 0.5)));
      float aa = 1.2 / cellPx;
      float dotCov = (1.0 - smoothstep(radius - aa, radius + aa, d))
        * smoothstep(0.002, 0.03, inkAmt);
      float a = clamp(sample(alpha, samplerCoord(alpha)).r, 0.0, 1.0);
      float cov = dotCov * a;
      vec3 premult = inkColor * cov
        + paperColor * (a - cov) * paperFill;
      float outA = cov + (a - cov) * paperFill;
      return vec4(premult, clamp(outA, 0.0, 1.0));
    }
    """)

  /// Splatter: stencil-ramp subject (precomputed by the subject
  /// kernel) with its matte edge dissolved by deterministic
  /// two-scale hash noise, plus ink droplet discs thrown just
  /// outside the edge. `prox` is the blurred matte: ~0.5 at the
  /// boundary, 1 deep inside, 0 far outside. The dissolve weight
  /// peaks at the boundary and is exactly 0 deep inside, so the
  /// interior keeps alpha exactly 1 and the ramp colour exact;
  /// droplets live only where prox says "near the subject" and
  /// fade out with distance. Hash inputs are cell coordinates
  /// and the `seed` param only — no time, no unseeded random;
  /// same seed + frame = same pattern in preview and export.
  /// Output premultiplied.
  static let splatter = CIKernel(source: """
    kernel vec4 personSplatter(sampler subject, sampler alpha,
                               sampler prox, vec3 inkColor,
                               float cellPx, float amount,
                               float seed, vec2 origin) {
      vec2 dc = destCoord() - origin;
      float a = clamp(sample(alpha, samplerCoord(alpha)).r, 0.0, 1.0);
      float p = clamp(sample(prox, samplerCoord(prox)).r, 0.0, 1.0);
      vec3 subj = sample(subject, samplerCoord(subject)).rgb;
      // Coarse hash cell (Hoskins-style fract hash, inlined —
      // CIKL helper functions are avoided on purpose).
      vec2 cell = floor(dc / cellPx);
      float seedOff = seed * 0.1731;
      vec3 p3 = fract(vec3(cell.x, cell.y, cell.x) * 0.1031
                      + vec3(seedOff, seedOff, seedOff));
      float pd = dot(p3, vec3(p3.y, p3.z, p3.x) + vec3(33.33, 33.33, 33.33));
      p3 = p3 + vec3(pd, pd, pd);
      float h1 = fract((p3.x + p3.y) * p3.z);
      // Fine hash cell, offset so the scales decorrelate.
      vec2 cell2 = floor(dc / (cellPx * 0.37) + vec2(19.19, 19.19));
      float seedOff2 = (seed + 7.7) * 0.1731;
      vec3 q3 = fract(vec3(cell2.x, cell2.y, cell2.x) * 0.1031
                      + vec3(seedOff2, seedOff2, seedOff2));
      float qd = dot(q3, vec3(q3.y, q3.z, q3.x) + vec3(33.33, 33.33, 33.33));
      q3 = q3 + vec3(qd, qd, qd);
      float h2 = fract((q3.x + q3.y) * q3.z);
      float n = h1 * 0.65 + h2 * 0.35;
      float edgeW = clamp(1.0 - abs(p - 0.5) * 2.2, 0.0, 1.0);
      float cut = clamp(amount, 0.0, 1.0) * edgeW * 0.85;
      float keep = smoothstep(cut - 0.10, cut + 0.10,
                              n + (1.0 - edgeW));
      float subjA = a * keep;
      // Droplet disc per coarse cell, centre jittered by hash,
      // gated by hash and by proximity to the subject.
      vec2 cellCenter = (cell + vec2(0.5, 0.5)) * cellPx;
      vec2 jitter = vec2(h2 - 0.5, h1 - 0.5) * cellPx * 0.7;
      float dd = length(dc - (cellCenter + jitter)) / (cellPx * 0.5);
      float disc = 1.0 - smoothstep(0.55, 0.95, dd);
      float gate = smoothstep(0.58, 0.72, h1)
        * smoothstep(0.015, 0.10, p)
        * (1.0 - smoothstep(0.35, 0.55, p));
      float dropA = disc * gate * clamp(amount, 0.0, 1.0)
        * (1.0 - subjA);
      vec3 premult = subj * subjA + inkColor * dropA;
      return vec4(premult, clamp(subjA + dropA, 0.0, 1.0));
    }
    """)

  /// Outline point modes (freeze-ghost 12, rgb-outline 15,
  /// outline-pulse 20, silhouette-flash 21): filmed person +
  /// contour ring(s), premultiplied. Unused offset inputs repeat
  /// `band` and are ignored per mode. Ghost colour is gated by
  /// its own translated matte; ring colour is constant.
  static let outlinePoint = CIColorKernel(source: """
    kernel vec4 personOutlinePoint(__sample fg, __sample alpha,
                                   __sample band, __sample glow,
                                   __sample ghostFg,
                                   __sample ghostAlpha,
                                   __sample ghostBand,
                                   __sample bandR, __sample bandB,
                                   __sample wideBand,
                                   vec3 primary, vec3 secondary,
                                   float mode, float pulse,
                                   float flash) {
      float a = clamp(alpha.r, 0.0, 1.0);
      float b = smoothstep(0.04, 0.55, clamp(band.r, 0.0, 1.0));
      vec3 premult = fg.rgb * a;
      float outA = a;
      if (mode > 11.5 && mode < 12.5) {
        // Freeze ghost: desaturated, primary-tinted photo ghost
        // + its contour behind the live subject, live ring on top.
        float ga = clamp(ghostAlpha.r, 0.0, 1.0) * 0.42;
        float gb = smoothstep(0.04, 0.55,
                              clamp(ghostBand.r, 0.0, 1.0)) * 0.85;
        float luma = dot(ghostFg.rgb, vec3(0.2126, 0.7152, 0.0722));
        vec3 ghostCol = mix(vec3(luma, luma, luma), primary, 0.35);
        vec3 base = ghostCol * ga;
        float baseA = ga;
        base = primary * gb + base * (1.0 - gb);
        baseA = gb + baseA * (1.0 - gb);
        premult = fg.rgb * a + base * (1.0 - a);
        outA = a + baseA * (1.0 - a);
        float ring = b * 0.9;
        premult = primary * ring + premult * (1.0 - ring);
        outA = ring + outA * (1.0 - ring);
      } else if (mode > 14.5 && mode < 15.5) {
        // RGB outline: offset R/B rings around the centred G ring.
        float r = smoothstep(0.04, 0.55, clamp(bandR.r, 0.0, 1.0));
        float bl = smoothstep(0.04, 0.55, clamp(bandB.r, 0.0, 1.0));
        vec3 ringCol = vec3(r, b, bl);
        float ringA = max(r, max(b, bl));
        premult = ringCol + premult * (1.0 - ringA);
        outA = ringA + outA * (1.0 - ringA);
      } else if (mode > 19.5 && mode < 20.5) {
        // Outline pulse: ring expands narrow -> wide and the glow
        // swells with the beat/time pulse phase (Swift-resolved).
        float w = smoothstep(0.04, 0.55,
                             clamp(wideBand.r, 0.0, 1.0));
        float pu = clamp(pulse, 0.0, 1.0);
        float g = clamp(glow.r, 0.0, 1.0) * (0.2 + 0.8 * pu);
        premult = primary * g + premult * (1.0 - g);
        outA = g + outA * (1.0 - g);
        float ring = mix(b, w, pu);
        vec3 ringCol = mix(primary, secondary, pu * 0.45);
        premult = ringCol * ring + premult * (1.0 - ring);
        outA = ring + outA * (1.0 - ring);
      } else {
        // Silhouette flash: periodic solid silhouette + hot ring.
        float f = clamp(flash, 0.0, 1.0);
        premult = mix(fg.rgb, primary, f) * a;
        outA = a;
        float g = clamp(glow.r, 0.0, 1.0) * f * 0.8;
        premult = primary * g + premult * (1.0 - g);
        outA = g + outA * (1.0 - g);
        float ring = b * (0.35 + 0.65 * f);
        vec3 ringCol = mix(primary, secondary, f);
        premult = ringCol * ring + premult * (1.0 - ring);
        outA = ring + outA * (1.0 - ring);
      }
      return vec4(premult, clamp(outA, 0.0, 1.0));
    }
    """)

  /// Outline decor modes (hearts 10, chalk 11, scribble 13,
  /// doodle 14, dotted 16, flame 17, electric 18, sparkle 19):
  /// filmed person + hash/SDF decoration gated by the contour
  /// band and blurred-matte proximity (`prox` ~0.5 at the
  /// boundary, 1 inside, 0 far outside), premultiplied. Hash
  /// inputs are cell coordinates + `seed` + EDL `time` only —
  /// same frame + config = same pixels in preview and export.
  /// Decor colour is constant/hash-mixed; filmed colour is
  /// multiplied by the centred matte only.
  static let outlineDecor = CIKernel(source: """
    kernel vec4 personOutlineDecor(sampler fg, sampler alpha,
                                   sampler band, sampler prox,
                                   sampler glow,
                                   vec3 primary, vec3 secondary,
                                   float mode, float phaseTime,
                                   float cellPx, float seed,
                                   vec2 origin) {
      vec2 dc = destCoord() - origin;
      float a = clamp(sample(alpha, samplerCoord(alpha)).r, 0.0, 1.0);
      float b = smoothstep(0.04, 0.55,
                           clamp(sample(band, samplerCoord(band)).r,
                                 0.0, 1.0));
      float p = clamp(sample(prox, samplerCoord(prox)).r, 0.0, 1.0);
      float g = clamp(sample(glow, samplerCoord(glow)).r, 0.0, 1.0);
      vec3 subj = sample(fg, samplerCoord(fg)).rgb;
      // Cell coordinates per mode family: sparkles rise, flame
      // noise rises faster, electric hash jumps at 18 steps/s,
      // dots march slowly. Everything else is canvas-anchored.
      vec2 qdc = dc;
      if (mode > 18.5) {
        qdc = dc - vec2(0.0, phaseTime * cellPx * 0.55);
      } else if (mode > 16.5 && mode < 17.5) {
        qdc = dc - vec2(0.0, phaseTime * cellPx * 1.7);
      } else if (mode > 15.5 && mode < 16.5) {
        qdc = dc + vec2(phaseTime * cellPx * 0.25, 0.0);
      }
      vec2 cell = floor(qdc / cellPx);
      if (mode > 17.5 && mode < 18.5) {
        cell = cell + vec2(floor(phaseTime * 18.0) * 13.73,
                           floor(phaseTime * 18.0) * 7.91);
      }
      float seedOff = seed * 0.1731 + mode * 0.317;
      vec3 p3 = fract(vec3(cell.x, cell.y, cell.x) * 0.1031
                      + vec3(seedOff, seedOff, seedOff));
      float pd = dot(p3, vec3(p3.y, p3.z, p3.x)
                     + vec3(33.33, 33.33, 33.33));
      p3 = p3 + vec3(pd, pd, pd);
      float h1 = fract((p3.x + p3.y) * p3.z);
      float h2 = fract((p3.y + p3.z) * p3.x + 0.371);
      float h3 = fract(h1 * 7.13 + h2 * 3.71);
      vec2 cellCenter = (cell + vec2(0.5, 0.5)) * cellPx
        + vec2(h2 - 0.5, h1 - 0.5) * cellPx * 0.45;
      if (mode > 17.5 && mode < 18.5) {
        cellCenter = (floor(dc / cellPx) + vec2(0.5, 0.5)) * cellPx
          + vec2(h2 - 0.5, h1 - 0.5) * cellPx * 0.45;
      }
      vec2 u = (qdc - cellCenter) / (cellPx * 0.36);
      float nearGate = smoothstep(0.015, 0.10, p)
        * (1.0 - smoothstep(0.38, 0.62, p));
      vec3 decorCol = primary;
      float decorA = 0.0;
      float glowA = 0.0;
      if (mode > 9.5 && mode < 10.5) {
        // Hearts: implicit heart curve per gated cell, beating.
        float beat = 0.85 + 0.30 * sin(phaseTime * 3.0 + h1 * 6.2831);
        vec2 hu = u / beat;
        float hx = hu.x;
        float hy = hu.y + 0.12;
        float hq = hx * hx + hy * hy - 1.0;
        float imp = hq * hq * hq - hx * hx * hy * hy * hy;
        float cov = 1.0 - smoothstep(-0.10, 0.10, imp);
        float shapeA = cov * nearGate * smoothstep(0.30, 0.45, h3)
          * (1.0 - a);
        float ringA = b * 0.5;
        decorA = shapeA + ringA * (1.0 - shapeA);
        vec3 heartCol = mix(primary, secondary, h2 * 0.45);
        decorCol = (heartCol * shapeA
                    + primary * ringA * (1.0 - shapeA))
          / max(decorA, 0.001);
      } else if (mode > 10.5 && mode < 11.5) {
        // Chalk: grain-broken ring, faint inner second line, dust.
        float grain = 0.40 + 0.60 * smoothstep(0.15, 0.85, h1);
        float inner = smoothstep(0.55, 0.75, p)
          * (1.0 - smoothstep(0.85, 0.97, p)) * a * 0.35;
        float dust = step(0.93, h2) * nearGate * 0.5 * (1.0 - a);
        decorA = max(b * grain, max(inner * grain, dust));
        decorCol = primary;
      } else if (mode > 12.5 && mode < 13.5) {
        // Scribble: two-angle hatch straddling the contour.
        float freq = 6.2831 / (cellPx * 1.6);
        float line1 = smoothstep(0.25, 0.75,
          0.5 + 0.5 * sin((dc.x * 0.8 + dc.y) * freq + h1 * 2.0));
        float line2 = smoothstep(0.30, 0.80,
          0.5 + 0.5 * sin((dc.x - dc.y * 0.7) * freq * 0.83
                          - h2 * 2.0));
        float region = smoothstep(0.05, 0.28, p)
          * (1.0 - smoothstep(0.60, 0.86, p));
        decorA = max(region * max(line1, line2 * 0.8)
                       * (0.55 + 0.45 * h1),
                     b * 0.35);
        decorCol = primary;
      } else if (mode > 13.5 && mode < 14.5) {
        // Doodle: star / circle / plus marks per gated cell.
        float diamond = 1.0 - smoothstep(0.55, 0.95,
                                         abs(u.x) + abs(u.y));
        float crossCov = max(
          (1.0 - smoothstep(0.10, 0.22, abs(u.x)))
            * (1.0 - smoothstep(0.75, 1.0, abs(u.y))),
          (1.0 - smoothstep(0.10, 0.22, abs(u.y)))
            * (1.0 - smoothstep(0.75, 1.0, abs(u.x))));
        float star = max(diamond * 0.8, crossCov);
        float circle = 1.0 - smoothstep(0.08, 0.22,
                                        abs(length(u) - 0.62));
        float plus = max(
          (1.0 - smoothstep(0.14, 0.26, abs(u.x)))
            * (1.0 - smoothstep(0.55, 0.75, abs(u.y))),
          (1.0 - smoothstep(0.14, 0.26, abs(u.y)))
            * (1.0 - smoothstep(0.55, 0.75, abs(u.x))));
        float cov = mix(star, circle, step(0.34, h3));
        cov = mix(cov, plus, step(0.67, h3));
        float twinkle = 0.75 + 0.25 * sin(phaseTime * 2.0 + h1 * 6.2831);
        float shapeA = cov * nearGate * smoothstep(0.22, 0.38, h2)
          * twinkle * (1.0 - a);
        float ringA = b * 0.4;
        decorA = shapeA + ringA * (1.0 - shapeA);
        vec3 markCol = mix(primary, secondary, h3 * 0.5);
        decorCol = (markCol * shapeA
                    + primary * ringA * (1.0 - shapeA))
          / max(decorA, 0.001);
      } else if (mode > 15.5 && mode < 16.5) {
        // Dotted contour: dot grid clipped by the ring band.
        vec2 du = fract(qdc / cellPx) - vec2(0.5, 0.5);
        float dotCov = 1.0 - smoothstep(0.30, 0.42, length(du));
        decorA = dotCov * b;
        decorCol = primary;
      } else if (mode > 16.5 && mode < 17.5) {
        // Flame: rising-noise halo outside the contour, hot core
        // at the ring, orange glow under it.
        float reach = smoothstep(0.02, 0.16, p) * (1.0 - a);
        float flicker = 0.18 * sin(phaseTime * 9.0 + h2 * 6.2831);
        float intensity = reach
          * smoothstep(0.15, 0.85, h1 * 0.75 + p * 0.55 + flicker);
        decorA = max(intensity * 0.9, b * 0.95);
        vec3 outer = mix(vec3(0.85, 0.15, 0.02), primary,
                         clamp(p * 1.6, 0.0, 1.0));
        decorCol = mix(outer, vec3(1.0, 0.85, 0.25),
                       clamp(b + intensity * 0.35, 0.0, 1.0));
        glowA = g * 0.55;
      } else if (mode > 17.5 && mode < 18.5) {
        // Electric: hash-broken flickering ring, white-hot core,
        // occasional diagonal arcs near the contour, cyan glow.
        float seg = smoothstep(0.20, 0.60, h1 + 0.35 * b);
        vec2 au = (dc - cellCenter) / (cellPx * 0.5);
        float arc = (1.0 - smoothstep(0.03, 0.10,
                                      abs(au.y - au.x * (h2 * 2.0 - 1.0))))
          * (1.0 - smoothstep(0.65, 1.0, length(au)))
          * nearGate * step(0.70, h3) * (1.0 - a);
        decorA = max(b * (0.45 + 0.55 * seg), arc * 0.9);
        decorCol = mix(primary, vec3(1.0, 1.0, 1.0), b * 0.7);
        glowA = g * 0.7;
      } else {
        // Sparkle trail: rising four-point sparkles, twinkling,
        // gated to the contour neighbourhood.
        float diamond = 1.0 - smoothstep(0.45, 0.90,
                                         abs(u.x) + abs(u.y));
        float crossCov = max(
          (1.0 - smoothstep(0.06, 0.16, abs(u.x)))
            * (1.0 - smoothstep(0.80, 1.05, abs(u.y))),
          (1.0 - smoothstep(0.06, 0.16, abs(u.y)))
            * (1.0 - smoothstep(0.80, 1.05, abs(u.x))));
        float cov = max(diamond * 0.7, crossCov);
        float tw = 0.5 + 0.5 * sin(phaseTime * 4.0 + h1 * 6.2831);
        float shapeA = cov * nearGate * smoothstep(0.40, 0.55, h3)
          * tw * tw * (1.0 - a);
        float ringA = b * 0.35;
        decorA = shapeA + ringA * (1.0 - shapeA);
        vec3 sparkCol = mix(primary, vec3(1.0, 1.0, 1.0), tw * 0.4);
        decorCol = (sparkCol * shapeA
                    + primary * ringA * (1.0 - shapeA))
          / max(decorA, 0.001);
      }
      vec3 premult = subj * a;
      float outA = a;
      premult = primary * glowA + premult * (1.0 - glowA);
      outA = glowA + outA * (1.0 - glowA);
      float da = clamp(decorA, 0.0, 1.0);
      premult = decorCol * da + premult * (1.0 - da);
      outA = da + outA * (1.0 - da);
      return vec4(premult, clamp(outA, 0.0, 1.0));
    }
    """)

  /// Sticker peel flap: premultiplied overlay composited over
  /// the sticker base. In the peel sector (direction from the
  /// quantised matte centroid toward the echo-offset corner)
  /// the die-cut ring becomes a shaded sticker underside, a
  /// bright fold crease runs along the matte edge, the tip
  /// lifts past the ring where proximity says "just outside",
  /// and a soft cast shadow darkens the person inside the
  /// fold. Outside the sector / away from the edge it is
  /// exactly transparent.
  static let peelFlap = CIKernel(source: """
    kernel vec4 personPeelFlap(sampler alpha, sampler band,
                               sampler prox, vec3 primary,
                               vec3 shadow, vec2 center,
                               vec2 dir, float aux, vec2 origin) {
      vec2 dc = destCoord() - origin;
      float a = clamp(sample(alpha, samplerCoord(alpha)).r, 0.0, 1.0);
      float b = smoothstep(0.04, 0.55,
                           clamp(sample(band, samplerCoord(band)).r,
                                 0.0, 1.0));
      float p = clamp(sample(prox, samplerCoord(prox)).r, 0.0, 1.0);
      vec2 rel = dc - center;
      float cosang = dot(rel / max(length(rel), 1.0), dir);
      float sector = smoothstep(0.50, 0.85, cosang);
      float strength = 0.35 + 0.65 * clamp(aux, 0.0, 1.0);
      // Cast shadow on the person just inside the fold.
      float innerShadow = a * sector
        * smoothstep(0.52, 0.66, p)
        * (1.0 - smoothstep(0.78, 0.96, p)) * 0.38 * strength;
      vec3 premult = shadow * innerShadow;
      float outA = innerShadow;
      // Underside: ring sector + lifted tip past the ring,
      // shaded toward a cool sticker-back tone at the tip.
      float tip = sector * (1.0 - a)
        * smoothstep(0.015, 0.07, p)
        * (1.0 - smoothstep(0.10, 0.24, p)) * 0.95;
      float flapA = max(b * sector, tip) * strength;
      vec3 underside = mix(primary, vec3(0.78, 0.82, 0.88),
                           clamp(b * 0.55 + tip * 0.8, 0.0, 1.0));
      premult = underside * flapA + premult * (1.0 - flapA);
      outA = flapA + outA * (1.0 - flapA);
      // Bright fold crease along the matte edge in-sector.
      float crease = sector * smoothstep(0.40, 0.50, p)
        * (1.0 - smoothstep(0.50, 0.60, p)) * 0.85 * strength;
      premult = vec3(1.0, 1.0, 1.0) * crease
        + premult * (1.0 - crease);
      outA = crease + outA * (1.0 - crease);
      return vec4(premult, clamp(outA, 0.0, 1.0));
    }
    """)

  /// Tone sketch modes (chalk-sketch 29, spray-stencil 35):
  /// synthesised subject from luminance only (chalk duotone
  /// ramp shadow -> highlight with hatch strokes + grain +
  /// grain-broken chalk contour + dust; spray two-tone
  /// stencil ramp with hash-eroded edge, in-subject grain and
  /// overspray speckle/halo outside the matte, gated by the
  /// blurred-matte proximity). Tone math mirrors the subject
  /// kernel / posterStencil.ts; hash is cell coords + mode
  /// only. Premultiplied.
  static let toneSketch = CIKernel(source: """
    kernel vec4 personToneSketch(sampler fg, sampler alpha,
                                 sampler band, sampler prox,
                                 vec3 primary, vec3 shadow,
                                 vec3 highlight, float mode,
                                 float cellPx, float intensity,
                                 vec2 origin, vec4 tone,
                                 float invert) {
      vec2 dc = destCoord() - origin;
      float a = clamp(sample(alpha, samplerCoord(alpha)).r, 0.0, 1.0);
      float b = smoothstep(0.04, 0.55,
                           clamp(sample(band, samplerCoord(band)).r,
                                 0.0, 1.0));
      float p = clamp(sample(prox, samplerCoord(prox)).r, 0.0, 1.0);
      vec3 subj = sample(fg, samplerCoord(fg)).rgb;
      float luma = dot(subj, vec3(0.2126, 0.7152, 0.0722));
      float t = clamp((luma - tone.x) * tone.y + 0.5, 0.0, 1.0);
      float amt = clamp(intensity, 0.0, 1.0);
      vec2 cell = floor(dc / cellPx);
      float seedOff = mode * 0.317;
      vec3 p3 = fract(vec3(cell.x, cell.y, cell.x) * 0.1031
                      + vec3(seedOff, seedOff, seedOff));
      float pd = dot(p3, vec3(p3.y, p3.z, p3.x)
                     + vec3(33.33, 33.33, 33.33));
      p3 = p3 + vec3(pd, pd, pd);
      float h1 = fract((p3.x + p3.y) * p3.z);
      float h2 = fract((p3.y + p3.z) * p3.x + 0.371);
      vec3 premult = vec3(0.0, 0.0, 0.0);
      float outA = 0.0;
      if (mode < 29.5) {
        // Chalk sketch: duotone ramp, hatch strokes lighten
        // with tone, grain breaks the darks, chalk contour.
        float v = clamp(t + 0.5 * (t * t * (3.0 - 2.0 * t) - t),
                        0.0, 1.0);
        if (invert > 0.5) { v = 1.0 - v; }
        vec3 col = mix(shadow, highlight, v);
        float line1 = smoothstep(0.55, 0.95,
          0.5 + 0.5 * sin((dc.x + dc.y) * 6.2831 / (cellPx * 2.2)));
        float line2 = smoothstep(0.60, 0.97,
          0.5 + 0.5 * sin((dc.x - dc.y) * 6.2831 / (cellPx * 3.1)
                          + 1.7));
        float hatch = max(line1, line2 * 0.7)
          * (0.25 + 0.75 * v) * amt;
        col = mix(col, highlight, hatch * 0.55);
        col = mix(col, shadow,
                  smoothstep(0.72, 0.95, h1) * 0.35 * (1.0 - v * 0.5));
        premult = col * a;
        outA = a;
        float dust = step(0.94, h2) * smoothstep(0.02, 0.12, p)
          * (1.0 - smoothstep(0.30, 0.55, p)) * (1.0 - a) * 0.5;
        premult = primary * dust + premult * (1.0 - dust);
        outA = dust + outA * (1.0 - dust);
        float ring = b * (0.45 + 0.55 * smoothstep(0.15, 0.85, h2))
          * (0.5 + 0.5 * amt);
        premult = primary * ring + premult * (1.0 - ring);
        outA = ring + outA * (1.0 - ring);
      } else {
        // Spray stencil: posterized ramp, grain, eroded edge,
        // overspray speckle + faint halo outside the matte.
        float bands = max(tone.z, 2.0);
        float x = t * (bands - 1.0) + 0.5;
        float i = min(bands - 1.0, floor(x));
        float f = x - floor(x);
        float g = 0.0;
        if (tone.w > 0.0 && f > 1.0 - tone.w) {
          float u = (f - (1.0 - tone.w)) / tone.w;
          g = u * u * (3.0 - 2.0 * u);
        }
        float v = clamp((i + g) / (bands - 1.0), 0.0, 1.0);
        if (invert > 0.5) { v = 1.0 - v; }
        vec3 col = mix(shadow, highlight, v)
          * (0.92 + 0.16 * h1 * amt);
        float edgeW = clamp(1.0 - abs(p - 0.5) * 2.4, 0.0, 1.0);
        float cut = amt * edgeW * 0.55;
        float keep = smoothstep(cut - 0.12, cut + 0.12,
                                h2 + (1.0 - edgeW));
        float subjA = a * keep;
        float halo = smoothstep(0.02, 0.20, p)
          * (1.0 - smoothstep(0.35, 0.60, p)) * 0.12 * amt
          * (1.0 - subjA);
        float speck = smoothstep(0.55, 0.75, h1)
          * smoothstep(0.01, 0.10, p)
          * (1.0 - smoothstep(0.28, 0.52, p)) * amt
          * (1.0 - subjA) * 0.9;
        float sprayA = max(halo, speck);
        premult = primary * sprayA + col * subjA;
        outA = sprayA + subjA;
      }
      return vec4(premult, clamp(outA, 0.0, 1.0));
    }
    """)

  /// Dissolve / shard modes (halftone-dissolve 31,
  /// mirror-shard 33). Dissolve: rotated halftone screen
  /// (cell-centre luminance, halftone-kernel geometry) with
  /// ink dots on paper inside the matte; paper solidity and
  /// dot density fade at the edge and dots scatter outside
  /// it, thinning with proximity + cell hash. Shard: grid
  /// facets split by a diagonal (splitAngle axis), each
  /// facet sampling the filmed person at a hash offset along
  /// the split vector, gated by the matte at that same
  /// offset (no old-room colour), facet shading + bright
  /// facet edges gated by proximity. `misc` = (cos, sin,
  /// splitDX, splitDY). Premultiplied.
  static let dissolveShard = CIKernel(source: """
    kernel vec4 personDissolveShard(sampler fg, sampler alpha,
                                    sampler prox, vec3 primary,
                                    vec3 highlight, vec3 shadow,
                                    float mode, float cellPx,
                                    float intensity, vec2 origin,
                                    vec4 misc, vec4 tone,
                                    float invert, float aux) {
      vec2 dc = destCoord() - origin;
      float a = clamp(sample(alpha, samplerCoord(alpha)).r, 0.0, 1.0);
      float p = clamp(sample(prox, samplerCoord(prox)).r, 0.0, 1.0);
      float amt = clamp(intensity, 0.0, 1.0);
      vec3 premult = vec3(0.0, 0.0, 0.0);
      float outA = 0.0;
      if (mode < 31.5) {
        vec2 q = vec2(dc.x * misc.x - dc.y * misc.y,
                      dc.x * misc.y + dc.y * misc.x) / cellPx;
        vec2 cell = floor(q);
        vec2 centerQ = (cell + vec2(0.5, 0.5)) * cellPx;
        vec2 center = vec2(centerQ.x * misc.x + centerQ.y * misc.y,
                           -centerQ.x * misc.y + centerQ.y * misc.x);
        vec4 centerFg = sample(fg, samplerTransform(fg, origin + center));
        float luma = dot(centerFg.rgb, vec3(0.2126, 0.7152, 0.0722));
        float t = clamp((luma - tone.x) * tone.y + 0.5, 0.0, 1.0);
        float inkAmt = mix(1.0 - t, t, invert);
        float radius = 0.56 * sqrt(clamp(inkAmt, 0.0, 1.0));
        float d = length(q - (cell + vec2(0.5, 0.5)));
        float aa = 1.2 / cellPx;
        float dotCov = (1.0 - smoothstep(radius - aa, radius + aa, d))
          * smoothstep(0.002, 0.03, inkAmt);
        vec3 p3 = fract(vec3(cell.x, cell.y, cell.x) * 0.1031
                        + vec3(9.83, 9.83, 9.83));
        float pd = dot(p3, vec3(p3.y, p3.z, p3.x)
                       + vec3(33.33, 33.33, 33.33));
        p3 = p3 + vec3(pd, pd, pd);
        float h1 = fract((p3.x + p3.y) * p3.z);
        float edgeFade = smoothstep(0.06, 0.50, p);
        float paperA = a * edgeFade * (1.0 - dotCov);
        float insideDot = dotCov * a * (0.45 + 0.55 * edgeFade);
        float scatter = smoothstep(h1 - 0.08, h1 + 0.08,
                                   amt * (0.25 + 1.4 * p));
        float outsideDot = dotCov * (1.0 - a)
          * smoothstep(0.008, 0.09, p)
          * (1.0 - smoothstep(0.22, 0.48, p)) * scatter;
        float dotA = (insideDot + outsideDot)
          * clamp(aux, 0.0, 1.0);
        premult = primary * dotA + highlight * paperA;
        outA = dotA + paperA;
      } else {
        vec2 cell = floor(dc / cellPx);
        vec2 local = fract(dc / cellPx) - vec2(0.5, 0.5);
        float diag = local.x * misc.x + local.y * misc.y;
        float halfFacet = step(0.0, diag);
        vec2 cellH = cell + vec2(halfFacet * 19.19, halfFacet * 7.7);
        vec3 p3 = fract(vec3(cellH.x, cellH.y, cellH.x) * 0.1031
                        + vec3(10.47, 10.47, 10.47));
        float pd = dot(p3, vec3(p3.y, p3.z, p3.x)
                       + vec3(33.33, 33.33, 33.33));
        p3 = p3 + vec3(pd, pd, pd);
        float h1 = fract((p3.x + p3.y) * p3.z);
        float h2 = fract((p3.y + p3.z) * p3.x + 0.371);
        float h3 = fract(h1 * 7.13 + h2 * 3.71);
        vec2 offset = vec2(misc.z, misc.w) * ((h1 - 0.5) * 2.0)
          + vec2(h2 - 0.5, h3 - 0.5) * cellPx * 0.16 * amt;
        vec2 sampleAt = destCoord() + offset;
        vec3 facetCol = sample(fg, samplerTransform(fg, sampleAt)).rgb;
        float aS = clamp(
          sample(alpha, samplerTransform(alpha, sampleAt)).r,
          0.0, 1.0);
        vec3 col = clamp(facetCol * (0.82 + 0.36 * h2)
                         + vec3(h3 - 0.5, h3 - 0.5, h3 - 0.5) * 0.08,
                         0.0, 1.0);
        col = mix(col, highlight, h1 * 0.12 * amt);
        col = mix(col, shadow, (1.0 - h2) * 0.10 * amt);
        premult = col * aS;
        outA = aS;
        float borderDist = min(
          min(local.x + 0.5, 0.5 - local.x),
          min(local.y + 0.5, 0.5 - local.y)) * cellPx;
        float edgeD = min(borderDist, abs(diag) * cellPx);
        float line = (1.0 - smoothstep(0.8, 2.2, edgeD))
          * smoothstep(0.02, 0.12, p)
          * (0.55 + 0.45 * clamp(aux, 0.0, 1.0));
        vec3 lineCol = mix(primary, highlight, 0.4);
        premult = lineCol * line + premult * (1.0 - line);
        outA = line + outA * (1.0 - line);
      }
      return vec4(premult, clamp(outA, 0.0, 1.0));
    }
    """)

  /// Neon trace: glow + up to 6 fading trail contour rings
  /// (translated bands t1...t6, copies past `count` weigh
  /// zero) behind the filmed person, bright white-hot main
  /// ring on top. Premultiplied.
  static let neonTrace = CIColorKernel(source: """
    kernel vec4 personNeonTrace(__sample fg, __sample alpha,
                                __sample band, __sample glow,
                                __sample t1, __sample t2,
                                __sample t3, __sample t4,
                                __sample t5, __sample t6,
                                vec3 primary, vec3 secondary,
                                float count, float aux,
                                float glowStrength) {
      float a = clamp(alpha.r, 0.0, 1.0);
      float glowA = clamp(glow.r, 0.0, 1.0)
        * clamp(glowStrength, 0.0, 1.0) * 0.75;
      vec3 premult = primary * glowA;
      float outA = glowA;
      float ca;
      float base = clamp(aux, 0.0, 1.0);
      ca = smoothstep(0.04, 0.55, clamp(t6.r, 0.0, 1.0))
        * step(6.0, count) * base * pow(0.62, 5.0);
      premult = primary * ca + premult * (1.0 - ca);
      outA = ca + outA * (1.0 - ca);
      ca = smoothstep(0.04, 0.55, clamp(t5.r, 0.0, 1.0))
        * step(5.0, count) * base * pow(0.62, 4.0);
      premult = primary * ca + premult * (1.0 - ca);
      outA = ca + outA * (1.0 - ca);
      ca = smoothstep(0.04, 0.55, clamp(t4.r, 0.0, 1.0))
        * step(4.0, count) * base * pow(0.62, 3.0);
      premult = mix(primary, secondary, 0.15) * ca
        + premult * (1.0 - ca);
      outA = ca + outA * (1.0 - ca);
      ca = smoothstep(0.04, 0.55, clamp(t3.r, 0.0, 1.0))
        * step(3.0, count) * base * pow(0.62, 2.0);
      premult = mix(primary, secondary, 0.15) * ca
        + premult * (1.0 - ca);
      outA = ca + outA * (1.0 - ca);
      ca = smoothstep(0.04, 0.55, clamp(t2.r, 0.0, 1.0))
        * step(2.0, count) * base * pow(0.62, 1.0);
      premult = mix(primary, vec3(1.0, 1.0, 1.0), 0.2) * ca
        + premult * (1.0 - ca);
      outA = ca + outA * (1.0 - ca);
      ca = smoothstep(0.04, 0.55, clamp(t1.r, 0.0, 1.0))
        * step(1.0, count) * base;
      premult = mix(primary, vec3(1.0, 1.0, 1.0), 0.3) * ca
        + premult * (1.0 - ca);
      outA = ca + outA * (1.0 - ca);
      premult = fg.rgb * a + premult * (1.0 - a);
      outA = a + outA * (1.0 - a);
      float b = smoothstep(0.04, 0.55, clamp(band.r, 0.0, 1.0));
      float ring = b * (0.75 + 0.25 * base);
      vec3 ringCol = mix(primary, vec3(1.0, 1.0, 1.0), 0.45);
      premult = ringCol * ring + premult * (1.0 - ring);
      outA = ring + outA * (1.0 - ring);
      return vec4(premult, clamp(outA, 0.0, 1.0));
    }
    """)

  /// Outline flash: filmed person with fill untouched; the
  /// outline ring expands narrow -> wide, brightens to
  /// white-hot and its glow swells with the Swift-resolved
  /// beat/time `flash` phase. Premultiplied.
  static let outlineFlash = CIColorKernel(source: """
    kernel vec4 personOutlineFlash(__sample fg, __sample alpha,
                                   __sample band,
                                   __sample wideBand,
                                   __sample glow, vec3 primary,
                                   vec3 secondary, float flash,
                                   float aux, float glowStrength) {
      float a = clamp(alpha.r, 0.0, 1.0);
      float f = clamp(flash, 0.0, 1.0);
      vec3 premult = fg.rgb * a;
      float outA = a;
      float glowA = clamp(glow.r, 0.0, 1.0)
        * clamp(glowStrength, 0.0, 1.0) * (0.15 + 0.85 * f) * 0.8;
      premult = primary * glowA + premult * (1.0 - glowA);
      outA = glowA + outA * (1.0 - glowA);
      float b = smoothstep(0.04, 0.55, clamp(band.r, 0.0, 1.0));
      float w = smoothstep(0.04, 0.55,
                           clamp(wideBand.r, 0.0, 1.0));
      float ring = mix(b, w, f)
        * (0.35 + 0.65 * max(clamp(aux, 0.0, 1.0), f));
      vec3 ringCol = mix(mix(primary, secondary, 0.2),
                         vec3(1.0, 1.0, 1.0), f * 0.75);
      premult = ringCol * ring + premult * (1.0 - ring);
      outA = ring + outA * (1.0 - ring);
      return vec4(premult, clamp(outA, 0.0, 1.0));
    }
    """)

  /// Stamp perforation: punch a lattice of holes along the
  /// print rect perimeter (`rect` = minX, minY, width, height
  /// in destCoord-origin space) out of a premultiplied print
  /// layer, so the plate shows through the perforations.
  static let perforate = CIKernel(source: """
    kernel vec4 personPerforate(sampler layer, vec4 rect,
                                float pitch, float radius,
                                vec2 origin) {
      vec4 c = sample(layer, samplerCoord(layer));
      vec2 local = destCoord() - origin - rect.xy;
      float safePitch = max(pitch, 4.0);
      float dx = abs(fract(local.x / safePitch + 0.5) - 0.5)
        * safePitch;
      float dy = abs(fract(local.y / safePitch + 0.5) - 0.5)
        * safePitch;
      float dTop = length(vec2(dx, local.y - rect.w));
      float dBottom = length(vec2(dx, local.y));
      float dLeft = length(vec2(local.x, dy));
      float dRight = length(vec2(local.x - rect.z, dy));
      float d = min(min(dTop, dBottom), min(dLeft, dRight));
      float hole = 1.0 - smoothstep(radius - 1.0, radius + 1.0, d);
      return vec4(c.rgb * (1.0 - hole), c.a * (1.0 - hole));
    }
    """)
}
