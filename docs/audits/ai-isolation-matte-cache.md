# AI Isolation — Matte Cache Optimization Audit

Date: 2026-12-24. Scope: the HEVC person-mask cache
(`PersonMaskEngine.swift`, `src/lib/personMasks.ts`, bridge in
`modules/mvmt-compositor/src/index.ts`, export gate in
`src/app/project/export.tsx`). Pure logic + recipe single source:
`src/lib/matteCache.ts`; tests `tests/matte-cache.test.cjs`
(`npm run test:matte-cache`, 11/11). Swift not compiled here (no
Mac) — pattern-consistent, device verdict pending. Note: the
temporal-consistency (recipe v4) and AI-isolation ladder (v5,
quality `auto`, per-request `maskShortEdge`) passes landed in the
same tree during this audit; findings below are against the merged
state and the fixes integrate with both.

## Shape being audited

Per take, offline: Vision segmentation sampled 15fps, stabilized
(bidirectional motion-compensated EMA), flow-warped midpoints baked
to 30fps, cached as ONE HEVC grayscale mask video + `index.json`
(commit point, written last) under Application Support
`MVMTStudio/person-masks/<takeId>--<fnv1a64(key)>/`, backup-excluded,
LRU-pruned to 600MB. Key = `takeId|path|size|mtime|recipe`. Runtime
provider serves by take-local source time; preview and export read
the same cache; live Vision is only the interim fallback.

## Findings + fixes landed

### P1 — Eviction during export (known) — FIXED, pin/lease
The export gate waited for mattes, then rendered unprotected: a
concurrent precompute's `sweepCache` (or startup/JS prune) could
evict a gated matte mid-render; the provider's next decode returns
nil and the frame silently falls back to live/unmasked — preview ≠
export by luck, success reported. Three compounding holes:
1. No lease. **Fix:** native refcounted pin by directory name
   (`PersonMaskEngine.pin/unpin`, bridge `pin/unpinPersonMaskCacheNative`);
   export pins every gated take after the gate, unpins in `finally`;
   pin failure stops the export loudly. Prune and invalidate skip
   pinned dirs; unpin re-runs prune so deferred eviction happens.
2. Prune also deleted dirs with a **live provider** (preview matte
   vanishing under the compositor). **Fix:** prune protects
   in-flight ∪ pinned ∪ live-provider dirs; ceiling is soft.
3. JS stale-ready: `ensurePersonMasks` returned the remembered
   manifest without rechecking, so an evicted matte passed the
   gate. **Fix:** always re-verify native status; export gate uses
   `verifyReady` (native prepare verifies mask.mov duration vs
   manifest) at high queue priority.
Also: LRU stamp only happened at provider creation, so an actively
previewed matte looked oldest. Now stamped on status-ready,
prepare-hit, pin, and provider hit (throttled 1/min), and the
provider LRU refreshes on hit instead of evicting the busiest.

### P1 — Recipe key did not cover baked constants (stale matte) — FIXED
`keyPart` was `fps|quality|version|maskShortEdge`. Editing EMA
alphas, temporal thresholds, flow signs, long-edge caps or encode
bitrate without a manual version bump served the old matte forever.
**Fix:** every baked constant is a named `static let` folded into
`keyPart` — editing one changes the directory name and
auto-invalidates. `recipeVersion` remains the manual bump for
shape changes with no constant (algorithm structure, Vision
revision). **Single source:** `PERSON_MASK_RECIPE` in
`src/lib/matteCache.ts`; personMasks defaults, bridge defaults and
prune ceiling read it; Swift mirrors it (`defaultFps/defaultQuality`
are the only native literals, Transitions record defaults/fallback
read them) and the test parses both sides, failing on drift.
What is **not** in the key, correctly: MaskEdgeRefiner/PosterStencil
edge work (choke, feather, despill, light wrap, guided snap) runs
at composite time per frame in preview and export — changing the
refiner needs no invalidation and must not cause one.

### P2 — Partial/corrupt cache reported ready forever — FIXED
`readIndex` checked version + frameCount>0 + mask.mov exists. A
truncated mask.mov (crash, disk pressure, partial restore) passed,
status said ready, every frame decode failed into fallback, and
prepare returned "cached" — sticky corruption. **Fix:**
`readIndex` validates manifest consistency (dims, sample/frame
counts, bakedFps, duration, frameCount ≈ duration×bakedFps,
mask ≥1KB; mirror `isValidMatteIndex`), and prepare additionally
verifies the mask asset's actual duration vs the manifest,
deleting + recomputing on mismatch. Crash-mid-compute was already
safe (index last; temps cleaned on next compute; invalid entries
prune first).

