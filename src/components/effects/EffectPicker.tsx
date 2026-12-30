import Ionicons from '@expo/vector-icons/Ionicons';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { hapticSelection } from '../../lib/haptics';
import { colors, radius, spacing } from '../../theme';

/**
 * Shared effect-picker shell (2026-12-30 overhaul): the one layout
 * every effect tab (transitions, mask, looks, auto…) renders into,
 * so tabs stop hand-rolling their own grids.
 *
 * Layout contract — the parent gives this a FIXED-height panel
 * (flex: 1 / explicit height) and the shell fills it exactly:
 *
 *   ┌ header row (caller's node + search icon) ─────────────┐
 *   │ category rail — horizontal chips, white + underline   │
 *   │   selected; the search icon swaps this row for a      │
 *   │   TextInput + Cancel that filters across ALL items    │
 *   │ 4-column tile grid — the ONLY vertical scroller       │
 *   └ adjust bar — pinned bottom, only when provided ───────┘
 *
 * No measured-height accordion, no whole-panel scroll: header,
 * rail and adjust bar are fixed rows, the grid takes the leftover
 * height (flex: 1 + minHeight: 0) and scrolls internally.
 *
 * The shell owns only presentation state (active category, search
 * query). Selection lives with the caller: `selectedId` in,
 * `onPick(id)` out. A category named "All" (any case) means "no
 * category filter" — pass it first to offer an unfiltered view.
 * `noneLabel` + `onNone` prepend a "None" tile that reads as
 * selected whenever `selectedId` is null.
 */

export interface EffectPickerItem {
  id: string;
  label: string;
  /** One-line description: search text + accessibility, not tiled. */
  blurb?: string;
  /** Must match one of `categories` to appear under that chip. */
  category: string;
  icon: keyof typeof Ionicons.glyphMap;
  /** Small corner pill on the tile, e.g. "NEW". */
  badge?: string;
  /** Extra search terms beyond label/blurb. */
  keywords?: readonly string[];
}

export interface EffectPickerProps {
  items: readonly EffectPickerItem[];
  categories: readonly string[];
  selectedId: string | null;
  onPick: (id: string) => void;
  /** Left side of the header row (title, scope toggle, …). */
  header?: ReactNode;
  /** Pinned bottom bar (sliders for the selected effect, …). */
  adjust?: ReactNode;
  /** Label for the leading "no effect" tile; needs `onNone`. */
  noneLabel?: string;
  onNone?: () => void;
}

const ALL_CATEGORY = 'all';
const NUM_COLUMNS = 4;

/** Grid cell: the optional None tile rides the same 4-col grid. */
type GridCell =
  | { kind: 'none'; key: string }
  | { kind: 'item'; key: string; item: EffectPickerItem };

function matchesQuery(item: EffectPickerItem, tokens: readonly string[]): boolean {
  const haystack = [item.label, item.blurb ?? '', ...(item.keywords ?? [])]
    .join(' ')
    .toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

/** One grid tile, memoised: on a pick only the previously/newly
 *  selected tiles re-render (`onPress` is the shell's stable
 *  handler, `item` is the caller's stable catalog entry). */
const EffectTile = memo(function EffectTile({
  item,
  selected,
  onPress,
}: {
  item: EffectPickerItem;
  selected: boolean;
  onPress: (id: string) => void;
}) {
  return (
    <View style={styles.cell}>
      <Pressable
        onPress={() => onPress(item.id)}
        accessibilityRole="button"
        accessibilityLabel={item.blurb ? `${item.label}. ${item.blurb}` : item.label}
        accessibilityState={{ selected }}
        style={({ pressed }) => [
          styles.tile,
          selected && styles.tileSelected,
          pressed && styles.tilePressed,
        ]}>
        <Ionicons
          name={item.icon}
          size={24}
          color={selected ? colors.accent : colors.label}
        />
        <Text
          style={[styles.tileLabel, selected && styles.tileLabelSelected]}
          numberOfLines={2}>
          {item.label}
        </Text>
        {item.badge ? (
          <View style={styles.badge}>
            <Text style={styles.badgeText} numberOfLines={1}>
              {item.badge}
            </Text>
          </View>
        ) : null}
      </Pressable>
    </View>
  );
});

/** The leading "no effect" tile; selected iff nothing is picked. */
const NoneTile = memo(function NoneTile({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <View style={styles.cell}>
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected }}
        style={({ pressed }) => [
          styles.tile,
          selected && styles.tileSelected,
          pressed && styles.tilePressed,
        ]}>
        <Ionicons
          name="ban-outline"
          size={24}
          color={selected ? colors.accent : colors.labelSecondary}
        />
        <Text
          style={[styles.tileLabel, selected && styles.tileLabelSelected]}
          numberOfLines={2}>
          {label}
        </Text>
      </Pressable>
    </View>
  );
});

