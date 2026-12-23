// The timing report — where a change request's wall clock and its tokens actually went.
//
// Built here, read by `pnpm cr:timing` (apps/api/scripts/cr-timing.ts) and by the
// change request agent interface's `cr_timing` tool, both through the `CrTiming` port.
//
// One row per activity record, plus the numbers that matter more than the rows:
//
//   - total wall   — first activity start → last activity end, gaps included.
//   - critical path — the UNION of the activity intervals. Four L2 reviewers run
//     in `Promise.all`, so they cost one reviewer's wall clock, not four; a union
//     is the only sum that says so. Idle gaps (a parked ticket, a human) fall out.
//   - agent loop   — the union of each activity's FIRST-turn → LAST-turn span.
//   - outside loop — critical path minus agent loop: context assembly, git,
//     install, persistence. The part a plan can cut without touching a model.
//
// "Agent loop", not "model time", and the difference is not pedantry: the
// claude-code harness stamps a turn's `started_at` and `ended_at` with the same
// instant (it folds the SDK message stream a message at a time, so the stamp is
// the turn's END and its start is not recorded). A union of those intervals is
// exactly zero. The span between an activity's first and last turn is real on
// both harnesses, so that is what this reports, and per-turn thinking time is
// not something these rows can answer.
//
// Where the run recorded its model requests (`model_requests`, one row per
// request the harness sent — pipeline-efficiency #6), those are preferred: the
// agent loop becomes the span from the first request's START to the last
// one's end, both stamps real, and `tok_in` / `tok_out` are summed from the
// requests (cache read + prefilled, and output). dsh writes one `agent_turns`
// row per PROMPT, so on a dsh run the turn span was 0 s and the cache share
// invisible; a harness that keeps no per-request record (claude-code today)
// still falls back to the turns. The `model`, `req`, `cache` and `ev` columns
// and the REQUESTS block read the requests alone:
//
//   - model time       — Σ (request end − request start). Summed, not unioned:
//     it is what the route spent on this CR, parallel reviewers included.
//   - first-token wait — Σ (first streamed chunk − request start): queueing,
//     prefill, and a cold cache. With p50 / max per request, because a few
//     long waits and many short ones sum to the same number.
//   - generation       — Σ (end − first token): the model writing.
//   - cache share      — cache read / (cache read + prefilled) over the input.
//   - prefilled        — the input the cache did NOT serve, which the model had
//     to read token by token (`tokens_uncached_input`).
//   - evictions        — a mid-session request that lost the cached prefix its
//     predecessor had built (see `isEviction` for the threshold and why), with
//     the tokens it re-prefilled and the first-token wait it paid.
//   - after first submit — output tokens and model time of every request that
//     came after the session's first submit call, follow-up prompts included,
//     with its share of the output. What refused submits cost: everything a
//     step does once it has delivered is re-delivery or closing out (plan #1's
//     measure — CR-3 117k tokens, CR-2 134k).
//   - route overlap    — other sessions in THIS database (any CR) whose
//     requests on the same provider were in flight at the same time, and for
//     how long. Four parallel reviewers overlap each other; another stack on
//     the same route leaves no row here, so an eviction with no same-stack
//     overlap is reported as exactly that.
//
// The `cost` column and line (pipeline-efficiency #15) read
// `agent_sessions.api_cost_usd` — the sum of a run's requests when every one
// is priced, else unpriced — and `model_requests.cost_usd` / `cost_source` for
// what is an estimate (`~`, priced from the route's rates rather than the
// provider's record of the charge) and for the known part of an unpriced
// activity (`≥`). The BUDGET block is report only: tokens counted as a budget
// should count them (uncached input + output, never cache reads) against the
// agent's `taskBudgetTokens`, and cost against its `maxBudgetUsd` — the agent
// row's caps as they are now.
//
// Two of the columns are not columns in the schema:
//
//   - `cycle` — `attempt_number` is Temporal retries, not gate cycles. The gate
//     cycle reaches the row inside `input_data.stepKey`
//     (`<stepId>--<activityType>/cycle-<n>`), so it is parsed from there.
//   - `turns` / `tok_in` / `tok_out` — summed from `agent_turns` by
//     `activity_record_id`. `turns` counts captured assistant MESSAGES, which is
//     not the harness's `maxTurns` unit: one agent-loop turn commonly arrives as
//     a text message and a tool_use message. A `headless-dsh-qwen3-8` step
//     capped at `maxTurns: 30` shows ~66–76 here. Compare the column against
//     itself across runs; do not read it against a cap.
//
// The `RESUBMITS` block carries a second line per activity saying WHY the last
// submit was refused — the field paths, the zod codes and the sentence the
// model was shown (agent-submit-reliability-and-diagnosis 1c). `4!` in the
// `sub` column only ever said THAT round-trips were wasted, and a count with
// no cause is a count that gets read past. For the whole picture on one step —
// stop reason, session file, tokens — use `pnpm cr:why <crId>`.
//
// The refusals behind those submits come from `activity_records.submit_rejections`,
// which the executor fills at close. Before that column the draft held them in
// `output_data.rejections` only while the run lasted, and closing the record
// replaced `output_data` — so an older closed record has lost them, and the
// report says that rather than reading its silence as "none refused".
//
// The PLAN line (pipeline-efficiency #4): how many phases the CR was planned in
// and how many files each names, from the last release planner record's
// payload — `implementation_phases` carries no files. Every phase costs a
// developer session and a code review of its own, so a phase with no files,
// or with very few, is the one to question.

import { readDoerDelivery } from '@rogo/api-schemas';
import { countOf, formatDuration, isRecord } from '@rogo/api-schemas/primitives';

import { roundUsd } from '../../../models/core/domain/request-cost.js';
import { type CostedSession, sessionCostOf } from '../../../models/core/domain/session-cost.js';
import { followUpChecksFromMetadata } from '../domain/snapshot.js';
import { costSessionOf, type SessionCostRow } from '../domain/snapshot-cost.js';
import { isSubmitCall, rejectionLine } from '../domain/submit-evidence.js';
import { disputeLines, type StepDisputes, stepDisputesOf } from './disputes.js';
import { repoCheckLines, type StepRepoChecks, stepRepoChecksOf } from './repo-checks.js';

// The submit tool of every registered structured contract, by its canonical
// wire name (`mcp__<serverName>__<submitTool>` — claude-code folds the SDK
// block name, dsh registers the same string). The `submits` column does not
// match these strings: it counts a call whose name `isSubmitCall` matches
// against one of their bare tails (`isAnySubmitCall`), the rule the executor
// counts with — so Codex's `mcp.<server>.<tool>` and a bare call count too.
// Never by `LIKE '%submit%'`: a future contract tool named `submit_finding`
// would silently inflate the column, and an inflated `submits` reads as a
// retry loop that never happened.
//
// Listed here rather than derived from `listStructuredContracts()` because
// importing the roster boots the server's env validation, which `pnpm cr:timing`
// deliberately does not do (see its header). `contract-conformance.spec.ts`
// asserts this list against the registry, so drift fails `pnpm check` rather
// than quietly zeroing a column.
//
// The retired contracts' submit tools stay on it: the L3 refuter and the doer's answer run went
// with the old review flow (obligation-list-review-and-scoped-revision 5.3, 5.5), and a past CR's
// runs of them still count their submits.
export const RETIRED_SUBMIT_TOOL_WIRE_NAMES: readonly string[] = [
  'mcp__rogo_refutation__submit_refutation',
  'mcp__rogo_review_answers__submit_answers',
];

export const SUBMIT_TOOL_WIRE_NAMES: readonly string[] = [
  'mcp__rogo_assessment__submit_assessment',
  'mcp__rogo_code_review__submit_code_review',
  'mcp__rogo_cr_review__submit_review',
  'mcp__rogo_design_review__submit_design_review',
  'mcp__rogo_design_triage__submit_design_triage',
  'mcp__rogo_detailed_design__submit_detailed_design',
  'mcp__rogo_detailed_design_review__submit_detailed_design_review',
  'mcp__rogo_developer__submit_file_changes',
  'mcp__rogo_plan_review__submit_plan_review',
  'mcp__rogo_planning_triage__submit_planning_triage',
  'mcp__rogo_release_plan__submit_release_plan',
  'mcp__rogo_solution_design__submit_design',
  'mcp__rogo_test_determination__submit_test_determination',
  ...RETIRED_SUBMIT_TOOL_WIRE_NAMES,
];

export interface AttemptColumns {
  contextMs: number | null;
  agentLoopMs: number | null;
  deliverMs: number | null;
  trigger: string | null;
  attemptOfStep: number | null;
  deploySha: string | null;
  captureReady: boolean;
}

function numberAt(raw: unknown, key: string): number | null {
  if (raw === null || typeof raw !== 'object') return null;
  const value = new Map(Object.entries(raw as Record<string, unknown>)).get(key);
  return typeof value === 'number' ? value : null;
}

export function attemptColumnsOf(r: {
  timing: unknown;
  trigger: unknown;
  deploySha: string | null;
  captureReadyAt: Date | null;
}): AttemptColumns {
  const trigger =
    r.trigger !== null && typeof r.trigger === 'object'
      ? (r.trigger as Record<string, unknown>)['trigger']
      : null;
  return {
    contextMs: numberAt(r.timing, 'contextMs'),
    agentLoopMs: numberAt(r.timing, 'agentLoopMs'),
    deliverMs: numberAt(r.timing, 'deliverMs'),
    trigger: typeof trigger === 'string' ? trigger : null,
    attemptOfStep: numberAt(r.trigger, 'attemptOfStep'),
    deploySha: r.deploySha,
    captureReady: r.captureReadyAt !== null,
  };
}

