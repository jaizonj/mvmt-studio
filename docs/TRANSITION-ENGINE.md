# Professional Cinematic Transition Engine — Spec

Date: 2026-12-24. Status: **catalog + engine wiring implemented**
(`src/lib/transitions.ts`, `src/lib/beatGrid.ts`, EDL `transitionIn`
extension, dual-track builder + per-instruction descriptors in the
compositor, two-pass export). Architecture:
`docs/audits/transition-engine-architecture.md`. Device parity QA (§11)
is still the gate before calling any kernel shipped.
No native kernel beyond the existing dip/crossfade pair is implemented by this
document; §12 phases the build. Companion docs: `docs/EDIT-MODES.md` (Stage 3
transitions as shipped), `docs/audits/person-masking-research.md`,
`docs/audits/mask-edge-quality.md` (the "green screen" = person-mask
background system this engine must compose with).

## 1. Where we are today (ground truth)

- The EDL already carries a transition on the boundary **into** a segment:
  `EdlSegment.transitionIn { kind, durationFrames }`, full width in integer
  30fps frames, centred on the boundary, half on each side
  (`src/lib/edl.ts`). `transitionWindows()` resolves effective halves,
  clamped so windows never overlap and never exceed neighbouring cuts.
  Total length and song sync are untouched. This shape is **kept** — the
  engine generalises it, it does not replace it.
- Only two kinds render: `dip` (opacity ramps, black behind) and
  `crossfade` (incoming head duplicated onto a second composition track,
  four-span opacity blend). Native side: `transitionInKind` /
  `transitionInHalfSeconds` on `CompositeClipInput`, rendered by the
  composition builder in `MvmtCompositorModule.swift`.
- Person-mask backgrounds exist in the data model end-to-end on the JS side
  (`Take.background` → `src/lib/backgrounds.ts` → `CompositeClipBackground`
  per clip in the composite request, preview and export identical) but the
  Swift builder **does not consume them yet** — there is no `background`
  field on `CompositeClipRecord`. Mask precompute + composite is the
  prerequisite work in the masking research doc. This spec assumes that
  pipeline (precomputed, temporally smoothed masks; refined alpha;
  despill; light wrap) and defines how transitions sit on top of it.
- Hard constraints inherited from device history, non-negotiable here:
  the factory CI-filter composition is banned; custom compositors follow
  the two-home rule (preview composition / export transcode) because of
  the animation-tool conflict; AVPlayer preroll is banned; an EDL
  composition is never wrapped in a CI-filter twin; preview == export is
  the parity bar; no Look selected = no grade.

## 2. Principles

1. **The boundary is sacred.** A transition is centred on an existing cut
   boundary, spans half its width into each neighbour, and never moves a
   segment start, the total length, or the master song. Audio is never
   touched (video-only, like speed). Beat legibility: peak-at-boundary
   effects (dip, whip, beat drop, strobe, location jump) reach maximum
   exactly on the boundary frame, which is where the shuffle already put
   the musical accent.
2. **Deterministic frame-time.** Every output frame is a pure function of
   (integer timeline frame, resolved transition, source frames, masks,
   backgrounds, seed). No wall clock, no accumulated simulation state, no
   `Date.now()` in a kernel. Scrubbing backwards, seeking into the middle
   of a window, previewing at 60fps and exporting at 60fps produce the
   same frame. Temporal effects (neon trail, echo ghost) are **multi-tap
   sampling of source frames at fixed offsets**, never a feedback buffer —
   a feedback buffer cannot seek.
3. **Composite first, transition second.** For masked clips the person is
   cut out and placed over their background **per clip**, producing a
   finished frame; the transition then blends two finished frames. The
   background modes in §6 are the only sanctioned exceptions, and each
   states explicitly which layer transitions and which holds.
4. **Degrade, never break.** Missing handle, missing mask, unknown kind,
   kernel failure → a defined fallback (narrower window, `with-clip`
   mode, catalog `fallbackId`, ultimately a hard cut). Never black,
   never a crash, never a shifted timeline. The compositor finishes
   every request exactly once, as today.
