import type {
  CrViewStepComment,
  FindingHistoryRow,
  StepCommentDisposition,
} from '@rogo/api-schemas';
// CR detail read model. Assembled by ICrSnapshotService for the UI's
// first paint; live updates after that flow through the event reducer
// against the same shape.

import {
  combineUsage,
  NO_USAGE,
  type PlanFile,
  type SubmitRejection,
  submitRejectionSchema,
  type UsageSummary,
} from '@rogo/api-schemas';
import type { TranscriptEntry } from '../../../agent-execution/core/domain/agent.js';
import type { InteractiveTicketRow } from '../../../agent-execution/core/domain/interactive-ticket.js';
import { roundUsd } from '../../../models/core/domain/request-cost.js';
import type { EventLogRow } from '../../../shared/core/domain/event-log.js';
import type { CrProblem } from '../../../shared/core/domain/problem.js';
import type { ChangeRequest } from '../../../shared/core/domain/types.js';
import type { WorkflowHealth } from '../../../shared/core/ports/WorkflowEngine.port.js';
import type { ActivityRole } from '../activities/activity-types.js';
import type { DeliverableKind } from '../deliverables/spec.js';
import type { GateBudget } from '../pipeline/gate-budget.js';
import type { CrStateProjection } from '../ports/CrStateReader.port.js';
import type { PipelineState } from '../ports/PipelineView.port.js';
import type { PreviewLease, PreviewLeaseHolder } from '../ports/PreviewLeaseStore.port.js';
import type { ReviewAsk } from '../structured-contract/contract.js';
import type { ActivityRecordRow } from './activity-record.js';
import { type LegacyReviewThread, legacyReviewThreadsOf } from './legacy-review-threads.js';
import type { ParkedGateView } from './park.js';
import { type PhaseCloserBlock, readPhaseCloserBlock } from './phase-closer-block.js';
import type { ReviewEvidenceSummary } from './review-evidence.js';
import type {
  CrRun,
  PlacedRecord,
  PlacementSource,
  RoundOpenedBy,
  RunEndReason,
  RunReason,
  RunStep,
  RunStepKind,
  Seat,
  StepRound,
} from './run-history.js';
import { type StopAfter, stopOf } from './stop-point.js';
import type { CrPreviewWaitingData, PhaseRow, WorkflowDefinitionRow } from './workflow.js';

export interface ResolvedAgentForActivity {
  activityType: string;
  // A panel's consolidator, who delivers the step's output; a single agent's
  // row otherwise.
  agentId: string | null;
  agentName: string | null;
  scopeLevel: 'global' | 'client' | 'customer' | 'repository' | 'change_request';
  // The panel's members, in order (_plans/review-panels.md 5.4); empty when
  // one agent does the step.
  panelMemberIds: string[];
}

// A reviewer/agent/system note on one activity record (step_comments),
// threaded across gate cycles. Surfaced in the detail panel's Comments tab.
export interface ActivityCommentRow {
  id: string;
  authorType: string; // agent | user | system
  authorId: string | null;
  commentText: string;
  isResolved: boolean;
  createdAt: Date;
  disposition?: StepCommentDisposition;
}

export function snapshotCommentOf(comment: CrViewStepComment): ActivityCommentRow {
  return {
    id: comment.id,
    authorType: comment.authorType,
    authorId: comment.authorId,
    commentText: comment.commentText,
    isResolved: comment.isResolved,
    createdAt: new Date(comment.createdAt),
    ...(comment.disposition !== undefined && { disposition: comment.disposition }),
  };
}

// The agent-run accounting for one activity record (agent_sessions): which
// model ran, token usage, and cost. Surfaced in the detail panel footer.
export interface ActivitySessionStats {
  model: string | null;
  tokensInput: number;
  tokensOutput: number;
  // `null` = not priced; `0` = free. Never collapsed into one another.
  apiCostUsd: number | null;
  // The cached share of tokensInput (CR-17); null when the session never reported it.
  tokensCachedInput: number | null;
  // How `apiCostUsd` was arrived at, by the session's route (`sessionCostOf`).
  provenance: SessionProvenance;
  // The tokens and split behind `apiCostUsd`, over this one session and its own requests
  // (tokens-and-cost-everywhere 5.3).
  usage: UsageSummary;
  // The completion check behind each follow-up Rogo sent the run on its
  // session, in order (headless-completion-checks Phase 9). Empty = none.
  followUpChecks: string[];
  // Which subscription link ran, and why the ones before it did not
  // (subscription-fallback D11). Absent for a run on no chain.
  subscription?: SessionSubscriptionLine;
}

// How one session's amount was arrived at (CR-17): wholly charged, wholly estimated
// (API-equivalent at list price), both, free, or not priced.
export type SessionProvenance = 'charged' | 'estimated' | 'mixed' | 'free' | 'unpriced';

// The Execution line of a chained run: "ran on Codex — Claude Code exhausted".
export interface SessionSubscriptionLine {
  readonly ranOn: string;
  // 0 = the main.
  readonly link: number;
  // Each link passed over or failed over from, with why, in chain order.
  readonly passedOver: readonly { readonly harness: string; readonly why: string }[];
  // What a look-only run changed in its copy of the worktree, thrown away
  // (codex-look-only-steps.md, Q1). Absent: nothing, or it ran on no copy.
  readonly lookOnlyWrite?: {
    readonly paths: readonly string[];
    readonly indexMoved: boolean;
    readonly headMoved: boolean;
  };
}

