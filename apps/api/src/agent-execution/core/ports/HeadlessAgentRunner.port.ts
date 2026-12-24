import type { ClaudeApiKeyUse } from '../../../platform/core/domain/settings/harnesses.js';
import type { Effort } from '../domain/execution-profile.js';

// Abstraction over the Claude Agent SDK's `query()`. The headless agent
// depends on THIS, never on `@anthropic-ai/claude-agent-sdk` (DIP, P7-D2) —
// so the default test suite swaps in FakeClaudeCodeRunner with no SDK package
// and no credentials present.

import { errorMessage } from '@rogo/api-schemas/primitives';
import type { ErrorClass } from '../../../models/core/domain/providers/errors.js';
import type { SkippedLink } from '../../../models/core/domain/subscriptions/errors.js';
import type { LookOnlyCopyAccess } from '../../../models/core/domain/subscriptions/look-only-copy.js';
import type { SubscriptionRunRecord } from '../../../models/core/domain/subscriptions/run-record.js';
import type {
  LeaseKind,
  UsageSnapshot,
} from '../../../models/core/domain/subscriptions/subscription.js';
import type {
  CapturedTurn,
  ModelRequest,
  RunContinuation,
  TokenUsage,
  TranscriptEntry,
} from '../domain/agent.js';
import type { HarnessId } from '../domain/execution-profile.js';
import type { SessionBaseline } from '../domain/session-anchor.js';
import type { TranscriptRead } from '../domain/session-transcript.js';
import type { SessionLeash } from './SessionLease.port.js';
import type { SessionEventBody, SessionToolServer } from './session-tools.js';

// The headless runner hosts the SAME in-process tools and PreToolUse gates as
// the interactive session (design-stage machinery §2). Those shapes live in
// the shared leaf module — this port must NOT import AgentSessionRunner.port
// (ISP: two deliberately separate contracts). Re-exported for call-site
// convenience.
export type {
  OwnerAnswer,
  OwnerAnswerItem,
  SessionToolContext,
  SessionToolDefinition,
  SessionToolServer,
} from './session-tools.js';

// A transcript file as the CR store copied it when the run ended (_plans/one-cr-store.md 7.3): its
// path relative to the path the harness reported (the file's own name for a file), and its bytes.
export interface CopiedTranscriptFile {
  readonly relative: string;
  readonly content: Uint8Array;
}

// The session `readTranscript` reads.
export interface TranscriptRun {
  sessionId: string;
  cwd: string;
  harness?: HarnessId;
  files?: readonly string[];
  // The session's files as the CR store copied them: given, the runner reads these and never its
  // own files (the first reported path's files first).
  copied?: readonly CopiedTranscriptFile[];
}

export interface IHeadlessAgentRunner {
  run(params: RunParams): Promise<RunResult>;
  // Every file and folder the harness keeps a session's transcript in — what the takeover of an
  // EXPIRED session lease snapshots before it resumes (_plans/mvp-rework/01-session-resume.md,
  // Decision 1, layer 3). `harness` names which of a chain's harnesses wrote it (the
  // subscription gate asks that one). Optional: a runner that keeps none on disk (the fakes) has
  // nothing to watch.
  transcriptFiles?(run: { sessionId: string; cwd: string; harness?: HarnessId }): Promise<string[]>;
  // The session's transcript as entries, read from the harness's own file while the run is still
  // going (_plans/cr-live-session-transcript-tool.md). Null when the file is not there;
  // `KEEPS_NO_TRANSCRIPT` from a runner that fronts several harnesses (the subscription gate, an
  // ACP runner) when the one asked keeps none. Optional: a runner without it keeps no transcript
  // Rogo reads. `files`: the transcript files a finished run recorded, given when its cwd is no
  // longer known — a harness that finds its transcript by its cwd reads them instead. `copied`:
  // the CR store's copy of them, read in their place once the run ended (one-cr-store 7.3).
  readTranscript?(run: TranscriptRun): Promise<TranscriptRead>;
}

