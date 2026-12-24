# Robustness Audit — src/lib + src/store (read-only, 2026-12-24)

Scope: error handling, file I/O, persistence corruption, media import, Whisper, export failure paths, fallbacks/error boundaries, unhandled promises. No code edited. Note: swarm edits were landing concurrently; line numbers as of audit.

Overall: unusually defensive codebase — most lib entry points never throw, fallbacks are thoughtful. The gaps are concentrated in (1) memoized promises that can reject despite "never rejects" contracts, (2) persistence with no backup/atomicity/validation depth, (3) silent failure swallowing with no user signal or logging anywhere.

## P0 — crash / data-loss class

1. **Memoized preparation promises reject and poison the cache forever**
   `src/lib/autoEq.ts:36-46`, `src/lib/mixMaster.ts:72-88`, `src/lib/waveform.ts:62-80`
   All three document "Never rejects" but none wraps the native call in try/catch: `prepareEqSong`/`prepareMixMasterSong`/`waveformPeaks` rejection propagates, the rejected promise stays in the session Map (every future caller re-throws instantly, feature dead until restart), `peaksInFlight` entry is never deleted (delete is after the await), and fire-and-forget callers (`autoEq.ts:54,75`, `mixMaster.ts:153,261`, `void …then` with no `.catch`) produce unhandled promise rejections.
   Fix: catch inside the memoized async fn, resolve fallback (original URI / standin peaks), delete memo entry on failure so retry is possible, add `.catch(()=>{})` at void call sites as belt-and-braces.

2. **Persistence: non-atomic single-file write, no backup, corruption = total loss**
   `src/lib/persistence.ts:51-59` `file.write(JSON.stringify(state))` overwrites `projects.json` in place. Kill/crash/disk-full mid-write truncates the only copy; `loadProjects` then returns null (`:46-48`) and the store silently creates "My first project" (`StudioContext.tsx:387-391`) — all projects gone, media orphaned, and the next debounced save overwrites any recoverable remnant.
   Fix: write to `projects.json.tmp`, rename over; keep `projects.json.bak` of last good; on parse failure try backup, and quarantine corrupt file instead of overwriting.

3. **Hydration trusts project shape — one malformed project can crash-loop the app**
   `src/lib/persistence.ts:44-45` validates only `version` + `projects` is array. `StudioContext.tsx:380-386` then maps `cleanStoredLyrics`, which assumes `project.lyrics.lines` is an array (`:64-72`; `lyrics.ts:486` iterates it), and screens assume `takes`, `trackRegion`, `edl` shapes. A partially-written/legacy/hand-edited entry throws during hydration effect → `hydrated` never set → app stuck/crash every launch, no recovery path. (Song library got a shape guard at `:97-106`; projects did not.)
   Fix: per-project sanitizer like `cleanStoredLibrary` (drop/repair malformed fields, default takes/trackRegion), wrap hydration in try/catch that still sets `hydrated(true)`.

## P1 — feature silently broken / stuck states

