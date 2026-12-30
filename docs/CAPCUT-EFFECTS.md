# CapCut Effects — Honest MVMT Catalog

Status date: 2026-12-30. Scope: MVMT Studio after this build.

This is a family-level map from CapCut-style effect families to what MVMT
actually does. It is **not** a claim of CapCut catalog parity. CapCut's
catalog changes by version, region, and subscription tier, and it contains
large licensed template / sticker / music libraries MVMT does not have.
MVMT is a phone-only music-video studio built around recording takes to a
song, shuffling cuts, person isolation, and export — not a general-purpose
timeline editor. Where MVMT has an equivalent, this doc names it. Where it
has only part of a family, it says "partial" and names the missing part.
Where it has nothing, it says so in §7 rather than implying a roadmap.

## 0. Counting rules (so the numbers mean something)

- **Real / shipped** means all of: a catalog entry, a native render kernel,
  a builder route that reaches it, and the same parameters driving preview
  and export. A picker entry, a stored id, or a preview-only approximation
  does not count.
- **Designed / PREVIEW** entries are not counted in any total below. If an
  entry in this doc is found at merge time to lack a kernel or a route, it
  must be demoted to PREVIEW in the picker and removed from the count —
  the doc follows the registry, never the other way round.
- **Natural / Original / None** entries are not counted as effects.
- Names below are MVMT names. A shared name with a CapCut effect (e.g.
  "Glitch") means the same *kind* of effect, not the same preset, assets,
  or quality.
- Deterministic shader effects are never called "AI" in the app or here.
  Person isolation is on-device segmentation; everything built on it is
  compositing, not generation.
- Code-audited "real" is not a device verdict. Preview/export parity and
  performance on a phone are only proven by testing on the phone.

## 1. Totals after this build

| Family | Count | Notes |
| --- | ---: | --- |
| Transitions | **74** | 54 existing, all real (§3.1) + 20 new (§3.2) |
| Person modes | **41** | Excludes Natural; 42 picker entries with it (§4) |
| Sustained video effects | **73 new** | 63 sustained whole-frame + 10 Animation in/out (§5) |
| Auto presets | **46** | Plus placement rules (§6) |
| Looks (grades) | 20 | Plus Original = 21 picker entries; no Look = no grade |
| Rhythm modes | 4 | Fast Cuts, Fast–Slow–Fast, Repeat, Stutter |

These families overlap by design and must not be added together into a
single marketing number: the same visual idea (e.g. halftone, neon trace,
freeze ghost) can exist as a transition, a person mode, and a sustained
effect, because each answers a different question — what happens *between*
cuts, what happens *to the person*, and what happens *to the whole frame
for the whole cut*.

## 2. Family map: CapCut → MVMT

