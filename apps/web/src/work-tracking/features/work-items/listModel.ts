// The Work Items list as the screen reads it
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 3, "The
// screen"). Pure, no React: the rows the api returns (already in section
// order) become the sections `GroupedList` draws; the counts it returns become
// each filter menu's options; the view (filters and folds) becomes the URL it
// is kept in and the string it is remembered by.
//
// The sections, in order: "Initiatives and epics" (each Initiative, its
// matching Epics indented under it, then "Add epic to I-3"), "Epics without an
// initiative", Requests, Bugs, Tech debt. An empty one is left out. An
// Initiative folds under its own display number (`fold=I-3`), a section under
// its id (`fold=bugs`).

import type {
  ChoiceProduct,
  FunctionalArea,
  RepositoryFunctionalAreas,
  WorkItemKind,
  WorkItemListResponse,
  WorkItemListRow,
  WorkItemStatus,
} from '@rogo/api-schemas';

import { pathOf, treeOrder } from '@/governance/components/functional-areas/areaTree';
import type { UrlUpdate } from '@/shared/hooks/useUrlState';
import { valuesOf } from '@/shared/hooks/useUrlState';
import { WORK_ITEM_KIND, WORK_ITEM_STATUS, WORK_ITEM_STATUS_ORDER } from '@/shared/lib/status';

import {
  ALL_STATUSES,
  CLOSED_STATUSES,
  CREATED_BY_PEOPLE,
  FILTER_KEYS,
  OPEN_STATUSES,
} from './pageData';

// ── Sections ────────────────────────────────────────────────────────────────

export type SectionId = 'plan' | 'epics' | 'requests' | 'bugs' | 'tech-debt';

export interface ListEntry {
  /** The work item's id; a footer's is `add:<initiative id>`. */
  readonly key: string;
  readonly level: number;
  readonly row: WorkItemListRow;
  readonly context?: boolean;
  readonly footer?: boolean;
  /** An Initiative's: whether its Epics are shown. */
  readonly expanded?: boolean;
}

export interface ListSection {
  readonly id: SectionId;
  readonly title: string;
  /** What its "+ New …" makes. */
  readonly kind: WorkItemKind;
  /** The work items it holds that matched: context rows and footers are not counted. */
  readonly count: number;
  readonly rows: readonly ListEntry[];
}

/** The kinds in the list's order: the Type menu offers them so. */
export const LIST_KIND_ORDER: readonly WorkItemKind[] = [
  'initiative',
  'epic',
  'request',
  'bug',
  'tech_debt',
];

const LATER_SECTIONS: readonly { id: SectionId; kind: WorkItemKind }[] = [
  { id: 'requests', kind: 'request' },
  { id: 'bugs', kind: 'bug' },
  { id: 'tech-debt', kind: 'tech_debt' },
];

export function footerKey(initiativeId: string): string {
  return `add:${initiativeId}`;
}

interface Tree {
  readonly initiative: WorkItemListRow;
  readonly epics: WorkItemListRow[];
}

interface Grouped {
  readonly trees: readonly Tree[];
  readonly loose: readonly WorkItemListRow[];
  readonly byKind: ReadonlyMap<WorkItemKind, readonly WorkItemListRow[]>;
}

// Each Initiative with the Epics under it, the Epics under none, and the
// rest by kind, each in the order the api sent it.
function groupRows(rows: readonly WorkItemListRow[]): Grouped {
  const trees = new Map<string, Tree>();
  const loose: WorkItemListRow[] = [];
  const byKind = new Map<WorkItemKind, WorkItemListRow[]>();
  for (const row of rows) {
    if (row.kind === 'initiative') {
      trees.set(row.id, { initiative: row, epics: [] });
      continue;
    }
    const tree =
      row.kind === 'epic' && row.initiativeId !== null ? trees.get(row.initiativeId) : undefined;
    if (tree !== undefined) tree.epics.push(row);
    else if (row.kind === 'epic') loose.push(row);
    else byKind.set(row.kind, [...(byKind.get(row.kind) ?? []), row]);
  }
  return { trees: [...trees.values()], loose, byKind };
}

