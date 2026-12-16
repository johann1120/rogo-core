// What open work touches which functional area
// (_plans/initiatives-and-epics/detailed-design-stage3.md, chunk 5). Pure:
// derived on read from what work items and the CR workflow already publish,
// never recorded. A work item targets an area; a change request declared it,
// or changed files in it (placed with today's code map on the CR workflow's
// side). A change request that changed an area it also declared is one touch,
// `changed`.

import type { AreaTouch, InFlightAreaAnswer, InFlightAreaRow } from '@rogo/api-schemas';

import {
  treeAncestorsOf,
  treeDescendantsOf,
} from '../../../governance/core/code-map-driven-governance/functional-area-store.js';

// One declared area of a repository's code map, as the tree needs it.
export interface AreaNode {
  id: string;
  name: string;
  parent: string | null;
  depth: number;
  crossCutting: boolean;
}

export interface TouchingWorkItem {
  workItemId: string;
  targets: { repositoryId: string; functionalAreaId: string }[];
}

export interface TouchingChangeRequest {
  id: string;
  repositoryId: string;
  areas: {
    declared: string[];
    changed: { areaId: string; files: number; undeclared: boolean }[];
    unclaimed: number;
    // Where its detailed design lands (_plans/mvp-rework/10-cr-orchestration.md).
    designed?: string[] | undefined;
  };
}

export interface AreaIndex {
  // `<repositoryId>:<areaId>` → every touch of that area, not its children's.
  touches: Map<string, AreaTouch[]>;
  // Per repository, the change requests with files no area claims.
  unclaimed: Map<string, { id: string; files: number }[]>;
}

export function areaKey(repositoryId: string, areaId: string): string {
  return `${repositoryId}:${areaId}`;
}

type AddTouch = (repositoryId: string, areaId: string, touch: AreaTouch) => void;

// A work item's targets, each area once.
function addTargets(add: AddTouch, item: TouchingWorkItem): void {
  const seen = new Set<string>();
  for (const target of item.targets) {
    const key = areaKey(target.repositoryId, target.functionalAreaId);
    if (seen.has(key)) continue;
    seen.add(key);
    add(target.repositoryId, target.functionalAreaId, {
      kind: 'work_item',
      id: item.workItemId,
      how: 'targets',
    });
  }
}

// A change request's changes, then what it declared and has not changed, then where its detailed
// design lands that it neither declared nor changed (`designed`, 10).
function addChangeRequest(add: AddTouch, cr: TouchingChangeRequest): void {
  const changed = new Set(cr.areas.changed.map((change) => change.areaId));
  for (const change of cr.areas.changed) {
    add(cr.repositoryId, change.areaId, {
      kind: 'change_request',
      id: cr.id,
      how: 'changed',
      files: change.files,
      undeclared: change.undeclared,
    });
  }
  for (const areaId of new Set(cr.areas.declared)) {
    if (changed.has(areaId)) continue;
    add(cr.repositoryId, areaId, { kind: 'change_request', id: cr.id, how: 'declared' });
  }
  const declared = new Set(cr.areas.declared);
  for (const areaId of new Set(cr.areas.designed)) {
    if (changed.has(areaId) || declared.has(areaId)) continue;
    add(cr.repositoryId, areaId, { kind: 'change_request', id: cr.id, how: 'designed' });
  }
}

export function areaIndex(
  workItems: readonly TouchingWorkItem[],
  changeRequests: readonly TouchingChangeRequest[],
): AreaIndex {
  const touches = new Map<string, AreaTouch[]>();
  const add: AddTouch = (repositoryId, areaId, touch) => {
    const key = areaKey(repositoryId, areaId);
    touches.set(key, [...(touches.get(key) ?? []), touch]);
  };
  for (const item of workItems) addTargets(add, item);
  const unclaimed = new Map<string, { id: string; files: number }[]>();
  for (const cr of changeRequests) {
    addChangeRequest(add, cr);
    if (cr.areas.unclaimed > 0) {
      unclaimed.set(cr.repositoryId, [
        ...(unclaimed.get(cr.repositoryId) ?? []),
        { id: cr.id, files: cr.areas.unclaimed },
      ]);
    }
  }
  return { touches, unclaimed };
}

// Each area under its parent, in the code map's order, cross-cutting ones
// last at every level. An area whose parent is not in the map is a root.
export function treeOrder(areas: readonly AreaNode[]): AreaNode[] {
  const ids = new Set(areas.map((area) => area.id));
  const children = new Map<string | null, AreaNode[]>();
  for (const area of areas) {
    const parent = area.parent !== null && ids.has(area.parent) ? area.parent : null;
    children.set(parent, [...(children.get(parent) ?? []), area]);
  }
  const out: AreaNode[] = [];
  const seen = new Set<string>();
  const visit = (parent: string | null): void => {
    const level = (children.get(parent) ?? []).toSorted(
      (a, b) => Number(a.crossCutting) - Number(b.crossCutting),
    );
    for (const area of level) {
      if (seen.has(area.id)) continue;
      seen.add(area.id);
      out.push(area);
      visit(area.id);
    }
  };
  visit(null);
  return out;
}

// Every area under `areaId`, at any depth, not itself: the store's one walk
// over a tree (validated, cycle-safe).
export function areasUnder(areas: readonly AreaNode[], areaId: string): string[] {
  return treeDescendantsOf({ areas }, areaId);
}

