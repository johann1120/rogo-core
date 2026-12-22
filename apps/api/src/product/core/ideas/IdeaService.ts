import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { areasChange, ideaChange, ideaChanged, productChange } from '../activity/changed.js';
import type {
  AreaSynchronizationCreate,
  AreaSynchronizationService,
} from '../areas/AreaSynchronizationService.js';
import type {
  IdeaCommand,
  IdeaCreate,
  IdeaFilter,
  IdeaUpdate,
  IIdeaStore,
} from '../ports/IdeaStore.port.js';
import type { IProductReceipts } from '../ports/ProductReceipts.port.js';
import { ProductError } from '../subjects/errors.js';
import type { SubjectService } from '../subjects/SubjectService.js';
import { productIdFromReceipt, requireVersion } from '../subjects/write-rules.js';

export type IdeaCreateInput = Omit<IdeaCreate, 'productId'>;
export type IdeaUpdateInput = Omit<IdeaUpdate, 'productId'>;
export class IdeaService {
  constructor(
    private readonly deps: {
      store: IIdeaStore;
      subjects: SubjectService;
      receipts: IProductReceipts;
      synchronization: AreaSynchronizationService;
    },
  ) {}
  async get(customerId: string, id: string) {
    const idea = await this.deps.store.get(customerId, id);
    if (idea === null) throw new ProductError('NOT_FOUND', 'Idea not found');
    return idea;
  }
  async list(customerId: string, viewer: Viewer, filter: IdeaFilter = {}) {
    return this.deps.store.list(customerId, viewer, filter);
  }
  async create(input: IdeaCreateInput, viewer: Viewer) {
    const receipt = await this.deps.receipts.get(input.customerId, input.opId);
    if (receipt !== null) {
      return ideaChange(
        'request.created',
        this.deps.store.create({
          ...input,
          productId: productIdFromReceipt(receipt, 'idea.create'),
        }),
      );
    }
    const project = await this.deps.subjects.resolve(
      input.customerId,
      'project',
      input.projectId,
      viewer,
    );
    return ideaChange(
      'request.created',
      this.deps.store.create({ ...input, productId: project.productId }),
    );
  }
  async update(input: IdeaUpdateInput, viewer: Viewer) {
    const receipt = await this.deps.receipts.get(input.customerId, input.opId);
    if (receipt !== null) {
      const productId = productIdFromReceipt(receipt, 'idea.update');
      return ideaChange(
        'request.changed',
        this.deps.store.update({
          ...input,
          ...(input.projectId === undefined ? {} : { productId }),
        }),
      );
    }
    const current = await this.get(input.customerId, input.id);
    requireVersion(current, input.baseVersion);
    const project =
      input.projectId === undefined
        ? null
        : await this.deps.subjects.resolve(input.customerId, 'project', input.projectId, viewer);
    return ideaChange(
      'request.changed',
      this.deps.store.update({
        ...input,
        ...(project === null ? {} : { productId: project.productId }),
      }),
    );
  }
  async delete(input: IdeaCommand, viewer: Viewer) {
    if ((await this.deps.receipts.get(input.customerId, input.opId)) === null)
      await this.deps.subjects.resolve(input.customerId, 'idea', input.id, viewer);
    const idea = await this.deps.store.get(input.customerId, input.id);
    const deleted = await productChange(input.customerId, this.deps.store.deleteIdea(input));
    if (idea !== null) ideaChanged(idea, 'request.changed');
    return deleted;
  }
  async convert(
    input: IdeaCommand &
      Pick<AreaSynchronizationCreate, 'parentId' | 'mapping' | 'newFunctionalArea'>,
  ) {
    const reservation = {
      customerId: input.customerId,
      opId: `${input.opId}:source`,
      by: input.by,
      context: input,
    };
    const receipt = await this.deps.receipts.get(input.customerId, reservation.opId);
    const idea = receipt === null ? await this.get(input.customerId, input.id) : null;
    if (idea !== null) {
      if (idea.convertedToAreaId !== null || idea.convertedToFeatureId !== null)
        throw new ProductError('ALREADY_CONVERTED', 'Idea already converted');
      requireVersion(idea, input.baseVersion);
    }
    const source = (await this.deps.receipts.remember(reservation, idea)) as {
      productId: string;
      title: string;
    };
    const area = await areasChange(
      input.customerId,
      this.deps.synchronization.create({
        customerId: input.customerId,
        productId: source.productId,
        title: source.title,
        opId: input.opId,
        by: input.by,
        parentId: input.parentId ?? null,
        ...(input.mapping === undefined ? {} : { mapping: input.mapping }),
        ...(input.newFunctionalArea === undefined
          ? {}
          : { newFunctionalArea: input.newFunctionalArea }),
        sourceIdea: { id: input.id, baseVersion: input.baseVersion },
      }),
    );
    if (idea !== null) ideaChanged(idea, 'request.changed');
    return area;
  }
}
let implementation: IdeaService | undefined;
export function registerIdeaService(service: IdeaService): void {
  implementation = service;
}
export function getIdeaService(): IdeaService {
  if (implementation === undefined) throw new Error('IdeaService not wired');
  return implementation;
}
export function resetIdeaService(): void {
  implementation = undefined;
}
