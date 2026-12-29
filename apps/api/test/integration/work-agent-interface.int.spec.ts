import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';
// The work tracking agent interface over MCP, against the fakes
// (_plans/work-tracking-agent-interface.md, 2.6): only the operations System is served — a person
// is refused `SYSTEMS_ONLY`, a customer's System `OPERATIONS_ONLY`; the tool list is exactly the
// read tools; each read tool answers on a seeded Epic whose change requests are in each readiness
// state (ready, waits on a change request, ended by a failed one) beside a draft that waits on a
// work item with no change request, a work item ready to close and stale work; an unknown
// customer is refused; a plan rework that moved a started change request is reported for it and
// not for a draft; on a bypass stack `x-rogo-dev-system: rogo-ops-dev` reaches it as the
// operations System; and the batched read makes the same reads whatever the count and kinds (the
// SQL count is `test/e2e/work-tracking/work-facts-query-count.prisma.e2e.spec.ts`).

import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  WORK_ACT_TOOL_INPUTS,
  WORK_READ_TOOL_INPUTS,
  WORK_READ_TOOL_RESULTS,
  WORK_SIGNAL_TOOL_INPUTS,
  type WorkReadToolName,
} from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  type ChangeRequestGateway,
  getChangeRequestGateway,
  registerChangeRequestGateway,
} from '../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import type { NewSignal } from '../../src/platform/core/agent-signals/SignalOutbox.port.js';
import { authBypassMiddleware } from '../../src/platform/features/middleware/authBypass.js';
import { buildExpressApp } from '../../src/server.js';
import { getWorkItemChangeRequests } from '../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { MANUAL_SOURCE } from '../../src/work-tracking/core/work-items/links.js';
import {
  getWorkItemStore,
  type IWorkItemStore,
  registerWorkItemStore,
} from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { onLoopback } from '../_helpers/loopback.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const PATH = '/api/work-items/agent-interface/mcp';
const PERSON = { 'x-test-user': 'ops@example.com' };
const AUTH = { 'x-test-user': 'auth0|writer' };
const MISSING = '00000000-0000-4000-8000-000000000999';
const RESULTS = new Map<string, { parse(value: unknown): unknown }>(
  Object.entries(WORK_READ_TOOL_RESULTS),
);
const { clientId, customerId, projectId } = TEST_IDS;
const DAY_MS = 24 * 60 * 60 * 1000;

interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
}

interface Created {
  id: string;
  displayNumber: string;
  number: number;
}

interface Entry {
  id: string;
  displayNumber: string;
  readiness: { kind: string; on?: { kind: string; id: string }[]; by?: { id: string }[] };
  after: { id: string }[];
  endedBy: { predecessor: { id: string }; title: string; workItem: { id: string } | null }[];
  nextAction: { tool: string | null; server: string | null; changeRequestId: string | null };
  says: string;
}

function json(result: ToolResult): Record<string, unknown> {
  const [part] = result.content;
  return JSON.parse(part?.text ?? '{}') as Record<string, unknown>;
}

function codeOf(result: ToolResult): string | undefined {
  return (json(result)['error'] as { code?: string } | undefined)?.code;
}

const byLocale = (a: string, b: string): number => a.localeCompare(b, 'en');

// The arguments that name only an unknown customer (and, where a tool needs one, a work item).
function unknownCustomerArgs(name: WorkReadToolName): Record<string, unknown> {
  if (name === 'explain_work_item' || name === 'work_chain') {
    return { customerId: MISSING, number: 1 };
  }
  if (name === 'similar_work') return { customerId: MISSING, id: MISSING };
  return { customerId: MISSING };
}

// Every read a port makes, by port and method.
function counting<T extends object>(target: T, port: string, calls: string[]): T {
  return new Proxy(target, {
    get(object, key, receiver) {
      const value: unknown = Reflect.get(object, key, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        calls.push(`${port}.${String(key)}`);
        return (value as (...a: unknown[]) => unknown).apply(object, args);
      };
    },
  });
}

