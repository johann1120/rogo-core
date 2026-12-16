// The IWorkItemStore contract against the in-memory fake — part of
// `pnpm check`. Its Prisma twin is test/e2e/work-tracking/work-item-store.contract.e2e.spec.ts.
// The CRs the guarded completion reads are a fake CR workflow's, handed to the store.

import { randomUUID } from 'node:crypto';

import { FakeChangeRequestGateway } from '../../src/shared/core/ports/__fakes__/FakeChangeRequestGateway.js';
import { FakeWorkItemStore } from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemStore.js';

import { describeWorkItemStoreContract } from './WorkItemStore.contract.js';

describeWorkItemStoreContract('FakeWorkItemStore', () => {
  const changeRequests = new FakeChangeRequestGateway();
  const port = new FakeWorkItemStore(undefined, changeRequests);
  return Promise.resolve({
    port,
    reset: (customerIds) => {
      for (const [id, item] of port.items) {
        if (!customerIds.includes(item.customerId)) continue;
        port.items.delete(id);
        for (const [crId, link] of port.links) {
          if (link.workItemId === id) port.links.delete(crId);
        }
      }
      for (const customerId of customerIds) port.counters.delete(customerId);
      return Promise.resolve();
    },
    changeRequest: (status) => {
      const summary = changeRequests.seed({ repositoryId: randomUUID(), status });
      return Promise.resolve({ id: summary.id, repositoryId: summary.repositoryId });
    },
    setChangeRequestStatus: (id, status) => {
      changeRequests.setStatus(id, status);
      return Promise.resolve();
    },
  });
});
