import Ionicons from '@expo/vector-icons/Ionicons';
import Slider from '@react-native-community/slider';
import { LinearGradient } from 'expo-linear-gradient';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';

import {
  MAX_TRANSITION_DURATION_FRAMES,
  MIN_TRANSITION_DURATION_FRAMES,
  transitionBackgroundMode,
  transitionDirection,
  transitionIntensity,
  type EdlSegmentTransition,
  type TransitionDirection,
} from '../lib/edl';
import {
  TRANSITION_CATALOG,
  getTransition,
  transitionIdForStoredKind,
  transitionStatusNote,
  type TransitionFamily,
  type TransitionId,
} from '../lib/transitions';
import { hapticSelection, hapticTick } from '../lib/haptics';
import { colors, radius, spacing, type as typeScale } from '../theme';
import { SegmentedControl } from './SegmentedControl';
import { Sheet } from './Sheet';

/**
 * Transition inspector — tap the pill between two cuts in the
 * timeline and this sheet edits that ONE boundary
 * (docs/TRANSITION-ENGINE.md §10, dark pro-editor skin):
 *
 * - Catalog grid (Cut + Classic / Music / Masked) with a diagram
 *   thumbnail + name per transition. All 32 kinds render today
 *   (transitions.ts audit); a future 'designed' kind is badged
 *   PREVIEW here and its fallback disclosed under the name —
 *   never offered as if it renders. Conditional kinds (masked,
 *   approximations) show their renderNote the same way.
 * - Duration slider in FRAMES (the EDL grid) with beat presets,
 *   Intensity slider (not for dip/dissolve — duration is their
 *   control), Direction only when native consumes it, primary
 *   catalog params in catalog order — enums as segmented controls
 *   (dip colour, spin direction, iris shape…), numerics as
 *   sliders from the catalog spec (gamma, hold, turns, slices…)
 *   — focal + motion-blur sliders where the kernel reads them.
 *   Inert catalog params (transitions.ts nativeParams) get NO
 *   control here; catalog `intensity` rides the universal slider
 *   and whip-pan `blur` the motion-blur slider, never duplicated.
 * - Background continuity: Stable location vs With clip.
 * - Location jump-cut on the beat toggle.
 * - Auto Mode toggle: delegates to the editor hook, which commits
 *   the feature-scored pick (transitionAuto.ts) for this boundary
 *   — the sheet never flips a bare `auto` flag. Apply to all
 *   copies a manual boundary, or feature-picks every boundary
 *   when this one is Auto.
 *
 * The sheet is a pure editor over `EdlSegmentTransition`: every
 * change calls `onChange` with the full next object (or undefined
 * for a plain hard cut with no boundary settings) and the editor
 * commits it through the normal undoable EDL path. Sliders commit
 * on release so a drag is one undo step, not fifty.
 */

type IconName = React.ComponentProps<typeof Ionicons>['name'];

