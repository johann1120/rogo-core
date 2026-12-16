// The functional area tree, as the picker and the chips read it
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 1, "Hierarchy").
//
// A repository's code map is a tree: a sub-folder that names its own
// `functionalArea` carves a child out of its parent's (`parent`, `depth`).
// The store serves the areas flat, in the code map's order, shallowest first;
// these helpers turn that into what a screen shows — the path of an area
// (`Agents › Harnesses`), whether its name alone is ambiguous, the order a
// tree is listed in, the cross-cutting ones apart, and a chosen area that has
// left its map (decision 12: it stays, marked, until someone removes it). A
// chosen id the map has since renamed or split has not left it: it reads as
// what it became, through each area's `formerly`
// (_plans/functional-areas/functional-area-hierarchy.md, step 2.4), and a
// picker ticks the row of what it became. A picker folds level 3 under its
// level 2 until a search, and a search shows each row's path (step 4.3).
//
// Pure, no React: both components and their specs use them as they are.

import type {
  FunctionalArea,
  RepositoryFunctionalAreas,
  WorkItemFunctionalArea,
} from '@rogo/api-schemas';

const PATH_SEPARATOR = ' › ';

/** The identity of a chosen area, `repositoryId:functionalAreaId` — a React key and a picker value. */
export function areaKey(area: WorkItemFunctionalArea): string {
  return `${area.repositoryId}:${area.functionalAreaId}`;
}

function findRepository(
  repositories: readonly RepositoryFunctionalAreas[],
  repositoryId: string,
): RepositoryFunctionalAreas | undefined {
  return repositories.find((repository) => repository.repositoryId === repositoryId);
}

/** The area and its ancestors, root first; `[]` for an id the map does not declare. */
export function pathOf(areas: readonly FunctionalArea[], id: string): FunctionalArea[] {
  const byId = new Map(areas.map((area) => [area.id, area]));
  const path: FunctionalArea[] = [];
  const seen = new Set<string>();
  let current = byId.get(id);
  // `seen` guards a map that names itself as its own ancestor: the compiler
  // should refuse one, and a picker must not hang if it did not.
  while (current !== undefined && !seen.has(current.id)) {
    seen.add(current.id);
    path.unshift(current);
    current = current.parent === null ? undefined : byId.get(current.parent);
  }
  return path;
}

/** The names above an area, root first, as a path (`Agents › Harnesses`); '' for a root or an unknown id. */
export function ancestorPath(areas: readonly FunctionalArea[], id: string): string {
  return pathOf(areas, id)
    .slice(0, -1)
    .map((above) => above.name)
    .join(PATH_SEPARATOR);
}

/** Whether another area of the same map has this area's name, so the name alone is ambiguous. */
export function nameRepeats(areas: readonly FunctionalArea[], id: string): boolean {
  const area = areas.find((a) => a.id === id);
  if (area === undefined) return false;
  const name = area.name.trim().toLowerCase();
  return areas.some((other) => other.id !== id && other.name.trim().toLowerCase() === name);
}

export interface TreeRow {
  readonly area: FunctionalArea;
  /** Indent within the list it is in: how many of its ancestors are in the same list. */
  readonly depth: number;
}

/**
 * The areas as a tree is read: each parent before its children, siblings in
 * the code map's order. An area whose parent is not in the list is a root of
 * it, so a list can be any part of a map (the cross-cutting ones, a search).
 */
export function treeOrder(areas: readonly FunctionalArea[]): TreeRow[] {
  const inList = new Set(areas.map((area) => area.id));
  const children = new Map<string, FunctionalArea[]>();
  const roots: FunctionalArea[] = [];
  for (const area of areas) {
    if (area.parent === null || !inList.has(area.parent)) {
      roots.push(area);
    } else {
      const siblings = children.get(area.parent) ?? [];
      siblings.push(area);
      children.set(area.parent, siblings);
    }
  }
  const rows: TreeRow[] = [];
  const visited = new Set<string>();
  const visit = (area: FunctionalArea, depth: number) => {
    if (visited.has(area.id)) return;
    visited.add(area.id);
    rows.push({ area, depth });
    for (const child of children.get(area.id) ?? []) visit(child, depth + 1);
  };
  for (const root of roots) visit(root, 0);
  // Only a cycle leaves an area unvisited; it is still listed, at the root.
  for (const area of areas) visit(area, 0);
  return rows;
}

/** The indent from which a picker folds its rows until a search or a "Show more": level 3. */
export const FOLDED_DEPTH = 2;