5. **Catalog in TS, kernels in native, params resolved in between.** JS
   owns the catalog, defaults, ranges and sanitisation
   (`src/lib/transitions.ts`, following the looks/lyric-animation
   parametric pattern). The native engine receives a fully resolved
   transition (id, kernel, numeric params, seed, background mode) and has
   no catalog of its own.

## 3. Data model

### 3.1 Stored form (EDL)

`EdlSegment.transitionIn` widens from `{ kind: 'dip' | 'crossfade',
durationFrames }` to `StoredTransition` (`src/lib/transitions.ts`):

```ts
interface StoredTransition {
  kind: TransitionId | 'crossfade';   // 'dip' is already a catalog id
  durationFrames: number;             // full width, EDL frames, centred
  params?: TransitionParams;          // sparse; absent = catalog defaults
  backgroundMode?: TransitionBackgroundMode;  // absent = entry default
  seed?: number;                      // assigned once on apply, never re-rolled
}
```

- Sparse by design: `{ kind: 'whip-pan', durationFrames: 9 }` is complete.
  Old persisted EDLs hydrate unchanged; `crossfade` aliases to
  `cross-dissolve`, `dip` stays `dip` (black default, white via param).
- `resolveTransition()` is the single sanitisation point (the role
  `sanitizeTransitionIn` plays today): unknown kind → transition dropped;
  duration clamped to the entry's range inside the global [2, 90] frames
  (legacy stored widths 4–90 are unaffected); params completed and
  clamped per catalog spec, unknown keys dropped; background mode
  validated against the entry's supported set.
- Seed: `transitionSeedForBoundary(segmentId, boundaryFrame)` (FNV-1a)
  assigned when the user applies the transition and stored. Shuffle,
  re-layout and re-render never re-roll it — the same glitch every time.
- Rhythm modes continue to strip transitions (they re-cut the timeline);
  trims, take-swaps and speed changes keep them. A take-swap re-resolves
  background mode against the new take's background (§6.3) but keeps kind,
  duration, params and seed.

### 3.2 Resolved form (native request)

`edlToCompositeRequest` resolves each boundary once — native renders what
it is told, it never re-derives edit decisions. Per incoming clip:

```ts
transitionIn?: {
  id: TransitionId;
  kernel: string;
  halfSeconds: number;        // effective, after every clamp in §4
  params: TransitionParams;   // complete numeric/enum/boolean set
  backgroundMode: TransitionBackgroundMode;  // after §6.3 resolution
  seed: number;
}
```

This replaces `transitionInKind`/`transitionInHalfSeconds` when the first
new kernel lands; until then the legacy pair is emitted for `dip` /
`cross-dissolve` and other ids must not be offered in the UI
(`kernelStatus` gates the picker). A cut with no transitions sends exactly
the request it sends today.

## 4. Windows and handles

A window of width `2h` centred on boundary `B` occupies the half-open
range **[B−h, B+h)**. During the first half the outgoing shot is still
the segment's own footage, but the incoming shot must already be visible
— that is **pre-roll handle**: source frames *before* the incoming
segment's `sourceStartFrame`. During the second half the outgoing shot
must linger past its end — **post-roll handle**: source frames *after*
`sourceStartFrame + durationFrames`. Neither extends the timeline; both
borrow source time the take already recorded. This is the professional
"overlap within handles" model, and it is why a transition can never
change total length or sync: the frames at B−h and B+h are exactly the
frames the hard cut would have shown there (§5.2 endpoints).

Handle budget, per side, in timeline frames:

- Outgoing post-roll: `(takeDurationFrames − (sourceStart + duration)) / speed`
- Incoming pre-roll: `sourceStart / speed`

(measured take durations come from the same asset measures `validateEdl`
uses; speed divides because one timeline frame consumes `speed` source
frames). `effectiveTransitionHalfFrames()` clamps the requested half by
neighbour segment lengths **and** by the handles the kernel actually
consumes (`handleNeed` in the catalog: `both` / `out` / `in` / `none` —
dip, strobe and location jump need none and never shrink for handles).
Neighbouring windows then cap each other at half the gap, exactly as
`transitionWindows` does today. A half clamped below 1 frame drops the
transition to a hard cut.

Rules when handles are short:

