# MVMT Studio — Dark Editor Redesign Spec

**Status:** Architect spec, docs only. No code in this document.
**Date:** 2026-12-24
**References:** `~/workspace/mvmt-redesign-dark-v2/01..10-*.webp` (10 mockups, all viewed)
**Style refs (Jaizon):** Lightroom mobile Adjust panel; GoPro Quik Trim/Speed/Music
**Supersedes visually:** graphite `#101114` / warm-white `#F4F1E9` / acid-lime `#C9F36B`
identity in `src/theme.ts` and `docs/DESIGN_SYSTEM.md` (§1, §3 visual treatment).
`DESIGN_SYSTEM.md` IA, journey, and behaviour (§2, §3 flows, §4–§7) remain in force
unless this spec explicitly overrides a visual rule.

> Traditional native-iOS dark pro-editor. Black background, media dominant on top,
> dark tool panel on the bottom, teal-cyan accent. Simple pages: **max ~5 visible
> element groups per screen, one primary action, huge negative space.** Anything
> beyond that lives behind a tab row, a sheet, or a disclosure — never stacked
> on the page. Bloated / info-full screens are rejected.

---

## 0. Non-negotiables (behaviour is not being redesigned)

This is a **reskin + layout simplification**, not a feature change.

1. No new features from mockup props. Mockups invent things (search icon in 02,
   Watermark toggle in 10, Library/Recent song tabs in 03, A/B in 08 if not
   already present, "Auto Volume" wording in 09). Implement a control **only if
   it already exists** in the app; otherwise omit it. Never ship a dead control
   to match a picture.
2. Do not touch shuffle cut timing, music synchronization, sync calibration,
   preview/export parity, EDL, or native compositor code. Visual layer only.
3. No Look selected = no grade. Looks never auto-apply, never in live camera.
4. Record button centre is **teal, never red** (04). Timer pill icon-only.
   Camera stays clean: no song title/artist display on the record screen.
5. Guided flow stays Record → Takes → Shuffle/Edit → Export. Later steps stay
   unreachable before anything is recorded. Creative tools in the editor;
   only true settings in Settings.
6. iOS only, system font only (SF Pro). No `fontFamily` anywhere. No custom
   display font for the wordmark — set it in SF Pro (see §2).
7. Mockup errors are not spec. Known ones, do not reproduce:
   - 10 Settings bottom bar reads Projects / Settings / Export — wrong.
     Real tabs everywhere: **Studio / Projects / Settings**.
   - 01 has a gear top-right *and* a Settings tab — keep the tab only, drop the gear.
   - 07/09 preview is landscape-ish — real preview keeps the project aspect
     (9:16 primary); letterbox on black, never crop to match the mockup.
   - Status-bar times/battery, "RECENT", durations, song names are props.

---

## 1. Design tokens

Replace token *values* in `src/theme.ts`; **keep token names stable** so screens
migrate one at a time. Add new names only where marked `NEW`.

### 1.1 Colour

