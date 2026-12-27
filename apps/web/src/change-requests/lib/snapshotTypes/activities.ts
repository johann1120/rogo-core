// One activity record, its comments, its session stats and its transcript —
// plus who the step resolved to and what it is called on screen:
// `cr-page`.

import type { UsageSummary } from '@rogo/api-schemas';

export interface ActivityCommentRow {
  id: string;
  authorType: string;
  authorId: string | null;
  commentText: string;
  isResolved: boolean;
  createdAt: string;
  disposition?: CommentDisposition;
}

export interface CommentDisposition {
  kind: 'deferred';
  deliveryId: string;
}

export type ReviewTurnOutcome = 'approved' | 'revised' | 'sent_back';

export type ReviewEvidenceState = 'observed' | 'unavailable' | 'interrupted' | 'stale' | 'timeout';

export interface ReviewEvidenceSource {
  head: string;
  tree: string;
  pins: Record<string, string>;
}

export interface ReviewEvidenceSession extends ActivitySessionStats {
  agentId: string;
  harness: string | null;
  effort: string | null;
  status: string;
  durationMs: number | null;
}

export interface ReviewTurnEvidence {
  state: ReviewEvidenceState;
  deliveryId: string;
  source: ReviewEvidenceSource | null;
  evidenceId: string | null;
  agentSessionId: string | null;
  experiments: number;
  summary: string;
  session: ReviewEvidenceSession | null;
}

export interface ReviewTurn {
  flow: string;
  turn: number;
  role: 'review' | 'publish';
  producer: string;
  reviewer: string;
  outcome: ReviewTurnOutcome | null;
  revisionOf: string | null;
  evidence: ReviewTurnEvidence | null;
}

export interface ActivitySessionStats {
  model: string | null;
  tokensInput: number;
  tokensOutput: number;
  // `null` = not priced (the run was billed, the provider never reported the
  // amount). `0` = free, which a local unauthenticated endpoint really is.
  apiCostUsd: number | null;
  // The cached share of tokensInput (null: never reported) and how apiCostUsd was arrived at
  // (CR-17). Absent on a snapshot from an older server.
  tokensCachedInput?: number | null;
  provenance?: SessionProvenance;
  // The tokens and split behind apiCostUsd, over this one session (tokens-and-cost-everywhere
  // 5.3) — what the footer formats. Absent on a snapshot from an older server.
  usage?: UsageSummary;
  // The completion check behind each follow-up Rogo sent the headless run on
  // its session, in order. Absent on a snapshot from before it existed.
  followUpChecks?: string[];
  // Which subscription link ran, and why the ones before it did not
  // (subscription-fallback D11). Absent for a run on no chain.
  subscription?: SessionSubscriptionLine;
}

// How one session's amount was arrived at: charged, estimated (API-equivalent, list price), both,
// free, or not priced.
export type SessionProvenance = 'charged' | 'estimated' | 'mixed' | 'free' | 'unpriced';

// Token totals beside a dollar figure: `in` holds the cache, `cached` is its known share.
export interface UsageTokens {
  in: number;
  cached: number;
  out: number;
}

export interface SessionSubscriptionLine {
  ranOn: string;
  // 0 = the main.
  link: number;
  passedOver: { harness: string; why: string }[];
  // What a look-only run changed in its copy of the worktree, thrown away
  // (codex-look-only-steps.md). Absent: nothing, or it ran on no copy.
  lookOnlyWrite?: { paths: string[]; indexMoved: boolean; headMoved: boolean };
}

export interface TranscriptEntry {
  turn: number;
  type: 'assistant' | 'tool_use';
  text?: string;
  toolName?: string;
}

