import type { IntakeQuestionView, IntakeRunView, Proposal } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  approveWords,
  batchesOf,
  changedByWords,
  coverage,
  intakeStateWords,
  movedWords,
  mustBeSubmittedAgain,
  partState,
  runWords,
} from './intake-words';

function question(
  id: string,
  batch: number,
  over: Partial<IntakeQuestionView> = {},
): IntakeQuestionView {
  return {
    intakeId: 'i',
    id,
    batch,
    question: `${id}?`,
    why: 'why',
    affects: ['C1.R1'],
    location: null,
    options: [{ id: 'a', label: 'A', detail: 'd', recommended: true, reason: 'r' }],
    answer: null,
    answeredBy: null,
    answeredAt: null,
    history: [],
    callId: 'call',
    askedAt: '2026-09-28T10:00:00.000Z',
    ...over,
  };
}

function cr(
  key: string,
  after: string[] = [],
  requirements = 1,
): Proposal['changeRequests'][number] {
  return {
    key,
    repositoryId: `repo-${key}`,
    title: `Title ${key}`,
    covers: [],
    after,
    requirements: Array.from({ length: requirements }, (_, i) => ({
      id: `R${String(i + 1)}`,
      title: 'Requirement',
      type: 'functional' as const,
      statement: ['It does.'],
      acceptanceCriteria: [
        { id: `R${String(i + 1)}-AC1`, criterion: 'It does.', shape: 'example' as const },
      ],
      derivedFrom: 'DW1',
    })),
    scope: { in: ['x'], out: ['DW2: another team'] },
    areas: [{ area: 'unmapped', role: 'primary', reason: 'r' }],
    constraints: [],
    openQuestions: [],
    smells: [],
  };
}

function proposal(crs: Proposal['changeRequests']): Proposal {
  return {
    verdict: { outcome: 'proceed', reason: ['r'] },
    understood: ['u'],
    changeRequests: crs,
    decisions: [],
    notes: {},
  };
}

const name = (id: string): string => id.replace('repo-', 'repo ');

describe('batchesOf', () => {
  it('orders batches and marks only the last, unanswered one waiting', () => {
    const batches = batchesOf([
      question('Q3', 2),
      question('Q1', 1, { answer: { optionId: 'a' } }),
      question('Q2', 1, { answer: { text: 't' } }),
    ]);
    expect(batches.map((b) => [b.batch, b.waiting])).toEqual([
      [1, false],
      [2, true],
    ]);
  });
});

describe('intakeStateWords', () => {
  it('says each state in words', () => {
    expect(intakeStateWords({ status: 'reading', verdict: null, approvedAt: null })).toBe(
      'Reading the code',
    );
    expect(
      intakeStateWords(
        { status: 'asking', verdict: null, approvedAt: null },
        { questionsWaiting: 3 },
      ),
    ).toBe('3 questions waiting for you');
    expect(intakeStateWords({ status: 'submitted', verdict: 'proceed', approvedAt: null })).toBe(
      'Ready for your review',
    );
    expect(
      intakeStateWords(
        { status: 'approved', verdict: 'proceed', approvedAt: 'x' },
        { questionsWaiting: 0, created: ['CR-51'] },
      ),
    ).toBe('Approved, created CR-51');
  });
});

const run = (over: Partial<IntakeRunView>): IntakeRunView => ({
  live: false,
  state: 'closed',
  lastOutcome: 'none',
  lastFailure: null,
  ...over,
});

// _plans/intake-reruns-and-ask-about-intake.md 2.3: the one rule for "the analyst is working".
describe('runWords', () => {
  it('read without its run (a list): the status words, working', () => {
    expect(runWords({ status: 'drafting' })).toEqual({
      working: true,
      words: 'Updating the proposal',
      rerun: false,
    });
  });

  it('working only while the run is live', () => {
    expect(runWords({ status: 'reading', run: run({ live: true, state: 'running' }) })).toEqual({
      working: true,
      words: 'Reading the code',
      rerun: false,
    });
    expect(runWords({ status: 'drafting', run: run({ live: true, state: 'queued' }) }).words).toBe(
      'Waiting for the analyst to start',
    );
  });

  it('nothing live: what to do next, and the rerun', () => {
    expect(runWords({ status: 'drafting', run: run({}) })).toEqual({
      working: false,
      words: 'Nothing is running',
      rerun: true,
    });
    expect(runWords({ status: 'drafting', run: run({ state: 'unresponsive' }) }).words).toBe(
      'The analyst stopped responding',
    );
    expect(runWords({ status: 'failed', run: run({}) }).rerun).toBe(true);
    expect(runWords({ status: 'failed', run: run({ live: true, state: 'running' }) }).rerun).toBe(
      false,
    );
  });

  it('intakeStateWords follows it for a drafting intake', () => {
    expect(
      intakeStateWords({ status: 'drafting', verdict: null, approvedAt: null, run: run({}) }),
    ).toBe('Nothing is running');
  });
});

