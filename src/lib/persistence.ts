import { Directory, File, Paths } from 'expo-file-system';

import { sanitizeTakeBackground, sanitizeTakeEffectsFields } from './backgrounds';
import { ASPECT_OPTIONS, sanitizeFraming, sanitizePersonTransform } from './framing';
import {
  sanitizeAutoPresetId,
  sanitizeBackgroundOpacity,
  sanitizeCloneTakeId,
  sanitizeMaskEffect,
  sanitizeOutlineOnly,
  sanitizeTransitionIn,
  type Edl,
} from './edl';
import { isAutoEffectPresetId, type AutoPlacement } from './autoEffects';
import { sanitizeKeyframeTracks } from './keyframes';
import { sanitizeVideoEffects } from './videoEffects';
import { defaultLyricStyle } from './lyrics';
import type {
  AudioTrack,
  LyricLine,
  LyricStyle,
  Project,
  ProjectLyrics,
  SongLibraryEntry,
  Take,
} from '../types';

/**
 * Project persistence — one JSON file in the app's documents folder.
 *
 * Before the overhaul the store was useState-only: restarting the app
 * lost the track, the takes index and the edit, orphaning the media
 * files in the sandbox (QA audit F-2). Media files themselves already
 * live in the sandbox (copied there on pick/record), so persisting the
 * project metadata (incl. each take's URI + measured sync data and the
 * canonical EDL, which is plain JSON) is all it takes to make projects
 * survive restarts.
 *
 * All functions are failure-tolerant: persistence must never crash the
 * studio. Callers get null/false and the app keeps running in-memory.
 *
 * Hydration is SANITISED, not trusted (docs/audits/error-fallbacks.md):
 * the file is user-device state written by older builds, interrupted
 * writes, and future migrations — `JSON.parse(...) as PersistedProjects`
 * only ever checked `version` + `projects` being an array, so one
 * malformed project (takes not an array, lyrics.lines a string, an EDL
 * segment with NaN frames…) sailed through and crashed the first
 * screen that touched it, on every launch, forever. The sanitiser
 * below repairs field-by-field: a bad optional field is dropped, a
 * bad EDL/lyrics object is dropped (the project and its takes survive
 * and can be re-shuffled / re-detected), and only a project with no
 * usable id is dropped whole. Valid data passes through untouched —
 * including manual sync calibration (`syncAdjustFrames`) and unknown
 * extra keys (legacy-field stripping stays StudioContext's job).
 */

export interface PersistedProjects {
  version: 1;
  projects: Project[];
  activeProjectId: string | null;
  /** Song library (songs + their fixed lyrics). Optional: files
   * written before the library existed simply omit it. */
  songLibrary?: SongLibraryEntry[];
  /** App-level prefs that must survive launches (the other global
   * prefs are session-only useState in StudioContext). Optional:
   * older files omit it and defaults apply. `haptics` is the
   * Settings > Feedback toggle, default ON when absent.
   * `previewQuality` is Settings > Preview quality, default
   * 'auto' when absent (preview only; exports always full). */
  prefs?: { haptics?: boolean; previewQuality?: 'auto' | 'performance' | 'quality' };
}

const DIR_NAME = 'mvmt';
const FILE_NAME = 'projects.json';
const BACKUP_NAME = 'projects.json.bak';
const TMP_NAME = 'projects.json.tmp';

function projectsDir(): Directory {
  const dir = new Directory(Paths.document, DIR_NAME);
  if (!dir.exists) dir.create({ intermediates: true });
  return dir;
}

type LoadAttempt =
  | { kind: 'ok'; state: PersistedProjects; rawProjectCount: number }
  | { kind: 'missing' }
  | { kind: 'corrupt' };

/** Read + parse + sanitise one candidate file. Never throws. */
async function tryLoadFile(file: File): Promise<LoadAttempt> {
  try {
    if (!file.exists) return { kind: 'missing' };
    const raw = await file.text();
    if (raw.trim().length === 0) return { kind: 'corrupt' };
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      return { kind: 'corrupt' };
    }
    const state = sanitizePersistedProjects(parsed);
    if (!state) return { kind: 'corrupt' };
    const rawProjectCount =
      isObj(parsed) && Array.isArray(parsed.projects) ? parsed.projects.length : 0;
    return { kind: 'ok', state, rawProjectCount };
  } catch {
    return { kind: 'corrupt' };
  }
}

/**
 * An attempt is usable when it parsed AND didn't silently lose every
 * project to the sanitiser (raw had projects, none survived — that
 * file is as good as corrupt; the backup may still hold real data).
 */
