// The ICrChangeNotifier port CONTRACT: the semantic cases every adapter must
// satisfy, run once against the fake (in `pnpm check`,
// test/port-contracts/*.fake.spec.ts) and once against the Prisma adapter on
// the e2e database (in `check:all`, test/e2e/*.contract.e2e.spec.ts). The
// properties the CR page's live updates lean on: monotonic, one event per
// bump carrying the new number, and a bump that never rejects.

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { CrChangedData } from '../../src/change-requests/core/domain/workflow.js';
import type { ICrChangeNotifier } from '../../src/change-requests/core/ports/CrChangeNotifier.port.js';

export interface CrChangeContractHarness {
  port: ICrChangeNotifier;
  // A change request at revision 0 (after every `reset`).
  crId: string;
  readRevision(): Promise<number | null>;
  // Every `cr.changed` published for `crId`, oldest first, with its phaseId.
  readChanged(): Promise<{ data: CrChangedData; phaseId: string | null }[]>;
  reset(): Promise<void>;
  teardown?(): Promise<void>;
}

export function describePortContract(
  name: string,
  factory: () => Promise<CrChangeContractHarness>,
): void {
  describe(`ICrChangeNotifier contract — ${name}`, () => {
    let h: CrChangeContractHarness;
    beforeAll(async () => {
      h = await factory();
    });
    afterEach(async () => {
      await h.reset();
    });
    afterAll(async () => {
      await h.teardown?.();
    });

    it('a bump increments the revision by exactly one and returns the new value', async () => {
      await expect(h.readRevision()).resolves.toBe(0);
      await expect(h.port.bump(h.crId, 'cr.status')).resolves.toBe(1);
      await expect(h.readRevision()).resolves.toBe(1);
    });

    it('consecutive bumps are monotonic', async () => {
      const seen: (number | null)[] = [];
      for (const reason of ['activity.started', 'activity.completed', 'phase.status'] as const) {
        seen.push(await h.port.bump(h.crId, reason));
      }
      expect(seen).toEqual([1, 2, 3]);
      await expect(h.readRevision()).resolves.toBe(3);
    });

    it('each bump publishes one cr.changed carrying the new revision and the reason', async () => {
      await h.port.bump(h.crId, 'ticket.opened', 'phase-7');
      await h.port.bump(h.crId, 'ticket.resolved');
      const changed = await h.readChanged();
      expect(changed).toEqual([
        { data: { revision: 1, reason: 'ticket.opened' }, phaseId: 'phase-7' },
        { data: { revision: 2, reason: 'ticket.resolved' }, phaseId: null },
      ]);
    });

    it('an unknown change request resolves null and publishes nothing', async () => {
      await expect(
        h.port.bump('00000000-0000-4000-8000-00000000dead', 'cr.status'),
      ).resolves.toBeNull();
      await expect(h.readChanged()).resolves.toEqual([]);
      await expect(h.readRevision()).resolves.toBe(0);
    });
  });
}
