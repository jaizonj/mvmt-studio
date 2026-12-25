import Ionicons from '@expo/vector-icons/Ionicons';
import { LinearGradient } from 'expo-linear-gradient';
import { setAudioModeAsync, useAudioPlayer } from 'expo-audio';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { CameraView, useCameraPermissions, useMicrophonePermissions } from 'expo-camera';
import * as Brightness from 'expo-brightness';
import { router, useFocusEffect } from 'expo-router';
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  AccessibilityInfo,
  Alert,
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  FadeInLeft,
  Keyframe,
  LinearTransition,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { RecordButton } from '../../components/RecordButton';
import { CountInRing } from '../../components/ui/musicMotion';
import { DEFAULT_BPM, effectiveRegion, rmsOfFrames, SectionEnergyAccumulator } from '../../lib/analysis';
import { TrackSheet } from '../../components/TrackSheet';
import { Image } from 'expo-image';

import { NativePreview } from '../../components/NativePreview';
import {
  CapturePreview,
  inspectAsset,
  isCaptureAvailable,
  isCompositorAvailable,
  measureTakeSync,
  prepareSong,
  setCaptureExposureLock,
  setCaptureQuality,
  setCaptureStabilization,
  startCapture,
  stopCapture,
  type CompositeRequest,
  type TakeSyncMeasurement,
} from '../../lib/compositor';
import {
  DEFAULT_FPS,
  edlToCompositeRequest,
  emptyEdl,
  secondsToFrames,
  sourceFrameForTimelineFrame,
  takeSyncOffsetSeconds,
  type Edl,
} from '../../lib/edl';
import { getCachedThumbnail, loadThumbnails } from '../../lib/thumbnails';
import type { Take } from '../../types';
import { measureTakeDurationSeconds, persistTake, pickAudioTrack } from '../../lib/media';
import { measuredSyncPatch } from '../../lib/takeSync';
import {
  hapticError,
  hapticImpact,
  hapticRecordStart,
  hapticRecordStop,
  hapticSelection,
  hapticSuccess,
  hapticWarning,
  setRecordingActive,
} from '../../lib/haptics';
import { importPickedVideo, pickVideoFromFiles, pickVideoFromLibrary } from '../../lib/importVideo';
import { useStudio } from '../../store/StudioContext';
import { TickStore, useTickValue } from '../../lib/tickStore';
import { colors, formatTime, radius, spacing, type as typeScale } from '../../theme';

// Labels are the ACTUAL factor the native camera applies:
// factor = 1 + zoom × 5, clamped to the device maximum
// (MvmtCompositorModule.applyDeviceSettingsLocked; contract in
// modules/mvmt-compositor/src/index.ts). 0.12 → 1.6×, 0.28 → 2.4×,
// 0.55 → 3.75× ≈ 3.8×. Do not round these up to 2×/3×/5× — the
// framing the user picks must be the framing they get (critic P1-1).
const ZOOM_PRESETS = [
  { label: '1×', value: 0 },
  { label: '1.6×', value: 0.12 },
  { label: '2.4×', value: 0.28 },
  { label: '3.8×', value: 0.55 },
];
/** Hoisted static lists/colors (perf audit 2026-12-24): this screen
 *  re-renders at 10Hz while recording (elapsed) — inline arrays here
 *  were rebuilt on every tick. */
const TOP_SCRIM_COLORS = ['rgba(0,0,0,0.45)', 'transparent'] as const;
const BOTTOM_SCRIM_COLORS = ['transparent', 'rgba(0,0,0,0.72)'] as const;
const SYNC_NUDGE_DELTAS = [-5, -1, 1, 5] as const;
const TIMER_OPTIONS = [0, 3, 5, 10] as const;
const COUNT_IN_OPTIONS = [0, 4, 8] as const;

/**
 * What the native capture module hands back when a take stops — the
 * recorded file plus its MEASURED facts. Derived from the contract
 * function's own return type so this screen tracks the module's
 * index.ts exactly.
 */
type StopCaptureResult = Awaited<ReturnType<typeof stopCapture>>;

/**
 * Sanity bound for measured-sync samples, seconds. A real capture-start
 * error is tens to a few hundred milliseconds; a sample further out than
 * this means the player position itself was untrustworthy (e.g. stale
 * from a previous screen), and an honestly UNMEASURED take (the EDL
 * falls back to the assumed offset) beats a wrong measurement that
 * would shift every cut. See the measured-sync block in beginRecording.
 */
const SYNC_MEASUREMENT_SANITY_SECONDS = 2;

/**
 * Camera screen — Stage 1 (Record) of the guided flow. The app opens
 * here, full-screen, like Snapchat.
 *
 * Minimal by design (HIG): only flip / torch / track sit on the camera
 * itself, as bare glyphs. ALL the little options live in Settings
 * (its tab / the home gear — no duplicate gear here). Forward movement
 * follows the flow — Record → Takes → Shuffle
 * → Export — and the later stages are locked until you've recorded:
 * tapping Takes or Shuffle with zero takes shows "Record a take first"
 * instead of navigating. There is deliberately no Export action here.
 *
 * Camera preferences (facing/torch/mirror/zoom/countdown) live in the
 * studio store so Settings shows the real values from any screen.
 */
/**
 * Sync status in human words, PROVENANCE-AWARE (2026-11-09). The base
 * wording still comes from the take's sync offset — ~1 frame at 30 fps
 * (0.04s) is plainly in sync, up to 0.10s is a slight offset, beyond
 * that, check before export — but where the number came from is part
 * of the label: a file-correlated measurement says so ("measured from
 * file"), while a player-sampled (or legacy, provenance-less) figure
 * is honestly labelled an estimate. A manual frame calibration
 * appends "· adjusted ±Nf" (sign as stored). No raw second values are
 * ever shown.
 */
function syncStatusText(take: Take): string {
  const adjust = take.syncAdjustFrames ?? 0;
  const adjustSuffix = adjust !== 0 ? ` · adjusted ${adjust > 0 ? '+' : '−'}${Math.abs(adjust)}f` : '';
  if (take.source === 'imported') {
    // IMPORTED takes are worded differently: a LARGE offset is not
    // an error here — the song genuinely starts wherever it starts
    // inside the file, and the shared mapping places the footage
    // accordingly. The only questions are whether the sound match
    // found it, and whether Jaizon has fine-tuned since.
    if (take.syncSource === 'fileCorrelation') return `Synced by sound match${adjustSuffix}`;
    if (take.syncOffsetSeconds === undefined) {
      return `Aligned to the song's start — nudge to fine-tune${adjustSuffix}`;
    }
    return `Sync estimated${adjustSuffix}`;
  }
  const offset = take.syncOffsetSeconds;
  if (offset === undefined) return `Sync unmeasured${adjustSuffix}`;
  const provenance =
    take.syncSource === 'fileCorrelation'
      ? ' · measured from file'
      : take.syncSource === 'nativeCapture'
        ? ' · measured at capture'
        : ' · sync estimated';
  const magnitude = Math.abs(offset);
  if (magnitude <= 0.04) return `In sync${provenance}${adjustSuffix}`;
  if (magnitude <= 0.1) return `In sync · slight offset${provenance}${adjustSuffix}`;
  return `Off sync${provenance} — check before export${adjustSuffix}`;
}

/**
 * Song-referenced calibration preview for one take: a synthetic
 * one-segment EDL converted with the SAME edlToCompositeRequest the
 * Editor uses, so the rail card plays the take against the master
 * song exactly as a cut at the take's region start would (master song
 * only — the take's own audio stays muted, per the EDL audio policy).
 * The segment's source start comes from the ONE shared offset
 * (takeSyncOffsetSeconds: measured offset + manual frame
 * calibration), so a nudge here previews identically to the real
 * edit. The requestKey carries every sync input, so a nudge — or a
 * fresh file measurement landing — rebuilds the preview.
 */
function calibrationPreviewFor(take: Take, songUri: string): { request: CompositeRequest; requestKey: string } {
  const fps = DEFAULT_FPS;
  const durationFrames = secondsToFrames(take.durationSeconds ?? 0, fps);
  const sourceStartFrame = Math.max(
    0,
    sourceFrameForTimelineFrame(0, takeSyncOffsetSeconds(take, take.trackOffsetSeconds, fps), fps),
  );
  const edl: Edl = {
    ...emptyEdl(fps),
    segments: [
      {
        id: `sync-preview-${take.id}`,
        takeId: take.id,
        timelineStartFrame: 0,
        sourceStartFrame,
        durationFrames,
      },
    ],
    totalFrames: durationFrames,
    audio: { uri: songUri, regionStartFrame: secondsToFrames(take.trackOffsetSeconds, fps), volume: 1 },
  };
  const request = edlToCompositeRequest(edl, (id) => (id === take.id ? take.uri : undefined));
  const requestKey = [
    'sync-preview',
    take.id,
    take.syncAdjustFrames ?? 0,
    take.syncOffsetSeconds ?? 'unmeasured',
    take.syncSource ?? 'legacy',
    songUri,
  ].join('|');
  return { request, requestKey };
}

/**
 * What a record-button tap means, by arm window (pass-3 P1). The
 * pre-recording window — audio mode, seek, native arm — runs with
 * startingRef true but the `recording` STATE still false (it flips
 * only once the session setup is live), and the old handler
 * returned early there: a stop tap in that window was swallowed
 * and the take recorded on. Now every arm window queues the stop
 * (stopRecording sets pendingStopRef while starting, and
 * beginRecording honours it the moment capture is running), the
 * countdown/count-in windows cancel, and only a truly idle tap
 * starts. Pure on purpose: the pass-3 tests extract and run this
 * exact function over every window.
 */
export function recordPressAction(state: {
  starting: boolean;
  recording: boolean;
  countingDown: boolean;
  countIn: boolean;
  hasTrack: boolean;
}): 'queue-stop' | 'stop' | 'cancel-countdown' | 'pick-track' | 'start' {
  if (state.starting) return 'queue-stop';
  if (state.recording) return 'stop';
  if (state.countingDown || state.countIn) return 'cancel-countdown';
  if (!state.hasTrack) return 'pick-track';
  return 'start';
}

/** The rail tile's thumbnail moment: 40% into the take. */
function railSampleSeconds(take: Take): number {
  return take.durationSeconds ? Math.max(0.1, take.durationSeconds * 0.4) : 0.5;
}

/**
 * Motion-1 (2026-12-24) — calm, UI-thread motion for this screen.
 * Everything below is presentational only: no capture, sync, or
 * navigation logic reads any of it.
 *
 * Live Reduce Motion state via AccessibilityInfo: flipping the system
 * setting mid-session turns the pops/springs off (and back on)
 * without a relaunch. The layout-animation builders additionally
 * carry ReduceMotion.System as a belt-and-braces gate.
 */
function useReduceMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let alive = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (alive) setReduced(enabled);
    });
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  return reduced;
}

/** Pressable that accepts Reanimated entering/exiting/layout props. */
const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/**
 * Rail tile arrival: slides in from the left edge with a soft spring
 * (ζ≈0.8 — settles, barely overshoots). Runs for a newly landed take
 * while the rail is open, and as the rail's opening gesture for the
 * tiles already there.
 */
const railTileEntering = () =>
  FadeInLeft.springify().damping(22).stiffness(240).mass(0.8).reduceMotion(ReduceMotion.System);

/**
 * Rail tile removal (delete): shrinks to 0.8 and fades over 200ms
 * while siblings close the gap on the layout spring below — the
 * delete itself is immediate, only the visual departure animates.
 */
const railTileExiting = () =>
  new Keyframe({
    0: { opacity: 1, transform: [{ scale: 1 }] },
    100: { opacity: 0, transform: [{ scale: 0.8 }] },
  })
    .duration(200)
    .reduceMotion(ReduceMotion.System);

/** Gap-close / reshuffle spring shared by every rail cell. */
const railCellLayout = () =>
  LinearTransition.springify().damping(24).stiffness(260).mass(0.8).reduceMotion(ReduceMotion.System);

/**
 * Last-take thumbnail landing (bottom-left, rail collapsed): the new
 * take's frame pops into its slot — scale 0.8→1 with a small rise —
 * so a saved take visibly arrives somewhere even with the rail shut.
 * Keyed by take id at the call site, so it runs once per new take.
 */
const lastTakeEntering = () =>
  new Keyframe({
    0: { opacity: 0, transform: [{ scale: 0.8 }, { translateY: 6 }] },
    100: { opacity: 1, transform: [{ scale: 1 }, { translateY: 0 }] },
  })
    .duration(300)
    .reduceMotion(ReduceMotion.System);

/**
 * Countdown / count-in number with a scale-pop: each new value
 * (remounted via key at the call site) starts at 1.18 scale, faded,
 * and settles to 1 on a soft spring — a heartbeat, not a bounce.
 * Reduce Motion: rendered static.
 */
function CountdownPop({
  value,
  textStyle,
  reducedMotion,
}: {
  value: number;
  textStyle: React.ComponentProps<typeof Text>['style'];
  reducedMotion: boolean;
}) {
  const settle = useSharedValue(reducedMotion ? 1 : 0);
  useEffect(() => {
    if (!reducedMotion) {
      settle.value = withSpring(1, { damping: 17, stiffness: 260, mass: 0.8 });
    }
  }, [reducedMotion, settle]);
  const style = useAnimatedStyle(() => ({
    opacity: settle.value,
    transform: [{ scale: 1.18 - 0.18 * settle.value }],
  }));
  return (
    <Animated.View style={style} pointerEvents="none">
      <Text style={textStyle}>{value}</Text>
    </Animated.View>
  );
}