function isUsable(attempt: LoadAttempt): attempt is Extract<LoadAttempt, { kind: 'ok' }> {
  return (
    attempt.kind === 'ok' &&
    !(attempt.rawProjectCount > 0 && attempt.state.projects.length === 0)
  );
}

/**
 * Preserve an unusable file under a timestamped name before anything
 * overwrites it, so the data stays recoverable by hand. Best-effort.
 */
const QUARANTINE_KEEP = 3;

async function quarantine(file: File, label: string): Promise<void> {
  try {
    if (!file.exists) return;
    const dir = projectsDir();
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    await file.copy(new File(dir, `${label}.corrupt-${stamp}.json`));
    // Prune old quarantines (wave D audit): if saves keep failing
    // (disk full is the usual cause), every launch quarantined
    // another copy of both files, filling the disk further and
    // making the failure permanent. Keep the newest few per label
    // — names sort by their timestamp stamp.
    try {
      const prefix = `${label}.corrupt-`;
      const stale = dir
        .list()
        .filter((entry) => entry.name.startsWith(prefix))
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, -QUARANTINE_KEEP);
      for (const entry of stale) {
        try {
          entry.delete();
        } catch {
          /* best effort */
        }
      }
    } catch {
      /* listing failed — the copy above still landed */
    }
  } catch {
    /* best-effort; starting fresh still beats crashing */
  }
}

export async function loadProjects(): Promise<PersistedProjects | null> {
  try {
    const dir = projectsDir();
    const main = new File(dir, FILE_NAME);
    const backup = new File(dir, BACKUP_NAME);

    const mainAttempt = await tryLoadFile(main);
    // Captured before the isUsable guard narrows the attempt type:
    // a parsed-but-emptied envelope is still the last resort below.
    const mainParsed = mainAttempt.kind === 'ok' ? mainAttempt.state : null;
    if (isUsable(mainAttempt)) return mainAttempt.state;

    // Main is missing/corrupt/emptied-by-sanitiser: fall back to the
    // last-good backup written by saveProjects. Quarantine the bad
    // main first — the caller's first debounced save must not
    // overwrite the only (possibly hand-recoverable) copy.
    if (mainAttempt.kind !== 'missing') await quarantine(main, 'projects');
    const backupAttempt = await tryLoadFile(backup);
    const backupParsed = backupAttempt.kind === 'ok' ? backupAttempt.state : null;
    if (isUsable(backupAttempt)) return backupAttempt.state;
    if (backupAttempt.kind === 'corrupt') await quarantine(backup, 'projects.bak');

    // Neither usable: return whichever at least parsed (an empty but
    // valid envelope), else null and the caller starts fresh — with
    // both bad files quarantined, that fresh save destroys nothing.
    return mainParsed ?? backupParsed;
  } catch {
    return null;
  }
}

/** Saves are serialised: overlapping debounced saves must not race
 * on the shared .tmp file. */
let saveChain: Promise<unknown> = Promise.resolve();

export function saveProjects(state: PersistedProjects): Promise<boolean> {
  // Serialise NOW, at call time: the queued save may run after the
  // caller has moved on, and it must write the snapshot it was
  // handed — never a later mutation of the same object graph. A
  // stringify failure (cycle/BigInt snuck into state) resolves
  // false like any other save failure, never a sync throw into
  // the store's debounce.
  let json: string;
  try {
    json = JSON.stringify(state);
  } catch (error) {
    console.error('[persistence] save failed to serialise', error);
    return Promise.resolve(false);
  }
  const projectCount = state.projects.length;
  const run = saveChain.then(() => saveProjectsNow(json, projectCount));
  // The chain itself never rejects, whatever one save does.
  saveChain = run.catch(() => {});
  return run;
}

/**
 * Atomic save: write the full JSON to projects.json.tmp, verify it
 * parses back, rename it over projects.json, then refresh
 * projects.json.bak from the new main. A kill/crash/disk-full at any
 * point leaves either the old main, the new main, or a good .bak —
 * never a truncated only-copy. (The previous in-place write could
 * truncate the sole file mid-write, and didn't even await the
 * write, so failures were invisible and unhandled.)
 */
