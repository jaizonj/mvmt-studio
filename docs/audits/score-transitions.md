# Transitions QA Score — 30 kinds (+2 masked), JS + native, inspector, Auto, beat, green-screen

Read-only QA, tree as-is **2026-12-24** (parallel agents landing work; re-grep
before acting). No code changed by this scorer; this file is the only write.
Evidence: code inspection + cross-grep JS↔Swift, fresh compile of the pure
modules to `/tmp` and `node --test` on copies of the transition suites
(**43/43 pass**: `transitions.test.cjs` 29 + `transitionAuto.test.cjs` 14),
`npx tsc --noEmit` clean. No device/simulator render was available, so every
visual/parity claim below is code-evidence only — Jaizon's phone is the verdict.
Bar (house): ≥9 overall, no axis <8, zero P0/P1.

**Count correction up front:** the brief says 30 kinds. The catalog is
**32 = 18 classic + 12 music-native (= the 30) + 2 masked-native**
(`occlusion-wipe`, `location-jump-cut`), `src/lib/transitions.ts`
`TRANSITION_CATALOG`, asserted exactly in `tests/transitions.test.cjs`.
All 32 were verified; scoring only 30 would silently drop the two
green-screen-native kinds this brief also asks about.

## Scores

| Axis | Score | Verdict |
|---|---:|---|
| Catalog + JS resolution (sanitize/clamp/windows/request) | 9.0 | At bar |
| Native kernels + routing (Swift) | 8.5 | Below bar — complete, device-unverified |
| Inspector UX | 6.5 | **Below bar** — P1 param coverage |
| Auto (as shipped in UI) | 5.5 | **Below bar** — P1: feature/beat scorer is dead code |
| Beat sync | 6.0 | **Below bar** — assumed 120 BPM only, disclosed |
| Green-screen / background modes | 7.5 | Below bar — P1 inert toggle paths |
| Tests / parity evidence | 7.0 | Below bar — JS strong, native/device none |
| **Overall** | **7.2** | **Below bar** (3 P1s; no P0 found) |

## 1. The 32 kinds — JS ↔ native, verified per id

Cross-checked every catalog id against: JS catalog entry, Swift
`MvmtTransitionKind` raw value, a `blend()` case or creative delegation,
inspector tile/icon, and test presence. Result: **32/32 present in all five.**

- **Core 15 + 2 masked** in `modules/mvmt-compositor/ios/Transitions.swift`:
  cross-dissolve, dip, whip-pan, zoom-blur, spin, slide, push, wipe, iris,
  glitch, rgb-split, pixelate, swirl, mirror-flip, prism-split (blend switch),
  occlusion-wipe (mask-threshold reveal, wipe fallback when no mask),
  location-jump-cut (plate swap + punch/flash crossfade fallback).
- **Creative 15** in `TransitionCreative.swift`, delegated from `blend()` via
  `kind.creativeKind`: film-burn, light-leak, morph-warp, kaleidoscope,
  beat-drop-zoom, bass-shake, lyric-swipe, strobe-cut, vinyl-spin,
  tape-rewind, neon-trail, echo-ghost, tempo-ramp, shutter, page-curl.
  Each has its own effect function; deterministic (seed/frameIndex hash, no
  wall clock, no feedback buffers — echo/neon are same-frame taps).
- **Routing:** editor EDL → `transitionWindows` (edl.ts, neighbour/overlap
  clamping, Auto resolved, params completed) → `edlToCompositeRequest`
  (`transitionInStyleKind` = rendering kind, `transitionInKind` only the
  legacy dip/crossfade spelling, params JSON, seed, easing, focal,
  motionBlur, colorHex, peak offset, background mode) → Swift builder
  `coreKinds`/`gpuKind` → descriptor → `renderTransition` → `blend`.
  Plain dip/cross-dissolve keep legacy opacity ramps; white/colour/hold,
  gamma≠1, explicit easing, colorHex, background/continuity/jump force GPU
  (`legacyNeedsGpuParams`) — so no catalog param is silently dropped by the
  ramp path. Head/tail source handles are inserted on tracks 2/3 with
  clamp-and-degrade (missing handle ⇒ degraded frame, never a failed build);
  native re-clamps halves symmetrically. Total length / segment starts /
  song sync are untouched by construction and test-asserted.
