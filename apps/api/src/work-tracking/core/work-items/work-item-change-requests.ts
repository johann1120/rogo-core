import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { Carried } from '../domain/carried.js';
import { carriedFor } from './carried.js';
// A work item's change requests (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4d): the published port `WorkItemChangeRequests` over the feature's
// own store, and what the routes do with the links — the pane's view, a
// person's link and unlink, the search a link picks from.
//
// The CRs are the CR workflow's. Their summaries come through its published
// port (`ChangeRequestGateway.summaries`), one read per view; a link whose CR
// no longer exists counts for nothing.

import { CR_TERMINAL_STATUSES, type CrStatus } from '@rogo/api-schemas';
import {
  type ChangeRequestSummary,
  getChangeRequestGateway,
} from '../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { ActionAuditContext } from '../../../shared/core/domain/action-audit.js';
import {
  type DoneWhenRef,
  type EpicPlanRecord,
  type LinkChangeRequestInput,
  type LinkedWorkItem,
  type LinkSource,
  type WorkItemChangeRequestLink,
  type WorkItemChangeRequests,
  WorkItemLinkRefusedError,
} from '../ports/WorkItemChangeRequests.port.js';
import type { Readiness } from '../ports/WorkItemsInFlight.port.js';
import { auditAgentAct } from './agent-act.js';
import { chainFacts } from './chain.js';
import { type DoneWhenLine, doneWhenLines } from './done-when.js';
import {
  ChangeRequestNotFoundError,
  HandLinkRefusedError,
  WorkItemNotFoundError,
  WorkItemProblemsError,
} from './errors.js';
import { aKindAtStart, kindRules } from './kinds.js';
import {
  defaultAfter,
  MANUAL_SOURCE,
  type StoredLink,
  type StoredPlan,
  takesNoChangeRequests,
} from './links.js';
import { logWorkItem } from './log.js';
import { getWorkItemStore } from './ports/WorkItemStore.port.js';
import { readinessOf } from './readiness.js';
import { signalWorkItem } from './signal.js';
import { requireReadableChain, type StartLinkedOptions, startLinked } from './start-linked.js';
import type { WorkItem } from './types.js';
import { workItemRepositories } from './work-item-repositories.js';

// A CR that will not deliver anything: its lines read as not covered, and a
// Request, a Bug or Tech debt may take another.
const ENDED_UNDONE: ReadonlySet<CrStatus> = new Set<CrStatus>(['cancelled', 'failed']);

// How many CRs a hand link's search offers.
const SEARCH_LIMIT = 20;

// ── the published port ──────────────────────────────────────────────────────

function linkOf(stored: StoredLink): WorkItemChangeRequestLink {
  return {
    workItemId: stored.workItemId,
    changeRequestId: stored.changeRequestId,
    repositoryId: stored.repositoryId,
    position: stored.position,
    covers: stored.covers.map((line) => ({ ...line })),
    after: [...stored.after],
    source: { ...stored.source },
    createdAt: stored.createdAt.toISOString(),
  };
}

function planOf(stored: StoredPlan): EpicPlanRecord {
  return {
    workItemId: stored.workItemId,
    version: stored.version,
    plan: stored.plan,
    source: { ...stored.source },
    createdAt: stored.createdAt.toISOString(),
  };
}

// The Dashboard is told of a link made or removed through the port (stage 3,
// 6b). The port's writes name no customer, so the CR's work item names it.
async function ownerOf(
  changeRequestId: string,
  viewer: Viewer,
): Promise<LinkedWorkItem | undefined> {
  const owners = await getWorkItemStore().workItemsOfChangeRequests([changeRequestId], viewer);
  return owners.get(changeRequestId);
}

async function signal(owner: LinkedWorkItem | undefined): Promise<void> {
  if (owner !== undefined) await signalWorkItem(owner.customerId, owner.id);
}

export class WorkItemChangeRequestsService implements WorkItemChangeRequests {
  async carried(changeRequestId: string, repositoryId: string, viewer: Viewer): Promise<Carried> {
    return carriedFor(
      changeRequestId,
      repositoryId,
      await chainFacts([changeRequestId], viewer),
      viewer,
    );
  }

  async link(
    workItemId: string,
    input: LinkChangeRequestInput,
    viewer: Viewer,
  ): Promise<WorkItemChangeRequestLink> {
    const link = await getWorkItemStore().link(workItemId, input, viewer);
    logWorkItem(
      workItemId,
      'work_item.linked',
      { source: link.source.feature },
      { changeRequestId: link.changeRequestId },
    );
    await signal(await ownerOf(link.changeRequestId, viewer));
    return linkOf(link);
  }

