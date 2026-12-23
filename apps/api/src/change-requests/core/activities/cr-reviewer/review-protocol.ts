// The final review's review-protocol adapter (design-review-convergence 8.2): its issues are the
// findings — a `blocker` blocks — named by the id Rogo numbers them by. Its finding rules and
// its out-of-scope follow-ups apply, and any anchor kind is its.
//
// It reviews no one doer delivery: it aggregates the developer's level
// (plan-review-on-the-shared-doer-reviewer-base 5.5, `review-protocol/aggregate-review.ts`) — every
// phase's delivery by its exact id, attested phase by phase, and from its second round the
// change-request-scope fix, the delivery under review — over the whole CR's tree.

import { crReviewIssueIds } from '@rogo/api-schemas';

import type { ReviewerProtocolAdapter } from '../../review-protocol/adapter.js';
import { attestationsIn, findingProtocolOf, questionsIn } from '../../review-protocol/adapter.js';

import { developerLevel } from '../developer/level.js';
import type { CrReviewGateContext } from './gate.js';
import type { SubmitReviewInput } from './schema.js';

export const crReviewProtocol: ReviewerProtocolAdapter<SubmitReviewInput, CrReviewGateContext> = {
  side: 'reviewer',
  anchorKinds: ['any'],
  contextOf: (ctx) => ctx.reviewProtocol,
  findingsOf: (payload) => {
    const ids = crReviewIssueIds(payload.issues);
    return payload.issues.map((issue, position) => ({
      id: ids.at(position) ?? `i${String(position + 1)}`,
      anchor: null,
      text: issue.description.join(' '),
      blocking: issue.severity === 'blocker',
      ...findingProtocolOf({ ...issue, files: undefined }),
    }));
  },
  questionsOf: questionsIn,
  attestationsOf: (payload) => attestationsIn(payload.upstreamConformance),
  aggregates: developerLevel.id,
};
