import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';
// Work signals from event to delivery, against the fakes and a real local listener
// (_plans/work-tracking-agent-interface.md, 4.8): the last change request of a work item
// completing becomes one `work.signal.ready_to_close` delivered once to the operations System's
// hook; an unlink and a link of an already-completed change request are each a cause signalled
// once; a plan rework that moves a running change request is one `work.signal.plan_moved`; a
// declined proposal reaches its proposing customer's hook and no other customer's, and a filing
// File it finishes signals once, each published by the decision itself (no sweep, no boot); an
// edit of a ready item signals nothing and a reopen after Done signals once more; a signal
// written before a crash and never published — its publish failed, or never tried — is published
// once at boot; the sweep and the consumer seeing the same cause write one row; a signal about no
// change request is listed by `recent_work_signals` and redelivered.
//
// Its archiving with null ids against Postgres is `test/e2e/platform/event-log-null-ids.prisma.e2e.spec.ts`.
//
// The watch is driven as its two groups would: `signal` for every work-signal message the
// harness's `WorkSignal` recorded, `consume` for the change request events. `recent_work_signals`
// is called through its function and through the MCP route.

import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { recentWorkSignalsResultSchema } from '@rogo/api-schemas';
import pino from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { WorkflowEvent } from '../../src/change-requests/core/domain/workflow.js';
import { getChangeRequestGateway } from '../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import { getOrgDirectory } from '../../src/organization/core/ports/OrgDirectory.port.js';
import { getApprovalService } from '../../src/platform/core/agent-approvals/ApprovalService.js';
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
import { isHooked } from '../../src/run-insights/core/bot-hooks/domain.js';
import { InMemoryBotHookStore } from '../../src/run-insights/core/bot-hooks/ports/__fakes__/InMemoryBotHookStore.js';
import type { PastEvent } from '../../src/run-insights/core/bot-hooks/ports/PastEvents.port.js';
import { BotHookConsumer } from '../../src/run-insights/infrastructure/events/bot-hooks/BotHookConsumer.js';
import { HttpHookSender } from '../../src/run-insights/infrastructure/events/bot-hooks/HttpHookSender.js';
import { SecretBox } from '../../src/shared/core/domain/secrets.js';
import { getEventPublisher } from '../../src/shared/core/ports/EventPublisher.port.js';
import { InMemoryWorkSignalSweepLease } from '../../src/work-tracking/core/agent-interface/__fakes__/InMemoryWorkSignalSweepLease.js';
import { WorkSignals } from '../../src/work-tracking/core/agent-interface/signals.js';
import { getWorkItemChangeRequests } from '../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { registerWorkItemCreator } from '../../src/work-tracking/core/ports/WorkItemCreator.port.js';
import { registerWorkItemProposals } from '../../src/work-tracking/core/ports/WorkItemProposals.port.js';
import { WorkItemProposalsService } from '../../src/work-tracking/core/work-items/proposals.js';
import { WorkItemCreatorService } from '../../src/work-tracking/core/work-items/work-item-creator.js';
import { recentWorkSignals } from '../../src/work-tracking/features/agent-interface/signal-tools.js';
import { WorkSignalWatchConsumer } from '../../src/work-tracking/infrastructure/events/WorkSignalWatchConsumer.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const PERSON = { 'x-test-user': 'ada@example.com' };
const SIGNALS = [
  'work.signal.ready_to_close',
  'work.signal.plan_moved',
  'work.signal.stale',
  'work.signal.proposal_decided',
];
const DAY = 24 * 60 * 60 * 1000;

const { clientId, customerId, projectId, repositoryId } = TEST_IDS;

interface Received {
  headers: IncomingHttpHeaders;
  body: string;
}

interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
}

const logger = pino({ level: 'silent' });

const hooksOf = (id: string) => `/api/systems/${id}/hooks`;

// A later write's clock moves past an earlier one's.
const tick = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 5);
  });