  async ofWorkItem(workItemId: string, viewer: Viewer): Promise<WorkItemChangeRequestLink[]> {
    const links = await getWorkItemStore().linksOf([workItemId], viewer);
    return links.map((link) => linkOf(link));
  }

  // Signals the Epic (_plans/work-tracking-agent-interface.md, 4.2): a plan rework that moves a
  // started change request is a `work.signal.plan_moved`, which the work signal watch hears on
  // `rogo:work-signals`. The Dashboard re-reads on it as on any work-item signal.
  async recordPlan(
    epicId: string,
    plan: EpicPlanRecord['plan'],
    source: LinkSource,
  ): Promise<EpicPlanRecord> {
    const store = getWorkItemStore();
    const recorded = planOf(await store.recordPlan(epicId, plan, source));
    const owner = await store.ownerOf(epicId);
    if (owner !== null) await signalWorkItem(owner.customerId, epicId);
    return recorded;
  }

  async planOf(epicId: string): Promise<EpicPlanRecord | null> {
    const stored = await getWorkItemStore().latestPlan(epicId);
    return stored === null ? null : planOf(stored);
  }

  // Its work item is read before the link goes.
  async unlink(workItemId: string, changeRequestId: string, viewer: Viewer): Promise<void> {
    const owner = await ownerOf(changeRequestId, viewer);
    await getWorkItemStore().unlink(workItemId, changeRequestId);
    logWorkItem(workItemId, 'work_item.unlinked', {}, { changeRequestId });
    await signal(owner);
  }

  async workItemsOf(
    changeRequestIds: readonly string[],
    viewer: Viewer,
  ): Promise<Map<string, LinkedWorkItem>> {
    const owners = await getWorkItemStore().workItemsOfChangeRequests(changeRequestIds, viewer);
    if (viewer.restrictedTo())
      for (const id of changeRequestIds)
        if (!owners.has(id)) await requireReadableChain(id, viewer);
    return owners;
  }

  startLinked(
    changeRequestId: string,
    options: StartLinkedOptions,
    viewer: Viewer,
  ): Promise<{ workflowId: string; correlationId: string }> {
    return startLinked(changeRequestId, options, viewer);
  }

  async restateLink(
    changeRequestId: string,
    restated: { covers: DoneWhenRef[]; after: string[]; planVersion: number },
    viewer: Viewer,
  ): Promise<void> {
    const owner = await ownerOf(changeRequestId, viewer);
    if (owner === undefined) {
      throw new WorkItemLinkRefusedError('NOT_LINKED', 'The change request has no work item.');
    }
    await getWorkItemStore().restateLink(owner.customerId, changeRequestId, restated);
    await signal(owner);
  }
}

// ── the CRs behind the links ────────────────────────────────────────────────

// The summaries of these CRs in one read; none asked, none read. A CR that no
// longer exists is left out.
export async function summariesOf(
  ids: readonly string[],
  viewer: Viewer,
): Promise<ChangeRequestSummary[]> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return [];
  return getChangeRequestGateway().summaries(unique, viewer);
}

export interface LinkedChangeRequest {
  link: StoredLink;
  summary: ChangeRequestSummary;
}

// A link with whether its turn has come (stage 3, 6b): what the pane reads
// instead of working it out.
export interface LinkedChangeRequestWithReadiness extends LinkedChangeRequest {
  readiness: Readiness;
}

// The links whose CR still exists, with its summary, in the work item's
// order; and the CR ids of those whose CR is gone.
export async function liveChangeRequests(
  links: readonly StoredLink[],
  viewer: Viewer,
): Promise<{
  linked: LinkedChangeRequest[];
  live: ChangeRequestSummary[];
  dangling: string[];
}> {
  const summaries = await summariesOf(
    links.map((link) => link.changeRequestId),
    viewer,
  );
  const byId = new Map(summaries.map((s) => [s.id, s]));
  const linked = links.flatMap((link) => {
    const summary = byId.get(link.changeRequestId);
    return summary === undefined ? [] : [{ link, summary }];
  });
  return {
    linked,
    live: linked.map((entry) => entry.summary),
    dangling: links.map((l) => l.changeRequestId).filter((id) => !byId.has(id)),
  };
}

// ── the pane's view ─────────────────────────────────────────────────────────

export interface ChangeRequestsOfWorkItem {
  workItem: WorkItem;
  changeRequests: LinkedChangeRequestWithReadiness[];
  doneWhen: DoneWhenLine[];
  uncovered: DoneWhenLine[];
  plan: StoredPlan | null;
  readyToClose: boolean;
}

