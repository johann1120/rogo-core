// The pure core of the design-review surface. No React, no fetch — the same
// discipline as agent-session/projection.spec.ts.
//
// What is worth pinning here is the arithmetic nobody can see: progress is
// derived from the dispositions and stored nowhere, the verdict gates are a
// truth table over those dispositions plus the must-answers, and a hydrate
// carrying a new revision has to throw the working set away rather than carry
// opinions onto text that no longer exists.

import { describe, expect, it } from 'vitest';

import {
  buildVerdict,
  foldReview,
  initialReviewState,
  mustAnswerResponses,
  noteRequired,
  prefilledConditions,
  prefilledReviseComments,
  progress,
  type ReviewAction,
  type ReviewUiState,
  reviewableSections,
  summarySections,
  verdictGates,
} from './reviewReducer';
import type { DesignReviewStatePayload, MustAnswerQuestion, RedlineSection } from './reviewTypes';

function section(over: Partial<RedlineSection> & { id: string }): RedlineSection {
  return {
    doc: 'design.md',
    title: over.id,
    blocks: [{ kind: 'prose', spans: [{ op: 'equal', text: 'body' }] }],
    contentHash: `hash-${over.id}`,
    changed: false,
    status: 'unchanged',
    ...over,
  };
}

function payload(over: Partial<DesignReviewStatePayload> = {}): DesignReviewStatePayload {
  return {
    revisionId: 1,
    priorRevisionId: null,
    documents: ['design.md'],
    sections: [section({ id: 'design#context' }), section({ id: 'design#approach' })],
    alternatives: [],
    traceability: { rows: [], notAddressed: [], derivedRequirements: [] },
    highLevelDesign: null,
    mustAnswer: [],
    verdict: null,
    ...over,
  };
}

function question(over: Partial<MustAnswerQuestion> & { id: string }): MustAnswerQuestion {
  return { question: `q ${over.id}`, context: null, answer: null, ...over };
}

function fold(actions: readonly ReviewAction[], from = initialReviewState()): ReviewUiState {
  return actions.reduce((state, action) => foldReview(state, action), from);
}

const hydrated = (over: Partial<DesignReviewStatePayload> = {}): ReviewUiState =>
  fold([{ kind: 'hydrate', review: payload(over) }]);

const accept = (sectionId: string): ReviewAction => ({
  kind: 'dispositionSet',
  sectionId,
  disposition: { verb: 'accept', note: '' },
});

const flag = (sectionId: string, note: string): ReviewAction => ({
  kind: 'dispositionSet',
  sectionId,
  disposition: { verb: 'flag', note },
});

describe('hydrate', () => {
  it('takes the server payload as authoritative', () => {
    const state = hydrated();
    expect(state.review?.revisionId).toBe(1);
    expect(state.error).toBeNull();
  });

  it('keeps dispositions across a poll of the same revision', () => {
    const state = fold(
      [accept('design#context'), { kind: 'hydrate', review: payload() }],
      hydrated(),
    );
    expect(progress(state)).toEqual({ done: 1, total: 2 });
  });

  it('drops a disposition for a section the payload no longer carries', () => {
    const state = fold(
      [
        accept('design#context'),
        { kind: 'hydrate', review: payload({ sections: [section({ id: 'design#approach' })] }) },
      ],
      hydrated(),
    );
    expect(state.dispositions).toEqual({});
  });

  it('clears the working set when a new revision lands mid-review', () => {
    const state = fold(
      [
        accept('design#context'),
        { kind: 'answerSet', questionId: 'dq-1', text: 'yes' },
        { kind: 'hydrate', review: payload({ revisionId: 2, priorRevisionId: 1 }) },
      ],
      hydrated(),
    );
    expect(state.dispositions).toEqual({});
    expect(state.answers).toEqual({});
    expect(progress(state)).toEqual({ done: 0, total: 2 });
  });

  it('seeds answers from the server and lets a local edit win within a revision', () => {
    const answered = payload({
      mustAnswer: [question({ id: 'dq-1', answer: { text: 'from server', answeredAt: null } })],
    });
    const state = fold([
      { kind: 'hydrate', review: answered },
      { kind: 'answerSet', questionId: 'dq-1', text: 'from reviewer' },
      { kind: 'hydrate', review: answered },
    ]);
    expect(mustAnswerResponses(state)).toEqual([{ questionId: 'dq-1', answer: ['from reviewer'] }]);
  });

  it('reads a verdict already on the record as posted', () => {
    const state = hydrated({
      verdict: { verdict: 'approve', revisionId: 1, conditions: [], comments: [], mustAnswer: [] },
    });
    expect(state.verdictPosted).toBe(true);
  });
});

