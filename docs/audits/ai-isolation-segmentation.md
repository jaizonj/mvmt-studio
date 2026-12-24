# AI Subject Isolation — segmentation engine audit + upgrade

Date: 2026-12-24 · Scope: primary AI matte engine (Vision), live interim,
refiner hair handling, JS quality config. Companion audits:
`ai-isolation-temporal.md` (stabilization), `ai-isolation-matte-cache.md`
(cache/recipe), `mask-edge-quality.md` (refiner), chroma keying
(`src/lib/chromaKey.ts` / `ChromaKey.swift`, secondary engine).
Status: implemented in tree, **Swift not compilable on this machine**
(no Mac/simulator) — pattern-consistent only; CI build + Jaizon's
on-device verdict pending. No cloud anywhere: every rung is on-device
Vision; no network, no model download, no new global config slot
(per-clip recipe rides the composition instruction as before).

## 1. Audit findings (before)

| Site | Request | Quality | Revision | Input | Output |
|---|---|---|---|---|---|
| Precompute `PersonMaskEngine.compute` | `VNGeneratePersonSegmentationRequest` | recipe string, **default `balanced`** everywhere (JS defaults, bridge defaults, native record default, lookup fallback all agreed on balanced) | unpinned (SDK default) | full-res raw BGRA frame, orientation `.up` | OneComponent8 → scaled to stored 540×960 (short edge 540, long ≥960, cap 1280), 15 fps sample → flow midpoints → 30 fps HEVC cache |
| Live interim `Transitions.personMask` | same, reused request | **`.balanced`** on the compositor's serial queue per uncached frame | unpinned | full source buffer | OneComponent8, placed via clip transform, cached per source-time bucket |
| Legacy subject masks `ExtraStylesMasks` | same + face rectangles | `.accurate`, 2 fps | unpinned | CGImage | 540×960 PNGs (file since removed with Extra Styles) |
| Instance segmentation | **unused** | — | — | — | — |

