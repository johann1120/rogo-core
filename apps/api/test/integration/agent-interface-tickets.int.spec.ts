// The change request agent interface's gated tools for tickets, gates and control, over MCP against
// the fakes (_plans/change-request-agent-interface.md 4.2, 4.3, 4.10): every tool answers
// `needs_approval` with a stored request and changes nothing; approving it (the person-only route)
// changes it exactly once; a second approve is a no-op; a moved subject is STALE and nothing is
// done. Beside that: a parked gate's reject redoes from the producer and never sends an override;
// an approve on a gate that moved is STALE; a ticket decided twice under one execution id is
// delivered once.

import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
// eslint-disable-next-line n/no-missing-import
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
// eslint-disable-next-line n/no-missing-import
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { actToolResultSchema, type CR_TICKET_TOOL_INPUTS } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InteractiveTicketRow } from '../../src/agent-execution/core/domain/interactive-ticket.js';
import { getInteractiveTicketService } from '../../src/agent-execution/core/ports/InteractiveTicketService.port.js';
import {
  crBranch,
  OVERRIDE_MD,
  stepFileRel,
} from '../../src/change-requests/core/deliverables/index.js';
import type { ActivityRecordRow } from '../../src/change-requests/core/domain/activity-record.js';
import type { PhaseCloserBlock } from '../../src/change-requests/core/domain/phase-closer-block.js';
import type {
  CrStatus,
  WorkflowEventType,
} from '../../src/change-requests/core/domain/workflow.js';
import { getCrDocumentRetention } from '../../src/change-requests/core/ports/CrDocumentRetention.port.js';
import { getPriorOutputReader } from '../../src/change-requests/core/ports/PriorOutputReader.port.js';
import { getRedoRequests } from '../../src/change-requests/core/ports/RedoRequests.port.js';
import { TICKET_TOOLS } from '../../src/change-requests/features/agent-interface/ticket-tools.js';
import {
  overrideReview,
  ParkedGateMovedError,
} from '../../src/change-requests/features/override-review.js';
import { getLogger } from '../../src/logger.js';
import { getApprovalService } from '../../src/platform/core/agent-approvals/ApprovalService.js';
import { approvalExecutors } from '../../src/platform/core/agent-approvals/executors.js';
import type { FakePriorOutputReader } from '../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import { worktreeKey } from '../../src/shared/core/ports/__fakes__/store.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import { getWorkflowEngine } from '../../src/shared/core/ports/WorkflowEngine.port.js';
import {
  installProjectedInputUpdates,
  installProjectedScenario,
  projectedInputsOf,
  setProjectedControlFixture,
} from '../_helpers/cr-state-controls.js';
import { placeFixtureAttempts } from '../_helpers/projected-cr-fixture.js';
import { finishStepsBefore } from '../_helpers/redo.js';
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
const REASON = 'The operator asked me to move this change request on.';

type TicketToolName = keyof typeof CR_TICKET_TOOL_INPUTS;

interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
}

function json(result: ToolResult): Record<string, unknown> {
  const [part] = result.content;
  return JSON.parse(part?.text ?? '{}') as Record<string, unknown>;
}

// The lines logged under `msg` by the spied logger method, each with its logger's bindings (a
// `crLogger` child's `changeRequestId`) merged into the object it logged.
function logLines(
  spy: { mock: { calls: unknown[][]; contexts: unknown[] } },
  msg: string,
): Record<string, unknown>[] {
  return spy.mock.calls.flatMap((args, i) => {
    if (args[1] !== msg) return [];
    const context = spy.mock.contexts.at(i) as { bindings?: () => Record<string, unknown> };
    return [{ ...context.bindings?.(), ...(args[0] as Record<string, unknown>) }];
  });
}

