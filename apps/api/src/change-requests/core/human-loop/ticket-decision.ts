// The ticket-decision service (_plans/change-request-agent-interface.md 4.1): a verdict on a
// pending ticket — the scribe's commit (`deliverHumanVerdict`), the reconcile that derives the
// resolution from it and signals the parked workflow (`reconcileTicket`) — in one place, so the
// resolve route, the design-review route and the agent interface's tools decide a ticket the
// same way. It throws typed errors; each caller maps them to its own answer (the routes keep the
// HTTP codes they always had). Nothing here touches notifications: clearing a person's
// notification is the resolve route's.
//
// The audit line: an act passes its `ActionAuditContext`, and the reconcile it asks for is on the
// record as `cr.reconcile_requested` with the act's `agent` object (tool, decision, reason,
// approver, execution id, `done` / `failed`) — one act, one line. The verdict itself stays the
// ticket's own `ticket.resolved` fact, on the same ticket id. A caller with no context (a
// person's route) writes nothing new.
//
// A repeat of one execution delivers once. The execution id is recorded with the verdict — on the
// ticket's activity record, `outputData.ticketDecision`, beside the verdict keys the reconciler
// projects there — once the verdict is committed. A later call with the same execution id that
// finds the ticket resolved returns that ticket, `reused`, instead of refusing it; nothing is
// committed, signalled or written again. A verdict the contract refused (`invalid`) clears the
// record again, since a person may yet resolve the ticket some other way.

import { type DesignReviewVerdict, renderVerdictSummary, verdictDecision } from '@rogo/api-schemas';
import type {
  InteractiveTicketRow,
  TicketOutcome,
} from '../../../agent-execution/core/domain/interactive-ticket.js';
import { getInteractiveTicketService } from '../../../agent-execution/core/ports/InteractiveTicketService.port.js';
import { getLogger } from '../../../logger.js';
import { withRunContext } from '../../../run-context.js';
import type { ActionAuditContext } from '../../../shared/core/domain/action-audit.js';
import { actorId, type RecordedActor } from '../../../shared/core/domain/actor.js';
import {
  ChangeRequestNotFoundError,
  InteractiveTicketNotFoundError,
  TicketAlreadyResolvedError,
} from '../../../shared/core/domain/errors.js';
import { activityTypeDefinition } from '../activities/activity-types.js';
import {
  type DesignRevision,
  designReviewProducer,
  designRevisions,
} from '../design-review/index.js';
import { filterCurrentRun, runScopeOf } from '../domain/run-history-scope.js';
import { getArtifactPersister } from '../ports/ArtifactPersister.port.js';
import { getCrSnapshotService } from '../ports/CrSnapshotService.port.js';
import { type ReconcileOutcome, reconcileTicket } from '../reconcile/reconcile-ticket.js';
import { deliverHumanVerdict, type HumanVerdictInput } from './deliver-verdict.js';

// ── typed errors ───────────────────────────────────────────────────────────
//
// Also thrown through, unchanged: `InvalidDeliverableError` / `NoDeliverablePayloadError`
// (`deliver-verdict.ts`, the scribe refused the verdict before committing it) and
// `WorkflowSignalError` (`reconcile-ticket.ts`, committed but the workflow was not signalled; the
// ticket stays pending and the sweep retries).

// The ticket is not pending (resolved or cancelled) and no execution of this caller decided it.
// A `TicketAlreadyResolvedError`, so the CR routes' generic mapping answers it 409 too.
export class TicketNotPendingError extends TicketAlreadyResolvedError {
  constructor(
    readonly ticketId: string,
    readonly status: string,
  ) {
    super(ticketId, status);
    this.name = 'TicketNotPendingError';
  }
}

// A run's ask of the person (_plans/mvp-rework/05-asking-the-person.md): answered on the CR page
// through `PersonAskService`, never decided — a verdict file in its step folder would be a stray
// commit, and its reconcile a 500.
export class AskTicketRefusedError extends Error {
  constructor(readonly ticketId: string) {
    super(`Ticket ${ticketId} is the agent's question to a person: answer it on the CR page.`);
    this.name = 'AskTicketRefusedError';
  }
}

// A rejection without comments: the producer would get nothing to act on.
export class RejectionNeedsCommentsError extends Error {
  constructor(readonly ticketId: string) {
    super('a rejected outcome requires comments');
    this.name = 'RejectionNeedsCommentsError';
  }
}