async function saveProjectsNow(json: string, projectCount: number): Promise<boolean> {
  let tmp: File | null = null;
  try {
    const dir = projectsDir();
    const main = new File(dir, FILE_NAME);
    tmp = new File(dir, TMP_NAME);
    await tmp.write(json);
    // Verify before replacing anything: what landed on disk must
    // parse and sanitise, or the old main stays untouched.
    const verify = await tryLoadFile(tmp);
    if (!isUsable(verify) && projectCount > 0) {
      throw new Error('Written projects file failed verification');
    }
    if (verify.kind !== 'ok') throw new Error('Written projects file failed verification');
    await tmp.move(main, { overwrite: true });
    tmp = null; // renamed away — nothing to clean up
    // Refresh the last-good backup from the file just landed. A
    // failure here does not fail the save: main is already good and
    // the previous .bak is still a valid (older) fallback.
    try {
      await main.copy(new File(dir, BACKUP_NAME), { overwrite: true });
    } catch (error) {
      console.error('[persistence] backup refresh failed', error);
    }
    return true;
  } catch (error) {
    console.error('[persistence] save failed', error);
    if (tmp) {
      try {
        if (tmp.exists) tmp.delete();
      } catch {
        /* best effort */
      }
    }
    return false;
  }
}

// ---------------------------------------------------------------------------
// Hydration sanitiser — pure, exported for tests. Every helper treats its
// input as `unknown`: nothing from disk is trusted to match its type.
// ---------------------------------------------------------------------------

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const numOr = (v: unknown, fallback: number): number => (isNum(v) ? v : fallback);

/** Keep `key` only when it is a finite number; delete it otherwise. */
function keepNum(obj: Obj, key: string): void {
  if (!isNum(obj[key])) delete obj[key];
}
function keepBool(obj: Obj, key: string): void {
  if (typeof obj[key] !== 'boolean') delete obj[key];
}

function sanitizeTrack(raw: unknown): AudioTrack | null {
  if (!isObj(raw) || !isStr(raw.uri) || typeof raw.name !== 'string') return null;
  const track: Obj = { ...raw };
  if (!isNum(track.durationSeconds) || (track.durationSeconds as number) <= 0) {
    delete track.durationSeconds;
  }
  return track as unknown as AudioTrack;
}

function sanitizeTake(raw: unknown): Take | null {
  if (!isObj(raw) || !isStr(raw.id) || !isStr(raw.uri)) return null;
  const take: Obj = { ...raw };
  take.createdAt = numOr(raw.createdAt, 0);
  take.facing = raw.facing === 'front' ? 'front' : 'back';
  take.trackOffsetSeconds = numOr(raw.trackOffsetSeconds, 0);
  if (raw.source !== 'recorded' && raw.source !== 'imported') delete take.source;
  if (
    raw.syncSource !== 'playerSample' &&
    raw.syncSource !== 'fileCorrelation' &&
    raw.syncSource !== 'nativeCapture'
  ) {
    delete take.syncSource;
  }
  // Optional measured fields: finite numbers pass through EXACTLY
  // (syncAdjustFrames is Jaizon's manual calibration — never rescale,
  // round, or drop a valid value); anything else is dropped.
  for (const key of [
    'durationSeconds',
    'width',
    'height',
    'fileSizeBytes',
    'energy',
    'syncOffsetSeconds',
    'syncAdjustFrames',
    'syncConfidence',
    'syncDriftSeconds',
    'seq',
  ]) {
    keepNum(take, key);
  }
  if (typeof take.displayName !== 'string') delete take.displayName;
  // Person-masking background: malformed = dropped (None), numbers
  // clamped — see sanitizeTakeBackground.
  const background = sanitizeTakeBackground(raw.background);
  if (background) take.background = background;
  else delete take.background;
  // Per-take person placement: malformed = dropped (project
  // framing applies), numbers clamped — sanitizePersonTransform.
  const personTransform = sanitizePersonTransform(raw.personTransform);
  if (personTransform) take.personTransform = personTransform;
  else delete take.personTransform;
  // Per-take effects stack owners (mask / personEffect /
  // personEffectLayers / look): each malformed field drops to
  // absent — the background's embedded mirror, the legacy single
  // personEffect, or the project look applies instead — and valid
  // values are clamped, so junk can never be re-saved forever.
  // (sanitizeTake spreads the raw take above; without this the
  // stack fields would hydrate exactly as stored.)
  const effects = sanitizeTakeEffectsFields(raw);
  if (effects.mask) take.mask = effects.mask;
  else delete take.mask;
  if (effects.personEffect) take.personEffect = effects.personEffect;
  else delete take.personEffect;
  if (effects.personEffectLayers) take.personEffectLayers = effects.personEffectLayers;
  else delete take.personEffectLayers;
  if (effects.look) take.look = effects.look;
  else delete take.look;
  return take as unknown as Take;
}

/** Placement-stack cap at hydration (see sanitizeEdl). */
const MAX_AUTO_PLACEMENTS = 24;

