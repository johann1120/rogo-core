import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type {
  ExperimentCheckouts,
  ExperimentPin,
} from '../../src/change-requests/core/ports/ExperimentCheckouts.port.js';

export interface ExperimentCheckoutsContractHarness {
  port: ExperimentCheckouts;
  // A commit holding `src/a.ts` with the text `one`.
  commit(): Promise<ExperimentPin>;
  read(checkout: string, file: string): Promise<string | null>;
  teardown?(): Promise<void>;
}

export function describeExperimentCheckoutsContract(
  name: string,
  setup: () => Promise<ExperimentCheckoutsContractHarness>,
): void {
  describe(`ExperimentCheckouts contract — ${name}`, () => {
    let h: ExperimentCheckoutsContractHarness;
    beforeAll(async () => {
      h = await setup();
    });
    afterAll(async () => {
      await h.teardown?.();
    });

    const opened = async (seat = 'main') => {
      const place = { owner: `cr-${randomUUID()}`, seat, folder: 'repository' };
      await h.port.open(place, await h.commit());
      const at = h.port.pathOf(place);
      return { place, read: (file: string) => h.read(at, file) };
    };

    it('opens at the pinned commit, and says what a write replaced', async () => {
      const { place, read } = await opened();
      expect(await read('src/a.ts')).toBe('one\n');

      expect(await h.port.write(place, 'src/a.test.ts', 'test\n')).toEqual({
        replaced: false,
        diff: null,
      });
      const trial = await h.port.write(place, 'src/a.ts', 'two\n');

      expect(trial.replaced).toBe(true);
      expect(trial.diff).toContain('-one');
      expect(trial.diff).toContain('+two');
      expect(await read('src/a.test.ts')).toBe('test\n');
      expect(await read('src/a.ts')).toBe('two\n');
    });

    it('puts one file back, or all of them', async () => {
      const { place, read } = await opened();
      await h.port.write(place, 'src/a.ts', 'two\n');
      await h.port.write(place, 'src/deep/b.test.ts', 'test\n');

      await h.port.reset(place, 'src/a.ts');
      expect(await read('src/a.ts')).toBe('one\n');
      expect(await read('src/deep/b.test.ts')).toBe('test\n');

      await h.port.reset(place, 'src/deep/b.test.ts');
      expect(await read('src/deep/b.test.ts')).toBeNull();

      await h.port.write(place, 'src/a.ts', 'three\n');
      await h.port.write(place, 'src/c.ts', 'new\n');
      await h.port.reset(place);
      expect(await read('src/a.ts')).toBe('one\n');
      expect(await read('src/c.ts')).toBeNull();
    });

    it('opened again, is clean again', async () => {
      const { place, read } = await opened();
      await h.port.write(place, 'src/a.ts', 'two\n');
      await h.port.open(place, await h.commit());
      expect(await read('src/a.ts')).toBe('one\n');
    });

    it('keeps seats apart, and removes all of an owner’s', async () => {
      const { place, read } = await opened('one');
      const other = { ...place, seat: 'two' };
      await h.port.open(other, await h.commit());
      await h.port.write(place, 'src/a.ts', 'two\n');
      expect(await h.read(h.port.pathOf(other), 'src/a.ts')).toBe('one\n');
      expect(await h.port.owners()).toContain(place.owner);

      await h.port.remove(place.owner);
      expect(await read('src/a.ts')).toBeNull();
      expect(await h.port.owners()).not.toContain(place.owner);
      await h.port.remove(place.owner);
    });

    it('refuses a name that would lead out of its folder', () => {
      expect(() => h.port.pathOf({ owner: '..', seat: 'main', folder: 'repository' })).toThrow();
      expect(() => h.port.pathOf({ owner: 'cr-1', seat: 'a/b', folder: 'repository' })).toThrow();
    });
  });
}