describe('section partitioning', () => {
  const withSummary = payload({
    sections: [
      section({ id: 'review-summary#summary', doc: 'review-summary.md' }),
      section({ id: 'design#context' }),
    ],
  });

  it('lands the review summary in its own card, out of the reviewable set', () => {
    const state = fold([{ kind: 'hydrate', review: withSummary }]);
    expect(summarySections(state).map((s) => s.id)).toEqual(['review-summary#summary']);
    expect(reviewableSections(state).map((entry) => entry.section.id)).toEqual(['design#context']);
  });

  it('does not count the summary toward progress', () => {
    const state = fold([{ kind: 'hydrate', review: withSummary }, accept('design#context')]);
    expect(progress(state)).toEqual({ done: 1, total: 1 });
  });
});

describe('dispositions', () => {
  it('overlays the verb onto the section', () => {
    const state = fold([flag('design#context', 'this worries me')], hydrated());
    const entry = reviewableSections(state).find((s) => s.section.id === 'design#context');
    expect(entry?.disposition).toEqual({ verb: 'flag', note: 'this worries me' });
  });

  it('clears back to unreviewed', () => {
    const state = fold(
      [accept('design#context'), { kind: 'dispositionCleared', sectionId: 'design#context' }],
      hydrated(),
    );
    expect(progress(state)).toEqual({ done: 0, total: 2 });
  });

  it('requires a note for everything except accept', () => {
    expect(noteRequired('accept')).toBe(false);
    expect(noteRequired('edit')).toBe(true);
    expect(noteRequired('question')).toBe(true);
    expect(noteRequired('flag')).toBe(true);
  });
});

describe('verdictGates', () => {
  it('locks every verdict until every section has a verb (req §20)', () => {
    const gates = verdictGates(fold([accept('design#context')], hydrated()));
    expect(gates.allDispositioned).toBe(false);
    expect(gates.canApprove).toBe(false);
    expect(gates.canApproveWithConditions).toBe(false);
    expect(gates.canRevise).toBe(false);
    expect(gates.blockedReasons).toContain('1 section(s) not yet reviewed');
  });

  it('unlocks approve when every section is accepted', () => {
    const gates = verdictGates(
      fold([accept('design#context'), accept('design#approach')], hydrated()),
    );
    expect(gates.canApprove).toBe(true);
    expect(gates.canApproveWithConditions).toBe(true);
    expect(gates.canRevise).toBe(false);
    expect(gates.blockedReasons).toContain('every section is accepted — nothing to send back');
  });

  it('one objection swaps approve for conditions and revise', () => {
    const gates = verdictGates(
      fold([accept('design#context'), flag('design#approach', 'not convinced')], hydrated()),
    );
    expect(gates.canApprove).toBe(false);
    expect(gates.canApproveWithConditions).toBe(true);
    expect(gates.canRevise).toBe(true);
  });

  it('an unanswered must-answer blocks both approve verbs but never revise (req §21)', () => {
    const state = fold(
      [accept('design#context'), flag('design#approach', 'not convinced')],
      hydrated({ mustAnswer: [question({ id: 'dq-1' })] }),
    );
    const gates = verdictGates(state);
    expect(gates.mustAnswered).toBe(false);
    expect(gates.canApprove).toBe(false);
    expect(gates.canApproveWithConditions).toBe(false);
    expect(gates.canRevise).toBe(true);
    expect(gates.blockedReasons).toContain('1 must-answer question(s) unanswered');
  });

  it('answering it unlocks the approve verbs', () => {
    const state = fold(
      [
        accept('design#context'),
        accept('design#approach'),
        { kind: 'answerSet', questionId: 'dq-1', text: 'yes, one hour is fine' },
      ],
      hydrated({ mustAnswer: [question({ id: 'dq-1' })] }),
    );
    expect(verdictGates(state).canApprove).toBe(true);
  });

  it('treats a whitespace-only answer as unanswered', () => {
    const state = fold(
      [
        accept('design#context'),
        accept('design#approach'),
        { kind: 'answerSet', questionId: 'dq-1', text: '   ' },
      ],
      hydrated({ mustAnswer: [question({ id: 'dq-1' })] }),
    );
    expect(verdictGates(state).mustAnswered).toBe(false);
  });

  it('locks everything once the verdict is in', () => {
    const state = fold(
      [accept('design#context'), accept('design#approach'), { kind: 'verdictAccepted' }],
      hydrated(),
    );
    const gates = verdictGates(state);
    expect(gates.canApprove).toBe(false);
    expect(gates.canApproveWithConditions).toBe(false);
    expect(gates.canRevise).toBe(false);
  });

  it('says so when there is nothing to review at all', () => {
    const gates = verdictGates(hydrated({ sections: [] }));
    expect(gates.blockedReasons).toEqual(['no design sections to review yet']);
  });
});

