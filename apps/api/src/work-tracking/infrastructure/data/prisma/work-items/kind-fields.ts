// Each kind's own row, read and written by that kind's fields store
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 1). Each store
// is the only code that knows its table; `PrismaWorkItemStore` writes the
// shared row and hands the kind's fields to its store, in one transaction.
// Adding a kind adds a store here and its entry in `wiring.ts`.

import type { Prisma } from '@prisma/client';
import {
  requestTypeSchema,
  severitySchema,
  techDebtCategorySchema,
  type WorkItemKind,
} from '@rogo/api-schemas';

import type { WorkItemListSource } from '../../../../core/work-items/types.js';
import type { OwnFields } from '../../../../core/work-items/work-item-fields.js';

export type Tx = Prisma.TransactionClient;

// What of a kind's own fields the list shows: a Bug's severity.
export type ListFields = Partial<Pick<WorkItemListSource, 'severity'>>;

export interface KindFieldsStore<K extends WorkItemKind> {
  read(tx: Tx, workItemId: string): Promise<OwnFields<K>>;
  // These work items' own fields, keyed by work item id, in one read
  // (_plans/work-tracking-agent-interface.md, 2.3). One without its row is left out.
  readMany(tx: Tx, workItemIds: readonly string[]): Promise<Map<string, OwnFields<K>>>;
  // Creates the row or replaces its fields.
  write(tx: Tx, workItemId: string, fields: OwnFields<K>): Promise<void>;
  // Removes the row: the one way a kind changes, making it an Epic (stage 2,
  // chunk 4d), removes the old kind's row before the Epic's is written.
  remove(tx: Tx, workItemId: string): Promise<void>;
  // The list's fields for these work items of the kind, in one read.
  listFields(tx: Tx, workItemIds: readonly string[]): Promise<Map<string, ListFields>>;
}

// A kind whose own fields the list does not show.
function noListFields(): Promise<Map<string, ListFields>> {
  return Promise.resolve(new Map<string, ListFields>());
}

export type KindFieldsStores = { [K in WorkItemKind]: KindFieldsStore<K> };

// Every work item has its kind's row; one without is a broken write, not an
// empty one.
function missing(kind: WorkItemKind, workItemId: string): Error {
  return new Error(`Work item ${workItemId} has no ${kind} row`);
}

export const initiativeFieldsStore: KindFieldsStore<'initiative'> = {
  async read(tx, workItemId) {
    const row = await tx.workItemInitiative.findUnique({ where: { workItemId } });
    if (row === null) throw missing('initiative', workItemId);
    return { successMeasure: row.successMeasure };
  },
  async readMany(tx, workItemIds) {
    const rows = await tx.workItemInitiative.findMany({
      where: { workItemId: { in: [...workItemIds] } },
    });
    return new Map(rows.map((row) => [row.workItemId, { successMeasure: row.successMeasure }]));
  },
  async write(tx, workItemId, fields) {
    await tx.workItemInitiative.upsert({
      where: { workItemId },
      create: { workItemId, ...fields },
      update: fields,
    });
  },
  async remove(tx, workItemId) {
    await tx.workItemInitiative.deleteMany({ where: { workItemId } });
  },
  listFields: noListFields,
};

export const epicFieldsStore: KindFieldsStore<'epic'> = {
  async read(tx, workItemId) {
    const row = await tx.workItemEpic.findUnique({ where: { workItemId } });
    if (row === null) throw missing('epic', workItemId);
    return { outOfScope: row.outOfScope };
  },
  async readMany(tx, workItemIds) {
    const rows = await tx.workItemEpic.findMany({
      where: { workItemId: { in: [...workItemIds] } },
    });
    return new Map(rows.map((row) => [row.workItemId, { outOfScope: row.outOfScope }]));
  },
  async write(tx, workItemId, fields) {
    await tx.workItemEpic.upsert({
      where: { workItemId },
      create: { workItemId, ...fields },
      update: fields,
    });
  },
  async remove(tx, workItemId) {
    await tx.workItemEpic.deleteMany({ where: { workItemId } });
  },
  listFields: noListFields,
};

