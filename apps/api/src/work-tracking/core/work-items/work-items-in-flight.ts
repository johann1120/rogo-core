import { getChangeRequestGateway } from '../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import { isReadyToClose } from './work-item-change-requests.js';
// What the Dashboard reads of the work items feature
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6b): the published
// port `WorkItemsInFlight` over the feature's own store.
//
// - `headers`: the work items the Dashboard groups by, an Epic's plan in
//   brief from its latest version
// - `links`: each change request's work item, its place, what it comes after
//   (in any work item, stage 4, 7a) and whether its turn has come (`readiness.ts`)
// - `openTargets`: every open work item and the areas it targets (chunk 5);
//   with `doneSince`, those marked Done since then. Nothing records when a
//   work item was marked Done, so Done since is Done and changed since: a
//   later edit keeps it in the period.
// - `changeRequestsOf`: a work item's change requests; an Initiative's are
//   its Epics' (R26)

import type { InFlightWorkItemHeader, WorkItemStatus } from '@rogo/api-schemas';
import { z } from 'zod';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type {
  ChangeRequestLinkInFlight,
  OpenTargets,
  WorkItemsInFlight,
} from '../ports/WorkItemsInFlight.port.js';
import { chainFacts } from './chain.js';
import { displayNumber, kindRules } from './kinds.js';
import type { StoredPlan } from './links.js';
import { getWorkItemStore } from './ports/WorkItemStore.port.js';
import { predecessorsOf, readinessOf, workItemsWaitedOn } from './readiness.js';
import type { WorkItemListSource } from './types.js';

const OPEN: ReadonlySet<WorkItemStatus> = new Set(['todo', 'in_progress']);

// A rework's `affected` lines in a stored plan (stage 4, 9b); a plan with none, or with any other
// shape, names nobody.
const affectedSchema = z.array(z.object({ changeRequestId: z.string(), what: z.string() }));

// The versions of its Epic's plan after the one it started under that name it in `affected`. One
// started before plan versions were recorded counts from none: only a rework writes `affected`.
// Exported for the agent interface's facts (_plans/work-tracking-agent-interface.md, 2.3).
export function movedFor(
  changeRequestId: string,
  workItemId: string,
  planVersion: number | null,
  plans: readonly StoredPlan[],
): { version: number; what: string }[] {
  const since = planVersion ?? 0;
  return plans.flatMap((plan) => {
    if (plan.workItemId !== workItemId || plan.version <= since) return [];
    const affected = affectedSchema.safeParse((plan.plan as { affected?: unknown }).affected);
    if (!affected.success) return [];
    return affected.data
      .filter((line) => line.changeRequestId === changeRequestId)
      .map((line) => ({ version: plan.version, what: line.what }));
  });
}

// Waves, and the change requests they place, counted once each.
function planInBrief(plan: StoredPlan): { waves: number; changeRequests: number } {
  const placed = new Set(plan.plan.waves.flatMap((wave) => wave.changeRequests));
  return { waves: plan.plan.waves.length, changeRequests: placed.size };
}

function headerOf(item: WorkItemListSource, plan: StoredPlan | undefined): InFlightWorkItemHeader {
  return {
    id: item.id,
    displayNumber: displayNumber(item.kind, item.number),
    kind: item.kind,
    title: item.title,
    status: item.status,
    severity: item.severity,
    projectIds: [...item.projectIds],
    targets: item.functionalAreas.map((area) => ({ ...area })),
    plan: plan === undefined ? null : planInBrief(plan),
  };
}

export class WorkItemsInFlightService implements WorkItemsInFlight {
  async readyToClose(customerId: string, viewer: Viewer): Promise<InFlightWorkItemHeader[]> {
    const sources = await getWorkItemStore().listSources(customerId, viewer);
    const items = sources.filter((item) => OPEN.has(item.status));
    const ids = [...new Set(items.flatMap((item) => item.changeRequestIds))];
    const summaries = await getChangeRequestGateway().summaries(ids, viewer);
    const ready = items.filter((item) =>
      isReadyToClose(
        item,
        summaries.filter((summary) => item.changeRequestIds.includes(summary.id)),
      ),
    );
    return this.headers(
      customerId,
      ready.map((item) => item.id),
      viewer,
    );
  }