// An Initiative's rows: itself, then (unless folded) its Epics and "Add epic".
function treeEntries({ initiative, epics }: Tree, folded: readonly string[]): ListEntry[] {
  const expanded = !folded.includes(initiative.displayNumber);
  const head: ListEntry = {
    key: initiative.id,
    level: 0,
    row: initiative,
    context: initiative.context,
    expanded,
  };
  if (!expanded) return [head];
  const footer: ListEntry[] = initiative.context
    ? []
    : [{ key: footerKey(initiative.id), level: 1, row: initiative, footer: true }];
  return [head, ...epics.map((epic) => ({ key: epic.id, level: 1, row: epic })), ...footer];
}

// The flat sections' rows, each work item a later one comes after nested under it, whatever its
// kind (stage 4, 7a), so it can be intaken first. One that several come after is shown once,
// under the first the list shows; one whose later work item is not shown stays where it is.
function nestedEntries(sections: readonly (readonly WorkItemListRow[])[]): ListEntry[][] {
  const shown = new Map(sections.flat().map((row) => [row.id, row]));
  const nested = new Set(
    sections
      .flat()
      .flatMap((row) => row.comesAfter.map((earlier) => earlier.id))
      .filter((id) => shown.has(id)),
  );
  const placed = new Set<string>();
  const place = (row: WorkItemListRow, level: number, out: ListEntry[]): void => {
    if (placed.has(row.id)) return;
    placed.add(row.id);
    out.push({ key: row.id, level, row });
    for (const earlier of row.comesAfter) {
      const child = shown.get(earlier.id);
      if (child !== undefined) place(child, level + 1, out);
    }
  };
  const out = sections.map((rows) => {
    const entries: ListEntry[] = [];
    for (const row of rows) if (!nested.has(row.id)) place(row, 0, entries);
    return entries;
  });
  // Nothing closes a cycle in the order, but a row no root reached is still shown, in its section.
  sections.forEach((rows, index) => {
    for (const row of rows) place(row, 0, out.at(index) ?? []);
  });
  return out;
}

/** The rows as sections, the folded Initiatives' Epics and footers left out. */
export function listSections(
  rows: readonly WorkItemListRow[],
  folded: readonly string[],
): ListSection[] {
  const { trees, loose, byKind } = groupRows(rows);
  const [looseEntries = [], ...laterEntries] = nestedEntries([
    loose,
    ...LATER_SECTIONS.map(({ kind }) => byKind.get(kind) ?? []),
  ]);
  const sections: ListSection[] = [
    {
      id: 'plan',
      title: 'Initiatives and epics',
      kind: 'initiative',
      count: trees.reduce(
        (n, tree) => n + (tree.initiative.context ? 0 : 1) + tree.epics.length,
        0,
      ),
      rows: trees.flatMap((tree) => treeEntries(tree, folded)),
    },
    {
      id: 'epics',
      title: 'Epics without an initiative',
      kind: 'epic',
      count: looseEntries.length,
      rows: looseEntries,
    },
    ...LATER_SECTIONS.map(({ id, kind }, index) => {
      const entries = laterEntries.at(index) ?? [];
      return {
        id,
        // eslint-disable-next-line security/detect-object-injection -- closed literal map
        title: WORK_ITEM_KIND[kind].plural,
        kind,
        count: entries.length,
        rows: entries,
      };
    }),
  ];
  return sections.filter((section) => section.rows.length > 0);
}

// ── The view: filters and folds ─────────────────────────────────────────────

export interface ListView {
  readonly statuses: readonly WorkItemStatus[];
  readonly kinds: readonly WorkItemKind[];
  /** `repositoryId:functionalAreaId` */
  readonly functionalAreas: readonly string[];
  readonly projectIds: readonly string[];
  /** `people`, or a system's id (stage 4, 11). */
  readonly createdBy: readonly string[];
  readonly q: string;
  readonly folded: readonly string[];
}

export type StatusPreset = 'open' | 'closed' | 'all';

export const STATUS_PRESETS: Readonly<Record<StatusPreset, readonly WorkItemStatus[]>> = {
  open: OPEN_STATUSES,
  closed: CLOSED_STATUSES,
  all: ALL_STATUSES,
};

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value) => b.includes(value));
}

/** Which preset the statuses are, if any. None at all reads as All. */
export function statusPreset(statuses: readonly WorkItemStatus[]): StatusPreset | null {
  if (statuses.length === 0 || sameSet(statuses, ALL_STATUSES)) return 'all';
  if (sameSet(statuses, OPEN_STATUSES)) return 'open';
  if (sameSet(statuses, CLOSED_STATUSES)) return 'closed';
  return null;
}

