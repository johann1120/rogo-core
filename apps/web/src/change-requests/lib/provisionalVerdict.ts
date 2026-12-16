// Whether a reviewer's record is the verdict that stands (design-review-convergence 8.4).
//
// A past CR's classifier: the questions round is gone (obligation-list-review-and-scoped-revision
// 5.3), its records stay, and they must read right. A reviewer that asked the doer questions
// submitted a PROVISIONAL verdict: the gate put the questions to the doer
// (`answer_review_questions`), then ran the reviewer again with the answers, and that re-run names
// the record it replaces in `inputData.parameters.supersedesRecordId`. The engine copied the
// questions onto the provisional record's output (`outputData.questions`).
//
//   - `superseded` — a later record names this one: its verdict never stood.
//   - `provisional` — it asked questions and nothing supersedes it yet: the doer is answering, or
//     the re-run has not delivered.
//   - `final` — every other record.
//
// The api's twin is `supersededRecordIds` (`review-protocol/deliveries.ts`), which the delivery
// reader (`gateDeliveriesOf`) uses to leave a superseded verdict out of the gate's deliveries.

import { SUPERSEDES_RECORD_PARAMETER } from '@rogo/api-schemas';

import type { ActivityRecordRow } from './snapshotTypes';

export type VerdictStanding = 'final' | 'provisional' | 'superseded';

/** Every record id a record of `records` names as the one it supersedes. */
export function supersededRecordIds(
  records: readonly Pick<ActivityRecordRow, 'inputData'>[],
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const record of records) {
    const parameters = record.inputData?.['parameters'];
    if (typeof parameters !== 'object' || parameters === null || Array.isArray(parameters)) {
      continue;
    }
    const id = new Map(Object.entries(parameters as Record<string, unknown>)).get(
      SUPERSEDES_RECORD_PARAMETER,
    );
    if (typeof id === 'string' && id !== '') ids.add(id);
  }
  return ids;
}

/** How many questions a record's output put to the doer (0 when none). */
export function questionsAsked(record: Pick<ActivityRecordRow, 'outputData'>): number {
  const questions = record.outputData?.['questions'];
  return Array.isArray(questions) ? questions.length : 0;
}

export function verdictStanding(
  record: Pick<ActivityRecordRow, 'id' | 'outputData'>,
  superseded: ReadonlySet<string>,
): VerdictStanding {
  if (superseded.has(record.id)) return 'superseded';
  return questionsAsked(record) > 0 ? 'provisional' : 'final';
}