/**
 * Top-bar control: a BARE glyph on the camera — no blur disc, and no
 * solid teal disc when active (QA-B3). White at rest, teal glyph only
 * when active; the 44pt hit area stays, the chrome doesn't. A soft
 * shadow keeps the glyph legible over bright footage.
 */
/** Memoized: with stable onPress props these bail out of the
 *  10Hz elapsed ticks while recording. */
const TopGlyphButton = memo(function TopGlyphButton({
  icon,
  accessibilityLabel,
  active,
  disabled,
  onPress,
}: {
  icon: React.ComponentProps<typeof Ionicons>['name'];
  accessibilityLabel: string;
  active?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      style={({ pressed }) => [
        styles.topGlyphButton,
        disabled && styles.topGlyphDisabled,
        pressed && !disabled && styles.topGlyphPressed,
      ]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled, selected: !!active }}
      accessibilityLabel={accessibilityLabel}>
      <Ionicons
        name={icon}
        size={26}
        color={active ? colors.accent : '#FFFFFF'}
        style={styles.topGlyph}
      />
    </Pressable>
  );
});


/**
 * Recording leaves (perf audit 2026-12-24, P0): elapsed ticks at
 * 10Hz for the whole take and the metronome dot at 2Hz. As screen
 * state they re-rendered the entire camera screen (overlay, takes
 * rail, pills, sheets) on every tick — exactly when the JS thread
 * should be quietest. Now both live in TickStores and only these
 * leaves subscribe. The deadline/stop logic in the parent is
 * untouched: it already ran on refs + wall clock, and the interval
 * still fires at 100ms — it just publishes to the store instead of
 * setState. Display only; capture/sync timing is unchanged.
 */
function BeatDot({ beatStore }: { beatStore: TickStore<boolean> }) {
  const beatFlash = useTickValue(beatStore);
  return <View style={[styles.beatDot, beatFlash && styles.beatDotOn]} />;
}

function RecordingPill({
  elapsedStore,
  beatStore,
  metronome,
  regionLengthSeconds,
  top,
}: {
  elapsedStore: TickStore<number>;
  beatStore: TickStore<boolean>;
  metronome: boolean;
  regionLengthSeconds: number | null;
  top: number;
}) {
  // The readout shows whole seconds (formatTime floors), so
  // subscribe to the floored second: 1 render/sec, not 10.
  const getSecond = useCallback(() => Math.floor(elapsedStore.get()), [elapsedStore]);
  const elapsedSecond = useSyncExternalStore(elapsedStore.subscribe, getSecond, getSecond);
  return (
    <View style={[styles.recordingPill, { top }]} pointerEvents="none">
      <View style={styles.recordingDot} />
      <Text style={styles.recordingText}>
        {formatTime(elapsedSecond)}
        {regionLengthSeconds !== null ? ` / ${formatTime(regionLengthSeconds)}` : ''}
      </Text>
      {metronome ? <BeatDot beatStore={beatStore} /> : null}
    </View>
  );
}

/** Record button + progress ring: the ring interpolates between
 *  10Hz samples on the UI thread (RecordButton), so this leaf is
 *  the only thing that re-renders per elapsed tick. */
function LiveRecordButton({
  elapsedStore,
  recording,
  regionLengthSeconds,
  onPress,
}: {
  elapsedStore: TickStore<number>;
  recording: boolean;
  regionLengthSeconds: number | null;
  onPress: () => void;
}) {
  const elapsed = useTickValue(elapsedStore);
  const progress =
    recording && regionLengthSeconds !== null && regionLengthSeconds > 0
      ? elapsed / regionLengthSeconds
      : null;
  return <RecordButton recording={recording} onPress={onPress} progress={progress} />;
}