describe('partState', () => {
  const base = { waiting: [], changed: [], questions: [], comments: [] };

  it('needs you while a waiting question changes the part', () => {
    expect(partState('C1.requirements', { ...base, waiting: [question('Q1', 1)] })).toEqual({
      kind: 'needs',
    });
  });

  it('changed by your answer, by your comment, or by the analyst', () => {
    const answered = question('Q2', 1, { answer: { optionId: 'a' }, affects: ['C1.scope'] });
    expect(
      partState('C1.scope', { ...base, changed: ['C1.scope'], questions: [answered] }),
    ).toEqual({ kind: 'changed', by: 'your answer to Q2' });
    expect(
      partState('understood', {
        ...base,
        changed: ['understood'],
        comments: [
          { id: 'c', intakeId: 'i', anchor: 'understood', text: 't', by: null, createdAt: 'x' },
        ],
      }),
    ).toEqual({ kind: 'changed', by: 'your comment' });
    expect(partState('decisions', { ...base, changed: ['decisions'] })).toEqual({
      kind: 'changed',
      by: 'the analyst',
    });
    expect(partState('decisions', base)).toBeNull();
  });

  it("says each typed reason in the page's words", () => {
    expect(changedByWords({ type: 'answer', questionId: 'Q4' })).toBe('your answer to Q4');
    expect(changedByWords({ type: 'comment' })).toBe('your comment');
    expect(changedByWords({ type: 'analyst' })).toBe('the analyst');
  });
});

describe('approveWords', () => {
  it('one CR: create it on its repository and start design', () => {
    const words = approveWords(proposal([cr('C1', [], 3)]), [{ source: 'default' }], name);
    expect(words.label).toBe('Create CR on repo C1 and start design');
    expect(words.creates).toBe(
      'Creates 1 change request with 3 requirements; accepts 1 assumption.',
    );
    expect(words.starts).toBeNull();
  });

  // Plan step 1.8: approving an Epic's plan starts none of its change requests.
  it('several: an Epic, so approving starts nothing; who starts them and what waits', () => {
    const words = approveWords(proposal([cr('C1'), cr('C2', ['C1'])]), [], name);
    expect(words.label).toBe('Create 2 change requests');
    expect(words.starts).toBe(
      'Approving starts nothing: the Dispatcher starts C1 when its turn comes, or you do; C2 waits for C1.',
    );
    const two = approveWords(proposal([cr('C1'), cr('C2'), cr('C3', ['C1'])]), [], name);
    expect(two.starts).toBe(
      'Approving starts nothing: the Dispatcher starts C1, C2 when their turn comes, or you do; C3 waits for C1.',
    );
  });

  it('an Epic with one change request starts nothing either', () => {
    // Only whether it carries a plan is read.
    const epicPlan = {} as NonNullable<Proposal['epicPlan']>;
    const words = approveWords({ ...proposal([cr('C1')]), epicPlan }, [], name);
    expect(words.label).toBe('Create 1 change request');
    expect(words.starts).toBe(
      'Approving starts nothing: the Dispatcher starts C1 when its turn comes, or you do.',
    );
  });
});

describe('what the owner approves, in the footer and the coverage', () => {
  const needs = [
    { ...cr('C1').requirements[0], id: 'R1', derivedFrom: 'DW2' },
    { ...cr('C1').requirements[0], id: 'R2', derivedFrom: undefined },
  ] as NonNullable<Proposal['needs']>;

  it('counts the needs where the proposal has them, never the analyst’s own list', () => {
    const words = approveWords({ ...proposal([cr('C1', [], 5)]), needs }, [], name);
    expect(words.creates).toBe('Creates 1 change request with 2 requirements.');
    expect(approveWords(proposal([cr('C1', [], 5)]), [], name).creates).toBe(
      'Creates 1 change request with 5 requirements.',
    );
  });

  it('points a "Done when" line at the need that delivers it', () => {
    const lines = coverage(
      [
        { id: 'DW1', text: 'one' },
        { id: 'DW2', text: 'two' },
      ],
      { ...proposal([cr('C1')]), needs },
    );
    expect(lines.map((l) => [l.id, l.by])).toEqual([
      ['DW1', null],
      ['DW2', 'C1 › R1'],
    ]);
  });

  it('says which version must be submitted again', () => {
    const request = { kind: 'request', purpose: 'shape' };
    expect(mustBeSubmittedAgain(request, proposal([cr('C1')]))).toBe(true);
    expect(mustBeSubmittedAgain(request, { ...proposal([cr('C1')]), needs })).toBe(false);
    expect(mustBeSubmittedAgain({ kind: 'epic', purpose: 'shape' }, proposal([cr('C1')]))).toBe(
      false,
    );
    expect(mustBeSubmittedAgain({ kind: 'request', purpose: 'rework' }, proposal([cr('C1')]))).toBe(
      false,
    );
    expect(mustBeSubmittedAgain(request, proposal([cr('C1'), cr('C2')]))).toBe(false);
  });
});

describe('movedWords', () => {
  it('names only the bases that moved, from their pinned commit', () => {
    expect(
      movedWords(
        [
          { repositoryId: 'r1', commits: 14 },
          { repositoryId: 'r2', commits: 0 },
        ],
        { r1: '8d3dbc7aaaaaaaaa', r2: 'bbbbbbbbbbbb' },
        (id) => (id === 'r1' ? 'rogo-mvp' : 'other'),
      ),
    ).toEqual(['rogo-mvp moved 14 commits since 8d3dbc7']);
  });
});

describe('coverage', () => {
  it('each line by the requirement that derives from it, or out of scope with its reason', () => {
    const lines = coverage(
      [
        { id: 'DW1', text: 'one' },
        { id: 'DW2', text: 'two' },
        { id: 'DW3', text: 'three' },
      ],
      proposal([cr('C1')]),
    );
    expect(lines.map((l) => [l.id, l.by, l.out])).toEqual([
      ['DW1', 'C1 › R1', null],
      ['DW2', null, 'DW2: another team'],
      ['DW3', null, null],
    ]);
  });
});
