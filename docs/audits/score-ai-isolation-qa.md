# AI Isolation QA — difficult footage + benchmarks (scored)

Independent QA, no app edits. Scorer did not implement isolation.
**Snapshot: 2026-12-24 11:12 UTC, HEAD `7031129`, tree dirty, MOVING TARGET.**
Polled from 10:01 UTC; isolation files were still changing at 10:56 UTC
(chroma, background kinds, adaptive, composite-match all landed *during*
this audit), so per `docs/SCOREBOARD.md` §4.1/§4.7 this score is bound to
the snapshot hashes below and goes stale on the next edit. Re-score on a
settled tree + CI build + device.

Hashes (md5, first 8): PersonMaskEngine `8679cdf4`, Transitions
`486bad65`, ChromaKey `0295913f`, CompositeMatch `b76b4204`,
AdaptivePreviewQuality `86c08d33`, BackgroundPanel `01d79069`,
backgrounds.ts `e88760e1`.

Evidence held: code audit + 2 test suites re-run by scorer
(`test:mask-edge` 12/12, `test:chroma-key` 11/11; `test:background-kinds`
output was lost to swarm CPU contention — not counted). No CI build, no
device. **Device: UNVERIFIED.** Scoreboard caps: code-audit-only ⇒ every
axis ≤7.9, cannot PASS. Masking picture quality / preview fps cannot PASS
without Jaizon's iPhone.

## Scores (QA; critic pair still required — board takes the lower)

| Fidelity | Visual | Perf | Stability | Overall | Status |
|---|---|---|---|---|---|
| 6.8 | 6.5 | 5.8 | 5.8 | **6.2** | ITERATE / device UNVERIFIED |

Open at snapshot: **1 P0 (fixed 11:13 UTC, see P0-1), 7 P1**. Bar (≥9.0, no axis <8, zero
P0/P1, device evidence) is not close yet — mostly for lack of evidence,
plus one compile break.

- **Fidelity 6.8** — spec surface is now largely present in code
  (checklist §1), but Settings preview-quality UI + diagnostics display
  are not wired to the bridge functions that exist, there is no
  accurate-tier/quality choice in UI, and multi-person has no selection.
- **Visual 6.5** — edge pipeline is pro-shaped on paper; nothing has
  been seen. `flowSign/flowSignY = 1` are explicitly unverified guesses
  (PersonMaskEngine.swift:199-203) — if wrong, every midpoint warp
  trails the wrong way. CompositeMatch shadow/colour defaults ON
  (0.35/0.3) change every existing background look sight-unseen.
- **Perf 5.8** — real measured instrumentation now exists (§3) but zero
  measured numbers exist anywhere; live fallback, sync provider decode,
  ~25-pass refiner and 10fps plate sampling are unmeasured costs.
- **Stability 5.5** — fallback ladder is genuinely strong (§4), but the
  tree does not compile at snapshot (P0-1) and long imports are
  unbounded (P1-4).

## 1. Spec checklist

