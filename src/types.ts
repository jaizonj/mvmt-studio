import type { CameraType } from 'expo-camera';

import type { BackgroundCompositeConfig } from './lib/compositeMatch';
import type { EdgeDetail } from './lib/maskEdge';
import type { MixMasterStageSettings } from './lib/mixMasterCurve';
import type { KeyframeTracks } from './lib/keyframes';
import type { PersonEffectLayer, PersonRenderConfig } from './lib/posterStencil';

export type { BackgroundCompositeConfig } from './lib/compositeMatch';
export type { EdgeDetail } from './lib/maskEdge';
export type { Keyframe, KeyframeEasing, KeyframeParam, KeyframeTracks } from './lib/keyframes';
export type {
  PersonEffectBlend,
  PersonEffectLayer,
  PersonRenderConfig,
  PersonRenderMode,
} from './lib/posterStencil';

/** An audio file the user picked to perform to. Kept in the app's documents folder. */
export interface AudioTrack {
  /** file:// URI inside the app sandbox (copied there on pick). */
  uri: string;
  /** Original file name, for display. */
  name: string;
  /** Duration in seconds once the player has loaded it, if known. */
  durationSeconds?: number;
}

/** Moving-poster animation (kind 'poster' backgrounds only —
 *  poster-hq / poster-art / posters / animated loops / user-image
 *  posters; ambient location video and My Video are unaffected). */
export interface PosterAnimation {
  /** Master poster-animation switch for STILL posters: shader
   *  layer + drift, grain/light sweep, element drift and beat
   *  pulse all gate on this natively (false = exact still).
   *  Absent = ON (posters come alive by default; the user
   *  switches it off) — only `false` is stored. The payload
   *  always carries it resolved (poster.animate, explicit true
   *  selects the shader layer over legacy). Video-loop plates
   *  skip the shader while playing but respect the switch
   *  (user clarify): animate:false sends the loop's still
   *  poster frame instead of the video, and the preview switch
   *  morph scales the loop plate clock by amount (0 = frozen
   *  poster frame). Export sends this bool only; native blooms
   *  once per poster run (adjacent same plate+config). */
  animate?: boolean;
  /** Slow pan/zoom drift amount, 0 (still) .. 1. */
  drift: number;
  /** Film grain + periodic light sweep across the poster. */
  grainLightSweep: boolean;
  /** Subtle scale/brightness pulse on the beat. */
  beatPulse: boolean;
  /** Decor-element parallax drift, 0 (locked) .. 1 — kept subtle:
   *  native maps 1 to only a few % of canvas width, elements and the
   *  masked person counter-drifting. Default 0.25. */
  elementDrift: number;
  /** Beat-pulse strength 0..1 when `beatPulse` is on — subtle by
   *  design (native caps the scale bump at ~2%). Default 0.3. */
  beatPulseAmount: number;
  /** THE one poster-animation speed, 0.25..2 (1 = authored
   *  rate): governs the shader motion (drift / sweep / pulse
   *  phase) and, on animated loop posters, the plate phase
   *  (runLocalTime * effectiveSpeed modulo the loop period)
   *  alike — one slider, no separate loop speed. Absent = 1, so
   *  old projects are unchanged. Payload poster.speed is the
   *  EFFECTIVE speed (beat-quantized when beatSync is on and
   *  the plate has a loop period; src/lib/backgrounds.ts
   *  loopSpeedForPoster), identical in preview and export. */
  speed?: number;
  /** Beat-sync the speed: effective speed is quantized so one
   *  loop spans a whole number of beats on the assumed 120 BPM
   *  grid (src/lib/beatGrid.ts ASSUMED_BEAT_BPM — no measured
   *  tempo exists yet). Only meaningful on loop plates.
   *  Absent/false = slider speed. */
  beatSync?: boolean;
  /** "Poster comes alive" bloom duration in seconds when
   *  animation starts (poster-run start): the native bloom-in
   *  ramp length. Absent = 0.8. Sanitize clamps 0.05..3
   *  (native clamp); no UI slider (config-only). Payload always
   *  carries it resolved (poster.bloomSeconds). */
  bloomSeconds?: number;
  /** Shader-layer amounts 0..1 (PosterAnimation.swift): glow /
   *  depth / shimmer absent = native defaults 0.55 / 0.6 / 0.35,
   *  payload sends them resolved. Halftone absent = 0 (off) —
   *  set only where the poster style suits a halftone pulse
   *  (graphic/print catalog entries carry the default; a stored
   *  value overrides, stored 0 forces it off). No UI sliders. */
  glow?: number;
  depth?: number;
  shimmer?: number;
  halftone?: number;
}

