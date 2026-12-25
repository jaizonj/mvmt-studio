import Ionicons from '@expo/vector-icons/Ionicons';
import Slider from '@react-native-community/slider';
import { memo, useCallback, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  type TextStyle,
} from 'react-native';

import { SegmentedControl } from './SegmentedControl';
import {
  hapticError,
  hapticImpact,
  hapticSelection,
  hapticSnap,
  hapticSuccess,
  hapticTick,
  hapticWarning,
} from '../lib/haptics';
import { CurrentLineRise } from './ui/musicMotion';
import { DEFAULT_FPS, framesToSeconds } from '../lib/edl';
import {
  LYRIC_ANIMATION_CATEGORIES,
  PICKER_ANIMATIONS,
  lyricAnimationById,
  type LyricAnimation,
  type LyricAnimationCategory,
} from '../lib/lyricAnimations';
import {
  LYRIC_FONT_CATEGORIES,
  LYRIC_FONTS,
  lyricFontById,
  type LyricFont,
  type LyricFontCategory,
} from '../lib/lyricFonts';
import {
  defaultLyricStyle,
  groupWhisperSegments,
  mergeLyricLines,
  newLyricLineId,
  splitLineAtWord,
} from '../lib/lyrics';
import { ensureModel, modelState, transcribe } from '../lib/whisper';
import { useStudio } from '../store/StudioContext';
import type { TickStore } from '../lib/tickStore';
import type { LyricLine } from '../types';
import { colors, formatTime, radius, spacing, type as typeScale } from '../theme';

/**
 * LyricsPanel — the Edit screen's lyrics section (Jaizon, 2026-11-10).
 *
 * Detection is Whisper SMALL on-device, DETECTION ONLY (no lookup):
 * the model (~470MB) downloads on first use, then transcription runs
 * locally. The grouper (src/lib/lyrics.ts) decides the lines —
 * pauses, sentence ends and length caps — and they land on the SONG
 * timeline (frames), editable here.
 *
 * Layout: a slim header carries the title, the Detect action and its
 * progress, and the show/hide switch; below it, two tabs.
 * - Lines: the line-by-line editor (text, ±0.1s / ±1-frame nudges,
 *   split, merge, delete, global shift) plus tap-to-sync.
 * - Style: ONE shared style for ALL lines — fonts and animations
 *   in browse categories with search and per-project favorites
 *   (Styles Redesign Stage 1), plus outline, position and the other
 *   global controls. There is no per-line style by design: the
 *   controls are grouped under an "All lines" header so it reads
 *   as global, and every change flows through the one resolved style
 *   into the preview overlay (all lines, immediately) and the export
 *   payload.
 *
 * Per Jaizon: there is deliberately NO "remove downloaded model"
 * control anywhere — the model UI is state, progress and errors only.
 */

/** "+0.37s" / "−0.50s" / "0.00s" readout for the offset drag bar. */
function formatOffsetSeconds(frames: number): string {
  const seconds = frames / DEFAULT_FPS;
  const sign = seconds > 0 ? '+' : seconds < 0 ? '−' : '';
  return `${sign}${Math.abs(seconds).toFixed(2)}s`;
}

interface LyricsPanelProps {
  /** Song frame that composition frame 0 maps to (the region start). */
  regionStartFrame: number;
  /** Preview playhead (composition seconds) as a tick store: the
   *  panel subscribes only to WHICH line is current, so 4Hz ticks
   *  don't re-render it; tap-time reads use store.get(). */
  positionStore: TickStore<number>;
  isPlaying: boolean;
  onSeek: (compositionSeconds: number) => void;
  onPlay: () => void;
  onPause: () => void;
}

const FRAME_0_1S = Math.round(DEFAULT_FPS * 0.1); // 3 frames at 30fps
/** Stable empties / option lists (perf audit 2026-12-24): this panel
 *  re-renders on lyric edits and current-line changes, so
 *  anything rebuilt per render here is rebuilt 4×/sec. */
const EMPTY_LINES: LyricLine[] = [];
const EMPTY_IDS: string[] = [];
const LYRICS_TAB_OPTIONS = [
  { value: 'lines' as const, label: 'Lines' },
  { value: 'style' as const, label: 'Style' },
];
const LYRIC_BACKGROUND_OPTIONS = [
  { value: 'none' as const, label: 'None' },
  { value: 'pill' as const, label: 'Pill' },
];
const LYRIC_POSITION_OPTIONS = [
  { value: 'top' as const, label: 'Top' },
  { value: 'center' as const, label: 'Center' },
  { value: 'bottom' as const, label: 'Bottom' },
];
/** Outline width range (ratio of font size). In the preview overlay
 *  the ratio IS the outline distance in points once multiplied by
 *  the font size — at the default lyric size on a phone-width stage
 *  this range reads as roughly 1pt to 9pt of outline, so the whole
 *  slider travel is visible. The export draws the same ratio as a
 *  real text stroke. */
const STROKE_MIN = 0.03;
const STROKE_MAX = 0.3;
const STROKE_DEFAULT = 0.12;
const COLOR_SWATCHES = [
  '#F4F1E9',
  '#FFFFFF',
  '#00C2D1',
  '#FFD60A',
  '#FF9F0A',
  '#FF6482',
  '#FF453A',
  '#64D2FF',
  '#BF5AF2',
  '#101114',
];
const PILL_SWATCHES = ['rgba(10,10,12,0.55)', 'rgba(10,10,12,0.8)', '#00C2D1', '#F4F1E9', '#101114'];

/** Words fully before the cursor = index of the first word of the second half. */
function wordIndexAtCursor(text: string, cursor: number): number {
  const re = /\S+/g;
  let match: RegExpExecArray | null;
  let count = 0;
  while ((match = re.exec(text)) !== null) {
    if (match.index + match[0].length <= cursor) count += 1;
    else break;
  }
  return count;
}

function isHexColor(value: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(value.trim());
}

/** Favorites sort to the top of a list; catalog order is kept within each group. */
function favoritesFirst<T extends { id: string }>(items: T[], favoriteIds: string[]): T[] {
  return [...items].sort((a, b) => Number(favoriteIds.includes(b.id)) - Number(favoriteIds.includes(a.id)));
}

/** Horizontal category chips above a picker list (Styles Redesign Stage 1). */
const CategoryChips = memo(function CategoryChips<T extends string>({
  categories,
  value,
  onChange,
  label,
}: {
  categories: readonly T[];
  value: 'All' | T;
  onChange: (c: 'All' | T) => void;
  label: string;
}) {
  const allCategories = useMemo(() => ['All', ...categories] as ('All' | T)[], [categories]);
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipScroll}>
      <View style={styles.chipRow}>
        {allCategories.map((c) => {
          const isCurrent = value === c;
          return (
            <Pressable
              key={c}
              onPress={() => {
                if (!isCurrent) hapticSelection();
                onChange(c);
              }}
              accessibilityRole="button"
              accessibilityState={{ selected: isCurrent }}
              accessibilityLabel={`${label} category ${c}`}
              style={[styles.categoryChip, isCurrent && styles.chipCurrent]}>
              <Text style={[styles.categoryChipText, isCurrent && styles.categoryChipTextCurrent]}>{c}</Text>
            </Pressable>
          );
        })}
      </View>
    </ScrollView>
  );
}) as <T extends string>(props: {
  categories: readonly T[];
  value: 'All' | T;
  onChange: (c: 'All' | T) => void;
  label: string;
}) => ReactNode;

/** One picker chip: the label picks the style, the heart favorites it.
 *  Two sibling Pressables (never nested) so a heart tap never also
 *  picks the style. */
