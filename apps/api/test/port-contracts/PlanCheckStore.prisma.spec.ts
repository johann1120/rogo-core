import type { Prisma } from '@prisma/client';
import { PrismaPlanCheckStore } from '../../src/product/infrastructure/data/prisma/PrismaPlanCheckStore.js';
import { describePlanCheckStoreContract } from './PlanCheckStore.contract.js';
import { productPrismaStub } from './product-stores.prisma-stub.js';

describePlanCheckStoreContract('Prisma client stub', () => {
  const { db } = productPrismaStub();
  return {
    port: new PrismaPlanCheckStore(db),
    seedLegacy: async (record) => {
      await db.$transaction(async (tx) => {
        await tx.productPlanCheck.create({
          data: {
            customerId: record.customerId,
            repositoryId: record.repositoryId,
            planPath: record.planPath,
            digest: record.digest,
            contextDigest: record.contextDigest,
            id: record.id,
            createdAt: new Date(record.createdAt),
            formatVersion: 1,
            grid: structuredClone(record.raw.grid) as Prisma.InputJsonValue,
            edges: structuredClone(record.raw.edges) as Prisma.InputJsonValue,
            result: structuredClone(record.raw.result) as Prisma.InputJsonValue,
          },
        });
      });
    },
  };
});
