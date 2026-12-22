// The store reads the work tracking agent interface's read tools make beside the facts
// (_plans/work-tracking-agent-interface.md, 2.4), kept in core so the tools reach no store
// (`work-agent-interface-calls-services-only`). Each is what a route of the work items line reads
// (the list, the by-number read, the aid's draft) or names the ends a fact only carries by id —
// the change requests a change request comes after, their work items, and the work items it
// waits on or was ended by — in a fixed number of reads whatever the count.
//
// Nothing here decides anything: readiness, ready to close and the uncovered lines are the facts'
// (`facts.ts`, `rule.readiness-decided-once`).

import type { AidDraft, WorkItemKind, WorkItemStatus } from '@rogo/api-schemas';

import {
  type ChangeRequestSummary,
  getChangeRequestGateway,
} from '../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { LinkedWorkItem } from '../ports/WorkItemChangeRequests.port.js';
import { WorkItemNotFoundError } from '../work-items/errors.js';
import { parseWorkItemNumber } from '../work-items/kinds.js';
import { getWorkItemStore } from '../work-items/ports/WorkItemStore.port.js';
import type { WorkItemListSource } from '../work-items/types.js';
import { type WorkItemFacts, workFactsOf } from './facts.js';

// A customer Rogo does not know; the tools answer it NOT_FOUND.
export class UnknownCustomerError extends Error {
  constructor(readonly customerId: string) {
    super(`No customer ${customerId}`);
    this.name = 'UnknownCustomerError';
  }
}

// The customer's client, or `UnknownCustomerError`: every tool names a customer, and one Rogo does
// not know is refused rather than answered empty.
export async function clientOfCustomer(customerId: string): Promise<string> {
  const customer = await getOrgDirectory().customer(customerId);
  if (customer === null) throw new UnknownCustomerError(customerId);
  return customer.clientId;
}

// ── the list ────────────────────────────────────────────────────────────────

export interface WorkListQuery {
  kinds?: readonly WorkItemKind[];
  statuses?: readonly WorkItemStatus[];
  // A number (`B-17`, `#17`, `17`) or words of a title, as the Work items page's search.
  text?: string;
  limit: number;
}

export interface WorkListRead {
  // The matching work items' facts, in the list's order (an Initiative shown only for its
  // matching Epics is left out: it does not match itself).
  items: WorkItemFacts[];
  // How many matched before `limit`.
  total: number;
}

// The list as `GET /api/work-items` reads it, then the facts of the rows it answered: their change
// requests, counted by status as the list's view counts them (from the CR workflow's summaries),
// and what each needs next.
export async function listRead(
  customerId: string,
  query: WorkListQuery,
  viewer: Viewer,
): Promise<WorkListRead> {
  const page = await getWorkItemStore().list(
    {
      customerId,
      ...(query.kinds !== undefined && { kinds: query.kinds }),
      ...(query.statuses !== undefined && { statuses: query.statuses }),
      ...(query.text !== undefined && { q: query.text }),
      limit: query.limit,
    },
    viewer,
  );
  const rows = page.rows.filter((row) => !row.context);
  const read = await workFactsOf(
    customerId,
    viewer,
    rows.map((row) => row.id),
  );
  const facts = new Map(read.map((f) => [f.id, f]));
  return {
    items: rows.flatMap((row) => {
      const found = facts.get(row.id);
      return found === undefined ? [] : [found];
    }),
    total: page.total,
  };
}

// ── one work item ───────────────────────────────────────────────────────────

// A work item's id from the number a person reads (`E-3`, `#3`, `3`), as
// `GET /api/work-items/by-number/:number` finds it: the list's search, the row with that number.
// `WorkItemNotFoundError` when the customer has none.
export async function idOfNumber(
  customerId: string,
  number: number | string,
  viewer: Viewer,
): Promise<string> {
  const parsed = typeof number === 'number' ? number : parseWorkItemNumber(number);
  const label = String(number);
  if (parsed === null) throw new WorkItemNotFoundError(label);
  const page = await getWorkItemStore().list({ customerId, q: String(parsed) }, viewer);
  const row = page.rows.find((r) => !r.context && r.number === parsed);
  if (row === undefined) throw new WorkItemNotFoundError(label);
  return row.id;
}

// The work item by id or by number, as the tools name it.
export async function idOf(
  customerId: string,
  named: { id?: string | undefined; number?: number | string | undefined },
  viewer: Viewer,
): Promise<string> {
  if (named.id !== undefined) return named.id;
  if (named.number !== undefined) return idOfNumber(customerId, named.number, viewer);
  throw new WorkItemNotFoundError('(none named)');
}

// The draft the work item form's "Already in the list?" aid asks about, from the stored work
// item: its text, projects and areas, and the customer's client.
export async function aidDraftOf(
  customerId: string,
  workItemId: string,
  viewer: Viewer,
): Promise<AidDraft> {
  const clientId = await clientOfCustomer(customerId);
  const item = await getWorkItemStore().findById(customerId, workItemId, viewer);
  if (item === null) throw new WorkItemNotFoundError(workItemId);
  return {
    clientId,
    customerId,
    id: item.id,
    kind: item.kind,
    title: item.title,
    description: item.description,
    projectIds: [...item.projectIds],
    functionalAreas: item.functionalAreas.map((area) => ({ ...area })),
  };
}

// An Epic's Initiative's id; null for every other kind and for an Epic under none.
export async function initiativeIdOf(
  customerId: string,
  workItemId: string,
  viewer: Viewer,
): Promise<string | null> {
  const item = await getWorkItemStore().findById(customerId, workItemId, viewer);
  if (item === null) throw new WorkItemNotFoundError(workItemId);
  return item.kind === 'epic' ? item.initiativeId : null;
}

// ── the names ───────────────────────────────────────────────────────────────

export interface Names {
  // The change requests asked, by id; one that no longer exists is not here.
  changeRequests: ReadonlyMap<string, ChangeRequestSummary>;
  // The work item of each change request asked that has one, by CR id.
  workItemOfChangeRequest: ReadonlyMap<string, LinkedWorkItem>;
  // The work items asked, by id; another customer's or one that no longer exists is not here.
  workItems: ReadonlyMap<string, WorkItemListSource>;
}

// The ends the facts carry by id, named: three reads whatever the count — the CR workflow's
// summaries, the work items of those change requests, and the customer's work items asked.
export async function namesOf(
  customerId: string,
  changeRequestIds: readonly string[],
  workItemIds: readonly string[],
  viewer: Viewer,
): Promise<Names> {
  const crIds = [...new Set(changeRequestIds)];
  const itemIds = [...new Set(workItemIds)];
  const store = getWorkItemStore();
  const summaries =
    crIds.length === 0 ? [] : await getChangeRequestGateway().summaries(crIds, viewer);
  const owners =
    crIds.length === 0
      ? new Map<string, LinkedWorkItem>()
      : await store.workItemsOfChangeRequests(crIds, viewer);
  const items = itemIds.length === 0 ? [] : await store.listSources(customerId, viewer, itemIds);
  return {
    changeRequests: new Map(summaries.map((summary) => [summary.id, summary])),
    workItemOfChangeRequest: owners,
    workItems: new Map(items.map((item) => [item.id, item])),
  };
}