export interface TimingRow {
  activityType: string;
  // The run the record ran in (activity-data-model 5.1): the rows come grouped by run, and the
  // table heads each run's rows when there is more than one. Null for a record outside runs (the
  // intake, a legacy record); optional: a report built before run history.
  run?: number | null;
  // The record's seat on a review panel (_plans/review-panels.md 5.3): a
  // member (`m1`, …) or the consolidator. Null or absent for a single agent.
  panel?: TimingPanelSeat | null;
  // The agent a panel run ran on (`inputData.execution.agentId`, else the
  // record's), by its computed name. Read for panel runs only; null when the
  // record names none or the row is gone.
  agentName?: string | null;
  // Phase number the record belongs to, or null for a CR-level step.
  phase: number | null;
  cycle: number;
  status: string;
  // cr:test seeds — inherited from a seed, never ran on this CR.
  seeded: boolean;
  attemptNumber: number;
  startedAt: Date | null;
  completedAt: Date | null;
  wallMs: number | null;
  // First-turn → last-turn span. Null when the activity recorded no turns
  // (a system activity, or a model run that died before its first message).
  agentMs: number | null;
  turns: number;
  // Times the activity called its `submit_*` contract tool. More than one means
  // the contract REJECTED the deliverable and the model tried again — each retry
  // a full model round-trip. This is the column that says "the schema and the
  // model disagree", and it stays invisible everywhere else: the retries
  // eventually succeed, so the activity reports `success` and no gate fails.
  submits: number;
  // How many of those submits the contract (or the host, before the contract
  // saw them) refused. `submits - rejected` is what actually got through.
  rejected: number;
  // WHY the last one was refused — paths, codes and the refusal text the model
  // was shown (agent-submit-reliability-and-diagnosis 1c). Null when nothing
  // recorded a rejection for this activity.
  rejection: LastRejection | null;
  // `activity_records.submit_attempts` (1d) — the executor's own count, written
  // beside the status. Null on a record written before the column existed, or
  // on a step whose activity has no submit tool at all. `submits` above is the
  // same number derived from the turns; they are kept apart so a disagreement
  // is visible rather than averaged away.
  submitAttempts: number | null;
  // Completion follow-ups the headless run was sent on its session before it
  // delivered or gave up (headless-completion-checks) — each one a model
  // response spent on "you ended your turn unfinished". Summed over the
  // record's sessions from `agent_sessions.metadata.followUps`; 0 on a run
  // from before the loop existed.
  followUps: number;
  // Prompts the headless runner re-sent on the session because the model call
  // failed upstream (pipeline-efficiency #5), summed from
  // `agent_sessions.metadata.upstreamRetries`. Each one is a failure that no
  // longer parked the step.
  upstreamRetries: number;
  // Which completion check each of those follow-ups came from
  // (`agent_sessions.metadata.followUpChecks`), across the record's sessions.
  // Empty on a run from before the ids were recorded.
  followUpChecks: string[];
  // `activity_records.error_message` — the stop reason, which names the ceiling
  // the run hit and never the cause. Read by `cr:why`.
  errorMessage: string | null;
  // `activity_records.session_path` — where the harness kept this run's own
  // session record. Null before that column existed. Read by `cr:why`.
  sessionPath: string | null;
  // What the record keeps of the attempt (run-analysis-service 2.6): the
  // executor's own time split, why the attempt ran, the build that ran it and
  // whether every row of it is written. Null on records from before.
  attempt: AttemptColumns;
  // Mean tool calls per turn. ~1.0 means the agent is reading strictly one file
  // at a time — every prompt in this repo carries a "Reading efficiently" block
  // telling it to batch independent reads, and this says whether that landed.
  toolsPerTurn: number;
  // Summed from the record's model requests when it has any (cache read +
  // prefilled), from its turns otherwise — see the header.
  tokensInput: number;
  tokensOutput: number;
  // The record's `model_requests`, rolled up. Null when it recorded none — a
  // system step, a harness with no per-request record, or a run from before
  // the table.
  requests: ActivityRequests | null;
  // What the activity cost (pipeline-efficiency #15). Null when it filed no
  // session — it ran no agent here. Optional: a report built before #15.
  cost?: ActivityCost | null;
  // Its spend against the agent's caps — REPORT ONLY (#15c).
  budget?: ActivityBudget | null;
  // What a review attested and disputed, and its refused off-list findings
  // (design-review-convergence 7.9). Null for a record that attests nothing;
  // optional: a report built before.
  disputes?: StepDisputes | null;
  // Its repository checks per round and whether each skipped, beside its judge rounds
  // (developer-loop-speed-and-judge-convergence 2.6). Null for a run that recorded none; optional:
  // a report built before.
  repoChecks?: StepRepoChecks | null;
}

// ── Cost (pipeline-efficiency #15) ──────────────────────────────────────────

/** What one activity cost, from its sessions and its requests. */
export interface ActivityCost {
  // Σ `agent_sessions.api_cost_usd`. Null when any session is unpriced —
  // never a partial sum.
  usd: number | null;
  // Each session split by its own route (`sessionCostOf`, plan 5.5) with its own
  // requests: `charged` where a key route billed, `estimated` (API-equivalent,
  // list price) where the work ran on a plan or a request was priced from the
  // route's rates. For a priced activity they sum to `usd`; for an unpriced one
  // to its priced sessions and requests — a lower bound.
  chargedUsd: number;
  estimatedUsd: number;
  // Whether a known estimate above 0 contributes, a lower bound's included.
  estimated: boolean;
  requests: number;
  unpricedRequests: number;
}

/** One of an activity's sessions as the cost split reads it: its id and its route evidence. */
export interface TimingCostSession extends CostedSession {
  id: string;
}

/** One of an activity's requests as the cost split reads it: joined by its own session. */
export interface TimingCostRequest {
  agentSessionId: string | null;
  costUsd?: number | null;
  costSource?: string | null;
  tokensCachedInput?: number | null;
}

/** One activity's spend against its agent's caps — reported, never enforced. */
export interface ActivityBudget {
  // Uncached input + output from the requests — never cache reads. Null when
  // the run recorded no requests (the session keeps no cache share to take out).
  tokens: number | null;
  taskBudgetTokens: number | null;
  maxBudgetUsd: number | null;
}

/** The CR's cost, over the activities that ran here (seeded ones excluded). */
export interface CostTotals {
  // Σ of the priced activities, and how much of that is an estimate.
  usd: number;
  estimatedUsd: number;
  // Activities whose session is unpriced, their unpriced requests, and what
  // their priced requests add up to — the known part of their bill.
  unpricedActivities: number;
  unpricedRequests: number;
  unpricedKnownUsd: number;
}

// The last refusal one activity's submit tool got, assembled from the two
// places that each hold half of it: the persisted draft knows the field paths
// and the zod codes, the activity record (or the captured tool result) holds
// the sentence the model was actually shown.
export interface LastRejection {
  // `schema` (the model and a zod constraint disagreeing) or `gate` (the
  // contract's own coherence rule). Null when the record carries no
  // `rejections` array — it predates that instrumentation.
  kind: string | null;
  // Every field path and zod code of that last rejection, in the order the gate
  // recorded them.
  issues: { path: string; code: string }[];
  // The refusal text, one line. Null when nothing kept it.
  message: string | null;
  // The text was found, but it was the byte-count placeholder metadata-only
  // capture used to leave behind. A receipt for a deleted reason is not a
  // reason, so it is reported as an absence with a cause rather than printed.
  redacted: boolean;
}

/** Bytes the CR's prompts spent on one named context section, summed. */
export interface PrefillSlice {
  name: string;
  bytes: number;
  // How many activity runs carried this section at all.
  runs: number;
}

export interface TimingReport {
  crNumber: number;
  crId: string;
  title: string;
  // The CR's own status. Not printed here — `cr:why` leads with it, because
  // "why did this stop" reads differently for a `failed` CR than for one still
  // running.
  crStatus: string;
  rows: TimingRow[];
  totalWallMs: number;
  criticalPathMs: number;
  agentLoopMs: number;
  totalTokensInput: number;
  totalTokensOutput: number;
  slowest: TimingRow | null;
  // Activities that had to resubmit, worst first. Empty is the healthy case.
  resubmitted: TimingRow[];
  // What the gate actually rejected, read from the drafts rather than from a
  // log grep — the number Phase 4 of contract-submit-retry-loops turns on.
  rejections: RejectionSummary;
  // Where the prompt bytes went, biggest first. Empty for a CR that ran before
  // the instrumentation landed — the rows simply have no `promptBytes`.
  prefill: PrefillSlice[];
  prefillUserMessageBytes: number;
  prefillSystemPromptBytes: number;
  // Runs (agent sessions) that recorded a `promptBytes` at all — the count the
  // PREFILL line is "across". Not the biggest section's run count: a section
  // only some runs carry would undercount it (CR-3 printed "9+" for 16).
  prefillRuns: number;
  // The structured contracts' appended `## Output schema` blocks — sent on top
  // of the system prompt, so part of the PREFILL total. 0 on runs recorded
  // before it was counted.
  prefillOutputSchemaBytes: number;
  // Every model request of the CR, rolled up (seeded rows excluded). Null when
  // the CR recorded none.
  requests: RequestStats | null;
  // The plan the CR ran on — phases and files per phase (pipeline-efficiency
  // #4). Null when no release planner recorded one.
  plan: PlanShape | null;
  // What the CR cost (#15). Optional: a report built before #15.
  cost?: CostTotals | null;
}

/** The plan a CR ran on, from its last release planner record. */
export interface PlanShape {
  // The release planner's gate cycle: a plan review that sent the plan back
  // makes the later round the plan.
  cycle: number;
  // Inherited from a cr:test seed rather than planned on this CR.
  seeded: boolean;
  // In plan order, with how many distinct paths each names.
  phases: { id: string; files: number }[];
}

// ── Model requests (pipeline-efficiency #6) ─────────────────────────────────

/**
 * A request on a model route — when and where it ran, and whether the cache
 * served any of it. The shape read for OTHER change requests' rows, which are
 * only ever asked "were you on the route at the time".
 */
export interface RouteRequest {
  agentSessionId: string;
  changeRequestId: string;
  provider: string | null;
  tokensCachedInput: number;
  // Null when the harness recorded no real start (CR-15): the request has no
  // interval, span or window, and adds no model time, wait or overlap.
  startedAt: Date | null;
  // Null when the request never finished — it died or was cancelled in flight.
  endedAt: Date | null;
}

/** One of this CR's `model_requests` rows, as much of it as the report reads. */
export interface RequestRow extends RouteRequest {
  activityRecordId: string;
  // 1-based within the session.
  requestIndex: number;
  // The input the cache did NOT serve. The cached share is not inside it.
  tokensUncachedInput: number;
  tokensOutput: number;
  // The tools the request called, by the name the harness recorded.
  toolCalls: string[];
  retries: number;
  firstTokenAt: Date | null;
  error: string | null;
  // What it cost and where the number came from (#15): null cost = unpriced.
  costUsd?: number | null;
  costSource?: string | null;
}

/** A mid-session request that found the cache no longer held its prefix. */
export interface Eviction {
  agentSessionId: string;
  activityRecordId: string;
  requestIndex: number;
  provider: string | null;
  // The previous request's whole prompt (prefilled + cache read) — what this
  // one should have read back from the cache.
  previousPromptTokens: number;
  cachedTokens: number;
  // `previousPromptTokens − cachedTokens`: the prefix read a second time.
  reprefilledTokens: number;
  firstTokenMs: number | null;
  // Whether another session of THIS stack had a request on the same route
  // between the previous request's end and this one's first token — the window
  // in which something took the cache. Null when the route is not recorded, or
  // either request has no recorded start.
  sameStackOverlap: boolean | null;
}

/** Other sessions on the same route while one activity's requests ran. */
export interface RouteOverlap {
  // Distinct other sessions (any CR in this database) with a request in
  // flight on the same provider while one of this activity's was.
  sessions: number;
  // How many of those belong to another change request.
  otherCrSessions: number;
  // Wall time during which this activity had a request in flight AND another
  // session had one on the same route.
  overlapMs: number;
}

/** A set of model requests, rolled up. See the header for what each number is. */
export interface RequestStats {
  requests: number;
  sessions: number;
  // Requests that ended in an error or never ended.
  failed: number;
  // Transport retries the harness made inside the requests.
  retries: number;
  toolCalls: number;
  modelMs: number;
  firstTokenMs: number;
  firstTokenP50Ms: number | null;
  firstTokenMaxMs: number | null;
  generationMs: number;
  cachedTokens: number;
  prefilledTokens: number;
  outputTokens: number;
  // First request's start → last request's end. The agent loop, where the
  // run recorded requests.
  span: Interval | null;
  evictions: Eviction[];
  // What the requests after each session's first submit call spent. Null when
  // no session submitted, or none sent a request after it.
  afterFirstSubmit: AfterFirstSubmit | null;
}

/** The requests after a session's first submit call, summed. */
export interface AfterFirstSubmit {
  requests: number;
  outputTokens: number;
  modelMs: number;
}

export interface ActivityRequests extends RequestStats {
  overlap: RouteOverlap;
}

// The share of REJECTIONS — not of issues — that were nothing but length caps.
//
// Counting issues is what inflated the original "~90% cosmetic" reading: one
// denial carries many issues, and a payload with four `Too big` and one
// `expected boolean` scores 4:1 cosmetic while still being rejected for the
// boolean. Accepting cosmetic violations would save nothing on it. So the unit
// here is the rejection, and `whollyCosmetic` counts only those where EVERY
// issue was a length cap.
export interface RejectionSummary {
  total: number;
  // Denied by zod. `whollyCosmetic` is the subset where every issue was
  // `too_big`; `mixed` had at least one real shape error alongside.
  schema: number;
  whollyCosmetic: number;
  mixed: number;
  // Denied by the contract's OWN coherence gate — the payload parsed and the
  // reviewer had not done the work. Never cosmetic, and invisible to the log
  // grep that only saw `schema invalid` lines.
  gate: number;
  // Field paths that drew a `too_big`, worst first.
  cappedPaths: { path: string; count: number }[];
  // Activities that called their submit tool and carry no refusals array —
  // neither `submit_rejections` nor the draft's `output_data.rejections`. They
  // closed before the refusals were kept, and closing replaced the draft that
  // held them. Reported so a zero is never read as "clean" when it is really
  // "wiped". A step that never called a submit tool had nothing to refuse and
  // is not counted.
  unmeasuredActivities: number;
}

