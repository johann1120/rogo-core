import { installProjectedInputUpdates, projectedInputsOf } from '../_helpers/cr-state-controls.js';
import { installTicketWaitFixture } from '../_helpers/ticket-wait-fixture.js';
// The ticket-decision service (_plans/change-request-agent-interface.md 4.1): the verdict, the
// reconcile and the signal the resolve route does, callable by the route and the agent
// interface's tools alike. Approve and reject deliver one verdict and one signal; a rejection
// needs comments; a ticket no longer pending is refused; a repeat of one execution delivers once
// and returns the ticket it decided; an act's context lands on the reconcile's audit line.

import { randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { InteractiveTicketRow } from '../../src/agent-execution/core/domain/interactive-ticket.js';
import {
  decideTicket,
  RejectionNeedsCommentsError,
  TicketNotPendingError,
} from '../../src/change-requests/core/human-loop/ticket-decision.js';
import { getProducedDocumentRepository } from '../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import type { ActionAuditContext } from '../../src/shared/core/domain/action-audit.js';
import { person } from '../../src/shared/core/domain/actor.js';
import { InteractiveTicketNotFoundError } from '../../src/shared/core/domain/errors.js';

import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

const CR_ID = '00000000-0000-4000-8000-00000000d001';
const TICKET_ID = '00000000-0000-4000-8000-00000000dd01';
const RECORD_ID = 'rec-decision-1';
const BY = person('operator');

function seedTicket(harness: TestHarness, over: Partial<InteractiveTicketRow> = {}): void {
  const row: InteractiveTicketRow = {
    id: TICKET_ID,
    changeRequestId: CR_ID,
    phaseId: null,
    activityType: 'cr_reviewer',
    activityRecordId: RECORD_ID,
    kind: 'human',
    status: 'pending',
    outcome: null,
    comments: null,
    crNumber: 9,
    crSlug: 'decide',
    repositoryId: 'repo-1',
    worktreePath: '/data/rogo/repos/repo-1/worktrees/cr-decide',
    branch: 'cr-decide',
    promptSeed: null,
    priorComments: [],
    stepKey: 'step-1/cycle-1',
    assigneeUserId: null,
    correlationId: 'corr-decide',
    createdAt: new Date(),
    resolvedAt: null,
    resolvedByUserId: null,
    ...over,
  };
  harness.store.interactiveTickets.set(row.id, row);
  const now = new Date();
  harness.store.activityRecords.set(RECORD_ID, {
    id: RECORD_ID,
    changeRequestId: CR_ID,
    phaseId: null,
    activityType: row.activityType,
    agentId: null,
    status: 'waiting',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: { shape: 'human_task', summary: 'waiting', ticketId: TICKET_ID, waitingFor: 'x' },
    errorMessage: null,
    correlationId: 'corr-decide',
    deliveredSha: null,
    startedAt: now,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  });
  installTicketWaitFixture(harness.store, row);
}

function context(over: Partial<ActionAuditContext> = {}): ActionAuditContext {
  return {
    tool: 'approve',
    decision: 'approval',
    reason: 'The review found nothing blocking.',
    requestedBy: 'system:ops-bot',
    approvedBy: 'auth0|ada',
    requestId: randomUUID(),
    executionId: randomUUID(),
    ...over,
  };
}

function verdictSignals(harness: TestHarness) {
  return projectedInputsOf(harness.store, 'verdict').filter((s) => s.workflowId === `cr-${CR_ID}`);
}

describe('decideTicket', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
    installProjectedInputUpdates(harness.store);
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('approve: delivers the verdict into the store, signals the workflow, resolves the ticket', async () => {
    seedTicket(harness);
    const decided = await decideTicket({
      changeRequestId: CR_ID,
      ticketId: TICKET_ID,
      outcome: 'approved',
      by: BY,
    });
    expect(decided.reused).toBe(false);
    expect(decided.ticket).toMatchObject({ status: 'resolved', outcome: 'approved' });
    expect(verdictSignals(harness)).toHaveLength(1);
    expect(verdictSignals(harness)[0]?.args[0]).toMatchObject({
      activityType: 'cr_reviewer',
      outcome: 'approved',
    });
    // No act, no new audit line.
    expect(harness.audit.ofType('cr.reconcile_requested')).toEqual([]);
    // Who resolved it is the caller the service was told, not a commit author.
    expect(decided.ticket.resolvedByUserId).toBe('operator');
    // The verdict is the ticket's attempt's revision in Rogo's store; nothing was committed
    // (_plans/cr-lands-as-one-commit.md 1.1).
    const delivered = await getProducedDocumentRepository().byRecord(CR_ID, RECORD_ID);
    expect(delivered).toHaveLength(1);
    expect(
      [...harness.store.worktrees.values(), ...harness.store.worktreesByPath.values()].flatMap(
        (worktree) => worktree.commits,
      ),
    ).toEqual([]);
  });

  it('reject with comments: the comments ride in the signal', async () => {
    seedTicket(harness);
    const decided = await decideTicket({
      changeRequestId: CR_ID,
      ticketId: TICKET_ID,
      outcome: 'rejected',
      comments: 'Missing the rollback plan.',
      by: BY,
    });
    expect(decided.ticket).toMatchObject({ status: 'resolved', outcome: 'rejected' });
    expect(verdictSignals(harness)[0]?.args[0]).toMatchObject({ outcome: 'rejected' });
  });

  it('reject without comments is refused, nothing delivered', async () => {
    seedTicket(harness);
    for (const comments of [undefined, '   ']) {
      await expect(
        decideTicket({
          changeRequestId: CR_ID,
          ticketId: TICKET_ID,
          outcome: 'rejected',
          ...(comments !== undefined && { comments }),
          by: BY,
        }),
      ).rejects.toBeInstanceOf(RejectionNeedsCommentsError);
    }
    expect(verdictSignals(harness)).toEqual([]);
    expect(harness.store.interactiveTickets.get(TICKET_ID)?.status).toBe('pending');
  });

  it('a ticket that is not pending is refused', async () => {
    seedTicket(harness, { status: 'resolved', outcome: 'approved' });
    await expect(
      decideTicket({ changeRequestId: CR_ID, ticketId: TICKET_ID, outcome: 'approved', by: BY }),
    ).rejects.toBeInstanceOf(TicketNotPendingError);
    // Even with an execution id that never decided it.
    await expect(
      decideTicket({
        changeRequestId: CR_ID,
        ticketId: TICKET_ID,
        outcome: 'approved',
        by: BY,
        executionId: randomUUID(),
      }),
    ).rejects.toBeInstanceOf(TicketNotPendingError);
  });

  it('a ticket on another change request is not found', async () => {
    seedTicket(harness, { changeRequestId: '00000000-0000-4000-8000-00000000d999' });
    await expect(
      decideTicket({ changeRequestId: CR_ID, ticketId: TICKET_ID, outcome: 'approved', by: BY }),
    ).rejects.toBeInstanceOf(InteractiveTicketNotFoundError);
  });

  it('the same execution twice delivers once and returns the ticket it decided', async () => {
    seedTicket(harness);
    const executionId = randomUUID();
    const first = await decideTicket({
      changeRequestId: CR_ID,
      ticketId: TICKET_ID,
      outcome: 'approved',
      by: BY,
      executionId,
    });
    const second = await decideTicket({
      changeRequestId: CR_ID,
      ticketId: TICKET_ID,
      outcome: 'approved',
      by: BY,
      executionId,
    });
    expect(first.reused).toBe(false);
    expect(second.reused).toBe(true);
    expect(second.ticket).toMatchObject({ id: TICKET_ID, status: 'resolved', outcome: 'approved' });
    expect(verdictSignals(harness)).toHaveLength(1);
    // A different execution is still refused.
    await expect(
      decideTicket({
        changeRequestId: CR_ID,
        ticketId: TICKET_ID,
        outcome: 'approved',
        by: BY,
        executionId: randomUUID(),
      }),
    ).rejects.toBeInstanceOf(TicketNotPendingError);
  });

  it("an act's context lands on the reconcile's audit line, once", async () => {
    seedTicket(harness);
    const ctx = context();
    await decideTicket({
      changeRequestId: CR_ID,
      ticketId: TICKET_ID,
      outcome: 'approved',
      by: BY,
      audit: ctx,
    });
    // The repeat under the context's execution id: reused, no second line.
    const again = await decideTicket({
      changeRequestId: CR_ID,
      ticketId: TICKET_ID,
      outcome: 'approved',
      by: BY,
      audit: ctx,
    });
    expect(again.reused).toBe(true);
    expect(harness.audit.ofType('cr.reconcile_requested')).toEqual([
      {
        type: 'cr.reconcile_requested',
        subject: { changeRequestId: CR_ID, ticketId: TICKET_ID },
        payload: {
          by: ctx.requestedBy,
          sync: false,
          scanned: 1,
          done: 1,
          agent: {
            tool: ctx.tool,
            decision: ctx.decision,
            reason: ctx.reason,
            requestedBy: ctx.requestedBy,
            approvedBy: ctx.approvedBy,
            requestId: ctx.requestId,
            executionId: ctx.executionId,
            outcome: 'done',
          },
        },
      },
    ]);
    expect(verdictSignals(harness)).toHaveLength(1);
  });
});
