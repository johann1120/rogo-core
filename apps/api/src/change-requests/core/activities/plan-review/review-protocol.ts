// The plan review's review-protocol adapter (design-review-convergence 8.2): its comments are the
// findings — a `must_fix` blocks, the step (`P2.S1`) or phase id is the anchor (none: the plan as
// a whole), the kind is told so the rule refuses a question and an in-scope suggestion
// (obligation-list-review 1.2); a `note_down` never blocks — it is passed down to the level below
// (design-levels-adoption 8.1).

import type { ReviewerProtocolAdapter } from '../../review-protocol/adapter.js';
import { attestationsIn, findingProtocolOf, questionsIn } from '../../review-protocol/adapter.js';
import { closedRowsIn } from '../../review-protocol/closed-rows.js';

import type { PlanReviewGateContext } from './gate.js';
import { planReviewCommentAnchor, type SubmitPlanReviewInput } from './schema.js';

export const planReviewProtocol: ReviewerProtocolAdapter<
  SubmitPlanReviewInput,
  PlanReviewGateContext
> = {
  side: 'reviewer',
  anchorKinds: ['phase', 'step'],
  contextOf: (ctx) => ctx.reviewProtocol,
  findingsOf: (payload) =>
    payload.comments.map((comment) => ({
      id: comment.id,
      anchor: planReviewCommentAnchor(comment),
      text: comment.comment.join(' '),
      blocking: comment.kind === 'must_fix',
      kind: comment.kind,
      ...findingProtocolOf(comment),
    })),
  questionsOf: questionsIn,
  // Each blocking finding targets one part of the delivery it reviews (verified-review-cycle 5.2).
  findingTargets: true,
  // Its answers to the findings of its last verdict, from round 2 on (verified-review-cycle 5.5).
  closedRowsOf: closedRowsIn,
  attestationsOf: (payload) => attestationsIn(payload.upstreamConformance),
};
