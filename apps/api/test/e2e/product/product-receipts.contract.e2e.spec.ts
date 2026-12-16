import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { PrismaProductReceipts } from '../../../src/product/infrastructure/data/prisma/PrismaProductReceipts.js';
import { canonicalJson } from '../../../src/shared/core/domain/content-digest.js';
import { describeProductReceiptsContract } from '../../port-contracts/ProductReceipts.contract.js';

describeProductReceiptsContract('PostgreSQL', () => {
  const db = new PrismaClient({
    adapter: new PrismaPg({
      connectionString:
        process.env['E2E_DATABASE_URL'] ??
        'postgresql://rogo:rogo@localhost:19403/rogo?schema=public',
    }),
  });
  const customers: string[] = [];
  class TrackedReceipts extends PrismaProductReceipts {
    override remember(input: Parameters<PrismaProductReceipts['remember']>[0], value: unknown) {
      customers.push(input.customerId);
      return super.remember(input, value);
    }
  }
  return {
    port: new TrackedReceipts(db),
    seed: async (receipt) => {
      customers.push(receipt.customerId);
      await db.productReceipt.create({
        data: {
          ...receipt,
          answer: JSON.parse(canonicalJson(receipt.answer)),
          createdAt: new Date(receipt.createdAt),
        },
      });
    },
    teardown: async () => {
      await db.productReceipt.deleteMany({ where: { customerId: { in: customers } } });
      await db.$disconnect();
    },
  };
});
