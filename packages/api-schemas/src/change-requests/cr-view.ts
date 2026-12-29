import { z } from 'zod';
import { crCheckWaiverSchema, crSubmissionBindingSchema } from './check-waiver.js';
import { stopPointSourceSchema } from './stop-point.js';

export {
  type CrCheckWaiver,
  type CrSubmissionBinding,
  crCheckWaiverSchema,
  crSubmissionBindingSchema,
} from './check-waiver.js';

import { crProgressStateSchema } from './cr-state.js';
import { functionalAreaRevisedBySchema } from './functional-area-list.js';
import { personAskStateSchema } from './human-loop/person-ask.js';

// The CR document (_plans/one-cr-store.md): every fact about one change request that the CR store
// (`ICrStore`, apps/api/src/change-requests/core/ports/CrStore.port.ts) holds in its `cr.doc`,
// read and written only through it. Each fact moves in as a section of its own — a `CrChange` and
// its rule (`core/domain/cr-store/`) beside it; a section absent is one no change has written yet.
// Big, append-only facts (attempts, documents, transcripts) are the store's child collections, not
// sections here.

// 2: the CR's own records moved in (Phase 6.3, 6.4: redos, step-ins, comments, review threads,
// merge conflicts, decision actions, the functional area list).
// 3: the workflow's progress moved in (Phase 8: `progress`, what `change_requests.cr_state` held).
export const CR_VIEW_SCHEMA_VERSION = 3;

const iso = z.iso.datetime();
// A JSON object as stored: its shape is the writer's (each change's rule parses it with its own
// schema on the way in), read back as stored so a row written by an older shape still reads.
const stored = z.record(z.string(), z.unknown());

// A run's ask of the person (Phase 4; _plans/mvp-rework/05-asking-the-person.md): the row
// `change_requests.person_asks` kept, times as ISO strings. `drafted` once the tool stored it,
// `asked` once its ticket is open (or a hosted session showed it), `withdrawn` when never shown or
// closed by a restart; after `asked` its ticket is the lifecycle.
export const crViewAskSchema = z.strictObject({
  id: z.string().min(1),
  phaseId: z.string().nullable(),
  activityType: z.string().min(1),
  // `<stepId>/cycle-<n>`: the slot the step waits on.
  stepKey: z.string().min(1),
  // The asking attempt.
  activityRecordId: z.string().min(1),
  state: personAskStateSchema,
  ticketId: z.string().nullable(),
  // The provider session the answer resumes.
  sessionId: z.string().nullable(),
  // The step's session key (`step:<id>`), its `headless_run` conversation.
  sessionKey: z.string().nullable(),
  items: z.array(stored),
  judge: stored,
  answers: z.array(stored).nullable(),
  // An answer is being accepted; cleared when it is refused.
  claimedAt: iso.nullable(),
  answeredBy: z.string().nullable(),
  answeredAt: iso.nullable(),
  // The re-run read the answers.
  deliveredAt: iso.nullable(),
  createdAt: iso,
});
export type CrViewAsk = z.infer<typeof crViewAskSchema>;

// The change request's stop (Phases 7.5, 7.6; _plans/mvp-rework/10-cr-orchestration.md): `after`
// is the one parameter, held once and set at the start (`stopSet`); where the run is against it —
// `before` it, `arrived` and waiting, `left` (released or redone away) or `passed` with no wait — is
// written by the run itself (`stopReached`), each arrival a new `epoch`.
export const crViewStopSchema = z.strictObject({
  source: stopPointSourceSchema.optional(),
  predecessorsOverridden: z.literal(true).optional(),
  after: z.string().min(1).nullable(),
  state: z.enum(['before', 'arrived', 'left', 'passed']),
  // The step index the run waits in front of; null before the first arrival or pass.
  stepIndex: z.number().int().nonnegative().nullable(),
  epoch: z.number().int().nonnegative(),
  arrivedAt: iso.nullable(),
  leftAt: iso.nullable(),
  passedAt: iso.nullable(),
});
export type CrViewStop = z.infer<typeof crViewStopSchema>;

