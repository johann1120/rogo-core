import type { ClaudeApiKeyUse } from '../../../platform/core/domain/settings/harnesses.js';
import type { Effort } from '../domain/execution-profile.js';
// Provider-agnostic abstraction over a multi-turn, interactive agent session
// (Claude now, Grok/etc. later). Core and the orchestrator depend on THIS,
// never on `@anthropic-ai/claude-agent-sdk` (DIP) — so unit tests swap in
// FakeAgentSessionRunner with no SDK package and no credentials.
//
// Separate from the single-shot `IHeadlessAgentRunner` (ISP): that contract is
// fire-and-forget and returns one result; this one is a long-lived, steerable
// session the user drives turn-by-turn from the UI.
//
// This is the HOSTED session — an `auto_session` ticket's conversation, driven
// by the API event-by-event. A `user_session` has no port at all: the
// developer runs the harness in their own editor and Rogo learns the result
// from the commit (`IUserSessionLauncher` only tells them what to start). The
// `rogo-launch` CLI and its `IInteractiveSessionRunner` contract were retired
// (harness-session-modes Phase 5).

import type { ModelRequest } from '../domain/agent.js';
import type { HarnessId } from '../domain/execution-profile.js';
import type { SessionLeash } from './SessionLease.port.js';
import type {
  AgentSessionResult,
  OwnerAnswerItem,
  SessionEventBody,
  SessionToolServer,
} from './session-tools.js';

// The in-process tool/gate/owner-answer types and the event stream live in the
// shared leaf module `session-tools.ts` — the headless `IHeadlessAgentRunner`
// hosts the same tools and must not import THIS port (ISP, see above).
// Re-exported here so every existing call site keeps its import path.
export type {
  AgentSessionResult,
  OwnerAnswer,
  OwnerAnswerItem,
  SessionEvent,
  SessionEventBody,
  SessionEventDraft,
  SessionToolContext,
  SessionToolDefinition,
  SessionToolServer,
} from './session-tools.js';

