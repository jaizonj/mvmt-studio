import type { CameraType, VideoQuality } from 'expo-camera';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { announce } from '../lib/announce';
import { setHapticsEnabled as setHapticsEnabledFlag } from '../lib/haptics';
import {
  setPreviewQualityMode as setPreviewQualityModeStore,
  type PreviewQualityMode,
} from '../lib/previewQuality';
import { MIN_REGION_SECONDS, quantizeRegionSeconds } from '../lib/audioRegion';
import { warmUpEqSong } from '../lib/autoEq';
import { warmUpDrumOnsets } from '../lib/drumOnsets';
import type { Edl } from '../lib/edl';
import { effectiveFraming, sanitizeFraming } from '../lib/framing';
import { sanitizeKeyframeTracks, type KeyframeTracks } from '../lib/keyframes';
import { effectiveLook } from '../lib/looks';
import { cleanDetectedLyrics, lyricLinesHaveRealWords, respellLyricProfanity, retimeLineWordsForText, shiftLyricLines, sortLyricLines } from '../lib/lyrics';
import { resolveMixMasterStageSettings, type MixMasterStageSettings } from '../lib/mixMasterCurve';
import {
  mixMasterRestoreOriginalPatch,
  mixMasterUseInProjectPatch,
} from '../lib/mixMasterExport';
import { deleteOwnedMediaFile } from '../lib/media';
import { loadProjects, saveProjects, type PersistedProjects } from '../lib/persistence';
import { evictThumbnailsForUri } from '../lib/thumbnails';
import { evictTrackPeaks } from '../lib/waveform';
import { applyEffectsToTakes, resolveTakeEffects, takeNeedsPersonMask } from '../lib/backgrounds';
import { patchTakeInList } from '../lib/takeSync';
import {
  onBackgroundEnabledForMasks,
  onTakeAddedForMasks,
  onTakeRemovedForMasks,
} from '../lib/personMasks';
import { findSongLibraryEntry, removeSongLibraryEntry, upsertSongLibraryEntry } from '../lib/songLibrary';
import type {
  AudioRegion,
  AudioTrack,
  CountInBeats,
  CountdownSeconds,
  CutOnMode,
  ExportQualityPref,
  FrameRatePref,
  LyricLine,
  LyricStyle,
  MusicalSection,
  Project,
  ProjectFraming,
  ProjectLook,
  ProjectLyrics,
  ShuffleFrequency,
  SongLibraryEntry,
  Take,
  TakeBackground,
  TakeEffectsPatch,
} from '../types';

/**
 * Studio store — Overhaul Wave 2 (lead).
 *
 * PROJECTS are now the unit of work: creative state (track, region,
 * takes, the canonical EDL, shuffle state) lives inside the ACTIVE
 * project and is persisted to disk (src/lib/persistence.ts) — before
 * this, everything was useState-only and a restart lost the whole
 * studio (QA audit F-2). Camera/settings preferences stay global.
 *
 * The flat accessors (track, takes, …) read/write the ACTIVE project.
 * The canonical edit is the frame-based `edl` — the legacy seconds-based
 * timeline was removed in Wave 3 once every screen consumed the EDL.
 */

