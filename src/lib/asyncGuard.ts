/**
 * Async robustness primitives (docs/audits/robustness-audit.md P0/P1).
 *
 * Two failure shapes kept recurring across the lib layer:
 *
 * 1. A memoized promise that rejects stays in its session Map
 *    forever — every later caller re-awaits the same rejection, the
 *    feature is dead until restart, and fire-and-forget callers get
 *    unhandled rejections despite "never rejects" contracts.
 *    `memoizedPromise` evicts the entry on failure (and optionally
 *    resolves a fallback instead of rejecting), so the next call
 *    retries the real work.
 *
 * 2. A native call that never settles leaves the UI spinning
 *    forever. `withTimeout` races it against a deadline and rejects
 *    with `TimeoutError`; the underlying work is not cancelled (the
 *    native side has no cancel), but the caller is freed and any
 *    memo entry keyed on the raced promise is evicted for retry.
 *
 * Pure and dependency-free so node tests can cover it directly
 * (tests/robustness.test.cjs).
 */

export class TimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TimeoutError';
  }
}

/**
 * Race `promise` against a deadline. Resolves/rejects with the
 * promise's own outcome if it settles in time; rejects with
 * TimeoutError after `timeoutMs`. A non-positive/non-finite timeout
 * disables the deadline (returns the promise as-is). The timer is
 * always cleared, and a late rejection of the underlying promise is
 * swallowed by the race handlers — it can never surface as an
 * unhandled rejection after a timeout.
 */
export function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label = 'Operation',
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new TimeoutError(`${label} timed out after ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Like withTimeout, but the deadline is INACTIVITY: each `touch()`
 * (call it from progress events) restarts the clock. Right for long
 * legitimate work with progress — a 488MB model download on slow
 * Wi-Fi must not be killed for being slow, only for being hung.
 */
export function withInactivityTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label = 'Operation',
): { promise: Promise<T>; touch: () => void } {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return { promise, touch: () => {} };
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  let rejectDeadline: (error: Error) => void = () => {};
  const arm = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      rejectDeadline(
        new TimeoutError(`${label} timed out — no progress for ${Math.round(timeoutMs / 1000)}s.`),
      );
    }, timeoutMs);
  };
  const raced = new Promise<T>((resolve, reject) => {
    rejectDeadline = reject;
    arm();
    promise.then(
      (value) => {
        if (timer) clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        if (timer) clearTimeout(timer);
        reject(error);
      },
    );
  });
  return { promise: raced, touch: arm };
}

export interface MemoizedOptions<T> {
  /**
   * Resolved instead of rejecting when the work fails. The memo
   * entry is still evicted, so a later call retries. Omit to let
   * the rejection propagate (entry still evicted).
   */
  fallback?: () => T;
  /**
   * Return false for a resolved value that must NOT be cached
   * (e.g. a degraded/stand-in result): the value is still returned
   * to current callers, but the entry is evicted so the next call
   * retries for the real result.
   */
  shouldCache?: (value: T) => boolean;
  /**
   * Bound the memo (FIFO eviction of the oldest other entries on
   * insert). For memos whose values point at prunable on-disk
   * renders, keep this below the native keep-count so a memoized
   * value can never outlive its file. Omit for unbounded.
   */
  maxEntries?: number;
}

/**
 * Memoize an async operation in `cache` under `key`: concurrent and
 * later callers share one promise. On rejection the entry is
 * evicted BEFORE the fallback/rejection reaches callers, so no
 * caller can ever observe a cached rejection — the next call starts
 * fresh work. Successful values stay cached unless `shouldCache`
 * says otherwise.
 */
export function memoizedPromise<T>(
  cache: Map<string, Promise<T>>,
  key: string,
  run: () => Promise<T>,
  options: MemoizedOptions<T> = {},
): Promise<T> {
  const existing = cache.get(key);
  if (existing) return existing;
  const evict = (promise: Promise<T>) => {
    // Only evict our own entry — a newer retry may already have
    // replaced it.
    if (cache.get(key) === promise) cache.delete(key);
  };
  // Assigned before the async body can settle (evict only runs
  // after the await), so the self-reference is safe.
  let promise!: Promise<T>;
  promise = (async () => {
    try {
      const value = await run();
      if (options.shouldCache && !options.shouldCache(value)) evict(promise);
      return value;
    } catch (error) {
      evict(promise);
      if (options.fallback) return options.fallback();
      throw error;
    }
  })();
  cache.set(key, promise);
  if (options.maxEntries && options.maxEntries > 0) {
    while (cache.size > options.maxEntries) {
      const oldest = cache.keys().next().value as string;
      if (oldest === key) break;
      cache.delete(oldest);
    }
  }
  return promise;
}
