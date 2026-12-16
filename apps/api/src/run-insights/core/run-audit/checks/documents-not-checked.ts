// `documents.not_checked@1` (rogo-admin `not_checked`): a blocking document's conformance row on
// an allowed step was not verified by the gate (`verified: not_checked`) — its evidence kind is
// one the gate cannot look up, or there was no worktree to look in.

import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { type AuditCheck, findingOf, resultOf } from './audit-check.js';
import {
  activityRuns,
  allowed,
  attemptEvidence,
  blockingIds,
  conformanceOf,
  lastDelivery,
} from './reads.js';

export const documentsNotChecked: AuditCheck = {
  id: 'documents.not_checked@1',
  title: "The gate verified every blocking document's conformance row",
  severity: 'blocking',
  run(view) {
    let applicable = false;
    const findings: FindingDraft[] = [];
    for (const run of activityRuns(view)) {
      if (!allowed(run.last)) continue;
      const rows = conformanceOf(run.last);
      const blocking = new Set(blockingIds(lastDelivery(run)));
      if (rows === null || blocking.size === 0) continue;
      applicable = true;
      for (const row of rows) {
        if (!blocking.has(row.documentId) || row.verified !== 'not_checked') continue;
        findings.push(
          findingOf('blocking', {
            category: 'document_not_checked',
            target: 'target_documents',
            title: `${run.activityType}'s ${row.status ?? 'unstated'} row for blocking ${row.documentId} was not verified by the gate`,
            step: run.activityType,
            key: row.documentId,
            evidence: [attemptEvidence(run.last, 'documentConformance, verified not_checked')],
          }),
        );
      }
    }
    return resultOf(applicable, findings);
  },
};
