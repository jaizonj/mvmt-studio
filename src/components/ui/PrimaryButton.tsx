import Ionicons from '@expo/vector-icons/Ionicons';
import { ActivityIndicator, StyleSheet, Text } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';

import { colors, radius, spacing, type as typeScale } from '../../theme';
import { AnimatedPressable, PRESS_SPRING, usePressFeedback } from './motion';

type IoniconName = React.ComponentProps<typeof Ionicons>['name'];

interface PrimaryButtonProps {
  label: string;
  onPress: () => void;
  icon?: IoniconName;
  disabled?: boolean;
  loading?: boolean;
  accessibilityLabel?: string;
}

/**
 * The one primary action style: teal pill fill (Quik Reshuffle),
 * on-accent label, full width in its container. Press feedback is the
 * shared spring (opacity 0.7 + scale 0.97, see ui/motion). A shuffle
 * icon half-turns on each press — the Reshuffle confirmation beat.
 *
 * Haptics: deliberately NO default press haptic (haptics map §3.9) —
 * callers decide, because shuffle/export/record commits already fire
 * their own thud/success and a buzz on every primary press would
 * cheapen that vocabulary (and double-fire). A caller that wants one
 * fires it in its own onPress.
 */
export function PrimaryButton({ label, onPress, icon, disabled, loading, accessibilityLabel }: PrimaryButtonProps) {
  const inactive = disabled || loading;
  const press = usePressFeedback({ disabled: !!inactive });
  const iconTurn = useSharedValue(0);
  const iconStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${iconTurn.value}deg` }],
  }));

  const handlePress = () => {
    if (icon === 'shuffle' && !press.reducedMotion) {
      iconTurn.value = withSpring(iconTurn.value + 180, PRESS_SPRING);
    }
    onPress();
  };

  return (
    <AnimatedPressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: !!inactive, busy: !!loading }}
      disabled={inactive}
      onPress={handlePress}
      onPressIn={press.onPressIn}
      onPressOut={press.onPressOut}
      style={[styles.button, inactive && styles.buttonDisabled, press.style]}>
      {loading ? (
        <ActivityIndicator size="small" color={colors.onAccent} />
      ) : icon ? (
        <Animated.View style={iconStyle}>
          <Ionicons name={icon} size={19} color={inactive ? colors.labelTertiary : colors.onAccent} />
        </Animated.View>
      ) : null}
      <Text style={[styles.label, inactive && styles.labelDisabled]} numberOfLines={1}>
        {label}
      </Text>
    </AnimatedPressable>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    backgroundColor: colors.accent,
    borderRadius: radius.pill,
    paddingVertical: 15,
    paddingHorizontal: spacing.lg,
    minHeight: 52,
  },
  buttonDisabled: { backgroundColor: colors.elevated },
  label: { ...typeScale.headline, color: colors.onAccent },
  labelDisabled: { color: colors.labelTertiary },
});
