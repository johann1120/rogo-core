// The published `RepositoryFunctionalAreas` over Rogo's functional area store
// (_plans/plans-in-rogo-work-units.md, 4.1): every definition of the repository's code map, as the
// catalog (`functional-area-catalog.ts`) offers them to the pickers, with the map's head and state.

import type { IFunctionalAreaStore } from '../../../governance/core/code-map-driven-governance/functional-area-store.js';
import { definitionsOf } from '../../../governance/core/code-map-driven-governance/hierarchy.js';
import { hasCodeMap } from '../../../governance/core/code-map-driven-governance/labels.js';
import type {
  RepositoryAreasRead,
  RepositoryFunctionalAreas,
} from '../ports/RepositoryFunctionalAreas.port.js';

export class RepositoryFunctionalAreasService implements RepositoryFunctionalAreas {
  constructor(private readonly store: () => IFunctionalAreaStore) {}

  async of(repositoryId: string): Promise<RepositoryAreasRead | null> {
    const map = await this.store().get(repositoryId);
    if (map === null) return null;
    const { index } = map;
    let status: RepositoryAreasRead['status'] = 'ok';
    if (index.format === 'unreadable') status = 'unreadable';
    else if (!hasCodeMap(index)) status = 'none';
    else if (index.errors.length > 0) status = 'invalid';
    return {
      status,
      headSha: map.headSha,
      messages: [...index.errors, ...index.warnings],
      areas: definitionsOf(index).map((definition) => ({
        id: definition.id,
        name: definition.name,
        purpose: definition.purpose,
        parent: definition.parent,
      })),
    };
  }
}
