import { type RequestEdit, requireEditableRequest } from '../../../ports/RequestWrites.port.js';
import { type WorkItemCreateOperation, WorkItemOperationMismatch } from '../../create-receipts.js';
// The work item store in memory. It keeps its own state rather than the shared
// `core/ports/__fakes__/store.ts`: the work items feature is its own line (R44),
// and its fakes are registered beside the others by the test harness.
//
// It keeps what Postgres would keep: one number sequence per customer that is
// never reused, the version check on every write, an Initiative's Epics
// unlinked when it goes, and a work item others duplicate refusing to go. The
// `WorkItemStore` contract runs it and the Prisma store through the same cases.
//
// Its change requests and an Epic's plans (stage 2, chunk 4d) are kept beside
// the work items, and written by the same rules the Prisma store applies in
// its transactions (`links.ts`); the `WorkItemChangeRequests` contract runs
// both.

import { randomUUID } from 'node:crypto';

import type { StoredEpicPlan, WorkItemInput } from '@rogo/api-schemas';

import {
  type ChangeRequestGateway,
  getChangeRequestGateway,
} from '../../../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import type { Viewer } from '../../../../../shared/core/domain/access-scope.js';
import type { Actor } from '../../../../../shared/core/domain/actor.js';
import {
  type DoneWhenRef,
  type LinkChangeRequestInput,
  type LinkedWorkItem,
  type LinkSource,
  WorkItemLinkRefusedError,
} from '../../../ports/WorkItemChangeRequests.port.js';
import { attachmentRefusalError } from '../../attachments.js';
import { type CompletionFacts, completionDrift, completionFactsOf } from '../../completion.js';
import {
  ChainRefusedError,
  ComesBeforeOthersError,
  HasDuplicatesError,
  StaleWorkItemError,
  WorkItemHasLinksError,
  WorkItemNotFoundError,
} from '../../errors.js';
import { displayNumber } from '../../kinds.js';
import {
  checkPlan,
  decideLink,
  decideUnlink,
  MANUAL_SOURCE,
  placeInPlan,
  type StoredLink,
  type StoredPlan,
  statusOnLink,
  withoutInPlan,
} from '../../links.js';
import { buildWorkItemList } from '../../list.js';
import {
  checkNoCycle,
  type OrderGraph,
  orderSourceOf,
  type StoredChangeRequestOrder,
  type StoredWorkItemOrder,
} from '../../order.js';
import { completedAtOf, createdByOf, nextVersion, reopenedAtOf } from '../../store-rules.js';
import type {
  WorkItem,
  WorkItemListPage,
  WorkItemListQuery,
  WorkItemListSource,
  WorkItemRefRow,
  WorkItemShared,
} from '../../types.js';
import { visibleReferences, visibleWork, workVisibility } from '../../visibility.js';
import { assembleWorkItem, byId, ownFieldsOf, sharedWriteOf } from '../../work-item-fields.js';
import type {
  AttachmentLinkRefusal,
  AttachmentPlan,
  ChangeRequestOrderWrite,
  CompletedWorkItem,
  CompletionCursor,
  EpicConversion,
  GuardedCompletion,
  IWorkItemStore,
  LinkOptions,
  OrderQuery,
  WorkItemOrderWrite,
  WorkItemOwner,
  WorkItemStatusChange,
  WorkWindow,
} from '../WorkItemStore.port.js';

type Scope = Awaited<ReturnType<typeof workVisibility>>;

// Most recently updated first; a tie goes to the higher number, as the Prisma
// store orders it.
function newestFirst(a: WorkItem, b: WorkItem): number {
  return b.updatedAt.getTime() - a.updatedAt.getTime() || b.number - a.number;
}

function refOf(item: WorkItem): WorkItemRefRow {
  return {
    id: item.id,
    kind: item.kind,
    number: item.number,
    title: item.title,
    status: item.status,
  };
}

function linkedOf(item: WorkItem): LinkedWorkItem {
  return {
    id: item.id,
    customerId: item.customerId,
    kind: item.kind,
    number: item.number,
    displayNumber: displayNumber(item.kind, item.number),
    title: item.title,
    status: item.status,
  };
}

function noWorkItem(): WorkItemLinkRefusedError {
  return new WorkItemLinkRefusedError('NO_WORK_ITEM', 'No work item has this id.');
}

function noSuchOrder(): ChainRefusedError {
  return new ChainRefusedError('NO_SUCH_ORDER', 'It does not come after that one.');
}

