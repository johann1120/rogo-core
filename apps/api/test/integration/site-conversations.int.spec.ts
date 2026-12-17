import { randomUUID } from 'node:crypto';
import pino from 'pino';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { getAskService } from '../../src/agent-execution/core/assist/AskService.js';
import { ConversationToolsetsService } from '../../src/agent-execution/core/conversations/toolsets.js';
import { ConversationWorkspacesService } from '../../src/agent-execution/core/conversations/workspaces.js';
import { getAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import { getConversationAccess } from '../../src/agent-execution/core/ports/ConversationAccess.port.js';
import { getConversationStore } from '../../src/agent-execution/core/ports/ConversationStore.port.js';
import { registerConversationWorkspaces } from '../../src/agent-execution/core/ports/ConversationWorkspaces.port.js';
import { getSessionHost } from '../../src/agent-execution/core/ports/SessionHost.port.js';
import type { SessionEventBody } from '../../src/agent-execution/core/ports/session-tools.js';
import { ASK_ACCESS } from '../../src/platform/core/domain/settings/ask.js';
import { getSettings } from '../../src/platform/core/ports/Settings.port.js';
import { siteSubject } from '../../src/shared/core/domain/site-subject.js';
import { byText, OPERATOR, type SiteFixture, siteFixture } from '../_helpers/site.js';
import { resetAllPorts, TEST_IDS } from './_setup.js';

const { customerId, productId, projectId } = TEST_IDS;
const HOSTED_AGENT = '00000000-0000-4000-8000-000000000030';
const base = (product: string = productId) => `/site/v1/products/${product}/conversations`;

let fixture: SiteFixture | undefined;

afterEach(async () => {
  await fixture?.h.intake.launcher.settled();
  fixture = undefined;
  resetAllPorts();
});

interface Shown {
  id: string;
  subject: { kind: string; id?: string };
  title: string;
  state: string;
  startedAt: string;
  lastActivityAt: string;
}

interface SentEvent {
  type: string;
  seq: number;
  [field: string]: unknown;
}

async function setup(): Promise<SiteFixture> {
  const f = await siteFixture();
  fixture = f;
  const assigned = await request(f.h.app).put('/api/activity-assignments').set(OPERATOR).send({
    activityType: 'assist',
    scopeLevel: 'customer',
    scopeId: customerId,
    agentId: HOSTED_AGENT,
  });
  expect(assigned.status, JSON.stringify(assigned.body)).toBe(200);
  return f;
}

const PRODUCT = { kind: 'product' };

async function open(
  f: SiteFixture,
  headers: Record<string, string>,
  subject: Record<string, string> = PRODUCT,
) {
  return request(f.app).post(base()).set(headers).send({ subject });
}

async function opened(f: SiteFixture, headers: Record<string, string>): Promise<Shown> {
  const reply = await open(f, headers);
  expect(reply.status, JSON.stringify(reply.body)).toBe(201);
  return (reply.body as { data: Shown }).data;
}

async function events(f: SiteFixture, headers: Record<string, string>, id: string, after = 0) {
  const reply = await request(f.app)
    .get(`${base()}/${id}/events?after=${after}`)
    .set(headers)
    .expect(200);
  return (
    reply.body as { data: { events: SentEvent[]; cursor: number; more: boolean; state: string } }
  ).data;
}

const keyOf = (id: string) => `assist:${id}`;

async function setting(f: SiteFixture, key: string, value: number) {
  const reply = await request(f.h.app)
    .put(`/api/settings/${key}`)
    .set(OPERATOR)
    .send({ value, scope: { level: 'global', id: null } });
  expect(reply.status, JSON.stringify(reply.body)).toBeLessThan(300);
}

describe('site conversations', () => {
  it('guides only the mounted product repositories and refuses a revoked reopen', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com');
    const grant = await f.people.give(ada.id, 'requester', { kind: 'product', id: productId });
    const sibling = await f.repository(f.siblingProjectId);
    const otherProject = randomUUID();
    const project = f.h.store.projects.get(projectId);
    if (!project) throw new Error('missing project');
    f.h.store.projects.set(otherProject, {
      ...project,
      id: otherProject,
      productId: f.otherProductId,
    });
    const excluded = await f.repository(otherProject, f.otherProductId);
    const ids = [TEST_IDS.repositoryId, sibling];
    for (const id of [...ids, excluded]) {
      f.h.product.mapOverrides.set(id, {
        status: 'ok',
        headSha: 'abc',
        messages: [],
        areas: [
          { id: 'payments', name: 'Payments', purpose: `Take payment ${id}`, parent: null },
          { id: 'cards', name: 'Cards', purpose: 'Hidden child', parent: 'payments' },
        ],
      });
    }
    const pinned: string[] = [];
    registerConversationWorkspaces(
      new ConversationWorkspacesService({
        store: getConversationStore,
        logger: pino({ level: 'silent' }),
        checkouts: {
          pinBranch(repositoryId, branch) {
            pinned.push(repositoryId);
            return Promise.resolve({ sha: 'abcdef012', branch: branch ?? 'main', fellBack: false });
          },
          prepare(_id, pins) {
            return Promise.resolve({
              dirs: pins.map(({ repositoryId }) => ({
                repositoryId,
                name: repositoryId,
                path: `/code/${repositoryId}`,
              })),
            });
          },
          release: () => Promise.resolve(),
        },
      }),
    );
    const shown = await opened(f, ada.headers);
    const params = f.h.intake.sessions.lastOpen(keyOf(shown.id)).params;
    expect(pinned.toSorted(byText)).toEqual(ids.toSorted(byText));
    expect(params.additionalDirectories?.toSorted(byText)).toEqual(
      ids.map((id) => `/code/${id}`).toSorted(byText),
    );
    expect(params.confineReads).toBe(true);
    for (const id of ids) expect(params.systemPromptAppend).toContain(`Take payment ${id}`);
    expect(params.systemPromptAppend).toContain('product_work_create');
    expect(params.systemPromptAppend).not.toContain('Hidden child');
    expect(params.systemPromptAppend).not.toContain(excluded);
    await f.people.remove(grant.id);
    await expect(getAskService().reopen(shown.id, 'again')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(pinned).toHaveLength(2);
  });

  it('opens one on the product, stored with its site, owner and product, on the site policy', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const shown = await opened(f, ada.headers);
    expect(shown).toEqual({
      id: expect.any(String) as string,
      subject: { kind: 'product' },
      title: expect.any(String) as string,
      state: expect.any(String) as string,
      startedAt: expect.any(String) as string,
      lastActivityAt: expect.any(String) as string,
    });
    const row = await getConversationStore().get(shown.id);
    expect(row).toMatchObject({
      purpose: 'assist',
      customerId,
      openedBy: siteSubject(f.site.id, ada.id),
      ref: { kind: 'product', subjectId: productId, siteId: f.site.id, siteProductId: productId },
    });
    const view = await getAskService().conversationOf(shown.id);
    expect(view?.askAccess).toBe('site');
    const session = f.h.intake.sessions.lastOpen(keyOf(shown.id));
    const prompt = JSON.stringify(session.params);
    expect(prompt).toContain('site_requests');
    expect(prompt).not.toContain('subject_read');
    expect(prompt).not.toContain('customerId');
  });

  it('hands back the open one on the same subject and lists only the person’s own', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const bob = await f.person('bob@example.com', 'requester');
    const area = await f.area('Payments', { repositoryId: await f.repository(projectId) });
    const first = await opened(f, ada.headers);
    const again = await opened(f, ada.headers);
    expect(again.id).toBe(first.id);
    const onArea = await open(f, ada.headers, { kind: 'area', id: area.id });
    expect(onArea.status, JSON.stringify(onArea.body)).toBe(201);
    const areaShown = (onArea.body as { data: Shown }).data;
    expect(areaShown.subject).toEqual({ kind: 'area', id: area.id });
    expect(areaShown.title).toBe('Payments');
    const bobs = await opened(f, bob.headers);
    expect(bobs.id).not.toBe(first.id);
    const mine = await request(f.app).get(base()).set(ada.headers).expect(200);
    const listed = (mine.body as { data: { conversations: Shown[] } }).data.conversations;
    expect(listed.map((row) => row.id).toSorted(byText)).toEqual(
      [first.id, areaShown.id].toSorted(byText),
    );
    expect(f.h.intake.sessions.opened.filter((s) => s.key === keyOf(first.id))).toHaveLength(1);
  });

  it('writes one row for two opens at once', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const [a, b] = await Promise.all([open(f, ada.headers), open(f, ada.headers)]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect((a.body as { data: Shown }).data.id).toBe((b.body as { data: Shown }).data.id);
  });

  it('refuses a Viewer every write and lets them read nothing of another’s', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const vera = await f.person('vera@example.com', 'viewer');
    const shown = await opened(f, ada.headers);
    const refused = await open(f, vera.headers);
    expect(refused.status).toBe(403);
    expect(refused.body).toEqual({
      error: { code: 'NOT_ALLOWED', message: 'You are not allowed to do that.' },
    });
    await request(f.app)
      .post(`${base()}/${shown.id}/messages`)
      .set(vera.headers)
      .send({ clientId: 'c1', text: 'hello' })
      .expect(403);
    await request(f.app).get(`${base()}/${shown.id}/events`).set(vera.headers).expect(404);
    const list = await request(f.app).get(base()).set(vera.headers).expect(200);
    expect((list.body as { data: { conversations: Shown[] } }).data.conversations).toEqual([]);
  });

  it('is not found by a peer, by an operator, or from another product or site', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const bob = await f.person('bob@example.com', 'product_owner');
    const shown = await opened(f, ada.headers);
    const one = `${base()}/${shown.id}`;
    await request(f.app).get(`${one}/events`).set(bob.headers).expect(404);
    await request(f.app)
      .post(`${one}/messages`)
      .set(bob.headers)
      .send({ clientId: 'c1', text: 'hello' })
      .expect(404);
    await request(f.app).post(`${one}/close`).set(bob.headers).expect(404);
    await request(f.app)
      .get(`${base(f.otherProductId)}/${shown.id}/events`)
      .set(ada.headers)
      .expect(404);
    for (const path of ['', '/events', '/access']) {
      const reply = await request(f.h.app)
        .get(`/api/conversations/${shown.id}${path}`)
        .set(OPERATOR);
      expect(reply.status, path).toBe(404);
    }
    const typed = await request(f.h.app)
      .post(`/api/conversations/${shown.id}/messages`)
      .set(OPERATOR)
      .send({ text: 'from the operator' });
    expect(typed.status).toBe(404);
    const operators = await request(f.h.app)
      .post('/api/assist')
      .set(OPERATOR)
      .send({ kind: 'product', subjectId: productId });
    expect(operators.status, JSON.stringify(operators.body)).toBe(201);
    expect((operators.body as { data: { id: string } }).data.id).not.toBe(shown.id);
    const again = await opened(f, ada.headers);
    expect(again.id).toBe(shown.id);
  });

  it('answers not found for a subject outside the place', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    for (const subject of [
      { kind: 'area', id: randomUUID() },
      { kind: 'request', id: randomUUID() },
    ]) {
      const reply = await open(f, ada.headers, subject);
      expect(reply.status, JSON.stringify(subject)).toBe(404);
    }
    await request(f.app)
      .post(base(f.other.productId))
      .set(ada.headers)
      .send({ subject: { kind: 'product' } })
      .expect(404);
  });

  it('delivers a message once per browser id, also after 200 later events', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const shown = await opened(f, ada.headers);
    const send = (clientId: string, text: string) =>
      request(f.app)
        .post(`${base()}/${shown.id}/messages`)
        .set(ada.headers)
        .send({ clientId, text });
    const first = await send('c-1', 'Add an export button');
    expect(first.status, JSON.stringify(first.body)).toBe(202);
    expect(first.body).toEqual({ data: { outcome: 'sent' } });
    for (let i = 0; i < 205; i += 1) {
      await getSessionHost().emit(keyOf(shown.id), {
        kind: 'agent.text',
        actor: 'agent',
        refId: `m-${i}`,
        text: `line ${i}`,
        state: 'done',
      });
    }
    const retried = await send('c-1', 'Add an export button');
    expect(retried.body).toEqual({ data: { outcome: 'duplicate' } });
    const changed = await send('c-1', 'Another message');
    expect(changed.status).toBe(400);
    expect(changed.body).toMatchObject({ error: { code: 'INVALID', reason: 'operation_reused' } });
    const sent = f.h.intake.sessions.sent.filter((row) => row.key === keyOf(shown.id));
    expect(sent.filter((row) => row.text.includes('Add an export button'))).toHaveLength(1);
    const page = await events(f, ada.headers, shown.id);
    expect(page.more).toBe(true);
    expect(page.events.filter((event) => event.type === 'message')).toEqual([
      expect.objectContaining({ text: 'Add an export button', clientId: 'c-1' }),
    ]);
    const rest = await events(f, ada.headers, shown.id, page.cursor);
    expect(rest.more).toBe(false);
    expect(rest.events.every((event) => event.seq > page.cursor)).toBe(true);
  });

  it('sends only what may cross: no tool call, permission request, note or cost', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const shown = await opened(f, ada.headers);
    const emit = (event: Record<string, unknown>) =>
      getSessionHost().emit(keyOf(shown.id), event as never);
    await emit({ kind: 'session.status', actor: 'system', status: 'thinking' });
    await emit({
      kind: 'tool.started',
      actor: 'agent',
      refId: 't1',
      toolName: 'Read',
      category: 'read',
      label: 'read apps/api/src/secret.ts',
      input: { file_path: 'apps/api/src/secret.ts' },
    });
    await emit({
      kind: 'tool.ended',
      actor: 'agent',
      refId: 't1',
      outcome: 'ok',
      summary: 'const TOKEN = "abc"',
    });
    await emit({
      kind: 'permission.requested',
      actor: 'agent',
      refId: 'p1',
      toolName: 'Bash',
      input: { command: 'cat .env' },
      status: 'pending',
    });
    await emit({
      kind: 'system.note',
      actor: 'system',
      level: 'info',
      text: 'model claude, $0.40',
    });
    await emit({
      kind: 'usage.tick',
      actor: 'system',
      scope: 'turn',
      inputTokens: 1200,
      outputTokens: 80,
      costUsd: 0.4,
    });
    await emit({
      kind: 'agent.text',
      actor: 'agent',
      refId: 'm1',
      state: 'done',
      text: 'The export is on the Orders page.\n\n```ts\nexportOrders()\n```',
    });
    await emit({ kind: 'session.status', actor: 'system', status: 'idle' });
    const page = await events(f, ada.headers, shown.id);
    const kinds = page.events.map((event) =>
      event.type === 'state' ? event['state'] : event.type,
    );
    expect(kinds.slice(-4)).toEqual(['thinking', 'working', 'answer', 'waiting_for_you']);
    expect(page.state).toBe('waiting_for_you');
    const text = JSON.stringify(page);
    for (const hidden of [
      'secret.ts',
      'TOKEN',
      'cat .env',
      'claude',
      '$0.40',
      'costUsd',
      'inputTokens',
      'outputTokens',
      'exportOrders',
      'Read',
    ]) {
      expect(text, hidden).not.toContain(hidden);
    }
    expect(text).toContain('The export is on the Orders page.');
  });

  it('announces what crosses on the live feed, to its person only', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const bob = await f.person('bob@example.com', 'product_owner');
    const feed = (headers: Record<string, string>, after?: string) =>
      request(f.app)
        .get(`/site/v1/products/${productId}/events`)
        .query({ wait: '0', ...(after !== undefined && { after }) })
        .set(headers)
        .expect(200)
        .then((reply) => (reply.body as { data: { events: SentEvent[]; cursor: string } }).data);
    const start = (await feed(ada.headers)).cursor;
    const shown = await opened(f, ada.headers);
    await getSessionHost().emit(keyOf(shown.id), {
      kind: 'tool.ended',
      actor: 'agent',
      refId: 't1',
      outcome: 'ok',
      summary: 'internal',
    });
    await getSessionHost().emit(keyOf(shown.id), {
      kind: 'agent.text',
      actor: 'agent',
      refId: 'm1',
      state: 'done',
      text: 'Here it is.',
    });
    const adas = (await feed(ada.headers, start)).events.filter(
      (event) => event.type === 'conversation.event',
    );
    const page = await events(f, ada.headers, shown.id);
    const answer = page.events.find((event) => event.type === 'answer');
    expect(adas.length).toBeGreaterThan(0);
    expect(adas.every((event) => event['id'] === shown.id)).toBe(true);
    expect(adas.at(-1)).toEqual({ type: 'conversation.event', id: shown.id, seq: answer?.seq });
    const crossing = new Set(page.events.map((event) => event.seq));
    expect(adas.every((event) => crossing.has(event.seq))).toBe(true);
    const bobs = (await feed(bob.headers, start)).events;
    expect(bobs.filter((event) => event.type === 'conversation.event')).toEqual([]);
    const elsewhere = await request(f.app)
      .get(`/site/v1/products/${f.otherProductId}/events?wait=0&after=${start}`)
      .set(ada.headers);
    expect(JSON.stringify(elsewhere.body)).not.toContain(shown.id);
  });

  it('closes it: ended, no more messages, and the next open is a new one', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const shown = await opened(f, ada.headers);
    await request(f.app).post(`${base()}/${shown.id}/close`).set(ada.headers).expect(200);
    expect((await events(f, ada.headers, shown.id)).state).toBe('ended');
    const late = await request(f.app)
      .post(`${base()}/${shown.id}/messages`)
      .set(ada.headers)
      .send({ clientId: 'c-9', text: 'still there?' });
    expect(late.status).toBe(400);
    expect((late.body as { error: { code: string } }).error.code).toBe('INVALID');
    const next = await opened(f, ada.headers);
    expect(next.id).not.toBe(shown.id);
  });

  it('limits open conversations per person', async () => {
    const f = await setup();
    await setting(f, 'ask.site.openPerPerson', 1);
    const ada = await f.person('ada@example.com', 'requester');
    const area = await f.area('Payments', { repositoryId: await f.repository(projectId) });
    const first = await opened(f, ada.headers);
    expect((await opened(f, ada.headers)).id).toBe(first.id);
    const second = await open(f, ada.headers, { kind: 'area', id: area.id });
    expect(second.status).toBe(429);
    expect(second.body).toEqual({
      error: {
        code: 'LIMIT_REACHED',
        message: 'A limit was reached.',
        reason: 'open_conversations',
      },
    });
    const both = await Promise.all([
      open(f, (await f.person('bob@example.com', 'requester')).headers),
      open(f, ada.headers, { kind: 'area', id: area.id }),
    ]);
    expect(both.map((reply) => reply.status)).toEqual([201, 429]);
    await request(f.app).post(`${base()}/${first.id}/close`).set(ada.headers).expect(200);
    expect((await open(f, ada.headers, { kind: 'area', id: area.id })).status).toBe(201);
  });

  it('limits messages per person per day and per customer per day, with when it frees up', async () => {
    const f = await setup();
    await setting(f, 'ask.site.messagesPerPersonPerDay', 2);
    await setting(f, 'ask.site.messagesPerCustomerPerDay', 3);
    const ada = await f.person('ada@example.com', 'requester');
    const bob = await f.person('bob@example.com', 'requester');
    const adas = await opened(f, ada.headers);
    const bobs = await opened(f, bob.headers);
    const send = (headers: Record<string, string>, id: string, clientId: string) =>
      request(f.app).post(`${base()}/${id}/messages`).set(headers).send({ clientId, text: 'hi' });
    expect((await send(ada.headers, adas.id, 'a1')).status).toBe(202);
    expect((await send(ada.headers, adas.id, 'a2')).status).toBe(202);
    const third = await send(ada.headers, adas.id, 'a3');
    expect(third.status).toBe(429);
    const error = (third.body as { error: { code: string; reason: string; retryAt: string } })
      .error;
    expect(error).toMatchObject({ code: 'LIMIT_REACHED', reason: 'messages_per_person' });
    expect(new Date(error.retryAt).getTime()).toBeGreaterThan(Date.now());
    expect(error.retryAt).toMatch(/T00:00:00\.000Z$/);
    expect((await send(ada.headers, adas.id, 'a1')).body).toEqual({
      data: { outcome: 'duplicate' },
    });
    expect((await send(bob.headers, bobs.id, 'b1')).status).toBe(202);
    const over = await send(bob.headers, bobs.id, 'b2');
    expect(over.status).toBe(429);
    expect((over.body as { error: { reason: string } }).error.reason).toBe('messages_per_customer');
  });

  it('keeps `site` out of the Ask access setting', async () => {
    const f = await setup();
    const reply = await request(f.h.app)
      .put('/api/settings/ask.access')
      .set(OPERATOR)
      .send({ value: 'site', scope: { level: 'global', id: null } });
    expect(reply.status).toBeGreaterThanOrEqual(400);
    expect(await getSettings().get(ASK_ACCESS)).not.toBe('site');
  });
});

