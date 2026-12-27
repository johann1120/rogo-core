// Domain contracts for the agent system. `IAgent` is NOT a port — it's the
// contract a concrete agent implements; instances are produced by `IAgentFactory`
// per execution. See _plans/mvp-phase-4-design.md for the full design.

import type {
  SavedCompletionView,
  SessionEventBody,
  SubscriptionLink,
  UpstreamRef,
} from '@rogo/api-schemas';
import type { ActivityOutput } from '../../../change-requests/core/domain/activity-output.js';
import type { PanelRunContext } from '../../../change-requests/core/domain/activity-panel.js';
import type { CompletionExecutionFacts } from '../../../change-requests/core/domain/completion-input.js';
import type { CrAreas } from '../../../change-requests/core/domain/cr-areas.js';
import type { DefinitionSnapshot } from '../../../change-requests/core/domain/definition-snapshot.js';
import type {
  CorrectionDelivery,
  DesignCorrectionExecution,
} from '../../../change-requests/core/domain/design-correction.js';
import type { UpstreamReads } from '../../../change-requests/core/domain/prior-output.js';
import type { RequiredVerificationFact } from '../../../change-requests/core/domain/required-verification-facts.js';
import type { FailedEntry } from '../../../change-requests/core/review-protocol/failed-list.js';
import type { AreaMapBrief } from '../../../governance/core/code-map-driven-governance/brief.js';
import type { DocumentProfile } from '../../../governance/core/document-driven-governance/profile.js';
import type { LookOnlyCopyAccess } from '../../../models/core/domain/subscriptions/look-only-copy.js';
import type { SubscriptionRunRecord } from '../../../models/core/domain/subscriptions/run-record.js';
import type {
  BudgetContinuationContext,
  BudgetContinuationRef,
  BudgetContinuationSnapshot,
  BudgetContinuationStop,
} from '../ports/BudgetContinuations.port.js';
import type { Effort, HarnessId, Mode, ProfileAuthMode } from './execution-profile.js';
import type { RoundSessions, SessionSeat } from './session-seat.js';
import type { TicketSlot } from './ticket-slot.js';

// `waiting`: the step was announced and its deliverable is owed by someone
// else (a human, a session, CI) — the record stays open until the reconciler
// finds the files in git (_plans/git-derived-doneness.md).
export type AgentStatus = 'success' | 'failed' | 'blocked' | 'waiting';

export interface IAgent {
  execute(context: AgentContext): Promise<AgentResult>;
}

