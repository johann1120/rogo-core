// What both aids read beside the draft: each repository's map from the
// functional area store, and the instructions a repository writes for the
// aid's purpose, bound to the draft's functional areas
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 3b, operator
// item 17). Rogo's base prompt and the code map lines apply where a
// repository writes none.

import type { WorkItemFunctionalArea } from '@rogo/api-schemas';

import {
  getFunctionalAreaStore,
  instructionsFor,
  type RepositoryAreaMap,
} from '../../../../governance/core/code-map-driven-governance/functional-area-store.js';

import { getOrgDirectory } from '../../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../../../shared/core/domain/access-scope.js';
export async function mapsOf(
  repositoryIds: Iterable<string>,
  viewer: Viewer,
): Promise<Map<string, RepositoryAreaMap>> {
  const maps = new Map<string, RepositoryAreaMap>();
  const ids = new Set(repositoryIds);
  if (ids.size === 0) return maps;
  const places = viewer.restrictedTo();
  const allowed =
    places === undefined
      ? undefined
      : new Set(await getOrgDirectory().repositoryIdsOf(undefined, undefined, places));
  for (const repositoryId of ids) {
    if (allowed && !allowed.has(repositoryId)) continue;
    const map = await getFunctionalAreaStore().get(repositoryId);
    if (map !== null) maps.set(repositoryId, map);
  }
  return maps;
}

// Each repository's instructions for `purpose`, for the draft's areas in it.
// A repository the draft names no area of contributes its repository-wide
// instructions only. An area named by a former id reaches what the areas it
// became reach (`instructionsFor` resolves it; plan step 2.4).
export function repositoryInstructions(
  maps: ReadonlyMap<string, RepositoryAreaMap>,
  purpose: string,
  areas: readonly WorkItemFunctionalArea[],
): string[] {
  const out: string[] = [];
  for (const [repositoryId, map] of maps) {
    const ids = areas.filter((a) => a.repositoryId === repositoryId).map((a) => a.functionalAreaId);
    out.push(...instructionsFor(map, purpose, ids));
  }
  return [...new Set(out)];
}

export function instructionsSection(instructions: readonly string[]): string {
  if (instructions.length === 0) return '';
  const lines = instructions.map((instruction) => `- ${instruction}`);
  return `\n\nThe repository's own instructions for this question:\n${lines.join('\n')}`;
}
