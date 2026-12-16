// The shared contracts on the isolated e2e database; only these generated customer ids are removed.
import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { type Prisma, PrismaClient } from '@prisma/client';
import type {
  ProductDatabase,
  ProductTransaction,
} from '../../../src/product/infrastructure/data/prisma/product-write.js';
import type { ProductStoresHarness } from '../../port-contracts/product-stores.harness.js';
import { prismaProductStores } from '../../port-contracts/product-stores.prisma.js';

export function postgresProductStores(): ProductStoresHarness {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      connectionString:
        process.env['E2E_DATABASE_URL'] ??
        'postgresql://rogo:rogo@localhost:19403/rogo?schema=public',
    }),
  });
  const customerId = randomUUID();
  const otherCustomerId = randomUUID();
  let fail = false;
  // A failure after the transaction callback proves PostgreSQL rolls back every staged write,
  // including the command receipt. The next call is an ordinary retry with its original opId.
  const db = {
    $transaction: <T>(
      callback: (tx: ProductTransaction) => Promise<T>,
      options?: { isolationLevel?: Prisma.TransactionIsolationLevel },
    ) =>
      prisma.$transaction(async (tx) => {
        const answer = await callback(tx);
        if (fail) {
          fail = false;
          throw new Error('injected rollback');
        }
        return answer;
      }, options),
  } as ProductDatabase;
  return prismaProductStores(
    db,
    customerId,
    otherCustomerId,
    () => {
      fail = true;
    },
    async () => {
      const where = { customerId: { in: [customerId, otherCustomerId] } };
      await prisma.productWorkArea.deleteMany({ where });
      await prisma.productWorkItem.deleteMany({ where });
      await prisma.productAreaMapping.deleteMany({ where });
      await prisma.productRepository.deleteMany({ where });
      await prisma.productFeatureWorkItem.deleteMany({ where });
      await prisma.productDescription.deleteMany({ where });
      await prisma.productDescriptionRevision.deleteMany({ where });
      await prisma.productNote.deleteMany({ where });
      await prisma.productAttachmentOp.deleteMany({ where });
      await prisma.productReceipt.deleteMany({ where });
      await prisma.productIdea.deleteMany({ where });
      await prisma.productFeature.deleteMany({ where });
      await prisma.productArea.updateMany({ where, data: { parentId: null } });
      await prisma.productArea.deleteMany({ where });
      await prisma.$disconnect();
    },
  );
}
