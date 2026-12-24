# Person Effects QA vs References

Independent QA (scorer did not implement these modes). No app code edited.
Tree: HEAD `7031129`, dirty (swarm). Polled ~09:48–10:14 UTC 2026-12-24
(60s checks); person-effect files settled by ~10:02 UTC, seam re-verified
10:14 UTC. Evidence: code/kernel audit + reference/plate images viewed +
`npm run test:poster-stencil` **19/19 pass** (TS spec only). **No device, no
simulator, no CI Swift build → picture quality UNVERIFIED; per
docs/SCOREBOARD.md §2 every axis capped ≤7.9, nothing can PASS.**

## 1. Reference rubric (what makes the three references cool)

Viewed: `87EB9D57*` (red/white grunge, black stencil figure),
`64C23F9C*` (B/W boombox/city collage, two-tone figure), `46B1F2A5*`
(black DJ silhouette over saturated bokeh). Originality rule: evoke these
qualities with original plates/params; never copy the artwork, figures,
lettering or compositions.

| # | Quality | Rubric test |
|---|---|---|
| R1 | **Person is graphic, not photographic** — solid black silhouette (DJ) or hard 2-tone stencil where face/clothes collapse to black/white shapes (other two). No mid-grey modelling, no skin tones. | At thumbnail size the person reads as a logo/shape; interior has ≤2–3 flat tones. |
| R2 | **Brutal contrast, limited palette** — B/W + ONE accent (red-pink), or black over full-saturation colour. Nothing pastel, nothing evenly lit. | Palette countable on one hand; subject vs plate luminance separation is extreme. |
| R3 | **Plate is loud, subject is quiet** — halftone dots, splatter/drips, concentric rings, stars, arrows, boombox/city/bokeh fill edges/corners; centre subject sits in comparatively clear space and wins by contrast, not detail. | Graphic energy at frame edges; subject silhouette unobstructed; no element crosses the face. |
| R4 | **Hard, print-like edges** — stencil cut edges, dot screens, splatter specks; slight roughness is character, soft photographic feather is not. | Edge looks cut/printed, not keyed; no glow halo, no semi-transparent fringe. |
| R5 | **Texture = print artefacts** — halftone dot fade, ink splatter/drips, distressed white flecks inside the black figure. | Texture is monochrome/graphic, never photographic noise. |
| R6 | **Music iconography, generic** — notes, guitar, boombox, turntables, speakers, city skyline. | Evokes music-video poster; no copied characters/branding/lettering. |
| R7 | **Poster composition** — figure large, low/central, cropped by frame; background elements scale-contrast (huge rings vs tiny stars/birds). | Works as a 9:16 poster still, not just a video frame. |

Current plates (`assets/backgrounds/posters-graphic/`, viewed): Grunge
(halftone/splatter/diagonal bands, clear centre — closest to R3/R5),
Boombox (rings/notes/city/boombox, darker/flatter than ref), DJ Party
(bokeh/headphones/turntables — direct R6/R3 echo, original). All cleaner
and more vector-flat than the references (less distress, R4/R5 weaker),
but centre-clear and original. Plates are not the problem; the person
treatment + wiring is.

## 2. Headline defect — JS↔native contract seam (P0)

Two incompatible contracts landed concurrently and **no translation layer
exists**:

- TS/storage/picker (`src/lib/posterStencil.ts:70-81`): modes
  `neon-outline`, `ink-splatter`, `echo-clone`; fields `halftoneInkColor`,
  `halftonePaperColor`, `halftoneDotSize`, `neonColor`, `neonOutlineWidth`,
  `neonGlowRadius/Intensity`, `rgbOffset`, `rgbAngle`, `posterizePalette`,
  `splatterColor`, `splatterScale` (0.25–3 multiplier), `stickerOutlineColor`,
  `stickerOutlineWidth`, `echoOffsetX/Y`, `echoOpacity`, `echoColor`.
- Swift/bridge (`PosterStencil.swift:327-336,403-411`,
  `modules/mvmt-compositor/src/index.ts` CompositePersonRender): modes
  `neon`, `splatter`, `echo`; fields `color` (primary for
  halftone/neon/splatter/sticker/echo), `midColor`, `halftoneScale`,
  `paperFill`, `outlineWidth`, `glowStrength`, `hollow`, `splitAmount`,
  `splitAngle`, `splatterScale` (4–64px cell!), `seed`, `echoOffset`,
  `echoAngle`, `echoDecay`, `shadowStrength`.
- Payload (`src/lib/backgrounds.ts:948`): spreads stored config verbatim
  behind a cast — `...bg.render` — so mismatched ids/fields reach native
  untouched. Unknown mode → `isActive == false` → stageClip falls through
  to the **normal masked composite: user picks Neon/Splatter/Echo and
  silently gets Natural** (preview and export alike). Mismatched fields →
  native record defaults silently replace the user's slider/swatch values.

