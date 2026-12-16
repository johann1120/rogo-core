import { InMemoryPlanFilingStore } from '../../src/product/core/ports/__fakes__/InMemoryPlanFilingStore.js';
import { describePlanFilingStoreContract } from './PlanFilingStore.contract.js';

describePlanFilingStoreContract('in memory', () => {
  const port = new InMemoryPlanFilingStore();
  return {
    port,
    seedLegacy: (record) => {
      port.records.set(
        JSON.stringify([record.customerId, record.repositoryId, record.planPath, record.digest]),
        structuredClone(record),
      );
      return Promise.resolve();
    },
  };
});
