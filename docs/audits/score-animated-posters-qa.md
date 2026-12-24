# QA — Every poster animated (shader + bloom morph + loop fallback)

Independent QA, no app code edited. Scorer did not implement this feature.

- **Final audit snapshot: 2026-12-24T10:47:21Z**, HEAD `7031129`, tree heavily
  dirty / swarm in flight. Polled from 09:51Z at ~60s intervals: native
  `PosterAnimation.swift`, JS catalog/payload/morph, panel switch/speed and
  editor morph wiring all landed during the poll; `animated/` poster loops
  were still being generated (`.tmp.mp4` present) and
  `src/lib/backgrounds.ts` / `editor.tsx` were still changing for other
  background kinds at the last poll. Scores are bound to this snapshot and
  go stale on the next catalog/native change (SCOREBOARD §4.7).
- **Evidence tier: code audit + asset inventory (ffprobe/PIL) + one unit
  test re-run. Device UNVERIFIED, no CI build.** Per SCOREBOARD §2 caps:
  every axis ≤ 7.9, cannot PASS. No render was captured; Visual is a
  code/asset judgement, not a seen picture.

## Verdict

The shader path itself is well-shaped (deterministic, amount-gated, true
still at amount 0, preview/export share one payload + one native stage).
**Coverage is the failure:** of 75 named poster artworks on disk across the
five sets, **15 are reachable in the picker (20%)** — 6 gradient-only,
3 graphic stills (shader), 6 HQ posters as pre-rendered loops. The other
**60 named posters (26 HQ stills, 18 poster-art, 16 posters) have no
catalog entry at all**, even though finished animated loops for all 18
poster-art posters (H+V) already sit in `assets/backgrounds/animated/`
unwired. Loop posters also have **no animate switch** (panel hides it,
payload force-animates), so "switch on/off bloom morph for ALL HQ posters"
is not met for the only HQ posters that are reachable.

**Coverage: 15/75 named posters reachable · 9 shader-animated ·
6 loop-animated · 60 unreachable · 20 unnamed orphan WebPs ·
2 finished HQ loops unwired · 42 finished `animated/` loops unwired.**

## Scores (Fidelity / Visual / Perf / Stability, caps applied)

| Axis | Score | Why |
|---|---|---|
| Fidelity | **3.5** | 20% catalog coverage; no switch/morph on loop posters; bloom+phase restart at every cut on still posters; wide aspects crop vertical art (horizontal variants exist on disk, no catalog field selects them). Payload/native contract itself is exact. |
| Visual | **5.5** | Shader design (depth/glow/shimmer/sweep/grain, amount-scaled) is coherent and still-exact at 0; but 6/15 reachable posters are gradient+title only, loops are 720×1280/24fps sampled at 10fps, detailed variants unused, person counter-parallax has a fixed 1.02 scale step. Unseen on device. |
| Perf | **4.5** | Shader = 2 full-res + 2 half-res passes/clip (≈2.5 full-res equiv.), but it stacks on ~25-pass mask refinement + despill/wrap + blend (+Look), ×2 sides in transitions, ×3rd plate under continuity, at a 1080×1920/60fps preview cap. Morph rebuilds the whole preview composition ~8× per flip. Loop plate decode is synchronous per 0.1s bucket. |
| Stability | **5.0** | Pure clock functions, kernel-failure degradation to still, export artwork gate; but continuity identity ignores poster config (shared plate can jump), morph is wall-clock/global, old projects silently gain shader+bloom (absent animate = ON), Swift uncompiled in CI. |

**Overall 4.6 — ITERATE, device UNVERIFIED. Open: 3 P0, 9 P1 (below).**

## Per-poster table

Legend — Reachable: picker tile exists. Path: shader = still +
`PosterAnimation.swift`; loop = pre-rendered mp4 plate (shader skipped);
— = cannot be selected, so cannot animate. Switch: animate on/off +
bloom morph available in panel.

### Reachable catalog (`src/lib/backgrounds.ts` ALL_POSTER_BACKGROUNDS, panel sections Poster art / Animated poster loops / Moving posters)

