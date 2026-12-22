import { randomUUID } from 'node:crypto';
import type { Viewer } from '../../../../shared/core/domain/access-scope.js';
import type { FeatureLink, ProductWorkLink } from '../../domain/types.js';
import { readableProjects } from '../../idea-scope.js';
import { ProductError } from '../../subjects/errors.js';
import { normalizedAreaLinkWrite, validateAreaLinkWrite } from '../../work/area-links.js';
import type {
  EditMembers,
  FeatureLinkWrite,
  IFeatureLinkStore,
  ProductAreaLinkWrite,
  RequestChange,
} from '../FeatureLinkStore.port.js';
import { ProductMemory } from './ProductMemory.js';

export class InMemoryFeatureLinkStore implements IFeatureLinkStore {
  constructor(readonly memory = new ProductMemory()) {}
  getAreas(customerId: string, workItemId: string): Promise<ProductWorkLink | null> {
    const row = this.memory.state.productWork.get(workItemId);
    return Promise.resolve(row?.customerId === customerId ? structuredClone(row) : null);
  }
  async ofProduct(
    customerId: string,
    productId: string,
    viewer: Viewer,
  ): Promise<ProductWorkLink[]> {
    const projectIds = await readableProjects(customerId, viewer);
    return structuredClone(
      [...this.memory.state.productWork.values()].filter(
        (row) =>
          row.customerId === customerId &&
          row.productId === productId &&
          (!projectIds || projectIds.includes(row.projectId)),
      ),
    );
  }
  replaceAreas(command: ProductAreaLinkWrite): Promise<ProductWorkLink> {
    const input = normalizedAreaLinkWrite(command);
    return this.memory.write('product.work.areas', input, () => {
      const prior = this.memory.state.productWork.get(input.workItemId) ?? null;
      validateAreaLinkWrite(input, prior, [...this.memory.state.areas.values()]);
      const row: ProductWorkLink = {
        requestId: prior?.requestId ?? input.request?.id ?? input.workItemId,
        requestTitle: prior?.requestTitle ?? input.request?.title ?? null,
        requestText: prior?.requestText ?? input.request?.text ?? null,
        workItemId: input.workItemId,
        customerId: input.customerId,
        productId: input.productId,
        projectId: input.projectId,
        areaIds: input.areaIds,
        linkedAt: new Date().toISOString(),
        by: input.by,
        version: (prior?.version ?? 0) + 1,
      };
      this.memory.state.productWork.set(row.workItemId, row);
      return row;
    });
  }
  editRequest(input: RequestChange, edit: EditMembers) {
    const transaction: { commit?: () => void } = {};
    return this.memory.write(
      'product.request.edit',
      input,
      async () => {
        const links = [...this.memory.state.productWork.values()].filter(
          (link) =>
            link.customerId === input.customerId &&
            link.productId === input.productId &&
            link.requestId === input.requestId,
        );
        for (const link of links) {
          validateAreaLinkWrite(
            {
              ...input,
              projectId: link.projectId,
              workItemId: link.workItemId,
              baseVersion: link.version,
            },
            link,
            [...this.memory.state.areas.values()],
          );
        }
        await edit(transaction, links);
        for (const link of links) {
          this.memory.state.productWork.set(link.workItemId, {
            ...link,
            requestTitle: input.title,
            requestText: input.text,
            areaIds: input.areaIds,
            version: link.version + 1,
            by: input.by,
            linkedAt: new Date().toISOString(),
          });
        }
        return links.map((link) => link.workItemId);
      },
      () => transaction.commit?.(),
    );
  }
  async dropMissingAreas(customerId: string, workItemId: string): Promise<void> {
    const input = { customerId, workItemId, opId: randomUUID(), by: 'system:product-repair' };
    await this.memory.write('product.work.areas.repair', input, () => {
      const prior = this.memory.state.productWork.get(workItemId);
      if (prior?.customerId === customerId && prior.areaIds.length > 0)
        this.memory.state.productWork.set(workItemId, {
          ...prior,
          areaIds: [],
          version: prior.version + 1,
        });
      return null;
    });
  }
  get(customerId: string, workItemId: string): Promise<FeatureLink | null> {
    const row = this.memory.state.links.get(workItemId);
    return Promise.resolve(row?.customerId === customerId ? structuredClone(row) : null);
  }
  ofFeature(customerId: string, featureId: string): Promise<FeatureLink[]> {
    return Promise.resolve(
      structuredClone(
        [...this.memory.state.links.values()].filter(
          (row) => row.customerId === customerId && row.featureId === featureId,
        ),
      ),
    );
  }
  all(customerId: string): Promise<FeatureLink[]> {
    return Promise.resolve(
      structuredClone(
        [...this.memory.state.links.values()].filter(
          (row) => row.customerId === customerId && row.featureId !== null,
        ),
      ),
    );
  }
  set(input: FeatureLinkWrite): Promise<FeatureLink> {
    return this.memory.write('feature.link', input, () => {
      const prior = this.memory.state.links.get(input.workItemId);
      if (prior !== undefined && prior.customerId !== input.customerId)
        throw new ProductError('NOT_FOUND', 'Work item link not found');
      if (
        input.featureId !== null &&
        this.memory.state.features.get(input.featureId)?.customerId !== input.customerId
      )
        throw new ProductError('NOT_FOUND', 'Feature not found');
      if ((prior?.version ?? 0) !== input.baseVersion)
        throw new ProductError('STALE', 'Work item link changed', prior);
      const row: FeatureLink = {
        workItemId: input.workItemId,
        featureId: input.featureId,
        customerId: input.customerId,
        by: input.by,
        version: (prior?.version ?? 0) + 1,
        linkedAt: new Date().toISOString(),
      };
      this.memory.state.links.set(row.workItemId, row);
      return row;
    });
  }
  async dropMissing(customerId: string, workItemId: string): Promise<void> {
    const input = { customerId, workItemId, opId: randomUUID(), by: 'system:product-repair' };
    await this.memory.write('feature.link.repair', input, () => {
      const prior = this.memory.state.links.get(workItemId);
      if (prior?.customerId === customerId && prior.featureId !== null) {
        this.memory.state.links.set(workItemId, {
          ...prior,
          featureId: null,
          version: prior.version + 1,
        });
      }
      return null;
    });
  }
}
