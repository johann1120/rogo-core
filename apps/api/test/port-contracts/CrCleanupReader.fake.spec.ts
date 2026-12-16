// The CrCleanupReader contract against the in-memory fake — part of `pnpm check`. Its Prisma twin
// is test/e2e/change-requests/cr-cleanup-reader.contract.e2e.spec.ts.

import { randomUUID } from 'node:crypto';

import { FakeCrCleanupReader } from '../../src/change-requests/core/ports/__fakes__/FakeCrCleanupReader.js';

import { describeCrCleanupReaderContract, INITIAL_FAILURE_AT } from './CrCleanupReader.contract.js';

describeCrCleanupReaderContract('FakeCrCleanupReader', () => {
  const fake = new FakeCrCleanupReader();
  const repositoryId = randomUUID();
  let crNumber = 0;
  return Promise.resolve({
    port: fake,
    seed: (status, worktreePath) => {
      crNumber += 1;
      const row = fake.add({
        id: randomUUID(),
        repositoryId,
        repoName: 'app',
        crNumber,
        slug: `contract-${String(crNumber)}`,
        status,
        worktreePath,
        featureBranchName: worktreePath === null ? null : `feature/cr-${String(crNumber)}`,
        failedAt: status === 'failed' ? INITIAL_FAILURE_AT : null,
        cancelledAt: status === 'cancelled' ? INITIAL_FAILURE_AT : null,
      });
      return Promise.resolve(row);
    },
    transition: (crId, toStatus, at) => {
      fake.transition(crId, toStatus, at);
      return Promise.resolve();
    },
    // The fake keeps no edit time; nothing it reads could move.
    edit: () => Promise.resolve(),
    setWorkflow: (crId, state) => {
      fake.workflows.set(crId, state);
    },
  });
});
