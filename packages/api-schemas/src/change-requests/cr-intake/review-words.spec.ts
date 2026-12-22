import { describe, expect, it } from 'vitest';

import {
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
