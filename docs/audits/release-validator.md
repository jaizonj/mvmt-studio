# Release Validator — CI / Expo / Assets (READ-ONLY audit)

Date: 2026-12-24, snapshot ~11:09 UTC. Branch `overhaul` @ `7031129`.
Scope: `.github/workflows/build-unsigned-ipa.yml`, `app.json`, `eas.json`,
`package.json`/`package-lock.json`, `assets/`, native module packaging.
**No code/config was edited; this file is the only write.**

> ⚠️ The working tree was being edited concurrently during this audit
> (asset totals moved 1.64 GB → 596 MB and `.gitignore` gained
> `tests/.build*/` mid-audit). Numbers below are the 11:09 UTC snapshot.
> Re-run the validator (§5) on the frozen tree before cutting a build —
> do not treat any count here as current at build time.

## Verdict: NO-GO until P0s clear

The Expo config itself is sound (all referenced files exist, icon is
correct, plugins match deps, lockfile in sync). The release risk is not
config — it is **commit completeness and gate coverage**: most of the
overhaul is uncommitted, the CI gate runs only 5 of 20 test suites, and
~99 MB of newly-referenced media is untracked. A build dispatched from
what is pushed today would either fail to bundle or silently ship the
old app.

## P0 — blockers

### P0-1. The overhaul is not committed; CI builds only what is pushed
Snapshot: 139 `git status` entries (55 modified, 18 deleted, 66
untracked groups; 211 untracked files, ~99 MB). That includes things
tracked code now depends on:

- **105 of 133 code-referenced assets are untracked** (~99 MB unique
  referenced media total, 0 missing on disk). If the commit misses any,
  CI's `expo export` smoke test fails on unresolved `require()` — good
  that it catches it, but it means a partial `git add` = red build.
- **10 new Swift files untracked** in `modules/mvmt-compositor/ios/`
  (Transitions, TransitionCreative, PersonMaskEngine, MaskEdgeQuality,
  PosterStencil, PosterAnimation, AspectFraming, AdaptivePreviewQuality,
  ChromaKey, CompositeMatch). The podspec globs `**/*.{h,m,swift}`, so
  they compile *iff committed*; if `MvmtCompositorModule.swift`
  (modified, tracked) references their types and they are not in the
  commit, the archive step fails after ~all the macOS minutes are spent.
- **32 of 88 `src/` files untracked**, plus new test files and
  `scripts/`. Same partial-add hazard for Metro bundling.

Fix shape: one deliberate commit (or stacked commits) verified by
`git status` clean + a fresh-clone/`git worktree` bundle check, not by
eyeballing `git add`. The validator in §5 encodes this.

### P0-2. CI gate runs 5 of 20 test suites
`.github/workflows/build-unsigned-ipa.yml` gate step runs
`test:shuffle`, `test:edl`, `test:lyrics`, `test:library`,
`test:mixmaster`, then `tsc --noEmit`, `expo lint`,
`expo export --platform ios`. `package.json` now defines **20**
`test:*` scripts; these 15 never run in CI:

`test:looks`, `test:sync`, `test:robustness`, `test:transition-auto`,
`test:matte-cache`, `test:mask-edge`, `test:mask-temporal`,
`test:poster-stencil`, `test:chroma-key`, `test:framing`,
`test:audioregion`, `test:background-kinds`, `test:transitions`,
`test:preview-compare`, `test:composite-match`

That is precisely the new overhaul surface (transitions, masks, chroma,
framing, backgrounds, sync) shipping ungated. Also
`tests/loop-speed.test.cjs` exists with **no npm script at all**, so it
cannot run anywhere by name. Fix shape: a single `npm test` that runs
every `test:*` (or a loop over them) and CI calls only that — so adding
a suite can never again silently skip the gate. (Not edited here:
read-only.)

## P1 — fix before / at release

1. **Referenced-media weight.** 133 unique referenced assets ≈ **99 MB**
   (backgrounds dominate; `src/lib/backgrounds.ts` alone is ~1,600 lines
   / 97 catalog ids, no duplicate ids). Expect an IPA well over 100 MB
   before the JS bundle and native code. That is sideloadable, but
   install time, the 14-day artifact, and any future TestFlight/App
   Store size review all feel it. Decide per-background: bundle vs.
   download-on-first-use (the Whisper model already sets that precedent).
   At minimum record the IPA size in the build log (§5) so growth is
   visible build-to-build.
