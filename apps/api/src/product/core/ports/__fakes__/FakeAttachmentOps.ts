import { randomUUID } from 'node:crypto';
import { nextAttachmentOpAt } from '../../attachment-ops/order.js';
import type { AttachmentOperation } from '../../domain/types.js';
import type {
  AttachmentEnqueue,
  AttachmentOpCursor,
  AttachmentOpResult,
  IAttachmentOps,
} from '../AttachmentOps.port.js';
import { ProductMemory } from './ProductMemory.js';

export class FakeAttachmentOps implements IAttachmentOps {
  constructor(readonly memory = new ProductMemory()) {}
  enqueue(input: AttachmentEnqueue): Promise<AttachmentOperation> {
    return this.memory.write('subject.attachment', input, () => {
      const latest =
        [...this.memory.state.attachmentOps.values()]
          .filter((row) => row.customerId === input.customerId)
          .map((row) => row.createdAt)
          .toSorted((a, b) => b.localeCompare(a))[0] ?? null;
      const row: AttachmentOperation = {
        id: randomUUID(),
        customerId: input.customerId,
        op: input.op,
        fileIds: [...input.fileIds],
        fromKind: input.from?.kind ?? null,
        fromId: input.from?.id ?? null,
        toKind: input.to?.kind ?? null,
        toId: input.to?.id ?? null,
        opId: input.opId,
        doneAt: null,
        attempts: 0,
        lastError: null,
        createdAt: nextAttachmentOpAt(latest, new Date().toISOString()),
      };
      this.memory.state.attachmentOps.set(row.id, row);
      return row;
    });
  }
  get(customerId: string, id: string): Promise<AttachmentOperation | null> {
    const row = this.memory.state.attachmentOps.get(id);
    return Promise.resolve(row?.customerId === customerId ? structuredClone(row) : null);
  }
  pending(limit: number, customerId?: string, after?: AttachmentOpCursor) {
    const anchor = after === undefined ? undefined : this.memory.state.attachmentOps.get(after.id);
    if (after !== undefined && anchor === undefined) return Promise.resolve([]);
    return Promise.resolve(
      structuredClone(
        [...this.memory.state.attachmentOps.values()]
          .filter(
            (row) =>
              (customerId === undefined || row.customerId === customerId) &&
              row.doneAt === null &&
              (after === undefined ||
                (anchor !== undefined &&
                  (row.createdAt > anchor.createdAt ||
                    (row.createdAt === anchor.createdAt && row.id > anchor.id)))),
          )
          .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
          .slice(0, limit),
      ),
    );
  }
  process(
    id: string,
    maxAttempts: number,
    apply: (operation: AttachmentOperation) => Promise<void>,
  ): Promise<AttachmentOpResult | null> {
    return this.memory.exclusive(async () => {
      const row = this.memory.state.attachmentOps.get(id);
      if (row?.doneAt !== null) return null;
      if (
        [...this.memory.state.attachmentOps.values()].some(
          (prior) =>
            prior.doneAt === null &&
            prior.customerId === row.customerId &&
            (prior.createdAt < row.createdAt ||
              (prior.createdAt === row.createdAt && prior.id < row.id)),
        )
      )
        return null;
      const alive: Record<string, () => boolean> = {
        area: () => this.memory.state.areas.get(row.toId ?? '')?.customerId === row.customerId,
        feature: () =>
          this.memory.state.features.get(row.toId ?? '')?.customerId === row.customerId,
        idea: () => this.memory.state.ideas.get(row.toId ?? '')?.customerId === row.customerId,
        description_revision: () =>
          [...this.memory.state.revisions.values()].some(
            (revision) => revision.id === row.toId && revision.customerId === row.customerId,
          ),
      };
      if (row.toKind !== null && alive[row.toKind]?.() === false) {
        row.doneAt = new Date().toISOString();
        return { status: 'skipped', operation: structuredClone(row) };
      }
      try {
        await apply(structuredClone(row));
        row.doneAt = new Date().toISOString();
        return { status: 'done', operation: structuredClone(row) };
      } catch (error) {
        row.attempts++;
        row.lastError = error instanceof Error ? error.message : String(error);
        if (row.attempts >= maxAttempts) row.doneAt = new Date().toISOString();
        return {
          status: row.doneAt === null ? 'failed' : 'gave_up',
          operation: structuredClone(row),
          error,
        };
      }
    });
  }
}