// A verifier dispute the change request's doer asked the person about (Phase 7.4;
// verified-review-cycle 3.4): the ask, the run, and each disputed claim with the verifier's standing
// verdict — a review-bench entry (`pnpm review:bench -- --disputes`).
export const crViewDisputeSchema = z.strictObject({
  at: iso,
  askId: z.string().min(1),
  activityRecordId: z.string().min(1),
  activityType: z.string().min(1),
  stepKey: z.string().min(1),
  claims: z.array(z.strictObject({ claim: stored, verdict: stored })),
});
export type CrViewDispute = z.infer<typeof crViewDisputeSchema>;
// ── The CR's own records (Phase 6.3, 6.4): redos, step-ins, step comments, review threads, merge
// conflicts, decision actions and functional area list revisions — each the row of its old table
// kept whole (its id unchanged), the change request's id left out (the document is its), times as
// ISO strings. JSON columns are read as stored; each change's rule parses them on the way in.

// A person's redo of a finished step (`change_requests.redo_requests`). Its id is the one every
// run-history round and merge conflict names.
export const crViewRedoSchema = z.strictObject({
  id: z.string().min(1),
  // 1, 2… per change request.
  number: z.number().int().min(1),
  stepIndex: z.number().int(),
  phaseId: z.string().nullable(),
  // The target step's key prefix, with its separator.
  stepKey: z.string(),
  label: z.string(),
  instructions: z.string().nullable(),
  updateBase: z.boolean(),
  // The preview the person confirmed, as it was.
  replaces: z.unknown(),
  requestedBy: z.string(),
  requestedAt: iso,
  headBefore: z.string().nullable(),
  resetTo: z.string().nullable(),
  baseAfter: z.string().nullable(),
  conflict: z.array(z.string()).nullable(),
  phasesSupersededAt: iso.nullable(),
  appliedAt: iso.nullable(),
  outcome: z.enum(['applied', 'update_conflicted', 'failed', 'superseded']).nullable(),
  reason: z.string().nullable(),
  executionId: z.string().nullable(),
});
export type CrViewRedo = z.infer<typeof crViewRedoSchema>;

// A person stepping into a running step (`change_requests.step_ins`).
export const crViewStepInSchema = z.strictObject({
  id: z.string().min(1),
  // The attempt stepped into; moved to the successor attempt after an interrupted end.
  activityRecordId: z.string().min(1),
  stepKey: z.string(),
  phaseId: z.string().nullable(),
  mode: z.enum(['steer', 'copy']),
  requestedBy: z.string(),
  conversationId: z.string().nullable(),
  outcome: z.enum([
    'pending',
    'stopped',
    'too_late',
    'withdrawn',
    'carried_on',
    'superseded',
    'open',
    'closed',
  ]),
  anchor: stored.nullable(),
  requestedAt: iso,
  stoppedAt: iso.nullable(),
  endedAt: iso.nullable(),
  stopWaitMs: z.number().int().nullable(),
  carryOnMessage: z.string().nullable(),
  carriedOnBy: z.string().nullable(),
  carriedOnAt: iso.nullable(),
  carryOnRecordId: z.string().nullable(),
  carryOnResumed: z.boolean().nullable(),
});
export type CrViewStepIn = z.infer<typeof crViewStepInSchema>;

// A person's step-in request and notes for a running step's slot (one-cr-store 7.1), what Redis
// kept under `rogo:run:step-in:<crId>:<stepKey>` and `rogo:run:notes:<crId>:<stepKey>`. Keyed by
// the slot (`<stepId>--<activityType>/cycle-<n>`), not the attempt, so a re-run of the same slot
// after a worker restart still sees the request. Both expire 24 h after they were left (`at`): an
// unread note never reaches a later run of the slot. A note is taken once, by the run's watch.
export const crViewRunRequestSchema = z.strictObject({
  stepInId: z.string().min(1),
  // The person's `sub`, and their display name when known.
  by: z.string().min(1),
  byName: z.string().optional(),
  at: iso,
});
export type CrViewRunRequest = z.infer<typeof crViewRunRequestSchema>;

export const crViewRunNoteSchema = z.strictObject({
  id: z.string().min(1),
  text: z.string(),
  by: z.string().min(1),
  byName: z.string().optional(),
  // Who it is from: a person's copy of the run (absent: written before this field), or whoever
  // manages the change request — an agent's `note_to_run`, Rogo's own after a skip.
  from: z.enum(['copy', 'manager']).optional(),
  at: iso,
});
export type CrViewRunNote = z.infer<typeof crViewRunNoteSchema>;