const PRESET_LABEL: Readonly<Record<StatusPreset, string>> = {
  open: 'Open',
  closed: 'Closed',
  all: 'All',
};

/** One or two named ("To Do, Done"), or how many ("3 types"). */
export function summaryOf(
  values: readonly string[],
  labelOf: (value: string) => string,
  plural: string,
): string {
  return values.length > 2
    ? `${String(values.length)} ${plural}`
    : values.map((value) => labelOf(value)).join(', ');
}

function statusLabel(status: string): string {
  const known = WORK_ITEM_STATUS_ORDER.find((s) => s === status);
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  return known === undefined ? status : WORK_ITEM_STATUS[known].label;
}

function kindLabel(kind: string): string {
  const known = LIST_KIND_ORDER.find((k) => k === kind);
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  return known === undefined ? kind : WORK_ITEM_KIND[known].label;
}

/** What the Status chip says: a preset's name, or the statuses. */
export function statusSummary(statuses: readonly WorkItemStatus[]): string {
  const preset = statusPreset(statuses);
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  if (preset !== null) return PRESET_LABEL[preset];
  return summaryOf(statuses, statusLabel, 'statuses');
}

export function kindSummary(kinds: readonly string[]): string {
  return summaryOf(kinds, kindLabel, 'types');
}

/**
 * The Status chip's values. Every status is no filter at all, so the chip
 * reads off ("+ Status"), as it does when cleared.
 */
export function statusChipValues(statuses: readonly WorkItemStatus[]): WorkItemStatus[] {
  return statusPreset(statuses) === 'all' ? [] : [...statuses];
}

// Open is the default the server applies to a URL naming none, so it is not
// written; All has to be.
function statusParam(statuses: readonly WorkItemStatus[]): string[] | null {
  const preset = statusPreset(statuses);
  if (preset === 'open') return null;
  if (preset === 'all') return [...ALL_STATUSES];
  return WORK_ITEM_STATUS_ORDER.filter((status) => statuses.includes(status));
}

/** Every key the view is kept under, set or cleared: the URL `useUrlState` writes. */
export function viewParams(view: ListView): UrlUpdate {
  return {
    status: statusParam(view.statuses),
    kind: view.kinds,
    area: view.functionalAreas,
    project: view.projectIds,
    by: view.createdBy,
    q: view.q === '' ? null : view.q,
    fold: view.folded,
  };
}

/** Whether anything differs from the first visit's Open and nothing else. */
export function canReset(view: ListView): boolean {
  return (
    statusPreset(view.statuses) !== 'open' ||
    view.kinds.length > 0 ||
    view.functionalAreas.length > 0 ||
    view.projectIds.length > 0 ||
    view.createdBy.length > 0 ||
    view.q.trim() !== ''
  );
}

/** The view Reset returns to: Open, nothing else; the folds are kept. */
export function resetView(view: ListView): ListView {
  return {
    statuses: [...OPEN_STATUSES],
    kinds: [],
    functionalAreas: [],
    projectIds: [],
    createdBy: [],
    q: '',
    folded: view.folded,
  };
}

/** The view "Clear filters" makes when nothing matches: every status, nothing else. */
export function everythingView(view: ListView): ListView {
  return { ...resetView(view), statuses: [...ALL_STATUSES] };
}

// ── Remembered per customer ─────────────────────────────────────────────────

const MEMORY_KEYS = [...FILTER_KEYS, 'fold'] as const;

/** Where a customer's last view is kept in `localStorage`. */
export function memoryKey(customerId: string): string {
  return `rogo.work-items.${customerId}`;
}

/** The view as it is remembered: its URL keys as a query string; null when it holds nothing. */
export function rememberedOf(view: ListView): string | null {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(viewParams(view))) {
    if (value === null || value.length === 0) continue;
    params.set(key, typeof value === 'string' ? value : value.join(','));
  }
  const text = params.toString();
  return text === '' ? null : text;
}

function rememberedParams(stored: string | null): URLSearchParams {
  return new URLSearchParams(stored ?? '');
}

/**
 * What brings a remembered view back on a visit whose URL names no filter:
 * the filters it holds, and its folds unless the URL already folds something.
 * Null when there is nothing to bring back.
 */
