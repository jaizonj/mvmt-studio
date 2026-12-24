# MVMT Studio — Reference Forensics (dark pro-editor v2)

Source: `~/workspace/mvmt-redesign-dark-v2/01..10-*.webp`, viewed individually 2026-12-24.
Style ancestry: Lightroom mobile (bottom tool panel, tab row, sliders) + GoPro Quik (teal timeline/selection).
All dimensions below are measured estimates normalized to a 393pt-wide iPhone (references render ~1088–1168px wide, ~2.8x). Percentages are of screen height unless noted.

## Global tokens (recurring across all 10)

| Token | Value | Notes |
|---|---|---|
| `bg` | `#000000` pure black | Sampled (0,0,0) on 9/10 screens. Not graphite. |
| `panel` | `#1B1B1B`–`#1E1E1E` (use `#1C1C1E`) | Bottom tool panel; sampled 27–30 gray. Slightly blue-neutral in 08 (`#1A1C1E`). |
| `panelRaised` | `#2C2C2E` approx | Selected song row (03), unselected chip (09), A/B track (08). |
| `accent` | teal-cyan, sampled `#01B9CA`–`#00C2D1` family; primary buttons read ~`#0FB5C7` | ONLY selection, timeline, primary button, active tab, toggle-on, waveform-selected. Never decoration. |
| `onAccent` | black `#000` on wide primary buttons (01, 09); white on pill/chip buttons (05, 06, 08) | Inconsistent in refs — decide: black text on full-width teal, white on pill. |
| `label` | `#FFFFFF` | Titles, row labels, slider labels. |
| `labelSecondary` | `rgba(255,255,255,0.55)` approx `#8E8E93` | Subtitles, dates, values, inactive tabs/icons. |
| `separator` | `rgba(255,255,255,0.10)` hairline 0.5–1pt | Panel tab underline track, list rows, slider inactive track is darker `#3A3A3C`. |
| `scrimBadge` | `rgba(0,0,0,0.55)` pill, radius 6–8 | RECENT, duration, 9:16 badges over media. |
| Screen margin | 16–20pt (refs ~4.5% of width each side) | Content inset; media cards align to it except full-bleed preview screens. |
| Radius | media card 16–20; thumbnail 10–12; panel top corners 16–20; primary button 14–16 (01/09) or full pill (06); chip 12 | No small 4–8 radii except badges. |
| Type | SF Pro throughout. Large title 34 bold (02, 10). Screen/panel title 20–22 semibold. Nav title 17 semibold. Row label 17 regular. Subtitle/value 15 secondary. Tab label 15–17. Caption/badge 11–13 medium. Tab-bar label 10–11. | No mono except timecodes appear tabular SF. |
| Icon style | SF Symbols-like outline, 22–26pt, white; active tab filled teal (01) or outline teal (02, 10) | Decide filled active. |
| Tab bar | height ~83 incl. home indicator, black, hairline top, 3 tabs Studio/Projects/Settings, icon 24 + label 10, active teal, inactive gray | 10-settings ref wrongly shows Projects/Settings/Export — ignore, use Studio/Projects/Settings everywhere. |
| Primary button | full-width (margin 16–20), height 54–56, radius 14–16, teal fill, 17 semibold | 01, 05, 08, 09. Pill variant (06 Reshuffle) height ~56, width ~46% centered, radius 999. |
| Slider | label row (17 white left, 15–17 secondary value right), track 3–4pt, filled teal left of thumb, inactive `#3A3A3C`, thumb white circle 26–28 diameter, row block ~64–72 tall | 07, 08. Lightroom pattern. |
| Panel tabs | text tabs left-aligned or spread, 17pt, inactive secondary, selected white semibold + 2pt white underline ~tab width, hairline under row, panel top radius 16–20 | 03 (Library/Recent/Import), 07 (Speed/Look/Lyrics spread 3-col). |
| Selection ring | 2–2.5pt teal stroke, radius matches thumb+2 | 02 first project, 05 first take, 06/07 timeline segment. |
| Playhead | 2pt white (07) or teal (06, 08) vertical line extending ~8pt beyond strip, small triangle/knob top (06) | Decide teal in shuffle/mix, white in edit timeline per refs. |
| Density rule | max ~5 elements/screen, one primary action, huge black negative space | User mandate; refs comply. Secondary controls hidden behind tabs/taps. |

