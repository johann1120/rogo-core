import { cannedRelevance } from '../../review-protocol/finding-relevance.js';
// The canned plan-review verdict for the hermetic path.
//
// Approve with nothing accepted out of scope, which is only valid because the
// canned planning triage covers every canned requirement. If that ever stops
// being true the conformance suite fails here — which is the point: the two
// canned payloads have to agree about the same world.
//
// The `dispute` scenario (obligation-list-review 2.3) sends the plan back in
// the gate's first cycle on one owed `must` obligation, with the blocking
// finding the next planner is given to fix, and approves from the second.

import { cannedDispute } from '../../../../governance/core/obligation-ledger/canned.js';
import { ledgerContextOf } from '../../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import type { ContractScenario } from '../../structured-contract/index.js';

import type { PlanReviewGateContext } from './gate.js';
import type { SubmitPlanReviewInput } from './schema.js';

export function nullPlanReviewPayload(_scenario: ContractScenario): SubmitPlanReviewInput {
  return {
    verdict: 'approve',
    comments: [],
    acceptedOutOfScope: [],
    documentConformance: [],
    upstreamConformance: [],
  };
}

/**
 * The `dispute` scenario's verdict for cycle 1: `approved` (the canned approval, its attestations
 * included) with the first owed `must` obligation disputed, sent back with one `must_fix` naming
 * it, anchored on the plan's first phase. Unchanged from cycle 2 on, and where nothing is owed or
 * the plan declares no phase to anchor on.
 */
export function disputePlanReviewPayload(
  approved: SubmitPlanReviewInput,
  ctx: PlanReviewGateContext,
): SubmitPlanReviewInput {
  if ((ctx.cycle ?? 1) !== 1) return approved;
  const dispute = cannedDispute(ledgerContextOf(ctx));
  const phaseId = ctx.phaseIds[0];
  if (dispute === null || phaseId === undefined) return approved;
  return {
    ...approved,
    verdict: 'revise',
    upstreamConformance: dispute.attestations,
    comments: [
      {
        id: 'c1',
        phaseId,
        comment: [`The plan does not show ${dispute.obligation.id} holds.`],
        kind: 'must_fix',
        obligationId: dispute.obligation.id,
        activityType: dispute.obligation.activityType,
        toHold: dispute.toHold,
        ...cannedRelevance(ctx.reviewProtocol, dispute.obligation.id, phaseId),
      },
    ],
  };
}
