import { installStoredCrFixture } from '../_helpers/projected-cr-fixture.js';
// Run retrospectives over HTTP, against the fakes (_plans/cr-retro/run-retrospective-service.md):
// a CR's page and running a type by hand or from the offer (Phase 4).

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { COST } from '../../src/run-insights/core/run-retrospectives/types/cost.js';
import { WORKFLOW_IMPROVEMENT } from '../../src/run-insights/core/run-retrospectives/types/workflow-improvement.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { writeFixtureRecord } from '../_helpers/run-records.js';
import {
  type RetrospectivesRig,
  resetRetrospectivesRig,
  retrospectivesRig,
} from '../_helpers/run-retrospectives.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const PERSON = { 'x-test-user': 'ada@example.com' };
const SYSTEM = { 'x-test-user': 'pm-client@clients' };

function first<T>(values: Iterable<T>): T {
  const [value] = values;
  if (value === undefined) throw new Error('the harness seeds one of each');
  return value;
}

describe('a CR’s run retrospectives, for a person', () => {
  let h: TestHarness;
  let rig: RetrospectivesRig;
  let crId: string;
  let customerId: string;

  const page = () =>
    request(h.app).get(`/api/change-requests/${crId}/run-retrospectives`).set(PERSON);
  const run = (body: Record<string, unknown>, who = PERSON) =>
    request(h.app).post(`/api/change-requests/${crId}/run-retrospectives`).set(who).send(body);

  function setStatus(status: string): void {
    const cr = h.store.changeRequests.get(crId);
    if (cr === undefined) throw new Error('the CR');
    h.store.changeRequests.set(crId, { ...cr, status });
    installStoredCrFixture(h.store, crId);
  }

  beforeEach(async () => {
    h = buildTestApp();
    customerId = first(h.store.customers.values()).id;
    await h.systems.add({
      name: 'Postmortems',
      auth0ClientId: 'pm-client',
      customerId,
      createdBy: 'ops@example.com',
    });
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Add a ledger', requirements: '# r\n' },
      'tester',
    );
    crId = cr.id;
    rig = retrospectivesRig();
    await writeFixtureRecord(rig.records, {
      crId,
      customerId,
      repositoryId: TEST_IDS.repositoryId,
      attempts: [{ id: 'a1', activityType: 'developer' }],
    });
  });

  afterEach(() => {
    resetRetrospectivesRig();
    resetAllPorts();
  });

  it('shows the types and their trigger for the CR’s status, and the offer on a failed CR', async () => {
    setStatus('completed');
    const done = await page();
    expect(done.status).toBe(200);
    expect(done.body.data).toMatchObject({
      changeRequestId: crId,
      crStatus: 'completed',
      record: 'final',
      offer: [],
      retrospectives: [],
    });
    expect(
      done.body.data.types.map((t: { id: string; trigger: string }) => [t.id, t.trigger]),
    ).toEqual([
      [WORKFLOW_IMPROVEMENT, 'auto'],
      [COST, 'auto'],
    ]);
    setStatus('failed');
    expect((await page()).body.data.offer).toEqual([WORKFLOW_IMPROVEMENT, COST]);
  });

  it('runs a type by hand, with a note, and shows it running', async () => {
    setStatus('completed');
    const ran = await run({ typeId: COST, note: 'Why so many tokens?' });
    expect(ran.status).toBe(201);
    expect(ran.body.data).toMatchObject({
      changeRequestId: crId,
      typeId: COST,
      title: 'Cost',
      trigger: 'manual',
      requestedBy: { kind: 'person', id: 'ada@example.com' },
      note: 'Why so many tokens?',
      onSnapshot: false,
      state: 'running',
      findings: [],
      followUps: [],
    });
    expect(rig.launched).toEqual([ran.body.data.analysisId]);
    expect((await page()).body.data.retrospectives).toHaveLength(1);
  });

  it('refuses an offered run on a CR that does not offer it, an unknown type, and a System', async () => {
    setStatus('completed');
    const offered = await run({ typeId: COST, offered: true });
    expect(offered.status).toBe(409);
    expect(offered.body.error.code).toBe('NOT_OFFERED');
    const unknown = await run({ typeId: 'nope@1' });
    expect(unknown.status).toBe(422);
    const system = await run({ typeId: COST, customerId }, SYSTEM);
    expect(system.status).toBe(403);
    expect(system.body.error.code).toBe('SYSTEM_NOT_ALLOWED');
    expect(
      (await request(h.app).get(`/api/change-requests/${crId}/run-retrospectives`).set(SYSTEM))
        .status,
    ).toBe(403);
  });

  it('refuses a CR with no record', async () => {
    const other = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Old', requirements: '# r\n' },
      'tester',
    );
    const res = await request(h.app)
      .post(`/api/change-requests/${other.id}/run-retrospectives`)
      .set(PERSON)
      .send({ typeId: COST });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NO_RECORD');
    const shown = await request(h.app)
      .get(`/api/change-requests/${other.id}/run-retrospectives`)
      .set(PERSON);
    expect(shown.body.data.record).toBe('none');
  });
});

