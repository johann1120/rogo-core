import type { ProductFeature } from '@prisma/client';
import type { Feature } from '../../../core/domain/types.js';
import type {
  FeatureCreate,
  FeatureDelete,
  FeatureFilter,
  FeatureUpdate,
  IFeatureStore,
} from '../../../core/ports/FeatureStore.port.js';
import { ProductError } from '../../../core/subjects/errors.js';
import { featureArea } from './product-areas.js';
import { removeContent } from './product-subjects.js';
import { type ProductDatabase, productWrite } from './product-write.js';

export function featureOf(row: ProductFeature): Feature {
  return {
    ...row,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
export class PrismaFeatureStore implements IFeatureStore {
  constructor(readonly db: ProductDatabase) {}
  ownerOf(id: string) {
    return this.db.$transaction(async (tx) =>
      tx.productFeature.findUnique({
        where: { id },
        select: { customerId: true, productId: true, projectId: true },
      }),
    );
  }
  async customerOf(id: string): Promise<string | null> {
    const owner = await this.ownerOf(id);
    return owner?.customerId ?? null;
  }
  get(customerId: string, id: string): Promise<Feature | null> {
    return this.db.$transaction(async (tx) => {
      const row = await tx.productFeature.findFirst({ where: { customerId, id } });
      return row === null ? null : featureOf(row);
    });
  }
  list(customerId: string, filter: FeatureFilter = {}): Promise<Feature[]> {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.productFeature.findMany({
        where: {
          customerId,
          ...(filter.projectId === undefined ? {} : { projectId: filter.projectId }),
          ...(filter.productId === undefined ? {} : { productId: filter.productId }),
          ...(filter.includeArchived === true ? {} : { archivedAt: null }),
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      return rows.map((row) => featureOf(row));
    });
  }
  create(input: FeatureCreate): Promise<Feature> {
    return productWrite(this.db, 'feature.create', input, async (tx) =>
      featureOf(
        await tx.productFeature.create({
          data: {
            customerId: input.customerId,
            productId: input.productId,
            projectId: input.projectId,
            title: input.title,
            areaId: await featureArea(tx, input.customerId, input.projectId, input.areaId),
          },
        }),
      ),
    );
  }
  update(input: FeatureUpdate): Promise<Feature> {
    return productWrite(this.db, 'feature.update', input, async (tx) => {
      const row = await tx.productFeature.findFirst({
        where: { customerId: input.customerId, id: input.id },
      });
      if (row === null) throw new ProductError('NOT_FOUND', 'Feature not found');
      if (row.version !== input.baseVersion)
        throw new ProductError('STALE', 'Feature changed', featureOf(row));
      return featureOf(
        await tx.productFeature.update({
          where: { id: row.id },
          data: {
            areaId: await featureArea(
              tx,
              input.customerId,
              input.projectId ?? row.projectId,
              input.areaId ??
                (input.projectId === undefined || input.projectId === row.projectId
                  ? row.areaId
                  : undefined),
            ),
            ...(input.title === undefined ? {} : { title: input.title }),
            ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
            ...(input.productId === undefined ? {} : { productId: input.productId }),
            ...(input.archivedAt === undefined
              ? {}
              : { archivedAt: input.archivedAt === null ? null : new Date(input.archivedAt) }),
            version: { increment: 1 },
          },
        }),
      );
    });
  }
  deleteFeature(input: FeatureDelete): Promise<{ id: string }> {
    return productWrite(this.db, 'feature.delete', input, async (tx) => {
      const row = await tx.productFeature.findFirst({
        where: { customerId: input.customerId, id: input.id },
      });
      if (row === null) throw new ProductError('NOT_FOUND', 'Feature not found');
      if (row.version !== input.baseVersion)
        throw new ProductError('STALE', 'Feature changed', featureOf(row));
      if (
        (await tx.productFeatureWorkItem.count({
          where: { customerId: input.customerId, featureId: row.id },
        })) > 0
      )
        throw new ProductError('HAS_WORK_ITEMS', 'Feature has work items');
      await removeContent(tx, input, { kind: 'feature', id: row.id });
      await tx.productFeature.delete({ where: { id: row.id } });
      return { id: row.id };
    });
  }
}
