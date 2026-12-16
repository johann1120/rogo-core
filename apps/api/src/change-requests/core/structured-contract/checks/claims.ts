// `claims` — the claim verifier's verdicts at the submit gate, as a registered check
// (design-levels-adoption 1.2, 1.3; verified-review-cycle 2.3, 11.3). The two claim rules `judgeGate`
// appends by capability, unchanged and in their order: every claim a doer's delivery states,
// checked against the code on the facts its submit read (`claim-rule.ts` — a claim the code refutes
// is refused with the evidence), and a reviewer's findings' claims about the code
// (`finding-claim-rule.ts` — a blocking finding owing a claim or resting on a refuted one is
// refused). A contract whose adapter states no claims gets nothing from it.
//
// Per claim, the result is the verdict record a doer's output carries (`claimVerdicts`,
// `validation-record.ts`) — what its reviewer is shown, never re-derived; the check's own items are
// therefore none.
//
// Pure: the facts are data on the gate context.

import type { Check, CheckResult } from '../../doer-reviewer/check.js';
import type { ClaimingContract } from '../claim-rule.js';
import { claimGateFindings } from '../claim-rule.js';
import { findingClaimGateFindings } from '../finding-claim-rule.js';
import type { GateFinding } from '../gate-findings.js';

// What the check reads: the submitting contract (who it is and its adapter) and its payload.
export interface ClaimDelivery<TPayload, TGateCtx> {
  contract: ClaimingContract<TPayload, TGateCtx>;
  payload: TPayload;
}

export const claimsCheck: Check<ClaimDelivery<unknown, unknown>, unknown, GateFinding> = {
  id: 'claims',
  describe:
    'every claim the delivery states about the code holds against the code it names; a blocking finding never rests on a refuted claim',
  mode: 'blocking',
  run: (delivery, ctx) => claimsResultOf(delivery.contract, delivery.payload, ctx),
};

/** The check's result on one submission: the two claim rules' findings, in their order. */
export function claimsResultOf<TPayload, TGateCtx>(
  contract: ClaimingContract<TPayload, TGateCtx>,
  payload: TPayload,
  ctx: TGateCtx,
): CheckResult<GateFinding> {
  return {
    checkId: claimsCheck.id,
    findings: [
      ...claimGateFindings(contract, payload, ctx),
      ...findingClaimGateFindings(contract, payload, ctx),
    ],
    items: [],
  };
}
