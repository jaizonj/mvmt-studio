# MVMT Studio — Scoreboard (brute-force scoring loop)

Owner: scorekeeper (defines the system + maintains this board; **never scores
their own work**). Companion: `docs/REDESIGN-LEDGER.md` (defects, audits,
change log), `docs/REDESIGN-DARK-EDITOR.md` (spec), references
`~/workspace/mvmt-redesign-dark-v2/01..10-*.webp`.

**Directive (Jaizon, 2026-12-24):** every screen / effect / feature gets
numeric scores from independent QA + an adversarial critic (reference
fidelity, visual quality, perf, stability), recorded here; iterate until the
bar is met; re-score after fixes with fresh renders; never self-certify;
evidence or it didn't happen.

**Board created:** 2026-12-24 09:33 UTC, HEAD `7031129`.
**Board updated (this transcription):** 2026-12-24 11:36 UTC poll,
HEAD `7031129`, working tree dirty (161 porcelain entries, swarm in
flight). Scores below are transcribed verbatim from
`docs/audits/score-*.md` (9 files) + `docs/audits/critic-pass.md`;
no score was invented, averaged across audits, or re-derived here.
**Result of the round: zero PASS. Every scored item is `ITERATE`
(below bar) and/or `UNVERIFIED` (device/CI/populated-render evidence
missing).** All audits bound their scores to a moving, dirty tree at
their own snapshot time (09:32–11:21 UTC); per §4.7 any later code
change makes a score stale — several already are (see §7.11).
Full per-source tables + defect lists: §7. History: §6.

---

## 1. The bar

Each item is scored **0–10 on four axes** (one decimal):

| Axis | Question it answers |
|---|---|
| **Fidelity** | Does it match the reference / spec / intended behaviour exactly (layout, copy, controls present-and-real, no invented or dead UI, preview == export where applicable)? |
| **Visual quality** | Does it look finished at full size (typography, spacing, colour, edges, motion feel, no artefacts)? |
| **Perf** | Does it hold frame rate / latency / memory on realistic content (60fps preview target, no jank, bounded precompute and export cost)? |
| **Stability** | Does it survive edge cases without crash, data loss, stuck states, or silent wrong output (empty/long/imported media, interruption, relaunch)? |

**Overall** = mean of the four axes, rounded to one decimal.

> ### BAR — an item PASSes only when ALL hold
> - **Overall ≥ 9.0**, AND
> - **no axis < 8.0**, AND
> - **zero open P0 and zero open P1** defects for that item, AND
> - the score rests on evidence at or above the tier required in §2
>   (a passing number on weak evidence is void).

Anything else is `ITERATE` (scored, below bar, defects listed) or
`UNVERIFIED` (cannot be evidenced yet — exact missing evidence named in the
row) or `BLOCKED` (a named external blocker prevents iteration, e.g. no
device build, Swift not compiling in CI).

**P0** = broken / wrong picture / crash / data loss / parity break / dead
end. **P1** = visibly off-spec, perf below target, feature silently wrong,
or a control that misleads. P2/P3 (polish) are logged in the ledger and do
not block PASS, but the critic must still name them.

### Score anchors (calibrate every scorer to these)

| Score | Meaning |
|---|---|
| 10 | Indistinguishable from reference/intent; no defect found under adversarial probing. |
| 9 | Ship-quality; only P2/P3 nits remain. |
| 8 | Good; minor deviations a user would notice on inspection. |
| 7 | Works, but visibly off / janky / fragile in a named way. |
| 5 | Half-done: major gaps, but the core path functions. |
| ≤3 | Broken, misleading, or mostly absent. |
| — | Not scored. Never write 0 for "unscored" and never write 0 open P0/P1 for "not yet counted". |

### Two scorers, lower score wins

Every item needs **two independent scorers**: QA (systematic checklist vs
reference/spec) and an adversarial critic (tries to break it, hunts bloat,
dead controls, parity breaks, perf cliffs). Record both; the axis score on
the board is the **lower** of the two. Averaging away a critic's finding is
banned. Scorers must not have implemented the item they score (§4).

---

## 2. Evidence hierarchy (ranked) and score caps

Evidence types, strongest first:

1. **Device** — Jaizon's iPhone (sideloaded build), screenshots/screen
   recording + his verdict. The only tier that can grant `device-verified`
   in the ledger.
2. **CI build** — GitHub Actions build log proving Swift/TS compiles and
   links (this machine has no Mac/simulator; uncompiled Swift is a claim,
   not evidence).
3. **Fresh web render vs reference** — current-tree render captured this
   iteration, placed side-by-side with the reference, same state/viewport.
4. **Tests passing** — named test command + output (count pass/fail), run
   this iteration on the current tree.
5. **Code audit** — reference-vs-code checklist with file:line citations.
6. **Agent report** — an implementer's handoff. **Report alone = no score.**
   It may point scorers at evidence; it is never itself evidence.

Caps (a score above the cap for its evidence tier is void and reverts to
`UNVERIFIED`):

| Evidence actually held | Cap |
|---|---|
| Agent report only | **no score at all** |
| Code audit only | every axis ≤ 7.9 (cannot PASS) |
| Fresh web render (no device) | Fidelity, Visual ≤ 8.9 (web ≠ iOS native rendering, fonts, safe areas, haptics, camera) |
| Tests only (pure-logic item) | Perf, Stability ≤ 9.5 for the logic; Fidelity/Visual still need a render |
| CI build (no device) | Stability ≤ 8.9 for native/Swift paths (compiles ≠ runs correctly) |
| Device | uncapped |

Consequence, stated plainly: screens, haptics feel, masking picture
quality, and preview fps **cannot PASS without a device build** (and, for
Swift, a green CI build first). Pure-logic items (0.1s chop core, Auto
transition logic, framing math) can PASS on tests + render + audit.
Items that cannot be evidenced are `UNVERIFIED` with the exact missing
evidence named — never given a passing score on claims.

Evidence links in the table must resolve: file path + timestamp, render
image path, CI run id, or test command + result summary. Store renders
under `docs/scoreboard-evidence/<YYYY-MM-DD>/<item-id>/` (reference copy +
fresh render + notes). "Looked fine" with no artefact = no evidence.

---

## 3. Inventory — every scoreable item

Transcription rules for this round (2026-12-24): (a) a row shows the
score(s) its source audit actually gave, with source + snapshot time;
where QA and critic both scored the same item, both are shown / the
lower axis is the board axis per §1; (b) audits that used different
axes (`score-perf-stability.md`: Correctness/Code-quality/Perf/
Stability; `score-features-qa.md`: Visual/UX) are **not** laundered
into Fidelity/Visual — they are quoted as-is in §7 and marked `‡`;
(c) `†` = source score exceeds the §2 cap for the evidence held
(code/tests, no device) — transcribed, but void for PASS;
(d) P0/P1 counts are per-source at that snapshot and **overlap
between audits — never sum them**; (e) `*` = empty-state-only score.
Overall is shown only where the source gave one.

