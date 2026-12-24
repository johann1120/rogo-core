import type { CrView } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  type ClearableAttempt,
  redoClearedAttemptIds,
} from '../../../src/change-requests/core/domain/cr-store/redo-clear.js';
import { emptyCrView } from '../../../src/change-requests/core/domain/cr-store/view.js';

type Run = NonNullable<CrView['runs']>[number];
type Step = Run['steps'][number];

function step(id: string, roundIds: readonly string[]): Step {
  return {
    id,
    stepKey: id,
    phaseNumber: null,
    rounds: roundIds.map((round, index) => ({ id: round, number: index + 1 })),
  } as unknown as Step;
}

function view(steps: readonly Step[], earlier: readonly Step[] = []): CrView {
  const run = (id: string, number: number, own: readonly Step[]) =>
    ({ id, number, steps: own }) as unknown as Run;
  return {
    ...emptyCrView(),
    currentRunId: 'run-2',
    runs: [run('run-1', 1, earlier), run('run-2', 2, steps)],
  };
}

function attempt(id: string, over: Partial<ClearableAttempt> = {}): ClearableAttempt {
  return { id, runId: 'run-2', roundId: null, phaseId: null, inputStepKey: null, ...over };
}

const DESIGN = step('default-cr-2', ['design-r1', 'design-r2']);
const REVIEW = step('default-cr-3', ['review-r1']);
const TRIAGE = step('default-cr-1', ['triage-r1']);
const PRIOR = view([TRIAGE, DESIGN, REVIEW], [step('default-cr-2', ['old-design-r1'])]);
const NEXT = view([TRIAGE], [step('default-cr-2', ['old-design-r1'])]);
const CLEAR = { prefixes: ['default-cr-2', 'default-cr-3'], recordIds: [] };
const DESIGN_KEY = 'default-cr-2--solution_architect/cycle-1';

describe('redoClearedAttemptIds: the attempts a redo deletes, chosen inside the store’s write', () => {
  it('deletes every attempt of a removed round: each seat, retry and round, with or without an input key', () => {
    const ids = redoClearedAttemptIds(PRIOR, NEXT, CLEAR, [
      attempt('design-1', { roundId: 'design-r1', inputStepKey: DESIGN_KEY }),
      attempt('design-2-seat', { roundId: 'design-r2' }),
      attempt('review-1', { roundId: 'review-r1' }),
      attempt('triage-1', { roundId: 'triage-r1', inputStepKey: 'default-cr-1--triage/cycle-1' }),
    ]);
    expect(ids).toEqual(['design-1', 'design-2-seat', 'review-1']);
  });

  it('an attempt started after the caller listed its ids is deleted with its round', () => {
    const clear = { ...CLEAR, recordIds: ['design-1'] };
    const ids = redoClearedAttemptIds(PRIOR, NEXT, clear, [
      attempt('design-1', { roundId: 'design-r1' }),
      attempt('late', { roundId: 'design-r2' }),
    ]);
    expect(ids).toEqual(['design-1', 'late']);
  });

  it('a replacement attempt in a round the write keeps survives, whatever its input key', () => {
    const replaced = view([TRIAGE, step('default-cr-2', ['new-design-r1'])]);
    const ids = redoClearedAttemptIds(replaced, replaced, CLEAR, [
      attempt('fresh', { roundId: 'new-design-r1', inputStepKey: DESIGN_KEY }),
    ]);
    expect(ids).toEqual([]);
  });

  it('an attempt with a run and no round, and one with no run, are matched by their input key', () => {
    const ids = redoClearedAttemptIds(PRIOR, NEXT, CLEAR, [
      attempt('run-only', { inputStepKey: DESIGN_KEY }),
      attempt('legacy', { runId: null, inputStepKey: DESIGN_KEY }),
      attempt('intake', { runId: null, inputStepKey: 'cr_intake/cycle-1' }),
      attempt('no-key', { runId: null }),
    ]);
    expect(ids).toEqual(['run-only', 'legacy']);
  });

  it('an attempt of an earlier run is kept, with a matching key or a round of the same step', () => {
    const ids = redoClearedAttemptIds(PRIOR, NEXT, CLEAR, [
      attempt('old-keyed', { runId: 'run-1', inputStepKey: DESIGN_KEY }),
      attempt('old-round', { runId: 'run-1', roundId: 'old-design-r1' }),
    ]);
    expect(ids).toEqual([]);
  });

  it('the attempts of a superseded phase go, those of a kept phase stay', () => {
    const clear = { ...CLEAR, phaseIds: ['phase-gone'] };
    const ids = redoClearedAttemptIds(PRIOR, NEXT, clear, [
      attempt('gone', { phaseId: 'phase-gone', roundId: 'triage-r1' }),
      attempt('kept', { phaseId: 'phase-kept', roundId: 'triage-r1' }),
    ]);
    expect(ids).toEqual(['gone']);
    expect(
      redoClearedAttemptIds(
        PRIOR,
        NEXT,
        { prefixes: [], recordIds: [], phaseIds: ['phase-gone'] },
        [attempt('gone', { phaseId: 'phase-gone' })],
      ),
    ).toEqual([]);
  });
});