// The verdict is committed but the step did not resolve: the contract refused it (`invalid`,
// with its reasons; the ticket stays pending), or the reconcile found nothing to do.
export class TicketNotReconciledError extends Error {
  constructor(
    readonly ticketId: string,
    readonly state: Exclude<ReconcileOutcome, { done: true }>['state'],
    readonly reasons: string[],
  ) {
    super(`verdict committed but the step did not reconcile (${state})`);
    this.name = 'TicketNotReconciledError';
  }
}

// A design-review verdict names a revision that is no longer the one under review (req §18).
export class StaleRevisionError extends Error {
  constructor(
    readonly submitted: DesignReviewVerdict['revisionId'],
    readonly current: DesignRevision['revisionId'],
  ) {
    super(
      `verdict targets revision ${String(submitted)}; revision ${String(current)} is under review`,
    );
    this.name = 'StaleRevisionError';
  }
}

// The change request has no submitted design to review.
export class NoDesignRevisionError extends Error {
  constructor(readonly changeRequestId: string) {
    super(`change request ${changeRequestId} has no submitted design to review`);
    this.name = 'NoDesignRevisionError';
  }
}

// ── the shared ticket guard ────────────────────────────────────────────────

// The ticket, when it is on the named change request; `InteractiveTicketNotFoundError` otherwise —
// a wrong-CR id never reaches anything else.
export async function ticketOnChangeRequest(
  changeRequestId: string,
  ticketId: string,
): Promise<InteractiveTicketRow> {
  const ticket = await getInteractiveTicketService().findById(ticketId);
  if (ticket?.changeRequestId !== changeRequestId) {
    throw new InteractiveTicketNotFoundError(ticketId);
  }
  return ticket;
}

// ── the execution record ───────────────────────────────────────────────────

// Recorded under `outputData.ticketDecision` — spelled literally at both ends below.
interface RecordedDecision {
  ticketId: string;
  executionId: string;
  outcome: TicketOutcome;
  by: string;
  at: string;
}

function executionOf(input: { audit?: ActionAuditContext; executionId?: string }): string | null {
  return input.executionId ?? input.audit?.executionId ?? null;
}

// The context the reconcile records, carrying the execution id the caller named.
function auditWith(
  audit: ActionAuditContext | undefined,
  executionId: string | null,
): ActionAuditContext | undefined {
  if (audit === undefined) return undefined;
  return audit.executionId === executionId ? audit : { ...audit, executionId };
}

async function recordedDecision(ticket: InteractiveTicketRow): Promise<RecordedDecision | null> {
  try {
    const out = await getArtifactPersister().readOutputData(ticket.activityRecordId);
    const raw = out?.['ticketDecision'];
    if (raw === null || typeof raw !== 'object') return null;
    const decision = raw as Partial<RecordedDecision>;
    return decision.ticketId === ticket.id && typeof decision.executionId === 'string'
      ? (decision as RecordedDecision)
      : null;
  } catch (error) {
    // The same answer as an empty record (a repeat is refused), but the cause is on the log.
    getLogger().warn(
      { activityRecordId: ticket.activityRecordId, err: error },
      'ticket_decision.read_failed',
    );
    return null;
  }
}

// Best-effort, like every read-model write beside a verdict: a record that cannot be written
// leaves a repeat refused (409) rather than delivered twice.
async function writeDecision(
  ticket: InteractiveTicketRow,
  decision: RecordedDecision | null,
): Promise<void> {
  try {
    await getArtifactPersister().mergeOutputData(ticket.activityRecordId, {
      ticketDecision: decision,
    });
  } catch (error) {
    getLogger().warn(
      { ticketId: ticket.id, activityRecordId: ticket.activityRecordId, error },
      'ticket_decision.record_failed',
    );
  }
}

// A ticket no longer pending: the same execution's repeat gets the ticket back; anything else
// is refused.
async function repeatOrRefuse(
  ticket: InteractiveTicketRow,
  executionId: string | null,
): Promise<InteractiveTicketRow> {
  if (executionId !== null && ticket.status === 'resolved') {
    const recorded = await recordedDecision(ticket);
    if (recorded?.executionId === executionId) {
      getLogger().info({ ticketId: ticket.id, executionId }, 'ticket_decision.reused');
      return ticket;
    }
  }
  throw new TicketNotPendingError(ticket.id, ticket.status);
}

