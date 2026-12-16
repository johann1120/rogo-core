import { randomUUID } from 'node:crypto';
import type { Feature } from '../../domain/types.js';
import { ProductError } from '../../subjects/errors.js';
import type {
  FeatureCreate,
  FeatureDelete,
  FeatureFilter,
  FeatureUpdate,
  IFeatureStore,
} from '../FeatureStore.port.js';
import { ProductMemory } from './ProductMemory.js';
import { featureArea } from './product-areas.js';
import { removeContent } from './product-subjects.js';

export class InMemoryFeatureStore implements IFeatureStore {
  constructor(readonly memory = new ProductMemory()) {}
  async ownerOf(id: string) {
    const row = this.memory.state.features.get(id);
    return row
      ? { customerId: row.customerId, productId: row.productId, projectId: row.projectId }
      : null;
  }
  async customerOf(id: string): Promise<string | null> {
    const owner = await this.ownerOf(id);
    return owner?.customerId ?? null;
  }
  get(customerId: string, id: string): Promise<Feature | null> {
    const row = this.memory.state.features.get(id);
    return Promise.resolve(row?.customerId === customerId ? structuredClone(row) : null);
  }
  list(customerId: string, filter: FeatureFilter = {}): Promise<Feature[]> {
    return Promise.resolve(
      structuredClone(
        [...this.memory.state.features.values()]
          .filter(
            (row) =>
              row.customerId === customerId &&
              (filter.projectId === undefined || row.projectId === filter.projectId) &&
              (filter.productId === undefined || row.productId === filter.productId) &&
              (filter.includeArchived === true || row.archivedAt === null),
          )
          .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)),
      ),
    );
  }
  create(input: FeatureCreate): Promise<Feature> {
    return this.memory.write('feature.create', input, () => {
      const now = new Date().toISOString();
      const row: Feature = {
        id: randomUUID(),
        customerId: input.customerId,
        productId: input.productId,
        projectId: input.projectId,
        title: input.title,
        areaId: featureArea(this.memory, input.customerId, input.projectId, input.areaId),
        archivedAt: null,
        convertedFromIdeaId: null,
        version: 1,
        createdAt: now,
        updatedAt: now,
      };
      this.memory.state.features.set(row.id, row);
      return row;
    });
  }
  update(input: FeatureUpdate): Promise<Feature> {
    return this.memory.write('feature.update', input, () => {
      const row = this.required(input.customerId, input.id, input.baseVersion);
      const next = {
        ...row,
        areaId: featureArea(
          this.memory,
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
        ...(input.archivedAt === undefined ? {} : { archivedAt: input.archivedAt }),
        version: row.version + 1,
        updatedAt: new Date().toISOString(),
      };
      this.memory.state.features.set(row.id, next);
      return next;
    });
  }
  deleteFeature(input: FeatureDelete): Promise<{ id: string }> {
    return this.memory.write('feature.delete', input, () => {
      this.required(input.customerId, input.id, input.baseVersion);
      if (
        [...this.memory.state.links.values()].some(
          (row) => row.customerId === input.customerId && row.featureId === input.id,
        )
      )
        throw new ProductError('HAS_WORK_ITEMS', 'Feature has work items');
      removeContent(this.memory, input, { kind: 'feature', id: input.id });
      this.memory.state.features.delete(input.id);
      return { id: input.id };
    });
  }
  private required(customerId: string, id: string, version: number): Feature {
    const row = this.memory.state.features.get(id);
    if (row?.customerId !== customerId) throw new ProductError('NOT_FOUND', 'Feature not found');
    if (row.version !== version) throw new ProductError('STALE', 'Feature changed', row);
    return row;
  }
}