- **Params:** 91 catalog params, 89 in `nativeParams`; the 2 inert ones
  (`lyric-swipe.followLyric`, `location-jump-cut.holdPerson`) are disclosed
  via `renderNote` and get no UI control — correct. Every `nativeParams`
  key was found read in Swift, except the 4 catalog `intensity` params
  (glitch/film-burn/light-leak/tape-rewind), which are consumed as the
  descriptor intensity (edl.ts shadows them with the universal slider) —
  verified, not a gap. Approximations are honestly labelled in-picker:
  morph-warp (no optical flow), page-curl (no mesh), lyric-swipe (panel,
  doesn't follow the lyric), echo-ghost `time`→drift, tempo-ramp visual-only.
- **Dead native kinds (P3):** Swift also implements `blur` and `flash`
  blend cases with no catalog id — unreachable from JS today. Harmless,
  but they are untested surface; either catalog them or delete.

## 2. Inspector (`TransitionInspector.tsx`, wired in editor.tsx)

Present and correct: all 32 tiles grouped Classic/Music/Masked + Cut, icons,
selected/AUTO/PREVIEW badges, renderNote disclosure, duration slider in
frames clamped to the kind's range, beat presets (see §4), universal
Intensity (hidden for dip/dissolve), dip black/white/colour + swatches,
primary **enum** params, direction where native consumes travel direction,
focal X/Y and motion-blur for the kinds that read them, Stable-location /
With-clip, location jump-cut toggle, Auto toggle (turning it off keeps the
resolved kind — picture unchanged), Apply-to-all (one undo, per-boundary
seed re-derive), haptics, accessibility labels incl. the 120 BPM disclosure.
Edits commit through the normal undoable EDL path; marker tap/drag in the
timeline also works (editor.tsx).

- **P1 — numeric primary params have no controls.** The inspector renders
  only primary *enum* params (`enumParams` filter). Of 43 primary numeric
  params, only the 4 `intensity`s (universal slider) and whip-pan `blur`
  (motion-blur slider) are reachable; the other **38** — gamma, dip hold,
  zoom amount, spin/vinyl turns, parallax, push gap, wipe/rgb angle, glitch
  slices, offset, warmth, warp strength/bulge, kaleidoscope segments/
  rotation, block size, swirl strength, curl, beat-drop zoom/shake,
  bass amplitude/frequency, trail ×3, strobe flashes/duty, tracking,
  mirror folds, prism facets/dispersion, echoes/spacing, tempo slow/snap,
  slats, occlusion feather, jump punch — are defaults-only in the UI even
  though the kernels read them and the catalog marks them `primary`
  (spec §10: ≤3 primary controls per transition). The engine is more
  capable than the sheet lets Jaizon reach. Fix shape: render primary
  numeric params as sliders from the catalog spec (min/max/step already
  declared), same commit-on-release pattern.
- **P2 — no easing control** despite `easing` being stored, sanitised,
  routed and native-read (incl. `bounce-soft`, which the catalog never
  defaults to). Programmatic-only today.

## 3. Auto — two systems, only the weaker one ships

- **P1 — the feature-scored, beat-aligned Auto is dead code in the app.**
  `src/lib/transitionAuto.ts` (`planAutoTransitions`/`applyAutoTransitions`:
  energy/lyric/downbeat/take-change scoring, hard gates for seamless
  same-take and mid-lyric, clustering suppression, beat-grid-aligned start
  widths, seeded determinism) is imported **only by tests** — grep finds no
  UI call site. What the inspector's Auto Mode actually does is
  `resolvedTransitionKind` (edl.ts): a hash of `segmentId:takeId` rotating
  through 8 kinds (`AUTO_ROTATION_KINDS`). It is deterministic and
  preview/export-stable, but it is beat-blind, energy-blind, lyric-blind,
  can repeat the same kind on adjacent boundaries, and never chooses
  "no transition". The module header in transitionAuto.ts even warns that
  an Auto button should commit its plan rather than flip the `auto` flag —
  the button flips the flag.
- **P1 (consequence) — Auto duration is not re-clamped to the resolved
  kind.** Sanitisation clamps duration against the *stored* kind;
  `transitionWindows` then resolves the Auto kind without re-clamping.
  E.g. store cross-dissolve 60f, flip Auto, resolve whip-pan (catalog max
  24f) ⇒ a 60f whip window renders. Native only neighbour-clamps.
- **P2 — `AUTO_DEFAULT_KINDS` overclaims:** it lists all 32 shipped kinds,
  but the scorer only ever picks from 10 (`AUTO_SCORED_KINDS`); 22 kinds
  are "eligible" yet unpickable, and `allowedKinds` cannot change that.
  Also, if the scorer is ever wired as-is, `applyAutoTransitions`
  (preserveExisting=false) drops existing backgroundMode / jump-cut /
  locked / params — green-screen boundary settings would be silently lost.

## 4. Beat

- Everything beat-labelled rides an **assumed 120 BPM grid from timeline
  frame 0** (`beatGrid.ts` `assumedBeatGrid`, confidence 0.25;
  analysis.ts `DEFAULT_BPM`). No measured tempo/onset track exists.
  The inspector discloses this in copy and accessibility labels, and
  preset labels are correct (1/2/4 beats = fps/2·1/2/4 frames). Honest,
  but "on the beat" is only true for a 120 BPM song starting on the grid.
- Location jump-cut swaps the plate on the nearest assumed beat
  (`nearestBeatFrame` → offset frames → native `locationJumpCutSeconds`);
  `beatAlign` peak-shifting exists end-to-end (stored → window peakFrame →
  native progress warp) but has **no UI** (P2, programmatic-only).
- The one genuinely beat-aligned *width* logic (Auto start-on-grid) is in
  the dead scorer (§3); shipped Auto and manual durations are not
  beat-snapped. Score reflects: correct maths, assumed input, partial UI.

## 5. Green-screen / background modes

Stage order is right: per clip, mask/chroma + background composite **first**
(`stageClip`: AI matte from precomputed cache or live Vision; chroma-only
keying derives its matte from the placed frame, despill/shadow cleanup,
combined mode intersects/unions; that matte also serves split/occlusion,
and `maskRequiredTakeIds` correctly exempts chroma-only takes from the AI
prepare/export gate), then the transition blends staged frames.
`with-clip` blends finished composites; `continuity` splits foregrounds
over one shared plate (same identity ⇒ single plate on the composition/
poster-run clock, no restart/seam; shadow present ⇒ grounded-plate
crossfade instead of dropping the shadow); `background-only` hard-cuts the
person mid-window over a transitioning plate; `person-only` puts the
incoming plate in place from window start; `background-cut` /
location-jump-cut swaps the plate hard on the beat/boundary while the
person transition runs. Occlusion-wipe reads the staged masks. Masked
modes/kinds force both-side mask preparation even with no background.

- **P1 — jump-cut toggle is inert for the 10 frame-only kinds**
  (film-burn, light-leak, morph-warp, kaleidoscope, swirl, page-curl,
  vinyl-spin, neon-trail, mirror-flip, prism-split): their catalog
  `backgroundModes` exclude `background-cut`, so sanitisation drops the
  mode but keeps `locationJumpCutOnBeat`; the request then carries the
  jump flag with no background mode, native `backgroundContinuity` is
  false, and `locationJumpCutSeconds` is only read inside the continuity
  branch — the toggle shows ON and does nothing. Same shape on a hard cut
  (`kind:'none'` + jump): no window ⇒ no descriptor ⇒ the nearest-beat
  offset is ignored and the location swaps at the boundary, not the beat.
- **P2 — `person-only` / `background-only` have no UI.** Native + JS +
  tests support them; the inspector offers only Stable/With-clip + jump
  toggle, so two of five modes are unreachable for Jaizon.
- **P2 — `resolveBackgroundMode` is test-only.** The degradation matrix
  (needs-mask / backgrounds-differ / mask-not-ready ⇒ with-clip) is never
  called in production; native instead always stages the split when a
  non-with-clip mode arrives (e.g. continuity with different backgrounds
  crossfades plates rather than degrading; continuity with *no* background
  still cuts out the person over a raw-frame plate crossfade, despite the
  inspector caption implying it only applies with a background location).
  Behaviour is defensible, but it is not the specified matrix, and the
  caption and the render disagree.
- **P2 — continuity + creative kinds:** `TransitionCreative.swift` header
  says these whole-frame effects must not get split foregrounds
  ("continuity-whole-frame"), but `renderTransition` splits foregrounds
  for *every* kind under continuity and runs the creative kernel over the
  transparent person layers. Either the header or the routing is stale;
  device-check film-burn/kaleidoscope under Stable location for alpha
  artefacts before trusting either.

## 6. Tests / parity evidence

JS side is genuinely strong: catalog completeness (exact 18+12+2),
easing/envelope endpoints identity, duration/param/handle clamping,
total-length invariant, window non-overlap, Auto determinism + hard gates,
background-mode matrix, request-shape (params/focal/motionBlur/dip colour
reach the bridge; plain legacy stays ramp-shaped), mask-required set.
43/43 pass on a fresh compile by this scorer; `tsc --noEmit` clean.
Gaps: **zero native tests** (no Swift test target exercised; kernel
correctness is inspection-only), no inspector component tests, no
preview==export pixel evidence, and the two P1 UI paths above (Auto
duration clamp, inert jump toggle) are exactly the seams the suites
don't cover — they test the library Auto, not the shipped Auto.

## Fix order (smallest first)

1. Inspector: render primary numeric params as catalog-driven sliders (P1, §2).
2. Jump toggle: hide/disable for frame-only kinds (or honour it), and make
   hard-cut jump offset render or stop storing it (P1, §5).
3. Auto: clamp window duration to the resolved kind; then decide — wire
   `transitionAuto` plan-commit as the Auto button, or rename shipped Auto
   to what it is (hash rotation) and delete/park the scorer (P1, §3).
4. Expose person-only/background-only + easing + beatAlign, or trim the
   catalog claims to the UI that exists (P2).
5. Device pass: all 32 at default + one param extreme, continuity ×
   creative, chroma-only occlusion/continuity, preview vs export frames.
