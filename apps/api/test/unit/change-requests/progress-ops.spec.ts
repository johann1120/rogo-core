// The workflow's checkpoint as ops (one-cr-store 8.3, `progress-ops.ts`): what the workflow sends is
// what changed, the store's rule rebuilds the progress from it exactly, and the same two trees
// always give the same ops (a retried activity carries the same change, its receipt applies once).

import { describe, expect, it } from 'vitest';

import {
  applyProgressOps,
  progressOps,
} from '../../../src/change-requests/core/domain/cr-store/progress-ops.js';
import { createDraftState } from '../../../src/change-requests/core/state/index.js';

const draft = createDraftState({ crId: '00000000-0000-4000-8000-000000000001' });

describe('progress ops', () => {
  it('rebuild the decided progress from the stored one exactly', () => {
    const next = structuredClone(draft);
    next.seq += 1;
    next.lifecycle = { kind: 'active' };
    next.park = {
      id: 'park',
      kind: 'error',
      cause: { kind: 'system', code: 'heartbeat' },
      reasonRef: null,
      stepKey: 'cr/design',
      cycle: 1,
      since: '2026-11-10T09:00:00.000Z',
      allowedInputs: ['resume'],
      sourceRef: null,
    };
    next.delivery.pr = { url: 'https://example.test/pull/1', number: 1 };
    const ops = progressOps(draft, next);
    expect(applyProgressOps(draft, ops)).toEqual(next);
    // Only what moved: the stored state's other facts are not sent again.
    expect(ops.map((op) => op.path.join('.'))).toEqual([
      'delivery.pr',
      'lifecycle.kind',
      'park',
      'seq',
    ]);
  });

  it('set a fact back to null and remove a key that went away', () => {
    const parked = { ...structuredClone(draft), park: { id: 'x' }, extra: { gone: 1 } };
    const cleared = { ...structuredClone(draft), park: null };
    const ops = progressOps(parked, cleared);
    expect(ops).toEqual([{ path: ['extra'] }, { path: ['park'], value: null }]);
    expect(applyProgressOps(parked, ops)).toEqual(cleared);
  });

  it('are the same for the same two trees, whatever order their keys were written in', () => {
    const a = { b: 1, a: { y: [1, 2], x: 'p' } };
    const b = { a: { x: 'q', y: [1, 2, 3] }, b: 1 };
    const reordered = { a: { y: [1, 2], x: 'p' }, b: 1 };
    expect(progressOps(a, b)).toEqual(progressOps(reordered, b));
    expect(progressOps(a, a)).toEqual([]);
  });

  it('refuse an op whose path does not lead to an object', () => {
    expect(() => applyProgressOps({ a: 1 }, [{ path: ['a', 'b'], value: 2 }])).toThrow(
      'is not an object',
    );
  });
});
