# MVMT Studio — Dark Editor Redesign Ledger

Companion to `docs/REDESIGN-DARK-EDITOR.md` (the spec). This file is the
running record: what is done, what is defective, and how it was verified.
Update it in the same change that touches a screen — never from memory later.

**Started:** 2026-12-24 · **References:** `~/workspace/mvmt-redesign-dark-v2/01..10-*.webp`

> **Limitation (read first):** there is **no iOS simulator on this Linux
> machine**, and no Mac. Visual QA here is therefore only:
> 1. a **reference-vs-code audit** — spec checklist (§6 of the spec) checked
>    against the reference image and the code, and
> 2. **Jaizon's on-device test** on his iPhone.
>
> A screen is never "visually verified" by an agent. The strongest agent-side
> status is `audit-passed`; `device-verified` requires Jaizon to have seen
> and accepted it on the phone. Typecheck/lint passing says nothing about
> how it looks.

---

## Status vocabulary

| Status | Meaning |
|---|---|
| `not-started` | Spec written, code untouched. |
| `in-progress` | Being reskinned; do not judge yet. |
| `audit-passed` | Reference-vs-code audit (§6 checklist) done by agent; awaiting device. |
| `device-verified` | Jaizon saw it on his iPhone and accepted it. Only he grants this. |
| `blocked` | Cannot proceed; blocker named in Defects. |
| `rejected` | Jaizon saw it and rejected it; note why, return to `in-progress`. |

## Screen ledger

| # | Reference | Route / surface | Status | Defects (open) | Verification |
|---|---|---|---|---|---|
| — | Tokens (§1) | `src/theme.ts` | `not-started` | — | grep old hex = 0; tsc |
| — | Shared components (§3) | `src/components/**`, tab/nav layouts | `not-started` | — | audit vs §3; tsc; lint |
| 01 | `01-studio-home.webp` | `src/app/(tabs)/index.tsx` | `not-started` | Mockup gear icon must be omitted (spec §0.7) | audit vs 01; device |
| 02 | `02-projects.webp` | `src/app/(tabs)/projects.tsx` | `not-started` | Search icon only if search exists | audit vs 02; device |
| 03 | `03-song-picker.webp` | `TrackSheet` / `AudioRegionPicker` | `not-started` | Library/Recent/Import tabs only if real | audit vs 03; device |
| 04 | `04-record.webp` | `src/app/project/record.tsx` | `not-started` | — | audit vs 04; device (camera!) |
| 05 | `05-takes.webp` | `src/app/project/editor.tsx` (takes state) + record takes rail | `not-started` | — | audit vs 05; device |
| 06 | `06-shuffle.webp` | `src/app/project/editor.tsx` (shuffle state) | `not-started` | — | audit vs 06; device |
| 07 | `07-edit.webp` | `src/app/project/editor.tsx` (edit state) | `not-started` | Mockup preview aspect is wrong; keep project aspect | audit vs 07; device |
| 08 | `08-mix-master.webp` | `src/app/project/mix-master.tsx` | `not-started` | A/B segmented only if existing; primary label black-vs-white call (spec §3.4) | audit vs 08; device |
| 09 | `09-export.webp` | `src/app/project/export.tsx` | `not-started` | Preset/toggle wording = real features only | audit vs 09; device |
| 10 | `10-settings.webp` | `src/app/(tabs)/settings.tsx` | `not-started` | Mockup tab bar wrong (Projects/Settings/Export) — real tabs Studio/Projects/Settings; no Watermark row unless real | audit vs 10; device |
| — | Sheets/panels | LookPanel, LyricsPanel, Sheet, etc. | `not-started` | Extra Styles removed 2026-12-24: no entry point may remain | audit vs §1/§3; device |

## Defect log

One row per defect. Severity: `blocker` (broken/unusable) · `major` (visibly
off-spec) · `minor` (polish). Close by filling Fixed + Verified; never delete rows.

| ID | Screen | Severity | Defect | Found by / date | Fixed (commit/change) | Verified |
|---|---|---|---|---|---|---|
| D-001 | 10 Settings | major | Reference mockup itself has wrong tab bar + invented Watermark toggle — implement spec §10, not the picture | Architect audit, 2026-12-24 | — (pre-empted in spec) | — |
| D-002 | 01 Studio | minor | Reference has duplicate Settings entry (gear + tab) — omit gear | Architect audit, 2026-12-24 | — (pre-empted in spec) | — |
| D-003 | 07/09 | minor | Reference preview aspect ≠ 9:16 project aspect — letterbox, never crop | Architect audit, 2026-12-24 | — (pre-empted in spec) | — |

## Verification record

Record each check actually run, with date and result. "Should pass" is not a result.

| Date | Check | Scope | Result |
|---|---|---|---|
| 2026-12-24 | Reference review | All 10 mockups + Lightroom/Quik style refs viewed; `src/theme.ts` + `DESIGN_SYSTEM.md` headings read | Spec + this ledger written; no code changed |
| | `npx tsc --noEmit` | whole repo | _pending implementation_ |
| | Lint (`npx expo lint`) | whole repo | _pending implementation_ |
| | Old-identity grep `C9F36B\|F4F1E9\|101114\|iridescent` in `src/` | whole repo | _must be 0 hits_ |
| | Teal audit (spec §1.2): every `#00C2D1`/`accent` use is selection/timeline/primary/record | per screen | _pending_ |
| | ≤5 groups + one primary action per screen (spec §2) | per screen | _pending_ |
| | Behaviour regression: record → takes → shuffle → edit → mix → export, settings toggles | device | _Jaizon only_ |
| | Device visual acceptance | per screen | _Jaizon only — grants `device-verified`_ |

## Sign-off gate

Redesign is done when **all** of these hold:

- [ ] Every screen row above is `device-verified` (not merely `audit-passed`).
- [ ] Defect log has no open `blocker`/`major` rows.
- [ ] Verification record shows tsc + lint clean and old-identity grep = 0,
      with dates and actual output summary.
- [ ] No mockup-only/dead controls shipped; no Extra Styles entry point remains.
- [ ] Shuffle timing, sync, preview/export parity untouched (diff review).

## Change log

| Date | Change |
|---|---|
| 2026-12-24 | Ledger created as skeleton alongside `REDESIGN-DARK-EDITOR.md`. All screens `not-started`; no code changed by the architect pass. |

---

## Preview quality / fps (2026-12-24)

Jaizon: preview looked worse / less smooth than the export.

### Findings (preview vs export)

- **Frame rate was the gap.** Editor/record preview requests inherit
  the EDL's 30fps grid (`edlToCompositeRequest` defaults `frameRate`
  to `edl.fps` = `DEFAULT_FPS` 30, `src/lib/edl.ts`), while
  High/TikTok exports render the same composition at 60fps
  (`src/app/project/export.tsx`). The native builder renders exactly
  `request.frameRate` (`videoComposition.frameDuration = 1/frameRate`
  in `MvmtCompositorModule.swift`); an earlier native 60fps floor was
  reverted with the Edit-screen crash fix, though the JS module doc
  still claimed it existed (corrected). So 60fps-shot takes were
  sampled at half cadence in preview only. The export screen's stage
  preview already shared the 60fps export request for High/TikTok.
- **No preview downscale existed.** `videoComposition.renderSize` is
  the full request canvas, and the editor preview canvas follows the
  takes (`edlWithTakeCanvas`) — up to 2160×3840 for 4K takes — while
  the on-screen preview frame is ≤ ~326pt wide (≈978 physical px at
  3x). Realtime 4K compositing (plus the custom Look/ExtraStyles
  compositor, 32BGRA) only buys dropped frames at that display size.
- **No quality/bitrate knob applies to preview**: it plays the
  composition directly (no encode); export bitrate/codec fields are
  render-only transcode settings. Pixel format (BGRA in the custom
  compositor) is shared with the graded export transcode.
- `AVPlayerLayer.contentsScale` was never set (1x default) on a 3x
  display.

### Changes (preview config only)

- `src/components/NativePreview.tsx`: new `previewRenderRequest()`
  applied to every `createPreview` call — floors preview `frameRate`
  at 60 and caps the preview canvas at 1080×1920 (aspect preserved,
  even dimensions; at/below-cap canvases untouched, so 1080p projects
  preview full-resolution as before). No call sites, EDL, sync or
  shuffle code touched: clip start/duration seconds are unchanged and
  30-grid cut boundaries land exactly on the 60 grid.
- `modules/mvmt-compositor/ios/MvmtCompositorModule.swift`
  (`MvmtPreviewView` init): `playerLayer.contentsScale =
  UIScreen.main.scale`. Display-only.
- `modules/mvmt-compositor/src/index.ts`: corrected the stale
  `frameRate` doc (no native 60fps floor).

### Parity / perf tradeoff

Same composition builder, grade, framing, audio and timing in preview
and export; only preview sampling cadence (30→60, matching
High/TikTok) and, for >1080p canvases, preview render size change.
1080×1920 is still above the editor preview's physical pixels, so no
visible sharpness is traded; the cap is what makes sustained 60fps
realtime compositing realistic for 4K takes with a Look/scene active.
Balanced/Small exports remain 30fps files — their stage preview now
plays smoother than the file, never worse. Export renders never pass
through `previewRenderRequest`, so exported canvas/fps are unchanged.
No AVPlayer preroll, no `AVVideoExpectedSourceFrameRateKey`.

Verified: `npx tsc --noEmit` clean (2026-12-24). Swift change is
one line, syntax-sanity only (no Mac build here). Needs Jaizon's
on-device verdict: editor preview smoothness with a 60fps take (and
with a Look active on a 4K project).

---

## UX Audit (2026-12-24)

Scope: refs 01/04/06/07/09 viewed; `REDESIGN-DARK-EDITOR.md`; flow
Record → Takes → Shuffle → Edit → Export in `src/app/project/*` +
`src/app/(tabs)/*` (+ TrackSheet/LyricsPanel where they sit in-flow).
Docs only, no code edits by this audit. Line numbers are as-read and
will drift — the tree was being edited in parallel during the audit
(see UX-01). Severity: **P0** dead end / removed-feature leak ·
**P1** flow or bloat that breaks the ≤5-groups / one-primary rule ·
**P2** confusion / discoverability · **P3** polish. Group counts use
spec §2 (nav=1, media=1, panel=1, primary=1, tab bar=1); control
counts are called out separately where a "group" hides many controls.

### What already works (keep)

- Happy path is short: cold launch → Record (song sheet auto-opens if
  no track) → Next → Shuffle landing auto-shuffles/auto-plays →
  Export. Zero required taps to first cut; single-take passthrough
  never dead-ends; Reshuffle is one tap and magic (no scores/chips).
- Every locked/empty state (no takes, no cut, no engine, broken cut,
  preview error, export error/cancel) has a labelled recovery action.
  No true dead end in the main flow except UX-02.
- Later steps are genuinely unreachable pre-take (Record Next gated,
  Export disabled without a cut) without hiding the destination.
- Take rename/delete, once found, are visible labelled buttons in the
  preview card — not long-press (contrast UX-09).

### P0 — dead ends / removed feature

- **UX-01 Extra Styles entry points (regular Lyrics only).** At audit
  start there were three live entries: Editor "Extra Styles"
  collapsible → `router.push('/project/extra-styles')`, Export
  "Extra Style" row → same route, and the route registered in
  `src/app/_layout.tsx`, plus scene wiring in editor/export. By
  re-read before appending, a parallel change had removed all three
  and deleted `project/extra-styles.tsx`; final grep of
  `src/app`+`src/components`+`src/store` for `Extra Styles|extra-styles`
  returns only the legacy-strip comment in `StudioContext.tsx`.
  Fix/verify: keep it that way — acceptance grep must stay 0 in
  `src/app`/`src/components`; confirm no stored Extra Style silently
  re-renders in preview/export for old projects (strip on load, don't
  just hide the door); Lyrics tab is the only lyric-styling entry.
- **UX-02 Permission-denied Record is a dead end.** `record.tsx`
  permission gate: one "Allow access" button re-requests; after an iOS
  denial that no-ops, and there is no Open Settings link and no back
  affordance (cold launch lands here). Fix: if `canAskAgain` is false,
  button becomes "Open Settings" (`Linking.openSettings()`), plus a
  quiet "Back to projects" text button.

### P1 — flow / bloat (>5 groups or >1 primary)

- **UX-03 Record: ~10 simultaneous controls.** Top bar 4 icon buttons
  (settings gear, song, flash, flip) + import/rail tab + zoom pill +
  timer pill + bottom back/record/next. Ref 04 has 3 top icons, zoom
  pill, 3 bottom = 7, no gear, no rail tab. Fix: drop the settings
  gear (duplicate of Settings tab, exits the flow mid-shoot — spec
  §0.7 logic); fold import into the rail tab label state (UX-12);
  keep zoom+timer as the sanctioned collapsible pills. Target ≤7
  controls, camera still clean (no song name — correct as-is).
- **UX-04 Shuffle landing has no timeline/takes (ref 06 does).**
  Landing = preview + transport + Reshuffle + Edit/Export; per-cut
  take-switching (spec §06, Triller-style) requires Edit → tap cut →
  chip row = 3 taps and a mode change for the core "fix that one cut"
  job. Fix: add the read-mostly timeline strip to the landing (tap
  cut = select + take chips inline, as in Edit), or explicitly
  accept Edit-only switching and amend spec §06. Don't leave spec
  and code disagreeing.
- **UX-05 Edit screen is 6+ groups and scrolls.** Header (back,
  undo, redo, export) + preview + transport + timeline + selected-cut
  panel (when tapped) + tab panel + Project collapsible. Selecting a
  cut inserts a large panel that pushes the tool tabs below the fold,
  so Speed/Transition and Look/Lyrics can't be reached without
  scrolling past it. Fix: selected-cut controls replace the tab panel
  content (same panel slot) or become a tab; Project (watermark +
  rename) moves out of the scroll tail — watermark to Export, rename
  to Projects long-press/header (UX-09). Cap: header/preview/
  timeline/panel = 4.
- **UX-06 Export panel: 5 option blocks + caption + pinned primary.**
  Quality chips, File-size chips, Auto volume, Auto EQ, Mix & Master
  row, then a dense one-line caption (canvas·fps·portrait·song-only·
  quality·estimate). Ref 09 = presets + 2 toggles + Export. Fix:
  Quality+File-size collapse to one control (UX-15); audio rows
  collapse per UX-16; caption splits to the two material badges on
  the preview per spec §09. Primary stays pinned — good.
- **UX-07 Lyrics tab is a second app inside Edit.** Lines/Style
  segmented inside the Lyrics tab inside the Edit tab row = 3 levels
  of tabs; Lines alone stacks list + Add/Shift-all + Fine-offset
  slider + Tap-to-sync; Style stacks search + Font/Text/Animation
  accordions (50 fonts/50 animations). Necessary depth, but presented
  all-at-once in the page scroll. Fix: Lyrics opens as a sheet/panel
  takeover (preview stays), defaulting to Lines; Style groups stay
  accordion (already one-open — good); move Shift-all/Fine-offset/
  Tap-to-sync behind one "Timing" disclosure. Regular Lyrics only —
  no Extra Styles door from here (UX-01).
- **UX-08 Studio home duplicates Projects.** Wordmark+gear, hero,
  New Video, then "Recent" list (up to 5 rows + See all) + tab bar =
  6 groups; ref 01 is 4 and half-empty on purpose. Fix: drop gear
  (spec §0.7, still present in code), drop Recent list (Projects tab
  is one tap and shows the same grid); keep hero + New Video +
  negative space. Also hero play glyph promises playback but tap
  opens Record — swap play circle for "Continue" affordance or make
  tap actually preview (UX-19).

### P2 — confusion / discoverability / unnecessary taps

