// A candidate's score is how much it starting would conflict with the work in flight in its
// repository, worked out in sync from facts: no job, no stored score, nothing to wait for.
import { describe, expect, it } from 'vitest';
import { allowanceOf, degreeOf, nextStart } from '../../../src/dispatch/core/decide/decide.js';
import type { DispatchChangeRequest } from '../../../src/dispatch/core/facts/facts.js';
import { defaultOverlapResources } from '../../../src/dispatch/core/overlap-score/resources/index.js';
import { areaTree, dcr, dispatchFacts, NOW, REPO, REPO_B } from '../../_helpers/dispatch.js';

function work(
  n: number,
  station: DispatchChangeRequest['ref']['station'] = 'plan_review',
  declared: string[] = ['payments'],
  paths: string[] = [],
): DispatchChangeRequest {
  const cr = dcr(n, {
    started: true,
    station,
    declared,
    stop: {
      after: 'release_planner',
      stoppedAt: NOW.toISOString(),
      releasedAt: station === 'build' ? NOW.toISOString() : null,
    },
  });
  cr.files = { paths, incomplete: [] };
  return cr;
}

function facts(workItems: DispatchChangeRequest[], maxImplementing = 3) {
  return dispatchFacts({
    changeRequests: workItems,
    repositorySettings: new Map([
      [REPO, { stopAfter: 'release_planner', maxImplementing, decision: 'degree' }],
    ]),
  });
}

describe('dispatch by conflict with the work in flight, in sync', () => {
  it('uses allowance 4 / 3 / 1 by active implementation count', () => {
    expect([0, 1, 2, 7].map((active) => allowanceOf(active))).toEqual([4, 3, 1, 1]);
  });

  it('nothing in flight: 1, and it starts', () => {
    const a = work(18);
    const input = facts([a]);
    expect(degreeOf(a, [], input).degree).toBe(1);
    expect(nextStart(input)?.candidate.ref.id).toBe(a.ref.id);
  });

  it('no functional area and no file in common: 1', () => {
    const a = work(18, 'plan_review', ['ledger'], ['src/ledger.ts']);
    const b = work(21, 'build', ['payments'], ['src/payments.ts']);
    expect(degreeOf(a, [b], facts([a, b])).degree).toBe(1);
  });

  it('a functional area in common, no file in common: 2', () => {
    const a = work(18, 'plan_review', ['refunds'], ['src/refunds.ts']);
    const b = work(21, 'build', ['payments'], ['src/payments.ts']);
    expect(degreeOf(a, [b], facts([a, b]))).toMatchObject({
      degree: 2,
      blocking: { degree: 2 },
    });
  });

  it('a file in common: 3; a hub file in common does not count', () => {
    const a = work(18, 'plan_review', ['ledger'], ['src/wiring.ts', 'src/shared.ts']);
    const b = work(21, 'build', ['payments'], ['src/wiring.ts', 'src/shared.ts']);
    expect(degreeOf(a, [b], facts([a, b])).degree).toBe(3);
    const hubbed = facts([a, b]);
    (hubbed.trees as Map<string, ReturnType<typeof areaTree>>).set(
      REPO,
      areaTree([{ id: 'payments' }, { id: 'ledger' }], true, {
        hubs: ['src/wiring.ts', 'src/shared.ts'],
      }),
    );
    expect(degreeOf(a, [b], hubbed).degree).toBe(1);
  });

  it('scores against everything in flight: the worst one is its score', () => {
    const a = work(18, 'plan_review', ['refunds'], ['src/refunds.ts']);
    const apartOne = work(21, 'build', ['ledger'], ['src/ledger.ts']);
    const sameFile = work(22, 'build', ['catalog'], ['src/refunds.ts']);
    expect(degreeOf(a, [apartOne, sameFile], facts([a, apartOne, sameFile]))).toMatchObject({
      degree: 3,
      blocking: { rightChangeRequestId: expect.any(String) },
    });
  });

  it('counts a different repository as apart', () => {
    const a = work(18);
    const b = work(21, 'build');
    b.ref.repositoryId = REPO_B;
    expect(degreeOf(a, [b], facts([a, b])).degree).toBe(1);
  });

  it('starts the one that conflicts least, then the longest waiting', () => {
    const conflicts = work(18, 'plan_review', ['refunds'], ['src/refunds.ts']);
    const apart = work(19, 'plan_review', ['catalog'], ['src/catalog.ts']);
    const running = work(21, 'build', ['payments'], ['src/payments.ts']);
    const running2 = work(22, 'build', ['payments'], ['src/payments2.ts']);
    // Two running: allowance 1. The 2 waits; the 1 starts.
    expect(nextStart(facts([conflicts, apart, running, running2]))?.candidate.ref.id).toBe(
      apart.ref.id,
    );
    const a = work(30, 'plan_review', ['catalog']);
    const b = work(31, 'plan_review', ['ledger']);
    if (b.stop !== null) b.stop.stoppedAt = '2026-09-28T00:00:00.000Z';
    expect(nextStart(facts([a, b]))?.candidate.ref.id).toBe(b.ref.id);
  });

  it('both bumping the workflow version: 5, and it never starts', () => {
    const bump = defaultOverlapResources.extract({
      changes: [
        {
          path: 'src/version.ts',
          before: 'export const WORKFLOW_VERSION = 7;',
          after: 'export const WORKFLOW_VERSION = 8;',
        },
      ],
    });
    const a = work(18, 'plan_review', ['ledger']);
    const b = work(21, 'build', ['catalog']);
    a.resources = bump;
    b.resources = bump;
    expect(degreeOf(a, [b], facts([a, b]))).toMatchObject({
      degree: 5,
      reason: expect.stringContaining('WORKFLOW_VERSION'),
    });
    expect(nextStart(facts([a, b], 0))).toBeNull();
  });

  it('the same lines of a file in common: 4; other lines of it: 3', () => {
    const a = work(18, 'plan_review', ['ledger'], ['src/a.ts']);
    const b = work(21, 'build', ['catalog'], ['src/a.ts']);
    a.changedLines = { 'src/a.ts': [[10, 20]] };
    b.changedLines = { 'src/a.ts': [[15, 16]] };
    expect(degreeOf(a, [b], facts([a, b])).degree).toBe(4);
    b.changedLines = { 'src/a.ts': [[30, 31]] };
    expect(degreeOf(a, [b], facts([a, b])).degree).toBe(3);
  });

  it('changes that could not be read are a 3, never apart', () => {
    const a = work(18, 'plan_review', ['ledger']);
    const b = work(21, 'build', ['catalog']);
    b.resources = 'unreadable';
    expect(degreeOf(a, [b], facts([a, b]))).toMatchObject({
      degree: 3,
      reason: expect.stringContaining('could not be read'),
    });
  });

  it('starts nothing at or over the cap', () => {
    const a = work(18, 'plan_review', ['ledger']);
    const b = work(21, 'build');
    expect(nextStart(facts([a, b], 1))).toBeNull();
    expect(nextStart(facts([a, b], 0))?.candidate.ref.id).toBe(a.ref.id);
  });
});
