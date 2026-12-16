// In-memory IInteractiveTicketService. Same semantics as the Prisma adapter
// (test/port-contracts/InteractiveTicketService.contract.ts holds both to
// them): pending-only slot lookups, one pending ticket per slot,
// compare-and-set resolve.

import type {
  CreateTicketInput,
  InteractiveTicketRow,
  ResolveTicketOutcome,
  TicketSlot,
  TicketStartOptions,
} from '../../../../agent-execution/core/domain/interactive-ticket.js';
import type { IInteractiveTicketService } from '../../../../agent-execution/core/ports/InteractiveTicketService.port.js';
import { SESSION_CAPPED_REASON } from '../../../../change-requests/core/domain/park.js';
import { inCurrentRun } from '../../../../change-requests/core/domain/run-history-scope.js';
import { getCrChangeNotifier } from '../../../../change-requests/core/ports/CrChangeNotifier.port.js';
import { InteractiveTicketNotFoundError, TicketSlotOccupiedError } from '../../domain/errors.js';

import { fakeRunScope } from './fake-cr-runs.js';
import { fakeUuid, type InMemoryStore } from './store.js';

function inSlot(t: InteractiveTicketRow, slot: TicketSlot): boolean {
  return (
    t.changeRequestId === slot.changeRequestId &&
    t.phaseId === slot.phaseId &&
    t.activityType === slot.activityType &&
    t.stepKey === slot.stepKey
  );
}

export class FakeInteractiveTicketService implements IInteractiveTicketService {
  // Each CR's current run is read from its CR store document (one-cr-store 6.1), so the pending
  // readers keep the current run's tickets (a ticket's run is its record's `runId`,
  // activity-data-model 5.1); a CR with no run keeps every pending ticket.
  constructor(private readonly store: InMemoryStore) {}

  async findPendingForSlot(slot: TicketSlot): Promise<InteractiveTicketRow | null> {
    for (const t of this.store.interactiveTickets.values()) {
      if (t.status === 'pending' && inSlot(t, slot) && this.inCurrentRun(t)) return t;
    }
    return null;
  }

  // As the Prisma adapter: the ticket's record in its CR's current run; a record with no run (or
  // none) kept; a CR that never had a run keeps every ticket, one whose runs are over only those.
  private inCurrentRun(t: InteractiveTicketRow): boolean {
    const { currentRunId, hasRuns } = fakeRunScope(this.store, t.changeRequestId);
    return inCurrentRun(
      this.store.activityRecords.get(t.activityRecordId)?.runId,
      currentRunId,
      hasRuns,
    );
  }

  async create(input: CreateTicketInput): Promise<InteractiveTicketRow> {
    // One pending ticket per slot in ANY run, as the database's partial unique index holds it.
    const occupied = [...this.store.interactiveTickets.values()].some(
      (t) => t.status === 'pending' && inSlot(t, input.slot),
    );
    if (occupied) {
      throw new TicketSlotOccupiedError(input.slot);
    }
    const ctx = input.context;
    const id = fakeUuid();
    const row: InteractiveTicketRow = {
      id,
      changeRequestId: input.slot.changeRequestId,
      phaseId: input.slot.phaseId,
      activityType: input.slot.activityType,
      activityRecordId: input.activityRecordId,
      kind: input.kind,
      status: 'pending',
      outcome: null,
      comments: null,
      crNumber: ctx.changeRequestNumber,
      crSlug: ctx.changeRequestSlug,
      repositoryId: ctx.repositoryId,
      worktreePath: ctx.worktreePath,
      branch: ctx.changeRequestBranch,
      stepKey: input.slot.stepKey,
      promptSeed: input.promptSeed,
      priorComments: input.priorComments,
      assigneeUserId: null,
      correlationId: ctx.correlationId,
      createdAt: new Date(),
      resolvedAt: null,
      resolvedByUserId: null,
    };
    this.store.interactiveTickets.set(id, row);
    // Same seams as the Prisma adapter: every ticket write bumps here.
    await getCrChangeNotifier().bump(
      row.changeRequestId,
      'ticket.opened',
      row.phaseId ?? undefined,
    );
    return row;
  }

  async claim(id: string, userId: string): Promise<InteractiveTicketRow | null> {
    const t = this.store.interactiveTickets.get(id);
    if (!t) return null;
    if (t.status === 'pending' && t.assigneeUserId === null) t.assigneeUserId = userId;
    return t;
  }

  async resolve(id: string, outcome: ResolveTicketOutcome): Promise<InteractiveTicketRow | null> {
    const t = this.store.interactiveTickets.get(id);
    if (!t) throw new InteractiveTicketNotFoundError(id);
    if (t.status !== 'pending') return null;
    t.status = 'resolved';
    t.outcome = outcome.outcome;
    t.comments = outcome.comments ?? null;
    t.resolvedAt = new Date();
    t.resolvedByUserId = outcome.resolvedByUserId;
    await getCrChangeNotifier().bump(t.changeRequestId, 'ticket.resolved', t.phaseId ?? undefined);
    return t;
  }

  async cancel(id: string, reason: string): Promise<InteractiveTicketRow> {
    const t = this.store.interactiveTickets.get(id);
    if (!t) throw new InteractiveTicketNotFoundError(id);
    t.status = 'cancelled';
    t.comments = reason;
    t.resolvedAt = new Date();
    await getCrChangeNotifier().bump(t.changeRequestId, 'ticket.cancelled', t.phaseId ?? undefined);
    return t;
  }

  async cancelPending(
    changeRequestId: string,
    reason: string,
    slot?: TicketSlot,
  ): Promise<InteractiveTicketRow[]> {
    const cancelled: InteractiveTicketRow[] = [];
    for (const t of this.store.interactiveTickets.values()) {
      if (t.status !== 'pending' || t.changeRequestId !== changeRequestId) continue;
      if (slot !== undefined && !inSlot(t, slot)) continue;
      t.status = 'cancelled';
      t.comments = reason;
      t.resolvedAt = new Date();
      cancelled.push(t);
    }
    // Same as the Prisma adapter: a spent session cap closes the slot's
    // waiting record `blocked`, with the reason.
    if (slot !== undefined && reason.startsWith(SESSION_CAPPED_REASON)) {
      for (const t of cancelled) {
        const record = this.store.activityRecords.get(t.activityRecordId);
        if (record?.status !== 'waiting') continue;
        this.store.activityRecords.set(record.id, {
          ...record,
          status: 'blocked',
          errorMessage: reason,
          completedAt: new Date(),
          updatedAt: new Date(),
        });
      }
    }
    if (cancelled.length > 0) await getCrChangeNotifier().bump(changeRequestId, 'ticket.cancelled');
    return cancelled;
  }

  async setStartOptions(id: string, options: TicketStartOptions | null): Promise<void> {
    const ticket = this.store.interactiveTickets.get(id);
    if (ticket !== undefined) {
      this.store.interactiveTickets.set(id, {
        ...ticket,
        startOptions: options === null ? null : { ...options },
      });
    }
  }

  async findById(id: string): Promise<InteractiveTicketRow | null> {
    return this.store.interactiveTickets.get(id) ?? null;
  }

  async listPendingForCr(changeRequestId: string): Promise<InteractiveTicketRow[]> {
    return [...this.store.interactiveTickets.values()].filter(
      (t) =>
        t.changeRequestId === changeRequestId && t.status === 'pending' && this.inCurrentRun(t),
    );
  }

  async listPending(): Promise<InteractiveTicketRow[]> {
    return [...this.store.interactiveTickets.values()].filter(
      (t) => t.status === 'pending' && this.inCurrentRun(t),
    );
  }
}
