import { createInMemoryStore, fakeUuid } from '../../src/shared/core/ports/__fakes__/store.js';
import { TestRedoRequests } from '../_helpers/store-records.js';
import { storeRuns } from '../_helpers/store-runs.js';
import { describeRedoPhaseEffectsContract } from './RedoPhaseEffects.contract.js';

describeRedoPhaseEffectsContract('CrStorePhases over FakeCrStore', () => {
  const store = createInMemoryStore();
  const requests = new TestRedoRequests(store);
  return Promise.resolve({
    phases: storeRuns({ memory: store }).phases,
    requests,
    seedCr: () => Promise.resolve(fakeUuid()),
    checkpoint: (state) => {
      store.crProjections.set(state.crId, {
        state: structuredClone(state),
        generation: state.generation,
        seq: state.seq,
        updatedAt: new Date().toISOString(),
      });
      return Promise.resolve();
    },
    teardown: () => Promise.resolve(),
  });
});
