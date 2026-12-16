// The ISessionLeaseStore contract against its in-memory store — part of `pnpm check`. The store's
// clock stands in for the database's `now()`; `elapse` moves it.

import { InMemorySessionLeaseStore } from '../../src/agent-execution/core/ports/__fakes__/InMemorySessionLeaseStore.js';

import { describeSessionLeaseStoreContract } from './SessionLeaseStore.contract.js';

describeSessionLeaseStoreContract('InMemorySessionLeaseStore', () => {
  let now = Date.parse('2026-11-01T00:00:00.000Z');
  return Promise.resolve({
    leases: new InMemorySessionLeaseStore(() => now),
    elapse: (ms) => {
      now += ms;
      return Promise.resolve();
    },
  });
});
