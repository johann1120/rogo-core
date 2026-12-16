// What is left to record (_plans/cr-retro/run-analysis-service.md, 4.5): read by the sweeper.
// Every answer is bounded and limited to change requests started at or after the cutoff
// (`recording_since`).

export interface PendingAttempt {
  activityRecordId: string;
  attemptNumber: number;
  changeRequestId: string;
}

export interface RunRecordWork {
  // Capture-ready attempts with no final capture, oldest first.
  pendingAttempts(limit: number): Promise<PendingAttempt[]>;
  // Change requests whose current run ended (completed, failed, cancelled) with no final record of
  // its generation, or that were deleted with none at all, oldest first.
  pendingSeals(limit: number): Promise<string[]>;
  // Started change requests whose identity is not kept yet.
  pendingIdentities(limit: number): Promise<string[]>;
}
