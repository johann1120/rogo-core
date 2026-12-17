import { randomUUID } from 'node:crypto';
import { workItemInputSchema } from '@rogo/api-schemas';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeRequestCancellation } from '../../src/work-tracking/core/ports/__fakes__/FakeRequestCancellation.js';
import { getWorkItemStore } from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { RequestCancellationService } from '../../src/work-tracking/core/work-items/request-cancellation.js';
import { buildTestApp, resetAllPorts, TEST_IDS } from '../integration/_setup.js';

afterEach(resetAllPorts);
const { customerId, projectId, clientId, repositoryId } = TEST_IDS;
describe.each(['fake', 'service'])('request cancellation %s', (mode) => {
  async function fixture(linked: boolean) {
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
    const target = { id: row.id, updatedAt: row.updatedAt.toISOString() };
    if (linked)
      await store.link(row.id, {
        changeRequestId: randomUUID(),
        repositoryId,
        covers: [],
        after: [],
        source: { feature: 'manual', id: null },
      });
    const fake = new FakeRequestCancellation();
    fake.rows.set(row.id, { customerId, updatedAt: target.updatedAt, linked, canceled: false });
    return { target, port: mode === 'fake' ? fake : new RequestCancellationService() };
  }
  it('checks ownership, freshness, and resumption', async () => {
    const { target, port } = await fixture(false);
    expect(await port.check(randomUUID(), target, false)).toBe(false);
    expect(
      await port.check(customerId, { ...target, updatedAt: new Date(0).toISOString() }, false),
    ).toBe(false);
    expect(await port.check(customerId, target, false)).toBe(true);
    await port.cancel(customerId, target);
    expect(await port.check(customerId, target, false)).toBe(false);
    expect(await port.check(customerId, target, true)).toBe(true);
    await port.cancel(customerId, target);
  });
  it('refuses delivery work', async () => {
    const { target, port } = await fixture(true);
    expect(await port.check(customerId, target, true)).toBe(false);
  });
});
