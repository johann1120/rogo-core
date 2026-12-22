// The change request agent interface's act-alone tools over MCP, against the fakes
// (_plans/change-request-agent-interface.md, 3.4, 3.5): each tool on a change request in the right
// state acts at once as the operations System, its audit line saying `decision: alone`; in the
// wrong state it answers `needs_approval` with a stored request and does nothing; approving that
// request (the person-only route) runs it once, its line saying `decision: approval` and who
// approved. A person's pause is never resumed alone; approved, it is, through the live checks,
// which still refuse a run parked while paused. A different workflow run than the request was made
// on is STALE. `retry_step` is capped, and bound to the failed attempt.

import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { actToolResultSchema, type CR_ACT_TOOL_INPUTS, type FailureClass } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InteractiveTicketRow } from '../../src/agent-execution/core/domain/interactive-ticket.js';
import {
  crBranch,
  RESULT_MD,
  stepFileRel,
} from '../../src/change-requests/core/deliverables/index.js';
import type { ActivityRecordRow } from '../../src/change-requests/core/domain/activity-record.js';
import { AUTO_RETRY_CAP } from '../../src/change-requests/core/domain/failure-class.js';
import { getCrControlInputs } from '../../src/change-requests/core/ports/CrControlInputs.port.js';
import { getCrDocumentRetention } from '../../src/change-requests/core/ports/CrDocumentRetention.port.js';
import { getRedoRequests } from '../../src/change-requests/core/ports/RedoRequests.port.js';
import { getRunHistory } from '../../src/change-requests/core/ports/RunHistory.port.js';
import { autoRetryExecutionId } from '../../src/change-requests/features/agent-interface/policy.js';
import { ControlDispatcherControl } from '../../src/change-requests/features/dispatcher-control.js';
import { getApprovalService } from '../../src/platform/core/agent-approvals/ApprovalService.js';
import { approvalExecutors } from '../../src/platform/core/agent-approvals/executors.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import { getWorkflowEngine } from '../../src/shared/core/ports/WorkflowEngine.port.js';
import {
  installProjectedInputUpdates,
  projectedInputsOf,
  setProjectedControlFixture,
} from '../_helpers/cr-state-controls.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const PATH = '/api/change-requests/agent-interface/mcp';
const DEV = { 'x-test-user': 'tester' };
const PERSON = { 'x-test-user': 'ada@example.com' };
const REASON = 'The operator asked me to keep the pipeline moving.';
const INFRA: FailureClass = {
  kind: 'infrastructure',
  source: 'provider_error',
  detail: 'overloaded',
};

interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
}

function json(result: ToolResult): Record<string, unknown> {
  const [part] = result.content;
  return JSON.parse(part?.text ?? '{}') as Record<string, unknown>;
}

// The redos made (the one redo, `CrRecovery.redoFrom`): each terminates the run it was on and
// starts the next generation at its step; none is an input to the workflow.
function redosOf(h: TestHarness) {
  expect(projectedInputsOf(h.store, 'redo')).toEqual([]);
  return h.store.terminatedWorkflows ?? [];
}

function resumesOf(h: TestHarness) {
  return [...projectedInputsOf(h.store, 'resume'), ...projectedInputsOf(h.store, 'unpause')];
}

// An approve whose execution was interrupted: claimed ten minutes ago, its outcome unrecorded.
async function interruptedClaim(harness: TestHarness, requestId: string): Promise<void> {
  const at = new Date(Date.now() - 10 * 60_000);
  await harness.approvals.claim(requestId, {
    decidedBy: 'ada@example.com',
    executionId: randomUUID(),
    at,
  });
}

async function claimedResume(harness: TestHarness, requestId: string, tool = 'resume_cr') {
  await interruptedClaim(harness, requestId);
  const claim = await harness.approvals.byId(requestId);
  const executor = approvalExecutors().get(tool);
  if (claim?.executionId == null || executor === undefined) throw new Error('missing execution');
  return {
    executor,
    execution: {
      request: claim,
      executionId: claim.executionId,
      approvedBy: 'ada@example.com',
    },
  };
}

