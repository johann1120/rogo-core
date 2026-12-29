import { randomUUID } from 'node:crypto';
import { workItemInputSchema } from '@rogo/api-schemas';
import { SITE_ROUTES, type SiteRouteName, sitePath } from '@rogo/site-api';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { getAskService } from '../../src/agent-execution/core/assist/AskService.js';
import { ConversationToolsetsService } from '../../src/agent-execution/core/conversations/toolsets.js';
import { getAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import { getConversationAccess } from '../../src/agent-execution/core/ports/ConversationAccess.port.js';
import { FakeSimilarRequestJudge } from '../../src/product/core/ports/__fakes__/FakeSimilarRequestJudge.js';
import { registerSimilarRequestJudge } from '../../src/product/core/ports/SimilarRequestJudge.port.js';
import { person } from '../../src/shared/core/domain/actor.js';
import { siteSubject } from '../../src/shared/core/domain/site-subject.js';
import { createWorkItem } from '../../src/work-tracking/core/work-items/work-item-service.js';
import { OPERATOR, type SiteFixture, siteFixture } from '../_helpers/site.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { resetAllPorts, TEST_IDS } from './_setup.js';

const { customerId, clientId, productId, projectId } = TEST_IDS;
const HOSTED_AGENT = '00000000-0000-4000-8000-000000000030';
const base = (product: string = productId) => `/site/v1/products/${product}`;
const PEOPLE = ['a role here only', 'roles here and there', 'a role there, removed'] as const;
type Who = (typeof PEOPLE)[number];

let fixture: SiteFixture | undefined;

afterEach(async () => {
  await fixture?.h.intake.launcher.settled();
  fixture = undefined;
  resetAllPorts();
});

async function work(title: string, customer: string, project: string) {
  return createWorkItem(
    workItemInputSchema.parse({
      kind: 'request',
      status: 'todo',
      customerId: customer,
      clientId,
      projectIds: [project],
      title,
      description: `${title} text`,
      functionalAreas: [],
    }),
    person('auth0|operator'),
    EVERYONE,
  );
}

interface World {
  f: SiteFixture;
  id: string;
  headers: Record<string, string>;
  mine: string;
  theirs: string;
  cursor: string;
}

async function world(who: Who): Promise<World> {
  const f = await siteFixture();
  fixture = f;
  await request(f.h.app)
    .put('/api/activity-assignments')
    .set(OPERATOR)
    .send({
      activityType: 'assist',
      scopeLevel: 'customer',
      scopeId: customerId,
      agentId: HOSTED_AGENT,
    })
    .expect(200);
  const judge = new FakeSimilarRequestJudge();
  judge.answer = (question) =>
    question.candidates.map((candidate) => ({ key: candidate.key, reason: 'Alike' }));
  registerSimilarRequestJudge(judge);
  const ada = await f.person('ada@example.com', 'product_owner');
  if (who !== 'a role here only') {
    const there = await f.people.give(ada.id, 'product_owner', {
      kind: 'customer',
      id: f.other.customerId,
    });
    if (who === 'a role there, removed') {
      await request(f.app)
        .put('/site/v1/me/last-place')
        .set(f.as('ada@example.com', {}, f.other.site))
        .send({ productId: f.other.productId, projectId: null })
        .expect(204);
      await f.people.remove(there.id);
    }
  }
  const start = await request(f.app).get(`${base()}/events?wait=0`).set(ada.headers).expect(200);
  const mine = await work('Export orders', customerId, projectId);
  const theirs = await work('Export orders too', f.other.customerId, f.other.projectId);
  return {
    f,
    id: ada.id,
    headers: ada.headers,
    mine: mine.id,
    theirs: theirs.id,
    cursor: (start.body as { data: { cursor: string } }).data.cursor,
  };
}

const PLACED = (Object.keys(SITE_ROUTES) as SiteRouteName[]).filter((name) =>
  // eslint-disable-next-line security/detect-object-injection -- name is a closed SiteRouteName.
  SITE_ROUTES[name].path.includes(':productId'),
);

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);