describe('a person’s follow-up question, over HTTP', () => {
  let h: TestHarness;
  let rig: RetrospectivesRig;
  let crId: string;

  beforeEach(async () => {
    h = buildTestApp();
    const customerId = first(h.store.customers.values()).id;
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Add a ledger', requirements: '# r\n' },
      'tester',
    );
    crId = cr.id;
    rig = retrospectivesRig();
    await writeFixtureRecord(rig.records, {
      crId,
      customerId,
      repositoryId: TEST_IDS.repositoryId,
      attempts: [{ id: 'a1', activityType: 'developer' }],
    });
  });

  afterEach(() => {
    resetRetrospectivesRig();
    resetAllPorts();
  });

  it('is refused on a retrospective of another CR, or one that has not finished', async () => {
    const ran = await request(h.app)
      .post(`/api/change-requests/${crId}/run-retrospectives`)
      .set(PERSON)
      .send({ typeId: COST });
    const retroId = (ran.body as { data: { id: string } }).data.id;
    const other = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Other', requirements: '# r\n' },
      'tester',
    );
    const wrong = await request(h.app)
      .post(`/api/change-requests/${other.id}/run-retrospectives/${retroId}/follow-ups`)
      .set(PERSON)
      .send({ question: 'Why?' });
    expect(wrong.status).toBe(404);
    const early = await request(h.app)
      .post(`/api/change-requests/${crId}/run-retrospectives/${retroId}/follow-ups`)
      .set(PERSON)
      .send({ question: 'Why?' });
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('NOT_FINISHED');
  });
});

