import { projectionEvent } from '../../src/change-requests/core/state/projection.js';
import { statusOf } from '../../src/change-requests/core/state/status.js';
import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';
import { installStoredCrFixture } from '../_helpers/projected-cr-fixture.js';
// Agent signals from event to delivery, against the fakes and a real local listener
// (_plans/change-request-agent-interface.md, 5.9): a ticket opened on a seeded change request —
// checkpoint delivered twice — becomes one `cr.signal.needs_you`
// delivered once to the operations System's hook; a signal written before a crash and never
// published is published once at boot; a terminal failure with the consumer down is signalled by
// the sweep; the operations System's live delivery, redelivery and ping cross customers while a
// customer System's hook sees only its own customer's signals; `recent_signals` reads them back.

import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import pino from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { InteractiveTicketRow } from '../../src/agent-execution/core/domain/interactive-ticket.js';
import { portFactsExtraSources } from '../../src/change-requests/core/agent-interface/facts-extra.js';
import { AgentSignals } from '../../src/change-requests/core/agent-interface/signals.js';
import type { WorkflowEvent } from '../../src/change-requests/core/domain/workflow.js';
import { workflowIdFor } from '../../src/change-requests/core/domain/workflow-id.js';
import { getChangeRequestGateway } from '../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { recentSignals } from '../../src/change-requests/features/agent-interface/signal-tools.js';
import { AgentSignalConsumer } from '../../src/change-requests/infrastructure/events/AgentSignalConsumer.js';
import { getWorkInFlight } from '../../src/dispatch/core/ports/WorkInFlight.port.js';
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
import { InMemoryBotHookStore } from '../../src/run-insights/core/bot-hooks/ports/__fakes__/InMemoryBotHookStore.js';
import type { PastEvent } from '../../src/run-insights/core/bot-hooks/ports/PastEvents.port.js';
import { BotHookConsumer } from '../../src/run-insights/infrastructure/events/bot-hooks/BotHookConsumer.js';
import { HttpHookSender } from '../../src/run-insights/infrastructure/events/bot-hooks/HttpHookSender.js';
import { SecretBox } from '../../src/shared/core/domain/secrets.js';
import type { ChangeRequest } from '../../src/shared/core/domain/types.js';
import { getEventPublisher } from '../../src/shared/core/ports/EventPublisher.port.js';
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
  'cr.signal.needs_you',
  'cr.signal.stuck',
  'cr.signal.failed',
  'cr.signal.stranded',
  'cr.signal.ready',
  'cr.signal.ended',
  'cr.signal.finished',
];

interface Received {
  headers: IncomingHttpHeaders;
  body: string;
}

const logger = pino({ level: 'silent' });

const hooksOf = (id: string) => `/api/systems/${id}/hooks`;

function crRow(h: TestHarness, id: string): ChangeRequest {
  const cr = h.store.changeRequests.get(id);
  if (cr === undefined) throw new Error(`no CR ${id}`);
  return cr;
}

function pendingTicket(cr: ChangeRequest): InteractiveTicketRow {
  return {
    id: randomUUID(),
    changeRequestId: cr.id,
    phaseId: null,
    activityType: 'design_review_l3',
    activityRecordId: 'rec-1',
    kind: 'human',
    status: 'pending',
    outcome: null,
    comments: null,
    crNumber: cr.crNumber,
    crSlug: cr.slug,
    repositoryId: cr.repositoryId,
    worktreePath: '/fake/wt',
    branch: 'feature/x',
    promptSeed: null,
    priorComments: [],
    stepKey: 'default-cr-3--design_review_l3/cycle-1',
    assigneeUserId: null,
    correlationId: 'corr-1',
    createdAt: new Date(),
    resolvedAt: null,
    resolvedByUserId: null,
  };
}

// Another customer, with a repository of its own.
function otherCustomer(h: TestHarness): { customerId: string; repositoryId: string } {
  const now = new Date();
  const customerId = randomUUID();
  const productId = randomUUID();
  const projectId = randomUUID();
  const repositoryId = randomUUID();
  const base = { description: null, settings: {}, isActive: true, createdAt: now, updatedAt: now };
  h.store.customers.set(customerId, {
    id: customerId,
    clientId: TEST_IDS.clientId,
    name: 'Other Customer',
    ...base,
  });
  h.store.products.set(productId, { id: productId, customerId, name: 'Other Product', ...base });
  h.store.projects.set(projectId, { id: projectId, productId, name: 'Other Project', ...base });
  h.store.repositories.set(repositoryId, {
    id: repositoryId,
    projectId,
    name: 'Other Repository',
    repoUrl: 'https://example.com/other.git',
    defaultBranch: 'main',
    clonePath: null,
    ...base,
  });
  return { customerId, repositoryId };
}

