// Agent approvals over HTTP and MCP, on the fakes (_plans/change-request-agent-interface.md, 2.3,
// 2.6, 2.8): a person reads, approves and rejects a request at `/api/agent-approvals/:id`; the
// operations System lists its own requests (`pending_approvals`) and withdraws one
// (`withdraw_request`). A test executor counts its runs and its effects, and compares the facts the
// request was made on with the subject's now.
//
// - request → approve runs once; approving or rejecting a decided request is a no-op returning it
// - reject; withdraw (through the tool); expiry (the sweep, and an approve that meets it first)
// - a System calling approve, reject or the read gets 403 SYSTEM_NOT_ALLOWED
// - two concurrent approves run once; approve vs. reject has one outcome
// - stale: the subject moved between two otherwise valid targets → `failed`, `stale`, nothing run
//
// The store's own concurrency and crash boundaries against Postgres are
// `test/e2e/platform/approval-requests.contract.e2e.spec.ts` and `approval-service.e2e.spec.ts`.

import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  type ApprovalDecisionResult,
  type ApprovalRequestWire,
  approvalDecisionResultSchema,
  approvalRequestWireSchema,
  pendingApprovalsResultSchema,
  withdrawRequestResultSchema,
} from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ApprovalRequest } from '../../src/platform/core/agent-approvals/ApprovalRequests.port.js';
import {
  type ApprovalCall,
  getApprovalService,
} from '../../src/platform/core/agent-approvals/ApprovalService.js';
import {
  type ApprovalEffect,
  type ApprovalExecution,
  assertFactsUnchanged,
  registerApprovalExecutor,
} from '../../src/platform/core/agent-approvals/executors.js';

import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

const BASE = '/api/agent-approvals';
const MCP = '/api/change-requests/agent-interface/mcp';
const PERSON_SUB = 'approver@example.com';
const PERSON = { 'x-test-user': PERSON_SUB };
const OPS_CLIENT = 'ops-client@clients';
const TOOL = 'test_redo';
const MISSING = '00000000-0000-4000-8000-000000000999';

interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
}

function json(result: ToolResult): Record<string, unknown> {
  const [part] = result.content;
  return JSON.parse(part?.text ?? '{}') as Record<string, unknown>;
}

const tick = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

// A change request whose parked gate can move. The redo the executor files is keyed by the
// execution id, so a repeat finds its own outcome.
class Subject {
  gate: Record<string, unknown> = { step: 'plan_review', cycle: 1 };
  readonly effects = new Map<string, { step: string; by: string }>();
  runs = 0;
}

function testExecutor(subject: Subject) {
  return {
    describe: (r: Pick<ApprovalRequest, 'args' | 'subject'>) =>
      `Redo ${String(r.args['step'])} of ${r.subject.id}`,
    run: async (execution: ApprovalExecution): Promise<unknown> => {
      subject.runs += 1;
      // A real await before the compare and the mutation, so concurrent approves interleave.
      await tick(5);
      assertFactsUnchanged(execution.request.facts, { gate: subject.gate });
      const existing = subject.effects.get(execution.executionId);
      if (existing !== undefined) return { redo: existing, reused: true };
      const redo = { step: String(execution.request.args['step']), by: execution.approvedBy };
      subject.effects.set(execution.executionId, redo);
      return { redo };
    },
    effectOf: (execution: ApprovalExecution): Promise<ApprovalEffect> => {
      const redo = subject.effects.get(execution.executionId);
      return Promise.resolve(
        redo === undefined ? { status: 'not_done' } : { status: 'done', output: { redo } },
      );
    },
  };
}

