// The agent interface's dispatch and intake gated tools over MCP, against the fakes
// (_plans/change-request-agent-interface.md, 4.7, 4.8, 4.10): every one answers `needs_approval`
// with a stored request and changes nothing; approved (by a person), it runs once, as the
// requesting System, with its one audit line; a second approve is a no-op; and a subject that moved
// since the request was made fails it (STALE, or the call's own 404 when the thing it named is
// gone) with nothing done. The two intake reads (`intake_read`, `intake_behind`) need no approval.

import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  actToolResultSchema,
  type CR_DISPATCH_TOOL_INPUTS,
  type CR_INTAKE_TOOL_INPUTS,
  intakeBehindResultSchema,
  intakeReadResultSchema,
} from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import {
  registerHeadlessRunnerOverride,
  resetHeadlessRunners,
} from '../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { noRun } from '../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import { getIntakeActions } from '../../src/change-requests/core/ports/IntakeActions.port.js';
import { getFunctionalAreaStore } from '../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import { getApprovalService } from '../../src/platform/core/agent-approvals/ApprovalService.js';
import { person } from '../../src/shared/core/domain/actor.js';
import { getAttachments } from '../../src/work-tracking/core/ports/Attachments.port.js';
import { assignAskAgent } from '../_helpers/ask-agent.js';
import { CODE_MAP } from '../_helpers/dispatch.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const PATH = '/api/change-requests/agent-interface/mcp';
const OPS_USER = { 'x-test-user': 'auth0|ops' };
const APPROVER = 'person@example.com';
const REASON = 'The operator asked me to sort this out.';
// The seeded interactive agent: `auto_session` on Claude Code.
const HOSTED_AGENT = '00000000-0000-4000-8000-000000000030';

const { clientId, customerId, projectId, repositoryId } = TEST_IDS;

type GatedName = keyof typeof CR_DISPATCH_TOOL_INPUTS | keyof typeof CR_INTAKE_TOOL_INPUTS;

interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
}

let h: TestHarness;
let ops: Client;
let opsId: string;
const clients: Client[] = [];

function json(result: ToolResult): Record<string, unknown> {
  const [part] = result.content;
  return JSON.parse(part?.text ?? '{}') as Record<string, unknown>;
}

// A question with its case, as the judge asks it.
function question(text: string) {
  return {
    question: text,
    why: 'It decides what the invoice shows.',
    affects: ['C1.R1'],
    options: [
      {
        id: 'a',
        label: 'Under the address',
        detail: 'Beside the name',
        recommended: true,
        reason: 'Where the tax office looks',
      },
      { id: 'b', label: 'In the footer', detail: 'Small print' },
    ],
  };
}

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

async function call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  return (await ops.callTool({ name, arguments: args })) as ToolResult;
}

// Answered `needs_approval`, with its request stored and pending; the request's id.
async function gated(
  name: GatedName,
  args: Record<string, unknown>,
  subject?: { kind: string; id: string },
): Promise<string> {
  const result = await call(name, { reason: REASON, ...args });
  const body = json(result);
  expect(result.isError, JSON.stringify(body)).toBeFalsy();
  actToolResultSchema.parse(body);
  expect(body, JSON.stringify(body)).toMatchObject({
    status: 'needs_approval',
    approveUrl: expect.stringContaining('/approvals/'),
    policy: `${name} always needs a person's approval.`,
  });
  const requestId = body['requestId'] as string;
  expect(await h.approvals.byId(requestId)).toMatchObject({
    status: 'pending',
    tool: name,
    requestedBy: `system:${opsId}`,
    reason: REASON,
    ...(subject !== undefined && { subject }),
  });
  return requestId;
}

// A person's approve whose execution was interrupted 10 minutes ago: claimed, never finished.
async function interruptedClaim(requestId: string): Promise<void> {
  await h.approvals.claim(requestId, {
    decidedBy: APPROVER,
    executionId: randomUUID(),
    at: new Date(Date.now() - 10 * 60_000),
  });
}