// G5 — a compact "what the agent did" summary over the captured agent_turns:
// how many turns, how many raised an audit flag, and the per-run token totals.
// The full per-turn detail (inputs, flags, results) lives behind the
// healthAuth-gated /api/debug/agent-trace endpoints.
export interface ActivityTraceSummary {
  turns: number;
  flaggedTurns: number;
  tokensInput: number;
  tokensOutput: number;
}

// An activity record enriched with its comments + session stats — what the
// detail panel needs that the bare record doesn't carry.
export interface SnapshotActivityRecord extends ActivityRecordRow {
  comments: ActivityCommentRow[];
  session: ActivitySessionStats | null;
  // Turn-by-turn record from the latest agent_sessions row's metadata.
  transcript: TranscriptEntry[];
  // G5 — captured-trace rollup for this activity (null when nothing captured).
  traceSummary: ActivityTraceSummary | null;
  // Every refused submit of the run, in the order the gate refused them
  // (`activity_records.submit_rejections`, in-session-doer-validation 11.0):
  // the kind, the field paths with their zod codes, the rule codes. Null when
  // not recorded — a record closed before the column existed, a step with no
  // submit tool, or a run still open (its refusals are in the draft) — which is
  // not the same fact as none refused.
  submitRejections: SubmitRejection[] | null;
  // The last refusal's text as the model was shown it, flattened and bounded
  // at close (`oneLine`). The column keeps no text per refusal.
  lastRejection: string | null;
  // Every submit the run made, accepted or refused (`activity_records.submit_attempts`,
  // written at close). More than the refusals + 1 when a ready-for-review turn or the
  // judge's follow-up led to a resubmit, which is not a refusal. Null when not
  // recorded: a step with no submit tool, a record closed before the column, a run
  // still open.
  submitAttempts: number | null;
  // The legacy review threads the record opened (`activity_records.review_threads`, moved there by
  // the backfill): an old CR's reviewer record carries what it raised this way, where its output
  // has no issues (activity-view-rework 3.1). Absent when it has none — every live run's record.
  reviewThreads?: LegacyReviewThread[];
  // What this record, a review, asked its producer to change — its contract's own asks
  // (`recordReviewAsks`, the gate ledger's reader): the findings, must-fixes, questions and issues
  // the producer was sent back with. `[]` when it approved; null when the record is no structured
  // review (a doer, a prose or report step, no payload).
  reviewAsks: ReviewAsk[] | null;
  reviewTurn?: SnapshotReviewTurn;
}

export type ReviewTurnOutcome = 'approved' | 'revised' | 'sent_back';

export interface ReviewEvidenceSession extends ActivitySessionStats {
  agentId: string;
  harness: string | null;
  effort: string | null;
  status: string;
  durationMs: number | null;
}

export interface SnapshotReviewEvidence extends ReviewEvidenceSummary {
  session: ReviewEvidenceSession | null;
}

export interface SnapshotReviewTurn {
  flow: string;
  turn: number;
  role: 'review' | 'publish';
  producer: string;
  reviewer: string;
  outcome: ReviewTurnOutcome | null;
  revisionOf: string | null;
  evidence: SnapshotReviewEvidence | null;
}

/** A record's `reviewThreads` field: its well-formed legacy threads, or nothing when it has none. */
export function reviewThreadsField(raw: unknown): { reviewThreads?: LegacyReviewThread[] } {
  const threads = legacyReviewThreadsOf(raw);
  return threads.length === 0 ? {} : { reviewThreads: threads };
}