## Per-screen spec

### 01 Studio Home
- Composition: black; logo lockup top-left (~14% from top incl. status), gear top-right; hero recent-video card; primary button; tab bar.
- Logo: "MVMT" ~28pt medium tracking wide, "STUDIO" ~10pt letterspaced secondary beneath, left-aligned at margin.
- Hero card: width = screen − 2×~28pt (narrower than button), aspect ~4:5, radius ~20, RECENT badge top-right inside, bottom-left teal play circle 36 + "Park Session · 0:24" 17 medium white over media.
- Button: "+ New Video", full-width margin ~20, h~56, radius 16, teal, black 17 semibold.
- Vertical rhythm: logo→card gap large (~7% height), card→button ~4%, button→tab bar large black void (~12%). Hierarchy: media > button > logo.

### 02 Projects
- Large title "Projects" 34 bold top-left margin 16, search icon 24 top-right.
- 2-column grid, gutter ~12, side margins ~48pt in ref (grid narrower than screen — actually ~12% total inset; implement 16 margin + 12 gutter, cards ~172 wide), thumbnail aspect ~3:4.3 portrait, radius 12.
- Duration badge bottom-right inside thumb, scrim pill, 12 medium.
- Below thumb: title 15 medium white, date 13 secondary, gap 4; row gap ~20.
- First/selected card teal ring 2pt. Tab bar standard, Projects active.
- No search bar field — icon only (simple).

### 03 Song Picker
- Nav bar: chevron-left back, centered "Choose Song" 17 semibold, "Done" teal 17 semibold right.
- Upper ~45%: black, waveform centered vertically, full-bleed width. Bars: rounded vertical, selected region teal, unselected `#3A3A3C`; two teal pill handles (w~14, h~64, radius 7) with thin teal stem lines extending above/below; time labels 13 secondary under handles (0:07 / 0:23).
- Bottom panel ~52% height, `#1E1E1E`, square top in ref (decide radius 16 to match 07/08), tabs Library/Recent/Import left-aligned gap ~28, selected white + underline.
- Song rows h~76: artwork 56×56 radius 8, title 17, subtitle 15 secondary "Artist • Album", selected row raised `#2C2C2E` radius 12 inset 8 + teal check circle right; hairline separators inset to text.
- Hierarchy: waveform is hero; list secondary.

### 04 Record
- Full-bleed camera 100%, no panel, no song display (binding rule).
- Top row icons white outline 24: flash left, flip-camera right-of-center, music-note far right; subtle top scrim gradient.
- Zoom pill: centered, ~84% height, translucent black `rgba(0,0,0,0.45)` pill h~36, "0.5 / 1x / 2" 15pt, active "1x" teal semibold.
- Bottom row ~92%: takes thumbnail 52×52 radius 10 white border 1.5 bottom-left; record button center diameter ~76: white ring ~5pt, teal fill center; forward arrow-in-circle outline 28 bottom-right.
- Nothing else. Timer/count-in must hide behind existing pill pattern (not in ref; keep icon-only, minimal).

### 05 Takes
- Preview top ~62% full-bleed (black side bars in ref due aspect; implement full-width), "Takes" 17 semibold top-left over media, "Edit" 17 white top-right, centered play circle 56 translucent dark + white triangle.
- Bottom panel ~38% `#111`–`#1C1C1E`: filmstrip 4 thumbs portrait ~3:4, radius 12, gap 10, margins 16, duration 12 white bottom-right on thumb, selected teal ring 2.5.
- Primary "Shuffle" with shuffle glyph, full-width h~54 radius 14 teal, white 17 semibold (note white here vs black 01/09).
- Gap filmstrip→button ~6% height black.

### 06 Shuffle
- Nav: back chevron, centered "Shuffle" 17 semibold, share + ellipsis icons right.
- Preview ~55% full-bleed width, no overlays.
- Bottom panel ~37% `#1B1B1B`: cut timeline strip h~56, segments radius 8 gap 4, margins 16; selected segment teal ring + teal playhead line with triangle marker; segment widths vary by cut length.
- Reshuffle pill centered w~46% h~56 radius 999 teal, shuffle glyph + white 17 semibold.
- Bottom row: Edit (sliders icon + 13 label) left, Export (share icon + label) right, white, inset ~48.
- No frequency control visible (hidden/secondary), no scores.