### P2 — Precompute queue was FIFO — FIXED (cheap)
Editor queued required takes in clip order; the visible/selected
take could wait behind minutes of background takes, and the export
gate behind both. **Fix:** JS priority queue (`orderMatteQueue`):
selected take + export gate = high, FIFO within tier, dedupe
boosts a queued job, running job never preempted (cancelling
mid-take wastes more than it saves). Native gate stays FIFO — JS
serializes, so it rarely holds >1 job.

### P2 — Invalidate prefix collision — FIXED
`invalidate(takeId)` matched directory prefix `<id>--`, so deleting
take `x` also deleted take `x--y`'s cache. Now requires the exact
`<id>--<16-hex>` shape; pinned dirs survive.

## Verified correct (no change)

- **Trim/speed/shuffle/repeat never invalidate.** Mask time =
  `sourceStart + (compositionTime − clipStart) × speed`, the same
  expression that picks the video frame (edl.ts → descriptor →
  `PersonMaskEngine.sourceTime`); the cache is whole-take,
  source-time addressed. Slow-mo blends bracketing baked frames;
  fast speed skips. Transition head/extension frames map by the
  same formula. Cost of the design: a 2s trim of a 3min import
  caches 3min of matte (see storage).
- **Source identity:** path+size+mtime in the key — a replaced file
  misses by construction. It is not a content hash: same-size,
  same-mtime replacement (rare, deliberate) would hit stale; and
  the absolute path means an app-container move orphans every
  entry (miss + recompute, orphans pruned as invalid/over-ceiling).
  Acceptable; a content hash of multi-GB takes is not.
- **FNV-1a 64 directory hash:** collision risk negligible at
  take-count scale; takeId prefix keeps dirs human-attributable.
- **One-at-a-time gate + thermal pause + low-power deferral:**
  correct for ANE/GPU contention; progress/cancel wired.

## Storage, measured from code params

Bitrate `clamp(w·h·bakedFps·0.11, 600k, 4M)` (v4 raised 0.055→0.11):

| Take | Stored | Bitrate | Per minute | 30s take |
|---|---|---|---|---|
| 9:16 / 16:9 | 540×960 | 1.71 Mbps | **12.8 MB/min** | 6.4 MB |
| Square | 960×960 | 3.04 Mbps | 22.8 MB/min | 11.4 MB |

600MB ceiling ≈ **47 min** of 9:16 mattes (~26 min square) —
roughly 90+ typical 30s takes. Encoder undershoots on flat mattes,
so real usage is lower. **Temp peak dwarfs the cache:** flow temps
are two uncompressed Int8 records/sample at half res
(270×480×2B ×2 dirs ×15fps ≈ 7.8MB per second of take) — a 60s
9:16 take peaks ~**470MB** of temp files during precompute, plus
zlib mask blobs. On a near-full phone this, not the 600MB ceiling,
is the disk-pressure risk; temps are deleted on finish/cancel but
count toward prune totals while in flight (protected from
eviction, correctly). Recommendation (not landed): quantize flow
temps to half res again or stream pass 2, and/or refuse/defer
precompute when free space < ~10MB×duration-seconds.

## Chroma matte: no cache needed

There is no chroma-key feature today; "despill" is MaskEdgeRefiner
colour decontamination at composite time. A future chroma key is a
deterministic per-frame kernel of (frame, key colour, params) with
no temporal state and no expensive model — cache nothing, key
nothing; params ride the request like the Edge slider, preview ==
export by running the same kernel. Only if temporal smoothing is
added does it become a baked matte needing this cache discipline.

## Remaining / deferred

- Provider in-memory cache key is `takeId|uri|recipe` (no
  size/mtime): replacing a take file at the same URI in-session
  can serve the old provider until LRU/invalidate. Disk key is
  correct; fold size+mtime into providerKey when touching next.
- Whole-take caching for tiny trims (storage table above); a
  used-range cache complicates source-time addressing — defer
  until storage complaints are real.
- Native gate priority (JS queue covers the visible/export cases).
- Device verdict: pin/lease + verify-on-prepare + fingerprint key
  are Swift-uncompiled here; first device build should export a
  masked cut while a second take precomputes, and confirm no
  unmasked frames.