/**
 * What a picker folds each deep row under, by area id: for a row at `FOLDED_DEPTH` or deeper,
 * its ancestor one indent above that (its level 2). Rows in `treeOrder`, so that ancestor is
 * the last row met at that indent.
 */
export function foldsOf(rows: readonly TreeRow[]): Map<string, string> {
  const folds = new Map<string, string>();
  let above: string | undefined;
  for (const { area, depth } of rows) {
    if (depth === FOLDED_DEPTH - 1) above = area.id;
    else if (depth < FOLDED_DEPTH - 1) above = undefined;
    else if (above !== undefined) folds.set(area.id, above);
  }
  return folds;
}

/** The functional slices of a map apart from its cross-cutting concerns, each in the map's order. */
export function splitCrossCutting(areas: readonly FunctionalArea[]): {
  functional: FunctionalArea[];
  crossCutting: FunctionalArea[];
} {
  return {
    functional: areas.filter((area) => !area.crossCutting),
    crossCutting: areas.filter((area) => area.crossCutting),
  };
}

/**
 * An id as the map names it now: itself while the map defines it, else every
 * area that lists it in `formerly` (a split: all of its parts); `[]` when it is
 * neither.
 */
export function currentIdsOf(areas: readonly FunctionalArea[], id: string): string[] {
  if (areas.some((area) => area.id === id)) return [id];
  return areas.filter((area) => area.formerly.includes(id)).map((area) => area.id);
}

export interface LevelOne {
  /** The level-1 (depth 0) area, or the chosen id itself when the map does not know it. */
  readonly id: string;
  /** The chosen ids it stands for, in the order chosen. */
  readonly beneath: readonly string[];
}

/**
 * The chosen ids rolled up to their level-1 areas, each once, in the order of
 * the first id beneath them — so the primary's comes first when the primary is
 * chosen first. A former id rolls up through what it became; an id the map
 * does not know (stale, `unmapped`) stays as its own entry.
 */
export function levelOneOf(
  areas: readonly FunctionalArea[],
  chosen: readonly string[],
): LevelOne[] {
  const rolled: { id: string; beneath: string[] }[] = [];
  for (const id of chosen) {
    const current = currentIdsOf(areas, id);
    const roots = current.length === 0 ? [id] : current.map((c) => pathOf(areas, c)[0]?.id ?? c);
    for (const root of roots) {
      const entry = rolled.find((r) => r.id === root);
      if (entry === undefined) rolled.push({ id: root, beneath: [id] });
      else if (!entry.beneath.includes(id)) entry.beneath.push(id);
    }
  }
  return rolled;
}

/**
 * A chosen area that has left its repository's code map. Only when the
 * repository is in the catalog: an area of a repository nobody asked about
 * (or whose map did not load) is unknown, not gone. A former id has not left.
 */
export function isStale(
  repositories: readonly RepositoryFunctionalAreas[],
  value: WorkItemFunctionalArea,
): boolean {
  const repository = findRepository(repositories, value.repositoryId);
  return (
    repository !== undefined && currentIdsOf(repository.areas, value.functionalAreaId).length === 0
  );
}

// What a chosen area stands for in a picker's list: a former id the area(s) it became; any
// other (current, gone, of a repository not in the catalog) itself.
function standsFor(
  repositories: readonly RepositoryFunctionalAreas[],
  value: WorkItemFunctionalArea,
): WorkItemFunctionalArea[] {
  const repository = findRepository(repositories, value.repositoryId);
  const current =
    repository === undefined ? [] : currentIdsOf(repository.areas, value.functionalAreaId);
  if (current.length === 0 || (current.length === 1 && current[0] === value.functionalAreaId)) {
    return [value];
  }
  return current.map((functionalAreaId) => ({
    repositoryId: value.repositoryId,
    functionalAreaId,
  }));
}

/**
 * The picker values a chosen list ticks: a former id as the functional area(s) it became, so the
 * row ticked is the one the map names now. Each value once, in the list's order.
 */
export function chosenKeys(
  repositories: readonly RepositoryFunctionalAreas[],
  chosen: readonly WorkItemFunctionalArea[],
): string[] {
  return [
    ...new Set(
      chosen.flatMap((value) => standsFor(repositories, value).map((part) => areaKey(part))),
    ),
  ];
}