### 3a. Reference screens (10) — QA: `score-screens-qa.md` ~10:39 UTC, iteration2 web renders (Fid/Vis only, Perf/Stab `—`); critic: `critic-pass.md` 11:21 UTC, code audit only (cap 7.9)

| ID | Item | Fid | Vis | Perf | Stab | Overall | P0/P1 open | Evidence / scorer | Status | Defects / missing evidence |
|---|---|---|---|---|---|---|---|---|---|---|
| S01 | Studio home | — | — | — | — | — | 0 proven app P0; evidence P0-E1/E2 | screens-QA | UNVERIFIED | Blank/black capture + stale/mislabelled compare; launch lands on Record+song sheet, so no Studio-home evidence. Re-capture + device. |
| S02 | Projects | 7.5 | 7.5 | — | — | — | P1 listed | screens-QA | ITERATE | Search icon missing; grey placeholder card w/ teal selection outline, no duration badge; ~60% dead space. Perf/Stab/device missing. |
| S03 | Song Picker | 4.0* | 7.0* | — | — | — | P1 listed (empty) | screens-QA | UNVERIFIED (populated) | *Empty sheet only: occludes record button, "Done" with no track; waveform/handles/Library unevidenced. |
| S04 | Record | 5.5 | 6.0 QA / 7.0 critic | 6.5 critic | 6.5 critic | 6.4 critic | P1: QA layout + critic P1-1 | screens-QA + critic-pass (Record) | ITERATE / device UNVERIFIED | `+ Video` pill clipped left; icons clustered right; zoom pill vs reference selector; timer unlabelled; **zoom labels lie: 2×/3×/5× are actually 1.6×/2.4×/3.75×** (critic P1-1). Camera/device missing. |
| S05 | Takes | — | — | — | — | — | unscored | screens-QA | UNVERIFIED | No iteration2 render at all (P0-E4). Populated takes render + device missing. |
| S06 | Shuffle | — | — | — | — | — | P1 listed (empty) | screens-QA | UNVERIFIED (populated) | Editor empty state only; no timeline/Reshuffle evidenced; duplicate "scrolled" capture (P0-E3). |
| S07 | Edit | — | — | — | — | — | see critic Editor | screens-QA (no Edit render); critic-pass Editor 6.5/6.0/6.0/6.5, overall **6.3**, P1×2 | ITERATE (critic) / UNVERIFIED (populated render) | Header said Shuffle, so Edit has literally no render. Critic: Background/Scene sprawl + triple-mirrored state (P1-6/P1-7, §7.10). |
| S08 | Mix & Master | 4.5* | 6.5* | — | — | — | P1 listed (empty); haptics P1 | screens-QA; score-features-qa | UNVERIFIED (populated) | *Empty dead-end: "pick one, then come back" with no pick button; EQ/A-B unevidenced. Zero haptics in mix-master (features P1). |
| S09 | Export | 5.0* | 7.0* | — | — | — | P1 listed (empty); critic Export P1×2 | screens-QA; critic-pass Export 6.0/7.0/6.5/7.0, overall **6.6** | ITERATE (critic) / UNVERIFIED (populated) | *Empty only: presets/toggles/Export unevidenced. Critic P1-2 target-size estimate ignores encoder floor (≈22 MB floor sold as "≈10 MB"); P1-3 lyrics/watermark failure = silent success; P1-4 preview 60fps vs Balanced/Small export 30fps parity. |
| S10 | Settings | 5.0 | 6.5 | — | — | — | P1 listed | screens-QA | ITERATE | Bloat vs 4-row reference: triple-redundant quality/frame-rate/capture chips; switch thumbs clip; "Native media engine" row clips; legacy logo. Perf/Stab/device missing. |

Screens headline (source): only S02/S04/S10 rendered comparably to
reference, none reaches the 8.0 axis floor; populated S03/S05/S06/
S07/S08/S09 have zero visual evidence; no Perf/Stability evidence
for any screen (P0-E5). Evidence defects P0-E1…E5 in §7.1.

### 3b. Features / effects / engine (24 + 3 added this round: F25–F27)

