/**
 * Pre-render staged cache — feasibility logic (docs/HQ-EXPORT.md).
 *
 * HQ/Max render a CLEAN stage file first (no grade, no lyrics, no
 * watermark — those burn in pass 2), then delete it. That stage is
 * exactly the expensive part, and it does not depend on the things
 * a creator tweaks between exports (look, lyric style, watermark,
 * target size). Caching it keyed by everything it DOES depend on
 * would turn a re-export after a grade/lyric tweak into pass 2
 * only.
 *
 * This module is the pure, tested half: the cache key, the size
 * estimate and the eviction policy. The native half (keeping the
 * stage file instead of deleting it, validating source-file
 * fingerprints, LRU on disk) is Designed in docs/HQ-EXPORT.md, not
 * built — Swift cannot compile in this environment, and a stale
 * stage served silently would be worse than no cache.
 */

/** Bump when stage rendering changes shape with no key-visible field. */
export const STAGE_CACHE_VERSION = 1;

export const STAGE_CACHE_POLICY = {
  /** Whole-cache LRU ceiling. A 30s Max stage is ~0.2–0.5 GB (below). */
  ceilingBytes: 1_200_000_000,
  /** Keep at most this many stages (current project + one other). */
  maxEntries: 2,
  /**
   * Stage encodes with AVAssetExportPresetHighestQuality, whose
   * bitrate Apple does not publish. Estimate as a RANGE in bits
   * per pixel-frame at the stage canvas; never quote one number.
   */
  stageBitsPerPixelFrameLow: 0.35,
  stageBitsPerPixelFrameHigh: 0.8,
} as const;

/**
 * Request fields the clean stage does NOT depend on, because HQ/Max
 * apply them in pass 2 (grade incl. per-clip looks travels as
 * pendingGradeSpans; lyrics/watermark ride the pass-2 animation
 * tool; bitrate/target/codec are pass-2 encode choices). Changing
 * only these must hit the cache. Everything else — clips, trims,
 * transitions, backgrounds + mask recipe, keyframes, audio, stage
 * canvas, frame rate — is baked into the stage and stays in the key.
 */
export const STAGE_CACHE_EXCLUDED_FIELDS: readonly string[] = [
  'exportId',
  'exportTier', // tier reaches the stage only via canvas + mask recipe, both keyed
  'exportSupersample', // already folded into the stage canvas by the caller
  'exportVideoBitrate',
  'exportTargetSizeMB',
  'exportCodec',
  'look',
  'lyrics',
  'watermarkEnabled',
  'watermarkImageUri',
];

/** Per-clip fields deferred to pass 2 with the project grade. */
const CLIP_EXCLUDED_FIELDS: readonly string[] = ['look', 'lookIsOverride'];

/** Deterministic JSON: sorted keys, undefined dropped, -0 → 0. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(typeof value === 'number' && Object.is(value, -0) ? 0 : value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry ?? null)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const parts = Object.keys(record)
    .sort()
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`);
  return `{${parts.join(',')}}`;
}

function fnv1a32(text: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Cache key for a stage request. The caller passes the request with
 * the STAGE canvas already applied (Max: delivery × 1.25) and the
 * tier mask recipe stamped on background clips, so HQ and Max
 * stages never collide and a mask-recipe change misses.
 *
 * NOTE: source URIs are keyed as strings. A take file replaced in
 * place at the same URI would false-hit; the native half must fold
 * a size+mtime fingerprint per source into validation (Designed).
 */
