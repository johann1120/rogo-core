import {
  type WorkItemCreateOperation,
  WorkItemOperationMismatch,
  workItemCreateSnapshot,
  workItemFromCreateSnapshot,
} from '../../../../core/work-items/create-receipts.js';
// Work items in Postgres, schema `work_tracking`
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 1).
//
// This store writes the shared row, its projects and its functional areas, and
// hands the kind's own fields to that kind's fields store (`kind-fields.ts`),
// in one transaction. It never names a kind: what differs by kind is in the
// fields stores and in `kinds.ts`.
//
// Numbers come from `work_tracking.counters`, one row per customer, taken with
// an upsert inside the create transaction. The row lock serialises concurrent
// creates, so there is no serialization failure to retry.
//
// A work item's change requests and an Epic's plan (stage 2, chunk 4d) are
// written the same way: each write takes the work item's row lock (`SELECT …
// FOR UPDATE`), reads the links, asks the rules in `links.ts` what to write,
// and writes it, so links to one work item take their positions one at a
// time. Two links of one CR to different work items meet the unique key on
// `change_request_id`; the second reads again and is refused as the rules say.
//
// The chain (stage 4, 7a): what a CR comes after is `change_request_order`, a
// work item's `work_item_order`. Each order write locks the customer (its row
// of `counters`, the lock creates already take), reads the customer's graph
// and asks `order.ts` whether the row closes a cycle, so two writes that would
// close one together are taken one at a time.

import type { Prisma, PrismaClient } from '@prisma/client';
import {
  type CrStatus,
  cancelReasonSchema,
  doneWhenLineSchema,
  type StoredEpicPlan,
  storedEpicPlanSchema,
  type WorkItemInput,
  type WorkItemKind,
  workItemKindSchema,
  workItemStatusSchema,
} from '@rogo/api-schemas';
import { z } from 'zod';

import {
  type CrProgressProjection,
  statusOfCrProjection,
} from '../../../../../change-requests/core/ports/CrStateReader.port.js';
import type { VisibleOrgIds } from '../../../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../../../../shared/core/domain/access-scope.js';
import { type Actor, actorId } from '../../../../../shared/core/domain/actor.js';
import {
  type RequestEdit,
  requireEditableRequest,
} from '../../../../core/ports/RequestWrites.port.js';
import {
  type DoneWhenRef,
  type LinkChangeRequestInput,
  type LinkedWorkItem,
  type LinkSource,
  WorkItemLinkRefusedError,
} from '../../../../core/ports/WorkItemChangeRequests.port.js';
import { attachmentRefusalError } from '../../../../core/work-items/attachments.js';
import {
  type CompletionFacts,
  completionDrift,
  completionFactsOf,
} from '../../../../core/work-items/completion.js';
import {
  ChainRefusedError,
  ComesBeforeOthersError,
  HasDuplicatesError,
  StaleWorkItemError,
  WorkItemHasLinksError,
  WorkItemNotFoundError,
} from '../../../../core/work-items/errors.js';
import { displayNumber } from '../../../../core/work-items/kinds.js';
import {
  checkPlan,
  decideLink,
  decideUnlink,
  type LinkTarget,
  MANUAL_SOURCE,
  placeInPlan,
  type StoredLink,
  type StoredPlan,
  statusOnLink,
  withoutInPlan,
} from '../../../../core/work-items/links.js';
import { buildWorkItemList } from '../../../../core/work-items/list.js';
import {
  checkNoCycle,
  type OrderGraph,
  orderSourceOf,
  type StoredChangeRequestOrder,
  type StoredWorkItemOrder,
} from '../../../../core/work-items/order.js';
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
} from '../../../../core/work-items/ports/WorkItemStore.port.js';
import { nextVersion } from '../../../../core/work-items/store-rules.js';
import type {
  CreatedBy,
  WorkItem,
  WorkItemListPage,
  WorkItemListQuery,
  WorkItemListSource,
  WorkItemRefRow,
  WorkItemShared,
} from '../../../../core/work-items/types.js';
import { visibleReferences, workVisibility } from '../../../../core/work-items/visibility.js';
import {
  assembleWorkItem,
  ownFieldsOf,
  type SharedWrite,
  sharedWriteOf,
} from '../../../../core/work-items/work-item-fields.js';
import type { KindFieldsStore, KindFieldsStores, ListFields, Tx } from './kind-fields.js';

const INCLUDE = {
  projects: { select: { projectId: true }, orderBy: { projectId: 'asc' } },
  functionalAreas: {
    select: { repositoryId: true, functionalAreaId: true },
    orderBy: { position: 'asc' },
  },
} as const;

function readableItems(scope: VisibleOrgIds | undefined): Prisma.WorkItemWhereInput {
  if (scope === undefined) return {};
  return {
    OR: [
      ...scope.customerIds.map((customerId) => ({
        customerId,
        projects: {
          every: {
            projectId: {
              in: scope.projects.filter((p) => p.customerId === customerId).map((p) => p.id),
            },
          },
        },
      })),
      ...scope.projects
        .filter((p) => !scope.customerIds.includes(p.customerId))
        .map(({ id, customerId }) => ({
          customerId,
          projects: { some: { projectId: id }, every: { projectId: id } },
        })),
    ],
  };
}

function windowWhere(window: WorkWindow): Prisma.WorkItemWhereInput {
  return {
    kind: { in: [...window.kinds] },
    projects: { some: { projectId: { in: [...window.projectIds] } } },
  };
}

function readableRepositories(scope: VisibleOrgIds | undefined) {
  return scope === undefined ? {} : { repositoryId: { in: scope.repositoryIds } };
}

async function visibleRows(
  tx: Tx,
  scope: VisibleOrgIds | undefined,
  query: Prisma.WorkItemWhereInput,
  page: Pick<Prisma.WorkItemFindManyArgs, 'orderBy' | 'take'> = {},
): Promise<SharedRow[]> {
  const where = { ...query, ...readableItems(scope) };
  if (!scope) return tx.workItem.findMany({ where, include: INCLUDE, ...page });
  const rows = await tx.workItem.findMany({
    where,
    ...page,
    include: {
      ...INCLUDE,
      functionalAreas: { ...INCLUDE.functionalAreas, where: readableRepositories(scope) },
    },
  });
  const known = new Set(rows.map((row) => row.id));
  const related = new Set(
    rows
      .flatMap((row) => [row.initiativeId, row.duplicateOfId])
      .filter((id): id is string => id !== null && !known.has(id)),
  );
  if (related.size > 0) {
    const refs = await tx.workItem.findMany({
      where: { ...readableItems(scope), id: { in: [...related] } },
      select: { id: true },
    });
    for (const ref of refs) known.add(ref.id);
  }
  return rows.map((row) => visibleReferences(row, (id) => known.has(id)));
}