/**
 * Untrusted stored Auto placement stack → clean stack, or
 * undefined when nothing valid survives (absent = legacy).
 * Entries with an unknown preset or an empty/inverted/non-finite
 * frame range drop individually — one junk entry never costs
 * the stack — frames normalise to integers (start floored at 0,
 * end ceiled, end exclusive, matching autoEffects.ts), and the
 * stack caps at MAX_AUTO_PLACEMENTS keeping the newest.
 */
function sanitizeAutoPlacements(raw: unknown): AutoPlacement[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const placements: AutoPlacement[] = [];
  for (const entry of raw) {
    if (!isObj(entry) || !isAutoEffectPresetId(entry.presetId)) continue;
    if (!isNum(entry.startFrame) || !isNum(entry.endFrame)) continue;
    const startFrame = Math.max(0, Math.floor(entry.startFrame));
    const endFrame = Math.ceil(entry.endFrame);
    if (endFrame <= startFrame) continue;
    placements.push({ presetId: entry.presetId, startFrame, endFrame });
  }
  if (placements.length === 0) return undefined;
  return placements.slice(-MAX_AUTO_PLACEMENTS);
}

/**
 * One stored EDL segment -> clean segment, or null when
 * structurally invalid (no usable id/takeId, negative or
 * non-finite frames). Shared by the EDL's own segments (one
 * bad segment drops the whole EDL — see sanitizeEdl) and the
 * autoBase snapshot's segments (junk entries drop individually
 * — see sanitizeAutoBase). `index` is the segment's ORIGINAL
 * position in the stored array, never its position among the
 * survivors: index 0 has no entry boundary, so its
 * transitionIn is stripped, and a junk entry ahead of a real
 * segment must not shift that segment into index 0 and strip
 * a boundary it legitimately had (when a snapshot is restored
 * through layoutSegments, a surviving first segment's
 * transition is stripped there anyway).
 */
function sanitizeEdlSegment(raw: unknown, index: number): Obj | null {
  if (!isObj(raw) || !isStr(raw.id) || !isStr(raw.takeId)) return null;
  if (!isNum(raw.timelineStartFrame) || raw.timelineStartFrame < 0) return null;
  if (!isNum(raw.sourceStartFrame) || raw.sourceStartFrame < 0) return null;
  if (!isNum(raw.durationFrames) || raw.durationFrames <= 0) return null;
  // speed is sanitised at read time by edl.ts (segmentSpeed).
  // transitionIn is sanitised HERE, at hydration: legacy
  // dip/crossfade objects pass through unchanged, catalog kinds
  // and boundary settings (intensity / direction / auto /
  // background continuity / location jump-cut) are clamped to
  // known values, unknown kinds drop to a hard cut, and the
  // first segment's (boundary-less) transition is stripped —
  // a malformed stored transition can never reach the editor,
  // the inspector or the render.
  const segment: Obj = { ...raw };
  const transitionIn =
    index === 0
      ? undefined
      : sanitizeTransitionIn(raw.transitionIn as Parameters<typeof sanitizeTransitionIn>[0]);
  if (transitionIn) {
    segment.transitionIn = transitionIn;
    // Auto-preset provenance on the boundary: keep only a sane
    // string (sanitizeAutoPresetId, edl.ts — deliberately no
    // catalog check, so provenance survives a preset rename);
    // junk drops to absent, the transition still renders.
    const autoPresetId = isObj(raw.transitionIn)
      ? sanitizeAutoPresetId(raw.transitionIn.autoPresetId)
      : undefined;
    if (autoPresetId) (segment.transitionIn as Obj).autoPresetId = autoPresetId;
    else delete (segment.transitionIn as Obj).autoPresetId;
  } else {
    delete segment.transitionIn;
  }
  // Per-clip person placement: malformed = dropped (take /
  // project framing applies), numbers clamped.
  const personTransform = sanitizePersonTransform(raw.personTransform);
  if (personTransform) segment.personTransform = personTransform;
  else delete segment.personTransform;
  // Per-cut mask override: only a literal boolean survives
  // (true forces masked, false forces the original room);
  // anything else drops to absent = inherit the take, so a
  // junk value can never be re-saved or force a plate. A
  // valid override round-trips untouched, and a segment
  // without one hydrates byte-identically.
  keepBool(segment, 'maskEnabled');
  // Per-cut mask effect: absent/junk drops to absent
  // (inherit the take), explicit null round-trips (explicit
  // none this cut), a config resolves fully clamped via
  // sanitizeMaskEffect — junk can never be re-saved or force
  // an effect. outlineOnly only ever stores literal true.
  const maskEffect = sanitizeMaskEffect(raw.maskEffect);
  if (maskEffect !== undefined) segment.maskEffect = maskEffect;
  else delete segment.maskEffect;
  if (sanitizeOutlineOnly(raw.outlineOnly)) segment.outlineOnly = true;
  else delete segment.outlineOnly;
  // Auto-preset provenance for the mask effect: the segment
  // spread above would carry any stored value through
  // unchecked, so keep only a sane string (sanitizeAutoPresetId
  // — no catalog check, provenance survives a preset rename);
  // junk/absent drops to absent (legacy byte-identical).
  const maskAutoPresetId = sanitizeAutoPresetId(raw.maskAutoPresetId);
  if (maskAutoPresetId) segment.maskAutoPresetId = maskAutoPresetId;
  else delete segment.maskAutoPresetId;
  // Per-cut plate opacity override: finite clamps 0..1 and
  // round-trips (explicit 1 forces opaque over a faded take
  // plate); junk/absent drops to absent = inherit the take.
  // Clone source take id: non-empty string round-trips, junk
  // drops to absent = own-person clones.
  const backgroundOpacity = sanitizeBackgroundOpacity(raw.backgroundOpacity);
  if (backgroundOpacity !== undefined) segment.backgroundOpacity = backgroundOpacity;
  else delete segment.backgroundOpacity;
  const cloneTakeId = sanitizeCloneTakeId(raw.cloneTakeId);
  if (cloneTakeId) segment.cloneTakeId = cloneTakeId;
  else delete segment.cloneTakeId;
  // Per-cut video effects: the catalog sanitiser drops unknown
  // kinds, clamps intensity/params/windows and caps the stack;
  // absent/junk/empty drops to absent (legacy segments hydrate
  // byte-identically, an empty stack is never re-saved).
  // Explicit window offsets clamp into the cut at the next
  // layout (layoutSegments knows the timeline length).
  const videoEffects = sanitizeVideoEffects(raw.videoEffects);
  if (videoEffects.length > 0) segment.videoEffects = videoEffects;
  else delete segment.videoEffects;
  return segment;
}