export interface AgentContext extends Omit<CompletionExecutionFacts, 'completionGeneration'> {
  generation?: number;
  // Exact saved producer/current-record facts; they retain their own named transition.
  savedCompletion?: readonly { label: string; recordId?: string; view: SavedCompletionView }[];
  upstreamRead?: UpstreamReads;
  // Verified recorded gate identities; null means unavailable. Absent only on standalone runs.
  definition?: DefinitionSnapshot | null;
  correlationId: string;
  activityType: string;
  // Required — FK target for AgentSession (the executor creates the record
  // and stamps the id here before calling the agent).
  activityRecordId: string;
  // The Temporal attempt of the activity this run serves (1 on a first try), for the harness's
  // log lines (failure-logging-and-diagnosis 4.2/4.3). Absent on standalone runs.
  attempt?: number;
  // The exact original BaseAgent session row, for durable segment accounting repair.
  agentSessionId?: string;
  // Only a CR headless author receives its workflow-allocated physical owner/delegate.
  budgetContinuations?: BudgetContinuationContext;
  loadContinuationHandoff?: (
    sourceRecordId: string,
    ref: BudgetContinuationRef,
  ) => Promise<BudgetContinuationSnapshot>;
  captureContinuationBaseline?: (
    draft: Record<string, unknown>,
    segment: number,
  ) => Promise<{ restoreWorkspace(): Promise<void> }>;
  changeRequestId: string;
  changeRequestNumber: number;
  changeRequestTitle: string;
  changeRequestSlug: string;
  // The CR's recorded branch (`ChangeRequest.featureBranchName`) — every push
  // and every ticket's `branch` come from here, never from a recomputed name.
  changeRequestBranch: string;
  repositoryId: string;
  repositoryName: string;
  // Absolute path, derived from DATA_DIR via IGitService.resolveWorktreePath.
  worktreePath: string;
  // Absolute path; parent dir of requirements.md / design.md / plan.yaml.
  crDocsDir: string;
  // `<stepId>/cycle-<n>` — this run's step folder under `<crDocsDir>/steps/`
  // (core/deliverables/layout.ts). Every producer for this step writes there.
  stepKey: string;
  // Where this run's session sits in the change request (_plans/mvp-rework/01-session-resume.md,
  // Decision 2): its session key comes from it, so a later attempt of the same seat resumes the
  // session an interruption left. Filled by the executor for a run with a workflow step id;
  // absent outside a workflow step, and such a run never resumes.
  seat?: SessionSeat;
  // From the Activity row — lets agents branch on role/output_shape (data),
  // never on the activityType string (P7-D3).
  reviewAndDoProducer?: string;
  reviewAndDoWrites?: boolean;
  reviewExperiment?: string;
  reviewHandoff?: readonly string[];
  activityRole: string;
  activityOutputShape: string;
  // The registered StructuredContract id from the Activity row, or null for a
  // legacy prose activity. Agents branch on THIS data, never on the
  // activityType string (P7-D3).
  structuredContract: string | null;
  files: AgentContextFiles;
  // Persisted outputs of earlier activities, keyed by activityType — the only
  // cross-activity data channel (design-stage machinery §3). Populated solely
  // from declared `prior_output` directives; `{}` otherwise.
  priorOutputs: Record<string, Record<string, unknown>>;
  // Workflow-told facts seeded by the step (machinery §1.3) — told, never
  // sniffed. `{}` when the step seeded none.
  stepParameters: Record<string, unknown>;
  // Accepted decisions from `_rogo/decisions/` judged relevant to this CR
  // (req §24), populated only from a declared `decision_memory` directive.
  // Path plus a one-line summary: enough for the model to know a precedent
  // exists and go read it, without N speculative file reads.
  decisionMemory: DecisionMemoryHit[];
  // The repo's authored `_rogo` documents delivered to THIS activity
  // (doc-catalog Phase 3): the per-activity filtered view of the CR's
  // document profile, populated only from a declared `documents` directive.
  // `null` when the activity declared none.
  documents: DocumentProfile | null;
  // Accumulated gate-cycle reject comments, threaded from the producer's
  // revise turn (P7-D7). `[]` when not a revise turn. Kept alongside the
  // history section on purpose: these are the live marching orders for THIS
  // turn; `history` references the durable trail.
  reviewComments: string[];
  // Prebuilt history section (resolved per activity in the gatherer via
  // CrHistoryBuilder). Composers include it verbatim; '' when none.
  history: string;
  // Set when `history` is a gate history that already carries every round
  // before this cycle (_plans/gate-cycle-history.md): the Review Comments
  // section then shows only the lines of this round (`[cycle <n>]`) and
  // later. Absent/null = show every review comment. `reviewComments` itself
  // stays whole — a human ticket reads it.
  reviewCommentsFromCycle?: number | null;
  // The cycle brief (design-review-convergence 8.7): a fresh run's memory of the gate's earlier
  // rounds — list state, the doer's decisions and, for a reviewer, what changed since its last
  // verdict — given from round 2 on to the doer and every reviewer of a contract with the review
  // protocol. `carries` names the reviewer activity types whose verdicts it holds: their lines
  // leave the flat Review Comments section. `checkpoint`: a reviewer's checkpoint brief from round
  // 2 on (verified-review-cycle 5.5) — the per-part diff, the parts open for review and the
  // findings it answers in `closedRows` — a section of its own, outside the brief's bound. Absent
  // otherwise.
  cycleBrief?: { text: string; carries: string[]; checkpoint?: string };
  // A plan reviewer's (verified-review-cycle 7.1): the obligations the upstream gates settled —
  // not owed a row, not judged again — as its own prompt section. Absent: none settled.
  settledUpstream?: string;
  // A doer's (design-levels-adoption 8.1): the note_downs the reviewers of the level above passed
  // down to its level — defects below theirs, never sent back — as its own prompt section, one
  // "Passed down from <reviewer>" block per reviewer. Absent: none reached it.
  passedDown?: string;
  // What the person who redid this step asked for
  // (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a "The
  // instructions reach the step"): given to every activity of the redone
  // step's first cycle, and to nothing later. Absent otherwise.
  redoInstructions?: RedoInstructions;
  // What the review round before this revise turn failed on
  // (obligation-list-review-and-scoped-revision 2.2): every rejection as an entry — a reviewer's
  // disputed obligation with its reason and `toHold`, a failed verification, a person's comment.
  // Given to the producer's revise turn; absent otherwise.
  failedList?: FailedEntry[];
  designCorrection?: DesignCorrectionExecution;
  reviewedDeliveries?: CorrectionDelivery[];
  // The run's upstream and, for a reviewer, its producer, by the ids CR state accepted
  // (plan-review-on-the-shared-doer-reviewer-base 3.2): the engine reads each by id and the doer's
  // delivery records them. Absent: the run was told none.
  upstream?: UpstreamRef[];
  reviewed?: UpstreamRef;
  testSelection?: string;
  // A doer's revise (obligation-list-review-and-scoped-revision 3.1): its previous work — the
  // base record and digest its edits merge onto, its documents, the failed entry ids, the parts
  // in bounds and how to submit edits — prebuilt by the gatherer from the gate's deliveries, the
  // same base the engine holds the envelope to. Absent when the run is not a revise.
  reviseBrief?: string;
  // Present only inside the phase workflow (P7-D7); null at CR level.
  phase: PhaseContext | null;
  // The functional areas the intake assessment classified this CR against —
  // one `primary` plus any `touched` (code-map plan Phase 5). Read out of the
  // `request_intake` prior output, so it is populated only for an activity
  // that declared that requirement.
  //
  // `null` means UNCLASSIFIED, and it is deliberately not an empty array and
  // deliberately not a fallback to `metadata.requestedAreas` (the requester's
  // guess). A consumer that finds `null` records "no scope verdict, intake
  // never ran" — it does not invent a scope from a hint (R5.7).
  areas: CrAreas | null;
  // The repository's code map as a brief — every declared area, the folder it
  // governs, its purpose and floors (architect-grooms-the-code-map Phase 1).
  // Present only for an activity that declared `area_map`; the solution
  // architect places each component in one of these or proposes an addition.
  // Like `files.readScope`, absent means "not asked for", never "no map" —
  // an asked-for map with no areas is a brief with an empty list.
  areaMap?: AreaMapBrief;
  // The change request's functional area list, rendered (15-functional-domain-gates). Present
  // only for an activity that declared `functional_area_list` on a CR that has one.
  functionalAreaList?: string;
  // The repository's required verification scripts as facts — each command and the names it
  // goes by (developer-loop-speed-and-judge-convergence 5.2): what `local_verification` runs
  // outside the developer, so a plan step never asks the developer to. Absent when the
  // repository requires none.
  requiredVerification?: readonly RequiredVerificationFact[];
  // Aborted when the Temporal activity running this agent is cancelled
  // (architecture-review Phase 5). Absent for non-activity callers. An agent
  // that spawns a subprocess MUST honour it — kill the child and reject with
  // `ActivityCancelledError` — so a cancelled CR does not keep a model
  // running, and never returns a partial result as success.
  signal?: AbortSignal;
  // Epoch ms when the Temporal attempt running this agent times out
  // (headless-completion-checks 7b). A headless run is told to submit a margin
  // before it. Absent = unknown.
  deadlineAt?: number;
  // The headless run caps the change request froze at its start
  // (_plans/settings-registry/step-execution-limits.md 3.1), read by the
  // executor where it builds this context and handed on to the harness — a
  // harness never reads settings itself. Absent for a caller without a change
  // request: the run then uses the code defaults.
  caps?: HeadlessRunCaps;
  // The model families this run must not review on (subscription-fallback
  // D9): the producer's, when an L3 check passed only because the agent has
  // links of another family. Absent: none excluded.
  excludeFamilies?: readonly string[];
  // The model family the agent runs on (`Agent.family`, the main link's) —
  // what the obligation judge must differ from (in-session-doer-validation
  // 5.3). A run that fails over to another link may run another family;
  // `model-agent.ts` follows it from here. Absent or null: unknown, and no
  // judge can be shown independent of it.
  modelFamily?: string | null;
  // Puts the worktree back as the attempt found it (D6, Q10) — set by the
  // executor for a run that writes the worktree on an agent with a
  // subscription chain. Throws when the branch head moved (park, not restore).
  restoreWorkspace?: () => Promise<void>;
  // A copy of the worktree for a look-only run on a link that cannot hold one
  // (codex-look-only-steps.md) — set by the executor for a look-only run whose
  // agent has a `checked` link.
  lookOnlyCopy?: LookOnlyCopyAccess;
  // The panel this run belongs to (_plans/review-panels.md 3.4): a member's
  // key, or — for the consolidator — every member's delivery, which its
  // prompt shows and its disposition is judged against. Set by the executor
  // for a panel run; absent for a single agent's run, which then runs
  // exactly as it always has.
  panel?: PanelRunContext;
  // The run's thread (_plans/mvp-rework/04-join-any-session.md, "Watching a headless run"): every
  // event the headless run emits, logged under its session key. Set by the executor for a headless
  // run with a seat; absent otherwise.
  onEvent?: (body: SessionEventBody) => void;
  // A person stepping into the run (04, "Stopping a running run"): the executor's watch on the
  // run's slot. Absent for a panel member, and wherever nobody can step in.
  intervention?: StepInIntervention;
  // The run carries on a session a person stepped into, or a model's question answered (04's
  // shared core, `continueRun`): resumed with `message` as its first prompt, under the anchor's
  // seat (`seat` is set to it). When 01's match refuses the resume, the run starts fresh with
  // `freshSection` added to its prompt. `onResumeDecided` is told which it was.
  continuation?: RunContinuation;
  rounds?: RoundSessions;
  // What the person answered anywhere in the change request (B-23), rendered: every answered ask of
  // every step and run, set by the executor for a change request's run; absent when nothing was
  // answered. Its own `person_answers` section of the user message.
  personAnswers?: string;
  // The run may ask the person (_plans/mvp-rework/05-asking-the-person.md): set by the executor
  // from the frozen `workflow.askPerson.*` settings when the type is listed, never on a panel
  // member's seat nor a feature's run. Absent: no `ask_person`.
  askPerson?: AskPersonRun;
  // The record whose draft the run picks up while its own has none: the run that asked, for the
  // re-run carrying the person's answers (05).
  hydrateFrom?: string;
  agentConfig: AgentConfig;
}

