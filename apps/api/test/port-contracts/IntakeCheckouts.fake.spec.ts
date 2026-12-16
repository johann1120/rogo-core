import { randomUUID } from 'node:crypto';

import { FakeIntakeCheckouts } from '../../src/change-requests/core/cr-intake/ports/__fakes__/FakeIntakeCheckouts.js';

import { describeIntakeCheckoutsContract } from './IntakeCheckouts.contract.js';

describeIntakeCheckoutsContract('FakeIntakeCheckouts', () => {
  const fake = new FakeIntakeCheckouts();
  return Promise.resolve({
    port: fake,
    addRepository: (name) => {
      const id = randomUUID();
      fake.addRepository(id, name, ['README.md', 'src']);
      return Promise.resolve(id);
    },
    land: (repositoryId, file) => Promise.resolve(fake.land(repositoryId, file)),
    checkoutAt: (dir) => Promise.resolve(fake.checkoutAt(dir)),
    // Nothing the fake checks out is on a disk to write to.
    writable: () => Promise.resolve(false),
    entries: (dir) => Promise.resolve(fake.entries(dir)),
  });
});
