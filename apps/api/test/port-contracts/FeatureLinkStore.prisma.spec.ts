import { randomUUID } from 'node:crypto';
import {
  describeFeatureLinkStoreContract,
  describeProductAreaLinkStoreContract,
} from './FeatureLinkStore.contract.js';
import { prismaProductStores } from './product-stores.prisma.js';
import { productPrismaStub } from './product-stores.prisma-stub.js';

describeFeatureLinkStoreContract('Prisma client stub', () => {
  const stub = productPrismaStub();
  return prismaProductStores(stub.db, randomUUID(), randomUUID(), () => {
    stub.failNextCommit();
  });
});

import { expect, it } from 'vitest';

it('persists a nullable feature tombstone and filters it out of linked-work queries', async () => {
  const stub = productPrismaStub();
  const h = prismaProductStores(stub.db, randomUUID(), randomUUID(), () => {
    stub.failNextCommit();
  });
  const workItemId = randomUUID();
  const link = await h.links.set({
    customerId: h.customerId,
    opId: randomUUID(),
    by: 'person:a',
    workItemId,
    featureId: null,
    baseVersion: 0,
  });
  expect(link.version).toBe(1);
  expect(typeof link.linkedAt).toBe('string');
  await h.links.all(h.customerId);
  expect(stub.queries).toContainEqual(
    expect.objectContaining({
      model: 'productFeatureWorkItem',
      method: 'upsert',
      args: expect.objectContaining({
        where: { workItemId },
        create: expect.objectContaining({ workItemId, featureId: null, version: 1 }),
      }),
    }),
  );
  expect(stub.queries).toContainEqual(
    expect.objectContaining({
      model: 'productFeatureWorkItem',
      method: 'findMany',
      args: { where: { customerId: h.customerId, featureId: { not: null } } },
    }),
  );
});

describeProductAreaLinkStoreContract('Prisma client stub', () => {
  const stub = productPrismaStub();
  return prismaProductStores(stub.db, randomUUID(), randomUUID(), () => {
    stub.failNextCommit();
  });
});