/**
 * Person-masking background for one take: the subject is cut out
 * (native person segmentation) and composited over this instead of
 * the room behind them. Absent on a take = None (original footage).
 * 'location' = bundled scene, 'poster' = bundled still or user image
 * animated per `poster`, 'video'/'photo' = the user's own media
 * (sandbox copy in `uri`), 'solid'/'gradient' = colour plates,
 * 'blurred' = own frame blurred behind the sharp person,
 * 'transparent' = checkerboard preview / solid-colour export
 * fallback, 'clip' = another take as the plate. Catalog + defaults
 * + hydration guard live
 * in src/lib/backgrounds.ts; the request payload is
 * CompositeClipBackground (modules/mvmt-compositor).
 */
export type GradientDirection = 'vertical' | 'horizontal' | 'diagonal' | 'diagonal-up';

/**
 * Per-cut mask override (`EdlSegment.maskEnabled`, src/lib/edl.ts):
 * absent/undefined = inherit the take (masked iff the take has a
 * background plate — the historical behaviour, byte-identical
 * stored EDL and composite request for untouched cuts); true =
 * this cut renders masked (the take's plate/effect stack, or the
 * default poster plate with the take's dormant stack when the
 * take has no plate); false = this cut renders the original
 * room, even when the take is masked. The editor's mask toggle /
 * pair / swap write only this field; layout, validation,
 * persistence and the shared preview=export request builder
 * (edlToCompositeRequest) carry and honour it.
 */
export type MaskEnabledOverride = boolean | undefined;

export interface TakeBackground {
  kind:
    | 'location'
    | 'poster'
    | 'video'
    | 'photo'
    | 'solid'
    | 'gradient'
    | 'blurred'
    | 'transparent'
    | 'clip';
  /** Catalog id when kind is 'location'. */
  locationId?: string;
  /** Catalog id when kind is 'poster' and no user image (`uri`) is set. */
  posterId?: string;
  /** file:// sandbox URI for 'video'/'photo' and user-image posters. */
  uri?: string;
  /** Original file name, display only. */
  name?: string;
  /** Solid colour (#RRGGBB) for kind 'solid'; for 'transparent' the
   *  solid colour exports fall back to (MP4 carries no alpha — the
   *  checkerboard is preview-only, chosen in MaskPanel). */
  color?: string;
  /** Two-colour gradient plate (kind 'gradient'), #RRGGBB pair. */
  gradientStart?: string;
  gradientEnd?: string;
  gradientDirection?: GradientDirection;
  /** Blurred-original plate (kind 'blurred'): blur + dim of the
   *  clip's own frame behind the sharp masked person, 0..1 each. */
  blurAmount?: number;
  dimAmount?: number;
  /** Timeline-clip plate (kind 'clip'): another take of this
   *  project used as the background video. Stored as a take id,
   *  resolved to that take's current URI at request build
   *  (src/lib/backgroundKinds.ts clipPlateUri). */
  sourceTakeId?: string;
  /** Mask Edge slider, -2 (tight) .. +2 (soft), default 0 — the
   *  one edge control; native maps it to choke + feather radii
   *  (src/lib/maskEdge.ts). Legacy stored `feather` 0..1 converts
   *  on hydration in sanitizeTakeBackground. */
  edge: number;
  /** Legacy Light match slider 0..1: drives EDGE LIGHT WRAP
   *  only (wrap = lightMatch x 0.5 unless edgeDetail.wrap
   *  overrides). Subject colour match is composite.colorMatch
   *  — the two no longer stack (QA P1-5). */
  lightMatch: number;
  /** Pro edge overrides (contract/soften/decontaminate/snap/wrap,
   *  src/lib/maskEdge.ts EdgeDetail), SPARSE: absent field =
   *  spec default, absent object = untouched edge (byte-identical
   *  stored config + payload). Set from MaskPanel's
   *  "Edge detail" disclosure; sanitized in sanitizeTakeBackground. */
  edgeDetail?: EdgeDetail;
  /** Pro compositing match (contact/ambient shadow + shadow
   *  offset + plate colour-temperature match,
   *  src/lib/compositeMatch.ts). ABSENT = OFF: pre-existing
   *  stored backgrounds keep their look. PRESENT = opted in
   *  (new backgrounds stamp the defaults explicitly; absent
   *  fields inside resolve to shadow 0.35 / offset 0.35 /
   *  colorMatch 0.3). Set from MaskPanel's "Composite"
   *  disclosure; sanitized in sanitizeTakeBackground. Light
   *  wrap stays in edgeDetail.wrap / lightMatch. */
  composite?: BackgroundCompositeConfig;
  /** Background plate opacity 0..1 (2026-12-26 clone+opacity
   *  contract): the plate blends over black/original at this
   *  alpha, person unaffected. Absent = 1 (fully opaque, every
   *  pre-existing project byte-identical); the request payload
   *  omits it at 1. A per-cut EdlSegment.backgroundOpacity
   *  overrides it. Sanitized in sanitizeTakeBackground. */
  backgroundOpacity?: number;
  /** Animation settings; only meaningful when kind is 'poster'. */
  poster?: PosterAnimation;
  /** Person render effect over this background (silhouette /
   *  stencil / duotone / halftone / neon-outline / rgb-split /
   *  posterize / ink-splatter / sticker / echo-clone —
   *  src/lib/posterStencil.ts, fully-resolved config).
   *  Absent = person as filmed; 'normal' is never stored. */
  render?: PersonRenderConfig;
  /** Layered person effects: stack of <= 3 render configs with
   *  per-layer opacity/blend, bottom first (src/lib/posterStencil.ts).
   *  Absent = the legacy single `render` (byte-identical stored
   *  config + payload). When present, `render` mirrors the bottom
   *  layer for older builds; the payload builder collapses an
   *  equivalent one-layer stack back to the legacy `render` block. */
  renderLayers?: PersonEffectLayer[];
}

