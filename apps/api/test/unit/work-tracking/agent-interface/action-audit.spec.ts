// The action-audit context through the work item services (_plans/work-tracking-agent-interface.md
// 3.2): each service an act tool reaches takes it as its optional last argument (`startLinked` in
// its options) and, once its write took effect, writes the act's one line, `agent.action_taken`,
// with the tool, the decision, the reason, the System that asked, the person who approved, the
// request and execution ids, and the outcome. An approved act records the System as requester and
// the person as approver; an act alone the System and no approver. Without a context — a person's
// route, the Dispatcher — nothing is written, and a refused write writes nothing either. The
// work item's creator stays who made it.

import { randomUUID } from 'node:crypto';
import { type WorkItemInput, workItemInputSchema } from '@rogo/api-schemas';
import type { AuditEventInput } from '@rogo/audit-events';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  registerChangeRequestGateway,
  resetChangeRequestGateway,
} from '../../../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import {
  registerWorkSignal,
  resetWorkSignal,
} from '../../../../src/dispatch/core/ports/WorkSignal.port.js';
import {
  registerOrgDirectory,
  resetOrgDirectory,
} from '../../../../src/organization/core/ports/OrgDirectory.port.js';
import {
  registerAuditEmitter,
  resetAuditEmitter,
} from '../../../../src/platform/core/ports/AuditEmitter.port.js';
import { registerSettings } from '../../../../src/platform/core/ports/Settings.port.js';
import type { ActionAuditContext } from '../../../../src/shared/core/domain/action-audit.js';
import { person, type SystemActor } from '../../../../src/shared/core/domain/actor.js';
import { FakeAuditEmitter } from '../../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeChangeRequestGateway } from '../../../../src/shared/core/ports/__fakes__/FakeChangeRequestGateway.js';
import { FakeOrgDirectory } from '../../../../src/shared/core/ports/__fakes__/FakeOrgDirectory.js';
import { FakeSettings } from '../../../../src/shared/core/ports/__fakes__/FakeSettings.js';
import { FakeWorkSignal } from '../../../../src/shared/core/ports/__fakes__/FakeWorkSignal.js';
import { convertToEpic } from '../../../../src/work-tracking/core/work-items/convert-to-epic.js';
import {
  putChangeRequestOrder,
  putWorkItemOrder,
  removeChangeRequestOrder,
  removeWorkItemOrder,
} from '../../../../src/work-tracking/core/work-items/order-service.js';
import { FakeWorkItemStore } from '../../../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemStore.js';
import {
  registerWorkItemStore,
  resetWorkItemStore,
} from '../../../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { startLinked } from '../../../../src/work-tracking/core/work-items/start-linked.js';
import type { WorkItem } from '../../../../src/work-tracking/core/work-items/types.js';
import {
  linkByHand,
  unlinkByHand,
  WorkItemChangeRequestsService,
} from '../../../../src/work-tracking/core/work-items/work-item-change-requests.js';
import {
  createWorkItem,
  setWorkItemStatus,
  updateWorkItem,
} from '../../../../src/work-tracking/core/work-items/work-item-service.js';
import { EVERYONE } from '../../../_helpers/tool-call.js';

const CLIENT = randomUUID();
const CUSTOMER = randomUUID();
const PRODUCT = randomUUID();
const PROJECT = randomUUID();
const REPO = randomUUID();
const OPS: SystemActor = {
  kind: 'system',
  systemId: 'rogo-ops',
  name: 'rogo-ops',
  customerId: null,
};
const PERSON = 'ops@example.com';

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

// A person approved the stored request.
function approved(tool: string): ActionAuditContext {
  return {
    tool,
    decision: 'approval',
    reason: 'The plan says so.',
    requestedBy: 'system:rogo-ops',
    approvedBy: PERSON,
    requestId: randomUUID(),
    executionId: randomUUID(),
  };
}

// The policy let the agent act.
function alone(tool: string): ActionAuditContext {
  return {
    tool,
    decision: 'alone',
    reason: 'Every change request completed and every line is covered.',
    requestedBy: 'system:rogo-ops',
    approvedBy: null,
    requestId: null,
    executionId: randomUUID(),
  };
}

// The line an act with `context` writes on `subject`.
function lineOf(
  context: ActionAuditContext,
  subject: { kind: 'work_item' | 'change_request'; id: string },
  changeRequestId?: string,
): AuditEventInput {
  return {
    type: 'agent.action_taken',
    subject: changeRequestId === undefined ? {} : { changeRequestId },
    payload: {
      tool: context.tool,
      subject,
      agent: {
        tool: context.tool,
        decision: context.decision,
        reason: context.reason,
        requestedBy: context.requestedBy,
        approvedBy: context.approvedBy,
        requestId: context.requestId,
        executionId: context.executionId,
        outcome: 'done',
      },
    },
  };
}

