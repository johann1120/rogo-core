// The canned merge verdict for the hermetic path.
//
// Approve, no issues, at every depth. The all-Null pipeline exists to prove
// the machinery runs end to end, and this is the step that decides whether
// the change request merges — a canned rejection would park every hermetic
// run `blocked` at the last gate, which is the one outcome that test cannot
// distinguish from a real regression. The REJECT path is exercised where it
// converges: the gate-cycle unit specs and the human merge-gate e2e.

import type { ContractScenario } from '../../structured-contract/index.js';

import type { SubmitReviewInput } from './schema.js';

export function nullCrReviewPayload(_scenario: ContractScenario): SubmitReviewInput {
  return {
    decision: 'approved',
    comments: ['No change to review on the hermetic path — the canned pipeline delivered nothing.'],
    issues: [],
    upstreamConformance: [],
  };
}
