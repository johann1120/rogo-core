import { randomUUID } from 'node:crypto';
import { siteConversationEventsReplySchema } from '@rogo/site-api';
import pino from 'pino';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getAskService } from '../../src/agent-execution/core/assist/AskService.js';
import { ConversationToolsetsService } from '../../src/agent-execution/core/conversations/toolsets.js';
import { ConversationWorkspacesService } from '../../src/agent-execution/core/conversations/workspaces.js';
import { getAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import { getConversationAccess } from '../../src/agent-execution/core/ports/ConversationAccess.port.js';
import { getConversationStore } from '../../src/agent-execution/core/ports/ConversationStore.port.js';
import {
  getConversations,
  registerConversations,
} from '../../src/agent-execution/core/ports/Conversations.port.js';
import { registerConversationWorkspaces } from '../../src/agent-execution/core/ports/ConversationWorkspaces.port.js';
import { getSessionHost } from '../../src/agent-execution/core/ports/SessionHost.port.js';
import type { SessionEventBody } from '../../src/agent-execution/core/ports/session-tools.js';
import { ASK_ACCESS } from '../../src/platform/core/domain/settings/ask.js';
import { getSettings } from '../../src/platform/core/ports/Settings.port.js';
import { SiteSettings } from '../../src/platform/core/site-settings/SiteSettings.js';
import { withPlaces } from '../../src/shared/core/domain/access-scope.js';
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
  current?: boolean;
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
    await started(f, ada.headers, shown.id);
    const params = f.h.intake.sessions.lastOpen(keyOf(shown.id)).params;
    expect(pinned.toSorted(byText)).toEqual(ids.toSorted(byText));
    expect(params.additionalDirectories?.toSorted(byText)).toEqual(
      ids.map((id) => `/code/${id}`).toSorted(byText),
    );
    expect(params.confineReads).toBe(true);
    for (const id of ids) expect(params.systemPromptAppend).toContain(`Take payment ${id}`);
    expect(params.systemPromptAppend).toContain('product_work_create');
    for (const tool of [
      'site_draw_diagram',
      'site_show_mockup',
      'site_show_comparison',
      'site_show_activity',
      'site_show_image',
      'site_make_file',
    ])
      expect(params.systemPromptAppend).toContain(tool);
    expect(params.systemPromptAppend).toContain('never say you cannot draw or make an image');
    expect(params.systemPromptAppend).toContain('write a Markdown table');
    expect(params.systemPromptAppend).toContain(
      'Never draw boxes, screens or tables out of characters',
    );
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
      current: true,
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
    expect(f.h.intake.sessions.given(keyOf(shown.id))).toEqual([]);
    await started(f, ada.headers, shown.id);
    expect(f.h.intake.sessions.given(keyOf(shown.id))).toHaveLength(1);
    expect(f.h.intake.sessions.given(keyOf(shown.id))[0]).toContain('Hello');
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
    const onArea = await open(f, ada.headers, { kind: 'area', id: area.id });
    expect(onArea.status, JSON.stringify(onArea.body)).toBe(201);
    const areaShown = (onArea.body as { data: Shown }).data;
    expect(areaShown.subject).toEqual({ kind: 'area', id: area.id });
    expect(areaShown.title).toBe('Payments');
    expect(areaShown.current).toBe(false);
    const first = await opened(f, ada.headers);
    const again = await opened(f, ada.headers);
    expect(again.id).toBe(first.id);
    const bobs = await opened(f, bob.headers);
    expect(bobs.id).not.toBe(first.id);
    const mine = await request(f.app).get(base()).set(ada.headers).expect(200);
    const listed = (mine.body as { data: { conversations: Shown[] } }).data.conversations;
    expect(listed.map((row) => row.id).toSorted(byText)).toEqual(
      [first.id, areaShown.id].toSorted(byText),
    );
    expect(f.h.intake.sessions.opened.filter((s) => s.key === keyOf(first.id))).toHaveLength(0);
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

  it('sends a message with its priority, and refuses the same id sent at another', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const shown = await opened(f, ada.headers);
    const send = (body: object) =>
      request(f.app).post(`${base()}/${shown.id}/messages`).set(ada.headers).send(body);
    await send({ clientId: 'c-1', text: 'Plain' }).expect(202);
    await f.h.intake.sessions.untilOpen(keyOf(shown.id));
    await send({ clientId: 'c-2', text: 'Steer', priority: 'now' }).expect(202);
    await send({ clientId: 'c-3', text: 'Later', priority: 'next' }).expect(202);
    await send({ clientId: 'c-5', text: 'Default' }).expect(202);
    const sent = f.h.intake.sessions.sent.filter((row) => row.key === keyOf(shown.id));
    expect(sent.map((row) => [row.text.includes('Steer'), row.priority])).toEqual([
      [true, 'now'],
      [false, 'next'],
      [false, 'next'],
    ]);
    expect((await send({ clientId: 'c-2', text: 'Steer', priority: 'now' })).body).toEqual({
      data: { outcome: 'duplicate' },
    });
    const reused = await send({ clientId: 'c-2', text: 'Steer', priority: 'next' });
    expect(reused.status).toBe(400);
    expect(reused.body).toMatchObject({ error: { reason: 'operation_reused' } });
    await send({ clientId: 'c-4', text: 'x', priority: 'soon' }).expect(400);
  });

  it('stops the running turn for its person only, and shows Stopped once', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const bob = await f.person('bob@example.com', 'product_owner');
    const shown = await opened(f, ada.headers);
    const stop = (headers: Record<string, string>, at = base()) =>
      request(f.app).post(`${at}/${shown.id}/stop`).set(headers);
    await stop(ada.headers).expect(202);
    expect(f.h.intake.sessions.interrupts).toEqual([]);
    await request(f.app)
      .post(`${base()}/${shown.id}/messages`)
      .set(ada.headers)
      .send({ clientId: 'c-1', text: 'Build the export' })
      .expect(202);
    await f.h.intake.sessions.untilOpen(keyOf(shown.id));
    await request(f.app)
      .post(`${base()}/${shown.id}/messages`)
      .set(ada.headers)
      .send({ clientId: 'c-2', text: 'With a CSV option' })
      .expect(202);
    await stop(bob.headers).expect(404);
    await stop(ada.headers, `/site/v1/products/${f.otherProductId}/conversations`).expect(404);
    expect(f.h.intake.sessions.interrupts).toEqual([]);
    expect((await stop(ada.headers).expect(202)).body).toEqual({ data: { done: true } });
    await stop(ada.headers).expect(202);
    expect(f.h.intake.sessions.interrupts).toEqual([keyOf(shown.id)]);
    const page = await events(f, ada.headers, shown.id);
    const stopped = page.events.filter((event) => event['text'] === 'Stopped');
    expect(stopped).toEqual([
      {
        type: 'answer',
        seq: expect.any(Number) as number,
        at: expect.any(String) as string,
        id: expect.any(String) as string,
        text: 'Stopped',
        notAnswered: true,
      },
    ]);
    expect(siteConversationEventsReplySchema.safeParse({ data: page }).success).toBe(true);
  });

  it('sends at the normal length when the settings cannot be read', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const shown = await opened(f, ada.headers);
    const read = vi
      .spyOn(SiteSettings.prototype, 'conversation')
      .mockRejectedValue(new Error('down'));
    try {
      await request(f.app)
        .post(`${base()}/${shown.id}/messages`)
        .set(ada.headers)
        .send({ clientId: 'c-1', text: 'Hello' })
        .expect(202);
    } finally {
      read.mockRestore();
    }
    await f.h.intake.sessions.untilOpen(keyOf(shown.id));
    const sent = f.h.intake.sessions.given(keyOf(shown.id)).at(-1);
    expect(sent).toContain('Hello');
    expect(sent).not.toContain('<reply-length>');
  });

  it('names and pins a conversation for its person only, closed too, and finds it by q', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const bob = await f.person('bob@example.com', 'product_owner');
    const first = await opened(f, ada.headers);
    const patch = (id: string, headers: Record<string, string>, body: object, at = base()) =>
      request(f.app).patch(`${at}/${id}`).set(headers).send(body);
    await patch(first.id, bob.headers, { name: 'Mine' }).expect(404);
    await patch(first.id, ada.headers, { name: 'x'.repeat(81) }).expect(400);
    await patch(first.id, ada.headers, {}).expect(400);
    await patch(
      first.id,
      ada.headers,
      { name: 'Mine' },
      `/site/v1/products/${f.otherProductId}/conversations`,
    ).expect(404);
    const named = await patch(first.id, ada.headers, {
      name: ' Export plan ',
      pinned: true,
    }).expect(200);
    expect(named.body).toMatchObject({ data: { id: first.id, name: 'Export plan', pinned: true } });
    for (let i = 0; i < 51; i += 1)
      await request(f.app)
        .post(`/site/v1/products/${productId}/conversation/next`)
        .set(ada.headers)
        .expect(201);
    const list = (query = '') =>
      request(f.app).get(`${base()}${query}`).set(ada.headers).expect(200);
    const page = (await list()).body as {
      data: { conversations: { id: string }[]; pinned?: { id: string; name?: string }[] };
    };
    expect(page.data.conversations.map((row) => row.id)).not.toContain(first.id);
    expect(page.data.pinned).toMatchObject([{ id: first.id, name: 'Export plan', pinned: true }]);
    const found = (await list('?q=export')).body as {
      data: { conversations: { id: string }[]; pinned?: { id: string }[] };
    };
    expect(found.data.conversations.map((row) => row.id)).toEqual([first.id]);
    await patch(first.id, ada.headers, { name: null, pinned: false }).expect(200);
    const unpinned = (await list()).body as { data: { pinned?: unknown } };
    expect(unpinned.data).not.toHaveProperty('pinned');
    const plain = (await list('?q=export')).body as { data: { conversations: unknown[] } };
    expect(plain.data.conversations).toEqual([]);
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
    const given = f.h.intake.sessions.given(keyOf(shown.id));
    expect(given.filter((text) => text.includes('Add an export button'))).toHaveLength(1);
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

  it('closes one on a subject: ended, no more messages, and the next open is a new one', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const area = await f.area('Payments', { repositoryId: await f.repository(projectId) });
    const onArea = async () => {
      const reply = await open(f, ada.headers, { kind: 'area', id: area.id });
      expect(reply.status, JSON.stringify(reply.body)).toBe(201);
      return (reply.body as { data: Shown }).data;
    };
    const shown = await onArea();
    await request(f.app).post(`${base()}/${shown.id}/close`).set(ada.headers).expect(200);
    expect((await events(f, ada.headers, shown.id)).state).toBe('ended');
    const late = await request(f.app)
      .post(`${base()}/${shown.id}/messages`)
      .set(ada.headers)
      .send({ clientId: 'c-9', text: 'still there?' });
    expect(late.status).toBe(404);
    const next = await onArea();
    expect(next.id).not.toBe(shown.id);
  });

  it('limits open conversations per person', async () => {
    const f = await setup();
    await setting(f, 'ask.site.openPerPerson', 1);
    const ada = await f.person('ada@example.com', 'requester');
    const area = await f.area('Payments', { repositoryId: await f.repository(projectId) });
    const other = await f.area('Refunds', { repositoryId: await f.repository(projectId) });
    const firstReply = await open(f, ada.headers, { kind: 'area', id: other.id });
    expect(firstReply.status, JSON.stringify(firstReply.body)).toBe(201);
    const first = (firstReply.body as { data: Shown }).data;
    const again = await open(f, ada.headers, { kind: 'area', id: other.id });
    expect((again.body as { data: Shown }).data.id).toBe(first.id);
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

const currentPath = (product: string = productId) => `/site/v1/products/${product}/conversation`;

async function current(f: SiteFixture, headers: Record<string, string>): Promise<Shown> {
  const reply = await request(f.app).get(currentPath()).set(headers);
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  return (reply.body as { data: Shown }).data;
}

async function onSubject(
  f: SiteFixture,
  headers: Record<string, string>,
  subject: Record<string, string>,
): Promise<Shown> {
  const reply = await open(f, headers, subject);
  expect(reply.status, JSON.stringify(reply.body)).toBe(201);
  return (reply.body as { data: Shown }).data;
}

describe('site conversations: one per person and place', () => {
  it('finds or opens the current one and closes the earlier ones, which stay readable', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const bob = await f.person('bob@example.com', 'requester');
    const area = await f.area('Payments', { repositoryId: await f.repository(projectId) });
    const earlier = await onSubject(f, ada.headers, { kind: 'area', id: area.id });
    const bobs = await onSubject(f, bob.headers, { kind: 'area', id: area.id });
    const shown = await current(f, ada.headers);
    expect(shown).toMatchObject({ subject: { kind: 'product' }, current: true });
    expect((await current(f, ada.headers)).id).toBe(shown.id);
    const listed = (
      (await request(f.app).get(base()).set(ada.headers).expect(200)).body as {
        data: { conversations: Shown[] };
      }
    ).data.conversations;
    expect(listed.map((row) => [row.id, row.state === 'ended', row.current])).toEqual(
      expect.arrayContaining([
        [shown.id, false, true],
        [earlier.id, true, false],
      ]),
    );
    expect((await events(f, ada.headers, earlier.id)).state).toBe('ended');
    expect((await getConversationStore().get(bobs.id))?.state).toBe('open');
    expect((await current(f, bob.headers)).id).not.toBe(shown.id);
  });

  it('pages the person’s conversations past the first 50 and refuses a cursor it did not give', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const earlier = await onSubject(f, ada.headers, PRODUCT);
    const row = await getConversationStore().get(earlier.id);
    if (row === null) throw new Error('Expected the row');
    const record = {
      ...row,
      state: undefined,
      createdAt: undefined,
      lastActivityAt: undefined,
      closedAt: undefined,
    };
    for (let index = 0; index < 55; index += 1) {
      const id = randomUUID();
      await getConversationStore().create({ ...record, id, sessionKey: keyOf(id) });
    }
    const first = (await request(f.app).get(base()).set(ada.headers).expect(200)).body as {
      data: { conversations: Shown[]; older: string | null };
    };
    expect(first.data.older).toEqual(expect.any(String));
    const second = (
      await request(f.app)
        .get(`${base()}?before=${first.data.older ?? ''}`)
        .set(ada.headers)
        .expect(200)
    ).body as { data: { conversations: Shown[]; older: string | null } };
    expect(second.data.older).toBeNull();
    const ids = [...first.data.conversations, ...second.data.conversations].map((item) => item.id);
    expect(ids.filter((id) => id === earlier.id)).toHaveLength(1);
    const refused = await request(f.app).get(`${base()}?before=bm90LWEtY3Vyc29y`).set(ada.headers);
    expect(refused.status).toBe(400);
    expect((refused.body as { error: { code: string } }).error.code).toBe('INVALID');
  });

  it('opens one for two calls at once', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const [a, b] = await Promise.all([
      request(f.app).get(currentPath()).set(ada.headers),
      request(f.app).get(currentPath()).set(ada.headers),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const id = (a.body as { data: Shown }).data.id;
    expect((b.body as { data: Shown }).data.id).toBe(id);
    await started(f, ada.headers, id);
    expect(f.h.intake.sessions.opened.filter((s) => s.key === keyOf(id))).toHaveLength(1);
  });

  it('finishes an interrupted cleanup on the next call', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const area = await f.area('Payments', { repositoryId: await f.repository(projectId) });
    const earlier = await onSubject(f, ada.headers, { kind: 'area', id: area.id });
    const real = getConversations();
    let failures = 1;
    registerConversations(
      new Proxy(real, {
        get(target, name, receiver) {
          if (name === 'close')
            return (id: string, by: string) => {
              if (failures > 0) {
                failures -= 1;
                return Promise.reject(new Error('store down'));
              }
              return target.close(id, by);
            };
          return Reflect.get(target, name, receiver) as unknown;
        },
      }),
    );
    const shown = await current(f, ada.headers);
    expect((await getConversationStore().get(earlier.id))?.state).toBe('open');
    expect((await current(f, ada.headers)).id).toBe(shown.id);
    expect((await getConversationStore().get(earlier.id))?.state).toBe('closed');
  });

  it('refuses a Viewer and a person with no role at the place', async () => {
    const f = await setup();
    const vera = await f.person('vera@example.com', 'viewer');
    const nobody = await f.person('nobody@example.com');
    await request(f.app).get(currentPath()).set(vera.headers).expect(403);
    await request(f.app).get(currentPath()).set(nobody.headers).expect(404);
    await request(f.app).get(currentPath(f.other.productId)).set(vera.headers).expect(404);
  });

  it('refuses messages, answers, decisions and undo on a closed one, and keeps its events', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const area = await f.area('Payments', { repositoryId: await f.repository(projectId) });
    const earlier = await onSubject(f, ada.headers, { kind: 'area', id: area.id });
    await current(f, ada.headers);
    const one = `${base()}/${earlier.id}`;
    await request(f.app)
      .post(`${one}/messages`)
      .set(ada.headers)
      .send({ clientId: 'c-1', text: 'hello' })
      .expect(404);
    await request(f.app)
      .post(`${one}/answers`)
      .set(ada.headers)
      .send({ questionId: 'q', answers: [{ questionId: 'a', text: 'Yes' }] })
      .expect(404);
    for (const act of ['accept', 'dismiss', 'undo'])
      await request(f.app)
        .post(`${one}/proposals/${randomUUID()}/${act}`)
        .set(ada.headers)
        .expect(404);
    expect((await events(f, ada.headers, earlier.id)).state).toBe('ended');
  });

  it('starts the next one: the shown one ends and stays in the list, the new one is current', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const shown = await current(f, ada.headers);
    const reply = await request(f.app).post(`${currentPath()}/next`).set(ada.headers);
    expect(reply.status, JSON.stringify(reply.body)).toBe(201);
    const next = (reply.body as { data: Shown }).data;
    expect(next.id).not.toBe(shown.id);
    expect(next.current).toBe(true);
    expect((await current(f, ada.headers)).id).toBe(next.id);
    expect((await events(f, ada.headers, shown.id)).state).toBe('ended');
    expect((await events(f, ada.headers, next.id)).events).toEqual([]);
    const listed = (
      (await request(f.app).get(base()).set(ada.headers).expect(200)).body as {
        data: { conversations: Shown[] };
      }
    ).data.conversations;
    expect(listed.map((row) => [row.id, row.state, row.current])).toEqual([
      [next.id, expect.any(String), true],
      [shown.id, 'ended', false],
    ]);
    const bob = await f.person('bob@example.com', 'viewer');
    await request(f.app).post(`${currentPath()}/next`).set(bob.headers).expect(403);
  });

  it('keeps an old client working beside a new one: open hands back the current, close refuses it', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const area = await f.area('Payments', { repositoryId: await f.repository(projectId) });
    const shown = await current(f, ada.headers);
    expect((await onSubject(f, ada.headers, { kind: 'area', id: area.id })).id).toBe(shown.id);
    expect((await opened(f, ada.headers)).id).toBe(shown.id);
    const closing = await request(f.app).post(`${base()}/${shown.id}/close`).set(ada.headers);
    expect(closing.status).toBe(403);
    expect((closing.body as { error: { code: string } }).error.code).toBe('NOT_ALLOWED');
    expect((await current(f, ada.headers)).id).toBe(shown.id);
    await request(f.app)
      .post(`${base()}/${shown.id}/messages`)
      .set(ada.headers)
      .send({ clientId: 'c-1', text: 'Where is the export?' })
      .expect(202);
  });
});