interface RecordedIssue {
  path?: unknown;
  code?: unknown;
}

interface RecordedRejection {
  kind?: unknown;
  issues?: unknown;
}

// A JSON column's refusals array, or null when it is not one.
function rejectionArray(raw: unknown): RecordedRejection[] | null {
  if (!Array.isArray(raw)) return null;
  return raw.filter(
    (entry): entry is RecordedRejection => entry !== null && typeof entry === 'object',
  );
}

// One activity's refusals: `activity_records.submit_rejections`, which the
// executor copies out of the draft at close, and failing that the draft's own
// `output_data.rejections` — where they live while the run is still going.
// Null when neither holds an array, which means the refusals were never kept
// (the record closed before `submit_rejections` existed, and closing replaced
// the draft), NOT that there were none. The caller has to keep those apart.
function recordedRejections(
  submitRejections: unknown,
  outputData: unknown,
): RecordedRejection[] | null {
  const kept = rejectionArray(submitRejections);
  if (kept !== null) return kept;
  if (outputData === null || typeof outputData !== 'object') return null;
  return rejectionArray((outputData as Record<string, unknown>)['rejections']);
}

// The LAST refusal one activity got — the one the model was still arguing
// with when the run ended. `recordedRejections` hands them back in the order
// the gate appended them, so the final element is it.
function lastRecordedRejection(
  submitRejections: unknown,
  outputData: unknown,
): RecordedRejection | null {
  const all = recordedRejections(submitRejections, outputData);
  if (all === null || all.length === 0) return null;
  return all.at(-1) ?? null;
}

// The field paths and zod codes off one recorded rejection. Everything here
// came out of a JSON column, so each half of each issue is checked before it is
// reported as one.
function issuesOf(entry: RecordedRejection | null): { path: string; code: string }[] {
  if (entry === null || !Array.isArray(entry.issues)) return [];
  return (entry.issues as RecordedIssue[]).flatMap((issue) =>
    typeof issue.path === 'string' && typeof issue.code === 'string'
      ? [{ path: issue.path, code: issue.code }]
      : [],
  );
}

// What metadata-only capture left behind before an error result was exempted
// from it (`agent-trace-redaction.ts`): `[104 bytes]`, and nothing else.
const REDACTED_RESULT = /^\[\d+ bytes]$/;

// Prefer `activity_records.last_rejection` — the executor writes the same
// string there, already flattened, in the same update as the status — and fall
// back to the captured tool result so a CR written before that column existed
// still says why. The kind and the field paths come from `submit_rejections`,
// or from the draft when the record has not closed yet.
export function lastRejectionOf(
  storedText: string | null,
  capturedText: string | undefined,
  outputData: unknown,
  submitRejections: unknown = null,
): LastRejection | null {
  const entry = lastRecordedRejection(submitRejections, outputData);
  const stored = storedText?.trim() ?? '';
  const raw = stored === '' ? (capturedText ?? '') : stored;
  const flat = raw === '' ? null : rejectionLine(raw);
  const redacted = flat !== null && REDACTED_RESULT.test(flat);
  if (entry === null && flat === null) return null;
  return {
    kind: typeof entry?.kind === 'string' ? entry.kind : null,
    issues: issuesOf(entry),
    message: redacted ? null : flat,
    redacted,
  };
}

// A length cap, as opposed to a real shape error. `custom` is deliberately NOT
// counted here: the submit-gate caps raise it with a cap message, but so could
// any future coherence refinement, and this number exists to be trusted rather
// than to look good.
function isCapViolation(issue: RecordedIssue): boolean {
  return issue.code === 'too_big';
}

// Tally one rejection into the running summary and its capped-path histogram.
function tallyRejection(
  entry: RecordedRejection,
  summary: RejectionSummary,
  paths: Map<string, number>,
): void {
  summary.total += 1;
  if (entry.kind === 'gate') {
    summary.gate += 1;
    return;
  }
  summary.schema += 1;
  const issues = Array.isArray(entry.issues) ? (entry.issues as RecordedIssue[]) : [];
  for (const issue of issues) {
    if (!isCapViolation(issue) || typeof issue.path !== 'string') continue;
    paths.set(issue.path, (paths.get(issue.path) ?? 0) + 1);
  }
  const wholly = issues.length > 0 && issues.every((issue) => isCapViolation(issue));
  if (wholly) summary.whollyCosmetic += 1;
  else summary.mixed += 1;
}

/** What `summarizeRejections` needs off one activity record. */
export interface RejectionSource {
  submitRejections: unknown;
  outputData: unknown;
  // cr:test seeds — the refusals belong to the run the seed was taken from.
  seeded: boolean;
  // Whether the run called its submit tool at all (turn-derived or the
  // executor's own count). A run that never submitted had nothing to refuse,
  // so a missing array on it is not a lost measurement.
  submitted: boolean;
}

export function summarizeRejections(records: readonly RejectionSource[]): RejectionSummary {
  const summary: RejectionSummary = {
    total: 0,
    schema: 0,
    whollyCosmetic: 0,
    mixed: 0,
    gate: 0,
    cappedPaths: [],
    unmeasuredActivities: 0,
  };
  const paths = new Map<string, number>();
  for (const record of records) {
    if (record.seeded) continue;
    const rejections = recordedRejections(record.submitRejections, record.outputData);
    if (rejections === null) {
      if (record.submitted) summary.unmeasuredActivities += 1;
      continue;
    }
    for (const entry of rejections) tallyRejection(entry, summary, paths);
  }
  summary.cappedPaths = [...paths.entries()]
    .map(([path, count]) => ({ path, count }))
    .toSorted((a, b) => b.count - a.count);
  return summary;
}

export interface Interval {
  start: number;
  end: number;
}

// cr:test seeds — `inputData.seededFrom` marks a record inherited from a seed.
export function isSeeded(inputData: unknown): boolean {
  return (
    inputData !== null &&
    typeof inputData === 'object' &&
    (inputData as Record<string, unknown>)['seededFrom'] !== undefined
  );
}

// ── Review panels (_plans/review-panels.md 5.3) ─────────────────────────────

// A record's seat on a review panel: one of its members, by key, or the
// consolidator that merged them into the step's output.
export type TimingPanelSeat = { role: 'member'; key: string } | { role: 'consolidator' };

// The seat a record's `inputData.panel` names; null for a single agent's run,
// a null `inputData` or anything else.
export function panelSeatOf(inputData: unknown): TimingPanelSeat | null {
  const panel = isRecord(inputData) ? inputData['panel'] : undefined;
  if (!isRecord(panel)) return null;
  if (panel['role'] === 'member') {
    const key = panel['key'];
    return { role: 'member', key: typeof key === 'string' && key !== '' ? key : '?' };
  }
  return panel['role'] === 'consolidator' ? { role: 'consolidator' } : null;
}

// The agent a run ran on: the one the executor wrote into its record's
// `inputData.execution` when the run started, else the record's own column.
export function ranAgentIdOf(r: { agentId: string | null; inputData: unknown }): string | null {
  const execution = isRecord(r.inputData) ? r.inputData['execution'] : undefined;
  const agentId = isRecord(execution) ? execution['agentId'] : undefined;
  return typeof agentId === 'string' && agentId !== '' ? agentId : r.agentId;
}

// `design_review_l2 [m1] claude-headless-opus-high` — the activity, and on a
// panel run its seat and the agent it ran on, so a panel's members and its
// consolidator, all one activity type in one cycle, read as different rows.
export function timingLabel(row: Pick<TimingRow, 'activityType' | 'panel' | 'agentName'>): string {
  return `${row.activityType}${panelSuffix(row)}`;
}

function panelSuffix(row: Pick<TimingRow, 'panel' | 'agentName'>): string {
  const seat = row.panel ?? null;
  if (seat === null) return '';
  const tag = seat.role === 'member' ? `[${seat.key}]` : '[consolidate]';
  const agent = row.agentName ?? null;
  return agent === null ? ` ${tag}` : ` ${tag} ${agent}`;
}

// A label column as wide as its longest label and a two-space gap, never
// narrower than the column was before panels widened it.
function labelWidth(labels: readonly string[], min: number): number {
  return Math.max(min, ...labels.map((label) => label.length + 2));
}

// Union of a set of intervals, in ms. Overlapping work counts once — that is
// what makes four parallel reviewers cost one reviewer's clock here.
function unionMs(intervals: Interval[]): number {
  const sorted = intervals.filter((i) => i.end > i.start).toSorted((a, b) => a.start - b.start);
  let total = 0;
  let cursor = -1;
  for (const iv of sorted) {
    const start = Math.max(iv.start, cursor);
    if (iv.end > start) {
      total += iv.end - start;
      cursor = iv.end;
    }
  }
  return total;
}

// Sorted, disjoint, and covering exactly what the input covered.
function mergeIntervals(intervals: readonly Interval[]): Interval[] {
  const merged: Interval[] = [];
  for (const iv of intervals.filter((i) => i.end > i.start).toSorted((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last !== undefined && iv.start <= last.end) last.end = Math.max(last.end, iv.end);
    else merged.push({ start: iv.start, end: iv.end });
  }
  return merged;
}

// Time covered by BOTH of two merged interval lists, in ms.
function intersectMs(a: readonly Interval[], b: readonly Interval[]): number {
  let total = 0;
  let i = 0;
  let j = 0;
  for (;;) {
    const x = a.at(i);
    const y = b.at(j);
    if (x === undefined || y === undefined) return total;
    total += Math.max(0, Math.min(x.end, y.end) - Math.max(x.start, y.start));
    if (x.end < y.end) i += 1;
    else j += 1;
  }
}

function overlaps(a: Interval, b: Interval): boolean {
  return a.start < b.end && b.start < a.end;
}

function msBetween(from: Date | null, to: Date | null): number | null {
  return from === null || to === null ? null : Math.max(0, to.getTime() - from.getTime());
}

// A request with no end died or was cancelled in flight: it has no interval to
// overlap anything with, and it adds nothing to model time. Nor has one with no
// recorded start — an end or a first-token stamp alone makes no interval.
function intervalOf(r: RouteRequest): Interval | null {
  return r.startedAt === null || r.endedAt === null
    ? null
    : { start: r.startedAt.getTime(), end: r.endedAt.getTime() };
}

// The whole prompt one request sent: what it prefilled plus what the cache
// served.
function promptTokens(r: RequestRow): number {
  return r.tokensUncachedInput + r.tokensCachedInput;
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = out.get(k);
    if (list === undefined) out.set(k, [item]);
    else list.push(item);
  }
  return out;
}

// A request's route, for grouping. An unrecorded provider is its own route
// for the cache test, and never "the same route" as anything for the overlap
// tests — those skip it.
function routeKey(r: RouteRequest): string {
  return r.provider ?? '';
}

// A cache hit reads back ~all of the previous request's prompt: ollama and the
// gateways match the prefix in blocks, so a healthy mid-session request's
// cache read sits at 90–100% of the prompt before it. A lost cache drops it to
// zero, or to the few thousand tokens of system prompt another session
// happened to share. Half sits far from both, so neither block rounding nor a
// shared system prompt flips the verdict.
export const EVICTION_CACHED_SHARE = 0.5;
// And the prefix lost has to be worth reading twice: on a 3k-token prompt half
// is one cache block, and prefilling it again costs well under a second.
export const EVICTION_MIN_LOST_TOKENS = 2048;

