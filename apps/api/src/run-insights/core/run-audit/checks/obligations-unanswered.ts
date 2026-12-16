// `obligations.unanswered@1` (`audit@4`, design-review-convergence 7.9): a doer's allowed record
// left a `must` or `explain` obligation on the list it stamped without an answer — no row for its
// document, or a `holds` row with no answer for the item. The gate refuses that at submit, so a
// finding means a path round it (a person's delivery, a fallback) let it through. One finding per
// producer type and obligation; records from before the ledger are `documents.unanswered`'s.

import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { type AuditCheck, findingOf, resultOf } from './audit-check.js';
import { obligationLedger } from './obligation-ledger.js';
import { isOwed } from './obligation-reads.js';
import { attemptEvidence } from './reads.js';

export const obligationsUnanswered: AuditCheck = {
  id: 'obligations.unanswered@1',
  title: 'Every doer answered every must and explain obligation on its list',
  severity: 'blocking',
  run(view) {
    const owed = obligationLedger(view).entries.filter(
      (entry) => entry.obligation.granularity === 'obligation' && isOwed(entry.obligation),
    );
    const seen = new Set<string>();
    const findings: FindingDraft[] = owed.flatMap((entry) => {
      const key = `${entry.producer.run.activityType}\n${entry.obligation.id}`;
      if (entry.answer !== null || seen.has(key)) return [];
      seen.add(key);
      return [
        findingOf('blocking', {
          category: 'obligation_unanswered',
          target: 'rogo_contract',
          title: `${entry.producer.run.activityType} left ${entry.obligation.level ?? ''} obligation ${entry.obligation.id} unanswered`,
          step: entry.producer.run.activityType,
          key: entry.obligation.id,
          evidence: [attemptEvidence(entry.producer.run.last, 'documentConformance')],
        }),
      ];
    });
    return resultOf(owed.length > 0, findings, { owed: owed.length });
  },
};