Semantic divergence too, so an id-rename alone does not fix honesty:
native neon = dark/hollow interior + inside-edge band (TS/picker promise
filmed person ringed by glow); native splatter = stencil-ramp subject
(TS promises filmed person, dissolving edge); native halftone gaps show
the plate unless `paperFill` (TS promises paper); native posterize =
3-stop shadow→mid→highlight ramp (TS promises per-band palette); native
echo = offset+angle, decay 0.55^copy·0.9 (TS X/Y + opacity); sticker
gains a drop shadow TS never mentions.

## 3. Scores per mode (0–10; cap 7.9; picture UNVERIFIED)

Fidelity = to reference vibe + promised behaviour. Overall = mean.

| Mode | Fid | Vis | Perf | Stab | Overall | Evidence / why |
|---|---|---|---|---|---|---|
| silhouette | 7.5 | 7.0 | 7.9 | 7.5 | 7.5 | End-to-end wired (`color` matches); solid fill = R1/R2 exactly. Tile is a solid block (see P1-3). |
| stencil | 7.2 | 7.0 | 7.9 | 7.2 | 7.3 | 2-level, contrast 2.2, noir default = R1. No threshold/levels/invert UI; levels carry-over bug P1-4. |
| duotone | 6.8 | 7.0 | 7.9 | 7.5 | 7.3 | Wired; smooth wash is furthest from refs' hard print (R4), sunset default not ref palette. |
| halftone | 5.5 | 6.5 | 7.5 | 5.5 | 6.3 | Id matches, default black dots on plate ≈ R5; ink/paper/dot-size controls dead (field mismatch), gaps show plate not paper. |
| neon-outline | 1.0 | 1.0 | 5.0 | 2.0 | 2.3 | **P0: id mismatch → silently Natural.** Native look also ≠ promise. |
| rgb-split | 5.0 | 6.0 | 7.5 | 5.0 | 5.9 | Id matches, default 12px fringe renders; offset/angle sliders+presets dead. Weak ref link (no ref shows channel split). |
| posterize | 4.5 | 6.0 | 7.9 | 5.0 | 5.9 | Levels work; palette picker dead — always black→pink→cream ramp. |
| ink-splatter | 1.0 | 1.0 | 5.0 | 2.0 | 2.3 | **P0: id mismatch → silently Natural.** |
| sticker | 4.0 | 5.5 | 6.5 | 5.0 | 5.3 | Renders, but outline is default **black 6px** (colour/width controls dead), not promised white die-cut. Morphology+blur cost. |
| echo-clone | 1.0 | 1.0 | 5.0 | 2.0 | 2.3 | **P0: id mismatch → silently Natural.** |

## 4. Cross-cutting checks

- **No-bleed: PASS by construction (code).** Synthesised modes derive
  colour from luminance/constant only (`PosterStencil.swift` subject/
  halftone/splatter kernels); rgb-split gates each channel by its own
  offset matte; sticker/echo subject gated by centred matte; clones are
  matte-only. Solid core via MaskEdgeRefiner; despill/light-wrap off.
  Residual: edge-band luminance contamination can shift a band/dot —
  alpha-weighted to new plate, acceptable.
- **Determinism: PASS (code).** No time/random/global state; splatter hash
  = seed+cell, halftone grid canvas-anchored, px params scale by
  canvasWidth/1080. Caveat P2: frame-anchored hash/dot grid means the
  pattern is stationary while the person moves through it — splatter edge
  will crawl/shimmer temporally (device check).
- **Per-side filter slots: PASS (code).** `Transitions.swift` owns
  `posterStencils[0/1]` + `edgeRefiners[0/1]`; each renderer owns its
  refiner + purpose-keyed CIFilter cache, each purpose once per graph.
- **Failure fallback: PASS with a sting.** Kernel/filter/mask failure →
  nil → normal composite, never black/crash. But the same silent fallback
  is what makes P0 invisible to the user — no signal the effect didn't run.
- **Preview/export parity: PASS by construction, UNVERIFIED on device.**
  Same `backgroundRequestForTake` payload (editor.tsx/export.tsx), same
  stageClip both homes. Resolution-scaled params keep fractional geometry.
- **Picker thumbnails: FAIL honesty (P1-3).** Tiles overlay whole-frame
  approximations on the take thumbnail (solid block, gradient wash, tile-
  border neon ring, rectangular sticker card, horizontal posterize
  stripes) — none person-shaped; neon/splatter tiles show a filmed person
  the native modes don't produce. Code comment admits approximation;
  the user isn't told.
