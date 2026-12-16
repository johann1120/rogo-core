// The fixture level's reviewer (design-levels-adoption 1.4): its adapter — the `ReviewerAdapter`
// port alone — and its brief, which shows its producer's recorded checks the way every review's
// brief does (`withProducerChecks`).

import type { ReviewQuestion } from '@rogo/api-schemas';

import { withProducerChecks } from '../../../src/change-requests/core/doer-reviewer/recorded-checks.js';
import type { ReviewerAdapter } from '../../../src/change-requests/core/review-protocol/adapter.js';
import type { FixtureGateContext } from './doer.js';
import { FIXTURE_REGISTRY } from './registry.js';

export interface FixtureReviewPayload {
  verdict: 'approve' | 'revise';
  comments: { id: string; text: string; target: string; blocking: boolean }[];
  questions?: ReviewQuestion[];
}

export const fixtureReviewerAdapter: ReviewerAdapter<FixtureReviewPayload, FixtureGateContext> = {
  side: 'reviewer',
  anchorKinds: ['section'],
  contextOf: (ctx) => ctx.reviewProtocol,
  findingsOf: (payload) =>
    payload.comments.map((comment) => ({
      id: comment.id,
      anchor: comment.target,
      text: comment.text,
      blocking: comment.blocking,
      target: comment.target,
    })),
  attestationsOf: () => [],
  questionsOf: (payload) => [...(payload.questions ?? [])],
};

/** The reviewer's brief over its producer's latest output. */
export function fixtureReviewBrief(producerOutput: unknown): string | null {
  return withProducerChecks(
    ['## Reviewers this round', '- `fixture_review_l2` (you)'],
    producerOutput,
    FIXTURE_REGISTRY.checksOf('fixture'),
  );
}
