// `GET /api/functional-areas?repositoryIds=` — each repository's functional
// areas, read from the functional area store (_plans/initiatives-and-epics/detailed-design-stage1.md,
// chunk 1). Owned by neither org nor work items: every screen that
// lists functional areas reads this one route, so there is one way to list a
// repository's areas. The frozen `/repositories/:id/area-map` stays as it was
// and no screen calls it once the pickers move.

import {
  type FunctionalAreasQuery,
  type FunctionalAreasResponse,
  functionalAreasQuerySchema,
  type RepositoryFunctionalAreas,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { getRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import { allowsSystems } from '../../../platform/features/middleware/systems.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { getFunctionalAreaStore } from '../../core/code-map-driven-governance/functional-area-store.js';
import { definitionsOf } from '../../core/code-map-driven-governance/hierarchy.js';
import { hasCodeMap } from '../../core/code-map-driven-governance/labels.js';

export const functionalAreasRouter: ExpressRouter = Router();

// A system may read its own customer's repositories' (stage 4, 11): each
// repository it names must be its customer's.
functionalAreasRouter.get(
  '/',
  allowsSystems({
    repositories: (req) =>
      functionalAreasQuerySchema.safeParse(req.query).data?.repositoryIds ?? [],
  }),
  validate({ query: functionalAreasQuerySchema }),
  async (req, res) => {
    const { repositoryIds } = req.query as unknown as FunctionalAreasQuery;
    const repositories: RepositoryFunctionalAreas[] = [];
    const unknownRepositoryIds: string[] = [];
    // One repository at a time: a first read compiles on demand, and the store
    // runs one compile per repository anyway.
    for (const repositoryId of new Set(repositoryIds)) {
      const repo = await getRepositoryService().findById(repositoryId);
      const map = repo === null ? null : await getFunctionalAreaStore().get(repositoryId);
      if (repo === null || map === null) {
        unknownRepositoryIds.push(repositoryId);
        continue;
      }
      // Every definition, a folderless one included (a grouping node, a leaf
      // with no folder yet): the picker offers any depth
      // (_plans/functional-areas/functional-area-hierarchy.md, Phase 2).
      repositories.push({
        repositoryId,
        repositoryName: repo.name,
        hasCodeMap: hasCodeMap(map.index),
        areas: definitionsOf(map.index).map((definition) => ({
          id: definition.id,
          name: definition.name,
          purpose: definition.purpose,
          features: [...definition.features],
          dirs: [...definition.dirs],
          parent: definition.parent,
          depth: definition.depth,
          crossCutting: definition.crossCutting,
          formerly: [...definition.formerly],
        })),
        warnings: [...map.index.warnings, ...map.index.errors],
        refreshedAt: map.refreshedAt.toISOString(),
      });
    }
    const data: FunctionalAreasResponse = { repositories, unknownRepositoryIds };
    res.json({ data });
  },
);
