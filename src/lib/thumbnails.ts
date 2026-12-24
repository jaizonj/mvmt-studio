import { createVideoPlayer, type VideoPlayer, type VideoThumbnail } from 'expo-video';

/**
 * Filmstrip thumbnails for the timeline editor (CapCut-style strips).
 *
 * Uses expo-video's built-in `generateThumbnailsAsync` on a throwaway
 * player per source video — no extra native dependency. Results are
 * cached module-wide keyed by (uri, time) so re-renders and re-shuffles
 * don't regenerate frames; a cached `null` means "generation failed /
 * no frame there" and the strip falls back to its colour placeholder.
 *
 * Players are kept alive in a small LRU (takes are few) and released
 * when evicted — createVideoPlayer instances are NOT auto-disposed.
 *
 * The frame cache is LRU-bounded too: every shuffle/zoom samples new
 * times, so an unbounded map of native bitmaps grows for the whole
 * session (and holds frames for deleted takes/projects). Reads refresh
 * recency, so frames on screen are the last to be evicted; an evicted
 * frame simply regenerates on its next request. Cached `null`s evict
 * the same way, so a transient generation failure is not permanent.
 */

const cache = new Map<string, VideoThumbnail | null>();
const inflight = new Map<string, Promise<void>>();
const players = new Map<string, VideoPlayer>();
const MAX_PLAYERS = 6;
/** ~192px frames: 240 entries is a generous strip + rails + cards. */
const MAX_CACHED_FRAMES = 240;

export function thumbnailKey(uri: string, timeSeconds: number): string {
  return `${uri}|${timeSeconds.toFixed(2)}`;
}

/** undefined = not requested yet, null = unavailable, otherwise the frame. */
export function getCachedThumbnail(uri: string, timeSeconds: number): VideoThumbnail | null | undefined {
  const key = thumbnailKey(uri, timeSeconds);
  if (!cache.has(key)) return undefined;
  const value = cache.get(key) ?? null;
  // Refresh LRU order (Map mutation only — no React state involved).
  cache.delete(key);
  cache.set(key, value);
  return value;
}

function setCachedThumbnail(uri: string, timeSeconds: number, value: VideoThumbnail | null): void {
  const key = thumbnailKey(uri, timeSeconds);
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > MAX_CACHED_FRAMES) {
    const oldest = cache.keys().next().value as string;
    cache.delete(oldest);
  }
}

/**
 * Drop every cached frame (and the pooled player) for one source —
 * called when a take/project is deleted so its bitmaps and decoder
 * are freed immediately instead of lingering in the LRU.
 */
export function evictThumbnailsForUri(uri: string): void {
  const prefix = `${uri}|`;
  for (const key of [...cache.keys()]) {
    if (key.startsWith(prefix)) cache.delete(key);
  }
  const player = players.get(uri);
  if (player) {
    players.delete(uri);
    try {
      player.release();
    } catch {
      /* already released */
    }
  }
}

function waitForReady(player: VideoPlayer, timeoutMs = 6000): Promise<boolean> {
  if (player.status === 'readyToPlay') return Promise.resolve(true);
  return new Promise((resolve) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (player.status === 'readyToPlay') {
        clearInterval(timer);
        resolve(true);
      } else if (player.status === 'error' || Date.now() - started > timeoutMs) {
        clearInterval(timer);
        resolve(false);
      }
    }, 100);
  });
}

async function playerFor(uri: string): Promise<VideoPlayer | null> {
  const existing = players.get(uri);
  if (existing && existing.status !== 'error') {
    // Refresh LRU order. A still-loading player is awaited again —
    // returning it unready made generateThumbnailsAsync throw and
    // poisoned those times as permanent nulls.
    players.delete(uri);
    players.set(uri, existing);
    const ready = await waitForReady(existing);
    return ready ? existing : null;
  }
  if (existing) {
    // Errored players never recover; release and recreate once.
    players.delete(uri);
    try {
      existing.release();
    } catch {
      /* already released */
    }
  }
  let player: VideoPlayer;
  try {
    player = createVideoPlayer(uri);
  } catch {
    return null;
  }
  player.muted = true;
  players.set(uri, player);
  if (players.size > MAX_PLAYERS) {
    const oldestUri = players.keys().next().value as string;
    const oldest = players.get(oldestUri);
    players.delete(oldestUri);
    try {
      oldest?.release();
    } catch {
      /* already released */
    }
  }
  const ready = await waitForReady(player);
  return ready ? player : null;
}

/**
 * Generate (and cache) thumbnails for `timesSeconds` in `uri`. Safe to
 * call repeatedly — cached and in-flight requests are skipped. Never
 * throws; failures cache as null so the UI can fall back gracefully.
 */
export async function loadThumbnails(uri: string, timesSeconds: number[]): Promise<void> {
  const wanted = [...new Set(timesSeconds)].filter((t) => getCachedThumbnail(uri, t) === undefined);
  if (wanted.length === 0) return;
  const flightKey = `${uri}|${wanted.map((t) => t.toFixed(2)).join(',')}`;
  const existing = inflight.get(flightKey);
  if (existing) return existing;

  const job = (async () => {
    try {
      const player = await playerFor(uri);
      if (!player) {
        wanted.forEach((t) => setCachedThumbnail(uri, t, null));
        return;
      }
      const thumbs = await player.generateThumbnailsAsync(wanted, { maxWidth: 192, maxHeight: 192 });
      for (const t of wanted) {
        // Match each requested time to the closest returned frame.
        let best: VideoThumbnail | null = null;
        let bestDelta = Number.POSITIVE_INFINITY;
        for (const thumb of thumbs) {
          const delta = Math.abs((thumb.requestedTime ?? t) - t);
          if (delta < bestDelta) {
            bestDelta = delta;
            best = thumb;
          }
        }
        setCachedThumbnail(uri, t, bestDelta <= 0.6 ? best : null);
      }
    } catch {
      wanted.forEach((t) => {
        if (getCachedThumbnail(uri, t) === undefined) setCachedThumbnail(uri, t, null);
      });
    } finally {
      inflight.delete(flightKey);
    }
  })();
  inflight.set(flightKey, job);
  return job;
}
