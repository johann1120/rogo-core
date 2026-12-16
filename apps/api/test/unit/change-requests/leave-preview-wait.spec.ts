// A redo rewound a CR out of its wait for a preview lease
// (_plans/rogo-preview-cap-and-build.md, 2.2): its `waiting` row goes and the
// page is told; a `held` lease is never touched on this path.

import { describe, expect, it } from 'vitest';
import type { CrChangeReason } from '../../../src/change-requests/core/domain/workflow.js';
import { makeLeavePreviewWaitFn } from '../../../src/change-requests/infrastructure/temporal/activities/leave-preview-wait.js';
import { TestPreviewLeases } from '../../_helpers/store-facts.js';

// cr-1 holds the one lease (max 1), cr-2 waits for it.
async function setup() {
  const leases = new TestPreviewLeases();
  for (const id of ['cr-1', 'cr-2']) {
    await leases.tryAcquire({
      changeRequestId: id,
      repositoryId: 'repo-1',
      workflowId: `cr-${id}`,
      max: 1,
    });
  }
  const bumps: { crId: string; reason: CrChangeReason }[] = [];
  const fn = makeLeavePreviewWaitFn({
    previewLeases: leases,
    crChanges: {
      bump: (crId: string, reason: CrChangeReason) => {
        bumps.push({ crId, reason });
        return Promise.resolve(1);
      },
    },
  });
  return {
    leases,
    bumps,
    leave: (crId: string) => fn({ correlationId: 'corr-1', changeRequestId: crId }),
  };
}

describe('leavePreviewWaitFn', () => {
  it('releases a waiting row and bumps the CR out of the wait', async () => {
    const { leases, bumps, leave } = await setup();
    expect(await leave('cr-2')).toEqual({ released: true });
    expect(leases.rows.has('cr-2')).toBe(false);
    expect(leases.rows.get('cr-1')?.state).toBe('held');
    expect(bumps).toEqual([{ crId: 'cr-2', reason: 'preview.slot_taken' }]);
  });

  it('never releases a held lease', async () => {
    const { leases, bumps, leave } = await setup();
    expect(await leave('cr-1')).toEqual({ released: false });
    expect(leases.rows.get('cr-1')?.state).toBe('held');
    expect(bumps).toEqual([]);
  });

  it('is idempotent: no row is a no-op', async () => {
    const { bumps, leave } = await setup();
    await leave('cr-2');
    expect(await leave('cr-2')).toEqual({ released: false });
    expect(await leave('cr-9')).toEqual({ released: false });
    expect(bumps).toHaveLength(1);
  });
});
