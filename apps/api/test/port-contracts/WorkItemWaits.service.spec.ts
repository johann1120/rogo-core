import { randomUUID } from 'node:crypto';
import { workItemInputSchema } from '@rogo/api-schemas';
import { afterEach } from 'vitest';
import {
  registerChangeRequestGateway,
  resetChangeRequestGateway,
} from '../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import { FakeChangeRequestGateway } from '../../src/shared/core/ports/__fakes__/FakeChangeRequestGateway.js';
import { MANUAL_SOURCE } from '../../src/work-tracking/core/work-items/links.js';
import { FakeWorkItemStore } from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemStore.js';
import {
  registerWorkItemStore,
  resetWorkItemStore,
} from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { WorkItemWaitsService } from '../../src/work-tracking/core/work-items/work-item-waits.js';
import { describeWorkItemWaits } from './WorkItemWaits.contract.js';

afterEach(() => {
  resetChangeRequestGateway();
  resetWorkItemStore();
});

describeWorkItemWaits('work item order and merge facts', async (state, recorded) => {
  const store = new FakeWorkItemStore();
  const gateway = new FakeChangeRequestGateway();
  registerWorkItemStore(store);
  registerChangeRequestGateway(gateway);
  const customerId = randomUUID();
  const create = () =>
    store.create(
      workItemInputSchema.parse({
        customerId,
        clientId: randomUUID(),
        projectIds: [randomUUID()],
        kind: 'request',
        title: 'Export',
        description: 'Print a statement.',
      }),
      null,
    );
  const earlier = (await create()).id;
  const later = (await create()).id;
  await store.putWorkItemOrder(customerId, {
    workItemId: later,
    afterWorkItemId: earlier,
    note: null,
    by: null,
  });
  const repositoryId = randomUUID();
  const { id } = gateway.seed({ repositoryId, status: state === 'ended' ? 'failed' : 'completed' });
  store.links.set(id, {
    changeRequestId: id,
    workItemId: earlier,
    repositoryId,
    position: 1,
    after: [],
    covers: [],
    source: MANUAL_SOURCE,
    planVersion: null,
    createdAt: new Date(),
  });
  gateway.completed.set(id, {
    mergeSha: state === 'merged' && !recorded ? 'abc' : null,
    changed: [],
    documentsPath: '',
    requirements: '',
    prUrl: null,
  });
  const port = new WorkItemWaitsService(() => ({
    mergesSeen: () => Promise.resolve(recorded ? [{ changeRequestId: id }] : []),
  }));
  return { port, customerId, earlier, later };
});