/**
 * Per-take mask settings, owned by the TAKE — not by whichever
 * background plate happens to be selected. Switching plates (or
 * clearing the plate to None) must never reset them; they are
 * mirrored into TakeBackground's edge/lightMatch/edgeDetail/
 * composite fields on write so the existing panel and
 * payload keep reading one shape, and resolveTakeEffects
 * (src/lib/backgrounds.ts) prefers this object when present.
 * Absent on a take = the background's embedded values (legacy
 * takes) or the defaults when there is no background either.
 */
export interface TakeMaskSettings {
  /** Mask Edge slider, -2 (tight) .. +2 (soft), default 0. */
  edge: number;
  /** Light match 0..1, default 0.5: edge light wrap only. */
  lightMatch: number;
  /** Sparse pro edge overrides; absent = spec defaults. */
  edgeDetail?: EdgeDetail;
  /** Compositing match; absent = OFF (legacy look), present
   *  = defaults fill absent fields. See compositeMatch.ts. */
  composite?: BackgroundCompositeConfig;
}

/**
 * One patch of a take's effects stack (store applyTakeEffects):
 * background plate + mask + person effect + look, each owned by
 * the take. A field that is ABSENT is left exactly as the take
 * had it — so applying a plate to all takes keeps every take's
 * own mask/person effect/look. Explicit null clears that layer:
 * background null = None plate (mask/person effect/look kept),
 * mask null = back to defaults, personEffect null = Natural,
 * look null = drop the take's own look and inherit the project
 * look again (an explicit no-grade take stores the Original
 * preset instead — see Take.look).
 */
export interface TakeEffectsPatch {
  background?: TakeBackground | null;
  mask?: TakeMaskSettings | null;
  personEffect?: PersonRenderConfig | null;
  /** Layered person-effect stack (<= 3, bottom first). Absent =
   *  keep the take's stack; null = clear back to the single
   *  personEffect / Natural. Setting a stack also mirrors its
   *  bottom layer into personEffect + background.render. */
  personEffectLayers?: PersonEffectLayer[] | null;
  look?: ProjectLook | null;
}

/** Which takes an effects edit targets in the editor UI. */
export type TakeEffectScope = 'selected' | 'all';

/**
 * A take's EFFECTIVE effects stack, resolved by
 * resolveTakeEffects (src/lib/backgrounds.ts): the plate, the
 * mask settings (defaults filled), the person effect, and the
 * look that grades this take's clips — its own when set, else
 * the project's. `lookSource` distinguishes an explicit
 * Original on the take ('take', renders ungraded even under a
 * graded project) from inheriting the project grade.
 */
export interface ResolvedTakeEffects {
  background?: TakeBackground;
  mask: TakeMaskSettings;
  personEffect?: PersonRenderConfig;
  /** Effective layered stack when the take carries one (owner
   *  Take.personEffectLayers, else the plate mirror). Absent =
   *  legacy single personEffect only. */
  personEffectLayers?: PersonEffectLayer[];
  look?: ProjectLook;
  lookSource: 'take' | 'project' | 'none';
}

