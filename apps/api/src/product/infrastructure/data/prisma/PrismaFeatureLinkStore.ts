import { randomUUID } from 'node:crypto';
import type { ProductFeatureWorkItem, ProductWorkItem } from '@prisma/client';
import type { Viewer } from '../../../../shared/core/domain/access-scope.js';
import type { FeatureLink, ProductWorkLink } from '../../../core/domain/types.js';
import { readableProjects } from '../../../core/idea-scope.js';
import type {
  EditMembers,
  FeatureLinkWrite,
  IFeatureLinkStore,
  ProductAreaLinkWrite,
  RequestChange,
} from '../../../core/ports/FeatureLinkStore.port.js';
import { ProductError } from '../../../core/subjects/errors.js';
import { normalizedAreaLinkWrite, validateAreaLinkWrite } from '../../../core/work/area-links.js';
import { areaOf } from './product-areas.js';
import { type ProductDatabase, type ProductTransaction, productWrite } from './product-write.js';

function linkOf(row: ProductFeatureWorkItem): FeatureLink {
  return { ...row, linkedAt: row.linkedAt.toISOString() };
}
export class PrismaFeatureLinkStore implements IFeatureLinkStore {
  constructor(readonly db: ProductDatabase) {}
  private async workLink(tx: ProductTransaction, row: ProductWorkItem): Promise<ProductWorkLink> {
    const areas = await tx.productWorkArea.findMany({
      where: { workItemId: row.workItemId, customerId: row.customerId, productId: row.productId },
    });
    return {
      ...row,
      areaIds: areas.map((area) => area.areaId).toSorted((a, b) => a.localeCompare(b)),
      linkedAt: row.linkedAt.toISOString(),
    };
  }
  getAreas(customerId: string, workItemId: string): Promise<ProductWorkLink | null> {
    return this.db.$transaction(
      async (tx) => {
        const row = await tx.productWorkItem.findFirst({ where: { customerId, workItemId } });
        return row === null ? null : this.workLink(tx, row);
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
  async ofProduct(
    customerId: string,
    productId: string,
    viewer: Viewer,
  ): Promise<ProductWorkLink[]> {
    const projectIds = await readableProjects(customerId, viewer);
    return this.db.$transaction(
      async (tx) => {
        const rows = await tx.productWorkItem.findMany({
          where: { customerId, productId, ...(projectIds && { projectId: { in: projectIds } }) },
        });
        return Promise.all(rows.map((row) => this.workLink(tx, row)));
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
  replaceAreas(command: ProductAreaLinkWrite): Promise<ProductWorkLink> {
    const input = normalizedAreaLinkWrite(command);
    return productWrite(this.db, 'product.work.areas', input, (tx) => this.replaceIn(tx, input));
  }
  async editRequest(input: RequestChange, edit: EditMembers) {
    return productWrite(this.db, 'product.request.edit', input, async (tx) => {
      const { customerId, productId, requestId, title, text } = input;
      const rows = await tx.productWorkItem.findMany({
        where: { customerId, productId, requestId },
      });
      const links = await Promise.all(rows.map((row) => this.workLink(tx, row)));
      await edit(tx, links);
      for (const link of links) {
        await this.replaceIn(tx, {
          ...input,
          projectId: link.projectId,
          workItemId: link.workItemId,
          baseVersion: link.version,
          request: { id: requestId, title, text },
        });
      }
      return links.map((link) => link.workItemId);
    });
  }
  private async replaceIn(tx: ProductTransaction, input: ProductAreaLinkWrite) {
    const stored = await tx.productWorkItem.findUnique({
      where: { workItemId: input.workItemId },
    });
    const prior = stored === null ? null : await this.workLink(tx, stored);
    const areas = await tx.productArea.findMany({
      where: {
        customerId: input.customerId,
        productId: input.productId,
        id: { in: input.areaIds },
      },
    });
    validateAreaLinkWrite(
      input,
      prior,
      areas.map((area) => areaOf(area)),
    );
    const data = {
      customerId: input.customerId,
      productId: input.productId,
      projectId: input.projectId,
      linkedAt: new Date(),
      by: input.by,
      version: (prior?.version ?? 0) + 1,
    };
    const row = await tx.productWorkItem.upsert({
      where: { workItemId: input.workItemId },
      create: {
        workItemId: input.workItemId,
        ...data,
        requestId: input.request?.id ?? input.workItemId,
        requestTitle: input.request?.title ?? null,
        requestText: input.request?.text ?? null,
      },
      update: {
        ...data,
        ...(input.request && {
          requestTitle: input.request.title,
          requestText: input.request.text,
        }),
      },
    });
    // Retain original author/time on links that remain selected.
    const existing = await tx.productWorkArea.findMany({ where: { workItemId: row.workItemId } });
    const kept = new Set(input.areaIds);
    for (const edge of existing)
      if (!kept.has(edge.areaId))
        await tx.productWorkArea.delete({
          where: { workItemId_areaId: { workItemId: row.workItemId, areaId: edge.areaId } },
        });
    const current = new Set(existing.map((edge) => edge.areaId));
    for (const areaId of input.areaIds)
      if (!current.has(areaId))
        await tx.productWorkArea.create({
          data: {
            workItemId: row.workItemId,
            customerId: row.customerId,
            productId: row.productId,
            areaId,
            by: input.by,
            linkedAt: data.linkedAt,
          },
        });
    return this.workLink(tx, row);
  }
  async dropMissingAreas(customerId: string, workItemId: string): Promise<void> {
    const input = { customerId, workItemId, opId: randomUUID(), by: 'system:product-repair' };
    await productWrite(this.db, 'product.work.areas.repair', input, async (tx) => {
      const prior = await tx.productWorkItem.findFirst({ where: { customerId, workItemId } });
      const link = prior === null ? null : await this.workLink(tx, prior);
      if (link !== null && link.areaIds.length > 0) {
        await tx.productWorkArea.deleteMany({ where: { customerId, workItemId } });
        await tx.productWorkItem.update({
          where: { workItemId },
          data: { version: { increment: 1 } },
        });
      }
      return null;
    });
  }
  get(customerId: string, workItemId: string): Promise<FeatureLink | null> {
    return this.db.$transaction(async (tx) => {
      const row = await tx.productFeatureWorkItem.findFirst({ where: { customerId, workItemId } });
      return row === null ? null : linkOf(row);
    });
  }
  ofFeature(customerId: string, featureId: string): Promise<FeatureLink[]> {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.productFeatureWorkItem.findMany({ where: { customerId, featureId } });
      return rows.map((row) => linkOf(row));
    });
  }
  all(customerId: string): Promise<FeatureLink[]> {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.productFeatureWorkItem.findMany({
        where: { customerId, featureId: { not: null } },
      });
      return rows.map((row) => linkOf(row));
    });
  }
  set(input: FeatureLinkWrite): Promise<FeatureLink> {
    return productWrite(this.db, 'feature.link', input, async (tx) => {
      const prior = await tx.productFeatureWorkItem.findUnique({
        where: { workItemId: input.workItemId },
      });
      if (prior !== null && prior.customerId !== input.customerId)
        throw new ProductError('NOT_FOUND', 'Work item link not found');
      if (
        input.featureId !== null &&
        (await tx.productFeature.findFirst({
          where: { customerId: input.customerId, id: input.featureId },
        })) === null
      )
        throw new ProductError('NOT_FOUND', 'Feature not found');
      if ((prior?.version ?? 0) !== input.baseVersion)
        throw new ProductError(
          'STALE',
          'Work item link changed',
          prior === null ? null : linkOf(prior),
        );
      const data = {
        customerId: input.customerId,
        featureId: input.featureId,
        by: input.by,
        version: (prior?.version ?? 0) + 1,
        linkedAt: new Date(),
      };
      return linkOf(
        await tx.productFeatureWorkItem.upsert({
          where: { workItemId: input.workItemId },
          create: { workItemId: input.workItemId, ...data },
          update: data,
        }),
      );
    });
  }
  async dropMissing(customerId: string, workItemId: string): Promise<void> {
    const input = { customerId, workItemId, opId: randomUUID(), by: 'system:product-repair' };
    await productWrite(this.db, 'feature.link.repair', input, async (tx) => {
      const prior = await tx.productFeatureWorkItem.findFirst({
        where: { customerId, workItemId },
      });
      if (prior?.featureId != null)
        await tx.productFeatureWorkItem.update({
          where: { workItemId },
          data: { featureId: null, version: { increment: 1 } },
        });
      return null;
    });
  }
}
