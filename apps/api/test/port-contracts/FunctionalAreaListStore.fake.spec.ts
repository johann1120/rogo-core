// The functional area list's contract on the store-backed port (one-cr-store 6.4) over the
// in-memory CR store: the revisions in `doc.areaListRevisions`, the projection written onto the
// change request's row by the store's own write. A change request with no CR row is refused, as
// the foreign key refused it; deleting the change request takes its document.

import { randomUUID } from 'node:crypto';

import { CrStoreFunctionalAreaList } from '../../src/change-requests/core/cr-store-facts/area-list.js';
import {
  createFakeCrDocument,
  FakeCrStore,
} from '../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { nextFakeAreaListTime } from '../../src/shared/core/ports/__fakes__/FakeCrStoreRecords.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';

import { describePortContract } from './FunctionalAreaListStore.contract.js';

describePortContract('CR store (fake)', () => {
  const memory = createInMemoryStore();
  const store = new FakeCrStore(memory);
  const port = new CrStoreFunctionalAreaList(
    () => store,
    () => nextFakeAreaListTime(memory),
  );
  return Promise.resolve({
    port,
    seed: (metadata) => {
      const id = randomUUID();
      memory.changeRequests.set(id, {
        id,
        repositoryId: randomUUID(),
        crNumber: 1,
        slug: 'cr-contract',
        title: 'CR contract',
        description: null,
        status: 'draft',
        targetBranch: 'develop',
        autoMerge: true,
        featureBranchName: null,
        worktreePath: null,
        kind: null,
        prUrl: null,
        createdBy: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        revision: 0,
        ...(metadata !== undefined && { metadata }),
      });
      createFakeCrDocument(memory, id, { generation: 0, status: 'draft' });
      return Promise.resolve(id);
    },
    readMetadata: (id) => Promise.resolve(memory.changeRequests.get(id)?.metadata ?? null),
    deleteChangeRequest: (id) => {
      memory.changeRequests.delete(id);
      // The CR store row's cascade, as the fake has it.
      memory.crDocuments.delete(id);
      return Promise.resolve();
    },
    reset: () => {
      memory.changeRequests.clear();
      memory.crDocuments.clear();
      return Promise.resolve();
    },
  });
});