// What a run that may ask the person is told (05): the frozen cap, the step key's asks so far,
// what the person already answered in this step (any cycle) and the judge's deadline.
export interface AskPersonRun {
  readonly maxPerStep: number;
  readonly askedSoFar: number;
  readonly priorItems: readonly string[];
  readonly judgeDeadlineMs: number;
  readonly judgeMaxAttempts?: number;
  readonly judgeMaxFallbacks?: number;
  readonly judgeSlotWaitMs?: number;
}

export interface RunContinuation {
  readonly message: string;
  readonly freshSection: string;
  readonly onResumeDecided?: (resumed: boolean) => void;
}

// What the executor's watch on a run's slot hands the agent (04): the runner's intervention
// (`RunIntervention`, the same shape) plus who stepped in, once someone did.
export interface StepInIntervention {
  shouldStop(): boolean;
  onStepIn(listener: () => void): void;
  takeNote(): string | null;
  onNote(listener: () => void): void;
  stepIn(): { readonly stepInId: string; readonly by: string } | null;
}

// The caps one headless run is held to (step-execution-limits 3.1–3.4), each
// the frozen value of its `harnesses.*` setting. The soft-deadline margin and
// the follow-up bound reach every headless harness (headless Claude since
// design-review-convergence 8.8); the refused-submit ceiling and the upstream
// retries only the ACP harnesses read.
export interface HeadlessRunCaps {
  // How long before `deadlineAt` a run still working is told to submit what it
  // has. 0 = never told.
  readonly softDeadlineMarginMs: number;
  // How many CONSECUTIVE refused submits end the run.
  readonly maxRejectedSubmits: number;
  // How many times a run that ended its turn unfinished is told what is
  // missing, on the same session, before the step fails.
  readonly maxFollowUps: number;
  // How many times in a row a prompt whose model call failed upstream is
  // re-sent on its session.
  readonly maxUpstreamRetries: number;
  // Added bounds are optional for callers carrying an older run shape. The shared settings
  // helper resolves every field before execution.
  readonly softTurnCapShare?: number;
  readonly maxContinuations?: number;
  readonly completionIoTimeoutMs?: number;
  readonly documentScriptsTimeoutMs?: number;
  readonly repoChecksTimeoutMs?: number;
  // The reading claim verifier's budget per claim in one run — tool calls (or model turns) and
  // wall clock — and its runs per batch (verified-review-cycle 3.2).
  readonly claimVerifierTurnsPerClaim?: number;
  readonly claimVerifierMsPerClaim?: number;
  readonly claimVerifierAttempts?: number;
  // The runaway stop, in each unit a harness may count (`HarnessCapabilities.turnCapUnit`):
  // model turns (headless Claude) and tool calls (the ACP harnesses). `effectiveMaxTurns` picks
  // the one the run's harness reads; a profile with a fixed cap ignores both.
  readonly maxTurns?: number;
  readonly maxToolCalls?: number;
  // The repository checks' limits (_plans/early-lint-and-lint-limits.md 1.1): the lint command's,
  // every other command's where the repository names none, a required script's default, and how
  // much of the attempt must be left for the checks to start. Resolved into one value per run by
  // `verification-policy.ts` (`verificationLimitsOf`).
  readonly verificationLintTimeoutMs?: number;
  readonly verificationCommandTimeoutMs?: number;
  readonly requiredVerificationTimeoutMs?: number;
  readonly verificationReserveMs?: number;
}

