// What the work tracking agent interface reads of a work item (_plans/work-tracking-agent-interface.md,
// 1.2 and 2.3), and the fingerprint each act tool's approval request is made on.
//
// Read in a fixed number of reads whatever the count (as `chain.ts`): the work items whole (their
// "Done when" lines), their links, the chain's reads (`chainFacts`, with one read of the CR
// workflow's summaries for every CR named) and their Epics' plan versions. Nothing here decides
// anything the work items line already decides: readiness is `readinessOf` / `predecessorsOf`
// (`rule.readiness-decided-once`), ready to close is `isReadyToClose`, the uncovered lines are
// `uncoveredLines`, a plan's move is `movedFor` — the pane's and the Dashboard's own rules.
//
// The fingerprint (`fingerprintOf`) is what an approval request stores as its `facts` and what its
// executor compares at approve (`assertFactsUnchanged`: only the keys recorded, by canonical JSON):
// the work item's `updatedAt` and status, its link set with each CR's status, the readiness the
// tool depends on and the tool's target. It always carries `displayNumber`, `title` and `status`,
// which the approval page shows for a `work_item` subject.

import type {
  CancelReason,
  CrStatus,
  InFlightState,
  WorkItemKind,
  WorkItemStatus,
} from '@rogo/api-schemas';
import type { ChangeRequestSummary } from '../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import {
  type DispatcherPauseFact,
  getDispatcherPauses,
} from '../../../shared/core/ports/DispatcherPauses.port.js';
import type { Readiness } from '../ports/WorkItemsInFlight.port.js';
import { chainFacts } from '../work-items/chain.js';
import { type DoneWhenLine, doneWhenLines } from '../work-items/done-when.js';
import { WorkItemNotFoundError } from '../work-items/errors.js';
import { displayNumber, kindRules } from '../work-items/kinds.js';
import type { StoredLink, StoredPlan } from '../work-items/links.js';
import type { OrderEdge } from '../work-items/order.js';
import { getWorkItemStore } from '../work-items/ports/WorkItemStore.port.js';
import { predecessorsOf, readinessOf } from '../work-items/readiness.js';
import type { WorkItem } from '../work-items/types.js';
import { isReadyToClose, uncoveredLines } from '../work-items/work-item-change-requests.js';
import { movedFor } from '../work-items/work-items-in-flight.js';

// ── one work item's facts ──────────────────────────────────────────────────

export interface ChangeRequestFacts {
  id: string;
  // As the CR workflow prints it: `CR-51`.
  displayNumber: string;
  title: string;
  repositoryId: string;
  repositoryName: string;
  status: CrStatus;
  // PipelineView's; null once it failed or was cancelled.
  state: InFlightState | null;
  // Paused by the Dispatcher, with what it waits for (display numbers); null — not the
  // Dispatcher's pause (_plans/dispatcher-keeps-work-moving.md 5.3).
  dispatcherPause: { waitsFor: string[] } | null;
  // Not a draft nobody claimed (the Dispatcher's `started`).
  started: boolean;
  updatedAt: string;
  completedAt: string | null;
  prUrl: string | null;
  // Its place in the work item, and the wave of its Epic's latest plan that holds it (1 is the
  // first; null when there is no plan or the plan does not name it).
  position: number;
  wave: number | null;
  // The "Done when" lines it delivers, as written when it was linked.
  covers: DoneWhenLine[];
  // What it comes after, in any work item.
  after: string[];
  // Whether its turn has come (`readinessOf`); what matters for a draft.
  readiness: Readiness;
  // Every CR it waits on through the chain (`predecessorsOf`).
  predecessors: string[];
  // The Epic's plan version it started or was restated under; null before it starts.
  planVersion: number | null;
  // Each newer plan version that moves it (`movedFor`); only for a started one, as the
  // Dispatcher's `plan_moved` (`dispatch/core/rules/out-of-date.ts`).
  planMoved: { version: number; what: string }[];
}

