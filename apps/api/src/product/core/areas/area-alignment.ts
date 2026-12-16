import { functionalAreaListEntrySchema, schemaIssuesOf } from '@rogo/api-schemas';
import { slug } from '@rogo/api-schemas/primitives';

import type { FunctionalAreaDefinition } from '../../../governance/core/ports/FunctionalAreaPublication.port.js';
import type { RepositoryAreasRead } from '../../../work-tracking/core/ports/RepositoryFunctionalAreas.port.js';
import type { AreaSyncCreate } from '../ports/AreaSynchronizationStore.port.js';
import { ProductError } from '../subjects/errors.js';

export type AreaAlignmentInput = Pick<
  AreaSyncCreate,
  'title' | 'parentId' | 'mapping' | 'newFunctionalArea'
>;
export interface AreaAlignmentSnapshot {
  readonly areas: readonly { readonly id: string; readonly parentId: string | null }[];
  readonly mappings: readonly {
    readonly areaId: string;
    readonly repositoryId: string;
    readonly functionalAreaId: string;
  }[];
  readonly repositoryIds: readonly string[];
  readonly map: RepositoryAreasRead | null;
  readonly enforced: boolean;
}
export interface CreateAlignment {
  repositoryId: string;
  definition: FunctionalAreaDefinition;
  revision: string | null;
  create: boolean;
}
export class InvalidAreaSynchronizationInput extends ProductError {
  constructor(message: string, details?: unknown) {
    super('SYNC_CONFLICT', message, details);
  }
}
export function functionalAreaId(title: string): string {
  return slug(slug(title, { fallback: 'area' }).slice(0, 64), { fallback: 'area' });
}
export function validatedAreaDefinition(
  definition: FunctionalAreaDefinition,
): FunctionalAreaDefinition {
  const parsed = functionalAreaListEntrySchema.safeParse({
    ...definition,
    parent: definition.parent ?? undefined,
  });
  if (!parsed.success)
    throw new InvalidAreaSynchronizationInput(
      `Invalid functional area: ${schemaIssuesOf(parsed.error, { separator: '; ', cap: 3, root: '' })}`,
    );
  return definition;
}

export function functionalAreaParent(
  parentId: string | null,
  repositoryId: string,
  snapshot: Pick<AreaAlignmentSnapshot, 'areas' | 'mappings' | 'enforced'>,
): string | null {
  let cursor = parentId;
  const visited = new Set<string>();
  while (cursor !== null && !visited.has(cursor)) {
    visited.add(cursor);
    const match = snapshot.mappings.find(
      (row) => row.areaId === cursor && row.repositoryId === repositoryId,
    );
    if (match !== undefined) return match.functionalAreaId;
    if (snapshot.enforced)
      throw new ProductError('SYNC_CONFLICT', 'Parent needs a mapping in the same repository');
    cursor = snapshot.areas.find((row) => row.id === cursor)?.parentId ?? null;
  }
  return null;
}

// Reusing a published identity preserves the existing product area; it cannot reparent it.
export function mappedAreaForAlignment(
  alignment: CreateAlignment,
  parentId: string | null,
  snapshot: Pick<AreaAlignmentSnapshot, 'areas' | 'mappings'>,
): string | null {
  const mapping = snapshot.mappings.find(
    (row) =>
      row.repositoryId === alignment.repositoryId &&
      row.functionalAreaId === alignment.definition.id,
  );
  if (mapping === undefined) return null;
  const area = snapshot.areas.find((row) => row.id === mapping.areaId);
  if (area === undefined) throw new ProductError('SYNC_CONFLICT', 'Mapped product area is missing');
  if (area.parentId !== parentId)
    throw new ProductError('SYNC_CONFLICT', 'Mapped area has another parent');
  return area.id;
}

// The same decision over captured facts serves live commands and plan preflight; publication and
// persistence remain the coordinator's job. No map or setting is read here.
export function resolveAreaAlignment(
  input: AreaAlignmentInput,
  snapshot: AreaAlignmentSnapshot,
): CreateAlignment | null {
  if (input.mapping !== undefined && input.newFunctionalArea !== undefined)
    throw new ProductError('SYNC_CONFLICT', 'Choose an existing functional area or create one');
  const choice = input.mapping ?? input.newFunctionalArea;
  if (choice === undefined) {
    if (snapshot.enforced)
      throw new ProductError(
        'SYNC_CONFLICT',
        'This area level requires a repository functional area',
        { enforced: true },
      );
    return null;
  }
  if (!snapshot.repositoryIds.includes(choice.repositoryId))
    throw new ProductError('NOT_FOUND', 'Select this product repository before mapping an area');
  const { map } = snapshot;
  if (
    map?.headSha === null ||
    map === null ||
    (map.status !== 'ok' && !(input.newFunctionalArea !== undefined && map.status === 'none'))
  )
    throw new ProductError('SYNC_CONFLICT', 'Repository code map is unavailable or invalid');
  const parent = functionalAreaParent(input.parentId ?? null, choice.repositoryId, snapshot);
  if (input.mapping !== undefined) {
    const definition = map.areas.find((row) => row.id === input.mapping?.functionalAreaId);
    if (definition === undefined)
      throw new ProductError('NOT_FOUND', 'Functional area is not published');
    if (snapshot.enforced && definition.parent !== parent)
      throw new ProductError(
        'SYNC_CONFLICT',
        'Functional-area parent differs from the selected product parent',
      );
    return {
      repositoryId: choice.repositoryId,
      definition: validatedAreaDefinition(definition),
      revision: map.headSha,
      create: false,
    };
  }
  return proposedAlignment(input, choice.repositoryId, map, parent);
}

function proposedAlignment(
  input: AreaAlignmentInput,
  repositoryId: string,
  map: RepositoryAreasRead,
  parent: string | null,
): CreateAlignment {
  const proposed = input.newFunctionalArea;
  if (proposed === undefined || proposed.purpose.trim() === '')
    throw new ProductError('SYNC_CONFLICT', 'A new functional area needs its purpose');
  const definition = validatedAreaDefinition({
    id: proposed.functionalAreaId ?? functionalAreaId(input.title),
    name: input.title,
    purpose: proposed.purpose,
    parent,
  });
  const existing = map.areas.find((row) => row.id === definition.id);
  if (
    existing !== undefined &&
    (existing.name !== definition.name ||
      existing.purpose !== definition.purpose ||
      existing.parent !== definition.parent)
  )
    throw new ProductError('SYNC_CONFLICT', 'Functional-area id already has another definition');
  return {
    repositoryId,
    definition,
    revision: existing === undefined ? null : map.headSha,
    create: existing === undefined,
  };
}
