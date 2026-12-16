// `documents.fresh_fallback@1` (rogo-admin `fresh_fallback`): a step meant to read the CR's
// committed (pinned) document profile compiled a fresh one instead, and said why.

import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { type AuditCheck, findingOf, resultOf } from './audit-check.js';
import { activityRuns, attemptEvidence, lastDelivery, tailOf } from './reads.js';

export const documentsFreshFallback: AuditCheck = {
  id: 'documents.fresh_fallback@1',
  title: 'Every step that should read the pinned document profile read it',
  severity: 'advisory',
  run(view) {
    let applicable = false;
    const findings: FindingDraft[] = [];
    for (const run of activityRuns(view)) {
      const delivery = lastDelivery(run);
      if (delivery === null) continue;
      applicable = true;
      if (delivery.mode !== 'fresh' || delivery.fallbackReason === null) continue;
      findings.push(
        findingOf('advisory', {
          category: 'document_fresh_fallback',
          target: 'rogo_code',
          title: `${run.activityType} fell back to a fresh document profile${tailOf(': ', delivery.fallbackReason)}`,
          step: run.activityType,
          key: 'pinned_profile',
          evidence: [attemptEvidence(run.last, 'documentsDelivered.fallbackReason')],
        }),
      );
    }
    return resultOf(applicable, findings);
  },
};