export interface ActivityRecordRow {
  id: string;
  changeRequestId: string;
  phaseId: string | null;
  activityType: string;
  agentId: string | null;
  status: string;
  attemptNumber: number;
  inputData: Record<string, unknown> | null;
  outputData: Record<string, unknown> | null;
  errorMessage: string | null;
  // The step's delivery failed after the agent's result was kept
  // (`post-run: <reason>`); `status` stays the agent's (failures-always-visible
  // 1.1). Optional on the wire: older snapshots and live events lack it.
  deliveryError?: string | null;
  // Git-derived done-ness: the commit the step's deliverable was projected
  // from; null while the step is open. Optional on the wire (older events).
  deliveredSha?: string | null;
  // Every refused submit of the run, in the order the gate refused them
  // (`activity_records.submit_rejections`): the kind, the field paths with
  // their zod codes, and the rule codes the refusal named. Null when not
  // recorded (a record from before the column, a step with no submit tool, a
  // run still open — its refusals are in the draft's `outputData.rejections`);
  // that is not "none refused". The snapshot only: absent on older snapshots
  // and on live events.
  submitRejections?:
    | {
        kind: 'schema' | 'gate';
        issues: { path: string; code: string }[];
        codes?: string[];
        // The obligations a gate refusal named (`<documentId>#<n>`), when it
        // named any. Absent on a refusal recorded before they were kept.
        obligationIds?: string[];
      }[]
    | null;
  // The last refusal's text as the model was shown it, flattened and bounded
  // to 400 characters at close. No text is kept per refusal. Snapshot only.
  lastRejection?: string | null;
  // Every submit the run made, accepted or refused (`activity_records.submit_attempts`).
  // A resubmit after a ready-for-review turn or the judge's follow-up is counted here and
  // is not a refusal, so the accepted submit is this number, not the refusals + 1. Null
  // when not recorded (no submit tool, a record from before the column, a run still
  // open). Snapshot only: absent on older snapshots and on live events.
  submitAttempts?: number | null;
  // The legacy review threads this record opened (`activity_records.review_threads`, moved onto
  // the reviewer record by the backfill): an old CR's review raised its issues this way, its
  // output carrying none. Snapshot only; absent on a record with none (every live run's).
  reviewThreads?: LegacyReviewThread[];
  // What this record, a review, asked its producer to change: its contract's own asks, the ones
  // the producer was sent back with (the api's `recordReviewAsks`). `[]` when it approved; null
  // when it is no structured review. Snapshot only: absent on live events and older snapshots.
  reviewAsks?: ReviewAsk[] | null;
  reviewTurn?: ReviewTurn;
  startedAt: string | null;
  completedAt: string | null;
  // Phase 6 — present from the snapshot's first paint; live events don't carry
  // them (they arrive via snapshot/refresh), so these are optional on the wire.
  comments?: ActivityCommentRow[];
  session?: ActivitySessionStats | null;
  transcript?: TranscriptEntry[];
}

/** One thing a review asked its producer to change (the api's `ReviewAsk`), facts only. */
export interface ReviewAsk {
  // Where it points, as the reviewer wrote it (`src/retry.ts:14`, `design#approach`, `P2`).
  at: string | null;
  // The part of `at` a revision does not move — a file, not its line.
  anchor: string | null;
  // The repository file it cites, when it cites one.
  file: string | null;
  // The reviewer's weight on it (`blocking`, `must_fix`, `question`, `major`, …).
  weight: string | null;
  // Its id in the reviewer's payload; null for an ask read out of prose.
  id: string | null;
  // `weight` on the one scale every review shares (blocker · major · minor · note).
  rank: 'blocker' | 'major' | 'minor' | 'note' | null;
  // What it asks, one fact per entry.
  facts: string[];
  // What the reviewer pointed at: quoted code, evidence, the condition it names.
  evidence: string[];
}

/**
 * One legacy review thread as the snapshot serves it (the api's `legacyReviewThreadSchema`, the
 * `review_threads` row kept whole): a column a later table version had is kept, so more may be on it.
 */
export interface LegacyReviewThread {
  stepId: string;
  // T1, T2, …
  threadId: string;
  obligationId: string | null;
  anchor: string | null;
  openedCycle: number;
  // open | replied | resolved | still_open | escalated | deferred
  state: string;
  blocking: boolean;
  outOfScope: boolean;
  // ThreadMessage[] — the finding that opened it, replies, closes, in order: each
  // { round, from, author, kind, text, anchor?, toHold? }.
  messages: unknown;
}

export interface ResolvedAgentForActivity {
  activityType: string;
  // A panel's consolidator, who delivers the step's output; a single agent's
  // row otherwise.
  agentId: string | null;
  agentName: string | null;
  scopeLevel: 'global' | 'client' | 'customer' | 'repository' | 'change_request';
  // The panel's members, in order (review-panels 5.4); empty when one agent
  // does the step.
  panelMemberIds: string[];
}

// Mirrors `ActivityRole` (apps/api/src/change-requests/core/activities/definition.ts) — the
// activity's own declared role, never re-derived from its type string.
export type ActivityRole =
  | 'analyst'
  | 'designer'
  | 'planner'
  | 'coder'
  | 'reviewer'
  | 'verifier'
  | 'committer'
  | 'closer';