| Poster (catalog id) | Asset | Reachable | Path | Switch+morph | Notes |
|---|---|---|---|---|---|
| poster-graphic-grunge | posters-graphic/grunge-halftone-splatter.jpg 1080×1920 | yes | shader (+halftone 0.5) | yes | `-detailed` variant unused |
| poster-graphic-boombox | posters-graphic/graffiti-boombox-city.jpg | yes | shader (+halftone 0.5) | yes | detailed unused |
| poster-graphic-dj-party | posters-graphic/bokeh-dj-party.jpg | yes | shader (+halftone 0.5) | yes | detailed unused |
| poster-midnight / -sunset / -cream / -teal / -rose / -noir | none (gradientTop/Bottom + title) | yes | shader over gradient | yes | **gradient-only** — no artwork; title drawn natively, shader animates gradient+title |
| animated-grunge-halftone | poster-hq/grunge…-vertical.jpg + animated-poster-hq/grunge…-loop.mp4 720×1280 24fps 10s | yes | loop | **no — always moving** | still only as thumbnail |
| animated-neon-graffiti | poster-hq/purple-neon-graffiti-vertical + loop mp4 | yes | loop | **no** | |
| animated-cyber-grid | poster-hq/cyan-cyber-grid-vertical + loop mp4 | yes | loop | **no** | |
| animated-gold-luxury | poster-hq/gold-luxury-hiphop-vertical + loop mp4 | yes | loop | **no** | |
| animated-pink-punk | poster-hq/pink-punk-zine-vertical + loop mp4 | yes | loop | **no** | |
| animated-vaporwave | poster-hq/purple-vaporwave-vertical + loop mp4 | yes | loop | **no** | |
| My Poster (user image, kind `poster` + uri) | user file | yes | shader | yes | `backgroundFit:'fit'` letterbox bars get scaled by drift/depth (see P2) |

### Unreachable — poster-hq stills (32 named, H 1920×1080 + V 1080×1920 each; 6 reachable only as loop thumbnails above)

| Poster base | Reachable | Path | Missing |
|---|---|---|---|
| acid-green-rave-flyer | no (finished HQ loop on disk, unwired) | — | catalog entry |
| afrobeat-sunset-patterns | no | — | catalog entry |
| black-red-street-poster | no | — | catalog entry |
| blue-jazz-poster | no | — | catalog entry |
| bokeh-party-speakers-stars | no | — | catalog entry |
| bw-graffiti-boombox-city | no (finished HQ loop on disk, unwired) | — | catalog entry |
| chrome-y2k-bubble-graffiti | no | — | catalog entry |
| cosmic-nebula-vinyl | no | — | catalog entry |
| crimson-jazz-splatter | no | — | catalog entry |
| cyan-cyber-grid | loop only | loop | still/shader entry + switch |
| disco-mirrorball | no | — | catalog entry |
| drum-and-bass-jungle | no | — | catalog entry |
| emerald-funk-collage | no | — | catalog entry |
| gold-luxury-hiphop | loop only | loop | still/shader entry + switch |
| grunge-halftone-splatter | loop only (+ai loop unwired) | loop | still/shader entry + switch |
| hyperpop-glitch-candy | no | — | catalog entry |
| lofi-anime-city-rain | no | — | catalog entry |
| mint-retro-arcade-hq | no | — | catalog entry |
| monochrome-ink-splatter | no | — | catalog entry |
| monochrome-newspaper-collage-hq | no | — | catalog entry |
| orange-sunset-funk | no | — | catalog entry |
| pink-punk-zine | loop only | loop | still/shader entry + switch |
| purple-neon-graffiti | loop only | loop | still/shader entry + switch |
| purple-vaporwave | loop only | loop | still/shader entry + switch |
| red-black-stencil-poster | no | — | catalog entry |
| reggae-dub-sound-system | no | — | catalog entry |
| skate-punk-torn-paper | no | — | catalog entry |
| soul-70s-vinyl | no | — | catalog entry |
| teal-duotone-collage | no | — | catalog entry |
| techno-warehouse-strobe | no | — | catalog entry |
| western-wanted-desert | no | — | catalog entry |
| yellow-pop-art-halftone | no | — | catalog entry |
| 20× `media-generation-*.webp` (1080/1088×1920, +21 sidecar JSON) | no | — | unnamed orphans; manifest `poster-hq.json` lists only 8 ids (stale) |

### Unreachable — poster-art (18, each H+V × plain+detailed = 72 jpg; finished H+V loops for all 18 in `animated/`, none wired)

acid-green-rave-flyer · black-red-street-poster · blue-jazz-poster ·
bokeh-party-speakers-stars · bw-graffiti-boombox-city · cyan-cyber-grid ·
gold-luxury-hiphop · grunge-halftone-splatter · mint-retro-arcade ·
monochrome-ink-splatter · monochrome-newspaper-collage ·
orange-sunset-funk · pink-punk-zine · purple-neon-graffiti ·
purple-vaporwave · red-black-stencil-poster · teal-duotone-collage ·
yellow-pop-art-halftone — **all: reachable no, path —, missing catalog
entry** (still+shader would work unchanged; loops already rendered).

### Unreachable — posters (16, vertical 1080×1920 × plain+detailed; no horizontal variant; loops finished for 6, `.tmp` for the rest at snapshot)

aurora-sky · basketball-court · beach-sunset · cherry-blossom ·
city-bokeh · desert-dunes (loop finished, unwired) · foggy-forest ·
gradient-poster · graffiti-wall · mountain-lake · neon-alley ·
neon-arcade · retro-diner · rooftop-skyline · studio-orange ·
subway-platform (loop `.tmp.mp4` at snapshot) — **all: reachable no,
path —, missing catalog entry + horizontal variant**.

