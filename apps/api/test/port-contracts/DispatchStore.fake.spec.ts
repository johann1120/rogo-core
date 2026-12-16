// The IDispatchStore contract (permissions, merges seen, pauses) against its fake — part of
// `pnpm check`. Its Prisma twin is test/e2e/dispatch/dispatch-store.contract.e2e.spec.ts.

import { randomUUID } from 'node:crypto';
import { FakeDispatchStore } from '../../src/dispatch/core/ports/__fakes__/FakeDispatchStore.js';
import { DISPATCH_ACTS } from '../../src/platform/core/domain/settings/dispatcher.js';
import { FakeSettingOverrides } from '../../src/shared/core/ports/__fakes__/FakeSettingOverrides.js';

import { describeDispatchStoreContract } from './DispatchStore.contract.js';

// The switch's override is written to fake overrides, as `_setup.ts` wires it (6.1).
describeDispatchStoreContract('FakeDispatchStore', () => {
  const overrides = new FakeSettingOverrides();
  const port = new FakeDispatchStore(undefined, {
    onActs: (customerId, acts, by) => {
      const at = { level: 'customer', id: customerId } as const;
      return acts === null
        ? overrides.reset(DISPATCH_ACTS.key, at, by)
        : overrides.set(DISPATCH_ACTS.key, at, acts, by);
    },
  });
  return Promise.resolve({ port, customer: () => randomUUID() });
});
