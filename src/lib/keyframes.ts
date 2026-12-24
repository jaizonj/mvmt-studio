/**
 * Keyframe automation (Editor → Scene → Keyframes; docs/KEYFRAMES.md).
 *
 * Pure, dependency-free song-frame tracks for the seven creative
 * params that can ride a cut:
 *
 *   speed           segment video speed 0.25..2 (resolved in JS at
 *                   the segment's song frame — composition timing is
 *                   fixed by the native builder, so speed steps per
 *                   cut and is baked into segment.speed on edit)
 *   personScale     masked-person scale 0.2..1.6
 *   effectIntensity person-effect stack mix toward natural, 0..1
 *   posterGlow      poster shader glow 0..1
 *   posterDepth     poster shader depth 0..1
 *   edge            mask Edge slider -2..+2
 *   lightMatch      edge light wrap amount 0..1 (wrap only; subject colour is composite.colorMatch)
 *
 * Frames are SONG frames: integer frames on the song's own timeline
 * at the project fps (30), i.e. regionStartFrame + timelineFrame —
 * the same clock lyrics use, so a key stays glued to its lyric/beat
 * when the cut is re-shuffled around it. The request builder
 * (src/lib/edl.ts, the one translation point) stamps each clip's
 * segment song frame + the visual tracks into the native config;
 * the native stage evaluates them per frame on the composition
 * clock, so preview and export interpolate identically. Speed is
 * the one exception (above): JS resolves it at the segment frame.
 *
 * Storage is SPARSE: Project.keyframes is a partial record, a param
 * with no keys is absent, and an empty/all-invalid object sanitises
 * to undefined — absent = static, byte-identical stored project and
 * bridge payload for every project that never keyframes.
 *
 * Evaluation: before the first key hold its value, after the last
 * hold its value, between keys interpolate with the DESTINATION
 * key's easing (the curve you arrive on). A track's values are
 * ABSOLUTE — while a track exists it overrides the static slider
 * value for that param (add the first key at the current value,
 * then move the playhead and add the next).
 */

export type KeyframeParam =
  | 'speed'
  | 'personScale'
  | 'effectIntensity'
  | 'posterGlow'
  | 'posterDepth'
  | 'edge'
  | 'lightMatch';

export type KeyframeEasing = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'hold';

export interface Keyframe {
  /** Song frame (integer >= 0) — see header. */
  frame: number;
  value: number;
  /** Curve arriving at this key from the previous one. Absent =
   *  'ease-in-out' (the creative default; first key's is inert). */
  easing?: KeyframeEasing;
}

/** Sparse tracks: absent param = static. Never store empty arrays. */
export type KeyframeTracks = Partial<Record<KeyframeParam, Keyframe[]>>;

export interface KeyframeParamSpec {
  param: KeyframeParam;
  label: string;
  min: number;
  max: number;
  /** Static value when neither a track nor a slider says otherwise. */
  defaultValue: number;
  step: number;
  /** True when the native stage evaluates it per frame (all but
   *  speed, which JS resolves at the segment frame). */
  nativePerFrame: boolean;
}

export const KEYFRAME_PARAM_SPECS: readonly KeyframeParamSpec[] = [
  { param: 'speed', label: 'Speed', min: 0.25, max: 2, defaultValue: 1, step: 0.01, nativePerFrame: false },
  { param: 'personScale', label: 'Person scale', min: 0.2, max: 1.6, defaultValue: 1, step: 0.01, nativePerFrame: true },
  { param: 'effectIntensity', label: 'Effect intensity', min: 0, max: 1, defaultValue: 1, step: 0.01, nativePerFrame: true },
  { param: 'posterGlow', label: 'Poster glow', min: 0, max: 1, defaultValue: 0.55, step: 0.01, nativePerFrame: true },
  { param: 'posterDepth', label: 'Poster depth', min: 0, max: 1, defaultValue: 0.6, step: 0.01, nativePerFrame: true },
  { param: 'edge', label: 'Edge', min: -2, max: 2, defaultValue: 0, step: 0.01, nativePerFrame: true },
  { param: 'lightMatch', label: 'Light match', min: 0, max: 1, defaultValue: 0.5, step: 0.01, nativePerFrame: true },
];

export const KEYFRAME_PARAMS: readonly KeyframeParam[] = KEYFRAME_PARAM_SPECS.map(
  (s) => s.param,
);

