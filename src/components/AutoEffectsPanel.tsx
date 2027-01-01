import Ionicons from '@expo/vector-icons/Ionicons';
import { memo, useCallback, useEffect, useRef } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { AUTO_EFFECT_PRESETS } from '../lib/autoEffects';
import { hapticSelection } from '../lib/haptics';
import { TRANSITION_BY_ID, type TransitionId } from '../lib/transitions';
import { colors, radius, spacing } from '../theme';
import { SegmentedControl } from './SegmentedControl';

/**
 * Auto tab (2026-12-26; placement UI 2026-12-30): one-tap vibe
 * presets, placeable on a scope of the cut. A card applies a
 * transition combo (plus outline pattern where the preset carries
 * one) through the editor's normal commit path — one undo step
 * takes the whole placement back. Whole scope also sets the
 * preset's cut pace for the NEXT shuffle (a rhythm preset
 * re-cuts now; a pace-only preset restyles this cut without
 * re-cutting it — raw look, never a grade) and REPLACES any
 * preset already on the cut (the editor restores its captured
 * base first); scoped placements (cut / range / section) restyle
 * only their frames and leave pace, rhythm and everything
 * outside untouched, so placements stack field-by-field in apply
 * order (src/lib/autoEffects.ts placement core). The None card
 * first in the grid clears presets back to the user's own cut.
 * The panel only renders the catalog and the editor's placement
 * stack and reports taps; the editor owns the EDL, scope
 * selection, history and preview rebuild.
 *
 * Layout — five fixed elements in a fixed-height panel (the
 * EffectPicker contract): scope segmented, readout line, preset
 * grid, placed-stack chip row, undo row. Only the grid scrolls
 * vertically; the stack row scrolls horizontally. The parent
 * gives the panel its height (flex: 1 / explicit height); the
 * grid's flexGrow/flexShrink with an auto basis also keeps it
 * content-sized under a legacy whole-panel scroller instead of
 * collapsing, so the panel never renders as an empty shell.
 *
 * Preset fields are read defensively (name/label, description/
 * blurb, pace/look/mode under their contract names) so a catalog
 * tweak in the core lib never blanks a card here.
 */

/** Where the next preset tap lands. `whole` is the original
 *  one-tap restyle (pace set for next shuffle); the rest are
 *  placements. */
export type AutoEffectsScope = 'whole' | 'cut' | 'range' | 'section';

/** One placed preset in the stack, as the editor labels it
 *  (e.g. "Hype · Cut 3–5"). Frames are timeline frames, end
 *  exclusive — identity for the chip, never shown raw. */
export interface AutoPlacementChip {
  presetId: string;
  startFrame: number;
  endFrame: number;
  label: string;
}

export interface AutoEffectsPanelProps {
  /** Presets restyle an existing cut — with no cut the cards
   *  explain themselves instead of applying to nothing. */
  hasCut: boolean;
  /** Last preset applied this session, highlighted on its card
   *  and on its most recent placement chip. */
  appliedPresetId?: string | null;
  canUndo?: boolean;
  onApplyPreset: (presetId: string) => void;
  /** None card: clear presets back to the user's own cut.
   *  Absent hides the card (no dead control). */
  onClearPresets?: () => void;
  onUndo?: () => void;
  /** Placement scope for the next tap. Defaults to `whole`;
   *  the segmented row only appears once the editor wires
   *  scope (either prop), so an unwired editor keeps the
   *  original whole-cut panel with no dead control. */
  scope?: AutoEffectsScope;
  onScopeChange?: (scope: AutoEffectsScope) => void;
  /** One line naming what the scope currently covers (selected
   *  cut / range / section, times). Editor-owned wording;
   *  a scope-aware default shows when absent. */
  readout?: string;
  /** Placed presets in apply order (later wins on overlap).
   *  Empty/absent hides the stack row. */
  placements?: readonly AutoPlacementChip[];
  /** Tap a placement chip to re-select its scope/preset. */
  onPlacementTap?: (index: number) => void;
}