describe('the agent interface’s gated ticket, gate and control tools', () => {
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
    await client.connect(transport as unknown as Parameters<Client['connect']>[0]);
    clients.push(client);
    return client;
  }

  async function call(name: TicketToolName, args: Record<string, unknown>): Promise<ToolResult> {
    return (await ops.callTool({ name, arguments: { reason: REASON, ...args } })) as ToolResult;
  }

  // Answered `needs_approval`, with its request stored and pending.
  async function gated(name: TicketToolName, args: Record<string, unknown>): Promise<string> {
    const result = await call(name, args);
    const body = json(result);
    expect(result.isError, JSON.stringify(body)).toBeFalsy();
    actToolResultSchema.parse(body);
    expect(body, JSON.stringify(body)).toMatchObject({
      status: 'needs_approval',
      approveUrl: expect.stringContaining('/approvals/'),
      policy: expect.any(String),
    });
    const requestId = body['requestId'] as string;
    expect(await h.approvals.byId(requestId)).toMatchObject({
      status: 'pending',
      tool: name,
      requestedBy: `system:${opsId}`,
      reason: REASON,
    });
    return requestId;
  }

  // Refused at call time, with the code named; no request filed.
  async function refusedNow(
    name: TicketToolName,
    args: Record<string, unknown>,
    code: string,
  ): Promise<Record<string, unknown>> {
    const result = await call(name, args);
    expect(result.isError, JSON.stringify(json(result))).toBe(true);
    const error = json(result)['error'] as Record<string, unknown>;
    expect(error).toMatchObject({ code });
    expect(await h.approvals.list({ limit: 10 })).toEqual([]);
    return error;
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
  const STALE = { request: { status: 'failed', result: { code: 'stale' } } };

  function inputs(kind: Parameters<typeof projectedInputsOf>[1]) {
    return projectedInputsOf(h.store, kind);
  }

  function agentsOf(type: Parameters<TestHarness['audit']['ofType']>[0]) {
    return h.audit
      .ofType(type)
      .map((e) => (e.payload as { agent?: Record<string, unknown> }).agent);
  }

  const ticket = (id: string) => h.store.interactiveTickets.get(id);
  const verdicts = () => inputs('verdict');
  const overrides = () => inputs('override');

  // The `override.md` files recorded: in Rogo's store, and never in a commit of any worktree
  // (_plans/cr-lands-as-one-commit.md D5 — an override is not a bookkeeping commit any more).
  function overrideFiles(): string[] {
    for (const wt of [...h.store.worktrees.values(), ...h.store.worktreesByPath.values()]) {
      for (const c of wt.commits) {
        const committed = c.paths.filter((p) => p.endsWith(OVERRIDE_MD));
        if (committed.length > 0) throw new Error(`override committed: ${committed.join(', ')}`);
      }
    }
    const paths = new Set<string>();
    for (const revision of h.store.producedDocumentRevisions.values()) {
      if (revision.path.endsWith(OVERRIDE_MD) && revision.content !== '') paths.add(revision.path);
    }
    return [...paths];
  }

  // An approved run cut off after it acted: the claim is left, and recovery asks the effect.
  async function interrupted(requestId: string): Promise<string> {
    const executionId = randomUUID();
    const claimed = await h.approvals.claim(requestId, {
      decidedBy: 'ada@example.com',
      executionId,
      at: new Date(Date.now() - 60 * 60_000),
    });
    expect(claimed?.status).toBe('claimed');
    return executionId;
  }

  // Another workflow run took the change request's place.
  function restartRun(crId: string): void {
    const run = h.store.workflowRuns?.get(`cr-${crId}`);
    if (run === undefined) throw new Error('no run');
    h.store.workflowRuns?.set(`cr-${crId}`, { ...run, runId: `${run.runId}-restarted` });
  }

  // A worktree with a commit on it, as a started change request's has: the redo resets it, and
  // refuses one with no head (NO_WORKTREE).
  function withHead(crId: string): void {
    const cr = h.store.changeRequests.get(crId);
    const worktree = cr && h.store.worktrees.get(worktreeKey(cr.repositoryId, crId));
    if (worktree === undefined) throw new Error('no worktree');
    worktree.headSha ??= 'c'.repeat(40);
  }

  // The redo a gated tool made (the one redo, `CrRecovery.redoFrom`): no input sent to the
  // workflow, its run replaced by generation 1, which starts at `stateKey`.
  function redoneOnce(crId: string, stateKey: string): void {
    expect(inputs('redo')).toEqual([]);
    expect(h.store.terminatedWorkflows?.map((t) => t.workflowId)).toEqual([`cr-${crId}`]);
    expect(h.store.workflowRuns?.get(`cr-${crId}`)).toMatchObject({
      status: 'running',
      generation: 1,
    });
    const position = h.store.crProjections.get(crId)?.state.position;
    expect(position?.phaseStepKey ?? position?.crStepKey).toBe(stateKey);
  }

  // A change request started through the routes, its row forced to `status`, its running workflow
  // carrying the definition the row froze (so a redo index is honoured).
  async function started(status: CrStatus = 'blocked'): Promise<string> {
    const created = await request(h.app).post('/api/dev/change-requests').set(DEV).send({
      repositoryId: TEST_IDS.repositoryId,
      title: 'gated tools',
      requirements: 'r',
    });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;
    const res = await request(h.app).post(`/api/change-requests/${id}/start`).set(DEV);
    expect(res.status).toBe(202);
    const cr = h.store.changeRequests.get(id);
    if (cr === undefined) throw new Error('no CR');
    h.store.changeRequests.set(id, { ...cr, status });

    setProjectedControlFixture(h.store, id, { status });
    finishStepsBefore(h.store, id);
    return id;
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
    vi.restoreAllMocks();
    for (const client of clients.splice(0)) await client.close();
    resetAllPorts();
  });

  describe('a parked phase closer', () => {
    let crId: string;
    const phaseId = 'phase-closer-phase';
    const recordId = 'phase-closer-record';
    const stepKey = 'phase-1--default-phase-5--phase_closer/cycle-1';
    const closer: PhaseCloserBlock = {
      activityRecordId: recordId,
      statusesReadable: true,
      steps: [{ step: 'S7', status: 'blocked', note: 'The hardware is unavailable.' }],
    };
    const gate = {
      stepIndex: 5,
      phaseId,
      producer: 'developer',
      activityRecordIds: [recordId],
      closer,
    };

    function live(value: typeof gate | null): void {
      const state = installProjectedScenario(h.store, crId);
      finishStepsBefore(h.store, crId);
      if (value === null) {
        state.park = null;
        return;
      }
      const key = `phase:${value.phaseId}/default-phase-${String(value.stepIndex)}`;
      if (state.park !== null) state.park.stepKey = key;
      // The closer's attempts, each a record placed in its round (one-cr-store 8.4).
      const original = h.store.activityRecords.get(recordId);
      for (const id of value.activityRecordIds)
        if (original !== undefined && !h.store.activityRecords.has(id))
          h.store.activityRecords.set(id, {
            ...original,
            id,
            createdAt: new Date(original.createdAt.getTime() + 1),
          });
      placeFixtureAttempts(
        h.store,
        state,
        value.activityRecordIds.map((id) => ({ key, recordId: id, cycle: state.park?.cycle ?? 1 })),
      );
    }

    function event(eventType: WorkflowEventType, eventData: Record<string, unknown>): void {
      const at = new Date(Date.now() + 1000);
      h.store.eventLog.push({
        id: randomUUID(),
        eventType,
        changeRequestId: crId,
        correlationId: 'corr-closer',
        occurredAt: at,
        createdAt: at,
        entityType: 'change_request',
        entityId: eventType === 'cr.gate.overridden' ? phaseId : crId,
        eventData,
      });
    }

    beforeEach(async () => {
      crId = await started('implementation');
      const cr = h.store.changeRequests.get(crId);
      if (cr === undefined) throw new Error('no CR');
      await getGitService().createWorktree(
        cr.repositoryId,
        crId,
        crBranch(cr.crNumber, cr.slug),
        'main',
      );
      withHead(crId);
      h.store.implementationPhases.set(phaseId, {
        id: phaseId,
        changeRequestId: crId,
        phaseNumber: 1,
        phaseName: 'P1',
        status: 'blocked',
        description: null,
        commitSha: null,
      });
      const at = new Date();
      const record: ActivityRecordRow = {
        id: recordId,
        changeRequestId: crId,
        phaseId,
        activityType: 'phase_closer',
        agentId: null,
        status: 'blocked',
        attemptNumber: 1,
        maxAttempts: 3,
        inputData: { activityType: 'phase_closer', stepKey },
        outputData: null,
        errorMessage: 'steps blocked: S7',
        correlationId: 'corr-closer',
        deliveredSha: null,
        startedAt: at,
        completedAt: at,
        createdAt: at,
        updatedAt: at,
      };
      h.store.activityRecords.set(recordId, record);
      h.store.activityRecords.set('developer-before-closer', {
        ...record,
        id: 'developer-before-closer',
        activityType: 'developer',
        status: 'success',
        errorMessage: null,
        inputData: {
          activityType: 'developer',
          stepKey: 'phase-1--default-phase-1--developer/cycle-1',
        },
      });
      h.store.changeRequests.set(crId, { ...cr, status: 'blocked' });
      event('cr.blocked', {
        stepIndex: 5,
        activityType: 'phase_closer',
        blockKind: 'error',
        reason: 'steps blocked: S7',
        gate: { phaseId, producer: 'developer', closer },
      });
      live(gate);
    });

    it('binds approval to the closer identity and accepts its blocked steps once', async () => {
      const requestId = await gated('approve', { changeRequestId: crId });
      expect((await h.approvals.byId(requestId))?.facts).toMatchObject({
        target: {
          kind: 'gate',
          stepIndex: 5,
          phaseId,
          producer: 'developer',
          closer,
        },
      });
      expect(await approve(requestId)).toMatchObject(APPROVED_ONCE);
      expect(await approve(requestId)).toMatchObject(NO_OP);
      expect(overrides()).toHaveLength(1);
      expect(overrides()[0]?.args[0]).toMatchObject({
        kind: 'override',
        position: { stepKey: `phase:${phaseId}/default-phase-5` },
      });
      expect(overrideFiles()).toHaveLength(1);
      expect(overrideFiles()[0]).toContain(stepKey);
    });

    it('refuses an explicitly named old closer attempt before filing approval', async () => {
      await refusedNow(
        'approve',
        {
          changeRequestId: crId,
          gate: { stepIndex: 5, phaseId, activityRecordId: 'old-record' },
        },
        'STALE',
      );
      expect(overrides()).toEqual([]);
      expect(overrideFiles()).toEqual([]);
    });

    it('marks a queued approval stale when the closer attempt changes at the same step', async () => {
      const requestId = await gated('approve', { changeRequestId: crId });
      live({
        ...gate,
        closer: { ...closer, activityRecordId: 'new-record' },
        activityRecordIds: ['new-record'],
      });
      expect(await approve(requestId)).toMatchObject(STALE);
      expect(overrides()).toEqual([]);
      expect(overrideFiles()).toEqual([]);
    });

    it('recovers the exact accepted closer from its matching workflow event without sending again', async () => {
      const requestId = await gated('approve', { changeRequestId: crId });
      await interrupted(requestId);
      await overrideReview(crId, REASON, 'ada@example.com', undefined, {
        stepIndex: 5,
        phaseId,
        activityRecordId: recordId,
      });
      event('cr.gate.overridden', {
        stepIndex: 5,
        producer: 'developer',
        by: 'ada@example.com',
        reason: REASON,
        closer,
      });
      live(null);
      expect(await getApprovalService().recover(0)).toBe(1);
      expect(await h.approvals.byId(requestId)).toMatchObject({
        status: 'approved',
        result: { code: 'done' },
      });
      expect(overrides()).toHaveLength(1);
    });

    it('does not mistake another closer override event for this acceptance', async () => {
      const requestId = await gated('approve', { changeRequestId: crId });
      const executionId = await interrupted(requestId);
      const executor = approvalExecutors().get('approve');
      const stored = await h.approvals.byId(requestId);
      if (executor === undefined || stored === null) throw new Error('no executor');
      event('cr.gate.overridden', {
        stepIndex: 5,
        phaseId,
        producer: 'developer',
        by: 'ada@example.com',
        reason: 'Another closer',
        closer: { ...closer, activityRecordId: 'another-record' },
      });
      live(null);
      expect(await executor.effectOf({ request: stored, executionId, approvedBy: 'ada' })).toEqual({
        status: 'not_done',
      });
    });

    it.each([
      'new closer',
      'no parked gate',
    ] as const)('does not infer acceptance from a recorded old file and %s without the matching event', async (next) => {
      const requestId = await gated('approve', { changeRequestId: crId });
      const executionId = await interrupted(requestId);
      const executor = approvalExecutors().get('approve');
      const stored = await h.approvals.byId(requestId);
      const cr = h.store.changeRequests.get(crId);
      if (executor === undefined || stored === null || cr === undefined)
        throw new Error('no execution');
      const git = getGitService();
      const worktree = await git.resolveWorktreePath(cr.repositoryId, cr.id);
      // Recorded before the signal, as an override records it: the store and the worktree.
      await getCrDocumentRetention().write({
        changeRequestId: cr.id,
        activityRecordId: null,
        worktreePath: worktree,
        path: stepFileRel(cr.crNumber, cr.slug, stepKey, OVERRIDE_MD),
        content: `# Blocked steps accepted\n\n- closer activity record: ${recordId}\n`,
      });
      live(
        next === 'new closer'
          ? {
              ...gate,
              closer: { ...closer, activityRecordId: 'new-record' },
              activityRecordIds: ['new-record'],
            }
          : null,
      );
      expect(await executor.effectOf({ request: stored, executionId, approvedBy: 'ada' })).toEqual({
        status: 'not_done',
      });
      expect(overrides()).toEqual([]);
    });

    it('does not recover a recorded acceptance while the live status query is unavailable', async () => {
      const requestId = await gated('approve', { changeRequestId: crId });
      const executionId = await interrupted(requestId);
      const executor = approvalExecutors().get('approve');
      const stored = await h.approvals.byId(requestId);
      if (executor === undefined || stored === null) throw new Error('no executor');
      await overrideReview(crId, REASON, 'ada@example.com', undefined, {
        stepIndex: 5,
        phaseId,
        activityRecordId: recordId,
      });
      vi.spyOn(getWorkflowEngine(), 'query').mockRejectedValue(new Error('worker unavailable'));
      expect(await executor.effectOf({ request: stored, executionId, approvedBy: 'ada' })).toEqual({
        status: 'not_done',
      });
      expect(overrides()).toHaveLength(1);
    });

    it.each([
      'worktree-only',
      'wrong attempt',
    ] as const)('does not recover an %s acceptance file', async (kind) => {
      const requestId = await gated('approve', { changeRequestId: crId });
      const executionId = await interrupted(requestId);
      const executor = approvalExecutors().get('approve');
      const stored = await h.approvals.byId(requestId);
      const cr = h.store.changeRequests.get(crId);
      if (executor === undefined || stored === null || cr === undefined)
        throw new Error('no execution');
      const git = getGitService();
      const worktree = await git.resolveWorktreePath(cr.repositoryId, cr.id);
      const content = `# Blocked steps accepted\n\n- closer activity record: ${kind === 'wrong attempt' ? 'old-record' : recordId}\n`;
      const path = stepFileRel(cr.crNumber, cr.slug, stepKey, OVERRIDE_MD);
      // An earlier attempt's acceptance is recorded in the store; the other is a file only.
      await (kind === 'wrong attempt'
        ? getCrDocumentRetention().write({
            changeRequestId: cr.id,
            activityRecordId: null,
            worktreePath: worktree,
            path,
            content,
          })
        : git.writeFile(worktree, path, content));
      live(null);
      expect(await executor.effectOf({ request: stored, executionId, approvedBy: 'ada' })).toEqual({
        status: 'not_done',
      });
      expect(overrides()).toEqual([]);
    });

    it('rejects the blocked steps by redoing the developer, never overriding the closer', async () => {
      const requestId = await gated('reject', {
        changeRequestId: crId,
        comments: 'Finish S7 with the available hardware.',
      });
      expect((await h.approvals.byId(requestId))?.facts).toMatchObject({
        target: {
          kind: 'gate',
          producer: 'developer',
          closer,
        },
      });
      expect(await approve(requestId)).toMatchObject(APPROVED_ONCE);
      redoneOnce(crId, `phase:${phaseId}/default-phase-1`);
      const [redo] = await getRedoRequests().list(crId);
      expect(redo).toMatchObject({ stepIndex: 1, phaseId });
      // Redo targets the developer gate's prefix, covering its producer and validators.
      expect(redo?.stepKey).toBe('phase-1--default-phase-1--');
      expect(overrides()).toEqual([]);
    });
  });

  // ── tickets ───────────────────────────────────────────────────────────────

  describe('tickets', () => {
    let crId: string;

    beforeEach(async () => {
      crId = (await seedChangeRequest(h, { title: 'A person owes it', status: 'blocked' })).id;
    });

    // A pending ticket of `activityType` on the CR, with its waiting record.
    async function ticketOf(
      activityType: string,
      kind: InteractiveTicketRow['kind'] = 'human',
    ): Promise<string> {
      const row = h.store.changeRequests.get(crId);
      if (row === undefined) throw new Error('no CR');
      const branch = crBranch(row.crNumber, row.slug);
      const worktree = `/fake/repos/${row.repositoryId}/worktrees/cr-${crId}`;
      if (!h.store.worktreesByPath.has(worktree)) {
        await getGitService().createWorktree(row.repositoryId, crId, branch, 'main');
      }
      const recordId = randomUUID();
      const ticketId = randomUUID();
      const now = new Date();
      h.store.interactiveTickets.set(ticketId, {
        id: ticketId,
        changeRequestId: crId,
        phaseId: null,
        activityType,
        activityRecordId: recordId,
        kind,
        status: 'pending',
        outcome: null,
        comments: null,
        crNumber: row.crNumber,
        crSlug: row.slug,
        repositoryId: row.repositoryId,
        worktreePath: worktree,
        branch,
        stepKey: `default-cr-5--${activityType}/cycle-1`,
        promptSeed: null,
        priorComments: [],
        assigneeUserId: null,
        correlationId: 'corr-1',
        createdAt: now,
        resolvedAt: null,
        resolvedByUserId: null,
      });
      h.store.activityRecords.set(recordId, {
        id: recordId,
        changeRequestId: crId,
        phaseId: null,
        activityType,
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
      installProjectedScenario(h.store, crId);
      return ticketId;
    }

    it('approve on a review ticket: nothing until approved, then delivered once', async () => {
      const ticketId = await ticketOf('cr_reviewer');
      const requestId = await gated('approve', { changeRequestId: crId });
      expect((await h.approvals.byId(requestId))?.facts).toMatchObject({
        target: { kind: 'ticket', ticketId, activityType: 'cr_reviewer' },
      });
      expect(ticket(ticketId)?.status).toBe('pending');
      expect(verdicts()).toEqual([]);
      expect(agentsOf('cr.reconcile_requested')).toEqual([]);

      expect(await approve(requestId)).toMatchObject(APPROVED_ONCE);
      expect(ticket(ticketId)).toMatchObject({ status: 'resolved', outcome: 'approved' });
      expect(await approve(requestId)).toMatchObject(NO_OP);
      expect(verdicts()).toHaveLength(1);
      expect(agentsOf('cr.reconcile_requested')).toEqual([
        expect.objectContaining({
          tool: 'approve',
          decision: 'approval',
          requestedBy: `system:${opsId}`,
          approvedBy: 'ada@example.com',
          requestId,
        }),
      ]);
    });

    it('reject on a ticket needs comments; with them, it is rejected once on approval', async () => {
      const ticketId = await ticketOf('cr_reviewer');
      await refusedNow('reject', { changeRequestId: crId, ticketId }, 'BAD_REQUEST');

      const requestId = await gated('reject', {
        changeRequestId: crId,
        ticketId,
        comments: 'The migration drops a column still read.',
      });
      expect(ticket(ticketId)?.status).toBe('pending');
      expect(await approve(requestId)).toMatchObject(APPROVED_ONCE);
      expect(await approve(requestId)).toMatchObject(NO_OP);
      expect(ticket(ticketId)).toMatchObject({ status: 'resolved', outcome: 'rejected' });
      expect(verdicts()).toHaveLength(1);
    });

    it('answer_ticket marks a task done once; a review is not answered', async () => {
      const review = await ticketOf('cr_reviewer');
      await refusedNow('answer_ticket', { changeRequestId: crId, ticketId: review }, 'NOT_A_TASK');
      h.store.interactiveTickets.delete(review);

      const task = await ticketOf('phase_planner');
      const requestId = await gated('answer_ticket', {
        changeRequestId: crId,
        comments: 'Split into two phases.',
      });
      expect(ticket(task)?.status).toBe('pending');
      expect(await approve(requestId)).toMatchObject(APPROVED_ONCE);
      expect(await approve(requestId)).toMatchObject(NO_OP);
      expect(ticket(task)).toMatchObject({ status: 'resolved', outcome: 'completed' });
      expect(verdicts()).toHaveLength(1);
    });

    // 05-asking-the-person: a person answers the agent's question on the CR page, never a bot.
    it('every ticket tool refuses a run’s ask, at once, with nothing filed', async () => {
      const ask = await ticketOf('solution_architect', 'ask');
      for (const name of ['answer_ticket', 'approve', 'reject'] as const) {
        const error = await refusedNow(
          name,
          { changeRequestId: crId, ticketId: ask, comments: 'Use the old table.' },
          'ASK_TICKET',
        );
        expect(String(error['message'])).toContain('answer it with answer_ask');
      }
      expect(ticket(ask)?.status).toBe('pending');
    });

    it('the same execution id twice delivers once: the repeat is reused', async () => {
      const ticketId = await ticketOf('cr_reviewer');
      const requestId = await gated('approve', { changeRequestId: crId, ticketId });
      const stored = await h.approvals.byId(requestId);
      if (stored === null) throw new Error('no request');
      const executor = approvalExecutors().get('approve');
      if (executor === undefined) throw new Error('no executor');
      const execution = { request: stored, executionId: 'exec-1', approvedBy: 'ada@example.com' };

      expect(await executor.run(execution, EVERYONE)).toMatchObject({ status: 'done' });
      expect(await executor.run(execution, EVERYONE)).toMatchObject({ status: 'reused' });
      expect(verdicts()).toHaveLength(1);
      expect(await executor.effectOf(execution)).toMatchObject({ status: 'done' });
      expect(await executor.effectOf({ ...execution, executionId: 'exec-2' })).toEqual({
        status: 'not_done',
      });
    });

    it('stale: another workflow run took its place before the approve', async () => {
      crId = await started('blocked');
      const ticketId = await ticketOf('cr_reviewer');
      const requestId = await gated('approve', { changeRequestId: crId, ticketId });
      restartRun(crId);
      expect(await approve(requestId)).toMatchObject(STALE);
      expect(ticket(ticketId)?.status).toBe('pending');
      expect(verdicts()).toEqual([]);
    });

    it('a hosted session’s ticket is not approved: the link, or cancel_session once', async () => {
      const ticketId = await ticketOf('solution_architect', 'auto_session');
      await refusedNow('approve', { changeRequestId: crId }, 'SESSION_TICKET');
      await refusedNow(
        'cancel_session',
        { changeRequestId: crId, ticketId: randomUUID() },
        'NOT_FOUND',
      );

      const requestId = await gated('cancel_session', { changeRequestId: crId, ticketId });
      expect(h.agentSessions.cancelled).toEqual([]);
      expect(await approve(requestId)).toMatchObject(APPROVED_ONCE);
      expect(await approve(requestId)).toMatchObject(NO_OP);
      expect(h.agentSessions.cancelled).toEqual([ticketId]);
      expect(ticket(ticketId)?.status).toBe('pending');
    });

    it('a database error reading the ticket is not a 404: logged with the CR and surfaced as an error', async () => {
      const ticketId = await ticketOf('solution_architect', 'auto_session');
      const error = vi.spyOn(getLogger(), 'error');
      const read = vi
        .spyOn(getInteractiveTicketService(), 'findById')
        .mockRejectedValueOnce(new Error('connection terminated unexpectedly'));
      try {
        const refusal = await refusedNow(
          'cancel_session',
          { changeRequestId: crId, ticketId },
          'INTERNAL',
        );
        expect(refusal).toMatchObject({ status: 500 });
        expect(logLines(error, 'agent_interface.ticket_read_failed')).toEqual([
          expect.objectContaining({
            changeRequestId: crId,
            tool: 'cancel_session',
            ticketId,
            err: expect.objectContaining({ message: 'connection terminated unexpectedly' }),
          }),
        ]);
        // The server's own failure line, at error (run-logging 14.1), names the change request
        // the call was about.
        expect(logLines(error, 'agent_interface.failed')).toEqual([
          expect.objectContaining({ changeRequestId: crId, tool: 'cancel_session' }),
        ]);
      } finally {
        read.mockRestore();
        error.mockRestore();
      }
    });

    it('cancel_session refuses a person’s review ticket', async () => {
      const ticketId = await ticketOf('cr_reviewer');
      await refusedNow('cancel_session', { changeRequestId: crId, ticketId }, 'NO_SESSION');
    });

    it('nothing to approve: refused at once, no request', async () => {
      const moving = await seedChangeRequest(h, { title: 'Moving', status: 'design' });
      await refusedNow('approve', { changeRequestId: moving.id }, 'CR_NOT_CONTROLLABLE');
    });
  });

  // ── the parked review gate ────────────────────────────────────────────────

  describe('a review gate parked after its cycles ran out', () => {
    let crId: string;
    let clock = 0;
    const tick = () => {
      clock += 1000;
      return new Date(clock);
    };

    function event(eventType: WorkflowEventType, eventData: Record<string, unknown>): void {
      const at = tick();
      h.store.eventLog.push({
        id: randomUUID(),
        eventType,
        changeRequestId: crId,
        correlationId: 'corr-1',
        occurredAt: at,
        entityType: 'change_request',
        entityId: crId,
        eventData,
        createdAt: at,
      });
    }

    function record(
      id: string,
      activityType: string,
      cycle: number,
      decision?: 'rejected',
    ): ActivityRecordRow {
      const at = tick();
      const row: ActivityRecordRow = {
        id,
        changeRequestId: crId,
        phaseId: null,
        activityType,
        agentId: null,
        status: 'success',
        attemptNumber: 1,
        maxAttempts: 3,
        inputData: {
          activityType,
          stepKey: `default-cr-3--${activityType}/cycle-${String(cycle)}`,
          parameters: { cycle },
        },
        outputData: decision === undefined ? null : { decision },
        errorMessage: null,
        deliveryError: null,
        correlationId: 'corr-1',
        deliveredSha: null,
        startedAt: at,
        completedAt: at,
        createdAt: at,
        updatedAt: at,
      };
      h.store.activityRecords.set(id, row);
      return row;
    }

    const GATE = {
      stepIndex: 3,
      phaseId: null,
      producer: 'solution_architect',
      activityRecordIds: ['rec-l2-1', 'rec-sa-2', 'rec-l2-2'],
    };

    function live(gate: typeof GATE | null): void {
      const state = installProjectedScenario(h.store, crId);
      if (gate === null) {
        state.park = null;
        return;
      }
      const key = `cr/default-cr-${String(gate.stepIndex)}`;
      if (state.park !== null) state.park.stepKey = key;
      // The gate's attempts, placed in its round (one-cr-store 8.4).
      placeFixtureAttempts(
        h.store,
        state,
        gate.activityRecordIds.map((id) => ({ key, recordId: id, cycle: state.park?.cycle ?? 1 })),
      );
      state.position.crStepKey = key;
      state.position.crStepIndex = gate.stepIndex;
      finishStepsBefore(h.store, crId);
    }

    beforeEach(async () => {
      crId = await started('design');
      const cr = h.store.changeRequests.get(crId);
      if (cr === undefined) throw new Error('no CR');
      const branch = crBranch(cr.crNumber, cr.slug);
      await getGitService().createWorktree(cr.repositoryId, crId, branch, 'main');
      withHead(crId);
      record('rec-l2-1', 'design_review_l2', 1, 'rejected');
      record('rec-sa-2', 'solution_architect', 2);
      record('rec-l2-2', 'design_review_l2', 2, 'rejected');
      event('cr.gate.max_cycles', {
        producer: 'solution_architect',
        validators: ['design_review_l2'],
        accumulated: [],
        passed: false,
        mustFixOutstanding: true,
      });
      const at = tick();
      h.store.changeRequests.set(crId, { ...cr, status: 'blocked', updatedAt: at });
      event('cr.state.changed', {
        fromStatus: 'design',
        toStatus: 'blocked',
        reason: 'step 3 blocked: gate cycle: 2 cycles exhausted with must-fix comments outstanding',
      });
      event('cr.blocked', {
        stepIndex: 3,
        activityType: null,
        blockKind: 'error',
        reason: 'gate cycle: 2 cycles exhausted with must-fix comments outstanding',
        gate: { phaseId: null, producer: 'solution_architect' },
      });
      live(GATE);
    });

    it('approve: the gate is overridden once on approval, with the expected gate checked', async () => {
      const requestId = await gated('approve', { changeRequestId: crId });
      expect((await h.approvals.byId(requestId))?.facts).toMatchObject({
        target: { kind: 'gate', stepIndex: 3, phaseId: null, producer: 'solution_architect' },
      });
      expect(overrides()).toEqual([]);
      expect(overrideFiles()).toEqual([]);

      expect(await approve(requestId)).toMatchObject(APPROVED_ONCE);
      expect(await approve(requestId)).toMatchObject(NO_OP);
      expect(overrides()).toHaveLength(1);
      expect(overrides()[0]?.args[0]).toMatchObject({
        kind: 'override',
        position: { stepKey: 'cr/default-cr-3' },
      });
      expect(overrideFiles()).toHaveLength(1);
      expect(agentsOf('cr.control_requested')).toEqual([
        expect.objectContaining({ tool: 'approve', decision: 'approval', requestId }),
      ]);
    });

    it('approve on a gate that moved is STALE, nothing overridden', async () => {
      const requestId = await gated('approve', {
        changeRequestId: crId,
        gate: { stepIndex: 3, phaseId: null },
      });
      setProjectedControlFixture(h.store, crId, {
        status: 'blocked',
        stepIndex: 5,
        cycle: 1,
        activityType: 'detailed_design_review_l2',
        park: { kind: 'exhausted', reason: 'The detailed design needs revision.' },
      });
      expect(await approve(requestId)).toMatchObject(STALE);
      expect(overrides()).toEqual([]);
      expect(overrideFiles()).toEqual([]);
    });

    it('recovery: an override already made (files recorded, the run went on) is done, not sent again', async () => {
      const requestId = await gated('approve', { changeRequestId: crId });
      await interrupted(requestId);
      // The cut-off run's effect: recorded and signalled; the run then left the gate.
      await overrideReview(crId, REASON, 'ada@example.com', undefined, {
        stepIndex: 3,
        phaseId: null,
      });
      live(null);
      expect(overrideFiles()).toHaveLength(1);

      expect(await getApprovalService().recover(0)).toBe(1);
      expect(await h.approvals.byId(requestId)).toMatchObject({
        status: 'approved',
        result: { code: 'done' },
      });
      expect(overrides()).toHaveLength(1);
    });

    it('recovery: no override made yet runs it once; files without the signal run it again', async () => {
      const requestId = await gated('approve', { changeRequestId: crId });
      const executionId = await interrupted(requestId);
      const executor = approvalExecutors().get('approve');
      const stored = await h.approvals.byId(requestId);
      if (executor === undefined || stored === null) throw new Error('no executor');
      expect(await executor.effectOf({ request: stored, executionId, approvedBy: 'ada' })).toEqual({
        status: 'not_done',
      });

      expect(await getApprovalService().recover(0)).toBe(1);
      expect(await h.approvals.byId(requestId)).toMatchObject({ status: 'approved' });
      expect(overrides()).toHaveLength(1);
      // Recorded and still parked there (the signal never landed): not done.
      expect(await executor.effectOf({ request: stored, executionId, approvedBy: 'ada' })).toEqual({
        status: 'not_done',
      });
    });

    it('approve naming a gate it is not parked on is refused at once', async () => {
      await refusedNow(
        'approve',
        { changeRequestId: crId, gate: { stepIndex: 7, phaseId: null } },
        'STALE',
      );
    });

    it('overrideReview with an expected gate that moved refuses STALE, nothing signalled', async () => {
      await expect(
        overrideReview(crId, 'why', 'ada@example.com', undefined, { stepIndex: 5, phaseId: null }),
      ).rejects.toBeInstanceOf(ParkedGateMovedError);
      expect(overrides()).toEqual([]);
      expect(overrideFiles()).toEqual([]);
      // The person's route names no gate and is unchanged.
      const res = await request(h.app)
        .post(`/api/change-requests/${crId}/override-review`)
        .set(PERSON)
        .send({ reason: 'the reviewer was wrong' });
      expect(res.status, JSON.stringify(res.body)).toBe(202);
      expect(overrides()).toHaveLength(1);
    });

    it('reject: redone from the producer once on approval; it never sends an override', async () => {
      const requestId = await gated('reject', {
        changeRequestId: crId,
        comments: 'Keep the ledger append-only.',
      });
      expect((await h.approvals.byId(requestId))?.facts).toMatchObject({
        target: { kind: 'gate', producer: 'solution_architect' },
        previewToken: expect.any(String),
      });
      expect(inputs('redo')).toEqual([]);

      expect(await approve(requestId)).toMatchObject(APPROVED_ONCE);
      expect(await approve(requestId)).toMatchObject(NO_OP);
      redoneOnce(crId, 'cr/default-cr-2');
      expect(overrides()).toEqual([]);
      expect(overrideFiles()).toEqual([]);
      const [redo] = await getRedoRequests().list(crId);
      expect(redo).toMatchObject({
        executionId: (await h.approvals.byId(requestId))?.executionId,
        instructions: 'Keep the ledger append-only.',
        requestedBy: `system:${opsId}`,
      });
      expect(agentsOf('cr.control_requested')).toEqual([]);
    });
  });

  // ── redo_from_step ────────────────────────────────────────────────────────

  describe('redo_from_step', () => {
    let crId: string;

    beforeEach(async () => {
      crId = await started('blocked');
    });

    it('nothing until approved; then one redo bound to its preview', async () => {
      const requestId = await gated('redo_from_step', {
        changeRequestId: crId,
        activityType: 'design_triage',
        instructions: 'Look at the importer too.',
      });
      expect((await h.approvals.byId(requestId))?.facts).toMatchObject({
        activityType: 'design_triage',
        redoTarget: { stepIndex: 1 },
        previewToken: expect.any(String),
      });
      expect(inputs('redo')).toEqual([]);
      expect(await getRedoRequests().list(crId)).toEqual([]);

      expect(await approve(requestId)).toMatchObject(APPROVED_ONCE);
      expect(await approve(requestId)).toMatchObject(NO_OP);
      redoneOnce(crId, 'cr/default-cr-1');
      const rows = await getRedoRequests().list(crId);
      expect(rows.map((r) => [r.stepIndex, r.instructions, r.requestedBy])).toEqual([
        [1, 'Look at the importer too.', `system:${opsId}`],
      ]);
      expect(agentsOf('cr.redo_requested')).toEqual([
        expect.objectContaining({ tool: 'redo_from_step', decision: 'approval', requestId }),
      ]);
    });

    // cr-assist-tool-limits 6.2: what the redo drops of finished work, read in `gather` from its
    // preview, is in the facts (the fingerprint covers it) and on the card.
    it('the card names the commits it drops, from the facts gathered', async () => {
      vi.spyOn(getGitService(), 'logRange').mockResolvedValue({
        count: 2,
        commits: [
          { sha: 'a'.repeat(40), subject: 'round 2 fixes' },
          { sha: 'b'.repeat(40), subject: 'the design' },
        ],
      });
      const requestId = await gated('redo_from_step', {
        changeRequestId: crId,
        activityType: 'design_triage',
      });
      const filed = await h.approvals.byId(requestId);
      const drops = filed?.facts['drops'];
      expect(drops).toEqual(
        expect.stringContaining('drops 2 commits (aaaaaaa round 2 fixes; bbbbbbb the design)'),
      );
      if (filed == null) throw new Error('not filed');
      expect(TICKET_TOOLS.redo_from_step.executor.describe(filed)).toBe(
        `Redo change request ${crId} from design_triage. ${String(drops)} Approved, it files a redo request, which its workflow runs.`,
      );
    });

    it('nothing finished dropped: `drops` null, the card as before', async () => {
      vi.spyOn(getGitService(), 'logRange').mockResolvedValue({ count: 0, commits: [] });
      const requestId = await gated('redo_from_step', {
        changeRequestId: crId,
        activityType: 'design_triage',
      });
      const filed = await h.approvals.byId(requestId);
      if (filed == null) throw new Error('not filed');
      expect(filed.facts['drops']).toBeNull();
      expect(TICKET_TOOLS.redo_from_step.executor.describe(filed)).toBe(
        `Redo change request ${crId} from design_triage. Approved, it files a redo request, which its workflow runs.`,
      );
    });

    it('a preview token that is not today’s is refused PREVIEW_CHANGED at once', async () => {
      await refusedNow(
        'redo_from_step',
        { changeRequestId: crId, activityType: 'design_triage', previewToken: 'old' },
        'PREVIEW_CHANGED',
      );
    });

    it('stale: what it replaces moved before the approve', async () => {
      const requestId = await gated('redo_from_step', {
        changeRequestId: crId,
        activityType: 'design_triage',
      });
      restartRun(crId);
      expect(await approve(requestId)).toMatchObject(STALE);
      expect(inputs('redo')).toEqual([]);
    });
  });

  // ── design_review_verdict ─────────────────────────────────────────────────

  describe('design_review_verdict', () => {
    let crId: string;
    const ticketId = randomUUID();
    const REVIEW_RECORD = 'record-design-review';
    const PAYLOAD = {
      depth: 'full',
      components: [{ name: 'ImportScheduler', satisfies: ['R1'] }],
      verification: [
        { requirementId: 'R1', method: 'test', shape: 'example', strategy: 'poll under load' },
      ],
      notAddressed: [],
      derivedRequirements: [],
      alternatives: [
        { id: 'a0', title: 'Do nothing', isDoNothing: true, whyRejected: ['slow'] },
        { id: 'a1', title: 'Poll', isDoNothing: false, whyRejected: ['chosen'] },
      ],
      openQuestions: [],
    };
    const DOCS = { 'design.md': '## Context\n\nNightly.\n\n## Approach\n\nPoll.\n' };

    function seedRecord(over: Partial<ActivityRecordRow> & { id: string }): void {
      const now = new Date();
      h.store.activityRecords.set(over.id, {
        changeRequestId: crId,
        phaseId: null,
        activityType: 'solution_architect',
        agentId: null,
        status: 'completed',
        attemptNumber: 1,
        maxAttempts: 3,
        inputData: null,
        outputData: null,
        errorMessage: null,
        correlationId: 'corr-dr',
        startedAt: now,
        completedAt: now,
        createdAt: now,
        updatedAt: now,
        ...over,
      });
    }

    beforeEach(async () => {
      crId = (await seedChangeRequest(h, { title: 'Design under review', status: 'blocked' })).id;
      const row = h.store.changeRequests.get(crId);
      if (row === undefined) throw new Error('no CR');
      const branch = crBranch(row.crNumber, row.slug);
      const worktree = `/fake/repos/${row.repositoryId}/worktrees/cr-${crId}`;
      await getGitService().createWorktree(row.repositoryId, crId, branch, 'main');
      seedRecord({
        id: 'record-design-1',
        createdAt: new Date(1000),
        outputData: { shape: 'structured', payload: PAYLOAD, renderedDocuments: DOCS },
      });
      seedRecord({
        id: REVIEW_RECORD,
        inputData: { parameters: { cycle: 1 } },
        activityType: 'design_review_l1',
        status: 'in_progress',
        createdAt: new Date(3000),
        outputData: { shape: 'human_task', summary: 'Waiting on human verdict' },
      });
      h.store.interactiveTickets.set(ticketId, {
        id: ticketId,
        changeRequestId: crId,
        phaseId: null,
        activityType: 'design_review_l1',
        activityRecordId: REVIEW_RECORD,
        kind: 'human',
        status: 'pending',
        outcome: null,
        comments: null,
        crNumber: row.crNumber,
        crSlug: row.slug,
        repositoryId: row.repositoryId,
        worktreePath: worktree,
        branch,
        promptSeed: null,
        priorComments: [],
        stepKey: 'default-cr-3--design_review_l1/cycle-1',
        assigneeUserId: null,
        correlationId: 'corr-dr',
        createdAt: new Date(),
        resolvedAt: null,
        resolvedByUserId: null,
      });
      installProjectedScenario(h.store, crId);
      const reader = getPriorOutputReader() as FakePriorOutputReader;
      reader.set(crId, 'design_triage', { shape: 'structured', depth: 'full', payload: {} });
      reader.set(crId, 'solution_architect', {
        shape: 'structured',
        payload: PAYLOAD,
        renderedDocuments: DOCS,
      });
      const activity = h.store.activities.get('design_review_l1');
      if (!activity) throw new Error('harness has no design_review_l1');
      activity.structuredContract = 'design_review@1';
      activity.role = 'reviewer';
      activity.contextRequirements = [
        { kind: 'prior_output', activity_type: 'design_triage' },
        { kind: 'prior_output', activity_type: 'solution_architect' },
      ] as unknown as Record<string, unknown>;
    });

    it('nothing until approved; then the verdict is delivered once', async () => {
      const verdict = { verdict: 'approve', revisionId: 1 };
      const requestId = await gated('design_review_verdict', {
        changeRequestId: crId,
        ticketId,
        verdict,
      });
      expect((await h.approvals.byId(requestId))?.facts).toMatchObject({ ticketId, revisionId: 1 });
      expect(h.store.interactiveTickets.get(ticketId)?.status).toBe('pending');
      expect(inputs('verdict')).toEqual([]);

      const approved = await approve(requestId);
      expect(approved, JSON.stringify(approved)).toMatchObject(APPROVED_ONCE);
      expect(await approve(requestId)).toMatchObject(NO_OP);
      expect(h.store.interactiveTickets.get(ticketId)).toMatchObject({
        status: 'resolved',
        outcome: 'approved',
      });
      expect(inputs('verdict')).toHaveLength(1);
    });

    it('approve or reject on a design review ticket points to design_review_verdict', async () => {
      for (const tool of ['approve', 'reject'] as const) {
        const error = await refusedNow(
          tool,
          { changeRequestId: crId, ticketId, comments: 'no' },
          'DESIGN_REVIEW_TICKET',
        );
        expect(error['message']).toContain('design_review_verdict');
      }
      expect(h.store.interactiveTickets.get(ticketId)?.status).toBe('pending');
    });

    it('a verdict on a revision that is not under review is refused at once', async () => {
      await refusedNow(
        'design_review_verdict',
        { changeRequestId: crId, ticketId, verdict: { verdict: 'approve', revisionId: 2 } },
        'STALE_REVISION',
      );
    });
  });

  // ── control ───────────────────────────────────────────────────────────────

  describe('pause_cr, cancel_cr, restart_cr', () => {
    let crId: string;

    beforeEach(async () => {
      crId = await started('design');
    });

    it('pause_cr: nothing until approved, then one pause signal', async () => {
      const requestId = await gated('pause_cr', { changeRequestId: crId });
      expect(inputs('pause')).toEqual([]);
      expect(await approve(requestId)).toMatchObject(APPROVED_ONCE);
      expect(await approve(requestId)).toMatchObject(NO_OP);
      expect(inputs('pause')).toHaveLength(1);
      expect(agentsOf('cr.control_requested')).toEqual([
        expect.objectContaining({ tool: 'pause_cr', decision: 'approval', requestId }),
      ]);
    });

    it('cancel_cr: nothing until approved, then the workflow is cancelled once', async () => {
      const requestId = await gated('cancel_cr', { changeRequestId: crId });
      expect(h.store.cancelledWorkflows.has(`cr-${crId}`)).toBe(false);
      expect(await approve(requestId)).toMatchObject(APPROVED_ONCE);
      expect(await approve(requestId)).toMatchObject(NO_OP);
      expect(inputs('cancel')).toHaveLength(1);
      expect(h.store.cancelledWorkflows.has(`cr-${crId}`)).toBe(false);
      expect(h.audit.ofType('cr.control_requested')).toHaveLength(1);
    });

    it('stale: another run took its place before the approve', async () => {
      const requestId = await gated('cancel_cr', { changeRequestId: crId });
      restartRun(crId);
      expect(await approve(requestId)).toMatchObject(STALE);
      expect(h.store.cancelledWorkflows.has(`cr-${crId}`)).toBe(false);
    });

    it('a closed change request is refused at once', async () => {
      const cr = h.store.changeRequests.get(crId);
      if (cr === undefined) throw new Error('no CR');
      h.store.changeRequests.set(crId, { ...cr, status: 'completed' });
      await refusedNow('pause_cr', { changeRequestId: crId }, 'CR_NOT_CONTROLLABLE');
    });

    it('restart_cr: redone from the first step once on approval', async () => {
      const first = h.store.crDefinitions.get(crId)?.cr.steps[0];
      const requestId = await gated('restart_cr', { changeRequestId: crId });
      expect(h.store.terminatedWorkflows ?? []).toEqual([]);
      expect(await approve(requestId)).toMatchObject(APPROVED_ONCE);
      expect(await approve(requestId)).toMatchObject(NO_OP);
      redoneOnce(crId, `cr/default-cr-${String(first?.stepIndex)}`);
    });

    it('restart_cr: the card names what the restart drops (6.2)', async () => {
      vi.spyOn(getGitService(), 'logRange').mockResolvedValue({
        count: 1,
        commits: [{ sha: 'c'.repeat(40), subject: 'the build' }],
      });
      const requestId = await gated('restart_cr', { changeRequestId: crId });
      const filed = await h.approvals.byId(requestId);
      const drops = filed?.facts['drops'];
      expect(drops).toEqual(expect.stringContaining('drops 1 commit (ccccccc the build)'));
      if (filed == null) throw new Error('not filed');
      expect(TICKET_TOOLS.restart_cr.executor.describe(filed)).toBe(
        `Restart change request ${crId}: redo it from its first step. ${String(drops)} Approved, it files a redo request, which its workflow runs.`,
      );
    });

    it('restart_cr: one stranded on an older workflow version starts again, its intake kept', async () => {
      // Stranded: no state record; its branch base recorded, as every start records it.
      h.store.crProjections.delete(crId);
      const cr = h.store.changeRequests.get(crId);
      const base = cr && h.store.worktrees.get(worktreeKey(cr.repositoryId, crId))?.originBase;
      if (cr === undefined || base === undefined) throw new Error('no CR or worktree');
      h.store.changeRequests.set(crId, { ...cr, baseSha: base });
      h.store.shaTrees.set(base, new Map());

      const requestId = await gated('restart_cr', { changeRequestId: crId });
      expect(h.store.terminatedWorkflows ?? []).toEqual([]);
      expect(await approve(requestId)).toMatchObject(APPROVED_ONCE);
      expect(await approve(requestId)).toMatchObject(NO_OP);
      expect(h.store.terminatedWorkflows?.map((t) => t.workflowId)).toEqual([`cr-${crId}`]);
      expect(h.store.crProjections.has(crId)).toBe(true);
      expect(inputs('redo')).toEqual([]);
    });

    it('restart_cr: one that ended failed starts again in generation 1 once on approval', async () => {
      setProjectedControlFixture(h.store, crId, { status: 'failed' });
      const run = h.store.workflowRuns?.get(`cr-${crId}`);
      if (run === undefined) throw new Error('no run');
      run.status = 'failed';
      const failedIn = run.runId;

      const requestId = await gated('restart_cr', { changeRequestId: crId });
      // A redo from its first step, as a running one's restart is.
      expect((await h.approvals.byId(requestId))?.facts).toEqual({
        changeRequestId: crId,
        runId: null,
        activityType: 'design_triage',
        redoTarget: expect.objectContaining({ scope: 'cr', stepIndex: 1 }),
        previewToken: expect.any(String),
        // cr-assist-tool-limits 6.2: what it drops, for the card — a restart starts its branch over,
        // and a CR's start commits nothing (its intake is in Rogo's store,
        // _plans/cr-lands-as-one-commit.md D5), so there is no commit for it to drop.
        drops: null,
      });
      expect(h.store.startedWorkflows.get(`cr-${crId}`)?.input).not.toMatchObject({
        generation: 1,
      });
      expect(await approve(requestId)).toMatchObject(APPROVED_ONCE);
      expect(await approve(requestId)).toMatchObject(NO_OP);
      expect(h.store.workflowRuns?.get(`cr-${crId}`)).toMatchObject({
        status: 'running',
        generation: 1,
        restartOf: failedIn,
      });
      expect(h.store.terminatedWorkflows ?? []).toEqual([]);
      expect(inputs('redo')).toEqual([]);
      expect(h.audit.ofType('cr.recovery_requested').map((e) => e.payload)).toEqual([
        expect.objectContaining({
          kind: 'redo',
          runId: failedIn,
          result: 'done',
          agent: expect.objectContaining({ tool: 'restart_cr', requestId }),
        }),
      ]);
    });

    it('restart_cr: a failed one whose worktree is gone is refused at once', async () => {
      setProjectedControlFixture(h.store, crId, { status: 'failed' });
      const run = h.store.workflowRuns?.get(`cr-${crId}`);
      if (run !== undefined) run.status = 'failed';
      const cr = h.store.changeRequests.get(crId);
      if (cr === undefined) throw new Error('no CR');
      h.store.worktrees.delete(worktreeKey(cr.repositoryId, crId));
      const error = await refusedNow(
        'restart_cr',
        { changeRequestId: crId },
        'CR_NOT_CONTROLLABLE',
      );
      expect(error['message']).toContain('NO_WORKTREE');
    });
  });
});
