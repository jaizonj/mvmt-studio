# Independent re-score — perf/stability + whole-tree verification (2026-12-24)

Scorer: independent QA (did not implement the scored work). Report only;
nothing fixed. Tree: branch `overhaul`, HEAD `1c09cda`, dirty throughout
(87 porcelain entries at 14:53 UTC poll, 95 by 15:00 UTC — mostly asset
`.mp4`s; a beat/bundled-files agent was active: `src/lib/backgrounds.ts`
modified 14:55 UTC mid-run, `src/app/project/editor.tsx` +
`src/components/BackgroundPanel.tsx` dirty by 15:00 UTC). All results below
bind to the 14:53–15:00 UTC snapshot; per SCOREBOARD §4.7 they go stale on
the next edit to those files. No device, no CI run verified this round.

## Command log (exact)

| Command | Outcome |
|---|---|
| `npm test` (all 24 `test:*` scripts) | **exit 0 — 432 pass / 0 fail**, first pass, no transients (197s) |
| `npx tsc --noEmit` | **exit 0, clean** (32s) |
| `npm run lint` (`expo lint`) | **exit 0 — 0 errors, 4 warnings** (34s) |
| `CI=1 npx expo export --platform ios` | **exit 0** (93s) — 268 files, **337 MB** total, 332 MB assets, JS bundle 5.3 MB Hermes |

Prior round (`score-perf-stability.md`, mid-swarm): 14 suites, 315/0 with
2 transient failures; final-tree tsc + lint timed out = UNVERIFIED; no
export attempted. All three gaps are now closed with evidence.

