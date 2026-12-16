import {
  installProjectedInputUpdates,
  installProjectedScenario,
  projectedInputsOf,
} from '../_helpers/cr-state-controls.js';
import { finishStepsBefore } from '../_helpers/redo.js';
import { installTicketWaitFixture } from '../_helpers/ticket-wait-fixture.js';
// The action-audit context threaded through the services an act tool calls
// (_plans/change-request-agent-interface.md 2.7): each service, given an act's context, writes it
// onto its own audit line as `agent` — the tool, decision, reason (scrubbed, capped), requesting
// System, approver, request id, execution id and outcome — and without one writes the line it
// always wrote. A redo under an execution id is filed once: a repeat files no second request and
// sends no second signal.

import { randomUUID } from 'node:crypto';

import { MODEL_TEXT_MAX } from '@rogo/audit-events';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InteractiveTicketRow } from '../../src/agent-execution/core/domain/interactive-ticket.js';
import { nullDesignReviewPayload } from '../../src/change-requests/core/activities/design-review/null-payload.js';
import { nullDesignPayload } from '../../src/change-requests/core/activities/solution-design/null-payload.js';
import {
  crBranch,
  RESULT_MD,
  stepFileRel,
} from '../../src/change-requests/core/deliverables/index.js';
import type { CrStatus } from '../../src/change-requests/core/domain/workflow.js';
import { getCrDocumentRetention } from '../../src/change-requests/core/ports/CrDocumentRetention.port.js';
import { getRedoRequests } from '../../src/change-requests/core/ports/RedoRequests.port.js';
import { reconcileTicket } from '../../src/change-requests/core/reconcile/reconcile-ticket.js';
import { reconcileChangeRequest } from '../../src/change-requests/core/reconcile/reconciler.js';
import { redoFromStep, sendControlSignal } from '../../src/change-requests/features/control.js';
import { overrideReview } from '../../src/change-requests/features/override-review.js';
import type { ActionAuditContext } from '../../src/shared/core/domain/action-audit.js';
import { DISPATCHER, person } from '../../src/shared/core/domain/actor.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };
const OPS = 'system:ops-bot';

function context(over: Partial<ActionAuditContext> = {}): ActionAuditContext {
  return {
    tool: 'redo_from_step',
    decision: 'approval',
    reason: 'The design missed the ledger constraint.',
    requestedBy: OPS,
    approvedBy: 'auth0|ada',
    requestId: randomUUID(),
    executionId: randomUUID(),
    ...over,
  };
}

// The `agent` object a line carries for `ctx`, with the outcome the service saw.
function agentOf(ctx: ActionAuditContext, outcome = 'done') {
  return {
    tool: ctx.tool,
    decision: ctx.decision,
    reason: ctx.reason,
    requestedBy: ctx.requestedBy,
    approvedBy: ctx.approvedBy,
    requestId: ctx.requestId,
    executionId: ctx.executionId,
    outcome,
  };
}

async function startedCr(h: TestHarness, status: CrStatus): Promise<string> {
  const created = await request(h.app)
    .post('/api/dev/change-requests')
    .set(auth)
    .send({
      repositoryId: TEST_IDS.repositoryId,
      title: `action audit ${randomUUID()}`,
      requirements: 'r',
    });
  expect(created.status).toBe(201);
  const id = created.body.data.id as string;
  const started = await request(h.app).post(`/api/change-requests/${id}/start`).set(auth);
  expect(started.status).toBe(202);
  const cr = h.store.changeRequests.get(id);
  if (cr) h.store.changeRequests.set(id, { ...cr, status });
  installProjectedScenario(h.store, id);
  return id;
}

// The running workflow carries the definition the row froze, and the steps before the one it is
// on finished, so a redo of its step is not refused.
function liveDefinition(h: TestHarness, id: string): void {
  installProjectedScenario(h.store, id);
  finishStepsBefore(h.store, id);
}