| Spec item | State | Evidence |
|---|---|---|
| Local only | **Implemented** | Vision on-device (`VNGeneratePersonSegmentationRequest`, PersonMaskEngine compute; live in Transitions `personMask`); no URLSession/fetch/upload in mask/chroma/background code (grep clean). Bundled plates via expo-asset; user media sandbox copies. |
| AI + chroma, same matte | **Implemented (code)** | ChromaKey.swift: matte is grayscale rgb=alpha, a=1, canvas extent — same format as AI, feeds same `MaskEdgeRefiner`, same Edge slider. Modes ai/chroma/combined (intersect min / union max), green/blue/custom key, tolerance/softness/spill/shadow. UI: BackgroundPanel Keying segmented control + presets + sliders. Chroma-only skips AI prepare/export gate (panel `autoStart` guard). Tests 11/11 (TS mirror; Swift kernel uncompiled). |
| Edge quality | **Implemented (code)** | MaskEdgeQuality.swift: levels + solid core, guided snap, choke, capped feather, despill/unmix, light wrap, premultiplied blend; radii scale canvasWidth/1080. One Edge slider −2..+2 + pro Edge-detail disclosure (contract/soften/decontaminate/snap/wrap) now wired JS→payload→Swift record→params. |
| Temporal stability | **Implemented (code), sign unverified** | Precompute: 15fps Vision @540 short-edge, dropout repair, median-of-3, bidirectional motion-compensated EMA (α 0.35 still → 0.85 fast), cut/area-jump reset, flow-warped midpoints baked to 30fps HEVC. Provider blends bracketing frames. `flowSign` unverified (above). |
| Background types | **Implemented (code)** | location / poster (graphic, animated loops, moving) / My Video / Photo / My Poster / solid / gradient / blurred-room / transparent (checkerboard preview, disclosed solid export fallback in panel copy) / timeline clip (another take). Native plate switch in Transitions `backgroundImage`; missing clip source → raw room + panel caption. |
| Pro compositing | **Partial** | CompositeMatch.swift: contact+ambient shadow from matte, plate-stats (16×16) colour-temp/intensity gains, light-direction estimate, light wrap via Edge detail. Wired in stageClip (per-side ProCompositors). BUT legacy `lightMatched` is still a fixed brightness/contrast/saturation tweak that never samples the plate — two overlapping "match" systems; plate-stats cache bucket can make preview scrub ≠ export sample (documented in file, capped gains). |
| Adaptive | **Partial** | AdaptivePreviewQuality.swift: thermal/low-power/measured frame-time EMA tiers (full/balanced/saver), hysteresis, export always full, memory-warning cache purge, `recordFrame` fed by both compositors, bridge `setPreviewQualityMode/getPreviewQualityDiagnostics` exist. Missing: Settings UI to set mode / show diagnostics (grep: no caller in src/app), canvasScale application in NativePreview unverified. Precompute thermal pause + low-power defer exist; `deferInLowPower` defaults false everywhere. |
| Cache | **Implemented (code)** | Per-take HEVC mask video + index.json (commit point last), key = takeId+path+size+mtime+recipe (constants folded into keyPart, recipe v4), Application Support, backup-excluded, LRU 600MB, one-at-a-time gate, priority queue, export pin/lease, invalidate on take removal, corrupt-index validation (dims/fps/frameCount/duration/maskBytes≥1024 → missing → recompute). matteCache.ts mirrors constants. |
| Fallback | **Implemented (code), holes §4** | See ladder §4. Export gates on masks + artwork; failure stops export with visible error, previous file preserved. |
| Workspace UI | **Partial** | Editor → Scene tab (BackgroundPanel): scope selected/all, tiles, Edge/Light sliders, Edge-detail + pro-compositing disclosures, Keying section, preparing %/paused-thermal/cancel/retry, transparent disclosure, clip-source-missing caption. Person placement via Frame (scale/offset). Missing: preview-quality setting, mask-quality tier choice, no-person explanation state, cache size/clear control. Panel is long (locations+posters+loops+moving+custom+kinds+clip+keying+sliders) vs Jaizon's ~5-element/simple-page rule — critic should judge. |
| Measured benchmarks only | **Partial** | Instrumentation exists (§3); no measured results recorded; several doc estimates still readable as facts (§3 flags). UI claim "(first time per take, then instant)" is unmeasured. |

## 2. Difficult-footage device matrix (Jaizon, iPhone 17 Pro Max)

Setup for every row: same take, background = bright location + solid
white + solid black (fringe shows differently), Edge 0 then −2/+2,
preview screen-record + export, compare a grabbed frame preview vs
export (must match matte position; plate/shadow may differ only where
disclosed). Pass = all criteria in row; any black frame, crash, frozen
preview >2s, or person-shaped hole = fail regardless.

