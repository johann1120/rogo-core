// The step → attempt link on the attempt (one-cr-store 5.1): read off a run history the caller
// holds — a restored seed's — as the round's path of step keys, its run's number and its own.

import { describe, expect, it } from 'vitest';

import {
  attemptLinkOf,
  seatColumnOf,
} from '../../../src/change-requests/core/domain/cr-store/attempt.js';

const history = {
  runs: [
    { id: 'run-1', number: 1 },
    { id: 'run-2', number: 2 },
  ],
  steps: [
    { id: 'impl', stepKey: 'default-cr-8', parentRoundId: null },
    { id: 'phase', stepKey: 'phase-2', parentRoundId: 'impl-r1' },
    { id: 'dev', stepKey: 'default-phase-1', parentRoundId: 'phase-r1' },
    { id: 'design', stepKey: 'default-cr-3', parentRoundId: null },
  ],
  rounds: [
    { id: 'impl-r1', runStepId: 'impl', runId: 'run-2', number: 1 },
    { id: 'phase-r1', runStepId: 'phase', runId: 'run-2', number: 1 },
    { id: 'dev-r3', runStepId: 'dev', runId: 'run-2', number: 3 },
    { id: 'design-r2', runStepId: 'design', runId: 'run-1', number: 2 },
  ],
};

describe('attemptLinkOf', () => {
  it('a top-level step: its key, run and round', () => {
    expect(attemptLinkOf(history, 'design-r2')).toEqual({
      stepKey: 'default-cr-3',
      run: 1,
      round: 2,
    });
  });

  it('a phase step: the path through implementation and the phase', () => {
    expect(attemptLinkOf(history, 'dev-r3')).toEqual({
      stepKey: 'default-cr-8/phase-2/default-phase-1',
      run: 2,
      round: 3,
    });
  });

  it('a round the history does not hold, or whose parent is missing: none', () => {
    expect(attemptLinkOf(history, 'nope')).toBeNull();
    expect(
      attemptLinkOf(
        { ...history, rounds: history.rounds.filter((r) => r.id !== 'phase-r1') },
        'dev-r3',
      ),
    ).toBeNull();
  });

  it('names the seat as kind and key', () => {
    expect(seatColumnOf({ seatKind: 'panel_member', seatKey: 'm2' })).toBe('panel_member:m2');
  });
});
