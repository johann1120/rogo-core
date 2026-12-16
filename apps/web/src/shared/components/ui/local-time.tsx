// A wall-clock timestamp rendered in the VIEWER's timezone.
//
// `toLocaleTimeString()` reads the ambient timezone, and the server's is UTC
// while the browser's is the operator's — so rendering one during SSR hands
// React two different strings for the same node and hydration fails. Same
// reasoning as `formatDuration`'s `nowMs === null` guard: render nothing until
// the client has hydrated, then fill in, so both sides of hydration agree.
//
// `useSyncExternalStore` is how that flips without a setState-in-effect: the
// server snapshot is false, the client snapshot true, and React swaps the text
// on hydration. Same shape as `useNow`.

'use client';

import { useSyncExternalStore } from 'react';

import { formatStamp } from '@/shared/lib/formatDuration';

// `stamp` is `formatStamp`'s "Oct 3, 15:34": a day and a time, no year, no
// seconds — for a moment that may be days away, such as a plan's reset.
type Style = 'time' | 'date' | 'datetime' | 'hm' | 'stamp';

// Hydration happens once and never reverts — nothing to subscribe to.
function unsubscribe(): void {
  /* no-op */
}

function subscribe(): () => void {
  return unsubscribe;
}

function getSnapshot(): boolean {
  return true;
}

function getServerSnapshot(): boolean {
  return false;
}

export function useHydrated(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

export function localTimeText(iso: string, style: Style): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  if (style === 'datetime') return d.toLocaleString();
  if (style === 'date') return d.toLocaleDateString();
  if (style === 'stamp') return formatStamp(iso);
  if (style === 'hm') return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleTimeString();
}

export function LocalTime({
  iso,
  style = 'time',
  fallback = '—',
}: {
  readonly iso: string | null;
  readonly style?: Style;
  // What stands in before the client hydrates, and for a missing timestamp. It
  // must be timezone-free or the mismatch comes straight back.
  readonly fallback?: string;
}) {
  const hydrated = useHydrated();

  return <>{hydrated && iso !== null ? localTimeText(iso, style) : fallback}</>;
}