function approve(requestId: string) {
  return getApprovalService().approve(requestId, APPROVER, EVERYONE);
}

// Approved: done, then a second approve changes nothing.
async function approvedOnce(requestId: string) {
  const first = await approve(requestId);
  expect(first.changed).toBe(true);
  expect(first.request, JSON.stringify(first.request.result)).toMatchObject({
    status: 'approved',
    result: { code: 'done' },
  });
  const again = await approve(requestId);
  expect(again.changed).toBe(false);
  expect(again.request.status).toBe('approved');
  return first.request;
}

async function failedWith(requestId: string, code: 'stale' | 'failed') {
  const decided = await approve(requestId);
  expect(decided.request, JSON.stringify(decided.request.result)).toMatchObject({
    status: 'failed',
    result: { code },
  });
  return decided.request;
}

// The `agent.action_taken` lines for one tool.
function actionLines(tool: string) {
  return h.audit
    .ofType('agent.action_taken')
    .map((e) => e.payload as { tool: string; agent: Record<string, unknown> })
    .filter((p) => p.tool === tool);
}

function expectOneLine(tool: string, requestId: string) {
  expect(actionLines(tool)).toEqual([
    expect.objectContaining({
      agent: expect.objectContaining({
        decision: 'approval',
        requestedBy: `system:${opsId}`,
        approvedBy: APPROVER,
        requestId,
      }),
    }),
  ]);
}

// ── dispatch helpers ────────────────────────────────────────────────────────

function declare(id: string, declared: string[]): void {
  const row = h.store.changeRequests.get(id);
  if (row === undefined) throw new Error('no CR');
  h.store.changeRequests.set(id, {
    ...row,
    metadata: {
      ...row.metadata,
      areas: declared.map((area, i) => ({ area, role: i === 0 ? 'primary' : 'touched' })),
    },
  });
}

// A change request declaring these functional areas, in this status.
async function cr(declared: string[], status?: string): Promise<string> {
  const seeded = await seedChangeRequest(h, {
    title: `Declares ${declared.join(', ')}`,
    ...(status !== undefined && { status }),
  });
  declare(seeded.id, declared);
  return seeded.id;
}

function live() {
  return h.dispatchStore.permissions.filter((p) => p.revokedAt === null);
}

// The earlier one implementing (past design: a change request still designing holds nothing, so a
// permission beside it is not in force).
async function granted() {
  const earlier = await cr(['payments'], 'implementation');
  const later = await cr(['refunds']);
  const res = await request(h.app)
    .post('/api/dispatch/permissions')
    .set(OPS_USER)
    .send({ customerId, earlierChangeRequestId: earlier, laterChangeRequestId: later });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { earlier, permissionId: res.body.data.id as string };
}

// A running change request in ledger, and a push outside Rogo there: an out-of-date finding.
async function finding(): Promise<{ crId: string; key: string }> {
  const crId = await cr(['payments', 'ledger'], 'design');
  h.baseMoves.land(repositoryId, ['ledger/post.ts'], new Date(Date.now() + 60_000), 'Post twice');
  await h.baseMoves.refresh(repositoryId);
  h.dispatch.invalidate(customerId);
  const report = await h.dispatch.report(customerId, EVERYONE);
  const found = report.outOfDate.find((f) => 'changeRequest' in f && f.changeRequest.id === crId);
  if (found === undefined) throw new Error('no finding');
  return { crId, key: found.key };
}

async function dismissed(): Promise<number> {
  h.dispatch.invalidate(customerId);
  return (await h.dispatch.report(customerId, EVERYONE)).dismissed;
}

// ── intake helpers ──────────────────────────────────────────────────────────