| ID | Item | Scores (source, snapshot) | Overall | P0/P1 open (per source) | Status | Defects / missing evidence |
|---|---|---|---|---|---|---|
| F01 | Fast / rhythm modes | ‡ perf-stability: Correctness 9.5 / Code 9 / Perf 9 / Stab 9; features-QA directive: Pass | — (not given) | none listed in those audits | UNVERIFIED (device) | Adaptive piece target + Fast–Slow–Fast fix code-verified, test:edl 64/64; device feel/playback of each mode missing. Not a PASS (axes ‡, no device). |
| F02 | Extra FX removal | ‡ perf-stability 7/6/7/8.5; critic Bloat/surface 5.0/—/5.0/6.0 | 5.3 critic | P1×1 each audit | ITERATE (stale) | JS/UI/store removal complete; perf audit: 28,346 lines ExtraStyles Swift + bridge still shipped. **Stale:** critic (11:21) saw `ExtraStyles*.swift` deleted *during* its audit — recount + CI build required before any new score. |
| F03 | Preview fps / quality | ‡ perf-stability 9/9/8.5*/8.5* (*capped, device thermals UNVERIFIED) | — | critic P1-4 | ITERATE / UNVERIFIED (device) | Preview floored 60fps, canvas capped 1080×1920; but preview smoother than Balanced/Small 30fps exports (parity P1-4). Device fps/thermals + preview==export frames missing. |
| F04 | Haptics | features-QA 8/8/9/9 † | — (source: "Below bar") | P1 (panel coverage) | ITERATE / device UNVERIFIED | All P0 sites present, recording gate, toggle persisted; BackgroundPanel/AspectPanel/mix-master zero haptics; settings chips + countdown ticks missing (P2). Feel/mic-bleed device-only. |
| F05 | 0.1s audio chop | features-QA 9/9/9/8 † | — (source: "Below bar") | P2 only (test-script wiring, 09:32) | ITERATE / device UNVERIFIED | Core+picker code/test-verified (14/14 scorer-run; perf audit later: test:audioregion 15/15, script added mid-swarm). Device drag/haptic density missing. |
| F06 | Masking — edge quality | masking-QA 7.5/6.5/5.5/7.0; animated-composite edge 7.0/6.0/5.5/6.5 | 6.6 / 6.3 | masking P1-4, P1-5 (of 9) | ITERATE / UNVERIFIED | ~25-pass refiner perf unproven, guided upscale dead in integrated path, adaptive saver tier breaks preview/export fringe parity; HEVC matte range unverified. Device hair/locs frames + CI missing. |
| F07 | Masking — temporal stability | masking-QA 7.5/6.0/6.5/7.0 | 6.8 | masking P1-1, P1-2 | ITERATE / UNVERIFIED | **`flowSign/flowSignY=+1` unverified guess** — if wrong, midpoints/EMA ghost the wrong way, baked into cache. Live interim synchronous/stateful/order-dependent. One device clip decides P1-1. |
| F08 | Masking — precompute / cache | masking-QA (matte cache) 7.9/7.0/6.0/7.5 | 7.1 | masking P1-3, P1-5 | ITERATE / UNVERIFIED | Unbounded precompute: no duration/sample cap, ~470 MB temp flow per 60 s take, thermal pause can starve queue. Bounded-cost + CI/device proof missing. |
| F09 | Person-mask engine + background composite (whole) | masking-QA 7.4/6.5/6.4/7.1 (11:15); AI-isolation-QA 6.8/6.5/5.8/5.8 (11:12); effects-critic 7/6/5/7 (09:48, stale) | **6.9 / 6.2 / 6.3** | masking-QA: **0 proven P0 / 9 P1** (recount; supersedes old 5 P0/9 P1 — all 5 P0 fixed in-tree); AI-QA: 1 P0 fixed 11:13 / 7 P1; effects-critic: 0 P0 / P1s (several fixed after, §7.11) | ITERATE / UNVERIFIED | Preview-while-preparing ≠ export matte; no device/CI evidence for any of it. Sub-items F06–F08 cannot PASS while F09 has open P1s. Full defect lists §7.5–7.7. |
| F10 | Moving / animated posters | animated-posters-QA 3.5/5.5/4.5/5.0 (10:47); composite item 5.9/5.3/5.6/6.5 (10:45); effects-critic bundle 4/6/7/7 (09:48) | **4.6 / 5.8 / 6.0** | posters-QA 3 P0/9 P1; composite 1 P0/7 P1 | ITERATE (stale — re-score) | At 10:47 only 15/75 named posters reachable, loop posters no animate switch/morph, still-poster bloom restarts per cut. **Appendix generated 11:34 after wiring ALL posters supersedes the coverage claim — unscored.** Loop seam P0 (F14), 10 fps plate stepping. |
| F11 | Poster mode (poster composite) | person-effects per-mode table §7.8; masking-QA person effects 7.0/6.5/6.5/6.5 | 6.6 (masking) | person-effects 2 P0/5 P1 at ~10:14 (stale, see F25) | ITERATE / UNVERIFIED | Bridge seam defects at person-effects snapshot; later masking audit describes single translator — conflict = stale, re-score on settled tree + device. |
| F12 | Stencil mode | person-effects: stencil 7.2/7.0/7.9/7.2; silhouette 7.5/7.0/7.9/7.5; duotone 6.8/7.0/7.9/7.5 | 7.3 / 7.5 / 7.3 | P1-3/P1-4 (tiles, levels carry-over) | ITERATE / UNVERIFIED | No threshold/levels/invert UI; picker tiles not person-shaped. Picture UNVERIFIED (cap 7.9, no device/CI). |
| F13 | Cartoon locations | no numeric score in any source | — | effects-critic P1 (absent at 09:48); features-QA "Pass, 33 files wired" (09:32) | UNVERIFIED (contradictory snapshots) | Catalog present ~09:35, gone by 09:48 per critic (stored `cartoon-*` sanitizes to None); features-QA earlier said wired. Moving target — re-grep + render + device required. No score invented. |
| F14 | Animated loops | composite + posters-QA (F10); features-QA directive Partial | see F10 | composite P0-1 seam; P1-2/P1-3 | ITERATE / UNVERIFIED | **P0 loop seam jump in all 6 animated poster assets** (SSIM 0.28–0.42 at wrap vs ~0.99 mid-loop); plate motion 10 fps-bucketed (2.5 fps at 0.25×); 720p-class plates upscaled 1.5–3.5×, no 4K plate; features-QA: loops 8 s not 10 s, corrupt/incomplete assets in tree (P1). |
| F15 | Aspect / framing | effects-critic 7/7/9/8 †; masking-QA aspect 7.5/6.5/7.0/7.5 | 7.8 / **7.1** | masking P1-9; effects P2 (21:9) | ITERATE / UNVERIFIED | Portrait→16:9/21:9 placement floor may not recover full body; edge radii scale by width (under-choke landscape→9:16); 21:9 canvas 2560×1080 silently repaired by native to ~2540×1088. Device sweep per aspect missing. |
| F16 | Transitions — 32 kinds (§3c) | effects-critic bundle 7/6/7/8 (09:48); critic-pass Transitions 6.5/6.5/6.0/6.5 (11:21) | 7.0 / **6.4** | critic P1×1 (beat presets); effects P1 (kernelStatus/Auto contradiction) | ITERATE / UNVERIFIED | Beat presets assume 120 BPM undisclosed (critic P1-5); kernelStatus/picker/Auto contradict; catalog params mostly inert. **No per-kind scores exist — §3c remains unchecked; F16 cannot PASS.** Device kernels unverified. |
| F17 | Transitions — Auto | bundled in F16 effects score; no separate numeric score | — | effects P1/P2 | ITERATE / UNVERIFIED (separate) | Two Auto systems (one dead code); live Auto hash ignores stored seed — picks change on reshuffle. Separate QA+critic score missing. |
| F18 | Transition inspector | bundled in F16; critic P1-5 is inspector-specific | — | P1-5 | ITERATE / UNVERIFIED (separate) | "½/1/2 beat" chips = assumed 120 BPM, undisclosed. Fresh render + device interaction missing. |
| F19 | Transition markers | bundled in F16; no separate numeric score | — | unscored separately | UNVERIFIED (separate) | Markers code-audited only (width=drag/scrub/a11y). Render at zoom/cut densities + device tap/drag missing. |
| F20 | Motion system | effects-critic 8/7/9/8 † | 8.0 (FAIL) | P2s only in that audit | ITERATE / UNVERIFIED | Tab spring without ReduceMotion config; accordion a11y residue; ShuffleSettle re-deal on index change. Device feel missing; Visual* unverified in source. |
| F21 | Engine hardening | ‡ perf-stability compositor 9/9/8.5/9; export pipeline 9/9/8.5/9 | — | 0 P0 in perf audit | UNVERIFIED (CI/device) | appendGuarded/OnceFlag, export cancel gates code-verified; Swift compile, device stress UNVERIFIED. Axes ‡ — not a board PASS. |
| F22 | Robustness | ‡ perf-stability robustness 9.5/9/9/9.5; sync 9.5/9/9/9.5; memory/media 9/9/9/9; JS rerender 9/8.5/8.5/9 | — | 0 P0; P2 lint/final-tsc unverified | UNVERIFIED (device/final tree) | Atomic save/quarantine/sanitizers/ErrorBoundary verified; tests 315 pass/0 fail final (14 suites, 2 transient). Final-tree tsc + lint timed out under swarm load — UNVERIFIED, not passes. |
| F23 | Perf (whole) | ‡ perf-stability Overall Correctness 9.0 / Code 8.6 / Perf 8.6 / Stab 9.0 | ≈8.8 (source) | 0 P0 / 1 P1 (Extra FX native, F02) | ITERATE (below ≥9 bar) | Driven by incomplete Extra FX removal + unverified lint/Swift/device. No measured device fps/memory/thermals anywhere. |
| F24 | Shared components + design tokens / bloat | critic Bloat/surface 5.0/—/5.0/6.0; Background/Scene 6.0/5.5/5.5/6.0 | **5.3 / 5.8** | P1×1 bloat; P1×2 scene | ITERATE | ~30 controls in BackgroundPanel vs simple-pages rule (P1-6); triple-mirrored background state (P1-7); assets 581 MB on disk, ~54 MB bundled incl. both orientations, untracked-asset commit risk; dead store state (P1-8). |
| F25 | Person effects (10 modes) — added | person-effects-QA per-mode §7.8 (~10:14); masking-QA 7.0/6.5/6.5/6.5 (11:15) | mode range **2.3–7.5**; masking 6.6 | person-effects 2 P0/5 P1; masking P1-7/P1-8 | ITERATE (stale seam — re-score) | At 10:14 neon-outline/ink-splatter/echo-clone id mismatch → silently Natural (2.3 each), most new-mode controls dead (P0-2). Masking 11:15 describes single translator + picker-promise-wins, but `renderLayers` has no native side (stack → Natural silently, P1-7) and bridge-contract test red 22/23 (P1-8). Device sweep of all 10 modes missing. |
| F26 | Animated poster + mask composite — added | animated-mask-composite: composite 5.5/4.5/5.0/6.0; edge-vs-busy 7.0/6.0/5.5/6.5; resolution 4.0/4.0/6.0/6.5; parity 7.0/6.5/6.0/7.0 | item **5.8** | 1 P0 / 7 P1 | ITERATE / UNVERIFIED | Seam P0, 10 fps plate, 720p plates, double-scale on aspect mismatch, still-poster restart per cut, overscan reveal, assumed-120 beat-sync, no composite-payload tests. |
| F27 | AI isolation (segmentation/chroma/adaptive) — added | AI-isolation-QA 6.8/6.5/5.8/5.8 (table; text says Stability 5.5 — source inconsistency, §7.7); masking-QA AI isolation 7.5/6.5/6.0/7.0 | **6.2 / 6.8** | AI-QA 1 P0 fixed 11:13 / 7 P1 | ITERATE / device UNVERIFIED | No device/CI evidence; benchmarks instrumented, zero measured numbers; preview-while-preparing ≠ export; unbounded precompute; two light-match systems stack; no-person/missing-plate silence; panel bloat. |

