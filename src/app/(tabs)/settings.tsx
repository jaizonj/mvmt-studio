import Ionicons from '@expo/vector-icons/Ionicons';
import { useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { IsolationDiagnostics } from '../../components/IsolationDiagnostics';
import {
  isCompositorAvailable,
  type PreviewQualityMode,
} from '../../lib/compositor';
import { hapticSelection } from '../../lib/haptics';
import { useStudioSettings, type CaptureQuality } from '../../store/StudioContext';
import { colors, radius, spacing, type as typeScale } from '../../theme';
import type { CountInBeats, CountdownSeconds, ExportQualityPref } from '../../types';

/**
 * Settings — configuration ONLY. Creative tools live in the Editor.
 *
 * Simplify pass (2026-12-24, score-screens-qa P1-2): the old screen
 * was 6 boxed sections / ~14 controls with THREE overlapping quality
 * controls (Video quality + Frame rate + Capture quality). Now:
 *  - ONE Capture quality preset (resolution + fps together). The
 *    legacy resolution/frameRate prefs derive from it in
 *    StudioContext (captureQualityFromLegacy) — the fallback
 *    CameraView still gets its videoQuality, nothing is lost except
 *    the retired 720p/480p fallback-only options (nearest preset
 *    1080p30; they never steered the native recorder).
 *  - Export default stays its own row: it is a distinct tier
 *    (canvas/bitrate/fps for the rendered file), not capture.
 *  - Plain hairline rows on black — no group boxes, no section
 *    headers. Resting screen is 4 rows (reference); everything else sits one
 *    tap in behind a disclosure, hints are one short line inside.
 *  - Wordmark is the same SF text lockup as Studio (small above the
 *    title); the display-font logo footer is gone.
 * Control count: 14 → 12 (the two merged quality controls), resting
 * visible rows 14 → 4. Every other control is preserved verbatim
 * inside "More settings" / "About".
 */

const CAPTURE_OPTIONS: readonly { value: CaptureQuality; label: string }[] = [
  { value: '1080p30', label: '1080p · 30fps' },
  { value: '1080p60', label: '1080p · 60fps' },
  { value: '4k60', label: '4K · 60fps' },
];

const EXPORT_OPTIONS: readonly { value: ExportQualityPref; label: string }[] = [
  { value: 'high', label: 'High' },
  { value: 'tiktok', label: 'TikTok' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'small', label: 'Small' },
];

type DisclosureId = 'capture' | 'camera' | 'about';

export default function SettingsScreen() {
  const insets = useSafeAreaInsets();
  // Settings context only (perf audit P1): this tab no longer
  // re-renders on project patches while mounted in the stack.
  const studio = useStudioSettings();
  const [open, setOpen] = useState<DisclosureId | null>(null);
  const toggle = (id: DisclosureId) => {
    hapticSelection();
    setOpen((current) => (current === id ? null : id));
  };

  const captureLabel = CAPTURE_OPTIONS.find((o) => o.value === studio.captureQuality)?.label ?? '';
  const exportLabel = EXPORT_OPTIONS.find((o) => o.value === studio.exportQuality)?.label ?? '';

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={{ paddingTop: insets.top + spacing.xl, paddingBottom: spacing.xxxl }}>
      <View style={styles.header}>
        <Text style={styles.wordmark} accessibilityLabel="MVMT Studio">
          <Text style={styles.wordmarkBold}>MVMT</Text>
          <Text style={styles.wordmarkRegular}> studio</Text>
        </Text>
        <Text style={styles.largeTitle}>Settings</Text>
      </View>

      <View style={styles.list}>
        <DisclosureRow
          label="Capture quality"
          value={captureLabel}
          expanded={open === 'capture'}
          onPress={() => toggle('capture')}>
          <ChipRow
            options={CAPTURE_OPTIONS}
            value={studio.captureQuality}
            onChange={studio.setCaptureQuality}
            accessibilityLabel="Capture quality"
          />
          <Text style={styles.hint}>HEVC. Higher settings are sharper and use more storage.</Text>
        </DisclosureRow>

        <ToggleRow label="Stabilization" value={studio.stabilization} onChange={studio.setStabilization} />
        {/* Resting screen = reference's 4 rows (QA P1 bloat): Capture
            quality, Stabilization, More settings, About. Everything
            else — export default, exposure lock, haptics, camera —
            is one tap in here, unchanged. */}
        <DisclosureRow
          label="More settings"
          value={exportLabel}
          expanded={open === 'camera'}
          onPress={() => toggle('camera')}>
          <ControlBlock label="Export default" hint="Change it per video on the Export screen.">
            <ChipRow
              options={EXPORT_OPTIONS}
              value={studio.exportQuality}
              onChange={studio.setExportQuality}
              accessibilityLabel="Default export quality"
            />
          </ControlBlock>
          <ControlBlock
            label="Preview quality"
            hint="Auto eases the preview off when the phone gets hot or frames run long, then brings it back. Exports are always full quality.">
            <ChipRow
              options={[
                { value: 'auto' as PreviewQualityMode, label: 'Auto' },
                { value: 'performance' as PreviewQualityMode, label: 'Performance' },
                { value: 'quality' as PreviewQualityMode, label: 'Quality' },
              ]}
              value={studio.previewQualityMode}
              onChange={studio.setPreviewQualityMode}
              accessibilityLabel="Preview quality"
            />
          </ControlBlock>
          <ControlBlock
            label="Diagnostics"
            hint="Measured on this phone only — share it with a bug report.">
            <IsolationDiagnostics />
          </ControlBlock>
          <ToggleRow
            label="Lock exposure when recording"
            value={studio.lockExposureWhileRecording}
            onChange={studio.setLockExposureWhileRecording}
          />
          <ToggleRow
            label="Haptic feedback"
            value={studio.hapticsEnabled}
            onChange={(v) => {
              studio.setHapticsEnabled(v);
              // Flipping ON fires one tap as proof it works; OFF is silent.
              if (v) hapticSelection();
            }}
            haptic={false}
          />
          <ToggleRow label="Mirror front camera" value={studio.mirror} onChange={studio.setMirror} />
          <ToggleRow label="Grid overlay" value={studio.gridOverlay} onChange={studio.setGridOverlay} />
          <ToggleRow label="Centre level guide" value={studio.levelGuide} onChange={studio.setLevelGuide} />
          <ControlBlock label="Camera timer">
            <ChipRow
              options={[
                { value: 0 as CountdownSeconds, label: 'Off' },
                { value: 3 as CountdownSeconds, label: '3s' },
                { value: 5 as CountdownSeconds, label: '5s' },
                { value: 10 as CountdownSeconds, label: '10s' },
              ]}
              value={studio.countdown}
              onChange={studio.setCountdown}
              accessibilityLabel="Default camera timer"
            />
          </ControlBlock>
          <ControlBlock label="Count-in (beats)" hint="Clicks before the take starts, after the timer.">
            <ChipRow
              options={[
                { value: 0 as CountInBeats, label: 'Off' },
                { value: 4 as CountInBeats, label: '4' },
                { value: 8 as CountInBeats, label: '8' },
              ]}
              value={studio.countInBeats}
              onChange={studio.setCountInBeats}
              accessibilityLabel="Default count-in beats"
            />
          </ControlBlock>
          <ToggleRow label="Metronome flash while recording" value={studio.metronome} onChange={studio.setMetronome} />
          <View style={styles.stepperRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.rowLabel}>Audio offset</Text>
              <Text style={styles.hint}>Corrects Bluetooth / output latency.</Text>
              {studio.audioOffsetMs !== 0 ? (
                <Pressable
                  hitSlop={8}
                  onPress={() => {
                    hapticSelection();
                    studio.setAudioOffsetMs(0);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Reset audio offset">
                  <Text style={styles.resetText}>Reset</Text>
                </Pressable>
              ) : null}
            </View>
            <Pressable
              style={({ pressed }) => [styles.stepButton, pressed && styles.stepButtonPressed]}
              hitSlop={6}
              onPress={() => {
                // Clamped: an unbounded offset (held/repeat taps)
                // silently wrecks take sync; ±1s covers any real
                // output latency this corrects.
                if (studio.audioOffsetMs > -1000) hapticSelection();
                studio.setAudioOffsetMs(Math.max(-1000, studio.audioOffsetMs - 10));
              }}
              accessibilityRole="button"
              accessibilityLabel="Decrease audio offset">
              <Text style={styles.stepButtonText}>−</Text>
            </Pressable>
            <Text style={styles.stepValue}>{studio.audioOffsetMs} ms</Text>
            <Pressable
              style={({ pressed }) => [styles.stepButton, pressed && styles.stepButtonPressed]}
              hitSlop={6}
              onPress={() => {
                if (studio.audioOffsetMs < 1000) hapticSelection();
                studio.setAudioOffsetMs(Math.min(1000, studio.audioOffsetMs + 10));
              }}
              accessibilityRole="button"
              accessibilityLabel="Increase audio offset">
              <Text style={styles.stepButtonText}>+</Text>
            </Pressable>
          </View>
        </DisclosureRow>

        <DisclosureRow label="About" expanded={open === 'about'} onPress={() => toggle('about')} last>
          <View style={styles.infoRow}>
            <Text style={styles.rowLabel}>Native media engine</Text>
            <Text style={styles.infoValue}>{isCompositorAvailable() ? 'Available' : 'Not in this build'}</Text>
          </View>
          <Text style={styles.hint}>
            Records takes to your song, cuts them on a frame-accurate timeline, renders natively.
          </Text>
        </DisclosureRow>
      </View>
    </ScrollView>
  );
}

/** Value + chevron row; expanded content sits plainly below it. */
function DisclosureRow({
  label,
  value,
  expanded,
  onPress,
  last,
  children,
}: {
  label: string;
  value?: string;
  expanded: boolean;
  onPress: () => void;
  last?: boolean;
  children: ReactNode;
}) {
  return (
    <View style={!last && styles.rowSeparator}>
      <Pressable
        style={({ pressed }) => [styles.valueRow, pressed && styles.rowPressed]}
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={value ? `${label}, ${value}` : label}
        accessibilityState={{ expanded }}>
        <Text style={styles.rowLabel}>{label}</Text>
        {value ? <Text style={styles.infoValue}>{value}</Text> : null}
        <Ionicons
          name={expanded ? 'chevron-down' : 'chevron-forward'}
          size={18}
          color={colors.labelTertiary}
        />
      </Pressable>
      {expanded ? <View style={styles.disclosureBody}>{children}</View> : null}
    </View>
  );
}

function ControlBlock({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <View style={styles.block}>
      <Text style={styles.rowLabel}>{label}</Text>
      {children}
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
    </View>
  );
}

function ToggleRow({
  label,
  value,
  onChange,
  haptic = true,
}: {
  label: string;
  value: boolean;
  onChange: (v: boolean) => void;
  /** False only for the haptics toggle itself — its ON-proof tap
   *  already fires in its onChange, and OFF must stay silent. */
  haptic?: boolean;
}) {
  return (
    <View style={[styles.toggleRow, styles.rowSeparator]}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Switch
        value={value}
        onValueChange={(v) => {
          if (haptic) hapticSelection();
          onChange(v);
        }}
        trackColor={{ true: colors.accent, false: colors.elevated }}
        thumbColor={colors.label}
        style={styles.switch}
        accessibilityLabel={label}
      />
    </View>
  );
}

/** Chip row: teal selected chip (black label), dark unselected chips. */
function ChipRow<T extends string | number>({
  options,
  value,
  onChange,
  accessibilityLabel,
}: {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  accessibilityLabel: string;
}) {
  return (
    <View style={styles.chipRow} accessibilityLabel={accessibilityLabel}>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={String(option.value)}
            accessibilityRole="button"
            accessibilityLabel={option.label}
            accessibilityState={{ selected }}
            onPress={() => {
              if (!selected) hapticSelection();
              onChange(option.value);
            }}
            style={[styles.chip, selected && styles.chipSelected]}>
            <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{option.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.base },
  header: { paddingHorizontal: spacing.xl, marginBottom: spacing.xl },
  // Same SF text wordmark as Studio, small above the title (spec §10).
  wordmark: { fontSize: 17, color: colors.label, marginBottom: spacing.sm },
  wordmarkBold: { fontWeight: '700' },
  wordmarkRegular: { fontWeight: '400' },
  largeTitle: { ...typeScale.largeTitle, color: colors.label },

  // Plain list on black: hairlines between rows, no boxes/outlines.
  list: { paddingHorizontal: spacing.xl },
  rowSeparator: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.separator,
  },
  valueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 56,
    paddingVertical: spacing.sm,
  },
  rowPressed: { opacity: 0.6 },
  disclosureBody: { paddingBottom: spacing.lg },
  block: {
    gap: spacing.md,
    paddingVertical: spacing.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.separator,
  },
  rowLabel: { ...typeScale.body, color: colors.label, flex: 1 },
  infoValue: { ...typeScale.body, color: colors.labelSecondary, flexShrink: 1, textAlign: 'right' },
  switch: { flexShrink: 0 },
  hint: { ...typeScale.footnote, color: colors.labelSecondary, lineHeight: 17, marginTop: spacing.sm },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    minHeight: 56,
    paddingVertical: spacing.sm,
  },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chip: {
    backgroundColor: colors.elevated,
    borderRadius: radius.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: 10,
    minHeight: 44,
    justifyContent: 'center',
  },
  chipSelected: { backgroundColor: colors.accent },
  chipText: { ...typeScale.subhead, color: colors.label, fontWeight: '600' },
  chipTextSelected: { color: colors.onAccent },
  stepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.lg,
  },
  stepButton: {
    width: 36,
    height: 36,
    borderRadius: radius.pill,
    backgroundColor: colors.elevated,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepButtonPressed: { backgroundColor: colors.cardPressed, opacity: 0.85 },
  stepButtonText: { color: colors.label, fontSize: 18, fontWeight: '700' },
  stepValue: {
    ...typeScale.headline,
    color: colors.label,
    minWidth: 64,
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
  resetText: { ...typeScale.footnote, color: colors.labelSecondary, marginTop: spacing.xs },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    minHeight: 44,
  },
});