export interface WorkItemFacts {
  id: string;
  customerId: string;
  kind: WorkItemKind;
  number: number;
  // As the screens print it: `B-17`.
  displayNumber: string;
  title: string;
  status: WorkItemStatus;
  cancelReason: CancelReason | null;
  updatedAt: string;
  // When it last left Done or Canceled for To Do or In Progress; null if it never did.
  reopenedAt: string | null;
  // Its CRs that still exist, in wave order (a CR no plan places last), then position.
  changeRequests: ChangeRequestFacts[];
  // Linked CRs that no longer exist; they count for nothing.
  danglingChangeRequestIds: string[];
  doneWhen: DoneWhenLine[];
  // The lines no CR that may still deliver covers; empty while it has no CR.
  uncovered: DoneWhenLine[];
  readyToClose: boolean;
  // An Epic's latest plan version; null for every other kind and for an Epic with none.
  planVersion: number | null;
  // The newest `updatedAt` of its CRs: when its work last moved. Null with none.
  lastMovement: string | null;
}

function startedOf(summary: ChangeRequestSummary): boolean {
  return summary.status !== 'draft' || summary.startedBy !== null;
}

function waveOf(changeRequestId: string, plan: StoredPlan | undefined): number | null {
  if (plan === undefined) return null;
  const index = plan.plan.waves.findIndex((wave) => wave.changeRequests.includes(changeRequestId));
  return index === -1 ? null : index + 1;
}

function waveOrder(a: ChangeRequestFacts, b: ChangeRequestFacts): number {
  const wave = (a.wave ?? Number.MAX_SAFE_INTEGER) - (b.wave ?? Number.MAX_SAFE_INTEGER);
  return wave === 0 ? a.position - b.position : wave;
}

// The latest version of each work item's plan, from every version oldest first.
function latestOf(plans: readonly StoredPlan[]): Map<string, StoredPlan> {
  const out = new Map<string, StoredPlan>();
  for (const plan of plans) {
    const seen = out.get(plan.workItemId);
    if (seen === undefined || seen.version < plan.version) out.set(plan.workItemId, plan);
  }
  return out;
}

function grouped<T>(rows: readonly T[], keyOf: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    out.set(key, [...(out.get(key) ?? []), row]);
  }
  return out;
}

// The customer's work items' facts (with `ids`, those of them), by number. A fixed number of
// reads whatever the count: the work items, their links, the chain (`chainFacts`, one read of the
// CR workflow's summaries for every CR it names and theirs), and the plan versions of their Epics.
// An unknown id, or another customer's, is left out.
export async function workFactsOf(
  customerId: string,
  viewer: Viewer,
  ids?: readonly string[],
): Promise<WorkItemFacts[]> {
  if (ids?.length === 0) return [];
  const store = getWorkItemStore();
  const items = await store.findByIds(
    customerId,
    viewer,
    ids === undefined ? undefined : [...new Set(ids)],
  );
  if (items.length === 0) return [];
  const links = await store.linksOf(
    items.map((item) => item.id),
    viewer,
  );
  const changeRequestIds = links.map((link) => link.changeRequestId);
  const chain = await chainFacts(changeRequestIds, viewer, changeRequestIds);
  const pauses = await getDispatcherPauses()
    .liveOf(changeRequestIds)
    // silent-catch-ok: pauses that cannot be read read as a person's; nothing else depends on them.
    .catch(() => new Map<string, DispatcherPauseFact>());
  const epics = items.filter((item) => kindRules(item.kind).changeRequests === 'many');
  const plans = epics.length === 0 ? [] : await store.plansOf(epics.map((item) => item.id));
  const latest = latestOf(plans);
  const linksOfItem = grouped(links, (link) => link.workItemId);
  return items
    .map((item) =>
      factsFrom(item, linksOfItem.get(item.id) ?? [], {
        chain,
        pauses,
        plans,
        latest: latest.get(item.id),
      }),
    )
    .toSorted((a, b) => a.number - b.number);
}

// One work item's facts; `WorkItemNotFoundError` when the customer has none by that id.
export async function factsOf(
  customerId: string,
  workItemId: string,
  viewer: Viewer,
): Promise<WorkItemFacts> {
  const [facts] = await workFactsOf(customerId, viewer, [workItemId]);
  if (facts === undefined) throw new WorkItemNotFoundError(workItemId);
  return facts;
}

