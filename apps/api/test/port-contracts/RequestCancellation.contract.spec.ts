import { randomUUID } from 'node:crypto';
import { workItemInputSchema } from '@rogo/api-schemas';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeRequestCancellation } from '../../src/work-tracking/core/ports/__fakes__/FakeRequestCancellation.js';
import { getWorkItemStore } from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { RequestCancellationService } from '../../src/work-tracking/core/work-items/request-cancellation.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, TEST_IDS } from '../integration/_setup.js';

afterEach(resetAllPorts);
const { customerId, projectId, clientId, repositoryId } = TEST_IDS;
describe.each(['fake', 'service'])('request cancellation %s', (mode) => {
  async function fixture(linked: boolean, ended = false) {
    buildTestApp();
    const store = getWorkItemStore();
    const row = await store.create(
      workItemInputSchema.parse({
        kind: 'request',
        status: 'todo',
        customerId,
        clientId,
        projectIds: [projectId],
        title: 'Export',
        description: 'Export invoices',
      }),
      null,
    );
    if (linked)
      await store.link(
        row.id,
        {
          changeRequestId: randomUUID(),
          repositoryId,
          covers: [],
          after: [],
          source: { feature: 'manual', id: null },
        },
        EVERYONE,
      );
    const current = await store.findById(customerId, row.id, EVERYONE);
    if (current === null) throw new Error('missing work item');
    const target = { id: row.id, updatedAt: current.updatedAt.toISOString() };
    const fake = new FakeRequestCancellation();
    fake.rows.set(row.id, {
      customerId,
      updatedAt: target.updatedAt,
      linked,
      canceled: false,
      ended,
    });
    const service = new RequestCancellationService({ ended: () => Promise.resolve(ended) });
    return { target, port: mode === 'fake' ? fake : service };
  }
  it('checks ownership, freshness, and resumption', async () => {
    const { target, port } = await fixture(false);
    expect(await port.check(randomUUID(), target, false, EVERYONE)).toBe(false);
    expect(
      await port.check(
        customerId,
        { ...target, updatedAt: new Date(0).toISOString() },
        false,
        EVERYONE,
      ),
    ).toBe(false);
    expect(await port.check(customerId, target, false, EVERYONE)).toBe(true);
    await port.cancel(customerId, target, EVERYONE);
    expect(await port.check(customerId, target, false, EVERYONE)).toBe(false);
    expect(await port.check(customerId, target, true, EVERYONE)).toBe(true);
    await port.cancel(customerId, target, EVERYONE);
  });
  it('refuses delivery work', async () => {
    const { target, port } = await fixture(true);
    expect(await port.check(customerId, target, true, EVERYONE)).toBe(false);
    expect(await port.check(customerId, target, false, EVERYONE, true)).toBe(false);
  });
  it('withdraws a request whose delivery ended only when asked to', async () => {
    const { target, port } = await fixture(true, true);
    expect(await port.check(customerId, target, false, EVERYONE)).toBe(false);
    expect(await port.check(customerId, target, false, EVERYONE, true)).toBe(true);
    await port.cancel(customerId, target, EVERYONE);
    expect(await port.check(customerId, target, true, EVERYONE, true)).toBe(true);
  });
});
