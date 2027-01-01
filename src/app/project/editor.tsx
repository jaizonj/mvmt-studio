import Ionicons from '@expo/vector-icons/Ionicons';
import { Image } from 'expo-image';
import { router, useFocusEffect } from 'expo-router';
import {
  forwardRef,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
  type ScrollViewInstance,
  useWindowDimensions,
} from 'react-native';
import Animated, {
  Easing,
  interpolateColor,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AspectPanel, FramingGuides } from '../../components/AspectPanel';
import {
  AutoEffectsPanel,
  type AutoEffectsScope,
  type AutoPlacementChip,
} from '../../components/AutoEffectsPanel';
import {
  VideoEffectsPanel,
  type VideoEffectsAdjustPatch,
  type VideoEffectsScope,
} from '../../components/VideoEffectsPanel';
import { MaskPanel } from '../../components/MaskPanel';
import { computeEditorLayout } from '../../lib/editorLayout';
import { KeyframePanel } from '../../components/KeyframePanel';
import { DropdownPicker } from '../../components/DropdownPicker';
import { LookPanel } from '../../components/LookPanel';
import { LyricsOverlay } from '../../components/LyricsOverlay';
import { LyricsPanel } from '../../components/LyricsPanel';
import { NativePreview, type NativePreviewHandle } from '../../components/NativePreview';
import { useLyricFonts } from '../../components/useLyricFonts';
import { WatermarkOverlay } from '../../components/WatermarkOverlay';
import { SegmentedControl } from '../../components/SegmentedControl';
import { TransitionInspector } from '../../components/TransitionInspector';
import {
  TimelineStrip,
  type TimelineStripClip,
  type TimelineTransitionDragEvent,
  type TimelineTrimDragEvent,
} from '../../components/TimelineStrip';
import {
  AnimatedPressable,
  TAB_SPRING,
  usePressFeedback,
} from '../../components/ui/motion';
import { effectiveRegion, estimateTakeEnergies } from '../../lib/analysis';
import {
  appendAutoPlacement,
  applyAutoEffectPreset,
  autoBaseForWholeApply,
  autoStampPresetIds,
  captureAutoBaseSnapshot,
  getAutoEffectPreset,
  hasAutoStampedFields,
  maintainAutoBaseOnManualCommit,
  placementForScope,
  restoreAutoBaseSegments,
  stripAutoPresetFields,
  trimAutoPlacementsForRange,
  type AutoEffectPresetId,
  type AutoEffectRange,
} from '../../lib/autoEffects';
import {
  drumOnsetsStatus,
  drumSectionsForRegion,
  loadDrumOnsets,
  peekDrumOnsets,
  warmUpDrumOnsets,
} from '../../lib/drumOnsets';
import {
  MAX_VIDEO_EFFECTS_PER_CUT,
  applyVideoEffectToSegment,
  clearVideoEffectsFromSegment,
  getVideoEffectDef,
  removeVideoEffectKindFromSegment,
  sanitizeVideoEffects,
  segmentHasVideoEffect,
  updateVideoEffectOnSegment,
  videoEffectSeedForCut,
  type VideoEffectInstance,
  type VideoEffectKind,
} from '../../lib/videoEffects';
import { stableStringify } from '../../lib/stageCache';
import type { PersonRenderConfig } from '../../lib/posterStencil';
import {
  backgroundRequestForTake,
  prepareBundledBackgroundAssetsForTakes,
  resolveTakeEffects,
  useBundledBackgroundAssetsVersion,
  usePosterAnimationMorph,
  withBeatPulseTiming,
  withPerTakeLooks,
} from '../../lib/backgrounds';
import { previewSizeForAspect, renderCanvasForAspect } from '../../lib/framing';
import { DEFAULT_MASK_POSTER } from '../../lib/backgroundKinds';
import { announce } from '../../lib/announce';
import { hapticImpact, hapticSelection, hapticShuffle, hapticSnap, hapticTick, hapticWarning } from '../../lib/haptics';
import {
  PREVIEW_COMPARE_OFF,
  clampSplitX,
  effectivePreviewCompare,
  type PreviewCompareState,
} from '../../lib/previewCompare';
import {
  getPersonMaskState,
  preparePersonMasksForTakeIds,
  subscribePersonMaskStates,
  usePersonMaskStates,
} from '../../lib/personMasks';
import { useEqSongUri } from '../../lib/autoEq';
import { useMixMasterSongUri } from '../../lib/mixMaster';
import { inspectAsset, isCompositorAvailable, type PreviewStatus } from '../../lib/compositor';
import {
  DEFAULT_FPS,
  edlDurationSeconds,
  canvasForTakes,
  MAX_TRANSITION_DURATION_FRAMES,
  MIN_TRANSITION_DURATION_FRAMES,
  edlWithKeyframeSpeeds,
  edlWithTakeCanvas,
  tryEdlToCompositeRequest,
  framesToSeconds,
  layoutSegments,
  maskRequiredTakeIds,
  reanchorSegments as reanchorSegmentsPure,
  secondsToFrames,
  segmentAtFrame,
  segmentSpeed,
  resolvedTransitionKind,
  sanitizeTransitionIn,
  segmentTimelineDurationFrames,
  sourceFrameForTimelineFrame,
  takeSyncOffsetSeconds,
  validateEdl,
  type AssetMeasure,
  type Edl,
  type EdlSegment,
  type EdlSegmentTransition,
  type EdlValidation,
} from '../../lib/edl';
import { getTransition, transitionSeedForBoundary } from '../../lib/transitions';
import { useTransitionAuto } from '../../lib/useTransitionAuto';
import {
  REPEAT_MODE,
  RHYTHM_MODES,
  STUTTER_MODE,
  applyFastCuts,
  applyFastSlowFast,
  applyRepeat,
  repeatClippedFrames,
  repeatTargetSegmentId,
  type RhythmModeId,
} from '../../lib/editModes';
import { lookPresetById, resolveLookParams } from '../../lib/looks';
import { buildCompositeLyrics } from '../../lib/lyrics';
import { getCachedThumbnail, loadThumbnails } from '../../lib/thumbnails';
import { buildEdlFromShuffle, buildEdlFromSingleTake, validateAgainstAssets } from '../../lib/shuffleEdl';
import { useStudio } from '../../store/StudioContext';
import { TickStore, useTickValue } from '../../lib/tickStore';
import type { CutOnMode, ProjectLook, ShuffleFrequency, Take } from '../../types';
import { colors, formatTime, radius, spacing, type as typeScale } from '../../theme';

/**
 * Editor — workspace stage 3, the centrepiece (design system §3.5).
 *
 * One screen, ONE timeline: the canonical frame-based EDL
 * (src/lib/edl.ts). The timeline is directly
 * interactive by default — tap a cut to select it, swap its take from
 * the chips below, drag its ends to trim; the shuffle (the
 * shuffle→EDL bridge) lives in its own section underneath. Every
 * mutation flows through `commitEdl`, which re-anchors (see the sync
 * invariant there), validates against measured asset durations and
 * records an undo snapshot.
 *
 * Layout (Edit mode, dark redesign 2026-12-24): a compact FIXED
 * header, then ONE vertical ScrollView holding the media-dominant
 * preview, slim transport, timeline, selected-cut panel and a
 * #1C1C1E bottom panel whose tab row (Shuffle / Effects / Look /
 * Lyrics / Frame / Mask / Auto, gray → white
 * underline, all closed by default) holds the tools. The watermark
 * toggle lives in the Look tab; project rename lives in the header
 * overflow menu — nothing sits in an accordion below the panel.
 *
 * Three faces over the same logic (refs 05–07): Takes (preview one
 * take against the song, take strip, Shuffle primary), Shuffle
 * (the dealt cut, Reshuffle, Edit / Export, cut pace) and Edit
 * (the layout above). With takes but NO cut yet the screen opens
 * on Takes and waits for the Shuffle tap — it no longer
 * auto-shuffles on open (QA P1-1); a project with an existing cut
 * opens on Shuffle as before. A Takes | Shuffle | Edit segmented
 * row on the two landings moves between faces.
 *
 * Preview is the native composition (NativePreview) built from the
 * SAME edlToCompositeRequest the exporter consumes — what plays here
 * is what exports. Progress/status events are display-only; JS never
 * drives playback. No scores are ever shown: shuffle stays magic.
 */

/** Screen-level EDL history depth (design system Appendix B). */
const HISTORY_CAP = 20;
/** UI floor for a cut's length (design system §3.5) — prevents slivers. */
const MIN_CUT_FRAMES = 3;
/** Where take-chip thumbnails are sampled inside each take. */
const CHIP_THUMB_SECONDS = 0.5;
/** Minimum interval between preview seeks while scrubbing the ruler. */
const SCRUB_SEEK_INTERVAL_MS = 120;

/**
 * Static option lists (perf audit 2026-12-24): hoisted to module
 * scope so playback ticks / scrub moves — which re-render this
 * screen — do not rebuild option arrays/objects for the pickers and
 * segmented control below, and so memoized pickers can bail out.
 */
const SPEED_DROPDOWN_OPTIONS = [0.25, 0.5, 1, 1.5, 2].map((speed) => ({
  value: speed,
  label: speed === 1 ? '1×' : `${speed}×`,
  description:
    speed === 1
      ? 'Normal speed'
      : speed < 1
        ? 'Slow motion — this cut stretches'
        : 'Fast — this cut compresses',
}));
const EDITOR_TABS = [
  { id: 'shuffle', label: 'Shuffle' },
  // Internal id stays 'modes' (panel-state identity); the tab the
  // user sees is Effects, with rhythm patterns behind its Rhythm
  // chip (VideoEffectsPanel header swap).
  { id: 'modes', label: 'Effects' },
  { id: 'look', label: 'Look' },
  { id: 'lyrics', label: 'Lyrics' },
  { id: 'frame', label: 'Frame' },
  { id: 'mask', label: 'Mask' },
  { id: 'auto', label: 'Auto' },
] as const;
const SHUFFLE_FREQUENCY_OPTIONS: { value: ShuffleFrequency; label: string }[] = [
  { value: 'chill', label: 'Chill' },
  { value: 'normal', label: 'Normal' },
  { value: 'fast', label: 'Fast' },
  { value: 'rapid', label: 'Rapid' },
];
/** Cut-on: which hits the shuffle lands its cuts on. Beat is the
 *  classic grid; Kick/Snare/Both cut on the drums themselves
 *  (src/lib/drumOnsets.ts). */
const CUT_ON_OPTIONS: { value: CutOnMode; label: string }[] = [
  { value: 'beat', label: 'Beat' },
  { value: 'kick', label: 'Kick' },
  { value: 'snare', label: 'Snare' },
  { value: 'both', label: 'Both' },
];
const WATERMARK_TRACK_COLOR = { true: colors.accent, false: colors.elevated } as const;

/**
 * Dark pro-editor palette (redesign 2026-12-24, refs 05–07):
 * black stage, media dominant on top, #1C1C1E bottom panel,
 * gray tabs → white + underline, teal primary/selected. TEAL/PANEL
 * alias the shared theme tokens (colors.accent / colors.panel), same
 * source child components (TimelineStrip, LookPanel sliders) use.
 */
const TEAL = colors.accent;
const TEAL_DIM = colors.accentDim;
const PANEL = colors.panel;
const PANEL_RAISED = colors.elevated;
const WHITE = '#FFFFFF';
const GRAY = '#8E8E93';
const HAIRLINE = 'rgba(255,255,255,0.12)';

/** A fresh random seed per shuffle tap (successive cuts must differ). */
function randomSeed(): number {
  return (Math.random() * 0xffffffff) >>> 0;
}

/**
 * Per-cut mask override (Mask toggle / pair / swap, 2026-12-25):
 * `maskEnabled?: boolean` on EdlSegment (src/lib/edl.ts), the
 * ONLY field this UI writes for it:
 *   absent  = inherit the take (masked iff the take has a
 *             background plate — byte-identical stored EDL for
 *             untouched cuts);
 *   true    = this cut renders masked (person cut out over
 *             the take's plate/effect; if the take has no
 *             plate, lib falls back to a default poster plate
 *             with the take's dormant mask/effect stack);
 *   false   = this cut renders the original room, even when
 *             the take is masked.
 * A pair is NOT a timing field: the UI splits the cut
 * into ordinary sub-segments (same take, contiguous source,
 * same speed) with maskEnabled set per part, so total length,
 * song sync and the preview=export EDL path are unchanged.
 * Lib carries the field through layoutSegments / validateEdl /
 * persistence sanitize / edlToCompositeRequest (suppress
 * background when false; force it + include the take in
 * maskRequiredTakeIds when true) — the editor just writes it
 * and forwards it to backgroundRequestForTake like Export does.
 */
function withMaskEnabled(segment: EdlSegment, maskEnabled: boolean | undefined): EdlSegment {
  const next = { ...segment };
  if (maskEnabled === undefined) delete next.maskEnabled;
  else next.maskEnabled = maskEnabled;
  // Manual adoption: hand-setting the mask state makes the
  // mask layer the user's — an Auto stamp left on it would let
  // a later strip/Clear delete hand-tuned work. (The pair
  // split re-stamps its parts explicitly: splitting is
  // structural, not adoption of the outline itself.)
  delete next.maskAutoPresetId;
  return next;
}

/**
 * Per-cut outline effect (Mask tab, 2026-12-26; decoupled
 * 2026-12-30): writes the segment's maskEffect only:
 *   config    = this effect over whatever background the cut
 *               already has — the take's plate when one is on,
 *               the original room when it is not. Applying an
 *               effect never stamps outlineOnly (that flag
 *               forces the original room and would silently
 *               discard a plate the user picked); any stale
 *               outlineOnly from an older edit is deleted.
 *   null      = explicit none on this cut (no effect; a take
 *               background, if any, renders as before);
 *   undefined = clear the override, inherit the take.
 * A maskEnabled:false cut suppresses everything, so applying an
 * effect lifts that suppression back to inherit — otherwise the
 * tap would silently show nothing.
 */
function withOutline(
  segment: EdlSegment,
  config: PersonRenderConfig | null | undefined,
): EdlSegment {
  const next = { ...segment };
  if (config === undefined) {
    delete next.maskEffect;
    delete next.outlineOnly;
  } else if (config === null) {
    next.maskEffect = null;
    delete next.outlineOnly;
  } else {
    next.maskEffect = config;
    delete next.outlineOnly;
    if (next.maskEnabled === false) delete next.maskEnabled;
  }
  // Manual adoption (see withMaskEnabled): a hand-picked
  // outline is the user's, never Auto's to strip.
  delete next.maskAutoPresetId;
  return next;
}

/** The whole-scope Auto preset recorded on an EDL, if any: the
 *  most recent placement covering the whole timeline while an
 *  autoBase is captured. Used to seed/restore the whole-preset
 *  guard when history carries no side state (reopen, undo across
 *  a shuffle). Scoped placements stacked on top do not hide it. */
function wholeAutoPresetFromEdl(edl: Edl | null | undefined): string | null {
  if (!edl?.autoBase || edl.segments.length === 0) return null;
  for (let i = (edl.autoPlacements?.length ?? 0) - 1; i >= 0; i -= 1) {
    const placement = edl.autoPlacements![i];
    if (placement.startFrame <= 0 && placement.endFrame >= edl.totalFrames) {
      return placement.presetId;
    }
  }
  // Placements can be dropped at hydration while stamps remain:
  // a whole preset stamps the mask layer on (nearly) every cut
  // — manual-mask preservation can leave a few unstamped — so
  // one id stamping the first and last cut and at least half
  // the cuts reads as the whole preset. A scoped placement
  // covering that much of the cut is indistinguishable, and
  // treating it as whole only affects pace/look restore
  // identification, never segment data.
  const counts = new Map<string, number>();
  for (const segment of edl.segments) {
    const id = segment.maskAutoPresetId;
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const first = edl.segments[0].maskAutoPresetId;
  const last = edl.segments[edl.segments.length - 1].maskAutoPresetId;
  if (
    first &&
    first === last &&
    (counts.get(first) ?? 0) * 2 >= edl.segments.length
  ) {
    return first;
  }
  return null;
}

/** commitEdl's dropped-cuts explanation, shared so callers
 *  combining it with their own note (drum fallback) never
 *  erase it. */
function droppedCutsNote(dropped: number): string {
  return dropped === 1
    ? 'One cut was removed — its take has no footage for that part of the song.'
    : `${dropped} cuts were removed — their takes have no footage for those parts of the song.`;
}

/** The layoutSegments input shape for one existing segment. Speed
 *  rides along (undefined = 1x) so re-layouts never drop it, and so
 *  do the pinned-source flag (loops keep their source) and the
 *  entry transition (a trim or take-swap keeps the boundary's
 *  dip/dissolve — only rhythm modes strip transitions, because
 *  they re-cut the timeline). */
function partialOf(s: EdlSegment): {
  id: string;
  takeId: string;
  sourceStartFrame: number;
  durationFrames: number;
  speed?: number;
  fixedSource?: boolean;
  transitionIn?: EdlSegmentTransition;
  personTransform?: EdlSegment['personTransform'];
  maskEnabled?: boolean;
  maskEffect?: EdlSegment['maskEffect'];
  outlineOnly?: boolean;
  maskAutoPresetId?: string;
  backgroundOpacity?: number;
  cloneTakeId?: string;
  videoEffects?: VideoEffectInstance[];
} {
  return {
    id: s.id,
    takeId: s.takeId,
    sourceStartFrame: s.sourceStartFrame,
    durationFrames: s.durationFrames,
    ...(s.speed !== undefined ? { speed: s.speed } : {}),
    ...(s.fixedSource ? { fixedSource: true } : {}),
    ...(s.transitionIn ? { transitionIn: s.transitionIn } : {}),
    ...(s.personTransform ? { personTransform: s.personTransform } : {}),
    ...(s.maskEnabled !== undefined ? { maskEnabled: s.maskEnabled } : {}),
    // Per-cut outline override rides every re-layout/commit —
    // dropping it here would erase Mask-tab and Auto-preset
    // outline effects the moment any edit committed.
    ...(s.maskEffect !== undefined ? { maskEffect: s.maskEffect } : {}),
    ...(s.outlineOnly !== undefined ? { outlineOnly: s.outlineOnly } : {}),
    // Auto provenance rides every re-layout/commit — dropping
    // it here erased the stamp, so scoped Clear/replace left
    // the Auto outline behind as if it were manual.
    ...(s.maskAutoPresetId !== undefined
      ? { maskAutoPresetId: s.maskAutoPresetId }
      : {}),
    // Per-cut plate opacity + clone source ride re-layouts too.
    ...(s.backgroundOpacity !== undefined
      ? { backgroundOpacity: s.backgroundOpacity }
      : {}),
    ...(s.cloneTakeId !== undefined ? { cloneTakeId: s.cloneTakeId } : {}),
    // Per-cut video-effect stack rides re-layouts too — dropping
    // it here would erase Effects-tab picks on the next commit
    // (layoutSegments sanitises + drops an empty stack to absent).
    ...(s.videoEffects && s.videoEffects.length > 0
      ? { videoEffects: s.videoEffects }
      : {}),
  };
}

/** One-line boundary summary for the selected-cut panel row:
 *  "Auto · Whip Pan · 9f · Stable location" / "Cut · Jump on beat". */
function transitionSummary(segment: EdlSegment, fps: number): string {
  const t = sanitizeTransitionIn(segment.transitionIn);
  if (!t) return 'Cut — hard cut';
  const resolved = resolvedTransitionKind(t, `${segment.id}:${segment.takeId}`);
  const parts: string[] = [];
  if (resolved === 'none') parts.push(t.auto ? 'Auto · Cut' : 'Cut');
  else {
    const def = getTransition(resolved);
    // Display the clamped width the window actually renders
    // (legacy Auto durations can exceed the resolved kind's max).
    const frames = Math.min(def.maxDurationFrames, Math.max(def.minDurationFrames, t.durationFrames));
    parts.push(`${t.auto ? 'Auto · ' : ''}${def.name}`);
    parts.push(`${frames}f · ${(frames / fps).toFixed(2)}s`);
  }
  if (t.backgroundMode === 'continuity') parts.push('Stable location');
  if (t.locationJumpCutOnBeat) parts.push('Location jump on beat');
  return parts.join(' · ');
}

/**
 * Motion-2 (2026-12-24) — editor motion, all Reanimated on the UI
 * thread, all honouring Reduce Motion (instant final state), none
 * touching shuffle/sync/EDL logic:
 * - a new cut lands with a subtle preview pulse (scale 1.015, spring
 *   back) instead of the old teal SweepOverlay gradient — the cuts
 *   themselves re-deal in the timeline (ShuffleSettle, musicMotion);
 * - the bottom-panel tab underline slides between tabs (TAB_SPRING).
 *   The panel body itself is NOT height-animated: it mounts at an
 *   explicit fixed height above the tab row the instant a tab is
 *   tapped (device bug 2026-12-24/25 — a measured-height accordion
 *   deadlocked at height 0, so tabs underlined but never opened);
 * - a Look preset change crossfades the preview frame's opacity
 *   (dip to 0.45 and back) so the native grade rebuild reads as a
 *   morph, not a pop. A true dual-preview crossfade would need two
 *   native player items alive at once — not worth the crash risk
 *   for a grade swap; slider/intensity drags do not fade (they are
 *   continuous, the rebuild already tracks the finger).
 */

/** One bottom-panel tab: gray label cross-fading to white on the
 *  shared tab spring; the underline itself is a single sliding bar
 *  owned by the row (see EditorWorkspace). */
function EditorTab({
  label,
  active,
  onPress,
  onLayout,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
  onLayout: (x: number, width: number) => void;
}) {
  const reducedMotion = useReducedMotion();
  const press = usePressFeedback({ pressedScale: 1 });
  const selection = useSharedValue(active ? 1 : 0);
  useEffect(() => {
    selection.value = reducedMotion ? (active ? 1 : 0) : withSpring(active ? 1 : 0, TAB_SPRING);
  }, [active, reducedMotion, selection]);
  const labelStyle = useAnimatedStyle(() => ({
    color: interpolateColor(selection.value, [0, 1], [GRAY, WHITE]),
  }));
  return (
    <AnimatedPressable
      onPress={onPress}
      onPressIn={press.onPressIn}
      onPressOut={press.onPressOut}
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
      accessibilityLabel={`${label} tab`}
      onLayout={(e) => onLayout(e.nativeEvent.layout.x, e.nativeEvent.layout.width)}
      style={[styles.tab, press.style]}>
      <Animated.Text
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.75}
        style={[styles.tabText, active && styles.tabTextActive, labelStyle]}>
        {label}
      </Animated.Text>
    </AnimatedPressable>
  );
}

/**
 * Playhead leaves (perf audit 2026-12-24, P0): the native preview
 * reports position at 4Hz. That tick used to be useState at the top
 * of EditorWorkspace, re-rendering the whole ~1,900-line screen
 * (preview, timeline, panels, lyrics) four times a second. Now the
 * position lives in a TickStore and only these leaves subscribe:
 * the transport readout/bar, the lyrics overlay, the timeline's
 * playhead layers (inside TimelineStrip) and the rhythm-mode
 * picker's disabled state. Everything else renders only for real
 * edits. Display only — the engine owns playback/sync as before.
 */