export const crViewInterventionSchema = z.strictObject({
  stepKey: z.string().min(1),
  request: crViewRunRequestSchema.nullable(),
  // Oldest first.
  notes: z.array(crViewRunNoteSchema),
});
export type CrViewIntervention = z.infer<typeof crViewInterventionSchema>;

export const stepCommentDispositionSchema = z.strictObject({
  kind: z.literal('deferred'),
  deliveryId: z.string().min(1),
});
export type StepCommentDisposition = z.infer<typeof stepCommentDispositionSchema>;

// A comment filed on an attempt (`change_requests.step_comments`): a reviewer's reject.
export const crViewStepCommentSchema = z.strictObject({
  id: z.string().min(1),
  activityRecordId: z.string().min(1),
  authorType: z.string(),
  authorId: z.string().nullable(),
  commentText: z.string(),
  isResolved: z.boolean(),
  createdAt: iso,
  disposition: stepCommentDispositionSchema.optional(),
});
export type CrViewStepComment = z.infer<typeof crViewStepCommentSchema>;

// A legacy review thread (`change_requests.review_threads`): nothing writes one any more; the run
// record and its audit read them.
export const crViewReviewThreadSchema = z.strictObject({
  id: z.string().min(1),
  stepId: z.string(),
  threadId: z.string(),
  obligationId: z.string().nullable(),
  anchor: z.string().nullable(),
  openedBy: z.unknown(),
  reviewers: z.unknown(),
  openedCycle: z.number().int(),
  state: z.string(),
  disagreeRounds: z.number().int(),
  blocking: z.boolean(),
  outOfScope: z.boolean(),
  escalatedCycle: z.number().int().nullable(),
  messages: z.unknown(),
  createdAt: iso,
  updatedAt: iso,
});
export type CrViewReviewThread = z.infer<typeof crViewReviewThreadSchema>;

// One conflict of a merge conflict (`change_requests.base_conflict_items`).
export const crViewBaseConflictItemSchema = z.strictObject({
  id: z.string().min(1),
  path: z.string(),
  ordinal: z.number().int(),
  kind: z.enum(['text', 'file']),
  why: z.string().nullable(),
  leftPath: z.string().nullable(),
  rightPath: z.string().nullable(),
  left: z.string().nullable(),
  right: z.string().nullable(),
  base: z.string().nullable(),
  contextBefore: z.string(),
  contextAfter: z.string(),
  startLine: z.number().int().nullable(),
  proposal: z
    .strictObject({
      choice: z.enum(['left', 'right', 'merged']),
      text: z.string().nullable(),
      why: z.array(z.string()),
    })
    .nullable(),
  decision: z
    .strictObject({
      outcome: z.enum(['approved', 'edited', 'left', 'right']),
      text: z.string().nullable(),
      by: z.string(),
      at: iso,
    })
    .nullable(),
  createdAt: iso,
  updatedAt: iso,
});
export type CrViewBaseConflictItem = z.infer<typeof crViewBaseConflictItemSchema>;

// A merge conflict with the target branch (`change_requests.base_conflicts`), its conflicts in
// order.
export const crViewBaseConflictSchema = z.strictObject({
  id: z.string().min(1),
  recordIds: z.array(z.string()),
  source: z.enum(['check', 'redo']),
  // The redo whose update from the target conflicted; one of `redos`.
  redoRequestId: z.string().nullable(),
  activityType: z.string(),
  targetBranch: z.string(),
  targetSha: z.string(),
  oursSha: z.string(),
  commits: z.array(z.strictObject({ sha: z.string(), subject: z.string() })),
  commitsTotal: z.number().int(),
  files: z.array(z.string()),
  status: z.enum(['open', 'superseded', 'resolved']),
  proposalState: z.enum(['queued', 'running', 'proposed', 'failed']),
  proposalError: z.string().nullable(),
  leaseHolder: z.string().nullable(),
  leaseExpiresAt: iso.nullable(),
  proposedBy: z.string().nullable(),
  resolvedBy: z.string().nullable(),
  resolvedAt: iso.nullable(),
  mergeSha: z.string().nullable(),
  createdAt: iso,
  updatedAt: iso,
  items: z.array(crViewBaseConflictItemSchema),
});
export type CrViewBaseConflict = z.infer<typeof crViewBaseConflictSchema>;

