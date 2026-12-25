# Populated-state QA pass 2 (2026-12-25)

Rerun of `populated-qa-2026-12-25.md` against the current
uncommitted tree (HEAD `7474087` + 34 modified files at sync time,
~19:15Z; concurrent waves kept editing during the run — renders are
from the synced snapshot, not later edits).

## Method

Same scratch harness as pass 1: fresh `src/` + compositor TS copied
into `~/workspace/mvmt-progress/.scratch/app` (0 hardlinked files,
repo code never edited), 82 asset `.mp4`s already stubbed, scratch
`app.json` platforms `["ios","web"]`, scratch-only seed in
`persistence.ts` (`loadProjects()` returns the sanitized seed,
`saveProjects()` no-op): "Neon Nights — QA Cut", song region
0:05+0:15, 3 takes, 7-segment EDL, 4 lyric lines, Vivid look,
watermark on, plus "Rooftop Draft" and a song-library entry.
`expo export --platform web` exit 0 (78 MB). Playwright, 402×874,
deviceScaleFactor 2, fake camera/mic, 31 screenshots in
`~/workspace/mvmt-progress/populated-2026-12-25-pass2/`
(+ `contact-sheet.png`, `harness-log.json`, `harness-stdout.log`).

**Zero console errors and zero page errors on every screen**
(including a drag-handle probe run).

Web limits (not scored as product bugs): native composition
preview, export render, Mix & Master analysis and Whisper show
their "not in this build" states. Device test remains the verdict
for preview/export parity.

## Pass-1 P1 fixes: verified

| Pass-1 P1 | Pass-2 verdict |
|---|---|
| 1. Open tab panel overlaps preview | **Fixed geometrically.** Preview shrinks when a panel opens (lyric overlay box y≈420 h≈55 tabs-closed → y≈273 h≈33 panel-open), transport + timeline stay visible above the panel, panel sits above the tab row (tab row y=818). Caveat below re lyric paint. |
| 2. Shuffle landing actions below fold | **Fixed.** No scroll: Reshuffle y=750–806, Edit y=818–862, Export y=818–862, all fully inside 402×874 (05). Reshuffle re-cut 7 cuts/0:14 → 6 cuts/0:15 (05b). |
| 3. Studio RECENT hero = empty project | **Fixed.** Hero reads "RECENT / Neon Nights — QA Cut · 0:15" after backing out of cold launch and on direct home (02, 02b); no "Untitled project" anywhere. Thumbnail is still a music-note placeholder (see P1-2). |
| 4. Take thumbnails never paint (web) | **Still placeholders** on hero, Projects cards, timeline cuts (02, 03, 05). Confirm on device. |
| 5. Modes panel mostly empty / dropdown | **Fixed.** Four direct tappable rows with descriptions, no dropdown (08): Fast Cuts y≈571, Fast–Slow–Fast y≈631, Repeat y≈691, Stutter y≈751, all fully on-screen above the tab row. Tapping Fast Cuts re-cut 6 → 30 cuts (08b). |
| 6. Mix & Master off state empty / enabled-looking button | **Fixed.** Off state explains itself ("Off — your song plays untouched…"), Corrective EQ / Master EQ described, "Use in Project" rendered disabled-grey with a reason line (14). On → native-unavailable copy, button stays disabled (15). |

## Requested checks

- **All 6 tabs open above the tab row, preview legible:** Shuffle,
  Modes, Look, Lyrics, Frame, Scene each open on tap, selected
  state + underline correct, marker content fully inside the
  viewport (07–12). Two panels' last rows start below the panel
  fold and need a panel scroll: Look "Watermark" (marker y≈823,
  behind the tab-row zone until scrolled, 09 → 09-scrolled) and
  Scene "None" tile (y≈835, 12 → 12-scrolled). Everything else
  fits without scrolling. Re-tapping the open tab closes the
  panel (12b).
- **Shuffle landing:** Reshuffle/Edit/Export above the fold (above).
- **Studio hero recent with content:** yes (above).
- **Modes direct rows:** yes, and they apply (above).
- **Mix off state:** yes (above).
- **Song sheet drag handles, no Full/Region UI:** sheet shows
  waveform with two teal drag handles, START 0:05.0 / length
  0:15.0 / END 0:20.0, ±0.1s steppers (hold = 1s), "Drag the
  start and end handles" hint, Preview, "Use this part", song
  library (04b). No "Full" or "Region" text anywhere in the sheet
  or the launch sheet. Drag probe: dragging the start handle
  moved Start 0:05.0 → 0:08.5 (04c). 0.1s precision readout works.
