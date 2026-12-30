import Ionicons from '@expo/vector-icons/Ionicons';
import Slider from '@react-native-community/slider';
import { memo, useCallback, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { hapticSelection } from '../lib/haptics';
import {
  VIDEO_EFFECT_CATALOG,
  VIDEO_EFFECT_CATEGORIES,
  getVideoEffectDef,
  type VideoEffectInstance,
  type VideoEffectKind,
} from '../lib/videoEffects';
import { colors, radius, spacing } from '../theme';
import { EffectPicker, type EffectPickerItem } from './effects/EffectPicker';
import { SegmentedControl } from './SegmentedControl';

/**
 * Effects tab (2026-12-30, replaces Modes): CapCut-style per-cut
 * video effects over the EffectPicker shell. Five fixed elements
 * in the fixed-height panel the editor gives it — header (scope
 * This cut / All cuts + Rhythm swap), category rail, tile grid
 * (the only scroller), adjust bar (intensity + duration,
 * commit-on-release), and the search icon the shell rides in the
 * header. The edit-modes (rhythm patterns) live behind the
 * Rhythm chip: tapping it swaps the whole panel body for the
 * editor's rhythm rows, so the grid keeps its height the rest
 * of the time.
 *
 * The panel owns only presentation state (scope, which stacked
 * effect the adjust bar targets, rhythm swap). The editor owns
 * the EDL: `effectsByCut` in (sanitised stacks, timeline order),
 * toggle / clear / adjust taps out. A pick toggles — present in
 * scope removes, absent applies at catalog defaults — and the
 * editor seeks the preview to the cut so the real effect shows.
 * Effects stack per cut; the adjust bar targets the last picked
 * kind still present in scope (else the first present), and its
 * label counts the rest of the stack.
 */

export type VideoEffectsScope = 'cut' | 'all';

export interface VideoEffectsAdjustPatch {
  intensity?: number;
  durationFrames?: number;
}

export interface VideoEffectsPanelProps {
  hasCut: boolean;
  /** Timeline-ordered sanitised effect stacks, one per cut. */
  effectsByCut: readonly (readonly VideoEffectInstance[])[];
  /** Index of the cut "This cut" targets, or -1 when none. */
  targetIndex: number;
  /** Label for the target cut, e.g. "Cut 3". */
  cutLabel?: string;
  /** Target cut length in timeline frames (duration slider max). */
  targetDurationFrames: number;
  fps: number;
  onToggleEffect: (kind: VideoEffectKind, scope: VideoEffectsScope) => void;
  onClearEffects: (scope: VideoEffectsScope) => void;
  onAdjustEffect: (
    kind: VideoEffectKind,
    scope: VideoEffectsScope,
    patch: VideoEffectsAdjustPatch,
  ) => void;
  /** Edit-modes rows, shown when the Rhythm chip swaps the body. */
  rhythmContent?: ReactNode;
}

/** Catalog view models resolved once: tiles never recompute. */
const EFFECT_ITEMS: readonly EffectPickerItem[] = VIDEO_EFFECT_CATALOG.map((def) => ({
  id: def.kind,
  label: def.name,
  blurb: def.blurb,
  category: def.category,
  icon: def.icon as keyof typeof Ionicons.glyphMap,
}));

const EFFECT_CATEGORIES: readonly string[] = ['All', ...VIDEO_EFFECT_CATEGORIES];

/** One compact adjust slider: label left, track, value right.
 *  The finger owns the draft; the editor (and preview rebuild)
 *  hears the value once, on release. */
const AdjustSlider = memo(function AdjustSlider({
  label,
  value,
  minimumValue,
  maximumValue,
  step,
  format,
  onCommit,
}: {
  label: string;
  value: number;
  minimumValue: number;
  maximumValue: number;
  step: number;
  format: (v: number) => string;
  onCommit: (v: number) => void;
}) {
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? value;
  return (
    <View style={styles.sliderRow}>
      <Text style={styles.sliderLabel} numberOfLines={1}>
        {label}
      </Text>
      <Slider
        style={styles.slider}
        value={shown}
        minimumValue={minimumValue}
        maximumValue={maximumValue}
        step={step}
        onValueChange={setDraft}
        onSlidingComplete={(v) => {
          if (v !== value) hapticSelection();
          onCommit(v);
          setDraft(null);
        }}
        minimumTrackTintColor={colors.accent}
        maximumTrackTintColor={colors.elevated}
        thumbTintColor={colors.label}
        accessibilityLabel={label}
      />
      <Text style={styles.sliderValue} numberOfLines={1}>
        {format(shown)}
      </Text>
    </View>
  );
});

export const VideoEffectsPanel = memo(function VideoEffectsPanel({
  hasCut,
  effectsByCut,
  targetIndex,
  cutLabel,
  targetDurationFrames,
  fps,
  onToggleEffect,
  onClearEffects,
  onAdjustEffect,
  rhythmContent,
}: VideoEffectsPanelProps) {
  const [scope, setScope] = useState<VideoEffectsScope>('cut');
  const [activeKind, setActiveKind] = useState<VideoEffectKind | null>(null);
  const [rhythmOpen, setRhythmOpen] = useState(false);

  // No target cut: "This cut" has nothing to write to, so the
  // panel reads (and writes) as All cuts until a cut is tapped.
  const effectiveScope: VideoEffectsScope = targetIndex >= 0 ? scope : 'all';

  // Kinds present in scope: on the target cut, or on EVERY cut
  // (a kind on some cuts only reads as absent, so tapping it
  // completes the set instead of stripping the cuts that have it).
  const presentKinds = useMemo<readonly VideoEffectKind[]>(() => {
    if (effectsByCut.length === 0) return [];
    if (effectiveScope === 'cut') {
      return (effectsByCut[targetIndex] ?? []).map((e) => e.kind);
    }
    const [first, ...rest] = effectsByCut;
    return first
      .map((e) => e.kind)
      .filter((kind) => rest.every((stack) => stack.some((e) => e.kind === kind)));
  }, [effectsByCut, effectiveScope, targetIndex]);

  // The adjust bar's target: last picked kind still present in
  // scope, else the first present kind, else nothing.
  const adjustKind =
    activeKind && presentKinds.includes(activeKind)
      ? activeKind
      : (presentKinds[0] ?? null);
  const adjustInstance = useMemo<VideoEffectInstance | null>(() => {
    if (!adjustKind) return null;
    const stack =
      effectiveScope === 'cut'
        ? (effectsByCut[targetIndex] ?? [])
        : (effectsByCut.find((s) => s.some((e) => e.kind === adjustKind)) ?? []);
    return stack.find((e) => e.kind === adjustKind) ?? null;
  }, [adjustKind, effectsByCut, effectiveScope, targetIndex]);

  const handlePick = useCallback(
    (id: string) => {
      const kind = id as VideoEffectKind;
      // Applying makes it the adjust target; toggling off hands
      // the bar to whatever else is stacked (derived above).
      setActiveKind(presentKinds.includes(kind) ? null : kind);
      onToggleEffect(kind, effectiveScope);
    },
    [presentKinds, effectiveScope, onToggleEffect],
  );
  const handleNone = useCallback(() => {
    setActiveKind(null);
    onClearEffects(effectiveScope);
  }, [effectiveScope, onClearEffects]);
  const handleScopeChange = useCallback((next: VideoEffectsScope) => {
    setScope(next);
  }, []);
  const toggleRhythm = useCallback(() => {
    hapticSelection();
    setRhythmOpen((open) => !open);
  }, []);

  if (!hasCut) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>
          Shuffle a cut first — then tap an effect to put it on a cut.
        </Text>
      </View>
    );
  }

  if (rhythmOpen && rhythmContent) {
    return (
      <View style={styles.root}>
        <View style={styles.rhythmHeader}>
          <Pressable
            onPress={toggleRhythm}
            accessibilityRole="button"
            accessibilityLabel="Back to effects"
            hitSlop={8}
            style={({ pressed }) => [styles.swapChip, pressed && styles.chipPressed]}>
            <Ionicons name="chevron-back" size={15} color={colors.accent} />
            <Text style={styles.swapChipText}>Effects</Text>
          </Pressable>
          <Text style={styles.rhythmTitle}>Rhythm patterns</Text>
        </View>
        <ScrollView
          style={styles.rhythmScroll}
          contentContainerStyle={styles.rhythmContent}
          showsVerticalScrollIndicator={false}
          nestedScrollEnabled>
          {rhythmContent}
        </ScrollView>
      </View>
    );
  }

  const adjustDef = adjustKind ? getVideoEffectDef(adjustKind) : null;
  const durationValue =
    adjustInstance && adjustDef
      ? (adjustInstance.durationFrames ??
        adjustDef.defaultDurationFrames ??
        Math.max(1, targetDurationFrames))
      : 1;
  const durationMax = Math.max(
    durationValue,
    targetDurationFrames,
    adjustDef?.defaultDurationFrames ?? 0,
    15,
  );
  const stackedExtra = adjustKind ? presentKinds.length - 1 : 0;

  const header = (
    <View style={styles.header}>
      <View style={styles.scopeWrap}>
        <SegmentedControl<VideoEffectsScope>
          options={[
            { value: 'cut', label: cutLabel ?? 'This cut' },
            { value: 'all', label: 'All cuts' },
          ]}
          value={effectiveScope}
          onChange={handleScopeChange}
          accessibilityLabel="Effect scope"
        />
      </View>
      {rhythmContent ? (
        <Pressable
          onPress={toggleRhythm}
          accessibilityRole="button"
          accessibilityLabel="Rhythm patterns"
          hitSlop={{ top: 6, bottom: 6 }}
          style={({ pressed }) => [styles.swapChip, pressed && styles.chipPressed]}>
          <Ionicons name="pulse-outline" size={15} color={colors.accent} />
          <Text style={styles.swapChipText}>Rhythm</Text>
        </Pressable>
      ) : null}
    </View>
  );

  const adjust =
    adjustInstance && adjustDef && adjustKind ? (
      <View>
        <Text style={styles.adjustTitle} numberOfLines={1}>
          {adjustDef.name}
          {effectiveScope === 'all' ? ' · all cuts' : ''}
          {stackedExtra > 0
            ? ` · +${stackedExtra} more on ${effectiveScope === 'all' ? 'every cut' : 'this cut'}`
            : ''}
        </Text>
        <AdjustSlider
          label="Intensity"
          value={adjustInstance.intensity}
          minimumValue={0}
          maximumValue={1}
          step={0.01}
          format={(v) => `${Math.round(v * 100)}%`}
          onCommit={(v) => onAdjustEffect(adjustKind, effectiveScope, { intensity: v })}
        />
        <AdjustSlider
          label="Duration"
          value={durationValue}
          minimumValue={3}
          maximumValue={durationMax}
          step={1}
          format={(v) => `${(v / Math.max(1, fps)).toFixed(1)}s`}
          onCommit={(v) =>
            onAdjustEffect(adjustKind, effectiveScope, {
              durationFrames: Math.round(v),
            })
          }
        />
      </View>
    ) : (
      <Text style={styles.adjustHint} numberOfLines={2}>
        Tap an effect to put it on {effectiveScope === 'all' ? 'every cut' : 'this cut'} —
        tap it again to take it off. Effects stack.
      </Text>
    );

  return (
    <View style={styles.root}>
      <EffectPicker
        items={EFFECT_ITEMS}
        categories={EFFECT_CATEGORIES}
        selectedId={adjustKind}
        onPick={handlePick}
        header={header}
        adjust={adjust}
        noneLabel="None"
        onNone={handleNone}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0, backgroundColor: colors.panel },
  empty: {
    flex: 1,
    minHeight: 0,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
    backgroundColor: colors.panel,
  },
  emptyText: {
    fontSize: 14,
    lineHeight: 19,
    textAlign: 'center',
    color: colors.labelSecondary,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  scopeWrap: { flex: 1, minWidth: 0 },
  swapChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    minHeight: 32,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.hairline,
    backgroundColor: colors.elevated,
  },
  swapChipText: { fontSize: 13, fontWeight: '600', color: colors.label },
  chipPressed: { opacity: 0.8 },
  rhythmHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 44,
    paddingHorizontal: spacing.lg,
  },
  rhythmTitle: { fontSize: 15, fontWeight: '600', color: colors.label },
  rhythmScroll: { flex: 1, minHeight: 0 },
  rhythmContent: { paddingHorizontal: spacing.xl, paddingBottom: spacing.lg, gap: spacing.sm },
  adjustTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.label,
    marginBottom: 2,
  },
  adjustHint: {
    fontSize: 13,
    lineHeight: 18,
    color: colors.labelSecondary,
    paddingVertical: spacing.sm,
  },
  sliderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 36,
  },
  sliderLabel: { width: 64, fontSize: 13, color: colors.labelSecondary },
  slider: { flex: 1, minWidth: 0, height: 36 },
  sliderValue: {
    width: 44,
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'right',
    color: colors.label,
  },
});