export const requestFieldsStore: KindFieldsStore<'request'> = {
  async read(tx, workItemId) {
    const row = await tx.workItemRequest.findUnique({ where: { workItemId } });
    if (row === null) throw missing('request', workItemId);
    return {
      requestType: row.requestType === null ? null : requestTypeSchema.parse(row.requestType),
      why: row.why,
    };
  },
  async readMany(tx, workItemIds) {
    const rows = await tx.workItemRequest.findMany({
      where: { workItemId: { in: [...workItemIds] } },
    });
    return new Map(
      rows.map((row) => [
        row.workItemId,
        {
          requestType: row.requestType === null ? null : requestTypeSchema.parse(row.requestType),
          why: row.why,
        },
      ]),
    );
  },
  async write(tx, workItemId, fields) {
    await tx.workItemRequest.upsert({
      where: { workItemId },
      create: { workItemId, ...fields },
      update: fields,
    });
  },
  async remove(tx, workItemId) {
    await tx.workItemRequest.deleteMany({ where: { workItemId } });
  },
  listFields: noListFields,
};

export const bugFieldsStore: KindFieldsStore<'bug'> = {
  async read(tx, workItemId) {
    const row = await tx.workItemBug.findUnique({ where: { workItemId } });
    if (row === null) throw missing('bug', workItemId);
    return {
      severity: severitySchema.parse(row.severity),
      expected: row.expected,
      steps: row.steps,
      environment: row.environment,
      evidence: row.evidence,
      proposedFix: row.proposedFix,
    };
  },
  async readMany(tx, workItemIds) {
    const rows = await tx.workItemBug.findMany({ where: { workItemId: { in: [...workItemIds] } } });
    return new Map(
      rows.map((row) => [
        row.workItemId,
        {
          severity: severitySchema.parse(row.severity),
          expected: row.expected,
          steps: row.steps,
          environment: row.environment,
          evidence: row.evidence,
          proposedFix: row.proposedFix,
        },
      ]),
    );
  },
  async write(tx, workItemId, fields) {
    await tx.workItemBug.upsert({
      where: { workItemId },
      create: { workItemId, ...fields },
      update: fields,
    });
  },
  async remove(tx, workItemId) {
    await tx.workItemBug.deleteMany({ where: { workItemId } });
  },
  async listFields(tx, workItemIds) {
    const rows = await tx.workItemBug.findMany({
      where: { workItemId: { in: [...workItemIds] } },
      select: { workItemId: true, severity: true },
    });
    return new Map(
      rows.map((row) => [row.workItemId, { severity: severitySchema.parse(row.severity) }]),
    );
  },
};

export const techDebtFieldsStore: KindFieldsStore<'tech_debt'> = {
  async read(tx, workItemId) {
    const row = await tx.workItemTechDebt.findUnique({ where: { workItemId } });
    if (row === null) throw missing('tech_debt', workItemId);
    return {
      cost: row.cost,
      proposedFix: row.proposedFix,
      foundIn: row.foundIn,
      category: row.category === null ? null : techDebtCategorySchema.parse(row.category),
    };
  },
  async readMany(tx, workItemIds) {
    const rows = await tx.workItemTechDebt.findMany({
      where: { workItemId: { in: [...workItemIds] } },
    });
    return new Map(
      rows.map((row) => [
        row.workItemId,
        {
          cost: row.cost,
          proposedFix: row.proposedFix,
          foundIn: row.foundIn,
          category: row.category === null ? null : techDebtCategorySchema.parse(row.category),
        },
      ]),
    );
  },
  async write(tx, workItemId, fields) {
    await tx.workItemTechDebt.upsert({
      where: { workItemId },
      create: { workItemId, ...fields },
      update: fields,
    });
  },
  async remove(tx, workItemId) {
    await tx.workItemTechDebt.deleteMany({ where: { workItemId } });
  },
  listFields: noListFields,
};