// A redo request's instructions: its number, who asked (a person's subject or
// a system's name) and what they wrote.
export interface RedoInstructions {
  number: number;
  from: string;
  text: string;
}

// One retrieved precedent. Deliberately a summary, not the decision body:
// the point is relevance, and the file is one Read away.
export interface DecisionMemoryHit {
  id: string;
  path: string;
  summary: string;
}

export interface AgentContextFiles {
  requirements: string | null;
  design: string | null;
  plan: string | null;
  phasePlan: string | null;
  // Repo-root-relative paths of the request-intake output docs
  // (`…/assessment/*.md`), present when the activity declared the
  // `assessment_docs` context requirement and the docs exist. Paths only —
  // agents read contents from the worktree.
  assessmentDocs?: string[];
  // Same contract for the design-stage output set (`…/design/*.md`), from the
  // `design_docs` requirement.
  designDocs?: string[];
  // READ SCOPE (code-map plan Phase 6): the repo-root-relative paths this CR's
  // areas cover, narrowed by the activity's declared `read_scope` prefix(es).
  // Present only when the activity declared `read_scope`.
  //
  // ADVISORY, always. The agent may read outside it and nothing stops it —
  // naming the file set is what makes the work tractable, not fencing it
  // (R5.2). Paths only, like every other file list here.
  readScope?: string[];
}

