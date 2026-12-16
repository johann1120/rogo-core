import { randomUUID } from 'node:crypto';
import { assertAreaCreation, assertAreaParent } from '../../areas/hierarchy.js';
import type { Area } from '../../domain/types.js';
import { ProductError } from '../../subjects/errors.js';
import type { AreaCommand, AreaCreate, IAreaStore } from '../AreaStore.port.js';
import { ProductMemory } from './ProductMemory.js';
import { removeContent } from './product-subjects.js';
export class InMemoryAreaStore implements IAreaStore {
  constructor(readonly memory = new ProductMemory()) {}
  async ownerOf(id: string) {
    const row = this.memory.state.areas.get(id);
    return row
      ? { customerId: row.customerId, productId: row.productId, projectId: row.projectId }
      : null;
  }
  async customerOf(id: string): Promise<string | null> {
    const owner = await this.ownerOf(id);
    return owner?.customerId ?? null;
  }
  get(customerId: string, id: string): Promise<Area | null> {
    const row = this.memory.state.areas.get(id);
    return Promise.resolve(row?.customerId === customerId ? structuredClone(row) : null);
  }
  ofProduct(customerId: string, productId: string) {
    return Promise.resolve(
      this.rows().filter((a) => a.customerId === customerId && a.productId === productId),
    );
  }
  list(customerId: string, projectId: string) {
    return Promise.resolve(
      this.rows().filter((a) => a.customerId === customerId && a.projectId === projectId),
    );
  }
  create(input: AreaCreate, enforcedDepth?: number) {
    return this.memory.write('area.create', input, () => {
      if (input.productId === undefined && input.projectId === undefined)
        throw new ProductError('NOT_FOUND', 'An area requires a product');
      const productId = input.productId ?? null;
      const projectId = input.projectId ?? null;
      if (projectId !== null) this.unique(input.customerId, projectId, input.title);
      const parentId = input.parentId ?? null;
      assertAreaCreation(this.rows(), input, enforcedDepth);
      const at = new Date().toISOString();
      const area: Area = {
        id: randomUUID(),
        customerId: input.customerId,
        productId,
        projectId,
        parentId,
        title: input.title,
        isGeneral: false,
        archivedAt: null,
        convertedFromIdeaId: null,
        version: 1,
        createdAt: at,
        updatedAt: at,
      };
      this.memory.state.areas.set(area.id, area);
      return area;
    });
  }
  rename(input: AreaCommand & { title: string }) {
    return this.memory.write('area.rename', input, () => {
      const row = this.required(input);
      if (row.projectId !== null) this.unique(input.customerId, row.projectId, input.title, row.id);
      return this.update(row, { title: input.title });
    });
  }
  reparent(input: AreaCommand & { parentId: string | null }) {
    return this.memory.write('area.reparent', input, () => {
      const row = this.required(input);
      assertAreaParent(this.rows(), row, input.parentId, row.id);
      return this.update(row, { parentId: input.parentId });
    });
  }
  archive(input: AreaCommand & { archived: boolean }) {
    return this.memory.write('area.archive', input, () => {
      const row = this.required(input);
      return this.update(row, { archivedAt: input.archived ? new Date().toISOString() : null });
    });
  }
  delete(input: AreaCommand) {
    return this.memory.write('area.delete', input, () => {
      this.required(input);
      if ([...this.memory.state.areas.values()].some((a) => a.parentId === input.id))
        throw new ProductError('HAS_CHILDREN', 'Move the child areas before deleting this area');
      if ([...this.memory.state.features.values()].some((f) => f.areaId === input.id))
        throw new ProductError('HAS_FEATURES', 'Move the features out before deleting this Area');
      if ([...this.memory.state.productWork.values()].some((w) => w.areaIds.includes(input.id)))
        throw new ProductError('HAS_WORK_ITEMS', 'Unlink the work before deleting this area');
      if (
        [...this.memory.state.areaMappings.values()].some((mapping) => mapping.areaId === input.id)
      )
        throw new ProductError(
          'SYNC_CONFLICT',
          'Resolve the functional-area mapping before deleting this area',
        );
      removeContent(this.memory, input, { kind: 'area', id: input.id });
      this.memory.state.areas.delete(input.id);
      return { id: input.id };
    });
  }
  private rows(): Area[] {
    return structuredClone([...this.memory.state.areas.values()]).toSorted(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
    );
  }
  private update(
    row: Area,
    changes: Partial<Pick<Area, 'title' | 'parentId' | 'archivedAt'>>,
  ): Area {
    const area = {
      ...row,
      ...changes,
      version: row.version + 1,
      updatedAt: new Date().toISOString(),
    };
    this.memory.state.areas.set(area.id, area);
    return area;
  }
  private required(input: AreaCommand): Area {
    const row = this.memory.state.areas.get(input.id);
    if (row?.customerId !== input.customerId) throw new ProductError('NOT_FOUND', 'Area not found');
    if (row.version !== input.baseVersion) throw new ProductError('STALE', 'Area changed', row);
    return row;
  }
  private unique(customerId: string, projectId: string | null, title: string, except?: string) {
    if (
      [...this.memory.state.areas.values()].some(
        (a) =>
          a.customerId === customerId &&
          a.projectId === projectId &&
          a.title === title &&
          a.id !== except,
      )
    )
      throw new ProductError('NAME_TAKEN', 'An Area with this name already exists');
  }
}
