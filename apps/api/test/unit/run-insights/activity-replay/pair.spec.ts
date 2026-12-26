import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { comparePairs } from '../../../../scripts/activity-bench/experiments.js';
import { feedback, linkedRounds, pairSummary } from '../../../../scripts/activity-bench/pair.js';
import { attemptStartSchema } from '../../../../src/run-insights/core/activity-replay/attempt-start.js';

const verdict = {
  contractId: 'code_review@1',
  identity: { side: 'reviewer', recordId: 'r' },
  payload: {},
  decision: 'rejected',
  comments: 'Add a test.',
};
it('passes rejection comments back only for the expected review and stops on approval', () => {
  expect(feedback(verdict, 'r')).toEqual({ priorComments: ['Add a test.'], failedList: [] });
  expect(feedback({ ...verdict, decision: 'approved' }, 'r')).toBeNull();
  expect(() => feedback(verdict, 'other')).toThrow('Unexpected');
  expect(() => feedback({ ...verdict, decision: 'unknown' }, 'r')).toThrow('decision');
  expect(() => feedback({ ...verdict, comments: '' }, 'r')).toThrow('feedback');
});
it('accounts for both roles on every round and preserves unknown cost', () => {
  const d = { ref: 'd', role: 'developer', elapsedMs: 10, cost: 1, tokens: 100 };
  const r = { ...d, ref: 'r', role: 'code_review_l3', cost: 2, tokens: 10 };
  expect(pairSummary([d, r], 'approved')).toMatchObject({
    firstPass: true,
    revisions: 0,
    reviews: 1,
    cost: 3,
    tokens: 110,
  });
  expect(pairSummary([d, r, d, { ...r, cost: null }], 'approved')).toMatchObject({
    firstPass: false,
    reviews: 2,
    revisions: 1,
    cost: null,
    tokens: 220,
  });
  expect(pairSummary([d, r], 'rejected').firstPass).toBe(false);
});

it('compares a fixed pair across edits and refuses different starting points', () => {
  const a = {
    kind: 'pair',
    core: 'a',
    developer: 'dev@1',
    reviewer: 'review@1',
    rounds: 2,
    firstPass: false,
    decision: 'approved',
    revisions: 1,
    cost: null,
    tokens: 250,
    elapsedMs: 60,
  };
  const b = { ...a, core: 'b', firstPass: true, revisions: 0, cost: 2, tokens: 100, elapsedMs: 30 };
  expect(comparePairs(a, b).differences).toEqual({
    approved: 0,
    firstPass: 1,
    revisions: -1,
    cost: null,
    tokens: -150,
    elapsedMs: -30,
  });
  expect(() => comparePairs(a, { ...b, reviewer: 'review@2' })).toThrow('inputs');
  expect(() => comparePairs(a, { ...b, rounds: 1 })).toThrow('limits');
});

it('reviews fresh files and records, feeds a rejection back and re-reviews the revision', async () => {
  const cr = randomUUID();
  const record = randomUUID();
  const head = 'a'.repeat(40);
  const start = attemptStartSchema.parse({
    schema: 1,
    cr,
    record,
    head,
    cutoff: new Date().toISOString(),
    repository: randomUUID(),
    attempt: 1,
    generation: 1,
    version: 1,
    document: {},
    input: {
      recordId: record,
      changeRequestId: cr,
      correlationId: randomUUID(),
      activityType: 'developer',
    },
    execution: { agentId: randomUUID(), harness: 'codex' },
    parents: { agents: [], activities: [], activityRecords: [] },
    attempts: [],
    gaps: [],
  });
  const review = { ...start, input: { ...start.input, activityType: 'code_review_l3' } };
  const ids: string[] = [];
  const decision = await linkedRounds(start, review, 2, (s) => {
    const n = ids.length;
    ids.push(s.record);
    expect(s.attempts).toHaveLength(n);
    const isReview = n % 2 === 1;
    const tree = n < 2 ? 'b'.repeat(40) : 'c'.repeat(40);
    if (isReview) {
      expect(s.input['reviewed']).toEqual({ level: 'developer', recordId: ids.at(n - 1) });
      expect(s.workspace?.['tree']).toBe(tree);
    }
    if (n === 2) {
      expect(s.input['priorComments']).toEqual(['Add a test.']);
      expect(s.input['cycle']).toBe(2);
      expect(s.workspace?.['tree']).toBe('b'.repeat(40));
    }
    return Promise.resolve({
      workspace: {
        head,
        tree,
        branch: null,
        indexTree: head,
        version: 1 as const,
        refs: {},
        modules: [],
        pack: 'x',
        digest: 'd'.repeat(64),
        lfs: {},
      },
      output: {
        ...(isReview ? verdict : { contractId: 'developer@1', payload: {} }),
        identity: { recordId: s.record, side: isReview ? 'reviewer' : 'doer' },
        decision: n === 3 ? 'approved' : 'rejected',
      },
    });
  });
  expect(decision).toBe('approved');
  expect(new Set(ids).size).toBe(4);
});