interface Read {
  chain: Awaited<ReturnType<typeof chainFacts>>;
  pauses: ReadonlyMap<string, DispatcherPauseFact>;
  plans: readonly StoredPlan[];
  latest: StoredPlan | undefined;
}

// The Dispatcher's live pause of it, its waits named by display number where the chain knows them.
function dispatcherPauseOf(id: string, read: Read): { waitsFor: string[] } | null {
  const pause = read.pauses.get(id);
  if (pause === undefined) return null;
  return {
    waitsFor: pause.waitsFor.map((w) => read.chain.summaries.get(w)?.displayNumber ?? w),
  };
}

function factsFrom(item: WorkItem, links: readonly StoredLink[], read: Read): WorkItemFacts {
  const linked = links.flatMap((link) => {
    const summary = read.chain.summaries.get(link.changeRequestId);
    return summary === undefined ? [] : [{ link, summary }];
  });
  const live = linked.map((entry) => entry.summary);
  const lines = doneWhenLines(item);
  const changeRequests = linked
    .map(({ link, summary }): ChangeRequestFacts => {
      const started = startedOf(summary);
      return {
        id: summary.id,
        displayNumber: summary.displayNumber,
        title: summary.title,
        repositoryId: summary.repositoryId,
        repositoryName: summary.repositoryName,
        status: summary.status,
        state: summary.state,
        dispatcherPause: dispatcherPauseOf(summary.id, read),
        started,
        updatedAt: summary.updatedAt,
        completedAt: summary.completedAt,
        prUrl: summary.prUrl,
        position: link.position,
        wave: waveOf(summary.id, read.latest),
        covers: link.covers.map((line) => ({ ...line })),
        after: [...link.after],
        readiness: readinessOf(summary.id, link.createdAt, read.chain),
        predecessors: predecessorsOf(summary.id, read.chain).flatMap((p) =>
          p.kind === 'change_request' ? [p.summary.id] : [],
        ),
        planVersion: link.planVersion,
        planMoved: started ? movedFor(summary.id, item.id, link.planVersion, read.plans) : [],
      };
    })
    .toSorted(waveOrder);
  const movements = live.map((summary) => Date.parse(summary.updatedAt));
  return {
    id: item.id,
    customerId: item.customerId,
    kind: item.kind,
    number: item.number,
    displayNumber: displayNumber(item.kind, item.number),
    title: item.title,
    status: item.status,
    cancelReason: item.cancelReason,
    updatedAt: item.updatedAt.toISOString(),
    reopenedAt: item.reopenedAt?.toISOString() ?? null,
    changeRequests,
    danglingChangeRequestIds: links
      .map((link) => link.changeRequestId)
      .filter((id) => !read.chain.summaries.has(id)),
    doneWhen: lines,
    uncovered: uncoveredLines(lines, linked),
    readyToClose: isReadyToClose(item, live),
    planVersion: read.latest?.version ?? null,
    lastMovement: movements.length === 0 ? null : new Date(Math.max(...movements)).toISOString(),
  };
}

// ── each act tool's fingerprint ────────────────────────────────────────────

// The act tools (Phase 3). None shares a name with a change request interface tool: approvals
// keep one executor per tool name.
export const WORK_ACT_TOOL_NAMES = [
  'mark_done',
  'set_status',
  'edit_work_item',
  'start_anyway',
  'order_after',
  'remove_order',
  'link_change_request',
  'unlink_change_request',
  'convert_to_epic',
  'work_item_delete',
  'work_item_duplicate',
] as const;
export type WorkActToolName = (typeof WORK_ACT_TOOL_NAMES)[number];

// What each tool is aimed at, beyond the work item itself.
export interface WorkActTargets {
  mark_done: null;
  set_status: { status: WorkItemStatus };
  edit_work_item: null;
  start_anyway: { changeRequestId: string };
  order_after: { edge: OrderEdge };
  remove_order: { edge: OrderEdge };
  link_change_request: { changeRequestId: string };
  unlink_change_request: { changeRequestId: string };
  convert_to_epic: null;
  work_item_delete: null;
  work_item_duplicate: null;
}

