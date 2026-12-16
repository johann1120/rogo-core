// The step-in retirement contract on the store-backed interventions (one-cr-store 7.1): the real
// `CrStoreRunInterventions` over the in-memory CR store, as production runs it over Postgres.
import { TestRunInterventions } from '../_helpers/store-interventions.js';
import { describeRunInterventionsRetirement } from './RunInterventionsRetirement.contract.js';

describeRunInterventionsRetirement('CrStoreRunInterventions', () => {
  const port = new TestRunInterventions();
  return Promise.resolve({
    port,
    notesOf: (crId, slot) => Promise.resolve(port.notes.get(`${crId}:${slot}`) ?? []),
    dispose: () => Promise.resolve(),
  });
});
