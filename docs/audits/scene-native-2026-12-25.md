# Scene/native audit — 2026-12-25 (P0 wave C + transition preview parity)

Scope (owned files only): BackgroundPanel, PersonEffectPicker,
TransitionInspector, KeyframePanel, IsolationDiagnostics,
backgrounds.ts, transitions.ts, personMasks.ts,
modules/mvmt-compositor/**, related tests. No commit. Swift could
not be compiled in this environment; changes are pattern-consistent
and validate-and-throw guarded. Device verdict is Jaizon's phone.

## Headline: transitions worked in export, hard cuts in preview

Device correction (2026-12-25): transitions DO render in export;
preview showed no transition crossing the cut. No kinds removed.

Common-path diagnosis (params → instructions → compositor):

1. JS request is shared: `edlToCompositeRequest` stamps
   `transitionInStyleKind`, half-seconds, params JSON, seed, easing
   on the incoming clip for preview and export alike. Verified per
   kind in the harness (below) — params reach the request.
2. Native builder routes every non-legacy kind to the GPU core
   path (`MvmtTransitionKind.gpuKind`), inserts incoming head
   (track 2) + outgoing tail extension (track 3), and splits
   instructions into tail/head core spans carrying a
   `MvmtTransitionDescriptor`. Export proves this path renders.
3. Preview-only divergence: the descriptor rides on a subclassed
   `MvmtVideoCompositionInstruction`. The Dec 24 fix overrode
   `copy(with:)`, but the player-item path can MUTABLE-copy the
   composition/instructions — a distinct dispatch that returned
   the base class and stripped every `mvmt*` field, so
   `mvmtParamsInstalled` read false and the renderer degraded to
   the plain layer composite (incoming head opaque over outgoing
   tail = hard cut). Export retains the builder's originals.
   Contributing: final field installation (paramsInstalled /
   compare / morph / export grade clear) mutated instructions
   AFTER `videoComposition.instructions =`, so any copy-on-set
   captured pre-installation state.

Fixes (all in owned native files):

- `mutableCopy(with:)` override sharing the field-carry with
  `copy(with:)` (`carriedCopy`).
- Instructions reassigned after final field mutation, preview and
  export, so copy-on-set captures final fields.
- Belt-and-braces preview span registry (`MvmtPreviewSpanStore`):
  preview builds install span descriptors keyed by exact time
  range + layer track IDs + layer transforms + render size; if
  the compositor receives an instruction without installed fields
  (base-class copy), it recovers that span's transition /
  single-clip / look / compare / morph instead of hard-cutting.
  Export instructions carry `mvmtParamsInstalled` and never
  consult it. Registry replaced wholesale per preview build
  (latest preview wins; a second simultaneous preview's spans
  miss and degrade to plain composite, as before).

## Per-kind preview-parity table

Harness: `tests/transitions.test.cjs` — "preview parity: every
catalog kind reaches the preview request + native route" builds a
2-segment EDL per kind at its default duration, asserts style
kind + positive half + params JSON in the shared request, a
native route for the kind, and progress endpoints (p=0 at window
start, half-open end, mid-window active). Native carrier guards
(copy + mutableCopy + registry + reassign) asserted by source.
"Fixed (common path)" = the kind was broken in preview by the
instruction-copy failure above, not by its kernel; export already
worked per device. All rows remain UNVERIFIED-DEVICE for preview
until Jaizon crosses a cut with each kind on the phone.

| Kind | Family | Route | Preview parity |
|---|---|---|---|
| cross-dissolve | classic | legacy ramp / GPU w/ gamma·bg | works (ramp); GPU form fixed (common path); unverified-device |
| dip | classic | legacy ramp / GPU w/ colour·hold·bg | works (ramp); GPU form fixed (common path); unverified-device |
| whip-pan | classic | GPU core | fixed (common path); unverified-device |
| zoom-blur | classic | GPU core | fixed (common path); unverified-device |
| spin | classic | GPU core | fixed (common path); unverified-device |
| slide | classic | GPU core | fixed (common path); unverified-device |
| push | classic | GPU core | fixed (common path); unverified-device |
| wipe | classic | GPU core | fixed (common path); unverified-device |
| iris | classic | GPU core | fixed (common path); unverified-device |
| glitch | classic | GPU core | fixed (common path); unverified-device |
| rgb-split | classic | GPU core | fixed (common path); unverified-device |
| film-burn | classic | GPU creative | fixed (common path); unverified-device |
| light-leak | classic | GPU creative | fixed (common path); unverified-device |
| morph-warp | classic | GPU creative | fixed (common path); unverified-device |
| kaleidoscope | classic | GPU creative | fixed (common path); unverified-device |
| pixelate | classic | GPU core | fixed (common path); unverified-device |
| swirl | classic | GPU core | fixed (common path); unverified-device |
| page-curl | classic | GPU creative | fixed (common path); unverified-device |
| beat-drop-zoom | music | GPU creative | fixed (common path); unverified-device |
| bass-shake | music | GPU creative | fixed (common path); unverified-device |
| lyric-swipe | music | GPU creative | fixed (common path); unverified-device |
| strobe-cut | music | GPU creative | fixed (common path); unverified-device |
| vinyl-spin | music | GPU creative | fixed (common path); unverified-device |
| tape-rewind | music | GPU creative | fixed (common path); unverified-device |
| neon-trail | music | GPU creative | fixed (common path); unverified-device |
| mirror-flip | music | GPU core | fixed (common path); unverified-device |
| prism-split | music | GPU core | fixed (common path); unverified-device |
| echo-ghost | music | GPU creative | fixed (common path); unverified-device |
| tempo-ramp | music | GPU creative | fixed (common path); unverified-device |
| shutter | music | GPU creative | fixed (common path); unverified-device |
| occlusion-wipe | masked | GPU core + mask | fixed (common path); unverified-device |
| location-jump-cut | masked | GPU core + mask | fixed (common path); unverified-device |

Removed: none. Kernel-level visual quality per kind was not
re-judged — export rendering is the device-proven reference, and
preview now receives the identical descriptor/instructions.

## Other fixes in this wave

Mask crash/lag (fallback is always unmasked/original, never crash):

- Person-mask compute: corrupt/huge finite PTS could mint
  unbounded due slots (duplicate blob writes, disk fill, jetsam
  holding the mask gate). PTS past take end breaks the pass; due
  capped to remaining target samples.
- Mask provider miss did file-attribute + index.json work every
  compositor frame while preparing/missing: 1 s negative cache,
  cleared on invalidate (preparation completion).
- Mask video writer: `finishWriting` completion could hang
  preparation forever — 30 s timeout race via the existing
  once-flag; append now fails cleanly on lock failure / nil base
  instead of appending an uninitialized buffer.
- Provider index: coverage/cut-frame arrays capped to frameCount,
  coverage clamped finite 0…1 (NaN coverage defeated the
  no-person guard).
- JS mask queue: cancelled/removed takes' still-queued jobs ran
  anyway and recreated cache/state — dropped and resolved null;
  verifyReady (export gate) no longer dedupes onto an unverified
  job; pin/unpin resolve qualityMode like ensure; NaN progress
  guarded; snapshot includes stage.

Scene/background/poster/chroma lag + correctness:

- Failed still/video plates retried load/decode every frame:
  5 s negative plate cache (per-URI for video). Plate-stats
  failure rendered synchronously every frame: negative cache;
  stats key now includes extent (aspect-correct centroid).
- Byte cache gained a 512-entry cap (tiny negative entries made
  get/set O(n) at ~24k entries); renderer filter cache bounded.
- Poster morph: NaN bloomSeconds looped rAF forever; NaN held
  amount / morph amount guarded. Resolved poster animation
  sanitizes drift/elementDrift/beatPulseAmount/booleans carried
  by spread (native max/min folds NaN to range end).
- BackgroundPanel apply-to-all: edge/light-match/keying/composite/
  edge-detail/person-effect edits used the legacy background
  function form, which dropped edits for plate-less takes'
  dormant stack. Routed through `applyTakeEffects` per-take mask/
  effect patches (stacked takes keep their layers on single-
  effect edits; chroma tweaks only touch already-keying takes).
- TransitionInspector: same-key params carried across kinds
  without validation (travel 'left' into spin, out-of-range
  numerics) — validated/clamped against the new catalog spec;
  fps/duration NaN guarded.
- transitions.ts: NaN guards in easing/progress/envelope/half.
- Builder: transition halves sanitized once (finite, ≤5 s) for
  routing/head/extension/spans (huge half freeze-extended the
  composition); seed/intensity finite-clamped before Int().
- Bridge: preview controls (pause/compare/morph/seek/release)
  never reject on stale previewId; seek finite-guarded.
- KeyframePanel/PersonEffectPicker/IsolationDiagnostics: NaN
  guards, levels clamp, duplicate React keys.

Preserved: sync (mask time = take-local source time; transition
windows never move boundaries — harness invariant), preview/export
descriptor parity, variable poster/loop speed formula
(clock × speed before modulo), chroma-only skipping AI masks.

## Tests

Passing: transitions (33, incl. new per-kind preview-parity),
background-kinds, background-beat-artwork, chroma-key, mask-edge,
matte-cache, mask-temporal, poster-stencil, keyframes,
isolation-qa, composite-match, loop-speed, preview-compare,
transition-auto, sync, take-effects (manual tsc + node, per its
header). `npm run typecheck` clean. Swift not compiled here —
CI/device build is the compile verdict.

## Scores (static audit, pre-device)

- Transition preview parity: 3/10 → 8/10 (common path fixed
  three ways; device crossing-cut test still required).
- Mask crash discipline: 7/10 → 9/10.
- Scene/poster/chroma lag: 6/10 → 8/10.
- Per-take apply-all correctness: 5/10 → 9/10.
- Overall wave: 8/10, capped by unverified device + Swift compile.

## Unverified on device / residual risks

- Preview transitions actually visible crossing cuts (all 32),
  incl. masked kinds with/without prepared masks, dip/dissolve
  GPU forms, and compare/morph after the registry change.
- Mask crash paths under real Vision/encoder failure; poster
  variable-speed phase jump on slider commit (inherent to the
  deterministic clock×speed formula; sliders commit on release);
  morph plate-clock sweep at late playhead (by design, watch it).
- Video-plate synchronous decode per 30 fps bucket and full-res
  mask-precompute decode remain architectural lag risks.
- Registry fallback: latest preview build wins; simultaneous
  second preview spans degrade plain. Export never consults it.
