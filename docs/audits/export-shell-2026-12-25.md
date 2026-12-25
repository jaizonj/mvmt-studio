# Export / Shell audit — wave D (2026-12-25)

Scope owned: `src/app/project/export.tsx`, `mix-master.tsx`,
`src/app/(tabs)/**`, `src/app/_layout.tsx`, `src/lib/haptics.ts`,
`autoEq.ts`, `mixMaster.ts`, `persistence.ts`, related tests.
Sync paths untouched. No commit.

## Scores (populated state, code audit — device unverified)

| Area | Before | After | Note |
|---|---|---|---|
| Export populated/completion | 4/10 | 8/10 | P0 completion-key bug below |
| Mix & Master | 6/10 | 8/10 | stale profile, off-state audio, guards |
| Projects/Settings tabs | 7/10 | 8/10 | keyboard, offset clamp, tab-bar insets |
| Launch routing → Record | 6/10 | 8/10 | deep-link hijack + remount re-push |
| Haptics double-fire | 5/10 | 8/10 | choke-point dedupe |
| Persistence crash-loop/atomicity | 7/10 | 9/10 | quarantine prune, snapshot, sanitiser |
| Audio stops leaving Export | 3/10 | 8/10 | blur + background pause |

## Fixed

### P0 — Export completion never showed after Max/artwork-patched renders
`setRenderedKey(JSON.stringify(renderRequest))` vs
`showCompletion = renderedKey === requestKey`. The artwork gate and
Max's `withTierMaskRecipe` patch `renderRequest`, so its JSON can
never equal `requestKey`: render finished, phase `done`, but no
Save/Share — Export offered again. Now keyed to the approved
`requestKey` captured at render start (controls are disabled while
rendering, leaving cancels).

### Audio leaving Export / Mix & Master
- Export preview kept playing under pushed Mix & Master (screen stays
  mounted in the stack). Pause on blur (`useFocusEffect`) and on
  AppState leaving `active`; never auto-resume.
- Mix & Master: pause on blur too; turning it OFF while A/B sat on
  the processed file now swaps the player back to the original
  (screen said Off, processed song kept playing).
- A/B swap vs pause race: pause bumps a play-intent counter so an
  in-flight swap seek can't resurrect playback.

### Haptics double-fire
- `haptics.ts` choke point: same-intent repeat within 40 ms is
  suppressed (component + screen both wiring one tap). Different
  intents (tick→snap, selection→success) never suppressed.
- Tick/snap throttles stamp only when the haptic will actually fire
  (stamping while disabled/recording ate the first real tick).
- Mix & Master slider: release selection no longer stacks on the
  last detent tick; tap-jumps (no detent) still get the commit tap.

### Persistence
- Quarantine copies pruned to newest 3 per label. Before: with saves
  failing (disk full), every launch quarantined both files again,
  filling the disk further — a self-worsening crash loop.
- `saveProjects` serialises at call time; queued save writes the
  handed snapshot, stringify failure resolves `false` (no sync throw).
- Sanitiser: dangling `activeProjectId` → null (store falls back to
  first project); duplicate take ids deduped; duplicate segment ids
  drop the EDL; negative timeline/source/region/total frames rejected.
- Atomicity already sound: tmp write → verify parse → rename over
  main → refresh `.bak`; serialised save chain. Left as is.

### Shell / routing
- Cold launch: module-scope once-flag (tab remount no longer
  re-pushes Record); deep link to a project screen/other tab is
  never hijacked, and the decision is made once so a later first
  Studio visit doesn't bounce into the camera.
- New Video / New Project reuse an untouched active project instead
  of piling identical empties.
- Tab bar height/padding from safe-area insets (was fixed 84/24).
- Projects search: keyboard persists taps, dismiss on drag,
  `automaticallyAdjustKeyboardInsets`.
- Settings audio offset clamped ±1000 ms with haptic (unbounded
  repeat taps silently wrecked take sync; semantics unchanged).

### Mix & Master / libs
- `useMixMasterProfile`: previous profile kept while loading only
  for the SAME song — a track change no longer shows the old song's
  findings/curves under the new name.
- Use in Project: in-flight guard (`exporting`) — repeat taps
  stacked exports/applies.
- Export save/share: in-flight guard — double-tap saved duplicates
  to Photos.
- Export panel ScrollViews `flexShrink: 1` into the 64%-capped
  panel (content overflowed over the pinned action band on short
  screens).
- Native-cut signature includes take URI + duration (file swapped
  under same take id invalidates measured validation).
- `autoEq.ts`: audited, no defect found.

## Full / Region toggle remnants (repo-wide grep)

At audit start the sole Full/Region toggle was the waveform-zoom
segment in `src/components/AudioRegionPicker.tsx` (not owned;
"Full" / "Region" labels, `setZoom`). No remnant in any owned file.
By final grep a parallel wave had removed it: zero `>Full<` /
`>Region<` / zoom-segment hits repo-wide. Remaining "full/region"
hits are song-region semantics and prose, not a toggle.

## Not owned — flagged, not fixed

- Editor preview has no focus-blur pause either
  (`src/app/project/editor.tsx`): pushing Export may leave editor
  audio under the export preview. Same one-hook fix as Export.
- `package.json`: add `"test:export-shell": "node --test
  tests/export-shell.test.cjs"` so the new suite joins `npm test`
  (file added; script not owned).

## Tests

- `tests/export-shell.test.cjs` — 12 source-invariant tests, pass.
- `npm run test:mixmaster` — 46 pass.
- `tsc --noEmit` — no errors in owned files (parallel waves had
  in-flight errors elsewhere during the audit).
- ESLint on owned files — 0 errors, 1 pre-existing intentional-dep
  warning (`bundledBackgroundAssetsVersion`).

## Unverified (needs device)

- Populated Export/Mix & Master layout on a short phone (panel
  scroll behaviour), tab-bar inset heights, blur-pause feel,
  haptic dedupe window feel, Max-tier completion card end-to-end,
  cold-launch routing from a real deep link.
