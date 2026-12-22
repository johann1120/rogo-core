import { randomUUID } from 'node:crypto';
import { type InFlightChangeRequestItem, workItemInputSchema } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeCustomerReleaseAnswers } from '../../src/change-requests/core/ports/__fakes__/FakeCustomerReleaseAnswers.js';
import { FakeFinishedActivities } from '../../src/change-requests/core/ports/__fakes__/FakeFinishedActivities.js';
import { registerRequestProgress } from '../../src/dispatch/core/ports/RequestProgress.port.js';
import { ProductProgress } from '../../src/dispatch/core/product-progress/ProductProgress.js';
import { FakeSimilarRequestJudge } from '../../src/product/core/ports/__fakes__/FakeSimilarRequestJudge.js';
import { registerSimilarRequestJudge } from '../../src/product/core/ports/SimilarRequestJudge.port.js';
import { getSiteRequests } from '../../src/product/core/site/site-requests.js';
import { registerSiteSimilar, SiteSimilar } from '../../src/product/core/site/site-similar.js';
import { person } from '../../src/shared/core/domain/actor.js';
import type { FakeWorkItemStore } from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemStore.js';
import { getWorkItemStore } from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { byText, OPERATOR, type SiteFixture, siteFixture } from '../_helpers/site.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { resetAllPorts, TEST_IDS } from './_setup.js';

afterEach(resetAllPorts);
const { customerId, clientId, productId, projectId } = TEST_IDS;
const DAY = 86_400_000;
const base = (product: string = productId) => `/site/v1/products/${product}`;

interface Summary {
  id: string;
  number: string | null;
  kind: string;
  title: string;
  doneAt: string | null;
  reason?: string;
}
interface Related {
  id: string;
  similar: Summary[];
  inFlight: Summary[];
}
interface Refusal {
  error: { code: string; message: string; retryAt?: string };
}

function store() {
  return getWorkItemStore() as FakeWorkItemStore;
}

async function work(
  title: string,
  projectIds: string[] = [projectId],
  customer: string = customerId,
) {
  const input = workItemInputSchema.parse({
    kind: 'request',
    status: 'todo',
    customerId: customer,
    clientId,
    projectIds,
    title,
    description: `${title} text`,
    functionalAreas: [],
  });
  return store().create(input, person('auth0|operator'));
}

async function finish(id: string, daysAgo: number) {
  const item = await store().findById(customerId, id, EVERYONE);
  if (!item) throw new Error('missing item');
  await store().setStatus(
    customerId,
    id,
    { status: 'done', cancelReason: null, duplicateOfId: null },
    item.updatedAt,
  );
  store().completions.set(id, new Date(Date.now() - daysAgo * DAY));
}

async function inArea(f: SiteFixture, title: string, areaId: string) {
  const made = await request(f.h.app)
    .post(`/api/product/products/${productId}/work-items`)
    .set(OPERATOR)
    .send({
      customerId,
      opId: randomUUID(),
      projectId,
      areaIds: [areaId],
      keepAttachmentIds: [],
      draft: {
        kind: 'request',
        status: 'todo',
        customerId,
        clientId,
        projectIds: [projectId],
        title,
        description: `${title} text`,
        functionalAreas: [],
      },
    })
    .expect(201);
  return (made.body as { data: { id: string } }).data;
}

async function building(id: string) {
  const changeRequestId = randomUUID();
  await store().link(
    id,
    {
      changeRequestId,
      repositoryId: randomUUID(),
      covers: [],
      after: [],
      source: { feature: 'manual', id: null },
    },
    EVERYONE,
  );
  const item = {
    type: 'change_request',
    id: changeRequestId,
    station: 'build',
    state: 'moving',
    step: { activityType: 'developer', label: 'Developer' },
    since: '2026-12-01T10:00:00.000Z',
    lastProgressAt: '2026-12-01T10:00:00.000Z',
    done: null,
    workItemId: id,
  } as InFlightChangeRequestItem;
  registerRequestProgress(
    new ProductProgress({
      inFlight: () => Promise.resolve({ items: [item], holding: false, unreadable: [] }),
      finished: () => new FakeFinishedActivities(),
      releases: () => new FakeCustomerReleaseAnswers(),
      changedAreas: () => Promise.resolve(new Map()),
      repositories: () => Promise.resolve([]),
    }),
  );
}

function judge(pick: (titles: string[]) => string[] = () => []) {
  const fake = new FakeSimilarRequestJudge();
  fake.answer = (question) => {
    const chosen = pick(question.candidates.map((candidate) => candidate.title));
    return [
      ...question.candidates
        .filter((candidate) => chosen.includes(candidate.title))
        .map((candidate) => ({ key: candidate.key, reason: `Like ${candidate.title}` })),
      { key: '999', reason: 'Not a candidate' },
    ];
  };
  registerSimilarRequestJudge(fake);
  return fake;
}

