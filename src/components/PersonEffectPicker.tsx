import Ionicons from '@expo/vector-icons/Ionicons';
import Slider from '@react-native-community/slider';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import type { VideoThumbnail } from 'expo-video';
import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';

import { hapticSelection, hapticSnap, hapticTick } from '../lib/haptics';
import {
  DUOTONE_PRESETS,
  ECHO_PRESETS,
  HALFTONE_PRESETS,
  NEON_COLORS,
  PERSON_RENDER_DEFAULTS,
  PERSON_RENDER_MODE_META,
  POSTERIZE_PALETTES,
  RGB_SPLIT_PRESETS,
  SILHOUETTE_COLORS,
  SPLATTER_PRESETS,
  STICKER_OUTLINE_COLORS,
  paletteColorForBand,
  splatterHash01,
  type PersonRenderConfig,
  type PersonRenderMode,
} from '../lib/posterStencil';
import { getCachedThumbnail, loadThumbnails } from '../lib/thumbnails';
import { colors, radius, spacing } from '../theme';

/**
 * Person effect picker (Background → Person): Natural + the ten
 * person render effects (src/lib/posterStencil.ts) as a horizontal
 * row of live thumbnail tiles, then the selected mode's colours /
 * presets and its one slider.
 *
 * Tiles are honest approximations, not renders: the selected take's
 * own thumbnail (filmstrip cache, src/lib/thumbnails.ts) with a
 * CSS/SVG suggestion of the effect over it — solid wash for
 * Silhouette, dot grid for Halftone, glowing inset ring for Neon,
 * offset ghost copies for RGB Split / Echo, die-cut border for
 * Sticker, ink dots for Splatter, palette bands for Posterize —
 * tinted by the colours currently picked, so tiles update live as
 * swatches change. No take thumbnail yet → gradient + person glyph
 * under the same overlays. The real look is the preview above.
 *
 * Dark pro-editor: black/#1C1C1E surfaces, teal #00C2D1 for the
 * selected outline only, nothing decorative.
 */