/** autoBase snapshot cap at hydration (see sanitizeAutoBase). */
const MAX_AUTO_BASE_SEGMENTS = 2048;

/**
 * Untrusted stored autoBase (the pre-Auto base edit snapshot:
 * { segments, shuffleFrequency?, lookId?, lookIntensity? }) ->
 * clean snapshot, or undefined when nothing valid survives
 * (absent = no base recorded, legacy EDLs hydrate
 * byte-identically). Unlike the EDL's own segments — where
 * one bad segment drops the whole edit — junk snapshot
 * entries drop individually (the live edit is untouched
 * either way; a partial base still restores what it can) and
 * duplicate ids keep the first. Segments sanitise at their
 * ORIGINAL index, so a junk entry cannot shift a real segment
 * into index 0 and strip its entry transition.
 *
 * The MAX_AUTO_BASE_SEGMENTS cap is all-or-nothing: a stored
 * snapshot over the cap drops WHOLE, never truncated. A
 * silently shortened base would restore as a shorter edit
 * than the user captured — losing the tail of their cut on
 * the next whole-preset tap or None — while no base at all
 * just means the next whole tap captures a fresh one.
 *
 * shuffleFrequency / lookId keep only sane strings
 * (sanitizeAutoPresetId, matching the Edl.autoBase string
 * fields); lookIntensity (the ProjectLook intensity in effect
 * when the base was captured, so restoring the base restores
 * the look exactly, not at whatever intensity is current)
 * keeps only a finite number, clamped 0..1 — an explicit 0
 * survives, junk drops the field, never the snapshot.
 * Unknown extra keys drop.
 */
function sanitizeAutoBase(raw: unknown): Obj | undefined {
  if (!isObj(raw) || !Array.isArray(raw.segments)) return undefined;
  if (raw.segments.length > MAX_AUTO_BASE_SEGMENTS) return undefined;
  const segments: Obj[] = [];
  const seenSegmentIds = new Set<string>();
  raw.segments.forEach((entry, index) => {
    const segment = sanitizeEdlSegment(entry, index);
    if (!segment || seenSegmentIds.has(segment.id as string)) return;
    seenSegmentIds.add(segment.id as string);
    segments.push(segment);
  });
  if (segments.length === 0) return undefined;
  const autoBase: Obj = { segments };
  const shuffleFrequency = sanitizeAutoPresetId(raw.shuffleFrequency);
  if (shuffleFrequency) autoBase.shuffleFrequency = shuffleFrequency;
  const lookId = sanitizeAutoPresetId(raw.lookId);
  if (lookId) autoBase.lookId = lookId;
  if (isNum(raw.lookIntensity)) {
    autoBase.lookIntensity = Math.min(1, Math.max(0, raw.lookIntensity));
  }
  return autoBase;
}

