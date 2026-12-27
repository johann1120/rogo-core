import { describe, expect, it } from 'vitest';

import {
  changedForReview,
  ownerApproves,
  type PartQuestion,
  PROGRESS_STEPS,
  partOf,
  partState,
  progressStep,
} from './review-words.js';

function question(id: string, over: Partial<PartQuestion> = {}): PartQuestion {
  return { id, answer: null, affects: ['C1.R1'], ...over };
}

describe('progressStep', () => {
  it('reads, asks, reviews, approves', () => {
    expect(PROGRESS_STEPS).toEqual(['Reading the code', 'Questions', 'Review', 'Approved']);
    expect(progressStep({ status: 'reading' }, [])).toBe(0);
    expect(progressStep({ status: 'asking' }, [question('Q1')])).toBe(1);
    expect(progressStep({ status: 'drafting' }, [])).toBe(0);
    expect(progressStep({ status: 'drafting' }, [question('Q1')])).toBe(1);
    expect(progressStep({ status: 'submitted' }, [])).toBe(2);
    expect(progressStep({ status: 'approving' }, [])).toBe(2);
    expect(progressStep({ status: 'approved' }, [])).toBe(4);
    expect(progressStep({ status: 'closed' }, [])).toBe(2);
    expect(progressStep({ status: 'failed' }, [])).toBe(2);
  });
});

describe('partState', () => {
  const base = { waiting: [], changed: [], questions: [], comments: [] };

  it('names the part a path belongs to', () => {
    expect(partOf('C1.R2')).toBe('C1.requirements');
    expect(partOf('C1.R2-AC1')).toBe('C1.requirements');
    expect(partOf('C1.scope')).toBe('C1.scope');
    expect(partOf('understood')).toBe('understood');
  });

  it('needs while a waiting question changes the part', () => {
    expect(partState('C1.requirements', { ...base, waiting: [question('Q1')] })).toEqual({
      kind: 'needs',
    });
  });

  it('changed by an answer, a comment or the analyst, as a typed reason', () => {
    const answered = question('Q2', { answer: { optionId: 'a' }, affects: ['C1.scope'] });
    expect(
      partState('C1.scope', { ...base, changed: ['C1.scope'], questions: [answered] }),
    ).toEqual({ kind: 'changed', by: { type: 'answer', questionId: 'Q2' } });
    expect(
      partState('understood', {
        ...base,
        changed: ['understood'],
        comments: [{ anchor: 'understood' }],
      }),
    ).toEqual({ kind: 'changed', by: { type: 'comment' } });
    expect(partState('decisions', { ...base, changed: ['decisions'] })).toEqual({
      kind: 'changed',
      by: { type: 'analyst' },
    });
    expect(partState('decisions', base)).toBeNull();
  });

  it('the latest answered question that changes the part is the one named', () => {
    const first = question('Q1', { answer: { text: 't' }, affects: ['C1.scope'] });
    const second = question('Q3', { answer: { optionId: 'b' }, affects: ['C1.scope'] });
    expect(
      partState('C1.scope', { ...base, changed: ['C1.scope'], questions: [first, second] }),
    ).toEqual({ kind: 'changed', by: { type: 'answer', questionId: 'Q3' } });
  });
});

describe('what the owner approves', () => {
  const cr = { key: 'C1', requirements: ['intake R1'] };

  it("is the owner's needs where the proposal has them, else the change request's requirements", () => {
    expect(ownerApproves({ needs: ['need 1', 'need 2'] }, cr)).toEqual(['need 1', 'need 2']);
    expect(ownerApproves({}, cr)).toEqual(['intake R1']);
    expect(ownerApproves({}, {})).toEqual([]);
    expect(ownerApproves({ needs: [] }, cr)).toEqual([]);
  });

  it('marks the requirements part for an edit to the needs', () => {
    const proposal = { needs: ['need 1'], changeRequests: [cr] };
    expect(changedForReview(['needs'], proposal)).toEqual(['C1.requirements']);
    const state = partState('C1.requirements', {
      waiting: [],
      changed: changedForReview(['needs'], proposal),
      questions: [],
      comments: [],
    });
    expect(state).toEqual({ kind: 'changed', by: { type: 'analyst' } });
  });

  it("leaves the owner's text unmarked for an edit to intake's own requirements", () => {
    const proposal = { needs: ['need 1'], changeRequests: [cr] };
    expect(changedForReview(['C1.requirements', 'C1.R2', 'C1.scope'], proposal)).toEqual([
      'C1.scope',
    ]);
    expect(changedForReview(['needs', 'C1.requirements'], proposal)).toEqual(['C1.requirements']);
  });

  it('keeps every path of a proposal without needs, and marks requirements when needs went away', () => {
    const proposal = { changeRequests: [cr, { key: 'C2' }] };
    expect(changedForReview(['C1.requirements', 'C2.R1', 'understood'], proposal)).toEqual([
      'C1.requirements',
      'C2.R1',
      'understood',
    ]);
    expect(changedForReview(['needs'], proposal)).toEqual(['C1.requirements', 'C2.requirements']);
    expect(changedForReview(['needs'], {})).toEqual([]);
  });
});
