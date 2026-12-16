// What a final review's rejection asks for (`reviewAsks`, _plans/review-panels.md 1.3): every
// issue it raised, at its own severity — the final review's scale IS the `severity.md` one, so
// an issue's rank is its severity. A note asks nothing of the author, and is still an item a
// panel's consolidator disposes of, as a code review's nit is. The final review names no file
// and no anchor: an issue says where in its words.

import { crReviewIssueIds } from '@rogo/api-schemas';

import type { ReviewAsk, ReviewAskContext } from '../../structured-contract/contract.js';
import { factsOf } from '../../structured-contract/history-text.js';

import type { SubmitReviewInput } from './schema.js';

// Each issue keeps the id its review holds; one with none — a payload read without the stored
// schema's filler — gets the id that filler would have given it, so the ids never depend on
// which reader asked.
export function crReviewAsks(payload: SubmitReviewInput, _ctx: ReviewAskContext): ReviewAsk[] {
  const ids = crReviewIssueIds(payload.issues);
  return payload.issues.map((issue, position) => ({
    at: null,
    anchor: null,
    file: null,
    weight: issue.severity,
    id: ids.at(position) ?? null,
    rank: issue.severity,
    facts: factsOf(issue.description),
    evidence: [],
  }));
}
