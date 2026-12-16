// The ISubscriptionStore contract against its fake — part of `pnpm check`. Its Prisma twin is
// test/e2e/models/subscription-store.contract.e2e.spec.ts.

import type { HarnessId } from '../../src/agent-execution/core/domain/execution-profile.js';
import { FakeSubscriptionStore } from '../../src/shared/core/ports/__fakes__/FakeSubscriptionStore.js';

import { describeSubscriptionStoreContract } from './SubscriptionStore.contract.js';

describeSubscriptionStoreContract('FakeSubscriptionStore', () => {
  let at = Date.parse('2026-10-03T00:00:00.000Z');
  let n = 0;
  return Promise.resolve({
    port: new FakeSubscriptionStore(() => new Date(at)),
    harness: () => {
      n += 1;
      return `contract_${String(n)}` as HarnessId;
    },
    elapse: (ms) => {
      at += ms;
      return Promise.resolve();
    },
  });
});
