import { randomUUID } from 'node:crypto';
import { siteEventsReplySchema, siteIntakeReviewReplySchema } from '@rogo/site-api';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { getIntakeStore } from '../../src/change-requests/core/cr-intake/ports/IntakeStore.port.js';
import { getIntakeActions } from '../../src/change-requests/core/ports/IntakeActions.port.js';
import { OPERATOR, type SiteFixture, siteFixture } from '../_helpers/site.js';
import { resetAllPorts, TEST_IDS } from './_setup.js';

const { clientId, customerId, productId, projectId } = TEST_IDS;
const HOSTED_AGENT = '00000000-0000-4000-8000-000000000030';
const base = `/site/v1/products/${productId}`;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

type Headers = Record<string, string>;

let fixture: SiteFixture | undefined;

afterEach(async () => {
  await fixture?.h.intake.launcher.settled();
  fixture = undefined;
  resetAllPorts();
});

async function world(): Promise<SiteFixture> {
  fixture = await siteFixture();
  return fixture;
}

async function workItem(f: SiteFixture, projectIds: string[] = [projectId]): Promise<string> {
  const reply = await request(f.h.app).post('/api/work-items').set(OPERATOR).send({
    clientId,
    customerId,
    kind: 'request',
    title: 'Export invoices',
    description: 'Export every invoice.',
    acceptanceCriteria: 'The export holds every invoice',
    projectIds,
  });
  expect(reply.status, JSON.stringify(reply.body)).toBe(201);
  return (reply.body.data as { id: string }).id;
}

async function hosted(f: SiteFixture, workItemId: string): Promise<string> {
  const started = await request(f.h.app)
    .post('/api/dev/cr-intake/intakes')
    .set(OPERATOR)
    .send({
      customerId,
      workItemId,
      assignments: [
        { activityType: 'cr_intake', agentId: HOSTED_AGENT },
        { activityType: 'design_triage', agentId: TEST_IDS.nullAgentId },
      ],
    });
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  return (started.body.data as { id: string }).id;
}

async function reviews(f: SiteFixture, headers: Headers, id: string) {
  const reply = await request(f.app).get(`${base}/requests/${id}/review`).set(headers);
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  return siteIntakeReviewReplySchema.parse(reply.body).data.reviews;
}

async function cursor(f: SiteFixture, headers: Headers) {
  const reply = await request(f.app).get(`${base}/events?wait=0`).set(headers);
  return siteEventsReplySchema.parse(reply.body).data.cursor;
}

async function eventsAfter(f: SiteFixture, headers: Headers, after: string) {
  const reply = await request(f.app).get(`${base}/events?wait=0&after=${after}`).set(headers);
  return siteEventsReplySchema.parse(reply.body).data.events;
}

