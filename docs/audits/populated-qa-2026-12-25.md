# Populated-state QA — wave E (2026-12-25)

Snapshot: HEAD `7474087` ("Fix editor bottom tabs never opening…"),
clean tree at 2026-12-25T18:58Z. Concurrent waves edited the repo
during the run (38 dirty files by 19:07Z, HEAD unchanged); all renders
below are from the 18:58 snapshot copied to scratch, not the live tree.

## Method

- Fresh `src/` rsynced into `~/workspace/mvmt-progress/.scratch/app`
  (new inodes — hardlinks broken; repo source never edited), all 82
  asset `.mp4`s replaced with a 1.5 KB stub, `app.json` platforms
  `["ios","web"]` in scratch only, `expo export --platform web`
  (exit 0, 78 MB dist, poster JPEGs full-size).
- Populated state via scratch-only seed injection in scratch
  `src/lib/persistence.ts`: `loadProjects()` returns a sanitized seed
  (save is a no-op in scratch). Seed: active project "Neon Nights —
  QA Cut" — song `neon-nights-demo.mp3` (30 s, region 0:05+0:15),
  3 takes (15 s each, take 1 with a poster background), 7-segment EDL
  with cross-dissolve transitions, 4 lyric lines, Vivid look,
  watermark on — plus a second project and a song-library entry.
  Generated song/take media served over HTTP on 127.0.0.1:8941.
- Playwright (playwright-core, fake camera/mic), viewport 402×874,
  deviceScaleFactor 2, one browser session, two harness passes
  (38 screenshots). Screenshots:
  `~/workspace/mvmt-progress/populated-2026-12-25/` (+
  `contact-sheet.png`, `harness-log.json`, `harness2-log.json`).
- **Zero console errors and zero page errors on every screen.**

Web limits (not scored as product bugs): native composition preview,
export render, Mix & Master analysis and Whisper are unavailable in
the web shell and show their "not in this build" states. Device
testing remains the verdict for preview/export parity.

## Headline: bottom tabs FIXED and verified populated

All six Edit bottom tabs open on tap, panel body paints at explicit
height above the tab row, marker content asserted visible with
bounding boxes fully inside 402×874:

| Tab | Markers asserted on-screen (box y) | Shot |
|---|---|---|
| Shuffle | "Try another shuffle" y≈482, "Cut pace" y≈559 | 08 |
| Modes | "Choose a pattern…" dropdown y≈466; dropdown lists Fast Cuts / Fast–Slow–Fast / Repeat / Stutter; applying Fast Cuts re-cut 7→28 cuts | 09, 19, 19b |
| Look | "Vivid" y≈466, "All takes" y≈697, "Watermark" y≈753 | 10 |
| Lyrics | "4 lines" y≈466, lyric line rows + Add line / Fine offset after panel scroll | 11, 11-scrolled |
| Frame | "Person size" y≈540, "Background" y≈614, "Guides" y≈708; guides/safe-zone overlay paints on preview | 12 |
| Scene | "All takes" y≈539, "Locations" y≈586, "None" tile y≈765; location grid paints real poster/location art after scroll | 13, 13-scrolled |

Re-tapping the open tab closes the panel (13b). Cut selection works
(07b: selected-cut panel with take chips, speed, transition row).
Reshuffle works (7 cuts/0:14 → 6 cuts/0:15, 05b). Transition
inspector opens from a timeline marker with the full catalog (20).

## Scores (populated, web shell; /10)

