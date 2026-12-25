import Ionicons from '@expo/vector-icons/Ionicons';
import Slider from '@react-native-community/slider';
import { Image } from 'expo-image';
import { File } from 'expo-file-system';
import { LinearGradient } from 'expo-linear-gradient';
import { useEffect, useMemo, useRef, useState } from 'react';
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
  KEY_COLOR_PRESETS,
  KEY_COLOR_SWATCHES,
  KEYING_DEFAULTS,
  normalizeKeyColor,
  resolvedKeying,
  sanitizeKeying,
  type KeyingConfig,
  type KeyingMode,
} from '../lib/chromaKey';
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
  MAX_PERSON_EFFECT_LAYERS,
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
import type { GradientDirection, TakeBackground, TakeMaskSettings } from '../types';
import { IsolationDiagnostics } from './IsolationDiagnostics';
import { PersonEffectPicker, SwatchRow } from './PersonEffectPicker';
import { CALM_SPRING } from './ui/motion';
import { SegmentedControl } from './SegmentedControl';

/** One picker tile. A real component (not a render helper
 *  function) so onPress is an event-handler prop: tile handlers
 *  may read refs (pendingOffPatchRef via apply, lastPosterRef
 *  via posterForPlate) at tap time, which react-hooks/refs
 *  cannot prove for callbacks passed to a plain function call
 *  during render. */
