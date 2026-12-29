# Perf pass ledger 2026-12-28
Mission: Jaizon iPhone 17 Pro Max app slow/laggy; optimize, utilize powerful phone. No feature removal, no shuffle/sync changes, preview=export, bans: AVPlayer preroll, AVVideoExpectedSourceFrameRateKey writer, EDL CI twin.
Base: overhaul 29d883d clean.
Wave1 audits (read-only): RN rerenders/timers; preview rebuild; native compositor frame cost; mask prep; startup/assets/cache; export.
Wave2 implement disjoint files. Wave3 critic/tests. CI green exact commit, IPA artifact.
Wave1 audits done (7). Wave2 implemented (5 agents, disjoint). Critics JS+Swift: P1s fixed (region guard lag, previewQuality generation, decode cap removed parity, audio passthrough demoted sync, verify retry/thresholds, flow-skip threshold tightened). Typecheck/lint 0 errors, tests: editor-panel fixed pin, export-tiers auto.
Mask verdict: already native Vision instance-mask iOS17+ ANE-scheduled; plumbing optimized, no better native API; foreground-instance rejected person-only.
