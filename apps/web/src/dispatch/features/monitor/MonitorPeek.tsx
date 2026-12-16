'use client';
// The monitor's peek (_plans/delivery-list-and-cr-monitor.md, 4.3): a CR clicked in any view, said
// in a few lines beside the overview — its state, where it is and for how long, its area and what
// it waits on — and "Open in Delivery" for the rest. Closed with ✕ or Escape.
import type { InFlightOutage, RepositoryFunctionalAreas } from '@rogo/api-schemas';
import { openInDelivery } from '@/dispatch/lib/deliveryChannel';
import { areaOf } from '@/dispatch/lib/deliverySections';
import { formatAge, itemName, msSince, rowWords, stationLabel } from '@/dispatch/lib/inFlightWords';
import { Button } from '@/shared/components/ui/button';
import { XIcon } from '@/shared/components/ui/icons';
import { useShortcuts } from '@/shared/hooks/useShortcuts';
import { dotClassOf, IN_FLIGHT_STATE } from '@/shared/lib/status';
import type { MonitorItem } from './monitorModel';

export function MonitorPeek({
  item,
  work,
  nowMs,
  outage,
  functionalAreas,
  customerId,
  onClose,
}: {
  readonly item: MonitorItem;
  readonly work: { readonly displayNumber: string } | undefined;
  readonly nowMs: number;
  readonly outage: InFlightOutage | null;
  readonly functionalAreas: readonly RepositoryFunctionalAreas[];
  readonly customerId: string;
  readonly onClose: () => void;
}) {
  useShortcuts({
    escape: () => {
      onClose();
      return true;
    },
  });
  const { number, title } = itemName(item, work);
  const words = rowWords(item, nowMs, outage);
  const stop =
    item.type === 'change_request' && item.stop?.stoppedAt != null
      ? (item.stop.explanation?.explanation ?? null)
      : null;
  const state = IN_FLIGHT_STATE[item.state].label;
  return (
    <aside
      aria-label="Peek"
      data-slot="monitor-peek"
      className="flex w-80 shrink-0 flex-col gap-3 overflow-auto border-l p-3 text-sm"
    >
      <div className="flex items-center gap-2">
        <span className="flex min-w-0 flex-1 items-center gap-2 text-xs text-muted-foreground">
          <span aria-hidden="true" className={dotClassOf(item)} />
          {state}
        </span>
        <Button
          size="sm"
          onClick={() => {
            openInDelivery(item.id, customerId);
          }}
        >
          Open in Delivery
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="size-6"
          aria-label="Close peek"
          onClick={onClose}
        >
          <XIcon className="size-4" />
        </Button>
      </div>
      <h2 className="font-semibold">
        <span className="text-muted-foreground">{number}</span> {title}
      </h2>
      <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-2 gap-y-1 text-xs">
        <dt className="text-muted-foreground">Station</dt>
        <dd>{stationLabel(item.station)}</dd>
        <dt className="text-muted-foreground">In step</dt>
        <dd className="tabular-nums">{formatAge(msSince(item.since, nowMs))}</dd>
        <dt className="text-muted-foreground">Area</dt>
        <dd>{areaOf(item, functionalAreas)?.label ?? 'No area'}</dd>
      </dl>
      <p className="text-xs" data-slot="peek-words">
        {[words.l1, words.l2].filter(Boolean).join(' — ')}
      </p>
      {stop === null ? null : (
        <p className="text-xs text-muted-foreground" data-slot="peek-stop">
          {stop}
        </p>
      )}
    </aside>
  );
}
