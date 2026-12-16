// The Actors contract over the in-memory systems store — part of `pnpm check`. Its Prisma
// twin is test/e2e/organization/actors.contract.e2e.spec.ts.

import { ActorResolver } from '../../src/organization/core/identity/actor-resolver.js';
import { FakeSystemStore } from '../../src/organization/core/identity/ports/__fakes__/FakeSystemStore.js';

import { describeActorsContract } from './Actors.contract.js';

describeActorsContract('ActorResolver over FakeSystemStore', () => {
  const systems = new FakeSystemStore();
  return Promise.resolve({
    actors: new ActorResolver(systems),
    systems,
    reset: (systemIds) => {
      for (const id of systemIds) systems.systems.delete(id);
      return Promise.resolve();
    },
  });
});
