// The Functional areas view as the screen reads it
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6d "The Functional
// areas view", and chunk 5). Pure, no React. The api answers for the
// customer's open work (and finished work when Done is asked for); the
// page's other filters narrow it here, over the touches, so the tree's counts
// and the answer say what the filters leave:
//
// - State: a change request by its state (held counts as Moving, as on the
//   line); a work item has no pipeline state, so an open one stays while any
//   open state is picked, and a finished one needs Done.
// - Type: a work item's kind; a change request's work item's kind.
// - Search: a number or a title, a change request's work item's too.
// - Project: by repository. Everything a tree shows is in its repository, and
//   a repository is in one project, so the filter narrows the tabs.
//
// Across repositories (_plans/initiatives-and-epics/detailed-design-stage4.md, 10): the
// customer's capabilities, each a functional area in several repositories counted as one, with
// its count of open work, its chips and its answer, narrowed by the same filters.

import type {
  AreaTouch,
  InFlightAreaAnswer,
  InFlightAreaRow,
  InFlightAreas,
  InFlightCapabilityAnswer,
  InFlightLiveView as InFlightView,
} from '@rogo/api-schemas';
import { countOf, listOf } from '@rogo/api-schemas/primitives';

import { type FlightFilters, OPEN_STATES } from '@/dispatch/lib/flightFilters';
import { bucketOf } from '@/dispatch/lib/inFlightModel';

type Refs = Pick<InFlightAreas, 'workItems' | 'changeRequests'>;

/** Whether a piece of work passes the filters. */
export type KeepWork = (kind: AreaTouch['kind'], id: string) => boolean;

function matchesText(q: string, ...texts: readonly (string | undefined)[]): boolean {
  return q === '' || texts.join(' ').toLowerCase().includes(q);
}

export function keepWork(filters: FlightFilters, refs: Refs, view: InFlightView): KeepWork {
  const q = filters.q.trim().toLowerCase();
  const anyOpen = filters.states.some((state) => OPEN_STATES.includes(state));
  const workItems = new Map([...Object.entries(view.workItems), ...Object.entries(refs.workItems)]);
  const changeRequests = new Map(Object.entries(refs.changeRequests));
  return (kind, id) => {
    if (kind === 'work_item') {
      const item = workItems.get(id);
      if (item === undefined) return false;
      const finished = item.status === 'done' || item.status === 'canceled';
      if (finished ? !filters.states.includes('done') : !anyOpen) return false;
      if (filters.kinds.length > 0 && !filters.kinds.includes(item.kind)) return false;
      return matchesText(q, item.displayNumber, item.title);
    }
    const cr = changeRequests.get(id);
    if (cr === undefined || !filters.states.includes(bucketOf(cr.state))) return false;
    const workItem = cr.workItemId === null ? undefined : workItems.get(cr.workItemId);
    if (
      filters.kinds.length > 0 &&
      (workItem === undefined || !filters.kinds.includes(workItem.kind))
    ) {
      return false;
    }
    return matchesText(q, cr.displayNumber, cr.title, workItem?.displayNumber, workItem?.title);
  };
}

function workKey(touch: Pick<AreaTouch, 'kind' | 'id'>): string {
  return `${touch.kind}:${touch.id}`;
}

// ── The tree ────────────────────────────────────────────────────────────────

export interface AreaRowView {
  readonly row: InFlightAreaRow;
  /** Its own touches that pass the filters. */
  readonly touches: readonly AreaTouch[];
  /** Distinct work, itself and under it, that passes. */
  readonly count: number;
}

export interface AreaTree {
  readonly rows: readonly AreaRowView[];
  /** The largest count, for the bars. */
  readonly max: number;
  /** Changed files no functional area claims, that pass. */
  readonly unclaimed: readonly AreaTouch[];
  /** Distinct work in the repository that passes. */
  readonly total: number;
}

// Each area and the areas above it, itself first.
function lineageOf(rows: readonly InFlightAreaRow[]): Map<string, string[]> {
  const parents = new Map(rows.map((row) => [row.id, row.parent]));
  return new Map(
    rows.map((row) => {
      const lineage: string[] = [];
      let at: string | null | undefined = row.id;
      while (at !== null && at !== undefined && !lineage.includes(at)) {
        lineage.push(at);
        at = parents.get(at);
      }
      return [row.id, lineage];
    }),
  );
}

