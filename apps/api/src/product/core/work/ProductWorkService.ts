import { attachmentRefsIn, type WorkItemInput } from '@rogo/api-schemas';
import type { Logger } from 'pino';
import {
  IntakeActionError,
  type IntakeActions,
} from '../../../change-requests/core/ports/IntakeActions.port.js';
import type { IOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import { currentPlaces } from '../../../shared/core/domain/access-scope.js';
import type { PersonActor } from '../../../shared/core/domain/actor.js';
import type {
  AttachmentOwner,
  Attachments,
  LinkedAttachmentFile,
} from '../../../work-tracking/core/ports/Attachments.port.js';
import {
  type WorkItemCreator,
  WorkItemProblemsError,
} from '../../../work-tracking/core/ports/WorkItemCreator.port.js';
import type { WorkItemReader } from '../../../work-tracking/core/ports/WorkItemReader.port.js';
import { productChange } from '../activity/changed.js';
import type { IAreaStore } from '../ports/AreaStore.port.js';
import type { IFeatureLinkStore, ProductAreaLinkWrite } from '../ports/FeatureLinkStore.port.js';
import type { IProductReceipts } from '../ports/ProductReceipts.port.js';
import { ProductError } from '../subjects/errors.js';

interface WorkCreate {
  customerId: string;
  opId: string;
  draft: WorkItemInput;
  keepAttachmentIds: string[];
  by: PersonActor;
}
export interface ProductWorkCreate extends WorkCreate {
  productId: string;
  projectId: string;
  areaIds: string[];
}
export interface ProductWorkServiceDeps {
  org: IOrgDirectory;
  areas: IAreaStore;
  links: IFeatureLinkStore;
  receipts: IProductReceipts;
  creator: () => WorkItemCreator;
  reader: WorkItemReader;
  attachments: Attachments;
  intake: () => IntakeActions;
  logger: Pick<Logger, 'warn'>;
}
interface CreationSteps {
  reserve(): Promise<void>;
  link(workItemId: string): Promise<unknown>;
}
const normalizedIds = (ids: readonly string[]): string[] =>
  [...new Set(ids)].toSorted((a, b) => a.localeCompare(b));

export class ProductWorkService {
  constructor(private readonly deps: ProductWorkServiceDeps) {}

  async move(input: ProductAreaLinkWrite) {
    await this.requireScope(input.customerId, input.productId, input.projectId);
    if ((await this.deps.receipts.get(input.customerId, input.opId)) === null) {
      const item = await this.deps.reader.detail(input.customerId, input.workItemId);
      if (item === null) throw new ProductError('NOT_FOUND', 'Work item not found');
      await this.requireScope(input.customerId, input.productId, input.projectId);
      if (!item.projectIds.includes(input.projectId))
        throw new ProductError('NOT_FOUND', 'Work item is outside this execution context');
    }
    return productChange(input.customerId, this.deps.links.replaceAreas(input));
  }
  private async requireScope(customerId: string, productId: string, projectId?: string) {
    const products = await this.deps.org.products(customerId, currentPlaces());
    const product = products.find((row) => row.id === productId);
    if (
      product === undefined ||
      (projectId !== undefined && !product.projects.some((row) => row.id === projectId))
    )
      throw new ProductError('NOT_FOUND', 'Product or execution project not found');
    return product;
  }
  async attachmentChoices(
    customerId: string,
    productId: string,
    areaIds: readonly string[],
  ): Promise<LinkedAttachmentFile[]> {
    await this.requireScope(customerId, productId);
    const owners: AttachmentOwner[] = [{ kind: 'product', id: productId }];
    for (const id of normalizedIds(areaIds)) {
      const area = await this.deps.areas.get(customerId, id);
      if (area?.productId !== productId)
        throw new ProductError('NOT_FOUND', 'Area not found in this product');
      owners.push({ kind: 'area', id });
      if (area.convertedFromIdeaId !== null)
        owners.push({ kind: 'idea', id: area.convertedFromIdeaId });
    }
    const files = await Promise.all(owners.map((owner) => this.deps.attachments.ofOwner(owner)));
    return [
      ...new Map(
        files
          .flat()
          .filter((file) => file.customerId === customerId)
          .map((file) => [file.id, file]),
      ).values(),
    ];
  }
  private validateDraft(input: WorkCreate) {
    if (input.draft.kind === 'initiative')
      throw new WorkItemProblemsError([
        { field: 'kind', message: 'Create a request, bug, epic, or tech debt from a product.' },
      ]);
    if (input.draft.customerId !== input.customerId)
      throw new ProductError('NOT_FOUND', 'Work item belongs to another customer');
  }
  private checkFiles(input: WorkCreate, files: readonly LinkedAttachmentFile[]) {
    const available = new Set(
      files.filter((file) => file.customerId === input.customerId).map((file) => file.id),
    );
    if (input.keepAttachmentIds.some((id) => !available.has(id)))
      throw new ProductError('NOT_FOUND', 'An attachment is outside the selected product or areas');
  }
  private async validateCreate(input: ProductWorkCreate) {
    this.validateDraft(input);
    await this.requireScope(input.customerId, input.productId, input.projectId);
    if (input.draft.projectIds.length !== 1 || input.draft.projectIds[0] !== input.projectId)
      throw new WorkItemProblemsError([
        { field: 'projectIds', message: 'Use the selected execution project.' },
      ]);
    const files = await this.attachmentChoices(input.customerId, input.productId, input.areaIds);
    const uploaded = await this.draftUploads(input);
    this.checkFiles(input, [...files, ...uploaded]);
    const selected = new Set(input.keepAttachmentIds);
    const draftFiles = [
      ...(input.draft.attachmentIds ?? []),
      ...Object.values(input.draft).flatMap((value) =>
        typeof value === 'string' ? attachmentRefsIn(value) : [],
      ),
    ];
    if (draftFiles.some((id) => !selected.has(id)))
      throw new WorkItemProblemsError([
        { field: 'attachmentIds', message: 'Confirm every attachment selected for this work.' },
      ]);
  }
  private async draftUploads(input: ProductWorkCreate): Promise<LinkedAttachmentFile[]> {
    const files: LinkedAttachmentFile[] = [];
    for (const id of input.draft.attachmentIds ?? []) {
      const file = await this.deps.attachments.get(id);
      if (file?.customerId !== input.customerId || file.createdBy !== input.by.sub) continue;
      const owners = await this.deps.attachments.ownersOf(id);
      // An explicit new upload may already be on this operation's work item after a lost reply.
      // The reservation skips this validation on recovery; an unrelated owner's file is refused.
      if (owners.length === 0) files.push({ ...file, linkedAt: file.createdAt });
    }
    return files;
  }
  private async reserve(input: ProductWorkCreate) {
    const reservation = {
      customerId: input.customerId,
      opId: `${input.opId}:product-create`,
      by: input.by.sub,
      context: input,
    };
    if ((await this.deps.receipts.get(input.customerId, reservation.opId)) === null)
      await this.validateCreate(input);
    // Always replay this receipt to refuse a changed command before resuming partial effects.
    await this.deps.receipts.remember(reservation, true);
  }
  async createAndLink(command: ProductWorkCreate) {
    await this.requireScope(command.customerId, command.productId, command.projectId);
    const input = {
      ...command,
      areaIds: normalizedIds(command.areaIds),
      keepAttachmentIds: normalizedIds(command.keepAttachmentIds),
    };
    return this.performCreate(input, {
      reserve: () => this.reserve(input),
      link: async (workItemId) => {
        const context = {
          customerId: input.customerId,
          productId: input.productId,
          projectId: input.projectId,
          workItemId,
          by: input.by.sub,
        };
        // Keep the product association visible if classification or later file/intake steps fail.
        await this.deps.links.replaceAreas({
          ...context,
          opId: `${input.opId}:product-context`,
          areaIds: [],
          baseVersion: 0,
        });
        return this.deps.links.replaceAreas({
          ...context,
          opId: input.opId,
          areaIds: input.areaIds,
          baseVersion: 1,
          context: { draft: input.draft, keepAttachmentIds: input.keepAttachmentIds },
        });
      },
    });
  }
  async create(input: ProductWorkCreate) {
    const item = await this.createAndLink(input);
    return this.startCreated(input, item);
  }
  private async performCreate(input: WorkCreate, steps: CreationSteps) {
    await steps.reserve();
    let workItemId: string | null = null;
    try {
      const created = await this.deps.creator().create(input.draft, input.by, input.opId);
      workItemId = created.id;
      await steps.link(created.id);
      await this.deps.attachments.link(
        input.customerId,
        { kind: 'work_item', id: created.id },
        normalizedIds(input.keepAttachmentIds),
      );
      const item = await this.deps.reader.detail(input.customerId, created.id);
      if (item === null) throw new ProductError('NOT_FOUND', 'Created work item was removed');
      return item;
    } catch (error) {
      this.linkFailed(error, input, workItemId);
      throw error;
    }
  }
  private async startCreated(
    input: WorkCreate,
    item: NonNullable<Awaited<ReturnType<WorkItemReader['detail']>>>,
  ) {
    try {
      await this.ensureIntake(input, item.id);
    } catch (error) {
      this.linkFailed(error, input, item.id);
      throw error;
    }
    return productChange(input.customerId, Promise.resolve(item));
  }
  private async ensureIntake(input: WorkCreate, id: string) {
    if ((await this.deps.intake().latestFor(input.customerId, id)) !== null) return;
    try {
      await this.deps.intake().start(input.customerId, id, input.by.sub);
    } catch (error) {
      if (
        !(
          error instanceof IntakeActionError &&
          error.code === 'INTAKE_OPEN' &&
          (await this.deps.intake().latestFor(input.customerId, id)) !== null
        )
      )
        throw error;
    }
  }
  private linkFailed(error: unknown, input: WorkCreate, workItemId: string | null) {
    this.deps.logger.warn(
      { err: error, customerId: input.customerId, workItemId, opId: input.opId },
      'product.link.failed',
    );
  }
}
let implementation: ProductWorkService | undefined;
export function registerProductWorkService(service: ProductWorkService) {
  implementation = service;
}
export function getProductWorkService(): ProductWorkService {
  if (implementation === undefined) throw new Error('ProductWorkService not wired');
  return implementation;
}
export function resetProductWorkService() {
  implementation = undefined;
}