const SCOPE_OPTIONS: readonly { value: AutoEffectsScope; label: string }[] = [
  { value: 'whole', label: 'Whole' },
  { value: 'cut', label: 'Cut' },
  { value: 'range', label: 'Range' },
  { value: 'section', label: 'Section' },
];

const NO_PLACEMENTS: readonly AutoPlacementChip[] = [];

interface AutoPresetView {
  id: string;
  name?: string;
  label?: string;
  title?: string;
  description?: string;
  blurb?: string;
  shuffleFrequency?: string;
  frequency?: string;
  pace?: string;
  lookId?: string;
  look?: string;
  rhythmModeId?: string;
  rhythmMode?: string;
  outlinePattern?: unknown;
  outline?: unknown;
  maskEffect?: unknown;
  outlineModes?: unknown;
  transitionPattern?: readonly { kind?: string }[];
}

const PRESETS = AUTO_EFFECT_PRESETS as readonly AutoPresetView[];

const PRESET_ICONS: Record<string, keyof typeof Ionicons.glyphMap> = {
  smooth: 'water-outline',
  hype: 'flash-outline',
  glitch: 'pulse-outline',
  dreamy: 'moon-outline',
  raw: 'videocam-outline',
  'poster-pop': 'color-palette-outline',
  'neon-nights': 'bulb-outline',
  'doodle-pop': 'pencil-outline',
  'freeze-frame': 'snow-outline',
  sparkle: 'sparkles-outline',
  'inset-flash': 'copy-outline',
};

function humanize(value: string): string {
  return value
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(' ');
}

function hasOutline(preset: AutoPresetView): boolean {
  return Boolean(
    preset.outlinePattern || preset.outline || preset.maskEffect || preset.outlineModes,
  );
}

/** The preset's main transition — transitionPattern[0], the step
 *  a scoped placement puts on its entry boundary. */
function mainTransitionName(preset: AutoPresetView): string | null {
  const kind = preset.transitionPattern?.[0]?.kind;
  if (!kind) return null;
  return TRANSITION_BY_ID.get(kind as TransitionId)?.name ?? humanize(kind);
}

/** What this preset changes, as small chips on the card. Whole
 *  scope claims the pace (and rhythm) it applies; a scoped
 *  placement applies neither, so its chips drop both claims and
 *  name the main transition that lands on the entry cut. */
function presetChips(preset: AutoPresetView, scoped: boolean): string[] {
  if (scoped) {
    const chips: string[] = [];
    const main = mainTransitionName(preset);
    if (main) chips.push(main);
    chips.push('Transitions in scope', 'Raw look');
    if (hasOutline(preset)) chips.push('Outline effects');
    return chips;
  }
  const chips = ['Transitions every cut'];
  const pace = preset.shuffleFrequency ?? preset.frequency ?? preset.pace;
  // Pace lands on the next shuffle; only a rhythm preset
  // re-cuts this cut now (repeat/stutter loop one cut).
  if (pace) chips.push(`${humanize(pace)} pace · next shuffle`);
  chips.push('Raw look');
  const mode = preset.rhythmModeId ?? preset.rhythmMode;
  if (mode) chips.push(humanize(mode));
  if (hasOutline(preset)) chips.push('Outline effects');
  return chips;
}

/** Catalog view models resolved once at module load: name/blurb/
 *  chips/icon never change, so a panel re-render (applied preset,
 *  scope, undo availability) does not recompute them per card.
 *  Both chip sets are prebuilt — a scope toggle swaps the array
 *  reference, it never rebuilds strings. */
interface AutoPresetCardView {
  id: string;
  name: string;
  blurb?: string;
  icon: keyof typeof Ionicons.glyphMap;
  chips: string[];
  scopedChips: string[];
}

const PRESET_CARDS: readonly AutoPresetCardView[] = PRESETS.map((preset) => ({
  id: preset.id,
  name: preset.name ?? preset.label ?? preset.title ?? humanize(preset.id),
  blurb: preset.description ?? preset.blurb,
  icon: PRESET_ICONS[preset.id] ?? 'sparkles-outline',
  chips: presetChips(preset, false),
  scopedChips: presetChips(preset, true),
}));

