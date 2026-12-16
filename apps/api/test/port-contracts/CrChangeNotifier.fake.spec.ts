import { randomUUID } from 'node:crypto';

import type { CrChangedData } from '../../src/change-requests/core/domain/workflow.js';
import { FakeCrChangeNotifier } from '../../src/shared/core/ports/__fakes__/FakeCrChangeNotifier.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';

import { describePortContract } from './CrChangeNotifier.contract.js';

describePortContract('FakeCrChangeNotifier', () => {
  const store = createInMemoryStore();
  const crId = randomUUID();
  const seed = (): void => {
    store.changeRequests.set(crId, {
      id: crId,
      repositoryId: randomUUID(),
      crNumber: 1,
      slug: 'cr-contract',
      title: 'CR contract',
      description: null,
      status: 'design',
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
    });
  };
  seed();
  return Promise.resolve({
    port: new FakeCrChangeNotifier(store),
    crId,
    readRevision: () => Promise.resolve(store.changeRequests.get(crId)?.revision ?? null),
    readChanged: () =>
      Promise.resolve(
        store.publishedEvents
          .filter((e) => e.type === 'cr.changed' && e.changeRequestId === crId)
          .map((e) => ({ data: e.data as unknown as CrChangedData, phaseId: e.phaseId ?? null })),
      ),
    reset: () => {
      store.publishedEvents.length = 0;
      seed();
      return Promise.resolve();
    },
  });
});
