// The design-review verdict: the shared shape both a person and the headless
// reviewer produce, its gate, and the mapping down to what the workflow reads.
//
// The mapping is the part worth pinning. Two of the three verdicts approve,
// and if that ever drifts, an "approved with conditions" would send a design
// back for revision — or worse, a revise would let it through. The mapping and
// the schema's refusals are pinned end to end, through the verdict route, by
// test/integration/design-review.int.spec.ts.

import { describe, expect, it } from 'vitest';
import type { DesignReviewGateContext } from '../../../src/change-requests/core/activities/design-review/gate.js';
import { designReviewGateReason } from '../../../src/change-requests/core/activities/design-review/gate.js';
import { nullDesignReviewPayload } from '../../../src/change-requests/core/activities/design-review/null-payload.js';
import { renderDesignReviewDocs } from '../../../src/change-requests/core/activities/design-review/renderers.js';
import type { DesignReviewVerdict } from '../../../src/change-requests/core/activities/design-review/schema.js';
import {
  designReviewVerdictSchema,
  renderVerdictSummary,
  verdictDecision,
} from '../../../src/change-requests/core/activities/design-review/schema.js';

function ctx(over: Partial<DesignReviewGateContext> = {}): DesignReviewGateContext {
  return {
    revisionId: 1,
    knownSections: ['design#approach', 'alternatives#alternatives'],
    mustAnswerQuestionIds: [],
    adoptedQuestionIds: [],
    // L1 unless a test says otherwise — the level the gate would tell a
    // review that runs outside a level-selecting gate.
    assuranceLevel: 1,
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    attestation: { producers: [], pathExists: null },
    ...over,
  };
}

function verdict(over: Partial<DesignReviewVerdict> = {}): DesignReviewVerdict {
  return designReviewVerdictSchema.parse({
    verdict: 'approve',
    revisionId: 1,
    conditions: [],
    comments: [],
    mustAnswer: [],
    ...over,
  });
}

const COMMENT = {
  id: 'c1',
  doc: 'design/design.md',
  sectionId: 'design#approach',
  comment: ['The queue is not named.'],
  kind: 'must_fix' as const,
};

describe('the schema', () => {
  it('accepts a plain approve with nothing attached', () => {
    expect(() => verdict()).not.toThrow();
  });
});

describe('renderVerdictSummary — the string channel', () => {
  it('names the revision, the conditions and the comments', () => {
    const summary = renderVerdictSummary(
      verdict({
        verdict: 'approve_with_conditions',
        conditions: [{ id: 'cond-1', condition: 'Load-test the queue', checkAt: 'planning' }],
      }),
    );
    expect(summary).toContain('Approved with 1 condition(s) (revision 1).');
    expect(summary).toContain('[condition @planning] cond-1: Load-test the queue');
  });
});

describe('gate — R1 revision', () => {
  it('allows a verdict on the revision under review', () => {
    expect(designReviewGateReason(verdict(), ctx())).toBeNull();
  });

  it('rejects a verdict on a revision that has moved on', () => {
    const reason = designReviewGateReason(verdict({ revisionId: 1 }), ctx({ revisionId: 2 }));
    expect(reason).toMatch(/changed underneath you/);
  });
});

describe('gate — R2 anchors', () => {
  it('allows a comment on a section the design rendered', () => {
    expect(
      designReviewGateReason(verdict({ verdict: 'revise', comments: [COMMENT] }), ctx()),
    ).toBeNull();
  });

  it('rejects a comment anchored to a section nobody wrote', () => {
    const reason = designReviewGateReason(
      verdict({
        verdict: 'revise',
        comments: [{ ...COMMENT, sectionId: 'Invented' }],
      }),
      ctx(),
    );
    expect(reason).toMatch(/Invented/);
  });

  it('names every valid anchor in the refusal, so the resubmit need not guess', () => {
    const reason = designReviewGateReason(
      verdict({ verdict: 'revise', comments: [{ ...COMMENT, sectionId: 'Invented' }] }),
      ctx(),
    );
    expect(reason).toContain(
      'A sectionId is one of the section ids the design renders, copied exactly: design#approach, alternatives#alternatives.',
    );
  });
});

