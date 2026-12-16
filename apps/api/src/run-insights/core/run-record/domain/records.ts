// What the Run Record Store holds besides parts (_plans/cr-retro/run-analysis-service.md,
// "Storage"; the tables live in `run_insights` since 13).

import type { Gap, Manifest, PartRef, RecordKind } from './manifest.js';

export type CaptureState = 'final' | 'incomplete';

// An attempt's capture: its parts by role and what could not be built. Keyed by the record and
// its attempt number (a Temporal retry runs the same record again).
export interface AttemptCapture {
  activityRecordId: string;
  attemptNumber: number;
  changeRequestId: string;
  state: CaptureState;
  tries: number;
  capturedAt: Date;
  parts: PartRef[];
  gaps: Gap[];
}

export interface NewRecord {
  id: string;
  changeRequestId: string;
  crNumber: number;
  customerId: string | null;
  repositoryId: string | null;
  kind: RecordKind;
  // Which run of the CR it is of (`cr_state.generation`, 0 for the first): a final record is one
  // per (CR, generation) (_plans/one-redo-always-available.md 1.8), a snapshot is of the run
  // current as it was taken. Absent: 0.
  generation?: number;
  asOf: Date;
  crStatus: string | null;
  manifest: Manifest;
  manifestDigest: string;
  gaps: Gap[];
}

export interface StoredRecord extends NewRecord {
  generation: number;
  createdAt: Date;
}

// A record without its manifest: what a catalog lists.
export type RecordSummary = Omit<StoredRecord, 'manifest'>;

// A change request as it was when it started, kept so a record can be sealed after the CR row
// is gone.
export interface CrIdentity {
  changeRequestId: string;
  crNumber: number;
  customerId: string | null;
  repositoryId: string;
  baseSha: string | null;
  startedAt: Date | null;
  deletedAt: Date | null;
  // The CR row as it was deleted; null while it exists.
  row: Record<string, unknown> | null;
}