// Rows whose later end is one of `later`, or whose earlier end is one of `earlier`.
function matches(query: OrderQuery, later: string, earlier: string): boolean {
  return (query.later?.includes(later) ?? false) || (query.earlier?.includes(earlier) ?? false);
}

// The work items' attached files, as the fake writes them: linked before the work item is kept, so
// a refusal keeps nothing, as Postgres's transaction does. A spec without one keeps no links.
export interface FakeAttachmentLinks {
  write(
    customerId: string,
    workItemId: string,
    plan: AttachmentPlan,
  ): Promise<AttachmentLinkRefusal | null>;
  removeAll(workItemId: string): Promise<void>;
}

// Where the fake reads the statuses of linked CRs for a guarded completion: the CR rows Postgres
// reads in the transaction. By default the CR workflow's published port as the test registered it
// (its fake's `seed` / `setStatus`), the same CRs the facts read.
export type FakeChangeRequestStatuses = Pick<ChangeRequestGateway, 'summaries'>;

export class FakeWorkItemStore implements IWorkItemStore {
  constructor(
    private readonly attachmentLinks?: FakeAttachmentLinks,
    private readonly changeRequests?: FakeChangeRequestStatuses,
  ) {}

  private async linkAttachments(
    customerId: string,
    workItemId: string,
    plan: AttachmentPlan | undefined,
  ): Promise<void> {
    if (plan === undefined || this.attachmentLinks === undefined) return;
    const refusal = await this.attachmentLinks.write(customerId, workItemId, plan);
    if (refusal !== null) throw attachmentRefusalError(refusal);
  }

  private createTail: Promise<unknown> = Promise.resolve();
  readonly createReceipts = new Map<string, { payloadDigest: string; answer: WorkItem }>();
  creationOperationId(customerId: string, id: string) {
    for (const [key, { answer }] of this.createReceipts) {
      if (answer.customerId === customerId && answer.id === id)
        return Promise.resolve(key.slice(customerId.length + 1));
    }
    return Promise.resolve(null);
  }

  async replayCreate(
    customerId: string,
    operation: WorkItemCreateOperation,
  ): Promise<WorkItem | null> {
    const receipt = this.createReceipts.get(`${customerId}:${operation.opId}`);
    if (receipt === undefined) return null;
    if (receipt.payloadDigest !== operation.payloadDigest) throw new WorkItemOperationMismatch();
    return structuredClone(receipt.answer);
  }
  create(
    input: WorkItemInput,
    by: Actor | null,
    attachments?: AttachmentPlan,
    operation?: WorkItemCreateOperation,
  ): Promise<WorkItem> {
    const result = this.createTail.then(async () => {
      if (operation !== undefined) {
        const replay = await this.replayCreate(input.customerId, operation);
        if (replay !== null) return replay;
      }
      const item = await this.createOnce(input, by, attachments);
      if (operation !== undefined)
        this.createReceipts.set(`${input.customerId}:${operation.opId}`, {
          payloadDigest: operation.payloadDigest,
          answer: structuredClone(item),
        });
      return item;
    });
    this.createTail = result.catch(() => null);
    return result;
  }
  readonly items = new Map<string, WorkItem>();
  readonly completions = new Map<string, Date>();
  readonly counters = new Map<string, number>();
  // Keyed by CR id: a CR has one work item.
  readonly links = new Map<string, StoredLink>();
  // Each work item's plan versions, oldest first.
  readonly plans = new Map<string, StoredPlan[]>();
  // The chain (stage 4, 7a), in the order the rows were made.
  readonly changeRequestOrderRows: StoredChangeRequestOrder[] = [];
  readonly workItemOrderRows: StoredWorkItemOrder[] = [];

  private async createOnce(
    input: WorkItemInput,
    by: Actor | null,
    attachments?: AttachmentPlan,
  ): Promise<WorkItem> {
    const id = randomUUID();
    await this.linkAttachments(input.customerId, id, attachments);
    const number = (this.counters.get(input.customerId) ?? 0) + 1;
    this.counters.set(input.customerId, number);
    const now = new Date();
    const { initiativeId, ...shared } = sharedWriteOf(input);
    const item = assembleWorkItem(
      input.kind,
      {
        id,
        clientId: input.clientId,
        customerId: input.customerId,
        number,
        ...shared,
        createdBy: createdByOf(by),
        createdAt: now,
        updatedAt: now,
      },
      initiativeId,
      ownFieldsOf(input),
    );
    this.keep(item, null);
    return structuredClone(item);
  }