| # | Footage | Pass criteria |
|---|---|---|
| D1 | Hair: locs/curls/flyaways, head turns, backlight | No solid helmet edge, no room-colour halo >~2px at 100% zoom, strands don't strobe frame-to-frame; Edge −2 doesn't eat hair mass. |
| D2 | Fast dance: arm waves, spins, jumps, 60fps take | No ghost limbs/double edge, hands don't vanish at peak speed, matte doesn't lag visibly behind limbs (flowSign check — lag *ahead* of motion = sign wrong), no alternating-frame flicker. |
| D3 | Occlusion: hands over face, mic/prop/phone held up, hat/glasses | Hands/props stay (AI) — note props AI drops are *expected*; repeat in Chroma (props must stay) and Combined-intersect (props dropped) vs union (props kept): behaviour matches mode description in UI. |
| D4 | Low light / noisy / mixed colour temp | Person doesn't dissolve at edges, no boiling matte on still pose (watch 5s), no fade-through torso. |
| D5 | Busy bg: shelves, people posters, doorway, similar clothes/room colours | No room chunks glued to silhouette, no bite taken out of torso where colours match. |
| D6 | Green screen uneven: wrinkles, hot spot, shadow on screen, green spill on skin/white shirt | Chroma: screen fully gone incl. shadow area (or shadow reads as soft darkening, not green), no green fringe on arms/hair, white shirt not green-tinted (spill slider), tolerance/softness recover without eating subject. Combined vs Chroma-only compared. |
| D7 | Blue/custom screen + green clothing (and vice versa) | Key doesn't eat clothing in Combined-union; in Chroma-only the hole is visible and UI copy doesn't promise otherwise. |
| D8 | Multi-person: second person enters, crosses behind, duet | Both kept or behaviour is at least stable (no flicker between people); document actual semantics — there is no person picker, so "keeps everyone Vision finds" must be the stated behaviour. |
| D9 | No person: empty room, person walks out/in, pet/object only | Raw room shows (not empty plate, not black), no flicker at walk-in/out boundary, panel/export don't claim success silently — note what UI says (currently: nothing specific = P1-6). |
| D10 | Reflective/sequin/mirror clothing, glasses glare, shiny skin | No holes punched in reflective areas, no sparkle-driven matte boiling. |
| D11 | Aspect combos: 9:16 / 16:9 / 4:5 / 1:1 / 21:9 × portrait+landscape+rotated import | Matte aligns with body in every aspect (no offset/squash), person scale/offset moves matte+body together, plate fit/fill correct. |
| D12 | Speed combos: 0.25× / 0.5× / 2× segments, repeat/loop, shuffle mixed bg/None/different-bg takes | Matte stays glued to body at all speeds (source-time invariant), no matte from wrong take after shuffle, no double-mask. |
| D13 | Transition combos: crossfade, dip, occlusion wipe, continuity/stable-location, jump-cut, each with bg on one/both/neither side | No wrong-take silhouette, no black/white flash, stable location doesn't restart plate, foreground split has no fringe doubling. |
| D14 | Long/4K: 60s 4K60 take, background on | Record: prepare time, preview smoothness (screen-record), export time, phone heat, cache size. Pass = completes, no thermal shutdown, numbers written into §3 table. |
| D15 | Cold cache export: enable bg, export immediately | Export waits labelled "Preparing person masks…", cancel works, file matches preview matte; never silently unmasked/live. |
| D16 | Kill app mid-prepare; relaunch; delete take/project | Cache resumes or reprepares cleanly, no corrupt matte, storage reclaimed. |
| D17 | User plates: EXIF-portrait photo, huge photo, video shorter than cut (loop seam), deleted plate file | Correct orientation, no OOM/crash, loop seam acceptable, deleted plate → gradient/raw with no crash (note silence = P2). |
| D18 | Transparent + blurred + solid + gradient + clip plates, preview vs export | Transparent: checkerboard preview, solid export, disclosure seen *before* export. Blurred: sharp person, room blurred, no halo ring. Clip: plate take plays/loops sanely. |

## 3. Benchmark instrumentation audit

**Measured in code (real counters, no results yet):**
- AdaptivePreviewQuality: preview frame count, EMA/max ms, over-budget
  (>16.7ms) count, 8-bucket histogram, tier changes, thermal state —
  fed by both compositors' `startRequest` durations. Honest scope note
  in file: graph build + sync CI render only; decode/display excluded,
  so EMA <16.7ms does **not** prove 60fps preview.
