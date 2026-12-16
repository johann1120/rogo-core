// Prisma adapter for IInteractiveTicketService. One PENDING ticket per slot
// (cr, phase, activityType, stepKey) is enforced by Postgres through the
// partial unique index `interactive_tickets_pending_slot_key` (SQL-only, see
// schema.prisma) — a collision surfaces as TicketSlotOccupiedError. Resolve
// is compare-and-set on `status = 'pending'`. The denormalized CR fields
// (crNumber, branch, …) are sourced from the agent context at create time so
// the CLI + resolve route never re-query. The signal target is not stored:
// it is `workflowIdFor(changeRequestId)`.

import { Prisma, type PrismaClient } from '@prisma/client';
import type { AuditSubject } from '@rogo/audit-events';
import { SESSION_CAPPED_REASON } from '../../../../change-requests/core/domain/park.js';
import { inCurrentRun } from '../../../../change-requests/core/domain/run-history-scope.js';
import { getCrChangeNotifier } from '../../../../change-requests/core/ports/CrChangeNotifier.port.js';
import {
  attemptRunsIn,
  updateAttemptsWhileIn,
} from '../../../../change-requests/infrastructure/data/prisma/PrismaCrStoreAttempts.js';
import { currentRunOf } from '../../../../change-requests/infrastructure/data/prisma/PrismaCrStoreRunScope.js';
import { personText, systemText } from '../../../../platform/core/audit/text.js';
import { emitAudit, getAuditEmitter } from '../../../../platform/core/ports/AuditEmitter.port.js';
import {
  ChangeRequestNotFoundError,
  InteractiveTicketNotFoundError,
  TicketSlotOccupiedError,
} from '../../../../shared/core/domain/errors.js';
import type {
  CreateTicketInput,
  InteractiveTicketRow,
  ResolveTicketOutcome,
  TicketKind,
  TicketOutcome,
  TicketSlot,
  TicketStartOptions,
  TicketStatus,
} from '../../../core/domain/interactive-ticket.js';
import type { IInteractiveTicketService } from '../../../core/ports/InteractiveTicketService.port.js';

interface Row {
  id: string;
  changeRequestId: string;
  phaseId: string | null;
  activityType: string;
  activityRecordId: string;
  kind: string;
  status: string;
  outcome: string | null;
  comments: string | null;
  crNumber: number;
  crSlug: string;
  repositoryId: string;
  worktreePath: string;
  branch: string;
  stepKey: string | null;
  promptSeed: string | null;
  priorComments: unknown;
  assigneeUserId: string | null;
  correlationId: string;
  createdAt: Date;
  resolvedAt: Date | null;
  resolvedByUserId: string | null;
  // Optional: a raw read that does not select it maps to none.
  startOptions?: Prisma.JsonValue;
}

// `ticket.cancelled` (_plans/cr-retro/detailed-design.md §4, 1.9a): an open ticket the change
// request moved on without — how long it waited, and why it stopped.
function cancelledFact(row: Row, reason: string): void {
  emitAudit({
    type: 'ticket.cancelled',
    correlationId: row.correlationId,
    subject: ticketSubject(row),
    payload: {
      ticketId: row.id,
      reason: systemText(reason),
      openForMs: Math.max(0, (row.resolvedAt ?? new Date()).getTime() - row.createdAt.getTime()),
    },
  });
}

// The audit subject of a ticket: the record that opened it, plus the ticket.
function ticketSubject(row: Row): AuditSubject {
  return {
    changeRequestId: row.changeRequestId,
    activityRecordId: row.activityRecordId,
    activityType: row.activityType,
    ...(row.phaseId !== null && { phaseId: row.phaseId }),
    ticketId: row.id,
  };
}

