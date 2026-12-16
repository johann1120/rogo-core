import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import { vi } from 'vitest';
import { PublishedCodeMapRefreshEvents } from '../../../src/governance/core/code-map-driven-governance/PublishedCodeMapRefreshEvents.js';
import { FakeFunctionalAreaPublication } from '../../../src/governance/core/ports/__fakes__/FakeFunctionalAreaPublication.js';
import { PRODUCT_AREA_SYNC_DEPTH } from '../../../src/platform/core/domain/settings/product-subjects.js';
import { AreaSynchronizationService } from '../../../src/product/core/areas/AreaSynchronizationService.js';
import { InMemoryAreaMappings } from '../../../src/product/core/ports/__fakes__/InMemoryAreaMappings.js';
import { InMemoryAreaStore } from '../../../src/product/core/ports/__fakes__/InMemoryAreaStore.js';
import { InMemoryAreaSynchronizationStore } from '../../../src/product/core/ports/__fakes__/InMemoryAreaSynchronizationStore.js';
import { InMemoryIdeaStore } from '../../../src/product/core/ports/__fakes__/InMemoryIdeaStore.js';
import { ProductMemory } from '../../../src/product/core/ports/__fakes__/ProductMemory.js';
import { FakeOrgDirectory } from '../../../src/shared/core/ports/__fakes__/FakeOrgDirectory.js';
import { FakeSettingOverrides } from '../../../src/shared/core/ports/__fakes__/FakeSettingOverrides.js';
import { FakeRepositoryFunctionalAreas } from '../../../src/work-tracking/core/ports/__fakes__/FakeRepositoryFunctionalAreas.js';

export async function synchronizationFixture() {
  const customerId = randomUUID(),
    productId = randomUUID(),
    projectId = randomUUID(),
    repositoryId = randomUUID();
  const otherRepositoryId = randomUUID();
  const memory = new ProductMemory();
  const areas = new InMemoryAreaStore(memory),
    mappings = new InMemoryAreaMappings(memory);
  const operations = new InMemoryAreaSynchronizationStore();
  const maps = new FakeRepositoryFunctionalAreas()
    .withAreas(repositoryId, [])
    .withAreas(otherRepositoryId, []);
  const events = new PublishedCodeMapRefreshEvents();
  const publisher = new FakeFunctionalAreaPublication(maps, events);
  const org = new FakeOrgDirectory({
    clients: [],
    customers: [],
    products: [
      {
        id: productId,
        customerId,
        name: 'Product',
        projects: [{ id: projectId, productId, name: 'Project' }],
      },
    ],
    repositories: [
      { id: repositoryId, projectId, name: 'Main', defaultBranch: 'main' },
      { id: otherRepositoryId, projectId, name: 'Other', defaultBranch: 'main' },
    ],
  });
  const overrides = new FakeSettingOverrides();
  // These cases were written for N=1 (custom areas from level 2); the default is 2.
  await overrides.set(
    PRODUCT_AREA_SYNC_DEPTH.key,
    { level: 'customer', id: customerId },
    1,
    'test:fixture',
  );
  const logger: Pick<Logger, 'warn'> = { warn: vi.fn() };
  const deps = {
    areas,
    mappings,
    operations,
    org,
    functionalAreas: maps,
    publisher,
    overrides,
    ideas: new InMemoryIdeaStore(memory),
    logger,
  };
  const service = new AreaSynchronizationService(deps);
  events.subscribe((id) => {
    service.enqueue(id);
  });
  const write = { customerId, productId, opId: randomUUID(), by: 'person:a' };
  await service.selectRepositories({ ...write, repositoryIds: [repositoryId, otherRepositoryId] });
  const create = () => ({
    ...write,
    opId: randomUUID(),
    title: 'Payments',
    newFunctionalArea: { repositoryId, purpose: 'Charge and reconcile payments.' },
  });
  return {
    service,
    deps,
    write,
    create,
    customerId,
    productId,
    projectId,
    repositoryId,
    otherRepositoryId,
    memory,
    areas,
    mappings,
    operations,
    maps,
    publisher,
    events,
    overrides,
    logger,
  };
}