**Inventory count: 37 items** (10 screens + 27 features/engine),
plus the 32-kind transition sub-checklist below. Add new items as
new rows with new IDs; never renumber or delete a row (mark
merged/retired in the history log).

### 3c. Transition kinds sub-checklist (F16 — all 32 must be checked)

Ids as in `src/lib/transitions.ts` at snapshot. Each kind: checked ☐,
open P0/P1 count, evidence link. F16's scores are capped by its worst kind:
one broken kind = open P0/P1 on F16 = cannot PASS.

| # | Kind | ✓ | P0/P1 | Evidence | # | Kind | ✓ | P0/P1 | Evidence |
|---|---|---|---|---|---|---|---|---|---|
| 1 | cross-dissolve | ☐ | unscored | — | 17 | swirl | ☐ | unscored | — |
| 2 | dip | ☐ | unscored | — | 18 | page-curl | ☐ | unscored | — |
| 3 | whip-pan | ☐ | unscored | — | 19 | beat-drop-zoom | ☐ | unscored | — |
| 4 | zoom-blur | ☐ | unscored | — | 20 | bass-shake | ☐ | unscored | — |
| 5 | spin | ☐ | unscored | — | 21 | lyric-swipe | ☐ | unscored | — |
| 6 | slide | ☐ | unscored | — | 22 | strobe-cut | ☐ | unscored | — |
| 7 | push | ☐ | unscored | — | 23 | vinyl-spin | ☐ | unscored | — |
| 8 | wipe | ☐ | unscored | — | 24 | tape-rewind | ☐ | unscored | — |
| 9 | iris | ☐ | unscored | — | 25 | neon-trail | ☐ | unscored | — |
| 10 | glitch | ☐ | unscored | — | 26 | mirror-flip | ☐ | unscored | — |
| 11 | rgb-split | ☐ | unscored | — | 27 | prism-split | ☐ | unscored | — |
| 12 | film-burn | ☐ | unscored | — | 28 | echo-ghost | ☐ | unscored | — |
| 13 | light-leak | ☐ | unscored | — | 29 | tempo-ramp | ☐ | unscored | — |
| 14 | morph-warp | ☐ | unscored | — | 30 | shutter | ☐ | unscored | — |
| 15 | kaleidoscope | ☐ | unscored | — | 31 | occlusion-wipe | ☐ | unscored | — |
| 16 | pixelate | ☐ | unscored | — | 32 | location-jump-cut | ☐ | unscored | — |

Verified at snapshot: `TRANSITION_CATALOG` in `src/lib/transitions.ts`
contains exactly these 32 ids (legacy `dip`/`crossfade` aliases excluded).
**2026-12-24 scoring round: no source audit scored kinds individually**
(effects-critic: all 32 ids have Swift kinds, JS tests 26/26 at its
snapshot; critic-pass: all 32 claimed `shipped` with zero device
verification). Every kind therefore stays ☐ / unscored above —
checking any box would be inventing evidence. F16 = ITERATE (6.4 critic).

---

## 4. Scoring protocol (how a score gets on the board, and how re-score works)

1. **Poll first.** Before scoring, re-run the §5 poll. If the item's files
   changed within the poll window or an agent is known to be working on it,
   it is in-flight: either wait or score it explicitly as a moving target
   (status stays `UNVERIFIED`, note the timestamp). If files change
   *during* scoring, restart that item.
2. **Scorer ≠ implementer.** QA and critic must not have written the code
   (or the fix) they are scoring, and must declare any prior involvement.
   The scorekeeper never scores. Implementers may attach evidence; they
   may not propose their own numbers.
3. **Fresh evidence every iteration.** Renders are re-captured from the
   current tree each round (same reference, state, viewport; timestamped;
   stored per §2). Reusing last round's render after a fix is banned.
   Tests are re-run, CI run id is current, device build is identified.
   Bind every score to the tree state: date/time + HEAD + "dirty" note.
4. **Score independently, then reconcile defects — not numbers.** QA and
   critic submit scores + defect lists separately. Board axis = lower of
   the two. Defect lists are unioned; duplicates merged, severity = higher.
5. **Status is computed, not chosen.** PASS iff §1 bar fully met;
   ITERATE iff scored and below bar; UNVERIFIED iff required evidence
   missing (name it); BLOCKED iff a named external blocker stops iteration.
6. **Score changes require new evidence.** Any change (up *or* down) must
   cite the new artefact (render/CI/tests/device) and state what changed
   since the previous score. "Re-read the code and felt better" changes
   nothing. Previous scores are never overwritten silently — append to the
   §6 history log, then update the row.
7. **Staleness invalidates.** If an item's code/assets change after it was
   scored, its row reverts to `UNVERIFIED (stale — re-score)` until
   re-scored with fresh evidence. A PASS never survives a code change.
8. **Iterate loop.** ITERATE items go back to implementers with the unioned
   P0/P1 list (also entered in the ledger defect log). Fixes land →
   fresh evidence → independent re-score (preferably same QA/critic pair
   for continuity, still never the implementer) → repeat until PASS or
   BLOCKED with the blocker named to Jaizon.