async function talked(f: SiteFixture, headers: Record<string, string>): Promise<Shown> {
  const shown = await current(f, headers);
  const emit = (event: Record<string, unknown>) =>
    getSessionHost().emit(keyOf(shown.id), event as never);
  await request(f.app)
    .post(`${base()}/${shown.id}/messages`)
    .set(headers)
    .send({ clientId: 'c-1', text: 'Where is the export?' })
    .expect(202);
  await emit({
    kind: 'agent.text',
    actor: 'agent',
    refId: 'a1',
    state: 'done',
    text: 'On the Orders page.',
  });
  await request(f.app)
    .post(`${base()}/${shown.id}/messages`)
    .set(headers)
    .send({ clientId: 'c-2', text: 'And as a CSV?' })
    .expect(202);
  return shown;
}

describe('site conversations: re-open', () => {
  it('starts fresh with the earlier conversation before the message, and marks it summarised', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const shown = await talked(f, ada.headers);
    f.h.intake.sessions.resumes = false;
    await getAskService().reopen(shown.id, 'And as a CSV?', siteSubject(f.site.id, ada.id));
    const reopened = f.h.intake.sessions.lastOpen(keyOf(shown.id));
    expect(reopened.resumePrompt).toBe('And as a CSV?');
    expect(reopened.params.initialPrompt).toContain('<earlier-conversation>');
    expect(reopened.params.initialPrompt).toContain('Where is the export?');
    expect(reopened.params.initialPrompt).toContain('On the Orders page.');
    expect(reopened.params.initialPrompt.endsWith('And as a CSV?')).toBe(true);
    const sent = await events(f, ada.headers, shown.id);
    const marker = sent.events.find((event) => event['summarised'] !== undefined);
    const lastBefore = sent.events.findLast(
      (event) => event.type === 'answer' && event['summarised'] === undefined,
    );
    expect(marker).toMatchObject({ type: 'answer', summarised: { upToSeq: lastBefore?.seq } });
  });

  it('resumes with the message alone and no marker', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const shown = await talked(f, ada.headers);
    f.h.intake.sessions.resumes = true;
    await getAskService().reopen(shown.id, 'And as a CSV?', siteSubject(f.site.id, ada.id));
    expect(f.h.intake.sessions.lastOpen(keyOf(shown.id)).resumePrompt).toBe('And as a CSV?');
    const sent = await events(f, ada.headers, shown.id);
    expect(sent.events.some((event) => event['summarised'] !== undefined)).toBe(false);
  });

  it('re-opens an Ask outside a site as before', async () => {
    const f = await setup();
    const reply = await request(f.h.app)
      .post('/api/assist')
      .set(OPERATOR)
      .send({ kind: 'product', subjectId: productId });
    expect(reply.status, JSON.stringify(reply.body)).toBe(201);
    const id = (reply.body as { data: { id: string } }).data.id;
    await getAskService().reopen(id, 'again', 'auth0|operator');
    const reopened = f.h.intake.sessions.lastOpen(keyOf(id));
    expect(reopened.params.initialPrompt).toBe('again');
    expect(reopened.resumePrompt).toBeUndefined();
  });
});