export function restoreUpdates(stored: string | null, foldInUrl: boolean): UrlUpdate | null {
  const params = rememberedParams(stored);
  const updates: Record<string, string[]> = {};
  for (const key of MEMORY_KEYS) {
    if (key === 'fold' && foldInUrl) continue;
    const values = valuesOf(params, key);
    // eslint-disable-next-line security/detect-object-injection -- a fixed key from the list above
    if (values.length > 0) updates[key] = values;
  }
  return Object.keys(updates).length === 0 ? null : updates;
}

/**
 * What puts a customer's remembered view in place of the URL's, on a switch
 * to that customer: every key set from the memory or cleared.
 */
export function switchUpdates(stored: string | null): UrlUpdate {
  const params = rememberedParams(stored);
  return Object.fromEntries(
    MEMORY_KEYS.map((key) => {
      const values = valuesOf(params, key);
      return [key, values.length > 0 ? values : null];
    }),
  );
}

// ── Search ──────────────────────────────────────────────────────────────────

const NUMBERED = /^#?(\d{1,9})$/;
const PREFIXED = /^([a-z]{1,3})-(\d{1,9})$/i;

/**
 * The display number a search names, to open it: `B-17`, `#17` or `17`, of a
 * work item the customer has. Null for words, or a number nobody has.
 */
export function numberQuery(q: string, items: readonly WorkItemListRow[]): string | null {
  const text = q.trim();
  const prefixed = PREFIXED.exec(text);
  if (prefixed !== null) {
    const wanted = text.toUpperCase();
    return items.find((item) => item.displayNumber.toUpperCase() === wanted)?.displayNumber ?? null;
  }
  const numbered = NUMBERED.exec(text);
  if (numbered === null) return null;
  const number = Number(numbered[1]);
  return items.find((item) => item.number === number)?.displayNumber ?? null;
}

// ── The filter menus' options ───────────────────────────────────────────────

/** A filter menu's choice, with its count over every work item of the customer. */
export interface FilterOption {
  readonly value: string;
  readonly label: string;
  readonly count: number;
  readonly group?: string;
  readonly depth?: number;
  readonly description?: string;
  readonly keywords?: readonly string[];
}

type Counts = WorkItemListResponse['counts'];

function countOf(counts: Readonly<Record<string, number>>, key: string): number {
  // eslint-disable-next-line security/detect-object-injection -- a map of counts keyed by data, read here only
  return counts[key] ?? 0;
}

export function statusOptions(counts: Counts): FilterOption[] {
  return WORK_ITEM_STATUS_ORDER.map((status) => ({
    value: status,
    // eslint-disable-next-line security/detect-object-injection -- closed literal map
    label: WORK_ITEM_STATUS[status].label,
    count: countOf(counts.status, status),
  }));
}

export function kindOptions(counts: Counts): FilterOption[] {
  return LIST_KIND_ORDER.map((kind) => ({
    value: kind,
    // eslint-disable-next-line security/detect-object-injection -- closed literal map
    label: WORK_ITEM_KIND[kind].label,
    count: countOf(counts.kind, kind),
  }));
}

// The areas under `id` in its map, itself included.
function subtreeOf(areas: readonly FunctionalArea[], id: string): string[] {
  return areas
    .filter((area) => pathOf(areas, area.id).some((ancestor) => ancestor.id === id))
    .map((area) => area.id);
}

/**
 * Each repository's tree, as far as it is in use: the areas some work item
 * names (or the filter holds) and the areas above them, each parent before its
 * children. An area that has left its code map but is still named is listed
 * after its repository's tree, marked. A leaf's count is the api's; a parent
 * covers its children, so its count is the work items under it, each once.
 */
export function areaOptions(
  repositories: readonly RepositoryFunctionalAreas[],
  counts: Counts,
  items: readonly WorkItemListRow[],
  selected: readonly string[],
): FilterOption[] {
  const used = new Set([
    ...Object.keys(counts.functionalArea).filter((key) => countOf(counts.functionalArea, key) > 0),
    ...selected,
  ]);
  return repositories.flatMap((repository) =>
    repositoryAreaOptions(repository, { used, counts, items }),
  );
}

interface AreaUse {
  /** `repositoryId:functionalAreaId` of every area in use or in the filter. */
  readonly used: ReadonlySet<string>;
  readonly counts: Counts;
  readonly items: readonly WorkItemListRow[];
}