### Unreachable — posters-graphic detailed variants (3)

grunge-halftone-splatter-detailed · graffiti-boombox-city-detailed ·
bokeh-dj-party-detailed — catalog points at the plain files; detailed
pass never renders (picker or plate).

## Code-path audit

**Payload.** Stored `PosterAnimation` (types.ts) → sanitize (only
`animate:false` stored; speed/beatSync/bloom/glow/depth/shimmer/halftone
clamped, absent stays absent) → `resolvedPosterAnimation` emits explicit
`animate/speed/bloomSeconds/glow/depth/shimmer` (+halftone only >0, from
catalog default or stored) → `backgroundRequestForTake` adds
`loopSeconds/loopSpeed` for loop entries and beat `bpm/beatOffsetSeconds`
only when beatPulse on → `withBeatPulseTiming` shifts offset per clip →
editor preview and export build the same payload; preview alone may stamp
`animationAmount` (morph). Bridge records mirror field-for-field
(index.ts ↔ Transitions.swift `CompositePosterAnimationRecord`, incl.
`loopSpeed` on the background record). `beatSync` rides along
informationally; native reads only effective speed. No field is silently
dropped at this snapshot.

**Native consumption.** `backgroundImage` (Transitions.swift): uri plate
(still / video by extension) else gradient+title; animate mode scales
every legacy term (Ken Burns, pan, parallax, beat scale) by resolved
amount and runs `PosterAnimator` on still plates only; legacy mode
(no animate fields — now unreachable from JS, which always resolves
animate) keeps old drift + lightSweep. Person counter-parallax in
`stageClip` shares `posterDrift`/resolved amount+phase.

**Speed clock.** One slider 0.25–2. Shader: `phaseTime=(clock·speed) mod
12s`, integer cycles/loop (drift 1, detail/shimmer/sweep 2, halftone 3,
grain step mod 144) — seamless wrap, deterministic. Ken Burns/pan/
parallax read the same phase. Loop plate: bucket =
`floor(clock·loopSpeed·10) mod round(loopSeconds·10)` on the composition
clock — continuous across cuts, wrap bucket-exact. Beat pulse and bloom
deliberately read the unsped clock. Beat-sync quantizes effective speed
so a loop spans whole beats on the **assumed 120 BPM** grid (labelled in
panel); still posters get no quantization (12s shader period is not
beat-aligned). `tests/loop-speed.test.cjs` re-run: **5/5 pass**.

**Bloom morph determinism.** Export: amount =
`easeOutCubic(min(plateClock/bloomSeconds,1))`, bloom 0.8s default
(clamped 0.05–3 both sides) — pure frame-time function, preview ==
export once morph clears. Preview switch flip: JS timer drives
`animationAmount` in ~100ms steps (wall-clock, preview-only, by design);
first tick already jumps to eased step 1 (≈0.33 of 8 steps — never 0/1
start), each step changes requestKey and **rebuilds the native preview
composition**, and clearing at the end can snap back if the playhead is
inside a clip's first 0.8s (amount 1 → native bloom at clip-local clock).
Morph is a global singleton: it stamps every still-poster clip in the
cut, not just the targeted take/scope.

**Switch off = true still?** Still posters: yes — amount 0 skips shader,
scale/pan/parallax/beat all ×0, legacy grain/sweep not run in animate
mode, counter-parallax zero. No drift/grain residue (title on gradient
fallback is part of the poster). Exceptions: person scale step (P1-5)
on the way in/out, and **loop posters cannot be switched off at all**
(panel hides switch, `forceAnimate: !!entry.video`, uri always the mp4;
a stored `animate:false` from a still plate is overridden — consistent
within itself, contrary to the brief).

**Continuity across cuts.** Still posters read the **clip-local clock**:
same poster on consecutive cuts restarts bloom (0→1 over 0.8s), shader
phase, Ken Burns and grain at every cut — a visible "comes alive" pulse
per cut, mid-location. Only loop plates (composition clock) and
`backgroundContinuity:'stable'` transitions keep phase; even then body
spans either side are clip-local unless the builder flagged the segment
continuous, and the shared continuity plate (composition clock) disagrees
with each side's counter-parallax/light-wrap plate (clip-local clock)
during the window. `continuityIdentity` ignores all poster config
(animate/speed/bloom/glow/depth/shimmer/halftone/drift), so two takes
with same plate but different animation share the outgoing plate in the
window then jump to the incoming config after it.

**Transition boundaries.** Both sides stage independently (per-side
animator/refiner/stencil instances — no shared-filter retroactive
restage). Incoming clip-local clock clamps at 0 during pre-roll, so its
poster sits at bloom 0 / phase 0 then blooms through/after the window
while the outgoing poster is fully bloomed — crossfades blend
still→blooming; hard cuts restart. Location jump-cut swaps staged
plates (each own clock). Beat-pulse offset is phase-correct in body
spans, steps inside continuity windows (documented in code).

