# MVMT screens QA score — iteration2 vs dark-v2 references

- Role: QA scorer (did not implement these screens). One scorer only;
  SCOREBOARD.md §1/§4 still requires an independent adversarial critic,
  board axis = lower of the two. Nothing here can PASS.
- Scored: 2026-12-24 ~10:39 UTC. Tree: HEAD `7031129`, dirty (139 paths),
  `src/app/project/{editor,export}.tsx` modified within 15 min of scoring
  — moving target; scores bind to the iteration2 renders, not current tree.
- References: `~/workspace/mvmt-redesign-dark-v2/01..10-*.webp` (all viewed).
- Renders: `~/workspace/mvmt-progress/iteration2-*.png` (09:42–10:02 UTC),
  web renders, NOT device. Per SCOREBOARD §2: Fidelity/Visual capped ≤8.9;
  Perf/Stability cannot be evidenced by stills (no fps, latency, memory,
  interaction, relaunch, or CI/device artefact supplied) → `—` UNVERIFIED
  for every screen. Inventing perf/stability numbers from screenshots
  would void the score. Overall therefore `—` everywhere.

## Scores (Fidelity / Visual; Perf / Stability = — unverified)

| ID | Screen | Fid | Vis | Status | Evidence actually held |
|---|---|---:|---:|---|---|
| S01 | Studio home | — | — | UNVERIFIED | No valid iteration2 render (see P0-E1/E2) |
| S02 | Projects | 7.5 | 7.5 | ITERATE | compare-projects: 1 placeholder project |
| S03 | Song Picker | 4.0* | 7.0* | UNVERIFIED (populated) | Empty sheet only; *empty-state score |
| S04 | Record | 5.5 | 6.0 | ITERATE / device UNVERIFIED | record, record-2, sheet-dismissed |
| S05 | Takes | — | — | UNVERIFIED | No iteration2 render at all |
| S06 | Shuffle | — | — | UNVERIFIED (populated) | Editor empty state only |
| S07 | Edit | — | — | UNVERIFIED (populated) | Same empty render as S06 |
| S08 | Mix & Master | 4.5* | 6.5* | UNVERIFIED (populated) | "Add a track first" empty state |
| S09 | Export | 5.0* | 7.0* | UNVERIFIED (populated) | "Record a take first" empty state |
| S10 | Settings | 5.0 | 6.5 | ITERATE | settings + settings-scrolled (real) |

Headline: only S02, S04, S10 were rendered in a state comparable to their
reference, and none reaches the 8.0 axis floor, let alone PASS (≥9.0, no
axis <8, zero P0/P1, device evidence). The populated states that define
S03/S05/S06/S07/S08/S09 — waveform+handles, takes rail, shuffle timeline,
edit panel, EQ, export presets — have zero visual evidence this iteration.

## Evidence defects (block scoring; not proven app defects)

- **P0-E1 S01 blank capture:** `iteration2-home-studio-tab.png` is a pure
  black frame. Either Studio tab renders blank (app P0) or the capture
  raced a transition. Must be re-captured; until then S01 is unscored.
- **P0-E2 S01 stale/mislabelled compare:** `iteration2-compare-home.png`
  header reads "WEB RENDER iteration1 (iter2: launch…" and its right pane
  (label-only tab bar, no tab icons, no gear) disagrees with iteration2
  Projects/Settings tab bars (icons present). Treated as stale, not scored.
  `iteration2-home.png` is byte-identical to
  `iteration2-launch-redirect-record.png` (md5 `14b3968…`): launch lands
  on Record + Choose Song sheet, so no Studio-home evidence exists.
- **P0-E3 Duplicate "scrolled" captures:** editor/export/mix-master
  `-scrolled.png` are byte-identical to their unscrolled twins
  (md5 `2697424…` / `5a85a85…` / `97a03e1…`). No below-the-fold evidence
  for S06/S07/S08/S09; only Settings scrolled genuinely.
