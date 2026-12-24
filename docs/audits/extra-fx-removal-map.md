# Extra Styles / Extra FX — Removal Map (read-only audit)

Date: 2026-12-24. Base: HEAD `7031129` (overhaul). NOTE: working tree had ~54 concurrent modifications from the redesign swarm during this audit (route file `src/app/project/extra-styles.tsx` disappeared mid-audit); line numbers below are HEAD-era and must be re-grepped before editing. No code was edited for this audit.

Goal (Jaizon 2026-12-24): remove bloated Extra FX entirely, keep regular Lyrics tab only, old projects must not crash.

## 1. Routes / navigation
- `src/app/project/extra-styles.tsx` (~1,000+ lines): the browser/params screen. Imports cardPreviews, catalog, params, prepare, sampleClip, types from `src/lib/extra-styles/*`, plus DropdownPicker/SegmentedControl/useStudio.
- `src/app/_layout.tsx:33`: `<Stack.Screen name="project/extra-styles" …/>` — remove registration with the route or Expo Router warns/errors on missing screen.
- Entry points pushing `/project/extra-styles`:
  - `src/app/project/editor.tsx:1603` (Extra Styles collapsible section, ~1586–1620; section union type includes `'extra-styles'` at 234/237)
  - `src/app/project/export.tsx:790` (Extra Style option row, ~790–810)

## 2. Editor / Export integration (preview + render path)
- `editor.tsx:37,866–890`: `useExtraStyleScene({project, edl, takeUriById})`; scene handle spread into composite request as `extraStyleSceneHandle`; in effect deps.
- `export.tsx:36,223–343,405–412`: same hook; handle in render request; export tap waits `awaitReady()` during preparation — remove wait branch, export must not block.
- Removing both hooks + handle fields returns preview/export to plain EDL + Look + regular lyrics. Verify no other `extraStyleSceneHandle` producers (grep).

## 3. Store (`src/store/StudioContext.tsx`)
- Imports (6–8): `migrateV1Template, validateExtraStyleState` (extra-styles/persistence), `getCachedExtraStyleCatalog` (prepare), types.
- Context surface (255–275): `extraStyle, setExtraStyle, updateExtraStyleParams, toggleFavoriteExtraStyle, extraStyleNotices, clearExtraStyleNotices, recentExtraStyleIds, recordRecentExtraStyle` — also in provider value + deps (~1043–1050, 1144–1151).
- State (365–368), load pass (390–428): catalog fetch, v1 template migration, validation, notices, recents restore. Save effect (452–457) persists `recentExtraStyleIds`.
- Actions (878–950): set/update/favorite/notices/recents.
- Removal: delete all above; load pass becomes plain hydrate. CRITICAL: persisted JSON may contain `recentExtraStyleIds` and per-project `extraStyle` — loaders must ignore unknown fields (they do: `loadProjects` only checks version/projects array; extra keys are inert). Do NOT add strict validation that rejects old files.

## 4. Types / persistence fields
- `src/types.ts:3` import `ExtraStyleState`; `Project.extraStyle?: ExtraStyleState` (~414–424). Also retired v1 fields in ProjectLyrics (~324–335: template id + favorites — check exact names at edit time).
- `src/lib/persistence.ts:27–29` (HEAD): `PersistedProjects.recentExtraStyleIds?: string[]`. (Already modified in working tree during audit.)
- Safe approach: delete TS fields; old JSON keys simply ignored on load and dropped on next save (projects re-serialized without them). No migration needed; lyrics/takes/EDL untouched. Optionally strip explicitly on hydrate for cleanliness — not required for safety.
- KEEP: `ProjectLyrics`, `LyricLine.decor` (emoji/tone/emphasis, types.ts ~245–274), favoriteFontIds/favoriteAnimationIds, offsetFrames — regular Lyrics tab depends on these. `LyricsOverlay.tsx` emoji/ghost/decor comments (374–413) are regular-lyric rendering, NOT Extra Styles engine — keep unless separately decided.

