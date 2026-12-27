import { FakeExperimentCheckouts } from '../../src/change-requests/core/ports/__fakes__/FakeExperimentCheckouts.js';
import {
  intakeExperimentsOwner,
  registerExperimentCheckouts,
  resetExperimentCheckouts,
} from '../../src/change-requests/core/ports/ExperimentCheckouts.port.js';
import { IntakeExperiments } from '../../src/change-requests/core/scope/feature-experiments.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../src/organization/core/ports/RepositoryService.port.js';
import type { Repository } from '../../src/shared/core/domain/types.js';
import { FakeDocumentSink } from '../../src/shared/core/ports/__fakes__/FakeDocumentSink.js';
import { FakeRepositoryService } from '../../src/shared/core/ports/__fakes__/FakeRepositoryService.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';

import { describeFeatureExperimentsContract } from './FeatureExperiments.contract.js';

describeFeatureExperimentsContract('IntakeExperiments on fake checkouts', () => {
  const pin = { repositoryId: 'repo', sha: 'a'.repeat(40) };
  const checkouts = new FakeExperimentCheckouts();
  checkouts.addCommit(pin, { 'src/a.ts': 'one\n' });
  const store = createInMemoryStore();
  store.repositories.set('repo', { id: 'repo', name: 'repository', settings: {} } as Repository);
  registerExperimentCheckouts(checkouts);
  registerRepositoryService(new FakeRepositoryService(store));
  const prefix = intakeExperimentsOwner('');
  return Promise.resolve({
    port: new IntakeExperiments(),
    repository: () => ({ ...pin, name: 'repository' }),
    sink: (draft) => new FakeDocumentSink(draft ?? null),
    occupy: (runId) =>
      checkouts.open(
        { owner: intakeExperimentsOwner(runId), seat: 'main', folder: 'repository' },
        pin,
      ),
    occupied: async () =>
      (await checkouts.owners())
        .filter((owner) => owner.startsWith(prefix))
        .map((owner) => owner.slice(prefix.length)),
    teardown: () => {
      resetExperimentCheckouts();
      resetRepositoryService();
      return Promise.resolve();
    },
  });
});