export function areaTree(areas: InFlightAreas, keep: KeepWork): AreaTree {
  const lineage = lineageOf(areas.areas);
  const kept = new Map(
    areas.areas.map((row) => [row.id, row.touches.filter((t) => keep(t.kind, t.id))]),
  );
  // Every area's distinct work, counted into itself and each area above it.
  const under = new Map<string, Set<string>>(areas.areas.map((row) => [row.id, new Set()]));
  for (const [id, touches] of kept) {
    for (const above of lineage.get(id) ?? [id]) {
      for (const touch of touches) under.get(above)?.add(workKey(touch));
    }
  }
  const rows = areas.areas.map((row) => ({
    row,
    touches: kept.get(row.id) ?? [],
    count: under.get(row.id)?.size ?? 0,
  }));
  const unclaimed = areas.unclaimed.filter((touch) => keep(touch.kind, touch.id));
  const all = new Set([...[...kept.values()].flat(), ...unclaimed].map((t) => workKey(t)));
  return {
    rows,
    max: Math.max(1, ...rows.map((r) => r.count)),
    unclaimed,
    total: all.size,
  };
}

// ── Folding (_plans/functional-areas/functional-area-hierarchy.md, 4.5) ──────
//
// A code map hundreds of functional areas deep does not read as one list, so
// a row's children show only while it is open. By default a root is open and
// every deeper row closed — the third level (depth ≥ 2) and below hidden —
// and the picked one's ancestors are open, so it is in view. A person's
// chevron clicks (`toggled`, by id) win over both. A collapsed row's count
// already holds everything under it (`areaTree` rolls them up).

export interface FoldedRow extends AreaRowView {
  /** Whether rows sit under it in the list: it gets a chevron. */
  readonly hasChildren: boolean;
  /** Whether its children show; false for a row with none. */
  readonly open: boolean;
}

export function foldTree(
  rows: readonly AreaRowView[],
  toggled: ReadonlyMap<string, boolean>,
  pickedId: string | null,
): FoldedRow[] {
  const byId = new Map(rows.map((view) => [view.row.id, view.row]));
  // A parent not in the list makes its child a root, as in `treeOrder`.
  const parentOf = (id: string): string | null => {
    const parent = byId.get(id)?.parent ?? null;
    return parent !== null && byId.has(parent) ? parent : null;
  };
  // Each id above `id`, nearest first. Stops at a repeat: a map that names a functional area
  // its own ancestor must not hang the screen.
  const above = (id: string): string[] => {
    const ancestors: string[] = [];
    let at = parentOf(id);
    while (at !== null && !ancestors.includes(at) && at !== id) {
      ancestors.push(at);
      at = parentOf(at);
    }
    return ancestors;
  };
  const withChildren = new Set(
    rows.flatMap((view) => {
      const parent = parentOf(view.row.id);
      return parent === null ? [] : [parent];
    }),
  );
  const pickedAbove = new Set(pickedId === null || !byId.has(pickedId) ? [] : above(pickedId));
  const isOpen = (id: string): boolean =>
    toggled.get(id) ?? ((byId.get(id)?.depth ?? 0) < 1 || pickedAbove.has(id));
  return rows
    .filter((view) => above(view.row.id).every((id) => isOpen(id)))
    .map((view) => {
      const hasChildren = withChildren.has(view.row.id);
      return { ...view, hasChildren, open: hasChildren && isOpen(view.row.id) };
    });
}

/** The repositories whose tab shows: those of the picked projects; every one when none is picked. */
export function repositoriesShown(
  repositories: InFlightAreas['repositories'],
  projects: readonly string[],
  view: InFlightView,
): InFlightAreas['repositories'] {
  if (projects.length === 0) return repositories;
  return repositories.filter((repo) => {
    const project = view.repositories[repo.id]?.projectId;
    return project === undefined || projects.includes(project);
  });
}

// ── The answer ──────────────────────────────────────────────────────────────

export type AnswerLists = Pick<
  InFlightAreaAnswer,
  'targets' | 'changed' | 'declared' | 'unclaimed'
