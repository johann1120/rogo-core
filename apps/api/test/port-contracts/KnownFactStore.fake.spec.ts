// The known-fact store contract against the in-memory store every spec stands on. The Prisma
// store's run is test/e2e/governance/known-fact-store.contract.e2e.spec.ts.

import { InMemoryKnownFactStore } from '../../src/governance/core/ports/__fakes__/InMemoryKnownFactStore.js';

import { describeKnownFactStoreContract } from './KnownFactStore.contract.js';

describeKnownFactStoreContract('InMemoryKnownFactStore', () =>
  Promise.resolve(new InMemoryKnownFactStore()),
);
