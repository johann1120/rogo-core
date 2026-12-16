// The improvement suggestion store's CONTRACT (_plans/tech-debt-from-retros/
// top-improvements-tool.md, 3.3): a run's row kept as written; found by its analysis; a scope's
// latest, recent and pages newest first, a customer's apart from the runs across every customer;
// one lease holder per scope, even when two take it at once, a lease that expires freeing itself.
// Run against the in-memory store in `pnpm check` (ImprovementSuggestionStore.fake.spec.ts) and
// against Prisma on the e2e database, alone
// (test/e2e/run-insights/improvement-suggestion-store.contract.e2e.spec.ts).

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { NewImprovementSuggestion } from '../../src/run-insights/core/improvement-suggestions/domain.js';
import type { ImprovementSuggestionStore } from '../../src/run-insights/core/improvement-suggestions/ports/ImprovementSuggestionStore.port.js';

export interface ImprovementSuggestionStoreHarness {
  store: ImprovementSuggestionStore;
  teardown?(): Promise<void>;
}

function suggestion(over: Partial<NewImprovementSuggestion> = {}): NewImprovementSuggestion {
  return {
    id: randomUUID(),
    askedBy: 'auth0|ada',
    customerId: randomUUID(),
    params: { n: 3, since: '2026-10-18T00:00:00.000Z', until: null, target: 'rogo' },
    candidates: {
      given: [
        {
          groupKey: 'rogo:rogo_prompt:max-turns',
          target: 'rogo_prompt',
          title: 'The developer ran out of turns',
          maxSeverity: 'major',
          findings: [randomUUID()],
          records: [randomUUID()],
          crs: [{ id: randomUUID(), number: 4 }],
          customers: [randomUUID()],
          customerId: null,
          repositoryId: null,
          occurrences: 2,
          seenInCrs: 2,
          firstSeen: '2026-11-01T00:00:00.000Z',
          lastSeen: '2026-11-10T00:00:00.000Z',
          lastRogoShas: ['abc1234'],
          lastTargetSha: null,
          paths: ['src/a.ts'],
          runsSinceLastSeen: 1,
          raisedAfterFix: false,
          history: { timesSuggested: 0, lastSuggestedAt: null, lastExcluded: null },
        },
      ],
      counted: 0,
    },
    analysisId: randomUUID(),
    ...over,
  };
}

const ids = (rows: readonly { id: string }[]): string[] => rows.map((r) => r.id);

export function describeImprovementSuggestionStoreContract(
  name: string,
  makeHarness: () => Promise<ImprovementSuggestionStoreHarness>,
): void {
  describe(`ImprovementSuggestionStore contract — ${name}`, () => {
    let h: ImprovementSuggestionStoreHarness;

    beforeAll(async () => {
      h = await makeHarness();
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    it('keeps a run as written, and finds it by its analysis', async () => {
      const written = suggestion();
      const row = await h.store.create(written);
      expect(row).toMatchObject({ ...written, createdAt: expect.any(Date) });
      expect(await h.store.get(written.id)).toEqual(row);
      expect(await h.store.byAnalysis(written.analysisId ?? '')).toEqual(row);
      expect(await h.store.get(randomUUID())).toBeNull();
      expect(await h.store.byAnalysis(randomUUID())).toBeNull();
      const empty = await h.store.create(
        suggestion({ analysisId: null, candidates: { given: [], counted: 0 } }),
      );
      expect(empty).toMatchObject({ analysisId: null, candidates: { given: [], counted: 0 } });
    });

    it("answers a scope's runs newest first, a customer's apart from every customer's", async () => {
      const customerId = randomUUID();
      const first = await h.store.create(suggestion({ customerId }));
      const second = await h.store.create(suggestion({ customerId }));
      const third = await h.store.create(suggestion({ customerId }));
      const across = await h.store.create(suggestion({ customerId: null }));
      expect((await h.store.latest(customerId))?.id).toBe(third.id);
      expect(ids(await h.store.recent(customerId, 2))).toEqual([third.id, second.id]);
      expect(ids(await h.store.recent(customerId, 10))).not.toContain(across.id);
      expect(ids(await h.store.recent(null, 50))).toContain(across.id);
      expect(ids(await h.store.recent(null, 50))).not.toContain(first.id);
      expect(await h.store.latest(randomUUID())).toBeNull();

      const page = await h.store.list({ customerId, limit: 2 });
      expect(ids(page)).toEqual([third.id, second.id]);
      const last = page.at(-1);
      if (last === undefined) throw new Error('a page');
      const next = await h.store.list({
        customerId,
        limit: 2,
        after: { createdAt: last.createdAt, id: last.id },
      });
      expect(ids(next)).toEqual([first.id]);
    });

    it('holds a scope for one holder at a time, even when two take it at once', async () => {
      const scope = `customer:${randomUUID()}`;
      const taken = await Promise.all([
        h.store.takeLease(scope, 'a', 60_000),
        h.store.takeLease(scope, 'b', 60_000),
      ]);
      expect(taken.filter(Boolean)).toHaveLength(1);
      const winner = taken[0] ? 'a' : 'b';
      const loser = winner === 'a' ? 'b' : 'a';
      // The holder takes it again; another scope is free.
      expect(await h.store.takeLease(scope, winner, 60_000)).toBe(true);
      expect(await h.store.takeLease(`customer:${randomUUID()}`, loser, 60_000)).toBe(true);
      // Only the holder releases it.
      await h.store.releaseLease(scope, loser);
      expect(await h.store.takeLease(scope, loser, 60_000)).toBe(false);
      await h.store.releaseLease(scope, winner);
      expect(await h.store.takeLease(scope, loser, 60_000)).toBe(true);
    });

    it('frees a lease that expired', async () => {
      const scope = `customer:${randomUUID()}`;
      expect(await h.store.takeLease(scope, 'a', 1)).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(await h.store.takeLease(scope, 'b', 60_000)).toBe(true);
    });
  });
}
