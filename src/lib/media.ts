import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import * as MediaLibrary from 'expo-media-library/legacy';
import * as Sharing from 'expo-sharing';
import { createVideoPlayer } from 'expo-video';

import { inspectAsset, isCompositorAvailable } from './compositor';
import type { AudioTrack } from '../types';

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function extensionOf(nameOrUri: string, fallback: string): string {
  const clean = nameOrUri.split('?')[0];
  const dot = clean.lastIndexOf('.');
  if (dot === -1 || dot === clean.length - 1) return fallback;
  // Sanitise: this value becomes part of a sandbox file name, so a
  // crafted name ("x.m4a/../../evil") must not smuggle path
  // separators into `new File(dir, ...)`. Real extensions are short
  // alphanumerics; anything else falls back.
  const ext = clean.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]{1,8}$/.test(ext) ? ext : fallback;
}

function isUnderDirectory(uri: string, dirUri: string): boolean {
  const dir = dirUri.endsWith('/') ? dirUri : `${dirUri}/`;
  return uri.startsWith(dir);
}

/**
 * Delete a media file the app itself owns — strictly inside
 * Documents/takes, Documents/tracks or Documents/backgrounds,
 * the folders persistFile
 * writes. Anything else (a photo-library original a failed copy fell
 * back to, a cache URI, a Mix & Master export in Documents/exports)
 * is left untouched, so callers can pass a take/track URI without
 * checking its provenance first. Best-effort, never throws.
 */
export function deleteOwnedMediaFile(uri: string | null | undefined): void {
  if (!uri) return;
  try {
    const owned =
      isUnderDirectory(uri, new Directory(Paths.document, 'takes').uri) ||
      isUnderDirectory(uri, new Directory(Paths.document, 'tracks').uri) ||
      isUnderDirectory(uri, new Directory(Paths.document, 'backgrounds').uri);
    if (!owned) return;
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    /* already gone — nothing to do */
  }
}

/**
 * Copy a file from a temporary location (camera cache / document-picker
 * cache) into the app's persistent documents folder, and return the new URI.
 * Falls back to the original URI if the copy fails — a take in cache is
 * still better than no take, it just may not survive an app restart.
 *
 * On a successful copy the cache source is deleted: the camera and
 * picker caches otherwise keep a second full-size copy of every take
 * and track for the life of the install (Caches is only purged under
 * storage pressure). The delete is guarded to sources inside the
 * app's own cache directory, so a photo-library original (passthrough
 * import) is never removed.
 */
async function persistFile(sourceUri: string, folder: string, baseName: string, ext: string): Promise<string> {
  try {
    const dir = new Directory(Paths.document, folder);
    if (!dir.exists) dir.create();
    const destination = new File(dir, `${baseName}.${ext}`);
    await new File(sourceUri).copy(destination);
    if (sourceUri !== destination.uri && isUnderDirectory(sourceUri, Paths.cache.uri)) {
      try {
        const source = new File(sourceUri);
        if (source.exists) source.delete();
      } catch {
        /* cache copy lingers — the OS can purge it */
      }
    }
    return destination.uri;
  } catch {
    return sourceUri;
  }
}

export type AudioPickResult =
  | { status: 'picked'; track: AudioTrack }
  | { status: 'cancelled' }
  | { status: 'error'; message: string };

/**
 * Open the system document picker for an audio file and copy the pick into
 * the app sandbox. Never rejects: cancellation and picker/native
 * failure are distinct results, so the caller can stay silent for
 * one and explain the other (previously a rejection escaped to
 * whichever caller happened to wrap it).
 *
 * Uses expo-document-picker (not a media-library browse) so audio from
 * Files / iCloud / downloads works, which is how most people will add a
 * track they produced or downloaded.
 */
export async function pickAudioTrack(): Promise<AudioPickResult> {
  try {
    const result = await DocumentPicker.getDocumentAsync({
      type: ['audio/*', 'public.audio'],
      multiple: false,
      // copyToCacheDirectory lets expo-file-system read the file straight away
      // (required on iOS for files outside the sandbox).
      copyToCacheDirectory: true,
    });
    if (result.canceled || result.assets.length === 0) return { status: 'cancelled' };

    const asset = result.assets[0];
    const id = makeId('track');
    const uri = await persistFile(asset.uri, 'tracks', id, extensionOf(asset.name, 'm4a'));
    return { status: 'picked', track: { uri, name: asset.name } };
  } catch (error) {
    console.error('[media] pickAudioTrack failed', error);
    return { status: 'error', message: 'Could not add that file — try an MP3, M4A or WAV from Files.' };
  }
}

/**
 * Read a video file's TRUE duration (seconds) by loading it in a
 * throwaway expo-video player. Best-effort: resolves null on timeout or
 * error so callers can fall back to their measured duration. Added after
 * Jaizon's device test where saved takes reported durations that did
 * not match what was actually recorded — the file itself is the only
 * trustworthy source.
 */
