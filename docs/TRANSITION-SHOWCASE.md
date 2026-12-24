# Transition Showcase — frame QA reference

Date: 2026-12-24. Companion to `docs/TRANSITION-ENGINE.md` (the spec)
and `src/lib/transitions.ts` (the catalog — the source of truth for
every number below). This doc is the human showcase: what each
transition looks like at progress **0 / 0.5 / 1**, its parameters, and
where it earns its place. Best-use notes are editorial guidance, not
catalog data.

**Status, honestly:** 30 catalog transitions (18 classic + 12
music-native) plus 2 masked-native = **32 entries**. Only **Dip** and
**Cross Dissolve** render in the native compositor today
(`kernelStatus: 'shipped'`); the other 30 are designed, parameterised
contracts (`'designed'`) whose frame maths is unit-tested here so each
kernel lands against a fixed spec. In the composition request a
designed kind currently rides as `transitionInStyleKind` with a
same-width crossfade fallback in `transitionInKind` — never a silent
hard cut. The picker must stay gated on `kernelStatus`.

Run the QA: `npm run test:transitions` (`tests/transitions.test.cjs`).

## The frame model (every transition, no exceptions)

A transition of full width `2h` frames is centred on its boundary
frame `B` and occupies the half-open window **[B−h, B+h)** on the
30fps editing grid. Progress is a pure function of integer frame:
`p = (f − (B−h)) / 2h`. It never moves a segment start, the total
length, or the song — total-length invariance is asserted for every
catalog kind on a real EDL in the tests.

| Frame | Progress | What you see |
|---|---|---|
| `B−h−1` | — (outside) | Pure outgoing shot. No bleed of the next cut. |
| `B−h` | 0 | Exactly the outgoing composited frame (identity endpoint). |
| `B` | 0.5 | The boundary frame: eased mix at its midpoint value, envelope `sin(πp)` = 1 — peak-at-boundary effects (dip, whip, beat drop, strobe, location jump) hit maximum exactly here, on the musical accent. |
| `B+h−1` | `(2h−1)/2h` | Last blended frame, almost pure incoming. |
| `B+h` | — (outside) | Pure incoming shot. No one-frame flash of the old cut. |

Easing shapes the mix (`applyEasing`): linear / ease-in / ease-out /
ease-in-out / snap. All easings are identity at p=0 and p=1, monotonic
(no reversal = no flicker), and bounded per frame step; the envelope
is 0 at both ends, single-peaked at the boundary. Eased midpoint
values: linear 0.5, ease-in 0.125, ease-out 0.875, ease-in-out 0.5,
snap 0.5. Adjacent windows are clamped non-overlapping, so no frame
is ever inside two transitions; a window clamped under 1 frame drops
to a hard cut rather than freezing a frame.

Durations are full window width in frames, clamped per entry inside
the global [2, 90] (stored EDL widths clamp to [4, 90] globally, then
the entry range narrows). Handles clamp the effective half-width:
kernels that need pre/post-roll narrow symmetrically when a take has
none; dip, strobe and location jump need no handles and never shrink.

## Classic (18)

