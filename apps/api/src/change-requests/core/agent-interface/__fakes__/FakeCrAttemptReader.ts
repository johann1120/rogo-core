// CrAttemptReader in memory: canned attempts by record id; a record with none set reads null,
// as a record that does not exist would. Every id asked is kept.

import type { CrAttemptRead, CrAttemptReader } from '../CrAttemptReader.port.js';

export class FakeCrAttemptReader implements CrAttemptReader {
  readonly asked: string[] = [];
  private readonly reads = new Map<string, CrAttemptRead>();

  set(read: CrAttemptRead): void {
    this.reads.set(read.activityRecordId, read);
  }

  read(activityRecordId: string): Promise<CrAttemptRead | null> {
    this.asked.push(activityRecordId);
    return Promise.resolve(this.reads.get(activityRecordId) ?? null);
  }
}