2. **Unreferenced media in the tree.** `assets/` = 380 files / 596 MB at
   snapshot vs. ~99 MB referenced. Earlier in the audit it was
   455 files / 1.64 GB including `long/` 60 s clips up to ~39 MB each,
   two `*.mp4.part.mp4` partials, and `batch.log`/`upscale.log` under
   `animated-poster-hq/` — pruning was visibly in progress. Whatever
   survives must be a deliberate keep: anything committed is cloned by
   every CI run forever (git history), even if later deleted. Keep
   source masters outside the repo; commit only what Metro bundles.
   No single file approached GitHub's 100 MB hard limit (max seen
   ~39 MB), so this is bloat/cost, not a push rejection.
3. **Version identity is split three ways.** `app.json` version
   `0.1.0`, `package.json` `1.0.0`, no `ios.buildNumber`, no
   `runtimeVersion`/`updates`. `eas.json` says
   `appVersionSource: "remote"` + `autoIncrement` on
   development/production, but the actual release path is the GitHub
   unsigned-IPA workflow, which never touches EAS versioning — so
   successive sideloads can present the identical version/build to iOS.
   Pick one source of truth and stamp it in CI (e.g. build number =
   run number) so Jaizon can tell builds apart on-device.
4. **`eas.json` submit block is placeholder** (`REPLACE_WITH_…` appleId /
   team / ASC app id). Harmless for the Sideloadly path, a foot-gun if
   anyone runs `eas submit`. Either fill it when a Developer account
   exists or delete the block until then.
5. **No `expo-doctor` in CI, and it is not a devDependency.**
   `npm run doctor` resolves via npx (unpinned, network-fetched). SDK 58
   config/plugin drift is exactly what doctor catches; pin it in
   devDependencies and run it in the gate, or drop the script.
6. **CI hardening gaps** (low risk for a private manual workflow, cheap
   to close): actions pinned by major tag only (`actions/checkout@v4`,
   `setup-node@v4`, `upload-artifact@v4`), no top-level
   `permissions: contents: read`, no `concurrency` guard against two
   simultaneous macOS builds, no CocoaPods cache (prebuild+pods is the
   slow step), workflow is `workflow_dispatch`-only so nothing gates a
   push/PR to `overhaul` before the expensive manual build.
7. **IPA is packaged but never inspected.** The workflow zips `Payload/`
   and uploads; nothing asserts the `.app` exists with the expected
   bundle id (`com.mvmtstudio.app`), version, `Info.plist` permission
   strings, embedded fonts/backgrounds, or a size budget, and no
   checksum is published for the download. A wrong-scheme or empty
   archive would still go green. Add a verify step (§5) before upload.
8. **Dead weight for an iOS-only app.** `platforms: ["ios"]` (correct),
   yet android adaptive icons + `favicon.png` + `splash-icon.png`
   (unused; splash uses `logo-lockup.png`) sit in `assets/`, and
   `@expo/ngrok` + `react-dom` are runtime `dependencies` with no
   imports in `src/` (web `asyncRoutes` is also enabled in `app.json`).
   None breaks the build; all of it is install/audit surface. Move
   ngrok to devDependencies, drop react-dom/web config or justify them.

## P2 — notes / verify at prebuild

- **Privacy manifest:** no `ios.privacyManifests` in `app.json`. Expo
  SDK 58 / RN may generate defaults during prebuild; verify
  `PrivacyInfo.xcprivacy` in the archived app before any store path.
  Not a blocker for sideloading.
- **Permission strings** are present and consistent between
  `ios.infoPlist` and plugin props (camera, mic, photos add/read);
  `ITSAppUsesNonExemptEncryption: false` is set. Photo-library wording
  says "save finished takes" for both read and add — read also covers
  importing videos; minor copy accuracy.
- **Plugins vs deps:** all 10 config plugins are in `dependencies`.
  Native deps without plugin entries (`expo-asset`, `-blur`,
  `-brightness`, `-constants`, `-dev-client`, `-document-picker`,
  `-file-system`, `-haptics`, `-keep-awake`, `-linear-gradient`,
  `-linking`, `-status-bar`) are autolinked modules that need no config
  plugin — expected, not a finding. `expo-dev-client` in a release
  archive is worth a conscious keep/drop.