export interface PhaseContext {
  phaseId: string;
  phaseNumber: number;
  totalPhases: number;
  description: string;
  // Relative paths this phase owns (from the `source_files_in_phase`
  // directive). Paths only — the agent reads contents on demand.
  files: string[];
  // This phase's steps, as `plan.yaml` declares them — the checklist the
  // developer follows and reports against (`plan-phases-and-steps.md` Design
  // §3). Rendered into the user message's Phase Information block, never into
  // the system prompt: the steps are a fact about THIS phase, not about the
  // activity. Empty for a phase with no planned steps, and for every
  // non-developer activity, which never reads them.
  steps: PhaseStepContext[];
  // The new and amended functional areas this phase creates in the code map, as `plan.yaml`
  // names them (_plans/mvp-rework/15-functional-domain-gates.md). Absent where nothing read it.
  createsFunctionalAreas?: string[];
}

export interface PhaseStepContext {
  id: string;
  title: string;
  does: string[];
  files: string[];
  doneMeans: string[];
  after: string[];
  // The spec files this step writes that only verification runs (5.3). Absent: none.
  verifiedBy?: { specs: string[] } | undefined;
  // The requirement ids its specs show, where no detailed design ran (design-levels-adoption 9.3).
  verifies?: string[] | undefined;
  status: string;
}

// What a `waiting` result is waiting ON (Phase 10): the inbox ticket and the
// slot the workflow's verdict wait keys on. Required exactly when
// `status === 'waiting'` — the executor refuses a waiting result without it.
export interface WaitingOn {
  ticketId: string;
  slot: TicketSlot;
  // The run asked the person (_plans/mvp-rework/05-asking-the-person.md): the workflow waits for
  // the answer to this ask on the slot's step key — not a verdict — and runs the step again with it.
  ask?: { askId: string };
}

export interface AgentResult {
  parkOutcome?: import('../../../change-requests/core/domain/step-park-outcome.js').StepParkOutcome;
  status: AgentStatus;
  waiting?: WaitingOn;
  // Typed discriminated union (see activity-output.ts). Persisted as JSON;
  // workflow-side code reads the serialized form as an opaque Record.
  outputData: ActivityOutput | null;
  // Always [] in Phase 4. Shape ships now so the Phase 5 executor extension
  // can write artifacts without a port change.
  artifacts: AgentArtifact[];
  errorMessage?: string;
  session?: AgentSessionInfo;
  // A person stepped in and the run stopped (04): only on a `blocked` result. The record closes
  // `stepped_in`, nothing is delivered, and the workflow parks the step `stepped_in`.
  steppedIn?: { stepInId: string; by: string };
  budgetContinuationStop?: BudgetContinuationStop;
}

