// The functional-area hierarchy: ONE validated traversal over a compiled
// index's definitions, which every reader asks instead of walking parents of
// its own (_plans/functional-areas/functional-area-hierarchy.md, Phase 2).
//
//   ancestorsOf / descendantsOf   the tree, either way
//   meet                          same, ancestor or descendant
//   resolveIds                    former ids → current ones
//   meetingIds                    every id meeting a set, for set membership
//   coverageOf / coveredLabels    the folders a functional area covers, and
//                                 the strictest labels over them
//
// A functional area COVERS its own folders and its descendants' folders: a
// parent is the sum of its children. A folder whose policy gives the id only
// to some of its files (`files:`) is one of its folders too — the labels are
// the folder's either way. A folderless one (a leaf with no folder
// yet) covers what its nearest ancestor with folders covers. Coverage is by
// folder ENTRY, never by path prefix: a folder carved out for another
// functional area, or under a `coversSubfolders: false` policy, is not part
// of it, and `filesForAreas` (labels.ts) is the per-file answer.
//
// Validated and cycle-safe whatever the index holds: a parent the
// definitions do not have is no parent, a walk stops where it has been. The
// compiler already demotes unknown parents and cycles (and records the error
// that makes the index invalid); this never trusts that it did.
//
// PURE AND SYNC, like labels.ts: an index in, an answer out.

import type {
  AreaDefinition,
  CompiledArea,
  CompiledAreaIndex,
  Maturity,
  Rigor,
  Risk,
  Sensitivity,
} from '@rogo/api-schemas';
import { RIGOR_ORDER, RISK_VALUES, SENSITIVITY_ORDER } from '@rogo/api-schemas';

// ── definitions ────────────────────────────────────────────────────────────

/**
 * The functional areas an index defines, in its order: the central list's,
 * or the old format's as derived from the defining folders.
 *
 * An old-format index assembled by hand rather than compiled (test fixtures
 * written before definitions existed) carries none; they are derived from its
 * folders the way the compiler derives them. A hand-built index cannot say
 * which folders named an id themselves, so there every folder carrying the id
 * counts as one of its `dirs`.
 */
export function definitionsOf(index: CompiledAreaIndex): readonly AreaDefinition[] {
  if (index.format === 'central' || index.format === 'unreadable') return index.definitions;
  if (index.definitions.length > 0) return index.definitions;
  return folderDefinitions(index.areas, () => true);
}

/**
 * The old format's definitions: the first (shallowest) folder carrying an id
 * defines it — name, purpose, features and tree position as that folder
 * compiled them — and `dirs` are the folders `namesItself` accepts.
 */
export function folderDefinitions(
  areas: readonly CompiledArea[],
  namesItself: (entry: CompiledArea) => boolean,
): AreaDefinition[] {
  const byId = new Map<string, AreaDefinition>();
  for (const entry of areas) {
    if (entry.area === null) continue;
    let definition = byId.get(entry.area);
    if (definition === undefined) {
      definition = {
        id: entry.area,
        name: entry.name,
        purpose: entry.purpose,
        features: [...entry.features],
        parent: entry.parent,
        depth: entry.depth,
        crossCutting: entry.crossCutting,
        dirs: [],
        formerly: [],
        sourceFile: entry.sourceFile,
      };
      byId.set(entry.area, definition);
    }
    if (namesItself(entry)) definition.dirs.push(entry.dir);
  }
  return [...byId.values()];
}

/**
 * A folder entry's functional areas. `areas` is the compiled answer; an entry
 * built by hand that sets only `area` (fixtures written before `areas`
 * existed) reads as `[area]`. A compiled entry never differs: its `area` is
 * `areas[0] ?? null`.
 */
export function areasOf(entry: CompiledArea): readonly string[] {
  if (entry.areas.length > 0) return entry.areas;
  return entry.area === null ? [] : [entry.area];
}

/** A folder entry's `files:` entries (per-file functional areas), most
 *  specific first. Empty when its policy names none. */
export function fileEntriesOf(entry: CompiledArea): readonly { path: string; areas: string[] }[] {
  return entry.fileEntries ?? [];
}

/**
 * Every functional area a folder entry gives to any of its files: its own
 * default (`areasOf`) and every `files:` entry's. What coverage asks ("does
 * this folder hold code of X?"); the per-file answer is `resolveLabels`.
 */