- **UX-09 Project rename/delete are long-press-only and undiscoverable.**
  Projects grid: tap opens, long-press → Alert menu (Rename/Delete).
  No visible hint, no `accessibilityHint`/`accessibilityActions`
  anywhere in `src/app`/`src/components` (grep = 0), so VoiceOver
  users get no path at all. Studio Recent rows have no rename/delete
  at all. Fix: visible `…` button on each cell (or context menu via
  long-press + `accessibilityActions` Rename/Delete + hint "Long
  press for rename and delete"); same actions on Recent rows if they
  survive UX-08. Keep destructive confirm (present — good).
- **UX-10 Take rename/delete/sync are 3 taps deep.** Rail tab →
  tile → preview card → Rename/Delete/Sync steppers. Fine once known,
  invisible before: collapsed rail shows only film icon + count.
  Fix: long-press a rail tile = same preview card (shortcut, not
  replacement); first-run one-time hint on the rail tab ("Tap a take
  to preview, rename or delete"); keep card buttons labelled.
- **UX-11 Record Next/Back are unlabelled and Next looks enabled with
  0 takes.** Arrow-circle right, chevron left, no text; Next tap with
  no takes only flashes "Record a take first". Fix: dim Next until
  ≥1 take (still tappable for the notice, or disabled + caption);
  label the pair on first run or use "Editor"/"Projects" text under
  icons. Back destination is ambiguous (tabs vs Projects).
- **UX-12 Import affordance reads "+ Video".** Zero-takes rail tab
  says `+ Video`; in-rail cell says "Add video". Neither says
  Photos/Files, and the source choice is another Alert tap. Fix:
  label "Add video" in both states; keep source Alert (native,
  fine) but title it "Add a video from…".
- **UX-13 Zoom is 2 taps; ref 04 is a direct 0.5/1x/2 pill.** Current:
  tap current-zoom pill → options appear → tap value (auto-closes).
  Timer pill likewise hides state: timer/count-in set ≠ off shows no
  badge on the collapsed icon, so a forgotten 10s timer surprises.
  Fix: direct zoom pill per ref (pinch already exists); timer pill
  gets a teal dot / `3s` badge when armed. Timer icon-only label
  itself is correct per spec.
- **UX-14 Edit tabs toggle closed and start all-closed.** Tab row
  (Shuffle/Edit Modes/Look/Lyrics) behaves like an accordion:
  tapping the open tab closes it, none open on entry — reads as
  broken tabs vs ref 07 (Look open). Shuffle tab also duplicates the
  landing's Reshuffle ("Try another shuffle") and is the only home
  of Cut pace, so pace is 3 taps from the landing (Edit → Shuffle
  tab → segmented) and applies to "next shuffle" only. Fix: tabs
  always have one open (default Look or last-used); move Cut pace
  onto the Shuffle landing under Reshuffle; delete Shuffle tab or
  keep it as pace-only. Rename "Edit Modes" tab vs "Edit" mode —
  same word, two meanings; "Patterns" fits the content.
- **UX-15 Dropdowns where chips belong (extra tap + hidden options).**
  Selected-cut Speed, Transition kind, Transition length, and Edit
  Modes pattern are all `DropdownPicker` (tap → sheet → tap).
  Ref 07/Quik pattern is chip rows; speed has 5 values, transition
  3+3. Fix: chip rows for Speed/Transition/length; pattern picker
  can stay a list (descriptions help) but show modes as tappable
  rows directly in the tab, not behind a placeholder dropdown.
  Also "Drag the ends of a cut to trim it" hint sits at the bottom
  of the selected panel, after the controls it explains — move to
  timeline caption, shown until first trim.
- **UX-16 Overlapping audio controls on Export.** Auto volume +
  Auto EQ toggles + Mix & Master row, but Mix & Master ON replaces
  Auto EQ — nothing on Export says so, and Auto EQ toggle stays
  live-looking. Fix: when Mix is on, Auto EQ row shows "Replaced by
  Mix & Master" and disables; or fold all three into one "Audio"
  row → sheet. Same class in Settings: Video quality + Frame rate
  + Capture quality are three overlapping capture controls with no
  stated precedence (native vs fallback path) — collapse to Capture
  quality, or label the others "fallback recorder".
- **UX-17 Song sheet: confirm tap that does nothing.** Region edits
  store live, yet sheet demands "Use this part" to close; library
  rows below add scroll + per-row trash with no confirm (one
  mis-tap deletes saved lyrics). Fix: label the button "Done"
  (spec §03) or auto-close on pick; trash gets confirm/undo.
  Change-track is a text button — good; no song name on camera is
  correct, but sheet title could carry current region length.
- **UX-18 Projects has no New Video when non-empty.** Empty state
  has "New Project"; populated grid has no create affordance —
  must tab to Studio. Fix: `+` in Projects header (one tap, matches
  grid mental model) or accept Studio-only and note it. Header
  currently title-only (no search — correct, don't add mockup prop).

### P3 — polish

- **UX-19 Icon-only exits repeat.** Export share glyph in Edit
  header + labelled Export on landing + Export primary on Export
  screen: three "export" affordances, first is icon-only teal.
  Acceptable if consistent; label Edit-header glyph or drop it
  (landing Export is one back-tap). Completion card: Save + Share +
  Back to Editor + Done = 4 exits; Done (`dismissAll`) vs Back
  distinction is unclear — keep Save (primary) + Share, one text
  exit. "Saved to Photos" disabled-primary state is good.
- **UX-20 Captions explain instead of labels doing the work.**
  Export quality caption, Lyrics Whisper paragraph, Settings hints,
  selected-cut speed/transition captions: accurate but dense;
  spec wants negative space. Trim to one short line each; move
  first-run explanations to first-run only.
- **UX-21 Settings length vs ref 10.** 5 groups (Camera, Recording
  defaults, Sync, Export, About) + brand footer, long scroll; ref
  is half-empty. Content is all real settings (no mockup Watermark
  — correct; watermark lives in Edit/Project, see UX-05). Fix is
  UX-16 collapse + drop About paragraph/footer logo; audio-offset
  stepper (±10ms taps, no reset) gets a Reset when ≠0.
- **UX-22 Naming consistency.** "Next" (Record) → "Shuffle" landing
  → "Edit" → "Export"; button says Reshuffle even for first manual
  shuffle in Edit tab ("Shuffle my cut" there — good). "Cut pace"
  vs shuffleFrequency; "Auto volume" vs spec/ref "Auto Volume"
  wording is a mockup prop — keep real name, sentence-case
  everywhere. Take numbering reverses list order (`takeIndexById`)
  while rail shows seq — verify numbers match between rail, chips,
  and "Cut N · Take M" on device.

### Tap-count summary (happy path, as-read)

| Journey | Taps | Note |
|---|---|---|
| Cold launch → recording (track set) | 1 | Record button; camera auto-opens |
| Cold launch → first cut | 2 | Record…stop, Next; shuffle auto-runs |
| Reshuffle | 1 | Landing primary |
| Fix one cut's take | 3 | Edit → cut → take chip (UX-04) |
| Change cut pace + reshuffle | 4 | Edit → Shuffle tab → pace → shuffle (UX-14) |
| Lyrics detect (from landing) | 3 | Edit → Lyrics tab → Detect |
| Rename project | long-press + 2 | Undiscoverable (UX-09) |
| Rename/delete take | 3–4 | Rail → tile → card → action (UX-10) |
| Export (defaults) | 2 | Export → Export; Save/Share after |

## Components — timeline strip + sliders + bottom panel/tabs (specialist audit, 2026-12-24)

Scope: refs `06-shuffle.webp`, `07-edit.webp`, `08-mix-master.webp` vs
`src/components/TimelineStrip.tsx`, `CollapsibleSection.tsx`,
`SegmentedControl.tsx`, `Sheet.tsx`, `src/components/ui/*`, plus the slider
call sites (`LookPanel`, `LyricsPanel`, `mix-master.tsx`) and the panel
containers in `editor.tsx` / `mix-master.tsx` that host them. Read-only
code audit; no simulator — device check still required. Severity:
P0 blocker · P1 major (visibly off-spec) · P2 minor · P3 polish.

### Passing

- **Teal selection (core):** selected cut = 2pt `colors.accent` outline
  (`TimelineStrip.segmentSelected`), teal trim grips, teal take-chip outline
  in editor, teal switch-ON, teal Sheet "Done". Accent is `#00C2D1`.
- **Sliders:** all 7 `@react-native-community/slider` instances (LookPanel ×1,
  LyricsPanel ×5, Mix ×1) set `minimumTrackTintColor=accent`,
  `thumbTintColor=label` (white thumb, never teal) — matches 07/08.
- **Tab underline white:** both tab rows (editor `tabUnderlineActive`,
  `SegmentedControl.underline`) are white 2pt on a hairline, selected label
  white/600, unselected gray — not teal. Correct per spec §3.2.
- **Hairline token:** `separator`/`hairline` = `rgba(255,255,255,0.08)`,
  used with `StyleSheet.hairlineWidth` in SegmentedControl, Sheet top,
  CollapsibleSection, ui cards.
- **Panel fill/radius (editor):** `bottomPanel` = `#1C1C1E`, top corners
  20, bottom 0, side-bleed — matches 07. Reshuffle = centred teal pill,
  white label (06). Playhead white 2pt (07; 06 shows teal+notch, spec
  §3.5 says white — keep white).

### Findings

| ID | Sev | Finding |
|---|---|---|
| C-01 | P1 | **Panel is not a bottom panel.** Editor `bottomPanel` sits inside the page `ScrollView` (editor.tsx:1414) with `paddingBottom: spacing.lg` and no safe-area inset — it scrolls away and can sit under the home indicator; 07/08 panel is pinned to the bottom edge, media dominant above. Mix is further off: stacked inset cards (`borderRadius: radius.sheet` on **all** corners, `marginHorizontal` via scroll padding) in a ScrollView, not one bleed-to-edge panel with top-corners-only radius (08). |
| C-02 | P1 | **Radius drift.** `theme.radius.sheet = 24` vs spec 20; editor hardcodes 20 (correct), Sheet/Mix/Export use the 24 token — same surface, two radii. `PrimaryButton` is a full pill (52pt) for every primary; spec §3.4: radius `lg` 16 / height 56, pill only for Reshuffle (06 pill vs 08 rounded-rect "Use in Project"). |
| C-03 | P1 | **SegmentedControl is now a tab row but still used as a value picker** — Cut pace (editor), Lyric Background, Lyric Position get a white underline instead of the teal selected segment/chip of §3.4 / ref 08 A/B. Also nests a second tab row (Lyrics Lines/Style) inside the editor Lyrics tab. Rename/split: TabRow vs segmented/chips. |
| C-04 | P1 | **Timeline chrome vs 06/07.** Strip is wrapped in a card (`colors.card`, **1pt** border — not hairline — radius `md`, vertical padding) with header row (title + total) and a hint line; refs show thumbs butted directly on black with only end time captions. Per-cut label chip + speed badge (teal fill — extra teal competing with selection/primary, §1.2) + transition badge on every cut is clutter the refs don't have. Segment radius 4 (spec `sm` 8). |
| C-05 | P2 | **Tab underline width** is fixed (SegmentedControl `left/right: 16`; editor `width: '80%'`), not label width (§3.2) — with 2 options the underline spans most of the panel. Tab label 15pt/500 unselected vs 07 ≈17pt, 400 unselected. Touch height: segment `minHeight: 40`, editor tab ≈42 — under the 44pt floor (§1.5). |
| C-06 | P2 | **Slider track/labels.** Unfilled track = `elevated #2C2C2E` on panel `#1C1C1E` (near-invisible) vs spec `track rgba(255,255,255,0.18)` (token missing from theme); 07/08 remainder track is clearly visible gray. No thickness control is set, so "thin 3–4pt" rests on the native default — unverified on device. Labels `subhead` 15 vs spec `body` 17; Lyrics values `caption`. Bipolar sliders (warmth-type, fine offset, vertical nudge) fill from the left, not from centre (§3.3). No hairline row dividers between slider rows (08 Bass/Treble); LookPanel gap is only `spacing.xs`. |
| C-07 | P2 | **Card outlines everywhere.** CollapsibleSection, EmptyState, GroupCard, ProjectCard all draw a hairline border around a `card` fill — spec §1.5: no card outlines on black, separation by surface step. Worst inside the editor panel: CollapsibleSection header is `#1C1C1E` on the `#1C1C1E` panel (same fill, border-only separation) with its own `paddingHorizontal: xl` double-insetting the Project row vs the tab row's `lg`. |
| C-08 | P2 | **Teal text leaks (§1.2).** `SectionHeader` action = teal text (only Sheet "Done" is sanctioned); ProjectCard "Current" badge = teal text on `accentDim`. Theme `onAccent` is white, so every primary is white-on-teal; spec wants black-on-teal except Shuffle/Reshuffle (deviation to confirm or fix in theme, affects 08). |
| C-09 | P2 | **Sheet affordances.** Grab handle implies drag but the sheet has no drag gesture (dead affordance; spec §3.1 panel has no grabber). `BlurView intensity 70` sits over an opaque `colors.panel` fill — blur does nothing except possibly lighten the surface; hairline top border on a panel that spec says has no border. Radius 24 (C-02). |
| C-10 | P3 | **Token/palette duplication.** editor.tsx redefines the palette locally with drifted values (`GRAY #8E8E93` vs theme `#98989F`; `HAIRLINE rgba(255,255,255,0.12)` vs `0.08`) while TimelineStrip/LookPanel colour from theme — two grays and two hairlines on one screen. Theme still ships `iridescent` (spec: delete) and RecordButton uses it; missing `track`/`waveformDim`/`title1` tokens; `labelTertiary` 0.55 vs spec 0.6, `material` 0.78 vs 0.72. |
| C-11 | P3 | **Press/motion + stale comments.** PrimaryButton scales 0.98 on press (spec: no scale, surface-step/opacity). Playhead has a drop shadow + 10pt knob inside the ruler (spec: no shadows; notch above strip). Alternating segment backgrounds (`cardPressed`/`elevated`) show as stripes before thumbs load. Stale copy: TimelineStrip "prominent lime" comment, ProjectCard "graphite placeholder". EmptyState's icon-badge card is heavier than spec's one secondary line + primary. |

**Verdict:** no P0. The identity basics landed (teal selection, white
thumb, white underline, hairline token, editor panel fill/radius), but the
panel isn't pinned/bleeding as a system (C-01), radii and the
segmented/tab split need one decision each (C-02/C-03), and the timeline
still carries pre-redesign chrome (C-04). All items need Jaizon's
on-device pass before any `device-verified` claim.

---

## QA-A — Tabs + song picker (2026-12-24)

**Method / limitation:** read-only **code-vs-reference audit only**. No iOS
simulator is available on this machine and no screenshots were taken or
fabricated. References viewed: `01-studio-home.webp`, `02-projects.webp`,
`03-song-picker.webp`, `10-settings.webp`; spec
`docs/REDESIGN-DARK-EDITOR.md`; code `src/app/(tabs)/{_layout,index,projects,settings}.tsx`,
`src/components/TrackSheet.tsx`, plus its rendered dependencies
`AudioRegionPicker.tsx`, `Sheet.tsx`, `src/theme.ts`, and the
`EmptyState`/`GroupCard`/`SectionHeader`/`PrimaryButton` ui pieces those
screens actually render. Nothing below is `device-verified`; Jaizon's
iPhone is the visual verdict. Severity: **P0** broken/unreachable ·
**P1** visibly off-spec / spec-rule violation · **P2** moderate deviation ·
**P3** numeric polish. "Expected" = spec where spec and mockup disagree
(spec §0.7 mockup errors are not reproduced).

**Headline: no unconditional P0. Seven P1s** (QA-A-01…07). Projects (02)
is close; Studio (01), Settings (10), and especially the picker (03)
still carry pre-redesign structure under new colours.

### P1 — fix before device sign-off

| ID | Screen | Expected | Actual (code) | Corrective value |
|---|---|---|---|---|
| QA-A-01 | Tokens → 01/02-empty/10 | `onAccent #000000`: black label/icon on teal primary + selected chip (spec §1.1, §3.4; 01/09/10 refs). White-on-teal only Shuffle/Reshuffle + play glyph. | `theme.ts: onAccent '#FFFFFF'`. So New Video label+`+` (01), selected Settings chips (10), and `PrimaryButton` (Projects empty state) are white-on-`#00C2D1` (~2:1 contrast) instead of black-on-teal as drawn. | `onAccent: '#000000'`; then explicitly hard-code white only at the sanctioned exceptions (Shuffle/Reshuffle lockup, hero play triangle). Re-check every `onAccent` consumer after the flip. |
| QA-A-02 | 03 picker | One accent `#00C2D1` via `colors.accent`; no other hues (§1.1/§1.2); waveform outside region `waveformDim #3A3A3C` (§3.7). | Picker never migrated: hard-coded `#0CA6B5` (old record teal) on in-region bars, both handles, Preview pill, `Use this part`/`Add a track` fills; `#1FC8DC` on track/library icons, `Change`, centre length; outside bars `rgba(255,255,255,0.28)`. Two extra teals on one screen, visibly darker/bluer than tab-bar teal. | Replace every `#0CA6B5`/`#1FC8DC` literal in `TrackSheet.tsx` + `AudioRegionPicker.tsx` with `colors.accent`; outside bars → new `waveformDim '#3A3A3C'` token; delete literals (also `#2C2C2E`/`#FFFFFF` → `elevated`/`label`). |
| QA-A-03 | 03 picker | One primary action; teal fills = that action only (§1.2, §2.3). `Done` teal text confirms (§4/03). | Four teal elements compete: Sheet `Done` (teal text) **and** full-width teal `Use this part` — both call `onClose`, a duplicated confirm — plus teal-filled `Preview` pill and teal `Change` text + teal icons at rest. | Keep `Done` as the sole confirm (delete `Use this part`, or keep it and drop `Done` — not both); `Preview` → `elevated #2C2C2E` fill, white label; `Change`/icons → white/`labelSecondary`. |
| QA-A-04 | 03 picker | Waveform on **black**, generous space; bottom panel `#1C1C1E` ~50% holding song rows: 48×48 artwork r12, title 17/600, subtitle 13 `labelSecondary`, hairline inset past artwork, selected row `elevated` wash r12 + teal check circle (§3.5, §3.7, §4/03). | Whole picker is one grey sheet: track row, `Choose the part`, waveform, confirm, then `Song library` rows stacked below. No artwork, no hairlines, no selected state at all — every library row is the same `elevated` r14 box as the current-track row, so the current song is indistinguishable; title 16/500, meta 13 `rgba(255,255,255,0.55)`. No fake Library/Recent/Import tab row (correct per §0.1 — library is real, tabs are not), but also no panel/tab structure. | Restructure to ref grammar without inventing sources: waveform zone on `base #000000`; list in `panel #1C1C1E`; rows ≥56, artwork 48×48 r12 (placeholder tile if no art exists — do not fake art), title `headline` 17/600, meta `footnote` 13 `#98989F`, hairline inset 76 (20+48+8… use row padding+artwork+gap); current song = `elevated` wash r12 + teal check-circle; other rows flat on panel. |
| QA-A-05 | 01 Studio | 4 groups: wordmark, hero, New Video, tab bar; **no gear** (§0.7 — Settings tab only); rest of screen empty black (§4/01). | Gear top-right (`settings-outline` 26, → `/settings`) duplicates the Settings tab — the exact mockup error spec says to drop. Below New Video: a whole `Recent` section (header + up to 5 thumb rows + teal `See all`) duplicating Projects and filling the negative space; `See all` is teal body text, banned by §1.2. Screen is a scrollable list, not the half-empty ref. | Delete gear Pressable; delete Recent section (or, if product wants it, record a spec deviation — it cannot pass §4/01 as-is); any retained `See all` → `labelSecondary`, never teal. |
| QA-A-06 | 10 Settings | 3 groups; list on black, rows ≥56, label white, value `labelSecondary` + chevron or native switch, hairlines only, **no card outlines on black** (§1.5, §3.5); half the screen empty (§4/10). | 5 section headers + 5 groups, ~16 controls: three overlapping quality chip-blocks (Video quality / Frame rate / Capture quality) each label+chips+multi-line hint, Recording defaults, Sync stepper, Export chips, About paragraph + 110pt brand-logo footer. First viewport is a dense form, nothing like the 4-row ref; no value+chevron rows at all (`Capture Quality 4K60 >` never appears). Worse, `GroupCard`'s hairline border survives the settings `group` override (bg/radius/padding reset, `borderWidth`/`borderColor` not), so each group draws a hairline **rectangle outline** on black. | Do not delete real settings — collapse behind disclosure/value rows so the resting screen matches 10 (Capture Quality value+chevron, Stabilization switch, Exposure lock, About) with the rest one tap in; kill hint paragraphs at rest (footnote only inside disclosure); add `borderWidth: 0` to the settings `group` override (or stop using `GroupCard` there); drop logo footer (wordmark already in header). |
| QA-A-07 | 03 picker | All sheet content reachable. | `Sheet` is a plain `View` with `maxHeight: '82%'`, no `ScrollView`. Track row + picker + confirm + library rows overflow silently as the library grows — lower library rows (and their delete buttons) are clipped and unreachable. Conditional P0 once the library is long enough. | Wrap sheet children in a `ScrollView` (or cap library list height with its own scroll); verify with 8+ library entries on device. |

### P2 — moderate deviations

| ID | Screen | Expected → Actual | Corrective value |
|---|---|---|---|
| QA-A-08 | 01 | Wordmark `MVMT` 28/700 ls1.0 (§1.3) → 34/500 ls1, lineHeight 38; `STUDIO` 11/500 ls6 secondary is correct. Hero meta 17/600 → 19/600; play circle 36 → 40. | `fontSize 28, fontWeight '700'`; heroName 17/600; playCircle 36×36, glyph ~16. |
| QA-A-09 | 01 | Primary: h56, radius `lg` 16, label 17/600, pressed = opacity/surface step, **no scale** (§1.5, §3.4) → pill r999, minHeight 60, label 19/600, pressed `scale 0.98`. (Ref button is generously rounded, but spec §3.4 fixes r16 — follow spec or amend it.) | `height 56, borderRadius 16`, label 17/600 black (QA-A-01), remove transform. Same for `PrimaryButton`: minHeight 52 pill → 56/r16. |
| QA-A-10 | 01 | `RECENT` badge only if "recent" is real; hero = most-recent project (§4/01) → badge always rendered over `activeProject`, including a fresh auto-created empty project (placeholder tile + play circle + `RECENT`, no duration) which reads as a playable recent video. White hero title also sits directly on image with no scrim — illegible over a bright frame. | Badge only when hero has takes/a thumbnail; empty active project → spec empty state (one secondary line + New Video), not hero chrome; add bottom black→transparent scrim or text shadow under hero meta. Note: cold-launch auto-push to Record (standing Jaizon behaviour) means this hero is rarely the landing screen — intentional, not counted a defect, but 01 cannot be judged from a cold launch. |
| QA-A-11 | 01/02 empty | One secondary line centred (§4/01, §4/02) → Studio: title2 headline + explanatory body + button; Projects: `EmptyState` card (`#1C1C1E`, hairline border, 56pt icon badge, title+body+button). Both are the bloated pattern the redesign rejects. | Single `labelSecondary` line + the one primary button (01) / line only or line+button (02); no card, no icon badge, no feature copy. |
| QA-A-12 | 10 | Small wordmark above `Settings` (§4/10; ref `MVMT` bold + `studio` regular) → `MVMT studio` uniform 17/600 eyebrow, `marginBottom 16`, then largeTitle; plus duplicate logo footer (QA-A-06). Section eyebrows 12/700 uppercase ls0.9 ×5 add heading noise absent from ref. | Wordmark 17 with `MVMT` 700 / `studio` 400, gap 8 to title; section headers only inside disclosures, or 13/600 secondary sentence-case. |
| QA-A-13 | 03 | Nav: back chevron, centred `Choose Song` 17/600, `Done` teal (§3.6) → sheet header left-aligned title 22/700, grabber, `Done` right; sheet r24 + `BlurView intensity 70` over `panel` fill (not flat `#1C1C1E`, §3.1) + hairline border. Presentation-as-sheet is sanctioned (§4/03), the chrome values are not. | Title `headline` 17/600 (centred if header restructured); `radius.sheet 20`; drop BlurView or set sheet bg flat `colors.panel` with no blur tint shift. |
| QA-A-14 | 03 | Handles: slim teal rounded bars taller than waveform + thin stem; start/end times `footnote` secondary under handles (§3.7) → 16pt-wide full-height handles, white 1.5 border + white grip; times replaced by `START`/`END` uppercase labels + ±1s stepper rows (28pt buttons) + teal centre length + `Drag the edges…` note + Preview row. Steppers are existing behaviour — keep function, not this density. | Handle ~8–10 wide, teal, no white border/grip, stem above/below; times 13 `#98989F` tabular under handles; steppers ≥44 touch target (28 visual + hitSlop ≥8) or move fine-adjust behind the readouts; centre length white/secondary, not teal; delete instructional note. |
| QA-A-15 | Tokens | `iridescent` DELETE, no gradients (§1.1/§1.5); add `track rgba(255,255,255,0.18)`, `waveformDim #3A3A3C`, `title1` 28/700; `radius.sheet 20` (§1.4) → `iridescent` retained as teal ramp (still used by `RecordButton`, outside QA-A scope but blocks the §6 grep), `track`/`waveformDim`/`title1` missing, `sheet: 24` (so 01 hero radius is 24, not spec 20). | Delete `iridescent` + RecordButton gradient (flat teal); add the three tokens; `sheet: 20`, hero radius explicit 20. |
| QA-A-16 | Tabs/10 | Touch targets ≥44 (§1.5) → Settings chips ~38 tall, stepper buttons 36×36, picker `Change`/trash ~33 with hitSlop 8. | Chips minHeight 44 (visual 36–40 + hitSlop), steppers 44 hit area, icon buttons hitSlop ≥14. |
| QA-A-17 | Ledger | Screen-ledger table still shows every screen `not-started` although tabs/picker code has clearly been reskinned in the working tree. | Whoever lands the implementation updates statuses to `in-progress`/`audit-passed` per screen; QA-A does not grant `audit-passed` while P1s are open. |

### P3 — numeric polish (expected → actual)

- **Tab bar:** label `caption` 12/500 → 11/500 ls0.2; focused glyph filled
  (`folder`/`settings`) where 02/10 refs keep outline glyphs teal — pick
  outline-always + teal tint to match refs; fixed `height 84 /
  paddingBottom 24` instead of safe-area-derived — verify on device with
  and without home indicator. Bar itself is right: black, hairline top,
  teal selected, `#98989F` unselected, 24pt glyphs, Studio/Projects/Settings.
- **01 hero:** aspect ~4:5 (0.80) → 0.86; badge ls0.8 → 1.2, no
  `materialBorder` hairline; header `marginBottom 40` + top inset+20 pushes
  hero lower than ref's large top void is fine, but combined with Recent
  section the button leaves the first viewport on small phones.
- **02 grid (near-pass):** thumb aspect ~3:4 (0.75) → 0.72; date
  `footnote` secondary `#98989F` → `labelTertiary`; duration pill text
  12/500 → 12/600, no material border; active-cell 2pt teal outline is
  sanctioned (real `activeProjectId` selection) but border eats into the
  thumb box, making the active thumb ~4pt narrower/shorter than siblings —
  reserve `borderWidth 2` transparent on inactive cells. Gutter 16,
  padding 20, radius 16, title 15/600, no search icon: correct.
- **10 rows:** toggle rows themselves match ref (minHeight 56, body 17,
  native switch teal ON / `elevated` OFF); hints `labelTertiary` →
  `footnote` secondary; chip radius 12 correct, unselected label white/600
  (spec white-or-secondary — acceptable, keep consistent).
- **Tokens:** `labelTertiary` alpha 0.6 → 0.55; `material` alpha 0.72 →
  0.78. Both invisible alone; fix with QA-A-15 so §6 grep/audit is exact.
- **03 rows:** radius 14 → 12 (`md`); confirm/add buttons r14/~48 tall,
  label 16/600 white → primary spec 56/r16/17/600 black (moot if QA-A-03
  deletes the duplicate).

### Passing (verified in code, not on device)

- Palette migrated in tabs: `base #000000`, `panel/card #1C1C1E`,
  `elevated #2C2C2E`, separator `rgba(255,255,255,0.08)`, label white,
  secondary `#98989F`, accent `#00C2D1`; grep for
  `C9F36B|F4F1E9|101114` in `(tabs)` + `TrackSheet` + `theme.ts` = **0 hits**;
  no `fontFamily` in scope (SF Pro only); no shadows.
- Mockup errors correctly **not** reproduced: 10 tab bar is
  Studio/Projects/**Settings** (not Projects/Settings/Export); no
  Watermark row; 02 has no dead search icon; 03 has no fake
  Library/Recent/Import tabs and no resurrected duration presets.
- 02 Projects is the closest screen: largeTitle 34/700, 2-col portrait
  grid, duration pills, name+date, long-press rename/delete, teal only on
  the active outline + selected tab.
- 10 switches and 03 `Done` use teal exactly where §1.2 allows;
  settings bindings/labels are real features only (density is the defect,
  not invention).

**QA-A verdict:** 02 near `audit-passed` modulo P3s; 01, 03, 10 **not**
`audit-passed` until QA-A-01…07 are fixed and re-audited. No P0 found in
code; QA-A-07 becomes P0 with a long song library. All visual acceptance
still requires Jaizon's device pass.

---

## QA-B — Record (04) + Takes (05) / Shuffle (06) reference-vs-code audit

**Inspector B, 2026-12-24. Read-only audit; no code changed, no screenshots
fabricated** (no simulator — spec §6 limitation). Refs viewed:
`04-record.webp`, `05-takes.webp`, `06-shuffle.webp`. Code read:
`src/app/project/record.tsx`, `src/app/project/editor.tsx` (shuffle/takes
parts), `src/theme.ts`, `src/components/{RecordButton,IconButton,TimelineStrip}.tsx`.
Working tree was mid-redesign (uncommitted) at audit time; values below are
as-found. Severity: **P0** blocker · **P1** major/off-spec · **P2** minor ·
**P3** polish. Corrective values are spec §1/§3/§4 values.

**P0: none found.** Record, shuffle, reshuffle, take-switch and export paths
are all wired; no dead primary control on these three surfaces.

### P1 — major

| ID | Screen | Expected (ref/spec) | Actual (code) | Corrective |
|---|---|---|---|---|
| QA-B1 | 05 Takes | Takes state: preview + `Takes`/`Edit` over media + horizontal take strip (duration badge on thumb, 2pt teal selected outline) + full-width teal `Shuffle` (h56, radius 16, white label) — spec §4.05 | **No Takes state exists.** `editor.tsx` modes are only `'shuffle' \| 'edit'`; it auto-shuffles and opens on the shuffle landing. Take thumbs exist only as Edit-mode selected-cut chips: 56×74, radius 10, `Take N` text + check below, teal-dim wash + outline, **no duration badge** | Needs an architect/Jaizon call first: a Takes state is a flow change (standing behaviour since 2026-11-09 is "opens on the shuffled cut"), beyond the §0 reskin. If approved: add state per §4.05; chips → ~4-across, radius 12–16, duration badge bottom-right (material pill, caption 12/500), outline-only selection (drop `TEAL_DIM` wash + check + `Take N` caption) |
| QA-B2 | 06 Shuffle | Timeline strip under preview: butt-joined thumbs, 2pt gaps, selected clip 2pt teal outline, playhead; tap a cut to switch its take — spec §4.06, §3.5/§3.7 | **Shuffle landing renders no `TimelineStrip`** (comment: "No timeline, no selection, no chips"). Strip + take-switching exist only one tap deeper in Edit mode | Render the existing `TimelineStrip` (same `stripClips`/`handleSelectClip`) on the landing between preview and Reshuffle; take-switch chips can stay in Edit, but selection/playhead must be visible here. Strip chrome per QA-B9 |
| QA-B3 | 04 Record | Top row: bare white glyphs — flash left, flip + music-note right (ref 04; spec §4.04) | Settings gear left; music/flash/flip right, each a 44pt blur circle (`IconButton`); `active` = **solid teal disc** — music is active whenever a track is loaded, so a teal disc sits on the camera almost always, breaking the §1.2 teal rule (selection = outline/glyph, not a filled disc) | Bare glyphs 22–24pt, 44pt hit area, white at rest; active = teal **glyph** only. Gear: spec §4.04 omits it — drop it or record the deviation (it duplicates the Settings tab; cf. §0.7 gear rule on 01) |
| QA-B4 | 04 Record | Bottom row: last-take thumbnail left (radius md, white hairline), record centre, next arrow right — spec §4.04 | Bottom-left is a `chevron-back` (back to projects); no last-take thumb in the bottom row (takes live in the collapsed left rail tab); next = `arrow-forward-circle-outline` 30pt | Last-take thumb bottom-left (tap = rail preview card, existing behaviour). **Conflict to resolve, not silently:** the chevron is the only way out to projects (cold launch lands here) — keep an exit affordance (e.g. thumb left + chevron in top row) rather than deleting it. Next glyph → plain arrow per ref |
| QA-B5 | 04 Record | Record button: white ring 4pt, flat teal centre, ~72pt overall; `iridescent` deleted, no gradients/shadows/scale bounce — spec §1.1, §1.5, §4.04 | `RecordButton`: 76pt, **3pt iridescent gradient ring** (`colors.iridescent`, still in theme) + 4pt white ring + 52pt teal dot, drop shadow, `scale 0.94` press bounce | Delete gradient ring + `iridescent` token; 72pt overall, white ring 4pt, teal centre ~56pt, no shadow, pressed = opacity 0.7 |
| QA-B6 | 04/06 | One teal `#00C2D1` everywhere — spec §1.1/§1.2 | Record still uses legacy teals `#0CA6B5` (import `+`, timer/count-in selected chips, permission button) and `#1FC8DC` (zoom selected text/chevron, timer icon, count-in number, beat dot, rail in-cut dot, sync Reset) — visibly different from the `#00C2D1` record centre/shuffle buttons | Replace all `#0CA6B5`/`#1FC8DC` in `record.tsx` with `colors.accent` (`#00C2D1`); selected chip fill teal + black label per §3.4 (currently white label) |
| QA-B7 | 06 Shuffle | No panel on 06 (spec §3.1); Reshuffle = centred pill, min-width 220, h56, on black; Edit/Export icon+label below — spec §3.4 | Reshuffle is **full-width inside a `#1C1C1E` bottom panel** (radius-top 20, padding 20, `paddingVertical 16` ≈ h53) | Drop the panel on the landing; centred pill `minWidth 220, height 56, radius pill`, content on black; Edit/Export row beneath at screenPadding insets |

### P2 — minor

| ID | Screen | Expected | Actual | Corrective |
|---|---|---|---|---|
| QA-B8 | 05/06 | Media dominant; bleed radius 0 or inset 20/radius 16 (spec §1.4, §4) | Preview `height = clamp(440, 62% winH, 580)`, `width = min(winW−32, h·9/16)`, radius 14 — on a 402×874 phone ≈ 305×542 with ~48pt black each side; media is not dominant. Whole landing is a `ScrollView`, so Reshuffle/Edit/Export can scroll off | Note the spec tension: true 9:16 at full width (402×715) leaves no room for strip + Reshuffle. Practical fix: width `winW−40`, radius 16, height from 9:16 capped so strip + pill + actions fit **without scrolling** (fixed layout, preview flexes) |
| QA-B9 | 06 (strip in Edit) | Bare strip on black, thumbs butt-joined 2pt gaps radius sm, white/teal playhead with notch, no extra chrome — spec §3.5/§3.7 | `TimelineStrip` wraps strip in a `#1C1C1E` card (radius 12, 1pt border) with ruler ticks, per-segment label/speed/transition chips and a hint line. Selected outline 2pt teal ✓, playhead white 2pt + knob ✓, segment radius 4 | On the shuffle landing use the bare variant: no card/ruler/hint/label chips; gaps 2pt, radius 8. Keep trim handles Edit-only |
| QA-B10 | 06 | 4 groups: nav, preview, strip, Reshuffle+Edit/Export — spec §4.06 | Extra transport group between preview and panel (40pt play circle on `#1C1C1E`, times, teal progress track) + header subtitle `N cuts · 0:15` under `Shuffle` (ref: title only) | Play/pause as centred material overlay on preview (as ref 05) or bottom-left glyph; drop progress row + subtitle, or record as deviation. Times, if kept: tabular, `labelSecondary` |
| QA-B11 | 04 | Material pills `rgba(28,28,30,0.72)`, border `rgba(255,255,255,0.14)` — spec §1.1 | Rail tab, zoom/timer pills, recording/notice pills: `rgba(16,16,18,0.52)`, border `rgba(255,255,255,0.18)`; theme `material` is `rgba(28,28,30,0.78)` | Use `colors.material`/`materialBorder` tokens; set token to 0.72 alpha |
| QA-B12 | 04 | Later steps unreachable before recording (spec §0.5) | Next arrow is full-white with 0 takes; tapping only flashes "Record a take first" | Dim to `labelSecondary`/opacity 0.35 when `takes.length === 0` (keep the notice on tap) |
| QA-B13 | 04 rail | Take thumbs radius md–lg, duration badge on thumb, selected = 2pt teal outline — spec §3.5 | Rail thumbs 56×74 radius 10, white 0.22 border, seq badge + duration text **below** thumb, in-cut = legacy-teal dot | Radius 12, duration badge bottom-right on thumb (material pill), drop below-thumb text; in-cut dot → `#00C2D1` or outline |
| QA-B14 | theme (04–06 impact) | `onAccent #000000` (white only Shuffle/Reshuffle), `radius.sheet 20`, tokens `title1`/`track`/`waveformDim` exist — spec §1.1/§1.3/§1.4 | `onAccent #FFFFFF`, `sheet 24`, `title1`/`track`/`waveformDim` missing, `labelTertiary` alpha 0.55 vs 0.6 | Align token values; audit white-on-teal call sites (permission button, selected chips) after flipping `onAccent` |

### P3 — polish / intentional deviations (do not "fix" blindly)

- **Zoom pill placement (04):** ref shows a horizontal `0.5 1x 2` pill bottom-centre; actual is a collapsible right-side pill (`1×/2×/3×/5×`, no 0.5×) with the icon-only timer pill under it. Spec §4.04 says restyle, don't relocate — standing Jaizon layout. **Not a defect**; only its colours are (QA-B6/B11). Zoom text 12/600 → caption is fine; selected value teal ✓ once QA-B6 lands.
- **06 header:** share/overflow glyphs absent — correct per §0.1 (Export action already bottom-right); don't add dead controls to match the ref. Edit/Export labels 13/500 vs ref ~15–17 — raise to subhead 15/500; icons `options-outline`/`share-outline` → sliders/share glyphs per ref.
- **06 empty/single-take:** disabled Reshuffle (grey `#2C2C2E`, grey label) + caption is correct behaviour; empty-state primary is a pill ≈h40 vs spec h56/radius 16. Header padding 16 vs screenPadding 20; preview radius 14 vs 16.
- **Editor local palette:** `GRAY #8E8E93` vs spec `#98989F`; `HAIRLINE rgba(255,255,255,0.12)` vs `0.08`. Prefer theme tokens over the local constants.
- **Record dead styles:** `emptyText`/`takeRow`/`takeTitle`/`takeSubtitle`/`sheetPrimaryButton(+Text #14141F)` are defined but unused — delete during the reskin so old-identity greps stay meaningful.
- **Verified good (04–06):** camera clean, no song title/lyrics/grade; timer pill icon-only; record centre teal, never red; front-flash/torch behaviour untouched; Shuffle/Reshuffle white-on-teal exception honoured; single-take passthrough with Reshuffle disabled; no score/reason chips; black `#000` stage, panel `#1C1C1E` where used; tab-row/slider rules not applicable on these surfaces.

**QA-B verdict:** not `audit-passed` for 04/05/06 — P1s QA-B1…B7 open
(B1 needs a flow decision, B4 an exit-affordance decision; the rest are
pure visual fixes). Nothing here is `device-verified`.

---

## Critic-1 — adversarial design review (2026-12-24)

Read-only review of the uncommitted diff against refs 01/04/06/07
(`~/workspace/mvmt-redesign-dark-v2/`). **No approval is given or implied.**
Note: the working tree changed during the review (Extra Styles app layer,
route and `src/lib/extra-styles/` were deleted mid-review); findings are
against the tree as last read. Severity: P0 = ship-blocking design defect,
P1 = major drift from ref/spec, P2 = inconsistency, P3 = polish.

### P0

- **C1-01 Three teals, no token discipline.** `#00C2D1` (theme accent),
  `#1FC8DC` (×11, record/TrackSheet/AudioRegionPicker) and legacy `#0CA6B5`
  (×9, record mini-chips/level dot, TrackSheet add button, waveform region)
  are co-visible on single screens (Record shows all three). Editor forks
  its own palette (`editor.tsx:130ff`: GRAY `#8E8E93` vs theme `#98989F`,
  HAIRLINE 0.12 vs separator 0.08) "so it holds regardless of the theme" —
  the token system is fictional. Grep of hardcoded hex in `src/` must be
  ~zero outside justified lyric swatches.
- **C1-02 Shuffle landing is not ref 06.** No timeline strip at all
  (`editor.tsx` shuffle mode: preview + transport + panel; comment even
  says "No timeline"), an invented transport row (play/times/progress)
  ref 06 doesn't have, a `#1C1C1E` rounded panel where ref/spec say plain
  black, Reshuffle full-width instead of centred pill, header subtitle
  clutter, and a narrow centred 9:16 preview (~326pt wide) instead of
  edge-to-edge media-dominant. Either build ref 06 or record Jaizon
  superseding it — silently shipping neither is drift.
- **C1-03 Edit panel is reskinned bloat, not ref 07.** Everything still
  lives in one ScrollView: preview 54% + transport + timeline +
  selected-cut panel, then the "bottom panel" below the fold, unpinned.
  Tabs default all-closed, so the panel renders as an empty tab row plus a
  Project collapsible — looks broken. Ref 07: panel anchored bottom
  ~40%, sliders visible immediately. Architecture unchanged, paint changed.
- **C1-04 Extra Styles remnants in the native layer.** App entry point is
  gone, but `modules/mvmt-compositor/src/index.ts` + Swift still expose the
  full catalog/scene API (`getExtraStyleCatalog`, `prepareExtraStyleScene`,
  `ExtraStylesCompositor`, …) and `LyricsOverlay` still renders template
  decor (emoji row, ghost trail, chat-bubble/POW frames). "Removed" that
  ships the whole engine is not removed; delete it or explicitly scope
  retention with proof no stored decor can render.
- **C1-05 Record chrome vs ref 04.** Ref: 3 bare outline icons, zoom pill,
  thumb/record/arrow. Implementation: 4 blurred-disc IconButtons on top
  (gear + music + flash + flip), `active` = solid teal disc (music is
  active whenever a track is set → permanent teal disc; torch likewise),
  left takes rail + import tile, side zoom/timer pills, bottom-left is a
  chevron not the take thumb, heavy 150/190pt scrims. Camera is not clean.
- **C1-06 Studio home bloat vs ref 01.** Duplicate Settings gear (spec
  §0.7 explicitly: omit), plus a 5-row Recent list + teal "See all" below
  the CTA. Ref 01 is 4 groups and half empty black; this is a dashboard
  that happens to start like the ref.

### P1

- **C1-07 `onAccent` white everywhere.** Ref 01 New Video is black-on-teal;
  spec reserves white-on-teal for Shuffle/Reshuffle. Implementation sets
  `onAccent: #FFFFFF` globally, so chips (Settings/Export/Mix), TrackSheet,
  empty-state and primary buttons all read white-on-teal. One token
  conflating two lockups.
- **C1-08 No shared primary button.** `PrimaryButton` is orphaned (only
  `EmptyState` imports it) while ≥5 screens hand-roll primaries at
  different heights/radii/type (New Video 60pt pill/19pt, Reshuffle
  pad-16 pill, shuffle pad-14, TrackSheet radius-14 `#0CA6B5`, record
  sheet dark-text). `PrimaryButton` itself is pill/52 vs spec lg/56.
- **C1-09 Generic-component abuse.** `ChipRow` copy-pasted verbatim into
  settings/export/mix-master. `SegmentedControl` semantically hijacked
  into a tab row, then nested inside the editor's own (second, different)
  tab row for Cut pace — two tab implementations, underlines inset-16 /
  80%-width instead of label-width. Settings keeps `GroupCard` with its
  fill overridden to black + dead `blockSpacing: {}`, eyebrow reads
  "MVMT studio" (lowercase s) at headline size.
- **C1-10 Untouched old system inside new screens.** `TimelineStrip` not
  in the diff: 9pt labels, speed/transition badges, teal underline +
  outline + playhead + badge stacked, drop shadow. `LyricsPanel`
  (1509 lines, 21 `colors.accent` uses) got a swatch swap only — rainbow
  + warm-white/graphite swatches remain; `LookPanel` got label-size bumps
  only. Sliders are stock community-slider chrome, not ref 07's thin
  track / 24–28pt white thumb / `+12` value format.
- **C1-11 Teal as decoration/body text.** "See all", Export link/cancel/
  inline-note text, Mix activity bars + spinners + play glyph, TrackSheet
  icons + "Change", count-in numeral, beat/level dots, editor sweep
  gradient. Spec §1.2: selection/timeline/primary/record only. LyricsPanel
  alone would fail a teal audit.
- **C1-12 Gradients/shadows kept, renamed.** `iridescent` was to be
  deleted; it survives as a teal ramp driving the record ring, plus
  SweepOverlay gradient, RecordButton/TimelineStrip shadows, scale-bounce
  presses (0.94/0.98). Spec: flat, no shadows on black, opacity presses.
- **C1-13 Header drift.** Edit header: "Edit" + summary subtitle vs ref
  "MVMT Studio / Edit"; title block flexes between 40pt back and ~108pt
  undo/redo/share, so it is visibly off-centre; undo/redo crowd the bar
  ref 07 keeps to back/title/share.
- **C1-14 Hero dishonesty (01).** RECENT badge sits on `activeProject`
  (not necessarily recent), duration is song-region length, no scrim
  under title/play over arbitrary thumbnails (white text will vanish on
  bright frames), generic musical-notes placeholder, wordmark 34/500
  vs spec 28/700.
- **C1-15 Ledger/process.** This ledger still shows every screen
  `not-started` with verification pending while ~1400 lines shipped.
  Nothing is audit-passed until the §6 checks are recorded with output.

### P2

- **C1-16 Radius/spacing soup.** Hardcoded radii 10/14/16/20 alongside
  tokens; `radius.sheet` silently 20→24 (all sheets) while editor panel
  hardcodes 20 and Export uses `radius.sheet` — panels disagree.
  Screen padding 20 (home) / 16 (editor) / 12 (export stage).
- **C1-17 Settings is a chip form**, wrap-rows of teal-selected chips for
  every setting, vs ref 10's quiet list rows (value + chevron / switch)
  and half-empty screen. Projects: teal outline on "active" invents a
  selection state, duration is song length, long-press is a generic
  Alert instead of a native context menu.
- **C1-18 Tab bar** height 84 hardcoded, label 11pt vs caption 12 spec;
  Ionicons glyphs throughout vs SF Symbols look of the refs (gear/home
  read generic-template).

### P3

- **C1-19** Stale comments ("Project / Extra Styles stay secondary…"
  editor.tsx:97, "teal ramp" RecordButton), dead `sideButtonLabel`,
  `windowHandle: {width:0,height:0}`, duplicated thumbnail hooks in
  index/projects instead of one shared hook/component.

### What would convince Critic-1

1. On-device screenshots of 01/04/06/07 side-by-side with refs, same
   content state — not code claims. No simulator exists here; Jaizon's
   phone is the only visual proof.
2. Grep evidence: one teal value in `src/app` + `src/components`
   (lyric swatches justified line-by-line), zero old-identity hex,
   editor local palette deleted.
3. Per-screen group count ≤5 enumerated, panel pinned on Edit with
   content visible on open, timeline present on Shuffle (or recorded
   Jaizon decision superseding ref 06).
4. Extra Styles: native API + decor rendering deleted, or a written
   retention scope with a test that stored decor cannot render.
5. One PrimaryButton, one ChipRow, one tab row — imported everywhere,
   hand-rolled copies deleted; ledger updated with dated check output.

---

## Visual Replication Audit (2026-12-24)

Audit only, no code edits. All 10 refs (`01..10-*.webp`) viewed;
`REDESIGN-DARK-EDITOR.md` §0–§6 is the expected column (mockup errors
in §0.7 excluded). Snapshot ~08:43 UTC / 01:43 MST. **Provisional:**
parallel engineers were editing during the audit — `editor.tsx`
(08:42), `export.tsx` (08:41), `LyricsOverlay.tsx`, theme/components
(08:40–08:41), and Extra Styles was deleted mid-audit (entry-point
grep in `src/app`+`src/components` now 0 — verified, keep it 0).
05/06/07/09 + Lyrics findings must be re-checked after those land;
all other screens are as-read at snapshot. Ledger screen rows still
say `not-started` — statuses were not updated by implementers.
Severity: **P0** identity-breaking / wrong screen · **P1** visibly
off-spec layout or colour · **P2** component-value drift · **P3** polish.

### P0 — fix before any device build is judged

- **VR-01 Three teals + gradient record ring (global).** Expected:
  one teal `#00C2D1`, flat, `iridescent` deleted (spec §1.1/§1.5).
  Actual: `#00C2D1` ×8, legacy `#0CA6B5` ×9 and `#1FC8DC` ×11
  hardcoded in `record.tsx`, `TrackSheet.tsx`, `AudioRegionPicker.tsx`;
  `theme.iridescent` kept as a teal ramp and `RecordButton` still
  draws it as a gradient ring + shadow + scale-0.94 press. Adjacent
  screens will visibly disagree on the brand colour. Fix: replace
  every `#0CA6B5`/`#1FC8DC` (incl. `rgba(12,166,181,*)`,
  `rgba(31,200,220,*)`) with `colors.accent`; delete `iridescent`;
  record button = flat white ring 4pt, teal centre, ~72pt overall,
  no shadow, press = opacity only.
- **VR-02 `onAccent` is white; spec says black (global).** Expected:
  black label on teal primaries/chips (01/09), white only for
  Shuffle/Reshuffle glyph+label (05/06). Actual: `theme.onAccent =
  #FFFFFF`, so New Video, Export, Use in Project, every selected
  chip and the speed badge render white-on-teal — the opposite of
  refs 01/09. Fix: `onAccent: #000000`; hardcode white only in
  Shuffle/Reshuffle buttons and the 01 hero play glyph / 08 play
  glyph (glyphs on teal/white circles, not labels).
- **VR-03 05 Takes state does not exist (provisional).** Expected
  (05): `Takes`/`Edit` over dominant preview, horizontal take strip
  (selected 2pt teal outline, duration badges), full-width
  `⇄ Shuffle` white-on-teal. Actual: editor auto-shuffles to the
  06 landing; take thumbs exist only as 56×74 chips inside Edit's
  selected-cut panel, labelled `Take N`, no durations. Either build
  the 05 state or amend spec §05 — do not ship spec≠code silently
  (see also UX-04).

### P1 — per screen, expected vs actual

- **Tokens/theme:** mostly landed (`#000/#1C1C1E/#2C2C2E/#98989F`,
  hairline .08). Drift: `material` .78 vs spec .72; `labelTertiary`
  .55 vs .6; `radius.sheet` 24 vs 20 (every panel/sheet/hero too
  round); no `title1` 28/700, `track`, or `waveformDim` tokens, so
  screens improvise (22pt panel titles, `elevated` slider tracks);
  old-hex grep still hits `LyricsPanel.tsx`/`lib/lyrics.ts`
  (`#F4F1E9`, `#101114` — lyric colour swatches; if user-facing
  colour choices, rename/replace values, spec §6 wants 0 hits).
  Fix values in `theme.ts` once; screens inherit.
- **01 Studio:** gear top-right still present (spec §0.7: drop it);
  Recent list (≤5 rows + teal `See all`) below New Video breaks
  ≤5 groups/half-empty (see UX-08) and teal-as-text (§1.2);
  wordmark 34/500 vs 28/700 ls1; hero radius 24, aspect 0.86 vs
  radius 20, ~4:5 (0.80); play circle 40 vs 36; hero name 19 vs
  17/600; New Video pill radius 999, h60, label 19 white vs
  radius 16, h56, 17/600 black; `RECENT` badge unconditional on
  the *active* project. Empty state adds title+body vs one
  secondary line.
- **02 Projects:** closest to ref. No search icon (correct).
  Drift: date `labelTertiary` vs `labelSecondary #98989F`;
  duration badge radius 8 vs material pill; thumb aspect 0.72 vs
  ~3:4 (0.75); empty state is a bordered card + icon badge +
  button vs one centred secondary line. Active-project teal
  outline is sanctioned (real selection state).
- **03 Song picker:** sheet, not nav screen — title 22/700 left +
  teal Done vs centred 17/600 `Choose Song`, back left (acceptable
  only if presentation is truly unchanged; title size is not).
  Waveform h88, dim bars `rgba(255,255,255,.28)` vs `waveformDim
  #3A3A3C`, in-region legacy teal (VR-01), handles 16pt full-height
  with white border+grip vs teal rounded handles taller than bars
  with stem; no 0:07/0:23 captions under handles — instead
  Start/End stepper blocks, drag note, and a teal Preview pill
  (second teal fill beside `Use this part`). Track row + `Choose
  the part` + `Song library` labels stack 6+ groups; library rows
  are `#2C2C2E` cards radius 14, no 48×48 artwork, no selected
  teal check, trash icon per row. Buttons radius 14, ~46h, 16/600
  white vs radius 16, h56, 17/600 black. No Library/Recent/Import
  tab row (correct — sources aren't all real; library list below
  the picker is the bloat instead).
- **04 Record:** camera clean, no song name (correct), scrims
  sanctioned. But top bar = gear left + 3 blur-circle IconButtons
  right (music active = full teal circle) vs bare white glyphs:
  flash left, flip+music right, no gear, no circles. Bottom-left
  is a chevron, not the last-take thumbnail (radius 12, white
  hairline). Zoom is a vertical right-edge collapsible pill stack
  (12pt text, legacy teals) vs centred horizontal material pill
  `0.5  1x  2` above the record button, active value teal
  (timer pill under zoom is the sanctioned existing layout).
  Material pills `rgba(16,16,18,.52)`/border .18 vs
  `rgba(28,28,30,.72)`/border .14. Recording pill red dot +
  teal count-in numeral vs teal/white only. Rail tab/thumb values
  (56×74, radius 10) are fine; rail is collapsed by default
  (correct).
- **06 Shuffle (provisional):** no timeline strip on the landing
  (ref/spec: strip + selected-clip teal outline + playhead);
  header adds grey subtitle under `Shuffle`; preview inset
  radius 14, width-capped 9:16 vs dominant/bleed; transport row
  (40pt panel play button + teal progress + times) is an extra
  group ref 06 doesn't have; Reshuffle is full-width inside a
  `#1C1C1E` panel vs centred pill min-width 220 on black;
  Edit/Export labels 13/500 vs ~15. Reshuffle white-on-teal and
  no score chips: correct.
- **07 Edit (provisional):** header `Edit` + summary + undo/redo +
  teal share vs `MVMT Studio`/`Edit` subtitle, share only;
  preview radius 14 with transport below vs radius 16, play
  bottom-left + `00:07 / 00:18` bottom-right over media; tab row
  15/500, grey `#8E8E93`, underline 80% of segment vs 17 (600
  selected/400 unselected, `#98989F`), underline = label width;
  tabs Shuffle/Edit Modes/Look/Lyrics all-closed by default vs
  Look open (Speed is a dropdown in the selected-cut panel, not
  a chip row); selected-cut panel + Project collapsible push the
  tool panel down (6+ groups, scrolls — UX-05); captions under
  every control. TimelineStrip: card `#1C1C1E` + 1pt border
  radius 12, ruler ticks + 9pt labels, label/speed/transition
  badges on clips vs butt-joined thumbs, 2pt black gaps, radius
  8, white playhead with notch, time captions at ends only;
  selected 2pt teal outline and white playhead are correct.
  LookPanel: preset dropdown row + Adjust disclosure vs Look
  thumbs/sliders directly in panel; sliders label/value 15 vs
  17, max-track `elevated` vs `rgba(255,255,255,.18)`, thumb
  white/teal fill correct; teal `Reset` text breaks §1.2.
  Local palette duplicates theme with wrong values (`GRAY
  #8E8E93`, `HAIRLINE` .12) — delete locals, use tokens.
  SweepOverlay teal gradient across preview: decorative motion,
  spec §1.5 native-only — remove or get explicit sign-off.
- **08 Mix & Master:** furthest from ref. Header = back+`Export`
  text, 34pt large title left, track subtitle vs centred
  wordmark nav. Body is a scroll of ~8 inset cards (radius 24,
  padding 20, gap 12, screen inset 12) vs waveform/transport on
  black + one bottom panel (radius 20 top, bleeds to edges).
  Master-switch card and `What it does` card precede the
  waveform; waveform bars white .8, h84, plus teal EQ-activity
  bars, vs grey `#98989F` ~70% body, teal playhead + white dot
  cap, elapsed/remaining under it. Play button (64, white, teal
  ring+glyph — correct values) is buried in an A/B card with
  Original/Processed chips (selected teal, white text) vs A/B
  segmented inside the panel. EQ is 10-band bar charts ×2 +
  summary + findings list vs one teal curve with node dots;
  sliders are Intensity label-above 15pt in stage cards with
  switches+hints vs inline Bass/Treble-style rows 17pt with dB
  values in the panel; `Use in Project` (h54, radius 16, white
  label) sits at the bottom of an export card with WAV/AAC
  buttons vs pinned full-width h56 black label in the panel.
  Hint text 15/21 everywhere — the bloat Jaizon rejected.
  Behaviour (off by default, replaces Auto EQ) untouched: keep.
- **09 Export (provisional):** stage inset 12 radius 16 with
  top bar over media (`Export` + subtitle pill) and material
  transport pill vs nav `MVMT Studio`, preview inset 20 radius
  16, badges `▶ 0:07` / `9:16 1080×1920` bottom corners (values
  must be real). Panel radius 24, title 22 vs 20/28; `Quality`
  label + 4 chips (17pt) and a second `File size` chip row +
  hints vs one preset chip row (TikTok teal/black, Reels
  elevated) and at most one size control; Auto volume + Auto EQ
  toggle rows are close (headline + footnote + teal switch —
  keep, sentence-case `Auto volume` is the real name); Mix &
  Master row + long quality caption are extra groups; Export
  button in a separate card-coloured action band, ~52h, white
  label vs in-panel h56 black label. Teal text links
  (Try again/Back/Done/Cancel) break §1.2 — white/secondary.
- **10 Settings:** correct tabs (Studio/Projects/Settings),
  no Watermark row (correct). But 5 section headers (12/700
  uppercase) + grouped blocks + chip rows for Video quality/
  Frame rate/Capture quality/Timer/Count-in/Export quality +
  hints + About paragraph + logo footer = long scroll vs
  half-empty list of ≥56h rows (label left, value+chevron or
  switch right, hairlines). Eyebrow `MVMT studio` 17/600 with
  16pt gap vs small wordmark tight above 34/700 `Settings`.
  Chips selected teal/white-text (VR-02), radius 12, ~40h —
  chip values fine, placement is the defect: capture quality
  should read as one row `Capture Quality · 4K60 ›` opening a
  picker, likewise other chip blocks, or spec §10 amended.
  Switches native teal-on/elevated-off: correct.

### P2 — shared components

- **PrimaryButton:** pill radius, min-h 52, scale press vs
  radius 16, h56, opacity press (Reshuffle pill is the only
  pill primary). **SegmentedControl** (now a tab row): labels
  15/500, underline inset 16 each side vs per-surface 17/20,
  underline = label width; selected white + white underline is
  correct — but it's also used for Cut pace, where a segmented
  track is expected. **Sheet:** radius 24, blur backdrop, title
  22 vs radius 20, panel `#1C1C1E`, headline title; teal Done
  is sanctioned. **IconButton:** blur circle + scale press vs
  bare glyph 22pt in 44pt target (active = teal fill circle
  breaks §1.2; active should be teal glyph). **Collapsible-
  Section/DropdownPicker/GroupCard/EmptyState:** card fill +
  hairline border + radius 12 headers vs flat rows on black/
  panel, hairlines only, no card outlines (§1.5). **Tab bar:**
  height 84 fixed (safe-area double-count risk), label 11/500
  vs caption 12/500; colours/glyph 24 correct. **ProjectCard/
  SectionHeader:** teal badge/action text breaks §1.2 (and
  ProjectCard appears unused by the new grid — delete or align).

### P3 — polish

- Dates/timestamps in `labelTertiary` where spec wants
  `labelSecondary` (02, 01 Recent). Duration badges radius 8
  vs pill (01/02/05). Header insets 16 (`spacing.lg`) on
  editor/record vs screenPadding 20. Bottom-action/tab text
  13–15 where refs read 15–17. `GET READY`/`COUNT-IN` all-caps
  beyond badge allowance. Progress/transport tracks `elevated`
  vs `track rgba(255,255,255,.18)` (06/07/09). Activity
  indicators teal (08) vs white/secondary.

### Correct already (don't regress)

True-black backgrounds, panel/elevated steps, hairlines, white/
`#98989F` text, white tab underline, white slider thumbs with
teal fill, native teal switches, teal selected outlines/checks,
Shuffle/Reshuffle white-on-teal, record centre teal (never red),
camera clean with no song display, no mockup-only controls
(no search, no Library tabs, no Settings Watermark, correct
tab bar), Extra Styles entry points removed, no custom fonts
in chrome (lyric fonts are content, exempt).

### Re-audit gate

Re-run this audit after parallel work lands, then: old-hex grep
= 0, `#0CA6B5|#1FC8DC|iridescent` grep = 0, `onAccent` black,
per-screen ≤5 groups, and Jaizon's device pass. Nothing here is
`device-verified`.

---

## QA-C — Edit / Mix & Master / Export (2026-12-24)

Inspector C, read-only reference-vs-code audit. Refs viewed: `07-edit.webp`,
`08-mix-master.webp`, `09-export.webp`. Code read: `src/app/project/editor.tsx`
(+ `TimelineStrip.tsx`, `LookPanel.tsx` children), `mix-master.tsx`,
`export.tsx`, `src/theme.ts`, against `REDESIGN-DARK-EDITOR.md` §1–§4, §6.
**No screenshots taken or fabricated; no simulator — nothing here is
device-verified.** Severity: P0 = blocker/broken · P1 = major, visibly
off-spec / bloat Jaizon rejected · P2 = minor-major deviation · P3 = polish.
Working tree was mid-redesign (uncommitted) at audit time.

**P0: none found** by code audit on these three screens. Every visible
control maps to a real feature (no mockup-only dead controls: no Reels
preset, no Bass/Treble dB sliders, A/B is the real Original/Processed
compare); no Extra Styles entry point in these routes; no `fontFamily`.

### P1 — major

| ID | Screen | Defect |
|---|---|---|
| QA-C-01 | 08 Mix | **No bottom tool panel; stacked-card scroll form.** ~9 `#1C1C1E` cards (master switch, Original-kept, waveform+EQ-activity, A/B, summary, Corrective, Master, EQ curve, findings, export, footnote), each radius `sheet` on all corners. Spec §4-08/§2: 3 groups — nav, waveform+transport on black, one panel. This is the info-full layout Jaizon rejected; primary `Use in Project` is buried at the bottom of the scroll instead of pinned in the panel. |
| QA-C-02 | 07 Edit | **Panel not bottom-anchored; >5 groups.** Header + preview + separate transport row + boxed timeline + selected-cut card + tab panel + Project collapsible, all in one ScrollView. Spec §4-07: 4 groups, panel = bottom 35–45%, tab switch never moves media. Here opening a tab / selecting a cut grows the scroll and pushes content; preview is not fixed. |
| QA-C-03 | 06 Shuffle (editor landing) | **Panel added where spec forbids it.** Reshuffle/Edit/Export sit in a `#1C1C1E` `bottomPanel`; §3.1: 05/06 have no panel, content on black. Reshuffle is full-width pill, not the centred min-220 pill of §3.4. |
| QA-C-04 | 07/08/09 + theme | **`onAccent` is white, spec is black.** `theme.ts` `onAccent: '#FFFFFF'` vs §1.1 `#000000` (white only for Shuffle/Reshuffle). Hits Export primary + selected chips, Mix `Use in Project` + selected A/B chip, timeline speed badge. Ref 09 Export/TikTok read black-on-teal. |
| QA-C-05 | 09 Export | **Panel bloat vs ref.** Quality chips (4) + File-size chips (5) + Auto volume + Auto EQ + Mix & Master row + long quality caption, scrolling under a fixed action band; `Export` title duplicated (stage pill + panel). Ref 09/spec: title, one preset row, toggles, primary. Real controls, but presentation exceeds ≤5-group simplicity; caption duplicates chip/toggle info. |
| QA-C-06 | 07 Edit | **Transport row instead of on-media transport.** Play button + progress track + times in a row under the preview; ref 07/spec: play glyph bottom-left and `00:07 / 00:18` bottom-right over media. Costs vertical space the timeline/panel need. Same pattern on 09 (material transport pill over stage, no `▶ 0:07` / `9:16 1080×1920` badges spec §4-09 asks for). |
| QA-C-07 | 08 Mix | **Header + waveform off-spec.** Left large-title `Mix & Master` (34) + `Export` back-label + track subtitle, title repeated in master card; ref/spec: centred wordmark nav, panel `title1`. Waveform bars white @0.8 (spec grey `#98989F` ~70%) plus a second teal EQ-activity chart and explanatory titles — analytic overlay feel, extra teal fills alongside selected chip + switches + primary (§1.2: two teal fills = one is wrong). EQ "curve" is two 10-band bar charts, not the teal curve line of ref 08. |
| QA-C-08 | theme | **`iridescent` not deleted** (§1.1/§5 step 1): teal ramp retained in `theme.ts` and used by `RecordButton`; editor also keeps a decorative teal `SweepOverlay` gradient animation (§1.5: no decorative animation, no gradients). Also missing spec tokens `title1`, `track`, `waveformDim` — screens improvise (e.g. panel titles at `title2` 22 instead of 28). |

### P2 — minor-major

| ID | Screen | Defect |
|---|---|---|
| QA-C-09 | 07 Edit | Header is `Edit` + `N cuts · 0:18`, not `MVMT Studio` + `Edit` subtitle (§4-07); three trailing actions (undo/redo/share) vs §3.6 one max — existing actions, but crowded vs ref. |
| QA-C-10 | 07 Edit | Tab row: 15pt/500 gray, underline 80% of tab width; spec 17pt, underline = label width (§3.2). Local palette drifts from tokens: `GRAY #8E8E93` ≠ `#98989F`, hairline `rgba(255,255,255,0.12)` ≠ `0.08`. |
| QA-C-11 | 07 Look tab | Sliders hidden behind picker + Adjust disclosure (7 sliders once open; spec max 2–3 visible, ref shows Contrast/Warmth directly); preset picker row is `card` on `card` panel — same surface, hairline only, reads flat/invisible vs spec `elevated`. Nested `Pressable` (Reset inside Adjust row) risks tap conflict. Values as `%`, ref `+12/+08` (Warmth already signed). |
| QA-C-12 | 07 Timeline | Boxed card with border + header row + 9pt ruler/labels + hint sentence; ref/spec: full-bleed strip on black, time captions at ends. Speed badge is an extra teal fill. |
| QA-C-13 | 07 Edit | Speed/transition/rhythm are dropdown pickers, not chip rows (§3.4 speed chips); selected-cut panel adds title + time-range caption + hint text (bloat). |
| QA-C-14 | 08/09 | Screen padding drift: Mix scroll `paddingHorizontal: md` (12), Export stage `marginHorizontal: md` (12), editor sections `lg` (16) vs spec `screenPadding` 20. Panel radius `sheet` token is 24 vs spec 20 (theme + all panels). |
| QA-C-15 | 09 Export | Teal text buttons `Cancel` / `Back to Editor` / `Done` / `Try again` violate §1.2 (teal text only sheet Done / primary-exit glyph). Stage play glyph teal-on-white is a second accent moment. Chip labels 17pt headline vs spec subhead 15; chips ~42pt tall (<44 target). |
| QA-C-16 | 07/08/09 | Primary heights ~53–54pt (padding-derived / `minHeight: 54`) vs spec 56; editor empty-state primary is a shrink-wrapped pill, white-on-teal, ~42pt. |
| QA-C-17 | 07 Edit | Preview sizing: width capped by screen but height not recomputed (`previewWidth`/`previewHeight`, editor.tsx ~954) — on narrow/short viewports the frame aspect can diverge from 9:16. Verify on device; not provable from code alone. |

### P3 — polish

| ID | Screen | Defect |
|---|---|---|
| QA-C-18 | 07 | Preview radius 14 vs spec `lg` 16; play/history buttons 36–40pt (hitSlop compensates, glyph targets <44). |
| QA-C-19 | 08 | A/B labelled Original/Processed chips, not A/B segmented — clearer than ref, keep; note only. Play button 64pt white/teal ring matches ref well. |
| QA-C-20 | 09 | `Auto volume` casing vs ref `Auto Volume`; empty-state primary buttons shrink-wrap instead of full-width. |
| QA-C-21 | theme | Token drift: `material` 0.78 vs spec 0.72, `labelTertiary` 0.55 vs 0.6. Old-hex grep: only lyrics colour swatches (`#F4F1E9`/`#101114` in `LyricsPanel.tsx`, `lib/lyrics.ts`) — user-chosen lyric colours, spec-exempt overlay system; document as the grep exception. |
| QA-C-22 | 07/08/09 | Hint/caption copy is long everywhere (Mix stage hints, Export toggle subtitles, editor captions) — spec footnote subtitles are one short line; text volume is what makes these read bloated even where layout is close (09). |

### What already matches (audit-passed elements, device pending)

Black `#000` stage, `#1C1C1E` panels, `#2C2C2E` elevated, teal `#00C2D1`,
white slider thumbs with teal fill (Look/Mix), white tab underline, native
teal switches, selected-clip/take 2pt teal outlines, white timeline
playhead, 9:16 preview (not mockup landscape), Export primary pinned in an
action band with in-place progress, Mix A/B + Use in Project real, no
score/reason chips, no dead mockup controls.

---

## Critic-2 (engineering/regression, read-only, 2026-12-24)

Scope: uncommitted `git diff` vs HEAD `7031129` (~52–55 files; tree was
still changing under concurrent agents during this pass — re-verify line
numbers before acting). `npx tsc --noEmit` clean at time of check.
Severity: P0 ship-blocker · P1 major · P2 minor · P3 polish/risk-note.

### Clean (verified, no action)
- **Sync/shuffle logic untouched:** zero diff lines mention
  `syncAdjustFrames`, `syncOffsetSeconds`, `syncConfidence`, or
  `preroll`; `src/lib/shuffle*.ts`, `edl.ts`, `analysis.ts`,
  `editModes.ts` are not in the diff. Shuffle UI moved
  (`editor.tsx` tab row) but `handleShuffle`/frequency wiring is
  byte-identical logic.
- **No-Look = no grade intact:** `looks.ts` untouched; `LookPanel.tsx`
  diff is styles only; `resolvedLook` still flows to preview request.
- **Camera stays clean:** no song title/artist added to
  `record.tsx` (grep: no `track.title` render); musical-notes picker
  unchanged. Record centre teal, timer icon-only.
- **Navigation:** every `router.push/replace` target
  (`/project/{record,editor,export,mix-master}`, `/projects`,
  `/settings`) has a route file; `project/extra-styles` route, screen,
  lib, tests, and sample asset deleted; no `src/` import of
  `extra-styles/` remains. Legacy stored fields stripped at load
  (`StudioContext.tsx:74-92`), incl. song-library entries.
- **Preview fps/canvas change is preview-scoped:** export requests
  never pass through `previewRenderRequest`
  (`NativePreview.tsx:67-85,132`); clip seconds unchanged, 30-grid
  boundaries land on the 60 grid.

### Findings
- **P1 — Fast/rhythm modes: no fix in this diff.** Jaizon reported
  fast/rhythm modes don't work for video cuts (2026-12-24), but
  `src/lib/editModes.ts` and `handleApplyMode`
  (`editor.tsx:676-706`) are untouched; the only change is moving the
  picker into the Edit Modes tab (`editor.tsx:1476-1498`). If the bug
  is in apply/commit/re-anchor, it ships unfixed. Needs either the
  actual fix or an explicit "not in this change" note + device repro.
- **P2 — Preview 60fps floor reintroduces a reverted shape.**
  Native `max(frameRate,60)` was reverted with the Edit-screen crash
  fix (`MvmtCompositorModule.swift:1422`); the JS floor
  (`NativePreview.tsx:72`) reaches the same `frameDuration=1/60`
  composition, now also for the record calibration preview. May be
  fine (crash cause may have been elsewhere), but it is unproven
  until device-tested with a Look on a 4K project; 1080p graded
  preview is a straight 2x compositor load (canvas cap doesn't help
  at/below 1080×1920).
- **P2 — Dead Extra Styles native surface remains.**
  `extraStyleSceneHandle` still on `CompositeRequest`
  (`modules/mvmt-compositor/src/index.ts:267-278`), full
  `ExtraStyleScene*` API + wrappers (`index.ts:501-603,1049-1210`),
  and 46 `ExtraStyle` references in the Swift module. Nothing in
  `src/` can set the handle any more, so it's inert — but it keeps
  the scene compositor reachable in the binary and contradicts
  "removed". Delete or explicitly ledger as deferred native cleanup.
- **P3 — Stale comment:** `editor.tsx:97` still says "Project / Extra
  Styles stay secondary collapsibles below" (fixed in a later
  concurrent edit to "Project stays…" — re-check).
- **P3 — Home gear duplicates Settings tab:**
  `(tabs)/index.tsx:95-100` adds a settings gear the spec (§0.7)
  said to omit. Works, but it's the mockup error D-002.
- **P3 — Front-flash dimmed by new scrims:** scrims render after the
  front-flash overlay (`record.tsx:1420` vs `1438-1439`), so the
  screen-flash is darkened 45%/72% at top/bottom edges — less light
  on the subject. Move scrims below the flash overlay.
- **P3 — `onAccent` white on teal:** `theme.ts:37` white-on-`#00C2D1`
  primary labels (~2.2:1) vs spec §3.4 black-on-teal except Shuffle;
  also makes the selected check invisible on the `#F4F1E9` lyric
  swatch (`LyricsPanel.tsx:1180`, check colour = `colors.onAccent`).
- **P3 — Balanced/Small parity inversion (accepted, note only):**
  editor preview now 60fps/up-to-1080×1920 while those exports are
  30fps smaller files; preview looks better than the file. Export
  caption must stay truthful about tier fps.

## Validator — independent release validation (2026-12-24 08:42–08:47 UTC / 01:42–01:47 MST)

Run against a **live, concurrently-edited tree** (parallel agents active:
`git status` grew ~35 → 67 entries during the run; `editor.tsx` modified
08:46:42Z mid-lint, `Sheet.tsx` 08:43:58Z, this ledger 08:44:56Z).
Results below are a timestamped snapshot, not a quiescent-tree verdict;
re-run once edits settle before treating as release gate.

| Check | Time (UTC) | Result |
|---|---|---|
| `npm run test:shuffle` | 08:42:09–08:42:27 | ✅ PASS — 11/11, exit 0 |
| `npm run test:edl` | 08:42:27–08:42:51 | ✅ PASS — 46/46, exit 0 |
| `npm run test:lyrics` | 08:42:51–08:43:15 | ✅ PASS — 65/65, exit 0 |
| `npm run test:library` | 08:43:15–08:43:28 | ✅ PASS — 4/4, exit 0 |
| `npm run test:mixmaster` | 08:43:28–08:43:42 | ✅ PASS — 46/46, exit 0 |
| `npx tsc --noEmit` | 08:43:45–08:44:39 | ✅ PASS — exit 0, no output |
| `npx expo lint` | 08:44:43–08:47:25 | ❌ FAIL — exit 1, 1 error + 1 warning |

Tests total: **172/172 pass, 0 fail/skipped.**

Lint findings (exact, first/only):
- **Error** `src/components/Sheet.tsx:44:7` `react-hooks/set-state-in-effect`
  — `setRendered(true)` called synchronously in `useEffect`.
- **Warning** `src/app/project/editor.tsx:969:9`
  `@typescript-eslint/no-unused-vars` — `shuffleFrequencyLabel` assigned
  but never used. (File was being edited during lint, mtime 08:46:42Z;
  may already be transient/in-progress.)

Note: `test:looks` exists in `package.json` but was not in this
validator's assigned set and was not run. No code edits made by validator.

---

## Motion-1 — record / transitions (2026-12-24)

Calm, UI-thread motion only; no capture, sync, shuffle, or navigation
logic touched. Dependencies: existing only — `react-native-reanimated`
4.7.1 + `react-native-gesture-handler` ~3.3.0 already in
`package.json`; **no `expo-haptics` installed, none added** (no haptic
feedback in this pass). Progress arc uses existing `react-native-svg`.

- **Countdown / count-in scale-pop** (`record.tsx` `CountdownPop`):
  each number remounts keyed by value, settles 1.18→1 scale + fade on
  a soft spring (damping 17, stiffness 260). Label stays static.
- **Record ring progress fill** (`RecordButton.tsx` + `record.tsx`):
  teal SVG arc over the white ring fills clockwise from 12 o'clock
  with song-part progress — `elapsed / regionEffForLabel.lengthSeconds`,
  the same pair the recording pill prints; `null` (not recording / no
  region length) fades the arc out and the ring stays plain. Elapsed
  samples at 10Hz; the arc interpolates 120ms linear on the UI thread
  so the fill moves at display rate with no extra JS renders. New-take
  restart snaps empty while faded out (no backwards sweep).
- **Take fly-to-rail / rail enter** (`record.tsx`): rail tiles enter
  `FadeInLeft` spring (damping 22, stiffness 240) — a newly landed
  take while the rail is open, and the rail-opening gesture for
  existing tiles. With the rail collapsed, the bottom-left last-take
  thumbnail pops into its slot keyed by take id (scale 0.8→1, +6pt
  rise, 300ms) so a saved take visibly lands.
- **Delete take shrink + gap-close** (`record.tsx`): tile exits
  scale 1→0.8 + fade (200ms Keyframe); every rail cell (collapse,
  import, tiles) carries a `LinearTransition` spring
  (damping 24, stiffness 260) so siblings close the gap. Deletion
  itself is still immediate — only the departure animates.
- **Tab icon bounce + fade-slide** (`(tabs)/_layout.tsx`): focused
  glyph settles 0.86→1 scale / +2pt drop on a lightly under-damped
  spring (damping 15, stiffness 320, one small overshoot); scenes
  cross-fade-slide via `animation: 'shift'` + spring `transitionSpec`
  (damping 30, stiffness 280).
- **Push parallax: not done.** It lives in the root Stack
  `screenOptions` (`src/app/_layout.tsx`, currently `animation:
  'fade'` globally, `slide_from_bottom` for editor/export/mix-master),
  outside Motion-1's file scope. Cheap follow-up if wanted: native
  iOS push (`animation: 'default'`) is what gives the previous-screen
  parallax; changing it is a navigation-feel decision, not a reskin.
- **Reduce Motion**: live `AccessibilityInfo` state
  (`isReduceMotionEnabled` + `reduceMotionChanged` listener) in
  `record.tsx` and `(tabs)/_layout.tsx` gates every pop/spring/scene
  shift (tab animation → `'none'`); layout builders also carry
  `ReduceMotion.System`; `RecordButton` uses Reanimated's
  `useReducedMotion` (morph + arc instant — the arc still tracks
  progress, as a progress indicator, without smoothing).

Verified: `npx tsc --noEmit` run four times during the pass — zero
errors in the three Motion-1 files each time; the tree as a whole did
not pass because parallel in-flight edits in unrelated files
(`src/lib/asyncGuard.ts`, `src/lib/persistence.ts`, `LookPanel.tsx`,
`LyricsPanel.tsx`, `editor.tsx`, `TimelineStrip.tsx`) were mid-change. Re-run tsc
once the tree settles. No simulator here: feel (spring weights, arc
legibility over bright footage, exiting-tile behaviour when the rail
closes mid-delete) needs Jaizon's on-device verdict.

---

## Motion-brainstorm (2026-12-24)

Music-native transitions beyond the Motion-1..3 list. Eight ideas
evaluated against: calm dark-editor direction, 60fps (UI-thread
transform/opacity only, existing Reanimated + react-native-svg, no
new libs), Reduce Motion, and the hard rules (shuffle timing/sync
untouched, preview == export parity, camera clean, ≤5 groups).

| Idea | Verdict | Why |
|---|---|---|
| Shuffle slot-machine settle | **Implemented** | Cuts drop last 7pt + fade, 26ms stagger (cap 10), 280ms ease-out when a new cut lands. Trigger reuses editor `sweepKey` (shuffle / single-take / loop only — trim/scrub/selection never retrigger). Wraps the memoised `ClipSegment`, so the perf refactor's memo still holds. |
| Record count-in metronome ring | **Implemented** | 148pt ring around the count-in number; teal arc drains linearly per 500ms beat (120 BPM click), empty on the downbeat that starts the take; 2% pulse per click (number already pops via CountdownPop — kept small so they don't double). Count-in only, not the camera timer. |
| Lyric line rise on beat | **Implemented (panel variant)** | Current line row in LyricsPanel rises 3pt as playback reaches it, settles back after; suppressed on the selected/edited row so text never moves under the finger. Overlay variant rejected: JS-only motion there would break preview == export parity. |
| Export waveform fills | Deferred | Built, then removed before landing: Motion-3's export progress ring landed in parallel, and ring + waveform = two progress indicators bloating the action band. Revisit only as a replacement for the ring, not an addition. |
| Beat-grid timeline pulse | Rejected for now | The grid is an assumed 120 BPM (`src/lib/analysis.ts`, no beat detection) — pulsing to it would lie about the song. Revisit if real beat/downbeat detection lands. |
| Waveform→timeline morph | Deferred | Shared-element morph across Record→Editor needs transition infrastructure the app doesn't have; layout-thrash risk against the calm direction. |
| Take cards fan like vinyl | Deferred | Rail tiles already got entering/exiting/layout springs in parallel; a fan rotation would clip/occlude thumbnails in the narrow rail and fight tap targets. |
| Look film-strip scrub | Deferred | LookPanel is a vertical preset list (getting CALM_SPRING in parallel); converting to a horizontal film strip is a redesign, not a motion add. |

Implementation: all three in new `src/components/ui/musicMotion.tsx`
(`ShuffleSettle`, `CountInRing`, `CurrentLineRise`); wiring is
2 prop lines in `editor.tsx` (`settleKey={sweepKey}`, both strips),
the `settleKey` prop + wrapper in `TimelineStrip.tsx`, ring wrap in
`record.tsx` count-in overlay, row wrap in `LyricsPanel.tsx`.
Reduce Motion: every animation lands instantly on its final state
(settle = no offset/opacity dip, ring arc steps per beat with no
pulse, line rise = no offset; now-dot/teal timing still mark the
line). No shuffle/sync/EDL/preview/export logic touched; no new
controls, groups, or copy.

Verified: `npx tsc --noEmit` run three times — zero errors in
Motion-brainstorm files/lines each time (`settleKey` is recognised
in the editor's TimelineStrip prop types); whole-tree runs blocked
by parallel in-flight refactors (SegmentedControl generics,
asyncGuard, tickStore/playbackStore prop migration, transition
markers) — same caveat as Motion-1 above, re-run once the tree
settles. `npx eslint src/components/ui/musicMotion.tsx` clean. No simulator: settle stagger feel,
ring legibility over bright footage, and line-rise subtlety need
Jaizon's on-device verdict (`audit-passed` at best, not
device-verified).

---

## Motion-3 — picker / export / sliders / projects (2026-12-24)

Scope: song-picker waveform + handles (`AudioRegionPicker`), Look
sliders (`LookPanel` — no shared slider component exists, so per
scope the Lyrics/Mix sliders are untouched), export progress +
completion (`src/app/project/export.tsx`), project grid press
(`src/app/(tabs)/projects.tsx` — there is no `projects/index` route),
plus one shared token: `CALM_SPRING` in `src/components/ui/motion.tsx`
(damping 26 / stiffness 240 / mass 1, ζ≈0.84, `ReduceMotion.System`).
No logic change except the requested snap itself (below); no new
controls, groups, or copy; shuffle/sync/EDL/preview/export untouched.

- **Waveform draw-in:** bars grow left→right on picker open and on
  track switch (shared 0→1 progress, 560ms ease-out cubic, per-bar
  stagger in a new `WaveBar`; scaleY-from-centre + fade). Real peaks
  landing later swap heights without re-triggering. Reduce Motion:
  progress set to 1 instantly, bars static.
- **Handle magnetic snap:** within ~4pt of a whole second, a song
  edge, or the other handle's minimum-region stop, the dragged
  start/end (or moved window start) lands exactly on it; outside
  that radius values are untouched, so fractional placement still
  works, and every pre-existing clamp still applies after the snap.
  **No haptic:** `expo-haptics` is not a dependency (confirmed in
  `package.json`; `src/lib/announce.ts` documents the deliberate
  no-`Vibration` stance), so snap engagement instead pulses the
  active handle's scale once per target on `CALM_SPRING`. Adding
  expo-haptics later is a one-line swap at `noteSnap`.
- **Slider thumb grow + value bubble (LookPanel `LookSlider`):**
  while dragging, a value bubble rises above the thumb following its
  position (clamped to the track) and a teal halo ring grows around
  the thumb. The native community-slider thumb cannot be scaled
  (tint only), so the halo is the "thumb grows" read; overlays are
  absolute + `pointerEvents="none"`, so panel layout never shifts,
  and they are hidden from accessibility (the slider itself carries
  the value). Draft/commit-on-release behaviour unchanged.
- **Export progress ring:** replaces the linear bar in the action
  band — same real monotonic whole-percent engine progress, percent
  in the ring centre, 350ms ease between updates, progressbar
  accessibility value preserved on the ring.
- **Success check draw:** completion `checkmark-circle` icon
  replaced by an SVG circle-then-check stroke draw (480ms + 320ms,
  check delayed 320ms), once on mount, decorative for VoiceOver
  (title + `announce()` carry the meaning).
- **Project thumbnail press expand:** the thumbnail image zooms
  1→1.045 inside its clipped frame on press-in (`CALM_SPRING`),
  settles back on release; cell opacity dips slightly. Navigation
  timing, long-press rename/delete, and the active teal outline are
  unchanged.
- **Reduce Motion everywhere:** draw-in and check render fully
  drawn, snap pulse / bubble rise / halo grow / thumbnail zoom are
  dropped (bubble and opacity feedback still appear instantly, as
  information rather than motion).

Verified: baseline `npx tsc --noEmit` was clean before this change.
After: scoped `npx eslint` on the five touched files clean; repeated
whole-tree `tsc` runs show **zero errors in Motion-3 files**, but the
tree as a whole does not currently typecheck due to parallel
in-flight refactors in other agents' files (`editor.tsx`,
`TimelineStrip.tsx`, `LyricsPanel.tsx`, `BackgroundPanel.tsx`,
SegmentedControl generics) — re-run whole-tree tsc once the tree
settles. Note a concurrent memo refactor of `LookPanel` merged with
the slider change mid-flight; the merged result (memo + bubble/halo,
commit via `paramKey`/`onCommitParam`) is what was linted/checked.
No simulator: draw-in feel, snap radius, bubble/halo alignment over
the native thumb, ring legibility, and thumbnail zoom subtlety need
Jaizon's on-device verdict (`audit-passed` at best, not
device-verified).

---

## Motion-2 — shuffle / editor (2026-12-24)

Reanimated (already a dependency) on the UI thread throughout; shared
springs from `ui/motion` (`TAB_SPRING` / `SHEET_SPRING`, both carrying
`ReduceMotion.System`), plus explicit `useReducedMotion` gates so
every animation lands instantly on its final state. No shuffle, sync,
EDL, preview-request or export logic touched — presentation only.

- **Shuffle re-deal stagger**: `ShuffleSettle` (musicMotion, landed by
  Motion-brainstorm as a 7pt drop / 26ms) upgraded to the Motion-2
  deal — segments flip up (`rotateX -55°→0`, perspective) and slide
  down into place left-to-right on a beat-ish **40ms stagger**
  (capped at 14, so a rapid cut finishes dealing inside a second),
  `TAB_SPRING`, fading in. Trigger unchanged (`settleKey={sweepKey}`:
  shuffle / single-take / loop only — trim, scrub, selection and
  take-swap never retrigger).
- **Reshuffle preview pulse**: the teal `SweepOverlay` gradient is
  removed; a new cut now pulses the preview frame (scale 1.015,
  150ms ease-out, spring back) on the same `sweepKey`. One motion
  language (deal + pulse) instead of deal + sweep.
- **Panel tab underline slides**: one absolute bar in the tab row
  springs between tabs (`TAB_SPRING`), fades out when all tabs are
  closed, snaps into place on first open (never slides in from the
  row edge); labels cross-fade gray→white on the same spring, press
  feedback via `usePressFeedback` (opacity only, row never moves).
- **Panel height spring + edit accordion with preview shrink**:
  `PanelAccordion` (editor.tsx) measures content and springs the
  clipped container height open / closed / between tabs
  (`SHEET_SPRING`); closing keeps the last content frozen and
  non-interactive until the spring lands. The Project section uses
  the same accordion (header inlined from `CollapsibleSection` with
  a rotating chevron). While any section is open in Edit, the
  preview shrinks to **84%** (top edge pinned, area height follows
  so transport/timeline rise) and springs back on close.
- **Look grade crossfade**: preset change dips preview-frame opacity
  to 0.45 (130ms) and back (280ms), so the native grade rebuild
  reads as a morph, not a pop. True dual-preview crossfade rejected:
  two native player items alive at once is not worth the crash risk
  for a grade swap. Slider/intensity drags don't fade (continuous;
  rebuild already tracks the finger).
- **Lyric karaoke sweep**: overlay karaoke highlight now ramps over
  120ms at word edges (opacity sweeps 0.45→1 once and stays
  sung-bright; emphasis scale eases in and back down) instead of
  jumping. Endpoints identical to the shared spec, and the native
  burn-in already interpolates its highlight scale (CA animation),
  so the ramp moves preview closer to export parity, not away.

Verified: `npx tsc --noEmit` and eslint on the touched files — zero
errors in Motion-2 code each run; whole-tree tsc/lint did not pass
because parallel in-flight edits in unrelated files (editor perf
wiring `LiveLyricsOverlay`/`TransportBar`/`RhythmModePicker`,
SegmentedControl generics, `lib/haptics`, `lib/edl.ts`) were
mid-change. Re-run once the tree settles. No simulator: deal flip
weight, pulse subtlety, 84% shrink, panel-spring feel and karaoke
ramp need Jaizon's on-device verdict (`audit-passed` at best, not
device-verified).

## Audio chop 0.1s — core logic (2026-12-24)

Per docs/audits/audio-chop-precision.md: the model was already float
seconds end-to-end, so no schema change/migration — old projects
(whole-second or fractional, durationSeconds null) load unchanged
via persistence's raw-float sanitize, and snap to the grid only on
their next region write.

- **New `src/lib/audioRegion.ts`** (pure, Node-testable):
  `REGION_STEP_SECONDS = 0.1`, `MIN_REGION_SECONDS = 1` (product
  floor kept, not a precision limit), `quantizeRegionSeconds`
  (nearest tenth, `round(x*10)/10`, -0 -> 0, non-finite -> 0),
  `formatRegionTime` ("m:ss.d", quantize-first; sibling of theme
  `formatTime`, whose whole-second contract is untouched),
  `clampRegion` (quantized, in [0, duration], min-length repair
  extends end first then pins true end + pulls start back floored
  to grid; track < 1s -> whole track; invalid duration -> {0,0}),
  `regionToFrames` (0.1s = exactly 3 frames at 30fps, zero loss),
  `nudgeRegionEndpoint` (moved handle stops at the other; other
  endpoint never moves). Audit name mapping: `CHOP_STEP` ->
  REGION_STEP_SECONDS, `formatTimeTenths` -> formatRegionTime.
- **True-end preservation:** an end reaching the track end stays
  exactly `trackDurationSeconds` even when it isn't a clean tenth
  (187.37, not 187.3/187.4) — the end is off-grid only when pinned
  to the true end; stepping back off it lands on the readout grid
  (187.37 - 0.1 -> 187.3). Storage caveat: stored model is
  start + durationSeconds quantized on write, so the picker stores
  `durationSeconds: null` ("to the end") when end == duration to
  keep the true end exact.
- **Quantize choke point:** `StudioContext.setTrackRegion` now
  quantizes start/duration to 0.1 on write (null stays null, min-1
  clamp kept). This deliberately overrides the audit's
  picker-boundary-only suggestion per coordinator brief — it is the
  single write path (all other writers are {0, null} resets in
  createEmptyProject/setTrack, or persistence load). Picker drag
  writes therefore also dedupe to distinct tenths.
- **Precision audit:** no downstream floor/round-to-second on
  region values — effectiveRegion, record seek/length, editor,
  shuffle sectioning (buildSections float), lyrics song-frame
  pinning, and EDL secondsToFrames (round(s*fps)) all tolerate
  tenths exactly. The only precision-hiding spots were display/
  input: theme formatTime (floors; picker readouts now use
  formatRegionTime via UI agent) and the picker's whole-second
  magnetic snap (UI agent retargeting). Nothing else fixed.
- **Tests:** `tests/audio-region.test.cjs`, 14/14 pass via
  `npx tsc --ignoreConfig src/lib/audioRegion.ts --outDir
  tests/.build-audioregion --rootDir . --module commonjs --target
  ES2022 --skipLibCheck && node --test tests/audio-region.test.cjs`.
  Coordinator to add script:
  `"test:audioregion": "tsc --ignoreConfig src/lib/audioRegion.ts --outDir tests/.build-audioregion --rootDir . --module commonjs --target ES2022 --skipLibCheck && node --test tests/audio-region.test.cjs"`
  (and `tests/.build-audioregion/` to .gitignore, alongside the
  other .build-* entries).
- Verified: scoped eslint on audioRegion.ts + StudioContext.tsx
  clean (one pre-existing exhaustive-deps warning from concurrent
  haptics work); whole-tree tsc shows zero errors in these files
  (40 errors elsewhere from in-flight swarm files, incl. missing
  lib/haptics). No simulator: on-device chop feel is the UI
  agent's / Jaizon's verdict.

## Haptics — screens wiring (2026-12-24)

Per `docs/audits/haptics-map.md` (P0 first) using `src/lib/haptics.ts`
exports; map meanings: tap=`hapticSelection`, tick=`hapticTick`,
thud=`hapticImpact('medium')` (dedicated `hapticRecordStart/Stop`,
`hapticShuffle`), plus success/warning/error. **No haptics during an
active take:** `hapticRecordStart` fires at the top of
`beginRecording` (before capture), `setRecordingActive(true)` with
`setRecording(true)`, gate released + `hapticRecordStop` in
`landRecordedTake` (capture already ended on both paths), released
with `hapticError` on native-start / native-stop / expo-recordAsync
failures, and released on record-screen unmount so it can never latch.
No double-firing: `SegmentedControl` fires selection centrally, so
screen handlers behind it (cut pace, transition direction/continuity)
stay silent; `PrimaryButton` has no default haptic (map §3.9), and
TransitionInspector's Apply-to-all button stays silent because the
editor's `handleApplyTransitionToAll` thuds.

| Surface | Sites |
|---|---|
| Record (`record.tsx`) | record start/stop + gate (above); selection: torch, flip, takes-rail take select, zoom preset / timer / count-in chips (change only, panels hidden while recording); success: track picked; error: track-pick failure, import-video failures (4 exits, one per attempt), capture start/stop failures; warning: record with no track, forward with no takes; impact-medium: delete-take confirm |
| Editor (`editor.tsx`) | `hapticShuffle` on shuffle land (+ warning on empty build); selection: panel tab switch, cut select, switch-take chip, speed chip, transition marker select, trim/transition-drag release-commit, undo/redo, watermark switch; impact-medium: edit-mode apply, transition apply-to-all; warning: blocked edit-mode applies (4). No editor-owned sliders exist (Look/Lyrics/Background panels own theirs) |
| Export (`export.tsx`) | impact-light on render start; success/error paired with `announce()` on render done/failed (cancel stays silent); selection: local ChipRow quality/target-size (change only), cancel, share; success/error: save-to-Photos |
| TransitionInspector | selection: kind pick (change only), duration preset chip, Auto/jump-cut switches, slider release-commit; tick: slider detents quantized (3 frames duration / 5% intensity, ref math, no per-event firing) |

Deferred: countdown/count-in per-beat ticks (map P1; mic-bleed risk
§7, beeps already cue — device verdict first); single-take
passthrough thud (fires from an open effect — no mount/passive
haptics); trim/scrub drag detent ticks (TimelineStrip-owned);
export-with-no-cut / nothing-to-undo warnings (buttons are disabled
in those states, so unreachable). Verified: `tsc` clean in
record/export/TransitionInspector; editor shows only swarm-transient
SegmentedControl-generic errors at the cut-pace usages (not haptics
hunks); eslint clean on record/export/TransitionInspector, editor
lint errors are pre-existing swarm mid-refactor names. Feel needs
Jaizon's on-device verdict.

## Audio chop 0.1s — picker UI (2026-12-24)

`src/components/AudioRegionPicker.tsx` only (TrackSheet untouched),
against core `src/lib/audioRegion.ts` + `src/lib/haptics.ts` and
`docs/audits/audio-chop-precision.md`:

- **Quantize choke point:** `storeRegion` runs every path (drag,
  tap-to-centre, steppers) through `clampRegion`; an end pinned to
  the song's true end stores `durationSeconds: null` so a non-tenth
  duration stays exact. Drag endpoints are pre-clamped so
  clampRegion's min-length repair can never move the other handle.
- **Readouts:** start/end/length in tenths via `formatRegionTime`
  (tabular nums, fixed 58pt value width — no jitter). Endpoint
  values are VoiceOver-adjustable (±0.1 increment/decrement).
- **Steppers:** ±0.1s per tap (`nudgeRegionEndpoint`), ±1s on
  long-press (release-press swallowed); tick haptic for 0.1, snap
  haptic for 1s, silent when clamped at a stop. Labels say so.
- **Snap retarget (audit):** whole-second magnetism REMOVED — it
  fought 0.1 placement. Snap targets are only song edges and the
  min-region stop, radius 0.04s. Landing exactly on a whole second
  / edge / stop still gets `hapticSnap` + the handle pulse; every
  other 0.1 boundary crossed while dragging gets `hapticTick`.
- **Zoom:** one extra control, a Full|Region segmented pill in the
  footer (default Full, `hapticSelection` on switch). Region view
  frames region + ~25% padding each side (clamped/shifted at song
  edges), 64 bars resampled from the visible slice of the raw
  120-bucket peaks (stand-in likewise), mini position indicator
  (teal window + white region) under the waveform. The window is
  captured state frozen during drags (drag math snapshots the
  visible range), re-framing after drag/nudge only when the region
  nears its edge; uri-tagged so a track switch unzooms. Note: a
  full-song region zooms to the full song — shrink first (steppers
  are exact from full), then zoom. Peaks stay 120 buckets
  (waveform.ts is core-owned); a short region's zoom slice upsamples
  few buckets, so bars are blockier than the drag precision.
- **Geometry fix (audit):** bars/window/handles/bubble/gesture now
  share ONE measured track view with the 8pt inset as margin
  OUTSIDE it, positions in points from the visible range. The old
  %-of-padded-wrap window vs padded-width gesture x put handles
  seconds from the finger on long songs. Grab zone ±22pt, nearest
  handle wins on overlap; active handle scales 1.18 with a white
  ring; value bubble (m:ss.d) rides above the active handle.
- **Preview:** stop poll 150ms → 30ms so the auditioned exit is
  trustworthy at 0.1s; play/stop behaviour otherwise unchanged.
- Stale comments updated (±1s steppers, "expo-haptics is not a
  dependency").

Verified: eslint clean on AudioRegionPicker; whole-tree
`tsc --noEmit` zero errors in AudioRegionPicker/TrackSheet
(remaining errors in editor.tsx/LyricsPanel/TimelineStrip are
swarm-transient, other agents' files). No simulator: drag feel,
haptic density at 0.1 crossings, bubble placement and zoom framing
need Jaizon's on-device verdict.

## Haptics core (2026-12-24)

Foundation per `docs/audits/haptics-map.md` (P0 semantics first) —
call sites are wired by their owning agents against this API.

- **Dependency:** `expo-haptics ~58.0.8` via `npx expo install
  expo-haptics` (SDK 58-matched; docs recommended version is
  ~58.0.8). No config plugin / `app.json` entry needed or added —
  the package ships no plugin; its only configuration is the
  Android `VIBRATE` permission, added automatically (app is
  iOS-only). Native module: needs a fresh sideloaded build to
  feel anything.
- **`src/lib/haptics.ts`** — single choke point, exact exported
  names other agents import, implementing the map's five meanings
  underneath (mapping documented in the file header):
  `hapticSelection` = tap (`selectionAsync`); `hapticTick` /
  `hapticSnap` = tick (`impactAsync(Light)`, each throttled to
  ≥60ms on its own clock so a snap right after a detent tick
  still lands); `hapticImpact('light'|'medium'|'heavy')` =
  tick / thud / reserved-Heavy; `hapticShuffle`,
  `hapticRecordStart`, `hapticRecordStop` = thud
  (`impactAsync(Medium)`, single commit feel, no sequenced
  buzz); `hapticSuccess` / `hapticWarning` / `hapticError` =
  notification Success/Warning/Error. Rigid/Soft unused.
  All fire-and-forget, never throw (wrapped, rejections
  swallowed), no-op off iOS.
- **Recording gate (hard rule):** `setRecordingActive(active)` —
  while a take captures, every haptic is suppressed except
  `hapticRecordStart`/`hapticRecordStop`, which are not gated
  because the caller fires start BEFORE capture begins and stop
  as recording ends. Record screen owns the wiring.
- **System setting:** iOS Sounds & Haptics > System Haptics off
  (and Low Power Mode) suppress Taptic output at OS level;
  expo-haptics/UIFeedbackGenerator requests simply do nothing,
  also while the iOS Camera or dictation is active (SDK 58
  docs). No JS-readable flag exists for the System Haptics
  setting — relied on OS behaviour + the in-app toggle.
  Reduce Motion does not gate haptics.
- **Toggle:** Settings > Feedback > "Haptic feedback"
  (hairline `ToggleRow`, dark-editor style), default ON.
  State in `StudioContext` beside `metronome`
  (`hapticsEnabled`/`setHapticsEnabled`, in both split
  contexts), persisted as optional `prefs.haptics` in
  `PersistedProjects` (sanitiser-safe; old files omit it →
  ON) since neighbouring global prefs are session-only.
  Hydration pushes the persisted value into the haptics module
  flag on app start; the setter syncs the flag synchronously
  so flipping ON fires one proof `hapticSelection()`, OFF
  fires nothing.
- **Stale comments:** `src/lib/announce.ts` updated (haptics
  pair with announcements, never replace them; RN `Vibration`
  still banned). `AudioRegionPicker.tsx` was another agent's
  file — its stale "not a dependency" comment was already
  replaced by its owner with live `hapticTick`/`hapticSnap`
  wiring; not edited here. Note: that file's comments call
  the snap haptic "stronger" than the tick — per the map
  (which wins on intensities) both are Light `tick`; only the
  throttle clock differs. Align the comment or re-decide
  intensity after device testing.
- Verified: whole-tree `npx tsc --noEmit` clean (an earlier
  run showed only swarm-transient errors in
  editor/LyricsPanel/TimelineStrip/edl, none in haptics
  files); `npx eslint` clean on `haptics.ts`, `announce.ts`,
  `persistence.ts`, `settings.tsx`, `StudioContext.tsx`.
  No simulator: Medium-vs-Heavy for record, tick density,
  and zero-haptics-during-takes need Jaizon's on-device
  verdict in the next sideloaded build.

## Scoreboard — bar + inventory (2026-12-24)

Full system in `docs/SCOREBOARD.md` (scorekeeper-owned; the scorekeeper
never scores, and no implementer scores their own item). Summary:

- **Bar:** every item scored 0–10 on Fidelity, Visual quality, Perf,
  Stability by independent QA + an adversarial critic (board axis = lower
  of the two; overall = mean of axes). **PASS = overall ≥ 9.0 AND no axis
  < 8.0 AND zero open P0/P1**, on evidence at the required tier. Otherwise
  ITERATE (scored, below bar), UNVERIFIED (missing evidence named), or
  BLOCKED (blocker named).
- **Evidence ranked:** device (Jaizon's iPhone) > CI build > fresh web
  render vs reference > tests passing > code audit > agent report
  (**report alone = no score**). Caps: audit-only ≤ 7.9/axis; web render
  Fidelity/Visual ≤ 8.9; CI-only native Stability ≤ 8.9 — so screens,
  haptics, masking picture and preview fps cannot PASS without a device
  build (Swift also needs green CI first). Uncompiled Swift / no device /
  in-flight feature = UNVERIFIED with the exact missing evidence, never a
  passing score on claims.
- **Inventory: 34 items** — 10 reference screens (S01 Studio, S02 Projects,
  S03 Song Picker, S04 Record, S05 Takes, S06 Shuffle, S07 Edit,
  S08 Mix & Master, S09 Export, S10 Settings) + 24 features/engine
  (F01 fast modes, F02 Extra FX removal, F03 preview fps, F04 haptics,
  F05 0.1s chop, F06–F09 masking edge/temporal/precompute/engine,
  F10 moving posters, F11 poster, F12 stencil, F13 cartoon locations,
  F14 animated loops, F15 aspect/framing, F16 32 transitions with per-kind
  checklist, F17 Auto, F18 inspector, F19 markers, F20 motion,
  F21 engine hardening, F22 robustness, F23 perf, F24 shared
  components/tokens).
- **State at creation (2026-12-24 09:33 UTC, HEAD `7031129`, tree dirty,
  swarm in flight): all 34 items UNVERIFIED, no scores awarded.** Only
  pre-counted defects carried in: masking F09 = 5 P0 / 9 P1 per
  `docs/audits/person-masking-qa.md` (recount required). In-flight:
  S01–S07/S09/S10, F01, F04, F06–F10, F13–F16, F18, F19, F21, F23, F24.
  Landed in tree awaiting score: S08, F02, F03, F05, F11, F12, F17, F20,
  F22 (part). "Landed" confers no score.
- **Re-score protocol:** poll the tree first (commands in SCOREBOARD §5);
  fresh renders/tests/CI/device evidence every iteration (no reused
  renders after a fix); scorer ≠ implementer; any score change requires
  new evidence cited + delta stated; history is append-only
  (SCOREBOARD §6); code changing after a score reverts the row to
  UNVERIFIED (stale). Scorer submission template: SCOREBOARD §4.

## Haptics — components/tabs call sites (2026-12-24)

Implemented per `docs/audits/haptics-map.md` (map wins on meaning;
brief's exported names from `src/lib/haptics.ts`: selection=tap,
tick/snap=detent, impact('medium')=thud, success/warning/error).
No haptics on mount/render; change-only guards on every selection;
detents quantized in refs/closures before calling (core throttles
tick/snap to ≥60ms). No visual or accessibility-label changes.

| Surface | Wired |
|---|---|
| Tab bar `(tabs)/_layout.tsx` | selection on tab switch only (`tabPress` + `!navigation.isFocused()`, re-tap silent) |
| Studio/Projects tabs | hero/grid project open selection; long-press actions impact('medium'); rename selection; delete warn on Alert + impact('medium') on confirm |
| SegmentedControl | selection on segment change only — single source for all tab rows (Lyrics tabs/background/position inherit; screens must not double-fire) |
| DropdownPicker | selection on option pick only (none on open; action lists always count) |
| CollapsibleSection / Lyrics StyleGroup | selection on toggle |
| TimelineStrip | cut select + transition select selection (change only); scrub crossing a cut boundary snap; trim tick per 0.5s cumulative (snap back at delta 0) + selection on release-commit; transition resize snap crossing 0.25/0.5/1s presets; a11y increment/decrement tick |
| LookPanel | preset pick selection (change only; picker/adjust open silent), Reset selection; sliders tick per 5%-of-range detent, snap at end stops + zero crossing, selection on release if moved |
| LyricsPanel | font/animation/category/swatch picks selection (change only), favorite + group toggle + switches (show/tap-sync/bold/outline) selection; detect start selection, success/error on settle (empty result = error), replace + delete-line warn on Alert + impact('medium') on confirm (no double start tap after confirm); line header tap-to-seek selection (not on TextInput focus); nudge steppers tick (central NudgeButton); tap-sync stamp tick, play/pause selection; hex apply selection / invalid warn; 5 sliders detent tick only (offset 3 frames + snap@0, size 0.01, width 0.02, outline 0.03, nudge 0.01 + snap@0), no release tap (live-commit) |
| ui/ProjectCard, ui/SectionHeader | card open selection, long-press impact('medium'), rename/delete-row selection; section action selection |

Deliberate skips (map §3.1/§3.9, commented in-file): PrimaryButton
and IconButton have NO default press haptic (callers decide —
shuffle/export/record already fire their own; verified PrimaryButton's
only current caller is EmptyState, Reshuffle/export/record are custom
screen buttons); Sheet backdrop/Done none (dismissal is its own
feedback); RecordButton none (record start/stop thuds belong to the
record screen around capture — a button press haptic would double-fire
and risk firing inside a take); Studio "New Video" custom primary
silent for the same PrimaryButton reason. No shared slider component
exists — LookPanel `LookSlider` and LyricsPanel inline sliders wired
in place; Aspect/Background/TransitionInspector/mix-master sliders
are other agents'/excluded files, not wired here.

Deferred P0 (all outside this ownership, other agents): record
start/stop (`project/record.tsx`), reshuffle land + export
success/failure (`project/editor.tsx`/`export.tsx`),
AudioRegionPicker `noteSnap` (excluded file). No P0 site lives in
components/tabs ownership.

Verified: scoped eslint on all touched files clean except one
pre-existing warning in TimelineStrip (`getState` exhaustive-deps,
concurrent refactor; that refactor also left `getState`
undestructured in TransitionMarker — whole-tree tsc shows that plus
pre-existing SegmentedControl-generic errors in editor/LyricsPanel
and an edl.ts error, none on haptic lines). Feel/intensity needs
Jaizon's on-device verdict in the sideloaded build.

- Person-masking P0s fixed 2026-12-24 (docs/audits/person-masking-qa.md "P0 fixes landed"): clips send takeId so the precomputed mask cache is actually found, live-mask cache keyed by clip identity+source time, export gates on mask preparation (visible wait, loud failure, never silently unmasked), per-side CIFilter slots/refiners in Transitions.swift, nil core span degrades to legacy composite instead of black; tsc clean, test:edl 64/64, Swift uncompiled here — device verdict pending.

## Bundled background asset resolution (2026-12-24)

- **Mechanism:** JS-side expo-asset, the watermark.ts pattern. A
  catalog entry's require()d `image` (still) or `video` (mp4/mov
  loop) module id resolves via
  `Asset.fromModule(id).downloadAsync()` → `localUri`
  (`resolveBundledAssetUri` in src/lib/backgrounds.ts, cached per
  module id, never throws, failures not cached), and
  `backgroundRequestForTake` sends it as the existing payload
  `uri` alongside `catalogId` + gradient pair + posterTitle.
  Native needed no catalog: Transitions.swift already loaded the
  still/video plate from `uri` with gradient fallback. No
  filename is consulted anywhere — detail variants,
  -vertical/-horizontal suffixes and subfolders resolve
  identically; the catalog entry's require() is the single
  source of which file renders, so swapping to a max-detail
  variant is a one-line require change (id stable).
- **Sync bridge:** request builder is synchronous (editor/export
  memos); a cache miss kicks the async resolve, that build
  carries the gradient fallback, and
  `useBundledBackgroundAssetsVersion()` (subscribed in editor +
  export, in both request-memo dep arrays) rebuilds with the
  artwork when the URI lands. `prepareBundledBackgroundAssets()`
  pre-resolves all catalog image/video modules.
- **Native (Transitions.swift, minimal):** video plate chosen by
  kind 'video' OR mp4/mov/m4v extension, so bundled animated
  loops / ambient videos keep their picker kind ('poster' keeps
  drift/parallax/beat-pulse; loopSeconds wrapping landed by the
  animated agent); poster title drawn only on the gradient
  fallback plate (`plateFromUri`), never stamped over artwork.
  Load failure still degrades to gradient — never black.
- **Already mapped, verified not re-done:** poster
  `elementDrift` → native parallax fallback
  (`poster?.parallax ?? poster?.elementDrift`) and
  `beatPulseAmount` → beat-pulse scale amount were already wired
  in Transitions.swift.
- **Scope after reversal:** poster backgrounds only
  (poster-hq / poster-art / posters / animated poster loops) +
  ambient location videos; cartoon/hyperreal sets archived
  outside the repo and grep-verified absent from all files this
  task touched. Catalog entries for poster-hq/poster-art/
  posters/animated/ambient are other agents' wiring — any entry
  they add with `image`/`video` renders through this path with
  no further resolution work. Stored shape for catalog video:
  kind 'location'/'poster' + locationId/posterId (sanitize drops
  kind 'video' without a user uri).
- **SIZE FLAG:** assets/backgrounds on disk grew 102MB → 213MB
  during this task (enhancement pass landing); per catalog at
  last count poster-hq ~64MB, ambient ~43MB, long ~48MB,
  poster-art ~18MB, posters ~17MB, animated ~10MB,
  animated-poster-hq ~7MB, posters-graphic ~0.5MB, plus ~25MB
  root location mp4s. Only require()d files ship in the bundle
  (currently just the 3 graphic posters, ~0.5MB) — but wiring
  every catalog at max detail, both orientations, would add
  well over 100MB to the app. Coordinator decision needed:
  ship one orientation + chosen detail tier per entry, prune
  `long/` + root mp4 duplicates, or move ambient/long to
  on-demand download.
- **Verified:** scoped tsc (backgrounds.ts + compositor
  index.ts, --ignoreConfig) clean; eslint backgrounds.ts clean;
  grep evidence payload carries uri+catalogId+gradient.
  Whole-tree tsc timed out under swarm load. Swift not
  compilable here — pattern-consistent only; on-device verdict
  pending (first selection may flash gradient for one rebuild).

## Person effects native kernels expansion (2026-12-24)

- **What:** seven new person render modes in
  `modules/mvmt-compositor/ios/PosterStencil.swift` alongside
  silhouette/stencil/duotone (math byte-identical): `posterize`
  (levels 2..12, shadow→mid→highlight ramp), `halftone`
  (destCoord CIKernel dot grid, ink/paper, angle/scale),
  `neon` (eroded-matte edge band + gaussian glow, dark/hollow
  interior), `rgb-split` (translated channel samples, each
  gated by its own offset matte — no old-room leak),
  `splatter` (stencil ramp + seeded hash-noise edge dissolve +
  ink droplets), `sticker` (dilated-matte outline ring + drop
  shadow, filmed subject inside), `echo` (≤5 offset silhouette
  clones, decaying opacity, behind filmed subject). Expansion
  modes build one premultiplied subject layer over the shared
  MaskEdgeRefiner core/soft matte; shared over-plate/opacity
  kernels finish. Deterministic (params + canvas width only;
  splatter hash seeded from `seed`), preview=export via the
  same stageClip, any failure → nil → normal composite.
- **Contract:** exact mode ids, param names/ranges/record
  defaults and recommended JS per-mode defaults documented in
  the PosterStencil.swift header; bridge fields added sparse/
  optional in `CompositePersonRender`
  (modules/mvmt-compositor/src/index.ts) so old payloads are
  unchanged. JS lib/UI wiring (posterStencil.ts defaults +
  sanitize, backgrounds.ts mode cast, picker) is the parallel
  agent's — until it lands, sanitize drops the new modes and
  native stays inactive for them (safe).
- **Slot discipline:** purpose-keyed CIFilter cache inside
  PosterStencilRenderer (neonErode, neonGlowBlur,
  splatterProximityBlur, stickerDilate, stickerShadowBlur —
  each once per graph, grep-verified); Transitions.swift's two
  per-side renderer instances unchanged.
- **Verified:** brace/paren balance, kernel signature vs
  call-site argument counts (12 kernels), scoped tsc on
  compositor index.ts clean. Swift NOT compilable here (no
  Mac/simulator) — pattern-consistent only; CIKernel
  sampler/destCoord syntax and all seven looks await Jaizon's
  on-device verdict in a fresh sideloaded build.
- Haptics gap closed 2026-12-24 (score-features-qa P1 + settings P2): BackgroundPanel (tile/mode/swatch change-only selection, pick success/error, mask preparing→ready/failed success/error transition-only, cancel/retry selection, PanelSlider 5%-bucket detent tick + snap at stops/default + release selection, toggles), AspectPanel (aspect chip change-only, person-scale detents snap at stops/100%, guides toggle, reset; background-fit SegmentedControl already fired — not doubled), mix-master (A/B + panel-tab + suite/stage toggles selection, intensity detents snap 0/100, export success/error, Use-in-Project impact-medium/error, restore selection), settings ChipRow change-only + ToggleRow selection (haptics row opted out — ON-proof already fires, OFF silent). Scope SegmentedControl in BackgroundPanel already fired — not doubled. DEFERRED: animated poster speed slider (0.25–2x) + beat-sync toggle not yet in BackgroundPanel at pass time; if built on local PanelSlider/ToggleRow it inherits detents/toggle haptics, snap at 1.0x needs defaultValue={1}. tsc clean, scoped eslint clean; feel needs device verdict.
- QA haptics+audio-chop 0.1s 2026-12-24: core/gate/toggle/P0/audio-region/picker PASS, tsc clean, audioregion 14/14 edl 64/64 shuffle 11/11 (lyrics 64/65 unrelated parity fail); P1 six component+screen double-fires (cut/transition/trim/project open+long-press+actions) — docs/audits/haptics-audio-chop-qa.md

- **Animated still posters — native shader layer (2026-12-24):**
  new `modules/mvmt-compositor/ios/PosterAnimation.swift` +
  hooks in Transitions.swift (record fields, amount-scaled
  legacy motion, per-side animators). Any still poster plate
  (poster-hq/art/posters/user image/gradient) animates in
  realtime: layered pseudo-depth drift (luma+radial mask),
  half-res bright-pass glow (beat-aware), chromatic shimmer,
  opt-in halftone pulse, light sweep, grain, vignette
  breathing — 2 full-res + 2 half-res passes max, plate only,
  before mask composite. Config (JS-owned, additive/sparse):
  `poster.animate` (switch; absent = legacy unchanged),
  `poster.animationAmount` (JS morph override, omit in
  export), `poster.speed` 0.25–2, `poster.bloomSeconds`
  (default 0.8 native easeOutCubic bloom-in on plate clock),
  `poster.glow/depth/shimmer/halftone`. Deterministic,
  integer-cycle loop wrap (loopSeconds or 12s), amount 0 =
  exact still, failure drops stage → still plate, video loop
  plates skip the layer. Swift not compilable here —
  pattern-consistent only; device verdict pending.
- Person effects JS config expanded 2026-12-24: posterStencil.ts now 10 effect modes (silhouette/stencil/duotone + halftone/neon-outline/rgb-split/posterize/ink-splatter/sticker/echo-clone), flat fully-resolved PersonRenderConfig (per-mode prefixed params, px@1080w, posterize palette stops 2..8 sampled by band), defaults from reference posters (black/cream halftone, #FF2E88 neon, red splatter, white sticker, violet echo), sanitize/clamp all (malformed/'normal' → absent, off payload byte-identical), presets+meta per mode for picker, mirrored math helpers (halftone coverage/dot radius, rgb offsets, neon glow, outline alpha, echo layers, splatter hash/keep); backgrounds payload emits full resolved block (cast bridges compositor record until native widens it); test:poster-stencil 19/19, scoped eslint + strict tsc on posterStencil clean, whole-tree tsc timed out under swarm load. Native PosterStencil.swift + BackgroundPanel UI are concurrent agents'.

- 21:9 canvas exactness (2026-12-24, critic P2): EXPORT_CANVAS
  21:9 2560×1080 (2.37:1, 1.59% off 21/9) → **2520×1080**
  (exact 21:9, even dims) in framing.ts + AspectFraming.swift
  mirror + compositor index comment + ASPECT-FRAMING.md table;
  tiers now scale exactly (Balanced 1680×720, Small 1260×540).
  Swift 1% ratio-repair unchanged: exact canvas/tiers differ by
  0 and pass untouched, a stale 2560×1080 request (1.59% off)
  is repaired. NativePreview exact-ratio snap: 21:9 previews
  1918×822 (largest exact even pair in caps) instead of
  even-rounded 1920×822. Export UI caption is dynamic
  (request.canvasWidth/Height) — no hardcoded label. Remaining
  `2560` in src/modules/docs/tests is explanatory stale-repair
  comments only (audit doc untouched, historical). Verified:
  test:framing 10/10 (new exact-ratio + even-dims loop over all
  aspects, 21:9 tier assertions), test:edl 64/64, eslint clean
  on touched TS; scoped tsc of framing clean via test script,
  wider scoped tsc blocked by pre-existing syntax error in
  src/lib/transitions.ts:659 (unescaped apostrophe, not this
  task's file). Swift uncompiled here — device verdict pending.
- Lyrics parity fix 2026-12-24: test:lyrics 64/65 was a stale test, not a renderer drift — JS overlay and Swift burn-in both already shift chat/typing bubbles by `safe.ref * 0.06` (short side; 9:16 ref == width so historical value unchanged, landscape ref == height). Updated the parity pair in tests/lyrics.test.cjs from pre-aspect `width * 0.06` / `renderSize.width * 0.06` patterns to `safe.ref * 0.06` on both sides with justification comment; no JS/Swift code changed. Verified: test:lyrics 65/65, scoped tsc (lyrics.ts + framing.ts) clean.
- Asset integrity + ambient wiring 2026-12-24 (~09:49–10:14 UTC, swarm still writing): full ffprobe/PIL inventory of assets/backgrounds (283 files/262.7MB at first snapshot, ~479MB by 10:12 as animated/long encodes land). All finished media probe clean (ambient 20× 60.58s h264 720×1280/1280×720; root 16× 7–8s 1080×1920 incl. recording-studio.mp4 now CLEAN — earlier no-moov corrupt file was regenerated; long 1080p ~60s; poster stills 1080×1920/1920×1080). Exact-duplicate hash groups: 0. Removals: NONE — every .part/.tmp/no-moov file polled (09:49/09:52/09:55/10:01/10:12) was a live growing encode owned by a concurrent agent and each finished+renamed clean; deleting would have killed in-flight work. Ambient wired: 10 scenes in LOCATION_BACKGROUNDS (kind 'location'+locationId `ambient-*`, poster-still thumbnail in picker, loopSeconds 60.58), new entry fields videoVertical/videoHorizontal, backgroundModuleForAspect picks horizontal for 16:9/21:9 and vertical for 9:16/4:5/1:1 from framing in backgroundRequestForTake (payload catalogId+uri+gradient, preview==export); prepareBundledBackgroundAssets covers variants. All 33 requires at wiring time exist+probe clean; shipped backgrounds 42.59MB then (54.20MB by 10:14 after animated agent's 6 loops landed). BUNDLE OPTIONS (MB, snapshot 09:56 unless noted): (a) all catalogs max-detail both orientations = 136.4 stills+ambient+graphic (poster-hq jpg 36.0 + unnamed webp 21.7 + poster-art detailed 23.9 + posters detailed 12.2 + ambient both 42.1 + graphic 0.5) and animated poster-art set extrapolates +228 (36 files × 6.34MB avg at 10:14) → ~365 total; (b) runtime aspect choice with both variants require()d ships (a) — Metro bundles every require, saving needs single-file-per-entry (vertical-only = 66.8 stills+ambient, +114 animated-vertical extrap = ~181) or on-demand download; (c) RECOMMENDED curated core ~106.8: ambient both orientations (42.1) + poster-hq vertical 32 (21.0) + poster-art detailed vertical 18 (11.9) + posters detailed 16 (12.2) + graphic (0.5) + 6 animated-poster-hq loops (19.2, stills already in hq count) — every set represented at max detail, horizontal stills/animated-poster-art/long/root unrequired (files stay on disk; long 100.5MB + root 54.0MB are unique scenes, NOT exact duplicates, so not moved/deleted). Flag: ambient is 720p (upscales on 1080×1920 canvas) while long/root are 1080p — true very-high-res ambient needs re-encode from source or on-demand. Scoped tsc backgrounds.ts clean; BackgroundPanel pull-in errors are concurrent PersonEffectPicker's, not this task. Device verdict pending.

## Person effects picker UI (2026-12-24)
- **New `src/components/PersonEffectPicker.tsx`**; BackgroundPanel
  Person section now renders it (chip row + old swatch blocks and
  their styles removed, surgical hunks only — panel was contended
  throughout, mtime-polled, hunks re-verified after other agents'
  landings). Horizontal scroll row of 11 tiles (Natural + ten
  effects, labels/blurbs from `PERSON_RENDER_MODE_META`), 64pt
  3:4 previews, teal #00C2D1 selected outline only, a11y
  button+selected with blurb labels.
- **Live thumbnails, honest approximations:** selected take's
  filmstrip frame (`src/lib/thumbnails.ts` cache, 40% sample like
  the takes rail; gradient + person glyph until it lands) under a
  CSS/SVG suggestion of each effect — solid wash (Silhouette),
  shadow→highlight gradient (Stencil hard / Duotone soft), SVG
  dot grid on paper tint (Halftone), glowing inset ring (Neon),
  offset ghost + red/cyan fringes (RGB Split), palette bands via
  `paletteColorForBand` (Posterize), deterministic
  `splatterHash01` ink dots at the edges (Splatter), rotated
  die-cut border card (Sticker), offset fading copies + echo tint
  (Echo). Tile colours come from the live config, so swatch picks
  update every tile; not a render — the preview above is truth.
- **Controls per mode** (presets/swatches imported from
  posterStencil, adapted to the landed API incl. palette stops
  independent of levels): Silhouette colour swatches;
  Stencil/Duotone duotone-preset split swatches; Halftone preset
  chips + Dot size 4–48; Neon colour swatches + Glow 0–80;
  RGB Split preset chips + Offset 0–48; Posterize palette chips
  (sets levels = stops) + Levels 2–8; Splatter preset chips +
  Amount %; Sticker outline swatches + Outline width 0–48;
  Echo preset chips + Clones 1–6. Sliders commit on release with
  detent tick/snap haptics (PanelSlider pattern, haptics-map §4);
  tile/preset/swatch picks fire selection haptic on change only.
- **Mode switching:** Natural clears `render`; other modes keep
  every picked colour/param from the fully-resolved config (switch
  back restores tweaks), only contrast/softness reset to the
  target mode's default so Stencil's hard curve doesn't follow
  into Duotone.
- **Verified:** scoped tsc on PersonEffectPicker clean (strict,
  --ignoreConfig); earlier scoped tsc incl. BackgroundPanel
  reported only the two picker errors from the mid-task
  `resolvePosterizePalette` signature change, since adapted;
  eslint clean on both files in the first run, re-runs timed out
  under swarm load (load ~30). Device verdict pending — tile
  approximations and scroll feel unjudged on phone.
- Haptics double-fire + nudge fix 2026-12-24 (QA P1/P2/P3, docs/audits/haptics-audio-chop-qa.md): editor-side duplicates removed for cut select / transition select / trim commit — TimelineStrip component side kept (change-only guards; trim terminate path gained the same guarded commit haptic release had, so no path went silent; transition a11y increment/decrement keeps its tick). Project open/long-press/rename/delete: NO double-fire in current tree — ProjectCard is unused (grep: only a comment in index.tsx), projects.tsx grid is local ProjectCell with no haptics, so screen-side fires (open/rename selection, delete warning, long-press medium) are the sole path and were KEPT; removing them would have silenced the sites. If ProjectCard is ever re-wired, its caller must not fire its own. nudgeRegionEndpoint: per-endpoint sanitize instead of clamp-first repair — sub-MIN legacy {14.5,15} start+1 now {14,15} (nudged endpoint pins at other−MIN, other never moves; symmetric end case + track-end cap tested). Picker tap-centre haptic now change-only. test:audioregion 15/15, tsc clean; scoped eslint: audioRegion/AudioRegionPicker clean, editor/TimelineStrip findings all pre-existing/other-swarm (editor immutability 339/341, exhaustive-deps warnings), none on touched lines.

- Beat pulse + bundled-artwork gate (2026-12-24): poster payload now carries `bpm`/`beatOffsetSeconds` only when beatPulse is on (assumed 120 BPM grid anchored at cut start, panel-labelled assumed; per-clip phase shifted to the native clip-local plate clock, loop plates keep composition offset — `beatPulseTiming`/`withBeatPulseTiming` in backgrounds.ts, stamped identically by editor preview + export). `prepareBundledBackgroundAssets()` is called on editor/export/BackgroundPanel mount, and export gates before the mask gate on the request's catalog artwork resolving (`resolveBundledBackgroundArtworkForRequest`, aspect-variant aware): visible "Preparing background artwork…" label, failure stops export with a visible error — the gradient fallback is preview-only, never silently exported.

## Transition kernel status + params honesty (2026-12-24)

- **Audit:** JS catalog claimed 30/32 `designed` + "gate the picker",
  yet the picker exposed all 32 and Auto rotated 8. Code truth:
  every id has a Swift kernel AND builder routing — core 15 +
  occlusion-wipe/location-jump-cut in `Transitions.swift`, creative
  15 in `TransitionCreative.swift`, reached via
  `transitionInStyleKind` → `gpuKind` → `blend`. Catalog params
  were inert except dip `color` (and dip-to-white was unreachable:
  plain dip stayed on the black opacity ramp; inspector had no
  colour control). Descriptor `focalX/focalY` were never read
  natively; `motionBlur` only whip-pan; easing only GPU kinds.
- **Status now truthful:** all 32 `kernelStatus: 'shipped'`, defined
  in the catalog header as kernel + routing + defining effect
  renders (code audit, not device parity). New `nativeParams` per
  entry lists exactly which catalog params Swift reads; unlisted
  params are inert and get no UI control. Only two inert params
  remain: lyric-swipe `followLyric` (no lyric geometry native) and
  location-jump-cut `holdPerson`. Conditional/approximate kinds
  carry `renderNote` (masked kinds, morph/page approximations,
  tempo visual-only, echo time→drift, lyric panel-only); picker
  shows it, and a future `designed` entry is badged PREVIEW with
  its fallback disclosed (`transitionStatusNote`).
- **Params wired JS→bridge→Swift:** params JSON was already parsed
  by the builder into the descriptor; kernels now consume it —
  core: gamma, dip color/hold, whip blur/overshoot, zoom
  direction/amount/blur, spin direction/turns/blur, slide
  parallax/softness, push gap, wipe angle/softness/border, iris
  shape/softness/invert, glitch slices/rgbOffset, rgb offset/angle,
  pixelate block/dither, swirl direction/strength/radius, mirror
  axis/segments, prism facets/dispersion/rotation, occlusion
  reveal/feather/grow/edgeGlow, location punch/flash. Creative
  engine now receives params/direction/focal/motionBlur/colorHex
  and consumes its catalog params (hue, segments, flashes/duty/
  invert, turns/wobble, tracking/streaks, trail/glow,
  echoes/spacing/mode, slow/snap, slats/direction/stagger/
  softness, corner/curl/shadow, warmth/grain, zoom/shake/flash,
  amplitude/frequency/rgbOffset, strength/bulge, trail).
  `focalX/focalY` is the pivot for iris/zoom/spin/swirl/pixelate/
  prism + creative place()/kaleido/morph/beat/tempo centres.
  `motionBlur` descriptor wins over catalog `blur` (whip/zoom/spin,
  beat zoom-blur). `colorHex` drives dip + location flash + film
  burn tint. Easing applies to all GPU kinds; plain dip/dissolve
  catalog easing corrected to `linear` (the ramp truth) and the
  request omits easing for plain legacy so it stays byte-identical.
- **Routing fix:** builder `legacyNeedsGpuParams` routes dip/
  dissolve to the GPU kernel when colour=white, hold>0, gamma≠1,
  colorHex present, or explicit non-linear easing — dip-to-white/
  colour actually renders now. `edl.ts` window merge no longer
  overwrites enum directions (spin counter, zoom out, shutter
  vertical…) with the universal travel direction.
- **Inspector:** dip Through = Black/White/Colour + swatches
  (colorHex); primary enum params native reads get segmented
  controls (spin/zoom/swirl/vinyl direction, iris shape, hues,
  mirror axis, shutter direction, page corner, occlusion reveal…);
  Direction slider-row only where travel direction is consumed;
  Intensity hidden for dip/dissolve (inert there); Motion blur +
  Focal X/Y sliders where kernels read them; PREVIEW badge +
  status note wired for designed/conditional kinds.
- **Auto:** `AUTO_DEFAULT_KINDS` = full shipped set (32, crossfade
  spelling); feature scoring still only picks its 10 directed
  kinds, `allowedKinds` narrows. Per-boundary Auto rotation
  exported as `AUTO_ROTATION_KINDS` (8 tasteful shipped kinds).
- **Verified:** `test:transitions` 29/29 (status counts, inert set,
  dip white/colour + focal/motionBlur request fields, enum-direction
  merge), `test:edl` 64/64, scoped tsc + eslint clean on touched
  TS/TSX/tests. Swift NOT compilable here — brace/paren balance +
  nativeParams↔Swift-read cross-check script clean; on-device
  verdict pending in a fresh sideloaded build. Docs
  TRANSITION-SHOWCASE.md still describes the old 2-shipped state.

## Animated poster loops + speed (2026-12-24)
- **Landed before this task:** loop-speed/beat-sync math +
  sanitize (absent speed = 1x) + payload loopSeconds in
  backgrounds.ts, poster.speed/beatSync in types, native
  bucket-exact loopSeconds wrapping on the composition clock
  (Transitions.swift), bundled video resolution via expo-asset,
  animate/bloomSeconds resolved payload (switch agent), shader
  layer (PosterAnimation.swift). **Missing:** any video: catalog
  entry (loops unreachable), panel section + speed slider,
  loopSpeed dropped at the bridge (no TS/Swift field), loop files
  (animated/ empty, one 48-byte stub).
- **Added:** `ANIMATED_POSTER_BACKGROUNDS` (6 stable animated-*
  ids, kind 'poster' + posterId, video + poster-hq still
  thumbnail/animate-off frame + gradient fallback + loopSeconds
  10) in ALL_POSTER_BACKGROUNDS (sanitize/request/prepare);
  BackgroundPanel "Animated poster loops" section (thumbnail +
  teal play badge, teal selected tile, a11y via tile()) between
  Poster art and Moving posters; plate switching preserves
  render/Edge/Light-match/poster config via existing base.
- **Loops:** 6 pre-rendered fallback loops generated from
  poster-hq verticals (periodic zoom/pan + sweep + beat pulse,
  integer cycles/loop) in assets/backgrounds/animated-poster-hq/:
  ffprobe-verified all H.264 High, 720x1280, 24fps, 240 frames,
  exactly 10.000s, yuvj420p; sizes 0.84–1.69MB, 7.96MB total
  (+ ~3.9MB still thumbnails ship). Realtime shader remains the
  preferred animation for still HQ posters; loops are fallback.
- **Speed:** pure math extracted to src/lib/loopSpeed.ts
  (re-exported from backgrounds.ts; tests/loop-speed.test.cjs
  5/5). ONE Animation speed slider 0.25–2x in BackgroundPanel
  (commit-on-release, readout, detent ticks + snap haptic and
  value-snap at 1.0x) governs shader (poster.speed) and loop
  plate (loopSpeed) — same effective value both places.
  Beat-sync toggle on loop plates quantizes effective speed so
  loop = integer beats (assumed 120 BPM labeled; readout shows
  effective x + beat count). loopSpeed now carried end-to-end:
  panel patchPoster speed/beatSync → sanitize → payload
  loopSpeed + poster.speed (explicit even at 1x) → bridge type
  CompositeClipBackground.loopSpeed → Swift record loopSpeed →
  videoBackgroundFrame clock*speed before bucket modulo
  (continuity identity includes it; composition clock, no
  restart at cuts, wrap bucket maps to frame 0 — no flicker/
  black). Animate off on a loop sends the still poster frame
  (no loopSeconds/loopSpeed; native also freezes plate clock
  at 0 if a video uri arrives with animate:false).
- **Verified:** loop-speed tests 5/5, ffprobe all 6 loops,
  grep chain panel→payload→bridge→Swift→plate clock, TS syntax
  parse clean on touched files. Whole-tree tsc/eslint timed out
  under swarm load (scoped attempts also starved); Swift not
  compilable here — on-device verdict pending.
- Masking residual P1s (2026-12-24, score-effects-critic P1-1/6/7): maskRequiredTakeIds (edl.ts, mirrors native stage) drives editor prepare + preparing chip + re-preview-on-ready and the export gate — continuity/person-only/background-only/background-cut/occlusion/location-jump on background-less clips now prepare+gate instead of silent live Vision forever; no-person coverage guard (bake-stored per-frame coverage in index.json, current<0.003 & ±0.2s-smoothed<0.006 → unmasked frame, deterministic; live hysteresis 0.003/0.012); perf: compositeWithAlpha reuses refined alpha for split foreground (no double ~25-pass pipeline), live-Vision negative caching, mask decode tolerance just under half a baked frame, per-side needsMask. test:transitions 29/29, scoped eslint/tsc clean; Swift/device unverified.
- **Animate posters switch (2026-12-24):** config `poster.animate`
  (absent = ON, only false stored; payload always explicit —
  true selects PosterAnimation.swift shader over legacy, false =
  exact still), `poster.speed` 0.25–2 absent=1 (ONE slider:
  shader phase + loop plate, beat pulse unsped), `bloomSeconds`
  absent=0.8 clamp 0.05–3, glow/depth/shimmer resolved
  .55/.6/.35, halftone only graphic/print catalog entries
  (0.5; stored overrides, stored 0 forces off). BackgroundPanel
  AnimateSwitch: morphing pill (track fills teal, thumb springs
  CALM_SPRING stretching mid-flight, pause→sparkles glyph morph,
  Reduce Motion instant, hapticSelection on toggle only — no
  bloom-complete haptic). Speed slider + shader controls show
  only when on; beat-sync on loop plates; switching plates
  preserves animate/speed (incl. via location/video/photo/None,
  panel-session ref). Ambient/My Video unaffected (caption says
  so). Preview morph: `animationAmount` driven 0→1/1→0 over
  bloom in ~100ms quantized steps (each step rebuilds native
  preview — per-frame would thrash createPreview), stamped by
  withPosterAnimationMorph in editor preview ONLY; export
  payload omits animationAmount (native bloom ramp) and sends
  animate bool. Loop plates: shader skips video, switch shown
  (user clarify: loops respect on/off — off sends still frame).
  Verified: logic assertions on transpiled backgrounds.ts
  (resolved defaults/clamps, sanitize, graphic halftone, loop
  on/off payload, morph stamp/strip/loop-skip) all pass; TS
  syntax clean on touched files; whole-tree tsc/eslint timed
  out under swarm load (~38) — device verdict pending (morph
  step rebuilds may restart preview playback; watch on device).
- POSTER-ONLY cleanup verification 2026-12-24 (~09:43–10:55 UTC, swarm still writing BackgroundPanel/backgrounds throughout; polled mtimes in ~60s checks, verified against settled snapshots): cartoon/hyperreal backgrounds are GONE from code — grep -riE 'cartoon|hyperreal' over src/scripts/tests/package.json/app.json/assets manifests = 0 hits (concurrent cartoon-removal agent stripped CARTOON_LOCATION_BACKGROUNDS + Cartoon locations picker section ~09:43–09:47 UTC; this verifier removed none itself). Only remaining repo hits: modules/mvmt-compositor/ios/ExtraStylesPlayful.swift Cartoon Universe lyric style (lines 6/37/117/194-200/952) — NOT a background, left to the extra-styles removal owners. assets/ has no cartoon/hyperreal dirs/files; sets live in ~/workspace/mvmt-archive-backgrounds/{cartoon-hq,cartoon-locations,hyperreal} (untouched). Stored-data compat: sanitizeTakeBackground (backgrounds.ts:657) drops unknown posterId (incl. legacy cartoon-*) with no uri to None, unknown locationId likewise; persistence.ts hydration routes through it — no crash path; no backgrounds test harness exists (backgrounds.ts imports expo-asset/react, no test:* script), so no test added. Picker sections at last settled read (BackgroundPanel.tsx): Locations (None + 6 gradient + 10 ambient-* location videos) / Color & effects / Timeline clip / Poster art (GRAPHIC_POSTER_BACKGROUNDS, 3) / Animated poster loops (ANIMATED_POSTER_BACKGROUNDS, 6, poster-hq stills + animated-poster-hq loops) / Moving posters (POSTER gradient, 6) / My Video+Photo+My Poster user row / Keying / Person. GAP vs final list: poster-hq stills (105 files), poster-art (74), posters (33) have NO catalog/picker section yet — only 6 poster-hq stills referenced (animated thumbnails), poster-art/posters 0 requires; wiring those catalogs is still owed by enhancement/catalog owners. Best-variant fix by this verifier: GRAPHIC 3 entries swapped to posters-graphic/*-detailed.jpg (1080x1920, ~3x bytes; ids poster-graphic-* unchanged, backgrounds.ts:251/259/267); animated stills already use best named poster-hq -vertical.jpg (no -detailed named variants). Scoped tsc backgrounds.ts clean; eslint backgrounds.ts 1 pre-existing import/first warning, BackgroundPanel 4 react-hooks/refs errors in concurrent agents' render code (not this task). Device verdict pending.
- AI isolation temporal consistency 2026-12-24 (recipe v3→v4, masks re-precompute once/take): cut-reset now measured vs WARPED EMA history (fast dance no longer resets smoothing in boil bursts) + area-jump/FB-flow-error cut signals; flow validity tracked (failed flow ≠ static: α=0.75 no-warp, midpoint zero-weights missing side); confidence-weighted midpoints via forward-backward flow consistency (occlusion ghost no longer baked at 15Hz); bidirectional EMA median-combined with current mask (one-sided ghost loses, not halved); in-take cuts bake post-cut side + provider snaps via index cutFrames (no dissolved ghost person); dropout repair widened (partial + two-sample + held frames, 50% of two-sided reference, dropout-effective areas); bilinear flow sampling (2px alpha block crawl); disagreement-boosted EMA alpha (occlusion-reveal ghost suppression); measured sample-phase correction for 24/25fps imports; HEVC mask bitrate 0.055→0.11 bpp (keyframe pumping); provider LRU touch. Time mapping re-verified: trim/speed 0.25–2/shuffle/transition head+extension both sides exact by construction; freeze-pad extension mask lead ≤40ms documented deferred. No chroma-key matte exists; despill/guided-snap are stateless by design (low-light guide crawl = device check, no render-thread EMA). Pure logic mirrored src/lib/maskTemporal.ts, test:mask-temporal 10/10; Swift pattern-consistent, NOT compiled here. Doc: docs/audits/ai-isolation-temporal.md (findings, remaining risks, device checklist: fast dance, hair whip, occlusion, low light, in-take cut, speed, transitions, 24fps import). Device verdict pending.
- EDGE CONTROLS pro expansion 2026-12-24: sparse
  `background.edgeDetail {contract, soften, decontaminate, snap,
  wrap}` (src/lib/maskEdge.ts EdgeDetail + sanitize/resolved/
  withEdgeDetailValue; TakeBackground.edgeDetail; sanitize in
  sanitizeTakeBackground; sparse payload in
  backgroundRequestForTake → CompositeClipBackground.edgeDetail →
  CompositeEdgeDetailRecord, additive optional fields). Absent
  field/object = spec default, all-default sanitizes to absent —
  untouched projects byte-identical stored + payload. Mapping:
  contract −2..+2px@1080w (default 0) → MaskEdgeParams.contractPx
  added to Edge choke in MaskEdgeResolved.resolve; soften 0..2
  (default 1) → softenScale multiplies feather sigma;
  decontaminate 0..1 (default 0.8) → despillStrength; snap 0..1
  (default 1) → snapStrength scales guided bandBlend kernel
  (0 skips guided pass; 1 = historical blend exactly); wrap
  0..1 → wrapStrength ABSOLUTE when set, absent keeps historical
  clamp(lightMatch)×0.5 derivation (separate from Light match
  once touched; Reset restores derivation). Poster/stencil matte
  takes contract/soften/snap only (despill/wrap stay 0 on
  synthesised colour) so switching modes never moves the edge;
  split foreground reuses composite alpha. UI: Edge + Light
  match stay primary; "Edge detail" disclosure (Auto/Custom) in
  BackgroundPanel with 5 thin PanelSliders + Reset (disabled at
  defaults), per-take patching, plate switches keep tweaks.
  Preview/export share the one payload + stage. Verified:
  test:mask-edge 12/12 (sanitize/clamp/sparse-drop/wrap
  derivation/mapping), whole-tree tsc clean, eslint clean on
  maskEdge/types/compositor-index (BackgroundPanel 4
  react-hooks/refs errors + backgrounds import/first warning are
  concurrent/pre-existing, not this change). Swift not compiled
  here (no toolchain) — device verdict pending.

- **2026-12-24 — Settings simplify P1 (score-screens-qa P1-2, QA-A-06/12,
  UX-16/20/21).** `src/app/(tabs)/settings.tsx` rewritten: 6 boxed sections
  → plain hairline rows on black, no `GroupCard`/`SectionHeader`, no
  display-font `logo-lockup.png` footer; small SF wordmark (`MVMT` 700 +
  `studio` 400, 17pt) above `Settings`, matching Studio's text lockup.
  Resting screen = 7 rows (Capture quality value+chevron, Export default
  value+chevron, Stabilization, Lock exposure, Haptic feedback — Feedback
  kept at rest with its ON-proof tap — Camera & recording disclosure,
  About disclosure); accordion, one disclosure open at a time; hints are
  one short line inside disclosures only. **Quality merge:** Video quality
  + Frame rate + Capture quality (3 controls) → ONE Capture quality preset
  (1080p·30 / 1080p·60 / 4K·60). In `StudioContext`, `captureQuality` is
  the single source of truth; `resolution`/`frameRate` are derived
  (`legacyFromCaptureQuality`, so record.tsx's fallback CameraView still
  gets `videoQuality`) and their legacy setters map back into the preset
  (`captureQualityFromLegacy`: 2160p→4k60, 1080p+60→1080p60,
  1080p+30→1080p30, 720p/480p→1080p30 nearest — retired, they only ever
  steered the fallback recorder, never native; frameRate 30 from 4k60→
  1080p30, no 4K30 preset). Prefs are session-only (only haptics
  persists), so no on-disk migration exists to run; default unchanged
  1080p30. **Export default kept distinct** (render tier: canvas/bitrate/
  fps in export.tsx, not capture). No other functionality lost: Mirror,
  Grid, Centre level, Timer, Count-in, Metronome, Audio offset stepper
  (plus Reset when ≠0, UX-21), native-engine status and About text all
  preserved inside disclosures. **Control count 14 → 12; resting visible
  rows 14 → 7** (QA counted ~17 incl. stepper buttons). Verified: scoped
  strict `tsc --ignoreConfig --skipLibCheck` on settings.tsx +
  StudioContext.tsx exit 0; transpile-parse OK both files. Whole-repo
  `tsc --noEmit` (240s) and scoped eslint (120s + 170s ×2) TIMED OUT under
  swarm load (load avg 30–67, many concurrent tsc/ffmpeg) — rerun when
  load drops; not claimed clean. Device verdict pending (Jaizon).

- Mix + Export simplify P1s (2026-12-24): **Mix** (`mix-master.tsx`)
  title once (nav only; panel duplicate removed), landing =
  waveform + transport, compact A/B chips + master switch in one
  row, Stages tab first with bare Intensity sliders (stage hint
  paragraphs + intensity footnote moved into Summary), pinned
  "Use in Project" unchanged. Dynamic EQ chart moved off the
  landing into Summary — charts/activity/findings are Summary-only
  now. Empty state is no longer a dead end: one line + "Pick a
  song" → Record; off state 4 text blocks → 1 line; restore block
  and Export-tab footnote trimmed. Resting elements ~38 → ~24
  (10 → 7 groups). **Export** (`export.tsx`) title 3× → 1× (stage
  top bar; panel title deleted, primary keeps its action label),
  ready state leaves the page ScrollView: preview pinned (flex,
  min 300), bottom panel scrolls internally (max 64%), primary
  pinned in the action band; completion/failure scroll inside the
  panel too. Panel at rest = Quality presets + Aspect + Auto
  volume + Mix & Master row + "More" disclosure + one-line facts
  caption (~35 → ~24 elements, 9 → 7 groups); More holds File
  size, Auto EQ (disabled + "Replaced by Mix & Master" while Mix
  is on), and a Watermark toggle (existing store flag, same one
  the Editor writes). All gates/wiring preserved: canExport,
  identical-A/B note, rendering lockout, size-control High lockout,
  artwork/mask prep gates, completion keying. Verified: scoped tsc
  on both files — no errors in either (one pulled-in
  LyricsOverlay transform error, not this change); whole-tree tsc
  and scoped eslint timed out under swarm load (eslint ×3).
  Device verdict pending.
- Pro compositing shadow/light/colour match 2026-12-24: new
  `src/lib/compositeMatch.ts` + native `CompositeMatch.swift`
  (ProCompositor, per-side in Transitions stageClip). Sparse
  `background.composite {shadow, shadowOffset, colorMatch}`
  (stored + payload; absent = defaults, payload byte-identical
  untouched). DECISION: subtle defaults ON whenever background
  replaced — shadow 0.35 / offset 0.35 / colorMatch 0.3, 0 =
  stage off. Native: plate stats from 16x16 downsample (avg
  colour/temp + bright-centroid light direction + luma),
  cached per plate identity + 0.5s plate-clock bucket (approx
  parity: bucket seeded by first frame rendered in it);
  colour match = capped per-channel gains (tint 0.88..1.14,
  final 0.85..1.18, small exposure term; skipped for blurred-
  original plates + near-black plates); shadow = ambient
  (matte thrown opposite light, soft) + contact (matte
  squashed to grounded blob at frame bottom, tighter/stronger),
  half-res blur, opacity scaled by plate luma, composited over
  plate under person (grounded plate carried in StagedClip so
  continuity/occlusion keep it; shared-plate continuity
  crossfades grounded backgrounds when shadow on; light wrap
  samples grounded plate). Light wrap NOT duplicated — exposed
  via Edge detail `wrap` (already landed). UI: BackgroundPanel
  "Composite" disclosure (Shadow / Shadow offset / Color match
  + reset, Auto/Custom), plate switches keep composite.
  Failure at any stage = skip stage, never black. Verified:
  test:composite-match 7/7, scoped strict tsc clean
  (compositeMatch + BackgroundPanel + compositor index);
  eslint on touched TS shows only pre-existing BackgroundPanel
  react-hooks/refs errors + backgrounds import-order warning;
  Swift brace/paren balanced, NOT compiled here (no Mac) —
  device verdict pending (shadow grounding/throw, colour-match
  strength on neon/warm plates, stats-render cost on poster
  plates).

## Background types expansion (2026-12-24)

- **What:** five new TakeBackground kinds beside location/poster/
  video/photo — `solid` (14 swatches + custom hex), `gradient`
  (9 two-colour presets + vertical/horizontal/diagonal/diagonal-up
  direction), `blurred` (person sharp over own frame gaussian-
  blurred + dimmed/desaturated; Room blur/dim sliders; lightMatch
  starts 0), `transparent` (checkerboard preview), `clip`
  (another take as plate, picker tiles in BackgroundPanel).
  Config/sanitize in pure `src/lib/backgroundKinds.ts` (hex
  normalise, kind-field sanitiser, clip take-id→uri resolution),
  folded into sanitizeTakeBackground (stale uri/name stripped for
  non-media kinds) + payload in backgrounds.ts; editor/export pass
  `{ takes }` so clip resolves the source take's CURRENT uri
  through the existing user-video plate path (kind 'clip' added to
  native isVideo). Deleted source take drops the background and
  the panel says so. Native plates in Transitions.swift
  backgroundImage (solid CIImage colour, directional
  CILinearGradient, CICheckerboardGenerator, CIGaussianBlur radius
  (4+76·blur)·w/1080 clamped-edge + CIColorControls dim);
  blurred excluded from shared continuity plate (each side's own
  footage crossfades); continuity identity carries new fields.
  Preview == export for solid/gradient/blurred/clip.
- **Transparent export (honest path):** writer investigated —
  main/repair/flatten passes are AVAssetExportSession
  HighestQuality `.mp4`, size/grade transcode is AVAssetWriter
  `.mp4` H.264; no alpha anywhere, and a ProRes 4444 MOV path
  would mean replacing export session + transcode + flatten +
  repair + save/share extension handling unverifiably. So:
  payload `transparentPreview: true`, instruction flag
  `mvmtForExport` (set only on export builds with a background,
  threaded renderGuarded→stageClip/renderTransition→
  backgroundImage) renders checkerboard in preview and the
  user-picked solid fallback colour in export. Disclosed in
  BackgroundPanel (fallback swatches) AND on the Export screen
  (`requestTransparentFallback` notice naming the colour) before
  rendering. True alpha export remains a future pipeline project.
- **Verified:** test:background-kinds 7/7 (new script);
  eslint clean on backgroundKinds + test (wider eslint timed out
  under swarm load); whole-tree tsc errors only in editor.tsx
  (concurrent agent mid-edit, none in touched files); scoped tsc
  on touched TS produced no errors before swarm timeout. Swift
  brace-balanced, NOT compiled here — device verdict pending
  (checker cell size, blur radius feel, gradient direction
  orientation vs tiles, clip plate phase).

- **2026-12-24 — Extra Styles native Phase B deletion (F02).** Deleted all
  14 `ExtraStyle*.swift`/`ExtraStyles*.swift` files in
  `modules/mvmt-compositor/ios/` (**14,517 lines**: Builders 660, Audio 527,
  Cinematic 857, Compositor 3,401, Demos 892, Design 1,133, Digital 856,
  ExperimentalA 1,039, ExperimentalB 1,226, Masks 565, MetalSpike 431,
  Music 1,016, Playful 956, Typography 958; podspec glob `**/*.{h,m,swift}`
  needs no edit) plus the bridge surface: `index.ts` −241 lines
  (`extraStyleSceneHandle`, `ExtraStyleScene*Input` types, catalog/scene/
  params/audio-automation/subject-masks/preview-frame/preview-clip/release/
  profile/benchmark interface methods + wrappers) and
  `MvmtCompositorModule.swift` −149 lines (request field, instruction slot,
  `BuiltComposition.pendingExtraStyleSceneHandle`, preview scene install,
  render/transcode `sceneHandle` plumbing, 10 AsyncFunction registrations).
  Net ≈ **−14,884 lines**. Look grade path untouched (preview
  `LookVideoCompositor`, export pendingGrade transcode — the scene branch
  was the only thing removed from both). **Salvaged for the mask engine**
  (verified by symbol grep before deleting): `extraStyleFnv1aHex` +
  `extraStyleJSONString` (were in ExtraStylesCompositor.swift, used by
  PersonMaskEngine) moved into `PersonMaskEngine.swift` as private
  `personMaskFnv1aHex`/`personMaskJSONString`, algorithm byte-identical so
  mask cache keys still hit; `ExtraStyleEngineSupport.resolveURL` renamed
  `PersonMaskEngineSupport` (grade forwarder dropped, scene-only).
  `ExtraStylesMasks.swift` itself had no surviving consumers —
  `PersonMaskEngine`/`PersonMaskProvider` + `MaskEdgeRefiner`
  (MaskEdgeQuality.swift) supersede it; only stale comments referenced it
  (updated in MaskEdgeQuality/Transitions). Lyric decor
  (`LyricDecorRecord`, `ResolvedLyricDecor`, LyricsOverlay decor rendering)
  deliberately KEPT per removal map §4/§9 (regular-lyrics rendering, zero
  producers since Phase A — separate decision). Legacy `mvmt-extra-style-`
  cache sweep prefix kept so old installs reclaim preview files. Verified:
  `grep -ri extrastyle` over src+modules+tests (Swift/TS/TSX) = only the
  StudioContext legacy-field sanitize; "Extra Styles" remains only in
  comments (lyric-decor kinds, retirement notes); no dangling
  ExtraStylesEngine/SceneStore/CompositorSlot/profiler symbols; brace/paren/
  bracket balance OK on all 11 remaining Swift files; scoped strict tsc on
  `modules/mvmt-compositor/src/index.ts` exit 0. Swift NOT compiled here —
  CI build + device preview/export/Look-grade check still required.
- Matte cache audit 2026-12-24 (docs/audits/ai-isolation-matte-cache.md): export pin/lease landed (native refcounted pin by cache dir, export pins gated mattes through render + unpins in finally, pin failure stops export loudly; prune/invalidate skip pinned + in-flight + live-provider dirs, soft 600MB ceiling; unpin re-prunes); JS stale-ready shortcut removed (always re-verify native status, export gate verifyReady + high priority); recipe single source PERSON_MASK_RECIPE in src/lib/matteCache.ts (personMasks/bridge/prune read it, Swift mirrors via defaultFps/defaultQuality, Transitions defaults read engine constants) and every baked constant folded into Recipe.keyPart so editing EMA/temporal/flow/bitrate constants auto-invalidates instead of serving stale mattes (composite-time MaskEdgeRefiner correctly not in key); readIndex manifest-consistency + prepare verifies mask.mov duration vs manifest (corrupt/truncated cache recomputes, not ready-forever); JS precompute priority queue (selected take + export high, FIFO in tier, no preemption); invalidate exact `<id>--<16hex>` match (prefix collision fixed); LRU stamp on status/prepare/pin/provider-hit (throttled) + provider LRU refresh. Storage from code params: 12.8MB/min 9:16 (1.71Mbps), 600MB ≈ 47min; temp flow peak ~470MB per 60s take is the real disk risk (deferred: flow-temp shrink / free-space gate). Chroma matte needs no cache (deterministic composite-time kernel). test:matte-cache 11/11; Swift uncompiled here — device verdict pending (export masked cut while another take precomputes).
- **AI segmentation primary engine upgrade (2026-12-24):**
  audit + ladder in `docs/audits/ai-isolation-segmentation.md`.
  Before: precompute/export matte was Vision semantic
  `.balanced` by default everywhere (`.accurate` never selected),
  live interim paid `.balanced` per frame on the render queue,
  instance segmentation unused, revisions unpinned, empty vs
  failed conflated (ghost hold). After: recipe quality `auto`
  (matteCache.ts single source, emitted explicitly as
  maskFps/maskQuality by backgrounds.ts, native default mirrors)
  = iOS 17+ `VNGeneratePersonInstanceMaskRequest` union of all
  instances (scaled mask, revision pinned) with semantic
  `.accurate` verification on 0-instance (authoritative empty
  vs missed person) and 4-instance cap (crowd union max), throw
  → accurate; iOS 15.5–16 auto = semantic `.accurate`; sparse
  JS `qualityMode` auto/live/hq (live→fast, hq→accurate pins).
  Live interim `.fast` + revision pin (export never live —
  prepare gate). One matte format AI+chroma (gray rgb=alpha
  a=1; normalize kernel before L8 so alpha-only instance
  mattes can't read black). Hair fine-detail refiner params
  (levels 0.05/0.88, choke ×0.55, feather ×0.8, core erode
  2.2px, guided eps 0.004/band 4.5px) only for cached HQ AI
  mattes — not live interim, not chroma/combined; poster modes
  share the flag. Index/status gain `segmentationSources`
  per-rung counts. Recipe v5 + quality change invalidates old
  balanced caches (one re-prepare per take). No cloud, no new
  global slot. Verified: test:mask-edge 14/14, scoped tsc +
  eslint clean; whole-tree tsc errors are parallel in-flight
  (editor/poster/persistence), none in this change. Swift
  uncompiled here — CI build + device checks pending (prepare
  time at 15fps instance, scaled-mask convention/hair, crowd/
  empty double-request thermals, fine-detail fringe, live-fast
  smoothness/pop on ready).
- **Chroma key secondary matte engine (2026-12-24):** new
  `modules/mvmt-compositor/ios/ChromaKey.swift` (KeyingRecord +
  per-side ChromaKeyEngine in Transitions.swift stageClip) +
  `src/lib/chromaKey.ts` (spec/defaults/sanitize/math mirror).
  Modes: AI (absent config/payload, byte-identical), Chroma
  (colour key only — no AI mask prepared, export-gated, or read;
  props stay, works with no person), Combined (intersect
  min(ai,chroma) default — AI removes non-person foreground,
  chroma sharpens edge; union max rescues same-hue clothing).
  Matte is AI-format grayscale into the same MaskEdgeRefiner
  (Edge slider choke/feather unchanged), derived from the placed
  frame so placement/drift align. Kernel: YCbCr chroma
  projection (key amount t + brightness-invariant hue distance),
  tolerance/softness ramp, t-gate keeps black/white/grey opaque,
  near-grey keys cross-fade to luma+chroma path, spill =
  dominant-channel clamp + desaturation near key hue (gated by
  key amount present + alpha, screen colour preserved for
  refiner despill), shadow = darkened key colour keeps partial
  alpha (shadow·0.5·band t≈0.52–0.72) with colour neutralised
  to dark grey so plate darkens, 0 keys shadows out. Config
  `background.keying {mode,keyColor,tolerance,softness,spill,
  shadow,combine?}` sparse sanitized (defaults green #00B140 /
  .35/.35/.7/.4 dropped, combine only 'union'), payload fully
  resolved preview=export. UI in BackgroundPanel: Keying
  segmented AI/Chroma/Combined, green/blue preset chips, custom
  swatches (PersonEffectPicker SwatchRow now exported/reused),
  Tolerance/Softness/Spill/Keep-shadows PanelSliders (detents
  free), Intersect/Union segmented in Combined; plate switches
  keep keying, AI↔Chroma restores session setup; mask
  progress/autoStart hidden for chroma. maskRequiredTakeIds +
  personMasks skip chroma-only (masked-window neighbour still
  gated). Tap-to-sample NOT v1 (preview is composited, no JS
  source pixels, placement gesture owns surface, panel has no
  preview/playhead handle) — design documented in chromaKey.ts
  header (native sampleTakeColor + armed tap + inverse mapping).
  Verified: test:chroma-key 11/11, eslint clean on chromaKey/
  test, whole-tree tsc errors only parallel in-flight
  (editor/renderLayers/persistence/keyframes — transitions test
  compile blocked by the keyframes mismatch, maskRequired chroma
  assertions added there), BackgroundPanel refs lint is
  pre-existing lastPosterRef render access. Swift uncompiled
  here — pattern-consistent only; device verdict pending (real
  green/blue screen, spill on skin/hair, shadow on plate,
  combined edge, same-hue clothing union).

## Person effects JS↔native reconciliation (2026-12-24)
- **P0 seam closed** (QA docs/audits/score-person-effects-qa.md):
  stored/UI config (`posterStencil.ts`: neon-outline/ink-splatter/
  echo-clone + prefixed fields) was spread verbatim into the
  bridge payload; native record (`PosterStencil.swift`:
  neon/splatter/echo + generic fields) ignored mismatched fields
  and rendered unknown ids as Natural. Now ONE translation point:
  `personRenderPayload` in `src/lib/posterStencil.ts` (pure, so
  the poster-stencil test compiles it alone), wired in
  `backgroundRequestForTake` (typed binding vs
  `CompositePersonRender`; layered stacks reuse it per layer via
  `personEffectPayload`). Uniform fully-resolved 32-field native
  block; off = key omitted, byte-identical.
- **Semantic choice per mode: picker promise wins, native
  extended** where cheap — neon filmed person + outside ring
  (new `filmedSubject`), splatter filmed subject, halftone
  `paperFill:true`, posterize exact `palette` stops (new palette
  kernel; shadow/mid/highlight = nearest stops for 3-stop
  fallback), echo exact count 1..6 (6th clone slot), offset
  magnitude/angle (clamp 0..170), nearest opacity (new
  `echoOpacity`, decay = JS 0.65), sticker `shadowStrength:0` +
  outline 0..48 exact, neon exact `glowRadius`/`glowIntensity`
  (sigma = radius/√5). Legacy dark/hollow neon + stencil
  splatter remain for hand-built payloads (`filmedSubject:false`);
  sentinel defaults (glow/echoOpacity -1) keep legacy payloads
  byte-identical. Lossy leftovers, documented in posterStencil.ts:
  legacy `glowStrength = clamp01(intensity·radius/40)`, splatter
  cell px = clamp(18·JS scale,4,64) + native seeded pattern
  (seed 7, not JS hash), halftone dot radius 0.56 vs JS 0.5·pitch.
- **P1 light-match**: Transitions.swift poster stage now receives
  the light/colour-matched `subject` (same foreground as normal
  composite), not raw `placedFrame` — Light match slider live
  under every effect (silhouette constant fill excepted by
  construction).
- **Bridge type exact**: `CompositePersonRender` all-required,
  field-for-field with Swift record incl. new fields/ranges.
- **Tests**: test:poster-stencil 23/23 — per-mode full-payload
  snapshots at defaults, custom-value unit conversions, native
  clamp-range extremes, and a bridge-contract test reading the
  Swift record + bridge type from disk (payload keys == record
  fields == bridge fields, mode ids == Swift isActive, wiring
  greps) so 19/19-with-dead-modes cannot recur. Scoped strict tsc
  (posterStencil + bridge) clean; backgrounds scoped tsc clean at
  wiring time, later whole-file errors are concurrent catalog/
  keyframe work; eslint clean on touched TS except pre-existing
  backgrounds import-order warning. Swift uncompiled here — CI +
  device verdict pending (each mode visibly changes preview,
  controls sweep, light-match under sticker/echo/rgb).

- EDIT tabs + Takes state P1 (2026-12-24, QA P1-1/P1-4, editor.tsx
  only, contended — hunks re-verified after concurrent compare-mode
  landings): **Tabs** — row is now horizontally scrollable at spec
  17pt (400 gray / 600 white, was 12.5pt six-across squeeze),
  labels Shuffle/Modes/Look/Lyrics/Frame/Scene, measured-layout
  sliding white underline (scrolls open tab into view only when
  partly off-screen), panel-colour fade edges shown only on the
  side with more tabs. **Below-panel Project accordion deleted**:
  watermark toggle moved into the Look tab (same store flag/overlay),
  project rename moved to a header overflow menu (ellipsis →
  Rename project) on all three faces. Speed/Transitions
  discoverability: entering Edit auto-selects the first cut (no
  seek) so take/speed controls show; first cut captions where
  transitions live; no-selection hint retained. **Takes state
  (ref 05)**: editor mode is now takes|shuffle|edit — opens on
  Takes when takes exist but no cut (Record arrival; auto-shuffle
  on open REMOVED), opens on Shuffle when a cut exists (unchanged).
  Takes face = preview of selected take against the song (centred
  material play button when paused; watermark/lyrics overlays off —
  they stamp the cut), chronological take strip (64×85 thumbs,
  duration badges, teal selected outline, latest preselected +
  scrolled into view, tap previews from top), full-width Shuffle
  primary dealing the cut → Shuffle face (Reshuffle label when a
  cut already exists; single take = "Use this take" passthrough →
  Shuffle, Reshuffle stays disabled there). Preview is an
  UNCOMMITTED buildEdlFromSingleTake EDL run through the same
  validate + preview-request pipeline (look/framing/background/EQ
  ride along; sync mapping is the bridge's shared one — shuffle
  timing, sync calibration, EDL/store untouched; previewing never
  creates/replaces a cut). Takes|Shuffle|Edit segmented row on
  Takes+Shuffle landings (Edit keeps back-chevron → Shuffle);
  crossing to/from Takes parks playback at 0, Shuffle↔Edit keep
  playing. Shuffle failure stays on Takes with the existing note.
  Verified: test:edl 64/64, test:shuffle 11/11; whole-tree tsc —
  zero editor.tsx errors (9 errors in concurrent agents'
  backgrounds/edl/persistence files); scoped eslint — my
  set-state-in-effect fixed via render-phase adjustment, remaining
  findings are concurrent compare-mode code. Device verdict pending
  (tab scroll/fade feel, Takes preview playback).

## Adaptive preview quality + thermal/memory (2026-12-24)

- **What:** preview-only quality tiers (full/balanced/saver) driven
  by thermal state, Low Power, and measured preview frame-time EMA
  with hysteresis (fast down, slow up, 8–14 ms dead band);
  Settings → More settings → Preview quality (Auto/Performance/
  Quality, persisted `prefs.previewQuality`); measured frame-time
  counters in both compositors + Settings diagnostics row (no
  unmeasured fps/ms claims anywhere). Export is always full:
  adaptation keys off `mvmtIsPreview` (installed && !forExport),
  transcode instruction now sets `mvmtForExport`, copied
  instructions render full.
- **Memory:** renderer plate/mask caches converted from count caps
  (32 video plates ≈ 266 MB preview / ~1 GB 4K worst case) to
  byte-budgeted LRU (64/48/24 MB); memory-warning purge added
  (renderer registry + mask provider frames); per-sample
  autoreleasepool in mask precompute. Disk mask cache (600 MB LRU)
  and provider caps verified already bounded.
- **Doc:** `docs/audits/ai-isolation-adaptive.md` (tiers table,
  hysteresis rules, memory audit, device QA list).
- **Verified:** scoped strict tsc over touched TS files clean
  (full-tree tsc has unrelated swarm errors in editor/backgrounds/
  edl). Swift uncompiled on this machine — device/CI build + the
  doc's QA list still owed. Status: in-progress, not device-verified.

- Scene before/after compare 2026-12-24: hold preview = unmasked
  original (tick on engage, release returns to chip), chip row
  Original|Matte|Split at BackgroundPanel top (only while the cut
  carries a background; tap again clears), split = draggable
  divider on the preview (original left, scene right, centre snap
  haptic), matte = refined alpha B/W (input matte for person-effect
  modes / background-less clips, black when no matte). Mechanism:
  NO second NativePreview and NO JS request toggle (either would
  rebuild the composition / restart the playhead per hold or drag
  frame) — one live native compare state per preview
  (MvmtPreviewCompareState on that preview's own instructions,
  P0-1 discipline), flipped via setPreviewCompare, seeded from the
  createPreview payload so rebuilds mid-compare don't flash the
  composite; the stage renders original/matte/split from the same
  frame graph (StagedClip.original/.matte, split = crop+over;
  Original early-exits before mask/plate so holding is cheaper
  than the composite). Transition windows: composite side exact,
  original/matte side crossfades at window progress (blend() twice
  in one graph would collide on fixed filter slots, P0-4); body
  spans exact in all modes. Preview builds with a background
  somewhere now stage background-less body spans too (ramp/dip
  spans excluded) so matte reads across cuts. Export safety, three
  locks: state is local editor state (never persisted/EDL/store);
  renderVideo strips `previewCompare` before the bridge (unit-
  tested strip in src/lib/previewCompare.ts); native builder
  creates/installs compare state only on preview builds (export
  instructions nil) and the renderer forces .off on mvmtForExport.
  Verified: test:preview-compare 6/6, eslint clean on touched
  files (editor/BackgroundPanel findings were concurrent swarm's,
  none on compare lines), full tsc errors all concurrent/pre-
  existing, none on compare lines. Swift uncompiled here — device
  verdict pending (hold feel vs scroll, divider drag, matte in
  chroma/render modes, transition-window crossfade approximation).
- LOOP POSTER switch + bloom restart + morph smoothness
  (2026-12-24, QA animated posters P0/P1): (1) Loop posters
  morph like stills: panel no longer cancels morph for loops;
  animate-off patch DEFERRED until amount lands at 0 (loop
  keeps video uri through settle, then still-frame payload
  lands on same frame; unmount flushes, plate switch inside
  window keeps off, reversing pending-off needs no patch).
  Native plate clock = runLocalClock * amount
  (posterPlateClockSeconds, loopSpeed.ts): amount 0 frozen
  poster frame (bloom anchor), 1 full speed, bloom/morph
  sweeps motion<->still; shader phaseTime likewise
  clock*speed*amount; drift/parallax already amount-scaled.
  Export parity: animate bool only, native bloom ramp same
  formula; off = still frame payload + native freeze.
  (2) Bloom/phase restart per cut fixed: poster RUNS (adjacent
  clips, same plate + poster config — continuityIdentity now
  includes poster config, JS posterRunIdentity mirrors;
  animationAmount/bpm/offset excluded) read run-local clock
  (builder posterRunStarts -> descriptor posterRunStartSeconds
  -> stageClip + shared continuity plate); bloom once per run,
  single clip blooms at own start; beat-pulse offset shifted
  by run start (withBeatPulseTiming, loops included).
  (3) Morph smoothness: preview rebuild per step assessed too
  heavy (createPreview+release+seek) — LIVE native channel
  instead (MvmtPosterMorphState per preview, seeded via
  previewPosterMorph, setPreviewPosterMorph rAF-rate updates,
  renderVideo strips + export nil, per-take scope takeIds).
  easeInOutCubic from resting amount (no 0.33 first-tick snap),
  final amount HELD not cleared (clear-snap fix), mid-flight
  reversal from current amount. Editor no longer stamps
  request (withPosterAnimationMorph kept, loops+scope aware).
  (4) Counter-parallax subject scale 1+0.02*amount (was fixed
  1.02 whenever drift nonzero = ~2% step at morph ends).
  (5) Loop bucket 30fps already landed by plate agent
  (videoBackgroundFrame, tolerance 0.02); LOOP_PLATE_BUCKET_FPS
  =30 in loopSpeed.ts records the contract.
  Verified: test:loop-speed 9/9 (new script; plate clock,
  morph ease no-snap/monotonic, run starts, bucket const);
  TS syntax clean on touched files; whole-tree tsc errors only
  in concurrent keyframes work (export.tsx/edl.ts), none in
  touched files in shown output; Swift brace balance clean,
  NOT compiled here — device verdict pending (morph feel,
  loop settle frame match, bloom-once across cuts).
- **ALL posters wired (2026-12-24, catalog P0):** supersedes the
  curated-core vertical-only still wiring for posters (creative-
  first personal build). Generated catalog block in backgrounds.ts
  (scripts/generate-poster-catalog.py, preserves ids/labels/
  gradients, ffprobe-gates loops at 10.000s/240f, rerun wires
  newly finished loops): HQ_POSTER 32 shader stills (V+H),
  POSTER_ART 18 detailed (V+H), PHOTO_POSTER 16 detailed (V only,
  no H exists), ANIMATED_LOOP 34 (18 poster-art V+H loops + 16
  photo V loops, detailed still = thumbnail/animate-off frame),
  ANIMATED_POSTER 10 HQ loops (9 finished + AI hero; legacy
  animated-* ids kept, new animated-hq-*; 23 HQ loops still
  generating, pending in QA appendix) + graphic 3 + gradient 6 =
  119 poster entries, all in ALL_POSTER_BACKGROUNDS (sanitize
  accepts every stored id, unknown drops to None). Panel sections:
  HQ posters / Poster art / Photo posters / Graphic posters /
  Animated loops / HQ loops / Moving posters. New entry field
  imageHorizontal; pure backgroundModuleForAspect (backgroundKinds,
  tested) picks imageHorizontal/videoHorizontal for 16:9/21:9,
  vertical otherwise, animate-off loop = still variant — shared by
  payload, requestNeeds and the export artwork gate (gate
  previously would have patched the video file for a frozen loop).
  prepareBundledBackgroundAssets now ambient-only (poster loops
  resolve on selection; export gates). SHIPPED SIZE: poster dirs
  426.3MB referenced (181 files), all backgrounds requires
  468.4MB/211 unique files — mostly 52 animated loops (~330MB);
  plain variants, 20 unnamed raw WebPs + sidecars, manifests/logs
  are orphans with reasons in the QA appendix
  (docs/audits/score-animated-posters-qa.md), 0 unexplained;
  .gitignore allowlist updated to the shipped set. Verified:
  generator --qa/--check (ids unique, 283 requires 0 missing),
  test:background-kinds 9/9 (incl. aspect/animate picker),
  scoped eslint clean on backgrounds/backgroundKinds (1
  pre-existing import/first warning; BackgroundPanel hook errors
  are concurrent user-plate code), scoped tsc backgroundKinds
  clean; whole-tree tsc OOM-killed under swarm load, expo export
  not run (requires-exist verified; export would copy ~468MB).
  Device verdict pending — panel now mounts 119 poster tiles.

## Keyframes + layered person effects (2026-12-24)

- **What:** song-frame keyframe tracks (speed / person scale /
  effect intensity / poster glow+depth / edge / light match,
  easing incl. hold, sparse absent=static) stored on the project;
  Scene-tab KeyframePanel (add key at playhead, delete, easing
  chips). Speed resolves in JS at the segment song frame and
  bakes into segment speeds + layout on edit; visual params stamp
  per segment into the background payload and evaluate per frame
  natively (Transitions.swift applyKeyframes) — one request
  builder for preview + export. Layered effects: ≤3 person-effect
  layers (opacity + normal/screen/multiply/overlay), owner
  Take.personEffectLayers mirrored into background.renderLayers
  (bottom layer mirrors legacy render/personEffect); equivalent
  one-layer stacks collapse to the legacy `render` payload
  byte-identically; real stacks emit `renderLayers`, each layer
  translated through personRenderPayload (the reconciler
  translation point) and chained natively through
  PosterStencilRenderer (slot=layer index) with alpha-weighted
  blend; effect intensity mixes stack↔natural. Layer list UI in
  BackgroundPanel (add/remove/reorder/edit via picker, opacity,
  blend).
- **Doc:** `docs/KEYFRAMES.md`.
- **Verified:** `npm run test:keyframes` 18/18 (sanitize/sparse,
  easing, layer edits/blend, legacy byte-identity, segment-frame
  resolution, speed-bake fixed point, Swift contract);
  test:poster-stencil 24/24, test:edl 64/64; scoped tsc over
  touched TS/TSX (incl. editor/export) clean. Swift uncompiled
  here — device/CI build owed (blend look, keyframe smoothness,
  continuity-window glow/depth static on shared plate).

## AI isolation QA P1 fixes (2026-12-24, score-ai-isolation-qa.md)

Verified against current tree (snapshot 11:12 UTC was already
stale: Settings preview-quality + EMA/tier row and editor
preparing chip had landed; expanded/relabelled, not duplicated).
Device UNVERIFIED — no CI/device evidence claimed.

1. Diagnostics readout: shared IsolationDiagnostics component in
   Settings → More settings and Scene → Quality & cache. Shows
   measured preview EMA/max/over-budget/frames, tier+mode+canvas,
   thermal state + Low Power, export frames, memory warnings,
   mask-cache bytes/ready/total counts (new read-only native
   personMaskCacheStats — prune would evict, so not reused).
   Refresh + Share plain text. Unmeasured = "not measured yet /
   not in this build"; scope note (graph+render only, decode/
   display excluded) rides in UI and share text. Pure formatting
   in src/lib/isolationDiagnostics.ts.
2. Light-match unification (P1-5): legacy lightMatch drives edge
   light wrap ONLY — native fixed brightness/contrast/saturation
   subject tweak (lightMatched) deleted; composite.colorMatch is
   the only subject colour match, documented in compositeMatch.ts
   / types / bridge / Swift / panel copy. Migration: composite
   ABSENT (all pre-existing stored backgrounds + payloads) =
   shadow/colour OFF, look preserved; PRESENT = defaults fill
   absent fields; NEW backgrounds stamp defaults explicitly
   (panel base + applyTakeEffectsToTake per-take stamp for takes
   with no stored plate/mask, since tile-pick is a template and
   the take mask wins the mirror). Sanitize keeps explicit
   default values (opt-in marker); patching absent starts from
   OFF so one slider cannot enable the other stage; panel Reset
   stamps defaults, never undefined. Native CompositeMatchResolved
   mirrors absent=off.
3. Missing plate / thermal / interim (P1-6, P1-3): panel checks
   user plate file existence and warns visibly; export gate stops
   with named error instead of silent near-black gradient
   (userPlateRefs: uri without catalogId, deduped). Export mask
   gate polls stage, labels paused-thermal, and a continuous
   90s thermal pause cancels prepare + stops export with visible
   error (Cancel live throughout). Editor chip now reads
   "preview is interim" (+ thermal variant); panel preparing copy
   discloses interim matte, unmeasured "then instant" removed.
4. Panel bloat (P1-7): Color & effects / Timeline clip / Poster
   art / Keying / Person / Animated poster / Quality & cache are
   collapsed disclosures (value on row); resting panel = scope,
   Locations, your media, Edge + Light match (+ Edge detail /
   Composite already collapsed). Quality & cache wires the landed
   preview-quality setting (Auto/Performance/Quality, same store
   as Settings), shows mask recipe (15 samples/s, quality auto —
   read-only info, no fake tier control: recipe is cache-keyed
   and fixed), diagnostics, and Clear mask cache (prune to 0).

Verified: test:isolation-qa 5/5 (new), test:composite-match 7/7
(migration semantics), test:background-kinds 9/9, whole-tree
tsc --noEmit clean. Swift not compiled here — CI/device verdict
pending (diagnostics numbers, composite look on new vs legacy
projects, thermal timeout, missing-plate notice).

## HQ export tiers + hi-res posters (2026-12-24)
- **Tiers:** new `src/lib/exportTiers.ts` (Standard/HQ/Max config: passes, supersample, bppf bitrate floor/cap, mask recipe, progress weights, measured-factor estimate) + segmented Render quality control on Export (Format chips unchanged, orthogonal axis). HQ = multi-pass clean stage -> grade/lyrics/watermark burn-in pass (`buildComposition(deferOverlays:)`, burn tool at delivery canvas, repair ladder rebuilds clean stage); Max = HQ + 1.25x supersampled stage (1350x2400 @9:16) Lanczos-downscaled in pass 2 (`CILanczosScaleTransform` in LookVideoCompositor, aspect-mismatch fallback) + hi-res offline mask {30fps sample/baked 60, .accurate, stored 1080-wide} gated/pinned/stamped at export. `maskShortEdge` plumbed JS->bridge->PersonMaskEngine recipe/key/stored-size/provider; standard key byte-identical (540|960|1280) so caches survive; encode ceiling scales with area. Progress weights 0.8/0.55/0.45 stage share; estimate = duration x bitrate bytes + pixel-pass work factor (no wall-clock promise). HQ/Max pass-2 failure fails visibly (no silent clean-stage delivery); result carries appliedExportTier/appliedSupersample. Docs: `docs/HQ-EXPORT.md` implemented vs designed (preview tier fidelity, transition-only Max mask, HEVC, persisted tier, VBR all designed-not-built with reasons).
- **Graphic posters:** procedural re-render at final scale — 2160x3840 vertical + 3840x2160 horizontal detailed (drawn, never upscaled; final-res detail pass; hires-manifest.json sha256). Wired same ids (`poster-graphic-*`, image+hires vertical, imageHorizontal=hires horizontal). 1080 plain+detailed archived unreferenced to `assets/backgrounds/archive/posters-graphic-1080/`.
- **Poster-hq/art ceiling:** sources are 1080-wide raster, no hi-res master in repo — no fake upscale shipped. Labeled 1.25x overscan derivatives (1350x2400/2400x1350, `scripts/poster-overscan.py`, per-file manifest "no detail added") for all wired stills (64 hq + 36 art-detailed), wired same ids incl. animated animate-off frames. Plain hq/art retained as regeneration source masters. Bundle net ~+18MB stills + ~4.8MB graphic hires — catalog bundle decision still open.
- **Verified:** export-tiers tests 6/6 (config/bitrate/estimate/mask-stamp/native mirrors), scoped tsc export.tsx+backgrounds+exportTiers+personMasks clean, eslint 0 errors (1 pre-existing exhaustive-deps warning), all backgrounds require() targets exist, poster dims probed, contact-sheet visual check (horizontal anchors fixed to keep hero elements). Swift NOT compilable here — brace balance + pattern-consistent only; device verdict pending (Max mask prep time/thermals, Lanczos pass, HQ two-pass lyrics).

## HQ export + hi-res posters — re-dispatch audit (2026-12-24)
- **Audit first:** prior landing verified in tree, not redone — exportTiers config/UI/native multi-pass/Max supersample+Lanczos/hi-res mask, graphic hires 2160x3840+3840x2160 (dims probed, 6 files), poster-hq 64 + poster-art 36 labeled 1.25x overscan (1350x2400/2400x1350), graphic 1080 plain+detailed archived unreferenced, 286 backgrounds require() targets all exist, no plain poster-hq/art still referenced. Docs/HQ-EXPORT.md implemented-vs-designed already present.
- **Gap fixed 1:** no `test:export-tiers` package script existed, so `npm test` never ran the tier tests. Added (compiles exportTiers+exportSize+stageCache).
- **Gap fixed 2 — staged-cache feasibility:** new pure `src/lib/stageCache.ts` (deterministic stage key excluding pass-2-only grade/lyrics/watermark/encode fields, honest HighestQuality size range 0.35-0.8 bppf, feasibility verdict vs 1.2GB/2-entry LRU policy + free-space guard, eviction plan) + feasibility section in docs/HQ-EXPORT.md. Verdict: feasible; native disk cache Designed-not-built (source fingerprint validation, guard re-run, honest hit progress) — stale-stage risk needs device proof.
- **Verified:** `npm run test:export-tiers` 9/9 (6 landed + 3 stage-cache). Swift uncompiled here; device verdict still pending for HQ/Max render + poster look.

## Ambient P0 re-export + plate downscale (2026-12-24)
- **Ambient decode risk closed.** All 20 ambient loops re-exported from the
  Pexels manifest sources (`scripts/reexport-ambient.py`, resumable,
  ffprobe-verified per file): best available source variant per scene
  (3840x2160: city-night, studio-loft, sunset-horizon, mountains;
  2560x1440: beach-waves, cafe-latte; 1920x1080 only: forest-sunlight,
  neon-sign, rocky-coast, mountain-lake-sunset — verticals for those four
  are a 607x1080 centre crop upscaled 1.78x, unavoidable from the source),
  ONE seamless loop unit each (7-11.5s, 1s crossfade seam, tail
  continuation into head) instead of the unit repeated to 60.58s,
  vertical 1080x1920 + horizontal 1920x1080, H.264 High **yuv420p,
  limited range, BT.709 tagged**, native fps (29.97->30, 23.976->24),
  crf 23 / maxrate 4.5 Mbps / 1s GOP, ~3.8-5.2 Mbps actual. Frame counts
  aligned so `loopSeconds*30` is integral (24fps: multiple of 4 frames;
  25fps: multiple of 5) for the native 30fps bucket wrap. Posters
  regenerated at 1080x1920/1920x1080. Root cause of the original
  yuv444p: ffmpeg `xfade` negotiates yuv444p/gbrp output regardless of
  input format — `format=yuv420p` must follow the fade (script does).
  Seam spot-check (city-night vertical): last->first frame PSNR 23.7 dB
  vs 25.1 dB for a normal adjacent pair — seam step is within normal
  frame-to-frame motion.
- **Sizes.** Ambient set 43.0 MB -> **127.7 MB** (video 41.4 -> 123.8 MB,
  posters 1.65 -> 3.89 MB): 1080p at ~5 Mbps for 10 scenes x 2 aspects,
  all `require()`d so all bundled. That is the audit's ~120 MB estimate
  and the price of decodable 1080; if bundle size bites, the lever is
  on-demand download or shipping one aspect (see bundle options), not
  re-starving bitrate. Originals (20 mp4 + 20 posters + manifest)
  archived outside the repo at
  `~/workspace/mvmt-archive-backgrounds/ambient-720-yuv444p-2026-12-24/`
  (43.0 MB). `backgrounds.ts` ambient `loopSeconds` now per-scene exact
  periods (11/9.7/11/9.8/9.2/11.5/11/11/7/11); manifest rewritten with
  codec/profile/pix_fmt/range/frames/source_file_used per variant.
- **Plate downscale (Transitions.swift).** `plateOverscan = 1.25`:
  still/video plates are placed into a 1.25x-canvas plate and the graph
  scaled back to canvas extent, so poster motion (peak ~1.21x) zooms
  into real pixels and the resting plate downsamples 1.25->1. Stills:
  `CILanczosScaleTransform` pre-scale to placed-plate size before
  placement (downscale only, never upscale a small still; filter slot
  keyed by plate cache key so a cached lazy graph can't be rewritten by
  a later still), cached in the byte-budgeted LRU at 1.25x-plate cost.
  Video: `AVAssetImageGenerator.maximumSize` computed from track display
  size + fit/fill to cover/fit the 1.25x plate, capped at natural size
  (never generator-upscale; fixes landscape-source-in-portrait-canvas
  shrinking to plate width then ~3x affine upscale), cache cost = actual
  decoded frame bytes. Plate motion buckets 0.1s -> **30fps (1/30s)**,
  pure function of composition clock (floor; preview/export request the
  identical bucket), tolerance 0.02s (contains nearest 24/25/30fps
  source frame, never a neighbouring bucket's). Perf note: a playing
  video plate now decodes up to 30 generator frames/s (was 10) — bounded
  by the 64 MB video-frame LRU (~4-5 frames at 1.25x 1080x1920), device
  thermal check still owed.
- **Graphic posters:** requires now point at `-hires-detailed`
  vertical+horizontal (landed in parallel work; verified present,
  0.60-0.90 MB each) — supersedes the plain/-detailed swap.
- **yuvj420p range check.** Catalogued animated-poster-hq loops were
  full-range yuvj420p tagged bt470bg/unknown transfer+primaries
  (matrix/range misread risk vs the sRGB stills). Three had already
  been re-rendered 1080x1920 yuv420p/tv/bt709 in parallel work; the
  remaining three (cyan-cyber-grid, gold-luxury-hiphop, pink-punk-zine)
  converted by `scripts/fix-animated-loop-range.py` (proper
  full->limited + bt470->bt709 conversion, crf 17, dims/frames
  preserved, originals archived to
  `~/workspace/mvmt-archive-backgrounds/animated-yuvj420p-2026-12-24/`):
  1.69->2.63 MB, 1.44->2.45 MB, 1.37->2.55 MB. All six catalogued loops
  now probe yuv420p/tv/bt709. Swift uncompiled here — device verdict
  pending (ambient plate decode + motion smoothness, poster drift
  sharpness, preview/export parity).

## Bundle optimizer round 2 — ambient + poster-hq HEVC (2026-12-24)
- **Re-encoded all 30 catalogued H.264 videos** in ambient (20) +
  animated-poster-hq (10, incl. ai/) to HEVC Main/hvc1/yuv420p/tv/bt709
  (`scripts/optimize-bundle-round2.py`, x265 preset faster, scenecut off,
  faststart; ambient crf 22 / VBV 3.2 Mbps, HQ crf 21 / VBV 4 Mbps,
  720p HQ trio crf 23 — see below). Same filenames, `backgrounds.ts`
  requires untouched. Dims/fps/frame count/duration preserved exactly
  (ffprobe-verified all 30 in place vs archived originals), and the
  existing GOP structure kept exactly: ambient 1s keyint (plate random
  access), HQ 1080p 2s, HQ 720p single-GOP loop unit — loop seams
  unchanged. Matrix converted properly (smpte170m -> bt709 on the four
  720p HQ loops); `setparams` needed because the 1080p HQ sources carry
  unknown primaries/transfer, which libx265 otherwise propagates into
  the VUI despite `-color_*` options (verify caught it).
- **Sizes.** Ambient video 123.78 -> **66.35 MB** (catalogued ambient
  incl. posters 125.43 -> 68.01); animated-poster-hq 64.58 -> **28.16
  MB** (before-figure at swap; cyan-cyber-grid was seamfix-rewritten
  8.76 -> 7.11 MB by a parallel agent mid-round and encoded from the
  settled version). Catalogued shipped total (unique backgrounds.ts
  requires) 475.23 MB at round start -> **369.26 MB** after (animated
  also fell 188.14 -> 177.67 MB from parallel work in the same window;
  this round's own saving is 93.85 MB). Originals archived outside the
  repo at `~/workspace/mvmt-archive-backgrounds/bundle-round2-2026-12-24/`
  (30 files, 188.36 MB, subpaths preserved).
- **720p HQ trio grew slightly.** acid/bokeh/bw were starved H.264
  Constrained Baseline at ~1.8-2.0 Mbps; HEVC crf 21 grew all three, so
  they were redone at crf 23: bokeh 2.52 -> 2.00, bw 2.23 -> 2.25, acid
  2.30 -> 3.07 MB (trio net +0.27 MB) in exchange for correct bt709
  tagging and visibly less starved quality. Revert acid alone if the
  bundle decision prefers the 0.77 MB.
- **Quality (SSIM All vs original, full file).** Ambient: cafe-latte-h
  0.993, forest-sunlight-v 0.987, beach-waves-v 0.976, city-night-v
  0.958 (cap-bound busy night scene at 3.2 Mbps VBV — the worst case;
  preset medium tested 0.966 at equal size but +53% encode time on the
  contended cell, faster kept for round-1 parity). HQ: pink-punk 0.990,
  acid (crf 23) 0.982, grunge-ai 0.977. Static ambient scenes collapse
  (cafe-latte 5.99 -> 0.95 MB); busy scenes sit at the VBV cap
  (~4.6 MB/11s). Device verdict pending (HEVC plate decode/seek on
  device, esp. 1s-GOP ambient random access).

## Animated loop seam fix (2026-12-24)
- **52 `animated/` loops regenerated** procedurally from catalog stills
  (`-detailed` variants of the animated.json sources; every loop had a
  still, so no crossfade salvage) via generalized
  `scripts/animate-poster-backgrounds.py` (now orientation-aware
  1080x1920/1920x1080, expanded themes, neutral palette for monochrome
  art, `--hevc` mode) driven by new resumable
  `scripts/seamfix-animated-loops.py`. Periodic integer-cycle motion
  (Ken Burns cosine, 20-cycle beat pulse, glow/sweep wrap, theme
  overlays, performer zone clear), HEVC Main hvc1 yuv420p tv bt709
  crf21 VBV maxrate 3.6M bufsize 7.2M single GOP keyint=240,
  24fps/240f/10s, same filenames/ids (preset faster first 10,
  veryfast rest; seam margin 0.978+ at faster).
- **Seam SSIM (frame239 vs 0, full-res native YUV): 0.714/0.927
  min/median before -> 0.971/0.982/0.990 min/median/max after;**
  mid-loop (119 vs 120) min 0.997. Every file ffprobe-verified
  (codec/profile/tag/pix_fmt/range/matrix/dims/fps/frames/duration).
  Size 188.1 -> 137.6 MB, max file 4.09 MB (target ~4 MB).
- **3 `animated-poster-hq` loops** (acid-green, bokeh, bw-graffiti)
  regenerated at batch spec (H.264 crf18 GOP48 1080x1920) from
  poster-hq stills: seam 0.964-0.970 -> 0.981/0.984/0.991, mid min
  0.996, 7.1 -> 22.2 MB (bundle-round2 HEVC pass may shrink later;
  its 6 earlier HQ loops already swapped to HEVC in parallel work).
- Originals archived `~/workspace/mvmt-archive-backgrounds/animated-seamfix-2026-12-24/`
  (animated/ + animated-poster-hq/ + state/log). Manifests updated
  (animated.json codec/bytes/seam; HQ manifest 3 entries + notes).
  Full per-file table: `docs/audits/animated-loop-seamfix-2026-12-24.md`.
- **Catalog:** reran `scripts/generate-poster-catalog.py` — ids and
  video requires identical (135 ids, 82 mp4; 3 HQ loops were already
  wired), so nothing new to wire; generator output would have
  reverted overscan stills to plain (generator not overscan-aware),
  so existing backgrounds.ts kept. All 286 requires exist; scoped
  tsc backgrounds.ts clean. Device verdict pending (HEVC loop
  playback/seam on device).
- Beat pulse + bundled-artwork gate fixes (2026-12-24, follow-up to the
  earlier beat-pulse/bundled-artwork entry — verified in tree first:
  bpm stamping, prepare-on-mount and the export gate had landed; gaps
  closed here): (1) `beatPulseTiming` now also emits bpm/beatOffsetSeconds
  for beatSync-only loop plates (the grid loopSpeed quantized against;
  native pulse still gates on beatPulse), and BackgroundPanel shows the
  Beat pulse toggle on loop plates too (native pulses any poster plate).
  No measured tempo exists in project/track analysis, so the assumed
  120 BPM grid remains, panel-labelled assumed; a measured BeatGrid
  passes through `beatPulseTiming`/`withBeatPulseTiming` unchanged.
  (2) `prepareBundledBackgroundAssetsForTakes(takes)` pre-resolves every
  catalog plate the project uses (all aspect/animate variants of those
  entries only, never the whole catalog) on editor open / background
  change and returns named unresolved labels, shown in a chip over the
  preview — missing artwork is a named error, not a silent gradient;
  export gate unchanged (stops with named error). (3) Catalog generator
  is overscan/detailed-aware (`best_still`: overscan-1.25x > detailed >
  plain for poster-hq/poster-art stills and loop animate-off stills),
  orphan reasons updated, and `--check` now fails when the generated
  block differs from backgrounds.ts (names stale entry ids). Evidence:
  generator rerun diff vs backgrounds.ts EMPTY, `--check` exit 0
  (110 poster entries, 0 unexplained orphans); new
  `tests/background-beat-artwork.test.cjs` 8/8 (`npm run
  test:background-beat-artwork`) covering assumed/measured timing,
  still+loop payloads, run-local phase, uri aspect/animate chain,
  named gate failures + retry; take-effects 10/10, loop-speed 9/9,
  full `tsc --noEmit` clean, eslint touched files 0 errors (1
  pre-existing import/first warning in backgrounds.ts). Device verdict
  pending (pulse on loop plate + artwork chip on device).

## Final small fixes (2026-12-24)
- Mix & Master empty state invisible on web (iteration3-mix-master.png:
  pure black under header, card in DOM): `panelEmpty` is `flex: 0`
  (content-sized) but the non-profile `ScrollView` inside it was
  `styles.tabScroll` (`flex: 1`) — with no bounded parent height it
  collapses to 0px on web and clips its content. Fix in
  `src/app/project/mix-master.tsx`: when `!track` the ScrollView uses
  new `tabScrollEmpty` (`flexGrow: 0, flexShrink: 0, flexBasis: 'auto'`,
  content-sized) instead of `tabScroll`; with a track the panel is
  `flex: 1` and `tabScroll` is unchanged. No other layout touched.
- `app.json` expo-splash-screen `backgroundColor` `#101114` (old
  graphite) -> `#000000` (theme `colors.base`). Only splash entry;
  no other `#101114` in app.json.
- Lint: StudioContext exhaustive-deps fixed — `setResolution`/
  `setFrameRate` (both stable `useCallback([])`) added to the big
  value `useMemo` deps; identity never changes, no behavior change.
  whisper.ts unused-var warning (`assertAvailable`) was stale ESLint
  cache (`.expo/cache/eslint/`): no such symbol in the file (line 64
  is `clamp01`); `touch` forced re-lint and the warning is gone, no
  source change. Remaining 2 warnings left (out of scope / not
  trivially safe): export.tsx unnecessary dep
  `bundledBackgroundAssetsVersion` (version-bump invalidation),
  backgrounds.ts import/first.
- Evidence: `tsc --noEmit` clean; `expo lint` 0 errors, 2 warnings
  (above); `npm run test:mixmaster` 46/46. Web/device paint of the
  empty state not re-rendered here (no react-native-web in tree) —
  verdict pending next screenshot round / device.

## 2026-12-25 — P0 core-flow rescue, big loop (device: tabs still dead on 51648595798)

Root cause tabs: measured-height PanelAccordion deadlocked at 0 — ScrollView (flexShrink 1, maxHeight only) inside height-0 clipped ancestor measures 0 forever. Fix 7474087: accordion deleted, tab body explicit height above pinned tab row; wave B refined to 34% window + preview reserve sizing + flex tab segments.
Waves: A core flow (Full/Region toggle removed, drag handles only 0.1s; in-Modal GestureHandlerRootView; record races), B editor populated, C scene/native (transition preview mutableCopy strip + span registry, mask crash hardening), D export/shell (completion key, blur pause, haptics dedupe, persistence), E populated QA (all 6 tabs verified painted, 38 screenshots, ~6.8/10).
Pass 2: shuffle landing pinned actions, Studio hero recent-with-content, Modes direct rows, Mix off-state.
Adversarial critic ~6/10: export completion artwork-path P0, duration race, record arm swallow, registry clobber.
Pass 3: all critic P0/P1 fixed (exportCompletionKey, URI-tagged duration, record try/finally+queued stop, per-preview span generations, mask unlock/cache).
Gates: 31 test suites pass, tsc clean, lint 0 errors. Swift/device unverified until CI + Jaizon phone.
Audits: docs/audits/{core-flow,editor-populated,scene-native,export-shell,populated-qa,pass2,pass3,pass3-native}-2026-12-25.md

## 2026-12-25 Mask tab / chroma deletion (Jaizon)
- Delete chroma key entirely; keep only person isolation; never call it "AI" in app UI copy.
- Dedicated bottom tab "Mask": enable per take, background choice, edge/feather/expand, person scale/position, effect types, apply-to-all, before/after, simple dark pro-editor.
- Waves disjoint: (A) native modules/mvmt-compositor chroma removal, (B) JS lib/types/tests chroma removal + migration ignoring old keying fields, (C) editor+BackgroundPanel->Mask tab UI/copy. Contract: old projects' background.keying ignored/dropped on sanitize; native instruction decode tolerates/absent keying.
- Preserve sync/shuffle timing. CI green exact commit + populated Mask QA screenshots required.
- Done locally Dec25: chroma deleted JS+native, Mask tab (This take/All takes, Poster/Ambient/Yours, Original/Matte/Split, This cut toggle+pair, Edge/Position/Effect sections), burst removed per Jaizon, per-cut toggle/swap/pair kept. Populated QA ~/workspace/mvmt-progress/mask-tab-2026-12-25/contact-sheet.png. Tests 30 suites pass, tsc clean, lint 0 errors.

## 2026-12-25 late — third tab failure, fixed-column editor + preview rebuild
Own failure plainly: tabs shipped broken three times; populated QA did not match device layout. Edit mode restructured: no page ScrollView, fixed column header/preview/transport/timeline/panel/tab-row with computed bands (src/lib/editorLayout.ts, assertion tests 393x852/430x932/390x844), panel always visible ~40% with tab row, cut inspector replaces panel on cut tap, six flex tabs (Mask, no Scene). Preview: any transition/mask/effect/look edit emits loading, rebuilds async, swaps in, old-frame status suppressed during rebuild, transition selection parks+plays across boundary. Critic P0s (band overflow +22pt, stale overlay clear) fixed. Device verdict pending.

## 2026-12-31 — Kick/snare cutting, preset swap clears, fast/rapid mask, backgrounds over everything (Jaizon device verdict on Dec 30 build)
Jaizon: cut on snare/kick option; effects don't clear fully swapping Auto preset; fast/rapid + mask "unable to show", fast-cut Auto presets don't work; backgrounds must work over any Auto/mask effect.
Root causes: (1) no onset data existed — assumed 120 BPM grid. (2) Auto apply was field-merge with no provenance: no-pattern presets preserved previous outline, rhythm re-cuts compounded, placements append-only. (3) Transition window ate whole masked segment at rapid/fast-cuts lengths (15f transitions on 7-15f pieces, body 0-1f), native overlay inserts overlapped/substituted main track. (4) Dec 30 background fix changed consumer only; every producer still stamped outlineOnly:true discarding plate; native matte failure returned raw room.
Built (34 agents: 8 diagnosis, 9 implementation, 6 critics, 5+3 fix waves, 3 rescore): native DrumOnsetAnalysis (stream-decode 22050Hz mono, 3 biquad bands low/mid/high, detached utility, completeness/ASBD guards) + JS classifier (smoothed low envelope vs sustained-bass ripple, layered kick+snare gates calibrated to filter-realistic envelopes, honest heuristic limits in code) + Beat|Kick|Snare|Both cut-on option, pace = minimum-shot gate, sparse-gap hybrid subdivision, cached analysis, honest fallback notes. Auto provenance stamps + autoBase snapshot with continuous rebase: swap/None restores pre-Auto structure incl. rhythm, manual/locked edits preserved/adopted, scoped overlap strip, legacy strip, None card. Transition body reserve half <= floor(minNeighbour/3) JS+Swift on EDL 30fps grid (preview=export seconds), no main-track substitution, dip degrade. Backgrounds plate-wins over outlineOnly/Auto/mask in every effect state incl. explicit none; outline with no plate = original room (no invented poster); matte failure = plate-only + surfaced failure status, never raw room.
Critics: swap 4->6->wave2 fixes, kick 5->7.5->calibration wave, backgrounds 8->9, fast/mask 7->8, Swift 8. Gates: 35 test suites, tsc clean, lint 0 errors (2 pre-existing warnings). Swift/device unverified until CI + Jaizon phone — not fixed until his test: kick/snare accuracy on real songs, swap clearing, fast/rapid mask visibility, backgrounds over Auto/mask, lag/thermals, preview/export parity.
