// `unblock_cr` and `next_to_run` as tools and routes (_plans/dispatcher-keeps-work-moving.md,
// Phase 4): against in-memory fakes of their ports (`IUnblock`, `INextToRun`), so what is checked is
// the interface, never the services' own tables.
//
//   - a read over MCP answers at once (`status: 'read'`) with the action and why, and sends nothing;
//   - an act over MCP is refused without a person's approval: `needs_approval` with the link, the
//     service asked to read only; approved, it acts once with the approving person, and a read that
//     moved since makes it STALE; a service refusal fails the request;
//   - the routes read and act as the person who sends them (their click is the approval);
//   - `GET /:id/pause` says the Dispatcher's pause in 5.3's words, and a person's as a person's.

import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  crPauseSchema,
  nextToRunResultSchema,
  readOrActResultSchema,
  unblockResultSchema,
} from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  type IUnblock,
  registerUnblock,
  resetUnblock,
  type UnblockAction,
  type UnblockInput,
  type UnblockOutcome,
  type UnblockResult,
} from '../../src/change-requests/core/ports/Unblock.port.js';
import {
  type INextToRun,
  type NextCandidate,
  type NextToRunOptions,
  type NextToRunResult,
  registerNextToRun,
  resetNextToRun,
} from '../../src/dispatch/core/ports/NextToRun.port.js';
import { getApprovalService } from '../../src/platform/core/agent-approvals/ApprovalService.js';
import {
  registerDispatcherPauses,
  resetDispatcherPauses,
} from '../../src/shared/core/ports/DispatcherPauses.port.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const PATH = '/api/change-requests/agent-interface/mcp';
const APPROVER = 'person@example.com';
const PERSON = { 'x-test-user': 'auth0|ada' };
const REASON = 'The operator asked me to get it moving.';
const { customerId } = TEST_IDS;

interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
}

// ── the fakes ───────────────────────────────────────────────────────────────

class FakeUnblock implements IUnblock {
  readonly calls: UnblockInput[] = [];
  action: UnblockAction = 'retry_step';
  why = 'the step failed on a transient provider error; retried within its allowance';
  actOutcome: UnblockOutcome = 'acted';

  unblock(input: UnblockInput): Promise<UnblockResult> {
    this.calls.push(input);
    const outcome: UnblockOutcome = input.mode === 'read' ? 'read' : this.actOutcome;
    return Promise.resolve({
      changeRequestId: input.changeRequestId,
      mode: input.mode,
      at: '2026-11-05T10:00:00.000Z',
      mine: true,
      classification: {
        class: 'transient',
        source: 'failure',
        cause: 'step_failed',
        fingerprint: 'fp-1',
        stepKey: 'cr:cr:3',
        spell: 'park-1',
        model: null,
      },
      row: 'transient',
      action: this.action,
      why: this.why,
      needsApproval: false,
      alone: true,
      switchedOn: false,
      waitUntil: null,
      budget: { allowance: 2, used: 1, actsThisSpell: 1, maxActsPerSpell: 3 },
      outcome,
      outcomeDetail: outcome === 'refused' ? 'a person paused it since' : null,
      evidence: { message: 'ECONNRESET' },
      history: [
        {
          at: '2026-11-05T09:00:00.000Z',
          by: 'system:dispatcher',
          mode: 'act',
          action: 'retry_step',
          outcome: 'done',
          reason: 'transient',
          stepKey: 'cr:cr:3',
          fingerprint: 'fp-1',
          next: 'same',
          detail: {},
        },
      ],
      entryId: 'entry-1',
    });
  }

  noteMoved(): Promise<void> {
    return Promise.resolve();
  }

  acts(): UnblockInput[] {
    return this.calls.filter((c) => c.mode === 'act');
  }
}

class FakeNextToRun implements INextToRun {
  readonly calls: { customerId: string; options: NextToRunOptions }[] = [];
  chosen: string | null = null;
  action: NextCandidate['action'] = { kind: 'resume' };

