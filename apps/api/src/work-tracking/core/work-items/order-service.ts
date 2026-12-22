// A person's chain: what a change request or a work item comes after, with a note to the later
// one (_plans/initiatives-and-epics/detailed-design-stage4.md, 7a), and the view the pane reads.
//
// The service checks what the store cannot see: that both ends are the customer's (a change
// request's customer is its repository's, `OrgDirectory`), that the later change request is a
// draft (`status = 'draft'`, `started_by` null: once started its order is history), that it has
// a work item (the chain is work items'), and that no Initiative takes part. The store then
// refuses a cycle over the customer's graph, under the customer's lock.

import {
  type ChangeRequestSummary,
  getChangeRequestGateway,
} from '../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ActionAuditContext } from '../../../shared/core/domain/action-audit.js';
import { actorId, type RecordedActor } from '../../../shared/core/domain/actor.js';
import type { LinkedWorkItem } from '../ports/WorkItemChangeRequests.port.js';
import type { WorkItemOrders } from '../ports/WorkItemOrders.port.js';
import type { Readiness } from '../ports/WorkItemsInFlight.port.js';
import { auditAgentAct } from './agent-act.js';
import { chainFacts } from './chain.js';
import { ChainRefusedError, ChangeRequestNotFoundError, WorkItemNotFoundError } from './errors.js';
import { displayNumber } from './kinds.js';
import {
  checkTakesOrder,
  type StoredChangeRequestOrder,
  type StoredWorkItemOrder,
} from './order.js';
import { getWorkItemStore } from './ports/WorkItemStore.port.js';
import { readinessOf } from './readiness.js';
import { signalWorkItem } from './signal.js';
import type { WorkItemRefRow } from './types.js';

function outsideCustomer(what: string): ChainRefusedError {
  return new ChainRefusedError('OUTSIDE_CUSTOMER', `${what} belongs to another customer.`);
}

// The later one and the earlier one, each checked to be the customer's; the later a draft with
// a work item of the customer's.
async function checkedPair(
  customerId: string,
  changeRequestId: string,
  afterId: string,
  viewer: Viewer,
): Promise<{ later: ChangeRequestSummary; owner: LinkedWorkItem }> {
  const summaries = await getChangeRequestGateway().summaries([changeRequestId, afterId], viewer);
  const later = summaries.find((s) => s.id === changeRequestId);
  const earlier = summaries.find((s) => s.id === afterId);
  if (later === undefined) throw new ChangeRequestNotFoundError(changeRequestId);
  if (earlier === undefined) throw new ChangeRequestNotFoundError(afterId);
  const org = getOrgDirectory();
  for (const cr of [later, earlier]) {
    if ((await org.customerOfRepository(cr.repositoryId)) !== customerId) {
      throw outsideCustomer(cr.displayNumber);
    }
  }
  if (later.status !== 'draft' || later.startedBy !== null) {
    throw new ChainRefusedError(
      'NOT_A_DRAFT',
      `${later.displayNumber} has started: what it comes after is history.`,
    );
  }
  const owners = await getWorkItemStore().workItemsOfChangeRequests([changeRequestId], viewer);
  const owner = owners.get(changeRequestId);
  if (owner === undefined) {
    throw new ChainRefusedError(
      'NOT_LINKED',
      `${later.displayNumber} has no work item: link it to one first.`,
    );
  }
  if (owner.customerId !== customerId) throw outsideCustomer(later.displayNumber);
  return { later, owner };
}

export async function putChangeRequestOrder(
  customerId: string,
  changeRequestId: string,
  afterId: string,
  note: string | null,
  by: RecordedActor,
  viewer: Viewer,
  audit?: ActionAuditContext,
): Promise<StoredChangeRequestOrder> {
  const { owner } = await checkedPair(customerId, changeRequestId, afterId, viewer);
  const row = await getWorkItemStore().putChangeRequestOrder(customerId, {
    changeRequestId,
    afterId,
    note,
    source: 'manual',
    by: actorId(by),
  });
  auditAgentAct(audit, { kind: 'work_item', id: owner.id, changeRequestId });
  await signalWorkItem(customerId, owner.id);
  return row;
}

