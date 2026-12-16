// The review protocol's rule (design-review-convergence 8.3): one reusable rule, every finding
// per denial — a blocking finding without toHold, a low-confidence or out-of-scope block, a
// question or an in-scope suggestion — and a person exempt from all of it. The thread rules (a
// missing reply, a re-raised thread, a replied thread left unclosed, unknown thread ids) went with
// the review threads (obligation-list-review-and-scoped-revision 5.4): a doer owes the rule
// nothing, and a reviewer's past `threadId` or `closes` is judged by nothing.

import { describe, expect, it } from 'vitest';
import { solutionDesignProtocol } from '../../../../src/change-requests/core/activities/solution-design/review-protocol.js';
import type { ReviewProtocolGateContext } from '../../../../src/change-requests/core/review-protocol/adapter.js';
import {
  protocolGateFindings,
  renderReviewProtocolFinding,
  reviewProtocolRule,
} from '../../../../src/change-requests/core/review-protocol/rule.js';

import { finding, must } from './_entries.js';

const L2 = 'design_review_l2';

function ctx(over: Partial<ReviewProtocolGateContext> = {}): ReviewProtocolGateContext {
  return {
    submittedBy: 'agent',
    run: { activityType: L2, memberKey: null },
    round: 2,
    ...over,
  };
}

const codes = (findings: { rule: string }[]) => findings.map((f) => f.rule);

describe('the doer', () => {
  it('owes the protocol nothing: no reply is asked, a past reply is not judged', () => {
    const designer = ctx({ run: { activityType: 'solution_architect', memberKey: null } });
    expect(reviewProtocolRule({ context: designer })).toEqual([]);
    expect(
      protocolGateFindings(
        solutionDesignProtocol,
        { replies: [{ threadId: 'T9', kind: 'fixed' }] } as never,
        { reviewProtocol: designer } as never,
      ),
    ).toEqual([]);
  });
});

describe('the reviewer', () => {
  it('a blocking finding without toHold is refused; a non-blocking one owes none', () => {
    const found = reviewProtocolRule({
      context: ctx(),
      reviewer: {
        findings: [
          finding('c1', { toHold: undefined }),
          finding('c2', { toHold: '  ', anchor: 'x' }),
          finding('c3', { toHold: undefined, blocking: false, anchor: 'y' }),
        ],
      },
    });
    expect(found).toEqual([{ rule: 'blocking_finding_without_to_hold', findingIds: ['c1', 'c2'] }]);
  });

  it('a low-confidence blocking finding is refused — checked until sure, or dropped', () => {
    expect(
      codes(
        reviewProtocolRule({
          context: ctx(),
          reviewer: { findings: [finding('c1', { confidence: 'low' })] },
        }),
      ),
    ).toEqual(['blocking_finding_low_confidence']);
  });

  it('an out-of-scope finding never blocks', () => {
    expect(
      codes(
        reviewProtocolRule({
          context: ctx(),
          reviewer: { findings: [finding('c1', { outOfScope: true })] },
        }),
      ),
    ).toEqual(['blocking_finding_out_of_scope']);
  });

  it("a past finding's threadId names nothing the rule checks", () => {
    const past = Object.assign(finding('c5'), { threadId: 'T7' });
    expect(reviewProtocolRule({ context: ctx(), reviewer: { findings: [past] } })).toEqual([]);
  });
});

// A reviewer's submission, with its questions.
function judge(
  findings: ReturnType<typeof finding>[],
  questions: { id: string; text: string }[] = [],
  over: Partial<ReviewProtocolGateContext> = {},
) {
  return reviewProtocolRule({ context: ctx(over), reviewer: { findings, questions } });
}

// obligation-list-review 1.2: a review is attestations, disputes and a verdict.
describe('a review asks nothing and suggests nothing in scope', () => {
  const nonBlocking = { blocking: false, toHold: undefined, obligationId: undefined };

  it('a question comment is refused', () => {
    const found = judge([finding('c1', { ...nonBlocking, kind: 'question' })]);
    expect(found).toEqual([{ rule: 'review_comment_question', findingIds: ['c1'] }]);
    expect(renderReviewProtocolFinding(must(found[0]))).toMatch(
      /dispute the obligation it fails, or drop it/,
    );
  });

  it('a suggestion is refused — about this change it is a dispute or nothing', () => {
    const found = judge([finding('c1', { ...nonBlocking, kind: 'suggestion' })]);
    expect(found).toEqual([{ rule: 'review_comment_suggestion_in_scope', findingIds: ['c1'] }]);
    expect(renderReviewProtocolFinding(must(found[0]))).toMatch(
      /dispute the obligation it fails .*or drop it/,
    );
  });

  it('an out-of-scope suggestion is allowed — it becomes a follow-up', () => {
    expect(
      judge([finding('c1', { ...nonBlocking, kind: 'suggestion', outOfScope: true })]),
    ).toEqual([]);
  });

  it('a must_fix, and a finding whose contract weighs it by severity, are not asks', () => {
    expect(
      judge([finding('c1', { kind: 'must_fix' }), finding('f2', { blocking: false })]),
    ).toEqual([]);
  });

  it('a questions[] entry is refused, naming it', () => {
    const found = judge([], [{ id: 'q1', text: 'Is the retry keyed?' }]);
    expect(found).toEqual([{ rule: 'review_questions_asked', ids: ['q1'] }]);
    expect(renderReviewProtocolFinding(must(found[0]))).toMatch(/q1/);
  });

  it('every refusal together, in round 1 and later alike', () => {
    expect(
      codes(
        judge(
          [
            finding('c5', { ...nonBlocking, kind: 'question' }),
            finding('c6', { ...nonBlocking, kind: 'suggestion', anchor: 'design#rollout' }),
          ],
          [{ id: 'q1', text: 'Why?' }],
          { round: 1 },
        ),
      ),
    ).toEqual([
      'review_comment_question',
      'review_comment_suggestion_in_scope',
      'review_questions_asked',
    ]);
  });

  it('a person may ask and suggest', () => {
    expect(
      judge(
        [
          finding('c1', { ...nonBlocking, kind: 'question' }),
          finding('c2', { ...nonBlocking, kind: 'suggestion' }),
        ],
        [{ id: 'q1', text: 'Is the retry keyed?' }],
        { submittedBy: 'person' },
      ),
    ).toEqual([]);
  });
});

describe('a person', () => {
  it('is exempt from every rule', () => {
    expect(
      reviewProtocolRule({
        context: ctx({ submittedBy: 'person' }),
        reviewer: { findings: [finding('c5', { toHold: undefined, confidence: 'low' })] },
      }),
    ).toEqual([]);
  });
});
