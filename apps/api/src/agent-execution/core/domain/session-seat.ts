// Where a headless step's session sits in a change request (_plans/mvp-rework/01-session-resume.md,
// Decision 2) — a leaf of its own, so the agent's context can carry it without importing the
// anchor rules (`session-anchor.ts`), which read the agent's own types. `stepId` is the run's step
// id (`runStepId`), which already carries the phase, the activity type and a panel member; the
// rest is kept beside it so a person (04) and the recovery can name the seat without parsing it.
export interface SessionSeat {
  readonly changeRequestId: string;
  readonly stepId: string;
  readonly phaseId: string | null;
  readonly cycle: number | null;
  readonly activityType: string;
  readonly member: string | null;
  // The run the seat is in (`cr_runs.number`, _plans/activity-data-model.md); absent or 1 keeps the
  // session key as it was before run history (`stepSessionKey`).
  readonly run?: number | null;
}

export interface RoundSessions {
  readonly earlier: readonly SessionSeat[];
  readonly accepted: (activityRecordId: string) => Promise<boolean>;
}
