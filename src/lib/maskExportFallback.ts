/**
 * Export mask-preparation fallback ladder (2026-12-26 P0).
 *
 * Preview can show a sticker outline via live segmentation while
 * offline mask preparation fails, and the export gate used to
 * dead-end on that failure. Export now walks recipes from best
 * to lightest; whichever prepares is stamped onto the render
 * request so the native stage reads exactly that cache. If every
 * recipe fails the export still proceeds and the native stage's
 * live per-frame segmentation fallback renders the effect —
 * slower/less stable, never a dead end.
 */
export interface MaskRecipeOptions {
  fps?: number;
  quality?: 'auto' | 'accurate' | 'balanced' | 'fast';
  maskShortEdge?: number;
}

export interface MaskRecipeRung {
  label: string;
  options: MaskRecipeOptions;
}

function sameRecipe(a: MaskRecipeOptions, b: MaskRecipeOptions): boolean {
  return a.fps === b.fps && a.quality === b.quality && a.maskShortEdge === b.maskShortEdge;
}

/** Best-first, deduplicated. `{}` = standard recipe (the one
 *  preview preparation uses, so its cache is reused when ready). */
export function maskRecipeLadder(tierOptions: MaskRecipeOptions): MaskRecipeRung[] {
  const rungs: MaskRecipeRung[] = [
    { label: 'tier', options: { ...tierOptions } },
    { label: 'standard', options: {} },
    { label: 'light', options: { fps: 8, quality: 'balanced', maskShortEdge: 360 } },
    { label: 'feather', options: { fps: 5, quality: 'fast', maskShortEdge: 360 } },
  ];
  return rungs.filter(
    (rung, index) => rungs.findIndex((other) => sameRecipe(other.options, rung.options)) === index,
  );
}

interface ClipWithBackground {
  background?: { maskFps?: number; maskQuality?: 'auto' | 'accurate' | 'balanced' | 'fast'; maskShortEdge?: number } | null;
}

/** Stamp a prepared recipe onto every background clip so native
 *  reads that cache. Standard recipe (`{}`) leaves clips as the
 *  editor built them (preview parity). */
export function stampMaskRecipe<T extends ClipWithBackground>(
  clips: readonly T[],
  options: MaskRecipeOptions,
): T[] {
  if (options.fps === undefined && options.quality === undefined && options.maskShortEdge === undefined) {
    return [...clips];
  }
  return clips.map((clip) =>
    clip.background
      ? {
          ...clip,
          background: {
            ...clip.background,
            ...(options.fps !== undefined ? { maskFps: options.fps } : {}),
            ...(options.quality !== undefined ? { maskQuality: options.quality } : {}),
            ...(options.maskShortEdge !== undefined
              ? { maskShortEdge: options.maskShortEdge }
              : {}),
          },
        }
      : clip,
  );
}
