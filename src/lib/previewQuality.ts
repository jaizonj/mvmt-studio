import {
  getPreviewQualityDiagnosticsNative,
  setPreviewQualityModeNative,
  type PreviewQualityMode,
} from './compositor';

/**
 * Preview quality mode (Settings → Preview quality; native side in
 * AdaptivePreviewQuality.swift, design in
 * docs/audits/ai-isolation-adaptive.md).
 *
 * Preview ONLY. Auto lets the native controller shed preview
 * passes (and, at the next preview rebuild, canvas) under thermal
 * or measured frame-time pressure; Performance pins the cheapest
 * preview tier; Quality pins full. Exports always render full
 * quality regardless of this setting.
 *
 * This module is the tiny external store NativePreview subscribes
 * to: a mode flip rebuilds the preview at the new canvas scale
 * (position restored), while StudioContext owns persistence
 * (prefs.previewQuality) and calls setPreviewQualityMode.
 */

export type { PreviewQualityMode };

let mode: PreviewQualityMode = 'auto';
const listeners = new Set<() => void>();

export function getPreviewQualityMode(): PreviewQualityMode {
  return mode;
}

export function subscribePreviewQualityMode(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Set the mode everywhere: store (rebuilds previews), native
 *  controller (pass shedding). Persistence is the caller's job. */
export function setPreviewQualityMode(next: PreviewQualityMode): void {
  // A flip must never read the previous mode's cached tier.
  cachedAutoScale = null;
  autoScaleGeneration += 1;
  autoScaleInFlight = null;
  if (next !== mode) {
    mode = next;
    listeners.forEach((listener) => listener());
  }
  void setPreviewQualityModeNative(next);
}

/**
 * Auto-tier diagnostics cache (2026-12-28): previewCanvasScale
 * runs on EVERY preview build, and in Auto each call bridged to
 * native + JSON-parsed the full diagnostics payload just to
 * read one number. The tier only moves on thermal/frame-time
 * pressure and the canvas scale only applies at rebuild anyway
 * (native pass-shedding, the live protection, is unaffected),
 * so a short TTL is safe: a burst of rebuilds shares one bridge
 * call, and a tier change is picked up within the TTL on the
 * next rebuild. Concurrent builds share the in-flight call.
 * Quality is never lowered by the cache: it only ever returns
 * a scale the native controller itself reported (or the full
 * fallback), and a mode flip invalidates it above.
 */
const AUTO_SCALE_CACHE_TTL_MS = 3000;
let cachedAutoScale: { value: number; expiresAt: number } | null = null;
let autoScaleInFlight: Promise<number> | null = null;
let autoScaleGeneration = 0;

/**
 * Canvas scale for the next preview build. Performance/Quality
 * are known locally; Auto asks the native controller what tier
 * it is currently on (thermal/frame-time state lives there),
 * cached per above. Falls back to full when diagnostics are
 * unavailable (Expo Go, older build) — never guess a smaller
 * canvas.
 */
export async function previewCanvasScale(): Promise<number> {
  if (mode === 'performance') return 0.5;
  if (mode === 'quality') return 1;
  if (cachedAutoScale && Date.now() < cachedAutoScale.expiresAt) {
    return cachedAutoScale.value;
  }
  if (!autoScaleInFlight) {
    const generation = autoScaleGeneration;
    autoScaleInFlight = (async () => {
      try {
        const diagnostics = await getPreviewQualityDiagnosticsNative();
        const value = diagnostics?.canvasScale ?? 1;
        // Only cache if still Auto — a flip mid-flight already
        // invalidated, and must not be repopulated by the
        // previous mode's answer.
        if (mode === 'auto' && generation === autoScaleGeneration) {
          cachedAutoScale = { value, expiresAt: Date.now() + AUTO_SCALE_CACHE_TTL_MS };
        }
        return value;
      } finally {
        if (generation === autoScaleGeneration) autoScaleInFlight = null;
      }
    })();
  }
  return autoScaleInFlight;
}
