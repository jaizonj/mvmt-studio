import Ionicons from '@expo/vector-icons/Ionicons';
import { useAudioPlayer } from 'expo-audio';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';

import { CALM_SPRING } from './ui/motion';
import { effectiveRegion } from '../lib/analysis';
import {
  MIN_REGION_SECONDS,
  REGION_STEP_SECONDS,
  clampRegion,
  formatRegionTime,
  nudgeRegionEndpoint,
  quantizeRegionSeconds,
} from '../lib/audioRegion';
import { hapticSelection, hapticSnap, hapticTick } from '../lib/haptics';
import { loadTrackPeaks, samplePeaks, standinPeaks } from '../lib/waveform';
import { useStudio } from '../store/StudioContext';
import { colors, radius, spacing } from '../theme';

const BAR_COUNT = 48;
/** Denser bars in the zoomed view, resampled from the same peaks slice. */
const ZOOM_BAR_COUNT = 64;
/** Peaks resolution loadTrackPeaks returns (PEAK_BUCKETS in waveform.ts). */
const PEAK_COUNT = 120;
/**
 * Magnetic snap radius in SECONDS. Deliberately tiny (audit
 * 2026-12-24): whole-second magnetism fought 0.1s placement, so it is
 * gone — snap now only catches the song edges and the other handle's
 * minimum-region stop, and only within 0.04s, inside the 0.1 grid's
 * own rounding. Landing exactly on a whole second still gets the
 * stronger haptic + pulse, it just isn't pulled there.
 */
const SNAP_RADIUS_SECONDS = 0.04;
/** Handle grab zone, ±points around each handle (nearest handle wins). */
const HANDLE_GRAB_POINTS = 22;

/**
 * Audio-part picker: WHICH PART of the song, chosen by explicit
 * start and end (Jaizon, 2026-11-10 — the 15s/30s/1min/3min/Full
 * duration presets are gone, here and from the camera screen).
 *
 * Precision is 0.1s everywhere (2026-12-24): every stored value is
 * quantized to the 0.1 grid in storeRegion (the single choke point
 * for drag, tap-to-centre and steppers), readouts show tenths
 * (m:ss.d), steppers move ±0.1s per tap and ±1s on long-press, and
 * a Full|Region zoom toggle re-frames the waveform on the region
 * plus ~25% padding each side so 0.1s is several points of drag
 * instead of a fraction of one. Haptics (src/lib/haptics.ts): a tick
 * per 0.1 boundary crossed while dragging or stepping, a stronger
 * snap on whole seconds / edges / the min-region stop, selection on
 * zoom switches.
 *
 * The highlighted window on the waveform carries a handle at each
 * edge: drag the left handle to set the start, the right handle to
 * set the end, or the window's middle to move the whole part. One
 * pan gesture hit-tests where the drag began (near an edge = that
 * handle, nearest wins; inside = move; a tap elsewhere centres the
 * window), so there is exactly one gesture to arbitrate.
 * Constraints everywhere: the region is at least 1s, both ends stay
 * inside the song, and a handle stops at the other handle
 * (start < end always).
 *
 * Geometry: bars, window, handles, bubble and the gesture all share
 * ONE measured track view (no padding inside it), and positions are
 * computed in points from the visible range — the old layout mixed
 * %-of-padded-wrap positioning with gesture x over the padded width,
 * which put handles seconds away from the finger on long songs.
 *
 * The selection lives in the studio store (AudioRegion =
 * start + duration; the end is start + duration) — recording length,
 * take anchoring, shuffle sectioning, lyrics and the editor all read
 * that same value. The neutral default is the full song: a freshly
 * picked track stores { start: 0, duration: null } and the handles
 * sit at the song's edges until they're moved.
 *
 * Waveform note: the bars are REAL decoded peaks (the native
 * `waveformPeaks` via src/lib/waveform.ts), resampled to the visible
 * range. When the native engine is unavailable (Expo Go / older
 * builds) or a file can't be decoded, they fall back to the
 * deterministic stand-in drawn from the track name. The window
 * geometry, labels and preview are fully real either way.
 */
