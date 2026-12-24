# Fast / rhythm edit modes — diagnosis (read-only audit, 2026-12-24)

User report: "the fast modes don't work for video cuts."
Scope: UI → EDL → compositor trace. No code edited. Line numbers at audit
time (editor.tsx is being redesigned concurrently; logic lines may shift).

## Verdict

The plumbing is intact; the mode math makes the modes no-ops or
self-amputating in the exact conditions a user creates them in:

1. **Fast Cuts is an exact no-op when existing cuts are ≤ ~1.07 s** —
   which is what the Shuffle "Fast" (1 s) and "Rapid" (0.5 s) paces
   produce. Tap → identical EDL → identical preview key → nothing visibly
   happens.
2. **Fast–Slow–Fast deletes its own final fast third** whenever the cut
   fills the song region (the normal case): slowing the middle third to
   0.5× stretches the timeline to 4/3 of the region, then re-clipping to
   the region amputates everything after the slow stretch.
3. **Repeat/Stutter silently lose plays + the remainder** near the end
   of the cut for the same clip-to-region reason, and the one notice
   that could explain dropped cuts is erased by the caller.

## Data flow (verified working)

- UI: Edit Modes tab → `DropdownPicker<RhythmModeId>` onChange
  (`src/app/project/editor.tsx` ~1493-1505; picker fires correctly,
  `src/components/DropdownPicker.tsx:62-65`; disabled only when
  needsTwoTakes/needsTarget unmet).
- `handleApplyMode` (editor.tsx ~675-708) → pure mode functions in
  `src/lib/editModes.ts` → `commitEdl(next)` (~390-410):
  re-layout → `reanchorSegments` (`src/lib/edl.ts:352-386`) →
  `validateEdl` (edl.ts ~447-505) → `studio.applyEdl`
  (`src/store/StudioContext.tsx:476-483`, plain patch, no gating).
- Preview: `previewRequest`/`previewKey` (editor.tsx ~867-879) rebuild
  from the EDL JSON; `edlToCompositeRequest` (edl.ts ~579-643) emits one
  clip per segment; Swift builder inserts each clip sequentially at a
  cursor and retimes by speed (`MvmtCompositorModule.swift` ~1143-1310).
  Short clips are fine natively (guard is only `clampedDuration > 0.01`).
- Pure mode functions pass their unit tests (`tests/edl.test.cjs`
  ~733-830) — but those tests use 150-frame (5 s) segments and a region
  larger than the cut, i.e. conditions the real shuffle never produces.

## Root cause 1 — Fast Cuts no-op at real cut lengths

- `FAST_CUT_PIECE_SECONDS = 0.75` → piece = 23 frames at 30 fps
  (editModes.ts:87, `fastCutPartials` :214-245).
- Split points start at `segStart + 23` and a point is dropped when the
  remaining tail is < `MIN_FAST_CUT_TAIL_FRAMES = 10` (:90, :225-231).
  So a segment needs ≥ 33 frames (1.1 s) to split at all.
- Shuffle paces (`src/types.ts:151-156`): chill 4 s, normal 2 s,
  **fast 1 s (30 f), rapid 0.5 s (15 f)** — both under the threshold.
- Unsplit pieces still get round-robin take reassignment (:233-242),
  but a shuffled cut already alternates takes, so reassignment lands on
  the same takes. Simulation against the compiled lib (30 s cut,
  2 takes alternating): segment lengths 15/23/30/32 f → output EDL
  byte-identical in take/start/duration; 33 f+ → splits. Identical EDL
  ⇒ identical `previewKey` ⇒ no preview rebuild, no timeline change,
  and `handleApplyMode` still auto-plays from 0 — reads as "broken".
- Even at Normal pace (60 f) pieces become 23+23+14 f — a modest change,
  easy to miss vs. the "rapid-fire" promise.

## Root cause 2 — Fast–Slow–Fast amputates its ending

- `applyFastSlowFast` (editModes.ts:276-301): thirds of the cut, middle
  set to `speed: 0.5` (:296), then
  `clipEdlToFrames(layoutSegments(...), regionFrames)` (:300).
- A cut normally fills the region, so timeline becomes
  ⅓ + 2·⅓ + ⅓ = 4/3 × region; clipping to the region keeps exactly
  first-third + slow-middle and **deletes the entire final fast third**.
  Simulation (10×90 f segments, region 900 f): output 900 f, speeds
  `1×13, 0.5×4`, last segment is slow — no fast ending at all.
  The doc comment (:283-285) even predicts "the final third may shrink
  or vanish" — in practice it always vanishes.
- Secondary: followers after the slow stretch keep pre-stretch source
  starts (reanchor stretch guard, edl.ts:363-385) — moot while clipped,
  but any fix that preserves the ending must decide their sync story.

## Root cause 3 — Repeat/Stutter truncation + erased notice

- `applyRepeat` (editModes.ts:314-345) adds `repeatCount × slice` of
  extra timeline, then clips to region (:344). On the last segment
  (simulation): 4th play and the remainder are clipped — 3 plays, tail
  footage gone. Anywhere in the cut, the final `repeatCount × slice`
  of the video is silently amputated.
- `commitEdl` reports validation drops via `setShuffleNote`
  (editor.tsx ~402-408), but `handleApplyMode` then unconditionally
  calls `setShuffleNote(null)` (~702-704), erasing the explanation.
- Minor: re-applying Repeat to the same segment generates duplicate
  segment IDs (`-r2`, `-r3` already exist) — breaks React keys /
  selection identity, not rendering.

## Minimal fix (proposed, not applied)

1. **Fast Cuts**: make piece length adaptive — target
   `min(0.75 s, median segment length / 2)` (floor ~0.25 s / 8 f), and
   relax the tail-merge rule proportionally, so Fast/Rapid cuts actually
   subdivide. Alternatively split every segment into 2+ pieces regardless
   of absolute length. Keep total length + alternation invariants.
2. **Fast–Slow–Fast**: budget the thirds against the region *after*
   stretching — e.g. slow only the middle ~1/6 of source time, or
   shorten outer thirds, so fast+slow+fast fits the region; or don't
   clip and let the cut exceed the region (song ends — worse). Simplest:
   middle source span = region/6 at 0.5× occupies region/3; outer
   thirds region/3 each. Ending survives.
3. **Repeat/Stutter**: same budgeting — or surface truncation: don't
   erase the drop notice in `handleApplyMode` (only clear when commit
   reported nothing), and/or refuse/adjust when the loop would clip.
4. Unique IDs on repeat copies (suffix with a counter/nonce).

## Tests to add (tests/edl.test.cjs)

- Fast Cuts on 30 f and 15 f segment cuts (fast/rapid pace): segment
  count increases, total frames unchanged, alternation holds.
- Fast–Slow–Fast with region == cut length: output contains fast
  segments after the slow stretch; total == region.
- Repeat on final segment: either all plays present or explicit
  truncation signal; IDs unique after double-apply.
- Commit-path test: mode result through reanchor+validate keeps
  segment count (guards the notice-erasure class of bug).

## Not the cause

Dropdown wiring, store apply, preview rebuild key, EDL→request mapping,
and Swift clip insertion/scaling all verified correct by inspection.
Shuffle timing/sync untouched by all proposed fixes.
