// The IPreviewLeaseStore contract against its store-backed implementation over the in-memory CR
// store (`CrStorePreviewLeases` on `FakeCrStore`, one-cr-store 6.7) — part of `pnpm check`. The CR
// store's own contract (`CrStore.contract.ts`) runs the leases on Postgres too.

import { randomUUID } from 'node:crypto';

import { TestPreviewLeases } from '../_helpers/store-facts.js';

import { describePreviewLeaseStoreContract } from './PreviewLeaseStore.contract.js';

describePreviewLeaseStoreContract('CrStorePreviewLeases over FakeCrStore', () => {
  let at = Date.parse('2026-10-14T00:00:00.000Z');
  let n = 0;
  const names = new Map<string, { repositoryName: string; number: number }>();
  const port = new TestPreviewLeases(
    (id) => names.get(id) ?? { repositoryName: 'unknown', number: -1 },
    () => new Date(at),
  );
  return Promise.resolve({
    port,
    cr: () => {
      n += 1;
      const changeRequestId = randomUUID();
      const repositoryName = n % 2 === 0 ? 'contract-a' : 'contract-b';
      names.set(changeRequestId, { repositoryName, number: n });
      return Promise.resolve({
        changeRequestId,
        repositoryId: `repo-${repositoryName}`,
        workflowId: `cr-${changeRequestId}`,
        repositoryName,
        number: n,
      });
    },
    elapse: (ms) => {
      at += ms;
      return Promise.resolve();
    },
  });
});
