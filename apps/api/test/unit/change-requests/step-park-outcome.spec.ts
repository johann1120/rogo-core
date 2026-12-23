import { describe, expect, it } from 'vitest';
import {
  parkOfStepOutcome,
  type StepParkOutcome,
} from '../../../src/change-requests/core/domain/step-park-outcome.js';

type Review = Extract<StepParkOutcome, { kind: 'review_verdict' }>['reason'];
type Failure = Extract<StepParkOutcome, { kind: 'failure' }>['reason'];
const REVIEWS = {
  exhausted: ['exhausted', ['grant_rounds', 'override', 'redo']],
  not_converging: ['gate_blocked', ['resume', 'override', 'redo']],
  closer: ['closer', ['resume', 'override', 'redo']],
  rejected: ['gate_blocked', ['resume', 'override', 'redo']],
  check_rejected: ['gate_blocked', ['resume', 'override', 'redo']],
} satisfies Record<Review, [string, string[]]>;
const FAILURES = {
  crash: ['error', ['resume', 'redo']],
  infrastructure: ['error', ['resume', 'redo']],
  base_conflict: ['error', ['resume', 'redo']],
  base_unchecked: ['error', ['resume', 'redo']],
  // base-verification-runs-the-developer-gate-checks 2.2: a red base is restarted after the fix,
  // an unavailable one resumed (the checks run again).
  base_red: ['error', ['redo']],
  base_unavailable: ['error', ['resume', 'redo']],
  session_cap: ['session_cap', ['resume', 'redo']],
  continuation_limit: ['session_cap', ['redo']],
  no_verdict: ['no_verdict', ['resume', 'redo']],
  environment: ['environment', ['resume', 'redo']],
  unknown: ['error', ['resume', 'redo']],
  gate_defect: ['error', ['resume', 'redo']],
  design_correction: ['error', ['redo']],
  ownership: ['error', ['redo']],
  interrupted: ['error', ['resume', 'redo']],
  checks_exhausted: ['exhausted', ['grant_rounds', 'redo']],
} satisfies Record<Failure, [string, string[]]>;

describe('one typed outcome decides the park and every allowed input', () => {
  for (const [reason, [kind, allowedInputs]] of Object.entries(REVIEWS)) {
    it(`review verdict: ${reason}`, () => {
      expect(parkOfStepOutcome({ kind: 'review_verdict', reason: reason as Review })).toMatchObject(
        {
          kind,
          allowedInputs,
        },
      );
    });
  }
  for (const [reason, [kind, allowedInputs]] of Object.entries(FAILURES)) {
    it(`failure: ${reason} never offers override`, () => {
      const park = parkOfStepOutcome({ kind: 'failure', reason: reason as Failure });
      expect(park).toMatchObject({ kind, allowedInputs });
      expect(park.allowedInputs).not.toContain('override');
    });
  }
  it('a step-in waits for carry on, and an interruption keeps its typed cause', () => {
    expect(parkOfStepOutcome({ kind: 'stepped_in' })).toEqual({
      kind: 'stepped_in',
      cause: { kind: 'person', code: 'stepped_in' },
      allowedInputs: ['carry_on', 'redo'],
    });
    expect(
      parkOfStepOutcome({ kind: 'failure', reason: 'interrupted', code: 'lease_lost' }).cause,
    ).toEqual({
      kind: 'system',
      code: 'lease_lost',
    });
  });
  it('a caller cannot mutate the registered policy', () => {
    const first = parkOfStepOutcome({ kind: 'review_verdict', reason: 'not_converging' });
    first.allowedInputs.length = 0;
    expect(
      parkOfStepOutcome({ kind: 'review_verdict', reason: 'not_converging' }).allowedInputs,
    ).toContain('override');
  });
});
