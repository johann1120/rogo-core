// The IFrozenSettings contract against its fake — part of `pnpm check`. Its Prisma twin is
// test/e2e/platform/frozen-settings.contract.e2e.spec.ts.

import { randomUUID } from 'node:crypto';

import { FakeFrozenSettings } from '../../src/shared/core/ports/__fakes__/FakeFrozenSettings.js';

import { describeFrozenSettingsContract } from './FrozenSettings.contract.js';

describeFrozenSettingsContract('FakeFrozenSettings', () => {
  const changeRequests = new Set<string>();
  const store = new FakeFrozenSettings({ changeRequestExists: (id) => changeRequests.has(id) });
  return Promise.resolve({
    store,
    fresh: () => store,
    seedChangeRequest: () => {
      const id = randomUUID();
      changeRequests.add(id);
      return Promise.resolve(id);
    },
  });
});