function sanitizeEdl(raw: unknown): Edl | null {
  if (!isObj(raw) || raw.version !== 1) return null;
  if (!isNum(raw.fps) || raw.fps <= 0) return null;
  if (!isObj(raw.canvas) || !isNum(raw.canvas.width) || !isNum(raw.canvas.height)) return null;
  if (raw.canvas.width <= 0 || raw.canvas.height <= 0) return null;
  if (!Array.isArray(raw.segments) || !isNum(raw.totalFrames) || raw.totalFrames < 0) return null;
  if (
    !isObj(raw.audio) ||
    !isNum(raw.audio.regionStartFrame) ||
    raw.audio.regionStartFrame < 0 ||
    !isNum(raw.audio.volume)
  ) {
    return null;
  }
  if (raw.audio.uri !== null && !isStr(raw.audio.uri)) return null;
  const segments: Obj[] = [];
  const seenSegmentIds = new Set<string>();
  for (let index = 0; index < raw.segments.length; index += 1) {
    // Original index, as in sanitizeAutoBase (a junk entry drops
    // the whole EDL here, so this only keeps the two call sites
    // reading the same contract).
    const segment = sanitizeEdlSegment(raw.segments[index], index);
    if (!segment) return null;
    // Duplicate segment ids break timeline keys/selection — a
    // structurally ambiguous EDL is dropped whole, like any other
    // bad EDL (takes/track survive, re-shuffle rebuilds).
    if (seenSegmentIds.has(segment.id as string)) return null;
    seenSegmentIds.add(segment.id as string);
    segments.push(segment);
  }
  const edl: Obj = { ...raw, segments };
  // Recorded Auto placements: known presets only, integer
  // non-empty frame ranges, capped at 24 keeping the NEWEST
  // (later placements win where scopes overlap, and their
  // segment fields are already applied — dropping the oldest
  // labels loses nothing renderable). Absent/junk/empty drops
  // to absent, so a legacy EDL hydrates byte-identically.
  const autoPlacements = sanitizeAutoPlacements(raw.autoPlacements);
  if (autoPlacements) edl.autoPlacements = autoPlacements;
  else delete edl.autoPlacements;
  // Pre-Auto base snapshot: segments sanitised like the EDL's
  // own (junk entries dropped at their original index, over
  // the cap dropped whole), shuffleFrequency / lookId sane
  // strings, lookIntensity clamped 0..1 — absent/junk drops
  // to absent, so a legacy EDL hydrates byte-identically. The
  // raw spread above would otherwise carry it through
  // unchecked.
  //
  // Placement frames and the base snapshot are NOT remapped
  // when validateEdl (edl.ts) later drops/clamps a live
  // segment and re-lays-out the timeline: placements are
  // bookkeeping recorded against the timeline at apply time
  // (their effects already live on the segments, which is
  // what renders), and the base is an independent pre-Auto
  // timeline — shifting either by a live-timeline drop would
  // corrupt the restore it exists for. A whole-preset
  // re-apply re-derives placements from the base, which is
  // the point where the frames become exact again.
  const autoBase = sanitizeAutoBase(raw.autoBase);
  if (autoBase) edl.autoBase = autoBase;
  else delete edl.autoBase;
  // Aspect mode: unknown = dropped (reads as 9:16, the historical
  // canvas behaviour); a known mode passes through and the
  // request builder pins the canvas to its export resolution.
  if (!ASPECT_OPTIONS.some((o) => o.id === raw.aspect)) delete edl.aspect;
  return edl as unknown as Edl;
}

function sanitizeLyricLine(raw: unknown): LyricLine | null {
  if (!isObj(raw) || !isStr(raw.id) || typeof raw.text !== 'string') return null;
  if (!isNum(raw.startFrame) || !isNum(raw.endFrame)) return null;
  const line: Obj = { ...raw };
  line.startFrame = Math.max(0, raw.startFrame);
  line.endFrame = Math.max((line.startFrame as number) + 1, raw.endFrame);
  if (Array.isArray(raw.words)) {
    const words = raw.words.filter(
      (w) => isObj(w) && typeof w.text === 'string' && isNum(w.startFrame) && isNum(w.endFrame),
    );
    if (words.length > 0) line.words = words;
    else delete line.words;
  } else {
    delete line.words;
  }
  if (!isObj(line.decor)) delete line.decor;
  return line as unknown as LyricLine;
}