// What a decision's answer did on its own on this change request (the action columns of
// `change_requests.model_decisions`): recorded before it was done, settled after.
export const crViewDecisionActionSchema = z.strictObject({
  // The decision (`model_decisions.id`) whose answer acted.
  decisionId: z.string().min(1),
  purpose: z.string().min(1),
  kind: z.enum(['resume']),
  parkEventId: z.string(),
  level: z.enum(['cr', 'phase']),
  phaseId: z.string().nullable(),
  stepIndex: z.number().int(),
  by: z.string(),
  // Where it acted (`resume:<level>:<phase | cr>:<stepIndex>`): one action per key and purpose.
  actionKey: z.string().min(1),
  recordedAt: iso,
  outcome: z.enum(['sent', 'stale', 'failed']).nullable(),
  detail: z.string().nullable(),
  settledAt: iso.nullable(),
});
export type CrViewDecisionAction = z.infer<typeof crViewDecisionActionSchema>;

// One revision of the change request's functional area list
// (`change_requests.functional_area_list_revisions`): the whole list, who made it, and what it
// changed against the one before.
export const crViewAreaListRevisionSchema = z.strictObject({
  id: z.string().min(1),
  revision: z.number().int().min(1),
  revisedBy: functionalAreaRevisedBySchema,
  actor: z.string().nullable(),
  activityRecordId: z.string().nullable(),
  entries: z.array(stored),
  dropped: z.array(stored),
  changes: stored,
  createdAt: iso,
});
export type CrViewAreaListRevision = z.infer<typeof crViewAreaListRevisionSchema>;
// ── Control inputs, evidence (Phase 6.5, 6.6) ──────────────────────────────────────────────────

// What has become of a control input: `pending` until the workflow answered, `accepted` once it
// took it, `applied` once it acted on it, `refused`; `superseded_by_restart` when still pending as
// a restart closed its run (final, never delivered to the next run).
export const crViewInputDispositionSchema = z.enum([
  'pending',
  'accepted',
  'applied',
  'refused',
  'superseded_by_restart',
]);
export type CrViewInputDisposition = z.infer<typeof crViewInputDispositionSchema>;

// A control input to the change request's workflow (Phase 6.5): the row
// `change_requests.cr_control_inputs` kept, times as ISO strings. Its source (the ticket, the ask,
// the person's control it was made from) is its dedup key: one input per source in a document.
export const crViewInputSchema = z.strictObject({
  // The envelope's own id (`input.id`).
  id: z.string().min(1),
  source: z.strictObject({ kind: z.string().min(1), id: z.string().min(1) }),
  // The envelope delivered to the workflow (`CrStateInput`), byte for byte on every retry.
  input: stored,
  data: stored,
  disposition: crViewInputDispositionSchema,
  // The workflow's answer (`CrInputReceipt`), once there is one.
  receipt: stored.nullable(),
  createdAt: iso,
  updatedAt: iso,
});
export type CrViewInput = z.infer<typeof crViewInputSchema>;

// A piece of evidence the change request's state refers to (Phase 6.6): what the row
// `change_requests.cr_evidence` said of it — its kind, its key, the generation it was written at
// and the digest of its content; the content itself is a blob (`shared.blobs`, scope
// `change-requests`). Unique by id, and by (generation, key).
export const crViewEvidenceSchema = z.strictObject({
  id: z.string().min(1),
  generation: z.number().int().nonnegative(),
  key: z.string(),
  kind: z.string().min(1),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  // Whether the digest is the content's own (sha256 of its canonical JSON), checked on every read.
  // False only for evidence written before evidence was digested: its blob is keyed by the digest
  // of its stored text, and it is read as stored.
  checked: z.boolean(),
  createdAt: iso,
});
export type CrViewEvidence = z.infer<typeof crViewEvidenceSchema>;

// ---- Run history (one-cr-store 6.1) -------------------------------------------------------------
// The tables `cr_runs`, `run_steps` and `step_rounds` kept, ids unchanged, times as ISO strings: a
// change request's runs (one per start-over), the workflow steps each run reached (nested where the
// workflow nests them: a step's `parentRoundId` names the round it is in, null at the top level)
// and the rounds of work of each step — who opened each round and why. Written only by the run
// changes (`runOpened`, `runEnded`, `runPlaced`); an attempt names its run and round by these ids.