describe('the work tracking agent interface', () => {
  let h: TestHarness;
  let ops: Client;
  const clients: Client[] = [];

  async function connect(user: string): Promise<Client> {
    if (!h.app.listening) await once(h.app, 'listening');
    const { port } = h.app.address() as AddressInfo;
    const client = new Client({ name: 'spec', version: '0' });
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${String(port)}${PATH}`),
      { requestInit: { headers: { 'x-test-user': user } } },
    );
    // The SDK's own transport against its own `Transport` type does not pass
    // `exactOptionalPropertyTypes`; the cast is on the SDK, not on our shapes.
    await client.connect(transport as unknown as Parameters<Client['connect']>[0]);
    clients.push(client);
    return client;
  }

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<ToolResult> =>
    (await ops.callTool({ name, arguments: args })) as ToolResult;

  // A tool's answer, held to its result schema.
  async function read(
    name: WorkReadToolName,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const result = await call(name, args);
    expect(result.isError, JSON.stringify(json(result))).toBeFalsy();
    const body = json(result);
    RESULTS.get(name)?.parse(body);
    expect(typeof body['says']).toBe('string');
    return body;
  }

  const post = (user: Record<string, string>) =>
    request(h.app)
      .post(PATH)
      .set({ ...user, accept: 'application/json, text/event-stream' })
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });

  const create = async (body: Record<string, unknown>): Promise<Created> => {
    const res = await request(h.app)
      .post('/api/work-items')
      .set(AUTH)
      .send({
        clientId,
        customerId,
        title: 'A work item',
        description: 'Something',
        projectIds: [projectId],
        ...body,
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data as Created;
  };

  // A CR of the customer's repository, linked by hand to the work item.
  const linkedCr = async (
    workItemId: string,
    input: Parameters<typeof seedChangeRequest>[1] = {},
    covers: { id: string; text: string }[] = [],
  ) => {
    const cr = await seedChangeRequest(h, input);
    await getWorkItemChangeRequests().link(
      workItemId,
      {
        changeRequestId: cr.id,
        repositoryId: cr.repositoryId,
        covers,
        after: [],
        source: MANUAL_SOURCE,
      },
      EVERYONE,
    );
    return cr;
  };

  const putAfter = async (crId: string, afterId: string, note: string | null = null) => {
    const res = await request(h.app)
      .put(`/api/work-items/change-requests/${crId}/after/${afterId}`)
      .set(AUTH)
      .send({ customerId, note });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };

  const putItemAfter = async (id: string, afterId: string, note: string | null = null) => {
    const res = await request(h.app)
      .put(`/api/work-items/${id}/after/${afterId}`)
      .set(AUTH)
      .send({ customerId, note });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };

  // Makes a CR's last change `days` ago.
  function movedDaysAgo(id: string, days: number): void {
    const row = h.store.changeRequests.get(id);
    if (row === undefined) throw new Error(`no CR ${id}`);
    row.updatedAt = new Date(Date.now() - days * DAY_MS);
  }

  // The seeded world:
  // - Epic E (under Initiative I): `done` completed; `ready` after it (ready); `waits` after
  //   `ready` (waits on a CR); `ended` after the Bug's failed CR (ended).
  // - Bug B: one failed CR, moved 30 days ago (stale In Progress).
  // - Request R: To Do, no CR; Epic E2 comes after R, and its draft waits on R (empty work item).
  // - Bug C: one completed CR, two "Done when" lines nobody covers (ready to close).
  // - Request S: In Progress with no CR.
  async function seed() {
    const initiative = await create({
      kind: 'initiative',
      title: 'Make login boring',
      projectIds: [],
    });
    const epic = await create({
      kind: 'epic',
      title: 'Login rework',
      initiativeId: initiative.id,
      acceptanceCriteria: 'Login works\nSSO works',
    });
    const bug = await create({ kind: 'bug', title: 'Login loops', expected: 'It logs in' });
    const done = await linkedCr(epic.id, { title: 'Token refresh' }, [
      { id: 'DW1', text: 'Login works' },
    ]);
    const ready = await linkedCr(epic.id, { title: 'SSO callback' });
    const waits = await linkedCr(epic.id, { title: 'SSO logout' });
    const ended = await linkedCr(epic.id, { title: 'Session audit' });
    const failed = await linkedCr(bug.id, { title: 'Fix the loop' });
    await putAfter(ready.id, done.id);
    await putAfter(waits.id, ready.id, 'Reuse the callback');
    await putAfter(ended.id, failed.id);
    await setCrFixtureStatus(h.store, done.id, 'completed');
    await setCrFixtureStatus(h.store, failed.id, 'failed');
    movedDaysAgo(failed.id, 30);

    const empty = await create({ kind: 'request', title: 'Pick an SSO vendor' });
    const later = await create({ kind: 'epic', title: 'SSO rollout' });
    const queued = await linkedCr(later.id, { title: 'Roll out SSO' });
    await putItemAfter(later.id, empty.id, 'Once the vendor is chosen');

    const closable = await create({
      kind: 'bug',
      title: 'Logout button hidden',
      expected: 'It shows',
      acceptanceCriteria: 'The button shows\nIt logs out',
    });
    const closed = await linkedCr(closable.id, { title: 'Show the button' });
    await setCrFixtureStatus(h.store, closed.id, 'completed');

    const idle = await create({ kind: 'request', title: 'Remember me', status: 'in_progress' });
    return {
      initiative,
      epic,
      bug,
      empty,
      later,
      closable,
      idle,
      crs: { done, ready, waits, ended, failed, queued, closed },
    };
  }

  beforeEach(async () => {
    h = buildTestApp();
    await h.systems.add({
      name: 'Rogo ops bots',
      auth0ClientId: 'ops-client',
      customerId: null,
      createdBy: 'ops',
    });
    await h.systems.add({
      name: 'Analyst',
      auth0ClientId: 'analyst-client',
      customerId,
      createdBy: 'ops',
    });
    ops = await connect('ops-client@clients');
  });

  afterEach(async () => {
    for (const client of clients.splice(0)) await client.close();
    resetAllPorts();
  });

  it('serves the operations System only', async () => {
    const person = await post(PERSON);
    expect(person.status).toBe(403);
    expect(person.body.error.code).toBe('SYSTEMS_ONLY');

    const customers = await post({ 'x-test-user': 'analyst-client@clients' });
    expect(customers.status).toBe(403);
    expect(customers.body.error.code).toBe('OPERATIONS_ONLY');
  });

  it('on a bypass stack, `x-rogo-dev-system: rogo-ops-dev` reaches it as the operations System', async () => {
    await h.systems.add({
      name: 'Rogo ops bots (dev)',
      auth0ClientId: 'rogo-ops-dev',
      customerId: null,
      createdBy: 'ops',
    });
    // The app as `server.ts` mounts it with AUTH_BYPASS on: the bypass is its auth.
    const bypass = onLoopback(buildExpressApp({ authMiddleware: authBypassMiddleware }));
    const LIST = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
    const postAs = (headers: Record<string, string>, body: Record<string, unknown> = LIST) =>
      request(bypass)
        .post(PATH)
        .set({ ...headers, accept: 'application/json, text/event-stream' })
        .send(body);

    const ops = await postAs({ 'x-rogo-dev-system': 'rogo-ops-dev' });
    expect(ops.status, JSON.stringify(ops.body)).toBe(200);
    const names = (ops.body.result.tools as { name: string }[]).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(Object.keys(WORK_READ_TOOL_INPUTS)));

    const answer = await postAs(
      { 'x-rogo-dev-system': 'rogo-ops-dev' },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'list_work_items', arguments: { customerId } },
      },
    );
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(answer.body.result.isError, JSON.stringify(answer.body)).toBeFalsy();

    // Without the header the bypass is its dev person; a customer's System is refused.
    expect((await postAs({})).body.error.code).toBe('SYSTEMS_ONLY');
    expect((await postAs({ 'x-rogo-dev-system': 'analyst-client' })).body.error.code).toBe(
      'OPERATIONS_ONLY',
    );
  });

  it('lists exactly the read tools, the act tools and the signal tool', async () => {
    const listed = await ops.listTools();
    expect(listed.tools.map((t) => t.name).toSorted((a, b) => a.localeCompare(b))).toEqual(
      [
        ...Object.keys(WORK_READ_TOOL_INPUTS),
        ...Object.keys(WORK_ACT_TOOL_INPUTS),
        ...Object.keys(WORK_SIGNAL_TOOL_INPUTS),
      ].toSorted((a, b) => a.localeCompare(b)),
    );
    const similar = listed.tools.find((t) => t.name === 'similar_work');
    expect(similar?.description).toMatch(/model call/);
  });

  it('refuses an unknown customer, an unknown work item and a work item named twice', async () => {
    for (const name of Object.keys(WORK_READ_TOOL_INPUTS) as WorkReadToolName[]) {
      const result = await call(name, unknownCustomerArgs(name));
      expect(result.isError, name).toBe(true);
      expect(codeOf(result), name).toBe('NOT_FOUND');
    }
    const unknown = await call('explain_work_item', { customerId, number: 'B-404' });
    expect(codeOf(unknown)).toBe('NOT_FOUND');
    const byId = await call('work_chain', { customerId, id: MISSING });
    expect(codeOf(byId)).toBe('NOT_FOUND');
    const twice = await call('explain_work_item', { customerId, id: MISSING, number: 3 });
    expect(codeOf(twice)).toBe('VALIDATION_FAILED');
  });

  it('list_work_items: each with its change requests counted by status and a next action', async () => {
    const w = await seed();
    const all = await read('list_work_items', { customerId });
    const items = all['workItems'] as {
      id: string;
      changeRequests: { total: number; byStatus: Record<string, number> };
      nextAction: { tool: string | null; server: string | null; changeRequestId: string | null };
    }[];
    expect(all['total']).toBe(7);
    expect(all['truncated']).toBe(false);
    const epic = items.find((i) => i.id === w.epic.id);
    expect(epic?.changeRequests).toEqual({ total: 4, byStatus: { completed: 1, draft: 3 } });
    // The Epic's ended draft comes first: start it anyway (approved), here, or explain the failed
    // CR it comes after first.
    expect(epic?.nextAction).toMatchObject({
      tool: 'start_anyway',
      server: 'rogo-work',
      changeRequestId: w.crs.ended.id,
      also: ['explain_cr', 'recover_cr'],
    });
    expect(items.find((i) => i.id === w.bug.id)?.nextAction).toMatchObject({
      tool: 'explain_cr',
      server: 'rogo-cr',
      changeRequestId: w.crs.failed.id,
    });
    expect(items.find((i) => i.id === w.later.id)?.nextAction).toMatchObject({
      tool: 'work_chain',
      server: 'rogo-work',
    });
    expect(items.find((i) => i.id === w.idle.id)?.nextAction).toMatchObject({
      tool: 'intake_create',
      server: 'rogo-cr',
    });

    const bugs = await read('list_work_items', { customerId, kind: ['bug'] });
    expect((bugs['workItems'] as { id: string }[]).map((i) => i.id).toSorted(byLocale)).toEqual(
      [w.bug.id, w.closable.id].toSorted(byLocale),
    );
    const todo = await read('list_work_items', { customerId, status: ['todo'] });
    expect((todo['workItems'] as { id: string }[]).map((i) => i.id)).toContain(w.empty.id);
    const byText = await read('list_work_items', { customerId, text: 'vendor' });
    expect((byText['workItems'] as { id: string }[]).map((i) => i.id)).toEqual([w.empty.id]);
    const capped = await read('list_work_items', { customerId, limit: 2 });
    expect(capped).toMatchObject({ total: 7, truncated: true });
    expect(capped['workItems']).toHaveLength(2);
  });

  it('explain_work_item: the Epic’s change requests in each readiness state, put into words', async () => {
    const w = await seed();
    const body = await read('explain_work_item', { customerId, number: w.epic.displayNumber });
    expect(body).toMatchObject({
      customerId,
      workItem: { id: w.epic.id, kind: 'epic', status: 'in_progress' },
      initiative: { id: w.initiative.id, kind: 'initiative' },
      readyToClose: false,
      planMovedStarted: false,
      proposal: null,
      doneWhen: [{ text: 'Login works' }, { text: 'SSO works' }],
      uncovered: [{ text: 'SSO works' }],
    });
    const entries = body['changeRequests'] as Entry[];
    const byId = new Map(entries.map((e) => [e.id, e]));
    expect(byId.get(w.crs.ready.id)?.readiness.kind).toBe('ready');
    expect(byId.get(w.crs.ready.id)?.after.map((a) => a.id)).toEqual([w.crs.done.id]);
    expect(byId.get(w.crs.ready.id)?.nextAction).toMatchObject({
      tool: 'dispatch_report',
      server: 'rogo-cr',
      changeRequestId: w.crs.ready.id,
    });
    expect(byId.get(w.crs.waits.id)?.readiness).toMatchObject({
      kind: 'waits',
      on: [{ kind: 'change_request', id: w.crs.ready.id }],
    });
    expect(byId.get(w.crs.waits.id)?.nextAction.tool).toBeNull();
    const ended = byId.get(w.crs.ended.id);
    expect(ended?.readiness).toMatchObject({ kind: 'ended', by: [{ id: w.crs.failed.id }] });
    expect(ended?.endedBy).toMatchObject([
      { predecessor: { id: w.crs.failed.id }, title: 'Fix the loop', workItem: { id: w.bug.id } },
    ]);
    expect(byId.get(w.crs.done.id)?.nextAction.tool).toBeNull();
    expect(body['says']).toContain('SSO works');

    // By id answers the same work item.
    const again = await read('explain_work_item', { customerId, id: w.epic.id });
    expect(again['workItem']).toEqual(body['workItem']);
  });

  it('explain_work_item: what is needed and the proposed approach, in full', async () => {
    const item = await create({
      kind: 'request',
      title: 'Show the VAT number',
      description: 'Every invoice shows the VAT number.',
      guidance: 'Add the column first, then the invoice template.',
    });
    const body = await read('explain_work_item', { customerId, id: item.id });
    expect(body['sections']).toEqual(
      expect.arrayContaining([
        { label: "What's needed", text: 'Every invoice shows the VAT number.' },
      ]),
    );
    expect(body['guidance']).toBe('Add the column first, then the invoice template.');
  });

  it('explain_work_item: the proposal it was filed from', async () => {
    const system = await h.systems.add({
      name: 'Models bot',
      auth0ClientId: 'models-client',
      customerId: null,
      createdBy: 'ops',
    });
    const item = await create({ kind: 'tech_debt', title: 'Raise the cap', cost: 'A run a week' });
    const added = await h.proposals.add({
      id: '00000000-0000-4000-8000-0000000000a1',
      customerId,
      proposer: { kind: 'system', id: system.id },
      proposedBy: 'models',
      key: 'models/turn-cap',
      kind: 'tech_debt',
      draft: { title: 'Raise the cap', description: 'It costs.', cost: 'A run a week' },
      rationale: 'Seen three times.',
      changeRequestId: null,
    });
    if (added === null) throw new Error('added');
    const decided = (causeKey: string): NewSignal => ({
      id: randomUUID(),
      type: 'work.signal.proposal_decided',
      subject: { kind: 'work_item_proposal', id: added.id },
      changeRequestId: null,
      customerId,
      causeKey,
      data: {},
      at: new Date(),
    });
    await h.proposals.accept(
      added.id,
      { decidedBy: 'ada@example.com', decidedAt: new Date(), projectId },
      decided(`proposal_decided:${added.id}:accepted`),
    );
    await h.proposals.linkWorkItem(
      added.id,
      { id: item.id, ref: item.displayNumber },
      decided(`proposal_decided:${added.id}:accepted:${item.id}`),
    );

    const body = await read('explain_work_item', { customerId, id: item.id });
    expect(body['proposal']).toMatchObject({
      id: added.id,
      key: 'models/turn-cap',
      status: 'accepted',
      rationale: 'Seen three times.',
      proposer: { kind: 'system', id: system.id, name: 'Models bot' },
      decidedBy: 'ada@example.com',
      link: `http://web.test/work-item-proposals/${added.id}`,
    });
    expect(body['nextAction']).toMatchObject({ tool: 'intake_create', server: 'rogo-cr' });
  });

  it('work_chain: what it comes after and what comes after it, with its CRs in order', async () => {
    const w = await seed();
    const later = await read('work_chain', { customerId, id: w.later.id });
    expect(later).toMatchObject({
      workItem: { id: w.later.id },
      comesAfter: [
        {
          workItem: { id: w.empty.id, status: 'todo' },
          note: 'Once the vendor is chosen',
          changeRequests: { total: 0 },
        },
      ],
      comesBefore: [],
      changeRequests: [
        {
          id: w.crs.queued.id,
          readiness: { kind: 'waits', on: [{ kind: 'work_item', id: w.empty.id }] },
          planMoved: [],
        },
      ],
      planMovedStarted: false,
    });

    const empty = await read('work_chain', { customerId, number: w.empty.number });
    expect(empty).toMatchObject({
      comesAfter: [],
      comesBefore: [{ workItem: { id: w.later.id }, changeRequests: { total: 1 } }],
      changeRequests: [],
    });

    const epic = await read('work_chain', { customerId, id: w.epic.id });
    const entries = epic['changeRequests'] as Entry[];
    expect(entries.map((e) => [e.id, e.readiness.kind])).toEqual(
      expect.arrayContaining([
        [w.crs.ready.id, 'ready'],
        [w.crs.waits.id, 'waits'],
        [w.crs.ended.id, 'ended'],
      ]),
    );
    const ended = entries.find((e) => e.id === w.crs.ended.id);
    expect(ended?.after).toMatchObject([{ id: w.crs.failed.id, workItem: { id: w.bug.id } }]);
  });

  it('explain_work_item and work_chain: a plan rework that moved a started CR, not a draft', async () => {
    const epic = await create({ kind: 'epic', title: 'Billing rework' });
    const running = await linkedCr(epic.id, { title: 'Add the column', status: 'implementation' });
    const draft = await linkedCr(epic.id, { title: 'Drop the old one' });
    const store = getWorkItemStore();
    const both = [running.id, draft.id];
    // Both under the first plan, as the Dispatcher records it when each starts; the rework names
    // both in `affected`, as `out-of-date.ts` reads it.
    await store.recordPlan(epic.id, { waves: [{ changeRequests: both, why: 'w' }] }, MANUAL_SOURCE);
    await store.recordPlanVersion(running.id, 1);
    await store.recordPlanVersion(draft.id, 1);
    await store.recordPlan(
      epic.id,
      {
        waves: [{ changeRequests: both, why: 'w' }],
        affected: [
          { changeRequestId: running.id, what: 'Reads the new column' },
          { changeRequestId: draft.id, what: 'Drops the old one' },
        ],
      },
      MANUAL_SOURCE,
    );

    const moved = [{ version: 2, what: 'Reads the new column' }];
    for (const name of ['explain_work_item', 'work_chain'] as const) {
      const body = await read(name, { customerId, id: epic.id });
      expect(body['planMovedStarted'], name).toBe(true);
      const entries = body['changeRequests'] as (Entry & { planMoved: unknown[] })[];
      const byId = new Map(entries.map((e) => [e.id, e]));
      expect(byId.get(running.id)?.planMoved, name).toEqual(moved);
      expect(byId.get(draft.id)?.planMoved, name).toEqual([]);
    }
    const explained = await read('explain_work_item', { customerId, id: epic.id });
    expect(explained['says']).toContain('already started');
  });

  it('whats_blocked: the draft ended by a failed CR and the one waiting on an empty work item', async () => {
    const w = await seed();
    const body = await read('whats_blocked', { customerId });
    expect(body['ended']).toMatchObject([
      {
        changeRequest: { id: w.crs.ended.id, workItem: { id: w.epic.id } },
        endedBy: [{ predecessor: { kind: 'change_request', id: w.crs.failed.id } }],
        nextAction: { tool: 'start_anyway', server: 'rogo-work', changeRequestId: w.crs.ended.id },
      },
    ]);
    expect(body['waitsOnEmptyWorkItem']).toMatchObject([
      {
        changeRequest: { id: w.crs.queued.id, workItem: { id: w.later.id } },
        waitsOn: [{ id: w.empty.id }],
        nextAction: { tool: 'work_chain', server: 'rogo-work' },
      },
    ]);
  });

  it('ready_to_close: open work items whose CRs are all closed, with the lines nobody covers', async () => {
    const w = await seed();
    const body = await read('ready_to_close', { customerId });
    expect(body['workItems']).toMatchObject([
      {
        id: w.closable.id,
        changeRequests: { total: 1, byStatus: { completed: 1 } },
        uncovered: [{ text: 'It shows' }, { text: 'The button shows' }, { text: 'It logs out' }],
      },
    ]);
  });

  it('stale_work: In Progress with nothing moved in `days`, and In Progress with no CR', async () => {
    const w = await seed();
    const body = await read('stale_work', { customerId });
    expect(body['days']).toBe(7);
    expect(body['stale']).toMatchObject([{ id: w.bug.id, lastMoved: { id: w.crs.failed.id } }]);
    expect(body['noChangeRequests']).toMatchObject([{ id: w.idle.id }]);
    const wider = await read('stale_work', { customerId, days: 60 });
    expect(wider['stale']).toEqual([]);
  });

  it('similar_work: the form’s aid, one model call, the client the customer’s', async () => {
    const login = await create({ kind: 'bug', title: 'Login loops', expected: 'It logs in' });
    const other = await create({ kind: 'bug', title: 'Login bounces', expected: 'It logs in' });
    h.model.reply(
      JSON.stringify({
        items: [
          { workItem: other.displayNumber, reason: 'The same loop.' },
          { workItem: 'B-99', reason: 'Not a candidate.' },
        ],
      }),
    );
    const body = await read('similar_work', { customerId, id: login.id });
    expect(body).toMatchObject({
      workItem: { id: login.id },
      suggestions: [
        {
          workItem: { id: other.id },
          reason: 'The same loop.',
          nextAction: { tool: 'explain_work_item', server: 'rogo-work' },
        },
      ],
    });
    expect(h.model.requests).toHaveLength(1);
    const prompt = h.model.requests[0]?.messages[1]?.content ?? '';
    expect(prompt).toContain('Login loops');
    expect(prompt).not.toContain(`${login.displayNumber} (`);
  });

  it('reads the customer in the same reads whatever the count', async () => {
    await seed();
    const calls: string[] = [];
    registerWorkItemStore(counting<IWorkItemStore>(getWorkItemStore(), 'store', calls));
    registerChangeRequestGateway(
      counting<ChangeRequestGateway>(getChangeRequestGateway(), 'gateway', calls),
    );

    await read('whats_blocked', { customerId });
    const few = [...calls];
    calls.length = 0;

    // More of every kind: the store reads each kind's own fields, so the count must not follow
    // the kinds present either (on Prisma: the e2e spec named above).
    for (const title of ['One more', 'Two more', 'Three more']) {
      const bug = await create({ kind: 'bug', title, expected: 'It works' });
      const fix = await linkedCr(bug.id, { title: `Fix: ${title}` });
      await setCrFixtureStatus(h.store, fix.id, 'completed');
      const request = await create({ kind: 'request', title: `Ask: ${title}` });
      await linkedCr(request.id, { title: `Do: ${title}` });
      const debt = await create({
        kind: 'tech_debt',
        title: `Debt: ${title}`,
        cost: 'A run a week',
      });
      await linkedCr(debt.id, { title: `Pay: ${title}`, status: 'design' });
      const epic = await create({ kind: 'epic', title: `Epic: ${title}` });
      const first = await linkedCr(epic.id, { title: `First: ${title}` });
      const then = await linkedCr(epic.id, { title: `Then: ${title}` });
      await putAfter(then.id, first.id);
      await create({ kind: 'initiative', title: `Initiative: ${title}`, projectIds: [] });
    }
    calls.length = 0;
    await read('whats_blocked', { customerId });
    expect(calls).toEqual(few);
    expect(calls.filter((c) => c === 'gateway.summaries').length).toBeLessThanOrEqual(2);
    expect(calls).not.toContain('store.findById');
  });
});
