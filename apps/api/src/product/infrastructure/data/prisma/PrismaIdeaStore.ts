import type { ProductIdea } from '@prisma/client';
import type { Viewer } from '../../../../shared/core/domain/access-scope.js';
import { assertAreaParent } from '../../../core/areas/hierarchy.js';
import type { Area, Feature, Idea } from '../../../core/domain/types.js';
import { readableProjects } from '../../../core/idea-scope.js';
import type {
  IdeaCommand,
  IdeaCreate,
  IdeaFilter,
  IdeaUpdate,
  IIdeaStore,
} from '../../../core/ports/IdeaStore.port.js';
import { ProductError } from '../../../core/subjects/errors.js';
import { featureOf } from './PrismaFeatureStore.js';
import { areaOf, featureArea } from './product-areas.js';
import { moveContent, queueFiles, removeContent } from './product-subjects.js';
import { type ProductDatabase, productWrite } from './product-write.js';

function ideaOf({ createdBy: _createdBy, ...row }: ProductIdea): Idea {
  return { ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
}
export class PrismaIdeaStore implements IIdeaStore {
  constructor(readonly db: ProductDatabase) {}
  ownerOf(id: string) {
    return this.db.$transaction(async (tx) =>
      tx.productIdea.findUnique({
        where: { id },
        select: { customerId: true, productId: true, projectId: true },
      }),
    );
  }
  async customerOf(id: string): Promise<string | null> {
    const owner = await this.ownerOf(id);
    return owner?.customerId ?? null;
  }
  get(customerId: string, id: string): Promise<Idea | null> {
    return this.db.$transaction(async (tx) => {
      const row = await tx.productIdea.findFirst({ where: { customerId, id } });
      return row === null ? null : ideaOf(row);
    });
  }
  async list(customerId: string, viewer: Viewer, filter: IdeaFilter = {}): Promise<Idea[]> {
    const projectIds = await readableProjects(customerId, viewer);
    return this.db.$transaction(async (tx) => {
      const rows = await tx.productIdea.findMany({
        where: {
          customerId,
          ...(projectIds && { AND: [{ projectId: { in: projectIds } }] }),
          ...(filter.projectId === undefined ? {} : { projectId: filter.projectId }),
          ...(filter.productId === undefined ? {} : { productId: filter.productId }),
          ...(filter.includeConverted === true
            ? {}
            : { convertedToFeatureId: null, convertedToAreaId: null }),
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      return rows.map((row) => ideaOf(row));
    });
  }
  create(input: IdeaCreate): Promise<Idea> {
    return productWrite(this.db, 'idea.create', input, async (tx) =>
      ideaOf(
        await tx.productIdea.create({
          data: {
            customerId: input.customerId,
            productId: input.productId,
            projectId: input.projectId,
            title: input.title,
            createdBy: input.by,
          },
        }),
      ),
    );
  }
  async creatorsOf(customerId: string, ids: readonly string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await this.db.$transaction(async (tx) =>
      tx.productIdea.findMany({
        where: { customerId, id: { in: [...ids] } },
        select: { id: true, createdBy: true },
      }),
    );
    return new Map(
      rows.flatMap((row): [string, string][] =>
        row.createdBy === null ? [] : [[row.id, row.createdBy]],
      ),
    );
  }
  update(input: IdeaUpdate): Promise<Idea> {
    return productWrite(this.db, 'idea.update', input, async (tx) => {
      const row = await tx.productIdea.findFirst({
        where: { customerId: input.customerId, id: input.id },
      });
      this.check(row, input);
      return ideaOf(
        await tx.productIdea.update({
          where: { id: input.id },
          data: {
            ...(input.title === undefined ? {} : { title: input.title }),
            ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
            ...(input.productId === undefined ? {} : { productId: input.productId }),
            version: { increment: 1 },
          },
        }),
      );
    });
  }
  deleteIdea(input: IdeaCommand): Promise<{ id: string }> {
    return productWrite(this.db, 'idea.delete', input, async (tx) => {
      const row = await tx.productIdea.findFirst({
        where: { customerId: input.customerId, id: input.id },
      });
      this.check(row, input, true);
      await removeContent(tx, input, { kind: 'idea', id: input.id });
      await tx.productIdea.delete({ where: { id: input.id } });
      return { id: input.id };
    });
  }
  convertIdea(input: IdeaCommand): Promise<Feature> {
    return productWrite(this.db, 'idea.convert', input, async (tx) => {
      const row = await tx.productIdea.findFirst({
        where: { customerId: input.customerId, id: input.id },
      });
      this.check(row, input);
      if (row === null) throw new ProductError('NOT_FOUND', 'Idea not found');
      const feature = featureOf(
        await tx.productFeature.create({
          data: {
            customerId: row.customerId,
            productId: row.productId,
            projectId: row.projectId,
            title: row.title,
            convertedFromIdeaId: row.id,
            areaId: await featureArea(tx, row.customerId, row.projectId),
          },
        }),
      );
      await moveContent(
        tx,
        input.customerId,
        { kind: 'idea', id: row.id },
        { kind: 'feature', id: feature.id },
      );
      await tx.productIdea.update({
        where: { id: row.id },
        data: { convertedToFeatureId: feature.id, version: { increment: 1 } },
      });
      await queueFiles(
        tx,
        input,
        { kind: 'idea', id: row.id },
        { kind: 'feature', id: feature.id },
      );
      return feature;
    });
  }
  convertToArea(input: IdeaCommand & { parentId: string | null }): Promise<Area> {
    return productWrite(this.db, 'idea.convert.area', input, async (tx) => {
      const idea = await tx.productIdea.findFirst({
        where: { customerId: input.customerId, id: input.id },
      });
      this.check(idea, input);
      if (idea === null) throw new ProductError('NOT_FOUND', 'Idea not found');
      const parents = await tx.productArea.findMany({
        where: { customerId: idea.customerId, productId: idea.productId },
      });
      assertAreaParent(parents, idea, input.parentId);
      const area = areaOf(
        await tx.productArea.create({
          data: {
            customerId: idea.customerId,
            productId: idea.productId,
            title: idea.title,
            parentId: input.parentId,
            convertedFromIdeaId: idea.id,
          },
        }),
      );
      const from = { kind: 'idea' as const, id: idea.id },
        to = { kind: 'area' as const, id: area.id };
      await moveContent(tx, input.customerId, from, to);
      await tx.productIdea.update({
        where: { id: idea.id },
        data: { convertedToAreaId: area.id, version: { increment: 1 } },
      });
      await queueFiles(tx, input, from, to);
      return area;
    });
  }
  private check(row: ProductIdea | null, input: IdeaCommand, allowConverted = false): void {
    if (row === null) throw new ProductError('NOT_FOUND', 'Idea not found');
    if (!allowConverted && (row.convertedToFeatureId !== null || row.convertedToAreaId !== null))
      throw new ProductError('ALREADY_CONVERTED', 'Idea already converted');
    if (row.version !== input.baseVersion)
      throw new ProductError('STALE', 'Idea changed', ideaOf(row));
  }
}
