# Perf / Stability Score — independent verification (2026-12-24)

Scorer verified claims against code + test runs, not audit reports.
Tree was mid-swarm throughout; transient failures were retried once
after >5 min and labelled. Swift compile, thermals, and on-device
60fps are UNVERIFIED (no Mac/device in this environment).

## Command log (exact)

| Command | Outcome |
|---|---|
| `npx tsc --noEmit` (first run) | exit 0, no errors (~184s under swarm CPU load) |
| `npx tsc --noEmit` (re-run at end) | timed out at 180s tool limit under swarm load — not a type failure; first clean run stands, final-tree tsc UNVERIFIED |
| `timeout 150 npx eslint src/lib src/store` | exit 124 (timeout, no output) — full `expo lint` not attempted after scoped lint starved; lint UNVERIFIED |
| `npm run test:<suite>` ×14 (below) | 12 green first pass; 2 transient failures, both green on retry |

Note: first background test batch lost its log when /tmp was wiped
mid-swarm; suites were re-run in foreground batches with
`set -o pipefail`. Shuffle/edl counts are from the first batch log
before the wipe; all others from foreground runs.

## Test matrix

| Suite | Pass | Fail | Notes |
|---|---|---|---|
| test:shuffle | 11 | 0 | |
| test:edl | 64 | 0 | incl. fast-modes regression tests |
| test:lyrics | 64→65 | 1→0 | TRANSIENT: "parity: audited geometry constants" failed, passed on retry after swarm edit landed |
| test:library | 4 | 0 | |
| test:looks | 17 | 0 | |
| test:mixmaster | 46 | 0 | |
| test:sync | 8 | 0 | |
| test:robustness | 9 | 0 | |
| test:transition-auto | 13→14 | 1→0 | TRANSIENT: "unshipped kind zoom-blur by default", passed on retry |
| test:mask-edge | 6 | 0 | |
| test:poster-stencil | 19 | 0 | |
| test:framing | 10 | 0 | |
| test:transitions | 29 | 0 | |
| test:audioregion | 15 | 0 | present in package.json (added mid-swarm) |
| **Total (final)** | **315** | **0** | |

## Greps

- Old palette hexes (`#101114|#F4F1E9|#C9F36B`) in `src/`: 7 hits, all
  legitimate content colors (lyric default/swatches in lyrics.ts +
  LyricsPanel.tsx, poster-stencil palette), none are theme surfaces.
- Extra Styles entry points: zero in `src/app/`; `src/lib/extra-styles/`
  deleted; route deleted; store strips legacy `extraStyle` on hydrate
  (StudioContext.tsx:99). BUT native side untouched: 14
  `ExtraStyle*.swift`/`ExtraStyles*.swift` files = 28,346 lines, plus
  full bridge surface in `modules/mvmt-compositor/src/index.ts`
  (`extraStyleSceneHandle`, scene build/preview/release wrappers).
  `extraStyleSceneHandle` has 0 producers in `src/` — dead code.
- AVPlayer preroll: no call sites; comments only, incl. explicit
  "Deliberately NO preroll(atRate:) anywhere" (Swift:8884). The
  record-path "prerolled paused" player is load-ahead, not
  `prerollAtRate:` — consistent with the ban's crash species.
