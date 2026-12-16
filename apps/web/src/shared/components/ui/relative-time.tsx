'use client';

// How long ago something happened — "2 h ago", "yesterday", "last week" —
// with the full local date and time on hover.
//
// Both halves depend on the viewer: the text on the clock, the hover on the
// timezone. Neither can be rendered on the server without handing hydration a
// different string, so the same rule as `LocalTime` applies: the server and
// the first client render show `fallback`, then the client fills in.
// `useNowSeconds` gives that for free (its server snapshot is null) and is
// also what moves "just now" on to "1 min ago" — no effect per instance.

import { formatDuration } from '@rogo/api-schemas/primitives';
import type { ComponentProps } from 'react';

import { useNowSeconds } from '@/shared/hooks/useNow';
import { cn } from '@/shared/lib/utils';

function formatFull(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function RelativeTime({
  iso,
  fallback = '—',
  className,
  ...props
}: {
  readonly iso: string | null;
  // What stands in before the client hydrates, and for a missing or
  // unreadable timestamp. It must not depend on the clock or the timezone.
  readonly fallback?: string;
} & Omit<ComponentProps<'time'>, 'dateTime' | 'children'>) {
  const nowSeconds = useNowSeconds(true);
  const thenMs = iso === null ? Number.NaN : Date.parse(iso);

  if (Number.isNaN(thenMs)) {
    return (
      <span data-slot="relative-time" className={className}>
        {fallback}
      </span>
    );
  }

  const ready = nowSeconds !== null;
  return (
    <time
      data-slot="relative-time"
      dateTime={iso ?? undefined}
      title={ready ? formatFull(thenMs) : undefined}
      className={cn('whitespace-nowrap', className)}
      {...props}
    >
      {ready ? formatDuration(nowSeconds * 1000 - thenMs, { style: 'relative' }) : fallback}
    </time>
  );
}