export interface AgentArtifact {
  relativePath: string;
  content: string;
  artifactType: string;
}

// One step of what the agent did during a run — an assistant message or a
// tool invocation. Captured by the runner, persisted to agent_sessions, and
// shown in the CR view's Transcript tab.
export interface TranscriptEntry {
  turn: number;
  type: 'assistant' | 'tool_use';
  // Present for assistant turns: the message text.
  text?: string;
  // Present for tool_use turns: the tool name.
  toolName?: string;
}

// One tool invocation captured inside an assistant turn (G1/G5). `input` is
// the raw tool argument object; it is redacted / content-gated (G7) before it
// ever reaches the agent_turns table or the on-disk NDJSON trail.
export interface CapturedToolCall {
  toolUseId: string;
  name: string;
  input: Record<string, unknown>;
  // Filled when the matching tool_result arrives later in the stream.
  resultSummary?: string;
  isError?: boolean;
  // The shell call this is, in one shape for every harness (model-step-tools 12.1): stamped by
  // a harness adapter that reports its shell in its own shape (ACP: the launch profile's
  // `shellCall`). Absent on a call that ran no shell, and on Claude Code's `Bash`, whose input is
  // the command (`shellObservationOf`). Read by the turn audit only: redaction rebuilds the call
  // without it, so it is never persisted.
  shell?: ShellObservation;
  // The script this call is, or ran inside: a tool that evaluates text the model wrote (Codex's
  // `exec`), as its launch profile reads it (`scriptCall`), or as the harness's own record holds
  // it. Absent on every other call. Read by the turn audit only, like `shell`: never persisted.
  script?: string;
  // The run's permission policy denied this call: it ran nothing. Stamped by the harness adapter
  // that answered the ask; read by the turn audit only, like `shell`: never persisted.
  denied?: true;
}

// One shell call as its harness reported it (`core/domain/shell-calls.ts`). `command` is the line
// it ran — null when the harness reported only what the call read (Codex reports `cat x` as "Read
// file 'x'"); `paths` are the paths it named as read, searched or listed, as the harness wrote them.
export interface ShellObservation {
  readonly command: string | null;
  readonly paths: readonly string[];
}

// One captured assistant turn of a headless agent run (G1) — the data the
// batch runner used to throw away the instant it streamed. Persisted per-row to
// agent_turns, on its attempt (one-cr-store 9.4).
export interface CapturedTurn {
  // 1-based assistant-turn ordinal within the run.
  index: number;
  // A turn of a look-only run (`RunParams.lookOnly`): one launched to read and never to run
  // anything. Read by the turn audit only, which flags an execution on it: never persisted.
  lookOnly?: true;
  // Assistant message text. Content-gated by G7 (CAPTURE_AGENT_CONTENT): when
  // capture is metadata-only this is omitted and only `textBytes` is kept.
  text?: string;
  textBytes: number;
  toolCalls: CapturedToolCall[];
  // Per-turn token usage when the SDK reports it on the assistant message.
  usage?: TokenUsage;
  startedAt: string;
  endedAt: string;
}