Per-suite (pass/fail): shuffle 11/0 · edl 64/0 · lyrics 65/0 · library 4/0 ·
looks 17/0 · mixmaster 46/0 · sync 8/0 · robustness 9/0 ·
transition-auto 18/0 (was 14) · mask-edge 14/0 (was 6) · matte-cache 11/0
(new) · mask-temporal 10/0 (new) · poster-stencil 24/0 (was 19; masking
audit's red 22/23 bridge contract is now green) · chroma-key 11/0 (new) ·
framing 11/0 · audioregion 15/0 · background-kinds 9/0 (new) ·
transitions 31/0 · keyframes 18/0 (new) · preview-compare 6/0 (new) ·
isolation-qa 5/0 (new) · composite-match 7/0 (new) · loop-speed 9/0 (new) ·
export-tiers 9/0 (new). Node DEP0190 shell-args deprecation warning from
the `test` runner script itself (package.json) — cosmetic, P2.

Lint warnings (all P2): `src/app/project/export.tsx:592` unnecessary dep
`bundledBackgroundAssetsVersion` (bundled-files agent's area);
`src/lib/backgrounds.ts:60` import/first (file being edited mid-run — may
already be fixed by that agent); `src/lib/whisper.ts:64` unused
`assertAvailable`; `src/store/StudioContext.tsx:1397` exhaustive-deps
missing `setFrameRate`/`setResolution`.

## Greps

- **Old graphite/acid-lime palette:** theme is black `#000000` + teal
  `#00C2D1` (`src/theme.ts:19,36`). Word hits are comments only
  (`src/theme.ts:14`, `ProjectCard.tsx:49`, `TimelineStrip.tsx:673`,
  `record.tsx:2416`). Old hexes survive only as content colours (lyric
  swatches `src/lib/lyrics.ts:59`, `LyricsPanel.tsx:131,140,142`;
  poster-stencil palettes `src/lib/posterStencil.ts:298–393`; lyric-effect
  default `MvmtCompositorModule.swift:936`) — legitimate. One remnant:
  **splash `backgroundColor: "#101114"` at `app.json:38`** vs theme base
  `#000000` — splash-to-app shade step (P2).
- **ExtraStyles remnants: prior P1 CLOSED.** No `ExtraStyles*.swift` files
  (total Swift now 21,381 lines vs 28,346 lines of Extra Styles alone
  before); no `extraStyleSceneHandle`/bridge symbols. Remaining hits are
  removal/migration comments (`src/lib/lyrics.ts:787`,
  `src/store/StudioContext.tsx:98`, salvaged lyric-rendering comments in
  `MvmtCompositorModule.swift:818,1454,3626–4249`,
  `PersonMaskEngine.swift:83`) plus the correct legacy-strip
  `src/store/StudioContext.tsx:106`.
- **AVPlayer preroll ban: held.** Zero `preroll(atRate:)` /
  `prerollAtRate` / `cancelPendingPrerolls` call sites; comments only,
  incl. explicit "Deliberately NO preroll(atRate:) anywhere"
  (`MvmtCompositorModule.swift:9224`). "Pre-roll" in
  `src/lib/transitions.ts:210,964` is transition footage, not AVPlayer.
- **`AVVideoExpectedSourceFrameRateKey`: held.** Comments only
  (`MvmtCompositorModule.swift:7017,9717`), no use.
- **cartoon/hyperreal in `src`: zero hits.** (F13 contradiction resolves
  to "absent" at this snapshot; any stored `cartoon-*` id still needs the
  sanitizer path, not re-checked here.)
- **Unmeasured fps claims:** UI strings are config/readout, not claims —
  capture labels `src/app/(tabs)/settings.tsx:41–43`, actual
  `request.frameRate` readout `src/app/project/export.tsx:1404`. Docs
  frame 60fps as target/request with device verdict pending
  (`docs/REDESIGN-LEDGER.md:105–156`, `docs/TRANSITION-ENGINE.md:582` is a
  test criterion). Closest to a claim: `docs/REDESIGN-LEDGER.md:147`
  "the cap is what makes sustained 60fps realtime compositing realistic" —
  hedged ("realistic") and followed by an explicit on-device-verdict
  requirement; P2 wording at most. **No measured device fps/memory/
  thermals exist anywhere — that absence, not any claim, is the issue.**

## Defects

- **P0: none found.**
- **P1-1 — Bundle payload 337 MB.** `expo export` ships 332 MB of assets
  (largest single file 9.1 MB; both orientations of poster/ambient loops).
  Critic-pass estimated ~54 MB bundled at 11:21 UTC; wiring all posters
  multiplied it ~6×. Install size / sideload time / storage on Jaizon's
  phone, and every asset is paid whether used or not. Directed content,
  but the delivery cost is real; `scripts/optimize-bundle-round2.py`
  (untracked, other agent) suggests mitigation is in flight — re-measure
  after it lands. Evidence: export log above.
- **P1-2 — No device/CI evidence tier.** Swift compile for HEAD `1c09cda`
  not verified here (commit message references a prior CI run; not
  checked), preview fps/thermals/memory unmeasured. Per SCOREBOARD §2
  this caps native-path Stability at 8.9 and blocks PASS regardless of
  numbers. Missing artefacts: green CI build id for this tree + Jaizon
  device pass (preview smoothness 60fps take + Look on 4K, export,
  masking).
- **P2:** 4 lint warnings (above); splash `#101114` (`app.json:38`);
  DEP0190 warning in `npm test` runner; ledger:147 fps wording; assets
  522 MB on disk / 372 tracked with 82 modified — commit hygiene risk
  while the seamfix agent rewrites them.
- **In-flight caveat:** failures in beat/bundled files would be noted
  here — there were none; the only bundled-area findings are the two lint
  warnings (`export.tsx:592`, `backgrounds.ts:60`) in files under active
  edit.

## Score (‡ axes as prior round: Correctness / Code / Perf / Stability)

Prior: 9.0 / 8.6 / 8.6 / 9.0 ≈ **8.8**, 0 P0 / 1 P1 (Extra FX native).

**Re-score: 9.2 / 8.9 / 8.7 / 9.1 ≈ 9.0 ‡ — ITERATE / device UNVERIFIED**
(board-valid Perf 8.7, Stability capped 8.9 per §2; Fidelity/Visual not
scored in this pass). Delta drivers, each with new evidence: Extra Styles
native deletion closes the sole prior P1 (grep + file listing); tests
315→432 across 14→24 suites, zero transients; tsc and lint move from
UNVERIFIED-timeout to clean/exit-0; `expo export` proves the JS+asset
graph bundles for iOS. Perf rises only +0.1 because the 337 MB payload
(P1-1) offsets the deletion win. The ≈9.0 headline does **not** PASS:
open P1s and missing device/CI tier fail the §1 bar outright.
