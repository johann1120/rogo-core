import type {
  CreateTicketInput,
  InteractiveTicketRow,
  ResolveTicketOutcome,
  TicketSlot,
  TicketStartOptions,
} from '../domain/interactive-ticket.js';

// The ticket store (architecture-review Phase 9). `pending` is the only live
// state; every lookup that feeds a decision reads pending rows only, so
// history (resolved / cancelled) accumulates without confusing the live
// state. The port contract in test/port-contracts/InteractiveTicketService
// .contract.ts is what both adapters must satisfy.
export interface IInteractiveTicketService {
  // The live slot: the one PENDING ticket for (cr, phase, activityType,
  // stepKey), else null. Never returns a resolved or cancelled row.
  findPendingForSlot(slot: TicketSlot): Promise<InteractiveTicketRow | null>;
  // Opens a pending ticket. Throws TicketSlotOccupiedError when the slot
  // already has a pending one (one pending ticket per slot).
  create(input: CreateTicketInput): Promise<InteractiveTicketRow>;
  // First-open ownership (vscode-producer-steps Phase 4). An agent assignment
  // is per ACTIVITY at a scope — repository, customer, client, global — and
  // never per person, so a step parked on a human belongs to whoever picks it
  // up, not to someone chosen in advance. This stamps that: compare-and-set
  // on a NULL assignee of a PENDING ticket, so the first claim wins and a
  // second developer opening the same step learns it is already someone's.
  //
  // Advisory, not a lock: the deliverable is a commit on the CR branch and
  // git decides who lands first. It exists so "two producers, one step
  // folder" is visible instead of silent, and so the reconciler has a real
  // owner to fall back on when a commit's author maps to no user.
  claim(id: string, userId: string): Promise<InteractiveTicketRow | null>;
  // Compare-and-set: resolves only a PENDING ticket
  // (UPDATE … WHERE id AND status='pending'). Returns null when the ticket
  // was not pending any more (already resolved/cancelled) — a second resolve
  // changes nothing. Throws InteractiveTicketNotFoundError only when no row
  // exists.
  resolve(id: string, outcome: ResolveTicketOutcome): Promise<InteractiveTicketRow | null>;
  // Close one ticket nobody will answer any more (its workflow is gone).
  // Status → `cancelled`; `reason` lands in comments.
  cancel(id: string, reason: string): Promise<InteractiveTicketRow>;
  // Cancel every PENDING ticket of a CR (no slot) or of one slot. Returns the
  // cancelled rows. Leaves resolved/cancelled rows and other slots alone.
  // Idempotent: a second call finds nothing pending and returns [].
  // A slot cancel whose reason starts with SESSION_CAPPED_REASON (a spent
  // session cap) also closes each cancelled ticket's record `blocked` with the
  // reason, while that record is still `waiting` (failures-always-visible 1.2).
  cancelPending(
    changeRequestId: string,
    reason: string,
    slot?: TicketSlot,
  ): Promise<InteractiveTicketRow[]>;
  findById(id: string): Promise<InteractiveTicketRow | null>;
  // Keeps what the ticket's hosted session was started with, for a re-open (02, `cr_step`);
  // null clears it. A missing ticket is nothing to do.
  setStartOptions(id: string, options: TicketStartOptions | null): Promise<void>;
  // The CR's pending tickets, oldest first.
  listPendingForCr(changeRequestId: string): Promise<InteractiveTicketRow[]>;
  // Every pending ticket, any kind — the reconciler's sweep evaluates each
  // one's deliverable at the CR branch head (git-derived done-ness).
  listPending(): Promise<InteractiveTicketRow[]>;
}

let _impl: IInteractiveTicketService | undefined;

export function registerInteractiveTicketService(impl: IInteractiveTicketService): void {
  _impl = impl;
}

export function getInteractiveTicketService(): IInteractiveTicketService {
  if (!_impl) {
    throw new Error('IInteractiveTicketService not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetInteractiveTicketService(): void {
  _impl = undefined;
}
