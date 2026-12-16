// Shared search, filter options and stable work-item ordering for Delivery and Areas.

import type {
  InFlightItem as AnyInFlightItem,
  FunctionalArea,
  InFlightChangeRequestItem,
  InFlightHistoryItem,
  InFlightLiveItem as InFlightItem,
  InFlightState,
  InFlightLiveView as InFlightView,
  RepositoryFunctionalAreas,
  WorkItemKind,
} from '@rogo/api-schemas';
import type { FilterState, FlightFilters, GroupBy } from '@/dispatch/lib/flightFilters';
import { pathOf, treeOrder } from '@/governance/components/functional-areas/areaTree';
import { WORK_ITEM_KIND } from '@/shared/lib/status';

// ── One item ────────────────────────────────────────────────────────────────

/** Where the State filter counts a state: held is running work an outage stopped, so Moving. */
export function bucketOf(state: InFlightState): FilterState {
  return state === 'held' ? 'moving' : state;
}

export function isDone(item: InFlightItem): item is InFlightChangeRequestItem {
  return item.type === 'change_request' && item.state === 'done';
}

export function kindOf(item: AnyInFlightItem, view: InFlightView): WorkItemKind | null {
  if (item.workItemId === null) return null;
  return view.workItems[item.workItemId]?.kind ?? null;
}

/**
 * The projects an item is in: a change request's is its repository's; an
 * intake has no repository yet, so it is in its work item's projects.
 */
function projectsOf(item: AnyInFlightItem, view: InFlightView): string[] {
  if (item.type !== 'change_request') return view.workItems[item.workItemId]?.projectIds ?? [];
  const project = view.repositories[item.repositoryId]?.projectId;
  return project === undefined ? [] : [project];
}

/**
 * The areas an item touches, as `repositoryId:areaId`: those its work item
 * targets, and for a change request those it declared and those its
 * committed phases changed. An intake touches its work item's targets.
 */
export function areaKeysOf(item: AnyInFlightItem, view: InFlightView): string[] {
  const workItem = item.workItemId === null ? undefined : view.workItems[item.workItemId];
  const keys = new Set(
    (workItem?.targets ?? []).map((target) => `${target.repositoryId}:${target.functionalAreaId}`),
  );
  if (item.type === 'change_request') {
    for (const id of [...item.areas.declared, ...item.areas.changed.map((c) => c.areaId)]) {
      keys.add(`${item.repositoryId}:${id}`);
    }
  }
  return [...keys];
}

// The areas under `id` in its map, itself included.
function subtreeOf(areas: readonly FunctionalArea[], id: string): string[] {
  return areas
    .filter((area) => pathOf(areas, area.id).some((ancestor) => ancestor.id === id))
    .map((area) => area.id);
}

/** The filter's areas and every area under each: a parent covers its children. */
export function expandAreas(
  selected: readonly string[],
  trees: readonly RepositoryFunctionalAreas[],
): Set<string> {
  const wanted = new Set<string>(selected);
  for (const key of selected) {
    const at = key.indexOf(':');
    const repositoryId = key.slice(0, at);
    const areaId = key.slice(at + 1);
    const tree = trees.find((t) => t.repositoryId === repositoryId);
    if (tree === undefined) continue;
    for (const id of subtreeOf(tree.areas, areaId)) wanted.add(`${repositoryId}:${id}`);
  }
  return wanted;
}

export function searchText(
  item: AnyInFlightItem | InFlightHistoryItem,
  view: Pick<InFlightView, 'workItems'>,
): string {
  const workItem =
    ('workItem' in item ? item.workItem : null) ??
    (item.workItemId === null ? undefined : view.workItems[item.workItemId]);
  const own =
    item.type === 'intake'
      ? `Intake ${String(item.number)}`
      : `${item.displayNumber} ${item.title}`;
  return `${own} ${workItem?.displayNumber ?? ''} ${workItem?.title ?? ''}`.toLowerCase();
}

