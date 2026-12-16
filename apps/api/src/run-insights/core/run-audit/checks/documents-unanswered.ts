// `documents.unanswered@1` (rogo-admin `unanswered`): a blocking document was delivered to an
// activity record whose last attempt never got an allow — it failed, was cancelled, or never
// submitted. Judged per record by its last attempt, so a retry that succeeded is no finding.

import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { type AuditCheck, findingOf, resultOf } from './audit-check.js';
import { activityRuns, allowed, attemptEvidence, blockingIds, lastDelivery } from './reads.js';

export const documentsUnanswered: AuditCheck = {
  id: 'documents.unanswered@1',
  title: 'Every blocking document a step was given was answered',
  severity: 'blocking',
  run(view) {
    let applicable = false;
    const findings: FindingDraft[] = [];
    for (const run of activityRuns(view)) {
      const blocking = blockingIds(lastDelivery(run));
      if (blocking.length === 0) continue;
      applicable = true;
      if (allowed(run.last)) continue;
      for (const documentId of blocking) {
        findings.push(
          findingOf('blocking', {
            category: 'document_unanswered',
            target: 'rogo_contract',
            title: `${run.activityType} was given blocking ${documentId} and never got an allow (its last attempt ended ${run.last.status})`,
            step: run.activityType,
            key: documentId,
            evidence: [attemptEvidence(run.last, `last attempt ${run.last.status}`)],
          }),
        );
      }
    }
    return resultOf(applicable, findings);
  },
};