export function allAreasOf(entry: CompiledArea): readonly string[] {
  const entries = fileEntriesOf(entry);
  if (entries.length === 0) return areasOf(entry);
  return [...new Set([...areasOf(entry), ...entries.flatMap((file) => file.areas)])];
}

// ── the tree ───────────────────────────────────────────────────────────────

interface Tree {
  // Every defined id → its parent, validated: null when the parent is not
  // defined or is the id itself. The first definition of an id wins.
  parentOf: Map<string, string | null>;
  // Children in definition order.
  children: Map<string, string[]>;
  // A former id → every current id that lists it.
  formerOf: Map<string, string[]>;
}

function treeOf(index: CompiledAreaIndex): Tree {
  const definitions = definitionsOf(index);
  const ids = new Set(definitions.map((definition) => definition.id));
  const parentOf = new Map<string, string | null>();
  const children = new Map<string, string[]>();
  const formerOf = new Map<string, string[]>();
  for (const definition of definitions) {
    if (parentOf.has(definition.id)) continue;
    const declared = definition.parent;
    const parent =
      declared !== null && declared !== definition.id && ids.has(declared) ? declared : null;
    parentOf.set(definition.id, parent);
    if (parent !== null) children.set(parent, [...(children.get(parent) ?? []), definition.id]);
    for (const former of definition.formerly) {
      formerOf.set(former, [...(formerOf.get(former) ?? []), definition.id]);
    }
  }
  return { parentOf, children, formerOf };
}

function ancestorsIn(tree: Tree, id: string): string[] {
  const out: string[] = [];
  let parent = tree.parentOf.get(id) ?? null;
  while (parent !== null && parent !== id && !out.includes(parent)) {
    out.push(parent);
    parent = tree.parentOf.get(parent) ?? null;
  }
  return out;
}

function descendantsIn(tree: Tree, id: string): string[] {
  const out: string[] = [];
  const queue = [...(tree.children.get(id) ?? [])];
  while (queue.length > 0) {
    const next = queue.shift();
    if (next === undefined || next === id || out.includes(next)) continue;
    out.push(next);
    queue.push(...(tree.children.get(next) ?? []));
  }
  return out;
}

/** The functional areas above `id`, nearest first, not itself. Empty for an
 *  unknown id. */
export function ancestorsOf(index: CompiledAreaIndex, id: string): string[] {
  return ancestorsIn(treeOf(index), id);
}

/** Every functional area under `id`, at any depth, breadth first, not
 *  itself. Empty for an unknown id. */
export function descendantsOf(index: CompiledAreaIndex, id: string): string[] {
  return descendantsIn(treeOf(index), id);
}

/** Whether two functional areas overlap: the same, or one above the other.
 *  Siblings do not meet. Ids are compared as given — resolve former ids
 *  first (`resolveIds`). */
export function meet(index: CompiledAreaIndex, a: string, b: string): boolean {
  if (a === b) return true;
  const tree = treeOf(index);
  return ancestorsIn(tree, a).includes(b) || ancestorsIn(tree, b).includes(a);
}

/**
 * Ids as they are now. A current id stays itself; a former id becomes every
 * functional area listing it in `formerly` (a split resolves to all of its
 * parts); an id that is neither stays as it is, for the reader to judge.
 * Duplicates dropped, first occurrence's order kept.
 */
export function resolveIds(index: CompiledAreaIndex, ids: readonly string[]): string[] {
  return resolveIn(treeOf(index), ids);
}

function resolveIn(tree: Tree, ids: readonly string[]): string[] {
  const out = new Set<string>();
  for (const id of ids) {
    const current = tree.parentOf.has(id) ? [id] : (tree.formerOf.get(id) ?? [id]);
    for (const resolved of current) out.add(resolved);
  }
  return [...out];
}

/**
 * Every id that meets one of `ids`: each id resolved (`resolveIds`), then
 * itself, its ancestors (nearest first) and its descendants (breadth first),
 * without repeats, in that order. An id the map does not know stays as
 * itself. With `withFormer`, the former ids of everything reached are added
 * at the end — for matching against stores that still hold old ids
 * (documents, decisions) without rewriting them.
 *
 * The one expansion a reader needs to ask "does X meet any of these?" by set
 * membership: containment, document and decision relevance, the lens hoist.
 */
