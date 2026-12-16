// What is already captured (_plans/cr-retro/run-analysis-service.md, 3.3): the one read of the
// Run Record Store allowed outside the Run Analysis Service — the recorder's idempotence and part
// sharing, and the sweeper, read it (rule.run-record-read-only-by-analysis). It never returns a
// part's body.

import type { AttemptCapture, CrIdentity } from '../domain/records.js';

export interface CaptureLedger {
  captureOf(activityRecordId: string, attemptNumber: number): Promise<AttemptCapture | null>;
  capturesOf(changeRequestId: string): Promise<AttemptCapture[]>;
  // The id of the CR's final record of that generation (_plans/one-redo-always-available.md 1.8),
  // when it has one; without a generation, of its latest generation that has one.
  finalRecordOf(changeRequestId: string, generation?: number): Promise<string | null>;
  // Only CRs started at or after this moment get records.
  recordingSince(): Promise<Date>;
  identityOf(changeRequestId: string): Promise<CrIdentity | null>;
  // Which of these digests are stored already.
  storedDigests(digests: readonly string[]): Promise<Set<string>>;
}
