import { FakeDispatchStore } from '../../src/dispatch/core/ports/__fakes__/FakeDispatchStore.js';
import { FakeImpactJobs } from '../../src/dispatch/core/ports/__fakes__/FakeImpactJobs.js';
import { FakePublicationTransaction } from '../../src/shared/core/ports/__fakes__/FakePublicationTransaction.js';
import { impactClockProbe } from '../_helpers/impact-job-clock.js';
import { IMPACT_CONTRACT_NOW, impactJobsContract } from './ImpactJobs.contract.js';

impactJobsContract('FakeImpactJobs', () => {
  let now = IMPACT_CONTRACT_NOW;
  const probe = impactClockProbe(new FakeDispatchStore(() => now), (at) => {
    now = at;
  });
  return {
    ...probe,
    jobs: new FakeImpactJobs(probe.store, () => now),
    transaction: FakePublicationTransaction.run,
    setClock: (value) => {
      now = value;
    },
  };
});
