// The two published work item ports' contracts over the in-memory store: the
// reset drops a customer's work items with their links, plans and order rows.

import type { FakeWorkItemStore } from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemStore.js';

import type { WorkItemPortsHarness } from './WorkItemPorts.harness.js';

// Rows of `rows` that `drop` names go, in place.
function dropWhere<T>(rows: T[], drop: (row: T) => boolean): void {
  const kept = rows.filter((row) => !drop(row));
  rows.splice(0, rows.length, ...kept);
}

export function fakeWorkItemPortsHarness(store: FakeWorkItemStore): WorkItemPortsHarness {
  return {
    store,
    reset: (customerIds) => {
      const items = new Set<string>();
      const changeRequests = new Set<string>();
      for (const [id, item] of store.items) {
        if (!customerIds.includes(item.customerId)) continue;
        items.add(id);
        store.items.delete(id);
        store.plans.delete(id);
        for (const [crId, link] of store.links) {
          if (link.workItemId !== id) continue;
          changeRequests.add(crId);
          store.links.delete(crId);
        }
      }
      // The chain (stage 4, 7a): every order row either end of which went.
      dropWhere(
        store.workItemOrderRows,
        (row) => items.has(row.workItemId) || items.has(row.afterWorkItemId),
      );
      dropWhere(
        store.changeRequestOrderRows,
        (row) => changeRequests.has(row.changeRequestId) || changeRequests.has(row.afterId),
      );
      for (const [key, receipt] of store.createReceipts)
        if (customerIds.includes(receipt.answer.customerId)) store.createReceipts.delete(key);
      for (const customerId of customerIds) store.counters.delete(customerId);
      return Promise.resolve();
    },
  };
}