/**
 * The chosen list after a picker's values became `keys` (`chosenKeys` changed by a pick). A
 * chosen area keeps its place, a former id unrewritten, while every row it ticks is still picked;
 * a split one with a part unpicked becomes the parts left; one with none left goes. A value no
 * chosen area ticks is a new pick, added at the end through `areaOf`.
 */
export function rechoose(
  repositories: readonly RepositoryFunctionalAreas[],
  chosen: readonly WorkItemFunctionalArea[],
  keys: readonly string[],
  areaOf: (key: string) => WorkItemFunctionalArea | undefined,
): WorkItemFunctionalArea[] {
  const picked = new Set(keys);
  const ticked = new Set<string>();
  const next: WorkItemFunctionalArea[] = [];
  for (const value of chosen) {
    const stands = standsFor(repositories, value);
    for (const part of stands) ticked.add(areaKey(part));
    const left = stands.filter((part) => picked.has(areaKey(part)));
    next.push(...(left.length === stands.length ? [value] : left));
  }
  for (const key of keys) {
    if (ticked.has(key)) continue;
    const value = areaOf(key);
    if (value !== undefined) next.push(value);
  }
  const seen = new Set<string>();
  return next.filter((value) => {
    const key = areaKey(value);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** A chosen area, resolved against the catalog for display. */
export interface ResolvedArea {
  readonly key: string;
  readonly id: string;
  /** `null` when the repository is not in the catalog. */
  readonly repositoryName: string | null;
  /** `null` when the map does not declare it (stale) or the repository is unknown. */
  readonly area: FunctionalArea | null;
  readonly stale: boolean;
  /** What a chip says: the name, the path when the name repeats in its map, the id when not found. */
  readonly label: string;
  /** The hover: the full path, the id, the repository and the purpose. */
  readonly title: string;
}

export function resolveArea(
  repositories: readonly RepositoryFunctionalAreas[],
  value: WorkItemFunctionalArea,
): ResolvedArea {
  const id = value.functionalAreaId;
  const key = areaKey(value);
  const repository = findRepository(repositories, value.repositoryId);
  if (repository === undefined) {
    return { key, id, repositoryName: null, area: null, stale: false, label: id, title: id };
  }
  const current = currentIdsOf(repository.areas, id);
  const path = pathOf(repository.areas, current[0] ?? id);
  const area = path.at(-1);
  if (area === undefined) {
    return {
      key,
      id,
      repositoryName: repository.repositoryName,
      area: null,
      stale: true,
      label: id,
      title: `${id} is no longer in ${repository.repositoryName}’s code map`,
    };
  }
  const fullPath = path.map((a) => a.name).join(PATH_SEPARATOR);
  const purpose = area.purpose.trim() === '' ? '' : `: ${area.purpose.trim()}`;
  // A former id: named as what it became — every part of a split.
  if (area.id !== id) {
    const split = current.length > 1;
    const names = current
      .map((c) => repository.areas.find((a) => a.id === c)?.name ?? c)
      .join(', ');
    const where = split ? names : fullPath;
    return {
      key,
      id,
      repositoryName: repository.repositoryName,
      area,
      stale: false,
      label: split ? names : label(repository.areas, area.id, fullPath),
      title: `${where} (${current.join(', ')}, formerly ${id}) in ${repository.repositoryName}${split ? '' : purpose}`,
    };
  }
  return {
    key,
    id,
    repositoryName: repository.repositoryName,
    area,
    stale: false,
    label: label(repository.areas, id, fullPath),
    title: `${fullPath} (${id}) in ${repository.repositoryName}${purpose}`,
  };
}

function label(areas: readonly FunctionalArea[], id: string, fullPath: string): string {
  return nameRepeats(areas, id) ? fullPath : (areas.find((a) => a.id === id)?.name ?? id);
}

/** Whether chips need their repository's name to be told apart: more than one repository is involved. */
export function spansRepositories(areas: readonly WorkItemFunctionalArea[]): boolean {
  return new Set(areas.map((area) => area.repositoryId)).size > 1;
}

/** The least recent `refreshedAt`, for a footer that says how fresh the whole list is; `null` for none. */
export function oldestRefresh(repositories: readonly RepositoryFunctionalAreas[]): string | null {
  let oldest: string | null = null;
  let oldestMs = Number.POSITIVE_INFINITY;
  for (const repository of repositories) {
    const ms = Date.parse(repository.refreshedAt);
    if (!Number.isNaN(ms) && ms < oldestMs) {
      oldestMs = ms;
      oldest = repository.refreshedAt;
    }
  }
  return oldest;
}