/** One recorded performance of (part of) the track. */
export interface Take {
  id: string;
  /** file:// URI inside the app sandbox (copied out of the camera cache). */
  uri: string;
  createdAt: number;
  /** Which camera this take was shot on. Meaningless for imported
   *  takes (they carry a neutral value) — the UI keys off `source`. */
  facing: CameraType;
  /**
   * Where this take came from: 'recorded' (shot in the app — the
   * default when the field is absent, so every pre-import take reads
   * as recorded) or 'imported' (picked from Photos/Files and synced
   * to the song after the fact). Imported takes are first-class takes
   * for the shuffle/editor/export, but two things treat them
   * specially: they never vote on the EDL canvas (canvasForTakes —
   * a landscape or 4K import conforms to the project's canvas instead
   * of hijacking it), and their sync offset may legitimately be
   * LARGE (the song can begin anywhere inside the file), so their
   * sync status copy is worded differently.
   */
  source?: 'recorded' | 'imported';
  /** Recorded length in seconds, measured by the camera screen timer. */
  durationSeconds?: number;
  /** Measured display size of the recorded file (native path) — the
   * EDL canvas follows the largest take so 4K takes export at 4K. */
  width?: number;
  height?: number;
  /** Size of the recorded file in bytes (used by the v1 energy heuristic). */
  fileSizeBytes?: number;
  /**
   * Overall motion/energy estimate for this take, 0 (calm/static) to 1
   * (intense movement). v1 heuristic — see src/lib/analysis.ts. The shuffle
   * engine only reads this number, so a real motion analyser can replace
   * the heuristic without touching the engine.
   */
  energy?: number;
  /**
   * Offset (seconds) into the track at which this take was meant to start
   * (the region start it was recorded against).
   */
  trackOffsetSeconds: number;
  /**
   * MEASURED synchronization offset, seconds: where the song actually
   * was (relative to the intended region start) when this take's first
   * frames were captured — measured, not assumed (see `syncSource`
   * for how: player sample, file correlation, or the native capture
   * module's first-frame report). Positive = the camera effectively
   * started late. Consumed by the EDL bridge (src/lib/shuffleEdl.ts)
   * via the single mapping in src/lib/edl.ts. Undefined = not
   * measured (older takes).
   */
  syncOffsetSeconds?: number;
  /**
   * Manual per-take sync calibration, in INTEGER frames at the project
   * fps (30) — Jaizon's by-ear/eye correction when automatic sync is
   * still imperfect. Added to the measured offset inside the ONE shared
   * offset function (`takeSyncOffsetSeconds` in src/lib/edl.ts), so the
   * shuffle bridge, the editor's sync anchor, preview and export all
   * honour it identically. Same sign convention as syncOffsetSeconds:
   * positive = the capture is treated as having started later (the
   * footage for a given song position is read earlier in the file).
   * Undefined = no correction (0). Optional — never required.
   */
  syncAdjustFrames?: number;
  /**
   * Provenance of `syncOffsetSeconds`: 'playerSample' = the audio
   * player's position sampled at record start/stop (the original
   * estimate); 'fileCorrelation' = measured after the fact from the
   * recorded file itself (native correlation of the take's mic audio
   * against the master track); 'nativeCapture' = measured AT record
   * time by the native capture module, which owned both the camera
   * and the song player on one host clock and reported the song
   * position at the first real frame. 'nativeCapture' is the
   * highest-precedence measurement: automatic refinement
   * (file correlation) must never overwrite it. Undefined for older
   * takes.
   */
  syncSource?: 'playerSample' | 'fileCorrelation' | 'nativeCapture';
  /**
   * Confidence (0..1) of a 'fileCorrelation' measurement — peak
   * prominence of the correlation match. Only meaningful when
   * syncSource is 'fileCorrelation'; low-confidence measurements must
   * not silently replace a playerSample value.
   */
  syncConfidence?: number;
  /**
   * Measured drift over the take, seconds: (song elapsed between the
   * record-start and record-stop samples) − (the take's measured
   * duration). Diagnostic only — never consumed by the sync mapping:
   * dominated by capture-start latency, not clock drift (2026-11-09
   * audit).
   */
  syncDriftSeconds?: number;
  /** User-facing name for the take (Takes screen rename). Default: "Take N". */
  displayName?: string;
  /**
   * Stable per-project sequence number, assigned by the store in
   * addTake (max existing + 1) — "Take N" numbering must not renumber
   * surviving takes when one is deleted (design spec Appendix B).
   * Older takes have none; the UI falls back to chronological order.
   */
  seq?: number;
  /**
   * Person-masking background for this take (Editor → Background).
   * Undefined = None. Optional so every pre-background take and
   * persisted project hydrates unchanged; the sanitiser in
   * src/lib/backgrounds.ts drops/clamps malformed values on load.
   */
  background?: TakeBackground;
  /**
   * This take's own mask settings (see TakeMaskSettings).
   * Undefined = read the background's embedded edge/lightMatch/
   * edgeDetail/composite (every pre-stack take), or the
   * defaults with no background. Written by the store alongside
   * the background mirror; survives plate switches and None.
   */
  mask?: TakeMaskSettings;
  /**
   * This take's own person effect (silhouette / stencil / …),
   * independent of the plate: clearing the background to None
   * keeps it, and re-adding a plate renders it again. Undefined
   * = the background's embedded `render` (legacy takes) or
   * Natural. Mirrored into background.render on write.
   */
  personEffect?: PersonRenderConfig;
  /**
   * Layered person-effect stack owner (<= 3 layers, bottom
   * first, per-layer opacity/blend — src/lib/posterStencil.ts).
   * Absent = legacy single personEffect (byte-identical). When
   * present, personEffect + background.render mirror the bottom
   * layer and background.renderLayers mirrors the whole stack.
   */
  personEffectLayers?: PersonEffectLayer[];
  /**
   * This take's own look, grading only this take's clips.
   * Undefined = inherit the project look (Project.look, the
   * historical behaviour — every pre-stack take). A stored
   * Original preset is an explicit no-grade for this take even
   * when the project is graded. Shuffle preserves it for free:
   * segments reference the take, and the request builders look
   * the stack up by take id (withPerTakeLooks in
   * src/lib/backgrounds.ts stamps it per clip).
   */
  look?: ProjectLook;
  /**
   * Per-take person placement override (see PersonTransform).
   * Undefined = the project's framing applies. Optional so
   * pre-framing takes hydrate unchanged; sanitised on load.
   */
  personTransform?: PersonTransform;
}