export function stageCacheKey(stageRequest: Record<string, unknown>): string {
  const pruned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(stageRequest)) {
    if (STAGE_CACHE_EXCLUDED_FIELDS.includes(key) || value === undefined) continue;
    if (key === 'clips' && Array.isArray(value)) {
      pruned[key] = value.map((clip) => {
        if (clip === null || typeof clip !== 'object') return clip;
        const copy: Record<string, unknown> = { ...(clip as Record<string, unknown>) };
        for (const field of CLIP_EXCLUDED_FIELDS) delete copy[field];
        return copy;
      });
    } else {
      pruned[key] = value;
    }
  }
  const canonical = stableStringify({ v: STAGE_CACHE_VERSION, request: pruned });
  const hi = fnv1a32(canonical, 0x811c9dc5).toString(16).padStart(8, '0');
  const lo = fnv1a32(canonical, 0x9e3779b1).toString(16).padStart(8, '0');
  return `stage-v${STAGE_CACHE_VERSION}-${hi}${lo}`;
}

/** Honest size range for a stage file (HighestQuality rate unpublished). */
export function estimateStageBytes(args: {
  stageCanvas: { width: number; height: number };
  frameRate: number;
  durationSeconds: number;
}): { lowBytes: number; highBytes: number } {
  const pixels = Math.max(0, args.stageCanvas.width) * Math.max(0, args.stageCanvas.height);
  const frames = Math.max(0, args.frameRate) * Math.max(0, args.durationSeconds);
  const bits = (bppf: number) => (pixels * frames * bppf) / 8;
  return {
    lowBytes: Math.round(bits(STAGE_CACHE_POLICY.stageBitsPerPixelFrameLow)),
    highBytes: Math.round(bits(STAGE_CACHE_POLICY.stageBitsPerPixelFrameHigh)),
  };
}

export interface StageCacheFeasibility {
  feasible: boolean;
  lowBytes: number;
  highBytes: number;
  /** Plain-language reason, safe to show/log verbatim. */
  reason: string;
}

/**
 * Feasibility verdict for caching one stage. Uses the HIGH estimate
 * against free space (never promise a cache that may not fit) and
 * the policy ceiling (a stage that alone busts the ceiling is not
 * cached — it would evict everything and still not fit policy).
 */
export function stageCacheFeasibility(args: {
  stageCanvas: { width: number; height: number };
  frameRate: number;
  durationSeconds: number;
  freeBytes: number | null;
}): StageCacheFeasibility {
  const { lowBytes, highBytes } = estimateStageBytes(args);
  if (args.durationSeconds <= 0 || args.frameRate <= 0) {
    return { feasible: false, lowBytes, highBytes, reason: 'No duration to stage.' };
  }
  if (highBytes > STAGE_CACHE_POLICY.ceilingBytes) {
    return {
      feasible: false,
      lowBytes,
      highBytes,
      reason: 'Stage alone exceeds the cache ceiling; render without caching.',
    };
  }
  if (args.freeBytes !== null && highBytes > args.freeBytes / 2) {
    return {
      feasible: false,
      lowBytes,
      highBytes,
      reason: 'Not enough free space to hold the stage beside the export.',
    };
  }
  return {
    feasible: true,
    lowBytes,
    highBytes,
    reason: 'Stage fits the cache policy; a grade/lyric-only re-export can skip pass 1.',
  };
}

export interface StageCacheEntry {
  key: string;
  bytes: number;
  lastUsedAtMs: number;
}

/**
 * LRU eviction plan: keys to delete so the cache fits the ceiling
 * and entry cap. The just-written entry (`keepKey`) is never
 * evicted by its own insert. Pure mirror for the native pruner.
 */
export function stageCacheEvictions(
  entries: readonly StageCacheEntry[],
  keepKey: string,
): string[] {
  const sorted = [...entries].sort((a, b) => a.lastUsedAtMs - b.lastUsedAtMs);
  let total = sorted.reduce((sum, entry) => sum + Math.max(0, entry.bytes), 0);
  let count = sorted.length;
  const evict: string[] = [];
  for (const entry of sorted) {
    if (total <= STAGE_CACHE_POLICY.ceilingBytes && count <= STAGE_CACHE_POLICY.maxEntries) {
      break;
    }
    if (entry.key === keepKey) continue;
    evict.push(entry.key);
    total -= Math.max(0, entry.bytes);
    count -= 1;
  }
  return evict;
}