>;

export function answerLists(answer: InFlightAreaAnswer, keep: KeepWork): AnswerLists {
  return {
    targets: answer.targets.filter((t) => keep('work_item', t.id)),
    changed: answer.changed.filter((c) => keep('change_request', c.id)),
    declared: answer.declared.filter((d) => keep('change_request', d.id)),
    unclaimed: answer.unclaimed.filter((u) => keep('change_request', u.id)),
  };
}

/** What a summary counts: the work in each list, by id. */
interface CountedLists {
  readonly targets: readonly { readonly id: string }[];
  readonly changed: readonly { readonly id: string }[];
  readonly declared: readonly { readonly id: string }[];
  readonly unclaimed: readonly { readonly id: string }[];
}

/** One sentence of counts: "2 work items and 3 change requests. 1 of them has already changed files here." */
export function answerSummary(lists: CountedLists, open: boolean): string {
  const changing = new Set([...lists.changed, ...lists.unclaimed].map((c) => c.id));
  const changeRequests = new Set([...changing, ...lists.declared.map((d) => d.id)]);
  if (lists.targets.length === 0 && changeRequests.size === 0) {
    return open ? 'No open work touches it.' : 'No work touches it.';
  }
  const counts = `${countOf(lists.targets.length, 'work item')} and ${countOf(changeRequests.size, 'change request')}.`;
  if (changing.size === 0) return counts;
  return `${counts} ${String(changing.size)} of them ${changing.size === 1 ? 'has' : 'have'} already changed files here.`;
}

/**
 * "What open work touches Orchestration in rogo-mvp, and the 1 functional area under it". What
 * touches a functional area includes what touches the functional areas above it, so a deeper one
 * says so: "…in rogo-mvp, the 1 functional area above it and the 2 functional areas under it".
 */
export function answerQuestion(answer: InFlightAreaAnswer): {
  readonly subject: string;
  readonly where: string;
} {
  if (answer.area === null)
    return { subject: answer.repositoryName, where: 'the whole repository' };
  const above = answer.path.length - 1;
  const under = answer.under.length;
  const also = [
    above > 0 ? `the ${countOf(above, 'functional area')} above it` : null,
    under > 0 ? `the ${countOf(under, 'functional area')} under it` : null,
  ].filter((part): part is string => part !== null);
  const joined = also.join(' and ');
  let more = '';
  if (also.length === 1) more = `, and ${joined}`;
  else if (also.length > 1) more = `, ${joined}`;
  return {
    subject: answer.path.map((area) => area.name).join(' › '),
    where: `in ${answer.repositoryName}${more}`,
  };
}

// ── Across repositories (stage 4, 10) ───────────────────────────────────────

/** The `repo` the URL carries for the Across repositories tab; `area` then names the capability. */
export const ACROSS_REPOSITORIES = 'across';

export type CapabilityRow = InFlightAreas['capabilities'][number];
/** A touch of a member, or of a functional area under one, with where it is. */
export type PlacedTouch = CapabilityRow['touches'][number];

export interface CapabilityRowView {
  readonly capability: CapabilityRow;
  /** Its touches that pass the filters, each once. */
  readonly touches: readonly PlacedTouch[];
  /** Distinct work on its members, in every repository, that passes. */
  readonly count: number;
  /** How many repositories its members are in. */
  readonly repositories: number;
}

export interface CapabilityList {
  readonly rows: readonly CapabilityRowView[];
  /** The largest count, for the bars. */
  readonly max: number;
}

export function capabilityList(
  capabilities: readonly CapabilityRow[],
  keep: KeepWork,
): CapabilityList {
  const rows = capabilities.map((capability) => {
    const seen = new Set<string>();
    const touches = capability.touches.filter((touch) => {
      const key = `${workKey(touch)}:${touch.how}:${touch.repositoryId}:${touch.functionalAreaId}`;
      if (seen.has(key) || !keep(touch.kind, touch.id)) return false;
      seen.add(key);
      return true;
    });
    return {
      capability,
      touches,
      count: new Set(touches.map((touch) => workKey(touch))).size,
      repositories: new Set(capability.members.map((member) => member.repositoryId)).size,
    };
  });
  return { rows, max: Math.max(1, ...rows.map((row) => row.count)) };
}