describe('the agent interface’s act-alone tools', () => {
  let h: TestHarness;
  let ops: Client;
  let opsId: string;
  const clients: Client[] = [];
  const customerId = TEST_IDS.customerId;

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

  // An act tool's answer, held to its result schema.
  async function act(
    name: keyof typeof CR_ACT_TOOL_INPUTS,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const result = (await ops.callTool({
      name,
      arguments: { reason: REASON, ...args },
    })) as ToolResult;
    expect(result.isError, JSON.stringify(json(result))).toBeFalsy();
    const body = json(result);
    actToolResultSchema.parse(body);
    return body;
  }

  // Answered `needs_approval`, with its request stored and pending.
  async function gated(
    name: keyof typeof CR_ACT_TOOL_INPUTS,
    args: Record<string, unknown>,
  ): Promise<string> {
    const body = await act(name, args);
    expect(body, JSON.stringify(body)).toMatchObject({
      status: 'needs_approval',
      approveUrl: expect.stringContaining('/approvals/'),
      policy: expect.any(String),
    });
    const requestId = body['requestId'] as string;
    expect(await stored(requestId)).toMatchObject({
      status: 'pending',
      tool: name,
      requestedBy: `system:${opsId}`,
      reason: REASON,
    });
    return requestId;
  }

  async function stored(requestId: string) {
    return h.approvals.byId(requestId);
  }

  // The change request's park as `next_actions` reads it (_plans/next-actions.md 4.6).
  async function parkView(crId: string): Promise<{
    subject: { type: string; id: string; version: string };
    offers: { kind: string }[];
  }> {
    const result = (await ops.callTool({
      name: 'next_actions',
      arguments: { subject: { type: 'park', id: crId } },
    })) as ToolResult;
    expect(result.isError, JSON.stringify(json(result))).toBeFalsy();
    return json(result) as never;
  }

  // The environment park's resume, now the park's `resume` offer through `act`: filed for a
  // person's approval (the `(park, resume)` pair always asks), its request stored and pending.
  async function gatedParkResume(crId: string): Promise<string> {
    const view = await parkView(crId);
    const result = (await ops.callTool({
      name: 'act',
      arguments: { subject: view.subject, kind: 'resume', reason: REASON },
    })) as ToolResult;
    const body = json(result);
    expect(body, JSON.stringify(body)).toMatchObject({ status: 'needs_approval' });
    const requestId = body['requestId'] as string;
    expect(await stored(requestId)).toMatchObject({
      status: 'pending',
      tool: 'act',
      requestedBy: `system:${opsId}`,
    });
    return requestId;
  }

  async function approve(requestId: string): Promise<Record<string, unknown>> {
    const res = await request(h.app).post(`/api/agent-approvals/${requestId}/approve`).set(PERSON);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as Record<string, unknown>;
  }

  // The `agent` objects of an audit type's lines, in order.
  function agentsOf(type: Parameters<TestHarness['audit']['ofType']>[0]) {
    return h.audit
      .ofType(type)
      .map((e) => (e.payload as { agent?: Record<string, unknown> }).agent);
  }

  beforeEach(async () => {
    h = buildTestApp();
    installProjectedInputUpdates(h.store);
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

  // ── reconcile_cr ──────────────────────────────────────────────────────────

  describe('reconcile_cr', () => {
    let crId: string;
    let ticketId: string;
    let worktree: string;
    let crNumber: number;
    let recordId: string;
    const STEP_KEY = 'default-cr-5--release_planner/cycle-1';

    beforeEach(async () => {
      const cr = await seedChangeRequest(h, { title: 'Reconcile me', status: 'blocked' });
      crId = cr.id;
      crNumber = cr.number;
      const row = h.store.changeRequests.get(crId);
      if (row === undefined) throw new Error('no CR');
      const branch = crBranch(cr.number, row.slug);
      worktree = `/fake/repos/${cr.repositoryId}/worktrees/cr-${crId}`;
      await getGitService().createWorktree(cr.repositoryId, crId, branch, 'main');
      recordId = randomUUID();
      ticketId = randomUUID();
      const now = new Date();
      const ticket: InteractiveTicketRow = {
        id: ticketId,
        changeRequestId: crId,
        phaseId: null,
        activityType: 'phase_planner',
        activityRecordId: recordId,
        kind: 'human',
        status: 'pending',
        outcome: null,
        comments: null,
        crNumber: cr.number,
        crSlug: row.slug,
        repositoryId: cr.repositoryId,
        worktreePath: worktree,
        branch,
        stepKey: STEP_KEY,
        promptSeed: null,
        priorComments: [],
        assigneeUserId: null,
        correlationId: 'corr-1',
        createdAt: now,
        resolvedAt: null,
        resolvedByUserId: null,
      };
      h.store.interactiveTickets.set(ticketId, ticket);
      h.store.activityRecords.set(recordId, {
        id: recordId,
        changeRequestId: crId,
        phaseId: null,
        activityType: 'phase_planner',
        agentId: null,
        status: 'waiting',
        attemptNumber: 1,
        maxAttempts: 3,
        inputData: null,
        outputData: { shape: 'human_task', summary: 'waiting', ticketId, waitingFor: 'x' },
        errorMessage: null,
        correlationId: 'corr-1',
        deliveredSha: null,
        startedAt: now,
        completedAt: now,
        createdAt: now,
        updatedAt: now,
      });
      setProjectedControlFixture(h.store, crId, {
        status: 'blocked',
        stepIndex: 5,
        activityType: 'phase_planner',
        park: {
          kind: 'verdict_wait',
          sourceRef: { kind: 'ticket', id: ticketId },
          recordIds: [recordId],
        },
      });
    });

    async function commitVerdict(): Promise<void> {
      const row = h.store.changeRequests.get(crId);
      if (row === undefined) throw new Error('no CR');
      // Delivered as every inlet delivers now: the attempt's revision in Rogo's store and its
      // worktree copy, never a commit (_plans/cr-lands-as-one-commit.md 1.1).
      const path = stepFileRel(crNumber, row.slug, STEP_KEY, RESULT_MD);
      await getCrDocumentRetention().retain({
        changeRequestId: crId,
        activityRecordId: recordId,
        path,
        content: 'VERDICT: completed\n',
      });
      await getGitService().writeFile(worktree, path, 'VERDICT: completed\n');
    }

    it('alone: a pending ticket whose deliverable is in the store is delivered at once', async () => {
      await commitVerdict();
      const body = await act('reconcile_cr', { changeRequestId: crId });
      expect(body, JSON.stringify(body)).toMatchObject({
        status: 'done',
        decision: 'alone',
        changeRequestId: crId,
        output: { scanned: 1, done: 1 },
        // cr-assist-tool-limits 6.3: who acts next.
        says: '1 of its 1 pending tickets was delivered. Its workflow acts next: it carries each delivered step on.',
      });
      expect(h.store.interactiveTickets.get(ticketId)?.status).toBe('resolved');
      expect(projectedInputsOf(h.store, 'verdict')).toHaveLength(1);
      expect(agentsOf('cr.reconcile_requested')).toEqual([
        expect.objectContaining({
          tool: 'reconcile_cr',
          decision: 'alone',
          requestedBy: `system:${opsId}`,
          approvedBy: null,
          requestId: null,
          executionId: body['executionId'],
        }),
      ]);
      expect(await h.approvals.list({ limit: 10 })).toEqual([]);
      // Its service's line carries the act: no second line.
      expect(h.audit.ofType('agent.action_taken')).toEqual([]);
    });

    it('nothing delivered: needs approval, does nothing; approved, it runs once', async () => {
      const requestId = await gated('reconcile_cr', { changeRequestId: crId });
      expect(h.store.interactiveTickets.get(ticketId)?.status).toBe('pending');
      expect(agentsOf('cr.reconcile_requested')).toEqual([]);
      // The same call again is the same request.
      expect(await gated('reconcile_cr', { changeRequestId: crId })).toBe(requestId);

      await commitVerdict();
      const approved = await approve(requestId);
      expect(approved).toMatchObject({
        changed: true,
        request: { status: 'approved', result: { code: 'done' } },
      });
      expect(h.store.interactiveTickets.get(ticketId)?.status).toBe('resolved');
      const again = await approve(requestId);
      expect(again).toMatchObject({ changed: false, request: { status: 'approved' } });
      expect(agentsOf('cr.reconcile_requested')).toEqual([
        expect.objectContaining({
          tool: 'reconcile_cr',
          decision: 'approval',
          requestedBy: `system:${opsId}`,
          approvedBy: 'ada@example.com',
          requestId,
        }),
      ]);
    });
  });

  // ── retry_step ────────────────────────────────────────────────────────────

  describe('retry_step', () => {
    let crId: string;
    const base = Date.now() - 60 * 60_000;

    beforeEach(async () => {
      const created = await request(h.app).post('/api/dev/change-requests').set(DEV).send({
        repositoryId: TEST_IDS.repositoryId,
        title: 'retry me',
        requirements: 'r',
      });
      expect(created.status).toBe(201);
      crId = created.body.data.id as string;
      const started = await request(h.app).post(`/api/change-requests/${crId}/start`).set(DEV);
      expect(started.status).toBe(202);
      const cr = h.store.changeRequests.get(crId);
      if (cr === undefined) throw new Error('no CR');
      h.store.changeRequests.set(crId, { ...cr, status: 'blocked' });
      // The running workflow carries the definition the row froze, so a redo index is honoured.
    });

    // A failed record of the CR's first step (`design_triage`, an activity step of its own), at
    // `minutes` after `base`.
    function failed(
      minutes: number,
      over: Partial<ActivityRecordRow> = {},
      stepKey = 'default-cr-1--design_triage/cycle-1',
    ): ActivityRecordRow {
      const at = new Date(base + minutes * 60_000);
      const row: ActivityRecordRow = {
        id: randomUUID(),
        changeRequestId: crId,
        phaseId: null,
        activityType: 'design_triage',
        agentId: null,
        status: 'failed',
        attemptNumber: 1,
        maxAttempts: 3,
        inputData: { activityType: over.activityType ?? 'design_triage', stepKey },
        outputData: null,
        errorMessage: 'provider overloaded',
        failureClass: INFRA,
        correlationId: 'corr-1',
        deliveredSha: null,
        startedAt: at,
        completedAt: at,
        createdAt: at,
        updatedAt: at,
        ...over,
      };
      h.store.activityRecords.set(row.id, row);
      const owner = h.store.crDefinitions
        .get(crId)
        ?.cr.steps.find((step) => step.id === stepKey.split('--')[0]);
      setProjectedControlFixture(h.store, crId, {
        status: 'blocked',
        stepIndex: owner?.stepIndex ?? 1,
        activityType: row.activityType,
        park: { kind: 'error', reason: row.errorMessage ?? 'failed', recordIds: [row.id] },
      });
      return row;
    }

    it('alone: an infrastructure failure of the step is redone at once, that step alone', async () => {
      const record = failed(0);
      const body = await act('retry_step', { changeRequestId: crId, failedRecordId: record.id });
      expect(body, JSON.stringify(body)).toMatchObject({
        status: 'done',
        decision: 'alone',
        executionId: autoRetryExecutionId(record.id),
        output: { activityType: 'design_triage', stepIndex: 1, requestNumber: 1 },
        // cr-assist-tool-limits 6.3: who acts next.
        says: 'Redo #1 of design_triage was filed; its workflow acts next: it runs the redo, and the step runs again.',
      });
      const rows = await getRedoRequests().list(crId);
      expect(rows.map((r) => [r.executionId, r.requestedBy, r.stepIndex])).toEqual([
        [autoRetryExecutionId(record.id), `system:${opsId}`, 1],
      ]);
      expect(redosOf(h)).toHaveLength(1);
      expect(agentsOf('cr.redo_requested')).toEqual([
        expect.objectContaining({
          tool: 'retry_step',
          decision: 'alone',
          requestedBy: `system:${opsId}`,
          approvedBy: null,
          executionId: autoRetryExecutionId(record.id),
        }),
      ]);

      // The same failed attempt again is not repeated alone a second time.
      await gated('retry_step', { changeRequestId: crId, failedRecordId: record.id });
      expect(redosOf(h)).toHaveLength(1);
    });

    // activity-data-model 5.1: the step's latest attempt is the current run's. An earlier run's
    // attempt of the same step, newer in time, kept as Phase 6 keeps it, is never "the latest".
    it('two runs: the current run’s failed attempt is the step’s latest; an earlier run’s is not', async () => {
      const current = await getRunHistory().currentRun(crId);
      if (current === null) throw new Error('the start opened no run');
      failed(5, { runId: 'run-earlier' });
      const record = failed(0, { runId: current.id });
      const body = await act('retry_step', { changeRequestId: crId, failedRecordId: record.id });
      expect(body, JSON.stringify(body)).toMatchObject({ status: 'done', decision: 'alone' });
    });

    // A step past the first: its redo carries on in the run (a first step's would start over, and a
    // new run's attempts are counted on their own).
    it(`capped: after ${String(AUTO_RETRY_CAP)} automatic repeats it needs approval; approved, it runs once`, async () => {
      const architect = 'default-cr-2--solution_architect/cycle-1';
      const failedArchitect = (over: Partial<ActivityRecordRow> = {}) =>
        failed(0, { activityType: 'solution_architect', ...over }, architect);
      const first = failedArchitect();
      await act('retry_step', { changeRequestId: crId, failedRecordId: first.id });
      // The repeat failed on infrastructure again, after the redo was filed.
      const second = failedArchitect({ createdAt: new Date(Date.now() + 1000) });
      expect(
        await act('retry_step', { changeRequestId: crId, failedRecordId: second.id }),
      ).toMatchObject({ status: 'done', decision: 'alone' });
      const third = failedArchitect({ createdAt: new Date(Date.now() + 2000) });
      expect(redosOf(h)).toHaveLength(AUTO_RETRY_CAP);

      const requestId = await gated('retry_step', {
        changeRequestId: crId,
        failedRecordId: third.id,
      });
      expect((await stored(requestId))?.facts).toMatchObject({
        recordId: third.id,
        activityType: 'solution_architect',
        redoTarget: { kind: 'step', stepIndex: 2 },
      });
      expect(redosOf(h)).toHaveLength(AUTO_RETRY_CAP);

      const approved = await approve(requestId);
      expect(approved).toMatchObject({ changed: true, request: { status: 'approved' } });
      await approve(requestId);
      expect(redosOf(h)).toHaveLength(AUTO_RETRY_CAP + 1);
      const rows = await getRedoRequests().list(crId);
      expect(rows.at(-1)?.executionId).toBe((await stored(requestId))?.executionId);
      expect(agentsOf('cr.redo_requested').at(-1)).toMatchObject({
        tool: 'retry_step',
        decision: 'approval',
        approvedBy: 'ada@example.com',
        requestId,
      });
    });

    it('bound to the failed attempt: a call naming an earlier record needs approval', async () => {
      const earlier = failed(0);
      failed(5);
      const body = await act('retry_step', { changeRequestId: crId, failedRecordId: earlier.id });
      expect(body, JSON.stringify(body)).toMatchObject({
        status: 'needs_approval',
        policy: expect.stringContaining(earlier.id),
      });
      expect(redosOf(h)).toHaveLength(0);
    });

    it('a producer that failed inside its gate would rewind the gate: approval', async () => {
      const record = failed(
        0,
        { activityType: 'solution_architect' },
        'default-cr-3--solution_architect/cycle-2',
      );
      const body = await act('retry_step', { changeRequestId: crId, failedRecordId: record.id });
      expect(body, JSON.stringify(body)).toMatchObject({
        status: 'needs_approval',
        policy: expect.stringContaining('rewinds the gate'),
      });
    });

    it('stale: the failed attempt moved before the approve, so nothing is redone', async () => {
      const record = failed(0, { failureClass: null });
      const requestId = await gated('retry_step', {
        changeRequestId: crId,
        failedRecordId: record.id,
      });
      failed(5);
      const approved = await approve(requestId);
      expect(approved).toMatchObject({
        request: { status: 'failed', result: { code: 'stale' } },
      });
      expect(redosOf(h)).toHaveLength(0);
    });

    it('stale: another workflow run took its place before the approve', async () => {
      const record = failed(0, { failureClass: null });
      const requestId = await gated('retry_step', {
        changeRequestId: crId,
        failedRecordId: record.id,
      });
      const run = h.store.workflowRuns?.get(`cr-${crId}`);
      expect((await stored(requestId))?.facts).toMatchObject({ runId: run?.runId });
      if (run === undefined) throw new Error('no run');
      h.store.workflowRuns?.set(`cr-${crId}`, { ...run, runId: `${run.runId}-restarted` });
      expect(await approve(requestId)).toMatchObject({
        request: { status: 'failed', result: { code: 'stale' } },
      });
      expect(redosOf(h)).toHaveLength(0);
    });
  });

  // ── resume_cr ─────────────────────────────────────────────────────────────

  describe('resume_cr', () => {
    let crId: string;

    beforeEach(async () => {
      crId = (await seedChangeRequest(h, { title: 'Paused', status: 'paused' })).id;
      setProjectedControlFixture(h.store, crId, { status: 'paused' });
      h.store.workflowRuns ??= new Map();
      h.store.workflowRuns.set(`cr-${crId}`, {
        runId: `run-${crId}`,
        status: 'running',
        generation: 0,
        restartOf: null,
      });
    });

    const pausedByDispatcher = () =>
      h.dispatchStore.recordDispatcherPause({ changeRequestId: crId, customerId, waitsFor: [] });

    it('alone: the Dispatcher paused it and nothing keeps it paused', async () => {
      await h.dispatchStore.setActs(customerId, true, 'auth0|ops');
      await pausedByDispatcher();
      const body = await act('resume_cr', { changeRequestId: crId });
      expect(body, JSON.stringify(body)).toMatchObject({
        status: 'done',
        decision: 'alone',
        output: { kind: 'resume', outcome: 'done' },
        // cr-assist-tool-limits 6.3: who acts next.
        says: 'Resumed. Its workflow acts next: it carries on from where it stopped.',
      });
      expect(h.dispatcherControl.sent).toEqual([
        { signal: 'resume', changeRequestId: crId, by: `system:${opsId}` },
      ]);
      const logged = h.dispatchStore.actions.find((a) => a.kind === 'resume');
      expect(logged).toMatchObject({ outcome: 'done', by: `system:${opsId}` });
      expect(logged?.reason).toContain('resume_cr (alone)');
    });

    it.each([
      1, 2,
    ])('approved environment resume retains cycle %i and both budgets', async (cycle) => {
      const state = setProjectedControlFixture(h.store, crId, {
        status: 'blocked',
        isPaused: false,
        stepIndex: 3,
        cycle,
        park: {
          kind: 'environment',
          reason: 'missing executable',
          allowedInputs: ['resume', 'redo'],
        },
      });
      const key = state.position.crStepKey;
      if (key === null) throw new Error('missing gate fixture');
      const gate = new Map(Object.entries(state.gates)).get(key);
      if (gate === undefined) throw new Error('missing budget fixture');
      Object.assign(gate, {
        reviewRounds: cycle - 1,
        reviewStartedCycle: cycle - 1,
        baseRoundAllowance: 5,
        roundAllowance: 7,
        checkFailures: 1,
        checkAllowance: 8,
      });
      const budget = structuredClone(gate);
      const parkId = state.park?.id;
      const seq = state.seq;
      const requestId = await gatedParkResume(crId);
      expect(resumesOf(h)).toEqual([]);
      expect(await approve(requestId)).toMatchObject({
        request: { status: 'approved', result: { code: 'done' } },
      });
      expect(resumesOf(h)).toHaveLength(1);
      expect(resumesOf(h)[0]?.args[0]).toMatchObject({
        kind: 'resume',
        generation: state.generation,
        parkId,
        position: { stepKey: key, cycle, seq },
      });
      expect(h.store.crProjections.get(crId)?.state.gates).toEqual({ [key]: budget });
      expect(h.dispatcherControl.sent).toEqual([]);
    });

    function environment() {
      return setProjectedControlFixture(h.store, crId, {
        status: 'blocked',
        isPaused: false,
        stepIndex: 3,
        park: {
          kind: 'environment',
          reason: 'missing executable',
          allowedInputs: ['resume', 'redo'],
        },
      });
    }

    function continueAsNew() {
      const projection = h.store.crProjections.get(crId);
      if (projection === undefined) throw new Error('missing projection');
      projection.state.seq += 1;
      projection.state.executionEpoch += 1;
      h.store.crProjections.set(crId, { ...projection, seq: projection.state.seq });
      const workflowId = `cr-${crId}`;
      const run = h.store.workflowRuns?.get(workflowId);
      if (run === undefined) throw new Error('missing workflow run');
      h.store.workflowRuns?.set(workflowId, { ...run, runId: `${run.runId}-CAN` });
    }

    it('the same canonical environment park retains approval across CAN and sequence advances', async () => {
      const state = environment();
      const requestId = await gatedParkResume(crId);
      continueAsNew();
      expect(await approve(requestId)).toMatchObject({ request: { status: 'approved' } });
      expect(resumesOf(h)).toHaveLength(1);
      expect(resumesOf(h)[0]?.args[0]).toMatchObject({
        parkId: state.park?.id,
        generation: state.generation,
      });
    });

    it.each([
      'park',
      'generation',
      'cycle',
      'allowedInputs',
    ])('a changed environment %s makes the approval stale without delivery', async (changed) => {
      const state = environment();
      const requestId = await gatedParkResume(crId);
      if (state.park === null) throw new Error('missing park');
      if (changed === 'park') state.park.id += '-new';
      if (changed === 'generation') {
        state.generation += 1;
        const prior = h.store.crProjections.get(crId);
        if (prior === undefined) throw new Error('missing projection');
        h.store.crProjections.set(crId, { ...prior, generation: state.generation });
      }
      if (changed === 'cycle') {
        state.position.cycle += 1;
        state.park.cycle = state.position.cycle;
        for (const step of Object.values(state.steps))
          if (step.status === 'running') step.cycle = state.position.cycle;
        for (const gate of Object.values(state.gates)) gate.cycle = state.position.cycle;
      }
      if (changed === 'allowedInputs') state.park.allowedInputs = ['redo'];
      expect(await approve(requestId)).toMatchObject({
        request: { status: 'failed', result: { code: 'stale' } },
      });
      expect(resumesOf(h)).toEqual([]);
    });

    it.each([
      'missing',
      'malformed',
      'foreign',
    ])('refuses %s canonical environment state before any approval or delivery', async (invalid) => {
      const state = environment();
      if (state.park === null) throw new Error('missing park');
      if (invalid === 'missing') h.store.crProjections.delete(crId);
      if (invalid === 'malformed') state.park.id = '';
      if (invalid === 'foreign') state.crId = randomUUID();
      const result = await ops.callTool({
        name: 'act',
        arguments: {
          subject: { type: 'park', id: crId, version: 'v-seen' },
          kind: 'resume',
          reason: REASON,
        },
      });
      expect(result.isError).toBe(true);
      expect(resumesOf(h)).toEqual([]);
    });

    it.each([
      'notAllowed',
      'paused',
    ])('refuses %s environment authority at the call: the park offers no Resume', async (invalid) => {
      const state = environment();
      if (state.park === null) throw new Error('missing park');
      if (invalid === 'notAllowed') state.park.allowedInputs = ['redo'];
      if (invalid === 'paused') {
        state.control.paused = true;
        state.control.pausedSince = new Date(0).toISOString();
      }
      const view = await parkView(crId);
      expect(view.offers.map((o) => o.kind)).not.toContain('resume');
      const result = await ops.callTool({
        name: 'act',
        arguments: { subject: view.subject, kind: 'resume', reason: REASON },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(json(result as ToolResult))).toContain('NOT_OFFERED');
      expect(resumesOf(h)).toEqual([]);
    });

    it('resume_cr only unpauses: on a park it is refused at the call, with the offers, naming act', async () => {
      environment();
      const result = (await ops.callTool({
        name: 'resume_cr',
        arguments: { changeRequestId: crId, reason: REASON },
      })) as ToolResult;
      expect(result.isError).toBe(true);
      const text = JSON.stringify(json(result));
      expect(text).toContain('PARKED');
      expect(text).toContain('Its park offers resume');
      expect(text).toContain('act');
      expect(h.approvals.all()).toEqual([]);
      expect(resumesOf(h)).toEqual([]);
    });

    it('automatic Dispatcher control still refuses an environment park', async () => {
      environment();
      const result = await new ControlDispatcherControl().resume(crId, 'system:dispatcher');
      expect(result.sent).toBe(false);
      expect(resumesOf(h)).toEqual([]);
    });

    it.each([
      'CAN',
      'park',
      'generation',
    ])('rechecks exact environment authority after health awaits: %s', async (change) => {
      const state = environment();
      const requestId = await gatedParkResume(crId);
      const engine = getWorkflowEngine();
      const health = engine.health.bind(engine);
      vi.spyOn(engine, 'health').mockImplementationOnce(async (id) => {
        const result = await health(id);
        if (change === 'CAN') continueAsNew();
        if (change === 'park' && state.park !== null) state.park.id += '-late';
        if (change === 'generation') {
          state.generation += 1;
          const prior = h.store.crProjections.get(crId);
          if (prior === undefined) throw new Error('missing projection');
          h.store.crProjections.set(crId, { ...prior, generation: state.generation });
        }
        return result;
      });
      expect(await approve(requestId)).toMatchObject({
        request: { status: change === 'CAN' ? 'approved' : 'failed' },
      });
      expect(resumesOf(h)).toHaveLength(change === 'CAN' ? 1 : 0);
    });

    it('recovers the exact accepted environment input after CAN and a later park without sending again', async () => {
      environment();
      const requestId = await gatedParkResume(crId);
      const { executor, execution } = await claimedResume(h, requestId, 'act');
      await executor.run(execution, EVERYONE);
      expect(resumesOf(h)).toHaveLength(1);
      const later = environment();
      continueAsNew();
      const park = structuredClone(later.park);
      expect(await getApprovalService().recover(0)).toBe(1);
      expect(await stored(requestId)).toMatchObject({
        status: 'approved',
        result: { code: 'done', recovered: true },
      });
      expect(resumesOf(h)).toHaveLength(1);
      expect(h.store.crProjections.get(crId)?.state.park).toEqual(park);
    });

    it('retries a pending environment input with the original envelope after a lost reply', async () => {
      environment();
      const requestId = await gatedParkResume(crId);
      const { executor, execution } = await claimedResume(h, requestId, 'act');
      const inputs = getCrControlInputs();
      vi.spyOn(inputs, 'record').mockRejectedValueOnce(new Error('receipt write interrupted'));
      await expect(executor.run(execution, EVERYONE)).rejects.toThrow('receipt write interrupted');
      const first = resumesOf(h)[0];
      continueAsNew();
      expect(await getApprovalService().recover(0)).toBe(1);
      expect(await stored(requestId)).toMatchObject({
        status: 'approved',
        result: { code: 'done', recovered: true },
      });
      expect(resumesOf(h)).toHaveLength(2);
      expect(resumesOf(h)[1]).toEqual(first);
    });

    it('status changes and another execution cannot prove this environment resume happened', async () => {
      environment();
      const requestId = await gatedParkResume(crId);
      const { executor, execution } = await claimedResume(h, requestId, 'act');
      await executor.run({ ...execution, executionId: randomUUID() }, EVERYONE);
      expect(await executor.effectOf(execution)).toEqual({ status: 'not_done' });
      const later = environment();
      const park = structuredClone(later.park);
      expect(await getApprovalService().recover(0)).toBe(1);
      expect(await stored(requestId)).toMatchObject({
        status: 'failed',
        result: { code: 'stale' },
      });
      expect(resumesOf(h)).toHaveLength(1);
      expect(h.store.crProjections.get(crId)?.state.park).toEqual(park);
    });

    // The run waits at its pause gate: the live checks of the control route's Resume pass.
    function pausedAtGate(reason = 'pause signal'): void {
      setProjectedControlFixture(h.store, crId, {
        status: 'paused',
        ...(reason === 'pause signal' ? {} : { park: { kind: 'error', reason } }),
      });
      const now = new Date();
      h.store.eventLog.push({
        id: randomUUID(),
        eventType: 'cr.state.changed',
        changeRequestId: crId,
        correlationId: 'corr-1',
        occurredAt: now,
        entityType: 'change_request',
        entityId: crId,
        eventData: { fromStatus: 'design', toStatus: 'paused', reason },
        createdAt: now,
      });
    }

    it("a person's pause: never resumed alone; approved, it is resumed once", async () => {
      await h.dispatchStore.setActs(customerId, true, 'auth0|ops');
      pausedAtGate();
      const requestId = await gated('resume_cr', { changeRequestId: crId });
      expect((await stored(requestId))?.facts).toMatchObject({ owned: false });
      expect(resumesOf(h)).toEqual([]);

      expect(await approve(requestId)).toMatchObject({
        changed: true,
        request: { status: 'approved', result: { code: 'done' } },
      });
      await approve(requestId);
      expect(resumesOf(h)).toHaveLength(1);
      expect(h.dispatcherControl.sent).toEqual([]);
      expect(agentsOf('cr.control_requested')).toEqual([
        expect.objectContaining({
          tool: 'resume_cr',
          decision: 'approval',
          requestedBy: `system:${opsId}`,
          approvedBy: 'ada@example.com',
          requestId,
        }),
      ]);
    });

    it('recovery: a resume that took effect before the claim was recorded is not sent again', async () => {
      pausedAtGate();
      const requestId = await gated('resume_cr', { changeRequestId: crId });
      await interruptedClaim(h, requestId);
      // The resume went out and the run left its pause; the outcome was never recorded.
      const resumedAt = new Date(Date.now() + 1000);
      h.store.eventLog.push({
        id: randomUUID(),
        eventType: 'cr.state.changed',
        changeRequestId: crId,
        correlationId: 'corr-1',
        occurredAt: resumedAt,
        entityType: 'change_request',
        entityId: crId,
        eventData: { fromStatus: 'paused', toStatus: 'design' },
        createdAt: resumedAt,
      });

      expect(await getApprovalService().recover(0)).toBe(1);
      expect(await stored(requestId)).toMatchObject({
        status: 'approved',
        result: { code: 'done', recovered: true },
      });
      expect(resumesOf(h)).toEqual([]);
    });

    it('recovery: a resume that never went out is run once', async () => {
      pausedAtGate();
      const requestId = await gated('resume_cr', { changeRequestId: crId });
      await interruptedClaim(h, requestId);

      expect(await getApprovalService().recover(0)).toBe(1);
      expect(await stored(requestId)).toMatchObject({
        status: 'approved',
        result: { code: 'done', recovered: true },
      });
      expect(resumesOf(h)).toHaveLength(1);
    });

    it("a person's pause of a run that parked while paused is refused, even approved", async () => {
      pausedAtGate('step 2 blocked: provider down');
      const requestId = await gated('resume_cr', { changeRequestId: crId });
      expect(await approve(requestId)).toMatchObject({
        request: { status: 'failed', result: { code: 'failed' } },
      });
      expect(resumesOf(h)).toEqual([]);
    });

    it('owned but the Dispatcher is off: approval; approved, it resumes once', async () => {
      await h.dispatchStore.setActs(customerId, false, 'auth0|ops');
      await pausedByDispatcher();
      const requestId = await gated('resume_cr', { changeRequestId: crId });
      expect(h.dispatcherControl.sent).toEqual([]);
      expect(await approve(requestId)).toMatchObject({
        changed: true,
        request: { status: 'approved' },
      });
      await approve(requestId);
      expect(h.dispatcherControl.sent).toEqual([
        { signal: 'resume', changeRequestId: crId, by: `system:${opsId}` },
      ]);
      const logged = h.dispatchStore.actions.find((a) => a.kind === 'resume');
      expect(logged?.reason).toContain('resume_cr (approval)');
      expect(logged?.reason).toContain('approved by ada@example.com');
    });
  });

  // ── start_ready_draft ─────────────────────────────────────────────────────

  describe('start_ready_draft', () => {
    let crId: string;

    beforeEach(async () => {
      crId = (await seedChangeRequest(h, { title: 'Ready draft' })).id;
    });

    it('alone: the Dispatcher admits it and is on', async () => {
      await h.dispatchStore.setActs(customerId, true, 'auth0|ops');
      const body = await act('start_ready_draft', { changeRequestId: crId });
      expect(body, JSON.stringify(body)).toMatchObject({
        status: 'done',
        decision: 'alone',
        output: { kind: 'start', outcome: 'done' },
        // cr-assist-tool-limits 6.3: who acts next.
        says: 'Started. Its workflow acts next: it runs from the first step.',
      });
      expect(h.store.changeRequests.get(crId)?.startedBy).toBe(`system:${opsId}`);
      const logged = h.dispatchStore.actions.find((a) => a.kind === 'start');
      expect(logged).toMatchObject({ outcome: 'done', by: `system:${opsId}` });
      expect(logged?.reason).toContain('start_ready_draft (alone)');
      // The start writes no agent line of its own: the act's one line is `agent.action_taken`.
      expect(h.audit.ofType('agent.action_taken').map((e) => e.payload)).toEqual([
        {
          tool: 'start_ready_draft',
          subject: { kind: 'change_request', id: crId },
          agent: expect.objectContaining({
            tool: 'start_ready_draft',
            decision: 'alone',
            requestedBy: `system:${opsId}`,
            executionId: body['executionId'],
            outcome: 'done',
          }),
        },
      ]);
    });

    it('the Dispatcher off: approval, nothing started; approved, it starts once', async () => {
      await h.dispatchStore.setActs(customerId, false, 'auth0|ops');
      const requestId = await gated('start_ready_draft', { changeRequestId: crId });
      expect(h.store.changeRequests.get(crId)?.startedBy ?? null).toBeNull();
      expect(await approve(requestId)).toMatchObject({
        changed: true,
        request: { status: 'approved' },
      });
      await approve(requestId);
      expect(h.store.changeRequests.get(crId)?.startedBy).toBe(`system:${opsId}`);
      expect(agentsOf('agent.action_taken')).toEqual([
        expect.objectContaining({ decision: 'approval', approvedBy: 'ada@example.com', requestId }),
      ]);
      expect(h.dispatchStore.actions.filter((a) => a.kind === 'start')).toHaveLength(1);
    });
  });
});