function workKey(touch: Pick<AreaTouch, 'kind' | 'id'>): string {
  return `${touch.kind}:${touch.id}`;
}

// Distinct work touching any of these areas of the repository.
function distinctWork(index: AreaIndex, repositoryId: string, areaIds: readonly string[]): number {
  const work = new Set<string>();
  for (const areaId of areaIds) {
    for (const touch of index.touches.get(areaKey(repositoryId, areaId)) ?? []) {
      work.add(workKey(touch));
    }
  }
  return work.size;
}

// Every area of the repository's map in tree order, each with its own touches
// and its count of distinct work, itself and under it.
export function areaRows(
  index: AreaIndex,
  repositoryId: string,
  areas: readonly AreaNode[],
): InFlightAreaRow[] {
  return treeOrder(areas).map((area) => ({
    id: area.id,
    name: area.name,
    parent: area.parent,
    depth: area.depth,
    crossCutting: area.crossCutting,
    touches: index.touches.get(areaKey(repositoryId, area.id)) ?? [],
    count: distinctWork(index, repositoryId, [area.id, ...areasUnder(areas, area.id)]),
  }));
}

// Distinct work touching the repository: any area of it, or files no area claims.
export function repositoryCount(index: AreaIndex, repositoryId: string): number {
  const work = new Set<string>();
  for (const [key, touches] of index.touches) {
    if (!key.startsWith(`${repositoryId}:`)) continue;
    for (const touch of touches) work.add(workKey(touch));
  }
  for (const entry of index.unclaimed.get(repositoryId) ?? []) {
    work.add(workKey({ kind: 'change_request', id: entry.id }));
  }
  return work.size;
}

// Distinct open work touching any member of a capability or anything under one, in every
// repository (stage 4, 10): a member counts with everything under it, as a functional area does.
export function capabilityCount(
  index: AreaIndex,
  members: readonly { repositoryId: string; functionalAreaId: string }[],
  areasOf: (repositoryId: string) => readonly AreaNode[],
): number {
  const work = new Set<string>();
  for (const member of members) {
    const scope = [
      member.functionalAreaId,
      ...areasUnder(areasOf(member.repositoryId), member.functionalAreaId),
    ];
    for (const id of scope) {
      for (const touch of index.touches.get(areaKey(member.repositoryId, id)) ?? []) {
        work.add(workKey(touch));
      }
    }
  }
  return work.size;
}

// Every touch of a capability's members and of everything under each, with the repository and
// functional area it touches (stage 4, 10): the chips of its row on Across repositories. Each
// functional area once, when a member is listed twice.
export function capabilityTouches(
  index: AreaIndex,
  members: readonly { repositoryId: string; functionalAreaId: string }[],
  areasOf: (repositoryId: string) => readonly AreaNode[],
): (AreaTouch & { repositoryId: string; functionalAreaId: string })[] {
  const out: (AreaTouch & { repositoryId: string; functionalAreaId: string })[] = [];
  const seen = new Set<string>();
  for (const member of members) {
    const { repositoryId, functionalAreaId } = member;
    for (const id of [functionalAreaId, ...areasUnder(areasOf(repositoryId), functionalAreaId)]) {
      const key = areaKey(repositoryId, id);
      if (seen.has(key)) continue;
      seen.add(key);
      for (const touch of index.touches.get(key) ?? []) {
        out.push({ ...touch, repositoryId, functionalAreaId: id });
      }
    }
  }
  return out;
}

export type Touching = Pick<InFlightAreaAnswer, 'targets' | 'changed' | 'declared' | 'unclaimed'>;

// The question: what touches the area — it, every area under it and every
// area above it, the areas it meets (_plans/functional-areas/
// functional-area-hierarchy.md, step 2.2: work on a parent overlaps work on
// its child) — grouped by the work that touches them, each with the areas it
// touches them through: the area, then those under it, then those above it,
// nearest first. With no area, the whole repository, files no area claims
// included. A change request that changed any of them is listed as changed,
// not also as declaring.
export function touching(
  index: AreaIndex,
  repositoryId: string,
  areaId: string | null,
  areas: readonly AreaNode[],
): Touching {
  const scope =
    areaId === null
      ? treeOrder(areas).map((area) => area.id)
      : [areaId, ...areasUnder(areas, areaId), ...treeAncestorsOf({ areas }, areaId)];
  const targets = new Map<string, string[]>();
  const changed = new Map<string, { areaId: string; files: number; undeclared: boolean }[]>();
  const declared = new Map<string, string[]>();
  for (const scoped of scope) {
    for (const touch of index.touches.get(areaKey(repositoryId, scoped)) ?? []) {
      if (touch.how === 'targets') {
        targets.set(touch.id, [...(targets.get(touch.id) ?? []), scoped]);
      } else if (touch.how === 'changed') {
        changed.set(touch.id, [
          ...(changed.get(touch.id) ?? []),
          { areaId: scoped, files: touch.files ?? 0, undeclared: touch.undeclared ?? false },
        ]);
      } else {
        declared.set(touch.id, [...(declared.get(touch.id) ?? []), scoped]);
      }
    }
  }
  return {
    targets: [...targets].map(([id, through]) => ({ id, through })),
    changed: [...changed].map(([id, files]) => ({ id, files })),
    declared: [...declared]
      .filter(([id]) => !changed.has(id))
      .map(([id, through]) => ({ id, through })),
    unclaimed: areaId === null ? (index.unclaimed.get(repositoryId) ?? []) : [],
  };
}
