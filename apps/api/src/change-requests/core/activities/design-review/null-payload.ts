import { cannedRelevance } from '../../review-protocol/finding-relevance.js';
// Canned verdicts for the hermetic path (req §15).
//
// Approve at `minimal` and `full`: the all-Null pipeline exists to prove the
// machinery runs end to end, and a canned rejection in every cycle would loop
// the design gate against a producer that returns the identical payload every
// time. The `dispute` scenario (obligation-list-review 2.3) rejects where it
// converges: in the gate's first revision only, on one owed `must` obligation,
// with the blocking finding the next doer is given to fix; from the second
// revision it approves like the others.

import { cannedDispute } from '../../../../governance/core/obligation-ledger/canned.js';
import { ledgerContextOf } from '../../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import { cannedTargetOf } from '../../review-protocol/finding-target.js';
import type { ContractScenario } from '../../structured-contract/index.js';

import type { DesignReviewGateContext } from './gate.js';
import type { DesignReviewVerdict } from './schema.js';

export function nullDesignReviewPayload(
  _scenario: ContractScenario,
  ctx: Pick<DesignReviewGateContext, 'revisionId' | 'mustAnswerQuestionIds'>,
): DesignReviewVerdict {
  return {
    verdict: 'approve',
    // The revision the gate says is under review — the hermetic run approves
    // what it is shown.
    revisionId: ctx.revisionId,
    conditions: [],
    comments: [],
    // An approval answers every must-answer question (gate R3): the canned
    // reviewer answers exactly the set the context names, so it agrees with
    // the world it lands in instead of assuming the design asked nothing.
    mustAnswer: ctx.mustAnswerQuestionIds.map((questionId) => ({
      questionId,
      answer: ['Proceed as designed — accepted by the hermetic reviewer.'],
    })),
    documentConformance: [],
    upstreamConformance: [],
  };
}

/**
 * The `dispute` scenario's verdict for `revisionId` 1: `approved` (the canned approval, its
 * attestations included) with the first owed `must` obligation disputed, sent back with one
 * `must_fix` naming it, anchored on the design's first section. Unchanged from revision 2 on, and
 * where nothing is owed or the design renders no section to anchor on.
 */
export function disputeDesignReviewPayload(
  approved: DesignReviewVerdict,
  ctx: DesignReviewGateContext,
): DesignReviewVerdict {
  if (ctx.revisionId !== 1) return approved;
  const dispute = cannedDispute(ledgerContextOf(ctx));
  const sectionId = ctx.knownSections[0];
  if (dispute === null || sectionId === undefined) return approved;
  return {
    ...approved,
    verdict: 'revise',
    // A revise may leave the must-answer questions: they go back with the design (gate R3).
    mustAnswer: [],
    upstreamConformance: dispute.attestations,
    comments: [
      {
        id: 'c1',
        doc: `${sectionId.split('#')[0] ?? sectionId}.md`,
        sectionId,
        comment: [`The design does not show ${dispute.obligation.id} holds.`],
        kind: 'must_fix',
        obligationId: dispute.obligation.id,
        activityType: dispute.obligation.activityType,
        toHold: dispute.toHold,
        ...cannedRelevance(ctx.reviewProtocol, dispute.obligation.id, sectionId),
        // The one part of the design it is about (verified-review-cycle 5.2).
        ...cannedTargetOf(ctx.reviewProtocol, sectionId),
      },
    ],
  };
}