/**
 * Whether `r` lost the cached prefix `previous` (the session's last request
 * that carried a prompt) had built.
 *
 * Three things that look like an eviction and are not:
 *   - A route that never served a cache read in the window is not evicting, it
 *     is not caching (OpenRouter's cache is a dashboard setting, #19). Without
 *     this, every request on it would count.
 *   - A prompt SMALLER than the previous one was rewritten (compacted) by the
 *     harness; the lost prefix is the harness's doing, not the route's.
 *   - A failed request carries no tokens and is skipped as a predecessor.
 */
export function isEviction(
  previous: RequestRow,
  r: RequestRow,
  cachingRoutes: ReadonlySet<string>,
): boolean {
  const before = promptTokens(previous);
  if (!cachingRoutes.has(routeKey(r))) return false;
  if (promptTokens(r) < before) return false;
  return (
    r.tokensCachedInput < before * EVICTION_CACHED_SHARE &&
    before - r.tokensCachedInput >= EVICTION_MIN_LOST_TOKENS
  );
}

/** Every request on the routes this CR used, in its window, and which routes cache. */
export interface RouteContext {
  // This CR's requests and every other CR's in this database, on the same
  // providers, overlapping the CR's request window.
  requests: readonly RouteRequest[];
  // Routes (`provider`) that served a cache read at least once in that set.
  caching: ReadonlySet<string>;
}

export function routeContext(
  own: readonly RouteRequest[],
  otherCrs: readonly RouteRequest[],
): RouteContext {
  const requests = [...own, ...otherCrs];
  const caching = new Set(requests.filter((r) => r.tokensCachedInput > 0).map((r) => routeKey(r)));
  return { requests, caching };
}

// Whether another session of this stack had a request on `r`'s route between
// the end of the request before it and `r`'s first token. That is the window
// in which something took the cache: a request that arrived while this session
// sat between requests, or one that held the slot while `r` queued for it.
// False when either end of that window is unknown.
function routeBusyBetween(
  previous: RequestRow,
  r: RequestRow,
  route: readonly RouteRequest[],
): boolean {
  const start = previous.endedAt ?? previous.startedAt;
  const end = r.firstTokenAt ?? r.endedAt ?? r.startedAt;
  if (start === null || end === null) return false;
  const window: Interval = { start: start.getTime(), end: end.getTime() };
  return route.some((o) => {
    if (o.provider !== r.provider || o.agentSessionId === r.agentSessionId) return false;
    const iv = intervalOf(o);
    return iv !== null && iv.start <= window.end && iv.end >= window.start;
  });
}

// Detected from tokens alone; its wait and same-stack overlap are unknown when
// either request has no recorded start — never bridged over an untimed one.
function evictionOf(previous: RequestRow, r: RequestRow, route: RouteContext): Eviction {
  const before = promptTokens(previous);
  const timed = previous.startedAt !== null && r.startedAt !== null;
  return {
    agentSessionId: r.agentSessionId,
    activityRecordId: r.activityRecordId,
    requestIndex: r.requestIndex,
    provider: r.provider,
    previousPromptTokens: before,
    cachedTokens: r.tokensCachedInput,
    reprefilledTokens: before - r.tokensCachedInput,
    firstTokenMs: timed ? msBetween(r.startedAt, r.firstTokenAt) : null,
    sameStackOverlap:
      !timed || r.provider === null ? null : routeBusyBetween(previous, r, route.requests),
  };
}

/** Every eviction in a set of requests, session by session, in request order. */
export function findEvictions(requests: readonly RequestRow[], route: RouteContext): Eviction[] {
  const out: Eviction[] = [];
  for (const session of groupBy(requests, (r) => r.agentSessionId).values()) {
    let previous: RequestRow | null = null;
    for (const r of session.toSorted((a, b) => a.requestIndex - b.requestIndex)) {
      if (previous !== null && isEviction(previous, r, route.caching)) {
        out.push(evictionOf(previous, r, route));
      }
      if (promptTokens(r) > 0) previous = r;
    }
  }
  return out;
}

// Other sessions whose requests on `provider` overlapped `mine`, by session →
// its change request, and their merged intervals.
function othersOnRoute(
  mine: readonly Interval[],
  provider: string,
  ownSessions: ReadonlySet<string>,
  route: readonly RouteRequest[],
): { sessions: Map<string, string>; intervals: Interval[] } {
  const sessions = new Map<string, string>();
  const intervals: Interval[] = [];
  for (const o of route) {
    if (o.provider !== provider || ownSessions.has(o.agentSessionId)) continue;
    const iv = intervalOf(o);
    if (iv === null) continue;
    intervals.push(iv);
    if (mine.some((m) => overlaps(m, iv))) sessions.set(o.agentSessionId, o.changeRequestId);
  }
  return { sessions, intervals: mergeIntervals(intervals) };
}

/**
 * Who else was on the route while one activity's requests ran: distinct other
 * sessions (this CR's parallel steps and any other CR in this database) with a
 * request in flight on the same provider, and the wall time during which both
 * were in flight. Another stack on the same route leaves no rows here.
 */
export function routeOverlap(
  own: readonly RequestRow[],
  route: readonly RouteRequest[],
): RouteOverlap {
  const ownSessions = new Set(own.map((r) => r.agentSessionId));
  const crId = own.at(0)?.changeRequestId;
  const sessions = new Map<string, string>();
  let overlapMs = 0;
  for (const provider of new Set(own.flatMap((r) => (r.provider === null ? [] : [r.provider])))) {
    const mine = mergeIntervals(
      own.filter((r) => r.provider === provider).flatMap((r) => intervalOf(r) ?? []),
    );
    const others = othersOnRoute(mine, provider, ownSessions, route);
    for (const [session, cr] of others.sessions) sessions.set(session, cr);
    overlapMs += intersectMs(mine, others.intervals);
  }
  return {
    sessions: sessions.size,
    otherCrSessions: [...sessions.values()].filter((cr) => cr !== crId).length,
    overlapMs,
  };
}

// The first request's start → the last one's end (an unfinished one ends
// where it started), over the requests with a recorded start. Null when none
// has one.
export function spanOf(requests: readonly RequestRow[]): Interval | null {
  const timed = requests.flatMap((r) =>
    r.startedAt === null ? [] : [{ start: r.startedAt, end: r.endedAt ?? r.startedAt }],
  );
  if (timed.length === 0) return null;
  return {
    start: Math.min(...timed.map((t) => t.start.getTime())),
    end: Math.max(...timed.map((t) => t.end.getTime())),
  };
}

// The bare submit tools — the tails of the wire names above.
const SUBMIT_TOOLS: readonly string[] = SUBMIT_TOOL_WIRE_NAMES.map((name) =>
  name.slice(name.lastIndexOf('__') + 2),
);

/**
 * Whether a captured tool call is a submit of any registered contract, by the
 * rule the executor counts submits with (`isSubmitCall`: the bare name, or a
 * `__` or `.` separator followed by the exact tool). The one matcher behind
 * the `submits` and `rejected` columns, the last refusal's text, and
 * `callsSubmit` — none of them keeps a matcher of its own.
 */
export function isAnySubmitCall(toolName: string | null): boolean {
  if (toolName === null) return false;
  return SUBMIT_TOOLS.some((tool) => isSubmitCall(toolName, tool));
}

/**
 * Whether a request called a submit tool. A bare name counts on purpose: on
 * CR-3 both triages first called the bare `submit_design_triage`, which dsh
 * refused, and the payload was generated all the same — that call IS the
 * first submit, and what followed it is the cost of the refusal.
 */
export function callsSubmit(toolNames: readonly string[]): boolean {
  return toolNames.some((name) => isAnySubmitCall(name));
}

/**
 * One activity record's tool calls of one name, as the store aggregates them
 * out of `agent_turns.tool_calls` — counted per name in SQL so the arrays
 * (every tool input and result summary, tens of MB on a full CR) never leave
 * the database, and matched here so the SQL holds no matcher of its own.
 */
export interface ToolNameCount {
  activityRecordId: string;
  // `null` when a captured call carries no name.
  name: string | null;
  calls: number;
  // Of those, the ones whose result was an error.
  rejected: number;
}

/** Per activity record: every tool call, and the submit calls among them by `isAnySubmitCall`. */
export function toolStatsOf(rows: readonly ToolNameCount[]): Map<string, TimingToolStats> {
  const stats = new Map<string, TimingToolStats>();
  for (const row of rows) {
    const acc = stats.get(row.activityRecordId) ?? { calls: 0, submits: 0, rejected: 0 };
    acc.calls += row.calls;
    if (isAnySubmitCall(row.name)) {
      acc.submits += row.calls;
      acc.rejected += row.rejected;
    }
    stats.set(row.activityRecordId, acc);
  }
  return stats;
}

/**
 * The last refused call of one tool name in one activity record, with where it
 * sat: the turn, then the call's position inside it — so "last" means the last
 * one the model was shown rather than whichever row the planner returned first.
 */
export interface RejectedCallText {
  activityRecordId: string;
  name: string | null;
  turnIndex: number;
  callIndex: number;
  resultSummary: string;
}

/** Per activity record: the refusal text of its last rejected submit, by `isAnySubmitCall`. */
export function lastRejectionsOf(rows: readonly RejectedCallText[]): Map<string, string> {
  const last = new Map<string, RejectedCallText>();
  for (const row of rows) {
    if (!isAnySubmitCall(row.name)) continue;
    const seen = last.get(row.activityRecordId);
    const later =
      seen === undefined ||
      row.turnIndex > seen.turnIndex ||
      (row.turnIndex === seen.turnIndex && row.callIndex > seen.callIndex);
    if (later) last.set(row.activityRecordId, row);
  }
  return new Map([...last].map(([id, row]) => [id, row.resultSummary]));
}

/**
 * What every request after its session's first submit call spent — the
 * refusals answered, the payloads re-sent, the follow-up prompts, the closing
 * turn. Within a session, in request order; a session that never submitted
 * contributes nothing. Null when nothing came after a submit.
 */
export function afterFirstSubmit(requests: readonly RequestRow[]): AfterFirstSubmit | null {
  const after: AfterFirstSubmit = { requests: 0, outputTokens: 0, modelMs: 0 };
  for (const session of groupBy(requests, (r) => r.agentSessionId).values()) {
    const ordered = session.toSorted((a, b) => a.requestIndex - b.requestIndex);
    const first = ordered.findIndex((r) => callsSubmit(r.toolCalls));
    if (first === -1) continue;
    for (const r of ordered.slice(first + 1)) {
      after.requests += 1;
      after.outputTokens += r.tokensOutput;
      after.modelMs += msBetween(r.startedAt, r.endedAt) ?? 0;
    }
  }
  return after.requests === 0 ? null : after;
}

// The lower median — a real request's wait, never an average of two.
function lowerMedian(sorted: readonly number[]): number | null {
  return sorted.at(Math.floor((sorted.length - 1) / 2)) ?? null;
}

/** Roll a set of requests up: times, tokens, and the evictions among them. */
export function requestStats(requests: readonly RequestRow[], route: RouteContext): RequestStats {
  const waits: number[] = [];
  let modelMs = 0;
  let generationMs = 0;
  for (const r of requests) {
    modelMs += msBetween(r.startedAt, r.endedAt) ?? 0;
    generationMs += msBetween(r.firstTokenAt, r.endedAt) ?? 0;
    const wait = msBetween(r.startedAt, r.firstTokenAt);
    if (wait !== null) waits.push(wait);
  }
  const sorted = waits.toSorted((a, b) => a - b);
  const sum = (pick: (r: RequestRow) => number): number =>
    requests.reduce((n, r) => n + pick(r), 0);
  return {
    requests: requests.length,
    sessions: new Set(requests.map((r) => r.agentSessionId)).size,
    failed: requests.filter((r) => r.error !== null || r.endedAt === null).length,
    retries: sum((r) => r.retries),
    toolCalls: sum((r) => r.toolCalls.length),
    modelMs,
    firstTokenMs: sorted.reduce((n, w) => n + w, 0),
    firstTokenP50Ms: lowerMedian(sorted),
    firstTokenMaxMs: sorted.at(-1) ?? null,
    generationMs,
    cachedTokens: sum((r) => r.tokensCachedInput),
    prefilledTokens: sum((r) => r.tokensUncachedInput),
    outputTokens: sum((r) => r.tokensOutput),
    span: spanOf(requests),
    evictions: findEvictions(requests, route),
    afterFirstSubmit: afterFirstSubmit(requests),
  };
}

