// `design.requirement-verification` — every requirement a design claims to satisfy owes an
// answer to "how would we know" (design-levels-adoption 1.3: moved behind the check registry from
// both design gates' rule 12, unchanged; req §§26–27): a verification entry or an open question
// naming it. Held by the architect's level (a whole design; a high-level one claims nothing here,
// the detailed design owes it) and by the detailed design's.
//
// Pure.

import type { Check, CheckResult } from '../../../doer-reviewer/check.js';
import { flag, itemsOf } from '../../../doer-reviewer/check.js';
import { type SharedDesignFinding, verificationFinding } from '../design-rules.js';

export interface VerificationDelivery {
  // The requirement ids the design claims satisfied.
  claimed: readonly string[];
  verification: readonly { requirementId: string }[];
  openQuestions: readonly { requirementId?: string | undefined }[];
}

export type VerificationFinding = Extract<SharedDesignFinding, { rule: 'verification_missing' }>;

export const designRequirementVerificationCheck: Check<
  VerificationDelivery,
  null,
  VerificationFinding
> = {
  id: 'design.requirement-verification',
  describe:
    'every requirement a component claims to satisfy has a verification entry or an open question naming it',
  mode: 'blocking',
  completion: { source: 'requirement', proof: 'analysis' },
  run: (delivery) => resultOf(delivery),
};

function resultOf(delivery: VerificationDelivery): CheckResult<VerificationFinding> {
  const finding = verificationFinding(
    delivery.claimed,
    delivery.verification,
    delivery.openQuestions,
  );
  const findings: VerificationFinding[] = finding?.rule === 'verification_missing' ? [finding] : [];
  const flagged = new Map<string, string[]>();
  for (const found of findings) flag(flagged, found.ids, found.rule);
  return {
    checkId: designRequirementVerificationCheck.id,
    findings,
    items: itemsOf('part', delivery.claimed, flagged),
  };
}
