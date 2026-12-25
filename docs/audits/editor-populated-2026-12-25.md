# Editor populated audit — wave B (2026-12-25)

HEAD audited: 7474087 (explicit-height tab panel above tab row).
Ownership: `src/app/project/editor.tsx`, `LookPanel`, `LyricsPanel`,
`AspectPanel`, `TimelineStrip`, `DropdownPicker`, `SegmentedControl`,
`tests/editorPanel.test.cjs`. No commit. Sync/shuffle timing untouched.

## Scores (populated, code-audited; device verdict pending)

| Area | Before | After | Note |
| --- | --- | --- | --- |
| Bottom tabs Shuffle/Modes/Look/Lyrics/Frame/Scene | 5/10 | 8/10 | Scene half off-screen; panel 42% cropped preview |
| Preview aspect / tiny strip | 4/10 | 8/10 | Tab-open reserve sizing; full frame visible |
| Selected-cut panel | 5/10 | 8/10 | Was below fold; now scrolls into view + per-take entries |
| Timeline populated | 7/10 | 8/10 | Short-cut clipping + trim-handle overlap fixed |
| Shuffle populated | 7/10 | 8/10 | Reshuffle from Edit no longer ejects to landing |
| Modes (fast modes) | 6/10 | 8/10 | Failure/clipped notice was invisible in Modes tab |
| Per-take effects entry | 6/10 | 8/10 | Look/Scene-for-this-take from selected panel |
| Transition preview parity (editor side) | 7/10 | 8/10 | No omission found; explicit frameRate 60 pinned |
| Audio on blur | 3/10 | 9/10 | Pause on blur + background, never auto-resume |

## P0 fixed

1. **Preview cropped to a horizontal strip with a tab open.** The
   closed-tab 520pt frame stayed mounted inside a page-scroll
   viewport shrunk by the 42%-of-window tab body, so only a sliver
   showed (2026-12-24 screenshot). Tab body is now 34% and, while a
   tab is open in Edit, `previewMaxHeight` reserves header +
   transport + timeline + tab body + tab row (floor 200, cap 520),
   so the full aspect frame, transport and timeline fit above the
   panel. Dead animated `previewShrink` factor removed; opening a
   tab parks the page scroll at the top.
2. **Editor audio under Export.** No focus-blur pause: pushing
   Export left the editor preview playing under the export preview.
   Added `useFocusEffect` blur cleanup + `AppState` background
   pause, never auto-resume (same pattern as Export).

## P1 fixed

- **Scene tab half off-screen**: tab row was a horizontal ScrollView
  at 17pt labels with edge fades. Now six flex segments, always
  fully visible; scroll/fade state deleted, underline kept.
- **Reshuffle ejected from Edit**: Shuffle-tab reshuffle (and
  single-take passthrough) forced the Shuffle landing. Now only
  Takes → Shuffle; Edit updates in place.
- **Modes notice invisible**: `shuffleNote` (mode failure, loop
  clipped, cut dropped) rendered only in Shuffle tab/landing.
  Modes tab now shows it; disabled mode rows carry a
  `disabledReason` (new `DropdownPicker` field) instead of bare grey.
- **Selected-cut panel below the fold**: tapping a cut in Edit now
  scrolls the panel into view (no tab open). Panel gains
  "Look for this take" / "Scene for this take" entry points scoped
  to the selected cut's take.
- **Look preset list trapped scroll**: nested same-direction
  ScrollView (`maxHeight 264`) inside the tab panel scroll made
  Adjust below unreachable from over the list. List is inline now;
  Reset is a sibling pressable, not nested in the Adjust toggle.
- **Timeline short cuts clipped**: content width was `total × 60`
  while segments floor at 18pt, so many sub-0.3s cuts (stutter/fast
  pieces) overflowed and the last cuts were unreachable. Width is
  now the sum of segment widths. Trim handles capped at half the
  segment so they never overlap/swallow a short cut.
- **Lyrics keyboard covered the panel**: tab panel ScrollView now
  `automaticallyAdjustKeyboardInsets` + `keyboardShouldPersistTaps`
  + interactive dismiss. Lyric line header tap target 18 → 32pt.

## Transition preview parity (editor side)

Jaizon: transitions work in export, just no preview. Editor-side
check: **no omission found.** Both screens build through
`tryEdlToCompositeRequest`; every clip's `transitionIn*` fields
(kind/styleKind/halfSeconds/intensity/direction/params/seed/easing/
backgroundMode) are derived inside the shared builder from
`segment.transitionIn` — not a caller option either screen can
omit. Editor and Export pass identical composition options (look,
normalizeVolume, audioUri, framing, takePersonTransform,
takeBackground, keyframes). The one field Export set that Editor
omitted was `frameRate` (60 High/TikTok vs EDL 30 grid);
`NativePreview` already floors preview at 60, but Editor now passes
`frameRate: 60` explicitly so parity does not depend on that floor.
Deliberate deltas: watermark/lyrics are overlays in Editor (burned
in on Export); preview canvas capped inside `NativePreview`.
**Conclusion: if transitions still do not show in preview on
device, the fault is downstream of the editor request — wave C
(compositor/lib/native preview path), not an editor-side omission.**
Regression test pins the shared builder + option parity.

## Audited, no change needed

- `AspectPanel`: chips flex, guides overlay `pointerEvents="none"`,
  slider commit-on-release. Frame drag/pinch gesture only enabled
  while Frame open.
- `SegmentedControl`: flex segments, underline measured but never
  gates content; labels visible pre-layout.
- `LyricsPanel`: StyleGroup accordion is conditional render (no
  measured height); category chips horizontal; overlays none.
- Overlays in editor: loading/mask/artwork/compare/watermark/lyrics
  all `pointerEvents="none"`; error + Takes-play overlays are
  intentional full-frame actions. No height-0 or measured-height
  gates remain in owned files (test-pinned).

## Unverified (needs device)

- Actual tab-open preview size/legibility on Jaizon's phone and
  whether 34% panel + shrunk preview feels right vs media-dominant.
- Transition preview on device after explicit frameRate (wave C
  boundary above).
- Frame person-drag and Scene compare-hold gestures vs page scroll
  (both claim touches on the preview by design while their tab is
  open; scroll from outside the preview still works).
- Scene/BackgroundPanel + KeyframePanel internals (not owned):
  entry passes `selectedTakeId`; KeyframePanel sits below
  BackgroundPanel in the Scene tab scroll (discoverability).
- Keyboard behaviour in Lyrics tab on device.
- Full `tsc`/lint of the tree: concurrent waves had errors outside
  owned files during this pass; owned files typecheck + lint clean.

## Tests

`tests/editorPanel.test.cjs` 5 → 16 tests (all in the existing
`test:editor-panel` script; no package.json change needed).
Relevant suites run green: editor-panel 16, edl 64, framing 11,
looks 17, lyrics 65, shuffle 11.