export interface RunParams {
  // Initial user-turn content (embedded docs + task framing).
  prompt: string;
  // Working directory for the run — the CR worktree root, or a look-only
  // run's copy of it (`lookOnly`).
  cwd: string;
  // Set by the subscription gate on a look-only run of a `checked` harness
  // that it runs in a copy of the worktree (codex-look-only-steps.md): the
  // harness may give the run the access it reads with (Codex: full access and
  // its shell), because what it writes there is thrown away. Absent on every
  // other run — and a harness that sees a look-only contract without it keeps
  // the run as locked down as it can.
  lookOnly?: 'checked';
  // Activity prompt, appended to Claude Code's preset system prompt.
  systemPromptAppend?: string;
  model: string;
  // The window the SERVING endpoint runs, in tokens — from the agent row.
  // Absent leaves the harness route's own default in place. Only a harness
  // that has to be told (dsh) reads it; Claude Code sizes its own context.
  contextWindow?: number | null;
  maxTurns?: number;
  // The setting `maxTurns` came from (_plans/agent-run-caps-as-settings.md 2.5), for the
  // `harness.run.start` line; null for a profile's fixed cap. Absent where the caller names none.
  maxTurnsSetting?: string | null;
  // How much reasoning the model puts into the run (review-levels Phase 6).
  //
  // Raised at L3 and NOWHERE else, on purpose. Effort without a filter just
  // moves the operating point down the precision axis — more candidates, more
  // of them wrong — and L3 is the only level with a killer stage able to
  // absorb that. Absent = the SDK's own default.
  // The model entries the run fails over to, in order, when its own entry's
  // provider is unreachable, rate-limited, failing or too slow
  // (llm-provider-design D7). A harness that is not pointed at a provider
  // ignores it.
  fallbackEntryIds?: readonly string[];
  effort?: Effort;
  // Hard USD ceiling for the run, from the agent's `maxBudgetUsd` config.
  // A headless run is unattended inside a Temporal activity, so `maxTurns`
  // alone bounds the WRONG axis — a single turn that reads half the repo
  // costs more than twenty that do not. Absent = no ceiling.
  //
  // A FULL cap on every drive, a resumed one too (_plans/mvp-rework/01-session-resume.md,
  // Decision 4): Claude's `maxBudgetUsd` counts only the spend since its query started (spike
  // 2026-10-18), and the ACP live budget prices only this drive's requests. Nothing an earlier
  // drive spent reduces it.
  maxBudgetUsd?: number;
  // API-side task budget in tokens. Not a stop: the model is told what it has
  // left, so it paces and wraps up rather than being cut off at a turn
  // boundary with a half-finished change and no way to say so. Absent = the
  // model is told nothing and `maxTurns` is the only limit.
  taskBudgetTokens?: number;
  permissionMode?: 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions';
  // Which credential to authenticate the harness with. Resolved from the
  // agent's configuration (authMode). The runner supplies ONLY this credential
  // and strips the others — no precedence, no fallback.
  //
  // 'none' is a positive statement that the endpoint takes no credential (a
  // local Ollama / vLLM server), not an unset value. A harness that cannot
  // honour the mode it is handed throws; it never falls back to another.
  authMode: 'subscription' | 'api_key' | 'none';
  // What the run is for, as far as ANTHROPIC_API_KEY is concerned (_plans/claude-api-key-per-use.md):
  // a Claude run goes on the key only for a use `harnesses.claudeCode.apiKeyFor` lists, while
  // `harnesses.claudeCode.useApiKey` is on. Absent = never on the key. Other harnesses ignore it.
  apiKeyUse?: ClaudeApiKeyUse;
  // Directories Claude may read outside cwd (e.g. crDocsDir when external).
  additionalDirectories?: string[];
  // Which setting sources to load. 'project' = read the target repo's own
  // CLAUDE.md / .claude conventions.
  settingSources?: ('user' | 'project' | 'local')[];
  correlationId?: string;
  // The Temporal attempt of the activity the run serves (`AgentContext.attempt`), for the
  // harness's own log lines only (failure-logging-and-diagnosis 4.2/4.3). Absent outside one.
  attempt?: number;
  // Called once per streamed SDK message. The executor wires this to a
  // Temporal heartbeat so multi-minute runs survive the heartbeatTimeout and
  // stay cancellable (P7-D8).
  onProgress?: (evt: RunProgress) => void;
  // Aborted when the hosting Temporal activity is cancelled (AgentContext
  // .signal). The SDK runner binds it to the subprocess's AbortController so
  // the model is killed, and rejects with `ActivityCancelledError` — a run
  // never resolves a partial result after abort. Absent for non-activity
  // callers.
  signal?: AbortSignal;
  // ── Tool hosting (design-stage machinery §2) ────────────────────────────
  // All optional, so every existing caller and the recorded/recording runner
  // decorators compile unchanged (OCP).
  // The BASE SET of built-in tools loaded for the run. This is the option that
  // actually RESTRICTS what the model can call — `allowedTools` only
  // auto-approves without prompting, it never removes a tool. A built-in that
  // is not listed here is never loaded, so it cannot be called, cannot be
  // prompted for, and a newly shipped SDK tool cannot leak in. Omit for the
  // preset (all Claude Code tools) — correct for an open-ended coding agent,
  // wrong for a closed contract.
  tools?: string[];
  allowedTools?: string[];
  disallowedTools?: string[];
  // In-process tools this headless run hosts. Wire names are
  // `mcp__<serverName>__<toolName>`.
  sessionTools?: SessionToolServer;
  // The contract's submit tool, by its bare name (`submit_design`). A run that
  // knows which call IS the deliverable can stop when that call keeps being
  // refused; without it, a rejected-submit loop is indistinguishable from work.
  submitTool?: string;
  // How many CONSECUTIVE refused submits end the run. Nothing stopped such a
  // loop before except a ceiling meant for something else: on 2026-09-21 one
  // run burned to its token cap after 17 identical refusals and another to
  // `maxTurns` after 4. A bigger budget only buys more identical refusals, so
  // this is the cap that matters. Absent = no ceiling.
  maxRejectedSubmits?: number;
  // Called after a prompt ends with `end_turn`, with what the run has captured
  // so far (headless-completion-checks). A string is sent to the SAME session
  // as the next prompt; null ends the run. Called only while a follow-up could
  // still be sent (`maxFollowUps`), so a string returned is a string sent —
  // and never after a cap, a cancel or an error. Also asked once with trigger
  // `deadline` (see `softDeadlineAt`) — the one case where a string can go
  // unsent, when the prompt ended while it was being worked out; `followUps`
  // counts only what was sent. The runner knows nothing of what
  // "finished" means: that is the caller's, behind this one callback. Every
  // headless runner honours it — the ACP runner, and Claude Code over the SDK's
  // streaming input since design-review-convergence 8.8, where a nudge is
  // folded into the running turn rather than stopping it.
  onTurnEnd?: (snapshot: TurnEndSnapshot) => Promise<string | null>;
  // Why the caller ended the run, when a null from `onTurnEnd` was its own stop rather than "done"
  // (one-citation-reader-and-shared-helpers 1.4: `no_progress`, the same accepted payload drawing
  // the same finding). Asked once the run is over; a run that ended its turn on its own reports
  // this instead of `end_turn` (`withHostStop`), so its end line, its session row and the session
  // driver's end all say it. Absent or null: the runner's own stop reason.
  hostStop?: () => 'no_progress' | 'gate_defect' | null;
  // Bound on `onTurnEnd` follow-ups. Absent = none (one prompt, as always).
  maxFollowUps?: number;
  // Told instead of `onTurnEnd` at a clean end of turn the bound above no longer lets a follow-up
  // through — what the caller would have said goes unsent there, and this is where it records
  // that (in-session-doer-validation 5.5). Awaited; nothing it returns or throws changes the run.
  // Only where `onTurnEnd` would otherwise have been asked: never after a cap, a cancel or an
  // error. Absent = nobody is told.
  onFollowUpBoundReached?: (snapshot: TurnEndSnapshot) => Promise<void>;
  // How many times in a row a prompt whose model call failed upstream is
  // re-sent on the same session (pipeline-efficiency #5) — a change request's
  // frozen `harnesses.acp.maxUpstreamRetries` (step-execution-limits 3.4).
  // Read by the ACP harnesses; Claude Code ignores it. Absent = 2.
  maxUpstreamRetries?: number;
  // Epoch ms shortly before the hosting activity's timeout. When a prompt is
  // still running then, `onTurnEnd` is asked once with trigger `deadline`; a
  // string stops the turn and is sent to the SAME session as the next prompt,
  // null lets the run carry on. Outside `maxFollowUps`: it fires at most once.
  // Absent (or no `onTurnEnd`) = no deadline.
  softDeadlineAt?: number;
  // The count at which `onTurnEnd` is asked once with trigger `turn_budget` —
  // a margin below `maxTurns`, in its unit (`HarnessCapabilities.turnCapUnit`):
  // tool calls on the ACP harnesses, the main agent's model turns on Claude Code
  // (never its captured messages, nor a subagent's). Same handling as the deadline: a
  // string stops the turn and is sent next on the same session, null lets the
  // run carry on; once per run, outside `maxFollowUps`. Absent = none.
  softMaxTurns?: number;
  // In-process PreToolUse gates, matched by exact tool wire name. A deny
  // reaches the model as a permission decision carrying the corrective
  // reason, so it self-repairs in-run and no invalid payload is persisted.
  // What the subscription gate needs to know about this run
  // (subscription-fallback D6). Read only by the gate registered in front of a
  // subscription harness's runner; every other runner ignores it. Absent: the
  // gate holds a lease named by the correlation id.
  subscription?: SubscriptionRunContext;
  // What the run's shadow decisions are about (_plans/jev/jev-pilots-
  // implementation.md 6.1): the tool-call guard the ACP runner starts from its
  // `tool_call` updates (6.2) and the provider-error check the headless host
  // asks at a turn end without a submit (6.3) name their rows by it. Filled by
  // the host's callers (`model-agent.ts`, `feature-headless-runs.ts`); every
  // runner decorator carries it as it carries the rest of the params. Nothing a
  // run does reads it. Absent: no decision is asked for this run.
  decisionContext?: RunDecisionContext;
  // Who the run is, for its own log lines only (run-logging 2.10): what it is for and the change
  // request and step it serves. Separate from `decisionContext`, which also starts the shadow
  // tool-call guard and the provider-error check — a judge or a draft names itself here and never
  // there. The run's lines read it first, then `decisionContext`; an id neither names is left to
  // the frame (`withRunContext`). Nothing else reads it.
  identity?: RunIdentity;
  // ── Resume (_plans/mvp-rework/01-session-resume.md, Decisions 2-6) ─────
  // The provider session id to carry on in. Only a harness that declares `resumes` is handed one
  // (the caller reads `HarnessCapabilities.resumes`, never the harness id). Every limit is still a
  // full one: a resumed drive starts with fresh turns, USD, follow-ups and a fresh deadline.
  resume?: string;
  // Resume as a FORK: the transcript copied to a new id (`sessionId`), so a thawed writer of the
  // old one appends to an orphan. Only where the harness declares `forks`, and only on the takeover
  // of an EXPIRED lease (Decision 1, layer 4).
  forkSession?: boolean;
  // The id a fresh drive (or a fork) takes, chosen before the spawn where the harness lets it be
  // (Claude Code), so the anchor names it before the process exists. Absent: the harness picks.
  sessionId?: string;
  // The link (harness, REQUESTED model) the anchor ran on: the subscription gate tries it first,
  // and `resume`, `forkSession` and `sessionId` reach that link only — never a fallback, never a
  // look-only copy (Decision 5).
  resumeLink?: { readonly harness: HarnessId; readonly model: string };
  freshPrompt?: string;
  // Called once the provider's session id is known and BEFORE the first prompt, with the link
  // that is running it: the caller writes the anchor here, fenced by its lease. Awaited; a throw
  // fails the run before any model call (Decision 2).
  onSessionStarted?: (started: RunSessionStarted) => Promise<void>;
  // The session lease the drive holds (Decision 1): the harness child runs under its leash, and a
  // lost lease aborts the run like a cancel (the caller folds `leash.lost` into `signal`).
  leash?: SessionLeash;
  // ── Step in (_plans/mvp-rework/04-join-any-session.md) ──────────────────
  // A person stepping into the running run, from outside: the runner stops at its next boundary
  // (no tool call pending) when `shouldStop()` says so, and returns `stopReason: 'stepped_in'`;
  // a note is delivered there too. Absent: nobody can step in.
  intervention?: RunIntervention;
  // The run ended on its ask of the person (_plans/mvp-rework/05-asking-the-person.md): asked at
  // the run's end by 01's session driver, which then keeps the session for the answer (end
  // `asked`) rather than closing it as delivered. Absent: no ask.
  asked?: () => boolean;
  // Current authorized budget segment, preferred over a static carry-on brief for this drive.
  continuationBrief?: RunContinuation;
  // Consult durable draft ownership before clearing a provider session at this drive's end.
  sessionEndReason?: () => Promise<'budget_continuation' | null>;
  // A deadline nudge can finish after its prompt ended; acknowledge its actual disposition.
  onFollowUpDisposition?: (
    snapshot: TurnEndSnapshot,
    disposition: 'sent' | 'dropped',
  ) => Promise<void>;
  // Every event of the run as it happens — the run's thread a person watches (tool steps, the
  // assistant's text). Transient drafts are never sent. Absent: nobody watches.
  onEvent?: (body: SessionEventBody) => void;
}