| Transition | 0 → 0.5 → 1 | Params (default [range]) | Best use |
|---|---|---|---|
| **Cross Dissolve** `cross-dissolve` · shipped · 15f (4–90) · ease-in-out | Outgoing melts into incoming; half-and-half on B | `gamma=1 [0.5..2]` | Same-setup takes, calm sections, continuity. The default smooth cut. |
| **Dip** `dip` · shipped · 12f (4–60) · ease-in-out · peaks at B · no handles | Fades out to black/white by B, back in after | `color=black {black\|white}`, `hold=0 [0..0.6]` | Phrase endings, breaths, structural moments. White for drops/high-key. |
| **Whip Pan** `whip-pan` · 9f (4–24) · snap · peaks at B | Both shots translate through each other, directional blur max on B, slight overshoot settle | `direction=left {left\|right\|up\|down}`, `blur=0.8 [0..1]`, `overshoot=0.06 [0..0.3]` | Head-turn matches, high-energy cuts. Match direction to movement. |
| **Zoom Blur** `zoom-blur` · 12f (4–30) · snap · peaks at B | Radial zoom through blur; outgoing punches past camera, incoming lands | `direction=in {in\|out}`, `zoom=1.8 [1.1..3]`, `blur=0.7 [0..1]` | Punch-ins on a lyric/beat; `out` for reveals. |
| **Spin** `spin` · 12f (6–36) · ease-in-out · peaks at B | Frame rotates through blur, swaps at peak on B | `direction=clockwise {clockwise\|counter}`, `turns=0.5 [0.25..2]`, `blur=0.6 [0..1]` | Playful/dance moments. Half a turn is the tasteful default. |
| **Slide** `slide` · 12f (4–45) · ease-in-out · incoming handle only | Next shot slides over the last like a card, outgoing drifts with parallax | `direction=left`, `parallax=0.15 [0..0.5]`, `softness=0.05 [0..1]` | Following gaze/movement; graphic but gentle. |
| **Push** `push` · 12f (4–45) · ease-in-out | Next shot shoves the last off screen, locked together | `direction=left`, `gap=0 [0..0.1]` | Stronger than Slide; outfit/setup changes. |
| **Wipe** `wipe` · 15f (4–60) · ease-in-out | Clean (optionally angled) edge sweeps the new shot across | `direction=left`, `angle=0 [-45..45]`, `softness=0.08 [0..1]`, `border=0 [0..0.05]` | Graphic cuts between setups; angle for style. |
| **Iris** `iris` · 18f (6–60) · ease-in-out | Aperture opens from centre on the new shot (or closes, inverted) | `shape=circle {circle\|diamond\|rectangle}`, `softness=0.1 [0..1]`, `invert=false` | Spotlighting the subject, vintage flavour. |
| **Glitch** `glitch` · 9f (3–24) · linear · peaks at B | Seeded slices jump + RGB split, density max on B, locks in clean | `intensity=0.7 [0..1]`, `slices=18 [4..48]`, `rgbOffset=0.4 [0..1]` | Electronic drops. Same seed = same glitch every render. |
| **RGB Split** `rgb-split` · 9f (3–30) · snap · peaks at B | Channels tear apart along an angle, snap back together | `offset=0.5 [0..1]`, `angle=0 [0..360]` | Beat hits without a full glitch. |
| **Film Burn** `film-burn` · 15f (6–45) · ease-in-out · peaks at B · frame-only bg modes | Burn field eats the frame from the edges, warm blowout + grain | `intensity=0.7 [0..1]`, `warmth=0.7 [0..1]`, `grain=0.3 [0..1]` | Retro sections, deliberate damage. |
| **Light Leak** `light-leak` · 18f (6–60) · ease-in-out · peaks at B · frame-only bg modes | Coloured leak washes across, additive, clears on the new shot | `hue=warm {warm\|red\|teal\|violet}`, `intensity=0.6 [0..1]`, `direction=right` | Nostalgic, sunlit passages. |
| **Morph Warp** `morph-warp` · 18f (8–60) · ease-in-out · peaks at B · frame-only bg modes | Image liquefies (bulge + flow) and re-forms; displacement 0 at endpoints | `strength=0.55 [0..1]`, `bulge=0.3 [-1..1]` | Dreamy same-framing morphs. No ML — displacement field. |
| **Kaleidoscope** `kaleidoscope` · 24f (12–60) · ease-in-out · peaks at B · frame-only bg modes | Frame folds into a turning mandala, unfolds as the next shot | `segments=8 [4..16]`, `rotation=0.5 [0..1]`, `zoom=0.4 [0..1]` | Psychedelic peaks. Long default — it needs the time. |
| **Pixelate** `pixelate` · 12f (4–36) · ease-in-out · peaks at B | Blocks grow to abstract at B, resolve into the next shot | `block=0.7 [0..1]`, `dither=false` | Retro/game flavour. |
| **Swirl** `swirl` · 18f (8–45) · ease-in-out · peaks at B · frame-only bg modes | Centre twists into a vortex, unwinds as the next shot | `direction=clockwise`, `strength=0.6 [0..1]`, `radius=0.9 [0.2..1.5]` | Dizzy/playful; gentler than Spin. |
| **Page Curl** `page-curl` · 18f (8–45) · ease-in-out · frame-only bg modes | Shot peels away from a corner (2.5D approximation) | `corner=bottom-right {4 corners}`, `curl=0.5 [0..1]`, `shadow=0.5 [0..1]` | Scrapbook/storybook sections. |

