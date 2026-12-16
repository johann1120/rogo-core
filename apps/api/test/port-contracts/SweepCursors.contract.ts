import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ISweepCursors } from '../../src/shared/core/ports/SweepCursors.port.js';

interface SweepCursorHarness {
  cursors: ISweepCursors;
  forget?(keys: string[]): Promise<void>;
  teardown?(): Promise<void>;
}

export function describeSweepCursorsContract(
  name: string,
  make: () => Promise<SweepCursorHarness>,
): void {
  describe(`SweepCursors contract — ${name}`, () => {
    let h: SweepCursorHarness;
    const keys: string[] = [];
    const fresh = (): string => {
      const key = `contract/${randomUUID()}`;
      keys.push(key);
      return key;
    };
    beforeAll(async () => {
      h = await make();
    });
    afterAll(async () => {
      await h.forget?.(keys);
      await h.teardown?.();
    });

    it('returns null for an unknown key', async () => {
      expect(await h.cursors.get(fresh())).toBeNull();
    });
    it('stores exact textual values, including Unicode and empty content', async () => {
      const key = fresh();
      await h.cursors.set(key, '2026-10-24T00:00:00.000Z');
      expect(await h.cursors.get(key)).toBe('2026-10-24T00:00:00.000Z');
      await h.cursors.set(key, '任意 Ω | cursor');
      expect(await h.cursors.get(key)).toBe('任意 Ω | cursor');
      await h.cursors.set(key, '');
      expect(await h.cursors.get(key)).toBe('');
    });
    it('updates a key idempotently and keeps namespaced keys separate', async () => {
      const first = fresh();
      const second = fresh();
      await h.cursors.set(first, 'before');
      await h.cursors.set(second, 'other');
      await h.cursors.set(first, 'after');
      await h.cursors.set(first, 'after');
      expect(await h.cursors.get(first)).toBe('after');
      expect(await h.cursors.get(second)).toBe('other');
    });
  });
}
