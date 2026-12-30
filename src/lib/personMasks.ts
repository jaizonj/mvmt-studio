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
  | 'deferred'
  /** Native bake gave up after its thermal-pause cap (phone
   *  serious/critical for the whole budget): distinct from a
   *  plain failure — a retry is already scheduled behind a
   *  cooldown backoff, and auto-triggers must not re-bake
   *  into the hot phone in the meantime. */
  | 'paused-thermal';

export interface PersonMaskState {
  status: PersonMaskUiStatus;
  /** 0..1 while preparing. */
  progress: number;
  stage: PersonMaskStage | null;
  /** Ready-cache manifest details, when status is 'ready'. */
  manifest: PersonMaskStatus | null;
  /** User-facing explanation for paused-thermal / backed-off
   *  failures; absent for ordinary states. */
  message?: string | null;
  /** Epoch ms of the scheduled automatic retry, when one is
   *  armed behind a backoff; absent otherwise. */
  retryAtMs?: number | null;
}

/** Shown while the phone is too hot to bake masks. */
export const PERSON_MASK_THERMAL_MESSAGE = 'Paused — phone hot, will retry when cool';

/** Cooldown before the next automatic bake after the native
 *  thermal-pause cap fails a job: 60s, doubling to a 5min cap.
 *  The native bake already waited out its 60s pause budget, so
 *  retrying sooner just re-pauses and re-fails on a hot phone. */
export function personMaskThermalBackoffMs(consecutiveFailures: number): number {
  return Math.min(300_000, 60_000 * 2 ** Math.max(0, consecutiveFailures - 1));
}

/** Backoff for repeated non-thermal failures (incl. a bridge
 *  that reports no reason): first failure retries freely, then
 *  20s doubling to a 2min cap, so a persistently failing take
 *  cannot re-bake on every auto-trigger. */
export function personMaskFailureBackoffMs(consecutiveFailures: number): number {
  if (consecutiveFailures < 2) return 0;
  return Math.min(120_000, 20_000 * 2 ** (consecutiveFailures - 2));
}

/** A failure is thermal when the native failure reason says so
 *  (e.g. "compute-failed-at-paused-thermal-42pct", recorded
 *  when the thermal-pause cap expires) or the last stage the
 *  job reported before failing was the thermal pause. */