/**
 * A musical section of the track (phrase-aligned), with an energy estimate.
 * Built by src/lib/analysis.ts and cached in the studio store — the shuffle
 * engine is a pure table lookup over these, never a re-analysis.
 */
export interface MusicalSection {
  index: number;
  startSeconds: number;
  endSeconds: number;
  /** 0 (silence/intro) to 1 (loudest phrase), RMS-derived when sampled. */
  energy: number;
}

/** Record of the last shuffle, shown as the "Best of N · score X" caption. */
export interface ShuffleResultInfo {
  score: number;
  candidatesEvaluated: number;
  /** Take ids in timeline order — used to guarantee the next shuffle differs. */
  takeSequence: string[];
}

export type CountdownSeconds = 0 | 3 | 5 | 10;

/** Output aspect choices (Editor → Frame / Export → Aspect). */
export type AspectRatioId = '9:16' | '16:9' | '4:5' | '1:1' | '21:9';

/**
 * Project framing: output aspect + masked-person placement +
 * background fit. Stored on the project; absent = 9:16 defaults
 * (src/lib/framing.ts). Person scale/offset apply to the cut-out
 * subject when a take has a person-masking background; offsets are
 * fractions of canvas width/height (positive = right / down).
 */
/**
 * Per-clip person placement override (Editor → Frame): scale +
 * position of the subject layer in the composite. Resolution
 * order is segment (EdlSegment.personTransform) > take
 * (Take.personTransform) > project (ProjectFraming person
 * fields) > identity — see resolvePersonTransform in
 * src/lib/framing.ts. With a person-masking background it moves
 * ONLY the cut-out subject (the background plate stays
 * full-canvas); without one it reframes the whole clip.
 * Optional everywhere: absent = identity, renders unchanged.
 */
export interface PersonTransform {
  /** Subject scale, 0.2..1.6 (1 = as shot). */
  scale: number;
  /** Fraction of canvas width, +right (-0.4..0.4). */
  offsetX: number;
  /** Fraction of canvas height, +down (-0.4..0.4). */
  offsetY: number;
}

export interface ProjectFraming {
  aspect: AspectRatioId;
  /** Subject scale, 0.2..1.6 (1 = as shot). */
  personScale: number;
  personOffsetX: number;
  personOffsetY: number;
  /** Background plate: 'fill' crops to cover, 'fit' letterboxes. */
  backgroundFit: 'fill' | 'fit';
  /** Framing guides / safe zones on previews (never exported). */
  showGuides: boolean;
}

