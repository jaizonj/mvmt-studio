/**
 * Whisper bridge — the JS side of the on-device transcription
 * contract, backed by the local native module in
 * `modules/mvmt-whisper` (whisper.cpp + the Whisper small model, DTW
 * word timestamps, fully on-device).
 *
 * Contract the UI codes against:
 * - Whisper SMALL runs fully on-device. The model (~488MB) is NOT
 *   bundled: `ensureModel` downloads it into app storage on first
 *   use; `modelState` reports where that stands.
 * - `transcribe(audioUri)` resolves with segments whose word timings
 *   are SONG-ABSOLUTE seconds (the audio file's own clock, from 0).
 *   Grouping them into lyric lines is src/lib/lyrics.ts's job.
 * - DETECTION ONLY — no lyrics lookup anywhere (Jaizon's scope).
 *
 * The native module only exists in development / sideload builds. In
 * Expo Go (or any build where it is not linked), `ensureModel` and
 * `transcribe` throw `WhisperUnavailableError` and `modelState`
 * reports 'absent' — the Lyrics panel surfaces that as a plain error
 * instead of pretending to detect.
 */
import {
  addModelDownloadProgressListener,
  addTranscribeProgressListener,
  ensureModel as nativeEnsureModel,
  isWhisperAvailable,
  modelState as nativeModelState,
  transcribe as nativeTranscribe,
} from '../../modules/mvmt-whisper/src/index';
import { withInactivityTimeout, withTimeout } from './asyncGuard';

/** No download progress for this long = hung/stalled, not slow. */
export const MODEL_DOWNLOAD_INACTIVITY_TIMEOUT_MS = 120_000;
/** No transcription progress for this long = hung native call. */
export const TRANSCRIBE_INACTIVITY_TIMEOUT_MS = 180_000;
/** The native state query is a file check — seconds, not minutes. */
const MODEL_STATE_TIMEOUT_MS = 10_000;

export interface WhisperWordTiming {
  text: string;
  /** Song-absolute seconds. */
  startSeconds: number;
  endSeconds: number;
}

export interface WhisperSegment {
  text: string;
  /** Song-absolute seconds. */
  startSeconds: number;
  endSeconds: number;
  words: WhisperWordTiming[];
}

export type WhisperModelState = 'absent' | 'downloading' | 'ready' | 'error';

/** Thrown when the native whisper module is not linked into this build. */
export class WhisperUnavailableError extends Error {
  constructor(message = 'Whisper is not available in this build yet.') {
    super(message);
    this.name = 'WhisperUnavailableError';
  }
}

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

// `modelState()` is synchronous (the UI renders from it), while the
// native state query is async — so this module keeps a cache: it
// starts at 'absent', and every async entry point below (plus an
// explicit `refreshModelState()`) keeps it truthful. The native
// module's 'failed' maps to this contract's 'error'.
let cachedState: WhisperModelState = 'absent';

export function modelState(): WhisperModelState {
  if (!isWhisperAvailable()) {
    return 'absent';
  }
  return cachedState;
}

/**
 * Queries the native module and refreshes the cached `modelState()`.
 * NEVER throws — callers ask for a state value, so failure IS a
 * state: 'absent' when the module isn't linked, 'error' when the
 * native query rejects or hangs (previously both threw, and a
 * rejected query left `cachedState` stale forever).
 */
export async function refreshModelState(): Promise<WhisperModelState> {
  if (!isWhisperAvailable()) {
    cachedState = 'absent';
    return cachedState;
  }
  try {
    const state = await withTimeout(nativeModelState(), MODEL_STATE_TIMEOUT_MS, 'Model check');
    cachedState = state === 'failed' ? 'error' : state;
  } catch {
    cachedState = 'error';
  }
  return cachedState;
}

// In-flight dedupe: concurrent ensureModel/transcribe calls share
// one native operation instead of racing two downloads / two
// transcriptions of the same file. Entries clear on settle, so a
// failure never blocks a retry.
let ensureInFlight: Promise<void> | null = null;
let ensureTouch: (() => void) | null = null;
const transcribeInFlight = new Map<string, Promise<WhisperSegment[]>>();
let transcribeTouch: (() => void) | null = null;
/** Different files transcribe one at a time — the native engine is
 * a single model instance; parallel calls would contend, not speed. */
let transcribeChain: Promise<unknown> = Promise.resolve();

export function ensureModel(onProgress?: (fraction: number) => void): Promise<void> {
  if (!isWhisperAvailable()) return Promise.reject(new WhisperUnavailableError());
  // Always subscribed (even without a UI callback): progress events
  // are what keep the inactivity timeout from killing a legitimately
  // slow download.
  const subscription = addModelDownloadProgressListener(({ progress }) => {
    cachedState = 'downloading';
    ensureTouch?.();
    onProgress?.(clamp01(progress));
  });
  if (!ensureInFlight) {
    const run = (async () => {
      // Prime the cache with the real state first, so `modelState()`
      // reads 'downloading' (not a stale 'absent') during a long fetch.
      const before = await refreshModelState();
      if (before !== 'ready') {
        cachedState = 'downloading';
      }
      // Inactivity timeout: progress events reset the clock, so a
      // slow-but-moving 488MB download is never killed — only a
      // hung/stalled one, which previously spun the UI forever.
      const guarded = withInactivityTimeout(
        nativeEnsureModel(),
        MODEL_DOWNLOAD_INACTIVITY_TIMEOUT_MS,
        'Model download',
      );
      ensureTouch = guarded.touch;
      // Even with no progress listener attached, the download
      // starting counts as activity at t=0 (the timer arms on
      // creation); a caller WITH a listener keeps it alive.
      await guarded.promise;
      cachedState = 'ready';
    })().catch((error) => {
      cachedState = 'error';
      throw error;
    });
    ensureInFlight = run;
    const clear = () => {
      if (ensureInFlight === run) {
        ensureInFlight = null;
        ensureTouch = null;
      }
    };
    run.then(clear, clear);
  }
  return ensureInFlight.finally(() => subscription.remove());
}

export function transcribe(
  audioUri: string,
  onProgress?: (fraction: number) => void,
): Promise<WhisperSegment[]> {
  if (!isWhisperAvailable()) return Promise.reject(new WhisperUnavailableError());
  if (!audioUri) {
    return Promise.reject(new Error('transcribe requires an audio file URI.'));
  }
  const subscription = addTranscribeProgressListener(({ progress }) => {
    transcribeTouch?.();
    onProgress?.(clamp01(progress));
  });
  let run = transcribeInFlight.get(audioUri);
  if (!run) {
    run = transcribeChain.then(async () => {
      const guarded = withInactivityTimeout(
        nativeTranscribe(audioUri),
        TRANSCRIBE_INACTIVITY_TIMEOUT_MS,
        'Transcription',
      );
      transcribeTouch = guarded.touch;
      try {
        const result = await guarded.promise;
        if (!result || !Array.isArray(result.segments)) {
          throw new Error('Transcription returned no segments.');
        }
        return result.segments;
      } finally {
        transcribeTouch = null;
      }
    });
    transcribeInFlight.set(audioUri, run);
    const clear = () => {
      if (transcribeInFlight.get(audioUri) === run) transcribeInFlight.delete(audioUri);
    };
    run.then(clear, clear);
    // The chain never rejects, whatever one transcription does.
    transcribeChain = run.catch(() => {});
  }
  return run.finally(() => subscription.remove());
}
