import { InMemoryPlanCheckStore } from '../../src/product/core/ports/__fakes__/InMemoryPlanCheckStore.js';
import { describePlanCheckStoreContract } from './PlanCheckStore.contract.js';

describePlanCheckStoreContract('in memory', () => {
  const port = new InMemoryPlanCheckStore();
  return {
    port,
    seedLegacy: (record) => {
      port.records.set(
        JSON.stringify([
          record.customerId,
          record.repositoryId,
          record.planPath,
          record.digest,
          record.contextDigest,
        ]),
        structuredClone(record),
      );
      return Promise.resolve();
    },
  };
});