export interface MatchContext {
  readonly view: InFlightView;
  /** `expandAreas` of the filter; null when the filter is off. */
  readonly wantedAreas: ReadonlySet<string> | null;
}

interface Ignoring {
  readonly state?: boolean;
  readonly station?: boolean;
}

/** Whether an item passes the filters; the column ignores State, the header ignores Station. */
export function matches(
  item: AnyInFlightItem,
  filters: FlightFilters,
  context: MatchContext,
  ignoring: Ignoring = {},
): boolean {
  if (ignoring.state !== true && !filters.states.includes(bucketOf(item.state))) return false;
  if (filters.kinds.length > 0) {
    const kind = kindOf(item, context.view);
    if (kind === null || !filters.kinds.includes(kind)) return false;
  }
  if (context.wantedAreas !== null) {
    const wanted = context.wantedAreas;
    if (!areaKeysOf(item, context.view).some((key) => wanted.has(key))) return false;
  }
  if (filters.projects.length > 0) {
    const projects = projectsOf(item, context.view);
    if (!projects.some((project) => filters.projects.includes(project))) return false;
  }
  if (
    ignoring.station !== true &&
    filters.station !== null &&
    (item.type === 'work_item_ready' || item.station !== filters.station)
  ) {
    return false;
  }
  const q = filters.q.trim().toLowerCase();
  return q === '' || searchText(item, context.view).includes(q);
}

// ── The order, held still ───────────────────────────────────────────────────

const NO_WORK_ITEM = 'no-work-item';
const INTAKES = 'intakes';
const EVERYTHING = 'all';

function groupKeyOf(item: InFlightItem, group: GroupBy): string {
  switch (group) {
    case 'work_item': {
      return item.workItemId ?? NO_WORK_ITEM;
    }
    case 'repository': {
      return item.type === 'intake' ? INTAKES : item.repositoryId;
    }
    case 'none': {
      return EVERYTHING;
    }
  }
}

function enteredMs(item: InFlightItem): number {
  const ms = Date.parse(item.enteredAt);
  return Number.isNaN(ms) ? Number.POSITIVE_INFINITY : ms;
}

// Inside a work item the plan's order; elsewhere the order work entered the
// line. A change request before an intake.
function compareRows(a: InFlightItem, b: InFlightItem, group: GroupBy): number {
  if (a.type !== b.type) return a.type === 'intake' ? 1 : -1;
  if (group === 'work_item' && a.type === 'change_request' && b.type === 'change_request') {
    const byPosition =
      (a.position ?? Number.POSITIVE_INFINITY) - (b.position ?? Number.POSITIVE_INFINITY);
    if (byPosition !== 0 && !Number.isNaN(byPosition)) return byPosition;
  }
  return enteredMs(a) - enteredMs(b) || a.number - b.number;
}

export interface Order {
  readonly groups: readonly string[];
  readonly items: readonly string[];
}

/** The order of open work before anything held it: oldest first, intakes last. */
export function naturalOrder(items: readonly InFlightItem[], group: GroupBy): Order {
  const byGroup = new Map<string, InFlightItem[]>();
  for (const item of items) {
    if (isDone(item)) continue;
    const key = groupKeyOf(item, group);
    byGroup.set(key, [...(byGroup.get(key) ?? []), item]);
  }
  const oldest = (rows: readonly InFlightItem[]): number =>
    Math.min(...rows.map((row) => enteredMs(row)));
  const groups = [...byGroup.entries()]
    .toSorted(([ka, a], [kb, b]) => {
      if ((ka === INTAKES) !== (kb === INTAKES)) return ka === INTAKES ? 1 : -1;
      return oldest(a) - oldest(b) || ka.localeCompare(kb);
    })
    .map(([key, rows]) => ({ key, rows: rows.toSorted((a, b) => compareRows(a, b, group)) }));
  return {
    groups: groups.map((g) => g.key),
    items: groups.flatMap((g) => g.rows.map((row) => row.id)),
  };
}

