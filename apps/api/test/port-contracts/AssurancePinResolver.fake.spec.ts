// The IAssurancePinResolver contract against the in-memory fake — part of `pnpm check`. Its Prisma
// twin is test/e2e/change-requests/assurance-pin-resolver.contract.e2e.spec.ts.

import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';
import { FakeAssurancePinResolver } from '../../src/shared/core/ports/__fakes__/FakeAssurancePinResolver.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';

import { describeAssurancePinResolverContract } from './AssurancePinResolver.contract.js';

describeAssurancePinResolverContract('FakeAssurancePinResolver', () => {
  const store = createInMemoryStore();
  return Promise.resolve({
    port: new FakeAssurancePinResolver(store),
    seed: (pins) => {
      const [repositoryId, crId] = [randomUUID(), randomUUID()];
      store.repositories.set(repositoryId, {
        id: repositoryId,
        assuranceLevelPin: pins.repository,
      } as never);
      store.changeRequests.set(crId, {
        id: crId,
        repositoryId,
        assuranceLevelPin: pins.cr,
      } as never);
      return Promise.resolve(crId);
    },
    reset: () => {
      store.changeRequests.clear();
      store.repositories.clear();
      return Promise.resolve();
    },
  });
});

// Only the fake can hold a change request whose repository row is gone; the database's foreign key
// keeps the Prisma side from ever being asked.
describe('FakeAssurancePinResolver without the repository row', () => {
  it('offers no pin', async () => {
    const store = createInMemoryStore();
    store.changeRequests.set('cr-1', { id: 'cr-1', repositoryId: 'repo-1' } as never);
    await expect(new FakeAssurancePinResolver(store).resolve('cr-1')).resolves.toBeNull();
  });
});