export function AudioRegionPicker() {
  const { track, trackRegion, setTrackRegion } = useStudio();
  const duration = track?.durationSeconds ?? 0;
  const region = effectiveRegion(trackRegion, duration);
  const [barWidth, setBarWidth] = useState(0);
  const handleBarLayout = useCallback(
    (e: { nativeEvent: { layout: { width: number } } }) => setBarWidth(e.nativeEvent.layout.width),
    [],
  );
  const [previewing, setPreviewing] = useState(false);
  // Zoom: Full song (default) or Region + ~25% padding. The window is
  // captured state, NOT derived from the live region — deriving it
  // would rescale the waveform under the finger mid-drag. It
  // re-frames after a drag/nudge only if the region reaches its edge.
  // Tagged with the track uri: a track switch unzooms by construction
  // (no reset effect — the old window means nothing on a new track).
  const [zoomState, setZoomState] = useState<{
    uri: string | undefined;
    window: { start: number; end: number };
  } | null>(null);
  // Motion-3: waveform draw-in progress (0→1, staggered per bar in
  // WaveBar) and the magnetic-snap pulse on the active handle.
  const reducedMotion = useReducedMotion();
  const drawProgress = useSharedValue(0);
  const snapPulse = useSharedValue(0);
  const [dragMode, setDragMode] = useState<'start' | 'end' | 'move' | null>(null);
  /** The snap target currently engaged ("mode:value"), so the pulse fires once per target. */
  const snappedRef = useRef<string | null>(null);
  /** The drag's mode, region snapshot and visible-range snapshot it started from. */
  const dragRef = useRef<{
    mode: 'start' | 'end' | 'move';
    start: number;
    end: number;
    visStart: number;
    visEnd: number;
  } | null>(null);
  const dragMovedRef = useRef(false);
  /** Last quantized endpoint value, so haptic ticks fire per 0.1 crossing. */
  const lastTickRef = useRef<number | null>(null);
  /** Last region storeRegion wrote (gesture end runs before re-render). */
  const lastRegionRef = useRef<{ start: number; end: number } | null>(null);
  /** A long-press stepper fired; swallow the press that follows on release. */
  const longPressedRef = useRef(false);

  const trackUri = track?.uri;
  const trackName = track?.name;
  const zoomed = zoomState !== null && zoomState.uri === trackUri;
  const zoomWindow = zoomed ? zoomState.window : null;

  const player = useAudioPlayer(track?.uri ?? null);

  // Peaks are the real decoded buckets once they land (stored tagged
  // with their uri); until then — and on any track switch — they are
  // the stand-in, so first paint is exactly what it always was. The
  // RAW buckets are kept (not pre-sampled bars) so the zoomed view
  // can resample just its slice, denser.
  const [loadedPeaks, setLoadedPeaks] = useState<{ uri: string; peaks: number[] } | null>(null);
  useEffect(() => {
    if (!trackUri || !trackName) return;
    let alive = true;
    void loadTrackPeaks({ uri: trackUri, name: trackName }).then((loaded) => {
      if (alive) setLoadedPeaks({ uri: trackUri, peaks: loaded });
    });
    return () => {
      alive = false;
    };
  }, [trackUri, trackName]);
  const standin = useMemo(() => standinPeaks(trackName ?? 'track', PEAK_COUNT), [trackName]);
  const peaks = loadedPeaks && loadedPeaks.uri === trackUri ? loadedPeaks.peaks : standin;

  // Visible range: the zoom window when zoomed, else the full song.
  const visStart = zoomed && zoomWindow ? zoomWindow.start : 0;
  const visEnd = zoomed && zoomWindow ? zoomWindow.end : duration;
  const visLength = Math.max(0.1, visEnd - visStart);
  const barCount = zoomed ? ZOOM_BAR_COUNT : BAR_COUNT;
  // Bars for the visible slice. Memoized on the window, so during a
  // drag (window frozen) heights are stable and WaveBar memoization
  // still bails out except where inRegion flips.
  const bars = useMemo(() => {
    if (duration <= 0) return samplePeaks(peaks, barCount);
    const from = Math.max(0, Math.floor((visStart / duration) * peaks.length));
    const to = Math.min(peaks.length, Math.max(from + 1, Math.ceil((visEnd / duration) * peaks.length)));
    return samplePeaks(peaks.slice(from, to), barCount);
  }, [peaks, barCount, duration, visStart, visEnd]);

  // Motion-3 draw-in: bars grow left→right when the picker opens on a
  // track (and again on a track switch). Real peaks landing later do
  // NOT re-trigger it — only the heights swap. Reduce Motion: drawn.
  useEffect(() => {
    if (!trackUri || reducedMotion) {
      drawProgress.value = 1;
      return;
    }
    drawProgress.value = 0;
    drawProgress.value = withTiming(1, { duration: 560, easing: Easing.out(Easing.cubic) });
  }, [trackUri, reducedMotion, drawProgress]);

  // Never leave a preview playing after the picker unmounts (sheet closed).
  useEffect(() => {
    return () => {
      try {
        player.pause();
      } catch {
        /* player already released */
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Preview must stop exactly at the region end. Polled at 30ms so
  // the auditioned exit is trustworthy at 0.1s precision (was 150ms).
  useEffect(() => {
    if (!previewing || !region) return;
    const timer = setInterval(() => {
      if (player.currentTime >= region.endSeconds - 0.05) {
        player.pause();
        setPreviewing(false);
      }
    }, 30);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewing, region?.endSeconds]);

  // Active handle: scaled up with a white ring while dragged; the
  // snap pulse swells it further when a snap target / whole second
  // engages. Haptics augment the pulse, never replace it.
  const leftHandleStyle = useAnimatedStyle(() => ({
    transform: [
      {
        scale:
          (dragMode === 'start' || dragMode === 'move' ? 1.18 : 1) +
          (dragMode === 'start' || dragMode === 'move' ? snapPulse.value * 0.14 : 0),
      },
    ],
  }));
  const rightHandleStyle = useAnimatedStyle(() => ({
    transform: [
      {
        scale:
          (dragMode === 'end' || dragMode === 'move' ? 1.18 : 1) +
          (dragMode === 'end' || dragMode === 'move' ? snapPulse.value * 0.14 : 0),
      },
    ],
  }));

  if (!track) {
    return <Text style={styles.empty}>Add a track first — then choose which part to perform.</Text>;
  }
  if (!region) {
    return (
      <Text style={styles.empty}>
        Track added. Its length is measured the first time it plays — record a take or tap preview in the editor, then
        come back to choose a part.
      </Text>
    );
  }

  /** Seconds → points within the measured track, for the visible range. */
  const toX = (seconds: number) => ((seconds - visStart) / visLength) * barWidth;
  const windowLeft = Math.max(0, Math.min(barWidth, toX(region.startSeconds)));
  const windowRight = Math.max(0, Math.min(barWidth, toX(region.endSeconds)));
  const windowWidth = Math.max(2, windowRight - windowLeft);

  /**
   * Store an explicit start/end as the region (start + duration).
   * THE quantization choke point: both ends land on the 0.1 grid and
   * inside the song with the 1s minimum, whatever path produced them
   * (drag, tap-to-centre, steppers). The song's own end is kept exact
   * when the region runs to it, even off-grid.
   */
  const storeRegion = (startSeconds: number, endSeconds: number): { start: number; end: number } => {
    const clamped = clampRegion(startSeconds, endSeconds, duration);
    const start = clamped.startSeconds;
    const end = clamped.endSeconds;
    lastRegionRef.current = { start, end };
    setTrackRegion({
      startSeconds: start,
      // An end pinned to the song's true end stores null ("to the
      // end") so a non-tenth duration stays exact instead of being
      // quantized short/long (see clampRegion's contract).
      durationSeconds: end >= duration ? null : quantizeRegionSeconds(end - start),
    });
    return { start, end };
  };

  /** Zoom window for a region: the region plus ~25% padding each side. */
  const frameWindow = (start: number, end: number): { start: number; end: number } => {
    const length = Math.max(MIN_REGION_SECONDS, end - start);
    const target = Math.min(duration, length * 1.5);
    let winStart = start - length * 0.25;
    let winEnd = winStart + target;
    if (winStart < 0) {
      winEnd -= winStart;
      winStart = 0;
    }
    if (winEnd > duration) {
      winStart -= winEnd - duration;
      winEnd = duration;
    }
    winStart = Math.max(0, quantizeRegionSeconds(winStart));
    winEnd = Math.min(duration, Math.max(winStart + MIN_REGION_SECONDS, quantizeRegionSeconds(winEnd)));
    return { start: winStart, end: winEnd };
  };

  /** After a discrete change, re-frame only if the region nears the window edge. */
  const maybeReframe = (start: number, end: number) => {
    if (!zoomed || !zoomWindow) return;
    const margin = (zoomWindow.end - zoomWindow.start) * 0.05;
    if (start < zoomWindow.start + margin || end > zoomWindow.end - margin) {
      setZoomState({ uri: trackUri, window: frameWindow(start, end) });
    }
  };

  const setZoom = (next: boolean) => {
    if (next === zoomed) return;
    hapticSelection();
    if (next) {
      setZoomState({ uri: trackUri, window: frameWindow(region.startSeconds, region.endSeconds) });
    } else {
      setZoomState(null);
    }
  };

  /**
   * Stepper nudge: ±0.1s per tap, ±1s on long-press. A tick for the
   * 0.1 step, the stronger snap for the 1s jump — and nothing when
   * the endpoint is already clamped against its stop.
   */
  const nudge = (endpoint: 'start' | 'end', deltaSeconds: number) => {
    const before = endpoint === 'start' ? region.startSeconds : region.endSeconds;
    const nudged = nudgeRegionEndpoint(
      { startSeconds: region.startSeconds, endSeconds: region.endSeconds },
      endpoint,
      deltaSeconds,
      duration,
    );
    const stored = storeRegion(nudged.startSeconds, nudged.endSeconds);
    const after = endpoint === 'start' ? stored.start : stored.end;
    if (after !== before) {
      if (Math.abs(deltaSeconds) >= 1) hapticSnap();
      else hapticTick();
    }
    maybeReframe(stored.start, stored.end);
  };

  const stepperProps = (endpoint: 'start' | 'end', direction: -1 | 1) => ({
    hitSlop: 8,
    delayLongPress: 350,
    onPress: () => {
      if (longPressedRef.current) {
        longPressedRef.current = false;
        return;
      }
      nudge(endpoint, direction * REGION_STEP_SECONDS);
    },
    onLongPress: () => {
      longPressedRef.current = true;
      nudge(endpoint, direction * 1);
    },
  });

  /**
   * Magnetic snap, retargeted: only the song edges and the other
   * handle's minimum-region stop, within SNAP_RADIUS_SECONDS. No
   * whole-second pull — the 0.1 grid is the placement granularity.
   */
  const snapTo = (value: number, targets: number[]): { value: number; target: number | null } => {
    let best: number | null = null;
    for (const target of targets) {
      if (
        Math.abs(value - target) <= SNAP_RADIUS_SECONDS &&
        (best === null || Math.abs(value - target) < Math.abs(value - best))
      ) {
        best = target;
      }
    }
    return best === null ? { value, target: null } : { value: best, target: best };
  };

  /** Pulse the active handle once when a new snap target engages. */
  const noteSnap = (mode: 'start' | 'end' | 'move', target: number | null) => {
    const key = target === null ? null : `${mode}:${target}`;
    if (key !== null && key !== snappedRef.current && !reducedMotion) {
      snapPulse.value = withSequence(withTiming(1, { duration: 1 }), withSpring(0, CALM_SPRING));
    }
    snappedRef.current = key;
  };

  /**
   * Drag haptics: a tick each time the dragged endpoint's quantized
   * value crosses a 0.1 boundary; the stronger snap (plus handle
   * pulse) when it lands exactly on a whole second, a song edge, or
   * the min-region stop.
   */
  const noteDragValue = (
    mode: 'start' | 'end' | 'move',
    value: number,
    snapTarget: number | null,
  ) => {
    if (lastTickRef.current === value) return;
    lastTickRef.current = value;
    const wholeSecond = Math.abs(value - Math.round(value)) < 1e-6;
    if (snapTarget !== null || wholeSecond) {
      hapticSnap();
      noteSnap(mode, snapTarget ?? Math.round(value));
    } else {
      hapticTick();
      noteSnap(mode, null);
    }
  };

  // Gesture callbacks run on user input, not render — see camera screen.
  /* eslint-disable react-hooks/refs */
  const pan = Gesture.Pan()
    .runOnJS(true)
    .onBegin((event) => {
      // Hit-test the touch against the VISIBLE range: near an edge =
      // that handle (nearest wins when the grab zones overlap on a
      // short region), inside = move, outside = move too (a tap there
      // centres the window — handled onEnd when it never travelled).
      const xSeconds = barWidth > 0 ? visStart + (event.x / barWidth) * visLength : region.startSeconds;
      const grabSeconds = barWidth > 0 ? (HANDLE_GRAB_POINTS / barWidth) * visLength : 0;
      const distStart = Math.abs(xSeconds - region.startSeconds);
      const distEnd = Math.abs(xSeconds - region.endSeconds);
      let mode: 'start' | 'end' | 'move' = 'move';
      if (distStart <= grabSeconds && distStart <= distEnd) mode = 'start';
      else if (distEnd <= grabSeconds) mode = 'end';
      dragRef.current = {
        mode,
        start: region.startSeconds,
        end: region.endSeconds,
        visStart,
        visEnd,
      };
      dragMovedRef.current = false;
      snappedRef.current = null;
      lastTickRef.current = mode === 'end' ? region.endSeconds : region.startSeconds;
      lastRegionRef.current = { start: region.startSeconds, end: region.endSeconds };
      setDragMode(mode);
    })
    .onUpdate((event) => {
      const drag = dragRef.current;
      if (!drag || barWidth <= 0) return;
      if (Math.abs(event.translationX) > 3) dragMovedRef.current = true;
      // Drag math maps points through the visible range captured at
      // drag start, so a zoom re-frame can never move the goalposts.
      const dxSeconds = (event.translationX / barWidth) * (drag.visEnd - drag.visStart);
      if (drag.mode === 'start') {
        // The start handle stops at the end handle (min region).
        const raw = drag.start + dxSeconds;
        const snapped = snapTo(raw, [0, drag.end - MIN_REGION_SECONDS]);
        const value = Math.min(Math.max(0, snapped.value), drag.end - MIN_REGION_SECONDS);
        const stored = storeRegion(value, drag.end);
        noteDragValue('start', stored.start, stored.start === snapped.target ? snapped.target : null);
      } else if (drag.mode === 'end') {
        const raw = drag.end + dxSeconds;
        const snapped = snapTo(raw, [duration, drag.start + MIN_REGION_SECONDS]);
        const value = Math.max(drag.start + MIN_REGION_SECONDS, Math.min(duration, snapped.value));
        const stored = storeRegion(drag.start, value);
        noteDragValue('end', stored.end, stored.end === snapped.target ? snapped.target : null);
      } else {
        const length = drag.end - drag.start;
        const raw = drag.start + dxSeconds;
        const snapped = snapTo(raw, [0, Math.max(0, duration - length)]);
        const value = Math.min(Math.max(0, snapped.value), Math.max(0, duration - length));
        const stored = storeRegion(value, value + length);
        noteDragValue('move', stored.start, stored.start === snapped.target ? snapped.target : null);
      }
    })
    .onEnd((event) => {
      const drag = dragRef.current;
      if (drag && !dragMovedRef.current && drag.mode === 'move' && barWidth > 0) {
        // A tap (no real travel) outside the handles centres the
        // window on the tap, keeping its length — quantized like
        // every other path.
        const tapped = drag.visStart + (event.x / barWidth) * (drag.visEnd - drag.visStart);
        const length = drag.end - drag.start;
        const start = Math.min(Math.max(0, tapped - length / 2), Math.max(0, duration - length));
        const stored = storeRegion(start, start + length);
        // Change-only: a tap already centred on the window (or
        // clamped back to it at a song edge) stays silent.
        if (stored.start !== drag.start || stored.end !== drag.end) hapticSelection();
        maybeReframe(stored.start, stored.end);
      } else if (drag && dragMovedRef.current && lastRegionRef.current) {
        maybeReframe(lastRegionRef.current.start, lastRegionRef.current.end);
      }
      dragRef.current = null;
      snappedRef.current = null;
      lastTickRef.current = null;
      setDragMode(null);
    })
    .onFinalize(() => {
      // A cancelled gesture (sheet dismissed mid-drag) must not leave
      // a handle stuck in its pressed/snap state.
      dragRef.current = null;
      snappedRef.current = null;
      lastTickRef.current = null;
      setDragMode(null);
    });
  /* eslint-enable react-hooks/refs */

  const togglePreview = async () => {
    if (previewing) {
      player.pause();
      setPreviewing(false);
      return;
    }
    await player.seekTo(region.startSeconds);
    player.play();
    setPreviewing(true);
  };

  // Value bubble over the active handle while dragging, so the finger
  // never covers the number being placed.
  const bubbleValue =
    dragMode === 'end' ? region.endSeconds : dragMode ? region.startSeconds : null;
  const bubbleLeft =
    bubbleValue === null ? 0 : Math.max(0, Math.min(Math.max(0, barWidth - 60), toX(bubbleValue) - 30));

  const endpointReadout = (endpoint: 'start' | 'end', label: string, value: number) => (
    <View style={styles.endpoint}>
      <Text style={styles.endpointLabel}>{label}</Text>
      <View style={styles.stepper}>
        <Pressable
          style={styles.stepButton}
          {...stepperProps(endpoint, -1)}
          accessibilityRole="button"
          accessibilityLabel={`${label} 0.1 seconds earlier, hold for 1 second`}>
          <Ionicons name="remove" size={15} color={colors.label} />
        </Pressable>
        <Text
          style={styles.timeValue}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={`${label} ${formatRegionTime(value)}`}
          accessibilityActions={[
            { name: 'increment', label: `${label} 0.1 seconds later` },
            { name: 'decrement', label: `${label} 0.1 seconds earlier` },
          ]}
          onAccessibilityAction={(e) => {
            if (e.nativeEvent.actionName === 'increment') nudge(endpoint, REGION_STEP_SECONDS);
            else if (e.nativeEvent.actionName === 'decrement') nudge(endpoint, -REGION_STEP_SECONDS);
          }}>
          {formatRegionTime(value)}
        </Text>
        <Pressable
          style={styles.stepButton}
          {...stepperProps(endpoint, 1)}
          accessibilityRole="button"
          accessibilityLabel={`${label} 0.1 seconds later, hold for 1 second`}>
          <Ionicons name="add" size={15} color={colors.label} />
        </Pressable>
      </View>
    </View>
  );

  return (
    <View>
      {/* Waveform (real decoded peaks) with start/end handles. The
          track view is the single measured geometry: no inner
          padding, so gesture x, bars, window and bubble all agree. */}
      <GestureDetector gesture={pan}>
        <View style={styles.track} onLayout={handleBarLayout}>
          <View style={styles.bars}>
            {bars.map((h, i) => {
              const centre = visStart + ((i + 0.5) / bars.length) * visLength;
              const inRegion = centre >= region.startSeconds && centre <= region.endSeconds;
              return (
                <WaveBar
                  key={i}
                  index={i}
                  count={bars.length}
                  height={10 + h * 52}
                  inRegion={inRegion}
                  progress={drawProgress}
                />
              );
            })}
          </View>
          <View
            style={[
              styles.window,
              // Points once measured; % only for the pre-layout frame.
              barWidth > 0
                ? { left: windowLeft, width: windowWidth }
                : {
                    left: `${((region.startSeconds - visStart) / visLength) * 100}%`,
                    width: `${(region.lengthSeconds / visLength) * 100}%`,
                  },
            ]}>
            <Animated.View
              style={[
                styles.handle,
                styles.handleLeft,
                dragMode === 'start' || dragMode === 'move' ? styles.handleActive : null,
                leftHandleStyle,
              ]}>
              <View style={styles.handleGrip} />
            </Animated.View>
            <Animated.View
              style={[
                styles.handle,
                styles.handleRight,
                dragMode === 'end' || dragMode === 'move' ? styles.handleActive : null,
                rightHandleStyle,
              ]}>
              <View style={styles.handleGrip} />
            </Animated.View>
          </View>
          {bubbleValue !== null ? (
            <View style={[styles.bubble, { left: bubbleLeft }]} pointerEvents="none">
              <Text style={styles.bubbleText}>{formatRegionTime(bubbleValue)}</Text>
            </View>
          ) : null}
        </View>
      </GestureDetector>

      {/* Where the zoom window sits in the full song. */}
      {zoomed ? (
        <View
          style={styles.miniTrack}
          accessible
          accessibilityRole="image"
          accessibilityLabel={`Zoomed to ${formatRegionTime(visStart)} through ${formatRegionTime(visEnd)} of ${formatRegionTime(duration)}`}>
          <View
            style={[
              styles.miniWindow,
              {
                left: `${(visStart / duration) * 100}%`,
                width: `${Math.max(2, (visLength / duration) * 100)}%`,
              },
            ]}
          />
          <View
            style={[
              styles.miniRegion,
              {
                left: `${(region.startSeconds / duration) * 100}%`,
                width: `${Math.max(1, (region.lengthSeconds / duration) * 100)}%`,
              },
            ]}
          />
        </View>
      ) : null}

      {/* Start / end readouts (tenths) with ±0.1s steppers, hold for ±1s */}
      <View style={styles.readoutRow}>
        {endpointReadout('start', 'Start', region.startSeconds)}
        <Text style={styles.lengthCenter}>{formatRegionTime(region.lengthSeconds)}</Text>
        {endpointReadout('end', 'End', region.endSeconds)}
      </View>

      <View style={styles.footerRow}>
        <Text style={styles.note}>Drag edges · hold ± = 1s</Text>
        {/* The one extra control: waveform zoom, Full song or Region. */}
        <View style={styles.zoomSegment} accessibilityLabel="Waveform zoom">
          <Pressable
            style={[styles.zoomOption, !zoomed && styles.zoomOptionSelected]}
            hitSlop={6}
            onPress={() => setZoom(false)}
            accessibilityRole="button"
            accessibilityLabel="Zoom to full song"
            accessibilityState={{ selected: !zoomed }}>
            <Text style={[styles.zoomOptionText, !zoomed && styles.zoomOptionTextSelected]}>Full</Text>
          </Pressable>
          <Pressable
            style={[styles.zoomOption, zoomed && styles.zoomOptionSelected]}
            hitSlop={6}
            onPress={() => setZoom(true)}
            accessibilityRole="button"
            accessibilityLabel="Zoom to selected region"
            accessibilityState={{ selected: zoomed }}>
            <Ionicons
              name="search"
              size={11}
              color={zoomed ? colors.onAccent : colors.labelSecondary}
            />
            <Text style={[styles.zoomOptionText, zoomed && styles.zoomOptionTextSelected]}>Region</Text>
          </Pressable>
        </View>
        <Pressable style={styles.previewButton} onPress={togglePreview} accessibilityRole="button" accessibilityLabel={previewing ? 'Stop previewing the selected part' : 'Preview the selected part'}>
          <Ionicons name={previewing ? 'pause' : 'play'} size={14} color={colors.onAccent} />
          <Text style={styles.previewButtonText}>{previewing ? 'Stop' : 'Preview'}</Text>
        </Pressable>
      </View>
    </View>
  );
}

/**
 * One waveform bar in the Motion-3 draw-in: each bar's slice of the
 * shared 0→1 progress is offset by its position, so the wave grows
 * left→right (scaleY from centre + fade). At progress 1 — including
 * Reduce Motion, which sets it there instantly — this is exactly the
 * static bar it replaced.
 */
/** Memoized on primitives: during a region drag only bars whose
 *  inRegion flag flips re-render; the other ~46 bail out. */
const WaveBar = memo(function WaveBar({
  index,
  count,
  height,
  inRegion,
  progress,
}: {
  index: number;
  count: number;
  height: number;
  inRegion: boolean;
  progress: SharedValue<number>;
}) {
  const style = useAnimatedStyle(() => {
    const start = (index / count) * 0.55;
    const local = Math.min(1, Math.max(0, (progress.value - start) / 0.45));
    const eased = 1 - Math.pow(1 - local, 3);
    return {
      opacity: eased,
      transform: [{ scaleY: 0.12 + 0.88 * eased }],
    };
  });
  return <Animated.View style={[styles.bar, inRegion && styles.barInRegion, { height }, style]} />;
});

const styles = StyleSheet.create({
  empty: { color: colors.labelSecondary, fontSize: 15, lineHeight: 20 },
  track: {
    height: 88,
    justifyContent: 'center',
    // The 8pt inset the old padded wrap had, now OUTSIDE the measured
    // track so it can't skew the seconds↔points mapping.
    marginHorizontal: 8,
  },
  bars: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  bar: { flex: 1, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.28)' },
  barInRegion: { backgroundColor: colors.accent },
  window: {
    position: 'absolute',
    top: 6,
    bottom: 6,
  },
  handle: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 16,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accent,
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.85)',
  },
  handleLeft: { left: -8 },
  handleRight: { right: -8 },
  handleActive: { borderWidth: 2.5, borderColor: '#FFFFFF' },
  handleGrip: { width: 3, height: 22, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.9)' },
  bubble: {
    position: 'absolute',
    top: 0,
    width: 60,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: '#2C2C2E',
    borderWidth: 1,
    borderColor: colors.accent,
    alignItems: 'center',
  },
  bubbleText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  miniTrack: {
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.15)',
    marginHorizontal: 8,
    marginTop: 6,
  },
  miniWindow: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    borderRadius: 2,
    backgroundColor: colors.accent,
  },
  miniRegion: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    borderRadius: 2,
    backgroundColor: '#FFFFFF',
  },
  readoutRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: spacing.md,
    marginTop: spacing.md,
  },
  endpoint: { gap: 4 },
  endpointLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: colors.labelSecondary,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  stepButton: {
    width: 28,
    height: 28,
    borderRadius: radius.pill,
    backgroundColor: '#2C2C2E',
    alignItems: 'center',
    justifyContent: 'center',
  },
  timeValue: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    // m:ss.d at 15pt tabular — fixed so digits never jitter the row.
    minWidth: 58,
    textAlign: 'center',
  },
  lengthCenter: {
    flex: 1,
    textAlign: 'center',
    color: colors.accent,
    fontSize: 15,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    paddingBottom: 6,
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  note: { color: colors.labelTertiary, fontSize: 12, flex: 1 },
  zoomSegment: {
    flexDirection: 'row',
    backgroundColor: '#2C2C2E',
    borderRadius: radius.pill,
    padding: 2,
  },
  zoomOption: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    borderRadius: radius.pill,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  zoomOptionSelected: { backgroundColor: colors.accent },
  zoomOptionText: { color: colors.labelSecondary, fontSize: 12, fontWeight: '600' },
  zoomOptionTextSelected: { color: colors.onAccent },
  previewButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.accent,
    borderRadius: radius.pill,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  previewButtonText: { color: colors.onAccent, fontSize: 13, fontWeight: '600' },
});
