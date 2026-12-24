import Slider from '@react-native-community/slider';
import { useRef, useState } from 'react';
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';

import {
  ASPECT_OPTIONS,
  PERSON_SCALE_MAX,
  PERSON_SCALE_MIN,
  safeZoneInsets,
} from '../lib/framing';
import { hapticSelection, hapticSnap, hapticTick } from '../lib/haptics';
import { useStudio } from '../store/StudioContext';
import { colors, radius, spacing } from '../theme';
import type { AspectRatioId, ProjectFraming } from '../types';
import { SegmentedControl } from './SegmentedControl';

/**
 * Frame controls (dark pro-editor, simple): aspect chips with mini
 * frame icons, person scale, background fit, guides toggle.
 * Editor shows the full panel; Export shows the chips only
 * (`compact`) — same stored project framing either way.
 * Person drag/pinch lives on the editor preview while Frame is open.
 */
export function AspectChips({
  value,
  onChange,
}: {
  value: AspectRatioId;
  onChange: (aspect: AspectRatioId) => void;
}) {
  return (
    <View style={styles.chipRow} accessibilityLabel="Aspect ratio">
      {ASPECT_OPTIONS.map((option) => {
        const selected = option.id === value;
        // Mini frame icon: fit the ratio in a 22pt box.
        const w = option.ratio >= 1 ? 22 : Math.max(7, 22 * option.ratio);
        const h = option.ratio >= 1 ? Math.max(7, 22 / option.ratio) : 22;
        return (
          <Pressable
            key={option.id}
            onPress={() => {
              if (!selected) hapticSelection();
              onChange(option.id);
            }}
            accessibilityRole="button"
            accessibilityLabel={`${option.label} aspect`}
            accessibilityState={{ selected }}
            style={[styles.chip, selected && styles.chipSelected]}>
            <View style={styles.frameIconBox}>
              <View
                style={[
                  styles.frameIcon,
                  { width: w, height: h },
                  selected && styles.frameIconSelected,
                ]}
              />
            </View>
            <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function AspectPanel({ compact = false }: { compact?: boolean }) {
  const studio = useStudio();
  const framing = studio.framing;
  const [scaleDraft, setScaleDraft] = useState<number | null>(null);
  const scale = scaleDraft ?? framing.personScale;
  const moved = framing.personOffsetX !== 0 || framing.personOffsetY !== 0;
  // Person-scale haptic detents (map §4): 5%-of-travel buckets,
  // snap at the end stops and at 100% (the default), tick elsewhere.
  const lastDetentRef = useRef<number | null>(null);
  const noteScaleDetent = (v: number) => {
    const range = PERSON_SCALE_MAX - PERSON_SCALE_MIN;
    if (range <= 0) return;
    const bucket = Math.round(((v - PERSON_SCALE_MIN) / range) * 20);
    const last = lastDetentRef.current;
    if (last === null) {
      lastDetentRef.current = bucket;
      return;
    }
    if (bucket === last) return;
    lastDetentRef.current = bucket;
    const atEnd = v <= PERSON_SCALE_MIN || v >= PERSON_SCALE_MAX;
    const atDefault = bucket === Math.round(((1 - PERSON_SCALE_MIN) / range) * 20);
    if (atEnd || atDefault) hapticSnap();
    else hapticTick();
  };

  return (
    <View>
      <AspectChips value={framing.aspect} onChange={(aspect) => studio.setFraming({ aspect })} />
      {compact ? null : (
        <>
          <View style={styles.sliderBlock}>
            <View style={styles.sliderLabelRow}>
              <Text style={styles.label}>Person size</Text>
              <Text style={styles.value}>{Math.round(scale * 100)}%</Text>
            </View>
            <Slider
              value={scale}
              minimumValue={PERSON_SCALE_MIN}
              maximumValue={PERSON_SCALE_MAX}
              step={0.01}
              onValueChange={(v) => {
                noteScaleDetent(v);
                setScaleDraft(v);
              }}
              onSlidingStart={() => {
                lastDetentRef.current = null;
              }}
              onSlidingComplete={(personScale) => {
                lastDetentRef.current = null;
                if (personScale !== framing.personScale) hapticSelection();
                studio.setFraming({ personScale });
                setScaleDraft(null);
              }}
              minimumTrackTintColor={colors.accent}
              maximumTrackTintColor={colors.elevated}
              thumbTintColor={colors.label}
              accessibilityLabel="Person size"
            />
            <Text style={styles.caption}>
              Drag on the preview to move the person, pinch to resize.
            </Text>
          </View>

          <Text style={[styles.label, styles.sectionLabel]}>Background</Text>
          <SegmentedControl
            options={[
              { value: 'fill' as const, label: 'Fill frame' },
              { value: 'fit' as const, label: 'Fit whole' },
            ]}
            value={framing.backgroundFit}
            onChange={(v) =>
              studio.setFraming({ backgroundFit: v as ProjectFraming['backgroundFit'] })
            }
            accessibilityLabel="Background fit"
          />

          <View style={styles.toggleRow}>
            <Text style={styles.label}>Guides &amp; safe zones</Text>
            <Switch
              value={framing.showGuides}
              onValueChange={(showGuides) => {
                hapticSelection();
                studio.setFraming({ showGuides });
              }}
              trackColor={{ true: colors.accent, false: colors.elevated }}
              thumbColor={colors.label}
              accessibilityLabel="Guides and safe zones"
            />
          </View>
          {moved || framing.personScale !== 1 ? (
            <Pressable
              onPress={() => {
                hapticSelection();
                studio.setFraming({ personScale: 1, personOffsetX: 0, personOffsetY: 0 });
              }}
              accessibilityRole="button"
              accessibilityLabel="Reset person position and size"
              style={styles.resetButton}>
              <Text style={styles.resetText}>Reset person</Text>
            </Pressable>
          ) : null}
        </>
      )}
    </View>
  );
}

/**
 * Framing guides over a preview: rule-of-thirds + safe-zone inset
 * (platform chrome area shaded at the edges). Preview-only —
 * never part of the render. `draft` shows the person centre marker
 * while dragging/pinching, before the commit rebuilds the preview.
 */
export function FramingGuides({
  framing,
  draft,
}: {
  framing: ProjectFraming;
  draft?: Partial<ProjectFraming> | null;
}) {
  if (!framing.showGuides && !draft) return null;
  const safe = safeZoneInsets(framing.aspect);
  const pct = (v: number) => `${v * 100}%` as const;
  const markerX = 0.5 + (draft?.personOffsetX ?? framing.personOffsetX);
  const markerY = 0.5 + (draft?.personOffsetY ?? framing.personOffsetY);
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {/* Thirds */}
      {[1 / 3, 2 / 3].map((f) => (
        <View key={`v${f}`} style={[styles.guideV, { left: pct(f) }]} />
      ))}
      {[1 / 3, 2 / 3].map((f) => (
        <View key={`h${f}`} style={[styles.guideH, { top: pct(f) }]} />
      ))}
      {/* Safe zone */}
      <View
        style={[
          styles.safeZone,
          {
            top: pct(safe.top),
            right: pct(safe.right),
            bottom: pct(safe.bottom),
            left: pct(safe.left),
          },
        ]}
      />
      <Text style={[styles.safeLabel, { top: pct(safe.top), left: pct(safe.left) }]}>SAFE</Text>
      {draft ? (
        <View
          style={[
            styles.personMarker,
            { left: pct(markerX), top: pct(markerY) },
          ]}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  chipRow: { flexDirection: 'row', gap: spacing.sm },
  chip: {
    flex: 1,
    alignItems: 'center',
    gap: 4,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: 'transparent',
    minHeight: 56,
    justifyContent: 'center',
  },
  chipSelected: { borderColor: colors.accent, backgroundColor: colors.accentDim },
  frameIconBox: { width: 22, height: 22, alignItems: 'center', justifyContent: 'center' },
  frameIcon: { borderWidth: 1.5, borderColor: colors.labelSecondary, borderRadius: 2 },
  frameIconSelected: { borderColor: colors.accent },
  chipText: { fontSize: 12, fontWeight: '600', color: colors.labelSecondary },
  chipTextSelected: { color: colors.label },
  sliderBlock: { marginTop: spacing.lg },
  sliderLabelRow: { flexDirection: 'row', justifyContent: 'space-between' },
  label: { fontSize: 15, color: colors.label },
  sectionLabel: { marginTop: spacing.lg, marginBottom: spacing.xs },
  value: { fontSize: 13, color: colors.labelSecondary, fontVariant: ['tabular-nums'] },
  caption: { fontSize: 13, color: colors.labelSecondary, marginTop: spacing.xs, lineHeight: 17 },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 48,
    marginTop: spacing.md,
  },
  resetButton: { alignSelf: 'flex-start', paddingVertical: spacing.sm },
  resetText: { fontSize: 14, fontWeight: '600', color: colors.accent },
  guideV: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255,255,255,0.35)',
  },
  guideH: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255,255,255,0.35)',
  },
  safeZone: {
    position: 'absolute',
    borderWidth: 1,
    borderColor: 'rgba(0,194,209,0.8)',
    borderStyle: 'dashed',
    borderRadius: 4,
  },
  safeLabel: {
    position: 'absolute',
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 1,
    color: 'rgba(0,194,209,0.9)',
    marginTop: 3,
    marginLeft: 5,
  },
  personMarker: {
    position: 'absolute',
    width: 18,
    height: 18,
    marginLeft: -9,
    marginTop: -9,
    borderRadius: 9,
    borderWidth: 2,
    borderColor: colors.accent,
    backgroundColor: 'rgba(0,194,209,0.25)',
  },
});