const PRESET_NAME_BY_ID: ReadonlyMap<string, string> = new Map(
  PRESET_CARDS.map((card) => [card.id, card.name]),
);

/** The None card, first in the grid: no preset — the user's own
 *  transitions, pace and look. Same card shape as a preset so
 *  the grid reads as one choice set. */
const NONE_CARD: AutoPresetCardView = {
  id: '__none__',
  name: 'None',
  blurb: 'Back to your cut — no preset.',
  icon: 'ban-outline',
  chips: ['Your transitions', 'Your pace'],
  scopedChips: ['Clears every preset'],
};

/** One preset card, memoised: only the previously/newly applied
 *  cards change on a pick (a scope toggle re-chips every card,
 *  which is the point). `onApply` is the panel's stable handler
 *  (latest-callback ref), so an inline parent callback cannot
 *  invalidate every card. */
const AutoPresetCard = memo(function AutoPresetCard({
  card,
  applied,
  disabled,
  scoped,
  onApply,
  clearAction = false,
}: {
  card: AutoPresetCardView;
  applied: boolean;
  disabled: boolean;
  scoped: boolean;
  onApply: (presetId: string) => void;
  /** The None card: clears presets instead of applying one. */
  clearAction?: boolean;
}) {
  const chips = scoped ? card.scopedChips : card.chips;
  // Blurbs sell the whole vibe ("chill pace", "rapid cuts") — a
  // scoped placement applies neither, so scoped cards drop the
  // blurb rather than promise a re-cut that will not happen.
  // None's blurb is true at every scope, so it stays.
  const blurb = scoped && !clearAction ? undefined : card.blurb;
  return (
    <Pressable
      disabled={disabled}
      onPress={() => onApply(card.id)}
      accessibilityRole="button"
      accessibilityLabel={
        clearAction
          ? `No preset — clear presets back to your cut. ${chips.join(', ')}`
          : `Apply ${card.name} preset${blurb ? `. ${blurb}` : ''}. ${chips.join(', ')}`
      }
      accessibilityState={{ disabled, selected: applied }}
      style={({ pressed }) => [
        styles.card,
        applied && styles.cardApplied,
        disabled && styles.cardDisabled,
        pressed && styles.cardPressed,
      ]}>
      <View style={styles.cardHead}>
        <Ionicons
          name={card.icon}
          size={20}
          color={applied ? colors.accent : colors.label}
        />
        <Text style={styles.cardName} numberOfLines={1}>
          {card.name}
        </Text>
        {applied ? (
          <Ionicons name="checkmark-circle" size={18} color={colors.accent} />
        ) : null}
      </View>
      {blurb ? (
        <Text style={styles.cardBlurb} numberOfLines={2}>
          {blurb}
        </Text>
      ) : null}
      <View style={styles.chipRow}>
        {chips.map((chip) => (
          <View key={chip} style={styles.chip}>
            <Text style={styles.chipText}>{chip}</Text>
          </View>
        ))}
      </View>
    </Pressable>
  );
});

/** One placement in the stack, memoised on its label/selection;
 *  `onTap` is the panel's stable index handler. */
