import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type {
  SiblingCheckouts,
  SiblingPin,
} from '../../src/change-requests/core/ports/SiblingCheckouts.port.js';

export interface SiblingCheckoutsContractHarness {
  port: SiblingCheckouts;
  // Two repositories this port can check out, each at a commit it has.
  pins(): Promise<readonly [SiblingPin, SiblingPin]>;
  teardown?(): Promise<void>;
}

const fresh = () => `cr-${randomUUID()}`;

export function describeSiblingCheckoutsContract(
  name: string,
  setup: () => Promise<SiblingCheckoutsContractHarness>,
): void {
  describe(`SiblingCheckouts contract — ${name}`, () => {
    let h: SiblingCheckoutsContractHarness;
    beforeAll(async () => {
      h = await setup();
    });
    afterAll(async () => {
      await h.teardown?.();
    });

    it('gives one folder per pin, in the order the pins were given', async () => {
      const [first, second] = await h.pins();
      const id = fresh();

      const { dirs } = await h.port.prepare(id, [second, first]);

      expect(dirs.map((dir) => dir.repositoryId)).toEqual([
        second.repositoryId,
        first.repositoryId,
      ]);
      expect(new Set(dirs.map((dir) => dir.path)).size).toBe(2);
      for (const dir of dirs) expect(dir.path.startsWith('/')).toBe(true);
      await h.port.release(id);
    });

    it('prepared again with the same pins, gives the same folders', async () => {
      const [first, second] = await h.pins();
      const id = fresh();

      const once = await h.port.prepare(id, [first, second]);
      const again = await h.port.prepare(id, [first, second]);

      expect(again.dirs).toEqual(once.dirs);
      await h.port.release(id);
    });

    it('gives only the pins asked for: one dropped is no longer returned', async () => {
      const [first, second] = await h.pins();
      const id = fresh();
      await h.port.prepare(id, [first, second]);

      const { dirs } = await h.port.prepare(id, [first]);

      expect(dirs.map((dir) => dir.repositoryId)).toEqual([first.repositoryId]);
      expect((await h.port.prepare(id, [])).dirs).toEqual([]);
      await h.port.release(id);
    });

    it('keeps two change requests apart', async () => {
      const [first] = await h.pins();
      const one = fresh();
      const other = fresh();

      const a = await h.port.prepare(one, [first]);
      const b = await h.port.prepare(other, [first]);

      expect(a.dirs[0]?.path).not.toBe(b.dirs[0]?.path);
      await h.port.release(one);
      expect((await h.port.prepare(other, [first])).dirs).toEqual(b.dirs);
      await h.port.release(other);
    });

    it('releases what it prepared, and a release with nothing prepared does nothing', async () => {
      const [first] = await h.pins();
      const id = fresh();
      const before = await h.port.prepare(id, [first]);

      await h.port.release(id);
      await h.port.release(id);
      await h.port.release(fresh());

      expect((await h.port.prepare(id, [first])).dirs).toEqual(before.dirs);
      await h.port.release(id);
    });
  });
}
