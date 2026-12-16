import type { ProductArea } from '@prisma/client';
import type { Area } from '../../../core/domain/types.js';
import { ProductError } from '../../../core/subjects/errors.js';
import type { ProductTransaction } from './product-write.js';
export function areaOf(row: ProductArea): Area {
  return {
    ...row,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
// Called under productWrite's customer lock, so default creation and assignment are atomic.
export async function featureArea(
  tx: ProductTransaction,
  customerId: string,
  projectId: string,
  areaId?: string,
): Promise<string> {
  if (areaId !== undefined) {
    const area = await tx.productArea.findFirst({
      where: { id: areaId, customerId, projectId, productId: null },
    });
    if (area === null) throw new ProductError('NOT_FOUND', 'Area not found in this project');
    return area.id;
  }
  const current = await tx.productArea.findFirst({
    where: { customerId, projectId, productId: null, isGeneral: true },
  });
  if (current !== null) return current.id;
  // Reuse a manually-created General when present.
  const general = await tx.productArea.upsert({
    where: { customerId_projectId_title: { customerId, projectId, title: 'General' } },
    create: { customerId, projectId, title: 'General', isGeneral: true },
    update: { isGeneral: true },
  });
  if (general.productId !== null)
    throw new ProductError('NOT_FOUND', 'General is no longer a legacy project area');
  return general.id;
}
