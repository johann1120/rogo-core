// The IModelUses port CONTRACT (_plans/jev/jev-pilots-implementation.md 2.10, 2.14): nothing set
// reads as no model; a choice reads back as stored, under who made it; `get` answers the entry
// and the fallbacks in order as records, leaving a disabled one out (`read` keeps it); a new
// choice replaces the old; `naming` finds the uses an entry is the model or a fallback of. Run
// against the fake in `pnpm check` (ModelUses.fake.spec.ts) and against Prisma on the e2e
// database (test/e2e/models/model-uses.contract.e2e.spec.ts).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { IModelUses } from '../../src/models/core/ports/ModelUses.port.js';

export interface ModelUsesContractHarness {
  uses: IModelUses;
  // Two catalog uses the cases may set, cleared before the run.
  useIds: readonly [string, string];
  // Three enabled entries and one disabled, on a System One provider.
  entries: { readonly a: string; readonly b: string; readonly c: string; readonly off: string };
  markInactive(useId: string, reason: string): Promise<void>;
  teardown?(): Promise<void>;
}

export function describeModelUsesContract(
  name: string,
  makeHarness: () => Promise<ModelUsesContractHarness>,
): void {
  describe(`IModelUses contract — ${name}`, () => {
    let h: ModelUsesContractHarness;
    let teardown: (() => Promise<void>) | undefined;

    beforeAll(async () => {
      h = await makeHarness();
      teardown = async () => {
        await h.teardown?.();
      };
    });
    afterAll(async () => {
      await teardown?.();
    });

    it('reads nothing set as no model', async () => {
      const [first] = h.useIds;
      expect(await h.uses.get(first)).toEqual({ entry: null, fallbacks: [] });
      expect(await h.uses.read(first)).toBeNull();
    });

    it('reads a choice back as stored, and as records in order', async () => {
      const [first] = h.useIds;
      const { a, b, c } = h.entries;
      await h.uses.set(first, { entryId: a, fallbackEntryIds: [c, b] }, 'auth0|ada');
      expect(await h.uses.read(first)).toMatchObject({
        entryId: a,
        fallbackEntryIds: [c, b],
        updatedBy: 'auth0|ada',
      });
      const got = await h.uses.get(first);
      expect([got.entry?.id, ...got.fallbacks.map((e) => e.id)]).toEqual([a, c, b]);
    });

    it('leaves a disabled entry out of get, and keeps it in read', async () => {
      const [, second] = h.useIds;
      const { a, off } = h.entries;
      await h.uses.set(second, { entryId: off, fallbackEntryIds: [off, a] }, 'auth0|ada');
      const got = await h.uses.get(second);
      expect(got.entry).toBeNull();
      expect(got.fallbacks.map((e) => e.id)).toEqual([a]);
      expect((await h.uses.read(second))?.entryId).toBe(off);
    });

    it('replaces a choice with a new one, and says who made it', async () => {
      const [, second] = h.useIds;
      const { b } = h.entries;
      await h.uses.set(second, { entryId: b, fallbackEntryIds: [] }, 'auth0|bob');
      expect(await h.uses.read(second)).toMatchObject({
        entryId: b,
        fallbackEntryIds: [],
        updatedBy: 'auth0|bob',
      });
    });

    it('finds the uses an entry is the model or a fallback of', async () => {
      const [first, second] = h.useIds;
      const { a, b, c, off } = h.entries;
      await h.uses.set(first, { entryId: a, fallbackEntryIds: [b] }, 't');
      await h.uses.set(second, { entryId: b, fallbackEntryIds: [] }, 't');
      expect(await h.uses.naming(a)).toEqual([first]);
      expect(await h.uses.naming(b)).toEqual(
        [first, second].toSorted((x, y) => x.localeCompare(y)),
      );
      expect(await h.uses.naming(c)).toEqual([]);
      expect(await h.uses.naming(off)).toEqual([]);
    });
    it('retains incompatible provider choices as inactive history and never resolves them', async () => {
      const [first] = h.useIds;
      const { a, b } = h.entries;
      await h.uses.set(first, { entryId: a, fallbackEntryIds: [b] }, 'auth0|owner');
      const before = await h.uses.read(first);
      await h.markInactive(first, 'evidence_tools_required');
      expect(await h.uses.read(first)).toEqual({
        ...before,
        inactiveReason: 'evidence_tools_required',
      });
      expect(await h.uses.get(first)).toEqual({
        entry: null,
        fallbacks: [],
        inactiveReason: 'evidence_tools_required',
      });
      expect(await h.uses.naming(a)).toEqual([]);
      await h.uses.set(first, { entryId: b, fallbackEntryIds: [] }, 'auth0|owner');
      expect((await h.uses.read(first))?.inactiveReason).toBeUndefined();
      expect((await h.uses.get(first)).entry?.id).toBe(b);
    });
  });
}