| CapCut family | MVMT status | MVMT equivalent / gap |
| --- | --- | --- |
| Transitions | **Shipped** | 74 (§3): classic, music-native, and person-masked kinds. Masked kinds need a detected person and degrade to a disclosed fallback without one. |
| Video effects (sustained) | **Shipped** | 73 new effects (§5): 63 sustained whole-frame effects applied per cut for its duration, plus 10 Animation in/out windows; intensity-controlled, stackable per cut. Not CapCut's licensed effect library. |
| Body / person effects | **Shipped, different shape** | 41 person modes (§4) built on person isolation: outlines over the untouched original first, fill/poster treatments, clones/insets, print treatments. No body-reshaping or beauty retouch (§7). |
| Filters | **Shipped** | 20 Looks + Original. Manual only — no Look selected means no grade at all, in preview and export alike; Auto presets never add a Look. |
| Adjust (brightness, contrast, …) | **Partial** | Look parameter space: brightness, contrast, saturation, exposure, temperature, vibrance, sharpen, vignette, with intensity. No HSL mixer, curves, or colour wheels. |
| Animation (in / out / combo) | **Partial** | 10 Animation in/out effects (§5.8) windowed to a cut's start/end, transitions on boundaries, lyric animations for text, keyframes for parameter motion (§2.1). No CapCut-style combo-animation catalog. |
| Keyframes | **Shipped, narrow** | Sparse tracks for speed, person scale, effect intensity, poster glow/depth, edge, light match, with linear / ease-in / ease-out / ease-in-out / hold. No position/rotation/scale keyframing of arbitrary layers, because there are no arbitrary layers. |
| Mask | **Partial, person-only** | Person isolation mask with per-cut mode, masked/unmasked swap per cut, background replacement at variable opacity. No shape masks, brush masks, or mask feather/expansion controls of the CapCut kind. |
| Chroma key / green screen | **Not implemented — by design** | Deleted deliberately. Person isolation replaces it; do not re-add or describe MVMT as having chroma key. |
| Background removal / replacement | **Shipped** | Person cut-out over poster/animated backgrounds, variable background opacity, outline-only over the original room. Backgrounds are MVMT's own poster set, not a stock catalog. |
| Overlay / picture-in-picture | **Partial** | Inset/clone person modes and inset transitions put the same clip inside itself. No arbitrary second-media overlay track (no importing a video/photo as a floating layer). |
| Text | **Partial** | Lyrics system: detected/edited lyric lines, fonts, colours, word modes (stagger / karaoke / typewriter), animation categories. No general free-text/title track and no text-template catalog. |
| Auto captions | **Partial** | On-device transcription feeds *lyrics* timed to the song. Not a general speech-caption track with caption templates. |
| Stickers / GIFs | **Not implemented** | No sticker or GIF catalog (§7). Sticker-*style* person treatments (die-cut outline, peel) exist; that is not a sticker library. |
| Audio: music / SFX library | **Not implemented** | No licensed music or sound-effects catalog (§7). MVMT works on the user's song: region picking, mix & master, auto EQ, loudness. No voice-effect catalog is claimed here. |
| Speed | **Partial** | Speed keyframes 0.25×–2× plus rhythm modes (fast cuts, repeat, stutter). No optical-flow slow motion, no freeze-frame tool, no reverse (§7). |
| Canvas / aspect ratio | **Shipped** | 9:16, 16:9, 4:5, 1:1, 21:9 framing with safe zones. No canvas-background blur/colour fill catalog beyond framing + backgrounds. |
| Templates | **Not implemented** | No template catalog, no "use template" flow (§7). Auto presets (§6) are the nearest thing and are not templates: they restyle *your* cuts, they do not supply footage, text, or music. |
| Retouch / beauty | **Not implemented** | No skin smoothing, makeup, hair colour, face or body reshape (§7). |
| AI tools | **Not implemented** | No AI stylize, expand, remove, relight, or face swap (§7). Person isolation is segmentation, not a generative AI feature, and is not labelled AI in the app. |

### 2.1 How the layers stack

Intended render order for one cut, so families compose predictably:

1. Background plate (original room, or poster/animated background at its
   chosen opacity).
2. Person layer with its person mode (§4) — outline modes draw over the
   untouched original; fill modes replace the person's pixels.
3. Sustained whole-frame video effect (§5) over the composited cut.
4. Look grade (§2, Filters) — only if a Look is selected.
5. Lyrics on top.
6. The transition (§3) blends the finished frames on either side of a
   boundary, except masked/background-continuity modes, which transition
   the person layer over a held background.

If the merged implementation stacks differently, fix this section to match
the code and note the change — preview must show the real stack either way.

## 3. Transitions — 74

A transition lives on the boundary into a cut, centred on that boundary,
and never changes total timeline length, cut starts, or song sync.

### 3.1 Existing 54 — all real after this build

Classic (23): Cross Dissolve, Dip, Whip Pan, Zoom Blur, Spin, Slide,
Push, Wipe, Iris, Glitch, RGB Split, Film Burn, Light Leak, Morph Warp,
Kaleidoscope, Pixelate, Swirl, Page Curl, Photo Polaroid, Photo Stamp,
Photo Stack, Torn Paper, Sticker Peel.