  // In the order asked; an unknown id, or another customer's, is left out.
  async headers(
    customerId: string,
    workItemIds: string[],
    viewer: Viewer,
  ): Promise<InFlightWorkItemHeader[]> {
    const unique = [...new Set(workItemIds)];
    if (unique.length === 0) return [];
    const store = getWorkItemStore();
    const sources = await store.listSources(customerId, viewer, unique);
    const items = new Map(sources.map((item) => [item.id, item]));
    const planned = [...items.values()].filter(
      (item) => kindRules(item.kind).changeRequests === 'many',
    );
    const plans = await store.latestPlans(planned.map((item) => item.id));
    return unique.flatMap((id) => {
      const item = items.get(id);
      return item === undefined ? [] : [headerOf(item, plans.get(id))];
    });
  }

  // The chain's fixed set of reads whatever the count (`chain.ts`), and the plans of their Epics.
  async links(
    changeRequestIds: string[],
    viewer: Viewer,
  ): Promise<Map<string, ChangeRequestLinkInFlight>> {
    const unique = [...new Set(changeRequestIds)];
    if (unique.length === 0) return new Map();
    const facts = await chainFacts(unique, viewer);
    const plans = await getWorkItemStore().plansOf([
      ...new Set(unique.flatMap((id) => facts.links.get(id)?.workItemId ?? [])),
    ]);
    return new Map(
      unique.flatMap((id) => {
        const link = facts.links.get(id);
        if (link === undefined) return [];
        const readiness = readinessOf(id, link.createdAt, facts);
        return [
          [
            id,
            {
              workItemId: link.workItemId,
              position: link.position,
              after: [...link.after],
              readiness,
              predecessors: predecessorsOf(id, facts).flatMap((p) =>
                p.kind === 'change_request' ? [p.summary.id] : [],
              ),
              waitsOnWorkItems: workItemsWaitedOn(readiness),
              planVersion: link.planVersion,
              planMoved: movedFor(id, link.workItemId, link.planVersion, plans),
            },
          ],
        ];
      }),
    );
  }

  // By number.
  async openTargets(customerId: string, viewer: Viewer, doneSince?: Date): Promise<OpenTargets[]> {
    const store = getWorkItemStore();
    const items = await store.listSources(customerId, viewer);
    const order = await store.workItemOrder({ later: items.map((item) => item.id) }, viewer);
    return items
      .filter(
        (item) =>
          OPEN.has(item.status) ||
          (doneSince !== undefined &&
            item.status === 'done' &&
            item.updatedAt.getTime() >= doneSince.getTime()),
      )
      .toSorted((a, b) => a.number - b.number)
      .map((item) => ({
        workItemId: item.id,
        displayNumber: displayNumber(item.kind, item.number),
        kind: item.kind,
        title: item.title,
        status: item.status,
        targets: item.functionalAreas.map((area) => ({ ...area })),
        after: order.filter((row) => row.workItemId === item.id).map((row) => row.afterWorkItemId),
      }));
  }

  // Null for a work item the customer does not have.
  async changeRequestsOf(
    customerId: string,
    workItemId: string,
    viewer: Viewer,
  ): Promise<string[] | null> {
    const store = getWorkItemStore();
    const [item] = await store.listSources(customerId, viewer, [workItemId]);
    if (item === undefined) return null;
    if (kindRules(item.kind).changeRequests !== 'none') return item.changeRequestIds;
    const epics = await store.epicsOf(customerId, workItemId, viewer);
    const links = await store.linksOf(
      epics.map((epic) => epic.id),
      viewer,
    );
    return links.map((link) => link.changeRequestId);
  }
}
