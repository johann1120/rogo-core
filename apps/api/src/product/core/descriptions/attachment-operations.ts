import { randomUUID } from 'node:crypto';
import { attachmentRefsIn } from '@rogo/api-schemas';
import { nextAttachmentOpAt } from '../attachment-ops/order.js';
import type { AttachmentOperation } from '../domain/types.js';
import type { DescriptionWrite } from '../ports/DescriptionStore.port.js';

// Pin retained bytes before linking the current subject. Both rows are inserted
// in the description's transaction, so a restart cannot lose this work.
export function descriptionAttachmentOperations(
  input: DescriptionWrite,
  revisionId: string,
  createdAt: string,
): AttachmentOperation[] {
  const fileIds = attachmentRefsIn(input.body);
  if (fileIds.length === 0) return [];
  return [{ kind: 'description_revision', id: revisionId }, input.subject].map((owner, index) => ({
    id: randomUUID(),
    customerId: input.customerId,
    op: 'link',
    fileIds: [...fileIds],
    fromKind: null,
    fromId: null,
    toKind: owner.kind,
    toId: owner.id,
    opId: input.opId,
    doneAt: null,
    attempts: 0,
    lastError: null,
    createdAt: index === 0 ? createdAt : nextAttachmentOpAt(createdAt, createdAt),
  }));
}
