import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import Animated, {
  interpolateColor,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';

import { hapticSelection } from '../lib/haptics';
import { colors } from '../theme';
import { AnimatedPressable, TAB_SPRING, usePressFeedback } from './ui/motion';

interface SegmentedControlProps<T extends string | number> {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  accessibilityLabel: string;
}

/** Inset of the underline inside its segment (matches the old static rule). */
const UNDERLINE_INSET = 16;

/**
 * Lightroom/Quik tab row: small gray labels on the panel, selected =
 * white label + white underline, hairline under the whole row.
 * (Was an iOS segmented track; props/behaviour unchanged.)
 * Motion: the underline slides between tabs on TAB_SPRING and the label
 * colour cross-fades with it; press is the shared opacity spring (no
 * scale — the row itself must not move). Reduce Motion: instant jump.
 */
export function SegmentedControl<T extends string | number>({
  options,
  value,
  onChange,
  accessibilityLabel,
}: SegmentedControlProps<T>) {
  const reducedMotion = useReducedMotion();
  const [trackWidth, setTrackWidth] = useState(0);
  const selectedIndex = options.findIndex((option) => option.value === value);
  const segmentWidth = trackWidth > 0 && options.length > 0 ? trackWidth / options.length : 0;

  // Underline x position; -1 until first layout so it starts in place,
  // never sliding in from the left edge on mount.
  const underlineX = useSharedValue(-1);
  const placed = useRef(false);

  useEffect(() => {
    if (segmentWidth === 0 || selectedIndex < 0) return;
    const target = selectedIndex * segmentWidth + UNDERLINE_INSET;
    if (!placed.current || reducedMotion) {
      underlineX.value = target;
      placed.current = true;
    } else {
      underlineX.value = withSpring(target, TAB_SPRING);
    }
  }, [selectedIndex, segmentWidth, reducedMotion, underlineX]);

  const underlineStyle = useAnimatedStyle(() => ({
    opacity: underlineX.value < 0 ? 0 : 1,
    transform: [{ translateX: Math.max(underlineX.value, 0) }],
  }));

  const onTrackLayout = useCallback((event: LayoutChangeEvent) => {
    setTrackWidth(event.nativeEvent.layout.width);
  }, []);

  return (
    <View style={styles.track} accessibilityLabel={accessibilityLabel} onLayout={onTrackLayout}>
      {options.map((option) => (
        <Segment
          key={String(option.value)}
          label={option.label}
          selected={option.value === value}
          reducedMotion={reducedMotion}
          value={option.value}
          onChange={onChange as (value: string | number) => void}
        />
      ))}
      {segmentWidth > 0 && selectedIndex >= 0 ? (
        <Animated.View
          pointerEvents="none"
          style={[styles.underline, { width: Math.max(segmentWidth - UNDERLINE_INSET * 2, 0) }, underlineStyle]}
        />
      ) : null}
    </View>
  );
}

const Segment = memo(function Segment({
  label,
  selected,
  reducedMotion,
  value,
  onChange,
}: {
  label: string;
  selected: boolean;
  reducedMotion: boolean;
  value: string | number;
  onChange: (value: string | number) => void;
}) {
  const press = usePressFeedback({ pressedScale: 1 });
  // 0 = unselected gray, 1 = selected white; springs with the underline.
  const selection = useSharedValue(selected ? 1 : 0);

  useEffect(() => {
    selection.value = reducedMotion ? (selected ? 1 : 0) : withSpring(selected ? 1 : 0, TAB_SPRING);
  }, [selected, reducedMotion, selection]);

  const labelStyle = useAnimatedStyle(() => ({
    color: interpolateColor(selection.value, [0, 1], [colors.labelSecondary, colors.label]),
    transform: [{ scale: reducedMotion ? 1 : 1 + 0.03 * selection.value }],
  }));

  return (
    <AnimatedPressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={() => {
        // Single source for every segmented/tab-row selection
        // (haptics map §3.9): tap on change only, never on re-tap.
        if (!selected) hapticSelection();
        onChange(value);
      }}
      onPressIn={press.onPressIn}
      onPressOut={press.onPressOut}
      style={[styles.segment, press.style]}>
      <Animated.Text
        style={[styles.label, selected && styles.labelSelected, labelStyle]}
        numberOfLines={1}>
        {label}
      </Animated.Text>
    </AnimatedPressable>
  );
});

// NOTE: not wrapped in memo() — a generic memo cast loses JSX type
// instantiation under this TS version (onChange widened to
// string | number at every call site, verified 2026-12-24). The
// shell re-render is cheap (findIndex + map); the memoized Segment
// rows below are where the per-tick cost was.

const styles = StyleSheet.create({
  track: {
    flexDirection: 'row',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.separator,
  },
  segment: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 44,
    paddingHorizontal: 8,
    paddingVertical: 10,
  },
  underline: {
    position: 'absolute',
    left: 0,
    bottom: -StyleSheet.hairlineWidth,
    height: 2,
    borderRadius: 1,
    backgroundColor: colors.label,
  },
  label: {
    fontSize: 15,
    fontWeight: '500',
    color: colors.labelSecondary,
  },
  labelSelected: {
    fontWeight: '600',
  },
});