function mapRow(row: Row): InteractiveTicketRow {
  return {
    id: row.id,
    changeRequestId: row.changeRequestId,
    phaseId: row.phaseId,
    activityType: row.activityType,
    activityRecordId: row.activityRecordId,
    kind: row.kind as TicketKind,
    status: row.status as TicketStatus,
    outcome: row.outcome as TicketOutcome | null,
    comments: row.comments,
    crNumber: row.crNumber,
    crSlug: row.crSlug,
    repositoryId: row.repositoryId,
    worktreePath: row.worktreePath,
    branch: row.branch,
    stepKey: row.stepKey,
    promptSeed: row.promptSeed,
    priorComments: Array.isArray(row.priorComments) ? (row.priorComments as string[]) : [],
    assigneeUserId: row.assigneeUserId,
    correlationId: row.correlationId,
    createdAt: row.createdAt,
    resolvedAt: row.resolvedAt,
    resolvedByUserId: row.resolvedByUserId,
    startOptions: startOptionsOf(row.startOptions ?? null),
  };
}

// The stored start options, read back only as the shape they were written in.
function startOptionsOf(value: Prisma.JsonValue): TicketStartOptions | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const fields = new Map(Object.entries(value));
  const mode = fields.get('permissionMode');
  const extra = fields.get('extraInstructions');
  return {
    ...(mode === 'bypassPermissions' && { permissionMode: 'bypassPermissions' as const }),
    ...(typeof extra === 'string' && { extraInstructions: extra }),
  };
}

// The partial unique index reaches the model API as Prisma's P2002.
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002'
  );
}

function slotWhere(slot: TicketSlot): Prisma.InteractiveTicketWhereInput {
  return {
    changeRequestId: slot.changeRequestId,
    phaseId: slot.phaseId,
    activityType: slot.activityType,
    stepKey: slot.stepKey,
  };
}

export class PrismaInteractiveTicketService implements IInteractiveTicketService {
  constructor(private readonly prisma: PrismaClient) {}

  // The slot's open ticket in the CR's current run (activity-data-model 5.1): the step key repeats
  // across runs, so an earlier run's ticket left pending never answers for this run's slot.
  async findPendingForSlot(slot: TicketSlot): Promise<InteractiveTicketRow | null> {
    const rows = await this.prisma.interactiveTicket.findMany({
      where: { ...slotWhere(slot), status: 'pending' },
      orderBy: { createdAt: 'desc' },
    });
    const [row] = await this.inCurrentRuns(rows);
    return row ? mapRow(row) : null;
  }

  // The tickets whose record is in its CR's current run (`inCurrentRun`): a CR that never had a
  // run, a record with no run (from before run history) and a ticket whose record is gone are
  // kept; a CR whose runs are all over (a stranded reset's draft) keeps only those. Order kept.
  private async inCurrentRuns<T extends { activityRecordId: string }>(rows: T[]): Promise<T[]> {
    if (rows.length === 0) return rows;
    const records = await attemptRunsIn(
      this.prisma,
      rows.map((r) => r.activityRecordId),
    );
    // Each CR's current run, from its CR store document (one-cr-store 6.1).
    const crIds = [...new Set(records.map((r) => r.changeRequestId))];
    const runs = new Map(
      await Promise.all(
        crIds.map(async (crId) => [crId, await currentRunOf(this.prisma, crId)] as const),
      ),
    );
    const kept = new Map(
      records.map((r) => {
        const of = runs.get(r.changeRequestId);
        return [r.id, inCurrentRun(r.runId, of?.currentRunId ?? null, of?.hasRuns ?? false)];
      }),
    );
    return rows.filter((row) => kept.get(row.activityRecordId) ?? true);
  }