**Aspects.** Catalog has no horizontal still variant field
(`image` single; only ambient video has V/H). Wide output (16:9/21:9)
aspect-fills the vertical still/loop: heavy crop + upscale of 720×1280
loops. HQ/poster-art horizontal files exist but are unselectable.
Preview canvas cap (1080×1920 px, edge 1920, exact-ratio snap) preserves
framing; shader px params scale by `width/1080`, so grain/halftone/glow
radius differ between portrait and wide at same height. Export canvas
uncapped (4K High) — same look, more pixels, offline.

**Person mask over animated poster.** Normal path: `MaskEdgeRefiner`
composites over the exact animated plate CIImage; light-wrap colour is
blurred from that same plate at that same clock — correct sampling.
Poster/stencil modes likewise stage over the same plate. Continuity
window is the exception above (wrap from clip-local plate, visible
plate composition-clock). Mask itself is precomputed per take
(15fps cache) — matte cadence, not poster cadence, limits edge motion.

## Perf

GPU passes per frame, single clip, animate on, normal person:
shader depth (full) + bright-pass (half) + gaussian (half) + finish
(full) ≈ 2.5 full-res equivalents, + plate transform/title, lightMatch,
mask refinement (~25 passes per its own comment: upscale, levels,
core split ×5, guided snap, choke, feather…), decontamination,
light-wrap (blur+erode+kernel), final blend, then Look grade / lyrics /
transition blend as applicable. Transition window: ×2 staged sides;
continuity: + third shared plate (shader again). Preview is floored at
60fps and capped at 1080×1920 px (`NativePreview.previewRenderRequest`);
export High/TikTok 60fps uncapped canvas, Balanced/Small 30fps (preview
then smoother than file). 60fps risk points: (1) full stack at cap on
older/thermal-throttled devices — no device measurement exists;
(2) morph rebuilds composition ~8×/flip (createPreview thrash, possible
playback restart/judder — exactly when user is watching the morph);
(3) loop plate synchronous `AVAssetImageGenerator` copy on first frame
of each 0.1s bucket, cache 32 entries — at speed 2 a new bucket every
50ms of composition time, seek+decode on the compositor queue;
(4) still plate cache keyed by extent — preview cap vs export canvas
re-decodes, fine; (5) slider commits only on release (no live preview
while dragging speed/drift). Loop motion itself is 10fps-stepped
(0.1s buckets of a 24fps source): parity holds, smoothness does not —
not "perfect 60fps" for loop posters.

## Gaps

**P0**
1. 60/75 named posters unreachable (26 HQ stills, 18 poster-art,
   16 posters) — no catalog entries; finished poster-art loops unwired.
   "Animate ALL HQ posters" unmet.
2. Loop posters (the only reachable HQ posters) have no animate switch
   and no bloom morph — always moving, stored off overridden.
3. Still-poster bloom/phase restart at every cut (clip-local clock) —
   same-location cuts pulse; not continuous.

**P1**
1. Loop plates step at 10fps (0.1s bucket, 24fps/720×1280 source);
   preview==export but neither is smooth 60fps motion.
2. Wide aspects crop vertical art; horizontal variants on disk
   unselectable (no catalog field).
3. Morph: ~100ms steps, ~8 preview-composition rebuilds/flip, first
   step snaps to ≈0.33, clear can snap back inside first 0.8s of a
   clip, global (all clips/takes), loop plates excluded.
4. Continuity identity ignores poster config; shared plate clock ≠
   counter-parallax/light-wrap clock in window → jump at window end.
5. Person counter-parallax scale fixed 1.02 whenever drift ≠ 0 —
   2% subject size step at morph start/end (amount→0 crossing).
6. Beat pulse/beat-sync on assumed 120 BPM (labelled, but wrong for
   most songs); still-poster shader period not beat-quantized.
7. Gradient-only posters (6/15 reachable) + detailed variants unused;
   preview can show animated gradient+title while export gates to
   artwork (or errors) — preview≠export during resolution failure.
8. Old projects gain shader+bloom silently (absent animate = ON;
   legacy path unreachable from JS) — picture changes on reopen.
9. No CI Swift compile, no device evidence; kernel ROI inset
   (depth pass, x-only) and half-res glow origin math unverified
   on device — edge artefacts possible.

**P2** — `backgroundFit:'fit'` bars scaled by drift/depth; finish-kernel
vignette (0.15±0.045) always on in animate mode even with all amounts
0 (still ≠ animate-on-at-rest look); speed/drift sliders commit on
release only; halftone only on graphic posters; stale manifests
(poster-hq.json 8/32 ids); 20 orphan WebPs + sidecars in bundle tree;
acid-green/bw-graffiti HQ loops + ai loop unwired; `.tmp.mp4` loop
files in tree; morph timer not cancelled on panel unmount (global
state can stamp a later preview); export-screen preview never morphs
(switch lives in editor — acceptable, note only).

