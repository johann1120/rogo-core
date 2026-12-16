// The logical slot a human/interactive ticket occupies. Its own module so
// both the ticket row (`interactive-ticket.ts`) and an agent's `waiting`
// result (`agent.ts`) can name it without importing each other.

// The logical slot a ticket occupies — NOT the activityRecordId (which
// changes every Temporal attempt). One PENDING ticket per slot, enforced by
// the partial unique index `interactive_tickets_pending_slot_key`
// (architecture-review Phase 9). `stepKey` is `<stepId>/cycle-<n>`, so a
// gate's second cycle is a new slot and gets its own ticket.
export interface TicketSlot {
  changeRequestId: string;
  phaseId: string | null;
  activityType: string;
  stepKey: string;
}
