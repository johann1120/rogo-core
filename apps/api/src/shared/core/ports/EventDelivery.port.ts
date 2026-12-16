// Durable transport deliveries share the existing signal outbox table, but are a distinct
// lane: signal queries never read or mark these rows, even when their type is cr.signal.*.
export interface NewEventDelivery {
  eventId: string;
  envelope: string;
  at: Date;
}

export interface EventDeliveryRow {
  id: string;
  envelope: string;
  attempts: number;
  lastError: string | null;
}

export interface IEventDeliveryWriter<Transaction = unknown> {
  writeEventIn(tx: Transaction, event: NewEventDelivery): Promise<void>;
}

export interface IEventDeliveryOutbox {
  pendingEvents(limit: number): Promise<EventDeliveryRow[]>;
  markEventPublished(id: string, at: Date): Promise<void>;
  markEventFailed(id: string, error: string): Promise<void>;
  exclusivelyEvents<T>(relay: () => Promise<T>): Promise<T | null>;
}

export interface IEventTransport {
  // Per-connection readiness, including any backlog handoff; run at boot even with no queue.
  prepare?(): Promise<void>;
  // Envelope contains the exact ordered Redis fields. A delivery id enables transport retry
  // deduplication; it is not a wire eventId and never changes the envelope.
  publishEnvelope(envelope: string, deliveryId?: string): Promise<void>;
}