**P3** — bloomSeconds has no UI (config-only, by design); animate
caption says "Ambient video unaffected" twice (clarity); loop badge
play glyph implies video preview in tile (tile is still).

## Device script (Jaizon, sideloaded build — record screen throughout)

1. Editor → Background: count poster tiles (expect 3 art + 6 loops +
   6 gradient). Confirm no HQ still tiles. Pick Grunge (art), Animate
   on: poster blooms in ~0.8s, drift/glow/sweep visible, person edge
   clean, light-wrap colour matches poster. Flip off mid-play: morph
   settles to exact still, no grain/drift residue, person size does
   not jump. Flip on again at clip start vs mid-clip: note snap/rebuild
   judder, playback restart, audio continuity.
2. Same poster on 3+ cuts (shuffle): watch each cut — bloom/phase
   restart per cut? Then a cross-dissolve and a continuity/stable
   transition between same-poster cuts: plate jump at window end?
3. Pick Grunge Loop: confirm no Animate switch; speed 0.25×/2× and
   beat-sync on/off: loop phase continuous across cuts, motion steps
   visible? Export TikTok 60fps, compare preview vs file frame-by-frame
   at a cut, at loop wrap (10s/speed), and at bloom start.
4. Aspect 16:9 + 21:9 with graphic + loop posters: crop/upscale
   acceptable? 4:5/1:1 likewise.
5. Sustained preview 60s, poster + Look + lyrics + transition-heavy
   cut: fps/judder/heat; then 4K60 High export timing.
6. Reopen an old project with a poster background: picture changed
   (shader/bloom) without touching it?
7. Reduce Motion on: switch flip instant, no morph.

<!-- POSTER-COVERAGE-APPENDIX:BEGIN -->

## Appendix — poster catalog coverage (generated)

Generated 2026-12-24T11:34:15Z by `scripts/generate-poster-catalog.py --qa` after wiring ALL posters. Reachable = picker tile in BackgroundPanel. Still entries shader-animate (animate switch + bloom morph); loop entries play the plate and freeze on the still when switched off. Wide aspects (16:9/21:9) pick imageHorizontal/videoHorizontal in the payload; portrait/square pick the vertical variant.

**Catalog: 32 HQ stills + 18 poster-art + 16 photo posters + 3 graphic + 6 gradient + 34 animated loops + 10 HQ loops. Poster assets shipped 426.3 MB; all backgrounds requires 468.4 MB (creative-first personal build).**