describe('the bots’ routes', () => {
  let h: TestHarness;
  let rig: RetrospectivesRig;
  let customerId: string;
  let clock: number;
  const OTHER_CUSTOMER = '00000000-0000-4000-8000-00000000bb01';
  const OTHER_SYSTEM = { 'x-test-user': 'pm-other@clients' };

  // A finished cost retrospective of a new CR, with one finding.
  async function finished(): Promise<{ crId: string; retroId: string; findingId: string }> {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Add a ledger', requirements: '# r\n' },
      'tester',
    );
    h.store.changeRequests.set(cr.id, { ...cr, status: 'failed' });
    installStoredCrFixture(h.store, cr.id);
    await writeFixtureRecord(rig.records, {
      crId: cr.id,
      customerId,
      repositoryId: TEST_IDS.repositoryId,
      crStatus: 'failed',
      attempts: [{ id: 'a1', activityType: 'developer' }],
    });
    const r = await rig.service.request(cr.id, COST, { kind: 'person', id: 'ada' }, 'manual');
    const findingId = `00000000-0000-4000-8000-${String(clock).slice(-12).padStart(12, '0')}`;
    await rig.analyses.add([
      {
        id: findingId,
        analysisId: r.analysisId ?? '',
        recordId: r.recordId,
        source: 'model',
        checkOrKind: COST,
        category: 'failed_attempt',
        target: 'target_documents',
        key: 'max-turns',
        severity: 'major',
        title: 'The developer ran out of turns',
        fingerprint: 'c'.repeat(64),
        evidence: [{ attempt: 'a1#1' }],
      },
    ]);
    await rig.analyses.end(r.analysisId ?? '', {
      state: 'answered',
      answerText: 'One failed attempt.',
      answer: null,
      evidence: [],
    });
    await rig.reconciler.tick();
    return { crId: cr.id, retroId: r.id, findingId };
  }

  const feed = (after: number, limit = 2, who = SYSTEM, customer = customerId) =>
    request(h.app)
      .get('/api/run-retrospectives')
      .query({ customerId: customer, after, limit })
      .set(who);

  beforeEach(async () => {
    h = buildTestApp();
    customerId = first(h.store.customers.values()).id;
    await h.systems.add({
      name: 'Postmortems',
      auth0ClientId: 'pm-client',
      customerId,
      createdBy: 'ops',
    });
    await h.systems.add({
      name: 'Postmortems',
      auth0ClientId: 'pm-other',
      customerId: OTHER_CUSTOMER,
      createdBy: 'ops',
    });
    // Rows written a minute ago, so the feed's 5 s hold-back has passed.
    clock = Date.now() - 60_000;
    rig = retrospectivesRig({
      storeNow: () => {
        clock += 1;
        return new Date(clock);
      },
    });
  });

  afterEach(() => {
    resetRetrospectivesRig();
    resetAllPorts();
  });

  it('serves the feed after its cursor, across pages without gaps or repeats, decisions on old ones included', async () => {
    const a = await finished();
    const b = await finished();
    const c = await finished();
    const page1 = await feed(0);
    expect(page1.status).toBe(200);
    expect(
      page1.body.data.changes.map((x: { retrospectiveId: string }) => x.retrospectiveId),
    ).toEqual([a.retroId, b.retroId]);
    const page2 = await feed(page1.body.data.next as number);
    expect(page2.body.data.changes).toEqual([
      expect.objectContaining({
        retrospectiveId: c.retroId,
        changeRequestId: c.crId,
        change: 'finished',
      }),
    ]);
    const empty = await feed(page2.body.data.next as number);
    expect(empty.body.data).toEqual({ changes: [], next: page2.body.data.next });

    // A decision on the oldest retrospective is a new row after the cursor.
    await request(h.app)
      .post(`/api/run-findings/${a.findingId}/decision`)
      .set(PERSON)
      .send({ decision: 'not_now' });
    const later = await feed(page2.body.data.next as number);
    expect(later.body.data.changes).toEqual([
      expect.objectContaining({
        retrospectiveId: a.retroId,
        findingId: a.findingId,
        change: 'decided',
      }),
    ]);
  });

  it('serves a System its own customer only; a forged customerId is refused', async () => {
    const { retroId, findingId } = await finished();
    expect((await feed(0, 10, OTHER_SYSTEM, customerId)).status).toBe(403);
    expect((await feed(0, 10, OTHER_SYSTEM, OTHER_CUSTOMER)).body.data.changes).toEqual([]);

    const read = await request(h.app).get(`/api/run-retrospectives/${retroId}`).set(SYSTEM);
    expect(read.status).toBe(200);
    expect(read.body.data).toMatchObject({
      id: retroId,
      state: 'finished',
      synopsis: 'One failed attempt.',
    });
    expect(
      (await request(h.app).get(`/api/run-retrospectives/${retroId}`).set(OTHER_SYSTEM)).status,
    ).toBe(403);
    // Naming its own customer on another's resource is still refused: the owner is the row's.
    const forged = await request(h.app)
      .post(`/api/run-retrospectives/${retroId}/follow-ups`)
      .set(OTHER_SYSTEM)
      .send({ customerId: OTHER_CUSTOMER, question: 'Why?' });
    expect(forged.status).toBe(403);
    const forgedProposal = await request(h.app)
      .post(`/api/run-findings/${findingId}/proposals`)
      .set(OTHER_SYSTEM)
      .send({ customerId: OTHER_CUSTOMER, rationale: 'mine now' });
    expect(forgedProposal.status).toBe(403);
  });

  it('shows a person proposer and resolves a System proposer to its current name', async () => {
    const { retroId, findingId } = await finished();
    const proposed = await request(h.app)
      .post(`/api/run-findings/${findingId}/proposals`)
      .set(SYSTEM)
      .send({ customerId, rationale: 'System proposal', draft: {} });
    expect(proposed.status).toBe(201);
    expect(proposed.body.data.proposer).toMatchObject({ kind: 'system', name: 'Postmortems' });
    await rig.decisions.propose(
      findingId,
      { kind: 'person_via_model', way: 'editor', sub: 'ada@example.com', client: 'codex' },
      'Person proposal',
      {},
    );
    const read = await request(h.app).get(`/api/run-retrospectives/${retroId}`).set(SYSTEM);
    expect(read.status).toBe(200);
    expect(read.body.data.findings[0].proposals).toEqual([
      expect.objectContaining({
        proposer: expect.objectContaining({ kind: 'system', name: 'Postmortems' }),
      }),
      expect.objectContaining({ proposer: { kind: 'person', sub: 'ada@example.com' } }),
    ]);
  });

  it('a System asks, reads its answer by polling, and proposes', async () => {
    const { retroId, findingId } = await finished();
    const asked = await request(h.app)
      .post(`/api/run-retrospectives/${retroId}/follow-ups`)
      .set(SYSTEM)
      .send({ customerId, question: 'Was it the same in CR-11?' });
    expect(asked.status).toBe(202);
    expect(asked.body.data).toMatchObject({ seq: 1, conversationId: null, sessionKey: null });
    const polled = await request(h.app)
      .get(`/api/runs/questions/${asked.body.data.analysisId as string}`)
      .set(SYSTEM);
    expect(polled.status).toBe(200);
    expect(polled.body.data).toMatchObject({
      state: 'queued',
      question: 'Was it the same in CR-11?',
    });

    const proposed = await request(h.app)
      .post(`/api/run-findings/${findingId}/proposals`)
      .set(SYSTEM)
      .send({ customerId, rationale: 'Seen in three runs.', draft: { title: 'Raise the cap' } });
    expect(proposed.status).toBe(201);
    expect(proposed.body.data).toMatchObject({ findingId, draft: { title: 'Raise the cap' } });

    // A person is pointed at their own routes.
    const person = await request(h.app)
      .post(`/api/run-retrospectives/${retroId}/follow-ups`)
      .set(PERSON)
      .send({ question: 'Why?' });
    expect(person.status).toBe(403);
    expect(person.body.error.code).toBe('SYSTEMS_ONLY');
  });
});