- **Colour controls: PARTIAL.** Swatches/presets + one slider per mode is
  the right shape; but per §2 most new-mode controls write fields native
  never reads. No free-hex picker despite "colour picker value" copy;
  stencil/duotone have no threshold/contrast/levels/invert/opacity UI
  though config+kernel support them.
- **Stored-data compat: PASS (TS), AT RISK (native decode).**
  `sanitizePersonRender` fills new fields with defaults, drops
  normal/unknown → absent (byte-identical off payload); old 3-mode
  projects upgrade cleanly. Unverified: Expo Record decoding of payloads
  carrying ~20 unknown fields — if it rejects rather than ignores, every
  effect payload fails (device/CI check D1).
- **Perf: UNVERIFIED, named risks.** Point kernels cheap; morphology
  radius up to 32·scale and blurs (neon glow σ≤24·scale, sticker shadow,
  splatter proximity σ≈0.55·cell) run full-canvas per frame, ×2 sides
  during transitions, no downscale. 4K export scale=2 doubles radii.
  Mask refinement dominates and is shared with normal mode.

## 5. Defects

**P0**
- P0-1 `src/lib/backgrounds.ts:948` + `posterStencil.ts:75,79,81` vs
  `PosterStencil.swift:329-331`: neon-outline/ink-splatter/echo-clone ids
  never match native → silently Natural in preview+export.
- P0-2 (same seam, field level) halftone ink/paper/dot-size, neon
  colour/width/glow, rgb offset/angle, posterize palette, splatter
  colour/scale, sticker colour/width, echo offset/opacity/colour are
  written by UI, never read by native; native defaults silently win
  (sticker outline black not white; posterize always pink-mid ramp).

**P1**
- P1-1 Semantic promise mismatch (neon interior, splatter subject,
  halftone paper, posterize palette, echo geometry) — fixing ids alone
  ships looks the picker/blurb don't describe.
- P1-2 `Transitions.swift:758` staged foreground is `placedFrame`, not
  light-matched `subject`; Light match slider (`BackgroundPanel.tsx:358`)
  is dead for every effect mode, including filmed-subject sticker/echo/rgb.
- P1-3 Picker tiles not person-shaped and, for neon/splatter/halftone/
  posterize, depict a different look than native renders
  (`PersonEffectPicker.tsx` EffectPreview).
- P1-4 `BackgroundPanel.tsx:107-122` mode switch carries `levels`/
  `threshold` across modes (posterize 5 → stencil becomes 5-band, no UI
  to fix); `patchRender:125` + scope=all overwrites every take's render
  config with the selected take's.
- P1-5 No bridge-contract test: 19/19 TS tests pass while 3 modes are
  dead. Add a payload-vs-record fixture test (ids + field names + ranges).

**P2**
- P2-1 Frame-anchored splatter/halftone pattern vs moving subject —
  temporal crawl risk; halftone `softness` ignored natively (fixed AA).
- P2-2 Full-res morphology/blur radii, no downscale; transition = 2× cost.
- P2-3 Stencil/duotone/halftone defaults: threshold 0.5 fixed with no UI
  will crush dark clothing/skin differently per take — needs device tuning
  vs R1 (face must survive as shape).

**P3**
- P3-1 "free hex still allowed" / "colour picker" copy with swatches only.
- P3-2 Echo native max 5 clones vs TS slider 6; rgb native max 64 vs UI 48
  (range drift, harmless once fields align).

## 6. Exact device checks needed (vs references)

- D1. CI build green, then sideload: select each of 10 modes on a take
  with a background; confirm preview actually changes (catches P0 +
  Record-decode risk) and export frame matches preview frame pixel-close.
- D2. Reference stills: silhouette + DJ Party plate vs `46B1F2A5*`
  (solid black shape, R1/R2); stencil noir + Grunge vs `87EB9D57*`
  (2-tone face readable, R1/R4); stencil/halftone + Boombox vs
  `64C23F9C*` (B/W + one accent, R2/R3). Judge thumbnail-size read.
- D3. Edge zoom 200%: hair/arms/motion — no room-colour fringe, no glow
  halo, edge hard like print (R4); Edge slider −2/0/+2 per mode.
- D4. Motion: splatter + halftone while moving — crawl/shimmer/flicker;
  stencil band flicker on face; mask temporal stability under each mode.
- D5. Controls sweep: every swatch/preset/slider visibly changes preview
  (the P0-2 checklist); Light match under sticker/echo/rgb.
- D6. Perf: preview fps 1080×1920 per mode + during a transition between
  two effect clips; export time 4K; thermal on neon/sticker/splatter.
- D7. Stored compat: pre-expansion project (silhouette/stencil/duotone)
  opens/renders identically; relaunch keeps new-mode config; scope=all
  patch doesn't clobber per-take configs.
- D8. Failure: background with no person / mask still preparing — effect
  modes degrade to raw/natural without black frames or stuck preview.
