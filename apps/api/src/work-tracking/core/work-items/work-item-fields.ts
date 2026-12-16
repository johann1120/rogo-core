// Telling a work item's shared fields from its kind's own, by the input
// schemas' shapes rather than by kind: the store writes the shared row and
// hands the rest to the kind's fields store, and a new kind needs nothing here
// (_plans/initiatives-and-epics/detailed-design-stage1.md, "How SOLID applies").

import {
  type CancelReason,
  type WorkItemFunctionalArea,
  type WorkItemInput,
  type WorkItemKind,
  type WorkItemStatus,
  workItemBaseInputSchema,
  workItemInputSchema,
} from '@rogo/api-schemas';

import { kindRules } from './kinds.js';
import type { KindFields, WorkItem, WorkItemShared } from './types.js';

// An Epic's Initiative is a shared column: it is what the list groups by.
const SHARED_COLUMNS_OF_A_KIND = new Set(['initiativeId']);
const SHARED_KEYS = new Set([...Object.keys(workItemBaseInputSchema.shape), 'kind']);

// A kind's own fields: its schema's keys beyond the shared ones. An Epic's
// Initiative is not among them.
export type OwnFields<K extends WorkItemKind> = Omit<KindFields<K>, 'initiativeId'>;

export function ownFieldKeys(kind: WorkItemKind): string[] {
  const option = workItemInputSchema.options.find((o) => o.shape.kind.value === kind);
  if (option === undefined) throw new Error(`No input schema for work item kind '${kind}'`);
  return Object.keys(option.shape).filter(
    (key) => !SHARED_KEYS.has(key) && !SHARED_COLUMNS_OF_A_KIND.has(key),
  );
}

// The input's own fields, every one present: what was not given is null.
export function ownFieldsOf<K extends WorkItemKind>(
  input: Extract<WorkItemInput, { kind: K }>,
): OwnFields<K> {
  const record = input as unknown as Record<string, unknown>;
  return Object.fromEntries(
    // eslint-disable-next-line security/detect-object-injection -- keys come from the kind's own schema
    ownFieldKeys(input.kind).map((key) => [key, record[key] ?? null]),
  ) as OwnFields<K>;
}

// Ids in code-unit order, which is the order Postgres sorts a uuid column in.
export function byId(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

// The shared columns a write sets, from the input.
export interface SharedWrite {
  title: string;
  description: string;
  acceptanceCriteria: string | null;
  guidance: string | null;
  status: WorkItemStatus;
  cancelReason: CancelReason | null;
  duplicateOfId: string | null;
  reporter: string | null;
  initiativeId: string | null;
  projectIds: string[];
  functionalAreas: WorkItemFunctionalArea[];
}

export function sharedWriteOf(input: WorkItemInput): SharedWrite {
  return {
    title: input.title,
    description: input.description,
    acceptanceCriteria: input.acceptanceCriteria ?? null,
    guidance: input.guidance ?? null,
    status: input.status,
    cancelReason: input.cancelReason ?? null,
    duplicateOfId: input.duplicateOfId ?? null,
    reporter: input.reporter ?? null,
    initiativeId: 'initiativeId' in input ? (input.initiativeId ?? null) : null,
    // By id: a work item's projects have no order, and every store returns them so.
    projectIds: input.projectIds.toSorted(byId),
    functionalAreas: input.functionalAreas.map((a) => ({
      repositoryId: a.repositoryId,
      functionalAreaId: a.functionalAreaId,
    })),
  };
}

// One work item from its shared row, its Initiative column and its own fields.
// The Initiative is on the work item only when its kind has one.
export function assembleWorkItem(
  kind: WorkItemKind,
  shared: WorkItemShared,
  initiativeId: string | null,
  own: Record<string, unknown>,
): WorkItem {
  return {
    ...shared,
    kind,
    ...(kindRules(kind).hasInitiative && { initiativeId }),
    ...own,
  } as WorkItem;
}
