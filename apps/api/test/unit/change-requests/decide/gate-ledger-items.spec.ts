// The gate comment ledger's items (_plans/jev/jev-pilots-implementation.md 5.1, 5.5): a rejection
// split into items — structured (a design review's must-fixes and questions, a code review's
// findings, a plan review's comments), a prose list, prose without one, a verifier's failed report,
// a compound item — keyed so the same ask is one item across reviewers and rounds; and the gate's
// own verdict on a round, read the reconciler's way.

import { beforeAll, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../../src/change-requests/core/activities/index.js';
import {
  itemKey,
  ledgerItems,
  listItemText,
  raisedBy,
  raisedIn,
  readEntry,
  roundVerdict,
  splitCompound,
  splitProse,
} from '../../../../src/change-requests/core/decide/gate-ledger/items.js';
import type {
  TrailEntry,
  TrailRound,
} from '../../../../src/change-requests/core/gate-history/trail.js';
import { projectedReview } from '../../../_helpers/finding-history.js';
import { codeReview, designReview, planReview, resultJson } from '../../../_helpers/gate-trail.js';

beforeAll(() => {
  registerActivityContracts();
});

function json(activityType: string, payload: unknown): TrailEntry {
  return {
    role: 'reviewer',
    activityType,
    result: { kind: 'json', payload: JSON.parse(resultJson(payload)) as unknown },
    deliveredAt: 10,
    deliveredSha: 'sha-10',
  };
}

function md(activityType: string, content: string): TrailEntry {
  return {
    role: 'reviewer',
    activityType,
    result: { kind: 'md', content },
    deliveredAt: 10,
    deliveredSha: 'sha-10',
  };
}

function round(
  cycle: number,
  reviewers: TrailEntry[],
  refuter: TrailEntry | null = null,
): TrailRound {
  return { cycle, producer: null, reviewers, refuter };
}

const DESIGN_REVISE = designReview(
  'revise',
  [
    {
      id: 'c1',
      sectionId: 'design#approach',
      comment: ['The retry has no bound.', 'Name the bound and where it is enforced.'],
      kind: 'must_fix',
      conditionId: 'cond-1',
    },
    {
      id: 'c2',
      sectionId: 'design#components',
      comment: ['Which component owns the backoff clock? The design names none.'],
      kind: 'question',
    },
    {
      id: 'c3',
      sectionId: 'design#risks',
      comment: ['Consider naming the jitter source.'],
      kind: 'suggestion',
    },
  ],
  [{ id: 'cond-1', condition: 'The bound is three attempts and a test proves it.' }],
);

const CODE_REVISE = codeReview('revise', [
  {
    id: 'f1',
    file: 'src/retry.ts',
    line: 14,
    finding: ['The loop makes four attempts, not three.', 'Stop at `i < max`.'],
    severity: 'blocking',
  },
  {
    id: 'f2',
    file: 'test/retry.test.ts',
    line: 9,
    finding: ['The test never asserts the delay between attempts.'],
  },
]);

describe('reading a delivery', () => {
  it('reads each review by its step spec: approve, revise, a report, a verdict file, a marker', () => {
    expect(readEntry(json('design_review_l2', DESIGN_REVISE)).verdict).toBe('rejected');
    expect(readEntry(json('design_review_l2', designReview('approve'))).verdict).toBe('approved');
    expect(readEntry(json('code_review_l2', codeReview('approve'))).verdict).toBe('approved');
    expect(
      readEntry(json('plan_review_l2', planReview('revise', [{ id: 'p1', comment: ['x'] }])))
        .verdict,
    ).toBe('rejected');
    expect(
      readEntry(md('local_verification', 'RESULT: passed\n\n$ npm test (exit 0)\n')).verdict,
    ).toBe('approved');
    expect(
      readEntry(md('local_verification', 'RESULT: failed\n\n$ npm test (exit 1)\n')).verdict,
    ).toBe('rejected');
    // A verdict file for a step that has since become a contract: read as the history reads it.
    expect(
      readEntry(md('design_review_security', 'VERDICT: rejected\n\n- Name the caller.\n')).verdict,
    ).toBe('rejected');
    const marker: TrailEntry = {
      role: 'reviewer',
      activityType: 'design_review_l2',
      result: { kind: 'marker', file: 'abandoned.md', content: 'status: abandoned' },
      deliveredAt: 10,
      deliveredSha: null,
    };
    expect(readEntry(marker).verdict).toBe('no_verdict');
    // A payload its contract does not read is no verdict.
    expect(readEntry(json('design_review_l2', { verdict: 'maybe' })).verdict).toBe('no_verdict');
  });
});

describe('splitting a rejection', () => {
  it('filters only refuted origins, retaining the unrelated sibling and the next open work', () => {
    const reviewer = 'design_review_l2';
    const review = (id: string, previous?: string) => ({
      ...json(reviewer, DESIGN_REVISE),
      record: projectedReview(reviewer, 'solution_architect', id, previous),
    });
    const first = review('r1');
    expect(raisedBy(first, 1, new Set(['a'])).map((item) => item.key)).toEqual(['finding:r1:b']);
    expect(raisedBy(first, 1, new Set(['finding:r1:b'])).map((item) => item.key)).toEqual([
      'finding:r1:a',
    ]);
    expect(
      ledgerItems([round(1, [first]), round(2, [review('r2', 'r1')])]).map((item) => item.key),
    ).toEqual(['finding:r2:again', 'finding:r2:new']);
  });
  it('a design review: each must-fix and question, its condition as evidence; a suggestion is none', () => {
    const items = raisedBy(json('design_review_l2', DESIGN_REVISE), 1);
    expect(items.map((i) => [i.at, i.weight, i.text, i.evidence])).toEqual([
      [
        'design#approach',
        'must_fix',
        'The retry has no bound. Name the bound and where it is enforced.',
        'condition cond-1: The bound is three attempts and a test proves it.',
      ],
      [
        'design#components',
        'question',
        'Which component owns the backoff clock? The design names none.',
        null,
      ],
    ]);
    expect(items.every((i) => i.reviewer === 'design_review_l2' && i.cycle === 1)).toBe(true);
  });

  it('a code review: each finding at its line, keyed on its file, with the quoted code', () => {
    const items = raisedBy(json('code_review_l2', CODE_REVISE), 1);
    expect(items.map((i) => [i.at, i.file, i.weight, i.text])).toEqual([
      [
        'src/retry.ts:14',
        'src/retry.ts',
        'blocking',
        'The loop makes four attempts, not three. Stop at `i < max`.',
      ],
      [
        'test/retry.test.ts:9',
        'test/retry.test.ts',
        'major',
        'The test never asserts the delay between attempts.',
      ],
    ]);
    expect(items[0]?.evidence).toBe('quoted: for (let i = 0; i <= max; i++) {');
    // The same finding at a shifted line is the same item.
    const moved = codeReview('revise', [
      {
        id: 'f9',
        file: 'src/retry.ts',
        line: 31,
        finding: ['The loop makes four attempts, not three.', 'Stop at `i < max`.'],
      },
    ]);
    expect(raisedBy(json('code_review_l2', moved), 2)[0]?.key).toBe(items[0]?.key);
  });

  it('a finding the L3 refuter killed is no item', () => {
    const refuter: TrailEntry = json('refutation', {
      verdicts: [{ findingId: 'f1', outcome: 'refuted' }],
    });
    const items = raisedIn(round(1, [json('code_review_l3', CODE_REVISE)], refuter));
    expect(items.map((i) => i.at)).toEqual(['test/retry.test.ts:9']);
  });

  it('a plan review: each must-fix on its phase', () => {
    const items = raisedBy(
      json(
        'plan_review_l2',
        planReview('revise', [
          { id: 'p1', phaseId: 'P2', comment: ['Phase two cannot be verified on its own.'] },
          { id: 'p2', comment: ['Say which phase ships the migration.'], kind: 'question' },
          { id: 'p3', comment: ['Maybe rename phase three.'], kind: 'suggestion' },
        ]),
      ),
      1,
    );
    expect(items.map((i) => [i.at, i.text])).toEqual([
      ['P2', 'Phase two cannot be verified on its own.'],
      ['plan', 'Say which phase ships the migration.'],
    ]);
  });

  it('a prose verdict: its lead and each list item; an indented line continues its item', () => {
    expect(
      splitProse(
        'The retry endpoint is reachable without a check.\n' +
          '- Name who may call the retry endpoint.\n' +
          "- Say where the caller's token is verified,\n  and by which middleware.\n" +
          '1. Add a test for the refusal.\n\nThe rest is fine.',
      ),
    ).toEqual([
      'The retry endpoint is reachable without a check.',
      'Name who may call the retry endpoint.',
      "Say where the caller's token is verified, and by which middleware.",
      'Add a test for the refusal.',
      'The rest is fine.',
    ]);
    const items = raisedBy(
      md('design_review_security', 'VERDICT: rejected\n\nNo check.\n- Name the caller.\n'),
      1,
    );
    expect(items.map((i) => [i.at, i.text])).toEqual([
      [null, 'No check.'],
      [null, 'Name the caller.'],
    ]);
  });

  it('prose without a list is one item', () => {
    expect(splitProse('The design does not\nsay how the retry stops.')).toEqual([
      'The design does not say how the retry stops.',
    ]);
    expect(splitProse('   ')).toEqual([]);
  });

  it("a verifier's failed report: one item per failing command, with its output", () => {
    const items = raisedBy(
      md(
        'local_verification',
        'RESULT: failed\n\n$ npm run lint (exit 0)\n$ npm run test (exit 1)\nFAIL test/retry.test.ts\n  expected 3 calls, received 4\n$ npm run typecheck (exit 2)\nsrc/retry.ts(3,1): error TS2304\n',
      ),
      1,
    );
    expect(items.map((i) => i.text)).toEqual([
      '$ npm run test (exit 1) FAIL test/retry.test.ts expected 3 calls, received 4',
      '$ npm run typecheck (exit 2) src/retry.ts(3,1): error TS2304',
    ]);
  });

  it('a compound item: one per ask, the sentences around an ask kept with it', () => {
    expect(
      splitCompound(
        'The bound is missing. Name the bound. Add a test that the fourth attempt is never made, which the suite lacks.',
      ),
    ).toEqual([
      'The bound is missing. Name the bound.',
      'Add a test that the fourth attempt is never made, which the suite lacks.',
    ]);
    expect(
      splitCompound('The retry has no bound. Name the bound and where it is enforced.'),
    ).toEqual(['The retry has no bound. Name the bound and where it is enforced.']);
    expect(splitCompound('It should retry three times. The sender must enforce it.')).toEqual([
      'It should retry three times.',
      'The sender must enforce it.',
    ]);
    expect(splitCompound('Please rename it. Then move it.')).toEqual([
      'Please rename it. Then move it.',
    ]);
  });

  it('list item markers', () => {
    expect(listItemText('- a')).toBe('a');
    expect(listItemText('  * b')).toBe('b');
    expect(listItemText('• c')).toBe('c');
    expect(listItemText('12. d')).toBe('d');
    expect(listItemText('3) e')).toBe('e');
    expect(listItemText('-a')).toBeNull();
    expect(listItemText('1234. f')).toBeNull();
    expect(listItemText('Plain text')).toBeNull();
  });

  it('an approval asks for nothing, nor does a review with no verdict', () => {
    expect(raisedBy(json('design_review_l2', designReview('approve')), 1)).toEqual([]);
    expect(raisedBy(json('design_review_l2', { verdict: 'maybe' }), 1)).toEqual([]);
  });
});

describe('the ledger', () => {
  it('keys an item on its normalised text and anchor', () => {
    expect(itemKey('src/a.ts', 'Stop at `i < max`.')).toBe(
      itemKey('src/a.ts', '  stop at `i < max` '),
    );
    expect(itemKey('src/a.ts', 'Stop.')).not.toBe(itemKey('src/b.ts', 'Stop.'));
    expect(itemKey(null, '- Name the caller.')).toBe(itemKey(null, 'Name the caller'));
    expect(itemKey(null, 'x')).toMatch(/^[0-9a-f]{16}$/);
  });

  it('holds each ask once, with every round it was raised in, in the order first raised', () => {
    const securityProse = 'VERDICT: rejected\n\n- Name who may call the retry endpoint.\n';
    const items = ledgerItems([
      round(2, [
        json('design_review_l2', DESIGN_REVISE),
        md('design_review_security', securityProse),
      ]),
      round(1, [
        json('design_review_l2', DESIGN_REVISE),
        json('design_review_ops', designReview('approve')),
      ]),
    ]);
    expect(items.map((i) => [i.reviewer, i.raisedIn, i.text])).toEqual([
      [
        'design_review_l2',
        [1, 2],
        'The retry has no bound. Name the bound and where it is enforced.',
      ],
      [
        'design_review_l2',
        [1, 2],
        'Which component owns the backoff clock? The design names none.',
      ],
      ['design_review_security', [2], 'Name who may call the retry endpoint.'],
    ]);
  });
});

describe("the gate's verdict on a round", () => {
  const approve = json('design_review_l2', designReview('approve'));
  const reject = json('design_review_security', DESIGN_REVISE);
  const none: TrailEntry = {
    ...approve,
    result: { kind: 'marker', file: 'failed.md', content: '' },
  };

  it('policy `all`: every reviewer approving; a rejection; otherwise no verdict', () => {
    expect(roundVerdict(round(2, [approve, approve]), 'all')).toBe('approved');
    expect(roundVerdict(round(2, [approve, reject]), 'all')).toBe('rejected');
    expect(roundVerdict(round(2, [approve, none]), 'all')).toBe('no_verdict');
    expect(roundVerdict(round(2, []), 'all')).toBe('no_verdict');
  });

  it('policy `majority`: more than half approving', () => {
    expect(roundVerdict(round(2, [approve, approve, reject]), 'majority')).toBe('approved');
    expect(roundVerdict(round(2, [approve, reject]), 'majority')).toBe('rejected');
  });

  it('a rejection whose every finding the refuter killed passes, as the gate counts it', () => {
    const refuter = json('refutation', {
      verdicts: [
        { findingId: 'f1', outcome: 'refuted' },
        { findingId: 'f2', outcome: 'unevaluable' },
      ],
    });
    expect(roundVerdict(round(2, [json('code_review_l3', CODE_REVISE)], refuter), 'all')).toBe(
      'approved',
    );
    const partly = json('refutation', { verdicts: [{ findingId: 'f1', outcome: 'refuted' }] });
    expect(roundVerdict(round(2, [json('code_review_l3', CODE_REVISE)], partly), 'all')).toBe(
      'rejected',
    );
  });
});
