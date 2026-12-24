# JS Performance Audit — MVMT Studio (read-only)

Date: 2026-12-24. Scope: `src/` only. No code edited. Note: the working tree was being actively modified by parallel redesign agents during this audit, so line numbers are as-observed and may drift; file + symbol names are the stable reference.

## Executive summary

The app's JS architecture is generally careful (draft-pattern sliders in LookPanel, throttled scrub seeks, native-owned playback, capped undo, LRU thumbnail players, conditional tab mounting in the editor). The lag risk concentrates in four places:

1. **High-frequency state lives at the top of huge components** — playback position in the ~1,800-line editor, elapsed time in the ~2,200-line record screen. Every tick re-renders the whole screen subtree. There is **zero `React.memo` in the entire `src/` tree**, so nothing shields children.
2. **One mega-context** — all app state (26 `useState`s, projects, lyrics, settings, camera prefs) in a single context value; any change re-renders every consumer (13 `useStudio()` call sites, including every screen).
3. **Live-commit lyric sliders** — each drag tick writes the store, which sorts lines, double-`JSON.stringify`s the lyrics for a library compare, re-renders all consumers, and resets the persistence debounce.
4. **Unbounded caches** — thumbnail and waveform-peak Maps grow for the life of the process.

---

## Ranked findings

### P0 — Playback position re-renders the entire editor at 4 Hz (and export screen likewise)

- `src/app/project/editor.tsx:221` — `positionSeconds` state at the top of `EditorWorkspace`; `handleProgress` (`:880`) sets it on every native progress event. Native emits every 0.25 s (`addPeriodicTimeObserver` CMTime 1/4 in `MvmtCompositorModule.swift`), so ~4 full-screen re-renders/sec during playback — preview frame, transport, timeline strip (all clips + filmstrip tiles + ruler ticks), selected-cut panel, bottom panel, and `LyricsPanel` when the Lyrics tab is open (it receives `positionSeconds` at `editor.tsx:1518` and maps every lyric line at `LyricsPanel.tsx:670`).
- Each of those renders also re-runs `JSON.stringify(previewRequest)` for `previewKey` (`editor.tsx:878`, not memoized) — serializing the full composite request 4×/sec for an unchanged value.
- `TimelineStrip` rebuilds ruler tick elements every render (`TimelineStrip.tsx:377-390`, not memoized) and re-maps all clips/tiles (`:426`); it also receives inline (unstable) `onSelectClip`/`onTrimDrag`/`onScrub` props from the editor, so even adding `memo` there won't help until handlers are stabilized.
- Same pattern on Export: `position` state at screen top (`export.tsx:343`, set at `:523`) re-renders the whole export screen incl. `LyricsOverlay` at 4 Hz; render progress (`setProgress`, `export.tsx:~361`) does the same during renders, at whatever rate the engine emits.
- Mix & Master: `useAudioPlayerStatus` (`mix-master.tsx:257`) drives `playhead`, re-rendering the ~900-line screen (waveform bars, activity bars, findings) on every status update while A/B plays; `correctiveAtPlayhead` recomputes per tick (`:361`, memoized on playhead so it runs each update).

**Fix:** isolate the playhead. Move position into a small leaf component (transport + timeline playhead + lyrics overlay) or a ref + Reanimated shared value / external store with selector subscription, so ticks don't re-render panels. Quantize: only set state when the displayed second / active cut / active lyric line changes, and drive the smooth playhead line natively (transform on a shared value). Memoize `previewKey` on `[previewRequest, previewNonce]`. Stabilize editor handlers with `useCallback` and `memo` `TimelineStrip`, `LyricsPanel`, `LookPanel`, take chips.

### P0 — Recording elapsed timer re-renders the whole record screen at 10 Hz

- `src/app/project/record.tsx:1144` — 100 ms interval calling `setElapsed` (`:1105` area) for the entire take; state lives at the top of the ~2,200-line screen, so camera overlay, takes rail, zoom/timer pills, and sheets all re-render 10×/sec while recording — exactly when the JS thread should be quietest (capture + song playback + sync bookkeeping).
- `useAudioPlayerStatus(player)` (`record.tsx:388`) adds its own status-driven re-renders of the same tree.
- Metronome `beatFlash` (`record.tsx:673`, 500 ms) is the same pattern at lower frequency.