## Music-native (12)

| Transition | 0 → 0.5 → 1 | Params (default [range]) | Best use |
|---|---|---|---|
| **Beat Drop Zoom** `beat-drop-zoom` · 12f (4–30) · snap · peaks at B | Slow push, then slam zoom + shake + flash exactly on B | `zoom=2 [1.1..3]`, `shake=0.35 [0..1]`, `flash=0.25 [0..1]` | The drop. Boundary must already sit on it — the engine never moves it. |
| **Bass Shake** `bass-shake` · 12f (4–36) · linear · peaks at B | Seeded damped rattle (translation + rotation + RGB), swaps at B | `amplitude=0.5 [0..1]`, `frequency=1.5 [0.5..4]`, `rgbOffset=0.2 [0..1]` | Bass-heavy bars. Reduce-Motion substitution applies (spec §9). |
| **Lyric Swipe** `lyric-swipe` · 9f (3–24) · snap | Glowing band sweeps with the lyric line into the next shot | `direction=left`, `trail=0.6 [0..1]`, `followLyric=true` | Lyric-led cuts; band tracks the active line, centre fallback. |
| **Strobe Cut** `strobe-cut` · 8f (2–18) · linear · peaks at B · no handles | Hard flashes alternate the two shots, lock to incoming at window end | `flashes=3 [1..6]`, `duty=0.5 [0.1..0.9]`, `invert=false` | Strobe accents, short only. Photosensitivity cap + picker note (spec §9). |
| **Vinyl Spin** `vinyl-spin` · 18f (8–45) · ease-in-out · peaks at B · frame-only bg modes | Spins up like a record with wobble, scratch-settles into the next | `direction=clockwise`, `turns=1 [0.5..3]`, `wobble=0.3 [0..1]` | DJ/vinyl flavour. Video-only — no audio pitch effect. |
| **Tape Rewind** `tape-rewind` · 12f (4–30) · linear · peaks at B | Tracking band + speed streaks; outgoing streaks out, incoming in | `intensity=0.65 [0..1]`, `tracking=0.5 [0..1]`, `streaks=0.6 [0..1]` | Rewind jokes, retro sections. |
| **Neon Trail** `neon-trail` · 15f (6–45) · ease-in-out · frame-only bg modes | Multi-tap after-images, hue-tinted, taps cross the boundary | `hue=teal {teal\|magenta\|violet\|amber}`, `trail=0.6 [0..1]`, `glow=0.6 [0..1]` | Night/neon footage, motion trails. Multi-tap sampling, never a feedback buffer (seek-safe). |
| **Mirror Flip** `mirror-flip` · 12f (4–36) · ease-in-out · peaks at B · frame-only bg modes | Frame folds over its mirror axis into facets, unfolds | `axis=vertical {vertical\|horizontal}`, `segments=2 [2..8]` | Symmetrical compositions, dance. |
| **Prism Split** `prism-split` · 15f (6–45) · ease-in-out · peaks at B · frame-only bg modes | Seeded glass facets refract with colour dispersion, resolve clean | `facets=9 [3..24]`, `dispersion=0.5 [0..1]`, `rotation=0.4 [0..1]` | Sparkly peaks; subtler than Glitch. |
| **Echo Ghost** `echo-ghost` · 15f (6–45) · ease-out (eased 0.5 = 0.875) | Ghost copies echo out with decaying alpha, settle early | `echoes=3 [1..6]`, `spacing=0.45 [0..1]`, `mode=scale {scale\|drift\|time}` | Performer echoes; strongest masked over a continuity background. |
| **Tempo Ramp** `tempo-ramp` · 24f (8–60) · ease-in-out · peaks at B | Time stretches to `slow`, snaps back to tempo; endpoints exact | `slow=0.35 [0.1..1]`, `snap=0.7 [0..1]` | Half-time feels. Monotonic remap, handles required, total length exact. |
| **Shutter** `shutter` · 12f (4–36) · snap · peaks at B | Slats snap shut on outgoing, reopen on incoming; swap while shut | `slats=8 [1..24]`, `direction=horizontal {horizontal\|vertical}`, `stagger=0.35 [0..1]`, `softness=0.06 [0..1]` | Rhythmic, camera-shutter reveals. |

