// What the Run Recorder reads from Rogo's own tables (_plans/cr-retro/run-analysis-service.md,
// "The run record"). Rows travel as plain JSON (dates as ISO strings), exactly as the part keeps
// them; the few fields the recorder decides on are lifted out beside them.

export type JsonRow = Record<string, unknown>;

// How an attempt ran, for the gaps it is expected to have: a person's own editor (`user_session`)
// or a hosted session keeps no harness transcript Rogo can reach; a Null or system agent runs no
// model at all.
export type AttemptMode = 'headless' | 'auto_session' | 'user_session' | 'no_model';

export interface SessionRows {
  id: string;
  harness: string | null;
  providerSessionId: string | null;
  // As the harness reported them; null on a session from before they were recorded.
  transcriptFiles: string[] | null;
  row: JsonRow;
}

export interface AttemptRows {
  activityRecordId: string;
  attemptNumber: number;
  changeRequestId: string;
  activityType: string;
  status: string;
  mode: AttemptMode;
  captureReadyAt: Date | null;
  headAtStart: string | null;
  deliveredSha: string | null;
  deploySha: string | null;
  correlationId: string | null;
  startedAt: Date | null;
  // The CR's, for bundling and the cutoff.
  repositoryId: string;
  crNumber: number;
  crStartedAt: Date | null;
  targetBranch: string;
  // The `activity_records` row in full.
  record: JsonRow;
  sessions: SessionRows[];
  modelRequests: JsonRow[];
  turns: JsonRow[];
  comments: JsonRow[];
  tickets: { row: JsonRow; events: JsonRow[] }[];
}

// An attempt of a CR, as listed before its rows are read.
export interface AttemptKey {
  activityRecordId: string;
  attemptNumber: number;
  captureReady: boolean;
  // When its record was made: a final record holds the attempts made before its run ended.
  // Absent: always held.
  createdAt?: Date;
  // The run it is in (`cr_runs`, _plans/activity-data-model.md); null outside every run (the
  // intake, a record not yet placed). Absent: not read.
  runId?: string | null;
}

// How the CR's current run ended (`cr_state.lifecycle`, or the row's status for a CR without a
// state record).
export interface RunEnd {
  outcome: string;
  // Null when nothing recorded the moment.
  at: Date | null;
}

export interface CrRows {
  changeRequestId: string;
  crNumber: number;
  repositoryId: string;
  customerId: string | null;
  status: string;
  startedAt: Date | null;
  // When it ended: completed, failed or cancelled; null while it runs.
  endedAt: Date | null;
  // Which run of the CR is current (`cr_state.generation`; 0 for the first, and for a CR with no
  // state record). Every redo starts the next (_plans/one-redo-always-available.md 1.8).
  // Absent: 0.
  generation?: number;
  // How the current generation's run ended; null while it runs, and while a redo's next run is
  // being started (the state record already names the next generation, the row still the old
  // run's status). Absent: read from `status` and `endedAt`.
  runEnd?: RunEnd | null;
  baseSha: string | null;
  prUrl: string | null;
  targetBranch: string;
  // Repo-relative path of the CR's `requirements.md`.
  requirementsPath: string;
  // The `change_requests` row in full, and the org chain it sits in.
  row: JsonRow;
  org: JsonRow;
}

// A change request's review protocol (design-review-convergence 8.9): every gate's review
// threads as the store kept the fold, and its review follow-ups (the work item proposals keyed
// `review/<crId>/…`, with a person's decision). Read for the run audit's thread checks. A thread
// is read from the reviewer record that opened it (`activity_records.review_threads`, shaped as
// `LegacyReviewThread`, _plans/activity-data-model.md 5.2) and carries that record's
// `activityRecordId` and `runId`; both are null on a thread still in the legacy table.
export interface ReviewRows {
  threads: JsonRow[];
  followUps: JsonRow[];
}

export interface WorkflowEventRows {
  rows: JsonRow[];
  // Whether the log holds the CR's terminal `cr.workflow.*` event.
  hasTerminal: boolean;
}