// Deliver the verdict, record the execution, reconcile. Throws `TicketNotReconciledError` when the
// step did not resolve.
async function deliverAndReconcile(
  ticket: InteractiveTicketRow,
  verdict: HumanVerdictInput,
  by: RecordedActor,
  executionId: string | null,
  audit: ActionAuditContext | undefined,
): Promise<{ sha: string | null; outcome: TicketOutcome }> {
  const byId = actorId(by);
  // This is a SCRIBE. It delivers the verdict file into Rogo's store and the step folder; the
  // reconciler then derives the resolution from the stored revision — the same path a hosted
  // session ends in — told who acted.
  await deliverHumanVerdict(ticket, verdict, byId);
  if (executionId !== null) {
    await writeDecision(ticket, {
      ticketId: ticket.id,
      executionId,
      outcome: verdict.outcome,
      by: byId,
      at: new Date().toISOString(),
    });
  }
  const context = auditWith(audit, executionId);
  const reconciled = await reconcileTicket(ticket.id, {
    resolvedByUserId: byId,
    ...(context !== undefined && { context }),
  });
  if (!reconciled.done) {
    if (executionId !== null && reconciled.state === 'invalid') await writeDecision(ticket, null);
    throw new TicketNotReconciledError(ticket.id, reconciled.state, reconciled.reasons ?? []);
  }
  getLogger().info(
    { outcome: reconciled.outcome, sha: reconciled.sha, by: byId, executionId },
    'human_ticket.answered',
  );
  return { sha: reconciled.sha, outcome: reconciled.outcome };
}

// ── decideTicket ───────────────────────────────────────────────────────────

export interface DecideTicketInput {
  changeRequestId: string;
  ticketId: string;
  outcome: TicketOutcome;
  comments?: string;
  // Structured steps only: the payload written as result.json (see `HumanVerdictInput`).
  payload?: Record<string, unknown>;
  by: RecordedActor;
  audit?: ActionAuditContext;
  // The durable execution the decision runs under; defaults to `audit.executionId`.
  executionId?: string;
}

export interface TicketDecision {
  // The ticket as it stands after the decision.
  ticket: InteractiveTicketRow;
  // A repeat of an execution that already decided the ticket: nothing was done now.
  reused: boolean;
  // The delivering commit (null when the identical result was already committed, or on a reuse).
  sha: string | null;
}

// Approve, reject, complete or abandon a pending ticket.
//
// Throws: `InteractiveTicketNotFoundError` (not on this CR), `TicketNotPendingError`,
// `RejectionNeedsCommentsError`, `InvalidDeliverableError`, `NoDeliverablePayloadError`,
// `WorkflowSignalError`, `TicketNotReconciledError`.
// In the ticket's frame (run-logging 9.2): its lines carry the CR and the ticket.
export function decideTicket(input: DecideTicketInput): Promise<TicketDecision> {
  return withRunContext({ changeRequestId: input.changeRequestId, ticketId: input.ticketId }, () =>
    decideInFrame(input),
  );
}

async function decideInFrame(input: DecideTicketInput): Promise<TicketDecision> {
  const ticket = await ticketOnChangeRequest(input.changeRequestId, input.ticketId);
  if (ticket.kind === 'ask') throw new AskTicketRefusedError(ticket.id);
  const executionId = executionOf(input);
  if (ticket.status !== 'pending') {
    return { ticket: await repeatOrRefuse(ticket, executionId), reused: true, sha: null };
  }
  if (
    input.outcome === 'rejected' &&
    (input.comments === undefined || input.comments.trim() === '')
  ) {
    throw new RejectionNeedsCommentsError(ticket.id);
  }
  const { sha } = await deliverAndReconcile(
    ticket,
    {
      outcome: input.outcome,
      ...(input.comments !== undefined && { comments: input.comments }),
      ...(input.payload !== undefined && { payload: input.payload }),
    },
    input.by,
    executionId,
    input.audit,
  );
  const resolved = await getInteractiveTicketService().findById(ticket.id);
  if (resolved === null) throw new InteractiveTicketNotFoundError(ticket.id);
  return { ticket: resolved, reused: false, sha };
}

// ── designReviewVerdict ────────────────────────────────────────────────────

// The design a review ticket's activity reviews (_plans/mvp-rework/07-design-split.md): the
// architect's high-level design, or the detailed design — by the contract its definition names.
export function designReviewProducerOfTicket(activityType: string): string {
  return designReviewProducer(activityTypeDefinition(activityType)?.structuredContract);
}

