// The carry of a revise (obligation-list-review-and-scoped-revision 3.2, 3.3): the answers a
// doer's revise delivered exactly as its base gave them — carried by the merge
// (`revise-merge.ts`), never re-typed — and the base they came from, stamped on the doer's output
// (`outputOf`, `obligations.ts`). PURE.

import type { DocumentConformance } from '@rogo/api-schemas';

import { reviseOf } from '../review-protocol/revise-base.js';

// The output key a revise's carried answers are stamped under (the answer item's schema takes no
// extra field, so the carry is recorded beside the answers, not on each).
export const CARRIED_ANSWERS_KEY = 'carriedAnswers';

export interface CarriedAnswers {
  droppedDocuments?: string[];
  // The base delivery the answers were carried from.
  from: string;
  // The obligations (`<documentId>#<n>`) whose answers the revise carried unchanged.
  obligations: string[];
}

/**
 * The answers a revise delivered exactly as its base gave them, and the base they came from; null
 * when the run is not a revise or the contract answers no obligations.
 */
export function carriedAnswersOf<TPayload>(
  answering: { answersOf(payload: TPayload): readonly DocumentConformance[] } | undefined,
  payload: TPayload,
  ctx: unknown,
): CarriedAnswers | null {
  const revise = reviseOf(ctx);
  if (answering === undefined || revise === undefined) return null;
  const before = answerItems(answering.answersOf(revise.basePayload as TPayload));
  const after = answerItems(answering.answersOf(payload));
  const obligations = [...after].filter(([id, json]) => before.get(id) === json).map(([id]) => id);
  return {
    from: revise.baseRecordId,
    obligations,
    ...(revise.droppedDocuments !== undefined && { droppedDocuments: revise.droppedDocuments }),
  };
}

function answerItems(rows: readonly DocumentConformance[]): Map<string, string> {
  const items = new Map<string, string>();
  for (const row of rows) {
    for (const item of row.items ?? []) {
      items.set(`${row.documentId}#${String(item.n)}`, JSON.stringify(item));
    }
  }
  return items;
}