  async findById(customerId: string, id: string, viewer: Viewer): Promise<WorkItem | null> {
    const item = this.items.get(id);
    const scope = await workVisibility(viewer, customerId);
    return item?.customerId === customerId && visibleWork(scope, item)
      ? this.copyVisible(item, scope)
      : null;
  }

  private canRead(id: string, scope: Awaited<ReturnType<typeof workVisibility>>): boolean {
    if (!scope) return true;
    const other = this.items.get(id);
    return other !== undefined && visibleWork(scope, other);
  }

  private copyVisible(item: WorkItem, scope: Awaited<ReturnType<typeof workVisibility>>): WorkItem {
    if (!scope) return structuredClone(item);
    const visible = visibleReferences(item, (id) => this.canRead(id, scope));
    return structuredClone({
      ...visible,
      functionalAreas: visible.functionalAreas.filter((a) =>
        scope.repositoryIds.includes(a.repositoryId),
      ),
    });
  }

  async ownerOf(id: string): Promise<WorkItemOwner | null> {
    const item = this.items.get(id);
    return item === undefined
      ? null
      : {
          customerId: item.customerId,
          kind: item.kind,
          number: item.number,
          projectIds: [...item.projectIds],
        };
  }

  async findByIds(
    customerId: string,
    viewer: Viewer,
    ids?: readonly string[],
  ): Promise<WorkItem[]> {
    const scope = await workVisibility(viewer, customerId);
    return [...this.items.values()]
      .filter(
        (item) =>
          item.customerId === customerId &&
          (ids?.includes(item.id) ?? true) &&
          visibleWork(scope, item),
      )
      .map((item) => this.copyVisible(item, scope));
  }

  async editRequest(tx: unknown, edit: RequestEdit): Promise<void> {
    const transaction = tx as { commit?: () => void };
    transaction.commit = () => {
      const items = edit.ids.map((id) => {
        const item = this.items.get(id);
        requireEditableRequest(edit.customerId, item, this.linksOfOne(id).length > 0);
        return item;
      });
      edit.check(new Map(items.map((item) => [item.id, item.updatedAt.toISOString()])));
      for (const item of items) {
        if (items.length === 1) {
          item.title = edit.title;
          item.description = edit.text;
        }
        item.updatedAt = new Date();
      }
    };
  }

  async update(
    customerId: string,
    id: string,
    input: WorkItemInput,
    expectedUpdatedAt: Date,
    attachments?: AttachmentPlan,
  ): Promise<WorkItem> {
    const current = this.current(customerId, id, expectedUpdatedAt);
    // Only a save with files waits: two writers from one version must still race as Postgres's.
    if (attachments !== undefined) await this.linkAttachments(customerId, id, attachments);
    const { initiativeId, ...shared } = sharedWriteOf(input);
    const base: WorkItemShared = {
      id: current.id,
      clientId: current.clientId,
      customerId: current.customerId,
      number: current.number,
      ...shared,
      createdBy: current.createdBy,
      createdAt: current.createdAt,
      updatedAt: nextVersion(current.updatedAt),
    };
    // The kind never changes: the stored one wins over the input's.
    const item = assembleWorkItem(
      current.kind,
      base,
      initiativeId,
      ownFieldsOf({ ...input, kind: current.kind } as WorkItemInput),
    );
    return structuredClone(this.put(current, item));
  }

  async setStatus(
    customerId: string,
    id: string,
    change: WorkItemStatusChange,
    expectedUpdatedAt: Date,
  ): Promise<WorkItem> {
    const current = this.current(customerId, id, expectedUpdatedAt);
    const item: WorkItem = {
      ...current,
      status: change.status,
      cancelReason: change.cancelReason,
      duplicateOfId: change.duplicateOfId,
      updatedAt: nextVersion(current.updatedAt),
    };
    return structuredClone(this.put(current, item));
  }

  // Nothing runs between the read and the write: the fake's one turn is Postgres's transaction
  // under the row lock. A test races it by changing a fact before the call.
  async completeIfStill(
    customerId: string,
    id: string,
    expected: CompletionFacts,
    viewer: Viewer,
  ): Promise<GuardedCompletion> {
    const item = this.items.get(id);
    if (item?.customerId !== customerId) throw new WorkItemNotFoundError(id);
    const links = this.linksOfOne(id);
    const ids = links.map((link) => link.changeRequestId);
    const summaries =
      ids.length === 0
        ? []
        : await (this.changeRequests ?? getChangeRequestGateway()).summaries(ids, viewer);
    // Read again after the await: what the read saw is what the write is decided on.
    const now = this.items.get(id);
    if (now?.customerId !== customerId) throw new WorkItemNotFoundError(id);
    const current = completionFactsOf(
      now,
      this.linksOfOne(id),
      new Map(summaries.map((summary) => [summary.id, summary.status])),
    );
    const moved = completionDrift(expected, current);
    if (moved.length > 0) return { completed: false, moved, current };
    const done: WorkItem = {
      ...now,
      status: 'done',
      cancelReason: null,
      duplicateOfId: null,
      updatedAt: nextVersion(now.updatedAt),
    };
    this.keep(done, now);
    return { completed: true, item: structuredClone(done) };
  }

