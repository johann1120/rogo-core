// A new functional area's id against the map it would join (15-functional-domain-gates): one the
// map already declares (a former id included), `unmapped`, or the same id proposed twice
// collides. Shared by the intake gate, the high-level design's gate and the edit route, so
// `map_proposal_collides` means one thing wherever it is said.

import type { CompiledAreaIndex } from '@rogo/api-schemas';

import { definitionsOf } from './hierarchy.js';

const UNMAPPED = 'unmapped';

/**
 * The ids among `newIds` that collide: declared by the map (`known`; undefined = no map, so only
 * `unmapped` and duplicates collide), `unmapped`, or listed more than once. Each id once, in the
 * order first met.
 */
export function newFunctionalAreaCollisions(
  newIds: readonly string[],
  known: readonly string[] | undefined,
): string[] {
  const declared = new Set(known);
  const seen = new Set<string>();
  const out = new Set<string>();
  for (const id of newIds) {
    if (declared.has(id) || id === UNMAPPED || seen.has(id)) out.add(id);
    seen.add(id);
  }
  return [...out];
}

/**
 * The functional area a canned (Null) run names on a mapped repository: the first top-level,
 * non-cross-cutting one the map defines, in the map's order — on `sample-repo`, `sample-app`, the
 * ancestor of everything under `src/`. Null when the map defines none.
 */
export function topLevelFunctionalArea(index: CompiledAreaIndex): string | null {
  return (
    definitionsOf(index).find(
      (definition) => definition.parent === null && !definition.crossCutting,
    )?.id ?? null
  );
}
