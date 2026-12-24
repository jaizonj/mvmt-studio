# HQ Export tiers + hi-res posters

Status key: **Implemented** = in code/assets now (device verdict pending —
Swift cannot compile in this environment; pattern-consistent only).
**Designed** = specified here, deliberately not built, with the reason.

## Export tiers (Standard / HQ / Max)

The tier is the render-pipeline axis, orthogonal to Format
(High/TikTok/Balanced/Small), which keeps owning delivery canvas, frame
rate and base bitrate. Config is single-sourced in
`src/lib/exportTiers.ts` (`EXPORT_TIERS`); the native engine mirrors the
progress weights and supersample clamp. UI: segmented **Render quality**
control on the Export screen above Format, with the tier caption, a
measured-factor size estimate and a render-work factor.

| | Standard | HQ | Max |
|---|---|---|---|
| Passes | 1 (historical) | 2: clean stage → grade/lyrics/watermark burn-in | HQ's 2 |
| Stage canvas | delivery | delivery | delivery × 1.25/axis (1350×2400 @ 9:16) |
| Downscale | — | — | CILanczosScaleTransform in pass 2 |
| Video bitrate | Format rate (High: uncontrolled) | max(Format, 0.25 bppf, floor 16M, cap 50M) | max(Format, 0.35 bppf, floor 24M, cap 80M) |
| Person mask | standard recipe (15fps sample, auto ladder, 540-wide) | standard | **hi-res offline: 30fps sample (baked 60), Vision .accurate, stored 1080-wide** |
| Progress split | 0.8 / 0.2 (historical) | stage 0.55 / pass 2 0.45 | stage 0.45 / pass 2 0.55 |
| Pass-2 failure | delivers stage (historical never-fail) | **export fails visibly** | **export fails visibly** |

Reference rates: 1080×1920@60 → HQ ≈ 31.1 Mbps, Max ≈ 43.5 Mbps.
A target file size still overrides the tier rate (corrective pass
included). Codec stays H.264 (TikTok shape); HEVC tier variant is
Designed, below.

### Implemented

- **Tier config + estimate** (`exportTiers.ts`, unit-tested
  `tests/export-tiers.test.cjs`): bitrate from bits-per-pixel-frame with
  floor/cap, stage canvas (even dims), mask recipe, progress weights.
  Estimate = duration × (video + 192k AAC) / 8 bytes and render work in
  pixel-passes vs Standard (HQ 2.0×, Max ≈ 2.56×). No wall-clock promise:
  thermal state and mask prep move real time, so the UI says "render
  work", never minutes. Standard+High (uncontrolled rate) shows no size
  estimate, as before.
- **Multi-pass stage → grade/lyrics** (`MvmtCompositorModule.render` +
  `buildComposition(deferOverlays:)`): HQ/Max stage renders clean — no
  animation tool even without a custom compositor — and pass 2 (the
  existing reader/writer transcode seat) burns grade (LookVideoCompositor),
  lyrics and watermark (animation tool at the **delivery** canvas) over the
  finished stage file. The repair ladder rebuilds the same clean,
  supersampled stage. Lyrics therefore never ride the stage's animation
  tool on HQ/Max, so the flatten staging dance is skipped there.
- **Max supersample + Lanczos**: stage request canvas ×1.25 (native clamp
  1…1.5, finite-guarded); pass 2 forces the composition path and
  `LookVideoCompositor` applies `CILanczosScaleTransform` to the stage
  frame (aspect mismatch >2% falls back to the layer transform — never a
  stretched frame). Identity grade still Lanczos-downscales.
- **Max hi-res offline mask**: recipe dimension `maskShortEdge` plumbed
  JS → bridge → `PersonMaskEngine.Recipe` → cache key → stored size →
  provider lookup (`Transitions.swift` record field). Max prepares
  {fps 30, quality accurate, maskShortEdge 1080} at the export gate
  (visible "Preparing hi-res person masks…"), pins that recipe for the
  render, and stamps it on the render request's background clips.
  Encode ceiling scales with stored area (4M → 16M at 1080-wide) so the
  matte is not starved. Standard recipe key is byte-identical to before
  (540|960|1280, 4M cap), so existing caches stay valid. JS dedupe is
  recipe-scoped: a Max job never resolves onto the standard job.
- **Progress honesty**: stage/pass-2 weights above; mask prep is a
  labelled gate before the ring starts, not hidden inside it. A
  corrective target-size pass re-reports within pass 2's slice (JS
  monotonic clamp keeps the ring from moving backwards).
- **Result honesty**: `appliedExportTier` / `appliedSupersample` on the
  result; completion card names HQ/Max only when pass 2 succeeded.
  HQ/Max pass-2 failure throws a visible error instead of delivering
  the clean stage under the tier's name.

### Designed (not built)

