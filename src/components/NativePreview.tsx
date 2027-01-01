import { requireNativeView } from 'expo';
import {
  forwardRef,
  memo,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { StyleSheet, Text, View, type ViewStyle } from 'react-native';

import {
  addPreviewProgressListener,
  addPreviewStatusListener,
  createPreview,
  isCompositorAvailable,
  releasePreview,
  seekPreview,
  setPreviewCompare,
  setPreviewPosterMorph,
  setPreviewPaused,
  type CompositeRequest,
  type PreviewComparePayload,
  type PreviewPosterMorphPayload,
  type PreviewStatus,
} from '../lib/compositor';
import {
  getPreviewQualityMode,
  previewCanvasScale,
  subscribePreviewQualityMode,
} from '../lib/previewQuality';
import { colors, radius, spacing } from '../theme';

/**
 * NativePreview — the ONLY preview player in the overhauled app.
 *
 * The composition is built ONCE natively (the same builder the exporter
 * uses) and played by a single AVPlayer: cut boundaries live inside the
 * composition, the song is one continuous track, and JavaScript never
 * polls, swaps players, or chases sync. Progress/status events are
 * informational — they drive the playhead and labels, never playback.
 *
 * Rebuilds happen only when `requestKey` changes (i.e. the edit itself
 * changed) — never for play/pause or position updates.
 */

export interface NativePreviewHandle {
  seek: (seconds: number) => void;
}

/**
 * Preview render config (2026-12-24, Jaizon: preview looked worse /
 * less smooth than the export).
 *
 * Root cause: the editor/record preview requests inherit the EDL's
 * 30fps grid (edlToCompositeRequest defaults frameRate to edl.fps),
 * while High/TikTok exports render the same composition at 60fps —
 * so 60fps-shot takes were sampled at half cadence in preview only.
 * The native builder renders exactly request.frameRate
 * (videoComposition.frameDuration = 1/frameRate); there is no 60fps
 * floor natively. Preview therefore floors its OWN request at 60fps
 * here, in the one preview-only component, instead of touching the
 * EDL grid or any call site: cut boundaries live on the 30-grid and
 * 30 divides 60, so every boundary lands exactly, clip start/duration
 * seconds are untouched, and sync/shuffle timing cannot move. The
 * composition, grade, framing and audio are identical — only the
 * sampling cadence rises to match the High/TikTok export. (Balanced/
 * Small exports stay 30fps files; their stage preview now plays
 * smoother than the file, never worse.)
 *
 * Canvas: there was NO preview downscale — the editor preview renders
 * at the full take canvas (up to 2160×3840 for 4K takes), which the
 * realtime player + custom grade/scene compositor must produce every
 * frame, while the on-screen preview frame is at most ~326pt wide
 * (≈978 physical px at 3x; export stage ≈1224px). Rendering 4K to
 * show ~1K only buys dropped frames. The preview canvas is therefore
 * capped to a 1080×1920 PIXEL BUDGET (still above the editor
 * preview's physical pixels) preserving aspect; canvases at or
 * below the budget pass through untouched, so 1080p projects
 * preview at full resolution exactly as before. The budget is
 * area + long-edge, not a portrait box: a 21:9 canvas previews
 * at 1918×822 (the largest exact-21:9 even pair inside the caps;
 * even-rounding 2520×1080 by the edge scale alone would give
 * 1920×822, 0.1% off-ratio), not squeezed into 1080×456. Export requests
 * never pass through here — renders keep their full canvas.
 */
const PREVIEW_MIN_FRAME_RATE = 60;
const PREVIEW_MAX_CANVAS_PIXELS = 1080 * 1920;
const PREVIEW_MAX_CANVAS_EDGE = 1920;

/**
 * Rebuild coalescing (2026-12-26 P0, leading edge 2026-12-28):
 * rapid edits (mask/transition/effect sliders) each changed
 * requestKey and fired a native createPreview immediately, so
 * several masked compositions built CONCURRENTLY — the crash/lag.
 * Rebuilds are serialized latest-only (see the build queue in
 * the component): a superseded pending build never starts, and
 * at most ONE createPreview is ever in flight.
 *
 * Timing is leading-edge + trailing coalesce: an edit arriving
 * after >500ms with no schedule/build activity builds
 * immediately (a discrete tap — look, transition, take swap —
 * no longer pays a flat 180ms before native work even starts;
 * on the 17 Pro Max that build is the responsiveness), while
 * edits inside that window (a slider burst) coalesce on the
 * 180ms trailing edge exactly as before, each overwriting the
 * pending job. The first build is exempt (nothing to coalesce,
 * no frame to keep), so opening the editor still shows a
 * preview immediately. No preroll/seek is added — position
 * restore after the swap is unchanged. Quality is untouched:
 * previewRenderRequest still floors at 60fps with the full
 * canvas budget above.
 */
export const PREVIEW_REBUILD_DEBOUNCE_MS = 180;
export const PREVIEW_LEADING_EDGE_IDLE_MS = 500;

interface PendingPreviewBuild {
  /** Monotonic schedule sequence; only the latest may apply. */
  seq: number;
  request: CompositeRequest;
  /** Earliest start (schedule time + debounce; first build: now). */
  readyAt: number;
}

export function previewRenderRequest(
  request: CompositeRequest,
  canvasScale = 1,
): CompositeRequest {
  const frameRate = Math.max(request.frameRate ?? 30, PREVIEW_MIN_FRAME_RATE);
  const width = request.canvasWidth ?? 1080;
  const height = request.canvasHeight ?? 1920;
  // Adaptive preview tier (src/lib/previewQuality.ts): the tier's
  // canvas scale shrinks the pixel budget + long-edge cap together
  // (0.75 balanced / 0.5 saver; 1 = full, the historical cap).
  // Applied only here, at preview build — exports never see it.
  const tierScale = Math.min(1, Math.max(0.25, canvasScale));
  const scale = Math.min(
    tierScale,
    Math.sqrt((PREVIEW_MAX_CANVAS_PIXELS * tierScale * tierScale) / Math.max(1, width * height)),
    (PREVIEW_MAX_CANVAS_EDGE * tierScale) / Math.max(width, height),
  );
  if (scale >= 1) return { ...request, frameRate };
  // Even dimensions: the native canvas feeds encoder-shaped buffers.
  const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
  const scaledWidth = even(width * scale);
  const scaledHeight = even(height * scale);
  // Exact-ratio snap: independent even-rounding drifts the ratio
  // (2520×1080 → 1920×822), so preview framing would differ from
  // the export's. The largest even pair with the canvas's exact
  // reduced ratio that fits the scaled box wins, provided it
  // keeps ≥90% of the scaled area (a near-prime canvas ratio
  // would otherwise collapse to a tiny pair — keep the rounded
  // size then; native repair tolerates ≤1% drift).
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const stepWidth = width / gcd(width, height);
  const stepHeight = height / gcd(width, height);
  // Both dims even: step count must clear each step's parity.
  const parity = stepWidth % 2 === 0 && stepHeight % 2 === 0 ? 1 : 2;
  const steps =
    Math.floor(Math.min(scaledWidth / stepWidth, scaledHeight / stepHeight) / parity) * parity;
  const exactWidth = stepWidth * steps;
  const exactHeight = stepHeight * steps;
  const exact =
    steps > 0 && exactWidth * exactHeight >= 0.9 * scaledWidth * scaledHeight;
  return {
    ...request,
    frameRate,
    canvasWidth: exact ? exactWidth : scaledWidth,
    canvasHeight: exact ? exactHeight : scaledHeight,
  };
}

interface NativePreviewProps {
  request: CompositeRequest;
  /** Change this string when the edit changes to rebuild the composition. */
  requestKey: string;
  paused: boolean;
  /** Scene-tab before/after compare (preview-only, src/lib/
   *  previewCompare.ts). Applied LIVE to the existing preview —
   *  never part of requestKey, so holds/chips/divider drags do not
   *  rebuild the composition or move the playhead. The current
   *  value also seeds a rebuild's createPreview payload, so an edit
   *  made mid-compare does not flash the composite. */
  compare?: PreviewComparePayload;
  /** Animate-switch morph state (Background panel). Same live
   *  discipline as compare: seeded into createPreview, then
   *  mutated on the existing preview via setPreviewPosterMorph
   *  at rAF rate — never part of requestKey, so morph frames
   *  never rebuild the composition. Null/absent = no morph. */
  posterMorph?: PreviewPosterMorphPayload | null;
  onProgress?: (positionSeconds: number, playing: boolean) => void;
  onStatus?: (status: PreviewStatus) => void;
  style?: ViewStyle;
}

type NativeViewComponent = React.ComponentType<{ previewId?: string; style?: ViewStyle }>;
let cachedNativeView: NativeViewComponent | null | undefined;
function nativeView(): NativeViewComponent | null {
  if (cachedNativeView !== undefined) return cachedNativeView;
  try {
    cachedNativeView = isCompositorAvailable()
      ? (requireNativeView('MvmtCompositor') as NativeViewComponent)
      : null;
  } catch {
    cachedNativeView = null;
  }
  return cachedNativeView;
}

/** Memoized: parents re-render on playback/elapsed ticks, but this
 *  wrapper's props (memoized request, requestKey string, paused,
 *  stable callbacks) only change when the composition itself does —
 *  so ticks no longer re-render the native view host. Internal
 *  previewId/failed state still updates normally. */
export const NativePreview = memo(
  forwardRef<NativePreviewHandle, NativePreviewProps>(function NativePreview(
  { request, requestKey, paused, compare, posterMorph, onProgress, onStatus, style },
  ref,
) {
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  /** Native createPreview failure reason, shown in the fallback
   *  instead of being discarded — "could not be built" alone gave
   *  nothing to act on when a build broke on device. */
  const [failureReason, setFailureReason] = useState<string | null>(null);
  const previewIdRef = useRef<string | null>(null);
  const onProgressRef = useRef(onProgress);
  const onStatusRef = useRef(onStatus);
  const compareRef = useRef(compare);
  const posterMorphRef = useRef(posterMorph);
  // Preview quality mode: a flip rebuilds at the new canvas scale
  // (native pass-shedding applies live regardless). Position is
  // restored after the rebuild so the flip does not restart the
  // song under the user.
  const qualityMode = useSyncExternalStore(
    subscribePreviewQualityMode,
    getPreviewQualityMode,
    getPreviewQualityMode,
  );
  const lastPositionRef = useRef(0);
  const builtOnceRef = useRef(false);
  const buildingRef = useRef(false);
  // Serialized latest-only build queue (P0 above). All queue state
  // lives in refs: scheduling a build must not re-render, and the
  // timer/in-flight callbacks below close over stable refs only.
  const mountedRef = useRef(true);
  const buildSeqRef = useRef(0);
  const pendingBuildRef = useRef<PendingPreviewBuild | null>(null);
  const buildInFlightRef = useRef(false);
  // Last schedule/build-settle time, for the leading edge: an
  // edit after >PREVIEW_LEADING_EDGE_IDLE_MS of quiet builds
  // immediately; anything sooner is a burst and coalesces.
  const lastBuildActivityAtRef = useRef(0);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    onProgressRef.current = onProgress;
    onStatusRef.current = onStatus;
    compareRef.current = compare;
    posterMorphRef.current = posterMorph;
  }, [onProgress, onStatus, compare, posterMorph]);

  // Build (or rebuild, when the edit changed) the native composition.
  // 2026-12-25: any edit (transition/mask/effect/look) changes
  // requestKey -> emit 'loading' immediately, keep the previous
  // frame visible while the new composition builds async, then
  // swap in and emit 'ready'. Stale preview is never presented as
  // current: the editor shows an Updating indicator until ready.
  //
  // 2026-12-26 P0: that fired one createPreview per edit, so a
  // slider drag built masked compositions concurrently (crash/lag;
  // the old alive-flag only discarded results AFTER they finished).
  // Builds are now a serialized latest-only queue:
  //  - Leading edge when idle >500ms, else 180ms trailing
  //    coalesce: a burst coalesces into one build, and each
  //    new edit overwrites the pending job, so a superseded build
  //    is cancelled before it ever reaches native code.
  //  - At most one createPreview in flight: an edit made during a
  //    build waits as the single pending job (its debounce runs
  //    concurrently, so a long build adds no extra delay).
  //  - Stale in-flight builds cannot be aborted natively (no cancel
  //    API), so on completion a superseded result is released
  //    immediately — never swapped in, never emits ready/error,
  //    never clears the loading state the newer build still owns.
  //  - 'loading' is emitted on the idle->building transition at
  //    schedule time (before the debounce) and held until the
  //    LATEST build settles, so the Updating indicator never
  //    flickers or clears mid-burst.
  const clearDebounceTimer = () => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  };

  const startPendingBuild = async (): Promise<void> => {
    if (!mountedRef.current || buildInFlightRef.current) return;
    const job = pendingBuildRef.current;
    if (!job) return;
    pendingBuildRef.current = null;
    buildInFlightRef.current = true;
    const isStale = () => !mountedRef.current || job.seq !== buildSeqRef.current;
    try {
      const canvasScale = await previewCanvasScale();
      // Superseded while resolving the tier: skip the native build
      // entirely instead of building a composition nobody wants.
      if (isStale()) return;
      // Keep the old preview until the new one is ready, paused
      // or playing: the paused path used to release
      // first (black frame under the Updating indicator, native
      // view torn down and recreated, an awaited release before
      // createPreview could even start). Keeping it is the same
      // bound the playing path already ran under — the serialized
      // latest-only queue means at most old + one building ever
      // coexist, never a pile-up — and a paused old preview is
      // not decoding motion, so coexistence costs less than the
      // playing case, not more. Everything that targets the
      // visible preview re-applies on swap by previewId effect
      // (paused state, compare, morph, position seek below), and
      // a failed build now keeps the working frame while paused
      // exactly as it already did while playing, instead of
      // dropping to the fallback. The old id is released after
      // the swap below.
      const id = await createPreview({
        ...previewRenderRequest(job.request, canvasScale),
        ...(compareRef.current ? { previewCompare: compareRef.current } : {}),
        ...(posterMorphRef.current
          ? { previewPosterMorph: posterMorphRef.current }
          : {}),
      });
      if (isStale()) {
        // Cancelled in effect: free it, keep loading for the newer
        // pending build (kicked in finally), touch nothing visible.
        await releasePreview(id).catch(() => undefined);
        return;
      }
      const previousId = previewIdRef.current;
      previewIdRef.current = id;
      setPreviewId(id);
      if (previousId && previousId !== id) {
        void releasePreview(previousId).catch(() => undefined);
      }
      if (builtOnceRef.current && lastPositionRef.current > 0) {
        void seekPreview(id, lastPositionRef.current).catch(() => undefined);
      }
      builtOnceRef.current = true;
      buildingRef.current = false;
      setFailureReason(null);
      onStatusRef.current?.('ready');
    } catch (error) {
      // Never discard the native reason: log it always (a stale
      // build's failure still explains a pattern in device logs),
      // surface it in the fallback when this build owns the verdict.
      const reason =
        error instanceof Error ? error.message : String(error ?? 'unknown error');
      console.warn(
        `[NativePreview] createPreview failed${isStale() ? ' (superseded build)' : ''}:`,
        reason,
      );
      // A stale build's failure is not the user's error: the newer
      // pending build still owns the loading state and the verdict.
      if (!isStale()) {
        buildingRef.current = false;
        setFailureReason(reason);
        // Keep the working frame if we have one; only a build with
        // no surviving preview (first build) replaces preview
        // with the fallback.
        if (!previewIdRef.current) setFailed(true);
        onStatusRef.current?.('error');
      }
    } finally {
      buildInFlightRef.current = false;
      // Settle counts as activity: an edit landing right after a
      // build is part of the same burst (trailing coalesce), not
      // a fresh leading edge.
      lastBuildActivityAtRef.current = Date.now();
      // Latest-only pending, debounce already accounted: start it
      // now if its window elapsed during this build, else arm the
      // timer for the remainder.
      // Assertion widens past TS narrowing the ref to null from
      // the assignment at the top of this function — scheduling
      // (another closure) may have set a pending job since.
      const pending = pendingBuildRef.current as PendingPreviewBuild | null;
      if (mountedRef.current && pending) {
        const delay = Math.max(0, pending.readyAt - Date.now());
        clearDebounceTimer();
        debounceTimerRef.current = setTimeout(() => {
          debounceTimerRef.current = null;
          void startPendingBuild();
        }, delay);
      }
    }
  };

  useEffect(() => {
    if (!isCompositorAvailable()) return;
    mountedRef.current = true;
    const seq = ++buildSeqRef.current;
    setFailed(false);
    setFailureReason(null);
    if (!buildingRef.current) {
      buildingRef.current = true;
      onStatusRef.current?.('loading');
    }
    // First build (or retry after a failed first build) starts
    // immediately, as does any edit after >500ms idle (leading
    // edge); edits inside a burst coalesce on the 180ms
    // trailing edge. Overwriting the pending job is the
    // cancellation of the superseded edit. A leading-edge job
    // scheduled during a long in-flight build is ready at once,
    // so it starts the moment serialization frees up — the
    // trailing window runs concurrently with the build, never
    // stacked after it.
    const isFirstBuild =
      !builtOnceRef.current &&
      !buildInFlightRef.current &&
      !pendingBuildRef.current &&
      !previewIdRef.current;
    const now = Date.now();
    const leadingEdge =
      isFirstBuild || now - lastBuildActivityAtRef.current > PREVIEW_LEADING_EDGE_IDLE_MS;
    lastBuildActivityAtRef.current = now;
    const delayMs = leadingEdge ? 0 : PREVIEW_REBUILD_DEBOUNCE_MS;
    pendingBuildRef.current = {
      seq,
      request,
      readyAt: now + delayMs,
    };
    clearDebounceTimer();
    if (!buildInFlightRef.current) {
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        void startPendingBuild();
      }, delayMs);
    }
    // No cleanup: the queue refs own the lifecycle. A requestKey
    // change supersedes via the next schedule above; unmount
    // teardown is the effect below. (Cancelling here would kill
    // the pending job the next effect is about to replace anyway,
    // and must never cancel the in-flight build's bookkeeping.)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey, qualityMode]);

  // Release on unmount only (rebuilds swap, above). Also cancels
  // the pending job/timer and invalidates any in-flight build,
  // whose completion then releases its own id (isStale path) —
  // serialization holds even across a StrictMode remount, where
  // the build effect above re-schedules as the new latest job.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      buildSeqRef.current += 1;
      pendingBuildRef.current = null;
      buildingRef.current = false;
      clearDebounceTimer();
      const id = previewIdRef.current;
      previewIdRef.current = null;
      if (id) void releasePreview(id).catch(() => undefined);
    };
  }, []);

  // Play/pause follows the prop — a control, not a rebuild. Keyed
  // by previewId too, so a rebuild swap re-applies the current
  // paused state to the new preview (the old one kept the old
  // state until release, paused or playing alike).
  useEffect(() => {
    if (previewId) void setPreviewPaused(previewId, paused).catch(() => undefined);
  }, [previewId, paused]);

  // Compare follows the prop the same way: a live native state
  // flip on the existing preview (next frame reflects it), deduped
  // by value so a fresh-but-equal object never re-sends.
  const lastCompareSentRef = useRef<string | null>(null);
  useEffect(() => {
    if (!previewId || !compare) return;
    const key = `${previewId}|${compare.mode}|${compare.splitX}`;
    if (lastCompareSentRef.current === key) return;
    lastCompareSentRef.current = key;
    void setPreviewCompare(previewId, compare).catch(() => undefined);
  }, [previewId, compare]);

  // Morph amount follows the prop live on the existing preview
  // (next frame reflects it), deduped by value. Amount updates
  // arrive at rAF rate during the switch morph; each is one
  // bridge call mutating native state, not a rebuild.
  const lastMorphSentRef = useRef<string | null>(null);
  useEffect(() => {
    if (!previewId) return;
    const key = `${previewId}|${posterMorph ? `${posterMorph.amount}|${posterMorph.takeIds.join(',')}` : 'off'}`;
    if (lastMorphSentRef.current === key) return;
    lastMorphSentRef.current = key;
    void setPreviewPosterMorph(previewId, posterMorph ?? null).catch(() => undefined);
  }, [previewId, posterMorph]);

  // Informational events, filtered to this preview.
  useEffect(() => {
    if (!previewId) return;
    const progressSub = addPreviewProgressListener((event) => {
      if (event.previewId === previewId) {
        lastPositionRef.current = event.positionSeconds;
        onProgressRef.current?.(event.positionSeconds, event.playing);
      }
    });
    const statusSub = addPreviewStatusListener((event) => {
      // While rebuilding, the outgoing preview's status events
      // must not clear the Updating overlay (stale as current).
      if (event.previewId === previewId && !buildingRef.current)
        onStatusRef.current?.(event.status);
    });
    return () => {
      progressSub.remove();
      statusSub.remove();
    };
  }, [previewId]);

  useImperativeHandle(ref, () => ({
    seek: (seconds: number) => {
      lastPositionRef.current = seconds;
      const id = previewIdRef.current;
      if (id) void seekPreview(id, seconds).catch(() => undefined);
    },
  }));

  const NativeView = nativeView();
  if (!NativeView || failed) {
    return (
      <View style={[styles.fallback, style]}>
        <Text style={styles.fallbackTitle}>{failed ? 'Preview unavailable' : 'Native engine not in this build'}</Text>
        <Text style={styles.fallbackBody}>
          {failed
            ? `The composition could not be built from these takes. Try re-shuffling or removing a take.${failureReason ? `\n\n${failureReason}` : ''}`
            : 'Composition preview needs the native engine (sideload/dev build) — it cannot run in Expo Go.'}
        </Text>
      </View>
    );
  }

  return (
    <View style={[styles.wrap, style]}>
      {previewId ? <NativeView previewId={previewId} style={StyleSheet.absoluteFill} /> : null}
    </View>
  );
  }),
);

const styles = StyleSheet.create({
  wrap: { backgroundColor: '#000', borderRadius: radius.lg, overflow: 'hidden' },
  fallback: {
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    padding: spacing.xl,
  },
  fallbackTitle: { color: colors.label, fontSize: 16, fontWeight: '700', textAlign: 'center' },
  fallbackBody: { color: colors.labelSecondary, fontSize: 13, lineHeight: 18, textAlign: 'center' },
});