/** One category chip: gray text, selected = white + white underline
 *  (the pro-editor tab treatment from theme.ts). */
const CategoryChip = memo(function CategoryChip({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: (category: string) => void;
}) {
  return (
    <Pressable
      onPress={() => onPress(label)}
      accessibilityRole="button"
      accessibilityLabel={`${label} category`}
      accessibilityState={{ selected }}
      hitSlop={{ top: 6, bottom: 6 }}
      style={styles.chip}>
      <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
        {label}
      </Text>
      <View style={[styles.chipUnderline, selected && styles.chipUnderlineSelected]} />
    </Pressable>
  );
});

export const EffectPicker = memo(function EffectPicker({
  items,
  categories,
  selectedId,
  onPick,
  header,
  adjust,
  noneLabel,
  onNone,
}: EffectPickerProps) {
  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');

  // Stable tile/chip handlers: callers may pass inline callbacks;
  // routing through latest-refs keeps every memoised tile's handler
  // identical across shell re-renders.
  const onPickRef = useRef(onPick);
  const onNoneRef = useRef(onNone);
  useEffect(() => {
    onPickRef.current = onPick;
    onNoneRef.current = onNone;
  }, [onPick, onNone]);

  const handlePick = useCallback((id: string) => {
    hapticSelection();
    onPickRef.current(id);
  }, []);
  const handleNone = useCallback(() => {
    hapticSelection();
    onNoneRef.current?.();
  }, []);
  const handleCategory = useCallback((category: string) => {
    hapticSelection();
    setActiveCategory(category);
  }, []);
  const openSearch = useCallback(() => setSearching(true), []);
  const cancelSearch = useCallback(() => {
    setSearching(false);
    setQuery('');
  }, []);

  // Effective category: the tapped chip while it still exists,
  // otherwise "All" when offered, else the first category. Derived
  // during render so a categories-prop change never strands the
  // grid on a vanished chip.
  const effectiveCategory = useMemo<string | null>(() => {
    if (activeCategory !== null && categories.includes(activeCategory)) {
      return activeCategory;
    }
    return (
      categories.find((c) => c.toLowerCase() === ALL_CATEGORY) ??
      categories[0] ??
      null
    );
  }, [activeCategory, categories]);

  const hasNone = Boolean(noneLabel && onNone);
  const cells = useMemo<GridCell[]>(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const isSearching = searching && tokens.length > 0;
    const visible = isSearching
      ? // Search ignores the category rail: every item is fair game.
        items.filter((item) => matchesQuery(item, tokens))
      : effectiveCategory === null ||
          effectiveCategory.toLowerCase() === ALL_CATEGORY
        ? items
        : items.filter((item) => item.category === effectiveCategory);
    const grid: GridCell[] = visible.map((item) => ({
      kind: 'item',
      key: item.id,
      item,
    }));
    // The None tile leads every category view, but not search
    // results — it isn't an effect anyone searches for.
    if (!isSearching && hasNone) {
      grid.unshift({ kind: 'none', key: '__none__' });
    }
    return grid;
  }, [items, effectiveCategory, searching, query, hasNone]);

  const renderCell = useCallback(
    ({ item: cell }: { item: GridCell }) =>
      cell.kind === 'none' ? (
        <NoneTile
          label={noneLabel ?? 'None'}
          selected={selectedId === null}
          onPress={handleNone}
        />
      ) : (
        <EffectTile
          item={cell.item}
          selected={cell.item.id === selectedId}
          onPress={handlePick}
        />
      ),
    [noneLabel, selectedId, handleNone, handlePick],
  );

  const keyExtractor = useCallback((cell: GridCell) => cell.key, []);

  const searchButton = (
    <Pressable
      onPress={searching ? cancelSearch : openSearch}
      accessibilityRole="button"
      accessibilityLabel={searching ? 'Close search' : 'Search effects'}
      accessibilityState={{ selected: searching }}
      hitSlop={8}
      style={({ pressed }) => [styles.searchButton, pressed && styles.tilePressed]}>
      <Ionicons
        name="search"
        size={19}
        color={searching ? colors.accent : colors.labelSecondary}
      />
    </Pressable>
  );

  return (
    <View style={styles.root}>
      {header !== undefined ? (
        <View style={styles.headerRow}>
          <View style={styles.headerContent}>{header}</View>
          {searchButton}
        </View>
      ) : null}

      {searching ? (
        <View style={styles.searchRow}>
          <View style={styles.searchField}>
            <Ionicons name="search" size={16} color={colors.labelSecondary} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              autoFocus
              placeholder="Search effects"
              placeholderTextColor={colors.labelTertiary}
              selectionColor={colors.accent}
              returnKeyType="search"
              autoCorrect={false}
              autoCapitalize="none"
              clearButtonMode="while-editing"
              accessibilityLabel="Search effects"
              style={styles.searchInput}
            />
          </View>
          <Pressable
            onPress={cancelSearch}
            accessibilityRole="button"
            accessibilityLabel="Cancel search"
            hitSlop={{ top: 8, bottom: 8 }}
            style={({ pressed }) => pressed && styles.tilePressed}>
            <Text style={styles.cancelText}>Cancel</Text>
          </Pressable>
        </View>
      ) : (
        <View style={styles.railRow}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.railContent}
            style={styles.rail}>
            {categories.map((category) => (
              <CategoryChip
                key={category}
                label={category}
                selected={category === effectiveCategory}
                onPress={handleCategory}
              />
            ))}
          </ScrollView>
          {/* No header row to host it: the search icon rides the
              rail's right end instead, same tap target either way. */}
          {header === undefined ? searchButton : null}
        </View>
      )}

      <FlatList
        data={cells}
        renderItem={renderCell}
        keyExtractor={keyExtractor}
        numColumns={NUM_COLUMNS}
        extraData={selectedId}
        style={styles.grid}
        contentContainerStyle={styles.gridContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        ListEmptyComponent={
          <Text style={styles.emptyText}>
            {searching && query.trim()
              ? `No effects match “${query.trim()}”`
              : 'Nothing here yet'}
          </Text>
        }
      />

      {adjust !== undefined ? <View style={styles.adjustBar}>{adjust}</View> : null}
    </View>
  );
});

