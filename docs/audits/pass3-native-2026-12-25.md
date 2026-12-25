# Pass-3 native critic fixes — 2026-12-25

Scope: `modules/mvmt-compositor/**` only. No commit. All items
**UNVERIFIED** — no Swift compiler on this host (Linux), no device
test; verification is code inspection + `tsc --noEmit` (only
pre-existing errors in other WIP files: `record.tsx`,
`AudioRegionPicker.tsx`; none in the compositor TS).

## 1. Preview span registry global clobber (Editor vs Export)

`MvmtPreviewSpanStore.install` replaced the whole registry on every
preview build, so whichever screen built last (Editor or Export)
wiped the other screen's still-live preview spans; its next
stripped instruction missed the registry and hard-cut.

Fix (`MvmtCompositorModule.swift`):

- Installs merge as one **generation per preview identity**.
  `PreviewStore.create` now mints the previewId *before*
  `buildComposition(..., previewIdentity:)` and threads it to
  `install(identity:)`; a rebuild replaces only its own generation,
  `releasePreview` drops only its own (idempotent, even if the
  entry was already gone), and a create that throws after install
  removes its generation. Anonymous installs (no identity) merge
  under a fresh identity instead of replacing anyone.
- Lookup searches generations newest-first. Residual ambiguity is
  inherent: a stripped instruction carries no preview identity, so
  two live previews whose spans key identically (same
  timing/tracks/transforms/render size, different descriptor)
  cannot be told apart — newest wins (the preview most recently
  built, i.e. on screen), and `shadowedHits` counts exactly that
  case instead of it being silent.
- Bounded: max 6 generations / 1024 spans, oldest evicted whole
  (never the just-installed one), so unreleased rebuilds cannot
  grow the registry for the whole session.
- Lookup cost: key is now a flat `[Int]` vector (hashable) instead
  of an interpolated `String` built per lookup — lookups happen
  twice per registry-consulting frame (look compositor routing +
  transition renderer). One lock acquisition for search + counters
  (was lock/unlock/lock with an empty pre-check).
- Diagnostics: `fallbackHits` was written under the lock but had no
  reader. Counters (hits, misses — only counted when a generation
  existed, shadowed hits, installs, live generations/spans,
  evictions) are exposed thread-safely via
  `MvmtPreviewSpanStore.diagnostics()`, merged into
  `getPreviewQualityDiagnostics` JSON, and parsed into
  `PreviewQualityDiagnostics` in `src/index.ts` (zero-defaulted for
  older builds). Hits > 0 proves stripped copies occur and are
  recovered; misses size residual hard-cut risk.

## 2. MaskVideoWriter append nil-base-address unlock leak

`PersonMaskEngine.swift`: the combined guard
`lock == success, let base = getBaseAddress else { return false }`
returned without unlocking when the lock succeeded but the base
address was nil — a leaked lock count on a pooled pixel buffer.
Lock and base-address checks are now separate; every exit after a
successful lock unlocks (nil base, bad geometry, normal path). The
dead `if true {}` wrapper is gone. Other `LockBaseAddress` sites
in the module already `defer` their unlock (checked).

## 3. Negative-cache stale windows

`providerMisses` (1 s TTL) could keep `provider()` returning nil
after a mask was ready:

- **takeId-form mismatch**: misses are keyed `takeId|takeUri|recipe`
  but invalidation cleared by takeId prefix, so a miss recorded
  under a different (e.g. empty) takeId survived preparation
  completing under another. Clearing is now whole-cache (≤ ~65
  entries; cost is one disk recheck per still-missing take).
- **Record-after-clear race**: `provider()` decides a miss outside
  the lock, so it could record the miss *after* completion cleared
  the cache, resurrecting the stale window.
  `providerMissGeneration` bumps on every clear; a miss is recorded
  only if the generation it was decided under is still current.
- **Prepare success exits that never cleared**: the early
  "cached" return and the waited-on-job "cached" return now call
  `clearProviderMisses()`, as does the "done" return (belt over
  `compute()`'s `invalidateProviders`, which also clears whole
  now). Next `provider()` call rechecks disk immediately instead
  of waiting out the TTL.

## Unverified / residual

- Swift not compiled here; needs the cloud-Mac CI build.
- Device: Editor preview with a transition → open Export preview →
  back to Editor: transition must still render in preview (and
  vice versa). `spanFallbackHits/Misses/ShadowedHits` in preview
  diagnostics say whether the registry path is even being taken.
- Identical-key spans across two live previews remain newest-wins
  by construction (see §1); shadowed counter is the tell.
