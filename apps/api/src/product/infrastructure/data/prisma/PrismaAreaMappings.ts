import { validateMapping } from '../../../core/areas/mapping-rules.js';
import type { ProductWrite } from '../../../core/domain/types.js';
import type {
  IAreaMappings,
  ProductAreaMapping,
  ProductScope,
} from '../../../core/ports/AreaMappings.port.js';
import { ProductError } from '../../../core/subjects/errors.js';
import { areaOf } from './product-areas.js';
import { type ProductDatabase, productWrite } from './product-write.js';

export class PrismaAreaMappings implements IAreaMappings {
  constructor(readonly db: ProductDatabase) {}
  async clearCustomer(customerId: string): Promise<void> {
    await this.db.$transaction((tx) => tx.productAreaMapping.deleteMany({ where: { customerId } }));
  }
  scopes(repositoryId?: string) {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.productRepository.findMany({
        where: repositoryId === undefined ? {} : { repositoryId },
        distinct: ['customerId', 'productId'],
        select: { customerId: true, productId: true },
      });
      return [...new Map(rows.map((row) => [`${row.customerId}:${row.productId}`, row])).values()];
    });
  }
  repositories(scope: ProductScope) {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.productRepository.findMany({
        where: { customerId: scope.customerId, productId: scope.productId },
        orderBy: { repositoryId: 'asc' },
      });
      return rows.map((row) => row.repositoryId);
    });
  }

  selectRepositories(input: ProductWrite & ProductScope & { repositoryIds: string[] }) {
    const normalized = {
      ...input,
      repositoryIds: [...new Set(input.repositoryIds)].toSorted((a, b) => a.localeCompare(b)),
    };
    return productWrite(this.db, 'area.repositories', normalized, async (tx) => {
      const scope = { customerId: input.customerId, productId: input.productId };
      const mappings = await tx.productAreaMapping.findMany({ where: scope });
      if (mappings.some((row) => !normalized.repositoryIds.includes(row.repositoryId)))
        throw new ProductError(
          'SYNC_CONFLICT',
          'A mapped repository cannot be removed from the product scope',
        );
      await tx.productRepository.deleteMany({ where: scope });
      for (const repositoryId of normalized.repositoryIds)
        await tx.productRepository.create({ data: { ...scope, repositoryId } });
      return normalized.repositoryIds;
    });
  }
  list(scope: ProductScope) {
    return this.db.$transaction((tx) =>
      tx.productAreaMapping.findMany({
        where: { customerId: scope.customerId, productId: scope.productId },
      }),
    );
  }
  record(input: ProductWrite & ProductAreaMapping) {
    return productWrite(this.db, 'area.mapping', input, async (tx) => {
      const scope = { customerId: input.customerId, productId: input.productId };
      const row = await tx.productArea.findFirst({ where: { ...scope, id: input.areaId } });
      const repositories = await tx.productRepository.findMany({ where: scope });
      validateMapping(
        input,
        row === null ? null : areaOf(row),
        repositories.map((repo) => repo.repositoryId),
        await tx.productAreaMapping.findMany({
          where: { customerId: scope.customerId, productId: scope.productId },
        }),
      );
      const { customerId, productId, areaId, repositoryId, functionalAreaId, revision } = input;
      const data = { customerId, productId, areaId, repositoryId, functionalAreaId, revision };
      return tx.productAreaMapping.upsert({
        where: {
          customerId_productId_repositoryId_functionalAreaId: {
            customerId,
            productId,
            repositoryId,
            functionalAreaId,
          },
        },
        create: data,
        update: { revision },
      });
    });
  }
}
