import { installStoredCrFixture } from '../_helpers/projected-cr-fixture.js';
// What a bot may do (_plans/cr-retro/improvement-bot.md, Phase 3), over HTTP against the fakes: a
// System gets a completed CR's automatic retrospective rather than a second one, and runs one by
// hand on a failed CR; lists and reads every work item of its customer and none of another's; and
// records a person's decision on a finding it proposed on — an accept linked to the work item it
// filed, attributed `<approvedBy> via <system>`, and a "not now" that refuses its next proposal.
// Every refusal of rule.bot-files-only-on-approval is here.

import { randomUUID } from 'node:crypto';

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
const SYSTEM = { 'x-test-user': 'analyst-client@clients' };
const OTHER_SYSTEM = { 'x-test-user': 'analyst-two@clients' };
const ELSEWHERE = { 'x-test-user': 'else-client@clients' };
const OTHER_CUSTOMER = '00000000-0000-4000-8000-00000000bb01';

function first<T>(values: Iterable<T>): T {
  const [value] = values;
  if (value === undefined) throw new Error('the harness seeds one of each');
  return value;
}

describe('what a bot may do', () => {
  let h: TestHarness;
  let rig: RetrospectivesRig;
  let customerId: string;
  let clientId: string;
  let crId: string;

  function setStatus(status: string): void {
    const cr = h.store.changeRequests.get(crId);
    if (cr === undefined) throw new Error('the CR');
    h.store.changeRequests.set(crId, { ...cr, status });
    installStoredCrFixture(h.store, crId);
  }

  beforeEach(async () => {
    h = buildTestApp();
    const customer = first(h.store.customers.values());
    customerId = customer.id;
    clientId = customer.clientId;
    for (const [name, auth0ClientId, customer_] of [
      ['Analyst', 'analyst-client', customerId],
      ['Analyst two', 'analyst-two', customerId],
      ['Elsewhere', 'else-client', OTHER_CUSTOMER],
    ] as const) {
      await h.systems.add({ name, auth0ClientId, customerId: customer_, createdBy: 'ops' });
    }
    crId = (
      await createCrWithBranch(
        { repositoryId: TEST_IDS.repositoryId, title: 'Add a ledger', requirements: '# r\n' },
        'tester',
      )
    ).id;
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

  // ── 3.1 a System runs a retrospective ──

  const runAs = (
    who: Record<string, string>,
    typeId = WORKFLOW_IMPROVEMENT,
    customer = customerId,
  ) =>
    request(h.app)
      .post('/api/run-retrospectives')
      .set(who)
      .send({ customerId: customer, changeRequestId: crId, typeId });

  it('gets a completed CR’s automatic retrospective rather than a second one', async () => {
    setStatus('completed');
    const firstRun = await runAs(SYSTEM);
    expect(firstRun.status).toBe(200);
    expect(firstRun.body.data).toMatchObject({
      changeRequestId: crId,
      typeId: WORKFLOW_IMPROVEMENT,
      trigger: 'auto',
      requestedBy: { kind: 'service' },
    });
    const again = await runAs(SYSTEM);
    expect(again.status).toBe(200);
    expect(again.body.data.id).toBe(firstRun.body.data.id);
    // The seal's consumer coming later queues nothing new.
    const automatic = await rig.store.ofChangeRequest(crId);
    expect(automatic.filter((r) => r.typeId === WORKFLOW_IMPROVEMENT)).toHaveLength(1);
  });

  it('runs one by hand on a failed CR, requested by the System', async () => {
    setStatus('failed');
    const ran = await runAs(SYSTEM, COST);
    expect(ran.status).toBe(201);
    expect(ran.body.data).toMatchObject({
      trigger: 'manual',
      requestedBy: { kind: 'system' },
      typeId: COST,
    });
  });

  it('is refused another customer’s CR, and a person is told it is a System’s route', async () => {
    setStatus('completed');
    const outside = await runAs(ELSEWHERE, WORKFLOW_IMPROVEMENT, OTHER_CUSTOMER);
    expect(outside.status).toBe(403);
    expect(outside.body.error.code).toBe('OUTSIDE_CUSTOMER');
    const named = await runAs(SYSTEM, WORKFLOW_IMPROVEMENT, OTHER_CUSTOMER);
    expect(named.status).toBe(403);
    const person = await runAs(PERSON);
    expect(person.status).toBe(403);
    expect(person.body.error.code).toBe('SYSTEMS_ONLY');
  });

  // ── 3.2 its customer's work items ──

  async function fileAsPerson(title: string, customer = customerId, client = clientId) {
    const res = await request(h.app)
      .post('/api/work-items')
      .set(PERSON)
      .send({
        kind: 'tech_debt',
        customerId: customer,
        clientId: client,
        title,
        description: 'It costs a failed attempt per CR.',
        cost: 'A failed attempt per CR',
        proposedFix: 'Raise the cap',
        foundIn: 'CR-1',
        status: 'todo',
        projectIds: [TEST_IDS.projectId],
      });
    expect(res.status).toBe(201);
    return res.body.data as { id: string; displayNumber: string };
  }

  it('lists and reads every work item of its customer, whoever filed it', async () => {
    const persons = await fileAsPerson('Raise the developer’s turn cap');
    const list = await request(h.app)
      .get('/api/work-items')
      .query({ customerId, kind: 'tech_debt' })
      .set(SYSTEM);
    expect(list.status).toBe(200);
    expect(list.body.data.map((r: { id: string }) => r.id)).toContain(persons.id);
    const read = await request(h.app)
      .get(`/api/work-items/${persons.id}`)
      .query({ customerId })
      .set(SYSTEM);
    expect(read.status).toBe(200);
    expect(read.body.data.title).toBe('Raise the developer’s turn cap');

    const outside = await request(h.app)
      .get('/api/work-items')
      .query({ customerId: OTHER_CUSTOMER })
      .set(SYSTEM);
    expect(outside.status).toBe(403);
    expect(outside.body.error.code).toBe('OUTSIDE_CUSTOMER');
  });

  // ── 3.3 a person's decision through a bot ──

  // A finished retrospective of the CR with one finding, written straight into the stores.
  async function aFinding(): Promise<{ findingId: string; retrospectiveId: string }> {
    const retrospective = await rig.store.create({
      id: randomUUID(),
      changeRequestId: crId,
      customerId,
      repositoryId: TEST_IDS.repositoryId,
      recordId: randomUUID(),
      typeId: WORKFLOW_IMPROVEMENT,
      trigger: 'manual',
      requestedBy: { kind: 'person', id: 'ada@example.com' },
      note: null,
      onSnapshot: false,
    });
    if (retrospective === null) throw new Error('created');
    const analysisId = randomUUID();
    await rig.analyses.create({
      id: analysisId,
      asker: { kind: 'service', name: 'run-retrospectives', customerId },
      customerId,
      changeRequestId: crId,
      conversationId: null,
      scopeRequest: { recordIds: [retrospective.recordId] },
      recordIds: [retrospective.recordId],
      analyst: 'model',
      checks: null,
      kind: WORKFLOW_IMPROVEMENT,
      question: 'q',
      state: 'running',
    });
    const findingId = randomUUID();
    await rig.analyses.add([
      {
        id: findingId,
        analysisId,
        recordId: retrospective.recordId,
        source: 'model',
        checkOrKind: WORKFLOW_IMPROVEMENT,
        step: 'developer',
        category: 'failed_attempt',
        target: 'target_documents',
        key: 'max-turns',
        severity: 'major',
        title: 'The developer ran out of turns',
        suggestion: 'Raise the cap for this step',
        fingerprint: randomUUID().replaceAll('-', '').padEnd(64, '0'),
        evidence: [{ attempt: 'a1#1' }],
      },
    ]);
    await rig.analyses.end(analysisId, {
      state: 'answered',
      answerText: 'One step ran out of turns.',
      answer: null,
      evidence: [],
    });
    await rig.store.link(retrospective.id, { checksAnalysisId: null, analysisId });
    return { findingId, retrospectiveId: retrospective.id };
  }

  const propose = (findingId: string, who = SYSTEM) =>
    request(h.app)
      .post(`/api/run-findings/${findingId}/proposals`)
      .set(who)
      .send({ customerId, rationale: 'Seen in three runs.', draft: { title: 'Raise the cap' } });

  const decide = (findingId: string, body: Record<string, unknown>, who = SYSTEM) =>
    request(h.app)
      .post(`/api/run-findings/${findingId}/decisions`)
      .set(who)
      .send({ customerId, ...body });

  async function findingOnPage(findingId: string) {
    const page = await request(h.app)
      .get(`/api/change-requests/${crId}/run-retrospectives`)
      .set(PERSON);
    const findings = (
      page.body.data.retrospectives as {
        findings: {
          id: string;
          decision: string | null;
          decidedBy: string | null;
          workItemId: string | null;
          workItemRef: string | null;
          filing: string | null;
        }[];
      }[]
    ).flatMap((r) => r.findings);
    return findings.find((f) => f.id === findingId);
  }

  it('a person proposal does not authorize a System to decide the finding', async () => {
    const { findingId } = await aFinding();
    await rig.decisions.propose(
      findingId,
      { kind: 'person_via_model', way: 'editor', sub: 'ada@example.com', client: 'codex' },
      'A person proposes',
      {},
    );
    const refused = await decide(findingId, { decision: 'not_now', approvedBy: 'ada' });
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('NOT_PROPOSED');
    expect(await rig.store.decisionsOf(findingId)).toEqual([]);
  });

  it('records an accept linked to the work item it filed, as the person via the bot', async () => {
    const { findingId } = await aFinding();
    expect((await propose(findingId)).status).toBe(201);
    const filed = await request(h.app)
      .post('/api/work-items')
      .set(SYSTEM)
      .send({
        kind: 'tech_debt',
        customerId,
        title: 'Raise the developer’s turn cap',
        description: 'It costs a failed attempt per CR.',
        cost: 'A failed attempt per CR',
        proposedFix: 'Raise the cap',
        foundIn: 'CR-1',
        status: 'todo',
        projectIds: [TEST_IDS.projectId],
      });
    expect(filed.status).toBe(201);
    const accepted = await decide(findingId, {
      decision: 'accepted',
      approvedBy: 'telegram:@operator',
      workItemId: filed.body.data.id,
    });
    expect(accepted.status).toBe(201);
    expect(accepted.body.data).toMatchObject({
      decision: 'accepted',
      decidedBy: 'telegram:@operator via Analyst',
      workItemId: filed.body.data.id,
      workItemRef: filed.body.data.displayNumber,
      filed: true,
    });
    expect(await findingOnPage(findingId)).toMatchObject({
      decision: 'accepted',
      decidedBy: 'telegram:@operator via Analyst',
      workItemId: filed.body.data.id,
      filing: 'filed',
    });
    // Nothing else was filed: TechDebtFiler never runs for a System.
    expect([...h.workItems.items.values()]).toHaveLength(1);
    expect(rig.published.filter((e) => e.type === 'cr.finding.decided')).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({ decision: 'accepted', workItemId: filed.body.data.id }),
      }),
    ]);
    // One accept per finding.
    const second = await decide(findingId, {
      decision: 'accepted',
      approvedBy: 'telegram:@operator',
      workItemId: filed.body.data.id,
    });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('ALREADY_ACCEPTED');
  });

  it('records a "not now" that refuses its next proposal', async () => {
    const { findingId } = await aFinding();
    await propose(findingId);
    const notNow = await decide(findingId, {
      decision: 'not_now',
      approvedBy: 'telegram:@operator',
    });
    expect(notNow.status).toBe(201);
    expect(notNow.body.data).toMatchObject({ decision: 'not_now', workItemId: null });
    const next = await propose(findingId);
    expect(next.status).toBe(409);
    expect(next.body.error.code).toBe('DECIDED_NOT_NOW');
  });

  it('refuses a decision with no approver, one not proposed on, and an accept with no item of the customer', async () => {
    const { findingId } = await aFinding();
    const noApprover = await decide(findingId, { decision: 'not_now' });
    expect(noApprover.status).toBe(400);
    const notProposed = await decide(findingId, { decision: 'not_now', approvedBy: 'op' });
    expect(notProposed.status).toBe(403);
    expect(notProposed.body.error.code).toBe('NOT_PROPOSED');

    await propose(findingId);
    const otherBot = await decide(
      findingId,
      { decision: 'not_now', approvedBy: 'op' },
      OTHER_SYSTEM,
    );
    expect(otherBot.status).toBe(403);
    expect(otherBot.body.error.code).toBe('NOT_PROPOSED');
    const noItem = await decide(findingId, { decision: 'accepted', approvedBy: 'op' });
    expect(noItem.status).toBe(400);
    const wrongItem = await decide(findingId, {
      decision: 'accepted',
      approvedBy: 'op',
      workItemId: randomUUID(),
    });
    expect(wrongItem.status).toBe(422);
    expect(wrongItem.body.error.code).toBe('WORK_ITEM_NOT_FOUND');
    const outside = await decide(
      findingId,
      { decision: 'not_now', approvedBy: 'op', customerId: OTHER_CUSTOMER },
      ELSEWHERE,
    );
    expect(outside.status).toBe(403);
    expect(outside.body.error.code).toBe('OUTSIDE_CUSTOMER');
    const person = await decide(findingId, { decision: 'not_now', approvedBy: 'op' }, PERSON);
    expect(person.status).toBe(403);
    expect(person.body.error.code).toBe('SYSTEMS_ONLY');
    // Nothing was decided.
    expect((await findingOnPage(findingId))?.decision).toBeNull();
  });
});
