import { Image } from 'expo-image';
import type { VideoThumbnail } from 'expo-video';
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type ScrollViewInstance,
} from 'react-native';

import { hapticSelection, hapticSnap, hapticTick } from '../lib/haptics';
import { getCachedThumbnail, loadThumbnails } from '../lib/thumbnails';
import { useTickValue, type TickStore } from '../lib/tickStore';
import { ShuffleSettle } from './ui/musicMotion';
import { colors, formatTime, radius, spacing, type as typeScale } from '../theme';

export interface TimelineStripClip {
  id: string;
  /** Display label, e.g. "Take 2". */
  label: string;
  /** Played length of this clip in the cut, seconds — the TIMELINE
   *  length. A slowed clip is wider here (it occupies more of the
   *  cut); its source length is `lengthSeconds × speed`. */
  lengthSeconds: number;
  /** Playback rate of the clip's video (0.25–2, default 1). Used
   *  only to map filmstrip frames into source time and to show the
   *  speed badge; the width above already carries the timeline. */
  speed?: number;
  /** Transition INTO this clip from the previous one (Edit Modes
   *  Stage 3) — rendered as a marker centred on the boundary, as
   *  wide as the transition is long. Absent = hard cut. Ignored on
   *  the first clip (no boundary into it). */
  transitionIn?: TimelineTransition;
  /** Source video for filmstrip thumbnails. */
  sourceUri?: string;
  /** Where this clip starts inside its source video, seconds. */
  sourceStartSeconds?: number;
}

export interface TimelineTransition {
  /** Stored transition kind (catalog id, legacy 'dip' /
   *  'crossfade', or 'none' for a hard-cut boundary that still
   *  gets a tappable + marker) — opaque here; only the icon reads it. */
  kind: string;
  /** Full transition width in seconds — half spans each side of
   *  the boundary, so the marker is this × pxPerSecond wide. */
  durationSeconds: number;
  /** Auto Mode picked this boundary's transition (✦ marker). */
  auto?: boolean;
}

export interface TimelineTransitionDragEvent {
  clipId: string;
  /** Cumulative change to the FULL transition width since the grab,
   *  in seconds (dragging an edge moves it half this far — the
   *  marker stays centred on the boundary). */
  deltaSeconds: number;
  phase: 'move' | 'end';
  /** Accessibility increment/decrement fires its tick in the strip
   *  before emitting this commit; the editor must not add its
   *  release-commit selection on top (double-fire fix). Gesture
   *  drags leave this unset and get the editor's commit haptic. */
  hapticAlreadyFired?: boolean;
}

export interface TimelineTrimDragEvent {
  clipId: string;
  edge: 'start' | 'end';
  /** Cumulative horizontal drag distance since the grab, in seconds (dx / pxPerSecond). */
  deltaSeconds: number;
  phase: 'move' | 'end';
}

export type TimelineScrubPhase = 'move' | 'end';

/**
 * The one timeline scale — fixed, zoomed-in by default (simplification
 * pass v2): no zoom controls anywhere; 60 px/s shows fewer, larger
 * cuts at a time so the trim handles are easy to hit precisely.
 */
export const DEFAULT_PX_PER_SECOND = 60;
const STRIP_HEIGHT = 58;
/**
 * Filmstrip frames are horizontal rectangles that FILL their cut
 * (Jaizon, 2026-11-09): a cut's block is as wide as the cut is long
 * (duration × pxPerSecond), and the frames inside share that width
 * out evenly — so a quick cut reads as a short rectangle and a long
 * cut as a long one. Frames aim for ~76pt wide; the exact width is
 * the segment width divided by the frame count, and contentFit
 * "cover" centre-crops the vertical source into each rectangle
 * without ever stretching it.
 */
const TARGET_FRAME_WIDTH = 76;
/** Trim-handle grab width per side — generous zones so trimming is effortless. */
const HANDLE_WIDTH = 36;
const RULER_HEIGHT = 22;
/** Transition marker pill height — centred on the strip so the trim
 *  handles above/below it stay grabbable at the same boundary. */
const MARKER_HEIGHT = 34;
/** Invisible resize zone added on each side of the marker pill, so
 *  even a 0.25 s transition has draggable edges and a scrub centre. */
const MARKER_EDGE_ZONE = 12;
const MARKER_MIN_WIDTH = 28;

/**
 * Latest interaction inputs for the PanResponders below. They live in
 * a ref (updated from an effect) and are reached ONLY through stable
 * accessor callbacks, so the responder configs created during render
 * never close over the ref itself.
 */
interface InteractionState {
  pxPerSecond: number;
  total: number;
  /** Cumulative cut-boundary seconds (scrub detents). */
  boundaries: number[];
  onTrimDrag?: (event: TimelineTrimDragEvent) => void;
  onScrub?: (seconds: number, phase: TimelineScrubPhase) => void;
  onSelectTransition?: (clipId: string) => void;
  onTapTransition?: (clipId: string) => void;
  onTransitionDrag?: (event: TimelineTransitionDragEvent) => void;
}

/**
 * One trim handle on the selected segment's edge. The PanResponder is
 * created once per (clip, edge); it reads the latest callbacks/scale
 * through the shared interaction ref, claims the gesture immediately
 * (these small zones are for trimming, not scrolling), and reports
 * CUMULATIVE drag distance so the editor can diff against the
 * segment's values at grab time.
 */
