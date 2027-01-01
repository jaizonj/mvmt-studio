import { Asset } from 'expo-asset';
import * as ImagePicker from 'expo-image-picker';
import { useMemo, useSyncExternalStore } from 'react';

import {
  BACKGROUND_KINDS,
  backgroundEntryHasVideo,
  backgroundModuleForAspect,
  clipPlateUri,
  DEFAULT_MASK_POSTER,
  sanitizeBackgroundKindFields,
  type BackgroundKind,
} from './backgroundKinds';
import { sanitizeBeatGrid, type BeatGrid } from './beatGrid';
import { newBackgroundComposite, sanitizeCompositeMatch } from './compositeMatch';
import { LOOK_PARAM_RANGES, resolveLookParams } from './looks';
import {
  clampLoopSpeed,
  loopSpeedForPoster,
  posterMorphAmountAt,
  posterRunStartSeconds,
} from './loopSpeed';
import type { CompositeClipBackground, CompositeRequest } from './compositor';
import { clampEdge, EDGE_DEFAULT, edgeFromLegacyFeather, sanitizeEdgeDetail } from './maskEdge';
import { PERSON_MASK_RECIPE } from './matteCache';
import {
  personEffectPayload,
  personRenderPayload,
  sanitizePersonEffectLayers,
  sanitizePersonRender,
} from './posterStencil';
import { persistBackgroundFile } from './media';
export { backgroundEntryHasVideo, backgroundModuleForAspect } from './backgroundKinds';
export {
  DEFAULT_BLUR_AMOUNT,
  DEFAULT_DIM_AMOUNT,
  DEFAULT_GRADIENT_DIRECTION,
  DEFAULT_GRADIENT_END,
  DEFAULT_GRADIENT_START,
  DEFAULT_SOLID_COLOR,
  DEFAULT_TRANSPARENT_FALLBACK,
  GRADIENT_DIRECTIONS,
  GRADIENT_PRESETS,
  SOLID_SWATCHES,
  normalizeHexColor,
  type GradientPreset,
} from './backgroundKinds';
export {
  LOOP_SPEED_MIN,
  LOOP_SPEED_MAX,
  clampLoopSpeed,
  beatSyncedLoopSpeed,
  loopBeats,
  loopSpeedForPoster,
  loopPhaseSeconds,
  LOOP_PLATE_BUCKET_FPS,
  posterPlateClockSeconds,
  posterMorphAmountAt,
  posterRunStartSeconds,
} from './loopSpeed';
import type {
  AspectRatioId,
  LookParams,
  MaskEnabledOverride,
  PersonEffectLayer,
  PersonRenderConfig,
  PosterAnimation,
  ProjectFraming,
  ProjectLook,
  ResolvedTakeEffects,
  Take,
  TakeBackground,
  TakeEffectsPatch,
  TakeMaskSettings,
} from '../types';

/**
 * Person-masking backgrounds (Editor → Background): catalog, defaults,
 * hydration guard, request payload, and the My Video / Photo / poster
 * image pickers. The stored config is Take.background (src/types.ts);
 * the native engine receives CompositeClipBackground per clip through
 * edlToCompositeRequest, so preview and export carry it identically.
 *
 * Bundled locations / gradient posters are gradient-only entries
 * (picker thumbnail + gradientTop/Bottom + poster title to the
 * engine). GRAPHIC_POSTER_BACKGROUNDS carry real bundled artwork —
 * original procedural posters in assets/backgrounds/posters-graphic/
 * (scripts/generate-poster-backgrounds.py) — shown in the picker
 * and resolved to an on-device file URI via expo-asset
 * (resolveBundledAssetUri below, the watermark.ts pattern), sent
 * as the payload `uri` alongside catalogId; the native stage
 * loads the still/video plate from `uri` and only falls back to
 * the gradient pair + poster title when no URI resolved or the
 * file fails to load — never black. That fallback is a PREVIEW
 * bridge only: export gates on the artwork resolving
 * (resolveBundledBackgroundArtworkForRequest) and stops with a
 * visible error rather than silently shipping the gradient. Scope: poster backgrounds
 * (poster-hq / poster-art / posters / animated poster loops) +
 * ambient location videos (wired below, aspect variants); any entry
 * carrying `image`/`video` resolves this way. The resolver is
 * filename-agnostic: whatever variant file (detail pass,
 * -vertical/-horizontal, subfolder) the entry's require() points
 * at is the file that renders. Catalog ids are stable: swapping
 * an entry to a more detailed artwork variant is a one-line
 * `image`/`video` require change, never an id change.
 */

export interface BackgroundCatalogEntry {
  id: string;
  label: string;
  gradientTop: string;
  gradientBottom: string;
  /** Bundled still artwork (Metro asset id from require()) —
   *  vertical/default orientation; also the picker thumbnail
   *  and a loop plate's animate-off frame. */
  image?: number;
  /** Wide-aspect still variant (16:9/21:9): renders instead of
   *  `image` for wide projects — still posters directly, loop
   *  plates when the animate switch is off. Absent = `image`
   *  aspect-fills (crop) in wide output. */
  imageHorizontal?: number;
  /** Bundled video loop (Metro asset id from require() of an
   *  mp4/mov) — animated backgrounds. Resolved exactly like
   *  `image`; native picks the video plate by file extension, so
   *  the entry keeps its picker kind ('location'/'poster'). */
  video?: number;
  /** Aspect variants of a bundled video plate (ambient locations):
   *  `videoVertical` renders for portrait/square output (9:16,
   *  4:5, 1:1), `videoHorizontal` for wide output (16:9, 21:9) —
   *  chosen in backgroundRequestForTake from the project framing,
   *  so preview and export pick identically. NOTE (bundle size):
   *  Metro bundles EVERY require()d file, so carrying both
   *  variants ships both even though one renders per aspect; a
   *  true saving needs a single file per entry or on-demand
   *  download (see docs/REDESIGN-LEDGER.md bundle options). */
  videoVertical?: number;
  videoHorizontal?: number;
  /** Seamless-loop period (seconds) for `video` entries — sent
   *  as the payload `loopSeconds`; native wraps plate sampling
   *  bucket-exactly at this period on the composition clock. */
  loopSeconds?: number;
  /** Halftone-pulse amount for the poster shader layer, set
   *  ONLY where the artwork style suits it (graphic/print
   *  posters). Absent = 0/off; a stored poster.halftone
   *  overrides. Never set on video-loop entries (shader layer
   *  skips loop plates). */
  halftone?: number;
}

export const LOCATION_BACKGROUNDS: readonly BackgroundCatalogEntry[] = [
  { id: 'studio', label: 'Studio', gradientTop: '#3A3A3C', gradientBottom: '#101012' },
  { id: 'rooftop', label: 'Rooftop', gradientTop: '#F2994A', gradientBottom: '#2D1B4E' },
  { id: 'street', label: 'Street', gradientTop: '#243B55', gradientBottom: '#0B0F14' },
  { id: 'beach', label: 'Beach', gradientTop: '#56CCF2', gradientBottom: '#F2D492' },
  { id: 'forest', label: 'Forest', gradientTop: '#134E2E', gradientBottom: '#07130C' },
  { id: 'neon', label: 'Neon', gradientTop: '#FF2E88', gradientBottom: '#12002E' },
  // Ambient location videos (assets/backgrounds/ambient/, manifest
  // there): 10 Pexels-derived scenes, each ONE seamless loop unit
  // (7-11.5s, 1s crossfade seam) in vertical 1080x1920 +
  // horizontal 1920x1080, H.264 High yuv420p limited-range BT.709
  // (scripts/reexport-ambient.py; the previous 720p yuv444p
  // 60s-repeat set may not hardware-decode and is archived
  // outside the repo). Stored as kind 'location' + locationId;
  // the payload carries catalogId + the aspect-appropriate
  // variant's resolved uri + gradient fallback. `image` is the
  // vertical poster still — picker thumbnail only (the video
  // variant always wins in the payload). loopSeconds is the
  // exact file period (frame count / fps, aligned so
  // loopSeconds*30 is integral for the native 30fps bucket
  // wrap) — keep in sync with the manifest on re-export.
  {
    id: 'ambient-city-night',
    label: 'City Night',
    gradientTop: '#1B2A4A',
    gradientBottom: '#05070F',
    image: require('../../assets/backgrounds/ambient/posters/city-night-vertical.jpg'),
    videoVertical: require('../../assets/backgrounds/ambient/city-night-vertical.mp4'),
    videoHorizontal: require('../../assets/backgrounds/ambient/city-night-horizontal.mp4'),
    loopSeconds: 11,
  },
  {
    id: 'ambient-beach-waves',
    label: 'Beach Waves',
    gradientTop: '#2E7FA8',
    gradientBottom: '#E8D9B0',
    image: require('../../assets/backgrounds/ambient/posters/beach-waves-vertical.jpg'),
    videoVertical: require('../../assets/backgrounds/ambient/beach-waves-vertical.mp4'),
    videoHorizontal: require('../../assets/backgrounds/ambient/beach-waves-horizontal.mp4'),
    loopSeconds: 9.7,
  },
  {
    id: 'ambient-forest-sunlight',
    label: 'Forest Light',
    gradientTop: '#2F5D33',
    gradientBottom: '#0A1A0C',
    image: require('../../assets/backgrounds/ambient/posters/forest-sunlight-vertical.jpg'),
    videoVertical: require('../../assets/backgrounds/ambient/forest-sunlight-vertical.mp4'),
    videoHorizontal: require('../../assets/backgrounds/ambient/forest-sunlight-horizontal.mp4'),
    loopSeconds: 11,
  },
  {
    id: 'ambient-studio-loft',
    label: 'Loft',
    gradientTop: '#8A7B68',
    gradientBottom: '#2A2118',
    image: require('../../assets/backgrounds/ambient/posters/studio-loft-vertical.jpg'),
    videoVertical: require('../../assets/backgrounds/ambient/studio-loft-vertical.mp4'),
    videoHorizontal: require('../../assets/backgrounds/ambient/studio-loft-horizontal.mp4'),
    loopSeconds: 9.8,
  },
  {
    id: 'ambient-neon-sign',
    label: 'Neon Sign',
    gradientTop: '#3A0A4A',
    gradientBottom: '#0A0212',
    image: require('../../assets/backgrounds/ambient/posters/neon-sign-vertical.jpg'),
    videoVertical: require('../../assets/backgrounds/ambient/neon-sign-vertical.mp4'),
    videoHorizontal: require('../../assets/backgrounds/ambient/neon-sign-horizontal.mp4'),
    loopSeconds: 9.2,
  },
  {
    id: 'ambient-sunset-horizon',
    label: 'Sunset Sea',
    gradientTop: '#F2994A',
    gradientBottom: '#3A1C4E',
    image: require('../../assets/backgrounds/ambient/posters/sunset-horizon-vertical.jpg'),
    videoVertical: require('../../assets/backgrounds/ambient/sunset-horizon-vertical.mp4'),
    videoHorizontal: require('../../assets/backgrounds/ambient/sunset-horizon-horizontal.mp4'),
    loopSeconds: 11.5,
  },
  {
    id: 'ambient-cafe-latte',
    label: 'Café',
    gradientTop: '#6B4A2F',
    gradientBottom: '#241608',
    image: require('../../assets/backgrounds/ambient/posters/cafe-latte-vertical.jpg'),
    videoVertical: require('../../assets/backgrounds/ambient/cafe-latte-vertical.mp4'),
    videoHorizontal: require('../../assets/backgrounds/ambient/cafe-latte-horizontal.mp4'),
    loopSeconds: 11,
  },
  {
    id: 'ambient-mountains',
    label: 'Mountains',
    gradientTop: '#5A7A9A',
    gradientBottom: '#16202C',
    image: require('../../assets/backgrounds/ambient/posters/mountains-vertical.jpg'),
    videoVertical: require('../../assets/backgrounds/ambient/mountains-vertical.mp4'),
    videoHorizontal: require('../../assets/backgrounds/ambient/mountains-horizontal.mp4'),
    loopSeconds: 11,
  },
  {
    id: 'ambient-rocky-coast',
    label: 'Rocky Coast',
    gradientTop: '#4A6B7A',
    gradientBottom: '#10181C',
    image: require('../../assets/backgrounds/ambient/posters/rocky-coast-vertical.jpg'),
    videoVertical: require('../../assets/backgrounds/ambient/rocky-coast-vertical.mp4'),
    videoHorizontal: require('../../assets/backgrounds/ambient/rocky-coast-horizontal.mp4'),
    loopSeconds: 7,
  },
  {
    id: 'ambient-mountain-lake-sunset',
    label: 'Lake Sunset',
    gradientTop: '#D98A4A',
    gradientBottom: '#1C2A3A',
    image: require('../../assets/backgrounds/ambient/posters/mountain-lake-sunset-vertical.jpg'),
    videoVertical: require('../../assets/backgrounds/ambient/mountain-lake-sunset-vertical.mp4'),
    videoHorizontal: require('../../assets/backgrounds/ambient/mountain-lake-sunset-horizontal.mp4'),
    loopSeconds: 11,
  },
];

export const POSTER_BACKGROUNDS: readonly BackgroundCatalogEntry[] = [
  { id: 'poster-midnight', label: 'Midnight', gradientTop: '#1B2A6B', gradientBottom: '#050510' },
  { id: 'poster-sunset', label: 'Sunset', gradientTop: '#FF7E3D', gradientBottom: '#5E1746' },
  { id: 'poster-cream', label: 'Cream', gradientTop: '#F4E9D8', gradientBottom: '#C9A87C' },
  { id: 'poster-teal', label: 'Teal', gradientTop: '#00C2D1', gradientBottom: '#00333A' },
  { id: 'poster-rose', label: 'Rose', gradientTop: '#F7A8B8', gradientBottom: '#6E1423' },
  { id: 'poster-noir', label: 'Noir', gradientTop: '#2C2C2E', gradientBottom: '#000000' },
];

/** Original graphic posters (Poster Mode) — procedural artwork,
 *  centre kept clear for the masked subject. */
export const GRAPHIC_POSTER_BACKGROUNDS: readonly BackgroundCatalogEntry[] = [
  {
    id: 'poster-graphic-grunge',
    label: 'Grunge',
    gradientTop: '#18161A',
    gradientBottom: '#00A0AF',
    image: require('../../assets/backgrounds/posters-graphic/grunge-halftone-splatter-hires-detailed-vertical.jpg'),
    imageHorizontal: require('../../assets/backgrounds/posters-graphic/grunge-halftone-splatter-hires-detailed-horizontal.jpg'),
    halftone: 0.5,
  },
  {
    id: 'poster-graphic-boombox',
    label: 'Boombox',
    gradientTop: '#26184E',
    gradientBottom: '#0A081A',
    image: require('../../assets/backgrounds/posters-graphic/graffiti-boombox-city-hires-detailed-vertical.jpg'),
    imageHorizontal: require('../../assets/backgrounds/posters-graphic/graffiti-boombox-city-hires-detailed-horizontal.jpg'),
    halftone: 0.5,
  },
  {
    id: 'poster-graphic-dj-party',
    label: 'DJ Party',
    gradientTop: '#1A0A30',
    gradientBottom: '#060412',
    image: require('../../assets/backgrounds/posters-graphic/bokeh-dj-party-hires-detailed-vertical.jpg'),
    imageHorizontal: require('../../assets/backgrounds/posters-graphic/bokeh-dj-party-hires-detailed-horizontal.jpg'),
    halftone: 0.5,
  },
];

// === POSTER CATALOG (generated by scripts/generate-poster-catalog.py) ===
/**
 * GENERATED — do not hand-edit entries; rerun
 * scripts/generate-poster-catalog.py (it preserves existing
 * ids/labels/gradients and wires newly finished loops).
 * Creative-first: every named poster ships, both orientations
 * where they exist. Metro bundles every require() below —
 * shipped size is reported by the generator / QA appendix.
 * Still entries animate via the PosterAnimation shader;
 * loop entries play their plate and freeze on the still
 * when the animate switch is off. Gradient pair = sampled
 * artwork bands, preview fallback only (export gates).
 */
