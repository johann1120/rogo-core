import type { Prisma } from '@prisma/client';
import { PrismaPlanFilingStore } from '../../src/product/infrastructure/data/prisma/PrismaPlanFilingStore.js';
import { describePlanFilingStoreContract } from './PlanFilingStore.contract.js';
import { productPrismaStub } from './product-stores.prisma-stub.js';

describePlanFilingStoreContract('Prisma client stub', () => {
  const { db } = productPrismaStub();
  return {
    port: new PrismaPlanFilingStore(db),
    seedLegacy: async (record) => {
      await db.$transaction(async (tx) => {
        const data = {
          customerId: record.customerId,
          repositoryId: record.repositoryId,
          planPath: record.planPath,
          digest: record.digest,
          checkId: record.checkId,
          by: record.by,
          formatVersion: 1,
          status: record.status,
          ...(record.filed === null
            ? {}
            : { filed: structuredClone(record.filed) as Prisma.InputJsonValue }),
          createdAt: new Date(record.createdAt),
          filedAt: record.filedAt === null ? null : new Date(record.filedAt),
        };
        await tx.productPlanFiling.upsert({
          where: { id: record.id },
          create: { id: record.id, ...data },
          update: data,
        });
      });
    },
  };
});
