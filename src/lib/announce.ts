import { AccessibilityInfo } from 'react-native';

/**
 * VoiceOver announcement for completions that otherwise change the
 * screen silently (export finished/failed/saved, a reshuffle landed).
 * Sighted users see the new state; without this, a VoiceOver user
 * hears nothing after tapping Reshuffle or waiting out a render.
 *
 * Deliberately NOT a haptics substitute, and haptics never replace
 * this announcement — pair them (docs/audits/haptics-map.md).
 * Tactile feedback goes through src/lib/haptics.ts (expo-haptics);
 * React Native's Vibration is still never used: on iOS it ignores
 * duration (a long buzz that would shake the camera / bleed into
 * a take).
 */
export function announce(message: string): void {
  try {
    AccessibilityInfo.announceForAccessibility(message);
  } catch {
    // Announcement is best-effort polish — never block the action.
  }
}
