// The snapshot's problem carries what the failure was decided on
// (_plans/run-logging/run-logging-and-error-handling.md 2.11): the evidence of the innermost link
// of the problem's record's `error_detail` that carries one — whole, never cut to a message's
// 1 KB — so the CR page shows a judge's reply on a fresh load.

import { describe, expect, it } from 'vitest';

import type { CrStateView } from '../../../src/change-requests/core/state/view.js';
import { type ProblemRecord, problemOf } from '../../../src/shared/core/domain/problem.js';

const RECORD = 'ar-judged';
// Over 1 KB, the telling part at its end.
const REPLY = `${'The answer cites the rule. '.repeat(60)}VERDICT: maybe`;

function parkedOn(recordIds: string[]): CrStateView {
  return {
    state: {
      lifecycle: { kind: 'active' },
      park: {
        id: 'park-1',
        kind: 'error',
        cause: { kind: 'validation', code: 'step_failed' },
        reasonRef: { kind: 'activity_record', id: RECORD },
        stepKey: 'cr/architect',
        cycle: 1,
        recordIds,
        since: '2026-10-28T10:00:00.000Z',
        allowedInputs: ['resume', 'redo'],
        sourceRef: null,
      },
      position: { phaseId: null, activityType: 'solution_architect' },
      gates: {},
    },
    errorMessage: 'The obligation judge could not judge check.harness-change',
    failure: null,
    park: null,
    parkedGate: null,
  } as unknown as CrStateView;
}

function record(errorDetail: unknown): ProblemRecord {
  return {
    id: RECORD,
    phaseId: null,
    activityType: 'solution_architect',
    status: 'failed',
    errorDetail,
    createdAt: new Date('2026-10-28T09:59:00.000Z'),
  };
}

describe('problemOf: the evidence', () => {
  it('the innermost link that carries evidence, kept whole', () => {
    const problem = problemOf({
      view: parkedOn([RECORD]),
      records: [
        record([
          { name: 'ObligationJudgeUnavailableError', message: 'outer', evidence: 'the outer one' },
          { name: 'JudgeReplyInvalid', message: 'not JSON', evidence: REPLY },
          { name: 'Error', message: 'innermost, decided on no output' },
        ]),
      ],
      baseConflict: null,
    });
    expect(problem?.evidence).toBe(REPLY);
    expect(problem?.evidence?.endsWith('VERDICT: maybe')).toBe(true);
  });

  it('absent when no link carries evidence, nothing is stored, or the park names no record', () => {
    const none = problemOf({
      view: parkedOn([RECORD]),
      records: [record([{ name: 'Error', message: 'no output' }])],
      baseConflict: null,
    });
    expect(none).not.toHaveProperty('evidence');
    const unstored = problemOf({
      view: parkedOn([RECORD]),
      records: [record(null)],
      baseConflict: null,
    });
    expect(unstored).not.toHaveProperty('evidence');
    const unnamed = problemOf({
      view: parkedOn([]),
      records: [record([{ name: 'E', message: 'm', evidence: REPLY }])],
      baseConflict: null,
    });
    expect(unnamed).not.toHaveProperty('evidence');
  });
});

// Prod nexus-pipeline CR-6: a completion park's recorded reason — condition ids, the route enum,
// a generic tail — was the banner. The problem carries it as people read it.
describe('problemOf: a completion park’s reason', () => {
  it('names the condition and says what a person does next', () => {
    const view = parkedOn([RECORD]);
    const problem = problemOf({
      view: {
        ...view,
        errorMessage:
          'plan.step:S5@cb01bb2e: readiness was not read (person_correction); source plan S5, revision 1d9e4a27 Resolve this condition through its owning flow, then redo the affected work.',
      },
      records: [],
      baseConflict: null,
    });
    expect(problem?.reason).toBe(
      'Plan step S5 — readiness was not read\nThe agent cannot settle this itself. Settle it, then redo the step that owns it, saying what you decided.',
    );
  });

  it('any other reason as it was recorded', () => {
    const problem = problemOf({ view: parkedOn([RECORD]), records: [], baseConflict: null });
    expect(problem?.reason).toBe('The obligation judge could not judge check.harness-change');
  });
});
