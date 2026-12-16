'use client';

// "Done by the Dispatcher" (_plans/initiatives-and-epics/detailed-design-stage4.md, 8; the
// prototype's log in `dispatcherSection`): every start it tried in the last 24 hours, a refused or
// failed one included and saying why, and every change of its switch with who made it. Newest
// first, as the api sends it. A row that arrives while the page is open slides in once; hovering
// a start marks its change request's row on the line.

import type { Acted } from '@rogo/api-schemas';
import { useState, useSyncExternalStore } from 'react';

import { cn } from '@/shared/lib/utils';

import { actedWords } from './dispatchWords';

// Hydration happens once and never reverts: nothing to subscribe to.
function unsubscribe(): void {
  // nothing to undo
}

function subscribe(): () => void {
  return unsubscribe;
}

// A clock time in the viewer's timezone, "Yesterday 17:20" when it was not today. Nothing until
// the browser has hydrated: the server's timezone is not the viewer's.
function ActedTime({ iso }: { readonly iso: string }) {
  const hydrated = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  if (!hydrated) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  // A 24-hour clock ("09:40"): short enough to sit under "Yesterday" in its column.
  const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const today = new Date();
  if (at.toDateString() === today.toDateString()) return <>{time}</>;
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (at.toDateString() === yesterday.toDateString()) return <>{`Yesterday ${time}`}</>;
  return <>{`${at.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`}</>;
}

interface Seen {
  readonly list: readonly Acted[];
  /** Arrived with the last change of the list: they slide in. */
  readonly fresh: ReadonlySet<string>;
}

const NONE: ReadonlySet<string> = new Set();

export function ActedLog({
  acted,
  hasRow,
  onHover,
}: {
  readonly acted: readonly Acted[];
  /** Whether a change request has a row on the line to mark. */
  readonly hasRow?: ((id: string) => boolean) | undefined;
  readonly onHover?: ((id: string | null) => void) | undefined;
}) {
  const [seen, setSeen] = useState<Seen>({ list: acted, fresh: NONE });
  // A new read: what was not in the one before is new (the first read has nothing new).
  if (seen.list !== acted) {
    const before = new Set(seen.list.map((row) => row.id));
    const fresh = acted.filter((row) => !before.has(row.id)).map((row) => row.id);
    setSeen({ list: acted, fresh: fresh.length === 0 ? seen.fresh : new Set(fresh) });
  }

  if (acted.length === 0) {
    return (
      <p className="px-3.5 pb-3 pl-10 text-xs text-muted-foreground">
        Nothing in the last 24 hours. Switched on, what it starts shows here.
      </p>
    );
  }
  return (
    <ol data-slot="acted-log" className="flex flex-col px-3.5 pb-3 pl-10">
      {acted.map((row) => {
        const words = actedWords(row);
        const fresh = seen.fresh.has(row.id);
        const rowId =
          row.changeRequest !== null && hasRow?.(row.changeRequest.id) === true
            ? row.changeRequest.id
            : null;
        return (
          <li
            key={row.id}
            data-slot="acted"
            data-outcome={row.outcome}
            data-fresh={fresh ? true : undefined}
            className={cn(
              'grid grid-cols-[4rem_minmax(0,1fr)] gap-2 border-t border-border/70 py-1.5 text-xs leading-[1.1rem] first:border-t-0',
              fresh && 'motion-safe:animate-[rogo-fade-in_350ms_ease-out]',
            )}
            onMouseEnter={() => {
              if (rowId !== null) onHover?.(rowId);
            }}
            onMouseLeave={() => {
              if (rowId !== null) onHover?.(null);
            }}
          >
            <span className="text-muted-foreground tabular-nums">
              <ActedTime iso={row.at} />
            </span>
            <span className="min-w-0">
              <span className="font-medium">{words.what}</span>
              {words.by === null ? null : (
                <span className="text-muted-foreground">{` ${words.by}`}</span>
              )}
              {words.why === null ? null : (
                <span className="block text-muted-foreground">{words.why}</span>
              )}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