const CONTROL_ACTS: ReadonlySet<SiteRouteName> = new Set([
  'startRequest',
  'holdRequest',
  'resumeRequest',
  'cancelRequest',
  'releaseRequest',
  'closeRequest',
]);

function validBody(w: World, name: SiteRouteName): object {
  const opId = randomUUID();
  if (name === 'editRequest')
    return { opId, version: 'v1', title: 'Print', text: 'Print the list', areaIds: [] };
  if (name === 'addNote') return { opId, text: 'A note' };
  if (name === 'orderRequest') return { opId, afterId: w.mine };
  if (name === 'answerQuestions')
    return { opId, version: 'v0', answers: [{ questionId: 'q', text: 'Yes' }] };
  if (CONTROL_ACTS.has(name)) return { opId, version: 'v0' };
  if (name === 'saveWorkPolicy')
    return { opId, version: 0, accept: 'manual', start: 'manual', release: 'manual' };
  return {};
}

function send(w: World, name: SiteRouteName, product: string, id: string) {
  // eslint-disable-next-line security/detect-object-injection -- name is a closed SiteRouteName.
  const route = SITE_ROUTES[name];
  const query = name === 'addFile' ? { name: 'screen.png', contentType: 'image/png' } : {};
  const path = sitePath(route, {
    params: { productId: product, id, pid: randomUUID(), fileId: randomUUID() },
    query,
  });
  const method = route.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch';
  // eslint-disable-next-line security/detect-object-injection -- method is one of four verbs.
  const call = request(w.f.app)[method](path).set(w.headers);
  if (route.method === 'GET') return call;
  if (name === 'addFile') return call.set('content-type', 'application/octet-stream').send(PNG);
  return call.send(validBody(w, name));
}

async function tools(w: World) {
  const opened = await request(w.f.app)
    .post(`${base()}/conversations`)
    .set(w.headers)
    .send({ subject: { kind: 'product' } })
    .expect(201);
  const conversation = await getAskService().conversationOf(
    (opened.body as { data: { id: string } }).data.id,
  );
  if (conversation === null) throw new Error('no conversation');
  const mounted = await new ConversationToolsetsService({
    access: getConversationAccess,
    log: getAgentSessionLog,
  }).mount({ conversation, model: 'fake-model', opener: siteSubject(w.f.site.id, w.id) });
  const all = mounted.toolsets.flatMap((server) => server.tools);
  return async (name: string, input: Record<string, string>) => {
    const tool = all.find((entry) => entry.name === name);
    if (tool === undefined) throw new Error(`${name} not mounted`);
    const context = { callId: randomUUID(), emitEvent: () => null } as never;
    try {
      return JSON.stringify(await tool.handler(input, context));
    } catch (error) {
      return `refused: ${error instanceof Error ? error.message : String(error)}`;
    }
  };
}