| Poster | Still (shader) | Horizontal still | Loop | Loop H |
|---|---|---|---|---|
| HQ Acid Rave (`poster-hq-acid-green-rave-flyer`) | yes | yes | yes | — |
| HQ Afrobeat Sunset (`poster-hq-afrobeat-sunset-patterns`) | yes | yes | pending | — |
| HQ Street Poster (`poster-hq-black-red-street-poster`) | yes | yes | pending | — |
| HQ Blue Jazz (`poster-hq-blue-jazz-poster`) | yes | yes | pending | — |
| HQ Bokeh Party (`poster-hq-bokeh-party-speakers-stars`) | yes | yes | yes | — |
| HQ B&W Boombox (`poster-hq-bw-graffiti-boombox-city`) | yes | yes | yes | — |
| HQ Chrome Y2K (`poster-hq-chrome-y2k-bubble-graffiti`) | yes | yes | pending | — |
| HQ Cosmic Vinyl (`poster-hq-cosmic-nebula-vinyl`) | yes | yes | pending | — |
| HQ Crimson Jazz (`poster-hq-crimson-jazz-splatter`) | yes | yes | pending | — |
| HQ Cyber Grid (`poster-hq-cyan-cyber-grid`) | yes | yes | yes | — |
| HQ Disco Ball (`poster-hq-disco-mirrorball`) | yes | yes | pending | — |
| HQ DnB Jungle (`poster-hq-drum-and-bass-jungle`) | yes | yes | pending | — |
| HQ Emerald Funk (`poster-hq-emerald-funk-collage`) | yes | yes | pending | — |
| HQ Gold Luxury (`poster-hq-gold-luxury-hiphop`) | yes | yes | yes | — |
| HQ Grunge (`poster-hq-grunge-halftone-splatter`) | yes | yes | yes | — |
| HQ Hyperpop (`poster-hq-hyperpop-glitch-candy`) | yes | yes | pending | — |
| HQ Lo-fi Rain (`poster-hq-lofi-anime-city-rain`) | yes | yes | pending | — |
| HQ Mint Arcade (`poster-hq-mint-retro-arcade`) | yes | yes | pending | — |
| HQ Ink Splatter (`poster-hq-monochrome-ink-splatter`) | yes | yes | pending | — |
| HQ Newspaper (`poster-hq-monochrome-newspaper-collage`) | yes | yes | pending | — |
| HQ Sunset Funk (`poster-hq-orange-sunset-funk`) | yes | yes | pending | — |
| HQ Pink Punk (`poster-hq-pink-punk-zine`) | yes | yes | yes | — |
| HQ Neon Graffiti (`poster-hq-purple-neon-graffiti`) | yes | yes | yes | — |
| HQ Vaporwave (`poster-hq-purple-vaporwave`) | yes | yes | yes | — |
| HQ Red Stencil (`poster-hq-red-black-stencil-poster`) | yes | yes | pending | — |
| HQ Reggae Dub (`poster-hq-reggae-dub-sound-system`) | yes | yes | pending | — |
| HQ Skate Punk (`poster-hq-skate-punk-torn-paper`) | yes | yes | pending | — |
| HQ Soul Vinyl (`poster-hq-soul-70s-vinyl`) | yes | yes | pending | — |
| HQ Teal Duotone (`poster-hq-teal-duotone-collage`) | yes | yes | pending | — |
| HQ Techno Strobe (`poster-hq-techno-warehouse-strobe`) | yes | yes | pending | — |
| HQ Western Wanted (`poster-hq-western-wanted-desert`) | yes | yes | pending | — |
| HQ Pop Art (`poster-hq-yellow-pop-art-halftone`) | yes | yes | pending | — |
| Art Acid Rave Art (`poster-art-acid-green-rave-flyer`) | yes | yes | yes | yes |
| Art Street Poster Art (`poster-art-black-red-street-poster`) | yes | yes | yes | yes |
| Art Blue Jazz Art (`poster-art-blue-jazz-poster`) | yes | yes | yes | yes |
| Art Bokeh Party Art (`poster-art-bokeh-party-speakers-stars`) | yes | yes | yes | yes |
| Art B&W Boombox Art (`poster-art-bw-graffiti-boombox-city`) | yes | yes | yes | yes |
| Art Cyber Grid Art (`poster-art-cyan-cyber-grid`) | yes | yes | yes | yes |
| Art Gold Luxury Art (`poster-art-gold-luxury-hiphop`) | yes | yes | yes | yes |
| Art Grunge Art (`poster-art-grunge-halftone-splatter`) | yes | yes | yes | yes |
| Art Mint Arcade Art (`poster-art-mint-retro-arcade`) | yes | yes | yes | yes |
| Art Ink Splatter Art (`poster-art-monochrome-ink-splatter`) | yes | yes | yes | yes |
| Art Newspaper Art (`poster-art-monochrome-newspaper-collage`) | yes | yes | yes | yes |
| Art Sunset Funk Art (`poster-art-orange-sunset-funk`) | yes | yes | yes | yes |
| Art Pink Punk Art (`poster-art-pink-punk-zine`) | yes | yes | yes | yes |
| Art Neon Graffiti Art (`poster-art-purple-neon-graffiti`) | yes | yes | yes | yes |
| Art Vaporwave Art (`poster-art-purple-vaporwave`) | yes | yes | yes | yes |
| Art Red Stencil Art (`poster-art-red-black-stencil-poster`) | yes | yes | yes | yes |
| Art Teal Duotone Art (`poster-art-teal-duotone-collage`) | yes | yes | yes | yes |
| Art Pop Art Art (`poster-art-yellow-pop-art-halftone`) | yes | yes | yes | yes |
| Photo Aurora Sky (`poster-photo-aurora-sky`) | yes | — | yes | — |
| Photo Basketball (`poster-photo-basketball-court`) | yes | — | yes | — |
| Photo Beach Sunset (`poster-photo-beach-sunset`) | yes | — | yes | — |
| Photo Cherry Blossom (`poster-photo-cherry-blossom`) | yes | — | yes | — |
| Photo City Bokeh (`poster-photo-city-bokeh`) | yes | — | yes | — |
| Photo Desert Dunes (`poster-photo-desert-dunes`) | yes | — | yes | — |
| Photo Foggy Forest (`poster-photo-foggy-forest`) | yes | — | yes | — |
| Photo Gradient (`poster-photo-gradient-poster`) | yes | — | yes | — |
| Photo Graffiti Wall (`poster-photo-graffiti-wall`) | yes | — | yes | — |
| Photo Mountain Lake (`poster-photo-mountain-lake`) | yes | — | yes | — |
| Photo Neon Alley (`poster-photo-neon-alley`) | yes | — | yes | — |
| Photo Neon Arcade (`poster-photo-neon-arcade`) | yes | — | yes | — |
| Photo Retro Diner (`poster-photo-retro-diner`) | yes | — | yes | — |
| Photo Rooftop (`poster-photo-rooftop-skyline`) | yes | — | yes | — |
| Photo Studio Orange (`poster-photo-studio-orange`) | yes | — | yes | — |
| Photo Subway (`poster-photo-subway-platform`) | yes | — | yes | — |
| Graphic Grunge/Boombox/DJ Party (`poster-graphic-*`) | yes | — | — | — |
| Gradient Midnight/Sunset/Cream/Teal/Rose/Noir (`poster-*`) | yes (gradient+title) | — | — | — |

