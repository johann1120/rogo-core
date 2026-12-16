import { randomUUID } from 'node:crypto';
import { DEFAULT_PREFERENCES, preferenceKeySchema } from '@rogo/api-schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { IPersonPreferences } from '../../src/platform/core/ports/PersonPreferences.port.js';

interface Harness {
  port: IPersonPreferences;
  teardown?(): Promise<void>;
}
export function describePersonPreferencesContract(
  name: string,
  factory: () => IPersonPreferences | Harness | Promise<IPersonPreferences | Harness>,
): void {
  describe(`IPersonPreferences — ${name}`, () => {
    let port: IPersonPreferences;
    let harness: Harness;
    beforeAll(async () => {
      const built = await factory();
      harness = 'port' in built ? built : { port: built };
      port = harness.port;
    });
    afterAll(async () => {
      await harness.teardown?.();
    });
    it('returns schema defaults at version zero without creating a preference', async () => {
      const sub = randomUUID();
      for (const key of preferenceKeySchema.options) {
        expect(await port.get(sub, key)).toEqual({
          key,
          // eslint-disable-next-line security/detect-object-injection -- key comes from preferenceKeySchema.
          value: DEFAULT_PREFERENCES[key],
          version: 0,
          updatedAt: null,
        });
      }
    });
    it('receipts a write and replays the stored answer after an intervening write', async () => {
      const sub = randomUUID();
      const first = {
        sub,
        key: 'delivery.filters' as const,
        value: { ...DEFAULT_PREFERENCES['delivery.filters'], search: 'First' },
        opId: randomUUID(),
        baseVersion: 0,
      };
      const saved = await port.put(first);
      const later = await port.put({
        ...first,
        value: { ...first.value, search: 'Later' },
        opId: randomUUID(),
        baseVersion: 1,
      });
      expect(await port.put(first)).toEqual(saved);
      expect(await port.get(sub, 'delivery.filters')).toEqual(later);
      expect(later.version).toBe(2);
    });
    it('rejects operation reuse for another payload, base version or key', async () => {
      const input = {
        sub: randomUUID(),
        key: 'product.tree' as const,
        value: DEFAULT_PREFERENCES['product.tree'],
        opId: randomUUID(),
        baseVersion: 0,
      };
      await port.put(input);
      await expect(
        port.put({ ...input, value: { ...input.value, search: 'Changed' } }),
      ).rejects.toMatchObject({ code: 'OP_MISMATCH' });
      await expect(port.put({ ...input, baseVersion: 1 })).rejects.toMatchObject({
        code: 'OP_MISMATCH',
      });
      await expect(port.put({ ...input, key: 'product.seen', value: {} })).rejects.toMatchObject({
        code: 'OP_MISMATCH',
      });
    });
    it('deduplicates concurrent retries atomically', async () => {
      const input = {
        sub: randomUUID(),
        key: 'product.tree' as const,
        value: { ...DEFAULT_PREFERENCES['product.tree'], foldedProjects: [randomUUID()] },
        opId: randomUUID(),
        baseVersion: 0,
      };
      const [first, replay] = await Promise.all([port.put(input), port.put(input)]);
      expect(first).toEqual(replay);
      expect((await port.get(input.sub, input.key)).version).toBe(1);
    });
    it('rebases stale settings with last-write-wins instead of refusing', async () => {
      const sub = randomUUID();
      await port.put({
        sub,
        key: 'product.tree',
        value: { ...DEFAULT_PREFERENCES['product.tree'], search: 'First' },
        opId: randomUUID(),
        baseVersion: 0,
      });
      const later = await port.put({
        sub,
        key: 'product.tree',
        value: { ...DEFAULT_PREFERENCES['product.tree'], search: 'Second device' },
        opId: randomUUID(),
        baseVersion: 0,
      });
      expect(later.version).toBe(2);
      expect(later.value.search).toBe('Second device');
    });
    it('merges seen marks per subject monotonically using timestamp order, including fractional seconds', async () => {
      const sub = randomUUID();
      const subject = `feature:${randomUUID()}`;
      const another = `idea:${randomUUID()}`;
      await port.put({
        sub,
        key: 'product.seen',
        value: { [subject]: '2026-11-11T10:00:00Z' },
        opId: randomUUID(),
        baseVersion: 0,
      });
      await port.put({
        sub,
        key: 'product.seen',
        value: { [subject]: '2026-11-11T10:00:00.100Z', [another]: '2026-11-10T10:00:00.000Z' },
        opId: randomUUID(),
        baseVersion: 0,
      });
      const later = await port.put({
        sub,
        key: 'product.seen',
        value: { [subject]: '2026-11-09T10:00:00.000Z' },
        opId: randomUUID(),
        baseVersion: 0,
      });
      expect(later.value).toEqual({
        [subject]: '2026-11-11T10:00:00.100Z',
        [another]: '2026-11-10T10:00:00.000Z',
      });
      const values = await Promise.all([
        port.put({
          sub,
          key: 'product.seen',
          value: { [subject]: '2026-11-12T10:00:00.000Z' },
          opId: randomUUID(),
          baseVersion: 0,
        }),
        port.put({
          sub,
          key: 'product.seen',
          value: { [another]: '2026-11-13T10:00:00.000Z' },
          opId: randomUUID(),
          baseVersion: 0,
        }),
      ]);
      expect(values).toHaveLength(2);
      expect((await port.get(sub, 'product.seen')).value).toEqual({
        [subject]: '2026-11-12T10:00:00.000Z',
        [another]: '2026-11-13T10:00:00.000Z',
      });
    });
    it('isolates people and keys, including operation ids reused by another person', async () => {
      const input = {
        sub: randomUUID(),
        key: 'delivery.filters' as const,
        value: { ...DEFAULT_PREFERENCES['delivery.filters'], search: 'Mine' },
        opId: randomUUID(),
        baseVersion: 0,
      };
      await port.put(input);
      const other = randomUUID();
      expect((await port.get(other, input.key)).value).toEqual(DEFAULT_PREFERENCES[input.key]);
      expect((await port.get(input.sub, 'product.tree')).version).toBe(0);
      await port.put({ ...input, sub: other, value: { ...input.value, search: 'Other person' } });
      expect((await port.get(input.sub, input.key)).value.search).toBe('Mine');
    });
    it('returns detached values and receipt answers', async () => {
      const input = {
        sub: randomUUID(),
        key: 'product.tree' as const,
        value: { ...DEFAULT_PREFERENCES['product.tree'], foldedProjects: ['project-1'] },
        opId: randomUUID(),
        baseVersion: 0,
      };
      const answer = await port.put(input);
      answer.value.foldedProjects.push('mutated');
      const read = await port.get(input.sub, input.key);
      read.value.foldedProjects.push('mutated-read');
      expect((await port.get(input.sub, input.key)).value.foldedProjects).toEqual(['project-1']);
      expect((await port.put(input)).value.foldedProjects).toEqual(['project-1']);
    });
  });
}