const TrimHandle = memo(function TrimHandle({
  clipId,
  edge,
  width,
  emitTrimDrag,
  getScale,
  onGestureActiveChange,
}: {
  clipId: string;
  edge: 'start' | 'end';
  /** Grab width, capped by the caller at half the segment so the
   *  two handles never overlap and swallow a short cut whole. */
  width: number;
  emitTrimDrag: (event: TimelineTrimDragEvent) => void;
  getScale: () => number;
  onGestureActiveChange: (active: boolean) => void;
}) {
  const responder = useMemo(() => {
    // Trim detents (map §3.4/§4): tick per 0.5s of cumulative drag,
    // snap feel back at the grab point (delta 0), tap on
    // release-commit. Bucket lives in the responder closure (reset
    // on every grab), so no ref is read during render.
    const trimState = { lastBucket: 0 };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        trimState.lastBucket = 0;
        onGestureActiveChange(true);
      },
      // gestureState.dx is cumulative since the grab — and it is
      // also handed to release/terminate, so no drag state needs
      // to be stored anywhere.
      onPanResponderMove: (_e, g) => {
        const deltaSeconds = g.dx / getScale();
        const bucket = Math.round(deltaSeconds / 0.5);
        if (bucket !== trimState.lastBucket) {
          trimState.lastBucket = bucket;
          if (bucket === 0) hapticSnap();
          else hapticTick();
        }
        emitTrimDrag({ clipId, edge, deltaSeconds, phase: 'move' });
      },
      onPanResponderRelease: (_e, g) => {
        const deltaSeconds = g.dx / getScale();
        if (Math.abs(deltaSeconds) > 0.02) hapticSelection();
        emitTrimDrag({ clipId, edge, deltaSeconds, phase: 'end' });
        onGestureActiveChange(false);
      },
      onPanResponderTerminate: (_e, g) => {
        // Terminate still commits (phase 'end'), so it carries the
        // same release-commit haptic as onPanResponderRelease —
        // the editor handler does not fire its own (double-fire fix).
        const deltaSeconds = g.dx / getScale();
        if (Math.abs(deltaSeconds) > 0.02) hapticSelection();
        emitTrimDrag({ clipId, edge, deltaSeconds, phase: 'end' });
        onGestureActiveChange(false);
      },
    });
  }, [clipId, edge, emitTrimDrag, getScale, onGestureActiveChange]);
  return (
    <View
      {...responder.panHandlers}
      style={[
        styles.trimHandle,
        { width },
        edge === 'start' ? styles.trimHandleStart : styles.trimHandleEnd,
      ]}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={`Drag to trim the ${edge} of the selected cut`}>
      <View style={styles.trimGrip}>
        <View style={styles.trimGripNotch} />
      </View>
    </View>
  );
});

/**
 * The ruler band with the scrub PanResponder. The ruler lives INSIDE
 * the scrolled content, so the touch's locationX is already the
 * absolute timeline coordinate — no scroll-offset correction (that
 * would double-count). Only horizontal-dominant drags are claimed,
 * so vertical page scrolls starting on the ruler still reach the
 * screen's ScrollView.
 */
const RulerBand = memo(function RulerBand({
  enabled,
  emitScrub,
  hasScrub,
  onGestureActiveChange,
  children,
}: {
  enabled: boolean;
  emitScrub: (locationX: number, phase: TimelineScrubPhase) => void;
  hasScrub: () => boolean;
  onGestureActiveChange: (active: boolean) => void;
  children: ReactNode;
}) {
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (_e, g) =>
          hasScrub() && Math.abs(g.dx) > 4 && Math.abs(g.dx) >= Math.abs(g.dy),
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          onGestureActiveChange(true);
          emitScrub(e.nativeEvent.locationX, 'move');
        },
        onPanResponderMove: (e) => {
          emitScrub(e.nativeEvent.locationX, 'move');
        },
        onPanResponderRelease: (e) => {
          emitScrub(e.nativeEvent.locationX, 'end');
          onGestureActiveChange(false);
        },
        onPanResponderTerminate: () => {
          onGestureActiveChange(false);
        },
      }),
    [emitScrub, hasScrub, onGestureActiveChange],
  );
  return (
    <View
      style={styles.ruler}
      {...(enabled ? responder.panHandlers : {})}
      accessible={enabled}
      accessibilityLabel={enabled ? 'Timeline ruler. Drag sideways to scrub the preview.' : undefined}>
      {children}
    </View>
  );
});


/**
 * One transition marker, centred on the boundary between two cuts
 * and as wide as the transition is long (duration × pxPerSecond,
 * floored so the icon stays legible). One gesture surface, three
 * zones: tap anywhere selects it; dragging an edge zone (the pill
 * edge plus MARKER_EDGE_ZONE of invisible grab area each side)
 * resizes the transition symmetrically around the boundary;
 * dragging the centre scrubs the preview through the transition
 * window, 1:1 with the timeline scale.
 */
/**
 * Live geometry + in-flight gesture for one marker, owned by the
 * strip (updated from clips in an effect) and reached by the
 * marker's stable PanResponder only through an accessor callback —
 * the same pattern as InteractionState. A resize drag re-renders
 * the marker wider/narrower mid-gesture; recreating the responder
 * would reset gestureState.dx and drop the drag, so the responder
 * never closes over geometry directly.
 */
interface TransitionMarkerState {
  hitWidth: number;
  boundarySeconds: number;
  durationSeconds: number;
  mode: 'start' | 'end' | 'centre';
  startX: number;
  windowStart: number;
  windowSeconds: number;
  scrubbed: boolean;
  /** Selection at last registry refresh (select-tap change guard). */
  selected: boolean;
  /** Duration at grab + last move (preset-snap detents). */
  grantDuration: number;
  lastDuration: number;
}

function markerHitWidth(durationSeconds: number): number {
  return Math.max(MARKER_MIN_WIDTH, durationSeconds * DEFAULT_PX_PER_SECOND) + MARKER_EDGE_ZONE * 2;
}