export const KEYFRAME_EASINGS: readonly KeyframeEasing[] = [
  'linear',
  'ease-in',
  'ease-out',
  'ease-in-out',
  'hold',
];

export const DEFAULT_KEYFRAME_EASING: KeyframeEasing = 'ease-in-out';
/** Cap per track — a song of keys, not a curve dump. */
export const MAX_KEYFRAMES_PER_TRACK = 128;

const SPEC_BY_PARAM = new Map(KEYFRAME_PARAM_SPECS.map((s) => [s.param, s]));

export function keyframeParamSpec(param: KeyframeParam): KeyframeParamSpec {
  return SPEC_BY_PARAM.get(param) as KeyframeParamSpec;
}

export function isKeyframeParam(value: unknown): value is KeyframeParam {
  return typeof value === 'string' && SPEC_BY_PARAM.has(value as KeyframeParam);
}

export function clampKeyframeValue(param: KeyframeParam, value: number): number {
  const spec = keyframeParamSpec(param);
  if (!Number.isFinite(value)) return spec.defaultValue;
  return Math.min(spec.max, Math.max(spec.min, value));
}

/** Easing curves on t in 0..1. Mirrored in Transitions.swift
 *  (KeyframeResolved) — keep the two in sync; the JS side is the
 *  tested spec, native renders. 'hold' keeps the previous value
 *  until the destination frame (a stepped cut, not a ramp). */
export function applyKeyframeEasing(easing: KeyframeEasing, t: number): number {
  const x = Math.min(1, Math.max(0, t));
  switch (easing) {
    case 'linear':
      return x;
    case 'ease-in':
      return x * x;
    case 'ease-out':
      return 1 - (1 - x) * (1 - x);
    case 'hold':
      return x >= 1 ? 1 : 0;
    case 'ease-in-out':
    default:
      return x * x * (3 - 2 * x);
  }
}

/**
 * Hydration guard for one track: malformed keys dropped, frames
 * rounded to integers >= 0, values clamped to the param range,
 * sorted by frame, duplicate frames keep the LAST key (the most
 * recent edit wins), capped. Undefined when nothing usable remains
 * (sparse: absent = static).
 */
export function sanitizeKeyframeTrack(
  param: KeyframeParam,
  raw: unknown,
): Keyframe[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const byFrame = new Map<number, Keyframe>();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const k = entry as Record<string, unknown>;
    if (typeof k.frame !== 'number' || !Number.isFinite(k.frame)) continue;
    if (typeof k.value !== 'number' || !Number.isFinite(k.value)) continue;
    const frame = Math.max(0, Math.round(k.frame));
    const easing =
      typeof k.easing === 'string' &&
      (KEYFRAME_EASINGS as readonly string[]).includes(k.easing) &&
      k.easing !== DEFAULT_KEYFRAME_EASING
        ? (k.easing as KeyframeEasing)
        : undefined;
    byFrame.set(frame, {
      frame,
      value: clampKeyframeValue(param, k.value),
      ...(easing ? { easing } : {}),
    });
  }
  if (byFrame.size === 0) return undefined;
  return [...byFrame.values()]
    .sort((a, b) => a.frame - b.frame)
    .slice(0, MAX_KEYFRAMES_PER_TRACK);
}

/** Hydration guard for the whole sparse record. Unknown params and
 *  empty tracks drop; nothing usable = undefined (static project,
 *  byte-identical to pre-keyframes). Idempotent. */
export function sanitizeKeyframeTracks(raw: unknown): KeyframeTracks | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const out: KeyframeTracks = {};
  for (const param of KEYFRAME_PARAMS) {
    const track = sanitizeKeyframeTrack(param, r[param]);
    if (track) out[param] = track;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function hasKeyframeTrack(
  tracks: KeyframeTracks | undefined,
  param: KeyframeParam,
): boolean {
  return (tracks?.[param]?.length ?? 0) > 0;
}

/** Any track the native stage evaluates (everything but speed). */
export function hasNativeKeyframeTracks(tracks: KeyframeTracks | undefined): boolean {
  if (!tracks) return false;
  return KEYFRAME_PARAM_SPECS.some(
    (s) => s.nativePerFrame && (tracks[s.param]?.length ?? 0) > 0,
  );
}

/**
 * Evaluate one track at a song frame. Undefined for an absent/empty
 * track (caller falls back to the static value — absent = static).
 * Holds the end values outside the keyed range.
 */
export function evaluateKeyframeTrack(
  track: readonly Keyframe[] | undefined,
  frame: number,
): number | undefined {
  if (!track || track.length === 0 || !Number.isFinite(frame)) return undefined;
  if (frame <= track[0].frame) return track[0].value;
  const last = track[track.length - 1];
  if (frame >= last.frame) return last.value;
  // Binary search: first key strictly after `frame`.
  let lo = 0;
  let hi = track.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (track[mid].frame <= frame) lo = mid + 1;
    else hi = mid;
  }
  const next = track[lo];
  const prev = track[lo - 1];
  const span = next.frame - prev.frame;
  if (span <= 0) return next.value;
  const t = applyKeyframeEasing(next.easing ?? DEFAULT_KEYFRAME_EASING, (frame - prev.frame) / span);
  return prev.value + (next.value - prev.value) * t;
}