const event = (type: WorkflowEvent['type'], changeRequestId: string): WorkflowEvent => ({
  type,
  correlationId: 'corr-1',
  changeRequestId,
  occurredAt: new Date().toISOString(),
  data: {},
});

const link = (workItemId: string, changeRequestId: string) =>
  getWorkItemChangeRequests().link(
    workItemId,
    {
      changeRequestId,
      repositoryId,
      covers: [],
      after: [],
      // By hand, as the pane links one: only such a link may be unlinked.
      source: { feature: 'manual', id: null },
    },
    EVERYONE,
  );

// Explicit terminal checkpoints stamp completion after the work item links exist.

// Another customer of the client.
function otherCustomer(h: TestHarness): string {
  const now = new Date();
  const id = randomUUID();
  h.store.customers.set(id, {
    id,
    clientId,
    name: 'Other Customer',
    description: null,
    settings: {},
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  return id;
}

function decidedOnly<T extends { type?: unknown }>(events: T[]): T[] {
  return events.filter((event) => event.type === 'work.signal.proposal_decided');
}

describe('work signals, from event to delivery', () => {
  let h: TestHarness;
  let listener: Server;
  let received: Received[];
  let url: string;
  let opsSystemId: string;
  let mineSystemId: string;
  let otherSystemId: string;
  let dispatcher: BotHookDispatcher;
  let past: PastEvent[];
  let lease: InMemoryWorkSignalSweepLease;
  // Every publish the relay made, as the stream would have them.
  let publishes: WorkflowEvent[];
  let failPublish: number;
  let delivered: number;
  let heard: number;

  // The work signals as wiring builds them, over the harness's ports — a fresh instance is a fresh
  // process (boot). `now` moves the clock for the stale window.
  function workSignals(now?: () => Date): WorkSignals {
    return new WorkSignals({
      outbox: h.signalOutbox,
      publish: async (e) => {
        if (failPublish > 0) {
          failPublish -= 1;
          throw new Error('redis is down');
        }
        publishes.push(e);
        await getEventPublisher().publish(e);
      },
      customers: async () => {
        const org = getOrgDirectory();
        const out: string[] = [];
        for (const client of await org.clients()) {
          for (const customer of await org.customers(client.id)) out.push(customer.id);
        }
        return out;
      },
      pendingApproval: async (workItemId) => {
        const service = getApprovalService();
        const [pending] = await service.list({
          status: ['pending'],
          subject: { kind: 'work_item', id: workItemId },
          limit: 1,
        });
        return pending === undefined
          ? null
          : { id: pending.id, url: service.view(pending).approveUrl };
      },
      lease,
      holder: 'spec',
      staleDays: 7,
      logger,
      ...(now !== undefined && { now }),
    });
  }

  // The `rogo:work-signals` group: every message the work-item writes sent since the last call.
  async function hear(consumer: WorkSignalWatchConsumer): Promise<void> {
    const messages = h.workSignal.signals.slice(heard);
    heard = h.workSignal.signals.length;
    for (const message of messages) await consumer.signal(message);
  }

  // The bot hooks' consumer reads what was published since the last call, as its group would;
  // then the dispatcher posts.
  async function deliver(): Promise<void> {
    const hooks = new BotHookConsumer(getBotHooks());
    for (const e of h.store.publishedEvents.slice(delivered)) await hooks.consume(e);
    delivered = h.store.publishedEvents.length;
    await dispatcher.tick();
  }

  function signed(secret: string, delivery: Received): boolean {
    const expected = `sha256=${createHmac('sha256', secret).update(delivery.body).digest('hex')}`;
    return delivery.headers['x-rogo-signature'] === expected;
  }

  async function aHook(systemId: string): Promise<{ id: string; secret: string }> {
    const res = await request(h.app)
      .post(hooksOf(systemId))
      .set(PERSON)
      .send({ url, events: SIGNALS });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return { id: res.body.data.hook.id as string, secret: res.body.data.secret as string };
  }

  function bodiesFor(secret: string): Record<string, unknown>[] {
    return received
      .filter((r) => signed(secret, r))
      .map((r) => JSON.parse(r.body) as Record<string, unknown>);
  }

  const create = async (body: Record<string, unknown>) => {
    const res = await request(h.app)
      .post('/api/work-items')
      .send({
        clientId,
        customerId,
        title: 'Sign in with a passkey',
        description: 'Something',
        projectIds: [projectId],
        ...body,
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data as { id: string; displayNumber: string };
  };

  const anEpic = () => create({ kind: 'epic', acceptanceCriteria: 'It signs in\nIt is fast' });

  const rowsOf = (workItemId: string) =>
    h.signalOutbox.rows.filter(
      (r) => r.subject.kind === 'work_item' && r.subject.id === workItemId,
    );

  beforeEach(async () => {
    received = [];
    publishes = [];
    failPublish = 0;
    delivered = 0;
    heard = 0;
    past = [];
    lease = new InMemoryWorkSignalSweepLease();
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
    opsSystemId = (
      await h.systems.add({
        name: 'Rogo ops bots',
        auth0ClientId: 'ops-client',
        customerId: null,
        proposesForCustomerId: customerId,
        createdBy: 'ops@example.com',
      })
    ).id;
    mineSystemId = (
      await h.systems.add({
        name: 'Analyst',
        auth0ClientId: 'analyst-client',
        customerId,
        createdBy: 'ops@example.com',
      })
    ).id;
    otherSystemId = (
      await h.systems.add({
        name: 'Their analyst',
        auth0ClientId: 'their-client',
        customerId: otherCustomer(h),
        createdBy: 'ops@example.com',
      })
    ).id;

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
    resetBotHooks();
    resetBotHookDispatcher();
    resetAllPorts();
    await new Promise<void>((resolve) => {
      listener.close(() => {
        resolve();
      });
    });
  });

  it('the last change request of a work item completing becomes one ready_to_close, delivered once to the operations System', async () => {
    const ops = await aHook(opsSystemId);
    const epic = await anEpic();
    const a = await seedChangeRequest(h, { title: 'Passkey API', status: 'implementation' });
    const b = await seedChangeRequest(h, { title: 'Passkey page', status: 'implementation' });
    await link(epic.id, a.id);
    await link(epic.id, b.id);

    const consumer = new WorkSignalWatchConsumer(workSignals(), logger);
    await hear(consumer);
    await setCrFixtureStatus(h.store, a.id, 'completed');
    await consumer.consume(event('cr.workflow.completed', a.id));
    expect(h.signalOutbox.rows).toEqual([]);

    await tick();
    await setCrFixtureStatus(h.store, b.id, 'completed');
    // The state change and the workflow's end: two events of one transition.
    await consumer.consume(event('cr.state.changed', b.id));
    await consumer.consume(event('cr.workflow.completed', b.id));
    // An event it does not read, and its own signal coming back off the stream.
    await consumer.consume(event('cr.changed', b.id));
    for (const e of publishes) await consumer.consume(e);

    const rows = rowsOf(epic.id);
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row?.causeKey.startsWith(`ready_to_close:${epic.id}:${b.id}:completed:`)).toBe(true);
    expect(publishes).toMatchObject([
      {
        type: 'work.signal.ready_to_close',
        changeRequestId: b.id,
        eventId: `work-signal:${row?.causeKey ?? ''}`,
      },
    ]);
    await deliver();

    const bodies = bodiesFor(ops.secret);
    expect(bodies).toHaveLength(1);
    expect(received[0]?.headers['x-rogo-event']).toBe('work.signal.ready_to_close');
    expect(bodies[0]).toMatchObject({
      type: 'work.signal.ready_to_close',
      changeRequestId: b.id,
      customerId,
      data: {
        signalId: row?.id,
        causeKey: row?.causeKey,
        workItemId: epic.id,
        workItemNumber: epic.displayNumber,
        state: 'in_progress',
        changeRequestId: b.id,
        suggestedTool: 'mark_done',
        changeRequestCount: 2,
        uncoveredCount: 2,
        approvalRequestId: null,
        approveUrl: null,
      },
      links: {
        changeRequest: `/api/change-requests/${b.id}`,
        workItem: `/api/work-items/${epic.id}?customerId=${customerId}`,
      },
    });
    // No record text: not the work item's title, nor a "Done when" line.
    expect(received[0]?.body).not.toContain('passkey');
    expect(received[0]?.body).not.toContain('It signs in');
  });

  it('linking an already-completed change request to an item whose only one failed: one ready_to_close, naming no change request', async () => {
    const ops = await aHook(opsSystemId);
    const epic = await anEpic();
    const failed = await seedChangeRequest(h, { status: 'failed' });
    const done = await seedChangeRequest(h, { status: 'completed' });
    const signals = workSignals();
    const consumer = new WorkSignalWatchConsumer(signals, logger);
    await link(epic.id, failed.id);
    await hear(consumer);
    expect(rowsOf(epic.id)).toEqual([]);

    await tick();
    await link(epic.id, done.id);
    await hear(consumer);
    // Heard twice, and the sweep: one row.
    await consumer.signal({ customerId, subject: { type: 'work_item', id: epic.id } });
    await signals.sweep(EVERYONE);
    expect(rowsOf(epic.id)).toMatchObject([
      { type: 'work.signal.ready_to_close', changeRequestId: null },
    ]);
    await deliver();
    expect(bodiesFor(ops.secret)).toMatchObject([
      {
        type: 'work.signal.ready_to_close',
        changeRequestId: null,
        data: { changeRequestId: null },
      },
    ]);
  });

  it('unlinking a failed change request is a cause of its own, signalled once', async () => {
    const ops = await aHook(opsSystemId);
    const epic = await anEpic();
    const done = await seedChangeRequest(h, { status: 'completed' });
    const running = await seedChangeRequest(h, { status: 'implementation' });
    await link(epic.id, done.id);
    await link(epic.id, running.id);
    const signals = workSignals();
    const consumer = new WorkSignalWatchConsumer(signals, logger);
    await hear(consumer);

    // It fails: every change request closed, one completed — ready to close, the failure named.
    await tick();
    await setCrFixtureStatus(h.store, running.id, 'failed');
    await consumer.consume(event('cr.workflow.failed', running.id));
    // The failed one unlinked: the link set it closes on changed; no change request made it.
    await getWorkItemChangeRequests().unlink(epic.id, running.id, EVERYONE);
    await hear(consumer);
    await hear(consumer);
    await signals.sweep(EVERYONE);
    expect(rowsOf(epic.id).map((r) => [r.type, r.changeRequestId])).toEqual([
      ['work.signal.ready_to_close', running.id],
      ['work.signal.ready_to_close', null],
    ]);
    await deliver();
    expect(
      bodiesFor(ops.secret).map((b) => [
        b['changeRequestId'],
        (b['data'] as Record<string, unknown>)['changeRequestCount'],
      ]),
    ).toEqual([
      [running.id, 2],
      [null, 1],
    ]);
  });

  it('a plan rework that moves a running change request becomes one plan_moved', async () => {
    const ops = await aHook(opsSystemId);
    const epic = await anEpic();
    const running = await seedChangeRequest(h, { status: 'implementation' });
    const draft = await seedChangeRequest(h, { status: 'draft' });
    await link(epic.id, running.id);
    await link(epic.id, draft.id);
    const port = getWorkItemChangeRequests();
    const source = { feature: 'cr-intake', id: randomUUID() };
    await port.recordPlan(
      epic.id,
      {
        waves: [
          { changeRequests: [running.id], why: 'First' },
          { changeRequests: [draft.id], why: 'Next' },
        ],
      },
      source,
    );
    const signals = workSignals();
    const consumer = new WorkSignalWatchConsumer(signals, logger);
    await hear(consumer);
    expect(rowsOf(epic.id)).toEqual([]);

    // The rework: version 2 changes both; only the started one is a signal.
    await port.recordPlan(
      epic.id,
      {
        waves: [{ changeRequests: [running.id, draft.id], why: 'Together' }],
        affected: [
          { changeRequestId: running.id, what: 'Split the API' },
          { changeRequestId: draft.id, what: 'Merged into wave 1' },
        ],
      },
      source,
    );
    // `recordPlan` signals the Epic.
    expect(h.workSignal.of('work_item', epic.id).length).toBeGreaterThan(0);
    await hear(consumer);
    await signals.sweep(EVERYONE);
    expect(rowsOf(epic.id)).toMatchObject([
      {
        type: 'work.signal.plan_moved',
        causeKey: `plan_moved:${running.id}:2`,
        changeRequestId: running.id,
      },
    ]);
    await deliver();
    expect(bodiesFor(ops.secret)).toMatchObject([
      {
        type: 'work.signal.plan_moved',
        changeRequestId: running.id,
        data: {
          workItemId: epic.id,
          changeRequestId: running.id,
          planVersion: 2,
          suggestedTool: 'dispatch_check',
        },
      },
    ]);
  });

  describe('proposals', () => {
    let ops: Client;

    const TECH_DEBT = {
      kind: 'tech_debt',
      title: 'Raise the developer’s turn cap',
      description: 'It costs a failed attempt per CR.',
      cost: 'A failed attempt per CR',
      proposedFix: 'Raise the cap',
      rationale: 'Three runs this week hit the cap.',
    };

    async function propose(key: string): Promise<string> {
      const result = (await ops.callTool({
        name: 'work_item_propose',
        arguments: { ...TECH_DEBT, key },
      })) as ToolResult;
      expect(result.isError).toBeFalsy();
      const [part] = result.content;
      return String((JSON.parse(part?.text ?? '{}') as Record<string, unknown>)['id']);
    }

    beforeEach(async () => {
      // As wiring builds it: a decision's row is published by the work signals' relay right after.
      registerWorkItemProposals(
        new WorkItemProposalsService({
          store: h.proposals,
          linkOf: (id) => `http://web.test/work-item-proposals/${id}`,
          relay: () => workSignals().relay(),
        }),
      );
      if (!h.app.listening) await once(h.app, 'listening');
      const { port } = h.app.address() as AddressInfo;
      ops = new Client({ name: 'spec', version: '0' });
      const transport = new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${String(port)}/api/mcp/ops`),
        { requestInit: { headers: { 'x-test-user': 'ops-client@clients' } } },
      );
      // The SDK's own transport against its own `Transport` type does not pass
      // `exactOptionalPropertyTypes`; the cast is on the SDK, not on our shapes.
      await ops.connect(transport as unknown as Parameters<Client['connect']>[0]);
    });

    afterEach(async () => {
      await ops.close();
    });

    it("a declined proposal reaches its proposing customer's hook, and no other customer's", async () => {
      const mine = await aHook(mineSystemId);
      const theirs = await aHook(otherSystemId);
      const id = await propose('models/not-now');
      const declined = await request(h.app)
        .post(`/api/work-item-proposals/${id}/decline`)
        .set(PERSON)
        .send({ customerId, note: 'Not now.' });
      expect(declined.status).toBe(200);

      // The decision's row is written in the decision and published by it: nothing is left for
      // the sweep or a boot.
      expect(h.signalOutbox.rows.filter((r) => r.publishedAt === null)).toEqual([]);
      expect(await workSignals().relay()).toBe(0);
      expect(publishes.map((e) => e.type)).toEqual([
        'work.signal.proposal_created',
        'work.signal.proposal_decided',
      ]);
      expect(decidedOnly(publishes)).toMatchObject([
        {
          type: 'work.signal.proposal_decided',
          changeRequestId: '',
          eventId: `work-signal:proposal_decided:${id}:declined`,
        },
      ]);
      await deliver();
      expect(decidedOnly(bodiesFor(mine.secret))).toMatchObject([
        {
          type: 'work.signal.proposal_decided',
          changeRequestId: null,
          customerId,
          data: { proposalId: id, decision: 'declined', workItemId: null, systemId: opsSystemId },
        },
      ]);
      expect(bodiesFor(theirs.secret)).toEqual([]);
    });

    it('a filing File it finishes later signals once', async () => {
      const mine = await aHook(mineSystemId);
      const id = await propose('models/flaky');
      registerWorkItemCreator({
        create: () => Promise.reject(new Error('the database went away')),
      });
      const accepted = await request(h.app)
        .post(`/api/work-item-proposals/${id}/accept`)
        .set(PERSON)
        .send({ customerId, projectId });
      registerWorkItemCreator(new WorkItemCreatorService());
      expect(accepted.body.data.filingError).toBe('the database went away');
      const fileIt = () =>
        request(h.app).post(`/api/work-item-proposals/${id}/file`).set(PERSON).send({ customerId });
      const filed = await fileIt();
      expect(filed.status).toBe(200);
      const workItem = filed.body.data.workItem as { id: string; displayNumber: string };
      expect((await fileIt()).body.data.workItem).toEqual(workItem);

      // The accept's row and the filing's, each published as it was written.
      expect(decidedOnly(publishes).map((e) => e.eventId)).toEqual([
        `work-signal:proposal_decided:${id}:accepted`,
        `work-signal:proposal_decided:${id}:accepted:${workItem.id}`,
      ]);
      expect(await workSignals().relay()).toBe(0);
      await workSignals().sweep(EVERYONE);
      await deliver();
      expect(
        decidedOnly(bodiesFor(mine.secret)).map(
          (b) => (b['data'] as Record<string, unknown>)['workItemId'],
        ),
      ).toEqual([null, workItem.id]);
    });
  });

  it('a signal written before a crash and never published is published once at boot', async () => {
    const ops = await aHook(opsSystemId);
    const epic = await anEpic();
    const done = await seedChangeRequest(h, { status: 'completed' });
    await link(epic.id, done.id);

    // The process writes the row, then dies before the publish lands.
    failPublish = 1;
    await new WorkSignalWatchConsumer(workSignals(), logger).signal({
      customerId,
      subject: { type: 'work_item', id: epic.id },
    });
    expect(publishes).toEqual([]);
    expect(rowsOf(epic.id)).toMatchObject([{ publishedAt: null, attempts: 1 }]);

    // Boot: a new process relays what is unpublished; a second boot finds nothing.
    expect(await workSignals().relay()).toBe(1);
    expect(await workSignals().relay()).toBe(0);
    expect(publishes).toHaveLength(1);
    await deliver();
    expect(bodiesFor(ops.secret)).toHaveLength(1);
  });

  it('a signal written by a process that died before trying to publish it is published once at boot', async () => {
    const ops = await aHook(opsSystemId);
    const epic = await anEpic();
    const done = await seedChangeRequest(h, { status: 'completed' });
    await link(epic.id, done.id);

    // The row is written, and the process dies before its relay runs: no try, no error.
    const dying = workSignals();
    dying.relay = () => Promise.resolve(0);
    await new WorkSignalWatchConsumer(dying, logger).signal({
      customerId,
      subject: { type: 'work_item', id: epic.id },
    });
    expect(publishes).toEqual([]);
    expect(rowsOf(epic.id)).toMatchObject([
      { type: 'work.signal.ready_to_close', publishedAt: null, attempts: 0, lastError: null },
    ]);

    // Boot: a new process relays it once; a second relay finds nothing.
    expect(await workSignals().relay()).toBe(1);
    expect(await workSignals().relay()).toBe(0);
    expect(publishes.map((e) => e.eventId)).toEqual([
      `work-signal:${rowsOf(epic.id)[0]?.causeKey ?? ''}`,
    ]);
    expect(rowsOf(epic.id)[0]?.publishedAt).not.toBeNull();
    await deliver();
    expect(bodiesFor(ops.secret)).toHaveLength(1);
  });

  it('an edit of a ready work item signals nothing; a reopen after Done signals once more', async () => {
    const ops = await aHook(opsSystemId);
    const item = await create({ kind: 'request' });
    const done = await seedChangeRequest(h, { status: 'completed' });
    await link(item.id, done.id);
    const consumer = new WorkSignalWatchConsumer(workSignals(), logger);
    await hear(consumer);
    expect(rowsOf(item.id)).toHaveLength(1);

    const status = async (to: string) => {
      const current = await h.workItems.findById(customerId, item.id, EVERYONE);
      const res = await request(h.app)
        .patch(`/api/work-items/${item.id}/status`)
        .set(PERSON)
        .send({ customerId, status: to, updatedAt: current?.updatedAt.toISOString() });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      await hear(consumer);
    };

    // Its title and text edited, still ready: the same cause.
    const current = await h.workItems.findById(customerId, item.id, EVERYONE);
    const edited = await request(h.app)
      .patch(`/api/work-items/${item.id}`)
      .set(PERSON)
      .send({
        kind: 'request',
        clientId,
        customerId,
        title: 'Sign in with a passkey, or a code',
        description: 'Something else',
        projectIds: [projectId],
        status: current?.status,
        updatedAt: current?.updatedAt.toISOString(),
      });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    await hear(consumer);
    expect(rowsOf(item.id)).toHaveLength(1);
    // Moved between To Do and In Progress and back, still ready: the same cause.
    await status('todo');
    await status('in_progress');
    expect(rowsOf(item.id)).toHaveLength(1);
    // Done, then reopened with the same change request and links: one more.
    await status('done');
    expect(rowsOf(item.id)).toHaveLength(1);
    await tick();
    await status('in_progress');
    const rows = rowsOf(item.id);
    expect(rows).toHaveLength(2);
    expect(rows[1]?.causeKey).not.toBe(rows[0]?.causeKey);
    // The sweep reads the same episode: nothing new.
    await workSignals().sweep(EVERYONE);
    expect(rowsOf(item.id)).toHaveLength(2);
    await deliver();
    expect(bodiesFor(ops.secret)).toHaveLength(2);
  });

  it('the sweep and the consumer seeing the same cause write one row; a held lease skips the pass', async () => {
    const epic = await anEpic();
    const done = await seedChangeRequest(h, { status: 'completed' });
    await link(epic.id, done.id);

    // The sweep first (the consumer was down), then the consumer reads the late message.
    const signals = workSignals();
    expect(await signals.sweep(EVERYONE)).toEqual({ written: 1, published: 1 });
    const consumer = new WorkSignalWatchConsumer(signals, logger);
    await hear(consumer);
    await consumer.consume(event('cr.workflow.completed', done.id));
    expect(await signals.sweep(EVERYONE)).toEqual({ written: 0, published: 0 });
    expect(rowsOf(epic.id)).toHaveLength(1);
    expect(publishes).toHaveLength(1);

    // Another process holds the pass: this one runs none.
    await lease.take('another-api', 60_000);
    expect(await workSignals().sweep(EVERYONE)).toBeNull();
  });

  it('a signal about no change request: listed by recent_work_signals, redelivered', async () => {
    const ops = await aHook(opsSystemId);
    const mine = await aHook(mineSystemId);
    const epic = await anEpic();
    const running = await seedChangeRequest(h, { status: 'implementation' });
    await link(epic.id, running.id);

    // Eight days on, nothing moved: the sweep's stale signal, of no change request.
    const later = new Date(Date.now() + 8 * DAY);
    const signals = workSignals(() => later);
    await signals.sweep(EVERYONE);
    await signals.sweep(EVERYONE);
    const rows = rowsOf(epic.id);
    expect(rows).toMatchObject([
      {
        type: 'work.signal.stale',
        changeRequestId: null,
        data: { days: 8, suggestedTool: 'explain_work_item' },
      },
    ]);
    await deliver();
    expect(bodiesFor(ops.secret)).toMatchObject([
      { type: 'work.signal.stale', changeRequestId: null, customerId },
    ]);

    // `recent_work_signals` reads it back: by work item, by customer, not another customer's.
    const listed = await recentWorkSignals({} as never, {
      customerId,
      workItemId: epic.id,
      limit: 10,
    });
    expect(listed.truncated).toBe(false);
    expect(listed.signals).toMatchObject([
      {
        id: rows[0]?.id,
        type: 'work.signal.stale',
        causeKey: rows[0]?.causeKey,
        subject: { kind: 'work_item', id: epic.id },
        changeRequestId: null,
        customerId,
        data: { workItemId: epic.id, days: 8 },
      },
    ]);
    expect(listed.signals[0]?.publishedAt).not.toBeNull();
    expect(listed.signals[0]?.says).toContain(epic.displayNumber);
    expect(
      (await recentWorkSignals({} as never, { customerId: randomUUID(), limit: 10 })).signals,
    ).toEqual([]);
    expect(
      (
        await recentWorkSignals({} as never, {
          customerId,
          types: ['work.signal.ready_to_close'],
          limit: 10,
        })
      ).signals,
    ).toEqual([]);

    // Redelivery from the event log: the operations System's and the customer System's alike.
    past = publishes.flatMap((e) =>
      isHooked(e.type)
        ? [
            {
              eventId: e.eventId ?? null,
              type: e.type,
              changeRequestId: e.changeRequestId === '' ? null : e.changeRequestId,
              occurredAt: new Date(e.occurredAt),
              data: e.data,
            },
          ]
        : [],
    );
    const since = new Date(Date.now() - 3_600_000).toISOString();
    for (const [systemId, hook] of [
      [opsSystemId, ops],
      [mineSystemId, mine],
    ] as const) {
      const again = await request(h.app)
        .post(`${hooksOf(systemId)}/${hook.id}/redeliver`)
        .set(PERSON)
        .send({ since });
      expect(again.body.data).toEqual({ queued: 1, truncated: false });
    }
    received.length = 0;
    await dispatcher.tick();
    expect(bodiesFor(ops.secret)).toMatchObject([
      { type: 'work.signal.stale', changeRequestId: null, data: { signalId: rows[0]?.id } },
    ]);
    expect(bodiesFor(mine.secret)).toHaveLength(1);

    // Through the route, as the operator's bot calls it.
    if (!h.app.listening) await once(h.app, 'listening');
    const { port } = h.app.address() as AddressInfo;
    const work = new Client({ name: 'spec', version: '0' });
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${String(port)}/api/work-items/agent-interface/mcp`),
      { requestInit: { headers: { 'x-test-user': 'ops-client@clients' } } },
    );
    await work.connect(transport as unknown as Parameters<Client['connect']>[0]);
    try {
      const result = (await work.callTool({
        name: 'recent_work_signals',
        arguments: { customerId, workItemId: epic.id },
      })) as ToolResult;
      expect(result.isError).toBeFalsy();
      const body = recentWorkSignalsResultSchema.parse(JSON.parse(result.content[0]?.text ?? '{}'));
      expect(body.signals.map((s) => s.id)).toEqual([rows[0]?.id]);
    } finally {
      await work.close();
    }
  });
});
