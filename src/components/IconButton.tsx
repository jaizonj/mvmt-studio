import Ionicons from '@expo/vector-icons/Ionicons';
import { memo } from 'react';
import { BlurView } from 'expo-blur';
import { StyleSheet, Text } from 'react-native';

import { colors } from '../theme';
import { AnimatedPressable, usePressFeedback } from './ui/motion';

type IoniconName = React.ComponentProps<typeof Ionicons>['name'];

interface IconButtonProps {
  icon: IoniconName;
  onPress: () => void;
  accessibilityLabel: string;
  active?: boolean;
  disabled?: boolean;
  /** Optional text under the glyph (camera rails use labelled controls sparingly). */
  label?: string;
  size?: number;
}

/**
 * Circular translucent-material button in the iOS system style: blur + tint,
 * white SF-Symbol-style (Ionicons outline) glyph, subtle border.
 *
 * Haptics: deliberately NO default press haptic (haptics map §3.9) —
 * too generic (nav/back would buzz); callers that toggle state fire
 * hapticSelection() in their own onPress.
 */
/** Memoized: on the camera screen these sit above a 10Hz elapsed
 *  timer; with stable onPress props they bail out of those ticks
 *  instead of rebuilding their BlurView subtree. */
export const IconButton = memo(function IconButton({ icon, onPress, accessibilityLabel, active, disabled, label, size = 44 }: IconButtonProps) {
  // Small target, deeper press than primary buttons: scale 0.94, opacity 0.7.
  const press = usePressFeedback({
    pressedScale: 0.94,
    disabled: !!disabled,
    restOpacity: disabled ? 0.35 : 1,
  });
  return (
    <AnimatedPressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled, selected: !!active }}
      disabled={disabled}
      onPress={onPress}
      onPressIn={press.onPressIn}
      onPressOut={press.onPressOut}
      style={[styles.wrap, press.style]}>
      <BlurView
        intensity={45}
        tint="dark"
        style={[
          styles.circle,
          { width: size, height: size, borderRadius: size / 2 },
          active && styles.circleActive,
        ]}>
        <Ionicons name={icon} size={size * 0.48} color={active ? colors.onAccent : "#FFFFFF"} />
      </BlurView>
      {label ? <Text style={styles.label}>{label}</Text> : null}
    </AnimatedPressable>
  );
});

const styles = StyleSheet.create({
  wrap: {
    alignItems: 'center',
    gap: 4,
  },
  circle: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.materialBorder,
    backgroundColor: colors.material,
  },
  circleActive: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
  },
  label: {
    color: colors.label,
    fontSize: 11,
    fontWeight: '500',
    textShadowColor: 'rgba(0,0,0,0.45)',
    textShadowRadius: 4,
  },
});
