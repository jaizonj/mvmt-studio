import Ionicons from '@expo/vector-icons/Ionicons';
import Slider from '@react-native-community/slider';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { hapticSelection, hapticSuccess } from '../lib/haptics';
import {
  KEYFRAME_EASINGS,
  KEYFRAME_PARAM_SPECS,
  keyframeParamSpec,
  resolveKeyframeParam,
  withKeyframe,
  withoutKeyframe,
  type KeyframeEasing,
  type KeyframeParam,
  type KeyframeTracks,
} from '../lib/keyframes';
import { useTickValue, type TickStore } from '../lib/tickStore';
import { colors, radius, spacing } from '../theme';

/**
 * Keyframes (Scene tab, under the background/person controls):
 * pick a param, scrub to a moment, set a value, tap Add key.
 * Keys live on song frames (region start + playhead), so they
 * stay glued to the song when the cut changes. Minimal by
 * design: param chips, one slider, easing chips, the key list
 * for the selected param with delete. Speed keys step per cut
 * (baked into segment speeds by the editor); the rest animate
 * per frame in the native stage, preview == export.
 */
export function KeyframePanel({
  positionStore,
  fps,
  regionStartFrame,
  tracks,
  baseValues,
  onChange,
}: {
  positionStore: TickStore<number>;
  fps: number;
  regionStartFrame: number;
  tracks: KeyframeTracks | undefined;
  /** Static slider values new keys seed from / resolve over. */
  baseValues: Record<KeyframeParam, number>;
  onChange: (tracks: KeyframeTracks | undefined) => void;
}) {
  const positionSeconds = useTickValue(positionStore);
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const safePosition =
    Number.isFinite(positionSeconds) && positionSeconds > 0 ? positionSeconds : 0;
  const safeRegion = Number.isFinite(regionStartFrame) ? regionStartFrame : 0;
  const songFrame = safeRegion + Math.round(safePosition * safeFps);
  const [param, setParam] = useState<KeyframeParam>('effectIntensity');
  const [easing, setEasing] = useState<KeyframeEasing>('ease-in-out');
  const [draft, setDraft] = useState<{ param: KeyframeParam; value: number } | null>(null);

  const spec = keyframeParamSpec(param);
  const resolved = resolveKeyframeParam(tracks, param, songFrame, baseValues[param]);
  const value = draft?.param === param ? draft.value : resolved;
  const keys = tracks?.[param] ?? [];

  const format = (v: number) =>
    param === 'speed' || param === 'personScale'
      ? `${v.toFixed(2)}x`
      : param === 'edge'
        ? v.toFixed(2)
        : `${Math.round(v * 100)}%`;

  return (
    <View style={styles.root}>
      <Text style={styles.label}>Keyframes</Text>
      <Text style={styles.caption}>
        Scrub to a moment, set a value, add a key. Between keys the
        value eases; speed steps per cut, the rest animate live.
      </Text>
      <View style={styles.chipRow}>
        {KEYFRAME_PARAM_SPECS.map((s) => {
          const selected = s.param === param;
          const count = tracks?.[s.param]?.length ?? 0;
          return (
            <Pressable
              key={s.param}
              onPress={() => {
                hapticSelection();
                setParam(s.param);
                setDraft(null);
              }}
              accessibilityRole="button"
              accessibilityLabel={`Keyframe ${s.label}${count ? `, ${count} keys` : ''}`}
              accessibilityState={{ selected }}
              style={[styles.chip, selected && styles.chipSelected]}>
              <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                {s.label}
                {count ? ` · ${count}` : ''}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <View style={styles.sliderRow}>
        <Text style={styles.sliderLabel}>{spec.label}</Text>
        <Text style={styles.sliderValue}>
          {format(value)} · frame {songFrame}
        </Text>
      </View>
      <Slider
        value={value}
        minimumValue={spec.min}
        maximumValue={spec.max}
        step={spec.step}
        onValueChange={(v) => setDraft({ param, value: v })}
        minimumTrackTintColor={colors.accent}
        maximumTrackTintColor={colors.elevated}
        thumbTintColor={colors.label}
        accessibilityLabel={`${spec.label} keyframe value`}
      />
      <View style={styles.chipRow}>
        {KEYFRAME_EASINGS.map((e) => {
          const selected = e === easing;
          return (
            <Pressable
              key={e}
              onPress={() => {
                hapticSelection();
                setEasing(e);
              }}
              accessibilityRole="button"
              accessibilityLabel={`Easing ${e}`}
              accessibilityState={{ selected }}
              style={[styles.chip, selected && styles.chipSelected]}>
              <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{e}</Text>
            </Pressable>
          );
        })}
      </View>

      <Pressable
        onPress={() => {
          hapticSuccess();
          onChange(
            withKeyframe(tracks, param, {
              frame: songFrame,
              value,
              ...(easing !== 'ease-in-out' ? { easing } : {}),
            }),
          );
        }}
        accessibilityRole="button"
        accessibilityLabel={`Add ${spec.label} keyframe at playhead`}
        style={styles.addButton}>
        <Ionicons name="diamond" size={14} color={colors.onAccent} />
        <Text style={styles.addText}>Add key at playhead</Text>
      </Pressable>

      {keys.length > 0 ? (
        <View style={styles.keyList}>
          {keys.map((key, keyIndex) => (
            <View key={`${key.frame}-${keyIndex}`} style={styles.keyRow}>
              <Ionicons name="diamond-outline" size={13} color={colors.accent} />
              <Text style={styles.keyText}>
                frame {key.frame} · {format(key.value)}
                {key.easing ? ` · ${key.easing}` : ''}
              </Text>
              <Pressable
                onPress={() => {
                  hapticSelection();
                  onChange(withoutKeyframe(tracks, param, key.frame));
                }}
                accessibilityRole="button"
                accessibilityLabel={`Delete ${spec.label} keyframe at frame ${key.frame}`}
                hitSlop={8}>
                <Ionicons name="trash-outline" size={16} color={colors.labelSecondary} />
              </Pressable>
            </View>
          ))}
        </View>
      ) : (
        <Text style={styles.caption}>No {spec.label.toLowerCase()} keys yet — static.</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: spacing.sm, marginTop: spacing.md },
  label: { color: colors.label, fontSize: 13, fontWeight: '600' },
  caption: { color: colors.labelSecondary, fontSize: 12, lineHeight: 16 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  chip: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.elevated,
  },
  chipSelected: { backgroundColor: colors.accent },
  chipText: { color: colors.labelSecondary, fontSize: 12, fontWeight: '600' },
  chipTextSelected: { color: colors.onAccent },
  sliderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  sliderLabel: { color: colors.label, fontSize: 13 },
  sliderValue: { color: colors.labelSecondary, fontSize: 12 },
  addButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    backgroundColor: colors.accent,
    borderRadius: radius.pill,
    paddingVertical: 10,
  },
  addText: { color: colors.onAccent, fontSize: 13, fontWeight: '700' },
  keyList: { gap: spacing.xs },
  keyRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  keyText: { color: colors.label, fontSize: 12, flex: 1 },
});