// A person stepping into a running run (04, "Stopping a running run"). The boundary is the same
// for every harness: no tool call is pending. A model request in flight is cut; a tool call never
// is.
export interface RunIntervention {
  // Asked at the boundary: a step-in was requested (and, as the host wraps it, no submit has been
  // accepted). True stops the run there.
  shouldStop(): boolean;
  // Fires once when a person steps in, so a runner with no tool pending interrupts at once rather
  // than waiting for the next stream message.
  onStepIn(listener: () => void): void;
  // Notes for the running run, oldest first; each is taken once, already worded for the model.
  takeNote(): string | null;
  onNote(listener: () => void): void;
}

// The session a drive started on, and the link running it.
export interface RunSessionStarted {
  readonly providerSessionId: string;
  readonly link: {
    readonly harness: HarnessId;
    // The model the link ASKED for, not the entry that answered.
    readonly model: string;
    readonly cwd: string;
    readonly lookOnly: boolean;
  };
  // A RESUMED drive's reporting baseline, read before its first prompt (Decision 4): the anchor
  // keeps it from the start, so a drive that dies hard leaves what it started from, and the next
  // drive files the difference on it. Absent: a fresh drive, which starts from zero.
  readonly baseline?: SessionBaseline;
}

// A run's identity on its log lines (`RunParams.identity`). `purpose` names the caller —
// `step`, `obligation_judge`, `ask_judge`, `draft_from_attachment`, … in snake case. The step's
// counters are `activity_records`' (`stepActivityType`, `stepAttempt`), not Temporal's.
export interface RunIdentity {
  readonly purpose: string;
  readonly changeRequestId?: string;
  readonly activityRecordId?: string;
  readonly stepActivityType?: string;
  readonly stepAttempt?: number;
}