export function PersonEffectPicker({
  render,
  takeUri,
  takeDurationSeconds,
  onSelectMode,
  onPatch,
}: {
  /** Current resolved render config; undefined = Natural. */
  render: PersonRenderConfig | undefined;
  /** Selected (or first) take, for the tile thumbnail. */
  takeUri: string | undefined;
  takeDurationSeconds: number | undefined;
  onSelectMode: (mode: PersonRenderMode) => void;
  onPatch: (patch: Partial<PersonRenderConfig>) => void;
}) {
  const mode: PersonRenderMode = render?.mode ?? 'normal';
  const thumb = useTakeThumbnail(takeUri, takeDurationSeconds);

  return (
    <View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.tileRow}
        accessibilityLabel="Person effect">
        {PERSON_RENDER_MODE_META.map((meta) => {
          const selected = mode === meta.mode;
          // Tile colours come from the live config (picked colours
          // carry across modes), falling back to the mode defaults.
          const preview: PersonRenderConfig = {
            ...PERSON_RENDER_DEFAULTS[meta.mode],
            ...(render ?? {}),
            mode: meta.mode,
          };
          return (
            <Pressable
              key={meta.mode}
              onPress={() => {
                if (!selected) hapticSelection();
                onSelectMode(meta.mode);
              }}
              accessibilityRole="button"
              accessibilityLabel={`${meta.label} person effect. ${meta.blurb}`}
              accessibilityState={{ selected }}
              style={styles.tileWrap}>
              <View style={[styles.tile, selected && styles.tileSelected]}>
                <EffectPreview config={preview} thumb={thumb} />
              </View>
              <Text
                style={[styles.tileLabel, selected && styles.tileLabelSelected]}
                numberOfLines={1}>
                {meta.label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
      {render ? <ModeControls render={render} onPatch={onPatch} /> : null}
    </View>
  );
}

/** Selected take's filmstrip frame (same cache/sample point as the
 *  record-screen takes rail), or null while it generates / on failure. */
function useTakeThumbnail(
  uri: string | undefined,
  durationSeconds: number | undefined,
): VideoThumbnail | null {
  const sampleSeconds = durationSeconds ? Math.max(0.1, durationSeconds * 0.4) : 0.5;
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!uri || getCachedThumbnail(uri, sampleSeconds) !== undefined) return;
    let alive = true;
    void loadThumbnails(uri, [sampleSeconds]).then(() => {
      if (alive) setTick((n) => n + 1);
    });
    return () => {
      alive = false;
    };
  }, [uri, sampleSeconds]);
  return uri ? (getCachedThumbnail(uri, sampleSeconds) ?? null) : null;
}

/** One tile's approximation: take thumbnail (or glyph) + effect overlay. */
function EffectPreview({
  config,
  thumb,
}: {
  config: PersonRenderConfig;
  thumb: VideoThumbnail | null;
}) {
  const base = thumb ? (
    <Image source={thumb} style={styles.fill} contentFit="cover" />
  ) : (
    <LinearGradient colors={['#3A3A3C', '#101012']} style={[styles.fill, styles.glyphWrap]}>
      <Ionicons name="person" size={30} color="rgba(255,255,255,0.75)" />
    </LinearGradient>
  );

  switch (config.mode) {
    case 'normal':
      return <View style={styles.fill}>{base}</View>;
    case 'silhouette':
      return (
        <View style={styles.fill}>
          {base}
          <View style={[styles.overlay, { backgroundColor: config.color, opacity: 0.9 }]} />
        </View>
      );
    case 'stencil':
    case 'duotone':
      return (
        <View style={styles.fill}>
          {base}
          <LinearGradient
            colors={[config.shadowColor, config.highlightColor]}
            start={{ x: 0, y: 1 }}
            end={{ x: 1, y: 0 }}
            style={[styles.overlay, { opacity: config.mode === 'stencil' ? 0.78 : 0.55 }]}
          />
        </View>
      );
    case 'halftone':
      return (
        <View style={styles.fill}>
          {base}
          <View
            style={[styles.overlay, { backgroundColor: config.halftonePaperColor, opacity: 0.45 }]}
          />
          <HalftoneDots ink={config.halftoneInkColor} />
        </View>
      );
    case 'neon-outline':
      return (
        <View
          style={[
            styles.fill,
            {
              shadowColor: config.neonColor,
              shadowOpacity: 0.9,
              shadowRadius: 7,
              shadowOffset: { width: 0, height: 0 },
            },
          ]}>
          {base}
          <View style={[styles.overlay, styles.neonRing, { borderColor: config.neonColor }]} />
        </View>
      );
    case 'rgb-split':
      return (
        <View style={styles.fill}>
          {base}
          {/* Offset ghost + red/cyan edge fringes (channel shift). */}
          <View style={[styles.overlay, styles.rgbGhost]}>{base}</View>
          <View style={[styles.rgbBar, styles.rgbBarLeft]} />
          <View style={[styles.rgbBar, styles.rgbBarRight]} />
        </View>
      );
    case 'posterize': {
      const levels = Number.isFinite(config.levels)
        ? Math.min(8, Math.max(2, Math.round(config.levels)))
        : 4;
      const palette = Array.from({ length: levels }, (_, band) =>
        paletteColorForBand(config.posterizePalette ?? [], band, levels),
      );
      return (
        <View style={styles.fill}>
          {base}
          <View style={[styles.overlay, styles.bandColumn]}>
            {palette.map((color, i) => (
              <View key={i} style={{ flex: 1, backgroundColor: color, opacity: 0.62 }} />
            ))}
          </View>
        </View>
      );
    }
    case 'ink-splatter':
      return (
        <View style={styles.fill}>
          {base}
          <SplatterDots color={config.splatterColor} />
        </View>
      );
    case 'sticker':
      return (
        <View style={[styles.fill, styles.stickerStage]}>
          <View
            style={[
              styles.stickerCard,
              { borderColor: config.stickerOutlineColor },
            ]}>
            {base}
          </View>
        </View>
      );
    case 'echo-clone':
      return (
        <View style={styles.fill}>
          <View style={[styles.overlay, styles.echoFar]}>{base}</View>
          <View style={[styles.overlay, styles.echoNear]}>{base}</View>
          <View
            style={[styles.overlay, styles.echoTint, { backgroundColor: config.echoColor }]}
          />
          <View style={[styles.overlay, styles.echoMain]}>{base}</View>
        </View>
      );
    default:
      return <View style={styles.fill}>{base}</View>;
  }
}

/** Newsprint dot grid, radius swelling toward the dark corner. */
function HalftoneDots({ ink }: { ink: string }) {
  const dots = [];
  const cols = 7;
  const rows = 9;
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < cols; x += 1) {
      const coverage = 1 - (x / cols) * 0.55 - (y / rows) * 0.35;
      dots.push(
        <Circle
          key={`${x}-${y}`}
          cx={6 + x * 9}
          cy={7 + y * 9}
          r={Math.max(0.6, 4 * Math.sqrt(Math.max(0, coverage)))}
          fill={ink}
          opacity={0.85}
        />,
      );
    }
  }
  return (
    <Svg style={styles.overlay} viewBox="0 0 64 84" preserveAspectRatio="none">
      {dots}
    </Svg>
  );
}