describe('the action-audit context', () => {
  let h: TestHarness;
  beforeEach(() => {
    h = buildTestApp();
    installProjectedInputUpdates(h.store);
  });
  afterEach(() => {
    resetAllPorts();
  });

  describe('sendControlSignal', () => {
    for (const signal of ['pause', 'resume', 'cancel'] as const) {
      it(`${signal}: the act rides on cr.control_requested`, async () => {
        const id = await startedCr(h, signal === 'resume' ? 'paused' : 'design');
        const ctx = context({ tool: `${signal}_cr`, decision: 'approval' });
        await sendControlSignal(id, signal, OPS, ctx);
        expect(h.audit.ofType('cr.control_requested')).toEqual([
          {
            type: 'cr.control_requested',
            subject: { changeRequestId: id },
            payload: { action: signal, by: OPS, agent: agentOf(ctx) },
          },
        ]);
      });
    }

    it('a draft cancelled by an act carries it too', async () => {
      const created = await request(h.app).post('/api/dev/change-requests').set(auth).send({
        repositoryId: TEST_IDS.repositoryId,
        title: 'draft cancel',
        requirements: 'r',
      });
      const id = created.body.data.id as string;
      const ctx = context({ tool: 'cancel_cr' });
      await sendControlSignal(id, 'cancel', OPS, ctx);
      expect(h.audit.ofType('cr.control_requested').map((e) => e.payload)).toEqual([
        { action: 'cancel', by: OPS, agent: agentOf(ctx) },
      ]);
    });

    it('a repeat of the execution re-sends the idempotent signal, with the same execution id', async () => {
      const id = await startedCr(h, 'design');
      const ctx = context({ tool: 'pause_cr' });
      await sendControlSignal(id, 'pause', OPS, ctx);
      await sendControlSignal(id, 'pause', OPS, ctx);
      expect(projectedInputsOf(h.store, 'pause')).toHaveLength(2);
      expect(
        h.audit.ofType('cr.control_requested').map((e) => e.payload.agent?.executionId),
      ).toEqual([ctx.executionId, ctx.executionId]);
    });

    it('without a context the line is as it always was', async () => {
      const id = await startedCr(h, 'design');
      await sendControlSignal(id, 'pause', 'tester');
      expect(h.audit.ofType('cr.control_requested').map((e) => e.payload)).toEqual([
        { action: 'pause', by: 'tester' },
      ]);
    });

    it("the agent's reason is scrubbed and capped as a model's text", async () => {
      const id = await startedCr(h, 'design');
      const ctx = context({ reason: 'x'.repeat(MODEL_TEXT_MAX + 50) });
      await sendControlSignal(id, 'pause', OPS, ctx);
      const reason = h.audit.ofType('cr.control_requested')[0]?.payload.agent?.reason ?? '';
      expect(reason).toHaveLength(MODEL_TEXT_MAX);
      expect(reason.endsWith('…')).toBe(true);
    });
  });

  describe('redoFromStep', () => {
    it('stores the execution id on the request and the act on cr.redo_requested', async () => {
      const id = await startedCr(h, 'plan_review');
      liveDefinition(h, id);
      const ctx = context({
        tool: 'retry_step',
        decision: 'alone',
        approvedBy: null,
        requestId: null,
      });
      const result = await redoFromStep(
        id,
        { activityType: 'solution_architect' },
        { ...DISPATCHER, systemId: 'ops-bot', name: 'Ops bot' },
        ctx,
      );
      expect(result).toEqual({
        workflowId: `cr-${id}`,
        activityType: 'solution_architect',
        stepIndex: 2,
        requestNumber: 1,
      });
      const rows = await getRedoRequests().list(id);
      expect(rows.map((r) => [r.number, r.executionId, r.requestedBy])).toEqual([
        [1, ctx.executionId, OPS],
      ]);
      expect(h.audit.ofType('cr.redo_requested').map((e) => e.payload)).toEqual([
        expect.objectContaining({ redoNumber: 1, by: OPS, agent: agentOf(ctx) }),
      ]);
    });

    it('the same execution id files one request and makes one redo', async () => {
      const id = await startedCr(h, 'plan_review');
      liveDefinition(h, id);
      const ctx = context();
      const by = { ...DISPATCHER, systemId: 'ops-bot', name: 'Ops bot' };
      const first = await redoFromStep(id, { activityType: 'solution_architect' }, by, ctx);
      const again = await redoFromStep(id, { activityType: 'solution_architect' }, by, ctx);

      expect(again).toEqual({ ...first, reused: true });
      expect(await getRedoRequests().list(id)).toHaveLength(1);
      expect(projectedInputsOf(h.store, 'redo')).toEqual([]);
      // One redo: its run terminated once, generation 1 started once.
      expect(h.store.terminatedWorkflows).toHaveLength(1);
      expect(h.store.workflowRuns?.get(`cr-${id}`)).toMatchObject({ generation: 1 });
      expect(h.audit.ofType('cr.redo_requested')).toHaveLength(1);
    });

    it('a repeat still answers once the change request has ended', async () => {
      const id = await startedCr(h, 'plan_review');
      liveDefinition(h, id);
      const ctx = context();
      const first = await redoFromStep(
        id,
        { activityType: 'solution_architect' },
        person('ada'),
        ctx,
      );
      const cr = h.store.changeRequests.get(id);
      if (cr) h.store.changeRequests.set(id, { ...cr, status: 'cancelled' });
      installProjectedScenario(h.store, id);
      await expect(
        redoFromStep(id, { activityType: 'solution_architect' }, person('ada'), ctx),
      ).resolves.toEqual({ ...first, reused: true });
    });

    it("an execution id that filed another change request's redo is refused", async () => {
      const one = await startedCr(h, 'plan_review');
      const two = await startedCr(h, 'plan_review');
      liveDefinition(h, one);
      liveDefinition(h, two);
      const ctx = context();
      await redoFromStep(one, { activityType: 'solution_architect' }, person('ada'), ctx);
      await expect(
        redoFromStep(two, { activityType: 'solution_architect' }, person('ada'), ctx),
      ).rejects.toThrow(/STALE: The execution filed a redo of change request/);
      expect(await getRedoRequests().list(two)).toEqual([]);
    });

    it("a person's redo writes no execution id and no agent", async () => {
      const id = await startedCr(h, 'plan_review');
      liveDefinition(h, id);
      await redoFromStep(id, { activityType: 'solution_architect' }, person('ada'));
      expect((await getRedoRequests().list(id)).map((r) => r.executionId)).toEqual([null]);
      expect(h.audit.ofType('cr.redo_requested')[0]?.payload).not.toHaveProperty('agent');
    });
  });

  describe('overrideReview', () => {
    it('the act rides on the override_review line', async () => {
      const id = await startedCr(h, 'blocked');
      const now = new Date();
      const design = {
        shape: 'structured',
        contractId: 'solution_design@1',
        summary: 'Reword the printed summary without changing computed values.',
        payload: nullDesignPayload('minimal', ['R1']),
        depth: 'minimal',
        areas: [],
      };
      const verdict = {
        ...nullDesignReviewPayload('minimal', { revisionId: 1, mustAnswerQuestionIds: [] }),
        verdict: 'revise',
        comments: [
          {
            id: 'c1',
            doc: 'design.md',
            sectionId: 'design#scope',
            kind: 'must_fix',
            comment: [
              'The _rogo/ records count as implementation changes outside the summary rewording.',
            ],
            toHold: 'Remove the _rogo/ records from the change.',
          },
        ],
      };
      const review = {
        shape: 'structured',
        contractId: 'design_review@1',
        summary: 'Revise: remove the _rogo/ records counted as implementation changes.',
        decision: 'rejected',
        comments: 'The _rogo/ records count as implementation changes outside the requested scope.',
        structuredVerdict: verdict,
        payload: verdict,
      };
      for (const [recId, type, key, output] of [
        ['rec-p1', 'solution_architect', 'gate-3--solution_architect/cycle-1', design],
        ['rec-r1', 'design_review_l1', 'gate-3--design_review_l1/cycle-1', review],
      ] as const) {
        h.store.activityRecords.set(recId, {
          id: recId,
          changeRequestId: id,
          phaseId: null,
          activityType: type,
          agentId: null,
          status: 'success',
          attemptNumber: 1,
          maxAttempts: 3,
          inputData: { activityType: type, stepKey: key },
          outputData: output,
          errorMessage: null,
          correlationId: 'corr-1',
          deliveredSha: null,
          startedAt: now,
          completedAt: now,
          createdAt: now,
          updatedAt: now,
        });
      }
      h.store.workflowQueryResults.set(`cr-${id}:getStatus`, {
        status: 'blocked',
        parkedGate: {
          stepIndex: 3,
          phaseId: null,
          producer: 'solution_architect',
          activityRecordIds: ['rec-p1', 'rec-r1'],
        },
      });
      for (const [eventType, at, eventData] of [
        [
          'cr.gate.max_cycles',
          1000,
          {
            producer: 'solution_architect',
            validators: ['design_review_l1'],
            accumulated: [],
            passed: false,
            mustFixOutstanding: true,
          },
        ],
        [
          'cr.blocked',
          2000,
          {
            stepIndex: 3,
            activityType: null,
            blockKind: 'error',
            reason: 'gate cycle: 2 cycles exhausted',
            gate: { phaseId: null, producer: 'solution_architect' },
          },
        ],
      ] as const) {
        const occurredAt = new Date(Date.now() + at);
        h.store.eventLog.push({
          id: randomUUID(),
          eventType,
          changeRequestId: id,
          correlationId: 'corr-1',
          occurredAt,
          entityType: 'change_request',
          entityId: id,
          eventData: { ...eventData },
          createdAt: occurredAt,
        });
      }
      const ctx = context({ tool: 'approve' });

      installProjectedScenario(h.store, id);
      await overrideReview(id, 'the reviewer counted _rogo/ records', 'auth0|ada', ctx);

      expect(h.audit.ofType('cr.control_requested').map((e) => e.payload)).toEqual([
        {
          action: 'override_review',
          by: 'auth0|ada',
          reason: 'the reviewer counted _rogo/ records',
          agent: agentOf(ctx),
        },
      ]);
    });
  });

  describe('the reconciler', () => {
    const REPO_ID = 'repo-1';
    const CR_ID = '00000000-0000-4000-8000-0000000000cc';
    const RECORD_ID = '00000000-0000-4000-8000-0000000000ee';
    const TICKET_ID = '00000000-0000-4000-8000-0000000000a1';
    const STEP_KEY = 'step-review/cycle-1';
    const WORKTREE = `/fake/repos/${REPO_ID}/worktrees/cr-${CR_ID}`;
    const BRANCH = crBranch(4, 'demo');

    beforeEach(async () => {
      await getGitService().createWorktree(REPO_ID, CR_ID, BRANCH, 'main');
      const now = new Date();
      const ticket: InteractiveTicketRow = {
        id: TICKET_ID,
        changeRequestId: CR_ID,
        phaseId: null,
        activityType: 'phase_planner',
        activityRecordId: RECORD_ID,
        kind: 'human',
        status: 'pending',
        outcome: null,
        comments: null,
        crNumber: 4,
        crSlug: 'demo',
        repositoryId: REPO_ID,
        worktreePath: WORKTREE,
        branch: BRANCH,
        stepKey: STEP_KEY,
        promptSeed: null,
        priorComments: [],
        assigneeUserId: 'alice',
        correlationId: 'corr-1',
        createdAt: now,
        resolvedAt: null,
        resolvedByUserId: null,
      };
      h.store.interactiveTickets.set(TICKET_ID, ticket);
      installTicketWaitFixture(h.store, ticket);
      h.store.activityRecords.set(RECORD_ID, {
        id: RECORD_ID,
        changeRequestId: CR_ID,
        phaseId: null,
        activityType: 'phase_planner',
        agentId: null,
        status: 'waiting',
        attemptNumber: 1,
        maxAttempts: 3,
        inputData: null,
        outputData: {
          shape: 'human_task',
          summary: 'waiting',
          ticketId: TICKET_ID,
          waitingFor: 'x',
        },
        errorMessage: null,
        correlationId: 'corr-1',
        deliveredSha: null,
        startedAt: now,
        completedAt: now,
        createdAt: now,
        updatedAt: now,
      });
    });

    // The verdict delivered as every inlet delivers one: the attempt's revision in Rogo's store
    // and its copy in the worktree, never a commit (_plans/cr-lands-as-one-commit.md 1.1).
    async function commitVerdict(): Promise<void> {
      const path = stepFileRel(4, 'demo', STEP_KEY, RESULT_MD);
      await getCrDocumentRetention().retain({
        changeRequestId: CR_ID,
        activityRecordId: RECORD_ID,
        path,
        content: 'VERDICT: completed\n',
      });
      await getGitService().writeFile(WORKTREE, path, 'VERDICT: completed\n');
    }

    it('reconcileChangeRequest with an act writes one cr.reconcile_requested', async () => {
      await commitVerdict();
      const ctx = context({
        tool: 'reconcile_cr',
        decision: 'alone',
        approvedBy: null,
        requestId: null,
        executionId: null,
      });
      const result = await reconcileChangeRequest(CR_ID, { sync: false, context: ctx });
      expect(result).toMatchObject({ scanned: 1, done: 1 });
      expect(h.audit.ofType('cr.reconcile_requested')).toEqual([
        {
          type: 'cr.reconcile_requested',
          subject: { changeRequestId: CR_ID },
          payload: { by: OPS, sync: false, scanned: 1, done: 1, agent: agentOf(ctx) },
        },
      ]);
    });

    it('without an act it writes none', async () => {
      await commitVerdict();
      await reconcileChangeRequest(CR_ID, { sync: false });
      await reconcileTicket(TICKET_ID);
      expect(h.audit.ofType('cr.reconcile_requested')).toEqual([]);
    });

    it('reconcileTicket with an act names the ticket; nothing delivered is done 0', async () => {
      const ctx = context({ tool: 'reconcile_cr', decision: 'alone' });
      expect(await reconcileTicket(TICKET_ID, { context: ctx })).toEqual({
        done: false,
        state: 'absent',
      });
      expect(h.audit.ofType('cr.reconcile_requested')).toEqual([
        {
          type: 'cr.reconcile_requested',
          subject: { changeRequestId: CR_ID, ticketId: TICKET_ID },
          payload: { by: OPS, sync: false, scanned: 1, done: 0, agent: agentOf(ctx) },
        },
      ]);
    });

    it('reconcileTicket whose signal fails records the act as failed, and rethrows', async () => {
      await commitVerdict();
      h.store.updateShouldFail = new Error('temporal unreachable');
      const ctx = context({ tool: 'reconcile_cr' });
      await expect(reconcileTicket(TICKET_ID, { context: ctx })).rejects.toThrow();
      expect(h.audit.ofType('cr.reconcile_requested').map((e) => e.payload.agent)).toEqual([
        agentOf(ctx, 'failed'),
      ]);
    });
  });
});
