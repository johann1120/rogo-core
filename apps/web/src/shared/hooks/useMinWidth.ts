'use client';

// Whether the window is at least `px` wide, kept in step with it. A browser without media queries
// (a spec's jsdom) and the server render are wide.

import { useCallback, useSyncExternalStore } from 'react';

const hasMedia = (): boolean => typeof globalThis.matchMedia === 'function';

export function useMinWidth(px: number): boolean {
  const query = `(min-width: ${String(px)}px)`;
  const subscribe = useCallback(
    (onChange: () => void): (() => void) => {
      if (!hasMedia()) {
        return () => {
          // Nothing subscribed.
        };
      }
      const list = globalThis.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => {
        list.removeEventListener('change', onChange);
      };
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => !hasMedia() || globalThis.matchMedia(query).matches,
    () => true,
  );
}