4. **No error boundary anywhere in src/** (grep: zero `ErrorBoundary`/`componentDidCatch`). Any render throw (e.g. from #3, or `edl.ts:586` throw inside a render-path request build) white-screens the app. Expo Router supports route `ErrorBoundary` exports.
   Fix: root + project-route error boundaries with "restart studio" recovery that doesn't wipe persistence.

5. **`edlToCompositeRequest` throws on missing take URI** `src/lib/edl.ts:586`. If a take file was deleted/evicted but EDL still references it, preview/export build throws; export screen catches (`export.tsx:391`) but editor preview paths may not all. Fix: validate/prune segments referencing missing takes before build, surface "a take is missing" state.

6. **Whisper: no timeout, no concurrency guard, state cache can lie**
   `src/lib/whisper.ts:86-130`. `ensureModel` (488MB download) and `transcribe` have no timeout — a hung native call leaves UI spinning forever; concurrent `ensureModel`/`transcribe` calls aren't deduped; `refreshModelState:79-84` throws `WhisperUnavailableError` via assertAvailable (callers expecting a state value get a throw), and if native state query rejects, `cachedState` stays stale. Download failure sets `'error'` but no partial-file cleanup/retry affordance in this layer.
   Fix: in-flight promise dedupe, timeout race, make `refreshModelState` resolve `'error'`/`'absent'` instead of throwing.

7. **Import/pick paths throw uncaught**
   `src/lib/media.ts:47-61` `pickAudioTrack`, `src/lib/importVideo.ts:57-101` both pickers: permission/picker/native errors reject to callers (no try/catch, no result-type error case — `VideoPickResult` has no `'error'` variant). `importPickedVideo:132` `persistTake` can return cache URI silently (see #9) and rejected imports leave the copied file orphaned in takes/ (no cleanup on the `ok:false` returns `:144,157,164`).
   Fix: wrap pickers, add `{status:'error',message}`, delete copied file on rejection.

8. **Save failures invisible** `StudioContext.tsx:404` `void saveProjects(...)` ignores the boolean; `persistence.ts:56-58` swallows error. Disk-full = user edits for a session, loses everything on restart, never warned. Fix: track consecutive failures, surface a non-blocking banner, retry on next change.

## P2 — degraded behavior, leaks, silent wrongness

9. **persistFile silent cache fallback** `media.ts:27-36`: copy failure returns cache URI indistinguishable from success — take/track "saved" but vanishes on cache eviction, later EDL references dead file (feeds #5). Fix: return `{uri, persisted}` and warn/retry; at minimum log.
10. **Extension spoofing** `media.ts:17-22` trusts name/URI extension unsanitized (path separators/`..` in a crafted file name flow into `new File(dir, …)`); also no size/type validation on audio pick. Fix: allowlist extensions, strip path chars.
11. **Thumbnail player leak on not-ready** `thumbnails.ts:72-73`: player inserted in LRU before readiness check; a never-ready player occupies a slot and is reused by `playerFor` returning it again next time without re-waiting (existing-player path `:47-52` skips waitForReady) → `generateThumbnailsAsync` on errored player, cached nulls forever for that uri. Fix: evict/release on not-ready, don't cache nulls from transient errors (or TTL).
12. **Watermark failure cached forever** `watermark.ts:20-31`: one transient failure → no watermark all session. Same pattern as #1, lower stakes. Fix: clear cache on null.
13. **MixMaster export orphan/partial files** `mixMaster.ts:121-140`: copy/transcode failure returns null but may leave partial destination file; filename resolver then skips that name forever. Fix: delete destination on failure.
14. **No logging/telemetry hook anywhere**: every catch is bare `catch {}`. Field failures (the exact class Jaizon hits on device) are undiagnosable. Fix: tiny `logError(scope, err)` ring buffer persisted with projects, surfaced in Settings/share.
15. **deleteProject doesn't delete media files** `StudioContext.tsx:438-449` (and take deletion paths): sandbox grows unbounded with orphaned takes/tracks/exports — eventually disk pressure causes #2/#8. Fix: file cleanup on delete + orphan sweep on launch.

## P3 — polish

16. `media.ts:71-110` probe: listener not removed on timeout path (player released in finally, so benign); duration `NaN` not guarded (`>0` covers).
17. `persistence.ts:33-36` `projectsFile()` creates directory as side effect of a read; create can throw inside load's try (caught, ok).
18. `songLibrary.ts` pure helpers are robust (finite checks, caps) — no findings. `thumbnails`/`media` probe timeouts and `importVideo` duration cap are good patterns to copy into Whisper (#6).
19. Debounced save `StudioContext.tsx:398-409`: no flush on app background/unmount — last 400ms of edits lost on kill. Fix: AppState listener flush.

## What's already strong (keep)
Never-throw contracts on media/share/save-to-library, duration probing with timeouts+fallbacks, import validation with plain-language rejections, legacy-field stripping on hydration, song-library shape guard + cap, LRU player management, standin waveform fallback.
