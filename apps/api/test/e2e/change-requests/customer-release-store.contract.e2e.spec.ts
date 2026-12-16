import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { PrismaCustomerReleaseStore } from '../../../src/change-requests/infrastructure/data/prisma/PrismaCustomerReleaseStore.js';
import { describeCustomerReleaseStore } from '../../port-contracts/CustomerReleaseStore.contract.js';

describeCustomerReleaseStore('PostgreSQL', async () => {
  const db = new PrismaClient({
    adapter: new PrismaPg({
      connectionString:
        process.env['E2E_DATABASE_URL'] ??
        'postgresql://rogo:rogo@localhost:19403/rogo?schema=public',
    }),
  });
  const name = `customer-release-${randomUUID()}`;
  const client = await db.client.create({ data: { name, isActive: false } });
  const customer = await db.customer.create({
    data: { name, isActive: false, clientId: client.id },
  });
  const product = await db.product.create({
    data: { name, isActive: false, customerId: customer.id },
  });
  const project = await db.project.create({
    data: { name, isActive: false, productId: product.id },
  });
  const [first, second] = await Promise.all(
    ['a', 'b'].map((suffix) =>
      db.repository.create({
        data: {
          name: `${name}-${suffix}`,
          isActive: false,
          projectId: project.id,
          repoUrl: `file:///e2e/${name}-${suffix}.git`,
        },
      }),
    ),
  );
  if (!first || !second) throw new Error('repositories not created');
  return {
    store: new PrismaCustomerReleaseStore(db),
    repositories: [first.id, second.id],
    teardown: async () => {
      await db.client.delete({ where: { id: client.id } });
      await db.$disconnect();
    },
  };
});
