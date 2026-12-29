import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Modal, Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import Animated, {
  cancelAnimation,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors, radius, spacing, type as typeScale } from '../theme';
import { AnimatedPressable, SHEET_SPRING, usePressFeedback } from './ui/motion';

interface SheetProps {
  visible: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}

/**
 * Native-feeling bottom sheet: spring presentation (SHEET_SPRING, see
 * ui/motion), backdrop fades with it, grab handle, large-ish title,
 * safe-area aware. Props/behaviour unchanged: the parent still owns
 * `visible`; closing just keeps the Modal mounted for the exit spring.
 * Reduce Motion: fade only, no travel.
 *
 * Haptics: none on backdrop/Done (haptics map §3.1 — dismissal is
 * its own feedback). Opening is the caller's tap, if any.
 */
export function Sheet({ visible, onClose, title, children }: SheetProps) {
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const [rendered, setRendered] = useState(visible);
  const [prevVisible, setPrevVisible] = useState(visible);
  // Mount for the entrance during render (not in an effect) so the first
  // frame is already off-screen, never a flash at rest position.
  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (visible) setRendered(true);
  }
  // 0 = fully off-screen / backdrop clear, 1 = presented.
  const progress = useSharedValue(0);
  const sheetHeight = useSharedValue(640);
  const donePress = usePressFeedback({ pressedScale: 0.97 });
  const wasVisible = useRef(visible);

  useEffect(() => {
    if (visible) {
      cancelAnimation(progress);
      progress.value = reducedMotion ? withTiming(1, { duration: 160 }) : withSpring(1, SHEET_SPRING);
    } else if (wasVisible.current) {
      cancelAnimation(progress);
      progress.value = withTiming(0, { duration: reducedMotion ? 120 : 220 }, (finished) => {
        if (finished) runOnJS(setRendered)(false);
      });
    }
    wasVisible.current = visible;
  }, [visible, progress, reducedMotion]);

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: Math.min(Math.max(progress.value, 0), 1),
  }));
  const sheetStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: reducedMotion ? 0 : (1 - progress.value) * sheetHeight.value },
    ],
  }));

  const onSheetLayout = (event: LayoutChangeEvent) => {
    sheetHeight.value = event.nativeEvent.layout.height;
  };

  if (!rendered) return null;

  return (
    <Modal visible={rendered} transparent animationType="none" onRequestClose={onClose}>
      <Animated.View style={[styles.backdrop, backdropStyle]}>
        <Pressable style={styles.backdropPress} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close sheet" />
      </Animated.View>
      <Animated.View
        onLayout={onSheetLayout}
        style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, spacing.lg) }, sheetStyle]}>
        {/* No BlurView (perf): the sheet surface is opaque
            colors.panel, so a full-sheet blur layer over it only
            re-blurred a flat colour every frame of the spring —
            the static panel background is the same look. */}
        <View style={styles.handle} />
        <View style={styles.header}>
          <Text style={styles.title}>{title}</Text>
          <AnimatedPressable
            onPress={onClose}
            onPressIn={donePress.onPressIn}
            onPressOut={donePress.onPressOut}
            hitSlop={12}
            accessibilityLabel="Done"
            accessibilityRole="button"
            style={donePress.style}>
            <Text style={styles.done}>Done</Text>
          </AnimatedPressable>
        </View>
        {children}
      </Animated.View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  backdropPress: {
    flex: 1,
  },
  sheet: {
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: colors.separator,
    overflow: 'hidden',
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.sm,
    backgroundColor: colors.panel,
    maxHeight: '82%',
  },
  handle: {
    alignSelf: 'center',
    width: 36,
    height: 5,
    borderRadius: 3,
    backgroundColor: 'rgba(255,255,255,0.30)',
    marginBottom: spacing.md,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.lg,
  },
  title: {
    ...typeScale.title2,
    color: colors.label,
  },
  done: {
    ...typeScale.headline,
    color: colors.accent,
  },
});