- **Narrow, don't freeze.** The window shrinks symmetrically; the effect
  plays faster. Freezing an edge frame to fake a handle reads as a
  stutter and is only permitted as the last-frame clamp inside
  multi-tap kernels (trail/echo taps past the handle clamp to the edge
  frame, where the tap weight is already near zero).
- **Never borrow across the song.** Handles come from the take's own
  recorded range only. A segment whose source range starts at frame 0 of
  its take (common for the first cut, or a take recorded exactly to the
  region) has no pre-roll: a `both` transition into it narrows to the
  outgoing handle, and if that is also zero it degrades to its
  `fallbackId` if that needs fewer handles, else hard cut. The UI shows
  the effective duration, not just the requested one (§10).
- **Pinned/looped segments** (`fixedSource`) have handles only inside
  their pinned source range's take; the loop point is not a handle
  source. Tempo-ramp additionally requires monotonic source-time remap
  within the handles (§7).
- **Background handles** follow the same rule: a video background in
  `with-clip` mode is time-aligned to its clip, so its pre/post-roll is
  the background asset's own range (looping backgrounds wrap; a
  non-looping user video clamps its edge frame — backgrounds tolerate
  this invisibly in a way faces do not).

## 5. Frame-time maths

### 5.1 Progress

For integer timeline frame `f`, boundary `B`, half-width `h`:

```
p(f) = (f − (B − h)) / 2h        for f in [B−h, B+h), else no transition
```

`transitionProgressAtFrame()` in the catalog module. Easing
(`applyEasing`: linear / ease-in / ease-out / ease-in-out / snap) shapes
the mix; peak-at-boundary effects multiply by the envelope
`sin(πp)` (`transitionEnvelope`), which is 0 at both ends and 1 on the
boundary frame. Kernels receive raw `p`, eased `p`, and envelope — each
catalog entry's spec in §7 says which it uses. Noise (glitch slices,
film grain, prism facets) is a hash of `(seed, frameIndexWithinWindow,
sliceIndex)` — a pure function, identical on every render, and stable
under scrubbing because it does not depend on playback history.

Render-rate note: the EDL grid is 30fps; preview/export may render at
60fps. Progress is evaluated at the render frame's composition time
quantised to the render grid, so a 60fps render samples the same curve
twice as finely and lands on the same endpoints (30 divides 60, boundary
frames coincide). Preview==export parity is claimed at equal frame rate,
which is how the app already pairs them.

### 5.2 Endpoints and boundary hygiene (no bleed, no flicker)

- **Identity endpoints.** At `f = B−h` the output is exactly the outgoing
  composited frame; at `f = B+h` exactly the incoming. Every kernel must
  satisfy this analytically (mix weight 0/1, displacement 0, envelope 0),
  not approximately. This is what makes a transition invisible to the
  frames outside its window and prevents one-frame flashes of the other
  shot at window edges.
- **Half-open windows.** The frame at `B+h` belongs to the incoming
  segment alone; the frame at `B−h−1` to the outgoing alone. Adjacent
  windows are clamped non-overlapping (§4), so no frame is ever inside
  two transitions.
- **Premultiplied, linear-light blending** end-to-end inside the
  compositor, with edge-extend sampling for displaced UVs. Transparent
  black must never enter a blend (dark fringe), and un-premultiply
  guards (`max(alpha, ε)`) prevent bright fringe — the same discipline
  as the mask edge pipeline.
- **Mask temporal stability is precomputed, not per-render.** Masks are
  EMA-smoothed at precompute (mask research doc); the transition layer
  never re-segments, re-smooths or interpolates alpha differently from
  the non-transition path. A transition therefore cannot introduce edge
  crawl that the plain cut doesn't have. Interpolation between stored
  mask samples happens in alpha space after levels, per the edge spec.
- **One mask sample per clip per frame.** In `continuity` mode both
  person layers and the shared background are sampled at the same
  composition time; there is no frame where the background has advanced
  but the person has not (the classic one-frame location lag).

## 6. Transitions with green screen (person-mask backgrounds)

Terminology: "green screen" here is the person-masking background system
— Vision segmentation, no physical screen. A **masked clip** is a segment
whose take has a `TakeBackground` (location / poster / user video / user
photo). Its finished frame is:

```
composited = lightWrap(despill(person) over background, refinedAlpha)
```

