import { useEffect, type ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, {
  Easing,
  ReduceMotion,
  cancelAnimation,
  useAnimatedProps,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Circle } from 'react-native-svg';

import { colors } from '../../theme';
import { TAB_SPRING } from './motion';

/**
 * Music-native motion (2026-12-24, Motion-brainstorm) — three calm,
 * transform/opacity-only animations that speak the product's own
 * language (cuts, beats, the sung line) instead of generic UI
 * motion. All run on the UI thread via Reanimated (already a
 * dependency; no new libs), animate transform/opacity only, and
 * honour Reduce Motion by landing instantly on the final state —
 * the information (new cut, beats left, current line) is never
 * carried by the motion alone.
 *
 * Deliberately NOT here (see ledger Motion-brainstorm): beat-grid
 * pulse (the grid is an assumed 120 BPM, not detected — pulsing to
 * it would lie about the song), export waveform fill (Motion-3's
 * progress ring landed in parallel; two progress indicators would
 * bloat the action band), lyric rise in the burned-in overlay
 * (JS-only motion would break preview == export parity),
 * waveform→timeline morph and take-card fan (shared-element /
 * occlusion cost, fights the calm dark-editor direction).
 */

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

/* ------------------------------------------------------------------ */
/* 1. Shuffle settle — cuts land like a slot machine, calmed down.     */
/* ------------------------------------------------------------------ */

/**
 * Wraps one timeline segment. When `settleKey` changes (the editor
 * bumps it exactly when a new cut lands — shuffle, single-take
 * passthrough, loop mode; the same key that pulses the preview),
 * segments re-deal left-to-right (Motion-2, upgrading the original
 * 7pt/26ms settle): each flips up (rotateX) and slides down into
 * place on a beat-ish 40ms stagger (capped at 14 so a rapid cut
 * still finishes dealing inside a second), fading in — the new
 * arrangement is dealt like cards instead of teleporting. Purely
 * presentational: cut widths, order, timing and sync are
 * untouched, and trim/scrub never retrigger it (the key does not
 * change for those). Mounting with a non-zero key also deals, so
 * the auto-shuffled first cut and entering Edit read as the same
 * entrance.
 */
export function ShuffleSettle({
  index,
  settleKey,
  style,
  children,
}: {
  index: number;
  settleKey: number;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const reducedMotion = useReducedMotion();
  const progress = useSharedValue(1);

  useEffect(() => {
    if (settleKey <= 0 || reducedMotion) {
      progress.value = 1;
      return;
    }
    progress.value = 0;
    progress.value = withDelay(Math.min(index, 14) * 40, withSpring(1, TAB_SPRING));
    return () => cancelAnimation(progress);
  }, [index, progress, reducedMotion, settleKey]);

  const settleStyle = useAnimatedStyle(() => {
    const p = progress.value;
    return {
      opacity: Math.min(p, 1),
      transform: [
        { perspective: 600 },
        { translateY: (1 - p) * -14 },
        { rotateX: `${(1 - p) * -55}deg` },
        { scale: 0.96 + 0.04 * p },
      ],
    };
  });

  return <Animated.View style={[style, settleStyle]}>{children}</Animated.View>;
}

/* ------------------------------------------------------------------ */
/* 2. Count-in metronome ring — the beats you hear, drawn.             */
/* ------------------------------------------------------------------ */

const RING_SIZE = 148;
const RING_STROKE = 3;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/**
 * Ring around the count-in number. The teal arc drains linearly
 * across each beat (the count-in clicks at 120 BPM, so `beatMs`
 * is 500) and empties exactly as recording starts; the ring gives
 * a small 2% pulse on each click so the beat is visible in
 * peripheral vision while looking at the lens, not the number.
 * Reduce Motion: no pulse, arc steps discretely per beat.
 */
export function CountInRing({
  beat,
  totalBeats,
  beatMs = 500,
  children,
}: {
  /** Beats remaining, counting down to 1. */
  beat: number;
  totalBeats: number;
  beatMs?: number;
  children: ReactNode;
}) {
  const reducedMotion = useReducedMotion();
  const arc = useSharedValue(1);
  const pulse = useSharedValue(1);

  useEffect(() => {
    const total = Math.max(1, totalBeats);
    if (reducedMotion) {
      arc.value = Math.min(1, Math.max(0, beat / total));
      pulse.value = 1;
      return;
    }
    // Sweep from this beat's fraction to the next over one beat
    // interval, so the arc reaches 0 on the downbeat that starts
    // the take. On mount arc is 1 = total/total, the first beat.
    arc.value = withTiming(Math.max(0, (beat - 1) / total), {
      duration: beatMs,
      easing: Easing.linear,
      reduceMotion: ReduceMotion.System,
    });
    pulse.value = 1.02;
    pulse.value = withTiming(1, {
      duration: 220,
      easing: Easing.out(Easing.cubic),
      reduceMotion: ReduceMotion.System,
    });
  }, [arc, beat, beatMs, pulse, reducedMotion, totalBeats]);

  const arcProps = useAnimatedProps(() => ({
    strokeDashoffset: RING_CIRCUMFERENCE * (1 - arc.value),
  }));
  const pulseStyle = useAnimatedStyle(() => ({
    transform: [{ scale: pulse.value }],
  }));

  return (
    <View style={styles.ringWrap}>
      <Animated.View style={pulseStyle} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Svg width={RING_SIZE} height={RING_SIZE}>
          <Circle
            cx={RING_SIZE / 2}
            cy={RING_SIZE / 2}
            r={RING_RADIUS}
            fill="none"
            stroke="rgba(255,255,255,0.18)"
            strokeWidth={RING_STROKE}
          />
          <AnimatedCircle
            cx={RING_SIZE / 2}
            cy={RING_SIZE / 2}
            r={RING_RADIUS}
            fill="none"
            stroke={colors.accent}
            strokeWidth={RING_STROKE}
            strokeLinecap="round"
            strokeDasharray={RING_CIRCUMFERENCE}
            animatedProps={arcProps}
            transform={`rotate(-90 ${RING_SIZE / 2} ${RING_SIZE / 2})`}
          />
        </Svg>
      </Animated.View>
      <View style={styles.ringCentre} pointerEvents="none">
        {children}
      </View>
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* 3. Lyric line rise — the sung line lifts in the panel.              */
/* ------------------------------------------------------------------ */

/**
 * Wraps one lyric line row in the Lines panel. When playback reaches
 * the line it rises 3pt (and settles back as the next line takes
 * over), so the eye can follow the vocal down the list without
 * reading timestamps. Panel-only by design: the burned-in overlay
 * is untouched, so preview == export parity cannot drift. The
 * caller suppresses the rise on the selected/being-edited row so
 * text never moves under the finger. Reduce Motion: no offset;
 * the existing now-dot + teal timing still mark the line.
 */
export function CurrentLineRise({
  active,
  style,
  children,
}: {
  active: boolean;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const reducedMotion = useReducedMotion();
  const lift = useSharedValue(0);

  useEffect(() => {
    lift.value =
      reducedMotion
        ? 0
        : withTiming(active ? 1 : 0, {
            duration: 240,
            easing: Easing.out(Easing.cubic),
            reduceMotion: ReduceMotion.System,
          });
  }, [active, lift, reducedMotion]);

  const riseStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: -3 * lift.value }],
  }));

  return <Animated.View style={[style, riseStyle]}>{children}</Animated.View>;
}

const styles = StyleSheet.create({
  ringWrap: {
    width: RING_SIZE,
    height: RING_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ringCentre: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
