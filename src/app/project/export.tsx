import Ionicons from '@expo/vector-icons/Ionicons';
import { File } from 'expo-file-system';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedProps,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Path } from 'react-native-svg';

import { LyricsOverlay } from '../../components/LyricsOverlay';
import { NativePreview } from '../../components/NativePreview';
import { useLyricFonts } from '../../components/useLyricFonts';
import { AspectPanel } from '../../components/AspectPanel';
import { SegmentedControl } from '../../components/SegmentedControl';
import { WatermarkOverlay } from '../../components/WatermarkOverlay';
import {
  addExportProgressListener,
  cancelExport,
  inspectAsset,
  isCompositorAvailable,
  renderVideo,
  type CompositeRequest,
  type CompositeResult,
  type PreviewStatus,
} from '../../lib/compositor';
import {
  edlDurationSeconds,
  edlWithTakeCanvas,
  maskRequiredTakeIds,
  tryEdlToCompositeRequest,
  secondsToFrames,
  validateEdl,
  type AssetMeasure,
  type Edl,
} from '../../lib/edl';
import {
  estimateTargetSizeBytes,
  formatFileSize,
  TIER_DEFAULT_VIDEO_BITRATE_BPS,
} from '../../lib/exportSize';
import {
  estimateExportTier,
  EXPORT_TIERS,
  EXPORT_TIER_ORDER,
  tierVideoBitrateBps,
  withTierMaskRecipe,
  type ExportTierId,
} from '../../lib/exportTiers';
import { useEqSongUri } from '../../lib/autoEq';
import { maskRecipeLadder, stampMaskRecipe } from '../../lib/maskExportFallback';
import {
  EMPTY_EXPORT_PROGRESS,
  estimateEtaSeconds,
  exportProgressLabel,
  sanitizeExportStage,
  type ExportProgressDetail,
} from '../../lib/exportProgress';
import {
  backgroundRequestForTake,
  requestNeedsBundledBackgroundArtwork,
  requestTransparentFallback,
  resolveBundledBackgroundArtworkForRequest,
  useBundledBackgroundAssetsVersion,
  withBeatPulseTiming,
  withPerTakeLooks,
} from '../../lib/backgrounds';
import {
  cancelPersonMasks,
  ensurePersonMasks,
  getPersonMaskFailureDetail,
  getPersonMaskState,
  pinPersonMasksForExport,
  unpinPersonMasksForExport,
} from '../../lib/personMasks';
import { exportCanvasForAspect, previewSizeForAspect } from '../../lib/framing';
import {
  THERMAL_WATCHDOG_IDLE,
  thermalWatchdogStep,
  userPlateRefs,
} from '../../lib/isolationDiagnostics';
import { useMixMasterSongUri } from '../../lib/mixMaster';
import { resolveLookParams } from '../../lib/looks';
import { buildCompositeLyrics } from '../../lib/lyrics';
import { announce } from '../../lib/announce';
import { hapticError, hapticImpact, hapticSelection, hapticSuccess } from '../../lib/haptics';
import { deleteExportFile, saveToPhotoLibrary, shareFile } from '../../lib/media';
import { validateAgainstAssets } from '../../lib/shuffleEdl';
import { resolveWatermarkUri } from '../../lib/watermark';
import { useStudio } from '../../store/StudioContext';
import { TickStore, useTickValue } from '../../lib/tickStore';
import type { ExportQualityPref } from '../../types';
import { colors, formatTime, radius, spacing, type as typeScale } from '../../theme';

/**
 * Export — the finishing stage of the workspace (Record → Takes →
 * Editor → Export), rebuilt on the canonical EDL + native engine v2
 * (docs/DESIGN_SYSTEM.md §3.6). This is a deliberate final production
 * step: one final preview, one quality choice, one render — then the
 * MEASURED result, presented as the completion of the project.
 *
 * Preview == export, by construction: the final preview and the render
 * are handed the SAME CompositeRequest object, built once from the
 * validated EDL by `edlToCompositeRequest`. The quality choice overrides
 * canvasWidth/canvasHeight on that one request — it must apply to both,
 * because a preview rendered at a different size than the export would
 * no longer be a truthful preview of the file.
 *
 * Gating (empty states, not disabled chrome):
 *  - no takes → "Record a take first" → Record;
 *  - takes but no cut → "Your cut is empty" → Editor;
 *  - engine not linked (Expo Go) → one honest unavailable state.
 */

type RenderPhase = 'idle' | 'rendering' | 'done' | 'cancelled' | 'error';