| Screen | Score | Notes |
|---|---|---|
| Launch → fresh Record + song sheet | 6 | Intended fresh-project camera; song library populated in sheet (16) |
| Studio home (after back) | 5 | RECENT hero is the empty "Untitled project", real project buried (17) |
| Projects | 7 | Two populated cards, stage + duration correct; thumbnails are placeholders (02) |
| Settings | 8 | Clean; More-settings expansion paints export/preview/diagnostics (03, 18) |
| Record (populated) | 8 | Clean camera, takes pill "3", song icon lit, teal record (04); song sheet region 0:05–0:20 correct (04b); takes rail opens (22) |
| Editor Takes face | 7 | 3 take chips + Reshuffle; thumbnails placeholder (06) |
| Editor Shuffle landing | 6 | Timeline + transitions paint; primary actions below the fold (05) |
| Editor Edit, tabs closed | 7 | Timeline, transport, tab row all on-screen (07) |
| Tab: Shuffle | 8 | Complete, fits panel (08) |
| Tab: Modes | 5 | Works, but 42%-height panel is ~80% empty; patterns hidden in a dropdown (09) |
| Tab: Look | 8 | Preset, Adjust, per-take scope, Watermark all fit (10) |
| Tab: Lyrics | 7 | Lines, shift, fine offset, tap-to-sync; top row clips under preview when scrolled (11) |
| Tab: Frame | 8 | Aspect row, person size, background fit, guides toggle + overlay (12) |
| Tab: Scene | 8 | Scope, Locations grid with real art, disclosure sections (13) |
| Transition inspector | 8 | Catalog grid paints, grouped, selected state clear (20) |
| Export | 4* | *Web gate: "Export isn't available in this build" before any populated controls — unverifiable here, device check needed (14) |
| Mix & Master | 5 | Waveform + song paint; off state is mostly empty, "Use in Project" looks enabled while off (15); on → native-unavailable copy (21) |

Overall populated shell: **≈6.8/10**. No P0 found.

## P1

1. **Open tab panel overlaps the preview instead of shrinking it.**
   The panel covers the preview's bottom edge: the lyric overlay's
   second line ("…light") is clipped in every tab-open shot
   (08–13), transport/timeline are covered, and when the Lyrics
   panel is scrolled its top row slides *under* the preview and is
   half-clipped (11-scrolled). `previewShrink` target is pinned to 1
   ("fixed bottom panel: scroll makes room") but the preview does
   not actually make room. Verify on device; if it reproduces, the
   panel-open state hides exactly the lyric/watermark zone the user
   is editing.
2. **Shuffle landing primary actions below the fold.** At 402×874
   the Reshuffle pill is a sliver at the bottom edge (05); Export
   requires scrolling. The landing's one job (reshuffle / export)
   should be reachable without scroll — preview height or caption
   stack needs ~80 pt back.
3. **Studio RECENT hero shows the fresh empty project.** Cold launch
   creates a new project (by design), but backing out lands on a
   hero reading "RECENT / Untitled project" with a placeholder
   (17); the actual recent cut is only in Projects. Hero should
   show the most recent project *with content*.
4. **Take thumbnails never paint (web).** Projects cards, Takes
   chips and the record rail all show placeholders despite seeded
   take URIs (02, 06, 22). Likely the web thumbnail path; confirm
   on device — if it reproduces there, every populated surface
   loses its media identity.
5. **Modes panel is mostly empty.** A 42%-of-screen panel holding
   one dropdown + one caption (09). Either shrink the panel for
   Modes or surface the four patterns as tappable rows like other
   tabs' content.
6. **Mix & Master off state reads as broken/empty.** ~55% of the
   screen is blank and "Use in Project" is rendered in enabled
   teal while the feature is off and nothing is analyzed (15).

## P2

- Duplicate guidance on Shuffle landing: "Tap a cut to select it…"
  and "Tap a cut to switch its take" stacked (05).
- Takes face: centre play button overlaps the native-unavailable
  copy (06; web-only text, but the overlap geometry is real).
- Scene tab starts off-screen in the horizontally scrolling tab
  row (fade hint present); sixth tab discoverability.
- Settings diagnostics copy is engineer jargon ("frame time not in
  this build · mask cache unknown", 18).
- Web only: `aria-selected` is not emitted for editor tabs
  (accessibilityState maps differently in RN Web); visual selected
  state + underline are correct.

## Blockers / not verified

- Export populated controls, native preview, mask/Scene compositing,
  Mix & Master analysis, lyric detection: native-gated on web —
  device build required.
- Import flow (Photos/Files picker) not exercised; populated state
  was seeded, per task allowance. Record capture itself used the
  fake camera stream only.
