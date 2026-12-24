/**
 * Matte (person-mask) cache — pure logic + the JS single source
 * of truth for the recipe. Audit: docs/audits/ai-isolation-matte-cache.md.
 *
 * The native engine (modules/mvmt-compositor/ios/PersonMaskEngine.swift)
 * cannot import TS, so its constants MIRROR PERSON_MASK_RECIPE and
 * tests/matte-cache.test.cjs parses both sides and fails on drift.
 * Every other JS site (personMasks defaults, bridge defaults, export
 * gate) reads from here — no second literal 15/'auto'/600MB.
 *
 * What is BAKED into the cache (changing it must change the key):
 * segmentation quality + sample fps, stored mask size, stabilization
 * (EMA alphas, cut-reset threshold, dropout repair), optical-flow
 * warp (signs), encode bitrate factor. PersonMaskEngine folds all of
 * those constants into Recipe.keyPart, so editing a constant
 * auto-invalidates; recipeVersion is the manual bump for shape
 * changes with no constant (algorithm structure, Vision revision).
 *
 * What is NOT baked (no invalidation needed): MaskEdgeRefiner /
 * PosterStencil edge work (choke, feather, despill, light wrap,
 * guided snap) runs at composite time on the cached matte, in
 * preview and export alike. A future chroma-key matte is the same:
 * a deterministic per-frame kernel of (frame, key colour, params)
 * with no temporal state — cache nothing, key nothing.
 */

export const PERSON_MASK_RECIPE = {
  /** Manual bump for baked-shape changes with no constant to fold. */
  version: 5,
  /** Segmentation sample rate; baked mask rate is 2x (flow midpoints). */
  fps: 15,
  /** 'auto' = HQ AI-isolation ladder (instance union iOS 17+,
   *  semantic .accurate below; docs/audits/ai-isolation-
   *  segmentation.md). Sparse mode override: maskEdge.ts
   *  resolvePersonMaskQuality ('hq'/'live' pin semantic tiers). */
  quality: 'auto',
  /** Stored mask short edge (540x960 for a 9:16 take). */
  maskShortEdge: 540,
  maskLongEdge: 960,
  maskLongEdgeCap: 1280,
  /** LRU ceiling for the whole on-disk cache. */
  cacheCeilingBytes: 600_000_000,
  /** HEVC mask-video bitrate: clamp(w*h*bakedFps*factor, min, max). */
  bitrateFactor: 0.11,
  bitrateMin: 600_000,
  bitrateMax: 4_000_000,
} as const;

export type MattePriority = 'high' | 'normal';

/**
 * Mask time is a function of take-local source time only:
 * sourceStart + (compositionTime - clipTimelineStart) * speed —
 * the same expression that picks the video frame. Trim, speed,
 * shuffle and repeat therefore never invalidate the cache: they
 * only change which source times get read.
 */
export function matteSourceTime(args: {
  clipStartSeconds: number;
  compositionTimeSeconds: number;
  clipTimelineStartSeconds: number;
  speed: number;
}): number {
  return (
    args.clipStartSeconds +
    (args.compositionTimeSeconds - args.clipTimelineStartSeconds) * args.speed
  );
}

/** Stored mask dimensions for a raw source size (mirror of compute()). */
export function matteStoredSize(
  naturalWidth: number,
  naturalHeight: number,
): { width: number; height: number } {
  const { maskShortEdge, maskLongEdge, maskLongEdgeCap } = PERSON_MASK_RECIPE;
  let scale = Math.max(
    maskShortEdge / Math.min(naturalWidth, naturalHeight),
    maskLongEdge / Math.max(naturalWidth, naturalHeight),
  );
  if (Math.max(naturalWidth, naturalHeight) * scale > maskLongEdgeCap) {
    scale = maskLongEdgeCap / Math.max(naturalWidth, naturalHeight);
  }
  const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
  return { width: even(naturalWidth * scale), height: even(naturalHeight * scale) };
}

/** Target HEVC bitrate (bits/s) for a stored mask size + baked rate. */
export function matteBitrate(width: number, height: number, bakedFps: number): number {
  const { bitrateFactor, bitrateMin, bitrateMax } = PERSON_MASK_RECIPE;
  return Math.trunc(
    Math.min(bitrateMax, Math.max(bitrateMin, width * height * bakedFps * bitrateFactor)),
  );
}