Pending loops = file not finished on disk yet (HQ loop batch still generating; animated/ encodes in flight). Rerun the generator to wire them — ids are already reserved by scheme.

### Orphan asset files (on disk, not shipped)

| File | MB | Reason |
|---|---|---|
| `assets/backgrounds/poster-hq/poster-hq.json` | 0.00 | manifest/log/readme metadata, not artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/acid-green-rave-flyer-horizontal-overscan125.jpg` | 0.68 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/acid-green-rave-flyer-vertical-overscan125.jpg` | 0.86 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/afrobeat-sunset-patterns-horizontal-overscan125.jpg` | 0.83 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/afrobeat-sunset-patterns-vertical-overscan125.jpg` | 1.06 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/black-red-street-poster-horizontal-overscan125.jpg` | 0.67 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/black-red-street-poster-vertical-overscan125.jpg` | 0.92 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/blue-jazz-poster-horizontal-overscan125.jpg` | 0.58 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/blue-jazz-poster-vertical-overscan125.jpg` | 0.74 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/bokeh-party-speakers-stars-horizontal-overscan125.jpg` | 0.25 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/bokeh-party-speakers-stars-vertical-overscan125.jpg` | 0.37 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/bw-graffiti-boombox-city-horizontal-overscan125.jpg` | 0.48 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/bw-graffiti-boombox-city-vertical-overscan125.jpg` | 0.78 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/chrome-y2k-bubble-graffiti-horizontal-overscan125.jpg` | 0.60 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/chrome-y2k-bubble-graffiti-vertical-overscan125.jpg` | 0.84 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/cosmic-nebula-vinyl-horizontal-overscan125.jpg` | 0.63 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/cosmic-nebula-vinyl-vertical-overscan125.jpg` | 0.75 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/crimson-jazz-splatter-horizontal-overscan125.jpg` | 0.71 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/crimson-jazz-splatter-vertical-overscan125.jpg` | 0.83 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/cyan-cyber-grid-horizontal-overscan125.jpg` | 0.70 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/cyan-cyber-grid-vertical-overscan125.jpg` | 0.86 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/disco-mirrorball-horizontal-overscan125.jpg` | 0.56 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/disco-mirrorball-vertical-overscan125.jpg` | 0.82 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/drum-and-bass-jungle-horizontal-overscan125.jpg` | 0.53 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/drum-and-bass-jungle-vertical-overscan125.jpg` | 0.70 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/gold-luxury-hiphop-horizontal-overscan125.jpg` | 0.63 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/gold-luxury-hiphop-vertical-overscan125.jpg` | 0.86 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/grunge-halftone-splatter-horizontal-overscan125.jpg` | 0.55 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/grunge-halftone-splatter-vertical-overscan125.jpg` | 0.80 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/manifest.json` | 0.01 | manifest/log/readme metadata, not artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/pink-punk-zine-horizontal-overscan125.jpg` | 0.57 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/pink-punk-zine-vertical-overscan125.jpg` | 0.79 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/purple-neon-graffiti-horizontal-overscan125.jpg` | 0.46 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/purple-neon-graffiti-vertical-overscan125.jpg` | 0.57 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/purple-vaporwave-horizontal-overscan125.jpg` | 0.66 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-hq/overscan-1.25x/purple-vaporwave-vertical-overscan125.jpg` | 0.79 | overscan drift-headroom variant experiment, not catalog artwork |
| `assets/backgrounds/poster-art/acid-green-rave-flyer-horizontal.jpg` | 0.47 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/acid-green-rave-flyer-vertical.jpg` | 0.48 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/black-red-street-poster-horizontal.jpg` | 0.37 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/black-red-street-poster-vertical.jpg` | 0.38 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/blue-jazz-poster-horizontal.jpg` | 0.36 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/blue-jazz-poster-vertical.jpg` | 0.36 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/bokeh-party-speakers-stars-horizontal.jpg` | 0.20 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/bokeh-party-speakers-stars-vertical.jpg` | 0.20 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/bw-graffiti-boombox-city-horizontal.jpg` | 0.31 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/bw-graffiti-boombox-city-vertical.jpg` | 0.31 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/cyan-cyber-grid-horizontal.jpg` | 0.46 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/cyan-cyber-grid-vertical.jpg` | 0.44 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/detailed-manifest.json` | 0.02 | manifest/log/readme metadata, not artwork |
| `assets/backgrounds/poster-art/gold-luxury-hiphop-horizontal.jpg` | 0.43 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/gold-luxury-hiphop-vertical.jpg` | 0.43 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/grunge-halftone-splatter-horizontal.jpg` | 0.27 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/grunge-halftone-splatter-vertical.jpg` | 0.27 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/mint-retro-arcade-horizontal.jpg` | 0.43 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/mint-retro-arcade-vertical.jpg` | 0.40 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/monochrome-ink-splatter-horizontal.jpg` | 0.25 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/monochrome-ink-splatter-vertical.jpg` | 0.26 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/monochrome-newspaper-collage-horizontal.jpg` | 0.45 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/monochrome-newspaper-collage-vertical.jpg` | 0.45 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/orange-sunset-funk-horizontal.jpg` | 0.37 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/orange-sunset-funk-vertical.jpg` | 0.36 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/pink-punk-zine-horizontal.jpg` | 0.44 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/pink-punk-zine-vertical.jpg` | 0.44 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/poster-art.json` | 0.01 | manifest/log/readme metadata, not artwork |
| `assets/backgrounds/poster-art/purple-neon-graffiti-horizontal.jpg` | 0.22 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/purple-neon-graffiti-vertical.jpg` | 0.22 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/purple-vaporwave-horizontal.jpg` | 0.36 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/purple-vaporwave-vertical.jpg` | 0.34 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/red-black-stencil-poster-horizontal.jpg` | 0.35 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/red-black-stencil-poster-vertical.jpg` | 0.35 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/teal-duotone-collage-horizontal.jpg` | 0.24 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/teal-duotone-collage-vertical.jpg` | 0.24 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/yellow-pop-art-halftone-horizontal.jpg` | 0.30 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/poster-art/yellow-pop-art-halftone-vertical.jpg` | 0.31 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters/aurora-sky.jpg` | 0.48 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters/basketball-court.jpg` | 0.29 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters/beach-sunset.jpg` | 0.24 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters/cherry-blossom.jpg` | 0.74 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters/city-bokeh.jpg` | 0.09 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters/desert-dunes.jpg` | 0.31 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters/detailed-manifest.json` | 0.01 | manifest/log/readme metadata, not artwork |
| `assets/backgrounds/posters/foggy-forest.jpg` | 0.21 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters/gradient-poster.jpg` | 0.05 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters/graffiti-wall.jpg` | 0.34 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters/mountain-lake.jpg` | 0.44 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters/neon-alley.jpg` | 0.35 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters/neon-arcade.jpg` | 0.36 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters/retro-diner.jpg` | 0.45 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters/rooftop-skyline.jpg` | 0.24 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters/studio-orange.jpg` | 0.34 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters/subway-platform.jpg` | 0.30 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters-graphic/README.md` | 0.00 | manifest/log/readme metadata, not artwork |
| `assets/backgrounds/posters-graphic/bokeh-dj-party-hires-detailed-horizontal.jpg` | 0.85 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters-graphic/bokeh-dj-party-hires-detailed-vertical.jpg` | 0.77 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters-graphic/bokeh-dj-party.jpg` | 0.13 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters-graphic/detailed-manifest.json` | 0.00 | manifest/log/readme metadata, not artwork |
| `assets/backgrounds/posters-graphic/graffiti-boombox-city-hires-detailed-horizontal.jpg` | 0.90 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters-graphic/graffiti-boombox-city-hires-detailed-vertical.jpg` | 0.85 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters-graphic/graffiti-boombox-city.jpg` | 0.17 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters-graphic/grunge-halftone-splatter-hires-detailed-horizontal.jpg` | 0.60 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters-graphic/grunge-halftone-splatter-hires-detailed-vertical.jpg` | 0.86 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters-graphic/grunge-halftone-splatter.jpg` | 0.21 | plain variant superseded by -detailed (same artwork, less detail) |
| `assets/backgrounds/posters-graphic/hires-manifest.json` | 0.00 | manifest/log/readme metadata, not artwork |
| `assets/backgrounds/animated/animated.json` | 0.02 | manifest/log/readme metadata, not artwork |
| `assets/backgrounds/animated-poster-hq/batch.log` | 0.00 | manifest/log/readme metadata, not artwork |
| `assets/backgrounds/animated-poster-hq/cyan-cyber-grid-loop.mp4.tmp.mp4` | 1.05 | encode in flight / unfinished — rerun generator when renamed |
| `assets/backgrounds/animated-poster-hq/grunge-halftone-splatter-loop.mp4.tmp.mp4` | 1.31 | encode in flight / unfinished — rerun generator when renamed |
| `assets/backgrounds/animated-poster-hq/manifest.json` | 0.01 | manifest/log/readme metadata, not artwork |
| `assets/backgrounds/animated-poster-hq/purple-neon-graffiti-loop.mp4.tmp.mp4` | 1.31 | encode in flight / unfinished — rerun generator when renamed |
| `assets/backgrounds/animated-poster-hq/upscale.log` | 0.00 | manifest/log/readme metadata, not artwork |

Non-poster background dirs (ambient/ shipped as locations; long/, horizontal/, root location mp4s, contact-sheet) are location-video scope, not poster catalog — see ledger.

<!-- POSTER-COVERAGE-APPENDIX:END -->