export interface RunDecisionContext {
  // What the run's decision subjects name it by: the activity record it works,
  // or a feature run's owner, `<feature>:<id>`.
  readonly runKey: string;
  // Null for a feature's run, which works no activity record.
  readonly activityRecordId: string | null;
  // The activity the run works; a feature run's feature label.
  readonly activityType: string;
  // The phase's description inside a phase; null at the change request's
  // level and outside one.
  readonly phaseGoal: string | null;
  readonly changeRequestId: string | null;
  readonly repositoryId: string | null;
  // Null when the caller does not have it at hand: a decision resolves the
  // change request's scope itself, and only once it has a route to ask.
  readonly customerId: string | null;
  readonly clientId: string | null;
}

export type { SubscriptionRunRecord } from '../../../models/core/domain/subscriptions/run-record.js';

export interface SubscriptionRunContext {
  // Who holds the lease: the activity record the run works, or a call id.
  readonly holder: string;
  // The agent's fallback links, in order, each resolved to its own profile's
  // model and caps and its effort for this run (subscription-fallback D4). The
  // main is the params themselves. Absent or empty: the main alone.
  readonly links?: readonly SubscriptionRunLink[];
  // Links the agent could not resolve (a profile gone from the catalog), named
  // as skipped (D5).
  readonly unresolved?: readonly SkippedLink[];
  // The model families an L3 review must not run on (D9): the producer's.
  readonly excludeFamilies?: readonly string[];
  // Epoch ms when the hosting attempt times out: a failover restarts only with
  // `MIN_RESTART_MS` still ahead (D6).
  readonly deadlineAt?: number;
  // Puts the worktree and the draft back as they were when the attempt
  // started (D6, Q10). Present only for a run that writes the worktree.
  readonly restoreWorkspace?: () => Promise<void>;
  readonly acceptedSubmission?: () => boolean;
  // A copy of the CR worktree for a look-only run on a `checked` link to work
  // in (codex-look-only-steps.md). Present only for a look-only run whose agent
  // has a `checked` link, handed in by the executor; without it a `checked`
  // link is skipped on a look-only run (`not_read_only`, D5 rule 5).
  readonly lookOnlyCopy?: LookOnlyCopyAccess;
  // Called once per attempt that failed over, with what it did — the agent
  // files it as its own session row.
  readonly onAttemptEnded?: (attempt: SubscriptionAttempt) => Promise<void>;
  // Called each time the gate holds a lease on a link, before that link runs — the first one and
  // each one a failover moves to (tokens-and-cost-everywhere 6.1): the agent stamps its open
  // session row with the subscription the link's spend counts against. A failure here is logged
  // by the gate and never stops the run (an unattributed session is an undercount, not a fault).
  readonly onLinkChosen?: (link: ChosenRunLink) => Promise<void>;
  // The lease the run takes on a subscription: `headless` when absent. A model
  // analysis takes `analysis`, counted apart from the steps' slots
  // (_plans/cr-retro/run-analysis-service.md, 6.1, 6.7); the obligation judge takes
  // `judge`, which counts against nothing.
  readonly leaseKind?: LeaseKind;
  // How long it waits for a free slot: the gate's own wait when absent; 0
  // asks once (a pipeline step's question, 8.2).
  readonly slotWaitMs?: number;
}

