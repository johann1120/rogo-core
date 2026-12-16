// The design review's review-protocol adapter (design-review-convergence 8.2): its comments are
// the findings — a `must_fix` blocks, the section id is the anchor, the kind is told so the rule
// refuses a question and an in-scope suggestion (obligation-list-review 1.2); a `note_down` never
// blocks — it is passed down to the level below (design-levels-adoption 8.1) — and its questions
// and attestations are the protocol's own fields.

import type { ReviewerProtocolAdapter } from '../../review-protocol/adapter.js';
import { attestationsIn, findingProtocolOf, questionsIn } from '../../review-protocol/adapter.js';
import { closedRowsIn } from '../../review-protocol/closed-rows.js';

import type { DesignReviewGateContext } from './gate.js';
import type { DesignReviewVerdict } from './schema.js';

export const designReviewProtocol: ReviewerProtocolAdapter<
  DesignReviewVerdict,
  DesignReviewGateContext
> = {
  side: 'reviewer',
  anchorKinds: ['section'],
  contextOf: (ctx) => ctx.reviewProtocol,
  findingsOf: (payload) =>
    payload.comments.map((comment) => ({
      id: comment.id,
      anchor: comment.sectionId,
      text: comment.comment.join(' '),
      // An escape (verified-review-cycle 5.7) is kept, never blocking.
      blocking: comment.kind === 'must_fix' && comment.escaped !== true,
      kind: comment.kind,
      ...findingProtocolOf(comment),
    })),
  questionsOf: questionsIn,
  // Each blocking finding targets one part of the delivery it reviews (verified-review-cycle 5.2).
  findingTargets: true,
  // Its answers to the findings of its last verdict, from round 2 on (verified-review-cycle 5.5).
  closedRowsOf: closedRowsIn,
  // Its gate's escapes are recorded and routed to a design correction (verified-review-cycle 5.7,
  // 7.2).
  recordsEscapes: true,
  attestationsOf: (payload) => attestationsIn(payload.upstreamConformance),
};
