'use client';
// The monitor's Matrix (_plans/delivery-list-and-cr-monitor.md, 3.3): one row per open CR under one
// header of stations. The line is `StationRail`, the same drawing the CR page and the list used, so
// a column of the header sits over the same cell of every rail.
import { STATIONS } from '@rogo/api-schemas';
import { StationRail } from '@/dispatch/components/in-flight/StationRail';
import { formatAge, itemName, msSince } from '@/dispatch/lib/inFlightWords';
import { Button } from '@/shared/components/ui/button';
import { dotClassOf } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';
import { type MonitorItem, projectNameOf } from './monitorModel';
import type { MonitorViewProps } from './viewProps';

export function MatrixView({ items, view, nowMs, selectedId, onSelect }: MonitorViewProps) {
  return (
    <table aria-label="Matrix" className="w-full table-fixed border-collapse text-xs">
      <colgroup>
        <col className="w-56" />
        <col className="w-32" />
        <col />
        <col className="w-20" />
      </colgroup>
      <thead className="sticky top-0 z-[1] bg-card">
        <tr className="border-b">
          <th scope="col" className="px-3 py-2 text-left font-medium text-muted-foreground">
            Change request
          </th>
          <th scope="col" className="px-3 py-2 text-left font-medium text-muted-foreground">
            Project
          </th>
          <th scope="col" className="p-0 font-medium text-muted-foreground">
            <span data-slot="matrix-stations" className="grid grid-cols-9">
              {STATIONS.map((station) => (
                <span
                  key={station.id}
                  data-station={station.id}
                  className="truncate px-0.5 py-2 text-center even:bg-muted/35"
                >
                  {station.label}
                </span>
              ))}
            </span>
          </th>
          <th scope="col" className="px-3 py-2 text-right font-medium text-muted-foreground">
            In step
          </th>
        </tr>
      </thead>
      <tbody>
        {items.map((item) => (
          <MatrixRow
            key={item.id}
            item={item}
            work={view.workItems[item.workItemId ?? '']}
            project={projectNameOf(item, view)}
            nowMs={nowMs}
            selected={selectedId === item.id}
            onSelect={onSelect}
          />
        ))}
      </tbody>
    </table>
  );
}

function MatrixRow({
  item,
  work,
  project,
  nowMs,
  selected,
  onSelect,
}: {
  readonly item: MonitorItem;
  readonly work: { readonly displayNumber: string } | undefined;
  readonly project: string | null;
  readonly nowMs: number;
  readonly selected: boolean;
  readonly onSelect: (item: MonitorItem) => void;
}) {
  const { number, title } = itemName(item, work);
  return (
    <tr
      data-slot="matrix-row"
      data-row-key={item.id}
      className={cn('border-b', selected && 'bg-accent/10')}
    >
      <td className="p-0">
        <Button
          variant="ghost"
          aria-pressed={selected}
          title={`${number} ${title}`}
          className="h-auto w-full min-w-0 justify-start gap-2 rounded-none px-3 py-1.5 text-left font-normal"
          onClick={() => {
            onSelect(item);
          }}
        >
          <span aria-hidden="true" className={dotClassOf(item)} />
          <span className="w-14 shrink-0 truncate font-medium text-muted-foreground tabular-nums">
            {number}
          </span>
          <span className="min-w-0 flex-1 truncate">{title}</span>
        </Button>
      </td>
      <td
        data-slot="matrix-project"
        className="truncate px-3 py-1.5 text-muted-foreground"
        title={project ?? undefined}
      >
        {project ?? '—'}
      </td>
      <td className="p-0">
        <StationRail
          station={item.station}
          state={item.state}
          intake={item.type === 'intake'}
          phase={item.type === 'change_request' ? item.step.phase : undefined}
          cycle={item.type === 'change_request' ? item.step.cycle : undefined}
          className="h-6 w-full"
        />
      </td>
      <td className="px-3 py-1.5 text-right text-muted-foreground tabular-nums">
        {formatAge(msSince(item.since, nowMs))}
      </td>
    </tr>
  );
}