/**
 * How often Shuffle changes clip — the target length of each shuffled
 * section. At the assumed 120 BPM grid: chill = a full 8-beat phrase
 * (~4s), normal = half a phrase (~2s), fast = 2 beats (~1s),
 * rapid = every beat (~0.5s).
 */
export type ShuffleFrequency = 'chill' | 'normal' | 'fast' | 'rapid';

export const SHUFFLE_FREQUENCY_LENGTHS: Record<ShuffleFrequency, number> = {
  chill: 4,
  normal: 2,
  fast: 1,
  rapid: 0.5,
};

/**
 * What Shuffle cuts ON: the assumed beat grid ('beat', the
 * historical behaviour and the default), or measured drum
 * onsets from the song itself (src/lib/drumOnsets.ts) — kick
 * hits only, snare hits only, or both. Absent on a project =
 * 'beat', so every pre-drum project shuffles exactly as before;
 * the store exposes the effective value (`cutOn` in
 * StudioContext).
 */
export type CutOnMode = 'beat' | 'kick' | 'snare' | 'both';

/** Settings-only configuration types (no creative tools — they live in the Editor). */
export type FrameRatePref = 30 | 60;
export type CountInBeats = 0 | 4 | 8;
export type ExportQualityPref = 'high' | 'tiktok' | 'balanced' | 'small';

/**
 * The numeric grade a "look" resolves to — ONE parametric set, in the
 * spirit of the lyric animation params: presets in src/lib/looks.ts
 * are just named points in this space, the JS side resolves a stored
 * ProjectLook (preset + intensity + per-param overrides) into these
 * numbers, and the native engine applies them blindly (a CI filter
 * chain in the compositor). Identity (no visible change) is
 * brightness 0, contrast 1, saturation 1, exposureEV 0, temperature 0,
 * vibrance 0, sharpen 0, vignette 0 — see IDENTITY_LOOK_PARAMS.
 */
export interface LookParams {
  /** CIColorControls brightness, -0.15..0.15. */
  brightness: number;
  /** CIColorControls contrast, 0.85..1.2. */
  contrast: number;
  /** CIColorControls saturation, 0..1.6 (0 = black & white). */
  saturation: number;
  /** CIExposureAdjust EV, -0.7..0.7. */
  exposureEV: number;
  /**
   * Warmth, -30..30 — an offset on the 6500K neutral the engine's
   * CITemperatureAndTint converts from (positive = warmer picture).
   */
  temperature: number;
  /** CIVibrance amount, -1..1. */
  vibrance: number;
  /** CISharpenLuminance sharpness, 0..1.2. */
  sharpen: number;
  /** CIVignette intensity, 0..1.2. */
  vignette: number;
}

/**
 * A project's chosen look, as STORED: a preset id, a master intensity
 * (0..1, scales the preset from identity toward its full values at
 * resolve time), and optional per-param overrides forked by the Edit
 * screen's Adjust sliders (absolute values that win over the lerped
 * preset). Absent on a project = the effective default (Original —
 * no grade; the Auto Enhance auto-apply was removed 2026-11-13);
 * picking the Original preset stores explicitly and means "no grade".
 */
export interface ProjectLook {
  presetId: string;
  intensity: number;
  overrides?: Partial<LookParams>;
}

/**
 * The selected part of the track — THE single source of truth for "which
 * bit of the song are we performing". Recording plays exactly this region,
 * shuffle sections are built inside it, and the editor previews it.
 * durationSeconds = null means "to the end of the track".
 */
export interface AudioRegion {
  startSeconds: number;
  durationSeconds: number | null;
}

/**
 * One word of a lyric line with its own timing (from Whisper). Frames
 * are on the SONG timeline at the project fps (30), song-absolute —
 * the same clock the EDL's `audio.regionStartFrame` lives on.
 */
export interface LyricWord {
  text: string;
  startFrame: number;
  endFrame: number;
}

/**
 * One lyric line, timed on the SONG timeline (NOT the composition
 * timeline): `startFrame`/`endFrame` are song-absolute frames at the
 * EDL fps. Because the master song plays continuously through every
 * cut, pinning lines to the song clock means shuffle edits can never
 * knock lyrics out of sync — the song↔timeline mapping happens once,
 * at the native boundary (src/lib/lyrics.ts).
 */
/**
 * Deterministic lyric intelligence for one line (Styles Redesign
 * Stage 2): computed ONCE at Detect time (and re-computed on manual
 * line edits) in src/lib/lyrics.ts, then stored here — renderers
 * never analyse, they only read. Every field is optional: a line
 * with no keyword match has no emoji, a line with no tone word has
 * no tone, and a line with nothing to emphasize has no indices.
 * Never guessed — absence means "no match".
 */