interface SharedRow {
  id: string;
  clientId: string;
  customerId: string;
  kind: string;
  number: number;
  initiativeId: string | null;
  title: string;
  description: string;
  acceptanceCriteria: string | null;
  guidance: string | null;
  status: string;
  cancelReason: string | null;
  duplicateOfId: string | null;
  reporter: string | null;
  createdBy: string | null;
  createdByKind: string;
  createdBySystemId: string | null;
  createdAt: Date;
  updatedAt: Date;
  reopenedAt: Date | null;
  completedAt: Date | null;
  projects: { projectId: string }[];
  functionalAreas: { repositoryId: string; functionalAreaId: string }[];
}

function sharedOf(row: SharedRow): WorkItemShared {
  return {
    id: row.id,
    clientId: row.clientId,
    customerId: row.customerId,
    number: row.number,
    title: row.title,
    description: row.description,
    acceptanceCriteria: row.acceptanceCriteria,
    guidance: row.guidance,
    status: workItemStatusSchema.parse(row.status),
    cancelReason: row.cancelReason === null ? null : cancelReasonSchema.parse(row.cancelReason),
    duplicateOfId: row.duplicateOfId,
    reporter: row.reporter,
    projectIds: row.projects.map((p) => p.projectId),
    functionalAreas: row.functionalAreas.map((a) => ({
      repositoryId: a.repositoryId,
      functionalAreaId: a.functionalAreaId,
    })),
    createdBy: createdByOfRow(row),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...(row.reopenedAt !== null && { reopenedAt: row.reopenedAt }),
  };
}

// Who created it (stage 4, 11), from its three columns. The CHECKs keep them agreeing.
function createdByOfRow(row: {
  createdBy: string | null;
  createdByKind: string;
  createdBySystemId: string | null;
}): CreatedBy {
  return row.createdByKind === 'system' && row.createdBySystemId !== null
    ? { kind: 'system', systemId: row.createdBySystemId }
    : { kind: 'person', sub: row.createdBy };
}

// And the three columns a create writes: the actor id, its kind and a system's id.
function createdByColumnsOf(by: Actor | null) {
  return {
    createdBy: by === null ? null : actorId(by),
    createdByKind: by?.kind ?? 'person',
    createdBySystemId: by?.kind === 'system' ? by.systemId : null,
  };
}

// The shared columns a write sets. Projects and functional areas are rows of
// their own, replaced whole by `writeLinks`.
function columnsOf(shared: SharedWrite): Omit<SharedWrite, 'projectIds' | 'functionalAreas'> {
  return {
    title: shared.title,
    description: shared.description,
    acceptanceCriteria: shared.acceptanceCriteria,
    guidance: shared.guidance,
    status: shared.status,
    cancelReason: shared.cancelReason,
    duplicateOfId: shared.duplicateOfId,
    reporter: shared.reporter,
    initiativeId: shared.initiativeId,
  };
}

function refOf(row: {
  id: string;
  kind: string;
  number: number;
  title: string;
  status: string;
}): WorkItemRefRow {
  return {
    id: row.id,
    kind: workItemKindSchema.parse(row.kind),
    number: row.number,
    title: row.title,
    status: workItemStatusSchema.parse(row.status),
  };
}

const REF_SELECT = { id: true, kind: true, number: true, title: true, status: true } as const;

function isForeignKeyViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2003'
  );
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002'
  );
}

const coversSchema = z.array(doneWhenLineSchema);

interface LinkRow {
  workItemId: string;
  changeRequestId: string;
  repositoryId: string;
  position: number;
  covers: Prisma.JsonValue;
  sourceFeature: string | null;
  sourceId: string | null;
  planVersion: number | null;
  createdAt: Date;
}

// A source's feature is written with every link and plan; a row written by
// hand in SQL without one reads as a person's.
function sourceOf(row: { sourceFeature: string | null; sourceId: string | null }): LinkSource {
  return { feature: row.sourceFeature ?? 'manual', id: row.sourceId };
}

// `after`: what the CR comes after, read from `change_request_order`.
function storedLinkOf(row: LinkRow, after: readonly string[]): StoredLink {
  return {
    workItemId: row.workItemId,
    changeRequestId: row.changeRequestId,
    repositoryId: row.repositoryId,
    position: row.position,
    covers: coversSchema.parse(row.covers),
    after: [...after],
    source: sourceOf(row),
    planVersion: row.planVersion,
    createdAt: row.createdAt,
  };
}

const orderSourceSchema = z.enum(['plan', 'manual']);

function storedChangeRequestOrderOf(row: {
  changeRequestId: string;
  afterId: string;
  note: string | null;
  source: string;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}): StoredChangeRequestOrder {
  return { ...row, source: orderSourceSchema.parse(row.source) };
}

function storedWorkItemOrderOf(row: StoredWorkItemOrder): StoredWorkItemOrder {
  return { ...row };
}

// The ids each CR comes after, in the order the rows were made.
async function afterOf(
  tx: Tx | PrismaClient,
  changeRequestIds: readonly string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (changeRequestIds.length === 0) return out;
  const rows = await tx.changeRequestOrder.findMany({
    where: { changeRequestId: { in: [...changeRequestIds] } },
    select: { changeRequestId: true, afterId: true },
    orderBy: [{ createdAt: 'asc' }, { afterId: 'asc' }],
  });
  for (const row of rows)
    out.set(row.changeRequestId, [...(out.get(row.changeRequestId) ?? []), row.afterId]);
  return out;
}

async function withAfter(tx: Tx | PrismaClient, rows: readonly LinkRow[]): Promise<StoredLink[]> {
  const after = await afterOf(
    tx,
    rows.map((row) => row.changeRequestId),
  );
  return rows.map((row) => storedLinkOf(row, after.get(row.changeRequestId) ?? []));
}

function storedPlanOf(row: {
  workItemId: string;
  version: number;
  plan: Prisma.JsonValue;
  sourceFeature: string | null;
  sourceId: string | null;
  createdAt: Date;
}): StoredPlan {
  return {
    workItemId: row.workItemId,
    version: row.version,
    plan: storedEpicPlanSchema.parse(row.plan),
    source: sourceOf(row),
    createdAt: row.createdAt,
  };
}

function linkedOf(row: {
  id: string;
  customerId: string;
  kind: string;
  number: number;
  title: string;
  status: string;
}): LinkedWorkItem {
  const kind = workItemKindSchema.parse(row.kind);
  return {
    id: row.id,
    customerId: row.customerId,
    kind,
    number: row.number,
    displayNumber: displayNumber(kind, row.number),
    title: row.title,
    status: workItemStatusSchema.parse(row.status),
  };
}

