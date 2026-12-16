// `submits.rejected@1`: an attempt had its submit refused at least THRESHOLD times — the schema
// and the model disagreeing (`schema`), or the contract's own rule saying the work was not done
// (`gate`). Each refusal is a full model round trip spent rewriting a payload.

import type { AttemptView } from '../../run-analysis/checks/record-view.js';
import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { type AuditCheck, findingOf, resultOf } from './audit-check.js';
import { attemptEvidence, rowsOf, textOf } from './reads.js';

// A constant of this version: changing it is `submits.rejected@2`.
const THRESHOLD = 3;

function kindsOf(attempt: AttemptView): string {
  const kinds = new Set(
    rowsOf(attempt.submitRejections).map((rejection) => textOf(rejection, 'kind') ?? 'unknown'),
  );
  return [...kinds].toSorted((a, b) => a.localeCompare(b)).join('+') || 'unknown';
}

export const submitsRejected: AuditCheck = {
  id: 'submits.rejected@1',
  title: `No attempt had ${String(THRESHOLD)} or more submits refused`,
  severity: 'advisory',
  run(view) {
    const submitting = view.attempts.filter(
      (a) => a.submitAttempts !== null || a.submitRejections !== null,
    );
    let refused = 0;
    const findings: FindingDraft[] = [];
    for (const attempt of submitting) {
      const count = attempt.submitRejections?.length ?? 0;
      refused += count;
      if (count < THRESHOLD) continue;
      const made = attempt.submitAttempts === null ? '' : ` of ${String(attempt.submitAttempts)}`;
      findings.push(
        findingOf('advisory', {
          category: 'submits_rejected',
          target: 'rogo_contract',
          title: `${attempt.activityType} had ${String(count)}${made} submits refused`,
          step: attempt.activityType,
          key: kindsOf(attempt),
          evidence: [attemptEvidence(attempt, `submitRejections: ${String(count)}`)],
        }),
      );
    }
    return resultOf(submitting.length > 0, findings, { refused, threshold: THRESHOLD });
  },
};