- **P0-E4 No populated-state renders** for S03, S05, S06, S07, S08, S09
  (no track/takes seeded on web). Empty states cannot evidence fidelity
  to populated references. Seed fixtures or capture on device.
- **P0-E5 No perf/stability evidence:** no device build, fps, interaction
  trace, CI run, or test output in the render set. All Perf/Stability
  axes UNVERIFIED per SCOREBOARD §2 caps.

## P0 (app, proven in renders)

- None proven. (S01 blank frame is P0-E1 until re-capture decides it.)

## P1 (visibly off-spec / misleading, per screen)

- **S02 Projects:** reference search icon missing; sole card is a grey
  music-note placeholder with a teal selection outline (implies selected
  state with one project), no duration badge; ~60% dead black space.
  Grid geometry, title, tab bar otherwise close to reference.
- **S03 Song Picker (empty):** sheet occludes the record button and most
  of Record; "Done" offered with no track chosen (misleading affordance);
  none of reference waveform, 0:07/0:23 handles, Library/Recent/Import
  evidenced. Empty-state copy/CTA themselves are clean.
- **S04 Record:** `+ Video` pill clipped by the left screen edge in all
  three renders; top icons (music/flash/flip) clustered right vs
  reference spread (flash left); zoom is a right-side `1×` pill vs
  reference bottom-centre 0.5/1×/2 selector; timer circle unlabelled;
  no takes thumbnail or flip control at bottom; record button hidden
  behind the song sheet in 2 of 3 captures. Black/green fake-camera
  feed is a web artefact, not scored.
- **S06/S07 Shuffle/Edit (empty):** one "Record some takes first" card
  stands in for both screens — no preview, timeline strip, Speed/Look/
  Lyrics panel, Reshuffle, or Edit/Export actions evidenced; header
  says Shuffle, so Edit (S07) has literally no render.
- **S08 Mix & Master (empty):** dead-end — "pick one, then come back"
  with no button to pick a track; giant empty grey panel fills the
  screen. Reference waveform/EQ/A-B/Use-in-Project unevidenced.
- **S09 Export (empty):** clean empty state with Back-to-Record CTA, but
  reference preview, TikTok/Reels presets, Auto Volume/Auto EQ toggles,
  and Export button unevidenced; header pattern (`< Editor` + big title)
  diverges from reference centred-title pattern used elsewhere.
- **S10 Settings:** bloat vs reference's 4 rows and Jaizon's simple-pages
  rule — triple redundancy (Video quality chips + Frame rate chips +
  Capture quality chips encode overlapping choices); switch thumbs
  overflow/clip at the right edge; "Native media engine / Not in this
  build" row text runs to/clips at the edge; boxy bordered section
  cards, low-contrast helper text; legacy italic `mvmt studio` logo at
  foot. (Reference tab bar is known-wrong per SCOREBOARD S10 note;
  render's Studio/Projects/Settings tabs are correct and not faulted.)

## P2/P3 noted

- S02 date format "Dec 24" vs reference "Apr 12" style is fine; card
  corner radius slightly larger than reference.
- S04 record button (teal, white ring) matches reference well where visible.
- S10 teal accent and dark ground are on-system; typography hierarchy clear.

## Stability observations (not scores)

No crash/error-boundary frame in any iteration2 render; empty states for
S03/S06/S08/S09 are coherent with recovery copy (S08 lacks the action).
That is absence of a visible crash in stills, not stability evidence:
no relaunch, interruption, long-media, or device data was supplied.

## What unblocks scoring

1. Re-capture S01 (launch + Studio tab) and confirm blank-frame cause.
2. Seeded populated renders: S03 with track+waveform, S05 takes,
   S06 shuffle timeline, S07 edit panel, S08 EQ, S09 presets/toggles —
   same viewport/state as references; real scrolled captures.
3. Device build screenshots/recording (camera, preview fps, haptics)
   + CI run id for Swift paths; only then Perf/Stability and any PASS.
4. Independent critic pass; board takes the lower score per axis.