// The link the gate holds a lease on, as `onLinkChosen` hears it.
export interface ChosenRunLink {
  // 0 is the main; 1, 2… the fallbacks.
  readonly index: number;
  readonly harness: HarnessId;
  readonly model: string;
  // How the link reaches its model: its run's auth mode.
  readonly authMode: RunParams['authMode'];
}

// One link of the chain, ready to run.
export interface SubscriptionRunLink {
  // 1, 2… — the main is 0.
  readonly index: number;
  readonly harness: HarnessId;
  readonly profile: string;
  readonly model: string;
  readonly effort?: Effort;
  readonly maxTurns: number;
  // An explicitly resolved soft limit/context; absent retains legacy gate scaling/defaults.
  readonly softMaxTurns?: number;
  readonly contextWindow?: number | null;
  // An explicitly rendered prompt for this link’s resolved budget; absent keeps the main prompt.
  readonly prompt?: string;
  // The setting the link's `maxTurns` came from, in its own harness's unit; null for a fixed cap.
  readonly maxTurnsSetting?: string | null;
  readonly maxBudgetUsd?: number;
  readonly taskBudgetTokens?: number;
  readonly family: string | null;
}

// An attempt that failed over to the next link.
export interface SubscriptionAttempt {
  readonly link: number;
  readonly harness: HarnessId;
  readonly model: string;
  readonly error: unknown;
  readonly errorClass: ErrorClass;
  readonly partial: RunResult | null;
  readonly durationMs: number;
  // The links the gate had passed over when the attempt ended — the list the
  // run record carries as `skipped` — for the run's `run.failed_over` fact
  // (_plans/cr-retro/detailed-design.md §4, 1.5b). Absent: none were.
  readonly skipped?: readonly SkippedLink[];
}

