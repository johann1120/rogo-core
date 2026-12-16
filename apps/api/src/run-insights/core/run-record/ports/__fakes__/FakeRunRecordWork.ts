// What is left to record, as a test sets it: the sweeper's view of the database.

import type { PendingAttempt, RunRecordWork } from '../RunRecordWork.port.js';

export class FakeRunRecordWork implements RunRecordWork {
  attempts: PendingAttempt[] = [];
  seals: string[] = [];
  identities: string[] = [];

  pendingAttempts(limit: number): Promise<PendingAttempt[]> {
    return Promise.resolve(this.attempts.slice(0, limit));
  }

  pendingSeals(limit: number): Promise<string[]> {
    return Promise.resolve(this.seals.slice(0, limit));
  }

  pendingIdentities(limit: number): Promise<string[]> {
    return Promise.resolve(this.identities.slice(0, limit));
  }
}