describe('prefills', () => {
  const objections = fold(
    [
      accept('design#context'),
      {
        kind: 'dispositionSet',
        sectionId: 'design#approach',
        disposition: { verb: 'edit', note: 'name the retry budget' },
      },
    ],
    hydrated(),
  );

  it('folds the non-accept notes into section-anchored comments (req §23)', () => {
    expect(prefilledReviseComments(objections)).toEqual([
      {
        id: 'c1',
        doc: 'design.md',
        sectionId: 'design#approach',
        comment: ['name the retry budget'],
        kind: 'must_fix',
      },
    ]);
  });

  it('maps a question verb to a question comment', () => {
    const state = fold(
      [
        accept('design#context'),
        {
          kind: 'dispositionSet',
          sectionId: 'design#approach',
          disposition: { verb: 'question', note: 'why hourly?' },
        },
      ],
      hydrated(),
    );
    expect(prefilledReviseComments(state).at(0)?.kind).toBe('question');
  });

  it('folds the same notes into conditions, checked at final review by default', () => {
    expect(prefilledConditions(objections)).toEqual([
      { id: 'cond-1', condition: 'name the retry budget', checkAt: 'final_review' },
    ]);
  });

  it('leaves both empty when everything is accepted', () => {
    const state = fold([accept('design#context'), accept('design#approach')], hydrated());
    expect(prefilledReviseComments(state)).toEqual([]);
    expect(prefilledConditions(state)).toEqual([]);
  });
});

describe('buildVerdict', () => {
  const answered = fold(
    [
      accept('design#context'),
      accept('design#approach'),
      { kind: 'answerSet', questionId: 'dq-1', text: 'one hour is fine' },
    ],
    hydrated({ revisionId: 3, mustAnswer: [question({ id: 'dq-1' })] }),
  );

  it('names the revision under review and carries the answers', () => {
    expect(buildVerdict(answered, 'approve')).toEqual({
      verdict: 'approve',
      revisionId: 3,
      conditions: [],
      comments: [],
      // A person's answer is one entry, as a comment is.
      mustAnswer: [{ questionId: 'dq-1', answer: ['one hour is fine'] }],
      // Human verdicts carry no document-conformance rows (doc-catalog) and
      // attest no producer rows (audit-pipeline Phase 7).
      documentConformance: [],
      upstreamConformance: [],
    });
  });

  it('drops conditions from an outcome that cannot carry them', () => {
    const built = buildVerdict(answered, 'approve', {
      conditions: [{ id: 'cond-1', condition: 'x', checkAt: 'planning' }],
    });
    expect(built.conditions).toEqual([]);
  });

  it('carries comments only on revise', () => {
    const comments = prefilledReviseComments(answered);
    expect(buildVerdict(answered, 'revise', { comments }).comments).toEqual(comments);
  });

  it('refuses to build before the state loads', () => {
    expect(() => buildVerdict(initialReviewState(), 'approve')).toThrow(/before the review state/);
  });
});

describe('failure', () => {
  it('surfaces the message without discarding the payload', () => {
    const state = fold([{ kind: 'failed', message: 'STALE_REVISION' }], hydrated());
    expect(state.error).toBe('STALE_REVISION');
    expect(state.review).not.toBeNull();
  });
});