export async function removeChangeRequestOrder(
  customerId: string,
  changeRequestId: string,
  afterId: string,
  viewer: Viewer,
  audit?: ActionAuditContext,
): Promise<void> {
  const { owner } = await checkedPair(customerId, changeRequestId, afterId, viewer);
  await getWorkItemStore().removeChangeRequestOrder(customerId, changeRequestId, afterId);
  auditAgentAct(audit, { kind: 'work_item', id: owner.id, changeRequestId });
  await signalWorkItem(customerId, owner.id);
}

async function checkedWorkItems(
  customerId: string,
  workItemId: string,
  afterWorkItemId: string,
  viewer: Viewer,
): Promise<void> {
  const store = getWorkItemStore();
  for (const id of [workItemId, afterWorkItemId]) {
    const item = await store.findById(customerId, id, viewer);
    if (item === null) throw new WorkItemNotFoundError(id);
    checkTakesOrder(item.kind);
  }
}

export async function putWorkItemOrder(
  customerId: string,
  workItemId: string,
  afterWorkItemId: string,
  note: string | null,
  by: RecordedActor,
  viewer: Viewer,
  audit?: ActionAuditContext,
): Promise<StoredWorkItemOrder> {
  await checkedWorkItems(customerId, workItemId, afterWorkItemId, viewer);
  const row = await getWorkItemStore().putWorkItemOrder(customerId, {
    workItemId,
    afterWorkItemId,
    note,
    by: actorId(by),
  });
  auditAgentAct(audit, { kind: 'work_item', id: workItemId });
  await signalWorkItem(customerId, workItemId);
  return row;
}

// The published `WorkItemOrders` (_plans/plans-in-rogo-work-units.md, 5.3): this service's rules.
export class WorkItemOrdersService implements WorkItemOrders {
  remove(customerId: string, later: string, earlier: string, viewer: Viewer) {
    return removeWorkItemOrder(customerId, later, earlier, viewer).catch((error: unknown) => {
      if (!(error instanceof ChainRefusedError && error.refusal === 'NO_SUCH_ORDER')) throw error;
    });
  }
  async put(
    customerId: string,
    later: string,
    earlier: string,
    note: string | null,
    by: RecordedActor,
    viewer: Viewer,
  ): Promise<void> {
    await putWorkItemOrder(customerId, later, earlier, note, by, viewer);
  }
}

export async function removeWorkItemOrder(
  customerId: string,
  workItemId: string,
  afterWorkItemId: string,
  viewer: Viewer,
  audit?: ActionAuditContext,
): Promise<void> {
  const store = getWorkItemStore();
  if ((await store.findById(customerId, workItemId, viewer)) === null) {
    throw new WorkItemNotFoundError(workItemId);
  }
  await store.removeWorkItemOrder(customerId, workItemId, afterWorkItemId);
  auditAgentAct(audit, { kind: 'work_item', id: workItemId });
  await signalWorkItem(customerId, workItemId);
}

// ── the view ────────────────────────────────────────────────────────────────

export interface ChangeRequestOrderEntryView {
  row: StoredChangeRequestOrder;
  // The other end.
  changeRequest: ChangeRequestSummary;
  workItem: LinkedWorkItem | null;
}

export interface WorkItemOrderEntryView {
  row: StoredWorkItemOrder;
  workItem: WorkItemRefRow;
}

export interface WorkItemOrderView {
  changeRequests: {
    changeRequestId: string;
    comesAfter: ChangeRequestOrderEntryView[];
    comesBefore: ChangeRequestOrderEntryView[];
    readiness: Readiness;
  }[];
  comesAfter: WorkItemOrderEntryView[];
  comesBefore: WorkItemOrderEntryView[];
}

