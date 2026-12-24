import { memo, useEffect, useRef } from 'react';
import { Pressable, StyleSheet } from 'react-native';
import Animated, {
  Easing,
  useAnimatedProps,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Circle } from 'react-native-svg';

import { colors } from '../theme';

interface RecordButtonProps {
  recording: boolean;
  disabled?: boolean;
  onPress: () => void;
  /**
   * Song-part progress while recording, 0..1 — how far through the
   * selected region the take is. Null/undefined (not recording, or no
   * region length known) hides the progress arc. Purely presentational:
   * the caller derives it from the same elapsed/length the recording
   * pill already shows; nothing here feeds back into capture or sync.
   */
  progress?: number | null;
}

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

const RING = 72;
const STROKE = 4;
// Arc sits exactly on the white ring's stroke (centred on its path),
// so the fill reads as the ring itself filling with teal.
const ARC_RADIUS = (RING - STROKE) / 2;
const ARC_CIRCUMFERENCE = 2 * Math.PI * ARC_RADIUS;

/**
 * Capture button, bottom centre — iOS Camera / Snapchat placement.
 * Flat by design (QA correction, ref01): a 72pt white ring (4pt stroke)
 * around a flat teal centre dot (stop square while recording) — teal per
 * Jaizon's art direction (2026-11-08), replacing the classic red.
 * No gradient, no shadow, no bounce: press feedback is opacity only and
 * the dot morphs on a plain timing curve.
 *
 * Motion-1 (2026-12-24): while recording, a teal arc fills the ring
 * clockwise from the top with song-part progress. The caller samples
 * elapsed at 10Hz; the arc interpolates between samples on the UI
 * thread (120ms linear), so the fill moves at display rate without
 * extra JS renders. Haptics: none here — record start/stop thuds
 * (hapticRecordStart/Stop, map §3.2 P0) are fired by the record
 * screen around capture, and a press haptic in this button would
 * double-fire and risk firing inside a take. Reduce Motion: morph + arc are instant (the arc
 * still tracks progress — it is a progress indicator, not decoration —
 * it just stops smoothing between samples).
 */
/** Memoized: bails out of parent ticks when not recording; while
 *  recording the progress prop changes at 10Hz by design (arc). */
export const RecordButton = memo(function RecordButton({ recording, disabled, onPress, progress }: RecordButtonProps) {
  const reducedMotion = useReducedMotion();

  // 0 = record dot (54pt circle), 1 = stop square (32pt, radius 8).
  const morph = useSharedValue(recording ? 1 : 0);
  useEffect(() => {
    morph.value = reducedMotion
      ? recording
        ? 1
        : 0
      : withTiming(recording ? 1 : 0, { duration: 180 });
  }, [recording, morph, reducedMotion]);

  const centreStyle = useAnimatedStyle(() => {
    const size = 54 + (32 - 54) * morph.value;
    return {
      width: size,
      height: size,
      borderRadius: 27 + (8 - 27) * morph.value,
    };
  });

  // Progress arc: 0..1 fill + fade so it never pops in/out at the
  // record start/stop boundary. Resetting to 0 happens while faded
  // out, so the next take's arc starts empty from the top.
  const arcProgress = useSharedValue(0);
  const arcOpacity = useSharedValue(0);
  const lastProgressRef = useRef<number | null>(null);
  const hasProgress = progress !== null && progress !== undefined;
  useEffect(() => {
    if (hasProgress) {
      const clamped = Math.min(1, Math.max(0, progress));
      // A new take restarts near 0 after the last one ended high:
      // snap empty (arc is still faded out) instead of sweeping
      // backwards. Within a take progress only rises, so a big drop
      // can only be a restart.
      if (lastProgressRef.current !== null && clamped < lastProgressRef.current - 0.5) {
        arcProgress.value = 0;
      }
      lastProgressRef.current = clamped;
      arcProgress.value = reducedMotion
        ? clamped
        : withTiming(clamped, { duration: 120, easing: Easing.linear });
      arcOpacity.value = reducedMotion ? 1 : withTiming(1, { duration: 160 });
    } else {
      // Fade out in place; the fill value is kept so the fade reads
      // as the finished arc dissolving, not vanishing.
      arcOpacity.value = reducedMotion ? 0 : withTiming(0, { duration: 160 });
    }
  }, [arcOpacity, arcProgress, hasProgress, progress, reducedMotion]);

  const arcProps = useAnimatedProps(() => ({
    strokeDashoffset: ARC_CIRCUMFERENCE * (1 - arcProgress.value),
    opacity: arcOpacity.value,
  }));

  return (
    <Pressable
      accessibilityLabel={recording ? 'Stop recording' : 'Start recording'}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.ring, disabled && styles.disabled, pressed && styles.pressed]}>
      <Svg width={RING} height={RING} style={styles.arc} pointerEvents="none">
        <AnimatedCircle
          cx={RING / 2}
          cy={RING / 2}
          r={ARC_RADIUS}
          fill="none"
          stroke={colors.accent}
          strokeWidth={STROKE}
          strokeLinecap="round"
          strokeDasharray={ARC_CIRCUMFERENCE}
          animatedProps={arcProps}
          // Start at 12 o'clock, fill clockwise.
          transform={`rotate(-90 ${RING / 2} ${RING / 2})`}
        />
      </Svg>
      <Animated.View style={[styles.centre, centreStyle]} />
    </Pressable>
  );
});

const styles = StyleSheet.create({
  ring: {
    width: RING,
    height: RING,
    borderRadius: RING / 2,
    borderWidth: STROKE,
    borderColor: '#FFFFFF',
    backgroundColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Overlays the ring border exactly (inset by the border width).
  arc: {
    position: 'absolute',
    top: -STROKE,
    left: -STROKE,
  },
  centre: {
    backgroundColor: colors.record,
  },
  pressed: { opacity: 0.85 },
  disabled: { opacity: 0.4 },
});
