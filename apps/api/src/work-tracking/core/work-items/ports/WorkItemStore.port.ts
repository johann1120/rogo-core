import type { WorkItemCreateOperation } from '../create-receipts.js';
// Where work items are kept (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 1). Every read and write is scoped to one customer: a work item of
// another customer is not found. `ownerOf` alone reads across them: it answers whose one is.
//
// The store keeps what it is given. The rules (`validateWorkItem`) and the
// checks against org data and code maps are the service's, before it calls
// here; the database backs up what it can with its CHECKs and foreign keys.

import type {
  CancelReason,
  StoredEpicPlan,
  WorkItemInput,
  WorkItemKind,
  WorkItemStatus,
} from '@rogo/api-schemas';
import type { Viewer } from '../../../../shared/core/domain/access-scope.js';
import type { Actor } from '../../../../shared/core/domain/actor.js';
import type {
  DoneWhenRef,
  LinkChangeRequestInput,
  LinkedWorkItem,
  LinkSource,
} from '../../ports/WorkItemChangeRequests.port.js';
import type { CompletionDrift, CompletionFacts } from '../completion.js';
import type { StoredLink, StoredPlan } from '../links.js';
import type { StoredChangeRequestOrder, StoredWorkItemOrder } from '../order.js';
import type {
  WorkItem,
  WorkItemListPage,
  WorkItemListQuery,
  WorkItemListSource,
  WorkItemRefRow,
} from '../types.js';

export interface WorkItemStatusChange {
  status: WorkItemStatus;
  cancelReason: CancelReason | null;
  duplicateOfId: string | null;
}

export interface LinkOptions {
  // The work item must still be at this version: a person's link carries the
  // version the pane was read at. `StaleWorkItemError` otherwise.
  expectedUpdatedAt?: Date;
  // Give an Epic's latest plan a version with the CR placed after what it
  // comes after (`placeInPlan`), in the same transaction. No plan, no version.
  placeInPlan?: boolean;
}

// What making a work item an Epic writes: the text the service composed and
// its projects, whole.
export interface EpicConversion {
  description: string;
  acceptanceCriteria: string | null;
  projectIds: string[];
}

// A "comes after" row between change requests, as the service decided it may be written.
export interface ChangeRequestOrderWrite {
  changeRequestId: string;
  afterId: string;
  note: string | null;
  source: StoredChangeRequestOrder['source'];
  by: string | null;
}

export interface WorkItemOrderWrite {
  workItemId: string;
  afterWorkItemId: string;
  note: string | null;
  by: string | null;
}

// Which rows to read: those whose later end is one of `later`, and those whose earlier end is
// one of `earlier`.
export interface OrderQuery {
  later?: readonly string[];
  earlier?: readonly string[];
}

// What a save does to the work item's attached files (_plans/target-chat-and-attachments.md, 2.4),
// written in the save's own transaction: `ids` linked and, with `replace`, every other file
// unlinked. A file not of the customer, or more than the limit, refuses the save
// (`WorkItemProblemsError` on `attachmentIds`).
export interface AttachmentPlan {
  ids: readonly string[];
  replace: boolean;
}

// Why the links refused a save.
export type AttachmentLinkRefusal = { missing: readonly string[] } | { tooMany: number };

// What a guarded completion did (`completeIfStill`): Done written, or nothing written and the
// facts as they are now, with what moved.
export type GuardedCompletion =
  | { completed: true; item: WorkItem }
  | { completed: false; moved: CompletionDrift[]; current: CompletionFacts };

// A work item's customer and the number a person reads it by (`ownerOf`).
export interface WorkItemOwner {
  readonly projectIds: readonly string[];
  readonly customerId: string;
  readonly kind: WorkItemKind;
  readonly number: number;
}

export interface CompletedWorkItem {
  item: WorkItem;
  completedAt: Date | null;
}

export interface CompletionCursor {
  completedAt: Date;
  id: string;
}

export interface WorkWindow {
  projectIds: readonly string[];
  kinds: readonly WorkItemKind[];
}

