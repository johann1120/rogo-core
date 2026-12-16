// Verifier disputes (verified-review-cycle 3.4, Notes "Principle 1 vs verifier error"): a doer that
// held a claim right against the reading verifier — refuted, counter-evidence given, still refuted
// — and asked the person. Every such ask is kept as one entry: the claim (its counter-evidence is
// the doer's evidence), the verifier's standing verdict (its evidence) and the ask. Kept to be fed
// back into the review bench (`pnpm review:bench`), where the verifier's flip rate is measured: a
// dispute is a case where the one truth source may have been wrong.
//
// Append-only, and a witness: recording one never fails the ask, the step or anything else.

import type { Claim, ClaimVerdict } from '@rogo/api-schemas';

export interface ClaimDispute {
  // When the ask was made.
  at: string;
  askId: string;
  changeRequestId: string;
  activityRecordId: string;
  activityType: string;
  stepKey: string;
  // Each disputed claim: as the doer states it — its `counterEvidence` is the doer's evidence set —
  // and the verifier's standing verdict on it — its `evidence` is the verifier's.
  claims: { claim: Claim; verdict: ClaimVerdict }[];
}

export interface IClaimDisputes {
  // Never throws.
  record(dispute: ClaimDispute): Promise<void>;
}

let _impl: IClaimDisputes | undefined;

export function registerClaimDisputes(impl: IClaimDisputes): void {
  _impl = impl;
}

// Undefined where none is wired: a dispute is still logged (`claim_verifier.dispute_asked`).
export function findClaimDisputes(): IClaimDisputes | undefined {
  return _impl;
}

export function resetClaimDisputes(): void {
  _impl = undefined;
}
