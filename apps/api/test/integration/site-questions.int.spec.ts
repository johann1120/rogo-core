import { randomUUID } from 'node:crypto';
import {
  siteErrorSchema,
  siteEventsReplySchema,
  siteRequestQuestionsReplySchema,
  siteRequestReplySchema,
  siteRequestsReplySchema,
} from '@rogo/site-api';
import request, { type Response } from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getFeatureLinkStore } from '../../src/product/core/ports/FeatureLinkStore.port.js';
import { getProductWorkService } from '../../src/product/core/work/ProductWorkService.js';
import { siteSubject } from '../../src/shared/core/domain/site-subject.js';
import { getForwardedQuestions } from '../../src/work-tracking/core/ports/ForwardedQuestions.port.js';
import { getWorkItemStore } from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { OPERATOR, type SiteFixture, siteFixture } from '../_helpers/site.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { resetAllPorts, TEST_IDS } from './_setup.js';

afterEach(resetAllPorts);

const { clientId, customerId, productId, projectId } = TEST_IDS;
const HOSTED_AGENT = '00000000-0000-4000-8000-000000000030';
const base = `/site/v1/products/${productId}`;
const CHOICES = [
  { id: 'a', label: 'Monthly', detail: 'One invoice a month' },
  { id: 'b', label: 'Weekly', detail: '' },
];

type Headers = Record<string, string>;

function refusal(reply: Response) {
  return siteErrorSchema.parse(reply.body).error;
}

async function workItem(f: SiteFixture): Promise<string> {
  const reply = await request(f.h.app)
    .post('/api/work-items')
    .set(OPERATOR)
    .send({
      clientId,
      customerId,
      kind: 'request',
      title: 'Export invoices',
      description: 'Export every invoice.',
      acceptanceCriteria: 'The export holds every invoice',
      projectIds: [projectId],
    });
  expect(reply.status, JSON.stringify(reply.body)).toBe(201);
  return (reply.body.data as { id: string }).id;
}

async function forward(f: SiteFixture, id: string, body: Record<string, unknown> = {}) {
  const reply = await request(f.h.app)
    .post(`/api/work-items/${id}/forwarded-questions`)
    .set(OPERATOR)
    .send({
      text: 'How often do you invoice?',
      why: 'It sets the export.',
      choices: CHOICES,
      ...body,
    });
  expect(reply.status, JSON.stringify(reply.body)).toBe(201);
  return reply.body.data as { id: string; answer: unknown };
}

async function forwardedOf(f: SiteFixture, id: string) {
  const reply = await request(f.h.app)
    .get(`/api/work-items/${id}/forwarded-questions`)
    .set(OPERATOR);
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  return reply.body.data as {
    id: string;
    answer: unknown;
    answeredBy: string | null;
    answeredByName: string | null;
    answeredAt: string | null;
  }[];
}

async function questions(f: SiteFixture, headers: Headers, id: string) {
  const reply = await request(f.app).get(`${base}/requests/${id}/questions`).set(headers);
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  return siteRequestQuestionsReplySchema.parse(reply.body).data;
}

function answer(
  f: SiteFixture,
  headers: Headers,
  id: string,
  version: string,
  answers: Record<string, unknown>[],
) {
  return request(f.app)
    .post(`${base}/requests/${id}/questions/answers`)
    .set(headers)
    .send({ opId: randomUUID(), version, answers });
}

async function statusOf(f: SiteFixture, headers: Headers, id: string) {
  const reply = await request(f.app).get(`${base}/requests/${id}`).set(headers);
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  return siteRequestReplySchema.parse(reply.body).data.status;
}

async function cursor(f: SiteFixture, headers: Headers) {
  const reply = await request(f.app).get(`${base}/events?wait=0`).set(headers);
  return siteEventsReplySchema.parse(reply.body).data.cursor;
}

async function eventsAfter(f: SiteFixture, headers: Headers, after: string) {
  const reply = await request(f.app).get(`${base}/events?wait=0&after=${after}`).set(headers);
  return siteEventsReplySchema.parse(reply.body).data.events;
}

function option(optionId: string, label: string, recommended = false) {
  return {
    id: optionId,
    label,
    detail: 'What it changes',
    ...(recommended ? { recommended: true, reason: 'Most customers do' } : {}),
  };
}