/** Deterministic ink droplets eating in from the tile edges. */
function SplatterDots({ color }: { color: string }) {
  const dots = [];
  for (let i = 0; i < 42; i += 1) {
    const edge = i % 4;
    const along = splatterHash01(i, 7);
    const depth = splatterHash01(i, 13) ** 2 * 0.32;
    const x = edge === 0 ? depth : edge === 1 ? 1 - depth : along;
    const y = edge === 2 ? depth : edge === 3 ? 1 - depth : along;
    dots.push(
      <Circle
        key={i}
        cx={x * 64}
        cy={y * 84}
        r={0.8 + splatterHash01(i, 29) * 2.6}
        fill={color}
        opacity={0.55 + splatterHash01(i, 41) * 0.45}
      />,
    );
  }
  return (
    <Svg style={styles.overlay} viewBox="0 0 64 84" preserveAspectRatio="none">
      {dots}
    </Svg>
  );
}

/** Colours / presets + the one slider that matters, per mode. */
function ModeControls({
  render,
  onPatch,
}: {
  render: PersonRenderConfig;
  onPatch: (patch: Partial<PersonRenderConfig>) => void;
}) {
  const pick = (selected: boolean, patch: Partial<PersonRenderConfig>) => {
    if (!selected) hapticSelection();
    onPatch(patch);
  };

  switch (render.mode) {
    case 'silhouette':
      return (
        <SwatchRow
          label="Silhouette colour"
          colors={SILHOUETTE_COLORS}
          selectedColor={render.color}
          onPick={(color) => pick(render.color === color, { color })}
        />
      );
    case 'stencil':
    case 'duotone':
      return (
        <View style={styles.swatchRow}>
          {DUOTONE_PRESETS.map((preset) => {
            const selected =
              render.shadowColor === preset.shadowColor &&
              render.highlightColor === preset.highlightColor;
            return (
              <Pressable
                key={preset.id}
                onPress={() =>
                  pick(selected, {
                    shadowColor: preset.shadowColor,
                    highlightColor: preset.highlightColor,
                  })
                }
                accessibilityRole="button"
                accessibilityLabel={`${preset.label} colours`}
                accessibilityState={{ selected }}
                style={[styles.swatch, styles.swatchSplit, selected && styles.swatchSelected]}>
                <View style={[styles.swatchHalf, { backgroundColor: preset.shadowColor }]} />
                <View style={[styles.swatchHalf, { backgroundColor: preset.highlightColor }]} />
              </Pressable>
            );
          })}
        </View>
      );
    case 'halftone':
      return (
        <>
          <PresetRow
            presets={HALFTONE_PRESETS.map((p) => ({
              id: p.id,
              label: p.label,
              dots: [p.halftoneInkColor, p.halftonePaperColor],
              selected:
                render.halftoneInkColor === p.halftoneInkColor &&
                render.halftonePaperColor === p.halftonePaperColor &&
                render.halftoneDotSize === p.halftoneDotSize,
              patch: {
                halftoneInkColor: p.halftoneInkColor,
                halftonePaperColor: p.halftonePaperColor,
                halftoneDotSize: p.halftoneDotSize,
                halftoneAngle: p.halftoneAngle,
              },
            }))}
            onPick={pick}
          />
          <EffectSlider
            label="Dot size"
            value={render.halftoneDotSize}
            minimumValue={4}
            maximumValue={48}
            step={1}
            defaultValue={PERSON_RENDER_DEFAULTS.halftone.halftoneDotSize}
            format={(v) => `${Math.round(v)}`}
            onCommit={(halftoneDotSize) => onPatch({ halftoneDotSize })}
          />
        </>
      );
    case 'neon-outline':
      return (
        <>
          <SwatchRow
            label="Neon colour"
            colors={NEON_COLORS}
            selectedColor={render.neonColor}
            onPick={(neonColor) => pick(render.neonColor === neonColor, { neonColor })}
          />
          <EffectSlider
            label="Glow"
            value={render.neonGlowRadius}
            minimumValue={0}
            maximumValue={80}
            step={1}
            defaultValue={PERSON_RENDER_DEFAULTS['neon-outline'].neonGlowRadius}
            format={(v) => `${Math.round(v)}`}
            onCommit={(neonGlowRadius) => onPatch({ neonGlowRadius })}
          />
        </>
      );
    case 'rgb-split':
      return (
        <>
          <PresetRow
            presets={RGB_SPLIT_PRESETS.map((p) => ({
              id: p.id,
              label: p.label,
              dots: ['#FF3B30', '#00E5FF'],
              selected: render.rgbOffset === p.rgbOffset && render.rgbAngle === p.rgbAngle,
              patch: { rgbOffset: p.rgbOffset, rgbAngle: p.rgbAngle },
            }))}
            onPick={pick}
          />
          <EffectSlider
            label="Offset"
            value={render.rgbOffset}
            minimumValue={0}
            maximumValue={48}
            step={1}
            defaultValue={PERSON_RENDER_DEFAULTS['rgb-split'].rgbOffset}
            format={(v) => `${Math.round(v)}`}
            onCommit={(rgbOffset) => onPatch({ rgbOffset })}
          />
        </>
      );
    case 'posterize':
      return (
        <>
          <PresetRow
            presets={POSTERIZE_PALETTES.map((p) => ({
              id: p.id,
              label: p.label,
              dots: p.posterizePalette,
              selected:
                render.levels === p.posterizePalette.length &&
                (render.posterizePalette ?? []).join() === p.posterizePalette.join(),
              patch: {
                posterizePalette: [...p.posterizePalette],
                levels: p.posterizePalette.length,
              },
            }))}
            onPick={pick}
          />
          <EffectSlider
            label="Levels"
            value={render.levels}
            minimumValue={2}
            maximumValue={8}
            step={1}
            defaultValue={PERSON_RENDER_DEFAULTS.posterize.levels}
            format={(v) => `${Math.round(v)}`}
            // Palette stops are independent of levels (bands sample
            // them), so the slider never destroys a chosen palette.
            onCommit={(levels) => onPatch({ levels })}
          />
        </>
      );
    case 'ink-splatter':
      return (
        <>
          <PresetRow
            presets={SPLATTER_PRESETS.map((p) => ({
              id: p.id,
              label: p.label,
              dots: [p.splatterColor],
              selected:
                render.splatterColor === p.splatterColor &&
                render.splatterAmount === p.splatterAmount,
              patch: {
                splatterColor: p.splatterColor,
                splatterAmount: p.splatterAmount,
                splatterScale: p.splatterScale,
              },
            }))}
            onPick={pick}
          />
          <EffectSlider
            label="Amount"
            value={render.splatterAmount}
            defaultValue={PERSON_RENDER_DEFAULTS['ink-splatter'].splatterAmount}
            onCommit={(splatterAmount) => onPatch({ splatterAmount })}
          />
        </>
      );
    case 'sticker':
      return (
        <>
          <SwatchRow
            label="Sticker outline colour"
            colors={STICKER_OUTLINE_COLORS}
            selectedColor={render.stickerOutlineColor}
            onPick={(stickerOutlineColor) =>
              pick(render.stickerOutlineColor === stickerOutlineColor, { stickerOutlineColor })
            }
          />
          <EffectSlider
            label="Outline width"
            value={render.stickerOutlineWidth}
            minimumValue={0}
            maximumValue={48}
            step={1}
            defaultValue={PERSON_RENDER_DEFAULTS.sticker.stickerOutlineWidth}
            format={(v) => `${Math.round(v)}`}
            onCommit={(stickerOutlineWidth) => onPatch({ stickerOutlineWidth })}
          />
        </>
      );
    case 'echo-clone':
      return (
        <>
          <PresetRow
            presets={ECHO_PRESETS.map((p) => ({
              id: p.id,
              label: p.label,
              dots: [p.echoColor],
              selected:
                render.echoColor === p.echoColor &&
                render.echoCount === p.echoCount &&
                render.echoOffsetX === p.echoOffsetX &&
                render.echoOffsetY === p.echoOffsetY,
              patch: {
                echoColor: p.echoColor,
                echoCount: p.echoCount,
                echoOffsetX: p.echoOffsetX,
                echoOffsetY: p.echoOffsetY,
                echoOpacity: p.echoOpacity,
              },
            }))}
            onPick={pick}
          />
          <EffectSlider
            label="Clones"
            value={render.echoCount}
            minimumValue={1}
            maximumValue={6}
            step={1}
            defaultValue={PERSON_RENDER_DEFAULTS['echo-clone'].echoCount}
            format={(v) => `${Math.round(v)}`}
            onCommit={(echoCount) => onPatch({ echoCount })}
          />
        </>
      );
    default:
      return null;
  }
}

