// The CrDockerObjects contract against the in-memory fake — part of `pnpm check`. Its docker CLI
// twin, on a real daemon, is test/e2e/change-requests/cr-docker-objects.contract.e2e.spec.ts.

import { FakeCrDockerObjects } from '../../src/change-requests/core/ports/__fakes__/FakeCrDockerObjects.js';

import { describeCrDockerObjectsContract } from './CrDockerObjects.contract.js';

describeCrDockerObjectsContract('FakeCrDockerObjects', () => {
  const fake = new FakeCrDockerObjects();
  return Promise.resolve({
    port: fake,
    create: (kind, labels) => Promise.resolve(fake.add(kind, labels).id),
    exists: (kind, id) => Promise.resolve(fake.has(kind, id)),
  });
});
