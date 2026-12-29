import Ionicons from '@expo/vector-icons/Ionicons';
import { memo, useCallback, useEffect, useRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { AUTO_EFFECT_PRESETS } from '../lib/autoEffects';
import { hapticSelection } from '../lib/haptics';
import { colors, radius, spacing } from '../theme';

/**
 * Auto tab (2026-12-26): one-tap vibe presets. A card applies a
 * transition combo on every cut plus the preset's cut pace and
 * look (and outline pattern / rhythm mode where the preset carries
 * them) through the editor's normal commit path — one undo step
 * takes the whole preset back. The panel only renders the catalog
 * from src/lib/autoEffects.ts and reports the tap; the editor owns
 * the EDL, history and preview rebuild.
 *
 * Preset fields are read defensively (name/label, description/
 * blurb, pace/look/mode under their contract names) so a catalog
 * tweak in the core lib never blanks a card here.
 */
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

/** What this preset changes, as small chips on the card. */
function presetChips(preset: AutoPresetView): string[] {
  const chips = ['Transitions every cut'];
  const pace = preset.shuffleFrequency ?? preset.frequency ?? preset.pace;
  if (pace) chips.push(`${humanize(pace)} pace`);
  chips.push('Raw look');
  const mode = preset.rhythmModeId ?? preset.rhythmMode;
  if (mode) chips.push(humanize(mode));
  if (preset.outlinePattern || preset.outline || preset.maskEffect || preset.outlineModes) {
    chips.push('Outline effects');
  }
  return chips;
}

/** Catalog view models resolved once at module load: name/blurb/
 *  chips/icon never change, so a panel re-render (applied preset,
 *  undo availability) does not recompute them per card. */
interface AutoPresetCardView {
  id: string;
  name: string;
  blurb?: string;
  icon: keyof typeof Ionicons.glyphMap;
  chips: string[];
}

const PRESET_CARDS: readonly AutoPresetCardView[] = PRESETS.map((preset) => ({
  id: preset.id,
  name: preset.name ?? preset.label ?? preset.title ?? humanize(preset.id),
  blurb: preset.description ?? preset.blurb,
  icon: PRESET_ICONS[preset.id] ?? 'sparkles-outline',
  chips: presetChips(preset),
}));

/** One preset card, memoised: only the previously/newly applied
 *  cards change on a pick. `onApply` is the panel's stable handler
 *  (latest-callback ref), so an inline parent callback cannot
 *  invalidate every card. */
const AutoPresetCard = memo(function AutoPresetCard({
  card,
  applied,
  disabled,
  onApply,
}: {
  card: AutoPresetCardView;
  applied: boolean;
  disabled: boolean;
  onApply: (presetId: string) => void;
}) {
  return (
    <Pressable
      disabled={disabled}
      onPress={() => onApply(card.id)}
      accessibilityRole="button"
      accessibilityLabel={`Apply ${card.name} preset${card.blurb ? `. ${card.blurb}` : ''}`}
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
      {card.blurb ? (
        <Text style={styles.cardBlurb} numberOfLines={2}>
          {card.blurb}
        </Text>
      ) : null}
      <View style={styles.chipRow}>
        {card.chips.map((chip) => (
          <View key={chip} style={styles.chip}>
            <Text style={styles.chipText}>{chip}</Text>
          </View>
        ))}
      </View>
    </Pressable>
  );
});

export const AutoEffectsPanel = memo(function AutoEffectsPanel({
  hasCut,
  appliedPresetId,
  canUndo,
  onApplyPreset,
  onUndo,
}: {
  /** Presets restyle an existing cut — with no cut the cards
   *  explain themselves instead of applying to nothing. */
  hasCut: boolean;
  /** Last preset applied this session, highlighted on its card. */
  appliedPresetId?: string | null;
  canUndo?: boolean;
  onApplyPreset: (presetId: string) => void;
  onUndo?: () => void;
}) {
  // Stable card handler: the editor may pass an inline callback;
  // routing through a latest-ref keeps every memoised card's
  // onApply identical across panel re-renders.
  const onApplyPresetRef = useRef(onApplyPreset);
  useEffect(() => {
    onApplyPresetRef.current = onApplyPreset;
  }, [onApplyPreset]);
  const handleApply = useCallback((presetId: string) => {
    hapticSelection();
    onApplyPresetRef.current(presetId);
  }, []);
  return (
    <View style={styles.wrap}>
      <Text style={styles.caption}>
        {hasCut
          ? 'One tap restyles the whole cut — transitions on every cut, plus pace — raw look, no grade. Your cuts and song sync stay put.'
          : 'Shuffle a cut first — then one tap here restyles the whole thing.'}
      </Text>
      <View style={styles.grid}>
        {PRESET_CARDS.map((card) => (
          <AutoPresetCard
            key={card.id}
            card={card}
            applied={appliedPresetId === card.id}
            disabled={!hasCut}
            onApply={handleApply}
          />
        ))}
      </View>
      <View style={styles.undoRow}>
        <Text style={styles.caption}>Changed your mind? Undo takes the whole preset back.</Text>
        {canUndo && onUndo ? (
          <Pressable
            onPress={onUndo}
            accessibilityRole="button"
            accessibilityLabel="Undo last change"
            style={styles.undoButton}>
            <Ionicons name="arrow-undo-outline" size={16} color={colors.accent} />
            <Text style={styles.undoText}>Undo</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: { gap: spacing.md },
  caption: { fontSize: 13, color: colors.labelSecondary, lineHeight: 18, flexShrink: 1 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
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
  undoText: { fontSize: 13, fontWeight: '600', color: colors.accent },
});