| Token (existing name) | Old value | **New value** | Use |
|---|---|---|---|
| `base` | `#101114` | **`#000000`** | Screen background. True black everywhere. |
| `groupedBackground` | `#101114` | **`#000000`** | Same as base — no grouped grey page. |
| `card` / panel `NEW: panel` | `#17181D` | **`#1C1C1E`** | Bottom tool panel, list rows on black, tab bar surface if needed. iOS `secondarySystemBackground` (dark). |
| `cardPressed` | `#1F2026` | **`#2C2C2E`** | Pressed card/row. |
| `elevated` | `#1D1E24` | **`#2C2C2E`** | Chips (unselected), segmented track, selected list row, popovers. iOS `tertiarySystemBackground` (dark). |
| `separator` | `rgba(244,241,233,.10)` | **`rgba(255,255,255,0.08)`** | Hairlines only. 1pt (use `StyleSheet.hairlineWidth` where possible). |
| `label` | `#F4F1E9` | **`#FFFFFF`** | Primary text/icons. |
| `labelSecondary` | `rgba(244,241,233,.68)` | **`#98989F`** | Secondary text, unselected tabs/icons, values, dates. iOS `secondaryLabel` (dark) approx. |
| `labelTertiary` | `rgba(244,241,233,.42)` | **`rgba(152,152,159,0.6)`** | Timestamps, placeholders, disabled. Sparingly. |
| `material` | `rgba(16,17,20,.78)` | **`rgba(28,28,30,0.72)`** | Translucent pills over camera/media (zoom pill, duration badge). |
| `materialBorder` | `rgba(244,241,233,.22)` | **`rgba(255,255,255,0.14)`** | Border on material pills/badges only. |
| `accent` | `#C9F36B` | **`#00C2D1`** | Teal-cyan. **Selection / timeline / primary action ONLY** (see §1.2). |
| `accentDim` | `rgba(201,243,107,.16)` | **`rgba(0,194,209,0.16)`** | Selected chip wash, waveform unselected-region contrast partner, focus glow. |
| `onAccent` | `#14160C` | **`#000000`** | Text/icon on teal fill (01/09 primary buttons read black-on-teal). White on teal only for the Shuffle/Reshuffle label+icon (05/06) — see §3.4. |
| `danger` | `#FF453A` | **`#FF453A`** (unchanged) | Destructive only. Never the record button. |
| `success` | `#7BD88F` | **`#30D158`** | iOS system green, sparingly (export done). |
| `iridescent` | lime ramp | **DELETE** | No gradients on surfaces, buttons, or the record ring. Flat teal. |
| `NEW: track` | — | **`rgba(255,255,255,0.18)`** | Slider / progress unfilled track. |
| `NEW: waveformDim` | — | **`#3A3A3C`** | Waveform outside selected region (03); grey waveform body in Mix (08) uses `#98989F` at reduced opacity. |

No other hues. No purple/blue secondary accent, no lime remnants, no warm-white
remnants. A `grep` for `C9F36B|F4F1E9|101114` in `src/` must return zero hits
when the redesign is done (ledger check).

### 1.2 The teal rule (the whole identity in one rule)

Teal `#00C2D1` appears **only** for:

- the one primary action button on a screen (New Video, Shuffle, Reshuffle,
  Use in Project, Export);
- selection: selected tab-bar item, selected chip, selected project/take/clip
  outline (2pt), selected song check, zoom `1x` value, A/B selected segment;
- timeline/waveform: playhead, selected region bars + handles, selected clip
  outline, EQ curve (08), slider filled track;
- switch ON state; "Done" text button in a sheet (03);
- record button centre (04).

Teal is **never**: body text, headings, icons at rest, tab-row underline
(that is white, §3.2), borders/decoration, backgrounds of panels/cards,
or a second button on the same screen. If two things on a screen are teal
fills, one of them is wrong. (Selection outline + primary button coexisting,
as in 05, is the sanctioned exception.)

### 1.3 Typography — SF Pro system scale

Keep existing `type` token names; adjust to native iOS sizes/weights:

| Token | Size / weight | Use | Mockup |
|---|---|---|---|
| `largeTitle` | 34 / 700, ls 0.2 | Projects, Settings headings | 02, 10 |
| `title1` `NEW` | 28 / 700 | Panel titles: Mix & Master, Export | 08, 09 |
| `title2` | 22 / 700 | Wordmark `MVMT` (see below), sheet titles | 01 |
| `headline` | 17 / 600 | Nav-bar title (Choose Song, Shuffle), row titles, primary button label | 03, 06 |
| `body` | 17 / 400 | Settings/list rows, slider labels | 07–10 |
| `subhead` | 15 / 400 | Secondary row text, chip labels, tab-row labels at rest* | 03, 09 |
| `footnote` | 13 / 400 | Dates, artist/album, toggle subtitles | 02, 03 |
| `caption` | 12 / 500 | Duration badges, tab-bar labels, timestamps | 02, 06, 07 |

\* Editor tab row (07) reads larger: 17 / 600 selected, 17 / 400 secondary
unselected. Song-picker tab row (03): 20 / 600 selected, 20 / 400 unselected.
Use one `tabLabel` style per surface, not per screen improvisation.