Defects vs the spec ("advanced AI subject isolation, real-time,
highest quality for precompute/export, fast live"):
1. Export matte was only `balanced` — `.accurate` existed as a recipe
   string but no JS path ever selected it. Preview == export held,
   but at the middle tier.
2. Live interim paid `balanced` per frame on the render queue —
   the slowest place to spend it — while export never uses live
   at all (prepare gate waits for the cache).
3. No multi-person instance handling, no revision pinning (a future
   SDK default could change mattes under an unchanged cache key).
4. Refiner radii/levels tuned for a soft balanced matte would eat
   hair detail a better matte resolves.
5. `segmentFrame` nil (failure) vs empty (no person) were conflated:
   a person leaving frame held the previous matte (ghost) until
   temporal repair/guard caught up.

## 2. Fallback ladder (after)

Recipe quality is one string in the cache key
(`matteCache.ts PERSON_MASK_RECIPE`, mirrored natively by
`PersonMaskEngine.defaultQuality`, emitted explicitly as
`maskFps`/`maskQuality` on every masked clip by `backgrounds.ts`).
Default is now **`auto`**; sparse JS mode `qualityMode`
(`auto`|`live`|`hq`, absent = auto) resolves in
`maskEdge.ts resolvePersonMaskQuality` — `hq` pins semantic
`.accurate`, `live` pins semantic `.fast`, explicit `quality` wins.
`balanced` remains a valid native recipe for old payloads; no JS
path selects it.

Precompute/export (`PersonMaskEngine.segmentFrame`, 15 fps sample,
stored 540×960, temporal pass + HEVC cache unchanged):

```
quality=auto, iOS 17+:
  VNGeneratePersonInstanceMaskRequest (revision 1 pinned)
  union of ALL instances via generateScaledMaskForImage
  (input-resolution scaled mask, NOT low-res generateMask;
   no qualityLevel exists on this request)
    1–3 instances → instance matte
    4 instances   → max(instance, semantic .accurate)
                    (4 is the API cap; a 5th person may be
                     truncated — union covers them)
    0 instances   → semantic .accurate verifies:
                    coverage > 0.05% wins (instance missed),
                    else authoritative EMPTY matte (zero bytes)
    throw / none  → semantic .accurate
quality=auto, iOS 15.5–16: semantic .accurate
quality=accurate/balanced/fast: semantic tier pinned
total Vision/CI failure: nil → hold previous + held-flag
  (dropout repair), exactly as before
```

Multi-person: union matte (all instances maxed into one) — same
format as single-person; per-person mattes are a future feature,
not a format change. Crowd guard above handles >4.

Live interim (`Transitions.personMask`, only while a cache
prepares; export gate means export never renders live):
semantic **`.fast`**, revision 1 pinned, reused stateful request
(fast tier temporally smooths only on a reused object), same
per-bucket cache + negative entries + coverage hysteresis
no-person guard (parallel work). Instance request deliberately
NOT used live: no quality knob, stills-class cost, and the HQ
cache replaces it within seconds.

Revisions pinned everywhere Vision segmentation runs:
`VNGeneratePersonSegmentationRequestRevision1`,
`VNGeneratePersonInstanceMaskRequestRevision1` (each the only
revision that exists today; pinning makes a future SDK default
change a deliberate recipe bump instead of silent matte drift).

## 3. Matte format contract (AI + chroma, one format)

Every engine emits the same matte before `MaskEdgeRefiner`:
single-channel grayscale, white = subject, rgb = alpha, a = 1,
canvas/source extent as placed by the stage. Precompute stores it
as L8 bytes → HEVC gray video. Instance mattes pass through
`MaskEdgeKernels.normalizeMask` before L8 conversion, collapsing
opaque-gray / premultiplied-white / transparent-black alpha
conventions — without it an alpha-only scaled instance mask would
read as black and erase the subject. Chroma (`ChromaKey.swift`)
already emits this format and feeds the same refiner/stage;
combined mode min/maxes the two mattes in that format. No format
fork was introduced.

## 4. Hair / fine detail (refiner)

`MaskEdgeParams.fineDetail` (internal, never a user slider), true
only when ALL hold: matte came from the precomputed cache, recipe
is `auto`/`accurate`, and no chroma keying is active (chroma and
combined mattes keep legacy radii — different fringe physics;
fast live interim likewise). Deterministic from request + cache
presence: export always has the cache, ready preview matches
exactly; interim preview keeps legacy radii until the cache lands.

| Parameter | Legacy | Fine detail |
|---|---|---|
| Levels black/white | 0.08 / 0.82 | 0.05 / 0.88 (faint strands survive, gentler ramp; core split still solidifies) |
| Choke (slider part) | 1.5px @1080, Edge 0 | ×0.55 (explicit user contract unscaled) |
| Feather σ | 0.8 @1080, Edge 0 | ×0.8 |
| Core erosion | 3px | 2.2px |
| Guided snap eps / band | 0.01 / 6px | 0.004 / 4.5px |

Mirrored in `maskEdge.ts` (`MASK_FINE_DETAIL`, `edgeMapping(edge,
detail, fineDetail)`), unit-tested (`test:mask-edge` 14/14).
Poster/stencil modes receive the same flag so switching modes
never moves the edge.

## 5. No-person guard coordination

Three layers, each owning its timescale — no layer duplicates
another's decision:
- **Precompute**: authoritative empty (instance 0 + semantic
  verify) writes a zero matte instead of holding the previous
  one. One-sample dropouts are still repaired by the temporal
  pass; sustained absence produces sustained near-zero coverage.
- **Stage guard** (parallel work): per-baked-frame coverage in
  the index; sustained near-zero degrades to the unmasked frame
  in preview and export identically, and never falls through to
  live Vision when a cache is present.
- **Live interim**: coverage hysteresis (floor/recover) +
  negative cache entries; near-zero live matte = unmasked frame,
  never a plate-only hole.

## 6. Device / OS gates

| Gate | Effect |
|---|---|
| iOS 17+ (instance request availability; deployment target is 15.5) | `auto` uses instance-union rung |
| iOS 15.5–16 | `auto` = semantic `.accurate` precompute; live `.fast`; everything else identical |
| Instance throw / empty / crowd | per-frame semantic `.accurate` verification (above) — no take-level failure |
| Thermal serious/critical | existing precompute pause (unchanged); instance rung makes this more likely on long takes — see risks |
| Low Power deferral | existing `deferInLowPower` recipe option (unchanged) |
| No ANE / simulator | Vision still runs (CPU/GPU fallback is Apple's); no code gate — correctness holds, speed doesn't. Device verdict required |

No entitlement, permission, or Info.plist change. Input size is
unchanged (full raw frame; Vision downsamples internally per
tier — pre-downscaling in CI would cost a render pass to save
work Vision already does, and would change the matte).

## 7. Cache / parity consequences

- Recipe `quality: 'auto'` + `recipeVersion` 5 (shared with the
  temporal/cache-shape bumps): old balanced caches miss by key
  and prune as stale. First background use after update
  re-prepares each take once — expected, progress UI covers it.
- Index gains `segmentationSources` (per-rung sample counts:
  `instance`, `instance+crowd-semantic`, `semantic-*`,
  `empty-verified`), surfaced in status JSON / TS status type —
  diagnostics for which rung a device actually took.
- Preview (ready) == export: same cache, same refiner params,
  fineDetail derived identically. Interim preview differs by
  design (fast live, legacy radii) and is replaced on ready.

## 8. Risks / device verification checklist

1. **Precompute cost**: instance + occasional accurate
   verification at 15 fps is heavier than balanced. Measure
   prepare time for a 30 s take on Jaizon's iPhone (17 Pro Max);
   if it regresses badly, options in order: sample fps 15→10
   for auto, instance only every other sample + flow warp,
   `qualityMode:'hq'` semantic-accurate comparison. Do not
   silently drop back to balanced.
2. **Scaled instance mask convention**: verify on device that
   hair/edges survive (normalize kernel handles the known
   conventions; a wrong one shows as empty/erased subject,
   which the coverage guard would mask as unmasked — check
   `segmentationSources` + picture, not just "no crash").
3. **Crowd/empty verification cost**: empty-scene and 4-person
   frames run two requests; confirm no thermal pause loop on
   an empty-room take.
4. **Fine-detail fringe**: hair against bright plate — if halo
   appears, choke scale 0.55→0.7 before touching levels.
5. **Live fast interim**: confirm preview stays smooth while
   preparing and the ready switch doesn't pop objectionably.
6. CI Swift build first (instance API names verified against
   Apple docs/sample 2026-12-24, but nothing here compiled).

## 9. Changes

- `PersonMaskEngine.swift`: ladder in `segmentFrame` (+
  `instanceMaskBytes`/`semanticMaskBytes`/`maskBytes`/
  `unionMasks`), revision pins, `defaultQuality = "auto"`,
  recipe clamp accepts `auto` (unknown → auto), authoritative
  empty, `segmentationSources` in index + status.
- `Transitions.swift`: live tier `.balanced`→`.fast` + revision
  pin; `maskFromCache` tracking; fineDetail derivation + wiring
  to refiner and poster stencil; record comment/default via
  engine constants.
- `MaskEdgeQuality.swift`: `fineDetail` param, resolved
  choke/feather scaling, levels/core/guided adjustments.
- `PosterStencil.swift`: `fineDetail` passthrough.
- `matteCache.ts`: recipe quality `balanced`→`auto`.
- `maskEdge.ts`: `PersonMaskQualityMode`,
  `resolvePersonMaskQuality`, `MASK_FINE_DETAIL`, fine-detail
  `edgeMapping`.
- `personMasks.ts`: sparse `qualityMode` resolution in prepare.
- `backgrounds.ts`: emit `maskFps`/`maskQuality` from recipe on
  every masked clip.
- `modules/mvmt-compositor/src/index.ts` + `src/lib/compositor.ts`:
  `PersonMaskQuality` gains `auto`, `PersonMaskQualityMode`,
  sparse `qualityMode` option, `segmentationSources` status.
- `tests/mask-edge.test.cjs`: mode resolver + fine-detail tests.

Verification: `test:mask-edge` 14/14; scoped tsc (maskEdge +
matteCache) clean; scoped eslint clean (1 pre-existing warning in
backgrounds.ts import order); whole-tree tsc has pre-existing
parallel in-flight errors (editor/backgrounds poster/persistence),
none in this change's lines; Swift brace/paren balance clean,
uncompiled — CI + device pending.
