// Known facts across change requests (verified-review-cycle 10.0–10.3), on the one service over
// the in-memory store: a fact proposed and accepted on one change request (CR-14) is delivered to
// the next (CR-15) before its file lands — as a document of its area and as the data a `doc_fact`
// claim is checked against —, is handed to the change request that writes `_rogo/facts/<area>.md`,
// survives that change request's cancellation (released, then claimed and written by the next,
// byte for byte), is acknowledged once merged and owed nothing after; and an accepted fact whose
// source stops saying it is flagged for retirement, not delivered, and taken out of the file once
// a person retires it.

import { beforeEach, describe, expect, it } from 'vitest';
import {
  knownFactTextsOf,
  withFactDocuments,
} from '../../../src/governance/core/known-facts/delivery.js';
import { parseFactDocument } from '../../../src/governance/core/known-facts/document.js';
import { factDocumentPath } from '../../../src/governance/core/known-facts/fact.js';
import type { Refutation } from '../../../src/governance/core/known-facts/proposal.js';
import {
  type CrHandoffStanding,
  KnownFactRefusedError,
  KnownFactsService,
} from '../../../src/governance/core/known-facts/service.js';
import { InMemoryKnownFactStore } from '../../../src/governance/core/ports/__fakes__/InMemoryKnownFactStore.js';
import { checkClaim } from '../../../src/shared/core/domain/citation/index.js';

const REPO = 'repo-rogo';
const DEPLOY = `# Deploy

### A failed migration

A migration that fails is recorded as failed in \`_prisma_migrations\`, and from then on every
\`prisma migrate deploy\` refuses with **P3009** — so every api start fails the same way, and
restarting the container does not recover it.
`;
const PERSON = { kind: 'person' as const, userId: 'auth0|ann' };
const FACTS_FILE = factDocumentPath('migrations');

// CR-14's refuted claim, as the submit gate refuted it.
function cr14Refutation(): Refutation {
  const claim = {
    id: 'cr14-k01',
    kind: 'doc_fact',
    statement: 'A crash rolls the migration back, and the next container start runs it again',
    subject: { path: '_docs/deploy.md', symbol: 'A failed migration' },
    locators: [],
    expected: 'the next container start runs it again',
  };
  const check = checkClaim(claim, {
    files: new Map([['_docs/deploy.md', { read: 'ok', content: DEPLOY }]]),
  });
  if (check.outcome !== 'refuted') throw new Error('CR-14’s claim should be refuted');
  return { claim, evidence: check.evidence };
}

class FakeChangeRequests {
  readonly standings = new Map<string, CrHandoffStanding>();
  readonly numbers = new Map([
    ['cr-14', 14],
    ['cr-15', 15],
    ['cr-16', 16],
    ['cr-17', 17],
    ['cr-20', 20],
    ['cr-21', 21],
  ]);

  describe(changeRequestId: string) {
    const crNumber = this.numbers.get(changeRequestId);
    return Promise.resolve(crNumber === undefined ? null : { repositoryId: REPO, crNumber });
  }

  standing(changeRequestId: string): Promise<CrHandoffStanding> {
    return Promise.resolve(this.standings.get(changeRequestId) ?? { state: 'open' });
  }
}

let store: InMemoryKnownFactStore;
let crs: FakeChangeRequests;
let service: KnownFactsService;
let tick = 0;

beforeEach(() => {
  store = new InMemoryKnownFactStore();
  crs = new FakeChangeRequests();
  tick = 0;
  service = new KnownFactsService({
    store,
    changeRequests: crs,
    clock: () => new Date(Date.UTC(2026, 10, 4, 10, 0, tick++)),
  });
});

// A worktree as the service reads it: its files, by path.
function worktree(files: Readonly<Record<string, string>>) {
  const byPath = new Map(Object.entries(files));
  return (relPath: string): Promise<string | null> => Promise.resolve(byPath.get(relPath) ?? null);
}

