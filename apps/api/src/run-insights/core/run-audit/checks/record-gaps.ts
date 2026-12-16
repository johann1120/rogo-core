// `record.gaps@1`: the record lists a gap it was not expected to have (`expected: false`) — a
// transcript that could not be read, code that could not be bundled. Expected gaps (a Null or
// system agent's transcript, a person's own editor, a hosted session, logs past Loki's
// retention) are counted, never failed.

import type { RecordView } from '../../run-analysis/checks/record-view.js';
import type { FindingDraft } from '../../run-analysis/domain/finding.js';
import { type AuditCheck, findingOf, resultOf } from './audit-check.js';

// The step a gap belongs to: the attempt its role names, else the part it is of (`cr`, `logs`).
function stepOf(view: RecordView, role: string): string {
  const attempt = view.attempts.find(
    (a) => role === `code/${a.key}` || role.startsWith(`transcripts/${a.key}/`),
  );
  return attempt?.activityType ?? role.split('/')[0] ?? role;
}

export const recordGaps: AuditCheck = {
  id: 'record.gaps@1',
  title: 'The record has no gap it was not expected to have',
  severity: 'advisory',
  run(view) {
    const expected = view.gaps.filter((gap) => gap.expected).length;
    const findings: FindingDraft[] = view.gaps
      .filter((gap) => !gap.expected)
      .map((gap) =>
        findingOf('advisory', {
          category: 'record_gap',
          target: 'rogo_code',
          title: `The record is missing ${gap.kind} (${gap.reason}) for ${gap.role}`,
          step: stepOf(view, gap.role),
          key: `${gap.kind}:${gap.reason}`,
          evidence: [{ role: gap.role, note: gap.detail ?? gap.reason }],
        }),
      );
    return resultOf(true, findings, { expected, unexpected: findings.length });
  },
};