  run(id: string, options: NextToRunOptions): Promise<NextToRunResult> {
    this.calls.push({ customerId: id, options });
    const candidates: NextCandidate[] =
      this.chosen === null
        ? []
        : [
            {
              changeRequestId: this.chosen,
              display: 'CR-17',
              state: 'paused',
              blockers: [{ kind: 'only_paused', changeRequestId: this.chosen }],
              action: this.action,
              approvalNeeded: false,
              why: 'the Dispatcher paused it and nothing holds it now',
              history: [],
            },
          ];
    const acting = options.mode === 'act' && this.chosen !== null;
    return Promise.resolve({
      customerId: id,
      mode: options.mode,
      candidates,
      chosen: this.chosen,
      awaitingApproval: null,
      summary:
        this.chosen === null ? 'nothing is held' : 'CR-17: the Dispatcher paused it, resume it',
      acted: acting
        ? {
            changeRequestId: this.chosen ?? '',
            action: this.action.kind,
            outcome: 'done',
            reason: null,
          }
        : null,
      heldBy: null,
    });
  }

  customerOf(): Promise<string> {
    return Promise.resolve(customerId);
  }

  acts() {
    return this.calls.filter((c) => c.options.mode === 'act');
  }
}

// ── the harness ─────────────────────────────────────────────────────────────

let h: TestHarness;
let ops: Client;
let opsId: string;
let unblock: FakeUnblock;
let next: FakeNextToRun;
const clients: Client[] = [];