- **Wordmark:** `MVMT` 28 / 700 ls 1.0 white, `STUDIO` beneath at 11 / 500
  ls 6, `labelSecondary` (01). In nav bars (08/09) single line: `MVMT Studio`
  17 / 600. Never both wordmark and a large title on one screen except
  Settings (10), where the small wordmark sits above `Settings`.
- Numbers that change (time, dB, slider values): tabular figures
  (`fontVariant: ['tabular-nums']`), `labelSecondary`, right-aligned.
- No ALL-CAPS except badges (`RECENT`-style, 11 / 600 ls 0.8) and `STUDIO`.

### 1.4 Spacing & radii

Spacing scale unchanged in spirit, tightened to the mockups:

```
xs 4 · sm 8 · md 12 · lg 16 · xl 20 · xxl 28 · xxxl 40
screenPadding: 20   (horizontal inset for all non-media content)
panelPadding:  20 horizontal, 16 top, safe-area bottom
sectionGap:    28   (between the ≤5 groups — negative space is the design)
```

Radii:

```
sm 8      badges, small thumbs
md 12     chips, list-row selected wash, artwork
lg 16     cards, project/take thumbnails, primary buttons, media preview
sheet 20  bottom tool panel TOP corners only; sheets
pill 999  zoom pill, Reshuffle, segmented control, switches (native)
```

Media that bleeds to the screen edge (04 camera, 05/06 preview) has radius 0.
Media inset by `screenPadding` (01 hero, 07/09 preview) has radius `lg` (16–20
acceptable; pick 20 for the 01 hero, 16 elsewhere, and be consistent).

### 1.5 Elevation, borders, motion

- **No shadows** on black. Separation = surface step (`#000` → `#1C1C1E` →
  `#2C2C2E`) + hairline where two same-level surfaces meet.
- Borders: hairline `separator` only, except selection outline 2pt teal and
  material-pill border. No card outlines on black.
- Pressed state: surface steps up one level (`card`→`cardPressed`) or opacity
  0.7 for text/icon buttons. No scale bounce.
- Motion: native only — sheet slide, tab underline slide (200ms), selection
  outline fade. No decorative animation. Respect Reduce Motion.
- Touch targets ≥ 44×44pt even when the glyph is 22pt.

---

## 2. Layout grammar (every screen)

```
┌─────────────────────────────┐
│  nav / title (minimal)      │  ← black, no bar fill, hairline only if scrolling under
│                             │
│  MEDIA (dominant, top)      │  ← preview / hero / waveform / grid. The star.
│                             │
├─────────────────────────────┤
│  BOTTOM TOOL PANEL #1C1C1E  │  ← radius sheet on top corners, or:
│  tab row · sliders · chips  │    plain black + primary button (01/05)
│  ONE primary action         │
└─────────────────────────────┘
     tab bar (tabs only)        ← black, hairline top
```

Rules:

1. **≤5 visible groups.** Count: title/nav = 1, media = 1, panel (incl. its tab
   row) = 1, primary action = 1, tab bar = 1. If a screen needs more, the extra
   goes behind a panel tab or a sheet.
2. Media first, tools second. Never put a form above the preview.
3. One primary action per screen, pinned in/above the panel, full-width
   (except Reshuffle pill, §3.4). Secondary actions are text/icon buttons.
4. Huge negative space is intentional (01, 10 are half empty — keep them so).
   Do not fill empty space with tips, stats, or upsells.
5. Safe areas respected; panel content pads for the home indicator; tab bar
   is the native one restyled, not a custom floating bar.

---

## 3. Components

### 3.1 Bottom tool panel

- Fill `panel #1C1C1E`, top corners radius `sheet` (20), bottom corners 0,
  bleeds to left/right/bottom edges. No border, no shadow, no grabber
  (it is not draggable unless the existing sheet already is).
- Internal padding: 20 horizontal, 16–20 top. Rows separated by hairlines
  inset to the padding edge (07/08/09).
- Panel height is content-driven, roughly the bottom 35–45% on editor/mix/
  export (07/08/09), bottom ~50% on song picker (03). Media gets the rest.