9. **No partial-credit laundering.** Splitting an item, renaming it, or
   merging rows does not clear open P0/P1s; they follow the code. Overall
   app readiness = every row PASS; there is no averaged "app score" that
   can hide a failing row.

### Scorer submission template (copy per item, send to coordinator/scorekeeper)

```markdown
### Score submission — <ID> <item> — <YYYY-MM-DD HH:MM UTC>
- Role: QA | critic   Scorer: <agent/name>   Implemented this item? No
- Tree state: HEAD <sha>, dirty/clean, poll result <in-flight|settled>
- Evidence: <render paths vs reference | CI run id | test cmd + result | device build + Jaizon verdict>
- Scores: Fidelity x.x · Visual x.x · Perf x.x · Stability x.x (overall auto)
- Open P0: <n + one line each, file:line where known>
- Open P1: <n + one line each>
- P2/P3 noted: <list or none>
- Missing evidence (if UNVERIFIED): <exact artefact needed>
- Delta vs last score: <what changed + new evidence cited, or "first score">
```

---

## 5. Tree snapshot — in-flight vs landed (re-runnable)

**Update poll 2026-12-24 11:36 UTC: HEAD `7031129`, 161 porcelain
entries — tree still dirty/moving; every score in §3/§7 is bound to
its audit snapshot and stale on the next edit (§4.7).** Original
09:33 snapshot retained below for provenance.

**Snapshot: 2026-12-24 09:33 UTC (02:33 MST), HEAD `7031129`, tree dirty**
(~70 modified/deleted + ~50 untracked paths). Files modified within
5 minutes of the snapshot included `editor.tsx`, `export.tsx`,
`TimelineStrip.tsx`, `BackgroundPanel.tsx`, `backgrounds.ts`,
`Transitions.swift`, `MvmtCompositorModule.swift`,
`ExtraStylesCompositor.swift`, `docs/audits/js-perf.md`, and background
assets still being written. **Nothing on this board is settled enough to
score yet**; the classification below is for planning scorer assignments.

**In-flight at snapshot** (agent known running per coordinator, or files
actively changing): S01–S07, S09, S10 (screens via shared components/QA),
F01 fast modes, F04 haptics (core/components), F06–F09 masking (P0 fixes),
F10 moving posters, F13 cartoon locations, F14 animated loops,
F15 aspect engine, F16 transitions, F18 transition inspector,
F19 markers, F21 engine hardening, F23 perf, F24 shared components.
Also QA scoring itself (this board is its structure, not its results).

**Landed in tree, awaiting score** (code/assets present + ledger/audit
entry, not actively changing in the poll window — still `UNVERIFIED`):
S08 Mix & Master, F02 Extra FX removal, F03 preview fps config,
F05 0.1s chop (core + picker), F11 poster mode, F12 stencil mode,
F17 transition Auto, F20 motion system, F22 robustness (in part).

"Landed" means only "present in the tree". It confers no score, no PASS,
and no presumption of correctness — several landed items sit on audits
listing pre-fix P0/P1s that a scorer must recount (F09, F21, F22, F23).

**Re-run the poll before every scoring round** (from repo root):

```bash
date -u +"%Y-%m-%d %H:%M:%S UTC"; git log --oneline -3; git status --short | wc -l
find src modules docs tests assets -type f -mmin -10 ! -path "*/.build-*" -print
grep -c "id: '" src/lib/transitions.ts   # transition-kind recount (§3c)
```

Record the new snapshot timestamp in §6 and update §3 snapshot notes /
§5 lists in the same edit. If the poll shows movement on an item, its
score (if any) is stale per §4.7.

---

## 6. Score history log (append-only)

One row per scoring event. Never edit or delete a row; corrections are new
rows citing new evidence.

| Date/time (UTC) | Item | QA scores (F/V/P/S) | Critic scores (F/V/P/S) | Board overall | P0/P1 open | Evidence | Status after |
|---|---|---|---|---|---|---|---|
| 2026-12-24 09:33 | ALL (S01–S10, F01–F24) | — | — | — | unscored (F09: 5/9 per masking QA) | Tree poll §5; no renders/CI/device evidence collected yet | UNVERIFIED (board created) |
| 2026-12-24 09:32 | F04 haptics, F05 chop, directive checklist | 8/8/9/9; 9/9/9/8 (features-QA) | — | — (below bar) | P1 haptics panels; P1 assets/60s | score-features-qa.md | ITERATE / device UNVERIFIED |
| 2026-12-24 09:48 | F09 masking, F10–F16 bundle, F15, F20 | — | 6.3; 6.0; 7.0; 7.8; 8.0 (effects-critic) | see §7.4 | 0 P0, 7 P1 (3 later fixed/reduced) | score-effects-critic.md | ITERATE (FAIL) |
| 2026-12-24 ~10:14 | F25 person effects (10 modes) | mode overalls 2.3–7.5 | — | see §7.8 | 2 P0 / 5 P1 | score-person-effects-qa.md | ITERATE / UNVERIFIED |
| 2026-12-24 ~10:39 | S01–S10 screens | Fid/Vis §7.1, Perf/Stab — | — (critic later) | — | 0 proven app P0; P0-E1…E5 evidence | score-screens-qa.md iteration2 renders | ITERATE / UNVERIFIED |
| 2026-12-24 ~10:45 | F26 animated+mask composite | item 5.9/5.3/5.6/6.5 | — | 5.8 | 1 P0 / 7 P1 | score-animated-mask-composite.md | ITERATE / UNVERIFIED |
| 2026-12-24 10:47 | F10/F14 animated posters | 3.5/5.5/4.5/5.0 | — | 4.6 | 3 P0 / 9 P1 (appendix 11:34 supersedes coverage) | score-animated-posters-qa.md | ITERATE (stale) |
| 2026-12-24 11:12 | F27 AI isolation | 6.8/6.5/5.8/5.8 | — | 6.2 | 1 P0 fixed 11:13 / 7 P1 | score-ai-isolation-qa.md | ITERATE / device UNVERIFIED |
| 2026-12-24 ~11:15 | F06–F09 masking (+poster speed/person effects/aspect) | item 7.4/6.5/6.4/7.1 | — | 6.9 | 0 proven P0 / 9 P1 | score-masking.md | ITERATE / UNVERIFIED |
| 2026-12-24 (mid-swarm) | F01/F02/F03/F21/F22/F23 perf-stability ‡ | overall ‡ 9.0/8.6/8.6/9.0 | — | ≈8.8 ‡ | 0 P0 / 1 P1 | score-perf-stability.md, tests 315/0 | ITERATE (below bar) |
| 2026-12-24 11:21 | Editor/Export/Record/Scene/Transitions/Bloat | — | 6.3/6.6/6.4/5.8/6.4/5.3 | see §7.10 | 0 P0 proven / 8 P1 | critic-pass.md code audit | ITERATE everywhere |
| 2026-12-24 11:36 | ALL — board transcription | §3/§7 | §3/§7 | zero PASS | per-source, do not sum | 9 score-*.md + critic-pass.md; poll HEAD 7031129 dirty 161 | ITERATE / UNVERIFIED |
| 2026-12-24 ~15:00 | F02/F21/F22/F23 perf-stability re-score ‡ | overall ‡ 9.2/8.9/8.7/9.1 (was 9.0/8.6/8.6/9.0) | — | ≈9.0 ‡ (Stab capped 8.9, §2) | 0 P0 / 2 P1 (337 MB bundle; no device/CI tier) | rescore-perf-2026-12-24.md; HEAD 1c09cda dirty; tests 432/0 (24 suites), tsc clean, lint 0 err/4 warn, expo export ios exit 0 | ITERATE / device UNVERIFIED — §9 |

