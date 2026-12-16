import type { FailureClass } from '@rogo/api-schemas';

// Row shape that mirrors what the activity executor writes via Prisma.
// Snake_case keys match the Prisma client field names so assertions in
// integration tests line up with their e2e counterparts. Lives in domain
// (not __fakes__) because production read models extend it.
export interface ActivityRecordRow {
  id: string;
  changeRequestId: string;
  phaseId: string | null;
  activityType: string;
  agentId: string | null;
  status: string;
  attemptNumber: number;
  maxAttempts: number;
  inputData: Record<string, unknown> | null;
  outputData: Record<string, unknown> | null;
  errorMessage: string | null;
  // The step's delivery failed after the record closed with the agent's
  // result (`post-run: <reason>`); `status` stays the agent's
  // (failures-always-visible 1.1). Optional so hand-built fixtures predating
  // the column stay valid.
  deliveryError?: string | null;
  // Why the attempt failed, typed (_plans/change-request-agent-interface.md 3.2). Optional so
  // hand-built fixtures predating the column stay valid; null on a record that did not fail.
  failureClass?: FailureClass | null;
  // The thrown error's cause chain (`error_detail`). Optional so hand-built fixtures stay valid;
  // only `attempts.get` / `attempts.find` read it.
  errorDetail?: unknown;
  correlationId: string | null;
  // The run the record is placed in (`run_id`, _plans/activity-data-model.md); null for the intake
  // and a record from before run history. Optional so hand-built fixtures stay valid. Readers scope
  // with `run-history-scope.ts`.
  runId?: string | null;
  // Git-derived done-ness: the sha the step's deliverable was projected from.
  // Optional so hand-built fixtures predating the column stay valid; the
  // adapters always set it.
  deliveredSha?: string | null;
  // Why this step ended the way it did, denormalised from the run's captured
  // tool calls at completion (agent-submit-reliability-and-diagnosis 1d).
  // `submitAttempts` is null for a step with no submit tool at all — "made no
  // submits" and "could not make one" are different facts. Optional so
  // hand-built fixtures predating the columns stay valid.
  submitAttempts?: number | null;
  lastRejection?: string | null;
  // Every refusal of the run (`SubmitRejection[]`), kept at close
  // (pipeline-efficiency #6). Null when not recorded.
  submitRejections?: unknown[] | null;
  sessionPath?: string | null;
  // Moved by every model turn and tool call while the step runs, at most every
  // 30 s (`progress-mark.ts`). Optional so hand-built fixtures predating the
  // column stay valid.
  lastProgressAt?: Date | null;
  // The worktree's HEAD as the executor started this activity
  // (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a): what a redo
  // returns the branch to. Optional so hand-built fixtures predating the
  // column stay valid; null on records from before it.
  headAtStart?: string | null;
  // What a run record keeps of the attempt (_plans/cr-retro/run-analysis-service.md,
  // phase 2). Optional so hand-built fixtures predating the columns stay valid;
  // null on records from before them.
  timing?: Record<string, unknown> | null;
  caps?: Record<string, unknown> | null;
  trigger?: Record<string, unknown> | null;
  documentsDelivered?: Record<string, unknown> | null;
  deploySha?: string | null;
  taskQueue?: string | null;
  // Set once every row of the attempt is written; the Run Recorder captures
  // only an attempt that has it.
  captureReadyAt?: Date | null;
  // The legacy review threads this record opened (`activity_records.review_threads`, jsonb), moved
  // there by the backfill; read through `legacyReviewThreadsOf`. Optional so hand-built fixtures
  // stay valid; absent or null on every record a live run wrote.
  reviewThreads?: unknown;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