- Where the mockup has no panel (01, 02, 04, 05, 06, 10), content sits
  directly on black — do not add a panel to "match the system".

### 3.2 Tab row (in-panel tabs — Lightroom pattern)

From style ref 1 (Light/Color/Mix/**Grading**/Vignette/Grain) and 03/07:

- Horizontal row, left-aligned (03) or evenly spread (07, 3 tabs).
  Scrollable horizontally if >4 tabs (editor tool tabs); never wrap, never shrink text.
- Selected: white, 600 weight, **white underline 2–3pt** directly under the
  label, width = label width. Unselected: `labelSecondary`, 400, no underline.
- Hairline under the whole row. Underline sits on the hairline.
- **Underline is white, not teal** (03, 07, Lightroom ref). Teal here would
  break §1.2 — tab selection is already shown by weight + underline.
- Switching tabs swaps panel content only; media/timeline above never moves.

### 3.3 Sliders (thin, white thumb)

From 07/08 and Lightroom ref (label left, value right, thin track):

- Track height 3–4pt, radius pill. Filled portion teal, remainder `track`.
- Thumb: **white circle 24–28pt**, no border, no shadow (subtle shadow
  acceptable only if the native slider provides it). Thumb is never teal.
- Label `body` white left; value `body` `labelSecondary` tabular right,
  same baseline row above the track (07) — or inline label–slider–value
  for compact rows (08 Bass/Treble). Pick per surface, consistently.
- Min/max captions only if the unit needs them; value always shown.
- Bipolar sliders (warmth, EQ dB): fill grows from centre; centre tick optional.
- Use the existing slider component restyled; do not change ranges/steps/
  callbacks. Hue-style rainbow tracks (Lightroom ref) only for an actual hue
  control if one exists.

### 3.4 Buttons & chips

- **Primary:** full-width (screenPadding inset), height 56, radius `lg` (16),
  teal fill, label 17/600. Label colour: black (`onAccent`) for New Video /
  Export / Use in Project (01/09; 08 reads white — black is the spec, note
  the deviation in the ledger if kept white). **Shuffle / Reshuffle:** white
  label + shuffle glyph (05/06) — the one white-on-teal exception, because
  the glyph+word lockup is the brand moment.
- **Reshuffle variant:** centred pill (radius `pill`), min-width 220, height 56,
  flanked below by Edit / Export icon+label secondary actions (06).
- **Chips:** height 36–40, radius `md` (12) for preset chips (TikTok/Reels, 09),
  radius `pill` for speed values (Quik ref: `⅛× ¼× ½× 1× 2× 4×`). Unselected:
  `elevated #2C2C2E` fill, white/`labelSecondary` text. Selected: teal fill,
  black text (09 TikTok) — or white fill, black text for speed `1×` (Quik ref);
  choose teal for presets, white for speed, and never mix on one row.
- **Segmented (A/B, 08):** track `elevated`, radius `md`–`pill`, selected
  segment teal fill + white/black label matching §3.4 primary rule for that
  screen. Only if A/B already exists (§0.1).
- **Text buttons:** white or `labelSecondary`; teal only for sheet "Done" (03)
  and nav-bar export/share glyph when it is the primary exit (07). Back chevron white.
- **Switches:** native iOS switch, ON tint teal, OFF track `elevated` (09/10).
  Never custom-drawn.
- **Icon buttons:** SF Symbols / existing icon set, 22pt glyph, white at rest,
  `labelSecondary` when inactive, teal only when selected/active state.

### 3.5 Lists, rows, grid

- **List rows** (03 songs, 10 settings): height ≥56, artwork 48×48 radius `md`
  where present, title `headline`-weight white, subtitle `footnote`
  `labelSecondary`, hairline separator inset past artwork. Selected row:
  `elevated` wash radius `md` + teal check circle right (03). No chevron
  unless the row navigates (10: value `4K60` secondary + chevron).