export function SwatchRow({
  label,
  colors: swatches,
  selectedColor,
  onPick,
}: {
  label: string;
  colors: readonly string[];
  selectedColor: string;
  onPick: (color: string) => void;
}) {
  return (
    <View style={styles.swatchRow}>
      {swatches.map((color) => {
        const selected = selectedColor === color;
        return (
          <Pressable
            key={color}
            onPress={() => onPick(color)}
            accessibilityRole="button"
            accessibilityLabel={`${label} ${color}`}
            accessibilityState={{ selected }}
            style={[styles.swatch, { backgroundColor: color }, selected && styles.swatchSelected]}
          />
        );
      })}
    </View>
  );
}

interface PresetChip {
  id: string;
  label: string;
  /** Mini colour dots shown before the label (palette = its bands). */
  dots: string[];
  selected: boolean;
  patch: Partial<PersonRenderConfig>;
}

function PresetRow({
  presets,
  onPick,
}: {
  presets: PresetChip[];
  onPick: (selected: boolean, patch: Partial<PersonRenderConfig>) => void;
}) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.presetRow}>
      {presets.map((preset) => (
        <Pressable
          key={preset.id}
          onPress={() => onPick(preset.selected, preset.patch)}
          accessibilityRole="button"
          accessibilityLabel={`${preset.label} preset`}
          accessibilityState={{ selected: preset.selected }}
          style={[styles.presetChip, preset.selected && styles.presetChipSelected]}>
          <View style={styles.presetDots}>
            {preset.dots.map((color, i) => (
              <View key={i} style={[styles.presetDot, { backgroundColor: color }]} />
            ))}
          </View>
          <Text
            style={[styles.presetLabel, preset.selected && styles.presetLabelSelected]}
            numberOfLines={1}>
            {preset.label}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

/**
 * Thin pro-editor slider, commit-on-release (BackgroundPanel's
 * PanelSlider pattern): draft while dragging, detent haptics
 * quantized to 5%-of-travel buckets — snap at the end stops and
 * the default, plain tick elsewhere (haptics-map §4).
 */
function EffectSlider({
  label,
  value,
  onCommit,
  minimumValue = 0,
  maximumValue = 1,
  step = 0.01,
  defaultValue,
  format = (v: number) => `${Math.round(v * 100)}%`,
}: {
  label: string;
  value: number;
  onCommit: (v: number) => void;
  minimumValue?: number;
  maximumValue?: number;
  step?: number;
  defaultValue?: number;
  format?: (v: number) => string;
}) {
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? value;
  const lastDetentRef = useRef<number | null>(null);
  const noteDetent = (v: number) => {
    const range = maximumValue - minimumValue;
    if (range <= 0) return;
    const bucket = Math.round(((v - minimumValue) / range) * 20);
    const last = lastDetentRef.current;
    if (last === null) {
      lastDetentRef.current = bucket;
      return;
    }
    if (bucket === last) return;
    lastDetentRef.current = bucket;
    const atEnd = v <= minimumValue || v >= maximumValue;
    const atDefault =
      defaultValue !== undefined &&
      bucket === Math.round(((defaultValue - minimumValue) / range) * 20);
    if (atEnd || atDefault) hapticSnap();
    else hapticTick();
  };
  return (
    <View style={styles.sliderBlock}>
      <View style={styles.sliderLabelRow}>
        <Text style={styles.sliderLabel}>{label}</Text>
        <Text style={styles.sliderValue}>{format(shown)}</Text>
      </View>
      <Slider
        value={shown}
        minimumValue={minimumValue}
        maximumValue={maximumValue}
        step={step}
        onValueChange={(v) => {
          noteDetent(v);
          setDraft(v);
        }}
        onSlidingStart={() => {
          lastDetentRef.current = null;
        }}
        onSlidingComplete={(v) => {
          lastDetentRef.current = null;
          if (v !== value) hapticSelection();
          onCommit(v);
          setDraft(null);
        }}
        minimumTrackTintColor={colors.accent}
        maximumTrackTintColor={colors.elevated}
        thumbTintColor={colors.label}
        accessibilityLabel={label}
      />
    </View>
  );
}

const TILE_WIDTH = 64;

const styles = StyleSheet.create({
  tileRow: { flexDirection: 'row', gap: spacing.sm, paddingVertical: 4, paddingHorizontal: 2 },
  tileWrap: { width: TILE_WIDTH },
  tile: {
    width: TILE_WIDTH,
    aspectRatio: 3 / 4,
    borderRadius: radius.md,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: 'transparent',
    backgroundColor: colors.elevated,
  },
  tileSelected: { borderColor: colors.accent },
  tileLabel: { fontSize: 12, color: colors.labelSecondary, textAlign: 'center', marginTop: 4 },
  tileLabelSelected: { color: colors.label, fontWeight: '600' },
  fill: { flex: 1 },
  overlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  glyphWrap: { alignItems: 'center', justifyContent: 'center' },
  neonRing: { borderWidth: 2, borderRadius: radius.md },
  rgbGhost: { transform: [{ translateX: 3 }], opacity: 0.45 },
  rgbBar: { position: 'absolute', top: 0, bottom: 0, width: 3, opacity: 0.8 },
  rgbBarLeft: { left: 0, backgroundColor: '#FF3B30' },
  rgbBarRight: { right: 0, backgroundColor: '#00E5FF' },
  bandColumn: { flexDirection: 'column' },
  stickerStage: { backgroundColor: colors.card, padding: 7 },
  stickerCard: {
    flex: 1,
    borderWidth: 4,
    borderRadius: 6,
    overflow: 'hidden',
    transform: [{ rotate: '-2deg' }],
  },
  echoFar: { transform: [{ translateX: -10 }, { translateY: 5 }], opacity: 0.3 },
  echoNear: { transform: [{ translateX: -5 }, { translateY: 2 }], opacity: 0.5 },
  echoMain: { transform: [{ translateX: 4 }] },
  echoTint: { opacity: 0.18 },
  swatchRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md },
  swatch: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: colors.separator,
  },
  swatchSelected: { borderWidth: 2, borderColor: colors.accent },
  swatchSplit: { flexDirection: 'row', overflow: 'hidden' },
  swatchHalf: { flex: 1 },
  presetRow: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md, paddingRight: 2 },
  presetChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 34,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  presetChipSelected: { borderColor: colors.accent },
  presetDots: { flexDirection: 'row' },
  presetDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    borderWidth: 1,
    borderColor: colors.separator,
    marginLeft: -3,
  },
  presetLabel: { fontSize: 13, fontWeight: '600', color: colors.labelSecondary },
  presetLabelSelected: { color: colors.label },
  sliderBlock: { marginTop: spacing.md },
  sliderLabelRow: { flexDirection: 'row', justifyContent: 'space-between' },
  sliderLabel: { fontSize: 15, color: colors.label },
  sliderValue: { fontSize: 13, color: colors.labelSecondary, fontVariant: ['tabular-nums'] },
});