async function similar(f: SiteFixture, headers: Record<string, string>, text: string, query = '') {
  const reply = await request(f.app)
    .get(`${base()}/requests/similar?text=${encodeURIComponent(text)}${query}`)
    .set(headers)
    .expect(200);
  return (reply.body as { data: { similar: Summary[] } }).data.similar;
}

async function related(f: SiteFixture, headers: Record<string, string>, ids: string[]) {
  const reply = await request(f.app)
    .post(`${base()}/requests/related`)
    .set(headers)
    .send({ ids })
    .expect(200);
  return (reply.body as { data: { related: Related[] } }).data.related;
}

describe('GET /site/v1/products/{id}/requests/similar', () => {
  it.each([
    'viewer',
    'requester',
    'product_owner',
  ] as const)('gives a %s the similar requests, open and past, as summaries', async (role) => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', role);
    const open = await work('Export to CSV');
    const old = await work('Export as a file');
    await finish(old.id, 200);
    await work('Dark mode');
    const fake = judge((titles) => titles.filter((title) => title.startsWith('Export')));
    const found = await similar(f, ada.headers, 'Export the list');
    expect(found.toSorted((a, b) => a.title.localeCompare(b.title))).toEqual([
      {
        id: old.id,
        number: expect.any(String) as string,
        kind: 'request',
        title: 'Export as a file',
        doneAt: expect.any(String) as string,
        status: expect.objectContaining({ bucket: 'done' }),
        reason: 'Like Export as a file',
      },
      {
        id: open.id,
        number: expect.any(String) as string,
        kind: 'request',
        title: 'Export to CSV',
        doneAt: null,
        status: expect.objectContaining({ bucket: 'not_started' }),
        reason: 'Like Export to CSV',
      },
    ]);
    expect(fake.questions).toHaveLength(1);
    expect(fake.questions[0]?.text).toBe('Export the list');
    expect(
      fake.questions[0]?.candidates.map((candidate) => candidate.title).toSorted(byText),
    ).toEqual(['Dark mode', 'Export as a file', 'Export to CSV']);
  });

  it('reuses a match but reads its current status for the caller', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'requester');
    const vera = await f.person('vera@example.com', 'viewer');
    const item = await work('Export');
    await request(f.h.app)
      .post(`/api/work-items/${item.id}/forwarded-questions`)
      .set(OPERATOR)
      .send({ text: 'Which format?', choices: [] })
      .expect(201);
    const fake = judge((titles) => titles);
    expect(await similar(f, ada.headers, 'Export')).toMatchObject([
      { status: { waitingOn: 'you' } },
    ]);
    expect(await similar(f, vera.headers, 'Export')).toMatchObject([
      { status: { waitingOn: 'delivery' } },
    ]);
    await finish(item.id, 1);
    expect(await similar(f, ada.headers, 'Export')).toMatchObject([{ status: { bucket: 'done' } }]);
    expect(fake.questions).toHaveLength(1);
  });

  it('asks the model through Ask and keeps only the candidates it names', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'requester');
    const only = await work('Export to CSV');
    f.h.model.reply(
      JSON.stringify({
        items: [
          { request: '1', reason: 'The same export.' },
          { request: '7', reason: 'Not there.' },
        ],
      }),
    );
    const found = await similar(f, ada.headers, 'Export the list');
    expect(found).toEqual([expect.objectContaining({ id: only.id, reason: 'The same export.' })]);
    const prompt = f.h.model.requests[0]?.messages[1]?.content ?? '';
    expect(prompt).toContain('Export the list');
    expect(prompt).toContain('- 1 (request, open): Export to CSV');
    expect(f.h.model.requests[0]?.jsonSchema?.name).toBe('similar_work');
  });

  it("offers only the work of the person's places", async () => {
    const f = await siteFixture();
    const one = await f.person('one@example.com', 'requester', {
      kind: 'product',
      id: TEST_IDS.productId,
    });
    const all = await f.person('all@example.com', 'requester');
    await work('Here');
    await work('There', [f.siblingProjectId]);
    const fake = judge();
    await similar(f, one.headers, 'Anything');
    expect(
      fake.questions[0]?.candidates.map((candidate) => candidate.title).toSorted(byText),
    ).toEqual(['Here', 'There']);
    await similar(f, all.headers, 'Anything');
    await similar(f, all.headers, 'Anything', `&project=${f.siblingProjectId}`);
    const http = request(f.app);
    const text = 'text=Anything';
    await http
      .get(`${base(f.other.productId)}/requests/similar?${text}`)
      .set(all.headers)
      .expect(404);
    await http
      .get(`${base()}/requests/similar?${text}&project=${f.siblingProjectId}`)
      .set(one.headers)
      .expect(200);
    await http.get(`${base()}/requests/similar`).set(all.headers).expect(400);
    expect(fake.questions).toHaveLength(1);
  });

  it('answers nothing without a model call when there is no other request', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'viewer');
    const fake = judge();
    expect(await similar(f, ada.headers, 'First of its kind')).toEqual([]);
    expect(fake.questions).toHaveLength(0);
  });

  it('answers LIMIT_REACHED over the limit per person, and a cached text without a call', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'requester');
    const grace = await f.person('grace@example.com', 'requester');
    await work('Export to CSV');
    const fake = judge((titles) => titles);
    let now = Date.parse('2026-12-01T10:00:00.000Z');
    registerSiteSimilar(
      new SiteSimilar({
        requests: getSiteRequests,
        judge: () => fake,
        now: () => new Date(now),
        calls: 2,
        windowMs: 60_000,
        cacheMs: 30_000,
      }),
    );
    await similar(f, ada.headers, 'One');
    now += 1000;
    await similar(f, ada.headers, 'Two');
    expect(await similar(f, ada.headers, 'One')).toHaveLength(1);
    expect(fake.questions).toHaveLength(2);
    const refused = await request(f.app)
      .get(`${base()}/requests/similar?text=Three`)
      .set(ada.headers)
      .expect(429);
    expect((refused.body as Refusal).error).toEqual({
      code: 'LIMIT_REACHED',
      message: 'A limit was reached.',
      retryAt: '2026-12-01T10:01:00.000Z',
    });
    expect(await similar(f, grace.headers, 'Three')).toHaveLength(1);
    now = Date.parse('2026-12-01T10:01:00.500Z');
    expect(await similar(f, ada.headers, 'Three')).toHaveLength(1);
    expect(fake.questions).toHaveLength(4);
  });
});