function sanitizeLyricStyle(raw: unknown): LyricStyle {
  // A malformed style must not cost the user their lines: fall back
  // field-by-field to the default style.
  const fallback = defaultLyricStyle();
  if (!isObj(raw)) return fallback;
  const style: Obj = { ...fallback, ...raw };
  if (!isStr(style.fontId)) style.fontId = fallback.fontId;
  if (!isNum(style.sizeRatio) || style.sizeRatio <= 0) style.sizeRatio = fallback.sizeRatio;
  if (!isStr(style.color)) style.color = fallback.color;
  if (style.background !== 'none' && style.background !== 'pill') {
    style.background = fallback.background;
  }
  if (style.position !== 'top' && style.position !== 'center' && style.position !== 'bottom') {
    style.position = fallback.position;
  }
  if (!isStr(style.animationId)) style.animationId = fallback.animationId;
  if (typeof style.bold !== 'boolean') style.bold = fallback.bold;
  for (const key of ['strokeWidthRatio', 'verticalOffsetRatio', 'maxWidthRatio']) {
    keepNum(style, key);
  }
  if (!isStr(style.strokeColor)) delete style.strokeColor;
  if (!isStr(style.backgroundColor)) delete style.backgroundColor;
  return style as unknown as LyricStyle;
}

function sanitizeLyrics(raw: unknown): ProjectLyrics | undefined {
  if (!isObj(raw) || !Array.isArray(raw.lines)) return undefined;
  const lines = raw.lines
    .map(sanitizeLyricLine)
    .filter((l): l is LyricLine => l !== null);
  const lyrics: Obj = { ...raw, lines, style: sanitizeLyricStyle(raw.style) };
  for (const key of ['favoriteFontIds', 'favoriteAnimationIds']) {
    if (Array.isArray(lyrics[key])) {
      lyrics[key] = (lyrics[key] as unknown[]).filter(isStr);
    } else {
      delete lyrics[key];
    }
  }
  keepNum(lyrics, 'offsetFrames');
  return lyrics as unknown as ProjectLyrics;
}

function sanitizeProject(raw: unknown): Project | null {
  if (!isObj(raw) || !isStr(raw.id)) return null;
  const project: Obj = { ...raw };
  project.name = isStr(raw.name) ? raw.name : 'Untitled project';
  project.createdAt = numOr(raw.createdAt, 0);
  project.updatedAt = numOr(raw.updatedAt, project.createdAt as number);
  project.track = sanitizeTrack(raw.track);
  project.trackRegion =
    isObj(raw.trackRegion) && isNum(raw.trackRegion.startSeconds)
      ? {
          startSeconds: Math.max(0, raw.trackRegion.startSeconds),
          durationSeconds:
            isNum(raw.trackRegion.durationSeconds) && raw.trackRegion.durationSeconds > 0
              ? raw.trackRegion.durationSeconds
              : null,
        }
      : { startSeconds: 0, durationSeconds: null };
  // Duplicate take ids break list keys and take lookup — keep the
  // first, drop later copies (same rule as project ids below).
  const seenTakeIds = new Set<string>();
  project.takes = Array.isArray(raw.takes)
    ? raw.takes
        .map(sanitizeTake)
        .filter((t): t is Take => {
          if (!t || seenTakeIds.has(t.id)) return false;
          seenTakeIds.add(t.id);
          return true;
        })
    : [];
  // A structurally bad EDL is dropped, not repaired: guessing at
  // frames would produce a wrong cut, while null just means
  // "shuffle again" with takes/track intact.
  project.edl = sanitizeEdl(raw.edl);
  project.lastShuffleSequence =
    Array.isArray(raw.lastShuffleSequence) && raw.lastShuffleSequence.every(isStr)
      ? raw.lastShuffleSequence
      : null;
  project.shuffleFrequency =
    raw.shuffleFrequency === 'chill' ||
    raw.shuffleFrequency === 'fast' ||
    raw.shuffleFrequency === 'rapid'
      ? raw.shuffleFrequency
      : 'normal';
  // Cut-on mode: a known mode round-trips; absent (legacy
  // projects) or junk drops to absent, which the store reads
  // as 'beat' — the historical assumed-grid shuffle.
  if (
    raw.cutOn === 'beat' ||
    raw.cutOn === 'kick' ||
    raw.cutOn === 'snare' ||
    raw.cutOn === 'both'
  ) {
    project.cutOn = raw.cutOn;
  } else {
    delete project.cutOn;
  }
  for (const key of [
    'watermarkEnabled',
    'lyricsEnabled',
    'autoEqEnabled',
    'mixMasterEnabled',
  ]) {
    keepBool(project, key);
  }
  const lyrics = sanitizeLyrics(raw.lyrics);
  if (lyrics) project.lyrics = lyrics;
  else delete project.lyrics;
  if (isObj(raw.look) && isStr(raw.look.presetId)) {
    const look: Obj = { ...raw.look, intensity: numOr(raw.look.intensity, 1) };
    if (isObj(raw.look.overrides)) {
      const overrides: Obj = {};
      for (const [k, v] of Object.entries(raw.look.overrides)) {
        if (isNum(v)) overrides[k] = v;
      }
      look.overrides = overrides;
    } else {
      delete look.overrides;
    }
    project.look = look;
  } else {
    delete project.look;
  }
  // mixMasterStages is resolved/sanitised at read time
  // (resolveMixMasterStageSettings) — only its container shape matters.
  if (!isObj(project.mixMasterStages)) delete project.mixMasterStages;
  if (
    !isObj(raw.mixMasterSource) ||
    !isStr(raw.mixMasterSource.uri) ||
    typeof raw.mixMasterSource.name !== 'string'
  ) {
    delete project.mixMasterSource;
  }
  // Framing: repaired field-by-field (bad aspect → 9:16, numbers
  // clamped); absent stays absent so old projects keep defaults.
  if (raw.framing !== undefined) project.framing = sanitizeFraming(raw.framing);
  // Keyframes: sparse song-frame tracks; malformed/empty drops to
  // absent (= static), so pre-keyframe projects hydrate unchanged.
  const keyframes = sanitizeKeyframeTracks(raw.keyframes);
  if (keyframes) project.keyframes = keyframes;
  else delete project.keyframes;
  keepNum(project, 'exportedAt');
  return project as unknown as Project;
}