const placementSource = z.enum(['workflow', 'inferred', 'backfill']);

export const crViewRoundSchema = z.strictObject({
  id: z.string().min(1),
  // 1, 2, … per step, never reset inside the run.
  number: z.number().int().positive(),
  openedBy: z.enum(['first', 'send_back', 'redo']),
  // The redo request that opened it; null unless `openedBy` is `redo`.
  redoRequestId: z.string().nullable(),
  // The gate's budget counter; null outside a gate.
  gateCycle: z.number().int().nullable(),
  // The phase it ran for (`phases[].id`); null outside a phase.
  phaseId: z.string().nullable(),
  openedAt: iso,
  source: placementSource,
});
export type CrViewRound = z.infer<typeof crViewRoundSchema>;

export const crViewRunStepSchema = z.strictObject({
  id: z.string().min(1),
  // The round of this run it is nested in; null at the top level.
  parentRoundId: z.string().nullable(),
  // The workflow step id; `phase-<n>` for a phase.
  stepKey: z.string().min(1),
  phaseNumber: z.number().int().nullable(),
  stepIndex: z.number().int(),
  kind: z.enum(['activity', 'gate_cycle', 'child_workflow', 'phase']),
  rounds: z.array(crViewRoundSchema),
});
export type CrViewRunStep = z.infer<typeof crViewRunStepSchema>;

export const crViewRunSchema = z.strictObject({
  id: z.string().min(1),
  // 1, 2, … per change request.
  number: z.number().int().positive(),
  reason: z.enum(['start', 'restart']),
  // The start-over's redo request; null on `start` and on a start after a stranded reset.
  redoRequestId: z.string().nullable(),
  startedAt: iso,
  startedBy: z.string().nullable(),
  // Both null while the run is open.
  endedAt: iso.nullable(),
  endReason: z.enum(['restarted', 'stranded_reset']).nullable(),
  source: placementSource,
  steps: z.array(crViewRunStepSchema),
});
export type CrViewRun = z.infer<typeof crViewRunSchema>;

// ---- Implementation phases (one-cr-store 6.2) ---------------------------------------------------
// The tables `implementation_phases` and `phase_changes` kept, ids unchanged: every phase the
// planner's output made, superseded generations included, and what its commit changed. The plan's
// text stays in the planner's attempt output. A phase's diff is a document of the store
// (`shared.blobs`): only its digest is here, so the document stays small.

export const crViewPhaseChangesSchema = z.strictObject({
  parentSha: z.string().min(1),
  sha: z.string().min(1),
  // `[{path, op, additions, deletions, pipeline}]`, as the phase committer captured them.
  files: z.array(stored),
  // The code files' unified diffs, concatenated (capped at 1 MB), stored as a document.
  diffDigest: z.string().min(1),
  truncated: z.boolean(),
  createdAt: iso,
});
export type CrViewPhaseChanges = z.infer<typeof crViewPhaseChangesSchema>;

export const crViewPhaseSchema = z.strictObject({
  id: z.string().min(1),
  phaseNumber: z.number().int(),
  phaseName: z.string(),
  description: z.string().nullable(),
  status: z.string().min(1),
  commitSha: z.string().nullable(),
  commitMessage: z.string().nullable(),
  startedAt: iso.nullable(),
  completedAt: iso.nullable(),
  // A redo re-entering the phases archives the phases already run (`supersededAt`) and makes the
  // next generation under the same number: (phaseNumber, generation) is unique.
  generation: z.number().int().positive(),
  supersededAt: iso.nullable(),
  // The run it was planned in (`runs[].id`); null on a phase from before run history.
  runId: z.string().nullable(),
  createdAt: iso,
  updatedAt: iso,
  // Null until its commit lands.
  changes: crViewPhaseChangesSchema.nullable(),
});
export type CrViewPhase = z.infer<typeof crViewPhaseSchema>;

