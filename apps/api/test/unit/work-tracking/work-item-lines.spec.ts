// A work item's story in the logs (_plans/run-logging/run-logging-and-error-handling.md, 13.1–13.2):
// made, edited, its status moved, a change request linked and unlinked, deleted — one info line
// each, in the work item's frame, so `workItemId` (and the change request's id, on a link) comes
// from the frame, as the api logger's mixin writes it. A signal that throws is logged at warn with
// its error, and the write stands.

import { randomUUID } from 'node:crypto';

import { type WorkItemInput, workItemInputSchema } from '@rogo/api-schemas';
import pino from 'pino';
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
import { currentRunIds } from '../../../src/run-context.js';
import { person } from '../../../src/shared/core/domain/actor.js';
import { FakeChangeRequestGateway } from '../../../src/shared/core/ports/__fakes__/FakeChangeRequestGateway.js';
import { FakeOrgDirectory } from '../../../src/shared/core/ports/__fakes__/FakeOrgDirectory.js';
import { FakeWorkSignal } from '../../../src/shared/core/ports/__fakes__/FakeWorkSignal.js';
import { FakeWorkItemStore } from '../../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemStore.js';
import {
  registerWorkItemLog,
  resetWorkItemLog,
} from '../../../src/work-tracking/core/work-items/ports/WorkItemLog.port.js';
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

describe('work item lines', () => {
  const logged: Record<string, unknown>[] = [];
  let signal: FakeWorkSignal;
  let gateway: FakeChangeRequestGateway;

  beforeEach(() => {
    logged.length = 0;
    // The frame's ids on every line, as `logger.ts`'s mixin writes them.
    registerWorkItemLog(
      pino(
        { level: 'info', mixin: () => currentRunIds() },
        {
          write: (line: string) => {
            logged.push(JSON.parse(line) as Record<string, unknown>);
          },
        },
      ),
    );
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
    resetWorkItemLog();
    resetWorkItemStore();
    resetOrgDirectory();
    resetChangeRequestGateway();
    resetWorkSignal();
  });

  const line = (msg: string) => logged.find((l) => l['msg'] === msg);

  it('a create is one info line carrying the new workItemId, outside any request frame', async () => {
    const item = await createWorkItem(input(), person('ops@example.com'), EVERYONE);
    expect(line('work_item.created')).toMatchObject({
      level: 30,
      workItemId: item.id,
      customerId: CUSTOMER,
      kind: 'request',
      by: 'person',
    });
  });

  it('an edit names the fields it changed; a status change says from and to', async () => {
    const item = await createWorkItem(input(), null, EVERYONE);
    const edited = await updateWorkItem(
      item.id,
      input({ title: 'Reopen it' }),
      item.updatedAt,
      EVERYONE,
    );
    expect(line('work_item.edited')).toMatchObject({ workItemId: item.id, fields: ['title'] });
    await setWorkItemStatus(
      CUSTOMER,
      item.id,
      { status: 'in_progress', cancelReason: null, duplicateOfId: null },
      edited.updatedAt,
      EVERYONE,
    );
    expect(line('work_item.status_changed')).toMatchObject({
      workItemId: item.id,
      from: 'todo',
      to: 'in_progress',
    });
  });

  it('a link and an unlink carry the change request from the frame; a delete is logged', async () => {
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
    expect(line('work_item.linked')).toMatchObject({
      workItemId: item.id,
      changeRequestId: cr.id,
      source: 'manual',
    });
    await unlinkByHand(CUSTOMER, item.id, cr.id, EVERYONE);
    expect(line('work_item.unlinked')).toMatchObject({
      workItemId: item.id,
      changeRequestId: cr.id,
    });
    await deleteWorkItem(CUSTOMER, item.id, EVERYONE);
    expect(line('work_item.deleted')).toMatchObject({ workItemId: item.id });
  });

  it('a signal that throws is logged at warn with its error, and the write stands', async () => {
    signal.failWith(new Error('redis is down'));
    const item = await createWorkItem(input(), null, EVERYONE);
    expect(item.title).toBe('Reopen a closed change request');
    expect(line('work_signal.failed')).toMatchObject({
      level: 40,
      workItemId: item.id,
      customerId: CUSTOMER,
      err: { message: 'redis is down' },
    });
  });
});
