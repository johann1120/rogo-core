import type { Area } from '../domain/types.js';
import type { AreaCreate } from '../ports/AreaStore.port.js';
import { ProductError } from '../subjects/errors.js';
import { requireVersion } from '../subjects/write-rules.js';
import { InvalidAreaSynchronizationInput } from './area-alignment.js';
import { areaDepth, inArchivedSubtree } from './mapping-rules.js';

export function canAddArea(
  rows: ReadonlyMap<string, Area>,
  parentId: string | null,
  enforcedDepth: number,
): boolean {
  if (parentId === null) return enforcedDepth < 1;
  const parent = rows.get(parentId);
  if (!parent || inArchivedSubtree(rows, parent)) return false;
  const { level, invalid } = areaDepth(rows, parent);
  return invalid === null && level + 1 > enforcedDepth;
}

export function assertAreaCreation(
  areas: readonly Area[],
  input: AreaCreate,
  enforcedDepth?: number,
): void {
  const parentId = input.parentId ?? null;
  assertAreaParent(
    areas,
    { customerId: input.customerId, productId: input.productId ?? null },
    parentId,
  );
  const rows = new Map(areas.map((area) => [area.id, area]));
  if (input.parentVersion !== undefined) {
    const parent = parentId === null ? undefined : rows.get(parentId);
    if (!parent) throw new ProductError('INVALID_PARENT', 'A parent version requires a parent');
    requireVersion(parent, input.parentVersion);
  }
  if (enforcedDepth !== undefined && !canAddArea(rows, parentId, enforcedDepth))
    throw new InvalidAreaSynchronizationInput('This area level is closed', { enforced: true });
}

// Both stores evaluate the complete scope under their write lock. A transaction must protect
// this check and the parent write together: two independent reparent checks can create a cycle.
export function assertAreaParent(
  areas: readonly Pick<Area, 'id' | 'customerId' | 'productId' | 'parentId'>[],
  scope: { customerId: string; productId: string | null },
  parentId: string | null,
  id?: string,
): void {
  if (parentId === null) return;
  if (scope.productId === null)
    throw new ProductError('INVALID_PARENT', 'Only product-scoped areas can have a parent');
  const byId = new Map(areas.map((area) => [area.id, area]));
  const visited = new Set<string>(id === undefined ? [] : [id]);
  let cursor: string | null = parentId;
  while (cursor !== null) {
    if (visited.has(cursor))
      throw new ProductError('INVALID_PARENT', 'An area cannot be its own ancestor');
    visited.add(cursor);
    const parent = byId.get(cursor);
    if (parent?.customerId !== scope.customerId || parent.productId !== scope.productId)
      throw new ProductError('NOT_FOUND', 'Parent area not found in this product');
    cursor = parent.parentId;
  }
}