export interface IWorkItemStore {
  editRequest(
    tx: unknown,
    edit: import('../../ports/RequestWrites.port.js').RequestEdit,
  ): Promise<void>;
  listCurrent(
    customerId: string,
    window: WorkWindow & { completedSince: Date },
    viewer: Viewer,
  ): Promise<CompletedWorkItem[]>;
  listCompletedBefore(
    customerId: string,
    window: WorkWindow & { before: CompletionCursor; limit: number },
    viewer: Viewer,
  ): Promise<CompletedWorkItem[]>;
  findCompleted(customerId: string, id: string, viewer: Viewer): Promise<CompletedWorkItem | null>;
  // Takes the customer's next number, one sequence for every kind, and writes
  // the shared row and the kind's own row together. Records who created it
  // (stage 4, 11): `created_by` the actor id, `created_by_kind` and, for a
  // system, `created_by_system_id`; null is a person with no identity.
  // `attachments` are linked in the same transaction.
  create(
    input: WorkItemInput,
    by: Actor | null,
    attachments?: AttachmentPlan,
    operation?: WorkItemCreateOperation,
  ): Promise<WorkItem>;
  creationOperationId(customerId: string, id: string): Promise<string | null>;
  replayCreate(customerId: string, operation: WorkItemCreateOperation): Promise<WorkItem | null>;
  findById(customerId: string, id: string, viewer: Viewer): Promise<WorkItem | null>;
  // These of the customer's work items, whole, in a fixed number of reads whatever the count
  // (_plans/work-tracking-agent-interface.md, 2.3: what the agent interface's batched read needs
  // for each one's "Done when" lines). With no `ids`, every one of the customer's. In no order;
  // an unknown id, or another customer's, is left out.
  findByIds(customerId: string, viewer: Viewer, ids?: readonly string[]): Promise<WorkItem[]>;
  // Whose a work item is, whatever customer the caller has picked: its customer, kind and number
  // (_plans/work-tracking-agent-interface.md, 1.5) — what a link to it switches the tenant to.
  // Null when there is none.
  ownerOf(id: string): Promise<WorkItemOwner | null>;
  // Writes only when the stored `updatedAt` still equals `expectedUpdatedAt`.
  // Throws `StaleWorkItemError` with the current work item otherwise, and
  // `WorkItemNotFoundError` when there is none. `kind`, `clientId` and
  // `customerId` never change.
  update(
    customerId: string,
    id: string,
    input: WorkItemInput,
    expectedUpdatedAt: Date,
    attachments?: AttachmentPlan,
  ): Promise<WorkItem>;
  // The status alone, under the same version check.
  setStatus(
    customerId: string,
    id: string,
    change: WorkItemStatusChange,
    expectedUpdatedAt: Date,
  ): Promise<WorkItem>;
  // Done, only if the work item still is what `expected` says (_plans/work-tracking-agent-interface.md,
  // 3.3): in one transaction, under the work item's row lock, it reads the status, the version,
  // the "Done when" lines, the links with what each covers, and each linked CR's status (their rows
  // held for share, so a CR's restart waits for the commit), compares them (`completionDrift`)
  // and writes Done — no cancel reason, no duplicate, a new version — when nothing moved.
  // Otherwise it writes nothing and returns the facts read. `WorkItemNotFoundError` when there is
  // none.
  completeIfStill(
    customerId: string,
    id: string,
    expected: CompletionFacts,
    viewer: Viewer,
  ): Promise<GuardedCompletion>;
  // A real delete. An Initiative's Epics stay, with no Initiative. Throws
  // `HasDuplicatesError` naming them when others are marked a duplicate of it,
  // `WorkItemNotFoundError` when there is none. The links of the CRs in
  // `dropLinks` (CRs that no longer exist) go with it, with what they come
  // after; any other link refuses it with `WorkItemHasLinksError`. A work item
  // others come after refuses it with `ComesBeforeOthersError` (stage 4, 7a).
  // Its attached files are unlinked in the same transaction.
  delete(
    customerId: string,
    id: string,
    viewer: Viewer,
    dropLinks?: readonly string[],
  ): Promise<void>;
  // The customer's work items, most recently updated first.
  list(query: WorkItemListQuery, viewer: Viewer): Promise<WorkItemListPage>;
  // An Initiative's Epics, most recently updated first.
  epicsOf(customerId: string, initiativeId: string, viewer: Viewer): Promise<WorkItemRefRow[]>;
  // The customer's work items as the list reads them, before the list's
  // rules; with `ids`, only those. In no order. What the Dashboard reads
  // (stage 3, 6b): headers, and the areas open work targets.
  listSources(
    customerId: string,
    viewer: Viewer,
    ids?: readonly string[],
  ): Promise<WorkItemListSource[]>;

  // ── change requests and an Epic's plan (stage 2, chunk 4d) ──
  // Each write below reads the rows inside its transaction and asks the rules
  // in `links.ts` what to write. A missing work item is refused
  // (`WorkItemLinkRefusedError`, NO_WORK_ITEM).

