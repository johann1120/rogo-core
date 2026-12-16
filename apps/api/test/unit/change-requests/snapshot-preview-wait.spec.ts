// `CrSnapshot.previewWait` (_plans/rogo-preview-cap-and-build.md, 4.2): the
// pure derivation both snapshot services share. Set only while the CR's lease
// row is `waiting` AND the CR is at `preview_deploy` (its `status_on_entry`,
// `final_review`); null once held, released, terminal or elsewhere.

import { describe, expect, it } from 'vitest';
import { previewWaitOf } from '../../../src/change-requests/core/domain/snapshot.js';
import type { PreviewLease } from '../../../src/change-requests/core/ports/PreviewLeaseStore.port.js';

const SINCE = new Date('2026-10-14T09:00:00Z');

function holder(n: number): PreviewLease {
  return {
    changeRequestId: `cr-${n}`,
    repositoryName: 'rogo-mvp',
    number: n,
    repositoryId: 'repo-1',
    workflowId: `wf-${n}`,
    state: 'held',
    requestedAt: new Date('2026-10-14T08:00:00Z'),
    acquiredAt: new Date('2026-10-14T08:00:00Z'),
    attemptStartedAt: new Date('2026-10-14T08:00:00Z'),
  };
}

const waiting = { state: 'waiting' as const, requestedAt: SINCE };
const holders = [holder(12), holder(14)];

describe('previewWaitOf', () => {
  it('a waiting lease at final_review: the live holders, named and nothing more, the limit and since', () => {
    expect(previewWaitOf({ status: 'final_review', lease: waiting, holders, max: 2 })).toEqual({
      holders: [
        { changeRequestId: 'cr-12', repositoryName: 'rogo-mvp', number: 12 },
        { changeRequestId: 'cr-14', repositoryName: 'rogo-mvp', number: 14 },
      ],
      max: 2,
      since: '2026-10-14T09:00:00.000Z',
    });
  });

  it('a held lease is null — the wait is over', () => {
    expect(
      previewWaitOf({
        status: 'final_review',
        lease: { state: 'held', requestedAt: SINCE },
        holders,
        max: 2,
      }),
    ).toBeNull();
  });

  it('no lease row (released, or never asked) is null', () => {
    expect(previewWaitOf({ status: 'final_review', lease: null, holders, max: 2 })).toBeNull();
  });

  it.each([
    'completed',
    'cancelled',
    'failed',
  ])('a terminal CR (%s) with a stale waiting row is null', (status) => {
    expect(previewWaitOf({ status, lease: waiting, holders, max: 2 })).toBeNull();
  });

  it.each([
    'implementation',
    'plan_review',
    'blocked',
  ])('a CR at another status (%s — a redo moved it back, a park) is null', (status) => {
    expect(previewWaitOf({ status, lease: waiting, holders, max: 2 })).toBeNull();
  });
});