// ---- The workflow's progress (one-cr-store 8.2) ----------------------------------------------
// Where the change request stands and what it waits on — its position, its park, its gates'
// budgets, its counters, the stop as the run holds it, its delivery, a design correction and the
// run it restarted: the `CrProgressState` shape (`cr-state.ts`) — what `change_requests.cr_state`
// held until Phase 8, without the record ids (8.4: read from the attempts' placement). Written only
// by the progress changes (`progressWritten`, `progressAdvanced`), fenced by the document's
// generation and version; `updatedAt` is when the last of them was applied. The API and the web
// read it as today's `CrState` snapshot, its record ids derived (`read-cr-state-view.ts`).
export const crViewProgressSchema = z.strictObject({
  state: crProgressStateSchema,
  updatedAt: iso,
});
export type CrViewProgress = z.infer<typeof crViewProgressSchema>;

export const crViewBranchHeadSchema = z.strictObject({
  headSha: z.string().min(1),
  baseSha: z.string().min(1),
  afterPhaseCommitSha: z.string().nullable(),
  runId: z.string().nullable(),
  generation: z.number().int().nonnegative(),
  at: iso,
});
export type CrViewBranchHead = z.infer<typeof crViewBranchHeadSchema>;

// The repository's checks on the change request's base, run once while the design steps run
// (_plans/early-lint-and-lint-limits.md Phase 3, `base_verification`): the developer's own checks
// (_plans/base-verification-runs-the-developer-gate-checks.md) on the CR worktree before any code is
// written, so the developer's lint finds a warm cache and a base that already fails stops the
// change request. `passed`; `red` with each check that failed on its own
// and its bounded output; or `unavailable` with why (the install broke, a check timed out or could
// not start, the run crashed or found no slot). Keyed by the base it ran on: a fact for another
// base is not this base's. `running` while its commands run (the CR page shows it), replaced by
// its result. Written only by `baseVerificationRecorded`.
//
// Phase 4 (4.11) adds, optional so a fact recorded before them still reads: the run that wrote it
// (`runId`) and the store generation it started in (`generation`) — the store refuses a result
// from a run that no longer owns the fact; `startedAt` beside `at` (when it was recorded); and each
// check's own state (`checks`), so a check that timed out or could not start never reads as passed.
export const crViewBaseVerificationCheckSchema = z.strictObject({
  name: z.string().min(1).max(200),
  command: z.string().min(1).max(500),
  exitCode: z.number().int(),
  output: z.string().max(4000),
  // The tests its whole output names as failing, as the runner names them (_plans/base-
  // verification-runs-the-developer-gate-checks.md 2.1) — what the park's message lists. Optional:
  // a fact recorded before it still reads.
  failingTests: z.array(z.string().min(1).max(300)).max(50).optional(),
});
export type CrViewBaseVerificationCheck = z.infer<typeof crViewBaseVerificationCheckSchema>;

// One check of the base run, by its own result: `failed` on its own (it is in `red`), or
// `unavailable` — timed out, could not start, or an environment failure — with why.
export const crViewBaseVerificationCheckStateSchema = z.strictObject({
  name: z.string().min(1).max(200),
  state: z.enum(['passed', 'failed', 'unavailable']),
  reason: z.string().max(500).nullable(),
});
export type CrViewBaseVerificationCheckState = z.infer<
  typeof crViewBaseVerificationCheckStateSchema
>;

export const crViewBaseVerificationSchema = z.strictObject({
  baseSha: z.string().min(1),
  outcome: z.enum(['running', 'passed', 'red', 'unavailable']),
  // The checks that failed on their own (`red`); a mixed run's red ones too. Empty otherwise.
  red: z.array(crViewBaseVerificationCheckSchema).max(20),
  // Why it is unavailable — or, for a mixed run, why the rest could not be judged. Null on a pass.
  reason: z.string().max(2000).nullable(),
  // The commands it ran, in order, by name.
  ran: z.array(z.string().min(1).max(200)).max(20),
  durationMs: z.number().int().nonnegative(),
  // When this fact was recorded: a `running` fact's start, a result's end.
  at: iso,
  // When the run's commands started (4.11).
  startedAt: iso.optional(),
  // Each check's own state, in the order they ran (4.11).
  checks: z.array(crViewBaseVerificationCheckStateSchema).max(20).optional(),
  // The run that wrote it, and the store generation it started in (4.11): a result is recorded
  // only while its own run holds the fact, in the generation it started in.
  runId: z.string().min(1).max(200).optional(),
  generation: z.number().int().nonnegative().optional(),
  // The key of the commands it was judged by (_plans/base-verification-runs-the-developer-gate-
  // checks.md 1.3, `baseChecksKey`): a fact keyed by other commands — or by none, one recorded when
  // the base run left the tests out — is no result for today's checks, and the base runs again.
  checksKey: z.string().min(1).max(200).optional(),
});
export type CrViewBaseVerification = z.infer<typeof crViewBaseVerificationSchema>;

