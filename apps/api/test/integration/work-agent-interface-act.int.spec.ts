import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';
// The work tracking agent interface's act tools over MCP, against the fakes
// (_plans/work-tracking-agent-interface.md, 3.3–3.6):
//   - `mark_done` closes alone a work item ready to close whose change requests all completed and
//     whose "Done when" lines are all covered — one audit line, the System and no approver — and
//     answers `needs_approval` when a line is uncovered or a change request failed or was
//     cancelled;
//   - races, deterministic through the MCP path: a link added, a criterion edited or a change
//     request restarted between the facts read and the completion — none completes the work item;
//   - every gated tool changes nothing until a person approves (the work item read unchanged),
//     then runs once (approved twice, once); a stale approve is refused STALE; each service refusal
//     reaches the request as `failed` with the route's code; an approved action's audit line keeps
//     the approving person;
//   - `start_anyway` is for a draft whose readiness is `ended`: a ready or waiting one is refused
//     NOT_ENDED and nothing is filed; one whose predecessor came back before approve is STALE;
//   - a refusal while gathering again at approve (an order edge's change request unlinked, its
//     work item moved to another customer, the work item deleted) is `failed` with its code.

import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  WORK_ACT_TOOL_INPUTS,
  type WorkActToolInputName,
  workActToolResultSchema,
  workItemInputSchema,
} from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getWorkItemChangeRequests } from '../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { MANUAL_SOURCE } from '../../src/work-tracking/core/work-items/links.js';
import type { FakeWorkItemStore } from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemStore.js';
import {
  getWorkItemStore,
  registerWorkItemStore,
} from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import type { WorkItem } from '../../src/work-tracking/core/work-items/types.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const PATH = '/api/work-items/agent-interface/mcp';
const AUTH = { 'x-test-user': 'auth0|writer' };
const PERSON = { 'x-test-user': 'ada@example.com' };
const REASON = 'The operator asked me to keep the work items in step.';
const { clientId, customerId, projectId } = TEST_IDS;

interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
}

interface Created {
  id: string;
  displayNumber: string;
  number: number;
  updatedAt: string;
}

function json(result: ToolResult): Record<string, unknown> {
  const [part] = result.content;
  return JSON.parse(part?.text ?? '{}') as Record<string, unknown>;
}

const byName = (a: string, b: string): number => a.localeCompare(b, 'en');

// A tool error's code.
function codeOf(result: ToolResult): string | undefined {
  return (json(result)['error'] as { code?: string } | undefined)?.code;
}

// The store the harness wires: the fake, whose rows a case moves by hand.
const fakeStore = (): FakeWorkItemStore => getWorkItemStore() as FakeWorkItemStore;

// An approved request that failed on a refusal with this code, nothing done.
const failedWith = (refusal: string) => ({
  changed: true,
  request: { status: 'failed', result: { code: 'failed', refusal } },
});

