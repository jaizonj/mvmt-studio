# Memory / Media Audit — 2026-12-24

Scope: thumbnail caching, video asset loading, temp files, large array
copies, lyric (Whisper) model handling, cleanup on project delete.
Low-risk leaks/unbounded caches were fixed in-tree (marked **FIXED**);
the rest are findings. Note: several fixes below landed concurrently
from parallel audit work in the same tree — credited as such so this
doc stays truthful about what was already handled.

## Verdict

The app's media *loading* paths are disciplined (preview players are
released, export intermediates are cleaned, decode paths stream).
The leaks were in *retention*: deleted projects/takes never deleted
their files, every take/track kept a duplicate in Caches, the
thumbnail bitmap cache and the EQ/Mix & Master render caches grew
without bound, and Application Support caches were iCloud-backed-up.

## Fixed

### 1. Project/take/library delete leaked all media files — FIXED
`deleteProject`/`removeTake`/`deleteSongLibraryEntry`
(`src/store/StudioContext.tsx`) only filtered state; the take videos
in `Documents/takes`, songs in `Documents/tracks`, and background
media in `Documents/backgrounds` stayed for the life of the install.
Now `cleanupOrphanedMedia` deletes a candidate file only when no
remaining project and no song-library entry references its URI
(the library intentionally outlives projects; `applyLibrarySong`
shares the entry's file), and `deleteOwnedMediaFile`
(`src/lib/media.ts`) additionally guards to the three app-owned
folders — a photo-library original that a failed copy fell back to,
or a Mix & Master export in `Documents/exports`, is never removed.
Cached thumbnails/peaks for the file are evicted with it.
`deleteProject` also no longer calls `setActiveProjectId` inside a
state updater.

### 2. Every take/track kept a duplicate copy in Caches — FIXED
`persistFile` copied camera/picker cache files into Documents and
left the cache original (full-size video per take) behind; Caches is
only purged under storage pressure. On a successful copy the source
is now deleted, guarded to sources inside the app's own cache
directory so a passthrough photo-library original is never removed.

### 3. Rejected video imports leaked their copy — FIXED
`importPickedVideo` copied the pick into `Documents/takes` *before*
probing; the no-video / unreadable / over-an-hour rejections left
the full-size copy behind. Rejections now delete the owned copy
(guarded as in #1).

### 4. Thumbnail cache unbounded; errored players poisoned frames — FIXED
`src/lib/thumbnails.ts`: the `(uri,time) → VideoThumbnail` map grew
for the whole session (every shuffle/zoom samples new times) and
held bitmaps for deleted takes. Now LRU-bounded at 240 frames
(reads refresh recency so on-screen frames evict last; evicted
frames regenerate on next request, and cached `null` failures are
no longer permanent). `evictThumbnailsForUri` frees a deleted
take's frames + pooled player immediately. Also: a pooled player
that was still loading was returned unready (generation threw →
permanent nulls) and an errored player was reused forever; loading
players are awaited, errored ones released and recreated. Player
pool was already LRU-capped at 6 with `release()` on eviction.
Residual race (not fixed): with >6 sources loading concurrently, an
evicted player may be released mid-`generateThumbnailsAsync`; the
failure caches as null and now self-heals via LRU eviction.

### 5. EQ / Mix & Master render caches unbounded + backed up — FIXED
Native renders are full-song Float32 WAVs (~23 MB/min at 48 kHz
stereo) in `Application Support/MVMTStudio/{eq,mixmaster}` — never
system-purged, and every Mix & Master settings change mints a new
one. `pruneRenderCache` (MvmtCompositorModule.swift) now keeps the
newest 8 per directory (mtime LRU; disk hits touch the file),
deletes pruned profile JSONs and stale (>1 h) temp renders, and
marks the directories excluded from iCloud backup. JS preparation
memos (`autoEq.ts`/`mixMaster.ts`, via `memoizedPromise`
`maxEntries: 4`) are FIFO-capped below the native keep-count so a
memoized URI can never point at a pruned file. Native session
caches (`LoudnessCache`, `EqRenderCache`) are capped at 128 entries
(clear-and-recompute).
Caveat: Swift was not compiled in this environment (no Xcode);
the code is plain FileManager and needs a build to confirm.

### 6. Waveform peaks cache unbounded — FIXED
`src/lib/waveform.ts`: capped at 24 tracks (LRU) +
`evictTrackPeaks` for deletes. (Concurrent work had already stopped
caching stand-in peaks and cached rejections.)

### 7. Person-mask cache in iCloud backups — FIXED
`MVMTStudio/person-masks` (600 MB ceiling, oldest-take eviction,
memory-mapped blob, 6-sample LRU — all already present) is now
marked excluded from backup in `sweepCache`, like the Whisper model.

### Already fixed concurrently in this tree (verified, not mine)
- Delivered export file deleted when superseded
  (`deleteExportFile` + `export.tsx`), failed/cancelled export
  partials removed, `mvmt-export-*.mp4` older than 24 h swept at
  render start; repair/flatten/transcode intermediates removed.
- `memoizedPromise` evicts rejected memo entries (Auto EQ / Mix &
  Master / waveform no longer poisoned by one transient failure).

## Findings not fixed (need a decision or a bigger change)

1. **Whisper context never unloads.** `WhisperEngine` keeps the
   ~490 MB model context (Metal pipelines) for the app's lifetime
   after first Detect. Deliberate (reload is expensive), but on a
   memory-constrained session it competes with 4K preview/export.
   Options: unload on memory warning, or after N minutes idle.
   Model *file* handling is exemplary: exact byte-count readiness,
   wrong-size downloads deleted, excluded from backup, single
   shared download, waiters always settled. No delete-model UI
   exists — per Jaizon's standing rule, none was added.
2. **Transcription has no duration cap.** Whole song decoded to
   16 kHz mono Float32 in RAM (3.84 MB/min — fine for songs,
   ~230 MB for an hour-long track) plus a per-buffer chunk copy.
   A sanity cap like the import cap (1 h) would bound it.
3. **Sync measurement decodes whole takes/song ranges** at 8 kHz
   mono (1.92 MB/min; a 1 h imported take ≈ 115 MB + envelope +
   correlation curve). Range-bounded for recorded takes; full-range
   search on long imports is the spike. Sync rules are sacred —
   left untouched.
4. **Track replacement orphans the old song file.** `setTrack`
   (picking a new song) leaves the previous `Documents/tracks`
   file unless the library references it. `cleanupOrphanedMedia`
   can cover this, but track change is not a delete action —
   needs Jaizon's call on whether re-picking should be free.
5. **Extra Styles native caches are orphaned.** The JS feature was
   removed, but `MVMTStudio/automation` (per-song JSON) and
   `MVMTStudio/masks` (per-take mask PNG dirs, up to 240 frames
   each) remain on existing installs, unbounded and backed up,
   and the native scene API is still linked. A one-time sweep
   (or the native removal itself) should reclaim them.
6. **All 24 bundled lyric fonts load at once** (`useLyricFonts`)
   on Editor/Export mount. Modest (2.4 MB on disk), but lazy
   per-font loading would trim startup memory.
7. **Persistence rewrites whole projects JSON** (debounced 400 ms)
   on every state change — lyrics words included. Fine at current
   scale; the copy cost grows with project count.
8. **Mix & Master exports accumulate** in `Documents/exports`
   (unique name per export, by design — user-visible in Files).
   Not a leak, but worth a Settings storage view eventually,
   together with takes/tracks/backgrounds totals.

## Checked and clean

- **Preview players**: `NativePreview` releases the native preview
  on rebuild/unmount (including the created-after-unmount race);
  `PreviewStore.release` pauses, removes time observer/KVO/end
  observer; view registry is weak. `ExportSessionStore`
  unregisters via `defer`.
- **Video probing**: `probeVideoDurationSeconds` releases its
  throwaway player in `finally`; listener removed on settle
  (timeout path leaves the listener on a released player — inert).
- **Audio players**: `useAudioPlayer` hooks (record/mix-master/
  region picker) are hook-owned; no manual players leak.
- **Streaming decodes**: waveform peaks, loudness, EQ/MM analysis
  fold samples into accumulators — no whole-file arrays. MM
  profile JSON is written temp-then-move; AAC export removes
  partials. EQ/MM renders are temp-then-move (partial never served).
- **Large JS copies**: lyrics/EDL/shuffle operate on line/segment
  counts, not media; `samplePeaks`/`standinPeaks` are 120-element.
  Song library capped at 50 entries.
- **Capture**: native capture file lands in Caches and is now
  consumed by `persistFile` (#2); failed recordings leave at most
  a cache file the OS can purge.