export async function probeVideoDurationSeconds(uri: string, timeoutMs = 2500): Promise<number | null> {
  let player: ReturnType<typeof createVideoPlayer> | null = null;
  try {
    player = createVideoPlayer(uri);
    const activePlayer = player;
    const duration = await new Promise<number | null>((resolve) => {
      let settled = false;
      const finish = (value: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => finish(null), timeoutMs);
      if (activePlayer.status === 'readyToPlay') {
        finish(activePlayer.duration > 0 ? activePlayer.duration : null);
        return;
      }
      const sub = activePlayer.addListener('statusChange', ({ status }) => {
        if (status === 'readyToPlay') {
          sub.remove();
          finish(activePlayer.duration > 0 ? activePlayer.duration : null);
        } else if (status === 'error') {
          sub.remove();
          finish(null);
        }
      });
    });
    return duration;
  } catch {
    return null;
  } finally {
    try {
      player?.release();
    } catch {
      /* already released */
    }
  }
}

/**
 * A take file's MEASURED duration (seconds) — the value the EDL and the
 * sync maths trust. Prefers the native engine's `inspectAsset`
 * (AVFoundation reads the file's own duration — the ground truth) when
 * the compositor module is linked; otherwise falls back to the JS
 * player probe above. Resolves null when neither can read the file, so
 * callers keep their wall-clock fallback AND know the take's sync drift
 * is unmeasurable rather than silently assuming a duration.
 */
export async function measureTakeDurationSeconds(uri: string): Promise<number | null> {
  if (isCompositorAvailable()) {
    try {
      const info = await inspectAsset(uri);
      if (info.durationSeconds > 0) return info.durationSeconds;
    } catch {
      // Native inspection failed — fall through to the JS probe.
    }
  }
  return probeVideoDurationSeconds(uri);
}

/** Move a freshly recorded take out of the camera cache into documents. */
export async function persistTake(
  cacheUri: string,
): Promise<{ id: string; uri: string; fileSizeBytes?: number }> {
  const id = makeId('take');
  const uri = await persistFile(cacheUri, 'takes', id, extensionOf(cacheUri, 'mov'));
  let fileSizeBytes: number | undefined;
  try {
    const size = new File(uri).size;
    if (size > 0) fileSizeBytes = size;
  } catch {
    // Size is only a heuristic input (take energy) — never block a take on it.
  }
  return { id, uri, fileSizeBytes };
}

/** Copy a picked background video/photo/poster image into documents. */
export async function persistBackgroundFile(sourceUri: string, name?: string): Promise<string> {
  return persistFile(sourceUri, 'backgrounds', makeId('bg'), extensionOf(name ?? sourceUri, 'jpg'));
}

/**
 * Save a video file to the user's photo library. Requests permission first.
 * Returns false (and does not throw) if the user declines — the caller
 * shows a message instead of crashing.
 */
export async function saveToPhotoLibrary(uri: string): Promise<boolean> {
  try {
    const permission = await MediaLibrary.requestPermissionsAsync(false, ['video']);
    if (!permission.granted) return false;
    await MediaLibrary.saveToLibraryAsync(uri);
    return true;
  } catch {
    return false;
  }
}

/** iOS UTIs for the file types MVMT shares (export video, Mix & Master audio). */
const UTI_BY_EXTENSION: Record<string, string> = {
  mp4: 'public.mpeg-4',
  mov: 'com.apple.quicktime-movie',
  wav: 'com.microsoft.waveform-audio',
  mp3: 'public.mp3',
  m4a: 'com.apple.m4a-audio',
};

/**
 * Open the system share sheet for a file, if sharing is available.
 *
 * Share-sheet polish (expo-sharing types, SDK 58): on iOS a passed
 * mimeType APPENDS its extension to the shared filename instead of
 * replacing it — sharing `export.mp4` as `video/mp4` hands the
 * receiving app `export.mp4.mp4`. So when the file already carries
 * the right extension, mimeType is omitted and the UTI identifies
 * the type instead; mimeType is only passed when the extension is
 * missing/mismatched and iOS needs it to infer one. dialogTitle
 * titles the sheet where the platform shows one (Android/web).
 */
export async function shareFile(
  uri: string,
  mimeType?: string,
  options?: { dialogTitle?: string },
): Promise<boolean> {
  try {
    if (!(await Sharing.isAvailableAsync())) return false;
    const ext = extensionOf(uri, '');
    const mimeExt = mimeType?.split('/')[1]?.toLowerCase();
    // audio/mp4 is the correct MIME for an .m4a file — treat it as
    // already-right, or iOS would share it as `song.m4a.mp4`.
    const mimeMatchesExt =
      mimeExt === ext || (mimeExt === 'mp4' && ext === 'm4a') || (mimeExt === 'x-wav' && ext === 'wav');
    const extensionAlreadyRight = ext !== '' && (mimeExt === undefined || mimeMatchesExt);
    await Sharing.shareAsync(uri, {
      ...(extensionAlreadyRight ? {} : mimeType ? { mimeType } : {}),
      ...(UTI_BY_EXTENSION[ext] ? { UTI: UTI_BY_EXTENSION[ext] } : {}),
      ...(options?.dialogTitle ? { dialogTitle: options.dialogTitle } : {}),
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Delete a delivered export file from caches once it is superseded
 * (a new render replaces it). Guarded to the engine's own
 * `mvmt-export-*.mp4` cache files so this can never remove a take
 * or a project asset; best-effort, never throws.
 */
export function deleteExportFile(uri: string | null | undefined): void {
  if (!uri) return;
  const name = uri.split('/').pop() ?? '';
  if (!name.startsWith('mvmt-export-') || !name.endsWith('.mp4')) return;
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    /* already gone / OS-purged — nothing to do */
  }
}