- **Xcode selection** in CI falls back to the newest `Xcode_26*.app` if
  26.6 is absent — reasonable, and the macos-26/SDK-58 rationale is
  documented in-workflow. Node 22 in CI vs 24 locally: pin local dev to
  22 (`.nvmrc`/`engines`) so "works here" means the same thing.
- **Manifests:** `assets/backgrounds/manifest.json`,
  `animated-poster-hq/manifest.json`, `posters.json` entries all resolve
  to files; `ambient/manifest.json` also carries Pexels source URLs
  (provenance — keep). All JSON in scope parses.
- **Extra Styles removal is clean in JS:** zero `extra-styles`/
  `ExtraStyles` references remain in `src/`; the deleted sample clip and
  test file have no dangling references. (Native `ExtraStyles*.swift`
  files remain in the module by design of the lyric-only re-scope —
  confirm they are still wanted in the binary, since the podspec globs
  every Swift file into the archive.)

## Passed checks

- All 26 file references in `app.json` (icon, splash image, 24 fonts)
  exist on disk.
- `assets/icon.png` is 1024×1024 RGB (no alpha) — App Store-safe.
  Splash `logo-lockup.png` 363×175 RGBA at `imageWidth: 230`.
- 24 bundled fonts ↔ 24 `OFL-*.txt` license files in `assets/fonts/`.
- 133/133 code-referenced assets resolve; no dynamic `require()` of
  assets; background catalog ids unique.
- `package-lock.json` root deps/devDeps exactly match `package.json`
  (`npm ci` in CI will not drift); expo 58.0.23 / RN 0.88.1 /
  react 19.3.0 / expo-router 58.0.30 / TS 6.0.3.
- Workflow YAML parses; 9 steps; gate (tests+tsc+lint+bundle smoke)
  correctly runs *before* prebuild/archive spend; signing-off archive
  matches the Sideloadly distribution model; artifact retention 14 days.
- Podspec: iOS 15.5 floor, Swift 5.9, `ExpoModulesCore` dep,
  `static_framework`, source glob covers new files once committed.
- Metro/babel/tsconfig/eslint configs are the standard Expo shapes;
  worklets plugin last in babel, as Reanimated 4 requires.

## Inconclusive

- `npx tsc --noEmit` did not finish within 240 s locally (load average
  ~28 from concurrent swarm work). That is contention, not evidence of
  a type error — but it also means **typecheck is unverified on this
  tree**. Same for lint and `expo export`: not run, to stay read-only
  (export writes `dist/`). CI runs all three; the first dispatched
  build is the real verdict. Do not pre-claim green.

## §5. Release validator spec (what to automate)

Run in order; any ✗ stops the release. Steps 1–4 are pre-push (local),
5–7 in CI before upload.

1. **Clean tree:** `git status --porcelain` empty; every file matched
   by code `require()`s, `app.json` refs, and the podspec glob is in
   `git ls-files`. (Catches P0-1 mechanically.)
2. **Asset budget:** unique referenced-asset bytes and largest single
   file reported; fail if referenced total grows >10% build-over-build
   without an explicit override; fail on `*.part.*`, `*.log`, zero-byte
   files under `assets/`.
3. **Config sanity:** `app.json`/`eas.json`/`package.json` versions
   agree (or the single source is stamped); no `REPLACE_WITH` strings;
   icon 1024×1024 no-alpha; every plugin in deps; `platforms == ["ios"]`.
4. **Full gate:** every `test:*` script runs (discovered, not listed),
   plus `tsc --noEmit`, `expo lint`, `expo-doctor`, and
   `expo export --platform ios`. (Catches P0-2 permanently.)
5. **Archive verify:** unzip the IPA; assert
   `Payload/MVMTStudio.app/Info.plist` bundle id + version/build,
   permission strings present, `PrivacyInfo.xcprivacy` present, fonts
   and background media embedded, total IPA size within budget.
6. **Stamp & checksum:** build number from CI run number written into
   the app; publish SHA-256 alongside the artifact; log IPA size.
7. **Deliver:** install link as a bare URL on its own line, verified in
   the delivered message (standing rule — markdown link lines have been
   silently dropped before).

## Bottom line

Config: healthy. Assets: referenced set resolves but is heavy (~99 MB)
and mostly uncommitted, with a large unreferenced tail to prune before
it enters git history. CI: right shape, wrong coverage — 15 of 20 suites
and the entire new-feature surface bypass the gate, and the IPA is
never inspected. Commit deliberately, make the gate exhaustive, stamp
a build number, verify the archive — then dispatch.