  async create(input: CreateTicketInput): Promise<InteractiveTicketRow> {
    const ctx = input.context;
    const cr = await this.prisma.changeRequest.findUnique({
      where: { id: ctx.changeRequestId },
      select: { id: true },
    });
    if (!cr) throw new ChangeRequestNotFoundError(ctx.changeRequestId);

    try {
      const row = await this.prisma.interactiveTicket.create({
        data: {
          changeRequestId: input.slot.changeRequestId,
          phaseId: input.slot.phaseId,
          activityType: input.slot.activityType,
          activityRecordId: input.activityRecordId,
          kind: input.kind,
          status: 'pending',
          crNumber: ctx.changeRequestNumber,
          crSlug: ctx.changeRequestSlug,
          repositoryId: ctx.repositoryId,
          worktreePath: ctx.worktreePath,
          branch: ctx.changeRequestBranch,
          stepKey: input.slot.stepKey,
          promptSeed: input.promptSeed,
          priorComments: input.priorComments,
          correlationId: ctx.correlationId,
        },
      });
      // The snapshot reads `openTickets`: every ticket write bumps here, in
      // the adapter, so no call site can forget it.
      await getCrChangeNotifier().bump(
        row.changeRequestId,
        'ticket.opened',
        row.phaseId ?? undefined,
      );
      // audit-pipeline Phase 2 — the record learns an interactive step exists
      // HERE: the workflow parks on a condition while the ticket is open and no
      // activity runs. Both the human and the session path pass this adapter.
      getAuditEmitter().emit({
        type: 'ticket.opened',
        correlationId: row.correlationId,
        subject: ticketSubject(row),
        payload: { ticketId: row.id, kind: row.kind as TicketKind, stepKey: row.stepKey },
      });
      return mapRow(row);
    } catch (error) {
      if (isUniqueViolation(error)) throw new TicketSlotOccupiedError(input.slot);
      throw error;
    }
  }

  async claim(id: string, userId: string): Promise<InteractiveTicketRow | null> {
    // Compare-and-set on a null assignee, like `resolve` is on `pending`:
    // two developers opening the same step race in the DB, not in a read.
    await this.prisma.interactiveTicket.updateMany({
      where: { id, status: 'pending', assigneeUserId: null },
      data: { assigneeUserId: userId },
    });
    return this.findById(id);
  }

  async resolve(id: string, outcome: ResolveTicketOutcome): Promise<InteractiveTicketRow | null> {
    const { count } = await this.prisma.interactiveTicket.updateMany({
      where: { id, status: 'pending' },
      data: {
        status: 'resolved',
        outcome: outcome.outcome,
        comments: outcome.comments ?? null,
        resolvedAt: new Date(),
        resolvedByUserId: outcome.resolvedByUserId,
      },
    });
    const row = await this.prisma.interactiveTicket.findUnique({ where: { id } });
    if (!row) throw new InteractiveTicketNotFoundError(id);
    if (count === 0) return null;
    await getCrChangeNotifier().bump(
      row.changeRequestId,
      'ticket.resolved',
      row.phaseId ?? undefined,
    );
    // Only the resolve that won the compare-and-set is a fact.
    getAuditEmitter().emit({
      type: 'ticket.resolved',
      correlationId: row.correlationId,
      subject: ticketSubject(row),
      payload: {
        ticketId: row.id,
        outcome: row.outcome ?? outcome.outcome,
        openForMs: Math.max(0, (row.resolvedAt ?? new Date()).getTime() - row.createdAt.getTime()),
        // Who answered and what they wrote (_plans/cr-retro/detailed-design.md §4, 1.9b).
        ...(row.resolvedByUserId !== null && { resolvedBy: row.resolvedByUserId }),
        ...(row.comments !== null && row.comments !== '' && { comment: personText(row.comments) }),
      },
    });
    return mapRow(row);
  }

  async cancel(id: string, reason: string): Promise<InteractiveTicketRow> {
    const existing = await this.prisma.interactiveTicket.findUnique({ where: { id } });
    if (!existing) throw new InteractiveTicketNotFoundError(id);
    const row = await this.prisma.interactiveTicket.update({
      where: { id },
      data: { status: 'cancelled', comments: reason, resolvedAt: new Date() },
    });
    await getCrChangeNotifier().bump(
      row.changeRequestId,
      'ticket.cancelled',
      row.phaseId ?? undefined,
    );
    // Only a ticket that was still open is a fact: `cancel` overwrites whatever status the
    // ticket had, and a resolved one was already answered.
    if (existing.status === 'pending') cancelledFact(row, reason);
    return mapRow(row);
  }

