// The IntakesInFlight contract over the in-memory intake store — part of
// `pnpm check`. Its Prisma twin is test/e2e/change-requests/intakes-in-flight.contract.e2e.spec.ts.

import { FakeIntakeStore } from '../../src/change-requests/core/cr-intake/ports/__fakes__/FakeIntakeStore.js';

import { describeIntakesInFlightContract } from './IntakesInFlight.contract.js';

describeIntakesInFlightContract('FakeIntakeStore', () => {
  const store = new FakeIntakeStore();
  return Promise.resolve({
    store,
    reset: (workItemIds) => {
      for (const [id, intake] of store.intakes) {
        if (!workItemIds.includes(intake.workItemId)) continue;
        store.intakes.delete(id);
        store.proposalRows.delete(id);
        store.questionRows.delete(id);
        store.decisionRows.delete(id);
        store.commentRows.delete(id);
        store.createdRows.delete(id);
        store.engineDrafts.delete(id);
      }
      return Promise.resolve();
    },
  });
});