  // Links a CR at the next free position and moves a To Do work item to In
  // Progress, in one transaction (`decideLink`, `statusOnLink`).
  link(
    workItemId: string,
    input: LinkChangeRequestInput,
    viewer: Viewer,
    options?: LinkOptions,
  ): Promise<StoredLink>;
  // The links of these work items, each work item's in position order.
  linksOf(workItemIds: readonly string[], viewer: Viewer): Promise<StoredLink[]>;
  canReadChain(changeRequestId: string, viewer: Viewer): Promise<boolean>;
  // The work item of each of these CRs that has one, keyed by CR id, in one read.
  workItemsOfChangeRequests(
    changeRequestIds: readonly string[],
    viewer: Viewer,
  ): Promise<Map<string, LinkedWorkItem>>;
  // Removes a link made by hand (`decideUnlink`) and what its CR comes after;
  // refused while anything comes after the CR, in any work item. An Epic's
  // latest plan that names the CR gets a version without it, in the same
  // transaction.
  unlink(workItemId: string, changeRequestId: string): Promise<void>;
  // A new version of an Epic's plan (`checkPlan`).
  recordPlan(workItemId: string, plan: StoredEpicPlan, source: LinkSource): Promise<StoredPlan>;
  latestPlan(workItemId: string): Promise<StoredPlan | null>;
  // The latest plan of each of these work items that has one, keyed by work
  // item id, in one read.
  latestPlans(workItemIds: readonly string[]): Promise<Map<string, StoredPlan>>;

  // ── the chain (stage 4, 7a) ──
  // Each write locks the customer (its row of `counters`), reads the customer's whole graph and
  // refuses a row that closes a cycle (`order.ts`). Customers, drafts and kinds are the
  // service's to check first. A link's `after` is written as rows too (`source` from the link's
  // source), and `StoredLink.after` is read from them.

  // Adds the row, or rewrites its note when it is there. When both are change requests of one
  // Epic with a plan, the plan gets a version with the later one placed after everything it
  // comes after in the Epic (`placeInPlan`), in the same transaction.
  putChangeRequestOrder(
    customerId: string,
    row: ChangeRequestOrderWrite,
  ): Promise<StoredChangeRequestOrder>;
  // Removes it, and re-places the later one in its Epic's plan the same way. `ChainRefusedError`
  // NO_SUCH_ORDER when it is not there.
  removeChangeRequestOrder(
    customerId: string,
    changeRequestId: string,
    afterId: string,
  ): Promise<void>;
  putWorkItemOrder(customerId: string, row: WorkItemOrderWrite): Promise<StoredWorkItemOrder>;
  removeWorkItemOrder(
    customerId: string,
    workItemId: string,
    afterWorkItemId: string,
  ): Promise<void>;
  changeRequestOrder(query: OrderQuery): Promise<StoredChangeRequestOrder[]>;
  // Every plan version of these work items, oldest first (stage 4, 7c: what moved since a
  // change request's version).
  plansOf(workItemIds: readonly string[]): Promise<StoredPlan[]>;
  // The plan version a change request starts or is restated under.
  recordPlanVersion(changeRequestId: string, version: number): Promise<void>;
  // A draft restated by a rework (stage 4, 9b): its link's covers and plan version rewritten,
  // and the order its plan gave it (`source` 'plan') replaced by `after`, each row refused when
  // it would close a cycle. A person's rows stay.
  restateLink(
    customerId: string,
    changeRequestId: string,
    restated: { covers: DoneWhenRef[]; after: string[]; planVersion: number },
  ): Promise<void>;
  workItemOrder(query: OrderQuery, viewer: Viewer): Promise<StoredWorkItemOrder[]>;
  // Makes it an Epic, in one transaction: the kind's own row goes, an Epic's
  // is written, the kind, the text and the projects change, the number stays.
  // Under the version check; refused with `WorkItemHasLinksError` when it has
  // a link other than those of `dropLinks`, which go.
  convertToEpic(
    customerId: string,
    id: string,
    change: EpicConversion,
    expectedUpdatedAt: Date,
    dropLinks?: readonly string[],
  ): Promise<WorkItem>;
}

let _impl: IWorkItemStore | undefined;

export function registerWorkItemStore(impl: IWorkItemStore): void {
  _impl = impl;
}

export function getWorkItemStore(): IWorkItemStore {
  if (!_impl) {
    throw new Error('IWorkItemStore not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetWorkItemStore(): void {
  _impl = undefined;
}
