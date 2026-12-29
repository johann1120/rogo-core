import { attachmentRefsIn, type WorkItemInput, workItemInputSchema } from '@rogo/api-schemas';
import type { Logger } from 'pino';
import {
  IntakeActionError,
  type IntakeActions,
} from '../../../change-requests/core/ports/IntakeActions.port.js';
import type { IOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { PersonActor } from '../../../shared/core/domain/actor.js';
import type {
  AttachmentOwner,
  Attachments,
  LinkedAttachmentFile,
} from '../../../work-tracking/core/ports/Attachments.port.js';
import type {
  CancelTarget,
  RequestCancellation,
} from '../../../work-tracking/core/ports/RequestCancellation.port.js';
import {
  type WorkItemCreator,
  WorkItemProblemsError,
} from '../../../work-tracking/core/ports/WorkItemCreator.port.js';
import {
  type WorkItemChanges,
  WorkItemEditRefusedError,
  type WorkItemEdits,
} from '../../../work-tracking/core/ports/WorkItemEdits.port.js';
import type { WorkItemOrders } from '../../../work-tracking/core/ports/WorkItemOrders.port.js';
import type { WorkItemReader } from '../../../work-tracking/core/ports/WorkItemReader.port.js';
import { productChange } from '../activity/changed.js';
import type { ProductWorkLink } from '../domain/types.js';
import type { IAreaStore } from '../ports/AreaStore.port.js';
import type { IFeatureLinkStore, ProductAreaLinkWrite } from '../ports/FeatureLinkStore.port.js';
import type { IProductReceipts } from '../ports/ProductReceipts.port.js';
import { ProductRequests, type RequestPart } from '../requests/ProductRequests.js';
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
export interface ProductWorkUpdate {
  customerId: string;
  productId: string;
  projectId: string;
  workItemId: string;
  areaIds: string[];
  opId: string;
  by: PersonActor;
  changes: WorkItemChanges;
  request: { title: string; text: string };
}
export interface ProductWorkServiceDeps {
  edits: () => WorkItemEdits;
  cancellation: RequestCancellation;
  orders: () => WorkItemOrders;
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
  linkBeforeSignal?: boolean;
  reserve(): Promise<void>;
  link(workItemId: string): Promise<unknown>;
}
const normalizedIds = (ids: readonly string[]): string[] =>
  [...new Set(ids)].toSorted((a, b) => a.localeCompare(b));

const ENDED_INTAKES: ReadonlySet<string> = new Set(['cancelled', 'closed', 'approved', 'failed']);
export class ProductWorkService {
  constructor(private readonly deps: ProductWorkServiceDeps) {}

  async move(input: ProductAreaLinkWrite, viewer: Viewer) {
    await this.requireScope(input.customerId, input.productId, viewer, input.projectId);
    if ((await this.deps.receipts.get(input.customerId, input.opId)) === null) {
      const item = await this.deps.reader.detail(input.customerId, input.workItemId, viewer);
      if (item === null) throw new ProductError('NOT_FOUND', 'Work item not found');
      await this.requireScope(input.customerId, input.productId, viewer, input.projectId);
      if (!item.projectIds.includes(input.projectId))
        throw new ProductError('NOT_FOUND', 'Work item is outside this execution context');
    }
    return productChange(input.customerId, this.deps.links.replaceAreas(input));
  }
  private async requireScope(
    customerId: string,
    productId: string,
    viewer: Viewer,
    projectId?: string,
  ) {
    const products = await this.deps.org.products(customerId, viewer.restrictedTo());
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
    viewer: Viewer,
  ): Promise<LinkedAttachmentFile[]> {
    await this.requireScope(customerId, productId, viewer);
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
  private async validateCreate(input: ProductWorkCreate, viewer: Viewer) {
    this.validateDraft(input);
    await this.requireScope(input.customerId, input.productId, viewer, input.projectId);
    if (input.draft.projectIds.length !== 1 || input.draft.projectIds[0] !== input.projectId)
      throw new WorkItemProblemsError([
        { field: 'projectIds', message: 'Use the selected execution project.' },
      ]);
    const files = await this.attachmentChoices(
      input.customerId,
      input.productId,
      input.areaIds,
      viewer,
    );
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
  private async reserve(input: ProductWorkCreate, viewer: Viewer) {
    const reservation = {
      customerId: input.customerId,
      opId: `${input.opId}:product-create`,
      by: input.by.sub,
      context: input,
    };
    if ((await this.deps.receipts.get(input.customerId, reservation.opId)) === null)
      await this.validateCreate(input, viewer);
    // Always replay this receipt to refuse a changed command before resuming partial effects.
    await this.deps.receipts.remember(reservation, true);
  }
  async createAndLink(command: ProductWorkCreate, viewer: Viewer) {
    await this.requireScope(command.customerId, command.productId, viewer, command.projectId);
    const input = {
      ...command,
      areaIds: normalizedIds(command.areaIds),
      keepAttachmentIds: normalizedIds(command.keepAttachmentIds),
      draft:
        command.draft.projectIds.length === 0
          ? { ...command.draft, projectIds: [command.projectId] }
          : command.draft,
    };
    return this.linkMember(input, () => this.reserve(input, viewer), viewer);
  }
  async updateAndLink(input: ProductWorkUpdate, viewer: Viewer) {
    const { customerId, productId, projectId, workItemId, opId } = input;
    await this.requireScope(customerId, productId, viewer, projectId);
    const item = await this.deps.reader.detail(customerId, workItemId, viewer);
    if (item === null) throw new ProductError('NOT_FOUND', 'Work item not found');
    if ((await this.deps.receipts.get(customerId, opId)) !== null) return item;
    const link = await this.deps.links.getAreas(customerId, workItemId);
    if (
      !item.projectIds.includes(projectId) ||
      (link !== null && (link.productId !== productId || link.projectId !== projectId))
    )
      throw new ProductError('NOT_FOUND', 'Work item is outside this execution context');
    await this.edited(input, item.updatedAt, viewer);
    const request = await this.ownRequest(link, input, viewer);
    await productChange(
      customerId,
      this.deps.links.replaceAreas({
        customerId,
        productId,
        projectId,
        workItemId,
        areaIds: input.areaIds,
        opId,
        by: input.by.sub,
        baseVersion: link?.version ?? 0,
        ...(request && { request }),
      }),
    );
    return item;
  }
  private async ownRequest(link: ProductWorkLink | null, input: ProductWorkUpdate, viewer: Viewer) {
    if (link?.requestTitle == null) return null;
    const requests = await new ProductRequests(this.deps.links).membership(
      input.customerId,
      input.productId,
      viewer,
    );
    return requests.members(link.workItemId).length === 1
      ? { id: link.requestId, ...input.request }
      : null;
  }
  private async edited(input: ProductWorkUpdate, updatedAt: string, viewer: Viewer) {
    try {
      await this.deps
        .edits()
        .edit(input.customerId, input.workItemId, input.changes, updatedAt, viewer);
    } catch (error) {
      if (!(error instanceof WorkItemEditRefusedError)) throw error;
      throw new ProductError(
        error.refusal === 'DELIVERY_STARTED' ? 'PLAN_CHANGED' : error.refusal,
        error.message,
      );
    }
  }
  private linkMember(
    input: ProductWorkCreate,
    reserve: () => Promise<void>,
    viewer: Viewer,
    request?: ProductAreaLinkWrite['request'],
  ) {
    return this.performCreate(
      input,
      {
        reserve,
        linkBeforeSignal: Boolean(request?.id),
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
            ...(request && { request: { ...request, id: request.id || workItemId } }),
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
      },
      viewer,
    );
  }
  private async createParts(input: ProductWorkCreate, parts: RequestPart[], viewer: Viewer) {
    ProductRequests.validate(parts);
    if (input.projectId !== parts[0]?.projectId)
      throw new ProductError('SYNC_CONFLICT', 'The first part must own the request');
    const commands = parts.map((part) => ({
      ...input,
      opId: `${input.opId}:part:${part.projectId}`,
      projectId: part.projectId,
      areaIds: normalizedIds(input.areaIds),
      keepAttachmentIds: normalizedIds(input.keepAttachmentIds),
      draft: workItemInputSchema.parse({
        ...input.draft,
        projectIds: [part.projectId],
        title: part.title,
        description: [input.draft.description, part.text].filter(Boolean).join('\n\n'),
        functionalAreas: part.functionalAreas,
      }),
    }));
    const reservation = {
      customerId: input.customerId,
      opId: `${input.opId}:product-create`,
      by: input.by.sub,
      context: input,
    };
    if (!(await this.deps.receipts.get(input.customerId, reservation.opId))) {
      for (const command of commands) await this.validateCreate(command, viewer);
    }
    for (const command of commands)
      await this.requireScope(command.customerId, command.productId, viewer, command.projectId);
    await this.deps.receipts.remember(reservation, input);
    const members = new Map<string, Awaited<ReturnType<ProductWorkService['createAndLink']>>>();
    let first: Awaited<ReturnType<ProductWorkService['createAndLink']>> | undefined;
    for (const command of commands) {
      const item = await this.linkMember(command, () => Promise.resolve(), viewer, {
        id: first?.id ?? '',
        title: input.draft.title,
        text: input.draft.description,
      });
      first ??= item;
      members.set(command.projectId, item);
    }
    if (!first) throw new ProductError('NOT_FOUND', 'No request parts');
    for (const part of parts) {
      const later = members.get(part.projectId);
      for (const id of new Set(part.after)) {
        const earlier = members.get(id);
        if (!later || !earlier) throw new ProductError('NOT_FOUND', 'Part not found');
        await this.deps
          .orders()
          .put(input.customerId, later.id, earlier.id, null, input.by, viewer);
      }
    }
    for (const item of members.values()) await this.startCreated(input, item);
    return first;
  }
  async create(input: ProductWorkCreate & { parts?: RequestPart[] | undefined }, viewer: Viewer) {
    if (input.parts) return this.createParts(input, input.parts, viewer);
    const item = await this.createAndLink(input, viewer);
    return this.startCreated(input, item);
  }
  async inverse(
    input: ProductWorkCreate & { parts?: RequestPart[] | undefined },
    id: string,
    viewer: Viewer,
  ) {
    const { customerId, productId, by } = input;
    const membership = await new ProductRequests(this.deps.links).membership(
      customerId,
      productId,
      viewer,
    );
    const links = membership.members(id);
    const targets = await Promise.all(
      links.map(async (link) => {
        const row = await this.deps.reader.detail(customerId, link.workItemId, viewer);
        if (!row) throw new ProductError('NOT_FOUND', 'Request member missing');
        return {
          id: row.id,
          updatedAt: row.updatedAt,
          projectId: link.projectId,
          version: link.version,
        };
      }),
    );
    const edges = (input.parts ?? []).flatMap((part) =>
      part.after.map((earlier) => ({
        later: targets.find((row) => row.projectId === part.projectId)?.id,
        earlier: targets.find((row) => row.projectId === earlier)?.id,
      })),
    );
    const key = {
      customerId,
      by: by.sub,
      opId: `${input.opId}:inverse`,
      context: { productId, id },
    };
    await this.deps.receipts.remember(key, { targets, edges });
    return { customerId, productId, projectId: input.projectId, source: input.opId, request: id };
  }
  async undo(
    input: {
      customerId: string;
      productId: string;
      source: string;
      request: string;
      opId: string;
      by: string;
    },
    viewer: Viewer,
  ) {
    const { customerId, productId, request: id, by } = input;
    const key = { customerId, by, opId: `${input.source}:inverse`, context: { productId, id } };
    const saved = await this.deps.receipts.get(customerId, key.opId);
    if (!saved) throw new ProductError('NOT_FOUND', 'No inverse for this request');
    const { targets, edges } = (await this.deps.receipts.remember(key, saved.answer)) as {
      targets: (CancelTarget & { projectId: string; version: number })[];
      edges: { later: string; earlier: string }[];
    };
    const operation = { customerId, by, opId: input.opId, context: input };
    if (await this.deps.receipts.get(customerId, input.opId))
      return this.deps.receipts.remember(operation, true);
    const intent = { ...operation, opId: input.opId + ':intent' };
    const resuming = !!(await this.deps.receipts.get(customerId, intent.opId));
    const membership = await new ProductRequests(this.deps.links).membership(
      customerId,
      productId,
      viewer,
    );
    const links = membership.members(id);
    if (targets.length === 0 || targets.length !== links.length)
      throw new ProductError('STALE', 'Request membership changed');
    for (const target of targets)
      if (!links.some((row) => row.workItemId === target.id && row.version === target.version))
        throw new ProductError('STALE', 'Delivery started or the request changed');
    await this.withdraw({ customerId, productId, targets, by, resuming }, viewer, () =>
      this.deps.receipts.remember(intent, true),
    );
    for (const edge of edges)
      await this.deps.orders().remove(customerId, edge.later, edge.earlier, viewer);
    return this.deps.receipts.remember(operation, true);
  }
  async withdraw(
    input: {
      customerId: string;
      productId: string;
      targets: readonly (CancelTarget & { projectId?: string })[];
      by: string;
      resuming: boolean;
      endedDelivery?: boolean;
    },
    viewer: Viewer,
    checked?: () => Promise<unknown>,
  ): Promise<void> {
    const { customerId, productId, targets, by, resuming } = input;
    for (const target of targets) {
      await this.requireScope(customerId, productId, viewer, target.projectId);
      if (
        !(await this.deps.cancellation.check(
          customerId,
          target,
          resuming,
          viewer,
          input.endedDelivery,
        ))
      )
        throw new ProductError('STALE', 'Delivery started or the request changed');
    }
    await checked?.();
    for (const target of targets) {
      const intake = await this.deps.intake().latestFor(customerId, target.id);
      if (intake && !ENDED_INTAKES.has(intake.status))
        await this.deps.intake().cancel(intake.id, customerId, by);
      await this.deps.cancellation.cancel(customerId, target, viewer);
    }
  }
  private async performCreate(input: WorkCreate, steps: CreationSteps, viewer: Viewer) {
    await steps.reserve();
    let workItemId: string | null = null;
    try {
      const linked = new Set<string>();
      const creator = this.deps.creator();
      const created = steps.linkBeforeSignal
        ? await creator.create(input.draft, input.by, input.opId, viewer, async (id) => {
            workItemId = id;
            await steps.link(id);
            linked.add(id);
          })
        : await creator.create(input.draft, input.by, input.opId, viewer);
      workItemId = created.id;
      if (!linked.has(created.id)) await steps.link(created.id);
      await this.deps.attachments.link(
        input.customerId,
        { kind: 'work_item', id: created.id },
        normalizedIds(input.keepAttachmentIds),
      );
      const item = await this.deps.reader.detail(input.customerId, created.id, viewer);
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