export interface LyricLineDecor {
  /** Relevant emoji for this line, from the keyword dictionary. */
  emoji?: string;
  /** Emotional tone tag from the tone word lists. */
  tone?: 'joy' | 'sad' | 'anger' | 'love' | 'hype';
  /**
   * Word indices (into line.words, or into the line's whitespace
   * tokens when it has no timed words) to emphasize: ALL-CAPS
   * words, or words that repeat within the line.
   */
  emphasisWordIndices?: number[];
}

export interface LyricLine {
  id: string;
  text: string;
  startFrame: number;
  endFrame: number;
  /**
   * Per-word timings from detection. Optional: manual lines and lines
   * whose text was edited into a different word count carry none, and
   * word-level animations fall back to line-level for them.
   */
  words?: LyricWord[];
  /** Stored lyric intelligence (emoji / tone / emphasis) — see above. */
  decor?: LyricLineDecor;
}

/** How a project's lyrics are drawn — one style per project (v1). */
export interface LyricStyle {
  /** Font catalog id (src/lib/lyricFonts.ts). */
  fontId: string;
  /** Font size as a fraction of the canvas WIDTH (0.04–0.16). */
  sizeRatio: number;
  /** #RRGGBB text colour. */
  color: string;
  /** #RRGGBB outline colour; undefined = no outline. */
  strokeColor?: string;
  /** Outline width as a fraction of the font size (0–0.25). */
  strokeWidthRatio?: number;
  /** Backing plate behind the line. */
  background: 'none' | 'pill';
  /** #RRGGBB or rgba() pill colour; undefined = default dark pill. */
  backgroundColor?: string;
  position: 'top' | 'center' | 'bottom';
  /** Fine vertical nudge as a fraction of the canvas HEIGHT,
   * applied on top of the position anchor (positive = up) —
   * Jaizon, 2026-11-11: move all the words up or down slightly
   * while keeping the Top/Center/Bottom choice. Undefined = 0. */
  verticalOffsetRatio?: number;
  /** Maximum line width as a fraction of the canvas WIDTH.
   * Lines wider than this WRAP onto more rows instead of
   * running off the frame's edges (Jaizon, 2026-11-12: lyrics
   * were cutting off the screen in TikTok/Instagram posts).
   * Undefined = 0.88. */
  maxWidthRatio?: number;
  /** Animation preset id (src/lib/lyricAnimations.ts). */
  animationId: string;
  bold: boolean;
}

/** A project's detected/edited lyrics plus their style. */
export interface ProjectLyrics {
  lines: LyricLine[];
  style: LyricStyle;
  /**
   * Style-tab favorites (Styles Redesign Stage 1): font / animation
   * ids hearted in the picker. Persisted with the project (and its
   * song-library copy) so they survive restarts; favorites sort to
   * the top of their lists. Undefined = none.
   */
  favoriteFontIds?: string[];
  favoriteAnimationIds?: string[];
  /**
   * Global fine offset, in song-timeline frames, applied to EVERY
   * line (and word) when the lyrics are rendered — the Lyrics
   * panel's drag bar (Jaizon, 2026-11-11: "if they seem off by half
   * a second you can just drag it"). Non-destructive: the authored
   * line timings never change, preview and export both read the
   * offset through buildCompositeLyrics. Undefined = 0.
   */
  offsetFrames?: number;
}

/**
 * One song in the song library: the audio (a sandbox copy that
 * outlives any single project) plus the lyrics Jaizon fixed for
 * it, so picking the song again — in any project — brings the
 * corrected lyrics with it (Jaizon, 2026-11-11). Entries are
 * keyed by songLibraryKey(name, duration) (src/lib/songLibrary.ts).
 */
export interface SongLibraryEntry {
  key: string;
  /** Display name (the track's file name when it was saved). */
  name: string;
  /** file:// URI of the library's audio copy in the sandbox. */
  uri: string;
  durationSeconds?: number;
  lyrics: ProjectLyrics;
  updatedAt: number;
}

/**
 * A project — the unit the new IA is built around (Studio / Projects /
 * workspace). Everything creative lives here and is persisted as JSON;
 * media FILES live in the app sandbox and are referenced by URI.
 * The canonical edit is the frame-based EDL (src/lib/edl.ts).
 */
