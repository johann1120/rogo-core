import { z } from 'zod';

// `GET /api/functional-areas?repositoryIds=` — each repository's functional
// areas from the functional area store, the code map compiled off its default
// branch (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 1).
// Every screen that lists functional areas reads this: the Work Items pane and
// list, the intake compose card and the CR page's editor.

// Repeated (`?repositoryIds=a&repositoryIds=b`) or comma-separated.
export const functionalAreasQuerySchema = z.object({
  repositoryIds: z.preprocess(
    (value) =>
      (Array.isArray(value) ? value : [value])
        .filter((v): v is string => typeof v === 'string')
        .flatMap((v) => v.split(','))
        .map((v) => v.trim())
        .filter((v) => v !== ''),
    z.array(z.uuid()).min(1).max(50),
  ),
});
export type FunctionalAreasQuery = z.infer<typeof functionalAreasQuerySchema>;

// One declared functional area — a definition of the code map's: the central
// list's, or (old format) the folder that defines it. The tree is `parent`
// and `depth`: a child carves a part out of its parent, and a filter on the
// parent covers it (_plans/functional-areas/functional-area-hierarchy.md,
// Phase 2).
export const functionalAreaSchema = z.object({
  id: z.string(),
  name: z.string(),
  purpose: z.string(),
  // Old format only; always [] in the central list (level-3 functional areas
  // replace them).
  features: z.array(z.string()),
  // Every folder whose own policy names it, shallowest first; '' is the
  // repository root. Empty for a functional area with no folder of its own (a
  // grouping node, or a leaf with no folder yet).
  dirs: z.array(z.string()),
  parent: z.string().nullable(),
  depth: z.number().int().nonnegative(),
  crossCutting: z.boolean(),
  // Ids it was known by: a CR, a work item or a saved filter still naming one
  // resolves to it (plan step 2.4). [] in the old format.
  formerly: z.array(z.string()),
});
export type FunctionalArea = z.infer<typeof functionalAreaSchema>;

export const repositoryFunctionalAreasSchema = z.object({
  repositoryId: z.uuid(),
  repositoryName: z.string(),
  // False when the repository commits neither a central list
  // (`_rogo/functional-area-list.yaml`) nor a `_rogo/policy.yaml`. A map that
  // declares no area, or one that is broken, has one, with no areas.
  hasCodeMap: z.boolean(),
  // In the code map's order: the central list's, or (old format) shallowest
  // defining folder first.
  areas: z.array(functionalAreaSchema),
  // Why the map could not be read, or what is wrong with it.
  warnings: z.array(z.string()),
  // When its default branch was last checked; the picker's footer says so.
  refreshedAt: z.string(),
});
export type RepositoryFunctionalAreas = z.infer<typeof repositoryFunctionalAreasSchema>;

export const functionalAreasResponseSchema = z.object({
  repositories: z.array(repositoryFunctionalAreasSchema),
  // Asked for, but no repository has this id.
  unknownRepositoryIds: z.array(z.string()),
});
export type FunctionalAreasResponse = z.infer<typeof functionalAreasResponseSchema>;
