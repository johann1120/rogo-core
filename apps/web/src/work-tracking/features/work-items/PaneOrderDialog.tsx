'use client';

// The order dialog as the pane opens it (stage 4, 7a): on one of its change requests, a draft,
// with where it is ("E-3, ledgerly-api") and its readiness; or on the work item itself, with the
// customer's work items to pick from. What it saved goes back to `usePaneOrder`.

import type { WorkItem, WorkItemChangeRequestsView, WorkItemListRow } from '@rogo/api-schemas';

import { OrderDialog, type OrderSubject } from '@/change-requests/components/OrderDialog';

import type { PaneOrder } from './usePaneOrder';

export function PaneOrderDialog({
  order,
  current,
  view,
  allItems,
}: {
  readonly order: PaneOrder;
  readonly current: WorkItem | null;
  readonly view: WorkItemChangeRequestsView | null;
  readonly allItems: readonly WorkItemListRow[];
}) {
  const { open } = order;
  if (open === null || current === null) return null;
  let subject: OrderSubject;
  if (open.mode === 'change_request') {
    const entry = view?.changeRequests.find((e) => e.changeRequestId === open.changeRequestId);
    if (entry === undefined) return null;
    const { summary } = entry;
    subject = {
      kind: 'change_request',
      id: summary.id,
      displayNumber: summary.displayNumber,
      title: summary.title,
      status: summary.status,
      context: `${current.displayNumber}, ${summary.repositoryName}`,
      readiness: entry.readiness,
    };
  } else {
    subject = {
      kind: 'work_item',
      id: current.id,
      displayNumber: current.displayNumber,
      title: current.title,
      workItemKind: current.kind,
    };
  }
  return (
    <OrderDialog
      customerId={current.customerId}
      workItemId={current.id}
      subject={subject}
      order={order.order}
      start={open.start}
      workItems={allItems}
      onClose={order.close}
      onSaved={({ said, view: answered }) => {
        order.saved(said, answered);
      }}
    />
  );
}
