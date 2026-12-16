'use client';

// The pane's order (_plans/initiatives-and-epics/detailed-design-stage4.md, 7a "Screens"): what
// its change requests come after and what the work item comes after, with the notes, read from
// `GET /api/work-items/:id/order` beside its change requests; and the order dialog, opened from
// a change request row's chips and Add, or from the properties' Comes after.
//
// Read when the pane opens and whenever the page or the pane reads the work item's change
// requests again (as `usePaneChangedAreas` is), and once more after the dialog saved. Nothing
// polls. While it is read the rows show no Comes after line; when it could not be read the
// properties say so.
//
// The Dispatcher's "Order them" is a link to this pane:
// `/work-items?item=E-3&act=order&cr=<later>&after=<earlier>`. The pane opens with the dialog
// on the later change request and the earlier one picked (a change request, or — when the
// earlier is a work item with no change request yet — the work item's own order, that work
// item picked). The link's words then leave the URL, so a reload does not open it again.

import type {
  WorkItem,
  WorkItemChangeRequestsView,
  WorkItemListRow,
  WorkItemOrderView,
} from '@rogo/api-schemas';
import { useEffect, useEffectEvent, useState } from 'react';

import {
  changeRequestsComeAfter,
  workItemComesAfter,
} from '@/change-requests/components/ComesAfter';
import type { OrderStart } from '@/change-requests/components/OrderDialog';
import { useUrlState } from '@/shared/hooks/useUrlState';
import type { BrowserApi } from '@/shared/lib/browserApi';
import { fetchWorkItemOrder } from '@/work-tracking/lib/workItemsClient';

import type { PaneComesAfter } from './PaneProperties';

/** What the order dialog is open on. */
export type PaneOrderOpen =
  | {
      readonly mode: 'change_request';
      readonly changeRequestId: string;
      readonly start: OrderStart;
    }
  | { readonly mode: 'work_item'; readonly start: OrderStart };

interface Read {
  readonly workItemId: string;
  // What the read was made for: the change requests as the pane last read them.
  readonly for: unknown;
  readonly tick: number;
  readonly order: WorkItemOrderView | null;
}

// The dialog a link opens, when the pane holds what it names: `act=order`, the later change
// request one of the work item's, the earlier one a change request or a work item.
function linkedOpen(
  act: string | null,
  laterId: string | null,
  afterId: string | null,
  view: WorkItemChangeRequestsView | null | undefined,
  allItems: readonly WorkItemListRow[],
): PaneOrderOpen | null {
  if (act !== 'order' || laterId === null || view === null || view === undefined) return null;
  const later = view.changeRequests.find((entry) => entry.changeRequestId === laterId);
  if (later === undefined) return null;
  const pick = afterId === '' ? null : afterId;
  if (pick !== null && allItems.some((item) => item.id === pick)) {
    return { mode: 'work_item', start: { kind: 'add', pick } };
  }
  return { mode: 'change_request', changeRequestId: laterId, start: { kind: 'add', pick } };
}

// A body without the order (a stub, an older api) reads as unread, never as empty.
function isOrder(body: unknown): body is WorkItemOrderView {
  return (
    typeof body === 'object' &&
    body !== null &&
    'changeRequests' in body &&
    Array.isArray(body.changeRequests) &&
    'comesAfter' in body &&
    Array.isArray(body.comesAfter)
  );
}

export type PaneOrder = ReturnType<typeof usePaneOrder>;

export function usePaneOrder({
  api,
  current,
  view,
  fromPage,
  allItems,
  onChanged,
}: {
  readonly api: BrowserApi;
  // The stored work item; null for a new one.
  readonly current: WorkItem | null;
  // Its change requests as the pane shows them: a newer read reads the order too.
  readonly view: WorkItemChangeRequestsView | null;
  // What the page read, for the link: the pane opens on it.
  readonly fromPage: WorkItemChangeRequestsView | null | undefined;
  readonly allItems: readonly WorkItemListRow[];
  // Saved or removed: what to say; the pane reads its change requests again.
  readonly onChanged: (said: string) => void;
}) {
  const url = useUrlState();
  const [read, setRead] = useState<Read | null>(null);
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState<PaneOrderOpen | null>(() =>
    linkedOpen(url.get('act'), url.get('cr'), url.get('after'), fromPage, allItems),
  );
  const workItemId = current?.id ?? null;
  const customerId = current?.customerId ?? null;
  const takesOrder = current !== null && current.kind !== 'initiative';

  useEffect(() => {
    if (!takesOrder || workItemId === null || customerId === null) return;
    const controller = new AbortController();
    fetchWorkItemOrder(api, customerId, workItemId, controller.signal).then(
      (order) => {
        setRead({ workItemId, for: view, tick, order: isOrder(order) ? order : null });
      },
      () => {
        if (!controller.signal.aborted) setRead({ workItemId, for: view, tick, order: null });
      },
    );
    return () => {
      controller.abort();
    };
  }, [api, customerId, workItemId, takesOrder, view, tick]);

  // The link's words leave the URL once the dialog took them.
  const forgetLink = useEffectEvent(() => {
    if (url.get('act') === 'order') {
      url.set({ act: null, cr: null, after: null }, { shallow: true });
    }
  });
  useEffect(() => {
    forgetLink();
  }, []);

  const mine = read !== null && read.workItemId === workItemId;
  const order = mine ? read.order : null;
  // Undefined while the first read is out; null when it failed.
  const known: WorkItemOrderView | null | undefined = mine ? read.order : undefined;
  const comesAfter =
    known === undefined || known === null || workItemId === null
      ? null
      : changeRequestsComeAfter(known, workItemId);

  let properties: PaneComesAfter | null = null;
  if (takesOrder && known !== undefined) {
    properties = {
      items: known === null ? null : workItemComesAfter(known),
      subject: current.displayNumber,
      busy: false,
      onEdit: (afterWorkItemId) => {
        setOpen({ mode: 'work_item', start: { kind: 'edit', afterId: afterWorkItemId } });
      },
      onAdd: () => {
        setOpen({ mode: 'work_item', start: { kind: 'add' } });
      },
    };
  }

  return {
    order,
    open,
    // What the Change requests section takes: the chips on each row, and the dialog's way in.
    section: {
      comesAfter,
      onOrder: takesOrder
        ? (changeRequestId: string, afterId: string | null) => {
            setOpen({
              mode: 'change_request',
              changeRequestId,
              start: afterId === null ? { kind: 'add' } : { kind: 'edit', afterId },
            });
          }
        : undefined,
    },
    properties,
    close: () => {
      setOpen(null);
    },
    // The dialog saved: take the order it answered, read it again anyway, and say so.
    saved: (said: string, answered: WorkItemOrderView | null) => {
      setOpen(null);
      if (answered !== null && workItemId !== null) {
        setRead({ workItemId, for: view, tick, order: answered });
      }
      setTick((was) => was + 1);
      onChanged(said);
    },
  };
}