### 07 Edit
- Nav: back, centered two-line title "MVMT Studio" 17 semibold / "Edit" 13 secondary, share icon teal right.
- Preview card: margin 16, aspect ~16:10 in ref (landscape crop; implement project aspect, max height ~34%), radius 12, play circle bottom-left 36 translucent, timecode "00:07 / 00:18" 13 white bottom-right.
- Timeline strip full-bleed h~64, segments butt-joined radius 6, dimmed except selected (teal ring, brighter), white playhead 2pt extending beyond strip, start/end timecodes 13 secondary below at margins.
- Bottom panel ~33% `#1D1D1D` radius top 16: tabs Speed/Look/Lyrics spread evenly, selected Look white + underline; sliders Contrast +12, Warmth +08 (pattern above).
- Only 2 sliders visible; rest behind tab/scroll.

### 08 Mix & Master
- Nav: back, centered MVMT/STUDIO mini lockup, share in teal-ring circle right.
- Upper ~50% black: gray-white waveform full-bleed, teal playhead with white knob 24 top, times "0:47 / -1:26" 13 (white/secondary) under, pause button white circle 64 teal ring + teal pause bars centered below waveform.
- Panel ~48% `#1A1C1E` radius top 16: title "Mix & Master" 22 semibold left margin 16; EQ curve teal 2.5pt line with 3 dot nodes, faint teal fill under, dotted baseline, h~72; inline sliders Bass/Treble (label left 17 w~64, track flex, value right 15 secondary "+2.5 dB") h~52 rows hairline between; A/B segmented centered w~46% h~40 radius 12, A teal white text, B raised gray secondary text; primary "Use in Project" full-width h~54 radius 14 teal white semibold.

### 09 Export
- Nav: back, centered "MVMT Studio" 17 semibold, share white right.
- Preview card margin 16 aspect ~4:5 radius 16, badges: play+0:07 bottom-left, "9:16 1080 x 1920" bottom-right, scrim pills 13 medium.
- Panel/lower ~45% `#1B1B1B` (no top radius visible, blends): "Export" 28 bold left; preset chips row: TikTok teal radius 12 h~44 black semibold + glyph, Reels raised `#2C2C2E` white; toggle rows: label 17 + subtitle 14 secondary left, teal switch right (51×31, white thumb), hairline between; primary Export full-width h~58 radius 16 teal black 17 semibold.
- Only 2 toggles visible (Auto Volume, Auto EQ).

### 10 Settings
- Black, mini lockup "MVMT studio" 15 semibold top-left, large title "Settings" 34 bold.
- Rows h~64, margin 20: label 17 white left; right value 17 secondary + chevron, or switch (teal on / `#39393D` off, white thumb); hairline separators full content width.
- Rows: Capture Quality 4K60 >, Stabilization on, Watermark off, About >.
- Vast black void below (~45% screen empty) — simplicity is the point. Tab bar standard (fix ref's wrong tabs).

## Recurring patterns / design system rules
1. Black canvas, media is hero, panel only where tools live (03,05,06,07,08,09); browse screens (01,02,10) panel-free.
2. Teal = state/primary only. White = text/icons. Gray = secondary. No other hues except media + green battery (system).
3. One primary teal button per flow screen; secondary actions are text/icon only.
4. Selection always teal ring/check/underline; tab selection white+underline in panels, teal in tab bar.
5. Sliders/tabs/toggles/chips follow Lightroom/iOS native metrics above; reuse components, no per-screen variants.
6. Badges over media always scrim pills; timecodes tabular, secondary or white-on-media.
7. Inconsistencies to normalize: onAccent black vs white (rule above), panel top radius (16 everywhere), tab-bar tabs (Studio/Projects/Settings), preview aspect (project aspect, capped), logo lockup (01 large / 08 mini / 10 inline — keep those three tiers).
8. Motion implied: panel sheet springs, tab underline slide, button press scale 0.98 + dim, playhead linear, selection ring fade. Nothing bouncy/decorative.