const LINKED_SELECT = {
  id: true,
  customerId: true,
  kind: true,
  number: true,
  title: true,
  status: true,
} as const;

// The work item a link or a plan is written on, locked for the rest of the
// transaction.
interface LockedWorkItem extends LinkTarget {
  customerId: string;
  updatedAt: Date;
}

function noSuchOrder(): ChainRefusedError {
  return new ChainRefusedError('NO_SUCH_ORDER', 'It does not come after that one.');
}

// The where of an order read: rows whose later end is one of `later`, or whose earlier end is
// one of `earlier`. Null when it asks for nothing.
function orderWhere(
  query: OrderQuery,
  laterField: string,
  earlierField: string,
): { OR: Record<string, { in: string[] }>[] } | null {
  const or = [
    ...(query.later === undefined || query.later.length === 0
      ? []
      : [{ [laterField]: { in: [...query.later] } }]),
    ...(query.earlier === undefined || query.earlier.length === 0
      ? []
      : [{ [earlierField]: { in: [...query.earlier] } }]),
  ];
  return or.length === 0 ? null : { OR: or };
}

// Lock existing CR rows in order before reading checkpoints in this transaction. The projector
// takes these same rows FOR UPDATE, so a completion cannot authorize against a moving state.
async function changeRequestStatusesIn(
  tx: Tx,
  crProgress: CrProgressIn,
  changeRequestIds: readonly string[],
): Promise<Map<string, CrStatus>> {
  if (changeRequestIds.length === 0) return new Map();
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM change_requests.change_requests
    WHERE id = ANY(${[...changeRequestIds]}::uuid[])
    ORDER BY id FOR SHARE`;
  // Each one's progress, from its CR store document (one-cr-store 8.6, read through the store's
  // adapter in this transaction: 10.1).
  const byId = await crProgress(
    tx,
    rows.map((row) => row.id),
  );
  return new Map(rows.map(({ id }) => [id, statusOfCrProjection(id, byId.get(id))]));
}

// The work items' attached files, written in the save's transaction
// (_plans/target-chat-and-attachments.md, 2.4): the attachments store's own rows, reached through
// what the composition root hands in. Without it a save keeps no links.
export interface WorkItemAttachmentLinks {
  write(
    tx: Prisma.TransactionClient,
    customerId: string,
    workItemId: string,
    plan: AttachmentPlan,
  ): Promise<AttachmentLinkRefusal | null>;
  removeAll(tx: Prisma.TransactionClient, workItemId: string): Promise<void>;
}

// Each change request's stored progress, read in the caller's transaction: the CR store's
// (`progressOfIn`), handed in by the composition root (one-cr-store 10.1) — work tracking reaches
// the CR store's adapter only through what it is given.
export type CrProgressIn = (
  tx: Prisma.TransactionClient,
  changeRequestIds: readonly string[],
) => Promise<Map<string, CrProgressProjection>>;

export class PrismaWorkItemStore implements IWorkItemStore {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly kindFields: KindFieldsStores,
    private readonly crProgress: CrProgressIn,
    private readonly attachmentLinks?: WorkItemAttachmentLinks,
  ) {}

  private async linkAttachments(
    tx: Prisma.TransactionClient,
    customerId: string,
    workItemId: string,
    plan: AttachmentPlan | undefined,
  ): Promise<void> {
    if (plan === undefined || this.attachmentLinks === undefined) return;
    const refusal = await this.attachmentLinks.write(tx, customerId, workItemId, plan);
    if (refusal !== null) throw attachmentRefusalError(refusal);
  }

  async creationOperationId(customerId: string, workItemId: string) {
    const receipt = await this.prisma.workItemCreateReceipt.findFirst({
      where: { customerId, workItemId },
      select: { opId: true },
    });
    return receipt?.opId ?? null;
  }

  async replayCreate(
    customerId: string,
    operation: WorkItemCreateOperation,
  ): Promise<WorkItem | null> {
    const receipt = await this.prisma.workItemCreateReceipt.findUnique({
      where: { customerId_opId: { customerId, opId: operation.opId } },
    });
    if (receipt === null) return null;
    if (receipt.payloadDigest !== operation.payloadDigest) throw new WorkItemOperationMismatch();
    return workItemFromCreateSnapshot(receipt.answer);
  }

  async create(
    input: WorkItemInput,
    by: Actor | null,
    attachments?: AttachmentPlan,
    operation?: WorkItemCreateOperation,
  ): Promise<WorkItem> {
    return this.prisma.$transaction(async (tx) => {
      if (operation !== undefined) {
        const lockKey = `work-item-create:${input.customerId}`;
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey},0))::text`;
        const receipt = await tx.workItemCreateReceipt.findUnique({
          where: { customerId_opId: { customerId: input.customerId, opId: operation.opId } },
        });
        if (receipt !== null) {
          if (receipt.payloadDigest !== operation.payloadDigest)
            throw new WorkItemOperationMismatch();
          return workItemFromCreateSnapshot(receipt.answer);
        }
      }
      const [counter] = await tx.$queryRaw<{ last: number }[]>`
        INSERT INTO work_tracking.counters (customer_id, last)
        VALUES (${input.customerId}::uuid, 1)
        ON CONFLICT (customer_id) DO UPDATE SET last = work_tracking.counters.last + 1
        RETURNING last`;
      if (counter === undefined) throw new Error('work_item_counters returned no number');
      const shared = sharedWriteOf(input);
      const now = new Date();
      const row = await tx.workItem.create({
        data: {
          clientId: input.clientId,
          customerId: input.customerId,
          kind: input.kind,
          number: counter.last,
          ...columnsOf(shared),
          ...createdByColumnsOf(by),
          createdAt: now,
          updatedAt: now,
        },
        select: { id: true },
      });
      await this.writeLinks(tx, row.id, shared);
      await this.fieldsOf(input.kind).write(tx, row.id, ownFieldsOf(input));
      await this.linkAttachments(tx, input.customerId, row.id, attachments);
      const item = await this.read(tx, input.customerId, row.id);
      if (operation !== undefined)
        await tx.workItemCreateReceipt.create({
          data: {
            customerId: input.customerId,
            opId: operation.opId,
            workItemId: item.id,
            payloadDigest: operation.payloadDigest,
            answer: workItemCreateSnapshot(item),
          },
        });
      return item;
    });
  }

  async findById(customerId: string, id: string, viewer: Viewer): Promise<WorkItem | null> {
    const [item] = await this.findByIds(customerId, viewer, [id]);
    return item ?? null;
  }

  // One read of the shared rows, then one of each kind's own rows that has any.
  async findByIds(
    customerId: string,
    viewer: Viewer,
    ids?: readonly string[],
  ): Promise<WorkItem[]> {
    if (ids?.length === 0) return [];
    const scope = await workVisibility(viewer, customerId);
    const where = { customerId, ...(ids !== undefined && { id: { in: [...ids] } }) };
    return this.prisma.$transaction(async (tx) =>
      this.assemble(tx, await visibleRows(tx, scope, where)),
    );
  }

  private async assemble(tx: Tx, rows: readonly SharedRow[]): Promise<WorkItem[]> {
    const own = new Map<string, Record<string, unknown>>();
    for (const kind of workItemKindSchema.options) {
      const ofKind = rows.filter((row) => row.kind === kind).map((row) => row.id);
      if (ofKind.length === 0) continue;
      for (const [id, fields] of await this.fieldsOf(kind).readMany(tx, ofKind)) {
        own.set(id, fields);
      }
    }
    return rows.flatMap((row) => {
      const fields = own.get(row.id);
      if (fields === undefined) return [];
      const kind = workItemKindSchema.parse(row.kind);
      return [assembleWorkItem(kind, sharedOf(row), row.initiativeId, fields)];
    });
  }

  private async completed(
    customerId: string,
    where: Prisma.WorkItemWhereInput,
    viewer: Viewer,
    page?: Pick<Prisma.WorkItemFindManyArgs, 'orderBy' | 'take'>,
  ): Promise<CompletedWorkItem[]> {
    const scope = await workVisibility(viewer, customerId);
    return this.prisma.$transaction(async (tx) => {
      const rows = await visibleRows(tx, scope, { customerId, ...where }, page);
      const completedAt = new Map(rows.map((row) => [row.id, row.completedAt]));
      const items = await this.assemble(tx, rows);
      return items.map((item) => ({ item, completedAt: completedAt.get(item.id) ?? null }));
    });
  }

  listCurrent(
    customerId: string,
    window: WorkWindow & { completedSince: Date },
    viewer: Viewer,
  ): Promise<CompletedWorkItem[]> {
    return this.completed(
      customerId,
      {
        ...windowWhere(window),
        AND: [{ OR: [{ completedAt: null }, { completedAt: { gte: window.completedSince } }] }],
      },
      viewer,
      { orderBy: { number: 'desc' } },
    );
  }

  listCompletedBefore(
    customerId: string,
    window: WorkWindow & { before: CompletionCursor; limit: number },
    viewer: Viewer,
  ): Promise<CompletedWorkItem[]> {
    const { completedAt, id } = window.before;
    return this.completed(
      customerId,
      {
        ...windowWhere(window),
        AND: [
          { completedAt: { not: null } },
          { OR: [{ completedAt: { lt: completedAt } }, { completedAt, id: { lt: id } }] },
        ],
      },
      viewer,
      { orderBy: [{ completedAt: 'desc' }, { id: 'desc' }], take: window.limit },
    );
  }

  async findCompleted(
    customerId: string,
    id: string,
    viewer: Viewer,
  ): Promise<CompletedWorkItem | null> {
    const found = await this.completed(customerId, { id }, viewer);
    return found.at(0) ?? null;
  }

  async ownerOf(id: string): Promise<WorkItemOwner | null> {
    const row = await this.prisma.workItem.findUnique({
      where: { id },
      select: {
        customerId: true,
        kind: true,
        number: true,
        projects: { select: { projectId: true } },
      },
    });
    return row === null
      ? null
      : {
          customerId: row.customerId,
          kind: workItemKindSchema.parse(row.kind),
          number: row.number,
          projectIds: row.projects.map((project) => project.projectId),
        };
  }

  async editRequest(transaction: unknown, edit: RequestEdit): Promise<void> {
    const tx = transaction as Tx;
    const dates = new Map<string, string>();
    for (const id of [...edit.ids].toSorted((a, b) => a.localeCompare(b))) {
      const item = await this.lock(tx, id);
      const links = await this.linksIn(tx, id);
      requireEditableRequest(edit.customerId, item, links.length > 0);
      dates.set(id, item.updatedAt.toISOString());
    }
    edit.check(dates);
    for (const id of edit.ids) {
      const content = edit.ids.length === 1 ? { title: edit.title, description: edit.text } : {};
      await tx.workItem.update({ where: { id }, data: { ...content, updatedAt: new Date() } });
    }
  }

  async update(
    customerId: string,
    id: string,
    input: WorkItemInput,
    expectedUpdatedAt: Date,
    attachments?: AttachmentPlan,
  ): Promise<WorkItem> {
    return this.prisma.$transaction(async (tx) => {
      const kind = await this.claim(tx, customerId, id, expectedUpdatedAt, (next) => ({
        ...columnsOf(sharedWriteOf(input)),
        updatedAt: next,
      }));
      await this.writeLinks(tx, id, sharedWriteOf(input));
      // The kind never changes: the stored one picks the fields store.
      await this.fieldsOf(kind).write(tx, id, ownFieldsOf({ ...input, kind } as WorkItemInput));
      await this.linkAttachments(tx, customerId, id, attachments);
      return this.read(tx, customerId, id);
    });
  }

  async setStatus(
    customerId: string,
    id: string,
    change: WorkItemStatusChange,
    expectedUpdatedAt: Date,
  ): Promise<WorkItem> {
    return this.prisma.$transaction(async (tx) => {
      await this.claim(tx, customerId, id, expectedUpdatedAt, (next) => ({
        status: change.status,
        cancelReason: change.cancelReason,
        duplicateOfId: change.duplicateOfId,
        updatedAt: next,
      }));
      return this.read(tx, customerId, id);
    });
  }

  // One transaction: the row lock first, so a link, an edit or a status write of the work item
  // waits for it or it for them; then the work item whole, its links and its CRs' statuses (held
  // for share: a CR's restart waits for the commit), and the write only when nothing moved.
  async completeIfStill(
    customerId: string,
    id: string,
    expected: CompletionFacts,
  ): Promise<GuardedCompletion> {
    return this.prisma.$transaction(async (tx) => {
      const exists = await tx.workItem.findFirst({
        where: { id, customerId },
        select: { id: true },
      });
      if (exists === null) throw new WorkItemNotFoundError(id);
      await this.lock(tx, id);
      const item = await this.read(tx, customerId, id);
      const links = await this.linksIn(tx, id);
      const statuses = await changeRequestStatusesIn(
        tx,
        this.crProgress,
        links.map((link) => link.changeRequestId),
      );
      const current = completionFactsOf(item, links, statuses);
      const moved = completionDrift(expected, current);
      if (moved.length > 0) return { completed: false, moved, current };
      await this.claim(tx, customerId, id, item.updatedAt, (next) => ({
        status: 'done',
        cancelReason: null,
        duplicateOfId: null,
        updatedAt: next,
      }));
      return { completed: true, item: await this.read(tx, customerId, id) };
    });
  }

  async delete(
    customerId: string,
    id: string,
    viewer: Viewer,
    dropLinks: readonly string[] = [],
  ): Promise<void> {
    const scope = await workVisibility(viewer, customerId);
    const readable = readableItems(scope);
    const duplicatesOf = (): Promise<WorkItemRefRow[]> =>
      this.prisma.workItem
        .findMany({
          where: { duplicateOfId: id, ...readable },
          select: REF_SELECT,
          orderBy: { number: 'asc' },
        })
        .then((rows) => rows.map((row) => refOf(row)));
    const successorsOf = (): Promise<WorkItemRefRow[]> =>
      this.prisma.workItemOrder
        .findMany({
          where: { afterWorkItemId: id, ...(scope && { workItem: readable }) },
          select: { workItem: { select: REF_SELECT } },
          orderBy: { workItemId: 'asc' },
        })
        .then((rows) => rows.map((row) => refOf(row.workItem)));
    const exists = await this.prisma.workItem.findFirst({
      where: { id, customerId, ...readable },
      select: { id: true },
    });
    if (exists === null) throw new WorkItemNotFoundError(id);
    const duplicates = await duplicatesOf();
    if (duplicates.length > 0) throw new HasDuplicatesError(duplicates);
    const successors = await successorsOf();
    if (successors.length > 0) throw new ComesBeforeOthersError(successors);
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.dropLinks(tx, id, dropLinks);
        await this.attachmentLinks?.removeAll(tx, id);
        // Its projects, functional areas, own row and plans cascade; its Epics
        // stay, with no Initiative (the foreign key's SET NULL).
        await tx.workItem.delete({ where: { id } });
      });
    } catch (error) {
      // A duplicate marked, or a CR linked, between the check and the delete:
      // the foreign key's RESTRICT refuses it, and the answer is the same.
      if (!isForeignKeyViolation(error)) throw error;
      const marked = await duplicatesOf();
      if (marked.length > 0) throw new HasDuplicatesError(marked);
      const after = await successorsOf();
      if (after.length > 0) throw new ComesBeforeOthersError(after);
      const links = await this.prisma.workItemChangeRequest.findMany({
        where: { workItemId: id },
        select: { changeRequestId: true },
      });
      if (links.length > 0) throw new WorkItemHasLinksError(links.map((l) => l.changeRequestId));
      if (scope) throw new WorkItemNotFoundError(id);
      throw error;
    }
  }

  // Every work item of the customer in one read, then the list's rules
  // (`buildWorkItemList`), the same function the fake answers with.
  async list(query: WorkItemListQuery, viewer: Viewer): Promise<WorkItemListPage> {
    return buildWorkItemList(
      await this.listSources(
        query.customerId,
        viewer,
        undefined,
        query.includeContext === false ? query : undefined,
      ),
      query,
    );
  }

  async listSources(
    customerId: string,
    viewer: Viewer,
    ids?: readonly string[],
    filter?: WorkItemListQuery,
  ): Promise<WorkItemListSource[]> {
    const scope = await workVisibility(viewer, customerId);
    const where: Prisma.WorkItemWhereInput = {
      customerId,
      ...((ids !== undefined || filter?.notIn !== undefined) && {
        id: {
          ...(ids === undefined ? {} : { in: [...ids] }),
          ...(filter?.notIn === undefined ? {} : { notIn: [...filter.notIn] }),
        },
      }),
      ...(filter?.createdSince !== undefined && { createdAt: { gte: filter.createdSince } }),
      ...(filter?.projectIds !== undefined &&
        filter.projectIds.length > 0 && {
          projects: { some: { projectId: { in: [...filter.projectIds] } } },
        }),
      ...(filter?.withoutChangeRequests === true && {
        changeRequestLinks: { none: readableRepositories(scope) },
      }),
    };
    return this.prisma.$transaction(async (tx) => {
      const rows = await visibleRows(tx, scope, where);
      const links = await tx.workItemChangeRequest.findMany({
        where: { workItem: { ...where, ...readableItems(scope) }, ...readableRepositories(scope) },
        select: { workItemId: true, changeRequestId: true },
        orderBy: { position: 'asc' },
      });
      const changeRequestIds = new Map<string, string[]>();
      for (const link of links) {
        changeRequestIds.set(link.workItemId, [
          ...(changeRequestIds.get(link.workItemId) ?? []),
          link.changeRequestId,
        ]);
      }
      const listFields = new Map<string, ListFields>();
      for (const kind of workItemKindSchema.options) {
        const ofKind = rows.filter((row) => row.kind === kind).map((row) => row.id);
        if (ofKind.length === 0) continue;
        for (const [id, fields] of await this.fieldsOf(kind).listFields(tx, ofKind)) {
          listFields.set(id, fields);
        }
      }
      return rows.map((row): WorkItemListSource => {
        const shared = sharedOf(row);
        return {
          id: shared.id,
          kind: workItemKindSchema.parse(row.kind),
          number: shared.number,
          title: shared.title,
          status: shared.status,
          cancelReason: shared.cancelReason,
          duplicateOfId: shared.duplicateOfId,
          initiativeId: row.initiativeId,
          projectIds: shared.projectIds,
          functionalAreas: shared.functionalAreas,
          severity: listFields.get(row.id)?.severity ?? null,
          changeRequestIds: changeRequestIds.get(row.id) ?? [],
          createdBy: shared.createdBy,
          createdAt: shared.createdAt,
          updatedAt: shared.updatedAt,
        };
      });
    });
  }

  async epicsOf(
    customerId: string,
    initiativeId: string,
    viewer: Viewer,
  ): Promise<WorkItemRefRow[]> {
    const rows = await this.prisma.workItem.findMany({
      where: {
        customerId,
        initiativeId,
        ...readableItems(await workVisibility(viewer, customerId)),
      },
      select: REF_SELECT,
      orderBy: [{ updatedAt: 'desc' }, { number: 'desc' }],
    });
    return rows.map((row) => refOf(row));
  }

  // ── change requests and an Epic's plan ──

  async link(
    workItemId: string,
    input: LinkChangeRequestInput,
    viewer: Viewer,
    options: LinkOptions = {},
  ): Promise<StoredLink> {
    try {
      return await this.linkOnce(workItemId, input, options, viewer);
    } catch (error) {
      // The same CR linked at the same moment elsewhere: read again, and the
      // rules answer as if this one had come second.
      if (isUniqueViolation(error)) return this.linkOnce(workItemId, input, options, viewer);
      throw error;
    }
  }

  async linksOf(workItemIds: readonly string[], viewer: Viewer): Promise<StoredLink[]> {
    if (workItemIds.length === 0) return [];
    const scope = await workVisibility(viewer);
    const rows = await this.prisma.workItemChangeRequest.findMany({
      where: {
        workItemId: { in: [...workItemIds] },
        ...(scope && { workItem: readableItems(scope) }),
        ...readableRepositories(scope),
      },
      orderBy: [{ workItemId: 'asc' }, { position: 'asc' }],
    });
    return withAfter(this.prisma, rows);
  }

  async canReadChain(changeRequestId: string, viewer: Viewer): Promise<boolean> {
    const scope = await workVisibility(viewer);
    if (!scope) return true;
    const readable = readableItems(scope);
    const hidden = await this.prisma.workItemChangeRequest.findFirst({
      where: {
        changeRequestId,
        OR: [
          { repositoryId: { notIn: scope.repositoryIds } },
          { workItem: { NOT: readable } },
          { workItem: { comesAfter: { some: { afterItem: { NOT: readable } } } } },
        ],
      },
      select: { changeRequestId: true },
    });
    return hidden === null;
  }

  async workItemsOfChangeRequests(
    changeRequestIds: readonly string[],
    viewer: Viewer,
  ): Promise<Map<string, LinkedWorkItem>> {
    if (changeRequestIds.length === 0) return new Map();
    const scope = await workVisibility(viewer);
    const rows = await this.prisma.workItemChangeRequest.findMany({
      where: {
        changeRequestId: { in: [...changeRequestIds] },
        ...(scope && { workItem: readableItems(scope) }),
        ...readableRepositories(scope),
      },
      select: { changeRequestId: true, workItem: { select: LINKED_SELECT } },
    });
    return new Map(rows.map((row) => [row.changeRequestId, linkedOf(row.workItem)]));
  }

  async unlink(workItemId: string, changeRequestId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, workItemId);
      const dependents = await tx.changeRequestOrder.findMany({
        where: { afterId: changeRequestId },
        select: { changeRequestId: true },
      });
      const link = decideUnlink(
        await this.linksIn(tx, workItemId),
        changeRequestId,
        dependents.map((row) => row.changeRequestId),
      );
      await tx.workItemChangeRequest.delete({
        where: { workItemId_changeRequestId: { workItemId, changeRequestId } },
      });
      // What it came after was the chain of its work item: it goes with the link.
      await tx.changeRequestOrder.deleteMany({ where: { changeRequestId } });
      const latest = await this.latestPlanIn(tx, workItemId);
      const without = latest === null ? null : withoutInPlan(latest.plan, changeRequestId);
      if (latest !== null && without !== null) {
        await this.addPlan(tx, workItemId, latest.version + 1, without, link.source);
      }
    });
  }

  async recordPlan(
    workItemId: string,
    plan: StoredEpicPlan,
    source: LinkSource,
  ): Promise<StoredPlan> {
    return this.prisma.$transaction(async (tx) => {
      const target = await this.lock(tx, workItemId);
      checkPlan(target, plan, await this.linksIn(tx, workItemId));
      const latest = await this.latestPlanIn(tx, workItemId);
      return this.addPlan(tx, workItemId, (latest?.version ?? 0) + 1, plan, source);
    });
  }

  async latestPlan(workItemId: string): Promise<StoredPlan | null> {
    return this.latestPlanIn(this.prisma, workItemId);
  }

  // Every version of these, newest first, keeping each one's first: a plan
  // is a few versions, so there is no DISTINCT ON to reach for.
  async latestPlans(workItemIds: readonly string[]): Promise<Map<string, StoredPlan>> {
    if (workItemIds.length === 0) return new Map();
    const rows = await this.prisma.epicPlan.findMany({
      where: { workItemId: { in: [...workItemIds] } },
      orderBy: [{ workItemId: 'asc' }, { version: 'desc' }],
    });
    const out = new Map<string, StoredPlan>();
    for (const row of rows) {
      if (!out.has(row.workItemId)) out.set(row.workItemId, storedPlanOf(row));
    }
    return out;
  }

  async convertToEpic(
    customerId: string,
    id: string,
    change: EpicConversion,
    expectedUpdatedAt: Date,
    dropLinks: readonly string[] = [],
  ): Promise<WorkItem> {
    return this.prisma.$transaction(async (tx) => {
      let version = expectedUpdatedAt;
      const kind = await this.claim(tx, customerId, id, expectedUpdatedAt, (next) => {
        version = next;
        return { updatedAt: next };
      });
      await this.dropLinks(tx, id, dropLinks);
      // The old kind's row goes first: the (id, kind) foreign key of a kind's
      // row cascades a kind change, and its CHECK would refuse the new kind.
      await this.fieldsOf(kind).remove(tx, id);
      await tx.workItem.update({
        where: { id },
        data: {
          kind: 'epic',
          description: change.description,
          acceptanceCriteria: change.acceptanceCriteria,
          // An Epic takes none: the conversion moved it into the description.
          guidance: null,
          updatedAt: version,
        },
      });
      await tx.workItemProject.deleteMany({ where: { workItemId: id } });
      if (change.projectIds.length > 0) {
        await tx.workItemProject.createMany({
          data: change.projectIds.map((projectId) => ({ workItemId: id, projectId })),
        });
      }
      await this.fieldsOf('epic').write(tx, id, { outOfScope: null });
      return this.read(tx, customerId, id);
    });
  }

  // ── the chain (stage 4, 7a) ──

  async putChangeRequestOrder(
    customerId: string,
    row: ChangeRequestOrderWrite,
  ): Promise<StoredChangeRequestOrder> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockCustomer(tx, customerId);
      const key = { changeRequestId: row.changeRequestId, afterId: row.afterId };
      const existing = await tx.changeRequestOrder.findUnique({
        where: { changeRequestId_afterId: key },
      });
      if (existing !== null) {
        const edited = await tx.changeRequestOrder.update({
          where: { changeRequestId_afterId: key },
          data: { note: row.note },
        });
        return storedChangeRequestOrderOf(edited);
      }
      checkNoCycle(await this.graphIn(tx, customerId), { kind: 'change_request', ...key });
      const created = await tx.changeRequestOrder.create({
        data: { ...key, note: row.note, source: row.source, createdBy: row.by },
      });
      await this.placeInEpic(tx, row.changeRequestId);
      return storedChangeRequestOrderOf(created);
    });
  }

  async removeChangeRequestOrder(
    customerId: string,
    changeRequestId: string,
    afterId: string,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.lockCustomer(tx, customerId);
      const { count } = await tx.changeRequestOrder.deleteMany({
        where: { changeRequestId, afterId },
      });
      if (count === 0) throw noSuchOrder();
      await this.placeInEpic(tx, changeRequestId);
    });
  }

  async putWorkItemOrder(
    customerId: string,
    row: WorkItemOrderWrite,
  ): Promise<StoredWorkItemOrder> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockCustomer(tx, customerId);
      const key = { workItemId: row.workItemId, afterWorkItemId: row.afterWorkItemId };
      const existing = await tx.workItemOrder.findUnique({
        where: { workItemId_afterWorkItemId: key },
      });
      if (existing !== null) {
        return storedWorkItemOrderOf(
          await tx.workItemOrder.update({
            where: { workItemId_afterWorkItemId: key },
            data: { note: row.note },
          }),
        );
      }
      checkNoCycle(await this.graphIn(tx, customerId), { kind: 'work_item', ...key });
      return storedWorkItemOrderOf(
        await tx.workItemOrder.create({ data: { ...key, note: row.note, createdBy: row.by } }),
      );
    });
  }

  async removeWorkItemOrder(
    customerId: string,
    workItemId: string,
    afterWorkItemId: string,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.lockCustomer(tx, customerId);
      const { count } = await tx.workItemOrder.deleteMany({
        where: { workItemId, afterWorkItemId },
      });
      if (count === 0) throw noSuchOrder();
    });
  }

  async changeRequestOrder(query: OrderQuery): Promise<StoredChangeRequestOrder[]> {
    const where = orderWhere(query, 'changeRequestId', 'afterId');
    if (where === null) return [];
    const rows = await this.prisma.changeRequestOrder.findMany({
      where,
      orderBy: [{ createdAt: 'asc' }, { changeRequestId: 'asc' }, { afterId: 'asc' }],
    });
    return rows.map((row) => storedChangeRequestOrderOf(row));
  }

  async plansOf(workItemIds: readonly string[]): Promise<StoredPlan[]> {
    if (workItemIds.length === 0) return [];
    const rows = await this.prisma.epicPlan.findMany({
      where: { workItemId: { in: [...workItemIds] } },
      orderBy: [{ workItemId: 'asc' }, { version: 'asc' }],
    });
    return rows.map((row) => storedPlanOf(row));
  }

  async restateLink(
    customerId: string,
    changeRequestId: string,
    restated: { covers: DoneWhenRef[]; after: string[]; planVersion: number },
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.lockCustomer(tx, customerId);
      await tx.workItemChangeRequest.update({
        where: { changeRequestId },
        data: {
          covers: restated.covers.map((line) => ({ id: line.id, text: line.text })),
          planVersion: restated.planVersion,
        },
      });
      await tx.changeRequestOrder.deleteMany({ where: { changeRequestId, source: 'plan' } });
      for (const afterId of new Set(restated.after)) {
        const kept = await tx.changeRequestOrder.findUnique({
          where: { changeRequestId_afterId: { changeRequestId, afterId } },
        });
        if (kept !== null) continue;
        checkNoCycle(await this.graphIn(tx, customerId), {
          kind: 'change_request',
          changeRequestId,
          afterId,
        });
        await tx.changeRequestOrder.create({ data: { changeRequestId, afterId, source: 'plan' } });
      }
    });
  }

  async recordPlanVersion(changeRequestId: string, version: number): Promise<void> {
    await this.prisma.workItemChangeRequest.updateMany({
      where: { changeRequestId },
      data: { planVersion: version },
    });
  }

  async workItemOrder(query: OrderQuery, viewer: Viewer): Promise<StoredWorkItemOrder[]> {
    const where = orderWhere(query, 'workItemId', 'afterWorkItemId');
    if (where === null) return [];
    const scope = await workVisibility(viewer);
    const readable = readableItems(scope);
    const rows = await this.prisma.workItemOrder.findMany({
      where: { ...where, ...(scope && { workItem: readable, afterItem: readable }) },
      orderBy: [{ createdAt: 'asc' }, { workItemId: 'asc' }, { afterWorkItemId: 'asc' }],
    });
    return rows.map((row) => storedWorkItemOrderOf(row));
  }

  // The customer's number counter, locked until the transaction ends: every order write of the
  // customer, and every create, takes it. A customer with no work item has no row, and nothing
  // to order.
  private async lockCustomer(tx: Tx, customerId: string): Promise<void> {
    await tx.$queryRaw`SELECT last FROM work_tracking.counters
      WHERE customer_id = ${customerId}::uuid FOR UPDATE`;
  }

  // The customer's whole graph (`order.ts`), in four reads.
  private async graphIn(tx: Tx, customerId: string): Promise<OrderGraph> {
    const items = await tx.workItem.findMany({ where: { customerId }, select: { id: true } });
    const workItemIds = items.map((item) => item.id);
    const links = await tx.workItemChangeRequest.findMany({
      where: { workItemId: { in: workItemIds } },
      select: { changeRequestId: true, workItemId: true },
    });
    const workItemOrder = await tx.workItemOrder.findMany({
      where: { workItemId: { in: workItemIds } },
      select: { workItemId: true, afterWorkItemId: true },
    });
    const changeRequestOrder = await tx.changeRequestOrder.findMany({
      where: { changeRequestId: { in: links.map((link) => link.changeRequestId) } },
      select: { changeRequestId: true, afterId: true },
    });
    return { changeRequestOrder, workItemOrder, links, workItemIds };
  }

  // A CR of an Epic with a plan: the plan places it after everything it comes after in the
  // Epic, a new version when that moves it (7a, "An Epic's own order").
  private async placeInEpic(tx: Tx, changeRequestId: string): Promise<void> {
    const link = await tx.workItemChangeRequest.findUnique({ where: { changeRequestId } });
    if (link === null) return;
    const latest = await this.latestPlanIn(tx, link.workItemId);
    if (latest === null) return;
    const afters = await afterOf(tx, [changeRequestId]);
    const placed = placeInPlan(latest.plan, changeRequestId, afters.get(changeRequestId) ?? []);
    if (placed !== null) {
      await this.addPlan(tx, link.workItemId, latest.version + 1, placed, MANUAL_SOURCE);
    }
  }

  private async linkOnce(
    workItemId: string,
    input: LinkChangeRequestInput,
    options: LinkOptions,
    viewer: Viewer,
  ): Promise<StoredLink> {
    return this.prisma.$transaction(async (tx) => {
      const target = await this.lock(tx, workItemId);
      if (
        options.expectedUpdatedAt !== undefined &&
        target.updatedAt.getTime() !== options.expectedUpdatedAt.getTime()
      ) {
        throw new StaleWorkItemError(await this.read(tx, target.customerId, workItemId));
      }
      const existingRow = await tx.workItemChangeRequest.findUnique({
        where: { changeRequestId: input.changeRequestId },
      });
      const existingOwner =
        existingRow === null || existingRow.workItemId === workItemId
          ? null
          : await tx.workItem.findFirst({
              where: {
                id: existingRow.workItemId,
                ...readableItems(await workVisibility(viewer, target.customerId)),
              },
              select: LINKED_SELECT,
            });
      const existingAfters =
        existingRow === null ? null : await afterOf(tx, [existingRow.changeRequestId]);
      const existingAfter =
        existingRow === null ? [] : (existingAfters?.get(existingRow.changeRequestId) ?? []);
      const decision = decideLink(
        target,
        input,
        existingRow === null ? null : storedLinkOf(existingRow, existingAfter),
        existingOwner === null ? null : linkedOf(existingOwner),
        await this.linksIn(tx, workItemId),
      );
      if (decision.kind === 'existing') return decision.link;
      const created = await tx.workItemChangeRequest.create({
        data: {
          workItemId,
          changeRequestId: input.changeRequestId,
          repositoryId: input.repositoryId,
          position: decision.position,
          covers: input.covers.map((line) => ({ id: line.id, text: line.text })),
          sourceFeature: input.source.feature,
          sourceId: input.source.id,
        },
      });
      if (decision.after.length > 0) {
        await tx.changeRequestOrder.createMany({
          data: decision.after.map((afterId) => ({
            changeRequestId: input.changeRequestId,
            afterId,
            source: orderSourceOf(input.source.feature),
          })),
          skipDuplicates: true,
        });
      }
      const status = statusOnLink(target.status);
      if (status !== null) {
        await tx.workItem.update({
          where: { id: workItemId },
          data: { status, updatedAt: nextVersion(target.updatedAt) },
        });
      }
      const latest = options.placeInPlan === true ? await this.latestPlanIn(tx, workItemId) : null;
      const placed =
        latest === null ? null : placeInPlan(latest.plan, input.changeRequestId, decision.after);
      if (latest !== null && placed !== null) {
        await this.addPlan(tx, workItemId, latest.version + 1, placed, input.source);
      }
      return storedLinkOf(created, decision.after);
    });
  }

  // The work item's row, locked until the transaction ends.
  private async lock(tx: Tx, workItemId: string): Promise<LockedWorkItem> {
    const [row] = await tx.$queryRaw<
      { customer_id: string; kind: string; status: string; updated_at: Date }[]
    >`SELECT customer_id, kind, status, updated_at FROM work_tracking.items
      WHERE id = ${workItemId}::uuid FOR UPDATE`;
    if (row === undefined) {
      throw new WorkItemLinkRefusedError('NO_WORK_ITEM', 'No work item has this id.');
    }
    return {
      id: workItemId,
      customerId: row.customer_id,
      kind: workItemKindSchema.parse(row.kind),
      status: workItemStatusSchema.parse(row.status),
      updatedAt: row.updated_at,
    };
  }

  private async linksIn(tx: Tx, workItemId: string): Promise<StoredLink[]> {
    const rows = await tx.workItemChangeRequest.findMany({
      where: { workItemId },
      orderBy: { position: 'asc' },
    });
    return withAfter(tx, rows);
  }

  private async latestPlanIn(
    tx: Tx | PrismaClient,
    workItemId: string,
  ): Promise<StoredPlan | null> {
    const row = await tx.epicPlan.findFirst({
      where: { workItemId },
      orderBy: { version: 'desc' },
    });
    return row === null ? null : storedPlanOf(row);
  }

  private async addPlan(
    tx: Tx,
    workItemId: string,
    version: number,
    plan: StoredEpicPlan,
    source: LinkSource,
  ): Promise<StoredPlan> {
    const row = await tx.epicPlan.create({
      data: {
        workItemId,
        version,
        plan: plan as Prisma.InputJsonObject,
        sourceFeature: source.feature,
        sourceId: source.id,
      },
    });
    return storedPlanOf(row);
  }

  // Drops the links of `dropLinks`, which go with the write; any other link
  // refuses it, as the foreign key's RESTRICT would.
  private async dropLinks(tx: Tx, workItemId: string, dropLinks: readonly string[]): Promise<void> {
    const links = await tx.workItemChangeRequest.findMany({
      where: { workItemId },
      select: { changeRequestId: true },
    });
    const kept = links.filter((link) => !dropLinks.includes(link.changeRequestId));
    if (kept.length > 0) throw new WorkItemHasLinksError(kept.map((link) => link.changeRequestId));
    await tx.workItemChangeRequest.deleteMany({ where: { workItemId } });
    await tx.changeRequestOrder.deleteMany({
      where: { changeRequestId: { in: links.map((link) => link.changeRequestId) } },
    });
  }

  // Takes the write for a work item still at `expectedUpdatedAt`, and returns
  // its kind. The guarded UPDATE is what refuses a second writer: it blocks on
  // the first writer's row lock, then finds the version moved and matches
  // nothing.
  private async claim(
    tx: Tx,
    customerId: string,
    id: string,
    expectedUpdatedAt: Date,
    data: (next: Date) => Record<string, unknown>,
  ): Promise<WorkItemKind> {
    const current = await tx.workItem.findFirst({
      where: { id, customerId },
      select: { kind: true, updatedAt: true },
    });
    if (current === null) throw new WorkItemNotFoundError(id);
    const { count } = await tx.workItem.updateMany({
      where: { id, customerId, updatedAt: expectedUpdatedAt },
      data: data(nextVersion(current.updatedAt)),
    });
    if (count === 0) throw new StaleWorkItemError(await this.read(tx, customerId, id));
    return workItemKindSchema.parse(current.kind);
  }

  // Projects and functional areas, replaced whole; positions follow the order.
  private async writeLinks(tx: Tx, workItemId: string, shared: SharedWrite): Promise<void> {
    await tx.workItemProject.deleteMany({ where: { workItemId } });
    await tx.workItemFunctionalArea.deleteMany({ where: { workItemId } });
    if (shared.projectIds.length > 0) {
      await tx.workItemProject.createMany({
        data: shared.projectIds.map((projectId) => ({ workItemId, projectId })),
      });
    }
    if (shared.functionalAreas.length > 0) {
      await tx.workItemFunctionalArea.createMany({
        data: shared.functionalAreas.map((area, position) => ({ workItemId, ...area, position })),
      });
    }
  }

  private async read(tx: Tx, customerId: string, id: string): Promise<WorkItem> {
    const row = await tx.workItem.findFirst({ where: { id, customerId }, include: INCLUDE });
    if (row === null) throw new WorkItemNotFoundError(id);
    const kind = workItemKindSchema.parse(row.kind);
    const own = await this.fieldsOf(kind).read(tx, id);
    return assembleWorkItem(kind, sharedOf(row), row.initiativeId, own);
  }

  private fieldsOf<K extends WorkItemKind>(kind: K): KindFieldsStore<K> {
    // eslint-disable-next-line security/detect-object-injection -- `kind` is a WorkItemKind, the map's own keys
    return this.kindFields[kind];
  }
}