// What the caller needs to judge "finished" and cannot see until `run()`
// returns: the submit evidence is derived from the turns, the diagnostics from
// the text.
export interface TurnEndSnapshot {
  // `end_turn`: the model ended its turn. `deadline`: `softDeadlineAt` passed
  // with the model still working.
  // `turn_budget`: the run reached `softMaxTurns` tool calls.
  readonly trigger: 'end_turn' | 'deadline' | 'turn_budget';
  // One captured turn per prompt so far, the follow-ups included.
  readonly turns: readonly CapturedTurn[];
  // The LAST prompt's text only — a follow-up that said nothing reports '',
  // never an earlier prompt's "Submitting the review."
  readonly finalText: string;
}

export interface RunProgress {
  kind: 'init' | 'assistant' | 'tool_use' | 'result';
  turn: number;
}

export interface RunResult {
  // All drive-local requests were priced before aggregation on their original routes.
  segmentAccounting?: true;
  // Final assistant text (from the `result` event, or last assistant turn).
  finalText: string;
  // Claude Code session id (resumable).
  sessionId: string;
  model: string;
  usage: TokenUsage;
  // Three distinct facts, and no consumer may flatten them:
  //   a number — the provider billed it and reported it.
  //   0        — genuinely free; only an unauthenticated local endpoint is.
  //   null     — NOT PRICED: it cost money and the provider did not say how
  //              much. `?? 0` here writes a false zero into the audit record.
  totalCostUsd: number | null;
  // The model that ANSWERED, when it differs from `model` (the one asked
  // for) — a gateway preset names a fallback chain, so a record carrying only
  // the requested id names the wrong producer.
  answeredModel?: string;
  // The ROUTE the tokens came through (`ollama`, `openrouter`), set by a
  // harness that is pointed at a provider — the billable fact for it, since
  // the same model is free on a local GPU and metered through a gateway.
  // Absent when the harness owns its model access (Claude Code).
  provider?: string;
  // The model entry that answered last, when the run failed over (D7);
  // absent when it ran on its own entry throughout.
  modelEntryId?: string | null;
  // The preset version designated when the run started on the entry that
  // answered last (D8): OpenRouter cannot pin one. Absent: no preset.
  presetVersion?: string | null;
  numTurns: number;
  durationMs: number;
  // 'budget' = the SDK stopped the run on `maxBudgetUsd` (`error_max_budget_usd`).
  // Distinct from 'max_turns' on purpose: same soft-failure handling, different
  // cause, and a caller that cannot tell them apart cannot raise the right cap.
  //
  // 'rejected_submits' = Rogo stopped it: the deliverable call was refused
  // `maxRejectedSubmits` times running. Named apart from the other two for the
  // same reason they are named apart from each other — it is the one cause
  // where raising a cap is precisely the wrong response.
  //
  // 'stepped_in' = a person stepped in (`RunParams.intervention`): the run stopped at a boundary
  // with no tool pending. Not a failure — the session is kept for the person's chat and the
  // carry-on (04).
  //
  // 'no_progress' = Rogo stopped it: its accepted payload kept drawing the same finding, so the
  // caller ended the run (`RunParams.hostStop`, one-citation-reader-and-shared-helpers 1.4). Like
  // 'rejected_submits', an answer rather than a cap to raise; the payload is not delivered.
  stopReason:
    | 'end_turn'
    | 'max_turns'
    | 'budget'
    | 'error'
    | 'rejected_submits'
    | 'gate_defect'
    | 'no_progress'
    | 'stepped_in';
  // Turn-by-turn record of the run (assistant turns + tool calls), for the
  // CR view's Transcript tab.
  transcript: TranscriptEntry[];
  // G1 — full per-turn capture (assistant text + tool_use name/input + matched
  // tool_result + per-turn usage). Richer than `transcript`; the trace seam
  // redacts + persists it to agent_turns + the on-disk NDJSON trail.
  turns: CapturedTurn[];
  // One per model request the run sent, read from the harness's own session
  // record (`LaunchProfile.recordedSession`). Absent when the harness keeps no
  // such record — Claude Code's runner, and every cassette from before it.
  requests?: ModelRequest[];
  // Absolute path of the session record the harness wrote for this run, when
  // it keeps one. Nothing linked a change request to its session file before,
  // so reading what a model actually did meant globbing a harness state dir
  // and opening megabytes of JSONL by guesswork — which is what made a real
  // incident take an hour. Absent when the harness keeps no readable record.
  sessionPath?: string;
  // Every file and folder the harness wrote this session's transcript to — the
  // main transcript and, where the harness keeps them, its subagents' — as
  // absolute paths, from the harness's own layout (`LaunchProfile.transcriptFiles`,
  // Claude Code's runner). A run record copies them at capture
  // (_plans/cr-retro/run-analysis-service.md, 2.3). Absent when the harness
  // keeps none; a path may not exist when the run died before writing it.
  transcriptFiles?: string[];
  // How many `onTurnEnd` follow-ups were sent on the session. Absent = none —
  // every runner without the loop, and every recorded cassette from before it.
  followUps?: number;
  // Which completion check each follow-up came from, in order — set by the
  // host that asked (the runner never knows a check). Absent = none.
  followUpChecks?: readonly string[];
  // Prompts re-sent on the session because the model call failed upstream
  // (pipeline-efficiency #5). Absent = none.
  upstreamRetries?: number;
  // Where the plan's usage stood, as the harness last heard it during the run
  // (subscription-fallback D7) — Claude's `rate_limit_event`. Absent: the
  // harness reports none. The subscription gate records it.
  planUsage?: UsageSnapshot;
  // The link a chained run ran on (subscription-fallback D11); absent for a
  // run whose agent has no chain.
  subscription?: SubscriptionRunRecord;
  // A RESUMED drive's reporting baseline (01-session-resume, Decision 4): what the harness's own
  // cumulative record held when the drive started. `usage`, `requests` and `totalCostUsd` above
  // are already this drive's alone. Absent on a fresh drive.
  baseline?: SessionBaseline;
  // The session's CUMULATIVE cost, where it differs from this drive's (a resumed Claude drive):
  // what the resume anchor keeps. Absent: `totalCostUsd` is both.
  sessionCostUsd?: number | null;
}

