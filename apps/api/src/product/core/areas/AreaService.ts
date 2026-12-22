import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { WorkItemReader } from '../../../work-tracking/core/ports/WorkItemReader.port.js';
import { areasChange } from '../activity/changed.js';
import type { ProductWrite } from '../domain/types.js';
import type { AreaCommand, IAreaStore } from '../ports/AreaStore.port.js';
import type { IFeatureLinkStore } from '../ports/FeatureLinkStore.port.js';
import type { IProductReceipts } from '../ports/ProductReceipts.port.js';
import { ProductError } from '../subjects/errors.js';
import type { SubjectService } from '../subjects/SubjectService.js';
import type {
  AreaSynchronizationCreate,
  AreaSynchronizationService,
} from './AreaSynchronizationService.js';

export class AreaService {
  constructor(
    private readonly deps: {
      store: IAreaStore;
      synchronization: AreaSynchronizationService;
      receipts: IProductReceipts;
      subjects: SubjectService;
      links: IFeatureLinkStore;
      workItems: WorkItemReader;
    },
  ) {}
  async get(customerId: string, id: string) {
    const area = await this.deps.store.get(customerId, id);
    if (area === null) throw new ProductError('NOT_FOUND', 'Area not found');
    return area;
  }
  async list(customerId: string, productId: string, viewer: Viewer) {
    await this.deps.subjects.resolve(customerId, 'product', productId, viewer);
    return this.deps.store.ofProduct(customerId, productId);
  }
  create(input: AreaSynchronizationCreate) {
    return areasChange(input.customerId, this.deps.synchronization.create(input));
  }
  rename(input: AreaCommand & { title: string }) {
    return areasChange(input.customerId, this.deps.synchronization.rename(input));
  }
  align(input: AreaCommand & Pick<AreaSynchronizationCreate, 'mapping' | 'newFunctionalArea'>) {
    return areasChange(input.customerId, this.deps.synchronization.align(input));
  }
  reparent(input: AreaCommand & { parentId: string | null }) {
    return areasChange(input.customerId, this.deps.synchronization.reparent(input));
  }
  async archive(input: AreaCommand & { archived: boolean }) {
    if ((await this.deps.receipts.get(input.customerId, input.opId)) === null)
      await this.get(input.customerId, input.id);
    return areasChange(input.customerId, this.deps.store.archive(input));
  }
  async delete(input: AreaCommand, viewer: Viewer) {
    const owner = await this.deps.store.customerOf(input.id);
    if (owner !== null && owner !== input.customerId)
      throw new ProductError('NOT_FOUND', 'Area not found');
    if ((await this.deps.receipts.get(input.customerId, input.opId)) === null) {
      const area = await this.get(input.customerId, input.id);
      if (area.productId !== null) {
        const links = await this.deps.links.ofProduct(input.customerId, area.productId, viewer);
        for (const link of links)
          if (
            link.areaIds.includes(area.id) &&
            (await this.deps.workItems.get(input.customerId, link.workItemId, viewer)) === null
          )
            await this.deps.links.dropMissingAreas(input.customerId, link.workItemId);
      }
    }
    return areasChange(input.customerId, this.deps.store.delete(input));
  }
  repositories(input: ProductWrite & { productId: string; repositoryIds: string[] }) {
    return this.deps.synchronization.selectRepositories(input);
  }
}
let implementation: AreaService | undefined;
export function registerAreaService(service: AreaService): void {
  implementation = service;
}
export function getAreaService(): AreaService {
  if (implementation === undefined) throw new Error('AreaService not wired');
  return implementation;
}
export function resetAreaService(): void {
  implementation = undefined;
}
