// Product/Delivery Phase 0: the live read's time windows and count before extending them.
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installCrFixture } from '../../_helpers/projected-cr-fixture.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from '../_setup.js';

const { customerId } = TEST_IDS;
const DAY = 86_400_000;

describe('in-flight baseline', () => {
  let h: TestHarness;
  beforeEach(() => {
    h = buildTestApp();
  });
  afterEach(resetAllPorts);

  it.each([
    [undefined, []],
    ['today', [0]],
    ['7d', [0, 3]],
    ['30d', [0, 3, 20]],
  ] as const)('done=%s preserves the live work and selects its completion window', async (done, ages) => {
    const active = await seedChangeRequest(h, { status: 'design', title: 'Working' });
    const completed = new Map<number, string>();
    for (const days of [0, 3, 20, 45]) {
      const cr = await seedChangeRequest(h, {
        status: 'completed',
        title: `Finished ${String(days)}`,
      });
      installCrFixture(h.store, {
        crId: cr.id,
        status: 'completed',
        completedAt: new Date(Date.now() - days * DAY - 1000),
      });
      completed.set(days, cr.id);
    }
    const failed = await seedChangeRequest(h, { status: 'failed' });
    const cancelled = await seedChangeRequest(h, { status: 'cancelled' });
    const res = await request(h.app)
      .get('/api/in-flight')
      .query({ customerId, ...(done === undefined ? {} : { done }) });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.done).toBe(done ?? null);
    const rows = res.body.data.items as { id: string; state: string }[];
    expect(rows.map((row) => row.id).toSorted((a, b) => a.localeCompare(b))).toEqual(
      [active.id, ...ages.map((age) => completed.get(age))].toSorted((a, b) =>
        String(a).localeCompare(String(b)),
      ),
    );
    expect(rows.find((row) => row.id === active.id)?.state).toBe('moving');
    expect(rows.filter((row) => row.id !== active.id).every((row) => row.state === 'done')).toBe(
      true,
    );
    expect(rows.map((row) => row.id)).not.toContain(failed.id);
    expect(rows.map((row) => row.id)).not.toContain(cancelled.id);
  });

  it('count is independent of Done and excludes another customer', async () => {
    await seedChangeRequest(h, { status: 'draft' });
    await seedChangeRequest(h, { status: 'design' });
    const res = await request(h.app).get('/api/in-flight/count').query({ customerId });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ yours: 1, intakes: 0, stuck: 0, readyToClose: 0 });
    const other = await request(h.app)
      .get('/api/in-flight/count')
      .query({ customerId: randomUUID() });
    expect(other.body.data).toEqual({ yours: 0, intakes: 0, stuck: 0, readyToClose: 0 });
  });
});