## Masked-native (2) + background cases

Masked = person-masking background ("green screen"): the subject is
cut out and composited over a location/poster/user background **per
clip first**; the transition then blends finished frames. The five
background modes say which layer transitions and which holds:

| Mode | Background | Person | Reads as |
|---|---|---|---|
| `with-clip` (default) | transitions with its clip | transitions with its clip | Ordinary transition between two finished shots. Always correct. |
| `continuity` | **one shared background**, timeline phase, rendered once | transitions over it | Same location holds perfectly still — no loop restart, drift jump, or double-exposed room. |
| `person-only` | incoming background already in place | transitions over it | You arrive in the new location first, then the performer swaps. |
| `background-only` | transitions behind the performer | hard-cuts at B | The world morphs around a performer who cuts cleanly on the beat. |
| `background-cut` | hard-switches exactly on B | transitions (or holds) | Location jump-cut. |

Resolution (`resolveBackgroundMode`) degrades **toward `with-clip`**
with a reason, never toward black or the wrong location: unsupported
mode for the transition (full-frame warps — kaleidoscope, morph,
swirl, page curl, film burn, light leak, vinyl, neon, mirror, prism —
honour only `with-clip` + `continuity`, whole-frame), neither side
masked (`needs-mask`), mask cache not ready (`mask-not-ready`),
`continuity` but backgrounds differ (`backgrounds-differ` — never
strand a performer in the other side's location), `background-cut`
with only one side masked (`needs-mask` — the unmasked room would
jump too). One-sided masking in `with-clip` needs no special case:
the unmasked side's finished frame is its footage.

| Transition | 0 → 0.5 → 1 | Params (default [range]) | Best use |
|---|---|---|---|
| **Occlusion Wipe** `occlusion-wipe` · 15f (4–45) · ease-in-out · mask: either side · default bg `continuity` | Your silhouette (dilated, feathered) is the wipe shape; reveal completes to full frame at p=1 even if you exit frame | `reveal=outgoing {outgoing\|incoming}`, `direction=left`, `feather=0.25 [0..1]`, `grow=0.4 [0..1]`, `edgeGlow=0 [0..1]` | Walk through yourself into the next take. Same room + continuity is the strongest form. Fallback: `wipe`. |
| **Location Jump-Cut** `location-jump-cut` · 4f (2–12) · linear · peaks at B · no handles · mask: both sides · default bg `background-cut` | Background A until B, background B from B — single-frame switch, never a blend; optional scale punch/flash envelope around it | `punch=0.06 [0..0.3]`, `flash=0 [0..1]`, `holdPerson=false` | Hold the pose, the world jumps on the beat. Chained A→B→A resolves per boundary; returning location resumes timeline phase. Fallback: `dip`. |

Inspector boundary settings ride the same contract: an explicit
`kind: 'none'` hard cut can still carry `backgroundMode: 'continuity'`
(stable location) and/or `locationJumpCutOnBeat` (location swaps on
the nearest beat frame, offset reported in the request) — boundary
settings are a property of the boundary, not of the effect. Feather
and light-match ride the request untouched; the transition layer
never re-treats the mask edge, so the edge cannot pump or flicker
across the window.

**Continuity vs jump-cut, in one line each:** continuity = the world
(and/or performance) holds while one layer changes — cross dissolve,
occlusion wipe over continuity, stable location; jump-cut = the
switch itself is the accent — location jump-cut, strobe, whip, and
Auto mode's refusal to transition a seamless same-take boundary at
all (there is no cut to hide), while a same-take source jump may earn
a short masking dissolve.

## Auto mode (deterministic)

Two deterministic layers, no `Math.random`, no wall clock anywhere:

- **Per-boundary Auto flag** (`resolvedTransitionKind`): the kind is a
  hash pick seeded by incoming segment id + take, rotating through
  cross-dissolve / whip-pan / zoom-blur / slide / beat-drop-zoom /
  dip / push / glitch — never `none`. Same boundary, same pick,
  across renders, restarts, preview and export. Turning Auto off
  stores the resolved kind, so the picture doesn't change.
- **Auto planner** (`planAutoTransitions` / `applyAutoTransitions`):
  feature-scored per boundary (energy, beat/phrase position, take
  change, lyric boundary, neighbour length, clustering) with a seeded
  density roll; defaults to shipped kinds (dip/crossfade), wider
  candidate set via `allowedKinds`. Starts land on the beat/half-beat
  grid or the boundary stays a hard cut. Hard gates no seed overrides:
  seamless same-take (continuity), mid-lyric at energy, too-short
  neighbours. Same seed + same EDL ⇒ byte-identical plan; applying it
  changes only `transitionIn` fields — starts, durations, sources,
  audio and `totalFrames` are untouched. Shuffle never invents
  transitions; Auto is an explicit opt-in (spec §9).

## QA matrix (what the tests assert)

`tests/transitions.test.cjs` — deterministic frame QA, no device:

1. **Catalog completeness:** 18 + 12 = 30, +2 masked = 32; unique
   ids; every field sane; fallback exists and differs; ≤3 primary
   params; param defaults inside ranges; only dip + cross-dissolve
   shipped; legacy `dip`/`crossfade` alias correctly.
2. **Progress 0 / 0.5 / 1:** easing identity endpoints + exact
   midpoints for every entry; envelope 0/1/0; resolved defaults
   complete; frame sampler at B−h / B / B+h.
3. **No bleed / no flicker:** half-open windows (frame before and at
   window end are pure footage); easing monotonic with bounded
   adjacent-frame steps; envelope single-peaked; short middle cut
   clamps both windows with no frame in two transitions; every
   catalog kind windows inside its neighbours on a real EDL with no
   fields leaking into adjacent clips.
4. **Duration clamp:** per-entry range inside global [2, 90], NaN →
   default, fractional rounds, unknown kind drops; param clamp /
   enum / boolean / unknown-key sanitisation; seed stability.
5. **Handle clamp:** both/out/in/none needs, zero handles kill the
   window, speed-divided budgets, sliver neighbours.
6. **Total-length invariant:** manual, Auto-planned and every
   catalog kind — starts, durations, sources, song and `totalFrames`
   identical before/after; request clip durations unchanged.
7. **Auto determinism:** same seed + EDL ⇒ identical plan across
   runs, byte-identical applied EDL, input unmutated, beat-aligned
   starts, even widths in [6, 30], windows equal planned windows and
   never overlap; continuity (seamless) vs jump-cut classification;
   mid-lyric and short-neighbour gates; preserve-existing.
8. **Masked + background:** full background-mode resolution matrix
   (32 entries × 5 modes × 5 contexts — every resolution legal,
   degradation always to `with-clip` with a reason); continuity vs
   backgrounds-differ; one-sided masking; request carries background
   + transition together with feather/light-match untouched, unmasked
   clip byte-identical; stable-location and location-jump-cut
   boundary settings on windows and hard cuts, beat offset exact.

Not covered here (device/golden-frame, spec §11): kernel pixel
output, mask edge quality during motion kernels, preview==export
parity at 30/60fps, performance/thermals, and the masked compositing
pipeline itself — Swift does not consume `CompositeClipBackground`
yet, so masked cases above are request/model-level QA until that
lands. No transition beyond dip/cross-dissolve should be offered in
the picker until its kernel passes that bar.