export default function CameraScreen() {
  const insets = useSafeAreaInsets();
  const studio = useStudio();
  const {
    track,
    takes,
    facing,
    setFacing,
    torch,
    setTorch,
    mirror,
    zoom,
    setZoom,
    countdown,
    setCountdown,
    resolution,
    gridOverlay,
    levelGuide,
    audioOffsetMs,
    captureQuality,
    stabilization,
    lockExposureWhileRecording,
    countInBeats,
    setCountInBeats,
    metronome,
  } = studio;

  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const [micPermission, requestMicPermission] = useMicrophonePermissions();

  const reducedMotion = useReduceMotion();
  const [countingDown, setCountingDown] = useState<number | null>(null);
  const [countIn, setCountIn] = useState<number | null>(null);
  const [beatStore] = useState(() => new TickStore(false));
  const [recording, setRecording] = useState(false);

  /**
   * Front-facing flash (Jaizon, 2026-11-08): the front camera has no torch
   * LED, so with torch ON and the FRONT camera active, recording lights the
   * screen instead — warm-white overlay + full system brightness, restored
   * when recording stops. Back camera keeps using the real torch
   * (enableTorch on CameraView).
   */
  const frontFlashActive = facing === 'front' && torch && recording;
  const savedBrightnessRef = useRef<number | null>(null);
  useEffect(() => {
    if (!frontFlashActive) return;
    let alive = true;
    void Brightness.getBrightnessAsync()
      .then((v) => {
        if (!alive) return;
        savedBrightnessRef.current = v;
        void Brightness.setBrightnessAsync(1).catch(() => undefined);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      const prev = savedBrightnessRef.current;
      savedBrightnessRef.current = null;
      if (prev !== null) void Brightness.setBrightnessAsync(prev).catch(() => undefined);
    };
  }, [frontFlashActive]);
  // Elapsed: tick store, not state (see RecordingPill). The alias
  // keeps the recording interval's call site unchanged.
  const [elapsedStore] = useState(() => new TickStore(0));
  const setElapsed = elapsedStore.set;
  const [trackOpen, setTrackOpen] = useState(false);
  const [zoomOpen, setZoomOpen] = useState(false);
  const [timersOpen, setTimersOpen] = useState(false);

  // Takes rail (left side): the takes stack up here as they're recorded
  // — this replaces the separate Takes screen. A tapped tile opens the
  // preview card below.
  const [railPreviewId, setRailPreviewId] = useState<string | null>(null);
  const [railPaused, setRailPaused] = useState(false);
  // The takes rail starts COLLAPSED (Jaizon, 2026-11-09) — a slim
  // pull-tab on the left edge; tap to expand, chevron to collapse.
  const [railOpen, setRailOpen] = useState(false);
  const [, setRailThumbTick] = useState(0);
  useEffect(() => {
    let alive = true;
    const missing = takes.filter((t) => getCachedThumbnail(t.uri, railSampleSeconds(t)) === undefined);
    if (missing.length === 0) return;
    void Promise.all(missing.map((t) => loadThumbnails(t.uri, [railSampleSeconds(t)]))).then(() => {
      if (alive) setRailThumbTick((n) => n + 1);
    });
    return () => {
      alive = false;
    };
  }, [takes]);

  const railPreviewTake = railPreviewId ? (takes.find((t) => t.id === railPreviewId) ?? null) : null;
  const edlTakeIds = useMemo(() => new Set((studio.edl?.segments ?? []).map((seg) => seg.takeId)), [studio.edl]);
  const [appActive, setAppActive] = useState(true);
  const [isFocused, setIsFocused] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);

  // No track display on the camera (Jaizon, 2026-11-09): with no
  // track set, entering Record opens the song/part picker ONCE —
  // pick the song and the part, then the camera just knows. The
  // musical-notes button in the top bar reopens it any time.
  const autoOpenedTrackRef = useRef(false);
  useEffect(() => {
    if (!studio.hydrated || !isFocused || track || autoOpenedTrackRef.current) return;
    autoOpenedTrackRef.current = true;
    setTrackOpen(true);
  }, [studio.hydrated, isFocused, track]);

  const cameraRef = useRef<CameraView>(null);
  const recordPromiseRef = useRef<Promise<{ uri: string } | undefined> | null>(null);
  const recordStartRef = useRef(0);
  // Recording-session bookkeeping (intermittent stop/duration bugs,
  // Jaizon 2026-11-08): every recording gets a session id; intervals and
  // promise handlers capture theirs and ignore themselves if a newer
  // session has started — a late-finishing take can no longer kill the
  // next take's timer or scramble its duration. stopAtRef freezes the
  // moment stop was requested, so the saved duration is measured at
  // STOP time, not whenever the camera finishes writing the file.
  const recordSessionRef = useRef(0);
  const stopAtRef = useRef<number | null>(null);
  const countdownTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const countInTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const elapsedTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const energyAccRef = useRef<SectionEnergyAccumulator | null>(null);
  const zoomAtPinchStartRef = useRef(0);
  // Latest zoom for the memoized pinch gesture below: the gesture
  // object is created once, so onBegin reads the current zoom from
  // this ref (updated in an effect) instead of a render closure.
  const zoomRef = useRef(zoom);
  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);

  // Stable top-bar / sheet callbacks (perf audit 2026-12-24): inline
  // arrows defeated TopGlyphButton/TrackSheet memoization on every
  // 10Hz elapsed tick.
  const openTrackSheet = useCallback(() => setTrackOpen(true), []);
  const closeTrackSheet = useCallback(() => setTrackOpen(false), []);
  const toggleTorch = useCallback(() => { hapticSelection(); setTorch((v) => !v); }, [setTorch]);
  const flipCamera = useCallback(() => {
    hapticSelection();
    setFacing((f) => (f === 'back' ? 'front' : 'back'));
  }, [setFacing]);

  // NATIVE CAPTURE availability: when the compositor module's
  // capture engine is linked, it owns the preview AND the recording
  // (AVCaptureSession + the song player on one host clock, reporting
  // the song position at the first real frame). When it isn't (Expo
  // Go), the expo-camera path below runs exactly as before.
  const useNativeCapture = isCaptureAvailable();
  // Pre-warm the native song player while this screen is up: the
  // module builds a standing, pre-loaded player for the current
  // track so pressing record adopts it instead of paying the cold
  // load inside the take (Jaizon: the first takes of a session
  // lagged and messed up until the app "caught up"). No-op on the
  // expo-camera path and in Expo Go.
  useEffect(() => {
    if (!isFocused || !useNativeCapture) return;
    void prepareSong(track?.uri ?? null).catch(() => undefined);
  }, [isFocused, track?.uri, useNativeCapture]);

  // Capture quality (Settings): keep the module's session
  // configuration in step with the preference. Best-effort like
  // prepareSong — a no-op in Expo Go / on the expo-camera path.
  useEffect(() => {
    if (!isFocused || !useNativeCapture) return;
    void setCaptureQuality(captureQuality).catch(() => undefined);
  }, [isFocused, captureQuality, useNativeCapture]);

  // Capture enhancements (Settings): stabilization (auto) and the
  // record-time exposure lock, pushed to the coordinator with the
  // same best-effort pattern as the quality above.
  useEffect(() => {
    if (!isFocused || !useNativeCapture) return;
    void setCaptureStabilization(stabilization).catch(() => undefined);
  }, [isFocused, stabilization, useNativeCapture]);
  useEffect(() => {
    if (!isFocused || !useNativeCapture) return;
    void setCaptureExposureLock(lockExposureWhileRecording).catch(() => undefined);
  }, [isFocused, lockExposureWhileRecording, useNativeCapture]);

  // Keep the screen awake through the whole capture flow (Jaizon:
  // "it falls asleep while recording") — from the countdown through
  // the take. Released the moment neither is active, and on unmount.
  useEffect(() => {
    if (recording || countingDown !== null) {
      void activateKeepAwakeAsync('mvmt-record').catch(() => undefined);
    } else {
      void deactivateKeepAwake('mvmt-record').catch(() => undefined);
    }
  }, [recording, countingDown]);
  useEffect(
    () => () => {
      setRecordingActive(false);
      void deactivateKeepAwake('mvmt-record').catch(() => undefined);
    },
    [],
  );


  // Track playback — the sync master clock for takes.
  //
  // keepAudioSessionActive is LOAD-BEARING on every player on this
  // screen (Jaizon, 2026-11-13: the countdown "still bugs every
  // other take" — the 2026-11-10 audio-mode-flip removal did NOT fix
  // it). Why: expo-audio 58 deactivates the SHARED AVAudioSession
  // 100ms after any of its players finishes or pauses
  // (onPlaybackComplete / pause → deactivateSession), and its
  // "is the session in use" check consults ONLY expo-audio's own
  // registry — the native capture module's song player and
  // AVCaptureSession are invisible to it. With the default false,
  // every countdown cue schedules a setActive(false): the 'go' cue
  // fires at the exact moment a take starts and finishes 0.22s in,
  // so the deactivation lands ~0.3s into EVERY countdown take,
  // silencing the song / disrupting the mic right under the native
  // capture — while setAudioModeAsync in beginRecording only sets
  // the category and never re-activates the session, and the native
  // module deliberately never touches AVAudioSession. With true,
  // each player registers as a session activity keeper on play and
  // expo-audio can never deactivate the session while this screen
  // is mounted; on unmount the players release and normal
  // deactivation resumes. Do NOT remove this option.
  const player = useAudioPlayer(track?.uri ?? null, { keepAudioSessionActive: true });
  // Duration ONLY (perf audit P0): useAudioPlayerStatus re-rendered
  // this screen on every status update (currentTime included)
  // while the song plays, though nothing here reads position.
  // A listener that publishes only duration changes keeps the
  // exact same values with none of the tick renders.
  // URI-TAGGED duration (pass-3 P1): the bare number used to
  // outlive a track switch, so the previous song's length could be
  // written to — and read for — the new song. The tag is the song
  // this player was created for (useAudioPlayer recreates the
  // player per source; an in-flight status event from the old
  // player keeps its old tag and is ignored below).
  const [playerDurationTag, setPlayerDurationTag] = useState<{ uri: string; seconds: number } | null>(null);
  const playerDuration =
    playerDurationTag && playerDurationTag.uri === track?.uri ? playerDurationTag.seconds : 0;
  useEffect(() => {
    const measuredUri = track?.uri;
    if (!measuredUri) return;
    const apply = (duration: number) => {
      if (duration > 0) {
        setPlayerDurationTag((current) =>
          current && current.uri === measuredUri && current.seconds === duration
            ? current
            : { uri: measuredUri, seconds: duration },
        );
      }
    };
    apply(player.currentStatus.duration);
    const sub = player.addListener('playbackStatusUpdate', (status) => apply(status.duration));
    return () => sub.remove();
  }, [player, track?.uri]);

  // Timer/count-in sounds (Jaizon asked for audible cues): a short beep
  // for each camera-timer second, a click for each count-in beat, and a
  // higher "go" tone the moment recording actually starts.
  const beepPlayer = useAudioPlayer(require('../../../assets/sounds/beep.wav'), { keepAudioSessionActive: true });
  const clickPlayer = useAudioPlayer(require('../../../assets/sounds/click.wav'), { keepAudioSessionActive: true });
  const goPlayer = useAudioPlayer(require('../../../assets/sounds/go.wav'), { keepAudioSessionActive: true });
  const playCue = useCallback(async (which: 'beep' | 'click' | 'go') => {
    const p = which === 'beep' ? beepPlayer : which === 'click' ? clickPlayer : goPlayer;
    try {
      // Await the seek: the old fire-and-forget seekTo raced play(),
      // so on some takes play() ran while the cue player still sat at
      // its previous END position and the cue completed instantly
      // (never sounding) — one more source of every-other-take
      // nondeterminism in this path.
      await p.seekTo(0);
      p.play();
    } catch {
      /* cue sounds are best-effort */
    }
  }, [beepPlayer, clickPlayer, goPlayer]);
  const timerWasUsedRef = useRef(false);
  const stopRequestedRef = useRef(false);
  // Capture-start in flight (audio mode / seek / native arm): a second
  // record tap in this window used to start a SECOND session racing
  // the first, and a stop tap called stopCapture before startCapture
  // had resolved, orphaning the running capture. startingRef makes
  // beginRecording single-flight; pendingStopRef queues a manual stop
  // until capture is actually running.
  const startingRef = useRef(false);
  const pendingStopRef = useRef(false);
  /**
   * Landing context for the CURRENT recording session: the region
   * start / length are locals of beginRecording, but the take lands
   * asynchronously and its stop can be triggered from outside that
   * closure (the record button) — so the values the shared landing
   * pipeline needs ride here, along with which capture path the
   * session is on.
   */
  const recordContextRef = useRef<{
    session: number;
    regionStartSeconds: number;
    lengthSeconds: number | null;
    native: boolean;
  } | null>(null);
  /**
   * Sessions for which stopCapture has already been invoked — the
   * deadline and a manual tap can race, and the module must be
   * stopped exactly once per take.
   */
  const nativeStopSessionRef = useRef(0);

  useFocusEffect(
    useCallback(() => {
      setIsFocused(true);
      return () => {
        setIsFocused(false);
        // Leaving the camera (e.g. into Takes/Edit/Export) must never
        // leave the track playing behind the new screen.
        try {
          player.pause();
        } catch {
          /* player already released */
        }
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );

  // Latest takes, mirrored into a ref for async sync work: a file
  // measurement that resolves after the user deleted the take or
  // switched projects must not patch anything (updateTake would
  // no-op on a missing id anyway — this makes the intent explicit
  // and avoids even the state write).
  const liveTakesRef = useRef(takes);
  useEffect(() => {
    liveTakesRef.current = takes;
  }, [takes]);

  /**
   * FILE-BASED SYNC REFINEMENT — after a take exists, ask the native
   * engine to measure its TRUE capture offset from the recorded file
   * itself (correlation of the song bleed in the take's mic audio
   * against the master song). Fire-and-forget: it NEVER blocks or
   * fails a save, and any outcome other than a confident 'measured'
   * leaves the take exactly as it is.
   *
   * The expected position is ACOUSTIC — where the song should be at
   * the take's start if the stored offset is right. The stored JS
   * offset had the Settings audio correction (audioOffsetMs)
   * SUBTRACTED out at record time; correlation hears the song as
   * actually emitted, so the expectation adds it back. Symmetrically,
   * the measured result is stored with NO audioOffset subtraction:
   * the file's timeline already embodies the acoustic path.
   */
  const refineTakeSyncFromFile = useCallback(
    async (candidate: {
      id: string;
      uri: string;
      trackOffsetSeconds: number;
      syncOffsetSeconds?: number;
      syncSource?: Take['syncSource'];
    }) => {
      // PRECEDENCE: a 'nativeCapture' measurement is authoritative —
      // the module owned both clocks at record time — so correlation
      // must NEVER overwrite it. This one guard covers both callers
      // (the take-landing refinement and the legacy upgrade pass).
      if (candidate.syncSource === 'nativeCapture') return;
      if (!track || !isCompositorAvailable()) return;
      let result: TakeSyncMeasurement;
      try {
        result = await measureTakeSync(
          candidate.uri,
          track.uri,
          candidate.trackOffsetSeconds + (candidate.syncOffsetSeconds ?? 0) + audioOffsetMs / 1000,
          2,
        );
      } catch {
        // Module unlinked in this build — same as status 'error':
        // keep the player-sample estimate.
        return;
      }
      // The apply policy (precedence, confident-only, never touches the
      // manual syncAdjustFrames) is pure and tested: src/lib/takeSync.ts.
      // The stored offset is relative to the region start (positive =
      // capture started late), on the acoustic timeline (see above).
      const patch = measuredSyncPatch(candidate, result);
      if (!patch) return;
      // Gone meanwhile (deleted, or the user switched projects)?
      if (!liveTakesRef.current.some((t) => t.id === candidate.id)) return;
      studio.updateTake(candidate.id, patch);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [audioOffsetMs, track],
  );

  /**
   * IMPORTED-TAKE SYNC — the import counterpart of the refinement
   * above. An imported video can contain the song starting ANYWHERE
   * inside it (filmed while the song played, a screen recording,
   * another camera's angle), so instead of a ±2s window around the
   * region start this runs the engine's FULL-SONG search (a window
   * request beyond the local clamp — see measureTakeSync) and lets
   * the correlation find where the song actually begins. Same gates,
   * same stored fields, same precedence afterwards: a confident
   * match lands as 'fileCorrelation' with syncOffsetSeconds =
   * measured song position at the first frame − the take's region
   * start. For imports that value is legitimately LARGE, so — unlike
   * the landing pipeline's player/native samples — no sanity bound
   * applies. No audioOffset term either: nothing was ever estimated
   * in JS for an import, so the acoustic result stores as-is.
   *
   * Any non-'measured' outcome leaves the take unmeasured, which the
   * shared mapping reads as "video start aligned to the region
   * start" — the honest fallback, fine-tunable with the rail card's
   * sync steppers. Returns the outcome for the import notice;
   * 'deferred' means there is nothing to measure against yet (no
   * track, or the engine isn't linked) — the legacy pass below picks
   * the take up when a track exists.
   */
  const syncImportedTake = useCallback(
    async (candidate: {
      id: string;
      uri: string;
      trackOffsetSeconds: number;
    }): Promise<'measured' | 'unmeasured' | 'deferred'> => {
      if (!track || !isCompositorAvailable()) return 'deferred';
      let songDurationSeconds = track.durationSeconds;
      if (!songDurationSeconds || songDurationSeconds <= 0) {
        try {
          songDurationSeconds = (await inspectAsset(track.uri)).durationSeconds;
        } catch {
          return 'deferred';
        }
      }
      if (!songDurationSeconds || songDurationSeconds <= 0) return 'deferred';
      let result: TakeSyncMeasurement;
      try {
        // Expected = mid-song, window = the whole song: the request
        // beyond the ±10s local clamp is what switches the engine
        // into its full-range mode.
        result = await measureTakeSync(candidate.uri, track.uri, songDurationSeconds / 2, songDurationSeconds);
      } catch {
        return 'deferred';
      }
      const patch = measuredSyncPatch(candidate, result);
      if (!patch) return 'unmeasured';
      // Gone meanwhile (deleted mid-measurement)? Nothing to patch.
      if (!liveTakesRef.current.some((t) => t.id === candidate.id)) return 'unmeasured';
      studio.updateTake(candidate.id, patch);
      return 'measured';
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [track],
  );

  // LEGACY SYNC UPGRADE — takes recorded before file-based
  // measurement existed carry player-sample estimates (or nothing)
  // and no syncSource. Once per project per mount, on focus, quietly
  // run the same file measurement over them — SEQUENTIALLY (the
  // correlation is real native work; never fan it out) and silently
  // (no notices, no UI). Idempotent via syncSource: once a take is
  // file-measured it is never a candidate again. Bails the moment
  // focus is lost. IMPORTED takes whose sync was deferred (imported
  // before any track existed) are candidates here too — the early
  // return above leaves the pass un-run while there is no track, so
  // when a track arrives this is what measures them.
  const syncUpgradedProjectRef = useRef<string | null>(null);
  useFocusEffect(
    useCallback(() => {
      if (!track || !isCompositorAvailable()) return;
      if (takes.length === 0) return; // Store still hydrating — retry on a later focus.
      const projectKey = studio.activeProjectId ?? 'no-active-project';
      if (syncUpgradedProjectRef.current === projectKey) return;
      syncUpgradedProjectRef.current = projectKey;
      const candidates = takes.filter((t) => t.syncSource === undefined);
      if (candidates.length === 0) return;
      let alive = true;
      void (async () => {
        for (const candidate of candidates) {
          if (!alive) return;
          // Imported takes get the full-song search (their song can
          // start anywhere in the file); recorded takes get the
          // local refinement around their known start.
          if (candidate.source === 'imported') {
            await syncImportedTake(candidate);
          } else {
            await refineTakeSyncFromFile(candidate);
          }
        }
      })();
      return () => {
        alive = false;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [refineTakeSyncFromFile, syncImportedTake, takes, track]),
  );

  // iOS camera-session interruptions (call, Siri, Control Centre, app
  // backgrounding) end or suspend the capture session. Handle them
  // explicitly: the CameraView `active` prop follows AppState, and when the
  // app becomes active again we resumePreview() so the native preview
  // restarts cleanly instead of sitting on a frozen last frame.
  // (This is a native AVCaptureSession preview — there is no webview or
  // <video> element here, so the web version's pause-glyph problem, which
  // came from a paused HTML <video>, cannot occur. See README.)
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      const active = state === 'active';
      setAppActive(active);
      if (active) {
        // Restart the preview after an interruption/backgrounding.
        cameraRef.current?.resumePreview().catch(() => {
          // Preview may already be running — resuming is best-effort.
        });
      }
    });
    return () => sub.remove();
  }, []);

  // Learn the track duration once the player loads it — tagged
  // with the song it was measured from, so a late write after a
  // switch is dropped by the store, never stamped on the new song.
  useEffect(() => {
    if (playerDurationTag && playerDurationTag.seconds > 0) {
      studio.setTrackDuration(playerDurationTag.seconds, playerDurationTag.uri);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playerDurationTag]);

  // Sample the track's real energy (RMS) while it plays during a take, so
  // the section table the shuffle engine uses is cached, not recomputed.
  useEffect(() => {
    player.setAudioSamplingEnabled(true);
    const sub = player.addListener('audioSampleUpdate', (sample) => {
      const acc = energyAccRef.current;
      if (!acc) return;
      const channel = sample.channels[0];
      if (channel) acc.addSample(sample.timestamp, rmsOfFrames(channel.frames));
    });
    return () => sub.remove();
  }, [player]);

  useEffect(
    () => () => {
      if (countdownTimerRef.current) clearInterval(countdownTimerRef.current);
      if (countInTimerRef.current) clearInterval(countInTimerRef.current);
      if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current);
    },
    [],
  );

  // Metronome beat flash while recording (Settings → Audio): a soft dot
  // pulsing at the assumed 120 BPM grid the sections are built on.
  useEffect(() => {
    if (!recording || !metronome) return;
    const timer = setInterval(() => beatStore.set(!beatStore.get()), 500);
    return () => clearInterval(timer);
  }, [recording, metronome, beatStore]);

  const flashNotice = useCallback((message: string) => {
    setNotice(message);
    setTimeout(() => setNotice((current) => (current === message ? null : current)), 2600);
  }, []);

  // Forward navigation: the takes live on this screen's left rail now
  // (no separate Takes screen). Next ALWAYS goes to the Editor — the
  // shuffle screen — never straight to Export, even when a cut already
  // exists: landing on the cut first is how you re-shuffle or edit it
  // (Jaizon, 2026-11-09). Gated on the first take.
  const goForward = useCallback(() => {
    if (takes.length === 0) { hapticWarning(); return flashNotice('Record a take first'); }
    router.push('/project/editor');
  }, [flashNotice, takes.length]);

  const openRailPreview = useCallback((take: Take) => {
    hapticSelection();
    setRailPreviewId(take.id);
    setRailPaused(false);
  }, []);

  const renameRailTake = useCallback((take: Take) => {
    Alert.prompt(
      'Rename take',
      undefined,
      (name) => {
        const trimmed = (name ?? '').trim();
        studio.updateTake(take.id, { displayName: trimmed ? trimmed.slice(0, 40) : undefined });
      },
      'plain-text',
      take.displayName ?? '',
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const deleteRailTake = useCallback(
    (take: Take) => {
      const inCut = edlTakeIds.has(take.id);
      Alert.alert(
        'Delete take?',
        inCut
          ? 'This take is used in your cut — deleting it will clear the current edit.'
          : 'This take will be removed.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Delete',
            style: 'destructive',
            onPress: () => {
              hapticImpact('medium');
              studio.removeTake(take.id);
              if (inCut) studio.setEdl(null);
              setRailPreviewId(null);
            },
          },
        ],
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [edlTakeIds],
  );

  const handlePickTrack = useCallback(
    async (fromSheet = false) => {
      // The document picker is a native presentation; presenting it
      // over the track sheet's Modal can fail/behind-stack on iOS, so
      // close the sheet first, let its exit finish, then pick — and
      // reopen the sheet afterwards so the drag-cut step is next.
      if (fromSheet) {
        setTrackOpen(false);
        await new Promise((resolve) => setTimeout(resolve, 320));
      }
      // pickAudioTrack never rejects: cancelled stays silent, a real
      // picker failure gets the explanation.
      const picked = await pickAudioTrack();
      if (picked.status === 'picked') {
        hapticSuccess();
        studio.setTrack(picked.track);
        // Always land on the part picker after choosing a song —
        // picking from the record button used to skip the drag-cut
        // step entirely and record the whole song by default.
        setTrackOpen(true);
      } else if (picked.status === 'error') {
        hapticError();
        if (fromSheet) setTrackOpen(true);
        Alert.alert('Could not add that file', 'Try an MP3, M4A or WAV from Files.');
      } else if (fromSheet) {
        setTrackOpen(true);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // ---- Import a video as a take -----------------------------------
  // "Add whatever video you want and sync it to the audio" (Jaizon,
  // 2026-11-10): a picked video is copied into the takes folder,
  // probed, and added through the SAME store path as a recorded
  // take (addTake — seq numbering included), marked
  // source:'imported'. Its own audio is only ever used for sync
  // measurement; in the cut it is muted like every take (master song
  // only). Sync runs immediately when a track exists, and is
  // deferred to the legacy pass above when it doesn't.
  const [importing, setImporting] = useState(false);
  const importVideo = useCallback(
    async (from: 'library' | 'files') => {
      if (importing) return;
      setImporting(true);
      try {
        const pick = from === 'library' ? await pickVideoFromLibrary() : await pickVideoFromFiles();
        if (pick.status === 'cancelled') return;
        if (pick.status === 'error') {
          hapticError();
          flashNotice(pick.message);
          return;
        }
        if (pick.status === 'denied') {
          hapticError();
          Alert.alert(
            'Photo access needed',
            'Allow photo library access to add videos from Photos — or add the video from Files instead.',
          );
          return;
        }
        const probed = await importPickedVideo(pick.video);
        if (!probed.ok) {
          hapticError();
          flashNotice(probed.message);
          return;
        }
        // The region start in force NOW is the take's anchor: the
        // shared offset (takeSyncOffsetSeconds) maps the take
        // against it exactly like a recorded take's.
        const regionStartSeconds = studio.trackRegion.startSeconds;
        const take: Take = {
          id: probed.probe.id,
          uri: probed.probe.uri,
          createdAt: Date.now(),
          facing: 'back', // neutral — imports have no camera; UI keys off `source`
          source: 'imported',
          durationSeconds: probed.probe.durationSeconds,
          ...(probed.probe.width ? { width: probed.probe.width } : {}),
          ...(probed.probe.height ? { height: probed.probe.height } : {}),
          ...(probed.probe.fileSizeBytes ? { fileSizeBytes: probed.probe.fileSizeBytes } : {}),
          trackOffsetSeconds: regionStartSeconds,
        };
        studio.addTake(take);
        setRailOpen(true);
        const outcome = await syncImportedTake(take);
        flashNotice(
          outcome === 'measured'
            ? 'Video added — synced by sound match'
            : outcome === 'deferred' && !track
              ? 'Video added — pick the song and it will sync by sound'
              : "Video added — aligned to the song's start; fine-tune it in the take's Sync controls",
        );
      } catch {
        hapticError();
        flashNotice("That video couldn't be added — try another file");
      } finally {
        setImporting(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [flashNotice, importing, syncImportedTake, track],
  );

  const chooseImportSource = useCallback(() => {
    if (importing) return;
    Alert.alert('Add a video', 'It becomes a take in this project, synced to your song by its sound.', [
      { text: 'Photo Library', onPress: () => void importVideo('library') },
      { text: 'Files', onPress: () => void importVideo('files') },
      { text: 'Cancel', style: 'cancel' },
    ]);
  }, [importVideo, importing]);

  /**
   * THE take-landing pipeline — shared by BOTH capture paths, so a
   * take is measured, persisted and stored identically whichever
   * camera produced it. The session guard freezes duration at STOP
   * time, the persisted file's MEASURED duration replaces the
   * wall-clock value, and the sync fields follow the path's
   * measurement (see the sync branches below).
   */
  const landRecordedTake = useCallback(
    async (args: {
      session: number;
      /** The recorded file as the camera wrote it (cache URI); undefined = the recording failed. */
      rawUri: string | undefined;
      regionStartSeconds: number;
      lengthSeconds: number | null;
      /** JS player samples — expo-camera path only; null on the native path. */
      songStartSeconds: number | null;
      songEndSeconds: number | null;
      /** Native-capture first-frame measurement — null on the expo path. */
      nativeFirstFrameSongPositionSeconds: number | null;
      /** stopCapture's file-measured duration — null on the expo path (measured via probe instead). */
      nativeMeasuredDurationSeconds: number | null;
      /** stopCapture's file-measured frame size — null on the expo path. */
      nativeWidth: number | null;
      nativeHeight: number | null;
    }) => {
      const { session } = args;
      const mine = recordSessionRef.current === session;
      // Capture has ended on both paths by the time a take lands:
      // release the no-haptics-during-recording gate, then the stop thud.
      if (mine) { setRecordingActive(false); hapticRecordStop(); }
      if (mine && elapsedTimerRef.current) clearInterval(elapsedTimerRef.current);
      if (mine) setRecording(false);
      // Only the CURRENT session may pause the player: a late-landing
      // take pausing it would silence the song under the NEXT take.
      if (mine) player.pause();
      if (recordContextRef.current?.session === session) recordContextRef.current = null;
      if (!args.rawUri) {
        if (mine) { hapticError(); flashNotice('That take could not be saved — try recording again'); }
        return;
      }
      // Duration = stop time minus start time (both frozen above),
      // never the promise-resolution time. Then prefer the FILE's own
      // MEASURED duration when it can be read — stopCapture's value
      // on the native path, else native inspectAsset / the JS probe
      // (see measureTakeDurationSeconds) — it's the ground truth for
      // what actually got recorded, and it replaces the wall-clock
      // value.
      const stopAt = stopAtRef.current ?? Date.now();
      let durationSeconds = Math.max(0.1, (stopAt - recordStartRef.current) / 1000);
      if (args.lengthSeconds !== null) durationSeconds = Math.min(durationSeconds, args.lengthSeconds);
      // Persisting can throw (storage full, cache file gone): that
      // used to be an unhandled rejection and the take vanished
      // silently. Surface it; never lose a take without a word.
      let saved: Awaited<ReturnType<typeof persistTake>>;
      try {
        saved = await persistTake(args.rawUri);
      } catch {
        if (mine) { hapticError(); flashNotice('That take could not be saved — check storage and try again'); }
        return;
      }
      let measuredDurationSeconds = args.nativeMeasuredDurationSeconds;
      if (measuredDurationSeconds === null) {
        try {
          measuredDurationSeconds = await measureTakeDurationSeconds(saved.uri);
        } catch {
          measuredDurationSeconds = null;
        }
      }
      if (measuredDurationSeconds !== null) {
        durationSeconds =
          args.lengthSeconds !== null ? Math.min(measuredDurationSeconds, args.lengthSeconds) : measuredDurationSeconds;
      }
      // MEASURED SYNC fields — the session's samples arrive as args,
      // so a late-finishing take can only ever attach its OWN
      // measurements to its OWN Take. Either figure outside the
      // sanity bound means the measurement was untrustworthy — the
      // field is then left undefined (honestly unmeasured) rather
      // than stored.
      let syncOffsetSeconds: number | undefined;
      let syncDriftSeconds: number | undefined;
      let syncSource: Take['syncSource'];
      if (args.nativeFirstFrameSongPositionSeconds !== null) {
        // NATIVE CAPTURE — the module owned the camera AND the song
        // player on ONE host clock, so this is the item-clock song
        // position at the first REAL frame: the value the JS sample
        // below can only estimate (its spin-up error is exactly what
        // this path eliminates). Stored under the SAME definition as
        // the player-sample path —
        //
        //   syncOffsetSeconds = songPositionAtFirstFrame
        //                       − audioOffset − regionStart
        //
        // (the Settings audio correction was added to the position
        // startCapture was given, so it comes back out here) — so
        // takeSyncOffsetSeconds consumes both paths identically.
        const offset = args.nativeFirstFrameSongPositionSeconds - audioOffsetMs / 1000 - args.regionStartSeconds;
        if (Math.abs(offset) <= SYNC_MEASUREMENT_SANITY_SECONDS) {
          syncOffsetSeconds = offset;
          syncSource = 'nativeCapture';
        }
        // No drift figure on this path: drift exists to cross-check
        // TWO independent clocks (JS player vs camera) against each
        // other. The module runs one clock, so the number would be
        // meaningless — and drift is diagnostic-only everywhere.
      } else if (args.songStartSeconds !== null) {
        // PLAYER-SAMPLE path (expo-camera) —
        //
        //   syncOffsetSeconds = songStart − regionStart − audioOffset
        //
        // The seek targeted regionStart + audioOffsetMs/1000 (the
        // Settings Bluetooth/output-latency correction, applied
        // there on purpose) — subtracting that same correction here
        // leaves only the UNINTENDED capture error, matching the EDL
        // bridge's definition: positive = capture started late, so
        // the footage for a timeline frame lives earlier inside the
        // file.
        //
        //   syncDriftSeconds = (songEnd − songStart) − measuredDuration
        //
        // using the file's RAW measured duration (not the length-
        // clamped value stored as durationSeconds): how much the
        // song clock and the camera clock disagreed over this take.
        syncSource = 'playerSample';
        const offset = args.songStartSeconds - audioOffsetMs / 1000 - args.regionStartSeconds;
        if (Math.abs(offset) <= SYNC_MEASUREMENT_SANITY_SECONDS) {
          syncOffsetSeconds = offset;
          if (args.songEndSeconds !== null && measuredDurationSeconds !== null) {
            const drift = args.songEndSeconds - args.songStartSeconds - measuredDurationSeconds;
            if (Math.abs(drift) <= SYNC_MEASUREMENT_SANITY_SECONDS) {
              syncDriftSeconds = drift;
            }
          }
        }
      }
      studio.addTake({
        id: saved.id,
        uri: saved.uri,
        createdAt: Date.now(),
        facing,
        durationSeconds,
        fileSizeBytes: saved.fileSizeBytes,
        // The take starts at the region's start in the track.
        trackOffsetSeconds: args.regionStartSeconds,
        ...(syncOffsetSeconds !== undefined ? { syncOffsetSeconds } : {}),
        ...(syncDriftSeconds !== undefined ? { syncDriftSeconds } : {}),
        // Provenance for the offset above: 'nativeCapture' (module
        // measured it at record time), 'playerSample' (the JS
        // estimate, until the file-based refinement replaces it with
        // 'fileCorrelation'), or absent when nothing was measurable.
        ...(syncSource !== undefined ? { syncSource } : {}),
        ...(args.nativeWidth !== null && args.nativeHeight !== null
          ? { width: args.nativeWidth, height: args.nativeHeight }
          : {}),
      });
      // FILE-BASED SYNC REFINEMENT — fire-and-forget (see
      // refineTakeSyncFromFile): re-measure this take's capture
      // offset from the recorded file itself and upgrade the
      // estimate in place when the correlation is confident. It can
      // NEVER touch a 'nativeCapture' take (guarded inside the
      // refinement) — correlation is the fallback for expo-path and
      // legacy takes only. Runs whether or not the JS sample
      // survived the sanity bound — the expectation just falls back
      // to the region start.
      void refineTakeSyncFromFile({
        id: saved.id,
        uri: saved.uri,
        trackOffsetSeconds: args.regionStartSeconds,
        ...(syncOffsetSeconds !== undefined ? { syncOffsetSeconds } : {}),
        ...(syncSource !== undefined ? { syncSource } : {}),
      });
      // Cache the sampled section energies for the shuffle engine.
      // (Native-path takes contribute none — the JS player never
      // played — so previously cached sections simply stay.) Only the
      // current session's accumulator: a late take must not finish
      // (and cache) the NEXT take's partial sampling.
      if (mine && energyAccRef.current && energyAccRef.current.sampledSectionCount > 0) {
        studio.setTrackSections(energyAccRef.current.finish());
      }
      if (mine) {
        // Show the take landed: open the rail on it (same as import).
        // The old notice pointed at a "Takes" screen that no longer
        // exists while the rail stayed collapsed.
        setRailOpen(true);
        flashNotice('Take saved');
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [audioOffsetMs, facing, flashNotice, player, refineTakeSyncFromFile],
  );

  /**
   * Stop the native capture for `session` and land the take via the
   * shared pipeline. Invoked by BOTH the deadline interval and the
   * record button — the once-per-session guard makes their race
   * harmless (the module must be stopped exactly once per take). A
   * failed stopCapture mirrors recordAsync's rejection: the session
   * state is torn down and no take is saved.
   */
  const stopNativeTake = useCallback(
    (session: number) => {
      if (nativeStopSessionRef.current === session) return;
      nativeStopSessionRef.current = session;
      void (async () => {
        let result: StopCaptureResult | null = null;
        try {
          result = await stopCapture();
        } catch {
          result = null;
        }
        const ctx = recordContextRef.current;
        if (!result?.uri || !ctx || ctx.session !== session) {
          if (recordSessionRef.current === session) { setRecordingActive(false); hapticError(); }
          if (recordSessionRef.current === session) {
            if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current);
            setRecording(false);
          }
          if (recordContextRef.current?.session === session) recordContextRef.current = null;
          return;
        }
        await landRecordedTake({
          session,
          rawUri: result.uri,
          regionStartSeconds: ctx.regionStartSeconds,
          lengthSeconds: ctx.lengthSeconds,
          songStartSeconds: null,
          songEndSeconds: null,
          nativeFirstFrameSongPositionSeconds: result.firstFrameSongPositionSeconds,
          nativeMeasuredDurationSeconds: result.durationSeconds > 0 ? result.durationSeconds : null,
          nativeWidth: result.width > 0 ? result.width : null,
          nativeHeight: result.height > 0 ? result.height : null,
        });
      })();
    },
    [landRecordedTake],
  );

  // The arm sequence itself, run by beginRecording below under its
  // try/finally. Handled failures (audio mode, seek, native start,
  // camera gone) notice + return; anything ELSE that throws in
  // here — region math, player.play(), recordAsync throwing
  // synchronously — propagates to beginRecording's catch, which
  // unwinds the session. Before pass-3 such a throw left
  // startingRef stuck true and every later record tap dead until
  // remount. onCaptureStarted marks the point capture is actually
  // running, so the finally knows a queued stop was honoured
  // rather than abandoned.
  const beginRecordingArmed = useCallback(async (session: number, onCaptureStarted: () => void) => {
    // Start thud BEFORE capture begins (never during a take — mic
    // bleed / camera shake); the gate below then suppresses all
    // haptics until the take lands.
    hapticRecordStart();
    try {
      await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: true });
    } catch {
      hapticError();
      flashNotice('Audio problem: could not start recording — tap record to try again');
      return;
    }

    // The selected region is the single source of truth for what plays.
    const regionEff = effectiveRegion(studio.trackRegion, playerDuration || track?.durationSeconds);
    // The region start this take is recorded against: stored on the
    // take as trackOffsetSeconds AND used as the reference for the
    // measured sync offset below — one value, so the EDL bridge's
    // mapping (trackOffset − regionStart + syncOffset) stays coherent.
    const regionStartSeconds = regionEff?.startSeconds ?? studio.trackRegion.startSeconds ?? 0;

    // Fresh energy accumulation for this pass over the region.
    energyAccRef.current =
      track && regionEff
        ? new SectionEnergyAccumulator(regionEff.lengthSeconds, DEFAULT_BPM, regionEff.startSeconds)
        : null;

    // Sync at capture: the region restarts from its start at the same
    // moment the camera starts, so every take is time-aligned. The
    // Settings audio offset (Bluetooth/output-latency correction) shifts
    // the seek, and previews apply the same offset, so sync holds. The
    // RESIDUAL error this leaves (seek/play/camera-start latency) is no
    // longer assumed to be zero — it is measured per take (songStart
    // sample below, stored as Take.syncOffsetSeconds).
    if (useNativeCapture) {
      // The native module owns the song during capture — it plays the
      // track itself, on the same host clock as the camera — so the
      // JS player must stay silent: a second playback would double
      // the song and invalidate the first-frame measurement. The
      // module itself is started further below, after the shared
      // session setup, so the deadline and UI state are already live
      // if it fails.
    } else if (track) {
      try {
        await player.seekTo(Math.max(0, (regionEff?.startSeconds ?? 0) + audioOffsetMs / 1000));
      } catch {
        hapticError();
        flashNotice('Song problem: could not start playback — tap record to try again');
        return;
      }
      player.play();
    }
    if (timerWasUsedRef.current) {
      timerWasUsedRef.current = false;
      void playCue('go');
    }

    // LOCKED recording length — second attempt (Jaizon's device test:
    // takes stopped at 18s, 4s, and one saved as 9s). Root causes found:
    //  1. The old stop also fired when the AUDIO PLAYER's position
    //     passed the region end — but that player is shared, and its
    //     position can be stale (left at the end from a preview or the
    //     previous take), stopping a fresh take after a few seconds.
    //     The player position is NO LONGER a stop condition, ever.
    //  2. When the track's duration had not loaded yet, the region came
    //     back empty and the take recorded with NO limit at all. The
    //     length now falls back to the length the user picked.
    //  3. Sessions shared refs, so a late promise could scramble the
    //     next take. Everything below is guarded by the session id.
    // The ONE stop authority is the wall-clock deadline below, backed
    // by the camera's own maxDuration (set a touch LONGER, purely as a
    // safety net, so the app's stop always wins the race cleanly).
    const lengthSeconds = regionEff?.lengthSeconds ?? studio.trackRegion.durationSeconds ?? track?.durationSeconds ?? null;
    // Landing context for this session: the region/length are locals
    // here, but the take lands asynchronously (recordAsync promise on
    // the expo path, stopCapture on the native path) and the stop can
    // be triggered from outside this closure (the record button) — so
    // the values the landing pipeline needs ride in a ref.
    recordContextRef.current = { session, regionStartSeconds, lengthSeconds, native: useNativeCapture };
    recordStartRef.current = Date.now();
    stopAtRef.current = null;
    // A stop queued during the audio/seek window set
    // stopRequestedRef — resetting it here is safe ONLY because
    // pendingStopRef carries that intent to the capture-started
    // honour points below. Do not clear pendingStopRef here.
    stopRequestedRef.current = false;
    setElapsed(0);
    elapsedTimerRef.current = setInterval(() => {
      if (recordSessionRef.current !== session) return;
      // Capture still arming: the length clock starts at the first
      // real frame (recordStartRef resets then), so the deadline
      // must not fire — or stopCapture race startCapture — yet.
      if (startingRef.current) return;
      const elapsedNow = (Date.now() - recordStartRef.current) / 1000;
      setElapsed(lengthSeconds !== null ? Math.min(elapsedNow, lengthSeconds) : elapsedNow);
      if (stopRequestedRef.current) return;
      if (lengthSeconds !== null && Date.now() >= recordStartRef.current + lengthSeconds * 1000) {
        stopRequestedRef.current = true;
        stopAtRef.current = Date.now();
        if (useNativeCapture) {
          // stopCapture() resolves with the take and lands it.
          stopNativeTake(session);
        } else {
          player.pause();
          cameraRef.current?.stopRecording();
        }
      }
    }, 100);
    setRecordingActive(true);
    setRecording(true);
    setRailOpen(false);

    if (useNativeCapture) {
      // NATIVE CAPTURE start — the module starts the song (at the
      // seek target the expo path would have used: region start + the
      // Settings audio correction) and the camera together, and will
      // report the item-clock song position at the first real frame
      // when the take stops. If it cannot start, there is NO seamless
      // fallback to expo-camera: that CameraView is not mounted on
      // this path, and mounting it now would begin the take seconds
      // late and unsynchronised. Abort the attempt cleanly instead —
      // the session unwinds exactly like a recordAsync rejection —
      // and let the user tap record again.
      try {
        await startCapture({
          songUri: track?.uri ?? null,
          songStartSeconds: regionStartSeconds + audioOffsetMs / 1000,
          // The same safety-net cap as recordAsync below (the app
          // deadline + 1s). With no known length, a generous ceiling
          // stands in for maxDuration: undefined — the app's manual
          // stop / deadline still ends the take.
          maxDurationSeconds: lengthSeconds !== null ? Math.max(1, lengthSeconds + 1) : 3600,
        });
        // The take's length clock runs from the FIRST REAL FRAME
        // (startCapture resolves when it is appended), not from the
        // tap: on a cold start the module can spend a beat arming
        // (seek + preroll), and that warm-up must not eat the
        // take's length — Jaizon's cold takes were stopping early.
        // The deadline interval reads recordStartRef live, and the
        // landing duration is measured from the same epoch.
        if (recordSessionRef.current === session) {
          recordStartRef.current = Date.now();
        }
        onCaptureStarted();
        startingRef.current = false;
        // A stop tapped while the camera was arming lands now that
        // capture is actually running.
        if (pendingStopRef.current && recordSessionRef.current === session) {
          pendingStopRef.current = false;
          stopAtRef.current = Date.now();
          stopNativeTake(session);
        }
      } catch {
        // startingRef/pendingStopRef reset in beginRecording's
        // finally (capture never started).
        if (recordSessionRef.current === session) {
          setRecordingActive(false);
          hapticError();
          if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current);
          setRecording(false);
          flashNotice('Camera problem: could not start recording — tap record to try again');
        }
        if (recordContextRef.current?.session === session) recordContextRef.current = null;
      }
      return;
    }

    // MEASURED SYNC — songStart sample (Overhaul Wave 2; the audit's
    // core complaint was that sync was ASSUMED, never measured).
    //
    // Sampled here — after the seek + play above, as close to the
    // recordAsync call as JS allows — this is the song position the
    // take's first frames were captured against, as best this stack
    // can know it. HONEST LIMIT: expo-camera exposes NO first-frame
    // timestamp, so this is a player-side ESTIMATE of capture start:
    // recordAsync's own pipeline spin-up latency sits inside it and
    // cannot be separated out without a custom capture module. The
    // drift figure computed when the take lands (song elapsed between
    // this sample and the stop sample, minus the file's measured
    // duration) is the measurable cross-check on this estimate — a bad
    // start sample or clock disagreement shows up there instead of
    // hiding. Both values are stored on the Take and consumed by the
    // EDL bridge (src/lib/shuffleEdl.ts) via src/lib/edl.ts's single
    // mapping: sourceFrame = timelineFrame − round(offset · fps),
    // where offset's measured part is (this sample − the seek target).
    const songStartSeconds = track ? player.currentTime : null;

    const camera = cameraRef.current;
    if (!camera) {
      // Never leave the screen stuck in "recording" with no capture.
      // (startingRef/pendingStopRef reset in beginRecording's finally.)
      setRecordingActive(false);
      if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current);
      if (recordContextRef.current?.session === session) recordContextRef.current = null;
      setRecording(false);
      flashNotice('Camera problem: could not start recording — tap record to try again');
      return;
    }
    startingRef.current = false;
    // A synchronous throw here propagates to beginRecording's
    // catch/finally — recording state, interval and startingRef
    // all unwind instead of sticking.
    recordPromiseRef.current = camera.recordAsync({
      // Safety net only: our own deadline stops the take first.
      maxDuration: lengthSeconds !== null ? Math.max(1, lengthSeconds + 1) : undefined,
    });
    onCaptureStarted();
    recordPromiseRef.current
      .then(async (result) => {
        // MEASURED SYNC — songEnd sample, taken FIRST, before anything
        // here pauses or seeks the player. The player was already
        // paused at the moment recording stopped (stopRecording / the
        // deadline both pause it), so this reads the song position at
        // stop time — the other end of the drift measurement.
        const songEndSeconds = track ? player.currentTime : null;
        await landRecordedTake({
          session,
          rawUri: result?.uri,
          regionStartSeconds,
          lengthSeconds,
          songStartSeconds,
          songEndSeconds,
          nativeFirstFrameSongPositionSeconds: null,
          nativeMeasuredDurationSeconds: null,
          nativeWidth: null,
          nativeHeight: null,
        });
      })
      .catch(() => {
        if (recordSessionRef.current !== session) return;
        setRecordingActive(false);
        hapticError();
        if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current);
        if (recordContextRef.current?.session === session) recordContextRef.current = null;
        setRecording(false);
      });
    if (pendingStopRef.current && recordSessionRef.current === session) {
      pendingStopRef.current = false;
      stopAtRef.current = Date.now();
      player.pause();
      camera.stopRecording();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioOffsetMs, facing, flashNotice, landRecordedTake, player, playerDuration, playCue, recording, stopNativeTake, track, useNativeCapture]);

  /**
   * Single-flight entry to the arm sequence, with the reset
   * guarantee (pass-3 P1): startingRef is set here and cleared in
   * the finally on EVERY exit — handled failure, unexpected throw,
   * or capture running — so it can never stick true and deaden the
   * record button. A stop queued during any arm window
   * (pendingStopRef) is honoured inside beginRecordingArmed the
   * moment capture runs; if capture never started, the finally
   * drops the queued stop so it cannot instantly kill the NEXT
   * take. Session-guarded: a superseded session never clears a
   * newer session's flags.
   */
  const beginRecording = useCallback(async () => {
    if (startingRef.current || recording) return;
    if (!useNativeCapture && !cameraRef.current) {
      flashNotice('Camera is still starting — tap record again in a moment');
      return;
    }
    startingRef.current = true;
    pendingStopRef.current = false;
    const session = recordSessionRef.current + 1;
    recordSessionRef.current = session;
    let captureStarted = false;
    try {
      await beginRecordingArmed(session, () => {
        captureStarted = true;
      });
    } catch {
      // Unexpected throw anywhere in the arm window: unwind the
      // half-started session exactly like a handled failure.
      if (recordSessionRef.current === session) {
        setRecordingActive(false);
        hapticError();
        if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current);
        if (recordContextRef.current?.session === session) recordContextRef.current = null;
        setRecording(false);
        try {
          player.pause();
        } catch {
          /* player already released */
        }
        flashNotice('Camera problem: could not start recording — tap record to try again');
      }
    } finally {
      if (recordSessionRef.current === session) {
        startingRef.current = false;
        if (!captureStarted) pendingStopRef.current = false;
      }
    }
  }, [beginRecordingArmed, flashNotice, player, recording, useNativeCapture]);

  // Count-in (Settings → Audio): musical beats clicked/flashed at
  // 120 BPM before the take starts — a SEPARATE, optional feature from
  // the camera timer, and OFF by default so the two never stack into a
  // confusing "3-2-1 then 4-3-2-1" unless the user turns both on.
  const beginCountIn = useCallback(() => {
    if (countInBeats === 0) {
      void beginRecording();
      return;
    }
    timerWasUsedRef.current = true;
    let remaining = countInBeats;
    setCountIn(remaining);
    void playCue('click');
    countInTimerRef.current = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        if (countInTimerRef.current) clearInterval(countInTimerRef.current);
        setCountIn(null);
        void beginRecording();
      } else {
        setCountIn(remaining);
        void playCue('click');
      }
    }, 500);
  }, [beginRecording, countInBeats, playCue]);

  // Camera timer: plain seconds to get into position (Off by default),
  // with a beep on every second shown.
  const startWithCountdown = useCallback(() => {
    if (countdown === 0) {
      beginCountIn();
      return;
    }
    timerWasUsedRef.current = true;
    // The countdown path must not touch the audio session AT ALL
    // (Jaizon, 2026-11-09/10: countdown takes recorded with the song
    // audio wrong, persisting across two builds). History: this
    // function first flipped the session to playback-only for the
    // beeps (tearing down the mic route under the live capture
    // session), then — last build — re-applied record mode here,
    // which was still one session mutation more than a plain take
    // makes. beginRecording sets record mode itself before every
    // capture; the beeps and clicks play fine under whatever mode is
    // already active, so there is nothing for the countdown to set.
    let remaining = countdown;
    setCountingDown(remaining);
    void playCue('beep');
    countdownTimerRef.current = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        if (countdownTimerRef.current) clearInterval(countdownTimerRef.current);
        setCountingDown(null);
        beginCountIn();
      } else {
        setCountingDown(remaining);
        void playCue('beep');
      }
    }, 1000);
  }, [beginCountIn, countdown, playCue]);

  const cancelCountdown = useCallback(() => {
    if (countdownTimerRef.current) clearInterval(countdownTimerRef.current);
    if (countInTimerRef.current) clearInterval(countInTimerRef.current);
    setCountingDown(null);
    setCountIn(null);
  }, []);

  const stopRecording = useCallback(() => {
    if (!stopRequestedRef.current) {
      stopRequestedRef.current = true;
      stopAtRef.current = Date.now();
    }
    if (startingRef.current) {
      // Capture hasn't started yet — stopping now would race
      // startCapture/recordAsync. Queue it; beginRecording honours
      // it the moment capture is running.
      pendingStopRef.current = true;
      return;
    }
    const ctx = recordContextRef.current;
    if (ctx?.native) {
      // Native path: stopCapture() resolves with the take and lands
      // it via the shared pipeline. The JS player was never started
      // on this path, so there is nothing to pause.
      stopNativeTake(ctx.session);
      return;
    }
    player.pause();
    cameraRef.current?.stopRecording();
  }, [player, stopNativeTake]);

  const handleRecordPress = useCallback(() => {
    // Every arm window queues a stop (recordPressAction): the old
    // `startingRef && !recording` early return swallowed taps
    // during audio-mode/seek, before the recording state flips.
    const action = recordPressAction({
      starting: startingRef.current,
      recording,
      countingDown: countingDown !== null,
      countIn: countIn !== null,
      hasTrack: !!track,
    });
    if (action === 'queue-stop' || action === 'stop') return stopRecording();
    if (action === 'cancel-countdown') return cancelCountdown();
    if (action === 'pick-track') {
      // No track = nothing to sync to. Send them straight to the picker.
      hapticWarning();
      void handlePickTrack();
      return;
    }
    startWithCountdown();
  }, [cancelCountdown, countIn, countingDown, handlePickTrack, recording, startWithCountdown, stopRecording, track]);

  // Gesture callbacks run on user input, not during render — the ref holds
  // the zoom at pinch start. react-hooks/refs flags closures over refs in
  // the gesture definition, hence the scoped disable around this block.
  /* eslint-disable react-hooks/refs */
  // Memoized (perf audit 2026-12-24): a fresh Gesture.Pinch() was
  // built on EVERY render — including the 10Hz elapsed ticks and,
  // worse, the zoom updates the pinch itself causes mid-gesture,
  // handing GestureDetector a new gesture object while it was
  // tracking. One stable gesture; latest zoom via zoomRef.
  const pinch = useMemo(
    () =>
      Gesture.Pinch()
        .runOnJS(true)
        .onBegin(() => {
          zoomAtPinchStartRef.current = zoomRef.current;
        })
        .onUpdate((event) => {
          // CameraView zoom is 0..1 (fraction of the device's max zoom), so a
          // pinch scales into that range gently rather than 1:1.
          setZoom(Math.min(1, Math.max(0, zoomAtPinchStartRef.current + (event.scale - 1) * 0.3)));
        }),
    [setZoom],
  );
  /* eslint-enable react-hooks/refs */

  // Rail calibration preview request, memoized (perf audit
  // 2026-12-24): calibrationPreviewFor rebuilt the whole composite
  // request object on every render while the preview card was open,
  // defeating NativePreview memoization. Hooks live here, above the
  // permissions early-return, so hook order is unconditional.
  const railCalibration = useMemo(
    () => (railPreviewTake && track ? calibrationPreviewFor(railPreviewTake, track.uri) : null),
    [railPreviewTake, track],
  );
  const railFallbackRequest = useMemo<CompositeRequest | null>(
    () =>
      railPreviewTake?.durationSeconds
        ? {
            clips: [
              {
                uri: railPreviewTake.uri,
                startSeconds: 0,
                durationSeconds: railPreviewTake.durationSeconds,
                muted: true,
                volume: 1,
              },
            ],
            audioUri: null,
          }
        : null,
    [railPreviewTake],
  );
  const pickTrackFromSheet = useCallback(() => {
    void handlePickTrack(true);
  }, [handlePickTrack]);

  // ---- Permissions gate (still camera-first: this IS the first screen) ----
  if (!cameraPermission || !micPermission) {
    return <View style={styles.permissionWrap} />;
  }
  if (!cameraPermission.granted || !micPermission.granted) {
    return (
      <View style={styles.permissionWrap}>
        <Ionicons name="videocam-outline" size={52} color={colors.label} />
        <Text style={styles.permissionTitle}>Camera & microphone</Text>
        <Text style={styles.permissionBody}>
          MVMT Studio records video takes while your track plays. Nothing is uploaded — takes stay on your phone.
        </Text>
        <Pressable
          style={styles.permissionButton}
          accessibilityRole="button"
          accessibilityLabel="Allow camera and microphone access"
          onPress={async () => {
            if (!cameraPermission.granted) await requestCameraPermission();
            if (!micPermission.granted) await requestMicPermission();
          }}>
          <Text style={styles.permissionButtonText}>Allow access</Text>
        </Pressable>
      </View>
    );
  }

  // Truthful factor for the current zoom (pinch included), from the
  // native mapping factor = 1 + zoom × 5 — not the nearest preset,
  // which overstated pinch zoom between presets.
  const currentZoomFactor = 1 + Math.max(0, Math.min(1, zoom)) * 5;
  const currentZoomLabel = currentZoomFactor < 1.05 ? '1×' : `${currentZoomFactor.toFixed(1)}×`;

  const regionEffForLabel = effectiveRegion(studio.trackRegion, track?.durationSeconds);
  // Song-part length for the record ring's fill + pill readout —
  // the elapsed half of the pair now ticks inside the leaves.
  const regionLengthSeconds = regionEffForLabel?.lengthSeconds ?? null;

  // Rail preview card: with a track loaded, the preview is
  // SONG-REFERENCED (calibrationPreviewFor — the take plays against
  // the master song exactly as the editor would cut it) so sync can
  // be judged and nudged; without a track it stays the plain muted
  // take-only preview and there is no Sync row. (railCalibration /
  // railFallbackRequest are memoized above the permissions gate.)
  const railAdjust = railPreviewTake?.syncAdjustFrames ?? 0;
  const nudgeRailSync = (delta: number) => {
    if (!railPreviewTake) return;
    const next = Math.max(-90, Math.min(90, railAdjust + delta));
    if (next !== railAdjust) studio.updateTake(railPreviewTake.id, { syncAdjustFrames: next });
  };

  // Bottom-left exit shows the LAST take's thumbnail (QA-B4) — same
  // cached frame the rail tiles use; the rail effect above loads it.
  // addTake PREPENDS (newest first), so the last-recorded take is
  // takes[0] — takes[length-1] is the OLDEST and showed the first
  // take's thumbnail forever after the second take landed.
  const lastTake = takes.length > 0 ? takes[0] : null;
  const lastTakeThumb = lastTake ? getCachedThumbnail(lastTake.uri, railSampleSeconds(lastTake)) : null;

  return (
    <View style={styles.root}>
      <GestureDetector gesture={pinch}>
        {useNativeCapture ? (
          // Native capture preview — the module's own AVCaptureSession
          // view. It is driven by the SAME facing/torch/zoom/mirror
          // state as CameraView below (torch no-ops on the front
          // camera natively; the screen-flash overlay handles that
          // case), and `active` follows focus/AppState exactly like
          // CameraView's, so iOS interruptions pause/resume it the
          // same way. All overlays below layer over either preview.
          <CapturePreview
            style={StyleSheet.absoluteFill}
            facing={facing}
            torch={torch}
            zoom={zoom}
            mirrored={mirror}
            active={isFocused && appActive}
          />
        ) : (
          <CameraView
            ref={cameraRef}
            style={StyleSheet.absoluteFill}
            facing={facing}
            enableTorch={torch}
            zoom={zoom}
            mirror={mirror}
            mode="video"
            mute={false}
            autofocus="on"
            videoQuality={resolution}
            active={isFocused && appActive}
            onMountError={(e) => flashNotice(`Camera problem: ${e.message} — tap the camera to retry`)}
          />
        )}
      </GestureDetector>

      {/* Framing guides from Settings — thirds grid and/or centre level line. */}
      {frontFlashActive ? <View style={styles.frontFlash} pointerEvents="none" /> : null}
      {gridOverlay ? (
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          <View style={[styles.gridLineV, { left: '33.33%' }]} />
          <View style={[styles.gridLineV, { left: '66.66%' }]} />
          <View style={[styles.gridLineH, { top: '33.33%' }]} />
          <View style={[styles.gridLineH, { top: '66.66%' }]} />
        </View>
      ) : null}
      {levelGuide ? (
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          <View style={styles.levelLine} />
          <View style={styles.levelDot} />
        </View>
      ) : null}

      {/* Legibility scrims only — camera stays full-screen and clean,
          no song display anywhere on it (dark v2 ref 04-record). */}
      <LinearGradient colors={TOP_SCRIM_COLORS} style={styles.topScrim} pointerEvents="none" />
      <LinearGradient colors={BOTTOM_SCRIM_COLORS} style={styles.bottomScrim} pointerEvents="none" />

      {/* Top bar — bare glyphs only (QA-B3): song, flash and flip,
          right-aligned. No Settings gear here — Settings already has
          its tab and the home gear. No track display on the camera
          (Jaizon, 2026-11-09): the song/part picker is the
          musical-notes button, and with no track set the picker
          opens by itself on entry. */}
      <View style={[styles.topBar, { top: insets.top + spacing.sm }]}>
        {/* Reference spread (QA P1): flash alone on the left,
            flip + song on the right — not all clustered right. */}
        <TopGlyphButton
          icon={torch ? 'flash' : 'flash-outline'}
          accessibilityLabel="Toggle torch"
          active={torch}
          onPress={toggleTorch}
        />
        <View style={styles.topRight}>
          <TopGlyphButton
            icon="camera-reverse-outline"
            accessibilityLabel="Flip camera"
            disabled={recording}
            onPress={flipCamera}
          />
          <TopGlyphButton
            icon="musical-notes"
            accessibilityLabel="Choose the song and which part to use"
            active={!!track}
            onPress={openTrackSheet}
          />
        </View>
      </View>

      {/* Countdown / recording status — centred, system style. */}
      {countingDown !== null ? (
        <View style={styles.centerOverlay} pointerEvents="none">
          <CountdownPop
            key={countingDown}
            value={countingDown}
            textStyle={styles.countdownNumber}
            reducedMotion={reducedMotion}
          />
          <Text style={styles.countInLabel}>GET READY</Text>
        </View>
      ) : countIn !== null ? (
        <View style={styles.centerOverlay} pointerEvents="none">
          {/* Metronome ring (Motion-brainstorm): arc drains per beat,
              empty on the downbeat that starts the take. */}
          <CountInRing beat={countIn} totalBeats={countInBeats}>
            <CountdownPop
              key={countIn}
              value={countIn}
              textStyle={styles.countInNumber}
              reducedMotion={reducedMotion}
            />
          </CountInRing>
          <Text style={styles.countInLabel}>COUNT-IN</Text>
        </View>
      ) : null}
      {recording ? (
        <RecordingPill
          elapsedStore={elapsedStore}
          beatStore={beatStore}
          metronome={metronome}
          regionLengthSeconds={regionLengthSeconds}
          top={insets.top + 112}
        />
      ) : null}
      {notice ? (
        <View style={[styles.noticePill, { top: insets.top + 154 }]} pointerEvents="none">
          <Text style={styles.noticeText}>{notice}</Text>
        </View>
      ) : null}

      {/* Bottom control bar — projects | record | next. The left
          button is the way OUT: this screen is pushed over the tabs
          and a cold launch lands here directly, so without it there
          was no route back to switch projects (Jaizon, 2026-11-09).
          With takes recorded it shows the last take's thumbnail with
          a small chevron badge (QA-B4) — tap still exits to projects,
          exactly as the bare chevron did; with zero takes the bare
          chevron stands alone. Next follows the flow, is gated on
          having a take, and sits dimmed until the first take lands
          (tap still explains why via goForward's notice). */}
      <View style={[styles.bottomBar, { paddingBottom: Math.max(insets.bottom, spacing.md) }]}>
        <Pressable
          style={styles.sideButton}
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel="Back to projects">
          {lastTake ? (
            <Animated.View
              key={lastTake.id}
              entering={reducedMotion ? undefined : lastTakeEntering()}
              style={styles.lastTakeWrap}>
              {lastTakeThumb ? (
                <Image source={lastTakeThumb} style={styles.lastTakeThumb} contentFit="cover" />
              ) : (
                <View style={[styles.lastTakeThumb, styles.lastTakeThumbPlaceholder]}>
                  <Ionicons name="film-outline" size={16} color={colors.labelSecondary} />
                </View>
              )}
              <View style={styles.lastTakeChevronBadge}>
                <Ionicons name="chevron-back" size={11} color="#FFFFFF" />
              </View>
            </Animated.View>
          ) : (
            <Ionicons name="chevron-back" size={30} color="#FFFFFF" />
          )}
        </Pressable>
        <LiveRecordButton
          elapsedStore={elapsedStore}
          recording={recording}
          regionLengthSeconds={regionLengthSeconds}
          onPress={handleRecordPress}
        />
        <Pressable
          style={[styles.sideButton, takes.length === 0 && styles.nextDimmed]}
          onPress={goForward}
          accessibilityRole="button"
          accessibilityLabel="Next, open the editor"
          accessibilityHint={takes.length === 0 ? 'Record a take first' : undefined}>
          <Ionicons name="arrow-forward-circle-outline" size={30} color="#FFFFFF" />
        </Pressable>
      </View>

      {/* Import tab — with zero takes there is no rail yet, so the
          import affordance stands alone in the rail tab's slot.
          Once takes exist it moves into the rail as its first cell
          (below). Hidden while recording, like the rail itself. */}
      {takes.length === 0 && !recording ? (
        <Pressable
          style={[styles.railTab, { top: insets.top + 64 }]}
          onPress={chooseImportSource}
          disabled={importing}
          accessibilityRole="button"
          accessibilityLabel="Add a video from Photos or Files">
          <Ionicons name="add" size={16} color={colors.label} />
          <Text style={styles.railTabCount}>Video</Text>
        </Pressable>
      ) : null}

      {/* Takes rail — COLLAPSED by default (Jaizon, 2026-11-09):
          a slim pull-tab on the left edge (film icon + count). Tap
          it and the rail slides in: takes stacked on the LEFT, each
          with a real preview frame. Tap a tile for the preview card;
          the chevron at the top of the rail collapses it again. */}
      {takes.length > 0 ? (
        railOpen && !recording ? (
        <ScrollView
          style={[styles.takeRail, { top: insets.top + 64, bottom: insets.bottom + 208 }]}
          contentContainerStyle={styles.takeRailContent}
          showsVerticalScrollIndicator={false}>
          <AnimatedPressable
            layout={reducedMotion ? undefined : railCellLayout()}
            style={styles.railCollapse}
            hitSlop={{ top: 9, bottom: 9 }}
            onPress={() => setRailOpen(false)}
            accessibilityRole="button"
            accessibilityLabel="Hide takes">
            <Ionicons name="chevron-back" size={15} color={colors.label} />
          </AnimatedPressable>
          {/* Import cell — always the rail's first cell: any video
              from Photos or Files becomes a take, synced by sound. */}
          <AnimatedPressable
            layout={reducedMotion ? undefined : railCellLayout()}
            style={styles.railTile}
            onPress={chooseImportSource}
            disabled={importing}
            accessibilityRole="button"
            accessibilityLabel="Add a video from Photos or Files">
            <View style={[styles.railThumb, styles.railThumbPlaceholder]}>
              <Ionicons name={importing ? 'hourglass-outline' : 'add'} size={22} color={colors.accent} />
            </View>
            <Text style={styles.railDuration}>{importing ? 'Adding…' : 'Add video'}</Text>
          </AnimatedPressable>
          {takes.map((take) => {
            const thumb = getCachedThumbnail(take.uri, railSampleSeconds(take));
            const inCut = edlTakeIds.has(take.id);
            return (
              <AnimatedPressable
                key={take.id}
                entering={reducedMotion ? undefined : railTileEntering()}
                exiting={reducedMotion ? undefined : railTileExiting()}
                layout={reducedMotion ? undefined : railCellLayout()}
                style={styles.railTile}
                onPress={() => openRailPreview(take)}
                accessibilityRole="button"
                accessibilityLabel={`Preview take ${take.seq ?? ''}${inCut ? ', used in your cut' : ''}`}>
                {thumb ? (
                  <Image source={thumb} style={styles.railThumb} contentFit="cover" />
                ) : (
                  <View style={[styles.railThumb, styles.railThumbPlaceholder]}>
                    <Ionicons name="film-outline" size={16} color={colors.labelSecondary} />
                  </View>
                )}
                <View style={styles.railBadge}>
                  <Text style={styles.railBadgeText}>{take.seq ?? ''}</Text>
                </View>
                {inCut ? <View style={styles.railInCutDot} /> : null}
                <Text style={styles.railDuration}>{take.durationSeconds ? formatTime(take.durationSeconds) : '…'}</Text>
              </AnimatedPressable>
            );
          })}
        </ScrollView>
        ) : (
          <Pressable
            style={[styles.railTab, { top: insets.top + 64 }]}
            onPress={() => setRailOpen(true)}
            disabled={recording}
            accessibilityRole="button"
            accessibilityLabel={`Show your ${takes.length} takes`}>
            <Ionicons name="film-outline" size={16} color={colors.label} />
            <Text style={styles.railTabCount}>{takes.length}</Text>
            <Ionicons name="chevron-forward" size={12} color={colors.labelSecondary} />
          </Pressable>
        )
      ) : null}

      {/* Take preview card — the rail tile's detail view: native
          preview, sync in words, rename / delete. */}
      {railPreviewTake ? (
        <View style={styles.railPreviewBackdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setRailPreviewId(null)}
            accessibilityRole="button"
            accessibilityLabel="Close take preview"
          />
          <View style={styles.railPreviewCard}>
            {railPreviewTake.durationSeconds ? (
              <NativePreview
                request={railCalibration ? railCalibration.request : railFallbackRequest!}
                requestKey={railCalibration ? railCalibration.requestKey : railPreviewTake.id}
                paused={railPaused}
                style={styles.railPreviewVideo}
              />
            ) : (
              <View style={[styles.railPreviewVideo, styles.railPreviewUnavailable]}>
                <Text style={styles.railPreviewUnavailableText}>
                  Preview unavailable until this take&apos;s length is known.
                </Text>
              </View>
            )}
            <View style={styles.railPreviewMeta}>
              <Text style={styles.railPreviewName} numberOfLines={1}>
                {railPreviewTake.displayName?.trim() || `Take ${railPreviewTake.seq ?? ''}`}
              </Text>
              <Text style={styles.railPreviewSub}>
                {formatTime(railPreviewTake.durationSeconds ?? 0)} ·{' '}
                {railPreviewTake.source === 'imported'
                  ? 'Imported video'
                  : `${railPreviewTake.facing === 'front' ? 'Front' : 'Back'} camera`}
                {railCalibration
                  ? ''
                  : railPreviewTake.source === 'imported' && !track
                    ? ' · Add the song to sync it'
                    : ` · ${syncStatusText(railPreviewTake)}`}
              </Text>
            </View>
            {/* Sync calibration — only with a track loaded (the
                preview above is song-referenced then). Nudging shifts
                the take's manual frame calibration inside the ONE
                shared offset, so the preview rebuilds on every press
                and the editor/export honour the same value. Sign, from
                sourceFrameForTimelineFrame: a LARGER offset reads
                footage EARLIER in the file for a given timeline frame,
                so the performance appears LATER — "+" moves lips
                later, "−" moves them earlier. Optional by design: the
                card stays a preview first; nothing forces it open. */}
            {railCalibration && railPreviewTake.durationSeconds ? (
              <View style={styles.syncBlock}>
                <View style={styles.syncHeader}>
                  <Text style={styles.syncLabel}>Sync</Text>
                  <Text style={styles.syncStatus} numberOfLines={2}>
                    {syncStatusText(railPreviewTake)}
                  </Text>
                </View>
                <View style={styles.syncStepperRow}>
                  {SYNC_NUDGE_DELTAS.map((delta) => {
                    const atLimit = delta < 0 ? railAdjust <= -90 : railAdjust >= 90;
                    return (
                      <Pressable
                        key={delta}
                        disabled={atLimit}
                        onPress={() => nudgeRailSync(delta)}
                        style={[styles.syncStepButton, atLimit && styles.syncStepButtonDisabled]}
                        accessibilityRole="button"
                        accessibilityState={{ disabled: atLimit }}
                        accessibilityLabel={`Move lips ${delta > 0 ? 'later' : 'earlier'} by ${
                          Math.abs(delta) === 1 ? 'one frame' : 'five frames'
                        }`}>
                        <Text style={styles.syncStepText}>{delta > 0 ? `+${delta}f` : `−${Math.abs(delta)}f`}</Text>
                      </Pressable>
                    );
                  })}
                  {railAdjust !== 0 ? (
                    <Pressable
                      onPress={() => studio.updateTake(railPreviewTake.id, { syncAdjustFrames: undefined })}
                      style={styles.syncResetButton}
                      accessibilityRole="button"
                      accessibilityLabel="Reset sync adjustment to zero">
                      <Text style={styles.syncResetText}>Reset</Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>
            ) : null}
            <View style={styles.railPreviewActions}>
              <Pressable
                style={styles.railActionButton}
                onPress={() => setRailPaused((v) => !v)}
                accessibilityRole="button"
                accessibilityLabel={railPaused ? 'Play take' : 'Pause take'}>
                <Ionicons name={railPaused ? 'play' : 'pause'} size={17} color={colors.label} />
              </Pressable>
              <Pressable
                style={styles.railActionButton}
                onPress={() => renameRailTake(railPreviewTake)}
                accessibilityRole="button"
                accessibilityLabel="Rename take">
                <Ionicons name="pencil-outline" size={17} color={colors.label} />
                <Text style={styles.railActionText}>Rename</Text>
              </Pressable>
              <Pressable
                style={styles.railActionButton}
                onPress={() => deleteRailTake(railPreviewTake)}
                accessibilityRole="button"
                accessibilityLabel="Delete take">
                <Ionicons name="trash-outline" size={17} color={colors.danger} />
                <Text style={[styles.railActionText, { color: colors.danger }]}>Delete</Text>
              </Pressable>
              <Pressable
                style={styles.railActionButton}
                onPress={() => setRailPreviewId(null)}
                accessibilityRole="button"
                accessibilityLabel="Close preview">
                <Ionicons name="close" size={17} color={colors.label} />
              </Pressable>
            </View>
          </View>
        </View>
      ) : null}

      {/* No length UI on the camera (Jaizon, 2026-11-10): the song
          part is chosen by start/end in the track sheet's waveform
          editor, and recording stays hard-locked to that stored
          region — the bottom-centre length chips that used to sit
          here are gone entirely. */}

      {/* RIGHT-SIDE control column (Jaizon, 2026-11-08): zoom and the
          timers live together on the right, each a single collapsible
          pill. Timer + Count-in used to be two always-visible chips on
          the left; now they're ONE pill — tap it and a small panel
          opens with both controls (Timer = seconds to get into
          position, Count-in = musical beats; both default OFF).
          Opening one pill closes the other. Pinch-to-zoom still works. */}
      {!recording ? (
        <View style={styles.sideRight}>
          <View style={styles.sideGroup}>
            {zoomOpen
              ? ZOOM_PRESETS.map((preset) => {
                  const selected = Math.abs(zoom - preset.value) < 0.03;
                  return (
                    <Pressable
                      key={preset.label}
                      onPress={() => {
                        if (!selected) hapticSelection();
                        setZoom(preset.value);
                        setZoomOpen(false);
                      }}
                      style={[styles.sideZoomOption, selected && styles.zoomPillSelected]}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      accessibilityLabel={`Zoom ${preset.label}`}>
                      <Text style={[styles.zoomText, selected && styles.zoomTextSelected]}>{preset.label}</Text>
                    </Pressable>
                  );
                })
              : null}
            <Pressable
              onPress={() => {
                setZoomOpen((v) => !v);
                setTimersOpen(false);
              }}
              style={[styles.sideZoomMain, zoomOpen && styles.zoomPillSelected]}
              accessibilityRole="button"
              accessibilityState={{ expanded: zoomOpen }}
              accessibilityLabel={zoomOpen ? 'Close zoom options' : `Zoom, currently ${currentZoomLabel}. Tap for zoom options.`}>
              <Text style={[styles.zoomText, zoomOpen && styles.zoomTextSelected]}>{currentZoomLabel}</Text>
              <Ionicons name={zoomOpen ? 'chevron-up' : 'chevron-down'} size={11} color={zoomOpen ? colors.accent : '#FFFFFF'} />
            </Pressable>
          </View>

          {countingDown === null && countIn === null ? (
            <View style={styles.sideGroup}>
              {timersOpen ? (
                <View style={styles.timerPanel}>
                  <Text style={styles.timerRowLabel}>Timer</Text>
                  <View style={styles.timerChipRow}>
                    {TIMER_OPTIONS.map((value) => (
                      <Pressable
                        key={`timer-${value}`}
                        onPress={() => {
                          if (value !== countdown) hapticSelection();
                          setCountdown(value);
                          flashNotice(value === 0 ? 'Timer off — record starts straight away' : `Timer ${value}s — beeps each second`);
                        }}
                        style={[styles.miniChip, countdown === value && styles.miniChipSelected]}
                        accessibilityRole="button"
                        accessibilityState={{ selected: countdown === value }}
                        accessibilityLabel={`Camera timer ${value === 0 ? 'off' : `${value} seconds`}`}>
                        <Text style={[styles.miniChipText, countdown === value && styles.miniChipTextSelected]}>
                          {value === 0 ? 'Off' : `${value}s`}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                  <Text style={styles.timerRowLabel}>Count-in</Text>
                  <View style={styles.timerChipRow}>
                    {COUNT_IN_OPTIONS.map((value) => (
                      <Pressable
                        key={`countin-${value}`}
                        onPress={() => {
                          if (value !== countInBeats) hapticSelection();
                          setCountInBeats(value);
                          flashNotice(value === 0 ? 'Count-in off' : `Count-in ${value} beats — clicks each beat`);
                        }}
                        style={[styles.miniChip, countInBeats === value && styles.miniChipSelected]}
                        accessibilityRole="button"
                        accessibilityState={{ selected: countInBeats === value }}
                        accessibilityLabel={`Beat count-in ${value === 0 ? 'off' : `${value} beats`}`}>
                        <Text style={[styles.miniChipText, countInBeats === value && styles.miniChipTextSelected]}>
                          {value === 0 ? 'Off' : `${value}`}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              ) : null}
              <Pressable
                onPress={() => {
                  setTimersOpen((v) => !v);
                  setZoomOpen(false);
                }}
                style={[styles.timerChip, timersOpen && styles.zoomPillSelected]}
                accessibilityRole="button"
                accessibilityState={{ expanded: timersOpen }}
                accessibilityLabel={
                  timersOpen
                    ? 'Close timer options'
                    : `Timers, timer ${countdown === 0 ? 'off' : `${countdown} seconds`}, count-in ${countInBeats === 0 ? 'off' : `${countInBeats} beats`}. Tap for timer options.`
                }>
                <Ionicons name="timer-outline" size={17} color={timersOpen ? colors.accent : '#FFFFFF'} />
                {countdown !== 0 || countInBeats !== 0 ? (
                  <Text style={[styles.timerChipText, timersOpen && styles.zoomTextSelected]}>
                    {countdown !== 0 ? `${countdown}s` : `${countInBeats} beats`}
                  </Text>
                ) : null}
              </Pressable>
            </View>
          ) : null}
        </View>
      ) : null}

      {/* ---- Track sheet (audio-part picker) ---- */}
      <TrackSheet visible={trackOpen} onClose={closeTrackSheet} onPickTrack={pickTrackFromSheet} />

    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  topScrim: { position: 'absolute', top: 0, left: 0, right: 0, height: 150 },
  bottomScrim: { position: 'absolute', bottom: 0, left: 0, right: 0, height: 190 },
  topBar: {
    position: 'absolute',
    left: spacing.lg,
    right: spacing.lg,
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  topRight: { flexDirection: 'row', gap: spacing.sm },
  // Bare top glyphs (QA-B3): 44pt hit area, no disc behind the glyph.
  topGlyphButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  topGlyph: { textShadowColor: 'rgba(0,0,0,0.55)', textShadowRadius: 6, textShadowOffset: { width: 0, height: 1 } },
  topGlyphPressed: { opacity: 0.6 },
  topGlyphDisabled: { opacity: 0.35 },
  centerOverlay: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  countdownNumber: {
    fontSize: 120,
    fontWeight: '700',
    color: colors.label,
    textShadowColor: 'rgba(0,0,0,0.5)',
    textShadowRadius: 18,
  },
  countInNumber: {
    fontSize: 84,
    fontWeight: '700',
    color: colors.accent,
    textShadowColor: 'rgba(0,0,0,0.5)',
    textShadowRadius: 18,
  },
  countInLabel: {
    fontSize: 14,
    fontWeight: '700',
    letterSpacing: 3,
    color: colors.label,
    textShadowColor: 'rgba(0,0,0,0.5)',
    textShadowRadius: 8,
  },
  frontFlash: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: '#FFF6E8',
    opacity: 0.94,
  },
  gridLineV: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255,255,255,0.35)',
  },
  gridLineH: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255,255,255,0.35)',
  },
  levelLine: {
    position: 'absolute',
    top: '50%',
    left: '18%',
    right: '18%',
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255,255,255,0.45)',
  },
  levelDot: {
    position: 'absolute',
    top: '50%',
    left: '50%',
    width: 7,
    height: 7,
    borderRadius: 4,
    marginLeft: -3.5,
    marginTop: -3.5,
    backgroundColor: colors.accent,
  },
  beatDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: 'rgba(255,255,255,0.25)' },
  beatDotOn: { backgroundColor: colors.accent },
  recordingPill: {
    position: 'absolute',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: 'rgba(16,16,18,0.52)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.18)',
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  recordingDot: { width: 9, height: 9, borderRadius: 5, backgroundColor: colors.danger },
  recordingText: { color: colors.label, fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums'] },
  noticePill: {
    position: 'absolute',
    alignSelf: 'center',
    backgroundColor: 'rgba(16,16,18,0.52)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.18)',
    borderRadius: radius.pill,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  noticeText: { color: colors.label, fontSize: 13, fontWeight: '500' },
  bottomBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.xxl,
    paddingTop: spacing.sm,
  },
  timerChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(16,16,18,0.52)',
    borderColor: 'rgba(255,255,255,0.18)',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.pill,
    minWidth: 44,
    height: 44,
    justifyContent: 'center',
    paddingHorizontal: 10,
    paddingVertical: 0,
  },
  timerChipText: { color: colors.label, fontSize: 13, fontWeight: '700' },

  takeRail: { position: 'absolute', left: spacing.md, width: 60 },
  takeRailContent: { gap: spacing.md, alignItems: 'center', paddingVertical: spacing.xs },
  // Collapsed takes rail: a slim pull-tab hugging the left edge —
  // film icon + take count + chevron. Translucent graphite so it
  // reads as a control, not content.
  // Inset from the edge (QA P1: the old left:0 tab read as clipped
  // by the screen edge) — a full pill, clear of the safe area.
  railTab: {
    position: 'absolute',
    left: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: 'rgba(16,16,18,0.52)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.18)',
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
  },
  railTabCount: { color: colors.label, fontSize: 12, fontWeight: '700', fontVariant: ['tabular-nums'] },
  railCollapse: {
    width: 44,
    height: 26,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(16,16,18,0.52)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  railTile: { width: 60, alignItems: 'center' },
  railThumb: { width: 56, height: 74, borderRadius: 10, backgroundColor: '#1C1C1E', borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.22)' },
  railThumbPlaceholder: { alignItems: 'center', justifyContent: 'center', backgroundColor: '#2C2C2E' },
  railBadge: {
    position: 'absolute',
    top: 4,
    left: 6,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: 'rgba(16,16,18,0.52)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  railBadgeText: { ...typeScale.caption, color: colors.label, fontWeight: '700', fontVariant: ['tabular-nums'] },
  railInCutDot: {
    position: 'absolute',
    top: 5,
    right: 7,
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: colors.accent,
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
  },
  railDuration: { ...typeScale.caption, color: '#FFFFFF', marginTop: 3, fontVariant: ['tabular-nums'], textShadowColor: 'rgba(0,0,0,0.6)', textShadowRadius: 4 },
  railPreviewBackdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    zIndex: 40,
  },
  railPreviewCard: {
    width: '100%',
    maxWidth: 340,
    backgroundColor: '#1C1C1E',
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.12)',
    padding: spacing.md,
    gap: spacing.md,
  },
  railPreviewVideo: { width: '100%', aspectRatio: 9 / 16, maxHeight: 360, borderRadius: radius.md },
  railPreviewUnavailable: {
    backgroundColor: '#2C2C2E',
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.lg,
  },
  railPreviewUnavailableText: { ...typeScale.footnote, color: colors.labelSecondary, textAlign: 'center' },
  railPreviewMeta: { gap: 2 },
  railPreviewName: { ...typeScale.headline, color: colors.label },
  railPreviewSub: { ...typeScale.footnote, color: colors.labelSecondary },
  railPreviewActions: { flexDirection: 'row', gap: spacing.sm },
  railActionButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    backgroundColor: '#2C2C2E',
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
    height: 38,
  },
  railActionText: { ...typeScale.subhead, color: colors.label, fontWeight: '600' },
  syncBlock: { gap: spacing.sm },
  syncHeader: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm },
  syncLabel: { ...typeScale.subhead, color: colors.label, fontWeight: '700' },
  syncStatus: { ...typeScale.footnote, color: colors.labelSecondary, flex: 1 },
  syncStepperRow: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center' },
  syncStepButton: {
    flex: 1,
    height: 38,
    borderRadius: radius.pill,
    backgroundColor: '#2C2C2E',
    alignItems: 'center',
    justifyContent: 'center',
  },
  syncStepButtonDisabled: { opacity: 0.35 },
  syncStepText: { ...typeScale.subhead, color: colors.label, fontWeight: '700', fontVariant: ['tabular-nums'] },
  syncResetButton: { height: 38, paddingHorizontal: spacing.sm, alignItems: 'center', justifyContent: 'center' },
  syncResetText: { ...typeScale.subhead, color: colors.accent, fontWeight: '600' },
  sideButton: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 56,
    height: 76,
  },
  // Last-take thumbnail exit (QA-B4): portrait frame, chevron badge
  // overlapping its bottom-left corner to say "back to projects".
  lastTakeWrap: { width: 44, height: 58 },
  lastTakeThumb: {
    width: 44,
    height: 58,
    borderRadius: 9,
    backgroundColor: '#1C1C1E',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.45)',
  },
  lastTakeThumbPlaceholder: { alignItems: 'center', justifyContent: 'center', backgroundColor: '#2C2C2E' },
  lastTakeChevronBadge: {
    position: 'absolute',
    left: -5,
    bottom: -5,
    width: 19,
    height: 19,
    borderRadius: 10,
    backgroundColor: 'rgba(16,16,18,0.78)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Next with zero takes: visibly unavailable, still tappable for
  // goForward's "Record a take first" notice.
  nextDimmed: { opacity: 0.35 },
  sideButtonLabel: {
    color: colors.label,
    fontSize: 11,
    fontWeight: '500',
    textShadowColor: 'rgba(0,0,0,0.5)',
    textShadowRadius: 4,
  },
  sideRight: {
    position: 'absolute',
    right: spacing.md,
    top: '36%',
    alignItems: 'flex-end',
    gap: spacing.md,
  },
  sideGroup: { alignItems: 'center', gap: 6 },
  timerPanel: {
    backgroundColor: 'rgba(28,28,30,0.94)',
    borderColor: 'rgba(255,255,255,0.14)',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 16,
    padding: spacing.md,
    gap: 6,
    width: 178,
  },
  timerRowLabel: { color: colors.labelSecondary, fontSize: 11, fontWeight: '700', letterSpacing: 0.6 },
  timerChipRow: { flexDirection: 'row', gap: 5, marginBottom: 4 },
  miniChip: {
    backgroundColor: 'rgba(255,255,255,0.10)',
    borderRadius: radius.pill,
    paddingHorizontal: 9,
    paddingVertical: 6,
    minWidth: 34,
    alignItems: 'center',
  },
  miniChipSelected: { backgroundColor: colors.accent },
  miniChipText: { color: colors.label, fontSize: 12, fontWeight: '700' },
  miniChipTextSelected: { color: colors.onAccent },
  sideZoomMain: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: 'rgba(16,16,18,0.52)',
    borderColor: 'rgba(255,255,255,0.18)',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.pill,
    paddingHorizontal: 11,
    paddingVertical: 8,
    minWidth: 46,
    justifyContent: 'center',
  },
  sideZoomOption: {
    backgroundColor: 'rgba(16,16,18,0.52)',
    borderColor: 'rgba(255,255,255,0.18)',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.pill,
    paddingHorizontal: 11,
    paddingVertical: 8,
    minWidth: 46,
    alignItems: 'center',
  },
  zoomPillSelected: { backgroundColor: colors.accentDim, borderColor: colors.accent },
  zoomText: { color: colors.label, fontSize: 12, fontWeight: '600' },
  zoomTextSelected: { color: colors.accent, fontWeight: '700' },
  permissionWrap: {
    flex: 1,
    backgroundColor: '#000000',
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xxl,
    gap: spacing.md,
  },
  permissionTitle: { ...typeScale.title2, color: colors.label, textAlign: 'center' },
  permissionBody: { ...typeScale.subhead, color: colors.labelSecondary, textAlign: 'center', lineHeight: 21 },
  permissionButton: {
    marginTop: spacing.md,
    backgroundColor: colors.accent,
    borderRadius: 14,
    paddingHorizontal: 28,
    paddingVertical: 14,
  },
  permissionButtonText: { color: colors.onAccent, fontSize: 16, fontWeight: '600' },
  emptyText: { ...typeScale.subhead, color: colors.labelSecondary, lineHeight: 21, paddingVertical: spacing.md },
  takeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.separator,
  },
  takeTitle: { ...typeScale.headline, color: colors.label },
  takeSubtitle: { ...typeScale.footnote, color: colors.labelSecondary, marginTop: 1 },
  sheetPrimaryButton: {
    marginTop: spacing.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#FFFFFF',
    borderRadius: radius.md,
    paddingVertical: 13,
  },
  sheetPrimaryButtonText: { color: '#14141F', fontSize: 15, fontWeight: '600' },
});
