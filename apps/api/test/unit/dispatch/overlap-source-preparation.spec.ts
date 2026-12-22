import { describe, expect, it, vi } from 'vitest';
import { OverlapSourcePreparation } from '../../../src/dispatch/core/overlap-score/OverlapSourcePreparation.js';
import { CUSTOMER, crId, dcr, dispatchFacts, OTHER_CUSTOMER } from '../../_helpers/dispatch.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

const sources = { version: 'prepared', documents: [], brief: null, accepted: [] };
describe('worker overlap source preparation', () => {
  it('prepares through the canonical owner, invalidates, then enqueues refreshed metadata', async () => {
    const facts = dispatchFacts({ changeRequests: [dcr(1)] });
    const read = vi.fn(() => Promise.resolve(facts));
    const prepare = vi.fn((id: string) => {
      const cr = facts.changeRequests.find((one) => one.ref.id === id);
      if (cr !== undefined) cr.overlapSources = sources;
      return Promise.resolve();
    });
    const invalidate = vi.fn();
    const enqueue = vi.fn((_facts: ReturnType<typeof dispatchFacts>) => Promise.resolve(1));
    const service = new OverlapSourcePreparation({
      customers: () => Promise.resolve([CUSTOMER]),
      facts: read,
      prepare,
      invalidate,
      enqueue,
      maxPerPass: 2,
    });
    expect(await service.pass(EVERYONE)).toBe(1);
    expect(prepare).toHaveBeenCalledWith(crId(1));
    expect(read).toHaveBeenCalledTimes(2);
    expect(invalidate).toHaveBeenCalledWith(CUSTOMER);
    expect(enqueue.mock.calls[0]?.[0]?.changeRequests[0]?.overlapSources).toEqual(sources);
  });

  it('rotates through all missing CRs even when early metadata remains unavailable', async () => {
    const facts = dispatchFacts({ changeRequests: [1, 2, 3, 4, 5].map((n) => dcr(n)) });
    const prepare = vi.fn((_id: string) => Promise.resolve());
    const service = new OverlapSourcePreparation({
      customers: () => Promise.resolve([CUSTOMER]),
      facts: () => Promise.resolve(facts),
      prepare,
      invalidate: vi.fn(),
      enqueue: () => Promise.resolve(0),
      maxPerPass: 2,
    });
    await service.pass(EVERYONE);
    await service.pass(EVERYONE);
    await service.pass(EVERYONE);
    expect(prepare.mock.calls.map((one) => one[0])).toEqual([
      crId(1),
      crId(2),
      crId(3),
      crId(4),
      crId(5),
      crId(1),
    ]);
  });

  it('gives each customer a turn and refills jobs even when all sources are prepared', async () => {
    const enqueue = vi.fn((_facts: ReturnType<typeof dispatchFacts>) => Promise.resolve(0));
    const prepare = vi.fn((_id: string) => Promise.resolve());
    const service = new OverlapSourcePreparation({
      customers: () => Promise.resolve([OTHER_CUSTOMER, CUSTOMER]),
      facts: (customerId) =>
        Promise.resolve(
          dispatchFacts({ customerId, changeRequests: [{ ...dcr(1), overlapSources: sources }] }),
        ),
      prepare,
      invalidate: vi.fn(),
      enqueue,
      maxPerPass: 1,
    });
    await service.pass(EVERYONE);
    await service.pass(EVERYONE);
    await service.pass(EVERYONE);
    expect(enqueue.mock.calls.map((one) => one[0].customerId)).toEqual([
      CUSTOMER,
      OTHER_CUSTOMER,
      CUSTOMER,
    ]);
    expect(prepare).not.toHaveBeenCalled();
  });

  it('logs a broken legacy source and continues to later ones without losing its cursor', async () => {
    const prepare = vi.fn((id: string) =>
      id === crId(1) ? Promise.reject(new Error('broken')) : Promise.resolve(),
    );
    const warn = vi.fn();
    const enqueue = vi.fn(() => Promise.resolve(0));
    const service = new OverlapSourcePreparation({
      customers: () => Promise.resolve([CUSTOMER]),
      facts: () => Promise.resolve(dispatchFacts({ changeRequests: [1, 2, 3].map((n) => dcr(n)) })),
      prepare,
      invalidate: vi.fn(),
      enqueue,
      maxPerPass: 2,
      warn,
    });
    await service.pass(EVERYONE);
    await service.pass(EVERYONE);
    expect(prepare.mock.calls.map((one) => one[0])).toEqual([crId(1), crId(2), crId(3), crId(1)]);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(enqueue).toHaveBeenCalledTimes(2);
  });
});
