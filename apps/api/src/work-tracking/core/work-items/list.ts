// The Work Items list: its filters, its order and grouping, and the
// Initiative roll-ups (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 3). Pure, over every work item of one customer, so the fake and the
// Prisma store answer `list` with the same function and the contract proves
// one rule, not two.
//
// The rules:
// - Order: Initiatives first, each followed by its Epics; then Epics with no
//   Initiative; then Requests, Bugs and Tech debt. Within each, most recently
//   updated first.
// - An Initiative matches the functional area and project filters through
//   its Epics' roll-up; every other filter it matches on its own fields.
// - An Epic that matches always shows under its Initiative. When the
//   Initiative does not match itself it shows as a context row.
// - Created by (stage 4, 11) is its own: `people` matches what a person
//   created, a system's id what that system did.

import type { WorkItemKind, WorkItemStatus } from '@rogo/api-schemas';

import { parseWorkItemNumber } from './kinds.js';
import { WORK_ITEM_LIST_LIMIT } from './store-rules.js';
import type {
  CreatedBy,
  InitiativeRollup,
  WorkItemListCounts,
  WorkItemListPage,
  WorkItemListQuery,
  WorkItemListRow,
  WorkItemListSource,
} from './types.js';

// The sections after "Initiatives and epics", in order.
const LATER_SECTIONS: readonly WorkItemKind[] = ['request', 'bug', 'tech_debt'];

const areaKey = (area: { repositoryId: string; functionalAreaId: string }): string =>
  `${area.repositoryId}:${area.functionalAreaId}`;

// The Created by filter's value for what a person created.
export const CREATED_BY_PEOPLE = 'people';

// The Created by filter value and count key a work item is under: `people`, or its system's id.
export function createdByKey(createdBy: CreatedBy): string {
  return createdBy.kind === 'person' ? CREATED_BY_PEOPLE : createdBy.systemId;
}

function newestFirst(a: WorkItemListSource, b: WorkItemListSource): number {
  return b.updatedAt.getTime() - a.updatedAt.getTime() || b.number - a.number;
}

function emptyStatusCounts(): Record<WorkItemStatus, number> {
  return { todo: 0, in_progress: 0, done: 0, canceled: 0 };
}

function rollupOf(epics: readonly WorkItemListSource[]): InitiativeRollup {
  const statusCounts = emptyStatusCounts();
  const areas = new Map<string, WorkItemListSource['functionalAreas'][number]>();
  const projects = new Set<string>();
  for (const epic of epics) {
    statusCounts[epic.status] += 1;
    for (const area of epic.functionalAreas) {
      if (!areas.has(areaKey(area))) areas.set(areaKey(area), area);
    }
    for (const projectId of epic.projectIds) projects.add(projectId);
  }
  return {
    epicCount: epics.length,
    statusCounts,
    functionalAreas: [...areas.values()],
    projectIds: [...projects],
    changeRequestCount: epics.reduce((sum, epic) => sum + epic.changeRequestIds.length, 0),
  };
}

// Whether a title or a number matches what was typed. A number finds the one
// work item with it; words find titles holding every one of them.
function matchesText(item: WorkItemListSource, q: string | undefined): boolean {
  const text = q?.trim() ?? '';
  if (text === '') return true;
  const number = parseWorkItemNumber(text);
  if (number !== null) return item.number === number;
  const title = item.title.toLowerCase();
  return text
    .toLowerCase()
    .split(/\s+/)
    .every((word) => title.includes(word));
}

function matchesAny<T>(values: readonly T[] | undefined, has: (value: T) => boolean): boolean {
  return values === undefined || values.length === 0 || values.some((value) => has(value));
}

// Whether an item matches every filter. `where` is what the area and project
// filters look at: the item itself, or an Initiative's roll-up.
function matches(
  item: WorkItemListSource,
  where: {
    functionalAreas: readonly { repositoryId: string; functionalAreaId: string }[];
    projectIds: readonly string[];
  },
  query: WorkItemListQuery,
): boolean {
  const areaKeys = new Set(where.functionalAreas.map((area) => areaKey(area)));
  return (
    (query.createdSince === undefined || item.createdAt >= query.createdSince) &&
    !(query.notIn?.includes(item.id) ?? false) &&
    (query.withoutChangeRequests !== true || item.changeRequestIds.length === 0) &&
    matchesAny(query.kinds, (kind) => kind === item.kind) &&
    matchesAny(query.statuses, (status) => status === item.status) &&
    matchesAny(query.functionalAreas, (key) => areaKeys.has(key)) &&
    matchesAny(query.projectIds, (projectId) => where.projectIds.includes(projectId)) &&
    matchesAny(query.createdBy, (key) => key === createdByKey(item.createdBy)) &&
    matchesText(item, query.q)
  );
}