/** HQ posters (poster-hq stills, shader-animated; image =
 * vertical, imageHorizontal = wide-aspect artwork). */
export const HQ_POSTER_BACKGROUNDS: readonly BackgroundCatalogEntry[] = [
  { id: 'poster-hq-acid-green-rave-flyer', label: 'Acid Rave', gradientTop: '#358708', gradientBottom: '#0E3507', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/acid-green-rave-flyer-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/acid-green-rave-flyer-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-afrobeat-sunset-patterns', label: 'Afrobeat Sunset', gradientTop: '#7B4126', gradientBottom: '#3B3B31', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/afrobeat-sunset-patterns-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/afrobeat-sunset-patterns-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-black-red-street-poster', label: 'Street Poster', gradientTop: '#CD7265', gradientBottom: '#2F2422', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/black-red-street-poster-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/black-red-street-poster-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-blue-jazz-poster', label: 'Blue Jazz', gradientTop: '#141D31', gradientBottom: '#091731', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/blue-jazz-poster-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/blue-jazz-poster-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-bokeh-party-speakers-stars', label: 'Bokeh Party', gradientTop: '#314348', gradientBottom: '#241928', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/bokeh-party-speakers-stars-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/bokeh-party-speakers-stars-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-bw-graffiti-boombox-city', label: 'B&W Boombox', gradientTop: '#898988', gradientBottom: '#B9B9B9', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/bw-graffiti-boombox-city-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/bw-graffiti-boombox-city-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-chrome-y2k-bubble-graffiti', label: 'Chrome Y2K', gradientTop: '#7A4F69', gradientBottom: '#513244', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/chrome-y2k-bubble-graffiti-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/chrome-y2k-bubble-graffiti-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-cosmic-nebula-vinyl', label: 'Cosmic Vinyl', gradientTop: '#201C5A', gradientBottom: '#0A0C34', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/cosmic-nebula-vinyl-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/cosmic-nebula-vinyl-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-crimson-jazz-splatter', label: 'Crimson Jazz', gradientTop: '#7A1B1E', gradientBottom: '#5C020A', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/crimson-jazz-splatter-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/crimson-jazz-splatter-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-cyan-cyber-grid', label: 'Cyber Grid', gradientTop: '#0E143D', gradientBottom: '#020C22', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/cyan-cyber-grid-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/cyan-cyber-grid-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-disco-mirrorball', label: 'Disco Ball', gradientTop: '#6D3D44', gradientBottom: '#54282A', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/disco-mirrorball-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/disco-mirrorball-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-drum-and-bass-jungle', label: 'DnB Jungle', gradientTop: '#0F1907', gradientBottom: '#0B100A', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/drum-and-bass-jungle-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/drum-and-bass-jungle-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-emerald-funk-collage', label: 'Emerald Funk', gradientTop: '#808B2E', gradientBottom: '#1F5230', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/emerald-funk-collage-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/emerald-funk-collage-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-gold-luxury-hiphop', label: 'Gold Luxury', gradientTop: '#684D26', gradientBottom: '#1A130B', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/gold-luxury-hiphop-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/gold-luxury-hiphop-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-grunge-halftone-splatter', label: 'Grunge', gradientTop: '#EDCBC1', gradientBottom: '#E9D5C9', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/grunge-halftone-splatter-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/grunge-halftone-splatter-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-hyperpop-glitch-candy', label: 'Hyperpop', gradientTop: '#907AC8', gradientBottom: '#9FA7DF', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/hyperpop-glitch-candy-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/hyperpop-glitch-candy-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-lofi-anime-city-rain', label: 'Lo-fi Rain', gradientTop: '#323F64', gradientBottom: '#2A314D', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/lofi-anime-city-rain-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/lofi-anime-city-rain-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-mint-retro-arcade', label: 'Mint Arcade', gradientTop: '#344830', gradientBottom: '#115140', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/mint-retro-arcade-hq-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/mint-retro-arcade-hq-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-monochrome-ink-splatter', label: 'Ink Splatter', gradientTop: '#B9B8B6', gradientBottom: '#C4C2C0', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/monochrome-ink-splatter-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/monochrome-ink-splatter-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-monochrome-newspaper-collage', label: 'Newspaper', gradientTop: '#AAA398', gradientBottom: '#504D49', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/monochrome-newspaper-collage-hq-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/monochrome-newspaper-collage-hq-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-orange-sunset-funk', label: 'Sunset Funk', gradientTop: '#A3765F', gradientBottom: '#57290E', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/orange-sunset-funk-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/orange-sunset-funk-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-pink-punk-zine', label: 'Pink Punk', gradientTop: '#DEB1B9', gradientBottom: '#E4D1CC', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/pink-punk-zine-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/pink-punk-zine-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-purple-neon-graffiti', label: 'Neon Graffiti', gradientTop: '#2B1F5C', gradientBottom: '#18153C', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/purple-neon-graffiti-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/purple-neon-graffiti-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-purple-vaporwave', label: 'Vaporwave', gradientTop: '#1D0B5C', gradientBottom: '#9B1C99', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/purple-vaporwave-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/purple-vaporwave-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-red-black-stencil-poster', label: 'Red Stencil', gradientTop: '#C08D83', gradientBottom: '#CFBAAC', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/red-black-stencil-poster-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/red-black-stencil-poster-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-reggae-dub-sound-system', label: 'Reggae Dub', gradientTop: '#564211', gradientBottom: '#6A531D', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/reggae-dub-sound-system-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/reggae-dub-sound-system-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-skate-punk-torn-paper', label: 'Skate Punk', gradientTop: '#916555', gradientBottom: '#8B5E50', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/skate-punk-torn-paper-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/skate-punk-torn-paper-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-soul-70s-vinyl', label: 'Soul Vinyl', gradientTop: '#A74E15', gradientBottom: '#D08847', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/soul-70s-vinyl-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/soul-70s-vinyl-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-teal-duotone-collage', label: 'Teal Duotone', gradientTop: '#0E636F', gradientBottom: '#2C4950', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/teal-duotone-collage-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/teal-duotone-collage-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-techno-warehouse-strobe', label: 'Techno Strobe', gradientTop: '#2B3A3F', gradientBottom: '#424E52', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/techno-warehouse-strobe-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/techno-warehouse-strobe-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-western-wanted-desert', label: 'Western Wanted', gradientTop: '#985E30', gradientBottom: '#623C1C', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/western-wanted-desert-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/western-wanted-desert-horizontal-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-hq-yellow-pop-art-halftone', label: 'Pop Art', gradientTop: '#E9BF50', gradientBottom: '#DDBC82', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/yellow-pop-art-halftone-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/yellow-pop-art-halftone-horizontal-overscan125.jpg'), halftone: 0.5 },
];

/** Poster art (poster-art detailed stills, shader-animated). */
export const POSTER_ART_BACKGROUNDS: readonly BackgroundCatalogEntry[] = [
  { id: 'poster-art-acid-green-rave-flyer', label: 'Acid Rave Art', gradientTop: '#61AD46', gradientBottom: '#26672F', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/acid-green-rave-flyer-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/acid-green-rave-flyer-horizontal-detailed-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-art-black-red-street-poster', label: 'Street Poster Art', gradientTop: '#ED7577', gradientBottom: '#7B6261', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/black-red-street-poster-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/black-red-street-poster-horizontal-detailed-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-art-blue-jazz-poster', label: 'Blue Jazz Art', gradientTop: '#25374D', gradientBottom: '#122742', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/blue-jazz-poster-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/blue-jazz-poster-horizontal-detailed-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-art-bokeh-party-speakers-stars', label: 'Bokeh Party Art', gradientTop: '#364A4E', gradientBottom: '#232125', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/bokeh-party-speakers-stars-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/bokeh-party-speakers-stars-horizontal-detailed-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-art-bw-graffiti-boombox-city', label: 'B&W Boombox Art', gradientTop: '#9A9B9B', gradientBottom: '#D8D8D8', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/bw-graffiti-boombox-city-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/bw-graffiti-boombox-city-horizontal-detailed-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-art-cyan-cyber-grid', label: 'Cyber Grid Art', gradientTop: '#19344B', gradientBottom: '#0D3147', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/cyan-cyber-grid-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/cyan-cyber-grid-horizontal-detailed-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-art-gold-luxury-hiphop', label: 'Gold Luxury Art', gradientTop: '#9F8F35', gradientBottom: '#292513', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/gold-luxury-hiphop-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/gold-luxury-hiphop-horizontal-detailed-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-art-grunge-halftone-splatter', label: 'Grunge Art', gradientTop: '#F1D8D7', gradientBottom: '#ECDEDA', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/grunge-halftone-splatter-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/grunge-halftone-splatter-horizontal-detailed-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-art-mint-retro-arcade', label: 'Mint Arcade Art', gradientTop: '#365542', gradientBottom: '#206153', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/mint-retro-arcade-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/mint-retro-arcade-horizontal-detailed-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-art-monochrome-ink-splatter', label: 'Ink Splatter Art', gradientTop: '#D2D3D3', gradientBottom: '#D5D5D5', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/monochrome-ink-splatter-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/monochrome-ink-splatter-horizontal-detailed-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-art-monochrome-newspaper-collage', label: 'Newspaper Art', gradientTop: '#C4C4BF', gradientBottom: '#6E6D68', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/monochrome-newspaper-collage-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/monochrome-newspaper-collage-horizontal-detailed-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-art-orange-sunset-funk', label: 'Sunset Funk Art', gradientTop: '#B88C7D', gradientBottom: '#643821', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/orange-sunset-funk-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/orange-sunset-funk-horizontal-detailed-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-art-pink-punk-zine', label: 'Pink Punk Art', gradientTop: '#E4C0D3', gradientBottom: '#E8DCE0', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/pink-punk-zine-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/pink-punk-zine-horizontal-detailed-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-art-purple-neon-graffiti', label: 'Neon Graffiti Art', gradientTop: '#3A2D6A', gradientBottom: '#242142', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/purple-neon-graffiti-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/purple-neon-graffiti-horizontal-detailed-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-art-purple-vaporwave', label: 'Vaporwave Art', gradientTop: '#532085', gradientBottom: '#CF70C4', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/purple-vaporwave-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/purple-vaporwave-horizontal-detailed-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-art-red-black-stencil-poster', label: 'Red Stencil Art', gradientTop: '#D8A6A5', gradientBottom: '#D9CAC1', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/red-black-stencil-poster-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/red-black-stencil-poster-horizontal-detailed-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-art-teal-duotone-collage', label: 'Teal Duotone Art', gradientTop: '#149DA9', gradientBottom: '#3B7883', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/teal-duotone-collage-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/teal-duotone-collage-horizontal-detailed-overscan125.jpg'), halftone: 0.5 },
  { id: 'poster-art-yellow-pop-art-halftone', label: 'Pop Art Art', gradientTop: '#F2DB69', gradientBottom: '#E9D9A0', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/yellow-pop-art-halftone-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/yellow-pop-art-halftone-horizontal-detailed-overscan125.jpg'), halftone: 0.5 },
];

/** Photo posters (posters/ detailed stills, shader-animated;
 * no horizontal variant exists — wide aspects crop). */
export const PHOTO_POSTER_BACKGROUNDS: readonly BackgroundCatalogEntry[] = [
  { id: 'poster-photo-aurora-sky', label: 'Aurora Sky', gradientTop: '#2D442C', gradientBottom: '#010101', image: require('../../assets/backgrounds/posters/aurora-sky-detailed.jpg') },
  { id: 'poster-photo-basketball-court', label: 'Basketball', gradientTop: '#BAD5E2', gradientBottom: '#D3D3C9', image: require('../../assets/backgrounds/posters/basketball-court-detailed.jpg') },
  { id: 'poster-photo-beach-sunset', label: 'Beach Sunset', gradientTop: '#E6DDD5', gradientBottom: '#3D3936', image: require('../../assets/backgrounds/posters/beach-sunset-detailed.jpg') },
  { id: 'poster-photo-cherry-blossom', label: 'Cherry Blossom', gradientTop: '#555A5C', gradientBottom: '#757F7B', image: require('../../assets/backgrounds/posters/cherry-blossom-detailed.jpg') },
  { id: 'poster-photo-city-bokeh', label: 'City Bokeh', gradientTop: '#2F4766', gradientBottom: '#1B253E', image: require('../../assets/backgrounds/posters/city-bokeh-detailed.jpg') },
  { id: 'poster-photo-desert-dunes', label: 'Desert Dunes', gradientTop: '#E4D7CC', gradientBottom: '#61371F', image: require('../../assets/backgrounds/posters/desert-dunes-detailed.jpg') },
  { id: 'poster-photo-foggy-forest', label: 'Foggy Forest', gradientTop: '#D4E6F5', gradientBottom: '#1B2B19', image: require('../../assets/backgrounds/posters/foggy-forest-detailed.jpg') },
  { id: 'poster-photo-gradient-poster', label: 'Gradient', gradientTop: '#341465', gradientBottom: '#245667', image: require('../../assets/backgrounds/posters/gradient-poster-detailed.jpg') },
  { id: 'poster-photo-graffiti-wall', label: 'Graffiti Wall', gradientTop: '#DA5F40', gradientBottom: '#43414E', image: require('../../assets/backgrounds/posters/graffiti-wall-detailed.jpg') },
  { id: 'poster-photo-mountain-lake', label: 'Mountain Lake', gradientTop: '#2E98D8', gradientBottom: '#40423A', image: require('../../assets/backgrounds/posters/mountain-lake-detailed.jpg') },
  { id: 'poster-photo-neon-alley', label: 'Neon Alley', gradientTop: '#1F2B25', gradientBottom: '#04060C', image: require('../../assets/backgrounds/posters/neon-alley-detailed.jpg') },
  { id: 'poster-photo-neon-arcade', label: 'Neon Arcade', gradientTop: '#3108B4', gradientBottom: '#280D6F', image: require('../../assets/backgrounds/posters/neon-arcade-detailed.jpg') },
  { id: 'poster-photo-retro-diner', label: 'Retro Diner', gradientTop: '#856A63', gradientBottom: '#897870', image: require('../../assets/backgrounds/posters/retro-diner-detailed.jpg') },
  { id: 'poster-photo-rooftop-skyline', label: 'Rooftop', gradientTop: '#83949D', gradientBottom: '#3B7892', image: require('../../assets/backgrounds/posters/rooftop-skyline-detailed.jpg') },
  { id: 'poster-photo-studio-orange', label: 'Studio Orange', gradientTop: '#F89C36', gradientBottom: '#F79837', image: require('../../assets/backgrounds/posters/studio-orange-detailed.jpg') },
  { id: 'poster-photo-subway-platform', label: 'Subway', gradientTop: '#293739', gradientBottom: '#2F4E4A', image: require('../../assets/backgrounds/posters/subway-platform-detailed.jpg') },
];

/** Animated loops (animated/ pre-rendered 10s loops; still =
 * detailed artwork, the animate-off frame; poster-art loops
 * carry videoVertical + videoHorizontal, photo loops are
 * vertical-only). Loop plates skip the shader layer but
 * respect the animate switch. */
export const ANIMATED_LOOP_BACKGROUNDS: readonly BackgroundCatalogEntry[] = [
  { id: 'animated-art-acid-green-rave-flyer', label: 'Acid Rave Loop', gradientTop: '#61AD46', gradientBottom: '#26672F', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/acid-green-rave-flyer-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/acid-green-rave-flyer-horizontal-detailed-overscan125.jpg'), videoVertical: require('../../assets/backgrounds/animated/poster-art-acid-green-rave-flyer-vertical.mp4'), videoHorizontal: require('../../assets/backgrounds/animated/poster-art-acid-green-rave-flyer-horizontal.mp4'), loopSeconds: 10 },
  { id: 'animated-art-black-red-street-poster', label: 'Street Poster Loop', gradientTop: '#ED7577', gradientBottom: '#7B6261', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/black-red-street-poster-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/black-red-street-poster-horizontal-detailed-overscan125.jpg'), videoVertical: require('../../assets/backgrounds/animated/poster-art-black-red-street-poster-vertical.mp4'), videoHorizontal: require('../../assets/backgrounds/animated/poster-art-black-red-street-poster-horizontal.mp4'), loopSeconds: 10 },
  { id: 'animated-art-blue-jazz-poster', label: 'Blue Jazz Loop', gradientTop: '#25374D', gradientBottom: '#122742', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/blue-jazz-poster-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/blue-jazz-poster-horizontal-detailed-overscan125.jpg'), videoVertical: require('../../assets/backgrounds/animated/poster-art-blue-jazz-poster-vertical.mp4'), videoHorizontal: require('../../assets/backgrounds/animated/poster-art-blue-jazz-poster-horizontal.mp4'), loopSeconds: 10 },
  { id: 'animated-art-bokeh-party-speakers-stars', label: 'Bokeh Party Loop', gradientTop: '#364A4E', gradientBottom: '#232125', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/bokeh-party-speakers-stars-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/bokeh-party-speakers-stars-horizontal-detailed-overscan125.jpg'), videoVertical: require('../../assets/backgrounds/animated/poster-art-bokeh-party-speakers-stars-vertical.mp4'), videoHorizontal: require('../../assets/backgrounds/animated/poster-art-bokeh-party-speakers-stars-horizontal.mp4'), loopSeconds: 10 },
  { id: 'animated-art-bw-graffiti-boombox-city', label: 'B&W Boombox Loop', gradientTop: '#9A9B9B', gradientBottom: '#D8D8D8', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/bw-graffiti-boombox-city-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/bw-graffiti-boombox-city-horizontal-detailed-overscan125.jpg'), videoVertical: require('../../assets/backgrounds/animated/poster-art-bw-graffiti-boombox-city-vertical.mp4'), videoHorizontal: require('../../assets/backgrounds/animated/poster-art-bw-graffiti-boombox-city-horizontal.mp4'), loopSeconds: 10 },
  { id: 'animated-art-cyan-cyber-grid', label: 'Cyber Grid Loop', gradientTop: '#19344B', gradientBottom: '#0D3147', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/cyan-cyber-grid-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/cyan-cyber-grid-horizontal-detailed-overscan125.jpg'), videoVertical: require('../../assets/backgrounds/animated/poster-art-cyan-cyber-grid-vertical.mp4'), videoHorizontal: require('../../assets/backgrounds/animated/poster-art-cyan-cyber-grid-horizontal.mp4'), loopSeconds: 10 },
  { id: 'animated-art-gold-luxury-hiphop', label: 'Gold Luxury Loop', gradientTop: '#9F8F35', gradientBottom: '#292513', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/gold-luxury-hiphop-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/gold-luxury-hiphop-horizontal-detailed-overscan125.jpg'), videoVertical: require('../../assets/backgrounds/animated/poster-art-gold-luxury-hiphop-vertical.mp4'), videoHorizontal: require('../../assets/backgrounds/animated/poster-art-gold-luxury-hiphop-horizontal.mp4'), loopSeconds: 10 },
  { id: 'animated-art-grunge-halftone-splatter', label: 'Grunge Loop', gradientTop: '#F1D8D7', gradientBottom: '#ECDEDA', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/grunge-halftone-splatter-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/grunge-halftone-splatter-horizontal-detailed-overscan125.jpg'), videoVertical: require('../../assets/backgrounds/animated/poster-art-grunge-halftone-splatter-vertical.mp4'), videoHorizontal: require('../../assets/backgrounds/animated/poster-art-grunge-halftone-splatter-horizontal.mp4'), loopSeconds: 10 },
  { id: 'animated-art-mint-retro-arcade', label: 'Mint Arcade Loop', gradientTop: '#365542', gradientBottom: '#206153', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/mint-retro-arcade-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/mint-retro-arcade-horizontal-detailed-overscan125.jpg'), videoVertical: require('../../assets/backgrounds/animated/poster-art-mint-retro-arcade-vertical.mp4'), videoHorizontal: require('../../assets/backgrounds/animated/poster-art-mint-retro-arcade-horizontal.mp4'), loopSeconds: 10 },
  { id: 'animated-art-monochrome-ink-splatter', label: 'Ink Splatter Loop', gradientTop: '#D2D3D3', gradientBottom: '#D5D5D5', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/monochrome-ink-splatter-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/monochrome-ink-splatter-horizontal-detailed-overscan125.jpg'), videoVertical: require('../../assets/backgrounds/animated/poster-art-monochrome-ink-splatter-vertical.mp4'), videoHorizontal: require('../../assets/backgrounds/animated/poster-art-monochrome-ink-splatter-horizontal.mp4'), loopSeconds: 10 },
  { id: 'animated-art-monochrome-newspaper-collage', label: 'Newspaper Loop', gradientTop: '#C4C4BF', gradientBottom: '#6E6D68', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/monochrome-newspaper-collage-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/monochrome-newspaper-collage-horizontal-detailed-overscan125.jpg'), videoVertical: require('../../assets/backgrounds/animated/poster-art-monochrome-newspaper-collage-vertical.mp4'), videoHorizontal: require('../../assets/backgrounds/animated/poster-art-monochrome-newspaper-collage-horizontal.mp4'), loopSeconds: 10 },
  { id: 'animated-art-orange-sunset-funk', label: 'Sunset Funk Loop', gradientTop: '#B88C7D', gradientBottom: '#643821', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/orange-sunset-funk-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/orange-sunset-funk-horizontal-detailed-overscan125.jpg'), videoVertical: require('../../assets/backgrounds/animated/poster-art-orange-sunset-funk-vertical.mp4'), videoHorizontal: require('../../assets/backgrounds/animated/poster-art-orange-sunset-funk-horizontal.mp4'), loopSeconds: 10 },
  { id: 'animated-art-pink-punk-zine', label: 'Pink Punk Loop', gradientTop: '#E4C0D3', gradientBottom: '#E8DCE0', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/pink-punk-zine-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/pink-punk-zine-horizontal-detailed-overscan125.jpg'), videoVertical: require('../../assets/backgrounds/animated/poster-art-pink-punk-zine-vertical.mp4'), videoHorizontal: require('../../assets/backgrounds/animated/poster-art-pink-punk-zine-horizontal.mp4'), loopSeconds: 10 },
  { id: 'animated-art-purple-neon-graffiti', label: 'Neon Graffiti Loop', gradientTop: '#3A2D6A', gradientBottom: '#242142', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/purple-neon-graffiti-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/purple-neon-graffiti-horizontal-detailed-overscan125.jpg'), videoVertical: require('../../assets/backgrounds/animated/poster-art-purple-neon-graffiti-vertical.mp4'), videoHorizontal: require('../../assets/backgrounds/animated/poster-art-purple-neon-graffiti-horizontal.mp4'), loopSeconds: 10 },
  { id: 'animated-art-purple-vaporwave', label: 'Vaporwave Loop', gradientTop: '#532085', gradientBottom: '#CF70C4', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/purple-vaporwave-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/purple-vaporwave-horizontal-detailed-overscan125.jpg'), videoVertical: require('../../assets/backgrounds/animated/poster-art-purple-vaporwave-vertical.mp4'), videoHorizontal: require('../../assets/backgrounds/animated/poster-art-purple-vaporwave-horizontal.mp4'), loopSeconds: 10 },
  { id: 'animated-art-red-black-stencil-poster', label: 'Red Stencil Loop', gradientTop: '#D8A6A5', gradientBottom: '#D9CAC1', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/red-black-stencil-poster-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/red-black-stencil-poster-horizontal-detailed-overscan125.jpg'), videoVertical: require('../../assets/backgrounds/animated/poster-art-red-black-stencil-poster-vertical.mp4'), videoHorizontal: require('../../assets/backgrounds/animated/poster-art-red-black-stencil-poster-horizontal.mp4'), loopSeconds: 10 },
  { id: 'animated-art-teal-duotone-collage', label: 'Teal Duotone Loop', gradientTop: '#149DA9', gradientBottom: '#3B7883', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/teal-duotone-collage-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/teal-duotone-collage-horizontal-detailed-overscan125.jpg'), videoVertical: require('../../assets/backgrounds/animated/poster-art-teal-duotone-collage-vertical.mp4'), videoHorizontal: require('../../assets/backgrounds/animated/poster-art-teal-duotone-collage-horizontal.mp4'), loopSeconds: 10 },
  { id: 'animated-art-yellow-pop-art-halftone', label: 'Pop Art Loop', gradientTop: '#F2DB69', gradientBottom: '#E9D9A0', image: require('../../assets/backgrounds/poster-art/overscan-1.25x/yellow-pop-art-halftone-vertical-detailed-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-art/overscan-1.25x/yellow-pop-art-halftone-horizontal-detailed-overscan125.jpg'), videoVertical: require('../../assets/backgrounds/animated/poster-art-yellow-pop-art-halftone-vertical.mp4'), videoHorizontal: require('../../assets/backgrounds/animated/poster-art-yellow-pop-art-halftone-horizontal.mp4'), loopSeconds: 10 },
  { id: 'animated-photo-aurora-sky', label: 'Aurora Sky Loop', gradientTop: '#2D442C', gradientBottom: '#010101', image: require('../../assets/backgrounds/posters/aurora-sky-detailed.jpg'), video: require('../../assets/backgrounds/animated/poster-aurora-sky.mp4'), loopSeconds: 10 },
  { id: 'animated-photo-basketball-court', label: 'Basketball Loop', gradientTop: '#BAD5E2', gradientBottom: '#D3D3C9', image: require('../../assets/backgrounds/posters/basketball-court-detailed.jpg'), video: require('../../assets/backgrounds/animated/poster-basketball-court.mp4'), loopSeconds: 10 },
  { id: 'animated-photo-beach-sunset', label: 'Beach Sunset Loop', gradientTop: '#E6DDD5', gradientBottom: '#3D3936', image: require('../../assets/backgrounds/posters/beach-sunset-detailed.jpg'), video: require('../../assets/backgrounds/animated/poster-beach-sunset.mp4'), loopSeconds: 10 },
  { id: 'animated-photo-cherry-blossom', label: 'Cherry Blossom Loop', gradientTop: '#555A5C', gradientBottom: '#757F7B', image: require('../../assets/backgrounds/posters/cherry-blossom-detailed.jpg'), video: require('../../assets/backgrounds/animated/poster-cherry-blossom.mp4'), loopSeconds: 10 },
  { id: 'animated-photo-city-bokeh', label: 'City Bokeh Loop', gradientTop: '#2F4766', gradientBottom: '#1B253E', image: require('../../assets/backgrounds/posters/city-bokeh-detailed.jpg'), video: require('../../assets/backgrounds/animated/poster-city-bokeh.mp4'), loopSeconds: 10 },
  { id: 'animated-photo-desert-dunes', label: 'Desert Dunes Loop', gradientTop: '#E4D7CC', gradientBottom: '#61371F', image: require('../../assets/backgrounds/posters/desert-dunes-detailed.jpg'), video: require('../../assets/backgrounds/animated/poster-desert-dunes.mp4'), loopSeconds: 10 },
  { id: 'animated-photo-foggy-forest', label: 'Foggy Forest Loop', gradientTop: '#D4E6F5', gradientBottom: '#1B2B19', image: require('../../assets/backgrounds/posters/foggy-forest-detailed.jpg'), video: require('../../assets/backgrounds/animated/poster-foggy-forest.mp4'), loopSeconds: 10 },
  { id: 'animated-photo-gradient-poster', label: 'Gradient Loop', gradientTop: '#341465', gradientBottom: '#245667', image: require('../../assets/backgrounds/posters/gradient-poster-detailed.jpg'), video: require('../../assets/backgrounds/animated/poster-gradient-poster.mp4'), loopSeconds: 10 },
  { id: 'animated-photo-graffiti-wall', label: 'Graffiti Wall Loop', gradientTop: '#DA5F40', gradientBottom: '#43414E', image: require('../../assets/backgrounds/posters/graffiti-wall-detailed.jpg'), video: require('../../assets/backgrounds/animated/poster-graffiti-wall.mp4'), loopSeconds: 10 },
  { id: 'animated-photo-mountain-lake', label: 'Mountain Lake Loop', gradientTop: '#2E98D8', gradientBottom: '#40423A', image: require('../../assets/backgrounds/posters/mountain-lake-detailed.jpg'), video: require('../../assets/backgrounds/animated/poster-mountain-lake.mp4'), loopSeconds: 10 },
  { id: 'animated-photo-neon-alley', label: 'Neon Alley Loop', gradientTop: '#1F2B25', gradientBottom: '#04060C', image: require('../../assets/backgrounds/posters/neon-alley-detailed.jpg'), video: require('../../assets/backgrounds/animated/poster-neon-alley.mp4'), loopSeconds: 10 },
  { id: 'animated-photo-neon-arcade', label: 'Neon Arcade Loop', gradientTop: '#3108B4', gradientBottom: '#280D6F', image: require('../../assets/backgrounds/posters/neon-arcade-detailed.jpg'), video: require('../../assets/backgrounds/animated/poster-neon-arcade.mp4'), loopSeconds: 10 },
  { id: 'animated-photo-retro-diner', label: 'Retro Diner Loop', gradientTop: '#856A63', gradientBottom: '#897870', image: require('../../assets/backgrounds/posters/retro-diner-detailed.jpg'), video: require('../../assets/backgrounds/animated/poster-retro-diner.mp4'), loopSeconds: 10 },
  { id: 'animated-photo-rooftop-skyline', label: 'Rooftop Loop', gradientTop: '#83949D', gradientBottom: '#3B7892', image: require('../../assets/backgrounds/posters/rooftop-skyline-detailed.jpg'), video: require('../../assets/backgrounds/animated/poster-rooftop-skyline.mp4'), loopSeconds: 10 },
  { id: 'animated-photo-studio-orange', label: 'Studio Orange Loop', gradientTop: '#F89C36', gradientBottom: '#F79837', image: require('../../assets/backgrounds/posters/studio-orange-detailed.jpg'), video: require('../../assets/backgrounds/animated/poster-studio-orange.mp4'), loopSeconds: 10 },
  { id: 'animated-photo-subway-platform', label: 'Subway Loop', gradientTop: '#293739', gradientBottom: '#2F4E4A', image: require('../../assets/backgrounds/posters/subway-platform-detailed.jpg'), video: require('../../assets/backgrounds/animated/poster-subway-platform.mp4'), loopSeconds: 10 },
];

/** HQ loops (animated-poster-hq/ 10s loops from the HQ stills
 * + the hero loop; vertical loop plate, horizontal still
 * for animate-off wide aspects). Legacy animated-* ids for
 * the first six are preserved; later loops are animated-hq-*. */
export const ANIMATED_POSTER_BACKGROUNDS: readonly BackgroundCatalogEntry[] = [
  { id: 'animated-hq-acid-green-rave-flyer', label: 'Acid Rave Loop', gradientTop: '#358708', gradientBottom: '#0E3507', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/acid-green-rave-flyer-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/acid-green-rave-flyer-horizontal-overscan125.jpg'), video: require('../../assets/backgrounds/animated-poster-hq/acid-green-rave-flyer-loop.mp4'), loopSeconds: 10 },
  { id: 'animated-hq-bokeh-party-speakers-stars', label: 'Bokeh Party Loop', gradientTop: '#314348', gradientBottom: '#241928', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/bokeh-party-speakers-stars-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/bokeh-party-speakers-stars-horizontal-overscan125.jpg'), video: require('../../assets/backgrounds/animated-poster-hq/bokeh-party-speakers-stars-loop.mp4'), loopSeconds: 10 },
  { id: 'animated-hq-bw-graffiti-boombox-city', label: 'B&W Boombox Loop', gradientTop: '#898988', gradientBottom: '#B9B9B9', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/bw-graffiti-boombox-city-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/bw-graffiti-boombox-city-horizontal-overscan125.jpg'), video: require('../../assets/backgrounds/animated-poster-hq/bw-graffiti-boombox-city-loop.mp4'), loopSeconds: 10 },
  { id: 'animated-cyber-grid', label: 'Cyber Grid', gradientTop: '#0E143D', gradientBottom: '#020C22', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/cyan-cyber-grid-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/cyan-cyber-grid-horizontal-overscan125.jpg'), video: require('../../assets/backgrounds/animated-poster-hq/cyan-cyber-grid-loop.mp4'), loopSeconds: 10 },
  { id: 'animated-gold-luxury', label: 'Gold Luxury', gradientTop: '#684D26', gradientBottom: '#1A130B', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/gold-luxury-hiphop-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/gold-luxury-hiphop-horizontal-overscan125.jpg'), video: require('../../assets/backgrounds/animated-poster-hq/gold-luxury-hiphop-loop.mp4'), loopSeconds: 10 },
  { id: 'animated-grunge-halftone', label: 'Grunge Loop', gradientTop: '#EDCBC1', gradientBottom: '#E9D5C9', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/grunge-halftone-splatter-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/grunge-halftone-splatter-horizontal-overscan125.jpg'), video: require('../../assets/backgrounds/animated-poster-hq/grunge-halftone-splatter-loop.mp4'), loopSeconds: 10 },
  { id: 'animated-pink-punk', label: 'Pink Punk', gradientTop: '#DEB1B9', gradientBottom: '#E4D1CC', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/pink-punk-zine-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/pink-punk-zine-horizontal-overscan125.jpg'), video: require('../../assets/backgrounds/animated-poster-hq/pink-punk-zine-loop.mp4'), loopSeconds: 10 },
  { id: 'animated-neon-graffiti', label: 'Neon Graffiti', gradientTop: '#2B1F5C', gradientBottom: '#18153C', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/purple-neon-graffiti-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/purple-neon-graffiti-horizontal-overscan125.jpg'), video: require('../../assets/backgrounds/animated-poster-hq/purple-neon-graffiti-loop.mp4'), loopSeconds: 10 },
  { id: 'animated-vaporwave', label: 'Vaporwave', gradientTop: '#1D0B5C', gradientBottom: '#9B1C99', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/purple-vaporwave-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/purple-vaporwave-horizontal-overscan125.jpg'), video: require('../../assets/backgrounds/animated-poster-hq/purple-vaporwave-loop.mp4'), loopSeconds: 10 },
  { id: 'animated-grunge-ai', label: 'Grunge Motion Loop', gradientTop: '#EDCBC1', gradientBottom: '#E9D5C9', image: require('../../assets/backgrounds/poster-hq/overscan-1.25x/grunge-halftone-splatter-vertical-overscan125.jpg'), imageHorizontal: require('../../assets/backgrounds/poster-hq/overscan-1.25x/grunge-halftone-splatter-horizontal-overscan125.jpg'), video: require('../../assets/backgrounds/animated-poster-hq/ai/grunge-halftone-splatter-ai-loop.mp4'), loopSeconds: 10 },
];

// === END POSTER CATALOG ===

/** Every bundled poster (gradient + graphic + HQ/art/photo stills
 *  + animated/HQ loops) —
 *  sanitize/request lookup. Unknown/removed posterIds drop to
 *  None there. */
const ALL_POSTER_BACKGROUNDS: readonly BackgroundCatalogEntry[] = [
  ...POSTER_BACKGROUNDS,
  ...GRAPHIC_POSTER_BACKGROUNDS,
  ...HQ_POSTER_BACKGROUNDS,
  ...POSTER_ART_BACKGROUNDS,
  ...PHOTO_POSTER_BACKGROUNDS,
  ...ANIMATED_LOOP_BACKGROUNDS,
  ...ANIMATED_POSTER_BACKGROUNDS,
];

export const DEFAULT_EDGE = EDGE_DEFAULT;
export const DEFAULT_LIGHT_MATCH = 0.5;
/** Stored poster defaults. `animate`/`speed`/`bloomSeconds` are
 *  deliberately ABSENT here: absent animate = ON (posters come
 *  alive by default, switch turns it off), absent speed = 1x,
 *  absent bloomSeconds = POSTER_BLOOM_DEFAULT_SECONDS. Only
 *  non-default values are stored; the request payload resolves
 *  all three explicitly (resolvedPosterAnimation). */
export const DEFAULT_POSTER_ANIMATION: PosterAnimation = {
  drift: 0.3,
  grainLightSweep: true,
  beatPulse: false,
  elementDrift: 0.25,
  beatPulseAmount: 0.3,
};

/** "Poster comes alive" bloom-in duration when unstored. */
export const POSTER_BLOOM_DEFAULT_SECONDS = 0.8;

/** Master animate switch state: absent/anything-but-false = ON. */
export function posterAnimationOn(
  poster: Pick<PosterAnimation, 'animate'> | undefined,
): boolean {
  return poster?.animate !== false;
}

/** Stored bloomSeconds → clamped 0.05..3 (native clamp), or
 *  undefined when absent/unusable (absent = 0.8s default). */
export function clampBloomSeconds(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(3, Math.max(0.05, v)) : undefined;
}

/** Shader-layer amount defaults (PosterAnimation.swift). */
export const POSTER_GLOW_DEFAULT = 0.55;
export const POSTER_DEPTH_DEFAULT = 0.6;
export const POSTER_SHIMMER_DEFAULT = 0.35;

const clamp01 = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback;

/**
 * Stored poster config → payload poster record with the animate
 * switch, effective speed and bloom duration RESOLVED (absent
 * animate = true, absent speed = 1, absent bloomSeconds = 0.8),
 * so native never re-derives defaults and preview == export
 * byte-for-byte. `loopSeconds` is the plate's loop period when
 * it has one (beat-sync quantization); still/user-image posters
 * pass undefined and get the plain slider speed. Native gates
 * ALL poster motion on `animate` — shader drift/sweep/pulse
 * and the loop plate phase — so animate:false freezes the
 * poster even though speed/loopSpeed still ride along.
 */
export function resolvedPosterAnimation(
  poster: PosterAnimation | undefined,
  loopSeconds?: number,
  options: {
    /** Catalog halftone default for this plate's style. */
    halftoneDefault?: number;
  } = {},
): PosterAnimation & {
  animate: boolean;
  speed: number;
  bloomSeconds: number;
  glow: number;
  depth: number;
  shimmer: number;
} {
  const base = poster ?? DEFAULT_POSTER_ANIMATION;
  const halftone = clamp01(base.halftone, options.halftoneDefault ?? 0);
  const { halftone: _storedHalftone, ...rest } = base;
  return {
    ...rest,
    // Spread-carried fields sanitised like the resolved ones:
    // a NaN drift/amount from a malformed stored config reached
    // native, where max/min folds NaN to the range END (full
    // drift), not the default.
    drift: clamp01(base.drift, DEFAULT_POSTER_ANIMATION.drift),
    elementDrift: clamp01(base.elementDrift, DEFAULT_POSTER_ANIMATION.elementDrift),
    beatPulseAmount: clamp01(
      base.beatPulseAmount,
      DEFAULT_POSTER_ANIMATION.beatPulseAmount,
    ),
    grainLightSweep: base.grainLightSweep === true,
    beatPulse: base.beatPulse === true,
    // Explicit true (not absent): absent animate is the LEGACY
    // moving poster natively; sending true selects the new
    // shader layer as the default for every poster kind.
    animate: posterAnimationOn(base),
    speed:
      loopSeconds && loopSeconds > 0
        ? loopSpeedForPoster(base, loopSeconds)
        : (clampLoopSpeed(base.speed) ?? 1),
    bloomSeconds: clampBloomSeconds(base.bloomSeconds) ?? POSTER_BLOOM_DEFAULT_SECONDS,
    glow: clamp01(base.glow, POSTER_GLOW_DEFAULT),
    depth: clamp01(base.depth, POSTER_DEPTH_DEFAULT),
    shimmer: clamp01(base.shimmer, POSTER_SHIMMER_DEFAULT),
    // Halftone only where it applies: omitted at 0 (native
    // default off), never sent by default.
    ...(halftone > 0 ? { halftone } : {}),
  };
}

/** Loop period of the catalog plate a stored background points
 *  at (animated poster loops), or undefined for still posters,
 *  user images and ambient locations. Panel beat-sync gating +
 *  effective-speed readout read this. */
export function posterLoopSeconds(
  bg: Pick<TakeBackground, 'kind' | 'posterId' | 'uri'> | undefined,
): number | undefined {
  if (!bg || bg.kind !== 'poster' || bg.uri) return undefined;
  return ALL_POSTER_BACKGROUNDS.find((e) => e.id === bg.posterId)?.loopSeconds;
}

/**
 * Animate-switch morph (PREVIEW ONLY): while the switch flips,
 * JS drives the poster animation amount 0->1 (on) / 1->0 (off)
 * so the poster visibly comes alive / settles still — loop
 * plates included (native scales the plate clock by amount:
 * amount 0 freezes the loop on its poster frame, amount 1 is
 * full speed; still posters scale shader/drift the same way).
 *
 * Delivery is a LIVE native channel, not request stamps:
 * rebuilding the preview composition per amount step
 * (createPreview + release + seek restore) costs far more than
 * a frame, so ~100ms quantized steps were the ceiling and the
 * morph stepped visibly. The editor passes this state to
 * NativePreview, which seeds createPreview with it and then
 * mutates the existing preview via setPreviewPosterMorph —
 * amount updates at requestAnimationFrame rate (~60fps) with
 * no rebuild. withPosterAnimationMorph below remains the
 * request-stamp form (fallback/tests); the editor no longer
 * stamps, so morph frames never change requestKey.
 *
 * Ease is easeInOutCubic (posterMorphAmountAt): zero
 * derivative at both ends, so the first frame starts AT the
 * resting amount (the old easeOut first tick snapped to 0.33)
 * and the landing is soft. The final amount is HELD, not
 * cleared: clearing to the native bloom amount snapped the
 * subject whenever the playhead sat inside a bloom window
 * (counter-parallax scale step). Held 1 = fully alive (export
 * still blooms once per poster run from the animate bool);
 * held 0 = exact still, identical to export. The hold ends on
 * the next plate apply / panel unmount / next toggle, which
 * starts from the held amount (mid-flight reversal included).
 *
 * Scope is per-take: takeIds null = every poster clip (panel
 * scope 'all'), otherwise only clips of those takes morph —
 * other takes' posters keep their native bloom/still.
 *
 * Export NEVER carries the amount: backgroundRequestForTake
 * does not emit animationAmount and renderVideo strips the
 * preview-morph seed; export sends the animate bool and plays
 * the native per-run bloom ramp (same amount formula).
 */
export interface PosterMorphState {
  amount: number;
  /** Takes the morph applies to; null = all poster clips. */
  takeIds: string[] | null;
}

let morphState: PosterMorphState | null = null;
let morphRaf: number | null = null;
let morphTimer: ReturnType<typeof setTimeout> | null = null;
const morphListeners = new Set<() => void>();

function setMorphState(state: PosterMorphState | null): void {
  if (
    morphState === state ||
    (morphState !== null &&
      state !== null &&
      morphState.amount === state.amount &&
      morphState.takeIds === state.takeIds)
  ) {
    return;
  }
  morphState = state;
  for (const listener of morphListeners) listener();
}

function stopMorphClock(): void {
  if (morphRaf !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(morphRaf);
  }
  morphRaf = null;
  if (morphTimer) clearTimeout(morphTimer);
  morphTimer = null;
}

/** Cancel any morph AND clear the held amount (plate switch,
 *  panel unmount, Reduce Motion): preview returns to the
 *  animate bool + native per-run bloom. */
export function cancelPosterAnimationMorph(): void {
  stopMorphClock();
  setMorphState(null);
}

/** Start the switch morph toward on (0->1) or off (1->0) over
 *  the bloom duration, from the current/held amount when one
 *  exists. onComplete fires once when the target lands (the
 *  panel defers the animate:false patch until then so a loop
 *  plate keeps its video uri through the morph-off and freezes
 *  onto the same poster frame the still payload then sends). */
export function startPosterAnimationMorph(
  toOn: boolean,
  bloomSeconds = POSTER_BLOOM_DEFAULT_SECONDS,
  options: { takeIds?: string[] | null; onComplete?: () => void } = {},
): void {
  stopMorphClock();
  const takeIds = options.takeIds ?? null;
  const held = morphState?.amount;
  const from =
    held !== undefined && Number.isFinite(held)
      ? Math.min(1, Math.max(0, held))
      : toOn
        ? 0
        : 1;
  const to = toOn ? 1 : 0;
  // NaN bloomSeconds made durationMs NaN: the tick's
  // elapsed >= durationMs never fired and the rAF loop (plus
  // the deferred animate-off patch) hung forever.
  const safeBloom = clampBloomSeconds(bloomSeconds) ?? POSTER_BLOOM_DEFAULT_SECONDS;
  const fullMs = Math.min(3000, Math.max(50, safeBloom * 1000));
  const durationMs = fullMs * Math.abs(to - from);
  if (durationMs < 1) {
    setMorphState({ amount: to, takeIds });
    options.onComplete?.();
    return;
  }
  const startedAt = Date.now();
  const tick = () => {
    const elapsed = Date.now() - startedAt;
    const amount = posterMorphAmountAt(elapsed, durationMs, from, to);
    setMorphState({ amount, takeIds });
    if (elapsed >= durationMs) {
      stopMorphClock();
      // Hold the final amount (see header) — no clear-snap.
      options.onComplete?.();
      return;
    }
    schedule();
  };
  const schedule = () => {
    if (typeof requestAnimationFrame === 'function') {
      morphRaf = requestAnimationFrame(tick);
    } else {
      morphTimer = setTimeout(tick, 16);
    }
  };
  // First frame AT the resting amount: no initial snap.
  setMorphState({ amount: from, takeIds });
  schedule();
}

/** Current morph state (null = no morph/hold; preview uses the
 *  animate bool + native bloom). Editor preview subscribes. */
export function usePosterAnimationMorph(): PosterMorphState | null {
  // LEAF subscribers only: amount updates at rAF rate while the
  // switch morphs, so subscribing a screen-sized component
  // re-renders the whole screen per frame. The editor subscribes
  // inside its NativePreview wrapper leaf, nothing above it.
  return useSyncExternalStore(
    (listener) => {
      morphListeners.add(listener);
      return () => {
        morphListeners.delete(listener);
      };
    },
    () => morphState,
    () => morphState,
  );
}

/** Amount-only view of usePosterAnimationMorph (compat). */
export function usePosterAnimationMorphAmount(): number | null {
  return usePosterAnimationMorph()?.amount ?? null;
}

/**
 * Stamp (or strip) poster.animationAmount on a PREVIEW request
 * — the request-shaped form of the morph. Loop plates are
 * stamped too (native scales their plate clock by amount;
 * amount 0 = frozen poster frame). Scope: a PosterMorphState
 * stamps only its takes' clips (takeIds null = all); a bare
 * number stamps every poster clip; null strips any
 * animationAmount so the request is export-shaped. Returns
 * the request unchanged (same object) when nothing changes.
 * NEVER call this on the export request. (The editor drives
 * the live native channel instead — see header — so morph
 * frames do not rebuild the preview.)
 */
export function withPosterAnimationMorph(
  request: CompositeRequest,
  morph: PosterMorphState | number | null,
): CompositeRequest {
  const rawAmount =
    morph === null ? null : typeof morph === 'number' ? morph : morph.amount;
  const amount =
    rawAmount !== null && Number.isFinite(rawAmount) ? rawAmount : null;
  const takeIds = morph === null || typeof morph === 'number' ? null : morph.takeIds;
  let changed = false;
  const clips = request.clips.map((clip) => {
    const bg = clip.background;
    const poster = bg?.poster;
    if (!bg || !poster) return clip;
    const inScope = takeIds === null || (clip.takeId !== undefined && takeIds.includes(clip.takeId));
    const next =
      amount !== null && inScope ? Math.min(1, Math.max(0, amount)) : undefined;
    if (poster.animationAmount === next) return clip;
    changed = true;
    const nextPoster = { ...poster };
    if (next === undefined) delete nextPoster.animationAmount;
    else nextPoster.animationAmount = next;
    return { ...clip, background: { ...bg, poster: nextPoster } };
  });
  return changed ? { ...request, clips } : request;
}

/**
 * Poster-run identity for one clip background: plate + poster
 * config, or null when the clip carries no poster. Adjacent
 * clips with equal identity form ONE poster run — native
 * reads phase/bloom on the run-local clock (bloom once per
 * run, phase continuous across cuts) and shares the plate
 * under background continuity. Mirrors the native
 * continuityIdentity poster fields (Transitions.swift);
 * animationAmount / bpm / beatOffsetSeconds are excluded —
 * morph and beat phase must not break a run.
 */
export function posterRunIdentity(
  bg: CompositeClipBackground | undefined,
): string | null {
  const poster = bg?.poster;
  if (!bg || !poster) return null;
  // Explicit field list (never object spread): key order in a
  // stored config must not split a run JS-side while native
  // (field-wise continuityIdentity) keeps it whole.
  return JSON.stringify([
    bg.kind,
    bg.catalogId ?? '',
    bg.uri ?? '',
    bg.posterTitle ?? '',
    bg.gradientTop ?? '',
    bg.gradientBottom ?? '',
    bg.backgroundFit ?? 'fill',
    bg.loopSeconds ?? 0,
    bg.loopSpeed ?? 1,
    poster.drift,
    poster.grainLightSweep,
    poster.beatPulse,
    poster.parallax ?? null,
    poster.beatPulseAmount,
    poster.elementDrift,
    poster.animate ?? null,
    poster.speed ?? null,
    poster.bloomSeconds ?? null,
    poster.glow ?? null,
    poster.depth ?? null,
    poster.shimmer ?? null,
    poster.halftone ?? null,
    poster.beatSync ?? null,
  ]);
}

/** Beat timing for the poster payload: the tempo + phase native
 *  requires before it will pulse at all (Transitions.swift gates
 *  on bpm > 20 — a payload without bpm renders the toggle inert),
 *  and the grid a beat-synced loop's quantized loopSpeed was
 *  derived from. No measured tempo exists in project/track
 *  analysis yet (analysis.ts runs on DEFAULT_BPM; no stored
 *  BeatGrid), so the grid is the ASSUMED one (beatGrid.ts:
 *  ASSUMED_BEAT_BPM, anchored at frame 0 = region/cut start; the
 *  panel labels both toggles "assumed 120 BPM"). A future
 *  measured grid passes in here and nothing else changes.
 *  `beatOffsetSeconds` is on the COMPOSITION clock (seconds from
 *  cut start to a beat); withBeatPulseTiming below converts it
 *  to the clock each clip's plate actually reads. Undefined
 *  unless beatPulse (still/moving poster + loop plate alike —
 *  native pulses any poster plate) or beatSync (loop plate) is
 *  on: bpm/offset ride the payload ONLY then, so untouched
 *  posters stay byte-identical. Native's pulse additionally
 *  gates on beatPulse itself, so a beatSync-only payload carries
 *  the tempo without pulsing. */
export function beatPulseTiming(
  poster: Pick<PosterAnimation, 'beatPulse' | 'animate' | 'beatSync'> | undefined,
  grid?: BeatGrid,
  fps = 30,
): { bpm: number; beatOffsetSeconds: number } | undefined {
  // Animate switch off = exact still: no beat timing either.
  if (!poster || (!poster.beatPulse && !poster.beatSync) || !posterAnimationOn(poster)) {
    return undefined;
  }
  const g = sanitizeBeatGrid(grid);
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  return {
    // Native accepts 20 < bpm < 300; the grid sanitiser allows
    // 300 exactly, which native would silently ignore.
    bpm: Math.min(299, g.bpm),
    beatOffsetSeconds: g.offsetFrames / safeFps,
  };
}

/**
 * Stamp beat-pulse timing onto every poster clip in a built
 * request, phase-correct per clip. The native poster clock is
 * RUN-LOCAL (composition time minus the poster run's start —
 * Transitions.swift stageClip): the same poster across adjacent
 * clips blooms once and keeps phase, a changed poster starts a
 * new run. So the composition-clock grid offset is shifted by
 * the clip's RUN start (posterRunStartSeconds over adjacent
 * equal posterRunIdentity), making
 * (runLocal - offset) == (composition - gridOffset): pulses
 * land on the grid anchored at the cut start, loop plates
 * included (their plate clock is run-local too now).
 *
 * Editor preview and Export both run their ONE request through
 * this, so preview == export. Returns the request unchanged
 * (same object) when no clip needs stamping; strips bpm/offset
 * from any poster with neither beatPulse nor beatSync on.
 */
export function withBeatPulseTiming(
  request: CompositeRequest,
  options: { grid?: BeatGrid; fps?: number } = {},
): CompositeRequest {
  const clipStarts: number[] = [];
  let cursorSeconds = 0;
  for (const clip of request.clips) {
    clipStarts.push(cursorSeconds);
    const speed =
      typeof clip.speed === 'number' && Number.isFinite(clip.speed) && clip.speed > 0
        ? Math.min(2, Math.max(0.25, clip.speed))
        : 1;
    const duration =
      typeof clip.durationSeconds === 'number' && Number.isFinite(clip.durationSeconds)
        ? Math.max(0, clip.durationSeconds)
        : 0;
    cursorSeconds += duration / speed;
  }
  const runStarts = posterRunStartSeconds(
    request.clips.map((clip) => posterRunIdentity(clip.background)),
    clipStarts,
  );
  let changed = false;
  const clips = request.clips.map((clip, index) => {
    const bg = clip.background;
    const poster = bg?.poster;
    if (!bg || !poster) return clip;
    const timing = beatPulseTiming(poster, options.grid, options.fps);
    if (!timing) {
      if (poster.bpm === undefined && poster.beatOffsetSeconds === undefined) return clip;
      const nextPoster = { ...poster };
      delete nextPoster.bpm;
      delete nextPoster.beatOffsetSeconds;
      changed = true;
      return { ...clip, background: { ...bg, poster: nextPoster } };
    }
    const beatOffsetSeconds = timing.beatOffsetSeconds - runStarts[index];
    if (poster.bpm === timing.bpm && poster.beatOffsetSeconds === beatOffsetSeconds) return clip;
    changed = true;
    return {
      ...clip,
      background: { ...bg, poster: { ...poster, bpm: timing.bpm, beatOffsetSeconds } },
    };
  });
  return changed ? { ...request, clips } : request;
}

/** Hydration guard: a malformed stored background is dropped (None),
 *  never trusted; valid values pass with numbers clamped to 0..1. */
export function sanitizeTakeBackground(raw: unknown): TakeBackground | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const kind = r.kind as BackgroundKind;
  if (!BACKGROUND_KINDS.includes(kind)) return undefined;
  // Solid/gradient/blurred/transparent/clip fields (pure module):
  // null = the kind's source is missing/malformed — drop to None.
  const kindFields = sanitizeBackgroundKindFields(kind, r);
  if (!kindFields) return undefined;
  const uri = typeof r.uri === 'string' && r.uri ? r.uri : undefined;
  const locationId =
    kind === 'location' && LOCATION_BACKGROUNDS.some((e) => e.id === r.locationId)
      ? (r.locationId as string)
      : undefined;
  const posterId =
    kind === 'poster' && ALL_POSTER_BACKGROUNDS.some((e) => e.id === r.posterId)
      ? (r.posterId as string)
      : undefined;
  // Each kind needs its source, or it renders nothing — drop it.
  if (kind === 'location' && !locationId) return undefined;
  if ((kind === 'video' || kind === 'photo') && !uri) return undefined;
  if (kind === 'poster' && !posterId && !uri) return undefined;
  const p = (r.poster ?? {}) as Record<string, unknown>;
  return {
    kind,
    ...(locationId ? { locationId } : {}),
    ...(posterId ? { posterId } : {}),
    // uri/name belong to user-media kinds only — a stale uri on a
    // colour/clip plate must never reach the native plate loader
    // (clip resolves its uri from sourceTakeId at request build).
    ...(uri && (kind === 'video' || kind === 'photo' || kind === 'poster') ? { uri } : {}),
    ...(typeof r.name === 'string' && r.name && (kind === 'video' || kind === 'photo' || kind === 'poster')
      ? { name: r.name }
      : {}),
    ...kindFields,
    // Plate opacity 0..1, sparse: absent/junk stays absent
    // (= 1 opaque, legacy plates byte-identical); a finite
    // value clamps and round-trips (explicit 1 included — the
    // payload omits it, the stored choice is the user's).
    ...(() => {
      const v = r.backgroundOpacity;
      return typeof v === 'number' && Number.isFinite(v)
        ? { backgroundOpacity: Math.min(1, Math.max(0, v)) }
        : {};
    })(),
    // One Edge slider (-2 tight .. +2 soft); legacy stored
    // `feather` 0..1 converts so old projects keep their edge.
    edge: typeof r.edge === 'number' ? clampEdge(r.edge) : edgeFromLegacyFeather(r.feather),
    lightMatch: clamp01(r.lightMatch, DEFAULT_LIGHT_MATCH),
    // Pro edge overrides, sparse: malformed/all-default drops to
    // absent, so untouched projects hydrate byte-identically.
    ...(() => {
      const edgeDetail = sanitizeEdgeDetail(r.edgeDetail);
      return edgeDetail ? { edgeDetail } : {};
    })(),
    // Pro compositing match (src/lib/compositeMatch.ts):
    // absent stays absent = OFF natively, so pre-existing
    // projects keep their look; a present object (incl. {}
    // or explicit defaults from a new background) is the
    // opt-in and must survive hydration as-is.
    ...(() => {
      const composite = sanitizeCompositeMatch(r.composite);
      return composite ? { composite } : {};
    })(),
    // Person render effect; malformed/'normal' drops
    // to absent (person as filmed) — see src/lib/posterStencil.ts.
    ...(() => {
      const render = sanitizePersonRender(r.render);
      return render ? { render } : {};
    })(),
    // Layered person-effect stack mirror (<= 3); malformed drops
    // to absent so legacy plates hydrate byte-identically.
    ...(() => {
      const renderLayers = sanitizePersonEffectLayers(r.renderLayers);
      return renderLayers ? { renderLayers } : {};
    })(),
    // Legacy projects may carry a removed background field;
    // it is ignored here and dropped from the sanitised shape
    // (person isolation is the only matte path).
    ...(kind === 'poster'
      ? {
          poster: {
            drift: clamp01(p.drift, DEFAULT_POSTER_ANIMATION.drift),
            grainLightSweep: typeof p.grainLightSweep === 'boolean' ? p.grainLightSweep : DEFAULT_POSTER_ANIMATION.grainLightSweep,
            beatPulse: typeof p.beatPulse === 'boolean' ? p.beatPulse : DEFAULT_POSTER_ANIMATION.beatPulse,
            elementDrift: clamp01(p.elementDrift, DEFAULT_POSTER_ANIMATION.elementDrift),
            beatPulseAmount: clamp01(p.beatPulseAmount, DEFAULT_POSTER_ANIMATION.beatPulseAmount),
            // Loop speed/beat-sync only when stored — absent
            // stays absent (= 1x, no sync), old projects and
            // their payloads unchanged.
            ...(() => {
              const speed = clampLoopSpeed(p.speed);
              return speed !== undefined ? { speed } : {};
            })(),
            ...(p.beatSync === true ? { beatSync: true } : {}),
            // Animate switch: only `false` stored (absent = ON).
            ...(p.animate === false ? { animate: false } : {}),
            ...(() => {
              const bloomSeconds = clampBloomSeconds(p.bloomSeconds);
              return bloomSeconds !== undefined ? { bloomSeconds } : {};
            })(),
            // Shader amounts only when stored (absent = native
            // defaults; halftone absent = catalog style default
            // or off — resolvedPosterAnimation).
            ...(['glow', 'depth', 'shimmer', 'halftone'] as const).reduce<
              Partial<Record<'glow' | 'depth' | 'shimmer' | 'halftone', number>>
            >((acc, key) => {
              const v = p[key];
              if (typeof v === 'number' && Number.isFinite(v)) {
                acc[key] = Math.min(1, Math.max(0, v));
              }
              return acc;
            }, {}),
          },
        }
      : {}),
  };
}

/**
 * ------------------------------------------------------------------
 * Per-take effects stack: background plate + mask + person effect
 * + look, each owned by the take (src/types.ts TakeMaskSettings /
 * TakeEffectsPatch). Before this, mask + person effect lived ONLY
 * inside TakeBackground — clearing the plate to None destroyed
 * them, an apply-to-all plate switch overwrote every take's edge/
 * render with the selected take's, and the look was project-only.
 * Now: Take.mask / Take.personEffect / Take.look are the owners,
 * mirrored into the background's embedded fields on write (the
 * panel and payload keep reading the shape they always did), and
 * resolveTakeEffects is the one read path. Shuffle preserves the
 * whole stack for free — EDL segments reference take ids and the
 * request builders resolve the stack by take id, exactly like
 * the background always did.
 * ------------------------------------------------------------------
 */

export const DEFAULT_MASK_SETTINGS: TakeMaskSettings = {
  edge: DEFAULT_EDGE,
  lightMatch: DEFAULT_LIGHT_MATCH,
};

/** Hydration guard for Take.mask; malformed = absent (the
 *  background's embedded values / defaults apply instead). */
export function sanitizeTakeMask(raw: unknown): TakeMaskSettings | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const edgeDetail = sanitizeEdgeDetail(r.edgeDetail);
  const composite = sanitizeCompositeMatch(r.composite);
  // Any legacy removed field on r is ignored/dropped: the
  // sanitised mask is built field-by-field above.
  return {
    edge: typeof r.edge === 'number' ? clampEdge(r.edge) : DEFAULT_EDGE,
    lightMatch: clamp01(r.lightMatch, DEFAULT_LIGHT_MATCH),
    ...(edgeDetail ? { edgeDetail } : {}),
    ...(composite ? { composite } : {}),
  };
}

/** Hydration guard for a stored look (take or project): unknown
 *  preset ids pass (lookPresetById falls back to Original),
 *  intensity/overrides clamp to the legal ranges, junk drops. */
export function sanitizeTakeLook(raw: unknown): ProjectLook | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.presetId !== 'string' || !r.presetId) return undefined;
  const overrides: Partial<LookParams> = {};
  if (r.overrides && typeof r.overrides === 'object') {
    for (const key of Object.keys(LOOK_PARAM_RANGES) as (keyof LookParams)[]) {
      const v = (r.overrides as Record<string, unknown>)[key];
      if (typeof v === 'number' && Number.isFinite(v)) {
        const range = LOOK_PARAM_RANGES[key];
        overrides[key] = Math.min(range.max, Math.max(range.min, v));
      }
    }
  }
  return {
    presetId: r.presetId,
    intensity: clamp01(r.intensity, 1),
    ...(Object.keys(overrides).length > 0 ? { overrides } : {}),
  };
}

/** Hydration guard for Take.personEffect (same guard as the
 *  background's embedded render; 'normal'/malformed = Natural). */
export function sanitizeTakePersonEffect(raw: unknown): PersonRenderConfig | undefined {
  return sanitizePersonRender(raw);
}

/** The three stack fields persistence should sanitise on a stored
 *  take (src/lib/persistence.ts sanitizeTake spreads the raw take,
 *  so without this a malformed mask/personEffect/look would be
 *  re-saved forever; resolveTakeEffects sanitises at read either
 *  way, so rendering is safe before persistence adopts this). */
export function sanitizeTakeEffectsFields(raw: {
  mask?: unknown;
  personEffect?: unknown;
  personEffectLayers?: unknown;
  look?: unknown;
}): Pick<Take, 'mask' | 'personEffect' | 'personEffectLayers' | 'look'> {
  const mask = sanitizeTakeMask(raw.mask);
  const personEffect = sanitizeTakePersonEffect(raw.personEffect);
  const personEffectLayers = sanitizePersonEffectLayers(raw.personEffectLayers);
  const look = sanitizeTakeLook(raw.look);
  return {
    ...(mask ? { mask } : {}),
    ...(personEffect ? { personEffect } : {}),
    ...(personEffectLayers ? { personEffectLayers } : {}),
    ...(look ? { look } : {}),
  };
}

export function clonePersonEffectLayers(
  layers: readonly PersonEffectLayer[],
): PersonEffectLayer[] {
  return layers.map((layer) => ({
    render: clonePersonEffect(layer.render),
    opacity: layer.opacity,
    blend: layer.blend,
  }));
}

export function cloneTakeMask(mask: TakeMaskSettings): TakeMaskSettings {
  return {
    edge: mask.edge,
    lightMatch: mask.lightMatch,
    ...(mask.edgeDetail ? { edgeDetail: { ...mask.edgeDetail } } : {}),
    ...(mask.composite ? { composite: { ...mask.composite } } : {}),
  };
}

export function cloneTakeLook(look: ProjectLook): ProjectLook {
  return {
    presetId: look.presetId,
    intensity: look.intensity,
    ...(look.overrides ? { overrides: { ...look.overrides } } : {}),
  };
}

export function clonePersonEffect(effect: PersonRenderConfig): PersonRenderConfig {
  return { ...effect, posterizePalette: [...effect.posterizePalette] };
}

/** Deep copy of a plate (nested poster/render/edgeDetail/
 *  composite included) — apply-to-all must never share
 *  one object across takes, or a later per-take edit would
 *  appear to edit every take that shares the reference. */
export function cloneTakeBackground(bg: TakeBackground): TakeBackground {
  // Strip any legacy removed field an unsanitised old project
  // object may still carry, so clones never re-save it.
  const { keying: _legacyKeying, ...rest } = bg as TakeBackground & {
    keying?: unknown;
  };
  void _legacyKeying;
  return {
    ...rest,
    ...(bg.poster ? { poster: { ...bg.poster } } : {}),
    ...(bg.render ? { render: clonePersonEffect(bg.render) } : {}),
    ...(bg.renderLayers
      ? { renderLayers: clonePersonEffectLayers(bg.renderLayers) }
      : {}),
    ...(bg.edgeDetail ? { edgeDetail: { ...bg.edgeDetail } } : {}),
    ...(bg.composite ? { composite: { ...bg.composite } } : {}),
  };
}

function maskFromBackground(bg: TakeBackground): TakeMaskSettings {
  return cloneTakeMask({
    edge: bg.edge,
    lightMatch: bg.lightMatch,
    ...(bg.edgeDetail ? { edgeDetail: bg.edgeDetail } : {}),
    ...(bg.composite ? { composite: bg.composite } : {}),
  });
}

/**
 * The ONE read path for a take's stack. Precedence per layer:
 * mask = Take.mask, else the plate's embedded fields, else
 * defaults; person effect = Take.personEffect, else the plate's
 * embedded render, else Natural; look = Take.look, else the
 * project look, else none. Everything returned is sanitised and
 * freshly cloned — callers may not mutate a take through it.
 */
export function resolveTakeEffects(
  take: Take | undefined,
  projectLook?: ProjectLook | null,
): ResolvedTakeEffects {
  const background = sanitizeTakeBackground(take?.background);
  const ownLook = sanitizeTakeLook(take?.look);
  const inheritedLook = ownLook ? undefined : sanitizeTakeLook(projectLook);
  const personEffectLayers =
    sanitizePersonEffectLayers(take?.personEffectLayers) ??
    (background?.renderLayers
      ? clonePersonEffectLayers(background.renderLayers)
      : undefined);
  const personEffect =
    sanitizeTakePersonEffect(take?.personEffect) ??
    (personEffectLayers?.[0]
      ? clonePersonEffect(personEffectLayers[0].render)
      : background?.render
        ? clonePersonEffect(background.render)
        : undefined);
  return {
    ...(background ? { background: cloneTakeBackground(background) } : {}),
    mask:
      sanitizeTakeMask(take?.mask) ??
      (background ? maskFromBackground(background) : { ...DEFAULT_MASK_SETTINGS }),
    ...(personEffect ? { personEffect: clonePersonEffect(personEffect) } : {}),
    ...(personEffectLayers
      ? { personEffectLayers: clonePersonEffectLayers(personEffectLayers) }
      : {}),
    ...(ownLook || inheritedLook
      ? { look: cloneTakeLook((ownLook ?? inheritedLook) as ProjectLook) }
      : {}),
    lookSource: ownLook ? 'take' : inheritedLook ? 'project' : 'none',
  };
}

/** Editor hook form of resolveTakeEffects (memoised on the take
 *  object + project look identity, both store-stable). */
export function useTakeEffects(
  take: Take | undefined,
  projectLook?: ProjectLook | null,
): ResolvedTakeEffects {
  return useMemo(() => resolveTakeEffects(take, projectLook), [take, projectLook]);
}

/** Snapshot of a take's stack as a patch — "copy this take's
 *  effects to…" / apply-to-all source. The look snapshots as the
 *  take's OWN look (null = inherit), never the resolved project
 *  look, so copying an inheriting take makes targets inherit. */
export function takeEffectsPatchFromTake(take: Take): TakeEffectsPatch {
  const effects = resolveTakeEffects(take);
  const ownLook = sanitizeTakeLook(take.look);
  return {
    background: effects.background ? cloneTakeBackground(effects.background) : null,
    mask: cloneTakeMask(effects.mask),
    personEffect: effects.personEffect ? clonePersonEffect(effects.personEffect) : null,
    personEffectLayers: effects.personEffectLayers
      ? clonePersonEffectLayers(effects.personEffectLayers)
      : null,
    look: ownLook ? cloneTakeLook(ownLook) : null,
  };
}

/** Mirror the stack owners into a plate's embedded fields (the
 *  shape MaskPanel + the payload have always read). */
function mirrorStackIntoBackground(
  bg: TakeBackground,
  mask: TakeMaskSettings,
  personEffect: PersonRenderConfig | undefined,
  personEffectLayers?: PersonEffectLayer[] | undefined,
): TakeBackground {
  const next = cloneTakeBackground(bg);
  next.edge = mask.edge;
  next.lightMatch = mask.lightMatch;
  if (mask.edgeDetail) next.edgeDetail = { ...mask.edgeDetail };
  else delete next.edgeDetail;
  if (mask.composite) next.composite = { ...mask.composite };
  else delete next.composite;
  if (personEffect) next.render = clonePersonEffect(personEffect);
  else delete next.render;
  if (personEffectLayers) next.renderLayers = clonePersonEffectLayers(personEffectLayers);
  else delete next.renderLayers;
  return next;
}

/**
 * Apply one stack patch to one take (pure; the store maps it
 * over the targeted takes). Absent patch fields keep the take's
 * own layer — a plate switch therefore preserves mask, person
 * effect and look, and clearing the plate (background: null)
 * keeps all three for when a plate comes back.
 *
 * `backgroundAuthoritative` is for the legacy applyTakeBackground
 * function form (MaskPanel sliders): the returned plate's
 * embedded edge/render ARE the edit, so mask/person effect are
 * derived from it. The value form is a plate template: its
 * embedded edge/render are the SELECTED take's, and must not
 * overwrite each target take's own stack.
 */
export function applyTakeEffectsToTake(
  take: Take,
  patch: TakeEffectsPatch,
  options: { backgroundAuthoritative?: boolean } = {},
): Take {
  const current = resolveTakeEffects(take);
  const touchesStack =
    'background' in patch ||
    'mask' in patch ||
    'personEffect' in patch ||
    'personEffectLayers' in patch;

  let background =
    'background' in patch
      ? sanitizeTakeBackground(patch.background ?? undefined)
      : current.background;
  let mask = current.mask;
  let personEffect = current.personEffect;
  let personEffectLayers = current.personEffectLayers;
  if (options.backgroundAuthoritative && 'background' in patch && background) {
    mask = maskFromBackground(background);
    personEffectLayers = background.renderLayers
      ? clonePersonEffectLayers(background.renderLayers)
      : undefined;
    personEffect = personEffectLayers?.[0]
      ? clonePersonEffect(personEffectLayers[0].render)
      : background.render
        ? clonePersonEffect(background.render)
        : undefined;
  }
  // Composite migration (QA P1-5): a take getting its FIRST
  // background (no stored plate, no kept mask stack) is new
  // work — stamp the subtle shadow/colour-match defaults
  // explicitly (opt-in). A take that already had a plate or a
  // kept mask with composite absent is pre-existing work:
  // absent stays absent = OFF, its look is preserved. The
  // panel's `base` stamps the same defaults, but the value
  // form treats the plate as a template and the take's own
  // mask wins in the mirror below, so the stamp must land
  // here to survive.
  if (
    'background' in patch &&
    background &&
    !take.background &&
    !take.mask &&
    !mask.composite
  ) {
    mask = { ...mask, composite: newBackgroundComposite() };
  }
  if ('mask' in patch) {
    mask = patch.mask
      ? (sanitizeTakeMask(patch.mask) ?? { ...DEFAULT_MASK_SETTINGS })
      : { ...DEFAULT_MASK_SETTINGS };
  }
  if ('personEffect' in patch) {
    personEffect = sanitizeTakePersonEffect(patch.personEffect ?? undefined);
    // A single-effect edit is authoritative over any stack unless
    // the same patch also carries the stack (layer UI sends both).
    if (!('personEffectLayers' in patch)) personEffectLayers = undefined;
  }
  if ('personEffectLayers' in patch) {
    personEffectLayers = sanitizePersonEffectLayers(
      patch.personEffectLayers ?? undefined,
    );
    if (personEffectLayers?.[0]) {
      personEffect = clonePersonEffect(personEffectLayers[0].render);
    } else if (patch.personEffectLayers === null && !('personEffect' in patch)) {
      // Clearing the stack alone keeps the single effect.
    }
  }
  const look =
    'look' in patch ? sanitizeTakeLook(patch.look ?? undefined) : sanitizeTakeLook(take.look);

  const next: Take = { ...take };
  if (touchesStack) {
    next.mask = cloneTakeMask(mask);
    if (personEffect) next.personEffect = clonePersonEffect(personEffect);
    else delete next.personEffect;
    if (personEffectLayers) {
      next.personEffectLayers = clonePersonEffectLayers(personEffectLayers);
    } else delete next.personEffectLayers;
    if (background) {
      next.background = mirrorStackIntoBackground(
        background,
        mask,
        personEffect,
        personEffectLayers,
      );
    }
    else delete next.background;
  }
  if ('look' in patch) {
    if (look) next.look = cloneTakeLook(look);
    else delete next.look;
  }
  return next;
}

/**
 * Apply a stack patch (or a per-take patch function) to the
 * selected takes or every take — the apply-to-selected /
 * apply-to-all core the store wraps. Untouched takes keep their
 * object identity; every targeted take gets deep-cloned layers,
 * so takes never share a background/mask/effect/look object.
 */
export function applyEffectsToTakes(
  takes: readonly Take[],
  takeIds: readonly string[] | 'all',
  patch: TakeEffectsPatch | ((take: Take) => TakeEffectsPatch),
  options: { backgroundAuthoritative?: boolean } = {},
): Take[] {
  return takes.map((take) => {
    if (takeIds !== 'all' && !takeIds.includes(take.id)) return take;
    return applyTakeEffectsToTake(
      take,
      typeof patch === 'function' ? patch(take) : patch,
      options,
    );
  });
}

/** True when this take's clips read the precomputed person mask
 *  (a plate is on — person isolation always needs the mask). A
 *  person effect with NO plate is dormant — the native stage
 *  renders effects over a plate — so it needs no mask until a
 *  plate is chosen (hasDormantPersonEffect surfaces that state). */
export function takeNeedsPersonMask(take: Take | undefined): boolean {
  const effects = resolveTakeEffects(take);
  return !!effects.background;
}

export function hasDormantPersonEffect(take: Take | undefined): boolean {
  const effects = resolveTakeEffects(take);
  return !!effects.personEffect && !effects.background;
}

/** Resolved numeric grade for one take's clips (own look wins,
 *  else the project look; null = ungraded). */
export function lookParamsForTake(
  take: Take | undefined,
  projectLook?: ProjectLook | null,
): LookParams | null {
  return resolveLookParams(resolveTakeEffects(take, projectLook).look);
}

/**
 * Stamp per-take looks onto a built composite request: every
 * clip whose take carries its OWN look gets `look` (the resolved
 * numeric grade, null for an explicit Original) +
 * `lookIsOverride: true`; clips without one are untouched and
 * inherit the request-level `look` (the project grade), exactly
 * as before. When no clip's take has an own look the request is
 * returned unchanged (same object — legacy requests stay
 * byte-identical). Editor preview and Export must BOTH run
 * their request through this, like withBeatPulseTiming, so
 * preview == export; shuffle needs no handling because clips
 * carry takeId and the stamp follows the take.
 *
 * NATIVE CONTRACT (shipped): CompositeClipInput carries
 * `look?: ResolvedLookParams | null` + `lookIsOverride?: boolean`
 * (modules/mvmt-compositor/src/index.ts), and the builder grades
 * each span by its clip's own look when lookIsOverride is set
 * (null = ungraded) instead of the request grade.
 */
export function withPerTakeLooks(
  request: CompositeRequest,
  takes: readonly Take[],
): CompositeRequest {
  const ownLookByTakeId = new Map<string, ProjectLook>();
  for (const take of takes) {
    const own = sanitizeTakeLook(take.look);
    if (own) ownLookByTakeId.set(take.id, own);
  }
  if (ownLookByTakeId.size === 0) return request;
  let changed = false;
  const clips = request.clips.map((clip) => {
    const own = clip.takeId ? ownLookByTakeId.get(clip.takeId) : undefined;
    if (!own) return clip;
    changed = true;
    return {
      ...clip,
      look: resolveLookParams(own),
      lookIsOverride: true,
    } as typeof clip & { look: LookParams | null; lookIsOverride: true };
  });
  return changed ? { ...request, clips } : request;
}

/**
 * Bundled-asset resolution: a catalog entry's require()d still or
 * video loop → on-device file URI for the native plate loader.
 * Same mechanism as resolveWatermarkUri (src/lib/watermark.ts):
 * Asset.fromModule(moduleId).downloadAsync() materialises the
 * bundled file (a local copy/check for embedded assets, never a
 * network fetch in a release build) and localUri is what native
 * loads. Keyed by Metro module id only — no filename is ever
 * consulted, so detail variants, -vertical/-horizontal suffixes
 * and subfolders all resolve identically; the catalog entry is
 * the single source of which file renders.
 *
 * backgroundRequestForTake is synchronous (called inside the
 * editor/export request memos), so resolution is cached: a miss
 * kicks the async resolve and that build carries the gradient
 * fallback; when the URI lands, subscribers are notified and
 * useBundledBackgroundAssetsVersion() bumps, rebuilding the
 * request with the real artwork. Resolution NEVER throws and a
 * failure is not cached — the next request retries, and until
 * one succeeds the gradient plate renders (never black).
 */
const bundledUriCache = new Map<number, string>();
const bundledUriInflight = new Map<number, Promise<string | null>>();
const bundledUriListeners = new Set<() => void>();
let bundledUriVersion = 0;
// Batched notification (2026-12-26): every resolved URI used to
// bump the version on its own, so preparing a handful of plates
// re-rendered the editor and rebuilt the preview request once
// PER ASSET. Resolutions now coalesce: a burst landing in the
// same tick notifies once (microtask), and an explicit prepare
// batch (withBundledUriNotifyBatch) holds the bump until the
// whole batch settles, however staggered the individual
// downloadAsync completions are — one version bump, one rebuild.
let bundledUriNotifyPending = false;
let bundledUriNotifyScheduled = false;
let bundledUriNotifyBatchDepth = 0;

function flushBundledUriNotify(force = false): void {
  // A finishing batch force-flushes even if another batch is
  // still running: overlapping prepares (editor needed-plates +
  // panel ambient warm-up) must not hold each other's artwork
  // hostage — at most one bump per batch completion.
  if (!bundledUriNotifyPending || (bundledUriNotifyBatchDepth > 0 && !force)) return;
  bundledUriNotifyPending = false;
  bundledUriVersion += 1;
  for (const listener of bundledUriListeners) listener();
}

function notifyBundledUriResolved(): void {
  bundledUriNotifyPending = true;
  if (bundledUriNotifyBatchDepth > 0 || bundledUriNotifyScheduled) return;
  bundledUriNotifyScheduled = true;
  void Promise.resolve().then(() => {
    bundledUriNotifyScheduled = false;
    flushBundledUriNotify();
  });
}

/** Run an async prepare as one notification batch: URI
 *  resolutions inside it mark the version dirty but subscribers
 *  hear about it once per batch completion, not per asset. */
async function withBundledUriNotifyBatch<T>(run: () => Promise<T>): Promise<T> {
  bundledUriNotifyBatchDepth += 1;
  try {
    return await run();
  } finally {
    bundledUriNotifyBatchDepth -= 1;
    flushBundledUriNotify(true);
  }
}

/** Resolve one bundled asset module (still or video) to its local
 *  file URI, or null on failure. Cached per module id. */
export function resolveBundledAssetUri(moduleId: number): Promise<string | null> {
  const cached = bundledUriCache.get(moduleId);
  if (cached) return Promise.resolve(cached);
  let inflight = bundledUriInflight.get(moduleId);
  if (!inflight) {
    inflight = (async () => {
      try {
        const asset = Asset.fromModule(moduleId);
        // Embedded/updates assets may already carry a localUri;
        // downloadAsync is then a no-op check, not a fetch.
        if (!asset.localUri) await asset.downloadAsync();
        return asset.localUri ?? null;
      } catch {
        return null;
      }
    })();
    bundledUriInflight.set(moduleId, inflight);
    void inflight.then((uri) => {
      bundledUriInflight.delete(moduleId);
      if (uri && bundledUriCache.get(moduleId) !== uri) {
        bundledUriCache.set(moduleId, uri);
        notifyBundledUriResolved();
      }
    });
  }
  return inflight;
}

/** Synchronous cache read for the request builder: the resolved
 *  URI if known, else undefined + an async resolve kicked off
 *  (the version bump rebuilds the request when it lands). */
export function bundledAssetUriSync(moduleId: number | undefined): string | undefined {
  if (moduleId === undefined) return undefined;
  const cached = bundledUriCache.get(moduleId);
  if (cached) return cached;
  void resolveBundledAssetUri(moduleId);
  return undefined;
}

// backgroundModuleForAspect (pure, backgroundKinds.ts): wide
// aspects pick imageHorizontal/videoHorizontal, portrait/square
// the vertical variant; animate-off loop plates pick the still.

/** A catalog entry's bundled artwork URI for an output aspect +
 *  animate state, sync-cache form. */
export function bundledBackgroundUriSync(
  entry: BackgroundCatalogEntry | undefined,
  aspect?: AspectRatioId,
  animate = true,
): string | undefined {
  return bundledAssetUriSync(backgroundModuleForAspect(entry, aspect, animate));
}

/** Pre-resolve ambient location videos so first selection renders
 *  immediately. Poster stills AND loops resolve on demand
 *  (bundledAssetUriSync kicks + version-bump rebuild; export
 *  gates on it): the full poster catalog is hundreds of MB of
 *  loops, and materialising it on editor mount would copy the
 *  lot into the asset cache for one selected plate. Safe to
 *  call repeatedly; failures resolve to the gradient fallback. */
export async function prepareBundledBackgroundAssets(): Promise<void> {
  const moduleIds = new Set<number>();
  for (const entry of LOCATION_BACKGROUNDS) {
    if (!backgroundEntryHasVideo(entry)) continue;
    if (entry.image !== undefined) moduleIds.add(entry.image);
    if (entry.video !== undefined) moduleIds.add(entry.video);
    if (entry.videoVertical !== undefined) moduleIds.add(entry.videoVertical);
    if (entry.videoHorizontal !== undefined) moduleIds.add(entry.videoHorizontal);
  }
  // One batched version bump for the whole ambient set, never
  // one rebuild per resolved plate. (Editor open no longer
  // calls this at all — it prepares only the plates its cut
  // actually uses via prepareBundledBackgroundAssetsForTakes;
  // this remains the Mask panel / Export warm-up.)
  await withBundledUriNotifyBatch(() =>
    Promise.all([...moduleIds].map((id) => resolveBundledAssetUri(id))),
  );
}

/**
 * Pre-resolve the bundled artwork the preview actually needs —
 * catalog entries named by the given takes' backgrounds (poster
 * or ambient location), never the whole catalog. The editor
 * passes `takeIds` (only the takes in the current cut) and
 * `aspect`, so exactly ONE module per plate resolves: the
 * aspect+animate variant backgroundRequestForTake will send.
 * The other orientation / animate-off still stays untouched
 * until an aspect or animate flip actually needs it (the
 * editor re-runs this then; bundledAssetUriSync also kicks on
 * demand). Without `aspect` every variant of each used entry
 * resolves (legacy callers/tests that flip aspect against the
 * cache). Returns the labels whose needed artwork failed to
 * resolve: the caller names them in a visible error (preview
 * chip; export stops outright via
 * resolveBundledBackgroundArtworkForRequest) — a missing asset
 * is never a silent gradient. User-media plates (uri set) and
 * gradient-only entries are skipped. Safe to call repeatedly;
 * resolution is cached/deduped, failures retry next call, and
 * subscribers get ONE batched version bump for the whole set.
 */
export async function prepareBundledBackgroundAssetsForTakes(
  takes: readonly Take[],
  options: {
    /** Output aspect: resolve only the variant it renders. */
    aspect?: AspectRatioId;
    /** Restrict to these takes (the editor's current cut). */
    takeIds?: readonly string[];
    /** Extra catalog plates the cut renders without a take
     *  background naming them (forced-mask default poster). */
    catalogIds?: readonly string[];
  } = {},
): Promise<string[]> {
  const wanted = options.takeIds ? new Set(options.takeIds) : null;
  const plates = new Map<string, { entry: BackgroundCatalogEntry; moduleIds: Set<number> }>();
  for (const take of takes) {
    if (wanted && !wanted.has(take.id)) continue;
    const bg = resolveTakeEffects(take).background;
    if (!bg || bg.uri) continue;
    const entry = catalogEntryById(
      bg.kind === 'location' ? bg.locationId : bg.kind === 'poster' ? bg.posterId : undefined,
    );
    if (!entry) continue;
    let plate = plates.get(entry.id);
    if (!plate) {
      plate = { entry, moduleIds: new Set<number>() };
      plates.set(entry.id, plate);
    }
    if (options.aspect === undefined) {
      for (const id of [
        entry.image,
        entry.imageHorizontal,
        entry.video,
        entry.videoVertical,
        entry.videoHorizontal,
      ]) {
        if (id !== undefined) plate.moduleIds.add(id);
      }
    } else {
      // The exact module the request builder sends for this
      // plate (animate-off loop = still variant, wide aspect =
      // horizontal variant) — nothing else materialises.
      const animate = bg.kind !== 'poster' || posterAnimationOn(bg.poster);
      const moduleId = backgroundModuleForAspect(entry, options.aspect, animate);
      if (moduleId !== undefined) plate.moduleIds.add(moduleId);
    }
  }
  for (const catalogId of options.catalogIds ?? []) {
    const entry = catalogEntryById(catalogId);
    if (!entry || plates.has(entry.id)) continue;
    const moduleIds = new Set<number>();
    if (options.aspect === undefined) {
      for (const id of [
        entry.image,
        entry.imageHorizontal,
        entry.video,
        entry.videoVertical,
        entry.videoHorizontal,
      ]) {
        if (id !== undefined) moduleIds.add(id);
      }
    } else {
      const moduleId = backgroundModuleForAspect(entry, options.aspect, true);
      if (moduleId !== undefined) moduleIds.add(moduleId);
    }
    plates.set(entry.id, { entry, moduleIds });
  }
  const unresolved: string[] = [];
  await withBundledUriNotifyBatch(() =>
    Promise.all(
      [...plates.values()].map(async ({ entry, moduleIds }) => {
        if (moduleIds.size === 0) return;
        const uris = await Promise.all(
          [...moduleIds].map((id) => resolveBundledAssetUri(id)),
        );
        if (uris.some((uri) => !uri)) unresolved.push(entry.label);
      }),
    ),
  );
  return unresolved.sort();
}

function catalogEntryById(catalogId: string | undefined): BackgroundCatalogEntry | undefined {
  if (!catalogId) return undefined;
  return [...LOCATION_BACKGROUNDS, ...ALL_POSTER_BACKGROUNDS].find((e) => e.id === catalogId);
}

/** True when the request carries a catalog background whose
 *  bundled artwork has NOT resolved into the payload yet (entry
 *  has image/video, clip has no `uri`) — rendering now would
 *  silently ship the gradient fallback plate. Gradient-only
 *  catalog entries and user-media clips never count. */
export function requestNeedsBundledBackgroundArtwork(request: CompositeRequest): boolean {
  return request.clips.some((clip) => {
    const bg = clip.background;
    if (!bg || bg.uri) return false;
    const entry = catalogEntryById(bg.catalogId);
    return (
      backgroundModuleForAspect(entry, request.aspect, bg.poster?.animate !== false) !==
      undefined
    );
  });
}

/**
 * Export gate core: resolve the bundled artwork for every
 * catalog background IN THIS REQUEST and patch the resolved
 * file URIs into a copy of it. `unresolvedLabels` names the
 * entries that still failed — the caller must stop with a
 * visible error, never render the gradient in their place.
 * Never throws (the resolver never does); returns the request
 * unchanged (same object) when nothing needed resolving.
 */
export async function resolveBundledBackgroundArtworkForRequest(
  request: CompositeRequest,
): Promise<{ request: CompositeRequest; unresolvedLabels: string[] }> {
  const unresolved = new Set<string>();
  let changed = false;
  // Batched: resolving the request's plates bumps subscribers
  // once at the end, not once per clip artwork.
  const clips = await withBundledUriNotifyBatch(() =>
    Promise.all(
      request.clips.map(async (clip) => {
        const bg = clip.background;
        if (!bg || bg.uri) return clip;
        const entry = catalogEntryById(bg.catalogId);
        // The aspect+animate-appropriate module, exactly what
        // backgroundRequestForTake would have sent — never the
        // picker still in place of a playing loop, and never the
        // video file for a frozen (animate-off) loop poster.
        const moduleId = backgroundModuleForAspect(
          entry,
          request.aspect,
          bg.poster?.animate !== false,
        );
        if (!entry || moduleId === undefined) return clip;
        const uri = await resolveBundledAssetUri(moduleId);
        if (!uri) {
          unresolved.add(entry.label);
          return clip;
        }
        changed = true;
        return { ...clip, background: { ...bg, uri } };
      }),
    ),
  );
  return {
    request: changed ? { ...request, clips } : request,
    unresolvedLabels: [...unresolved],
  };
}

/** Version counter that bumps once per BATCH of bundled
 *  background URI resolutions (see notifyBundledUriResolved).
 *  Editor/Export include it in their request-memo deps so a
 *  gradient-fallback build rebuilds with the real artwork —
 *  once for the whole set, not once per plate. */
export function useBundledBackgroundAssetsVersion(): number {
  return useSyncExternalStore(
    (listener) => {
      bundledUriListeners.add(listener);
      return () => {
        bundledUriListeners.delete(listener);
      };
    },
    () => bundledUriVersion,
    () => bundledUriVersion,
  );
}

/**
 * The stored-config shape of the default poster plate a
 * forced-mask cut falls back to (maskEnabled === true, take has
 * no plate, and no cut effect — a cut effect stages over the
 * original room instead): the Mask panel's starting plate,
 * carrying the take's dormant mask settings in the embedded
 * fields like any plate the panel writes. The dormant person effect/layers are
 * NOT copied in here — backgroundRequestForTake reads them from
 * the resolved stack owners, exactly as it does over a real
 * plate, so forcing a cut wakes the whole dormant stack.
 */
export function defaultMaskPosterBackground(mask: TakeMaskSettings): TakeBackground {
  return {
    kind: 'poster',
    posterId: DEFAULT_MASK_POSTER.posterId,
    edge: mask.edge,
    lightMatch: mask.lightMatch,
    ...(mask.edgeDetail ? { edgeDetail: { ...mask.edgeDetail } } : {}),
    ...(mask.composite ? { composite: { ...mask.composite } } : {}),
    poster: { ...DEFAULT_POSTER_ANIMATION },
  };
}

/** Resolved plate-opacity payload fields: segment override
 *  wins over the take plate's backgroundOpacity; absent = 1.
 *  Emitted only when < 1 so untouched payloads stay
 *  byte-identical (payload absent = 1). Junk reads as absent. */
function backgroundOpacityPayload(
  override: unknown,
  plateOpacity: unknown,
): { backgroundOpacity?: number } {
  const clean = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v)
      ? Math.min(1, Math.max(0, v))
      : undefined;
  const resolved = clean(override) ?? clean(plateOpacity) ?? 1;
  return resolved < 1 ? { backgroundOpacity: resolved } : {};
}

/** Clone-source payload fields: segment cloneTakeId resolved to
 *  that take's CURRENT uri from options.takes (the clip-plate
 *  pattern). Missing/self/junk drops both fields — the clone
 *  modes then copy the cut's own person, never a stale file. */
function cloneSourcePayload(
  cloneTakeId: unknown,
  selfTakeId: string | undefined,
  takes: readonly Take[] | undefined,
): { cloneTakeId?: string; cloneUri?: string } {
  if (typeof cloneTakeId !== 'string' || !cloneTakeId) return {};
  if (cloneTakeId === selfTakeId) return {};
  const uri = takes?.find((t) => t.id === cloneTakeId)?.uri;
  return uri ? { cloneTakeId, cloneUri: uri } : {};
}

/** Stored config → per-clip request payload (undefined = None).
 *  Project framing (person scale/offset, background fit) rides the
 *  same payload — omitted at defaults so untouched projects send
 *  exactly what they sent before framing existed.
 *
 *  `options.maskEnabled` is the segment's per-cut mask override
 *  (EdlSegment.maskEnabled, forwarded by edlToCompositeRequest —
 *  the one preview=export builder): absent inherits the take
 *  exactly as before; false suppresses the plate/effect for
 *  this cut (original room); true forces masked — the take's
 *  plate when it has one, else (only when no cut effect is
 *  present) the default poster plate above with the take's
 *  dormant mask/effect stack riding it. A cut effect with no
 *  chosen plate never invents that poster: outline over the
 *  untouched original room is the main thing, forced or not.
 *
 *  `options.maskEffect` / `options.outlineOnly` are the
 *  segment's per-cut outline fields (EdlSegment.maskEffect /
 *  outlineOnly, forwarded as CutMaskOverride). The take's
 *  plate resolves FIRST: a resolved plate (poster/ambient/
 *  yours/any kind, opacity included) wins over a legacy
 *  outlineOnly true in EVERY effect state — cut effect,
 *  inherit, and explicit none (maskEffect null) alike — so
 *  an auto/mask effect (or removing it) never discards the
 *  chosen background, whichever the user picked last:
 *  render = the cut effect over the plate, the take's effect
 *  when maskEffect is absent (inherit), or no render when
 *  maskEffect is null, replacing/suppressing the take's
 *  effect stack for this cut only. The EXACT original
 *  room plate — kind 'blurred', blurAmount 0, dimAmount 0,
 *  background untouched — is only for cuts where no plate
 *  resolves (legacy orphan / outline staging; a forced-mask
 *  cut with a cut effect keeps the room too, and only a
 *  forced-mask cut with NO cut effect gets the default
 *  poster). maskEnabled false suppresses everything, cut
 *  effect and chosen plate included.
 *
 *  `options.backgroundOpacity` is the segment's per-cut plate
 *  opacity override (EdlSegment.backgroundOpacity): it wins
 *  over the take plate's TakeBackground.backgroundOpacity, and
 *  the resolved value rides the payload only when < 1 (absent
 *  = 1) — on the outline original-room plate too, so a clone /
 *  outline cut can fade the room behind the person.
 *  `options.cloneTakeId` is the segment's clone source take:
 *  resolved to payload cloneTakeId/cloneUri from options.takes
 *  (missing/self drops both = own-person clones). Preview and
 *  export build through edlToCompositeRequest, which forwards
 *  both and re-enforces them authoritatively. */
export function backgroundRequestForTake(
  take: Take | undefined,
  framing?: ProjectFraming,
  options: {
    takes?: readonly Take[];
    maskEnabled?: MaskEnabledOverride;
    maskEffect?: PersonRenderConfig | null;
    outlineOnly?: boolean;
    backgroundOpacity?: number;
    cloneTakeId?: string;
  } = {},
): CompositeClipBackground | undefined {
  if (options.maskEnabled === false) return undefined;
  // The stack owners win over the plate's embedded copies:
  // Take.mask / Take.personEffect are authoritative, the embedded
  // fields are their mirror (and the legacy fallback for takes
  // that predate the stack — resolveTakeEffects folds both, so
  // legacy payloads are byte-identical). No plate = no payload:
  // a person effect without a plate is dormant natively (the
  // stage renders effects over a plate), never a fake plate —
  // unless this cut forces masked with no cut effect, in which
  // case the default poster plate is real (the Mask panel's
  // starting plate) and the dormant stack wakes over it. A cut
  // effect on a plate-less take stages over the original room
  // instead (below), forced or not.
  const effects = resolveTakeEffects(take);
  const mask = effects.mask;
  // Per-cut outline fields, sanitised at this gate too (junk
  // config = inherit; only literal true outlineOnly counts).
  const cutEffect =
    options.maskEffect === null
      ? null
      : sanitizePersonRender(options.maskEffect);
  const outlineOnly = options.outlineOnly === true;
  // Original-room plate builder: outlineOnly cuts with no
  // resolved plate (orphan staging, any effect state), plus
  // any cut effect with no chosen plate below.
  const roomPlate = (): CompositeClipBackground => {
    // Exact original-room plate: blurred kind at blur 0 / dim 0
    // is the clip's own frame untouched (native radius 0), so
    // only the outline graphics are added. Mask settings ride
    // from the take stack; no catalog/uri/poster identity —
    // there is no replacement background. Render = cut effect,
    // else the take's effect stack (inherit), else nothing
    // (explicit none). Preview and export build this same
    // payload through edlToCompositeRequest, so the request
    // key changes and the preview rebuilds on any cut change.
    const effect: Pick<CompositeClipBackground, 'render' | 'renderLayers'> =
      cutEffect
        ? {
            // Cast: bridge mode union widens with the native
            // outline modes (wave 2); payload mode is the id.
            render: personRenderPayload(cutEffect) as CompositeClipBackground['render'],
          }
        : cutEffect === null
          ? {}
          : (personEffectPayload(
              effects.personEffect,
              effects.personEffectLayers,
            ) as Pick<CompositeClipBackground, 'render' | 'renderLayers'>);
    return {
      kind: 'blurred',
      blurAmount: 0,
      dimAmount: 0,
      edge: mask.edge,
      lightMatch: mask.lightMatch,
      maskFps: PERSON_MASK_RECIPE.fps,
      maskQuality: PERSON_MASK_RECIPE.quality,
      ...(mask.edgeDetail ? { edgeDetail: { ...mask.edgeDetail } } : {}),
      ...(mask.composite ? { composite: { ...mask.composite } } : {}),
      // Plate opacity (segment override > take plate) + clone
      // source ride the outline plate too — fading the original
      // room behind a clone/outline cut is the point.
      ...backgroundOpacityPayload(
        options.backgroundOpacity,
        effects.background?.backgroundOpacity,
      ),
      ...cloneSourcePayload(options.cloneTakeId, take?.id, options.takes),
      ...effect,
    };
  };
  // Resolve the take's plate BEFORE the outlineOnly check: a
  // resolved plate wins over a legacy outlineOnly true in
  // every effect state — cut effect, inherit, and explicit
  // none (maskEffect null) alike — so applying an auto/mask
  // effect, or removing it, never discards the chosen
  // background (latest user intent wins; opacity/clone
  // honoured below). The room plate is only for no resolved
  // plate (orphan outline staging).
  let bg = effects.background;
  // Timeline-clip plate: resolve the stored take reference to that
  // take's CURRENT uri (same user-video plate path natively). A
  // deleted source take drops the background (original footage)
  // rather than rendering a stale file; MaskPanel surfaces
  // the missing source so the drop is never silent in the UI. A
  // forced-mask cut with no cut effect instead falls back to
  // the default poster — `true` must never silently render
  // the original room; with a cut effect it keeps the room
  // (below) rather than inventing a poster.
  const clipUri =
    bg?.kind === 'clip' ? clipPlateUri(bg.sourceTakeId, options.takes) : undefined;
  if (bg?.kind === 'clip' && !clipUri) bg = undefined;
  if (outlineOnly && !bg) return roomPlate();
  if (!bg) {
    // No plate chosen: a cut effect renders over the untouched
    // original room — the main outline thing — whether or not
    // maskEnabled true forces the mask stage. Inventing the
    // default poster here would replace a background the user
    // never picked; only a forced-mask cut with NO cut effect
    // (inherit / explicit none) wakes the dormant stack over
    // that starting plate. Unforced and effect-less stays None.
    if (cutEffect) return roomPlate();
    if (options.maskEnabled !== true) return undefined;
    bg = defaultMaskPosterBackground(mask);
  }
  const entry =
    bg.kind === 'location'
      ? LOCATION_BACKGROUNDS.find((e) => e.id === bg.locationId)
      : bg.kind === 'poster' && !bg.uri
        ? ALL_POSTER_BACKGROUNDS.find((e) => e.id === bg.posterId)
        : undefined;
  return {
    kind: bg.kind,
    ...(entry ? { catalogId: entry.id, gradientTop: entry.gradientTop, gradientBottom: entry.gradientBottom } : {}),
    ...(bg.kind === 'poster' && entry ? { posterTitle: entry.label } : {}),
    // User media uri wins; otherwise the catalog entry's bundled
    // artwork (still or video loop) resolved to a local file URI.
    // Absent only while resolution is in flight / failed — then
    // catalogId + gradient + posterTitle carry the fallback plate
    // and the version bump rebuilds with the artwork.
    ...(() => {
      // Aspect + animate pick the plate file: wide projects get
      // imageHorizontal/videoHorizontal, portrait/square the
      // vertical variant; animate OFF on a loop plate sends the
      // still (aspect variant), never the video — the loop
      // freezes as a poster, identically in preview and export
      // (user clarify: loop entries respect animate on/off).
      const animate = bg.kind !== 'poster' || posterAnimationOn(bg.poster);
      const uri =
        clipUri ?? bg.uri ?? bundledBackgroundUriSync(entry, framing?.aspect, animate);
      return uri ? { uri } : {};
    })(),
    // Animated loop period + effective speed ride the same
    // payload in preview and export (loopSpeed explicit even at
    // 1x so the bridge value is never inferred); absent for
    // non-loop plates. Ambient location loops ride this too —
    // poster speed is absent there, so loopSpeed resolves 1
    // (ambient video unaffected by the poster controls).
    ...(() => {
      if (!entry?.loopSeconds) return {};
      if (bg.kind === 'poster' && backgroundEntryHasVideo(entry) && !posterAnimationOn(bg.poster))
        return {};
      return {
        loopSeconds: entry.loopSeconds,
        loopSpeed: loopSpeedForPoster(bg.poster, entry.loopSeconds),
      };
    })(),
    // Colour/effect plates ride preview + export identically,
    // except transparent: transparentPreview asks native for the
    // checkerboard in preview builds only; export builds render
    // the solid `color` fallback (the MP4 writer has no alpha —
    // panel + export screen say so before rendering).
    ...(bg.color ? { color: bg.color } : {}),
    ...(bg.gradientStart ? { gradientStart: bg.gradientStart } : {}),
    ...(bg.gradientEnd ? { gradientEnd: bg.gradientEnd } : {}),
    ...(bg.gradientDirection ? { gradientDirection: bg.gradientDirection } : {}),
    ...(bg.blurAmount !== undefined ? { blurAmount: bg.blurAmount } : {}),
    ...(bg.dimAmount !== undefined ? { dimAmount: bg.dimAmount } : {}),
    ...(bg.sourceTakeId ? { sourceTakeId: bg.sourceTakeId } : {}),
    // Plate opacity (segment override > this plate) emitted
    // only when < 1; clone source resolved from options.takes.
    // Both ride preview + export identically (one builder).
    ...backgroundOpacityPayload(options.backgroundOpacity, bg.backgroundOpacity),
    ...cloneSourcePayload(options.cloneTakeId, take?.id, options.takes),
    ...(bg.kind === 'transparent' ? { transparentPreview: true } : {}),
    edge: mask.edge,
    lightMatch: mask.lightMatch,
    // Person-isolation recipe, explicit on every masked clip: the
    // native stage looks the precomputed cache up by exactly
    // this fps/quality (matteCache.ts single source; native
    // defaults mirror it for payloads that omit it). Emitting
    // it — rather than relying on matching defaults on both
    // sides — is what keeps preview/export on the HQ cache
    // instead of silently falling back to live Vision.
    maskFps: PERSON_MASK_RECIPE.fps,
    maskQuality: PERSON_MASK_RECIPE.quality,
    // Sparse pro edge overrides ride preview + export identically;
    // absent = spec defaults natively (payload byte-identical).
    ...(mask.edgeDetail ? { edgeDetail: { ...mask.edgeDetail } } : {}),
    // Compositing match rides preview + export identically;
    // absent = OFF natively (pre-existing look preserved),
    // present = defaults fill absent fields. Untouched
    // projects' payloads stay byte-identical.
    ...(mask.composite ? { composite: { ...mask.composite } } : {}),
    // Person-effect config rides preview + export identically;
    // absent = person as filmed (unchanged payload, byte-identical
    // when off). personRenderPayload is the SINGLE JS→native
    // translation point (mode ids + field names/units differ
    // across the bridge — see src/lib/posterStencil.ts); never
    // spread bg.render here, native would silently ignore the
    // JS-shaped fields and treat neon-outline/ink-splatter/
    // echo-clone as 'normal'. The typed binding makes any drift
    // between the translator output and CompositePersonRender a
    // compile error.
    ...(() => {
      // Per-cut explicit none (maskEffect null, with or without
      // legacy outlineOnly): the resolved plate stays — plate
      // wins over explicit no-effect — and only the take's
      // effect is suppressed here.
      if (cutEffect === null) return {};
      // Per-cut effect (with or without legacy outlineOnly):
      // render it OVER this resolved plate — the plate and
      // its opacity survive — replacing the take's effect
      // stack wholesale for this cut.
      if (cutEffect) {
        return {
          render: personRenderPayload(cutEffect) as CompositeClipBackground['render'],
        };
      }
      // Layered stack: personEffectPayload collapses a legacy /
      // equivalent one-layer stack to exactly the `render` block
      // above (byte-identical); only a real stack emits
      // renderLayers, each layer translated through
      // personRenderPayload — the same single translation point.
      // Cast: the bridge mode union widens with the native
      // outline modes (wave 2); payload modes are native ids.
      const effect: Pick<CompositeClipBackground, 'render' | 'renderLayers'> =
        personEffectPayload(effects.personEffect, effects.personEffectLayers) as Pick<
          CompositeClipBackground,
          'render' | 'renderLayers'
        >;
      return effect;
    })(),
    ...(framing && framing.backgroundFit === 'fit' ? { backgroundFit: 'fit' as const } : {}),
    // Poster animation + beat timing: bpm/beatOffsetSeconds
    // ride ONLY when beatPulse or beatSync is on (native pulses
    // only with a bpm — without this the toggle was inert; a
    // beat-synced loop carries the grid its loopSpeed quantized
    // against). The offset here
    // is composition-clock; withBeatPulseTiming (editor + export)
    // shifts it per clip to the plate clock.
    ...(bg.kind === 'poster'
      ? {
          poster: {
            // animate/speed/bloomSeconds/glow/depth/shimmer
            // resolved explicitly (animate:true selects the
            // shader layer over legacy; false = exact still).
            // animationAmount is NEVER emitted here — it is
            // preview-morph-only (live native channel, seeded
            // per preview build), so export always plays the
            // native per-run bloom ramp from the animate bool.
            ...resolvedPosterAnimation(bg.poster, entry?.loopSeconds, {
              halftoneDefault: entry?.halftone,
            }),
            ...(beatPulseTiming(bg.poster ?? DEFAULT_POSTER_ANIMATION) ?? {}),
          },
        }
      : {}),
  };
}

/** Export-screen notice: the solid fallback colour a transparent
 *  background will export as, or undefined when no clip is
 *  transparent. First transparent clip wins (panel applies one
 *  fallback per take; mixed fallbacks are named by the first). */
export function requestTransparentFallback(
  request: CompositeRequest,
): string | undefined {
  const clip = request.clips.find((c) => c.background?.kind === 'transparent');
  return clip ? (clip.background?.color ?? '#000000') : undefined;
}

export type BackgroundPickResult =
  | { status: 'picked'; uri: string; name?: string }
  | { status: 'cancelled' }
  | { status: 'denied' };

/**
 * Pick the user's own background media from Photos (existing
 * expo-image-picker, same permission-first pattern as
 * pickVideoFromLibrary) and copy it into the sandbox so it survives
 * picker-cache cleanup. 'video' for My Video, 'image' for Photo and
 * user-image posters.
 */
export async function pickBackgroundMedia(media: 'video' | 'image'): Promise<BackgroundPickResult> {
  const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) return { status: 'denied' };
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: media === 'video' ? ['videos'] : ['images'],
    allowsEditing: false,
    ...(media === 'video'
      ? { videoExportPreset: ImagePicker.VideoExportPreset.Passthrough }
      : {}),
  });
  if (result.canceled || result.assets.length === 0) return { status: 'cancelled' };
  const asset = result.assets[0];
  const name = asset.fileName ?? undefined;
  return { status: 'picked', uri: await persistBackgroundFile(asset.uri, name), name };
}