**Fix:** extract an `ElapsedClock` leaf component owning the interval (deadline/stop logic stays in refs in the parent — it already reads refs, so only the display value needs isolating). Drop to 250 ms if the display only shows tenths/seconds. Same leaf treatment for beat flash.

### P1 — Single mega-context: every state change re-renders every screen

- `src/store/StudioContext.tsx:881` — one `useMemo` value containing projects, active project, lyrics, look, song library, ~15 settings/camera prefs, and all actions; deps list spans ~70 values. Changing zoom, torch, a lyric style, or `updatedAt` (stamped on **every** project patch, `:416`) produces a new context value → all 13 consumers re-render, including mounted-but-unfocused screens in the navigation stack and tab screens.
- `patchActiveProject` maps over all projects and creates a new active-project object per patch, invalidating every `activeProject`-derived memo downstream (`takes`, `look`, editor `edl` validation, preview request chain).

**Fix:** split contexts by change frequency (projects/active-project vs settings/camera prefs vs actions-only), or move to a selector store (zustand-style) so components subscribe to slices. Cheaper interim: separate `StudioActionsContext` (stable callbacks) + settings context; screens that only dispatch stop re-rendering. Don't stamp `updatedAt` for ephemeral patches, or exclude it from the object identity consumers key on.

### P1 — Lyric sliders live-commit to the store on every drag tick

- `LyricsPanel.tsx` Fine offset (`:719`), size (`:886`), width (`:915`), stroke (`:998`), nudge (`:1059`) call `studio.setLyricsOffset`/`setLyricStyle` inside `onValueChange` (deliberate, per comments — a release-only pick was once lost). Each tick: `patchLyrics` (`StudioContext.tsx:637`) sorts all lines, then `JSON.stringify(existing.lyrics) === JSON.stringify(sorted)` (`:653`) serializes the entire lyrics object twice, patches the project (new identity → all consumers re-render), rebuilds `lyricsPayload` in the editor, and resets the 400 ms persistence timer. Slider drags fire continuously, so this is dozens of full-tree renders + serializations per drag.
- Contrast `LookPanel.tsx:224` — draft locally, commit on release. That's the right pattern; the lyric case needs live preview, not live store writes.

