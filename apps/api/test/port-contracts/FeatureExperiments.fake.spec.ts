import { FakeFeatureExperiments } from '../../src/change-requests/core/ports/__fakes__/FakeFeatureExperiments.js';
import { FakeDocumentSink } from '../../src/shared/core/ports/__fakes__/FakeDocumentSink.js';

import { describeFeatureExperimentsContract } from './FeatureExperiments.contract.js';

describeFeatureExperimentsContract('FakeFeatureExperiments', () => {
  const fake = new FakeFeatureExperiments();
  return Promise.resolve({
    port: fake,
    repository: () => ({ repositoryId: 'repo', name: 'repository', sha: 'a'.repeat(40) }),
    sink: (draft) => new FakeDocumentSink(draft ?? null),
    occupy: (runId) => {
      fake.occupy(runId);
      return Promise.resolve();
    },
    occupied: () => Promise.resolve(fake.occupied()),
  });
});
