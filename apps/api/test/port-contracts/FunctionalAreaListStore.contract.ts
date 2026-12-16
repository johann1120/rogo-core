// The IFunctionalAreaListStore port CONTRACT (15-functional-domain-gates, "Data"): run against the
// fake in `pnpm check` (FunctionalAreaListStore.fake.spec.ts) and against the Prisma adapter on
// the e2e database (test/e2e/change-requests/functional-area-list-store.contract.e2e.spec.ts).
//
// Revisions are numbered per CR from 1; `changes` is computed against the previous revision;
// `gated` means some revision is intake's; the CR row's `metadata.areas` is the current
// revision's projection, written with it; the rows go with their CR.

import type { CrFunctionalAreaEntry } from '@rogo/api-schemas';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { IFunctionalAreaListStore } from '../../src/change-requests/core/ports/FunctionalAreaListStore.port.js';

export interface FunctionalAreaListContractHarness {
  port: IFunctionalAreaListStore;
  // A change request to hang revisions on, with the metadata given.
  seed(metadata?: Record<string, unknown>): Promise<string>;
  readMetadata(changeRequestId: string): Promise<Record<string, unknown> | null>;
  deleteChangeRequest(changeRequestId: string): Promise<void>;
  reset(): Promise<void>;
  teardown?(): Promise<void>;
}

const PRIMARY: CrFunctionalAreaEntry = {
  status: 'existing',
  functionalAreaId: 'arithmetic',
  role: 'primary',
  reason: 'it adds numbers',
};
const ROUNDING: CrFunctionalAreaEntry = {
  status: 'new',
  functionalAreaId: 'rounding',
  role: 'touched',
  reason: 'rounding is its own capability',
  name: 'Rounding',
  purpose: 'Rounds a sum.',
  parent: 'arithmetic',
  crossCutting: false,
};

export function describePortContract(
  name: string,
  factory: () => Promise<FunctionalAreaListContractHarness>,
): void {
  describe(`IFunctionalAreaListStore contract — ${name}`, () => {
    let h: FunctionalAreaListContractHarness;

    beforeAll(async () => {
      h = await factory();
    });

    afterEach(async () => {
      await h.reset();
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    it('a CR with no revision has no list and no history', async () => {
      const cr = await h.seed();
      expect(await h.port.current(cr)).toBeNull();
      expect(await h.port.history(cr)).toEqual([]);
    });

    it('numbers revisions per CR and computes what each changed', async () => {
      const cr = await h.seed();
      const first = await h.port.revise({
        changeRequestId: cr,
        entries: [PRIMARY],
        revisedBy: 'cr_intake',
      });
      expect(first).toMatchObject({
        revision: 1,
        revisedBy: 'cr_intake',
        actor: null,
        activityRecordId: null,
        changes: { added: ['arithmetic'], dropped: [], changed: [] },
        dropped: [],
      });
      const second = await h.port.revise({
        changeRequestId: cr,
        entries: [{ ...PRIMARY, reason: 'it adds and rounds numbers' }, ROUNDING],
        revisedBy: 'solution_architect',
      });
      expect(second.revision).toBe(2);
      expect(second.changes).toEqual({
        added: ['rounding'],
        dropped: [],
        changed: ['arithmetic'],
      });
      const third = await h.port.revise({
        changeRequestId: cr,
        entries: [PRIMARY],
        dropped: [{ functionalAreaId: 'rounding', reason: 'the existing area covers it' }],
        revisedBy: 'person',
        actor: 'auth0|operator',
      });
      expect(third).toMatchObject({
        revision: 3,
        actor: 'auth0|operator',
        dropped: [{ functionalAreaId: 'rounding', reason: 'the existing area covers it' }],
      });
      expect(third.changes.dropped).toEqual(['rounding']);
      const history = await h.port.history(cr);
      expect(history.map((row) => [row.revision, row.revisedBy])).toEqual([
        [1, 'cr_intake'],
        [2, 'solution_architect'],
        [3, 'person'],
      ]);
      expect(history[1]?.entries).toEqual([
        { ...PRIMARY, reason: 'it adds and rounds numbers' },
        ROUNDING,
      ]);
    });

    it('is gated only once intake wrote a revision', async () => {
      const cr = await h.seed();
      await h.port.revise({ changeRequestId: cr, entries: [PRIMARY], revisedBy: 'person' });
      expect((await h.port.current(cr))?.gated).toBe(false);
      const other = await h.seed();
      await h.port.revise({ changeRequestId: other, entries: [PRIMARY], revisedBy: 'cr_intake' });
      await h.port.revise({
        changeRequestId: other,
        entries: [PRIMARY, ROUNDING],
        revisedBy: 'solution_architect',
      });
      expect(await h.port.current(other)).toEqual({
        revision: 2,
        entries: [PRIMARY, ROUNDING],
        gated: true,
      });
    });

    it('writes the projection into metadata.areas with the revision, keeping the rest', async () => {
      const cr = await h.seed({ kind: 'feature', requestedAreas: ['arithmetic'] });
      await h.port.revise({
        changeRequestId: cr,
        entries: [PRIMARY, ROUNDING],
        revisedBy: 'cr_intake',
      });
      expect(await h.readMetadata(cr)).toMatchObject({
        kind: 'feature',
        requestedAreas: ['arithmetic'],
        areas: [
          { area: 'arithmetic', role: 'primary', reason: 'it adds numbers', status: 'existing' },
          {
            area: 'rounding',
            role: 'touched',
            reason: 'rounding is its own capability',
            status: 'new',
            parent: 'arithmetic',
          },
        ],
      });
      await h.port.revise({
        changeRequestId: cr,
        entries: [PRIMARY],
        revisedBy: 'person',
        actor: 'auth0|operator',
      });
      const after = await h.readMetadata(cr);
      expect(after?.['areas']).toEqual([
        { area: 'arithmetic', role: 'primary', reason: 'it adds numbers', status: 'existing' },
      ]);
      expect(after?.['areasEditedBy']).toBe('auth0|operator');
      expect(typeof after?.['areasEditedAt']).toBe('string');
    });

    it('refuses a revision for a change request that does not exist', async () => {
      await expect(
        h.port.revise({
          changeRequestId: '00000000-0000-4000-8000-000000000015',
          entries: [PRIMARY],
          revisedBy: 'cr_intake',
        }),
      ).rejects.toThrow();
    });

    it('goes with its change request', async () => {
      const cr = await h.seed();
      await h.port.revise({ changeRequestId: cr, entries: [PRIMARY], revisedBy: 'cr_intake' });
      await h.deleteChangeRequest(cr);
      expect(await h.port.history(cr)).toEqual([]);
      expect(await h.port.current(cr)).toBeNull();
    });
  });
}