/**
 * Resolve one param at a song frame: track value when keyframed,
 * else the static base (clamped either way). This is the segment-
 * frame resolution JS uses for speed/personScale and the value the
 * UI shows/seeds new keys with.
 */
export function resolveKeyframeParam(
  tracks: KeyframeTracks | undefined,
  param: KeyframeParam,
  frame: number,
  staticValue: number,
): number {
  const animated = evaluateKeyframeTrack(tracks?.[param], frame);
  return clampKeyframeValue(param, animated ?? staticValue);
}

/** All params resolved at a frame over their static bases. */
export function resolveKeyframeParams(
  tracks: KeyframeTracks | undefined,
  frame: number,
  staticValues: Partial<Record<KeyframeParam, number>>,
): Record<KeyframeParam, number> {
  const out = {} as Record<KeyframeParam, number>;
  for (const spec of KEYFRAME_PARAM_SPECS) {
    out[spec.param] = resolveKeyframeParam(
      tracks,
      spec.param,
      frame,
      staticValues[spec.param] ?? spec.defaultValue,
    );
  }
  return out;
}

/**
 * Add (or replace, same frame) a key. Returns a NEW sparse record
 * (undefined only if the result is empty, which adding never is).
 * The input is sanitised first, so callers can pass stored data.
 */
export function withKeyframe(
  tracks: KeyframeTracks | undefined,
  param: KeyframeParam,
  key: Keyframe,
): KeyframeTracks {
  const clean = sanitizeKeyframeTracks(tracks) ?? {};
  const track = sanitizeKeyframeTrack(param, [...(clean[param] ?? []), key]);
  return { ...clean, ...(track ? { [param]: track } : {}) };
}

/** Delete the key at `frame` (exact song frame). Deleting the last
 *  key of the last track returns undefined — back to static. */
export function withoutKeyframe(
  tracks: KeyframeTracks | undefined,
  param: KeyframeParam,
  frame: number,
): KeyframeTracks | undefined {
  const clean = sanitizeKeyframeTracks(tracks);
  if (!clean?.[param]) return clean;
  const track = clean[param].filter((k) => k.frame !== Math.round(frame));
  const next: KeyframeTracks = { ...clean };
  if (track.length > 0) next[param] = track;
  else delete next[param];
  return Object.keys(next).length > 0 ? next : undefined;
}

/** Flat bridge form: one record per key, param-tagged (Expo records
 *  have no sparse-dict field). Only native-per-frame params ride
 *  the bridge; speed is resolved in JS and never sent. Sorted by
 *  param spec order, then frame — deterministic payload bytes. */
export type NativeKeyframeParam = Exclude<KeyframeParam, 'speed'>;

export interface NativeKeyframe {
  param: NativeKeyframeParam;
  frame: number;
  value: number;
  easing: KeyframeEasing;
}

export function nativeKeyframeList(
  tracks: KeyframeTracks | undefined,
): NativeKeyframe[] {
  const clean = sanitizeKeyframeTracks(tracks);
  if (!clean) return [];
  const out: NativeKeyframe[] = [];
  for (const spec of KEYFRAME_PARAM_SPECS) {
    if (!spec.nativePerFrame) continue;
    for (const key of clean[spec.param] ?? []) {
      out.push({
        param: spec.param as NativeKeyframeParam,
        frame: key.frame,
        value: key.value,
        easing: key.easing ?? DEFAULT_KEYFRAME_EASING,
      });
    }
  }
  return out;
}
