// G3 — the reviewer false-success guard, as pure deterministic logic so the
// workflow interpreter can call it inside the gate (no clock, no IO) and tests
// can exercise it in isolation. The signal: in one gate cycle a REVIEWER-class
// validator approved while a VERIFIER-class validator (deterministic ground
// truth) rejected — a probable plausible-but-wrong approval. It also surfaces
// evidence density so an ungrounded "looks good" is structurally visible.
//
// Retired by construction for new histories (_plans/pipeline-efficiency.md
// #10): under `verify-before-review` the gate runs its verifiers first and its
// reviewers only on a passed verification, so a reviewer never sits beside a
// rejecting verifier in one cycle. The assessment stays for histories recorded
// before that marker, which ran both at once.

import { CODE_REVIEW_VERDICT, readDeliveryExtensionParts } from '@rogo/api-schemas';

export type ValidatorRole = 'reviewer' | 'verifier' | 'other';

// Classify by activity-type name: anything mentioning verification is the
// deterministic verifier; a reviewer is an LLM-as-judge review activity. The
// gate's order uses the same split (`verify-before-review`), and so does the
// gate history's "this round's verification" block.
export function classifyValidator(activityType: string): ValidatorRole {
  if (/verif/i.test(activityType)) return 'verifier';
  if (/review/i.test(activityType)) return 'reviewer';
  return 'other';
}

export interface ValidatorOutcome {
  activityType: string;
  role?: ValidatorRole;
  // `no_verdict`: the validator's step did not succeed, so it neither approved
  // nor rejected — and is neither side of this signal (review-gate-robustness).
  verdict: 'approved' | 'rejected' | 'no_verdict';
  // Number of structured evidence items the validator cited (reviewers only).
  evidenceCount: number;
}

export interface FalseSuccessAssessment {
  // A reviewer approved while a verifier rejected in the same cycle.
  suspected: boolean;
  approvingReviewers: string[];
  rejectingVerifiers: string[];
  // Fewest evidence items among the approving reviewers (null when none
  // approved). 0 means at least one reviewer approved citing no evidence.
  minReviewerEvidence: number | null;
}

// The code review's `evidence` part, read through the contract reader by the code review's own
// declaration on whichever reviewer's record it is (only the code review writes it): what the
// record stores under it in either layout (plan-review-on-the-shared-doer-reviewer-base 6.2; the
// reader is `@rogo/api-schemas`, which the workflow bundle already loads).
export function evidenceCountOf(outputData: Record<string, unknown> | null): number {
  const { evidence } = readDeliveryExtensionParts(outputData, 'reviewer', {
    extension: CODE_REVIEW_VERDICT,
  });
  return Array.isArray(evidence) ? evidence.length : 0;
}

export function assessFalseSuccess(outcomes: ValidatorOutcome[]): FalseSuccessAssessment {
  const approvingReviewers = outcomes.filter(
    (o) => (o.role ?? classifyValidator(o.activityType)) === 'reviewer' && o.verdict === 'approved',
  );
  const rejectingVerifiers = outcomes.filter(
    (o) => (o.role ?? classifyValidator(o.activityType)) === 'verifier' && o.verdict === 'rejected',
  );
  return {
    suspected: approvingReviewers.length > 0 && rejectingVerifiers.length > 0,
    approvingReviewers: approvingReviewers.map((o) => o.activityType),
    rejectingVerifiers: rejectingVerifiers.map((o) => o.activityType),
    minReviewerEvidence:
      approvingReviewers.length > 0
        ? Math.min(...approvingReviewers.map((o) => o.evidenceCount))
        : null,
  };
}
