import { ATTACHMENT_MAX_PER_OWNER } from '@rogo/api-schemas';
import type { Logger } from 'pino';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import {
  AttachmentRefusedError,
  type Attachments,
} from '../../../work-tracking/core/ports/Attachments.port.js';
import {
  FileNamedInTextError,
  type WorkItemFiles,
} from '../../../work-tracking/core/ports/WorkItemFiles.port.js';
import { productChanged } from '../activity/changed.js';
import { applyAttachmentOperation } from '../attachment-ops/AttachmentOpsWorker.js';
import type { AttachmentOperation, ProductWrite } from '../domain/types.js';
import type {
  AttachmentEnqueue,
  AttachmentOpResult,
  IAttachmentOps,
} from '../ports/AttachmentOps.port.js';
import type { IProductReceipts } from '../ports/ProductReceipts.port.js';
import { ProductError } from '../subjects/errors.js';
import type { SubjectService } from '../subjects/SubjectService.js';
import { type FileSubject, ownerFiles } from './file-subjects.js';

export interface SubjectAttachmentWrite extends ProductWrite {
  subject: FileSubject;
  fileId: string;
}
export interface SubjectAttachmentMove extends SubjectAttachmentWrite {
  toSubject: FileSubject;
}
async function namedInText(check: () => Promise<void>): Promise<void> {
  try {
    await check();
  } catch (error) {
    if (!(error instanceof FileNamedInTextError)) throw error;
    throw new ProductError('FILE_IN_TEXT', error.message);
  }
}
export class SubjectAttachmentService {
  constructor(
    private readonly deps: {
      subjects: Pick<SubjectService, 'resolve'>;
      ops: IAttachmentOps;
      receipts: IProductReceipts;
      attachments: Attachments;
      workItems: () => WorkItemFiles;
      logger?: Pick<Logger, 'warn'>;
    },
  ) {}
  add(input: SubjectAttachmentWrite, viewer: Viewer): Promise<AttachmentOperation> {
    return this.write(input, 'link', null, input.subject, viewer);
  }
  remove(input: SubjectAttachmentWrite, viewer: Viewer): Promise<AttachmentOperation> {
    return this.write(input, 'unlink', input.subject, null, viewer);
  }
  move(input: SubjectAttachmentMove, viewer: Viewer): Promise<AttachmentOperation> {
    return this.write(input, 'relink', input.subject, input.toSubject, viewer);
  }
  private async write(
    input: SubjectAttachmentWrite,
    op: AttachmentOperation['op'],
    from: FileSubject | null,
    to: FileSubject | null,
    viewer: Viewer,
  ): Promise<AttachmentOperation> {
    const command: AttachmentEnqueue = {
      customerId: input.customerId,
      opId: input.opId,
      by: input.by,
      op,
      fileIds: [input.fileId],
      from,
      to,
    };
    const prior = await this.deps.receipts.get(input.customerId, input.opId);
    let saved: AttachmentOperation;
    if (prior === null) {
      await this.check(input, from, to, viewer);
      saved = await this.deps.ops.enqueue(command);
    } else {
      if (
        prior.payloadDigest !==
        sha256(canonicalJson({ command: 'subject.attachment', input: command }))
      )
        throw new ProductError('OP_MISMATCH', 'Operation id was used with another payload');
      saved = prior.answer as AttachmentOperation;
    }
    await this.drain(input.customerId, saved.id);
    productChanged(input.customerId);
    return saved;
  }
  private async check(
    input: SubjectAttachmentWrite,
    from: FileSubject | null,
    to: FileSubject | null,
    viewer: Viewer,
  ): Promise<void> {
    const { attachments } = this.deps;
    await this.requireSubject(input.customerId, input.subject, viewer);
    if (to !== null) await this.requireSubject(input.customerId, to, viewer);
    const file = await attachments.get(input.fileId);
    if (file?.customerId !== input.customerId)
      throw new ProductError('NOT_FOUND', 'Attachment not found');
    if (from !== null) {
      const source = await attachments.ofOwner(from);
      if (!source.some((row) => row.id === input.fileId))
        throw new ProductError('NOT_FOUND', 'Attachment is not on this subject');
      if (from.kind === 'work_item')
        await namedInText(() =>
          this.deps.workItems().refuseNamed(input.customerId, from.id, [input.fileId]),
        );
    }
    if (to !== null) {
      const held = await attachments.ofOwner(to);
      if (!held.some((row) => row.id === input.fileId) && held.length >= ATTACHMENT_MAX_PER_OWNER)
        throw new ProductError('TOO_MANY', 'The destination has too many attachments');
    }
  }
  private async requireSubject(
    customerId: string,
    subject: FileSubject,
    viewer: Viewer,
  ): Promise<void> {
    if (subject.kind !== 'work_item') {
      await this.deps.subjects.resolve(customerId, subject.kind, subject.id, viewer);
      return;
    }
    if (!(await this.deps.workItems().present(customerId, subject.id, viewer)))
      throw new ProductError('NOT_FOUND', 'Work item not found');
  }
  private async drain(customerId: string, id: string): Promise<void> {
    // Drain this customer's older commands first; a receipt survives failed external steps.
    for (;;) {
      if (await this.finished(customerId, id)) return;
      const [first] = await this.deps.ops.pending(1, customerId);
      if (first === undefined) return;
      const result = await this.deps.ops.process(first.id, 5, (row) =>
        applyAttachmentOperation(ownerFiles(this.deps.attachments, this.deps.workItems), row),
      );
      if (result === null)
        throw new Error(
          'The attachment operation is being processed; retry with the same operation id',
        );
      if (result.status === 'failed' || result.status === 'gave_up') this.failed(result);
      if (first.id === id) return;
    }
  }
  private async finished(customerId: string, id: string): Promise<boolean> {
    const current = await this.deps.ops.get(customerId, id);
    if (current === null) return true;
    if (current.doneAt === null) return false;
    if (current.attempts >= 5) throw new Error(current.lastError ?? 'Attachment operation gave up');
    return true;
  }
  private failed(result: AttachmentOpResult): never {
    this.deps.logger?.warn(
      {
        err: result.error,
        operationId: result.operation.id,
        customerId: result.operation.customerId,
        attempts: result.operation.attempts,
      },
      result.status === 'gave_up'
        ? 'product.attachment_op.gave_up'
        : 'product.attachment_op.failed',
    );
    if (result.error instanceof FileNamedInTextError)
      throw new ProductError('FILE_IN_TEXT', result.error.message);
    if (result.error instanceof AttachmentRefusedError)
      throw new ProductError(
        result.error.refusal === 'TOO_MANY' ? 'TOO_MANY' : 'NOT_FOUND',
        result.error.message,
      );
    throw result.error instanceof Error
      ? result.error
      : new Error('Attachment operation failed', { cause: result.error });
  }
}
let implementation: SubjectAttachmentService | undefined;
export function registerSubjectAttachmentService(service: SubjectAttachmentService): void {
  implementation = service;
}
export function getSubjectAttachmentService(): SubjectAttachmentService {
  if (implementation === undefined) throw new Error('SubjectAttachmentService not wired');
  return implementation;
}
export function resetSubjectAttachmentService(): void {
  implementation = undefined;
}
