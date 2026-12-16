import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { PrismaSiteStore } from '../../../src/organization/infrastructure/data/prisma/PrismaSiteStore.js';
import { describeSiteStore } from '../../port-contracts/SiteStore.contract.js';

describeSiteStore('PostgreSQL', async () => {
  const db = new PrismaClient({
    adapter: new PrismaPg({
      connectionString:
        process.env['E2E_DATABASE_URL'] ??
        'postgresql://rogo:rogo@localhost:19403/rogo?schema=public',
    }),
  });
  const prefix = randomUUID();
  const client = await db.client.create({ data: { name: prefix } });
  const ids: string[] = [];
  for (const name of ['a', 'b', 'c']) {
    const customer = await db.customer.create({
      data: { clientId: client.id, name: prefix + name },
    });
    ids.push(customer.id);
  }
  const [first, second, third] = ids;
  if (!first || !second || !third) throw new Error('Missing customers');
  return {
    store: new PrismaSiteStore(db),
    customers: [first, second, third],
    teardown: async () => {
      await db.client.delete({ where: { id: client.id } });
      await db.$disconnect();
    },
  };
});