export interface Project {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  track: AudioTrack | null;
  trackRegion: AudioRegion;
  takes: Take[];
  /** The canonical edit. Null until the first shuffle/manual edit. */
  edl: import('./lib/edl').Edl | null;
  /** Take-id sequence of the current EDL — guarantees the next shuffle differs. */
  lastShuffleSequence: string[] | null;
  shuffleFrequency: ShuffleFrequency;
  /**
   * What Shuffle cuts on (see CutOnMode). Undefined = 'beat'
   * (the assumed grid — every project saved before drum-onset
   * cutting existed); the store exposes the effective value
   * (`cutOn` in StudioContext).
   */
  cutOn?: CutOnMode;
  /**
   * Whether the MVMT studio logo watermark (assets/logo-lockup.png) is
   * stamped onto this project's videos — preview and export alike,
   * toggled on the Edit screen. Undefined = ON: projects persisted
   * before the flag existed behave as enabled, and the store exposes
   * the effective value (`watermarkEnabled` in StudioContext).
   */
  watermarkEnabled?: boolean;
  /**
   * Lyrics for this project's song (Whisper-detected, then edited in
   * the Editor's Lyrics panel). Timings are song-absolute frames —
   * see LyricLine. Undefined = no lyrics yet.
   */
  lyrics?: ProjectLyrics;
  /**
   * Whether lyrics are drawn on preview/export. Undefined = ON when
   * the project has lines, OFF when it has none (the store exposes
   * the effective value, like `watermarkEnabled`).
   */
  lyricsEnabled?: boolean;
  /**
   * The project's video look (an edit/export-stage grade — see
   * LookParams / src/lib/looks.ts). Undefined = the effective default
   * (Original — no grade); the store exposes the effective value
   * (`look` in StudioContext). A creative choice, so it is NOT
   * cleared when the track changes.
   */
  look?: ProjectLook;
  /**
   * Auto EQ: the engine analyzes this project's song and renders a
   * copy with the harsh frequencies pulled down (cuts only), which
   * composition builds — editor/export preview AND the export
   * render — then use in place of the original file
   * (src/lib/autoEq.ts). Undefined = ON: projects persisted before
   * the flag existed behave as enabled, and the store exposes the
   * effective value (`autoEqEnabled` in StudioContext). Recording,
   * record-time playback and sync measurement always use the
   * original song regardless of this flag.
   */
  autoEqEnabled?: boolean;
  /**
   * Mix & Master Stage 1: the engine analyzes this project's song
   * in 1.0 s windows and renders a copy with the harsh/muddy bands
   * pulled down along a smoothed curve (cuts only), which
   * composition builds then use in place of the original file
   * (src/lib/mixMaster.ts). Undefined = OFF: Stage 1 is
   * engine-only and no UI exposes the flag yet (the toggle comes
   * with the Stage 3 screen). When on, Mix & Master REPLACES Auto
   * EQ for the song (the dynamic curve already contains the
   * per-window version of Auto EQ's static cut — running both
   * would cut twice). Recording, record-time playback and sync
   * measurement always use the original song regardless.
   */
  mixMasterEnabled?: boolean;
  /**
   * Mix & Master Stage 2: per-stage controls for the corrective
   * and master EQ stages (each stage's toggle + intensity,
   * 0–100%). Undefined = both stages ON at 100% (see
   * resolveMixMasterStageSettings in src/lib/mixMasterCurve.ts).
   * Only matters while `mixMasterEnabled` is on; the toggles and
   * intensities come with the Stage 3 screen. The native cache
   * key includes the resolved settings, so a settings change
   * re-renders the processed song.
   */
  mixMasterStages?: MixMasterStageSettings;
  /**
   * Mix & Master Stage 4: when the processed song is saved as the
   * project's track ("Use in project"), the ORIGINAL song is
   * recorded here so the user can switch back. Undefined = the
   * track was never replaced by a Mix & Master render (or it was
   * restored). The track itself stays a plain AudioTrack — the
   * render is the same song at the exact same length, so the
   * region, the EDL, the takes and the lyrics all carry over.
   */
  mixMasterSource?: { uri: string; name: string };
  /**
   * Output framing (aspect / person placement / background fit —
   * Editor → Frame). Undefined = 9:16 defaults; the store exposes
   * the effective value (`framing` in StudioContext).
   */
  framing?: ProjectFraming;
  /** Keyframe automation (src/lib/keyframes.ts, docs/KEYFRAMES.md):
   *  sparse song-frame tracks for speed / person scale / effect
   *  intensity / poster glow+depth / edge / light match. Absent =
   *  every param static (byte-identical stored project + payload). */
  keyframes?: KeyframeTracks;
  /** When the project's video was last successfully rendered (Export stamps it). */
  exportedAt?: number;
}