/** Diagram glyph per catalog id — drawn over the A→B thumbnail. */
const KIND_ICONS: Record<TransitionId, IconName> = {
  'cross-dissolve': 'layers-outline',
  dip: 'contrast-outline',
  'whip-pan': 'swap-horizontal-outline',
  'zoom-blur': 'expand-outline',
  spin: 'refresh-outline',
  slide: 'arrow-forward-outline',
  push: 'chevron-forward-outline',
  wipe: 'scan-outline',
  iris: 'radio-button-on-outline',
  glitch: 'flash-outline',
  'rgb-split': 'color-filter-outline',
  'film-burn': 'flame-outline',
  'light-leak': 'sunny-outline',
  'morph-warp': 'water-outline',
  kaleidoscope: 'grid-outline',
  pixelate: 'apps-outline',
  swirl: 'sync-outline',
  'page-curl': 'document-outline',
  'beat-drop-zoom': 'pulse-outline',
  'bass-shake': 'volume-high-outline',
  'lyric-swipe': 'text-outline',
  'strobe-cut': 'flash',
  'flash-burst': 'flash',
  'split-wipe': 'scan-outline',
  'vinyl-spin': 'disc-outline',
  'tape-rewind': 'play-back-outline',
  'neon-trail': 'sparkles-outline',
  'mirror-flip': 'copy-outline',
  'prism-split': 'triangle-outline',
  'echo-ghost': 'albums-outline',
  'tempo-ramp': 'speedometer-outline',
  shutter: 'camera-outline',
  'occlusion-wipe': 'person-outline',
  'location-jump-cut': 'location-outline',
  // Creative batch 2026-12-26 (transitions.ts CREATIVE_TRANSITION_IDS).
  'outline-flash': 'sunny-outline',
  'hearts-burst': 'heart-outline',
  'freeze-ghost': 'snow-outline',
  'scribble-wipe': 'create-outline',
  'clone-split': 'people-outline',
  'inset-zoom': 'contract-outline',
  silhouette: 'person',
  'photo-polaroid': 'image-outline',
  'photo-stamp': 'ticket-outline',
  'photo-stack': 'albums-outline',
  'torn-paper': 'cut-outline',
  'sticker-peel': 'layers-outline',
  'chalk-sketch': 'pencil-outline',
  'ink-splash': 'water-outline',
  'halftone-dissolve': 'grid-outline',
  'neon-trace': 'trail-sign-outline',
  'mirror-shard': 'diamond-outline',
  'film-strip': 'film-outline',
  'spray-stencil': 'color-wand-outline',
  'echo-step-print': 'footsteps-outline',
  // Catalog expansion batch (transitions.ts): icons for the new ids.
  'clock-wipe': 'time-outline',
  blinds: 'list-outline',
  checkerboard: 'grid-outline',
  'heart-wipe': 'heart-outline',
  'star-wipe': 'star-outline',
  'diagonal-slide': 'trending-up-outline',
  'stretch-squeeze': 'resize-outline',
  roll: 'refresh-circle-outline',
  'bounce-drop': 'arrow-down-circle-outline',
  swing: 'git-compare-outline',
  'door-split': 'enter-outline',
  'zoom-rotate': 'scan-circle-outline',
  'tv-off': 'tv-outline',
  'confetti-burst': 'sparkles-outline',
  'bokeh-dissolve': 'aperture-outline',
  'smoke-dissolve': 'cloud-outline',
  ripple: 'radio-outline',
  'fisheye-warp': 'eye-outline',
  'cube-fold': 'cube-outline',
  'gradient-blur-wipe': 'contrast-outline',
};

const FAMILY_LABELS: { family: TransitionFamily; label: string }[] = [
  { family: 'classic', label: 'Classic' },
  { family: 'music', label: 'Music' },
  { family: 'masked', label: 'Masked · background' },
];

/** Catalog pre-grouped by family at module load: the catalog is
 *  static, so re-filtering all entries per family on every sheet
 *  render (slider commits, toggles) was pure waste. Order inside
 *  each family is catalog order, exactly as the filter produced. */
const CATALOG_BY_FAMILY = FAMILY_LABELS.map(({ family, label }) => ({
  family,
  label,
  entries: TRANSITION_CATALOG.filter((e) => e.family === family),
}));

const DIRECTION_OPTIONS: { value: TransitionDirection; label: string }[] = [
  { value: 'left', label: '← Left' },
  { value: 'right', label: 'Right →' },
  { value: 'up', label: '↑ Up' },
  { value: 'down', label: '↓ Down' },
];

const CONTINUITY_OPTIONS = [
  { value: 'continuity', label: 'Stable location' },
  { value: 'with-clip', label: 'With clip' },
] as const;

const SWITCH_TRACK = { true: colors.accent, false: colors.elevated } as const;

/** Dip through-colour presets (stored as colorHex; black/white
 *  are the catalog `color` param and clear colorHex). */
const DIP_COLOR_SWATCHES = ['#0CA6B5', '#E5484D', '#F5A623', '#7C5CFF', '#FF6FA5'] as const;
const DIP_THROUGH_OPTIONS = [
  { value: 'black', label: 'Black' },
  { value: 'white', label: 'White' },
  { value: 'color', label: 'Colour' },
] as const;

/** Kinds whose kernel reads descriptor focalX/focalY as pivot. */
const FOCAL_KINDS: readonly TransitionId[] = [
  'iris', 'zoom-blur', 'spin', 'swirl', 'pixelate', 'prism-split',
  'kaleidoscope', 'morph-warp', 'beat-drop-zoom', 'tempo-ramp',
];
/** Kinds whose kernel reads descriptor motionBlur. */
const MOTION_BLUR_KINDS: readonly TransitionId[] = ['whip-pan', 'zoom-blur', 'spin'];

const prettyEnum = (value: string): string =>
  value.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** Readout for a primary numeric param: % for 0..1 strengths,
 *  degrees for angles, plain trimmed number otherwise. */
function formatParamValue(key: string, min: number, max: number, value: number): string {
  if (key === 'angle') return `${Math.round(value)}°`;
  if (min >= 0 && max <= 1) return `${Math.round(value * 100)}%`;
  return `${Math.round(value * 100) / 100}`;
}

