// Explicit disposable-database proof; kept outside the fixed e2e smoke set.
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { afterEach } from 'vitest';
import { PrismaAreaSynchronizationStore } from '../../../src/product/infrastructure/data/prisma/PrismaAreaSynchronizationStore.js';
import { describeAreaSynchronizationStore } from '../../port-contracts/AreaSynchronizationStore.contract.js';

const clients: PrismaClient[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.$disconnect()));
});
describeAreaSynchronizationStore('PostgreSQL', () => {
  const connectionString = process.env['E2E_DATABASE_URL'];
  if (connectionString === undefined)
    throw new Error('Set E2E_DATABASE_URL to a disposable database');
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  clients.push(prisma);
  return new PrismaAreaSynchronizationStore(prisma);
});
