# Creative wins — small polish, no bloat (2026-12-24)

Three small wins inside the dark-editor language. No new dependencies,
no new screens/controls, nothing visual added except wording a
VoiceOver user hears. Teleprompter / loop-a-section / tap-to-mark
remain excluded and untouched.

## 1. Recent-project quick resume lands where the work left off

**Before:** tapping the Studio hero or any Projects grid cell always
opened Record — even for a project with a finished, exported cut.
**Now:** `src/lib/projectResume.ts` routes an explicitly tapped
project by stage: no song / no takes → Record; takes exist → Editor
(auto-shuffle landing / existing cut, Continue → Export one tap
away). Wired in Studio home hero and the Projects grid. Cold launch
is untouched — it still opens straight into the camera on a fresh
project. Recording more takes is one back-step from the Editor.
Hero and grid-cell accessibility labels now also carry the stage
("Continue X. Ready to export", "X. Exported. Current project"),
reusing ProjectCard's existing stage wording.

## 2. Share sheet: no more doubled file extensions

Per the installed expo-sharing (SDK 58) types, on iOS a passed
`mimeType` **appends** its extension to the shared filename:
`export.mp4` shared as `video/mp4` reached the receiving app as
`export.mp4.mp4`, and a Mix & Master `.m4a` shared as `audio/mp4`
became `song.m4a.mp4`. `shareFile` (`src/lib/media.ts`) now omits
`mimeType` when the file already carries the right extension
(including the `audio/mp4` ↔ `.m4a` alias) and identifies the type
by UTI instead (`public.mpeg-4`, `com.apple.m4a-audio`, …);
`mimeType` is still passed when the extension is missing/mismatched.
Export also passes a dialog title ("Share <project>") for platforms
that show one. Both share call sites (Export, Mix & Master) benefit;
no call-site signature breakage (new options param is optional).

## 3. VoiceOver announcements + the one unlabeled button

Accessibility labels were already thorough (165 `accessibilityLabel`
uses; sliders/switches/chips all labeled). The gaps were silent
state changes: a finished/failed export, a save to Photos, and a
reshuffle changed the screen with nothing spoken. New
`src/lib/announce.ts` (RN `AccessibilityInfo.announceForAccessibility`,
best-effort, never blocks) is wired to: export done, export failed
(with the message), saved to Photos, and reshuffle landed ("New cut
ready. N cuts."). The audit also found exactly one Pressable with no
role/label — Record's "Allow access" permission button — now labeled
"Allow camera and microphone access".

## Deliberately not done: haptics

`expo-haptics` is **not** in `package.json` (checked; also absent
from `node_modules`), and the brief was no new deps. The built-in
fallback, RN `Vibration`, ignores duration on iOS and fires a long
buzz — on Record that would shake the camera and bleed into the
take, and on Reshuffle/Export it would feel like an error buzz, not
a tap. Shipping that would be worse than nothing. If Jaizon wants
real haptics later, it's a one-line dep (`npx expo install
expo-haptics`) plus three call sites (record start/stop, reshuffle,
export done) — his call, since it changes the native build.

Empty states were also checked and left alone: Studio (first video),
Projects (empty library), and all four Export locked/empty states
already have one clear line + one way forward, matching the
max-~5-elements rule. Adding guidance copy there would be bloat.

## Verify

`npx tsc --noEmit`: no errors in any file touched here. At verify
time the only errors were two `TS2454` in `src/lib/asyncGuard.ts`,
a new untracked file from a parallel agent's in-progress work —
left untouched for its owner.
