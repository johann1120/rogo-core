// A work item the Dashboard shows tells it when it changed
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6b): made, a title
// edit, a status change, made an Epic, a change request linked or unlinked by
// hand, deleted — each once, with its customer. A write that is refused tells
// nothing, and a signal that fails leaves the write done.

import { randomUUID } from 'node:crypto';

import { type WorkItemInput, workItemInputSchema } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  registerChangeRequestGateway,
  resetChangeRequestGateway,
} from '../../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import {
  registerWorkSignal,
  resetWorkSignal,
} from '../../../src/dispatch/core/ports/WorkSignal.port.js';
import {
  registerOrgDirectory,
  resetOrgDirectory,
} from '../../../src/organization/core/ports/OrgDirectory.port.js';
import { person } from '../../../src/shared/core/domain/actor.js';
import { FakeChangeRequestGateway } from '../../../src/shared/core/ports/__fakes__/FakeChangeRequestGateway.js';
import { FakeOrgDirectory } from '../../../src/shared/core/ports/__fakes__/FakeOrgDirectory.js';
import { FakeWorkSignal } from '../../../src/shared/core/ports/__fakes__/FakeWorkSignal.js';
import { convertToEpic } from '../../../src/work-tracking/core/work-items/convert-to-epic.js';
import { FakeWorkItemStore } from '../../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemStore.js';
import {
  registerWorkItemStore,
  resetWorkItemStore,
} from '../../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import {
  linkByHand,
  unlinkByHand,
} from '../../../src/work-tracking/core/work-items/work-item-change-requests.js';
import {
  createWorkItem,
  deleteWorkItem,
  setWorkItemStatus,
  updateWorkItem,
} from '../../../src/work-tracking/core/work-items/work-item-service.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

const CLIENT = randomUUID();
const CUSTOMER = randomUUID();
const PRODUCT = randomUUID();
const PROJECT = randomUUID();
const REPO = randomUUID();

function input(overrides: Record<string, unknown> = {}): WorkItemInput {
  return workItemInputSchema.parse({
    clientId: CLIENT,
    customerId: CUSTOMER,
    kind: 'request',
    title: 'Reopen a closed change request',
    description: 'Let an operator reopen one.',
    acceptanceCriteria: 'It reopens',
    projectIds: [PROJECT],
    ...overrides,
  });
}

describe('work item signals', () => {
  let signal: FakeWorkSignal;
  let gateway: FakeChangeRequestGateway;

  beforeEach(() => {
    registerWorkItemStore(new FakeWorkItemStore());
    registerOrgDirectory(
      new FakeOrgDirectory({
        clients: [{ id: CLIENT, name: 'Shyfox' }],
        customers: [{ id: CUSTOMER, clientId: CLIENT, name: 'Rogo' }],
        products: [
          {
            id: PRODUCT,
            customerId: CUSTOMER,
            name: 'Rogo',
            projects: [{ id: PROJECT, productId: PRODUCT, name: 'rogo-mvp' }],
          },
        ],
        repositories: [{ id: REPO, projectId: PROJECT, name: 'rogo-mvp', defaultBranch: 'main' }],
      }),
    );
    gateway = new FakeChangeRequestGateway();
    registerChangeRequestGateway(gateway);
    signal = new FakeWorkSignal();
    registerWorkSignal(signal);
  });

  afterEach(() => {
    resetWorkItemStore();
    resetOrgDirectory();
    resetChangeRequestGateway();
    resetWorkSignal();
  });

  const told = (id: string) => signal.of('work_item', id).map((s) => s.customerId);

  it('tells of a work item made, its title edited and its status moved', async () => {
    const item = await createWorkItem(input(), person('ops@example.com'), EVERYONE);
    expect(told(item.id)).toEqual([CUSTOMER]);
    const edited = await updateWorkItem(
      item.id,
      input({ title: 'Reopen it' }),
      item.updatedAt,
      EVERYONE,
    );
    expect(told(item.id)).toHaveLength(2);
    await setWorkItemStatus(
      CUSTOMER,
      item.id,
      { status: 'in_progress', cancelReason: null, duplicateOfId: null },
      edited.updatedAt,
      EVERYONE,
    );
    expect(told(item.id)).toEqual([CUSTOMER, CUSTOMER, CUSTOMER]);
  });

  it('tells of a work item made an Epic, and of one deleted', async () => {
    const item = await createWorkItem(input(), null, EVERYONE);
    await convertToEpic(CUSTOMER, item.id, [], item.updatedAt, EVERYONE);
    expect(told(item.id)).toHaveLength(2);
    await deleteWorkItem(CUSTOMER, item.id, EVERYONE);
    expect(told(item.id)).toHaveLength(3);
  });

  it('tells of a change request linked and unlinked by hand', async () => {
    const item = await createWorkItem(input(), null, EVERYONE);
    const cr = gateway.seed({ repositoryId: REPO, status: 'design' });
    await linkByHand(
      CUSTOMER,
      item.id,
      {
        changeRequestId: cr.id,
        covers: [],
        expectedUpdatedAt: item.updatedAt,
      },
      EVERYONE,
    );
    expect(told(item.id)).toHaveLength(2);
    await unlinkByHand(CUSTOMER, item.id, cr.id, EVERYONE);
    expect(told(item.id)).toEqual([CUSTOMER, CUSTOMER, CUSTOMER]);
  });

  it('tells nothing of a write that was refused', async () => {
    const item = await createWorkItem(input(), null, EVERYONE);
    const stale = new Date(item.updatedAt.getTime() - 1000);
    await expect(
      updateWorkItem(item.id, input({ title: 'Late' }), stale, EVERYONE),
    ).rejects.toThrow();
    expect(told(item.id)).toHaveLength(1);
  });

  it('leaves the write done when the signal fails', async () => {
    signal.failWith(new Error('redis is down'));
    const item = await createWorkItem(input(), null, EVERYONE);
    const edited = await updateWorkItem(
      item.id,
      input({ title: 'Reopen it' }),
      item.updatedAt,
      EVERYONE,
    );
    expect(edited.title).toBe('Reopen it');
    expect(signal.signals).toEqual([]);
  });
});