async function connect(user: string): Promise<Client> {
  if (!h.app.listening) await once(h.app, 'listening');
  const { port } = h.app.address() as AddressInfo;
  const client = new Client({ name: 'spec', version: '0' });
  const transport = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${String(port)}${PATH}`),
    { requestInit: { headers: { 'x-test-user': user } } },
  );
  await client.connect(transport as unknown as Parameters<Client['connect']>[0]);
  clients.push(client);
  return client;
}

async function call(name: string, args: Record<string, unknown>) {
  const result = (await ops.callTool({
    name,
    arguments: { reason: REASON, ...args },
  })) as ToolResult;
  const [part] = result.content;
  return {
    isError: result.isError === true,
    text: part?.text ?? '',
    body: (() => {
      try {
        return JSON.parse(part?.text ?? '{}') as Record<string, unknown>;
      } catch {
        return {};
      }
    })(),
  };
}

beforeEach(async () => {
  h = buildTestApp();
  unblock = new FakeUnblock();
  next = new FakeNextToRun();
  registerUnblock(unblock);
  registerNextToRun(next);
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
  resetUnblock();
  resetNextToRun();
  resetDispatcherPauses();
  resetAllPorts();
});

// ── unblock_cr ──────────────────────────────────────────────────────────────

describe('unblock_cr over MCP', () => {
  it('a read answers at once with the action and why, and sends nothing', async () => {
    const { id } = await seedChangeRequest(h, { status: 'blocked' });
    const { isError, body } = await call('unblock_cr', { changeRequestId: id, mode: 'read' });
    expect(isError, JSON.stringify(body)).toBe(false);
    const parsed = readOrActResultSchema.parse(body);
    expect(parsed.status).toBe('read');
    const result = unblockResultSchema.parse((body as { result: unknown }).result);
    expect(result).toMatchObject({ action: 'retry_step', why: unblock.why, mode: 'read' });
    expect(result.history).toHaveLength(1);
    expect(body['policy']).toContain('changes nothing');
    expect(unblock.calls).toEqual([{ changeRequestId: id, mode: 'read', by: `system:${opsId}` }]);
  });

  it('the read is the default mode', async () => {
    const { id } = await seedChangeRequest(h, { status: 'blocked' });
    const { body } = await call('unblock_cr', { changeRequestId: id });
    expect(body['status']).toBe('read');
    expect(unblock.acts()).toEqual([]);
  });

  it('an act is refused without approval; approved, it acts once as the approving person', async () => {
    const { id } = await seedChangeRequest(h, { status: 'blocked' });
    const { isError, body } = await call('unblock_cr', { changeRequestId: id, mode: 'act' });
    expect(isError, JSON.stringify(body)).toBe(false);
    expect(body).toMatchObject({
      status: 'needs_approval',
      approveUrl: expect.stringContaining('/approvals/'),
      policy: expect.stringContaining("always needs a person's approval"),
    });
    // Asked to read only: nothing was sent.
    expect(unblock.acts()).toEqual([]);
    const requestId = body['requestId'] as string;
    expect(await h.approvals.byId(requestId)).toMatchObject({
      status: 'pending',
      tool: 'unblock_cr',
      subject: { kind: 'change_request', id },
      requestedBy: `system:${opsId}`,
    });

    const decided = await getApprovalService().approve(requestId, APPROVER, EVERYONE);
    expect(decided.request, JSON.stringify(decided.request.result)).toMatchObject({
      status: 'approved',
      result: { code: 'done' },
    });
    expect(unblock.acts()).toEqual([
      { changeRequestId: id, mode: 'act', by: `system:${opsId}`, approvedBy: APPROVER },
    ]);
  });

  it('approved after the block moved, it is STALE and nothing is sent', async () => {
    const { id } = await seedChangeRequest(h, { status: 'blocked' });
    const { body } = await call('unblock_cr', { changeRequestId: id, mode: 'act' });
    unblock.action = 'reconcile';
    const decided = await getApprovalService().approve(
      body['requestId'] as string,
      APPROVER,
      EVERYONE,
    );
    expect(decided.request).toMatchObject({ status: 'failed', result: { code: 'stale' } });
    expect(unblock.acts()).toEqual([]);
  });

  it('a refusal by the service fails the approved request, its reason kept', async () => {
    const { id } = await seedChangeRequest(h, { status: 'blocked' });
    unblock.actOutcome = 'refused';
    const { body } = await call('unblock_cr', { changeRequestId: id, mode: 'act' });
    const decided = await getApprovalService().approve(
      body['requestId'] as string,
      APPROVER,
      EVERYONE,
    );
    expect(decided.request).toMatchObject({ status: 'failed', result: { code: 'failed' } });
    expect(JSON.stringify(decided.request.result)).toContain('a person paused it since');
  });

  it('a change request that does not exist is a 404, nothing asked', async () => {
    const { isError, text } = await call('unblock_cr', {
      changeRequestId: '00000000-0000-4000-8000-00000000dead',
    });
    expect(isError).toBe(true);
    expect(text).toContain('NOT_FOUND');
    expect(unblock.calls).toEqual([]);
  });
});

// ── next_to_run ─────────────────────────────────────────────────────────────

describe('next_to_run over MCP', () => {
  it('a read answers at once with the chosen one, its action and why', async () => {
    const { id } = await seedChangeRequest(h, { status: 'paused' });
    next.chosen = id;
    const { isError, body } = await call('next_to_run', { customerId, mode: 'read' });
    expect(isError, JSON.stringify(body)).toBe(false);
    expect(body['status']).toBe('read');
    const result = nextToRunResultSchema.parse((body as { result: unknown }).result);
    expect(result.chosen).toBe(id);
    expect(result.candidates[0]).toMatchObject({
      action: { kind: 'resume' },
      why: 'the Dispatcher paused it and nothing holds it now',
    });
    expect(next.acts()).toEqual([]);
  });

  it('an act is refused without approval; approved, the service acts with the approval on its audit', async () => {
    const { id } = await seedChangeRequest(h, { status: 'paused' });
    next.chosen = id;
    const { body } = await call('next_to_run', { customerId, mode: 'act' });
    expect(body).toMatchObject({ status: 'needs_approval' });
    expect(next.acts()).toEqual([]);
    const requestId = body['requestId'] as string;
    expect(await h.approvals.byId(requestId)).toMatchObject({
      tool: 'next_to_run',
      subject: { kind: 'change_request', id },
    });
    const decided = await getApprovalService().approve(requestId, APPROVER, EVERYONE);
    expect(decided.request, JSON.stringify(decided.request.result)).toMatchObject({
      status: 'approved',
      result: { code: 'done' },
    });
    const acts = next.acts();
    expect(acts).toHaveLength(1);
    expect(acts[0]?.options).toMatchObject({
      mode: 'act',
      by: `system:${opsId}`,
      audit: { tool: 'next_to_run', decision: 'approval', approvedBy: APPROVER, requestId },
    });
  });

  it('an act with nothing that can move now is refused at the call', async () => {
    const { isError, text } = await call('next_to_run', { customerId, mode: 'act' });
    expect(isError).toBe(true);
    expect(text).toContain('NOTHING_TO_RUN');
    expect(next.acts()).toEqual([]);
  });
});

// ── the routes ──────────────────────────────────────────────────────────────

describe('the routes', () => {
  it('POST /api/change-requests/:id/unblock reads, and acts as the person who sent it', async () => {
    const { id } = await seedChangeRequest(h, { status: 'blocked' });
    const read = await request(h.app)
      .post(`/api/change-requests/${id}/unblock`)
      .set(PERSON)
      .send({ mode: 'read' });
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(unblockResultSchema.parse(read.body.data)).toMatchObject({ action: 'retry_step' });
    const act = await request(h.app)
      .post(`/api/change-requests/${id}/unblock`)
      .set(PERSON)
      .send({ mode: 'act' });
    expect(act.status).toBe(200);
    expect(act.body.data.outcome).toBe('acted');
    expect(unblock.acts()).toEqual([
      { changeRequestId: id, mode: 'act', by: 'auth0|ada', approvedBy: 'auth0|ada' },
    ]);
  });

  it('POST /api/change-requests/:id/unblock: 404 for none, 400 for a bad mode', async () => {
    const none = await request(h.app)
      .post('/api/change-requests/00000000-0000-4000-8000-00000000dead/unblock')
      .send({ mode: 'read' });
    expect(none.status).toBe(404);
    const { id } = await seedChangeRequest(h, { status: 'blocked' });
    const bad = await request(h.app)
      .post(`/api/change-requests/${id}/unblock`)
      .send({ mode: 'now' });
    expect(bad.status).toBe(400);
  });

  it('POST /api/dispatch/next-to-run reads and acts', async () => {
    const { id } = await seedChangeRequest(h, { status: 'paused' });
    next.chosen = id;
    const read = await request(h.app)
      .post('/api/dispatch/next-to-run')
      .set(PERSON)
      .send({ customerId, mode: 'read' });
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(nextToRunResultSchema.parse(read.body.data).chosen).toBe(id);
    const act = await request(h.app)
      .post('/api/dispatch/next-to-run')
      .set(PERSON)
      .send({ customerId, mode: 'act' });
    expect(act.status).toBe(200);
    expect(act.body.data.acted).toMatchObject({ changeRequestId: id, outcome: 'done' });
    expect(next.acts().map((c) => c.options.by)).toEqual(['auth0|ada']);
  });

  it('GET /api/change-requests/:id/pause: the Dispatcher’s pause in its words, a person’s as a person’s', async () => {
    const waitedFor = await seedChangeRequest(h, { status: 'design' });
    const byDispatcher = await seedChangeRequest(h, { status: 'paused' });
    const byPerson = await seedChangeRequest(h, { status: 'paused' });
    const running = await seedChangeRequest(h, { status: 'design' });
    registerDispatcherPauses({
      liveOf: (ids) =>
        Promise.resolve(
          new Map(
            ids
              .filter((i) => i === byDispatcher.id)
              .map((i) => [
                i,
                {
                  changeRequestId: i,
                  waitsFor: [waitedFor.id],
                  pausedAt: new Date('2026-11-05T01:45:57Z'),
                },
              ]),
          ),
        ),
    });
    const read = async (id: string) => {
      const res = await request(h.app).get(`/api/change-requests/${id}/pause`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return crPauseSchema.parse(res.body.data);
    };
    expect(await read(byDispatcher.id)).toEqual({
      by: 'dispatcher',
      says: `Paused by the Dispatcher: it overlaps CR-${String(waitedFor.number)}, which runs first.`,
      reason: `it overlaps CR-${String(waitedFor.number)}, which runs first`,
      clears: expect.stringContaining('allow_together'),
      since: '2026-11-05T01:45:57.000Z',
    });
    expect(await read(byPerson.id)).toEqual({ by: 'person', says: 'Paused by a person.' });
    expect(await read(running.id)).toEqual({ by: null });
  });
});
