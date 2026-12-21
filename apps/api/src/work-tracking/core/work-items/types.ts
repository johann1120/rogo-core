// A work item as the store holds it: the shared row, its projects and
// functional areas in order, and its kind's own fields, as one object
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 1).

import type {
  CancelReason,
  RequestType,
  Severity,
  TechDebtCategory,
  WorkItemFunctionalArea,
  WorkItemKind,
  WorkItemStatus,
} from '@rogo/api-schemas';

// Who created a work item (_plans/initiatives-and-epics/detailed-design-stage4.md, 11): a
// person, by the subject they called with (null when the request carried none, as every
// request did in production before stage 4), or a system, by its id. Stored as
// `created_by` (the actor id), `created_by_kind` and `created_by_system_id`.
export type CreatedBy =
  | { kind: 'person'; sub: string | null }
  | { kind: 'system'; systemId: string };

export interface WorkItemShared {
  id: string;
  clientId: string;
  customerId: string;
  number: number;
  title: string;
  description: string;
  acceptanceCriteria: string | null;
  // The proposed approach (_plans/plans-in-rogo-work-units.md, 1.1); null on a kind that takes
  // none (`kindRules.hasGuidance`).
  guidance: string | null;
  status: WorkItemStatus;
  cancelReason: CancelReason | null;
  duplicateOfId: string | null;
  reporter: string | null;
  projectIds: string[];
  // In order; the first is the primary.
  functionalAreas: WorkItemFunctionalArea[];
  createdBy: CreatedBy;
  createdAt: Date;
  updatedAt: Date;
  // When it last left Done or Canceled for To Do or In Progress; absent if it never did. The
  // stores set it on the status write itself (the Prisma store's trigger), never a caller.
  reopenedAt?: Date;
}

// Each kind's own fields. An Epic's Initiative is a shared column (it is what
// the list groups by), but only an Epic has one, so it is written here.
export interface KindFieldsByKind {
  initiative: { successMeasure: string | null };
  epic: { initiativeId: string | null; outOfScope: string | null };
  request: { requestType: RequestType | null; why: string | null };
  bug: {
    severity: Severity;
    expected: string;
    steps: string | null;
    environment: string | null;
    evidence: string | null;
    proposedFix: string | null;
  };
  tech_debt: {
    cost: string;
    proposedFix: string | null;
    foundIn: string | null;
    category: TechDebtCategory | null;
  };
}

export type KindFields<K extends WorkItemKind> = KindFieldsByKind[K];

export type WorkItemOf<K extends WorkItemKind> = WorkItemShared & { kind: K } & KindFields<K>;

export type WorkItem = { [K in WorkItemKind]: WorkItemOf<K> }[WorkItemKind];

// What a store reads for the list: one per work item of the customer, ids
// only, never org names — the route names them (chunks 2 and 3).
export interface WorkItemListSource {
  id: string;
  kind: WorkItemKind;
  number: number;
  title: string;
  status: WorkItemStatus;
  cancelReason: CancelReason | null;
  // The work item a duplicate points at; null unless canceled as a duplicate.
  duplicateOfId: string | null;
  // An Epic's Initiative; null for every other kind.
  initiativeId: string | null;
  projectIds: string[];
  functionalAreas: WorkItemFunctionalArea[];
  // A Bug's; null for every other kind.
  severity: Severity | null;
  // Its change requests, in its order (stage 2, chunk 4d).
  changeRequestIds: string[];
  // A person or a system (stage 4, 11).
  createdBy: CreatedBy;
  createdAt: Date;
  updatedAt: Date;
}

// An Initiative's Epics, summed: the list shows them on the Initiative's row,
// and the area and project filters match an Initiative through them.
export interface InitiativeRollup {
  epicCount: number;
  statusCounts: Record<WorkItemStatus, number>;
  // Distinct, in the order its Epics first name them.
  functionalAreas: WorkItemFunctionalArea[];
  projectIds: string[];
  // The change requests of its Epics.
  changeRequestCount: number;
}

export interface WorkItemListRow extends WorkItemListSource {
  // An Initiative shown only for its matching Epics: it does not match itself.
  context: boolean;
  // An Initiative's; null for every other kind.
  rollup: InitiativeRollup | null;
}

export interface WorkItemListQuery {
  createdSince?: Date;
  customerId: string;
  // Each filter is optional, and matches any of its values.
  kinds?: readonly WorkItemKind[];
  statuses?: readonly WorkItemStatus[];
  // `repositoryId:functionalAreaId`, already expanded to each area's
  // descendants by the caller (the store knows no code map).
  functionalAreas?: readonly string[];
  projectIds?: readonly string[];
  // Who created it (stage 4, 11): `people`, or a system's id.
  createdBy?: readonly string[];
  // A number (`B-17`, `#17`, `17`) or words of a title.
  q?: string;
  withoutChangeRequests?: boolean;
  notIn?: readonly string[];
  cursor?: string;
  // Published flat reads omit hierarchy-only context rows before applying the limit.
  includeContext?: boolean;
  // At most this many rows; the page says "Showing 500 of N".
  limit?: number;
}

// How many of the customer's work items carry each filter value, for the
// filter menus. Over every work item of the customer, whatever is filtered.
export interface WorkItemListCounts {
  kind: Partial<Record<WorkItemKind, number>>;
  status: Partial<Record<WorkItemStatus, number>>;
  // Keyed `repositoryId:functionalAreaId`.
  functionalArea: Record<string, number>;
  project: Record<string, number>;
  // `people`, or a system's id (stage 4, 11).
  createdBy: Record<string, number>;
}

export interface WorkItemListPage {
  // In the list's order: Initiatives, each followed by its Epics; then Epics
  // with no Initiative; then Requests, Bugs and Tech debt.
  rows: WorkItemListRow[];
  // The work items the filters match, before the cap; context rows not counted.
  total: number;
  // Every work item of the customer.
  customerTotal: number;
  counts: WorkItemListCounts;
}

// Another work item, by number and title: an Initiative's Epics, the work items
// that duplicate one.
export interface WorkItemRefRow {
  id: string;
  kind: WorkItemKind;
  number: number;
  title: string;
  status: WorkItemStatus;
}