  async delete(
    customerId: string,
    id: string,
    viewer: Viewer,
    dropLinks: readonly string[] = [],
  ): Promise<void> {
    const item = this.items.get(id);
    const scope = await workVisibility(viewer, customerId);
    if (item?.customerId !== customerId || !visibleWork(scope, item))
      throw new WorkItemNotFoundError(id);
    const duplicates = [...this.items.values()]
      .filter((other) => other.duplicateOfId === id && visibleWork(scope, other))
      .toSorted((a, b) => a.number - b.number)
      .map((item) => refOf(item));
    if (duplicates.length > 0) throw new HasDuplicatesError(duplicates);
    const successors = this.workItemOrderRows
      .filter((row) => row.afterWorkItemId === id)
      .flatMap((row) => {
        const later = this.items.get(row.workItemId);
        return later === undefined || !visibleWork(scope, later) ? [] : [refOf(later)];
      });
    if (successors.length > 0) throw new ComesBeforeOthersError(successors);
    if (
      scope &&
      ([...this.items.values()].some((other) => other.duplicateOfId === id) ||
        this.workItemOrderRows.some((row) => row.afterWorkItemId === id))
    )
      throw new WorkItemNotFoundError(id);
    this.dropLinks(id, dropLinks);
    await this.attachmentLinks?.removeAll(id);
    // What it comes after cascades.
    this.removeWhere(this.workItemOrderRows, (row) => row.workItemId === id);
    this.items.delete(id);
    this.completions.delete(id);
    // Its plans cascade.
    this.plans.delete(id);
    // The foreign key's SET NULL: its Epics stay, with no Initiative, and their
    // version is untouched, as Postgres leaves it.
    for (const other of this.items.values()) {
      if ('initiativeId' in other && other.initiativeId === id) other.initiativeId = null;
    }
  }

  async list(query: WorkItemListQuery, viewer: Viewer): Promise<WorkItemListPage> {
    return buildWorkItemList(await this.listSources(query.customerId, viewer), query);
  }

  async listSources(
    customerId: string,
    viewer: Viewer,
    ids?: readonly string[],
  ): Promise<WorkItemListSource[]> {
    const scope = await workVisibility(viewer, customerId);
    return [...this.items.values()]
      .filter(
        (item) =>
          item.customerId === customerId &&
          (ids?.includes(item.id) ?? true) &&
          visibleWork(scope, item),
      )
      .map((item) => (scope ? this.copyVisible(item, scope) : item))
      .map(
        (item): WorkItemListSource => ({
          id: item.id,
          kind: item.kind,
          number: item.number,
          title: item.title,
          status: item.status,
          cancelReason: item.cancelReason,
          duplicateOfId: item.duplicateOfId,
          initiativeId: 'initiativeId' in item ? item.initiativeId : null,
          projectIds: [...item.projectIds],
          functionalAreas: item.functionalAreas.map((a) => ({ ...a })),
          severity: 'severity' in item ? item.severity : null,
          changeRequestIds: this.linksOfOne(item.id)
            .filter((link) => !scope || scope.repositoryIds.includes(link.repositoryId))
            .map((link) => link.changeRequestId),
          createdBy: { ...item.createdBy },
          createdAt: item.createdAt,
          updatedAt: item.updatedAt,
        }),
      );
  }

  async epicsOf(
    customerId: string,
    initiativeId: string,
    viewer: Viewer,
  ): Promise<WorkItemRefRow[]> {
    const scope = await workVisibility(viewer, customerId);
    return [...this.items.values()]
      .filter(
        (item) =>
          item.customerId === customerId &&
          visibleWork(scope, item) &&
          'initiativeId' in item &&
          item.initiativeId === initiativeId,
      )
      .toSorted(newestFirst)
      .map((item) => refOf(item));
  }

  // ── change requests and an Epic's plan ──