/** Snap a slider commit to the catalog step (no float dust in EDL). */
function snapParamValue(value: number, min: number, max: number, step: number): number {
  const snapped = Math.round(value / step) * step;
  const decimals = Math.min(4, Math.max(0, -Math.floor(Math.log10(step))));
  return Math.min(max, Math.max(min, Number(snapped.toFixed(decimals))));
}

/** Drop undefined keys so stored transitions stay sparse. */
function clean(t: EdlSegmentTransition): EdlSegmentTransition {
  const out: Record<string, unknown> = { ...t };
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out as unknown as EdlSegmentTransition;
}

export interface TransitionInspectorProps {
  visible: boolean;
  onClose: () => void;
  /** e.g. "Cut 2 → Cut 3". */
  boundaryLabel: string;
  /** Sanitised stored transition for this boundary, if any. */
  transition: EdlSegmentTransition | undefined;
  /** Catalog id that renders (Auto applied), or 'none'. */
  resolvedKind: TransitionId | 'none';
  /** EDL frame rate — duration readout + beat presets. */
  fps: number;
  /** Total boundaries in the cut (for Apply to all). */
  boundaryCount: number;
  /** Either neighbouring take carries a background location. */
  hasBackground: boolean;
  /** Deterministic seed for a freshly applied transition. */
  seed: number;
  onChange: (next: EdlSegmentTransition | undefined) => void;
  onApplyToAll: () => void;
  /**
   * Auto Mode toggle. The editor owns the feature scorer + EDL
   * context: turning on commits the scored pick for this
   * boundary, turning off keeps the resolved kind as manual.
   */
  onAutoChange: (on: boolean) => void;
}

