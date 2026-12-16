// The functional area catalog over Rogo's functional area store
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 1): each
// repository's declared areas, as the work items feature names them — every
// definition of its code map, a folderless one included
// (_plans/functional-areas/functional-area-hierarchy.md, Phase 2).

import type { IFunctionalAreaStore } from '../../../governance/core/code-map-driven-governance/functional-area-store.js';
import { definitionsOf } from '../../../governance/core/code-map-driven-governance/hierarchy.js';
import { hasCodeMap } from '../../../governance/core/code-map-driven-governance/labels.js';

import type {
  CatalogFunctionalArea,
  FunctionalAreaCatalogPage,
  IFunctionalAreaCatalog,
} from './ports/FunctionalAreaCatalog.port.js';

export class FunctionalAreaCatalog implements IFunctionalAreaCatalog {
  constructor(private readonly store: () => IFunctionalAreaStore) {}

  async functionalAreas(repositoryIds: readonly string[]): Promise<FunctionalAreaCatalogPage> {
    const areas: CatalogFunctionalArea[] = [];
    const withoutCodeMap: string[] = [];
    for (const repositoryId of new Set(repositoryIds)) {
      const map = await this.store().get(repositoryId);
      if (map === null || !hasCodeMap(map.index)) {
        withoutCodeMap.push(repositoryId);
        continue;
      }
      for (const definition of definitionsOf(map.index)) {
        areas.push({
          repositoryId,
          functionalAreaId: definition.id,
          name: definition.name,
          purpose: definition.purpose,
          parent: definition.parent,
          depth: definition.depth,
          crossCutting: definition.crossCutting,
          formerly: [...definition.formerly],
          refreshedAt: map.refreshedAt,
        });
      }
    }
    return { areas, withoutCodeMap };
  }
}
