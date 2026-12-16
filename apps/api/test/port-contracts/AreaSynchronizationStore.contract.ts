import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { IAreaSynchronizationStore } from '../../src/product/core/ports/AreaSynchronizationStore.port.js';
import { deferred } from '../_helpers/transaction-disposal-pg.js';

const command = () => ({
  kind: 'create' as const,
  input: {
    customerId: randomUUID(),
    productId: randomUUID(),
    opId: randomUUID(),
    by: 'person:a',
    title: 'Payments',
  },
});
export function describeAreaSynchronizationStore(
  name: string,
  factory: () => IAreaSynchronizationStore,
) {
  describe(`IAreaSynchronizationStore — ${name}`, () => {
    it('retains commands/recovery state, refuses changed payloads before replay and scopes operations', async () => {
      const store = factory(),
        cmd = command();
      const op = await store.reserve(cmd.input.productId, cmd);
      expect(await store.reserve(cmd.input.productId, cmd)).toEqual(op);
      await expect(
        store.reserve(cmd.input.productId, { ...cmd, input: { ...cmd.input, title: 'Other' } }),
      ).rejects.toMatchObject({ code: 'OP_MISMATCH' });
      await store.save({ ...op, status: 'failed', error: 'Repository unavailable' });
      expect(await store.get(cmd.input.customerId, cmd.input.opId)).toMatchObject({
        status: 'failed',
        error: 'Repository unavailable',
      });
      expect(await store.get(randomUUID(), cmd.input.opId)).toBeNull();
      expect(
        await store.list({ customerId: randomUUID(), productId: cmd.input.productId }),
      ).toEqual([]);
      const replay = await store.reserve(cmd.input.productId, cmd);
      expect(replay.status).toBe('failed');
      await store.save({ ...replay, status: 'complete', error: null });
      expect(await store.get(cmd.input.customerId, cmd.input.opId)).toMatchObject({
        status: 'complete',
        error: null,
      });
    });
    it('retains the parent version and rejects its replacement on retry', async () => {
      const store = factory();
      const cmd = command();
      const input = { ...cmd.input, parentId: randomUUID(), parentVersion: 4 };
      const original = await store.reserve(input.productId, { ...cmd, input });
      expect(original.command.input).toEqual(input);
      expect(await store.reserve(input.productId, { ...cmd, input })).toEqual(original);
      await expect(
        store.reserve(input.productId, { ...cmd, input: { ...input, parentVersion: 5 } }),
      ).rejects.toMatchObject({ code: 'OP_MISMATCH' });
    });
    it('serializes active customer operations and releases the lock after failure', async () => {
      const store = factory(),
        customerId = randomUUID(),
        order: string[] = [];
      const { promise: started, resolve: entered } = deferred<boolean>();
      const { promise: held, resolve: release } = deferred<boolean>();
      const first = store.exclusive(customerId, async () => {
        order.push('first');
        entered(true);
        await held;
        throw new Error('first failed');
      });
      await started;
      const second = store.exclusive(customerId, () => {
        order.push('second');
        return Promise.resolve(2);
      });
      await Promise.resolve();
      expect(order).toEqual(['first']);
      release(true);
      await expect(first).rejects.toThrow('first failed');
      expect(await second).toBe(2);
      expect(order).toEqual(['first', 'second']);
    });
  });
}
