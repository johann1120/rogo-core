import { randomUUID } from 'node:crypto';
import { PrismaAttachmentOps } from '../../src/product/infrastructure/data/prisma/PrismaAttachmentOps.js';
import { describeAttachmentOpsContract } from './AttachmentOps.contract.js';
import { productPrismaStub } from './product-stores.prisma-stub.js';

describeAttachmentOpsContract('Prisma client stub', () => {
  const { db } = productPrismaStub();
  return {
    port: new PrismaAttachmentOps(db),
    seed: async (row) => {
      await db.$transaction(async (tx) => {
        await tx.productAttachmentOp.create({
          data: {
            ...row,
            createdAt: new Date(row.createdAt),
            doneAt: row.doneAt === null ? null : new Date(row.doneAt),
          },
        });
      });
    },
    feature: async (customerId, id, exists) => {
      await db.$transaction(async (tx) => {
        await (exists
          ? tx.productFeature.create({
              data: {
                areaId: randomUUID(),
                id,
                customerId,
                productId: randomUUID(),
                projectId: randomUUID(),
                title: 'Contract',
              },
            })
          : tx.productFeature.deleteMany({ where: { customerId, id } }));
      });
    },
  };
});
