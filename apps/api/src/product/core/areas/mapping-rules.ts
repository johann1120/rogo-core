import type { Area } from '../domain/types.js';
import type { ProductAreaMapping, ProductScope } from '../ports/AreaMappings.port.js';
import { ProductError } from '../subjects/errors.js';

export function validateMapping(
  mapping: ProductAreaMapping,
  area: Area | null,
  repositoryIds: readonly string[],
  existing: readonly ProductAreaMapping[],
): void {
  if (area?.customerId !== mapping.customerId || area.productId !== mapping.productId)
    throw new ProductError('NOT_FOUND', 'Area not found in this product');
  if (!repositoryIds.includes(mapping.repositoryId))
    throw new ProductError('NOT_FOUND', 'Repository is not selected for this product');
  if (mapping.functionalAreaId.trim() === '' || mapping.revision.trim() === '')
    throw new ProductError(
      'SYNC_CONFLICT',
      'A mapping requires a published functional-area identity and revision',
    );
  if (
    existing.some(
      (row) =>
        row.repositoryId === mapping.repositoryId &&
        ((row.functionalAreaId === mapping.functionalAreaId && row.areaId !== mapping.areaId) ||
          (row.areaId === mapping.areaId && row.functionalAreaId !== mapping.functionalAreaId)),
    )
  )
    throw new ProductError(
      'SYNC_CONFLICT',
      'Functional area is already mapped in this product and repository',
    );
}

export interface AreaMappingGap {
  areaId: string;
  depth: number;
  reason: 'unmapped' | 'missing_parent' | 'cycle' | 'unmapped_parent';
}
export function areaDepth(
  rows: ReadonlyMap<string, Pick<Area, 'id' | 'parentId'>>,
  area: Pick<Area, 'id' | 'parentId'>,
) {
  let current: Pick<Area, 'id' | 'parentId'> | undefined = area;
  const seen = new Set<string>();
  let level = 0;
  let invalid: AreaMappingGap['reason'] | null = null;
  while (current !== undefined) {
    if (seen.has(current.id)) return { level, invalid: 'cycle' as const };
    seen.add(current.id);
    level += 1;
    if (current.parentId === null) break;
    current = rows.get(current.parentId);
    if (current === undefined) invalid = 'missing_parent';
  }
  return { level, invalid };
}

type AreaPlace = Pick<Area, 'id' | 'parentId' | 'archivedAt'>;
export function inArchivedSubtree(rows: ReadonlyMap<string, AreaPlace>, area: AreaPlace): boolean {
  let current: AreaPlace | undefined = area;
  const seen = new Set<string>();
  while (current !== undefined && !seen.has(current.id)) {
    if (current.archivedAt !== null) return true;
    seen.add(current.id);
    current = current.parentId === null ? undefined : rows.get(current.parentId);
  }
  return false;
}

// Every mapping chooses a repository explicitly; no write silently fans out to other repos.
// Below the enforced depth, mappings remain optional and are never removed by a depth change.
export function mappingPreview(
  scope: ProductScope,
  depth: number,
  areas: readonly Area[],
  mappings: readonly ProductAreaMapping[],
  repositoryIds: readonly string[],
): AreaMappingGap[] {
  if (!Number.isSafeInteger(depth) || depth < 0)
    throw new ProductError('SYNC_CONFLICT', 'Synchronization depth must be a non-negative integer');
  if (depth === 0) return [];
  const rows = new Map(
    areas
      .filter((area) => area.customerId === scope.customerId && area.productId === scope.productId)
      .map((area) => [area.id, area]),
  );
  const mapped = mappings.filter(
    (row) =>
      row.customerId === scope.customerId &&
      row.productId === scope.productId &&
      repositoryIds.includes(row.repositoryId),
  );
  const gaps: AreaMappingGap[] = [];
  for (const area of rows.values()) {
    // An archived area, and everything under it, is out of the tree: it enforces nothing.
    if (inArchivedSubtree(rows, area)) continue;
    const { level, invalid } = areaDepth(rows, area);
    if (invalid !== null) {
      gaps.push({ areaId: area.id, depth: level, reason: invalid });
      continue;
    }
    if (level > depth) continue;
    const identities = mapped.filter((row) => row.areaId === area.id);
    if (identities.length === 0) gaps.push({ areaId: area.id, depth: level, reason: 'unmapped' });
    else if (
      area.parentId !== null &&
      identities.some(
        (identity) =>
          !mapped.some(
            (row) => row.areaId === area.parentId && row.repositoryId === identity.repositoryId,
          ),
      )
    )
      gaps.push({ areaId: area.id, depth: level, reason: 'unmapped_parent' });
  }
  return gaps;
}

export function requireMappedDepth(...input: Parameters<typeof mappingPreview>): void {
  const gaps = mappingPreview(...input);
  if (gaps.length > 0)
    throw new ProductError(
      'SYNC_CONFLICT',
      'Resolve newly enforced area mappings before activating this depth',
      { gaps },
    );
}