// One request the harness sent the model — one step of its loop, where a
// CapturedTurn is one PROMPT and holds as many requests as the model took to
// end its turn. Read from the harness's own session record after the run
// (`LaunchProfile.recordedSession`), because nothing on the wire says where a
// request starts, when its first token came, or how much of it was a cache
// read (pipeline-efficiency #6). Persisted to `model_requests`.
export interface ModelRequest {
  // 1-based within the session, in the order they were sent.
  index: number;
  // 1-based prompt the request answered: 1 is the run's prompt, 2 on its
  // follow-ups.
  prompt: number;
  provider: string | null;
  model: string | null;
  // The model that ANSWERED, when the route names one and it differs from
  // `model` — a gateway preset names a fallback chain, so `model` alone names
  // the wrong producer (`AgentSessionInfo.answeredModel`, per request).
  answeredModel: string | null;
  // The model entry this request was sent for, when the harness knows it — a
  // run that failed over sent requests for more than one (D7). Absent: the
  // run's own entry.
  modelEntryId?: string | null;
  // The preset version designated when the run started on that entry (D8).
  // Absent or null: none, or not read.
  presetVersion?: string | null;
  // The provider's own id for the response (`chatcmpl-…`, OpenRouter's
  // `gen-…`), which is what prices it after the fact.
  responseId: string | null;
  stopReason: string | null;
  // What the model had to prefill: the input the cache did NOT serve. Unlike
  // `TokenUsage.inputTokens`, the cached share is not inside it.
  uncachedInputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  // Tool names as the harness called them, in order.
  toolCalls: string[];
  // Transport retries the harness made inside this request.
  retries: number;
  // When the request was sent. Null when the harness recorded no real start
  // (never an epoch or a guess): `index` is then the order, and the request
  // adds no model time, wait or overlap to a timing read.
  startedAt: string | null;
  // The first streamed chunk of any kind. Null when none came.
  firstTokenAt: string | null;
  // Null when the request never finished (the run died or was cancelled in it).
  endedAt: string | null;
  // Set when the request ended without a response.
  error: string | null;
  // What the request cost in USD, set after the run by the route's pricer
  // (`IModelRequestPricer`, pipeline-efficiency #15) — the harness never
  // prices. The same three facts as `agent_sessions.api_cost_usd`: a number
  // is the cost, `0` is free (an unauthenticated route), and `null` or
  // absent is NOT PRICED — billed, amount unknown.
  costUsd?: number | null;
  // Where a number in `costUsd` came from: `charged` = the provider's own
  // record of the charge, `estimated` = the tokens at the route's published
  // rates. Null when `costUsd` is not a number, or is a free route's 0.
  costSource?: RequestCostSource | null;
}

export type RequestCostSource = 'charged' | 'estimated';

export interface AgentSessionInfo {
  segmentAccounting?: true;
  sessionId?: string;
  attempt?: number;
  model?: string | null;
  tokenUsage?: TokenUsage;
  // `null` = not priced (the run was billed, the provider did not say how
  // much). Distinct from `0` = free. See `RunResult.totalCostUsd`.
  estimatedCost?: number | null;
  // The model that ANSWERED, when it differs from `model` — a gateway preset
  // names a fallback chain, and the record must name the real producer.
  answeredModel?: string;
  // The route the tokens came through, when the harness reports one
  // (`RunResult.provider`).
  provider?: string;
  // The model entry that answered last, when the run failed over to one of
  // its fallbacks (`RunResult.modelEntryId`, D7).
  modelEntryId?: string | null;
  // The preset version the run started under (`RunResult.presetVersion`, D8).
  presetVersion?: string | null;
  transcript?: TranscriptEntry[];
  // G1 — full per-turn capture (assistant text + tool calls + per-turn usage).
  turns?: CapturedTurn[];
  // One per model request, when the harness keeps a record that has them
  // (`RunResult.requests`).
  requests?: ModelRequest[];
  // Where the harness kept this run's own session record
  // (`RunResult.sessionPath`). Denormalised onto `activity_records` so a
  // failing step names the file that explains it.
  sessionPath?: string;
  // The harness's own session id (`RunResult.sessionId`) and its transcript
  // files (`RunResult.transcriptFiles`), carried to the session row
  // (_plans/cr-retro/run-analysis-service.md, 2.2). `sessionId` above is the
  // agent_sessions row's id once BaseAgent has filed it.
  providerSessionId?: string;
  transcriptFiles?: string[];
  // G2 join keys — fingerprint the prompt + config + prompt-file version that
  // produced this run, so a run is attributable to an exact instruction set.
  promptHash?: string;
  configHash?: string;
  templateSha?: string;
  resolvedPromptText?: string;
  // Sizes only, never content — so unlike `resolvedPromptText` this is not
  // G7-gated and is always recorded.
  promptBytes?: PromptBytes;
  // Completion follow-ups the headless run was sent on its session
  // (`RunResult.followUps`). Absent = none.
  followUps?: number;
  // The check each follow-up came from, in order (`RunResult.followUpChecks`).
  followUpChecks?: string[];
  // Prompts re-sent because the model call failed upstream
  // (`RunResult.upstreamRetries`). Absent = none.
  upstreamRetries?: number;
  // How the harness run ended and how many turns it took (`RunResult.stopReason`,
  // `RunResult.numTurns`), filed on the session row (_plans/cr-diagnosis-finds-the-cause.md
  // 2.1). Absent: no harness run reported one, and the row keeps NULL.
  stopReason?: string;
  numTurns?: number;
  // The harness that ran the session — a chained run's link's, which can
  // differ from the agent's (subscription-fallback D9). Absent: the agent's.
  harness?: HarnessId;
  // Which link a chained run ran on and what it passed over (D11).
  subscription?: SubscriptionRunRecord;
}

