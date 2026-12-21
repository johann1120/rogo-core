'use client';

import type { SiteWorkActivity, SiteWorkActivityRow } from '@rogo/site-api';
import { useState } from 'react';
import { Button } from '@/shared/components/ui/button';
import { cn } from '@/shared/lib/utils';

const height = new Map([
  ['S', 'h-2'],
  ['M', 'h-4'],
  ['L', 'h-6'],
]);
const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

function timeline(activity: SiteWorkActivity) {
  const start = Date.parse(activity.since);
  const end = Date.parse(activity.until);
  const hourly = day.format(start) === day.format(end);
  const columns = new Map<string, Map<string, SiteWorkActivityRow[]>>();
  const cursor = new Date(start);
  if (hourly) cursor.setMinutes(0, 0, 0);
  else cursor.setHours(0, 0, 0, 0);
  const label = (at: number) => (hourly ? time.format(at) : day.format(at));
  for (let n = 0; n < 32 && cursor.getTime() < end; n += 1) {
    columns.set(label(cursor.getTime()), new Map());
    if (hourly) cursor.setHours(cursor.getHours() + 1);
    else cursor.setDate(cursor.getDate() + 1);
  }
  for (const row of activity.rows) {
    const at = new Date(row.at);
    if (hourly) at.setMinutes(0, 0, 0);
    const key = label(at.getTime());
    const column = columns.get(key) ?? new Map<string, SiteWorkActivityRow[]>();
    const entries = column.get(row.person) ?? [];
    entries.push(row);
    column.set(row.person, entries);
    columns.set(key, column);
  }
  return [...columns];
}

function describe(row: SiteWorkActivityRow) {
  const at = Date.parse(row.at);
  return [
    day.format(at),
    time.format(at),
    row.person,
    row.size,
    row.what,
    row.request,
    row.requestedBy && `Requested by ${row.requestedBy}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

function Change({
  row,
  active,
  select,
}: {
  readonly row: SiteWorkActivityRow;
  readonly active: boolean;
  readonly select: (row: SiteWorkActivityRow) => void;
}) {
  function choose() {
    select(row);
  }
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="size-7 items-end p-1 aria-pressed:bg-muted"
      aria-pressed={active}
      aria-label={describe(row)}
      onClick={choose}
      onFocus={choose}
      onMouseEnter={choose}
    >
      <span
        className={cn(
          'w-3 rounded-sm',
          height.get(row.size),
          row.person === 'Rogo' ? 'bg-info' : 'bg-primary',
        )}
      />
    </Button>
  );
}

export function ActivityChart({ activity }: { readonly activity: SiteWorkActivity }) {
  const [selected, select] = useState<SiteWorkActivityRow | null>(null);
  const columns = timeline(activity);
  const current = selected && activity.rows.includes(selected) ? selected : null;
  return (
    <figure className="min-w-0 overflow-hidden rounded-md border bg-card text-sm">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2">
        <strong>{activity.title}</strong>
        <span className="text-xs text-muted-foreground">
          {day.formatRange(Date.parse(activity.since), Date.parse(activity.until))}
        </span>
      </figcaption>
      {activity.rows.length === 0 ? (
        <p className="px-3 pb-3 text-muted-foreground">No changes landed in this window.</p>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs tabular-nums">
              <thead className="bg-muted text-muted-foreground">
                <tr>
                  <th
                    scope="col"
                    className="sticky left-0 z-10 bg-muted px-3 py-2 text-left font-medium"
                  >
                    Changes
                  </th>
                  {columns.map(([label]) => (
                    <th
                      scope="col"
                      className="min-w-16 whitespace-nowrap px-2 font-medium"
                      key={label}
                    >
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {activity.totals.map((total) => (
                  <tr key={total.person} className="border-b">
                    <th
                      scope="row"
                      aria-label={`${total.person}, ${String(total.changes)} ${total.changes === 1 ? 'change' : 'changes'}`}
                      className="sticky left-0 z-10 bg-card px-3 py-2 text-left font-medium"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span className="max-w-28 truncate" title={total.person}>
                          {total.person}
                        </span>
                        <span className="text-muted-foreground">{total.changes}</span>
                      </div>
                    </th>
                    {columns.map(([label, column]) => (
                      <td key={label} className="border-l p-1">
                        <div className="flex min-h-7 flex-wrap justify-center">
                          {column.get(total.person)?.map((row, index) => (
                            <Change
                              key={`${row.at}-${String(index)}`}
                              row={row}
                              active={current === row}
                              select={select}
                            />
                          ))}
                        </div>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center gap-3 px-3 py-2 text-xs text-muted-foreground">
            <span className="flex items-end gap-1">
              {(['S', 'M', 'L'] as const).map((size) => (
                <span key={size} className="flex items-end gap-1">
                  <span className={cn('w-2 rounded-sm bg-muted-foreground', height.get(size))} />
                  {size}
                </span>
              ))}
            </span>
            {activity.cut > 0 && (
              <span>
                {activity.cut} {activity.cut === 1 ? 'earlier change' : 'earlier changes'} included
                in totals only
              </span>
            )}
          </div>
          <p aria-live="polite" className="break-words px-3 pb-3">
            {current ? describe(current) : 'Select a change to see its details.'}
          </p>
        </>
      )}
    </figure>
  );
}