async function createWorkItem() {
  const res = await request(h.app)
    .post('/api/work-items')
    .send({
      clientId,
      customerId,
      kind: 'request',
      title: 'Show the VAT number on invoices',
      description: "Every invoice shows the customer's VAT number.",
      acceptanceCriteria: 'The invoice shows the VAT number\nNo VAT number, none shown',
      projectIds: [projectId],
    });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data as { id: string; updatedAt: string };
}

async function intakesOf(workItemId: string) {
  const res = await request(h.app).get('/api/cr-intake/intakes').query({ customerId, workItemId });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data as { id: string; status: string }[];
}

function facts(id: string) {
  return getIntakeActions().read(id, customerId);
}

// A headless intake on the Null agent, run to `submitted`.
async function submittedHeadless(
  workItemId: string,
  stepParameters?: Record<string, unknown>,
): Promise<string> {
  const res =
    stepParameters === undefined
      ? await request(h.app).post('/api/cr-intake/intakes').send({ customerId, workItemId })
      : await request(h.app)
          .post('/api/dev/cr-intake/intakes')
          .send({ customerId, workItemId, stepParameters });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  await h.intake.launcher.settled();
  return res.body.data.id as string;
}

async function headlessSubmitted(stepParameters?: Record<string, unknown>) {
  const item = await createWorkItem();
  return { id: await submittedHeadless(item.id, stepParameters), workItemId: item.id };
}

async function hosted(workItemId: string) {
  const res = await request(h.app)
    .post('/api/dev/cr-intake/intakes')
    .send({
      customerId,
      workItemId,
      assignments: [
        { activityType: 'cr_intake', agentId: HOSTED_AGENT },
        { activityType: 'design_triage', agentId: TEST_IDS.nullAgentId },
      ],
    });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const id = res.body.data.id as string;
  return { id, key: `cr-intake:${id}`, workItemId };
}

// A hosted intake asking one question.
async function asking() {
  const item = await createWorkItem();
  const made = await hosted(item.id);
  void h.intake.sessions.call(made.key, 'ask_owner', {
    questions: [question('Where does the VAT number go?')],
  });
  await vi.waitFor(async () => {
    expect((await facts(made.id)).status).toBe('asking');
  });
  return made;
}

// Moves the intake under a stored request: cancelled through the route.
async function cancelByPerson(id: string): Promise<void> {
  const res = await request(h.app).post(`/api/cr-intake/intakes/${id}/cancel`).send({ customerId });
  expect(res.status, JSON.stringify(res.body)).toBe(204);
}

async function commentsAt(id: string, anchor: string): Promise<number> {
  return (await h.intake.store.comments(id)).filter((c) => c.anchor === anchor).length;
}

function statusIs(status: string) {
  return async (id: string) => ((await facts(id)).status === status ? 1 : 0);
}

async function storedFile(): Promise<string> {
  const file = await getAttachments().upload(person('ada@example.com'), {
    customerId,
    filename: 'error.log',
    contentType: 'text/plain',
    content: Buffer.from('TypeError at export.ts:44'),
  });
  return file.id;
}

// A model run counted, answering `text`.
function countedRuns(text: string): { runs: number } {
  const counter = { runs: 0 };
  registerHeadlessRunnerOverride({
    run: () => {
      counter.runs += 1;
      return Promise.resolve({ ...noRun(), finalText: text });
    },
  });
  return counter;
}

// Each act on one intake: what it is set up on, its arguments, and how its effect is seen.
interface Case {
  tool: Exclude<keyof typeof CR_INTAKE_TOOL_INPUTS, 'intake_create' | 'draft_from_attachment'>;
  setup: () => Promise<{ id: string; workItemId: string }>;
  args: (id: string) => Record<string, unknown>;
  // The effect, counted: 0 before the approve, 1 after (and after a second approve).
  effect: (id: string) => Promise<number>;
}

