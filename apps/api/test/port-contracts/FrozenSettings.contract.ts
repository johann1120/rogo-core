// The IFrozenSettings port CONTRACT (_plans/settings-registry/settings-registry.md, 1.3 and
// Phase 3): a change request reads null until its settings are recorded; recorded values read back
// as they were given — `false`, `0`, `null` and lists included; a second record is refused and the
// first values stay; a record for a change request that does not exist is refused; an unknown
// change request reads null. Run against the fake in `pnpm check` (FrozenSettings.fake.spec.ts)
// and against Prisma on the e2e database (test/e2e/platform/frozen-settings.contract.e2e.spec.ts).

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  FrozenSettingsRefusedError,
  type IFrozenSettings,
} from '../../src/platform/core/ports/FrozenSettings.port.js';

export interface FrozenSettingsContractHarness {
  store: IFrozenSettings;
  // Another process over the same storage, so a read cannot be served from what this one wrote.
  fresh(): IFrozenSettings;
  // A change request that exists, with nothing recorded; its id.
  seedChangeRequest(): Promise<string>;
  teardown?(): Promise<void>;
}

export function describeFrozenSettingsContract(
  name: string,
  makeHarness: () => Promise<FrozenSettingsContractHarness>,
): void {
  describe(`IFrozenSettings contract — ${name}`, () => {
    let h: FrozenSettingsContractHarness;

    beforeAll(async () => {
      h = await makeHarness();
    });
    afterAll(async () => {
      await h.teardown?.();
    });

    it('reads null before anything is recorded', async () => {
      const cr = await h.seedChangeRequest();
      expect(await h.store.read(cr)).toBeNull();
    });

    it('reads back what was recorded, false, 0, null and lists included', async () => {
      const cr = await h.seedChangeRequest();
      const values = {
        'planning.max-steps': 12,
        'planning.zero': 0,
        'review-and-ship.enabled': false,
        'review-and-ship.on': true,
        'review-and-ship.note': null,
        'review-and-ship.mode': 'strict',
        'review-and-ship.acts': ['plan', 'code'],
        'review-and-ship.none': [],
        'planning.ratio': 0.25,
      };
      await h.store.record(cr, values);
      expect(await h.store.read(cr)).toEqual(values);
      expect(await h.fresh().read(cr)).toEqual(values);
    });

    it('records an empty snapshot as one: nothing to freeze is not "never recorded"', async () => {
      const cr = await h.seedChangeRequest();
      await h.store.record(cr, {});
      expect(await h.fresh().read(cr)).toEqual({});
      await expect(h.store.record(cr, { 'planning.max-steps': 3 })).rejects.toThrow(
        FrozenSettingsRefusedError,
      );
    });

    it('refuses a second record and keeps the first values', async () => {
      const cr = await h.seedChangeRequest();
      await h.store.record(cr, { 'planning.max-steps': 12, 'x.flag': false });
      const second = h.store.record(cr, { 'planning.max-steps': 40, 'x.flag': true });
      await expect(second).rejects.toBeInstanceOf(FrozenSettingsRefusedError);
      await expect(second).rejects.toMatchObject({
        changeRequestId: cr,
        reason: 'already_recorded',
      });
      expect(await h.fresh().read(cr)).toEqual({
        'planning.max-steps': 12,
        'x.flag': false,
      });
    });

    it('refuses a record for a change request that does not exist', async () => {
      const unknown = randomUUID();
      await expect(h.store.record(unknown, { 'x.flag': true })).rejects.toMatchObject({
        changeRequestId: unknown,
        reason: 'unknown_change_request',
      });
      expect(await h.fresh().read(unknown)).toBeNull();
    });

    it('reads null for an unknown change request', async () => {
      expect(await h.store.read(randomUUID())).toBeNull();
    });

    it("keeps each change request's values apart", async () => {
      const a = await h.seedChangeRequest();
      const b = await h.seedChangeRequest();
      await h.store.record(a, { 'x.n': 1 });
      await h.store.record(b, { 'x.n': 2 });
      expect(await h.fresh().read(a)).toEqual({ 'x.n': 1 });
      expect(await h.fresh().read(b)).toEqual({ 'x.n': 2 });
    });
  });
}
