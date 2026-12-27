import { FakeExperimentCheckouts } from '../../src/change-requests/core/ports/__fakes__/FakeExperimentCheckouts.js';

import { describeExperimentCheckoutsContract } from './ExperimentCheckouts.contract.js';

describeExperimentCheckoutsContract('FakeExperimentCheckouts', () => {
  const fake = new FakeExperimentCheckouts();
  const pin = { repositoryId: 'repo', sha: 'a'.repeat(40) };
  fake.addCommit(pin, { 'src/a.ts': 'one\n' });
  return Promise.resolve({
    port: fake,
    commit: () => Promise.resolve(pin),
    read: (checkout, file) => Promise.resolve(fake.readAt(checkout, file)),
  });
});