export interface AgentSessionParams {
  // Trusted Ask context; only AskService supplies it. Full permits paths and tools directly.
  askAccess?: 'full' | 'confined';
  // Working directory for the session — the CR worktree root.
  cwd: string;
  // Activity prompt, appended to the agent's preset system prompt.
  systemPromptAppend?: string;
  // First user-turn content that seeds the session.
  initialPrompt: string;
  model: string;
  // The window the SERVING endpoint runs, in tokens — from the agent row.
  // Absent leaves the harness route's own default in place. Only a harness
  // that has to be told (dsh) reads it; Claude Code sizes its own context.
  contextWindow?: number | null;
  // How tool executions are handled. 'default' prompts (drives interactive
  // permission_request events); the others bypass/auto-accept.
  permissionMode: 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions';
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
  // Which credential authenticates the agent subprocess. The adapter injects
  // ONLY this credential into the subprocess env and strips the others.
  // 'none' is a positive statement that the route takes no credential (an
  // Ollama server on your network behind the dsh harness); an adapter that
  // cannot honour the mode it is handed throws, it never picks another.
  authMode: 'subscription' | 'api_key' | 'none';
  // What the session is for, as far as ANTHROPIC_API_KEY is concerned (_plans/claude-api-key-per-use.md):
  // a Claude session goes on the key only for a use `harnesses.claudeCode.apiKeyFor` lists, while
  // `harnesses.claudeCode.useApiKey` is on. Absent = never on the key. Other harnesses ignore it.
  apiKeyUse?: ClaudeApiKeyUse;
  // Directories the agent may read outside cwd.
  additionalDirectories?: string[];
  // Confine reads: Read, Grep and Glob are refused outside `cwd` plus `additionalDirectories`,
  // whatever `allowedTools` or the permission mode says — so a mounted checkout's parent folder
  // (other conversations' code) stays unread (_plans/chats-read-code.md, 1.7). Only a harness
  // that declares `readsDirectories` honours it; absent means no confinement.
  confineReads?: boolean;
  correlationId?: string;
  // The interactive ticket this session is bound to (threaded into
  // SessionToolContext so tool handlers can persist against the ticket's
  // ActivityRecord). Optional — non-ticket sessions have none.
  ticketId?: string;
  // The hosted session's key (its slot, its row, its transcript), set by the host. Real runners
  // ignore it; the scripted runner reads its script by it — a ticket's session carries the
  // ticket's correlation id, not its key.
  sessionKey?: string;
  // Custom in-process tools the session hosts (request-intake §3). The
  // session core knows NOTHING about what the tools do — capabilities
  // contribute tools; the session/bridge/transport never change when a
  // capability is added (open/closed seam).
  // Which Claude Code setting sources the session loads. Defaults to
  // ['project'] (the repo's own CLAUDE.md and commands). A structured-contract
  // activity passes [] — see ClaudeSdkInteractiveSession.
  settingSources?: ('user' | 'project' | 'local')[];
  sessionTools?: SessionToolServer;
  // Rogo toolsets mounted beside `sessionTools` (_plans/mvp-rework/11-rogo-toolsets.md): one server
  // per toolset, its `serverName` the toolset id (`rogo-cr`, `rogo-work`, `rogo`, `rogo-ops`), so
  // the wire names match the HTTP MCPs (`mcp__rogo-cr__explain_cr`). Hosted sessions only: a
  // toolset acts for a person, and a headless run (`RunParams`) has none, by type.
  toolsets?: readonly SessionToolServer[];
  // In-process PreToolUse gates, matched by exact tool wire name (§5.4).
  // Caps (§3.1). NOTE: the SDK's budget counter is CUMULATIVE across a
  // resumed transcript (spike-verified) — when resuming after a cap, callers
  // must pass maxBudgetUsd = persisted cumulative spend + configured budget.
  // `maxTurns` is the runaway stop, in the harness's `turnCapUnit` (model turns on Claude Code,
  // tool calls over ACP), per prompt: a capped prompt ends its turn with `error_max_turns`, the
  // session stays open (_plans/agent-run-caps-as-settings.md 2.4).
  maxTurns?: number;
  maxBudgetUsd?: number;
  // How much reasoning the model puts into each turn. Same knob the headless
  // runner takes, and it is set from the SAME source — the assurance level the
  // gate told the run — never inferred from the activity. Absent = the SDK's
  // own default, which is what every level below L3 gets.
  //
  // Hold it CONSTANT for the life of a session: effort is a top-level option,
  // so changing it mid-conversation invalidates the prompt cache, and an
  // interactive session is exactly the long conversation that cache is for.
  effort?: Effort;
  fast?: boolean;
  // Provider session id to resume (crash / idle-reclaim survival, §10).
  resume?: string;
  // Resume `resume` as a FORK: the transcript copied to a new provider session, the original
  // untouched (04-join-any-session, "Ask a copy"). Only where the harness declares `forks`.
  forkSession?: boolean;
  // Called once the provider's session id is known and BEFORE the first prompt is sent
  // (_plans/mvp-rework/01-session-resume.md, Decision 2): the host writes the resume anchor here,
  // fenced by the session lease. Awaited; a throw ends the session before any model call (fail
  // closed). Claude Code chooses the id before its spawn, so the anchor exists before the
  // subprocess does.
  onSessionStarted?: (started: { providerSessionId: string }) => Promise<void>;
  // The session lease the host holds for this session (Decision 1): the harness child runs under
  // a leash that kills it when the lease can no longer be proven. Absent: no leash (a spec's
  // in-process fake, a run with nothing to hold).
  leash?: SessionLeash;
  // Called when the harness consumes a message that carries its sender (`sendUserMessage`'s
  // `meta.by`): ACP as it runs that prompt, Claude as the SDK pulls it from its input queue
  // (_plans/mvp-rework/12-authorize-by-permissions.md, A3). The host records the turn's sender
  // (`ConversationCallers`); a message with no `by` leaves the sender as it was.
  onMessageConsumed?: (by: string) => void;
}

// Why the session's onClosed() promise settled (request-intake §3.2):
//   - 'cancelled'  — close() was called (operator cancel, idle reclaim, API
//     shutdown). The conversation is NOT dead; the owner resumes it later.
//   - 'terminal'   — the turn loop ended on its own. `result` carries the full
//     terminal AgentSessionResult when the provider produced one (success OR
//     error result); absent only if the session died before any result.
// This is the ONLY channel that can carry the terminal result to the
// orchestrator: events() is single-consumer and owned by the bridge.
export type SessionCloseCause =
  | { cause: 'terminal'; result?: AgentSessionResult }
  | { cause: 'cancelled' };

