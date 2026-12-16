import { randomUUID } from 'node:crypto';
import { CrStoreEvidence } from '../../src/change-requests/core/state/cr-store-evidence.js';
import { FakeChangeRequestService } from '../../src/shared/core/ports/__fakes__/FakeChangeRequestService.js';
import { FakeCrStateProjection } from '../../src/shared/core/ports/__fakes__/FakeCrStateProjection.js';
import { FakeCrStore } from '../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import { projectionContract } from './CrStateProjection.contract.js';

projectionContract('fake', () => {
  const store = createInMemoryStore();
  const port = new FakeCrStateProjection(store);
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
    writer: port,
    reader: port,
    // Evidence through the CR store over the same world (one-cr-store 6.6).
    evidence: new CrStoreEvidence(() => new FakeCrStore(store)),
    seed: async () => {
      const cr = await crs.create({
        repositoryId,
        title: 'projection contract',
        requirements: 'test',
      });
      const projection = await port.read(cr.id);
      if (projection === null) throw new Error('creation did not initialize projection');
      return projection.state;
    },
    claim: (id) => {
      const row = store.changeRequests.get(id);
      if (row === undefined) throw new Error('missing draft fixture');
      store.changeRequests.set(id, { ...row, startedBy: 'starter' });
      return Promise.resolve();
    },
    status: (id) => Promise.resolve(store.changeRequests.get(id)?.status ?? null),
    events: (id) =>
      Promise.resolve(
        store.eventLog
          .filter((row) => row.changeRequestId === id && row.eventType === 'cr.state.changed')
          .map((row) => ({ id: row.eventId ?? row.id, data: row.eventData })),
      ),
    reset: () => {
      store.changeRequests.clear();
      store.crProjections.clear();
      store.crDocuments.clear();
      store.crOutbox.length = 0;
      store.crEvidenceContents.clear();
      store.eventLog.length = 0;
      return Promise.resolve();
    },
  });
});
