// `documents.missing@1` (rogo-admin `missing`): an activity record whose last attempt got an allow
// has no conformance row for a blocking document it was given. A step whose contract files no rows
// is judged too: its blocking documents were delivered and no one said they were met — true, and
// the reason to gate it (parity with rogo-admin, run-audit-service.md 6.2).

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

export const documentsMissing: AuditCheck = {
  id: 'documents.missing@1',
  title: 'An allowed step filed a conformance row for every blocking document it was given',
  severity: 'blocking',
  run(view) {
    let applicable = false;
    const findings: FindingDraft[] = [];
    for (const run of activityRuns(view)) {
      if (!allowed(run.last)) continue;
      const blocking = blockingIds(lastDelivery(run));
      if (blocking.length === 0) continue;
      applicable = true;
      const filed = new Set((conformanceOf(run.last) ?? []).map((row) => row.documentId));
      for (const documentId of blocking.filter((id) => !filed.has(id))) {
        findings.push(
          findingOf('blocking', {
            category: 'document_missing',
            target: 'rogo_contract',
            title: `${run.activityType} was allowed with no conformance row for blocking ${documentId}`,
            step: run.activityType,
            key: documentId,
            evidence: [attemptEvidence(run.last, 'documentConformance')],
          }),
        );
      }
    }
    return resultOf(applicable, findings);
  },
};
