// The sealed outbox (_plans/cr-retro/run-analysis-service.md, 4.7): a final record's row is
// written with it, and a relay publishes `cr.run_record.sealed` from here, so the recorder never
// publishes an event itself and a crash between seal and publish loses nothing.

export interface SealedNotice {
  recordId: string;
  changeRequestId: string;
  createdAt: Date;
}

export interface SealedOutbox {
  // Oldest first.
  undelivered(limit: number): Promise<SealedNotice[]>;
  markDelivered(recordId: string): Promise<void>;
}