async function mounted(id: string, sub: string) {
  const conversation = await getAskService().conversationOf(id);
  if (conversation === null) throw new Error('no conversation');
  return new ConversationToolsetsService({
    access: getConversationAccess,
    log: getAgentSessionLog,
  }).mount({ conversation, model: 'fake-model', opener: sub });
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

async function titleOf(f: SiteFixture, headers: Record<string, string>, areaId: string) {
  const reply = await request(f.app)
    .get(`/site/v1/products/${productId}/areas`)
    .set(headers)
    .expect(200);
  const rows = (reply.body as { data: { id: string; name: string; version: number }[] }).data;
  return rows.find((row) => row.id === areaId);
}

async function proposeRename(f: SiteFixture, who: { id: string; headers: Record<string, string> }) {
  const area = await f.area('Payments', { repositoryId: await f.repository(projectId) });
  const shown = await opened(f, who.headers);
  const tools = await mounted(shown.id, siteSubject(f.site.id, who.id));
  const rename = tools.toolsets
    .flatMap((server) => server.tools)
    .find((tool) => tool.name === 'area_rename');
  if (rename === undefined) throw new Error('area_rename not mounted');
  const before = f.h.approvals.all().length;
  const call = rename.handler(
    {
      customerId,
      opId: randomUUID(),
      areaId: area.id,
      title: 'Billing',
      baseVersion: area.version,
      reason: 'You asked for the new name.',
    },
    {
      callId: randomUUID(),
      emitEvent: (event: SessionEventBody) => {
        void getSessionHost().emit(keyOf(shown.id), event);
      },
    } as never,
  );
  for (let i = 0; i < 50 && f.h.approvals.all().length === before; i += 1) await settle();
  const request_ = f.h.approvals.all().at(-1);
  if (request_ === undefined || f.h.approvals.all().length === before)
    throw new Error('no card was filed');
  await settle();
  return { area, shown, call, proposalId: request_.id };
}

describe('site conversations: proposals', () => {
  it('applies an edit from conversation only after acceptance', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const path = `/site/v1/products/${productId}/requests`;
    const made = await request(f.app)
      .post(path)
      .set(ada.headers)
      .send({
        opId: randomUUID(),
        kind: 'request',
        title: 'Export',
        text: 'Export the list',
        projectId,
      })
      .expect(201);
    const { id, version } = (made.body as { data: { id: string; version: string } }).data;
    const shown = await opened(f, ada.headers);
    const tools = await mounted(shown.id, siteSubject(f.site.id, ada.id));
    const edit = tools.toolsets
      .flatMap((server) => server.tools)
      .find((tool) => tool.name === 'product_work_edit');
    if (!edit) throw new Error('edit missing');
    expect(edit.inputSchema).not.toHaveProperty('customerId');
    expect(edit.inputSchema).not.toHaveProperty('productId');
    const call = edit.handler(
      {
        workItemId: id,
        version,
        opId: randomUUID(),
        title: 'Export orders',
        text: 'Export all orders',
        areaIds: [],
        reason: 'Include all orders.',
      },
      {
        callId: randomUUID(),
        emitEvent: (event: SessionEventBody) => {
          void getSessionHost().emit(keyOf(shown.id), event);
        },
      } as never,
    );
    for (let i = 0; i < 50 && f.h.approvals.all().length === 0; i += 1) await settle();
    const proposal = f.h.approvals.all().at(-1);
    if (!proposal) throw new Error('no edit proposal: ' + JSON.stringify(await call));
    const read = async () =>
      (
        await request(f.app)
          .get(path + '/' + id)
          .set(ada.headers)
          .expect(200)
      ).body as unknown;
    expect(await read()).toMatchObject({ data: { title: 'Export' } });
    await request(f.app)
      .post(`${base()}/${shown.id}/proposals/${proposal.id}/accept`)
      .set(ada.headers)
      .expect(200);
    await call;
    expect(await read()).toMatchObject({
      data: { title: 'Export orders', text: 'Export all orders' },
    });
    await request(f.app)
      .post(`${base()}/${shown.id}/proposals/${proposal.id}/undo`)
      .set(ada.headers)
      .expect(200);
    expect(await read()).toMatchObject({ data: { title: 'Export', text: 'Export the list' } });
  });

  it('mounts the site list only, to its owner only', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'product_owner');
    const bob = await f.person('bob@example.com', 'product_owner');
    const shown = await opened(f, ada.headers);
    const own = await mounted(shown.id, siteSubject(f.site.id, ada.id));
    const names = own.toolsets
      .flatMap((server) => server.tools.map((tool) => tool.name))
      .toSorted(byText);
    expect(names).toEqual(
      [
        'area_archive',
        'area_create',
        'area_rename',
        'area_reparent',
        'note_add',
        'product_work_create',
        'product_work_edit',
        'site_areas',
        'site_place',
        'site_request',
        'site_request_progress',
        'site_requests',
        'site_show_image',
        'site_show_comparison',
      ].toSorted(byText),
    );
    const peers = await mounted(shown.id, siteSubject(f.site.id, bob.id));
    expect(peers.toolsets.flatMap((server) => server.tools)).toEqual([]);
    const operators = await mounted(shown.id, 'auth0|operator');
    expect(operators.toolsets.flatMap((server) => server.tools)).toEqual([]);
  });

  it('changes nothing before the card of a reversible write is accepted, whoever the person is', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'super_admin', { kind: 'everything' });
    const { area, shown, call, proposalId } = await proposeRename(f, ada);
    expect((await titleOf(f, ada.headers, area.id))?.name).toBe('Payments');
    const pending = await events(f, ada.headers, shown.id);
    const card = pending.events.find((event) => event.type === 'proposal');
    expect(card).toEqual({
      type: 'proposal',
      seq: expect.any(Number) as number,
      at: expect.any(String) as string,
      id: proposalId,
      summary: 'Rename an area to “Billing”',
      reason: 'You asked for the new name.',
    });
    expect(JSON.stringify(pending)).not.toContain('area_rename');
    const accepted = await request(f.app)
      .post(`${base()}/${shown.id}/proposals/${proposalId}/accept`)
      .set(ada.headers);
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    expect(accepted.body).toEqual({ data: { done: true } });
    const outcome = (await call) as { structuredContent?: unknown; content?: unknown };
    expect(JSON.stringify(outcome)).not.toContain(area.id);
    expect((await titleOf(f, ada.headers, area.id))?.name).toBe('Billing');
    const after = await events(f, ada.headers, shown.id);
    const mine = after.events
      .filter((event) => event['id'] === proposalId)
      .map((event) => event.type);
    expect(mine).toEqual(['proposal', 'proposal.decided', 'proposal.undoable']);
    expect(after.events.find((event) => event.type === 'proposal.decided')).toMatchObject({
      outcome: 'accepted',
    });

    const undone = await request(f.app)
      .post(`${base()}/${shown.id}/proposals/${proposalId}/undo`)
      .set(ada.headers);
    expect(undone.status, JSON.stringify(undone.body)).toBe(200);
    expect((await titleOf(f, ada.headers, area.id))?.name).toBe('Payments');
    const last = (await events(f, ada.headers, shown.id)).events.at(-1);
    expect(last).toMatchObject({ type: 'proposal.decided', id: proposalId, outcome: 'undone' });
    expect(JSON.stringify(await events(f, ada.headers, shown.id))).not.toContain('area_rename');
  });

  it('dismisses a proposal: nothing changes and it is not found a second place', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'product_owner');
    const bob = await f.person('bob@example.com', 'product_owner');
    const { area, shown, call, proposalId } = await proposeRename(f, ada);
    await request(f.app)
      .post(`${base()}/${shown.id}/proposals/${proposalId}/accept`)
      .set(bob.headers)
      .expect(404);
    const bobs = await opened(f, bob.headers);
    await request(f.app)
      .post(`${base()}/${bobs.id}/proposals/${proposalId}/accept`)
      .set(bob.headers)
      .expect(404);
    await request(f.app)
      .post(`${base()}/${shown.id}/proposals/${randomUUID()}/accept`)
      .set(ada.headers)
      .expect(404);
    const operator = await request(f.h.app)
      .post(`/api/conversations/${shown.id}/approvals/${proposalId}/approve`)
      .set(OPERATOR);
    expect(operator.status).toBe(404);
    expect((await titleOf(f, ada.headers, area.id))?.name).toBe('Payments');
    const dismissed = await request(f.app)
      .post(`${base()}/${shown.id}/proposals/${proposalId}/dismiss`)
      .set(ada.headers);
    expect(dismissed.status, JSON.stringify(dismissed.body)).toBe(200);
    await call;
    expect((await titleOf(f, ada.headers, area.id))?.name).toBe('Payments');
    const decided = (await events(f, ada.headers, shown.id)).events.find(
      (event) => event.type === 'proposal.decided',
    );
    expect(decided).toMatchObject({ id: proposalId, outcome: 'dismissed' });
    await request(f.app)
      .post(`${base()}/${shown.id}/proposals/${proposalId}/undo`)
      .set(ada.headers)
      .expect(404);
  });

  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  );

  it('shows a bounded before and after comparison without exposing model output fields', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const shown = await opened(f, ada.headers);
    const tools = await mounted(shown.id, siteSubject(f.site.id, ada.id));
    const show = tools.toolsets
      .flatMap((server) => server.tools)
      .find((tool) => tool.name === 'site_show_comparison');
    if (!show) throw new Error('no comparison');
    const region = {
      label: 'Header',
      layout: 'row',
      change: 'changed',
      items: [{ label: 'Orders', type: 'heading', change: 'unchanged' }],
    };
    const view = {
      title: 'Export from Orders',
      why: 'Keep the action near the list',
      surface: 'Orders',
      before: [region],
      after: [
        {
          ...region,
          items: [...region.items, { label: 'Export', type: 'button', change: 'added' }],
        },
      ],
    };
    await expect(show.handler({ ...view, after: [] }, {} as never)).rejects.toThrow();
    await show.handler({ ...view, html: 'internal markup' }, {} as never);
    const turns = await events(f, ada.headers, shown.id);
    expect(turns.events.find((turn) => turn['comparison'])).toMatchObject({
      type: 'answer',
      comparison: view,
    });
    expect(JSON.stringify(turns)).not.toContain('internal markup');
  });

  it('shows an image from the code it reads: its own event, served to its person only', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const bob = await f.person('bob@example.com', 'product_owner');
    const shown = await opened(f, ada.headers);
    f.h.conversationImages.put(shown.id, 'web/docs/screens/orders.png', PNG);
    f.h.conversationImages.put(shown.id, 'web/README.md', Buffer.from('# readme'));
    f.h.conversationImages.put(shown.id, 'web/fake.png', Buffer.from('not an image'));
    const tools = await mounted(shown.id, siteSubject(f.site.id, ada.id));
    const show = tools.toolsets
      .flatMap((server) => server.tools)
      .find((tool) => tool.name === 'site_show_image');
    if (show === undefined) throw new Error('site_show_image not mounted');
    const call = (path: string) =>
      show.handler({ path, label: 'The Orders page' }, undefined as never);
    for (const path of ['web/missing.png', 'web/README.md', 'web/fake.png', '../other/x.png'])
      await expect(call(path), path).rejects.toThrow(/NOT_FOUND/);
    expect(await call('web/docs/screens/orders.png')).toEqual({ shown: true });

    const page = await events(f, ada.headers, shown.id);
    const images = page.events.filter((event) => event.type === 'image');
    expect(images).toEqual([
      {
        type: 'image',
        seq: expect.any(Number) as number,
        at: expect.any(String) as string,
        id: expect.any(String) as string,
        fileId: expect.any(String) as string,
        label: 'The Orders page',
      },
    ]);
    expect(JSON.stringify(page)).not.toContain('orders.png');
    const fileId = images[0]?.['fileId'] as string;
    const files = `/site/v1/products/${productId}/files/${fileId}`;
    const served = await request(f.app).get(files).set(ada.headers).buffer(true).expect(200);
    expect(served.headers['content-type']).toBe('image/png');
    expect(served.headers['cache-control']).toBe('no-store');
    expect(served.headers['content-disposition']).toBe('inline');
    expect(Buffer.compare(served.body as Buffer, PNG)).toBe(0);
    await request(f.app).get(files).set(bob.headers).expect(404);
    await request(f.app)
      .get(`/site/v1/products/${f.otherProductId}/files/${fileId}`)
      .set(ada.headers)
      .expect(404);
    const operator = await request(f.h.app)
      .get(`/api/attachments/${fileId}?customerId=${customerId}`)
      .set(OPERATOR);
    expect(operator.status).toBe(404);
    const listed = await request(f.h.app)
      .get(
        `/api/attachments?customerId=${customerId}&ownerKind=site_conversation&ownerId=${shown.id}`,
      )
      .set(OPERATOR);
    expect(listed.status).toBe(404);
    const removed = await request(f.h.app).delete(`/api/attachments/${fileId}`).set(OPERATOR);
    expect(removed.status).toBe(409);
    await request(f.app).get(files).set(ada.headers).expect(200);
  });

  it('refuses an accept after the grant behind it was removed', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const manage = await f.people.give(ada.id, 'product_owner', {
      kind: 'customer',
      id: customerId,
    });
    const { area, shown, proposalId } = await proposeRename(f, ada);
    await f.people.remove(manage.id);
    const accepted = await request(f.app)
      .post(`${base()}/${shown.id}/proposals/${proposalId}/accept`)
      .set(ada.headers);
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(403);
    expect((accepted.body as { error: { code: string } }).error.code).toBe('NOT_ALLOWED');
    expect((await titleOf(f, ada.headers, area.id))?.name).toBe('Payments');
  });
});
