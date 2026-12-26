import { useCallback, useEffect, useSyncExternalStore } from 'react';

import {
  addPersonMaskProgressListener,
  cancelPersonMaskPrepareNative,
  invalidatePersonMaskCacheNative,
  personMaskStatusNative,
  pinPersonMaskCacheNative,
  preparePersonMasksNative,
  unpinPersonMaskCacheNative,
  type PersonMaskPrepareOptions,
  type PersonMaskStage,
  type PersonMaskStatus,
} from './compositor';
import {
  matteSourceTime,
  orderMatteQueue,
  PERSON_MASK_RECIPE,
  type MattePriority,
} from './matteCache';
import { resolvePersonMaskQuality } from './maskEdge';
import type { Take } from '../types';

/**
 * Person-mask precompute orchestration (Editor -> Background).
 *
 * Masks are computed OFFLINE per take by the native engine
 * (PersonMaskEngine.swift): Vision segmentation sampled at 15 fps
 * / 540x960, stabilized (bidirectional motion-compensated EMA),
 * optical-flow intermediates baked to 30 fps, cached as an HEVC
 * mask video keyed by take id + source hash. Preview and export
 * read the same cache, and mask lookup is by TAKE-LOCAL SOURCE
 * TIME only (`personMaskSourceTime`), so trim/speed/shuffle all
 * stay in sync by construction.
 *
 * This module owns the JS side: a one-at-a-time queue (Vision +
 * flow are GPU/ANE-heavy; parallel takes are thermal contention),
 * dedupe, progress state for the UI hook, and the trigger points:
 *   - background enabled on a take  -> ensurePersonMasks(take)
 *   - take added WITH a background  -> onTakeAddedForMasks(take)
 *   - take removed                  -> onTakeRemovedForMasks(id)
 * Cache hits resolve instantly with no UI. Until a take is ready
 * the compositor renders it unmasked ("Preparing background...").
 *
 * Recipe matching: the composite request's maskFps/maskQuality
 * must equal PERSON_MASK_DEFAULTS (or whatever options were used
 * here), or the native compositor finds no cache and renders
 * unmasked.
 */

export const PERSON_MASK_DEFAULTS: Required<
  Omit<PersonMaskPrepareOptions, 'qualityMode'>
> = {
  fps: PERSON_MASK_RECIPE.fps,
  quality: PERSON_MASK_RECIPE.quality,
  maskShortEdge: PERSON_MASK_RECIPE.maskShortEdge,
  deferInLowPower: false,
};

export type { MattePriority };

export type PersonMaskUiStatus =
  | 'idle'
  | 'preparing'
  | 'ready'
  | 'failed'
  | 'cancelled'
  | 'deferred';

export interface PersonMaskState {
  status: PersonMaskUiStatus;
  /** 0..1 while preparing. */
  progress: number;
  stage: PersonMaskStage | null;
  /** Ready-cache manifest details, when status is 'ready'. */
  manifest: PersonMaskStatus | null;
}

const IDLE: PersonMaskState = { status: 'idle', progress: 0, stage: null, manifest: null };

const states = new Map<string, PersonMaskState>();
const inflight = new Map<string, Promise<PersonMaskStatus | null>>();
const listeners = new Set<() => void>();
let progressSubscription: { remove(): void } | null = null;

// One-at-a-time priority queue (matte-cache audit): the visible
// take and the export gate jump ahead of still-queued background
// takes; the running job is never preempted. Dedupe boosts a
// queued entry's priority instead of enqueueing a second job.
interface QueuedJob {
  takeId: string;
  /** Recipe-scoped dedupe key (takeId + fps/quality/short edge):
   *  a Max hi-res job must never dedupe onto the standard job. */
  key: string;
  priority: MattePriority;
  seq: number;
  run: () => Promise<PersonMaskStatus | null>;
  resolve: (value: PersonMaskStatus | null) => void;
}
const pendingJobs: QueuedJob[] = [];
let queueRunning = false;
let queueSeq = 0;

function pumpQueue(): void {
  if (queueRunning || pendingJobs.length === 0) return;
  const next = orderMatteQueue(
    pendingJobs.map((job) => ({ value: job, priority: job.priority, seq: job.seq })),
  )[0];
  pendingJobs.splice(pendingJobs.indexOf(next), 1);
  queueRunning = true;
  next
    .run()
    .then(next.resolve, () => next.resolve(null))
    .finally(() => {
      queueRunning = false;
      pumpQueue();
    });
}

function notify(): void {
  for (const listener of listeners) listener();
}