const styles = StyleSheet.create({
  root: {
    flex: 1,
    minHeight: 0,
    backgroundColor: colors.panel,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 44,
    paddingLeft: spacing.lg,
    paddingRight: spacing.sm,
  },
  headerContent: { flex: 1, minWidth: 0 },
  searchButton: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  railRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingRight: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.hairline,
  },
  rail: { flex: 1, minWidth: 0 },
  railContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
    paddingHorizontal: spacing.lg,
  },
  chip: {
    paddingTop: spacing.sm,
    gap: 6,
  },
  chipText: {
    fontSize: 14,
    fontWeight: '500',
    color: colors.labelSecondary,
  },
  chipTextSelected: {
    fontWeight: '600',
    color: colors.label,
  },
  chipUnderline: {
    height: 2,
    borderRadius: 1,
    backgroundColor: 'transparent',
  },
  chipUnderlineSelected: {
    backgroundColor: colors.label,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.hairline,
  },
  searchField: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    height: 36,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.elevated,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    fontSize: 15,
    color: colors.label,
    padding: 0,
  },
  cancelText: {
    fontSize: 15,
    fontWeight: '500',
    color: colors.accent,
  },
  grid: {
    flex: 1,
    minHeight: 0,
  },
  gridContent: {
    padding: spacing.sm,
    paddingBottom: spacing.lg,
  },
  // Fixed quarter-width cells (padding = gutter) so a short last
  // row keeps tile size instead of stretching to fill.
  cell: {
    width: '25%',
    padding: spacing.xs,
  },
  tile: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 76,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.xs,
    borderRadius: radius.md,
    backgroundColor: colors.elevated,
    borderWidth: 1.5,
    borderColor: 'transparent',
  },
  tileSelected: {
    borderColor: colors.accent,
    backgroundColor: colors.accentDim,
  },
  tilePressed: { opacity: 0.8 },
  tileLabel: {
    fontSize: 11,
    fontWeight: '500',
    lineHeight: 14,
    textAlign: 'center',
    color: colors.labelSecondary,
  },
  tileLabelSelected: { color: colors.label },
  badge: {
    position: 'absolute',
    top: 5,
    right: 5,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: radius.pill,
    backgroundColor: colors.accent,
  },
  badgeText: {
    fontSize: 8,
    fontWeight: '700',
    letterSpacing: 0.4,
    color: colors.onAccent,
  },
  emptyText: {
    paddingTop: spacing.xxl,
    paddingHorizontal: spacing.lg,
    fontSize: 14,
    textAlign: 'center',
    color: colors.labelSecondary,
  },
  adjustBar: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.lg,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.hairline,
    backgroundColor: colors.panel,
  },
});
