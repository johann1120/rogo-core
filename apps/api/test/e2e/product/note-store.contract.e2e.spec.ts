// Real PostgreSQL contract, run explicitly outside the kept e2e smoke set.
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import type { NoteAdd } from '../../../src/product/core/ports/NoteStore.port.js';
import { PrismaNoteStore } from '../../../src/product/infrastructure/data/prisma/PrismaNoteStore.js';
import { describeNoteStoreContract } from '../../port-contracts/NoteStore.contract.js';

describeNoteStoreContract('PrismaNoteStore (PostgreSQL)', () => {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      connectionString:
        process.env['E2E_DATABASE_URL'] ??
        'postgresql://rogo:rogo@localhost:19403/rogo?schema=public',
    }),
  });
  const customers = new Set<string>();
  class Store extends PrismaNoteStore {
    override add(input: NoteAdd) {
      customers.add(input.customerId);
      return super.add(input);
    }
  }
  return {
    port: new Store(prisma),
    teardown: async () => {
      const where = { customerId: { in: [...customers] } };
      await prisma.productNote.deleteMany({ where });
      await prisma.productReceipt.deleteMany({ where });
      await prisma.$disconnect();
    },
  };
});