async function acceptedOnCr14() {
  const [proposed] = await service.propose({
    changeRequestId: 'cr-14',
    repositoryId: REPO,
    activityRecordId: 'rec-14',
    activityType: 'detailed_design',
    refutations: [cr14Refutation()],
    areasOf: () => ['migrations'],
  });
  if (proposed === undefined) throw new Error('CR-14 proposed no fact');
  return await service.decide(proposed.id, PERSON, { decision: 'accept' });
}

const MIGRATIONS = new Set(['migrations', 'database']);

describe('one fact across change requests: acceptance, delivery, handoff, persistence', () => {
  it('CR-14 proposes it once, and the person accepts it on CR-14’s page', async () => {
    const accepted = await acceptedOnCr14();
    expect(accepted).toMatchObject({
      status: 'accepted',
      functionalArea: 'migrations',
      origin: { changeRequestId: 'cr-14', claimId: 'cr14-k01', activityType: 'detailed_design' },
      handoff: { state: 'pending' },
    });
    // The same refutation again (a retried submit) proposes nothing new.
    await service.propose({
      changeRequestId: 'cr-14',
      repositoryId: REPO,
      refutations: [cr14Refutation()],
      areasOf: () => ['migrations'],
    });
    expect(await store.list({ repositoryId: REPO })).toHaveLength(1);
    expect((await service.forChangeRequest('cr-14')).map((f) => f.id)).toEqual([accepted.id]);
  });

  it('CR-15 is delivered it before its file lands: a document of its area, and doc_fact data', async () => {
    const accepted = await acceptedOnCr14();
    const run = await service.forRun({
      changeRequestId: 'cr-15',
      repositoryId: REPO,
      read: worktree({ '_docs/deploy.md': DEPLOY }),
    });
    expect(run.delivered.map((f) => f.id)).toEqual([accepted.id]);
    expect(run.flagged).toEqual([]);

    const index = await withFactDocuments(
      { documents: [], warnings: [] },
      run.delivered,
      run.owned,
    );
    expect(index.documents.map((doc) => [doc.id, doc.kind, doc.functionalAreas])).toEqual([
      ['known-facts.migrations', 'reference', ['migrations']],
    ]);
    expect(index.documents[0]?.body).toContain(accepted.statement);

    // CR-15's claim on the fact, before `_rogo/facts/migrations.md` exists in its worktree.
    const knownFacts = knownFactTextsOf(run.delivered);
    const wrong = checkClaim(
      {
        kind: 'doc_fact',
        subject: { path: FACTS_FILE, symbol: accepted.factKey },
        expected: 'the next container start re-applies it from the `_prisma_migrations` ledger',
      },
      { files: new Map([[FACTS_FILE, { read: 'absent' }]]), knownFacts },
    );
    expect(wrong).toMatchObject({
      outcome: 'refuted',
      evidence: {
        path: FACTS_FILE,
        found: expect.stringContaining(`the quote is not in known fact ${accepted.factKey}`),
      },
    });
    const right = checkClaim(
      {
        kind: 'doc_fact',
        subject: { path: FACTS_FILE, symbol: accepted.factKey },
        expected: 'restarting the container does not recover it',
      },
      { files: new Map([[FACTS_FILE, { read: 'absent' }]]), knownFacts },
    );
    expect(right).toMatchObject({ outcome: 'holds' });
  });

  it('CR-15 writes the file on approval, CR-15 is cancelled, CR-16 writes it again, CR-16 merges', async () => {
    const accepted = await acceptedOnCr14();

    // CR-15's approved design review writes it on its branch; its retry writes the same bytes.
    const first = await service.handOff({
      changeRequestId: 'cr-15',
      areas: MIGRATIONS,
      readFile: worktree({}),
    });
    expect(first.artifacts.map((a) => a.relativePath)).toEqual([FACTS_FILE]);
    expect(parseFactDocument(first.artifacts[0]?.content ?? '')).toEqual([
      expect.objectContaining({
        key: accepted.factKey,
        statement: accepted.statement,
        acceptedOn: 'CR-14',
      }),
    ]);
    const retry = await service.handOff({
      changeRequestId: 'cr-15',
      areas: MIGRATIONS,
      readFile: worktree({ [FACTS_FILE]: first.artifacts[0]?.content ?? '' }),
    });
    expect(retry.artifacts).toEqual(first.artifacts);
    expect((await service.byId(accepted.id)).handoff).toMatchObject({
      state: 'claimed',
      changeRequestId: 'cr-15',
      claims: 1,
    });

    // While CR-15 is open, CR-16 touching the area leaves the file to it.
    const meanwhile = await service.handOff({
      changeRequestId: 'cr-16',
      areas: MIGRATIONS,
      readFile: worktree({}),
    });
    expect(meanwhile).toEqual({ artifacts: [], written: [], held: ['migrations'] });

    // CR-15 is cancelled: the write is released and CR-16 claims and writes it, byte for byte.
    crs.standings.set('cr-15', { state: 'ended' });
    const second = await service.handOff({
      changeRequestId: 'cr-16',
      areas: MIGRATIONS,
      readFile: worktree({}),
    });
    expect(second.artifacts).toEqual(first.artifacts);
    expect((await service.byId(accepted.id)).handoff).toMatchObject({
      state: 'claimed',
      changeRequestId: 'cr-16',
      claims: 2,
    });

    // CR-16 merges: acknowledged once, persisted with the merge; nothing is owed after.
    crs.standings.set('cr-16', { state: 'merged', sha: 'c0ffee' });
    expect(await service.reconcile(REPO)).toEqual({ acknowledged: 1, released: 0 });
    expect(await service.reconcile(REPO)).toEqual({ acknowledged: 0, released: 0 });
    expect((await service.byId(accepted.id)).handoff).toMatchObject({
      state: 'persisted',
      changeRequestId: 'cr-16',
      persistedSha: 'c0ffee',
      inFile: true,
    });
    const after = await service.handOff({
      changeRequestId: 'cr-17',
      areas: MIGRATIONS,
      readFile: worktree({ [FACTS_FILE]: first.artifacts[0]?.content ?? '' }),
    });
    expect(after.artifacts).toEqual([]);
  });

  it('once it landed, a run is delivered the store’s copy of the file — once', async () => {
    await acceptedOnCr14();
    const written = await service.handOff({
      changeRequestId: 'cr-15',
      areas: MIGRATIONS,
      readFile: worktree({}),
    });
    crs.standings.set('cr-15', { state: 'merged', sha: 'abc' });
    await service.reconcile(REPO);
    const landedText = written.artifacts[0]?.content ?? '';
    const run = await service.forRun({
      changeRequestId: 'cr-17',
      repositoryId: REPO,
      read: worktree({ '_docs/deploy.md': DEPLOY, [FACTS_FILE]: landedText }),
    });
    const landedDoc = (
      await withFactDocuments({ documents: [], warnings: [] }, run.delivered, run.owned)
    ).documents[0];
    if (landedDoc === undefined) throw new Error('no facts document');
    const index = await withFactDocuments(
      { documents: [{ ...landedDoc }], warnings: [] },
      run.delivered,
      run.owned,
    );
    expect(index.documents.map((doc) => doc.id)).toEqual(['known-facts.migrations']);
    expect(parseFactDocument(index.documents[0]?.body ?? '')).toHaveLength(1);
  });

  it('a change request touching no area of a fact writes nothing, and an unclassified one neither', async () => {
    await acceptedOnCr14();
    expect(
      (
        await service.handOff({
          changeRequestId: 'cr-15',
          areas: new Set(['web']),
          readFile: worktree({}),
        })
      ).artifacts,
    ).toEqual([]);
    expect(
      (await service.handOff({ changeRequestId: 'cr-15', areas: null, readFile: worktree({}) }))
        .artifacts,
    ).toEqual([]);
  });

  it('a declined fact is never delivered nor written', async () => {
    const [proposed] = await service.propose({
      changeRequestId: 'cr-14',
      repositoryId: REPO,
      refutations: [cr14Refutation()],
      areasOf: () => ['migrations'],
    });
    if (proposed === undefined) throw new Error('no proposal');
    await service.decide(proposed.id, PERSON, { decision: 'decline' });
    const run = await service.forRun({
      changeRequestId: 'cr-15',
      repositoryId: REPO,
      read: worktree({ '_docs/deploy.md': DEPLOY }),
    });
    expect(run.delivered).toEqual([]);
    expect(
      (
        await service.handOff({
          changeRequestId: 'cr-15',
          areas: MIGRATIONS,
          readFile: worktree({}),
        })
      ).artifacts,
    ).toEqual([]);
    await expect(
      service.decide(proposed.id, PERSON, { decision: 'accept' }),
    ).rejects.toBeInstanceOf(KnownFactRefusedError);
  });
});

