import { useCallback, useEffect, useState } from 'react';
import { Pressable, Share, StyleSheet, Text, View } from 'react-native';

import {
  getPreviewQualityDiagnosticsNative,
  personMaskCacheStatsNative,
  prunePersonMaskCacheNative,
  type PersonMaskCacheStats,
  type PreviewQualityDiagnostics,
} from '../lib/compositor';
import { hapticSelection } from '../lib/haptics';
import {
  diagnosticsLines,
  diagnosticsShareText,
  diagnosticsSummary,
} from '../lib/isolationDiagnostics';
import { colors, spacing } from '../theme';

/**
 * Measured isolation diagnostics (QA P1-2): adaptive preview
 * frame EMA/max/over-budget, thermal tier, mask-cache
 * bytes/counts — read from the native counters, refreshed on
 * demand (no polling), shareable as plain text for a bug
 * report. Nothing here is estimated: unmeasured counters say
 * so (src/lib/isolationDiagnostics.ts owns the wording).
 * Used in Settings → More settings and Scene → Quality & cache.
 */
export function IsolationDiagnostics({
  showCacheControls = false,
}: {
  /** Scene panel: also offer clearing the mask cache. */
  showCacheControls?: boolean;
}) {
  const [diagnostics, setDiagnostics] = useState<PreviewQualityDiagnostics | null>(null);
  const [cache, setCache] = useState<PersonMaskCacheStats | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const refresh = useCallback(() => {
    void Promise.all([
      getPreviewQualityDiagnosticsNative(),
      personMaskCacheStatsNative(),
    ]).then(([nextDiagnostics, nextCache]) => {
      setDiagnostics(nextDiagnostics);
      setCache(nextCache);
      setLoaded(true);
    });
  }, []);
  useEffect(refresh, [refresh]);

  const share = () => {
    hapticSelection();
    void Share.share({ message: diagnosticsShareText(diagnostics, cache) }).catch(
      () => undefined,
    );
  };

  const clearCache = () => {
    hapticSelection();
    void prunePersonMaskCacheNative(0).then((result) => {
      setNote(
        result
          ? 'Mask cache cleared — backgrounds re-prepare next time they are used.'
          : 'Mask cache is not available in this build.',
      );
      refresh();
    });
  };

  return (
    <View>
      <Text style={styles.summary} accessibilityLabel="Isolation diagnostics summary">
        {loaded ? diagnosticsSummary(diagnostics, cache) : 'Measuring…'}
      </Text>
      {loaded
        ? diagnosticsLines(diagnostics, cache).map((line, lineIndex) => (
            <Text key={`${lineIndex}-${line}`} style={styles.line}>
              {line}
            </Text>
          ))
        : null}
      <View style={styles.actions}>
        <Pressable
          onPress={() => {
            hapticSelection();
            refresh();
          }}
          accessibilityRole="button"
          accessibilityLabel="Refresh diagnostics"
          style={styles.action}>
          <Text style={styles.actionLabel}>Refresh</Text>
        </Pressable>
        <Pressable
          onPress={share}
          accessibilityRole="button"
          accessibilityLabel="Share diagnostics"
          style={styles.action}>
          <Text style={styles.actionLabel}>Share</Text>
        </Pressable>
        {showCacheControls ? (
          <Pressable
            onPress={clearCache}
            accessibilityRole="button"
            accessibilityLabel="Clear mask cache"
            style={styles.action}>
            <Text style={styles.actionLabel}>Clear mask cache</Text>
          </Pressable>
        ) : null}
      </View>
      {note ? <Text style={styles.line}>{note}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  summary: { fontSize: 13, fontWeight: '600', color: colors.label, marginTop: spacing.sm },
  line: { fontSize: 13, color: colors.labelSecondary, marginTop: spacing.xs, lineHeight: 17 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.lg, marginTop: spacing.sm },
  action: { minHeight: 36, justifyContent: 'center' },
  actionLabel: { fontSize: 13, fontWeight: '600', color: colors.accent },
});