describe('gate — R3 must-answer questions', () => {
  const withQuestions = ctx({ mustAnswerQuestionIds: ['dq-1', 'dq-2'] });

  it('allows an approval that answered every one', () => {
    const payload = verdict({
      mustAnswer: [
        { questionId: 'dq-1', answer: ['Yes'] },
        { questionId: 'dq-2', answer: ['No'] },
      ],
    });
    expect(designReviewGateReason(payload, withQuestions)).toBeNull();
  });

  it('rejects an approval that walked past one', () => {
    const payload = verdict({ mustAnswer: [{ questionId: 'dq-1', answer: ['Yes'] }] });
    expect(designReviewGateReason(payload, withQuestions)).toMatch(/dq-2/);
  });

  it('lets a revise leave them unanswered — they go back with the design', () => {
    const payload = verdict({ verdict: 'revise', comments: [COMMENT] });
    expect(designReviewGateReason(payload, withQuestions)).toBeNull();
  });

  it('rejects an answer to a question nobody asked', () => {
    const payload = verdict({ mustAnswer: [{ questionId: 'q9', answer: ['Sure'] }] });
    expect(designReviewGateReason(payload, withQuestions)).toMatch(/q9/);
  });

  it('names the must-answer ids when it refuses one nobody asked', () => {
    const payload = verdict({ mustAnswer: [{ questionId: 'q9', answer: ['Sure'] }] });
    expect(designReviewGateReason(payload, withQuestions)).toContain(
      'The must-answer question ids are: dq-1, dq-2.',
    );
    expect(designReviewGateReason(payload, ctx())).toContain('none — leave mustAnswer empty');
  });
});

describe('gate — R4 unique ids', () => {
  it('rejects two comments answering to one id', () => {
    const payload = verdict({
      verdict: 'revise',
      comments: [COMMENT, { ...COMMENT, comment: ['Something else'] }],
    });
    expect(designReviewGateReason(payload, ctx())).toMatch(/Duplicate comment id/);
  });

  it('rejects two conditions answering to one id', () => {
    const payload = verdict({
      verdict: 'approve_with_conditions',
      conditions: [
        { id: 'cond-1', condition: 'A', checkAt: 'planning' },
        { id: 'cond-1', condition: 'B', checkAt: 'final_review' },
      ],
    });
    expect(designReviewGateReason(payload, ctx())).toMatch(/Duplicate condition id/);
  });
});

describe('renderers', () => {
  it('writes the verdict where a person will read it', () => {
    const docs = renderDesignReviewDocs({
      crNumber: 7,
      crSlug: 'add-subtract',
      crTitle: 'Add subtract',
      payload: verdict({
        verdict: 'approve_with_conditions',
        conditions: [{ id: 'cond-1', condition: 'Load-test the queue', checkAt: 'planning' }],
      }),
    });
    expect(docs[0]?.relativePath).toBe('_rogo/change-requests/CR-7-add-subtract/design/review.md');
    expect(docs[0]?.content).toContain('**Approved with conditions** — revision 1');
    expect(docs[0]?.content).toContain('**cond-1** (checked at planning)');
  });

  it('names empty sections rather than dropping them', () => {
    const docs = renderDesignReviewDocs({
      crNumber: 7,
      crSlug: 'x',
      crTitle: 'X',
      payload: verdict(),
    });
    expect(docs[0]?.content).toContain('None — the approval carries no conditions.');
    expect(docs[0]?.content).toContain('None — nothing the design must change.');
  });
});

describe('null payload', () => {
  it('approves, so the hermetic run converges', () => {
    for (const scenario of ['minimal', 'full'] as const) {
      const payload = nullDesignReviewPayload(scenario, {
        revisionId: 1,
        mustAnswerQuestionIds: [],
      });
      expect(designReviewVerdictSchema.safeParse(payload).success).toBe(true);
      expect(designReviewGateReason(payload, ctx())).toBeNull();
      expect(verdictDecision(payload.verdict)).toBe('approved');
    }
  });
});