const CASES: Case[] = [
  {
    tool: 'intake_answer',
    setup: asking,
    args: (id) => ({
      customerId,
      intakeId: id,
      answers: [{ questionId: 'Q1', useRecommendation: true }],
    }),
    effect: async (id) =>
      (await h.intake.store.questions(id)).filter((q) => q.answer !== null).length,
  },
  {
    tool: 'intake_comment',
    setup: () => headlessSubmitted(),
    args: (id) => ({ customerId, intakeId: id, anchor: 'C1.scope', text: 'Credit notes too' }),
    effect: (id) => commentsAt(id, 'C1.scope'),
  },
  {
    tool: 'intake_message',
    setup: async () => hosted((await createWorkItem()).id),
    args: (id) => ({ customerId, intakeId: id, text: 'Only the PDF invoice.' }),
    effect: (id) => commentsAt(id, 'message'),
  },
  {
    tool: 'intake_skip',
    setup: asking,
    args: (id) => ({ customerId, intakeId: id, text: 'Use your judgement' }),
    effect: async (id) => ((await facts(id)).waiting.length === 0 ? 1 : 0),
  },
  {
    tool: 'intake_approve',
    setup: () => headlessSubmitted(),
    args: (id) => ({ customerId, intakeId: id, version: 1 }),
    effect: () => Promise.resolve(h.store.changeRequests.size),
  },
  {
    tool: 'intake_continue_as_epic',
    setup: async () => {
      const made = await headlessSubmitted({ nullScenario: 'needs_epic' });
      const current = await request(h.app).get(
        `/api/work-items/${made.workItemId}?customerId=${customerId}`,
      );
      const converted = await request(h.app)
        .post(`/api/work-items/${made.workItemId}/convert-to-epic`)
        .send({ customerId, projectIds: [projectId], updatedAt: current.body.data.updatedAt });
      expect(converted.status, JSON.stringify(converted.body)).toBe(200);
      return made;
    },
    args: (id) => ({ customerId, intakeId: id }),
    effect: async (id) => {
      await h.intake.launcher.settled();
      return (await facts(id)).latestVersion === 2 ? 1 : 0;
    },
  },
  {
    tool: 'intake_close',
    setup: () => headlessSubmitted({ nullScenario: 'needs_epic' }),
    args: (id) => ({ customerId, intakeId: id }),
    effect: statusIs('closed'),
  },
  {
    tool: 'intake_cancel',
    setup: () => headlessSubmitted(),
    args: (id) => ({ customerId, intakeId: id }),
    effect: statusIs('cancelled'),
  },
  {
    tool: 'intake_resume',
    setup: async () => {
      const made = await hosted((await createWorkItem()).id);
      await h.intake.sessions.park(made.key, 'idle');
      return made;
    },
    args: (id) => ({ customerId, intakeId: id }),
    effect: (id) => {
      const prompt = h.intake.sessions.lastOpen(`cr-intake:${id}`).params.initialPrompt;
      return Promise.resolve(prompt.includes('The person is back') ? 1 : 0);
    },
  },
];