let idCounter = 0;
function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter}`;
}
const nextProjectId = () => nextId('project');

/**
 * Clean lyrics saved by earlier builds at load time: Whisper bracket
 * tokens ([_BEG_], [_TT_500]) and back-to-back echo-repeat lines are
 * removed from every stored project (the shared cleanup in
 * src/lib/lyrics.ts — the same pass fresh detections get). Only a
 * project whose lyrics actually change gets a new object, so the
 * debounced persist writes the cleaned state back exactly when
 * there was something to clean; the pass is idempotent.
 */
function cleanStoredLyrics(projects: Project[]): Project[] {
  return projects.map((project) => {
    const lyrics = project.lyrics;
    if (!lyrics) return project;
    const lines = cleanDetectedLyrics(lyrics.lines);
    const changed =
      lines.length !== lyrics.lines.length || lines.some((line, i) => line !== lyrics.lines[i]);
    return changed ? { ...project, lyrics: { ...lyrics, lines } } : project;
  });
}

/**
 * Extra Styles removed (Jaizon, 2026-12-24): strip the feature's
 * stored fields from projects/lyrics saved by older builds so they
 * neither crash hydration nor get re-saved. Regular lyrics (lines,
 * style, favorites, offset) are untouched; unknown legacy keys are
 * simply dropped. This is the ONLY place the legacy field names
 * remain in src.
 */
function stripLegacyStyleFields<T extends { lyrics?: ProjectLyrics }>(item: T): T {
  const { extraStyle: _legacyStyle, ...rest } = item as T & { extraStyle?: unknown };
  if (!rest.lyrics) return rest as T;
  const {
    templateId: _legacyTemplate,
    favoriteTemplateIds: _legacyFavorites,
    ...lyrics
  } = rest.lyrics as ProjectLyrics & { templateId?: unknown; favoriteTemplateIds?: unknown };
  return { ...rest, lyrics } as T;
}

/** The same load-time cleanup for song-library entries, plus a
 * shape guard — a malformed entry is dropped, never trusted. */
function cleanStoredLibrary(entries: SongLibraryEntry[] | undefined): SongLibraryEntry[] {
  if (!Array.isArray(entries)) return [];
  const out: SongLibraryEntry[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry.key !== 'string' || typeof entry.uri !== 'string') continue;
    if (!entry.lyrics || !Array.isArray(entry.lyrics.lines)) continue;
    out.push(stripLegacyStyleFields({ ...entry, lyrics: { ...entry.lyrics, lines: cleanDetectedLyrics(entry.lyrics.lines) } }));
  }
  return out;
}

/**
 * Delete media files that a delete action just orphaned. A candidate
 * URI is removed only when NOTHING remaining references it — another
 * project, or the song library (whose whole point is outliving a
 * project) — and deleteOwnedMediaFile additionally guards to the
 * app-owned Documents/takes|tracks folders. Cached thumbnails/peaks
 * for the file go with it. Without this, every deleted project/take
 * leaked its full-size video/audio files for the life of the install.
 */
function cleanupOrphanedMedia(
  candidates: (string | null | undefined)[],
  remainingProjects: Project[],
  remainingLibrary: SongLibraryEntry[],
): void {
  const referenced = new Set<string>();
  for (const project of remainingProjects) {
    if (project.track) referenced.add(project.track.uri);
    if (project.mixMasterSource) referenced.add(project.mixMasterSource.uri);
    for (const take of project.takes) {
      referenced.add(take.uri);
      if (take.background?.uri) referenced.add(take.background.uri);
    }
  }
  for (const entry of remainingLibrary) referenced.add(entry.uri);
  for (const uri of candidates) {
    if (!uri || referenced.has(uri)) continue;
    evictThumbnailsForUri(uri);
    evictTrackPeaks(uri);
    deleteOwnedMediaFile(uri);
  }
}

/**
 * May a player-measured duration be written to the active track?
 * Only when it was measured from THAT track (pass-3 P1): the
 * picker/record players learn durations asynchronously, and a
 * status event from the previous song landing after a switch used
 * to stamp the old song's length onto the new one — region,
 * recording length and shuffle sectioning all read that number.
 * Pure on purpose: the pass-3 tests extract and run this exact
 * function.
 */
export function trackDurationApplies(
  activeTrackUri: string | null | undefined,
  measuredUri: string | null | undefined,
  seconds: number,
): boolean {
  return (
    typeof activeTrackUri === 'string' &&
    activeTrackUri.length > 0 &&
    measuredUri === activeTrackUri &&
    Number.isFinite(seconds) &&
    seconds > 0
  );
}

export function createEmptyProject(name: string): Project {
  const now = Date.now();
  return {
    id: nextProjectId(),
    name,
    createdAt: now,
    updatedAt: now,
    track: null,
    trackRegion: { startSeconds: 0, durationSeconds: null },
    takes: [],
    edl: null,
    lastShuffleSequence: null,
    shuffleFrequency: 'normal',
    cutOn: 'beat',
    watermarkEnabled: true,
  };
}

/**
 * Native recorder quality (Settings → Capture quality). '1080p30' is
 * the default: session-preset steering, no forced device format.
 * The 60fps options make the native engine pin an exact-dimension
 * 60fps device format (with a silent preset fallback when a camera
 * doesn't offer one).
 */
export type CaptureQuality = '1080p30' | '1080p60' | '4k60';

/**
 * Capture-quality merge (Settings simplify, 2026-12-24): ONE preset
 * is the single source of truth. The old trio — Video quality
 * (`resolution`, expo-camera fallback only), Frame rate
 * (`frameRate`, read by nothing) and Capture quality (the native
 * recorder) — answered one question three ways. `resolution` and
 * `frameRate` are now DERIVED from the preset (record.tsx still
 * feeds `resolution` to the fallback CameraView), and their legacy
 * setters map back into the preset, so no caller can re-split them.
 * These prefs are session-only (only haptics persists), so there is
 * no on-disk value to migrate; the mapping below is the migration
 * for any in-memory/legacy pair:
 *   2160p (any fps) → '4k60'    (the only 4K preset)
 *   1080p + 60      → '1080p60'
 *   1080p + 30      → '1080p30'
 *   720p / 480p     → '1080p30' (nearest preset; those resolutions
 *                     only ever steered the fallback recorder and
 *                     never the native one, so they are retired)
 *   frameRate 30 from '4k60' → '1080p30' (no 4K30 preset exists)
 */
export function captureQualityFromLegacy(resolution: VideoQuality, frameRate: FrameRatePref): CaptureQuality {
  if (resolution === '2160p') return '4k60';
  if (resolution === '1080p' && frameRate === 60) return '1080p60';
  return '1080p30';
}

export function legacyFromCaptureQuality(quality: CaptureQuality): {
  resolution: VideoQuality;
  frameRate: FrameRatePref;
} {
  if (quality === '4k60') return { resolution: '2160p', frameRate: 60 };
  if (quality === '1080p60') return { resolution: '1080p', frameRate: 60 };
  return { resolution: '1080p', frameRate: 30 };
}

interface StudioState {
  // ---- Projects ----
  projects: Project[];
  activeProject: Project | null;
  activeProjectId: string | null;
  /** False until the persisted state has been loaded from disk. */
  hydrated: boolean;
  /** True after repeated save failures (e.g. disk full) — edits are
   * only in memory until a save succeeds again. */
  saveFailed: boolean;
  createProject: (name?: string) => string;
  openProject: (id: string) => void;
  deleteProject: (id: string) => void;
  renameProject: (id: string, name: string) => void;
  /** Stamp the active project as exported (called on a successful render). */
  markProjectExported: () => void;

  // ---- Active project: creative state ----
  track: AudioTrack | null;
  takes: Take[];
  /** The canonical edit (frame-based EDL). Null until the first edit exists. */
  edl: Edl | null;
  setEdl: (edl: Edl | null) => void;
  /** Apply a freshly generated edit + record its take sequence (so the next shuffle differs). */
  applyEdl: (edl: Edl, shuffleSequence?: string[]) => void;

  setTrack: (track: AudioTrack | null) => void;
  /**
   * Record a player-measured duration for the track it was measured
   * FROM. `uri` is required (pass-3 P1): a duration is learned
   * asynchronously, and an untagged write landing after a track
   * switch stamped the previous song's length onto the new song.
   * Writes whose uri is not the active track's are dropped.
   */
  setTrackDuration: (seconds: number, uri: string) => void;

  /** The selected part of the track — single source of truth (see AudioRegion). */
  trackRegion: AudioRegion;
  setTrackRegion: (region: AudioRegion) => void;

  addTake: (take: Take) => void;
  removeTake: (takeId: string) => void;
  /** Patch a take in place (rename, measured sync/duration updates…). */
  updateTake: (takeId: string, patch: Partial<Take>) => void;
  /** Set/clear (null = None) the person-masking background on the
   *  given takes, or every take with 'all' — one project patch.
   *  Value form is a plate TEMPLATE: each target take keeps its
   *  own mask/person effect/look (the template's embedded edge/
   *  render never overwrite them), and clearing to None keeps
   *  the stack for when a plate returns. Function form is an
   *  authoritative per-take edit (MaskPanel sliders): the
   *  returned plate's embedded edge/render become that take's
   *  mask/person effect. Prefer applyTakeEffects for new code. */
  applyTakeBackground: (
    takeIds: string[] | 'all',
    background: TakeBackground | null | ((take: Take) => TakeBackground | null),
  ) => void;
  /**
   * Apply one effects-stack patch (background / mask / person
   * effect / look — src/types.ts TakeEffectsPatch) to the given
   * takes or every take with 'all', in one project patch. Absent
   * patch fields keep each take's own layer; explicit null
   * clears that layer (look null = inherit the project look
   * again). This is the apply-to-selected / apply-to-all write
   * path for the whole stack; layers are deep-cloned per take.
   */
  applyTakeEffects: (
    takeIds: string[] | 'all',
    patch: TakeEffectsPatch | ((take: Take) => TakeEffectsPatch),
  ) => void;

  /** Cached phrase/energy analysis of the current track (see analysis.ts). */
  trackSections: MusicalSection[];
  setTrackSections: (sections: MusicalSection[]) => void;

  shuffleFrequency: ShuffleFrequency;
  setShuffleFrequency: (v: ShuffleFrequency) => void;

  /** Effective cut-on mode for the active project — stored values
   *  win; projects saved before drum-onset cutting existed read
   *  as 'beat' (the assumed grid). */
  cutOn: CutOnMode;
  setCutOn: (v: CutOnMode) => void;

  /** Effective watermark flag for the active project — stored values
   *  win; projects saved before the flag existed read as ON. */
  watermarkEnabled: boolean;
  setWatermarkEnabled: (enabled: boolean) => void;

  /** Effective framing for the active project (aspect / person
   *  placement / background fit); unset reads as 9:16 defaults. */
  framing: ProjectFraming;
  /** Patch framing fields (clamped/sanitised) on the active project. */
  setFraming: (patch: Partial<ProjectFraming>) => void;

  /** Keyframe automation tracks for the active project (sparse;
   *  undefined = every param static). */
  keyframes: KeyframeTracks | undefined;
  /** Replace the tracks (sanitised; empty = back to static). */
  setKeyframes: (tracks: KeyframeTracks | undefined) => void;

  /** Effective Auto EQ flag for the active project — stored values
   *  win; projects saved before the flag existed read as ON. When
   *  on, composition builds use the EQ-rendered copy of the song
   *  (harsh frequencies pulled down) once the engine has prepared
   *  it; recording always uses the original. */
  autoEqEnabled: boolean;
  setAutoEqEnabled: (enabled: boolean) => void;

  /** Effective Mix & Master flag for the active project — stored
   *  values win; projects saved before the flag existed read as
   *  OFF (Stage 1 is engine-only; the toggle comes with the Stage 3
   *  screen). When on, composition builds use the dynamically-EQ'd
   *  copy of the song INSTEAD of the Auto EQ copy; recording
   *  always uses the original. */
  mixMasterEnabled: boolean;
  setMixMasterEnabled: (enabled: boolean) => void;

  /** Effective Mix & Master stage settings for the active
   *  project — stored values win; unset reads as both stages ON
   *  at 100%. Only matters while `mixMasterEnabled` is on; the
   *  toggles and intensities come with the Stage 3 screen. */
  mixMasterStages: MixMasterStageSettings;
  setMixMasterStages: (patch: Partial<MixMasterStageSettings>) => void;

  /**
   * The ORIGINAL song this project's track was replaced from, when
   * the Mix & Master render was saved as the track ("Use in
   * project", Stage 4). Null when the track was never replaced —
   * the Mix & Master screen offers "Restore original song" while
   * this is set.
   */
  mixMasterSource: { uri: string; name: string } | null;
  /**
   * Save the processed song as the project's track (Stage 4 "Use in
   * project"): the track becomes the exported processed file, Mix &
   * Master turns off (the processing is baked into the file now),
   * and the original song is recorded in `mixMasterSource` so it
   * can be restored. Deliberately NOT setTrack: the region, the
   * EDL, the takes and the lyrics all carry over — the render is
   * the same song at the exact same length, so every song-time
   * position stays valid.
   */
  applyMixMasterTrack: (processedUri: string, processedFileName: string) => void;
  /** Switch the track back to the recorded original song (Stage 4). No-op when nothing was replaced. */
  restoreMixMasterSource: () => void;

  /** The active project's lyrics (song-frame timed lines + style). */
  lyrics: ProjectLyrics | null;
  /** Effective lyrics visibility — stored value wins; unset reads as
   *  ON when the project has lines, OFF when it has none. */
  lyricsEnabled: boolean;
  setLyricsEnabled: (enabled: boolean) => void;
  /** Replace (or clear, with null) the project's whole lyrics object. */
  setLyrics: (lyrics: ProjectLyrics | null) => void;
  /**
   * Patch one line. A `text` patch without a `words` patch runs the
   * word-timing rule (src/lib/lyrics.ts): same word count keeps the
   * timings word-for-word, a different count drops them.
   */
  updateLyricLine: (lineId: string, patch: Partial<LyricLine>) => void;
  addLyricLine: (line: LyricLine) => void;
  deleteLyricLine: (lineId: string) => void;
  setLyricStyle: (patch: Partial<LyricStyle>) => void;
  /** Heart/unheart a font in the Style tab picker (per-project favorite). */
  toggleFavoriteLyricFont: (fontId: string) => void;
  /** Heart/unheart an animation in the Style tab picker (per-project favorite). */
  toggleFavoriteLyricAnimation: (animationId: string) => void;
  /** Shift every line (and its words) by a frame delta. */
  shiftAllLyrics: (frames: number) => void;
  /** The active lyrics' fine offset in frames (0 when unset) — the
   * Lyrics panel's drag bar; applied at render time only. */
  lyricsOffsetFrames: number;
  /** Store the fine offset (clamped to ±90 frames). */
  setLyricsOffset: (frames: number) => void;
  /** The song library: songs with the lyrics fixed for them. */
  songLibrary: SongLibraryEntry[];
  /** Use a library song as the active project's track, lyrics included. */
  applyLibrarySong: (entry: SongLibraryEntry) => void;
  /** Remove a song from the library. */
  deleteSongLibraryEntry: (key: string) => void;

  /**
   * The active project's EFFECTIVE video look — the stored look when
   * one was chosen, otherwise Original (no grade — the Auto Enhance
   * auto-apply was removed 2026-11-13). Resolve it with
   * resolveLookParams (src/lib/looks.ts) wherever a request is built.
   */
  look: ProjectLook;
  /** Store a look on the active project (preset pick, intensity,
   *  slider overrides) — the grade takes INHERIT when they carry
   *  no look of their own (Take.look via applyTakeEffects). */
  setProjectLook: (look: ProjectLook) => void;

  // ---- Global camera + settings preferences ----
  facing: CameraType;
  setFacing: (f: CameraType | ((current: CameraType) => CameraType)) => void;
  torch: boolean;
  setTorch: (v: boolean | ((current: boolean) => boolean)) => void;
  mirror: boolean;
  setMirror: (v: boolean | ((current: boolean) => boolean)) => void;
  zoom: number;
  setZoom: (v: number | ((current: number) => number)) => void;
  countdown: CountdownSeconds;
  setCountdown: (v: CountdownSeconds) => void;
  /** Derived from captureQuality (fallback CameraView quality). */
  resolution: VideoQuality;
  /** Legacy setter: maps into the capture-quality preset. */
  setResolution: (v: VideoQuality) => void;
  /** Derived from captureQuality. */
  frameRate: FrameRatePref;
  /** Legacy setter: maps into the capture-quality preset. */
  setFrameRate: (v: FrameRatePref) => void;
  /** The one capture preset (resolution + fps). Settings' only
   *  quality control; exportQuality stays distinct (export tier). */
  captureQuality: CaptureQuality;
  setCaptureQuality: (v: CaptureQuality) => void;
  /** Native recorder stabilization: ON = the connection's .auto mode. */
  stabilization: boolean;
  setStabilization: (v: boolean | ((current: boolean) => boolean)) => void;
  /** Lock exposure + white balance for the duration of each take. */
  lockExposureWhileRecording: boolean;
  setLockExposureWhileRecording: (v: boolean | ((current: boolean) => boolean)) => void;
  gridOverlay: boolean;
  setGridOverlay: (v: boolean | ((current: boolean) => boolean)) => void;
  levelGuide: boolean;
  setLevelGuide: (v: boolean | ((current: boolean) => boolean)) => void;
  audioOffsetMs: number;
  setAudioOffsetMs: (v: number) => void;
  countInBeats: CountInBeats;
  setCountInBeats: (v: CountInBeats) => void;
  metronome: boolean;
  setMetronome: (v: boolean | ((current: boolean) => boolean)) => void;
  /** Haptic feedback (Settings > Feedback). Default ON, persisted
   * in PersistedProjects prefs.haptics; mirrored into the
   * src/lib/haptics.ts module flag. */
  hapticsEnabled: boolean;
  setHapticsEnabled: (v: boolean) => void;
  /** Preview quality mode (Settings → Preview quality). Preview
   *  only — exports always render full quality. Persisted in
   *  prefs.previewQuality; mirrored into src/lib/previewQuality.ts
   *  + the native adaptive controller. */
  previewQualityMode: PreviewQualityMode;
  setPreviewQualityMode: (v: PreviewQualityMode) => void;
  autosave: boolean;
  setAutosave: (v: boolean | ((current: boolean) => boolean)) => void;
  exportQuality: ExportQualityPref;
  setExportQuality: (v: ExportQualityPref) => void;
  /**
   * Export file-size target in MB (0 = off). Applies to the TikTok /
   * Balanced / Small tiers; stored like exportQuality.
   */
  exportTargetSizeMB: number;
  setExportTargetSizeMB: (v: number) => void;
  /**
   * Auto volume: normalize the song to the platform loudness
   * (−14 LUFS) inside the composition. Default ON; the toggle lives
   * on the Export screen and rides both preview and export requests.
   */
  autoVolume: boolean;
  setAutoVolume: (v: boolean | ((current: boolean) => boolean)) => void;
}

const StudioContext = createContext<StudioState | null>(null);

/**
 * Context split (perf audit 2026-12-24, P1): the mega-context value
 * changes identity on ANY state change, re-rendering every consumer.
 * Two narrower contexts ride alongside it (same provider, same
 * values — useStudio() is unchanged for existing screens):
 *  - Actions: every callback is identity-stable, so this value
 *    NEVER changes after mount; dispatch-only components using
 *    useStudioActions() never re-render for state changes.
 *  - Settings: global camera/export prefs only; useStudioSettings()
 *    consumers (the Settings tab) re-render only when a pref flips,
 *    not on every project patch / lyric slider tick.
 */
export type StudioActions = Pick<StudioState, 'createProject' | 'openProject' | 'deleteProject' | 'renameProject' | 'markProjectExported' | 'setEdl' | 'applyEdl' | 'setTrack' | 'setTrackDuration' | 'setTrackRegion' | 'addTake' | 'removeTake' | 'updateTake' | 'applyTakeBackground' | 'applyTakeEffects' | 'setTrackSections' | 'setShuffleFrequency' | 'setCutOn' | 'setWatermarkEnabled' | 'setAutoEqEnabled' | 'setMixMasterEnabled' | 'setMixMasterStages' | 'applyMixMasterTrack' | 'restoreMixMasterSource' | 'setLyricsEnabled' | 'setLyrics' | 'updateLyricLine' | 'addLyricLine' | 'deleteLyricLine' | 'setLyricStyle' | 'toggleFavoriteLyricFont' | 'toggleFavoriteLyricAnimation' | 'shiftAllLyrics' | 'setLyricsOffset' | 'applyLibrarySong' | 'deleteSongLibraryEntry' | 'setProjectLook' | 'setFacing' | 'setTorch' | 'setMirror' | 'setZoom' | 'setCountdown' | 'setResolution' | 'setFrameRate' | 'setCaptureQuality' | 'setStabilization' | 'setLockExposureWhileRecording' | 'setGridOverlay' | 'setLevelGuide' | 'setAudioOffsetMs' | 'setCountInBeats' | 'setMetronome' | 'setHapticsEnabled' | 'setPreviewQualityMode' | 'setAutosave' | 'setExportQuality' | 'setExportTargetSizeMB' | 'setAutoVolume'>;
export type StudioSettings = Pick<StudioState, 'facing' | 'setFacing' | 'torch' | 'setTorch' | 'mirror' | 'setMirror' | 'zoom' | 'setZoom' | 'countdown' | 'setCountdown' | 'resolution' | 'setResolution' | 'frameRate' | 'setFrameRate' | 'captureQuality' | 'setCaptureQuality' | 'stabilization' | 'setStabilization' | 'lockExposureWhileRecording' | 'setLockExposureWhileRecording' | 'gridOverlay' | 'setGridOverlay' | 'levelGuide' | 'setLevelGuide' | 'audioOffsetMs' | 'setAudioOffsetMs' | 'countInBeats' | 'setCountInBeats' | 'metronome' | 'setMetronome' | 'hapticsEnabled' | 'setHapticsEnabled' | 'previewQualityMode' | 'setPreviewQualityMode' | 'autosave' | 'setAutosave' | 'exportQuality' | 'setExportQuality' | 'exportTargetSizeMB' | 'setExportTargetSizeMB' | 'autoVolume' | 'setAutoVolume'>;
const StudioActionsContext = createContext<StudioActions | null>(null);
const StudioSettingsContext = createContext<StudioSettings | null>(null);

const EMPTY_TAKES: Take[] = [];
const EMPTY_TRACK_REGION: AudioRegion = { startSeconds: 0, durationSeconds: null };

export function StudioProvider({ children }: { children: ReactNode }) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [songLibrary, setSongLibrary] = useState<SongLibraryEntry[]>([]);

  // Transient (never persisted): the track analysis cache.
  const [trackSections, setTrackSections] = useState<MusicalSection[]>([]);

  // Global preferences.
  const [facing, setFacing] = useState<CameraType>('back');
  const [torch, setTorch] = useState(false);
  const [mirror, setMirror] = useState(true);
  const [zoom, setZoom] = useState(0);
  // Timer defaults OFF (Jaizon, device test 2026-11-08).
  const [countdown, setCountdown] = useState<CountdownSeconds>(0);
  // One capture preset; resolution/frameRate derive from it (see
  // captureQualityFromLegacy). Default unchanged: 1080p · 30fps.
  const [captureQuality, setCaptureQuality] = useState<CaptureQuality>('1080p30');
  const { resolution, frameRate } = legacyFromCaptureQuality(captureQuality);
  const setResolution = useCallback((v: VideoQuality) => {
    setCaptureQuality((current) => captureQualityFromLegacy(v, legacyFromCaptureQuality(current).frameRate));
  }, []);
  const setFrameRate = useCallback((v: FrameRatePref) => {
    // No 4K30 preset: 30fps lands on 1080p30; 60fps keeps 4K if set.
    setCaptureQuality((current) => (v === 30 ? '1080p30' : current === '4k60' ? '4k60' : '1080p60'));
  }, []);
  // Capture enhancements (Balanced quality update): stabilization
  // auto-on, exposure locked while a take records — both default ON
  // and auto-applied; Settings turns them off.
  const [stabilization, setStabilization] = useState(true);
  const [lockExposureWhileRecording, setLockExposureWhileRecording] = useState(true);
  const [gridOverlay, setGridOverlay] = useState(false);
  const [levelGuide, setLevelGuide] = useState(false);
  const [audioOffsetMs, setAudioOffsetMsState] = useState(0);
  // Count-in defaults OFF too (device test 2026-11-08).
  const [countInBeats, setCountInBeats] = useState<CountInBeats>(0);
  const [metronome, setMetronome] = useState(false);
  // Haptic feedback: default ON (iOS-native expectation; the
  // Settings toggle is the escape hatch). Unlike the neighbouring
  // session-only prefs this one persists (prefs.haptics) — a
  // toggle that resets every launch is a broken promise.
  const [hapticsEnabled, setHapticsEnabledState] = useState(true);
  const setHapticsEnabled = useCallback((v: boolean) => {
    setHapticsEnabledState(v);
    // Synchronous module-flag sync so flipping the toggle ON can
    // fire its proof tap immediately (settings.tsx).
    setHapticsEnabledFlag(v);
  }, []);
  useEffect(() => {
    setHapticsEnabledFlag(hapticsEnabled);
  }, [hapticsEnabled]);
  // Preview quality: default Auto, persisted like haptics (a
  // Performance choice that resets every launch would cook the
  // phone it was meant to protect).
  const [previewQualityMode, setPreviewQualityModeState] =
    useState<PreviewQualityMode>('auto');
  const setPreviewQualityMode = useCallback((v: PreviewQualityMode) => {
    setPreviewQualityModeState(v);
    setPreviewQualityModeStore(v);
  }, []);
  const [autosave, setAutosave] = useState(true);
  const [exportQuality, setExportQuality] = useState<ExportQualityPref>('balanced');
  const [exportTargetSizeMB, setExportTargetSizeMB] = useState(0);
  const [autoVolume, setAutoVolume] = useState(true);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? null,
    [projects, activeProjectId],
  );
  // Callbacks patch "the active project" without taking it as a
  // dependency; the ref is synced in an effect (never during render).
  const activeProjectRef = useRef<Project | null>(null);
  const lastRegionWriteRef = useRef<{ id: string | null; region: AudioRegion } | null>(null);
  useEffect(() => {
    activeProjectRef.current = activeProject;
  }, [activeProject]);
  // Same pattern for the project list / library: openProject and
  // deleteProject read them at tap time through refs so the
  // callbacks themselves stay identity-stable (actions context).
  const projectsRef = useRef<Project[]>([]);
  useEffect(() => {
    projectsRef.current = projects;
  }, [projects]);
  const songLibraryRef = useRef<SongLibraryEntry[]>([]);
  useEffect(() => {
    songLibraryRef.current = songLibrary;
  }, [songLibrary]);

  // ---- Hydrate from disk once; guarantee at least one project exists
  // so the studio always opens onto something real. ----
  useEffect(() => {
    let alive = true;
    void (async () => {
      // Belt-and-braces over the sanitised load (persistence.ts): if
      // anything in hydration throws anyway, fall through to a fresh
      // project and ALWAYS mark hydrated — previously a throw here
      // was an unhandled rejection that left `hydrated` false (and
      // persistence disabled) for the whole session.
      let loaded: Awaited<ReturnType<typeof loadProjects>> = null;
      try {
        loaded = await loadProjects();
      } catch {
        loaded = null;
      }
      if (!alive) return;
      try {
      // Persisted haptics pref reaches the module flag on start,
      // whether or not any projects survived hydration.
      if (typeof loaded?.prefs?.haptics === 'boolean') {
        setHapticsEnabled(loaded.prefs.haptics);
      }
      if (loaded?.prefs?.previewQuality) {
        setPreviewQualityMode(loaded.prefs.previewQuality);
      }
      if (loaded && loaded.projects.length > 0) {
        const cleaned = cleanStoredLyrics(loaded.projects).map(stripLegacyStyleFields);
        setProjects(cleaned);
        setSongLibrary(cleanStoredLibrary(loaded.songLibrary));
        setActiveProjectId(
          loaded.activeProjectId && loaded.projects.some((p) => p.id === loaded.activeProjectId)
            ? loaded.activeProjectId
            : loaded.projects[0].id,
        );
      } else {
        const first = createEmptyProject('My first project');
        setProjects([first]);
        setActiveProjectId(first.id);
      }
      } catch {
        if (!alive) return;
        const first = createEmptyProject('My first project');
        setProjects([first]);
        setActiveProjectId(first.id);
      }
      if (alive) setHydrated(true);
    })();
    return () => {
      alive = false;
    };
  }, [setHapticsEnabled, setPreviewQualityMode]);

  // ---- Persist (debounced) whenever projects change after hydration. ----
  // Save failures are tracked, not swallowed: after 2 consecutive
  // failures `saveFailed` flips (screens can warn; VoiceOver hears
  // it once) and every later change retries the save. A success
  // clears the streak. Backgrounding flushes immediately so the
  // last 400ms of edits are not lost to a kill.
  const [saveFailed, setSaveFailed] = useState(false);
  const saveFailStreak = useRef(0);
  const latestPersisted = useRef<PersistedProjects | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushSave = useCallback(() => {
    const snapshot = latestPersisted.current;
    if (!snapshot) return;
    void saveProjects(snapshot)
      .then((ok) => {
        if (ok) {
          saveFailStreak.current = 0;
          setSaveFailed(false);
        } else {
          saveFailStreak.current += 1;
          if (saveFailStreak.current === 2) {
            setSaveFailed(true);
            announce('Your projects could not be saved. Check available storage.');
          }
        }
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (!hydrated) return;
    latestPersisted.current = {
      version: 1,
      projects,
      activeProjectId,
      songLibrary,
      prefs: { haptics: hapticsEnabled, previewQuality: previewQualityMode },
    };
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(flushSave, 400);
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
  }, [projects, activeProjectId, songLibrary, hapticsEnabled, previewQualityMode, hydrated, flushSave]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'background' || next === 'inactive') flushSave();
    });
    return () => sub.remove();
  }, [flushSave]);

  /** Patch the active project immutably + stamp updatedAt. */
  const patchActiveProject = useCallback((patch: Partial<Project>) => {
    setProjects((current) => {
      const id = activeProjectRef.current?.id;
      if (!id) return current;
      return current.map((p) => (p.id === id ? { ...p, ...patch, updatedAt: Date.now() } : p));
    });
  }, []);

  /**
   * Functional variant: the patch is computed from the LATEST project
   * inside the state updater, not from activeProjectRef (synced in an
   * effect, so it lags one commit). Take writes use this — a manual
   * syncAdjustFrames nudge and an automatic sync measurement landing in
   * the same commit window must merge, never clobber each other
   * (docs/audits/sync-robustness.md).
   */
  const patchActiveProjectFn = useCallback((fn: (project: Project) => Partial<Project>) => {
    setProjects((current) => {
      const id = activeProjectRef.current?.id;
      if (!id) return current;
      return current.map((p) => (p.id === id ? { ...p, ...fn(p), updatedAt: Date.now() } : p));
    });
  }, []);

  // ---- Project management ----
  const createProject = useCallback((name?: string) => {
    const project = createEmptyProject(name?.trim() || 'Untitled project');
    setProjects((current) => [project, ...current]);
    setActiveProjectId(project.id);
    setTrackSections([]);
    return project.id;
  }, []);

  const openProject = useCallback((id: string) => {
    if (!projectsRef.current.some((p) => p.id === id)) return;
    setActiveProjectId(id);
    setTrackSections([]);
  }, []);

  const deleteProject = useCallback((id: string) => {
    const current = projectsRef.current;
    const deleted = current.find((p) => p.id === id);
    const next = current.filter((p) => p.id !== id);
    setProjects(next);
    if (activeProjectRef.current?.id === id) {
      setActiveProjectId(next[0]?.id ?? null);
      setTrackSections([]);
    }
    if (deleted) {
      cleanupOrphanedMedia(
        [
          deleted.track?.uri,
          deleted.mixMasterSource?.uri,
          ...deleted.takes.flatMap((t) => [t.uri, t.background?.uri]),
        ],
        next,
        songLibraryRef.current,
      );
    }
  }, []);

  const renameProject = useCallback((id: string, name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setProjects((current) => current.map((p) => (p.id === id ? { ...p, name: trimmed, updatedAt: Date.now() } : p)));
  }, []);

  const markProjectExported = useCallback(() => {
    patchActiveProject({ exportedAt: Date.now() });
  }, [patchActiveProject]);

  // ---- Active-project creative state (legacy-compatible accessors) ----
  const track = activeProject?.track ?? null;
  // Narrow deps (perf audit P1): keying these on the whole
  // activeProject object recomputed them on every patch; the
  // stored sub-objects keep identity across unrelated patches.
  const storedTakes = activeProject?.takes;
  const takes = useMemo(() => storedTakes ?? EMPTY_TAKES, [storedTakes]);
  const storedTrackRegion = activeProject?.trackRegion;
  const trackRegion = useMemo(
    () => storedTrackRegion ?? EMPTY_TRACK_REGION,
    [storedTrackRegion],
  );
  const edl = activeProject?.edl ?? null;
  const shuffleFrequency = activeProject?.shuffleFrequency ?? 'normal';
  const cutOn = activeProject?.cutOn ?? 'beat';

  const setEdl = useCallback(
    (next: Edl | null) => patchActiveProject({ edl: next }),
    [patchActiveProject],
  );

  const applyEdl = useCallback(
    (next: Edl, shuffleSequence?: string[]) =>
      patchActiveProject({
        edl: next,
        lastShuffleSequence: shuffleSequence ?? activeProjectRef.current?.lastShuffleSequence ?? null,
      }),
    [patchActiveProject],
  );

  const setTrack = useCallback(
    (next: AudioTrack | null) => {
      patchActiveProject({
        track: next,
        trackRegion: { startSeconds: 0, durationSeconds: null },
        lastShuffleSequence: null,
        // Lyrics are timed against THIS song's clock — a new song
        // invalidates them, so they clear with the track.
        lyrics: undefined,
        lyricsEnabled: undefined,
      });
      setTrackSections([]);
      // Auto EQ warm-up: start analyzing/rendering the new song in
      // the background so the processed copy is ready when the
      // editor/export screens build their compositions. Fire and
      // forget — if it never lands, compositions use the original.
      warmUpEqSong(next?.uri);
      // Drum-onset warm-up, only when this project actually cuts on
      // drums: a beat-grid project must not pay a full-track decode
      // for onsets it will never use. (Switching cut-on later warms
      // up in setCutOn.) Fire and forget — no onsets, beat grid.
      if (next?.uri && (activeProjectRef.current?.cutOn ?? 'beat') !== 'beat') {
        warmUpDrumOnsets(next.uri);
      }
      },
    [patchActiveProject],
  );

  const setTrackDuration = useCallback(
    (seconds: number, uri: string) => {
      const current = activeProjectRef.current;
      // URI-tag guard (pass-3 P1): drop a measurement that belongs
      // to a song the user has already switched away from.
      if (!current?.track || !trackDurationApplies(current.track.uri, uri, seconds)) return;
      if (current.track.durationSeconds && Math.abs(current.track.durationSeconds - seconds) <= 0.5) return;
      patchActiveProject({ track: { ...current.track, durationSeconds: seconds } });
    },
    [patchActiveProject],
  );

  const setTrackRegion = useCallback(
    (region: AudioRegion) => {
      // Single write choke point for the chop: quantize to the 0.1s
      // grid here (src/lib/audioRegion.ts) so every writer — drag,
      // steppers, tap-centre — stores clean tenths. durationSeconds
      // null ("to the end of the track") stays null, which is also
      // how a non-tenth true track end stays exact. Loaded old
      // projects are NOT requantized (persistence keeps raw floats);
      // they snap to the grid on their next region write.
      const next = {
        startSeconds: Math.max(0, quantizeRegionSeconds(region.startSeconds)),
        durationSeconds:
          region.durationSeconds === null
            ? null
            : Math.max(MIN_REGION_SECONDS, quantizeRegionSeconds(region.durationSeconds)),
      };
      // Equality guard (perf): drag/stepper writers fire far more
      // often than the 0.1s grid changes. Rewriting the same region
      // minted a new project object (context value + preview rebuild
      // downstream) and dropped the sampled section table for a
      // region that had not moved — skip both when nothing changed.
      // An absent stored region reads as EMPTY_TRACK_REGION, so
      // writing the default over it is also a no-op.
      // activeProjectRef lags one commit; a same-tick write-back to
      // the stored value must not be dropped, so the last write we
      // issued (per project) is the comparison base when present.
      const lastWrite = lastRegionWriteRef.current;
      const stored =
        lastWrite && lastWrite.id === activeProjectRef.current?.id
          ? lastWrite.region
          : (activeProjectRef.current?.trackRegion ?? EMPTY_TRACK_REGION);
      if (
        stored.startSeconds === next.startSeconds &&
        stored.durationSeconds === next.durationSeconds
      ) {
        return;
      }
      lastRegionWriteRef.current = { id: activeProjectRef.current?.id ?? null, region: next };
      patchActiveProject({ trackRegion: next });
      // Region changed — any sampled section table belongs to the old region.
      setTrackSections([]);
    },
    [patchActiveProject],
  );

  const setShuffleFrequency = useCallback(
    (v: ShuffleFrequency) => patchActiveProject({ shuffleFrequency: v }),
    [patchActiveProject],
  );

  const setCutOn = useCallback(
    (v: CutOnMode) => {
      patchActiveProject({ cutOn: v });
      // Choosing a drum cut-on is the moment the analysis becomes
      // needed — warm it now so the first drum shuffle finds the
      // onsets ready instead of falling back to the beat.
      const uri = activeProjectRef.current?.track?.uri;
      if (v !== 'beat' && uri) warmUpDrumOnsets(uri);
    },
    [patchActiveProject],
  );

  // The persisted field is optional (older projects predate it); the
  // effective value defaults to ON when it was never set.
  const watermarkEnabled = activeProject?.watermarkEnabled ?? true;

  const setWatermarkEnabled = useCallback(
    (enabled: boolean) => patchActiveProject({ watermarkEnabled: enabled }),
    [patchActiveProject],
  );

  // Narrow dep (perf): effectiveFraming reads only project.framing,
  // and that sub-object keeps identity across unrelated patches —
  // keying on the whole activeProject minted a new framing object
  // on EVERY patch, which rebuilt the editor/export preview
  // requests (both memo on studio.framing) for unrelated edits.
  const storedFraming = activeProject?.framing;
  const framing = useMemo(() => sanitizeFraming(storedFraming), [storedFraming]);
  const setFraming = useCallback(
    (patch: Partial<ProjectFraming>) =>
      patchActiveProjectFn((current) => ({
        framing: sanitizeFraming({ ...effectiveFraming(current), ...patch }),
      })),
    [patchActiveProjectFn],
  );

  // Narrow dep, same discipline as framing above: sanitising is
  // only needed when the stored tracks themselves change.
  const storedKeyframes = activeProject?.keyframes;
  const keyframes = useMemo(
    () => sanitizeKeyframeTracks(storedKeyframes),
    [storedKeyframes],
  );
  const setKeyframes = useCallback(
    (tracks: KeyframeTracks | undefined) =>
      patchActiveProject({ keyframes: sanitizeKeyframeTracks(tracks) }),
    [patchActiveProject],
  );

  // Auto EQ, same shape as the watermark flag: the persisted field
  // is optional and the effective value defaults to ON.
  const autoEqEnabled = activeProject?.autoEqEnabled ?? true;

  const setAutoEqEnabled = useCallback(
    (enabled: boolean) => patchActiveProject({ autoEqEnabled: enabled }),
    [patchActiveProject],
  );

  // Mix & Master, same shape as the Auto EQ flag — except the
  // effective value defaults to OFF (Stage 1 is engine-only).
  const mixMasterEnabled = activeProject?.mixMasterEnabled ?? false;

  const setMixMasterEnabled = useCallback(
    (enabled: boolean) => patchActiveProject({ mixMasterEnabled: enabled }),
    [patchActiveProject],
  );

  // Mix & Master stage settings (Stage 2): the resolved set for
  // the active project — stored partial values merged over the
  // defaults (both stages ON at 100%). The setter patches the
  // stored object, so a toggle/intensity change re-renders the
  // processed song (the native cache key includes the settings).
  // Memoized on the stored settings: resolving inline minted a new
  // object every provider render, which alone invalidated the
  // context value (and every downstream memo keyed on it).
  const storedMixMasterStages = activeProject?.mixMasterStages;
  const mixMasterStages = useMemo(
    () => resolveMixMasterStageSettings(storedMixMasterStages),
    [storedMixMasterStages],
  );

  const setMixMasterStages = useCallback(
    (patch: Partial<MixMasterStageSettings>) => {
      const current = resolveMixMasterStageSettings(activeProjectRef.current?.mixMasterStages);
      patchActiveProject({ mixMasterStages: { ...current, ...patch } });
    },
    [patchActiveProject],
  );

  // Mix & Master Stage 4: the original song this project's track
  // was replaced from ("Use in project"). Null = never replaced.
  const mixMasterSource = activeProject?.mixMasterSource ?? null;

  const applyMixMasterTrack = useCallback(
    (processedUri: string, processedFileName: string) => {
      const current = activeProjectRef.current;
      const track = current?.track;
      if (!track) return;
      patchActiveProject(
        mixMasterUseInProjectPatch(
          track,
          processedUri,
          processedFileName,
          current.mixMasterSource ?? null,
        ),
      );
    },
    [patchActiveProject],
  );

  const restoreMixMasterSource = useCallback(() => {
    const current = activeProjectRef.current;
    const source = current?.mixMasterSource;
    const track = current?.track;
    if (!source || !track) return;
    patchActiveProject(mixMasterRestoreOriginalPatch(source, track.durationSeconds));
  }, [patchActiveProject]);

  // ---- Lyrics (song-frame timed; see src/lib/lyrics.ts) ----
  const lyrics = activeProject?.lyrics ?? null;
  const lyricsEnabled = activeProject?.lyricsEnabled ?? ((activeProject?.lyrics?.lines.length ?? 0) > 0);

  const setLyricsEnabled = useCallback(
    (enabled: boolean) => patchActiveProject({ lyricsEnabled: enabled }),
    [patchActiveProject],
  );

  /** Patch the lyrics object, keeping lines sorted by start frame.
   * Every lyric change also refreshes the song-library entry for
   * the active track, so the fixed lyrics follow the song into
   * future projects (the library's whole point). Event-driven on
   * purpose — no state is ever set from an effect for this. */
  const patchLyrics = useCallback(
    (next: ProjectLyrics | null) => {
      const sorted = next ? { ...next, lines: sortLyricLines(next.lines) } : null;
      patchActiveProject({ lyrics: sorted ?? undefined });
      const track = activeProjectRef.current?.track;
      // The library only ever stores lyrics with real words: an
      // annotation-only result ([upbeat music], …) must never
      // overwrite the song's good saved lyrics for future
      // projects. The project itself still updates above — this
      // guards only the library write.
      if (sorted && sorted.lines.length > 0 && track && lyricLinesHaveRealWords(sorted.lines)) {
        setSongLibrary((current) => {
          const existing = findSongLibraryEntry(current, track.name, track.durationSeconds);
          if (
            existing &&
            existing.uri === track.uri &&
            JSON.stringify(existing.lyrics) === JSON.stringify(sorted)
          ) {
            return current;
          }
          return upsertSongLibraryEntry(current, {
            name: track.name,
            uri: track.uri,
            durationSeconds: track.durationSeconds,
            lyrics: sorted,
            now: Date.now(),
          });
        });
      }
    },
    [patchActiveProject],
  );

  const setLyrics = useCallback(
    (next: ProjectLyrics | null) => patchLyrics(next),
    [patchLyrics],
  );

  const updateLyricLine = useCallback(
    (lineId: string, patch: Partial<LyricLine>) => {
      const current = activeProjectRef.current?.lyrics;
      if (!current) return;
      patchLyrics({
        ...current,
        lines: current.lines.map((line) => {
          if (line.id !== lineId) return line;
          const { text: rawText, words: rawWords, ...rest } = patch;
          // Lyric text committed by hand gets the same profanity
          // respelling as detected text (Jaizon's clean versions).
          const text = rawText !== undefined ? respellLyricProfanity(rawText) : undefined;
          const words =
            rawWords !== undefined
              ? rawWords.map((w) => {
                  const respelled = respellLyricProfanity(w.text);
                  return respelled === w.text ? w : { ...w, text: respelled };
                })
              : undefined;
          let next: LyricLine = { ...line, ...rest };
          if (text !== undefined) {
            // A text patch WITH an explicit words patch applies both
            // verbatim (split/merge build their words themselves);
            // a text patch alone runs the redistribution rule (same
            // word count keeps the timings, different count drops).
            next = words !== undefined ? { ...next, text, words } : retimeLineWordsForText(next, text);
          } else if (words !== undefined) {
            next = { ...next, words };
          }
          // Frame sanity: a line always spans at least one frame.
          return { ...next, endFrame: Math.max(next.endFrame, next.startFrame + 1) };
        }),
      });
    },
    [patchLyrics],
  );

  const addLyricLine = useCallback(
    (line: LyricLine) => {
      const current = activeProjectRef.current?.lyrics;
      if (!current) return;
      const text = respellLyricProfanity(line.text);
      const words = line.words?.map((w) => {
        const respelled = respellLyricProfanity(w.text);
        return respelled === w.text ? w : { ...w, text: respelled };
      });
      patchLyrics({
        ...current,
        lines: [...current.lines, { ...line, text, ...(words ? { words } : {}) }],
      });
    },
    [patchLyrics],
  );

  const deleteLyricLine = useCallback(
    (lineId: string) => {
      const current = activeProjectRef.current?.lyrics;
      if (!current) return;
      patchLyrics({ ...current, lines: current.lines.filter((l) => l.id !== lineId) });
    },
    [patchLyrics],
  );

  const setLyricStyle = useCallback(
    (patch: Partial<LyricStyle>) => {
      const current = activeProjectRef.current?.lyrics;
      if (!current) return;
      patchLyrics({ ...current, style: { ...current.style, ...patch } });
    },
    [patchLyrics],
  );

  const shiftAllLyrics = useCallback(
    (frames: number) => {
      const current = activeProjectRef.current?.lyrics;
      if (!current || frames === 0) return;
      patchLyrics({ ...current, lines: shiftLyricLines(current.lines, frames) });
    },
    [patchLyrics],
  );

  /** Toggle one id in a favorites list (add if absent, remove if present). */
  const toggleFavoriteLyricFont = useCallback(
    (fontId: string) => {
      const current = activeProjectRef.current?.lyrics;
      if (!current) return;
      const favs = current.favoriteFontIds ?? [];
      patchLyrics({
        ...current,
        favoriteFontIds: favs.includes(fontId) ? favs.filter((f) => f !== fontId) : [...favs, fontId],
      });
    },
    [patchLyrics],
  );

  const toggleFavoriteLyricAnimation = useCallback(
    (animationId: string) => {
      const current = activeProjectRef.current?.lyrics;
      if (!current) return;
      const favs = current.favoriteAnimationIds ?? [];
      patchLyrics({
        ...current,
        favoriteAnimationIds: favs.includes(animationId)
          ? favs.filter((f) => f !== animationId)
          : [...favs, animationId],
      });
    },
    [patchLyrics],
  );

  // ---- Lyric fine offset + song library ----
  const lyricsOffsetFrames = activeProject?.lyrics?.offsetFrames ?? 0;

  const setLyricsOffset = useCallback(
    (frames: number) => {
      const current = activeProjectRef.current?.lyrics;
      if (!current) return;
      const clamped = Math.max(-90, Math.min(90, Math.round(frames)));
      patchLyrics({ ...current, offsetFrames: clamped });
    },
    [patchLyrics],
  );

  const applyLibrarySong = useCallback(
    (entry: SongLibraryEntry) => {
      setTrack({
        uri: entry.uri,
        name: entry.name,
        ...(entry.durationSeconds !== undefined ? { durationSeconds: entry.durationSeconds } : {}),
      });
      patchActiveProject({ lyrics: entry.lyrics, lyricsEnabled: true });
    },
    [patchActiveProject, setTrack],
  );

  const deleteSongLibraryEntry = useCallback(
    (key: string) => {
      const deleted = songLibrary.find((e) => e.key === key);
      const next = removeSongLibraryEntry(songLibrary, key);
      setSongLibrary(next);
      if (deleted) cleanupOrphanedMedia([deleted.uri], projects, next);
    },
    [projects, songLibrary],
  );

  // A known song brings its lyrics back: when the active project's
  // track matches a library entry and the project has no lyrics of
  // its own yet, attach the saved ones. Runs after setTrack (which
  // clears lyrics for the new song) and on project switches. The
  // patch lands through an async boundary, mirroring hydration —
  // state is never set synchronously from an effect here.
  useEffect(() => {
    if (!hydrated) return;
    const project = activeProject;
    if (!project?.track || project.lyrics !== undefined) return;
    const entry = findSongLibraryEntry(songLibrary, project.track.name, project.track.durationSeconds);
    if (!entry) return;
    let alive = true;
    void (async () => {
      if (alive) patchActiveProject({ lyrics: entry.lyrics, lyricsEnabled: true });
    })();
    return () => {
      alive = false;
    };
  }, [hydrated, activeProject, songLibrary, patchActiveProject]);

  // ---- Video look (per-project grade; see src/lib/looks.ts) ----
  // The EFFECTIVE look is exposed (stored value wins, otherwise
  // Original — no grade) so the Editor and Export always agree;
  // writes go through patchActiveProject like every creative field,
  // and — unlike lyrics — a track change does NOT clear it.
  // Same identity fix as mixMasterStages: effectiveLook mints a new
  // object per call, so key it on the stored look only — an
  // unrelated patch (lyric tick, rename) must not rebuild the
  // editor's resolved look / preview request.
  const storedLook = activeProject?.look;
  const look = useMemo(
    () => effectiveLook(storedLook ? { look: storedLook } : null),
    [storedLook],
  );

  const setProjectLook = useCallback(
    (next: ProjectLook) => patchActiveProject({ look: next }),
    [patchActiveProject],
  );

  const addTake = useCallback(
    (take: Take) => {
      patchActiveProjectFn((current) => {
        // Stable "Take N" numbering: assign the next sequence number so
        // deleting a take never renumbers the survivors.
        const withSeq: Take =
          take.seq !== undefined
            ? take
            : { ...take, seq: current.takes.reduce((max, t) => Math.max(max, t.seq ?? 0), 0) + 1 };
        return { takes: [withSeq, ...current.takes] };
      });
      // Mask precompute trigger: only when the take arrives with
      // a background already enabled (see src/lib/personMasks.ts).
      onTakeAddedForMasks(take);
    },
    [patchActiveProjectFn],
  );

  const updateTake = useCallback(
    (takeId: string, patch: Partial<Take>) => {
      patchActiveProjectFn((current) => ({ takes: patchTakeInList(current.takes, takeId, patch) }));
    },
    [patchActiveProjectFn],
  );

  // One write path for the whole per-take effects stack
  // (background / mask / person effect / look). The patch is
  // applied inside the state updater from the LATEST takes, so
  // a sync measurement landing in the same commit window merges
  // instead of clobbering (patchActiveProjectFn's contract);
  // patch functions must therefore be pure (they may run twice:
  // once here for the mask trigger, once in the updater).
  const applyEffects = useCallback(
    (
      takeIds: string[] | 'all',
      patch: TakeEffectsPatch | ((take: Take) => TakeEffectsPatch),
      backgroundAuthoritative = false,
    ) => {
      // Mask precompute trigger: takes that newly need a mask
      // (gained a plate) or newly gained a person effect over an
      // existing plate. Slider patches on an already-masked take
      // do not retrigger — masks are per take, not per choice,
      // and ensurePersonMasks dedupes/cache-hits cheaply anyway.
      const before = activeProjectRef.current?.takes ?? [];
      const after = applyEffectsToTakes(before, takeIds, patch, { backgroundAuthoritative });
      const newlyMasked = after.filter((next, i) => {
        if (next === before[i]) return false;
        if (takeNeedsPersonMask(next) && !takeNeedsPersonMask(before[i])) return true;
        return (
          !!resolveTakeEffects(next).personEffect &&
          !resolveTakeEffects(before[i]).personEffect &&
          takeNeedsPersonMask(next)
        );
      });
      patchActiveProjectFn((current) => ({
        takes: applyEffectsToTakes(current.takes, takeIds, patch, { backgroundAuthoritative }),
      }));
      if (newlyMasked.length > 0) onBackgroundEnabledForMasks(newlyMasked);
    },
    [patchActiveProjectFn],
  );

  const applyTakeEffects = useCallback(
    (
      takeIds: string[] | 'all',
      patch: TakeEffectsPatch | ((take: Take) => TakeEffectsPatch),
    ) => applyEffects(takeIds, patch),
    [applyEffects],
  );

  const applyTakeBackground = useCallback(
    (
      takeIds: string[] | 'all',
      background: TakeBackground | null | ((take: Take) => TakeBackground | null),
    ) => {
      // Value = plate template (each take keeps its own mask /
      // person effect / look; None keeps the stack). Function =
      // authoritative per-take edit (panel sliders), so the
      // returned plate's embedded edge/render sync the stack.
      if (typeof background === 'function') {
        applyEffects(takeIds, (take) => ({ background: background(take) }), true);
      } else {
        applyEffects(takeIds, { background });
      }
    },
    [applyEffects],
  );

  const removeTake = useCallback(
    (takeId: string) => {
      const active = activeProjectRef.current;
      const deleted = active?.takes.find((t) => t.id === takeId);
      patchActiveProjectFn((current) => ({ takes: current.takes.filter((t) => t.id !== takeId) }));
      // Cancel + delete the take's cached person masks.
      onTakeRemovedForMasks(takeId);
      if (active && deleted) {
        const remaining = projects.map((p) =>
          p.id === active.id ? { ...p, takes: p.takes.filter((t) => t.id !== takeId) } : p,
        );
        cleanupOrphanedMedia([deleted.uri, deleted.background?.uri], remaining, songLibrary);
      }
    },
    [patchActiveProjectFn, projects, songLibrary],
  );


  const setAudioOffsetMs = useCallback((v: number) => {
    setAudioOffsetMsState(Math.max(-500, Math.min(500, Math.round(v))));
  }, []);

  const value = useMemo<StudioState>(
    () => ({
      projects,
      activeProject,
      activeProjectId,
      hydrated,
      saveFailed,
      createProject,
      openProject,
      deleteProject,
      renameProject,
      markProjectExported,
      track,
      takes,
      edl,
      setEdl,
      applyEdl,
      setTrack,
      setTrackDuration,
      trackRegion,
      setTrackRegion,
      addTake,
      removeTake,
      updateTake,
      applyTakeBackground,
      applyTakeEffects,
      trackSections,
      setTrackSections,
      shuffleFrequency,
      setShuffleFrequency,
      cutOn,
      setCutOn,
      watermarkEnabled,
      setWatermarkEnabled,
      framing,
      setFraming,
      keyframes,
      setKeyframes,
      autoEqEnabled,
      setAutoEqEnabled,
      mixMasterEnabled,
      setMixMasterEnabled,
      mixMasterStages,
      setMixMasterStages,
      mixMasterSource,
      applyMixMasterTrack,
      restoreMixMasterSource,
      lyrics,
      lyricsEnabled,
      setLyricsEnabled,
      setLyrics,
      updateLyricLine,
      addLyricLine,
      deleteLyricLine,
      setLyricStyle,
      toggleFavoriteLyricFont,
      toggleFavoriteLyricAnimation,
      shiftAllLyrics,
      lyricsOffsetFrames,
      setLyricsOffset,
      songLibrary,
      applyLibrarySong,
      deleteSongLibraryEntry,
      look,
      setProjectLook,
      resolution,
      setResolution,
      frameRate,
      setFrameRate,
      captureQuality,
      setCaptureQuality,
      stabilization,
      setStabilization,
      lockExposureWhileRecording,
      setLockExposureWhileRecording,
      gridOverlay,
      setGridOverlay,
      levelGuide,
      setLevelGuide,
      audioOffsetMs,
      setAudioOffsetMs,
      countInBeats,
      setCountInBeats,
      metronome,
      setMetronome,
      hapticsEnabled,
      setHapticsEnabled,
      previewQualityMode,
      setPreviewQualityMode,
      autosave,
      setAutosave,
      exportQuality,
      setExportQuality,
      exportTargetSizeMB,
      setExportTargetSizeMB,
      autoVolume,
      setAutoVolume,
      facing,
      setFacing,
      torch,
      setTorch,
      mirror,
      setMirror,
      zoom,
      setZoom,
      countdown,
      setCountdown,
    }),
    [
      projects,
      activeProject,
      activeProjectId,
      hydrated,
      saveFailed,
      createProject,
      openProject,
      deleteProject,
      renameProject,
      markProjectExported,
      track,
      takes,
      edl,
      setEdl,
      applyEdl,
      setTrack,
      setTrackDuration,
      trackRegion,
      setTrackRegion,
      addTake,
      removeTake,
      updateTake,
      applyTakeBackground,
      applyTakeEffects,
      trackSections,
      shuffleFrequency,
      setShuffleFrequency,
      cutOn,
      setCutOn,
      watermarkEnabled,
      setWatermarkEnabled,
      framing,
      setFraming,
      keyframes,
      setKeyframes,
      autoEqEnabled,
      setAutoEqEnabled,
      mixMasterEnabled,
      setMixMasterEnabled,
      mixMasterStages,
      setMixMasterStages,
      mixMasterSource,
      applyMixMasterTrack,
      restoreMixMasterSource,
      lyrics,
      lyricsEnabled,
      setLyricsEnabled,
      setLyrics,
      updateLyricLine,
      addLyricLine,
      deleteLyricLine,
      setLyricStyle,
      toggleFavoriteLyricFont,
      toggleFavoriteLyricAnimation,
      shiftAllLyrics,
      lyricsOffsetFrames,
      setLyricsOffset,
      songLibrary,
      applyLibrarySong,
      deleteSongLibraryEntry,
      look,
      setProjectLook,
      resolution,
      setResolution,
      frameRate,
      setFrameRate,
      captureQuality,
      stabilization,
      lockExposureWhileRecording,
      gridOverlay,
      levelGuide,
      audioOffsetMs,
      setAudioOffsetMs,
      countInBeats,
      metronome,
      hapticsEnabled,
      setHapticsEnabled,
      previewQualityMode,
      setPreviewQualityMode,
      autosave,
      exportQuality,
      exportTargetSizeMB,
      autoVolume,
      facing,
      torch,
      mirror,
      zoom,
      countdown,
    ],
  );

  // Split-context values (see StudioActions above). Actions are
  // all identity-stable callbacks, so this memo never recomputes;
  // settings recomputes only when a pref actually changes.
  const actions = useMemo<StudioActions>(
    () => ({
      createProject,
      openProject,
      deleteProject,
      renameProject,
      markProjectExported,
      setEdl,
      applyEdl,
      setTrack,
      setTrackDuration,
      setTrackRegion,
      addTake,
      removeTake,
      updateTake,
      applyTakeBackground,
      applyTakeEffects,
      setTrackSections,
      setShuffleFrequency,
      setCutOn,
      setWatermarkEnabled,
      setAutoEqEnabled,
      setMixMasterEnabled,
      setMixMasterStages,
      applyMixMasterTrack,
      restoreMixMasterSource,
      setLyricsEnabled,
      setLyrics,
      updateLyricLine,
      addLyricLine,
      deleteLyricLine,
      setLyricStyle,
      toggleFavoriteLyricFont,
      toggleFavoriteLyricAnimation,
      shiftAllLyrics,
      setLyricsOffset,
      applyLibrarySong,
      deleteSongLibraryEntry,
      setProjectLook,
      setFacing,
      setTorch,
      setMirror,
      setZoom,
      setCountdown,
      setResolution,
      setFrameRate,
      setCaptureQuality,
      setStabilization,
      setLockExposureWhileRecording,
      setGridOverlay,
      setLevelGuide,
      setAudioOffsetMs,
      setCountInBeats,
      setMetronome,
      setHapticsEnabled,
      setPreviewQualityMode,
      setAutosave,
      setExportQuality,
      setExportTargetSizeMB,
      setAutoVolume,
    }),
    [
      createProject,
      openProject,
      deleteProject,
      renameProject,
      markProjectExported,
      setEdl,
      applyEdl,
      setTrack,
      setTrackDuration,
      setTrackRegion,
      addTake,
      removeTake,
      updateTake,
      applyTakeBackground,
      applyTakeEffects,
      setTrackSections,
      setShuffleFrequency,
      setCutOn,
      setWatermarkEnabled,
      setAutoEqEnabled,
      setMixMasterEnabled,
      setMixMasterStages,
      applyMixMasterTrack,
      restoreMixMasterSource,
      setLyricsEnabled,
      setLyrics,
      updateLyricLine,
      addLyricLine,
      deleteLyricLine,
      setLyricStyle,
      toggleFavoriteLyricFont,
      toggleFavoriteLyricAnimation,
      shiftAllLyrics,
      setLyricsOffset,
      applyLibrarySong,
      deleteSongLibraryEntry,
      setProjectLook,
      setFacing,
      setTorch,
      setMirror,
      setZoom,
      setCountdown,
      setResolution,
      setFrameRate,
      setCaptureQuality,
      setStabilization,
      setLockExposureWhileRecording,
      setGridOverlay,
      setLevelGuide,
      setAudioOffsetMs,
      setCountInBeats,
      setMetronome,
      setHapticsEnabled,
      setPreviewQualityMode,
      setAutosave,
      setExportQuality,
      setExportTargetSizeMB,
      setAutoVolume,
    ],
  );
  const settings = useMemo<StudioSettings>(
    () => ({
      facing,
      setFacing,
      torch,
      setTorch,
      mirror,
      setMirror,
      zoom,
      setZoom,
      countdown,
      setCountdown,
      resolution,
      setResolution,
      frameRate,
      setFrameRate,
      captureQuality,
      setCaptureQuality,
      stabilization,
      setStabilization,
      lockExposureWhileRecording,
      setLockExposureWhileRecording,
      gridOverlay,
      setGridOverlay,
      levelGuide,
      setLevelGuide,
      audioOffsetMs,
      setAudioOffsetMs,
      countInBeats,
      setCountInBeats,
      metronome,
      setMetronome,
      hapticsEnabled,
      setHapticsEnabled,
      previewQualityMode,
      setPreviewQualityMode,
      autosave,
      setAutosave,
      exportQuality,
      setExportQuality,
      exportTargetSizeMB,
      setExportTargetSizeMB,
      autoVolume,
      setAutoVolume,
    }),
    [
      facing,
      setFacing,
      torch,
      setTorch,
      mirror,
      setMirror,
      zoom,
      setZoom,
      countdown,
      setCountdown,
      resolution,
      setResolution,
      frameRate,
      setFrameRate,
      captureQuality,
      setCaptureQuality,
      stabilization,
      setStabilization,
      lockExposureWhileRecording,
      setLockExposureWhileRecording,
      gridOverlay,
      setGridOverlay,
      levelGuide,
      setLevelGuide,
      audioOffsetMs,
      setAudioOffsetMs,
      countInBeats,
      setCountInBeats,
      metronome,
      setMetronome,
      hapticsEnabled,
      setHapticsEnabled,
      previewQualityMode,
      setPreviewQualityMode,
      autosave,
      setAutosave,
      exportQuality,
      setExportQuality,
      exportTargetSizeMB,
      setExportTargetSizeMB,
      autoVolume,
      setAutoVolume,
    ],
  );

  return (
    <StudioActionsContext.Provider value={actions}>
      <StudioSettingsContext.Provider value={settings}>
        <StudioContext.Provider value={value}>{children}</StudioContext.Provider>
      </StudioSettingsContext.Provider>
    </StudioActionsContext.Provider>
  );
}

export function useStudio(): StudioState {
  const ctx = useContext(StudioContext);
  if (!ctx) throw new Error('useStudio must be used inside <StudioProvider>');
  return ctx;
}

/** Dispatch-only access: never re-renders for state changes. */
export function useStudioActions(): StudioActions {
  const ctx = useContext(StudioActionsContext);
  if (!ctx) throw new Error('useStudioActions must be used inside <StudioProvider>');
  return ctx;
}

/** Global prefs only: re-renders only when a pref changes. */
export function useStudioSettings(): StudioSettings {
  const ctx = useContext(StudioSettingsContext);
  if (!ctx) throw new Error('useStudioSettings must be used inside <StudioProvider>');
  return ctx;
}
