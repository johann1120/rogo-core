// The merge-conflict port's contract on the store-backed port (one-cr-store 6.4) over the
// in-memory CR store: each change request a real CR row, mid-run until it is settled — its state
// projection's canonical status, which a settled-only claim checks under the change request's
// lock (here an ended run).

import { randomUUID } from 'node:crypto';

import type { CrProgressState } from '@rogo/api-schemas';

import { createCrState } from '../../src/change-requests/core/state/create.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import { ensureCr, seedRedo, TestBaseConflicts } from '../_helpers/store-records.js';

import { describeBaseConflictsContract } from './BaseConflicts.contract.js';

describeBaseConflictsContract('CR store (fake)', () => {
  const memory = createInMemoryStore();
  const project = (state: CrProgressState): void => {
    memory.crProjections.set(state.crId, {
      state,
      generation: state.generation,
      seq: state.seq,
      updatedAt: new Date().toISOString(),
    });
  };
  return Promise.resolve({
    port: new TestBaseConflicts(memory),
    seedChangeRequest: () => {
      const id = randomUUID();
      ensureCr(memory, id);
      project(createCrState({ crId: id }));
      return Promise.resolve(id);
    },
    seedRedoRequest: (changeRequestId) => {
      const id = randomUUID();
      seedRedo(memory, changeRequestId, id);
      return Promise.resolve(id);
    },
    recordId: () => randomUUID(),
    park: (id) => {
      const state = createCrState({ crId: id });
      state.lifecycle = {
        kind: 'terminal',
        outcome: 'failed',
        at: new Date().toISOString(),
        evidenceRefs: [],
        retiredParkRef: null,
      };
      project(state);
      return Promise.resolve();
    },
  });
});