describe('the agent interface’s dispatch and intake tools (4.7, 4.8)', () => {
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
    await h.intake.launcher.settled();
    resetHeadlessRunners();
    resetAllPorts();
  });

  // ── dispatch (4.7) ────────────────────────────────────────────────────────

  describe('dispatch', () => {
    beforeEach(async () => {
      h.store.branchFiles.set(`${repositoryId}:develop`, new Map(CODE_MAP));
      const map = await getFunctionalAreaStore().get(repositoryId);
      if (map === null) throw new Error('no code map');
      h.baseMoves.addRepository(repositoryId, {
        index: map.index,
        at: new Date('2026-01-01T00:00:00.000Z'),
      });
    });

    describe('allow_together', () => {
      it('changes nothing until approved, then grants once as the System', async () => {
        const earlier = await cr(['payments'], 'design');
        const later = await cr(['refunds', 'ledger']);
        const requestId = await gated(
          'allow_together',
          {
            customerId,
            earlierChangeRequestId: earlier,
            laterChangeRequestId: later,
            declared: ['ledger', 'refunds'],
          },
          { kind: 'change_request', id: earlier },
        );
        expect(h.dispatchStore.permissions).toEqual([]);

        const done = await approvedOnce(requestId);
        expect(live()).toMatchObject([
          {
            earlierChangeRequestId: earlier,
            laterChangeRequestId: later,
            declaredAtGrant: ['ledger', 'refunds'],
            grantedBy: `system:${opsId}`,
          },
        ]);
        expect(h.dispatchStore.permissions).toHaveLength(1);
        expect(done.result).toMatchObject({
          output: { output: { earlierChangeRequestId: earlier } },
        });
        expectOneLine('allow_together', requestId);
      });

      it('is STALE when the later one’s declared areas moved, and grants nothing', async () => {
        const earlier = await cr(['payments'], 'design');
        const later = await cr(['refunds']);
        const requestId = await gated('allow_together', {
          customerId,
          earlierChangeRequestId: earlier,
          laterChangeRequestId: later,
        });
        declare(later, ['refunds', 'ledger']);
        await failedWith(requestId, 'stale');
        expect(h.dispatchStore.permissions).toEqual([]);
        expect(actionLines('allow_together')).toEqual([]);
      });

      it('a refused grant fails the request and writes nothing', async () => {
        // The earlier one never started: nothing to run beside.
        const earlier = await cr(['payments']);
        const later = await cr(['refunds']);
        const requestId = await gated('allow_together', {
          customerId,
          earlierChangeRequestId: earlier,
          laterChangeRequestId: later,
        });
        const failed = await failedWith(requestId, 'failed');
        expect(JSON.stringify(failed.result)).toContain('NOT_STARTED');
        expect(h.dispatchStore.permissions).toEqual([]);
      });
    });

    describe('revoke_permission', () => {
      it('changes nothing until approved, then revokes once', async () => {
        const { earlier, permissionId } = await granted();
        const requestId = await gated(
          'revoke_permission',
          { customerId, permissionId },
          { kind: 'change_request', id: earlier },
        );
        expect(live()).toHaveLength(1);

        await approvedOnce(requestId);
        expect(live()).toEqual([]);
        expect(h.dispatchStore.permissions[0]).toMatchObject({ revokedBy: `system:${opsId}` });
        expectOneLine('revoke_permission', requestId);
      });

      it('a permission revoked meanwhile fails the request, nothing done', async () => {
        const { permissionId } = await granted();
        const requestId = await gated('revoke_permission', { customerId, permissionId });
        const res = await request(h.app)
          .delete(`/api/dispatch/permissions/${permissionId}`)
          .query({ customerId })
          .set(OPS_USER);
        expect(res.status).toBe(204);
        await failedWith(requestId, 'failed');
        expect(h.dispatchStore.permissions[0]).toMatchObject({ revokedBy: 'auth0|ops' });
        expect(actionLines('revoke_permission')).toEqual([]);
      });

      it('refuses at once a permission that is not in force', async () => {
        const result = await call('revoke_permission', {
          customerId,
          permissionId: randomUUID(),
          reason: REASON,
        });
        expect(result.isError).toBe(true);
      });
    });

    describe('dismiss', () => {
      it('changes nothing until approved, then dismisses once', async () => {
        const { crId, key } = await finding();
        const requestId = await gated(
          'dismiss',
          { customerId, findingKey: key },
          { kind: 'change_request', id: crId },
        );
        expect(await dismissed()).toBe(0);

        await approvedOnce(requestId);
        expect(await dismissed()).toBe(1);
        expectOneLine('dismiss', requestId);
      });

      it('a finding dismissed meanwhile fails the request, nothing done', async () => {
        const { key } = await finding();
        const requestId = await gated('dismiss', { customerId, findingKey: key });
        const res = await request(h.app)
          .post('/api/dispatch/dismiss')
          .set(OPS_USER)
          .send({ customerId, findingKey: key });
        expect(res.status).toBe(204);
        await failedWith(requestId, 'failed');
        expect(actionLines('dismiss')).toEqual([]);
      });

      it('refuses at once a key that is not in the report', async () => {
        const result = await call('dismiss', {
          customerId,
          findingKey: 'landed:nothing',
          reason: REASON,
        });
        expect(result.isError).toBe(true);
      });
    });
  });

  // ── intake (4.8) ──────────────────────────────────────────────────────────

  describe('intake', () => {
    it('intake_read and intake_behind read the intake without an approval', async () => {
      const item = await createWorkItem();
      const id = await submittedHeadless(item.id);
      const read = await call('intake_read', { customerId, intakeId: id });
      expect(read.isError).toBeFalsy();
      const body = intakeReadResultSchema.parse(json(read));
      expect(body.intake).toMatchObject({
        id,
        workItemId: item.id,
        status: 'submitted',
        submittedVersion: 1,
        waiting: [],
      });
      const behind = intakeBehindResultSchema.parse(
        json(await call('intake_behind', { customerId, intakeId: id })),
      );
      expect(behind.repositories).toEqual([{ repositoryId, commits: 0 }]);
      expect(h.approvals.all()).toEqual([]);

      const other = await call('intake_read', { customerId: randomUUID(), intakeId: id });
      expect(other.isError).toBe(true);
    });

    describe('intake_create', () => {
      it('changes nothing until approved, then starts one intake as the System', async () => {
        const item = await createWorkItem();
        const requestId = await gated(
          'intake_create',
          { customerId, workItemId: item.id },
          { kind: 'work_item', id: item.id },
        );
        expect(await intakesOf(item.id)).toEqual([]);

        await approvedOnce(requestId);
        await h.intake.launcher.settled();
        expect(await intakesOf(item.id)).toHaveLength(1);
        expectOneLine('intake_create', requestId);
      });

      it('is STALE when the work item changed, and starts nothing', async () => {
        const item = await createWorkItem();
        const requestId = await gated('intake_create', { customerId, workItemId: item.id });
        const edit = await request(h.app)
          .patch(`/api/work-items/${item.id}`)
          .send({
            clientId,
            customerId,
            kind: 'request',
            title: 'Show the VAT number on every invoice',
            description: "Every invoice shows the customer's VAT number.",
            acceptanceCriteria: 'The invoice shows the VAT number',
            projectIds: [projectId],
            updatedAt: item.updatedAt,
          });
        expect(edit.status, JSON.stringify(edit.body)).toBe(200);
        await failedWith(requestId, 'stale');
        expect(await intakesOf(item.id)).toEqual([]);
      });

      it('recovery: a start that took effect before its outcome was recorded is not run again', async () => {
        const item = await createWorkItem();
        const requestId = await gated('intake_create', { customerId, workItemId: item.id });
        await interruptedClaim(requestId);
        // The start went through; the outcome was never recorded.
        const started = await request(h.app)
          .post('/api/cr-intake/intakes')
          .send({ customerId, workItemId: item.id });
        expect(started.status, JSON.stringify(started.body)).toBe(201);
        await h.intake.launcher.settled();

        expect(await getApprovalService().recover(0)).toBe(1);
        expect(await h.approvals.byId(requestId)).toMatchObject({
          status: 'approved',
          result: { code: 'done', recovered: true },
        });
        expect(await intakesOf(item.id)).toHaveLength(1);
      });

      it('recovery: a start that never went out is run once', async () => {
        const item = await createWorkItem();
        const requestId = await gated('intake_create', { customerId, workItemId: item.id });
        await interruptedClaim(requestId);

        expect(await getApprovalService().recover(0)).toBe(1);
        await h.intake.launcher.settled();
        expect(await h.approvals.byId(requestId)).toMatchObject({
          status: 'approved',
          result: { code: 'done', recovered: true },
        });
        expect(await intakesOf(item.id)).toHaveLength(1);
      });

      it('refuses at once a work item that is not the customer’s', async () => {
        const result = await call('intake_create', {
          customerId,
          workItemId: randomUUID(),
          reason: REASON,
        });
        expect(result.isError).toBe(true);
      });
    });

    describe.each(CASES)('$tool', (c) => {
      it('changes nothing until approved, then acts once as the System', async () => {
        const { id, workItemId } = await c.setup();
        const requestId = await gated(c.tool, c.args(id), { kind: 'work_item', id: workItemId });
        expect(await c.effect(id)).toBe(0);

        await approvedOnce(requestId);
        expect(await c.effect(id)).toBe(1);
        expectOneLine(c.tool, requestId);
      });

      it('is STALE when the intake moved, and does nothing', async () => {
        const { id } = await c.setup();
        const requestId = await gated(c.tool, c.args(id));
        await cancelByPerson(id);
        const before = await c.effect(id);
        await failedWith(requestId, 'stale');
        expect(await c.effect(id)).toBe(before);
        expect(actionLines(c.tool)).toEqual([]);
      });
    });

    // 03, 1.1: a comment on a headless intake goes through the base conversation, record only —
    // kept, echoed into the thread as the System's, and no hosted session opens for it.
    it('a comment on a headless intake is kept and echoed, and opens no session', async () => {
      const { id, workItemId } = await headlessSubmitted();
      const requestId = await gated(
        'intake_comment',
        { customerId, intakeId: id, anchor: 'C1.scope', text: 'Credit notes too' },
        { kind: 'work_item', id: workItemId },
      );
      await approvedOnce(requestId);
      expect(await commentsAt(id, 'C1.scope')).toBe(1);
      const key = `cr-intake:${id}`;
      expect(h.intake.sessions.opened.filter((o) => o.key === key)).toEqual([]);
      expect(h.intake.sessions.sent.filter((m) => m.key === key)).toEqual([]);
      const echoed = (await getAgentSessionLog().readLatest(key, 200)).filter(
        (e) => e.kind === 'owner.text',
      );
      expect(echoed).toMatchObject([
        { kind: 'owner.text', text: 'On C1.scope: Credit notes too', by: `system:${opsId}` },
      ]);
    });

    it('a refusal of intake on an approve fails the request: closing a proceed intake', async () => {
      const { id } = await headlessSubmitted();
      const requestId = await gated('intake_close', { customerId, intakeId: id });
      const failed = await failedWith(requestId, 'failed');
      expect(JSON.stringify(failed.result)).toContain('IS_PROCEED');
      expect((await facts(id)).status).toBe('submitted');
    });

    describe('draft_from_attachment', () => {
      it('drafts nothing until approved, then drafts once', async () => {
        assignAskAgent(h.store);
        const counter = countedRuns('Export crashes on an order with no id.');
        const item = await createWorkItem();
        const attachmentId = await storedFile();
        const requestId = await gated(
          'draft_from_attachment',
          { customerId, workItemId: item.id, attachmentId, draft: true },
          { kind: 'work_item', id: item.id },
        );
        expect(counter.runs).toBe(0);

        const done = await approvedOnce(requestId);
        expect(counter.runs).toBe(1);
        expect(done.result).toMatchObject({
          output: { output: { request: 'Export crashes on an order with no id.' } },
        });
        expectOneLine('draft_from_attachment', requestId);
      });

      it('an attachment gone meanwhile fails the request, nothing drafted', async () => {
        const counter = countedRuns('A draft');
        const item = await createWorkItem();
        const attachmentId = await storedFile();
        const requestId = await gated('draft_from_attachment', {
          customerId,
          workItemId: item.id,
          attachmentId,
          draft: true,
        });
        await getAttachments().remove(attachmentId);
        await failedWith(requestId, 'failed');
        expect(counter.runs).toBe(0);
      });
    });
  });
});