export const TransitionInspector = memo(function TransitionInspector({
  visible,
  onClose,
  boundaryLabel,
  transition: t,
  resolvedKind,
  fps,
  boundaryCount,
  hasBackground,
  seed,
  onChange,
  onApplyToAll,
  onAutoChange,
}: TransitionInspectorProps) {
  const auto = t?.auto === true;
  const storedId = t ? transitionIdForStoredKind(t.kind) : undefined;
  const selectedId: TransitionId | 'none' = auto ? resolvedKind : (storedId ?? 'none');
  const entry = selectedId === 'none' ? null : getTransition(selectedId);
  const backgroundMode = transitionBackgroundMode(t);
  const jumpOnBeat = t?.locationJumpCutOnBeat === true || backgroundMode === 'background-cut';
  // Direction control only where native consumes a left/right/
  // up/down travel direction. Enum directions (zoom in/out, spin
  // clockwise…) render as primary enum params below instead.
  const directionSpec = entry?.params.find((p) => p.key === 'direction');
  const directional =
    !!entry &&
    !!directionSpec?.options?.every((o) => ['left', 'right', 'up', 'down'].includes(o)) &&
    entry.nativeParams.includes('direction');
  // Primary catalog params native actually reads, in catalog
  // order: enums render as segmented controls, numerics as
  // sliders (transitions audit P1 — 38 numeric primaries were
  // defaults-only). Excluded: dip colour (own control below),
  // travel direction (own control), catalog `intensity` (the
  // universal Intensity slider shadows it), and `blur` on
  // motion-blur kinds (the Motion blur slider owns it).
  const primaryParams = (entry?.params ?? []).filter(
    (p) =>
      (p.kind === 'enum' || p.kind === 'number') &&
      p.primary &&
      entry?.nativeParams.includes(p.key) &&
      !(p.key === 'direction' && directional) &&
      !(entry?.id === 'dip' && p.key === 'color') &&
      p.key !== 'intensity' &&
      !(p.key === 'blur' && entry !== null && MOTION_BLUR_KINDS.includes(entry.id)),
  );
  const statusNote = entry ? transitionStatusNote(entry) : undefined;
  const dipThrough = t?.colorHex
    ? 'color'
    : t?.params?.color === 'white'
      ? 'white'
      : 'black';
  const minFrames = entry?.minDurationFrames ?? MIN_TRANSITION_DURATION_FRAMES;
  const maxFrames = entry?.maxDurationFrames ?? MAX_TRANSITION_DURATION_FRAMES;
  // Clamp to the RESOLVED kind's range: a legacy Auto boundary can
  // store a duration legal for its manual kind but not the pick.
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const storedDuration =
    t?.durationFrames !== undefined && Number.isFinite(t.durationFrames)
      ? t.durationFrames
      : (entry?.defaultDurationFrames ?? 12);
  const durationFrames = Math.min(maxFrames, Math.max(minFrames, storedDuration));

  const base: EdlSegmentTransition = t ?? { kind: 'none', durationFrames };

  const pickKind = (id: TransitionId | 'none') => {
    if (id !== selectedId || auto) hapticSelection();
    if (id === 'none') {
      const next = clean({ ...base, kind: 'none', auto: undefined, autoScored: undefined });
      // A plain hard cut with no boundary settings stores nothing.
      const plain =
        !next.backgroundMode && !next.locationJumpCutOnBeat && !next.params;
      onChange(plain ? undefined : next);
      return;
    }
    const def = getTransition(id);
    const params: Record<string, number | string | boolean> = {};
    for (const spec of def.params) {
      const v = base.params?.[spec.key];
      if (v === undefined) continue;
      // Carry only values valid for the NEW kind: a same-key param
      // can mean something else there (travel direction 'left'
      // into spin's clockwise/counter, a wider numeric range) and
      // left the inspector showing an unselectable value.
      if (spec.kind === 'enum') {
        if (typeof v === 'string' && spec.options?.includes(v)) params[spec.key] = v;
      } else if (spec.kind === 'number') {
        if (typeof v === 'number' && Number.isFinite(v)) {
          params[spec.key] = Math.min(spec.max ?? v, Math.max(spec.min ?? v, v));
        }
      } else if (typeof v === 'boolean') {
        params[spec.key] = v;
      }
    }
    onChange(
      clean({
        ...base,
        kind: id,
        auto: undefined,
        autoScored: undefined,
        // Dip colour belongs to dip; don't leak it into kinds
        // whose kernel would read it as a flash/burn tint.
        colorHex: id === 'dip' ? base.colorHex : undefined,
        durationFrames:
          t && t.kind !== 'none'
            ? Math.min(def.maxDurationFrames, Math.max(def.minDurationFrames, t.durationFrames))
            : def.defaultDurationFrames,
        params: Object.keys(params).length > 0 ? params : undefined,
        seed: base.seed ?? seed,
      }),
    );
  };

  // Stable tile dispatcher: pickKind closes over this render's
  // base/selectedId/auto, so handing tiles `() => pickKind(id)`
  // minted a new onPress per tile per render and defeated
  // CatalogTile's memo for the whole grid. Tiles now get this
  // one stable callback plus their primitive kind id; the ref
  // (refreshed every render, house pattern) always runs the
  // latest pickKind, so behaviour is identical.
  const pickKindRef = useRef(pickKind);
  useEffect(() => {
    pickKindRef.current = pickKind;
  });
  const onPickKind = useCallback((id: TransitionId | 'none') => {
    pickKindRef.current(id);
  }, []);

  // Auto is scored in the editor (it owns the EDL + song features):
  // on = commit the feature-scored pick, off = keep that pick as
  // the manual kind. Never a bare flag flip from the sheet.
  const setAuto = (on: boolean) => {
    hapticSelection();
    onAutoChange(on);
  };

  const setContinuity = (value: string) => {
    // Choosing a continuity mode ends the jump-cut: the location
    // either holds / travels with the clip, or jumps — not both.
    if (value === 'continuity') {
      onChange(clean({ ...base, backgroundMode: 'continuity', locationJumpCutOnBeat: undefined }));
    } else {
      onChange(
        clean({
          ...base,
          backgroundMode:
            entry && entry.defaultBackgroundMode !== 'with-clip' ? 'with-clip' : undefined,
          locationJumpCutOnBeat: undefined,
        }),
      );
    }
  };

  const setJumpOnBeat = (on: boolean) => {
    hapticSelection();
    if (on) {
      onChange(clean({ ...base, backgroundMode: 'background-cut', locationJumpCutOnBeat: true }));
    } else {
      onChange(
        clean({
          ...base,
          backgroundMode:
            entry && entry.defaultBackgroundMode === 'background-cut' ? 'with-clip' : undefined,
          locationJumpCutOnBeat: undefined,
        }),
      );
    }
  };

  // Assumed 120 BPM grid — tempo is not measured anywhere in the app
  // yet (src/lib/analysis.ts DEFAULT_BPM), so every beat-labelled
  // control below discloses the assumption in its UI copy (critic P1-5).
  // One beat at 120 BPM is 0.5s = fps/2 frames, so these presets are
  // 1/2/4 beats — they were previously labelled ½/1/2, understating
  // every duration by 2×. Labels fixed, durations unchanged.
  const beatFrames = Math.max(1, Math.round(safeFps / 2)); // 1 beat at assumed 120 BPM
  const beatPresets = [
    { label: '1 beat', frames: beatFrames },
    { label: '2 beats', frames: beatFrames * 2 },
    { label: '4 beats', frames: beatFrames * 4 },
  ].filter((p) => p.frames >= minFrames && p.frames <= maxFrames);

  return (
    <Sheet visible={visible} onClose={onClose} title="Transition">
      <ScrollView showsVerticalScrollIndicator={false} style={styles.scroll}>
        <Text style={styles.boundaryLabel}>{boundaryLabel}</Text>

        {/* Catalog grid */}
        <View style={styles.grid}>
          <CatalogTile
            kindId="none"
            name="Cut"
            icon="cut-outline"
            selected={selectedId === 'none' && !auto}
            onPickKind={onPickKind}
          />
          {CATALOG_BY_FAMILY.map(({ family, label, entries }) => (
            <View key={family} style={styles.familyBlock}>
              <Text style={styles.familyLabel}>{label}</Text>
              <View style={styles.grid}>
                {entries.map((e) => (
                  <CatalogTile
                    key={e.id}
                    kindId={e.id}
                    name={e.name}
                    icon={KIND_ICONS[e.id]}
                    selected={selectedId === e.id}
                    autoPick={auto && selectedId === e.id}
                    preview={e.kernelStatus === 'designed'}
                    onPickKind={onPickKind}
                  />
                ))}
              </View>
            </View>
          ))}
        </View>

        <Text style={styles.selectedName}>
          {auto ? `Auto · ${entry ? entry.name : 'Cut'}` : entry ? entry.name : 'Cut'}
        </Text>
        <Text style={styles.caption}>
          {entry
            ? entry.blurb
            : auto
              ? 'MVMT kept this a hard cut — it fits the music here. Pick any tile to take over.'
              : 'Hard cut — the picture switches instantly. Boundary settings below still apply.'}
        </Text>
        {statusNote ? <Text style={styles.statusNote}>{statusNote}</Text> : null}

        {entry ? (
          <>
            <InspectorSlider
              label="Duration"
              value={durationFrames}
              minimumValue={minFrames}
              maximumValue={maxFrames}
              step={1}
              format={(v) => `${Math.round(v)}f · ${(v / safeFps).toFixed(2)}s`}
              onCommit={(v) => onChange(clean({ ...base, durationFrames: Math.round(v) }))}
            />
            {beatPresets.length > 0 ? (
              <>
                <View style={styles.presetRow}>
                  {beatPresets.map((p) => (
                    <Pressable
                      key={p.label}
                      onPress={() => { if (durationFrames !== p.frames) hapticSelection(); onChange(clean({ ...base, durationFrames: p.frames })); }}
                      accessibilityRole="button"
                      accessibilityState={{ selected: durationFrames === p.frames }}
                      accessibilityLabel={`Duration ${p.label} at assumed 120 BPM, ${p.frames} frames`}
                      style={[styles.presetChip, durationFrames === p.frames && styles.presetChipActive]}>
                      <Text
                        style={[
                          styles.presetChipText,
                          durationFrames === p.frames && styles.presetChipTextActive,
                        ]}>
                        {p.label} · {p.frames}f
                      </Text>
                    </Pressable>
                  ))}
                </View>
                <Text style={styles.caption}>
                  Beat lengths assume 120 BPM — your song&apos;s tempo isn&apos;t measured yet.
                </Text>
              </>
            ) : null}
            {entry.id === 'dip' || entry.id === 'cross-dissolve' ? null : (
              <InspectorSlider
                label="Intensity"
                value={transitionIntensity(t)}
                minimumValue={0}
                maximumValue={1}
                step={0.01}
                format={(v) => `${Math.round(v * 100)}%`}
                onCommit={(v) => onChange(clean({ ...base, intensity: v }))}
              />
            )}
            {entry.id === 'dip' ? (
              <>
                <Text style={styles.controlLabel}>Through</Text>
                <SegmentedControl
                  options={DIP_THROUGH_OPTIONS}
                  value={dipThrough}
                  onChange={(v) => {
                    hapticSelection();
                    if (v === 'color') {
                      onChange(
                        clean({
                          ...base,
                          colorHex: base.colorHex ?? DIP_COLOR_SWATCHES[0],
                          params: { ...base.params, color: 'black' },
                        }),
                      );
                    } else {
                      onChange(
                        clean({
                          ...base,
                          colorHex: undefined,
                          params: { ...base.params, color: String(v) },
                        }),
                      );
                    }
                  }}
                  accessibilityLabel="Dip through black, white, or a colour"
                />
                {dipThrough === 'color' ? (
                  <View style={styles.swatchRow}>
                    {DIP_COLOR_SWATCHES.map((hex) => (
                      <Pressable
                        key={hex}
                        onPress={() => {
                          if (t?.colorHex !== hex) hapticSelection();
                          onChange(clean({ ...base, colorHex: hex }));
                        }}
                        accessibilityRole="button"
                        accessibilityState={{ selected: t?.colorHex === hex }}
                        accessibilityLabel={`Dip through ${hex}`}
                        style={[
                          styles.swatch,
                          { backgroundColor: hex },
                          t?.colorHex === hex && styles.swatchSelected,
                        ]}
                      />
                    ))}
                  </View>
                ) : null}
              </>
            ) : null}
            {primaryParams.map((spec) =>
              spec.kind === 'number' ? (
                <InspectorSlider
                  key={spec.key}
                  label={spec.label}
                  value={
                    typeof base.params?.[spec.key] === 'number'
                      ? (base.params[spec.key] as number)
                      : (spec.default as number)
                  }
                  minimumValue={spec.min ?? 0}
                  maximumValue={spec.max ?? 1}
                  step={spec.step ?? 0.01}
                  format={(v) =>
                    formatParamValue(spec.key, spec.min ?? 0, spec.max ?? 1, v)
                  }
                  onCommit={(v) =>
                    onChange(
                      clean({
                        ...base,
                        params: {
                          ...base.params,
                          [spec.key]: snapParamValue(
                            v,
                            spec.min ?? 0,
                            spec.max ?? 1,
                            spec.step ?? 0.01,
                          ),
                        },
                      }),
                    )
                  }
                />
              ) : (
                <View key={spec.key}>
                  <Text style={styles.controlLabel}>{spec.label}</Text>
                  <SegmentedControl
                    options={(spec.options ?? []).map((option) => ({
                      value: option,
                      label: prettyEnum(option),
                    }))}
                    value={String(base.params?.[spec.key] ?? spec.default)}
                    onChange={(v) => {
                      hapticSelection();
                      onChange(
                        clean({
                          ...base,
                          params: { ...base.params, [spec.key]: String(v) },
                        }),
                      );
                    }}
                    accessibilityLabel={`${entry.name} ${spec.label}`}
                  />
                </View>
              ),
            )}
            {MOTION_BLUR_KINDS.includes(entry.id) ? (
              <InspectorSlider
                label="Motion blur"
                value={
                  t?.motionBlur ??
                  (typeof base.params?.blur === 'number' ? base.params.blur : 0.7)
                }
                minimumValue={0}
                maximumValue={1}
                step={0.01}
                format={(v) => `${Math.round(v * 100)}%`}
                onCommit={(v) => onChange(clean({ ...base, motionBlur: v }))}
              />
            ) : null}
            {FOCAL_KINDS.includes(entry.id) ? (
              <>
                <InspectorSlider
                  label="Focal X"
                  value={t?.focalX ?? 0.5}
                  minimumValue={0}
                  maximumValue={1}
                  step={0.01}
                  format={(v) => `${Math.round(v * 100)}%`}
                  onCommit={(v) => onChange(clean({ ...base, focalX: v }))}
                />
                <InspectorSlider
                  label="Focal Y"
                  value={t?.focalY ?? 0.5}
                  minimumValue={0}
                  maximumValue={1}
                  step={0.01}
                  format={(v) => `${Math.round(v * 100)}%`}
                  onCommit={(v) => onChange(clean({ ...base, focalY: v }))}
                />
              </>
            ) : null}
            {directional ? (
              <>
                <Text style={styles.controlLabel}>Direction</Text>
                <SegmentedControl
                  options={DIRECTION_OPTIONS}
                  value={transitionDirection(t)}
                  onChange={(v) =>
                    onChange(clean({ ...base, direction: v as TransitionDirection }))
                  }
                  accessibilityLabel="Transition direction"
                />
              </>
            ) : null}
          </>
        ) : null}

        {/* Background behaviour */}
        <Text style={styles.controlLabel}>Background</Text>
        <SegmentedControl
          options={CONTINUITY_OPTIONS}
          value={jumpOnBeat ? '' : backgroundMode}
          onChange={(v) => setContinuity(String(v))}
          accessibilityLabel="Background continuity — stable location or transition with clip"
        />
        <Text style={styles.caption}>
          {backgroundMode === 'continuity' && !jumpOnBeat
            ? 'Stable location — the background holds still, only you change.'
            : 'With clip — the background transitions together with the cut.'}
          {hasBackground ? '' : ' Applies when a neighbouring cut has a background location.'}
        </Text>
        <View style={styles.switchRow}>
          <View style={styles.switchText}>
            <Text style={styles.switchTitle}>Location jump-cut on beat</Text>
            <Text style={styles.caption}>
              The location swaps hard on the nearest beat instead of blending. Beats assume
              120 BPM — your song&apos;s tempo isn&apos;t measured yet.
            </Text>
          </View>
          <Switch
            value={jumpOnBeat}
            onValueChange={setJumpOnBeat}
            trackColor={SWITCH_TRACK}
            thumbColor={colors.label}
            accessibilityLabel="Location jump-cut on beat, assumed 120 BPM"
          />
        </View>

        {/* Auto Mode + Apply to all */}
        <View style={styles.switchRow}>
          <View style={styles.switchText}>
            <Text style={styles.switchTitle}>Auto Mode</Text>
            <Text style={styles.caption}>
              {auto
                ? `MVMT picked ${entry ? entry.name : 'a hard cut'} for this cut from the music, lyrics and takes. Pick any tile to take over.`
                : 'Let MVMT pick the transition for this cut from the music, lyrics and takes.'}
            </Text>
          </View>
          <Switch
            value={auto}
            onValueChange={setAuto}
            trackColor={SWITCH_TRACK}
            thumbColor={colors.label}
            accessibilityLabel="Auto Mode — MVMT picks this transition"
          />
        </View>
        <Pressable
          onPress={onApplyToAll}
          disabled={boundaryCount < 2}
          accessibilityRole="button"
          accessibilityState={{ disabled: boundaryCount < 2 }}
          accessibilityLabel={`Apply this transition to all ${boundaryCount} cuts`}
          style={[styles.applyAll, boundaryCount < 2 && styles.applyAllDisabled]}>
          <Ionicons name="copy-outline" size={17} color={colors.accent} />
          <Text style={styles.applyAllText}>
            {auto ? 'Auto-pick all cuts' : 'Apply to all cuts'}
          </Text>
        </Pressable>
        <Text style={[styles.caption, styles.applyAllCaption]}>
          {boundaryCount < 2
            ? 'Only one boundary in this cut.'
            : auto
              ? `MVMT feature-picks each of the ${boundaryCount} boundaries — some stay hard cuts. One undo takes it back.`
              : `Copies this transition to all ${boundaryCount} boundaries. One undo takes it back.`}
        </Text>
      </ScrollView>
    </Sheet>
  );
});