- Mask status JSON: sample/frame counts, baked fps, dims, cache bytes.
- Progress % during prepare (stage-weighted, not time-measured).

**Not measured anywhere:** prepare wall-time per take/minute, Vision
ms/frame by quality tier, flow cost, provider decode cost, refiner
pass cost, plate sampling cost, export added time, memory peak,
thermal time-to-serious, cache MB/minute actual, matte quality metric.
No benchmark harness, no results table, no signposts. Diagnostics JSON
exists but no UI displays it, so Jaizon cannot read the numbers.

**Unmeasured claims to flag (docs/UI):**
- UI: "first time per take, then instant" (BackgroundPanel) — cache-hit
  preview still pays provider decode + refiner per frame; "instant" is
  a claim with no measurement.
- person-masking-design.md §7 table (`.fast` ~3–8ms, `.balanced`
  ~8–20ms, export added seconds) — labelled assumed, but still the only
  numbers a reader finds; research doc itself calls secondary figures
  "folklore until measured". Keep the labels, add measured table.
- mask-temporal-stability.md precompute table (@35/100/300ms) and
  "~1–4MB per 30s" — arithmetic, not measurement.
- PersonMaskEngine header "~0.9Mbps ≈ 1–4MB per 30s" — bitrate is set
  in code (clamped formula) so size is bounded by construction; still
  not a measured file.
- Adaptive thresholds (14ms/8ms EMA) are policy constants, fine — but
  tier *effect* on fps is unmeasured until D14 + diagnostics readout.
- "zero per-frame Vision" (Transitions comment) is true only after
  cache ready; preview-while-preparing runs live `.fast` Vision on the
  compositor queue. Comment is scoped, UI doesn't disclose the interim
  quality difference.

Required benchmark record (fill on device, D14): prepare s per 30s take
(1080p60 + 4K60), preview EMA/max/histogram from diagnostics before/
after tier drop, export s with/without bg, cache MB, thermal state at
2/5/10 min sustained preview. Until then: **no fps/quality number may
be quoted to Jaizon.**

## 4. Fallback ladder verification (code-traced)

| Failure | Behaviour | Verdict |
|---|---|---|
| No person (precomputed) | Coverage baked per frame; sustained near-zero (current <0.3% and ±0.2s smoothed <0.6%) → mask nil → raw frame, no live-Vision fallthrough (parity preserved) | ✅ never black; ⚠️ no UI explanation |
| No person (live interim) | Negative cache entry + hysteresis (floor 0.3%, recover 1.2%) → raw frame, no per-frame Vision re-run | ✅ |
| Mask fail / Vision throws | Per-frame: hold previous/zero + dropout repair; whole-take: prepare returns nil, panel retry, export gate stops with error | ✅ |
| Cache corrupt (index/mask stub) | readIndex validation → missing → recompute; provider init nil → live interim in preview, export gate reprepares | ✅ mostly; mask.mov with valid size but undecodable frames → provider frame nil → live fallback in preview, export could still pass gate (verifyReady depth unknown) ⚠️ |
| Cache evicted mid-export | Export pin/lease; unpinned → export stops with error | ✅ |
| Missing plate (user photo/video deleted) | Gradient fallback plate (dark grey→black default if no colours) | ⚠️ never crash, but silent and near-black plate is indistinguishable from failure; no UI signal |
| Missing clip plate take | Background request dropped → original room + panel caption | ✅ |
| Missing bundled artwork | Export artwork gate stops with named error; preview gradient interim | ✅ |
| Thermal serious/critical (prepare) | Pauses, stage `paused-thermal`, panel copy, resumes when cool; cancel available | ⚠️ no timeout — export gate can wait indefinitely on a hot phone (cancel exists) |
| Thermal (preview) | Adaptive tier sheds refiner passes/poster decoration; export never adapts | ✅ code; unmeasured |
| Low Power Mode | Preview floor balanced; prepare defer only if caller sets flag (none does) | ⚠️ partial |
| Chroma kernel fail | Combined → AI matte; chroma-only → raw frame | ✅ |
| Refiner/kernel fail | Stage-optional; total failure → unmasked foreground | ✅ |
| Core renderer nil | Legacy layer composite runs (P0-5 fix verified in tree) | ✅ |
| Instruction copied w/o fields | Legacy composite, unmasked — parity divergence, no signal | ⚠️ known, accepted only if reporting added |
| Memory warning | Purge plate/mask graphs (both targets exist as of 11:13 UTC) | ✅ code |
| Long import (10 min) | No duration/sample cap: 9000 Vision + 18000 flow + ~470MB/60s-scale temp flow files (matteCache.ts own math) | ❌ P1-4 |

