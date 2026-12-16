import { randomUUID } from 'node:crypto';
import { FakeFunctionalAreaPublication } from '../../src/governance/core/ports/__fakes__/FakeFunctionalAreaPublication.js';
import { FakeRepositoryFunctionalAreas } from '../../src/work-tracking/core/ports/__fakes__/FakeRepositoryFunctionalAreas.js';
import { describeFunctionalAreaPublication } from './FunctionalAreaPublication.contract.js';

describeFunctionalAreaPublication('memory', () => {
  const repositoryId = randomUUID(),
    maps = new FakeRepositoryFunctionalAreas().withAreas(repositoryId, []);
  const publisher = new FakeFunctionalAreaPublication(maps);
  return {
    publisher,
    repositoryId,
    read: async () => (await maps.of(repositoryId))?.areas ?? [],
    failNext: () => {
      publisher.failures.push(new Error('Publication failed'));
    },
  };
});
