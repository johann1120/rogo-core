// The known-fact store CONTRACT (verified-review-cycle 10.0): one fact per repository + functional
// area + fact key however often it is inserted, every query filter, the version-guarded replace a
// lost writer is told it lost, and the refusal of a replace onto another fact's identity. Run
// against the in-memory store (KnownFactStore.fake.spec.ts) and the Prisma store
// (test/e2e/governance/known-fact-store.contract.e2e.spec.ts).

import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { NO_HANDOFF } from '../../src/governance/core/known-facts/transitions.js';
import {
  type IKnownFactStore,
  KnownFactIdentityTakenError,
  type NewKnownFact,
} from '../../src/governance/core/ports/KnownFacts.port.js';

const AT = '2026-11-04T10:00:00.000Z';

function newFact(repositoryId: string, patch: Partial<NewKnownFact> = {}): NewKnownFact {
  return {
    repositoryId,
    functionalArea: 'migrations',
    factKey: 'deploy-md-1a2b3c4d',
    statement: 'A failed migration refuses every later deploy with P3009.',
    source: {
      path: '_docs/deploy.md',
      line: 448,
      section: 'A failed migration',
      quote: 'refuses with **P3009**',
    },
    origin: {
      changeRequestId: randomUUID(),
      claimId: 'k01',
      claimStatement: 'it re-applies on restart',
    },
    status: 'proposed',
    decidedBy: null,
    decidedAt: null,
    retirement: null,
    handoff: NO_HANDOFF,
    createdAt: AT,
    updatedAt: AT,
    ...patch,
  };
}

function ids(list: readonly { id: string }[]): string[] {
  return list.map((fact) => fact.id);
}

export function describeKnownFactStoreContract(
  name: string,
  makeStore: () => Promise<IKnownFactStore>,
): void {
  describe(`IKnownFactStore contract — ${name}`, () => {
    it('stores a fact once per identity, the first one kept', async () => {
      const store = await makeStore();
      const repositoryId = randomUUID();
      const first = await store.insertIfAbsent(newFact(repositoryId));
      const again = await store.insertIfAbsent(newFact(repositoryId, { statement: 'Other.' }));
      expect(first.created).toBe(true);
      expect(again).toEqual({ fact: first.fact, created: false });
      expect(first.fact).toMatchObject({ version: 1, statement: newFact(repositoryId).statement });
      expect(await store.byIdentity(first.fact)).toEqual(first.fact);
      expect(await store.byId(first.fact.id)).toEqual(first.fact);
      expect(await store.byId(randomUUID())).toBeNull();
    });

    it('reads back every part as written', async () => {
      const store = await makeStore();
      const repositoryId = randomUUID();
      const written = newFact(repositoryId);
      const { fact } = await store.insertIfAbsent(written);
      expect(fact).toEqual({ ...written, id: fact.id, version: 1 });
    });

    it('lists by repository, origin, status, flag, holder and handoff state, oldest first', async () => {
      const store = await makeStore();
      const repositoryId = randomUUID();
      const holder = randomUUID();
      const flagger = randomUUID();
      const a = (await store.insertIfAbsent(newFact(repositoryId, { factKey: 'a' }))).fact;
      const b = (
        await store.insertIfAbsent(
          newFact(repositoryId, {
            factKey: 'b',
            status: 'accepted',
            createdAt: '2026-11-04T10:00:01.000Z',
            handoff: { ...NO_HANDOFF, state: 'claimed', changeRequestId: holder, claims: 1 },
          }),
        )
      ).fact;
      const c = (
        await store.insertIfAbsent(
          newFact(repositoryId, {
            factKey: 'c',
            status: 'retirement_flagged',
            createdAt: '2026-11-04T10:00:02.000Z',
            retirement: {
              flaggedAt: AT,
              changeRequestId: flagger,
              reason: 'its source no longer says it',
              evidence: { path: '_docs/deploy.md', found: 'gone' },
            },
          }),
        )
      ).fact;
      await store.insertIfAbsent(newFact(randomUUID(), { factKey: 'other-repo' }));
      expect(ids(await store.list({ repositoryId }))).toEqual([a.id, b.id, c.id]);
      expect(ids(await store.list({ repositoryId, statuses: ['accepted'] }))).toEqual([b.id]);
      expect(ids(await store.list({ originChangeRequestId: a.origin.changeRequestId }))).toEqual([
        a.id,
      ]);
      expect(ids(await store.list({ flaggedByChangeRequestId: flagger }))).toEqual([c.id]);
      expect(ids(await store.list({ claimedBy: holder }))).toEqual([b.id]);
      expect(ids(await store.list({ repositoryId, handoffStates: ['none'] }))).toEqual([
        a.id,
        c.id,
      ]);
    });

    it('replaces only the version it was read at, and bumps it', async () => {
      const store = await makeStore();
      const { fact } = await store.insertIfAbsent(newFact(randomUUID()));
      const accepted = {
        ...fact,
        status: 'accepted' as const,
        decidedBy: 'auth0|ann',
        decidedAt: '2026-11-04T10:05:00.000Z',
        updatedAt: '2026-11-04T10:05:00.000Z',
      };
      expect(await store.replace(accepted, fact.version)).toBe(true);
      expect(await store.byId(fact.id)).toEqual({ ...accepted, version: fact.version + 1 });
      // A second writer that read version 1 lost.
      expect(await store.replace({ ...fact, status: 'declined' }, fact.version)).toBe(false);
      expect((await store.byId(fact.id))?.status).toBe('accepted');
    });

    it('clears a retirement on replace', async () => {
      const store = await makeStore();
      const { fact } = await store.insertIfAbsent(
        newFact(randomUUID(), {
          status: 'retirement_flagged',
          retirement: {
            flaggedAt: AT,
            changeRequestId: null,
            reason: 'gone',
            evidence: { path: '_docs/deploy.md', found: 'gone' },
          },
        }),
      );
      expect(await store.replace({ ...fact, status: 'accepted', retirement: null }, 1)).toBe(true);
      expect((await store.byId(fact.id))?.retirement).toBeNull();
    });

    it('refuses a replace onto another fact’s identity', async () => {
      const store = await makeStore();
      const repositoryId = randomUUID();
      await store.insertIfAbsent(newFact(repositoryId, { functionalArea: 'database' }));
      const { fact } = await store.insertIfAbsent(newFact(repositoryId));
      await expect(
        store.replace({ ...fact, functionalArea: 'database' }, fact.version),
      ).rejects.toBeInstanceOf(KnownFactIdentityTakenError);
    });
  });
}
