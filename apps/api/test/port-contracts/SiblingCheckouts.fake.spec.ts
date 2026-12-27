import { FakeSiblingCheckouts } from '../../src/change-requests/core/ports/__fakes__/FakeSiblingCheckouts.js';

import { describeSiblingCheckoutsContract } from './SiblingCheckouts.contract.js';

describeSiblingCheckoutsContract('FakeSiblingCheckouts', () =>
  Promise.resolve({
    port: new FakeSiblingCheckouts(),
    pins: () =>
      Promise.resolve([
        { repositoryId: 'pipeline', sha: 'a'.repeat(40) },
        { repositoryId: 'kiosk', sha: 'b'.repeat(40) },
      ] as const),
  }),
);