const StylePickChip = memo(function StylePickChip({
  id,
  label,
  fontFamily,
  fontWeight,
  fontSize,
  labelColor,
  selected,
  favorite,
  onPick,
  onToggleFavorite,
  accessibilityLabel,
}: {
  id: string;
  label: string;
  fontFamily?: string;
  fontWeight: TextStyle['fontWeight'];
  fontSize: number;
  labelColor: string;
  selected: boolean;
  favorite: boolean;
  onPick: (id: string) => void;
  onToggleFavorite: (id: string) => void;
  accessibilityLabel: string;
}) {
  return (
    <View style={[styles.pickChip, selected && styles.chipCurrent]}>
      <Pressable
        onPress={() => {
          if (!selected) hapticSelection();
          onPick(id);
        }}
        accessibilityRole="button"
        accessibilityState={{ selected }}
        accessibilityLabel={accessibilityLabel}
        style={styles.pickChipLabel}>
        <Text style={{ fontFamily, fontWeight, fontSize, color: labelColor }}>{label}</Text>
      </Pressable>
      <Pressable
        onPress={() => {
          hapticSelection();
          onToggleFavorite(id);
        }}
        accessibilityRole="button"
        accessibilityState={{ selected: favorite }}
        accessibilityLabel={`${favorite ? 'Unfavorite' : 'Favorite'} ${label}`}
        hitSlop={6}
        style={styles.pickChipHeart}>
        <Ionicons
          name={favorite ? 'heart' : 'heart-outline'}
          size={14}
          color={favorite ? colors.accent : colors.labelTertiary}
        />
      </Pressable>
    </View>
  );
});

/** A grouped section inside the Style tab (category header + wrapping chips). */
function StyleSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.styleSection}>
      <Text style={styles.sectionHeader}>{title}</Text>
      {children}
    </View>
  );
}

/** A collapsible group inside the Style tab (Edit consolidation,
 *  2026-11-13 — the Style tab was the worst of the clutter): the
 *  tab's three concerns — Font, Text, Animation — each fold behind
 *  a header showing the current choice, so the tab stops sprawling.
 *  One group open at a time (accordion); while the search box has
 *  text, Font and Animation both stay open so matches are visible.
 *  Everything inside is props-driven, so folding loses no state. */
function StyleGroup({
  title,
  summary,
  open,
  onToggle,
  children,
}: {
  title: string;
  summary?: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <View style={styles.styleGroup}>
      <Pressable
        style={styles.styleGroupHeader}
        onPress={() => {
          hapticSelection();
          onToggle();
        }}
        accessibilityRole="button"
        accessibilityLabel={`${title} style group`}
        accessibilityState={{ expanded: open }}>
        <Text style={styles.styleGroupTitle}>{title}</Text>
        {summary ? (
          <Text style={styles.styleGroupSummary} numberOfLines={1}>
            {summary}
          </Text>
        ) : null}
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={colors.labelSecondary} />
      </Pressable>
      {open ? <View style={styles.styleGroupBody}>{children}</View> : null}
    </View>
  );
}

const FontChips = memo(function FontChips({
  fonts,
  currentId,
  bold,
  favoriteIds,
  onPick,
  onToggleFavorite,
}: {
  fonts: LyricFont[];
  currentId: string;
  bold: boolean;
  favoriteIds: string[];
  onPick: (id: string) => void;
  onToggleFavorite: (id: string) => void;
}) {
  return (
    <View style={styles.pickRow}>
      {fonts.map((font) => {
        const isCurrent = currentId === font.id;
        return (
          <StylePickChip
            key={font.id}
            id={font.id}
            label={font.displayName}
            fontFamily={font.family}
            fontWeight={bold && font.kind === 'system' ? '700' : '400'}
            fontSize={15}
            labelColor={isCurrent ? colors.accent : colors.label}
            selected={isCurrent}
            favorite={favoriteIds.includes(font.id)}
            onPick={onPick}
            onToggleFavorite={onToggleFavorite}
            accessibilityLabel={`Font ${font.displayName}`}
          />
        );
      })}
    </View>
  );
});

const AnimationChips = memo(function AnimationChips({
  animations,
  currentId,
  favoriteIds,
  onPick,
  onToggleFavorite,
}: {
  animations: LyricAnimation[];
  currentId: string;
  favoriteIds: string[];
  onPick: (id: string) => void;
  onToggleFavorite: (id: string) => void;
}) {
  return (
    <View style={styles.pickRow}>
      {animations.map((animation) => {
        const isCurrent = currentId === animation.id;
        return (
          <StylePickChip
            key={animation.id}
            id={animation.id}
            label={animation.name}
            fontWeight="400"
            fontSize={13}
            labelColor={isCurrent ? colors.accent : colors.label}
            selected={isCurrent}
            favorite={favoriteIds.includes(animation.id)}
            onPick={onPick}
            onToggleFavorite={onToggleFavorite}
            accessibilityLabel={`Animation ${animation.name}`}
          />
        );
      })}
    </View>
  );
});

/** Memoized: with stable editor callbacks it only re-renders for
 *  the current lyric line changes, or real lyric edits;
 *  its line rows and style chips below bail out individually. */