// The lines no CR that may still deliver covers, matched by the text each CR
// was linked with. Empty while it has no CR. Exported for the agent interface's facts
// (_plans/work-tracking-agent-interface.md, 2.3).
export function uncoveredLines(
  lines: DoneWhenLine[],
  linked: readonly LinkedChangeRequest[],
): DoneWhenLine[] {
  if (linked.length === 0) return [];
  const covered = new Set(
    linked
      .filter((entry) => !ENDED_UNDONE.has(entry.summary.status))
      .flatMap((entry) => entry.link.covers.map((line) => line.text.trim())),
  );
  return lines.filter((line) => !covered.has(line.text));
}

// Every CR closed, at least one completed, and the work item still open. Reads only the work
// item's status, so the agent interface's facts ask it of a work item they read whole (2.3).
export function isReadyToClose(
  workItem: Pick<WorkItem, 'status'>,
  live: readonly ChangeRequestSummary[],
): boolean {
  return (
    (workItem.status === 'todo' || workItem.status === 'in_progress') &&
    live.length > 0 &&
    live.every((cr) => CR_TERMINAL_STATUSES.has(cr.status)) &&
    live.some((cr) => cr.status === 'completed')
  );
}

export async function changeRequestsOf(
  customerId: string,
  id: string,
  viewer: Viewer,
): Promise<ChangeRequestsOfWorkItem> {
  const store = getWorkItemStore();
  const workItem = await store.findById(customerId, id, viewer);
  if (workItem === null) throw new WorkItemNotFoundError(id);
  const links = await store.linksOf([id], viewer);
  const lines = doneWhenLines(workItem);
  // What a CR comes after may be in any work item (stage 4, 7a): the chain's reads, its own
  // CRs' summaries among them, in one read of the CR workflow.
  const ids = links.map((link) => link.changeRequestId);
  const facts = await chainFacts(ids, viewer, ids);
  const linked = links.flatMap((link) => {
    const summary = facts.summaries.get(link.changeRequestId);
    const visible = facts.links.get(link.changeRequestId);
    return summary === undefined || visible === undefined ? [] : [{ link: visible, summary }];
  });
  const live = linked.map((entry) => entry.summary);
  return {
    workItem,
    changeRequests: linked.map((entry) => ({
      ...entry,
      readiness: readinessOf(entry.link.changeRequestId, entry.link.createdAt, facts),
    })),
    doneWhen: lines,
    uncovered: uncoveredLines(lines, linked),
    plan: kindRules(workItem.kind).changeRequests === 'many' ? await store.latestPlan(id) : null,
    readyToClose: isReadyToClose(workItem, live),
  };
}

// ── by hand ─────────────────────────────────────────────────────────────────

export interface HandLink {
  changeRequestId: string;
  // `DW` ids of the lines it delivers.
  covers: readonly string[];
  // On an Epic, the CRs it comes after; left out, the default (`defaultAfter`).
  after?: readonly string[] | undefined;
  expectedUpdatedAt: Date;
}

