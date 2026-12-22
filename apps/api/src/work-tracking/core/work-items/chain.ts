// What readiness and a start read of the chain, for a set of change requests
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 7a), in a fixed number of reads
// whatever the count: their work items, those work items' links, what the CRs come after, what
// the work items come after, those work items, and one read of the CR workflow's summaries.

import {
  type ChangeRequestSummary,
  getChangeRequestGateway,
} from '../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { LinkedWorkItem } from '../ports/WorkItemChangeRequests.port.js';

import { getWorkItemStore } from './ports/WorkItemStore.port.js';
import type { ChainFacts } from './readiness.js';
import type { WorkItemListSource } from './types.js';

async function summariesOf(
  ids: readonly string[],
  viewer: Viewer,
): Promise<ChangeRequestSummary[]> {
  const unique = [...new Set(ids)];
  return unique.length === 0 ? [] : getChangeRequestGateway().summaries(unique, viewer);
}

function grouped<T>(rows: readonly T[], keyOf: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    out.set(key, [...(out.get(key) ?? []), row]);
  }
  return out;
}

// `alsoSummaries`: CRs whose summaries the caller needs too, read in the same one read (the pane
// reads its own CRs' with what they come after).
export async function chainFacts(
  changeRequestIds: readonly string[],
  viewer: Viewer,
  alsoSummaries: readonly string[] = [],
): Promise<ChainFacts> {
  const ids = [...new Set(changeRequestIds)];
  const store = getWorkItemStore();
  const owners =
    ids.length === 0
      ? new Map<string, LinkedWorkItem>()
      : await store.workItemsOfChangeRequests(ids, viewer);
  const ownerIds = [...new Set([...owners.values()].map((owner) => owner.id))];
  const links = await store.linksOf(ownerIds, viewer);
  const comesAfter = await store.changeRequestOrder({ later: ids });
  const workItemAfter = await store.workItemOrder({ later: ownerIds }, viewer);

  // The work items theirs come after, read per customer (an order never crosses one).
  const customerOf = new Map([...owners.values()].map((owner) => [owner.id, owner.customerId]));
  const wanted = grouped(workItemAfter, (row) => customerOf.get(row.workItemId) ?? '');
  const predecessorItems = new Map<string, WorkItemListSource>();
  for (const [customerId, rows] of wanted) {
    if (customerId === '') continue;
    const items = await store.listSources(customerId, viewer, [
      ...new Set(rows.map((row) => row.afterWorkItemId)),
    ]);
    for (const item of items) predecessorItems.set(item.id, item);
  }

  const summaries = await summariesOf(
    [
      ...alsoSummaries,
      ...comesAfter.map((row) => row.afterId),
      ...[...predecessorItems.values()].flatMap((item) => item.changeRequestIds),
    ],
    viewer,
  );
  const visible = new Map(summaries.map((summary) => [summary.id, summary]));
  const readableLinks = viewer.restrictedTo()
    ? links.map((link) => ({ ...link, after: link.after.filter((id) => visible.has(id)) }))
    : links;
  return {
    links: new Map(readableLinks.map((link) => [link.changeRequestId, link])),
    comesAfter: grouped(comesAfter, (row) => row.changeRequestId),
    workItemAfter: grouped(workItemAfter, (row) => row.workItemId),
    predecessorItems,
    summaries: visible,
  };
}
