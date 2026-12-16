'use client';

// The view's small print: whether it can still take a message, and how much of the work to
// show. Deliberately tiny. What it is doing is the one live state's (`conversation/live-state.ts`,
// 03 3.3: the header's own verb and dot retired with the view's move onto `<Conversation>`).
//
// What used to live here and does NOT belong to a view of a conversation: a
// "needs you" strip, a Focus/Normal/Verbose switch, interrupt-budget dots.
// Those are decisions about how an ACTIVITY presents itself and how the app
// gets your attention — the activity UI's business, not this component's.

import { Button } from '@/shared/components/ui/button';
import { cn } from '@/shared/lib/utils';

import type { DetailLevel, SessionProjection } from './projection';

// Why the composer is replaced by a line. Null while the session can still
// take a message.
export function closedReason(projection: SessionProjection): string | null {
  if (projection.errorReason !== null) return `Stopped — ${projection.errorReason}`;
  if (projection.ended) return 'This session has ended.';
  return null;
}

const LEVELS: readonly { value: DetailLevel; label: string }[] = [
  { value: 'focus', label: 'Focus' },
  { value: 'normal', label: 'Normal' },
  { value: 'verbose', label: 'Verbose' },
];

// How much of the work to show. A property of READING a conversation, not of
// any one activity — a design session wants it as much as an intake one.
export function DetailLevelControl({
  value,
  onChange,
}: {
  readonly value: DetailLevel;
  readonly onChange: (level: DetailLevel) => void;
}) {
  return (
    <fieldset className="flex overflow-hidden rounded-md border p-0" data-testid="detail-level">
      <legend className="sr-only">Detail level</legend>
      {LEVELS.map((level) => (
        <Button
          key={level.value}
          type="button"
          variant="ghost"
          size="sm"
          aria-pressed={value === level.value}
          className={cn(
            'h-7 rounded-none px-2 text-xs',
            value === level.value && 'bg-muted font-medium',
          )}
          onClick={() => {
            onChange(level.value);
          }}
        >
          {level.label}
        </Button>
      ))}
    </fieldset>
  );
}