// The link an intake makes, made by a person: the same In Progress from To
// Do, the same refusals, and on top of them a CR outside the work item's
// product's repositories, and a second live CR on a kind that has one.
export async function linkByHand(
  customerId: string,
  id: string,
  hand: HandLink,
  viewer: Viewer,
  audit?: ActionAuditContext,
): Promise<ChangeRequestsOfWorkItem> {
  const store = getWorkItemStore();
  const workItem = await store.findById(customerId, id, viewer);
  if (workItem === null) throw new WorkItemNotFoundError(id);
  const rules = kindRules(workItem.kind);
  if (rules.changeRequests === 'none') throw takesNoChangeRequests(workItem.kind);
  const links = await store.linksOf([id], viewer);
  // The CR and the work item's own, in one read.
  const summaries = await summariesOf(
    [hand.changeRequestId, ...links.map((link) => link.changeRequestId)],
    viewer,
  );
  const cr = summaries.find((s) => s.id === hand.changeRequestId);
  if (cr === undefined) throw new ChangeRequestNotFoundError(hand.changeRequestId);

  const { ofProduct } = await workItemRepositories(workItem, viewer);
  if (!ofProduct.some((repository) => repository.id === cr.repositoryId)) {
    throw new HandLinkRefusedError(
      'OUTSIDE_ITS_REPOSITORIES',
      `${cr.displayNumber} is in ${cr.repositoryName}, which is not a repository of its product.`,
    );
  }
  if (rules.changeRequests === 'one') {
    const linkedIds = new Set(links.map((link) => link.changeRequestId));
    const open = summaries.filter(
      (s) => s.id !== cr.id && linkedIds.has(s.id) && !ENDED_UNDONE.has(s.status),
    );
    if (open.length > 0 && !linkedIds.has(cr.id)) {
      throw new HandLinkRefusedError(
        'ALREADY_HAS_A_CHANGE_REQUEST',
        `${aKindAtStart(workItem.kind)} has one change request, and it has one that is not cancelled or failed. Make it an Epic for more.`,
        open,
      );
    }
  }

  const lines = doneWhenLines(workItem);
  const unknown = hand.covers.filter((dw) => !lines.some((line) => line.id === dw));
  const problems = [
    ...unknown.map((dw) => ({ field: 'covers', message: `It has no "Done when" line ${dw}.` })),
    ...(rules.changeRequests !== 'many' && (hand.after?.length ?? 0) > 0
      ? [{ field: 'after', message: 'Only the change requests of an Epic come after one another.' }]
      : []),
  ];
  if (problems.length > 0) throw new WorkItemProblemsError(problems);

  let after: string[] = [];
  if (rules.changeRequests === 'many') {
    const latest = hand.after === undefined ? await store.latestPlan(id) : null;
    after = [...(hand.after ?? defaultAfter(links, latest?.plan ?? null))];
  }
  await store.link(
    id,
    {
      changeRequestId: cr.id,
      repositoryId: cr.repositoryId,
      covers: lines.filter((line) => hand.covers.includes(line.id)),
      after,
      source: MANUAL_SOURCE,
    },
    viewer,
    { expectedUpdatedAt: hand.expectedUpdatedAt, placeInPlan: true },
  );
  auditAgentAct(audit, { kind: 'work_item', id, changeRequestId: cr.id });
  logWorkItem(
    id,
    'work_item.linked',
    { source: MANUAL_SOURCE.feature },
    { changeRequestId: cr.id },
  );
  await signalWorkItem(customerId, id);
  return changeRequestsOf(customerId, id, viewer);
}

export async function unlinkByHand(
  customerId: string,
  id: string,
  changeRequestId: string,
  viewer: Viewer,
  audit?: ActionAuditContext,
): Promise<ChangeRequestsOfWorkItem> {
  const store = getWorkItemStore();
  if ((await store.findById(customerId, id, viewer)) === null) throw new WorkItemNotFoundError(id);
  await store.unlink(id, changeRequestId);
  auditAgentAct(audit, { kind: 'work_item', id, changeRequestId });
  logWorkItem(id, 'work_item.unlinked', {}, { changeRequestId });
  await signalWorkItem(customerId, id);
  return changeRequestsOf(customerId, id, viewer);
}

export interface LinkableChangeRequest {
  summary: ChangeRequestSummary;
  // The work item it belongs to already; it cannot be linked again.
  workItem: LinkedWorkItem | null;
}

// The CRs of the work item's product's repositories a person may pick, by number or by
// words of the title, newest first, each with the work item it already has;
// with `customer`, of every repository of the customer.
export async function searchLinkable(
  customerId: string,
  id: string,
  q: string,
  viewer: Viewer,
  scope: 'work_item' | 'customer' = 'work_item',
): Promise<LinkableChangeRequest[]> {
  const workItem = await getWorkItemStore().findById(customerId, id, viewer);
  if (workItem === null) throw new WorkItemNotFoundError(id);
  // What it may come after is any change request of the customer (stage 4, 7a).
  const { ofProduct } = await workItemRepositories(workItem, viewer);
  const repositories =
    scope === 'customer'
      ? await getOrgDirectory().repositoriesOfCustomer(customerId, viewer.restrictedTo())
      : ofProduct;
  if (repositories.length === 0) return [];
  const found = await getChangeRequestGateway().search(
    {
      repositoryIds: repositories.map((repository) => repository.id),
      q,
      limit: SEARCH_LIMIT,
    },
    viewer,
  );
  const owners = await getWorkItemStore().workItemsOfChangeRequests(
    found.map((s) => s.id),
    viewer,
  );
  return found.map((summary) => ({ summary, workItem: owners.get(summary.id) ?? null }));
}

// ── the work item of a CR ───────────────────────────────────────────────────

// The work item of each CR that has one, keyed by CR id, from one read: a CR's
// page names it, the Change requests tab one page of them at a time.
export async function workItemsOfChangeRequests(
  changeRequestIds: readonly string[],
  viewer: Viewer,
): Promise<Map<string, LinkedWorkItem>> {
  return getWorkItemStore().workItemsOfChangeRequests([...new Set(changeRequestIds)], viewer);
}