  async link(
    workItemId: string,
    input: LinkChangeRequestInput,
    viewer: Viewer,
    options: LinkOptions = {},
  ): Promise<StoredLink> {
    const scope = await workVisibility(viewer);
    const item = this.items.get(workItemId);
    if (item === undefined || !visibleWork(scope, item)) throw noWorkItem();
    if (
      options.expectedUpdatedAt !== undefined &&
      item.updatedAt.getTime() !== options.expectedUpdatedAt.getTime()
    ) {
      throw new StaleWorkItemError(structuredClone(item));
    }
    const existing = this.links.get(input.changeRequestId) ?? null;
    const holder = existing === null ? undefined : this.items.get(existing.workItemId);
    const decision = decideLink(
      item,
      input,
      existing,
      holder === undefined || !visibleWork(scope, holder) ? null : linkedOf(holder),
      this.linksOfOne(workItemId),
    );
    if (decision.kind === 'existing') return structuredClone(this.withAfter(decision.link));
    const link: StoredLink = {
      workItemId,
      changeRequestId: input.changeRequestId,
      repositoryId: input.repositoryId,
      position: decision.position,
      covers: input.covers.map((line) => ({ id: line.id, text: line.text })),
      after: decision.after,
      source: { feature: input.source.feature, id: input.source.id },
      planVersion: null,
      createdAt: new Date(),
    };
    this.links.set(link.changeRequestId, link);
    const now = new Date();
    for (const afterId of decision.after) {
      if (this.crOrderRow(link.changeRequestId, afterId) !== undefined) continue;
      this.changeRequestOrderRows.push({
        changeRequestId: link.changeRequestId,
        afterId,
        note: null,
        source: orderSourceOf(input.source.feature),
        createdBy: null,
        createdAt: now,
        updatedAt: now,
      });
    }
    const status = statusOnLink(item.status);
    if (status !== null) {
      this.keep({ ...item, status, updatedAt: nextVersion(item.updatedAt) }, item);
    }
    const latest = this.latest(workItemId);
    if (options.placeInPlan === true && latest !== null) {
      const placed = placeInPlan(latest.plan, link.changeRequestId, decision.after);
      if (placed !== null) this.addPlan(workItemId, placed, input.source);
    }
    return structuredClone(link);
  }

  async linksOf(workItemIds: readonly string[], viewer: Viewer): Promise<StoredLink[]> {
    const scope = await workVisibility(viewer);
    return workItemIds
      .filter((id) => this.canRead(id, scope))
      .toSorted(byId)
      .flatMap((id) => this.linksOfOne(id))
      .filter((link) => !scope || scope.repositoryIds.includes(link.repositoryId))
      .map((link) => structuredClone(link));
  }

  async canReadChain(changeRequestId: string, viewer: Viewer): Promise<boolean> {
    const scope = await workVisibility(viewer);
    const link = this.links.get(changeRequestId);
    if (!scope || !link) return true;
    return (
      scope.repositoryIds.includes(link.repositoryId) &&
      this.canRead(link.workItemId, scope) &&
      this.workItemOrderRows.every(
        (row) => row.workItemId !== link.workItemId || this.canRead(row.afterWorkItemId, scope),
      )
    );
  }

  async workItemsOfChangeRequests(
    changeRequestIds: readonly string[],
    viewer: Viewer,
  ): Promise<Map<string, LinkedWorkItem>> {
    const scope = await workVisibility(viewer);
    const out = new Map<string, LinkedWorkItem>();
    for (const id of changeRequestIds) {
      const link = this.links.get(id);
      const item = link === undefined ? undefined : this.items.get(link.workItemId);
      if (
        item !== undefined &&
        visibleWork(scope, item) &&
        (!scope || (link && scope.repositoryIds.includes(link.repositoryId)))
      )
        out.set(id, linkedOf(item));
    }
    return out;
  }

  async unlink(workItemId: string, changeRequestId: string): Promise<void> {
    if (!this.items.has(workItemId)) throw noWorkItem();
    const dependents = this.changeRequestOrderRows
      .filter((row) => row.afterId === changeRequestId)
      .map((row) => row.changeRequestId);
    const link = decideUnlink(this.linksOfOne(workItemId), changeRequestId, dependents);
    this.links.delete(link.changeRequestId);
    this.removeWhere(this.changeRequestOrderRows, (row) => row.changeRequestId === changeRequestId);
    const latest = this.latest(workItemId);
    const without = latest === null ? null : withoutInPlan(latest.plan, changeRequestId);
    if (without !== null) this.addPlan(workItemId, without, link.source);
  }