// How many work items an area's filter matches: itself and everything under it.
function areaCount(repository: RepositoryFunctionalAreas, id: string, use: AreaUse): number {
  const prefix = `${repository.repositoryId}:`;
  const under = subtreeOf(repository.areas, id)
    .map((child) => prefix + child)
    .filter((key) => use.used.has(key));
  if (under.length <= 1) {
    return under.reduce((n, key) => n + countOf(use.counts.functionalArea, key), 0);
  }
  const keys = new Set(under);
  return use.items.filter((item) =>
    item.functionalAreas.some((area) => keys.has(`${area.repositoryId}:${area.functionalAreaId}`)),
  ).length;
}

function repositoryAreaOptions(
  repository: RepositoryFunctionalAreas,
  use: AreaUse,
): FilterOption[] {
  const prefix = `${repository.repositoryId}:`;
  const usedIds = [...use.used]
    .filter((key) => key.startsWith(prefix))
    .map((key) => key.slice(prefix.length));
  if (usedIds.length === 0) return [];
  const declared = new Set(repository.areas.map((area) => area.id));
  const shown = new Set(usedIds.flatMap((id) => pathOf(repository.areas, id).map((a) => a.id)));
  const tree = treeOrder(repository.areas.filter((area) => shown.has(area.id))).map(
    ({ area, depth }): FilterOption => ({
      value: prefix + area.id,
      label: area.name,
      description: area.id,
      group: repository.repositoryName,
      depth,
      keywords: pathOf(repository.areas, area.id).map((a) => a.name),
      count: areaCount(repository, area.id, use),
    }),
  );
  const gone = usedIds
    .filter((id) => !declared.has(id))
    .map(
      (id): FilterOption => ({
        value: prefix + id,
        label: id,
        description: 'not in the code map',
        group: repository.repositoryName,
        depth: 0,
        count: countOf(use.counts.functionalArea, prefix + id),
      }),
    );
  return [...tree, ...gone];
}

/** The customer's projects under their products, each with its count. */
export function projectOptions(products: readonly ChoiceProduct[], counts: Counts): FilterOption[] {
  return products.flatMap((product) =>
    product.projects.map((project) => ({
      value: project.id,
      label: project.name,
      group: product.name,
      keywords: [product.name],
      count: countOf(counts.project, project.id),
    })),
  );
}

// ── Created by (stage 4, 11) ────────────────────────────────────────────────

const SYSTEMS_GROUP = 'Systems';

/**
 * People first, then each system that filed work items for the customer, by
 * name, under Systems; each with its count over every work item of the
 * customer. A system still in the filter but named nowhere is kept, by its id.
 */
export function createdByOptions(
  list: Pick<WorkItemListResponse, 'counts' | 'names'>,
  selected: readonly string[],
): FilterOption[] {
  const named = Object.entries(list.names.systems)
    .map(([id, system]) => ({ id, name: system.name }))
    .toSorted((a, b) => a.name.localeCompare(b.name));
  const unnamed = selected
    .filter((value) => value !== CREATED_BY_PEOPLE && !named.some((system) => system.id === value))
    .map((id) => ({ id, name: id }));
  return [
    {
      value: CREATED_BY_PEOPLE,
      label: 'People',
      count: countOf(list.counts.createdBy, CREATED_BY_PEOPLE),
    },
    ...[...named, ...unnamed].map(
      (system): FilterOption => ({
        value: system.id,
        label: system.name,
        group: SYSTEMS_GROUP,
        count: countOf(list.counts.createdBy, system.id),
      }),
    ),
  ];
}

/**
 * What the Created by chip says: the one choice's name; "Systems" when it
 * holds every system and no people; else names for two, or how many.
 */
export function createdBySummary(
  options: readonly FilterOption[],
  values: readonly string[],
): string {
  const systems = options.filter((option) => option.value !== CREATED_BY_PEOPLE);
  const everySystem =
    values.length > 1 &&
    !values.includes(CREATED_BY_PEOPLE) &&
    systems.every((system) => values.includes(system.value));
  if (everySystem) return 'Systems';
  return optionSummary(options, values, 'choices');
}

/** A chip's summary from its menu's labels: names for one or two, else how many. */
export function optionSummary(
  options: readonly FilterOption[],
  values: readonly string[],
  plural: string,
): string {
  return summaryOf(
    values,
    (value) => options.find((option) => option.value === value)?.label ?? value,
    plural,
  );
}