// A run that died, carrying what it had done before it did: its captured
// turns, its usage and the model requests the harness recorded. Without it a
// failed run returns nothing, so the step that most needs measuring — the one
// that failed — recorded no tokens and no requests at all. The message is the
// original error's, verbatim: callers and alert rules read it.
//
// `partial` is null when the run died before it did anything (no session yet:
// the route, the probe, the spawn) — nothing was spent, and a zero would read as
// free. `errorClass` is what went wrong, in one vocabulary for every harness
// (subscription-fallback D6, D7): the subscription gate moves to the next link,
// or cools the subscription down, on it. `resetsAt` is when a used-up plan
// comes back, where the vendor says; `model` narrows the class to one model
// (a per-model weekly window).
export interface RunFailure {
  readonly errorClass: ErrorClass;
  readonly resetsAt?: Date;
  readonly model?: string;
}

export class ResumeRefusedError extends Error {
  readonly providerSessionId: string;

  constructor(providerSessionId: string, options?: ErrorOptions) {
    super(`The provider did not open session ${providerSessionId} to resume`, options);
    this.name = 'ResumeRefusedError';
    this.providerSessionId = providerSessionId;
  }
}

export function freshOf(params: RunParams): RunParams {
  const fresh: RunParams = { ...params };
  if (fresh.resume !== undefined && fresh.freshPrompt !== undefined) {
    fresh.prompt = fresh.freshPrompt;
  }
  delete fresh.resume;
  delete fresh.forkSession;
  delete fresh.sessionId;
  delete fresh.resumeLink;
  delete fresh.freshPrompt;
  return fresh;
}