  async recordPlan(
    workItemId: string,
    plan: StoredEpicPlan,
    source: LinkSource,
  ): Promise<StoredPlan> {
    const item = this.items.get(workItemId);
    if (item === undefined) throw noWorkItem();
    checkPlan(item, plan, this.linksOfOne(workItemId));
    return structuredClone(this.addPlan(workItemId, plan, source));
  }

  async latestPlan(workItemId: string): Promise<StoredPlan | null> {
    const latest = this.latest(workItemId);
    return latest === null ? null : structuredClone(latest);
  }

  async latestPlans(workItemIds: readonly string[]): Promise<Map<string, StoredPlan>> {
    const out = new Map<string, StoredPlan>();
    for (const id of workItemIds) {
      const latest = this.latest(id);
      if (latest !== null) out.set(id, structuredClone(latest));
    }
    return out;
  }

  // ── the chain (stage 4, 7a) ──

  async putChangeRequestOrder(
    customerId: string,
    row: ChangeRequestOrderWrite,
  ): Promise<StoredChangeRequestOrder> {
    const existing = this.crOrderRow(row.changeRequestId, row.afterId);
    if (existing !== undefined) {
      existing.note = row.note;
      existing.updatedAt = new Date();
      return structuredClone(existing);
    }
    checkNoCycle(this.graphOf(customerId), {
      kind: 'change_request',
      changeRequestId: row.changeRequestId,
      afterId: row.afterId,
    });
    const now = new Date();
    const stored: StoredChangeRequestOrder = {
      changeRequestId: row.changeRequestId,
      afterId: row.afterId,
      note: row.note,
      source: row.source,
      createdBy: row.by,
      createdAt: now,
      updatedAt: now,
    };
    this.changeRequestOrderRows.push(stored);
    this.placeInEpic(row.changeRequestId);
    return structuredClone(stored);
  }

  async removeChangeRequestOrder(
    _customerId: string,
    changeRequestId: string,
    afterId: string,
  ): Promise<void> {
    const removed = this.removeWhere(
      this.changeRequestOrderRows,
      (row) => row.changeRequestId === changeRequestId && row.afterId === afterId,
    );
    if (removed === 0) throw noSuchOrder();
    this.placeInEpic(changeRequestId);
  }

  async putWorkItemOrder(
    customerId: string,
    row: WorkItemOrderWrite,
  ): Promise<StoredWorkItemOrder> {
    const existing = this.workItemOrderRows.find(
      (r) => r.workItemId === row.workItemId && r.afterWorkItemId === row.afterWorkItemId,
    );
    if (existing !== undefined) {
      existing.note = row.note;
      existing.updatedAt = new Date();
      return structuredClone(existing);
    }
    checkNoCycle(this.graphOf(customerId), {
      kind: 'work_item',
      workItemId: row.workItemId,
      afterWorkItemId: row.afterWorkItemId,
    });
    const now = new Date();
    const stored: StoredWorkItemOrder = {
      workItemId: row.workItemId,
      afterWorkItemId: row.afterWorkItemId,
      note: row.note,
      createdBy: row.by,
      createdAt: now,
      updatedAt: now,
    };
    this.workItemOrderRows.push(stored);
    return structuredClone(stored);
  }

  async removeWorkItemOrder(
    _customerId: string,
    workItemId: string,
    afterWorkItemId: string,
  ): Promise<void> {
    const removed = this.removeWhere(
      this.workItemOrderRows,
      (row) => row.workItemId === workItemId && row.afterWorkItemId === afterWorkItemId,
    );
    if (removed === 0) throw noSuchOrder();
  }

  async changeRequestOrder(query: OrderQuery): Promise<StoredChangeRequestOrder[]> {
    return this.changeRequestOrderRows
      .filter((row) => matches(query, row.changeRequestId, row.afterId))
      .map((row) => structuredClone(row));
  }

  async plansOf(workItemIds: readonly string[]): Promise<StoredPlan[]> {
    return workItemIds.flatMap((id) => (this.plans.get(id) ?? []).map((p) => structuredClone(p)));
  }

