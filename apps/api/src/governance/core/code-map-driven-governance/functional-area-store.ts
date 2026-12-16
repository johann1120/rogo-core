// The functional area store: every repository's compiled code map, held in
// memory and refreshed from the code (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 1). Every picker and list reads functional areas from here, never from
// git.
//
// It is a cache of the code map, never a second copy of it. The map is what a
// repository commits to `_rogo/policy.yaml` on its default branch and lives
// nowhere else. Governance publishes only its identity to the revision store, so admission
// can validate evidence without Git. A restart starts empty and the first read compiles on demand.
//
// Activities do not read it: they compile from their worktree at the commit
// they run at, which is the map as it was, not as it is.
//
// Rogo's, not the work items feature's: the intake compose card, the CR page's
// editor and the work items all read the same store.

import type { CompiledAreaIndex, DocumentIndex } from '@rogo/api-schemas';

import { getLogger } from '../../../logger.js';
import { getRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import { isDeliverable } from '../document-driven-governance/select.js';

import { ancestorsOf, definitionsOf, resolveIds } from './hierarchy.js';
import { hasCodeMap, isInvalid } from './labels.js';

// The tree's walks live in hierarchy.ts, the one validated traversal; they
// are re-exported here because every reader of the store imports them here.
export { ancestorsOf, descendantsOf } from './hierarchy.js';

export interface RepositoryAreaMap {
  repositoryId: string;
  // As compiled, so `declaredAreas`, `areaLine` and `resolveLabels` work on it
  // unchanged. A repository with no code map has `format: 'none'`; one whose
  // branch could not be read, `format: 'unreadable'`.
  index: CompiledAreaIndex;
  // The repository's `_rogo/` documents on the same branch: an Ask purpose
  // reads the instructions bound to a draft's functional areas from here.
  documents: DocumentIndex;
  // The default branch's tip it was compiled from; null when the branch could
  // not be read (the index then says why in its warnings).
  headSha: string | null;
  // When the head was last checked, whether or not it had moved.
  refreshedAt: Date;
}

export interface IFunctionalAreaStore {
  // The repository's map; compiled on demand the first time it is asked for.
  // Null when no such repository is registered.
  get(repositoryId: string): Promise<RepositoryAreaMap | null>;
  // Fetches the repository, and recompiles when its default branch moved.
  refresh(repositoryId: string): Promise<RepositoryAreaMap | null>;
  // Every registered repository, one at a time.
  refreshAll(): Promise<void>;
}

let _impl: IFunctionalAreaStore | undefined;

export function registerFunctionalAreaStore(impl: IFunctionalAreaStore): void {
  _impl = impl;
}

export function getFunctionalAreaStore(): IFunctionalAreaStore {
  if (!_impl) {
    throw new Error('IFunctionalAreaStore not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetFunctionalAreaStore(): void {
  _impl = undefined;
}

// ── the tree ────────────────────────────────────────────────────────────────
//
// Functional areas are a tree: the central list's `parent` (old format: a
// folder naming its own `functionalArea` with a `parent`). Every reader uses
// the tree, not a flat list: a filter on a parent covers its children, and a
// document or prompt bound to a parent reaches them.

// A repository's map as a plain tree of its declared areas, in the map's
// order: what the Dashboard's Functional areas view draws
// (_plans/initiatives-and-epics/detailed-design-stage3.md, chunk 5). Built
// from the definitions, so a functional area with no folder of its own (a
// grouping node) is in it with its children under it.
export interface AreaTree {
  areas: {
    id: string;
    name: string;
    parent: string | null;
    depth: number;
    crossCutting: boolean;
    // Ids it was known by (the central list's `formerly`; [] in the old
    // format): an id a store still holds resolves through them
    // (`resolveTreeIds`, plan step 2.4).
    formerly: string[];
  }[];
  // False when it commits neither a central list nor a `_rogo/policy.yaml`.
  hasCodeMap: boolean;
  // The map cannot be trusted as a hierarchy (`isInvalid`): the branch could
  // not be read, or the central list is broken. Work must not start on its own
  // against it (plan, Phase 5).
  invalid: boolean;
  // The central list's hub files, exact paths (plan decision 1.9).
  hubs: string[];
  refreshedAt: string;
}

export function areaTreeOf(map: RepositoryAreaMap): AreaTree {
  return {
    areas: definitionsOf(map.index).map((definition) => ({
      id: definition.id,
      name: definition.name,
      parent: definition.parent,
      depth: definition.depth,
      crossCutting: definition.crossCutting,
      formerly: [...definition.formerly],
    })),
    hasCodeMap: hasCodeMap(map.index),
    invalid: isInvalid(map.index),
    hubs: [...map.index.hubs],
    refreshedAt: map.refreshedAt.toISOString(),
  };
}

// Refresh time is not a map revision: unchanged semantics reuse the same evidence identity.
export function areaTreeVersionOf(tree: AreaTree): string {
  return sha256(
    canonicalJson({
      areas: tree.areas,
      hubs: tree.hubs,
      invalid: tree.invalid,
      hasCodeMap: tree.hasCodeMap,
    }),
  );
}

// ── walks over a tree ───────────────────────────────────────────────────────
//
// The readers that hold only an `AreaTree` (the Dispatcher, the Dashboard,
// capabilities) walk it here, with hierarchy.ts's semantics: validated (a
// parent the tree does not define is no parent; the first entry of an id
// wins) and cycle-safe whatever the tree holds.

type TreeLike = { areas: readonly { id: string; parent: string | null }[] } | null | undefined;

function parentsIn(tree: TreeLike): Map<string, string | null> {
  const areas = tree?.areas ?? [];
  const ids = new Set(areas.map((area) => area.id));
  const parentOf = new Map<string, string | null>();
  for (const area of areas) {
    if (parentOf.has(area.id)) continue;
    const parent = area.parent;
    parentOf.set(area.id, parent !== null && parent !== area.id && ids.has(parent) ? parent : null);
  }
  return parentOf;
}

function ancestorsByParent(parentOf: ReadonlyMap<string, string | null>, id: string): string[] {
  const out: string[] = [];
  let parent = parentOf.get(id) ?? null;
  while (parent !== null && parent !== id && !out.includes(parent)) {
    out.push(parent);
    parent = parentOf.get(parent) ?? null;
  }
  return out;
}

/** The functional areas above `id` in the tree, nearest first, not itself.
 *  Empty for an id the tree does not define. */
export function treeAncestorsOf(tree: TreeLike, id: string): string[] {
  return ancestorsByParent(parentsIn(tree), id);
}

/** Every functional area under `id` in the tree, at any depth, breadth
 *  first, not itself. */
export function treeDescendantsOf(tree: TreeLike, id: string): string[] {
  const children = new Map<string, string[]>();
  for (const [child, parent] of parentsIn(tree)) {
    if (parent !== null) children.set(parent, [...(children.get(parent) ?? []), child]);
  }
  const out: string[] = [];
  const queue = [...(children.get(id) ?? [])];
  while (queue.length > 0) {
    const next = queue.shift();
    if (next === undefined || next === id || out.includes(next)) continue;
    out.push(next);
    queue.push(...(children.get(next) ?? []));
  }
  return out;
}

/** Whether two functional areas of the tree overlap: the same, or one above
 *  the other. Siblings do not meet. Ids are compared as given — resolve
 *  former ids first (`resolveTreeIds`). */
export function treeMeet(tree: TreeLike, a: string, b: string): boolean {
  if (a === b) return true;
  const parentOf = parentsIn(tree);
  return ancestorsByParent(parentOf, a).includes(b) || ancestorsByParent(parentOf, b).includes(a);
}

/**
 * Ids as they are now, over a tree rather than an index — for the readers
 * that hold only an `AreaTree` (the Dispatcher, the Dashboard, capabilities).
 * The same answer as `resolveIds` (hierarchy.ts): a current id stays itself,
 * a former id becomes every functional area listing it in `formerly` (a split
 * resolves to all of its parts), an id that is neither stays as it is for the
 * reader to judge. Duplicates dropped, first occurrence's order kept. No tree:
 * the ids as given.
 */
export function resolveTreeIds(
  tree: { areas: readonly { id: string; formerly: readonly string[] }[] } | null | undefined,
  ids: readonly string[],
): string[] {
  const current = new Set((tree?.areas ?? []).map((area) => area.id));
  const formerOf = new Map<string, string[]>();
  for (const area of tree?.areas ?? []) {
    for (const former of area.formerly) {
      formerOf.set(former, [...(formerOf.get(former) ?? []), area.id]);
    }
  }
  const out = new Set<string>();
  for (const id of ids) {
    for (const resolved of current.has(id) ? [id] : (formerOf.get(id) ?? [id])) {
      out.add(resolved);
    }
  }
  return [...out];
}

// A push to a repository Rogo knows, on its default branch → refresh that
// repository's map at once, as the reconciler does for a CR branch. Anything
// else is not a change to a map. Returns whether a refresh ran.
export async function refreshAreasForPush(
  repoFullName: string | undefined,
  ref: string,
): Promise<boolean> {
  if (repoFullName === undefined) return false;
  const repo = await getRepositoryService().findByGithubFullName(repoFullName);
  if (!repo || ref !== `refs/heads/${repo.defaultBranch}`) return false;
  await getFunctionalAreaStore().refresh(repo.id);
  return true;
}

// A repository's target branch changed → refresh its map at once (fetch, then read the new
// branch), so the next read answers from the new branch instead of waiting for the periodic
// refresh — a repository with an ssh URL gets no push webhook, so that wait was up to
// `FUNCTIONAL_AREA_REFRESH_INTERVAL_MS`. The change is already saved: a failure is logged, never
// thrown, and the periodic refresh tries again. A branch git cannot read reads `unreadable`.
export async function refreshAreasForTargetBranch(repositoryId: string): Promise<void> {
  try {
    await getFunctionalAreaStore().refresh(repositoryId);
  } catch (error) {
    getLogger().warn({ repositoryId, err: error }, 'functional_areas.branch_change_refresh_failed');
  }
}

// The instructions a repository writes for an Ask purpose, for these of its
// functional areas: every deliverable `_rogo/` document that names the purpose
// in `activities` (as it would an activity type) and is bound to one of the
// areas or an area above one — a document on a parent reaches its children —
// or to no area at all (repository-wide). In the documents' order. Former ids
// resolve first, on both sides: an area a draft or a change request still
// names by its old id, and a document still bound to one (plan step 2.4).
export function instructionsFor(
  map: RepositoryAreaMap,
  purpose: string,
  areaIds: readonly string[],
): string[] {
  const reached = new Set(
    resolveIds(map.index, areaIds).flatMap((id) => [id, ...ancestorsOf(map.index, id)]),
  );
  const out: string[] = [];
  for (const doc of map.documents.documents) {
    if (!isDeliverable(doc) || doc.excludeActivities.includes(purpose)) continue;
    const instruction = new Map(Object.entries(doc.activities)).get(purpose);
    if (instruction === undefined) continue;
    if (
      doc.functionalAreas.length > 0 &&
      !resolveIds(map.index, doc.functionalAreas).some((id) => reached.has(id))
    ) {
      continue;
    }
    out.push(instruction);
  }
  return out;
}
