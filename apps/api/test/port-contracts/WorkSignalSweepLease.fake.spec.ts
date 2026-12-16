// The WorkSignalSweepLease contract against its fake — part of `pnpm check`. Its Postgres twin is
// test/e2e/work-tracking/work-signal-sweep-lease.contract.e2e.spec.ts.

import { InMemoryWorkSignalSweepLease } from '../../src/work-tracking/core/agent-interface/__fakes__/InMemoryWorkSignalSweepLease.js';

import { describeWorkSignalSweepLeaseContract } from './WorkSignalSweepLease.contract.js';

describeWorkSignalSweepLeaseContract('InMemoryWorkSignalSweepLease', () => {
  let at = Date.parse('2026-10-15T00:00:00.000Z');
  return Promise.resolve({
    fresh: () => Promise.resolve(new InMemoryWorkSignalSweepLease(() => at)),
    elapse: (ms) => {
      at += ms;
      return Promise.resolve();
    },
  });
});
