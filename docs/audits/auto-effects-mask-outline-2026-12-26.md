# Auto Effects + Mask Outline — contract (2026-12-26)
Jaizon: Auto Effects tab vibe presets (transition combos every cut + shuffle pace/mode, affect other tabs); mask outline effects WITHOUT background replacement as main mask value (background de-emphasized); per-cut effects.

## Contract (all agents)
- New PersonRenderMode ids: hearts, chalk-outline, freeze-ghost, scribble, doodle, rgb-outline, dotted-contour, flame-outline, electric-outline, sparkle-trail, outline-pulse, silhouette-flash. Existing neon-outline/sticker/halftone/echo-clone/rgb-split also outline-capable.
- EdlSegment.maskEffect?: PersonRenderConfig | null (absent=inherit take, null=explicit none this cut, config=this cut effect). EdlSegment.outlineOnly?: boolean (true=original room plate, background untouched).
- Request: maskEffect config or outlineOnly => background payload kind 'blurred', blurAmount 0, dimAmount 0 (exact original plate; native radius 0 at blur 0), render = cut effect or take effect. maskEnabled false still suppresses all. Preview=export same builder.
- src/lib/autoEffects.ts: AUTO_EFFECT_PRESETS (smooth,hype,glitch,dreamy,raw,poster-pop + more), applyAutoEffectPreset(segments, presetId, opts{preserveOverrides}) deterministic -> {segments, shuffleFrequency, lookId?, rhythmModeId?}. Transitions on every cut except first, varied combo pattern, durations; some presets assign per-cut outline maskEffects pattern; locked/override cuts (transitionIn.locked? or opts.preserveOverrides with existing maskEffect) respected. Undo via editor history (existing commit path).
- Editor tabs: shuffle, modes, look, lyrics, frame, mask, auto (label 'Auto'). 7 flex tabs visible. Auto panel: preset cards, apply, undo hint, what it changes. Mask panel: Outline effects FIRST (per-cut + all cuts), background replacement collapsed/smaller below.
- Never call isolation "AI" in UI. Preserve sync/shuffle timing. Preview rebuild loading existing path must trigger (request key changes).
## Waves
1 core JS (posterStencil/edl/backgrounds/persistence/autoEffects/tests) | 2 native Swift modes | 3 UI (AutoEffectsPanel/editor/MaskPanel) | 4 critic+QA+CI