export class HeadlessRunError extends Error {
  readonly partial: RunResult | null;
  readonly errorClass: ErrorClass;
  readonly resetsAt: Date | undefined;
  readonly model: string | undefined;

  constructor(cause: unknown, partial: RunResult | null, failure?: RunFailure, message?: string) {
    super(message ?? errorMessage(cause), { cause });
    this.name = 'HeadlessRunError';
    this.partial = partial;
    this.errorClass = failure?.errorClass ?? 'unknown';
    this.resetsAt = failure?.resetsAt;
    this.model = failure?.model;
  }
}

// The class a failed run says, wherever its `HeadlessRunError` sits in the
// cause chain; `unknown` for anything else — never a failover.
export function runFailureOf(error: unknown): RunFailure & { partial: RunResult | null } {
  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    if (current instanceof HeadlessRunError) {
      return {
        errorClass: current.errorClass,
        ...(current.resetsAt !== undefined && { resetsAt: current.resetsAt }),
        ...(current.model !== undefined && { model: current.model }),
        partial: current.partial,
      };
    }
  }
  return { errorClass: 'unknown', partial: null };
}

// The stop reason a run reports, with its caller's own stop (`RunParams.hostStop`) over a turn
// that ended on its own: the one place every runner reads it, so none decides it differently. A
// cap, an error, a cancel or a step-in keeps its own name.
export function withHostStop(
  stopReason: RunResult['stopReason'],
  params: Pick<RunParams, 'hostStop'>,
): RunResult['stopReason'] {
  const stopped = params.hostStop?.() ?? null;
  // The shared submit loop decided this before the transport could count the same refusal
  // toward its generic cap. Replayed/fake runners preserve that decision too.
  if (stopped === 'gate_defect') return stopped;
  if (stopReason !== 'end_turn') return stopReason;
  return stopped ?? stopReason;
}

// ── The harness registry (execution-profiles Phase 4) ───────────────────────
//
// One implementation PER HARNESS, not one process-wide. A profile names the
// harness, the factory asks for that harness's runner, and adding a harness is
// one more `registerHeadlessRunner` call — no change to the modes, the
// resolver, the factory or any caller (OCP).
//
// The OVERRIDE is a deliberate second slot, not a fallback. Record/replay and
// the test fakes have to shadow EVERY harness at once: a cassette replays a run
// regardless of which harness recorded it, and a suite that swaps in a fake
// must not have to enumerate harnesses to do it. It is checked first and it
// wins; nothing else may register into it.

const _byHarness = new Map<HarnessId, IHeadlessAgentRunner>();
let _override: IHeadlessAgentRunner | undefined;

export function registerHeadlessRunner(harness: HarnessId, impl: IHeadlessAgentRunner): void {
  _byHarness.set(harness, impl);
}

// Shadows every registered harness. For record/replay and tests only.
export function registerHeadlessRunnerOverride(impl: IHeadlessAgentRunner): void {
  _override = impl;
}

// Throws naming the harness — an unavailable harness is a mis-seeded profile,
// not something to substitute another runner for.
export function getHeadlessRunner(harness: HarnessId): IHeadlessAgentRunner {
  if (_override) return _override;
  const impl = _byHarness.get(harness);
  if (!impl) {
    const known = [..._byHarness.keys()].join(', ') || '(none)';
    throw new Error(
      `No headless runner registered for harness '${harness}'. Registered: ${known}. ` +
        'Call wireInfrastructurePorts() first.',
    );
  }
  return impl;
}

export function resetHeadlessRunners(): void {
  _byHarness.clear();
  _override = undefined;
}
