// A step tells the park why it stopped. Only an actual review decision grants override;
// an absent outcome (an older activity or an unknown failure) is a failure.
import type { CrProgressPark } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

export type StepParkOutcome =
  | {
      kind: 'review_verdict';
      reason: 'exhausted' | 'not_converging' | 'closer' | 'rejected' | 'check_rejected';
    }
  | {
      kind: 'failure';
      reason:
        | 'crash'
        | 'infrastructure'
        | 'base_conflict'
        | 'base_unchecked'
        | 'base_red'
        | 'base_unavailable'
        | 'session_cap'
        | 'continuation_limit'
        | 'no_verdict'
        | 'environment'
        | 'unknown'
        | 'gate_defect'
        | 'design_correction'
        | 'ownership'
        | 'interrupted'
        | 'checks_exhausted';
      code?: string;
    }
  | { kind: 'stepped_in' };

export type StepParkDecision = Pick<CrProgressPark, 'kind' | 'cause' | 'allowedInputs'>;
type ReviewReason = Extract<StepParkOutcome, { kind: 'review_verdict' }>['reason'];
type FailureReason = Extract<StepParkOutcome, { kind: 'failure' }>['reason'];

const review = (kind: CrProgressPark['kind'], code: string): StepParkDecision => ({
  kind,
  cause: { kind: 'work', code },
  allowedInputs:
    kind === 'exhausted' ? ['grant_rounds', 'override', 'redo'] : ['resume', 'override', 'redo'],
});
const failure = (
  kind: CrProgressPark['kind'],
  causeKind: CrProgressPark['cause']['kind'],
  code: string,
  allowedInputs: CrProgressPark['allowedInputs'] = ['resume', 'redo'],
): StepParkDecision => ({ kind, cause: { kind: causeKind, code }, allowedInputs });

const REVIEW_PARKS = {
  exhausted: review('exhausted', 'exhausted'),
  not_converging: {
    ...review('gate_blocked', 'not_converging'),
    cause: { kind: 'person', code: 'not_converging' },
  },
  closer: review('closer', 'closer'),
  rejected: review('gate_blocked', 'review_rejected'),
  check_rejected: review('gate_blocked', 'check_rejected'),
} satisfies Record<ReviewReason, StepParkDecision>;

const FAILURE_PARKS = {
  crash: failure('error', 'system', 'step_failed'),
  infrastructure: failure('error', 'infrastructure', 'infrastructure'),
  base_conflict: failure('error', 'validation', 'base_conflict'),
  base_unchecked: failure('error', 'infrastructure', 'base_unchecked'),
  // The base fails the developer's checks (base-verification-runs-the-developer-gate-checks 2.2): a
  // change request does not fix someone else's breakage — the target is fixed, then it is
  // restarted. Restart only.
  base_red: failure('error', 'validation', 'base_red', ['redo']),
  // The base could not be checked (a time out, a crash, a refused run): Resume runs the checks again.
  base_unavailable: failure('error', 'infrastructure', 'base_unavailable', ['resume', 'redo']),
  session_cap: failure('session_cap', 'work', 'session_cap'),
  continuation_limit: failure('session_cap', 'work', 'continuation_limit', ['redo']),
  no_verdict: failure('no_verdict', 'work', 'no_verdict'),
  environment: failure('environment', 'infrastructure', 'environment'),
  unknown: failure('error', 'unknown', 'unknown'),
  gate_defect: failure('error', 'validation', 'gate_defect'),
  design_correction: failure('error', 'validation', 'design_correction', ['redo']),
  ownership: failure('error', 'system', 'ownership', ['redo']),
  interrupted: failure('error', 'system', 'interrupted'),
  checks_exhausted: failure('exhausted', 'validation', 'checks_exhausted', [
    'grant_rounds',
    'redo',
  ]),
} satisfies Record<FailureReason, StepParkDecision>;

export function parkOfStepOutcome(outcome: StepParkOutcome): StepParkDecision {
  switch (outcome.kind) {
    case 'review_verdict': {
      return copyDecision(REVIEW_PARKS[outcome.reason]);
    }
    case 'failure': {
      const park = copyDecision(FAILURE_PARKS[outcome.reason]);
      return outcome.code === undefined
        ? park
        : { ...park, cause: { ...park.cause, code: outcome.code } };
    }
    case 'stepped_in': {
      return {
        kind: 'stepped_in',
        cause: { kind: 'person', code: 'stepped_in' },
        allowedInputs: ['carry_on', 'redo'],
      };
    }
    default: {
      return outcome satisfies never;
    }
  }
}

/** Decode compact routing through the same closed park declaration, never a second enum. */
export function readStepParkOutcome(value: unknown): StepParkOutcome | null {
  if (!isRecord(value)) return null;
  if (value['kind'] === 'stepped_in') return { kind: 'stepped_in' };
  const reason = value['reason'];
  if (typeof reason !== 'string') return null;
  if (value['kind'] === 'review_verdict' && Object.keys(REVIEW_PARKS).includes(reason))
    return { kind: 'review_verdict', reason: reason as ReviewReason };
  if (value['kind'] !== 'failure' || !Object.keys(FAILURE_PARKS).includes(reason)) return null;
  const code = value['code'];
  if (code !== undefined && typeof code !== 'string') return null;
  return {
    kind: 'failure',
    reason: reason as FailureReason,
    ...(code === undefined ? {} : { code }),
  };
}

function copyDecision(park: StepParkDecision): StepParkDecision {
  return { ...park, cause: { ...park.cause }, allowedInputs: [...park.allowedInputs] };
}
