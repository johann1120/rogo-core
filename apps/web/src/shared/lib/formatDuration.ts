// Human-readable elapsed time between two ISO timestamps. A null `completedAt`
// means still running, so we measure against `nowMs` — a value the caller
// threads from `useNowSeconds`, never `Date.now()` in render. A running step
// with no clock yet (`nowMs === null`: server render, first client paint)
// renders nothing, so both sides of hydration agree. This measures the span;
// `primitives`' `formatDuration` words it (`step`: `42s`, `3m`, `3m7s`, never
// negative), as it words every other duration in the web and the api.

import { formatDuration as formatSpan } from '@rogo/api-schemas/primitives';

export function formatDuration(
  startedAt: string | null,
  completedAt: string | null,
  nowMs: number | null,
): string | null {
  if (startedAt === null) return null;
  const start = new Date(startedAt).getTime();
  let end: number;
  if (completedAt === null) {
    if (nowMs === null) return null;
    end = nowMs;
  } else {
    end = new Date(completedAt).getTime();
  }
  return formatSpan(end - start, { style: 'step' });
}

// A wall-clock stamp for a step's meta line. `9/2/2026, 3:34:59 PM` is eleven
// glyphs of noise for a fact nobody reads to the second — and the year is
// always this one. `Sep 2, 15:34` says the same thing and fits inline.
export function formatStamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}