- `AVVideoExpectedSourceFrameRateKey`: comments only (Swift:6717, 9377).
- Global compositor slot: Look path is per-instruction ("no global
  slot", Swift:301) with global written only as fallback for older
  instructions (Swift:2210); ExtraStylesCompositor still has
  `static var current` slot (dead with the feature). Transitions.swift
  explicitly no global fallback (:475).
- Force-unwraps in new Swift files (AspectFraming, MaskEdgeQuality,
  PersonMaskEngine, PosterStencil, TransitionCreative, Transitions):
  0 by regex across 5,197 lines. Module-wide `try!`/`as!`/`fatalError`: 0.

## Spot-checks (≥2 claims per area, in code)

- **Compositor hardening**: `appendGuarded` + `OnceFlag` exist
  (Swift:1035, 1050) and are used in transcode pumps (:6845–6935),
  capture append (:9530, 9557), finish claim (:9640). Banned items
  clean per greps above. Swift compile UNVERIFIED.
- **Export pipeline**: `ExportSessionStore` begin/end/register +
  `throwIfExportCancelled` at stage boundaries (Swift:5762–6271,
  incl. removing intermediates/final on cancel); progress leaves via
  TickStore leaf component (export.tsx:314) so progress ticks don't
  re-render the screen. Encode-count table not independently
  re-derived; cancellation + progress claims verified.
- **Sync robustness**: `patchActiveProjectFn` computes from latest
  project in updater (StudioContext:600, used :756/1071/1089);
  `measuredSyncPatch` rejects non-finite position/offset and clears
  stale confidence (takeSync.ts:53–69). Manual `syncAdjustFrames`
  separation not re-audited line-by-line; test:sync 8/8, test:edl 64/64.
- **JS rerender perf**: TickStore leaves in editor (positionStore,
  editor.tsx:418–475) and record; 14 components under src/components
  use memo (was 0 at audit start). No frame-time measurement possible
  here — structural verification only.
- **Memory/media**: thumbnail LRU 240 + `evictThumbnailsForUri`
  (thumbnails.ts:28, 60); `cleanupOrphanedMedia` +
  `deleteOwnedMediaFile` folder guard (StudioContext:131,
  media.ts:40); persistFile deletes cache source on success,
  cache-dir-guarded (media.ts:74–79).
- **Robustness/persistence**: atomic save tmp→verify→rename→bak,
  quarantine on corruption, per-field sanitizers (persistence.ts:62–193,
  sanitizeTake/Edl/Track); `memoizedPromise` evicts on failure, used
  by autoEq/mixMaster; waveform never-rejects enforced in-file with
  standin fallback + bounded cache (24 tracks); root ErrorBoundary
  mounted in _layout.tsx:22; whisper timeouts via asyncGuard.
  Audit P0s 1–3 and P1 #4 all verified fixed in code.
- **Preview fps/quality**: `previewRenderRequest` floors frameRate
  at 60 and caps canvas to 1080×1920 pixel budget, preview-only
  (NativePreview.tsx:70–87, applied :144); `playerLayer.contentsScale
  = UIScreen.main.scale` (Swift:7999); no native 60fps floor
  (frameDuration = 1/frameRate, Swift:1826). On-device smoothness/
  thermals UNVERIFIED; 1080p60 graded preview is 2× compositor work.
- **Fast-modes fix**: adaptive piece target = min(0.5s, median/2),
  floor 8f (editModes.ts:102–106, 267–283) — rapid 15f cuts now
  subdivide; Fast–Slow–Fast budgets middle stretch against region so
  final fast third survives (:348–395); repeat truncation surfaced
  via `repeatClippedFrames` + editor notice, commit drop notice no
  longer erased (editor.tsx handleApplyMode). test:edl 64/64.
- **Extra FX removal**: JS/UI/store/route/test/asset removal verified
  complete; native + bridge removal NOT done (see P1-1).

## Scores (0–10)

| Area | Correctness | Code quality | Perf | Stability |
|---|---|---|---|---|
| Compositor hardening | 9 | 9 | 8.5 | 9 |
| Export pipeline | 9 | 9 | 8.5 | 9 |
| Sync robustness | 9.5 | 9 | 9 | 9.5 |
| JS rerender perf | 9 | 8.5 | 8.5 | 9 |
| Memory/media | 9 | 9 | 9 | 9 |
| Robustness/persistence | 9.5 | 9 | 9 | 9.5 |
| Preview fps/quality | 9 | 9 | 8.5* | 8.5* |
| Fast-modes fix | 9.5 | 9 | 9 | 9 |
| Extra FX removal | 7 | 6 | 7 | 8.5 |
| **Overall** | **9.0** | **8.6** | **8.6** | **9.0** |

*Preview perf/stability capped by UNVERIFIED device thermals/60fps.
Overall ≈ **8.8 — below the ≥9 bar**, driven by incomplete Extra FX
native removal and unverified lint/Swift/device axes. No axis <8
except Extra FX removal's own code-quality sub-score.

## Defects

- **P0: none.**
- **P1-1 — Extra FX removal incomplete (native)**: 28,346 lines of
  ExtraStyles Swift + bridge wrappers remain compiled into the app
  with zero JS producers. Jaizon asked for removal; Phase B (delete
  Swift + bridge, CI build) is still owed. Risk is bloat/compile
  surface, not user-visible behavior — old projects hydrate safely
  (legacy field stripped).
- **P2-1 — Lint unverified**: scoped eslint timed out at 150s under
  swarm load; run `npx expo lint` on a quiet tree.
- **P2-2 — Final-tree tsc unverified**: clean at first run; re-run
  timed out. Re-run before build.
- **P2-3 — Device verification owed**: Swift compile (CI), preview
  60fps smoothness + 4K60-with-Look thermals, export cancel at each
  stage, fast modes on device.
- Known accepted risks (from audits, verified still open, not
  defects): calibrate-before-measure sync drift semantics; JS trusts
  native sync status; controlled+lyrics export = 3 encodes.
