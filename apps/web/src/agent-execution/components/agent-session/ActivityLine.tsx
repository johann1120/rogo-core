'use client';

// What the model is doing now, in words, with its time and cost — and the
// feed of what it did one click away (_plans/initiatives-and-epics/
// detailed-design-stage2.md, chunk 4f; principle 6, "say what is missing").
// It replaces `ReflectionLine`, which showed the model's first sentence and a
// tool name in code.
//
// Parked is said plainly. A session parked while it waits on the person
// (`paused`) picks up again when they write, so the line says that and offers
// nothing to press. One parked on the model's own turn (`your_turn_paused`)
// has nothing to wait for, so the line offers **Resume**.
//
// The host decides the words (`label`) and the feed (`activity`); this
// component knows nothing of a session, a ticket or intake. It sits in the
// base conversation's status line, as the purpose's slot (`<Conversation
// statusLine>`), which draws the rule under it and keeps its controls beside it.

import { usageOfTick } from '@rogo/api-schemas';
import { formatDuration } from '@rogo/api-schemas/primitives';
import { useId, useState } from 'react';

import { Button } from '@/shared/components/ui/button';
import { type FormattedUsage, formatUsageOrLegacy } from '@/shared/lib/formatUsage';
import { cn } from '@/shared/lib/utils';

import type { UsageSnapshot } from './projection';

export interface ActivityLineProps {
  state: 'working' | 'waiting_for_you' | 'paused' | 'your_turn_paused' | 'done';
  label: string;
  elapsedMs?: number;
  // The session's latest usage tick (tokens-and-cost-everywhere 5.2): its tokens, cache and the
  // estimated share of its cost, worded by `formatUsage`.
  usage?: UsageSnapshot | null;
  onResume?: () => void;
  activity?: readonly { id: string; label: string }[];
}

const DOT = new Map<ActivityLineProps['state'], string>([
  ['working', 'bg-info motion-safe:animate-pulse'],
  ['waiting_for_you', 'bg-accent'],
  ['paused', 'bg-muted-foreground/55'],
  ['your_turn_paused', 'bg-muted-foreground/55'],
  ['done', 'bg-success'],
]);

export function ActivityLine({
  state,
  label,
  elapsedMs,
  usage,
  onResume,
  activity,
}: Readonly<ActivityLineProps>) {
  const [open, setOpen] = useState(false);
  const feedId = useId();
  const figure = usage == null ? null : usageFigure(usage, state !== 'done');

  return (
    <div
      className="flex flex-col gap-1.5 px-4 py-2.5 text-[13px]"
      data-testid="activity-line"
      data-state={state}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span aria-hidden className={cn('size-2 shrink-0 rounded-full', DOT.get(state))} />
        {/* Only the words are live: the clock ticking beside them is not news. */}
        <span className="min-w-0 truncate" aria-live="polite" data-testid="activity-line-label">
          {label}
        </span>
        {state === 'paused' && (
          <span className="shrink-0 text-muted-foreground" data-testid="activity-line-paused">
            Paused, it goes on when you write
          </span>
        )}
        {state === 'your_turn_paused' && (
          <span className="flex shrink-0 items-center gap-2">
            <span className="text-muted-foreground" data-testid="activity-line-paused">
              Paused
            </span>
            {onResume !== undefined && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2.5"
                onClick={onResume}
                data-testid="activity-line-resume"
              >
                Resume
              </Button>
            )}
          </span>
        )}
        <span className="ml-auto inline-flex shrink-0 items-center gap-3 whitespace-nowrap text-muted-foreground text-xs tabular-nums">
          {elapsedMs !== undefined && (
            <span title="Time in this session" data-testid="activity-line-time">
              {formatDuration(elapsedMs, { style: 'glance' })}
            </span>
          )}
          {figure !== null && (
            <span title={figure.tooltip} data-testid="activity-line-cost">
              {figure.text}
            </span>
          )}
          {activity !== undefined && (
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto p-0 text-xs"
              aria-expanded={open}
              aria-controls={feedId}
              onClick={() => {
                setOpen((current) => !current);
              }}
              data-testid="activity-line-toggle"
            >
              {open ? 'Hide activity' : 'Show activity'}
            </Button>
          )}
        </span>
      </div>
      {activity !== undefined && open && (
        <ol
          id={feedId}
          className="ml-1 flex flex-col gap-0.5 border-l pl-3.5 text-muted-foreground text-xs"
          data-testid="activity-line-feed"
        >
          {activity.length === 0 ? (
            <li>Nothing yet.</li>
          ) : (
            activity.map((entry) => (
              <li key={entry.id} className="truncate">
                {entry.label}
              </li>
            ))
          )}
        </ol>
      )}
    </div>
  );
}

// The session so far as one usage figure, in the shared wording. A tick that says nothing of cost
// shows nothing; a priced tick from before the estimate travelled reads by the legacy rule.
function usageFigure(usage: UsageSnapshot, running: boolean): FormattedUsage | null {
  if (usage.costUsd === undefined) return null;
  return formatUsageOrLegacy(usageOfTick(usage, running), usage.costUsd);
}
