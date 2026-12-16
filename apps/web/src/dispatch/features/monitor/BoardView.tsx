'use client';
// The monitor's Board (_plans/delivery-list-and-cr-monitor.md, 3.4): a column per station, a chip
// per CR in it. A column whose top bar is amber holds work waiting on someone.
import { formatAge, itemName, msSince, stationLabel } from '@/dispatch/lib/inFlightWords';
import { Button } from '@/shared/components/ui/button';
import { dotClassOf } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';
import { boardColumns } from './monitorModel';
import type { MonitorViewProps } from './viewProps';

export function BoardView({ items, view, nowMs, selectedId, onSelect }: MonitorViewProps) {
  return (
    <div data-slot="board" className="grid min-w-[60rem] grid-cols-9 gap-2 p-3">
      {boardColumns(items).map((column) => (
        <section
          key={column.station}
          aria-label={stationLabel(column.station)}
          data-station={column.station}
          className="flex min-w-0 flex-col gap-1.5 rounded-md border bg-card"
        >
          <span
            data-slot="board-bar"
            data-waiting={column.waiting ? 'true' : undefined}
            className={cn('h-1 rounded-t-md', column.waiting ? 'bg-warning' : 'bg-border')}
          />
          <h3 className="flex items-center justify-between gap-1 px-2 text-xs font-medium">
            <span className="truncate">{stationLabel(column.station)}</span>
            <span className="text-muted-foreground tabular-nums">{column.items.length}</span>
          </h3>
          <ul className="flex flex-col gap-1 px-1.5 pb-1.5">
            {column.items.map((item) => {
              const { number, title } = itemName(item, view.workItems[item.workItemId ?? '']);
              return (
                <li key={item.id} data-row-key={item.id}>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-pressed={selectedId === item.id}
                    title={`${number} ${title}`}
                    className={cn(
                      'h-auto w-full min-w-0 justify-start gap-1.5 px-2 py-1 text-xs font-normal',
                      selectedId === item.id && 'bg-accent/10',
                    )}
                    onClick={() => {
                      onSelect(item);
                    }}
                  >
                    <span aria-hidden="true" className={dotClassOf(item)} />
                    <span className="min-w-0 flex-1 truncate text-left font-medium">{number}</span>
                    <span className="shrink-0 text-muted-foreground tabular-nums">
                      {formatAge(msSince(item.since, nowMs))}
                    </span>
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
