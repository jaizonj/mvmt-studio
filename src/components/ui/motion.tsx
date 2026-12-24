import { Pressable } from 'react-native';
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';

/**
 * Shared motion system (2026-12-24) — the one place press / sheet / tab
 * springs are defined, so every surface moves the same way.
 *
 * - Press: opacity 0.7 + scale 0.97 on a snappy spring (ζ≈0.65, a hint of
 *   overshoot on release — native iOS button feel).
 * - Sheet: softer spring (ζ≈0.85), settles without bouncing the content.
 * - Tab underline / selection: in between (ζ≈0.7).
 *
 * Reduce Motion: every spring carries ReduceMotion.System, and the press
 * hook additionally drops the scale entirely (opacity only, instant) when
 * the system setting is on. No component should hand-roll its own values —
 * import from here. Screens with inline Pressables (editor Reshuffle, tab
 * row, chips) adopt this via usePressFeedback + AnimatedPressable.
 */
export const PRESS_SPRING = {
  damping: 20,
  stiffness: 340,
  mass: 0.7,
  reduceMotion: ReduceMotion.System,
} as const;

export const SHEET_SPRING = {
  damping: 26,
  stiffness: 260,
  mass: 0.9,
  reduceMotion: ReduceMotion.System,
} as const;

export const TAB_SPRING = {
  damping: 22,
  stiffness: 300,
  mass: 0.8,
  reduceMotion: ReduceMotion.System,
} as const;

/**
 * Calm spring (Motion-3, 2026-12-24): ζ≈0.84, settles without
 * overshoot — for drag/press affordances that should feel magnetic
 * rather than bouncy (waveform handle snap pulse, slider bubble,
 * project thumbnail expand).
 */
export const CALM_SPRING = {
  damping: 26,
  stiffness: 240,
  mass: 1,
  reduceMotion: ReduceMotion.System,
} as const;

/** Pressable that accepts Reanimated animated styles, layout unchanged. */
export const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

interface PressFeedbackOptions {
  /** Scale while pressed. Default 0.97 (primary buttons / chips). */
  pressedScale?: number;
  /** Opacity while pressed. Default 0.7. */
  pressedOpacity?: number;
  /** Opacity at rest — pass the disabled opacity so it is not overridden. */
  restOpacity?: number;
  disabled?: boolean;
}

/**
 * Spring press feedback for any Pressable:
 *
 *   const press = usePressFeedback({ disabled });
 *   <AnimatedPressable style={[styles.button, press.style]}
 *     onPressIn={press.onPressIn} onPressOut={press.onPressOut} … />
 *
 * The animated style must come last so scale/opacity win over static styles.
 */
export function usePressFeedback({
  pressedScale = 0.97,
  pressedOpacity = 0.7,
  restOpacity = 1,
  disabled = false,
}: PressFeedbackOptions = {}) {
  const reducedMotion = useReducedMotion();
  const progress = useSharedValue(0);

  const style = useAnimatedStyle(() => ({
    opacity: restOpacity + (pressedOpacity - restOpacity) * progress.value,
    transform: [
      { scale: reducedMotion ? 1 : 1 + (pressedScale - 1) * progress.value },
    ],
  }));

  const onPressIn = () => {
    if (disabled) return;
    progress.value = reducedMotion ? 1 : withSpring(1, PRESS_SPRING);
  };
  const onPressOut = () => {
    if (disabled) return;
    progress.value = reducedMotion ? 0 : withSpring(0, PRESS_SPRING);
  };

  return { style, onPressIn, onPressOut, reducedMotion };
}
