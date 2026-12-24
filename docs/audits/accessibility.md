# Accessibility audit — MVMT Studio (src/app + src/components)

Date: 2026-12-24. Scope: `src/app/**`, `src/components/**` (incl. `ui/`), tokens in
`src/theme.ts`. Method: static audit — every `Pressable`/`AnimatedPressable`/`Switch`/
`Slider`/`TextInput` opening tag extracted and checked for `accessibilityLabel` +
`accessibilityRole`; style sizes read for touch targets; WCAG 2.x relative-luminance
contrast computed from the actual hex tokens. No device/VoiceOver run — findings that
need one are marked **[verify on device]**.

Baseline was already strong: record, editor transport, export transport, undo/redo,
takes rail, zoom/timer pills, timeline clips, switches, sliders and text inputs were
labelled with state (`selected`/`disabled`/`expanded`) before this pass. What follows
is what was missing, what was fixed in this pass, and what remains.

## 1. Labels & roles — fixed in this pass

After the fixes, **all 104 `Pressable`s in scope carry both `accessibilityLabel` and
`accessibilityRole`** (script-verified), as do all `AnimatedPressable` wrappers
(`IconButton`, `RecordButton`, `PrimaryButton`, `SegmentedControl`, `Sheet` Done,
`SectionHeader` action, `ProjectCard`).

Already correct before this pass (spot-verified, no change):
- **Record**: `RecordButton` "Start/Stop recording" + disabled state, 76pt; top-bar
  `IconButton`s (Settings / song picker / torch / flip) labelled, `IconButton` requires
  `accessibilityLabel` in its props type; side buttons, takes rail, zoom/timer pills
  labelled with `expanded`/`selected` state.
- **Editor transport**: play/pause labelled by state + disabled state; back, undo/redo,
  reshuffle, edit/export, tab row (`role="tab"` + `selected`) labelled.
- **Export**: back, stage play/pause, save/share, cancel, export, retry labelled;
  progress uses `role="progressbar"` + `accessibilityValue` with percent text.

Fixed in this pass:
- **Tabs** (`(tabs)/_layout.tsx`): added explicit `tabBarAccessibilityLabel`
  ("Studio/Projects/Settings tab") instead of relying on title derivation.
- **Chip rows** (Settings, Export, Mix & Master) and **`SegmentedControl`** segments:
  explicit `accessibilityLabel={option.label}` / `{label}` (was implicit via text child).
- **`Sheet` backdrop**: had a label but no role → `accessibilityRole="button"`.
- Text-only buttons that relied on implicit text-child labels now state them explicitly:
  Editor/Export empty-state buttons, Export completion links (Back to Editor / Done),
  LyricsPanel Add line / Add a line by hand / Apply colour / Split / Merge down
  (+ disabled state) / Delete line, AudioRegionPicker Preview/Stop, TrackSheet
  Use this part / Add a track.

### Remaining label/role issues (not fixed — structural, needs a decision)
1. **No headings anywhere**: zero `accessibilityRole="header"` in the app, so VoiceOver
   heading navigation finds nothing. Add to screen titles + `SectionHeader` titles.
2. **Group labels that do nothing**: `ChipRow`/`SegmentedControl` put
   `accessibilityLabel` on a plain `View` (not `accessible`), so the group name
   ("Export quality", "Cut pace"…) is never announced. Either drop it or fold the group
   name into each chip's label.
3. **Adjustable without actions**: TimelineStrip trim handles are
   `role="adjustable"` with no `accessibilityActions`/`onAccessibilityAction`, so a
   VoiceOver user can focus them but cannot trim. Same for the ruler (labelled,
   `accessible`, but scrub is drag-only). AudioRegionPicker's waveform is gesture-only
   but has labelled ±1s steppers as the accessible path — that pattern works; timeline
   trim/scrub needs the equivalent (increment/decrement actions).
4. **Nested pressables**: `ProjectCard` nests rename/delete `Pressable`s inside the card
   `AnimatedPressable` **[verify on device]** — VoiceOver focus order/reachability of the
   inner buttons is unreliable in RN; consider making the card non-pressable container
   with sibling buttons, or expose rename/delete as `accessibilityActions` on the card.
5. **Nothing is announced live**: no `accessibilityLiveRegion` /
   `announceForAccessibility` anywhere — recording start/stop, countdown/count-in,
   notices, export completion/failure, and shuffle results are silent to VoiceOver.
   Highest-value adds: export done/failed, recording started/stopped.

## 2. Contrast (WCAG AA: 4.5:1 text, 3:1 large text & non-text UI)

Computed from tokens (`accent #00C2D1`, `base #000000`, `panel #1C1C1E`,
`labelSecondary #98989F`, editor `GRAY #8E8E93`):

| Pair | Ratio | Verdict |
| --- | --- | --- |
| Teal `#00C2D1` on black | 9.64:1 | ✅ |
| Teal on panel `#1C1C1E` | 7.81:1 | ✅ |
| Black on teal (`onAccent`) | 9.64:1 | ✅ |
| **White on teal** | **2.18:1** | ❌ fails text *and* non-text |
| White on `#0CA6B5` (old TrackSheet teal) | 2.94:1 | ❌ |
| `labelSecondary #98989F` on black / panel | 7.33 / 5.22:1 | ✅ |
| Editor `GRAY #8E8E93` on black / panel | 6.44 / 5.22:1 | ✅ |
| White on panel | 17.01:1 | ✅ |
| Danger `#FF453A` / success `#30D158` on black | 6.16 / 10.39:1 | ✅ |
| `labelTertiary` rgba(152,152,159,0.55) on black / panel | **2.78 / 2.72:1** | ❌ for text |

