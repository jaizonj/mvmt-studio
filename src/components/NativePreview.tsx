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
  useEffect(() => {
    if (!isCompositorAvailable()) return;
    let alive = true;
    setFailed(false);
    buildingRef.current = true;
    onStatusRef.current?.('loading');
    void (async () => {
      try {
        const canvasScale = await previewCanvasScale();
        if (!alive) return;
        const id = await createPreview({
          ...previewRenderRequest(request, canvasScale),
          ...(compareRef.current ? { previewCompare: compareRef.current } : {}),
          ...(posterMorphRef.current
            ? { previewPosterMorph: posterMorphRef.current }
            : {}),
        });
        if (!alive) {
          void releasePreview(id).catch(() => undefined);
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
        onStatusRef.current?.('ready');
      } catch {
        if (alive) {
          buildingRef.current = false;
          // Keep the working frame if we have one; only a first
          // build failure replaces preview with the fallback.
          if (!previewIdRef.current) setFailed(true);
          onStatusRef.current?.('error');
        }
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey, qualityMode]);

  // Release on unmount only (rebuilds swap, above).
  useEffect(
    () => () => {
      const id = previewIdRef.current;
      previewIdRef.current = null;
      if (id) void releasePreview(id).catch(() => undefined);
    },
    [],
  );

  // Play/pause follows the prop — a control, not a rebuild.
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
            ? 'The composition could not be built from these takes. Try re-shuffling or removing a take.'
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
