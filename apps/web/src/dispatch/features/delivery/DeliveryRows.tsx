'use client';
import type { InFlightReadyWorkItem, InFlightView, ProductWorkSummary } from '@rogo/api-schemas';
import { type FindingMarkProps, FindingMarks } from '@/dispatch/components/FindingMark';
import type { DeliveryItem } from '@/dispatch/lib/deliverySections';
import { formatAgo, itemName, msSince, rowWords } from '@/dispatch/lib/inFlightWords';
import { Button } from '@/shared/components/ui/button';
import { OfferedActions } from '@/shared/components/ui/offered-actions';
import { useOffers } from '@/shared/hooks/useOffers';
import { useBrowserApi } from '@/shared/lib/browserApi';
import { dotClassOf } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

const OUTCOME_WORDS = {
  merged: 'Merged',
  completed_unmerged: 'Completed, merge unconfirmed',
  failed: 'Failed',
  cancelled: 'Cancelled',
} as const;
export function DeliveryRow({
  item,
  view,
  nowMs,
  selected,
  onOpen,
  marks,
  onActed,
}: {
  readonly item: DeliveryItem;
  readonly view: InFlightView;
  readonly nowMs: number;
  readonly selected: boolean;
  readonly onOpen: (id: string) => void;
  readonly marks?: readonly FindingMarkProps[];
  readonly onActed: () => void;
}) {
  if (item.type === 'work_item_ready')
    return <ReadyRow item={item} customerId={view.customerId} onActed={onActed} />;
  const history = 'outcome' in item && 'terminalAt' in item;
  const work =
    ('workItem' in item ? item.workItem : null) ??
    (item.workItemId === null ? null : view.workItems[item.workItemId]);
  const { number, title } = itemName(item, work);
  const words = history ? null : rowWords(item, nowMs, view.outage);
  const progressText = history
    ? `${OUTCOME_WORDS[item.outcome]} · ${formatAgo(msSince(item.terminalAt, nowMs))}`
    : [words?.l1, words?.l2].filter(Boolean).join(' — ');
  const stopped =
    !history && item.type === 'change_request' && item.stop?.stoppedAt != null
      ? (item.stop.explanation?.explanation ?? null)
      : null;
  const detail = [
    `${number} ${title}`,
    work == null ? null : `${work.displayNumber} ${work.title}`,
    progressText,
    stopped,
    ...(marks ?? []).map((mark) => mark.why),
  ]
    .filter(Boolean)
    .join('\n');
  const finished = history || item.state === 'done';
  return (
    <li
      data-slot="delivery-row"
      data-row-key={item.id}
      className={cn('flex min-w-0 items-start', selected && 'bg-accent/10')}
    >
      <Button
        variant="ghost"
        className="group/row h-auto min-w-0 flex-1 justify-start gap-2 whitespace-normal rounded-none px-3 py-1.5 text-left"
        title={detail}
        aria-pressed={selected}
        onClick={() => {
          onOpen(item.id);
        }}
      >
        <span
          aria-hidden="true"
          data-slot="delivery-row-dot"
          className={cn('mt-1', dotClassOf(item))}
        />
        <span
          data-slot="delivery-row-title"
          className={cn(
            'min-w-0 flex-1 line-clamp-2 text-xs leading-4 font-medium group-focus/row:line-clamp-none group-focus/row:break-words',
            finished && 'text-muted-foreground',
          )}
        >
          <span className="text-muted-foreground tabular-nums">{number}</span> {title}
        </span>
      </Button>
      <FindingMarks marks={marks ?? []} className="mt-1.5 mr-2" />
    </li>
  );
}
function ReadyRow({
  item,
  customerId,
  onActed,
}: {
  readonly item: InFlightReadyWorkItem;
  readonly customerId: string;
  readonly onActed: () => void;
}) {
  const api = useBrowserApi();
  const actions = useOffers(api, { type: 'work_item', id: `${customerId}:${item.id}` }, item.since);
  return (
    <li
      data-slot="delivery-row"
      data-row-key={item.id}
      className="flex min-w-0 flex-col gap-2 px-3 py-1.5"
    >
      <span className="flex min-w-0 items-start gap-2">
        <span aria-hidden="true" className={cn('mt-1', dotClassOf(item))} />
        <a
          className="min-w-0 flex-1 line-clamp-2 text-xs leading-4 font-medium text-info hover:underline focus:line-clamp-none focus:break-words"
          href={item.href}
          title={`${item.displayNumber} ${item.title}`}
        >
          {item.displayNumber} {item.title}
        </a>
      </span>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <OfferedActions offers={actions.offers ?? []} onAct={actions.act} onDone={onActed} />
      </div>
    </li>
  );
}
export function DraftWorkRow({ item }: { readonly item: ProductWorkSummary }) {
  return (
    <li data-slot="delivery-row" className="flex min-w-0 items-start gap-2 px-3 py-1.5">
      <span aria-hidden="true" className={cn('mt-1', dotClassOf({ state: 'queued' }))} />
      <a
        className="min-w-0 flex-1 line-clamp-2 text-xs leading-4 font-medium hover:underline focus:line-clamp-none focus:break-words"
        title={`${item.displayNumber} ${item.title}\nNo change request yet`}
        href={`/work-items?item=${encodeURIComponent(item.displayNumber)}`}
      >
        {item.displayNumber} {item.title}
      </a>
    </li>
  );
}