const CatalogTile = memo(function CatalogTile({
  kindId,
  name,
  icon,
  selected,
  autoPick = false,
  preview = false,
  onPickKind,
}: {
  kindId: TransitionId | 'none';
  name: string;
  icon: IconName;
  selected: boolean;
  autoPick?: boolean;
  /** Designed (kernel not shipped): badged, fallback disclosed. */
  preview?: boolean;
  /** Stable dispatcher (latest-ref in the sheet) — with the
   *  primitive kindId, an unchanged tile's props are identical
   *  across renders, so the memo actually bails out. */
  onPickKind: (id: TransitionId | 'none') => void;
}) {
  return (
    <Pressable
      onPress={() => onPickKind(kindId)}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={`${name} transition${autoPick ? ', picked by Auto Mode' : ''}${preview ? ', preview, kernel not shipped yet' : ''}`}
      style={[styles.tile, selected && styles.tileSelected]}>
      {/* A → B diagram: outgoing panel, incoming panel, glyph. */}
      <View style={styles.thumb}>
        <LinearGradient colors={['#3A3A3C', '#1C1C1E']} style={styles.thumbHalf} />
        <LinearGradient colors={['#0E5A63', '#00C2D1']} style={styles.thumbHalf} />
        <View style={styles.thumbGlyph}>
          <Ionicons name={icon} size={17} color="#FFFFFF" />
        </View>
        {autoPick ? (
          <View style={styles.autoBadge}>
            <Text style={styles.autoBadgeText}>AUTO</Text>
          </View>
        ) : null}
        {preview ? (
          <View style={styles.previewBadge}>
            <Text style={styles.previewBadgeText}>PREVIEW</Text>
          </View>
        ) : null}
      </View>
      <Text style={[styles.tileName, selected && styles.tileNameSelected]} numberOfLines={2}>
        {name}
      </Text>
    </Pressable>
  );
});

