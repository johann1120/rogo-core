// Real PostgreSQL contract, run explicitly outside the kept e2e smoke set.
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import type {
  DescriptionRestore,
  DescriptionWrite,
} from '../../../src/product/core/ports/DescriptionStore.port.js';
import { PrismaDescriptionStore } from '../../../src/product/infrastructure/data/prisma/PrismaDescriptionStore.js';
import { describeDescriptionStoreContract } from '../../port-contracts/DescriptionStore.contract.js';

describeDescriptionStoreContract('PrismaDescriptionStore (PostgreSQL)', () => {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      connectionString:
        process.env['E2E_DATABASE_URL'] ??
        'postgresql://rogo:rogo@localhost:19403/rogo?schema=public',
    }),
  });
  const customers = new Set<string>();
  class Store extends PrismaDescriptionStore {
    override write(input: DescriptionWrite) {
      customers.add(input.customerId);
      return super.write(input);
    }
    override restore(input: DescriptionRestore) {
      customers.add(input.customerId);
      return super.restore(input);
    }
  }
  return {
    port: new Store(prisma),
    teardown: async () => {
      const where = { customerId: { in: [...customers] } };
      await prisma.productAttachmentOp.deleteMany({ where });
      await prisma.productDescriptionRevision.deleteMany({ where });
      await prisma.productDescription.deleteMany({ where });
      await prisma.productReceipt.deleteMany({ where });
      await prisma.$disconnect();
    },
  };
});
