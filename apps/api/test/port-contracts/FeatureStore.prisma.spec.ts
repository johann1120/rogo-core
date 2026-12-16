import { randomUUID } from 'node:crypto';
import { describeFeatureStoreContract } from './FeatureStore.contract.js';
import { prismaProductStores } from './product-stores.prisma.js';
import { productPrismaStub } from './product-stores.prisma-stub.js';

describeFeatureStoreContract('Prisma client stub', () => {
  const stub = productPrismaStub();
  return prismaProductStores(stub.db, randomUUID(), randomUUID(), () => {
    stub.failNextCommit();
  });
});

import { expect, it } from 'vitest';
import { PrismaFeatureStore } from '../../src/product/infrastructure/data/prisma/PrismaFeatureStore.js';

it('maps customer-scoped feature reads and archived filters into Prisma queries', async () => {
  const stub = productPrismaStub();
  const port = new PrismaFeatureStore(stub.db);
  const customerId = randomUUID();
  const projectId = randomUUID();
  const row = await port.create({
    customerId,
    projectId,
    productId: randomUUID(),
    title: 'Feature',
    by: 'person:a',
    opId: randomUUID(),
  });
  expect(typeof row.createdAt).toBe('string');
  await port.get(customerId, row.id);
  await port.list(customerId, { projectId });
  expect(stub.queries).toContainEqual(
    expect.objectContaining({
      model: 'productFeature',
      method: 'findFirst',
      args: { where: { customerId, id: row.id } },
    }),
  );
  expect(stub.queries).toContainEqual(
    expect.objectContaining({
      model: 'productFeature',
      method: 'findMany',
      args: {
        where: { customerId, projectId, archivedAt: null },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      },
    }),
  );
  const create = stub.queries.find(
    (query) => query.model === 'productFeature' && query.method === 'create',
  );
  const receipt = stub.queries.find(
    (query) => query.model === 'productReceipt' && query.method === 'create',
  );
  expect(create?.transaction).toBe(receipt?.transaction);
});