function setState(takeId: string, next: PersonMaskState): void {
  const previous = states.get(takeId);
  if (
    previous &&
    previous.status === next.status &&
    previous.stage === next.stage &&
    Math.abs(previous.progress - next.progress) < 0.01 &&
    previous.manifest === next.manifest
  ) {
    return;
  }
  states.set(takeId, next);
  notify();
}

export async function getPersonMaskFailureDetail(
  take: Pick<Take, 'id' | 'uri'>,
  options: PersonMaskPrepareOptions = {},
): Promise<string | null> {
  const merged = {
    ...PERSON_MASK_DEFAULTS,
    ...options,
    quality: options.quality ?? resolvePersonMaskQuality(options.qualityMode),
  };
  const status = await personMaskStatusNative(take.id, take.uri, merged);
  return status?.failureReason ?? null;
}

export function getPersonMaskState(takeId: string): PersonMaskState {
  return states.get(takeId) ?? IDLE;
}

/** Subscribe to any take's mask-state change (editor preview
 *  rebuild + preparing chip). Returns the unsubscribe. */
export function subscribePersonMaskStates(listener: () => void): () => void {
  ensureProgressSubscription();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Prepare masks for specific take ids (maskRequiredTakeIds in
 * edl.ts — backgrounds AND masked transitions on background-less
 * clips). Fire-and-forget; ensurePersonMasks dedupes/queues, and
 * cache hits resolve with no UI. Unknown ids are skipped.
 */
export function preparePersonMasksForTakeIds(
  takes: readonly Pick<Take, 'id' | 'uri'>[],
  takeIds: readonly string[],
  visibleTakeId?: string | null,
): void {
  for (const takeId of takeIds) {
    const take = takes.find((t) => t.id === takeId);
    if (take) {
      void ensurePersonMasks(take, {
        priority: takeId === visibleTakeId ? 'high' : 'normal',
      });
    }
  }
}

function ensureProgressSubscription(): void {
  if (progressSubscription) return;
  progressSubscription = addPersonMaskProgressListener((event) => {
    if (!event || typeof event.takeId !== 'string') return;
    const previous = getPersonMaskState(event.takeId);
    if (event.stage === 'done' || event.stage === 'cached') {
      setState(event.takeId, {
        status: 'ready',
        progress: 1,
        stage: event.stage,
        manifest: previous.manifest,
      });
    } else if (event.stage === 'cancelled') {
      setState(event.takeId, { status: 'cancelled', progress: 0, stage: event.stage, manifest: null });
    } else if (event.stage === 'failed') {
      setState(event.takeId, { status: 'failed', progress: 0, stage: event.stage, manifest: null });
    } else if (event.stage === 'deferred-low-power') {
      setState(event.takeId, { status: 'deferred', progress: 0, stage: event.stage, manifest: null });
    } else {
      setState(event.takeId, {
        status: 'preparing',
        progress:
          typeof event.progress === 'number' && Number.isFinite(event.progress)
            ? Math.min(1, Math.max(0, event.progress))
            : 0,
        stage: event.stage,
        manifest: previous.manifest,
      });
    }
  });
}

/**
 * Ensure a take's masks are precomputed (queued, deduped).
 * Resolves to the ready manifest status, or null on
 * failure/cancel/deferral/missing native module. Never rejects,
 * never blocks editing — callers fire and forget; the UI hook
 * observes progress.
 */
export function ensurePersonMasks(
  take: Pick<Take, 'id' | 'uri'>,
  options: PersonMaskPrepareOptions & {
    priority?: MattePriority;
    /** Skip the cheap status hit and go through native prepare,
     *  which verifies the cached mask video actually decodes to
     *  the manifest duration (export gate: a corrupt/truncated
     *  cache must recompute, not report ready). */
    verifyReady?: boolean;
  } = {},
): Promise<PersonMaskStatus | null> {
  const { priority = 'normal', verifyReady = false, qualityMode, ...prepareOptions } = options;
  const merged = {
    ...PERSON_MASK_DEFAULTS,
    ...prepareOptions,
    // Sparse qualityMode (auto/live/hq) resolves to the recipe
    // quality string; an explicit quality always wins.
    quality: prepareOptions.quality ?? resolvePersonMaskQuality(qualityMode),
  };
  const inflightKey = `${take.id}|${merged.fps}|${merged.quality}|${merged.maskShortEdge}`;
  const existing = inflight.get(inflightKey);
  if (existing) {
    // Boost a still-queued job; a running job keeps its slot.
    if (options.priority === 'high') {
      const queuedJob = pendingJobs.find((job) => job.key === inflightKey);
      if (queuedJob) queuedJob.priority = 'high';
    }
    // A verifyReady caller (export gate) must not dedupe onto an
    // unverified job: chain a verified pass after it settles.
    // The inflight entry clears in a finally registered before
    // this then(), so the re-ensure starts a fresh verified job.
    if (verifyReady) {
      return existing.then(() => ensurePersonMasks(take, options));
    }
    return existing;
  }
  // No stale-ready shortcut (matte-cache audit P1): a take that
  // was ready can be evicted/corrupted afterwards, and returning
  // the remembered manifest let the export gate pass on a matte
  // that no longer exists. The native status check is a stat +
  // manifest read — always re-verify.
  ensureProgressSubscription();
  const run = async (): Promise<PersonMaskStatus | null> => {
    if (!verifyReady) {
      // Instant cache hit: no preparing UI.
      const cached = await personMaskStatusNative(take.id, take.uri, merged);
      if (cached?.status === 'ready') {
        setState(take.id, { status: 'ready', progress: 1, stage: 'cached', manifest: cached });
        return cached;
      }
    }
    setState(take.id, { status: 'preparing', progress: 0, stage: 'queued', manifest: null });
    const result = await preparePersonMasksNative(take.id, take.uri, merged);
    if (result?.status === 'ready') {
      setState(take.id, { status: 'ready', progress: 1, stage: 'done', manifest: result });
      return result;
    }
    const current = getPersonMaskState(take.id);
    if (current.status === 'preparing') {
      // Native progress events normally set cancelled/failed/
      // deferred; a bare null means unavailable — say failed so
      // the UI can offer retry instead of spinning forever.
      setState(take.id, { status: 'failed', progress: 0, stage: 'failed', manifest: null });
    }
    return null;
  };
  const queued = new Promise<PersonMaskStatus | null>((resolve) => {
    pendingJobs.push({ takeId: take.id, key: inflightKey, priority, seq: queueSeq++, run, resolve });
  });
  inflight.set(inflightKey, queued);
  pumpQueue();
  void queued.finally(() => {
    if (inflight.get(inflightKey) === queued) inflight.delete(inflightKey);
  });
  return queued;
}

/**
 * Precompute for a set of takes in order. By default only takes
 * with a background enabled — masking every take on add would
 * burn minutes of Vision/flow for footage that may never use it.
 */
export async function precomputePersonMasksForTakes(
  takes: readonly Take[],
  options: PersonMaskPrepareOptions & { onlyBackgroundEnabled?: boolean } = {},
): Promise<void> {
  const { onlyBackgroundEnabled = true, ...prepareOptions } = options;
  for (const take of takes) {
    // Person isolation always reads the mask when a plate is
    // on — prepare it (legacy removed fields never suppress it).
    if (onlyBackgroundEnabled && !take.background) continue;
    // Sequential on purpose (thermal); ensurePersonMasks queues.
    await ensurePersonMasks(take, prepareOptions);
  }
}

/** Trigger: a take was added. Precomputes only if it already
 *  carries a background (e.g. duplicated/imported with one). */
export function onTakeAddedForMasks(take: Take): void {
  if (take.background) {
    void ensurePersonMasks(take);
  }
}

/** Trigger: background was enabled on these takes. */
export function onBackgroundEnabledForMasks(takes: readonly Take[]): void {
  void precomputePersonMasksForTakes(takes);
}

/** Trigger: a take was removed — cancel work, delete its cache. */
/** Drop still-queued (not yet running) jobs for a take and
 *  resolve their waiters null. Native cancel only reaches a job
 *  the native side has registered; without this, a queued JS job
 *  started after cancel/removal and recreated the cache (and
 *  mask state) for a take the user already removed. The running
 *  job is untouched here — native cancel owns it. */
function dropQueuedJobs(takeId: string): void {
  for (let i = pendingJobs.length - 1; i >= 0; i -= 1) {
    if (pendingJobs[i].takeId !== takeId) continue;
    const [job] = pendingJobs.splice(i, 1);
    if (inflight.get(job.key) !== undefined) inflight.delete(job.key);
    job.resolve(null);
  }
}

export function onTakeRemovedForMasks(takeId: string): void {
  dropQueuedJobs(takeId);
  void cancelPersonMaskPrepareNative(takeId);
  void invalidatePersonMaskCacheNative(takeId);
  states.delete(takeId);
  notify();
}

export function cancelPersonMasks(takeId: string): void {
  dropQueuedJobs(takeId);
  void cancelPersonMaskPrepareNative(takeId);
  const current = getPersonMaskState(takeId);
  if (current.status === 'preparing') {
    setState(takeId, { status: 'cancelled', progress: 0, stage: 'cancelled', manifest: null });
  }
}

/**
 * Export lease (matte-cache audit P1): pin every take's cached
 * matte against LRU eviction/invalidation for the render's
 * duration, so a concurrent precompute sweep cannot delete a
 * matte between the export gate and the last frame. Returns the
 * takes that could NOT be pinned (cache vanished/corrupt) — the
 * caller must stop the export rather than render unmasked.
 * Always pair with unpinPersonMasksForExport in a finally.
 */
function mergedPrepareOptions(
  options: PersonMaskPrepareOptions,
): Required<Omit<PersonMaskPrepareOptions, 'qualityMode'>> {
  const { qualityMode, ...rest } = options;
  return {
    ...PERSON_MASK_DEFAULTS,
    ...rest,
    quality: rest.quality ?? resolvePersonMaskQuality(qualityMode),
  };
}

export async function pinPersonMasksForExport(
  takes: readonly Pick<Take, 'id' | 'uri'>[],
  options: PersonMaskPrepareOptions = {},
): Promise<string[]> {
  const merged = mergedPrepareOptions(options);
  const failed: string[] = [];
  for (const take of takes) {
    const pinned = await pinPersonMaskCacheNative(take.id, take.uri, merged);
    if (!pinned) failed.push(take.id);
  }
  if (failed.length > 0) await unpinPersonMasksForExport(takes, options);
  return failed;
}

export async function unpinPersonMasksForExport(
  takes: readonly Pick<Take, 'id' | 'uri'>[],
  options: PersonMaskPrepareOptions = {},
): Promise<void> {
  const merged = mergedPrepareOptions(options);
  for (const take of takes) {
    await unpinPersonMaskCacheNative(take.id, take.uri, merged);
  }
}

/**
 * Mask time is a function of take-local source time only:
 * sourceStart + (compositionTime - clipTimelineStart) * speed —
 * the same expression that picks the video frame, so mask and
 * video cannot drift apart under trim/speed/shuffle/repeat.
 */
export function personMaskSourceTime(args: {
  clipStartSeconds: number;
  compositionTimeSeconds: number;
  clipTimelineStartSeconds: number;
  speed: number;
}): number {
  return matteSourceTime(args);
}

/**
 * Progress UI hook: live mask-preparation state for one take.
 * Pass the take + autoStart to kick off precompute on mount
 * (background panel); omit to observe only. Native progress is
 * throttled to ~4/sec and state updates are bucketed, so this is
 * safe to use in a panel (not a per-frame render path).
 */
export function usePersonMaskProgress(
  take: Pick<Take, 'id' | 'uri' | 'background'> | null | undefined,
  options: PersonMaskPrepareOptions & { autoStart?: boolean } = {},
): PersonMaskState {
  const takeId = take?.id ?? null;
  const { autoStart = false, ...prepareOptions } = options;
  const optionsKey = JSON.stringify(prepareOptions);

  const subscribe = useCallback((onStoreChange: () => void) => {
    ensureProgressSubscription();
    listeners.add(onStoreChange);
    return () => {
      listeners.delete(onStoreChange);
    };
  }, []);
  const getSnapshot = useCallback(
    () => (takeId ? getPersonMaskState(takeId) : IDLE),
    [takeId],
  );
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    if (!take || !autoStart) return;
    void ensurePersonMasks(take, JSON.parse(optionsKey) as PersonMaskPrepareOptions);
    // take identity is id+uri; optionsKey covers the recipe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [take?.id, take?.uri, autoStart, optionsKey]);

  return state;
}

/**
 * Live mask states for a set of takes (editor: every take the
 * current cut's backgrounds / masked transitions need). Snapshot
 * is a status+progress string so useSyncExternalStore stays
 * stable; progress is bucketed to whole percent by setState.
 */
export function usePersonMaskStates(takeIds: readonly string[]): PersonMaskState[] {
  const idsKey = takeIds.join('|');
  const subscribe = useCallback(
    (onStoreChange: () => void) => subscribePersonMaskStates(onStoreChange),
    [],
  );
  const getSnapshot = useCallback(
    () =>
      idsKey
        .split('|')
        .filter(Boolean)
        .map((id) => {
          const s = getPersonMaskState(id);
          return `${id}:${s.status}:${s.stage ?? ''}:${Math.round(s.progress * 100)}`;
        })
        .join('|'),
    [idsKey],
  );
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  void snapshot; // re-render trigger; states read fresh below
  return takeIds.map((id) => getPersonMaskState(id));
}
