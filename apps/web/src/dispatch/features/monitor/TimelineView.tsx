'use client';
// The monitor's Timeline (_plans/delivery-list-and-cr-monitor.md, 3.5): a bar per CR across the
// range, its stations end to end (`timelineBars`), the current one in its state's colour. Finished
// CRs only behind "Show finished", muted; failed and cancelled ones are not in that read.
import type { InFlightState, InFlightView } from '@rogo/api-schemas';
import { formatAge, itemName, stationLabel } from '@/dispatch/lib/inFlightWords';
import { Button } from '@/shared/components/ui/button';
import { Checkbox } from '@/shared/components/ui/checkbox';
import { SegmentedControl } from '@/shared/components/ui/segmented-control';
import { dotClassOf, IN_FLIGHT_STATE } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';
import type { MonitorItem, TimelineBar, TimelineRange } from './monitorModel';

const RANGES = [
  { value: '6h', label: '6h' },
  { value: '24h', label: '24h' },
  { value: '7d', label: '7d' },
] as const;

// The station it is at now in its state's colour; the stations passed alternate two inks.
function segmentClass(current: boolean, index: number, state: InFlightState): string {
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  if (current) return IN_FLIGHT_STATE[state].bar;
  return index % 2 === 0 ? 'bg-foreground/35' : 'bg-foreground/20';
}

export function TimelineView({
  bars,
  view,
  range,
  onRange,
  showFinished,
  onShowFinished,
  selectedId,
  onSelect,
}: {
  readonly bars: readonly TimelineBar[];
  readonly view: Pick<InFlightView, 'workItems'>;
  readonly range: TimelineRange;
  readonly onRange: (range: TimelineRange) => void;
  readonly showFinished: boolean;
  readonly onShowFinished: (show: boolean) => void;
  readonly selectedId: string | null;
  readonly onSelect: (item: MonitorItem) => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2 p-3" data-slot="timeline">
      <div className="flex items-center gap-3">
        <SegmentedControl
          aria-label="Timeline range"
          size="sm"
          options={RANGES}
          value={range}
          onValueChange={onRange}
        />
        <Checkbox checked={showFinished} onCheckedChange={onShowFinished} label="Show finished" />
      </div>
      <div className="grid grid-cols-[14rem_minmax(0,1fr)] text-[11px] text-muted-foreground">
        <span />
        <span className="flex justify-between">
          <span>{range} ago</span>
          <span>now</span>
        </span>
      </div>
      <ul className="flex flex-col">
        {bars.map((bar) => {
          const { number, title } = itemName(bar.item, view.workItems[bar.item.workItemId ?? '']);
          const selected = selectedId === bar.item.id;
          return (
            <li
              key={bar.item.id}
              data-slot="timeline-row"
              data-row-key={bar.item.id}
              data-finished={bar.finished ? 'true' : undefined}
              className={cn(
                'grid grid-cols-[14rem_minmax(0,1fr)] items-center border-b',
                bar.finished && 'opacity-60',
                selected && 'bg-accent/10',
              )}
            >
              <Button
                variant="ghost"
                aria-pressed={selected}
                title={`${number} ${title}`}
                className="h-auto min-w-0 justify-start gap-2 rounded-none px-2 py-1 text-xs font-normal"
                onClick={() => {
                  onSelect(bar.item);
                }}
              >
                <span aria-hidden="true" className={dotClassOf(bar.item)} />
                <span className="w-14 shrink-0 truncate font-medium text-muted-foreground">
                  {number}
                </span>
                <span className="min-w-0 flex-1 truncate">{title}</span>
              </Button>
              <span className="relative h-3 rounded-sm bg-muted/40">
                {bar.segments.map((segment, index) => (
                  <span
                    key={`${segment.station}-${String(index)}`}
                    data-slot="timeline-segment"
                    data-station={segment.station}
                    data-current={segment.current ? 'true' : undefined}
                    title={`${stationLabel(segment.station)} · ${formatAge(segment.ms)}`}
                    className={cn(
                      'absolute inset-y-0 border-r border-card',
                      segmentClass(segment.current, index, bar.item.state),
                    )}
                    style={{ left: `${String(segment.left)}%`, width: `${String(segment.width)}%` }}
                  />
                ))}
              </span>
            </li>
          );
        })}
      </ul>
      {bars.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing in this range.</p>
      ) : null}
    </div>
  );
}
