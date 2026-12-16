// The run-history contract against the store-backed ports (`CrStoreRecordPlacement`,
// `CrStoreRunHistory`, one-cr-store 6.1) over the in-memory CR store — part of `pnpm check`. The
// same ports run over Postgres's CR store in production; the store's own rules are the CR store
// contract's (CrStore.contract.ts, "run history").

import { randomUUID } from 'node:crypto';

import { placeFakeRecord } from '../../src/shared/core/ports/__fakes__/fake-cr-runs.js';
import { fakeUuid } from '../../src/shared/core/ports/__fakes__/store.js';
import { seedRedo } from '../_helpers/store-records.js';
import { storeRuns } from '../_helpers/store-runs.js';

import { describeRunHistoryContract } from './RunHistory.contract.js';

describeRunHistoryContract('CrStoreRunHistory + CrStoreRecordPlacement over FakeCrStore', () => {
  const runs = storeRuns();
  return Promise.resolve({
    placement: runs.placement,
    history: runs.history,
    seedChangeRequest: () => {
      const id = randomUUID();
      runs.store.ensure(id);
      return Promise.resolve(id);
    },
    // A redo of the change request's document (`doc.redos`): a round a redo opened names one.
    seedRedoRequest: (changeRequestId) => {
      const id = randomUUID();
      seedRedo(runs.memory, changeRequestId, id);
      return Promise.resolve(id);
    },
    seedRecord: ({ changeRequestId, activityType, placement, createdAt }) => {
      const id = fakeUuid();
      runs.memory.activityRecords.set(id, {
        id,
        changeRequestId,
        phaseId: null,
        activityType,
        agentId: null,
        status: 'completed',
        attemptNumber: 1,
        maxAttempts: 3,
        inputData: null,
        outputData: null,
        errorMessage: null,
        correlationId: null,
        runId: placement.runId,
        startedAt: createdAt,
        completedAt: createdAt,
        createdAt,
        updatedAt: createdAt,
      });
      placeFakeRecord(runs.memory, id, placement);
      return Promise.resolve(id);
    },
  });
});
