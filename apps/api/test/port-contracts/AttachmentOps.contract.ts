import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AttachmentOperation } from '../../src/product/core/domain/types.js';
import type { IAttachmentOps } from '../../src/product/core/ports/AttachmentOps.port.js';

export interface AttachmentOpsHarness {
  port: IAttachmentOps;
  seed(row: AttachmentOperation): Promise<void>;
  feature(customerId: string, id: string, exists: boolean): Promise<void>;
  teardown?(): Promise<void>;
}
export function attachmentOp(over: Partial<AttachmentOperation> = {}): AttachmentOperation {
  return {
    id: randomUUID(),
    customerId: randomUUID(),
    op: 'relink',
    fileIds: [randomUUID()],
    fromKind: 'idea',
    fromId: randomUUID(),
    toKind: 'feature',
    toId: randomUUID(),
    opId: randomUUID(),
    doneAt: null,
    attempts: 0,
    lastError: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    ...over,
  };
}
export function describeAttachmentOpsContract(
  name: string,
  factory: () => AttachmentOpsHarness | Promise<AttachmentOpsHarness>,
) {
  describe(`AttachmentOps — ${name}`, () => {
    it('pages pending work by immutable createdAt/id without skipping ties or another customer', async () => {
      const h = await factory();
      try {
        const customerId = randomUUID();
        const first = attachmentOp({ customerId, id: '00000000-0000-4000-8000-000000000001' });
        const second = attachmentOp({ customerId, id: '00000000-0000-4000-8000-000000000002' });
        const third = attachmentOp({
          customerId: randomUUID(),
          id: '00000000-0000-4000-8000-000000000003',
          createdAt: '2026-11-01T00:00:01.000Z',
        });
        await h.seed(third);
        await h.seed(second);
        await h.seed(first);
        expect(await h.port.pending(1)).toEqual([first]);
        await h.feature(customerId, first.toId ?? '', true);
        await h.port.process(first.id, 5, () => Promise.resolve());
        expect((await h.port.get(customerId, first.id))?.doneAt).not.toBeNull();
        expect(await h.port.pending(1, undefined, { id: first.id })).toEqual([second]);
        expect(await h.port.pending(1, undefined, { id: second.id })).toEqual([third]);
        expect(await h.port.pending(10, customerId, { id: second.id })).toEqual([]);
      } finally {
        await h.teardown?.();
      }
    });
    it('processes pending operations once, keeps order and fences deleted destinations', async () => {
      const h = await factory();
      try {
        const first = attachmentOp();
        const second = attachmentOp({
          customerId: first.customerId,
          createdAt: '2026-11-01T00:00:01.000Z',
        });
        await h.feature(first.customerId, first.toId ?? '', true);
        await h.seed(first);
        await h.seed(second);
        const apply = vi.fn(() => Promise.resolve());
        expect(await h.port.process(second.id, 3, apply)).toBeNull();
        expect((await h.port.process(first.id, 3, apply))?.status).toBe('done');
        expect(await h.port.process(first.id, 3, apply)).toBeNull();
        expect((await h.port.process(second.id, 3, apply))?.status).toBe('skipped');
        expect(apply).toHaveBeenCalledTimes(1);
        expect(await h.port.pending(10)).toEqual([]);
      } finally {
        await h.teardown?.();
      }
    });
    it('commits failed attempts, caps retries and exposes no mutable row', async () => {
      const h = await factory();
      try {
        const row = attachmentOp();
        await h.feature(row.customerId, row.toId ?? '', true);
        await h.seed(row);
        const list = await h.port.pending(1);
        if (list[0] !== undefined) list[0].attempts = 77;
        const fail = () => Promise.reject(new Error('link failed'));
        expect((await h.port.process(row.id, 2, fail))?.operation).toMatchObject({
          attempts: 1,
          lastError: 'link failed',
          doneAt: null,
        });
        expect((await h.port.process(row.id, 2, fail))?.status).toBe('gave_up');
        expect(await h.port.process(row.id, 2, fail)).toBeNull();
      } finally {
        await h.teardown?.();
      }
    });
    it('receipts enqueue once across concurrent retries, detect mismatches first and keep customer scope', async () => {
      const h = await factory();
      try {
        const customerId = randomUUID(),
          id = randomUUID();
        await h.feature(customerId, id, true);
        const input = {
          customerId,
          opId: randomUUID(),
          by: 'person:a',
          op: 'link' as const,
          fileIds: [randomUUID()],
          from: null,
          to: { kind: 'feature' as const, id },
        };
        const [first, replay] = await Promise.all([h.port.enqueue(input), h.port.enqueue(input)]);
        expect(replay).toEqual(first);
        await expect(h.port.enqueue({ ...input, fileIds: [randomUUID()] })).rejects.toMatchObject({
          code: 'OP_MISMATCH',
        });
        expect(await h.port.get(customerId, first.id)).toEqual(first);
        expect(await h.port.get(randomUUID(), first.id)).toBeNull();
        expect(await h.port.pending(10, customerId)).toEqual([first]);
        await h.port.process(first.id, 5, () => Promise.resolve());
        expect(await h.port.enqueue(input)).toEqual(first);
      } finally {
        await h.teardown?.();
      }
    });
    it('orders new commands after all earlier commands when their clock millisecond is identical', async () => {
      const h = await factory();
      try {
        const customerId = randomUUID(),
          id = randomUUID();
        await h.feature(customerId, id, true);
        const row = attachmentOp({ customerId, toId: id, createdAt: '2099-01-01T00:00:00.000Z' });
        await h.seed(row);
        const write = {
          customerId,
          by: 'person:a',
          opId: randomUUID(),
          op: 'unlink' as const,
          fileIds: row.fileIds,
          from: { kind: 'feature' as const, id },
          to: null,
        };
        const next = await h.port.enqueue(write);
        expect(next.createdAt).toBe('2099-01-01T00:00:00.001Z');
        expect((await h.port.pending(10, customerId)).map((op) => op.id)).toEqual([
          row.id,
          next.id,
        ]);
        expect(await h.port.process(next.id, 5, () => Promise.resolve())).toBeNull();
      } finally {
        await h.teardown?.();
      }
    });
  });
}
