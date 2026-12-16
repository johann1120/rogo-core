// `documents.truncated@1` (rogo-admin `truncated`): the delivery cap dropped documents from what
// an activity record was given. Judged on the delivery its last attempt ran with.

import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { type AuditCheck, findingOf, resultOf } from './audit-check.js';
import { activityRuns, attemptEvidence, lastDelivery } from './reads.js';

export const documentsTruncated: AuditCheck = {
  id: 'documents.truncated@1',
  title: 'No step had documents cut by the delivery cap',
  severity: 'advisory',
  run(view) {
    let applicable = false;
    const findings: FindingDraft[] = [];
    for (const run of activityRuns(view)) {
      const delivery = lastDelivery(run);
      if (delivery === null) continue;
      applicable = true;
      for (const documentId of delivery.truncated) {
        findings.push(
          findingOf('advisory', {
            category: 'document_truncated',
            target: 'target_documents',
            title: `${run.activityType}'s delivery cap dropped ${documentId}`,
            step: run.activityType,
            key: documentId,
            evidence: [attemptEvidence(run.last, 'documentsDelivered.truncated')],
          }),
        );
      }
    }
    return resultOf(applicable, findings);
  },
};
