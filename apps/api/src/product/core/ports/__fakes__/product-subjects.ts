import { randomUUID } from 'node:crypto';
import type { ProductSubjectRef } from '@rogo/api-schemas';
import { nextAttachmentOpAt } from '../../attachment-ops/order.js';
import type { ProductWrite } from '../../domain/types.js';
import { subjectKey } from '../../domain/types.js';
import type { ProductMemory } from './ProductMemory.js';

export function queueFiles(
  memory: ProductMemory,
  input: ProductWrite,
  from: { kind: string; id: string },
  to?: { kind: string; id: string },
): void {
  const id = randomUUID();
  const latest =
    [...memory.state.attachmentOps.values()]
      .filter((row) => row.customerId === input.customerId)
      .map((row) => row.createdAt)
      .toSorted((a, b) => b.localeCompare(a))[0] ?? null;
  memory.state.attachmentOps.set(id, {
    id,
    customerId: input.customerId,
    op: to === undefined ? 'unlink' : 'relink',
    fileIds: [],
    fromKind: from.kind,
    fromId: from.id,
    toKind: to?.kind ?? null,
    toId: to?.id ?? null,
    opId: input.opId,
    doneAt: null,
    attempts: 0,
    lastError: null,
    createdAt: nextAttachmentOpAt(latest, new Date().toISOString()),
  });
}
export function removeContent(
  memory: ProductMemory,
  input: ProductWrite,
  subject: ProductSubjectRef,
): void {
  const key = subjectKey(subject);
  memory.state.descriptions.delete(key);
  for (const [id, row] of memory.state.revisions) {
    if (row.customerId === input.customerId && subjectKey(row.subject) === key) {
      queueFiles(memory, input, { kind: 'description_revision', id: row.id });
      memory.state.revisions.delete(id);
    }
  }
  for (const [id, row] of memory.state.notes) {
    if (row.customerId === input.customerId && subjectKey(row.subject) === key)
      memory.state.notes.delete(id);
  }
  queueFiles(memory, input, subject);
}
export function moveContent(
  memory: ProductMemory,
  customerId: string,
  from: ProductSubjectRef,
  to: ProductSubjectRef,
): void {
  const key = subjectKey(from);
  const description = memory.state.descriptions.get(key);
  if (description?.customerId === customerId) {
    memory.state.descriptions.delete(key);
    memory.state.descriptions.set(subjectKey(to), { ...description, subject: to });
  }
  for (const [id, row] of memory.state.revisions) {
    if (row.customerId === customerId && subjectKey(row.subject) === key) {
      memory.state.revisions.delete(id);
      memory.state.revisions.set(`${subjectKey(to)}:${String(row.revision)}`, {
        ...row,
        subject: to,
      });
    }
  }
  for (const [id, row] of memory.state.notes) {
    if (row.customerId === customerId && subjectKey(row.subject) === key)
      memory.state.notes.set(id, { ...row, subject: to });
  }
}