- **Project grid** (02): 2 columns, gutter 12–16, thumbnail aspect ~3:4
  (portrait), radius `lg`, duration badge bottom-right (material pill,
  caption white). Title `subhead`/600 white under thumb, date `footnote`
  secondary. Selected/most-recent outline 2pt teal only if selection state
  already exists; otherwise no outline.
- **Take/clip thumbs** (05/06/07): radius `md`–`lg`, duration badge as above,
  selected = 2pt teal outline. Timeline strip thumbs butt together with
  2pt black gaps, radius `sm`, playhead = white 2pt line extending past the
  strip with a small top notch; selected clip teal outline (06/07).

### 3.6 Nav bar & tab bar

- Nav bar: transparent/black, no blur fill, no hairline at rest. Back chevron
  left (white), centred title `headline` (03/06) or wordmark (08/09) with
  optional secondary subtitle (`Edit` under `MVMT Studio`, 07), one trailing
  action max (Done / share / overflow — overflow only if actions already exist).
- Tab bar (01/02/10): black fill, hairline top, 3 items Studio / Projects /
  Settings, glyph 24pt + caption label. Selected teal glyph+label, unselected
  `labelSecondary`. Native tab bar restyled — no floating pill bar.

### 3.7 Waveform & timeline

- Song picker (03): vertical bars, selected region teal, outside `waveformDim`,
  region handles = teal rounded bars taller than the waveform with a thin
  stem, start/end time captions `footnote` secondary under handles.
  Region logic/handles behaviour unchanged — colours only.
- Mix (08): waveform body grey (`#98989F` ~70%), playhead teal 2pt line with
  white dot cap, elapsed white / remaining secondary tabular under it,
  round white play/pause button with teal glyph + teal ring.
- Editor timeline (06/07): §3.5 strip + playhead. No score/reason chips,
  no analytic overlays — shuffle stays magic.

---

## 4. Per-screen spec (reference → actual route)

Routes are the real Expo Router files under `src/app/`. "Groups" = the ≤5 count.

### 01 Studio → `src/app/(tabs)/index.tsx`

Groups: ① wordmark ② hero recent project ③ New Video ④ tab bar. (4)

- Black. Wordmark top-left (§1.3). **No gear** (§0.7).
- Hero: most-recent project, inset 20, radius 20, aspect ~4:5, media fills.
  Bottom-left over media: teal play circle 36pt + `Title · 0:24` white 17/600.
  Top-right `RECENT` material badge — only if "recent" state is real; else omit.
  Tap hero = open that project (existing behaviour).
- Primary: `+ New Video` full-width teal (§3.4), below hero, sectionGap spacing.
- Empty state (no projects): hero replaced by one line of secondary text +
  the same New Video button. No illustration, no feature list.
- Rest of screen stays empty black. Tab bar: Studio selected teal.

### 02 Projects → `src/app/(tabs)/projects.tsx`

Groups: ① large title ② grid ③ tab bar. (3)

- `Projects` largeTitle top-left. Search glyph top-right **only if search
  already exists** (§0.1); otherwise nothing there.
- 2-column grid per §3.5, screenPadding inset, scrolls under title.
- Long-press/context actions (rename/delete) keep existing behaviour, native menu.
- Empty state: one secondary line centred. Tab bar: Projects selected.

### 03 Song Picker → `TrackSheet` / `AudioRegionPicker`
(`src/components/TrackSheet.tsx`, `src/components/AudioRegionPicker.tsx`)

Groups: ① nav (back / Choose Song / Done) ② waveform region picker
③ bottom panel (tab row + song list). (3)

- Presented as existing sheet/screen — presentation behaviour unchanged.
- Waveform region picker on black per §3.7, generous vertical space.
  Duration presets (15s/30s/1min/3min) if present: one chip row under the
  waveform (§3.4 chips), selected teal. Do not add a second control row.
- Panel `#1C1C1E` bottom ~50%: tab row (§3.2) — labels only for sources that
  exist (e.g. Library/Recent/Import only if all three are real; if import-only,
  no tab row, list starts directly). Song rows per §3.5, selected teal check.
- `Done` teal text button confirms region (existing callback). Back cancels.

### 04 Record → `src/app/project/record.tsx`

