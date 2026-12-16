import { randomUUID } from 'node:crypto';

import { FakeChangeRequestService } from '../../src/shared/core/ports/__fakes__/FakeChangeRequestService.js';
import {
  enqueueFakeExport,
  FakeCrStore,
  removeFakeCrBlobContent,
} from '../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { FakeCrCheckpointWrites } from '../../src/shared/core/ports/__fakes__/FakeCrStoreRecords.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import { crStoreContract } from './CrStore.contract.js';

crStoreContract('fake', () => {
  const store = createInMemoryStore();
  const crs = new FakeChangeRequestService(store);
  const repositoryId = randomUUID();
  const now = new Date();
  store.repositories.set(repositoryId, {
    id: repositoryId,
    projectId: randomUUID(),
    name: 'fixture',
    description: null,
    repoUrl: 'file:///fixture.git',
    defaultBranch: 'main',
    clonePath: null,
    settings: {},
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  return Promise.resolve({
    store: new FakeCrStore(store),
    seed: async () =>
      (await crs.create({ repositoryId, title: 'cr store contract', requirements: 'test' })).id,
    events: (crId) =>
      Promise.resolve(
        store.eventLog
          .filter(
            (row) =>
              row.changeRequestId === crId &&
              (row.eventType === 'cr.fact.changed' || row.eventType === 'cr.state.changed'),
          )
          .map((row) => row.eventId ?? row.id),
      ),
    outbox: (crId) =>
      Promise.resolve(
        store.crOutbox
          .filter((row) => row.crId === crId)
          .toSorted((a, b) => a.version - b.version)
          .map((row) => ({ version: row.version, opId: row.opId })),
      ),
    repositoryOf: (crId) => Promise.resolve(store.changeRequests.get(crId)?.repositoryId ?? ''),
    enqueueExport: (crId, entry) => {
      enqueueFakeExport(store, crId, entry);
      return Promise.resolve();
    },
    inTransaction: (run) => run(null),
    stopColumns: (crId) => {
      const cr = store.changeRequests.get(crId);
      return Promise.resolve({
        stopAfter: cr?.stopAfter ?? null,
        stoppedAt: cr?.stoppedAt ?? null,
        releasedBy: cr?.releasedBy ?? null,
      });
    },
    seedAttempt: (crId) => {
      const id = randomUUID();
      const at = new Date();
      store.activityRecords.set(id, {
        id,
        changeRequestId: crId,
        phaseId: null,
        activityType: 'contract',
        agentId: null,
        status: 'success',
        attemptNumber: 1,
        maxAttempts: 1,
        inputData: null,
        outputData: null,
        errorMessage: null,
        correlationId: null,
        startedAt: at,
        completedAt: at,
        createdAt: at,
        updatedAt: at,
      });
      return Promise.resolve(id);
    },
    checkpoints: new FakeCrCheckpointWrites(store),
    deleteCr: (crId) => {
      store.changeRequests.delete(crId);
      removeFakeCrBlobContent(store, crId);
      return Promise.resolve();
    },
    reset: () => {
      store.changeRequests.clear();
      store.activityRecords.clear();
      store.crProjections.clear();
      store.crDocuments.clear();
      store.crOutbox.length = 0;
      store.crOutboxExports.length = 0;
      store.decisionRevisions.length = 0;
      store.decisionImports.clear();
      store.eventLog.length = 0;
      return Promise.resolve();
    },
  });
});
