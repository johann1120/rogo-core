// Implementation phases and what each one has run — `cr-page`.

import type { ActivityRecordRow } from './activities';

export type PhaseStatus =
  | 'pending'
  | 'in_progress'
  | 'completed'
  | 'failed'
  | 'blocked'
  | 'cancelled';

export interface PhaseRow {
  id: string;
  changeRequestId: string;
  phaseNumber: number;
  phaseName: string;
  status: PhaseStatus;
  description: string | null;
  // Set by phase_committer; read back by phase_closer to assert a commit
  // exists. null when the phase produced no diff.
  commitSha: string | null;
}

export interface PhaseSnapshot {
  phase: PhaseRow;
  activityRecords: ActivityRecordRow[];
}
