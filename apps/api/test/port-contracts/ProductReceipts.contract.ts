import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { ProductReceipt } from '../../src/product/core/domain/types.js';
import type { IProductReceipts } from '../../src/product/core/ports/ProductReceipts.port.js';

export function describeProductReceiptsContract(
  name: string,
  factory: () =>
    | Promise<{
        port: IProductReceipts;
        seed(receipt: ProductReceipt): Promise<void>;
        teardown?(): Promise<void>;
      }>
    | {
        port: IProductReceipts;
        seed(receipt: ProductReceipt): Promise<void>;
        teardown?(): Promise<void>;
      },
) {
  describe(`ProductReceipts — ${name}`, () => {
    it('remembers the original Undo context across retries and rejects changed calls', async () => {
      const h = await factory();
      try {
        const input = {
          customerId: randomUUID(),
          opId: randomUUID(),
          by: 'ada',
          context: { body: 'After' },
        };
        await expect(h.port.remember(input, { body: 'Before' })).resolves.toEqual({
          body: 'Before',
        });
        await expect(h.port.remember(input, { body: 'After' })).resolves.toEqual({
          body: 'Before',
        });
        await expect(
          h.port.remember({ ...input, context: { body: 'Changed' } }, {}),
        ).rejects.toMatchObject({ code: 'OP_MISMATCH' });
      } finally {
        await h.teardown?.();
      }
    });

    it('reads only the scoped operation and returns independent values', async () => {
      const h = await factory();
      try {
        const receipt: ProductReceipt = {
          customerId: randomUUID(),
          opId: randomUUID(),
          command: 'feature.create',
          payloadDigest: 'a'.repeat(64),
          answer: { id: randomUUID(), version: 1 },
          createdAt: new Date().toISOString(),
        };
        await h.seed(receipt);
        expect(await h.port.get(receipt.customerId, randomUUID())).toBeNull();
        expect(await h.port.get(randomUUID(), receipt.opId)).toBeNull();
        const read = await h.port.get(receipt.customerId, receipt.opId);
        expect(read).toEqual(receipt);
        if (read !== null) read.answer = 'changed';
        expect(await h.port.get(receipt.customerId, receipt.opId)).toEqual(receipt);
      } finally {
        await h.teardown?.();
      }
    });
  });
}
