import { describe, expect, it, vi } from 'vitest';
import type { DispatchChangeRequest } from '../../../src/dispatch/core/facts/facts.js';
import { recordOverlapMergeOrders } from '../../../src/dispatch/core/merge-order/record.js';
import { dcr, dispatchFacts, NOW, REPO } from '../../_helpers/dispatch.js';

// Two change requests sharing a file: a 3, scored in sync (`decide.ts`).
function work(n: number, station: DispatchChangeRequest['ref']['station'] = 'build') {
  const cr = dcr(n, { started: true, station, declared: ['payments'] });
  cr.files = { paths: ['src/shared-dependency.ts'], incomplete: [] };
  return cr;
}
function input(
  left: DispatchChangeRequest,
  right: DispatchChangeRequest,
  mode: 'hold' | 'shadow' | 'degree',
) {
  return dispatchFacts({
    changeRequests: [left, right],
    repositorySettings: new Map([
      [REPO, { stopAfter: 'release_planner', maxImplementing: 3, decision: mode }],
    ]),
  });
}
describe('dispatch merge priority recording', () => {
  it.each(['hold', 'shadow'] as const)('sends no write or signal in %s mode', async (mode) => {
    const reconcile = vi.fn();
    expect(await recordOverlapMergeOrders(input(work(16), work(21), mode), { reconcile })).toBe(0);
    expect(reconcile).not.toHaveBeenCalled();
  });
  it('records a scored pair with a new running member and one already awaiting review', async () => {
    const a = work(16, 'final_review');
    const b = work(21);
    const reconcile = vi.fn().mockResolvedValue(2);
    expect(await recordOverlapMergeOrders(input(a, b, 'degree'), { reconcile })).toBe(2);
    expect(reconcile).toHaveBeenCalledWith(
      expect.objectContaining({
        pairs: [expect.objectContaining({ degree: 3, scoredAt: NOW.toISOString() })],
      }),
    );
  });
  it('continues reconciling recorded pairs after both leave running without inventing a new pair', async () => {
    const reconcile = vi.fn().mockResolvedValue(0);
    await recordOverlapMergeOrders(
      input(work(16, 'final_review'), work(21, 'final_review'), 'degree'),
      { reconcile },
    );
    expect(reconcile).toHaveBeenCalledWith(
      expect.objectContaining({
        pairs: [],
        changeRequestIds: expect.arrayContaining([work(16).ref.id, work(21).ref.id]),
      }),
    );
  });
});