/** On-disk cache cost of one minute of take at the default recipe. */
export function matteBytesPerMinute(naturalWidth: number, naturalHeight: number): number {
  const { width, height } = matteStoredSize(naturalWidth, naturalHeight);
  const bakedFps = Math.min(60, PERSON_MASK_RECIPE.fps * 2);
  return (matteBitrate(width, height, bakedFps) / 8) * 60;
}

/**
 * Peak temp bytes during precompute (deleted after): two Int8 flow
 * records per sample pair at half mask res, uncompressed. This dwarfs
 * the finished cache — a 60s 9:16 take peaks ~470MB of flow temps.
 */
export function matteTempFlowBytes(
  naturalWidth: number,
  naturalHeight: number,
  durationSeconds: number,
): number {
  const { width, height } = matteStoredSize(naturalWidth, naturalHeight);
  const recordBytes = Math.max(2, Math.floor(width / 2)) * Math.max(2, Math.floor(height / 2)) * 2;
  const samples = Math.max(1, Math.round(durationSeconds * PERSON_MASK_RECIPE.fps));
  return recordBytes * 2 * Math.max(0, samples - 1);
}

export interface MatteCacheEntry {
  name: string;
  bytes: number;
  /** Last-used stamp (index.json mtime), ms epoch. */
  modifiedMs: number;
  /** readIndex passed (current recipe, consistent manifest). */
  valid: boolean;
}

/**
 * Eviction plan (mirror of PersonMaskEngine.pruneCache): invalid /
 * stale-recipe entries first regardless of ceiling, then oldest
 * valid until under the ceiling. Protected names (in-flight,
 * export-pinned, live-provider) are never evicted, even if that
 * leaves the cache over ceiling — a soft ceiling beats a matte
 * vanishing mid-export.
 */
export function planMatteEviction(
  entries: readonly MatteCacheEntry[],
  maxBytes: number,
  protectedNames: ReadonlySet<string>,
): string[] {
  let total = entries.reduce((sum, e) => sum + e.bytes, 0);
  const ordered = [...entries].sort((a, b) =>
    a.valid !== b.valid ? (a.valid ? 1 : -1) : a.modifiedMs - b.modifiedMs,
  );
  const evict: string[] = [];
  for (const entry of ordered) {
    if (entry.valid && total <= maxBytes) break;
    if (protectedNames.has(entry.name)) continue;
    evict.push(entry.name);
    total -= entry.bytes;
  }
  return evict;
}

export interface MatteIndexLike {
  version?: unknown;
  width?: unknown;
  height?: unknown;
  bakedFps?: unknown;
  sampleCount?: unknown;
  frameCount?: unknown;
  durationSeconds?: unknown;
}

/**
 * Manifest consistency (mirror of PersonMaskEngine.readIndex): a
 * truncated/corrupt cache must read as missing so prepare recomputes
 * instead of reporting ready forever. maskBytes is the mask.mov size.
 */
export function isValidMatteIndex(index: MatteIndexLike, maskBytes: number): boolean {
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
  const bakedFps = num(index.bakedFps);
  const duration = num(index.durationSeconds);
  const frameCount = num(index.frameCount);
  if (index.version !== PERSON_MASK_RECIPE.version) return false;
  if (!(num(index.width) > 0) || !(num(index.height) > 0)) return false;
  if (!(bakedFps > 0) || !(duration > 0) || !(num(index.sampleCount) > 0)) return false;
  if (!(frameCount > 0)) return false;
  // Baked frames span the take: frameCount ~= duration * bakedFps
  // (tail padding / the missing final midpoint allow one second).
  if (Math.abs(frameCount - duration * bakedFps) > bakedFps) return false;
  // A real HEVC mask video is never a stub file.
  if (!(maskBytes >= 1024)) return false;
  return true;
}

export interface MatteQueueItem<T> {
  value: T;
  priority: MattePriority;
  seq: number;
}

/**
 * Precompute queue order: high priority (visible take, export gate)
 * before normal, FIFO within a tier. The RUNNING job is never
 * preempted — Vision/flow mid-take cancellation wastes more than it
 * saves — priority only reorders what is still queued.
 */
export function orderMatteQueue<T>(items: readonly MatteQueueItem<T>[]): T[] {
  return [...items]
    .sort((a, b) =>
      a.priority !== b.priority
        ? a.priority === 'high'
          ? -1
          : 1
        : a.seq - b.seq,
    )
    .map((item) => item.value);
}
