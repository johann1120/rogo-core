// The ISettingOverrides contract against its fake — part of `pnpm check`. Its Prisma twin is
// test/e2e/platform/setting-overrides.contract.e2e.spec.ts.

import { randomUUID } from 'node:crypto';

import { FakeSettingOverrides } from '../../src/shared/core/ports/__fakes__/FakeSettingOverrides.js';

import { describeSettingOverridesContract } from './SettingOverrides.contract.js';

describeSettingOverridesContract('FakeSettingOverrides', () => {
  const store = new FakeSettingOverrides();
  return Promise.resolve({
    store,
    fresh: () => store,
    withFailingHistory: async (body) => {
      store.beforeHistoryWrite = () => {
        throw new Error('spec: the history cannot be written');
      };
      try {
        return await body(store);
      } finally {
        store.beforeHistoryWrite = null;
      }
    },
    key: (name) => `contract.${name}`,
    customerId: randomUUID(),
    repositoryId: randomUUID(),
  });
});
