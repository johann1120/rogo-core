import { validateMapping } from '../../areas/mapping-rules.js';
import type { ProductWrite } from '../../domain/types.js';
import { ProductError } from '../../subjects/errors.js';
import type { IAreaMappings, ProductAreaMapping, ProductScope } from '../AreaMappings.port.js';
import { ProductMemory } from './ProductMemory.js';

export class InMemoryAreaMappings implements IAreaMappings {
  constructor(readonly memory = new ProductMemory()) {}
  clearCustomer(customerId: string): Promise<void> {
    for (const [key, row] of this.memory.state.areaMappings)
      if (row.customerId === customerId) this.memory.state.areaMappings.delete(key);
    return Promise.resolve();
  }
  scopes(repositoryId?: string): Promise<ProductScope[]> {
    return Promise.resolve(
      [...this.memory.state.productRepositories.entries()]
        .filter(
          ([, ids]) => ids.length > 0 && (repositoryId === undefined || ids.includes(repositoryId)),
        )
        .map(([key]) => {
          const [customerId, productId] = key.split(':');
          if (customerId === undefined || productId === undefined)
            throw new Error('Invalid stored product scope');
          return { customerId, productId };
        }),
    );
  }
  repositories(scope: ProductScope): Promise<string[]> {
    return Promise.resolve(
      structuredClone(
        this.memory.state.productRepositories.get(`${scope.customerId}:${scope.productId}`) ?? [],
      ),
    );
  }
  selectRepositories(input: ProductWrite & ProductScope & { repositoryIds: string[] }) {
    const normalized = {
      ...input,
      repositoryIds: [...new Set(input.repositoryIds)].toSorted((a, b) => a.localeCompare(b)),
    };
    return this.memory.write('area.repositories', normalized, () => {
      if (
        [...this.memory.state.areaMappings.values()].some(
          (row) =>
            row.customerId === input.customerId &&
            row.productId === input.productId &&
            !normalized.repositoryIds.includes(row.repositoryId),
        )
      )
        throw new ProductError(
          'SYNC_CONFLICT',
          'A mapped repository cannot be removed from the product scope',
        );
      this.memory.state.productRepositories.set(
        `${input.customerId}:${input.productId}`,
        normalized.repositoryIds,
      );
      return normalized.repositoryIds;
    });
  }
  list(scope: ProductScope): Promise<ProductAreaMapping[]> {
    return Promise.resolve(
      structuredClone(
        [...this.memory.state.areaMappings.values()].filter(
          (row) => row.customerId === scope.customerId && row.productId === scope.productId,
        ),
      ),
    );
  }
  record(input: ProductWrite & ProductAreaMapping) {
    return this.memory.write('area.mapping', input, async () => {
      validateMapping(
        input,
        this.memory.state.areas.get(input.areaId) ?? null,
        await this.repositories(input),
        await this.list(input),
      );
      const { customerId, productId, areaId, repositoryId, functionalAreaId, revision } = input;
      const mapping = { customerId, productId, areaId, repositoryId, functionalAreaId, revision };
      this.memory.state.areaMappings.set(
        `${customerId}:${productId}:${repositoryId}:${functionalAreaId}`,
        mapping,
      );
      return mapping;
    });
  }
}