/** Thin dark-editor slider; the finger owns the value while
 *  dragging, the EDL only hears about it on release. */
const InspectorSlider = memo(function InspectorSlider({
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
  // Detent ticks (haptics map §4): quantized to meaningful steps —
  // 3 frames on the duration slider, 5% on intensity, ~1/20 of
  // the range on catalog params — never per onValueChange event.
  // Ref math only, no extra renders.
  const detent =
    step >= 1
      ? step * 3
      : Math.min(step * 10, Math.max(step, (maximumValue - minimumValue) / 20));
  const lastDetentRef = useRef<number | null>(null);
  return (
    <View>
      <View style={styles.sliderLabelRow}>
        <Text style={styles.controlLabel}>{label}</Text>
        <Text style={styles.sliderValue}>{format(shown)}</Text>
      </View>
      <Slider
        value={shown}
        minimumValue={minimumValue}
        maximumValue={maximumValue}
        step={step}
        onValueChange={(v) => {
          setDraft(v);
          const q = Math.round(v / detent);
          if (lastDetentRef.current !== null && q !== lastDetentRef.current) hapticTick();
          lastDetentRef.current = q;
        }}
        onSlidingComplete={(v) => {
          lastDetentRef.current = null;
          if (v !== value) hapticSelection();
          onCommit(v);
          setDraft(null);
        }}
        minimumTrackTintColor={colors.accent}
        maximumTrackTintColor={colors.elevated}
        thumbTintColor={colors.label}
        accessibilityLabel={label}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  scroll: { flexShrink: 1 },
  boundaryLabel: { ...typeScale.footnote, color: colors.labelSecondary, marginBottom: spacing.md },
  familyBlock: { width: '100%' },
  familyLabel: {
    ...typeScale.caption,
    color: colors.labelSecondary,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    marginTop: spacing.md,
    marginBottom: spacing.sm,
  },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  tile: {
    width: '23%',
    flexGrow: 1,
    maxWidth: '24%',
    borderRadius: radius.md,
    borderWidth: 2,
    borderColor: 'transparent',
    padding: 3,
    gap: 4,
  },
  tileSelected: { borderColor: colors.accent, backgroundColor: colors.accentDim },
  thumb: {
    height: 44,
    borderRadius: radius.sm,
    overflow: 'hidden',
    flexDirection: 'row',
    position: 'relative',
  },
  thumbHalf: { flex: 1 },
  thumbGlyph: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  autoBadge: {
    position: 'absolute',
    top: 3,
    right: 3,
    backgroundColor: colors.accent,
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 1,
  },
  autoBadgeText: { color: colors.onAccent, fontSize: 8, fontWeight: '800' },
  previewBadge: {
    position: 'absolute',
    top: 3,
    left: 3,
    backgroundColor: colors.elevated,
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 1,
  },
  previewBadgeText: { color: colors.label, fontSize: 7, fontWeight: '800' },
  statusNote: {
    ...typeScale.footnote,
    color: colors.accent,
    lineHeight: 18,
    marginTop: spacing.xs,
  },
  swatchRow: { flexDirection: 'row', gap: spacing.md, marginTop: spacing.md },
  swatch: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 2,
    borderColor: 'transparent',
  },
  swatchSelected: { borderColor: colors.label },
  tileName: { color: colors.labelSecondary, fontSize: 11, fontWeight: '600', textAlign: 'center' },
  tileNameSelected: { color: colors.label },
  selectedName: { ...typeScale.headline, color: colors.label, marginTop: spacing.lg },
  caption: { ...typeScale.footnote, color: colors.labelSecondary, lineHeight: 18 },
  controlLabel: { ...typeScale.subhead, color: colors.label, fontWeight: '600', marginTop: spacing.md },
  sliderLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sliderValue: {
    ...typeScale.footnote,
    color: colors.labelSecondary,
    fontVariant: ['tabular-nums'],
    marginTop: spacing.md,
  },
  presetRow: { flexDirection: 'row', gap: spacing.sm },
  presetChip: {
    borderRadius: radius.pill,
    backgroundColor: colors.elevated,
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
  },
  presetChipActive: { backgroundColor: colors.accent },
  presetChipText: { color: colors.label, fontSize: 12, fontWeight: '600' },
  presetChipTextActive: { color: colors.onAccent },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    marginTop: spacing.lg,
  },
  switchText: { flex: 1, gap: 2 },
  switchTitle: { ...typeScale.subhead, color: colors.label, fontWeight: '600' },
  applyAll: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    backgroundColor: colors.elevated,
    borderRadius: radius.pill,
    paddingVertical: 13,
    marginTop: spacing.xl,
  },
  applyAllDisabled: { opacity: 0.4 },
  applyAllText: { color: colors.label, ...typeScale.headline },
  applyAllCaption: { textAlign: 'center', marginTop: spacing.sm, marginBottom: spacing.lg },
});