/**
 * The per-request view of one CR: each activity record's requests rolled up
 * with its route overlap, and the CR's total.
 *
 * @param own      this CR's requests, seeded records already left out
 * @param otherCrs other change requests' requests on the same providers in the
 *                 CR's request window
 */
export function requestView(
  own: readonly RequestRow[],
  otherCrs: readonly RouteRequest[],
): { byRecord: Map<string, ActivityRequests>; total: RequestStats | null } {
  const route = routeContext(own, otherCrs);
  const byRecord = new Map<string, ActivityRequests>();
  for (const [recordId, requests] of groupBy(own, (r) => r.activityRecordId)) {
    byRecord.set(recordId, {
      ...requestStats(requests, route),
      overlap: routeOverlap(requests, route.requests),
    });
  }
  return { byRecord, total: own.length === 0 ? null : requestStats(own, route) };
}

// `<stepId>--<activityType>/cycle-<n>` → n. Anything else is cycle 1: a step
// that never ran through a gate has one round by definition.
function cycleOf(inputData: unknown): number {
  if (typeof inputData !== 'object' || inputData === null) return 1;
  const stepKey = (inputData as { stepKey?: unknown }).stepKey;
  if (typeof stepKey !== 'string') return 1;
  const m = /\/cycle-(\d{1,6})$/.exec(stepKey);
  if (!m?.[1]) return 1;
  return Number.parseInt(m[1], 10);
}

// `59s`, `1m30s`, `61m01s`; `–` when not known.
function fmtDuration(ms: number | null): string {
  return formatDuration(ms, { style: 'minutesSeconds', none: '–' });
}

// `01:01:30`.
function fmtClock(ms: number): string {
  return formatDuration(ms, { style: 'clock' });
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${String(n)}B`;
  if (n < 1024 * 1024) return `${String(Math.round(n / 1024))}KB`;
  return `${(n / (1024 * 1024)).toFixed(1)}MB`;
}

export function fmtTokens(n: number): string {
  if (n === 0) return '0';
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${String(Math.round(n / 1000))}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

// ── Assembly ───────────────────────────────────────────────────────────────

/**
 * One `activity_records` row as the report reads it: the columns the timing,
 * the rejections, the panel label and the budget are built from. Money is a
 * number here; the store converts its decimals.
 */
export interface TimingRecordSource {
  id: string;
  activityType: string;
  // Its run's number (`cr_runs.number`); null outside runs. Optional: a source without run history.
  run?: number | null;
  phaseId: string | null;
  status: string;
  attemptNumber: number;
  inputData: unknown;
  // Where the persisted rejections live (contract-submit-retry-loops
  // Phase 1) — the crash-proof draft the submit gate writes into.
  outputData: unknown;
  // The stop reason and the cause, side by side on the row anyone looks
  // at first (agent-submit-reliability-and-diagnosis 1d).
  errorMessage: string | null;
  submitAttempts: number | null;
  lastRejection: string | null;
  // Every refusal of the run, kept at close (pipeline-efficiency #6).
  submitRejections: unknown;
  sessionPath: string | null;
  // The record's own attempt columns (run-analysis-service 2.6).
  timing: unknown;
  trigger: unknown;
  deploySha: string | null;
  captureReadyAt: Date | null;
  startedAt: Date | null;
  completedAt: Date | null;
  // A panel run's agent, when `inputData.execution` names none.
  agentId: string | null;
  // The caps the BUDGET block reports against (#15c) — the agent row's
  // values today, which may have moved since the run.
  agent: { taskBudgetTokens: number | null; maxBudgetUsd: number | null } | null;
}

/** Per activity record: its tool calls, submit calls and refused submits, from `agent_turns`. */
export interface TimingToolStats {
  calls: number;
  submits: number;
  rejected: number;
}

/**
 * Everything one CR's report is built from, as the store read it. The store
 * owns the reads; `buildTimingReport` owns every number made from them.
 */
export interface TimingSource {
  cr: { id: string; crNumber: number; title: string; status: string };
  // Ordered by start, then creation.
  records: readonly TimingRecordSource[];
  phases: readonly { id: string; phaseNumber: number }[];
  turns: readonly {
    activityRecordId: string;
    tokensInput: number;
    tokensOutput: number;
    startedAt: Date;
    endedAt: Date;
  }[];
  // Each session's row: its cost and the route evidence its split is read from (plan 5.5).
  sessions: readonly (SessionCostRow & { activityRecordId: string })[];
  // This CR's requests, seeded records already left out (`seededRecordIds`).
  ownRequests: readonly RequestRow[];
  // Other change requests' requests on the same providers in `ownRequests`'
  // window (`requestWindowOf`).
  routeRequests: readonly RouteRequest[];
  // The computed names of the agents panel runs ran on, by id (`panelAgentIdsOf`).
  panelAgents: ReadonlyMap<string, string>;
  // Per activity record id.
  toolStats: ReadonlyMap<string, TimingToolStats>;
  // The refusal TEXT of the last rejected submit, per activity record id.
  lastRejections: ReadonlyMap<string, string>;
}

/** The ids of the records a CR inherited from a cr:test seed. */
export function seededRecordIds(
  records: readonly { id: string; inputData: unknown }[],
): Set<string> {
  return new Set(records.filter((r) => isSeeded(r.inputData)).map((r) => r.id));
}

/**
 * The agents whose names a panel label needs: the agent each panel run ran on.
 * Empty for a CR with no panel.
 */
export function panelAgentIdsOf(
  records: readonly { agentId: string | null; inputData: unknown }[],
): string[] {
  const ids = new Set<string>();
  for (const r of records) {
    const agentId = panelSeatOf(r.inputData) === null ? null : ranAgentIdOf(r);
    if (agentId !== null) ids.add(agentId);
  }
  return [...ids];
}

/**
 * The providers and the window other CRs' requests are read in for the
 * same-route overlap and the eviction windows. Null when `own` used no
 * provider or has no span.
 */
export function requestWindowOf(
  own: readonly RequestRow[],
): { providers: string[]; span: Interval } | null {
  const providers = [...new Set(own.flatMap((r) => (r.provider === null ? [] : [r.provider])))];
  const span = spanOf(own);
  if (providers.length === 0 || span === null) return null;
  return { providers, span };
}

/**
 * Build the timing report for one CR from what its store read out of
 * `activity_records`, `agent_turns`, `agent_sessions` and `model_requests`.
 */
export function buildTimingReport(source: TimingSource): TimingReport {
  const { cr, records, phases, turns, sessions, ownRequests, panelAgents } = source;
  const byTools = source.toolStats;
  const byLastRejection = source.lastRejections;

  const seededIds = seededRecordIds(records);
  const requests = requestView(ownRequests, source.routeRequests);

  const phaseNumber = new Map(phases.map((p) => [p.id, p.phaseNumber]));
  // Each record's sessions with their route evidence, `api_cost_usd` NULL kept as null (#15,
  // plan 5.5).
  const sessionsByRecord = new Map<string, TimingCostSession[]>();
  for (const s of sessions) {
    sessionsByRecord.set(s.activityRecordId, [
      ...(sessionsByRecord.get(s.activityRecordId) ?? []),
      costSessionOf(s),
    ]);
  }
  const followUpsByRecord = new Map<string, number>();
  const upstreamRetriesByRecord = new Map<string, number>();
  const followUpChecksByRecord = new Map<string, string[]>();
  for (const s of sessions) {
    const ids = followUpChecksFromMetadata(s.metadata);
    if (ids.length > 0)
      followUpChecksByRecord.set(s.activityRecordId, [
        ...(followUpChecksByRecord.get(s.activityRecordId) ?? []),
        ...ids,
      ]);
    const n = followUpsOf(s.metadata);
    if (n > 0)
      followUpsByRecord.set(
        s.activityRecordId,
        (followUpsByRecord.get(s.activityRecordId) ?? 0) + n,
      );
    const retries = countIn(s.metadata, 'upstreamRetries');
    if (retries > 0)
      upstreamRetriesByRecord.set(
        s.activityRecordId,
        (upstreamRetriesByRecord.get(s.activityRecordId) ?? 0) + retries,
      );
  }
  interface TurnAgg {
    turns: number;
    tokIn: number;
    tokOut: number;
    // The activity's agent-loop span, widened turn by turn. `endedAt` is the
    // only stamp both harnesses record truthfully (claude-code writes the same
    // instant into `startedAt`), so both ends of the span come from it.
    first: number;
    last: number;
  }
  const byRecord = new Map<string, TurnAgg>();
  for (const t of turns) {
    const at = t.endedAt.getTime();
    const agg = byRecord.get(t.activityRecordId) ?? {
      turns: 0,
      tokIn: 0,
      tokOut: 0,
      first: at,
      last: at,
    };
    agg.turns += 1;
    agg.tokIn += t.tokensInput;
    agg.tokOut += t.tokensOutput;
    agg.first = Math.min(agg.first, at);
    agg.last = Math.max(agg.last, at);
    byRecord.set(t.activityRecordId, agg);
  }

  // One activity's agent loop: its requests' span when it recorded requests
  // (both ends real), its turns' span otherwise (see the header).
  const agentSpan = (recordId: string): Interval | null => {
    const span = requests.byRecord.get(recordId)?.span;
    if (span !== undefined && span !== null) return span;
    const agg = byRecord.get(recordId);
    return agg === undefined ? null : { start: agg.first, end: agg.last };
  };

  const rows: TimingRow[] = records.map((r) => {
    const agg = byRecord.get(r.id);
    const req = requests.byRecord.get(r.id) ?? null;
    const span = agentSpan(r.id);
    const wallMs =
      r.startedAt && r.completedAt ? r.completedAt.getTime() - r.startedAt.getTime() : null;
    // cr:test seeds — a record the CR inherited from a seed did not run here;
    // it is listed, flagged, and kept out of every total.
    const seeded = isSeeded(r.inputData);
    const panel = panelSeatOf(r.inputData);
    const ranOn = panel === null ? null : ranAgentIdOf(r);
    return {
      activityType: r.activityType,
      run: r.run ?? null,
      panel,
      agentName: ranOn === null ? null : (panelAgents.get(ranOn) ?? null),
      phase: r.phaseId ? (phaseNumber.get(r.phaseId) ?? null) : null,
      cycle: cycleOf(r.inputData),
      status: r.status,
      seeded,
      attemptNumber: r.attemptNumber,
      startedAt: r.startedAt,
      completedAt: r.completedAt,
      wallMs,
      agentMs: span === null ? null : span.end - span.start,
      turns: agg?.turns ?? 0,
      submits: byTools.get(r.id)?.submits ?? 0,
      rejected: byTools.get(r.id)?.rejected ?? 0,
      rejection: lastRejectionOf(
        r.lastRejection,
        byLastRejection.get(r.id),
        r.outputData,
        r.submitRejections,
      ),
      submitAttempts: r.submitAttempts,
      followUps: followUpsByRecord.get(r.id) ?? 0,
      upstreamRetries: upstreamRetriesByRecord.get(r.id) ?? 0,
      followUpChecks: followUpChecksByRecord.get(r.id) ?? [],
      errorMessage: r.errorMessage,
      sessionPath: r.sessionPath,
      attempt: attemptColumnsOf(r),
      toolsPerTurn:
        agg === undefined || agg.turns === 0 ? 0 : (byTools.get(r.id)?.calls ?? 0) / agg.turns,
      tokensInput: req === null ? (agg?.tokIn ?? 0) : req.cachedTokens + req.prefilledTokens,
      tokensOutput: req === null ? (agg?.tokOut ?? 0) : req.outputTokens,
      requests: req,
      cost: activityCostOf(
        sessionsByRecord.get(r.id) ?? [],
        ownRequests.filter((request) => request.activityRecordId === r.id),
      ),
      budget: {
        tokens: req === null ? null : req.prefilledTokens + req.outputTokens,
        taskBudgetTokens: r.agent?.taskBudgetTokens ?? null,
        maxBudgetUsd: r.agent?.maxBudgetUsd ?? null,
      },
      disputes: stepDisputesOf(r.outputData, r.submitRejections),
      repoChecks: stepRepoChecksOf(r.outputData),
    };
  });

  // Seeded records carry the SOURCE CR's timestamps: out of every total.
  const ran = records.filter((r) => !isSeeded(r.inputData));
  const activityIntervals: Interval[] = ran.flatMap((r) =>
    r.startedAt === null || r.completedAt === null
      ? []
      : [{ start: r.startedAt.getTime(), end: r.completedAt.getTime() }],
  );
  // One interval per ACTIVITY, not per turn — see the header. Unioned for the
  // same reason the activity intervals are: parallel reviewers overlap.
  const agentIntervals: Interval[] = ran.flatMap((r) => agentSpan(r.id) ?? []);

  const starts = activityIntervals.map((i) => i.start);
  const ends = activityIntervals.map((i) => i.end);
  const totalWallMs = starts.length > 0 ? Math.max(...ends) - Math.min(...starts) : 0;

  const prefill = prefillFrom(sessions.map((row) => row.metadata));

  const slowest = rows.reduce<TimingRow | null>(
    (best, row) =>
      !row.seeded && row.wallMs !== null && (best === null || row.wallMs > (best.wallMs ?? 0))
        ? row
        : best,
    null,
  );

  return {
    crNumber: cr.crNumber,
    crId: cr.id,
    title: cr.title,
    crStatus: cr.status,
    rows,
    totalWallMs,
    criticalPathMs: unionMs(activityIntervals),
    agentLoopMs: unionMs(agentIntervals),
    totalTokensInput: rows.reduce((s, r) => s + r.tokensInput, 0),
    totalTokensOutput: rows.reduce((s, r) => s + r.tokensOutput, 0),
    slowest,
    resubmitted: rows.filter((r) => r.submits > 1).toSorted((a, b) => b.submits - a.submits),
    rejections: summarizeRejections(
      records.map((r) => ({
        submitRejections: r.submitRejections,
        outputData: r.outputData,
        seeded: seededIds.has(r.id),
        submitted: (byTools.get(r.id)?.submits ?? 0) > 0 || (r.submitAttempts ?? 0) > 0,
      })),
    ),
    prefill: prefill.slices,
    prefillUserMessageBytes: prefill.userMessageBytes,
    prefillSystemPromptBytes: prefill.systemPromptBytes,
    prefillOutputSchemaBytes: prefill.outputSchemaBytes,
    prefillRuns: prefill.runs,
    requests: requests.total,
    plan: planShapeOf(records),
    cost: costTotalsOf(rows),
  };
}

// `agent_sessions.metadata.followUps`, checked like every field off the JSON
// column: anything but a count reads as none.
function followUpsOf(meta: unknown): number {
  return countIn(meta, 'followUps');
}

// A count off `agent_sessions.metadata`: anything but a positive integer
// reads as none.
function countIn(meta: unknown, key: 'followUps' | 'upstreamRetries'): number {
  if (typeof meta !== 'object' || meta === null) return 0;
  const fields = meta as { followUps?: unknown; upstreamRetries?: unknown };
  const n = key === 'followUps' ? fields.followUps : fields.upstreamRetries;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : 0;
}

/**
 * Roll `agent_sessions.metadata.promptBytes` up across the CR: how many bytes
 * of prompt each named context section accounted for, and how many runs carried
 * it. Written by `model-agent` (see `PromptBytes`), so a CR that ran before the
 * instrumentation landed produces an empty list rather than zeros.
 */
interface StoredPromptBytes {
  userMessage: number;
  systemPrompt: number;
  // The contract's `## Output schema` block, appended to the system prompt
  // after the template — sent ON TOP of `systemPrompt`, not inside it. 0 when
  // the run sent none, or ran before it was counted.
  outputSchema: number;
  sections: Record<string, number>;
}