function sanitizeLibraryEntry(raw: unknown): SongLibraryEntry | null {
  if (!isObj(raw) || !isStr(raw.key) || !isStr(raw.uri)) return null;
  const lyrics = sanitizeLyrics(raw.lyrics);
  if (!lyrics) return null;
  const entry: Obj = { ...raw, lyrics };
  entry.name = typeof raw.name === 'string' ? raw.name : '';
  entry.updatedAt = numOr(raw.updatedAt, 0);
  if (!isNum(entry.durationSeconds) || (entry.durationSeconds as number) <= 0) {
    delete entry.durationSeconds;
  }
  return entry as unknown as SongLibraryEntry;
}

/**
 * Validate/repair a parsed projects file. Returns null only when the
 * envelope itself is unusable (not an object, wrong version, projects
 * not an array) — the caller then starts fresh in-memory. Individual
 * bad projects/entries are dropped or repaired, never fatal.
 */
export function sanitizePersistedProjects(raw: unknown): PersistedProjects | null {
  if (!isObj(raw) || raw.version !== 1 || !Array.isArray(raw.projects)) return null;
  const seen = new Set<string>();
  const projects: Project[] = [];
  for (const entry of raw.projects) {
    const project = sanitizeProject(entry);
    // Duplicate ids would break list keys and active-project lookup.
    if (!project || seen.has(project.id)) continue;
    seen.add(project.id);
    projects.push(project);
  }
  const songLibrary = Array.isArray(raw.songLibrary)
    ? raw.songLibrary
        .map(sanitizeLibraryEntry)
        .filter((e): e is SongLibraryEntry => e !== null)
    : undefined;
  // App prefs: only real values survive; anything else drops to
  // the default (haptics ON, preview quality auto) rather than
  // failing hydration.
  const prefs = isObj(raw.prefs)
    ? {
        ...(typeof raw.prefs.haptics === 'boolean'
          ? { haptics: raw.prefs.haptics }
          : {}),
        ...(raw.prefs.previewQuality === 'auto' ||
        raw.prefs.previewQuality === 'performance' ||
        raw.prefs.previewQuality === 'quality'
          ? {
              previewQuality: raw.prefs.previewQuality as
                | 'auto'
                | 'performance'
                | 'quality',
            }
          : {}),
      }
    : undefined;
  return {
    version: 1,
    projects,
    // A dangling active id (project deleted by an older build, file
    // hand-edited) must not hydrate: screens keyed on the active
    // project would sit empty while projects exist. Null lets the
    // store fall back to the first project.
    activeProjectId:
      isStr(raw.activeProjectId) && seen.has(raw.activeProjectId)
        ? raw.activeProjectId
        : null,
    ...(songLibrary ? { songLibrary } : {}),
    ...(prefs ? { prefs } : {}),
  };
}