describe('GET /site/v1/products/{id}/requests/{id}/review', () => {
  it('shows a submitted proposal to every role that reads the request, in product words', async () => {
    const f = await world();
    const viewer = await f.person('vera@example.com', 'viewer');
    const id = await workItem(f);
    await getIntakeActions().start(customerId, id, 'system:ops');
    await f.h.intake.launcher.settled();

    const [review, ...rest] = await reviews(f, viewer.headers, id);
    expect(rest).toEqual([]);
    expect(review).toMatchObject({
      member: { id, title: 'Export invoices' },
      stage: { steps: ['Reading the code', 'Questions', 'Review', 'Approved'], current: 2 },
      intake: { state: 'submitted' },
      version: { number: 1, state: 'submitted' },
      verdict: { outcome: 'proceed' },
    });
    expect(review?.changeRequests).toHaveLength(1);
    expect(review?.changeRequests[0]).toMatchObject({ key: 'C1' });
    expect(review?.changeRequests[0]?.requirements.length).toBeGreaterThan(0);
    const structured = JSON.stringify({ ...review, member: { ...review?.member, id: '' } });
    expect(structured).not.toMatch(UUID);
    expect(structured).not.toContain('repositoryId');
  });

  it('shows a draft as the analyst writes it, and each draft tells the site to reread the request', async () => {
    const f = await world();
    const ada = await f.person('ada@example.com', 'requester');
    const id = await workItem(f);
    const intakeId = await hosted(f, id);
    expect(await reviews(f, ada.headers, id)).toMatchObject([
      { intake: { state: 'reading' }, version: null, changeRequests: [] },
    ]);

    const before = await cursor(f, ada.headers);
    await getIntakeStore().addProposal(intakeId, {
      proposal: { understood: ['Every invoice can be exported.'], changeRequests: [{ key: 'C1' }] },
      changed: ['understood', 'C1'],
    });
    const raised = await eventsAfter(f, ada.headers, before);
    expect(
      raised.filter((event) => event.type === 'request.changed' && event.id === id),
    ).toHaveLength(1);

    const [review] = await reviews(f, ada.headers, id);
    expect(review).toMatchObject({
      version: { number: 1, state: 'draft' },
      verdict: null,
      understood: ['Every invoice can be exported.'],
      changeRequests: [{ key: 'C1', title: null, requirements: [] }],
      changes: { understood: { by: 'analyst' }, C1: { by: 'analyst' } },
    });

    const beforeDecision = await cursor(f, ada.headers);
    await getIntakeStore().upsertDecisions(intakeId, [
      { id: 'D1', decision: 'Which format', chosen: 'PDF', reason: 'Asked for', source: 'owner' },
    ]);
    expect(await eventsAfter(f, ada.headers, beforeDecision)).toContainEqual({
      type: 'request.changed',
      id,
    });
    expect((await reviews(f, ada.headers, id))[0]?.decisions).toEqual([
      { decision: 'Which format', chosen: 'PDF', reason: 'Asked for', source: 'you' },
    ]);
  });

  it('gives a request with no intake no review', async () => {
    const f = await world();
    const ada = await f.person('ada@example.com', 'requester');
    const id = await workItem(f);
    expect(await reviews(f, ada.headers, id)).toEqual([]);
  });

  it('is not found for a person without the place, an unknown request and a malformed id', async () => {
    const f = await world();
    const ada = await f.person('ada@example.com', 'requester');
    const none = await f.person('nobody@example.com');
    const id = await workItem(f);
    await getIntakeActions().start(customerId, id, 'system:ops');
    await f.h.intake.launcher.settled();
    const path = `${base}/requests/${id}/review`;
    expect((await request(f.app).get(path).set(none.headers)).status).toBe(404);
    expect(
      (await request(f.app).get(`${base}/requests/${randomUUID()}/review`).set(ada.headers)).status,
    ).toBe(404);
    expect(
      (await request(f.app).get(`${base}/requests/not-an-id/review`).set(ada.headers)).status,
    ).toBe(404);
  });

  it('is not found for a request of another product of the same customer, asked through this place', async () => {
    const f = await world();
    const ada = await f.person('ada@example.com', 'product_owner');
    const project = f.h.store.projects.get(projectId);
    if (!project) throw new Error('missing project');
    const elsewhere = randomUUID();
    f.h.store.projects.set(elsewhere, {
      ...project,
      id: elsewhere,
      productId: f.otherProductId,
      name: 'Elsewhere',
    });
    const id = await workItem(f, [elsewhere]);
    await getIntakeStore().create({
      customerId,
      workItemId: id,
      workItemRef: 'RQ-99',
      kind: 'request',
      mode: 'headless',
      pinned: {},
      doneWhen: [],
      workItemVersion: new Date('2026-12-22T10:00:00.000Z'),
      workItemDigest: 'd'.repeat(64),
      createdBy: null,
    });
    const reply = await request(f.app).get(`${base}/requests/${id}/review`).set(ada.headers);
    expect(reply.status, JSON.stringify(reply.body)).toBe(404);
  });
});
