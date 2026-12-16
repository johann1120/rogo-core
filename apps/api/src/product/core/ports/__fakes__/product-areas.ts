import { randomUUID } from 'node:crypto';
import type { Area } from '../../domain/types.js';
import { ProductError } from '../../subjects/errors.js';
import type { ProductMemory } from './ProductMemory.js';
export function featureArea(
  memory: ProductMemory,
  customerId: string,
  projectId: string,
  areaId?: string,
): string {
  const areas = [...memory.state.areas.values()];
  if (areaId !== undefined) {
    const area = memory.state.areas.get(areaId);
    if (area?.customerId !== customerId || area.projectId !== projectId || area.productId !== null)
      throw new ProductError('NOT_FOUND', 'Area not found in this project');
    return area.id;
  }
  const current = areas.find(
    (a) =>
      a.customerId === customerId &&
      a.projectId === projectId &&
      a.productId === null &&
      a.isGeneral,
  );
  if (current !== undefined) return current.id;
  const named = areas.find(
    (a) => a.customerId === customerId && a.projectId === projectId && a.title === 'General',
  );
  if (named !== undefined && named.productId !== null)
    throw new ProductError('NOT_FOUND', 'General is no longer a legacy project area');
  const at = new Date().toISOString();
  const area: Area =
    named === undefined
      ? {
          id: randomUUID(),
          customerId,
          productId: null,
          projectId,
          parentId: null,
          title: 'General',
          isGeneral: true,
          archivedAt: null,
          convertedFromIdeaId: null,
          version: 1,
          createdAt: at,
          updatedAt: at,
        }
      : { ...named, isGeneral: true };
  memory.state.areas.set(area.id, area);
  return area.id;
}