- **Preview at tier fidelity**: preview keeps the standard matte and
  delivery canvas (Max's hi-res mask/supersample are export-only).
  Previewing Max exactly would mean preparing hi-res mattes on tier
  selection and rendering preview at 1.25× — thermal/battery cost in
  the editor for a difference visible mainly at pixel-peep. Revisit if
  Jaizon wants WYSIWYG Max.
- **Masked-transition-only clips on Max**: clips with no background
  payload keep the standard recipe natively (stamping a background
  object onto them would change what the stage renders). The gate still
  prepares hi-res for every mask-required take, so background clips —
  the hi-res mask's purpose — always read it. Closing this needs a
  clip-level (not background-level) mask-recipe field in the bridge.
- **HEVC Max variant**: ~half the bitrate at equal quality, but TikTok
  re-encodes HEVC uploads more harshly (standing quality direction), so
  H.264 stays the tier codec until a platform-target picker exists.
- **Persisted tier preference**: session-only, like exportQuality today.
  Persist both together when settings persistence lands.
- **Two-pass (VBR) encoding**: AVAssetWriter is single-pass ABR; a true
  analysis pass would need a custom VideoToolbox pipeline. The
  transparency bitrates above are the honest substitute.

## Hi-res posters

### Graphic procedural — true re-render (Implemented)

`scripts/generate-poster-backgrounds.py` draws the 3 graphic posters at
final pixel scale (design space 1080×1920 logical, drawn at S×):

- vertical **2160×3840** (drawn 3240×5760, Lanczos down)
- horizontal **3840×2160** (drawn at full 3840 width, band-cropped at a
  per-poster anchor so hero elements survive)
- deterministic final-resolution detail pass (grain, edge sparkles,
  micro-halftone; counts scale with megapixels, subject zone kept clear)

Files: `assets/backgrounds/posters-graphic/*-hires-detailed-{vertical,horizontal}.jpg`
(~0.6–0.9 MB each) + `hires-manifest.json` (dims/bytes/sha256).
Wired under the **same ids** (`poster-graphic-grunge/-boombox/-dj-party`):
`image` = hires vertical, `imageHorizontal` = hires horizontal.
The 1080×1920 plain + detailed predecessors are archived unreferenced in
`assets/backgrounds/archive/posters-graphic-1080/`.

### Poster-HQ / poster-art — honest ceiling + labeled overscan (Implemented)

Sources are **1080-wide raster** (1080×1920 / 1920×1080). No
higher-resolution master exists in the repo, so no true hi-res version
exists and none is faked: there is no "2160" poster-hq file pretending
to carry detail it does not have.

What exists instead: **1.25× overscan derivatives**
(1350×2400 / 2400×1350, Lanczos) for every wired still — all 64
poster-hq stills and all 36 poster-art `*-detailed` stills — generated
by `scripts/poster-overscan.py` into `poster-hq/overscan-1.25x/` and
`poster-art/overscan-1.25x/`, each with a `manifest.json` stating
source dims, scale, sha256 and "no detail added — drift headroom only".
Wired under the same catalog ids (still entries and animated-loop
animate-off frames); the overscan edge pixels are what poster
drift/parallax/shader motion consumes before the plate edge shows.

Plain poster-hq/art files are **retained as source masters** (the
overscan/detailed derivations regenerate from them); archiving them
would break regeneration. Only the graphic 1080 set — whose source is
code — was archived.

Bundle note: wiring overscan replaces the 1080 stills in the bundle
(net ≈ +18 MB over the previously wired stills; graphic hires adds
≈ 4.8 MB for both orientations). The catalog-wide bundle decision in
`docs/REDESIGN-LEDGER.md` still applies.

### Designed (not built)

- **True hi-res poster-hq/art**: requires regenerating the artwork at
  2160-wide from its original generation pipeline (not in repo) or
  re-authoring procedurally like the graphic set. Upscaling is not a
  substitute and is not shipped as one.
- **Overscan for unwired plain duplicates**: deliberately not generated
  (interpolated pixels for entries nothing ships). The script takes
  explicit paths when an entry gets wired.

## Pre-render staged cache — feasibility

**Verdict: feasible, and the clean stage is the right thing to
cache; the pure logic is Implemented, the native disk cache is
Designed (not built).**

Why it works: HQ/Max pass 1 already produces a self-contained clean
stage file (full stage canvas, `AVAssetExportPresetHighestQuality`,
no grade/lyrics/watermark) and pass 2 is a pure function of
(stage file, grade spans, lyrics, watermark, encode settings).
Today `render()` deletes the stage when pass 2 supersedes it.
Keeping it turns the common re-export loop — tweak look, lyric
style, watermark or target size, export again — into pass 2 only,
skipping the stage's pixel work (HQ stage weight 0.55, Max 0.45 of
the progress bar). A pre-render variant (stage rendered in the
background when the editor settles, before Export is tapped) is the
same cache with an earlier trigger; it needs a thermal/battery
policy decision, so it is not assumed here.

Implemented (`src/lib/stageCache.ts`, tested in
`tests/export-tiers.test.cjs` via `npm run test:export-tiers`):

- **Key**: deterministic hash of the stage request with pass-2-only
  fields excluded (project + per-clip look, lyrics, watermark,
  bitrate/target/codec, tier label). Stage canvas (Max ×1.25) and
  the stamped mask recipe stay in, so HQ/Max and standard/hi-res
  mask stages never collide; any clip/trim/transition/background/
  audio change misses.
- **Size honesty**: the HighestQuality stage bitrate is unpublished,
  so size is a range (0.35–0.8 bits/pixel-frame at stage canvas):
  a 30 s Max stage (1350×2400@60) estimates ≈255–583 MB; HQ
  (1080×1920@60) ≈163–373 MB. Feasibility judges the HIGH end.
- **Policy**: 1.2 GB LRU ceiling, max 2 entries, never cache when
  the high estimate exceeds half the free space (the export itself
  still needs room) or busts the ceiling alone (≳60 s Max stages
  stay uncached — honest no, not a silent eviction storm).

Designed (native half, deliberately not built blind): keep the
stage at `Caches/mvmt-stage-<key>.mp4` instead of deleting it;
validate per-source size+mtime fingerprints before a hit (URIs are
keyed as strings — a take replaced in place must not false-hit);
re-run the audio/duration guards on the cached file exactly as on
a fresh stage; progress on a hit reports pass 2 across the full
bar with a "Using pre-rendered stage" label (never a fake stage
pass); prune by the LRU plan above; a Settings "Clear stage cache"
beside Clear mask cache. Reason not built: Swift cannot compile or
device-test in this environment, and a stale-stage bug would
silently deliver the wrong cut — the failure mode this design must
prove out on device first.