`onAccent` is already black in the current theme, so token-driven surfaces
(PrimaryButton, selected chips, New Video, export/mix primaries) pass. The failures
were hard-coded white-on-teal bypassing the token — **fixed in this pass**:
Editor Reshuffle/Shuffle/empty-state icon+text, Record permission button text and
selected timer/count-in mini-chip text, TrackSheet Add/Use-this-part (black on
`#0CA6B5` = 7.14:1), AudioRegionPicker Preview, `IconButton` active glyph.
Also fixed the inverse: teal play glyph on a white circle (Export stage transport,
Mix & Master play) was 2.18:1 non-text → black glyph. LyricsPanel switch thumbs were
`onAccent` (now black) when on → white like every other Switch.

**Remaining contrast issue**: `labelTertiary` (2.7–2.8:1) is used for real text —
settings row hints, export quality caption, mix-master footnotes/chart labels,
project-card state line, section-header subtitles, placeholder text. It reads as
"de-emphasised" but fails AA for 12–13pt text. Recommend promoting those to
`labelSecondary` (5.2:1+ on panel) and reserving `labelTertiary` for decorative
icons/dividers and disabled states (WCAG-exempt). Not changed here — it's a visible
design-token decision across many screens.
Note: white text/icons over the camera preview and stage video rely on scrims/
material pills; contrast there is content-dependent **[verify on device]** with a
bright scene.

## 3. Touch targets (≥44×44pt, hitSlop counts)

Passing as-is: RecordButton 76, IconButton 44 (default; all callers use it), tab bar
(84 tall), PrimaryButton minHeight 52, editor play 40+hitSlop 6, history 36+hitSlop 8,
back buttons (hitSlop 10), ProjectCard actions 36+hitSlop 8, timeline segments 58 tall,
trim handles 36 wide × strip height, switches/sliders (system), most rows/cards ≥52.

Fixed in this pass (hitSlop/minHeight only, no visual size change except chips):
- `SegmentedControl` segment minHeight 40 → 44.
- Chip rows (Settings/Export/Mix & Master): chip minHeight 44 (was ~38–40).
- Export stage play 36 → +hitSlop 8 (52 effective).
- Editor bottom Edit/Export actions: minHeight 44 (was ~42).
- Settings audio-offset steppers 36 → +hitSlop 6; AudioRegionPicker ±1s steppers
  28 → +hitSlop 8 (44 effective).
- Record rail-collapse 44×26 → +hitSlop top/bottom 9 (44 tall effective).
- TrackSheet delete 17+hitSlop 8 → hitSlop 14; Change link hitSlop 8 → 12;
  Export completion links hitSlop 8 → 12.

**Remaining under-44 targets** (dense editor/lyrics controls; fixing means real layout
changes or overlapping hit areas in tight rows — left for a design pass):
LyricsPanel nudge buttons (~26 tall), pick-chip heart (~28) and label, colour swatches
34×34, line actions (~30 tall), tool buttons (~36), hex Apply (~38);
Record timer/count-in mini-chips (~28 tall), zoom options (~32), rail tab (~34 tall),
rail preview actions & sync steppers (38 tall); editor tab row ≈44 borderline
(paddingTop 12 + 15pt text + underline margin — recheck if tab text grows).
If these stay visually small, prefer increasing row gaps + hitSlop over shrinking
further; overlapping hitSlops in the nudge rows would steal each other's taps.

## 4. Dynamic Type risks

Good news: **no `allowFontScaling={false}` and no `maxFontSizeMultiplier` anywhere** —
system text scaling is fully enabled, system font throughout, type scale in `theme.ts`.
Risks are layout, at large/AX sizes **[verify on device at AX3–AX5]**:
- **Fixed-height chrome**: tab bar height 84 with 11pt labels; camera top/bottom bars,
  zoom/timer pills, takes rail, stage transport pill, timeline strip (58) — text inside
  will clip or squeeze rather than grow the container.
- **Truncation**: 26 `numberOfLines={1}` sites (project/track names, headers, tab and
  segment labels, PrimaryButton label) — at AX sizes these ellipsise early; names are
  still fully in `accessibilityLabel`s, so VoiceOver users lose nothing, sighted
  large-text users do.
- **Very small text**: 11pt tab/icon-button/wordmark labels and 9pt timeline badges
  (label/speed/transition) — badges are supplementary (clip label carries the same info
  in its accessibilityLabel), but 9pt at default size is below comfortable reading size.
- **Dense rows** (lyrics nudge/shift groups, chip rows, transport times with minWidth)
  will wrap or overflow first; chip rows already `flexWrap`, nudge rows don't.

## 5. Other

- **Reduce Motion**: handled centrally in `ui/motion.tsx` (springs carry
  `ReduceMotion.System`, press scale dropped) and RecordButton/SegmentedControl check
  `useReducedMotion` — good.
- **Colour-only state**: selected chips/tabs also change weight/underline, in-cut takes
  have a dot + label text, favourite heart fills + label flips — not colour-only. ✅
- **Export progress** announces via progressbar value; **recording elapsed** is visual
  only (see live-region note above).

## Priority follow-ups

1. Live announcements for export done/failed + recording start/stop (§1.5).
2. `labelTertiary` text → `labelSecondary` (§2).
3. Timeline trim/scrub VoiceOver actions (§1.3); heading roles (§1.1).
4. Dense-control target sizes in LyricsPanel/Record (§3) with a layout pass.
5. Device pass: VoiceOver walk of Record → Editor → Export, AX5 text, bright-scene
   camera chrome contrast.
