// The comes-after port's contract against the work items service it publishes
// (`WorkItemOrdersService` over the work item store's fake).

import { randomUUID } from 'node:crypto';

import { workItemInputSchema } from '@rogo/api-schemas';
import { afterAll, beforeAll } from 'vitest';
import {
  registerWorkSignal,
  resetWorkSignal,
} from '../../src/dispatch/core/ports/WorkSignal.port.js';
import { FakeWorkSignal } from '../../src/shared/core/ports/__fakes__/FakeWorkSignal.js';
import { WorkItemOrdersService } from '../../src/work-tracking/core/work-items/order-service.js';
import { FakeWorkItemStore } from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemStore.js';
import {
  registerWorkItemStore,
  resetWorkItemStore,
} from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { describeWorkItemOrdersContract } from './WorkItemOrders.contract.js';

const store = new FakeWorkItemStore();

beforeAll(() => {
  registerWorkItemStore(store);
  registerWorkSignal(new FakeWorkSignal());
});

afterAll(() => {
  resetWorkItemStore();
  resetWorkSignal();
});

describeWorkItemOrdersContract('the work items service', () => ({
  port: new WorkItemOrdersService(),
  workItem: async (customerId) => {
    const item = await store.create(
      workItemInputSchema.parse({
        kind: 'request',
        clientId: randomUUID(),
        customerId,
        title: 'A request',
        description: 'What it needs.',
        projectIds: [randomUUID()],
      }),
      null,
    );
    return item.id;
  },
  edges: async (customerId) => {
    const ids = (await store.findByIds(customerId, EVERYONE)).map((item) => item.id);
    const rows = await store.workItemOrder({ later: ids }, EVERYONE);
    return rows.map((row) => ({
      later: row.workItemId,
      earlier: row.afterWorkItemId,
      note: row.note,
    }));
  },
}));