const event = (
  type: WorkflowEvent['type'],
  changeRequestId: string,
  data: Record<string, unknown> = {},
): WorkflowEvent => ({
  type,
  correlationId: 'corr-1',
  changeRequestId,
  occurredAt: new Date().toISOString(),
  data,
});

describe('agent signals, from event to delivery', () => {
  let h: TestHarness;
  let listener: Server;
  let received: Received[];
  let url: string;
  let opsSystemId: string;
  let customerSystemId: string;
  let customerId: string;
  let dispatcher: BotHookDispatcher;
  let past: PastEvent[];
  // Every publish the relay made, as the stream would have them.
  let publishes: WorkflowEvent[];
  let failPublish: number;
  let delivered: number;

  function checkpoint(crId: string): WorkflowEvent {
    const { projection } = installStoredCrFixture(h.store, crId);
    return projectionEvent(
      projection.state,
      'design_review',
      statusOf(projection.state),
      projection.updatedAt,
      'corr-signal',
    );
  }

  // The agent signals as wiring builds them, over the harness's ports — a fresh instance is a
  // fresh process (boot).
  function agentSignals(): AgentSignals {
    return new AgentSignals({
      outbox: h.signalOutbox,
      publish: async (e) => {
        if (failPublish > 0) {
          failPublish -= 1;
          throw new Error('redis is down');
        }
        publishes.push(e);
        await getEventPublisher().publish(e);
      },
      customerOf: async (id) => {
        const cr = await getChangeRequestService().findById(id);
        return cr === null ? null : getOrgDirectory().customerOfRepository(cr.repositoryId);
      },
      customers: async () => {
        const org = getOrgDirectory();
        const out: string[] = [];
        for (const client of await org.clients()) {
          for (const customer of await org.customers(client.id)) out.push(customer.id);
        }
        return out;
      },
      inFlight: async (id) => {
        const work = await getWorkInFlight().of(id, EVERYONE);
        return work.view.items.flatMap((i) => (i.type === 'change_request' ? [i] : []));
      },
      endingOf: (id) => {
        const cr = h.store.changeRequests.get(id);
        return Promise.resolve(
          cr === undefined
            ? null
            : {
                changeRequestId: cr.id,
                status: cr.status,
                prUrl: cr.prUrl,
                updatedAt: cr.updatedAt,
              },
        );
      },
      endedSince: (since) =>
        Promise.resolve(
          [...h.store.changeRequests.values()]
            .filter(
              (cr) =>
                ['completed', 'failed', 'cancelled'].includes(cr.status) &&
                cr.updatedAt.getTime() >= since.getTime(),
            )
            .map((cr) => ({
              changeRequestId: cr.id,
              status: cr.status,
              prUrl: cr.prUrl,
              updatedAt: cr.updatedAt,
            })),
        ),
      pendingApproval: async (id) => {
        const service = getApprovalService();
        const [pending] = await service.list({
          status: ['pending'],
          subject: { kind: 'change_request', id },
          limit: 1,
        });
        return pending === undefined
          ? null
          : { id: pending.id, url: service.view(pending).approveUrl };
      },
      factsExtra: portFactsExtraSources,
      logger,
    });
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
    expect(res.status).toBe(201);
    return { id: res.body.data.hook.id as string, secret: res.body.data.secret as string };
  }

  // The bodies the listener received for one hook's secret.
  function bodiesFor(secret: string): Record<string, unknown>[] {
    return received
      .filter((r) => signed(secret, r))
      .map((r) => JSON.parse(r.body) as Record<string, unknown>);
  }

  beforeEach(async () => {
    received = [];
    publishes = [];
    failPublish = 0;
    delivered = 0;
    past = [];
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
    customerId = TEST_IDS.customerId;
    opsSystemId = (
      await h.systems.add({
        name: 'Rogo ops bots',
        auth0ClientId: 'ops-client',
        customerId: null,
        createdBy: 'ops@example.com',
      })
    ).id;
    customerSystemId = (
      await h.systems.add({
        name: 'Analyst',
        auth0ClientId: 'analyst-client',
        customerId,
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

  it('a ticket opened becomes one cr.signal.needs_you, delivered once to the operations System', async () => {
    const ops = await aHook(opsSystemId);
    const cr = await seedChangeRequest(h, { title: 'Waits', status: 'blocked' });
    const ticket = pendingTicket(crRow(h, cr.id));
    h.store.interactiveTickets.set(ticket.id, ticket);

    const consumer = new AgentSignalConsumer(agentSignals());
    // Two deliveries of one projected wait still publish one signal.
    const parked = checkpoint(cr.id);
    await consumer.consume(parked);
    await consumer.consume(parked);
    // An event it does not read, and its own signal coming back off the stream.
    await consumer.consume(event('cr.changed', cr.id, { reason: 'activity.started' }));
    for (const e of publishes) await consumer.consume(e);

    expect(h.signalOutbox.rows).toHaveLength(1);
    expect(publishes.map((e) => e.type)).toEqual(['cr.signal.needs_you']);
    await deliver();

    const bodies = bodiesFor(ops.secret);
    expect(bodies).toHaveLength(1);
    expect(received[0]?.headers['x-rogo-event']).toBe('cr.signal.needs_you');
    const [row] = h.signalOutbox.rows;
    expect(bodies[0]).toMatchObject({
      id: row?.id,
      type: 'cr.signal.needs_you',
      changeRequestId: cr.id,
      customerId,
      data: {
        signalId: row?.id,
        state: 'yours',
        causeKind: 'ticket_review',
        suggestedTool: 'approve',
        approvalRequestId: null,
        approveUrl: null,
      },
      links: { changeRequest: `/api/change-requests/${cr.id}` },
    });
    // No record content: the ticket's comments, prompt and branch are not in it.
    expect(received[0]?.body).not.toContain('feature/x');

    // `recent_signals` reads it back.
    const recent = await recentSignals(
      { kind: 'system', systemId: opsSystemId, name: 'Ops', customerId: null },
      { changeRequestId: cr.id, limit: 10 },
    );
    expect(recent.signals.map((s) => s.id)).toEqual([row?.id]);
    expect(recent.signals[0]?.publishedAt).not.toBeNull();
    expect(recent.truncated).toBe(false);
  });

  it('a signal written before a crash and never published is published once at boot', async () => {
    const ops = await aHook(opsSystemId);
    const cr = await seedChangeRequest(h, { title: 'Waits', status: 'blocked' });
    h.store.interactiveTickets.set('t-1', pendingTicket(crRow(h, cr.id)));

    // The process writes the row, then dies before the publish lands.
    failPublish = 1;
    await agentSignals().onEvent(checkpoint(cr.id), EVERYONE);
    expect(publishes).toEqual([]);
    expect(h.signalOutbox.rows[0]).toMatchObject({ publishedAt: null, attempts: 1 });

    // Boot: a new process relays what is unpublished; a second boot finds nothing.
    expect(await agentSignals().relay()).toBe(1);
    expect(await agentSignals().relay()).toBe(0);
    expect(publishes).toHaveLength(1);
    await deliver();
    expect(bodiesFor(ops.secret)).toHaveLength(1);
  });

  it('a terminal failure with the consumer down is signalled by the sweep', async () => {
    const ops = await aHook(opsSystemId);
    const cr = await seedChangeRequest(h, { title: 'Ends', status: 'design' });
    // The workflow failed; its event was never read.
    await setCrFixtureStatus(h.store, cr.id, 'failed');

    const signals = agentSignals();
    await signals.sweep(EVERYONE);
    expect(publishes.map((e) => [e.type, e.data['outcome']])).toEqual([
      ['cr.signal.ended', 'failed'],
    ]);
    // The event read late, and the next sweep: nothing again.
    await signals.onEvent(event('cr.workflow.failed', cr.id), EVERYONE);
    await signals.sweep(EVERYONE);
    expect(publishes).toHaveLength(1);
    await deliver();
    expect(bodiesFor(ops.secret)).toMatchObject([
      { type: 'cr.signal.ended', changeRequestId: cr.id, data: { outcome: 'failed' } },
    ]);
  });

  it('a change request recovered into a new run that strands again on the same step is signalled again', async () => {
    const ops = await aHook(opsSystemId);
    const cr = await seedChangeRequest(h, { title: 'Stranded', status: 'design' });
    const workflowId = workflowIdFor(cr.id);
    const runIs = (runId: string) => {
      h.store.workflowRuns = new Map([
        [workflowId, { runId, status: 'running', generation: null, restartOf: null }],
      ]);
    };
    // A step scheduled ten minutes ago that no worker started: not_picked_up.
    const notPickedUp = () => {
      h.store.pendingActivities = new Map([
        [
          workflowId,
          {
            state: 'scheduled',
            scheduledAt: new Date(Date.now() - 10 * 60_000).toISOString(),
            attempt: 1,
            lastHeartbeatAt: null,
          },
        ],
      ]);
    };
    runIs('run-a');
    notPickedUp();

    const signals = agentSignals();
    await signals.sweep(EVERYONE);
    await signals.sweep(EVERYONE);
    expect(publishes.map((e) => e.type)).toEqual(['cr.signal.stranded']);

    // `recover_cr` restarted it: a new run picks the step up, then strands on it again.
    runIs('run-b');
    h.store.pendingActivities?.clear();
    await signals.sweep(EVERYONE);
    notPickedUp();
    await signals.sweep(EVERYONE);
    expect(publishes.map((e) => e.type)).toEqual(['cr.signal.stranded', 'cr.signal.stranded']);
    expect(h.signalOutbox.rows.map((r) => r.causeKey)).toEqual([
      expect.stringContaining('workflowRunId=run-a'),
      expect.stringContaining('workflowRunId=run-b'),
    ]);
    await deliver();
    expect(bodiesFor(ops.secret).map((b) => b['type'])).toEqual([
      'cr.signal.stranded',
      'cr.signal.stranded',
    ]);
  });

  // Redelivery and the ping are bot-hooks.int's; this is the live path, through the consumer.
  it("the operations System's hook hears every customer's signal; a customer System's hook its own", async () => {
    const ops = await aHook(opsSystemId);
    const mine = await aHook(customerSystemId);
    const other = otherCustomer(h);
    const myCr = await seedChangeRequest(h, { title: 'Mine', status: 'blocked' });
    const theirCr = await seedChangeRequest(h, {
      title: 'Theirs',
      status: 'blocked',
      repositoryId: other.repositoryId,
    });
    h.store.interactiveTickets.set('t-mine', pendingTicket(crRow(h, myCr.id)));
    h.store.interactiveTickets.set('t-theirs', pendingTicket(crRow(h, theirCr.id)));

    const consumer = new AgentSignalConsumer(agentSignals());
    await consumer.consume(checkpoint(myCr.id));
    await consumer.consume(checkpoint(theirCr.id));
    await deliver();

    const opsBodies = bodiesFor(ops.secret);
    expect(
      opsBodies.map((b) => b['customerId']).toSorted((a, b) => String(a).localeCompare(String(b))),
    ).toEqual([customerId, other.customerId].toSorted((a, b) => a.localeCompare(b)));
    expect(bodiesFor(mine.secret).map((b) => b['changeRequestId'])).toEqual([myCr.id]);
  });

  it('keeps the System’s full signal feed by default and filters one customer for a person', async () => {
    const other = otherCustomer(h);
    const mine = await seedChangeRequest(h, { title: 'Mine', status: 'blocked' });
    const theirs = await seedChangeRequest(h, {
      title: 'Theirs',
      status: 'blocked',
      repositoryId: other.repositoryId,
    });
    h.store.interactiveTickets.set('t-mine', pendingTicket(crRow(h, mine.id)));
    h.store.interactiveTickets.set('t-theirs', pendingTicket(crRow(h, theirs.id)));
    const signals = agentSignals();
    await signals.onEvent(checkpoint(mine.id), EVERYONE);
    await signals.onEvent(checkpoint(theirs.id), EVERYONE);
    const system = {
      kind: 'system' as const,
      systemId: opsSystemId,
      name: 'Ops',
      customerId: null,
    };
    const all = await recentSignals(system, { limit: 10 });
    expect(new Set(all.signals.map((row) => row.customerId))).toEqual(
      new Set([customerId, other.customerId]),
    );
    const filtered = await recentSignals(system, { customerId, limit: 10 });
    expect(filtered.signals.map((row) => row.changeRequestId)).toEqual([mine.id]);
    const person = {
      kind: 'person_via_model' as const,
      way: 'editor' as const,
      sub: 'ada@example.com',
      client: 'codex' as const,
      customerId: null,
    };
    const own = await recentSignals(person, { customerId, limit: 10 });
    expect(own.signals.map((row) => row.changeRequestId)).toEqual([mine.id]);
    await expect(recentSignals(person, { limit: 10 })).rejects.toMatchObject({
      code: 'NO_CUSTOMER',
      statusCode: 403,
    });
    expect(h.signalOutbox.rows).toHaveLength(2);
  });
});
