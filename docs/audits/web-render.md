# Web render QA — feasibility attempt

Date: 2026-12-24 (UTC attempt, ~08:44)
Verdict: **Not feasible as-is. No web bundle was produced.** A UI-shell-only
screenshot loop is *plausible* after two deliberate config/dependency changes
(below), but that path is unproven — it was not attempted here because it
means editing `app.json` + installing packages in a repo whose product
decision is iOS-only (`platforms: ["ios"]`), mid-redesign with many
uncommitted changes from parallel work. That needs an explicit go-ahead.

## What was run

Bounded, non-interactive, output redirected to `/tmp` so the pre-existing
(gitignored) `dist/` from 2026-11-13 was not overwritten:

```sh
cd ~/workspace/mvmt-studio
rm -rf /tmp/mvmt-web-export
CI=1 timeout 180 npx expo export --platform web --output-dir /tmp/mvmt-web-export
```

Result: exit 1 in ~13 s, before any bundling. `/tmp/mvmt-web-export` was
created empty and removed afterwards. Nothing in the repo was modified by
the attempt (no install prompt was accepted; `CI=1` prevents prompts).

Exact error:

```
CommandError: Skipping web setup: "web" is not included in the project app.json "platforms" array.
```

Environment: node v24.22.1, npm/npx 10.9.4, expo ~58.0.23,
react-native 0.88.1, react/react-dom 19.3.0.

## Root causes, in the order they would bite

1. **`app.json` → `expo.platforms` is `["ios"]` only** (line 29–31).
   This is the immediate, fatal blocker above. It matches the standing
   iOS-only product decision, so it should not be flipped casually.
2. **Web runtime deps are not installed.** `react-dom` 19.3.0 is in
   `package.json`, but `react-native-web` and `@expo/metro-runtime` are
   absent from both `package.json` and `node_modules` (they appear in
   `package-lock.json` only as optional peer ranges). Even with
   `platforms` fixed, Metro web bundling would fail/prompt until these
   are installed at SDK-58-compatible versions.
3. **Native-only functionality would be absent/degraded on web**
   (expected, but bounds what screenshots could prove):
   - Local modules `modules/mvmt-compositor` and `modules/mvmt-whisper`
     are iOS Swift. Good news: both load via
     `requireOptionalNativeModule`, and the native preview/capture views
     are behind availability checks + try/catch
     (`src/components/NativePreview.tsx`, compositor `index.ts`), so
     *importing* them should not crash a web bundle. But native preview,
     capture, export render, sync measurement, and Whisper lyrics would
     all be unavailable — editor/export screens would show their
     unavailable/empty states, not real media.
   - `expo-file-system` (`Paths.document`, `Directory`, `File`) backs
     project persistence (`src/lib/persistence.ts`), media copies, and
     Mix & Master export. Persistence is failure-tolerant (try/catch →
     in-memory), so the shell should still boot, but projects/takes
     would not persist or load real files the way they do on iOS.
   - `expo-camera`, `expo-audio`, `expo-video`, `expo-brightness`,
     `expo-media-library`, `expo-sharing`, `expo-document-picker`,
     `expo-image-picker` are imported across the app; their web
     behaviour (permissions prompts, stubs, partial support) is
     **unverified** — any of them could still break a route at runtime
     even if bundling succeeds. Same for
     `@react-native-community/slider`, `react-native-gesture-handler`,
     and `react-native-reanimated` on web in this exact version set.

## Feasibility assessment

- **Static UI-shell screenshots** (tabs: Studio `/`, Projects
  `/projects`, Settings `/settings`, empty states, typography/spacing/
  colour checks at phone viewport): plausible, worth one bounded try
  *if* web QA is approved. The guarded native imports and
  failure-tolerant persistence are the main reasons for optimism.
- **Record / editor preview / export fidelity**: not feasible on web.
  Those depend on the Swift compositor; a web render can never validate
  preview==export parity, sync, or capture. Device testing remains the
  only verdict there.
- **Cost/risk of enabling**: `app.json` platforms change + two new deps
  (`package.json`/`package-lock.json` churn). Safest shape is a
  throwaway git worktree/branch for QA so the iOS-only config on the
  main tree is never touched; or, if kept, an explicit decision that
  web exists for QA only and is not a product surface.

## Exact commands for the screenshot loop (once approved)

Run in a disposable worktree so the main tree stays iOS-only:

```sh
cd ~/workspace/mvmt-studio
git worktree add /tmp/mvmt-web-qa HEAD   # note: HEAD excludes uncommitted redesign work;
                                         # to QA current work, copy/commit it first
cd /tmp/mvmt-web-qa
npx expo install react-native-web @expo/metro-runtime   # SDK-aligned versions
# edit app.json: "platforms": ["ios", "web"]
# (optional, verify against SDK 58 docs: "web": { "bundler": "metro", "output": "static" })
CI=1 timeout 300 npx expo export --platform web --output-dir /tmp/mvmt-web-export
ls -la /tmp/mvmt-web-export && find /tmp/mvmt-web-export -maxdepth 2 -name '*.html'
```

Serve (no `serve`/Playwright/Chromium binary is installed in this VM's
PATH; python3 is):

```sh
python3 -m http.server 8081 --directory /tmp/mvmt-web-export
# caveat: python http.server has no SPA fallback — direct hits on
# /projects etc. 404 unless the export emitted per-route HTML.
# For SPA fallback instead: npx --yes serve -s /tmp/mvmt-web-export -l 8081
# (downloads the `serve` package on first use)
```

Screenshot: use the live-browser agent (not available to this subagent)
against `http://localhost:8081/`, phone viewport (e.g. 393×852), routes
`/`, `/projects`, `/settings`. Project routes (`/project/record`,
`/project/editor`, `/project/export`, `/project/mix-master`) need seeded
project state that web persistence likely cannot provide — expect
redirects/empty states and treat anything else as a finding. Check the
browser console on each route; a blank page with a module-resolution or
`Paths.document` error is the most likely failure mode and should be
recorded verbatim rather than worked around silently.

Cleanup afterwards:

```sh
rm -rf /tmp/mvmt-web-export
cd ~/workspace/mvmt-studio && git worktree remove --force /tmp/mvmt-web-qa
```

Note: default export output `dist/` and `web-build/` are both gitignored
(verified with `git check-ignore`), so even an in-tree export would not
pollute git status — the `/tmp` output dir was used only to avoid
clobbering the existing `dist/`.