const PlacementChip = memo(function PlacementChip({
  index,
  label,
  selected,
  disabled,
  onTap,
}: {
  index: number;
  label: string;
  selected: boolean;
  disabled: boolean;
  onTap: (index: number) => void;
}) {
  return (
    <Pressable
      disabled={disabled}
      onPress={() => onTap(index)}
      accessibilityRole="button"
      accessibilityLabel={`Re-select placement ${index + 1}: ${label}`}
      accessibilityState={{ disabled, selected }}
      style={({ pressed }) => [
        styles.placementChip,
        selected && styles.placementChipSelected,
        pressed && styles.cardPressed,
      ]}>
      <Text style={styles.placementOrder}>{index + 1}</Text>
      <Text
        style={[styles.placementLabel, selected && styles.placementLabelSelected]}
        numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
});

function defaultReadout(scope: AutoEffectsScope, hasCut: boolean): string {
  if (!hasCut) return 'Shuffle a cut first — then place a preset here.';
  switch (scope) {
    case 'cut':
      return 'Places on the selected cut — pace stays as is.';
    case 'range':
      return 'Places on the selected range — pace stays as is.';
    case 'section':
      return 'Places on this section — pace stays as is.';
    default:
      return 'Restyles the whole cut — pace for next shuffle, raw look.';
  }
}

export const AutoEffectsPanel = memo(function AutoEffectsPanel({
  hasCut,
  appliedPresetId,
  canUndo,
  onApplyPreset,
  onClearPresets,
  onUndo,
  scope: scopeProp,
  onScopeChange,
  readout,
  placements = NO_PLACEMENTS,
  onPlacementTap,
}: AutoEffectsPanelProps) {
  const scope = scopeProp ?? 'whole';
  const scoped = scope !== 'whole';
  const showScope = scopeProp !== undefined || onScopeChange !== undefined;

  // Stable handlers: the editor may pass inline callbacks;
  // routing through latest-refs keeps every memoised card/chip
  // handler identical across panel re-renders.
  const callbacksRef = useRef({
    onApplyPreset,
    onClearPresets,
    onUndo,
    onScopeChange,
    onPlacementTap,
  });
  useEffect(() => {
    callbacksRef.current = {
      onApplyPreset,
      onClearPresets,
      onUndo,
      onScopeChange,
      onPlacementTap,
    };
  }, [onApplyPreset, onClearPresets, onUndo, onScopeChange, onPlacementTap]);
  const handleApply = useCallback((presetId: string) => {
    hapticSelection();
    callbacksRef.current.onApplyPreset(presetId);
  }, []);
  const handleClear = useCallback(() => {
    hapticSelection();
    callbacksRef.current.onClearPresets?.();
  }, []);
  const handleScopeChange = useCallback((next: AutoEffectsScope) => {
    // SegmentedControl already fired the selection haptic.
    callbacksRef.current.onScopeChange?.(next);
  }, []);
  const handlePlacementTap = useCallback((index: number) => {
    hapticSelection();
    callbacksRef.current.onPlacementTap?.(index);
  }, []);
  const handleUndo = useCallback(() => {
    hapticSelection();
    callbacksRef.current.onUndo?.();
  }, []);

  // Highlight: the editor's applied preset wins (a placement-chip
  // tap re-selects an older placement); with none named — a
  // reopened project — the last placement is what's on the cut.
  // No placements and nothing applied highlights None.
  const highlightedPresetId =
    appliedPresetId ?? placements[placements.length - 1]?.presetId ?? null;
  const noneApplied = highlightedPresetId === null && placements.length === 0;
  // The highlighted preset's most recent placement is the current
  // one — earlier chips of the same preset stay unhighlighted.
  let appliedPlacementIndex = -1;
  if (highlightedPresetId) {
    for (let i = placements.length - 1; i >= 0; i -= 1) {
      if (placements[i].presetId === highlightedPresetId) {
        appliedPlacementIndex = i;
        break;
      }
    }
  }

  const undoDisabled = !canUndo || !onUndo;

  return (
    <View style={styles.wrap}>
      {showScope ? (
        <View
          style={!onScopeChange && styles.scopeDisabled}
          pointerEvents={onScopeChange ? 'auto' : 'none'}>
          <SegmentedControl
            options={SCOPE_OPTIONS}
            value={scope}
            onChange={handleScopeChange}
            accessibilityLabel="Auto preset scope"
          />
        </View>
      ) : null}

      <Text style={styles.readout} numberOfLines={1}>
        {readout ?? defaultReadout(scope, hasCut)}
      </Text>

      <ScrollView
        style={styles.gridScroll}
        contentContainerStyle={styles.grid}
        showsVerticalScrollIndicator={false}
        nestedScrollEnabled
        keyboardShouldPersistTaps="handled">
        {onClearPresets ? (
          <AutoPresetCard
            card={NONE_CARD}
            applied={noneApplied}
            disabled={!hasCut}
            scoped={scoped}
            onApply={handleClear}
            clearAction
          />
        ) : null}
        {PRESET_CARDS.map((card) => (
          <AutoPresetCard
            key={card.id}
            card={card}
            applied={highlightedPresetId === card.id}
            disabled={!hasCut}
            scoped={scoped}
            onApply={handleApply}
          />
        ))}
      </ScrollView>

      {placements.length > 0 ? (
        <View style={styles.stackRow}>
          <Text style={styles.stackLabel}>Placed</Text>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            nestedScrollEnabled
            style={styles.stackScroll}
            contentContainerStyle={styles.stackContent}>
            {placements.map((placement, index) => (
              <PlacementChip
                key={`${placement.presetId}-${placement.startFrame}-${placement.endFrame}-${index}`}
                index={index}
                label={
                  placement.label ||
                  PRESET_NAME_BY_ID.get(placement.presetId) ||
                  humanize(placement.presetId)
                }
                selected={index === appliedPlacementIndex}
                disabled={!onPlacementTap}
                onTap={handlePlacementTap}
              />
            ))}
          </ScrollView>
        </View>
      ) : null}

      <View style={styles.undoRow}>
        <Text style={styles.caption} numberOfLines={1}>
          {placements.length > 0
            ? 'Undo takes the last placement back.'
            : 'Changed your mind? Undo takes the whole preset back.'}
        </Text>
        <Pressable
          disabled={undoDisabled}
          onPress={handleUndo}
          accessibilityRole="button"
          accessibilityLabel="Undo last change"
          accessibilityState={{ disabled: undoDisabled }}
          style={({ pressed }) => [
            styles.undoButton,
            undoDisabled && styles.undoButtonDisabled,
            pressed && styles.cardPressed,
          ]}>
          <Ionicons
            name="arrow-undo-outline"
            size={16}
            color={undoDisabled ? colors.labelTertiary : colors.accent}
          />
          <Text style={[styles.undoText, undoDisabled && styles.undoTextDisabled]}>
            Undo
          </Text>
        </Pressable>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  // Fills the fixed-height panel the parent gives it; rows are
  // fixed, the grid below takes the leftover height.
  wrap: { flex: 1, minHeight: 0, gap: spacing.sm },
  scopeDisabled: { opacity: 0.45 },
  readout: { fontSize: 13, color: colors.labelSecondary, lineHeight: 18 },
  // The only vertical scroller. flexGrow/flexShrink (auto basis,
  // not flex: 1's 0 basis) so an unbounded legacy parent sizes
  // it to content instead of collapsing it to nothing.
  gridScroll: { flexGrow: 1, flexShrink: 1, minHeight: 0 },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    paddingBottom: spacing.sm,
  },
  card: {
    width: '48.5%',
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  cardApplied: { borderColor: colors.accent, backgroundColor: colors.accentDim },
  cardDisabled: { opacity: 0.45 },
  cardPressed: { opacity: 0.85 },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  cardName: { flex: 1, fontSize: 15, fontWeight: '600', color: colors.label },
  cardBlurb: { fontSize: 13, color: colors.labelSecondary, lineHeight: 17 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: colors.panel,
  },
  chipText: { fontSize: 11, fontWeight: '600', color: colors.labelSecondary },
  stackRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  stackLabel: { fontSize: 13, fontWeight: '600', color: colors.labelSecondary },
  stackScroll: { flex: 1, minWidth: 0 },
  stackContent: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  placementChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 32,
    maxWidth: 220,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  placementChipSelected: {
    borderColor: colors.accent,
    backgroundColor: colors.accentDim,
  },
  placementOrder: { fontSize: 11, fontWeight: '700', color: colors.labelTertiary },
  placementLabel: {
    flexShrink: 1,
    fontSize: 13,
    fontWeight: '500',
    color: colors.labelSecondary,
  },
  placementLabelSelected: { color: colors.label, fontWeight: '600' },
  caption: { fontSize: 13, color: colors.labelSecondary, lineHeight: 18, flexShrink: 1 },
  undoRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  undoButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 36,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.hairline,
  },
  undoButtonDisabled: { opacity: 0.45 },
  undoText: { fontSize: 13, fontWeight: '600', color: colors.accent },
  undoTextDisabled: { color: colors.labelTertiary },
});