export const LyricsPanel = memo(function LyricsPanel({
  regionStartFrame,
  positionStore,
  isPlaying,
  onSeek,
  onPlay,
  onPause,
  bare,
}: LyricsPanelProps & { bare?: boolean }) {
  const studio = useStudio();
  const { track, lyrics } = studio;
  const lines = lyrics?.lines ?? EMPTY_LINES;
  const style = lyrics?.style;

  const [tab, setTab] = useState<'lines' | 'style'>('lines');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [syncMode, setSyncMode] = useState(false);
  const [phase, setPhase] = useState<'idle' | 'model' | 'transcribe'>('idle');
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [sizeDraft, setSizeDraft] = useState<number | null>(null);
  const [widthDraft, setWidthDraft] = useState<number | null>(null);
  const [offsetDraft, setOffsetDraft] = useState<number | null>(null);
  const [strokeDraft, setStrokeDraft] = useState<number | null>(null);
  const [nudgeDraft, setNudgeDraft] = useState<number | null>(null);
  const [hexDraft, setHexDraft] = useState('');
  // Style tab: search + category filters (Styles Redesign Stage 1).
  const [styleSearch, setStyleSearch] = useState('');
  const [fontCategory, setFontCategory] = useState<'All' | LyricFontCategory>('All');
  const [animationCategory, setAnimationCategory] = useState<'All' | LyricAnimationCategory>('All');
  // Style tab groups (Edit consolidation, 2026-11-13): Font / Text /
  // Animation fold behind headers showing the current choice.
  const [openStyleGroup, setOpenStyleGroup] = useState<'font' | 'text' | 'animation' | null>('font');
  const toggleStyleGroup = useCallback(
    (group: 'font' | 'text' | 'animation') =>
      setOpenStyleGroup((current) => (current === group ? null : group)),
    [],
  );
  const toggleFontGroup = useCallback(() => toggleStyleGroup('font'), [toggleStyleGroup]);
  // Slider haptic detents (map §3.6/§4): these sliders live-commit,
  // so detent ticks only — no release tap, and ref math only so a
  // move event gains no render work. First move of a drag seeds the
  // bucket silently; snap feel at zero for centred sliders.
  const sliderDetentsRef = useRef<Record<string, number>>({});
  const noteSliderDetent = (key: string, v: number, detentStep: number, snapAtZero = false) => {
    const bucket = Math.round(v / detentStep);
    const last = sliderDetentsRef.current[key];
    if (last === undefined) {
      sliderDetentsRef.current[key] = bucket;
      return;
    }
    if (bucket === last) return;
    sliderDetentsRef.current[key] = bucket;
    if (snapAtZero && bucket === 0) hapticSnap();
    else hapticTick();
  };
  const resetSliderDetent = (key: string) => {
    delete sliderDetentsRef.current[key];
  };
  const toggleTextGroup = useCallback(() => toggleStyleGroup('text'), [toggleStyleGroup]);
  const toggleAnimationGroup = useCallback(() => toggleStyleGroup('animation'), [toggleStyleGroup]);

  const selectedIndex = lines.findIndex((l) => l.id === selectedId);
  const selected = selectedIndex >= 0 ? lines[selectedIndex] : null;
  // Playhead: exact frame at tap time from the store; for render,
  // only the current line's id — it changes at line boundaries, not
  // at the 4Hz tick rate, so the panel stays still during playback.
  const getPlayheadSongFrame = useCallback(
    () => Math.round(positionStore.get() * DEFAULT_FPS) + regionStartFrame,
    [positionStore, regionStartFrame],
  );
  const getCurrentLineId = useCallback(() => {
    const frame = getPlayheadSongFrame();
    return lines.find((l) => frame >= l.startFrame && frame < l.endFrame)?.id ?? null;
  }, [getPlayheadSongFrame, lines]);
  const currentLineId = useSyncExternalStore(
    positionStore.subscribe,
    getCurrentLineId,
    getCurrentLineId,
  );
  const compSecondsOf = useCallback(
    (songFrame: number) => Math.max(0, framesToSeconds(songFrame - regionStartFrame, DEFAULT_FPS)),
    [regionStartFrame],
  );

  // ---- Style tab derived lists ---------------------------------------
  // The stored ids resolve through the catalogs, so a project styled
  // with an aliased animation still highlights its survivor.
  const favoriteFontIds = lyrics?.favoriteFontIds ?? EMPTY_IDS;
  const favoriteAnimationIds = lyrics?.favoriteAnimationIds ?? EMPTY_IDS;
  const effectiveFontId = style ? lyricFontById(style.fontId).id : '';
  const effectiveAnimationId = style ? lyricAnimationById(style.animationId).id : '';
  const styleQuery = styleSearch.trim().toLowerCase();
  // Derived catalog lists, memoized (perf audit 2026-12-24): the
  // 50-font / 50-animation catalogs were re-filtered, re-sorted and
  // re-grouped on every 4Hz playback tick while this panel was open.
  const fontMatches = useMemo(
    () =>
      LYRIC_FONTS.filter(
        (f) =>
          (fontCategory === 'All' || f.category === fontCategory) &&
          (styleQuery === '' || f.displayName.toLowerCase().includes(styleQuery)),
      ),
    [fontCategory, styleQuery],
  );
  const animationMatches = useMemo(
    () =>
      PICKER_ANIMATIONS.filter(
        (a) =>
          (animationCategory === 'All' || a.category === animationCategory) &&
          (styleQuery === '' || a.name.toLowerCase().includes(styleQuery)),
      ),
    [animationCategory, styleQuery],
  );
  const sortedFontMatches = useMemo(
    () => favoritesFirst(fontMatches, favoriteFontIds),
    [fontMatches, favoriteFontIds],
  );
  const sortedAnimationMatches = useMemo(
    () => favoritesFirst(animationMatches, favoriteAnimationIds),
    [animationMatches, favoriteAnimationIds],
  );
  const fontGroups = useMemo(
    () =>
      LYRIC_FONT_CATEGORIES.map((category) => ({
        category,
        fonts: favoritesFirst(
          LYRIC_FONTS.filter((f) => f.category === category),
          favoriteFontIds,
        ),
      })),
    [favoriteFontIds],
  );
  const animationGroups = useMemo(
    () =>
      LYRIC_ANIMATION_CATEGORIES.map((category) => ({
        category,
        animations: favoritesFirst(
          PICKER_ANIMATIONS.filter((a) => a.category === category),
          favoriteAnimationIds,
        ),
      })),
    [favoriteAnimationIds],
  );
  // Grouped sections only when browsing everything unfiltered.
  const showFontGroups = fontCategory === 'All' && styleQuery === '';
  const showAnimationGroups = animationCategory === 'All' && styleQuery === '';
  // While searching, Font and Animation both stay open so matches
  // are visible; otherwise one group at a time (accordion).
  const fontOpen = styleQuery !== '' || openStyleGroup === 'font';
  const animationOpen = styleQuery !== '' || openStyleGroup === 'animation';
  const textOpen = openStyleGroup === 'text';
  const textGroupSummary = style
    ? `Size ${Math.round(style.sizeRatio * 100)}% · ${
        style.position.charAt(0).toUpperCase() + style.position.slice(1)
      }`
    : '';
  const favoriteFonts = useMemo(
    () => LYRIC_FONTS.filter((f) => favoriteFontIds.includes(f.id)),
    [favoriteFontIds],
  );
  const favoriteAnimations = useMemo(
    () => PICKER_ANIMATIONS.filter((a) => favoriteAnimationIds.includes(a.id)),
    [favoriteAnimationIds],
  );

  // Stable style callbacks for the memoized chip lists / segmented
  // controls (studio setters are useCallbacks in the store).
  const {
    setLyricStyle,
    toggleFavoriteLyricFont,
    toggleFavoriteLyricAnimation,
    updateLyricLine,
    addLyricLine,
    deleteLyricLine,
  } = studio;
  const pickFont = useCallback((id: string) => setLyricStyle({ fontId: id }), [setLyricStyle]);
  const setLyricBackground = useCallback(
    (v: 'none' | 'pill') => setLyricStyle({ background: v }),
    [setLyricStyle],
  );
  const setLyricPosition = useCallback(
    (v: 'top' | 'center' | 'bottom') => setLyricStyle({ position: v }),
    [setLyricStyle],
  );

  // ---- Detection -----------------------------------------------------
  const runDetect = () => {
    if (!track || phase !== 'idle') return;
    const doRun = async (confirmedReplace = false) => {
      // Detect start tap; the replace-confirm path already thudded,
      // so it doesn't double-fire here.
      if (!confirmedReplace) hapticSelection();
      setError(null);
      try {
        if (modelState() !== 'ready') {
          setPhase('model');
          setProgress(0);
          await ensureModel(setProgress);
        }
        setPhase('transcribe');
        setProgress(0);
        const segments = await transcribe(track.uri, setProgress);
        const grouped = groupWhisperSegments(segments, DEFAULT_FPS);
        if (grouped.length === 0) {
          // A detection with no real words — annotations only, or
          // nothing at all — is not a result: save nothing, so it
          // can never wipe the lines the project already has. The
          // empty lyrics object is only set for a first detection
          // (no lines yet), where there is nothing to keep.
          if (lines.length === 0) {
            studio.setLyrics({ lines: [], style: style ?? defaultLyricStyle() });
          }
          hapticError();
          setError('No lyrics were detected in this song — you can add lines by hand below.');
          return;
        }
        studio.setLyrics({ lines: grouped, style: style ?? defaultLyricStyle() });
        studio.setLyricsEnabled(true);
        setSelectedId(grouped[0].id);
        hapticSuccess();
      } catch (e) {
        hapticError();
        setError(e instanceof Error ? e.message : 'Lyrics detection failed.');
      } finally {
        setPhase('idle');
        setProgress(0);
      }
    };
    if (lines.length > 0) {
      hapticWarning();
      Alert.alert('Replace lyrics?', 'Detecting again replaces the lines you have now.', [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Replace',
          style: 'destructive',
          onPress: () => {
            hapticImpact('medium');
            void doRun(true);
          },
        },
      ]);
    } else {
      void doRun();
    }
  };

  // ---- Line operations ------------------------------------------------
  const handleSelectLine = useCallback(
    (line: LyricLine) => {
      setSelectedId(line.id);
      onSeek(compSecondsOf(line.startFrame));
    },
    [onSeek, compSecondsOf],
  );
  const handleCommitLineText = useCallback(
    (line: LyricLine, text: string) => updateLyricLine(line.id, { text }),
    [updateLyricLine],
  );

  const handleNudge = useCallback(
    (line: LyricLine, edge: 'start' | 'end', delta: number) => {
    if (edge === 'start') {
        updateLyricLine(line.id, {
          startFrame: Math.max(0, line.startFrame + delta),
        // Timed words travel with the line's start.
        ...(line.words
          ? {
              words: line.words.map((w) => ({
                ...w,
                startFrame: Math.max(0, w.startFrame + delta),
                endFrame: Math.max(1, w.endFrame + delta),
              })),
            }
          : {}),
      });
    } else {
        updateLyricLine(line.id, { endFrame: Math.max(line.startFrame + 1, line.endFrame + delta) });
      }
    },
    [updateLyricLine],
  );

  const handleSplit = useCallback(
    (line: LyricLine, wordIndex: number) => {
      const parts = splitLineAtWord(line, wordIndex);
      if (!parts) return;
      const [a, b] = parts;
      updateLyricLine(a.id, { text: a.text, endFrame: a.endFrame, words: a.words });
      addLyricLine(b);
      setSelectedId(b.id);
    },
    [updateLyricLine, addLyricLine],
  );

  const handleMergeDown = useCallback(
    (line: LyricLine) => {
      const index = lines.findIndex((l) => l.id === line.id);
      const next = lines[index + 1];
      if (!next) return;
      const merged = mergeLyricLines(line, next);
      updateLyricLine(line.id, {
        text: merged.text,
        startFrame: merged.startFrame,
        endFrame: merged.endFrame,
        words: merged.words,
      });
      deleteLyricLine(next.id);
    },
    [lines, updateLyricLine, deleteLyricLine],
  );

  const handleDelete = useCallback(
    (line: LyricLine) => {
      hapticWarning();
      Alert.alert('Delete this line?', line.text, [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            hapticImpact('medium');
            deleteLyricLine(line.id);
            if (selectedId === line.id) setSelectedId(null);
          },
        },
      ]);
    },
    [deleteLyricLine, selectedId],
  );

  const handleAddLine = () => {
    const playheadSongFrame = getPlayheadSongFrame();
    const start =
      lines.length > 0 ? Math.max(playheadSongFrame, lines[lines.length - 1].endFrame) : playheadSongFrame;
    const line: LyricLine = {
      id: newLyricLineId(),
      text: 'New line',
      startFrame: start,
      endFrame: start + 2 * DEFAULT_FPS,
    };
    if (!lyrics) studio.setLyrics({ lines: [line], style: defaultLyricStyle() });
    else studio.addLyricLine(line);
    setSelectedId(line.id);
  };

  const handleTapSync = () => {
    hapticTick();
    const playheadSongFrame = getPlayheadSongFrame();
    if (!selected) {
      const next = lines.find((l) => l.endFrame > playheadSongFrame);
      if (next) setSelectedId(next.id);
      return;
    }
    const frame = playheadSongFrame;
    studio.updateLyricLine(selected.id, {
      startFrame: frame,
      endFrame: Math.max(selected.endFrame, frame + Math.round(DEFAULT_FPS / 2)),
    });
    const following = lines[selectedIndex + 1];
    if (following) setSelectedId(following.id);
  };

  const previewAnimation = useCallback(
    (animationId: string) => {
      setLyricStyle({ animationId });
      const target = selected ?? lines[0];
      if (target) {
        onSeek(compSecondsOf(target.startFrame));
        onPlay();
      }
    },
    [setLyricStyle, selected, lines, onSeek, onPlay, compSecondsOf],
  );

  const applyHex = () => {
    if (isHexColor(hexDraft)) {
      hapticSelection();
      studio.setLyricStyle({ color: hexDraft.trim().toUpperCase() });
      setHexDraft('');
    } else if (hexDraft.trim() !== '') {
      hapticWarning();
    }
  };

  // ---- Render ----------------------------------------------------------
  // `bare` (Edit consolidation, 2026-11-13): embedded in a
  // CollapsibleSection, the section supplies the outer spacing and
  // header — the panel renders without its section wrapper.
  const body = (
    <View style={styles.panel}>
        {/* Slim header: title + count, Detect (or live progress) on
            the right, show/hide switch under it. Always visible,
            whichever tab is open. */}
        <View style={styles.headerRow}>
          {/* When embedded in a CollapsibleSection (Edit
              consolidation, 2026-11-13) the section header already
              carries the title — the panel's own title is skipped,
              but the line count and Detect stay. */}
          {!bare ? <Text style={styles.title}>Lyrics</Text> : null}
          {lines.length > 0 ? (
            <Text style={styles.countLabel}>
              {lines.length} line{lines.length === 1 ? '' : 's'}
            </Text>
          ) : null}
          <View style={styles.headerSpacer} />
          {track ? (
            phase !== 'idle' ? (
              <View style={styles.busyRow}>
                <ActivityIndicator color={colors.accent} size="small" />
                <Text style={styles.busyLabel}>
                  {phase === 'model' ? 'Model' : 'Detecting'}
                  {progress > 0 ? ` ${Math.round(progress * 100)}%` : ''}
                </Text>
              </View>
            ) : (
              <Pressable
                style={styles.detectButton}
                onPress={runDetect}
                accessibilityRole="button"
                accessibilityLabel={lines.length > 0 ? 'Detect lyrics again' : 'Detect lyrics'}>
                <Ionicons name="sparkles" size={15} color={colors.onAccent} />
                <Text style={styles.detectButtonText}>{lines.length > 0 ? 'Detect again' : 'Detect lyrics'}</Text>
              </Pressable>
            )
          ) : null}
        </View>
        {phase !== 'idle' ? (
          <>
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: `${Math.round(progress * 100)}%` }]} />
            </View>
            <Text style={styles.caption}>
              {phase === 'model'
                ? 'Downloading the Whisper model (~470MB) — it runs on this phone, nothing is uploaded.'
                : 'Listening to the song and writing the lines…'}
            </Text>
          </>
        ) : null}

        {!track ? (
          <Text style={styles.caption}>Load a song first — lyrics are detected from the track itself.</Text>
        ) : (
          <>
            {lyrics ? (
              <View style={styles.switchRow}>
                <Text style={styles.rowLabel}>Show lyrics on the video</Text>
                <Switch
                  value={studio.lyricsEnabled}
                  onValueChange={(v) => {
                    hapticSelection();
                    studio.setLyricsEnabled(v);
                  }}
                  trackColor={{ true: colors.accent, false: colors.elevated }}
                  thumbColor={colors.label}
                  accessibilityLabel="Show lyrics on the video"
                />
              </View>
            ) : null}
            {error ? <Text style={styles.errorText}>{error}</Text> : null}
            {lines.length === 0 && phase === 'idle' ? (
              <Text style={styles.caption}>
                Whisper Small listens to the song on this phone and writes the lines with timings — nothing is
                uploaded. The first detection downloads the model (~470MB, Wi-Fi recommended); after that it works
                offline. Detected lines are a draft: fix any words in the Lines tab.
              </Text>
            ) : null}

            <SegmentedControl<'lines' | 'style'>
              options={LYRICS_TAB_OPTIONS}
              value={tab}
              onChange={setTab}
              accessibilityLabel="Lyrics editor tabs"
            />

            {tab === 'lines' ? (
              <>
                {lines.length > 0 ? (
                  <>
                    <View style={styles.listBox}>
                      {lines.map((line, index) => (
                        <LyricLineRow
                          key={line.id}
                          line={line}
                          index={index}
                          isLast={index === lines.length - 1}
                          selected={line.id === selectedId}
                          isCurrent={line.id === currentLineId}
                          onSelect={handleSelectLine}
                          onCommitText={handleCommitLineText}
                          onNudge={handleNudge}
                          onSplit={handleSplit}
                          onMergeDown={handleMergeDown}
                          onDelete={handleDelete}
                        />
                      ))}
                    </View>

                    <View style={styles.toolRow}>
                      <Pressable style={styles.toolButton} onPress={handleAddLine} accessibilityRole="button" accessibilityLabel="Add line">
                        <Ionicons name="add" size={16} color={colors.label} />
                        <Text style={styles.toolButtonText}>Add line</Text>
                      </Pressable>
                      <View style={styles.shiftGroup}>
                        <Text style={styles.shiftLabel}>Shift all</Text>
                        <NudgeButton label="−1s" onPress={() => studio.shiftAllLyrics(-DEFAULT_FPS)} />
                        <NudgeButton label="−0.1s" onPress={() => studio.shiftAllLyrics(-FRAME_0_1S)} />
                        <NudgeButton label="+0.1s" onPress={() => studio.shiftAllLyrics(FRAME_0_1S)} />
                        <NudgeButton label="+1s" onPress={() => studio.shiftAllLyrics(DEFAULT_FPS)} />
                      </View>
                    </View>

                    {/* Fine-offset drag bar (Jaizon): nudges EVERY line
                        in preview + export without rewriting the
                        authored timings — the "off by half a second"
                        fix. Stored as ProjectLyrics.offsetFrames and
                        applied in buildCompositeLyrics. */}
                    <View style={styles.offsetBox}>
                      <View style={styles.sliderLabelRow}>
                        <Text style={styles.sliderLabel}>Fine offset</Text>
                        <Text style={styles.sliderValue}>
                          {formatOffsetSeconds(offsetDraft ?? studio.lyricsOffsetFrames)}
                        </Text>
                      </View>
                      <Slider
                        value={offsetDraft ?? studio.lyricsOffsetFrames}
                        minimumValue={-45}
                        maximumValue={45}
                        step={1}
                        onValueChange={(v) => {
                          noteSliderDetent('offset', v, 3, true);
                          // Live commit: a pick that only saved on
                          // release could be lost entirely (Jaizon:
                          // "the size I pick isn't rendering").
                          setOffsetDraft(v);
                          studio.setLyricsOffset(v);
                        }}
                        onSlidingStart={() => resetSliderDetent('offset')}
                        onSlidingComplete={() => {
                          resetSliderDetent('offset');
                          setOffsetDraft(null);
                        }}
                        minimumTrackTintColor={colors.accent}
                        maximumTrackTintColor={colors.elevated}
                        thumbTintColor={colors.label}
                        accessibilityLabel="Lyric fine offset"
                      />
                      <Text style={styles.caption}>
                        Drag to shift all lyrics earlier or later — for when the lines are off by a beat. Preview
                        and export follow; your line timings stay untouched.
                      </Text>
                    </View>

                    {/* Tap-to-sync. */}
                    <View style={styles.switchRow}>
                      <View style={styles.switchText}>
                        <Text style={styles.rowLabel}>Tap-to-sync</Text>
                        <Text style={styles.caption}>
                          Play the cut, then tap the big button the moment each line starts — it stamps the
                          selected line and moves to the next.
                        </Text>
                      </View>
                      <Switch
                        value={syncMode}
                        onValueChange={(v) => {
                          hapticSelection();
                          setSyncMode(v);
                        }}
                        trackColor={{ true: colors.accent, false: colors.elevated }}
                        thumbColor={colors.label}
                        accessibilityLabel="Tap-to-sync mode"
                      />
                    </View>
                    {syncMode ? (
                      <View style={styles.syncRow}>
                        <Pressable
                          style={styles.syncPlayButton}
                          onPress={() => {
                            hapticSelection();
                            if (isPlaying) onPause();
                            else onPlay();
                          }}
                          accessibilityRole="button"
                          accessibilityLabel={isPlaying ? 'Pause preview' : 'Play preview'}>
                          <Ionicons name={isPlaying ? 'pause' : 'play'} size={20} color={colors.label} />
                        </Pressable>
                        <Pressable
                          style={styles.tapButton}
                          onPress={handleTapSync}
                          accessibilityRole="button"
                          accessibilityLabel="Stamp the selected line at the playhead">
                          <Text style={styles.tapButtonText}>
                            {selected ? `TAP — “${truncate(selected.text, 18)}” starts here` : 'TAP — pick the line'}
                          </Text>
                        </Pressable>
                      </View>
                    ) : null}
                  </>
                ) : lyrics ? (
                  <Pressable style={styles.toolButton} onPress={handleAddLine} accessibilityRole="button" accessibilityLabel="Add a line by hand">
                    <Ionicons name="add" size={16} color={colors.label} />
                    <Text style={styles.toolButtonText}>Add a line by hand</Text>
                  </Pressable>
                ) : (
                  <Text style={styles.caption}>
                    No lines yet — tap Detect lyrics above, or switch to Style once lines exist.
                  </Text>
                )}
              </>
            ) : (
              /* ---- Style tab: ONE style for ALL lines. ---- */
              <>
                {!style ? (
                  <Text style={styles.caption}>
                    No style yet — detect lyrics or add a line first, then set the look here.
                  </Text>
                ) : (
                  <View style={styles.styleBox}>
                    <Text style={styles.groupHeader}>All lines</Text>
                    <Text style={styles.caption}>
                      One style for the whole song. Font, outline, position and animation apply to every line at
                      once — watch the preview above change as you pick.
                    </Text>

                    {/* Search — filters fonts and animations by name. */}
                    <View style={styles.searchRow}>
                      <Ionicons name="search" size={15} color={colors.labelTertiary} />
                      <TextInput
                        value={styleSearch}
                        onChangeText={setStyleSearch}
                        placeholder="Search fonts & animations"
                        placeholderTextColor={colors.labelTertiary}
                        autoCorrect={false}
                        style={styles.searchInput}
                        accessibilityLabel="Search fonts and animations"
                        clearButtonMode="while-editing"
                      />
                    </View>

                    <StyleGroup
                      title="Font"
                      summary={lyricFontById(effectiveFontId).displayName}
                      open={fontOpen}
                      onToggle={toggleFontGroup}>
                    <CategoryChips
                      categories={LYRIC_FONT_CATEGORIES}
                      value={fontCategory}
                      onChange={setFontCategory}
                      label="Font"
                    />
                    {showFontGroups ? (
                      <>
                        {favoriteFonts.length > 0 ? (
                          <StyleSection title="★ Favorites">
                            <FontChips
                              fonts={favoriteFonts}
                              currentId={effectiveFontId}
                              bold={style.bold}
                              favoriteIds={favoriteFontIds}
                              onPick={pickFont}
                              onToggleFavorite={toggleFavoriteLyricFont}
                            />
                          </StyleSection>
                        ) : null}
                        {fontGroups.map(({ category, fonts }) => (
                          <StyleSection key={category} title={category}>
                            <FontChips
                              fonts={fonts}
                              currentId={effectiveFontId}
                              bold={style.bold}
                              favoriteIds={favoriteFontIds}
                              onPick={pickFont}
                              onToggleFavorite={toggleFavoriteLyricFont}
                            />
                          </StyleSection>
                        ))}
                      </>
                    ) : fontMatches.length === 0 ? (
                      <Text style={styles.caption}>No fonts match “{styleSearch.trim()}”.</Text>
                    ) : (
                      <FontChips
                        fonts={sortedFontMatches}
                        currentId={effectiveFontId}
                        bold={style.bold}
                        favoriteIds={favoriteFontIds}
                        onPick={pickFont}
                        onToggleFavorite={toggleFavoriteLyricFont}
                      />
                    )}
                    </StyleGroup>

                    <StyleGroup
                      title="Text"
                      summary={textGroupSummary}
                      open={textOpen}
                      onToggle={toggleTextGroup}>
                    <View style={styles.sliderLabelRow}>
                      <Text style={styles.sliderLabel}>Size</Text>
                      <Text style={styles.sliderValue}>{Math.round(style.sizeRatio * 100)}%</Text>
                    </View>
                    <Slider
                      value={sizeDraft ?? style.sizeRatio}
                      minimumValue={0.04}
                      maximumValue={0.16}
                      step={0.005}
                      onValueChange={(v) => {
                        noteSliderDetent('size', v, 0.01);
                        // Live commit (see the Fine offset slider):
                        // the pick applies as it moves, never only
                        // on release.
                        setSizeDraft(v);
                        studio.setLyricStyle({ sizeRatio: v });
                      }}
                      onSlidingStart={() => resetSliderDetent('size')}
                      onSlidingComplete={() => {
                        resetSliderDetent('size');
                        setSizeDraft(null);
                      }}
                      minimumTrackTintColor={colors.accent}
                      maximumTrackTintColor={colors.elevated}
                      thumbTintColor={colors.label}
                      accessibilityLabel="Lyric size"
                    />

                    {/* Width — how wide a line may run before it
                        wraps onto the next row (Jaizon, 2026-11-12:
                        long lines were running off the frame in
                        TikTok/Instagram posts). */}
                    <View style={styles.sliderLabelRow}>
                      <Text style={styles.sliderLabel}>Width</Text>
                      <Text style={styles.sliderValue}>
                        {Math.round((widthDraft ?? style.maxWidthRatio ?? 0.88) * 100)}%
                      </Text>
                    </View>
                    <Slider
                      value={widthDraft ?? style.maxWidthRatio ?? 0.88}
                      minimumValue={0.5}
                      maximumValue={0.9}
                      step={0.01}
                      onValueChange={(v) => {
                        noteSliderDetent('width', v, 0.02);
                        setWidthDraft(v);
                        studio.setLyricStyle({ maxWidthRatio: v });
                      }}
                      onSlidingStart={() => resetSliderDetent('width')}
                      onSlidingComplete={() => {
                        resetSliderDetent('width');
                        setWidthDraft(null);
                      }}
                      minimumTrackTintColor={colors.accent}
                      maximumTrackTintColor={colors.elevated}
                      thumbTintColor={colors.label}
                      accessibilityLabel="Lyric line width"
                    />
                    <Text style={styles.caption}>
                      Narrower lines wrap sooner — nothing runs off the edges.
                    </Text>

                    <Text style={styles.sliderLabel}>Colour</Text>
                    <SwatchRow
                      swatches={COLOR_SWATCHES}
                      value={style.color}
                      onPick={(c) => studio.setLyricStyle({ color: c })}
                    />
                    <View style={styles.hexRow}>
                      <TextInput
                        value={hexDraft}
                        onChangeText={setHexDraft}
                        placeholder="#RRGGBB"
                        placeholderTextColor={colors.labelTertiary}
                        autoCapitalize="characters"
                        autoCorrect={false}
                        style={styles.hexInput}
                        onSubmitEditing={applyHex}
                        accessibilityLabel="Custom lyric colour, hex"
                      />
                      <Pressable style={styles.hexApply} onPress={applyHex} accessibilityRole="button" accessibilityLabel="Apply custom colour">
                        <Text style={styles.hexApplyText}>Apply</Text>
                      </Pressable>
                    </View>

                    <View style={styles.switchRow}>
                      <Text style={styles.rowLabel}>Bold</Text>
                      <Switch
                        value={style.bold}
                        onValueChange={(v) => {
                          hapticSelection();
                          studio.setLyricStyle({ bold: v });
                        }}
                        trackColor={{ true: colors.accent, false: colors.elevated }}
                        thumbColor={colors.label}
                        accessibilityLabel="Bold lyrics"
                      />
                    </View>

                    {/* Outline — a global, all-lines setting. */}
                    <View style={styles.switchRow}>
                      <Text style={styles.rowLabel}>Outline (all lines)</Text>
                      <Switch
                        value={!!style.strokeColor}
                        onValueChange={(v) => {
                          hapticSelection();
                          studio.setLyricStyle(
                            v
                              ? { strokeColor: '#000000', strokeWidthRatio: style.strokeWidthRatio ?? STROKE_DEFAULT }
                              : { strokeColor: undefined },
                          );
                        }}
                        trackColor={{ true: colors.accent, false: colors.elevated }}
                        thumbColor={colors.label}
                        accessibilityLabel="Lyric outline for all lines"
                      />
                    </View>
                    {style.strokeColor ? (
                      <>
                        <SwatchRow
                          swatches={COLOR_SWATCHES}
                          value={style.strokeColor}
                          onPick={(c) => studio.setLyricStyle({ strokeColor: c })}
                        />
                        <View style={styles.sliderLabelRow}>
                          <Text style={styles.sliderLabel}>Outline width</Text>
                          <Text style={styles.sliderValue}>
                            {(strokeDraft ?? style.strokeWidthRatio ?? STROKE_DEFAULT).toFixed(2)}
                          </Text>
                        </View>
                        <Slider
                          value={strokeDraft ?? style.strokeWidthRatio ?? STROKE_DEFAULT}
                          minimumValue={STROKE_MIN}
                          maximumValue={STROKE_MAX}
                          step={0.01}
                          onValueChange={(v) => {
                            noteSliderDetent('stroke', v, 0.03);
                            setStrokeDraft(v);
                            studio.setLyricStyle({ strokeWidthRatio: v });
                          }}
                          onSlidingStart={() => resetSliderDetent('stroke')}
                          onSlidingComplete={() => {
                            resetSliderDetent('stroke');
                            setStrokeDraft(null);
                          }}
                          minimumTrackTintColor={colors.accent}
                          maximumTrackTintColor={colors.elevated}
                          thumbTintColor={colors.label}
                          accessibilityLabel="Outline width for all lines"
                        />
                      </>
                    ) : null}

                    <Text style={styles.sliderLabel}>Background</Text>
                    <SegmentedControl<'none' | 'pill'>
                      options={LYRIC_BACKGROUND_OPTIONS}
                      value={style.background}
                      onChange={setLyricBackground}
                      accessibilityLabel="Lyric background"
                    />
                    {style.background === 'pill' ? (
                      <SwatchRow
                        swatches={PILL_SWATCHES}
                        value={style.backgroundColor ?? 'rgba(10,10,12,0.55)'}
                        onPick={(c) => studio.setLyricStyle({ backgroundColor: c })}
                      />
                    ) : null}

                    {/* Position — also global: it moves every line. */}
                    <Text style={styles.sliderLabel}>Position (all lines)</Text>
                    <SegmentedControl<'top' | 'center' | 'bottom'>
                      options={LYRIC_POSITION_OPTIONS}
                      value={style.position}
                      onChange={setLyricPosition}
                      accessibilityLabel="Lyric position for all lines"
                    />

                    {/* Vertical nudge — a fine adjustment on top of
                        the Top/Center/Bottom anchor, for every line
                        at once (Jaizon, 2026-11-11). Positive = up. */}
                    <View style={styles.sliderLabelRow}>
                      <Text style={styles.sliderLabel}>Vertical nudge</Text>
                      <Text style={styles.sliderValue}>
                        {(() => {
                          const n = nudgeDraft ?? style.verticalOffsetRatio ?? 0;
                          return n === 0 ? '0%' : `${n > 0 ? '+' : '−'}${Math.abs(Math.round(n * 100))}%`;
                        })()}
                      </Text>
                    </View>
                    <Slider
                      value={nudgeDraft ?? style.verticalOffsetRatio ?? 0}
                      minimumValue={-0.25}
                      maximumValue={0.25}
                      step={0.005}
                      onValueChange={(v) => {
                        noteSliderDetent('nudge', v, 0.01, true);
                        setNudgeDraft(v);
                        studio.setLyricStyle({ verticalOffsetRatio: v });
                      }}
                      onSlidingStart={() => resetSliderDetent('nudge')}
                      onSlidingComplete={() => {
                        resetSliderDetent('nudge');
                        setNudgeDraft(null);
                      }}
                      minimumTrackTintColor={colors.accent}
                      maximumTrackTintColor={colors.elevated}
                      thumbTintColor={colors.label}
                      accessibilityLabel="Lyric vertical nudge for all lines"
                    />
                    <Text style={styles.caption}>
                      Slides every line up or down a little from its Top, Center or Bottom spot.
                    </Text>
                    </StyleGroup>

                    <StyleGroup
                      title="Animation"
                      summary={lyricAnimationById(effectiveAnimationId).name}
                      open={animationOpen}
                      onToggle={toggleAnimationGroup}>
                    <CategoryChips
                      categories={LYRIC_ANIMATION_CATEGORIES}
                      value={animationCategory}
                      onChange={setAnimationCategory}
                      label="Animation"
                    />
                    {showAnimationGroups ? (
                      <>
                        {favoriteAnimations.length > 0 ? (
                          <StyleSection title="★ Favorites">
                            <AnimationChips
                              animations={favoriteAnimations}
                              currentId={effectiveAnimationId}
                              favoriteIds={favoriteAnimationIds}
                              onPick={previewAnimation}
                              onToggleFavorite={toggleFavoriteLyricAnimation}
                            />
                          </StyleSection>
                        ) : null}
                        {animationGroups.map(({ category, animations }) => (
                          <StyleSection key={category} title={category}>
                            <AnimationChips
                              animations={animations}
                              currentId={effectiveAnimationId}
                              favoriteIds={favoriteAnimationIds}
                              onPick={previewAnimation}
                              onToggleFavorite={toggleFavoriteLyricAnimation}
                            />
                          </StyleSection>
                        ))}
                      </>
                    ) : animationMatches.length === 0 ? (
                      <Text style={styles.caption}>No animations match “{styleSearch.trim()}”.</Text>
                    ) : (
                      <AnimationChips
                        animations={sortedAnimationMatches}
                        currentId={effectiveAnimationId}
                        favoriteIds={favoriteAnimationIds}
                        onPick={previewAnimation}
                        onToggleFavorite={toggleFavoriteLyricAnimation}
                      />
                    )}
                    <Text style={styles.caption}>
                      Tap an animation to preview it on the current line in the player above.
                    </Text>
                    </StyleGroup>
                  </View>
                )}
              </>
            )}
          </>
        )}
    </View>
  );
  return bare ? body : <View style={styles.section}>{body}</View>;
});

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