/**
 * How big the prompt was, in bytes, broken down by the `contextRequirement`
 * that contributed each block — plus the system prompt and the output schema
 * appended to it, which no requirement owns.
 *
 * Bytes, not tokens, and deliberately so: this is measured on the exact strings
 * we send, before any tokenizer, so it is attributable and reproducible. The
 * token counts on the turns say what the model was charged; this says which of
 * OUR decisions put it there (cr-test-pipeline-latency Phase 2).
 */
export interface PromptBytes {
  // The whole initial user message, separators included.
  userMessage: number;
  // The resolved prompt template appended as the system prompt.
  systemPrompt: number;
  // The structured contract's `## Output schema` block, appended to the
  // system prompt after the template, separator included: the system prompt
  // the harness received is `systemPrompt + outputSchema`. Counted apart
  // because the schema is generated from the submit gate's zod schema, not
  // written in a template (77.5 KB for the architect). Absent when none was
  // sent — the prose path, a draft already submitted, and every run recorded
  // before it was counted.
  outputSchema?: number;
  // Per named section of the user message. Sections absent from this run are
  // absent here — a zero would claim we sent an empty block.
  sections: Record<string, number>;
}

export interface TokenUsage {
  // Every token the model read — uncached input plus whatever a prompt cache
  // served. Both harnesses report it this way; see the claude-code
  // `foldUsage` for why that took saying out loud.
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  // The share of `inputTokens` that was a cache hit or write, when the harness
  // distinguishes them. Already inside `inputTokens` — never add it on.
  cachedInputTokens?: number;
}

// The resolved way ONE agent runs — the agent row's own fields, verbatim
// (admin-ui-execution-and-defaults Phase 10: an agent no longer names a
// separate execution profile by id, it just IS one).
export interface AgentConfig {
  id: string;
  name: string;
  type: string;
  // What running this MEANS and WHO runs it — the two facts `type` used to
  // conflate. `mode` is null exactly when `harness` is 'none' (no model runs).
  mode: Mode | null;
  harness: HarnessId;
  model: string | null;
  // The model entry the agent runs (`Agent.modelEntryId`, llm-provider-design
  // D4) — null for Claude, for an agent that runs no model, and for a model
  // no entry describes. Carried so the run's records name the entry they ran
  // (D15); nothing resolves a route from it.
  modelEntryId: string | null;
  // The entries the run fails over to, in order (D7, `Agent.fallbackEntryIds`).
  fallbackEntryIds: readonly string[];
  // The subscription links the run moves along, in order (subscription-
  // fallback D4, `Agent.subscriptionFallbacks`). Empty: the main alone.
  // Absent: none.
  subscriptionFallbacks?: readonly SubscriptionLink[];
  // How much reasoning goes into the run. null = send none, use the harness
  // default.
  effort: Effort | null;
  fast?: boolean;
  maxTurns: number | null;
  // Hard USD cap for one interactive session; null = uncapped (§9).
  maxBudgetUsd: number | null;
  taskBudgetTokens: number | null;
  permissionMode: string | null;
  // Credential the agent authenticates with when it runs Claude. null for
  // non-LLM agents (Null/system/human) and for `user_session` (the developer's
  // own credential runs it). Enforced non-null at run time for Claude agents —
  // no fallback.
  authMode: ProfileAuthMode | null;
  // The window the serving endpoint runs, in tokens. Null when the harness
  // sizes its own context (Claude Code) or no model runs.
  contextWindow: number | null;
  parameters: Record<string, unknown>;
}

// What actually ran an activity, written onto its record's `inputData.execution`
// (admin-ui-execution-and-defaults Phase 6) — the assignment that resolved it
// may change before anyone looks, so the CR Execution tab reads this instead.
export interface RecordedExecution {
  agentId: string;
  mode: Mode | null;
  harness: HarnessId;
  model: string | null;
  effort: Effort | null;
  fast?: boolean;
  // The model lineage that ran (subscription-fallback D9). An L3 check of a
  // later step compares the agent row's family, not this one
  // (four-subscription-pairs.md); this says whether a fallback crossed vendors.
  // Absent on a record written before it.
  family?: string | null;
  // The subscription link that ran: 0 the main, 1… a fallback. Absent on a
  // record written before chains.
  link?: number;
}