export function meetingIds(
  index: CompiledAreaIndex,
  ids: readonly string[],
  options: { withFormer?: boolean } = {},
): string[] {
  const tree = treeOf(index);
  const out = new Set<string>();
  for (const id of resolveIn(tree, ids)) {
    out.add(id);
    for (const ancestor of ancestorsIn(tree, id)) out.add(ancestor);
    for (const descendant of descendantsIn(tree, id)) out.add(descendant);
  }
  if (options.withFormer === true) {
    const formerly = new Map(
      definitionsOf(index).map((definition) => [definition.id, definition.formerly]),
    );
    // A snapshot: the former ids added here are not themselves expanded.
    const reached = [...out];
    for (const id of reached) {
      for (const former of formerly.get(id) ?? []) out.add(former);
    }
  }
  return [...out];
}

// ── coverage ───────────────────────────────────────────────────────────────

/**
 * The functional areas whose folders make up `id`'s coverage: `id` and its
 * descendants; when none of those has a folder, its nearest ancestor that
 * does, with that ancestor's descendants. Empty for an unknown id (pass it
 * through `resolveIds` first), or when nothing on its branch has a folder.
 */
export function coverageIdsOf(index: CompiledAreaIndex, id: string): string[] {
  const tree = treeOf(index);
  if (!tree.parentOf.has(id)) return [];
  const withFolders = new Set(index.areas.flatMap((entry) => allAreasOf(entry)));
  for (const candidate of [id, ...ancestorsIn(tree, id)]) {
    const subtree = [candidate, ...descendantsIn(tree, candidate)];
    if (subtree.some((member) => withFolders.has(member))) return subtree;
  }
  return [];
}

/** The folder entries `id` covers (see `coverageIdsOf`), in the index's
 *  order: every entry carrying one of those functional areas, whether it
 *  names it or inherits it — as its default or in a `files:` entry, whose
 *  labels are the folder's. */
export function coveringFolders(index: CompiledAreaIndex, id: string): CompiledArea[] {
  const covering = new Set(coverageIdsOf(index, id));
  if (covering.size === 0) return [];
  return index.areas.filter((entry) => allAreasOf(entry).some((area) => covering.has(area)));
}

/**
 * The folders `id` covers, shallowest first. A folder's entry covers the
 * files under it that no deeper policy governs — all of them, or only the
 * ones directly in it when its policy sets `coversSubfolders: false`. For
 * the files themselves ask `filesForAreas`.
 */
export function coverageOf(index: CompiledAreaIndex, id: string): string[] {
  return coveringFolders(index, id).map((entry) => entry.dir);
}

export interface CoveredLabels {
  sensitivity: Sensitivity;
  rigor: Rigor | null;
  maturity: Maturity | null;
  contractSurface: boolean;
  risk: Risk | null;
}

/**
 * The labels a functional area answers to over everything it covers: the
 * strictest `sensitivity` and `rigor`, the highest `risk`, `contractSurface`
 * when any folder has it, `maturity` when every folder agrees (null when they
 * differ). Null when it covers nothing — an unknown id, or a branch with no
 * folder anywhere.
 */
export function coveredLabels(index: CompiledAreaIndex, id: string): CoveredLabels | null {
  const entries = coveringFolders(index, id);
  if (entries.length === 0) return null;
  const maturities = new Set(entries.map((entry) => entry.maturity));
  return {
    sensitivity:
      highest(
        entries.map((entry) => entry.sensitivity),
        SENSITIVITY_ORDER,
      ) ?? 'normal',
    rigor: highest(
      entries.map((entry) => entry.rigor),
      RIGOR_ORDER,
    ),
    maturity: maturities.size === 1 ? (entries[0]?.maturity ?? null) : null,
    contractSurface: entries.some((entry) => entry.contractSurface),
    risk: highest(
      entries.map((entry) => entry.risk),
      RISK_VALUES,
    ),
  };
}

/**
 * A functional area's compiled rigor: the strictest over every area its id resolves to (a former
 * id answers for each area it became, functional-area-hierarchy 2.4), each over everything it
 * covers (`coveredLabels`, 2.2). Null when none declares one, or the map does not know the id. The
 * design triage's rigor floor and a run's `code_map` read it here.
 */
export function compiledRigorOf(index: CompiledAreaIndex, id: string): Rigor | null {
  return highest(
    resolveIds(index, [id]).map((current) => coveredLabels(index, current)?.rigor ?? null),
    RIGOR_ORDER,
  );
}

function highest<T extends string>(values: readonly (T | null)[], order: readonly T[]): T | null {
  let best: T | null = null;
  for (const value of values) {
    if (value === null) continue;
    if (best === null || order.indexOf(value) > order.indexOf(best)) best = value;
  }
  return best;
}