describe('the action-audit context through the work item services', () => {
  let audit: FakeAuditEmitter;
  let gateway: FakeChangeRequestGateway;

  beforeEach(() => {
    registerSettings(new FakeSettings());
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
    registerWorkSignal(new FakeWorkSignal());
    audit = new FakeAuditEmitter();
    registerAuditEmitter(audit);
  });

  afterEach(() => {
    resetWorkItemStore();
    resetOrgDirectory();
    resetChangeRequestGateway();
    resetWorkSignal();
    resetAuditEmitter();
  });

  // A work item a person made, with a draft linked to it by hand, and no line written yet.
  async function linkedDraft(): Promise<{ item: WorkItem; crId: string }> {
    const item = await createWorkItem(input(), person(PERSON), EVERYONE);
    const cr = gateway.seed({ repositoryId: REPO });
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
    return { item, crId: cr.id };
  }

  describe('updateWorkItem and setWorkItemStatus', () => {
    it('writes one line for an approved edit, the System asking and the person approving', async () => {
      const item = await createWorkItem(input(), person(PERSON), EVERYONE);
      const context = approved('edit_work_item');
      const edited = await updateWorkItem(
        item.id,
        input({ title: 'Reopen it' }),
        item.updatedAt,
        EVERYONE,
        context,
      );
      expect(audit.events).toEqual([lineOf(context, { kind: 'work_item', id: item.id })]);
      // The creator stays the person who made it.
      expect(edited.createdBy).toEqual(item.createdBy);
    });

    it('writes one line for a status set alone, with no approver', async () => {
      const item = await createWorkItem(input(), person(PERSON), EVERYONE);
      const context = alone('mark_done');
      const done = await setWorkItemStatus(
        CUSTOMER,
        item.id,
        { status: 'done', cancelReason: null, duplicateOfId: null },
        item.updatedAt,
        EVERYONE,
        context,
      );
      expect(audit.events).toEqual([lineOf(context, { kind: 'work_item', id: item.id })]);
      const [line] = audit.ofType('agent.action_taken');
      expect(line?.payload.agent).toMatchObject({
        decision: 'alone',
        requestedBy: 'system:rogo-ops',
        approvedBy: null,
        requestId: null,
      });
      expect(done.createdBy).toEqual(item.createdBy);
    });

    it('writes nothing for a person’s edit or status change', async () => {
      const item = await createWorkItem(input(), person(PERSON), EVERYONE);
      const edited = await updateWorkItem(
        item.id,
        input({ title: 'Reopen it' }),
        item.updatedAt,
        EVERYONE,
      );
      await setWorkItemStatus(
        CUSTOMER,
        item.id,
        { status: 'in_progress', cancelReason: null, duplicateOfId: null },
        edited.updatedAt,
        EVERYONE,
      );
      expect(audit.events).toEqual([]);
    });

    it('writes nothing for an act whose write was refused', async () => {
      const item = await createWorkItem(input(), person(PERSON), EVERYONE);
      const stale = new Date(item.updatedAt.getTime() - 1000);
      await expect(
        updateWorkItem(
          item.id,
          input({ title: 'Late' }),
          stale,
          EVERYONE,
          approved('edit_work_item'),
        ),
      ).rejects.toThrow();
      await expect(
        setWorkItemStatus(
          CUSTOMER,
          item.id,
          { status: 'canceled', cancelReason: null, duplicateOfId: null },
          item.updatedAt,
          EVERYONE,
          approved('set_status'),
        ),
      ).rejects.toThrow();
      expect(audit.events).toEqual([]);
    });
  });

  describe('convertToEpic', () => {
    it('writes one line with a context, none without', async () => {
      const first = await createWorkItem(input(), person(PERSON), EVERYONE);
      const context = approved('convert_to_epic');
      const epic = await convertToEpic(CUSTOMER, first.id, [], first.updatedAt, EVERYONE, context);
      expect(epic.kind).toBe('epic');
      expect(audit.events).toEqual([lineOf(context, { kind: 'work_item', id: first.id })]);

      audit.clear();
      const second = await createWorkItem(input(), person(PERSON), EVERYONE);
      await convertToEpic(CUSTOMER, second.id, [], second.updatedAt, EVERYONE);
      expect(audit.events).toEqual([]);
    });
  });

  describe('linkByHand and unlinkByHand', () => {
    it('writes one line per act, naming the change request', async () => {
      const item = await createWorkItem(input(), person(PERSON), EVERYONE);
      const cr = gateway.seed({ repositoryId: REPO });
      const link = approved('link_change_request');
      await linkByHand(
        CUSTOMER,
        item.id,
        { changeRequestId: cr.id, covers: [], expectedUpdatedAt: item.updatedAt },
        EVERYONE,
        link,
      );
      expect(audit.events).toEqual([lineOf(link, { kind: 'work_item', id: item.id }, cr.id)]);

      audit.clear();
      const unlink = approved('unlink_change_request');
      await unlinkByHand(CUSTOMER, item.id, cr.id, EVERYONE, unlink);
      expect(audit.events).toEqual([lineOf(unlink, { kind: 'work_item', id: item.id }, cr.id)]);
    });

    it('writes nothing for a person’s link and unlink', async () => {
      const { item, crId } = await linkedDraft();
      await unlinkByHand(CUSTOMER, item.id, crId, EVERYONE);
      expect(audit.events).toEqual([]);
    });
  });

  describe('the order put and remove', () => {
    it('writes one line per act on a change request’s order, naming the later one', async () => {
      const later = await linkedDraft();
      const earlier = await linkedDraft();
      const put = approved('order_after');
      const row = await putChangeRequestOrder(
        CUSTOMER,
        later.crId,
        earlier.crId,
        'After the schema change.',
        OPS,
        EVERYONE,
        put,
      );
      // The row is the System's, as the act's `by` says; the line carries who approved it.
      expect(row.createdBy).toBe('system:rogo-ops');
      expect(audit.events).toEqual([
        lineOf(put, { kind: 'work_item', id: later.item.id }, later.crId),
      ]);

      audit.clear();
      const remove = approved('remove_order');
      await removeChangeRequestOrder(CUSTOMER, later.crId, earlier.crId, EVERYONE, remove);
      expect(audit.events).toEqual([
        lineOf(remove, { kind: 'work_item', id: later.item.id }, later.crId),
      ]);
    });

    it('writes one line per act on a work item’s order', async () => {
      const later = await createWorkItem(input(), person(PERSON), EVERYONE);
      const earlier = await createWorkItem(input(), person(PERSON), EVERYONE);
      const put = approved('order_after');
      await putWorkItemOrder(CUSTOMER, later.id, earlier.id, null, OPS, EVERYONE, put);
      expect(audit.events).toEqual([lineOf(put, { kind: 'work_item', id: later.id })]);

      audit.clear();
      const remove = approved('remove_order');
      await removeWorkItemOrder(CUSTOMER, later.id, earlier.id, EVERYONE, remove);
      expect(audit.events).toEqual([lineOf(remove, { kind: 'work_item', id: later.id })]);
    });

    it('writes nothing for a person’s order', async () => {
      const later = await linkedDraft();
      const earlier = await linkedDraft();
      await putChangeRequestOrder(
        CUSTOMER,
        later.crId,
        earlier.crId,
        null,
        person(PERSON),
        EVERYONE,
      );
      await removeChangeRequestOrder(CUSTOMER, later.crId, earlier.crId, EVERYONE);
      await putWorkItemOrder(
        CUSTOMER,
        later.item.id,
        earlier.item.id,
        null,
        person(PERSON),
        EVERYONE,
      );
      await removeWorkItemOrder(CUSTOMER, later.item.id, earlier.item.id, EVERYONE);
      expect(audit.events).toEqual([]);
    });
  });

  describe('startLinked', () => {
    it('writes one line for an approved start of a linked draft, on its work item', async () => {
      const { item, crId } = await linkedDraft();
      const context = approved('start_anyway');
      await startLinked(crId, { by: OPS, anyway: true, audit: context }, EVERYONE);
      expect(gateway.started).toEqual([crId]);
      expect(audit.events).toEqual([lineOf(context, { kind: 'work_item', id: item.id }, crId)]);
      // The start is told nothing of the context: who started it is `by`.
      expect(gateway.starts.get(crId)).not.toHaveProperty('audit');
    });

    it('writes one line for a start of a draft with no work item, on the change request', async () => {
      const cr = gateway.seed({ repositoryId: REPO });
      const context = approved('start_anyway');
      await new WorkItemChangeRequestsService().startLinked(
        cr.id,
        { by: OPS, audit: context },
        EVERYONE,
      );
      expect(audit.events).toEqual([lineOf(context, { kind: 'change_request', id: cr.id }, cr.id)]);
    });

    it('writes nothing for a person’s start, or for a start that was refused', async () => {
      const { crId } = await linkedDraft();
      await startLinked(crId, { by: person(PERSON) }, EVERYONE);
      expect(audit.events).toEqual([]);
      // Started already: the CR side refuses the second.
      await expect(
        startLinked(crId, { by: OPS, anyway: true, audit: approved('start_anyway') }, EVERYONE),
      ).rejects.toThrow();
      expect(audit.events).toEqual([]);
    });
  });
});
