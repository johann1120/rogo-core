import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';
// The agent interface's workflow recovery tool over MCP, against the fakes
// (_plans/change-request-agent-interface.md 4.4, 4.10): `recover_cr` on a reproduced
// `not_picked_up` and a reproduced `cannot_replay` (the fake engine's health: a step scheduled long
// ago with no record in progress; a workflow task failing on attempt > 1), through the real
// `CoreCrRecovery` the harness wires. Every call answers `needs_approval` with a stored request and
// changes nothing; an approve (the person-only route) acts exactly once — the cancel path
// terminates the named run and cancels the change request, the restart path terminates it and
// starts generation 1, `not_picked_up` asks the worker to restart; a second approve is a no-op; a
// run that moved before the approve is STALE and nothing is done. With no cause, or
// `cannot_replay` without an action, the call is refused at once and files no request.

import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { actToolResultSchema } from '@rogo/api-schemas';
import { pino } from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  registerSessionAnchors,
  resetSessionAnchors,
} from '../../src/agent-execution/core/ports/SessionAnchors.port.js';
import { getSessionLeaseStore } from '../../src/agent-execution/core/ports/SessionLease.port.js';
import { HeadlessSessionDriver } from '../../src/agent-execution/infrastructure/agents/sessions/HeadlessSessionDriver.js';
import { InMemoryHostedSessionStore } from '../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import { hashDefinitions } from '../../src/change-requests/core/domain/definition-snapshot.js';
import { workflowIdFor } from '../../src/change-requests/core/domain/workflow-id.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import {
  registerRunInterventions,
  resetRunInterventions,
} from '../../src/change-requests/core/ports/RunInterventions.port.js';
import { getWorkflowDefinitionService } from '../../src/change-requests/core/ports/WorkflowDefinitionService.port.js';
import { getLogger } from '../../src/logger.js';
import { getApprovalService } from '../../src/platform/core/agent-approvals/ApprovalService.js';
import type { FakeWorkerRestart } from '../../src/shared/core/ports/__fakes__/FakeWorkerRestart.js';
import { worktreeKey } from '../../src/shared/core/ports/__fakes__/store.js';
import { getWorkerRestart } from '../../src/shared/core/ports/WorkerRestart.port.js';
import { getWorkflowEngine } from '../../src/shared/core/ports/WorkflowEngine.port.js';
import {
  installProjectedScenario,
  setProjectedControlFixture,
} from '../_helpers/cr-state-controls.js';
import { TestRunInterventions } from '../_helpers/store-interventions.js';

import { buildTestApp, resetAllPorts, seedChangeRequest, type TestHarness } from './_setup.js';

const PATH = '/api/change-requests/agent-interface/mcp';
const PERSON = { 'x-test-user': 'ada@example.com' };
const REASON = 'Its workflow is stranded; the operator asked me to recover it.';
const RUN = 'run-a';

interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
}

function json(result: ToolResult): Record<string, unknown> {
  const [part] = result.content;
  return JSON.parse(part?.text ?? '{}') as Record<string, unknown>;
}

// The worker restart requests the harness records.
function restarts(): FakeWorkerRestart {
  return getWorkerRestart() as FakeWorkerRestart;
}