describe('questions for a product person', () => {
  it('shows a forwarded question as one versioned batch, and the request needs the person', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'requester');
    const id = await workItem(f);
    expect(await questions(f, ada.headers, id)).toMatchObject({ questions: [] });
    expect((await statusOf(f, ada.headers, id)).waitingOn).not.toBe('you');
    const start = siteEventsReplySchema.parse(
      (await request(f.app).get(`${base}/events?wait=0`).set(ada.headers)).body,
    ).data;

    const asked = await forward(f, id);
    const batch = await questions(f, ada.headers, id);
    expect(batch.version).toMatch(/^[0-9a-f]{16}$/);
    expect(batch.questions).toEqual([
      {
        id: `f.${asked.id}`,
        source: 'delivery',
        text: 'How often do you invoice?',
        why: 'It sets the export.',
        choices: CHOICES,
        askedAt: expect.any(String),
      },
    ]);
    expect(await statusOf(f, ada.headers, id)).toMatchObject({
      label: 'Needs you',
      waitingOn: 'you',
    });
    const after = siteEventsReplySchema.parse(
      (await request(f.app).get(`${base}/events?wait=0&after=${start.cursor}`).set(ada.headers))
        .body,
    ).data;
    expect(after.events).toContainEqual({ type: 'request.changed', id });
  });

  it('lets a requester and a product owner read and answer, a viewer neither, and nobody else find it', async () => {
    const f = await siteFixture();
    const id = await workItem(f);
    await forward(f, id);
    const viewer = await f.person('vera@example.com', 'viewer');
    const owner = await f.person('olga@example.com', 'product_owner');
    const requester = await f.person('ada@example.com', 'requester');
    const none = (await f.person('nobody@example.com')).headers;
    const path = `${base}/requests/${id}/questions`;
    const body = { opId: randomUUID(), version: 'x', answers: [{ questionId: 'q', text: 'y' }] };

    expect((await request(f.app).get(path).set(viewer.headers)).status).toBe(403);
    expect(
      (await request(f.app).post(`${path}/answers`).set(viewer.headers).send(body)).status,
    ).toBe(403);
    expect((await request(f.app).get(path).set(none)).status).toBe(404);
    expect((await request(f.app).post(`${path}/answers`).set(none).send(body)).status).toBe(404);
    expect((await questions(f, owner.headers, id)).questions).toHaveLength(1);
    expect((await questions(f, requester.headers, id)).questions).toHaveLength(1);
    const missing = await request(f.app)
      .get(`${base}/requests/${randomUUID()}/questions`)
      .set(requester.headers);
    expect(missing.status).toBe(404);
    const elsewhere = await request(f.app)
      .get(`/site/v1/products/${f.otherProductId}/requests/${id}/questions`)
      .set(requester.headers);
    expect(elsewhere.status).toBe(404);
  });

  it('refuses a partial batch, an unknown choice and an older version, and keeps the first answer', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'requester');
    const bob = await f.person('bob@example.com', 'product_owner');
    const id = await workItem(f);
    const one = await forward(f, id);
    const two = await forward(f, id, { text: 'Anything else?', choices: [] });
    const batch = await questions(f, ada.headers, id);
    expect(batch.questions.map((question) => question.id)).toEqual([`f.${one.id}`, `f.${two.id}`]);

    const partial = await answer(f, ada.headers, id, batch.version, [
      { questionId: `f.${one.id}`, choiceId: 'a' },
    ]);
    expect(partial.status).toBe(400);
    expect(refusal(partial)).toMatchObject({ code: 'INVALID', reason: 'partial_answers' });
    const unknown = await answer(f, ada.headers, id, batch.version, [
      { questionId: `f.${one.id}`, choiceId: 'z' },
      { questionId: `f.${two.id}`, text: 'No' },
    ]);
    expect(refusal(unknown)).toMatchObject({ code: 'INVALID', reason: 'unknown_choice' });
    const whole = [
      { questionId: `f.${one.id}`, choiceId: 'a' },
      { questionId: `f.${two.id}`, text: 'No' },
    ];
    const stale = await answer(f, ada.headers, id, '0000000000000000', whole);
    expect(refusal(stale)).toMatchObject({ code: 'INVALID', reason: 'stale_version' });
    expect((await forwardedOf(f, id)).every((question) => question.answer === null)).toBe(true);

    const answered = await answer(f, ada.headers, id, batch.version, whole);
    expect(answered.status, JSON.stringify(answered.body)).toBe(200);
    expect(siteRequestQuestionsReplySchema.parse(answered.body).data.questions).toEqual([]);
    const held = await forwardedOf(f, id);
    expect(held).toMatchObject([
      { id: one.id, answer: { choiceId: 'a' }, answeredByName: 'ada' },
      { id: two.id, answer: { text: 'No' }, answeredByName: 'ada' },
    ]);
    expect((await statusOf(f, ada.headers, id)).waitingOn).not.toBe('you');

    const again = await answer(f, ada.headers, id, batch.version, whole);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    const late = await answer(f, bob.headers, id, batch.version, [
      { questionId: `f.${one.id}`, choiceId: 'b' },
      { questionId: `f.${two.id}`, text: 'Yes' },
    ]);
    expect(refusal(late)).toMatchObject({ code: 'INVALID', reason: 'stale_version' });
    expect(await forwardedOf(f, id)).toEqual(held);
  });

  it('refuses a forwarded question with no words, and one from a person who may not process', async () => {
    const f = await siteFixture();
    const id = await workItem(f);
    const empty = await request(f.h.app)
      .post(`/api/work-items/${id}/forwarded-questions`)
      .set(OPERATOR)
      .send({ text: '  ' });
    expect(empty.status).toBe(400);
    const single = await request(f.h.app)
      .post(`/api/work-items/${id}/forwarded-questions`)
      .set(OPERATOR)
      .send({ text: 'One choice?', choices: [CHOICES[0]] });
    expect(single.status).toBe(400);
    const requester = await f.people.create({
      name: 'rita',
      identities: [{ provider: 'auth0', subject: 'auth0|rita' }],
    });
    await f.people.give(requester.id, 'requester', { kind: 'customer', id: customerId });
    const refused = await request(f.h.app)
      .post(`/api/work-items/${id}/forwarded-questions`)
      .set({ 'x-test-user': 'auth0|rita' })
      .send({ text: 'May I?' });
    expect(refused.status).toBe(403);
    const read = await request(f.h.app)
      .get(`/api/work-items/${id}/forwarded-questions`)
      .set({ 'x-test-user': 'auth0|rita' });
    expect(read.status).toBe(200);
    const nowhere = await request(f.h.app)
      .post(`/api/work-items/${randomUUID()}/forwarded-questions`)
      .set(OPERATOR)
      .send({ text: 'Where?' });
    expect(nowhere.status).toBe(404);
  });

  it('shows an intake’s batch once every question of it is a product question, and lets a person of the product alone answer it', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'product_owner', {
      kind: 'product',
      id: productId,
    });
    const id = await workItem(f);
    const started = await request(f.h.app)
      .post('/api/dev/cr-intake/intakes')
      .set(OPERATOR)
      .send({
        customerId,
        workItemId: id,
        assignments: [
          { activityType: 'cr_intake', agentId: HOSTED_AGENT },
          { activityType: 'design_triage', agentId: TEST_IDS.nullAgentId },
        ],
      });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const intakeId = (started.body.data as { id: string }).id;
    const key = `cr-intake:${intakeId}`;
    const beforeAsk = await cursor(f, ada.headers);
    const asked = f.h.intake.sessions.call(key, 'ask_owner', {
      questions: [
        {
          question: 'Where does the VAT number go?',
          why: 'It decides the invoice.',
          affects: ['C1.R1'],
          level: 'product',
          options: [option('a', 'Under the address', true), option('b', 'In the footer')],
        },
        {
          question: 'Which column holds it?',
          why: 'It decides the read.',
          affects: ['C1.R2'],
          options: [option('a', 'vat_no', true), option('b', 'tax_id')],
        },
      ],
    });
    await vi.waitFor(async () => {
      const detail = await request(f.h.app)
        .get(`/api/cr-intake/intakes/${intakeId}?customerId=${customerId}`)
        .set(OPERATOR);
      expect((detail.body.data as { intake: { status: string } }).intake.status).toBe('asking');
    });
    expect((await questions(f, ada.headers, id)).questions).toEqual([]);
    expect(await eventsAfter(f, ada.headers, beforeAsk)).toContainEqual({
      type: 'request.changed',
      id,
    });
    const beforeLevel = await cursor(f, ada.headers);

    const level = await request(f.h.app)
      .put(`/api/cr-intake/intakes/${intakeId}/questions/Q2/level`)
      .set(OPERATOR)
      .send({ customerId, level: 'product' });
    expect(level.status, JSON.stringify(level.body)).toBe(200);
    expect(level.body.data).toMatchObject({ id: 'Q2', level: 'product' });
    expect((level.body.data as { levelSetBy: string | null }).levelSetBy).not.toBeNull();
    expect(await eventsAfter(f, ada.headers, beforeLevel)).toContainEqual({
      type: 'request.changed',
      id,
    });
    const unknown = await request(f.h.app)
      .put(`/api/cr-intake/intakes/${intakeId}/questions/Q9/level`)
      .set(OPERATOR)
      .send({ customerId, level: 'product' });
    expect(unknown.status).toBe(422);

    const batch = await questions(f, ada.headers, id);
    expect(batch.questions).toMatchObject([
      {
        id: `i.${intakeId}.Q1`,
        source: 'intake',
        text: 'Where does the VAT number go?',
        choices: [
          { id: 'a', label: 'Under the address', detail: 'What it changes' },
          { id: 'b', label: 'In the footer', detail: 'What it changes' },
        ],
      },
      { id: `i.${intakeId}.Q2`, source: 'intake' },
    ]);
    expect(await statusOf(f, ada.headers, id)).toMatchObject({ waitingOn: 'you' });

    const partial = await answer(f, ada.headers, id, batch.version, [
      { questionId: `i.${intakeId}.Q1`, choiceId: 'b' },
    ]);
    expect(refusal(partial)).toMatchObject({ reason: 'partial_answers' });
    const whole = [
      { questionId: `i.${intakeId}.Q1`, choiceId: 'b' },
      { questionId: `i.${intakeId}.Q2`, text: 'The tax id' },
    ];
    const answered = await answer(f, ada.headers, id, batch.version, whole);
    expect(answered.status, JSON.stringify(answered.body)).toBe(200);
    expect(siteRequestQuestionsReplySchema.parse(answered.body).data.questions).toEqual([]);
    await asked;
    expect(f.h.intake.sessions.answered).toMatchObject([
      {
        key,
        answers: [
          { questionId: 'Q1', optionId: 'b' },
          { questionId: 'Q2', text: 'The tax id' },
        ],
      },
    ]);

    const again = await answer(f, ada.headers, id, batch.version, whole);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    const other = await answer(f, ada.headers, id, batch.version, [
      { questionId: `i.${intakeId}.Q1`, choiceId: 'a' },
      { questionId: `i.${intakeId}.Q2`, text: 'The tax id' },
    ]);
    expect(refusal(other)).toMatchObject({ reason: 'stale_version' });
  });
});

