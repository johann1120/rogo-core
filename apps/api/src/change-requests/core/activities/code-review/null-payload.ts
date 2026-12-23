import { cannedRelevance } from '../../review-protocol/finding-relevance.js';
// The canned code-review verdict for the hermetic path.
//
// Approve, no findings. The canned developer output it stands in for changes
// nothing, so anything else would be the hermetic reviewer inventing a defect
// in code that does not exist.
//
// The `dispute` scenario (obligation-list-review 2.3) is the exception, on
// purpose: in the gate's first cycle it disputes one owed `must` obligation
// and sends the code back with the blocking finding the next developer is
// given to fix; from the second cycle it approves.

import { cannedDispute } from '../../../../governance/core/obligation-ledger/canned.js';
import { ledgerContextOf } from '../../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import { cannedTargetOf } from '../../review-protocol/finding-target.js';
import type { ContractScenario } from '../../structured-contract/index.js';

import type { CodeReviewGateContext } from './gate.js';
import type { SubmitCodeReviewInput } from './schema.js';

export function nullCodeReviewPayload(_scenario: ContractScenario): SubmitCodeReviewInput {
  return {
    verdict: 'approve',
    findings: [],
    suppressedNitCount: 0,
    summary: ['No changes to review on the hermetic path.'],
    documentConformance: [],
    upstreamConformance: [],
  };
}

// Where the canned dispute's finding points: a file every fixture repository carries. A finding
// citing a file the worktree does not hold is dropped, and a revise left with none is refused —
// so a world holding neither fails the canned payload loudly instead of quietly approving.
export const CITABLE_FILES = ['README.md', 'package.json'] as const;

/**
 * The `dispute` scenario's verdict for cycle 1: `approved` (the canned approval, its attestations
 * included) with the first owed `must` obligation disputed, sent back with one blocking finding
 * naming it and its producer, citing the first file of `CITABLE_FILES` the worktree holds.
 * Unchanged from cycle 2 on, and where nothing is owed.
 */
export function disputeCodeReviewPayload(
  approved: SubmitCodeReviewInput,
  ctx: CodeReviewGateContext,
): SubmitCodeReviewInput {
  if (ctx.cycle !== 1) return approved;
  const dispute = cannedDispute(ledgerContextOf(ctx));
  if (dispute === null) return approved;
  const exists = ctx.pathExists;
  // A quote of its opening lines where the gate read one (9.3: a quote is held to its line).
  const cited = ctx.cannedCitation ?? null;
  const file =
    cited?.file ??
    CITABLE_FILES.find((path) => exists === null || exists(path)) ??
    CITABLE_FILES[0];
  return {
    ...approved,
    verdict: 'revise',
    summary: [`The change does not show ${dispute.obligation.id} holds.`],
    upstreamConformance: dispute.attestations,
    findings: [
      {
        id: 'f1',
        file,
        line: 1,
        quote: cited?.quote ?? 'the first line of the cited file',
        finding: [`The change does not show ${dispute.obligation.id} holds.`],
        // An obligation the change does not show holds: a design-fit finding, which states no
        // behaviour and so owes no claim (verified-review-cycle 11.3, `findingClaimOwed`).
        category: 'design_fit',
        severity: 'blocking',
        verification: 'static_confirmed',
        obligationId: dispute.obligation.id,
        activityType: dispute.obligation.activityType,
        toHold: dispute.toHold,
        ...cannedRelevance(ctx.reviewProtocol, dispute.obligation.id, `${file}:1`),
        // The one file of the developer's report it is about (verified-review-cycle 5.2).
        ...cannedTargetOf(ctx.reviewProtocol, `${file}:1`),
      },
    ],
  };
}
