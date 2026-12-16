// The IHostedSessionStore contract against the in-memory store — part of `pnpm check`. Its anchor
// writes are fenced by an `InMemorySessionLeaseStore` on one clock with the store's own.

import { InMemorySessionLeaseStore } from '../../src/agent-execution/core/ports/__fakes__/InMemorySessionLeaseStore.js';
import { InMemoryHostedSessionStore } from '../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';

import { describeHostedSessionStoreContract } from './HostedSessionStore.contract.js';

describeHostedSessionStoreContract('InMemoryHostedSessionStore', () => {
  let now = Date.parse('2026-11-01T00:00:00.000Z');
  const leases = new InMemorySessionLeaseStore(() => now);
  return Promise.resolve({
    store: new InMemoryHostedSessionStore(
      () => leases,
      () => new Date(now),
    ),
    leases,
    elapse: (ms) => {
      now += ms;
      return Promise.resolve();
    },
  });
});
