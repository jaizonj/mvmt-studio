import Ionicons from '@expo/vector-icons/Ionicons';
import { Tabs } from 'expo-router';
import { useEffect, useState } from 'react';
import { AccessibilityInfo, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';

import { hapticSelection } from '../../lib/haptics';
import { colors } from '../../theme';

/**
 * Live Reduce Motion state (AccessibilityInfo, not a one-shot read):
 * flipping the system setting while the app runs re-renders the tab
 * bar with motion on/off, no relaunch needed.
 */
function useReduceMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let alive = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (alive) setReduced(enabled);
    });
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  return reduced;
}

/**
 * Tab glyph with a calm selection bounce (Motion-1, 2026-12-24):
 * becoming focused, the icon settles from 0.86 scale / +2pt drop on a
 * lightly under-damped spring (one small overshoot, native tab feel);
 * losing focus just fades back. All on the UI thread. Reduce Motion:
 * no scale/translate at all — the tint change alone marks selection.
 */
function TabIcon({
  name,
  focused,
  reducedMotion,
}: {
  name: React.ComponentProps<typeof Ionicons>['name'];
  focused: boolean;
  reducedMotion: boolean;
}) {
  const settle = useSharedValue(focused ? 1 : 0);
  useEffect(() => {
    if (reducedMotion) {
      settle.value = focused ? 1 : 0;
    } else if (focused) {
      settle.value = 0;
      settle.value = withSpring(1, { damping: 15, stiffness: 320, mass: 0.7 });
    } else {
      settle.value = withTiming(0, { duration: 140 });
    }
  }, [focused, reducedMotion, settle]);

  const style = useAnimatedStyle(() => ({
    opacity: 0.85 + 0.15 * settle.value,
    transform: reducedMotion
      ? []
      : [
          { scale: 0.86 + 0.14 * settle.value },
          { translateY: 2 * (1 - settle.value) },
        ],
  }));

  return (
    <Animated.View style={style}>
      <Ionicons name={name} size={24} color={focused ? colors.accent : colors.labelSecondary} />
    </Animated.View>
  );
}

/**
 * Primary navigation: Studio · Projects · Settings.
 * Dark redesign: black bar, hairline top border, teal (accent
 * token) for the selected tab only, quiet gray for the rest.
 *
 * Motion-1: switching tabs fade-slides the scene ('shift' — the
 * incoming screen slides in from the direction of travel while
 * cross-fading) on a soft spring, and the selected icon bounces
 * (TabIcon above). Reduce Motion turns the scene animation off.
 * Push parallax for project/* screens lives in the root Stack's
 * screenOptions (src/app/_layout.tsx), not here.
 */
export default function TabsLayout() {
  const reducedMotion = useReduceMotion();
  const insets = useSafeAreaInsets();
  return (
    <Tabs
      // Haptics map §3.1: tap on tab switch only — a re-tap of the
      // already-focused tab is silent (isFocused() is still the old
      // tab at tabPress time, so !isFocused() means a real switch).
      screenListeners={({ navigation }) => ({
        tabPress: () => {
          if (!navigation.isFocused()) hapticSelection();
        },
      })}
      screenOptions={{
        headerShown: false,
        animation: reducedMotion ? 'none' : 'shift',
        transitionSpec: {
          animation: 'spring',
          config: { damping: 30, stiffness: 280, mass: 0.9 },
        },
        tabBarStyle: {
          backgroundColor: colors.base,
          borderTopColor: colors.separator,
          borderTopWidth: StyleSheet.hairlineWidth,
          // Safe-area aware: fixed 84/24 wasted space on devices
          // without a home indicator and crowded it on those with.
          height: 56 + insets.bottom,
          paddingTop: 8,
          paddingBottom: Math.max(insets.bottom, 8),
        },
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.labelSecondary,
        tabBarLabelStyle: { fontSize: 11, fontWeight: '500', letterSpacing: 0.2 },
        tabBarIconStyle: { marginBottom: 2 },
      }}>
      <Tabs.Screen
        name="index"
        options={{
          title: 'Studio',
          tabBarAccessibilityLabel: 'Studio tab',
          tabBarIcon: ({ focused }) => (
            <TabIcon name={focused ? 'home' : 'home-outline'} focused={focused} reducedMotion={reducedMotion} />
          ),
        }}
      />
      <Tabs.Screen
        name="projects"
        options={{
          title: 'Projects',
          tabBarAccessibilityLabel: 'Projects tab',
          tabBarIcon: ({ focused }) => (
            <TabIcon name={focused ? 'folder' : 'folder-outline'} focused={focused} reducedMotion={reducedMotion} />
          ),
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: 'Settings',
          tabBarAccessibilityLabel: 'Settings tab',
          tabBarIcon: ({ focused }) => (
            <TabIcon
              name={focused ? 'settings' : 'settings-outline'}
              focused={focused}
              reducedMotion={reducedMotion}
            />
          ),
        }}
      />
    </Tabs>
  );
}