describe('the agent interface’s recover_cr', () => {
  let h: TestHarness;
  let ops: Client;
  let opsId: string;
  let crId: string;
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

  async function call(args: Record<string, unknown>): Promise<ToolResult> {
    return (await ops.callTool({
      name: 'recover_cr',
      arguments: { reason: REASON, changeRequestId: crId, ...args },
    })) as ToolResult;
  }

  // Answered `needs_approval`, with its request stored and pending.
  async function gated(args: Record<string, unknown> = {}): Promise<string> {
    const result = await call(args);
    const body = json(result);
    expect(result.isError, JSON.stringify(body)).toBeFalsy();
    actToolResultSchema.parse(body);
    expect(body, JSON.stringify(body)).toMatchObject({
      status: 'needs_approval',
      approveUrl: expect.stringContaining('/approvals/'),
      policy: "recover_cr always needs a person's approval.",
    });
    const requestId = body['requestId'] as string;
    expect(await h.approvals.byId(requestId)).toMatchObject({
      status: 'pending',
      tool: 'recover_cr',
      requestedBy: `system:${opsId}`,
      reason: REASON,
    });
    return requestId;
  }

  // Refused at once: the error, and no request filed.
  async function refused(args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const before = h.approvals.all().length;
    const result = await call(args);
    expect(result.isError).toBe(true);
    expect(h.approvals.all()).toHaveLength(before);
    return json(result)['error'] as Record<string, unknown>;
  }

  async function approve(requestId: string): Promise<Record<string, unknown>> {
    const res = await request(h.app).post(`/api/agent-approvals/${requestId}/approve`).set(PERSON);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as Record<string, unknown>;
  }

  async function approveOnce(requestId: string): Promise<void> {
    const response = await approve(requestId);
    expect(response, JSON.stringify(response)).toMatchObject({
      changed: true,
      request: { status: 'approved', result: { code: 'done' } },
    });
  }

  async function approveAgain(requestId: string): Promise<void> {
    expect(await approve(requestId)).toMatchObject({
      changed: false,
      request: { status: 'approved' },
    });
  }

  async function approveStale(requestId: string): Promise<void> {
    expect(await approve(requestId)).toMatchObject({
      changed: true,
      request: { status: 'failed', result: { code: 'stale' } },
    });
  }

  function terminated() {
    return h.store.terminatedWorkflows ?? [];
  }

  async function status(): Promise<string | undefined> {
    return (await getChangeRequestService().findById(crId))?.status;
  }

  function recoveryLines() {
    return h.audit.ofType('cr.recovery_requested').map((e) => e.payload);
  }

  // The run the workflow is on now.
  function runIs(runId: string): void {
    h.store.workflowRuns = new Map([
      [workflowIdFor(crId), { runId, status: 'running', generation: null, restartOf: null }],
    ]);
  }

  // Reproduced cannot_replay: the workflow task fails on every attempt.
  function cannotReplay(): void {
    h.store.stuckWorkflows = new Map([
      [workflowIdFor(crId), { attempt: 4, reason: 'nondeterminism' }],
    ]);
  }

  // Reproduced not_picked_up: a step scheduled ten minutes ago, no worker started it.
  function notPickedUp(): void {
    h.store.pendingActivities = new Map([
      [
        workflowIdFor(crId),
        {
          state: 'scheduled',
          scheduledAt: new Date(Date.now() - 10 * 60_000).toISOString(),
          attempt: 1,
          lastHeartbeatAt: null,
        },
      ],
    ]);
  }

  // An approve whose execution was interrupted after the terminate landed: claimed ten minutes
  // ago, its outcome unrecorded, the named run terminated, the change request not yet over.
  async function interruptedAfterTerminate(requestId: string): Promise<void> {
    await h.approvals.claim(requestId, {
      decidedBy: 'ada@example.com',
      executionId: randomUUID(),
      at: new Date(Date.now() - 10 * 60_000),
    });
    const run = h.store.workflowRuns?.get(workflowIdFor(crId));
    if (run !== undefined) run.status = 'terminated';
    // A closed run has no pending workflow task: Temporal no longer reports it stuck.
    h.store.stuckWorkflows?.clear();
    h.store.terminatedWorkflows = [
      { workflowId: workflowIdFor(crId), runId: RUN, reason: 'recover_cr: cannot_replay' },
    ];
  }

  // The definition a started change request froze, as `startChangeRequest` records it.
  async function recordDefinition(): Promise<void> {
    const definitions = getWorkflowDefinitionService();
    const snapshot = {
      cr: await definitions.resolveDefault('cr'),
      phase: await definitions.resolveDefault('phase'),
    };
    await getChangeRequestService().recordDefinition(crId, {
      ...snapshot,
      hash: hashDefinitions(snapshot),
    });
    installProjectedScenario(h.store, crId);
  }

  beforeEach(async () => {
    h = buildTestApp();
    registerRunInterventions(new TestRunInterventions(h.store));
    const anchors = new InMemoryHostedSessionStore();
    registerSessionAnchors(
      new HeadlessSessionDriver({
        anchors: () => anchors,
        leases: getSessionLeaseStore,
        logger: pino({ level: 'silent' }),
      }),
    );
    const system = await h.systems.add({
      name: 'Rogo ops bots',
      auth0ClientId: 'ops-client',
      customerId: null,
      createdBy: 'ops',
    });
    opsId = system.id;
    ops = await connect('ops-client@clients');
    // A running change request, its workflow on RUN, with a branch and worktree.
    const crs = getChangeRequestService();
    const created = await seedChangeRequest(h, { title: 'Stranded' });
    crId = created.id;
    await crs.cutBranch(crId);
    // A worktree with a commit on it: what a started change request has (a redo resets it).
    const worktree = h.store.worktrees.get(worktreeKey(created.repositoryId, crId));
    if (worktree === undefined) throw new Error('missing worktree fixture');
    worktree.headSha = 'c'.repeat(40);
    await setCrFixtureStatus(h.store, crId, 'design');
    setProjectedControlFixture(h.store, crId, { status: 'design' });
    runIs(RUN);
  });

  afterEach(async () => {
    for (const client of clients.splice(0)) await client.close();
    resetRunInterventions();
    resetSessionAnchors();
    resetAllPorts();
  });

  it('nothing to recover: refused at once with the check’s reasons, no request filed', async () => {
    const error = await refused();
    expect(error).toMatchObject({
      code: 'NO_CAUSE',
      status: 409,
      details: { reasons: [expect.stringContaining('Neither cannot_replay nor not_picked_up')] },
    });
    expect(terminated()).toEqual([]);
    expect(recoveryLines()).toEqual([]);
  });

  it('Temporal unreachable: refused with its reason, and the swallowed error logged with the CR', async () => {
    const warn = vi.spyOn(getLogger(), 'warn');
    const health = vi
      .spyOn(getWorkflowEngine(), 'health')
      .mockRejectedValue(new Error('14 UNAVAILABLE: connection refused'));
    try {
      const error = await refused();
      expect(error).toMatchObject({
        details: { reasons: ['Temporal could not be asked.'] },
      });
      const lines = warn.mock.calls.flatMap((args, i) => {
        if (args[1] !== 'recovery.temporal_health_failed') return [];
        const context = warn.mock.contexts.at(i) as { bindings: () => Record<string, unknown> };
        return [{ ...context.bindings(), ...(args[0] as Record<string, unknown>) }];
      });
      expect(lines).toEqual([
        expect.objectContaining({
          changeRequestId: crId,
          err: expect.objectContaining({ message: '14 UNAVAILABLE: connection refused' }),
        }),
      ]);
    } finally {
      health.mockRestore();
      warn.mockRestore();
    }
  });

  describe('cannot_replay', () => {
    beforeEach(() => {
      cannotReplay();
    });

    it('without an action: refused at once, no request filed', async () => {
      expect(await refused()).toMatchObject({ code: 'ACTION_REQUIRED', status: 400 });
      expect(terminated()).toEqual([]);
    });

    it('cancel: nothing without an approve; approved, the named run terminated and the CR cancelled once', async () => {
      const requestId = await gated({ action: 'cancel' });
      expect((await h.approvals.byId(requestId))?.facts).toEqual({
        changeRequestId: crId,
        cause: 'cannot_replay',
        runId: RUN,
      });
      expect(terminated()).toEqual([]);
      expect(await status()).toBe('design');
      expect(recoveryLines()).toEqual([]);

      await approveOnce(requestId);
      expect(terminated()).toEqual([
        { workflowId: workflowIdFor(crId), runId: RUN, reason: expect.any(String) },
      ]);
      expect(await status()).toBe('cancelled');
      expect(
        h.store.publishedEvents.filter((e) => e.type === 'cr.workflow.cancelled'),
      ).toHaveLength(1);
      expect(recoveryLines()).toEqual([
        expect.objectContaining({
          kind: 'terminate_and_cancel',
          cause: 'cannot_replay',
          runId: RUN,
          result: 'done',
          agent: expect.objectContaining({
            tool: 'recover_cr',
            decision: 'approval',
            requestedBy: `system:${opsId}`,
            approvedBy: 'ada@example.com',
            requestId,
          }),
        }),
      ]);
      // The operation's own line carries the act: no `agent.action_taken` beside it.
      expect(h.audit.ofType('agent.action_taken')).toEqual([]);

      await approveAgain(requestId);
      expect(terminated()).toHaveLength(1);
      expect(recoveryLines()).toHaveLength(1);
    });

    it('restart: approved, the named run terminated and generation 1 started once', async () => {
      await recordDefinition();
      const requestId = await gated({ action: 'restart' });
      expect(terminated()).toEqual([]);
      expect(h.store.startedWorkflows.get(workflowIdFor(crId))).toBeUndefined();

      await approveOnce(requestId);
      expect(terminated()).toEqual([
        { workflowId: workflowIdFor(crId), runId: RUN, reason: expect.stringContaining('restart') },
      ]);
      expect(h.store.startedWorkflows.get(workflowIdFor(crId))?.input).toMatchObject({
        changeRequestId: crId,
        generation: 1,
        restartOf: RUN,
      });
      expect(h.store.workflowRuns?.get(workflowIdFor(crId))).toMatchObject({
        status: 'running',
        generation: 1,
        restartOf: RUN,
      });
      expect(await status()).not.toBe('cancelled');
      expect(recoveryLines()).toEqual([
        expect.objectContaining({ kind: 'terminate_and_restart', result: 'done' }),
      ]);

      await approveAgain(requestId);
      expect(terminated()).toHaveLength(1);
      expect(h.store.workflowRuns?.get(workflowIdFor(crId))).toMatchObject({ generation: 1 });
    });

    // _plans/mvp-rework/10-cr-orchestration.md, "Admission": the restart builds its own input, so
    // it carries the stop frozen on the row while no release has passed (the stop points cleared:
    // it stops again after its detailed design); after a release it gets none and keeps the claim,
    // so the row still reads implementing.
    it('restart of one waiting at its stop: the row’s stop carried, the stop point cleared', async () => {
      await recordDefinition();
      const at = new Date();
      const row = h.store.changeRequests.get(crId);
      if (row === undefined) throw new Error('no CR');
      h.store.changeRequests.set(crId, {
        ...row,
        stopAfter: 'detailed_design',
        stoppedAt: at,
        releasedBy: null,
        releasedAt: null,
      });
      const projected = setProjectedControlFixture(h.store, crId, { status: 'design' });
      projected.control.stop.passed = false;
      await approveOnce(await gated({ action: 'restart' }));
      expect(h.store.startedWorkflows.get(workflowIdFor(crId))?.input).toMatchObject({
        generation: 1,
        stopAfter: 'detailed_design',
      });
      expect(h.store.changeRequests.get(crId)).toMatchObject({
        stopAfter: 'detailed_design',
        stoppedAt: null,
        releasedAt: null,
      });
    });

    it('restart of one released from its stop: no stop, the release kept', async () => {
      await recordDefinition();
      const at = new Date();
      const row = h.store.changeRequests.get(crId);
      if (row === undefined) throw new Error('no CR');
      h.store.changeRequests.set(crId, {
        ...row,
        stopAfter: 'detailed_design',
        stoppedAt: null,
        releasedBy: 'system:dispatcher',
        releasedAt: at,
      });
      const projected = setProjectedControlFixture(h.store, crId, { status: 'design' });
      projected.control.stop.passed = true;
      await approveOnce(await gated({ action: 'restart' }));
      const input = h.store.startedWorkflows.get(workflowIdFor(crId))?.input as
        | Record<string, unknown>
        | undefined;
      expect(input).toMatchObject({ generation: 1 });
      expect(input?.['stopAfter']).toBeUndefined();
      expect(h.store.changeRequests.get(crId)).toMatchObject({
        stoppedAt: null,
        releasedBy: 'system:dispatcher',
        releasedAt: at,
      });
    });

    it('cancel interrupted after the terminate: recovery finishes the cancel once', async () => {
      const requestId = await gated({ action: 'cancel' });
      await interruptedAfterTerminate(requestId);

      expect(await getApprovalService().recover(0)).toBe(1);
      expect(await h.approvals.byId(requestId)).toMatchObject({
        status: 'approved',
        result: { code: 'done', recovered: true },
      });
      expect(terminated()).toHaveLength(1);
      expect(await status()).toBe('cancelled');
      expect(
        h.store.publishedEvents.filter((e) => e.type === 'cr.workflow.cancelled'),
      ).toHaveLength(1);
      expect(recoveryLines()).toEqual([
        expect.objectContaining({ kind: 'terminate_and_cancel', result: 'done' }),
      ]);

      await approveAgain(requestId);
      expect(await getApprovalService().recover(0)).toBe(0);
      expect(recoveryLines()).toHaveLength(1);
    });

    it('restart interrupted after the terminate: recovery starts generation 1 once', async () => {
      await recordDefinition();
      const requestId = await gated({ action: 'restart' });
      await interruptedAfterTerminate(requestId);

      expect(await getApprovalService().recover(0)).toBe(1);
      expect(await h.approvals.byId(requestId)).toMatchObject({
        status: 'approved',
        result: { code: 'done', recovered: true },
      });
      expect(terminated()).toHaveLength(1);
      expect(h.store.workflowRuns?.get(workflowIdFor(crId))).toMatchObject({
        status: 'running',
        generation: 1,
        restartOf: RUN,
      });
      expect(await getApprovalService().recover(0)).toBe(0);
    });

    it('stale when another run took the named one’s place before the approve', async () => {
      const requestId = await gated({ action: 'cancel' });
      runIs('run-b');
      await approveStale(requestId);
      expect(terminated()).toEqual([]);
      expect(await status()).toBe('design');
    });

    it('stale when the cause went away before the approve', async () => {
      const requestId = await gated({ action: 'cancel' });
      h.store.stuckWorkflows?.clear();
      await approveStale(requestId);
      expect(terminated()).toEqual([]);
      expect(await status()).toBe('design');
    });
  });

  describe('not_picked_up', () => {
    beforeEach(() => {
      notPickedUp();
    });

    it('nothing without an approve; approved, one worker restart requested', async () => {
      const requestId = await gated();
      expect(restarts().requests).toEqual([]);

      await approveOnce(requestId);
      expect(restarts().requests).toEqual([
        expect.objectContaining({ by: `system:${opsId}`, reason: REASON }),
      ]);
      expect(restarts().requests[0]?.executionId).toEqual(expect.any(String));
      expect(recoveryLines()).toEqual([
        expect.objectContaining({ kind: 'restart_worker', cause: 'not_picked_up', result: 'done' }),
      ]);
      expect(terminated()).toEqual([]);

      await approveAgain(requestId);
      expect(restarts().requests).toHaveLength(1);
    });

    it('stale when the run moved before the approve: no restart requested', async () => {
      const requestId = await gated();
      runIs('run-b');
      await approveStale(requestId);
      expect(restarts().requests).toEqual([]);
    });
  });
});
