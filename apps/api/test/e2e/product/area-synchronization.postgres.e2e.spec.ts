import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { afterEach, expect, it } from 'vitest';
import { AreaSynchronizationService } from '../../../src/product/core/areas/AreaSynchronizationService.js';
import { PrismaAreaMappings } from '../../../src/product/infrastructure/data/prisma/PrismaAreaMappings.js';
import { PrismaAreaStore } from '../../../src/product/infrastructure/data/prisma/PrismaAreaStore.js';
import { PrismaAreaSynchronizationStore } from '../../../src/product/infrastructure/data/prisma/PrismaAreaSynchronizationStore.js';
import { PrismaIdeaStore } from '../../../src/product/infrastructure/data/prisma/PrismaIdeaStore.js';
import { synchronizationFixture } from '../../unit/product/area-synchronization.fixture.js';

const clients: PrismaClient[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.$disconnect()));
});
it('serializes coordinator calls across real transactions and recovers a published edit after restart', async () => {
  const connectionString = process.env['E2E_DATABASE_URL'];
  if (connectionString === undefined)
    throw new Error('Set E2E_DATABASE_URL to a disposable database');
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  clients.push(prisma);
  const f = await synchronizationFixture();
  const deps = {
    ...f.deps,
    areas: new PrismaAreaStore(prisma),
    mappings: new PrismaAreaMappings(prisma),
    operations: new PrismaAreaSynchronizationStore(prisma),
    ideas: new PrismaIdeaStore(prisma),
  };
  const service = new AreaSynchronizationService(deps);
  await service.selectRepositories({ ...f.write, repositoryIds: [f.repositoryId] });
  const input = f.create();
  const [a, b] = await Promise.all([service.create(input), service.create(input)]);
  expect(a).toEqual(b);
  expect(await deps.areas.ofProduct(f.customerId, f.productId)).toHaveLength(1);
  expect(f.publisher.calls).toHaveLength(1);
  f.publisher.failures.push(new Error('Temporary repository failure'));
  await expect(
    service.rename({ ...f.write, opId: 'rename', id: a.id, title: 'Billing', baseVersion: 1 }),
  ).rejects.toThrow('Temporary repository failure');
  const restarted = new AreaSynchronizationService(deps);
  await restarted.reconcileAll();
  expect(await deps.areas.get(f.customerId, a.id)).toMatchObject({ title: 'Billing' });
  expect(await restarted.status(f.customerId, f.productId)).toEqual(
    expect.arrayContaining([expect.objectContaining({ opId: 'rename', status: 'complete' })]),
  );
  expect(await deps.areas.ofProduct(f.customerId, f.productId)).toHaveLength(1);
});