- **Export populated controls:** still not reachable on web —
  gate screen only, but improved: populated header "Neon Nights —
  QA Cut · 7 cuts · 0:14", plain copy ("Making the finished video
  needs the full MVMT app. Your project and cut are saved on this
  phone."), Back to Editor (13). Quality/file-size/Auto EQ
  controls remain device-only to verify.

## Scores (populated, web shell; /10, pass-1 in parens)

| Screen | Score | Notes |
|---|---|---|
| Launch → fresh Record + song sheet | 7 (6) | Song library populated; no Full/Region UI (01) |
| Studio home | 7 (5) | Hero is the real recent cut; thumbnail placeholder (02) |
| Projects | 7 (7) | Two populated cards, stage + duration correct (03) |
| Settings | 8 (8) | Clean (16) |
| Record (populated) + song sheet | 9 (8) | Drag handles + 0.1s readouts, drag verified (04, 04b, 04c) |
| Editor Shuffle landing | 8 (6) | All primary actions above fold; duplicate guidance gone (05) |
| Editor Edit, tabs closed | 7 (7) | Selected-cut card clipped by tab row at rest (06) |
| Tab: Shuffle | 8 (8) | Fits panel (07) |
| Tab: Modes | 8 (5) | Direct rows, apply works; Stutter description truncates (08) |
| Tab: Look | 7 (8) | Watermark row now below panel fold, needs scroll (09) |
| Tab: Lyrics | 7 (7) | Lines/toggle/Detect paint; duplicate "4 lines" header (10) |
| Tab: Frame | 8 (8) | Aspect row, person size, guides + overlay (11) |
| Tab: Scene | 7 (8) | Locations grid paints; "None" tile below panel fold (12) |
| Export | 4* (4*) | *Web gate before populated controls; copy improved (13) |
| Mix & Master | 7 (5) | Off state reads intentional, disabled CTA honest (14) |

Overall populated shell: **≈7.4/10** (pass 1: ≈6.8). No P0 found.

## P1 remaining

1. **Lyric overlay does not paint over the preview in the web
   shell.** The lyric element exists with an on-screen box
   (y≈418 landing, y≈273 panel-open) but `elementFromPoint` at its
   centre returns the "Native engine not in this build"
   placeholder card — the lyric is underneath it and invisible in
   every editor screenshot (05–12), where pass 1 at least showed
   it clipped. If the same z-order applies on device whenever the
   native preview is unavailable/preparing, lyric editing is
   blind exactly when it matters. Verify on device; the panel no
   longer overlaps the preview either way.
2. **Thumbnails still never paint (web)** — hero, Projects,
   timeline cuts all placeholders despite seeded take URIs.
   Unchanged from pass 1; device confirmation needed. If it
   reproduces there, every populated surface loses its media
   identity.
3. **Export populated controls still unverifiable off-device.**
   The gate is honest and the header is populated, but quality
   tier, target size, Auto EQ, watermark and the render flow have
   had no populated pass in either run. Device check required
   before calling Export verified.

## P2

- Look "Watermark" and Scene "None" start below the panel fold
  (scrollable, but pass 1 fit Watermark without scrolling — the
  new Look description copy pushed it down).
- Lyrics panel shows "4 lines" twice stacked (panel header +
  LyricsPanel header, 10).
- Modes: Stutter row description truncates ("The first 0.3
  seconds plays three times, then it co…", 08).
- Tabs-closed Edit: selected-cut card ("Cut 1 · Take 2") is
  clipped by the tab row at rest (06).
- Mix & Master off state still has a ~15%-of-screen empty gap
  above the footer reason line (14) — reads as spacing now, not
  breakage.
- Scene tab is the sixth tab in the row; discoverability
  unchanged (fade hint present).

## Blockers / not verified

- Export populated controls, native preview (incl. lyric overlay
  paint over real video), mask/Scene compositing, Mix & Master
  analysis, lyric detection: native-gated on web — device build
  required.
- Import flow (Photos/Files picker) not exercised; populated
  state was seeded, per task allowance. Record capture used the
  fake camera stream only.