describe('a site of one customer reads nothing of another', () => {
  it.each(PEOPLE)('by any route, for a person with %s', async (who) => {
    const w = await world(who);
    const there = w.f.other;
    const refused: string[] = [];
    for (const name of PLACED) {
      const reply = await send(w, name, there.productId, w.theirs);
      const code = (reply.body as { error?: { code?: string } }).error?.code;
      if (reply.status !== 404 || code !== 'NOT_FOUND')
        refused.push(`${name} at their product: ${reply.status} ${code ?? ''}`);
      expect(JSON.stringify(reply.body), name).not.toContain('Export orders too');
    }
    for (const name of PLACED.filter((entry) =>
      // eslint-disable-next-line security/detect-object-injection -- entry is a closed SiteRouteName.
      SITE_ROUTES[entry].path.includes('/requests/:id'),
    )) {
      const reply = await send(w, name, productId, w.theirs);
      if (reply.status !== 404) refused.push(`${name} with their request: ${reply.status}`);
    }
    expect(refused).toEqual([]);

    const me = await request(w.f.app).get('/site/v1/me').set(w.headers).expect(200);
    const seen = (
      me.body as {
        data: {
          places: { productId: string }[];
          otherSites: { name: string; link: string }[];
          lastPlace: { productId: string } | null;
        };
      }
    ).data;
    expect(seen.places.map((place) => place.productId)).not.toContain(there.productId);
    expect(seen.lastPlace?.productId ?? null).not.toBe(there.productId);
    expect(seen.otherSites).toEqual(
      who === 'roles here and there' ? [{ name: 'Other', link: 'https://other.example.com' }] : [],
    );
    const text = JSON.stringify(me.body);
    for (const hidden of [there.customerId, there.productId, there.projectId, 'Other product'])
      expect(text, hidden).not.toContain(hidden);
    await request(w.f.app)
      .put('/site/v1/me/last-place')
      .set(w.headers)
      .send({ productId: there.productId, projectId: null })
      .expect(404);

    const list = await request(w.f.app).get(`${base()}/requests`).set(w.headers).expect(200);
    const rows = (list.body as { data: { requests: { id: string }[] } }).data.requests;
    expect(rows.map((row) => row.id)).toEqual([w.mine]);
    await request(w.f.app)
      .get(`${base()}/requests?project=${there.projectId}`)
      .set(w.headers)
      .expect(404);
    const similar = await request(w.f.app)
      .get(`${base()}/requests/similar?text=Export%20orders`)
      .set(w.headers)
      .expect(200);
    expect(JSON.stringify(similar.body)).not.toContain(w.theirs);
    expect(JSON.stringify(similar.body)).toContain(w.mine);
    const related = await request(w.f.app)
      .post(`${base()}/requests/related`)
      .set(w.headers)
      .send({ ids: [w.theirs, w.mine] });
    expect(JSON.stringify(related.body)).not.toContain(w.theirs);
    expect(JSON.stringify(related.body)).not.toContain('Export orders too');
    const created = await request(w.f.app)
      .post(`${base()}/requests`)
      .set(w.headers)
      .send({ opId: randomUUID(), kind: 'request', title: 'Print', projectId: there.projectId });
    expect(created.status).toBe(404);
    const live = await request(w.f.app)
      .get(`${base()}/events?wait=0&after=${encodeURIComponent(w.cursor)}`)
      .set(w.headers)
      .expect(200);
    expect((live.body as { data: { events: unknown[] } }).data.events).toEqual([
      { type: 'request.created', id: w.mine },
    ]);
  });

  it.each(PEOPLE)('by the agent’s tools, for a person with %s', async (who) => {
    const w = await world(who);
    const there = w.f.other;
    const call = await tools(w);
    const answers = [
      await call('site_place', { productId: there.productId }),
      await call('site_areas', { productId: there.productId }),
      await call('site_requests', { productId: there.productId }),
      await call('site_request', { productId: there.productId, requestId: w.theirs }),
      await call('site_request', { productId, requestId: w.theirs }),
      await call('site_request_progress', { productId: there.productId, requestId: w.theirs }),
      await call('site_request_progress', { productId, requestId: w.theirs }),
      await call('site_work_activity', {
        productId: there.productId,
        since: '2026-09-01T00:00:00Z',
      }),
      await call('site_blocked', { productId: there.productId }),
      await call('site_stale', { productId: there.productId }),
      await call('site_ready_to_close', { productId: there.productId }),
    ];
    for (const answer of answers) {
      expect(answer).toMatch(/not found/i);
      for (const hidden of [w.theirs, 'Export orders too', 'Other product', there.customerId])
        expect(answer, hidden).not.toContain(hidden);
    }
    const own = await call('site_requests', { productId });
    expect(own).toContain(w.mine);
    expect(own).not.toContain(w.theirs);
    const place = await call('site_place', { productId });
    expect(await call('site_place', {})).toEqual(place);
    expect(await call('site_requests', {})).toContain(w.mine);
    expect(
      JSON.parse(await call('site_work_activity', { since: '2026-09-01T00:00:00Z' })),
    ).toMatchObject({ rows: [], cut: 0 });
    for (const name of ['site_blocked', 'site_stale', 'site_ready_to_close']) {
      const answer = await call(name, {});
      expect(answer, name).not.toContain(w.theirs);
      expect(JSON.parse(answer), name).toMatchObject({ requests: [] });
    }
    expect(place).not.toContain(there.productId);
    expect(place).not.toContain('Other');
  });
});
