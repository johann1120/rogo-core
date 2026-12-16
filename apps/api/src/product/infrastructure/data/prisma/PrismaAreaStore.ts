import type { ProductArea } from '@prisma/client';
import { assertAreaCreation, assertAreaParent } from '../../../core/areas/hierarchy.js';
import type { AreaCommand, AreaCreate, IAreaStore } from '../../../core/ports/AreaStore.port.js';
import { ProductError } from '../../../core/subjects/errors.js';
import { areaOf } from './product-areas.js';
import { removeContent } from './product-subjects.js';
import { type ProductDatabase, type ProductTransaction, productWrite } from './product-write.js';
export class PrismaAreaStore implements IAreaStore {
  constructor(readonly db: ProductDatabase) {}
  ownerOf(id: string) {
    return this.db.$transaction(async (tx) =>
      tx.productArea.findUnique({
        where: { id },
        select: { customerId: true, productId: true, projectId: true },
      }),
    );
  }
  async customerOf(id: string): Promise<string | null> {
    const owner = await this.ownerOf(id);
    return owner?.customerId ?? null;
  }
  get(customerId: string, id: string) {
    return this.db.$transaction(async (tx) => {
      const row = await tx.productArea.findFirst({ where: { customerId, id } });
      return row === null ? null : areaOf(row);
    });
  }
  ofProduct(customerId: string, productId: string) {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.productArea.findMany({
        where: { customerId, productId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      return rows.map((row) => areaOf(row));
    });
  }
  list(customerId: string, projectId: string) {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.productArea.findMany({
        where: { customerId, projectId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      return rows.map((row) => areaOf(row));
    });
  }
  create(input: AreaCreate, enforcedDepth?: number) {
    return productWrite(this.db, 'area.create', input, async (tx) => {
      if (input.productId === undefined && input.projectId === undefined)
        throw new ProductError('NOT_FOUND', 'An area requires a product');
      const productId = input.productId ?? null;
      const projectId = input.projectId ?? null;
      if (projectId !== null) await this.unique(tx, input.customerId, projectId, input.title);
      const parentId = input.parentId ?? null;
      const rows = await this.parentRows(tx, { customerId: input.customerId, productId }, parentId);
      assertAreaCreation(
        rows.map((row) => areaOf(row)),
        input,
        enforcedDepth,
      );
      return areaOf(
        await tx.productArea.create({
          data: {
            customerId: input.customerId,
            productId,
            projectId,
            parentId,
            title: input.title,
          },
        }),
      );
    });
  }
  rename(input: AreaCommand & { title: string }) {
    return productWrite(this.db, 'area.rename', input, async (tx) => {
      const row = await this.required(tx, input);
      if (row.projectId !== null)
        await this.unique(tx, input.customerId, row.projectId, input.title, row.id);
      return areaOf(
        await tx.productArea.update({
          where: { id: row.id },
          data: { title: input.title, version: { increment: 1 } },
        }),
      );
    });
  }
  reparent(input: AreaCommand & { parentId: string | null }) {
    return productWrite(this.db, 'area.reparent', input, async (tx) => {
      const row = await this.required(tx, input);
      assertAreaParent(await this.parentRows(tx, row, input.parentId), row, input.parentId, row.id);
      return areaOf(
        await tx.productArea.update({
          where: { id: row.id },
          data: { parentId: input.parentId, version: { increment: 1 } },
        }),
      );
    });
  }
  archive(input: AreaCommand & { archived: boolean }) {
    return productWrite(this.db, 'area.archive', input, async (tx) => {
      const row = await this.required(tx, input);
      return areaOf(
        await tx.productArea.update({
          where: { id: row.id },
          data: { archivedAt: input.archived ? new Date() : null, version: { increment: 1 } },
        }),
      );
    });
  }
  delete(input: AreaCommand) {
    return productWrite(this.db, 'area.delete', input, async (tx) => {
      const row = await this.required(tx, input);
      if ((await tx.productArea.count({ where: { parentId: row.id } })) > 0)
        throw new ProductError('HAS_CHILDREN', 'Move the child areas before deleting this area');
      if ((await tx.productFeature.count({ where: { areaId: row.id } })) > 0)
        throw new ProductError('HAS_FEATURES', 'Move the features out before deleting this Area');
      if ((await tx.productWorkArea.count({ where: { areaId: row.id } })) > 0)
        throw new ProductError('HAS_WORK_ITEMS', 'Unlink the work before deleting this area');
      if ((await tx.productAreaMapping.count({ where: { areaId: row.id } })) > 0)
        throw new ProductError(
          'SYNC_CONFLICT',
          'Resolve the functional-area mapping before deleting this area',
        );
      await removeContent(tx, input, { kind: 'area', id: row.id });
      await tx.productArea.delete({ where: { id: row.id } });
      return { id: row.id };
    });
  }
  private async parentRows(
    tx: ProductTransaction,
    scope: { customerId: string; productId: string | null },
    parentId: string | null,
  ): Promise<ProductArea[]> {
    return parentId === null
      ? []
      : await tx.productArea.findMany({
          where: {
            customerId: scope.customerId,
            productId: scope.productId,
          },
        });
  }
  private async required(tx: ProductTransaction, input: AreaCommand): Promise<ProductArea> {
    const row = await tx.productArea.findFirst({
      where: { id: input.id, customerId: input.customerId },
    });
    if (row === null) throw new ProductError('NOT_FOUND', 'Area not found');
    if (row.version !== input.baseVersion)
      throw new ProductError('STALE', 'Area changed', areaOf(row));
    return row;
  }
  private async unique(
    tx: ProductTransaction,
    customerId: string,
    projectId: string | null,
    title: string,
    except?: string,
  ) {
    const row = await tx.productArea.findFirst({ where: { customerId, projectId, title } });
    if (row !== null && row.id !== except)
      throw new ProductError('NAME_TAKEN', 'An Area with this name already exists');
  }
}