---

## 7. 2026-12-24 scoring round — per-source transcription + defects

Sources: `docs/audits/score-{screens-qa,features-qa,perf-stability,
effects-critic,person-effects-qa,animated-mask-composite,
animated-posters-qa,ai-isolation-qa,masking}.md` +
`docs/audits/critic-pass.md`. All HEAD `7031129`, dirty/moving tree,
no device, no CI build for this tree in any audit. **Zero PASS in
every source.** Defect counts overlap between audits (same defect
found by QA and critic, or fixed between snapshots) — do not sum.

### 7.1 Screens QA — `score-screens-qa.md` ~10:39 UTC (QA only; critic pair still required)

Fid/Vis only; Perf/Stab `—` UNVERIFIED for every screen; overall `—`.
S01 —/— UNVERIFIED · S02 7.5/7.5 ITERATE · S03 4.0*/7.0* UNVERIFIED
(populated) · S04 5.5/6.0 ITERATE/device UNVERIFIED · S05 —/—
UNVERIFIED · S06 —/— UNVERIFIED (populated) · S07 —/— UNVERIFIED
(populated) · S08 4.5*/6.5* UNVERIFIED (populated) · S09 5.0*/7.0*
UNVERIFIED (populated) · S10 5.0/6.5 ITERATE. (*empty-state only.)

Evidence defects (block scoring, not proven app defects): P0-E1 S01
blank/black capture; P0-E2 S01 stale/mislabelled compare (iteration1
header, tab bar disagrees; home render byte-identical to launch→
Record); P0-E3 editor/export/mix-master `-scrolled` captures
byte-identical to unscrolled; P0-E4 no populated renders S03/S05/
S06/S07/S08/S09; P0-E5 no perf/stability evidence. App P0 proven in
renders: none. P1 per screen: §3a. Unblocks: re-capture S01, seeded
populated renders, device + CI, independent critic.

### 7.2 Features QA — `score-features-qa.md` 09:32 UTC

| Feature | Fid | Visual/UX | Perf | Stab | Verdict (source) |
|---|---|---|---|---|---|
| Haptics | 8 | 8 | 9 | 9 | Below bar — all P0 present; P1 gaps remain |
| Audio chop 0.1s | 9 | 9 | 9 | 8 | Below bar — test harness not wired |
| Directive checklist | — | — | — | — | 9 pass / 7 partial / 0 fail |

Defects: P1 zero haptics in BackgroundPanel/AspectPanel/mix-master;
P1 corrupt/incomplete assets in bundle tree (`recording-studio.mp4`
no moov, `long/nyc-….part.mp4`, `animated/….tmp.mp4`); P1 ≥60 s
background variants not wired into picker (63 s tokyo pair
unreferenced); P2 settings chips/toggles no haptic, countdown ticks
absent, chop test script missing (later added — §7.3), animated
loops 8 s vs directed 10 s, Extra Styles native code still shipped;
P3 screenshot inventory lags. Feel/render UNVERIFIED (device).

### 7.3 Perf/stability — `score-perf-stability.md` (2026-12-24, mid-swarm)

Axes are Correctness / Code quality / Perf / Stability (‡, not board
Fid/Vis). Compositor hardening 9/9/8.5/9 · Export pipeline
9/9/8.5/9 · Sync robustness 9.5/9/9/9.5 · JS rerender perf
9/8.5/8.5/9 · Memory/media 9/9/9/9 · Robustness/persistence
9.5/9/9/9.5 · Preview fps/quality 9/9/8.5*/8.5* · Fast-modes fix
9.5/9/9/9 · Extra FX removal 7/6/7/8.5 · **Overall 9.0/8.6/8.6/9.0,
≈8.8 — below the ≥9 bar.** Tests: 14 suites, **315 pass / 0 fail**
final (lyrics + transition-auto transient failures green on retry).
First `tsc --noEmit` clean; final-tree tsc + lint timed out under
swarm load = UNVERIFIED. Defects: P0 none; P1-1 Extra FX native
removal incomplete (28,346 Swift lines + bridge, zero JS producers
— stale after mid-critic deletion, §7.11); P2 lint/final-tsc/device
verification owed. Swift compile/thermals/device 60 fps UNVERIFIED.

### 7.4 Effects critic — `score-effects-critic.md` 09:48 UTC (Visual* = device UNVERIFIED)

| Item | Fid | Vis* | Perf | Stab | Overall | Bar |
|---|---|---|---|---|---|---|
| Person masking | 7 | 6 | 5 | 7 | **6.3** | FAIL |
| Moving posters + stencil/duotone + cartoon + loops + bundled assets | 4 | 6 | 7 | 7 | **6.0** | FAIL |
| Transition engine 32 + Auto + inspector + markers | 7 | 6 | 7 | 8 | **7.0** | FAIL |
| Aspect/framing | 7 | 7 | 9 | 8 | **7.8** | FAIL |
| Motion system | 8 | 7 | 9 | 8 | **8.0** | FAIL |

P0: none at snapshot. P1: (1) continuity/occlusion masks no
prepare/export gate — silent live-Vision hole; (2) cartoon locations
absent, animated loops unreachable, loopSpeed dropped at bridge;
(3) beat-pulse toggle inert (bpm never sent); (4) bundled-artwork
export race — gradient can silently export; (5) kernelStatus/
picker/Auto contradiction; (6) no-person coverage guard missing —
zero matte erases person; (7) live Vision + synchronous decode on
render thread, double refinedAlpha. P2/P3 in source (21:9 repair,
inert params, Auto instability, poster-title cache, placement drop
on mask failure, unbounded precompute, dead code/assets, tsc
unverified). **Fixes applied after snapshot (same file, unscored):**
P1-1 gate hole FIXED, P1-6 coverage guard FIXED, P1-7 perf REDUCED
(device UNVERIFIED) — scores above predate these fixes; re-score.

### 7.5 Masking QA — `score-masking.md` ~11:15 UTC (cap 7.9; ITERATE/UNVERIFIED; 0 proven P0, 9 P1)

AI isolation 7.5/6.5/6.0/7.0 = **6.8** · Matte cache
7.9/7.0/6.0/7.5 = **7.1** · Edge 7.5/6.5/5.5/7.0 = **6.6** ·
Temporal 7.5/6.0/6.5/7.0 = **6.8** · Poster speed 7.0/6.0/7.0/7.5
= **6.9** · Person effects 7.0/6.5/6.5/6.5 = **6.6** · Aspect
7.5/6.5/7.0/7.5 = **7.1** · **Masking item F06–F09
7.4/6.5/6.4/7.1 = 6.9.** Old person-masking-qa 5 P0/9 P1
superseded: all 5 P0 fixed in-tree, most P1 closed/narrowed.

