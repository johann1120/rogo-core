// The candidate pre-pass (_plans/tech-debt-from-retros/top-improvements-tool.md, 4.3, 4.4): open
// findings grouped — `rogo_*` by key across customers, `target_*` per customer and repository, no
// key by fingerprint — ranked by distinct CRs × severity then recency, cut at max(3n, 20), each with
// its runs since last seen and what past runs said of it.

import { describe, expect, it } from 'vitest';

import {
  candidatesOf,
  groupFindings,
  groupKeyOf,
  historyFrom,
} from '../../../src/run-insights/core/improvement-suggestions/candidates.js';
import type { FindingAcross } from '../../../src/run-insights/core/run-retrospectives/RunRetrospectiveService.js';

const CUSTOMER_A = '00000000-0000-4000-8000-0000000000a1';
const CUSTOMER_B = '00000000-0000-4000-8000-0000000000b1';
let seq = 0;

function finding(over: Partial<FindingAcross> = {}): FindingAcross {
  seq += 1;
  const n = String(seq).padStart(4, '0');
  return {
    findingId: `f-${n}`,
    retrospectiveId: `r-${n}`,
    recordId: `rec-${n}`,
    fingerprint: `fp-${n}`,
    evidencePaths: [],
    targetHead: `head-${n}`,
    typeId: 'workflow_improvement@1',
    changeRequestId: `cr-${n}`,
    crNumber: seq,
    customerId: CUSTOMER_A,
    repositoryId: 'repo-a',
    createdAt: `2026-11-${String(10 + (seq % 10)).padStart(2, '0')}T00:00:00.000Z`,
    rogoShas: [`sha-${n}`],
    category: 'failed_attempt',
    target: 'rogo_prompt',
    severity: 'minor',
    step: 'developer',
    key: 'max-turns',
    title: `Title ${n}`,
    suggestion: null,
    evidenceCount: 1,
    decision: null,
    fixedIn: null,
    scopeDecision: null,
    scopeFixedIn: null,
    scopeFixedAt: null,
    workItemRef: null,
    scopeWorkItemRef: null,
    seenInCrs: 1,
    raisedAfterFix: false,
    ...over,
  };
}

const none = new Map();

