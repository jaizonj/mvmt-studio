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
  if (next !== mode) {
    mode = next;
    listeners.forEach((listener) => listener());
  }
  void setPreviewQualityModeNative(next);
}

/**
 * Canvas scale for the next preview build. Performance/Quality
 * are known locally; Auto asks the native controller what tier
 * it is currently on (thermal/frame-time state lives there).
 * Falls back to full when diagnostics are unavailable (Expo Go,
 * older build) — never guess a smaller canvas.
 */
export async function previewCanvasScale(): Promise<number> {
  if (mode === 'performance') return 0.5;
  if (mode === 'quality') return 1;
  const diagnostics = await getPreviewQualityDiagnosticsNative();
  return diagnostics?.canvasScale ?? 1;
}
