import { randomUUID } from 'node:crypto';
import type { CrProgressState } from '@rogo/api-schemas';
import { createDraftState } from '../../src/change-requests/core/state/index.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import { TestStepIns } from '../_helpers/store-records.js';
import { stepInsRetirementContract } from './StepInsRetirement.contract.js';

// The store-backed step-ins (one-cr-store 6.3) over the in-memory CR store, the projection's
// checkpoint read from the same store's `crProjections`.
stepInsRetirementContract('CR store (fake)', () => {
  const memory = createInMemoryStore();
  const port = new TestStepIns(memory);
  const project = (state: CrProgressState): void => {
    memory.crProjections.set(state.crId, {
      state,
      generation: state.generation,
      seq: state.seq,
      updatedAt: '2026-10-23T00:00:00.000Z',
    });
  };
  return Promise.resolve({
    port,
    seed: async () => {
      const state = createDraftState({ crId: randomUUID() });
      const otherCrId = randomUUID();
      project(state);
      project(createDraftState({ crId: otherCrId }));
      const row = await port.create({
        changeRequestId: state.crId,
        activityRecordId: randomUUID(),
        stepKey: 'design--solution_architect/cycle-1',
        phaseId: null,
        mode: 'steer',
        requestedBy: 'ann',
        conversationId: null,
        outcome: 'stopped',
      });
      return {
        state,
        row,
        otherCrId,
        otherRecordId: randomUUID(),
        project: (next) => {
          if (next === null) memory.crProjections.delete(state.crId);
          else project(next);
          return Promise.resolve();
        },
        corruptProjection: () => {
          const stored = memory.crProjections.get(state.crId);
          if (stored === undefined) throw new Error('missing fixture projection');
          // The progress's identity is its state's own (one-cr-store 8.6): a state naming another
          // change request than the document holding it.
          memory.crProjections.set(state.crId, {
            ...stored,
            state: { ...stored.state, crId: otherCrId },
          });
          return Promise.resolve();
        },
      };
    },
    teardown: () => Promise.resolve(),
  });
});
