// The proposed work items' store contract over the fake — part of `pnpm check`. Its Prisma twin is
// test/e2e/work-tracking/work-item-proposal-store.contract.e2e.spec.ts.

import { InMemorySignalOutbox } from '../../src/platform/core/agent-signals/__fakes__/InMemorySignalOutbox.js';
import { FakeWorkItemProposalStore } from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemProposalStore.js';

import { describeWorkItemProposalStoreContract } from './WorkItemProposalStore.contract.js';

describeWorkItemProposalStoreContract('FakeWorkItemProposalStore', () => {
  const outbox = new InMemorySignalOutbox();
  const store = new FakeWorkItemProposalStore(outbox);
  return Promise.resolve({
    store,
    outbox,
    reset: (ids) => {
      for (const id of ids) store.proposals.delete(id);
      const kept = outbox.rows.filter((r) => !ids.includes(r.subject.id));
      outbox.rows.splice(0, outbox.rows.length, ...kept);
      return Promise.resolve();
    },
  });
});
