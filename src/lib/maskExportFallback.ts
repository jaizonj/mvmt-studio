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
 *
 * The tier rung's quality is 'auto' at every tier (Max included):
 * the native person-instance ladder, with semantic verification
 * only on empty/crowded frames — never pinned semantic
 * 'accurate', which was slower and no better than the instance
 * union it replaced. 'accurate' stays in the type for explicit
 * per-take quality modes, not for tier recipes.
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

function normalize(r: MaskRecipeOptions): Required<MaskRecipeOptions> {
  return { fps: r.fps ?? 15, quality: r.quality ?? 'auto', maskShortEdge: r.maskShortEdge ?? 540 };
}
function sameRecipe(a: MaskRecipeOptions, b: MaskRecipeOptions): boolean {
  const x = normalize(a); const y = normalize(b);
  return x.fps === y.fps && x.quality === y.quality && x.maskShortEdge === y.maskShortEdge;
}

/** Best-first, deduplicated. `{}` = standard recipe (the one
 *  preview preparation uses, so its cache is reused when ready). */
export function maskRecipeLadder(tierOptions: MaskRecipeOptions): MaskRecipeRung[] {
  const rungs: MaskRecipeRung[] = [
    { label: 'tier', options: { ...tierOptions } },
    { label: 'standard', options: { fps: 15, quality: 'auto', maskShortEdge: 540 } },
    { label: 'light', options: { fps: 8, quality: 'balanced', maskShortEdge: 360 } },
    { label: 'feather', options: { fps: 5, quality: 'fast', maskShortEdge: 360 } },
  ];
  return rungs.filter(
    (rung, index) => rungs.findIndex((other) => sameRecipe(other.options, rung.options)) === index,
  );
}

interface ClipWithBackground {
  background?: {
    /** Plate kind; outline-only cuts carry kind 'blurred' with
     *  blur/dim 0 + a render effect (exact-original plate), so
     *  they hold a background payload and are stamped below. */
    kind?: string;
    maskFps?: number;
    maskQuality?: 'auto' | 'accurate' | 'balanced' | 'fast';
    maskShortEdge?: number;
  } | null;
}

/** Stamp a prepared recipe onto every background clip so native
 *  reads that cache — outline-only clips included, since their
 *  exact-original plate is a background payload carrying the
 *  recipe fields. Background-less clips (masked-transition-only)
 *  cannot carry a recipe: the native descriptor has no
 *  clip-level recipe field, and inventing a background would
 *  change the render, so they keep the native standard recipe.
 *  Standard recipe (`{}`) leaves clips as the editor built them
 *  (preview parity). */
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