// Merge priority is distinct from the work item's implementation dependency order. A pending
// pair uses first-to-review; once decided, later score changes never reverse it.
export const crViewReviewReachedSchema = z.strictObject({
  generation: z.number().int().nonnegative(),
  runId: z.string().nullable(),
  at: iso,
});
export const crViewMergeOrderSchema = z.strictObject({
  pairKey: z.string().min(1),
  leftChangeRequestId: z.string().min(1),
  leftRef: z.string().min(1),
  rightChangeRequestId: z.string().min(1),
  rightRef: z.string().min(1),
  degree: z.number().int().min(3).max(5),
  reason: z.string().max(200),
  evidenceDigest: z.string().min(1),
  scoredAt: iso,
  recordedAt: iso,
  firstChangeRequestId: z.string().nullable(),
  decidedAt: iso.nullable(),
  basis: z
    .enum(['awaiting_review', 'first_review', 'simultaneous_review', 'unrecorded_review'])
    .optional(),
});
export type CrViewMergeOrder = z.infer<typeof crViewMergeOrderSchema>;

// A live submit's exact candidate and prepared facts. A person's waiver belongs to this one
// attempted submission, never a later candidate, a changed fact or a retried activity.
export const crSubmissionChecksSchema = crSubmissionBindingSchema.extend({
  accepted: z.boolean().default(false),
  checkIds: z.array(z.string().min(1)),
  observedAt: iso,
  waivers: z.array(crCheckWaiverSchema),
});
export type CrSubmissionChecks = z.infer<typeof crSubmissionChecksSchema>;

// One skipped step of the accepted plan (_plans/agent-cr-wait-note-and-step-handoff.md 3.2): the
// phase no longer owes it. One entry per (plan phase, step). It counts only while the step in the
// current accepted plan still has the recorded digest: a redo that keeps the plan keeps it; a
// re-plan drops it unless the same step comes back unchanged. Written and read only by the owner
// of "the steps this phase owes" (`core/pipeline/owed-steps/`).
export const crViewStepSkipSchema = z.strictObject({
  // The plan's phase id (`P1`), not a change request phase row.
  planPhaseId: z.string().min(1),
  stepId: z.string().min(1),
  // The accepted plan the skip was made on (its revision, when known) and the step's digest there.
  planRevision: z.string().min(1).nullable(),
  stepDigest: z.string().min(1),
  reason: z.string().min(1),
  // Who skipped it (an actor id) and their display name when known.
  by: z.string().min(1),
  byName: z.string().optional(),
  at: iso,
});
export type CrViewStepSkip = z.infer<typeof crViewStepSkipSchema>;

// A skipped step as the CR page is shown it (the snapshot's `planSkips`): the plan phase and step,
// the reason, who (their name when known), and when. Only the skips that still hold.
export const planStepSkipSchema = z.strictObject({
  planPhaseId: z.string().min(1),
  stepId: z.string().min(1),
  reason: z.string().min(1),
  by: z.string().min(1),
  at: iso,
});
export type PlanStepSkip = z.infer<typeof planStepSkipSchema>;

// One amended step of the accepted plan (_plans/plan-amend-step.md): a person-approved change to
// one step's declaration, laid over the planner's immutable delivery wherever the plan is read. It
// holds only while the step as delivered still has `beforeDigest`: a re-plan that changes the step
// drops it. Written and read only by `core/pipeline/plan-amendments/`.
export const planStepAmendmentFieldsSchema = z.strictObject({
  title: z.string().min(1).max(120).optional(),
  does: z.array(z.string().min(1)).min(1).optional(),
  doneMeans: z.array(z.string().min(1).max(600)).optional(),
  verifies: z.array(z.string().min(1)).optional(),
});
export type PlanStepAmendmentFields = z.infer<typeof planStepAmendmentFieldsSchema>;

