import { randomUUID } from 'node:crypto';
import { InMemoryOrgWrites } from '../../src/organization/core/ports/__fakes__/InMemoryOrgWrites.js';
import type { Product } from '../../src/shared/core/domain/types.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import { describeOrgWritesContract } from './OrgWrites.contract.js';

describeOrgWritesContract('fake', () => {
  const store = createInMemoryStore();
  const customerId = randomUUID(),
    productId = randomUUID(),
    otherProductId = randomUUID();
  for (const [id, owner] of [
    [productId, customerId],
    [otherProductId, randomUUID()],
  ] as const)
    store.products.set(id, { id, customerId: owner } as Product);
  return { port: new InMemoryOrgWrites(store), customerId, productId, otherProductId };
});