// One live session. Substitutable behind the port (LSP): the Claude adapter,
// the fake, and any future provider all honour this contract.
export interface AgentSession {
  // Stable per-session id assigned at open() (NOT the provider session id,
  // which arrives later on the `session.status` 'started' event).
  readonly id: string;
  // Single consumable stream of everything that happens in the session.
  //
  // Lifecycle-status contract (LSP): the adapter — not the caller's script —
  // owns `session.status` events. It emits 'started' once the turn stream
  // starts and 'idle' immediately before the terminal 'ended'/'error'. The
  // fake mirrors this so a consumer that gates on the first/last status
  // behaves identically against both.
  //
  // Consumed-once contract (LSP): this is a single-consumer stream. Calling
  // events() more than once shares ONE underlying queue — a second iterator
  // competes for items, it does not replay. The fake enforces the same: the
  // first events() call wins, a second throws.
  // A session emits BODIES — what happened. The bridge stamps the transcript
  // envelope (id / turnId / ts) and the log stamps seq / ticketId, because
  // turn boundaries and sequence are properties of the TICKET's transcript,
  // not of one provider conversation.
  events(): AsyncIterable<SessionEventBody>;
  // Inject a follow-up user turn mid-session. No-op once closed.
  // `priority` is the steer-vs-queue control: 'now' takes the turn at the next
  // tool boundary, 'next' waits for the current one to finish. Omit to leave
  // the provider's own default in place.
  // `meta.by` is the person who sent it, handed to `params.onMessageConsumed` when the harness
  // consumes the message — never put in the text the model reads.
  sendUserMessage(
    text: string,
    priority?: 'now' | 'next',
    meta?: { readonly by?: string },
  ): Promise<void>;
  // Resolve a pending `permission.requested`. `message` annotates a deny. A
  // no-op for an unknown / already-answered id, or once closed.
  answerPermission(toolUseId: string, decision: 'allow' | 'deny', message?: string): Promise<void>;
  // Deliver owner answers for a pending session-tool call (partial batches
  // accumulate; the blocked handler resolves when its question ids are
  // covered). Each accepted answer also re-emits the batch's `agent.questions`
  // event with an updated status so every viewer advances. No-op for an
  // unknown callId or once closed.
  answerOwnerQuestion(callId: string, answers: OwnerAnswerItem[]): Promise<void>;
  // Resolves with the provider session id once the provider reports it (the
  // `session.status` 'started' event) — the orchestrator persists it for
  // `resume` (§9). Never
  // rejects; resolves null if the session closes before init.
  initialized(): Promise<string | null>;
  // Stop the current turn but keep the session open. No-op once closed.
  interrupt(): Promise<void>;
  // Tear the session down and end the event stream. Idempotent.
  close(): Promise<void>;
  // Resolves once the session reaches a terminal state — whether the turn loop
  // ended on its own (the stream completed after a terminal 'done'/'error') OR
  // close() was called. Lets the orchestrator reconcile its registry without
  // consuming the single-consumer events() stream the transport reads. Resolves
  // exactly once and never rejects; already resolved if the session is already
  // closed/terminal. The SessionCloseCause distinguishes a genuine terminal
  // (with the result to persist) from a cancel/idle-reclaim (resumable).
  // (LSP: the adapter and the fake honour this identically.)
  onClosed(): Promise<SessionCloseCause>;
  // The harness's own record of the model requests the session sent, and the
  // provider route they went through — what prices them (chunk 4b of
  // _plans/initiatives-and-epics/detailed-design-stage2.md). Read once the
  // session has closed, when the record is flushed. Optional: a harness that
  // keeps no such record (Claude Code) does not implement it, and null means
  // the record could not be read.
  recordedRequests?(): Promise<{ requests: ModelRequest[]; route: string | null } | null>;
}

// The registered port: opens sessions. New provider = new implementation, no
// core/orchestrator change (OCP).
export interface IAgentSessionRunner {
  open(params: AgentSessionParams): Promise<AgentSession>;
  // Every file and folder the harness keeps this session's transcript in — what the takeover of
  // an EXPIRED lease snapshots before it resumes (Decision 1, layer 3). Optional: a runner that
  // keeps none on disk (the fakes) has nothing to watch.
  transcriptFiles?(run: { sessionId: string; cwd: string }): Promise<string[]>;
}

// ── The harness registry (execution-profiles Phase 4) ───────────────────────
//
// Mirrors `HeadlessAgentRunner.port.ts`: one implementation per harness plus a
// single override that shadows all of them.
//
// The override is what `AGENT_SESSION_SCRIPTED` (the e2e stack's scripted
// runner) and an operator's `AGENT_SESSION_REPLAY` use, and it MUST shadow every
// harness — the e2e stack sets it for the whole api and the web specs drive
// hosted sessions with no Claude credentials. An override that only covered
// `claude_code` would let a profile naming another harness reach for a real SDK
// in a suite that has none.

const _byHarness = new Map<HarnessId, IAgentSessionRunner>();
let _override: IAgentSessionRunner | undefined;

export function registerSessionRunner(harness: HarnessId, impl: IAgentSessionRunner): void {
  _byHarness.set(harness, impl);
}

// Shadows every registered harness. For the scripted runner, record/replay and tests only.
export function registerAgentSessionRunner(impl: IAgentSessionRunner): void {
  _override = impl;
}

// Throws naming the harness — see the headless port for why there is no
// substitution here.
export function getSessionRunner(harness: HarnessId): IAgentSessionRunner {
  if (_override) return _override;
  const impl = _byHarness.get(harness);
  if (!impl) {
    const known = [..._byHarness.keys()].join(', ') || '(none)';
    throw new Error(
      `No session runner registered for harness '${harness}'. Registered: ${known}. ` +
        'Call wireInfrastructurePorts() first.',
    );
  }
  return impl;
}

export function resetAgentSessionRunner(): void {
  _byHarness.clear();
  _override = undefined;
}
