// The code review's review-protocol adapter (design-review-convergence 8.2): its findings are the
// protocol's — a `blocking` severity blocks, `file:line` is the anchor.

import { findingClaimOwed } from '@rogo/api-schemas';
import type { ReviewerProtocolAdapter } from '../../review-protocol/adapter.js';
import { attestationsIn, findingProtocolOf, questionsIn } from '../../review-protocol/adapter.js';
import { closedRowsIn } from '../../review-protocol/closed-rows.js';

import type { CodeReviewGateContext } from './gate.js';
import type { CodeReviewPayload } from './schema.js';

export const codeReviewProtocol: ReviewerProtocolAdapter<CodeReviewPayload, CodeReviewGateContext> =
  {
    side: 'reviewer',
    anchorKinds: ['path_line', 'test'],
    contextOf: (ctx) => ctx.reviewProtocol,
    findingsOf: (payload) =>
      payload.findings.map((finding) => ({
        id: finding.id,
        anchor: `${finding.file}:${String(finding.line)}`,
        text: finding.finding.join(' '),
        blocking: finding.severity === 'blocking',
        ...findingProtocolOf(finding),
      })),
    questionsOf: questionsIn,
    // Each blocking finding targets one file of the developer's report it reviews: its `target`,
    // else its `file:line` (verified-review-cycle 5.2).
    findingTargets: true,
    // Its answers to the findings of its last verdict, from round 2 on (verified-review-cycle 5.5).
    closedRowsOf: closedRowsIn,
    attestationsOf: (payload) => attestationsIn(payload.upstreamConformance),
    // Each finding's claim about the code, checked by the one verifier before the developer sees
    // it (verified-review-cycle 11.3).
    findingClaimsOf: (payload) =>
      payload.findings.map((finding) => ({
        findingId: finding.id,
        blocking: finding.severity === 'blocking',
        claim: finding.claim ?? null,
        owed: findingClaimOwed(finding),
      })),
  };