// `metadata` is untyped JSON off the row, so every field is checked before it
// is added to a total. A session written before the instrumentation landed
// returns null and contributes nothing.
function promptBytesOf(meta: unknown): StoredPromptBytes | null {
  if (typeof meta !== 'object' || meta === null) return null;
  const pb = (meta as { promptBytes?: unknown }).promptBytes;
  if (typeof pb !== 'object' || pb === null) return null;
  // Any other field is ignored rather than failing the read: the writer is
  // free to add one before this reader knows it.
  const { userMessage, systemPrompt, outputSchema, sections } = pb as {
    userMessage?: unknown;
    systemPrompt?: unknown;
    outputSchema?: unknown;
    sections?: unknown;
  };
  // Built through a Map rather than by keying an object: the section names come
  // out of a JSON column, so `clean[name] = …` is an injection sink as far as
  // the linter is concerned, and it is right that it is one.
  const clean = Object.fromEntries(
    typeof sections === 'object' && sections !== null
      ? Object.entries(sections).filter(
          (entry): entry is [string, number] => typeof entry[1] === 'number',
        )
      : [],
  );
  return {
    userMessage: typeof userMessage === 'number' ? userMessage : 0,
    systemPrompt: typeof systemPrompt === 'number' ? systemPrompt : 0,
    outputSchema: typeof outputSchema === 'number' ? outputSchema : 0,
    sections: clean,
  };
}

export function prefillFrom(metadatas: unknown[]): {
  slices: PrefillSlice[];
  userMessageBytes: number;
  systemPromptBytes: number;
  outputSchemaBytes: number;
  runs: number;
} {
  const bySection = new Map<string, PrefillSlice>();
  let userMessageBytes = 0;
  let systemPromptBytes = 0;
  let outputSchemaBytes = 0;
  let runs = 0;
  for (const meta of metadatas) {
    const pb = promptBytesOf(meta);
    if (pb === null) continue;
    runs += 1;
    userMessageBytes += pb.userMessage;
    systemPromptBytes += pb.systemPrompt;
    outputSchemaBytes += pb.outputSchema;
    for (const [name, bytes] of Object.entries(pb.sections)) {
      const slice = bySection.get(name) ?? { name, bytes: 0, runs: 0 };
      slice.bytes += bytes;
      slice.runs += 1;
      bySection.set(name, slice);
    }
  }
  return {
    slices: [...bySection.values()].toSorted((a, b) => b.bytes - a.bytes),
    userMessageBytes,
    systemPromptBytes,
    outputSchemaBytes,
    runs,
  };
}

/** The table, as a string, so cr-test can print it beside its verdict. */
// A record that did not reach `success` is worth seeing in the table, not
// filtering out — a failed step still spent wall clock and tokens.
function statusFlagOf(r: TimingRow): string {
  if (r.seeded) return ' [seeded]';
  return r.status === 'success' ? '' : ` [${r.status}]`;
}

// The table's lines, each run's rows under a `run <n>` heading once the CR has run more than once
// (activity-data-model 5.1); one run reads as it always did. Rows arrive grouped by run.
function withRunHeadings<T extends { r: TimingRow }>(
  rows: readonly T[],
  line: (row: T) => string,
): string[] {
  const runs = new Set(rows.map(({ r }) => r.run ?? null));
  if (runs.size <= 1) return rows.map((row) => line(row));
  const out: string[] = [];
  let current: number | null | undefined;
  for (const row of rows) {
    const run = row.r.run ?? null;
    if (run !== current) {
      out.push(run === null ? 'outside runs' : `run ${String(run)}`);
      current = run;
    }
    out.push(line(row));
  }
  return out;
}

export function renderTiming(report: TimingReport): string {
  const labelled = report.rows.map((r) => ({ r, label: timingLabel(r) + statusFlagOf(r) }));
  const width = labelWidth(
    labelled.map(({ label }) => label),
    28,
  );
  const header =
    'activity'.padEnd(width) +
    'phase'.padEnd(7) +
    'cycle'.padEnd(7) +
    'wall'.padEnd(9) +
    'agent'.padEnd(9) +
    'model'.padEnd(9) +
    'turns'.padStart(5) +
    'req'.padStart(5) +
    'sub'.padStart(5) +
    'fu'.padStart(4) +
    't/turn'.padStart(8) +
    '  ' +
    'tok_in'.padStart(8) +
    '  ' +
    'tok_out'.padStart(8) +
    'cache'.padStart(7) +
    'ev'.padStart(4) +
    'up'.padStart(4) +
    'cost'.padStart(11);
  const rule = '─'.repeat(header.length);
  const body = withRunHeadings(
    labelled,
    ({ r, label }) =>
      label.padEnd(width) +
      (r.phase === null ? '–' : String(r.phase)).padEnd(7) +
      String(r.cycle).padEnd(7) +
      (r.seeded ? '–' : fmtDuration(r.wallMs)).padEnd(9) +
      (r.seeded ? '–' : fmtDuration(r.agentMs)).padEnd(9) +
      // Σ request durations — `–` when the run recorded no requests.
      (r.requests === null ? '–' : fmtDuration(r.requests.modelMs)).padEnd(9) +
      String(r.turns).padStart(5) +
      (r.requests === null ? '–' : String(r.requests.requests)).padStart(5) +
      // A `!` on anything past the first submit: the contract rejected the
      // deliverable and the model paid another full round-trip to rewrite it.
      `${String(r.submits)}${r.submits > 1 ? '!' : ' '}`.padStart(5) +
      // Follow-ups: the run ended its turn unfinished and was told so on the
      // same session. `–` for none, so a real one stands out.
      (r.followUps === 0 ? '–' : String(r.followUps)).padStart(4) +
      (r.turns === 0 ? '–' : r.toolsPerTurn.toFixed(2)).padStart(8) +
      '  ' +
      fmtTokens(r.tokensInput).padStart(8) +
      '  ' +
      fmtTokens(r.tokensOutput).padStart(8) +
      (r.requests === null ? '–' : cacheShare(r.requests)).padStart(7) +
      // Evictions: `–` for none, like `fu`, so a real one stands out.
      (r.requests === null || r.requests.evictions.length === 0
        ? '–'
        : String(r.requests.evictions.length)
      ).padStart(4) +
      // Upstream retries: a failed model call re-sent on the same session.
      (r.upstreamRetries === 0 ? '–' : String(r.upstreamRetries)).padStart(4) +
      // What it cost (#15): `~` partly estimated, `≥` a lower bound, `?` unpriced.
      (r.seeded ? '–' : costCell(r.cost)).padStart(11),
  );
  const slowest =
    report.slowest === null
      ? '–'
      : `${timingLabel(report.slowest)} ${fmtDuration(report.slowest.wallMs)}`;
  return [
    header,
    rule,
    ...body,
    rule,
    `TOTAL wall ${fmtClock(report.totalWallMs)} · critical path ${fmtClock(report.criticalPathMs)} · ` +
      `agent loop ${fmtClock(report.agentLoopMs)} · outside loop ${fmtClock(Math.max(0, report.criticalPathMs - report.agentLoopMs))}`,
    `tokens in ${fmtTokens(report.totalTokensInput)} · out ${fmtTokens(report.totalTokensOutput)} · slowest ${slowest}`,
    ...costLine(report),
    ...budgetLines(report),
    ...planLines(report),
    ...requestLines(report),
    ...resubmitLines(report),
    ...followUpLines(report),
    ...rejectionLines(report),
    ...disputeLines(report.rows, activityLabel),
    ...repoCheckLines(report.rows, activityLabel),
    ...prefillLines(report),
    ...attemptLines(report),
  ].join('\n');
}

