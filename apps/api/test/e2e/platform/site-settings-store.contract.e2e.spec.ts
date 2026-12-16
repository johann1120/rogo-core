import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { PrismaSiteSettingsStore } from '../../../src/platform/infrastructure/data/prisma/PrismaSiteSettingsStore.js';
import { describeSiteSettingsStore } from '../../port-contracts/SiteSettingsStore.contract.js';

describeSiteSettingsStore('PostgreSQL', async () => {
  const db = new PrismaClient({
    adapter: new PrismaPg({
      connectionString:
        process.env['E2E_DATABASE_URL'] ??
        'postgresql://rogo:rogo@localhost:19403/rogo?schema=public',
    }),
  });
  const prefix = randomUUID();
  const ada = await db.person.create({ data: { name: `${prefix}a` } });
  const grace = await db.person.create({ data: { name: `${prefix}b` } });
  return {
    store: new PrismaSiteSettingsStore(db),
    people: [ada.id, grace.id],
    teardown: async () => {
      await db.person.deleteMany({ where: { id: { in: [ada.id, grace.id] } } });
      await db.$disconnect();
    },
  };
});