with the refinement chain from `docs/audits/mask-edge-quality.md`
(levels/core-soft split → choke → feather → despill → light wrap), light
match applied to the person, all before anything in this document.

### 6.1 Composition order (the rule)

```
per clip:   background frame ──► person mask refine ──► despill ──►
            light match/wrap ──► composited clip frame (RGBA, opaque)
boundary:   transition kernel(compositedA, compositedB, p, params, seed)
after:      Look grade (once, over the transition result) ──►
            lyrics / watermark (export burn-in, as today)
```

The transition kernel sees **finished frames**, never raw footage and
never a bare mask — with two exceptions that are the point of §6.2/§6.4:
background modes that transition layers separately, and the occlusion
wipe, which consumes the mask as its wipe shape. Applying a warp/blur
kernel to the person layer alone while the background stays sharp (or
vice versa) is only ever the result of an explicit mode choice, never an
accident of pipeline order. The Look grade runs **after** the transition,
once: grading A and B separately then blending double-grades the overlap
and makes dip-to-black land on graded black ≠ black. (Existing caveat,
unchanged by this spec: export currently grades after lyrics/watermark
burn-in while preview grades under the JS lyric overlay. Moving grade
before burn-in is a separate decision; transitions must not be used as
the excuse to silently change it.)

### 6.2 Background modes

Stored per transition (`backgroundMode`), defaulted per catalog entry,
resolved per boundary by `resolveBackgroundMode()`:

| Mode | Background | Person | Reads as |
|---|---|---|---|
| `with-clip` (default) | transitions with its clip | transitions with its clip | Ordinary transition between two finished shots. Correct for every combination, masked or not. |
| `continuity` | **one shared background**, continuous phase, rendered once | transitions over it | Same location holds perfectly still while the performer changes take — no room restart, no poster-drift jump, no double-exposed background. |
| `person-only` | incoming background already in place from window start | transitions over it | You arrive in the new location first, then the performer swaps. |
| `background-only` | transitions behind the performer | hard-cuts at boundary | The world morphs/dissolves around a performer who cuts cleanly on the beat. |
| `background-cut` | hard-switches exactly on boundary frame | transitions (or holds) | Location jump-cut (§6.5). |

Mode mechanics:

- **Background identity.** Two backgrounds are "the same" when kind,
  catalog id / media URI and animation settings match (poster drift /
  grain / beat-pulse). Feather and light-match are per-take person-edge
  settings and do **not** break identity — the room is the same even if
  the edge treatment differs slightly. Identity is computed in JS during
  resolution and passed down; native never compares configs.
- **Background phase.** In `continuity`, background time is a function of
  **timeline** frame (video loop phase, poster drift, grain sweep all
  continue across the boundary as if no cut existed). In `with-clip`,
  background time is segment-local as today. This phase rule is the
  whole trick: a looping rooftop that restarts its loop at every cut
  flickers even if the pixels match; a timeline-phased one is invisible.
- **Person layer in layer modes.** `continuity` / `person-only` /
  `background-cut` transition **premultiplied person RGBA** (despilled,
  light-matched, alpha = refined mask) over the held background. Kernels
  that displace UVs (whip, zoom, warp) displace the person layer and its
  alpha together — alpha is part of the image, never a separate matte
  the colour slides inside. Light wrap is recomputed against the held
  background after the person transition, not carried through it, so a
  whipped person doesn't drag a halo of the old room.
- **Which transitions allow which modes** is catalog data
  (`backgroundModes`). Full-frame warps (kaleidoscope, morph, swirl,
  page curl, film burn, light leak, vinyl, neon, mirror, prism) allow
  only `with-clip` and `continuity` — in continuity they run as
  whole-frame effects over the composited result, because a kaleidoscoped
  person over a sharp room is a bug, not a look. Everything else allows
  all five modes.

### 6.3 Resolution and degradation

`resolveBackgroundMode()` degrades **toward `with-clip`** — always
correct — with a reason the UI may surface:

- mode unsupported by the transition → `with-clip`
- neither side masked → `with-clip` (modes are meaningless unmasked)
- mask cache not ready on a needed side → `with-clip` (and the existing
  "Preparing background…" state owns the messaging)