/** Chip row (dark-v2): teal selected chip, dark unselected chips. */
function ChipRow<T extends string | number>({
  options, value, onChange, accessibilityLabel,
}: {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  accessibilityLabel: string;
}) {
  return (
    <View style={styles.chipRow} accessibilityLabel={accessibilityLabel}>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={String(option.value)}
            accessibilityRole="button"
            accessibilityLabel={option.label}
            accessibilityState={{ selected }}
            onPress={() => { if (option.value !== value) hapticSelection(); onChange(option.value); }}
            style={[styles.chip, selected && styles.chipSelected]}>
            <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{option.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const AnimatedCircle = Animated.createAnimatedComponent(Circle);
const AnimatedPath = Animated.createAnimatedComponent(Path);

/**
 * Motion-3 export progress ring: the same real, monotonic engine
 * progress the old linear bar showed, drawn as a ring with the
 * percent in the middle. Between whole-percent updates the ring
 * eases to the new value (350ms) instead of stepping; Reduce Motion
 * sets it directly. Progress semantics are unchanged.
 */
function ExportProgressRing({ progress }: { progress: number }) {
  const reducedMotion = useReducedMotion();
  const animated = useSharedValue(0);
  const SIZE = 52;
  const STROKE = 5;
  const R = (SIZE - STROKE) / 2;
  const CIRCUMFERENCE = 2 * Math.PI * R;

  useEffect(() => {
    animated.value = reducedMotion
      ? progress
      : withTiming(progress, { duration: 350, easing: Easing.out(Easing.cubic) });
  }, [progress, reducedMotion, animated]);

  const ringProps = useAnimatedProps(() => ({
    strokeDashoffset: CIRCUMFERENCE * (1 - Math.min(1, Math.max(0, animated.value))),
  }));

  return (
    <View
      style={styles.progressRingWrap}
      accessibilityRole="progressbar"
      accessibilityValue={{
        min: 0,
        max: 100,
        now: Math.round(progress * 100),
        text: `${Math.round(progress * 100)} percent`,
      }}>
      <Svg width={SIZE} height={SIZE}>
        <Circle
          cx={SIZE / 2}
          cy={SIZE / 2}
          r={R}
          stroke={colors.elevated}
          strokeWidth={STROKE}
          fill="none"
        />
        <AnimatedCircle
          cx={SIZE / 2}
          cy={SIZE / 2}
          r={R}
          stroke={colors.accent}
          strokeWidth={STROKE}
          strokeLinecap="round"
          fill="none"
          strokeDasharray={CIRCUMFERENCE}
          animatedProps={ringProps}
          transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}
        />
      </Svg>
      <Text style={styles.progressRingPercent}>{Math.round(progress * 100)}%</Text>
    </View>
  );
}

/**
 * Motion-3 success check: the completion tick draws itself — circle
 * first, then the check stroke — once, on mount. Reduce Motion
 * shows it fully drawn. Decorative: the "Your video is ready"
 * title and the announce() call carry the meaning.
 */
function SuccessCheck() {
  const reducedMotion = useReducedMotion();
  const circleProgress = useSharedValue(0);
  const checkProgress = useSharedValue(0);
  const CIRCLE_LENGTH = 2 * Math.PI * 19;
  const CHECK_LENGTH = 22.3;

  useEffect(() => {
    if (reducedMotion) {
      circleProgress.value = 1;
      checkProgress.value = 1;
      return;
    }
    circleProgress.value = withTiming(1, { duration: 480, easing: Easing.out(Easing.cubic) });
    checkProgress.value = withDelay(
      320,
      withTiming(1, { duration: 320, easing: Easing.out(Easing.cubic) }),
    );
  }, [reducedMotion, circleProgress, checkProgress]);

  const circleProps = useAnimatedProps(() => ({
    strokeDashoffset: CIRCLE_LENGTH * (1 - circleProgress.value),
  }));
  const checkProps = useAnimatedProps(() => ({
    strokeDashoffset: CHECK_LENGTH * (1 - checkProgress.value),
  }));

  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Svg width={44} height={44} viewBox="0 0 44 44">
        <AnimatedCircle
          cx={22}
          cy={22}
          r={19}
          stroke={colors.success}
          strokeWidth={3}
          strokeLinecap="round"
          fill="none"
          strokeDasharray={CIRCLE_LENGTH}
          animatedProps={circleProps}
          transform="rotate(-90 22 22)"
        />
        <AnimatedPath
          d="M14.5 22.5 L19.5 27.5 L30 16.5"
          stroke={colors.success}
          strokeWidth={3.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
          strokeDasharray={CHECK_LENGTH}
          animatedProps={checkProps}
        />
      </Svg>
    </View>
  );
}

let exportIdCounter = 0;

/**
 * Completion identity of a request (pass-3 critic P0): the key a
 * finished render is filed under, and the key the live request must
 * still match for Save/Share to show. It is the request JSON with
 * only the fields that resolve/patch ASYNCHRONOUSLY around a render
 * removed, because those change the preview key mid-render through no
 * user edit and used to make the completion vanish:
 *  - a catalog background's `uri`: absent (gradient fallback) when
 *    the user taps Export on a first poster export, patched in by
 *    the artwork gate, and rebuilt into the live request when the
 *    bundled-URI version bumps. The plate's identity is its
 *    catalogId (+ poster/animate/aspect fields, all kept); the
 *    resolved file path is not. A user-media plate has no
 *    catalogId, so its uri stays in the key and swapping it still
 *    stales a completion.
 *  - `watermarkImageUri`: resolves async on mount; the on/off
 *    choice (`watermarkEnabled`) stays in the key.
 *  - the Max hi-res mask recipe (maskFps/maskQuality/
 *    maskShortEdge): stamped onto the render copy only; in the
 *    approved request these are the constant standard recipe, and
 *    the tier itself stays in the key (exportTier/supersample/
 *    bitrate), so changing tier still stales a completion.
 *  - `exportId`: per-render, never part of the approved cut.
 * Everything else — clips, timing, canvas, quality, tier, audio —
 * stays, so a real edit after rendering still hides the stale
 * completion. Pure and JSON-shaped on purpose: the pass-3 tests
 * extract and run this exact function.
 */
export function exportCompletionKey(request: CompositeRequest): string {
  const { exportId, watermarkImageUri, clips, ...rest } = request;
  void exportId;
  void watermarkImageUri;
  return JSON.stringify({
    ...rest,
    clips: clips.map((clip) => {
      if (!clip.background) return clip;
      const { uri, maskFps, maskQuality, maskShortEdge, ...background } = clip.background;
      void maskFps;
      void maskQuality;
      void maskShortEdge;
      return {
        ...clip,
        background: clip.background.catalogId ? background : { ...background, uri },
      };
    }),
  });
}


/**
 * Preview rebuild identity: the request JSON minus the fields the
 * native preview composition never reads — render-only size/tier
 * control (exportCodec/exportVideoBitrate/exportTargetSizeMB/
 * exportTier/exportSupersample, see CompositeRequest), the
 * export-only burned lyrics (the stage draws the same payload via
 * the JS LyricsOverlay), and the per-render exportId. Changing
 * file size or HQ tier therefore no longer rebuilds the preview
 * composition for an identical picture; every field that can
 * change a preview frame or its audio (clips, canvas, frameRate,
 * look, watermark, normalizeVolume, audio) stays in the key.
 * Completion identity is separate and untouched
 * (exportCompletionKey above).
 */
export function exportPreviewKey(request: CompositeRequest): string {
  const {
    exportId,
    exportVideoBitrate,
    exportTargetSizeMB,
    exportCodec,
    exportTier,
    exportSupersample,
    lyrics,
    ...preview
  } = request;
  void exportId;
  void exportVideoBitrate;
  void exportTargetSizeMB;
  void exportCodec;
  void exportTier;
  void exportSupersample;
  void lyrics;
  return JSON.stringify(preview);
}

interface ValidatedCut {
  sig: string;
  edl: Edl;
  /** How many cuts validation had to trim or drop (count only — the raw reasons stay internal). */
  issues: number;
}


/**
 * Playhead/progress leaves (perf audit 2026-12-24, P0): preview
 * position ticks at 4Hz and render progress at whole-percent
 * steps; as screen state both re-rendered the whole export screen
 * (stage, options, completion card). They now live in TickStores
 * and only these leaves subscribe. Display only.
 */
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

function StageTransportProgress({
  positionStore,
  totalSeconds,
}: {
  positionStore: TickStore<number>;
  totalSeconds: number;
}) {
  const position = useTickValue(positionStore);
  return (
    <>
      <Text style={styles.stageTime}>{formatTime(position)}</Text>
      <View style={styles.transportTrack}>
        <View
          style={[
            styles.transportFill,
            { width: `${totalSeconds > 0 ? Math.min(100, Math.max(0, (position / totalSeconds) * 100)) : 0}%` },
          ]}
        />
      </View>
      <Text style={styles.stageTime}>{formatTime(totalSeconds)}</Text>
    </>
  );
}

function LiveExportProgressRing({
  progressStore,
}: {
  progressStore: TickStore<ExportProgressDetail>;
}) {
  const detail = useTickValue(progressStore);
  return <ExportProgressRing progress={detail.progress} />;
}

/** Stage + frame count + ETA line (native progress detail). */
function LiveExportProgressLabel({
  progressStore,
}: {
  progressStore: TickStore<ExportProgressDetail>;
}) {
  const detail = useTickValue(progressStore);
  return <Text style={styles.progressLabel}>{exportProgressLabel(detail)}</Text>;
}

export default function ExportScreen() {
  const insets = useSafeAreaInsets();
  const studio = useStudio();
  const {
    activeProject,
    takes,
    edl,
    exportQuality,
    setExportQuality,
    exportTargetSizeMB,
    setExportTargetSizeMB,
    autoVolume,
    setAutoVolume,
    autoEqEnabled,
    setAutoEqEnabled,
    mixMasterEnabled,
    mixMasterStages,
    watermarkEnabled,
    setWatermarkEnabled,
  } = studio;

  // The controlled tiers (everything except High) render at a KNOWN
  // bitrate through the engine's post-render transcode; High keeps
  // the untouched HighestQuality render.
  const controlledBitrate: number | null =
    exportQuality === 'tiktok' || exportQuality === 'balanced' || exportQuality === 'small'
      ? TIER_DEFAULT_VIDEO_BITRATE_BPS[exportQuality]
      : null;

  // HQ export tier (docs/HQ-EXPORT.md): the render-pipeline axis,
  // orthogonal to Format above. Standard = historical single
  // pass; HQ = clean stage -> grade/lyrics burn-in pass; Max =
  // HQ + 1.25x supersampled stage (Lanczos downscale) + hi-res
  // offline mask. Session-only like exportQuality.
  const [exportTier, setExportTier] = useState<ExportTierId>('standard');
  const tierConfig = EXPORT_TIERS[exportTier];

  // The project's look, resolved to the one numeric param set the
  // engine applies (null = no grade). Shared with the Editor through
  // the store's effective look, so both screens grade identically.
  const resolvedLook = useMemo(() => resolveLookParams(studio.look), [studio.look]);

  // Auto EQ: the song URI the ONE request below should carry — the
  // engine's EQ-rendered copy (harsh frequencies pulled down) once
  // prepared, the original until then and whenever the project has
  // it off. Same swap the Editor preview makes, off the same store
  // flag, so preview and export never drift.
  const eqSongUri = useEqSongUri(edl?.audio.uri, autoEqEnabled);
  // Mix & Master (Stage 1): when the project has it on, the
  // dynamically-EQ'd copy REPLACES the Auto EQ copy (same reason
  // as the Editor — the dynamic curve already contains Auto EQ's
  // static cut per window). Off by default; the toggle comes with
  // the Stage 3 screen.
  const mmSongUri = useMixMasterSongUri(edl?.audio.uri, mixMasterEnabled, mixMasterStages);
  const songUri = mixMasterEnabled ? mmSongUri : eqSongUri;

  const engineAvailable = isCompositorAvailable();
  const noTakes = takes.length === 0;
  const noCut = !noTakes && (!edl || edl.segments.length === 0);
  const locked = noTakes || noCut;

  const takeUri = useMemo(() => {
    const byId = new Map(takes.map((t) => [t.id, t.uri]));
    return (takeId: string) => byId.get(takeId);
  }, [takes]);

  // ---- Validation: the EDL is checked against real take lengths before
  // it goes anywhere near the player or the exporter. Synchronous
  // fallback first (stored take durations), then upgraded with native
  // inspectAsset measures when the engine is present.
  const edlSig = useMemo(
    () =>
      edl
        ? edl.segments
            .map((s) => {
              // Take URI + stored duration ride the signature: a
              // take file swapped under the same id must invalidate
              // the native-measured cut, not reuse its measures.
              const take = takes.find((t) => t.id === s.takeId);
              return `${s.takeId}:${s.sourceStartFrame}:${s.durationFrames}:${take?.uri ?? ''}:${take?.durationSeconds ?? ''}`;
            })
            .join('|')
        : '',
    [edl, takes],
  );
  const fallbackCut = useMemo<ValidatedCut | null>(() => {
    if (!edl || edl.segments.length === 0) return null;
    const result = validateAgainstAssets(edl, takes, edl.fps);
    return { sig: edlSig, edl: result.edl, issues: result.errors.length };
  }, [edl, edlSig, takes]);

  const [nativeCut, setNativeCut] = useState<ValidatedCut | null>(null);
  useEffect(() => {
    if (!edl || edl.segments.length === 0 || !engineAvailable) return;
    let alive = true;
    void (async () => {
      try {
        const uniqueIds = [...new Set(edl.segments.map((s) => s.takeId))];
        // Independent native measures — run them together instead
        // of serialising one bridge round-trip per take.
        const measures: AssetMeasure[] = await Promise.all(
          uniqueIds.map(async (takeId) => {
            const uri = takeUri(takeId);
            if (!uri) throw new Error(`Take ${takeId} has no file.`);
            const info = await inspectAsset(uri);
            return { takeId, durationFrames: secondsToFrames(info.durationSeconds, edl.fps) };
          }),
        );
        if (!alive) return;
        const result = validateEdl(edl, measures);
        setNativeCut({ sig: edlSig, edl: result.edl, issues: result.errors.length });
      } catch {
        // Native measuring failed — the fallback validation stands.
      }
    })();
    return () => {
      alive = false;
    };
  }, [edl, edlSig, engineAvailable, takeUri]);

  const cut: ValidatedCut | null =
    nativeCut && nativeCut.sig === edlSig ? nativeCut : fallbackCut;

  // Lyrics: the project's song-frame lines mapped to composition
  // seconds against the cut's own region start — the payload rides
  // on the ONE request below, so the render burns exactly what the
  // stage preview draws through LyricsOverlay.
  useLyricFonts();
  const lyricsPayload = useMemo(
    () =>
      cut && studio.lyricsEnabled
        ? buildCompositeLyrics(studio.lyrics, cut.edl.audio.regionStartFrame, cut.edl.fps)
        : null,
    [cut, studio.lyrics, studio.lyricsEnabled],
  );

  // Watermark: the project's flag (toggled on the Edit screen) plus
  // the logo's resolved file URI (shared cache, src/lib/watermark.ts)
  // ride on the ONE request below — so the final preview shows the
  // stamp the render will carry.
  const [watermarkUri, setWatermarkUri] = useState<string | null>(null);
  useEffect(() => {
    if (!watermarkEnabled) return;
    let alive = true;
    void resolveWatermarkUri().then((uri) => {
      if (alive) setWatermarkUri(uri);
    });
    return () => {
      alive = false;
    };
  }, [watermarkEnabled]);

  // Bundled background artwork resolves async to a file URI; the
  // version bump rebuilds the request so a gradient-fallback build
  // swaps in the real still/loop before preview/render.
  const bundledBackgroundAssetsVersion = useBundledBackgroundAssetsVersion();
  // No warm-all on mount (perf): prepareBundledBackgroundAssets
  // materialised every ambient location video (both orientations)
  // just for opening Export. The plate this cut actually uses
  // resolves on demand in the request build (bundledAssetUriSync
  // kicks it; the version bump above rebuilds with the real
  // still/loop), and the render gate below awaits + patches the
  // artwork before rendering — same picture, no catalog warm-up.

  // ---- The ONE request: preview and render consume exactly this.
  const request = useMemo<CompositeRequest | null>(() => {
    if (!cut || cut.edl.segments.length === 0) return null;
    try {
      const effectiveEdl = edlWithTakeCanvas(cut.edl, takes);
      // Non-throwing build: a missing take is a null request (the
      // "can't be exported" state below), never a render throw.
      const built = tryEdlToCompositeRequest(effectiveEdl, takeUri, {
        watermarkEnabled,
        watermarkImageUri: watermarkEnabled ? watermarkUri : null,
        // Export frame rate follows the quality tier (Jaizon):
        // High and TikTok render 60fps; Balanced/Small render 30fps
        // to keep files shareable (<20MB for typical clip lengths).
        frameRate: exportQuality === 'high' || exportQuality === 'tiktok' ? 60 : 30,
        // The look is part of the COMPOSITION (the engine grades the
        // frames themselves), so it belongs on this shared request:
        // the stage preview shows the grade the file will carry.
        look: resolvedLook,
        // Auto volume likewise: the gain is applied to the song
        // inside the composition, so the preview plays at the level
        // the file will ship at.
        normalizeVolume: autoVolume,
        // Auto EQ / Mix & Master likewise: the processed song FILE
        // rides the same shared request (it is the full song at the
        // same duration, so nothing else about the request changes).
        audioUri: songUri,
        // Person-masking backgrounds: same per-take payload the
        // editor preview carries, so export matches preview.
        framing: studio.framing,
        takePersonTransform: (takeId) => takes.find((t) => t.id === takeId)?.personTransform,
        // Per-cut mask override forwarded identically to the
        // editor preview (forced cut = default poster + dormant
        // stack, suppressed cut = original room).
        takeBackground: (takeId, maskEnabled, cutMask) =>
          backgroundRequestForTake(takes.find((t) => t.id === takeId), studio.framing, {
            takes,
            maskEnabled,
            maskEffect: cutMask?.maskEffect,
            outlineOnly: cutMask?.outlineOnly,
          backgroundOpacity: cutMask?.backgroundOpacity,
          cloneTakeId: cutMask?.cloneTakeId,
          }),
        // Keyframe tracks: identical to the editor preview build.
        keyframes: studio.keyframes,
      });
      if (!built.request) return null;
      const base = built.request;
      // High 9:16 renders at the cut's canvas — which follows the
      // takes, so 4K takes export at 4K. Every other aspect/tier
      // uses the aspect's exact export canvas, tier-scaled.
      const canvas =
        exportQuality === 'high' && studio.framing.aspect === '9:16'
          ? effectiveEdl.canvas
          : exportCanvasForAspect(studio.framing.aspect, exportQuality);
      // The canvas override is applied HERE, on the single shared
      // request, so the preview the user approves is framed identically
      // to the file the exporter writes (see header note).
      //
      // Size control rides the same request, but note the asymmetry:
      // exportVideoBitrate / exportTargetSizeMB / exportCodec are
      // RENDER-ONLY — the engine reads them after the export session
      // writes the file and transcodes that file at the given rate.
      // They never touch the composition, so the preview built from
      // this request stays truthful; nobody should "fix" the preview
      // to match the transcode — the picture is identical, only the
      // file's encoding differs.
      // Effective bitrate: the tier's transparency rate floors
      // the Format rate (a tier never lowers a chosen rate); a
      // target file size overrides both. HQ/Max always carry a
      // known rate — pass 2 is an explicit encode, never
      // encoder-chosen. Tier fields are RENDER-ONLY like size
      // control: the preview composition ignores them.
      const frameRate = exportQuality === 'high' || exportQuality === 'tiktok' ? 60 : 30;
      const tierBitrate = tierVideoBitrateBps(exportTier, canvas, frameRate);
      const effectiveBitrate =
        controlledBitrate === null && tierBitrate === null
          ? null
          : Math.max(controlledBitrate ?? 0, tierBitrate ?? 0);
      const sizeControl =
        effectiveBitrate === null
          ? {}
          : {
              exportCodec: 'h264' as const,
              ...(exportTargetSizeMB > 0
                ? { exportTargetSizeMB }
                : { exportVideoBitrate: effectiveBitrate }),
            };
      const tierControl =
        exportTier === 'standard'
          ? {}
          : { exportTier, exportSupersample: tierConfig.supersample };
      // Beat-pulse phase per clip (assumed grid, cut-anchored) —
      // stamped on the ONE shared request, exactly as the Editor
      // stamps its preview, so preview == export. Per-take looks
      // likewise: a take's own look stamps its clips
      // (look + lookIsOverride, null = explicitly ungraded) over
      // the project grade above, identically to the Editor.
      return withPerTakeLooks(
        withBeatPulseTiming(
          {
            ...base,
            canvasWidth: canvas.width,
            canvasHeight: canvas.height,
            lyrics: lyricsPayload,
            ...sizeControl,
            ...tierControl,
          },
          { fps: effectiveEdl.fps },
        ),
        takes,
      );
    } catch {
      return null;
    }
  }, [
    cut,
    takeUri,
    takes,
    exportQuality,
    watermarkEnabled,
    watermarkUri,
    lyricsPayload,
    resolvedLook,
    autoVolume,
    songUri,
    controlledBitrate,
    exportTier,
    tierConfig.supersample,
    exportTargetSizeMB,
    studio.framing,
    studio.keyframes,
    bundledBackgroundAssetsVersion,
  ]);

  const requestKey = useMemo(() => (request ? exportPreviewKey(request) : ''), [request]);
  // Completion identity (see exportCompletionKey): unlike
  // requestKey — the preview's rebuild trigger, which MUST change
  // when artwork resolves — this must NOT change when the artwork
  // gate / watermark / Max recipe resolve around a render, or the
  // finished render's Save/Share vanishes (pass-3 P0).
  const completionKey = useMemo(
    () => (request ? exportCompletionKey(request) : ''),
    [request],
  );
  const totalSeconds = cut ? edlDurationSeconds(cut.edl) : 0;
  const cutCount = cut?.edl.segments.length ?? 0;

  // Live size estimate for the controlled tiers, from the same math
  // the engine applies (src/lib/exportSize.ts): a chosen target goes
  // through the encoder floor (estimateTargetSizeBytes), so a long
  // cut at a small target estimates ABOVE the target rather than
  // promising a size the floor forbids (critic P1-2); otherwise the
  // tier's known bitrate over the cut's duration. High renders at an
  // encoder-chosen rate — no estimate.
  const tierEstimate = useMemo(() => {
    if (!request || totalSeconds <= 0) return null;
    // Standard + High is the one uncontrolled render (encoder-
    // chosen rate): no size promise. Every other combination
    // renders at a known bitrate, so the estimate is measured
    // factors only: duration x (video + audio bitrate) / 8, and
    // render work in pixel-passes vs Standard.
    if (exportTier === 'standard' && controlledBitrate === null && exportTargetSizeMB <= 0) {
      return null;
    }
    return estimateExportTier({
      tier: exportTier,
      delivery: {
        width: request.canvasWidth ?? 1080,
        height: request.canvasHeight ?? 1920,
      },
      frameRate: request.frameRate ?? 30,
      durationSeconds: totalSeconds,
      formatBitrateBps: controlledBitrate,
      targetSizeMB: exportTargetSizeMB,
    });
  }, [request, totalSeconds, exportTier, controlledBitrate, exportTargetSizeMB]);
  // A chosen target overrides the tier estimate with the floored
  // target math — estimateExportTier reports the raw target, which
  // the 800 kbps video floor + 192 kbps audio can make unreachable.
  const targetEstimateBytes =
    exportTargetSizeMB > 0 && totalSeconds > 0
      ? estimateTargetSizeBytes(exportTargetSizeMB, totalSeconds)
      : null;
  const estimateBytes = targetEstimateBytes ?? tierEstimate?.bytes ?? null;
  const targetSizeFloored =
    targetEstimateBytes !== null && targetEstimateBytes > exportTargetSizeMB * 1_000_000 * 1.02;

  // ---- Preview transport (display state only — the native player owns timing).
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const stageFrameSize = previewSizeForAspect(
    studio.framing.aspect,
    Math.max(1, stageSize.width),
    Math.max(1, stageSize.height),
  );
  const [paused, setPaused] = useState(true);
  const [positionStore] = useState(() => new TickStore(0));
  const [previewStatus, setPreviewStatus] = useState<PreviewStatus>('loading');
  const [previewNonce, setPreviewNonce] = useState(0);

  // ---- Render state.
  // The id is (re)generated inside handleRender — a fresh one per
  // render attempt — so it is kept in a ref seeded without impure
  // calls during render; the counter guarantees uniqueness.
  const exportIdRef = useRef('export-0');
  // Synchronous in-flight guard: phase state alone cannot stop a
  // double-tap starting two native renders before re-render.
  const renderingRef = useRef(false);
  const progressShownRef = useRef(0);
  const [cancelling, setCancelling] = useState(false);
  const [phase, setPhase] = useState<RenderPhase>('idle');
  const [progressStore] = useState(() => new TickStore<ExportProgressDetail>(EMPTY_EXPORT_PROGRESS));
  // First native progress event's timestamp: ETA rate is measured
  // from there, so mask/artwork prep gates never inflate it.
  const progressStartedAtRef = useRef<number | null>(null);
  const setProgress = progressStore.set;
  const [result, setResult] = useState<CompositeResult | null>(null);
  const [renderedKey, setRenderedKey] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [savedKey, setSavedKey] = useState<string | null>(null);
  const [saveNote, setSaveNote] = useState<string | null>(null);
  // Prep gates (masking QA P0-3 + bundled-artwork gate): non-null
  // while export waits for background artwork / precomputed
  // person masks; shown in place of the rendering label so the
  // wait is visible, never silent.
  const [prepNote, setPrepNote] = useState<string | null>(null);
  // "More" disclosure in the bottom panel (file size / Auto EQ /
  // watermark) — collapsed at rest so the panel is presets + aspect
  // + two rows. Layout only; every control keeps its store wiring.
  const [moreOpen, setMoreOpen] = useState(false);
  // Set by Cancel / unmount; checked after the mask gate so a
  // render never starts after the user abandoned the export
  // during mask preparation (cancelExport alone cannot stop a
  // render that has not started yet).
  const exportCancelledRef = useRef(false);
  const maskGateTakeIdsRef = useRef<string[]>([]);
  // Takes whose cached mattes are pinned against eviction for the
  // in-flight render (unpinned in handleRender's finally).
  const pinnedMaskTakesRef = useRef<{ id: string; uri: string }[]>([]);
  // Recipe the pinned mattes were pinned under (Max hi-res), so
  // unpin releases the same cache directories.
  const pinnedMaskOptionsRef = useRef<Parameters<typeof pinPersonMasksForExport>[1]>({});

  // Real engine progress, filtered to the render this screen started.
  useEffect(() => {
    const sub = addExportProgressListener((event) => {
      if (event.exportId !== exportIdRef.current) return;
      // Monotonic: later stages (repair, corrective pass) report
      // on their own scale and must never move the bar backwards.
      // Detail (stage/frames/ETA) rides the TickStore leaf.
      const next = Math.max(progressShownRef.current, Math.min(1, Math.max(0, event.progress)));
      progressShownRef.current = next;
      if (progressStartedAtRef.current === null && next > 0) {
        progressStartedAtRef.current = Date.now();
      }
      const elapsedSeconds =
        progressStartedAtRef.current === null
          ? 0
          : (Date.now() - progressStartedAtRef.current) / 1000;
      // Detail updates ride the TickStore leaf only (ring + label),
      // so native emit rate never re-renders the whole screen.
      setProgress({
        progress: next,
        stage: sanitizeExportStage(event.stage),
        framesDone: typeof event.framesDone === 'number' ? event.framesDone : null,
        framesTotal: typeof event.framesTotal === 'number' ? event.framesTotal : null,
        etaSeconds: estimateEtaSeconds({ progress: next, elapsedSeconds }),
      });
    });
    return () => sub.remove();
  }, [setProgress]);

  // Leaving mid-render abandons it: cancel natively instead of
  // letting an orphan render finish into caches with nobody to
  // deliver it to (and setState on an unmounted screen).
  useEffect(
    () => () => {
      exportCancelledRef.current = true;
      if (renderingRef.current) void cancelExport(exportIdRef.current).catch(() => undefined);
    },
    [],
  );

  // Audio stops leaving Export (wave D audit): pushing Mix &
  // Master keeps this screen mounted under the stack, and the
  // preview kept playing its song underneath the A/B player.
  // Pause on blur and on backgrounding; never auto-resume — the
  // transport tap is the user's.
  useFocusEffect(
    useCallback(
      () => () => {
        setPaused(true);
      },
      [],
    ),
  );
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active') setPaused(true);
    });
    return () => sub.remove();
  }, []);

  // A completion is only valid for the exact cut that produced it: if
  // the EDL (or quality) changed since the render, the completion is
  // stale and the screen returns to its pre-render state (§3.6).
  // Compared on completionKey, not the preview key: artwork resolving
  // during/after the render rebuilds the request (new preview key)
  // without changing the cut the file was made from.
  const showCompletion = phase === 'done' && result !== null && renderedKey === completionKey;
  const saved = showCompletion && savedKey === renderedKey;

  const handleRender = async () => {
    if (!request || renderingRef.current) return;
    // The completion is keyed to the request as the user approved
    // it, frozen here at tap time. Keying to JSON(renderRequest)
    // instead (wave D P0) broke completion whenever a gate patched
    // the render request — Max's hi-res mask recipe, resolved
    // artwork URIs — because that JSON can never equal the live
    // key, so a finished render showed no Save/Share and offered
    // Export again. Keying to the raw preview key (pass-3 P0) broke
    // it the other way: the artwork gate resolving a first poster
    // export bumps the bundled-URI version, the live request
    // rebuilds WITH the artwork uri, and the frozen approved key
    // no longer matches it. completionKey excludes exactly those
    // async-resolved/patched fields (exportCompletionKey), so the
    // frozen key and the live key agree before, during and after
    // the render — including Max — while a real edit still stales
    // the completion. Controls are disabled while rendering, so
    // the approved cut cannot drift mid-render except by leaving
    // (which cancels).
    const approvedKey = completionKey;
    hapticImpact('light');
    renderingRef.current = true;
    exportCancelledRef.current = false;
    // The preview player decoding the same composition competes
    // with the encoder for the media engine — pause it.
    setPaused(true);
    // A fresh id per render: progress events and cancellation are keyed
    // by it, so a late event from an earlier render can never leak in.
    exportIdCounter += 1;
    exportIdRef.current = `export-${Date.now()}-${exportIdCounter}`;
    progressShownRef.current = 0;
    progressStartedAtRef.current = null;
    setProgress(EMPTY_EXPORT_PROGRESS);
    setCancelling(false);
    setErrorMessage(null);
    setSaveNote(null);
    setPrepNote(null);
    setPhase('rendering');
    try {
      // Bundled-artwork gate: a catalog background whose artwork
      // URI had not resolved when the request was built would
      // render the gradient fallback plate and report success —
      // the file silently differing from the chosen poster. Wait
      // for the artwork of every catalog background in the
      // request (visible label), patch the resolved URIs into
      // the render request, and if any still fails stop with a
      // visible error instead of shipping the gradient. Runs
      // before the mask gate so a doomed export does no mask work.
      let renderRequest = request;
      if (requestNeedsBundledBackgroundArtwork(request)) {
        setPrepNote('Preparing background artwork…');
        announce('Preparing background artwork before export.');
        const artwork = await resolveBundledBackgroundArtworkForRequest(request);
        if (exportCancelledRef.current) {
          throw new Error('The export was cancelled.');
        }
        setPrepNote(null);
        if (artwork.unresolvedLabels.length > 0) {
          throw new Error(
            `Background artwork (${artwork.unresolvedLabels.join(', ')}) couldn't be loaded, ` +
              'so the export was stopped instead of rendering a plain gradient. ' +
              'Try again, or pick a different background in the Editor.',
          );
        }
        renderRequest = artwork.request;
      }
      // Missing user-plate gate (QA P1-6): a deleted My Video/
      // Photo/Poster (or background clip) file used to render
      // a silent near-black gradient and report success. Stop
      // with a visible error naming the plate instead — same
      // contract as the bundled-artwork gate above. Runs
      // before the mask gate so a doomed export does no work.
      const missingPlates = userPlateRefs(renderRequest.clips).filter((plate) => {
        try {
          return !new File(plate.uri).exists;
        } catch {
          return true;
        }
      });
      if (missingPlates.length > 0) {
        throw new Error(
          `Background file missing (${[...new Set(missingPlates.map((plate) => plate.label))].join(', ')}), ` +
            'so the export was stopped instead of rendering a plain dark background. ' +
            'Pick the background again in the Editor, or choose a different one.',
        );
      }
      // Max reads the hi-res matte: stamp its recipe onto the
      // RENDER request only (preview keeps the standard matte —
      // the tier caption/docs say so). The gate below prepares
      // exactly this recipe.
      renderRequest = withTierMaskRecipe(renderRequest, exportTier);
      const tierMaskOptions = exportTier === 'max' ? { ...tierConfig.mask } : {};
      // Mask gate (masking QA P0-3 + critic P1-1): which matte
      // renders used to depend on timing — export started while a
      // background take's masks were still preparing silently
      // used live Vision (or no mask) and reported success, so
      // preview ≠ export by luck; and continuity/occlusion/
      // person-only/background-cut transitions on background-LESS
      // clips were never prepared or gated at all, rendering live
      // Vision in preview AND export forever. Now export WAITS
      // for the precomputed masks of every take the request
      // reads a mask for (maskRequiredTakeIds mirrors the native
      // stage; the same cache preview reads once ready), and if
      // preparation fails / is deferred / is cancelled the export
      // stops with a visible error instead of delivering an
      // unmasked or live-masked file. Cancel during the wait
      // cancels the preparations the export is waiting on.
      const maskTakeIds = maskRequiredTakeIds(renderRequest.clips);
      // Fallback ladder (2026-12-26 P0): preview showed the
      // sticker outline (live segmentation) while offline prep
      // failed and export dead-ended. Walk tier -> standard
      // (preview cache) -> light -> feather; stamp whichever
      // prepared onto the request and pin that recipe. If every
      // rung fails, proceed anyway: native live per-frame
      // segmentation renders the effect instead of no video.
      let preparedMaskOptions: typeof tierMaskOptions | null = null;
      if (maskTakeIds.length > 0) {
        maskGateTakeIdsRef.current = maskTakeIds;
        announce('Preparing person masks before export.');
        const failures: string[] = [];
        for (const rung of maskRecipeLadder(tierMaskOptions)) {
          setPrepNote(
            rung.label === 'tier' && exportTier === 'max'
              ? 'Preparing hi-res person masks…'
              : rung.label === 'tier' || rung.label === 'standard'
                ? 'Preparing person masks…'
                : 'Retrying person masks at a lighter setting…',
          );
          let rungOk = true;
          for (const takeId of maskTakeIds) {
            const take = takes.find((t) => t.id === takeId);
            if (!take) { rungOk = false; failures.push(`${rung.label}: missing take`); continue; }
            let watchdog = THERMAL_WATCHDOG_IDLE;
            let thermalTimedOut = false;
            const poll = setInterval(() => {
              const stage = getPersonMaskState(takeId).stage;
              const step = thermalWatchdogStep(watchdog, stage, Date.now());
              watchdog = step.state;
              if (stage === 'paused-thermal') {
                setPrepNote('Preparing person masks — paused to let the phone cool…');
              }
              if (step.timedOut && !thermalTimedOut) {
                thermalTimedOut = true;
                cancelPersonMasks(takeId);
              }
            }, 2000);
            const ready = await ensurePersonMasks(take, {
              priority: 'high',
              verifyReady: true,
              ...rung.options,
            }).finally(() => clearInterval(poll));
            if (exportCancelledRef.current) throw new Error('The export was cancelled.');
            if (!ready) {
              rungOk = false;
              const detail = await getPersonMaskFailureDetail(take, rung.options);
              failures.push(
                `${rung.label}: ${thermalTimedOut ? 'thermal-timeout' : getPersonMaskState(takeId).status}${detail ? ` (${detail})` : ''}`,
              );
            }
          }
          if (rungOk) {
            preparedMaskOptions = rung.options as typeof tierMaskOptions;
            break;
          }
          // Hot phone: lighter rungs would just reheat it.
          if (failures.some((f) => f.includes('thermal-timeout'))) break;
        }
        setPrepNote(null);
        if (preparedMaskOptions) {
          renderRequest = {
            ...renderRequest,
            clips: stampMaskRecipe(renderRequest.clips, preparedMaskOptions),
          };
        } else {
          // Never dead-end: live segmentation fallback in native.
          console.warn('[MVMT] mask prep failed all rungs, live fallback:', failures.join('; '));
          setPrepNote('Mask preparation failed — rendering with live person detection…');
          announce('Mask preparation failed. Rendering with live person detection.');
        }
      }
      const maskTakes = maskTakeIds
        .map((takeId) => takes.find((t) => t.id === takeId))
        .filter((t): t is NonNullable<typeof t> => !!t);
      if (maskTakes.length > 0 && preparedMaskOptions) {
        const unpinned = await pinPersonMasksForExport(maskTakes, preparedMaskOptions);
        if (unpinned.length === 0) {
          pinnedMaskTakesRef.current = maskTakes;
          pinnedMaskOptionsRef.current = preparedMaskOptions;
        }
        // Pin failure no longer dead-ends either: cache may be
        // evicted mid-render, native then live-falls-back.
      }
      // A new render supersedes the previous delivered file —
      // deleted only once the artwork + mask gates have passed,
      // so a stopped export leaves the previous file intact.
      deleteExportFile(result?.uri);
      const rendered = await renderVideo({ ...renderRequest, exportId: exportIdRef.current });
      setResult(rendered);
      setRenderedKey(approvedKey);
      setPhase('done');
      hapticSuccess();
      announce('Your video is ready. Save to Photos or Share.');
      // Stamp the project Exported (Studio Continue card + Projects state line).
      studio.markProjectExported();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Something went wrong while making your video.';
      // Cancellation is a user choice, not a failure: the engine rejects
      // with a cancellation error ("The export was cancelled.").
      if (/cancel/i.test(message)) {
        setPhase('cancelled');
      } else {
        setErrorMessage(message);
        setPhase('error');
        hapticError();
        announce(`Export failed. ${message}`);
      }
    } finally {
      if (pinnedMaskTakesRef.current.length > 0) {
        void unpinPersonMasksForExport(pinnedMaskTakesRef.current, pinnedMaskOptionsRef.current);
        pinnedMaskTakesRef.current = [];
      }
      renderingRef.current = false;
      setCancelling(false);
      setPrepNote(null);
      maskGateTakeIdsRef.current = [];
    }
  };

  const handleCancel = () => {
    if (cancelling) return;
    hapticSelection();
    setCancelling(true);
    exportCancelledRef.current = true;
    // Unblock the mask gate if export is still waiting on it.
    for (const takeId of maskGateTakeIdsRef.current) cancelPersonMasks(takeId);
    void cancelExport(exportIdRef.current).catch(() => undefined);
  };

  const deliveringRef = useRef(false);
  const handleSaveToPhotos = async () => {
    if (!result || !showCompletion || deliveringRef.current) return;
    deliveringRef.current = true;
    try {
      if (await saveToPhotoLibrary(result.uri)) {
        setSavedKey(renderedKey);
        setSaveNote(null);
        hapticSuccess();
        announce('Saved to Photos.');
      } else {
        hapticError();
        setSaveNote("Photos permission wasn't granted — you can share the video instead.");
      }
    } finally {
      deliveringRef.current = false;
    }
  };

  const handleShare = async () => {
    if (!result || !showCompletion || deliveringRef.current) return;
    deliveringRef.current = true;
    hapticSelection();
    try {
      if (!(await shareFile(result.uri, 'video/mp4', { dialogTitle: `Share ${activeProject?.name ?? 'video'}` }))) {
        setSaveNote("Sharing isn't available on this device.");
      }
    } finally {
      deliveringRef.current = false;
    }
  };

  const projectName = activeProject?.name ?? 'Your project';
  const subtitle = locked
    ? projectName
    : `${projectName} · ${cutCount} cut${cutCount === 1 ? '' : 's'} · ${formatTime(totalSeconds)}`;

  // Ready = the finished cut can be previewed and rendered. Only then
  // does the screen switch to the near-fullscreen stage layout — the
  // locked/unavailable states keep the padded, header-led layout.
  const readyState = !locked && engineAvailable && request !== null;

  return (
    <View style={styles.root}>
      {!readyState ? (
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingTop: insets.top + spacing.md, paddingBottom: spacing.xxl }}>
        <View style={styles.header}>
          <Pressable
            onPress={() => router.back()}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Back to Editor"
            style={styles.backButton}>
            <Ionicons name="chevron-back" size={26} color={colors.label} />
            <Text style={styles.backText}>Editor</Text>
          </Pressable>
          <Text style={styles.largeTitle}>Export</Text>
          <Text style={styles.headerSubtitle}>{subtitle}</Text>
        </View>

        {noTakes ? (
          <View style={[styles.section, styles.emptyCard]}>
            <Ionicons name="videocam-outline" size={30} color={colors.labelSecondary} />
            <Text style={styles.emptyTitle}>Record a take first</Text>
            <Text style={styles.emptyBody}>
              There&apos;s nothing to export until you&apos;ve recorded a take.
            </Text>
            <Pressable
              style={styles.primaryButton}
              onPress={() => router.replace('/project/record')}
              accessibilityRole="button"
              accessibilityLabel="Back to Record">
              <Text style={styles.primaryButtonText}>Back to Record</Text>
            </Pressable>
          </View>
        ) : noCut ? (
          <View style={[styles.section, styles.emptyCard]}>
            <Ionicons name="lock-closed-outline" size={30} color={colors.labelSecondary} />
            <Text style={styles.emptyTitle}>Your cut is empty</Text>
            <Text style={styles.emptyBody}>
              You have takes, but no cut yet. Make your cut in the Editor — then export it here.
            </Text>
            <Pressable
              style={styles.primaryButton}
              onPress={() => router.replace('/project/editor')}
              accessibilityRole="button"
              accessibilityLabel="Go to Editor">
              <Text style={styles.primaryButtonText}>Go to Editor</Text>
            </Pressable>
          </View>
        ) : !engineAvailable ? (
          <View style={[styles.section, styles.emptyCard]}>
            <Ionicons name="alert-circle-outline" size={30} color={colors.labelSecondary} />
            <Text style={styles.emptyTitle}>Export isn&apos;t available in this build</Text>
            <Text style={styles.emptyBody}>
              Making the finished video needs the full MVMT app. Your project and cut are saved on this phone.
            </Text>
            <Pressable style={styles.primaryButton} onPress={() => router.back()} accessibilityRole="button" accessibilityLabel="Back to Editor">
              <Text style={styles.primaryButtonText}>Back to Editor</Text>
            </Pressable>
          </View>
        ) : !request ? (
          <View style={[styles.section, styles.emptyCard]}>
            <Ionicons name="alert-circle-outline" size={30} color={colors.labelSecondary} />
            <Text style={styles.emptyTitle}>This cut can&apos;t be exported</Text>
            <Text style={styles.emptyBody}>
              Every cut in it points at a take that&apos;s no longer there. Re-shuffle in the Editor to rebuild it.
            </Text>
            <Pressable
              style={styles.primaryButton}
              onPress={() => router.replace('/project/editor')}
              accessibilityRole="button"
              accessibilityLabel="Go to Editor">
              <Text style={styles.primaryButtonText}>Go to Editor</Text>
            </Pressable>
          </View>
        ) : null}
      </ScrollView>
      ) : (
          <View style={styles.readyWrap}>
            {/* Pinned final preview — the same request the render will
                use. It never scrolls: the bottom panel scrolls
                internally and the primary stays pinned below it. The
                one "Export" title lives in the stage's top bar. */}
            <View
              style={styles.stage}
              onLayout={(e) =>
                setStageSize({
                  width: e.nativeEvent.layout.width,
                  height: e.nativeEvent.layout.height,
                })
              }>
              {/* Frame shaped to the project aspect, centred in the
                  stage, so the approved framing is the file's. */}
              <View
                style={[styles.stageFrame, stageFrameSize]}>
                <NativePreview
                  request={request}
                  requestKey={`${requestKey}#${previewNonce}`}
                  paused={paused}
                  onProgress={positionStore.set}
                  onStatus={setPreviewStatus}
                  style={StyleSheet.absoluteFill}
                />
                <WatermarkOverlay
                  enabled={watermarkEnabled}
                  width={stageFrameSize.width}
                  height={stageFrameSize.height}
                />
                <LiveLyricsOverlay
                  positionStore={positionStore}
                  lyrics={lyricsPayload}
                  width={stageFrameSize.width}
                  height={stageFrameSize.height}
                />
              </View>
              {previewStatus === 'loading' ? (
                <View style={styles.previewLoading} pointerEvents="none">
                  <ActivityIndicator color={colors.label} />
                  <Text style={styles.previewLoadingText}>Preparing your cut…</Text>
                </View>
              ) : null}
              <View style={[styles.stageTopBar, { paddingTop: insets.top + spacing.sm }]}>
                <Pressable
                  onPress={() => router.back()}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="Back to Editor"
                  style={styles.stageRoundButton}>
                  <Ionicons name="chevron-back" size={24} color={colors.label} />
                </Pressable>
                <View style={styles.stageTitlePill}>
                  <Text style={styles.stageTitle}>Export</Text>
                  <Text style={styles.stageSubtitle} numberOfLines={1}>
                    {subtitle}
                  </Text>
                </View>
                <View style={styles.stageSpacer} />
              </View>
              <View style={styles.stageTransport}>
                <Pressable
                  style={styles.stagePlayButton}
                  hitSlop={8}
                  disabled={phase === 'rendering'}
                  onPress={() => { hapticSelection(); setPaused((p) => !p); }}
                  accessibilityRole="button"
                  accessibilityLabel={paused ? 'Play preview' : 'Pause preview'}>
                  <Ionicons name={paused ? 'play' : 'pause'} size={19} color={colors.base} />
                </Pressable>
                <StageTransportProgress positionStore={positionStore} totalSeconds={totalSeconds} />
              </View>
            </View>

            {previewStatus === 'error' ? (
              <View style={[styles.noteSection, styles.inlineNote]}>
                <Text style={styles.inlineNoteText}>The preview couldn&apos;t be prepared.</Text>
                <Pressable
                  hitSlop={8}
                  onPress={() => setPreviewNonce((n) => n + 1)}
                  accessibilityRole="button"
                  accessibilityLabel="Try preparing the preview again">
                  <Text style={styles.inlineNoteAction}>Try again</Text>
                </Pressable>
              </View>
            ) : null}
            {request && requestTransparentFallback(request) ? (
              <Text style={[styles.noteSection, styles.validationNote]}>
                Transparent background: the checkerboard is preview only — MP4 can&apos;t carry
                transparency, so this export uses {requestTransparentFallback(request)} behind
                you. Change it in Editor → Background.
              </Text>
            ) : null}
            {cut && cut.issues > 0 ? (
              <Text style={[styles.noteSection, styles.validationNote]}>
                {cut.issues} {cut.issues === 1 ? 'cut was' : 'cuts were'} trimmed to fit their takes.
              </Text>
            ) : null}

            {showCompletion && result ? (
              /* Completion — replaces the options area. The facts shown
                 are MEASURED from the written file, never requested. */
              <View style={styles.panel}>
              <ScrollView style={styles.panelScroll} showsVerticalScrollIndicator={false} contentContainerStyle={styles.completionCard}>
                <SuccessCheck />
                <Text style={styles.completionTitle}>Your video is ready</Text>
                <Text style={styles.completionFacts}>
                  {formatTime(result.durationSeconds)} · {result.width} × {result.height}
                  {typeof result.fileSizeBytes === 'number'
                    ? ` · ${formatFileSize(result.fileSizeBytes)}`
                    : ''}
                </Text>
                {result.appliedExportTier === 'hq' || result.appliedExportTier === 'max' ? (
                  <Text style={styles.completionFacts}>
                    {result.appliedExportTier === 'max'
                      ? 'Max render — supersampled stage, Lanczos downscale'
                      : 'HQ render — two-pass grade + lyrics'}
                  </Text>
                ) : null}
                {controlledBitrate !== null && result.appliedVideoBitrate == null ? (
                  <Text style={styles.completionFacts}>
                    Size control couldn&apos;t be applied, so this is the full-size render.
                  </Text>
                ) : null}
                {typeof result.appliedGainDb === 'number' && Math.abs(result.appliedGainDb) >= 0.1 ? (
                  <Text style={styles.completionFacts}>
                    Volume adjusted {result.appliedGainDb >= 0 ? '+' : ''}
                    {result.appliedGainDb.toFixed(1)} dB to hit the platform level
                  </Text>
                ) : null}
                <Pressable
                  style={[styles.primaryButton, styles.completionAction, saved && styles.primaryButtonConfirmed]}
                  onPress={() => void handleSaveToPhotos()}
                  disabled={saved}
                  accessibilityRole="button"
                  accessibilityLabel={saved ? 'Saved to Photos' : 'Save video to Photos'}>
                  {saved ? <Ionicons name="checkmark" size={18} color={colors.success} /> : null}
                  <Text style={[styles.primaryButtonText, saved && styles.confirmedButtonText]}>
                    {saved ? 'Saved to Photos' : 'Save to Photos'}
                  </Text>
                </Pressable>
                <Pressable
                  style={[styles.secondaryButton, styles.completionAction]}
                  onPress={() => void handleShare()}
                  accessibilityRole="button"
                  accessibilityLabel="Share video">
                  <Ionicons name="share-outline" size={18} color={colors.label} />
                  <Text style={styles.secondaryButtonText}>Share</Text>
                </Pressable>
                {saveNote ? <Text style={styles.saveNote}>{saveNote}</Text> : null}
                <View style={styles.completionLinks}>
                  <Pressable hitSlop={12} onPress={() => router.back()} accessibilityRole="button" accessibilityLabel="Back to Editor">
                    <Text style={styles.linkText}>Back to Editor</Text>
                  </Pressable>
                  <Pressable hitSlop={12} onPress={() => router.dismissAll()} accessibilityRole="button" accessibilityLabel="Done">
                    <Text style={styles.linkText}>Done</Text>
                  </Pressable>
                </View>
              </ScrollView>
              </View>
            ) : phase === 'error' ? (
              <View style={styles.panel}>
              <ScrollView style={styles.panelScroll} showsVerticalScrollIndicator={false} contentContainerStyle={styles.failureCard}>
                <Ionicons name="alert-circle" size={30} color={colors.danger} />
                <Text style={styles.failureTitle}>That didn&apos;t work</Text>
                <Text style={styles.failureBody}>{errorMessage}</Text>
                <Pressable
                  style={[styles.primaryButton, styles.completionAction]}
                  onPress={() => void handleRender()}
                  accessibilityRole="button"
                  accessibilityLabel="Try rendering again">
                  <Text style={styles.primaryButtonText}>Try again</Text>
                </Pressable>
              </ScrollView>
              </View>
            ) : (
              <View style={styles.panel}>
                <ScrollView style={styles.panelScroll} showsVerticalScrollIndicator={false}>
                {phase === 'cancelled' ? (
                  <Text style={styles.cancelledNote}>Export cancelled — nothing was saved.</Text>
                ) : null}
                <View
                  pointerEvents={phase === 'rendering' ? 'none' : 'auto'}
                  style={phase === 'rendering' ? styles.controlDisabled : undefined}>
                  <View style={styles.optionBlock}>
                    <Text style={styles.optionLabel}>Render quality</Text>
                    <SegmentedControl<ExportTierId>
                      options={EXPORT_TIER_ORDER.map((id) => ({
                        value: id,
                        label: EXPORT_TIERS[id].label,
                      }))}
                      value={exportTier}
                      onChange={setExportTier}
                      accessibilityLabel="Render quality tier"
                    />
                    <Text style={styles.blockHint}>{tierConfig.caption}</Text>
                  </View>
                  <View style={styles.optionBlock}>
                    <Text style={styles.optionLabel}>Format</Text>
                    <ChipRow<ExportQualityPref>
                      options={[
                        { value: 'high', label: 'High' },
                        { value: 'tiktok', label: 'TikTok' },
                        { value: 'balanced', label: 'Balanced' },
                        { value: 'small', label: 'Small' },
                      ]}
                      value={exportQuality}
                      onChange={setExportQuality}
                      accessibilityLabel="Export quality"
                    />
                  </View>
                  <View style={styles.optionBlock}>
                    <Text style={styles.optionLabel}>Aspect</Text>
                    <AspectPanel compact />
                  </View>
                  <View style={styles.optionBlock}>
                    <View style={styles.switchRow}>
                      <Text style={styles.optionLabel}>Auto volume</Text>
                      <Switch
                        value={autoVolume}
                        onValueChange={(v) => { hapticSelection(); setAutoVolume(v); }}
                        trackColor={{ true: colors.accent, false: colors.elevated }}
                        thumbColor={colors.label}
                        accessibilityLabel="Auto volume"
                      />
                    </View>
                  </View>
                  <View style={styles.optionBlock}>
                    <Pressable
                      style={styles.switchRow}
                      onPress={() => { hapticSelection(); router.push('/project/mix-master'); }}
                      accessibilityRole="button"
                      accessibilityLabel="Mix & Master">
                      <View style={styles.switchText}>
                        <Text style={styles.optionLabel}>Mix &amp; Master</Text>
                        <Text style={styles.blockHint}>
                          {mixMasterEnabled ? 'On' : 'Off'}
                        </Text>
                      </View>
                      <Ionicons name="chevron-forward" size={20} color={colors.labelSecondary} />
                    </Pressable>
                  </View>
                  <Pressable
                    style={styles.moreRow}
                    onPress={() => { hapticSelection(); setMoreOpen((open) => !open); }}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: moreOpen }}
                    accessibilityLabel="More export options">
                    <Text style={styles.moreText}>More</Text>
                    <Ionicons
                      name={moreOpen ? 'chevron-up' : 'chevron-down'}
                      size={18}
                      color={colors.labelSecondary}
                    />
                  </Pressable>
                  {moreOpen ? (
                    <>
                      <View style={styles.optionBlock}>
                        <Text style={styles.optionLabel}>File size</Text>
                        <View
                          pointerEvents={
                            controlledBitrate === null && exportTier === 'standard'
                              ? 'none'
                              : 'auto'
                          }
                          style={
                            controlledBitrate === null && exportTier === 'standard'
                              ? styles.controlDisabled
                              : undefined
                          }>
                          <ChipRow<number>
                            options={[
                              { value: 0, label: 'Off' },
                              { value: 10, label: '10 MB' },
                              { value: 20, label: '20 MB' },
                              { value: 25, label: '25 MB' },
                              { value: 50, label: '50 MB' },
                            ]}
                            value={exportTargetSizeMB}
                            onChange={setExportTargetSizeMB}
                            accessibilityLabel="Target file size"
                          />
                        </View>
                        {controlledBitrate === null && exportTier === 'standard' ? (
                          <Text style={styles.blockHint}>
                            Applies to TikTok, Balanced and Small — High keeps full quality.
                          </Text>
                        ) : exportTargetSizeMB > 0 ? (
                          <Text style={styles.blockHint}>
                            {targetSizeFloored && estimateBytes !== null
                              ? `This cut is too long to fit ${exportTargetSizeMB} MB at usable quality — expect about ${formatFileSize(estimateBytes)}.`
                              : `The render is fitted to about ${exportTargetSizeMB} MB.`}
                          </Text>
                        ) : null}
                      </View>
                      <View style={styles.optionBlock}>
                        <View style={styles.switchRow}>
                          <View style={styles.switchText}>
                            <Text style={styles.optionLabel}>Auto EQ</Text>
                            {mixMasterEnabled ? (
                              <Text style={styles.blockHint}>Replaced by Mix &amp; Master</Text>
                            ) : null}
                          </View>
                          <Switch
                            value={autoEqEnabled}
                            disabled={mixMasterEnabled}
                            onValueChange={(v) => { hapticSelection(); setAutoEqEnabled(v); }}
                            trackColor={{ true: colors.accent, false: colors.elevated }}
                            thumbColor={colors.label}
                            accessibilityLabel="Auto EQ"
                          />
                        </View>
                      </View>
                      <View style={styles.optionBlock}>
                        <View style={styles.switchRow}>
                          <Text style={styles.optionLabel}>Watermark</Text>
                          <Switch
                            value={watermarkEnabled}
                            onValueChange={(v) => { hapticSelection(); setWatermarkEnabled(v); }}
                            trackColor={{ true: colors.accent, false: colors.elevated }}
                            thumbColor={colors.label}
                            accessibilityLabel="Watermark"
                          />
                        </View>
                      </View>
                    </>
                  ) : null}
                </View>
                <Text style={styles.qualityCaption}>
                  {request.canvasWidth} × {request.canvasHeight} · {request.frameRate} fps · {studio.framing.aspect}
                  {estimateBytes !== null ? ` · File ≈ ${formatFileSize(estimateBytes)}` : ''}
                  {tierEstimate && tierEstimate.workFactor > 1
                    ? ` · Render work ≈ ${tierEstimate.workFactor.toFixed(1)}× Standard`
                    : ''}
                  {exportTier === 'max' && tierEstimate
                    ? ` · Stage ${tierEstimate.stageCanvas.width} × ${tierEstimate.stageCanvas.height}`
                    : ''}
                </Text>
                </ScrollView>
              </View>
            )}
          </View>
      )}

      {/* Action band — one primary action, per the stage pattern. While
          rendering, real progress replaces the button. */}
      {!locked && engineAvailable && request && !showCompletion && phase !== 'error' ? (
        <View style={[styles.actionBand, { paddingBottom: Math.max(insets.bottom, spacing.md) }]}>
          {phase === 'rendering' ? (
            <View>
              <View style={styles.progressRow}>
                <LiveExportProgressRing progressStore={progressStore} />
                {prepNote ? (
                  <Text style={styles.progressLabel}>{prepNote}</Text>
                ) : (
                  <LiveExportProgressLabel progressStore={progressStore} />
                )}
              </View>
              <Pressable
                style={styles.cancelButton}
                onPress={handleCancel}
                disabled={cancelling}
                accessibilityRole="button"
                accessibilityLabel="Cancel export">
                <Text style={styles.cancelText}>{cancelling ? 'Cancelling…' : 'Cancel'}</Text>
              </Pressable>
            </View>
          ) : (
            <Pressable
              style={styles.primaryButton}
              onPress={() => void handleRender()}
              accessibilityRole="button"
              accessibilityLabel="Export">
              <Text style={styles.primaryButtonText}>Export</Text>
            </Pressable>
          )}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.base },
  header: { paddingHorizontal: spacing.xl, marginBottom: spacing.lg },
  backButton: { flexDirection: 'row', alignItems: 'center', marginLeft: -6, marginBottom: spacing.md },
  backText: { color: colors.label, fontSize: 17 },
  largeTitle: { ...typeScale.largeTitle, color: colors.label },
  headerSubtitle: { ...typeScale.subhead, color: colors.labelSecondary, marginTop: 2 },
  section: { paddingHorizontal: spacing.xl, marginBottom: spacing.xl },

  emptyCard: {
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.xxxl,
    paddingHorizontal: spacing.xl,
    marginHorizontal: spacing.xl,
  },
  emptyTitle: { ...typeScale.headline, color: colors.label },
  emptyBody: { ...typeScale.subhead, color: colors.labelSecondary, lineHeight: 21, textAlign: 'center' },
  primaryButton: {
    marginTop: spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    backgroundColor: colors.accent,
    borderRadius: radius.lg,
    paddingHorizontal: spacing.lg,
    paddingVertical: 16,
  },
  primaryButtonText: { ...typeScale.headline, color: colors.onAccent },
  primaryButtonConfirmed: { backgroundColor: colors.elevated },
  confirmedButtonText: { color: colors.success },

  // ---- Preview stage on black (ready state only) ----
  readyWrap: { flex: 1 },
  stage: {
    flex: 1,
    minHeight: 300,
    backgroundColor: '#000',
    position: 'relative',
    marginHorizontal: spacing.md,
    borderRadius: radius.lg,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stageFrame: { position: 'relative', overflow: 'hidden', borderRadius: radius.md },
  stageTopBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
  },
  stageRoundButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stageSpacer: { width: 44, height: 44 },
  stageTitlePill: {
    flex: 1,
    flexShrink: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
  },
  stageTitle: { ...typeScale.headline, color: colors.label },
  stageSubtitle: { ...typeScale.footnote, color: colors.labelSecondary, flexShrink: 1 },
  stageTransport: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
    bottom: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    backgroundColor: colors.material,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  stagePlayButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.label,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stageTime: {
    ...typeScale.caption,
    color: colors.label,
    fontVariant: ['tabular-nums'],
    minWidth: 30,
    textAlign: 'center',
  },
  noteSection: { paddingHorizontal: spacing.xl },
  belowStage: { marginTop: spacing.lg },

  previewLoading: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
  previewLoadingText: { ...typeScale.footnote, color: colors.labelSecondary },
  transportTrack: {
    flex: 1,
    height: 3,
    borderRadius: radius.pill,
    backgroundColor: colors.elevated,
    overflow: 'hidden',
  },
  transportFill: { height: '100%', backgroundColor: colors.accent, borderRadius: radius.pill },
  inlineNote: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  inlineNoteText: { ...typeScale.footnote, color: colors.labelSecondary },
  inlineNoteAction: { ...typeScale.footnote, color: colors.accent, fontWeight: '600' },
  validationNote: { ...typeScale.footnote, color: colors.labelSecondary, marginTop: spacing.md },

  // ---- Bottom panel ----
  // Bottom panel: pinned under the preview, scrolls internally when
  // "More" expands — the preview and primary never move.
  panel: {
    backgroundColor: colors.card,
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
    paddingBottom: spacing.md,
    marginTop: spacing.md,
    flexShrink: 1,
    minHeight: 0,
    maxHeight: '64%',
  },
  // The panel is height-capped; its ScrollView must shrink into
  // that cap and scroll internally. Without flexShrink the content
  // overflows the cap over the pinned action band on short screens
  // (populated-state audit, wave D).
  panelScroll: { flexShrink: 1, minHeight: 0 },
  moreRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 48,
  },
  moreText: { ...typeScale.headline, color: colors.labelSecondary },
  card: {
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  optionBlock: {
    paddingVertical: spacing.md,
    gap: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.separator,
  },
  optionLabel: { ...typeScale.headline, color: colors.label },
  controlDisabled: { opacity: 0.45 },
  blockHint: { ...typeScale.footnote, color: colors.labelSecondary, lineHeight: 17 },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  switchText: { flex: 1, gap: 2 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chip: {
    backgroundColor: colors.elevated,
    borderRadius: radius.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: 10,
    minHeight: 44,
    justifyContent: 'center',
  },
  chipSelected: { backgroundColor: colors.accent },
  chipText: { ...typeScale.headline, color: colors.label },
  chipTextSelected: { color: colors.onAccent },
  qualityCaption: {
    ...typeScale.footnote,
    color: colors.labelTertiary,
    marginTop: spacing.md,
    lineHeight: 17,
  },
  cancelledNote: { ...typeScale.footnote, color: colors.labelSecondary, marginBottom: spacing.md },

  completionCard: { alignItems: 'center', paddingVertical: spacing.xxl, gap: spacing.sm },
  completionTitle: { ...typeScale.title2, color: colors.label, marginTop: spacing.sm },
  completionFacts: {
    ...typeScale.subhead,
    color: colors.labelSecondary,
    fontVariant: ['tabular-nums'],
    marginBottom: spacing.md,
    textAlign: 'center',
  },
  completionAction: { alignSelf: 'stretch', marginTop: spacing.sm },
  secondaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    backgroundColor: colors.elevated,
    borderRadius: radius.lg,
    paddingHorizontal: spacing.lg,
    paddingVertical: 16,
  },
  secondaryButtonText: { ...typeScale.headline, color: colors.label },
  saveNote: { ...typeScale.footnote, color: colors.labelSecondary, textAlign: 'center', marginTop: spacing.sm },
  completionLinks: {
    flexDirection: 'row',
    gap: spacing.xxl,
    marginTop: spacing.lg,
  },
  linkText: { ...typeScale.subhead, color: colors.accent, fontWeight: '600' },

  failureCard: { alignItems: 'center', paddingVertical: spacing.xxl, gap: spacing.sm },
  failureTitle: { ...typeScale.headline, color: colors.label, marginTop: spacing.xs },
  failureBody: { ...typeScale.subhead, color: colors.labelSecondary, lineHeight: 21, textAlign: 'center' },

  actionBand: {
    backgroundColor: colors.card,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.sm,
  },
  progressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginBottom: spacing.sm,
  },
  progressLabel: { ...typeScale.footnote, color: colors.labelSecondary },
  progressRingWrap: { width: 52, height: 52, alignItems: 'center', justifyContent: 'center' },
  progressRingPercent: {
    position: 'absolute',
    ...typeScale.caption,
    color: colors.label,
    fontVariant: ['tabular-nums'],
  },
  cancelButton: { alignItems: 'center', paddingVertical: spacing.md },
  cancelText: { ...typeScale.subhead, color: colors.accent, fontWeight: '600' },
});