const TransitionMarker = memo(function TransitionMarker({
  clipId,
  kind,
  durationSeconds,
  auto = false,
  boundaryX,
  cutIndex,
  selected,
  emitSelect,
  emitTap,
  emitDrag,
  emitScrubSeconds,
  getScale,
  getState,
  onGestureActiveChange,
}: {
  clipId: string;
  kind: string;
  durationSeconds: number;
  auto?: boolean;
  /** Boundary position in content coordinates, px. */
  boundaryX: number;
  /** Index of the cut the transition leads into (for the label). */
  cutIndex: number;
  selected: boolean;
  emitSelect: (clipId: string) => void;
  /** Clean tap (centre release, no scrub/drag) — opens the inspector. */
  emitTap: (clipId: string) => void;
  emitDrag: (event: TimelineTransitionDragEvent) => void;
  emitScrubSeconds: (seconds: number, phase: TimelineScrubPhase) => void;
  getScale: () => number;
  getState: (clipId: string) => TransitionMarkerState;
  onGestureActiveChange: (active: boolean) => void;
}) {
  const width = Math.max(MARKER_MIN_WIDTH, durationSeconds * DEFAULT_PX_PER_SECOND);
  const hitWidth = markerHitWidth(durationSeconds);
  const responder = useMemo(() => {
    const scrubTo = (dx: number, phase: TimelineScrubPhase) => {
      const gesture = getState(clipId);
      const centreWidth = Math.max(1, gesture.hitWidth - MARKER_EDGE_ZONE * 2);
      const fraction = Math.min(
        1,
        Math.max(0, (gesture.startX - MARKER_EDGE_ZONE + dx) / centreWidth),
      );
      emitScrubSeconds(gesture.windowStart + fraction * gesture.windowSeconds, phase);
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => {
        const gesture = getState(clipId);
        const { hitWidth: hit, boundarySeconds: boundary, durationSeconds: duration } = gesture;
        gesture.startX = e.nativeEvent.locationX;
        gesture.mode =
          gesture.startX < MARKER_EDGE_ZONE
            ? 'start'
            : gesture.startX > hit - MARKER_EDGE_ZONE
              ? 'end'
              : 'centre';
        gesture.windowSeconds = duration;
        gesture.windowStart = Math.max(0, boundary - duration / 2);
        gesture.scrubbed = false;
        gesture.grantDuration = duration;
        gesture.lastDuration = duration;
        onGestureActiveChange(true);
        // Transition select tap (map §3.4), change only — a grab on
        // the already-selected marker (resize/scrub) stays silent.
        if (!gesture.selected) hapticSelection();
        // Selecting on grab (not release) puts the playhead at the
        // transition's start, so a resize or scrub starts from the
        // picture the transition leaves.
        emitSelect(clipId);
      },
      onPanResponderMove: (_e, g) => {
        const gesture = getState(clipId);
        if (gesture.mode === 'centre') {
          if (Math.abs(g.dx) < 4 && !gesture.scrubbed) return;
          gesture.scrubbed = true;
          scrubTo(g.dx, 'move');
        } else {
          // The edge follows the finger; the marker stays centred
          // on the boundary, so the full width changes by 2×dx.
          const signed = gesture.mode === 'end' ? g.dx : -g.dx;
          const deltaSeconds = (2 * signed) / getScale();
          // Preset-snap detents (map §3.4): snap feel crossing the
          // 0.25/0.5/1s duration presets, silent between them.
          const newDuration = gesture.grantDuration + deltaSeconds;
          for (const preset of [0.25, 0.5, 1]) {
            const was = gesture.lastDuration - preset;
            const now = newDuration - preset;
            if ((was < 0 && now >= 0) || (was > 0 && now <= 0)) hapticSnap();
          }
          gesture.lastDuration = newDuration;
          emitDrag({ clipId, deltaSeconds, phase: 'move' });
        }
      },
      onPanResponderRelease: (_e, g) => {
        const gesture = getState(clipId);
        if (gesture.mode === 'centre') {
          if (gesture.scrubbed) scrubTo(g.dx, 'end');
          // A clean tap opens the transition inspector; drags
          // (resize edges / centre scrub) never do.
          else if (Math.abs(g.dx) < 6 && Math.abs(g.dy) < 6) emitTap(clipId);
        } else {
          const signed = gesture.mode === 'end' ? g.dx : -g.dx;
          emitDrag({ clipId, deltaSeconds: (2 * signed) / getScale(), phase: 'end' });
        }
        onGestureActiveChange(false);
      },
      onPanResponderTerminate: (_e, g) => {
        const gesture = getState(clipId);
        if (gesture.mode === 'centre') {
          if (gesture.scrubbed) scrubTo(g.dx, 'end');
        } else {
          const signed = gesture.mode === 'end' ? g.dx : -g.dx;
          emitDrag({ clipId, deltaSeconds: (2 * signed) / getScale(), phase: 'end' });
        }
        onGestureActiveChange(false);
      },
    });
    }, [clipId, emitSelect, emitTap, emitDrag, emitScrubSeconds, getScale, getState, onGestureActiveChange]);
  const durationLabel = `${parseFloat(durationSeconds.toFixed(2))}s`;
  const isNone = kind === 'none';
  const icon = isNone
    ? '+'
    : auto
      ? '✦'
      : kind === 'dip'
        ? '◐'
        : kind === 'crossfade' || kind === 'cross-dissolve'
          ? '⇄'
          : '✦';
  const kindLabel = kind.replace(/-/g, ' ');
  return (
    <View
      {...responder.panHandlers}
      style={[
        styles.transitionMarkerHit,
        { left: boundaryX - hitWidth / 2, width: hitWidth },
      ]}
      accessible
      accessibilityRole="adjustable"
      accessibilityState={{ selected }}
      accessibilityLabel={
        isNone
          ? `Add a transition into cut ${cutIndex + 1}`
          : `${kindLabel} transition into cut ${cutIndex + 1}, ${durationLabel} long${auto ? ', Auto Mode' : ''}. Tap to edit, drag the edges to change its length, drag the centre to scrub through it.`
      }
      accessibilityActions={[
        { name: 'increment', label: 'Make transition longer' },
        { name: 'decrement', label: 'Make transition shorter' },
      ]}
      onAccessibilityAction={(e) => {
        hapticTick();
        const delta = e.nativeEvent.actionName === 'increment' ? 0.1 : -0.1;
        emitSelect(clipId);
        emitDrag({ clipId, deltaSeconds: delta, phase: 'end', hapticAlreadyFired: true });
      }}>
      <View
        style={[
          styles.transitionMarker,
          { width },
          selected && styles.transitionMarkerSelected,
        ]}>
        {selected ? (
          <>
            {width >= 52 ? <View style={styles.transitionGrip} /> : null}
            <Text style={styles.transitionMarkerTextSelected} numberOfLines={1}>
              {isNone ? icon : width >= 52 ? `${icon} ${durationLabel}` : durationLabel}
            </Text>
            {width >= 52 ? <View style={styles.transitionGrip} /> : null}
          </>
        ) : (
          <Text style={styles.transitionMarkerText} numberOfLines={1}>
            {!isNone && width >= 52 ? `${icon} ${durationLabel}` : icon}
          </Text>
        )}
      </View>
    </View>
  );
});

/**
 * Filmstrip sample times for one clip: the frames share the cut's own
 * length out evenly — frame i covers an equal slice of the cut's
 * duration and is sampled at the CENTRE of that slice, mapped into
 * the take's source time. The frame COUNT targets ~76pt per frame,
 * so longer cuts simply get more (or wider) frames. A slowed clip
 * is WIDER on the timeline but covers LESS source time per tile:
 * the source span is the timeline length × speed. Pure in the clip's
 * primitive fields, so the strip (thumbnail loading) and each
 * memoized segment (rendering) derive identical times independently.
 */