## 5. JS engine (`src/lib/extra-styles/`, 14 files, ~2,900 lines)
animation, automation, bridge, cardPreviews, catalog, index, interpretation, params, persistence, prepare, sample, sampleClip, scene, types, useExtraStyleScene. External consumers are only: extra-styles route, editor, export, StudioContext, types.ts (verified by grep for `extra-styles` imports outside the folder). Delete folder after consumers removed. `src/lib/lyrics.ts:787–791` is only a retirement comment — update/remove comment, no code dependency.

## 6. Native compositor (`modules/mvmt-compositor/`)
- TS bridge `src/index.ts`: `extraStyleSceneHandle` on composite request (~267–278), scene input types (~501–531), native interface methods (~584–603: getExtraStyleCatalog, prepare/update/release scene, preview frame/clip, profile, benchmark), JS wrappers (~1049–1200: getExtraStyleCatalogJson, prepareExtraStyleSceneNative, updateExtraStyleParamsNative, renderExtraStylePreview*Native, …).
- Swift: 14 `ExtraStyle*.swift`/`ExtraStyles*.swift` files (~13,700 lines incl. 3,323-line ExtraStylesCompositor.swift). `MvmtCompositorModule.swift` touchpoints: request field (~111–125), BuiltComposition pending handle (~875), ExtraStyleEngineSupport (~1017–1023), build path installing ExtraStylesCompositor as customVideoCompositorClass (~1610–1645), render/transcode branches (~5131, 5283, 5339–5364), preview install (~5648, 5744–5812). Podspec uses glob (no per-file listing found) — verify before deleting Swift files.
- RISK: native removal is the dangerous part — grade folding was routed through ExtraStylesCompositor when a scene was active; ensure Look grade path (LookVideoCompositor/transcode) is fully independent before deleting. Standing bans apply (no EDL composition in CI-filter twin; preview grade custom compositor; export grade transcode on finished master).
- Staged option: Phase A remove UI/store/JS + stop sending handle (native dead code harmless, smaller diff, build-safe). Phase B delete Swift + bridge in separate commit with CI build verification. Recommend A then B.

## 7. Assets / tests / docs
- `assets/extra-styles-sample-clip.mp4` — delete with sampleClip.ts.
- `tests/extra-styles.test.cjs` (788 lines) — delete; check test runner list in package.json. `tests/lyrics.test.cjs` mentions extra styles — check assertions still valid for regular lyrics. `tests/.build*` are generated artifacts containing compiled extra-styles — regenerate/clean, don't hand-edit.
- Docs: EXTRA-STYLES-2.0*.md (4 files) — archive/delete or mark retired; update IMPLEMENTATION.md/DESIGN_SYSTEM.md references.

## 8. Safe removal sequence
1. Remove entry points + section/row in editor/export; remove hooks + handle from requests; export no longer waits.
2. Remove route file + _layout registration.
3. Strip StudioContext surface/actions/load pass; keep hydrate tolerant of old fields.
4. Remove types fields (Project.extraStyle, v1 fields, recentExtraStyleIds).
5. Delete `src/lib/extra-styles/`, sample asset, extra-styles test.
6. Grep zero: `extraStyle|extra-styles|ExtraStyle` in src/tests (except historical comments intentionally kept).
7. tsc --noEmit, lint, remaining tests. Fixture test: load a projects.json containing extraStyle + recentExtraStyleIds → opens, lyrics intact, next save drops keys.
8. Native Phase B (separate): bridge types/wrappers, Swift files, MvmtCompositorModule branches; CI unsigned IPA build must go green; device check preview/export + Look grade.
9. Verify regular Lyrics tab end-to-end: detect, edit lines, fonts/animations, preview == export burn-in.

## 9. What must NOT be removed
Regular lyrics system: LyricsPanel, LyricsOverlay, lyricFonts/lyricAnimations, Whisper detection, profanity respelling, width control, song-library corrected lyrics. Look grades. Shuffle/edit modes (separate fast-modes bug). Sync calibration.
