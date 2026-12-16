// The IIntakeStore contract against the in-memory fake — part of
// `pnpm check`. Its Prisma twin is test/e2e/change-requests/intake-store.contract.e2e.spec.ts.

import { FakeIntakeStore } from '../../src/change-requests/core/cr-intake/ports/__fakes__/FakeIntakeStore.js';

import { describeIntakeStoreContract } from './IntakeStore.contract.js';

describeIntakeStoreContract('FakeIntakeStore', () => {
  const port = new FakeIntakeStore();
  return Promise.resolve({
    port,
    reset: (workItemIds) => {
      for (const [id, intake] of port.intakes) {
        if (!workItemIds.includes(intake.workItemId)) continue;
        port.intakes.delete(id);
        port.proposalRows.delete(id);
        port.questionRows.delete(id);
        port.decisionRows.delete(id);
        port.commentRows.delete(id);
        port.createdRows.delete(id);
        port.engineDrafts.delete(id);
      }
      return Promise.resolve();
    },
  });
});
