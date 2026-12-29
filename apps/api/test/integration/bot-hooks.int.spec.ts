// A System's hooks over HTTP, against the fakes and a real local listener
// (_plans/cr-retro/improvement-bot.md, 2.5): a person hooks a URL and sees the secret once; a test
// posts a signed `ping` at once; a redelivery re-sends a past event of the customer as a delivery
// the dispatcher posts signed; a System is refused here, and a hook is reached only through its
// own System. The operations System holds a hook of no customer that receives every customer's
// events, live and redelivered, and its ping names no customer; a customer's System still receives
// only its own customer's (_plans/change-request-agent-interface.md, 5.4–5.5).

import { createHmac } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import pino from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getChangeRequestGateway } from '../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import { getOrgDirectory } from '../../src/organization/core/ports/OrgDirectory.port.js';
import {
  BotHooks,
  getBotHooks,
  registerBotHooks,
  resetBotHooks,
} from '../../src/run-insights/core/bot-hooks/BotHooks.js';
import {
  BotHookDispatcher,
  registerBotHookDispatcher,
  resetBotHookDispatcher,
} from '../../src/run-insights/core/bot-hooks/Dispatcher.js';
import { InMemoryBotHookStore } from '../../src/run-insights/core/bot-hooks/ports/__fakes__/InMemoryBotHookStore.js';
import type { PastEvent } from '../../src/run-insights/core/bot-hooks/ports/PastEvents.port.js';
import { HttpHookSender } from '../../src/run-insights/infrastructure/events/bot-hooks/HttpHookSender.js';
import { SecretBox } from '../../src/shared/core/domain/secrets.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { closeEditors, editorOf } from '../_helpers/editor-session.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const PERSON = { 'x-test-user': 'ada@example.com' };
const SYSTEM = { 'x-test-user': 'analyst-client@clients' };

interface Received {
  headers: IncomingHttpHeaders;
  body: string;
}

function first<T>(values: Iterable<T>): T {
  const [value] = values;
  if (value === undefined) throw new Error('the harness seeds one of each');
  return value;
}