// What each attempt's own record says (run-analysis-service 2.6): the
// executor's split of its time, why it ran, the build that ran it and whether
// its rows are complete for the Run Recorder. Rows from before the columns
// print `–`.
function attemptLines(report: TimingReport): string[] {
  const rows = report.rows.filter((r) => !r.seeded);
  if (rows.every((r) => r.attempt.deploySha === null && r.attempt.trigger === null)) return [];
  const width = labelWidth(
    rows.map((r) => activityLabel(r)),
    30,
  );
  return [
    '',
    'ATTEMPTS (context · loop · deliver · trigger · build · capture-ready)',
    ...rows.map((r) => {
      const a = r.attempt;
      return (
        `  ${activityLabel(r).padEnd(width)}` +
        `${fmtDuration(a.contextMs).padStart(8)} ${fmtDuration(a.agentLoopMs).padStart(8)} ${fmtDuration(a.deliverMs).padStart(8)}  ` +
        `${triggerCell(a).padEnd(14)}${(a.deploySha ?? '–').slice(0, 9).padEnd(10)}${a.captureReady ? 'yes' : 'no'}`
      );
    }),
  ];
}

// `send_back #2` — why the attempt ran, and which attempt of its step it was.
function triggerCell(a: AttemptColumns): string {
  if (a.trigger === null) return '–';
  if (a.attemptOfStep === null) return a.trigger;
  return `${a.trigger} #${String(a.attemptOfStep)}`;
}

function pct(part: number, whole: number): string {
  return whole === 0 ? '–' : `${String(Math.round((part / whole) * 100))}%`;
}

// Cache read as a share of all input.
function cacheShare(s: RequestStats): string {
  return pct(s.cachedTokens, s.cachedTokens + s.prefilledTokens);
}

// A per-request wait: tenths under ten seconds, where a p50 lives.
function fmtWait(ms: number | null): string {
  return formatDuration(ms, { style: 'wait', none: '–' });
}

function evictedTokens(evictions: readonly Eviction[]): number {
  return evictions.reduce((n, e) => n + e.reprefilledTokens, 0);
}

function evictedWaitMs(evictions: readonly Eviction[]): number {
  return evictions.reduce((n, e) => n + (e.firstTokenMs ?? 0), 0);
}

// Whether the route was busy with this stack's own work when each eviction
// happened. An eviction with nothing of this stack's on the route was caused
// by something this database cannot see: that is the sentence that answers
// "was another stack on ml01" from one stack's own rows.
function evictionCauseLine(evictions: readonly Eviction[]): string {
  const alone = evictions.filter((e) => e.sameStackOverlap === false).length;
  const unknown = evictions.filter((e) => e.sameStackOverlap === null).length;
  const parts: string[] = [];
  if (alone > 0) {
    parts.push(
      `${countOf(alone, 'eviction')} with no same-stack overlap — another stack or another client on the route`,
    );
  }
  if (unknown > 0) parts.push(`${String(unknown)} on an unrecorded route, not checked`);
  if (parts.length === 0) {
    parts.push('every one had another session of this stack on the route (see per activity)');
  }
  return `    ${parts.join(' · ')}`;
}

function evictionSummaryLines(t: RequestStats): string[] {
  if (t.evictions.length === 0) return ['  EVICTIONS 0'];
  return [
    `  EVICTIONS ${String(t.evictions.length)} · ${fmtTokens(evictedTokens(t.evictions))} tokens re-prefilled · ` +
      `${fmtDuration(evictedWaitMs(t.evictions))} waiting for their first token`,
    evictionCauseLine(t.evictions),
  ];
}

// `developer p2 c3` — enough to tell two rows of the same step apart; a panel
// run's seat and agent after it (`code_review_l2 p1 c2 [m1] codex-…`), since a
// panel's members and consolidator share the step, the phase and the cycle.
export function activityLabel(
  row: Pick<TimingRow, 'activityType' | 'phase' | 'cycle' | 'panel' | 'agentName'>,
): string {
  const phase = row.phase === null ? '' : ` p${String(row.phase)}`;
  const cycle = row.cycle > 1 ? ` c${String(row.cycle)}` : '';
  return `${row.activityType}${phase}${cycle}${panelSuffix(row)}`;
}

function activityRequestLines(row: TimingRow, width: number): string[] {
  const s = row.requests;
  if (s === null || row.seeded) return [];
  const lines = [
    `    ${activityLabel(row).padEnd(width)}${String(s.requests).padStart(4)} req · ` +
      `model ${fmtDuration(s.modelMs)} · first token ${fmtDuration(s.firstTokenMs)} ` +
      `(p50 ${fmtWait(s.firstTokenP50Ms)}, max ${fmtWait(s.firstTokenMaxMs)}) · ` +
      `generation ${fmtDuration(s.generationMs)} · cache ${cacheShare(s)} · ` +
      `prefilled ${fmtTokens(s.prefilledTokens)}`,
  ];
  const detail: string[] = [];
  if (s.afterFirstSubmit !== null) {
    detail.push(
      `after first submit: ${fmtTokens(s.afterFirstSubmit.outputTokens)} out ` +
        `(${pct(s.afterFirstSubmit.outputTokens, s.outputTokens)}), ` +
        `${fmtDuration(s.afterFirstSubmit.modelMs)} model time`,
    );
  }
  if (s.evictions.length > 0) {
    detail.push(
      `${countOf(s.evictions.length, 'eviction')}: ${fmtTokens(evictedTokens(s.evictions))} re-prefilled, ` +
        `${fmtDuration(evictedWaitMs(s.evictions))} first-token wait`,
    );
  }
  if (s.overlap.sessions > 0) {
    detail.push(
      `route shared with ${countOf(s.overlap.sessions, 'other session')} ` +
        `(${String(s.overlap.otherCrSessions)} on other CRs) for ${fmtDuration(s.overlap.overlapMs)}`,
    );
  }
  if (detail.length > 0) lines.push(`        ${detail.join(' · ')}`);
  return lines;
}

// The cost of refused submits across the CR (plan #1's measure): what every
// step spent after its first submit, and how many steps spent anything there.
function afterFirstSubmitLines(report: TimingReport, t: RequestStats): string[] {
  const after = t.afterFirstSubmit;
  if (after === null) return [];
  const activities = report.rows.filter(
    (r) => !r.seeded && r.requests !== null && r.requests.afterFirstSubmit !== null,
  ).length;
  return [
    `  after first submit: ${fmtTokens(after.outputTokens)} out (${pct(after.outputTokens, t.outputTokens)}) · ` +
      `${fmtDuration(after.modelMs)} model time · ${countOf(after.requests, 'request')} in ` +
      countOf(activities, 'activity', 'activities'),
  ];
}

// The last release planner record whose output carries a plan — a closed
// record's `payload`, or a running draft's `submitted` (the doer's payload, as
// the contract reader reads it in either layout).
export function planShapeOf(
  records: readonly { activityType: string; inputData: unknown; outputData: unknown }[],
): PlanShape | null {
  for (const record of records.toReversed()) {
    if (record.activityType !== 'release_planner') continue;
    const phases = planPhasesOf(record.outputData);
    if (phases === null) continue;
    return { cycle: cycleOf(record.inputData), seeded: isSeeded(record.inputData), phases };
  }
  return null;
}

function planPhasesOf(outputData: unknown): PlanShape['phases'] | null {
  if (!isRecord(outputData)) return null;
  const phases = readDoerDelivery(outputData).payload['phases'];
  if (!Array.isArray(phases)) return null;
  return phases.flatMap((phase: unknown) =>
    isRecord(phase)
      ? [
          {
            id: typeof phase['id'] === 'string' ? phase['id'] : '?',
            files: distinctPaths(phase['files']),
          },
        ]
      : [],
  );
}

function distinctPaths(files: unknown): number {
  if (!Array.isArray(files)) return 0;
  const paths = files.flatMap((file: unknown) =>
    isRecord(file) && typeof file['path'] === 'string' ? [file['path']] : [],
  );
  return new Set(paths).size;
}

// ── Cost and budget (pipeline-efficiency #15) ───────────────────────────────

/**
 * One activity's cost from its sessions' `api_cost_usd` (null kept: one
 * unpriced session makes the activity unpriced), each session split by its own
 * route with its own requests (`sessionCostOf`, plan 5.5 — the rule the snapshot,
 * the baselines and run.numbers@2 call). A request joins its session by id,
 * never by the record; one naming no listed session still counts in
 * `requests` and adds to no split. Null when it filed no session.
 */
export function activityCostOf(
  sessions: readonly TimingCostSession[],
  requests: readonly TimingCostRequest[],
): ActivityCost | null {
  if (sessions.length === 0) return null;
  let usd: number | null = 0;
  let knownUsd = 0;
  let estimatedUsd = 0;
  for (const session of sessions) {
    const cost = sessionCostOf(
      session,
      requests
        .filter((r) => r.agentSessionId === session.id)
        .map((r) => ({
          costUsd: r.costUsd ?? null,
          costSource: r.costSource ?? null,
          tokensCachedInput: r.tokensCachedInput ?? null,
        })),
    );
    usd = cost.usd === null || usd === null ? null : usd + cost.usd;
    knownUsd += cost.knownUsd;
    estimatedUsd += cost.knownEstimatedUsd;
  }
  const unpricedRequests = requests.filter(
    (r) => r.costUsd === null || r.costUsd === undefined,
  ).length;
  return {
    usd: usd === null ? null : roundUsd(usd),
    chargedUsd: roundUsd(knownUsd - estimatedUsd),
    estimatedUsd: roundUsd(estimatedUsd),
    estimated: roundUsd(estimatedUsd) > 0,
    requests: requests.length,
    unpricedRequests,
  };
}

/** The CR's cost over the activities that ran here. Null when none filed a session. */
export function costTotalsOf(rows: readonly TimingRow[]): CostTotals | null {
  const costs = rows.flatMap((row) => (row.seeded || !row.cost ? [] : [row.cost]));
  if (costs.length === 0) return null;
  const totals: CostTotals = {
    usd: 0,
    estimatedUsd: 0,
    unpricedActivities: 0,
    unpricedRequests: 0,
    unpricedKnownUsd: 0,
  };
  for (const cost of costs) {
    if (cost.usd === null) {
      totals.unpricedActivities += 1;
      totals.unpricedRequests += cost.unpricedRequests;
      totals.unpricedKnownUsd += cost.chargedUsd + cost.estimatedUsd;
    } else {
      totals.usd += cost.usd;
      totals.estimatedUsd += cost.estimatedUsd;
    }
  }
  return {
    ...totals,
    usd: roundUsd(totals.usd),
    estimatedUsd: roundUsd(totals.estimatedUsd),
    unpricedKnownUsd: roundUsd(totals.unpricedKnownUsd),
  };
}

export function fmtUsd(usd: number): string {
  if (usd === 0) return '$0';
  if (usd < 0.000_05) return '<$0.0001';
  return usd < 1 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
}

/**
 * The `cost` column: `$…` priced, `~$…` partly estimated from the route's
 * rates, `≥$…` unpriced with a known part (a lower bound), `?` unpriced,
 * `–` no session.
 */
export function costCell(cost: ActivityCost | null | undefined): string {
  if (cost === null || cost === undefined) return '–';
  if (cost.usd !== null) return `${cost.estimatedUsd > 0 ? '~' : ''}${fmtUsd(cost.usd)}`;
  const known = cost.chargedUsd + cost.estimatedUsd;
  return known > 0 ? `≥${fmtUsd(known)}` : '?';
}