// The customer's work item as the store holds it.
async function item(id: string): Promise<WorkItem> {
  const found = await getWorkItemStore().findById(customerId, id, EVERYONE);
  if (found === null) throw new Error(`no work item ${id}`);
  return found;
}
// The store, with `race` run once right before the guarded completion reads under its lock:
// between the tool's facts read and the completion.
function raceBeforeCompletion(race: () => Promise<void>): void {
  const store = getWorkItemStore();
  let fired = false;
  registerWorkItemStore(
    new Proxy(store, {
      get(target, key, receiver) {
        const value: unknown = Reflect.get(target, key, receiver);
        if (typeof value !== 'function') return value;
        if (key === 'completeIfStill') {
          return async (...args: unknown[]) => {
            if (!fired) {
              fired = true;
              await race();
            }
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        }
        return (value as (...a: unknown[]) => unknown).bind(target);
      },
    }),
  );
}
describe('the work tracking agent interface’s act tools', () => {
  let h: TestHarness;
  let ops: Client;
  let opsId: string;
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

  const call = async (name: string, args: Record<string, unknown>): Promise<ToolResult> =>
    (await ops.callTool({
      name,
      arguments: { customerId, reason: REASON, ...args },
    })) as ToolResult;

  // An act tool's answer, held to its result schema.
  async function act(
    name: WorkActToolInputName,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const result = await call(name, args);
    expect(result.isError, JSON.stringify(json(result))).toBeFalsy();
    const body = json(result);
    workActToolResultSchema.parse(body);
    return body;
  }

  // Answered `needs_approval`, with its request stored, pending, about the work item.
  async function gated(
    name: WorkActToolInputName,
    args: Record<string, unknown>,
    workItemId: string,
  ): Promise<string> {
    const body = await act(name, args);
    expect(body, JSON.stringify(body)).toMatchObject({
      status: 'needs_approval',
      approveUrl: expect.stringContaining('/approvals/'),
      policy: expect.any(String),
      summary: expect.any(String),
    });
    const requestId = body['requestId'] as string;
    expect(await h.approvals.byId(requestId)).toMatchObject({
      status: 'pending',
      tool: name,
      subject: { kind: 'work_item', id: workItemId },
      requestedBy: `system:${opsId}`,
      reason: REASON,
      facts: { workItemId, customerId, displayNumber: expect.any(String) },
    });
    return requestId;
  }

  async function approve(requestId: string): Promise<Record<string, unknown>> {
    const res = await request(h.app).post(`/api/agent-approvals/${requestId}/approve`).set(PERSON);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as Record<string, unknown>;
  }

  const APPROVED_ONCE = {
    changed: true,
    request: { status: 'approved', result: { code: 'done' } },
  };
  const NO_OP = { changed: false, request: { status: 'approved' } };

  function actions() {
    return h.audit
      .ofType('agent.action_taken')
      .map((e) => e.payload as { tool: string; subject: unknown; agent: Record<string, unknown> });
  }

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

  // A CR of the customer's repository (or `input.repositoryId`), linked by hand to the work item.
  const linkedCr = async (
    workItemId: string,
    input: Parameters<typeof seedChangeRequest>[1] = {},
    covers: { id: string; text: string }[] = [],
    after: string[] = [],
  ) => {
    const cr = await seedChangeRequest(h, input);
    await getWorkItemChangeRequests().link(
      workItemId,
      {
        changeRequestId: cr.id,
        repositoryId: cr.repositoryId,
        covers,
        after,
        source: MANUAL_SOURCE,
      },
      EVERYONE,
    );
    return cr;
  };

  const putAfter = async (crId: string, afterId: string) => {
    const res = await request(h.app)
      .put(`/api/work-items/change-requests/${crId}/after/${afterId}`)
      .set(AUTH)
      .send({ customerId, note: null });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };

  const orderOf = async (workItemId: string) => {
    const res = await request(h.app)
      .get(`/api/work-items/${workItemId}/order?customerId=${customerId}`)
      .set(AUTH);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as {
      changeRequests: { changeRequestId: string; comesAfter: unknown[] }[];
      comesAfter: unknown[];
    };
  };

  // A repository of another customer.
  function otherCustomersRepository(): string {
    const now = new Date();
    const base = {
      description: null,
      settings: {},
      isActive: true,
      createdAt: now,
      updatedAt: now,
    };
    const customer = randomUUID();
    const product = randomUUID();
    const project = randomUUID();
    const repo = randomUUID();
    h.store.customers.set(customer, { ...base, id: customer, clientId, name: 'Another' });
    h.store.products.set(product, { ...base, id: product, customerId: customer, name: 'P' });
    h.store.projects.set(project, { ...base, id: project, productId: product, name: 'Q' });
    h.store.repositories.set(repo, {
      ...base,
      id: repo,
      projectId: project,
      name: 'Theirs',
      repoUrl: 'https://example.com/theirs.git',
      defaultBranch: 'main',
      clonePath: null,
    });
    return repo;
  }

  function siblingProject(): string {
    const now = new Date();
    const id = randomUUID();
    const filed = h.store.projects.get(projectId);
    if (filed === undefined) throw new Error('no project');
    h.store.projects.set(id, { ...filed, id, name: 'Sibling', createdAt: now, updatedAt: now });
    return id;
  }

  // A Request whose one CR completed and covers both of its lines: closable alone.
  async function closable(): Promise<{ id: string; crId: string }> {
    const created = await create({
      kind: 'request',
      title: 'Reopen a closed change request',
      acceptanceCriteria: 'It reopens\nIt says who reopened it',
    });
    const cr = await linkedCr(created.id, {}, [
      { id: 'DW1', text: 'It reopens' },
      { id: 'DW2', text: 'It says who reopened it' },
    ]);
    await setCrFixtureStatus(h.store, cr.id, 'completed');
    expect((await item(created.id)).status).toBe('in_progress');
    return { id: created.id, crId: cr.id };
  }

  // An order between two change requests of an Epic, filed for approval.
  async function filedOrder() {
    const epic = await create({ kind: 'epic' });
    const first = await linkedCr(epic.id);
    const next = await linkedCr(epic.id);
    const requestId = await gated(
      'order_after',
      { edge: { kind: 'change_request', changeRequestId: next.id, afterId: first.id } },
      epic.id,
    );
    return { epic, next, requestId };
  }

  beforeEach(async () => {
    h = buildTestApp();
    const system = await h.systems.add({
      name: 'Rogo ops bots',
      auth0ClientId: 'ops-client',
      customerId: null,
      createdBy: 'ops',
    });
    opsId = system.id;
    ops = await connect('ops-client@clients');
  });

  afterEach(async () => {
    for (const client of clients.splice(0)) await client.close();
    resetAllPorts();
  });

  describe('mark_done', () => {
    it('closes alone a work item ready to close: one audit line, the System and no approver', async () => {
      const { id } = await closable();
      const body = await act('mark_done', { workItemId: id });
      expect(body).toMatchObject({
        status: 'done',
        decision: 'alone',
        subject: { kind: 'work_item', id },
        output: { workItem: { id, status: 'done' } },
      });
      expect((await item(id)).status).toBe('done');
      expect(await h.approvals.list({ limit: 10 })).toEqual([]);
      expect(actions()).toEqual([
        {
          tool: 'mark_done',
          subject: { kind: 'work_item', id },
          agent: expect.objectContaining({
            tool: 'mark_done',
            decision: 'alone',
            requestedBy: `system:${opsId}`,
            approvedBy: null,
            requestId: null,
            executionId: body['executionId'],
            outcome: 'done',
          }),
        },
      ]);
    });

    it('needs approval when a "Done when" line is uncovered; approved, it closes once, the person kept', async () => {
      const created = await create({
        kind: 'request',
        acceptanceCriteria: 'It reopens\nIt says who reopened it',
      });
      const cr = await linkedCr(created.id, {}, [{ id: 'DW1', text: 'It reopens' }]);
      await setCrFixtureStatus(h.store, cr.id, 'completed');
      const before = await item(created.id);

      const requestId = await gated('mark_done', { workItemId: created.id }, created.id);
      expect(await item(created.id)).toEqual(before);
      expect(actions()).toEqual([]);

      expect(await approve(requestId)).toMatchObject(APPROVED_ONCE);
      expect((await item(created.id)).status).toBe('done');
      expect(await approve(requestId)).toMatchObject(NO_OP);
      expect(actions()).toEqual([
        expect.objectContaining({
          tool: 'mark_done',
          agent: expect.objectContaining({
            decision: 'approval',
            requestedBy: `system:${opsId}`,
            approvedBy: 'ada@example.com',
            requestId,
            outcome: 'done',
          }),
        }),
      ]);
    });

    it('needs approval when a change request failed or was cancelled, a replacement completed included', async () => {
      for (const ended of ['failed', 'cancelled']) {
        const created = await create({ kind: 'request', acceptanceCriteria: 'It reopens' });
        const first = await linkedCr(created.id);
        await setCrFixtureStatus(h.store, first.id, ended);
        const replacement = await linkedCr(created.id, {}, [{ id: 'DW1', text: 'It reopens' }]);
        await setCrFixtureStatus(h.store, replacement.id, 'completed');
        const before = await item(created.id);
        const body = await act('mark_done', { workItemId: created.id });
        expect(body, ended).toMatchObject({
          status: 'needs_approval',
          policy: expect.stringContaining(ended),
        });
        expect(await item(created.id)).toEqual(before);
      }
      expect(actions()).toEqual([]);
    });

    describe('races between the facts read and the completion: none completes', () => {
      it('a link added', async () => {
        const { id } = await closable();
        raceBeforeCompletion(async () => {
          await linkedCr(id);
        });
        const body = await act('mark_done', { workItemId: id });
        expect(body).toMatchObject({ status: 'needs_approval' });
        expect((await item(id)).status).toBe('in_progress');
        expect(actions()).toEqual([]);
      });

      it('a criterion edited', async () => {
        const { id } = await closable();
        raceBeforeCompletion(async () => {
          const now = await item(id);
          await getWorkItemStore().update(
            customerId,
            id,
            workItemInputSchema.parse({
              ...now,
              acceptanceCriteria: 'It reopens\nIt says who reopened it\nIt keeps the history',
            }),
            now.updatedAt,
          );
        });
        const body = await act('mark_done', { workItemId: id });
        expect(body).toMatchObject({
          status: 'needs_approval',
          policy: expect.stringMatching(/line/),
        });
        expect((await item(id)).status).toBe('in_progress');
        expect(actions()).toEqual([]);
      });

      it('a change request restarted', async () => {
        const { id, crId } = await closable();
        raceBeforeCompletion(async () => {
          await setCrFixtureStatus(h.store, crId, 'design');
        });
        const body = await act('mark_done', { workItemId: id });
        expect(body).toMatchObject({ status: 'needs_approval' });
        expect((await item(id)).status).toBe('in_progress');
        expect(actions()).toEqual([]);
      });

      it('only its version moved: it decides again on the new facts and closes, once', async () => {
        const { id } = await closable();
        raceBeforeCompletion(async () => {
          const now = await item(id);
          await getWorkItemStore().update(
            customerId,
            id,
            workItemInputSchema.parse({ ...now, title: 'Reopen a closed one' }),
            now.updatedAt,
          );
        });
        const body = await act('mark_done', { workItemId: id });
        expect(body).toMatchObject({ status: 'done', decision: 'alone' });
        expect((await item(id)).status).toBe('done');
        expect(actions()).toHaveLength(1);
      });
    });
  });

  describe('the gated tools: nothing until approved, then once', () => {
    interface Scenario {
      tool: WorkActToolInputName;
      // Makes the world; returns the call's arguments, the work item the request is about, and
      // what to check once it ran.
      setup(): Promise<{
        args: Record<string, unknown>;
        workItemId: string;
        ran(): Promise<void>;
        summary?: RegExp;
      }>;
    }

    const scenarios: Scenario[] = [
      {
        tool: 'set_status',
        async setup() {
          const created = await create({ kind: 'request' });
          return {
            args: { workItemId: created.id, status: 'canceled', cancelReason: 'wont_do' },
            workItemId: created.id,
            summary: /drafts that come after it become ended/,
            async ran() {
              expect(await item(created.id)).toMatchObject({
                status: 'canceled',
                cancelReason: 'wont_do',
              });
            },
          };
        },
      },
      {
        tool: 'edit_work_item',
        async setup() {
          const created = await create({ kind: 'bug', expected: 'It logs in', status: 'todo' });
          return {
            args: {
              workItemId: created.id,
              title: 'Login loops on Safari',
              acceptanceCriteria: 'It logs in on Safari',
              steps: 'Open Safari; sign in',
            },
            workItemId: created.id,
            async ran() {
              expect(await item(created.id)).toMatchObject({
                kind: 'bug',
                title: 'Login loops on Safari',
                acceptanceCriteria: 'It logs in on Safari',
                steps: 'Open Safari; sign in',
                expected: 'It logs in',
                status: 'todo',
              });
            },
          };
        },
      },
      {
        tool: 'start_anyway',
        async setup() {
          const epic = await create({ kind: 'epic' });
          const failed = await linkedCr(epic.id, { status: 'failed' });
          const next = await linkedCr(epic.id);
          await putAfter(next.id, failed.id);
          return {
            args: { changeRequestId: next.id },
            workItemId: epic.id,
            summary: /overlap warning/,
            ran() {
              expect(h.store.changeRequests.get(next.id)?.startedBy).toBe(`system:${opsId}`);
              return Promise.resolve();
            },
          };
        },
      },
      {
        tool: 'order_after',
        async setup() {
          const epic = await create({ kind: 'epic' });
          const first = await linkedCr(epic.id);
          const next = await linkedCr(epic.id);
          return {
            args: {
              edge: { kind: 'change_request', changeRequestId: next.id, afterId: first.id },
              note: 'Reuse the first',
            },
            workItemId: epic.id,
            async ran() {
              const order = await orderOf(epic.id);
              const row = order.changeRequests.find((c) => c.changeRequestId === next.id);
              expect(row?.comesAfter).toHaveLength(1);
            },
          };
        },
      },
      {
        tool: 'order_after',
        async setup() {
          const earlier = await create({ kind: 'request', title: 'Pick a vendor' });
          const later = await create({ kind: 'epic', title: 'Roll it out' });
          return {
            args: {
              edge: { kind: 'work_item', workItemId: later.id, afterWorkItemId: earlier.id },
            },
            workItemId: later.id,
            async ran() {
              expect((await orderOf(later.id)).comesAfter).toHaveLength(1);
            },
          };
        },
      },
      {
        tool: 'remove_order',
        async setup() {
          const epic = await create({ kind: 'epic' });
          const first = await linkedCr(epic.id);
          const next = await linkedCr(epic.id);
          await putAfter(next.id, first.id);
          return {
            args: { edge: { kind: 'change_request', changeRequestId: next.id, afterId: first.id } },
            workItemId: epic.id,
            async ran() {
              const order = await orderOf(epic.id);
              const row = order.changeRequests.find((c) => c.changeRequestId === next.id);
              expect(row?.comesAfter).toEqual([]);
            },
          };
        },
      },
      {
        tool: 'link_change_request',
        async setup() {
          const created = await create({ kind: 'request', acceptanceCriteria: 'It reopens' });
          const cr = await seedChangeRequest(h);
          return {
            args: { workItemId: created.id, changeRequestId: cr.id, covers: ['DW1'] },
            workItemId: created.id,
            async ran() {
              const links = await getWorkItemStore().linksOf([created.id], EVERYONE);
              expect(links).toMatchObject([
                { changeRequestId: cr.id, covers: [{ text: 'It reopens' }] },
              ]);
              expect((await item(created.id)).status).toBe('in_progress');
            },
          };
        },
      },
      {
        tool: 'unlink_change_request',
        async setup() {
          const created = await create({ kind: 'request' });
          const cr = await linkedCr(created.id);
          return {
            args: { workItemId: created.id, changeRequestId: cr.id },
            workItemId: created.id,
            async ran() {
              expect(await getWorkItemStore().linksOf([created.id], EVERYONE)).toEqual([]);
            },
          };
        },
      },
      {
        tool: 'convert_to_epic',
        async setup() {
          const created = await create({ kind: 'request', why: 'It grew' });
          return {
            args: { workItemId: created.id },
            workItemId: created.id,
            async ran() {
              expect((await item(created.id)).kind).toBe('epic');
            },
          };
        },
      },
      // _plans/intake-reruns-and-ask-about-intake.md, 5.3.
      {
        tool: 'work_item_delete',
        async setup() {
          const created = await create({ kind: 'request' });
          return {
            args: { workItemId: created.id },
            workItemId: created.id,
            summary: /Delete R/,
            async ran() {
              expect(
                await getWorkItemStore().findById(customerId, created.id, EVERYONE),
              ).toBeNull();
            },
          };
        },
      },
      {
        tool: 'work_item_duplicate',
        async setup() {
          const created = await create({
            kind: 'request',
            title: 'Login loops',
            why: 'People cannot sign in',
            acceptanceCriteria: 'It signs in\nIt stays signed in',
          });
          return {
            args: { workItemId: created.id, edits: { title: 'Login loops again' } },
            workItemId: created.id,
            summary: /Make a new work item from .*changing title/,
            async ran() {
              const copies = [...fakeStore().items.values()].filter(
                (row) => row.title === 'Login loops again',
              );
              expect(copies).toHaveLength(1);
              expect(copies[0]).toMatchObject({
                kind: 'request',
                status: 'todo',
                why: 'People cannot sign in',
                acceptanceCriteria: 'It signs in\nIt stays signed in',
                projectIds: [projectId],
              });
              expect(copies[0]?.id).not.toBe(created.id);
              // The original is left as it is.
              expect((await item(created.id)).title).toBe('Login loops');
            },
          };
        },
      },
    ];

    it.each(
      scenarios.map((s, index) => [`${s.tool} #${String(index)}`, s] as const),
    )('%s', async (_label, scenario) => {
      const world = await scenario.setup();
      const { args, workItemId, summary } = world;
      const before = await item(workItemId);
      const linksBefore = await getWorkItemStore().linksOf([workItemId], EVERYONE);
      const orderBefore = await orderOf(workItemId);

      const body = await act(scenario.tool, args);
      expect(body, JSON.stringify(body)).toMatchObject({ status: 'needs_approval' });
      if (summary !== undefined) expect(body['summary']).toMatch(summary);
      const requestId = body['requestId'] as string;
      expect(await h.approvals.byId(requestId)).toMatchObject({
        status: 'pending',
        subject: { kind: 'work_item', id: workItemId },
        requestedBy: `system:${opsId}`,
      });
      // Nothing changed before a person approved.
      expect(await item(workItemId)).toEqual(before);
      expect(await getWorkItemStore().linksOf([workItemId], EVERYONE)).toEqual(linksBefore);
      expect(await orderOf(workItemId)).toEqual(orderBefore);
      expect(actions()).toEqual([]);

      expect(await approve(requestId)).toMatchObject(APPROVED_ONCE);
      await world.ran();
      expect(await approve(requestId)).toMatchObject(NO_OP);
      expect(actions()).toEqual([
        expect.objectContaining({
          tool: scenario.tool,
          agent: expect.objectContaining({
            tool: scenario.tool,
            decision: 'approval',
            requestedBy: `system:${opsId}`,
            approvedBy: 'ada@example.com',
            requestId,
            outcome: 'done',
          }),
        }),
      ]);
    });

    it('covers every gated tool', () => {
      const covered = new Set(scenarios.map((s) => s.tool));
      expect([...covered].toSorted(byName)).toEqual(
        Object.keys(WORK_ACT_TOOL_INPUTS)
          .filter((name) => name !== 'mark_done')
          .toSorted(byName),
      );
    });
  });

  it('a stale approve is refused STALE, and nothing is done', async () => {
    const created = await create({ kind: 'request' });
    const requestId = await gated(
      'set_status',
      { workItemId: created.id, status: 'done' },
      created.id,
    );
    const now = await item(created.id);
    await getWorkItemStore().update(
      customerId,
      created.id,
      workItemInputSchema.parse({ ...now, title: 'Renamed by a person' }),
      now.updatedAt,
    );
    expect(await approve(requestId)).toMatchObject({
      changed: true,
      request: { status: 'failed', result: { code: 'stale' } },
    });
    expect((await item(created.id)).status).toBe('todo');
    expect(actions()).toEqual([]);
  });

  describe('a service’s refusal reaches the request as failed, with the route’s code', () => {
    const refusals: {
      code: string;
      setup(): Promise<{
        tool: WorkActToolInputName;
        args: Record<string, unknown>;
        workItemId: string;
      }>;
    }[] = [
      {
        code: 'ORDER_CYCLE',
        async setup() {
          const epic = await create({ kind: 'epic' });
          const a = await linkedCr(epic.id);
          const b = await linkedCr(epic.id);
          await putAfter(b.id, a.id);
          return {
            tool: 'order_after',
            args: { edge: { kind: 'change_request', changeRequestId: a.id, afterId: b.id } },
            workItemId: epic.id,
          };
        },
      },
      {
        code: 'NO_SUCH_ORDER',
        async setup() {
          const epic = await create({ kind: 'epic' });
          const a = await linkedCr(epic.id);
          const b = await linkedCr(epic.id);
          return {
            tool: 'remove_order',
            args: { edge: { kind: 'change_request', changeRequestId: b.id, afterId: a.id } },
            workItemId: epic.id,
          };
        },
      },
      {
        code: 'NOT_A_DRAFT',
        async setup() {
          const epic = await create({ kind: 'epic' });
          const a = await linkedCr(epic.id);
          const b = await linkedCr(epic.id, { status: 'design' });
          return {
            tool: 'order_after',
            args: { edge: { kind: 'change_request', changeRequestId: b.id, afterId: a.id } },
            workItemId: epic.id,
          };
        },
      },
      {
        code: 'NOT_LINKED',
        async setup() {
          const created = await create({ kind: 'request' });
          const loose = await seedChangeRequest(h);
          return {
            tool: 'unlink_change_request',
            args: { workItemId: created.id, changeRequestId: loose.id },
            workItemId: created.id,
          };
        },
      },
      {
        code: 'ALREADY_STARTED',
        async setup() {
          const epic = await create({ kind: 'epic' });
          const failed = await linkedCr(epic.id, { status: 'failed' });
          const next = await linkedCr(epic.id);
          await putAfter(next.id, failed.id);
          // Claimed by someone else: still a draft, no longer startable.
          const row = h.store.changeRequests.get(next.id);
          if (row === undefined) throw new Error('no CR');
          h.store.changeRequests.set(next.id, { ...row, startedBy: 'auth0|someone' });
          return { tool: 'start_anyway', args: { changeRequestId: next.id }, workItemId: epic.id };
        },
      },
      {
        code: 'OUTSIDE_CUSTOMER',
        async setup() {
          const epic = await create({ kind: 'epic' });
          const next = await linkedCr(epic.id);
          const theirs = await seedChangeRequest(h, { repositoryId: otherCustomersRepository() });
          return {
            tool: 'order_after',
            args: {
              edge: { kind: 'change_request', changeRequestId: next.id, afterId: theirs.id },
            },
            workItemId: epic.id,
          };
        },
      },
      {
        code: 'OUTSIDE_ITS_REPOSITORIES',
        async setup() {
          const created = await create({ kind: 'request' });
          const theirs = await seedChangeRequest(h, { repositoryId: otherCustomersRepository() });
          return {
            tool: 'link_change_request',
            args: { workItemId: created.id, changeRequestId: theirs.id },
            workItemId: created.id,
          };
        },
      },
      {
        code: 'ALREADY_HAS_A_CHANGE_REQUEST',
        async setup() {
          const created = await create({ kind: 'request' });
          await linkedCr(created.id, { status: 'design' });
          const second = await seedChangeRequest(h);
          return {
            tool: 'link_change_request',
            args: { workItemId: created.id, changeRequestId: second.id },
            workItemId: created.id,
          };
        },
      },
      {
        code: 'AFTER_CYCLE',
        async setup() {
          const epic = await create({ kind: 'epic' });
          const cr = await seedChangeRequest(h);
          return {
            tool: 'link_change_request',
            args: { workItemId: epic.id, changeRequestId: cr.id, after: [cr.id] },
            workItemId: epic.id,
          };
        },
      },
    ];

    it.each(refusals.map((r) => [r.code, r] as const))('%s', async (code, refusal) => {
      const { tool, args, workItemId } = await refusal.setup();
      const requestId = await gated(tool, args, workItemId);
      const before = await item(workItemId);
      const decided = await approve(requestId);
      expect(decided, JSON.stringify(decided)).toMatchObject({
        changed: true,
        request: { status: 'failed', result: { code: 'failed', refusal: code } },
      });
      expect(await item(workItemId)).toEqual(before);
      // The mechanism records the refused act: the System asked, the person approved.
      expect(actions()).toEqual([
        expect.objectContaining({
          tool,
          agent: expect.objectContaining({
            decision: 'approval',
            approvedBy: 'ada@example.com',
            requestId,
            outcome: 'refused',
          }),
        }),
      ]);
    });
  });

  // Phase 0 baseline (_plans/work-item-kind-fields.md): per kind, an own field edits; another
  // kind's field is refused VALIDATION_FAILED with "<Noun> has no <field>.", nothing written.
  describe('edit_work_item’s fields per kind', () => {
    const kinds = [
      {
        kind: 'initiative',
        noun: 'Initiative',
        body: { projectIds: [] },
        own: 'successMeasure',
        other: 'why',
      },
      { kind: 'epic', noun: 'Epic', body: {}, own: 'outOfScope', other: 'expected' },
      { kind: 'request', noun: 'Request', body: {}, own: 'why', other: 'cost' },
      {
        kind: 'bug',
        noun: 'Bug',
        body: { expected: 'It logs in' },
        own: 'steps',
        other: 'cost',
      },
      // A Bug's proposed fix (_plans/work-item-kind-fields.md 2.4): its own field now.
      {
        kind: 'bug',
        noun: 'Bug',
        body: { expected: 'It logs in' },
        own: 'proposedFix',
        other: 'why',
      },
      {
        kind: 'tech_debt',
        noun: 'Tech debt item',
        body: { cost: 'Slow builds' },
        own: 'foundIn',
        other: 'outOfScope',
      },
    ];

    it.each(kinds)('$kind: edits $own, refuses $other', async ({
      kind,
      noun,
      body,
      own,
      other,
    }) => {
      const created = await create({ kind, ...body });
      const edited = await gated(
        'edit_work_item',
        { workItemId: created.id, [own]: 'Edited' },
        created.id,
      );
      expect(await approve(edited)).toMatchObject(APPROVED_ONCE);
      expect(await item(created.id)).toMatchObject({ [own]: 'Edited' });

      const before = await item(created.id);
      const refused = await gated(
        'edit_work_item',
        { workItemId: created.id, [other]: 'Elsewhere' },
        created.id,
      );
      const decided = await approve(refused);
      expect(decided, JSON.stringify(decided)).toMatchObject(failedWith('VALIDATION_FAILED'));
      expect(JSON.stringify(decided)).toContain(`${noun} has no ${other}.`);
      expect(await item(created.id)).toEqual(before);
    });
  });

  // A new case (_plans/plans-in-rogo-work-units.md, 1.6): the proposed approach.
  describe('edit_work_item and the proposed approach', () => {
    it('writes a Request’s guidance, keeps it through an edit of another field, refuses it on an Epic', async () => {
      const request = await create({ kind: 'request' });
      const written = await gated(
        'edit_work_item',
        { workItemId: request.id, guidance: '1. Add the column\n2. Read it' },
        request.id,
      );
      expect(await approve(written)).toMatchObject(APPROVED_ONCE);
      expect(await item(request.id)).toMatchObject({ guidance: '1. Add the column\n2. Read it' });

      const renamed = await gated(
        'edit_work_item',
        { workItemId: request.id, title: 'Renamed' },
        request.id,
      );
      expect(await approve(renamed)).toMatchObject(APPROVED_ONCE);
      expect(await item(request.id)).toMatchObject({
        title: 'Renamed',
        guidance: '1. Add the column\n2. Read it',
      });

      const epic = await create({ kind: 'epic' });
      const before = await item(epic.id);
      const refused = await gated(
        'edit_work_item',
        { workItemId: epic.id, guidance: '1. Do it' },
        epic.id,
      );
      const decided = await approve(refused);
      expect(decided, JSON.stringify(decided)).toMatchObject(failedWith('VALIDATION_FAILED'));
      expect(JSON.stringify(decided)).toContain('Epic has no guidance.');
      expect(await item(epic.id)).toEqual(before);
    });
  });

  describe('edit_work_item and the projects', () => {
    it('files a Request under another project, and refuses a second project on it', async () => {
      const created = await create({ kind: 'request' });
      const sibling = siblingProject();
      const moved = await gated(
        'edit_work_item',
        { workItemId: created.id, projectIds: [sibling] },
        created.id,
      );
      expect(await approve(moved)).toMatchObject(APPROVED_ONCE);
      expect(await item(created.id)).toMatchObject({ projectIds: [sibling] });

      const before = await item(created.id);
      const refused = await gated(
        'edit_work_item',
        { workItemId: created.id, projectIds: [sibling, projectId] },
        created.id,
      );
      const decided = await approve(refused);
      expect(decided, JSON.stringify(decided)).toMatchObject(failedWith('VALIDATION_FAILED'));
      expect(await item(created.id)).toEqual(before);
    });

    it('refuses a project of another customer', async () => {
      const created = await create({ kind: 'request' });
      const theirs = h.store.repositories.get(otherCustomersRepository())?.projectId;
      const before = await item(created.id);
      const refused = await gated(
        'edit_work_item',
        { workItemId: created.id, projectIds: [theirs] },
        created.id,
      );
      const decided = await approve(refused);
      expect(decided, JSON.stringify(decided)).toMatchObject(failedWith('VALIDATION_FAILED'));
      expect(await item(created.id)).toEqual(before);
    });
  });

  describe('start_anyway is for a draft whose readiness is ended', () => {
    it('refuses a ready draft NOT_ENDED, naming start_ready_draft, and files nothing', async () => {
      const epic = await create({ kind: 'epic' });
      const draft = await linkedCr(epic.id);
      const result = await call('start_anyway', { changeRequestId: draft.id });
      expect(result.isError, JSON.stringify(json(result))).toBe(true);
      expect(codeOf(result)).toBe('NOT_ENDED');
      expect(JSON.stringify(json(result))).toMatch(/start_ready_draft/);
      expect(await h.approvals.list({ limit: 10 })).toEqual([]);
      expect(h.store.changeRequests.get(draft.id)?.startedBy).toBeNull();
    });

    it('refuses a draft that waits on an open predecessor NOT_ENDED', async () => {
      const epic = await create({ kind: 'epic' });
      const first = await linkedCr(epic.id, { status: 'design' });
      const next = await linkedCr(epic.id);
      await putAfter(next.id, first.id);
      const result = await call('start_anyway', { changeRequestId: next.id });
      expect(codeOf(result)).toBe('NOT_ENDED');
      expect(await h.approvals.list({ limit: 10 })).toEqual([]);
    });

    it('is STALE at approve when the predecessor came back, and nothing starts', async () => {
      const epic = await create({ kind: 'epic' });
      const failed = await linkedCr(epic.id, { status: 'failed' });
      const next = await linkedCr(epic.id);
      await putAfter(next.id, failed.id);
      const requestId = await gated('start_anyway', { changeRequestId: next.id }, epic.id);
      await setCrFixtureStatus(h.store, failed.id, 'completed');
      expect(await approve(requestId)).toMatchObject({
        changed: true,
        request: { status: 'failed', result: { code: 'stale' } },
      });
      expect(h.store.changeRequests.get(next.id)?.startedBy).toBeNull();
      expect(actions()).toEqual([]);
    });
  });

  describe('a refusal while gathering again at approve is failed, with its code', () => {
    it('NOT_LINKED: the later change request was unlinked from its work item', async () => {
      const { epic, next, requestId } = await filedOrder();
      await getWorkItemStore().unlink(epic.id, next.id);
      expect(await approve(requestId)).toMatchObject(failedWith('NOT_LINKED'));
      expect(fakeStore().changeRequestOrderRows).toEqual([]);
      expect(actions()).toEqual([]);
    });

    it('OUTSIDE_CUSTOMER: its work item moved to another customer', async () => {
      const { epic, requestId } = await filedOrder();
      const row = fakeStore().items.get(epic.id);
      if (row === undefined) throw new Error('no work item');
      fakeStore().items.set(epic.id, { ...row, customerId: randomUUID() });
      expect(await approve(requestId)).toMatchObject(failedWith('OUTSIDE_CUSTOMER'));
      expect(fakeStore().changeRequestOrderRows).toEqual([]);
      expect(actions()).toEqual([]);
    });

    it('NOT_FOUND: the work item was deleted', async () => {
      const created = await create({ kind: 'request' });
      const requestId = await gated(
        'set_status',
        { workItemId: created.id, status: 'done' },
        created.id,
      );
      await getWorkItemStore().delete(customerId, created.id, EVERYONE);
      expect(await approve(requestId)).toMatchObject(failedWith('NOT_FOUND'));
      expect(fakeStore().items.has(created.id)).toBe(false);
      expect(actions()).toEqual([]);
    });
  });
});