/** Keep what was where it was; what is new goes last, in its own order; what went is dropped. */
export function holdOrder(previous: readonly string[], next: readonly string[]): string[] {
  const nextSet = new Set(next);
  const previousSet = new Set(previous);
  return [
    ...previous.filter((key) => nextSet.has(key)),
    ...next.filter((key) => !previousSet.has(key)),
  ];
}

// ── The filter menus ────────────────────────────────────────────────────────

export interface FilterOption {
  readonly value: string;
  readonly label: string;
  readonly count: number;
  readonly group?: string;
  readonly depth?: number;
  readonly description?: string;
  readonly keywords?: readonly string[];
}

/** The kinds in the Work Items list's order. */
const KIND_ORDER: readonly WorkItemKind[] = ['initiative', 'epic', 'request', 'bug', 'tech_debt'];

// What the menus count over: open work, and finished work when it was read.
function countable(view: InFlightView, filters: FlightFilters): InFlightItem[] {
  return view.items.filter((item) => !isDone(item) || filters.states.includes('done'));
}

export function kindOptions(view: InFlightView, filters: FlightFilters): FilterOption[] {
  const items = countable(view, filters);
  return KIND_ORDER.map((kind) => ({
    value: kind,
    // eslint-disable-next-line security/detect-object-injection -- closed literal map
    label: WORK_ITEM_KIND[kind].plural,
    count: items.filter((item) => kindOf(item, view) === kind).length,
  }));
}

export function projectOptions(view: InFlightView, filters: FlightFilters): FilterOption[] {
  const items = countable(view, filters);
  return Object.values(view.projects)
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map((project) => ({
      value: project.id,
      label: project.name,
      count: items.filter((item) => projectsOf(item, view).includes(project.id)).length,
    }));
}

/**
 * Each repository's tree as far as the work in flight touches it (and the
 * filter holds): the touched areas and the areas above them, each parent
 * before its children. A parent's count is the work under it, each once.
 */
// How many items touch any of `keys`.
type CountTouching = (keys: ReadonlySet<string>) => number;

// One repository's tree as far as `touched` reaches, each parent before its children.
function treeOptions(
  tree: RepositoryFunctionalAreas,
  touched: ReadonlySet<string>,
  countTouching: CountTouching,
): FilterOption[] {
  const prefix = `${tree.repositoryId}:`;
  const usedIds = [...touched]
    .filter((key) => key.startsWith(prefix))
    .map((key) => key.slice(prefix.length));
  const shown = new Set(usedIds.flatMap((id) => pathOf(tree.areas, id).map((a) => a.id)));
  return treeOrder(tree.areas.filter((area) => shown.has(area.id))).map(({ area, depth }) => ({
    value: prefix + area.id,
    label: area.name,
    description: area.id,
    group: tree.repositoryName,
    depth,
    keywords: pathOf(tree.areas, area.id).map((a) => a.name),
    count: countTouching(new Set(subtreeOf(tree.areas, area.id).map((id) => prefix + id))),
  }));
}

/**
 * Each repository's tree as far as the work in flight touches it (and the
 * filter holds): the touched areas and the areas above them, each parent
 * before its children. A parent's count is the work under it, each once.
 */
export function areaOptions(
  view: InFlightView,
  filters: FlightFilters,
  trees: readonly RepositoryFunctionalAreas[],
): FilterOption[] {
  const items = countable(view, filters).map((item) => areaKeysOf(item, view));
  const touched = new Set([...items.flat(), ...filters.areas]);
  const countTouching: CountTouching = (keys) =>
    items.filter((itemKeys) => itemKeys.some((key) => keys.has(key))).length;
  return trees.flatMap((tree) => treeOptions(tree, touched, countTouching));
}

/** The legacy pipeline's facts, excluding standalone work-item close decisions. */
export function liveFlightView(view: import('@rogo/api-schemas').InFlightView): InFlightView {
  return {
    ...view,
    items: view.items.filter((item): item is InFlightItem => item.type !== 'work_item_ready'),
  };
}