  async restateLink(
    customerId: string,
    changeRequestId: string,
    restated: { covers: DoneWhenRef[]; after: string[]; planVersion: number },
  ): Promise<void> {
    const link = this.links.get(changeRequestId);
    if (link === undefined) throw new WorkItemLinkRefusedError('NOT_LINKED', 'It is not linked.');
    this.links.set(changeRequestId, {
      ...link,
      covers: restated.covers.map((line) => ({ id: line.id, text: line.text })),
      planVersion: restated.planVersion,
    });
    this.removeWhere(
      this.changeRequestOrderRows,
      (row) => row.changeRequestId === changeRequestId && row.source === 'plan',
    );
    const now = new Date();
    for (const afterId of new Set(restated.after)) {
      if (this.crOrderRow(changeRequestId, afterId) !== undefined) continue;
      checkNoCycle(this.graphOf(customerId), { kind: 'change_request', changeRequestId, afterId });
      this.changeRequestOrderRows.push({
        changeRequestId,
        afterId,
        note: null,
        source: 'plan',
        createdBy: null,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  async recordPlanVersion(changeRequestId: string, version: number): Promise<void> {
    const link = this.links.get(changeRequestId);
    if (link !== undefined) this.links.set(changeRequestId, { ...link, planVersion: version });
  }

  async workItemOrder(query: OrderQuery, viewer: Viewer): Promise<StoredWorkItemOrder[]> {
    const scope = await workVisibility(viewer);
    return this.workItemOrderRows
      .filter(
        (row) =>
          matches(query, row.workItemId, row.afterWorkItemId) &&
          this.canRead(row.workItemId, scope) &&
          this.canRead(row.afterWorkItemId, scope),
      )
      .map((row) => structuredClone(row));
  }

  async convertToEpic(
    customerId: string,
    id: string,
    change: EpicConversion,
    expectedUpdatedAt: Date,
    dropLinks: readonly string[] = [],
  ): Promise<WorkItem> {
    const current = this.current(customerId, id, expectedUpdatedAt);
    this.dropLinks(id, dropLinks);
    const epic = assembleWorkItem(
      'epic',
      {
        id: current.id,
        clientId: current.clientId,
        customerId: current.customerId,
        number: current.number,
        title: current.title,
        description: change.description,
        acceptanceCriteria: change.acceptanceCriteria,
        // An Epic takes none: the conversion moved it into the description.
        guidance: null,
        status: current.status,
        cancelReason: current.cancelReason,
        duplicateOfId: current.duplicateOfId,
        reporter: current.reporter,
        projectIds: change.projectIds.toSorted(byId),
        functionalAreas: current.functionalAreas.map((area) => ({ ...area })),
        createdBy: current.createdBy,
        createdAt: current.createdAt,
        updatedAt: nextVersion(current.updatedAt),
      },
      null,
      { outOfScope: null },
    );
    return structuredClone(this.put(current, epic));
  }

  // A write over `current`: its `reopenedAt` carried, or set when the write reopens it
  // (`reopenedAtOf`), as the Prisma store's trigger does whatever the write.
  private keep(next: WorkItem, previous: WorkItem | null): void {
    const completedAt = completedAtOf(
      previous && {
        status: previous.status,
        completedAt: this.completions.get(previous.id) ?? null,
      },
      next,
    );
    if (completedAt === null) this.completions.delete(next.id);
    else this.completions.set(next.id, completedAt);
    this.items.set(next.id, next);
  }

  private windowed(customerId: string, window: WorkWindow, scope: Scope): CompletedWorkItem[] {
    return [...this.items.values()]
      .filter(
        (item) =>
          item.customerId === customerId &&
          window.kinds.includes(item.kind) &&
          item.projectIds.some((id) => window.projectIds.includes(id)) &&
          visibleWork(scope, item),
      )
      .map((item) => ({
        item: this.copyVisible(item, scope),
        completedAt: this.completions.get(item.id) ?? null,
      }));
  }

  async listCurrent(
    customerId: string,
    window: WorkWindow & { completedSince: Date },
    viewer: Viewer,
  ): Promise<CompletedWorkItem[]> {
    const scope = await workVisibility(viewer, customerId);
    return this.windowed(customerId, window, scope)
      .filter(
        ({ completedAt }) =>
          completedAt === null || completedAt.getTime() >= window.completedSince.getTime(),
      )
      .toSorted((a, b) => b.item.number - a.item.number);
  }

  async listCompletedBefore(
    customerId: string,
    window: WorkWindow & { before: CompletionCursor; limit: number },
    viewer: Viewer,
  ): Promise<CompletedWorkItem[]> {
    const scope = await workVisibility(viewer, customerId);
    const { before } = window;
    return this.windowed(customerId, window, scope)
      .filter(({ item, completedAt }) => {
        if (completedAt === null) return false;
        const at = completedAt.getTime();
        const cut = before.completedAt.getTime();
        return at < cut || (at === cut && item.id < before.id);
      })
      .toSorted(
        (a, b) =>
          (b.completedAt?.getTime() ?? 0) - (a.completedAt?.getTime() ?? 0) ||
          b.item.id.localeCompare(a.item.id),
      )
      .slice(0, window.limit);
  }

  async findCompleted(
    customerId: string,
    id: string,
    viewer: Viewer,
  ): Promise<CompletedWorkItem | null> {
    const item = await this.findById(customerId, id, viewer);
    return item && { item, completedAt: this.completions.get(id) ?? null };
  }

  private put(current: WorkItem, next: WorkItem): WorkItem {
    const stored: WorkItem = { ...next };
    const reopenedAt = reopenedAtOf(current, next);
    if (reopenedAt === undefined) delete stored.reopenedAt;
    else stored.reopenedAt = reopenedAt;
    this.keep(stored, current);
    return stored;
  }

  // Its links in position order, each with what its CR comes after.
  private linksOfOne(workItemId: string): StoredLink[] {
    return [...this.links.values()]
      .filter((link) => link.workItemId === workItemId)
      .toSorted((a, b) => a.position - b.position)
      .map((link) => this.withAfter(link));
  }

  private withAfter(link: StoredLink): StoredLink {
    return {
      ...link,
      after: this.changeRequestOrderRows
        .filter((row) => row.changeRequestId === link.changeRequestId)
        .map((row) => row.afterId),
    };
  }

  private crOrderRow(
    changeRequestId: string,
    afterId: string,
  ): StoredChangeRequestOrder | undefined {
    return this.changeRequestOrderRows.find(
      (row) => row.changeRequestId === changeRequestId && row.afterId === afterId,
    );
  }

  private removeWhere<T>(rows: T[], drop: (row: T) => boolean): number {
    let removed = 0;
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows.at(i);
      if (row !== undefined && drop(row)) {
        rows.splice(i, 1);
        removed++;
      }
    }
    return removed;
  }

  private graphOf(customerId: string): OrderGraph {
    const workItemIds = [...this.items.values()]
      .filter((item) => item.customerId === customerId)
      .map((item) => item.id);
    const ids = new Set(workItemIds);
    const links = [...this.links.values()]
      .filter((link) => ids.has(link.workItemId))
      .map((link) => ({ changeRequestId: link.changeRequestId, workItemId: link.workItemId }));
    const linked = new Set(links.map((link) => link.changeRequestId));
    return {
      changeRequestOrder: this.changeRequestOrderRows.filter((row) =>
        linked.has(row.changeRequestId),
      ),
      workItemOrder: this.workItemOrderRows.filter((row) => ids.has(row.workItemId)),
      links,
      workItemIds,
    };
  }

  // A CR of an Epic with a plan: the plan places it after everything it comes after.
  private placeInEpic(changeRequestId: string): void {
    const link = this.links.get(changeRequestId);
    if (link === undefined) return;
    const latest = this.latest(link.workItemId);
    if (latest === null) return;
    const placed = placeInPlan(latest.plan, changeRequestId, this.withAfter(link).after);
    if (placed !== null) this.addPlan(link.workItemId, placed, MANUAL_SOURCE);
  }

  // Drops the links of `dropLinks`, which go with the write; any other link of
  // the work item refuses it, as the foreign key's RESTRICT does.
  private dropLinks(workItemId: string, dropLinks: readonly string[]): void {
    const links = this.linksOfOne(workItemId);
    const kept = links.filter((link) => !dropLinks.includes(link.changeRequestId));
    if (kept.length > 0) throw new WorkItemHasLinksError(kept.map((link) => link.changeRequestId));
    for (const link of links) this.links.delete(link.changeRequestId);
    const dropped = new Set(links.map((link) => link.changeRequestId));
    this.removeWhere(this.changeRequestOrderRows, (row) => dropped.has(row.changeRequestId));
  }

  private latest(workItemId: string): StoredPlan | null {
    return this.plans.get(workItemId)?.at(-1) ?? null;
  }

  private addPlan(workItemId: string, plan: StoredEpicPlan, source: LinkSource): StoredPlan {
    const versions = this.plans.get(workItemId) ?? [];
    const stored: StoredPlan = {
      workItemId,
      version: (versions.at(-1)?.version ?? 0) + 1,
      plan: structuredClone(plan),
      source: { feature: source.feature, id: source.id },
      createdAt: new Date(),
    };
    this.plans.set(workItemId, [...versions, stored]);
    return stored;
  }

  // The stored work item a write may change, or the reason it may not.
  private current(customerId: string, id: string, expectedUpdatedAt: Date): WorkItem {
    const current = this.items.get(id);
    if (current?.customerId !== customerId) throw new WorkItemNotFoundError(id);
    if (current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
      throw new StaleWorkItemError(structuredClone(current));
    }
    return current;
  }
}