- `continuity` but backgrounds differ → `with-clip` (never silently pick
  one side's location and strand the other performer in it)
- `background-cut` but only one side masked → `with-clip` (the unmasked
  room would jump too; that is just a cut, so render the honest
  transition instead)

One-sided masking in `with-clip` needs no special case: the unmasked
side's composited frame is its footage, the masked side's is person over
background, and the kernel blends finished frames. This is the common
case (one take has a location, the next doesn't) and it must look
deliberate — QA §11 covers it for every kernel family.

### 6.4 Object Mask / Occlusion Wipe (`occlusion-wipe`)

The performer's own silhouette is the wipe shape: as they move (or as the
silhouette grows), the next shot is revealed where their body is —
walking through yourself into the next take.

- **Shape source:** the refined person alpha of the chosen side
  (`reveal: outgoing | incoming`, default outgoing), dilated by `grow`
  and feathered by `feather`, thresholded by eased progress: reveal
  mask = `smoothstep` over the dilated alpha field so the reveal starts
  at the body's core and expands outward past the silhouette, completing
  to full frame at p=1 (endpoint identity holds: p=0 all A, p=1 all B).
  Optional `direction` bias adds a linear ramp to the field so the
  reveal sweeps with the body's motion instead of blooming uniformly.
- **What it blends:** finished composited frames by default; in
  `continuity` mode (its default when both sides share a background) it
  blends person layers over the held location — the strongest form:
  same room, your silhouette wipes one performance into the other.
- **Edge treatment:** the reveal edge is a transition edge, not a mask
  edge — it gets its own feather and optional `edgeGlow`, and must not
  reuse the person feather, or the wipe inherits mask crawl. The mask
  field is sampled from the same precomputed, temporally smoothed masks
  as compositing; no extra segmentation.
- **Requirements/fallback:** needs a mask on the reveal side
  (`maskNeed: either`); with none, degrades to `wipe` (its
  `fallbackId`) with the same duration/direction. Person exits frame
  mid-window → the field empties and the reveal stalls; guard: the
  directional ramp component guarantees completion by p=1 regardless of
  mask coverage.

### 6.5 Location jump-cut (`location-jump-cut`)

The performer holds (same take continuing, or a matched pose across
takes) and the **world** cuts: background A until the boundary frame,
background B from the boundary frame, exactly on the beat.

- `background-cut` mode as a transition in its own right: duration is
  nominal (default 4 frames) and only shapes the optional `punch`
  (scale envelope peaking at the boundary) and `flash`; the background
  switch itself is a single-frame event at `B`, never a blend — a
  two-frame background dissolve reads as a mistake, a one-frame jump
  reads as intent.
- `holdPerson`: freeze the outgoing person frame across the switch for
  the classic locked-pose jump (requires the incoming person to resume
  from a compatible pose; the UI copy says so). Default off: the person
  plays through continuously and only the room changes — with the same
  take on both sides this is seamless; across takes it is a pose jump
  plus location jump, which is also a legitimate music-video move.
- Needs masks on **both** sides (`maskNeed: both`); otherwise degrades
  per §6.3. Beat placement is inherited: the boundary is already on the
  shuffle's musical grid; the engine never moves it to find a beat.
- Chaining: consecutive location jumps on successive boundaries (room
  changes every beat) must each resolve independently; background phase
  for a returning location resumes from timeline phase, not from where
  it left off, so A→B→A doesn't visibly rewind A.

## 7. The catalog (32 transitions)

18 classic + 12 music-native + 2 masked-native. Durations are default
full width in 30fps frames. Params, ranges, defaults, easing, handle and
mask needs, background modes and fallbacks are data in
`src/lib/transitions.ts`; this table is the human summary. Kernel names
are the native families of §8 — 32 transitions, ~10 kernels.

### 7.1 Classic (18)

| id | Default | Kernel | How it works |
|---|---|---|---|
| `cross-dissolve` | 15f | blend | Linear-light mix, weight = eased p (`gamma` shapes the curve). Shipped today as `crossfade`. |
| `dip` | 12f | blend | Out to black/white by p=0.5, optional `hold`, back in. No handles. Shipped. |
| `whip-pan` | 9f | affine-blur | Both shots translate through each other with directional multi-tap blur peaking at B; slight overshoot settle. |
| `zoom-blur` | 12f | affine-blur | Radial zoom (in or out) with scale-tap blur; A zooms past camera, B lands from the blur. |
| `spin` | 12f | affine-blur | Rotation + scale-down/up with angular taps; swap at peak blur on B. |
| `slide` | 12f | affine | Incoming card slides over outgoing (parallax drift on A). Incoming handle only. |
| `push` | 12f | affine | Both shots translate locked together, optional gap. |
| `wipe` | 15f | mask-wipe | Angled edge with softness and optional edge line sweeps B across A. |
| `iris` | 18f | mask-wipe | Circle/diamond/rectangle aperture opens (or closes) on B. |
| `glitch` | 9f | slice-displace | Seeded horizontal slices offset + RGB split + block noise, density envelope peaking at B; A/B chosen per slice by hash threshold vs p. |
| `rgb-split` | 9f | channel-offset | Channels offset along an angle by envelope × `offset`, converging to clean B. |
| `film-burn` | 15f | overlay-burn | Procedural burn field (seeded fBm) eats A from the edges, warm blowout + grain, B revealed through it. |
| `light-leak` | 18f | overlay-leak | Coloured leak gradient sweeps across, additive, peak at B, B under it. |
| `morph-warp` | 18f | warp-displace | Displacement field (bulge + flow) liquefies A into B; displacement 0 at endpoints. Approximation of optical-flow morph — no ML. |
| `kaleidoscope` | 24f | warp-kaleido | Fold into N segments, rotate/zoom through B's fold, unfold. |
| `pixelate` | 12f | pixelate | Block size envelope; swap A→B at peak block size on B. |
| `swirl` | 18f | warp-swirl | Angular twist ∝ envelope / radius; unwinds as B. |
| `page-curl` | 18f | warp-curl | 2.5D curl approximation: cylindrical fold from a corner, shaded backside, drop shadow on B. Not true 3D geometry. |

### 7.2 Music-native (12)

| id | Default | Kernel | How it works |
|---|---|---|---|
| `beat-drop-zoom` | 12f | affine-blur | Slow push on A, slam zoom + shake + flash peaking exactly at B, B lands hard. |
| `bass-shake` | 12f | shake | Seeded damped oscillation (translation + slight rotation + RGB offset), amplitude envelope; swap at B. |
| `lyric-swipe` | 9f | mask-wipe | Wipe edge is a glowing band; with `followLyric`, band height/position tracks the active lyric line's box (falls back to centre band with no lyrics). |
| `strobe-cut` | 8f | strobe | Alternates A/B (optionally inverted) for `flashes` cycles, locks to B at window end. No handles. Photosafety cap §9. |
| `vinyl-spin` | 18f | affine-blur | Spin-up with wobble and circular crop vignette, scratch-settle into B. |
| `tape-rewind` | 12f | slice-displace | Vertical roll + tracking band + horizontal streaks; A streaks out, B streaks in. Video-only — no audio pitch effect. |
| `neon-trail` | 15f | temporal-taps | Multi-tap echoes of recent frames, hue-tinted, additive glow; taps cross the boundary so A's trail bleeds into B. |
| `mirror-flip` | 12f | warp-mirror | Fold over vertical/horizontal axis into mirrored facets, unfold as B. |
| `prism-split` | 15f | warp-prism | Seeded facet field refracts UVs with per-channel dispersion, resolves to B. |
| `echo-ghost` | 15f | temporal-taps | Discrete ghost copies (scale / drift / time-offset modes) with decaying alpha; strongest with masked person over continuity background. |
| `tempo-ramp` | 24f | time-remap | Source-time remap inside the window: A decelerates to `slow`, B accelerates back to tempo, endpoints and total length exact. Monotonic remap, handles required. |
| `shutter` | 12f | mask-wipe | N slats close on A and open on B with stagger; swap while shut at B. |

### 7.3 Masked-native (2)

| id | Default | Kernel | How it works |
|---|---|---|---|
| `occlusion-wipe` | 15f | mask-occlusion | §6.4. Silhouette-shaped reveal; default `continuity` background. |
| `location-jump-cut` | 4f | mask-background-cut | §6.5. Background hard-switches on B; person holds/plays through. |

## 8. Native architecture

### 8.1 Where kernels run

One custom compositor class renders masked compositing **and**
transitions **and** the Look grade, in that order, per frame — the
generalisation of today's `LookVideoCompositor`. It is installed only
when the composition actually needs it (any non-legacy transition, any
masked clip, or a non-identity look); a plain cut keeps today's path
byte-identical.

- **Preview:** compositor attached to the EDL composition, as the look
  compositor is today. Instructions carry their resolved transition +
  mask/background config on the instruction subclass (the
  `MvmtVideoCompositionInstruction` pattern) — **no process-global
  slots**; the audit P0 race must not be repeated for transition state.
- **Export:** transitions and masks need A and B as separate frames, so
  they **cannot** be a post-transcode over the finished single-track
  file the way the grade is today. When a transition or masked clip is
  active, export becomes two-pass: (1) render the EDL composition with
  the custom compositor (no animation tool) to a high-bitrate
  intermediate at canvas size and export frame rate; (2) existing
  transcode burns lyrics/watermark and applies grade/size/codec. The
  intermediate must be visually lossless at the delivered size (HEVC
  high-bitrate or ProRes where available) — a transition must never be
  the reason an export looks recompressed. Direct compositor attachment
  to the export composition alongside the animation tool remains
  unproven on device and is not assumed.
- **Track layout:** the builder grows from 1–2 tracks to a small fixed
  set: outgoing, incoming (the existing track-2 head generalised to
  carry pre-roll), background (continuity/person-only modes), and mask
  sources addressed by take identity + source time rather than as
  composition tracks (precomputed mask cache, per masking research).
  Instructions split at window edges exactly as crossfade splits today:
  body spans are single-layer; window spans carry both sides plus their
  resolved transition.
- **Kernels:** Metal compute / CIKernel families — `blend`, `affine`,
  `affine-blur` (multi-tap), `mask-wipe`, `channel-offset`, `shake`,
  `strobe`, `slice-displace`, `overlay-burn/leak`, `warp-*`,
  `pixelate`, `temporal-taps`, `time-remap`, `mask-occlusion`,
  `mask-background-cut`. Shared uniforms: `p`, eased `p`, envelope,
  params, seed, frame index, canvas size. Filters/kernels cached per
  compositor instance (per-frame allocation is the known preview-lag
  class); blur/trail taps at half resolution; work cropped to the
  subject bounding box in person-layer modes where the kernel allows.
- **Failure discipline unchanged:** no force unwraps, no throwing on the
  compositor queue, any kernel failure degrades that frame to a plain
  cross-dissolve of the two composited frames (or the single available
  frame), finish exactly once.

### 8.2 Source-time mapping

For a frame at timeline time `t` in a window, outgoing source time is
`t` mapped through the outgoing segment (including its speed and
post-roll handle past its end); incoming likewise through its pre-roll.
The mapping is the existing `sourceFrameForSegmentFrame` extended past
segment edges — one shared mapping, so sync calibration
(`syncAdjustFrames`, never overwritten by automation) applies inside
transitions exactly as outside them. Mask sample time = the same source
time; background time = §6.2 phase rule. `tempo-ramp` is the single
exception: it remaps source time inside its window with a monotonic
curve whose endpoints and derivative at the window edges match the
segments' speeds, so motion neither jumps nor drifts against the song.

## 9. Safety and taste limits

- **Strobe:** flashes capped by catalog range and window length; the
  picker shows a photosensitivity note; Reduce Motion (system setting)
  substitutes `cross-dissolve` at render resolution time for strobe,
  glitch and bass-shake above a threshold intensity. The stored EDL is
  not mutated by accessibility substitution.
- **Defaults are the taste.** Every default duration/intensity above is
  the "pro, not clown" point, following the looks philosophy. Intensity
  1 is available; it is never the default.
- **No auto-apply.** Shuffle never invents transitions. They are a
  finishing touch applied per boundary (or "apply to all boundaries"
  explicitly), stripped by rhythm modes, kept by trims/swaps — the
  existing Stage 3 contract.

## 10. Editor UX (summary; design doc owns the pixels)

- Tap a boundary in the timeline strip → transition sheet: grouped
  picker (Classic / Music / Masked — Masked group only enabled when a
  neighbouring take has a background), live looping preview of just that
  boundary, duration control in frames with beat-fraction presets
  (½ / 1 / 2 beats converted at the analysed tempo — duration snaps,
  the boundary never moves), up to 3 primary params, background-mode
  segmented control shown only when a side is masked, effective-duration
  readout when handles clamp the request ("0.3s — limited by clip
  handles").
- Applying is one tap, undoable, and re-renders only the boundary
  preview; the full preview composition rebuilds on sheet close.

## 11. QA — masked and boundary cases

Unit (pure TS, `tests/transitions.test.cjs` when implemented): catalog
has 32 entries with unique ids; every `fallbackId` exists; sanitize
clamps/drops correctly; legacy `dip`/`crossfade` resolve; progress
endpoints and half-open window; handle clamping incl. speed division;
background-mode resolution matrix (§6.3); seed stability.

Device / golden-frame (preview frame-grab vs export frame at same
composition time, diff within codec tolerance):

1. **Mask matrix × kernel family:** unmasked/unmasked, masked/unmasked,
   unmasked/masked, masked/masked same background, masked/masked
   different backgrounds — for one transition from each kernel family.
2. **Continuity:** same location both sides, looping video background —
   no loop restart, drift jump or background double-exposure across the
   window; poster background with drift + grain sweep continuous.
3. **Location jump:** on-beat single-frame switch; chained A→B→A;
   `holdPerson` on/off; one side unmasked degrades honestly.
4. **Occlusion wipe:** reveal completes even if the person exits frame;
   edge does not crawl; continuity vs with-clip forms.
5. **Edge quality under transition:** locs/hair, fast hands, dark-on-dark
   and white-on-bright cases from the mask edge spec, *during* whip /
   zoom / glitch — no old-room rim, no fade-through, no halo dragged by
   displacement; light wrap matches the held background in layer modes.
6. **Handles:** segment at take start (no pre-roll), at take end (no
   post-roll), neither; short middle segment with transitions both
   sides; speed 0.25× and 2× neighbours; pinned loop segment.
7. **Boundary hygiene:** frame before window == hard-cut frame, frame at
   window end == hard-cut frame, for every transition; seek/scrub into
   window middle and backwards; adjacent windows; first/last segment.
8. **Parity:** preview vs export at 30 and 60fps, with Look + lyrics +
   watermark all on (two-pass export path), and with none.
9. **Performance:** sustained 60fps preview at 1080×1920 with the most
   expensive kernel (temporal-taps / affine-blur) + mask + grade;
   thermals over 2 minutes; export time regression vs plain cut.
10. **Failure:** mask cache deleted mid-project, background media
    missing, kernel forced to fail — defined fallback, no black, no
    crash, timeline unchanged.

Pass bar, as with masks: at phone viewing distance, no visible rim,
bleed, flicker or background jump that the chosen mode didn't ask for.

## 12. Phasing

1. **Catalog + EDL widening** (this spec + `src/lib/transitions.ts`;
   `resolveTransition` wired into `edl.ts` sanitisation and
   `transitionWindows` handle clamping; UI still offers dip/crossfade).
2. **Masked compositing** per the masking research/edge docs (prerequisite
   for everything in §6; Swift consumes `CompositeClipBackground`).
3. **Compositor generalisation + blend/affine/mask-wipe kernels**
   (cross-dissolve, dip white/hold, slide, push, wipe, iris, shutter,
   lyric-swipe) with background modes `with-clip` + `continuity`.
4. **Motion kernels** (whip, zoom, spin, beat-drop, bass-shake, vinyl,
   rgb-split, pixelate, strobe) + remaining background modes.
5. **Warp/overlay/temporal kernels** (glitch, tape, burn, leak, morph,
   kaleido, swirl, curl, mirror, prism, neon, echo, tempo-ramp).
6. **Masked-native** (occlusion wipe, location jump-cut) once mask
   quality passes §11.5 on real footage.

Each phase ships only transitions whose kernels pass §11 parity;
`kernelStatus` in the catalog is the gate, flipped per transition as it
lands.