function sampleTimesForClip(clip: {
  lengthSeconds: number;
  speed?: number;
  sourceUri?: string;
  sourceStartSeconds?: number;
}): number[] {
  if (!clip.sourceUri || clip.lengthSeconds <= 0) return [];
  const width = Math.max(18, clip.lengthSeconds * DEFAULT_PX_PER_SECOND);
  const tiles = Math.max(1, Math.round(width / TARGET_FRAME_WIDTH));
  const start = clip.sourceStartSeconds ?? 0;
  const sourceSeconds = clip.lengthSeconds * (clip.speed ?? 1);
  const tileSeconds = sourceSeconds / tiles;
  const times: number[] = [];
  for (let i = 0; i < tiles; i++) {
    times.push(Math.round((start + (i + 0.5) * tileSeconds) * 20) / 20);
  }
  return times;
}

/** Bump the thumbnail generation of exactly `clipIds` (new record,
 *  untouched clips keep their count — and their memo bail-out). */
function bumpThumbTicks(
  prev: Record<string, number>,
  clipIds: Iterable<string>,
): Record<string, number> {
  const next = { ...prev };
  for (const clipId of clipIds) next[clipId] = (next[clipId] ?? 0) + 1;
  return next;
}

/**
 * One cut on the strip, memoized on PRIMITIVE props (perf audit
 * 2026-12-24): playback ticks (4Hz) and ruler-scrub moves re-render
 * the strip shell for the playhead, but a segment whose own fields,
 * selection and active flag are unchanged bails out — its filmstrip
 * Images, label and badges are not rebuilt. `thumbTick` is the one
 * deliberate invalidation, and it is PER CLIP: it changes only for
 * the cuts whose thumbnail batch just landed, so one cut's frames
 * arriving never re-renders every other segment. During a trim
 * drag only the two cuts whose lengths change re-render.
 */
const ClipSegment = memo(function ClipSegment({
  clipId,
  label,
  lengthSeconds,
  speed,
  transitionKind,
  transitionDurationSeconds,
  sourceUri,
  sourceStartSeconds,
  index,
  clipCount,
  selected,
  showTrimHandles,
  thumbTick: _thumbTick,
  onSelectClip,
  emitTrimDrag,
  getScale,
  onGestureActiveChange,
}: {
  clipId: string;
  label: string;
  lengthSeconds: number;
  speed?: number;
  transitionKind?: string;
  transitionDurationSeconds?: number;
  sourceUri?: string;
  sourceStartSeconds?: number;
  index: number;
  clipCount: number;
  selected: boolean;
  showTrimHandles: boolean;
  thumbTick: number;
  onSelectClip?: (clipId: string) => void;
  emitTrimDrag: (event: TimelineTrimDragEvent) => void;
  getScale: () => number;
  onGestureActiveChange: (active: boolean) => void;
}) {
  const width = Math.max(18, lengthSeconds * DEFAULT_PX_PER_SECOND);
  const times = useMemo(
    () => sampleTimesForClip({ lengthSeconds, speed, sourceUri, sourceStartSeconds }),
    [lengthSeconds, speed, sourceUri, sourceStartSeconds],
  );
  // Frames share the cut's width out evenly: the longer
  // the cut, the longer its rectangles.
  const frameWidth = width / Math.max(1, times.length);
  return (
    <View
      style={[
        styles.segment,
        { width, backgroundColor: index % 2 === 0 ? colors.cardPressed : colors.elevated },
        index > 0 && styles.segmentDivider,
        selected && styles.segmentSelected,
      ]}>
      <Pressable
        style={styles.segmentPress}
        onPress={() => {
          if (!selected) hapticSelection();
          onSelectClip?.(clipId);
        }}
        accessibilityRole="button"
        accessibilityState={{ selected }}
        accessibilityLabel={`${label}, cut ${index + 1} of ${clipCount}, ${formatTime(lengthSeconds)}${speed && speed !== 1 ? `, ${speed} times speed` : ''}${transitionKind ? `, ${transitionKind} transition into this cut${transitionDurationSeconds ? `, ${parseFloat(transitionDurationSeconds.toFixed(2))} seconds` : ''}` : ''}. Tap to select this cut.`}>
        <View style={styles.filmstrip}>
          {times.length > 0
            ? times.map((t, ti) => {
                const thumb: VideoThumbnail | null | undefined = sourceUri
                  ? getCachedThumbnail(sourceUri, t)
                  : null;
                return thumb ? (
                  <Image
                    key={ti}
                    source={thumb}
                    style={{ width: frameWidth, height: STRIP_HEIGHT }}
                    contentFit="cover"
                  />
                ) : (
                  <View key={ti} style={{ width: frameWidth, height: STRIP_HEIGHT }} />
                );
              })
            : null}
        </View>
        <View style={styles.labelChip}>
          <Text style={styles.labelChipText} numberOfLines={1}>
            {label}
          </Text>
        </View>
        {speed !== undefined && speed !== 1 ? (
          <View style={styles.speedBadge}>
            <Text style={styles.speedBadgeText} numberOfLines={1}>
              {speed}×
            </Text>
          </View>
        ) : null}
      </Pressable>
      {selected && showTrimHandles ? (
        <>
          <TrimHandle
            clipId={clipId}
            edge="start"
            width={Math.min(HANDLE_WIDTH, width / 2)}
            emitTrimDrag={emitTrimDrag}
            getScale={getScale}
            onGestureActiveChange={onGestureActiveChange}
          />
          <TrimHandle
            clipId={clipId}
            edge="end"
            width={Math.min(HANDLE_WIDTH, width / 2)}
            emitTrimDrag={emitTrimDrag}
            getScale={getScale}
            onGestureActiveChange={onGestureActiveChange}
          />
        </>
      ) : null}
    </View>
  );
});