function TransportBar({
  positionStore,
  totalSeconds,
  paused,
  disabled,
  onToggle,
}: {
  positionStore: TickStore<number>;
  totalSeconds: number;
  paused: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  const positionSeconds = useTickValue(positionStore);
  return (
    <View style={styles.transport}>
      <Pressable
        onPress={onToggle}
        disabled={disabled}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={paused ? 'Play preview' : 'Pause preview'}
        accessibilityState={{ disabled }}
        style={[styles.playButton, disabled && styles.historyButtonDisabled]}>
        <Ionicons name={paused ? 'play' : 'pause'} size={20} color={WHITE} />
      </Pressable>
      <Text style={styles.transportTime}>{formatTime(Math.min(positionSeconds, totalSeconds))}</Text>
      <View style={styles.progressTrack}>
        <View
          style={[
            styles.progressFill,
            { width: `${totalSeconds > 0 ? Math.min(100, Math.max(0, (positionSeconds / totalSeconds) * 100)) : 0}%` },
          ]}
        />
      </View>
      <Text style={styles.transportTime}>{formatTime(totalSeconds)}</Text>
    </View>
  );
}

function LiveLyricsOverlay({
  positionStore,
  lyrics,
  width,
  height,
}: {
  positionStore: TickStore<number>;
  lyrics: React.ComponentProps<typeof LyricsOverlay>['lyrics'];
  width: number;
  height?: number;
}) {
  const positionSeconds = useTickValue(positionStore);
  return (
    <LyricsOverlay lyrics={lyrics} positionSeconds={positionSeconds} width={width} height={height} />
  );
}

/** Rhythm-mode picker: subscribes to the playhead only to know
 *  whether a cut sits under it (Repeat/Stutter disabled state). */
function RhythmModePicker({
  positionStore,
  edl,
  selected,
  takesLength,
  onApply,
}: {
  positionStore: TickStore<number>;
  edl: Edl | null;
  selected: EdlSegment | null;
  takesLength: number;
  onApply: (modeId: RhythmModeId) => void;
}) {
  const positionSeconds = useTickValue(positionStore);
  const hasModeTarget =
    !!selected ||
    !!(edl && segmentAtFrame(edl, secondsToFrames(positionSeconds, edl.fps)));
  const options = useMemo(
    () =>
      RHYTHM_MODES.map((mode) => ({
        value: mode.id,
        label: mode.name,
        description: mode.description,
        disabled: (mode.needsTwoTakes && takesLength < 2) || (mode.needsTarget && !hasModeTarget),
        disabledReason:
          mode.needsTwoTakes && takesLength < 2
            ? 'Needs two takes to alternate between.'
            : mode.needsTarget && !hasModeTarget
              ? 'Tap a cut first — this loops the cut you pick.'
              : undefined,
      })),
    [takesLength, hasModeTarget],
  );
  // Patterns are shown directly (populated QA P1): four tappable
  // rows, name + what it does, no dropdown hiding them in an
  // otherwise-empty panel. A disabled row says why in place of
  // its description. One tap applies — same onApply as before.
  return (
    <View style={styles.modeRows} accessibilityLabel="Edit mode pattern">
      {options.map((option) => (
        <Pressable
          key={option.value}
          disabled={option.disabled}
          onPress={() => onApply(option.value)}
          accessibilityRole="button"
          accessibilityState={{ disabled: option.disabled }}
          accessibilityLabel={
            option.disabled && option.disabledReason
              ? `${option.label}. ${option.disabledReason}`
              : `${option.label}. ${option.description}`
          }
          style={({ pressed }) => [
            styles.modeRow,
            option.disabled && styles.modeRowDisabled,
            pressed && styles.modeRowPressed,
          ]}>
          <View style={styles.modeRowText}>
            <Text style={styles.modeRowName}>{option.label}</Text>
            <Text style={styles.modeRowDesc} numberOfLines={1}>
              {option.disabled && option.disabledReason ? option.disabledReason : option.description}
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={16} color={GRAY} />
        </Pressable>
      ))}
    </View>
  );
}

export default function EditorScreen() {
  const studio = useStudio();
  // Keyed remount per project: every piece of screen state below
  // (selection, EDL history, preview state) is per-project, so a
  // project switch starts the workspace clean — no reset effects.
  return <EditorWorkspace key={studio.activeProjectId ?? 'none'} />;
}

/**
 * Non-blocking "preparing person masks" chip over the preview.
 * While a required mask (background or masked transition) is
 * still preparing, preview renders the interim live matte; the
 * chip says so instead of letting it pass as final, and the
 * preview rebuilds onto the precomputed matte when ready
 * (the mask epoch in the preview key). Own subscription so
 * progress ticks re-render only this chip, not the editor.
 */
function MaskPreparingChip({ takeIds }: { takeIds: readonly string[] }) {
  const states = usePersonMaskStates(takeIds);
  // Idle counts: a required mask queued behind another take has
  // not started yet, but the preview is still frozen/interim
  // until it settles — the chip must say so, not stay silent.
  const preparing = states.filter((s) => s.status === 'preparing' || s.status === 'idle');
  if (preparing.length === 0) return null;
  const progress = Math.min(...preparing.map((s) => s.progress));
  const pausedThermal = preparing.some((s) => s.stage === 'paused-thermal');
  return (
    <View style={styles.maskPreparingChip} pointerEvents="none">
      <ActivityIndicator size="small" color={WHITE} />
      <Text style={styles.maskPreparingText}>
        {pausedThermal
          ? 'Mask prep paused to cool · preview is interim'
          : `Preparing masks ${Math.round(progress * 100)}% · preview is interim`}
      </Text>
    </View>
  );
}

/**
 * Poster-morph leaf (2026-12-26): the animate-switch morph
 * amount updates at requestAnimationFrame rate. Subscribing in
 * EditorWorkspace re-rendered the WHOLE editor (timeline, tab
 * panel, every section) per morph frame; the subscription now
 * lives in this leaf, so a morph tick re-renders only the
 * native preview host it feeds. Layout/props are otherwise the
 * NativePreview wiring verbatim.
 */
const ALL_POSTER_TAKE_IDS: string[] = [];
const PosterMorphPreview = forwardRef<
  NativePreviewHandle,
  Omit<React.ComponentProps<typeof NativePreview>, 'posterMorph'>
>(function PosterMorphPreview(props, ref) {
  const posterMorph = usePosterAnimationMorph();
  return (
    <NativePreview
      {...props}
      ref={ref}
      posterMorph={
        posterMorph
          ? { amount: posterMorph.amount, takeIds: posterMorph.takeIds ?? ALL_POSTER_TAKE_IDS }
          : null
      }
    />
  );
});

/**
 * Cheap preview key (2026-12-26): the old key JSON.stringify'd
 * the entire composition request (every clip, background,
 * transition, look) into a multi-KB string on every request
 * rebuild, and NativePreview compared/carried that string.
 * The request object is already memo-built per edit, so its
 * identity IS the change signal: assign each request object a
 * small monotonic id (WeakMap, so dead requests collect) and
 * key on id + retry nonce + mask-settled epoch. O(1), short
 * string, same rebuild semantics for real edits.
 */
const previewRequestIds = new WeakMap<object, number>();
let nextPreviewRequestId = 1;
function previewKeyFor(request: object, nonce: number, maskEpoch: number): string {
  let id = previewRequestIds.get(request);
  if (id === undefined) {
    id = nextPreviewRequestId;
    nextPreviewRequestId += 1;
    previewRequestIds.set(request, id);
  }
  return `p${id}#${nonce}#m${maskEpoch}`;
}

function EditorWorkspace() {
  const insets = useSafeAreaInsets();
  const studio = useStudio();
  const { activeProject, track, takes, trackSections, applyEdl } = studio;
  const storedEdl = studio.edl;
  const { width: winW, height: winH } = useWindowDimensions();

  // Three faces, one workspace (refs 05–07, QA P1-1): 'takes'
  // previews the recorded takes and deals the first cut on the
  // Shuffle tap, 'shuffle' is the dealt-cut landing, 'edit' is the
  // full editing surface. Opens on Takes when there is no cut yet
  // (arriving from Record — no more auto-shuffle on open); a
  // project with an existing cut opens on Shuffle, unchanged.
  // All state/logic below is shared; only presentation branches.
  const [mode, setMode] = useState<'takes' | 'shuffle' | 'edit'>(() =>
    studio.edl && studio.edl.segments.length > 0 ? 'shuffle' : 'takes',
  );
  /** Take previewed on the Takes face; null = latest take. */
  const [selectedTakeId, setSelectedTakeId] = useState<string | null>(null);
  const [selectedSegmentId, setSelectedSegmentId] = useState<string | null>(null);
  /** Segment whose entry-transition marker is selected on the strip
   *  (tapping the marker also selects that cut, so the panel below
   *  shows its transition controls; tapping a cut body clears it). */
  const [selectedTransitionId, setSelectedTransitionId] = useState<string | null>(null);
  /** Transition inspector sheet (tap a boundary marker). The sheet
   *  edits the boundary into `selectedTransitionId`'s segment. */
  const [transitionInspectorOpen, setTransitionInspectorOpen] = useState(false);
  const isPlayingRef = useRef(false);
  const [paused, setPaused] = useState(true);
  const [isPlaying, setIsPlaying] = useState(false);
  // Audio stops leaving the Editor (wave D flag): pushing Export
  // keeps this screen mounted under the stack, and the preview
  // kept playing its song underneath the export preview. Pause on
  // blur and on backgrounding; never auto-resume — the transport
  // tap is the user's. Same pattern as Export.
  useFocusEffect(
    useCallback(
      () => () => {
        setPaused(true);
        isPlayingRef.current = false;
        setIsPlaying(false);
      },
      [],
    ),
  );
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active') {
        setPaused(true);
        isPlayingRef.current = false;
        setIsPlaying(false);
      }
    });
    return () => sub.remove();
  }, []);
  // Playhead position: a tick store, NOT state (see TransportBar).
  // setPositionSeconds keeps its name so every existing call site
  // (shuffle reset, select, scrub, lyrics seek) is unchanged — it
  // now notifies only the subscribing leaves.
  const [positionStore] = useState(() => new TickStore(0));
  const setPositionSeconds = positionStore.set;
  const [previewStatus, setPreviewStatus] = useState<PreviewStatus | null>(null);
  const [previewNonce, setPreviewNonce] = useState(0);
  const [justShuffled, setJustShuffled] = useState(false);
  const [shuffleNote, setShuffleNote] = useState<string | null>(null);
  const [sweepKey, setSweepKey] = useState(0);
  // History entries carry the EDL plus, ONLY for an Auto preset
  // commit, the pre-preset side state (pace / look / highlighted
  // preset) the preset also changed outside the EDL — so Undo
  // really takes the WHOLE preset back, as the Auto panel says.
  // Ordinary edits leave `side` absent and undo/redo never touch
  // pace or look for them.
  type HistorySide = {
    shuffleFrequency: ShuffleFrequency;
    look: ProjectLook;
    appliedAutoPresetId: string | null;
    /** Whole-scope Auto preset at that point (wholeAutoPresetRef),
     *  so undo/redo restore the guard with the EDL it belongs to. */
    wholeAutoPresetId: string | null;
  };
  type HistoryEntry = { edl: Edl | null; side?: HistorySide };
  const [undoStack, setUndoStack] = useState<HistoryEntry[]>([]);
  const [redoStack, setRedoStack] = useState<HistoryEntry[]>([]);
  const [, setChipThumbTick] = useState(0);
  const [scrubbing, setScrubbing] = useState(false);
  // Edit consolidation (2026-11-13): the controls below the timeline
  // live in collapsible sections — one open at a time, all closed by
  // default, so the preview + timeline stay the hero.
  // Panel is ALWAYS visible in Edit (fixed column, 2026-12-25):
  // a tab id, or 'cut' for the selected-cut inspector. Never null,
  // never below the fold — selecting a tab swaps panel content.
  const [openSection, setOpenSection] = useState<
    'modes' | 'shuffle' | 'look' | 'lyrics' | 'frame' | 'mask' | 'auto' | 'cut'
  >('shuffle');
  /** Last Auto preset applied this session (card highlight). */
  const [appliedAutoPresetId, setAppliedAutoPresetId] = useState<string | null>(null);
  /** Auto placement scope for the next preset tap. Range anchor/end
   *  are segment ids picked by timeline taps while Auto is open. */
  const [autoScope, setAutoScope] = useState<AutoEffectsScope>('whole');
  const [autoRangeAnchorId, setAutoRangeAnchorId] = useState<string | null>(null);
  const [autoRangeEndId, setAutoRangeEndId] = useState<string | null>(null);
  /** Last preset applied at WHOLE scope. Scoped placements set the
   *  card highlight but are not the whole preset, so this is its
   *  own ref; seeded from the stored EDL's placements/autoBase so
   *  a reopened project agrees with what is on the timeline, and
   *  carried in HistorySide so undo/redo restore it too. */
  const wholeAutoPresetRef = useRef<string | null>(wholeAutoPresetFromEdl(studio.edl));
  const toggleSection = useCallback(
    (section: 'modes' | 'shuffle' | 'look' | 'lyrics' | 'frame' | 'mask' | 'auto') => {
      hapticSelection();
      setOpenSection(section);
    },
    [],
  );
  // Frame tab: uncommitted person drag/pinch (marker shows on the
  // guides; the store — and preview rebuild — lands on release).
  const [framingDraft, setFramingDraft] = useState<{
    personScale?: number;
    personOffsetX?: number;
    personOffsetY?: number;
  } | null>(null);
  // Mask-tab before/after compare (src/lib/previewCompare.ts):
  // latched chip (Original/Matte/Split) + transient press-hold.
  // Local state only — never persisted, never in the request key,
  // so compare flips live on the existing preview and export is
  // structurally unaffected.
  const [compareChip, setCompareChip] = useState<PreviewCompareState>(PREVIEW_COMPARE_OFF);
  const [holdingOriginal, setHoldingOriginal] = useState(false);
  /** Keyframes live under Mask as a collapsed secondary section,
   *  so the Mask primary surface stays enable/scope/type/plates/
   *  compare. */
  const [keyframesOpen, setKeyframesOpen] = useState(false);

  // ---- Motion-2 preview/panel motion --------------------------------
  const reducedMotion = useReducedMotion();
  /** New-cut pulse: scale bump when sweepKey lands a fresh cut. */
  const previewPulse = useSharedValue(1);
  /** Look-preset crossfade dip. */
  const lookFade = useSharedValue(1);
  useEffect(() => {
    if (sweepKey <= 0 || reducedMotion) return;
    previewPulse.value = withSequence(
      withTiming(1.015, { duration: 150, easing: Easing.out(Easing.cubic) }),
      withSpring(1, TAB_SPRING),
    );
  }, [sweepKey, reducedMotion, previewPulse]);
  const prevLookPresetRef = useRef(studio.look.presetId);
  useEffect(() => {
    const presetId = studio.look.presetId;
    if (prevLookPresetRef.current !== presetId && !reducedMotion) {
      lookFade.value = withSequence(
        withTiming(0.45, { duration: 130, easing: Easing.out(Easing.cubic) }),
        withTiming(1, { duration: 280, easing: Easing.out(Easing.cubic) }),
      );
    }
    prevLookPresetRef.current = presetId;
  }, [studio.look.presetId, reducedMotion, lookFade]);

  // Sliding tab underline: one bar, springs between tabs, fades out
  // when every tab is closed. Snaps into place on the first open so
  // it never slides in from the row's left edge. The bar tracks
  // each tab's MEASURED layout in row coordinates (all seven tabs
  // are flex segments, always fully on-screen).
  const takeStripRef = useRef<ScrollViewInstance>(null);
  const takeStripScrolledRef = useRef(false);
  const [tabLayouts, setTabLayouts] = useState<Record<string, { x: number; width: number }>>({});
  const tabUnderlineX = useSharedValue(0);
  const tabUnderlineOpacity = useSharedValue(0);
  const prevActiveTabRef = useRef(-1);
  const activeTabLayout = openSection ? tabLayouts[openSection] : undefined;
  const [lastTabLayout, setLastTabLayout] = useState<{ x: number; width: number } | null>(null);
  // Render-phase adjustment: remember the
  // open tab's layout so the underline can fade out in place on
  // close instead of unmounting/shrinking.
  if (activeTabLayout && activeTabLayout !== lastTabLayout) setLastTabLayout(activeTabLayout);
  useEffect(() => {
    if (activeTabLayout) {
      const target = activeTabLayout.x + activeTabLayout.width * 0.1;
      tabUnderlineX.value =
        reducedMotion || prevActiveTabRef.current < 0
          ? target
          : withSpring(target, TAB_SPRING);
      tabUnderlineOpacity.value = reducedMotion ? 1 : withTiming(1, { duration: 160 });
    } else {
      tabUnderlineOpacity.value = reducedMotion ? 0 : withTiming(0, { duration: 160 });
    }
    prevActiveTabRef.current = activeTabLayout ? 1 : -1;
  }, [activeTabLayout, reducedMotion, tabUnderlineX, tabUnderlineOpacity]);
  const tabUnderlineStyle = useAnimatedStyle(() => ({
    opacity: tabUnderlineOpacity.value,
    transform: [{ translateX: tabUnderlineX.value }],
  }));
  /** Uncommitted trim-drag result, shown in the timeline only (no
   *  history push, no preview rebuild) until the drag ends. */
  const [draftEdl, setDraftEdl] = useState<Edl | null>(null);

  const previewRef = useRef<NativePreviewHandle>(null);
  const scrubbingRef = useRef(false);
  const lastScrubSeekAtRef = useRef(0);

  const takeIndexById = useMemo(() => {
    const map = new Map<string, number>();
    [...takes].reverse().forEach((t, i) => map.set(t.id, i + 1));
    return map;
  }, [takes]);

  // ---- Measured take durations (native inspectAsset) ----------------
  // The EDL contract: validate against MEASURED durations when the
  // native engine can provide them; JS-recorded durations are the
  // fallback. Measures are cached per file URI for the screen's life.
  const measureCacheRef = useRef(new Map<string, number>());
  const [measureMap, setMeasureMap] = useState<Map<string, number>>(new Map());
  useEffect(() => {
    if (!isCompositorAvailable()) return;
    const missing = takes.filter((t) => !measureCacheRef.current.has(t.uri));
    if (missing.length === 0) return;
    let alive = true;
    void (async () => {
      await Promise.all(
        missing.map(async (t) => {
          try {
            const info = await inspectAsset(t.uri);
            measureCacheRef.current.set(t.uri, secondsToFrames(info.durationSeconds, DEFAULT_FPS));
          } catch {
            measureCacheRef.current.set(t.uri, -1); // unavailable — JS fallback covers this take
          }
        }),
      );
      if (alive) setMeasureMap(new Map(measureCacheRef.current));
    })();
    return () => {
      alive = false;
    };
  }, [takes]);

  /** Native measures, only when EVERY take is covered — partial native
   *  data must never drop segments the JS durations would have kept. */
  const nativeMeasures = useMemo<AssetMeasure[] | null>(() => {
    if (!isCompositorAvailable() || takes.length === 0) return null;
    const out: AssetMeasure[] = [];
    for (const t of takes) {
      const frames = measureMap.get(t.uri);
      if (frames === undefined || frames < 0) return null;
      out.push({ takeId: t.id, durationFrames: frames });
    }
    return out;
  }, [takes, measureMap]);

  const validate = useCallback(
    (candidate: Edl): EdlValidation =>
      nativeMeasures
        ? validateEdl(candidate, nativeMeasures)
        : validateAgainstAssets(candidate, takes, candidate.fps),
    [nativeMeasures, takes],
  );

  /** The EDL as shown and edited: the stored edit, validated. */
  const edl = useMemo(
    () => (storedEdl ? validate(storedEdl).edl : null),
    [storedEdl, validate],
  );
  const hasCut = !!edl && edl.segments.length > 0;
  const totalSeconds = edl ? edlDurationSeconds(edl) : 0;

  // Face switch (Takes | Shuffle | Edit). Crossing to/from Takes
  // swaps the preview composition (single take ↔ cut), so playback
  // parks at the top; Shuffle ↔ Edit keep playing the same cut, as
  // before. Entering Edit with no cut selected selects the first
  // cut (no seek) so its take/speed/transition controls are on
  // screen instead of buried behind a discovery tap (QA P1-4).
  const goMode = (next: 'takes' | 'shuffle' | 'edit') => {
    if (next === mode) return;
    if (next === 'takes' || mode === 'takes') {
      setPaused(true);
      isPlayingRef.current = false;
      setIsPlaying(false);
      setPositionSeconds(0);
    }
    if (next === 'edit' && !selectedSegmentId && edl && edl.segments.length > 0) {
      setSelectedSegmentId(edl.segments[0].id);
    }
    setMode(next);
  };

  // Take-chip thumbnails (one frame per take, via the shared pipeline).
  useEffect(() => {
    let alive = true;
    const missing = takes.filter((t) => getCachedThumbnail(t.uri, CHIP_THUMB_SECONDS) === undefined);
    if (missing.length === 0) return;
    Promise.all(missing.map((t) => loadThumbnails(t.uri, [CHIP_THUMB_SECONDS]))).then(() => {
      if (alive) setChipThumbTick((n) => n + 1);
    });
    return () => {
      alive = false;
    };
  }, [takes]);

  // ---- Sync offsets (the single definition, shared with the bridge) --
  const regionStartSeconds = useMemo(
    () =>
      effectiveRegion(studio.trackRegion, track?.durationSeconds)?.startSeconds ?? studio.trackRegion.startSeconds,
    [studio.trackRegion, track],
  );
  const songRegionLengthSeconds = useMemo(
    () => effectiveRegion(studio.trackRegion, track?.durationSeconds)?.lengthSeconds ?? null,
    [studio.trackRegion, track],
  );
  /**
   * Where timeline frame 0 sits inside `take` — delegates to the ONE
   * shared offset (src/lib/edl.ts), the same function the shuffle
   * bridge uses, so the anchor and the bridge can never diverge. It
   * includes the take's manual frame calibration (syncAdjustFrames).
   */
  const offsetForTake = useCallback(
    (take: Take) => takeSyncOffsetSeconds(take, regionStartSeconds, DEFAULT_FPS),
    [regionStartSeconds],
  );

  /**
   * THE SYNC ANCHOR: re-derive every segment's source start from its
   * timeline position via the single shared mapping (segments must
   * already be laid out). A segment therefore always shows its take's
   * performance AT that song position — moving, trimming, splitting,
   * duplicating or reordering cuts can never knock the edit out of
   * sync, and there is deliberately NO per-clip slip/offset control:
   * auto-sync always wins. Segments referencing a missing take pass
   * through untouched (validation drops them).
   *
   * The pure core lives in src/lib/edl.ts (reanchorSegments) so the
   * contract is testable: it keeps followers' footage downstream of
   * a slowed cut instead of re-anchoring them past the end of their
   * take, where validation would delete them (slow-mo bug,
   * 2026-11-13). `editTargetIds` names the segment being directly
   * edited (trim / take-swap target) — the stretch guard never
   * applies to it.
   */
  const reanchorSegments = useCallback(
    (segments: EdlSegment[], fps: number, editTargetIds?: ReadonlySet<string>): EdlSegment[] =>
      reanchorSegmentsPure(
        segments,
        (takeId) => {
          const take = takes.find((t) => t.id === takeId);
          return take ? offsetForTake(take) : undefined;
        },
        fps,
        { editTargetIds },
      ),
    [takes, offsetForTake],
  );

  // ---- EDL mutation plumbing ----------------------------------------
  /**
   * The ONLY way the EDL changes: snapshot for undo, re-lay out,
   * RE-ANCHOR (the sync invariant above — applied here so EVERY
   * mutation honours it: drag trims and take-switch), validate,
   * store. The anchor is
   * a no-op for fresh shuffle output, which the bridge already builds
   * anchored. Validation may clamp/drop a segment whose anchored
   * source start falls outside its take's measured length — correct
   * and honest: that take has no footage for that song moment.
   *
   * Options: `skipReanchor` for speed-only changes, which move no
   * source start — re-anchoring after a stretch would push every
   * follower past the end of its take and validation would delete
   * them (slow-mo bug, 2026-11-13). `editTargetIds` names the segment
   * being directly edited, so the anchor's stretch guard never
   * applies to it. A drop is reported in the notice instead of
   * losing the cut silently; callers clear the notice on their next
   * successful action.
   */
  const commitEdl = useCallback(
    (
      next: Edl,
      options?: {
        skipReanchor?: boolean;
        editTargetIds?: ReadonlySet<string>;
        /** Pre-change side state to restore on undo (Auto preset). */
        sideBefore?: HistorySide;
        /** This commit IS an Auto preset apply/clear: skip the
         *  manual-adoption diff below (it would unstamp the
         *  fields the preset just stamped). */
        fromAutoPreset?: boolean;
        /** Keep the autoBase exactly as `next` carries it
         *  (Auto apply / Clear own the base); otherwise a
         *  non-Auto commit maintains it (below). */
        keepAutoBase?: boolean;
      },
    ) => {
    setUndoStack((stack) => [
      ...stack.slice(-(HISTORY_CAP - 1)),
      { edl, ...(options?.sideBefore ? { side: options.sideBefore } : {}) },
    ]);
    setRedoStack([]);
    setDraftEdl(null);
    const relaid = layoutSegments(next.segments.map(partialOf), next);
    const anchored: Edl = options?.skipReanchor
      ? relaid
      : { ...relaid, segments: reanchorSegments(relaid.segments, relaid.fps, options?.editTargetIds) };
    const validated = validate(anchored);
    const dropped = anchored.segments.length - validated.edl.segments.length;
    if (dropped > 0) setShuffleNote(droppedCutsNote(dropped));
    // Manual adoption + autoBase maintenance. A non-Auto commit
    // that changes a stamped transition/mask layer hand-tunes
    // it (inspector edit, drag width, Transition Auto off,
    // apply-to-all, locking, outline pick — including paths in
    // hooks this file does not own): exactly the changed
    // segments' stamps are deleted so a later strip/Clear
    // cannot delete the work (a bulk change adopts only the
    // segments it actually changed). Then the base is
    // maintained as the restore target: a manual STRUCTURAL
    // edit (trim/speed/take swap/reorder/delete, transition
    // edit on a rhythm-only boundary) adopts the current
    // structure into the base; a non-structural field edit
    // overlays onto the matching base cut, preserving the
    // pre-rhythm structure a swap/None restores. The placement
    // stack passes through on every maintain, so legacy
    // unstamped fields still strip at swap/None even after a
    // base was captured by an earlier manual edit. Pace/look
    // captured in the base ride through; a base first captured
    // here (legacy/stamped, no base yet) carries no pace/look
    // — whole apply fills/refreshes them.
    let finalEdl = validated.edl;
    if (!options?.fromAutoPreset && !options?.keepAutoBase && edl) {
      const maintained = maintainAutoBaseOnManualCommit(
        finalEdl.autoBase,
        edl.segments,
        finalEdl.segments,
        {
          legacyPlacements: finalEdl.autoPlacements ?? [],
          captureIfMissing:
            (finalEdl.autoPlacements?.length ?? 0) > 0 ||
            hasAutoStampedFields(finalEdl.segments),
        },
      );
      finalEdl = {
        ...finalEdl,
        segments: maintained.segments,
        ...(maintained.autoBase ? { autoBase: maintained.autoBase } : {}),
      };
    }
      applyEdl(finalEdl, finalEdl.segments.map((s) => s.takeId));
      // Callers that clear/set the notice themselves need to know
      // whether this commit already explained a drop — clearing
      // unconditionally erased that explanation (fast-modes audit).
      return dropped;
    },
    [edl, reanchorSegments, validate, applyEdl],
  );

  const applyHistoryEdl = (target: Edl | null) => {
    if (target) studio.applyEdl(target, target.segments.map((s) => s.takeId));
    else studio.setEdl(null);
    setSelectedSegmentId(null);
    setPaused(true);
    isPlayingRef.current = false;
    setIsPlaying(false);
    setPositionSeconds(0);
  };

  const currentSide = (): HistorySide => ({
    shuffleFrequency: studio.shuffleFrequency,
    look: studio.look,
    appliedAutoPresetId,
    wholeAutoPresetId: wholeAutoPresetRef.current,
  });
  const restoreSide = (side: HistorySide) => {
    studio.setShuffleFrequency(side.shuffleFrequency);
    studio.setProjectLook(side.look);
    setAppliedAutoPresetId(side.appliedAutoPresetId);
    wholeAutoPresetRef.current = side.wholeAutoPresetId;
  };

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    hapticSelection();
    const previous = undoStack[undoStack.length - 1];
    setUndoStack((stack) => stack.slice(0, -1));
    setRedoStack((stack) => [
      ...stack.slice(-(HISTORY_CAP - 1)),
      { edl, ...(previous.side ? { side: currentSide() } : {}) },
    ]);
    if (previous.side) restoreSide(previous.side);
    else wholeAutoPresetRef.current = wholeAutoPresetFromEdl(previous.edl);
    setShuffleNote(null);
    applyHistoryEdl(previous.edl);
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    hapticSelection();
    const next = redoStack[redoStack.length - 1];
    setRedoStack((stack) => stack.slice(0, -1));
    setUndoStack((stack) => [
      ...stack.slice(-(HISTORY_CAP - 1)),
      { edl, ...(next.side ? { side: currentSide() } : {}) },
    ]);
    if (next.side) restoreSide(next.side);
    else wholeAutoPresetRef.current = wholeAutoPresetFromEdl(next.edl);
    setShuffleNote(null);
    applyHistoryEdl(next.edl);
  };

  const canUndo = undoStack.length > 0;
  const canRedo = redoStack.length > 0;

  // ---- Shuffle ---------------------------------------------------------
  const canShuffle = takes.length >= 2;
  // Drum-onset analysis (Cut on Kick/Snare/Both) warms up only
  // when a drum cut-on is actually selected — Beat projects
  // never pay for native analysis they will not use. Switching
  // to Kick/Snare/Both re-runs this and starts the warm-up.
  // The lib caches per URI — repeat warm-ups are its no-op.
  const trackUri = track?.uri ?? null;
  const cutOn = studio.cutOn;
  useEffect(() => {
    if (!trackUri || cutOn === 'beat') return;
    try {
      warmUpDrumOnsets(trackUri);
    } catch {
      // Analysis is best-effort; handleShuffle falls back honestly.
    }
  }, [trackUri, cutOn]);
  /** Cut-on change: clear any stale fallback note (it described
   *  the previous mode's shuffle); the warm-up effect above
   *  starts drum analysis for the new mode. */
  const handleCutOnChange = useCallback(
    (value: CutOnMode) => {
      studio.setCutOn(value);
      setShuffleNote(null);
    },
    [studio],
  );
  const shuffleInFlightRef = useRef(false);
  const handleShuffle = async () => {
    if (!canShuffle || shuffleInFlightRef.current) return;
    shuffleInFlightRef.current = true;
    try {
    // Cut-on: Beat uses the classic section grid. Kick/Snare/Both
    // cut on drum onsets; a tap before analysis lands briefly
    // awaits it (bounded — shuffle must stay snappy), and any
    // fallback to the beat is labelled honestly instead of
    // silently dealing a beat cut under a Kick label. Peek-null
    // alone conflates pending/failed/unavailable, so the await
    // outcome distinguishes them: timeout = still listening,
    // resolved null = analysis failed/unavailable, resolved
    // array with no usable sections = no clear hits here.
    let onsetSections: ReturnType<typeof drumSectionsForRegion> | undefined;
    let drumRegionEndSeconds: number | undefined;
    let cutOnFallbackNote: string | null = null;
    if (studio.cutOn !== 'beat') {
      // Region end: the effective region when the track length
      // is known; otherwise the user's region length, else the
      // widest honest bound — last section end or longest take
      // (mirroring the beat path's longest-take sizing in
      // shuffleEdl) — never regionStart itself, which would
      // guarantee a fallback.
      const longestTakeSeconds = Math.max(
        0,
        ...takes.map((t) => t.durationSeconds ?? 0),
      );
      const regionEndSeconds =
        (drumRegionEndSeconds =
        songRegionLengthSeconds !== null
          ? regionStartSeconds + songRegionLengthSeconds
          : studio.trackRegion.durationSeconds !== null
            ? regionStartSeconds + studio.trackRegion.durationSeconds
            : Math.max(
                track?.durationSeconds ?? 0,
                trackSections[trackSections.length - 1]?.endSeconds ?? 0,
                regionStartSeconds + longestTakeSeconds,
              ));
      const cutOnLabel =
        CUT_ON_OPTIONS.find((o) => o.value === studio.cutOn)?.label ?? studio.cutOn;
      let onsets = trackUri ? peekDrumOnsets(trackUri) : null;
      // Status API distinguishes pending/failed/unavailable —
      // peek-null alone conflated all three.
      let drumStatus: 'ready' | 'pending' | 'failed' | 'unavailable' =
        onsets !== null
          ? 'ready'
          : !trackUri
            ? 'unavailable'
            : drumOnsetsStatus(trackUri) === 'unavailable'
              ? 'unavailable'
              : drumOnsetsStatus(trackUri) === 'failed'
                ? 'failed'
                : 'pending';
      if (onsets === null && trackUri) {
        setShuffleNote(`Listening for ${cutOnLabel.toLowerCase()} hits…`);
        const pending = Symbol('pending');
        try {
          const loaded = await Promise.race([
            // Force only when analysis has not already failed:
            // forcing past a failure re-decodes an undecodable
            // file on EVERY shuffle tap (~1.5s each). A failed
            // status rides the lib's passive cooldown retry and
            // this tap falls back with the couldn't-hear note;
            // pending is already deduped in-flight by the lib.
            loadDrumOnsets(trackUri, { force: drumStatus !== 'failed' }),
            new Promise<typeof pending>((resolve) =>
              setTimeout(() => resolve(pending), 1500),
            ),
          ]);
          if (loaded === pending) drumStatus = 'pending';
          else if (loaded === null) {
            drumStatus =
              drumOnsetsStatus(trackUri) === 'unavailable'
                ? 'unavailable'
                : 'failed';
          }
          else {
            onsets = loaded;
            drumStatus = 'ready';
          }
        } catch {
          drumStatus = 'failed';
        }
      }
      if (onsets !== null) {
        try {
          const sections = drumSectionsForRegion(
            onsets,
            studio.cutOn,
            regionStartSeconds,
            regionEndSeconds,
          );
          if (sections && sections.length > 0) onsetSections = sections;
        } catch {
          onsetSections = undefined;
        }
      }
      if (!onsetSections) {
        cutOnFallbackNote =
          drumStatus === 'ready'
            ? `No clear ${cutOnLabel.toLowerCase()} hits in this part — cut on the beat this time.`
            : drumStatus === 'pending'
              ? `Still listening for the ${cutOnLabel.toLowerCase()} — cut on the beat this time. Shuffle again in a moment.`
              : drumStatus === 'unavailable'
                ? `Drum listening isn't available in this build — cut on the beat this time.`
                : `Couldn't hear the ${cutOnLabel.toLowerCase()} in this track — cut on the beat this time.`;
      }
    }
    const energies = estimateTakeEnergies(takes);
    const { edl: built } = buildEdlFromShuffle({
      sections: trackSections,
      ...(onsetSections ? { onsetSections, regionEndSeconds: drumRegionEndSeconds } : {}),
      takes: takes.map((t) => ({ ...t, energy: energies.get(t.id) ?? t.energy ?? 0.5 })),
      frequency: studio.shuffleFrequency,
      seed: randomSeed(),
      previousSequence:
        activeProject?.lastShuffleSequence ?? (edl ? edl.segments.map((s) => s.takeId) : undefined),
      regionStartSeconds,
      audioUri: track?.uri ?? null,
      // The cut renders at the takes' own size (4K takes → 4K cut);
      // a non-default aspect pins its exact export canvas instead.
      ...(canvasForTakes(takes) ? { canvas: canvasForTakes(takes)! } : {}),
      aspect: studio.framing.aspect,
    });
    if (built.segments.length === 0) {
      hapticWarning();
      setShuffleNote("That didn't cut — check the song is loaded, then try again.");
      return;
    }
    hapticShuffle();
    setAppliedAutoPresetId(null);
    wholeAutoPresetRef.current = null;
    setAutoRangeAnchorId(null);
    setAutoRangeEndId(null);
    const dropped = commitEdl(built);
    // Dealing from Takes lands on the cut; reshuffling from the
    // Edit Shuffle tab stays in Edit so the timeline/panel the
    // user is looking at update in place instead of ejecting them.
    if (mode === 'takes') setMode('shuffle');
    setSelectedSegmentId(null);
    setJustShuffled(true);
    // Fallback + dropped-cuts notes combine — neither erases
    // the other; both are announced for screen-reader users.
    const notes = [
      cutOnFallbackNote,
      dropped > 0 ? droppedCutsNote(dropped) : null,
    ].filter((note): note is string => note !== null);
    announce(
      `New cut ready. ${built.segments.length} cuts.${notes.length ? ` ${notes.join(' ')}` : ''}`,
    );
    setShuffleNote(notes.length ? notes.join(' ') : null);
    setPositionSeconds(0);
    setPaused(false); // the new cut auto-plays from the top
    setSweepKey((k) => k + 1);
    } finally {
      shuffleInFlightRef.current = false;
    }
  };

  // ---- Single-take passthrough --------------------------------------
  // A project with exactly one take can't shuffle — but the take IS
  // the cut (Jaizon, 2026-11-12, performance-type videos). One
  // segment, the take's full duration over the region, built with the
  // same sync mapping as the shuffle bridge, committed through the
  // normal path so the editor, preview and export all see a valid
  // EDL. Reshuffle stays disabled (canShuffle is still 2+ takes).
  const handleSingleTakePassthrough = () => {
    const take = takes[0];
    if (!take) return;
    const built = buildEdlFromSingleTake({
      take,
      regionStartSeconds,
      regionLengthSeconds: songRegionLengthSeconds ?? take.durationSeconds ?? 0,
      audioUri: track?.uri ?? null,
      // The cut renders at the take's own size (4K take → 4K cut);
      // a non-default aspect pins its exact export canvas instead.
      ...(canvasForTakes(takes) ? { canvas: canvasForTakes(takes)! } : {}),
      aspect: studio.framing.aspect,
    });
    if (built.segments.length === 0) {
      setShuffleNote("That didn't cut — check the song is loaded, then try again.");
      return;
    }
    const dropped = commitEdl(built);
    if (mode === 'takes') setMode('shuffle'); // passthrough from Takes lands on the cut
    setSelectedSegmentId(null);
    setShuffleNote(dropped > 0 ? droppedCutsNote(dropped) : null);
    setPositionSeconds(0);
    setPaused(false); // the cut auto-plays from the top
    setSweepKey((k) => k + 1);
  };

  // ---- No auto-shuffle on open (QA P1-1) ---------------------------
  // A project with takes but no cut opens on the Takes face and the
  // first cut is dealt by the Shuffle tap there (single take: the
  // passthrough button). Nothing generates a cut unasked; undoing
  // back to no edit likewise stays put until the user shuffles.

  // ---- Selection & take swap ------------------------------------------
  const selected = edl?.segments.find((s) => s.id === selectedSegmentId) ?? null;
  const selectedIndex = selected && edl ? edl.segments.findIndex((s) => s.id === selected.id) : -1;

  const handleSelectClip = useCallback(
    (id: string) => {
      const seg = edl?.segments.find((s) => s.id === id);
    // Tapping a cut just selects it (there are no modes) and moves
    // the playhead to its start so the panel and preview agree.
    // Selection haptic: TimelineStrip segment press, change-only
    // (re-tapping the selected cut stays silent) — not duplicated here.
      setSelectedSegmentId(id);
      setSelectedTransitionId(null);
      if (seg && edl) {
        const start = framesToSeconds(seg.timelineStartFrame, edl.fps);
        setPositionSeconds(start);
        previewRef.current?.seek(start);
      }
      // While Effects or Auto is open a timeline tap RETARGETS that
      // panel (Effects: this-cut target; Auto range scope: anchor,
      // then end, then restart) — it must not eject the user into
      // the selected-cut panel mid-placement.
      if (mode === 'edit' && openSection === 'auto' && autoScope === 'range') {
        if (!autoRangeAnchorId || autoRangeEndId) {
          setAutoRangeAnchorId(id);
          setAutoRangeEndId(null);
        } else if (id !== autoRangeAnchorId) {
          setAutoRangeEndId(id);
        }
      } else if (mode === 'edit' && openSection !== 'modes' && openSection !== 'auto') {
        // The selected-cut panel sits below the timeline in the page
        // scroll — bring it into view on an explicit tap (Edit only,
        // no tab panel open) instead of leaving it below the fold.
        setOpenSection('cut');
      }
    },
    [edl, setPositionSeconds, mode, openSection, autoScope, autoRangeAnchorId, autoRangeEndId],
  );

  const handleSwitchTake = (segment: EdlSegment, take: Take) => {
    if (!edl || take.id === segment.takeId) return;
    hapticSelection();
    // Keep the cut's place and length; recompute where its footage
    // lives inside the new take via the single shared mapping.
    // (commitEdl's sync anchor re-derives the same value — this keeps
    // the intent explicit at the call site.)
    const sourceStartFrame = Math.max(
      0,
      sourceFrameForTimelineFrame(segment.timelineStartFrame, offsetForTake(take), edl.fps),
    );
    commitEdl(
      layoutSegments(
        edl.segments.map((s) => {
          if (s.id !== segment.id) return partialOf(s);
          // A pinned loop's source range belongs to its old take —
          // swapping takes drops the pin so the new take re-anchors
          // to its performance at this song position instead of
          // being clamped out of existence by validation.
          const { fixedSource: _dropped, ...rest } = partialOf(s);
          return { ...rest, takeId: take.id, sourceStartFrame };
        }),
        edl,
      ),
      // The swapped cut is the direct edit target: the anchor's
      // stretch guard never applies to it, so its explicit source
      // above always lands.
      { editTargetIds: new Set([segment.id]) },
    );
  };

  // ---- Clip speed (Edit Modes Stage 1) ------------------------------
  /** Speed chips for the selected cut — one tap, through the normal
   *  commit path (undoable, re-laid-out, validated). The anchor is
   *  SKIPPED: a speed-only change moves no source start, and
   *  re-anchoring after the stretch would push every follower past
   *  the end of its take and delete it (slow-mo bug, 2026-11-13).
   *  The song never changes: speed is video-only. */
  const handleSetSpeed = useCallback(
    (segment: EdlSegment, speed: number) => {
    if (!edl || segmentSpeed(segment) === speed) return;
    hapticSelection();
    commitEdl(
      {
        ...edl,
        segments: edl.segments.map((s) =>
          s.id === segment.id ? { ...s, speed: speed === 1 ? undefined : speed } : s,
        ),
      },
        { skipReanchor: true },
      );
    },
    [edl, commitEdl],
  );

  const handleSpeedChange = useCallback(
    (speed: number) => {
      if (selected) handleSetSpeed(selected, speed);
    },
    [selected, handleSetSpeed],
  );

  // ---- Per-cut mask: toggle / pair --------------------------
  // Both are plain EDL edits through commitEdl (undoable,
  // re-anchored, validated) — timing and song sync never move:
  // the toggle flips one segment's maskEnabled, the pair
  // splits the segment into contiguous same-take parts whose
  // durations sum to the original. Preview and export read the
  // same EDL, so what swaps here swaps in the export.
  const selectedTakeForMask = selected
    ? takes.find((t) => t.id === selected.takeId)
    : undefined;
  const selectedMaskInherit = !!resolveTakeEffects(selectedTakeForMask).background;
  const selectedMasked = selected
    ? (selected.maskEnabled ?? selectedMaskInherit)
    : false;
  /** One-tap swap masked <-> original for this cut only. */
  const handleToggleCutMask = useCallback(() => {
    if (!edl || !selected) return;
    hapticSelection();
    const next = !selectedMasked;
    commitEdl(
      {
        ...edl,
        segments: edl.segments.map((seg) =>
          seg.id === selected.id
            ? withMaskEnabled(seg, next === selectedMaskInherit ? undefined : next)
            : seg,
        ),
      },
      { skipReanchor: true },
    );
    announce(next ? 'This cut is masked.' : 'This cut shows the original.');
  }, [edl, selected, selectedMasked, selectedMaskInherit, commitEdl]);
  /** Split the selected cut at source-frame offsets into parts
   *  with explicit mask states. Entry transition stays on the
   *  first part; later parts are hard cuts (the swap itself).
   *  Returns the id of the part at `selectIndex`. */
  const splitSelectedCut = useCallback(
    (parts: { durationFrames: number; maskEnabled: boolean }[], selectIndex: number) => {
      if (!edl || !selected) return;
      let sourceCursor = selected.sourceStartFrame;
      const split: EdlSegment[] = parts.map((part, i) => {
        const seg: EdlSegment = {
          id: i === 0 ? selected.id : `${selected.id}-m${i}-${randomSeed().toString(36)}`,
          takeId: selected.takeId,
          timelineStartFrame: selected.timelineStartFrame,
          sourceStartFrame: sourceCursor,
          durationFrames: part.durationFrames,
          ...(selected.speed !== undefined ? { speed: selected.speed } : {}),
          ...(selected.fixedSource ? { fixedSource: true } : {}),
          ...(i === 0 && selected.transitionIn
            ? { transitionIn: selected.transitionIn }
            : {}),
          ...(selected.personTransform
            ? { personTransform: selected.personTransform }
            : {}),
          ...(selected.maskEffect !== undefined
            ? { maskEffect: selected.maskEffect }
            : {}),
          ...(selected.outlineOnly !== undefined
            ? { outlineOnly: selected.outlineOnly }
            : {}),
          ...(selected.backgroundOpacity !== undefined
            ? { backgroundOpacity: selected.backgroundOpacity }
            : {}),
          ...(selected.cloneTakeId !== undefined
            ? { cloneTakeId: selected.cloneTakeId }
            : {}),
          // Per-cut video effects ride both parts (layout copies
          // + clamps offsets per part).
          ...(selected.videoEffects && selected.videoEffects.length > 0
            ? { videoEffects: selected.videoEffects }
            : {}),
        };
        sourceCursor += part.durationFrames;
        const masked = withMaskEnabled(seg, part.maskEnabled);
        // Splitting is structural, not adoption of the outline:
        // the Auto stamp rides both parts (withMaskEnabled
        // deleted it as a manual toggle would), so scoped
        // Clear/replace still strips the Auto outline here.
        if (selected.maskAutoPresetId !== undefined) {
          masked.maskAutoPresetId = selected.maskAutoPresetId;
        }
        return masked;
      });
      commitEdl(
        {
          ...edl,
          segments: edl.segments.flatMap((seg) =>
            seg.id === selected.id ? split : [seg],
          ),
        },
        // Source ranges are already contiguous and song-anchored;
        // skip the anchor so a fixedSource loop's parts keep
        // their exact footage.
        { skipReanchor: true },
      );
      setSelectedSegmentId(split[Math.min(selectIndex, split.length - 1)].id);
      setSelectedTransitionId(null);
    },
    [edl, selected, commitEdl],
  );
  /** Duplicate as a pair: first half original, second half
   *  masked — same clip, same total length. */
  const handleMaskPair = useCallback(() => {
    if (!selected || selected.durationFrames < MIN_CUT_FRAMES * 2) return;
    hapticSelection();
    const first = Math.floor(selected.durationFrames / 2);
    splitSelectedCut(
      [
        { durationFrames: first, maskEnabled: false },
        { durationFrames: selected.durationFrames - first, maskEnabled: true },
      ],
      1,
    );
    announce('Cut split: original, then masked.');
  }, [selected, splitSelectedCut]);

  // ---- Per-cut outline effects (Mask tab primary) -----------------
  // Plain EDL edits through commitEdl (one undo step, timing and
  // sync untouched). The preview request key is the request JSON,
  // which the shared builder derives from maskEffect/outlineOnly,
  // so the rebuild fires on its own; the nonce bump covers the
  // no-op-looking cases (same effect re-applied to all cuts).
  const sharedOutlineEffect =
    edl && edl.segments.length > 0 &&
    edl.segments.every(
      (seg) =>
        (seg.maskEffect?.mode ?? null) ===
          (edl.segments[0].maskEffect?.mode ?? null) &&
        (seg.maskEffect === null) === (edl.segments[0].maskEffect === null),
    )
      ? edl.segments[0].maskEffect
      : undefined;
  const handleApplyOutlineEffect = useCallback(
    (config: PersonRenderConfig | null, scope: 'cut' | 'all') => {
      if (!edl || (scope === 'cut' && !selected)) return;
      commitEdl(
        {
          ...edl,
          segments: edl.segments.map((seg) =>
            scope === 'all' || seg.id === selected?.id
              ? withOutline(seg, config)
              : seg,
          ),
        },
        { skipReanchor: true },
      );
      setPreviewNonce((n) => n + 1);
      announce(
        config
          ? scope === 'all'
            ? 'Outline effect on every cut.'
            : 'Outline effect on this cut.'
          : scope === 'all'
            ? 'Outline effects off on every cut.'
            : 'Outline effect off on this cut.',
      );
    },
    [edl, selected, commitEdl],
  );
  const handleClearOutlineEffect = useCallback(
    (scope: 'cut' | 'all') => {
      if (!edl || (scope === 'cut' && !selected)) return;
      hapticSelection();
      commitEdl(
        {
          ...edl,
          segments: edl.segments.map((seg) =>
            scope === 'all' || seg.id === selected?.id
              ? withOutline(seg, undefined)
              : seg,
          ),
        },
        { skipReanchor: true },
      );
      setPreviewNonce((n) => n + 1);
      announce('Outline override cleared — cuts inherit their take.');
    },
    [edl, selected, commitEdl],
  );

  /** Latest intent wins (2026-12-30 mask decoupling): a plate
   *  pick / mask switch-on in the Mask panel fires this with the
   *  affected take ids. Those takes' cuts drop outlineOnly (the
   *  picked plate shows instead of the original room) and lift
   *  maskEnabled:false back to inherit, keeping maskEffect —
   *  it now renders over the plate. No-op (no undo step) when
   *  nothing on those cuts was hiding the plate. */
  const handleBackgroundPicked = useCallback(
    (takeIds: readonly string[]) => {
      if (!edl || takeIds.length === 0) return;
      const affected = new Set(takeIds);
      const hides = (seg: EdlSegment) =>
        affected.has(seg.takeId) &&
        (seg.outlineOnly === true || seg.maskEnabled === false);
      if (!edl.segments.some(hides)) return;
      commitEdl(
        {
          ...edl,
          segments: edl.segments.map((seg) => {
            if (!hides(seg)) return seg;
            const next = { ...seg };
            delete next.outlineOnly;
            if (next.maskEnabled === false) delete next.maskEnabled;
            // Latest-intent plate pick hand-tunes the mask layer:
            // adopt it (stamp off) so Clear keeps the plate state.
            delete next.maskAutoPresetId;
            return next;
          }),
        },
        { skipReanchor: true },
      );
      setPreviewNonce((n) => n + 1);
    },
    [edl, commitEdl],
  );

  /** Per-cut background-opacity override (Mask tab slider):
   *  writes EdlSegment.backgroundOpacity on the selected cut;
   *  undefined clears it back to the take plate's value. An
   *  explicit 1 survives (forces opaque over a faded take) —
   *  layout/validation sanitise, the request builder resolves
   *  segment > take and omits at 1. Timing/sync untouched. */
  const handleCutBackgroundOpacity = useCallback(
    (value: number | undefined) => {
      if (!edl || !selected) return;
      commitEdl(
        {
          ...edl,
          segments: edl.segments.map((seg) => {
            if (seg.id !== selected.id) return seg;
            const next = { ...seg };
            if (value === undefined) delete next.backgroundOpacity;
            else next.backgroundOpacity = value;
            return next;
          }),
        },
        { skipReanchor: true },
      );
      setPreviewNonce((n) => n + 1);
      announce(
        value === undefined
          ? 'This cut uses the take background opacity.'
          : `Background opacity ${Math.round(value * 100)}% on this cut.`,
      );
    },
    [edl, selected, commitEdl],
  );

  // ---- Transitions (inspector) ------------------------------------
  /** The boundary the inspector edits: the segment the selected
   *  marker leads into (index > 0 — the first cut has no boundary). */
  const inspectorIndex =
    edl && selectedTransitionId
      ? edl.segments.findIndex((seg) => seg.id === selectedTransitionId)
      : -1;
  const inspectorSegment =
    edl && inspectorIndex > 0 ? edl.segments[inspectorIndex] : null;
  const inspectorTransition = sanitizeTransitionIn(inspectorSegment?.transitionIn);
  const inspectorResolvedKind =
    inspectorSegment && inspectorTransition
      ? resolvedTransitionKind(
          inspectorTransition,
          `${inspectorSegment.id}:${inspectorSegment.takeId}`,
        )
      : ('none' as const);

  /** Inspector edit for one boundary: full-object replace through
   *  the normal commit path (undoable, re-laid-out, validated).
   *  The anchor is skipped — a transition moves no boundary and
   *  no source start, and re-anchoring could only hurt followers
   *  of a slowed cut. The cut stays the same length and the song
   *  never changes: a transition only overlaps the boundary. */
  const handleTransitionChange = useCallback(
    (next: EdlSegmentTransition | undefined) => {
      if (!edl || !inspectorSegment) return;
      commitEdl(
        {
          ...edl,
          segments: edl.segments.map((seg) => {
            if (seg.id !== inspectorSegment.id) return seg;
            if (!next) {
              const { transitionIn: _dropped, ...rest } = seg;
              return rest;
            }
            // Inspector edit (locking included) is manual
            // adoption: never carry an Auto preset stamp.
            const { autoPresetId: _stamp, ...manualTransition } = next;
            return { ...seg, transitionIn: manualTransition };
          }),
        },
        { skipReanchor: true },
      );
      // Show it: park just before the boundary and play, so the
      // rebuilt preview (loading state first) crosses the
      // transition visibly instead of sitting on a stale frame.
      const boundary = framesToSeconds(inspectorSegment.timelineStartFrame, edl.fps);
      const park = Math.max(0, boundary - 0.6);
      setPositionSeconds(park);
      previewRef.current?.seek(park);
      setPaused(false);
    },
    [edl, inspectorSegment, commitEdl, setPositionSeconds],
  );

  /** Auto Mode + Apply to all (useTransitionAuto): the toggle
   *  commits the feature-scored pick for this boundary, Apply to
   *  all from an Auto boundary feature-picks every boundary, and
   *  from a manual boundary copies it (seeds re-derived per
   *  boundary). All one undoable commit, anchor skipped. */
  const { handleAutoChange, handleApplyTransitionToAll } = useTransitionAuto({
    edl,
    inspectorIndex,
    sections: trackSections,
    lyricLines: studio.lyrics?.lines,
    lyricOffsetFrames: studio.lyricsOffsetFrames,
    takes,
    commitEdl,
    announce,
  });

  const openTransitionInspector = useCallback((id: string) => {
    setSelectedSegmentId(id);
    setSelectedTransitionId(id);
    setMode('edit');
    setTransitionInspectorOpen(true);
  }, []);

  /** Tap/grab a transition marker: select the transition and the
   *  cut it leads into, and park the playhead at the transition's
   *  start so play / ruler-scrub / centre-drag runs through it. */
  const handleSelectTransition = useCallback(
    (id: string) => {
      if (!edl) return;
      const index = edl.segments.findIndex((seg) => seg.id === id);
      const seg = edl.segments[index];
      if (!seg || index === 0) return;
      // Selection haptic: TimelineStrip marker grab, change-only
      // (accessibility increment/decrement fires its own tick) —
      // not duplicated here.
      setSelectedSegmentId(id);
      setSelectedTransitionId(id);
      const t = sanitizeTransitionIn(seg.transitionIn);
      const halfFrames = t && t.kind !== 'none' ? t.durationFrames / 2 : 0;
      const start = Math.max(
        0,
        framesToSeconds(seg.timelineStartFrame - halfFrames, edl.fps),
      );
      setPositionSeconds(start);
      previewRef.current?.seek(start);
    },
    [edl, setPositionSeconds],
  );

  /** Drag a transition marker's edges: 'move' drafts the new width
   *  on the strip only (marker + label follow the finger, preview
   *  keeps the committed EDL — same contract as trim); 'end'
   *  commits once (one undo step, preview rebuilds). Width clamps
   *  to the stored range and to twice the shorter neighbouring
   *  cut, so the marker never reaches past either cut it joins
   *  (the effective window clamps the same way in edl.ts). */
  const handleTransitionDrag = useCallback(
    (event: TimelineTransitionDragEvent) => {
      if (!edl) return;
      const index = edl.segments.findIndex((seg) => seg.id === event.clipId);
      const seg = edl.segments[index];
      if (!seg?.transitionIn || seg.transitionIn.kind === 'none' || index === 0) return;
      const maxFrames = Math.min(
        MAX_TRANSITION_DURATION_FRAMES,
        2 *
          Math.min(
            segmentTimelineDurationFrames(edl.segments[index - 1]),
            segmentTimelineDurationFrames(seg),
          ),
      );
      const durationFrames = Math.min(
        Math.max(MIN_TRANSITION_DURATION_FRAMES, maxFrames),
        Math.max(
          MIN_TRANSITION_DURATION_FRAMES,
          seg.transitionIn.durationFrames + Math.round(event.deltaSeconds * edl.fps),
        ),
      );
      if (durationFrames === seg.transitionIn.durationFrames) {
        if (event.phase === 'move') setDraftEdl(null);
        return;
      }
      const { autoPresetId: _stamp, ...draggedTransition } = seg.transitionIn!;
      const next: Edl = {
        ...edl,
        segments: edl.segments.map((s) =>
          s.id === seg.id
            ? { ...s, transitionIn: { ...draggedTransition, durationFrames } }
            : s,
        ),
      };
      if (event.phase === 'move') setDraftEdl(next);
      else {
        // Release-commit tap — unless the strip already ticked for
        // an accessibility increment/decrement (double-fire fix).
        if (!event.hapticAlreadyFired) hapticSelection();
        setDraftEdl(null);
        commitEdl(next, { skipReanchor: true });
      }
    },
    [edl, commitEdl],
  );

  // ---- Rhythm modes (Edit Modes Stage 2) ---------------------------
  // Length of the used song region, in frames — modes that stretch
  // the cut (Fast–Slow–Fast, Repeat, Stutter) re-clip to it.
  const regionLengthSeconds = useMemo(
    () => effectiveRegion(studio.trackRegion, track?.durationSeconds)?.lengthSeconds ?? 0,
    [studio.trackRegion, track],
  );
  const regionFrames = secondsToFrames(regionLengthSeconds, DEFAULT_FPS);
  /** The cut Repeat / Stutter loops: the selected one, or the one
   *  under the playhead when nothing is selected. Read at tap time
   *  from the tick store — exact, without re-rendering per tick. */
  const getModeTarget = useCallback(
    () =>
      selected ??
      (edl ? segmentAtFrame(edl, secondsToFrames(positionStore.get(), edl.fps)) : null),
    [selected, edl, positionStore],
  );
  /** One tap, through the normal commit path — undoable, and the
   *  preview rebuilds from the same EDL the exporter will use. A
   *  mode that can't apply says so in the notice instead of failing
   *  silently. The song never changes: modes only re-cut video. */
  const handleApplyMode = useCallback(
    (modeId: RhythmModeId) => {
    if (!edl || !hasCut) return;
    const takeIds = takes.map((t) => t.id);
    let next: Edl | null = null;
    let clippedFrames = 0;
    if (modeId === 'fast-cuts') {
      next = applyFastCuts(edl, takeIds);
      if (!next) {
        hapticWarning();
        setShuffleNote('Fast Cuts needs at least two takes to alternate between.');
        return;
      }
    } else if (modeId === 'fast-slow-fast') {
      next = applyFastSlowFast(edl, takeIds, regionFrames);
      if (!next) {
        hapticWarning();
        setShuffleNote('Fast–Slow–Fast needs at least one take.');
        return;
      }
    } else {
      const modeTarget = getModeTarget();
      if (!modeTarget) {
        hapticWarning();
        setShuffleNote('Tap a cut first — Repeat and Stutter loop the cut you pick.');
        return;
      }
      const options = modeId === 'repeat' ? REPEAT_MODE : STUTTER_MODE;
      clippedFrames = repeatClippedFrames(edl, modeTarget.id, regionFrames, options);
      next = applyRepeat(edl, modeTarget.id, regionFrames, options);
      if (!next) {
        hapticWarning();
        setShuffleNote('Could not loop that cut.');
        return;
      }
    }
    hapticImpact('medium');
    const dropped = commitEdl(next);
    setSelectedSegmentId(null);
    // Never erase commitEdl's drop explanation; surface loop
    // truncation instead of silently amputating the cut's end.
    if (dropped === 0) {
      setShuffleNote(
        clippedFrames > 0
          ? 'Loop added — the end of the cut was trimmed to fit the song.'
          : null,
      );
    }
      setPositionSeconds(0);
      setPaused(false); // the new cut auto-plays from the top, like a shuffle
      setSweepKey((k) => k + 1);
    },
    [edl, hasCut, takes, regionFrames, getModeTarget, commitEdl, setPositionSeconds],
  );

  // ---- Auto placement scope (Auto tab, 2026-12-30) ------------------
  // Whole = the original one-tap restyle (pace + rhythm included).
  // Cut / range / section place the preset on timeline frames only:
  // the selected cut, the anchor–end cuts tapped on the timeline,
  // or the musical section containing the selected cut (sections are
  // absolute song seconds; timeline frame 0 sits at the region
  // start). Ranges snap outward to whole cuts so the scoped apply
  // (membership by segment start) covers exactly the named cuts.
  const autoScopeTarget = selected ?? edl?.segments[0] ?? null;
  const autoScopeTargetIndex =
    autoScopeTarget && edl
      ? edl.segments.findIndex((s) => s.id === autoScopeTarget.id)
      : -1;
  const autoScopeInfo = useMemo<{
    range: AutoEffectRange | null;
    readout: string;
  }>(() => {
    if (!edl || edl.segments.length === 0) {
      return { range: null, readout: 'Shuffle a cut first — then place a preset here.' };
    }
    const segments = edl.segments;
    const segEnd = (seg: EdlSegment) =>
      seg.timelineStartFrame + segmentTimelineDurationFrames(seg);
    const snap = (raw: AutoEffectRange): AutoEffectRange | null => {
      const overlapping = segments.filter(
        (seg) => seg.timelineStartFrame < raw.endFrame && segEnd(seg) > raw.startFrame,
      );
      if (overlapping.length === 0) return null;
      return {
        startFrame: Math.min(...overlapping.map((s) => s.timelineStartFrame)),
        endFrame: Math.max(...overlapping.map(segEnd)),
      };
    };
    const cutsIn = (range: AutoEffectRange) =>
      segments.filter(
        (seg) =>
          seg.timelineStartFrame >= range.startFrame &&
          seg.timelineStartFrame < range.endFrame,
      ).length;
    const cutWord = (n: number) => `${n} cut${n === 1 ? '' : 's'}`;
    switch (autoScope) {
      case 'cut': {
        if (!autoScopeTarget) return { range: null, readout: 'Tap a cut on the timeline.' };
        const range = {
          startFrame: autoScopeTarget.timelineStartFrame,
          endFrame: segEnd(autoScopeTarget),
        };
        return {
          range,
          readout: `Cut ${autoScopeTargetIndex + 1} · ${formatTime(framesToSeconds(range.startFrame, edl.fps))} — pace stays as is.`,
        };
      }
      case 'range': {
        const anchorIndex = segments.findIndex((s) => s.id === autoRangeAnchorId);
        const endIndex = segments.findIndex((s) => s.id === autoRangeEndId);
        if (anchorIndex < 0) {
          return { range: null, readout: 'Tap the first cut, then the end cut.' };
        }
        if (endIndex < 0) {
          return {
            range: null,
            readout: `From cut ${anchorIndex + 1} — tap the end cut.`,
          };
        }
        const lo = Math.min(anchorIndex, endIndex);
        const hi = Math.max(anchorIndex, endIndex);
        const range = {
          startFrame: segments[lo].timelineStartFrame,
          endFrame: segEnd(segments[hi]),
        };
        return {
          range,
          readout: `Cuts ${lo + 1}–${hi + 1} · ${cutWord(cutsIn(range))} — tap a cut to restart the range.`,
        };
      }
      case 'section': {
        if (!autoScopeTarget) return { range: null, readout: 'Tap a cut on the timeline.' };
        const regionStartFrame = edl.audio.regionStartFrame;
        const songSeconds =
          (regionStartFrame + autoScopeTarget.timelineStartFrame) / edl.fps;
        const section = trackSections.find(
          (s) => songSeconds >= s.startSeconds && songSeconds < s.endSeconds,
        );
        if (!section) {
          return {
            range: null,
            readout: 'No section over this cut — tap a cut inside a phrase.',
          };
        }
        const range = snap({
          startFrame: Math.round(section.startSeconds * edl.fps) - regionStartFrame,
          endFrame: Math.round(section.endSeconds * edl.fps) - regionStartFrame,
        });
        if (!range) {
          return { range: null, readout: 'That section has no cuts in it.' };
        }
        return {
          range,
          readout: `Section ${section.index + 1} · ${cutWord(cutsIn(range))} — pace stays as is.`,
        };
      }
      default:
        return {
          range: null,
          readout: `Whole cut · ${cutWord(segments.length)} — pace for next shuffle, raw look.`,
        };
    }
  }, [
    edl,
    autoScope,
    autoScopeTarget,
    autoScopeTargetIndex,
    autoRangeAnchorId,
    autoRangeEndId,
    trackSections,
  ]);

  /** Placed-stack chips for the Auto panel, labelled by the cuts
   *  each placement covers now ("Hype · Cuts 3–5"). */
  const autoPlacementChips = useMemo<AutoPlacementChip[]>(() => {
    if (!edl) return [];
    const segments = edl.segments;
    return (edl.autoPlacements ?? []).map((placement) => {
      const label =
        getAutoEffectPreset(placement.presetId)?.label ?? placement.presetId;
      const indices = segments
        .map((seg, i) => ({ seg, i }))
        .filter(
          ({ seg }) =>
            seg.timelineStartFrame < placement.endFrame &&
            seg.timelineStartFrame + segmentTimelineDurationFrames(seg) >
              placement.startFrame,
        )
        .map(({ i }) => i);
      const where =
        indices.length === 0
          ? `${formatTime(framesToSeconds(placement.startFrame, edl.fps))}–${formatTime(framesToSeconds(placement.endFrame, edl.fps))}`
          : indices.length === segments.length
            ? 'Whole'
            : indices.length === 1
              ? `Cut ${indices[0] + 1}`
              : `Cuts ${indices[0] + 1}–${indices[indices.length - 1] + 1}`;
      return { ...placement, label: `${label} · ${where}` };
    });
  }, [edl]);

  const handleAutoScopeChange = useCallback((scope: AutoEffectsScope) => {
    setAutoScope(scope);
    setShuffleNote(null);
  }, []);

  /** Chip tap re-selects that placement: its cuts become the range
   *  (or Whole), the playhead lands on its first cut, and its preset
   *  highlights — re-tapping the preset re-places the same vibe. */
  const handlePlacementTap = useCallback(
    (index: number) => {
      const placement = edl?.autoPlacements?.[index];
      if (!edl || !placement) return;
      const overlapping = edl.segments.filter(
        (seg) =>
          seg.timelineStartFrame < placement.endFrame &&
          seg.timelineStartFrame + segmentTimelineDurationFrames(seg) >
            placement.startFrame,
      );
      if (overlapping.length === 0) return;
      const first = overlapping[0];
      const last = overlapping[overlapping.length - 1];
      setSelectedSegmentId(first.id);
      setSelectedTransitionId(null);
      const start = framesToSeconds(first.timelineStartFrame, edl.fps);
      setPositionSeconds(start);
      previewRef.current?.seek(start);
      if (overlapping.length === edl.segments.length) {
        setAutoScope('whole');
      } else {
        setAutoScope('range');
        setAutoRangeAnchorId(first.id);
        setAutoRangeEndId(last.id);
      }
      setAppliedAutoPresetId(placement.presetId);
      setShuffleNote(null);
      announce(
        `${getAutoEffectPreset(placement.presetId)?.label ?? placement.presetId} placement selected.`,
      );
    },
    [edl, setPositionSeconds],
  );

  // ---- Auto presets (Auto tab) -------------------------------------
  // One tap: the core preset builder restyles the segments
  // (transition combo on every cut, per-cut outline pattern where
  // the preset carries one, locked/override cuts respected), a
  // rhythm mode — when the preset names one — is composed onto
  // those same segments BEFORE committing, so the whole preset is
  // ONE history step. Pace and look land through their existing
  // store setters, which is what makes the Shuffle/Look tabs show
  // the preset's values. Timing/sync never move: skipReanchor,
  // same as transition and outline edits. The preview rebuilds
  // from the new request JSON; the nonce bump also covers a
  // preset whose only change is pace.
  const handleApplyAutoPreset = useCallback(
    (presetId: string) => {
      if (!edl || !hasCut) return;
      const presetLabel =
        getAutoEffectPreset(presetId as AutoEffectPresetId)?.label ?? presetId;
      const sideBefore = {
        shuffleFrequency: studio.shuffleFrequency,
        look: studio.look,
        appliedAutoPresetId,
        wholeAutoPresetId: wholeAutoPresetRef.current,
      };
      const countsNote = (applied: number, locked: number) =>
        `${applied} cut${applied === 1 ? '' : 's'}` +
        (locked > 0 ? `, ${locked} locked kept` : '');

      // Scoped placement (cut / range / section): restyle only the
      // scope's frames and record the placement on the EDL stack.
      // Pace, rhythm and look are whole-cut choices — a scoped tap
      // leaves them (and every cut outside) untouched, so placements
      // stack field-by-field in apply order.
      if (autoScope !== 'whole') {
        const range = autoScopeInfo.range;
        if (!range) {
          hapticWarning();
          setShuffleNote(autoScopeInfo.readout);
          return;
        }
        // Placing over frames any earlier placement overlaps
        // REPLACES that overlap (not exact-top only): strip the
        // old preset's stamped fields in the target range first
        // — plus legacy unstamped fields inside placed ranges,
        // base or not (adopted work inside one is protected by
        // the base fallback at restore, not by leaving the
        // legacy field showing) — so its transitions/outline
        // cannot bleed through where the new preset is sparser,
        // and drop/trim the overlapped placements below. Stamps
        // in the target with no placement record (dropped at
        // hydration) replace too. Non-overlapping placements
        // stack untouched.
        const placements = edl.autoPlacements ?? [];
        const overlapsPlacement = placements.some(
          (placement) =>
            placement.startFrame < range.endFrame &&
            placement.endFrame > range.startFrame,
        );
        const stampsInRange = edl.segments.some(
          (seg) =>
            seg.timelineStartFrame >= range.startFrame &&
            seg.timelineStartFrame < range.endFrame &&
            (seg.maskAutoPresetId !== undefined ||
              seg.transitionIn?.autoPresetId !== undefined),
        );
        const replacing = overlapsPlacement || stampsInRange;
        const scopedStart = replacing
          ? stripAutoPresetFields(edl.segments, range, {
              legacyPlacements: placements,
            })
          : edl.segments;
        let scoped: ReturnType<typeof applyAutoEffectPreset>;
        try {
          scoped = applyAutoEffectPreset(scopedStart, presetId, {
            preserveOverrides: false,
            range,
          });
        } catch {
          hapticWarning();
          setShuffleNote("That preset didn't apply — try another.");
          return;
        }
        if (scoped.appliedCount === 0) {
          hapticWarning();
          const note =
            scoped.skippedLockedCount > 0
              ? `Nothing changed — ${scoped.skippedLockedCount} locked cut${scoped.skippedLockedCount === 1 ? '' : 's'} kept as is.`
              : 'Nothing changed in that scope.';
          setShuffleNote(note);
          announce(note);
          return;
        }
        const autoPlacements = scoped.placement
          ? appendAutoPlacement(
              trimAutoPlacementsForRange(placements, range),
              scoped.placement,
            )
          : edl.autoPlacements;
        // Capture the base from the PRE-apply cut when none
        // exists (cleaned of stamped/legacy fields, manual
        // fields in the scope included, pace/look snapshot):
        // capturing post-apply would bake the overwritten
        // manual mask/transition's absence into the base, and
        // Clear could never restore them. Scoped taps leave
        // pace/look untouched, so the snapshot is the user's
        // own values for a later whole apply to restore from.
        const autoBase =
          edl.autoBase ??
          captureAutoBaseSnapshot(edl.segments, {
            legacyPlacements: placements,
            shuffleFrequency: studio.shuffleFrequency,
            lookId: studio.look.presetId,
            lookIntensity: studio.look.intensity,
          });
        hapticImpact('medium');
        const dropped = commitEdl(
          {
            ...edl,
            segments: scoped.segments,
            autoBase,
            ...(autoPlacements ? { autoPlacements } : {}),
          },
          // fromAutoPreset skips adoption-unstamping and
          // keepAutoBase keeps the pre-apply capture exactly.
          {
            skipReanchor: true,
            sideBefore,
            fromAutoPreset: true,
            keepAutoBase: true,
          },
        );
        wholeAutoPresetRef.current = wholeAutoPresetFromEdl({
          ...edl,
          autoPlacements: autoPlacements ?? [],
          autoBase,
        });
        setAppliedAutoPresetId(presetId);
        setPreviewNonce((n) => n + 1);
        const note = `${presetLabel} placed on ${countsNote(scoped.appliedCount, scoped.skippedLockedCount)}.`;
        if (dropped === 0) setShuffleNote(note);
        announce(`${note} Undo takes it back.`);
        return;
      }

      // Whole scope REPLACES, never stacks. The start point is
      // the restored base: when the base structure differs
      // from the current cut, the current structure is
      // Auto-rhythm-derived and unadopted, so the pre-rhythm
      // base structure is restored (a manual structural edit
      // since would have adopted it into the base, making
      // them match); same structure merges manual fields over
      // the base. Stamped fields fall back to pre-Auto values
      // and legacy unstamped fields inside placed ranges strip
      // as Auto-owned — placements pass through base or not,
      // or a legacy field an earlier manual edit left showing
      // would read as manual and survive the swap. Without a
      // base the start is the cleaned current cut, so the
      // first whole tap never captures a scoped/legacy preset
      // verbatim as the base. The committed base is that same
      // restored cut (deep-copied, never aliased) plus
      // pace/look: refreshed from current when no whole preset
      // was active yet (scoped taps never changed them, so
      // current pace/look are the user's own), otherwise the
      // captured restore target rides through with any missing
      // field filled.
      const existingBase = edl.autoBase;
      const wholeStart = restoreAutoBaseSegments(
        existingBase?.segments ?? [],
        edl.segments,
        { legacyPlacements: edl.autoPlacements ?? [] },
      );
      const autoBase = autoBaseForWholeApply(
        existingBase,
        wholeStart,
        {
          shuffleFrequency: studio.shuffleFrequency,
          lookId: studio.look.presetId,
          lookIntensity: studio.look.intensity,
        },
        { refreshPaceLook: wholeAutoPresetFromEdl(edl) === null },
      );
      let result: ReturnType<typeof applyAutoEffectPreset>;
      try {
        result = applyAutoEffectPreset(wholeStart, presetId, {
          preserveOverrides: false,
        });
      } catch {
        hapticWarning();
        setShuffleNote("That preset didn't apply — try another.");
        return;
      }
      if (!result?.segments?.length) {
        hapticWarning();
        setShuffleNote("That preset didn't apply — try another.");
        return;
      }
      let segments = result.segments;
      let appliedCount = result.appliedCount;
      let skippedLockedCount = result.skippedLockedCount;
      let rhythmNote: string | null = null;
      // Rhythm runs on EVERY whole tap, same preset included:
      // wholeStart restored the pre-rhythm base structure
      // (restoreAutoBaseSegments), so skipping it on a re-tap
      // would silently drop the rhythm the first tap dealt,
      // and compounding cannot happen — the previous re-cut
      // was undone by the restore, and the committed base
      // keeps the pre-rhythm segments.
      if (result.rhythmModeId) {
        const base: Edl = { ...edl, segments };
        const takeIds = takes.map((t) => t.id);
        let next: Edl | null = null;
        if (result.rhythmModeId === 'fast-cuts') {
          next = applyFastCuts(base, takeIds);
        } else if (result.rhythmModeId === 'fast-slow-fast') {
          next = applyFastSlowFast(base, takeIds, regionFrames);
        } else {
          const targetId = repeatTargetSegmentId(segments, selected);
          next = targetId
            ? applyRepeat(
                base,
                targetId,
                regionFrames,
                result.rhythmModeId === 'repeat' ? REPEAT_MODE : STUTTER_MODE,
              )
            : null;
        }
        if (next && next.segments.length > 0) {
          // Rhythm re-cuts strip transitions: re-apply the preset
          // onto the NEW cuts so every boundary gets its combo
          // transition and outline pattern (one history step).
          const reapplied = applyAutoEffectPreset(next.segments, presetId, {
            preserveOverrides: false,
          });
          segments = reapplied.segments;
          appliedCount = reapplied.appliedCount;
          skippedLockedCount = reapplied.skippedLockedCount;
          if (
            result.rhythmModeId === 'repeat' ||
            result.rhythmModeId === 'stutter'
          ) {
            // Repeat/Stutter loop ONE cut; the rest of the cut
            // keeps its timing — say so instead of implying a
            // whole-cut re-cut at the preset's pace.
            rhythmNote = `${presetLabel} loops one cut — the rest keeps its timing. Pace is set for the next shuffle.`;
          }
        }
        else rhythmNote = 'Preset applied — its rhythm pattern needs more takes.';
      } else if (
        result.shuffleFrequency === 'fast' ||
        result.shuffleFrequency === 'rapid'
      ) {
        // Pace-only fast/rapid preset (no rhythm): it restyles
        // this cut but does not re-cut it — the pace lands on
        // the NEXT shuffle. The panel copy says the same.
        rhythmNote = `${presetLabel} restyled this cut — its ${result.shuffleFrequency} pace lands on the next shuffle.`;
      }
      const placement = placementForScope(presetId, segments);
      // Replace: the new whole placement is the ONLY placement —
      // earlier scoped/whole records no longer describe a cut
      // that was just restyled end to end from the base.
      const autoPlacements = placement ? [placement] : [];
      hapticImpact('medium');
      const dropped = commitEdl(
        {
          ...edl,
          segments,
          autoPlacements,
          autoBase,
        },
        {
          skipReanchor: true,
          sideBefore,
          fromAutoPreset: true,
          keepAutoBase: true,
        },
      );
      if (
        result.shuffleFrequency &&
        SHUFFLE_FREQUENCY_OPTIONS.some((o) => o.value === result.shuffleFrequency)
      ) {
        studio.setShuffleFrequency(result.shuffleFrequency);
      }
      if (result.lookId && lookPresetById(result.lookId).id === result.lookId) {
        studio.setProjectLook({
          presetId: result.lookId,
          intensity: autoBase.lookIntensity ?? studio.look.intensity ?? 1,
        });
      }
      wholeAutoPresetRef.current = presetId;
      setAppliedAutoPresetId(presetId);
      setPreviewNonce((n) => n + 1);
      if (dropped === 0) setShuffleNote(rhythmNote);
      announce(
        `${presetLabel} applied to ${countsNote(appliedCount, skippedLockedCount)}. Undo takes it back.`,
      );
    },
    [
      edl,
      hasCut,
      takes,
      regionFrames,
      selected,
      commitEdl,
      studio,
      appliedAutoPresetId,
      autoScope,
      autoScopeInfo,
    ],
  );

  /** None card: clear every Auto preset back to the user's own
   *  cut. Triggers on a base, placements, OR stamps alone
   *  (placements can drop at hydration). With a base, restore
   *  it (pre-rhythm structure when the current structure is
   *  Auto-rhythm-derived and unadopted, manual fields merged
   *  otherwise; placements pass through so legacy unstamped
   *  fields strip even after an earlier manual edit captured
   *  the base); without one, strip stamped fields plus legacy
   *  unstamped fields inside placed ranges — a legacy
   *  scoped-only clear actually strips, it does not just claim
   *  "back to your cut". Pace/look restore only after a whole
   *  preset (scoped taps never changed them, so a scoped-only
   *  Clear must not touch them either) and only when the
   *  current values still equal the preset's — a pace/look the
   *  user changed since is theirs and stays. Placements and
   *  the base clear with it. One undo step, like an apply. */
  const handleClearAutoPresets = useCallback(() => {
    if (!edl || !hasCut) return;
    const base = edl.autoBase;
    const placements = edl.autoPlacements ?? [];
    if (!base && placements.length === 0 && !hasAutoStampedFields(edl.segments)) {
      setShuffleNote('No preset on this cut — it is already yours.');
      return;
    }
    const sideBefore = currentSide();
    const segments = base
      ? restoreAutoBaseSegments(base.segments, edl.segments, {
          legacyPlacements: placements,
        })
      : stripAutoPresetFields(edl.segments, undefined, {
          legacyPlacements: placements,
        });
    const { autoBase: _clearedBase, ...edlWithoutBase } = edl;
    hapticImpact('medium');
    const dropped = commitEdl(
      { ...edlWithoutBase, segments, autoPlacements: [] },
      {
        skipReanchor: true,
        sideBefore,
        fromAutoPreset: true,
        keepAutoBase: true,
      },
    );
    const wholePresetId =
      wholeAutoPresetRef.current ?? wholeAutoPresetFromEdl(edl);
    const wholePreset = wholePresetId
      ? getAutoEffectPreset(wholePresetId as AutoEffectPresetId)
      : undefined;
    if (
      base?.shuffleFrequency &&
      wholePreset &&
      studio.shuffleFrequency === wholePreset.shuffleFrequency &&
      SHUFFLE_FREQUENCY_OPTIONS.some((o) => o.value === base.shuffleFrequency)
    ) {
      studio.setShuffleFrequency(base.shuffleFrequency as ShuffleFrequency);
    }
    if (
      base?.lookId &&
      wholePreset &&
      studio.look.presetId === 'original' &&
      lookPresetById(base.lookId).id === base.lookId
    ) {
      studio.setProjectLook({
        presetId: base.lookId,
        intensity: base.lookIntensity ?? studio.look.intensity ?? 1,
      });
    }
    wholeAutoPresetRef.current = null;
    setAppliedAutoPresetId(null);
    setPreviewNonce((n) => n + 1);
    const note = 'Preset cleared — back to your cut.';
    if (dropped === 0) setShuffleNote(note);
    announce(`${note} Undo takes it back.`);
    // currentSide reads the latest pace/look/highlight at tap
    // time; the deps below cover the values it snapshots.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edl, hasCut, commitEdl, studio, appliedAutoPresetId]);

  // ---- Video effects (Effects tab, 2026-12-30) ----------------------
  // Per-cut effect stacks on EdlSegment.videoEffects, written only
  // through the pure helpers in src/lib/videoEffects.ts and the
  // normal commit path (skipReanchor: timing/sync never move, one
  // undo step per tap). The target cut is the selected cut, or the
  // first cut when nothing is selected — the panel labels it, and a
  // pick seeks (and plays) from inside the effect's window so the
  // real effect shows in the preview above the panel.
  const effectsTarget = selected ?? edl?.segments[0] ?? null;
  const effectsTargetIndex =
    effectsTarget && edl
      ? edl.segments.findIndex((s) => s.id === effectsTarget.id)
      : -1;
  const effectsByCut = useMemo(
    () => (edl?.segments ?? []).map((seg) => sanitizeVideoEffects(seg.videoEffects)),
    [edl],
  );

  const seekToEffectWindow = useCallback(
    (segment: EdlSegment, kind: VideoEffectKind, applied: boolean) => {
      if (!edl) return;
      const start = segment.timelineStartFrame;
      const end = start + segmentTimelineDurationFrames(segment);
      const def = getVideoEffectDef(kind);
      const windowFrames =
        def.defaultDurationFrames ?? segmentTimelineDurationFrames(segment);
      // Out-animations hug the cut end; everything else reads from
      // just inside the cut start (past the envelope ramp).
      const frame = !applied
        ? start
        : def.anchor === 'end'
          ? Math.max(start, end - windowFrames)
          : Math.min(start + 3, Math.max(start, end - 1));
      const seconds = framesToSeconds(frame, edl.fps);
      setPositionSeconds(seconds);
      previewRef.current?.seek(seconds);
      if (applied) setPaused(false); // watch the effect play
    },
    [edl, setPositionSeconds],
  );

  const handleToggleVideoEffect = useCallback(
    (kind: VideoEffectKind, scope: VideoEffectsScope) => {
      if (!edl || !effectsTarget) return;
      const def = getVideoEffectDef(kind);
      // All-cuts toggle removes only when EVERY cut has it; a kind
      // on some cuts completes the set (existing instances keep
      // their intensity/duration).
      const removing =
        scope === 'cut'
          ? segmentHasVideoEffect(effectsTarget, kind)
          : edl.segments.every((seg) => segmentHasVideoEffect(seg, kind));
      let skippedFull = 0;
      const segments = edl.segments.map((seg) => {
        if (scope === 'cut' && seg.id !== effectsTarget.id) return seg;
        if (removing) return removeVideoEffectKindFromSegment(seg, kind);
        if (segmentHasVideoEffect(seg, kind)) return seg;
        if (sanitizeVideoEffects(seg.videoEffects).length >= MAX_VIDEO_EFFECTS_PER_CUT) {
          skippedFull += 1;
          return seg;
        }
        return applyVideoEffectToSegment(seg, kind, {
          id: `${kind}-${seg.id}`,
          seed: videoEffectSeedForCut(seg.id, kind),
        });
      });
      if (segments.every((seg, i) => seg === edl.segments[i])) {
        hapticWarning();
        setShuffleNote(
          `That cut already has ${MAX_VIDEO_EFFECTS_PER_CUT} effects — remove one first.`,
        );
        return;
      }
      commitEdl({ ...edl, segments }, { skipReanchor: true });
      seekToEffectWindow(effectsTarget, kind, !removing);
      const where =
        scope === 'all' ? 'all cuts' : `cut ${effectsTargetIndex + 1}`;
      announce(
        removing
          ? `${def.name} removed from ${where}.`
          : `${def.name} on ${where}.`,
      );
      setShuffleNote(
        skippedFull > 0
          ? `${def.name} skipped ${skippedFull} full cut${skippedFull === 1 ? '' : 's'} (${MAX_VIDEO_EFFECTS_PER_CUT} effects max).`
          : null,
      );
    },
    [edl, effectsTarget, effectsTargetIndex, commitEdl, seekToEffectWindow],
  );

  const handleClearVideoEffects = useCallback(
    (scope: VideoEffectsScope) => {
      if (!edl || !effectsTarget) return;
      const segments = edl.segments.map((seg) =>
        scope === 'cut' && seg.id !== effectsTarget.id
          ? seg
          : clearVideoEffectsFromSegment(seg),
      );
      if (segments.every((seg, i) => seg === edl.segments[i])) return;
      commitEdl({ ...edl, segments }, { skipReanchor: true });
      announce(
        scope === 'all'
          ? 'Effects cleared from all cuts.'
          : `Effects cleared from cut ${effectsTargetIndex + 1}.`,
      );
      setShuffleNote(null);
    },
    [edl, effectsTarget, effectsTargetIndex, commitEdl],
  );

  /** Adjust-bar commit (slider release): patch the kind's instance
   *  on the target cut, or on every cut carrying it. A release at
   *  the stored value is not an edit — no undo step. */
  const handleAdjustVideoEffect = useCallback(
    (kind: VideoEffectKind, scope: VideoEffectsScope, patch: VideoEffectsAdjustPatch) => {
      if (!edl || !effectsTarget) return;
      const segments = edl.segments.map((seg) => {
        if (scope === 'cut' && seg.id !== effectsTarget.id) return seg;
        const instance = sanitizeVideoEffects(seg.videoEffects).find(
          (e) => e.kind === kind,
        );
        if (!instance) return seg;
        if (
          (patch.intensity === undefined || patch.intensity === instance.intensity) &&
          (patch.durationFrames === undefined ||
            patch.durationFrames === instance.durationFrames)
        ) {
          return seg;
        }
        return updateVideoEffectOnSegment(seg, instance.id, patch);
      });
      if (segments.every((seg, i) => seg === edl.segments[i])) return;
      commitEdl({ ...edl, segments }, { skipReanchor: true });
    },
    [edl, effectsTarget, commitEdl],
  );

  /** Would switching `segment` to `take` start past the take's end? */
  const switchWouldEmpty = (segment: EdlSegment, take: Take): boolean => {
    if (!edl) return false;
    const start = Math.max(0, sourceFrameForTimelineFrame(segment.timelineStartFrame, offsetForTake(take), edl.fps));
    const measured = nativeMeasures?.find((m) => m.takeId === take.id)?.durationFrames;
    const frames = measured ?? secondsToFrames(take.durationSeconds ?? 0, edl.fps);
    return frames > 0 && start >= frames;
  };

  /**
   * Drag-trim from the timeline handles. 'move' events carry the
   * CUMULATIVE drag distance, so each move rebuilds a display-only
   * draft from the committed EDL (frame-quantised, same 3-frame UI
   * floor, re-anchored so the filmstrip shows exactly what
   * will commit) — no history, no preview rebuild. 'end' commits the
   * draft through commitEdl (validate + history + preview rebuild).
   *
   * The END handle trims the selected cut's duration (later cuts
   * ripple via layout). The START handle ripple-trims the BOUNDARY
   * with the previous cut: the boundary follows the finger — the
   * previous cut grows/shrinks by the same amount — because in a
   * packed timeline a cut's start IS the previous cut's end. The
   * first cut starts at frame 0 and has nothing to ripple against,
   * so its start handle is inert by design.
   */
  const handleTrimDrag = useCallback(
    (event: TimelineTrimDragEvent) => {
    if (!edl) return;
    if (event.phase === 'end') {
      // Commit haptic: TimelineStrip trim handle on release AND
      // terminate (change-guarded) — not duplicated here.
      if (draftEdl) { commitEdl(draftEdl, { editTargetIds: new Set([event.clipId]) }); }
      setDraftEdl(null);
      return;
    }
    const index = edl.segments.findIndex((s) => s.id === event.clipId);
    if (index === -1) return;
    const segment = edl.segments[index];
    const speed = segmentSpeed(segment);
    // The drag distance is in TIMELINE frames; a segment's source
    // advances `speed` source frames per timeline frame, so each
    // side's source-duration change is the drag × that segment's
    // speed (a slowed cut trims more source per pixel dragged).
    const deltaFrames = Math.round(event.deltaSeconds * edl.fps);
    const partials = edl.segments.map(partialOf);
    if (event.edge === 'end') {
      const durationFrames = Math.max(
        MIN_CUT_FRAMES,
        segment.durationFrames + Math.round(deltaFrames * speed),
      );
      if (durationFrames === segment.durationFrames) {
        setDraftEdl(null);
        return;
      }
      partials[index] = { ...partials[index], durationFrames };
    } else {
      const prev = edl.segments[index - 1];
      if (!prev) {
        setDraftEdl(null);
        return;
      }
      const prevSpeed = segmentSpeed(prev);
      // `applied` is timeline frames: the boundary follows the
      // finger. The ceil/floor keep each side's source duration at
      // or above the UI floor after the ×speed conversion.
      const applied = Math.max(
        Math.ceil((MIN_CUT_FRAMES - prev.durationFrames) / prevSpeed),
        Math.min(deltaFrames, Math.floor((segment.durationFrames - MIN_CUT_FRAMES) / speed)),
      );
      if (applied === 0) {
        setDraftEdl(null);
        return;
      }
      partials[index - 1] = {
        ...partials[index - 1],
        durationFrames: prev.durationFrames + Math.round(applied * prevSpeed),
      };
      partials[index] = {
        ...partials[index],
        durationFrames: segment.durationFrames - Math.round(applied * speed),
      };
    }
    // Same-frame bail (2026-12-28): move events arrive far
    // faster than the frame grid quantises — most carry a drag
    // distance that rounds to the durations already on screen.
    // Partials otherwise derive deterministically from the
    // committed EDL, so identical ids+durations = identical
    // draft: skip layout/re-anchor and the setDraftEdl that
    // re-rendered the whole editor per move event. A draft
    // that rounded back to the committed durations clears
    // instead (setState null-on-null bails in React).
    const sameDurations = (segments: EdlSegment[]) =>
      segments.length === partials.length &&
      partials.every(
        (p, i) => p.id === segments[i].id && p.durationFrames === segments[i].durationFrames,
      );
    if (sameDurations(edl.segments)) {
      setDraftEdl(null);
      return;
    }
    if (draftEdl && sameDurations(draftEdl.segments)) return;
    const laid = layoutSegments(partials, edl);
    // The trimmed cut is the direct edit target: the anchor's stretch
    // guard never applies to it, so its source follows the boundary
    // even downstream of a slowed cut.
      setDraftEdl({
        ...laid,
        segments: reanchorSegments(laid.segments, laid.fps, new Set([event.clipId])),
      });
    },
    [edl, draftEdl, commitEdl, reanchorSegments],
  );

  // ---- Preview ---------------------------------------------------------
  const takeUriById = useCallback((id: string) => takes.find((t) => t.id === id)?.uri, [takes]);

  // Watermark: the flag lives on the project (toggled in Edit's
  // Look tab) and drives the WatermarkOverlay on the preview frame.
  // The native preview request deliberately carries NO watermark
  // fields: a composition with the animation tool throws when a
  // player item assigns it (Edit crash, 2026-11-09), so previews are
  // built tool-free (forExport: false in the module) and the stamp
  // exists only in the export render and in this screen's overlay.
  // Keeping the fields out of the request also means flipping the
  // toggle never rebuilds the preview.
  const watermarkOn = studio.watermarkEnabled;

  // Lyrics: bundled faces load for the panel's font chips and the
  // overlay. The payload (composition seconds, resolved style) is
  // built ONCE here from the project's song-frame lines — the SAME
  // builder the Export screen feeds the native render. The native
  // preview request itself deliberately carries NO lyrics (like the
  // watermark): the preview draws them through LyricsOverlay, so
  // lyric edits never rebuild the composition mid-edit.
  useLyricFonts();
  const regionStartFrame = edl
    ? edl.audio.regionStartFrame
    : secondsToFrames(regionStartSeconds, DEFAULT_FPS);
  const lyricsPayload = useMemo(
    () =>
      studio.lyricsEnabled
        ? buildCompositeLyrics(studio.lyrics, regionStartFrame, DEFAULT_FPS)
        : null,
    [studio.lyrics, studio.lyricsEnabled, regionStartFrame],
  );

  // Look + auto volume: unlike the watermark/lyrics overlays, both
  // are part of the COMPOSITION the engine builds (a CI grade on the
  // frames, a gain on the song's mix parameters), so the preview
  // request carries them — the editor must show and play exactly
  // what the export will ship. The Export screen resolves the same
  // store values into its own request, so the two never drift.
  const resolvedLook = useMemo(() => resolveLookParams(studio.look), [studio.look]);
  // Section-header summaries (Edit consolidation, 2026-11-13): what a
  // collapsed section holds, so the state stays legible at a glance.
  const lookPreset = lookPresetById(studio.look.presetId);
  // Per-take look scope (effects stack): the selected cut's take
  // and whether it grades by its own look or inherits the project.
  const lookScopeTake = selected ? takes.find((t) => t.id === selected.takeId) : undefined;
  const lookScopeEffects = resolveTakeEffects(lookScopeTake, studio.look);
  const lookHasOverrides = !!studio.look.overrides && Object.keys(studio.look.overrides).length > 0;
  const lyricsLineCount = studio.lyrics?.lines.length ?? 0;
  const lyricsSummary =
    lyricsLineCount > 0
      ? `${lyricsLineCount} line${lyricsLineCount === 1 ? '' : 's'}${studio.lyricsEnabled ? '' : ' · Hidden'}`
      : 'No lyrics yet';

  // Auto EQ is part of the composition too — but where the look and
  // the gain ride as parameters, EQ rides as the song FILE itself:
  // the engine's prepared copy (harsh frequencies pulled down) swaps
  // in for the original once it lands. The processed file is the
  // full song at the identical duration, so the cut is unchanged;
  // the request key below carries the URI, so the preview rebuilds
  // on the EQ'd song when it arrives. Until then — and whenever the
  // project has Auto EQ off — the original plays.
  // Takes face preview: the selected take laid over the song region
  // by the SAME single-take bridge the passthrough commits — an
  // UNCOMMITTED EDL, so previewing a take never creates/replaces a
  // cut and sync (measured offset + manual calibration, via the
  // bridge's shared mapping) is exactly what a shuffle would use.
  const selectedTake = takes.find((t) => t.id === selectedTakeId) ?? takes[0] ?? null;
  const takesPreviewEdl = useMemo(() => {
    if (mode !== 'takes' || !selectedTake) return null;
    const built = buildEdlFromSingleTake({
      take: selectedTake,
      regionStartSeconds,
      regionLengthSeconds: songRegionLengthSeconds ?? selectedTake.durationSeconds ?? 0,
      audioUri: track?.uri ?? null,
      ...(canvasForTakes(takes) ? { canvas: canvasForTakes(takes)! } : {}),
      aspect: studio.framing.aspect,
    });
    // Same validation a commit runs: a take with no footage at the
    // region start previews as unavailable, never a broken request.
    return validate(built).edl;
  }, [
    mode,
    selectedTake,
    regionStartSeconds,
    songRegionLengthSeconds,
    track,
    takes,
    studio.framing.aspect,
    validate,
  ]);
  /** The composition the preview plays: single take on Takes, cut else. */
  const previewEdl = mode === 'takes' ? takesPreviewEdl : edl;
  const previewTotalSeconds = previewEdl ? edlDurationSeconds(previewEdl) : 0;

  const eqSongUri = useEqSongUri(previewEdl?.audio.uri, studio.autoEqEnabled);
  // Mix & Master (Stage 1): when the project has it on, the
  // dynamically-EQ'd copy REPLACES the Auto EQ copy — the dynamic
  // curve already contains the per-window version of Auto EQ's
  // static cut, so running both would cut twice. Off by default;
  // the toggle comes with the Stage 3 screen.
  const mmSongUri = useMixMasterSongUri(previewEdl?.audio.uri, studio.mixMasterEnabled, studio.mixMasterStages);
  const songUri = studio.mixMasterEnabled ? mmSongUri : eqSongUri;
  // Bundled background artwork resolves async to a file URI; the
  // version bump rebuilds the preview request so a gradient-
  // fallback build swaps in the real still/loop when it lands.
  const bundledBackgroundAssetsVersion = useBundledBackgroundAssetsVersion();
  // Pre-resolve ONLY the bundled artwork this preview needs
  // (2026-12-26): editor open used to resolve the entire ambient
  // catalog (every location, both orientations, stills) plus
  // every variant of every take's plate, then rebuild the
  // preview once per URI that landed. Now: plates of takes in
  // the current cut only, the single aspect+animate variant the
  // request builder will send, one batched version bump for the
  // set (backgrounds.ts). Ambient/poster shelves resolve on
  // demand when actually picked (bundledAssetUriSync kick +
  // batched notify; the Mask panel still warms its own shelf).
  // Re-runs when the cut's takes, a needed plate, its animate
  // state, or the aspect changes. A needed plate that still
  // fails to resolve is NAMED in a chip over the preview —
  // never a silent gradient (export stops outright on the same
  // failure).
  const [unresolvedArtworkLabels, setUnresolvedArtworkLabels] = useState<string[]>([]);
  // Which needed-plate set has finished resolving (success or
  // named failure). The mask-freeze release below waits for it,
  // so mask-ready + artwork landing swap in ONE rebuild instead
  // of matte-first-gradient-then-artwork.
  const [artworkSettledKey, setArtworkSettledKey] = useState('');
  const previewTakeIds = useMemo(
    () => [...new Set((previewEdl?.segments ?? []).map((seg) => seg.takeId))],
    [previewEdl],
  );
  // A forced-mask cut on a plate-less take renders the default
  // poster — that plate is needed too, though no take names it.
  const needsDefaultMaskPoster = useMemo(
    () =>
      (previewEdl?.segments ?? []).some(
        (seg) =>
          seg.maskEnabled === true &&
          !resolveTakeEffects(takes.find((t) => t.id === seg.takeId)).background,
      ),
    [previewEdl, takes],
  );
  const catalogBackgroundKey = useMemo(
    () =>
      [
        studio.framing.aspect,
        needsDefaultMaskPoster ? DEFAULT_MASK_POSTER.posterId : '',
        ...previewTakeIds.map((id) => {
          const bg = takes.find((t) => t.id === id)?.background;
          return `${id}:${bg?.posterId ?? bg?.locationId ?? ''}:${bg?.poster?.animate === false ? 'still' : 'anim'}`;
        }),
      ].join('|'),
    [studio.framing.aspect, needsDefaultMaskPoster, previewTakeIds, takes],
  );
  useEffect(() => {
    let alive = true;
    void prepareBundledBackgroundAssetsForTakes(takes, {
      aspect: studio.framing.aspect,
      takeIds: previewTakeIds,
      ...(needsDefaultMaskPoster ? { catalogIds: [DEFAULT_MASK_POSTER.posterId] } : {}),
    }).then((labels) => {
      if (!alive) return;
      setArtworkSettledKey(catalogBackgroundKey);
      setUnresolvedArtworkLabels((prev) =>
        prev.join('|') === labels.join('|') ? prev : labels,
      );
    });
    return () => {
      alive = false;
    };
    // catalogBackgroundKey is the needed plates' identity (cut
    // takes + plate + animate + aspect); takes/previewTakeIds
    // only supply the ids it already encodes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalogBackgroundKey]);

  // Composition framing, showGuides stripped (2026-12-28):
  // guides are a preview overlay only (FramingGuides below,
  // never in the request — the builder reads aspect/person/
  // backgroundFit only), but depending on the whole framing
  // object meant toggling guides rebuilt the request, whose
  // new identity rebuilt the native preview. Memoised on the
  // composition fields only, with showGuides pinned to satisfy
  // the type; the guides toggle now re-renders the overlay
  // and nothing else.
  const {
    aspect: framingAspect,
    personScale: framingPersonScale,
    personOffsetX: framingPersonOffsetX,
    personOffsetY: framingPersonOffsetY,
    backgroundFit: framingBackgroundFit,
  } = studio.framing;
  const compositionFraming = useMemo(
    () => ({
      aspect: framingAspect,
      personScale: framingPersonScale,
      personOffsetX: framingPersonOffsetX,
      personOffsetY: framingPersonOffsetY,
      backgroundFit: framingBackgroundFit,
      showGuides: true,
    }),
    [
      framingAspect,
      framingPersonScale,
      framingPersonOffsetX,
      framingPersonOffsetY,
      framingBackgroundFit,
    ],
  );

  // Non-throwing build (robustness audit): a segment referencing a
  // deleted/evicted take yields a null request + the missing ids,
  // surfaced in the placeholder below — never a render throw, and
  // never a pruned cut that would desync from the master song.
  const previewBuildRaw = useMemo(() => {
    // Intentional invalidation dep (see above): rebuild when the
    // bundled background artwork finishes resolving.
    void bundledBackgroundAssetsVersion;
    if (!previewEdl || previewEdl.segments.length === 0)
      return { request: null, missingTakeIds: [] as string[] };
    const baseEdl = edlWithTakeCanvas(previewEdl, takes);
    const built = tryEdlToCompositeRequest(baseEdl, takeUriById, {
      // Transition parity (Jaizon, 2026-12-25: transitions render
      // in export, not preview): transition instructions are NOT
      // a caller option — the shared builder derives every clip's
      // transitionIn* fields from segment.transitionIn for both
      // screens. The one request field Export set that this build
      // omitted was frameRate (60 for High/TikTok); NativePreview
      // floors preview at 60 anyway, but pass it explicitly so
      // the editor request itself matches the export request and
      // no downstream floor is load-bearing. Remaining deltas are
      // deliberate: watermark/lyrics ride overlays here (burned
      // in on Export), canvas is capped inside NativePreview.
      frameRate: 60,
      look: resolvedLook,
      normalizeVolume: studio.autoVolume,
      audioUri: songUri,
      // Person-masking backgrounds ride the composition like the
      // look — preview and export requests carry them identically.
      // Project framing (person scale/offset, background fit) rides
      // the same per-clip payload.
      framing: compositionFraming,
      takePersonTransform: (takeId) => takes.find((t) => t.id === takeId)?.personTransform,
      // The per-cut mask override forwards with the take id, so
      // a forced cut wakes the dormant stack over the default
      // poster and a suppressed cut renders the original room —
      // Export forwards it identically through the same builder.
      takeBackground: (takeId, maskEnabled, cutMask) =>
        backgroundRequestForTake(takes.find((t) => t.id === takeId), compositionFraming, {
          takes,
          maskEnabled,
          maskEffect: cutMask?.maskEffect,
          outlineOnly: cutMask?.outlineOnly,
          backgroundOpacity: cutMask?.backgroundOpacity,
          cloneTakeId: cutMask?.cloneTakeId,
        }),
      // Keyframe tracks: same option Export passes, one builder.
      keyframes: studio.keyframes,
    });
    if (!built.request) return built;
    // Aspect (Frame tab): exact export canvas per aspect (9:16
    // keeps the take canvas). Same shape Export renders.
    const canvas = renderCanvasForAspect(compositionFraming.aspect, baseEdl.canvas);
    return {
      ...built,
      // Beat-pulse phase per clip (assumed grid, cut-anchored) —
      // the Export screen stamps its request identically.
      request: withPerTakeLooks(
        withBeatPulseTiming(
          { ...built.request, canvasWidth: canvas.width, canvasHeight: canvas.height },
          { fps: baseEdl.fps },
        ),
        takes,
      ),
    };
  }, [
    previewEdl,
    takeUriById,
    takes,
    resolvedLook,
    studio.autoVolume,
    compositionFraming,
    songUri,
    bundledBackgroundAssetsVersion,
    studio.keyframes,
  ]);
  // Content-equal request reuse (2026-12-30 perf): the build above
  // re-runs whenever a dep identity moves (takes array, look object,
  // artwork version…), even when the request it produces is byte-
  // identical — and a fresh request identity is what rebuilds the
  // native preview. Compare the new request's stable stringify
  // against the previous build's and reuse the previous OBJECT when
  // equal, so identity (previewKeyFor) only moves on a real change.
  // The retry nonce still forces a rebuild: it rides the preview
  // key beside the request id, not inside the request. Render-phase
  // adjustment, same pattern as displayedPreview below; the
  // stringify runs once per rebuild, never per tick.
  type PreviewBuild = {
    request: NonNullable<(typeof previewBuildRaw)['request']> | null;
    missingTakeIds: string[];
  };
  const [stablePreviewBuild, setStablePreviewBuild] = useState<{
    raw: typeof previewBuildRaw;
    key: string;
    build: PreviewBuild;
  } | null>(null);
  let previewBuild: PreviewBuild = previewBuildRaw;
  if (!stablePreviewBuild || stablePreviewBuild.raw !== previewBuildRaw) {
    const key = previewBuildRaw.request
      ? stableStringify(previewBuildRaw.request)
      : '';
    const build =
      stablePreviewBuild &&
      key !== '' &&
      stablePreviewBuild.key === key &&
      stablePreviewBuild.build.request
        ? {
            request: stablePreviewBuild.build.request,
            missingTakeIds: previewBuildRaw.missingTakeIds,
          }
        : previewBuildRaw;
    setStablePreviewBuild({ raw: previewBuildRaw, key, build });
    previewBuild = build;
  } else {
    previewBuild = stablePreviewBuild.build;
  }
  // Animate-switch morph (preview ONLY) is subscribed in the
  // PosterMorphPreview leaf below — never here: its amount ticks
  // at rAF rate and must not re-render the whole editor. Morph
  // frames ride the live native channel, never the request, so
  // they never rebuild the composition; export never sees them.
  const previewRequest = previewBuild.request;
  const previewMissingTake = previewBuild.missingTakeIds.length > 0;

  // ---- Mask prep: single owner, freeze, rebuild once ----------
  // Person masks this cut reads — backgrounds AND masked
  // transitions (continuity/person-only/occlusion/background-cut)
  // on background-less clips (masking critic P1-1: those were
  // never prepared, so preview+export rendered live Vision
  // forever). Export gates on the same set.
  //
  // Enabling a mask used to fire three preview rebuilds: the
  // background patch itself, the bundled-artwork URI landing,
  // and each take's mask flipping ready (per-take ready bits in
  // the preview key) — on top of prep being re-triggered from
  // the store, the Mask panel, and this screen. This block is
  // now the editor's single prep owner:
  //  - it triggers prep ONCE per required set (id+uri identity;
  //    selection changes no longer re-trigger, and the store /
  //    panel triggers dedupe onto the same queued job inside
  //    personMasks — one job per take, whoever asked first);
  //  - while any required mask is unsettled the preview PAUSES
  //    and FREEZES on the last settled composition (edits made
  //    during prep coalesce instead of rebuilding); with no
  //    prior composition (editor open) the interim live-matte
  //    preview shows, paused, under the preparing chip;
  //  - when the whole required set settles (ready, or
  //    failed/cancelled/deferred — never freeze forever), the
  //    latest request swaps in with ONE rebuild (mask epoch in
  //    the key) and playback resumes if it was playing.
  const requiredMaskTakeIds = useMemo(
    () => (previewRequest ? maskRequiredTakeIds(previewRequest.clips) : []),
    [previewRequest],
  );
  // Only takes that exist can prepare; a dangling clone id must
  // not freeze the preview waiting on a job that never runs.
  const presentRequiredMaskTakeIds = useMemo(
    () => requiredMaskTakeIds.filter((id) => takes.some((t) => t.id === id)),
    [requiredMaskTakeIds, takes],
  );
  const requiredMaskKey = presentRequiredMaskTakeIds
    .map((id) => `${id}@${takes.find((t) => t.id === id)?.uri ?? ''}`)
    .join('|');
  const maskPrepOwnerRef = useRef('');
  useEffect(() => {
    if (!requiredMaskKey) {
      maskPrepOwnerRef.current = '';
      return;
    }
    if (maskPrepOwnerRef.current === requiredMaskKey) return;
    maskPrepOwnerRef.current = requiredMaskKey;
    preparePersonMasksForTakeIds(
      takes,
      presentRequiredMaskTakeIds,
      selected?.takeId ?? null,
    );
    // requiredMaskKey is the required set's identity (ids +
    // uris); takes/selected only resolve uris and the visible
    // take's queue priority at trigger time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requiredMaskKey]);
  // Aggregate settled snapshot (no progress, no per-take bits):
  // progress ticks never re-render the editor (the chip owns
  // those), and individual ready flips do not rebuild — only
  // the whole set settling does, once, via the epoch below.
  const maskSettledSnapshot = () =>
    presentRequiredMaskTakeIds.every((id) => {
      const status = getPersonMaskState(id).status;
      return status !== 'idle' && status !== 'preparing';
    });
  const maskSettled = useSyncExternalStore(
    subscribePersonMaskStates,
    maskSettledSnapshot,
    maskSettledSnapshot,
  );
  const maskPrepPending = presentRequiredMaskTakeIds.length > 0 && !maskSettled;
  // Mask epoch: +1 exactly when a required set goes unsettled ->
  // settled, so the interim/frozen preview rebuilds onto the
  // precomputed matte once (same cache export gates on) instead
  // of waiting for an unrelated edit. Render-phase adjustment,
  // same pattern as lastTabLayout above.
  const [maskEpochState, setMaskEpochState] = useState({
    key: '',
    settled: true,
    epoch: 0,
  });
  if (maskEpochState.key !== requiredMaskKey || maskEpochState.settled !== maskSettled) {
    setMaskEpochState((prev) => ({
      key: requiredMaskKey,
      settled: maskSettled,
      epoch:
        prev.epoch +
        (!prev.settled && maskSettled && prev.key === requiredMaskKey ? 1 : 0),
    }));
  }
  const maskEpoch = maskEpochState.epoch;
  // The composition actually on screen. While prep is pending
  // and a previous composition exists, it stays frozen (same
  // request object + key, so NativePreview does not rebuild);
  // the latest request swaps in once, when the set settles.
  type DisplayedPreview = {
    request: NonNullable<typeof previewRequest>;
    nonce: number;
    epoch: number;
    key: string;
  };
  const [displayedPreview, setDisplayedPreview] = useState<DisplayedPreview | null>(null);
  const artworkPending = artworkSettledKey !== catalogBackgroundKey;
  const displayedStale =
    displayedPreview !== null &&
    previewRequest !== null &&
    (displayedPreview.request !== previewRequest ||
      displayedPreview.nonce !== previewNonce ||
      displayedPreview.epoch !== maskEpoch);
  const freezePreview =
    displayedStale &&
    (maskPrepPending ||
      // Mask just settled (epoch moved past the displayed
      // composition) but its plate artwork is still resolving:
      // hold the freeze for that one swap. Artwork-only changes
      // (aspect/animate flips, epoch already current) do not
      // freeze — they keep their live morph/gradient bridge.
      (artworkPending && displayedPreview.epoch !== maskEpoch));
  if (!previewRequest) {
    if (displayedPreview) setDisplayedPreview(null);
  } else if (
    !freezePreview &&
    (displayedPreview?.request !== previewRequest ||
      displayedPreview.nonce !== previewNonce ||
      displayedPreview.epoch !== maskEpoch)
  ) {
    setDisplayedPreview({
      request: previewRequest,
      nonce: previewNonce,
      epoch: maskEpoch,
      key: previewKeyFor(previewRequest, previewNonce, maskEpoch),
    });
  }
  const shownPreview = freezePreview
    ? displayedPreview
    : previewRequest
      ? displayedPreview?.request === previewRequest
        ? displayedPreview
        : null
      : null;
  // Pause during prep without touching the user's play intent:
  // underlying `paused` is theirs (transport toggles during prep
  // queue the intent), effective paused is what the preview and
  // transport show, and playback resumes on settle if it was on.
  const effectivePaused = paused || maskPrepPending;
  const handleProgress = useCallback(
    (pos: number, playing: boolean) => {
      // While the user scrubs the ruler, their finger owns the displayed
      // position — engine progress events must not overwrite it.
      if (!scrubbingRef.current) setPositionSeconds(pos);
      // Only a real play/pause flip may re-render the screen; the
      // 4Hz progress tick itself must not (perf audit P0).
      if (isPlayingRef.current !== playing) {
        isPlayingRef.current = playing;
        setIsPlaying(playing);
      }
    },
    [setPositionSeconds],
  );
  const handleStatus = useCallback((status: PreviewStatus) => {
    setPreviewStatus(status);
    if (status === 'ended') {
      setPaused(true);
      isPlayingRef.current = false;
      setIsPlaying(false);
    }
  }, []);

  const togglePlay = useCallback(() => {
    if (!previewRequest) return;
    if (paused && previewStatus === 'ended') previewRef.current?.seek(0);
    setPaused((p) => !p);
  }, [previewRequest, paused, previewStatus]);

  /** Ruler scrub: the finger owns the playhead — display updates are
   *  immediate, preview seeks are throttled (~120ms) during the drag
   *  and land exactly on release. */
  const handleScrub = useCallback(
    (seconds: number, phase: 'move' | 'end') => {
    const clamped = Math.max(0, Math.min(seconds, totalSeconds));
    if (phase === 'move') {
      if (!scrubbingRef.current) {
        scrubbingRef.current = true;
        setScrubbing(true);
      }
      setPositionSeconds(clamped);
      const now = Date.now();
      if (now - lastScrubSeekAtRef.current >= SCRUB_SEEK_INTERVAL_MS) {
        lastScrubSeekAtRef.current = now;
        previewRef.current?.seek(clamped);
      }
    } else {
        previewRef.current?.seek(clamped);
        setPositionSeconds(clamped);
        scrubbingRef.current = false;
        setScrubbing(false);
      }
    },
    [totalSeconds, setPositionSeconds],
  );

  // LyricsPanel callbacks: stable so the memoized panel only
  // re-renders when the current lyric line changes.
  const handleLyricsSeek = useCallback(
    (seconds: number) => {
      previewRef.current?.seek(seconds);
      setPositionSeconds(seconds);
    },
    [setPositionSeconds],
  );
  const handleLyricsPlay = useCallback(() => setPaused(false), []);
  const handleLyricsPause = useCallback(() => setPaused(true), []);

  // Timeline view data, derived from the EDL at the display boundary.
  // During a trim drag the strip shows the DRAFT (so the user sees the
  // trim result live); the preview keeps playing the committed EDL.
  const displayEdl = draftEdl ?? edl;
  const stripClips: TimelineStripClip[] = useMemo(
    () =>
      displayEdl
        ? displayEdl.segments.map((seg) => {
            const take = takes.find((t) => t.id === seg.takeId);
            return {
              id: seg.id,
              label: `Take ${takeIndexById.get(seg.takeId) ?? ''}`,
              // TIMELINE length — a slowed cut is wider on the strip
              // (the strip maps filmstrip frames through `speed`).
              lengthSeconds: framesToSeconds(segmentTimelineDurationFrames(seg), displayEdl.fps),
              speed: segmentSpeed(seg),
              transitionIn: (() => {
                const t = sanitizeTransitionIn(seg.transitionIn);
                if (!t) return undefined;
                const resolved = resolvedTransitionKind(t, `${seg.id}:${seg.takeId}`);
                if (resolved === 'none') return undefined;
                const def = getTransition(resolved);
                return {
                  kind: resolved,
                  durationSeconds: framesToSeconds(
                    Math.min(def.maxDurationFrames, Math.max(def.minDurationFrames, t.durationFrames)),
                    displayEdl.fps,
                  ),
                  ...(t.auto ? { auto: true } : {}),
                };
              })(),
              sourceUri: take?.uri,
              sourceStartSeconds: framesToSeconds(seg.sourceStartFrame, displayEdl.fps),
            };
          })
        : [],
    [displayEdl, takes, takeIndexById],
  );

  // Media-dominant preview (dark redesign, refs 05–07): 9:16 and
  // the hero of the screen. The shuffle landing keeps it a touch
  // shorter than before so the timeline strip + Reshuffle pill
  // below it stay in view (QA-B2/B7); Edit is unchanged.
  // Width follows the 9:16 height, capped by the screen width.
  // Tab body height, shared by the panel below and the preview
  // reserve here so the two can never disagree.
  const editorLayout = computeEditorLayout(winW, winH, insets.top, insets.bottom);
  const tabPanelHeight = editorLayout.panelHeight;
  const previewMaxHeight =
    mode === 'edit'
      ? editorLayout.previewMaxHeight
      : mode === 'shuffle'
        ? Math.round(
            Math.min(
              520,
              Math.max(
                240,
                winH -
                  insets.top -
                  53 -
                  52 -
                  4 -
                  52 -
                  12 -
                  164 -
                  (124 + Math.max(insets.bottom, spacing.md)) -
                  (canShuffle ? 0 : 34),
              ),
            ),
          )
        : Math.round(Math.min(520, Math.max(400, winH * 0.55)));
  // Frame follows the project aspect (Frame tab), fit in the box.
  const { width: previewWidth, height: previewHeight } = previewSizeForAspect(
    studio.framing.aspect,
    winW - spacing.lg * 2,
    previewMaxHeight,
  );
  // Motion-2: the frame carries pulse + look-fade. Its size is the
  // explicit previewWidth/Height above (tab-open reserve included)
  // — no animated shrink factor on top of it.
  const previewFrameStyle = useAnimatedStyle(
    () => ({
      opacity: lookFade.value,
      transform: [{ scale: previewPulse.value }],
    }),
    [],
  );

  const frequencyCaption =
    studio.shuffleFrequency === 'chill'
      ? 'Longer clips — changes about every 4 seconds.'
      : studio.shuffleFrequency === 'normal'
        ? 'Changes about every 2 seconds.'
        : studio.shuffleFrequency === 'fast'
          ? 'Changes about every second.'
          : 'A new clip almost every beat.';
  // Honest pace expectation: at Normal/Chill spacing most hits
  // pass between cuts by design — cuts land ON hits, spaced by
  // the pace, they do not chase every hit.
  const cutOnCaption =
    studio.cutOn === 'kick'
      ? 'Cuts land on kick hits at that pace — most kicks pass between cuts.'
      : studio.cutOn === 'snare'
        ? 'Cuts land on snare hits at that pace — most snares pass between cuts.'
        : studio.cutOn === 'both'
          ? 'Cuts land on kick/snare hits at that pace — most hits pass between cuts.'
          : 'Cuts land on the beat at that pace.';
  /** One caption defining both controls (pace + cut-on). */
  const shuffleCaption = `${frequencyCaption} ${cutOnCaption} Applies to the next shuffle.`;
  // Auto highlight derives from placements + stamps, not just
  // session state: a reopened project (or placements dropped
  // at hydration, stamps remaining) highlights what is
  // actually on the cut. A chip-tap selection stays while that
  // preset is still placed/stamped.
  const effectiveAppliedAutoPresetId = (() => {
    const placements = edl?.autoPlacements ?? [];
    const stampIds = edl ? autoStampPresetIds(edl.segments) : [];
    if (
      appliedAutoPresetId &&
      (placements.some((pl) => pl.presetId === appliedAutoPresetId) ||
        stampIds.includes(appliedAutoPresetId))
    ) {
      return appliedAutoPresetId;
    }
    return (
      placements[placements.length - 1]?.presetId ??
      stampIds[stampIds.length - 1] ??
      null
    );
  })();
  const headerSubtitle = hasCut
    ? `${edl!.segments.length} cut${edl!.segments.length === 1 ? '' : 's'} · ${formatTime(totalSeconds)}`
    : track
      ? track.name
      : 'No song loaded';
  const takesSubtitle =
    takes.length === 0
      ? headerSubtitle
      : `${takes.length} take${takes.length === 1 ? '' : 's'}${track ? ` · ${track.name}` : ''}`;

  // Header overflow menu — project rename lives here on every face
  // (QA P1-4: no accordion below the Edit panel).
  const openHeaderMenu = () => {
    if (!activeProject) return;
    hapticSelection();
    Alert.alert(activeProject.name, undefined, [
      {
        text: 'Rename project',
        onPress: () =>
          Alert.prompt(
            'Rename project',
            undefined,
            (name) => studio.renameProject(activeProject.id, name ?? ''),
            'plain-text',
            activeProject.name,
          ),
      },
      { text: 'Cancel', style: 'cancel' },
    ]);
  };
  const headerMenuButton = (
    <Pressable
      onPress={openHeaderMenu}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel="Project options"
      style={styles.historyButton}>
      <Ionicons name="ellipsis-horizontal" size={21} color={WHITE} />
    </Pressable>
  );
  // Takes | Shuffle | Edit face switch on the two landings. Edit's
  // own header keeps its back chevron to Shuffle (one tap to Takes
  // from there), so undo/redo/export keep their room.
  const modeSegmented = (
    <View style={styles.modeSegmentedWrap}>
      <SegmentedControl<'takes' | 'shuffle' | 'edit'>
        options={[
          { value: 'takes', label: 'Takes' },
          { value: 'shuffle', label: 'Shuffle' },
          { value: 'edit', label: 'Edit' },
        ]}
        value={mode}
        onChange={goMode}
        accessibilityLabel="Editor view"
      />
    </View>
  );

  // Person drag/pinch — only while the Frame tab is open, so the
  // preview never steals scroll/play touches otherwise. Draft +
  // marker during the gesture; one store commit (one preview
  // rebuild) on release.
  const frameOpen = mode === 'edit' && openSection === 'frame';
  const framingRef = useRef(studio.framing);
  const previewSizeRef = useRef({ width: previewWidth, height: previewHeight });
  const framingDraftRef = useRef<typeof framingDraft>(null);
  const gestureStartRef = useRef({ scale: 1, offsetX: 0, offsetY: 0 });
  const setFramingRef = useRef(studio.setFraming);
  useEffect(() => {
    framingRef.current = studio.framing;
    previewSizeRef.current = { width: previewWidth, height: previewHeight };
    setFramingRef.current = studio.setFraming;
  });
  /* eslint-disable react-hooks/refs */
  const personGesture = useMemo(() => {
    const begin = () => {
      const f = framingRef.current;
      gestureStartRef.current = {
        scale: f.personScale,
        offsetX: f.personOffsetX,
        offsetY: f.personOffsetY,
      };
    };
    const updateDraft = (patch: NonNullable<typeof framingDraft>) => {
      framingDraftRef.current = { ...framingDraftRef.current, ...patch };
      setFramingDraft(framingDraftRef.current);
    };
    const commit = () => {
      if (framingDraftRef.current) setFramingRef.current(framingDraftRef.current);
      framingDraftRef.current = null;
      setFramingDraft(null);
    };
    const pan = Gesture.Pan()
      .enabled(frameOpen)
      .runOnJS(true)
      .minDistance(6)
      .onBegin(begin)
      .onUpdate((event) => {
        const { width, height } = previewSizeRef.current;
        const start = gestureStartRef.current;
        updateDraft({
          personOffsetX: start.offsetX + event.translationX / Math.max(1, width),
          personOffsetY: start.offsetY + event.translationY / Math.max(1, height),
        });
      })
      .onEnd(commit)
      .onFinalize(commit);
    const pinch = Gesture.Pinch()
      .enabled(frameOpen)
      .runOnJS(true)
      .onBegin(begin)
      .onUpdate((event) =>
        updateDraft({ personScale: gestureStartRef.current.scale * event.scale }),
      )
      .onEnd(commit)
      .onFinalize(commit);
    return Gesture.Simultaneous(pan, pinch);
  }, [frameOpen]);
  /* eslint-enable react-hooks/refs */

  // Mask-tab compare: active only while Mask is open AND the cut
  // actually carries a background somewhere — closing the tab (or
  // removing the last background) sends 'off' live, so compare can
  // never linger over the shuffle landing or into export.
  const maskOpen = mode === 'edit' && openSection === 'mask';
  const compareEnabled = maskOpen && (previewRequest?.clips.some((c) => c.background) ?? false);
  const effectiveCompare = useMemo(
    () => (compareEnabled ? effectivePreviewCompare(compareChip, holdingOriginal) : PREVIEW_COMPARE_OFF),
    [compareEnabled, compareChip, holdingOriginal],
  );
  const compareChipRef = useRef(compareChip);
  useEffect(() => {
    compareChipRef.current = compareChip;
  }, [compareChip]);
  // Gesture-local flags live in refs: mutated from gesture callbacks
  // after render, so plain closure variables trip react-hooks/immutability.
  const splitDragRef = useRef(false);
  const centreSnappedRef = useRef(false);
  // Press-hold = original, release = back to the chip; in Split
  // mode the same touch drags the divider instead. One pan with
  // minDistance 0 so the hold engages on touch-down, not after a
  // long-press delay; finalize always clears the hold (scroll
  // takeover included). Enabled only in Mask, so the preview
  // never steals touches elsewhere.
  /* eslint-disable react-hooks/refs */
  const compareGesture = useMemo(() => {
    const setSplitFromX = (x: number) => {
      const splitX = clampSplitX(x / Math.max(1, previewSizeRef.current.width));
      // Centre detent: one snap haptic as the divider crosses 50%.
      const nearCentre = Math.abs(splitX - 0.5) < 0.01;
      if (nearCentre && !centreSnappedRef.current) hapticSnap();
      centreSnappedRef.current = nearCentre;
      setCompareChip((chip) => (chip.splitX === splitX ? chip : { ...chip, splitX }));
    };
    return Gesture.Pan()
      .enabled(compareEnabled)
      .runOnJS(true)
      .minDistance(0)
      .onBegin((event) => {
        splitDragRef.current = compareChipRef.current.mode === 'split';
        centreSnappedRef.current = false;
        if (splitDragRef.current) {
          setSplitFromX(event.x);
        } else {
          // Tick on engage only when the picture actually flips
          // (Original already latched = no change, no haptic).
          if (compareChipRef.current.mode !== 'original') hapticTick();
          setHoldingOriginal(true);
        }
      })
      .onUpdate((event) => {
        if (splitDragRef.current) setSplitFromX(event.x);
      })
      .onFinalize(() => {
        splitDragRef.current = false;
        setHoldingOriginal(false);
      });
  }, [compareEnabled]);
  const previewGesture = useMemo(
    () => Gesture.Simultaneous(personGesture, compareGesture),
    [personGesture, compareGesture],
  );
  /* eslint-enable react-hooks/refs */

  // The preview frame + transport, shared verbatim by the shuffle
  // landing and Edit mode — one NativePreview wiring, so both faces
  // of this screen play the identical composition.
  const previewAndTransport = (
    <>
    {/* Preview — the native composition, exactly as it exports. */}
    <View style={[styles.previewArea, { height: previewHeight }]}>
      <GestureDetector gesture={previewGesture}>
      <Animated.View
        style={[styles.previewFrame, { width: previewWidth, height: previewHeight }, previewFrameStyle]}>
        {shownPreview ? (
          <>
            {/* Leaf: poster-morph rAF ticks re-render only this
                wrapper + NativePreview, never the whole editor.
                shownPreview is the frozen composition while mask
                prep is pending (see mask owner above). */}
            <PosterMorphPreview
              ref={previewRef}
              request={shownPreview.request}
              requestKey={shownPreview.key}
              paused={effectivePaused}
              compare={effectiveCompare}
              onProgress={handleProgress}
              onStatus={handleStatus}
              style={StyleSheet.absoluteFill}
            />
            {/* Watermark/lyrics stamp the CUT, not a raw take preview. */}
            <WatermarkOverlay enabled={watermarkOn && mode !== 'takes'} width={previewWidth} height={previewHeight} />
            <MaskPreparingChip takeIds={presentRequiredMaskTakeIds} />
            {frameOpen ? <FramingGuides framing={studio.framing} draft={framingDraft} /> : null}
            {effectiveCompare.mode === 'split' ? (
              <View
                style={[styles.compareDivider, { left: effectiveCompare.splitX * previewWidth - 1 }]}
                pointerEvents="none">
                <View style={styles.compareHandle}>
                  <Ionicons name="chevron-back" size={12} color={WHITE} />
                  <Ionicons name="chevron-forward" size={12} color={WHITE} />
                </View>
              </View>
            ) : null}
            {effectiveCompare.mode === 'original' || effectiveCompare.mode === 'matte' ? (
              <View style={styles.compareLabel} pointerEvents="none">
                <Text style={styles.compareLabelText}>
                  {effectiveCompare.mode === 'original' ? 'Original' : 'Matte'}
                </Text>
              </View>
            ) : null}
            <LiveLyricsOverlay positionStore={positionStore} lyrics={mode === 'takes' ? null : lyricsPayload} width={previewWidth} height={previewHeight} />
            {previewStatus === 'loading' ? (
              <View style={styles.previewOverlay} pointerEvents="none">
                <ActivityIndicator color={WHITE} />
                <Text style={styles.previewOverlayText}>
                  {mode === 'takes' ? 'Preparing preview…' : 'Updating preview…'}
                </Text>
              </View>
            ) : mode === 'takes' && paused && !maskPrepPending ? (
              // Ref 05: centred material play button over the take.
              <Pressable
                style={styles.previewOverlay}
                onPress={togglePlay}
                accessibilityRole="button"
                accessibilityLabel="Play this take against the song">
                <View style={styles.takesPlayButton}>
                  <Ionicons name="play" size={30} color={WHITE} style={styles.takesPlayIcon} />
                </View>
              </Pressable>
            ) : null}
            {previewStatus === 'error' ? (
              <View style={styles.previewOverlay}>
                <Text style={styles.previewOverlayText}>The preview could not be prepared.</Text>
                <Pressable
                  style={styles.retryButton}
                  onPress={() => setPreviewNonce((n) => n + 1)}
                  accessibilityRole="button"
                  accessibilityLabel="Try preparing the preview again">
                  <Text style={styles.retryButtonText}>Try again</Text>
                </Pressable>
              </View>
            ) : null}
            {unresolvedArtworkLabels.length > 0 ? (
              <View style={styles.artworkErrorChip} pointerEvents="none">
                <Text style={styles.maskPreparingText}>
                  {`Background artwork couldn't load (${unresolvedArtworkLabels.join(', ')}) — preview shows a gradient; export will stop. Pick a different background.`}
                </Text>
              </View>
            ) : null}
          </>
        ) : (
          <View style={styles.previewPlaceholder}>
            <Ionicons name="film-outline" size={34} color={GRAY} />
            <Text style={styles.previewPlaceholderText}>
              {previewMissingTake
                ? 'A take in this cut is missing — re-shuffle to rebuild it'
                : mode === 'takes'
                  ? 'Preview unavailable for this take'
                  : 'No cut yet'}
            </Text>
          </View>
        )}
      </Animated.View>
      </GestureDetector>
    </View>

    {/* Transport — display only; the engine owns playback. */}
    <TransportBar
      positionStore={positionStore}
      totalSeconds={previewTotalSeconds}
      paused={effectivePaused}
      disabled={!shownPreview}
      onToggle={togglePlay}
    />
    </>
  );

  // Per-cut mask controls — shared by the selected-cut panel
  // (timeline) and the Mask tab's "This cut" section. Stateless
  // element: handlers live here in the editor,
  // so rendering it in both places stays in sync.
  const cutMaskControls = selected ? (
    <View style={styles.cutMaskBlock}>
      <View style={styles.cutMaskRow}>
        <View style={styles.cutMaskText}>
          <Text style={styles.cutMaskLabel}>Mask this cut</Text>
          <Text style={styles.caption}>
            {selectedMasked
              ? 'Masked — swap to the original any time, timing stays.'
              : 'Original room — swap to masked, timing stays.'}
          </Text>
        </View>
        <Switch
          value={selectedMasked}
          onValueChange={handleToggleCutMask}
          trackColor={WATERMARK_TRACK_COLOR}
          thumbColor={WHITE}
          accessibilityLabel="Mask this cut"
        />
      </View>
      <View style={styles.lookScopeRow}>
        <Pressable
          style={styles.lookScopeButton}
          onPress={handleMaskPair}
          disabled={selected.durationFrames < MIN_CUT_FRAMES * 2}
          accessibilityRole="button"
          accessibilityState={{ disabled: selected.durationFrames < MIN_CUT_FRAMES * 2 }}
          accessibilityLabel="Split this cut into original then masked halves">
          <Text style={styles.lookScopeText}>Original → masked pair</Text>
        </Pressable>
      </View>
    </View>
  ) : null;

  // Take chips for the selected cut — shared verbatim by the
  // shuffle landing (tap a cut, then a chip to switch its take,
  // QA-B2/UX-04) and Edit mode's selected-cut panel. One handler
  // (handleSwitchTake), one sync anchor, both faces.
  const takeChipRow =
    selected && edl ? (
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipScroll}>
        <View style={styles.chipRow}>
          {takes.map((take) => {
            const isCurrent = selected.takeId === take.id;
            const disabled = !isCurrent && switchWouldEmpty(selected, take);
            const thumb = getCachedThumbnail(take.uri, CHIP_THUMB_SECONDS);
            return (
              <Pressable
                key={take.id}
                disabled={isCurrent || disabled}
                onPress={() => handleSwitchTake(selected, take)}
                accessibilityRole="button"
                accessibilityState={{ selected: isCurrent, disabled: isCurrent || disabled }}
                accessibilityLabel={
                  disabled
                    ? `Take ${takeIndexById.get(take.id)}, too short for this cut`
                    : `Use take ${takeIndexById.get(take.id)} for this cut`
                }
                style={[
                  styles.takeChip,
                  isCurrent && styles.takeChipCurrent,
                  disabled && styles.takeChipDisabled,
                ]}>
                {thumb ? (
                  <Image source={thumb} style={styles.takeChipThumb} contentFit="cover" />
                ) : (
                  <View style={[styles.takeChipThumb, styles.takeChipThumbPlaceholder]} />
                )}
                <Text style={styles.takeChipText}>Take {takeIndexById.get(take.id)}</Text>
                {isCurrent ? <Ionicons name="checkmark" size={14} color={TEAL} /> : null}
              </Pressable>
            );
          })}
        </View>
      </ScrollView>
    ) : null;

  // ---- Takes face (ref 05, QA P1-1) ---------------------------------
  // Preview the selected take against the song (uncommitted
  // single-take composition above), horizontal take strip to switch
  // the preview, one Shuffle primary that deals the cut and lands
  // on the Shuffle face. Single take: the primary is the
  // passthrough ("Use this take") — it can't shuffle, it IS the cut.
  if (mode === 'takes') {
    return (
      <View style={styles.root}>
        <View style={[styles.header, { paddingTop: insets.top + 4 }]}>
          <View style={styles.headerRow}>
            <Pressable
              onPress={() => router.back()}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="Back to Record"
              style={styles.backButton}>
              <Ionicons name="chevron-back" size={26} color={WHITE} />
            </Pressable>
            <View style={styles.headerTitleBlock}>
              <Text style={styles.headerTitle} numberOfLines={1}>
                Takes
              </Text>
              <Text style={styles.headerSubtitle} numberOfLines={1}>
                {takesSubtitle}
              </Text>
            </View>
            {headerMenuButton}
          </View>
        </View>
        {modeSegmented}

        {takes.length === 0 ? (
          <View style={[styles.section, styles.emptyCard]}>
            <Ionicons name="videocam-outline" size={30} color={GRAY} />
            <Text style={styles.emptyTitle}>Record some takes first</Text>
            <Text style={styles.emptyBody}>
              Your takes appear here to preview against the song, then one Shuffle deals them into a cut.
            </Text>
            <Pressable
              style={styles.emptyPrimaryButton}
              onPress={() => router.back()}
              accessibilityRole="button"
              accessibilityLabel="Back to Record">
              <Ionicons name="videocam-outline" size={18} color={colors.onAccent} />
              <Text style={styles.emptyPrimaryButtonText}>Back to Record</Text>
            </Pressable>
          </View>
        ) : (
          <ScrollView
            style={styles.scroll}
            contentContainerStyle={[
              styles.scrollContent,
              { paddingBottom: Math.max(insets.bottom, spacing.md) + spacing.xl },
            ]}
            showsVerticalScrollIndicator={false}>
            {previewAndTransport}

            {/* Take strip: chronological (Take 1 first), selected =
                teal outline. Tap previews that take from the top. */}
            <ScrollView
              ref={takeStripRef}
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.takeStripScroll}
              contentContainerStyle={styles.takeStrip}
              onContentSizeChange={() => {
                // Default selection is the latest take (strip end).
                if (!takeStripScrolledRef.current) {
                  takeStripScrolledRef.current = true;
                  takeStripRef.current?.scrollToEnd({ animated: false });
                }
              }}>
              {[...takes].reverse().map((take) => {
                const isSelected = selectedTake?.id === take.id;
                const thumb = getCachedThumbnail(take.uri, CHIP_THUMB_SECONDS);
                const label = take.displayName?.trim() || `Take ${takeIndexById.get(take.id) ?? ''}`;
                return (
                  <Pressable
                    key={take.id}
                    onPress={() => {
                      if (isSelected) return;
                      hapticSelection();
                      setSelectedTakeId(take.id);
                      setPositionSeconds(0);
                      setPaused(false);
                    }}
                    accessibilityRole="button"
                    accessibilityState={{ selected: isSelected }}
                    accessibilityLabel={`Preview ${label}`}
                    style={[styles.takeStripItem, isSelected && styles.takeChipCurrent]}>
                    <View>
                      {thumb ? (
                        <Image source={thumb} style={styles.takeStripThumb} contentFit="cover" />
                      ) : (
                        <View style={[styles.takeStripThumb, styles.takeChipThumbPlaceholder]} />
                      )}
                      {take.durationSeconds ? (
                        <View style={styles.takeStripBadge}>
                          <Text style={styles.takeStripBadgeText}>
                            {formatTime(take.durationSeconds)}
                          </Text>
                        </View>
                      ) : null}
                    </View>
                    <Text style={styles.takeChipText} numberOfLines={1}>
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>

            <View style={styles.takesActions}>
              <Pressable
                style={styles.takesPrimaryButton}
                onPress={canShuffle ? handleShuffle : handleSingleTakePassthrough}
                accessibilityRole="button"
                accessibilityLabel={
                  canShuffle
                    ? hasCut
                      ? 'Reshuffle for a different arrangement'
                      : 'Shuffle takes into a cut'
                    : 'Use this take as the cut'
                }>
                <Ionicons
                  name={canShuffle ? 'shuffle' : 'checkmark'}
                  size={20}
                  color={colors.onAccent}
                />
                <Text style={styles.takesPrimaryButtonText}>
                  {canShuffle ? (hasCut ? 'Reshuffle' : 'Shuffle') : 'Use this take'}
                </Text>
              </Pressable>
              <Text style={styles.captionCenter}>
                {shuffleNote ??
                  (canShuffle
                    ? 'Tap a take to preview it against the song.'
                    : 'Your single take is the cut — record one more take to shuffle between takes.')}
              </Text>
            </View>
          </ScrollView>
        )}
      </View>
    );
  }

  // ---- Shuffle landing ----------------------------------------------
  // The dealt cut's landing (Record's Next now lands on Takes when
  // no cut exists; with a cut it lands here): the preview of the
  // shuffled cut, its timeline strip (tap a
  // cut to select it, tap a take chip to switch that cut's take —
  // QA-B2/UX-04), a centred Reshuffle pill on black (no panel,
  // QA-B7), Edit / Export below, and the cut-pace control.
  if (mode === 'shuffle') {
    return (
      <View style={styles.root}>
        <View style={[styles.header, { paddingTop: insets.top + 4 }]}>
          <View style={styles.headerRow}>
            <Pressable
              onPress={() => router.back()}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="Back to Record"
              style={styles.backButton}>
              <Ionicons name="chevron-back" size={26} color={WHITE} />
            </Pressable>
            <View style={styles.headerTitleBlock}>
              <Text style={styles.headerTitle} numberOfLines={1}>
                Shuffle
              </Text>
              <Text style={styles.headerSubtitle} numberOfLines={1}>
                {headerSubtitle}
              </Text>
            </View>
            {headerMenuButton}
          </View>
        </View>
        {modeSegmented}

        {takes.length === 0 ? (
          <View style={[styles.section, styles.emptyCard]}>
            <Ionicons name="videocam-outline" size={30} color={GRAY} />
            <Text style={styles.emptyTitle}>Record some takes first</Text>
            <Text style={styles.emptyBody}>
              Your shuffled cut appears here once you have recorded some takes to cut together.
            </Text>
            <Pressable
              style={styles.emptyPrimaryButton}
              onPress={() => router.back()}
              accessibilityRole="button"
              accessibilityLabel="Back to Record">
              <Ionicons name="videocam-outline" size={18} color={colors.onAccent} />
              <Text style={styles.emptyPrimaryButtonText}>Back to Record</Text>
            </Pressable>
          </View>
        ) : (
          <>
          <ScrollView
            style={styles.scroll}
            contentContainerStyle={[styles.scrollContent, { paddingBottom: spacing.xl }]}
            showsVerticalScrollIndicator={false}>
            {previewAndTransport}

            {/* Timeline strip (QA-B2/UX-04) — the same strip, clips
                and handlers as Edit mode: tap a cut to select it
                (playhead jumps to it), then tap a take chip below
                to switch that cut's take. Scrub/trim ride along
                unchanged; shuffle/sync logic untouched. */}
            {hasCut ? (
              <View style={styles.section}>
                <TimelineStrip
                  clips={stripClips}
                  selectedClipId={selectedSegmentId}
                  onSelectClip={handleSelectClip}
                  playbackStore={positionStore}
                  isPlaying={isPlaying}
                  onTrimDrag={handleTrimDrag}
                  onScrub={handleScrub}
                  selectedTransitionClipId={selectedTransitionId}
                  onSelectTransition={handleSelectTransition}
                  onTapTransition={openTransitionInspector}
                  onTransitionDrag={handleTransitionDrag}
                  scrubbing={scrubbing}
                  settleKey={sweepKey}
                />
                {selected && takes.length > 1 ? (
                  <>
                    <Text style={[styles.caption, styles.landingCaption]}>
                      Cut {selectedIndex + 1} · Take {takeIndexById.get(selected.takeId) ?? ''} — tap a
                      take to switch this cut
                    </Text>
                    {takeChipRow}
                  </>
                ) : null}
              </View>
            ) : null}

            {/* Cut pace — same control/state as Edit's Shuffle tab,
                reachable here so the next Reshuffle can be paced
                without leaving the landing. It scrolls with the
                timeline; the primary actions below are pinned. */}
            <View style={styles.cutPace}>
              <SegmentedControl<ShuffleFrequency>
                options={SHUFFLE_FREQUENCY_OPTIONS}
                value={studio.shuffleFrequency}
                onChange={studio.setShuffleFrequency}
                accessibilityLabel="Cut pace — how often the cut changes"
              />
              <SegmentedControl<CutOnMode>
                options={CUT_ON_OPTIONS}
                value={studio.cutOn}
                onChange={handleCutOnChange}
                accessibilityLabel="Cut on — beat, kick, snare, or both drums"
              />
              <Text style={styles.captionCenter}>{shuffleCaption}</Text>
            </View>
          </ScrollView>

          {/* Primary actions pinned below the scroll (populated QA
              P1): Reshuffle and Edit / Export are always above the
              fold, even with a cut selected and its take chips up.
              On black — no #1C1C1E panel on the landing (QA-B7). */}
          <View
            style={[
              styles.shuffleActions,
              { paddingBottom: Math.max(insets.bottom, spacing.md) },
            ]}>
              <Pressable
                style={[styles.reshuffleButton, !canShuffle && styles.reshuffleButtonDisabled]}
                onPress={handleShuffle}
                disabled={!canShuffle}
                accessibilityRole="button"
                accessibilityLabel="Reshuffle for a different arrangement">
                <Ionicons name="shuffle" size={20} color={canShuffle ? colors.onAccent : GRAY} />
                <Text style={[styles.reshuffleButtonText, !canShuffle && styles.reshuffleButtonTextDisabled]}>
                  Reshuffle
                </Text>
              </Pressable>
              {!canShuffle ? (
                <Text style={styles.captionCenter}>
                  Your single take is the cut — record one more take to shuffle between takes.
                </Text>
              ) : shuffleNote ? (
                <Text style={styles.captionCenter}>{shuffleNote}</Text>
              ) : null}
              <View style={styles.bottomRow}>
                <Pressable
                  style={styles.bottomAction}
                  onPress={() => goMode('edit')}
                  accessibilityRole="button"
                  accessibilityLabel="Edit the cut">
                  <Ionicons name="options-outline" size={22} color={WHITE} />
                  <Text style={styles.bottomActionText}>Edit</Text>
                </Pressable>
                <Pressable
                  style={[styles.bottomAction, !hasCut && styles.bottomActionDisabled]}
                  onPress={() => hasCut && router.push('/project/export')}
                  disabled={!hasCut}
                  accessibilityRole="button"
                  accessibilityLabel={hasCut ? 'Continue to Export' : 'Export — make a cut first'}
                  accessibilityState={{ disabled: !hasCut }}>
                  <Ionicons name="share-outline" size={22} color={hasCut ? WHITE : GRAY} />
                  <Text style={[styles.bottomActionText, !hasCut && styles.bottomActionTextDisabled]}>Export</Text>
                </Pressable>
              </View>
          </View>
          </>
        )}
      </View>
    );
  }

  return (
    <View style={styles.root}>
      {/* Edit-mode header (ref 07): back to the shuffle landing,
          centred "Edit" + cut summary, overflow (rename), undo/redo
          and the teal Export share icon. FIXED: outside the scroll. */}
      <View style={[styles.header, { paddingTop: insets.top + 4 }]}>
        <View style={styles.headerRow}>
          <Pressable
            onPress={() => goMode('shuffle')}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Back to your cut"
            style={styles.backButton}>
            <Ionicons name="chevron-back" size={26} color={WHITE} />
          </Pressable>
          <View style={styles.headerTitleBlock}>
            <Text style={styles.headerTitle} numberOfLines={1}>
              Edit
            </Text>
            <Text style={styles.headerSubtitle} numberOfLines={1}>
              {headerSubtitle}
            </Text>
          </View>
          <View style={styles.headerActions}>
            {headerMenuButton}
            <Pressable
              onPress={handleUndo}
              disabled={!canUndo}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Undo"
              accessibilityState={{ disabled: !canUndo }}
              style={[styles.historyButton, !canUndo && styles.historyButtonDisabled]}>
              <Ionicons name="arrow-undo" size={19} color={WHITE} />
            </Pressable>
            <Pressable
              onPress={handleRedo}
              disabled={!canRedo}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Redo"
              accessibilityState={{ disabled: !canRedo }}
              style={[styles.historyButton, !canRedo && styles.historyButtonDisabled]}>
              <Ionicons name="arrow-redo" size={19} color={WHITE} />
            </Pressable>
            <Pressable
              onPress={() => hasCut && router.push('/project/export')}
              disabled={!hasCut}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={hasCut ? 'Export your video' : 'Export — make a cut first'}
              accessibilityState={{ disabled: !hasCut }}
              style={[styles.historyButton, !hasCut && styles.historyButtonDisabled]}>
              <Ionicons name="share-outline" size={21} color={hasCut ? TEAL : GRAY} />
            </Pressable>
          </View>
        </View>
      </View>

      {takes.length === 0 ? (
        <View style={[styles.section, styles.emptyCard]}>
          <Ionicons name="lock-closed-outline" size={30} color={GRAY} />
          <Text style={styles.emptyTitle}>Record a take first</Text>
          <Text style={styles.emptyBody}>
            The Editor works on your takes, and there aren&apos;t any yet. Record at least one take — two or more to
            shuffle — and this step unlocks.
          </Text>
          <Pressable
            style={styles.emptyPrimaryButton}
            onPress={() => router.replace('/project/record')}
            accessibilityRole="button"
            accessibilityLabel="Back to Record">
            <Ionicons name="videocam-outline" size={18} color={colors.onAccent} />
            <Text style={styles.emptyPrimaryButtonText}>Back to Record</Text>
          </Pressable>
        </View>
      ) : (
        <>
        {/* Fixed column (2026-12-25): NO page scroll in Edit.
            Preview, transport, timeline, panel, tab row each get a
            computed band (editorLayout) inside the viewport. */}
        <View style={styles.editColumn}>
          {previewAndTransport}

          {/* Timeline — the editing surface, directly interactive:
              tap a cut to select it, drag its ends to trim, drag the
              ruler to scrub the preview. */}
          <View style={[styles.section, styles.timelineSection]}>
            {hasCut ? (
              <TimelineStrip
                clips={stripClips}
                selectedClipId={selectedSegmentId}
                onSelectClip={handleSelectClip}
                playbackStore={positionStore}
                isPlaying={isPlaying}
                onTrimDrag={handleTrimDrag}
                onScrub={handleScrub}
                selectedTransitionClipId={selectedTransitionId}
                onSelectTransition={handleSelectTransition}
                  onTapTransition={openTransitionInspector}
                onTransitionDrag={handleTransitionDrag}
                scrubbing={scrubbing}
                compact
                  settleKey={sweepKey}
              />
            ) : (
              <View style={styles.timelineEmpty}>
                <Ionicons name="film-outline" size={30} color={GRAY} />
                <Text style={styles.emptyTitle}>No cut yet</Text>
                <Text style={styles.timelineEmptyBody}>
                  Tap Shuffle my cut and MVMT arranges your takes into a cut, right here.
                </Text>
              </View>
            )}
          </View>

        </View>
          {/* Bottom panel (dark redesign): tab row pinned to the
              bottom edge; tapping a tab mounts its panel body at an
              explicit fixed height ABOVE the tab row, immediately —
              no measured-height animation (2026-12-25 device bug:
              the accordion measured 0 and never opened). The page
              ScrollView above is flex:1, so it shrinks to make room
              and the panel is always fully on-screen. One tab open
              at a time, all closed by default (openSection). */}
          <View style={[styles.bottomPanel, { paddingBottom: Math.max(insets.bottom, spacing.md) }]}>
            {openSection === 'modes' ? (
              <View
                key="modes"
                style={[styles.tabPanelBody, { height: tabPanelHeight }]}>
                <View style={styles.panelNote}>
                  {shuffleNote ? <Text style={styles.caption}>{shuffleNote}</Text> : null}
                </View>
                <VideoEffectsPanel
                  hasCut={hasCut}
                  effectsByCut={effectsByCut}
                  targetIndex={effectsTargetIndex}
                  cutLabel={
                    effectsTargetIndex >= 0
                      ? `Cut ${effectsTargetIndex + 1}`
                      : undefined
                  }
                  targetDurationFrames={
                    effectsTarget
                      ? segmentTimelineDurationFrames(effectsTarget)
                      : 0
                  }
                  fps={edl?.fps ?? DEFAULT_FPS}
                  onToggleEffect={handleToggleVideoEffect}
                  onClearEffects={handleClearVideoEffects}
                  onAdjustEffect={handleAdjustVideoEffect}
                  rhythmContent={
                    hasCut ? (
                      <>
                        <Text style={styles.caption}>
                          One tap re-cuts the timeline — undo takes it straight back.
                        </Text>
                        <RhythmModePicker
                          positionStore={positionStore}
                          edl={edl}
                          selected={selected}
                          takesLength={takes.length}
                          onApply={handleApplyMode}
                        />
                      </>
                    ) : (
                      <Text style={styles.caption}>
                        Shuffle a cut first — patterns re-cut the timeline.
                      </Text>
                    )
                  }
                />
              </View>
            ) : openSection === 'auto' ? (
              <View
                key="auto"
                style={[styles.tabPanelBody, { height: tabPanelHeight }]}>
                <View style={styles.fixedPanelContent}>
                  <AutoEffectsPanel
                    hasCut={hasCut}
                    appliedPresetId={effectiveAppliedAutoPresetId}
                    canUndo={canUndo}
                    onApplyPreset={handleApplyAutoPreset}
                    onClearPresets={handleClearAutoPresets}
                    onUndo={handleUndo}
                    scope={autoScope}
                    onScopeChange={handleAutoScopeChange}
                    readout={autoScopeInfo.readout}
                    placements={autoPlacementChips}
                    onPlacementTap={handlePlacementTap}
                  />
                  {shuffleNote ? (
                    <Text style={styles.caption}>{shuffleNote}</Text>
                  ) : null}
                </View>
              </View>
            ) : (
              <ScrollView
                key={openSection}
                style={[styles.tabPanelBody, { height: tabPanelHeight }]}
                contentContainerStyle={styles.tabPanelContent}
                showsVerticalScrollIndicator={false}
                nestedScrollEnabled
                automaticallyAdjustKeyboardInsets
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="interactive">
          {/* Selected-cut panel — appears when a cut is tapped: swap
              its take from the chips; trimming is drag-only, on the
              timeline itself. */}
          {openSection === 'cut' ? (
              <View style={styles.tabContent}>
                {selected && edl ? (<>
                <Text style={styles.cutTitle}>
                  Cut {selectedIndex + 1} · Take {takeIndexById.get(selected.takeId) ?? ''}
                  {segmentSpeed(selected) !== 1 ? ` · ${segmentSpeed(selected)}×` : ''}
                </Text>
                <Text style={styles.caption}>
                  {formatTime(framesToSeconds(selected.timelineStartFrame, edl.fps))} –{' '}
                  {formatTime(
                    framesToSeconds(
                      selected.timelineStartFrame + segmentTimelineDurationFrames(selected),
                      edl.fps,
                    ),
                  )}{' '}
                  on the timeline ·{' '}
                  {formatTime(framesToSeconds(segmentTimelineDurationFrames(selected), edl.fps))} long
                </Text>
                {takeChipRow}
                <Text style={styles.panelLabel}>Speed</Text>
                <DropdownPicker<number>
                  value={segmentSpeed(selected)}
                  placeholder="Normal speed"
                  options={SPEED_DROPDOWN_OPTIONS}
                  onChange={handleSpeedChange}
                  accessibilityLabel="Clip speed"
                />
                <Text style={styles.caption}>
                  {segmentSpeed(selected) === 1
                    ? 'The song never changes speed — only this cut’s video does.'
                    : segmentSpeed(selected) < 1
                      ? 'Slow motion — this cut stretches on the timeline, the song plays on.'
                      : 'Fast — this cut compresses on the timeline, the song plays on.'}
                </Text>
                {cutMaskControls}
                {/* Per-take effects entry points: this cut's take is
                    already selected, so Look/Mask open scoped to it
                    (pin look / background+mask for this take, or
                    apply to all, inside those tabs). */}
                <View style={styles.lookScopeRow}>
                  <Pressable
                    style={styles.lookScopeButton}
                    onPress={() => toggleSection('look')}
                    accessibilityRole="button"
                    accessibilityLabel="Open Look for this cut's take">
                    <Text style={styles.lookScopeText}>Look for this take</Text>
                  </Pressable>
                  <Pressable
                    style={styles.lookScopeButton}
                    onPress={() => toggleSection('mask')}
                    accessibilityRole="button"
                    accessibilityLabel="Open Mask for this cut's take">
                    <Text style={styles.lookScopeText}>Mask for this take</Text>
                  </Pressable>
                </View>
                {/* Transition into this cut — opens the inspector
                    (catalog, duration, intensity, direction,
                    background, Auto, apply to all). The first cut
                    has no boundary in, so the row stays hidden. */}
                {selectedIndex > 0 ? (
                  <>
                    <Text style={styles.panelLabel}>Transition into this cut</Text>
                    <Pressable
                      onPress={() => openTransitionInspector(selected.id)}
                      accessibilityRole="button"
                      accessibilityLabel={`Edit transition into this cut, ${transitionSummary(selected, edl.fps)}`}
                      style={styles.transitionRow}>
                      <Ionicons name="swap-horizontal-outline" size={18} color={TEAL} />
                      <Text style={styles.transitionRowText} numberOfLines={1}>
                        {transitionSummary(selected, edl.fps)}
                      </Text>
                      <Ionicons name="chevron-forward" size={16} color={GRAY} />
                    </Pressable>
                    <Text style={styles.caption}>
                      Or tap the marker between cuts on the timeline.
                    </Text>
                  </>
                ) : edl.segments.length > 1 ? (
                  <Text style={styles.caption}>
                    Transitions sit between cuts — tap the next cut to edit the one into it.
                  </Text>
                ) : null}
                <Text style={styles.caption}>Drag the ends of a cut to trim it.</Text>
                </>) : (
                  <Text style={styles.caption}>Tap a cut on the timeline for its take, speed and transition controls.</Text>
                )}
              </View>
            ) : null}

            {openSection === 'shuffle' ? (
              <View style={styles.tabContent}>
              <Pressable
                style={[styles.shuffleButton, !canShuffle && styles.shuffleButtonDisabled]}
                onPress={handleShuffle}
                disabled={!canShuffle}
                accessibilityRole="button"
                accessibilityLabel={hasCut ? 'Shuffle again for a different arrangement' : 'Shuffle takes into a cut'}>
                <Ionicons name="shuffle" size={20} color={canShuffle ? colors.onAccent : GRAY} />
                <Text style={[styles.shuffleButtonText, !canShuffle && styles.shuffleButtonTextDisabled]}>
                  {hasCut ? 'Try another shuffle' : 'Shuffle my cut'}
                </Text>
              </Pressable>
              <SegmentedControl<ShuffleFrequency>
                options={SHUFFLE_FREQUENCY_OPTIONS}
                value={studio.shuffleFrequency}
                onChange={studio.setShuffleFrequency}
                accessibilityLabel="Cut pace — how often the cut changes"
              />
              <SegmentedControl<CutOnMode>
                options={CUT_ON_OPTIONS}
                value={studio.cutOn}
                onChange={handleCutOnChange}
                accessibilityLabel="Cut on — beat, kick, snare, or both drums"
              />
              <Text style={styles.caption}>
                {!canShuffle
                  ? 'Your single take is the cut — record one more take to shuffle between takes.'
                  : (shuffleNote ??
                    `${justShuffled && hasCut ? 'Your cut, remixed. ' : ''}${shuffleCaption}`)}
              </Text>
              </View>
            ) : null}
            {openSection === 'look' ? (
              <View style={styles.tabContent}>
                <Text style={styles.caption}>
                  {lookPreset.name}
                  {lookHasOverrides ? ' · Custom' : ''}
                </Text>
              <LookPanel bare />
                {/* Per-take look scope: the panel above edits the
                    PROJECT look (what takes inherit); these pin the
                    current look onto the selected cut's take or
                    every take, or clear the selected take back to
                    inheriting. Shuffle keeps each take's own look. */}
                <Text style={styles.caption}>
                  {lookScopeTake
                    ? lookScopeEffects.lookSource === 'take'
                      ? `Selected take has its own look (${lookPresetById(lookScopeEffects.look?.presetId ?? 'original').name}) — other takes use the project look.`
                      : 'Selected take uses the project look. Pin this look to just that take, or to every take:'
                    : 'Tap a cut to pin this look to its take, or apply it to every take:'}
                </Text>
                <View style={styles.lookScopeRow}>
                  {lookScopeTake ? (
                    <Pressable
                      style={styles.lookScopeButton}
                      onPress={() => {
                        hapticSelection();
                        studio.applyTakeEffects([lookScopeTake.id], { look: studio.look });
                      }}
                      accessibilityRole="button"
                      accessibilityLabel="Apply this look to the selected take only">
                      <Text style={styles.lookScopeText}>Selected take</Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    style={styles.lookScopeButton}
                    onPress={() => {
                      hapticSelection();
                      studio.applyTakeEffects('all', { look: studio.look });
                    }}
                    accessibilityRole="button"
                    accessibilityLabel="Apply this look to all takes">
                    <Text style={styles.lookScopeText}>All takes</Text>
                  </Pressable>
                  {lookScopeTake && lookScopeEffects.lookSource === 'take' ? (
                    <Pressable
                      style={styles.lookScopeButton}
                      onPress={() => {
                        hapticSelection();
                        studio.applyTakeEffects([lookScopeTake.id], { look: null });
                      }}
                      accessibilityRole="button"
                      accessibilityLabel="Clear the selected take's own look so it uses the project look">
                      <Text style={styles.lookScopeText}>Use project look</Text>
                    </Pressable>
                  ) : null}
                </View>
                {/* Watermark (QA P1-4): an output stamp, grouped with
                    the look it rides over — was a Project accordion
                    below the panel. Same store flag, same overlay. */}
                <View style={styles.panelHairline} />
                <View style={styles.watermarkRow}>
                  <View style={styles.watermarkText}>
                    <Text style={styles.cutTitle}>Watermark</Text>
                    <Text style={styles.caption}>MVMT studio logo on the video</Text>
                  </View>
                  <Switch
                    value={watermarkOn}
                    onValueChange={(v) => { hapticSelection(); studio.setWatermarkEnabled(v); }}
                    trackColor={WATERMARK_TRACK_COLOR}
                    thumbColor={WHITE}
                    accessibilityLabel="Watermark"
                  />
                </View>
              </View>
            ) : null}
            {openSection === 'lyrics' ? (
              <View style={styles.tabContent}>
                <Text style={styles.caption}>{lyricsSummary}</Text>
              <LyricsPanel
                bare
                regionStartFrame={regionStartFrame}
                positionStore={positionStore}
                isPlaying={!effectivePaused}
                onSeek={handleLyricsSeek}
                onPlay={handleLyricsPlay}
                onPause={handleLyricsPause}
              />
              </View>
            ) : null}
            {openSection === 'frame' ? (
              <View style={styles.tabContent}>
                <AspectPanel />
              </View>
            ) : null}
            {openSection === 'mask' ? (
              <View style={styles.tabContent}>
                <MaskPanel
                  selectedTakeId={selected?.takeId ?? null}
                  outlineEffect={selected ? selected.maskEffect : sharedOutlineEffect}
                  outlineOnly={selected?.outlineOnly ?? false}
                  hasSelectedCut={!!selected}
                  cutLabel={selected ? `Cut ${selectedIndex + 1}` : undefined}
                  onApplyOutlineEffect={handleApplyOutlineEffect}
                  onClearOutlineEffect={handleClearOutlineEffect}
                  onBackgroundPicked={handleBackgroundPicked}
                  cutBackgroundOpacity={selected?.backgroundOpacity}
                  onCutBackgroundOpacityChange={handleCutBackgroundOpacity}
                  cutControls={cutMaskControls}
                  cutMaskValue={
                    selected ? (selectedMasked ? 'Masked' : 'Original') : undefined
                  }
                  compare={compareChip}
                  onCompareChange={setCompareChip}
                  compareEnabled={previewRequest?.clips.some((c) => c.background) ?? false}
                />
                <Pressable
                  onPress={() => {
                    hapticSelection();
                    setKeyframesOpen((open) => !open);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Keyframes"
                  accessibilityState={{ expanded: keyframesOpen }}
                  style={styles.keyframesRow}>
                  <Text style={styles.keyframesLabel}>Keyframes</Text>
                  <Ionicons
                    name={keyframesOpen ? 'chevron-up' : 'chevron-down'}
                    size={16}
                    color={GRAY}
                  />
                </Pressable>
                {keyframesOpen ? (
                <KeyframePanel
                  positionStore={positionStore}
                  fps={edl?.fps ?? DEFAULT_FPS}
                  regionStartFrame={regionStartFrame}
                  tracks={studio.keyframes}
                  baseValues={{
                    speed: selected ? segmentSpeed(selected) : 1,
                    personScale: studio.framing.personScale,
                    effectIntensity: 1,
                    posterGlow:
                      resolveTakeEffects(
                        takes.find((t) => t.id === selected?.takeId),
                      ).background?.poster?.glow ?? 0.55,
                    posterDepth:
                      resolveTakeEffects(
                        takes.find((t) => t.id === selected?.takeId),
                      ).background?.poster?.depth ?? 0.6,
                    edge: resolveTakeEffects(
                      takes.find((t) => t.id === selected?.takeId),
                    ).mask.edge,
                    lightMatch: resolveTakeEffects(
                      takes.find((t) => t.id === selected?.takeId),
                    ).mask.lightMatch,
                  }}
                  onChange={(tracks) => {
                    studio.setKeyframes(tracks);
                    // Speed keys are composition timing: bake them
                    // into segment speeds + re-layout so timeline,
                    // playhead and render agree (skipReanchor —
                    // footage must not move when speed changes).
                    if (edl) {
                      const baked = edlWithKeyframeSpeeds(edl, tracks);
                      if (baked !== edl) commitEdl(baked, { skipReanchor: true });
                    }
                  }}
                />
                ) : null}
              </View>
            ) : null}
              </ScrollView>
            )}

            {/* All seven tabs always fully visible: flex segments, no
                horizontal scroll (the last tab used to sit half off-screen
                behind a fade at 17pt labels). */}
            <View style={[styles.tabRowWrap, styles.tabRow]}>
              {EDITOR_TABS.map((tab) => (
                <EditorTab
                  key={tab.id}
                  label={tab.label}
                  active={openSection === tab.id}
                  onPress={() => toggleSection(tab.id)}
                  onLayout={(x, width) =>
                    setTabLayouts((cur) =>
                      cur[tab.id]?.x === x && cur[tab.id]?.width === width
                        ? cur
                        : { ...cur, [tab.id]: { x, width } },
                    )
                  }
                />
              ))}
              {activeTabLayout ?? lastTabLayout ? (
                <Animated.View
                  pointerEvents="none"
                  style={[
                    styles.tabUnderline,
                    { width: (activeTabLayout ?? lastTabLayout)!.width * 0.8 },
                    tabUnderlineStyle,
                  ]}
                />
              ) : null}
            </View>

          </View>
        </>
      )}
      {inspectorSegment && edl ? (
        <TransitionInspector
          key={inspectorSegment.id}
          visible={transitionInspectorOpen}
          onClose={() => setTransitionInspectorOpen(false)}
          boundaryLabel={`Cut ${inspectorIndex} → Cut ${inspectorIndex + 1}`}
          transition={inspectorTransition}
          resolvedKind={inspectorResolvedKind}
          fps={edl.fps}
          boundaryCount={edl.segments.length - 1}
          hasBackground={[edl.segments[inspectorIndex - 1], inspectorSegment].some(
            (seg) => !!takes.find((take) => take.id === seg.takeId)?.background,
          )}
          seed={transitionSeedForBoundary(
            inspectorSegment.id,
            inspectorSegment.timelineStartFrame,
          )}
          onChange={handleTransitionChange}
          onApplyToAll={handleApplyTransitionToAll}
          onAutoChange={handleAutoChange}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000000' },
  scroll: { flex: 1 },
  editColumn: { flexShrink: 0 },
  timelineSection: { marginTop: 4 },
  scrollContent: { flexGrow: 1 },
  // Compact centred header (refs 06–07): chevron, title + gray
  // summary, actions — no large title eating the media's space.
  header: { paddingHorizontal: spacing.lg, marginBottom: 2 },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  backButton: { width: 40, alignItems: 'flex-start', marginLeft: -6 },
  headerTitleBlock: { flex: 1, alignItems: 'center', gap: 1 },
  headerTitle: { fontSize: 17, fontWeight: '600', color: WHITE },
  headerSubtitle: { fontSize: 13, color: GRAY },
  headerActions: { flexDirection: 'row', alignItems: 'center' },
  historyButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  historyButtonDisabled: { opacity: 0.35 },
  section: { paddingHorizontal: spacing.lg, marginTop: spacing.md },
  previewArea: { alignItems: 'center', marginTop: 0 },
  previewFrame: {
    borderRadius: 14,
    overflow: 'hidden',
    backgroundColor: '#000',
    position: 'relative',
  },
  previewPlaceholder: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
  previewPlaceholderText: { ...typeScale.headline, color: GRAY },
  previewOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  previewOverlayText: { ...typeScale.footnote, color: WHITE, textAlign: 'center', paddingHorizontal: spacing.lg },
  maskPreparingChip: {
    position: 'absolute',
    top: spacing.sm,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: 'rgba(0,0,0,0.55)',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  maskPreparingText: { ...typeScale.footnote, color: WHITE },
  artworkErrorChip: {
    position: 'absolute',
    bottom: spacing.sm,
    left: spacing.sm,
    right: spacing.sm,
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.65)',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  keyframesRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 44,
    marginTop: spacing.sm,
  },
  keyframesLabel: { fontSize: 15, color: WHITE },
  // Mask compare: split divider + handle, mode label pill.
  compareDivider: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 2,
    backgroundColor: WHITE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  compareHandle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(0,0,0,0.55)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.65)',
  },
  compareLabel: {
    position: 'absolute',
    top: spacing.sm,
    left: spacing.sm,
    backgroundColor: 'rgba(0,0,0,0.55)',
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  compareLabelText: { ...typeScale.caption, color: WHITE },
  retryButton: {
    backgroundColor: PANEL_RAISED,
    borderRadius: radius.md,
    paddingHorizontal: 16,
    paddingVertical: 9,
  },
  retryButtonText: { color: WHITE, fontSize: 15, fontWeight: '600' },
  // Slim transport: white play, thin teal progress, gray times.
  transport: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
    marginTop: 0,
    height: 44,
  },
  playButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: PANEL,
    alignItems: 'center',
    justifyContent: 'center',
  },
  transportTime: {
    ...typeScale.footnote,
    color: GRAY,
    fontVariant: ['tabular-nums'],
    minWidth: 34,
    textAlign: 'center',
  },
  progressTrack: {
    flex: 1,
    height: 3,
    borderRadius: radius.pill,
    backgroundColor: PANEL_RAISED,
    overflow: 'hidden',
  },
  progressFill: { height: '100%', backgroundColor: TEAL, borderRadius: radius.pill },
  // Bottom tool panel (refs 05–07): #1C1C1E, rounded top, holding
  // the tab row in Edit mode only — the shuffle landing has no
  // panel; its actions sit on black (QA-B7).
  bottomPanel: {
    backgroundColor: PANEL,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingBottom: spacing.md,
  },
  // Shuffle-landing actions on black: centred Reshuffle pill,
  // Edit / Export row, cut pace — screen-padding insets.
  shuffleActions: { paddingHorizontal: spacing.xl, paddingTop: spacing.md, gap: spacing.md },
  reshuffleButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
    gap: 8,
    minWidth: 220,
    height: 56,
    paddingHorizontal: spacing.xxl,
    backgroundColor: TEAL,
    borderRadius: radius.pill,
  },
  reshuffleButtonDisabled: { backgroundColor: PANEL_RAISED },
  reshuffleButtonText: { color: colors.onAccent, fontSize: 17, fontWeight: '600' },
  reshuffleButtonTextDisabled: { color: GRAY },
  bottomRow: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: spacing.lg },
  cutPace: { gap: spacing.xs, paddingHorizontal: spacing.xl, marginTop: spacing.xl },
  landingCaption: { marginTop: spacing.sm },
  cutPaceLabel: { ...typeScale.footnote, color: GRAY, fontWeight: '600', textAlign: 'center' },
  bottomAction: { alignItems: 'center', justifyContent: 'center', gap: 4, minWidth: 64, minHeight: 44 },
  bottomActionDisabled: { opacity: 0.45 },
  bottomActionText: { color: WHITE, fontSize: 13, fontWeight: '500' },
  bottomActionTextDisabled: { color: GRAY },
  // Rhythm patterns (Effects tab swap): direct rows, no dropdown.
  // Compact enough that all four + the caption fit the 34% panel
  // at 874pt without scrolling.
  modeRows: { gap: spacing.sm },
  modeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 52,
    paddingHorizontal: spacing.lg,
    paddingVertical: 9,
    backgroundColor: PANEL_RAISED,
    borderRadius: radius.md,
  },
  modeRowPressed: { opacity: 0.85 },
  modeRowDisabled: { opacity: 0.45 },
  modeRowText: { flex: 1, gap: 2 },
  modeRowName: { color: WHITE, fontSize: 15, fontWeight: '600' },
  modeRowDesc: { color: GRAY, fontSize: 13 },
  // Takes | Shuffle | Edit segmented row on the landings.
  modeSegmentedWrap: { paddingHorizontal: spacing.xl, marginBottom: spacing.sm },
  // Tab row: horizontally scrollable at spec 17pt (QA P1-4), gray
  // labels, white label + white underline when open, fade edges.
  tabRowWrap: {
    position: 'relative',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: HAIRLINE,
  },
  // Open tab body: explicit height set inline (34% of window) so it
  // is visible the frame it mounts; content scrolls inside it.
  tabPanelBody: { flexGrow: 0, flexShrink: 0 },
  tabPanelContent: { paddingBottom: spacing.lg },
  // Fixed-height panel bodies (Effects / Auto): the panel fills the
  // band and its grid is the only scroller; the note row above the
  // Effects grid only mounts when there is a note to show.
  panelNote: { paddingHorizontal: spacing.xl },
  fixedPanelContent: {
    flex: 1,
    minHeight: 0,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
    paddingBottom: spacing.sm,
    gap: spacing.sm,
  },
  tabRow: { flexDirection: 'row', paddingHorizontal: spacing.xs },
  tab: { flex: 1, alignItems: 'center', paddingHorizontal: 2, paddingTop: spacing.md, paddingBottom: 12 },
  tabText: { fontSize: 14, fontWeight: '400', color: GRAY },
  tabTextActive: { color: WHITE, fontWeight: '600' },
  // Single sliding underline (Motion-2): absolute in the tab row,
  // width/translateX driven by the row's measured tab width.
  tabUnderline: {
    position: 'absolute',
    left: 0,
    bottom: -StyleSheet.hairlineWidth,
    height: 2,
    borderRadius: 1,
    backgroundColor: WHITE,
  },
  tabContent: { paddingHorizontal: spacing.xl, paddingTop: spacing.lg, gap: spacing.sm },
  lookScopeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  lookScopeButton: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: HAIRLINE,
    borderRadius: 999,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    minHeight: 40,
    justifyContent: 'center',
  },
  lookScopeText: { color: WHITE, fontSize: 13, fontWeight: '600' },
  cutMaskBlock: { gap: spacing.sm },
  cutMaskRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    minHeight: 44,
  },
  cutMaskText: { flex: 1 },
  cutMaskLabel: { fontSize: 15, fontWeight: '600', color: WHITE },
  panelHairline: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: HAIRLINE,
    marginTop: spacing.md,
  },
  // Selected-cut panel: panel card over the black stage.
  panel: { gap: spacing.sm, backgroundColor: PANEL, borderRadius: 16, padding: spacing.lg },
  panelLabel: { ...typeScale.headline, color: WHITE, marginTop: spacing.sm },
  shuffleButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: TEAL,
    borderRadius: radius.pill,
    paddingVertical: 14,
  },
  shuffleButtonDisabled: { backgroundColor: PANEL_RAISED },
  shuffleButtonText: { color: colors.onAccent, ...typeScale.headline },
  shuffleButtonTextDisabled: { color: GRAY },
  caption: { ...typeScale.footnote, color: GRAY, lineHeight: 18 },
  captionCenter: { ...typeScale.footnote, color: GRAY, lineHeight: 18, textAlign: 'center' },
  watermarkRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  watermarkText: { flex: 1, gap: 2 },
  cutTitle: { ...typeScale.headline, color: WHITE },
  chipScroll: { marginHorizontal: -spacing.xs },
  chipRow: { flexDirection: 'row', gap: spacing.sm, paddingHorizontal: spacing.xs, paddingVertical: 2 },
  // Take chips as portrait thumbs (ref 05): teal outline = current.
  takeChip: {
    alignItems: 'center',
    gap: 5,
    borderWidth: 2,
    borderColor: 'transparent',
    borderRadius: 12,
    padding: 4,
  },
  takeChipCurrent: { borderColor: TEAL, backgroundColor: TEAL_DIM },
  takeChipDisabled: { opacity: 0.4 },
  takeChipThumb: { width: 56, height: 74, borderRadius: 10 },
  takeChipThumbPlaceholder: { backgroundColor: PANEL_RAISED },
  takeChipText: { color: WHITE, fontSize: 13, fontWeight: '600' },
  transitionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: PANEL_RAISED,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    minHeight: 52,
  },
  transitionRowText: { ...typeScale.subhead, color: WHITE, fontWeight: '600', flex: 1 },
  emptyCard: {
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: PANEL,
    borderRadius: 16,
    padding: spacing.xl,
    marginHorizontal: spacing.xl,
    marginTop: spacing.lg,
  },
  emptyTitle: { ...typeScale.headline, color: WHITE },
  emptyBody: { ...typeScale.subhead, color: GRAY, lineHeight: 20, textAlign: 'center' },
  emptyPrimaryButton: {
    marginTop: spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: TEAL,
    borderRadius: radius.pill,
    paddingHorizontal: 18,
    paddingVertical: 11,
  },
  emptyPrimaryButtonText: { color: colors.onAccent, fontSize: 15, fontWeight: '700' },
  timelineEmpty: { alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.lg },
  timelineEmptyBody: {
    ...typeScale.footnote,
    color: GRAY,
    lineHeight: 18,
    textAlign: 'center',
    paddingHorizontal: spacing.xl,
  },
  selectedHint: { marginTop: spacing.sm, paddingHorizontal: spacing.xl },
  // Takes face (ref 05): centred play over the preview, take strip,
  // full-width Shuffle primary.
  takesPlayButton: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: 'rgba(28,28,30,0.72)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  takesPlayIcon: { marginLeft: 4 },
  takeStripScroll: { marginTop: spacing.lg },
  takeStrip: { flexDirection: 'row', gap: spacing.sm, paddingHorizontal: spacing.xl },
  takeStripItem: {
    alignItems: 'center',
    gap: 5,
    borderWidth: 2,
    borderColor: 'transparent',
    borderRadius: 12,
    padding: 4,
    maxWidth: 84,
  },
  takeStripThumb: { width: 64, height: 85, borderRadius: 10 },
  takeStripBadge: {
    position: 'absolute',
    right: 4,
    bottom: 4,
    backgroundColor: 'rgba(0,0,0,0.6)',
    borderRadius: 6,
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  takeStripBadgeText: {
    color: WHITE,
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  takesActions: { paddingHorizontal: spacing.xl, marginTop: spacing.xl, gap: spacing.md },
  takesPrimaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 56,
    backgroundColor: TEAL,
    borderRadius: radius.pill,
  },
  takesPrimaryButtonText: { color: colors.onAccent, fontSize: 17, fontWeight: '600' },
});