Music-native (21): Beat Drop Zoom, Bass Shake, Lyric Swipe, Strobe Cut,
Vinyl Spin, Tape Rewind, Neon Trail, Mirror Flip, Prism Split, Echo
Ghost, Tempo Ramp, Flash Burst, Split Wipe, Shutter, Scribble Wipe,
Inset Zoom, Chalk Sketch, Ink Splash, Halftone Dissolve, Mirror Shard,
Film Strip.

Person-masked (10): Occlusion Wipe, Location Jump-Cut, Outline Flash,
Hearts Burst, Freeze Ghost, Clone Split, Silhouette, Neon Trace, Spray
Stencil, Echo Step Print. These read the person mask; without a detected
person they degrade to a disclosed fallback, never a black frame.

Note on names: Tape Rewind and Vinyl Spin are transition *looks*. They do
not reverse the footage (§7). Freeze Ghost freezes ghost *echoes* of the
subject; it is not a freeze-frame tool (§7).

### 3.2 New 20 in this build

Clock Wipe, Blinds, Checkerboard, Heart Wipe, Star Wipe, Diagonal Slide,
Stretch Squeeze, Roll, Bounce Drop, Swing, Door Split, Zoom Rotate, TV
Off, Confetti Burst, Bokeh Dissolve, Smoke Dissolve, Ripple, Fisheye
Warp, Cube Fold, Gradient Blur Wipe.

Cube Fold is a 2.5D fold built from 2D transforms and shading. It is
**not** a true 3D cube mesh with perspective-correct side faces (§7),
and must not be described as one.

**Total: 54 + 20 = 74.**

## 4. Person modes — 41

Per-cut treatments of the isolated person. Outline modes over the
untouched original video are the centre of the feature; background
replacement is the smaller, specific option. Natural (person as filmed)
is the 42nd picker entry and is not counted.

Outline over original (13): Neon, Hearts, Chalk Outline, Scribble,
Doodle, RGB Outline, Dotted Contour, Flame Outline, Electric Outline,
Sparkle Trail, Outline Pulse, Neon Trace, Outline Flash.

Fill / poster treatment of the person (16): Silhouette, Stencil, Duotone,
Halftone, RGB Split, Posterize, Splatter, Sticker, Silhouette Flash,
Torn Paper, Sticker Peel, Chalk Sketch, Ink Splash, Halftone Fade,
Mirror Shard, Spray Stencil.

Clone / inset / echo (9): Echo, Freeze Ghost, Recursive Inset, Inset
Clone, Twin Clone, Triple Clone, Mirror Clone, Film Strip, Echo Print.

Print / photo (3): Polaroid, Photo Stamp, Photo Stack.

**Total: 13 + 16 + 9 + 3 = 41.** Several modes carry parameter presets
(palettes, ink colours, glow colours, offsets); presets are variations of
a mode, not additional modes, and are not counted separately. Masked and
unmasked versions of the same cut are swappable per cut. Person modes are
also usable as Auto-preset pattern steps (§6) and, for the masked kinds,
as transitions (§3.1).

## 5. Sustained video effects — 73 new

Whole-frame effects carried as a stack on a cut (as opposed to
transitions, which live on a boundary, and person modes, which only
touch the person). Sustained effects run for the whole cut by default;
Animation effects (§5.8) run in a short window anchored to the cut start
or end. Each takes a universal intensity (0–1) plus effect-specific
parameters, and a seed assigned when applied — never re-rolled by
shuffle or render — so glitch/particle layouts are stable frame-for-frame
between preview and export. All are deterministic shader/compositing
effects: none is generative, and the colour family is maths, not AI
stylize (§7).

### 5.1 Motion (14)

Shake, Repeat Shake, Zoom Pulse, Zoom Punch, Bounce, Swing, Float, Spin
Loop, Ken Burns, Whip Move, Pulse, Heartbeat, Jitter, Wobble.