Groups: ① full-screen camera ② top icon row ③ zoom pill ④ bottom row
(takes thumb · record · next). (4 — camera counts as the media)

- Camera bleeds edge-to-edge, radius 0, **completely clean**: no song title,
  no lyrics, no grade, no panel.
- Top row over camera, white glyphs, subtle top gradient scrim for legibility
  only (black→transparent, not a surface gradient): flash left; flip-camera
  and music-note (song/region) right. Timer/count-in pill icon-only, collapsed
  with zoom per existing layout rules — restyle to material pill, don't relocate
  behaviour. Existing left takes rail: restyle thumbs per §3.5, starts collapsed.
- Zoom pill: material fill, radius pill, `0.5  1x  2`, active value teal,
  inactive white/secondary (04). Collapsible per existing behaviour.
- Bottom row: last-take thumbnail left (radius `md`, white hairline border),
  **record button centre: white ring 4pt, teal centre** (~72pt overall),
  next/arrow icon button right (white). Recording state: centre morphs per
  existing behaviour, colour stays teal/white — never red.
- Front flash = screen flash; back = torch. Unchanged.

### 05 Takes + 06 Shuffle + 07 Edit → `src/app/project/editor.tsx`
(+ takes rail in `record.tsx`)

One route, three reference states. Do not split into new routes.

**05 Takes state** — Groups: ① preview ② take strip ③ Shuffle primary. (3)
- Preview dominant top, bleeds or inset per existing aspect; play button
  centred (material circle, white glyph). `Takes` label top-left, `Edit`
  text button top-right over media.
- Panel/black zone below: horizontal take thumbs (§3.5), selected teal outline,
  duration badges. Tap = preview; rename/delete via existing preview card/menu.