Open P1 (9): P1-1 flowSign unverified (ghosting baked into cache if
wrong); P1-2 live interim synchronous/stateful/order-dependent;
P1-3 precompute unbounded; P1-4 edge perf unproven + saver-tier
parity break; P1-5 HEVC matte range/quantization unverified; P1-6
poster plate 10 fps stepping + assumed-120 beat-sync + still-poster
restart per cut; P1-7 `renderLayers` no native side (stack →
Natural silently); P1-8 bridge-contract test red 22/23; P1-9 aspect
placement floor / edge-radii scaling. Tests: mask-edge+temporal+
loop-speed+framing 37/37, edl 64/64, poster-stencil 22/23,
matte-cache not counted (stale bundle). No Swift/CI/device.

### 7.6 Animated mask composite QA — `score-animated-mask-composite.md` ~10:45 UTC (cap 7.9; ITERATE/UNVERIFIED; 1 P0, 7 P1)

Animated+mask composite 5.5/4.5/5.0/6.0 = **5.4** · Edge/light-wrap
vs busy plate 7.0/6.0/5.5/6.5 = **6.3** · Resolution/downscale
4.0/4.0/6.0/6.5 = **5.1** · Preview↔export parity 7.0/6.5/6.0/7.0
= **6.6** · **Composite item 5.9/5.3/5.6/6.5 = 5.8.**

P0-1 loop seam jump all 6 animated poster assets (wrap SSIM
0.28–0.42). P1: plate 10 fps-bucketed + synchronous decode; 720p
plates upscaled 1.5–3.5×, no 4K plate; generator double-scale on
aspect mismatch; still-poster restart per cut; overscan reveal at
high drift; beat-sync assumed-120 only; no composite-payload tests.

### 7.7 AI isolation QA — `score-ai-isolation-qa.md` 11:12 UTC (cap 7.9; ITERATE/device UNVERIFIED)

Fidelity 6.8 · Visual 6.5 · Perf 5.8 · Stability 5.8 (table) =
**Overall 6.2**. Source inconsistency: body text says "Stability
5.5" — transcribed as-is, not reconciled here. Open: 1 P0 (compile
break, **fixed 11:13 UTC during audit** — missing
`purgeProviderFrameCaches()` landed; CI still the verdict), 7 P1:
no device/CI evidence; benchmarks instrumented, no readout/results;
preview-while-preparing ≠ export matte, undisclosed; unbounded
precompute; two light-match systems stack, defaults ON change
existing looks; no-person/missing-plate silence; panel bloat +
missing controls. Tests re-run: mask-edge 12/12, chroma-key 11/11.

### 7.8 Person effects QA — `score-person-effects-qa.md` ~09:48–10:14 UTC (cap 7.9; picture UNVERIFIED; 2 P0, 5 P1)

| Mode | Fid | Vis | Perf | Stab | Overall |
|---|---|---|---|---|---|
| silhouette | 7.5 | 7.0 | 7.9 | 7.5 | 7.5 |
| stencil | 7.2 | 7.0 | 7.9 | 7.2 | 7.3 |
| duotone | 6.8 | 7.0 | 7.9 | 7.5 | 7.3 |
| halftone | 5.5 | 6.5 | 7.5 | 5.5 | 6.3 |
| neon-outline | 1.0 | 1.0 | 5.0 | 2.0 | **2.3 P0** |
| rgb-split | 5.0 | 6.0 | 7.5 | 5.0 | 5.9 |
| posterize | 4.5 | 6.0 | 7.9 | 5.0 | 5.9 |
| ink-splatter | 1.0 | 1.0 | 5.0 | 2.0 | **2.3 P0** |
| sticker | 4.0 | 5.5 | 6.5 | 5.0 | 5.3 |
| echo-clone | 1.0 | 1.0 | 5.0 | 2.0 | **2.3 P0** |

P0-1 neon/ink-splatter/echo ids never match native → silently
Natural in preview+export. P0-2 most new-mode controls (halftone
ink/paper/dot, neon colour/width/glow, rgb offset/angle, posterize
palette, splatter, sticker colour/width, echo) written by UI, never
read by native. P1: semantic promise mismatch; Light-match slider
dead for effect modes; picker tiles not person-shaped / depict a
different look; levels/threshold carry-over + scope=all clobber; no
bridge-contract test (19/19 TS tests pass while 3 modes dead).
Later masking audit (§7.5) describes a single translator — this
snapshot is stale; re-score, do not assume P0s closed or open.

### 7.9 Animated posters QA — `score-animated-posters-qa.md` 10:47 UTC (cap 7.9; ITERATE, device UNVERIFIED; 3 P0, 9 P1)

Fidelity **3.5** · Visual **5.5** · Perf **4.5** · Stability **5.0**
· **Overall 4.6.** Coverage at snapshot: 15/75 named posters
reachable (20%), 60 unreachable, 42 finished `animated/` loops
unwired. P0: (1) 60/75 unreachable; (2) loop posters no animate
switch/bloom morph; (3) still-poster bloom/phase restart per cut.
P1: loop plates 10 fps; wide aspects crop vertical art; morph
~8 composition rebuilds/flip + snap; continuity identity ignores
poster config; counter-parallax 1.02 scale step; assumed-120 beat;
gradient-only posters + preview≠export on artwork failure; old
projects silently gain shader+bloom; no CI/device, kernel math
unverified. **Appendix in same file generated 11:34 UTC "after
wiring ALL posters" (32 HQ stills + 18 poster-art + 16 photo + 3
graphic + 6 gradient + 34 animated loops + 10 HQ loops; shipped
426.3 MB) — this postdates and supersedes the coverage P0, but is
unscored. F10/F14 scores are stale until re-scored.**

### 7.10 Critic pass — `critic-pass.md` 11:21 UTC (code audit only, cap 7.9; ITERATE everywhere; 0 P0 proven, 8 P1)

Editor 6.5/6.0/6.0/6.5 = **6.3** P1×2 · Export 6.0/7.0/6.5/7.0 =
**6.6** P1×2 · Record 5.5/7.0/6.5/6.5 = **6.4** P1×1 ·
Background/Scene 6.0/5.5/5.5/6.0 = **5.8** P1×2 · Transitions
6.5/6.5/6.0/6.5 = **6.4** P1×1 · Bloat/surface 5.0/—/5.0/6.0 =
**5.3** P1×1. Visual = layout/control-count judgement, weakest
numbers (source).