export const crViewPlanAmendmentSchema = z.strictObject({
  id: z.string().min(1),
  planPhaseId: z.string().min(1),
  stepId: z.string().min(1),
  beforeDigest: z.string().min(1),
  before: planStepAmendmentFieldsSchema,
  after: planStepAmendmentFieldsSchema,
  reason: z.string().min(1),
  by: z.string().min(1),
  at: iso,
});
export type CrViewPlanAmendment = z.infer<typeof crViewPlanAmendmentSchema>;

export const crViewFileSchema = z.strictObject({
  id: z.uuid(),
  filename: z.string().min(1),
  contentType: z.string().min(1),
  bytes: z.number().int().nonnegative(),
  sha256: z.string().min(1),
});
export type CrViewFile = z.infer<typeof crViewFileSchema>;

export const crViewFilesSchema = z.strictObject({
  files: z.array(crViewFileSchema),
  by: z.string().min(1),
  at: iso,
});
export type CrViewFiles = z.infer<typeof crViewFilesSchema>;

export const crViewSchema = z.strictObject({
  files: crViewFilesSchema.optional(),
  hostMerge: z.strictObject({ sha: z.string().min(1), at: z.iso.datetime() }).optional(),
  submissionChecks: z.array(crSubmissionChecksSchema).optional(),
  // The workflow's progress (Phase 8); absent before the change request's draft is written.
  progress: crViewProgressSchema.optional(),
  // Every ask of the change request, every run's, oldest first (Phase 4).
  asks: z.array(crViewAskSchema).optional(),
  // The controls the store owns (Phase 7): the stop.
  control: z.strictObject({ stop: crViewStopSchema }).optional(),
  // The verifier disputes asked of the person, oldest first (Phase 7.4).
  disputes: z.array(crViewDisputeSchema).optional(),
  // ── Phase 6.3 ──
  // Every redo, by number.
  redos: z.array(crViewRedoSchema).optional(),
  // Every step-in, oldest first.
  stepIns: z.array(crViewStepInSchema).optional(),
  // The step-in requests and notes left for running steps, by slot (7.1).
  interventions: z.array(crViewInterventionSchema).optional(),
  // The plan steps skipped, by (plan phase, step), oldest first (`crViewStepSkipSchema`).
  skips: z.array(crViewStepSkipSchema).optional(),
  // The plan steps amended, oldest first (`crViewPlanAmendmentSchema`).
  amendments: z.array(crViewPlanAmendmentSchema).optional(),
  // Every comment filed on an attempt, oldest first.
  comments: z.array(crViewStepCommentSchema).optional(),
  // The legacy review threads, by step, creation and thread id.
  reviewThreads: z.array(crViewReviewThreadSchema).optional(),
  // ── Phase 6.4 ──
  // Every merge conflict, oldest first; at most one open.
  baseConflicts: z.array(crViewBaseConflictSchema).optional(),
  // Every decision action, oldest first.
  decisionActions: z.array(crViewDecisionActionSchema).optional(),
  // Every revision of the functional area list, by revision.
  areaListRevisions: z.array(crViewAreaListRevisionSchema).optional(),
  // Every control input, oldest first (Phase 6.5).
  inputs: z.array(crViewInputSchema).optional(),
  // Every piece of evidence, oldest first (Phase 6.6).
  evidence: z.array(crViewEvidenceSchema).optional(),
  // Every run of the change request, by number, with its steps and rounds (6.1).
  runs: z.array(crViewRunSchema).optional(),
  // The run it is in (`runs[].id`, what `change_requests.current_run_id` was): null before the
  // first start and after a stranded reset ended it (6.1).
  currentRunId: z.string().nullable().optional(),
  // Every implementation phase, superseded generations included, in the order made (6.2).
  phases: z.array(crViewPhaseSchema).optional(),
  // A merge into the code branch after its last phase commit. The phase's immutable commit is
  // kept; a new phase commit, run or generation makes this receipt stale.
  branchHead: crViewBranchHeadSchema.optional(),
  // The repository's checks on the base, the latest run's (`base_verification`, early-lint 3.2).
  baseVerification: crViewBaseVerificationSchema.optional(),
  reviewArrivals: z.array(crViewReviewReachedSchema).optional(),
  mergeOrders: z.array(crViewMergeOrderSchema).optional(),
});
export type CrView = z.infer<typeof crViewSchema>;

// A change's operation id: derived by its caller from what it does, so a retried call carries the
// same one (the store's receipt applies it once).
export const crOperationIdSchema = z.string().min(1).max(300);
