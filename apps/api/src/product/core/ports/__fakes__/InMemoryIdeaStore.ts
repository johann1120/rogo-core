import { randomUUID } from 'node:crypto';
import type { Viewer } from '../../../../shared/core/domain/access-scope.js';
import { assertAreaParent } from '../../areas/hierarchy.js';
import type { Area, Feature, Idea } from '../../domain/types.js';
import { readableProjects } from '../../idea-scope.js';
import { ProductError } from '../../subjects/errors.js';
import type {
  IdeaCommand,
  IdeaCreate,
  IdeaFilter,
  IdeaUpdate,
  IIdeaStore,
} from '../IdeaStore.port.js';
import { ProductMemory } from './ProductMemory.js';
import { featureArea } from './product-areas.js';
import { moveContent, queueFiles, removeContent } from './product-subjects.js';

export class InMemoryIdeaStore implements IIdeaStore {
  constructor(readonly memory = new ProductMemory()) {}
  async ownerOf(id: string) {
    const row = this.memory.state.ideas.get(id);
    return row
      ? { customerId: row.customerId, productId: row.productId, projectId: row.projectId }
      : null;
  }
  async customerOf(id: string): Promise<string | null> {
    const owner = await this.ownerOf(id);
    return owner?.customerId ?? null;
  }
  get(customerId: string, id: string): Promise<Idea | null> {
    const row = this.memory.state.ideas.get(id);
    return Promise.resolve(row?.customerId === customerId ? structuredClone(row) : null);
  }
  async list(customerId: string, viewer: Viewer, filter: IdeaFilter = {}): Promise<Idea[]> {
    const projectIds = await readableProjects(customerId, viewer);
    return structuredClone(
      [...this.memory.state.ideas.values()]
        .filter(
          (row) =>
            row.customerId === customerId &&
            (!projectIds || projectIds.includes(row.projectId)) &&
            (filter.projectId === undefined || row.projectId === filter.projectId) &&
            (filter.productId === undefined || row.productId === filter.productId) &&
            (filter.includeConverted === true ||
              (row.convertedToFeatureId === null && row.convertedToAreaId === null)),
        )
        .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)),
    );
  }
  private readonly creators = new Map<string, string>();
  creatorsOf(customerId: string, ids: readonly string[]): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    for (const id of ids) {
      const by = this.creators.get(id);
      if (by !== undefined && this.memory.state.ideas.get(id)?.customerId === customerId)
        found.set(id, by);
    }
    return Promise.resolve(found);
  }
  create(input: IdeaCreate): Promise<Idea> {
    return this.memory.write('idea.create', input, () => {
      const now = new Date().toISOString();
      const row: Idea = {
        id: randomUUID(),
        customerId: input.customerId,
        productId: input.productId,
        projectId: input.projectId,
        title: input.title,
        convertedToFeatureId: null,
        convertedToAreaId: null,
        version: 1,
        createdAt: now,
        updatedAt: now,
      };
      this.memory.state.ideas.set(row.id, row);
      this.creators.set(row.id, input.by);
      return row;
    });
  }
  update(input: IdeaUpdate): Promise<Idea> {
    return this.memory.write('idea.update', input, () => {
      const row = this.required(input.customerId, input.id, input.baseVersion);
      const next = {
        ...row,
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
        ...(input.productId === undefined ? {} : { productId: input.productId }),
        version: row.version + 1,
        updatedAt: new Date().toISOString(),
      };
      this.memory.state.ideas.set(row.id, next);
      return next;
    });
  }
  deleteIdea(input: IdeaCommand): Promise<{ id: string }> {
    return this.memory.write('idea.delete', input, () => {
      this.required(input.customerId, input.id, input.baseVersion, true);
      removeContent(this.memory, input, { kind: 'idea', id: input.id });
      this.memory.state.ideas.delete(input.id);
      return { id: input.id };
    });
  }
  convertIdea(input: IdeaCommand): Promise<Feature> {
    return this.memory.write('idea.convert', input, () => {
      const idea = this.required(input.customerId, input.id, input.baseVersion);
      const now = new Date().toISOString();
      const feature: Feature = {
        id: randomUUID(),
        customerId: idea.customerId,
        projectId: idea.projectId,
        productId: idea.productId,
        title: idea.title,
        convertedFromIdeaId: idea.id,
        areaId: featureArea(this.memory, idea.customerId, idea.projectId),
        archivedAt: null,
        version: 1,
        createdAt: now,
        updatedAt: now,
      };
      this.memory.state.features.set(feature.id, feature);
      moveContent(
        this.memory,
        input.customerId,
        { kind: 'idea', id: idea.id },
        { kind: 'feature', id: feature.id },
      );
      this.memory.state.ideas.set(idea.id, {
        ...idea,
        convertedToFeatureId: feature.id,
        version: idea.version + 1,
        updatedAt: now,
      });
      queueFiles(
        this.memory,
        input,
        { kind: 'idea', id: idea.id },
        { kind: 'feature', id: feature.id },
      );
      return feature;
    });
  }
  convertToArea(input: IdeaCommand & { parentId: string | null }): Promise<Area> {
    return this.memory.write('idea.convert.area', input, () => {
      const idea = this.required(input.customerId, input.id, input.baseVersion);
      assertAreaParent([...this.memory.state.areas.values()], idea, input.parentId);
      const now = new Date().toISOString();
      const area: Area = {
        id: randomUUID(),
        customerId: idea.customerId,
        productId: idea.productId,
        projectId: null,
        parentId: input.parentId,
        title: idea.title,
        isGeneral: false,
        archivedAt: null,
        convertedFromIdeaId: idea.id,
        version: 1,
        createdAt: now,
        updatedAt: now,
      };
      this.memory.state.areas.set(area.id, area);
      const from = { kind: 'idea' as const, id: idea.id },
        to = { kind: 'area' as const, id: area.id };
      moveContent(this.memory, input.customerId, from, to);
      this.memory.state.ideas.set(idea.id, {
        ...idea,
        convertedToAreaId: area.id,
        version: idea.version + 1,
        updatedAt: now,
      });
      queueFiles(this.memory, input, from, to);
      return area;
    });
  }
  private required(customerId: string, id: string, version: number, allowConverted = false): Idea {
    const row = this.memory.state.ideas.get(id);
    if (row?.customerId !== customerId) throw new ProductError('NOT_FOUND', 'Idea not found');
    if (!allowConverted && (row.convertedToFeatureId !== null || row.convertedToAreaId !== null))
      throw new ProductError('ALREADY_CONVERTED', 'Idea already converted');
    if (row.version !== version) throw new ProductError('STALE', 'Idea changed', row);
    return row;
  }
}