### 5.2 Glitch (8)

RGB Split, Chromatic, Glitch Blocks, Datamosh, Signal Roll, Strobe,
Negative Strobe, Flash Pulse.

### 5.3 Retro (4)

VHS, Scanlines, Film Grain, Halftone.

### 5.4 Color (9)

Glow, Dreamy Blur, Thermal, Negative, Posterize, Duotone, Hue Cycle,
Solarize, X-Ray.

### 5.5 Distort (14)

Fisheye, Bulge, Pinch, Swirl, Wave, Ripple, Kaleidoscope, Mirror Split,
Four Screens, Mosaic, Stretch, Squeeze, Tilt Shift, Radial Blur.

### 5.6 Particles (11)

Hearts, Stars, Confetti, Snow, Rain, Sparkles, Bokeh, Embers, Bubbles,
Petals, Dust. Procedural overlays generated in the shader — not a
sticker/GIF catalog and not stock footage (§7).

### 5.7 Overlay (3)

Vignette, Light Leak, Speed Lines.

### 5.8 Animation in/out (10)

Fade In, Zoom In, Slide In, Spin In, Bounce In, Glitch In, Fade Out,
Zoom Out, Slide Out, TV Off.

**Total: 14 + 8 + 4 + 9 + 14 + 11 + 3 + 10 = 73** (63 sustained +
10 Animation windows). The registry (`src/lib/videoEffects.ts`) is the
source of truth (§0): if a kind lands without a native kernel it must be
badged in the picker and removed from this count, never silently
substituted with another effect.

## 6. Auto presets — 46, and placement

One tap in Editor → Auto applies a whole vibe across the existing cuts:
a varied transition combo, a shuffle pace, an optional rhythm mode, and
— on outline presets — a per-cut person-mode pattern. Auto presets add
effects only: **no Look is ever applied**, footage stays raw unless the
user picks a Look separately.

The 46: Smooth, Hype, Glitch, Dreamy, Raw, Poster Pop, Neon Nights,
Doodle Pop, Freeze Frame, Sparkle, Inset Flash, Clone Pop, Sticker Book,
Ink Doodle, Clone Echo, Outline Neon, Midnight Drive, Tape Deck, Bedroom
Pop, Strobe Heart, Paper Cuts, Mirror Room, Static Bloom, Chalk Dust,
Bass Face, Polaroid Summer, Ink Rain, Clone Army, Neon Rain, Ghost Loop,
Sticker Slap, Halftone Hero, Echo Chamber, Film Strip Raw, Spray Can,
Heart Attack, Inset World, Outline Only, Silhouette City, Doodle Diary,
Electric Boy, Freeze Pop, Kaleido Kid, Vinyl Rewind, Flash Photo, Raw
Energy.

"Freeze Frame" and "Freeze Pop" are preset names built from freeze-ghost
person modes and flash transitions. They do not freeze a frame (§7).

### Placement rules

A placement is one preset applied to a scope: the whole cut, a named set
of cuts, or a timeline frame range snapped outward to whole cuts.
Placements stack in apply order — where scopes overlap, the later
placement's fields win — so different vibes can cover different stretches
of the same timeline. Re-tapping the identical placement on top of the
stack is a no-op (idempotent); the same placement applied again after
another one is a genuine new layer.

- **Transitions** are placed on cut boundaries: in whole-cut mode the
  preset's transition pattern cycles across every boundary except the
  first cut, which has no entry boundary. In scoped mode the pattern
  phase is local to the range: the first in-scope cut takes the preset's
  main transition on its entry boundary, and interior cuts cycle from
  step 1.
- **Person/outline modes** are placed on cuts: the pattern cycles by cut
  index including the first cut; a `null` step is an explicitly clean
  original-room cut, not a missing value.
- **Pace** (shuffle frequency) and **rhythm mode**, where a preset
  carries them, are whole-cut choices; a scoped placement restyles its
  cuts only and does not re-cut the timeline.