async function viewed(f: SiteFixture) {
  const ada = await f.person('ada@example.com', 'requester');
  const parent = await f.area('Payments', { repositoryId: await f.repository(projectId) });
  const area = await f.area('Cards', { parentId: parent.id });
  const shown = await current(f, ada.headers);
  const send = (body: Record<string, unknown>) =>
    request(f.app).post(`${base()}/${shown.id}/messages`).set(ada.headers).send(body);
  return { ada, area, shown, send };
}

describe('site conversations: what the person is looking at', () => {
  it('frames the turn with what is open, shows the labels and not the framing', async () => {
    const f = await setup();
    const { ada, area, shown, send } = await viewed(f);
    await send({
      clientId: 'c-1',
      text: 'Rename this',
      viewing: [
        { kind: 'area', id: area.id },
        { kind: 'area', id: area.id },
      ],
    }).expect(202);
    await f.h.intake.sessions.untilOpen(keyOf(shown.id));
    const sent = f.h.intake.sessions.given(keyOf(shown.id)).at(-1);
    expect(sent).toContain('<viewing>');
    expect(sent).toContain('- Area Payments › Cards');
    expect(sent?.endsWith('Rename this')).toBe(true);
    const message = (await events(f, ada.headers, shown.id)).events.find(
      (event) => event.type === 'message',
    );
    expect(message).toMatchObject({ text: 'Rename this', viewing: ['Area Payments › Cards'] });
    expect(JSON.stringify(message)).not.toContain('<viewing>');
  });

  it('refuses an entry the person cannot read before anything is echoed', async () => {
    const f = await setup();
    const { ada, shown, send } = await viewed(f);
    for (const viewing of [
      [{ kind: 'area', id: randomUUID() }],
      [{ kind: 'request', id: randomUUID() }],
    ])
      await send({ clientId: 'c-1', text: 'Hello', viewing }).expect(404);
    expect(
      (await events(f, ada.headers, shown.id)).events.filter((event) => event.type === 'message'),
    ).toEqual([]);
    await send({ clientId: 'c-1', text: 'Hello' }).expect(202);
  });

  it('answers a retry as a duplicate and a changed retry as reused', async () => {
    const f = await setup();
    const { area, send } = await viewed(f);
    const body = { clientId: 'c-1', text: 'Hello', viewing: [{ kind: 'area', id: area.id }] };
    expect((await send(body).expect(202)).body).toEqual({ data: { outcome: 'sent' } });
    expect((await send(body).expect(202)).body).toEqual({ data: { outcome: 'duplicate' } });
    const changed = await send({ clientId: 'c-1', text: 'Hello' });
    expect(changed.status).toBe(400);
    expect(changed.body).toMatchObject({ error: { reason: 'operation_reused' } });
  });

  it('keeps the viewing of a held message when the answers flush it', async () => {
    const f = await setup();
    const { ada, area, shown, send } = await viewed(f);
    await getSessionHost().emit(keyOf(shown.id), {
      kind: 'agent.questions',
      actor: 'agent',
      refId: 'b-1',
      questions: [{ id: 'q1', question: 'Which one?' }],
      status: 'asked',
    } as never);
    await send({
      clientId: 'c-1',
      text: 'Also this',
      viewing: [{ kind: 'area', id: area.id }],
    }).expect(202);
    const held = f.h.intake.sessions.sent.filter((row) => row.key === keyOf(shown.id));
    expect(held.some((row) => row.text.includes('Also this'))).toBe(false);
    await f.h.intake.sessions.park(keyOf(shown.id), 'idle');
    await request(f.app)
      .post(`${base()}/${shown.id}/answers`)
      .set(ada.headers)
      .send({ questionId: 'b-1', answers: [{ questionId: 'q1', text: 'Cards' }] })
      .expect(202);
    await vi.waitFor(() => {
      const prompt = f.h.intake.sessions.lastOpen(keyOf(shown.id)).params.initialPrompt;
      expect(prompt).toContain('Also this');
      expect(prompt).toContain('- Area Payments › Cards');
    });
  });

  it('asks for the length the person chose, and keeps it on a held message', async () => {
    const f = await setup();
    const { ada, area, shown, send } = await viewed(f);
    const settings = '/site/v1/me/settings/conversation';
    const reply = await request(f.app).get(settings).set(ada.headers).expect(200);
    const saved = (reply.body as { data: Record<string, unknown> }).data;
    await request(f.app)
      .put(settings)
      .set(ada.headers)
      .send({ ...saved, replyLength: 'short' })
      .expect(200);
    await send({ clientId: 'c-1', text: 'What changed?' }).expect(202);
    await f.h.intake.sessions.untilOpen(keyOf(shown.id));
    const sent = f.h.intake.sessions.given(keyOf(shown.id)).at(-1);
    expect(sent).toContain('<reply-length>');
    expect(sent).toContain('at most 5 short lines');
    const message = (await events(f, ada.headers, shown.id)).events.find(
      (event) => event.type === 'message',
    );
    expect(JSON.stringify(message)).not.toContain('reply-length');
    await getSessionHost().emit(keyOf(shown.id), {
      kind: 'agent.questions',
      actor: 'agent',
      refId: 'b-1',
      questions: [{ id: 'q1', question: 'Which one?' }],
      status: 'asked',
    } as never);
    await request(f.app)
      .put(settings)
      .set(ada.headers)
      .send({ ...saved, replyLength: 'detailed' })
      .expect(200);
    await send({
      clientId: 'c-2',
      text: 'Also this',
      viewing: [{ kind: 'area', id: area.id }],
    }).expect(202);
    await f.h.intake.sessions.park(keyOf(shown.id), 'idle');
    await request(f.app)
      .post(`${base()}/${shown.id}/answers`)
      .set(ada.headers)
      .send({ questionId: 'b-1', answers: [{ questionId: 'q1', text: 'Cards' }] })
      .expect(202);
    await vi.waitFor(() => {
      const prompt = f.h.intake.sessions.lastOpen(keyOf(shown.id)).params.initialPrompt;
      expect(prompt).toContain('Also this');
      expect(prompt).toContain('Answer fully, with reasons and examples.');
    });
  });

  it('adds no length line at the normal length', async () => {
    const f = await setup();
    const { shown, send } = await viewed(f);
    await send({ clientId: 'c-1', text: 'Hello' }).expect(202);
    await f.h.intake.sessions.untilOpen(keyOf(shown.id));
    expect(f.h.intake.sessions.given(keyOf(shown.id)).at(-1)).not.toContain('<reply-length>');
  });

  it('leaves the turn of an Ask outside a site as it was', async () => {
    const f = await setup();
    const reply = await request(f.h.app)
      .post('/api/assist')
      .set(OPERATOR)
      .send({ kind: 'product', subjectId: productId });
    const id = (reply.body as { data: { id: string } }).data.id;
    await request(f.h.app)
      .post(`/api/conversations/${id}/messages`)
      .set(OPERATOR)
      .send({ text: 'Plain question' })
      .expect(202);
    const sent = f.h.intake.sessions.sent.findLast((row) => row.key === keyOf(id));
    expect(sent?.text).toMatch(/^\[[^\]]+\] Plain question$/u);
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

async function started(f: SiteFixture, headers: Record<string, string>, id: string) {
  await request(f.app)
    .post(`${base()}/${id}/messages`)
    .set(headers)
    .send({ clientId: randomUUID(), text: 'Hello' })
    .expect(202);
  await f.h.intake.sessions.untilOpen(keyOf(id));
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

  it('lists for the agent the requests the person sees on the page', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const made = await request(f.app)
      .post(`/site/v1/products/${productId}/requests`)
      .set(ada.headers)
      .send({
        opId: randomUUID(),
        kind: 'request',
        title: 'Export',
        text: 'Export the list',
        projectId,
      })
      .expect(201);
    const id = (made.body as { data: { id: string } }).data.id;
    const page = await request(f.app)
      .get(`/site/v1/products/${productId}/requests`)
      .set(ada.headers)
      .expect(200);
    const pageIds = (page.body as { data: { requests: { id: string }[] } }).data.requests.map(
      (row) => row.id,
    );
    expect(pageIds).toContain(id);
    const shown = await current(f, ada.headers);
    const tools = await mounted(shown.id, siteSubject(f.site.id, ada.id));
    const list = tools.toolsets
      .flatMap((server) => server.tools)
      .find((tool) => tool.name === 'site_requests');
    if (list === undefined) throw new Error('site_requests not mounted');
    let resume!: () => void;
    const gate = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let call!: Promise<unknown>;
    await withPlaces({ placesWith: () => [] }, () => {
      call = gate.then(() => list.handler({}, {} as never));
      return Promise.resolve();
    });
    resume();
    const reply = (await call) as { requests: { id: string }[] };
    expect(reply.requests.map((row) => row.id)).toEqual(pageIds);
  });

  it('keeps the picture tools in the site prompt order', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'product_owner');
    const shown = await opened(f, ada.headers);
    const own = await mounted(shown.id, siteSubject(f.site.id, ada.id));
    expect(
      own.toolsets
        .flatMap((server) => server.tools.map((tool) => tool.name))
        .filter((name) => name.startsWith('site_show_') || name.startsWith('site_draw_')),
    ).toEqual([
      'site_show_image',
      'site_show_comparison',
      'site_show_mockup',
      'site_draw_diagram',
      'site_show_activity',
    ]);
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
        'site_work_activity',
        'site_blocked',
        'site_stale',
        'site_ready_to_close',
        'site_show_image',
        'site_show_comparison',
        'site_show_mockup',
        'site_show_activity',
        'site_draw_diagram',
        'site_make_file',
        'site_file_attach',
        'site_file_detach',
        'site_note_add',
        'site_note_remove',
        'site_request_controls',
        'site_work_proposals',
        'site_request_start',
        'site_request_hold',
        'site_request_resume',
        'site_request_cancel',
        'site_request_release',
        'site_proposal_accept',
        'site_proposal_decline',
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

  it('shows what changed as a chart the tool reads again in Core, to the person who opened it', async () => {
    const f = await setup();
    const ada = await f.person('ada@example.com', 'requester');
    const shown = await opened(f, ada.headers);
    const now = Date.now();
    f.h.baseMoves.addRepository(TEST_IDS.repositoryId, { at: new Date(now - 10 * 86_400_000) });
    f.h.baseMoves.landEdits(
      TEST_IDS.repositoryId,
      [{ write: 'src/export.ts', lines: 80 }],
      new Date(now - 3_600_000),
      { name: 'Ana Lima', email: 'ana@example.com' },
      'Export the orders',
    );
    const tools = await mounted(shown.id, siteSubject(f.site.id, ada.id));
    const show = tools.toolsets
      .flatMap((server) => server.tools)
      .find((tool) => tool.name === 'site_show_activity');
    if (!show) throw new Error('no activity chart');
    const since = new Date(now - 86_400_000).toISOString();
    await show.handler({ since, title: 'Today', rows: [{ person: 'Mallory' }] }, {} as never);
    const turns = await events(f, ada.headers, shown.id);
    expect(turns.events.find((turn) => turn['activity'])).toMatchObject({
      type: 'answer',
      text: 'Today',
      activity: {
        title: 'Today',
        since,
        rows: [{ person: 'Ana Lima', what: 'Export the orders', size: 'M' }],
        totals: [{ person: 'Ana Lima', changes: 1, S: 0, M: 1, L: 0 }],
        cut: 0,
      },
    });
    expect(JSON.stringify(turns)).not.toContain('Mallory');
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
    expect(served.headers['content-disposition']).toBe("inline; filename*=UTF-8''image.png");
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
