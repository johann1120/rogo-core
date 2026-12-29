import { randomUUID } from 'node:crypto';

import { workItemInputSchema } from '@rogo/api-schemas';
import { afterAll, beforeAll } from 'vitest';
import {
  type ChangeRequestGateway,
  registerChangeRequestGateway,
  resetChangeRequestGateway,
} from '../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import {
  registerWorkSignal,
  resetWorkSignal,
} from '../../src/dispatch/core/ports/WorkSignal.port.js';
import { FakeWorkSignal } from '../../src/shared/core/ports/__fakes__/FakeWorkSignal.js';
import { FakeWorkItemStore } from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemStore.js';
import {
  registerWorkItemStore,
  resetWorkItemStore,
} from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { WorkItemEditsService } from '../../src/work-tracking/core/work-items/work-item-edits.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { describeWorkItemEditsContract } from './WorkItemEdits.contract.js';

const store = new FakeWorkItemStore();

beforeAll(() => {
  registerWorkItemStore(store);
  registerWorkSignal(new FakeWorkSignal());
  registerChangeRequestGateway({
    summaries: (ids: string[]) =>
      Promise.resolve(ids.map((id) => ({ id, displayNumber: 'CR-1', status: 'running' }))),
  } as unknown as ChangeRequestGateway);
});

afterAll(() => {
  resetWorkItemStore();
  resetWorkSignal();
  resetChangeRequestGateway();
});

describeWorkItemEditsContract('the work items service', () => ({
  port: new WorkItemEditsService(),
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
    return { id: item.id, updatedAt: item.updatedAt.toISOString() };
  },
  startDelivery: async (_customerId, workItemId) => {
    await store.link(
      workItemId,
      {
        changeRequestId: randomUUID(),
        repositoryId: randomUUID(),
        covers: [],
        after: [],
        source: { feature: 'manual', id: null },
      },
      EVERYONE,
    );
  },
  read: (customerId, workItemId) => store.findById(customerId, workItemId, EVERYONE),
}));