Never-black holds in every traced path except the gradient-plate
fallback which can be *near*-black by design, and the legacy black base
which is now unreachable when core returns nil. No crash path found by
reading; Swift is uncompiled, so this is a claim about code shape only.

## 5. Gaps P0–P3

- **P0-1 Compile break at snapshot — FIXED 11:13 UTC during this audit:**
  `AdaptivePreviewQuality.swift:170` called
  `PersonMaskEngine.purgeProviderFrameCaches()` which did not exist
  (podspec globs `**/*.swift`, so the module would not build); the
  method landed at PersonMaskEngine.swift:2050 a minute after the
  snapshot. Zero P0 known at recheck — CI build is still the verdict,
  and the churn itself is the stability signal.
- **P1-1 No device/CI evidence for any of it.** flowSign, edge quality,
  chroma kernels, shadow defaults, adaptive tiers all sight-unseen.
- **P1-2 Benchmarks: instrumentation without readout or results.**
  Diagnostics bridge exists, no Settings UI; no measured numbers (§3).
- **P1-3 Preview-while-preparing ≠ export matte** (live `.fast` vs
  precomputed) with no UI disclosure; export gate closes the file side.
- **P1-4 Unbounded precompute** for long/imported takes (time, temp
  disk, thermals); no cap, no "prepare only used range" (trim-aware).
- **P1-5 Two light-match systems** (fixed tweak + plate-stats) stack;
  combined effect on skin tones untested; defaults ON changes existing
  projects' look without opt-in.
- **P1-6 No-person / missing-plate silence:** raw room or gradient with
  no explanation in panel or export result; no `appliedPersonMask`
  reporting in export result.
- **P1-7 Panel bloat vs simple-page rule** + missing controls
  (preview quality, mask quality tier, cache management) while pro
  disclosures multiply. Critic + Jaizon verdict needed.
- **P2:** provider sync exact-frame decode on render thread (scrub
  hitch risk); plate video sampled at 10fps buckets (motion step vs
  60fps subject); HEVC mask range/quantization fade-through risk
  (levels mitigate, unverified); multi-person semantics undocumented
  in UI; transparent preview/export difference disclosed in panel but
  not re-disclosed at export time; thermal prepare pause has no
  timeout/ETA.
- **P3:** stale comments (feather-as-normal-path in Transitions record,
  "renders unmasked" in personMasks.ts header vs live fallback);
  design-doc estimate tables need "unmeasured" banners or replacement
  with the §3 measured table.

## 6. Device script (shortest path to evidence)

1. Fresh sideload build from a settled tree; confirm CI green first. Note build id.
2. D2 + D1 first (flowSign + hair): 15s dance take, bright location bg,
   screen-record preview, export, compare frames. If matte leads
   motion, flip flowSign and re-prepare.
3. D9 empty room → D6 green screen (chroma, then combined) → D3 props
   in all three keying modes.
4. D12/D13: shuffle mixed-bg takes, 0.5× + occlusion wipe + stable
   location; export cold-cache (D15).
5. D14 benchmark run; read diagnostics (once UI exists, or via bridge
   log) and fill §3 table — prepare time, EMA/max, export delta,
   cache MB, thermal.
6. D18 transparent disclosure check; D16 kill/relaunch.
7. Send screen recordings + exported files + numbers back for re-score.
   PASS requires overall ≥9.0, no axis <8, zero P0/P1, device evidence
   — plus the independent critic's scores (lower wins).