- Primary `⇄ Shuffle` full-width teal, white label (§3.4). Disabled/hidden
  rules unchanged (single take flows through, can't shuffle — §0/standing rules).

**06 Shuffle state** — Groups: ① nav ② preview ③ timeline strip
④ Reshuffle + Edit/Export. (4)
- Nav: back, `Shuffle` title, share + overflow only if existing actions.
- Preview dominant. Timeline strip per §3.5/§3.7, selected clip teal outline,
  playhead teal/white. Tap a cut = switch its take (existing Triller-style
  behaviour), shuffle-frequency control if present lives in panel/overflow,
  not as a new row.
- `⇄ Reshuffle` centred teal pill; below-left `Edit`, below-right `Export`
  icon+label secondary actions. No scores, no reason chips.

**07 Edit state** — Groups: ① nav ② preview ③ timeline strip ④ tool panel. (4)
- Nav: back, `MVMT Studio` + `Edit` subtitle, share glyph teal right.
- Preview inset radius `lg` (or bleed if aspect demands), play glyph
  bottom-left, `00:07 / 00:18` tabular bottom-right over media.
- Timeline strip with time captions at ends, selected clip teal outline,
  white playhead (§3.5).
- Tool panel (§3.1) + tab row (§3.2): existing tool tabs only
  (e.g. Speed / Look / Lyrics / Text / Transitions — scrollable row if >4).
  Panel content per tab: sliders (§3.3, label+value+thin track, max 2–3
  visible, scroll within panel if more), chips for speed/presets (§3.4),
  Look thumbnails with teal selection outline, lyric rows per §3.5.
  No Look selected = Original/no grade, shown as an unselected state.

### 08 Mix & Master → `src/app/project/mix-master.tsx`

Groups: ① nav ② waveform + transport ③ panel (EQ + sliders + primary). (3)

- Nav: back, wordmark centre, share/export glyph in material circle right
  only if that action exists.
- Waveform + playhead + times + round play/pause per §3.7, on black,
  generous space. Audio behaviour (defaults OFF, replaces Auto EQ when ON,
  never overwrites original) unchanged.
- Panel: `Mix & Master` title1, EQ curve teal line with node dots on panel
  (curve is timeline-class teal, §1.2), Bass/Treble-style slider rows inline
  (§3.3) with dB values, A/B segmented only if existing (§0.1),
  primary `Use in Project` full-width teal.
- Extra bands/controls scroll inside the panel; never shrink the waveform
  to fit a form.

### 09 Export → `src/app/project/export.tsx`

Groups: ① nav ② preview ③ panel (presets + toggles + primary). (3)

- Nav: back, `MVMT Studio`, share glyph right (existing action only).
- Preview inset radius `lg`, badges over media: `▶ 0:07` bottom-left,
  `9:16  1080 × 1920` bottom-right, material pills caption white.
  Values must be the real export settings, not mockup props.
- Panel/black zone: `Export` title1, preset chip row (TikTok selected teal /
  Reels elevated — only presets that exist), toggle rows (label + footnote
  subtitle left, native teal switch right, hairline between): Auto EQ and
  any existing equivalents, wording = existing feature names.
- File-size/quality controls if present: one slider row (§3.3) or one chip
  row in the panel, with live estimate as secondary tabular text. Not both.
- Primary `Export` full-width teal, black label. Progress state replaces
  the button label/area in place; completion = success glyph + share/save
  actions that already exist. Audio stops on leaving Export (standing rule).

### 10 Settings → `src/app/(tabs)/settings.tsx`

Groups: ① wordmark + large title ② settings list ③ tab bar. (3)

- Small wordmark above `Settings` largeTitle (10). List on black, rows §3.5:
  label white left; value secondary + chevron, or native switch, right;
  hairlines between. Only real settings (capture quality, stabilization,
  exposure lock, about…). No Watermark row unless the feature exists (§0.1).
- Half the screen stays empty. No profile card, no stats, no upsell.
- Tab bar: Studio / Projects / **Settings selected teal** (§0.7 — ignore the
  mockup's Projects/Settings/Export bar).

### Out of scope / unchanged routes

Extra Styles were removed by Jaizon (2026-12-24) — do not reskin, re-add, or
leave an entry point to `project/extra-styles.tsx`; regular Lyrics tab only.
Any remaining sheet (LookPanel, LyricsPanel, Sheet, SegmentedControl,
DropdownPicker, CollapsibleSection) gets tokens + component rules (§1, §3)
applied, but no new layout spec here. Lyrics overlay on media keeps its own
style system; only chrome around it follows this spec.

---

## 5. Implementation order (for the implementing agent)

1. `src/theme.ts` values (§1) + delete `iridescent`; fix compile breaks.
2. Shared components: PrimaryButton, SegmentedControl, Sheet, IconButton,
   RecordButton, TimelineStrip, TrackSheet/AudioRegionPicker chrome,
   tab bar + nav styling in `(tabs)/_layout.tsx` / `project` layouts.
3. Screens in flow order: 01 → 02 → 10 (tabs), 03, 04, 05/06/07, 08, 09.
4. Grep audits (§6) after each screen; update `docs/REDESIGN-LEDGER.md`.

No behaviour, navigation, store, engine, or native-module changes. If a
visual change seems to require one, stop and record it as a ledger defect
instead of improvising.

## 6. Acceptance checks (reference-vs-code audit)

Per screen, against its reference image:

- [ ] Background `#000`, panel `#1C1C1E`, elevated `#2C2C2E`, hairline
      `rgba(255,255,255,.08)`, text white / `#98989F`, teal `#00C2D1` only per §1.2.
- [ ] ≤5 visible groups, one primary action, media dominant where applicable.
- [ ] Tab-row underline white; slider thumb white, fill teal; chips per §3.4.
- [ ] No lime/warm-white/graphite hex anywhere in `src/`; no gradients on surfaces.
- [ ] No dead/mockup-only controls; every visible control works as before.
- [ ] Existing behaviour intact: record, takes, shuffle, edit tools, mix,
      export, settings toggles — same callbacks, same defaults.
- [ ] `npx tsc --noEmit` and lint clean (per repo `AGENTS.md`).

**Limitation:** there is no iOS simulator on this Linux machine. Visual QA is
a reference-vs-code audit (this checklist + ledger) plus Jaizon's on-device
test. Nothing is "verified visually" until it has been seen on his iPhone.