it('groups ordered work, signals one request and resumes a shared answer after interruption', async () => {
  const f = await siteFixture();
  const ada = await f.person('ada@example.com', 'requester', { kind: 'product', id: productId });
  const owner = await f.person('owner@example.com', 'product_owner');
  const repository = await f.repository(f.siblingProjectId);
  f.h.intake.checkouts.addRepository(repository, 'Second');
  const start = await cursor(f, ada.headers);
  const created = await getProductWorkService().create(
    {
      customerId,
      productId,
      projectId,
      areaIds: [],
      opId: randomUUID(),
      by: { kind: 'person', sub: siteSubject(f.site.id, ada.id) },
      draft: {
        kind: 'request',
        status: 'todo',
        customerId,
        clientId,
        projectIds: [projectId],
        title: 'Export invoices',
        description: 'Export invoices monthly',
        functionalAreas: [],
      },
      keepAttachmentIds: [],
      parts: [
        { projectId, title: 'Collect invoices', text: 'Collect', functionalAreas: [], after: [] },
        {
          projectId: f.siblingProjectId,
          title: 'Show invoices',
          text: 'Display',
          functionalAreas: [],
          after: [projectId],
        },
      ],
    },
    EVERYONE,
  );
  const links = await getFeatureLinkStore().ofProduct(customerId, productId, EVERYONE);
  const second = links.find((link) => link.projectId === f.siblingProjectId)?.workItemId;
  if (!second) throw new Error('Missing second part');
  const events = await eventsAfter(f, ada.headers, start);
  expect(events.filter((event) => event.type === 'request.created')).toEqual([
    { type: 'request.created', id: created.id },
  ]);
  expect(events.some((event) => 'id' in event && event.id === second)).toBe(false);
  const list = await request(f.app).get(`${base}/requests`).set(ada.headers).expect(200);
  expect(siteRequestsReplySchema.parse(list.body).data.requests).toMatchObject([
    { id: created.id, title: 'Export invoices' },
  ]);
  const other = await workItem(f);
  await request(f.app)
    .put(`${base}/requests/${created.id}/after`)
    .set(owner.headers)
    .send({ opId: randomUUID(), afterId: other })
    .expect(204);
  const order = await getWorkItemStore().workItemOrder({ later: [created.id, second] }, EVERYONE);
  expect(order.filter((row) => row.afterWorkItemId === other)).toHaveLength(2);
  await forward(f, created.id);
  await forward(f, second);
  const batch = await questions(f, ada.headers, created.id);
  expect(batch.questions).toHaveLength(1);
  const questionId = batch.questions[0]?.id;
  const submit = (choiceId: string) =>
    answer(f, ada.headers, created.id, batch.version, [{ questionId, choiceId }]);
  const port = getForwardedQuestions();
  const write = port.answer.bind(port);
  const spy = vi
    .spyOn(port, 'answer')
    .mockImplementationOnce(write)
    .mockRejectedValueOnce(new Error('interrupted'));
  expect((await submit('a')).status).toBe(503);
  expect((await submit('b')).status).toBe(400);
  expect((await submit('a')).status).toBe(200);
  expect((await submit('a')).status).toBe(200);
  expect(spy).toHaveBeenCalledTimes(3);
  expect((await questions(f, ada.headers, created.id)).questions).toEqual([]);
});