// Readiness as a tool depends on it: its kind and whom it names, never its times (an ended CR's
// `endedAt` is its row's last change, which moves without the chain moving).
export interface ReadinessFingerprint {
  kind: Readiness['kind'];
  refs: string[];
}

function refsOf(readiness: Readiness): { kind: string; id: string; status: string }[] {
  if (readiness.kind === 'ended') return readiness.by;
  if (readiness.kind === 'waits') return readiness.on;
  return [];
}

export function readinessFingerprint(readiness: Readiness): ReadinessFingerprint {
  const refs = refsOf(readiness).map((ref) => `${ref.kind}:${ref.id}:${ref.status}`);
  return { kind: readiness.kind, refs: refs.toSorted((a, b) => a.localeCompare(b, 'en')) };
}

// The stored fingerprint: every key is compared at approve.
export interface WorkItemFingerprint {
  [key: string]: unknown;
  tool: WorkActToolName;
  workItemId: string;
  customerId: string;
  displayNumber: string;
  title: string;
  status: WorkItemStatus;
  updatedAt: string;
  // Its link set, each CR with its status, by CR id; a dangling link with status null.
  links: { changeRequestId: string; status: CrStatus | null }[];
  target: unknown;
}

function linkSetOf(facts: WorkItemFacts): WorkItemFingerprint['links'] {
  return [
    ...facts.changeRequests.map((cr) => ({ changeRequestId: cr.id, status: cr.status })),
    ...facts.danglingChangeRequestIds.map((id) => ({ changeRequestId: id, status: null })),
  ].toSorted((a, b) => a.changeRequestId.localeCompare(b.changeRequestId, 'en'));
}

function readinessOfCr(facts: WorkItemFacts, changeRequestId: string): ReadinessFingerprint | null {
  const cr = facts.changeRequests.find((entry) => entry.id === changeRequestId);
  return cr === undefined ? null : readinessFingerprint(cr.readiness);
}

const linesOf = (lines: readonly DoneWhenLine[]): string[] => lines.map((line) => line.text);

// What else each tool's decision or call rests on.
function dependsOn(
  tool: WorkActToolName,
  facts: WorkItemFacts,
  target: WorkActTargets[WorkActToolName],
): Record<string, unknown> {
  switch (tool) {
    case 'mark_done': {
      return {
        readyToClose: facts.readyToClose,
        doneWhen: linesOf(facts.doneWhen),
        uncovered: linesOf(facts.uncovered),
      };
    }
    case 'edit_work_item':
    case 'convert_to_epic':
    case 'work_item_duplicate': {
      return { doneWhen: linesOf(facts.doneWhen) };
    }
    case 'work_item_delete': {
      return {};
    }
    case 'start_anyway': {
      const { changeRequestId } = target as WorkActTargets['start_anyway'];
      return { readiness: readinessOfCr(facts, changeRequestId) };
    }
    case 'order_after':
    case 'remove_order': {
      const { edge } = target as WorkActTargets['order_after'];
      return {
        readiness:
          edge.kind === 'change_request' ? readinessOfCr(facts, edge.changeRequestId) : null,
        planVersion: facts.planVersion,
      };
    }
    case 'link_change_request': {
      return { doneWhen: linesOf(facts.doneWhen), planVersion: facts.planVersion };
    }
    case 'unlink_change_request': {
      return { planVersion: facts.planVersion };
    }
    case 'set_status': {
      return {};
    }
  }
}

// The fingerprint an act tool's approval request is made on, from the work item's facts now.
export function fingerprintOf<T extends WorkActToolName>(
  tool: T,
  facts: WorkItemFacts,
  target: WorkActTargets[T],
): WorkItemFingerprint {
  return {
    tool,
    workItemId: facts.id,
    customerId: facts.customerId,
    displayNumber: facts.displayNumber,
    title: facts.title,
    status: facts.status,
    updatedAt: facts.updatedAt,
    links: linkSetOf(facts),
    target,
    ...dependsOn(tool, facts, target),
  };
}
