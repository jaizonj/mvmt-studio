import Ionicons from '@expo/vector-icons/Ionicons';
import Slider from '@react-native-community/slider';
import { Image } from 'expo-image';
import { File } from 'expo-file-system';
import { LinearGradient } from 'expo-linear-gradient';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import Animated, {
  interpolate,
  interpolateColor,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';

import {
  ANIMATED_LOOP_BACKGROUNDS,
  ANIMATED_POSTER_BACKGROUNDS,
  DEFAULT_BLUR_AMOUNT,
  DEFAULT_DIM_AMOUNT,
  DEFAULT_EDGE,
  DEFAULT_GRADIENT_DIRECTION,
  DEFAULT_GRADIENT_END,
  DEFAULT_GRADIENT_START,
  DEFAULT_SOLID_COLOR,
  DEFAULT_TRANSPARENT_FALLBACK,
  GRADIENT_PRESETS,
  normalizeHexColor,
  SOLID_SWATCHES,
  DEFAULT_LIGHT_MATCH,
  DEFAULT_POSTER_ANIMATION,
  GRAPHIC_POSTER_BACKGROUNDS,
  HQ_POSTER_BACKGROUNDS,
  PHOTO_POSTER_BACKGROUNDS,
  POSTER_ART_BACKGROUNDS,
  LOCATION_BACKGROUNDS,
  LOOP_SPEED_MAX,
  LOOP_SPEED_MIN,
  loopBeats,
  loopSpeedForPoster,
  cancelPosterAnimationMorph,
  clampBloomSeconds,
  POSTER_BLOOM_DEFAULT_SECONDS,
  posterAnimationOn,
  posterLoopSeconds,
  startPosterAnimationMorph,
  POSTER_BACKGROUNDS,
  pickBackgroundMedia,
  prepareBundledBackgroundAssets,
  resolveTakeEffects,
  sanitizeTakeBackground,
  type BackgroundCatalogEntry,
} from '../lib/backgrounds';
import { ASSUMED_BEAT_BPM } from '../lib/beatGrid';
import {
  COMPOSITE_MATCH_DEFAULTS,
  newBackgroundComposite,
  resolvedCompositeMatch,
  withCompositeMatchValue,
  type CompositeMatchKey,
} from '../lib/compositeMatch';
import {
  defaultWrapForLightMatch,
  EDGE_DETAIL_DEFAULTS,
  resolvedEdgeDetail,
  withEdgeDetailValue,
  type EdgeDetailKey,
} from '../lib/maskEdge';
import { hapticError, hapticSelection, hapticSnap, hapticSuccess, hapticTick } from '../lib/haptics';
import { isUserPlate } from '../lib/isolationDiagnostics';
import { PERSON_MASK_RECIPE } from '../lib/matteCache';
import { cancelPersonMasks, ensurePersonMasks, usePersonMaskProgress } from '../lib/personMasks';
import {
  PREVIEW_COMPARE_CHIPS,
  PREVIEW_COMPARE_OFF,
  togglePreviewCompareChip,
  type PreviewCompareState,
} from '../lib/previewCompare';
import {
  MASK_TAB_EFFECT_GROUPS,
  MAX_PERSON_EFFECT_LAYERS,
  OUTLINE_EFFECT_MODES,
  PERSON_EFFECT_BLENDS,
  PERSON_RENDER_DEFAULTS,
  PERSON_RENDER_MODE_META,
  effectivePersonEffectLayers,
  isLegacyEquivalentStack,
  withAddedPersonEffectLayer,
  withMovedPersonEffectLayer,
  withPatchedPersonEffectLayer,
  withoutPersonEffectLayer,
  type PersonEffectBlend,
  type PersonEffectLayer,
  type PersonRenderConfig,
  type PersonRenderMode,
} from '../lib/posterStencil';
import { useStudio } from '../store/StudioContext';
import { colors, radius, spacing } from '../theme';
import type { GradientDirection, PersonTransform, TakeBackground, TakeMaskSettings } from '../types';
import { IsolationDiagnostics } from './IsolationDiagnostics';
import { PersonEffectPicker } from './PersonEffectPicker';
import { CALM_SPRING } from './ui/motion';
import { SegmentedControl } from './SegmentedControl';

/** Display name of the plate on a take, for the collapsed
 *  Background replacement row ("On · Acid Rave") — the row used
 *  to say only On/Off, so which plate was live stayed hidden
 *  until the section opened. Catalog plates resolve their tile
 *  label; user media uses its file name; the kind tiles use
 *  their tile names. Null when no plate is on. */
function plateNameFor(
  background: TakeBackground | null | undefined,
  clipTakeLabel?: string,
): string | null {
  if (!background) return null;
  const catalogLabel = (id: string | undefined): string | null => {
    if (!id) return null;
    for (const catalog of [
      LOCATION_BACKGROUNDS,
      POSTER_BACKGROUNDS,
      GRAPHIC_POSTER_BACKGROUNDS,
      HQ_POSTER_BACKGROUNDS,
      PHOTO_POSTER_BACKGROUNDS,
      POSTER_ART_BACKGROUNDS,
      ANIMATED_LOOP_BACKGROUNDS,
      ANIMATED_POSTER_BACKGROUNDS,
    ]) {
      const entry = catalog.find((candidate) => candidate.id === id);
      if (entry) return entry.label;
    }
    return null;
  };
  switch (background.kind) {
    case 'location':
      return catalogLabel(background.locationId) ?? 'Location';
    case 'poster':
      return background.uri
        ? (background.name ?? 'My Poster')
        : (catalogLabel(background.posterId) ?? 'Poster');
    case 'video':
      return background.name ?? 'My Video';
    case 'photo':
      return background.name ?? 'Photo';
    case 'clip':
      return clipTakeLabel ?? 'Another take';
    case 'solid':
      return 'Solid';
    case 'gradient':
      return 'Gradient';
    case 'blurred':
      return 'Blurred room';
    case 'transparent':
      return 'Transparent';
    default:
      return null;
  }
}

/** One picker tile. A real component (not a render helper
 *  function) so onPress is an event-handler prop: tile handlers
 *  may read refs (pendingOffPatchRef via apply, lastPosterRef
 *  via posterForPlate) at tap time, which react-hooks/refs
 *  cannot prove for callbacks passed to a plain function call
 *  during render. */
const BackgroundTile = memo(function BackgroundTile({
  label,
  selected,
  onPress,
  children,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  children: React.ReactNode;
}) {
  return (
    <Pressable
      onPress={() => {
        // Tile pick (location/poster/moving/none): selection
        // haptic on change only — re-tapping the current plate is silent.
        if (!selected) hapticSelection();
        onPress();
      }}
      accessibilityRole="button"
      accessibilityLabel={`${label} background`}
      accessibilityState={{ selected }}
      style={styles.tileWrap}>
      <View style={[styles.tile, selected && styles.tileSelected]}>{children}</View>
      <Text style={[styles.tileLabel, selected && styles.tileLabelSelected]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
});

/** Gradient direction points for a plate/preset tile. */
function gradientPoints(direction: GradientDirection) {
  return direction === 'horizontal'
    ? { start: { x: 0, y: 0.5 }, end: { x: 1, y: 0.5 } }
    : direction === 'diagonal'
      ? { start: { x: 0, y: 0 }, end: { x: 1, y: 1 } }
      : direction === 'diagonal-up'
        ? { start: { x: 0, y: 1 }, end: { x: 1, y: 0 } }
        : { start: { x: 0.5, y: 0 }, end: { x: 0.5, y: 1 } };
}

/**
 * One catalog plate tile (ambient location / poster / moving
 * poster), memoised with a stable onPick: the grids are dozens of
 * tiles and only the selected pair changes on a pick, so a panel
 * re-render (slider, scope, progress elsewhere) must not rebuild
 * every tile + thumbnail. The entry object is a stable catalog
 * constant; `onPick` is the panel's stable dispatcher, which reads
 * the latest plate state at tap time. Thumbnails are bundled
 * stills: memory cache + recyclingKey so a recycled tile never
 * flashes the previous plate and disk cache is not churned.
 */
const CatalogBackgroundTile = memo(function CatalogBackgroundTile({
  entry,
  selected,
  loop = false,
  moving = false,
  onPick,
}: {
  entry: BackgroundCatalogEntry;
  selected: boolean;
  loop?: boolean;
  moving?: boolean;
  onPick: (entry: BackgroundCatalogEntry) => void;
}) {
  return (
    <BackgroundTile label={entry.label} selected={selected} onPress={() => onPick(entry)}>
      {moving ? (
        <>
          <LinearGradient
            colors={[entry.gradientTop, entry.gradientBottom]}
            style={styles.tileFill}
          />
          <Text style={styles.posterTitle}>{entry.label.toUpperCase()}</Text>
        </>
      ) : (
        <>
          {entry.image ? (
            <Image
              source={entry.image}
              style={styles.tileFill}
              contentFit="cover"
              cachePolicy="memory"
              recyclingKey={entry.id}
            />
          ) : (
            <LinearGradient
              colors={[entry.gradientTop, entry.gradientBottom]}
              style={styles.tileFill}
            />
          )}
          {loop ? (
            <View style={styles.loopBadge}>
              <Ionicons name="play" size={11} color={colors.onAccent} />
            </View>
          ) : null}
        </>
      )}
    </BackgroundTile>
  );
});

/** One "another take as the plate" tile, memoised like the catalog. */
const ClipBackgroundTile = memo(function ClipBackgroundTile({
  takeId,
  label,
  selected,
  onPick,
}: {
  takeId: string;
  label: string;
  selected: boolean;
  onPick: (takeId: string) => void;
}) {
  return (
    <BackgroundTile label={label} selected={selected} onPress={() => onPick(takeId)}>
      <View style={[styles.tileFill, styles.noneTile]}>
        <Ionicons name="film-outline" size={22} color={colors.labelSecondary} />
      </View>
    </BackgroundTile>
  );
});

/** One gradient-preset tile, memoised like the catalog. */
const GradientPresetTile = memo(function GradientPresetTile({
  preset,
  selected,
  onPick,
}: {
  preset: (typeof GRADIENT_PRESETS)[number];
  selected: boolean;
  onPick: (preset: (typeof GRADIENT_PRESETS)[number]) => void;
}) {
  return (
    <BackgroundTile label={preset.label} selected={selected} onPress={() => onPick(preset)}>
      <LinearGradient
        colors={[preset.start, preset.end]}
        {...gradientPoints(preset.direction)}
        style={styles.tileFill}
      />
    </BackgroundTile>
  );
});

/**
 * Mask-prep progress leaves (perf): progress ticks (~4/sec while
 * preparing) used to re-render the WHOLE panel — every tile grid,
 * slider and section — because the panel root subscribed via
 * usePersonMaskProgress. The subscription now lives in these two
 * leaves only: the watcher (always mounted while the panel is,
 * owns autoStart + the completion haptics, renders nothing) and
 * the status block (mounted where it always rendered, inside the
 * background section). Panel root no longer subscribes.
 */
const MaskProgressWatcher = memo(function MaskProgressWatcher({
  takeId,
  takeUri,
  autoStart,
}: {
  takeId: string | null;
  takeUri: string | null;
  autoStart: boolean;
}) {
  const take = useMemo(
    () => (takeId && takeUri ? { id: takeId, uri: takeUri } : null),
    [takeId, takeUri],
  );
  const maskState = usePersonMaskProgress(take, { autoStart });
  // Mask-prepare completion haptics (map §3.6): success/error only
  // on the preparing -> ready/failed transition — never on
  // mount/render (prev starts null, so an already-ready mask stays
  // silent) and never for cancelled/deferred (user/Low-Power
  // choice, not a result).
  const prevMaskStatusRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevMaskStatusRef.current;
    prevMaskStatusRef.current = maskState.status;
    if (prev !== 'preparing') return;
    if (maskState.status === 'ready') hapticSuccess();
    else if (maskState.status === 'failed') hapticError();
  }, [maskState.status]);
  return null;
});

const MaskProgressStatus = memo(function MaskProgressStatus({
  takeId,
  takeUri,
}: {
  takeId: string | null;
  takeUri: string | null;
}) {
  const take = useMemo(
    () => (takeId && takeUri ? { id: takeId, uri: takeUri } : null),
    [takeId, takeUri],
  );
  const maskState = usePersonMaskProgress(take);
  if (maskState.status === 'preparing') {
    return (
      <View>
        <Text style={styles.caption}>
          {maskState.stage === 'paused-thermal'
            ? 'Paused — phone hot, will retry when cool. Preview is interim until it finishes.'
            : `Preparing mask — ${Math.round(maskState.progress * 100)}%. Preview is interim until it finishes.`}
        </Text>
        <View style={styles.maskProgressTrack}>
          <View
            style={[styles.maskProgressFill, { width: `${Math.round(maskState.progress * 100)}%` }]}
          />
        </View>
        <Pressable
          onPress={() => {
            hapticSelection();
            if (takeId) cancelPersonMasks(takeId);
          }}
          accessibilityRole="button"
          accessibilityLabel="Cancel mask preparation">
          <Text style={styles.caption}>Cancel</Text>
        </Pressable>
      </View>
    );
  }
  if (maskState.status === 'paused-thermal') {
    // Distinct from a failure: a cooldown retry is already
    // scheduled; tapping retries now anyway (manual bypass).
    return (
      <Pressable
        onPress={() => {
          hapticSelection();
          if (take) void ensurePersonMasks(take, { manual: true });
        }}
        accessibilityRole="button"
        accessibilityLabel="Retry mask preparation now">
        <Text style={styles.caption}>
          {maskState.message ?? 'Paused — phone hot, will retry when cool'} — tap to retry now.
        </Text>
      </Pressable>
    );
  }
  if (
    maskState.status === 'failed' ||
    maskState.status === 'cancelled' ||
    maskState.status === 'deferred'
  ) {
    return (
      <Pressable
        onPress={() => {
          hapticSelection();
          if (take) void ensurePersonMasks(take, { manual: true });
        }}
        accessibilityRole="button"
        accessibilityLabel="Retry mask preparation">
        <Text style={styles.caption}>
          {maskState.status === 'deferred'
            ? 'Mask preparation deferred (Low Power Mode) — tap to prepare now.'
            : maskState.message
              ? `${maskState.message} Tap to retry now.`
              : 'Mask preparation did not finish — tap to retry.'}
        </Text>
      </Pressable>
    );
  }
  return null;
});

/**
 * Outline effects (2026-12-26): the Mask tab's main value — an
 * effect ringed around the person, over the take's plate when
 * one is on and the original room when it is not. The picker
 * lists every outline-capable mode from the posterStencil meta
 * (new modes appear as the core catalog grows), with contract
 * labels as fallback so a mode is never blank. Applying writes
 * the cut's maskEffect through the editor callbacks (never
 * outlineOnly — that would discard a picked plate); this panel
 * never touches the EDL.
 */
const OUTLINE_MODE_IDS = OUTLINE_EFFECT_MODES;

const OUTLINE_FALLBACK_META: Record<string, { label: string; blurb: string }> = {
  hearts: { label: 'Hearts', blurb: 'Hearts floating off your outline' },
  'chalk-outline': { label: 'Chalk', blurb: 'Hand-drawn chalk contour' },
  'freeze-ghost': { label: 'Freeze Ghost', blurb: 'Frozen ghost trailing you' },
  scribble: { label: 'Scribble', blurb: 'Scribbled line around you' },
  doodle: { label: 'Doodle', blurb: 'Playful doodle outline' },
  'rgb-outline': { label: 'RGB Outline', blurb: 'Colour-split outline ring' },
  'dotted-contour': { label: 'Dotted', blurb: 'Dotted contour line' },
  'flame-outline': { label: 'Flame', blurb: 'Flames licking your outline' },
  'electric-outline': { label: 'Electric', blurb: 'Electric arcs around you' },
  'sparkle-trail': { label: 'Sparkle Trail', blurb: 'Sparkles trailing your edge' },
  'outline-pulse': { label: 'Pulse', blurb: 'Outline pulsing on the beat' },
  'silhouette-flash': { label: 'Flash', blurb: 'Silhouette flashing over you' },
};

// Keyed by PersonRenderMode (not just PersonEffectMode) so a
// stored 'normal' outlineEffect can be looked up too — it
// misses and falls back to the raw mode label at the call site.
const OUTLINE_META_BY_MODE = new Map<
  PersonRenderMode,
  { mode: PersonRenderMode; label: string; blurb: string }
>(
  OUTLINE_MODE_IDS.map((mode) => {
    const meta = PERSON_RENDER_MODE_META.find((m) => m.mode === mode);
    const fallback = OUTLINE_FALLBACK_META[mode];
    return [
      mode,
      {
        mode,
        label: meta?.label ?? fallback?.label ?? mode,
        blurb: meta?.blurb ?? fallback?.blurb ?? '',
      },
    ] as const;
  }),
);

/** A fresh config for an outline mode, from that mode's defaults
 *  (neon defaults as the base until a mode's own land). */
const OUTLINE_ICONS: Record<string, keyof typeof Ionicons.glyphMap> = {
  hearts: 'heart-outline',
  'chalk-outline': 'pencil-outline',
  'freeze-ghost': 'snow-outline',
  scribble: 'create-outline',
  doodle: 'brush-outline',
  'rgb-outline': 'color-filter-outline',
  'dotted-contour': 'ellipsis-horizontal-circle-outline',
  'flame-outline': 'flame-outline',
  'electric-outline': 'flash-outline',
  'sparkle-trail': 'sparkles-outline',
  'outline-pulse': 'pulse-outline',
  'silhouette-flash': 'contrast-outline',
  'neon-outline': 'bulb-outline',
  sticker: 'pricetag-outline',
  halftone: 'grid-outline',
  'echo-clone': 'copy-outline',
  'rgb-split': 'git-branch-outline',
  'recursive-inset': 'contract-outline',
  'inset-clone': 'copy-outline',
  'twin-clone': 'people-outline',
  'triple-clone': 'people-outline',
  'mirror-clone': 'swap-horizontal-outline',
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
  'photo-polaroid': 'image-outline',
  'photo-stamp': 'ticket-outline',
  'photo-stack': 'albums-outline',
  'outline-flash': 'sunny-outline',
};

/** One Mask-tab effect tile, memoised: the grid is 36 tiles and
 *  only the selected tile changes on a pick. */
const MaskEffectTile = memo(function MaskEffectTile({
  mode,
  label,
  blurb,
  selected,
  scope,
  onApply,
}: {
  mode: string;
  label: string;
  blurb: string;
  selected: boolean;
  scope: 'cut' | 'all';
  onApply?: (config: PersonRenderConfig | null, scope: 'cut' | 'all') => void;
}) {
  return (
    <Pressable
      onPress={() => {
        if (!selected) hapticSelection();
        onApply?.(outlineConfigFor(mode), scope);
      }}
      accessibilityRole="button"
      accessibilityLabel={`${label} mask effect${blurb ? `. ${blurb}` : ''}, ${scope === 'all' ? 'all cuts' : 'this cut'}`}
      accessibilityState={{ selected }}
      style={[styles.outlineTile, selected && styles.outlineTileSelected]}>
      <Ionicons
        name={OUTLINE_ICONS[mode] ?? 'person-outline'}
        size={20}
        color={selected ? colors.accent : colors.labelSecondary}
      />
      <Text
        style={[styles.outlineTileLabel, selected && styles.outlineTileLabelSelected]}
        numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
});

function outlineConfigFor(mode: string): PersonRenderConfig {
  const defaults = (
    PERSON_RENDER_DEFAULTS as Record<string, PersonRenderConfig | undefined>
  )[mode];
  const base = defaults ?? PERSON_RENDER_DEFAULTS['neon-outline'];
  return {
    ...base,
    posterizePalette: [...base.posterizePalette],
    mode: mode as PersonRenderMode,
  };
}

/**
 * Mask tab: outline effects first (per cut or every cut, over the
 * original room); background replacement is a collapsed secondary
 * section below — cut the person out of the selected take (or every
 * take) and composite them over a poster, an ambient background, or
 * the user's own media. Primary surface is deliberately small —
 * enable switch, take scope, background type, plate picker,
 * before/after compare. Everything else (edge, position &
 * size, person effect, light & shadow, poster motion, more
 * backgrounds, quality) sits in collapsible sections below.
 */
export const MaskPanel = memo(function MaskPanel({
  selectedTakeId,
  compare = PREVIEW_COMPARE_OFF,
  onCompareChange,
  compareEnabled = false,
  cutControls,
  cutMaskValue,
  outlineEffect,
  outlineOnly = false,
  hasSelectedCut = false,
  cutLabel,
  onApplyOutlineEffect,
  onClearOutlineEffect,
  onBackgroundPicked,
  cutBackgroundOpacity,
  onCutBackgroundOpacityChange,
}: {
  selectedTakeId: string | null;
  /** Mask-tab before/after compare (preview-only, local editor
   *  state — src/lib/previewCompare.ts). Chips render only while
   *  the cut carries a background to compare against. */
  compare?: PreviewCompareState;
  onCompareChange?: (next: PreviewCompareState) => void;
  compareEnabled?: boolean;
  /** Per-cut mask controls (toggle / pair) built by the
   *  editor, which owns the EDL — rendered here as the "This
   *  cut" collapsible section, same element as the selected-cut
   *  panel on the timeline. */
  cutControls?: React.ReactNode;
  /** "Masked" / "Original" for the selected cut, shown on the
   *  This cut section row. */
  cutMaskValue?: string;
  /** Selected cut's outline override: a config = this effect,
   *  null = explicit none on this cut, undefined = inherit the
   *  take. With no cut selected the editor passes the shared
   *  effect when every cut agrees, so All-cuts state still reads. */
  outlineEffect?: PersonRenderConfig | null;
  /** True when the selected cut renders its effect over the
   *  original room (background untouched). */
  outlineOnly?: boolean;
  hasSelectedCut?: boolean;
  /** e.g. "Cut 3" — named in the outline scope row. */
  cutLabel?: string;
  /** Write maskEffect on this cut or every cut (background
   *  untouched); null config = explicit none. Editor commits. */
  onApplyOutlineEffect?: (
    config: PersonRenderConfig | null,
    scope: 'cut' | 'all',
  ) => void;
  /** Drop the override entirely — back to inheriting the take. */
  onClearOutlineEffect?: (scope: 'cut' | 'all') => void;
  /** Latest intent wins (2026-12-30 decoupling): a plate pick or
   *  mask switch-on fires this with the affected take ids; the
   *  editor clears outlineOnly + lifts maskEnabled:false on
   *  those takes' cuts (keeping maskEffect, which now renders
   *  over the picked plate). */
  onBackgroundPicked?: (takeIds: readonly string[]) => void;
  /** Selected cut's background-opacity override 0..1;
   *  undefined = inherit the take plate's opacity. The editor
   *  owns the EDL field (EdlSegment.backgroundOpacity). */
  cutBackgroundOpacity?: number;
  /** Write the cut override; undefined clears it back to
   *  inheriting the take. An explicit 1 is kept (forces an
   *  opaque plate over a faded take). */
  onCutBackgroundOpacityChange?: (value: number | undefined) => void;
}) {
  const studio = useStudio();
  const [scope, setScope] = useState<'selected' | 'all'>('selected');
  const [note, setNote] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [hexDraft, setHexDraft] = useState('');
  // Fine-edge controls stay behind a nested disclosure inside
  // the Edge section.
  const [edgeDetailOpen, setEdgeDetailOpen] = useState(false);
  // Background-type picker (Poster / Ambient / Yours). Null =
  // follow the plate already on the take; tapping a type only
  // browses that shelf until a plate is picked.
  // Tagged with the take it was picked for, so selecting a
  // different cut falls back to that take's own plate type.
  const [categoryOverride, setCategoryOverride] = useState<{
    takeId: string | null;
    category: 'poster' | 'ambient' | 'yours';
  } | null>(null);
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({});
  // Outline first (2026-12-26): background replacement starts
  // collapsed below the outline picker; outline scope defaults to
  // the selected cut, falling back to every cut.
  const [backgroundOpen, setBackgroundOpen] = useState(false);
  const [outlineScope, setOutlineScope] = useState<'cut' | 'all'>('cut');
  const toggleSection = (id: string) => {
    hapticSelection();
    setOpenSections((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const selectedTake = studio.takes.find((t) => t.id === selectedTakeId);
  const current = sanitizeTakeBackground((selectedTake ?? studio.takes[0])?.background);
  // Mask precompute for the targeted take lives in the
  // MaskProgressWatcher/Status leaves (top of file): autoStart
  // there covers reopening a project whose background is on but
  // whose mask cache is missing (evicted / new device), and
  // progress ticks re-render only those leaves, not this panel.
  const maskTake = selectedTake ?? studio.takes[0];
  const applyToAll = scope === 'all' || !selectedTake;

  // Last poster config seen in this panel session: switching to
  // a location / video / photo / None and back to a poster keeps
  // animate/speed (and every other poster tweak) instead of
  // resetting to defaults.
  const lastPosterRef = useRef<NonNullable<TakeBackground['poster']> | null>(null);
  useEffect(() => {
    if (current?.kind === 'poster' && current.poster) lastPosterRef.current = current.poster;
  }, [current]);
  // Read at tap time (tile/pick handlers only), never during render.
  const posterForPlate = () =>
    current?.poster ?? lastPosterRef.current ?? DEFAULT_POSTER_ANIMATION;
  // Missing user plate (QA P1-6): a deleted My Video/Photo/
  // Poster file used to render a silent near-black gradient.
  // Check the file and say so; export stops on it too.
  const userPlateUri = isUserPlate(current) ? current?.uri : undefined;
  const userPlateMissing = useMemo(() => {
    if (!userPlateUri) return false;
    try {
      return !new File(userPlateUri).exists;
    } catch {
      return true;
    }
  }, [userPlateUri]);
  const reducedMotion = useReducedMotion();
  // Animate-off is DEFERRED until the morph lands: patching
  // animate:false immediately would swap a loop plate's payload
  // to the still poster frame mid-morph (frame jump, no settle).
  // While pending, the switch shows the target state, the stored
  // config still says on, and the live morph amount freezes the
  // plate onto its poster frame; then the patch lands on the
  // same frame. Leaving the panel mid-morph flushes the patch
  // first, then clears the held morph amount.
  const [pendingAnimate, setPendingAnimate] = useState<boolean | null>(null);
  const pendingOffPatchRef = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      pendingOffPatchRef.current?.();
      pendingOffPatchRef.current = null;
      cancelPosterAnimationMorph();
    },
    [],
  );

  const apply = (background: TakeBackground | null) => {
    cancelPosterAnimationMorph();
    // A plate switch inside the morph-off window keeps the off
    // choice on the new plate instead of resurrecting animate.
    if (pendingOffPatchRef.current && background?.kind === 'poster') {
      background = {
        ...background,
        poster: {
          ...(background.poster ?? DEFAULT_POSTER_ANIMATION),
          animate: false,
        },
      };
    }
    pendingOffPatchRef.current = null;
    setPendingAnimate(null);
    setNote(null);
    studio.applyTakeBackground(applyToAll ? 'all' : [selectedTake.id], background);
    // Plate pick = latest intent: the picked plate must show,
    // not stay hidden behind an outline-only cut / suppressed
    // cut. Switching the mask OFF (background null) is not a
    // pick and fires nothing.
    if (background) notifyBackgroundPicked();
  };
  const notifyBackgroundPicked = () =>
    onBackgroundPicked?.(
      applyToAll ? studio.takes.map((t) => t.id) : selectedTake ? [selectedTake.id] : [],
    );
  /** Mask-stack edits (edge / light match / composite)
   *  patch each target take's OWN mask via applyTakeEffects — NOT
   *  the legacy background function form, which returned null for
   *  plate-less takes and silently dropped the edit from their
   *  dormant stack under apply-to-all (the settings were missing
   *  when a plate was later added). Plate-kind edits stay on
   *  patchKind/patchPoster below. */
  const patchMask = (patch: Partial<TakeMaskSettings>) =>
    studio.applyTakeEffects(applyToAll ? 'all' : [selectedTake!.id], (take) => ({
      mask: { ...resolveTakeEffects(take).mask, ...patch },
    }));
  /** Person-effect edits, same dormant-stack discipline. */
  const patchEffect = (
    personEffect: PersonRenderConfig | null,
    personEffectLayers?: PersonEffectLayer[] | null,
  ) =>
    studio.applyTakeEffects(applyToAll ? 'all' : [selectedTake!.id], {
      personEffect,
      ...(personEffectLayers !== undefined ? { personEffectLayers } : {}),
    });
  /** Single-effect edit that must not destroy another take's
   *  layer stack under apply-to-all: stacked takes get the edit
   *  on their first layer, unstacked takes the plain effect. */
  const patchEffectSingle = (render: PersonRenderConfig) =>
    studio.applyTakeEffects(applyToAll ? 'all' : [selectedTake!.id], (take) => {
      const layers = resolveTakeEffects(take).personEffectLayers;
      return layers
        ? {
            personEffect: render,
            personEffectLayers: layers.map((layer, i) =>
              i === 0 ? { ...layer, render } : layer),
          }
        : { personEffect: render };
    });
  const patchPoster = (patch: Partial<NonNullable<TakeBackground['poster']>>) =>
    studio.applyTakeBackground(applyToAll ? 'all' : [selectedTake!.id], (take) => {
      const bg = sanitizeTakeBackground(take.background);
      if (!bg || bg.kind !== 'poster') return bg ?? null;
      return { ...bg, poster: { ...(bg.poster ?? DEFAULT_POSTER_ANIMATION), ...patch } };
    });

  /** Colour/effect edits patch only takes already on that kind
   *  (scope 'all' with mixed plates must not stamp e.g. a solid
   *  colour onto a location background). */
  const patchKind = (kind: TakeBackground['kind'], patch: Partial<TakeBackground>) =>
    studio.applyTakeBackground(applyToAll ? 'all' : [selectedTake!.id], (take) => {
      const bg = sanitizeTakeBackground(take.background);
      if (!bg || bg.kind !== kind) return bg ?? null;
      return { ...bg, ...patch };
    });

  /** Background-opacity slider: patch each target take's own
   *  plate fade (TakeBackground.backgroundOpacity). Sparse —
   *  sliding back to 100% drops the field, so an untouched
   *  take stores and requests exactly what it always did.
   *  Plate-less takes have nothing to fade and are left
   *  alone. A per-cut override (editor prop below) wins over
   *  this value for that cut. */
  const patchBackgroundOpacity = (value: number) =>
    studio.applyTakeBackground(applyToAll ? 'all' : [selectedTake!.id], (take) => {
      const bg = sanitizeTakeBackground(take.background);
      if (!bg) return null;
      const next = { ...bg };
      const rounded = Math.round(Math.min(1, Math.max(0, value)) * 100) / 100;
      if (rounded >= 1) delete next.backgroundOpacity;
      else next.backgroundOpacity = rounded;
      return next;
    });

  /** Edge-detail slider: patch each target take's OWN sparse
   *  detail (sliding back to a default drops the field; Reset
   *  clears the whole object back to absent = spec defaults). */
  const patchEdgeDetail = (key: EdgeDetailKey, value: number) =>
    studio.applyTakeEffects(applyToAll ? 'all' : [selectedTake!.id], (take) => {
      const mask = resolveTakeEffects(take).mask;
      return {
        mask: {
          ...mask,
          edgeDetail: withEdgeDetailValue(
            mask.edgeDetail, key, Math.round(value * 100) / 100),
        },
      };
    });
  const resetEdgeDetail = () => patchMask({ edgeDetail: undefined });
  const patchComposite = (key: CompositeMatchKey, value: number) =>
    studio.applyTakeEffects(applyToAll ? 'all' : [selectedTake!.id], (take) => {
      const mask = resolveTakeEffects(take).mask;
      return {
        mask: {
          ...mask,
          composite: withCompositeMatchValue(
            mask.composite, key, Math.round(value * 100) / 100),
        },
      };
    });
  // Reset = the subtle defaults, stamped explicitly (opted
  // in). Absent composite means OFF for pre-existing projects
  // (QA P1-5), so reset must never write undefined.
  const resetComposite = () => patchMask({ composite: newBackgroundComposite() });

  const base = {
    edge: current?.edge ?? DEFAULT_EDGE,
    lightMatch: current?.lightMatch ?? DEFAULT_LIGHT_MATCH,
    // Switching plates keeps the pro edge tweaks.
    ...(current?.edgeDetail ? { edgeDetail: current.edgeDetail } : {}),
    // Switching plates keeps the compositing match state
    // (incl. legacy absent = off). A FIRST background stamps
    // the subtle defaults explicitly — new work defaults ON,
    // stored work is untouched (QA P1-5; applyTakeEffectsToTake
    // stamps per-take too, since the value form is a template).
    ...(current
      ? current.composite
        ? { composite: current.composite }
        : {}
      : { composite: newBackgroundComposite() }),
    // Switching plates keeps the plate fade.
    ...(current?.backgroundOpacity !== undefined
      ? { backgroundOpacity: current.backgroundOpacity }
      : {}),
    // Switching plates keeps the Poster Mode person style.
    ...(current?.render ? { render: current.render } : {}),
    ...(current?.renderLayers ? { renderLayers: current.renderLayers } : {}),
  };
  // Stable tile picks (perf): memoised tiles need an onPick that
  // does not change identity every panel render, but a pick must
  // apply with the LATEST plate state (base/current/poster config
  // above). One latest-ref dispatcher, refreshed after every
  // commit, behind stable useCallback wrappers per tile kind.
  type TilePickAction =
    | { type: 'location'; entry: BackgroundCatalogEntry }
    | { type: 'poster'; entry: BackgroundCatalogEntry }
    | { type: 'clip'; takeId: string }
    | { type: 'gradient-preset'; preset: (typeof GRADIENT_PRESETS)[number] }
    | { type: 'solid' }
    | { type: 'gradient' }
    | { type: 'blurred' }
    | { type: 'transparent' };
  const tilePickRef = useRef<(action: TilePickAction) => void>(() => {});
  useEffect(() => {
    tilePickRef.current = (action) => {
      switch (action.type) {
        case 'location':
          apply({ kind: 'location', locationId: action.entry.id, ...base });
          break;
        case 'poster':
          apply({
            kind: 'poster',
            posterId: action.entry.id,
            ...base,
            poster: posterForPlate(),
          });
          break;
        case 'clip':
          apply({ kind: 'clip', sourceTakeId: action.takeId, ...base });
          break;
        case 'gradient-preset':
          patchKind('gradient', {
            gradientStart: action.preset.start,
            gradientEnd: action.preset.end,
            gradientDirection: action.preset.direction,
          });
          // A preset tile is a plate pick too (latest intent).
          notifyBackgroundPicked();
          break;
        case 'solid':
          apply({
            kind: 'solid',
            color: current?.kind === 'solid' ? current.color : DEFAULT_SOLID_COLOR,
            ...base,
          });
          break;
        case 'gradient':
          apply({
            kind: 'gradient',
            gradientStart:
              current?.kind === 'gradient' ? current.gradientStart : DEFAULT_GRADIENT_START,
            gradientEnd:
              current?.kind === 'gradient' ? current.gradientEnd : DEFAULT_GRADIENT_END,
            gradientDirection:
              current?.kind === 'gradient'
                ? current.gradientDirection
                : DEFAULT_GRADIENT_DIRECTION,
            ...base,
          });
          break;
        case 'blurred':
          apply({
            kind: 'blurred',
            blurAmount: current?.kind === 'blurred' ? current.blurAmount : DEFAULT_BLUR_AMOUNT,
            dimAmount: current?.kind === 'blurred' ? current.dimAmount : DEFAULT_DIM_AMOUNT,
            ...base,
            // Person stays as filmed against their own room.
            lightMatch: current?.kind === 'blurred' ? base.lightMatch : 0,
          });
          break;
        case 'transparent':
          apply({
            kind: 'transparent',
            color:
              current?.kind === 'transparent' ? current.color : DEFAULT_TRANSPARENT_FALLBACK,
            ...base,
          });
          break;
      }
    };
  });
  const pickLocationTile = useCallback(
    (entry: BackgroundCatalogEntry) => tilePickRef.current({ type: 'location', entry }),
    [],
  );
  const pickPosterTile = useCallback(
    (entry: BackgroundCatalogEntry) => tilePickRef.current({ type: 'poster', entry }),
    [],
  );
  const pickClipTile = useCallback(
    (takeId: string) => tilePickRef.current({ type: 'clip', takeId }),
    [],
  );
  const pickGradientPresetTile = useCallback(
    (preset: (typeof GRADIENT_PRESETS)[number]) =>
      tilePickRef.current({ type: 'gradient-preset', preset }),
    [],
  );
  const pickSolidTile = useCallback(() => tilePickRef.current({ type: 'solid' }), []);
  const pickGradientTile = useCallback(() => tilePickRef.current({ type: 'gradient' }), []);
  const pickBlurredTile = useCallback(() => tilePickRef.current({ type: 'blurred' }), []);
  const pickTransparentTile = useCallback(
    () => tilePickRef.current({ type: 'transparent' }),
    [],
  );

  // Layered person effects (<= 3): the picker edits the SELECTED
  // layer; a stack equivalent to one legacy effect collapses back
  // to render-only storage (byte-identical legacy payload).
  const [selectedLayer, setSelectedLayer] = useState(0);
  const effectLayers = effectivePersonEffectLayers(current?.render, current?.renderLayers);
  const layerIndex = Math.min(selectedLayer, Math.max(0, effectLayers.length - 1));
  const commitLayers = (next: PersonEffectLayer[] | undefined) => {
    if (!next || next.length === 0) {
      patchEffect(null, null);
      setSelectedLayer(0);
      return;
    }
    if (isLegacyEquivalentStack(next)) {
      patchEffect(next[0].render, null);
      setSelectedLayer(0);
      return;
    }
    patchEffect(next[0].render, next);
  };
  const addLayer = () => {
    if (effectLayers.length >= MAX_PERSON_EFFECT_LAYERS) return;
    const seed =
      effectLayers[layerIndex]?.render ?? PERSON_RENDER_DEFAULTS.stencil;
    const next = withAddedPersonEffectLayer(effectLayers, {
      render: { ...seed, posterizePalette: [...seed.posterizePalette] },
      opacity: effectLayers.length === 0 ? 1 : 0.6,
      blend: 'normal',
    });
    hapticSelection();
    commitLayers(next);
    setSelectedLayer(next.length - 1);
  };

  /** Effect tile: Natural clears `render`; other modes keep every
   *  colour/param already picked (the config is fully resolved, so
   *  switching back restores that mode's tweaks) — only the shared
   *  tone curve (contrast/softness) resets to the target mode's
   *  default, so e.g. Stencil's hard contrast doesn't follow into
   *  Duotone. Levels stay with the posterize palette. */
  const setRenderMode = (mode: PersonRenderMode) => {
    const hasStack = !!current?.renderLayers;
    if (mode === 'normal') {
      // Natural on a layer removes that layer; on the legacy
      // single effect it clears the effect entirely.
      if (hasStack) commitLayers(withoutPersonEffectLayer(effectLayers, layerIndex));
      else patchEffect(null, null);
      return;
    }
    const defaults = PERSON_RENDER_DEFAULTS[mode];
    const baseRender = effectLayers[layerIndex]?.render ?? current?.render;
    const render: PersonRenderConfig = {
      ...defaults,
      ...(baseRender ?? {}),
      contrast: defaults.contrast,
      softness: defaults.softness,
      mode,
    };
    if (hasStack) {
      commitLayers(withPatchedPersonEffectLayer(effectLayers, layerIndex, { render }));
    } else {
      patchEffectSingle(render);
    }
  };
  const patchRender = (patch: Partial<PersonRenderConfig>) => {
    const layer = effectLayers[layerIndex];
    if (!layer) return;
    const render = { ...layer.render, ...patch };
    if (current?.renderLayers) {
      commitLayers(withPatchedPersonEffectLayer(effectLayers, layerIndex, { render }));
    } else {
      patchEffectSingle(render);
    }
  };
  // Enable switch: a plate on the take IS the mask being on.
  // Turning off clears the plate but keeps the take's mask /
  // effect stack dormant (applyTakeEffects contract), and the
  // plate itself is remembered for this panel session so
  // turning back on restores exactly what was there. Turning
  // on with nothing remembered starts on the first poster.
  const enabled = !!current;
  const enabledCount = studio.takes.filter((t) =>
    sanitizeTakeBackground(t.background),
  ).length;
  // Collapsed-row value names the live plate ("On · Acid Rave").
  const plateName = plateNameFor(
    current,
    current?.kind === 'clip'
      ? studio.takes.find((t) => t.id === current.sourceTakeId)?.displayName
      : undefined,
  );
  const lastPlateByTakeRef = useRef<Record<string, TakeBackground>>({});
  useEffect(() => {
    if (current && maskTake) lastPlateByTakeRef.current[maskTake.id] = current;
  }, [current, maskTake]);
  const category: 'poster' | 'ambient' | 'yours' =
    (categoryOverride?.takeId === selectedTakeId
      ? categoryOverride.category
      : null) ??
    (current?.kind === 'location'
      ? 'ambient'
      : current &&
          (current.uri ||
            current.kind === 'video' ||
            current.kind === 'photo' ||
            current.kind === 'clip')
        ? 'yours'
        : 'poster');
  // Ambient warm-up, gated (perf): prepareBundledBackgroundAssets
  // materialises every ambient location video (both orientations).
  // It used to run on panel mount — opening the Mask tab for an
  // outline effect paid for the whole ambient catalog. Now it runs
  // only once the user actually opens Background replacement on
  // the Ambient shelf (cached/deduped, so re-opens are free);
  // picking a plate before it lands still resolves on demand via
  // bundledAssetUriSync + the version-bump rebuild.
  useEffect(() => {
    if (backgroundOpen && category === 'ambient') {
      void prepareBundledBackgroundAssets();
    }
  }, [backgroundOpen, category]);
  const setMaskEnabled = (next: boolean) => {
    hapticSelection();
    const targets = applyToAll
      ? studio.takes
      : selectedTake
        ? [selectedTake]
        : [];
    if (!next) {
      for (const take of targets) {
        const plate = sanitizeTakeBackground(take.background);
        if (plate) lastPlateByTakeRef.current[take.id] = plate;
      }
      apply(null);
      return;
    }
    cancelPosterAnimationMorph();
    pendingOffPatchRef.current = null;
    setPendingAnimate(null);
    setNote(null);
    const remembered = lastPlateByTakeRef.current;
    const fallback: TakeBackground = HQ_POSTER_BACKGROUNDS[0]
      ? {
          kind: 'poster',
          posterId: HQ_POSTER_BACKGROUNDS[0].id,
          ...base,
          poster: posterForPlate(),
        }
      : { kind: 'location', locationId: LOCATION_BACKGROUNDS[0]?.id, ...base };
    studio.applyTakeEffects(applyToAll ? 'all' : [selectedTake!.id], (take) => ({
      // Takes already on keep their plate; the rest restore
      // their remembered plate or start on the fallback.
      background:
        sanitizeTakeBackground(take.background) ??
        remembered[take.id] ??
        (selectedTake ? remembered[selectedTake.id] : undefined) ??
        fallback,
    }));
    // Switch-on is a plate pick too (latest intent wins).
    onBackgroundPicked?.(targets.map((t) => t.id));
  };
  // Person scale / position for the targeted take(s): the
  // take's own transform when set, else the project framing.
  // Sliders write a per-take transform (every take when the
  // scope is All); Reset drops it back to the project framing.
  const personTransform: PersonTransform = maskTake?.personTransform ?? {
    scale: studio.framing.personScale,
    offsetX: studio.framing.personOffsetX,
    offsetY: studio.framing.personOffsetY,
  };
  const patchPersonTransform = (patch: Partial<PersonTransform>) => {
    const next = { ...personTransform, ...patch };
    const targets = applyToAll ? studio.takes : selectedTake ? [selectedTake] : [];
    for (const take of targets) studio.updateTake(take.id, { personTransform: next });
  };
  const resetPersonTransform = () => {
    hapticSelection();
    const targets = applyToAll ? studio.takes : selectedTake ? [selectedTake] : [];
    for (const take of targets) {
      studio.updateTake(take.id, { personTransform: undefined });
    }
  };
  const edgeDetail = resolvedEdgeDetail(current?.edgeDetail, current?.lightMatch);
  const composite = resolvedCompositeMatch(current?.composite);
  const effectLabel =
    PERSON_RENDER_MODE_META.find(
      (m) => m.mode === effectLayers[layerIndex]?.render.mode,
    )?.label ?? 'Natural';

  const pick = async (kind: 'video' | 'photo' | 'poster') => {
    if (picking) return;
    setPicking(true);
    try {
      const result = await pickBackgroundMedia(kind === 'video' ? 'video' : 'image');
      if (result.status === 'denied') {
        hapticError();
        setNote('Photo access is off — allow it in Settings to pick your own background.');
        return;
      }
      if (result.status !== 'picked') return;
      apply({
        kind,
        uri: result.uri,
        ...(result.name ? { name: result.name } : {}),
        ...base,
        ...(kind === 'poster' ? { poster: posterForPlate() } : {}),
      });
      hapticSuccess();
    } catch {
      hapticError();
      setNote('Could not load that file — try another.');
    } finally {
      setPicking(false);
    }
  };

  if (studio.takes.length === 0) {
    return <Text style={styles.caption}>Record a take first — Mask cuts you out of it.</Text>;
  }

  const checkerTile = (
    <View style={[styles.tileFill, styles.checkerWrap]}>
      {Array.from({ length: 24 }, (_, i) => (
        <View
          key={i}
          style={[
            styles.checkerCell,
            { backgroundColor: (i + Math.floor(i / 4)) % 2 === 0 ? '#D9D9DE' : '#73737A' },
          ]}
        />
      ))}
    </View>
  );
  const swatchRow = (
    selectedColor: string | undefined,
    onPick: (color: string) => void,
    label: string,
  ) => (
    <View style={styles.swatchRow}>
      {SOLID_SWATCHES.map((color) => (
        <Pressable
          key={color}
          onPress={() => {
            if (color !== selectedColor) hapticSelection();
            onPick(color);
          }}
          accessibilityRole="button"
          accessibilityLabel={`${label} ${color}`}
          accessibilityState={{ selected: color === selectedColor }}
          style={[
            styles.swatch,
            { backgroundColor: color },
            color === selectedColor && styles.swatchSelected,
          ]}
        />
      ))}
    </View>
  );
  const clipSourceMissing =
    current?.kind === 'clip' &&
    !studio.takes.some((t) => t.id === current.sourceTakeId);

  // Collapsed-by-default secondary sections: the resting
  // panel is enable + scope + background type + plates +
  // compare; edge/position/effect/light/motion/more/quality
  // are one tap in, value shown on the row.
  const sectionHeader = (id: string, label: string, value?: string) => (
    <Pressable
      onPress={() => toggleSection(id)}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: !!openSections[id] }}
      style={styles.disclosureRow}>
      <Text style={styles.sliderLabel}>{label}</Text>
      <View style={styles.disclosureValue}>
        {value ? <Text style={styles.sliderValue}>{value}</Text> : null}
        <Ionicons
          name={openSections[id] ? 'chevron-up' : 'chevron-down'}
          size={16}
          color={colors.labelSecondary}
        />
      </View>
    </Pressable>
  );

  const cutSection = cutControls ? (
    <>
      {sectionHeader('cut', 'This cut', cutMaskValue)}
      {openSections.cut ? cutControls : null}
    </>
  ) : null;

  const effectiveOutlineScope: 'cut' | 'all' = hasSelectedCut ? outlineScope : 'all';
  const outlineStateLabel =
    outlineEffect === null
      ? 'None on this cut'
      : outlineEffect
        ? (OUTLINE_META_BY_MODE.get(outlineEffect.mode)?.label ??
          outlineEffect.mode)
        : 'Inherits take';

  return (
    <View>
      <MaskProgressWatcher
        takeId={maskTake?.id ?? null}
        takeUri={maskTake?.uri ?? null}
        autoStart={!!current || outlineOnly || !!outlineEffect}
      />
      {/* Primary: outline effects over the original room. */}
      <Text style={styles.outlineTitle}>Mask effects</Text>
      <Text style={styles.caption}>
        Artistic, outline and clone effects on you — over your background when one is on,
        room untouched when it is not.
        {outlineEffect !== undefined ? ` Now: ${outlineStateLabel}.` : ''}
      </Text>
      {/* Mask status/retry for outline-only (and orphan-effect)
          cuts too: these need the mask with no plate on, and the
          background section below starts collapsed — without
          this the prep state was invisible and unretryable. The
          background section keeps its own copy while open. */}
      {(outlineOnly || outlineEffect) && !(backgroundOpen && current) ? (
        <MaskProgressStatus takeId={maskTake?.id ?? null} takeUri={maskTake?.uri ?? null} />
      ) : null}
      {hasSelectedCut ? (
        <SegmentedControl<'cut' | 'all'>
          options={[
            { value: 'cut', label: cutLabel ? `This cut · ${cutLabel}` : 'This cut' },
            { value: 'all', label: 'All cuts' },
          ]}
          value={outlineScope}
          onChange={(v) => setOutlineScope(v === 'all' ? 'all' : 'cut')}
          accessibilityLabel="Apply mask effect to"
        />
      ) : (
        <Text style={styles.caption}>
          Tap a cut to style just that one — picks apply to all cuts for now.
        </Text>
      )}
      <View style={styles.outlineGrid}>
        <Pressable
          onPress={() => {
            if (outlineEffect !== null) hapticSelection();
            onApplyOutlineEffect?.(null, effectiveOutlineScope);
          }}
          accessibilityRole="button"
          accessibilityLabel={`No mask effect, ${effectiveOutlineScope === 'all' ? 'all cuts' : 'this cut'}`}
          accessibilityState={{ selected: outlineEffect === null }}
          style={[
            styles.outlineTile,
            outlineEffect === null && styles.outlineTileSelected,
          ]}>
          <Ionicons
            name="ban-outline"
            size={20}
            color={outlineEffect === null ? colors.accent : colors.labelSecondary}
          />
          <Text
            style={[
              styles.outlineTileLabel,
              outlineEffect === null && styles.outlineTileLabelSelected,
            ]}
            numberOfLines={1}>
            None
          </Text>
        </Pressable>
      </View>
      {MASK_TAB_EFFECT_GROUPS.map((group) => (
        <View key={group.title}>
          <Text style={styles.outlineGroupTitle}>{group.title}</Text>
          <View style={styles.outlineGrid}>
            {group.modes.map((mode) => {
              const meta = OUTLINE_META_BY_MODE.get(mode);
              return (
                <MaskEffectTile
                  key={mode}
                  mode={mode}
                  label={meta?.label ?? mode}
                  blurb={meta?.blurb ?? ''}
                  selected={outlineEffect?.mode === mode}
                  scope={effectiveOutlineScope}
                  onApply={onApplyOutlineEffect}
                />
              );
            })}
          </View>
        </View>
      ))}
      {outlineEffect !== undefined && onClearOutlineEffect ? (
        <Pressable
          onPress={() => {
            hapticSelection();
            onClearOutlineEffect(effectiveOutlineScope);
          }}
          accessibilityRole="button"
          accessibilityLabel={`Clear outline override, ${effectiveOutlineScope === 'all' ? 'all cuts' : 'this cut'} inherit the take`}
          style={styles.resetRow}>
          <Text style={styles.resetLabel}>
            Clear override — inherit take ({outlineStateLabel})
          </Text>
        </Pressable>
      ) : null}

      {/* Secondary: background replacement, collapsed by default. */}
      <Pressable
        onPress={() => {
          hapticSelection();
          setBackgroundOpen((open) => !open);
        }}
        accessibilityRole="button"
        accessibilityLabel="Background replacement"
        accessibilityState={{ expanded: backgroundOpen }}
        style={styles.disclosureRow}>
        <Text style={styles.sliderLabel}>Background replacement</Text>
        <View style={styles.disclosureValue}>
          <Text style={[styles.sliderValue, styles.disclosurePlateName]} numberOfLines={1}>
            {enabled ? (plateName ? `On · ${plateName}` : 'On') : 'Off'}
          </Text>
          <Ionicons
            name={backgroundOpen ? 'chevron-up' : 'chevron-down'}
            size={16}
            color={colors.labelSecondary}
          />
        </View>
      </Pressable>
      {backgroundOpen ? (
        <>
      {/* Enable, scope, background type, plates, compare. */}
      <View style={styles.enableRow}>
        <View style={styles.enableText}>
          <Text style={styles.enableLabel}>Mask</Text>
          <Text style={styles.caption}>
            {enabled
              ? applyToAll && enabledCount < studio.takes.length
                ? `On for ${enabledCount} of ${studio.takes.length} takes`
                : applyToAll
                  ? 'On for every take'
                  : 'On for this take'
              : 'Cut yourself out over a new background'}
          </Text>
        </View>
        <Switch
          value={enabled}
          onValueChange={setMaskEnabled}
          trackColor={{ true: colors.accent, false: colors.elevated }}
          accessibilityLabel="Mask"
        />
      </View>
      {selectedTake ? (
        <SegmentedControl<'selected' | 'all'>
          options={[
            { value: 'selected', label: 'This take' },
            { value: 'all', label: 'All takes' },
          ]}
          value={scope}
          onChange={(v) => setScope(v === 'all' ? 'all' : 'selected')}
          accessibilityLabel="Apply mask changes to"
        />
      ) : (
        <Text style={styles.caption}>Tap a cut to target one take — changes apply to all takes for now.</Text>
      )}

      {current ? (
        <>
          <View style={styles.categoryRow}>
          <SegmentedControl<'poster' | 'ambient' | 'yours'>
            options={[
              { value: 'poster', label: 'Poster' },
              { value: 'ambient', label: 'Ambient' },
              { value: 'yours', label: 'Yours' },
            ]}
            value={category}
            onChange={(category) => setCategoryOverride({ takeId: selectedTakeId, category })}
            accessibilityLabel="Background type"
          />
          </View>
          {category === 'ambient' ? (
            <>
      <View style={styles.grid}>
        {LOCATION_BACKGROUNDS.map((entry) => (
          <CatalogBackgroundTile
            key={entry.id}
            entry={entry}
            selected={current?.kind === 'location' && current.locationId === entry.id}
            onPick={pickLocationTile}
          />
        ))}
      </View>
            </>
          ) : category === 'poster' ? (
            <>
      {/* Every named poster, sectioned by set: shader stills
          (HQ / poster art / photo / graphic), then pre-rendered
          loops (animated / HQ). Thumbnail = vertical still;
          wide projects render the horizontal variant. */}
      {(
        [
          { title: 'HQ posters', entries: HQ_POSTER_BACKGROUNDS, loop: false },
          { title: 'Poster art', entries: POSTER_ART_BACKGROUNDS, loop: false },
          { title: 'Photo posters', entries: PHOTO_POSTER_BACKGROUNDS, loop: false },
          { title: 'Graphic posters', entries: GRAPHIC_POSTER_BACKGROUNDS, loop: false },
          { title: 'Animated loops', entries: ANIMATED_LOOP_BACKGROUNDS, loop: true },
          { title: 'HQ loops', entries: ANIMATED_POSTER_BACKGROUNDS, loop: true },
        ] as const
      ).map((section) => (
        <View key={section.title}>
          <Text style={styles.label}>{section.title}</Text>
          <View style={styles.grid}>
            {section.entries.map((entry) => (
              <CatalogBackgroundTile
                key={entry.id}
                entry={entry}
                selected={current?.kind === 'poster' && !current.uri && current.posterId === entry.id}
                loop={section.loop}
                onPick={pickPosterTile}
              />
            ))}
          </View>
        </View>
      ))}

      <Text style={styles.label}>Moving posters</Text>
      <View style={styles.grid}>
        {POSTER_BACKGROUNDS.map((entry) => (
          <CatalogBackgroundTile
            key={entry.id}
            entry={entry}
            selected={current?.kind === 'poster' && !current.uri && current.posterId === entry.id}
            moving
            onPick={pickPosterTile}
          />
        ))}
      </View>

            </>
          ) : (
            <>
      <View style={styles.pickRow}>
        {(
          [
            { kind: 'video' as const, label: 'My Video', icon: 'videocam-outline' as const },
            { kind: 'photo' as const, label: 'Photo', icon: 'image-outline' as const },
            { kind: 'poster' as const, label: 'My Poster', icon: 'sparkles-outline' as const },
          ]
        ).map(({ kind, label, icon }) => {
          const selected = current?.kind === kind && !!current.uri;
          return (
            <Pressable
              key={kind}
              onPress={() => void pick(kind)}
              disabled={picking}
              accessibilityRole="button"
              accessibilityLabel={`Pick ${label} background`}
              accessibilityState={{ selected }}
              style={[styles.pickButton, selected && styles.pickButtonSelected]}>
              {selected && kind !== 'video' ? (
                <Image source={{ uri: current.uri }} style={styles.pickThumb} contentFit="cover" />
              ) : (
                <Ionicons name={icon} size={18} color={selected ? colors.accent : colors.label} />
              )}
              <Text style={styles.pickLabel} numberOfLines={1}>
                {selected && current.name ? current.name : label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <Text style={styles.caption}>
        Or use another take as the video behind you.
      </Text>
      <View style={styles.grid}>
        {studio.takes.map((take, index) => (
          <ClipBackgroundTile
            key={`clip-${take.id}`}
            takeId={take.id}
            label={take.displayName ?? `Take ${take.seq ?? index + 1}`}
            selected={current?.kind === 'clip' && current.sourceTakeId === take.id}
            onPick={pickClipTile}
          />
        ))}
      </View>
      {clipSourceMissing ? (
        <Text style={styles.caption}>
          That take was deleted — pick another, or the original room shows.
        </Text>
      ) : null}
            </>
          )}
      {note ? <Text style={styles.caption}>{note}</Text> : null}
      {userPlateMissing ? (
        <Text style={styles.warning}>
          That file is missing — pick it again, or choose another background.
          Export will stop until it is replaced.
        </Text>
      ) : null}
      {current ? (
        <MaskProgressStatus takeId={maskTake?.id ?? null} takeUri={maskTake?.uri ?? null} />
      ) : null}

      {compareEnabled && onCompareChange ? (
        <>
          <View style={styles.compareRow}>
            {PREVIEW_COMPARE_CHIPS.map(({ value, label }) => {
              const selected = compare.mode === value;
              return (
                <Pressable
                  key={value}
                  onPress={() => {
                    hapticSelection();
                    onCompareChange(togglePreviewCompareChip(compare, value));
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`${label} compare`}
                  accessibilityState={{ selected }}
                  style={[styles.compareChip, selected && styles.compareChipSelected]}>
                  <Text style={[styles.compareChipLabel, selected && styles.compareChipLabelSelected]}>
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Text style={styles.caption}>
            {compare.mode === 'split'
              ? 'Drag on the preview to move the split — original left, masked right.'
              : compare.mode === 'matte'
                ? 'White is you, black is cut away. Hold the preview for the original.'
                : 'Hold the preview to see the original.'}
          </Text>
        </>
      ) : null}
          {/* Background opacity: fade the plate over your room.
              Take value (scope above); a selected cut can carry
              its own override below it. */}
          <PanelSlider
            label="Background opacity"
            value={current.backgroundOpacity ?? 1}
            defaultValue={1}
            format={(v) => (v >= 1 ? '100% · solid' : `${Math.round(v * 100)}%`)}
            onCommit={patchBackgroundOpacity}
          />
          <Text style={styles.caption}>
            Lower blends your room back in behind you — you stay sharp.
          </Text>
          {hasSelectedCut && onCutBackgroundOpacityChange ? (
            <>
              <PanelSlider
                label={cutLabel ? `Background · ${cutLabel} only` : 'Background · this cut only'}
                value={cutBackgroundOpacity ?? current.backgroundOpacity ?? 1}
                defaultValue={current.backgroundOpacity ?? 1}
                format={(v) =>
                  cutBackgroundOpacity === undefined
                    ? `${Math.round(v * 100)}% · take`
                    : `${Math.round(v * 100)}% · this cut`
                }
                onCommit={(v) =>
                  onCutBackgroundOpacityChange(
                    Math.round(Math.min(1, Math.max(0, v)) * 100) / 100,
                  )
                }
              />
              {cutBackgroundOpacity !== undefined ? (
                <Pressable
                  onPress={() => {
                    hapticSelection();
                    onCutBackgroundOpacityChange(undefined);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Clear background opacity override, this cut uses the take value"
                  style={styles.resetRow}>
                  <Text style={styles.resetLabel}>
                    Use take value for this cut
                  </Text>
                </Pressable>
              ) : null}
            </>
          ) : null}
          {/* Secondary: collapsible sections, one tap in. */}
          {cutSection}
          {sectionHeader(
            'edge',
            'Edge',
            current.edge !== 0 || current.edgeDetail ? 'Custom' : 'Auto',
          )}
          {openSections.edge ? (
            <>
              <PanelSlider
                label="Edge"
                value={current.edge}
                minimumValue={-2}
                maximumValue={2}
                step={0.05}
                defaultValue={DEFAULT_EDGE}
                format={(v) => (v === 0 ? 'Auto' : v < 0 ? `Tight ${Math.abs(v).toFixed(1)}` : `Soft ${v.toFixed(1)}`)}
                onCommit={(edge) => patchMask({ edge })}
              />
              <PanelSlider
                label="Feather"
                value={edgeDetail.soften}
                minimumValue={0}
                maximumValue={2}
                step={0.01}
                defaultValue={EDGE_DETAIL_DEFAULTS.soften}
                format={(v) => `${Math.round((v / 2) * 100)}%`}
                onCommit={(v) => patchEdgeDetail('soften', v)}
              />
              <PanelSlider
                label="Expand"
                value={-edgeDetail.contract}
                minimumValue={-2}
                maximumValue={2}
                step={0.05}
                defaultValue={0}
                format={(v) =>
                  v === 0
                    ? 'Auto'
                    : v > 0
                      ? `Expand ${v.toFixed(1)}px`
                      : `Contract ${Math.abs(v).toFixed(1)}px`
                }
                onCommit={(v) => patchEdgeDetail('contract', -v)}
              />
              <Text style={styles.caption}>
                Plain background + light on you = cleanest cut.
              </Text>
              <Pressable
                onPress={() => {
                  hapticSelection();
                  setEdgeDetailOpen((open) => !open);
                }}
                accessibilityRole="button"
                accessibilityLabel="Fine edge"
                accessibilityState={{ expanded: edgeDetailOpen }}
                style={styles.disclosureRow}>
                <Text style={styles.sliderLabel}>Fine edge</Text>
                <Ionicons
                  name={edgeDetailOpen ? 'chevron-up' : 'chevron-down'}
                  size={16}
                  color={colors.labelSecondary}
                />
              </Pressable>
              {edgeDetailOpen ? (
                <>
                  <PanelSlider
                    label="Decontaminate"
                    value={edgeDetail.decontaminate}
                    defaultValue={EDGE_DETAIL_DEFAULTS.decontaminate}
                    onCommit={(v) => patchEdgeDetail('decontaminate', v)}
                  />
                  <PanelSlider
                    label="Edge snap"
                    value={edgeDetail.snap}
                    defaultValue={EDGE_DETAIL_DEFAULTS.snap}
                    onCommit={(v) => patchEdgeDetail('snap', v)}
                  />
                  <PanelSlider
                    label="Light wrap"
                    value={edgeDetail.wrap}
                    defaultValue={defaultWrapForLightMatch(current.lightMatch)}
                    format={(v) =>
                      current.edgeDetail?.wrap === undefined && v === edgeDetail.wrap
                        ? `${Math.round(v * 100)}% · Auto`
                        : `${Math.round(v * 100)}%`
                    }
                    onCommit={(v) => patchEdgeDetail('wrap', v)}
                  />
                  <Pressable
                    onPress={() => {
                      if (!current.edgeDetail) return;
                      hapticSelection();
                      resetEdgeDetail();
                    }}
                    disabled={!current.edgeDetail}
                    accessibilityRole="button"
                    accessibilityLabel="Reset edge detail"
                    accessibilityState={{ disabled: !current.edgeDetail }}
                    style={styles.resetRow}>
                    <Text
                      style={[
                        styles.resetLabel,
                        !current.edgeDetail && styles.resetLabelDisabled,
                      ]}>
                      Reset edge
                    </Text>
                  </Pressable>
                </>
              ) : null}
            </>
          ) : null}
          {sectionHeader(
            'position',
            'Position & size',
            maskTake?.personTransform ? 'Custom' : 'Auto',
          )}
          {openSections.position ? (
            <>
              <PanelSlider
                label="Person size"
                value={personTransform.scale}
                minimumValue={0.2}
                maximumValue={1.6}
                step={0.01}
                defaultValue={1}
                format={(v) => `${Math.round(v * 100)}%`}
                onCommit={(scale) => patchPersonTransform({ scale })}
              />
              <PanelSlider
                label="Left / right"
                value={personTransform.offsetX}
                minimumValue={-0.4}
                maximumValue={0.4}
                step={0.01}
                defaultValue={0}
                format={(v) => (v === 0 ? 'Center' : `${v > 0 ? '+' : ''}${Math.round(v * 100)}%`)}
                onCommit={(offsetX) => patchPersonTransform({ offsetX })}
              />
              <PanelSlider
                label="Up / down"
                value={personTransform.offsetY}
                minimumValue={-0.4}
                maximumValue={0.4}
                step={0.01}
                defaultValue={0}
                format={(v) => (v === 0 ? 'Center' : `${v > 0 ? '+' : ''}${Math.round(v * 100)}%`)}
                onCommit={(offsetY) => patchPersonTransform({ offsetY })}
              />
              {maskTake?.personTransform ? (
                <Pressable
                  onPress={resetPersonTransform}
                  accessibilityRole="button"
                  accessibilityLabel="Reset person position and size"
                  style={styles.resetRow}>
                  <Text style={styles.resetLabel}>Reset person</Text>
                </Pressable>
              ) : null}
            </>
          ) : null}
      {current ? (
        <>
          {sectionHeader('effect', 'Effect', effectLabel)}
          {openSections.effect ? (
            <>
          <PersonEffectPicker
            render={effectLayers[layerIndex]?.render}
            takeUri={maskTake?.uri}
            takeDurationSeconds={maskTake?.durationSeconds}
            onSelectMode={setRenderMode}
            onPatch={patchRender}
          />
          {/* Layer stack: bottom first, tap to edit that layer in
              the picker above. Add duplicates the selected layer
              (then change its mode); reorder/remove/opacity/blend
              act on the selected layer. */}
          <Text style={styles.label}>
            Effect layers{effectLayers.length ? ` · ${effectLayers.length}/3` : ''}
          </Text>
          {effectLayers.map((layer, index) => {
            const meta = PERSON_RENDER_MODE_META.find((m) => m.mode === layer.render.mode);
            const selected = index === layerIndex;
            return (
              <View key={index} style={styles.layerRow}>
                <Pressable
                  onPress={() => {
                    hapticSelection();
                    setSelectedLayer(index);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`Edit layer ${index + 1}, ${meta?.label ?? layer.render.mode}`}
                  accessibilityState={{ selected }}
                  style={[styles.layerMain, selected && styles.layerMainSelected]}>
                  <Text style={styles.pickLabel}>
                    {index + 1}. {meta?.label ?? layer.render.mode}
                    {layer.blend !== 'normal' ? ` · ${layer.blend}` : ''}
                    {layer.opacity < 1 ? ` · ${Math.round(layer.opacity * 100)}%` : ''}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    hapticSelection();
                    commitLayers(withMovedPersonEffectLayer(effectLayers, index, 1));
                    setSelectedLayer(Math.min(effectLayers.length - 1, index + 1));
                  }}
                  disabled={index >= effectLayers.length - 1}
                  accessibilityRole="button"
                  accessibilityLabel={`Move layer ${index + 1} up`}
                  hitSlop={6}>
                  <Ionicons
                    name="chevron-up"
                    size={18}
                    color={index >= effectLayers.length - 1 ? colors.hairline : colors.labelSecondary}
                  />
                </Pressable>
                <Pressable
                  onPress={() => {
                    hapticSelection();
                    commitLayers(withMovedPersonEffectLayer(effectLayers, index, -1));
                    setSelectedLayer(Math.max(0, index - 1));
                  }}
                  disabled={index === 0}
                  accessibilityRole="button"
                  accessibilityLabel={`Move layer ${index + 1} down`}
                  hitSlop={6}>
                  <Ionicons
                    name="chevron-down"
                    size={18}
                    color={index === 0 ? colors.hairline : colors.labelSecondary}
                  />
                </Pressable>
                <Pressable
                  onPress={() => {
                    hapticSelection();
                    commitLayers(withoutPersonEffectLayer(effectLayers, index));
                    setSelectedLayer(0);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`Remove layer ${index + 1}`}
                  hitSlop={6}>
                  <Ionicons name="trash-outline" size={17} color={colors.labelSecondary} />
                </Pressable>
              </View>
            );
          })}
          {effectLayers.length < MAX_PERSON_EFFECT_LAYERS ? (
            <Pressable
              onPress={addLayer}
              accessibilityRole="button"
              accessibilityLabel="Add effect layer"
              style={styles.addLayerRow}>
              <Ionicons name="add-circle-outline" size={18} color={colors.accent} />
              <Text style={styles.resetLabel}>Add layer</Text>
            </Pressable>
          ) : null}
          {effectLayers[layerIndex] && current.renderLayers ? (
            <>
              <PanelSlider
                label={`Layer ${layerIndex + 1} opacity`}
                value={effectLayers[layerIndex].opacity}
                defaultValue={1}
                onCommit={(opacity) =>
                  commitLayers(
                    withPatchedPersonEffectLayer(effectLayers, layerIndex, { opacity }),
                  )
                }
              />
              <SegmentedControl<PersonEffectBlend>
                options={PERSON_EFFECT_BLENDS.map((blend) => ({
                  value: blend,
                  label: blend[0].toUpperCase() + blend.slice(1),
                }))}
                value={effectLayers[layerIndex].blend}
                onChange={(blend) => {
                  hapticSelection();
                  commitLayers(
                    withPatchedPersonEffectLayer(effectLayers, layerIndex, { blend }),
                  );
                }}
                accessibilityLabel={`Layer ${layerIndex + 1} blend mode`}
              />
            </>
          ) : null}
            </>
          ) : null}
        </>
      ) : null}
          {sectionHeader('light', 'Light & shadow', current.composite ? 'On' : 'Off')}
          {openSections.light ? (
            <>
              <PanelSlider
                label="Light match"
                value={current.lightMatch}
                defaultValue={DEFAULT_LIGHT_MATCH}
                onCommit={(lightMatch) => patchMask({ lightMatch })}
              />
              <PanelSlider
                label="Shadow"
                value={composite.shadow}
                defaultValue={COMPOSITE_MATCH_DEFAULTS.shadow}
                onCommit={(v) => patchComposite('shadow', v)}
              />
              <PanelSlider
                label="Shadow offset"
                value={composite.shadowOffset}
                defaultValue={COMPOSITE_MATCH_DEFAULTS.shadowOffset}
                onCommit={(v) => patchComposite('shadowOffset', v)}
              />
              <PanelSlider
                label="Color match"
                value={composite.colorMatch}
                defaultValue={COMPOSITE_MATCH_DEFAULTS.colorMatch}
                onCommit={(v) => patchComposite('colorMatch', v)}
              />
              <Text style={styles.caption}>
                {current.composite
                  ? 'Shadow grounds you on the background; color match tints you toward it. Slide to 0 to turn a stage off.'
                  : 'Shadow and color match are off for this background. Move a slider to turn them on.'}
              </Text>
              <Pressable
                onPress={() => {
                  hapticSelection();
                  resetComposite();
                }}
                accessibilityRole="button"
                accessibilityLabel="Reset light and shadow to subtle defaults"
                style={styles.resetRow}>
                <Text style={styles.resetLabel}>Reset to subtle defaults</Text>
              </Pressable>
            </>
          ) : null}
      {current?.kind === 'poster' ? (
        <>
          {sectionHeader('animation', 'Poster motion')}
          {openSections.animation ? (
            <>
          {/* Own section: animate
              switch, speed slider (snaps to 1.00x) and the beat
              toggle — beat-sync on loop plates, beat pulse on
              still posters — plus the still-poster drift controls. */}
          {(() => {
            const poster = current.poster ?? DEFAULT_POSTER_ANIMATION;
            const loopSeconds = posterLoopSeconds(current);
            const isLoopPlate = loopSeconds !== undefined;
            const animateOn = pendingAnimate ?? posterAnimationOn(poster);
            const beatSync = poster.beatSync === true && isLoopPlate;
            return (
              <>
                <AnimateSwitch
                    value={animateOn}
                    captionOn={
                      isLoopPlate
                        ? 'Loop playing — speed controls it. Ambient video unaffected.'
                        : undefined
                    }
                    captionOff={
                      isLoopPlate
                        ? 'Loop frozen on its poster frame. Ambient video unaffected.'
                        : undefined
                    }
                    onChange={(next) => {
                      // Preview morph (still AND loop plates):
                      // live amount 0->1 / 1->0 over the bloom at
                      // rAF rate, scoped to this panel's takes;
                      // export omits the amount and plays the
                      // native per-run bloom from the bool.
                      // Reduce Motion: instant, bool only.
                      const bloom =
                        clampBloomSeconds(poster.bloomSeconds) ??
                        POSTER_BLOOM_DEFAULT_SECONDS;
                      const takeIds = applyToAll ? null : [selectedTake!.id];
                      if (reducedMotion) {
                        pendingOffPatchRef.current = null;
                        setPendingAnimate(null);
                        cancelPosterAnimationMorph();
                        patchPoster({ animate: next });
                      } else if (next) {
                        // On patches immediately (payload gains
                        // the loop video / shader layer) and the
                        // amount ramps from the held 0. Reversing
                        // a pending off needs no patch — stored
                        // config never flipped.
                        const reversingPendingOff = pendingOffPatchRef.current !== null;
                        pendingOffPatchRef.current = null;
                        setPendingAnimate(null);
                        if (!reversingPendingOff) patchPoster({ animate: true });
                        startPosterAnimationMorph(true, bloom, { takeIds });
                      } else {
                        // Off defers the patch until the amount
                        // lands at 0 (see pendingAnimate above).
                        setPendingAnimate(false);
                        pendingOffPatchRef.current = () =>
                          patchPoster({ animate: false });
                        startPosterAnimationMorph(false, bloom, {
                          takeIds,
                          onComplete: () => {
                            pendingOffPatchRef.current?.();
                            pendingOffPatchRef.current = null;
                            setPendingAnimate(null);
                          },
                        });
                      }
                    }}
                  />
                {animateOn ? (
                  <PanelSlider
                    label="Animation speed"
                    value={poster.speed ?? 1}
                    minimumValue={LOOP_SPEED_MIN}
                    maximumValue={LOOP_SPEED_MAX}
                    step={0.01}
                    defaultValue={1}
                    snapValue={1}
                    format={(v) => {
                      if (!beatSync || loopSeconds === undefined) return `${v.toFixed(2)}x`;
                      const effective = loopSpeedForPoster(
                        { speed: v, beatSync: true },
                        loopSeconds,
                      );
                      return `${effective.toFixed(2)}x · ${Math.round(loopBeats(effective, loopSeconds))} beats`;
                    }}
                    // PanelSlider's snapValue magnet commits
                    // exactly 1 inside its snap radius — one
                    // threshold, owned by the slider.
                    onCommit={(speed) => patchPoster({ speed })}
                  />
                ) : null}
                {isLoopPlate && animateOn ? (
                  <>
                    <ToggleRow
                      label={`Beat-sync loop · assumed ${ASSUMED_BEAT_BPM} BPM`}
                      value={beatSync}
                      onChange={(next) => patchPoster({ beatSync: next })}
                    />
                    {beatSync ? (
                      <Text style={styles.caption}>
                        Loop spans a whole number of beats on the assumed grid — effective
                        speed shown above.
                      </Text>
                    ) : null}
                  </>
                ) : null}
                {!isLoopPlate && animateOn ? (
                  <>
                    <PanelSlider
                      label="Drift"
                      value={poster.drift}
                      defaultValue={DEFAULT_POSTER_ANIMATION.drift}
                      onCommit={(drift) => patchPoster({ drift })}
                    />
                    <PanelSlider
                      label="Element drift"
                      value={poster.elementDrift}
                      defaultValue={DEFAULT_POSTER_ANIMATION.elementDrift}
                      onCommit={(elementDrift) => patchPoster({ elementDrift })}
                    />
                    <ToggleRow
                      label="Grain + light sweep"
                      value={poster.grainLightSweep}
                      onChange={(grainLightSweep) => patchPoster({ grainLightSweep })}
                    />
                  </>
                ) : null}
                {animateOn ? (
                  <>
                    {/* Beat pulse on still AND loop plates alike:
                        native pulses any poster plate once the
                        payload carries bpm/beatOffsetSeconds
                        (backgrounds.ts beatPulseTiming). */}
                    <ToggleRow
                      label={`Beat pulse · assumed ${ASSUMED_BEAT_BPM} BPM`}
                      value={poster.beatPulse}
                      onChange={(beatPulse) => patchPoster({ beatPulse })}
                    />
                    {poster.beatPulse ? (
                      <>
                        <Text style={styles.caption}>
                          Pulses from the start of the cut on the assumed grid — your
                          song&apos;s tempo isn&apos;t measured yet.
                        </Text>
                        <PanelSlider
                          label="Pulse amount"
                          value={poster.beatPulseAmount}
                          defaultValue={DEFAULT_POSTER_ANIMATION.beatPulseAmount}
                          onCommit={(beatPulseAmount) => patchPoster({ beatPulseAmount })}
                        />
                      </>
                    ) : null}
                  </>
                ) : null}
              </>
            );
          })()}
            </>
          ) : null}
        </>
      ) : null}
      {sectionHeader(
        'more',
        'More backgrounds',
        current?.kind === 'solid'
          ? 'Solid'
          : current?.kind === 'gradient'
            ? 'Gradient'
            : current?.kind === 'blurred'
              ? 'Blurred room'
              : current?.kind === 'transparent'
                ? 'Transparent'
                : undefined,
      )}
      {openSections.more ? (
        <>
      <View style={styles.grid}>
        <BackgroundTile label="Solid" selected={current?.kind === 'solid'} onPress={pickSolidTile}>
          <View
            style={[
              styles.tileFill,
              {
                backgroundColor:
                  current?.kind === 'solid' ? current.color : DEFAULT_SOLID_COLOR,
              },
            ]}
          />
        </BackgroundTile>
        <BackgroundTile
          label="Gradient"
          selected={current?.kind === 'gradient'}
          onPress={pickGradientTile}>
          <LinearGradient
            colors={[
              current?.kind === 'gradient' ? current.gradientStart! : DEFAULT_GRADIENT_START,
              current?.kind === 'gradient' ? current.gradientEnd! : DEFAULT_GRADIENT_END,
            ]}
            {...gradientPoints(
              current?.kind === 'gradient'
                ? (current.gradientDirection ?? DEFAULT_GRADIENT_DIRECTION)
                : DEFAULT_GRADIENT_DIRECTION,
            )}
            style={styles.tileFill}
          />
        </BackgroundTile>
        <BackgroundTile
          label="Blurred room"
          selected={current?.kind === 'blurred'}
          onPress={pickBlurredTile}>
          <View style={[styles.tileFill, styles.noneTile]}>
            <Ionicons name="person-outline" size={22} color={colors.labelSecondary} />
          </View>
        </BackgroundTile>
        <BackgroundTile
          label="Transparent"
          selected={current?.kind === 'transparent'}
          onPress={pickTransparentTile}>
          {checkerTile}
        </BackgroundTile>
      </View>

      {current?.kind === 'solid' ? (
        <>
          {swatchRow(current.color, (color) => patchKind('solid', { color }), 'Solid color')}
          <View style={styles.hexRow}>
            <TextInput
              value={hexDraft}
              onChangeText={setHexDraft}
              placeholder={current.color ?? DEFAULT_SOLID_COLOR}
              placeholderTextColor={colors.labelSecondary}
              autoCapitalize="characters"
              autoCorrect={false}
              maxLength={7}
              accessibilityLabel="Custom solid color hex"
              style={styles.hexInput}
            />
            <Pressable
              onPress={() => {
                const color = normalizeHexColor(hexDraft);
                if (!color) {
                  hapticError();
                  setNote('Enter a hex color like #FF2E88.');
                  return;
                }
                setNote(null);
                hapticSelection();
                patchKind('solid', { color });
                setHexDraft('');
              }}
              accessibilityRole="button"
              accessibilityLabel="Apply custom color"
              style={styles.hexApply}>
              <Text style={styles.pickLabel}>Use color</Text>
            </Pressable>
          </View>
        </>
      ) : null}

      {current?.kind === 'gradient' ? (
        <>
          <View style={styles.grid}>
            {GRADIENT_PRESETS.map((preset) => (
              <GradientPresetTile
                key={preset.id}
                preset={preset}
                selected={current.gradientStart === preset.start && current.gradientEnd === preset.end}
                onPick={pickGradientPresetTile}
              />
            ))}
          </View>
          <SegmentedControl<GradientDirection>
            options={[
              { value: 'vertical', label: 'Vertical' },
              { value: 'horizontal', label: 'Horizontal' },
              { value: 'diagonal', label: 'Diagonal' },
              { value: 'diagonal-up', label: 'Diag. up' },
            ]}
            value={current.gradientDirection ?? DEFAULT_GRADIENT_DIRECTION}
            onChange={(gradientDirection) => patchKind('gradient', { gradientDirection })}
            accessibilityLabel="Gradient direction"
          />
        </>
      ) : null}

      {current?.kind === 'blurred' ? (
        <>
          <PanelSlider
            label="Room blur"
            value={current.blurAmount ?? DEFAULT_BLUR_AMOUNT}
            defaultValue={DEFAULT_BLUR_AMOUNT}
            onCommit={(blurAmount) => patchKind('blurred', { blurAmount })}
          />
          <PanelSlider
            label="Room dim"
            value={current.dimAmount ?? DEFAULT_DIM_AMOUNT}
            defaultValue={DEFAULT_DIM_AMOUNT}
            onCommit={(dimAmount) => patchKind('blurred', { dimAmount })}
          />
          <Text style={styles.caption}>
            You stay sharp; your room blurs behind you.
          </Text>
        </>
      ) : null}

      {current?.kind === 'transparent' ? (
        <>
          <Text style={styles.caption}>
            Checkerboard is preview only — MP4 exports can&apos;t carry transparency, so the
            export uses this solid color behind you instead:
          </Text>
          {swatchRow(
            current.color,
            (color) => patchKind('transparent', { color }),
            'Export fallback color',
          )}
        </>
      ) : null}

        </>
      ) : null}
      {sectionHeader('quality', 'Quality & cache', studio.previewQualityMode)}
      {openSections.quality ? (
        <>
          <Text style={styles.caption}>
            Preview quality eases the preview off when the phone gets hot or frames run
            long. Exports are always full quality.
          </Text>
          <SegmentedControl<'auto' | 'performance' | 'quality'>
            options={[
              { value: 'auto', label: 'Auto' },
              { value: 'performance', label: 'Performance' },
              { value: 'quality', label: 'Quality' },
            ]}
            value={studio.previewQualityMode}
            onChange={studio.setPreviewQualityMode}
            accessibilityLabel="Preview quality"
          />
          <Text style={styles.caption}>
            Person masks: prepared per take at {PERSON_MASK_RECIPE.fps} samples/sec
            (quality {PERSON_MASK_RECIPE.quality}), then reused by preview and export.
          </Text>
          <IsolationDiagnostics showCacheControls />
        </>
      ) : null}
        </>
      ) : (
        <>
          <Text style={styles.caption}>
            Turn Mask on, then pick a poster, an ambient background, or your own video or photo.
          </Text>
          {cutSection}
        </>
      )}
        </>
      ) : null}
    </View>
  );
});

/**
 * The Animate switch: a morphing pill — track fills teal, the
 * thumb springs across stretching slightly mid-flight, and its
 * glyph morphs pause -> sparkles (poster comes alive). Calm
 * spring (ui/motion), instant under Reduce Motion. Toggle
 * haptic only: there is no reliable "bloom complete" moment to
 * haptic on (preview morph is quantized, export bloom is
 * per-clip), so nothing fires when the morph settles.
 */
function AnimateSwitch({
  value,
  onChange,
  captionOn,
  captionOff,
}: {
  value: boolean;
  onChange: (v: boolean) => void;
  captionOn?: string;
  captionOff?: string;
}) {
  const reducedMotion = useReducedMotion();
  const progress = useSharedValue(value ? 1 : 0);
  useEffect(() => {
    const target = value ? 1 : 0;
    progress.value = reducedMotion ? target : withSpring(target, CALM_SPRING);
  }, [value, reducedMotion, progress]);
  const trackStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(progress.value, [0, 1], [colors.elevated, colors.accent]),
  }));
  const thumbStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: interpolate(progress.value, [0, 1], [3, 31]) },
      { scaleX: interpolate(progress.value, [0, 0.5, 1], [1, 1.18, 1]) },
    ],
  }));
  const sparkleStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [
      { scale: interpolate(progress.value, [0, 1], [0.5, 1]) },
      { rotate: `${interpolate(progress.value, [0, 1], [-40, 0])}deg` },
    ],
  }));
  const pauseStyle = useAnimatedStyle(() => ({
    opacity: 1 - progress.value,
    transform: [{ scale: interpolate(progress.value, [0, 1], [1, 0.5]) }],
  }));
  return (
    <Pressable
      onPress={() => {
        hapticSelection();
        onChange(!value);
      }}
      accessibilityRole="switch"
      accessibilityLabel="Animate poster"
      accessibilityState={{ checked: value }}
      style={styles.animateRow}>
      <View style={styles.animateText}>
        <Text style={styles.animateLabel}>Animate poster</Text>
        <Text style={styles.animateCaption}>
          {value
            ? (captionOn ??
              'Poster comes alive — drift, glow & light. Ambient video unaffected.')
            : (captionOff ?? 'Still poster. Ambient video unaffected.')}
        </Text>
      </View>
      <Animated.View style={[styles.animateTrack, trackStyle]}>
        <Animated.View style={[styles.animateThumb, thumbStyle]}>
          <Animated.View style={[styles.animateGlyph, sparkleStyle]}>
            <Ionicons name="sparkles" size={16} color={colors.onAccent} />
          </Animated.View>
          <Animated.View style={[styles.animateGlyph, pauseStyle]}>
            <Ionicons name="pause" size={16} color={colors.labelSecondary} />
          </Animated.View>
        </Animated.View>
      </Animated.View>
    </Pressable>
  );
}

function PanelSlider({
  label,
  value,
  onCommit,
  minimumValue = 0,
  maximumValue = 1,
  step = 0.01,
  defaultValue,
  snapValue,
  format = (v: number) => `${Math.round(v * 100)}%`,
}: {
  label: string;
  value: number;
  onCommit: (v: number) => void;
  minimumValue?: number;
  maximumValue?: number;
  step?: number;
  /** Snap-feel detent (the param's default), beside the end stops. */
  defaultValue?: number;
  /** Value the draft magnetically snaps to while dragging
   *  (animation speed snaps to 1.00x). */
  snapValue?: number;
  format?: (v: number) => string;
}) {
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? value;
  // Magnetic snap radius in value units (animation speed: within
  // 0.04 of 1.00x the draft pins to exactly 1 and commits 1).
  const SNAP_RADIUS = 0.04;
  const inSnap = (v: number) =>
    snapValue !== undefined && Math.abs(v - snapValue) < SNAP_RADIUS;
  // Haptic detents (map §4, LookPanel pattern): quantized to 5%-of-
  // travel buckets, seeded on grab so the first move doesn't tick;
  // snap at the end stops and the default, plain tick elsewhere.
  // Ref math only — no render work per move event.
  const lastDetentRef = useRef<number | null>(null);
  // Whether the thumb is currently inside the snap magnet, seeded
  // on grab so starting a drag already at 1.00x stays silent and
  // only ENTERING the magnet fires hapticSnap — exactly when the
  // draft pins, not when a coarse detent bucket happens to change.
  const snappedRef = useRef(false);
  const bucketOf = (v: number) => {
    const range = maximumValue - minimumValue;
    return range > 0 ? Math.round(((v - minimumValue) / range) * 20) : 0;
  };
  const noteDetent = (v: number) => {
    const range = maximumValue - minimumValue;
    if (range <= 0) return;
    const bucket = bucketOf(v);
    const last = lastDetentRef.current;
    if (last === null) {
      lastDetentRef.current = bucket;
      return;
    }
    if (bucket === last) return;
    lastDetentRef.current = bucket;
    const atEnd = v <= minimumValue || v >= maximumValue;
    // With a snapValue the magnet engagement is the snap haptic;
    // the default bucket must not pre-fire it on approach.
    const atDefault =
      snapValue === undefined &&
      defaultValue !== undefined &&
      bucket === bucketOf(defaultValue);
    if (atEnd || atDefault) hapticSnap();
    else hapticTick();
  };
  return (
    <View style={styles.sliderBlock}>
      <View style={styles.sliderLabelRow}>
        <Text style={styles.sliderLabel}>{label}</Text>
        <Text style={styles.sliderValue}>{format(shown)}</Text>
      </View>
      <Slider
        value={shown}
        minimumValue={minimumValue}
        maximumValue={maximumValue}
        step={step}
        onValueChange={(v) => {
          const snapped = inSnap(v);
          if (snapped) {
            // Magnet engaged: one snap haptic on entry, draft
            // pinned. Detent bucket syncs to the snap value
            // silently so leaving the magnet ticks from 1.00x,
            // and no generic tick fires while pinned.
            if (!snappedRef.current) hapticSnap();
            lastDetentRef.current = bucketOf(snapValue!);
            setDraft(snapValue!);
          } else {
            noteDetent(v);
            setDraft(v);
          }
          snappedRef.current = snapped;
        }}
        onSlidingStart={() => {
          lastDetentRef.current = null;
          snappedRef.current = inSnap(value);
        }}
        onSlidingComplete={(v) => {
          lastDetentRef.current = null;
          snappedRef.current = false;
          // Commit-on-release selection, only if it actually
          // moved — except a snap commit, whose engagement
          // haptic already signalled it (no double buzz).
          const committed = inSnap(v) ? snapValue! : v;
          if (committed !== value && committed !== snapValue) hapticSelection();
          onCommit(committed);
          setDraft(null);
        }}
        minimumTrackTintColor={colors.accent}
        maximumTrackTintColor={colors.elevated}
        thumbTintColor={colors.label}
        accessibilityLabel={label}
      />
    </View>
  );
}

function ToggleRow({
  label,
  value,
  onChange,
}: {
  label: string;
  value: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <View style={styles.toggleRow}>
      <Text style={styles.sliderLabel}>{label}</Text>
      <Switch
        value={value}
        onValueChange={(v) => {
          hapticSelection();
          onChange(v);
        }}
        trackColor={{ true: colors.accent, false: colors.elevated }}
        accessibilityLabel={label}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  outlineTitle: { fontSize: 17, fontWeight: '600', color: colors.label },
  outlineGroupTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.labelSecondary,
    marginTop: spacing.lg,
  },
  outlineGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  outlineTile: {
    width: '31.5%',
    minHeight: 64,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: spacing.sm,
    paddingHorizontal: 4,
    borderRadius: radius.md,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  outlineTileSelected: { borderColor: colors.accent, backgroundColor: colors.accentDim },
  outlineTileLabel: { fontSize: 12, color: colors.labelSecondary, textAlign: 'center' },
  outlineTileLabelSelected: { color: colors.label, fontWeight: '600' },
  caption: { fontSize: 13, color: colors.labelSecondary, marginTop: spacing.sm },
  warning: { fontSize: 13, color: colors.danger, marginTop: spacing.sm, lineHeight: 17 },
  compareRow: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.lg },
  compareChip: {
    flex: 1,
    minHeight: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  compareChipSelected: { borderColor: colors.accent, backgroundColor: colors.accentDim },
  compareChipLabel: { fontSize: 13, fontWeight: '600', color: colors.labelSecondary },
  compareChipLabelSelected: { color: colors.label },
  maskProgressTrack: {
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.hairline,
    overflow: 'hidden',
    marginVertical: 6,
  },
  maskProgressFill: { height: '100%', backgroundColor: colors.accent },
  label: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.labelSecondary,
    marginTop: spacing.lg,
    marginBottom: spacing.sm,
  },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md },
  tileWrap: { width: '31.5%' },
  tile: {
    aspectRatio: 3 / 4,
    borderRadius: radius.md,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: 'transparent',
    backgroundColor: colors.elevated,
  },
  tileSelected: { borderColor: colors.accent },
  tileFill: { flex: 1 },
  noneTile: { alignItems: 'center', justifyContent: 'center' },
  loopBadge: {
    position: 'absolute',
    right: 6,
    bottom: 6,
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accent,
  },
  posterTitle: {
    position: 'absolute',
    bottom: 8,
    left: 0,
    right: 0,
    textAlign: 'center',
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.5,
    color: 'rgba(255,255,255,0.9)',
  },
  tileLabel: { fontSize: 12, color: colors.labelSecondary, textAlign: 'center', marginTop: 4 },
  tileLabelSelected: { color: colors.label, fontWeight: '600' },
  checkerWrap: { flexDirection: 'row', flexWrap: 'wrap' },
  checkerCell: { width: '25%', aspectRatio: 1 },
  swatchRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md },
  swatch: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 2,
    borderColor: colors.hairline,
  },
  swatchSelected: { borderColor: colors.accent },
  hexRow: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md, alignItems: 'center' },
  hexInput: {
    flex: 1,
    minHeight: 44,
    borderRadius: radius.md,
    backgroundColor: colors.elevated,
    color: colors.label,
    paddingHorizontal: spacing.md,
    fontSize: 15,
  },
  hexApply: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    backgroundColor: colors.elevated,
  },
  pickRow: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.lg },
  pickButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 44,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.pill,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  pickButtonSelected: { borderColor: colors.accent },
  pickThumb: { width: 22, height: 22, borderRadius: 6 },
  pickLabel: { fontSize: 13, fontWeight: '600', color: colors.label, flexShrink: 1 },
  enableRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    minHeight: 44,
  },
  enableText: { flex: 1 },
  enableLabel: { fontSize: 17, fontWeight: '600', color: colors.label },
  categoryRow: { marginTop: spacing.md },
  sliderBlock: { marginTop: spacing.md },
  disclosureRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 44,
    marginTop: spacing.sm,
  },
  disclosureValue: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  resetRow: { minHeight: 44, justifyContent: 'center', marginTop: spacing.xs },
  resetLabel: { fontSize: 15, color: colors.accent },
  resetLabelDisabled: { color: colors.labelSecondary },
  sliderLabelRow: { flexDirection: 'row', justifyContent: 'space-between' },
  sliderLabel: { fontSize: 15, color: colors.label },
  sliderValue: { fontSize: 13, color: colors.labelSecondary, fontVariant: ['tabular-nums'] },
  // Long plate/file names truncate instead of squeezing the row label.
  disclosurePlateName: { maxWidth: 180, flexShrink: 1 },
  animateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    marginTop: spacing.lg,
    padding: spacing.md,
    borderRadius: radius.lg,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  animateText: { flex: 1 },
  animateLabel: { fontSize: 16, fontWeight: '600', color: colors.label },
  animateCaption: { fontSize: 13, color: colors.labelSecondary, marginTop: 2 },
  animateTrack: {
    width: 64,
    height: 36,
    borderRadius: radius.pill,
    justifyContent: 'center',
  },
  animateThumb: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: colors.label,
    alignItems: 'center',
    justifyContent: 'center',
  },
  animateGlyph: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  layerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  layerMain: {
    flex: 1,
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  layerMainSelected: { borderColor: colors.accent },
  addLayerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 44,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 44,
    marginTop: spacing.xs,
  },
});
