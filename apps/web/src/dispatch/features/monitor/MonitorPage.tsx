'use client';
// The CR monitor (_plans/delivery-list-and-cr-monitor.md, Phase 3): a window an admin keeps open on
// a second screen. Where every CR is, three ways (Matrix, Board, Timeline), read again every 20 s
// through the same live read Delivery uses (`useInFlight`). An unreadable CR and an outage are
// said with Delivery's own warnings, so an unreadable result never looks like nothing in flight.
import type { InFlightView, RepositoryFunctionalAreas } from '@rogo/api-schemas';
import { useEffect, useRef, useState } from 'react';
import { UnreadableChangeRequests } from '@/change-requests/components/UnreadableChangeRequests';
import { openDeliveryChannel, postSelect } from '@/dispatch/lib/deliveryChannel';
import type { Tenant } from '@/organization/components/tenant/tenant';
import { SegmentedControl, type SegmentedOption } from '@/shared/components/ui/segmented-control';
import { useNowSeconds } from '@/shared/hooks/useNow';
import { useStoredString } from '@/shared/hooks/useStoredString';
import { OutageLine } from '../in-flight/OutageLine';
import { useInFlight } from '../in-flight/useInFlight';
import { BoardView } from './BoardView';
import { MatrixView } from './MatrixView';
import { MonitorPeek } from './MonitorPeek';
import {
  doneFor,
  type MonitorItem,
  type MonitorView,
  monitorCounts,
  monitorViewOf,
  openMonitorItems,
  type TimelineRange,
  timelineBars,
} from './monitorModel';
import { TimelineView } from './TimelineView';

export const MONITOR_POLL_MS = 20_000;

const VIEWS = [
  { value: 'matrix', label: 'Matrix' },
  { value: 'board', label: 'Board' },
  { value: 'timeline', label: 'Timeline' },
] as const satisfies readonly SegmentedOption<MonitorView>[];

export function MonitorPage({
  tenant,
  customerName,
  initial,
  functionalAreas = [],
}: {
  readonly tenant: Pick<Tenant, 'customerId' | 'productId'>;
  readonly customerName: string;
  readonly initial: InFlightView;
  readonly functionalAreas?: readonly RepositoryFunctionalAreas[];
}) {
  const [stored, setStored] = useStoredString('delivery.monitor-view');
  const shown = monitorViewOf(stored);
  const [range, setRange] = useState<TimelineRange>('24h');
  const [showFinished, setShowFinished] = useState(false);
  const [selected, setSelected] = useState<MonitorItem | null>(null);
  // Selecting here selects in Delivery too: the customer's channel, opened once per customer.
  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    const opened = openDeliveryChannel(tenant.customerId);
    channel.current = opened;
    return () => {
      opened?.close();
      channel.current = null;
    };
  }, [tenant.customerId]);
  const seconds = useNowSeconds(true, 1);
  const nowMs = seconds === null ? Date.parse(initial.generatedAt) : seconds * 1000;
  const finished = shown === 'timeline' && showFinished ? doneFor(range, nowMs) : null;
  const { view, adoptedAt } = useInFlight({
    initial,
    customerId: tenant.customerId,
    productId: tenant.productId,
    done: finished,
    pollMs: MONITOR_POLL_MS,
  });
  const items = openMonitorItems(view);
  const counts = monitorCounts(items);
  const select = (item: MonitorItem): void => {
    setSelected(item);
    postSelect(channel.current, item.id);
  };
  // The peek follows the live read; a CR that left it keeps what was last read of it.
  const peeked =
    selected === null ? null : (items.find((item) => item.id === selected.id) ?? selected);
  const props = { items, view, nowMs, selectedId: selected?.id ?? null, onSelect: select };
  return (
    <div className="flex h-full min-h-0 flex-col bg-card" data-testid="monitor-page">
      <header className="flex shrink-0 flex-wrap items-center gap-3 border-b px-3 py-2">
        <h1 className="text-sm font-semibold">{customerName}</h1>
        <span className="text-xs text-muted-foreground" data-slot="monitor-counts">
          {counts.open} in flight · {counts.yours} waiting on you
        </span>
        <span className="text-xs text-muted-foreground tabular-nums" data-slot="monitor-updated">
          Updated {String(Math.max(0, Math.round((nowMs - adoptedAt) / 1000)))}s ago
        </span>
        <SegmentedControl
          aria-label="Monitor view"
          className="ml-auto"
          options={VIEWS}
          value={shown}
          onValueChange={(next) => {
            setStored(next);
          }}
        />
      </header>
      {view.outage === null && view.unreadable.length === 0 ? null : (
        <div className="flex shrink-0 flex-col gap-2 border-b px-3 py-2">
          {view.outage === null ? null : (
            <OutageLine
              outage={view.outage}
              held={view.items.filter((item) => item.state === 'held').length}
              nowMs={nowMs}
            />
          )}
          <UnreadableChangeRequests crs={view.unreadable} />
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        <div className="min-h-0 min-w-0 flex-1 overflow-auto" data-testid="monitor-scroll">
          {shown === 'matrix' ? <MatrixView {...props} /> : null}
          {shown === 'board' ? <BoardView {...props} /> : null}
          {shown === 'timeline' ? (
            <TimelineView
              bars={timelineBars(view, range, nowMs, showFinished)}
              view={view}
              range={range}
              onRange={setRange}
              showFinished={showFinished}
              onShowFinished={setShowFinished}
              selectedId={props.selectedId}
              onSelect={select}
            />
          ) : null}
          {items.length === 0 && shown !== 'timeline' ? (
            <p className="p-3 text-sm text-muted-foreground">Nothing in flight.</p>
          ) : null}
        </div>
        {peeked === null ? null : (
          <MonitorPeek
            item={peeked}
            work={view.workItems[peeked.workItemId ?? '']}
            nowMs={nowMs}
            outage={view.outage}
            functionalAreas={functionalAreas}
            customerId={tenant.customerId}
            onClose={() => {
              setSelected(null);
            }}
          />
        )}
      </div>
    </div>
  );
}
