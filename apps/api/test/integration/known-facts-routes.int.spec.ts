// The known facts on the change request page (verified-review-cycle 10.1, 10.3):
// `GET /api/known-facts?changeRequestId=` lists the facts a change request's refuted claims
// proposed and those its runs flagged; a person accepts or declines a proposed one
// (`POST /:id/decision`, its statement and area corrected or as proposed) and retires or keeps a
// flagged one (`POST /:id/retirement`). A System is refused; a decision the fact's state does not
// allow is a 409. Against the integration harness, with the in-memory known-fact store.

import { knownFactResponseSchema, knownFactsResponseSchema } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { NO_HANDOFF } from '../../src/governance/core/known-facts/transitions.js';
import { InMemoryKnownFactStore } from '../../src/governance/core/ports/__fakes__/InMemoryKnownFactStore.js';
import {
  registerKnownFactStore,
  resetKnownFactStore,
} from '../../src/governance/core/ports/KnownFacts.port.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';

import { closeEditors, editorOf } from '../_helpers/editor-session.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const PERSON = { 'x-test-user': 'ada@example.com' };
const SYSTEM = { 'x-test-user': 'ops-client@clients' };
const AT = '2026-11-04T10:00:00.000Z';

describe('/api/known-facts', () => {
  let h: TestHarness;
  let store: InMemoryKnownFactStore;
  let crId: string;

  async function seed(status: 'proposed' | 'retirement_flagged', key: string): Promise<string> {
    const { fact } = await store.insertIfAbsent({
      repositoryId: TEST_IDS.repositoryId,
      functionalArea: 'migrations',
      factKey: key,
      statement: 'A failed migration refuses every later deploy with P3009.',
      source: { path: '_docs/deploy.md', line: 448, quote: 'refuses with **P3009**' },
      origin: { changeRequestId: crId, claimId: 'k01', claimStatement: 'it re-applies' },
      status,
      decidedBy: null,
      decidedAt: null,
      retirement:
        status === 'retirement_flagged'
          ? {
              flaggedAt: AT,
              changeRequestId: crId,
              reason: 'its source no longer says it',
              evidence: { path: '_docs/deploy.md', found: 'the quote is nowhere' },
            }
          : null,
      handoff: NO_HANDOFF,
      createdAt: AT,
      updatedAt: AT,
    });
    return fact.id;
  }

  beforeEach(async () => {
    h = buildTestApp();
    store = new InMemoryKnownFactStore();
    registerKnownFactStore(store);
    crId = (
      await createCrWithBranch(
        { repositoryId: TEST_IDS.repositoryId, title: 'Trace usage', requirements: '# r\n' },
        'tester',
      )
    ).id;
  });

  afterEach(async () => {
    await closeEditors();
    resetKnownFactStore();
    resetAllPorts();
  });

  it('lists the change request’s facts, with the document each is written to', async () => {
    const id = await seed('proposed', 'deploy-md-1a2b3c4d');
    const res = await request(h.app)
      .get('/api/known-facts')
      .query({ changeRequestId: crId })
      .set(PERSON);
    expect(res.status).toBe(200);
    const facts = knownFactsResponseSchema.parse(res.body).data;
    expect(facts.map((fact) => [fact.id, fact.status, fact.documentPath])).toEqual([
      [id, 'proposed', '_rogo/facts/migrations.md'],
    ]);
  });

  it('a person accepts a proposed fact, its statement corrected; the file is owed it', async () => {
    const id = await seed('proposed', 'deploy-md-1a2b3c4d');
    const res = await request(h.app)
      .post(`/api/known-facts/${id}/decision`)
      .set(PERSON)
      .send({ decision: 'accept', statement: 'A failed migration is never re-applied.' });
    expect(res.status).toBe(200);
    expect(knownFactResponseSchema.parse(res.body).data).toMatchObject({
      status: 'accepted',
      statement: 'A failed migration is never re-applied.',
      decidedBy: expect.any(String),
      handoff: { state: 'pending' },
    });
    // Deciding it again the other way is refused.
    const again = await request(h.app)
      .post(`/api/known-facts/${id}/decision`)
      .set(PERSON)
      .send({ decision: 'decline' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('KNOWN_FACT_REFUSED');
  });

  it('a person retires a flagged fact, or keeps it', async () => {
    const retire = await seed('retirement_flagged', 'deploy-md-aaaa0001');
    const keep = await seed('retirement_flagged', 'deploy-md-aaaa0002');
    const retired = await request(h.app)
      .post(`/api/known-facts/${retire}/retirement`)
      .set(PERSON)
      .send({ decision: 'retire' });
    expect(knownFactResponseSchema.parse(retired.body).data.status).toBe('retired');
    const kept = await request(h.app)
      .post(`/api/known-facts/${keep}/retirement`)
      .set(PERSON)
      .send({ decision: 'keep' });
    expect(knownFactResponseSchema.parse(kept.body).data).toMatchObject({
      status: 'accepted',
      retirement: null,
    });
  });

  it('a session lists, accepts and retires them for the person', async () => {
    const editor = await editorOf(h, 'ada@example.com');
    const proposed = await seed('proposed', 'deploy-md-1a2b3c4d');
    const flagged = await seed('retirement_flagged', 'deploy-md-aaaa0001');
    await editor.ok('known_fact_decide', { knownFactId: proposed, decision: 'accept' });
    await editor.ok('known_fact_retire', { knownFactId: flagged, decision: 'retire' });
    const { facts } = await editor.ok('known_facts_list', { changeRequestId: crId });
    expect(facts).toMatchObject(
      expect.arrayContaining([
        expect.objectContaining({ id: proposed, status: 'accepted' }),
        expect.objectContaining({ id: flagged, status: 'retired' }),
      ]) as unknown[],
    );
    await editor.refused('known_fact_decide', { knownFactId: proposed, decision: 'decline' });
  });

  it('a System may not decide; an unknown fact is a 404; a bad body a 400', async () => {
    const id = await seed('proposed', 'deploy-md-1a2b3c4d');
    const system = await request(h.app)
      .post(`/api/known-facts/${id}/decision`)
      .set(SYSTEM)
      .send({ decision: 'accept' });
    expect(system.status).toBe(403);
    expect((await store.byId(id))?.status).toBe('proposed');
    const missing = await request(h.app)
      .post('/api/known-facts/00000000-0000-4000-8000-000000000999/decision')
      .set(PERSON)
      .send({ decision: 'accept' });
    expect(missing.status).toBe(404);
    const bad = await request(h.app)
      .post(`/api/known-facts/${id}/decision`)
      .set(PERSON)
      .send({ decision: 'maybe' });
    expect(bad.status).toBe(400);
  });
});
