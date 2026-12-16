import { PrismaProductReceipts } from '../../src/product/infrastructure/data/prisma/PrismaProductReceipts.js';
import { canonicalJson } from '../../src/shared/core/domain/content-digest.js';
import { describeProductReceiptsContract } from './ProductReceipts.contract.js';
import { productPrismaStub } from './product-stores.prisma-stub.js';

describeProductReceiptsContract('Prisma client stub', () => {
  const { db } = productPrismaStub();
  return {
    port: new PrismaProductReceipts(db),
    seed: async (receipt) => {
      await db.$transaction(async (tx) => {
        await tx.productReceipt.create({
          data: {
            ...receipt,
            answer: JSON.parse(canonicalJson(receipt.answer)),
            createdAt: new Date(receipt.createdAt),
          },
        });
      });
    },
  };
});