describe('POST /site/v1/products/{id}/requests/related', () => {
  it('answers several requests at once: similar ones, and open work in the same areas', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'viewer');
    const repositoryId = await f.repository(projectId);
    const payments = await f.area('Payments', { repositoryId });
    const reports = await f.area('Reports', { repositoryId });
    const refunds = await inArea(f, 'Refunds', payments.id);
    const cards = await inArea(f, 'Card payments', payments.id);
    await building(cards.id);
    const finished = await inArea(f, 'Old payments', payments.id);
    await finish(finished.id, 5);
    const exportIt = await inArea(f, 'Export report', reports.id);
    const long = await work('Refund long ago');
    await finish(long.id, 400);
    const hidden = await work('Elsewhere', [f.other.projectId], f.other.customerId);
    const fake = judge((titles) => titles.filter((title) => title.startsWith('Refund')));
    const found = await related(f, ada.headers, [
      refunds.id,
      exportIt.id,
      long.id,
      hidden.id,
      randomUUID(),
    ]);
    expect(found.map((entry) => entry.id)).toEqual([refunds.id, exportIt.id, long.id]);
    const [first, second, third] = found;
    expect(first?.similar.map((entry) => entry.id)).toEqual([long.id]);
    expect(first?.inFlight).toEqual([
      {
        id: cards.id,
        number: expect.any(String) as string,
        kind: 'request',
        title: 'Card payments',
        status: expect.objectContaining({ bucket: 'in_flight' }),
        doneAt: null,
      },
    ]);
    expect(second?.similar.map((entry) => entry.title).toSorted(byText)).toEqual([
      'Refund long ago',
      'Refunds',
    ]);
    expect(second?.inFlight).toEqual([]);
    expect(third?.similar.map((entry) => entry.id)).toEqual([refunds.id]);
    expect(third?.inFlight).toEqual([]);
    expect(fake.questions).toHaveLength(3);
    expect(JSON.stringify(found)).not.toContain('Elsewhere');
    await related(f, ada.headers, [refunds.id, exportIt.id]);
    expect(fake.questions).toHaveLength(3);
  });

  it('refuses a batch that would pass the limit, a place outside and a bad body', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'requester');
    const a = await work('A');
    const b = await work('B');
    const fake = judge();
    registerSiteSimilar(
      new SiteSimilar({ requests: getSiteRequests, judge: () => fake, calls: 1 }),
    );
    const http = request(f.app);
    const refused = await http
      .post(`${base()}/requests/related`)
      .set(ada.headers)
      .send({ ids: [a.id, b.id] })
      .expect(429);
    expect((refused.body as Refusal).error.code).toBe('LIMIT_REACHED');
    expect(fake.questions).toHaveLength(0);
    await related(f, ada.headers, [a.id]);
    await http
      .post(`${base(f.other.productId)}/requests/related`)
      .set(ada.headers)
      .send({ ids: [a.id] })
      .expect(404);
    await http.post(`${base()}/requests/related`).set(ada.headers).send({ ids: [] }).expect(400);
    await http
      .post(`${base()}/requests/related`)
      .set(ada.headers)
      .send({ ids: ['x'] })
      .expect(400);
  });
});