describe('the candidate pre-pass', () => {
  it('groups rogo_* findings by key across customers', () => {
    const older = finding({ customerId: CUSTOMER_A, createdAt: '2026-11-01T00:00:00.000Z' });
    const newer = finding({
      customerId: CUSTOMER_B,
      repositoryId: 'repo-b',
      createdAt: '2026-11-05T00:00:00.000Z',
      severity: 'major',
      evidencePaths: ['src/a.ts', 'src/b.ts'],
      seenInCrs: 3,
    });
    const groups = groupFindings([older, newer]);
    expect(groups).toHaveLength(1);
    const [candidate] = candidatesOf(groups, none, none, 3).given;
    expect(candidate).toMatchObject({
      groupKey: 'rogo:rogo_prompt:max-turns',
      title: newer.title,
      maxSeverity: 'major',
      findings: [newer.findingId, older.findingId],
      records: [newer.recordId, older.recordId],
      customers: [CUSTOMER_B, CUSTOMER_A],
      customerId: null,
      repositoryId: null,
      occurrences: 2,
      seenInCrs: 3,
      firstSeen: older.createdAt,
      lastSeen: newer.createdAt,
      lastRogoShas: newer.rogoShas,
      lastTargetSha: null,
      paths: ['src/a.ts', 'src/b.ts'],
    });
    expect(candidate?.crs).toEqual([
      { id: newer.changeRequestId, number: newer.crNumber },
      { id: older.changeRequestId, number: older.crNumber },
    ]);
  });

  it('keeps a target_* key apart in two repositories, and carries its target head', () => {
    const inA = finding({ target: 'target_documents', repositoryId: 'repo-a', targetHead: 'aaa1' });
    const inB = finding({ target: 'target_documents', repositoryId: 'repo-b', targetHead: 'bbb1' });
    const groups = groupFindings([inA, inB]);
    expect(groups.map((g) => g.groupKey).toSorted((a, b) => a.localeCompare(b))).toEqual([
      `target:${CUSTOMER_A}:repo-a:target_documents:max-turns`,
      `target:${CUSTOMER_A}:repo-b:target_documents:max-turns`,
    ]);
    const given = candidatesOf(groups, none, none, 3).given;
    expect(given.find((c) => c.repositoryId === 'repo-a')).toMatchObject({
      customerId: CUSTOMER_A,
      lastTargetSha: 'aaa1',
    });
    // The same key in another customer's repository is another problem too.
    expect(groupKeyOf({ ...inA, customerId: CUSTOMER_B })).not.toBe(groupKeyOf(inA));
  });

  it('groups a finding with no key by its fingerprint', () => {
    const one = finding({ key: null, fingerprint: 'same' });
    const two = finding({ key: null, fingerprint: 'same' });
    const other = finding({ key: null, fingerprint: 'other' });
    const keys = groupFindings([one, two, other]).map((g) => g.groupKey);
    expect(keys).toEqual(['rogo:rogo_prompt:fp:same', 'rogo:rogo_prompt:fp:other']);
  });

  it('ranks by distinct CRs × severity, then the most recently seen', () => {
    // Two CRs of a minor problem (2 × 2 = 4) outrank one CR of a major one (1 × 3 = 3).
    const minorTwice = [
      finding({ key: 'minor', severity: 'minor' }),
      finding({ key: 'minor', severity: 'minor' }),
    ];
    const majorOnce = finding({ key: 'major', severity: 'major' });
    // Equal weight: the more recently seen first.
    const early = finding({
      key: 'early',
      severity: 'major',
      createdAt: '2026-11-01T00:00:00.000Z',
    });
    const late = finding({ key: 'late', severity: 'major', createdAt: '2026-11-09T00:00:00.000Z' });
    const ranked = candidatesOf(
      groupFindings([...minorTwice, majorOnce, early, late]),
      none,
      none,
      3,
    ).given.map((c) => c.groupKey);
    expect(ranked[0]).toBe('rogo:rogo_prompt:minor');
    expect(ranked.indexOf('rogo:rogo_prompt:late')).toBeLessThan(
      ranked.indexOf('rogo:rogo_prompt:early'),
    );
  });

  it('gives the model the top max(3n, 20) and counts the rest', () => {
    const rows = Array.from({ length: 25 }, (_, i) => finding({ key: `k${String(i)}` }));
    const three = candidatesOf(groupFindings(rows), none, none, 3);
    expect(three.given).toHaveLength(20);
    expect(three.counted).toBe(5);
    const ten = candidatesOf(groupFindings(rows), none, none, 10);
    expect(ten.given).toHaveLength(25);
    expect(ten.counted).toBe(0);
  });

  it('carries the runs since last seen, a fix that did not hold, and the history it is given', () => {
    const row = finding({ raisedAfterFix: true });
    const key = groupKeyOf(row);
    const history = new Map([
      [
        key,
        {
          timesSuggested: 2,
          lastSuggestedAt: '2026-11-02T00:00:00.000Z',
          lastExcluded: null,
        },
      ],
    ]);
    const [candidate] = candidatesOf(groupFindings([row]), history, new Map([[key, 4]]), 3).given;
    expect(candidate).toMatchObject({
      runsSinceLastSeen: 4,
      raisedAfterFix: true,
      history: { timesSuggested: 2, lastSuggestedAt: '2026-11-02T00:00:00.000Z' },
    });
    const [plain] = candidatesOf(groupFindings([finding({ key: 'x' })]), none, none, 3).given;
    expect(plain).toMatchObject({
      runsSinceLastSeen: 0,
      history: { timesSuggested: 0, lastSuggestedAt: null, lastExcluded: null },
    });
  });

  it('reads the history from past answers: times suggested, when last, the last exclusion', () => {
    const history = historyFrom([
      {
        at: '2026-11-03T00:00:00.000Z',
        answer: {
          top: [{ groupKeys: ['rogo:a'] }],
          excluded: [{ groupKey: 'rogo:b', reason: 'covered_by_work_item', ref: 'WI-4', note: '' }],
        },
      },
      {
        at: '2026-11-01T00:00:00.000Z',
        answer: {
          top: [{ groupKeys: ['rogo:a', 'rogo:b'] }],
          excluded: [{ groupKey: 'rogo:c', reason: 'covered_by_cr', ref: 'CR-9' }],
        },
      },
      // Still running, failed, or not the shape: says nothing.
      { at: '2026-11-04T00:00:00.000Z', answer: null },
      { at: '2026-11-05T00:00:00.000Z', answer: { top: 'nope', excluded: [{ reason: 'x' }] } },
    ]);
    expect(history.get('rogo:a')).toEqual({
      timesSuggested: 2,
      lastSuggestedAt: '2026-11-03T00:00:00.000Z',
      lastExcluded: null,
    });
    expect(history.get('rogo:b')).toEqual({
      timesSuggested: 1,
      lastSuggestedAt: '2026-11-01T00:00:00.000Z',
      lastExcluded: { at: '2026-11-03T00:00:00.000Z', reason: 'covered_by_work_item', ref: 'WI-4' },
    });
    expect(history.get('rogo:c')?.lastExcluded).toMatchObject({
      reason: 'covered_by_cr',
      ref: 'CR-9',
    });
    expect(history.has('rogo:x')).toBe(false);
  });
});
