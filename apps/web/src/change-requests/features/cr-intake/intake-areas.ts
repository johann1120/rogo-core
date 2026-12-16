// A functional area as the intake's views name it
// (_plans/functional-areas/functional-area-hierarchy.md, step 4.5): the analyst
// writes ids; the proposal, the rework and the Epic's plan show names, read
// from each repository's code map through the one catalog route
// (`useFunctionalAreas`). `IntakeWorkspace` builds one resolver from the
// catalog and threads it beside `repositoryName`.
//
// Pure: the names, the path and the hover come from `resolveArea`, so a former
// id reads as what it became and an id the map lacks stays as written.

import type { RepositoryFunctionalAreas } from '@rogo/api-schemas';

import {
  currentIdsOf,
  pathOf,
  resolveArea,
} from '@/governance/components/functional-areas/areaTree';

export interface AreaLabel {
  /** What a chip says: the name, its path when the name repeats; the id when the map lacks it. */
  readonly label: string;
  /** Where it sits, `Agents › Harnesses`; the label when the map lacks it or it was split. */
  readonly path: string;
  /** The hover: the path, the id, the repository and the purpose. */
  readonly title: string;
}

/** A functional area of a repository, named; an entry with no repository keeps its id. */
export type AreaLabelOf = (repositoryId: string | undefined, id: string) => AreaLabel;

/** The ids as written: while the code maps are not there. */
export const rawAreaLabel: AreaLabelOf = (_repositoryId, id) => ({
  label: id,
  path: id,
  title: id,
});

export function areaLabelOf(repositories: readonly RepositoryFunctionalAreas[]): AreaLabelOf {
  return (repositoryId, id) => {
    if (repositoryId === undefined) return rawAreaLabel(repositoryId, id);
    const resolved = resolveArea(repositories, { repositoryId, functionalAreaId: id });
    const areas = repositories.find((r) => r.repositoryId === repositoryId)?.areas ?? [];
    // A split former id is every part: its label names them all, and no one path is its.
    const { area } = resolved;
    const path =
      area !== null && currentIdsOf(areas, id).length === 1
        ? pathOf(areas, area.id)
            .map((step) => step.name)
            .join(' › ')
        : resolved.label;
    return { label: resolved.label, path, title: resolved.title };
  };
}