const NudgeButton = memo(function NudgeButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable
      style={styles.nudgeButton}
      onPress={() => {
        hapticTick();
        onPress();
      }}
      accessibilityRole="button"
      accessibilityLabel={label}>
      <Text style={styles.nudgeButtonText}>{label}</Text>
    </Pressable>
  );
});

function SwatchRow({
  swatches,
  value,
  onPick,
}: {
  swatches: string[];
  value: string;
  onPick: (color: string) => void;
}) {
  return (
    <View style={styles.swatchRow}>
      {swatches.map((swatch) => {
        const isCurrent = value.toLowerCase() === swatch.toLowerCase();
        return (
          <Pressable
            key={swatch}
            onPress={() => {
              if (!isCurrent) hapticSelection();
              onPick(swatch);
            }}
            accessibilityRole="button"
            accessibilityState={{ selected: isCurrent }}
            accessibilityLabel={`Colour ${swatch}`}
            style={[
              styles.swatch,
              { backgroundColor: swatch },
              isCurrent && styles.swatchCurrent,
            ]}>
            {isCurrent ? (
              <Ionicons
                name="checkmark"
                size={14}
                color={swatch === '#101114' || swatch.startsWith('rgba(10') ? colors.label : colors.onAccent}
              />
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

/** One editable lyric line: a compact header (tabular timing, now
 *  dot, chevron), the text field on top, and — when selected — one
 *  grouped controls block: Start/End nudge rows, then a single icon
 *  row for split / merge / delete. Selecting the row seeks the
 *  preview to the line (the panel's job). */
/** Memoized on isCurrent (a boolean) instead of the raw playhead
 *  frame: at 4Hz playback ticks every row used to re-render (with
 *  its TextInput) though only the current-line dot can change, and
 *  only for two rows when the playhead crosses a line boundary.
 *  Handlers take the line so the parent passes stable callbacks. */
const LyricLineRow = memo(function LyricLineRow({
  line,
  index,
  isLast,
  selected,
  isCurrent,
  onSelect,
  onCommitText,
  onNudge,
  onSplit,
  onMergeDown,
  onDelete,
}: {
  line: LyricLine;
  index: number;
  isLast: boolean;
  selected: boolean;
  isCurrent: boolean;
  onSelect: (line: LyricLine) => void;
  onCommitText: (line: LyricLine, text: string) => void;
  onNudge: (line: LyricLine, edge: 'start' | 'end', delta: number) => void;
  onSplit: (line: LyricLine, wordIndex: number) => void;
  onMergeDown: (line: LyricLine) => void;
  onDelete: (line: LyricLine) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const text = draft ?? line.text;

  const commit = () => {
    if (draft !== null && draft !== line.text) onCommitText(line, draft);
    setDraft(null);
  };

  const splitWordIndex = () => {
    if (cursor !== null) return wordIndexAtCursor(text, cursor);
    const count = line.words?.length ?? text.trim().split(/\s+/).filter(Boolean).length;
    return Math.max(1, Math.floor(count / 2));
  };

  return (
    <CurrentLineRise
      active={isCurrent && !selected}
      style={[styles.lineRow, selected && styles.lineRowSelected]}>
      <Pressable
        onPress={() => {
          hapticSelection();
          onSelect(line);
        }}
        style={styles.lineHead} accessibilityRole="button" accessibilityLabel={`Line ${index + 1}, starts at ${formatTime(framesToSeconds(line.startFrame, DEFAULT_FPS))}`}>
        <Text style={[styles.lineTime, isCurrent && styles.lineTimeCurrent]}>
          {formatTime(framesToSeconds(line.startFrame, DEFAULT_FPS))} –{' '}
          {formatTime(framesToSeconds(line.endFrame, DEFAULT_FPS))}
        </Text>
        {isCurrent ? <View style={styles.nowDot} /> : null}
        <Ionicons name={selected ? 'chevron-up' : 'chevron-down'} size={14} color={colors.labelTertiary} />
      </Pressable>
      <TextInput
        value={text}
        onChangeText={setDraft}
        onFocus={() => onSelect(line)}
        onBlur={commit}
        onSubmitEditing={commit}
        onSelectionChange={(e) => setCursor(e.nativeEvent.selection.start)}
        placeholder="Lyric line"
        placeholderTextColor={colors.labelTertiary}
        style={styles.lineInput}
        accessibilityLabel={`Lyric line ${index + 1} text`}
      />
      {selected ? (
        <View style={styles.lineControls}>
          <View style={styles.nudgeGroup}>
            <Text style={styles.nudgeLabel}>Start</Text>
            <NudgeButton label="−0.1s" onPress={() => onNudge(line, 'start', -FRAME_0_1S)} />
            <NudgeButton label="−1f" onPress={() => onNudge(line, 'start', -1)} />
            <NudgeButton label="+1f" onPress={() => onNudge(line, 'start', 1)} />
            <NudgeButton label="+0.1s" onPress={() => onNudge(line, 'start', FRAME_0_1S)} />
          </View>
          <View style={styles.nudgeGroup}>
            <Text style={styles.nudgeLabel}>End</Text>
            <NudgeButton label="−0.1s" onPress={() => onNudge(line, 'end', -FRAME_0_1S)} />
            <NudgeButton label="−1f" onPress={() => onNudge(line, 'end', -1)} />
            <NudgeButton label="+1f" onPress={() => onNudge(line, 'end', 1)} />
            <NudgeButton label="+0.1s" onPress={() => onNudge(line, 'end', FRAME_0_1S)} />
          </View>
          <View style={styles.lineActions}>
            <Pressable style={styles.lineAction} onPress={() => onSplit(line, splitWordIndex())} accessibilityRole="button" accessibilityLabel="Split line at cursor">
              <Ionicons name="cut-outline" size={15} color={colors.label} />
              <Text style={styles.lineActionText}>Split at cursor</Text>
            </Pressable>
            <Pressable
              style={[styles.lineAction, isLast && styles.lineActionDisabled]}
              onPress={() => onMergeDown(line)}
              disabled={isLast}
              accessibilityRole="button"
              accessibilityLabel="Merge line down"
              accessibilityState={{ disabled: isLast }}>
              <Ionicons name="git-merge-outline" size={15} color={isLast ? colors.labelTertiary : colors.label} />
              <Text style={[styles.lineActionText, isLast && styles.lineActionTextDisabled]}>Merge down</Text>
            </Pressable>
            <Pressable style={styles.lineAction} onPress={() => onDelete(line)} accessibilityRole="button" accessibilityLabel="Delete line">
              <Ionicons name="trash-outline" size={15} color={colors.danger} />
              <Text style={[styles.lineActionText, { color: colors.danger }]}>Delete</Text>
            </Pressable>
          </View>
          <Text style={styles.caption}>
            {line.words
              ? 'Word timings attached — karaoke animations use them. Editing keeps them only if the word count stays the same.'
              : 'No word timings on this line — word animations fall back to whole-line.'}
          </Text>
        </View>
      ) : null}
    </CurrentLineRise>
  );
});

const styles = StyleSheet.create({
  section: { paddingHorizontal: spacing.xl, marginTop: spacing.md },
  panel: { gap: spacing.sm },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  headerSpacer: { flex: 1 },
  title: { ...typeScale.headline, color: colors.label, fontSize: 19 },
  countLabel: { ...typeScale.footnote, color: colors.labelSecondary, fontVariant: ['tabular-nums'] },
  busyRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  busyLabel: { ...typeScale.caption, color: colors.labelSecondary, fontVariant: ['tabular-nums'] },
  caption: { ...typeScale.footnote, color: colors.labelSecondary, lineHeight: 18 },
  errorText: { ...typeScale.footnote, color: colors.danger, lineHeight: 18 },
  rowLabel: { ...typeScale.subhead, color: colors.label, flex: 1 },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  switchText: { flex: 1, gap: 2 },
  detectButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.accent,
    borderRadius: radius.pill,
    paddingHorizontal: 13,
    paddingVertical: 8,
  },
  detectButtonText: { color: colors.onAccent, ...typeScale.subhead, fontWeight: '600' },
  progressTrack: { height: 4, borderRadius: radius.pill, backgroundColor: colors.elevated, overflow: 'hidden' },
  progressFill: { height: '100%', backgroundColor: colors.accent, borderRadius: radius.pill },
  listBox: { gap: spacing.sm },
  lineRow: {
    backgroundColor: colors.card,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    gap: 6,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  lineRowSelected: { borderColor: colors.accent, backgroundColor: colors.elevated },
  lineHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 32 },
  lineTime: { ...typeScale.caption, color: colors.labelSecondary, fontVariant: ['tabular-nums'], flex: 1 },
  lineTimeCurrent: { color: colors.accent },
  nowDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.accent },
  lineInput: {
    ...typeScale.body,
    color: colors.label,
    // Darker than both row surfaces (card, and elevated when the row
    // is selected) so the field always reads as an inset.
    backgroundColor: colors.base,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: 6,
  },
  lineControls: { gap: spacing.sm, marginTop: 2 },
  nudgeGroup: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  nudgeLabel: { ...typeScale.caption, color: colors.labelSecondary, width: 34 },
  nudgeButton: {
    backgroundColor: colors.card,
    borderRadius: radius.sm,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  nudgeButtonText: { ...typeScale.caption, color: colors.label, fontVariant: ['tabular-nums'] },
  lineActions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  lineAction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.card,
    borderRadius: radius.pill,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  lineActionDisabled: { opacity: 0.45 },
  lineActionText: { ...typeScale.caption, color: colors.label },
  lineActionTextDisabled: { color: colors.labelTertiary },
  toolRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: spacing.sm },
  toolButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.separator,
    borderRadius: radius.pill,
    paddingHorizontal: 13,
    paddingVertical: 8,
    alignSelf: 'flex-start',
  },
  toolButtonText: { ...typeScale.subhead, color: colors.label, fontWeight: '600' },
  shiftGroup: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  shiftLabel: { ...typeScale.caption, color: colors.labelSecondary, marginRight: 2 },
  offsetBox: { marginTop: spacing.md, gap: spacing.xs },
  syncRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  syncPlayButton: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tapButton: {
    flex: 1,
    backgroundColor: colors.accent,
    borderRadius: radius.md,
    paddingVertical: 14,
    alignItems: 'center',
  },
  tapButtonText: { color: colors.onAccent, ...typeScale.headline, textAlign: 'center', paddingHorizontal: spacing.sm },
  styleBox: { gap: spacing.sm },
  groupHeader: { ...typeScale.headline, color: colors.label },
  sliderLabelRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' },
  sliderLabel: { ...typeScale.subhead, color: colors.label },
  sliderValue: { ...typeScale.caption, color: colors.labelSecondary, fontVariant: ['tabular-nums'] },
  chipScroll: { marginHorizontal: -spacing.xs },
  // alignItems center: font families have wildly different intrinsic
  // line heights (Zapfino, Party LET) — with the default stretch, one
  // tall line box stretched EVERY chip and the labels sat at the top
  // of oversized pills (Jaizon, 2026-11-10: "put the fonts in the
  // middle"). Each chip now hugs its own label, centred both ways.
  chipRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingHorizontal: spacing.xs,
    paddingVertical: 2,
    alignItems: 'center',
  },
  chipCurrent: { borderColor: colors.accent, borderWidth: 2, backgroundColor: colors.accentDim },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.elevated,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  searchInput: { flex: 1, ...typeScale.subhead, color: colors.label },
  categoryChip: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.separator,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  categoryChipText: { ...typeScale.caption, color: colors.labelSecondary },
  categoryChipTextCurrent: { color: colors.label },
  styleSection: { gap: spacing.xs },
  sectionHeader: { ...typeScale.subhead, color: colors.label, fontWeight: '600', marginTop: spacing.xs },
  // Collapsible Style tab groups (Edit consolidation, 2026-11-13):
  // a card header carrying the group name + current choice.
  styleGroup: { gap: spacing.xs },
  styleGroupHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.card,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    minHeight: 48,
  },
  styleGroupTitle: { ...typeScale.subhead, color: colors.label, fontWeight: '600' },
  styleGroupSummary: { ...typeScale.footnote, color: colors.labelSecondary, flex: 1, textAlign: 'right' },
  styleGroupBody: { gap: spacing.sm, marginTop: spacing.sm },
  pickRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  // One picker chip: label button + heart button side by side in a
  // pill, so a heart tap never also picks the style.
  pickChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.separator,
    borderRadius: radius.pill,
    paddingLeft: 12,
    paddingRight: 6,
    paddingVertical: 5,
  },
  pickChipLabel: { paddingVertical: 3, paddingRight: 4 },
  pickChipHeart: { padding: 4 },
  swatchRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  swatch: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: colors.separator,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swatchCurrent: { borderColor: colors.accent, borderWidth: 2 },
  hexRow: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center' },
  hexInput: {
    flex: 1,
    ...typeScale.subhead,
    color: colors.label,
    backgroundColor: colors.elevated,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  hexApply: { backgroundColor: colors.card, borderRadius: radius.sm, paddingHorizontal: 14, paddingVertical: 9 },
  hexApplyText: { ...typeScale.subhead, color: colors.label, fontWeight: '600' },
});
