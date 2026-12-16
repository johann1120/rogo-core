// What an analysis reads (_plans/cr-retro/run-analysis-service.md, 5.2). A caller names change
// requests and which of their records — the final one, a snapshot taken now, or the latest it has
// — or the record ids themselves; the service resolves that to a scope of record ids.

export type RecordChoice = 'final' | 'now' | 'latest';

export type RunScopeRequest = { crIds: string[]; as: RecordChoice } | { recordIds: string[] };

// One record a scope resolved to, or a final record a service looks for: the CR it belongs to,
// whose customer and repository, and whether it is the CR's final record or a snapshot.
export interface RecordRef {
  recordId: string;
  changeRequestId: string;
  customerId: string | null;
  repositoryId: string | null;
  kind: 'final' | 'snapshot';
  // Which run of the CR it is of (`cr_state.generation`, 0 for the first;
  // _plans/one-redo-always-available.md 1.8). Absent: 0.
  generation?: number;
  // The CR's status the record was made at.
  crStatus: string | null;
  createdAt: Date;
}

// Resolved: the records read, and the CR each belongs to.
export interface RunScope {
  records: RecordRef[];
}

// A walk over final records in seal order (_plans/cr-retro/run-audit-service.md, 2.0): start from
// a moment, then pass each page's `next` until it is null.
export type FinalRecordsCursor = { since: Date } | { after: string };

export interface FinalRecordsPage {
  // Oldest sealed first.
  records: RecordRef[];
  // Where the next page starts; null once a page came back short.
  next: FinalRecordsCursor | null;
}

export class ScopeUnresolvedError extends Error {
  constructor(readonly reason: string) {
    super(`run scope: ${reason}`);
    this.name = 'ScopeUnresolvedError';
  }
}
