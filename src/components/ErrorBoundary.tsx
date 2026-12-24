import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, radius, spacing, type } from '../theme';

/**
 * Top-level error boundary (docs/audits/error-fallbacks.md).
 *
 * Before this, any render/lifecycle throw anywhere — a corrupt
 * persisted project reaching a screen, a native view failing to
 * mount, a bad derived value in the store — unmounted the whole app
 * to a blank screen (red box in dev, dead app in the sideload build)
 * with no way back short of force-quit.
 *
 * Placement is OUTSIDE everything in src/app/_layout.tsx (gesture
 * root, safe-area, StudioProvider, navigator), so the fallback
 * depends only on React Native core + theme tokens: whatever broke,
 * this still renders. "Try again" clears the error and remounts the
 * whole tree (key bump), which re-hydrates projects from disk — the
 * right recovery for a transient/native hiccup. If the crash is
 * deterministic (bad stored data), retry lands back here instead of
 * a blank screen; hydration sanitising (src/lib/persistence.ts) is
 * what keeps that case from happening in the first place.
 *
 * Boundaries catch render/lifecycle errors only — NOT event-handler
 * or async/promise errors. Those stay the call sites' job (see the
 * audit doc's unhandled-rejection inventory).
 */
interface ErrorBoundaryState {
  error: Error | null;
  /** Bumped on retry so children remount fresh instead of resuming
   *  whatever half-broken tree threw. */
  resetCount: number;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null, resetCount: 0 };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // No crash reporter in this build — the console is the record.
    // Keep the component stack: it's the difference between "crashed
    // somewhere" and a fixable report.
    console.error('[ErrorBoundary]', error, info.componentStack);
  }

  private retry = (): void => {
    this.setState((s) => ({ error: null, resetCount: s.resetCount + 1 }));
  };

  render(): ReactNode {
    const { error, resetCount } = this.state;
    if (!error) {
      // Keyed wrapper: a retry remounts the entire app tree.
      return <View key={resetCount} style={styles.fill}>{this.props.children}</View>;
    }
    return (
      <View style={styles.screen}>
        <View style={styles.panel}>
          <Text style={styles.title}>Something broke</Text>
          <Text style={styles.body}>
            MVMT Studio hit an unexpected error. Your projects are saved on this phone — try again
            to pick up where you left off.
          </Text>
          {error.message ? (
            <Text style={styles.detail} numberOfLines={3}>
              {error.message}
            </Text>
          ) : null}
          <Pressable
            onPress={this.retry}
            accessibilityRole="button"
            accessibilityLabel="Try again"
            style={({ pressed }) => [styles.button, pressed && styles.buttonPressed]}>
            <Text style={styles.buttonLabel}>Try again</Text>
          </Pressable>
        </View>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // Dark pro-editor system: pure-black screen, one #1C1C1E panel,
  // teal is the only accent (src/theme.ts).
  screen: {
    flex: 1,
    backgroundColor: colors.base,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
  },
  panel: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: colors.panel,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.hairline,
    padding: spacing.xl,
    gap: spacing.md,
  },
  title: { ...type.title2, color: colors.label },
  body: { ...type.subhead, color: colors.labelSecondary, lineHeight: 21 },
  detail: { ...type.footnote, color: colors.labelTertiary },
  button: {
    marginTop: spacing.sm,
    backgroundColor: colors.accent,
    borderRadius: radius.pill,
    paddingVertical: 14,
    alignItems: 'center',
  },
  buttonPressed: { opacity: 0.75 },
  buttonLabel: { ...type.headline, color: colors.onAccent },
});
