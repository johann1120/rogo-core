import type { Area, ProductWorkLink } from '../domain/types.js';
import type { ProductAreaLinkWrite } from '../ports/FeatureLinkStore.port.js';
import { ProductError } from '../subjects/errors.js';

// Set identity is independent of the order or repetition of an area's id in a command.
export function normalizedAreaLinkWrite(input: ProductAreaLinkWrite): ProductAreaLinkWrite {
  return { ...input, areaIds: [...new Set(input.areaIds)].toSorted((a, b) => a.localeCompare(b)) };
}

// Both adapters enforce the same scope and fence while holding their owning write lock.
export function validateAreaLinkWrite(
  input: ProductAreaLinkWrite,
  prior: ProductWorkLink | null,
  areas: readonly Area[],
): void {
  if (
    prior !== null &&
    (prior.customerId !== input.customerId ||
      prior.productId !== input.productId ||
      prior.projectId !== input.projectId)
  )
    throw new ProductError('NOT_FOUND', 'Work item is outside this product or execution context');
  const available = new Set(
    areas
      .filter((area) => area.customerId === input.customerId && area.productId === input.productId)
      .map((area) => area.id),
  );
  if (input.areaIds.some((id) => !available.has(id)))
    throw new ProductError('NOT_FOUND', 'Area not found in this product');
  if ((prior?.version ?? 0) !== input.baseVersion)
    throw new ProductError('STALE', 'Work item areas changed', prior);
}
