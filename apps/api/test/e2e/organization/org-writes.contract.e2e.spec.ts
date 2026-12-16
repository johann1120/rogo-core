import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { PrismaOrgWrites } from '../../../src/organization/infrastructure/data/prisma/PrismaOrgWrites.js';
import { describeOrgWritesContract } from '../../port-contracts/OrgWrites.contract.js';

describeOrgWritesContract('PostgreSQL', async () => {
  const db = new PrismaClient({
    adapter: new PrismaPg({
      connectionString:
        process.env['E2E_DATABASE_URL'] ??
        'postgresql://rogo:rogo@localhost:19403/rogo?schema=public',
    }),
  });
  const client = await db.client.create({
    data: { name: `OrgWrites contract ${crypto.randomUUID()}` },
  });
  const customer = await db.customer.create({
    data: { clientId: client.id, name: 'Contract customer' },
  });
  const other = await db.customer.create({ data: { clientId: client.id, name: 'Other customer' } });
  const product = await db.product.create({
    data: { customerId: customer.id, name: 'Contract product' },
  });
  const otherProduct = await db.product.create({
    data: { customerId: other.id, name: 'Other product' },
  });
  return {
    port: new PrismaOrgWrites(db),
    customerId: customer.id,
    productId: product.id,
    otherProductId: otherProduct.id,
    teardown: async () => {
      await db.projectWriteReceipt.deleteMany({ where: { customerId: customer.id } });
      await db.client.delete({ where: { id: client.id } });
      await db.$disconnect();
    },
  };
});