**Fix:** keep draft state local and feed the draft into `LyricsOverlay` directly for live preview; commit to store on `onSlidingComplete` (plus a safety commit on unmount/tab switch so a pick can't be lost — the original bug). Replace the stringify-compare with a cheap revision counter or reference check.

### P1 — Persistence serializes the entire project library on every change

- `StudioContext.tsx:400-410` — any `projects`/`songLibrary` change schedules `saveProjects` after 400 ms; `src/lib/persistence.ts:54` does `JSON.stringify(state)` (all projects, all takes, EDLs, lyrics, library) synchronously on the JS thread, then a full file write. During slider drags / trim commits / lyric edits this fires repeatedly (debounce helps only while changes keep coming faster than 400 ms; pauses mid-drag trigger full writes).
- Hydration similarly `JSON.parse`s the whole file on the JS thread at launch (acceptable, but grows with library size).

**Fix:** persist only the changed project (per-project files or dirty-id tracking), lengthen debounce for non-critical patches, and skip writes when only `updatedAt` changed. Long-term: move serialization off the critical path (chunked/async) — but per-project files solve most of it.

### P2 — No virtualization anywhere; lists render fully

- Projects: `ScrollView` + `projects.map` (`(tabs)/projects.tsx:84`); Studio recent likewise (`(tabs)/index.tsx:161`). Each `ProjectCard` runs a thumbnail effect (`ProjectCard.tsx:56`). Fine at tens of projects, janky at hundreds, and every card re-renders on any context change (see P1).
- Lyrics lines (`LyricsPanel.tsx:670`), fonts (`:283`, 50), animations (`:322`, ~34 shown) all map fully inside nested ScrollViews. Style tab mount = hundreds of views at once.
- Timeline filmstrip: all clips × tiles render inside one horizontal ScrollView (`TimelineStrip.tsx:405-517`); tile count scales with cut length (~1 per 76 pt at 60 px/s). Long/rapid cuts = many `Image` views alive simultaneously.

**Fix:** `FlatList` (or FlashList) for projects and lyric lines with memoized row components and stable callbacks; window the timeline tiles or cap tile count per clip; lazy-mount font/animation grids per category (already grouped — render only the open group).

### P2 — Trim/scrub gestures rebuild derived state per move event

- `handleTrimDrag` (editor) rebuilds partials for **all** segments, `layoutSegments`, and `reanchorSegments` on every PanResponder move (`TimelineStrip.tsx` TrimHandle `onPanResponderMove`, unthrottled), then `setDraftEdl` → `stripClips` memo recomputes (with `takes.find` per segment) → full strip re-render. Reanchor's offset lookup is `takes.find` per segment (editor `reanchorSegments` callback), so a drag frame is O(segments × takes) plus a full timeline render, at touch-event rate.
- Scrub (`handleScrub`) sets position state per move (full editor render per move); seeks are throttled to 120 ms (good), display isn't.

**Fix:** quantize trim updates to frame changes (skip setState when `deltaFrames` unchanged — partially present via duration check on end-handle only), precompute a `takeById` Map for reanchor/stripClips, and isolate draft-EDL rendering to the strip component so the rest of the editor doesn't re-render during drags.

### P2 — Unbounded module-level caches (memory growth)

- `src/lib/thumbnails.ts:16` — `cache` Map of `VideoThumbnail` (native image objects) keyed by uri+time, never evicted; players are LRU-capped at 6 (`:19`) but thumbnails accumulate across every project/session. Timeline sampling at 0.05 s rounding generates many keys per take.
- `src/lib/waveform.ts:53` — `peaksCache` per song URI, never evicted (small — 120 numbers — but unbounded in count).
- Editor `measureCacheRef` grows per take URI for screen life (small, bounded by takes).

**Fix:** LRU-cap the thumbnail cache (e.g. 300 entries, evict oldest; thumbnails regenerate cheaply) and cap peaks cache similarly. This is the main slow-leak candidate for long sessions / many projects.

### P2 — Audio sampling always on in Record; RMS on JS thread

- `record.tsx:650-651` — `player.setAudioSamplingEnabled(true)` unconditionally on mount, listener computes `rmsOfFrames` over every sample's frames (`src/lib/analysis.ts`, full loop) even when not recording / accumulator is null (early-return after the bridge delivers the sample array). Sample arrays crossing the bridge at audio-callback rate is pure overhead outside takes.

**Fix:** enable sampling only while recording (or while the energy accumulator exists), disable on stop/unmount.

### P3 — Smaller items

- `WatermarkOverlay.tsx:31` — 5 s interval toggling state; trivial alone, but it re-renders inside the editor tree and keeps a timer alive whenever mounted. Drive corner-flip from the existing progress tick or a shared value instead.
- `AudioRegionPicker.tsx:92` — 150 ms polling interval during region preview; fine, but a player status listener would remove polling.
- `thumbnails.ts:34` — `waitForReady` polls player status every 100 ms up to 6 s per new player; acceptable, event listener would be cleaner.
- Inline style objects and inline handler props throughout screens (e.g. editor tab row, chips) defeat memoization even where children are heavy — worth fixing alongside P0 memo work, not before.
- `LyricsOverlay` outlined text renders 8 offset `Text` copies per word (`LyricsOverlay.tsx:110`) — with word-mode animations that's ~9× text layout per word, recomputed at 4 Hz position ticks. Acceptable for one line; if lyric preview jank appears, reduce copies when stroke is thin or cache the line layout.
- Positive notes (keep): draft-pattern sliders in LookPanel/MixMaster intensity, scrub seek throttling, conditional editor tab mounting, capped undo (20), thumbnail in-flight dedupe, native-owned playback (JS never drives sync), Reanimated springs for press/sheet motion (UI-thread).

## Suggested order of work

1. Isolate playhead/elapsed state into leaf components (P0 ×2) — biggest lag win, low risk, no behavior change.
2. Memoize `previewKey`; stabilize editor handlers; `memo` TimelineStrip/LyricsPanel/LookPanel/ProjectCard.
3. Lyric slider draft+commit-on-release with unmount safety commit; drop stringify-compare.
4. Split context (actions/settings vs projects) or selector store.
5. Per-project persistence + longer debounce.
6. LRU caps on thumbnail/peaks caches; sampling only while recording.
7. FlatList for projects/lyric lines when counts justify.