function BackgroundTile({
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
}

/**
 * Background tab (person masking): pick a location, a poster
 * (graphic art or moving gradient), or your own video/photo — the
 * subject is cut out and composited over it. Person effects:
 * Natural + ten render modes (silhouette … echo clone) picked in
 * PersonEffectPicker with live thumbnail tiles, swatches/presets
 * and one slider per mode (src/lib/posterStencil.ts). Applies to
 * the selected cut's take or every take. Dark pro-editor panel:
 * thumbnail grid, swatches, thin sliders, nothing else.
 */
export function BackgroundPanel({
  selectedTakeId,
  compare = PREVIEW_COMPARE_OFF,
  onCompareChange,
  compareEnabled = false,
}: {
  selectedTakeId: string | null;
  /** Scene-tab before/after compare (preview-only, local editor
   *  state — src/lib/previewCompare.ts). Chips render only while
   *  the cut carries a background to compare against. */
  compare?: PreviewCompareState;
  onCompareChange?: (next: PreviewCompareState) => void;
  compareEnabled?: boolean;
}) {
  const studio = useStudio();
  const [scope, setScope] = useState<'selected' | 'all'>('selected');
  const [note, setNote] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [hexDraft, setHexDraft] = useState('');
  // Sampled/custom key colour hex entry (Keying section).
  const [keyHexDraft, setKeyHexDraft] = useState('');
  // Pro edge controls stay behind a disclosure — Edge + Light
  // match are the simple primary controls.
  const [edgeDetailOpen, setEdgeDetailOpen] = useState(false);
  // Pro compositing (shadow/colour match) behind its own
  // disclosure, collapsed by default like every secondary
  // section (QA P1-7 panel bloat): primary = Locations, your
  // media, Edge + Light match; everything else is one tap in.
  const [compositeOpen, setCompositeOpen] = useState(false);
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({});
  const toggleSection = (id: string) => {
    hapticSelection();
    setOpenSections((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const selectedTake = studio.takes.find((t) => t.id === selectedTakeId);
  const current = sanitizeTakeBackground((selectedTake ?? studio.takes[0])?.background);
  // Mask precompute progress for the targeted take. autoStart
  // covers reopening a project whose background is on but whose
  // mask cache is missing (evicted / new device).
  const maskTake = selectedTake ?? studio.takes[0];
  // Chroma-only keying never reads the AI mask — don't prepare it.
  const maskState = usePersonMaskProgress(maskTake, {
    autoStart: !!current && current.keying?.mode !== 'chroma',
  });
  const applyToAll = scope === 'all' || !selectedTake;
  // Mask-prepare completion haptics (map §3.6): success/error only on
  // the preparing -> ready/failed transition — never on mount/render
  // (prev starts null, so an already-ready mask stays silent) and
  // never for cancelled/deferred (user/Low-Power choice, not a result).
  const prevMaskStatusRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevMaskStatusRef.current;
    prevMaskStatusRef.current = maskState.status;
    if (prev !== 'preparing') return;
    if (maskState.status === 'ready') hapticSuccess();
    else if (maskState.status === 'failed') hapticError();
  }, [maskState.status]);
  // Pre-resolve bundled catalog artwork while the panel is open
  // so tapping a poster tile previews the artwork immediately,
  // not a gradient flash (cached/deduped; editor/export mount
  // prepare too, and export gates on it resolving).
  useEffect(() => {
    void prepareBundledBackgroundAssets();
  }, []);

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
  };
  /** Mask-stack edits (edge / light match / keying / composite)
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
    // Switching plates keeps the Poster Mode person style.
    ...(current?.render ? { render: current.render } : {}),
    ...(current?.renderLayers ? { renderLayers: current.renderLayers } : {}),
    // Switching plates keeps the keying engine + screen setup.
    ...(current?.keying ? { keying: current.keying } : {}),
  };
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
  // Keying (AI / chroma / combined — src/lib/chromaKey.ts).
  // Last chroma setup seen this session, so AI → Chroma
  // restores the screen colour/tweaks instead of defaults
  // (same pattern as lastPosterRef). Edits patch each target
  // take's OWN keying through the sparse sanitiser: sliding a
  // value back to its default drops the field, AI drops the
  // whole object (absent = AI, payload unchanged).
  const lastKeyingRef = useRef<KeyingConfig | null>(null);
  useEffect(() => {
    if (current?.keying) lastKeyingRef.current = current.keying;
  }, [current]);
  const keyingMode: KeyingMode = current?.keying?.mode ?? 'ai';
  const keying = resolvedKeying(current?.keying);
  const patchKeying = (patch: Partial<KeyingConfig>) =>
    studio.applyTakeEffects(applyToAll ? 'all' : [selectedTake!.id], (take) => {
      const mask = resolveTakeEffects(take).mask;
      // Only takes already keying get colour/tweak edits — an
      // apply-to-all slider must not enable chroma on AI takes.
      if (!mask.keying) return {};
      return { mask: { ...mask, keying: sanitizeKeying({ ...mask.keying, ...patch }) } };
    });
  const setKeyingMode = (mode: KeyingMode) => {
    if (mode === 'ai') {
      patchMask({ keying: undefined });
      return;
    }
    studio.applyTakeEffects(applyToAll ? 'all' : [selectedTake!.id], (take) => {
      const mask = resolveTakeEffects(take).mask;
      return {
        mask: {
          ...mask,
          keying: sanitizeKeying({
            ...(lastKeyingRef.current ?? {}),
            ...(mask.keying ?? {}),
            mode,
          }),
        },
      };
    });
  };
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
    return <Text style={styles.caption}>Record a take first — backgrounds cut you out of it.</Text>;
  }

  const gradientTile = (entry: BackgroundCatalogEntry) => (
    <LinearGradient colors={[entry.gradientTop, entry.gradientBottom]} style={styles.tileFill} />
  );
  const gradientPoints = (direction: GradientDirection) =>
    direction === 'horizontal'
      ? { start: { x: 0, y: 0.5 }, end: { x: 1, y: 0.5 } }
      : direction === 'diagonal'
        ? { start: { x: 0, y: 0 }, end: { x: 1, y: 1 } }
        : direction === 'diagonal-up'
          ? { start: { x: 0, y: 1 }, end: { x: 1, y: 0 } }
          : { start: { x: 0.5, y: 0 }, end: { x: 0.5, y: 1 } };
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

  // Collapsed-by-default secondary sections (QA P1-7): the
  // resting panel is scope + Locations + your media + Edge/
  // Light; colour/clip/poster/keying/person/animation/quality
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

  return (
    <View>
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
              ? 'Drag on the preview to move the split — original left, scene right.'
              : compare.mode === 'matte'
                ? 'White is you, black is cut away. Hold the preview for the original.'
                : 'Hold the preview to see the original.'}
          </Text>
        </>
      ) : null}
      {selectedTake ? (
        <SegmentedControl<'selected' | 'all'>
          options={[
            { value: 'selected', label: 'Selected take' },
            { value: 'all', label: 'All takes' },
          ]}
          value={scope}
          onChange={(v) => setScope(v === 'all' ? 'all' : 'selected')}
          accessibilityLabel="Apply background to"
        />
      ) : (
        <Text style={styles.caption}>Tap a cut to target one take — for now this applies to all takes.</Text>
      )}

      <Text style={styles.label}>Locations</Text>
      <View style={styles.grid}>
        {<BackgroundTile
            key={'none'}
            label={'None'}
            selected={!current}
            onPress={() => apply(null)}>
{(
          <View style={[styles.tileFill, styles.noneTile]}>
            <Ionicons name="close-circle-outline" size={22} color={colors.labelSecondary} />
          </View>
        )}
          </BackgroundTile>}
        {LOCATION_BACKGROUNDS.map((entry) =>
          <BackgroundTile
            key={entry.id}
            label={entry.label}
            selected={current?.kind === 'location' && current.locationId === entry.id}
            onPress={() => apply({ kind: 'location', locationId: entry.id, ...base })}>
{// Ambient locations carry a poster still as thumbnail;
            // gradient-only locations keep the gradient tile.
            entry.image ? (
              <Image source={entry.image} style={styles.tileFill} contentFit="cover" />
            ) : (
              gradientTile(entry)
            )}
          </BackgroundTile>,
        )}
      </View>

      {sectionHeader(
        'color',
        'Color & effects',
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
      {openSections.color ? (
        <>
      <View style={styles.grid}>
        {<BackgroundTile
            key={'solid'}
            label={'Solid'}
            selected={current?.kind === 'solid'}
            onPress={() =>
            apply({
              kind: 'solid',
              color: current?.kind === 'solid' ? current.color : DEFAULT_SOLID_COLOR,
              ...base,
            })}>
{<View
            style={[
              styles.tileFill,
              {
                backgroundColor:
                  current?.kind === 'solid' ? current.color : DEFAULT_SOLID_COLOR,
              },
            ]}
          />}
          </BackgroundTile>}
        {<BackgroundTile
            key={'gradient'}
            label={'Gradient'}
            selected={current?.kind === 'gradient'}
            onPress={() =>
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
            })}>
{<LinearGradient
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
          />}
          </BackgroundTile>}
        {<BackgroundTile
            key={'blurred'}
            label={'Blurred room'}
            selected={current?.kind === 'blurred'}
            onPress={() =>
            apply({
              kind: 'blurred',
              blurAmount: current?.kind === 'blurred' ? current.blurAmount : DEFAULT_BLUR_AMOUNT,
              dimAmount: current?.kind === 'blurred' ? current.dimAmount : DEFAULT_DIM_AMOUNT,
              ...base,
              // Person stays as filmed against their own room.
              lightMatch: current?.kind === 'blurred' ? base.lightMatch : 0,
            })}>
{<View style={[styles.tileFill, styles.noneTile]}>
            <Ionicons name="person-outline" size={22} color={colors.labelSecondary} />
          </View>}
          </BackgroundTile>}
        {<BackgroundTile
            key={'transparent'}
            label={'Transparent'}
            selected={current?.kind === 'transparent'}
            onPress={() =>
            apply({
              kind: 'transparent',
              color:
                current?.kind === 'transparent' ? current.color : DEFAULT_TRANSPARENT_FALLBACK,
              ...base,
            })}>
{checkerTile}
          </BackgroundTile>}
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
            {GRADIENT_PRESETS.map((preset) =>
              <BackgroundTile
                key={preset.id}
                label={preset.label}
                selected={current.gradientStart === preset.start && current.gradientEnd === preset.end}
                onPress={() =>
                  patchKind('gradient', {
                    gradientStart: preset.start,
                    gradientEnd: preset.end,
                    gradientDirection: preset.direction,
                  })}>
{<LinearGradient
                  colors={[preset.start, preset.end]}
                  {...gradientPoints(preset.direction)}
                  style={styles.tileFill}
                />}
              </BackgroundTile>,
            )}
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

      {sectionHeader('clip', 'Timeline clip', current?.kind === 'clip' ? 'Selected' : undefined)}
      {openSections.clip ? (
        <>
      <Text style={styles.caption}>
        Use another take as the background video behind you.
      </Text>
      <View style={styles.grid}>
        {studio.takes.map((take, index) =>
          <BackgroundTile
            key={`clip-${take.id}`}
            label={take.displayName ?? `Take ${take.seq ?? index + 1}`}
            selected={current?.kind === 'clip' && current.sourceTakeId === take.id}
            onPress={() => apply({ kind: 'clip', sourceTakeId: take.id, ...base })}>
{<View style={[styles.tileFill, styles.noneTile]}>
              <Ionicons name="film-outline" size={22} color={colors.labelSecondary} />
            </View>}
          </BackgroundTile>,
        )}
      </View>
        </>
      ) : null}
      {clipSourceMissing ? (
        <Text style={styles.caption}>
          That background take was deleted — pick another clip, or the original room shows.
        </Text>
      ) : null}

      {sectionHeader('posters', 'Poster art', current?.kind === 'poster' && !current.uri ? 'Selected' : undefined)}
      {openSections.posters ? (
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
            {section.entries.map((entry) =>
              <BackgroundTile
                key={entry.id}
                label={entry.label}
                selected={current?.kind === 'poster' && !current.uri && current.posterId === entry.id}
                onPress={() =>
                  apply({
                    kind: 'poster',
                    posterId: entry.id,
                    ...base,
                    poster: posterForPlate(),
                  })}>
{<>
                  {entry.image ? (
                    <Image source={entry.image} style={styles.tileFill} contentFit="cover" />
                  ) : (
                    gradientTile(entry)
                  )}
                  {section.loop ? (
                    <View style={styles.loopBadge}>
                      <Ionicons name="play" size={11} color={colors.onAccent} />
                    </View>
                  ) : null}
                </>}
              </BackgroundTile>,
            )}
          </View>
        </View>
      ))}

      <Text style={styles.label}>Moving posters</Text>
      <View style={styles.grid}>
        {POSTER_BACKGROUNDS.map((entry) =>
          <BackgroundTile
            key={entry.id}
            label={entry.label}
            selected={current?.kind === 'poster' && !current.uri && current.posterId === entry.id}
            onPress={() =>
              apply({
                kind: 'poster',
                posterId: entry.id,
                ...base,
                poster: posterForPlate(),
              })}>
{<>
              {gradientTile(entry)}
              <Text style={styles.posterTitle}>{entry.label.toUpperCase()}</Text>
            </>}
          </BackgroundTile>,
        )}
      </View>

        </>
      ) : null}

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
      {note ? <Text style={styles.caption}>{note}</Text> : null}
      {userPlateMissing ? (
        <Text style={styles.warning}>
          That background file is missing — pick it again, or choose another background.
          Export will stop until it is replaced.
        </Text>
      ) : null}
      {current && keyingMode !== 'chroma' && maskState.status === 'preparing' ? (
        <View>
          <Text style={styles.caption}>
            {maskState.stage === 'paused-thermal'
              ? 'Preparing background — paused to let the phone cool. Preview is interim until it finishes.'
              : `Preparing background — ${Math.round(maskState.progress * 100)}%. Preview uses a quick interim matte until the prepared one is ready.`}
          </Text>
          <View style={styles.maskProgressTrack}>
            <View
              style={[styles.maskProgressFill, { width: `${Math.round(maskState.progress * 100)}%` }]}
            />
          </View>
          <Pressable
            onPress={() => {
              hapticSelection();
              if (maskTake) cancelPersonMasks(maskTake.id);
            }}
            accessibilityRole="button"
            accessibilityLabel="Cancel background preparation">
            <Text style={styles.caption}>Cancel</Text>
          </Pressable>
        </View>
      ) : null}
      {current && keyingMode !== 'chroma' && (maskState.status === 'failed' || maskState.status === 'cancelled' || maskState.status === 'deferred') ? (
        <Pressable
          onPress={() => {
            hapticSelection();
            if (maskTake) void ensurePersonMasks(maskTake);
          }}
          accessibilityRole="button"
          accessibilityLabel="Retry background preparation">
          <Text style={styles.caption}>
            {maskState.status === 'deferred'
              ? 'Background preparation deferred (Low Power Mode) — tap to prepare now.'
              : 'Background preparation did not finish — tap to retry.'}
          </Text>
        </Pressable>
      ) : null}

      {current ? (
        <>
          {sectionHeader('keying', 'Keying', keyingMode === 'ai' ? 'AI' : keyingMode === 'chroma' ? 'Chroma' : 'Combined')}
          {openSections.keying ? (
            <>
          <SegmentedControl<KeyingMode>
            options={[
              { value: 'ai', label: 'AI' },
              { value: 'chroma', label: 'Chroma' },
              { value: 'combined', label: 'Combined' },
            ]}
            value={keyingMode}
            onChange={setKeyingMode}
            accessibilityLabel="Keying engine"
          />
          {keying ? (
            <>
              <Text style={styles.caption}>
                {keying.mode === 'chroma'
                  ? 'Colour key only — props stay in frame, no AI mask needed.'
                  : 'Chroma edge + AI cleanup: props the key keeps, AI removes.'}
              </Text>
              <View style={styles.pickRow}>
                {KEY_COLOR_PRESETS.map((preset) => {
                  const selected = keying.keyColor === preset.keyColor;
                  return (
                    <Pressable
                      key={preset.id}
                      onPress={() => {
                        if (!selected) hapticSelection();
                        patchKeying({ keyColor: preset.keyColor });
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`${preset.label} key colour`}
                      accessibilityState={{ selected }}
                      style={[styles.pickButton, selected && styles.pickButtonSelected]}>
                      <View style={[styles.keyDot, { backgroundColor: preset.keyColor }]} />
                      <Text style={styles.pickLabel} numberOfLines={1}>
                        {preset.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <SwatchRow
                label="Custom key colour"
                colors={KEY_COLOR_SWATCHES}
                selectedColor={keying.keyColor}
                onPick={(keyColor) => {
                  if (keyColor !== keying.keyColor) hapticSelection();
                  patchKeying({ keyColor });
                }}
              />
              {/* Sampled colour: type/paste the screen's hex
                  (tap-to-sample needs a native frame sampler —
                  see src/lib/chromaKey.ts header). */}
              <View style={styles.hexRow}>
                <View
                  style={[styles.keyDot, { backgroundColor: keying.keyColor }]}
                  accessibilityLabel={`Current key colour ${keying.keyColor}`}
                />
                <TextInput
                  value={keyHexDraft}
                  onChangeText={setKeyHexDraft}
                  placeholder={keying.keyColor}
                  placeholderTextColor={colors.labelSecondary}
                  autoCapitalize="characters"
                  autoCorrect={false}
                  maxLength={7}
                  accessibilityLabel="Sampled key colour hex"
                  style={styles.hexInput}
                />
                <Pressable
                  onPress={() => {
                    const keyColor = normalizeKeyColor(keyHexDraft);
                    if (!keyColor) {
                      hapticError();
                      setNote('Enter a hex colour like #00B140.');
                      return;
                    }
                    setNote(null);
                    if (keyColor !== keying.keyColor) hapticSelection();
                    patchKeying({ keyColor });
                    setKeyHexDraft('');
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Apply sampled key colour"
                  style={styles.hexApply}>
                  <Text style={styles.pickLabel}>Use color</Text>
                </Pressable>
              </View>
              <PanelSlider
                label="Tolerance"
                value={keying.tolerance}
                defaultValue={KEYING_DEFAULTS.tolerance}
                onCommit={(tolerance) => patchKeying({ tolerance })}
              />
              <PanelSlider
                label="Softness"
                value={keying.softness}
                defaultValue={KEYING_DEFAULTS.softness}
                onCommit={(softness) => patchKeying({ softness })}
              />
              <PanelSlider
                label="Spill cleanup"
                value={keying.spill}
                defaultValue={KEYING_DEFAULTS.spill}
                onCommit={(spill) => patchKeying({ spill })}
              />
              <PanelSlider
                label="Keep shadows"
                value={keying.shadow}
                defaultValue={KEYING_DEFAULTS.shadow}
                onCommit={(shadow) => patchKeying({ shadow })}
              />
              {keying.mode === 'combined' ? (
                <SegmentedControl<'intersect' | 'union'>
                  options={[
                    { value: 'intersect', label: 'Intersect' },
                    { value: 'union', label: 'Union' },
                  ]}
                  value={keying.combine}
                  onChange={(combine) =>
                    patchKeying({ combine: combine === 'union' ? 'union' : undefined })
                  }
                  accessibilityLabel="Combined matte mode"
                />
              ) : null}
            </>
          ) : null}
            </>
          ) : null}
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
          <Text style={styles.caption}>
            Plain background + light on you = cleanest cut.
          </Text>
          <PanelSlider
            label="Light match"
            value={current.lightMatch}
            defaultValue={DEFAULT_LIGHT_MATCH}
            onCommit={(lightMatch) => patchMask({ lightMatch })}
          />
          <Text style={styles.caption}>
            Light match sets the edge light wrap only. Colour match to the background is in
            Composite below.
          </Text>
          <Pressable
            onPress={() => {
              hapticSelection();
              setEdgeDetailOpen((open) => !open);
            }}
            accessibilityRole="button"
            accessibilityLabel="Edge detail"
            accessibilityState={{ expanded: edgeDetailOpen }}
            style={styles.disclosureRow}>
            <Text style={styles.sliderLabel}>Edge detail</Text>
            <View style={styles.disclosureValue}>
              <Text style={styles.sliderValue}>{current.edgeDetail ? 'Custom' : 'Auto'}</Text>
              <Ionicons
                name={edgeDetailOpen ? 'chevron-up' : 'chevron-down'}
                size={16}
                color={colors.labelSecondary}
              />
            </View>
          </Pressable>
          {edgeDetailOpen
            ? (() => {
                const detail = resolvedEdgeDetail(current.edgeDetail, current.lightMatch);
                return (
                  <>
                    <PanelSlider
                      label="Contract / expand"
                      value={detail.contract}
                      minimumValue={-2}
                      maximumValue={2}
                      step={0.05}
                      defaultValue={EDGE_DETAIL_DEFAULTS.contract}
                      format={(v) =>
                        v === 0
                          ? 'Auto'
                          : v > 0
                            ? `Contract ${v.toFixed(1)}px`
                            : `Expand ${Math.abs(v).toFixed(1)}px`
                      }
                      onCommit={(v) => patchEdgeDetail('contract', v)}
                    />
                    <PanelSlider
                      label="Soften"
                      value={detail.soften}
                      minimumValue={0}
                      maximumValue={2}
                      step={0.01}
                      defaultValue={EDGE_DETAIL_DEFAULTS.soften}
                      onCommit={(v) => patchEdgeDetail('soften', v)}
                    />
                    <PanelSlider
                      label="Decontaminate"
                      value={detail.decontaminate}
                      defaultValue={EDGE_DETAIL_DEFAULTS.decontaminate}
                      onCommit={(v) => patchEdgeDetail('decontaminate', v)}
                    />
                    <PanelSlider
                      label="Edge snap"
                      value={detail.snap}
                      defaultValue={EDGE_DETAIL_DEFAULTS.snap}
                      onCommit={(v) => patchEdgeDetail('snap', v)}
                    />
                    <PanelSlider
                      label="Light wrap"
                      value={detail.wrap}
                      defaultValue={defaultWrapForLightMatch(current.lightMatch)}
                      format={(v) =>
                        current.edgeDetail?.wrap === undefined && v === detail.wrap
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
                        Reset edge detail
                      </Text>
                    </Pressable>
                  </>
                );
              })()
            : null}
          <Pressable
            onPress={() => {
              hapticSelection();
              setCompositeOpen((open) => !open);
            }}
            accessibilityRole="button"
            accessibilityLabel="Composite"
            accessibilityState={{ expanded: compositeOpen }}
            style={styles.disclosureRow}>
            <Text style={styles.sliderLabel}>Composite</Text>
            <View style={styles.disclosureValue}>
              <Text style={styles.sliderValue}>
                {current.composite ? 'On' : 'Off'}
              </Text>
              <Ionicons
                name={compositeOpen ? 'chevron-up' : 'chevron-down'}
                size={16}
                color={colors.labelSecondary}
              />
            </View>
          </Pressable>
          {compositeOpen
            ? (() => {
                const composite = resolvedCompositeMatch(current.composite);
                return (
                  <>
                    <Text style={styles.caption}>
                      {current.composite
                        ? 'Shadow grounds you on the background; colour match tints you toward it. Slide to 0 to turn a stage off.'
                        : 'Off for this background (it predates shadow/colour match, so its look is unchanged). Move a slider to turn it on.'}{' '}
                      Light wrap lives in Edge detail.
                    </Text>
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
                    <Pressable
                      onPress={() => {
                        hapticSelection();
                        resetComposite();
                      }}
                      accessibilityRole="button"
                      accessibilityLabel="Reset composite to subtle defaults"
                      style={styles.resetRow}>
                      <Text style={styles.resetLabel}>Reset to subtle defaults</Text>
                    </Pressable>
                  </>
                );
              })()
            : null}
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

      {current ? (
        <>
          {sectionHeader('person', 'Person')}
          {openSections.person ? (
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

      {current?.kind === 'poster' ? (
        <>
          {sectionHeader('animation', 'Animated poster')}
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
    </View>
  );
}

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
  caption: { fontSize: 13, color: colors.labelSecondary, marginTop: spacing.sm },
  warning: { fontSize: 13, color: colors.danger, marginTop: spacing.sm, lineHeight: 17 },
  compareRow: { flexDirection: 'row', gap: spacing.sm },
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
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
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
  keyDot: { width: 16, height: 16, borderRadius: 8 },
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