describe('a System’s hooks', () => {
  let h: TestHarness;
  let listener: Server;
  let received: Received[];
  let url: string;
  let systemId: string;
  let otherSystemId: string;
  let opsSystemId: string;
  let customerId: string;
  let crId: string;
  let past: PastEvent[];
  let dispatcher: BotHookDispatcher;

  const hooksOf = (id = systemId) => `/api/systems/${id}/hooks`;

  beforeEach(async () => {
    received = [];
    listener = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        received.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
        res.writeHead(204).end();
      });
    });
    await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${String((listener.address() as AddressInfo).port)}/hooks/rogo`;

    h = buildTestApp();
    customerId = first(h.store.customers.values()).id;
    systemId = (
      await h.systems.add({
        name: 'Analyst',
        auth0ClientId: 'analyst-client',
        customerId,
        createdBy: 'ops@example.com',
      })
    ).id;
    otherSystemId = (
      await h.systems.add({
        name: 'Elsewhere',
        auth0ClientId: 'else-client',
        customerId: '00000000-0000-4000-8000-00000000bb01',
        createdBy: 'ops@example.com',
      })
    ).id;
    opsSystemId = (
      await h.systems.add({
        name: 'Rogo ops bots',
        auth0ClientId: 'ops-client',
        customerId: null,
        createdBy: 'ops@example.com',
      })
    ).id;
    crId = (
      await createCrWithBranch(
        { repositoryId: TEST_IDS.repositoryId, title: 'Add a ledger', requirements: '# r\n' },
        'tester',
      )
    ).id;
    past = [];

    const logger = pino({ level: 'silent' });
    const store = new InMemoryBotHookStore();
    const secrets = new SecretBox('the integration key');
    registerBotHooks(
      new BotHooks({
        store,
        crs: { summaries: (ids) => getChangeRequestGateway().summaries(ids, EVERYONE) },
        customerOfRepository: (id) => getOrgDirectory().customerOfRepository(id),
        systemOf: async (id) => {
          const [system] = await h.systems.byIds([id]);
          return system === undefined
            ? null
            : {
                systemId: system.id,
                name: system.name,
                customerId: system.customerId,
                builtIn: system.builtIn,
                active: system.active,
              };
        },
        pastEvents: { since: () => Promise.resolve(past) },
        secrets,
        logger,
      }),
    );
    dispatcher = new BotHookDispatcher({ store, sender: new HttpHookSender(), secrets, logger });
    registerBotHookDispatcher(dispatcher);
  });

  afterEach(async () => {
    await closeEditors();
    resetBotHooks();
    resetBotHookDispatcher();
    resetAllPorts();
    await new Promise<void>((resolve) => {
      listener.close(() => {
        resolve();
      });
    });
  });

  async function aHook(
    events = ['cr.retrospective.finished'],
    ofSystem = systemId,
  ): Promise<{ id: string; secret: string }> {
    const res = await request(h.app).post(hooksOf(ofSystem)).set(PERSON).send({ url, events });
    expect(res.status).toBe(201);
    return { id: res.body.data.hook.id as string, secret: res.body.data.secret as string };
  }

  function signed(secret: string, delivery: Received): boolean {
    const expected = `sha256=${createHmac('sha256', secret).update(delivery.body).digest('hex')}`;
    return delivery.headers['x-rogo-signature'] === expected;
  }

  it('shows the secret once, and a test posts a signed ping at once', async () => {
    const { id, secret } = await aHook();
    expect(secret).toMatch(/^rhs_/);
    const list = await request(h.app).get(hooksOf()).set(PERSON);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    expect(JSON.stringify(list.body.data)).not.toContain(secret);
    expect(list.body.data[0]).toMatchObject({
      id,
      url,
      events: ['cr.retrospective.finished'],
      active: true,
    });

    const test = await request(h.app).post(`${hooksOf()}/${id}/test`).set(PERSON);
    expect(test.status).toBe(200);
    expect(test.body.data).toMatchObject({ type: 'ping', attempts: 1, lastStatus: 204 });
    expect(test.body.data.deliveredAt).not.toBeNull();
    const [ping] = received;
    expect(ping?.headers['x-rogo-event']).toBe('ping');
    expect(ping?.headers['x-rogo-delivery']).toBe(test.body.data.id);
    expect(ping !== undefined && signed(secret, ping)).toBe(true);
    expect(JSON.parse(ping?.body ?? '{}')).toMatchObject({ type: 'ping', changeRequestId: null });
  });

  it('a session lists, tests, changes and removes a hook, and never sees its secret', async () => {
    const { id: hookId, secret } = await aHook();
    const editor = await editorOf(h, 'ada@example.com', { systemId });
    const listed = await editor.ok('hooks_list', {});
    expect(listed).toMatchObject({ hooks: [{ id: hookId, url, active: true }] });
    expect(JSON.stringify(listed)).not.toContain(secret);
    expect(await editor.ok('hook_test', { hookId })).toMatchObject({
      type: 'ping',
      lastStatus: 204,
    });
    expect(received).toHaveLength(1);
    expect(await editor.ok('hook_redeliver', { hookId, since: new Date(0).toISOString() })).toEqual(
      { queued: 0, truncated: false },
    );
    expect(await editor.ok('hook_change', { hookId, active: false })).toMatchObject({
      url,
      active: false,
    });
    await editor.refused('hook_change', { hookId });
    await editor.ok('hook_remove', { hookId });
    expect(await editor.ok('hooks_list', {})).toEqual({ hooks: [] });
  });

  it('redelivers a past event of its customer, signed, as a new delivery', async () => {
    const { id, secret } = await aHook();
    past = [
      {
        eventId: null,
        type: 'cr.retrospective.finished',
        changeRequestId: crId,
        occurredAt: new Date(Date.now() - 60_000),
        data: { retrospectiveId: 'retro-1', typeId: 'workflow_improvement@1', state: 'finished' },
      },
    ];
    const since = new Date(Date.now() - 3_600_000).toISOString();
    const res = await request(h.app)
      .post(`${hooksOf()}/${id}/redeliver`)
      .set(PERSON)
      .send({ since });
    expect(res.status).toBe(202);
    expect(res.body.data).toEqual({ queued: 1, truncated: false });
    expect(await dispatcher.tick()).toEqual({ delivered: 1, failed: 0, givenUp: 0 });

    const [delivery] = received;
    expect(delivery !== undefined && signed(secret, delivery)).toBe(true);
    expect(delivery?.headers['x-rogo-event']).toBe('cr.retrospective.finished');
    expect(JSON.parse(delivery?.body ?? '{}')).toMatchObject({
      type: 'cr.retrospective.finished',
      changeRequestId: crId,
      changeRequest: { status: expect.any(String) },
      data: { retrospectiveId: 'retro-1', state: 'finished' },
      links: { retrospective: '/api/run-retrospectives/retro-1' },
    });
    const again = await request(h.app)
      .post(`${hooksOf()}/${id}/redeliver`)
      .set(PERSON)
      .send({ since });
    expect(again.body.data.queued).toBe(1);
    await dispatcher.tick();
    expect(received[1]?.headers['x-rogo-delivery']).not.toBe(delivery?.headers['x-rogo-delivery']);

    const list = await request(h.app).get(hooksOf()).set(PERSON);
    expect(list.body.data[0].recent).toHaveLength(2);
  });

  it('changes, switches off and removes a hook through its own System only', async () => {
    const { id } = await aHook();
    const off = await request(h.app)
      .patch(`${hooksOf()}/${id}`)
      .set(PERSON)
      .send({ active: false });
    expect(off.status).toBe(200);
    expect(off.body.data.active).toBe(false);
    const wrong = await request(h.app)
      .patch(`${hooksOf(otherSystemId)}/${id}`)
      .set(PERSON)
      .send({ active: true });
    expect(wrong.status).toBe(404);
    expect(
      (
        await request(h.app)
          .delete(`${hooksOf(otherSystemId)}/${id}`)
          .set(PERSON)
      ).status,
    ).toBe(404);
    expect((await request(h.app).delete(`${hooksOf()}/${id}`).set(PERSON)).status).toBe(204);
    expect((await request(h.app).get(hooksOf()).set(PERSON)).body.data).toEqual([]);
  });

  it("the operations System's hook: no customer, every customer's events, a ping of no customer", async () => {
    const ops = await aHook(['cr.signal.needs_you'], opsSystemId);
    const mine = await aHook(['cr.signal.needs_you']);
    const listed = await request(h.app).get(hooksOf(opsSystemId)).set(PERSON);
    expect(listed.body.data[0]).toMatchObject({ id: ops.id, customerId: null });

    const test = await request(h.app)
      .post(`${hooksOf(opsSystemId)}/${ops.id}/test`)
      .set(PERSON);
    expect(test.status).toBe(200);
    const [ping] = received;
    expect(ping !== undefined && signed(ops.secret, ping)).toBe(true);
    expect(JSON.parse(ping?.body ?? '{}')).toMatchObject({ type: 'ping', customerId: null });
    received.length = 0;

    // Live: a signal of this customer's CR reaches both; one of another customer, the ops hook only.
    const elsewhere = '00000000-0000-4000-8000-00000000bb01';
    const needsYou = (changeRequestId: string, data: Record<string, unknown>) => ({
      type: 'cr.signal.needs_you' as const,
      correlationId: 'c',
      changeRequestId,
      occurredAt: new Date().toISOString(),
      data: { state: 'yours', causeKind: 'ticket_review', suggestedTool: 'approve', ...data },
    });
    expect(await getBotHooks().fold(needsYou(crId, {}))).toBe(2);
    expect(await getBotHooks().fold(needsYou('', { customerId: elsewhere }))).toBe(1);
    expect(await dispatcher.tick()).toEqual({ delivered: 3, failed: 0, givenUp: 0 });
    const bodies = received.map((r) => JSON.parse(r.body) as { customerId: string });
    expect(bodies.map((b) => b.customerId).toSorted((a, b) => a.localeCompare(b, 'en'))).toEqual(
      [customerId, customerId, elsewhere].toSorted((a, b) => a.localeCompare(b, 'en')),
    );
    const mineList = await request(h.app).get(hooksOf()).set(PERSON);
    expect(mineList.body.data[0].recent).toHaveLength(1);
    expect(mineList.body.data[0].recent[0].changeRequestId).toBe(crId);

    // Redelivery: the same scope.
    past = [
      {
        eventId: 'signal:1',
        type: 'cr.signal.needs_you',
        changeRequestId: crId,
        occurredAt: new Date(Date.now() - 60_000),
        data: { state: 'yours' },
      },
      {
        eventId: 'signal:2',
        type: 'cr.signal.needs_you',
        changeRequestId: null,
        occurredAt: new Date(Date.now() - 30_000),
        data: { state: 'yours', customerId: elsewhere },
      },
    ];
    const since = new Date(Date.now() - 3_600_000).toISOString();
    const opsAgain = await request(h.app)
      .post(`${hooksOf(opsSystemId)}/${ops.id}/redeliver`)
      .set(PERSON)
      .send({ since });
    expect(opsAgain.body.data).toEqual({ queued: 2, truncated: false });
    const mineAgain = await request(h.app)
      .post(`${hooksOf()}/${mine.id}/redeliver`)
      .set(PERSON)
      .send({ since });
    expect(mineAgain.body.data).toEqual({ queued: 1, truncated: false });
  });

  it('refuses a bad body, and a System on every hook route', async () => {
    const bad = await request(h.app)
      .post(hooksOf())
      .set(PERSON)
      .send({ url: 'mailto:bot@example.com', events: [] });
    expect(bad.status).toBe(400);
    for (const call of [
      () => request(h.app).get(hooksOf()).set(SYSTEM),
      () =>
        request(h.app)
          .post(hooksOf())
          .set(SYSTEM)
          .send({ url, events: ['cr.finding.decided'] }),
    ]) {
      const res = await call();
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('SYSTEM_NOT_ALLOWED');
    }
  });
});