// `activity_records.submit_rejections` is opaque JSON. Each entry is read
// through the one rejection schema; an entry that is not one is dropped rather
// than failing the snapshot. Anything but an array is "not recorded" (null).
export function submitRejectionsFromColumn(raw: unknown): SubmitRejection[] | null {
  if (!Array.isArray(raw)) return null;
  return raw.flatMap((entry) => {
    const parsed = submitRejectionSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

// agent_sessions.metadata is opaque JSON; the transcript lives under
// `transcript`. Pulls it out defensively (any non-array → []).
export function transcriptFromMetadata(metadata: unknown): TranscriptEntry[] {
  if (metadata === null || typeof metadata !== 'object') return [];
  const t = (metadata as Record<string, unknown>)['transcript'];
  return Array.isArray(t) ? (t as TranscriptEntry[]) : [];
}

// A failed-over attempt's own row (subscription-fallback D6): filed beside the
// step's session, after it, so it is never the one whose stats a panel shows.
export function isFailedOverAttempt(metadata: unknown): boolean {
  if (metadata === null || typeof metadata !== 'object') return false;
  const sub = (metadata as Record<string, unknown>)['subscription'];
  return (
    typeof sub === 'object' &&
    sub !== null &&
    (sub as Record<string, unknown>)['failedOver'] === true
  );
}

// The step's session among a record's, oldest first: the latest that is not
// a failed-over attempt.
export function stepSession<T extends { metadata: unknown }>(
  sessions: readonly T[],
): T | undefined {
  const own = sessions.filter((s) => sessionPurposeOf(s.metadata) === null);
  return own.findLast((s) => !isFailedOverAttempt(s.metadata)) ?? own.at(-1);
}

export function sessionEffortOf(metadata: unknown): string | null {
  if (metadata === null || typeof metadata !== 'object') return null;
  const effort = (metadata as Record<string, unknown>)['effort'];
  return typeof effort === 'string' && effort !== '' ? effort : null;
}

export function sessionPurposeOf(metadata: unknown): string | null {
  if (metadata === null || typeof metadata !== 'object') return null;
  const purpose = (metadata as Record<string, unknown>)['purpose'];
  return typeof purpose === 'string' && purpose !== '' ? purpose : null;
}

// The run record under `subscription` (D11), as the Execution line reads it.
// Undefined for a run on no chain, an attempt row, or anything malformed.
export function subscriptionLineFromMetadata(
  metadata: unknown,
  nameOf: (harness: string) => string,
): SessionSubscriptionLine | undefined {
  if (metadata === null || typeof metadata !== 'object') return undefined;
  const sub = (metadata as Record<string, unknown>)['subscription'];
  if (typeof sub !== 'object' || sub === null) return undefined;
  const record = sub as Record<string, unknown>;
  if (typeof record['harness'] !== 'string' || typeof record['link'] !== 'number') {
    return undefined;
  }
  const failed = record['failedOverFrom'];
  const failedOver =
    typeof failed === 'object' && failed !== null
      ? [failed as Record<string, unknown>]
          .filter((f) => typeof f['harness'] === 'string')
          .map((f) => ({ harness: nameOf(String(f['harness'])), why: String(f['errorClass']) }))
      : [];
  const skipped = (Array.isArray(record['skipped']) ? record['skipped'] : [])
    .filter((s): s is Record<string, unknown> => typeof s === 'object' && s !== null)
    .filter((s) => typeof s['harness'] === 'string')
    .map((s) => ({
      harness: nameOf(String(s['harness'])),
      why: String(s['detail'] ?? s['reason']),
    }));
  const write = lookOnlyWriteOf(record['lookOnlyWrite']);
  return {
    ranOn: nameOf(record['harness']),
    link: record['link'],
    passedOver: [...skipped, ...failedOver],
    ...(write !== undefined && { lookOnlyWrite: write }),
  };
}

function lookOnlyWriteOf(raw: unknown): SessionSubscriptionLine['lookOnlyWrite'] {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const write = raw as Record<string, unknown>;
  const paths = Array.isArray(write['paths'])
    ? write['paths'].filter((p): p is string => typeof p === 'string')
    : [];
  return {
    paths,
    indexMoved: write['indexMoved'] === true,
    headMoved: write['headMoved'] === true,
  };
}

// The completion follow-ups' check ids, under `followUpChecks`. Anything but
// an array of strings reads as none.
export function followUpChecksFromMetadata(metadata: unknown): string[] {
  if (metadata === null || typeof metadata !== 'object') return [];
  const ids = (metadata as Record<string, unknown>)['followUpChecks'];
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
}

export interface PhaseSnapshot {
  phase: PhaseRow;
  activityRecords: SnapshotActivityRecord[];
}

export interface CrStop {
  source?: import('@rogo/api-schemas').StopPointSource;
  explanation?: import('@rogo/api-schemas').StopPointExplanation;
  after: StopAfter;
  stoppedAt: string | null;
  releasedBy: string | null;
  releasedAt: string | null;
}

// The row's stop, as the page shows it; null without one.
export function crStopOf(cr: {
  stopAfter?: string | null;
  stoppedAt?: Date | null;
  releasedBy?: string | null;
  releasedAt?: Date | null;
}): CrStop | null {
  const after = stopOf(cr.stopAfter);
  if (after === null) return null;
  return {
    after,
    stoppedAt: cr.stoppedAt?.toISOString() ?? null,
    releasedBy: cr.releasedBy ?? null,
    releasedAt: cr.releasedAt?.toISOString() ?? null,
  };
}

export interface CrSnapshot {
  mergeOrders?: import('@rogo/api-schemas').CrViewMergeOrder[];
  // The repository's checks on the base (early-lint-and-lint-limits Phase 4): running, then its
  // result, as the CR store holds it. Absent before the base run starts.
  baseVerification?: import('@rogo/api-schemas').CrViewBaseVerification;
  projection: CrStateProjection;
  changeRequest: ChangeRequest;
  project?: { id: string; name: string };
  workflowDefinition: WorkflowDefinitionRow;
  phaseWorkflowDefinition: WorkflowDefinitionRow;
  // A CR started from a dev seed skipped every step up to and including this
  // index — the seed carried their results in. `workflowDefinition` holds the
  // WHOLE table either way (the view shows the pipeline, not the slice the
  // workflow runs), so this is the only thing that tells those steps apart.
  // null on every normally started CR and on a draft.
  seededThroughStepIndex: number | null;
  phases: PhaseSnapshot[];
  crActivityRecords: SnapshotActivityRecord[];
  resolvedAgents: ResolvedAgentForActivity[];
  // Phase 9 — open (pending) human-loop tickets so the detail page renders
  // the Waiting-for-human panel on first paint, before the live feed takes
  // over (P9-D13).
  openTickets: (InteractiveTicketRow & {
    // From the deliverables roster — see `deliverableKindSchema`.
    deliverableKind: DeliverableKind;
    // The ticket's activity's own declared role (`ActivityTypeDefinition.role`,
    // core/activities/definition.ts) — 'reviewer' is what the web trusts to
    // show Approve/Reject instead of guessing from the activity type's name
    // (a `code_review_l3`/`design_review_l2`-shaped name never matched the old
    // `endsWith('_review')` heuristic — CR-10). Null only for an activity type
    // the registry does not know.
    activityRole: ActivityRole | null;
    deepLink: string | null;
    // Per-viewer; null for a viewer with no unix account on the box, and null
    // everywhere when ROGO_SSH_HOST is unset.
    vscodeDeepLink: string | null;
  })[];
  // The activity roster's display names (git-derived done-ness Phase 5):
  // the ONE source of a step's on-screen name. Slugs never reach a card.
  activities: ActivityLabel[];
  // Phase 10 — whether the workflow can still act (null for a draft or a
  // terminal CR: nothing runs yet / nothing runs any more). `stuck: true`
  // means signals are accepted and never executed — the UI shows the banner
  // and disables every control instead of reporting six successful redos.
  health: WorkflowHealth | null;
  // Phase 10 — every gate that ran out of cycles, oldest first, from the
  // event log (`cr.gate.max_cycles`). A `passed: true` entry let the work
  // through under a pass-on-exhaustion policy with its comments unresolved;
  // that is the one the timeline renders as a warning.
  gateExhaustions: GateExhaustion[];
  // The review gate the CR is parked on, for the Override action
  // (_plans/review-override.md) — from the last `cr.blocked`, null unless the
  // CR is `blocked` there. The api re-checks against the live run on override.
  parkedGate: ParkedGateView | null;
  // What failed, where and why, for a blocked or failed CR — read from the
  // stored park and status change on every open, so a fresh tab says it with
  // no live event (failures-always-visible 2.1). Built from the same reads as
  // `parkedGate`; null while nothing failed, and during a person's wait.
  problem: CrProblem | null;
  // Every review gate an operator overrode, oldest first (`cr.gate.overridden`).
  gateOverrides: GateOverride[];
  // Where it is and what it waits on: PipelineView's state, the one derivation
  // the Dashboard and the Work Items chips read too
  // (_plans/initiatives-and-epics/detailed-design-stage3.md, 6a).
  inFlight: PipelineState;
  // Each review gate's effective cycle budget, by its step id: its
  // `maxCycles`, discounted at assurance level 1 as the workflow does
  // (`core/pipeline/gate-budget.ts`). The workflow never writes it back.
  gateBudgets: GateBudget[];
  // `plan.yaml`, live off the worktree while one exists; otherwise the
  // release planner's own submission via `ProducedDocumentRepository.latest`
  // (`plan-phases-and-steps.md` Design §4) — that copy is the ORIGINAL
  // submission (every phase/step `pending`), not reconciled with how far the
  // phases actually got; a done CR's checklist reconciles that against the
  // phase rows itself, the same way it reads requirement coverage today.
  // null when there is no plan yet, the file is absent/malformed, or neither
  // source is available — never a failed snapshot.
  plan: PlanFile | null;
  // The plan's steps skipped (`owedSteps`, agent-cr-wait-note-and-step-handoff 5.1), each with its
  // reason and who: the phases no longer owe them. Empty when none is.
  planSkips: import('@rogo/api-schemas').PlanStepSkip[];
  // `preview_deploy` waits for a preview lease (_plans/rogo-preview-cap-and-build.md, 4.2):
  // who holds the leases now, the live limit, and when this CR started
  // waiting — the same shape `cr.preview.waiting` carries, so the page's
  // overlay and a refetch agree. null unless the CR's lease row is `waiting`
  // AND it is at `preview_deploy` (`previewWaitOf`).
  previewWait: PreviewWait | null;
  // Its stop point (_plans/mvp-rework/10-cr-orchestration.md): the stop its start was given, when
  // its run reached it (it waits for its release into implementation while set), and its release.
  // Null for a change request started without one.
  stop: CrStop | null;
  // Run history (_plans/activity-data-model.md, 5.4): every run of the change request, by number,
  // each with the workflow steps it reached → their rounds → the steps nested in a round (any
  // depth) → the records placed in it, every seat and attempt, each with its complete cost. The
  // records are named by id: their full entries are in `crActivityRecords`, `phases[]` or
  // `earlierRecords`. Additive — every field above still says what it said.
  runs: SnapshotRun[];
  // The current run (the CR store document's `currentRunId`): null before the first start and
  // after a stranded reset.
  currentRunId: string | null;
  // Records no round holds — the intake (outside runs by design), and a record from before run
  // history the backfill has not placed yet. Listed, never dropped.
  unplaced: SnapshotUnplacedRecord[];
  // The full entries of records the tree or `unplaced` names that neither `crActivityRecords` nor
  // `phases[]` carries: a superseded phase's, an earlier run's. Empty while every one is there.
  earlierRecords: SnapshotActivityRecord[];
  // Each cycling gate's checkpoints (verified-review-cycle 5.9), per run: every doer delivery as
  // the round that judged it saw it, its diff from the one before, the findings it closed and the
  // ones still open — computed with the review protocol's own `checkpointsOf` / `checkpointDiff`
  // and concern keys (`snapshot-checkpoints.ts`), never re-derived by a reader. `[]` when no gate
  // of the change request holds a doer delivery its contract reads.
  gateCheckpoints: GateCheckpoints[];
}

// ── Gate checkpoints (verified-review-cycle 5.9) ─────────────────────────────

/** One cycling gate's checkpoints in one run, oldest first. */
export interface GateCheckpoints {
  findingHistory?: FindingHistoryRow[];
  reconciliation?: string[];
  // The run the records are placed in; null for records from before run history.
  runId: string | null;
  // The gate's step id as the step keys carry it (phase-prefixed at a phase gate).
  gateStepId: string;
  phaseId: string | null;
  // The producer whose deliveries are the checkpoints.
  producer: string;
  checkpoints: SnapshotCheckpoint[];
}

/** A part's value as the page shows it: its digest, and its value as text, bounded. */
export interface SnapshotPartState {
  digest: string;
  // A string value as written; anything else as indented JSON. Cut at `CHECKPOINT_PART_TEXT_MAX`.
  text: string;
  truncated: boolean;
}

export interface SnapshotPartChange {
  part: string;
  // Null: the part is not in that checkpoint (added / removed).
  before: SnapshotPartState | null;
  after: SnapshotPartState | null;
}

/** What changed from the checkpoint before (`checkpointDiff`). */
export interface SnapshotCheckpointDiff {
  fromRecordId: string;
  fromRound: number;
  added: SnapshotPartChange[];
  changed: SnapshotPartChange[];
  removed: SnapshotPartChange[];
  unchanged: string[];
  claims: { added: string[]; changed: string[]; removed: string[] };
}

/** One concern a round's reviewers disputed (their stamped failed entries), by its concern key. */
export interface SnapshotCheckpointFinding {
  originId?: string;
  // `concernKeyOfEntry`: producer + obligation + target — what a later round reads it by.
  key: string;
  producer: string;
  obligationId: string | null;
  // The one part it targets, else the file a per-file entry is for; null when bound to none.
  target: string | null;
  // The reviewers that raised it this round, and their records.
  reviewers: string[];
  reviewRecordIds: string[];
  // The blocking finding the entry was joined to, and what it says.
  findingId: string | null;
  text: string | null;
  reason: string;
  toHold: string | null;
  anchor: string | null;
  // Not among the round before's concerns (always true at the first checkpoint).
  isNew: boolean;
}

/**
 * Where a concern of the round before stands at this checkpoint:
 *   closed / not_closed  the reviewer's 5.5 row said so (`source: 'reviewer'`), else derived
 *                        (`source: 'derived'`): raised again → not_closed; not raised again by a
 *                        round that attested its obligation → closed
 *   unchecked            derived: no reviewer of this round raised it or attested its obligation
 *   pending              this checkpoint's round has no review yet
 */
export interface SnapshotFindingClosure {
  // The concern as the round before raised it.
  finding: SnapshotCheckpointFinding;
  status: 'accepted_dispute' | 'closed' | 'not_closed' | 'unchecked' | 'pending';
  source: 'reviewer' | 'derived' | null;
  // The reviewer's row: its evidence (locators) and note, and who answered.
  evidence: string[];
  note: string | null;
  answeredBy: string | null;
}

/** A ledger row as the checkpoint shows it: the round's standing on one obligation. */
export interface SnapshotLedgerRow {
  producer: string;
  obligationId: string | null;
  standing: 'confirmed' | 'disputed' | 'split';
}

/** One doer delivery of a gate as a checkpoint (`checkpoint.ts`), as the page shows it. */
export interface SnapshotCheckpoint {
  reconciliation?: string[];
  round: number;
  // The doer delivery.
  recordId: string;
  producer: string;
  payloadDigest: string;
  // The doer names no parts: the one part is the whole payload.
  wholePayload: boolean;
  // Every part with its digest (values only in `diff`).
  parts: { part: string; digest: string }[];
  // The claims new or changed since the checkpoint before (every claim on the first).
  changedClaims: string[];
  // The round's reviewer deliveries (a panel's consolidator, not its members), in finish order.
  reviewRecordIds: string[];
  ledger: SnapshotLedgerRow[];
  // Null on the first checkpoint.
  diff: SnapshotCheckpointDiff | null;
  // Whether every review of this round, and of the round before, stamped its failed list — the
  // concerns below are then complete; false: a record from before the list, or a person's verdict.
  findingsRead: boolean;
  // What this round's reviewers raised on it.
  raised: SnapshotCheckpointFinding[];
  // The round before's concerns, each with where it stands here; `[]` on the first checkpoint.
  previous: SnapshotFindingClosure[];
}

// ---- Run history (_plans/activity-data-model.md, 5.4) -------------------------------------------

// What one record cost: every agent session of every attempt it filed (a failed-over attempt's
// own row included) and every model request of them. Three facts kept apart, never folded into a
// zero: priced (`usd` a number, `0` = free), unpriced (`usd` null — some session was never
// priced; `knownUsd` is what is known of it, a lower bound), and partial (the record is still
// running — its cost so far).
export interface RecordCost {
  // Σ `agent_sessions.api_cost_usd` over every session. Null when any is unpriced — never a
  // partial sum.
  usd: number | null;
  unpriced: boolean;
  // What is known of the cost — every priced session's total, plus the priced requests of an
  // unpriced one — and its split by each session's route (CR-17, `sessionCostOf`): charged where
  // a key route billed, estimated (API-equivalent, list price) where it ran on a plan.
  // chargedUsd + estimatedUsd = knownUsd, which is `usd` when the record is priced.
  chargedUsd: number;
  estimatedUsd: number;
  knownUsd: number;
  sessions: number;
  unpricedSessions: number;
  requests: number;
  unpricedRequests: number;
  // The record is still open (pending, in progress, waiting): its sessions may not be priced yet.
  partial: boolean;
  // Every session's tokens: in (cache inside), the known cached share, out (CR-17).
  tokens: UsageTokens;
  // Sessions whose cached count is unknown — their share is in no `tokens.cached`.
  unknownCachedSessions: number;
  // The record's usage as ONE record, the shape `formatUsage` reads (tokens-and-cost-everywhere
  // 5.0): its sessions through `usageSummaryOf`, folded by `asOneRecord`.
  usage: UsageSummary;
}

// Token totals beside a dollar figure (CR-17). `in` holds the cache; `cached` is the known share
// of it, over the sessions whose cache is known.
export interface UsageTokens {
  in: number;
  cached: number;
  out: number;
}

// The records under one round, step or run, each counted once. A panel's members and its
// consolidator are each their own record and each counted; the web's panel stand-in
// (`stepRecords`) is no record and is never in the tree, so it is never counted.
export interface CostRollup {
  // Σ of the priced records' `usd`, and how much of that is estimated.
  usd: number;
  estimatedUsd: number;
  // Records that filed a session (a system step or a seeded record files none).
  records: number;
  // Records whose cost is unpriced, what is known of them (a lower bound), and how much of that
  // is estimated — so one unpriced sibling never drops the estimate's mark (CR-17).
  unpricedRecords: number;
  unpricedKnownUsd: number;
  unpricedKnownEstimatedUsd: number;
  // Records still open, whose cost is so far.
  partialRecords: number;
  // Every counted record's tokens, over the same records as the amount, and its sessions whose
  // cache is unknown (CR-17).
  tokens: UsageTokens;
  unknownCachedSessions: number;
  // The same records' usage, the shape `formatUsage` reads (tokens-and-cost-everywhere 5.0): their
  // `RecordCost.usage` through `combineUsage`.
  usage: UsageSummary;
}

// One record in a round: its seat, its attempt, its cost. The rest of the record is its entry in
// `crActivityRecords` / `phases[]` / `earlierRecords`, by `id`.
export interface SnapshotRunRecord {
  id: string;
  activityType: string;
  // Null only on a record placed before seats were written.
  seat: Seat | null;
  status: string;
  attemptNumber: number;
  createdAt: Date;
  // Null when the record filed no agent session.
  cost: RecordCost | null;
}

export interface SnapshotUnplacedRecord extends SnapshotRunRecord {
  // The run it names, if any (a record can name a run and no round).
  runId: string | null;
}

export interface SnapshotStepRound {
  id: string;
  // 1, 2, … per step in its run, never reset inside the run.
  number: number;
  openedBy: RoundOpenedBy;
  // The redo that opened it; null unless `openedBy` is `redo`.
  redoRequestId: string | null;
  // The gate's budget counter; null outside a gate.
  gateCycle: number | null;
  // The phase row it ran for (a phase and a phase's step); null outside a phase.
  phaseId: string | null;
  openedAt: Date;
  source: PlacementSource;
  // The workflow steps nested in this round (implementation's round → `phase-<n>`; a phase's
  // round → its steps), by step index.
  childSteps: SnapshotRunStep[];
  // The records placed in this round, every seat and attempt, by creation.
  records: SnapshotRunRecord[];
  // Its records and its child steps' records.
  cost: CostRollup;
}

export interface SnapshotRunStep {
  id: string;
  // The workflow step id; `phase-<n>` for a phase. Never an activity type.
  stepKey: string;
  kind: RunStepKind;
  phaseNumber: number | null;
  stepIndex: number;
  rounds: SnapshotStepRound[];
  cost: CostRollup;
}

export interface SnapshotRun {
  id: string;
  number: number;
  reason: RunReason;
  redoRequestId: string | null;
  startedAt: Date;
  startedBy: string | null;
  endedAt: Date | null;
  endReason: RunEndReason | null;
  source: PlacementSource;
  // It is the change request's current run.
  current: boolean;
  // Its top-level steps, by step index then key.
  steps: SnapshotRunStep[];
  cost: CostRollup;
}

export interface RunTree {
  runs: SnapshotRun[];
  currentRunId: string | null;
  unplaced: SnapshotUnplacedRecord[];
}

// What the tree reads of each record: its placement and how it ran.
export type RunTreeRecord = PlacedRecord;

// A record's status while it can still file a session.
const OPEN_RECORD_STATUSES: ReadonlySet<string> = new Set(['pending', 'in_progress', 'waiting']);

export function isOpenRecordStatus(status: string): boolean {
  return OPEN_RECORD_STATUSES.has(status);
}

// The records' costs, each once. Nulls (no session) count nowhere.
function costRollupOf(costs: readonly (RecordCost | null)[]): CostRollup {
  const out: CostRollup = {
    usd: 0,
    estimatedUsd: 0,
    records: 0,
    unpricedRecords: 0,
    unpricedKnownUsd: 0,
    unpricedKnownEstimatedUsd: 0,
    partialRecords: 0,
    tokens: { in: 0, cached: 0, out: 0 },
    unknownCachedSessions: 0,
    usage: NO_USAGE,
  };
  const usages: UsageSummary[] = [];
  for (const cost of costs) {
    if (cost === null) continue;
    usages.push(cost.usage);
    out.records += 1;
    if (cost.partial) out.partialRecords += 1;
    if (cost.usd === null) {
      out.unpricedRecords += 1;
      out.unpricedKnownUsd += cost.knownUsd;
      out.unpricedKnownEstimatedUsd += cost.estimatedUsd;
    } else {
      out.usd += cost.usd;
      out.estimatedUsd += cost.estimatedUsd;
    }
    out.tokens.in += cost.tokens.in;
    out.tokens.cached += cost.tokens.cached;
    out.tokens.out += cost.tokens.out;
    out.unknownCachedSessions += cost.unknownCachedSessions;
  }
  return {
    ...out,
    usd: roundUsd(out.usd),
    estimatedUsd: roundUsd(out.estimatedUsd),
    unpricedKnownUsd: roundUsd(out.unpricedKnownUsd),
    unpricedKnownEstimatedUsd: roundUsd(out.unpricedKnownEstimatedUsd),
    usage: combineUsage(usages),
  };
}

function byStepOrder(a: RunStep, b: RunStep): number {
  return a.stepIndex - b.stepIndex || a.stepKey.localeCompare(b.stepKey);
}

function byCreation(a: RunTreeRecord, b: RunTreeRecord): number {
  return a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string | null): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    if (k === null) continue;
    const list = out.get(k) ?? [];
    list.push(row);
    out.set(k, list);
  }
  return out;
}

function runRecordOf(
  record: RunTreeRecord,
  costs: ReadonlyMap<string, RecordCost>,
): SnapshotRunRecord {
  return {
    id: record.id,
    activityType: record.activityType,
    seat: record.seat === null ? null : { ...record.seat },
    status: record.status,
    attemptNumber: record.attemptNumber,
    createdAt: record.createdAt,
    cost: costs.get(record.id) ?? null,
  };
}

// The run history's tree, from its flat rows: runs by number, steps by index then key, rounds by
// number, records by creation; child steps under the round that holds them, any depth. A record
// whose round is not among the rows (none, or one this read did not return) is unplaced — listed,
// never dropped. Each record sits once, so every rollup counts it once.
export function runTreeOf(input: {
  currentRunId: string | null;
  runs: readonly CrRun[];
  steps: readonly RunStep[];
  rounds: readonly StepRound[];
  records: readonly RunTreeRecord[];
  costs: ReadonlyMap<string, RecordCost>;
}): RunTree {
  const roundIds = new Set(input.rounds.map((round) => round.id));
  const placed = input.records.filter((r) => r.roundId !== null && roundIds.has(r.roundId));
  const recordsByRound = groupBy(placed.toSorted(byCreation), (r) => r.roundId);
  const roundsByStep = groupBy(
    input.rounds.toSorted((a, b) => a.number - b.number),
    (round) => round.runStepId,
  );
  const childStepsByRound = groupBy(input.steps.toSorted(byStepOrder), (s) => s.parentRoundId);
  // A step is built once: a malformed row naming its own descendant as parent is not followed.
  const built = new Set<string>();

  const roundOf = (round: StepRound): { node: SnapshotStepRound; costs: (RecordCost | null)[] } => {
    const records = (recordsByRound.get(round.id) ?? []).map((r) => runRecordOf(r, input.costs));
    const children = (childStepsByRound.get(round.id) ?? []).flatMap((s) => stepOf(s));
    const costs = [...records.map((r) => r.cost), ...children.flatMap((c) => c.costs)];
    return {
      node: {
        id: round.id,
        number: round.number,
        openedBy: round.openedBy,
        redoRequestId: round.redoRequestId,
        gateCycle: round.gateCycle,
        phaseId: round.phaseId,
        openedAt: round.openedAt,
        source: round.source,
        childSteps: children.map((c) => c.node),
        records,
        cost: costRollupOf(costs),
      },
      costs,
    };
  };

  function stepOf(step: RunStep): { node: SnapshotRunStep; costs: (RecordCost | null)[] }[] {
    if (built.has(step.id)) return [];
    built.add(step.id);
    const rounds = (roundsByStep.get(step.id) ?? []).map((round) => roundOf(round));
    const costs = rounds.flatMap((r) => r.costs);
    return [
      {
        node: {
          id: step.id,
          stepKey: step.stepKey,
          kind: step.kind,
          phaseNumber: step.phaseNumber,
          stepIndex: step.stepIndex,
          rounds: rounds.map((r) => r.node),
          cost: costRollupOf(costs),
        },
        costs,
      },
    ];
  }

  const topStepsByRun = groupBy(
    input.steps.filter((s) => s.parentRoundId === null).toSorted(byStepOrder),
    (s) => s.runId,
  );
  const runs = input.runs
    .toSorted((a, b) => a.number - b.number)
    .map((run): SnapshotRun => {
      const steps = (topStepsByRun.get(run.id) ?? []).flatMap((s) => stepOf(s));
      return {
        id: run.id,
        number: run.number,
        reason: run.reason,
        redoRequestId: run.redoRequestId,
        startedAt: run.startedAt,
        startedBy: run.startedBy,
        endedAt: run.endedAt,
        endReason: run.endReason,
        source: run.source,
        current: run.id === input.currentRunId,
        steps: steps.map((s) => s.node),
        cost: costRollupOf(steps.flatMap((s) => s.costs)),
      };
    });
  const unplaced = input.records
    .filter((r) => r.roundId === null || !roundIds.has(r.roundId))
    .toSorted(byCreation)
    .map((r) => ({ ...runRecordOf(r, input.costs), runId: r.runId }));
  return { runs, currentRunId: input.currentRunId, unplaced };
}

export type PreviewWait = CrPreviewWaitingData;

// The status `preview_deploy` runs under — its `status_on_entry`
// (core/pipeline/step-tables.ts). There is no stored "current step"; a CR
// whose status is anything else is not at `preview_deploy`, whatever row a
// crashed path left behind.
const PREVIEW_DEPLOY_STATUS = 'final_review';

// `CrSnapshot.previewWait`, from the CR's status, its own lease row, the live
// holders and the live limit. The ONE derivation, shared by both snapshot
// services. Null once the lease is held or released, and for a CR that is
// terminal or anywhere but `preview_deploy` (a redo moved it back, a cancel
// ended it) — a stale `waiting` row is the reaper's to remove, never a banner.
export function previewWaitOf(input: {
  status: string;
  lease: Pick<PreviewLease, 'state' | 'requestedAt'> | null;
  holders: readonly PreviewLeaseHolder[];
  max: number;
}): PreviewWait | null {
  if (input.status !== PREVIEW_DEPLOY_STATUS) return null;
  if (input.lease?.state !== 'waiting') return null;
  return {
    // Named the way the banner names them, and nothing more of the row.
    holders: input.holders.map((h) => ({
      changeRequestId: h.changeRequestId,
      repositoryName: h.repositoryName,
      number: h.number,
    })),
    max: input.max,
    since: input.lease.requestedAt.toISOString(),
  };
}

// Whether the snapshot has to read the lease store at all: only a CR at
// `preview_deploy` can be waiting, so every other snapshot skips the reads.
export function mayWaitForPreview(status: string): boolean {
  return status === PREVIEW_DEPLOY_STATUS;
}

// One `cr.gate.max_cycles` event, as the UI reads it. The payload is what
// `finishExhaustedGate` publishes (infrastructure/temporal/workflows/
// shared-steps.ts); `phaseId` is the envelope's, null for a CR-level gate.
export interface GateExhaustion {
  phaseId: string | null;
  producer: string;
  validators: string[];
  accumulated: string[];
  // true = the gate let the work through under a pass-on-exhaustion policy.
  passed: boolean;
  mustFixOutstanding: boolean;
  occurredAt: string; // ISO
}

// Folds a CR's archived events into its gate exhaustions, oldest first. The
// ONE reader of the `cr.gate.max_cycles` payload on the api side, shared by
// the Prisma and the in-memory snapshot service so both surface the same
// facts. The archiver has no phase column: it stores the envelope's phaseId
// as `entityId` (falling back to the CR id), so a phase is recovered as
// "entityId that is not the CR". A payload that is not the published shape
// is a data error and is said loudly, never rendered as a healthy gate.
export function gateExhaustionsFromEvents(crId: string, rows: EventLogRow[]): GateExhaustion[] {
  return rows
    .filter((r) => r.eventType === 'cr.gate.max_cycles')
    .toSorted((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())
    .map((r) => {
      const d = r.eventData;
      if (
        typeof d['producer'] !== 'string' ||
        !isStringArray(d['validators']) ||
        !isStringArray(d['accumulated']) ||
        typeof d['passed'] !== 'boolean' ||
        typeof d['mustFixOutstanding'] !== 'boolean'
      ) {
        throw new Error(
          `event_log ${r.id}: cr.gate.max_cycles payload is not the published shape (${JSON.stringify(d)})`,
        );
      }
      return {
        phaseId: r.entityId !== null && r.entityId !== crId ? r.entityId : null,
        producer: d['producer'],
        validators: d['validators'],
        accumulated: d['accumulated'],
        passed: d['passed'],
        mustFixOutstanding: d['mustFixOutstanding'],
        occurredAt: r.occurredAt.toISOString(),
      };
    });
}

// One `cr.gate.overridden` event, as the UI reads it.
export interface GateOverride {
  closer?: PhaseCloserBlock;
  phaseId: string | null;
  stepIndex: number;
  producer: string;
  by: string;
  reason: string;
  blockedReason: string | null;
  occurredAt: string; // ISO
}

// The one reader of the `cr.gate.overridden` payload on the api side, shared
// by both snapshot services; the phase is recovered from `entityId` exactly as
// for an exhaustion. A payload that is not the published shape is said loudly.
export function gateOverridesFromEvents(crId: string, rows: EventLogRow[]): GateOverride[] {
  return rows
    .filter((r) => r.eventType === 'cr.gate.overridden')
    .toSorted((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())
    .map((r) => {
      const d = r.eventData;
      if (
        typeof d['stepIndex'] !== 'number' ||
        typeof d['producer'] !== 'string' ||
        typeof d['by'] !== 'string' ||
        typeof d['reason'] !== 'string'
      ) {
        throw new TypeError(
          `event_log ${r.id}: cr.gate.overridden payload is not the published shape (${JSON.stringify(d)})`,
        );
      }
      const closer = readPhaseCloserBlock(d['closer']);
      return {
        ...(closer !== null && { closer }),
        phaseId: r.entityId !== null && r.entityId !== crId ? r.entityId : null,
        stepIndex: d['stepIndex'],
        producer: d['producer'],
        by: d['by'],
        reason: d['reason'],
        blockedReason: typeof d['blockedReason'] === 'string' ? d['blockedReason'] : null,
        occurredAt: r.occurredAt.toISOString(),
      };
    });
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string');
}

export interface ActivityLabel {
  activityType: string;
  displayName: string;
}