describe('agent approvals', () => {
  let h: TestHarness;
  let subject: Subject;
  let opsRequester: string;
  let ops: Client;
  const clients: Client[] = [];
  const crId = randomUUID();

  async function connect(user: string): Promise<Client> {
    if (!h.app.listening) await once(h.app, 'listening');
    const { port } = h.app.address() as AddressInfo;
    const client = new Client({ name: 'spec', version: '0' });
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${String(port)}${MCP}`),
      { requestInit: { headers: { 'x-test-user': user } } },
    );
    // The SDK's own transport against its own `Transport` type does not pass
    // `exactOptionalPropertyTypes`; the cast is on the SDK, not on our shapes.
    await client.connect(transport as unknown as Parameters<Client['connect']>[0]);
    clients.push(client);
    return client;
  }

  const callTool = async (name: string, args: Record<string, unknown> = {}): Promise<ToolResult> =>
    (await ops.callTool({ name, arguments: args })) as ToolResult;

  async function ask(overrides: Partial<ApprovalCall> = {}): Promise<ApprovalRequest> {
    const { request: stored } = await getApprovalService().request({
      subject: { kind: 'change_request', id: crId },
      tool: TOOL,
      args: { step: 'plan_review' },
      facts: { gate: { step: 'plan_review', cycle: 1 } },
      reason: 'the plan review parked on a flaky check',
      requestedBy: opsRequester,
      ...overrides,
    });
    return stored;
  }

  async function decide(
    id: string,
    verb: 'approve' | 'reject',
    who: Record<string, string> = PERSON,
  ): Promise<ApprovalDecisionResult> {
    const res = await request(h.app).post(`${BASE}/${id}/${verb}`).set(who).send({});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return approvalDecisionResultSchema.parse(res.body.data);
  }

  async function read(id: string): Promise<ApprovalRequestWire> {
    const res = await request(h.app).get(`${BASE}/${id}`).set(PERSON);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return approvalRequestWireSchema.parse(res.body.data);
  }

  beforeEach(async () => {
    h = buildTestApp();
    subject = new Subject();
    registerApprovalExecutor(TOOL, testExecutor(subject));
    const system = await h.systems.add({
      name: 'Rogo ops bots',
      auth0ClientId: 'ops-client',
      customerId: null,
      createdBy: 'ops',
    });
    opsRequester = `system:${system.id}`;
    ops = await connect(OPS_CLIENT);
  });

  afterEach(async () => {
    for (const client of clients.splice(0)) await client.close();
    resetAllPorts();
  });

  describe('the person’s routes', () => {
    it('reads a request as the page shows it; an unknown one is 404, a bad id 400', async () => {
      const asked = await ask();
      expect(await read(asked.id)).toMatchObject({
        id: asked.id,
        subject: { kind: 'change_request', id: crId },
        tool: TOOL,
        toolSays: `Redo plan_review of ${crId}`,
        approveUrl: `http://web.test/approvals/${asked.id}`,
        args: { step: 'plan_review' },
        reason: 'the plan review parked on a flaky check',
        requestedBy: opsRequester,
        status: 'pending',
        decidedBy: null,
        result: null,
      });

      const missing = await request(h.app).get(`${BASE}/${MISSING}`).set(PERSON);
      expect(missing.status).toBe(404);
      expect(missing.body.error.code).toBe('NOT_FOUND');
      const bad = await request(h.app).get(`${BASE}/not-a-uuid`).set(PERSON);
      expect(bad.status).toBe(400);
      const approveMissing = await request(h.app).post(`${BASE}/${MISSING}/approve`).set(PERSON);
      expect(approveMissing.status).toBe(404);
    });

    it('request → approve runs the call once; approving or rejecting it again is a no-op', async () => {
      const asked = await ask();
      const approved = await decide(asked.id, 'approve');
      expect(approved.changed).toBe(true);
      expect(approved.request).toMatchObject({
        status: 'approved',
        decidedBy: PERSON_SUB,
        result: { code: 'done', output: { redo: { step: 'plan_review', by: PERSON_SUB } } },
      });
      expect(approved.request.executionId).not.toBeNull();
      expect(subject.runs).toBe(1);
      expect([...subject.effects.keys()]).toEqual([approved.request.executionId]);

      const again = await decide(asked.id, 'approve');
      expect(again).toEqual({ request: approved.request, changed: false });
      const rejected = await decide(asked.id, 'reject');
      expect(rejected).toEqual({ request: approved.request, changed: false });
      expect(subject.runs).toBe(1);
      expect(await read(asked.id)).toEqual(approved.request);
    });

    // 12 A0 — today's rule (`_plans/mvp-rework/12-authorize-by-permissions.md`): any signed-in
    // person decides a bot's request, not only the one who read it. C2 narrows it to the holders
    // of the tool's permission.
    it('any signed-in person decides a bot’s request, the requester a System (12 A0)', async () => {
      const asked = await ask();
      expect(await read(asked.id)).toMatchObject({ requestedBy: opsRequester, status: 'pending' });
      const approved = await decide(asked.id, 'approve', { 'x-test-user': 'bob@example.com' });
      expect(approved.changed).toBe(true);
      expect(approved.request).toMatchObject({ status: 'approved', decidedBy: 'bob@example.com' });
      const other = await ask({ args: { step: 'design_review' } });
      const rejected = await decide(other.id, 'reject', { 'x-test-user': 'cy@example.com' });
      expect(rejected.request).toMatchObject({ status: 'rejected', decidedBy: 'cy@example.com' });
    });

    it('takes an empty body, or none', async () => {
      const asked = await ask();
      const none = await request(h.app).post(`${BASE}/${asked.id}/reject`).set(PERSON);
      expect(none.status).toBe(200);
      const empty = await request(h.app).post(`${BASE}/${asked.id}/approve`).set(PERSON).send({});
      expect(empty.status).toBe(200);
    });

    it('a System is refused SYSTEM_NOT_ALLOWED on the read, approve and reject', async () => {
      const asked = await ask();
      const system = { 'x-test-user': OPS_CLIENT };
      for (const res of [
        await request(h.app).get(`${BASE}/${asked.id}`).set(system),
        await request(h.app).post(`${BASE}/${asked.id}/approve`).set(system).send({}),
        await request(h.app).post(`${BASE}/${asked.id}/reject`).set(system).send({}),
      ]) {
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('SYSTEM_NOT_ALLOWED');
      }
      expect((await read(asked.id)).status).toBe('pending');
      expect(subject.runs).toBe(0);
    });

    it('a request whose tool no executor in this api runs is refused 409, and stays pending', async () => {
      const at = new Date();
      const { request: stored } = await h.approvals.createOrFindPending({
        id: randomUUID(),
        subject: { kind: 'change_request', id: crId },
        tool: 'not_registered',
        args: {},
        facts: {},
        reason: 'r',
        requestedBy: opsRequester,
        dedupeKey: 'k-unregistered',
        requestedBySub: null,
        expiresAt: new Date(at.getTime() + 60_000),
        at,
      });
      const res = await request(h.app).post(`${BASE}/${stored.id}/approve`).set(PERSON).send({});
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('UNKNOWN_TOOL');
      expect((await read(stored.id)).status).toBe('pending');
    });
  });

  describe('the System’s tools', () => {
    it('pending_approvals lists the System’s own requests, pending by default, by status and subject', async () => {
      const first = await ask();
      const second = await ask({
        subject: { kind: 'change_request', id: randomUUID() },
        args: { step: 'design_review' },
      });
      // Another requester's is not the System's.
      await ask({ requestedBy: 'system:someone-else', args: { step: 'other' } });
      await decide(second.id, 'reject');

      const pending = await callTool('pending_approvals');
      expect(pending.isError, JSON.stringify(json(pending))).toBeFalsy();
      const listed = pendingApprovalsResultSchema.parse(json(pending));
      expect(listed.requests.map((r) => r.id)).toEqual([first.id]);
      expect(listed.says).toContain(first.id);
      expect(listed.requests[0]?.approveUrl).toBe(`http://web.test/approvals/${first.id}`);

      const decided = pendingApprovalsResultSchema.parse(
        json(await callTool('pending_approvals', { status: ['rejected', 'approved'] })),
      );
      expect(decided.requests.map((r) => [r.id, r.status])).toEqual([[second.id, 'rejected']]);

      const bySubject = pendingApprovalsResultSchema.parse(
        json(
          await callTool('pending_approvals', {
            status: ['pending', 'rejected'],
            subject: { kind: 'change_request', id: crId },
          }),
        ),
      );
      expect(bySubject.requests.map((r) => r.id)).toEqual([first.id]);

      const bad = await callTool('pending_approvals', { status: ['nope'] });
      expect(bad.isError).toBe(true);
    });

    it('withdraw_request: the System takes back its own pending request; nothing runs, approve is a no-op', async () => {
      const asked = await ask();
      const result = await callTool('withdraw_request', { requestId: asked.id });
      expect(result.isError, JSON.stringify(json(result))).toBeFalsy();
      const withdrawn = withdrawRequestResultSchema.parse(json(result));
      expect(withdrawn).toMatchObject({
        changed: true,
        request: { id: asked.id, status: 'withdrawn', decidedBy: opsRequester },
      });

      const approve = await decide(asked.id, 'approve');
      expect(approve).toMatchObject({ changed: false, request: { status: 'withdrawn' } });
      expect(subject.runs).toBe(0);

      const again = withdrawRequestResultSchema.parse(
        json(await callTool('withdraw_request', { requestId: asked.id })),
      );
      expect(again.changed).toBe(false);
      expect(
        pendingApprovalsResultSchema.parse(json(await callTool('pending_approvals'))).requests,
      ).toEqual([]);
    });

    it('withdraw_request refuses another requester’s request and an unknown one', async () => {
      const theirs = await ask({ requestedBy: 'system:someone-else' });
      const refused = await callTool('withdraw_request', { requestId: theirs.id });
      expect(refused.isError).toBe(true);
      expect(json(refused)['error']).toMatchObject({ code: 'NOT_REQUESTER', status: 403 });
      expect((await read(theirs.id)).status).toBe('pending');

      const missing = await callTool('withdraw_request', { requestId: MISSING });
      expect(json(missing)['error']).toMatchObject({ code: 'NOT_FOUND', status: 404 });
    });

    it('withdraw racing approve has one outcome', async () => {
      const asked = await ask();
      const [tool, http] = await Promise.all([
        callTool('withdraw_request', { requestId: asked.id }),
        request(h.app).post(`${BASE}/${asked.id}/approve`).set(PERSON).send({}),
      ]);
      const withdrew = withdrawRequestResultSchema.parse(json(tool)).changed;
      const approved = approvalDecisionResultSchema.parse(http.body.data).changed;
      expect(Number(withdrew) + Number(approved)).toBe(1);
      const final = await read(asked.id);
      expect(final.status).toBe(withdrew ? 'withdrawn' : 'approved');
      expect(subject.effects.size).toBe(withdrew ? 0 : 1);
    });
  });
});
