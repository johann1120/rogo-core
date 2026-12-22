import { attachmentRefsIn } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { Attachments } from '../../../work-tracking/core/ports/Attachments.port.js';
import { productChange, productChanged } from '../activity/changed.js';
import type {
  DescriptionRestore,
  DescriptionWrite,
  IDescriptionStore,
} from '../ports/DescriptionStore.port.js';
import type { IProductReceipts } from '../ports/ProductReceipts.port.js';
import { ProductError } from '../subjects/errors.js';
import type { SubjectService } from '../subjects/SubjectService.js';

export class DescriptionService {
  constructor(
    private readonly deps: {
      store: IDescriptionStore;
      receipts: IProductReceipts;
      subjects: SubjectService;
      attachments: Attachments;
    },
  ) {}
  async write(input: DescriptionWrite, viewer: Viewer) {
    if ((await this.deps.receipts.get(input.customerId, input.opId)) !== null) {
      return productChange(input.customerId, this.deps.store.write(input));
    }
    await this.deps.subjects.resolve(
      input.customerId,
      input.subject.kind,
      input.subject.id,
      viewer,
    );
    await this.checkFiles(input.customerId, input.body);
    const result = await this.deps.store.write(input);
    await this.pin(input.customerId, input.subject);
    productChanged(input.customerId);
    return result;
  }
  async restore(input: DescriptionRestore, viewer: Viewer) {
    if ((await this.deps.receipts.get(input.customerId, input.opId)) !== null) {
      return productChange(input.customerId, this.deps.store.restore(input));
    }
    await this.deps.subjects.resolve(
      input.customerId,
      input.subject.kind,
      input.subject.id,
      viewer,
    );
    const result = await this.deps.store.restore(input);
    await this.pin(input.customerId, input.subject);
    productChanged(input.customerId);
    return result;
  }
  private async checkFiles(customerId: string, body: string) {
    for (const id of attachmentRefsIn(body)) {
      const file = await this.deps.attachments.get(id);
      if (file?.customerId !== customerId)
        throw new ProductError('NOT_FOUND', 'Attachment not found');
    }
  }
  private async pin(customerId: string, subject: DescriptionWrite['subject']) {
    const revisions = await this.deps.store.revisions(customerId, subject);
    for (const revision of revisions) {
      const ids = attachmentRefsIn(revision.body);
      if (ids.length > 0)
        await this.deps.attachments.link(
          customerId,
          { kind: 'description_revision', id: revision.id },
          ids,
        );
    }
    const current = await this.deps.store.get(customerId, subject);
    const ids = attachmentRefsIn(current?.body ?? '');
    if (ids.length > 0) await this.deps.attachments.link(customerId, subject, ids);
  }
}
let implementation: DescriptionService | undefined;
export function registerDescriptionService(service: DescriptionService): void {
  implementation = service;
}
export function getDescriptionService(): DescriptionService {
  if (!implementation) throw new Error('DescriptionService not wired');
  return implementation;
}
export function resetDescriptionService(): void {
  implementation = undefined;
}