P1-1 Record zoom labels lie (2×/3×/5× = 1.6×/2.4×/3.75×). P1-2
Export target-size estimate ignores encoder floor. P1-3 lyrics/
watermark failure = silent success (preview shows overlays, file
can ship bare). P1-4 preview 60 fps smoother than Balanced/Small
30 fps exports (parity). P1-5 beat presets assumed 120 BPM
undisclosed (app-wide: no measured tempo). P1-6 BackgroundPanel
~30 controls / Editor 3,226 lines vs simple-pages directive. P1-7
background state triple-mirrored (preview/export fork risk). P1-8
bloat: assets 581 MB, both orientations bundled, 10,314-line
compositor module, dead store state; Extra Styles deletion landed
mid-audit. P2 in source (inert params, catalog overclaim, capture
settings silent no-op on fallback, 27 swallowed catches, Settings
diagnostics). Standing bans held at snapshot (no preroll, no
`AVVideoExpectedSourceFrameRateKey`, no auto-grade).

### 7.11 Staleness / superseded / conflicts (do not re-score from prose)

- Every audit: moving dirty tree; scores bind to snapshot, stale on
  next edit (§4.7). Tree still dirty at 11:36 poll (161 entries).
- Masking old count 5 P0/9 P1 → recount 0 proven P0/9 P1 (11:15).
- Effects-critic P1-1/P1-6 fixed, P1-7 reduced after 09:48 scores.
- Person-effects P0 seam (~10:14) vs masking single-translator
  (11:15) + `renderLayers` P1-7: unresolved by transcription.
- Animated-posters coverage P0 (10:47) vs all-wired appendix (11:34).
- Extra FX native P1 (perf/features) vs deletion during critic
  audit (11:21): recount + CI required.
- Cartoon wired (features 09:32) vs absent (effects 09:48).
- Chop test script missing (features 09:32) vs test:audioregion
  15/15 (perf, added mid-swarm); chop tests 14/14 vs 15/15 counts.
- AI-isolation Stability 5.8 (table) vs 5.5 (text) in same file.
- Scores marked † in §3 exceed §2 caps for evidence held — void
  for PASS regardless of number. No audit had device or CI evidence;
  **nothing can PASS until settled tree + green CI Swift build +
  Jaizon device pass + fresh populated renders, then independent
  QA + critic re-score (lower wins).**

---

## 8. Independent re-score 2026-12-24 ~14:58 UTC (screens + effects)

Source: `docs/audits/rescore-2026-12-24.md`. HEAD `1c09cda`, tree dirty
and moving during scoring (87→93 entries) — scores bound to snapshot,
stale on next edit (§4.7). Evidence: code audit + `npm test` all 24
suites pass + `tsc` clean + ffprobe/own SSIM samples + **CI run
51595386145 SUCCESS 13:31 UTC** (Swift compiles at HEAD; dirty files
not covered). No device/simulator/fresh render: caps Fid/Vis ≤7.9,
Perf/Stab ≤8.9. **Zero PASS; all ITERATE / device-UNVERIFIED.**

| Area | Prior | Re-score F/V/P/S | Overall | P0/P1 |
|---|---|---|---|---|
| Screens S01–S10 | 7.2 | 7.4/7.0/6.9/7.3 | 7.2 | 0 / bloat, preview-60 vs export-30 parity |
| Masking F06–F09 | 6.3–6.9 | 7.6/6.8/6.2/7.3 | 7.0 | 0 / flowSign unverified, unbounded precompute, preview≠export matte |
| Posters catalog/still | 6.0 | 7.9/7.2/7.0/7.5 | 7.4 | 0 / bundle size |
| Animated posters F10/F14 | 4.6 | 7.6/7.0/6.8/7.4 | 7.2 | 0 / ambient seam 0.855, 10×7–11.5s not 16×≥60s |
| Composite F26 | 5.8 | 7.4/6.8/6.4/7.2 | 7.0 | 0 / as masking+animated |
| Transitions F16–F19 | 7.0/6.4 | 7.5/6.8/7.0/7.6 | 7.2 | 0 / per-kind device verification absent (§3c ☐), tempo unmeasured (disclosed) |
| Aspect F15 | 7.8†/7.1 | 7.7/7.0/7.9/7.6 | 7.6 | 0 / device sweep missing |
| Motion F20 | 8.0† | 7.8/7.2/7.9/7.6 | 7.6 | 0 / device feel missing |
| AI isolation F27 | 6.2 | 7.4/6.7/6.0/7.0 | 6.8 | 0 / as masking |
| Person effects F25 | 2.3–7.5 | 7.6/6.9/7.0/7.4 | 7.2 | 0 / device sweep of modes missing |

Verified fixed since prior round: 119-poster catalog (recounted, all
286 requires exist), loop seams (own SSIM 0.949–0.968), HEVC 1080
loops/ambient, honest zoom labels, export size floor, 120 BPM
disclosure, renderLayers native side, neon/ink/echo translator,
30 fps plate bucket, 21:9 2520×1080, ReduceMotion, panel haptics,
ExtraStyles Swift deleted, Takes face, Settings 14→12 controls,
keyframes/chroma/edge-detail/HQ tiers wired, bridge-contract tests
green. History rows for §6: 2026-12-24 14:58 UTC, items above,
evidence rescore-2026-12-24.md, status ITERATE/UNVERIFIED, zero PASS.

## 9. Independent re-score 2026-12-24 ~15:00 UTC (perf/stability + whole-tree)

Source: `docs/audits/rescore-perf-2026-12-24.md`. HEAD `1c09cda`, dirty
(87→95 porcelain during the run; beat/bundled agent editing
`src/lib/backgrounds.ts`, `editor.tsx`, `BackgroundPanel.tsx` + asset
mp4s). Report only, nothing fixed. F23 row in §3b is superseded by this
section; §6 history row appended.

Evidence (all this round): `npm test` 24 suites **432 pass / 0 fail**
(was 14 suites 315/0, 2 transients); `npx tsc --noEmit` clean (was
UNVERIFIED timeout); `npm run lint` exit 0, 0 errors / 4 warnings (was
UNVERIFIED); `expo export --platform ios` exit 0 — 268 files, **337 MB**
(332 MB assets, 5.3 MB JS). Greps: ExtraStyles native deletion confirmed
(no `ExtraStyles*.swift`, no bridge symbols — **F02's P1 closed**; total
Swift 21,381 lines); preroll + `AVVideoExpectedSourceFrameRateKey` bans
held (comments only); cartoon/hyperreal zero in `src`; old palette only
content colours + splash `#101114` (`app.json:38`, P2); no unmeasured fps
claims in UI/docs (config/readout/target wording only).

Score ‡ (Correctness/Code/Perf/Stability): **9.2/8.9/8.7/9.1 ≈ 9.0**
(was ≈8.8); board-valid Perf 8.7, Stability capped 8.9 (§2, no
device/CI tier verified). **Status: ITERATE / device UNVERIFIED — not a
PASS** despite the headline: P1-1 bundle payload 337 MB (~6× the ~54 MB
critic estimate; optimize-bundle work in flight, re-measure after);
P1-2 no green-CI id for this tree + no device fps/thermals/memory.
P0: none. P2: 4 lint warnings (`export.tsx:592`, `backgrounds.ts:60`
— both in in-flight bundled files — `whisper.ts:64`,
`StudioContext.tsx:1397`), splash shade, DEP0190 in test runner.