function bump(map: Record<string, number>, key: string): void {
  // eslint-disable-next-line security/detect-object-injection -- a map of counts keyed by data, read and written here only
  map[key] = (map[key] ?? 0) + 1;
}

function countsOf(items: readonly WorkItemListSource[]): WorkItemListCounts {
  const counts: WorkItemListCounts = {
    kind: {},
    status: {},
    functionalArea: {},
    project: {},
    createdBy: {},
  };
  for (const item of items) {
    bump(counts.kind, item.kind);
    bump(counts.status, item.status);
    bump(counts.createdBy, createdByKey(item.createdBy));
    for (const key of new Set(item.functionalAreas.map((area) => areaKey(area)))) {
      bump(counts.functionalArea, key);
    }
    for (const projectId of new Set(item.projectIds)) bump(counts.project, projectId);
  }
  return counts;
}

function listRow(
  item: WorkItemListSource,
  context: boolean,
  rollup: InitiativeRollup | null,
): WorkItemListRow {
  return { ...item, context, rollup };
}

// "Initiatives and epics": each Initiative that matches, or has an Epic that
// does, followed by its matching Epics.
function initiativeSection(
  sorted: readonly WorkItemListSource[],
  query: WorkItemListQuery,
): WorkItemListRow[] {
  const epicsOf = new Map<string, WorkItemListSource[]>();
  for (const item of sorted) {
    if (item.kind === 'epic' && item.initiativeId !== null) {
      epicsOf.set(item.initiativeId, [...(epicsOf.get(item.initiativeId) ?? []), item]);
    }
  }
  const rows: WorkItemListRow[] = [];
  for (const initiative of sorted.filter((i) => i.kind === 'initiative')) {
    const epics = epicsOf.get(initiative.id) ?? [];
    const rollup = rollupOf(epics);
    const own = matches(initiative, rollup, query);
    const matchingEpics = epics.filter((epic) => matches(epic, epic, query));
    if (!own && matchingEpics.length === 0) continue;
    rows.push(listRow(initiative, !own, rollup));
    for (const epic of matchingEpics) rows.push(listRow(epic, false, null));
  }
  return rows;
}

export function buildWorkItemList(
  items: readonly WorkItemListSource[],
  query: WorkItemListQuery,
): WorkItemListPage {
  const sorted = items.toSorted(newestFirst);
  const initiativeIds = new Set(sorted.filter((i) => i.kind === 'initiative').map((i) => i.id));
  // An Epic under none of the customer's Initiatives: "Epics without an
  // initiative" (a row must never vanish from the list).
  const loneEpic = (item: WorkItemListSource): boolean =>
    item.kind === 'epic' && (item.initiativeId === null || !initiativeIds.has(item.initiativeId));
  const plain = (item: WorkItemListSource): WorkItemListRow => listRow(item, false, null);
  const rows: WorkItemListRow[] = [
    ...initiativeSection(sorted, query),
    ...sorted
      .filter((item) => loneEpic(item) && matches(item, item, query))
      .map((item) => plain(item)),
    ...LATER_SECTIONS.flatMap((kind) =>
      sorted
        .filter((item) => item.kind === kind && matches(item, item, query))
        .map((item) => plain(item)),
    ),
  ];
  const eligible = query.includeContext === false ? rows.filter((row) => !row.context) : rows;
  const cursorIndex =
    query.cursor === undefined ? -1 : eligible.findIndex((row) => row.id === query.cursor);
  const afterCursor =
    query.cursor !== undefined && cursorIndex === -1 ? [] : eligible.slice(cursorIndex + 1);
  return {
    rows: afterCursor.slice(0, query.limit ?? WORK_ITEM_LIST_LIMIT),
    total: rows.filter((row) => !row.context).length,
    customerTotal: items.length,
    counts: countsOf(items),
  };
}
