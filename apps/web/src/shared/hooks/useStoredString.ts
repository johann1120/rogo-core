'use client';

// Browser storage as a rendered value, not an effect. `getSnapshot` returns
// the raw string (value-equal, so `useSyncExternalStore` is stable across
// renders with no change); parsing is a render-time function of it, never
// done here. A module-level emitter carries same-tab writes across every
// `useStoredString` call on the same key — the native `storage` event only
// fires in OTHER tabs.

import { useSyncExternalStore } from 'react';

type StorageArea = 'local' | 'session';

const emitters = new Map<string, Set<() => void>>();

function storageFor(area: StorageArea): Storage | null {
  if (!('window' in globalThis)) return null;
  return area === 'local' ? globalThis.localStorage : globalThis.sessionStorage;
}

function notify(key: string): void {
  for (const listener of emitters.get(key) ?? []) listener();
}

function subscribe(key: string, area: StorageArea, onStoreChange: () => void): () => void {
  let listeners = emitters.get(key);
  if (listeners === undefined) {
    listeners = new Set();
    emitters.set(key, listeners);
  }
  listeners.add(onStoreChange);

  const onStorage = (event: StorageEvent): void => {
    if (event.key === key && event.storageArea === storageFor(area)) onStoreChange();
  };
  globalThis.addEventListener('storage', onStorage);

  return () => {
    listeners.delete(onStoreChange);
    globalThis.removeEventListener('storage', onStorage);
  };
}

// The stored value outside a component (a hook that restores a draft it could not send).
export function readStoredString(key: string, area: StorageArea = 'local'): string | null {
  return getSnapshot(key, area);
}

// A write outside a component, told to every `useStoredString` on the key in this tab.
export function writeStoredString(
  key: string,
  next: string | null,
  area: StorageArea = 'local',
): void {
  try {
    const storage = storageFor(area);
    if (storage === null) return;
    if (next === null) storage.removeItem(key);
    else storage.setItem(key, next);
  } catch {
    // storage unavailable (private mode, quota) — same-tab state stays unpersisted
  }
  notify(key);
}

function getSnapshot(key: string, area: StorageArea): string | null {
  try {
    return storageFor(area)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function getServerSnapshot(): null {
  return null;
}

export function useStoredString(
  key: string,
  area: StorageArea = 'local',
): readonly [string | null, (value: string | null) => void] {
  const value = useSyncExternalStore(
    (onStoreChange) => subscribe(key, area, onStoreChange),
    () => getSnapshot(key, area),
    getServerSnapshot,
  );

  const setValue = (next: string | null): void => {
    writeStoredString(key, next, area);
  };

  return [value, setValue] as const;
}