- Placement is deterministic: patterns cycle by index and transition
  seeds derive from preset + range + cut start, so re-applying a preset
  to the same scope gives the same result in preview, export, and undo.
  Segment timing, source ranges, take assignment, and song sync are never
  touched, and cuts outside a scoped range are returned verbatim — an
  empty or invalid scope applies to nothing, never silently to everything.
- **Overrides win over placement:** a locked boundary is never
  overwritten in either mode; in scoped mode a cut whose mask the user
  turned off keeps its mask layer verbatim; and with preserve-overrides,
  existing per-cut transitions and person-mode choices are kept. After
  applying, any single cut can be hand-changed; only that cut changes.
  Undo takes the whole preset back.
- Presets without a person-mode pattern leave person fields untouched —
  applying one never silently strips a mask effect the user placed, which
  is what lets a transition-only placement stack over an earlier outline
  placement.

## 7. NOT implemented — honest list

None of the following exists in MVMT after this build. Do not describe
any of them as shipped, in the app, in release notes, or to users. Near
neighbours that *do* exist are named so the gap is precise.

- **AI stylize** (generative restyle, e.g. anime/cartoon conversion).
  Nearest: deterministic colour effects (§5.4) and poster
  person modes (§4). Not the same thing.
- **AI expand / outpaint** (generating picture beyond the frame edges).
  Nearest: aspect framing crops/fills (§2); nothing is generated.
- **AI remove** (object/person removal with inpainting). Nearest: person
  isolation replaces the *background*; it cannot erase an object from the
  room and invent what was behind it.
- **AI relight** (re-lighting the subject/scene). Nearest: light-match
  for compositing the person over a background, and Look grades. Neither
  relights the scene.
- **Face swap.** Nothing nearest; not planned in this catalog.
- **Makeup / beauty retouch** (skin smoothing, virtual makeup, teeth,
  eye tools). Nothing nearest.
- **Hair colour** change. Nothing nearest; person fill modes recolour
  the whole silhouette, not hair.
- **Body reshape** (slim/stretch/height/face shape). Person scale is a
  uniform composite scale, not reshaping.
- **Optical-flow slow motion** (frame interpolation for smooth slow-mo).
  Speed keyframes (0.25×–2×) retime existing frames only; below the
  recorded frame rate, motion will step.
- **True 3D cube mesh** transition (perspective geometry with real side
  faces). Cube Fold (§3.2) is a 2.5D approximation.
- **Template catalog** (CapCut-style templates with supplied footage,
  text, and music). Auto presets (§6) restyle the user's own cuts only.
- **Sticker / GIF catalog.** Procedural particle effects (§5.6) and
  sticker-style person modes (§4) are not a sticker library.
- **Music / sound-effects catalog** (licensed tracks, SFX, voice
  effects). MVMT processes the user's song; it supplies none.
- **Freeze-frame tool** (hold one frame as a still segment). Not shipped:
  Freeze Ghost echoes, Freeze Frame / Freeze Pop presets, and Frame
  Stutter are looks, not a freeze tool.
- **Reverse** (play a clip backwards). Not shipped: Tape Rewind / Vinyl
  Rewind are transition/preset looks; footage always plays forwards.
- **Chroma key.** Deleted by design (§2); person isolation is the
  replacement, and the app must not claim green-screen support.

Also partial, and therefore not to be claimed as full equivalents:
general text/title tracks, general auto captions, arbitrary-media
overlay/PIP, shape/brush masks, per-clip in/out/combo animation catalog,
HSL/curves colour tools, and CapCut-style speed-curve editing (§2).

## 8. Maintenance

When an effect, transition, person mode, or preset is added, removed, or
demoted to PREVIEW, update the matching list and total here in the same
change. A count in this doc that disagrees with the registry is a bug in
whichever one is wrong — fix it before release, and never resolve the
disagreement by rounding the smaller number up.
