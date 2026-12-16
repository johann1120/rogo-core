import { randomUUID } from 'node:crypto';
import { describeIdeaStoreContract } from './IdeaStore.contract.js';
import { prismaProductStores } from './product-stores.prisma.js';
import { productPrismaStub } from './product-stores.prisma-stub.js';

describeIdeaStoreContract('Prisma client stub', () => {
  const stub = productPrismaStub();
  return prismaProductStores(stub.db, randomUUID(), randomUUID(), () => {
    stub.failNextCommit();
  });
});

import { expect, it } from 'vitest';

it('queues relinking and records conversion and receipt in the feature creation transaction', async () => {
  const stub = productPrismaStub();
  const h = prismaProductStores(stub.db, randomUUID(), randomUUID(), () => {
    stub.failNextCommit();
  });
  const idea = await h.ideas.create({
    customerId: h.customerId,
    opId: randomUUID(),
    by: 'person:a',
    projectId: randomUUID(),
    productId: randomUUID(),
    title: 'Idea',
  });
  await h.ideas.convertIdea({
    customerId: h.customerId,
    opId: randomUUID(),
    by: 'person:a',
    id: idea.id,
    baseVersion: 1,
  });
  const feature = stub.queries.find(
    (query) => query.model === 'productFeature' && query.method === 'create',
  );
  const transaction = stub.queries.filter((query) => query.transaction === feature?.transaction);
  expect(transaction).toContainEqual(
    expect.objectContaining({
      model: 'productIdea',
      method: 'update',
      args: expect.objectContaining({
        where: { id: idea.id },
        data: expect.objectContaining({ version: { increment: 1 } }),
      }),
    }),
  );
  expect(transaction).toContainEqual(
    expect.objectContaining({
      model: 'productAttachmentOp',
      method: 'create',
      args: {
        data: expect.objectContaining({
          op: 'relink',
          fromKind: 'idea',
          fromId: idea.id,
          toKind: 'feature',
        }),
      },
    }),
  );
  expect(transaction).toContainEqual(
    expect.objectContaining({ model: 'productReceipt', method: 'create' }),
  );
});
