// The IArtifactPersister contract against the in-memory fake — part of
// `pnpm check`. Its Prisma twin is test/e2e/change-requests/artifact-persister.contract.e2e.spec.ts.

import { randomUUID } from 'node:crypto';

import { FakeArtifactPersister } from '../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';

import { describePortContract } from './ArtifactPersister.contract.js';

describePortContract('FakeArtifactPersister', () => {
  const store = createInMemoryStore();
  return Promise.resolve({
    port: new FakeArtifactPersister(store),
    seedRecord: (outputData) => {
      const id = randomUUID();
      store.activityRecords.set(id, {
        id,
        changeRequestId: randomUUID(),
        phaseId: null,
        activityType: 'solution_architect',
        agentId: null,
        status: 'waiting',
        attemptNumber: 1,
        maxAttempts: 3,
        inputData: null,
        outputData,
        errorMessage: null,
        correlationId: 'port-contract',
        deliveredSha: null,
        startedAt: new Date(),
        completedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      return Promise.resolve(id);
    },
    readRecord: (id) => {
      const row = store.activityRecords.get(id);
      if (!row) return Promise.reject(new Error(`record ${id} missing`));
      return Promise.resolve({
        outputData: row.outputData,
        inputData: row.inputData,
        status: row.status,
        deliveredSha: row.deliveredSha ?? null,
      });
    },
    reset: () => {
      store.activityRecords.clear();
      return Promise.resolve();
    },
  });
});
