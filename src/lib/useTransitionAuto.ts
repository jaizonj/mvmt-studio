import { useCallback } from 'react';

import type { LyricLine, MusicalSection, Take } from '../types';
import { estimateTakeEnergies } from './analysis';
import {
  resolvedTransitionKind,
  sanitizeTransitionIn,
  type Edl,
} from './edl';
import { hapticImpact } from './haptics';
import {
  applyAutoTransitionAt,
  applyAutoTransitions,
  type TransitionAutoOptions,
} from './transitionAuto';
import { getTransition, transitionSeedForBoundary } from './transitions';

/**
 * Editor hook for shipped Transition Auto Mode.
 *
 * The inspector sheet is a pure per-boundary editor; the feature
 * scorer (transitionAuto.ts) needs the whole cut plus song
 * features, so the editor owns it here:
 *
 * - Toggle ON: `applyAutoTransitionAt` feature-scores that one
 *   boundary in whole-cut context (section/take energy, lyric
 *   edges, downbeats, take change, clustering against the manual
 *   transitions around it) and commits the resolved pick marked
 *   `auto` + `autoScored`. Duration is clamped to the picked
 *   kind's catalog range inside the scorer. A hard gate may
 *   answer a scored hard cut — that is a pick, not a failure.
 * - Toggle OFF: keep the resolved kind/duration as the manual
 *   choice, picture unchanged (legacy hash picks included).
 * - Apply to all from an Auto boundary: feature-pick EVERY
 *   boundary in one undoable commit (density roll on — some
 *   boundaries stay hard cuts; locked boundaries untouched;
 *   background/jump settings carried). From a manual boundary it
 *   keeps the old copy-this-transition behaviour.
 *
 * Every path commits through the editor's normal undoable EDL
 * path with `skipReanchor` — a transition moves no boundary, no
 * source start, and never changes total length or song sync.
 * Seeds are stable per boundary, so re-toggling Auto on the same
 * cut re-derives the same pick instead of slot-machining.
 */

export interface UseTransitionAutoArgs {
  edl: Edl | null;
  /** Index of the segment the inspector boundary leads into. */
  inspectorIndex: number;
  sections: readonly MusicalSection[];
  lyricLines: readonly Pick<LyricLine, 'startFrame' | 'endFrame'>[] | undefined;
  lyricOffsetFrames: number;
  takes: readonly Pick<Take, 'id' | 'fileSizeBytes' | 'durationSeconds'>[];
  commitEdl: (
    next: Edl,
    options?: { skipReanchor?: boolean; editTargetIds?: ReadonlySet<string> },
  ) => unknown;
  announce: (message: string) => void;
}

export function useTransitionAuto({
  edl,
  inspectorIndex,
  sections,
  lyricLines,
  lyricOffsetFrames,
  takes,
  commitEdl,
  announce,
}: UseTransitionAutoArgs): {
  handleAutoChange: (on: boolean) => void;
  handleApplyTransitionToAll: () => void;
} {
  const featureOptions = useCallback(
    (seed: number): TransitionAutoOptions => ({
      seed,
      sections,
      lyricLines,
      lyricOffsetFrames,
      takeEnergies: estimateTakeEnergies([...takes]),
    }),
    [sections, lyricLines, lyricOffsetFrames, takes],
  );

  const handleAutoChange = useCallback(
    (on: boolean) => {
      if (!edl || inspectorIndex < 1 || inspectorIndex >= edl.segments.length) return;
      const segment = edl.segments[inspectorIndex];
      if (!on) {
        // Keep the Auto pick as the manual kind — picture unchanged.
        const current = sanitizeTransitionIn(segment.transitionIn);
        if (!current) return;
        const resolved = resolvedTransitionKind(
          current,
          `${segment.id}:${segment.takeId}`,
        );
        const { auto: _auto, autoScored: _scored, ...rest } = current;
        const nextTransition =
          resolved === 'none'
            ? { ...rest, kind: 'none' as const }
            : {
                ...rest,
                kind: resolved,
                durationFrames: Math.min(
                  getTransition(resolved).maxDurationFrames,
                  Math.max(getTransition(resolved).minDurationFrames, current.durationFrames),
                ),
              };
        commitEdl(
          {
            ...edl,
            segments: edl.segments.map((seg) =>
              seg.id === segment.id ? { ...seg, transitionIn: nextTransition } : seg,
            ),
          },
          { skipReanchor: true },
        );
        announce('Auto Mode off. This transition is yours to edit.');
        return;
      }
      const seed = transitionSeedForBoundary(segment.id, segment.timelineStartFrame);
      const { edl: next, decision } = applyAutoTransitionAt(
        edl,
        inspectorIndex,
        featureOptions(seed),
      );
      if (!decision || decision.reasons.includes('locked')) {
        announce('This boundary is locked, so Auto left it alone.');
        return;
      }
      commitEdl(next, { skipReanchor: true });
      announce(
        decision.kind === 'none'
          ? 'Auto Mode kept this a hard cut — it fits the music here.'
          : `Auto Mode picked ${getTransition(
              decision.kind === 'crossfade' ? 'cross-dissolve' : decision.kind,
            ).name} for this cut.`,
      );
    },
    [edl, inspectorIndex, featureOptions, commitEdl, announce],
  );

  const handleApplyTransitionToAll = useCallback(() => {
    if (!edl || inspectorIndex < 1 || inspectorIndex >= edl.segments.length) return;
    const segment = edl.segments[inspectorIndex];
    const source = sanitizeTransitionIn(segment.transitionIn);
    if (source?.auto) {
      // Auto goes project-wide by scoring every boundary, not by
      // copying one kind (or one hash flag) onto all of them.
      const seed = transitionSeedForBoundary(segment.id, segment.timelineStartFrame);
      const { edl: next, decisions } = applyAutoTransitions(edl, {
        ...featureOptions(seed),
        markAutoBoundaries: true,
      });
      commitEdl(next, { skipReanchor: true });
      hapticImpact('medium');
      const picked = decisions.filter((d) => d.kind !== 'none').length;
      announce(
        `Auto Mode picked transitions for ${picked} of ${edl.segments.length - 1} cuts. The rest stay hard cuts.`,
      );
      return;
    }
    commitEdl(
      {
        ...edl,
        segments: edl.segments.map((seg, i) => {
          if (i === 0) return seg;
          if (!source) {
            const { transitionIn: _dropped, ...rest } = seg;
            return rest;
          }
          return {
            ...seg,
            transitionIn: {
              ...source,
              ...(source.seed !== undefined
                ? { seed: transitionSeedForBoundary(seg.id, seg.timelineStartFrame) }
                : {}),
            },
          };
        }),
      },
      { skipReanchor: true },
    );
    hapticImpact('medium');
    announce(
      source
        ? `Transition applied to all ${edl.segments.length - 1} boundaries.`
        : 'Hard cut applied to all boundaries.',
    );
  }, [edl, inspectorIndex, featureOptions, commitEdl, announce]);

  return { handleAutoChange, handleApplyTransitionToAll };
}
