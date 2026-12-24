# Transition GPU perf / crash audit — 2026-12-24

Scope: dip + crossfade (Edit Modes Stage 3) and the creative-transition
engine landing today (`TransitionCreative.swift`, 15 kinds), through
`buildComposition` + `LookVideoCompositor` / `ExtraStylesCompositor`
(`modules/mvmt-compositor/ios/`). The builder/compositor files were
being edited by another engineer during this audit, so fixes below are
split into **landed** (one small hunk, exact-match edit) and
**recommended with exact patch shape** (in the contended regions —
applying them mid-flight risked clobbering the creative work).

## Verdict

Crash discipline is good: guarded inserts/scales, `avTry` instruction
construction, nil-safe filter application, every compositor request
finishes exactly once, no force unwraps in the transition engine.
Filter *instances* are reused everywhere (grade cache, opacity filter,
creative engine cache). The perf budget is not allocations — it is
**two full-resolution source frames + BGRA conversion + dual decode**
inside transition windows, and, for creative kinds, the fact that one
creative boundary forces the custom compositor (BGRA + CI render) onto
the *whole* preview/export pass, not just the window. The main
correctness gaps are in the fallback ladder: partial pre-roll and
missing creative handles degrade to a half-dissolve/self-blend with a
visible pop, not to the documented dip/dissolve.

## The three paths (what actually runs per frame)

| Kind | Compositor | Inputs/frame in window | Per-frame GPU work |
|---|---|---|---|
| dip | AVFoundation default (unless a Look/scene installs custom) | 1 | opacity ramp only; custom path adds 1× `CIColorMatrix` |
| crossfade | default (same caveat) | 2 (main + head on track 2) for the full `[B−h, B+h]` | 2 blends; custom path: 2× matrix + transform + over, then grade |
| creative (15) | **custom always** (preview + first export pass) | 2 (head track 2 + extension track 3 / main) | effect graph: ~3–12 filter nodes, heaviest neonTrail / kaleidoscope / morphWarp / zoom-blur kinds; then grade |

Windows: half-width 2–45 frames at the 30fps EDL grid (0.067–1.5 s;
default 6f = 0.2 s, full window 0.4 s). Preview runs 60fps at canvas
capped to 1080×1920 (`NativePreview.previewRenderRequest`); export is
offline at full canvas, so export cost is time/thermals, never fps.

## Fixed in this audit (landed)

`LookVideoCompositor.startRequest` (MvmtCompositorModule.swift):

1. **Dead plain composite on creative frames.** The layer loop built
   the over-black composite *and* the `[outgoing, incoming]` image
   list every frame; when a creative spec is present the effect
   replaces the composite, so two full-canvas over-nodes per window
   frame were pure waste. Now: spec present → collect layer images
   only; spec absent → composite only (previously every look-only
   preview frame also allocated the array + a crop node per layer
   that nothing read). No-layer-frames still yields the black base,
   byte-identical fallback.