/**
 * The cut as a REAL timeline editor (CapCut-style), rebuilt after
 * Jaizon's device test (2026-11-08) — the old proportional bar read as
 * "one big cut" and showed nothing of the actual footage:
 *
 * - One fixed, zoomed-in time scale (DEFAULT_PX_PER_SECOND) with a
 *   ruler (tick every second, labels every 5s), horizontally
 *   scrollable for longer cuts. No zoom controls (v2 simplification).
 * - Every cut is a filmstrip of horizontal-rectangle frames that
 *   fill the cut's length-proportional block: real frames sampled
 *   from its take at the source time each frame position represents
 *   (expo-video thumbnails, colour placeholder until they land),
 *   sharing the cut's width out evenly and cover-cropped, never
 *   stretched — so you can SEE each clip and read its length.
 * - A playhead tracks the preview playback and the strip auto-scrolls
 *   to follow it (suspended while the user is scrubbing/trimming);
 *   the currently playing cut is underlined.
 * - Tap a cut to select it. The selected cut grows prominent lime
 *   trim handles on both edges (drag = ripple-aware trim, owned by
 *   the editor) and dragging on the ruler scrubs the preview.
 * - A transition is a pill centred on its boundary, as wide as it
 *   is long (icon, plus its length when it fits / when selected):
 *   tap selects it, dragging its edges resizes it around the
 *   boundary, dragging its centre scrubs the preview through it.
 *
 * Skin (design system §5): graphite only — segment placeholder fills
 * alternate cardPressed/elevated and the filmstrip frames carry the
 * visual variety; selection is a 2pt accent outline; no rainbow
 * segment colours (culled, §6 #8).
 */

/**
 * Playhead leaves (perf audit 2026-12-24, P0): the preview position
 * ticks at 4Hz, so it arrives via a TickStore and ONLY these small
 * components subscribe — the strip shell, ruler and filmstrip
 * segments do not re-render for a playhead move. The active-cut
 * underline is an overlay with the exact geometry the segment's
 * bottom border had (same top/height/3pt accent), drawn over the
 * strip row; selection borders stay on the segments themselves.
 */
function StripHeaderTime({
  store,
  total,
  clipCount,
}: {
  store: TickStore<number>;
  total: number;
  clipCount: number;
}) {
  const playbackSeconds = useTickValue(store);
  return (
    <Text style={styles.total}>
      {`${formatTime(Math.min(playbackSeconds, total))} / ${formatTime(total)} · ${clipCount} cuts`}
    </Text>
  );
}

function PlayheadLayer({ store, total }: { store: TickStore<number>; total: number }) {
  const playbackSeconds = useTickValue(store);
  const playheadX = Math.min(Math.max(0, playbackSeconds), total) * DEFAULT_PX_PER_SECOND;
  // Transform, not `left`: a 4Hz playhead move is a compositor
  // translate of the fixed left:0 box, never a layout pass.
  return (
    <View
      style={[styles.playhead, { transform: [{ translateX: playheadX }] }]}
      pointerEvents="none">
      <View style={styles.playheadKnob} />
    </View>
  );
}

function ActiveClipUnderline({
  store,
  clips,
}: {
  store: TickStore<number>;
  clips: TimelineStripClip[];
}) {
  const playbackSeconds = useTickValue(store);
  // Which cut is under the playhead (the playing underline) — the
  // last cut keeps it past the end, exactly as the segment border did.
  let left = 0;
  let acc = 0;
  for (const clip of clips) {
    const width = Math.max(18, clip.lengthSeconds * DEFAULT_PX_PER_SECOND);
    const len = Math.max(0, clip.lengthSeconds);
    if (playbackSeconds < acc + len || clip === clips[clips.length - 1]) {
      return <View style={[styles.activeUnderline, { left, width }]} pointerEvents="none" />;
    }
    left += width;
    acc += len;
  }
  return null;
}