// What the work item's change requests come after and what comes after them, in and outside
// the work item; what the work item comes after and what comes after it. An end that no longer
// exists is left out.
export async function orderOf(
  customerId: string,
  workItemId: string,
  viewer: Viewer,
): Promise<WorkItemOrderView> {
  const store = getWorkItemStore();
  const item = await store.findById(customerId, workItemId, viewer);
  if (item === null) throw new WorkItemNotFoundError(workItemId);
  const links = await store.linksOf([workItemId], viewer);
  const ids = links.map((link) => link.changeRequestId);
  const after = await store.changeRequestOrder({ later: ids });
  const before = await store.changeRequestOrder({ earlier: ids });
  const others = [
    ...new Set([...after.map((r) => r.afterId), ...before.map((r) => r.changeRequestId)]),
  ];
  const summaries = new Map(
    (others.length === 0 ? [] : await getChangeRequestGateway().summaries(others, viewer)).map(
      (s) => [s.id, s],
    ),
  );
  const owners = await store.workItemsOfChangeRequests(others, viewer);
  const entry = (row: StoredChangeRequestOrder, other: string): ChangeRequestOrderEntryView[] => {
    const changeRequest = summaries.get(other);
    return changeRequest === undefined
      ? []
      : [{ row, changeRequest, workItem: owners.get(other) ?? null }];
  };
  const facts = await chainFacts(ids, viewer);

  const wiAfter = await store.workItemOrder({ later: [workItemId] }, viewer);
  const wiBefore = await store.workItemOrder({ earlier: [workItemId] }, viewer);
  const refIds = [
    ...new Set([...wiAfter.map((r) => r.afterWorkItemId), ...wiBefore.map((r) => r.workItemId)]),
  ];
  const refs = new Map(
    (refIds.length === 0 ? [] : await store.listSources(customerId, viewer, refIds)).map(
      (source) => [
        source.id,
        {
          id: source.id,
          kind: source.kind,
          number: source.number,
          title: source.title,
          status: source.status,
        },
      ],
    ),
  );
  const wiEntry = (row: StoredWorkItemOrder, other: string): WorkItemOrderEntryView[] => {
    const ref = refs.get(other);
    return ref === undefined ? [] : [{ row, workItem: ref }];
  };

  return {
    changeRequests: links.map((link) => ({
      changeRequestId: link.changeRequestId,
      comesAfter: after
        .filter((r) => r.changeRequestId === link.changeRequestId)
        .flatMap((r) => entry(r, r.afterId)),
      comesBefore: before
        .filter((r) => r.afterId === link.changeRequestId)
        .flatMap((r) => entry(r, r.changeRequestId)),
      readiness: readinessOf(link.changeRequestId, link.createdAt, facts),
    })),
    comesAfter: wiAfter.flatMap((r) => wiEntry(r, r.afterWorkItemId)),
    comesBefore: wiBefore.flatMap((r) => wiEntry(r, r.workItemId)),
  };
}

// ── what the list nests (stage 4, 7a) ───────────────────────────────────────

// A work item another one comes after, as the list shows it: nested under the later one, whose
// Start intake the screen holds until this one is intaken — it has a change request that is not
// cancelled, or it is closed (Done or Canceled). The screen's rule only; the api takes an intake
// in any order, and the CR's own readiness still holds it before implementation.
export interface ComesAfterRef {
  id: string;
  displayNumber: string;
  intaken: boolean;
}

// What each of these work items comes after, keyed by the later one's id; one that comes after
// nothing is left out. An earlier one that no longer exists is left out.
export async function comesAfterOf(
  customerId: string,
  workItemIds: readonly string[],
  viewer: Viewer,
): Promise<Map<string, ComesAfterRef[]>> {
  const out = new Map<string, ComesAfterRef[]>();
  if (workItemIds.length === 0) return out;
  const store = getWorkItemStore();
  const rows = await store.workItemOrder({ later: workItemIds }, viewer);
  if (rows.length === 0) return out;
  const earlierIds = [...new Set(rows.map((row) => row.afterWorkItemId))];
  const earlier = await store.listSources(customerId, viewer, earlierIds);
  const sources = new Map(earlier.map((source) => [source.id, source]));
  const crIds = [...new Set([...sources.values()].flatMap((source) => source.changeRequestIds))];
  const summaries =
    crIds.length === 0 ? [] : await getChangeRequestGateway().summaries(crIds, viewer);
  const cancelled = new Set(
    summaries.filter((summary) => summary.status === 'cancelled').map((summary) => summary.id),
  );
  for (const row of rows) {
    const source = sources.get(row.afterWorkItemId);
    if (source === undefined) continue;
    const intaken =
      source.status === 'done' ||
      source.status === 'canceled' ||
      source.changeRequestIds.some((id) => !cancelled.has(id));
    out.set(row.workItemId, [
      ...(out.get(row.workItemId) ?? []),
      { id: source.id, displayNumber: displayNumber(source.kind, source.number), intaken },
    ]);
  }
  return out;
}