2. **Transparent-layer skip.** A layer at opacity ≤ 0.001 (crossfade
   tail's first frame, dip boundary frame) no longer wraps its source
   buffer or builds matrix/transform/over nodes. Creative layers are
   exempt — the effect reads them positionally.

Not mirrored into `ExtraStylesCompositor`'s duplicate loop: that file
was mid-edit and Extra FX removal is pending; mirror the same two
changes if it survives.

## Findings

### P1 — Plain-crossfade head span is an identity blend (2× cost, second half of every dissolve)
`[B, B+h]`: main track (incoming, 0.5→0) + track 2 head (incoming,
0.5→1) show the *same source frame*; opacities sum to 1, so the result
is exactly the incoming frame. Half of every crossfade window pays
dual decode + dual BGRA + dual blend for an identity. Fix (plain
crossfade only — creative kinds genuinely need the head): drop the
head span, start the body span at `start`, and truncate the head
insert at the boundary (source `[start−h·speed, start]`, comp
`[B−h, B]`). Output identical (±1 LSB rounding), two-input time per
dissolve halves, and the source-end clamp/stretch case below
disappears. Do not apply to creative boundaries.

Related visual bug, pre-existing and unchanged by the above: the
blend only reaches 50/50 at B, then the incoming frame is suddenly
100% — a pop of `0.5·(incoming − outgoing)` at the boundary whenever
the takes differ. A true symmetric dissolve needs the outgoing
post-roll on track 3 (which creative transitions now build) with
ramps 1→0 / 0→1 across the full window. That changes the look —
user's call, not a perf fix.

### P1 — Fallback ladder: partial handles pop instead of degrading to dip/dissolve
- Head insert failure → dip ✓ (documented, works).
- **Partial pre-roll** (take starts inside the window): head is
  clamped and starts late; tail instruction still ramps track 2
  0→0.5 from `B−h`, so the incoming frame pops in mid-window at
  partial opacity over a half-faded outgoing, then pops again at B.
  `docs/EDIT-MODES.md` promises dip when pre-roll is missing.
  Fix: shrink the window to available pre-roll
  (`half = min(half, clampedStart/speed, prevDur, scaledDur)`, carry
  the shrunk half to the instruction builder, cap `effectiveHalf`
  with it when active), or require full pre-roll and dip otherwise.
  Shrinking keeps a dissolve alive and matches the architecture
  doc's handles ladder (shrink → fallback kind).
- **Source-end clamp stretches time**: if `start + h·speed` exceeds
  the source limit, the head's source range shrinks but its comp
  range doesn't, so `scaleTimeRange` slow-motions the head and it
  drifts out of alignment with the main track. The truncation fix
  above removes this for crossfade; creative head still has it.
- **Creative missing handles → self-blend, not dissolve.** No
  pre-roll and/or no post-roll: the effect blends a frame with
  itself (dissolve-based kinds go static under their overlay;
  strobe/flash still play). Ladder should be creative → crossfade →
  dip → hard cut per boundary, decided in the builder where handle
  availability is known (`crossfadeActive` / `extensionActive`).
  Inside the engine the ladder is right: nil filter → step skipped,
  `CIDissolveTransition` nil → faded-over dissolve fallback ✓.
- **Orphan inserts cascade**: insert succeeds, scale fails → segment
  stays on track 2/3 unreferenced (invisible ✓) but can overlap the
  *next* boundary's head/extension insert, degrading it too.
  Clamping the insert half (above) makes overlaps impossible since
  windows never overlap.

### P1 — Non-finite / unclamped half-width reaches inserts
Head/extension inserts use the raw `transitionInHalfSeconds`
(`> 0` only): `+inf` or a stale oversized half goes into CMTime /
insert math and relies on the guarded throw → dip. It cannot crash
(guarded + caught), but it can orphan-insert (above) and
`hasCreativeTransition` treats `inf` as creative, forcing the custom
compositor + deferred overlays for a boundary that will degrade.
Fix: `half.isFinite` + clamp to neighbouring segment durations at
insert time (JS already clamps; this is the belt-and-braces the
instruction builder already applies to `effectiveHalf`).

### P2 — Creative kinds force the custom compositor on the whole pass
One creative boundary → every preview frame (not just the window)
pays BGRA source conversion + CI render, and export gains a full
extra pass at full canvas (custom-compositor EDL pass, overlays
deferred to transcode). Inherent to per-composition
`customVideoCompositorClass`; mitigation is keeping the non-window
path minimal (landed fix helps) and being honest in UI copy that
creative transitions cost preview smoothness on long cuts. Dip /
crossfade alone keep the default compositor — near-free.

### P2 — Zero-strength effect filters still run at window endpoints
`screen`/`faded`/`dissolve`/`rgbSplit` early-out at identity ✓, but
`CIZoomBlur` (amount→0), `CIGaussianBlur` (radius→0),
`CITwirlDistortion` (angle→0) and `CIKaleidoscope` run full-canvas
at bell-envelope endpoints where they are identity. Zoom blur at
amount 26–36 mid-window is the single most expensive node in the
engine (multi-tap, 1080×1920, 60fps preview). Add amount/radius/
angle guards in `beatDropZoom`, `tempoRamp`, `neonTrail`,
`morphWarp` (identity at 0, so parity-safe).

### P2 — Same filter instance reused multiple times in one graph: verify on device
The creative engine's cache returns one `CIColorMatrix` etc. per
compositor; `echoGhost` puts up to 6 `faded()` nodes (same instance,
different inputs/alphas) into one frame graph, `kaleidoscope` two
dissolves. This relies on `outputImage` snapshotting parameters into
an immutable node — standard Core Image behaviour, and the grade
cache already relies on the weaker form (once per frame). If a
device build shows ghosts sharing alpha/image, this is why; fix
would be a small pool per name. Flagging as verify, not a bug claim.

## Per-frame allocations / filter reuse (audited, mostly fine)

- Filters: reused — grade chain (`LookGradeFilterCache`), opacity
  matrix, creative engine cache. Cold cost is per preview rebuild
  (new compositor instance), ~a dozen `CIFilter(name:)` — negligible
  next to a composition rebuild. `CIContext` reused per instance,
  recreated only on render-context change ✓.
- Remaining per-frame allocs are CI graph nodes + parameter objects:
  plain crossfade custom path ≈ 2 `CIImage(cvPixelBuffer:)`,
  8 `CIVector`, 2 matrix/transform/over node triples, black base +
  crops, grade ≤6 nodes + dictionaries. Creative adds the effect
  graph (25 `apply(` sites; per effect ~3–12 nodes, each with
  `NSNumber`/`CIVector`/`CIColor` params and `[(String, Any)]`
  arrays). ~1–3k small objects/sec at 60fps — noise next to pixel
  traffic; `autoreleasepool` in `startRequest` drains them ✓.
  Black-base `CIImage(color:).cropped` could be cached per extent;
  not worth state for one node.
- `layerImages` array + crop per layer on non-transition frames:
  removed by the landed fix.

## Two-input memory / bandwidth (the real budget)

BGRA frame: 1080×1920 = 8.3 MB; 4K take (2160×3840) = 33 MB.
Source buffers arrive at *take* resolution (preview canvas cap does
not cap decode/conversion), output at canvas resolution.

- Crossfade/creative window, 1080p takes: 2 sources + output +
  intermediates ≈ 25–40 MB transient, pooled by AVFoundation/CI.
  Read traffic ≈ 2×8.3 MB × 60fps ≈ 1.0 GB/s before effect nodes.
- 4K takes: sources alone 2×33 MB/frame ≈ 4.0 GB/s read at 60fps,
  plus AVFoundation's BGRA conversion writes and **dual HEVC
  decode** — that, not blend math, is the preview-fps risk in
  windows. Creative adds a third track's decoder warm around the
  window (main + head + extension; 2 referenced per instruction)
  and multi-intermediate effects (echoGhost 6 overs, neonTrail
  edges+blur+2 screens, kaleidoscope 2 warps + 3 dissolves) —
  intermediates are canvas-size (8.3 MB at preview cap) and pooled,
  but each is a full-canvas pass.
- Default-compositor path (dip/crossfade, no Look): sources stay in
  native YUV (~half the bytes), hardware blend — transitions are
  close to free outside dual decode.
- Export: same graphs offline at full canvas; a 4K creative export
  is the thermal worst case (two-input + effect + grade transcode +
  overlay transcode). No fps risk; watch export time.

Preview-fps summary: dip ≈ no impact; crossfade = dual decode for
≤1.5 s per boundary (default 0.4 s, halvable per P1); creative =
dual decode + effect graph in window *and* custom-compositor tax on
every frame of the preview. On the iPhone 17 Pro Max the blend/effect
math at 1080×1920 should hold 60fps; dropped frames in windows will
come from dual 4K decode + BGRA conversion first — if device testing
shows window judder, the lever is preview source downscale, not
shader micro-optimisation.

## Crash checklist (transition-specific)

- Insert/scale/instruction validate-and-throw: guarded (`avTry`,
  guarded wrappers), failures degrade per boundary, never fail the
  build ✓. Unknown kind → hard cut ✓. First-clip transition ignored
  ✓. Zero/negative half → no window ✓ (non-finite: P1 above).
- Instruction spans tile the timeline (head/body/tail, body guarded
  `bodyEnd > bodyStart`, tail/head halves > 0 by construction) — no
  zero-duration instructions, ramps inside their instruction ranges
  under the overlap cap ✓.
- Compositor: missing source frame → layer skipped, both missing →
  black frame, still finishes exactly once ✓. Opacity filter nil →
  unfaded top layer (hard cut look), no crash ✓. Creative spec on a
  copied instruction: spec rides the instruction subclass; if
  AVFoundation copies without subclass fields the effect silently
  doesn't run and layers composite plainly at opacity 1 (incoming
  over outgoing) — wrong look, no crash; same copied-instruction
  caveat as grade params.
- Determinism: progress quantised to frame grid, hash-seeded noise —
  no wall clock in the effect path ✓ (preview/export parity).

## Verification

Landed hunk re-read in place; behaviour argued case-by-case above
(spec present/absent × layers present/absent × opacity 0). No Swift
compiler or device in this environment, and the tree is mid-swarm —
compile + on-device window-fps check (4K takes, crossfade + one
creative kind, with and without a Look) still owed by the parent
build. TS untouched, so no lint/typecheck run.