/** The capability the tab shows: the link's, else the first; null when there is none. */
export function capabilityShown(
  capabilities: readonly CapabilityRow[],
  capabilityId: string | null,
): CapabilityRow | null {
  return (
    capabilities.find((capability) => capability.id === capabilityId) ?? capabilities.at(0) ?? null
  );
}

/** A functional area of one repository. */
export interface PlacedArea {
  readonly repositoryId: string;
  readonly areaId: string;
}

export interface CapabilityLists {
  /** Work items that target a member or a functional area under one, and through which. */
  readonly targets: readonly { readonly id: string; readonly through: readonly PlacedArea[] }[];
  /** Change requests that changed one: the files per functional area. */
  readonly changed: readonly {
    readonly id: string;
    readonly files: readonly (PlacedArea & {
      readonly files: number;
      readonly undeclared: boolean;
    })[];
  }[];
  /** Those that declared one and changed none of them yet. */
  readonly declared: readonly { readonly id: string; readonly through: readonly PlacedArea[] }[];
  readonly unclaimed: readonly never[];
}

// Entries by id, in the order first met, each gathering what it met.
function gather<T>(entries: Map<string, T[]>, id: string, more: readonly T[]): void {
  entries.set(id, [...(entries.get(id) ?? []), ...more]);
}

function placedIn(repositoryId: string, areaIds: readonly string[]): PlacedArea[] {
  return areaIds.map((areaId) => ({ repositoryId, areaId }));
}

/**
 * The members' answers as one, narrowed by the filters: a work item or change request met in
 * two members is one entry, and a change request that changed any member is listed as changed,
 * not also as declaring.
 */
export function capabilityLists(answer: InFlightCapabilityAnswer, keep: KeepWork): CapabilityLists {
  const targets = new Map<string, PlacedArea[]>();
  const changed = new Map<string, (PlacedArea & { files: number; undeclared: boolean })[]>();
  const declared = new Map<string, PlacedArea[]>();
  for (const member of answer.members) {
    const { repositoryId } = member;
    for (const target of member.targets.filter((t) => keep('work_item', t.id))) {
      gather(targets, target.id, placedIn(repositoryId, target.through));
    }
    for (const change of member.changed.filter((c) => keep('change_request', c.id))) {
      gather(
        changed,
        change.id,
        change.files.map((file) => ({ repositoryId, ...file })),
      );
    }
    for (const entry of member.declared.filter((d) => keep('change_request', d.id))) {
      gather(declared, entry.id, placedIn(repositoryId, entry.through));
    }
  }
  return {
    targets: [...targets].map(([id, through]) => ({ id, through })),
    changed: [...changed].map(([id, files]) => ({ id, files })),
    declared: [...declared]
      .filter(([id]) => !changed.has(id))
      .map(([id, through]) => ({ id, through })),
    unclaimed: [],
  };
}

/**
 * "What open work touches Payments", "a capability: Payments and the 1 functional area under it
 * in ledgerly-api and Payments UI in ledgerly-web". A member gone from its code map says so, by
 * its id.
 */
export function capabilityQuestion(answer: InFlightCapabilityAnswer): {
  readonly subject: string;
  readonly where: string;
} {
  const members = answer.members.map((member) => {
    if (member.area === null) {
      return `${member.functionalAreaId} (not in the code map) in ${member.repositoryName}`;
    }
    const under = member.under.length;
    const below = under === 0 ? '' : ` and the ${countOf(under, 'functional area')} under it`;
    return `${member.area.name}${below} in ${member.repositoryName}`;
  });
  return { subject: answer.capability.name, where: `a capability: ${listOf(members)}` };
}

/** Each functional area's name the answer knows, by `repositoryId:areaId`. */
export function capabilityAreaNames(answer: InFlightCapabilityAnswer): ReadonlyMap<string, string> {
  return new Map(
    answer.members.flatMap((member) =>
      [...(member.area === null ? [] : [member.area]), ...member.under].map(
        (area) => [`${member.repositoryId}:${area.id}`, area.name] as const,
      ),
    ),
  );
}
