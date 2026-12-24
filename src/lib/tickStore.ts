import { useSyncExternalStore } from 'react';

/**
 * A tiny external value store for HIGH-FREQUENCY display ticks
 * (perf audit 2026-12-24, P0): preview playhead at 4Hz, recording
 * elapsed at 10Hz, metronome flash, export progress.
 *
 * Putting those values in useState at the top of a screen re-renders
 * the whole screen subtree on every tick. Instead the tick lands
 * here, and only the small leaf components that actually draw it
 * subscribe via useTickValue — the screen, panels and timeline
 * segments never re-render for a playhead move. Logic that needs
 * the current value at event time (not render time) reads
 * store.get() directly, which is always exact.
 *
 * This is display plumbing only: nothing here drives playback,
 * capture or sync — native engines own timing exactly as before.
 */
export class TickStore<T> {
  private value: T;
  private readonly listeners = new Set<() => void>();

  constructor(initial: T) {
    this.value = initial;
  }

  /** Current value, for event-time reads (tap handlers, deadlines). */
  get = (): T => this.value;

  /** Publish a tick. Identical values notify nobody. */
  set = (next: T): void => {
    if (Object.is(next, this.value)) return;
    this.value = next;
    for (const listener of this.listeners) listener();
  };

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
}

/** Subscribe a leaf component to a tick store's raw value. */
export function useTickValue<T>(store: TickStore<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
