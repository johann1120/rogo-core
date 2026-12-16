import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPeopleStore } from '../../../src/organization/infrastructure/data/prisma/PrismaPeopleStore.js';
import { describePeopleStore } from '../../port-contracts/PeopleStore.contract.js';

describePeopleStore('PostgreSQL', async (prefix) => {
  const db = new PrismaClient({
    adapter: new PrismaPg({
      connectionString:
        process.env['E2E_DATABASE_URL'] ??
        'postgresql://rogo:rogo@localhost:19403/rogo?schema=public',
    }),
  });
  const client = await db.client.create({ data: { name: prefix } });
  const customer = await db.customer.create({ data: { clientId: client.id, name: prefix } });
  const product = await db.product.create({ data: { customerId: customer.id, name: prefix } });
  const project = await db.project.create({ data: { productId: product.id, name: prefix } });
  return {
    store: new PrismaPeopleStore(db),
    seeded: (await db.personGrant.count({ where: { role: 'super_admin' } })) > 0,
    places: [
      { kind: 'client', id: client.id },
      { kind: 'customer', id: customer.id },
      { kind: 'product', id: product.id },
      { kind: 'project', id: project.id },
    ],
    teardown: async () => {
      await db.person.deleteMany({
        where: { identities: { some: { subject: { startsWith: prefix } } } },
      });
      await db.client.delete({ where: { id: client.id } });
      await db.$disconnect();
    },
  };
});
