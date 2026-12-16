'use client';

// A clock as a rendered value. `Date.now()` in render is impure (the
// compiler's `purity` rule catches it); this ticks a subscribed value instead
// so the component re-renders once a second while `enabled` — or once every
// `everySeconds` (the Dashboard's ages move every 15 s): the shared timer
// still ticks each second, but the value, and so the render, changes only on
// the step.

import { useSyncExternalStore } from 'react';

// One interval for every subscriber: a list of 500 rows each showing "2 h
// ago" ticks one timer, not 500. Armed with the first subscriber, cleared
// with the last.
const listeners = new Set<() => void>();
let ticker: ReturnType<typeof setInterval> | null = null;

function subscribe(enabled: boolean, onStoreChange: () => void): () => void {
  if (!enabled) {
    return () => {
      // disabled — no interval was armed, nothing to tear down
    };
  }
  listeners.add(onStoreChange);
  ticker ??= setInterval(() => {
    for (const listener of listeners) listener();
  }, 1000);
  return () => {
    listeners.delete(onStoreChange);
    if (listeners.size === 0 && ticker !== null) {
      clearInterval(ticker);
      ticker = null;
    }
  };
}

// One stable snapshot function per step, so `useSyncExternalStore` sees the
// same function on every render.
const snapshots = new Map<number, () => number>();

function snapshotEvery(everySeconds: number): () => number {
  let snapshot = snapshots.get(everySeconds);
  if (snapshot === undefined) {
    snapshot = () => Math.floor(Date.now() / 1000 / everySeconds) * everySeconds;
    snapshots.set(everySeconds, snapshot);
  }
  return snapshot;
}

function getDisabledSnapshot(): null {
  return null;
}

function getServerSnapshot(): null {
  return null;
}

export function useNowSeconds(enabled: boolean, everySeconds = 1): number | null {
  return useSyncExternalStore(
    (onStoreChange) => subscribe(enabled, onStoreChange),
    enabled ? snapshotEvery(everySeconds) : getDisabledSnapshot,
    getServerSnapshot,
  );
}