  async cancelPending(
    changeRequestId: string,
    reason: string,
    slot?: TicketSlot,
  ): Promise<InteractiveTicketRow[]> {
    const where: Prisma.InteractiveTicketWhereInput = {
      ...(slot === undefined ? { changeRequestId } : slotWhere(slot)),
      status: 'pending',
    };
    const pending = await this.prisma.interactiveTicket.findMany({
      where,
      select: { id: true },
    });
    if (pending.length === 0) return [];
    const ids = pending.map((p) => p.id);
    // Guarded on status again: a ticket resolved between the read and the
    // write is left as resolved.
    await this.prisma.interactiveTicket.updateMany({
      where: { id: { in: ids }, status: 'pending' },
      data: { status: 'cancelled', comments: reason, resolvedAt: new Date() },
    });
    const rows = await this.prisma.interactiveTicket.findMany({
      where: { id: { in: ids }, status: 'cancelled' },
      orderBy: { createdAt: 'asc' },
    });
    if (cappedSlot(reason, slot)) {
      // A spent session cap parks the step with its slot's record still
      // `waiting` (failures-always-visible 1.2): close it `blocked`, with the
      // reason, so the step reads as what it is. Only while it is waiting — a
      // record that already closed keeps its own outcome.
      await updateAttemptsWhileIn(
        this.prisma,
        rows.map((r) => r.activityRecordId),
        ['waiting'],
        { status: 'blocked', errorMessage: reason, completedAt: new Date() },
      );
    }
    // One bump for the batch — the page refetches once either way.
    if (rows.length > 0) await getCrChangeNotifier().bump(changeRequestId, 'ticket.cancelled');
    // Each was pending when read and is cancelled now; one resolved in between is not here.
    for (const row of rows) cancelledFact(row, reason);
    return rows.map((r) => mapRow(r));
  }

  async setStartOptions(id: string, options: TicketStartOptions | null): Promise<void> {
    await this.prisma.interactiveTicket.updateMany({
      where: { id },
      data: { startOptions: options === null ? Prisma.DbNull : { ...options } },
    });
  }

  async findById(id: string): Promise<InteractiveTicketRow | null> {
    const row = await this.prisma.interactiveTicket.findUnique({ where: { id } });
    return row ? mapRow(row) : null;
  }

  // The CR's pending tickets of its current run (activity-data-model 5.1).
  async listPendingForCr(changeRequestId: string): Promise<InteractiveTicketRow[]> {
    const rows = await this.prisma.interactiveTicket.findMany({
      where: { changeRequestId, status: 'pending' },
      orderBy: { createdAt: 'asc' },
    });
    const kept = await this.inCurrentRuns(rows);
    return kept.map((r) => mapRow(r));
  }

  // Every CR's pending tickets, each of its own CR's current run (activity-data-model 5.1).
  async listPending(): Promise<InteractiveTicketRow[]> {
    const rows = await this.prisma.interactiveTicket.findMany({
      where: { status: 'pending' },
      orderBy: { createdAt: 'asc' },
    });
    const kept = await this.inCurrentRuns(rows);
    return kept.map((r) => mapRow(r));
  }
}

// A slot's cancel because its session cap was spent (`sessionCapResult`, the
// reason `session capped (<why>)`). A redo or a terminal cancel is neither:
// a redo re-dispatches the slot and a terminal cancel closes the CR.
function cappedSlot(reason: string, slot: TicketSlot | undefined): boolean {
  return slot !== undefined && reason.startsWith(SESSION_CAPPED_REASON);
}