export function costLine(report: TimingReport): string[] {
  const cost = report.cost;
  if (cost === null || cost === undefined) return [];
  const estimated =
    cost.estimatedUsd > 0
      ? ` · ${fmtUsd(cost.estimatedUsd)} of it estimated (API-equivalent, list price)`
      : '';
  if (cost.unpricedActivities === 0) return [`cost ${fmtUsd(cost.usd)}${estimated}`];
  const known =
    cost.unpricedKnownUsd > 0 ? ` (≥ ${fmtUsd(cost.unpricedKnownUsd)} of them known)` : '';
  return [
    `cost ${fmtUsd(cost.usd)}${estimated} · unpriced: ` +
      `${countOf(cost.unpricedActivities, 'activity', 'activities')}, ` +
      `${countOf(cost.unpricedRequests, 'request')}${known}`,
  ];
}

function shareOf(spent: number, cap: number | null): string {
  return cap === null || cap <= 0 ? '' : ` (${String(Math.round((spent / cap) * 100))}%)`;
}

// Spend against each agent's caps (#15c). REPORT ONLY: nothing stops a run on
// these numbers until real runs have calibrated the caps. Tokens are what a
// budget should count — uncached input + output, never cache reads — so only
// a run that recorded its requests has them.
export function budgetLines(report: TimingReport): string[] {
  const width = labelWidth(
    report.rows.filter((row) => !row.seeded && row.budget != null).map((r) => activityLabel(r)),
    34,
  );
  const lines = report.rows.flatMap((row) => {
    const budget = row.budget;
    if (row.seeded || budget === null || budget === undefined) return [];
    const parts: string[] = [];
    if (budget.taskBudgetTokens !== null && budget.tokens !== null) {
      parts.push(
        `${fmtTokens(budget.tokens)} / ${fmtTokens(budget.taskBudgetTokens)} tokens` +
          shareOf(budget.tokens, budget.taskBudgetTokens),
      );
    }
    const usd = row.cost?.usd ?? null;
    if (budget.maxBudgetUsd !== null && usd !== null) {
      parts.push(
        `${fmtUsd(usd)} / ${fmtUsd(budget.maxBudgetUsd)}${shareOf(usd, budget.maxBudgetUsd)}`,
      );
    }
    return parts.length === 0 ? [] : [`  ${activityLabel(row).padEnd(width)}${parts.join(' · ')}`];
  });
  if (lines.length === 0) return [];
  return [
    '',
    'BUDGET — report only, stops nothing: uncached input + output (never cache reads) against ' +
      'taskBudgetTokens, cost against maxBudgetUsd',
    ...lines,
  ];
}

// Phases per CR and files per phase (pipeline-efficiency #4): a phase with no
// files, or very few, cost a developer session and a code review for little
// change.
export function planLines(report: TimingReport): string[] {
  const plan = report.plan;
  if (plan === null) return [];
  const source = `release_planner cycle ${String(plan.cycle)}${plan.seeded ? ', seeded' : ''}`;
  const files = plan.phases.map((phase) => phaseFiles(phase)).join(' · ');
  const bare = plan.phases.filter((phase) => phase.files === 0).length;
  const flag = bare === 0 ? '' : ` · ${countOf(bare, 'phase')} with no files`;
  return [
    '',
    `PLAN ${countOf(plan.phases.length, 'phase')} (${source}) · files per phase: ${files}${flag}`,
  ];
}

function phaseFiles(phase: PlanShape['phases'][number]): string {
  return `${phase.id} ${String(phase.files)}`;
}

// Where the model time went, request by request (pipeline-efficiency #6). The
// CR's totals first, then one line per activity that recorded requests. A CR
// whose model runs recorded none says so: silence would read as "no model
// time", when it is really "not measured".
export function requestLines(report: TimingReport): string[] {
  const unrecorded = report.rows.filter(
    (r) => !r.seeded && r.turns > 0 && r.requests === null,
  ).length;
  const t = report.requests;
  if (t === null) {
    return unrecorded === 0
      ? []
      : [
          '',
          `REQUESTS none recorded for ${countOf(unrecorded, 'model run')} — their harness keeps ` +
            'no per-request record, or they ran before it was kept',
        ];
  }
  const failed = t.failed > 0 ? ` · ${String(t.failed)} failed` : '';
  const retries =
    t.retries > 0 ? ` · ${countOf(t.retries, 'transport retry', 'transport retries')}` : '';
  const lines = [
    '',
    `REQUESTS ${String(t.requests)} in ${countOf(t.sessions, 'session')} · ${String(t.toolCalls)} tool calls · ` +
      `model time ${fmtDuration(t.modelMs)} · first-token wait ${fmtDuration(t.firstTokenMs)} ` +
      `(${pct(t.firstTokenMs, t.modelMs)}) · generation ${fmtDuration(t.generationMs)} ` +
      `(${pct(t.generationMs, t.modelMs)})`,
    `  per request: first token p50 ${fmtWait(t.firstTokenP50Ms)}, max ${fmtWait(t.firstTokenMaxMs)}` +
      failed +
      retries,
    `  input ${fmtTokens(t.cachedTokens + t.prefilledTokens)}: cache read ${fmtTokens(t.cachedTokens)} ` +
      `(${cacheShare(t)}) · prefilled ${fmtTokens(t.prefilledTokens)} · output ${fmtTokens(t.outputTokens)}`,
    ...afterFirstSubmitLines(report, t),
    ...evictionSummaryLines(t),
  ];
  if (unrecorded > 0) {
    lines.push(
      `  (${countOf(unrecorded, 'model run')} recorded no requests — their harness keeps no ` +
        'per-request record, or they ran before it was kept)',
    );
  }
  const listed = report.rows.filter((r) => r.requests !== null && !r.seeded);
  const width = labelWidth(
    listed.map((r) => activityLabel(r)),
    30,
  );
  lines.push('  per activity:', ...report.rows.flatMap((r) => activityRequestLines(r, width)));
  return lines;
}

// Follow-ups per completion check, most frequent first — the distribution
// `MAX_FOLLOW_UPS` is to be revisited with (headless-completion-checks Phase
// 9). Seeded rows did not run here and are left out, like every total.
export function followUpLines(report: TimingReport): string[] {
  const byCheck = new Map<string, number>();
  for (const row of report.rows) {
    if (row.seeded) continue;
    for (const id of row.followUpChecks) byCheck.set(id, (byCheck.get(id) ?? 0) + 1);
  }
  if (byCheck.size === 0) return [];
  const counts = [...byCheck].toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const listed = counts.map(([id, n]) => [id, String(n)].join(' ')).join(' · ');
  return ['', `FOLLOW-UPS by check: ${listed}`];
}

// Activities the contract gate made rewrite their deliverable. Silent everywhere
// else — the retries succeed, so the activity records `success` and no gate fails
// — which is exactly why it gets its own line here and not just a column
// (contract-submit-retry-loops Phase 1).
function resubmitLines(report: TimingReport): string[] {
  if (report.resubmitted.length === 0) return [];
  const wasted = report.resubmitted.reduce((n, r) => n + r.submits - 1, 0);
  const width = labelWidth(
    report.resubmitted.map((r) => timingLabel(r)),
    24,
  );
  return [
    '',
    `RESUBMITS ${String(wasted)} rejected submissions across ${String(report.resubmitted.length)} activities ` +
      `— each one a full model round-trip:`,
    ...report.resubmitted.flatMap((r) => [
      `  ${timingLabel(r).padEnd(width)}${String(r.submits).padStart(3)} submits` +
        (r.rejected > 0 ? `, ${String(r.rejected)} rejected` : ''),
      `      last rejection: ${describeRejection(r.rejection)}`,
    ]),
  ];
}

// WHY the last submit was refused, in one line: the layer, the field paths and
// zod codes, and the sentence the model was shown
// (agent-submit-reliability-and-diagnosis 1c).
//
// The `4!` in the `sub` column says THAT round-trips were wasted and never why.
// On 2026-09-21 it was on screen twice and read straight past, and the hour
// that followed went on rediscovering a reason the database already held. A
// count is not a cause, so the count never appears here without one — an
// activity with nothing recorded says so rather than printing nothing.
export function describeRejection(rejection: LastRejection | null): string {
  if (rejection === null) return 'not recorded';
  const parts: string[] = [];
  if (rejection.kind !== null) parts.push(rejection.kind);
  if (rejection.issues.length > 0) {
    parts.push(
      rejection.issues.map((i) => `${i.path === '' ? '(root)' : i.path} ${i.code}`).join(', '),
    );
  }
  if (rejection.message !== null) parts.push(rejection.message);
  else if (rejection.redacted) {
    parts.push('text redacted at capture — rerun with CAPTURE_AGENT_CONTENT=1');
  }
  return parts.length === 0 ? 'not recorded' : parts.join(' · ');
}

// WHY the gate rejected, from the persisted drafts (contract-submit-retry-loops
// Phase 1) rather than from a log grep. Reported as a share of REJECTIONS,
// because that is the unit a repair would actually save — see
// `RejectionSummary`.
function rejectionLines(report: TimingReport): string[] {
  const r = report.rejections;
  if (r.total === 0) {
    // Silence would read as "clean" on a CR that predates the instrumentation.
    // Nor is it the absence of the instrumentation: the refusals were recorded
    // during the run and wiped when the record closed (pipeline-efficiency #6).
    return r.unmeasuredActivities === 0
      ? []
      : [
          '',
          `REJECTIONS not recorded — ${countOf(r.unmeasuredActivities, 'activity', 'activities')} closed before ` +
            'refusals were kept (wiped at close)',
        ];
  }
  const share = (n: number): string => `${String(Math.round((n / r.total) * 100))}%`;
  const lines = [
    '',
    `REJECTIONS ${String(r.total)} · schema ${String(r.schema)} ` +
      `(wholly cosmetic ${String(r.whollyCosmetic)} = ${share(r.whollyCosmetic)}, ` +
      `mixed with a real shape error ${String(r.mixed)}) · coherence gate ${String(r.gate)}`,
  ];
  if (r.unmeasuredActivities > 0) {
    lines.push(
      `  (${countOf(r.unmeasuredActivities, 'activity', 'activities')} kept nothing — closed before refusals ` +
        'were kept (wiped at close))',
    );
  }
  for (const { path, count } of r.cappedPaths.slice(0, 10)) {
    lines.push(`  ${path.padEnd(44)}${String(count).padStart(3)} × over its cap`);
  }
  return lines;
}

// The prompt-size breakdown, when the CR has one. Bytes rather than tokens on
// purpose — see `PromptBytes`. `sum(sections)` is under `user message` by the
// separators between blocks, which is a rounding error at these sizes.
//
// "across N runs" counts every run that recorded its prompt bytes. It used to
// print the biggest section's run count with a `+`, and a section only some
// runs carry (prior_output: 9 of CR-3's 16) undercounts that.
export function prefillLines(report: TimingReport): string[] {
  if (report.prefill.length === 0) return [];
  const total =
    report.prefillUserMessageBytes +
    report.prefillSystemPromptBytes +
    report.prefillOutputSchemaBytes;
  const share = (n: number): string =>
    total === 0 ? '' : ` (${String(Math.round((n / total) * 100))}%)`;
  const schema =
    report.prefillOutputSchemaBytes === 0
      ? ''
      : ` · output schema ${fmtBytes(report.prefillOutputSchemaBytes)}`;
  return [
    '',
    `PREFILL ${fmtBytes(total)} across ${countOf(report.prefillRuns, 'run')} · ` +
      `user message ${fmtBytes(report.prefillUserMessageBytes)} · ` +
      `system prompt ${fmtBytes(report.prefillSystemPromptBytes)}${schema}`,
    ...report.prefill.map(
      (p) =>
        `  ${p.name.padEnd(18)}${fmtBytes(p.bytes).padStart(9)}${share(p.bytes).padStart(7)}` +
        `   ${String(p.runs)} run${p.runs === 1 ? '' : 's'}`,
    ),
  ];
}
