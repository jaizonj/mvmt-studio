import Ionicons from '@expo/vector-icons/Ionicons';
import Slider from '@react-native-community/slider';
import { memo, useCallback, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';

import { CALM_SPRING } from './ui/motion';
import { hapticSelection, hapticSnap, hapticTick } from '../lib/haptics';
import {
  IDENTITY_LOOK_PARAMS,
  LOOK_PARAM_RANGES,
  LOOK_PRESETS,
  lookPresetById,
  resolveLookParams,
} from '../lib/looks';
import { useStudio } from '../store/StudioContext';
import { colors, radius, spacing, type as typeScale } from '../theme';
import type { LookParams } from '../types';

/**
 * Look — the Edit screen's grade section (a creative tool, so it
 * lives here, not in Settings). A dropdown-style preset picker over
 * the tasteful catalog in src/lib/looks.ts, plus an Adjust area whose
 * sliders fork per-param overrides onto the stored look.
 *
 * The grade is part of the composition: picking or adjusting here
 * changes the editor's native preview AND the export identically
 * (both requests resolve the same stored look through
 * resolveLookParams). Sliders commit on release — the LyricsPanel
 * pattern — so a drag doesn't rebuild the preview per tick; the
 * picture updates the moment the finger lifts.
 */

const percent = (v: number) => `${Math.round(v * 100)}%`;
const signedPercent = (v: number) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}%`;

const ADJUST_SLIDERS: {
  key: keyof LookParams;
  label: string;
  format: (v: number) => string;
}[] = [
  { key: 'brightness', label: 'Brightness', format: signedPercent },
  { key: 'contrast', label: 'Contrast', format: percent },
  { key: 'saturation', label: 'Saturation', format: percent },
  { key: 'temperature', label: 'Warmth', format: (v) => `${v > 0 ? '+' : ''}${Math.round(v)}` },
  { key: 'sharpen', label: 'Sharpness', format: percent },
  { key: 'vignette', label: 'Vignette', format: percent },
];

/** Memoized: editor playback ticks re-render the screen, but this
 *  panel's only prop is `bare` and its studio context value is
 *  unchanged by a tick — so it bails out instead of rebuilding the
 *  preset list / sliders at 4Hz. */
export const LookPanel = memo(function LookPanel({ bare }: { bare?: boolean }) {
  const studio = useStudio();
  const look = studio.look;
  const preset = lookPresetById(look.presetId);
  const hasOverrides = !!look.overrides && Object.keys(look.overrides).length > 0;
  const isOriginal = preset.id === 'original';

  const [pickerOpen, setPickerOpen] = useState(false);
  const [adjustOpen, setAdjustOpen] = useState(false);

  // The values the Adjust sliders display: the preset scaled by the
  // master intensity, with any forked override winning for its param.
  const baseParams = resolveLookParams({ presetId: look.presetId, intensity: look.intensity }) ??
    IDENTITY_LOOK_PARAMS;
  const displayParam = (key: keyof LookParams): number => look.overrides?.[key] ?? baseParams[key];

  const { setProjectLook } = studio;
  const pickPreset = useCallback(
    (presetId: string) => {
      if (presetId !== look.presetId) hapticSelection();
      // A preset pick keeps the master intensity but drops slider
      // overrides — they belonged to the old preset's character.
      setProjectLook({ presetId, intensity: look.intensity, overrides: undefined });
      setPickerOpen(false);
    },
    [setProjectLook, look.intensity, look.presetId],
  );

  const commitParam = useCallback(
    (key: keyof LookParams, value: number) => {
      setProjectLook({ ...look, overrides: { ...look.overrides, [key]: value } });
    },
    [setProjectLook, look],
  );
  const commitIntensity = useCallback(
    (v: number) => setProjectLook({ ...look, intensity: v }),
    [setProjectLook, look],
  );
  const togglePicker = useCallback(() => setPickerOpen((open) => !open), []);
  const toggleAdjust = useCallback(() => setAdjustOpen((open) => !open), []);

  const body = (
    <View style={styles.panel}>
      {/* When embedded in a CollapsibleSection (Edit consolidation,
          2026-11-13) the section header already carries the title
          and current preset — the panel's own title row is skipped. */}
      {!bare ? (
        <View style={styles.headerRow}>
          <Text style={styles.title}>Look</Text>
          <View style={styles.headerSpacer} />
          <Text style={styles.currentLabel}>
            {preset.name}
            {hasOverrides ? ' · Custom' : ''}
          </Text>
        </View>
      ) : null}
        <Text style={styles.caption}>
          A grade for the whole cut — it&apos;s in the preview above and renders into the export.
        </Text>

        {/* Dropdown-style preset picker: the current choice as a
            tappable row, expanding into the full catalog. */}
        <Pressable
          style={styles.pickerRow}
          onPress={togglePicker}
          accessibilityRole="button"
          accessibilityLabel={`Look preset: ${preset.name}. Tap to change.`}
          accessibilityState={{ expanded: pickerOpen }}>
          <View style={styles.pickerText}>
            <Text style={styles.pickerName}>{preset.name}</Text>
            <Text style={styles.pickerBlurb} numberOfLines={1}>
              {preset.blurb}
            </Text>
          </View>
          <Ionicons name={pickerOpen ? 'chevron-up' : 'chevron-down'} size={18} color={colors.labelSecondary} />
        </Pressable>
        {/* Inline list, not a nested ScrollView: the tab panel
            already scrolls, and a same-direction inner scroller
            trapped the gesture so Adjust below was unreachable
            without starting the drag outside the list. */}
        {pickerOpen ? (
          <View style={styles.presetList}>
            {LOOK_PRESETS.map((candidate) => {
              const selected = candidate.id === preset.id;
              return (
                <Pressable
                  key={candidate.id}
                  style={[styles.presetRow, selected && styles.presetRowSelected]}
                  onPress={() => pickPreset(candidate.id)}
                  accessibilityRole="button"
                  accessibilityLabel={`Use the ${candidate.name} look`}
                  accessibilityState={{ selected }}>
                  <View style={styles.pickerText}>
                    <Text style={[styles.pickerName, selected && styles.presetNameSelected]}>
                      {candidate.name}
                    </Text>
                    <Text style={styles.pickerBlurb} numberOfLines={1}>
                      {candidate.blurb}
                    </Text>
                  </View>
                  {selected ? <Ionicons name="checkmark" size={18} color={colors.accent} /> : null}
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {!isOriginal ? (
          <>
            {/* Sibling pressables, never nested: Reset inside the
                Adjust toggle could also fire the toggle. */}
            <View style={styles.adjustRow}>
              <Pressable
                style={styles.adjustToggle}
                onPress={toggleAdjust}
                accessibilityRole="button"
                accessibilityLabel="Adjust the look"
                accessibilityState={{ expanded: adjustOpen }}>
                <Text style={styles.adjustLabel}>Adjust</Text>
                <Ionicons name={adjustOpen ? 'chevron-up' : 'chevron-down'} size={18} color={colors.labelSecondary} />
              </Pressable>
              {hasOverrides ? (
                <Pressable
                  hitSlop={8}
                  onPress={() => {
                    hapticSelection();
                    studio.setProjectLook({ ...look, overrides: undefined });
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Reset adjustments to the preset">
                  <Text style={styles.resetText}>Reset</Text>
                </Pressable>
              ) : null}
            </View>
            {adjustOpen ? (
              <View style={styles.sliders}>
                <LookSlider
                  label="Intensity"
                  value={look.intensity}
                  minimumValue={0}
                  maximumValue={1}
                  step={0.01}
                  format={percent}
                  onCommit={commitIntensity}
                />
                {ADJUST_SLIDERS.map(({ key, label, format }) => {
                  const range = LOOK_PARAM_RANGES[key];
                  return (
                    <LookSlider
                      key={key}
                      label={label}
                      value={displayParam(key)}
                      minimumValue={range.min}
                      maximumValue={range.max}
                      step={(range.max - range.min) / 100}
                      format={format}
                      paramKey={key}
                      onCommitParam={commitParam}
                    />
                  );
                })}
              </View>
            ) : null}
          </>
        ) : null}
    </View>
  );
  return bare ? body : <View style={styles.section}>{body}</View>;
});

const LookSlider = memo(function LookSlider({
  label,
  value,
  minimumValue,
  maximumValue,
  step,
  format,
  onCommit,
  paramKey,
  onCommitParam,
}: {
  label: string;
  value: number;
  minimumValue: number;
  maximumValue: number;
  step: number;
  format: (v: number) => string;
  onCommit?: (v: number) => void;
  /** Adjust sliders pass their param key + the panel's stable
   *  commitParam instead of a per-key closure, so memo can bail. */
  paramKey?: keyof LookParams;
  onCommitParam?: (key: keyof LookParams, v: number) => void;
}) {
  // Draft pattern (LyricsPanel): the finger owns the value while
  // dragging; the store — and with it the preview rebuild — only
  // hears about the value on release.
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? value;
  // Haptic detents (map §4): last quantized bucket (range/20, i.e.
  // 5%-of-travel steps) seen during this drag; seeded on grab so the
  // first move doesn't tick, cleared on release. Ref math only —
  // no render work per move event.
  const lastDetentRef = useRef<number | null>(null);
  const noteDetent = (v: number) => {
    const range = maximumValue - minimumValue;
    if (range <= 0) return;
    const bucket = Math.round(((v - minimumValue) / range) * 20);
    const last = lastDetentRef.current;
    if (last === null) {
      lastDetentRef.current = bucket;
      return;
    }
    if (bucket === last) return;
    lastDetentRef.current = bucket;
    // Snap feel at the end stops and at zero (centred params like
    // Brightness/Warmth), plain tick elsewhere.
    const atEnd = v <= minimumValue || v >= maximumValue;
    const crossedZero = minimumValue < 0 && maximumValue > 0 && bucket === Math.round(((0 - minimumValue) / range) * 20);
    if (atEnd || crossedZero) hapticSnap();
    else hapticTick();
  };

  // Motion-3 drag affordance: a value bubble rises above the thumb
  // and a teal halo grows around it while dragging. The native
  // community-slider thumb cannot be scaled (tint only), so the halo
  // is the "thumb grows" read — an overlay ring centred on the thumb
  // via the track geometry (thumb diameter inset at both ends).
  // There is no shared slider component, so this lives here in
  // LookPanel per the Motion-3 scope; Lyrics/Mix sliders are untouched.
  const reducedMotion = useReducedMotion();
  const dragProgress = useSharedValue(0);
  const [trackWidth, setTrackWidth] = useState(0);
  const THUMB_DIAMETER = 28;
  const BUBBLE_WIDTH = 64;
  const fraction =
    maximumValue > minimumValue
      ? Math.min(1, Math.max(0, (shown - minimumValue) / (maximumValue - minimumValue)))
      : 0;
  const thumbCenterX =
    trackWidth > 0 ? THUMB_DIAMETER / 2 + fraction * (trackWidth - THUMB_DIAMETER) : 0;
  const bubbleLeft = Math.min(
    Math.max(0, thumbCenterX - BUBBLE_WIDTH / 2),
    Math.max(0, trackWidth - BUBBLE_WIDTH),
  );

  const bubbleStyle = useAnimatedStyle(() => ({
    opacity: dragProgress.value,
    transform: [
      { translateY: reducedMotion ? 0 : (1 - dragProgress.value) * 6 },
      { scale: reducedMotion ? 1 : 0.92 + 0.08 * dragProgress.value },
    ],
  }));
  const haloStyle = useAnimatedStyle(() => ({
    opacity: dragProgress.value,
    transform: [{ scale: reducedMotion ? 1 : 0.7 + 0.45 * dragProgress.value }],
  }));

  const setDragging = (dragging: boolean) => {
    dragProgress.value = reducedMotion
      ? dragging
        ? 1
        : 0
      : withSpring(dragging ? 1 : 0, CALM_SPRING);
  };

  return (
    <View>
      <View style={styles.sliderLabelRow}>
        <Text style={styles.sliderLabel}>{label}</Text>
        <Text style={styles.sliderValue}>{format(shown)}</Text>
      </View>
      <View
        style={styles.sliderWrap}
        onLayout={(e) => setTrackWidth(e.nativeEvent.layout.width)}>
        <Slider
          value={shown}
          minimumValue={minimumValue}
          maximumValue={maximumValue}
          step={step}
          onValueChange={(v) => {
            noteDetent(v);
            setDraft(v);
          }}
          onSlidingStart={() => {
            lastDetentRef.current = null;
            setDragging(true);
          }}
          onSlidingComplete={(v) => {
            setDragging(false);
            lastDetentRef.current = null;
            // Commit-on-release tap (map §3.6), only if it moved.
            if (v !== value) hapticSelection();
            if (paramKey && onCommitParam) onCommitParam(paramKey, v);
            else onCommit?.(v);
            setDraft(null);
          }}
          minimumTrackTintColor={colors.accent}
          maximumTrackTintColor={colors.elevated}
          thumbTintColor={colors.label}
          accessibilityLabel={label}
        />
        {trackWidth > 0 ? (
          <>
            <Animated.View
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={[styles.sliderHalo, { left: thumbCenterX - 17 }, haloStyle]}
            />
            <Animated.View
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={[styles.sliderBubble, { left: bubbleLeft, width: BUBBLE_WIDTH }, bubbleStyle]}>
              <Text style={styles.sliderBubbleText}>{format(shown)}</Text>
            </Animated.View>
          </>
        ) : null}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  section: { paddingHorizontal: spacing.xl, marginTop: spacing.md },
  panel: { gap: spacing.sm },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  headerSpacer: { flex: 1 },
  title: { ...typeScale.headline, color: colors.label, fontSize: 19 },
  currentLabel: { ...typeScale.footnote, color: colors.labelSecondary },
  caption: { ...typeScale.footnote, color: colors.labelSecondary, lineHeight: 18 },
  pickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.separator,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    minHeight: 52,
  },
  pickerText: { flex: 1, gap: 1 },
  pickerName: { ...typeScale.subhead, color: colors.label, fontWeight: '600' },
  presetNameSelected: { color: colors.label },
  pickerBlurb: { ...typeScale.footnote, color: colors.labelSecondary },
  presetList: {
    backgroundColor: colors.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.separator,
    borderRadius: radius.md,
    paddingVertical: spacing.xs,
  },
  presetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    minHeight: 48,
  },
  presetRowSelected: { backgroundColor: colors.elevated },
  adjustRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 36,
  },
  adjustToggle: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 36,
  },
  adjustLabel: { ...typeScale.subhead, color: colors.label, fontWeight: '600', flex: 1 },
  resetText: { ...typeScale.footnote, color: colors.accent, fontWeight: '600' },
  sliders: { gap: spacing.xs },
  sliderLabelRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sliderLabel: { ...typeScale.subhead, color: colors.label },
  sliderValue: { ...typeScale.subhead, color: colors.labelSecondary, fontVariant: ['tabular-nums'] },
  // Motion-3 bubble/halo overlays: absolutely positioned so showing
  // them never shifts the panel layout; the bubble floats up over
  // the label row for the duration of the drag only.
  sliderWrap: { position: 'relative' },
  sliderHalo: {
    position: 'absolute',
    top: '50%',
    marginTop: -17,
    width: 34,
    height: 34,
    borderRadius: radius.pill,
    borderWidth: 2,
    borderColor: colors.accent,
    backgroundColor: colors.accentDim,
    zIndex: 1,
  },
  sliderBubble: {
    position: 'absolute',
    bottom: '50%',
    marginBottom: 20,
    alignItems: 'center',
    backgroundColor: colors.elevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.separator,
    borderRadius: radius.pill,
    paddingVertical: 4,
    zIndex: 2,
  },
  sliderBubbleText: {
    ...typeScale.subhead,
    color: colors.label,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
});