export interface ActivityLabel {
  activityType: string;
  displayName: string;
}

// ---- Run history (_plans/activity-data-model.md, 5.4) ----------------------------------------
// The snapshot's tree: runs → the workflow steps each reached → their rounds → the steps nested
// in a round (implementation → `phase-<n>` → a phase's steps, any depth) → the records placed in
// a round, by id. A record's full entry is in `crActivityRecords`, `phases[].activityRecords` or
// `earlierRecords`. Mirrors `apps/api/src/change-requests/core/domain/snapshot.ts`.

export type RunReason = 'start' | 'restart';
export type RunEndReason = 'restarted' | 'stranded_reset';
export type PlacementSource = 'workflow' | 'inferred' | 'backfill';
export type RoundOpenedBy = 'first' | 'send_back' | 'redo';
export type RunStepKind = 'activity' | 'gate_cycle' | 'child_workflow' | 'phase';
export type SeatKind = 'single' | 'panel_member' | 'panel_consolidator';

// Who did the work inside a round: a single agent (`single`/`main`), a panel member (its key),
// or the panel's consolidator.
export interface RecordSeat {
  kind: SeatKind;
  key: string;
}

// What one record cost: every agent session of every attempt it filed and their model requests.
// Priced (`usd` a number; `0` = free), unpriced (`usd` null — show "not priced", never $0;
// `knownUsd` is a lower bound of what is known) and partial (still running — its cost so far) are
// kept apart. chargedUsd + estimatedUsd = knownUsd, split by each session's route.
export interface RecordCost {
  usd: number | null;
  unpriced: boolean;
  chargedUsd: number;
  estimatedUsd: number;
  knownUsd: number;
  sessions: number;
  unpricedSessions: number;
  requests: number;
  unpricedRequests: number;
  partial: boolean;
  // Tokens and the sessions whose cache is unknown (CR-17); absent from an older server.
  tokens?: UsageTokens;
  unknownCachedSessions?: number;
  // The record's usage as one record — what `formatUsage` reads (tokens-and-cost-everywhere 5.0).
  usage: UsageSummary;
}

// The records under a round, step or run, each counted once: panel members and the consolidator
// are each their own record; a panel stand-in (`stepRecords`) is no record and never counted.
export interface CostRollup {
  // Σ of the priced records, and how much of it is estimated.
  usd: number;
  estimatedUsd: number;
  // Records that filed a session.
  records: number;
  unpricedRecords: number;
  unpricedKnownUsd: number;
  partialRecords: number;
  // CR-17, absent from an older server: the estimated share of the unpriced lower bound, tokens
  // over the same records, and the sessions whose cache is unknown.
  unpricedKnownEstimatedUsd?: number;
  tokens?: UsageTokens;
  unknownCachedSessions?: number;
  // The same records' usage — what `formatUsage` reads (tokens-and-cost-everywhere 5.0); a sum of
  // rollups combines it with `combineUsage`.
  usage: UsageSummary;
}

export interface RunRecordRef {
  id: string;
  activityType: string;
  // Null only on a record placed before seats were written.
  seat: RecordSeat | null;
  status: string;
  attemptNumber: number;
  createdAt: string;
  // Null when the record filed no agent session.
  cost: RecordCost | null;
}

export interface UnplacedRecordRef extends RunRecordRef {
  runId: string | null;
}

export interface StepRoundNode {
  id: string;
  // 1, 2, … per step in its run.
  number: number;
  openedBy: RoundOpenedBy;
  redoRequestId: string | null;
  // The gate's budget counter; null outside a gate.
  gateCycle: number | null;
  phaseId: string | null;
  openedAt: string;
  source: PlacementSource;
  childSteps: RunStepNode[];
  records: RunRecordRef[];
  cost: CostRollup;
}

export interface RunStepNode {
  id: string;
  // The workflow step id (`phase-<n>` for a phase); never an activity type.
  stepKey: string;
  kind: RunStepKind;
  phaseNumber: number | null;
  stepIndex: number;
  rounds: StepRoundNode[];
  cost: CostRollup;
}

export interface RunNode {
  id: string;
  number: number;
  reason: RunReason;
  redoRequestId: string | null;
  startedAt: string;
  startedBy: string | null;
  endedAt: string | null;
  endReason: RunEndReason | null;
  source: PlacementSource;
  current: boolean;
  steps: RunStepNode[];
  cost: CostRollup;
}
