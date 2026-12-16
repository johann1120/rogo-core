import { randomUUID } from 'node:crypto';
import type { ProductSubjectRef } from '@rogo/api-schemas';
import { nextAttachmentOpAt } from '../../attachment-ops/order.js';
import { descriptionAttachmentOperations } from '../../descriptions/attachment-operations.js';
import { descriptionDigest, nextRevision, restoredBody } from '../../descriptions/revisions.js';
import { type Description, type DescriptionRevision, subjectKey } from '../../domain/types.js';
import { ProductError } from '../../subjects/errors.js';
import type {
  DescriptionRestore,
  DescriptionWrite,
  IDescriptionStore,
} from '../DescriptionStore.port.js';
import { ProductMemory } from './ProductMemory.js';

export class InMemoryDescriptionStore implements IDescriptionStore {
  constructor(readonly memory = new ProductMemory()) {}
  async revisionOwner(id: string) {
    const row = [...this.memory.state.revisions.values()].find((entry) => entry.id === id);
    return row ? { customerId: row.customerId, subject: { ...row.subject } } : null;
  }
  get(customerId: string, subject: ProductSubjectRef): Promise<Description | null> {
    const found = this.memory.state.descriptions.get(subjectKey(subject));
    return Promise.resolve(found?.customerId === customerId ? structuredClone(found) : null);
  }
  revisions(customerId: string, subject: ProductSubjectRef): Promise<DescriptionRevision[]> {
    return Promise.resolve(
      structuredClone(
        [...this.memory.state.revisions.values()]
          .filter(
            (r) => r.customerId === customerId && subjectKey(r.subject) === subjectKey(subject),
          )
          .toSorted((a, b) => a.revision - b.revision),
      ),
    );
  }
  write(input: DescriptionWrite): Promise<Description> {
    return this.memory.write('description.write', input, () => this.save(input));
  }
  restore(input: DescriptionRestore): Promise<Description> {
    return this.memory.write('description.restore', input, async () => {
      const body = restoredBody(
        await this.revisions(input.customerId, input.subject),
        input.revision,
      );
      return this.save({ ...input, body, source: 'person', sourceNoteIds: [] }, true);
    });
  }
  private save(input: DescriptionWrite, restore = false): Description {
    const key = subjectKey(input.subject);
    const current = this.memory.state.descriptions.get(key) ?? null;
    if (current !== null && current.customerId !== input.customerId)
      throw new ProductError('NOT_FOUND', 'Subject not found');
    if ((current?.revision ?? 0) !== input.baseRevision)
      throw new ProductError('STALE', 'Description changed', { current: structuredClone(current) });
    const revision = nextRevision(current, input.body, restore);
    if (current !== null && revision === current.revision) return current;
    const answer: Description = {
      customerId: input.customerId,
      subject: structuredClone(input.subject),
      body: input.body,
      revision,
      updatedAt: new Date().toISOString(),
    };
    this.memory.state.descriptions.set(key, answer);
    const revisionId = randomUUID();
    this.memory.state.revisions.set(`${key}:${String(revision)}`, {
      ...answer,
      id: revisionId,
      digest: descriptionDigest(input.body),
      by: input.by,
      source: input.source,
      sourceNoteIds: [...input.sourceNoteIds],
      opId: input.opId,
    });
    const latest =
      [...this.memory.state.attachmentOps.values()]
        .filter((row) => row.customerId === input.customerId)
        .map((row) => row.createdAt)
        .toSorted((a, b) => b.localeCompare(a))[0] ?? null;
    for (const operation of descriptionAttachmentOperations(
      input,
      revisionId,
      nextAttachmentOpAt(latest, answer.updatedAt),
    )) {
      this.memory.state.attachmentOps.set(operation.id, operation);
    }
    return answer;
  }
}