describe('retirement: a fact its own source no longer says (10.3)', () => {
  it('is flagged by the run that finds it, not delivered, and removed from the file once retired', async () => {
    const accepted = await acceptedOnCr14();
    const written = await service.handOff({
      changeRequestId: 'cr-15',
      areas: MIGRATIONS,
      readFile: worktree({}),
    });
    crs.standings.set('cr-15', { state: 'merged', sha: 'abc' });
    await service.reconcile(REPO);
    const landed = written.artifacts[0]?.content ?? '';

    const edited = DEPLOY.replace('refuses with **P3009**', 'retries on the next start');
    const run = await service.forRun({
      changeRequestId: 'cr-20',
      repositoryId: REPO,
      read: worktree({ '_docs/deploy.md': edited, [FACTS_FILE]: landed }),
    });
    expect(run.delivered).toEqual([]);
    expect(run.flagged.map((fact) => [fact.id, fact.status])).toEqual([
      [accepted.id, 'retirement_flagged'],
    ]);
    expect(run.flagged[0]?.retirement).toMatchObject({
      changeRequestId: 'cr-20',
      evidence: { path: '_docs/deploy.md' },
    });
    // Flagged once: a second run finds it already flagged and keeps it out.
    expect(
      (
        await service.forRun({
          changeRequestId: 'cr-20',
          repositoryId: REPO,
          read: worktree({ '_docs/deploy.md': edited }),
        })
      ).delivered,
    ).toEqual([]);
    // Its landed copy is not delivered either.
    const index = await withFactDocuments(
      {
        documents: (
          await withFactDocuments(
            { documents: [], warnings: [] },
            [{ ...accepted, status: 'accepted' }],
            new Set(),
          )
        ).documents,
        warnings: [],
      },
      run.delivered,
      run.owned,
    );
    expect(index.documents).toEqual([]);

    // The person retires it on CR-20's page; the next change request in the area takes it out.
    expect((await service.forChangeRequest('cr-20')).map((f) => f.id)).toEqual([accepted.id]);
    const retired = await service.decideRetirement(accepted.id, PERSON, 'retire');
    expect(retired).toMatchObject({ status: 'retired', handoff: { state: 'pending' } });
    const removal = await service.handOff({
      changeRequestId: 'cr-21',
      areas: MIGRATIONS,
      readFile: worktree({ [FACTS_FILE]: landed }),
    });
    expect(removal.written).toEqual([
      { functionalArea: 'migrations', holds: [], removed: [accepted.factKey] },
    ]);
    expect(parseFactDocument(removal.artifacts[0]?.content ?? '')).toEqual([]);
  });

  it('kept by the person, it is delivered again', async () => {
    const accepted = await acceptedOnCr14();
    const edited = DEPLOY.replace('refuses with **P3009**', 'retries on the next start');
    await service.forRun({
      changeRequestId: 'cr-20',
      repositoryId: REPO,
      read: worktree({ '_docs/deploy.md': edited }),
    });
    await service.decideRetirement(accepted.id, PERSON, 'keep');
    const run = await service.forRun({
      changeRequestId: 'cr-21',
      repositoryId: REPO,
      read: worktree({ '_docs/deploy.md': DEPLOY }),
    });
    expect(run.delivered.map((fact) => fact.id)).toEqual([accepted.id]);
  });
});