// The design revisions in the change request's snapshot, of its current run: the one under
// review, and the one before it — `producer`'s, the architect's unless told. `ChangeRequestNotFoundError` /
// `NoDesignRevisionError` when there is none.
export async function loadDesignRevisions(
  changeRequestId: string,
  producer?: string,
): Promise<{ current: DesignRevision; previous: DesignRevision | null }> {
  // No viewer: this read only wants the design revisions out of the snapshot,
  // not the tickets' per-viewer deep links.
  const snapshot = await getCrSnapshotService().getSnapshot(changeRequestId, null);
  if (snapshot === null) throw new ChangeRequestNotFoundError(changeRequestId);
  // The current run's records (activity-data-model 5.1): an earlier run's design is never the one
  // under review, nor the one before it. The snapshot's flat lists carry every run's.
  const records = filterCurrentRun(
    [...snapshot.crActivityRecords, ...snapshot.phases.flatMap((phase) => phase.activityRecords)],
    runScopeOf(snapshot.currentRunId, snapshot.runs.length > 0),
  );
  const revisions = designRevisions(records, producer);
  const current = revisions.at(-1);
  if (current === undefined) throw new NoDesignRevisionError(changeRequestId);
  return { current, previous: revisions.at(-2) ?? null };
}

export interface DesignReviewVerdictInput {
  changeRequestId: string;
  ticketId: string;
  verdict: DesignReviewVerdict;
  by: RecordedActor;
  audit?: ActionAuditContext;
  executionId?: string;
}

export interface DesignReviewDecision {
  ticketId: string;
  revisionId: DesignRevision['revisionId'];
  verdict: DesignReviewVerdict['verdict'];
  decision: 'approved' | 'rejected';
  reused: boolean;
}

// The structured design-review verdict, written as the step's `result.json` and committed in the
// reviewer's name; the reconciler finalizes the contract from it (documents, `structuredVerdict`,
// hoisted `decision`/`comments`), resolves the ticket and signals the parked workflow.
//
// Throws: `InteractiveTicketNotFoundError`, `TicketNotPendingError`, `ChangeRequestNotFoundError`,
// `NoDesignRevisionError`, `StaleRevisionError`, `InvalidDeliverableError`,
// `WorkflowSignalError`, `TicketNotReconciledError` (state `invalid` with the contract's
// reasons when it refused the verdict).
export function designReviewVerdict(
  input: DesignReviewVerdictInput,
): Promise<DesignReviewDecision> {
  return withRunContext({ changeRequestId: input.changeRequestId, ticketId: input.ticketId }, () =>
    designReviewInFrame(input),
  );
}

async function designReviewInFrame(input: DesignReviewVerdictInput): Promise<DesignReviewDecision> {
  const { verdict } = input;
  const ticket = await ticketOnChangeRequest(input.changeRequestId, input.ticketId);
  if (ticket.kind === 'ask') throw new AskTicketRefusedError(ticket.id);
  const executionId = executionOf(input);
  const decision = verdictDecision(verdict.verdict);
  if (ticket.status !== 'pending') {
    await repeatOrRefuse(ticket, executionId);
    return {
      ticketId: ticket.id,
      revisionId: verdict.revisionId,
      verdict: verdict.verdict,
      decision,
      reused: true,
    };
  }

  const { current } = await loadDesignRevisions(
    input.changeRequestId,
    designReviewProducerOfTicket(ticket.activityType),
  );
  // req §18 — a verdict names the revision it was given against, and a revision that has
  // already moved on is a verdict about a document nobody is looking at any more. Reject rather
  // than silently apply it forward.
  if (verdict.revisionId !== current.revisionId) {
    throw new StaleRevisionError(verdict.revisionId, current.revisionId);
  }

  await deliverAndReconcile(
    ticket,
    { outcome: decision, comments: renderVerdictSummary(verdict), payload: verdict },
    input.by,
    executionId,
    input.audit,
  );
  getLogger().info(
    { ticketId: ticket.id, revisionId: current.revisionId, verdict: verdict.verdict, decision },
    'design_review.verdict.submitted',
  );
  return {
    ticketId: ticket.id,
    revisionId: current.revisionId,
    verdict: verdict.verdict,
    decision,
    reused: false,
  };
}