export function isThermalPersonMaskFailure(
  failureReason: string | null | undefined,
  lastStage: PersonMaskStage | null | undefined,
): boolean {
  return lastStage === 'paused-thermal' || (failureReason?.includes('thermal') ?? false);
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
/** The job currently running (never preempted); queued-drop
 *  state handling must not mark its take cancelled. */
let runningJob: QueuedJob | null = null;

function pumpQueue(): void {
  if (queueRunning || pendingJobs.length === 0) return;
  const next = orderMatteQueue(
    pendingJobs.map((job) => ({ value: job, priority: job.priority, seq: job.seq })),
  )[0];
  pendingJobs.splice(pendingJobs.indexOf(next), 1);
  queueRunning = true;
  runningJob = next;
  next
    .run()
    .then(next.resolve, () => next.resolve(null))
    .finally(() => {
      queueRunning = false;
      if (runningJob === next) runningJob = null;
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
    previous.manifest === next.manifest &&
    (previous.message ?? null) === (next.message ?? null) &&
    (previous.retryAtMs ?? null) === (next.retryAtMs ?? null)
  ) {
    return;
  }
  states.set(takeId, next);
  notify();
}

// -- Failure backoff -------------------------------------------------
// A thermal failure is device-wide (every recipe/take would
// re-pause on the hot phone), so its cooldown is global and
// every take that auto-triggers during it joins the waiter
// list for the one scheduled retry. Repeated plain failures
// back off per recipe key, so the export ladder's lighter
// rungs (different keys) are never blocked by a heavier rung.
interface MaskRetryWaiter {
  take: Pick<Take, 'id' | 'uri'>;
  options: Required<Omit<PersonMaskPrepareOptions, 'qualityMode'>>;
  priority: MattePriority;
  key: string;
}
interface MaskRetryBackoff {
  consecutiveFailures: number;
  retryAtMs: number;
  timer: ReturnType<typeof setTimeout> | null;
  waiters: MaskRetryWaiter[];
}
let thermalBackoff: MaskRetryBackoff | null = null;
const failureBackoffByKey = new Map<string, MaskRetryBackoff>();

function upsertWaiter(waiters: MaskRetryWaiter[], waiter: MaskRetryWaiter): MaskRetryWaiter[] {
  return [...waiters.filter((w) => w.key !== waiter.key), waiter];
}

/** Arm (or re-arm) the scheduled retry for a backoff scope:
 *  'thermal' for the global cooldown, else a recipe key. */
function armRetryBackoff(
  scope: string,
  waiter: MaskRetryWaiter,
  consecutiveFailures: number,
  delayMs: number,
): number {
  const previous = scope === 'thermal' ? thermalBackoff : failureBackoffByKey.get(scope);
  if (previous?.timer) clearTimeout(previous.timer);
  const entry: MaskRetryBackoff = {
    consecutiveFailures,
    retryAtMs: delayMs > 0 ? Date.now() + delayMs : 0,
    timer: null,
    waiters: upsertWaiter(previous?.waiters ?? [], waiter),
  };
  if (delayMs > 0) {
    entry.timer = setTimeout(() => {
      entry.timer = null;
      entry.retryAtMs = 0;
      for (const w of entry.waiters) {
        void ensurePersonMasks(w.take, { ...w.options, priority: w.priority, bypassBackoff: true });
      }
    }, delayMs);
  }
  if (scope === 'thermal') thermalBackoff = entry;
  else failureBackoffByKey.set(scope, entry);
  return entry.retryAtMs;
}

/** A bake landed: drop its backoff counts, and if the thermal
 *  cooldown was holding other takes, release them now — the
 *  phone just proved cool enough to finish a bake. */
function clearBackoffOnSuccess(key: string): void {
  failureBackoffByKey.delete(key);
  if (!thermalBackoff) return;
  const held = thermalBackoff.waiters.filter((w) => w.key !== key);
  if (thermalBackoff.timer) clearTimeout(thermalBackoff.timer);
  thermalBackoff = null;
  for (const w of held) {
    void ensurePersonMasks(w.take, { ...w.options, priority: w.priority, bypassBackoff: true });
  }
}

/** Explicit user retry: cancel the pending timers (the bake
 *  runs now) but keep the failure counts, so a repeat thermal
 *  failure backs off further instead of resetting. */
function clearBackoffTimersForManualRetry(key: string): void {
  for (const entry of [thermalBackoff, failureBackoffByKey.get(key)]) {
    if (!entry) continue;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
    entry.retryAtMs = 0;
  }
}

/** Take removed / preparation cancelled: it must not be
 *  retried by a timer after the user said stop. */
function dropBackoffWaitersForTake(takeId: string): void {
  const prune = (entry: MaskRetryBackoff | null | undefined): boolean => {
    if (!entry) return true;
    entry.waiters = entry.waiters.filter((w) => w.take.id !== takeId);
    if (entry.waiters.length > 0) return false;
    if (entry.timer) clearTimeout(entry.timer);
    return true;
  };
  if (prune(thermalBackoff)) thermalBackoff = null;
  for (const [key, entry] of failureBackoffByKey) {
    if (prune(entry)) failureBackoffByKey.delete(key);
  }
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
    // Terminal states are owned by ensurePersonMasks' settle
    // path (backoff message/retryAt): a late duplicate
    // progress event must not wipe them back to a bare
    // failed/preparing. A genuine new bake flips the state to
    // preparing/queued itself before native events resume.
    const terminal =
      previous.status === 'ready' ||
      previous.status === 'failed' ||
      previous.status === 'paused-thermal' ||
      previous.status === 'cancelled' ||
      previous.status === 'deferred';
    if (terminal && event.stage !== 'done' && event.stage !== 'cached') return;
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
      // Failing straight out of the thermal pause is the native
      // pause-cap expiring, not a bake error: surface the
      // distinct paused state right away (ensurePersonMasks
      // confirms via the native failure reason and arms the
      // cooldown retry). Keep the progress reached.
      if (previous.stage === 'paused-thermal' || previous.status === 'paused-thermal') {
        setState(event.takeId, {
          status: 'paused-thermal',
          progress: previous.progress,
          stage: 'paused-thermal',
          manifest: null,
          message: PERSON_MASK_THERMAL_MESSAGE,
          retryAtMs: previous.retryAtMs ?? null,
        });
      } else {
        setState(event.takeId, { status: 'failed', progress: 0, stage: event.stage, manifest: null });
      }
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
    /** Explicit user retry (tap): bake now even inside a
     *  thermal/failure cooldown. Auto-triggers omit this and
     *  join the scheduled retry instead of re-baking. */
    manual?: boolean;
    /** Internal: the scheduled backoff retry itself. */
    bypassBackoff?: boolean;
  } = {},
): Promise<PersonMaskStatus | null> {
  const {
    priority = 'normal',
    verifyReady = false,
    manual = false,
    bypassBackoff = false,
    qualityMode,
    ...prepareOptions
  } = options;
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
  if (manual) clearBackoffTimersForManualRetry(inflightKey);
  // Cooldown gate: an auto-trigger inside the thermal (global)
  // or repeated-failure (per-recipe) backoff must not re-bake
  // immediately — that loop is what kept a hot phone hot. It
  // joins the scheduled retry's waiters and resolves null now
  // (callers already treat null as not-ready), unless the
  // cache landed in the meantime.
  if (!manual && !bypassBackoff) {
    const now = Date.now();
    const thermalBlocked = thermalBackoff && thermalBackoff.retryAtMs > now ? thermalBackoff : null;
    const failureEntry = failureBackoffByKey.get(inflightKey);
    const failureBlocked = failureEntry && failureEntry.retryAtMs > now ? failureEntry : null;
    const blocked = thermalBlocked ?? failureBlocked;
    if (blocked) {
      blocked.waiters = upsertWaiter(blocked.waiters, {
        take,
        options: merged,
        priority,
        key: inflightKey,
      });
      const retryAtMs = blocked.retryAtMs;
      return (async (): Promise<PersonMaskStatus | null> => {
        const cached = await personMaskStatusNative(take.id, take.uri, merged);
        if (cached?.status === 'ready') {
          clearBackoffOnSuccess(inflightKey);
          setState(take.id, { status: 'ready', progress: 1, stage: 'cached', manifest: cached });
          return cached;
        }
        // A bake for this take may have started meanwhile
        // (manual retry): it owns the state.
        if (!inflight.has(inflightKey)) {
          if (thermalBlocked) {
            const current = getPersonMaskState(take.id);
            setState(take.id, {
              status: 'paused-thermal',
              progress: current.status === 'paused-thermal' ? current.progress : 0,
              stage: 'paused-thermal',
              manifest: null,
              message: PERSON_MASK_THERMAL_MESSAGE,
              retryAtMs,
            });
          } else {
            setState(take.id, {
              status: 'failed',
              progress: 0,
              stage: 'failed',
              manifest: null,
              message: 'Mask preparation did not finish — will retry shortly.',
              retryAtMs,
            });
          }
        }
        return null;
      })();
    }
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
        clearBackoffOnSuccess(inflightKey);
        setState(take.id, { status: 'ready', progress: 1, stage: 'cached', manifest: cached });
        return cached;
      }
    }
    setState(take.id, { status: 'preparing', progress: 0, stage: 'queued', manifest: null });
    const result = await preparePersonMasksNative(take.id, take.uri, merged);
    if (result?.status === 'ready') {
      clearBackoffOnSuccess(inflightKey);
      setState(take.id, { status: 'ready', progress: 1, stage: 'done', manifest: result });
      return result;
    }
    const current = getPersonMaskState(take.id);
    // User cancel / Low Power deferral are choices, not
    // failures: no backoff, no scheduled retry.
    if (current.status === 'cancelled' || current.status === 'deferred') return null;
    // Classify the failure from the native reason (the prepare
    // call itself resolves bare null). Thermal-cap failures
    // record e.g. "compute-failed-at-paused-thermal-42pct";
    // the last reported stage covers a bridge without a reason.
    const status = await personMaskStatusNative(take.id, take.uri, merged);
    if (status?.status === 'ready') {
      clearBackoffOnSuccess(inflightKey);
      setState(take.id, { status: 'ready', progress: 1, stage: 'cached', manifest: status });
      return status;
    }
    const waiter: MaskRetryWaiter = { take, options: merged, priority, key: inflightKey };
    if (
      current.status === 'paused-thermal' ||
      isThermalPersonMaskFailure(status?.failureReason, current.stage)
    ) {
      const consecutive = (thermalBackoff?.consecutiveFailures ?? 0) + 1;
      const retryAtMs = armRetryBackoff(
        'thermal',
        waiter,
        consecutive,
        personMaskThermalBackoffMs(consecutive),
      );
      setState(take.id, {
        status: 'paused-thermal',
        progress: current.progress,
        stage: 'paused-thermal',
        manifest: null,
        message: PERSON_MASK_THERMAL_MESSAGE,
        retryAtMs,
      });
      return null;
    }
    const consecutive = (failureBackoffByKey.get(inflightKey)?.consecutiveFailures ?? 0) + 1;
    const delayMs = personMaskFailureBackoffMs(consecutive);
    const retryAtMs = armRetryBackoff(inflightKey, waiter, consecutive, delayMs);
    // Native progress events normally set failed; a bare null
    // means unavailable — say failed either way so the UI can
    // offer retry instead of spinning forever.
    setState(take.id, {
      status: 'failed',
      progress: 0,
      stage: 'failed',
      manifest: null,
      message: delayMs > 0 ? 'Mask preparation did not finish — will retry shortly.' : null,
      retryAtMs: delayMs > 0 ? retryAtMs : null,
    });
    return null;
  };
  const queued = new Promise<PersonMaskStatus | null>((resolve) => {
    pendingJobs.push({ takeId: take.id, key: inflightKey, priority, seq: queueSeq++, run, resolve });
  });
  inflight.set(inflightKey, queued);
  // Preparing/queued from enqueue, not from run(): a job waiting
  // behind another take used to read idle (no status, no retry,
  // export gate guessing) until its turn came. Already-ready
  // keeps reading ready (run() re-verifies the cache and flips
  // to preparing itself on a miss) and already-preparing keeps
  // its progress — no flash/haptic on a cached mask.
  const atEnqueue = getPersonMaskState(take.id);
  if (atEnqueue.status !== 'ready' && atEnqueue.status !== 'preparing') {
    setState(take.id, { status: 'preparing', progress: 0, stage: 'queued', manifest: null });
  }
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
  let dropped = false;
  for (let i = pendingJobs.length - 1; i >= 0; i -= 1) {
    if (pendingJobs[i].takeId !== takeId) continue;
    const [job] = pendingJobs.splice(i, 1);
    if (inflight.get(job.key) !== undefined) inflight.delete(job.key);
    job.resolve(null);
    dropped = true;
  }
  // No idle wedge: enqueue set preparing/queued, so a dropped
  // queued job must land on cancelled (status + retry visible)
  // instead of spinning as preparing forever. A still-running
  // or still-queued job for the same take owns the state.
  if (
    dropped &&
    runningJob?.takeId !== takeId &&
    !pendingJobs.some((job) => job.takeId === takeId) &&
    getPersonMaskState(takeId).status === 'preparing'
  ) {
    setState(takeId, { status: 'cancelled', progress: 0, stage: 'cancelled', manifest: null });
  }
}

export function onTakeRemovedForMasks(takeId: string): void {
  dropBackoffWaitersForTake(takeId);
  dropQueuedJobs(takeId);
  void cancelPersonMaskPrepareNative(takeId);
  void invalidatePersonMaskCacheNative(takeId);
  states.delete(takeId);
  notify();
}

export function cancelPersonMasks(takeId: string): void {
  // Cancelling also cancels the scheduled cooldown retry.
  dropBackoffWaitersForTake(takeId);
  dropQueuedJobs(takeId);
  void cancelPersonMaskPrepareNative(takeId);
  const current = getPersonMaskState(takeId);
  if (current.status === 'preparing' || current.status === 'paused-thermal') {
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
          return `${id}:${s.status}:${s.stage ?? ''}:${Math.round(s.progress * 100)}:${s.retryAtMs ?? ''}`;
        })
        .join('|'),
    [idsKey],
  );
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  void snapshot; // re-render trigger; states read fresh below
  return takeIds.map((id) => getPersonMaskState(id));
}