export const TimelineStrip = memo(function TimelineStrip({
  clips,
  selectedClipId,
  onSelectClip,
  playbackStore,
  isPlaying = false,
  onTrimDrag,
  onScrub,
  selectedTransitionClipId,
  onSelectTransition,
  onTapTransition,
  onTransitionDrag,
  scrubbing = false,
  settleKey = 0,
  compact = false,
}: {
  clips: TimelineStripClip[];
  selectedClipId?: string | null;
  onSelectClip?: (clipId: string) => void;
  /** Preview position inside the edit, seconds — drives the playhead
   *  leaves only; ticks never re-render the strip shell. */
  playbackStore?: TickStore<number> | null;
  isPlaying?: boolean;
  /** Drag-trim on the selected segment's handles (editor owns semantics). */
  onTrimDrag?: (event: TimelineTrimDragEvent) => void;
  /** Ruler scrub: reports the timeline second under the finger.
   *  Also fired by dragging a transition marker's centre, clamped
   *  to that transition's window. */
  onScrub?: (seconds: number, phase: TimelineScrubPhase) => void;
  /** Clip whose entry transition is selected (marker highlighted). */
  selectedTransitionClipId?: string | null;
  /** Tap (or grab) on a transition marker. */
  onSelectTransition?: (clipId: string) => void;
  /** Clean tap on a boundary marker — open the transition inspector. */
  onTapTransition?: (clipId: string) => void;
  /** Drag a transition marker's edges to resize it (editor owns semantics). */
  onTransitionDrag?: (event: TimelineTransitionDragEvent) => void;
  /** True while the editor is scrubbing — suspends playhead auto-follow. */
  scrubbing?: boolean;
  /** Bumped by the editor when a new cut lands (shuffle/passthrough/
   *  loop) — segments settle into place (Motion-brainstorm).
   *  Trim/scrub/selection never change it. */
  settleKey?: number;
  /** Fixed-column Edit: hide hint line so band height is exact. */
  compact?: boolean;
}) {
  const pxPerSecond = DEFAULT_PX_PER_SECOND;
  const scrollRef = useRef<ScrollViewInstance>(null);
  const scrollOffsetRef = useRef(0);
  const viewportWidthRef = useRef(0);
  // Per-clip thumbnail invalidation (clipId -> generation count):
  // a landed batch bumps only the cuts it generated frames for.
  const [thumbTicks, setThumbTicks] = useState<Record<string, number>>({});
  // True while a handle/ruler gesture owns the touch — the strip's own
  // horizontal scroll must not fight it.
  const [gestureActive, setGestureActive] = useState(false);
  // Synchronous mirror for async thumbnail completions (the state
  // closure they capture is from batch-start), plus the clip ids
  // whose landed batch is waiting for the gesture to end.
  const gestureActiveRef = useRef(false);
  const pendingThumbClipIdsRef = useRef(new Set<string>());
  // Mounted flag for thumbnail completions. NOT an effect-cleanup
  // `alive` flag: the generation effect re-runs on gesture
  // start/end, and its cleanup must not discard a batch that
  // lands mid-gesture — that batch's invalidation is parked
  // above and flushed on gesture end. Only unmount discards.
  const stripMountedRef = useRef(false);
  useEffect(() => {
    stripMountedRef.current = true;
    return () => {
      stripMountedRef.current = false;
    };
  }, []);
  const handleGestureActiveChange = useCallback((active: boolean) => {
    gestureActiveRef.current = active;
    setGestureActive(active);
    if (!active && pendingThumbClipIdsRef.current.size > 0) {
      const clipIds = [...pendingThumbClipIdsRef.current];
      pendingThumbClipIdsRef.current.clear();
      setThumbTicks((prev) => bumpThumbTicks(prev, clipIds));
    }
  }, []);

  const total = useMemo(
    () => clips.reduce((sum, c) => sum + Math.max(0, c.lengthSeconds), 0),
    [clips],
  );
  // Content width is the sum of the SEGMENTS' widths (18pt floor
  // each), not total×scale: many sub-0.3s cuts (stutter/fast
  // pieces) would otherwise overflow the declared width and the
  // last cuts were clipped/unreachable in the horizontal scroll.
  const totalWidth = Math.max(
    1,
    clips.reduce((sum, c) => sum + Math.max(18, c.lengthSeconds * pxPerSecond), 0),
  );
  // Cut boundaries for scrub detents (map §3.4): crossing one while
  // scrubbing snaps; rebuilt per render alongside total (strip is small).
  const boundaries: number[] = [];
  {
    let acc = 0;
    clips.forEach((clip, i) => {
      acc += Math.max(0, clip.lengthSeconds);
      if (i < clips.length - 1) boundaries.push(acc);
    });
  }
  const scrubCutIndexRef = useRef<number | null>(null);
  // Ruler terminate emits no scrub 'end' — clear the detent seed when
  // the gesture ends so the next scrub re-seeds silently.
  useEffect(() => {
    if (!gestureActive) scrubCutIndexRef.current = null;
  }, [gestureActive]);

  // Stable channel from the PanResponders to the latest props/total.
  // The responders are created during render, so they may only hold
  // these plain accessor callbacks — the ref itself is read inside
  // them, at gesture time.
  const interactionRef = useRef<InteractionState>({
    pxPerSecond,
    total,
    boundaries,
    onTrimDrag,
    onScrub,
    onSelectTransition,
    onTapTransition,
    onTransitionDrag,
  });
  useEffect(() => {
    interactionRef.current = {
      pxPerSecond,
      total,
      boundaries,
      onTrimDrag,
      onScrub,
      onSelectTransition,
      onTapTransition,
      onTransitionDrag,
    };
  });
  const getScale = useCallback(() => interactionRef.current.pxPerSecond, []);
  const emitTrimDrag = useCallback((event: TimelineTrimDragEvent) => {
    interactionRef.current.onTrimDrag?.(event);
  }, []);
  // Scrub boundary detent: snap when the playhead crosses into a
  // different cut mid-scrub; seeded silently on the first move of a
  // gesture, reset on release. Ref math only.
  const noteScrub = useCallback((seconds: number, phase: TimelineScrubPhase) => {
    const { boundaries: cuts } = interactionRef.current;
    let index = 0;
    while (index < cuts.length && seconds >= cuts[index]) index += 1;
    if (scrubCutIndexRef.current !== null && index !== scrubCutIndexRef.current) hapticSnap();
    scrubCutIndexRef.current = phase === 'end' ? null : index;
  }, []);
  const emitScrub = useCallback(
    (locationX: number, phase: TimelineScrubPhase) => {
      const s = interactionRef.current;
      const seconds = Math.min(Math.max(locationX / s.pxPerSecond, 0), s.total);
      noteScrub(seconds, phase);
      s.onScrub?.(seconds, phase);
    },
    [noteScrub],
  );
  const hasScrub = useCallback(() => !!interactionRef.current.onScrub, []);
  const emitSelectTransition = useCallback((clipId: string) => {
    interactionRef.current.onSelectTransition?.(clipId);
  }, []);
  const emitTapTransition = useCallback((clipId: string) => {
    interactionRef.current.onTapTransition?.(clipId);
  }, []);
  const emitTransitionDrag = useCallback((event: TimelineTransitionDragEvent) => {
    interactionRef.current.onTransitionDrag?.(event);
  }, []);
  const emitScrubSeconds = useCallback(
    (seconds: number, phase: TimelineScrubPhase) => {
      const s = interactionRef.current;
      const clamped = Math.min(Math.max(seconds, 0), s.total);
      noteScrub(clamped, phase);
      s.onScrub?.(clamped, phase);
    },
    [noteScrub],
  );

  // Marker geometry/gesture registry (see TransitionMarkerState):
  // geometry refreshes from clips after every render — including
  // mid-resize-drag drafts — while in-flight gesture fields survive.
  const transitionStateRef = useRef(new Map<string, TransitionMarkerState>());
  useEffect(() => {
    const map = transitionStateRef.current;
    let boundarySeconds = 0;
    const seen = new Set<string>();
    clips.forEach((clip, i) => {
      if (i > 0) {
        seen.add(clip.id);
        const durationSeconds = clip.transitionIn?.durationSeconds ?? 0;
        const existing = map.get(clip.id);
        if (existing) {
          existing.hitWidth = markerHitWidth(durationSeconds);
          existing.boundarySeconds = boundarySeconds;
          existing.durationSeconds = durationSeconds;
          existing.selected = clip.id === selectedTransitionClipId;
        } else {
          map.set(clip.id, {
            hitWidth: markerHitWidth(durationSeconds),
            boundarySeconds,
            durationSeconds,
            mode: 'centre',
            startX: 0,
            windowStart: 0,
            windowSeconds: 0,
            scrubbed: false,
            selected: clip.id === selectedTransitionClipId,
            grantDuration: durationSeconds,
            lastDuration: durationSeconds,
          });
        }
      }
      boundarySeconds += Math.max(0, clip.lengthSeconds);
    });
    for (const id of map.keys()) if (!seen.has(id)) map.delete(id);
  });
  const getTransitionState = useCallback((clipId: string): TransitionMarkerState => {
    let state = transitionStateRef.current.get(clipId);
    if (!state) {
      state = {
        hitWidth: markerHitWidth(0),
        boundarySeconds: 0,
        durationSeconds: 0,
        mode: 'centre',
        startX: 0,
        windowStart: 0,
        windowSeconds: 0,
        scrubbed: false,
        selected: false,
        grantDuration: 0,
        lastDuration: 0,
      };
      transitionStateRef.current.set(clipId, state);
    }
    return state;
  }, []);

  // Filmstrip sample times per clip, for thumbnail generation only —
  // each ClipSegment derives the same times from its own primitives
  // (sampleTimesForClip), so a trim drag re-renders only the cuts
  // whose lengths actually changed.
  const samples = useMemo(() => {
    const perClip = new Map<string, number[]>();
    for (const clip of clips) {
      const times = sampleTimesForClip(clip);
      if (times.length > 0) perClip.set(clip.id, times);
    }
    return perClip;
  }, [clips]);

  const samplesKey = useMemo(
    () =>
      clips
        .map((c) => `${c.sourceUri ?? ''}@${(samples.get(c.id) ?? []).join(',')}`)
        .join('|'),
    [clips, samples],
  );

  // Generate any thumbnails not already cached, then re-render
  // only the cuts the batch served. Never START generation while
  // a gesture owns the touch: a trim drag rewrites sample times
  // every move, so starting then burns decoder work on frames
  // for lengths that no longer exist and lands re-renders
  // mid-drag. The effect re-runs when the gesture ends and
  // generates once, for the final lengths. A batch already in
  // flight when the gesture starts cannot be cancelled
  // (loadThumbnails has no cancel), so its invalidation is
  // parked and flushed on gesture end instead of re-rendering
  // segments under the finger.
  useEffect(() => {
    if (gestureActive) return;
    const byUri = new Map<string, number[]>();
    const clipIdsByUri = new Map<string, string[]>();
    for (const clip of clips) {
      if (!clip.sourceUri) continue;
      for (const t of samples.get(clip.id) ?? []) {
        if (getCachedThumbnail(clip.sourceUri, t) === undefined) {
          const list = byUri.get(clip.sourceUri) ?? [];
          list.push(t);
          byUri.set(clip.sourceUri, list);
          const clipIds = clipIdsByUri.get(clip.sourceUri) ?? [];
          if (!clipIds.includes(clip.id)) clipIds.push(clip.id);
          clipIdsByUri.set(clip.sourceUri, clipIds);
        }
      }
    }
    if (byUri.size === 0) return;
    const servedClipIds = [...new Set([...clipIdsByUri.values()].flat())];
    Promise.all([...byUri.entries()].map(([uri, times]) => loadThumbnails(uri, times))).then(() => {
      if (!stripMountedRef.current) return;
      if (gestureActiveRef.current) {
        for (const clipId of servedClipIds) pendingThumbClipIdsRef.current.add(clipId);
      } else {
        setThumbTicks((prev) => bumpThumbTicks(prev, servedClipIds));
      }
    });
    // No cleanup discarding the batch (see stripMountedRef): a
    // superseded batch landing late only bumps its own clips,
    // which re-read the cache for their current sample times.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [samplesKey, gestureActive]);

  // Keep the playhead in view while the preview plays — never while
  // the user is scrubbing or dragging a trim handle. Subscribed to
  // the tick store directly: following the playhead must not
  // re-render the strip.
  useEffect(() => {
    if (!playbackStore) return;
    const follow = (playbackSeconds: number) => {
      if (!isPlaying || scrubbing || gestureActive) return;
      const x = playbackSeconds * pxPerSecond;
      const offset = scrollOffsetRef.current;
      const viewW = viewportWidthRef.current;
      if (viewW > 0 && (x < offset + 24 || x > offset + viewW - 70)) {
        scrollRef.current?.scrollTo({ x: Math.max(0, x - 56), animated: true });
      }
    };
    follow(playbackStore.get());
    return playbackStore.subscribe(() => follow(playbackStore.get()));
  }, [playbackStore, isPlaying, pxPerSecond, scrubbing, gestureActive]);

  // Ruler: tick every second; at the fixed 60 px/s scale a label
  // every 5s sits 300pt apart — never crowded. Memoized on the total
  // length: playback/scrub re-renders reuse the same tick elements
  // instead of rebuilding ~1.2 elements per second of cut per tick.
  const rulerTicks = useMemo(() => {
    const labelEvery = 5;
    const ticks = [];
    for (let sec = 0; sec <= Math.floor(total); sec++) {
      ticks.push(
        <View
          key={`tick-${sec}`}
          style={[styles.tick, { left: sec * pxPerSecond }, sec % labelEvery === 0 && styles.tickMajor]}
        />,
      );
      if (sec % labelEvery === 0) {
        ticks.push(
          <Text key={`label-${sec}`} style={[styles.rulerLabel, { left: sec * pxPerSecond + 3 }]}>
            {formatTime(sec)}
          </Text>,
        );
      }
    }
    return ticks;
  }, [total, pxPerSecond]);

  const handleScroll = useCallback((e: { nativeEvent: { contentOffset: { x: number } } }) => {
    scrollOffsetRef.current = e.nativeEvent.contentOffset.x;
  }, []);
  const handleLayout = useCallback((e: { nativeEvent: { layout: { width: number } } }) => {
    viewportWidthRef.current = e.nativeEvent.layout.width;
  }, []);

  if (clips.length === 0 || total <= 0) return null;

  return (
    <View>
      <View style={styles.headerRow}>
        <Text style={styles.title}>Your cut</Text>
        {playbackStore ? (
          <StripHeaderTime store={playbackStore} total={total} clipCount={clips.length} />
        ) : (
          <Text style={styles.total}>{`${clips.length} cuts · ${formatTime(total)}`}</Text>
        )}
      </View>
      <View style={styles.editor}>
        <ScrollView
          ref={scrollRef}
          horizontal
          showsHorizontalScrollIndicator={false}
          scrollEnabled={!gestureActive}
          scrollEventThrottle={100}
          onScroll={handleScroll}
          onLayout={handleLayout}>
          <View style={{ width: totalWidth }}>
            <RulerBand
              enabled={!!onScrub}
              emitScrub={emitScrub}
              hasScrub={hasScrub}
              onGestureActiveChange={handleGestureActiveChange}>
              {rulerTicks}
            </RulerBand>
            <View style={styles.stripRow}>
              {clips.map((clip, i) => (
                <ShuffleSettle key={clip.id} index={i} settleKey={settleKey}>
                  <ClipSegment
                    clipId={clip.id}
                    label={clip.label}
                    lengthSeconds={clip.lengthSeconds}
                    speed={clip.speed}
                    transitionKind={i > 0 ? clip.transitionIn?.kind : undefined}
                    transitionDurationSeconds={i > 0 ? clip.transitionIn?.durationSeconds : undefined}
                    sourceUri={clip.sourceUri}
                    sourceStartSeconds={clip.sourceStartSeconds}
                    index={i}
                    clipCount={clips.length}
                    selected={selectedClipId === clip.id}
                    showTrimHandles={!!onTrimDrag}
                    thumbTick={thumbTicks[clip.id] ?? 0}
                    onSelectClip={onSelectClip}
                    emitTrimDrag={emitTrimDrag}
                    getScale={getScale}
                    onGestureActiveChange={handleGestureActiveChange}
                  />
                </ShuffleSettle>
              ))}
            </View>
            {onSelectTransition || onTapTransition || onTransitionDrag
              ? (() => {
                  // Boundary geometry from the segments' own widths
                  // (min-width slivers included), so each marker sits
                  // exactly on the visual seam it belongs to.
                  let boundaryX = 0;
                  return clips.map((clip, i) => {
                    const marker =
                      i > 0 ? (
                        <TransitionMarker
                          key={`transition-${clip.id}`}
                          clipId={clip.id}
                          kind={clip.transitionIn?.kind ?? 'none'}
                          durationSeconds={clip.transitionIn?.durationSeconds ?? 0}
                          auto={clip.transitionIn?.auto}
                          boundaryX={boundaryX}
                          cutIndex={i}
                          selected={selectedTransitionClipId === clip.id}
                          emitSelect={emitSelectTransition}
                          emitTap={emitTapTransition}
                          emitDrag={emitTransitionDrag}
                          emitScrubSeconds={emitScrubSeconds}
                          getScale={getScale}
                          getState={getTransitionState}
                          onGestureActiveChange={handleGestureActiveChange}
                        />
                      ) : null;
                    boundaryX += Math.max(18, clip.lengthSeconds * pxPerSecond);
                    return marker;
                  });
                })()
              : null}
            {playbackStore ? <ActiveClipUnderline store={playbackStore} clips={clips} /> : null}
            {playbackStore ? <PlayheadLayer store={playbackStore} total={total} /> : null}
          </View>
        </ScrollView>
      </View>
      {onSelectClip && !compact ? (
        <Text style={styles.hint}>
          {onTrimDrag
            ? clips.some((c, i) => i > 0 && c.transitionIn)
              ? 'Tap a cut to select it · drag its ends to trim · tap a transition marker, drag its edges to resize, centre to scrub through it'
              : 'Tap a cut to select it · drag the ends of a selected cut to trim · drag the ruler to scrub'
            : 'Tap a cut to switch which take it uses'}
        </Text>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  title: { ...typeScale.headline, color: colors.label },
  total: { ...typeScale.footnote, color: colors.labelSecondary, fontVariant: ['tabular-nums'] },
  editor: {
    backgroundColor: colors.card,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.separator,
    overflow: 'hidden',
    paddingVertical: 6,
  },
  ruler: { height: RULER_HEIGHT, position: 'relative', marginBottom: 2 },
  tick: {
    position: 'absolute',
    bottom: 0,
    width: 1,
    height: 4,
    backgroundColor: colors.separator,
  },
  tickMajor: { height: 7, backgroundColor: colors.labelTertiary },
  rulerLabel: {
    position: 'absolute',
    top: 0,
    color: colors.labelTertiary,
    fontSize: 9,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  stripRow: { flexDirection: 'row', height: STRIP_HEIGHT },
  segment: {
    height: STRIP_HEIGHT,
    borderRadius: 4,
    overflow: 'hidden',
    position: 'relative',
  },
  segmentPress: { flex: 1 },
  // Inside the segment's width (not a margin) so cut boundaries stay
  // exactly on the ruler's time scale and the playhead lines up.
  segmentDivider: { borderLeftWidth: 2, borderLeftColor: colors.base },
  // Active-cut underline overlay: same box the segment's bottom
  // border occupied (ruler 22 + 2 gap, then the 58pt strip row).
  activeUnderline: {
    position: 'absolute',
    top: RULER_HEIGHT + 2,
    height: STRIP_HEIGHT,
    borderBottomWidth: 3,
    borderBottomColor: colors.accent,
  },
  segmentSelected: { borderWidth: 2, borderColor: colors.accent },
  trimHandle: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: HANDLE_WIDTH,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 2,
  },
  trimHandleStart: { left: 0 },
  trimHandleEnd: { right: 0 },
  trimGrip: {
    width: 6,
    height: STRIP_HEIGHT,
    borderRadius: 3,
    backgroundColor: colors.accent,
    borderWidth: 1,
    borderColor: 'rgba(0,0,0,0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  trimGripNotch: {
    width: 2,
    height: 16,
    borderRadius: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  filmstrip: { flexDirection: 'row', position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  labelChip: {
    position: 'absolute',
    left: 3,
    bottom: 3,
    backgroundColor: colors.material,
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  labelChipText: { color: colors.label, fontSize: 9, fontWeight: '700' },
  speedBadge: {
    position: 'absolute',
    top: 3,
    right: 3,
    backgroundColor: colors.accent,
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  speedBadgeText: { color: colors.onAccent, fontSize: 9, fontWeight: '800', fontVariant: ['tabular-nums'] },
  // Hit area is wider than the pill (edge resize zones); the pill
  // itself is exactly as wide as the transition is long. Centred
  // vertically on the strip, above the segments/trim grips, below
  // the playhead (render order).
  transitionMarkerHit: {
    position: 'absolute',
    top: RULER_HEIGHT + 2 + (STRIP_HEIGHT - MARKER_HEIGHT) / 2,
    height: MARKER_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 3,
  },
  transitionMarker: {
    height: MARKER_HEIGHT,
    borderRadius: MARKER_HEIGHT / 2,
    backgroundColor: colors.material,
    borderWidth: 1.5,
    borderColor: colors.accent,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  transitionMarkerSelected: { backgroundColor: colors.accent },
  transitionMarkerText: {
    color: colors.label,
    fontSize: 11,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  transitionMarkerTextSelected: {
    color: colors.onAccent,
    fontSize: 11,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  transitionGrip: {
    width: 3,
    height: 14,
    borderRadius: 1.5,
    backgroundColor: 'rgba(0,0,0,0.45)',
    marginHorizontal: 3,
  },
  playhead: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: 2,
    marginLeft: -1,
    backgroundColor: colors.label,
    shadowColor: '#000',
    shadowOpacity: 0.5,
    shadowRadius: 2,
  },
  playheadKnob: {
    position: 'absolute',
    top: -1,
    left: -4,
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: colors.label,
  },
  hint: { ...typeScale.caption, color: colors.labelSecondary, marginTop: spacing.sm },
});
