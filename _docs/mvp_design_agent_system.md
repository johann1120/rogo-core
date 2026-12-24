# Rogo MVP v1 — Agent System Design

**Version**: 0.4  
**Date**: October 10, 2026 — panels and the L3 family rule as a configuration check (`_plans/review-panels.md`); September 8, 2026 — harnesses and session modes (`_plans/harness-session-modes.md`)

---

## Table of Contents

1. [Overview](#1-overview)
2. [Base Agent Abstraction (IAgent)](#2-base-agent-abstraction-iagent)
3. [Agent Context & Result Types](#3-agent-context--result-types)
4. [Modes and Harnesses](#4-modes-and-harnesses)
   - 4.1 [`headless`](#41-headless)
   - 4.2 [`auto_session`](#42-auto_session)
   - 4.3 [`user_session`](#43-user_session)
   - 4.4 [Harnesses, profiles and credentials](#44-harnesses-profiles-and-credentials)
5. [Human Agent](#5-human-agent)
6. [Null Agent](#6-null-agent)
7. [Agent Categories (Activity Types)](#7-agent-categories-activity-types)
8. [Agent Context Gathering](#8-agent-context-gathering)
9. [System Prompt Templates](#9-system-prompt-templates)
10. [Session Tracking](#10-session-tracking)
11. [Agent Factory](#11-agent-factory)
12. [Output Handling](#12-output-handling)
13. [Error Handling & Retry Logic](#13-error-handling--retry-logic)
14. [SOLID Analysis](#14-solid-analysis)
15. [File Layout](#15-file-layout)

---

## 1. Overview

The agent system is the execution layer of Rogo. Every agent activity in the workflow is performed by an agent — an entity that receives context, does work, and returns a structured result. Agents do not own workflow logic. They receive a request, produce output, and report status. The orchestrator (Temporal) decides what happens next based on that status.

Two facts describe every agent, and they live in two places on purpose:

- **Who the agent is** — the `Agent.type`: `model | human | system | null`. A `model` runs a model; a `human` resolves the step in the Rogo UI; `system` is deterministic platform work (verify, commit, close); `null` is the canned no-op. The type never says how a model runs.
- **How it runs** — the agent's **execution profile** (`agent-execution/core/domain/profile-catalog.ts`), one named, code-owned tuple of `mode + harness + model + effort + caps + credential`. A profile is legal by construction: the catalog refuses an illegal pairing at module load, not in a Temporal activity.

| Mode | Who starts it | Who holds it | Who resolves | Default for |
|------|---------------|--------------|--------------|-------------|
| `headless` | Rogo | Rogo, inside a Temporal activity | the model | every unattended step, the L3 reviews included — dsh over ACP (Qwen3.8) when `ROGO_DEFAULT_HARNESS=dsh`, Null when it is unset (the automated gates); Claude Code on the subscription only where an assignment names a headless Claude agent; the only mode a panel's members and consolidator run in (§7, Panels) |
| `auto_session` | Rogo, the moment the ticket exists | Rogo, a hosted session streamed to the UI | the person, in the Rogo UI | `request_intake` |
| `user_session` | the person, in their own editor | the person | the person, with the `/rogo-verdict` skill | both halves of an escalated design (assurance level 3): `solution_architect` and `detailed_design` |

A **harness** is who runs the agent loop: `claude_code` (Claude Code, its own tools and model access), `dsh` (DeepSeek Harness over ACP, `dsh --profile acp`), or `none` for the agents that run no model. Each harness declares which modes, efforts and credentials it supports (`agent-execution/core/domain/execution-profile.ts`; the id set itself is `harnessIdSchema` in `@rogo/api-schemas`); adding one is adapters + that declaration + catalog entries + its runtime under `harness-runtimes/<id>/` if it ships one, and nothing else in the system branches on a harness id. A harness pointed at a provider reaches it through the box's `ROGO_PROVIDER_<ID>_URL` / `_KEY` env, which fills the provider row its route is resolved from (`models/core/domain/providers/route.ts`); what it writes goes under `$DATA_DIR/harness/<id>/`.

All agents implement the same `IAgent` interface. The workflow engine never knows or cares which concrete type is executing — it calls `execute()` and reads the result.

### Why three modes and not "interactive"

A ticket used to say only `interactive`, and the web started a hosted session for every one — including steps a developer had been assigned to work in their own editor. The mode is now written on the ticket at creation (`kind: human | auto_session | user_session`), so every reader — the web, the session service, the deep links — answers from the row. Rogo refuses to host a `user_session` (HTTP 409 `TICKET_NOT_HOSTED`) rather than run the step twice on a credential the profile never named.

### Credentials, briefly

Every profile that runs on Rogo's side names its credential (`authMode: subscription | api_key | none`); a `user_session` names none, because the developer's own login runs it. The server stores no model credentials in the database. Section 4.4 covers this in detail.

---

## 2. Base Agent Abstraction (IAgent)

### Core Interface

```typescript
/**
 * Core agent interface. Every agent type implements this.
 * Single method — intentionally minimal (ISP).
 */
interface IAgent {
  execute(context: AgentContext): Promise<AgentResult>;
}
```

### Base Agent Class

The base class provides shared behavior. Concrete agents override `doExecute()` — the template method that contains type-specific logic.

```typescript
/**
 * Abstract base agent. Handles cross-cutting concerns:
 * - Structured logging with correlation ID
 * - Session tracking (tokens, cost, duration)
 * - Error capture and status determination
 * - Retry logic for transient failures
 */
abstract class BaseAgent implements IAgent {
  constructor(
    protected readonly logger: ILogger,
    protected readonly sessionTracker: ISessionTracker,
    protected readonly config: AgentConfig,
  ) {}

  /**
   * Entry point. Wraps doExecute() with logging, session tracking,
   * error handling, and retry logic. Concrete agents never override this.
   */
  async execute(context: AgentContext): Promise<AgentResult> {
    const session = await this.sessionTracker.startSession({
      agentId: this.config.id,
      activityType: context.activityType,
      changeRequestId: context.changeRequestId,
      correlationId: context.correlationId,
    });

    this.logger.info('Agent execution started', {
      agentId: this.config.id,
      agentType: this.config.type,
      activityType: context.activityType,
      correlationId: context.correlationId,
      changeRequestId: context.changeRequestId,
    });

    const startTime = Date.now();
    let result: AgentResult;

    try {
      result = await this.executeWithRetry(context, session.id);
    } catch (error) {
      result = this.buildErrorResult(error, session.id);
    }

    const duration = Date.now() - startTime;

    await this.sessionTracker.endSession(session.id, {
      status: result.status,
      durationMs: duration,
      tokenUsage: result.session?.tokenUsage ?? null,
      estimatedCost: result.session?.estimatedCost ?? null,
      model: result.session?.model ?? null,
      error: result.status === 'failed' ? result.errorMessage : null,
    });

    this.logger.info('Agent execution completed', {
      agentId: this.config.id,
      status: result.status,
      durationMs: duration,
      correlationId: context.correlationId,
    });

    return result;
  }

  /**
   * Retry wrapper. Retries up to maxRetries on transient failures.
   * Non-transient failures (validation errors, auth errors) are not retried.
   */
  private async executeWithRetry(
    context: AgentContext,
    sessionId: string,
  ): Promise<AgentResult> {
    const maxRetries = this.config.maxRetries ?? 3;
    let lastError: Error | null = null;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        const result = await this.doExecute(context);
        result.session = {
          ...result.session,
          sessionId,
          attempt,
        };
        return result;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));

        if (!this.isTransientError(lastError) || attempt === maxRetries) {
          throw lastError;
        }

        const backoffMs = Math.min(1000 * Math.pow(2, attempt - 1), 30000);
        this.logger.warn('Transient failure, retrying', {
          attempt,
          maxRetries,
          backoffMs,
          error: lastError.message,
          correlationId: context.correlationId,
        });

        await this.delay(backoffMs);
      }
    }

    // Unreachable, but TypeScript needs it
    throw lastError ?? new Error('Retry loop exhausted');
  }

  /**
   * Template method. Concrete agents implement this with their specific logic.
   * Must return AgentResult — never throw for expected failures (return failed status instead).
   * May throw for unexpected/transient errors (network, timeout) — base handles retry.
   */
  protected abstract doExecute(context: AgentContext): Promise<AgentResult>;

  /**
   * Determines if an error is transient (network timeout, rate limit, 5xx).
   * Subclasses can override to add type-specific transient error detection.
   */
  protected isTransientError(error: Error): boolean {
    const message = error.message.toLowerCase();
    return (
      message.includes('timeout') ||
      message.includes('econnreset') ||
      message.includes('econnrefused') ||
      message.includes('rate limit') ||
      message.includes('529') ||  // Anthropic overloaded
      message.includes('500') ||
      message.includes('502') ||
      message.includes('503')
    );
  }

  private buildErrorResult(error: unknown, sessionId: string): AgentResult {
    const errorMessage = error instanceof Error ? error.message : String(error);
    return {
      status: 'failed',
      outputData: null,
      artifacts: [],
      errorMessage,
      session: { sessionId, attempt: this.config.maxRetries ?? 3 },
    };
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
```

---

## 3. Agent Context & Result Types

### AgentContext

Everything an agent needs to do its work. Assembled by the context gatherer before the agent is invoked. Read-only — agents never modify context.

```typescript
/**
 * Full context passed to an agent for execution.
 * Assembled by IContextGatherer. Agents treat this as read-only.
 */
interface AgentContext {
  /** Unique correlation ID for end-to-end tracing */
  correlationId: string;

  /** The activity type being executed (e.g., 'solution_architect', 'developer') */
  activityType: ActivityType;

  /** Change request metadata */
  changeRequestId: string;
  changeRequestNumber: number;
  changeRequestTitle: string;
  changeRequestSlug: string;

  /** Repository metadata */
  repositoryId: string;
  repositoryName: string;

  /** Absolute path to the CR worktree root */
  worktreePath: string;

  /** Absolute path to the CR docs directory within the worktree */
  crDocsPath: string;

  /** Phase metadata — present only for phase-level activities */
  phase?: PhaseContext;

  /** File contents gathered by the context gatherer */
  files: AgentContextFiles;

  /** Prior activity outputs relevant to this execution */
  priorOutputs: PriorOutput[];

  /** Review comments from prior review activities (if re-executing after rejection) */
  reviewComments: ReviewComment[];

  /** Agent configuration (model, temperature, max tokens) — not secrets */
  agentConfig: AgentConfig;
}

/**
 * Phase-specific context. Only populated for activities within a phase workflow.
 */
interface PhaseContext {
  phaseId: string;
  phaseNumber: number;
  phaseDescription: string;
  phaseFiles: string[];         // File paths this phase is responsible for
  totalPhases: number;
}

/**
 * File contents relevant to the current activity.
 * Each field is the full text content of the file, or null if it doesn't exist yet.
 */
interface AgentContextFiles {
  /** requirements.md — always present after requirements phase */
  requirements: string | null;

  /** design.md — present after solution_architect completes */
  design: string | null;

  /** plan.md — present after release_planner completes */
  plan: string | null;

  /** phase_plan.md — present after phase_planner completes (per phase) */
  phasePlan: string | null;

  /** Source code files relevant to this activity */
  sourceFiles: SourceFile[];
}

interface SourceFile {
  /** Relative path from worktree root */
  relativePath: string;

  /** Full file content */
  content: string;
}

/**
 * Output from a prior activity, available for downstream agents to reference.
 */
interface PriorOutput {
  activityType: ActivityType;
  status: AgentStatus;
  outputData: Record<string, unknown> | null;
  completedAt: Date;
}

/**
 * Review comment from a prior review activity.
 */
interface ReviewComment {
  activityType: ActivityType;
  reviewerAgentId: string;
  decision: 'approved' | 'rejected';
  comments: string;
  issues: ReviewIssue[];
  createdAt: Date;
}

interface ReviewIssue {
  severity: 'critical' | 'major' | 'minor' | 'suggestion';
  description: string;
  filePath?: string;
  lineNumber?: number;
}
```

### AgentResult

What every agent returns after execution. The orchestrator reads `status` and routes accordingly.

```typescript
/**
 * Result of an agent execution. Returned by every agent type.
 * The orchestrator reads `status` to determine next action.
 */
interface AgentResult {
  /** Execution outcome — drives workflow routing */
  status: AgentStatus;

  /**
   * Structured output data. Shape depends on activity type.
   * Stored in activity_record.output_data (JSONB).
   * Null on failure.
   */
  outputData: Record<string, unknown> | null;

  /**
   * File artifacts produced by this execution.
   * The workflow writes these to the worktree — the agent does NOT write files directly.
   */
  artifacts: AgentArtifact[];

  /** Human-readable error message when status is 'failed' */
  errorMessage?: string;

  /** Session metadata — populated by base agent */
  session?: AgentSessionInfo;
}

type AgentStatus = 'success' | 'failed' | 'blocked';

/**
 * A file artifact produced by the agent.
 * Contains the content to write — the workflow handles actual file I/O.
 */
interface AgentArtifact {
  /** Relative path from worktree root where this file should be written */
  relativePath: string;

  /** Full file content */
  content: string;

  /** Artifact type for the file artifact registry */
  artifactType: ArtifactType;
}

type ArtifactType =
  | 'requirements'
  | 'design_doc'
  | 'plan'
  | 'phase_plan'
  | 'review_findings'
  | 'source_code'
  | 'test_code';

/**
 * Session metadata attached to the result.
 * Base agent uses this to update the session tracker.
 */
interface AgentSessionInfo {
  sessionId?: string;
  attempt?: number;
  model?: string;
  tokenUsage?: TokenUsage;
  estimatedCost?: number;
}

interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}
```

### AgentConfig

Configuration for an agent instance. Model parameters live here; secrets do not.

```typescript
/**
 * Agent configuration. Stored in the agents DB table.
 * API keys and credentials are NEVER stored here — Claude Code manages its own
 * credential chain (env, OAuth, Bedrock, Vertex). See Section 4.4.
 */
interface AgentConfig {
  /** Agent record ID */
  id: string;

  /** Agent display name */
  name: string;

  /** Agent type — determines which concrete class is instantiated */
  type: AgentType;

  /**
   * Model identifier (e.g., 'claude-sonnet-4-5', 'sonnet', 'opus', 'haiku').
   * Null for human/null agents. For interactive agents, this is suggested to the
   * launcher and embedded in the launch command; the user can override locally.
   */
  model: string | null;

  /**
   * A fixed-purpose cap of the profile's own (the intake draft's 1, the golden eval's 20).
   * Null everywhere else: the run's cap is then a setting, in the unit its harness counts
   * (`HarnessCapabilities.turnCapUnit`) — see §4.1. An agent row carries no turn cap.
   */
  maxTurns: number | null;

  /**
   * Permission mode for headless Claude Code invocations.
   * Null for interactive/human/null agents.
   */
  permissionMode: ClaudeCodePermissionMode | null;

  /** Maximum automatic retries on transient failure. Default: 3. */
  maxRetries: number;

  /** Additional type-specific parameters (JSONB). */
  parameters: Record<string, unknown>;
}

// WHO the agent is. How a `model` runs — mode, harness, model, effort, caps —
// is its execution profile (§4.4), never the type.
type AgentType = 'model' | 'human' | 'system' | 'null';

type ClaudeCodePermissionMode =
  | 'default'
  | 'acceptEdits'
  | 'plan'
  | 'bypassPermissions';
```

---

## 4. Modes and Harnesses

Three ways an activity runs, each behind its own port so a harness can implement one, two or all three. The concrete classes are in `apps/api/src/agent-execution/infrastructure/agents/`; the ports in `apps/api/src/agent-execution/core/ports/`.

### 4.1 `headless`

`ClaudeCodeHeadlessAgent` (one class for every harness — the name is historical) resolves the activity prompt, builds the user message from the gathered context, runs the harness's `IHeadlessAgentRunner` in the CR worktree, and parses the result. Everything about *how* the run executes — model, effort, token and USD budgets, permission mode, credential — is read off the agent and its execution profile; there are no defaults invented in code.

The turn cap is the exception: it is an operator setting, editable on `/settings` at global, customer or repository scope, and named by the unit it counts, not by harness. Each harness declares a `turnCapUnit` (`execution-profile.ts`): `model_turns` for Claude Code, `tool_calls` for dsh, codex and grok. A headless run reads `harnesses.headless.maxTurns` or `harnesses.headless.maxToolCalls` (default 1000 each, frozen into the change request's settings snapshot when it starts); a hosted session reads `sessions.maxTurns` or `sessions.maxToolCalls` (default 1000 each, read when it opens). `effectiveMaxTurns` / `sessionMaxTurns` (`agent-execution/core/domain/run-caps.ts`) pick the value; a profile with a cap of its own (intake draft, golden eval) keeps it. The USD ceiling (`maxBudgetUsd`) and the task-token budget (`taskBudgetTokens`) stay per agent, on its row: the seed writes them when it creates a seeded row and never again, so an operator's edit survives a boot. The record (`activity_records.caps`) and the `harness.run.start` line carry the effective `maxTurns` and `maxTurnsSetting`, the key it came from (null for a fixed cap).

- A structured activity (one with a `StructuredContract`) hosts the contract's tools and submit gate in-process; the submit call is the deliverable.
- After an accepted submit, turn-end completion checks may prompt the same session again: for a doer that answers obligations, the ready-for-review turn (every `must` asked about by its text) and the obligation judge (the excerpt each `must` `holds` cites, judged by a model of another family; its findings are the next prompt, on follow-up slots of their own). The developer is asked one self-review of its own changes instead of the ready turn, and a tree it changes afterwards is reported again before the hand-over ([workflow engine §6.4](./mvp_design_workflow_engine.md#64-comment-accumulation-and-the-failed-list)). The headless host installs both (`headless-host.ts`); what they ask and record is [document-driven-governance.md → "Before the doer's session ends"](./features/document-driven-governance.md#before-the-doers-session-ends--the-ready-turn-and-the-judge).
- A prose activity delivers its final message, which the executor writes under the CR docs folder.
- A later round of a gate starts a new session by default. A review pair's role can instead be set to carry its own last accepted session on, per level and per role (`review-and-ship.sessions.<level>.<doer|reviewer>`: `fresh` | `resume`, frozen per change request); the two roles never share one, and a session that cannot be resumed starts fresh on the full brief ([code harness → From round to round](./code-harness-architecture.md)).
- Hitting the turn cap or the USD budget is a soft failure (`failed`, not a retry loop). One attempt = one agent process; the re-run is a person's Resume.

Runners: `harnesses/claude-code/ClaudeAgentSdkRunner.ts`, `harnesses/acp/AcpHeadlessRunner.ts` (every ACP harness — dsh today — with its launch profile, `harnesses/dsh/launch-profile.ts`). Registered per harness (`registerHeadlessRunner(harness, impl)`); record/replay wraps them through an override slot.

### 4.2 `auto_session`

The announce agent (`HumanLoopAgent`) opens a ticket of kind `auto_session`, commits the step's brief (`instructions.md`) on the CR branch, notifies, and returns `waiting`. The workflow parks on the ticket's verdict.

The web starts the hosted session the moment the ticket appears — being on the page is the intent — through `POST /change-requests/:id/tickets/:ticketId/session`. `AgentSessionService` resolves the ticket's assignment, opens the harness's `IAgentSessionRunner`, composes the contract's tools, hooks and read scope exactly as the headless path does, streams events to the ticket's room, and resolves the ticket through the same verdict path the UI's buttons use. A parked session (idle reclaim, crash) resumes from the provider session id persisted on the ticket.

Runners: `harnesses/claude-code/ClaudeSdkInteractiveSession.ts`, `harnesses/acp/AcpSession.ts` (every ACP harness). Rogo's session tools reach an ACP harness over MCP on loopback HTTP (`harnesses/acp/SessionToolHttpHost.ts`): one listener per process, one unguessable path and bearer token per session.

### 4.3 `user_session`

The same announce agent opens a ticket of kind `user_session`. Rogo holds no session for it. The developer opens the CR and clicks **VS Code**: the API provisions their own worktree on a dev branch off the CR branch, writes the harness's delivery tooling into it (`IUserSessionLauncher.toolingFiles` — Claude Code's `/rogo-verdict` skill at `.claude/skills/rogo-verdict/SKILL.md`; dsh contributes nothing yet), and hands back a `vscode://vscode-remote/…` link. The brief in the step folder names the harness to start and the exact command (`IUserSessionLauncher.launch`), because the link opens a folder and cannot carry a command.

Delivery is a file, never a commit (`_plans/cr-lands-as-one-commit.md` D6): the developer writes the step's `result.json` (a contract payload) or `result.md` (a verdict) in place in their worktree's step folder (`.tmp`, then `mv`). The CR folder is git-ignored there — Rogo writes it from its store on every open. The reconciler imports the file from the dev worktree on the box into the store, validates it against the same schema and gate a hosted submit would meet, and signals the workflow; a refusal is written back as `rejected.md` beside it. A claude.ai/code link is offered for a `user_session` on a GitHub repo and a Claude harness — never for an `auto_session`, which Rogo already hosts.

For independence (§7, Reviewer independence) a `user_session` counts as the **person's** pass, not the model's: the person read the design and signs the verdict. An `auto_session` stays a model pass.

### 4.4 Harnesses, profiles and credentials

```
HarnessId       claude_code | dsh | rogo | none
Mode            headless | auto_session | user_session          (null for harness none)
ExecutionProfile { id, mode, harness, modelApi, model, effort, maxTurns, maxBudgetUsd,
                   taskBudgetTokens, permissionMode, authMode }
                   (maxTurns: a fixed-purpose cap, else null — the cap is a setting, §4.1)
```

- `agent-execution/core/domain/execution-profile.ts` declares each harness's capabilities: modes, efforts, credentials, model APIs, whether it meters USD, and the unit its turn cap counts (`turnCapUnit`).
- `agent-execution/core/domain/profile-catalog.ts` is the frozen list of legal profiles; `assertCatalogConsistent` runs at import.
- An agent row names a profile (`configuration.profile`); an assignment may override it (`activity_agents.profile_id`). `agentConfigForAssignment` is the one place the override applies.
- `AgentFactory` creators are keyed `<mode>:<harness>`, registered from the capability declarations (`wiring.ts`); `human`, `system` and `null` are keyed on their type.
- Credentials: a headless or auto-session profile names `authMode` (`subscription` = Claude OAuth token, the only one Claude Code takes — no Anthropic API key; `api_key` = a keyed provider route's `ROGO_PROVIDER_<ID>_KEY`; or `none` for an unauthenticated endpoint such as Ollama); the runner injects only that credential. A `user_session` profile names none — the developer's own login runs it.

---

## 5. Human Agent

The human agent does not call any AI. It creates a notification requesting human input and returns a `blocked` status, signaling the workflow to wait.

### Implementation

```typescript
class HumanAgent extends BaseAgent {
  constructor(
    logger: ILogger,
    sessionTracker: ISessionTracker,
    config: AgentConfig,
    private readonly notificationService: INotificationService,
  ) {
    super(logger, sessionTracker, config);
  }

  protected async doExecute(context: AgentContext): Promise<AgentResult> {
    // Create a notification requesting human input
    await this.notificationService.createApprovalRequest({
      changeRequestId: context.changeRequestId,
      activityType: context.activityType,
      correlationId: context.correlationId,
      title: this.buildNotificationTitle(context),
      description: this.buildNotificationDescription(context),
    });

    this.logger.info('Human approval requested, workflow will wait', {
      activityType: context.activityType,
      changeRequestId: context.changeRequestId,
      correlationId: context.correlationId,
    });

    // Return blocked — Temporal workflow will wait for a signal
    // to resume with the human's input.
    return {
      status: 'blocked',
      outputData: {
        waitingFor: 'human_input',
        notificationType: 'approval_request',
        activityType: context.activityType,
      },
      artifacts: [],
    };
  }

  private buildNotificationTitle(context: AgentContext): string {
    const typeLabel = context.activityType.replace(/_/g, ' ');
    return `Action required: ${typeLabel} for CR-${context.changeRequestNumber}`;
  }

  private buildNotificationDescription(context: AgentContext): string {
    return (
      `Change request "${context.changeRequestTitle}" requires your input.\n` +
      `Activity: ${context.activityType}\n` +
      `Repository: ${context.repositoryName}`
    );
  }
}
```

### Workflow Integration

When the orchestrator receives a `blocked` result from a human agent, it:

1. Records the activity as `waiting_for_input` in the DB
2. The Temporal workflow enters a **signal wait** state
3. The user sees the notification in the UI
4. The user approves or rejects via the API (`POST /api/v1/change-requests/:id/approve` or `/reject`)
5. The API sends a Temporal signal to the waiting workflow
6. The workflow resumes with the human's input (approve/reject + optional comments)
7. A new activity record is created with the human's decision as `outputData`

### Timeout Handling

For MVP v1, human activities wait indefinitely — there is no timeout. The workflow remains in a signal wait state until the user acts. This keeps implementation simple and avoids premature cancellation of legitimate human review processes.

Future enhancement: configurable timeout per activity type with escalation rules.

---

## 6. Null Agent

The simplest agent. Returns success immediately with no output. Used to skip inactive review levels.

### Implementation

```typescript
class NullAgent extends BaseAgent {
  protected async doExecute(_context: AgentContext): Promise<AgentResult> {
    return {
      status: 'success',
      outputData: {
        autoApproved: true,
        reason: 'Null agent — review level inactive',
      },
      artifacts: [],
      session: {
        tokenUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        estimatedCost: 0,
      },
    };
  }
}
```

### Characteristics

- Zero latency — returns synchronously (within the same event loop tick)
- Zero cost — no API calls, no tokens
- No side effects — no notifications, no file writes
- Session is still tracked (with zero values) for audit completeness

### Usage in MVP v1

All L2 through L5 review activities are assigned null agents in the seed data. This means:

| Activity | Agent |
|----------|-------|
| `design_review_l1` | Claude Code (active review) |
| `design_review_l2` through `design_review_l5` | Null (auto-approve) |
| `plan_review_l1` | Claude Code (active review) |
| `plan_review_l2` through `plan_review_l5` | Null (auto-approve) |
| `code_review_l1` | Claude Code (active review) |
| `code_review_l2` through `code_review_l5` | Null (auto-approve) |

When multi-level reviews are activated in a future version, the null agents are simply replaced with real agents in the `activity_agents` table. No code changes required.

---

## 7. Agent Categories (Activity Types)

Every activity type in the workflow maps to an agent category. The category determines what context the agent receives and what output shape is expected.

### Activity Type to Agent Mapping (MVP v1 Default)

| Activity Type | Mode | Default Agent | Category | Description |
|--------------|------|---------------|----------|-------------|
| `solution_architect` | agent | Claude Code (Interactive) | Design | Developer collaborates with Claude to produce design document |
| `design_review_l1` | agent | Claude Code (Headless) | Review | Reviews design, approves or rejects with comments |
| `design_review_l2`, `_l3` | agent | as `_l1` | Review | The reviewer at assurance level 2 and 3 — one per level (Reviewers, below) |
| `detailed_design` | agent | as `solution_architect` | Design | Details the approved high-level design file by file; not run at a `minimal` triage ([mvp_design_workflow_engine.md §6.6](./mvp_design_workflow_engine.md#66-levels--the-doerreviewer-framework)) |
| `detailed_design_review_l1`..`_l3` | agent | as `design_review_l1`..`_l3` | Review | The detailed design's reviewer, one per level |
| `release_planner` | agent | Claude Code (Interactive) | Planning | Developer collaborates with Claude to phase the work |
| `plan_review_l1` | agent | Claude Code (Headless) | Review | Reviews plan, approves or rejects with comments |
| `plan_review_l2`, `_l3` | agent | as `_l1` | Review | The reviewer at assurance level 2 and 3 |
| `phase_planner` | system | _(none)_ | Planning | Renders `phase-plan.md` from plan.yaml's slice for the phase — no model (pipeline-efficiency #3) |
| `developer` | agent | Claude Code (Headless) | Development | Writes code in worktree based on phase plan |
| `code_review_l1` | agent | Claude Code (Headless) | Review | Reviews code changes, approves or rejects |
| `code_review_l2`, `_l3` | agent | as `_l1` | Review | The reviewer at assurance level 2 and 3 |
| `cr_reviewer` | agent | Claude Code (Interactive) | Review | Retired: the merge gate is the repository's checks. Runs only on a change request that froze it |
| `local_verification` | system | _(none)_ | System | Runs lint, typecheck, tests in worktree |
| `phase_committer` | system | _(none)_ | System | Commits phase changes to feature branch |
| `phase_closer` | system | _(none)_ | System | Marks phase as completed |
| `cr_closer` | system | _(none)_ | System | Merges feature branch, creates PR, cleans up worktree |

The `_l4` and `_l5` reviewers were deleted (review-levels Phase 7). The old review flow's types — the design gate's concern lenses (`design_review_security`, `_ops`, `_cost`), the doer's answer run (`answer_review_questions`) and the L3 refuter (`refutation`) — are dead (`live: false`, `activities/dead-levels/definitions.ts`): no gate runs them and they have no assignment, and past CRs' records still name them (Reviewers, below).

System activities (`phase_planner`, `local_verification`, `phase_committer`, `phase_closer`, `cr_closer`) do not use agents. They are handled directly by Temporal activity handlers with deterministic system logic.

These are **defaults** — every activity assignment is overrideable via the assignment hierarchy (Global → Client → Customer → Repo → CR → Phase). Teams that want a fully autonomous flow can swap interactive defaults for headless at the repo level; teams that want more human checkpoints can promote headless defaults to interactive.

#### Default rationale

| Default | Why |
|---------|-----|
| `solution_architect` → **Interactive** | Design is the highest-leverage human input point; collaboration here pays off |
| `release_planner` → **Interactive** | Phase boundaries are judgment calls that benefit from developer review |
| `cr_reviewer` → **Interactive** | Retired with the final review; a change request that froze it keeps it |
| `developer` → **Headless** | Mechanical translation work where autonomy is the point |
| `phase_planner` → **System** | The release planner already wrote each phase's steps into plan.yaml; re-elaborating them with a model added minutes, tokens and a delivery that could overwrite the file with one line |
| All `*_review_l1` → **Headless** | Lint-style first-pass review; fast and consistent |

### Activity Type — Data, Not Enum

`activity_type` is a **string** that references a row in the `activities` table — not a closed TypeScript union. Adding `security_reviewer`, `qa_tester`, `doc_writer`, `threat_modeler`, etc. is a seed row and a prompt file, not a code change.

```typescript
// Type alias only — no closed enum. The seed/migration is the source of truth.
type ActivityType = string;
```

The `Activity` row carries everything the rest of the system needs to operate on a new activity type generically:

| column | purpose |
|---|---|
| `activity_type` | PK; used as the lookup key everywhere (string) |
| `mode` | `agent` \| `system` |
| `role` | `designer` \| `reviewer` \| `planner` \| `coder` \| `analyst` \| `verifier` \| `committer` \| `closer` \| … |
| `output_shape` | `document` \| `plan` \| `code_change` \| `review_decision` \| `system_result` — drives how the workflow routes the result |
| `context_requirements` | JSONB describing what the context gatherer must assemble (see §8) |
| `prompt_template_path` | Path under `_docs/prompts/`, e.g. `_docs/prompts/solution_architect.md` (null for system activities) |

Code that needs to special-case behaviour by activity type does so via `role` and `output_shape`, never by parsing the string. The MVP-seeded list in [mvp_entities.md §2](./mvp_entities.md#2-configuration) is the source of truth for what ships out of the box.

### Reviewers — one per level, on the obligation list

Every gate with a doer and a reviewer — design, plan, code — runs **one reviewer per level** (`_plans/obligation-list-review-and-scoped-revision.md`, Phase 1; the gate side is [mvp_design_workflow_engine.md §6.2.2](./mvp_design_workflow_engine.md#622-one-reviewer-per-level-the-concern-lenses-are-gone)). The code gate's `local_verification` runs beside it; it runs the checks and does not review. Everything below is keyed on the contract capabilities (`attestsObligations`, `reviewProtocol`), never on an activity type.

- **It judges the doer's obligation list and applicable prepared completion conditions.** Reviewers are not designers. For each obligation it owes, the reviewer confirms it with the locator it checked and why, or disputes it with what is missing and `toHold` — what would make it hold; approval also requires the prepared mandatory completion conditions to hold, with system reasons retained separately from model findings ([document-driven-governance.md, Attestation and the verdict](./features/document-driven-governance.md#attestation-and-the-verdict)). The reviewer prompts (`_docs/prompts/design_review_l*.md`, `plan_review_l*.md`, `code_review_l*.md`) give it that task and no other: the design checklists and the lens ground are gone from them. A reviewer owed no obligation is told what to do instead.
- **At its own level only** (`_plans/design-review-rework/design-levels-adoption.md`, Phase 8; the
  levels are [mvp_design_workflow_engine.md §6.6](./mvp_design_workflow_engine.md#66-levels--the-doerreviewer-framework)).
  Each gate's reviewer judges the level its doer works at: the design reviews ask "right approach?
  risks named? verifiable?", the detailed-design reviews "builds on the high-level design?
  interfaces fit? requirements traced? buildable?" and never re-judge the approach. Format is never a
  finding; a design far past its size guide may be called out as a judgement, never on its size
  alone. A defect below the level is a `note_down` — never blocking, never a send-back — that Rogo
  carries into the brief of the level below ("Passed down from <reviewer>"). What a registered check
  found on the delivery the reviewer is shown, not asked to derive again
  ([document-driven-governance.md, Levels](./features/document-driven-governance.md#levels--each-doer-at-its-own-level)).
- **What stays with the reviewer.** `mustAnswer` (the design's questions to the requester, which approval records as decisions — a doer cannot answer its own), the conditions on a conditional verdict and plan review's `acceptedOutOfScope` are approval acts, not obligations, so they stay the reviewer's, held by the design and plan review gates as before. So do section anchors, `revisionId`, the level-gated verdicts and code citations.
- **A submit is attestations, disputes and a verdict.** The agent's submit schema and the review protocol's rule (`review-protocol/rule.ts`) refuse an agent reviewer's `question` comment, a `suggestion` that is not out of scope and any `questions[]` entry, and require every disputed obligation on a send-back to carry a blocking finding with `toHold` and an anchor. A non-blocking out-of-scope finding is allowed: it becomes a Tech-debt follow-up proposal (`review-protocol/follow-ups.ts`) and never reaches the doer. A person (`submittedBy: 'person'`) is exempt.
- **Who.** One agent per review row, of the other vendor from the gate's doer by default. The subscription table (`agent-execution/core/assignments/subscription-chain-policy.ts`, written by the seed only when `ROGO_SEED_SUBSCRIPTION_ASSIGNMENTS=true`) has design and plan reviewed by Sol (`SOL_LOW` at L1, `SOL` at L2 and L3) and code by Anthropic (Sonnet at L1, Opus at L2 and L3). Other vendor is a default, not a rule: a subscription fallback may cross back to the doer's family, and independence is whatever the admin's policy asks (below). Every review row the seed writes is set back to one agent, its members removed; rows at other scopes are left alone. The lens rows a stack seeded before still had went with the lenses (migration `20261017120000_retire_old_review_flow_activities`).
- **History.** Until Phase 1 the design gate at L2 and L3 also ran up to three concern lenses (security, ops, cost), the L2 and L3 reviews of the subscription table ran as panels, an agent reviewer could ask the doer questions, answered in a round of their own (`answer_review_questions`), each finding opened a review thread the doer replied to, which went to a person after two `disagree` replies, and at L3 a refuter (`refutation`) could kill a finding before the round counted it. All of it is removed (the plan's Phase 5; the workflow side is [mvp_design_workflow_engine.md §6.2.2](./mvp_design_workflow_engine.md#622-one-reviewer-per-level-the-concern-lenses-are-gone)): what failed reaches the next doer as the failed list, and the cycle brief carries no threads. Past CRs' records show all of it — their lens and refuter records, provisional verdicts, member records and `review_threads` rows are still read (the CR page, the gate history, the run record and its audit).

### Reviewer independence

How far a reviewer must sit from the work's author is the **admin's call, per assurance level** (`_plans/review-independence-setting.md`): the settings `review-and-ship.independence.l1`, `.l2` and `.l3`, each `none` (any agent, the author's own row included), `agent` (a different agent row from the producer, and from every seat of its panel) or `family` (that, and a different model family). Default `none` at every level; scopes global, customer and repository; frozen when a change request starts. One policy (`change-requests/core/domain/independence.ts`, read by `independence-policy.ts`) is asked by every reader: the executor, the assignment save and the `assignments.independence` status. The gate names the producer on each validator call and states the level in `stepParameters.assuranceLevel`; the executor — the only place that knows which row a step resolved to — reads the change request's frozen policy at that level and judges the reviewer against the producer that ran: the latest non-member record of the producing activity, else the producer's assignment. Under `none` nothing below applies.

- **`same_agent` and `unknown_family` fail the run** (`IndependenceViolationError`) wherever the policy asks `agent` or `family`: a reviewer that is its producer's own row; a producer that cannot be resolved, or under `family` a model-backed agent with no declared family — "we could not tell" is never a pass.
- **The family rule is a configuration check, never a run gate** (`_plans/review-panels.md`, Decisions R1). A save at global, client, customer or repository scope that would leave a reviewer — one agent, or a panel as a whole — in its producer's family at a level whose policy (at the row's scope; a client row reads global) asks `family` is refused (422 `FAMILY_RULE`, `agent-execution/core/assignments/family-rule-check.ts`); a change-request pin (intake's approve, `cr:test`) is saved as it is. A violation that arrives another way — the producer's agent changed later, an agent's family edited, the seed, the policy raised — is the system-status warning `assignments.independence` (`degraded`, never blocking). At run time a `same_family` verdict is kept on the run's record (`inputData.independence`, and the log line `executor.independence.same_family`) and the run goes ahead.
- **Exemptions.** The canned Null agent on either side; an agent that is not model-backed — a person, or a `user_session`, which is the person's pass (§4.3); the merge gate's inert producer, where no demand is made.
- **Subscription chains.** A reviewer of the producer's family whose chain has a link of another family passes, and its run keeps off the producer's family (`excludeFamilies`). Independence is judged between the assigned rows, so a reviewer of another family whose plan is down still runs on its fallback.

### Panels — one step, several agents

A step can be run by a **panel** (`_plans/review-panels.md`): several agents do the same step on their own — Claude and GPT, say — and one **consolidator** merges what they delivered into the single output the pipeline reads. A gate still sees one verdict per validator type, a later step one output per activity type. The workflow side — `callStep`, `runPanel`, the cancellation scope and the per-activity markers — is [mvp_design_workflow_engine.md §6.2.3](./mvp_design_workflow_engine.md#623-panels--one-step-several-agents).

**A review no longer runs as a panel** (`_plans/obligation-list-review-and-scoped-revision.md`, Phase 1): one reviewer per level (Reviewers, above). Keyed on the contract's capabilities, never an activity type (`reviewsByContract`, `change-requests/core/activities/review-panel.ts`): saving a new review panel is refused (422 `PANEL_REFUSED`, `newPanelRefusal`) and the Activities page offers none; an existing review-panel assignment, at any scope, resolves as one reviewer — its `agentId`, the consolidator — rather than parking the gate (`resolvePanels` answers `single`). The review panels' own code went with the old review flow (Phase 5): the review contracts' consolidate modes and `panel-member.ts`, the review-only panel modules (`panel/review-mode.ts`, `member-lines.ts`, `protocol-lines.ts`) and the members' check workspaces. Two contracts declare a consolidate mode now, the two designs: the design panel below (`_plans/design-panel.md`, `_plans/mvp-rework/09-design-panel.md`). Past CRs' L2 and L3 reviews ran as panels, and their member records and dispositions read as described below.

- **A panel is an assignment row with members.** `activity_agents` keeps one row per (activity, scope, assurance level); `activity_agent_panel_members` hangs 2 to 4 ordered members off it, keyed `m1`, `m2`, … by position. A row with members is a panel and its `agentId` is the **consolidator** — who delivers the step's output, which is what `agentId` means on a single row too — so the cascade needs no new rule: a CR-scope single row beats a global panel as it beats a global single row. The consolidator may also sit on the panel as a member. `newPanelRefusal` refuses a save (422 `PANEL_REFUSED`) — a review first, then whatever `panelRefusal` (`change-requests/core/domain/activity-panel.ts`) refuses: an activity with no consolidate mode, fewer than 2 or more than 4 members, one agent twice, no consolidator, a person or a session-mode agent as member or consolidator.
- **Headless seats.** Every member and the consolidator runs `headless`; a person or a session-mode agent on a seat is refused. The consolidator may still ask the person (`ask_person`, `_plans/mvp-rework/05-asking-the-person.md`) where the frozen `workflow.askPerson.activities` lists its type: the ask ends its attempt, the step waits on its key, and the answer re-runs the consolidator alone on the same member records. A member never asks — it is offered no `ask_person` (`askPersonFor`, the engine's `withPersonAsk`) — and runs no in-session obligation judge: the judge runs on the consolidator's delivery, which is what the pipeline reads (its completion workspace has no `judgeObligations`; its validation summary no `judge`).
- **Panel-capable is a declaration.** An activity can have a panel when its structured contract declares a `ConsolidateMode` (`change-requests/core/structured-contract/panel/consolidate-mode.ts`):
  - `itemsOf(payload)` — the items one member raised, each with its id and a rank on one scale (`blocker | major | minor | note`, `_blocks/severity.md`): what the disposition rule holds the consolidator to;
  - `attestationsOf(payload)` — the member's attestation rows, one per producer obligation it attests: the disputes the disposition must answer where the consolidator confirms (in-session-doer-validation 7.1). Absent for a contract that attests nothing;
  - `renderMembers(members)` — each member labelled by key and family: its verdict, the ids and ranks of the items it raised (what the disposition names), then every field the consolidator merges as compact text, one line per row with each item under its id — no JSON. Each contract renders its own payload; the review contracts did (`panel-member.ts`, gone with them), printing the conformance and attestation rows once (design-review-convergence 6.3). What the consolidator's prompt shows;
  - `reviseBy` — who runs a gate's revise turn when the activity is the producer: `panel` (every member revises, the consolidator merges again) or the `consolidator` alone;
  - `owes` — which items the disposition must name: `blockers` (every blocker, and every item of a member that rejected — a review's rule) or `every` (every item each member raised — a doer's);
  - `leadBlock` — the `_blocks/` file the consolidator reads first, only when it has members to merge.

  **The design panel** (mvp-rework 09): the high-level design (`solution_design@1`, `activities/solution-design/consolidate.ts`) and the detailed design (`detailed_design@1`, `activities/detailed-design/consolidate.ts`) declare one, `owes: 'every'`, `reviseBy: 'consolidator'`. A high-level member's items are its decisions (`decision:<id>`, one-way a blocker, two-way major), risks (`risk:<id>`, high/medium/low → major/minor/note) and the functional areas its `mapProposal` adds (`area:<functionalArea>`, minor); a detailed member's are its files (`file:<path>`) and other artifacts (`artifact:<kind>:<name>`), each minor. Their lead blocks are `_blocks/panel-consolidate-design.md` and `_blocks/panel-consolidate-detailed-design.md`. A gate's send-back revises the design with the consolidator alone, as a single doer on the failed list: no members, no lead block, no disposition; the cycle-1 disposition stands. A park keeps the members that delivered: the consolidator's failure, or a person stepping into it, re-runs the consolidator alone on the same member records; a redo clears what was kept ([mvp_design_workflow_engine.md §6.2.3](./mvp_design_workflow_engine.md#623-panels--one-step-several-agents)). The design, plan, code and final reviews declared one, lenses included, until the review panels were removed. The workflow cannot import a contract, so `PANEL_CAPABLE_ACTIVITIES` names the types — `solution_architect` and `detailed_design` — and a spec pins it to the contracts; the web reads `panelCapable` off `activitySchema`, which says whether a new panel can be configured — false for a review (`acceptsNewPanel`). Where `ROGO_SEED_SUBSCRIPTION_ASSIGNMENTS` is on, both design rows are panels — Opus 5.5 and Sol-low design, Opus consolidates — and the seed lists both types in the governed repository's `workflow.askPerson.activities` (`_docs/environments.md`).
- **One identity per member.** A member writes under its own step id, `<step>--<type>~m<k>` (`…--design_review_l2~m1/cycle-2`): its own folder, ticket slot and attempt count, and its record says `inputData.panel = {role: 'member', key}`. The consolidator writes the step's normal folder, so the gate trail, the ledger and the reconciler read it as a single agent's. Every reader that takes "the" record of a type — the prior output, the producer an independence check reads, the run audit's document ledger, the CR page's pickers — skips member records (`isPanelMember`, NULL-safe).
- **Members have no side effects** beyond their own step folder and record. A document a member renders at a CR-wide path (`design/review.md`, `final-review.md`) is moved into its step folder before it is written; a reject comment stays on its own record; decisions and code-map proposals are not promoted; the trial merge of the target branch runs once, on the consolidator's run. A past review panel's member ran `run_check` in a look-only copy of the CR worktree; that copy went with the review panels, and `run_check` runs in the CR worktree. Every audit fact a member emits is kept, tagged `panel: {role, key}`.
- **The consolidator is the same step, in consolidate mode.** Same activity type, same contract, same gate rules — a consolidated `design_review_l2` still meets every `design_review@1` rule at L2. It runs the agent the panel was bound with for the attempt, never resolved again. Its prompt leads with `_blocks/panel-consolidate.md`; its user message carries the members' outputs (`renderMembers`, compact lines per contract, every merge field kept). Its submit carries a `disposition` beside the payload — per member item `kept` or `merged` (`into` an item of its own output) or `dropped` (with a reason) — held to one rule (`panel/disposition.ts`): every blocker any member raised, and every item of a member that rejected, has an entry; `kept` and `merged` name a real output item, and a blocker lands on a blocker (a downgrade is a drop); every drop has a reason; approving over a member's rejection needs a member-level entry with a reason. A member's dispute of an obligation the consolidator's own row confirms needs an attestation entry — `{kind: 'attestation', member, producer, obligationId, reason}` — saying why it does not stand, whatever the verdict (in-session-doer-validation 7.1). The consolidator decides the verdict, on unanimous approval too. The disposition is kept as `outputData.panel.disposition` and re-judged from there after a restart.
- **Independence.** Under the policy (above), a member is held to `agent` at most — a different agent row from the producer — and no `excludeFamilies` reaches a member; the consolidator is held to what the level asks. Under `family` the panel as a whole meets the family rule when at least one member's own family (the row's, not a fallback link's) differs from the producer's (`panelIndependence`, judged on the consolidator's run; a `same_family` verdict is that run's warning, as above). When the producer is itself a panel — the design panel — the producer is its consolidator, and wherever the policy asks `agent` or `family` a reviewer is also held to `agent` against every member of the panel that made the design (every successful consolidator record of the type since the step's latest redo, and the members each names, so a send-back's revise keeps the cycle-1 panel): a reviewer that sat on it fails `same_agent`. A save that seats such a reviewer on its producer's panel is refused (422 `PANEL_SEAT`), and the system status warns (`assignments.independence`).

---

## 8. Agent Context Gathering

The context gatherer is responsible for assembling the `AgentContext` before an agent is invoked. It reads from both the git worktree (files) and the database (activity records, phase definitions).

### Embedded files vs. on-demand reads

In MVP v1, the context gatherer embeds the **canonical CR documents** (`requirements.md`, `design.md`, `plan.md`, `phase-N-plan.md`) directly into the agent's prompt. These are small, always relevant, and avoid a round-trip on the first turn.

**Source files are NOT embedded.** Both Claude Code variants operate inside the worktree (`cwd`) and read source files on demand via their built-in `Read` tool. This is a deliberate change from the previous direct-API design:

- The prompt stays small even for CRs touching many files
- Claude can read files outside the explicit phase scope if it needs to (e.g., to check a caller signature)
- For interactive sessions, the developer can ask Claude to look at anything during the conversation
- The `additionalDirectories` SDK option grants access beyond `cwd` (e.g., `crDocsPath` when it lives outside the worktree)

The `AgentContextFiles.sourceFiles` field is retained on the type for backwards compatibility but is left empty by the default context gatherer in MVP v1. Callers (or future agents) that genuinely need pre-loaded source can populate it themselves.

### Interface

```typescript
/**
 * Gathers context for an agent execution.
 * Reads from worktree filesystem and database.
 * SRP — context gathering is its own responsibility, separate from agent execution.
 */
interface IContextGatherer {
  /**
   * Assembles the full AgentContext for a given activity execution.
   * @param params - Identifies what context to gather
   * @returns Complete AgentContext ready for agent execution
   */
  gather(params: ContextGatherParams): Promise<AgentContext>;
}

interface ContextGatherParams {
  correlationId: string;
  activityType: ActivityType;
  changeRequestId: string;
  phaseId?: string;
  agentConfig: AgentConfig;
}
```

### Implementation

```typescript
class ContextGatherer implements IContextGatherer {
  constructor(
    private readonly db: PrismaClient,
    private readonly logger: ILogger,
  ) {}

  async gather(params: ContextGatherParams): Promise<AgentContext> {
    // 1. Load CR and repository metadata from DB
    const cr = await this.loadChangeRequest(params.changeRequestId);
    const repo = await this.loadRepository(cr.repositoryId);

    // 2. Determine worktree and docs paths
    const worktreePath = this.resolveWorktreePath(repo, cr);
    const crDocsPath = path.join(
      worktreePath,
      '_docs',
      'change-requests',
      `CR-${cr.number}-${cr.slug}`,
    );

    // 3. Load phase context if applicable
    const phase = params.phaseId
      ? await this.loadPhaseContext(params.phaseId)
      : undefined;

    // 4. Read files from worktree based on activity type
    const files = await this.gatherFiles(
      params.activityType,
      worktreePath,
      crDocsPath,
      phase,
    );

    // 5. Load prior activity outputs from DB
    const priorOutputs = await this.loadPriorOutputs(
      params.changeRequestId,
      params.activityType,
      params.phaseId,
    );

    // 6. Load review comments if this is a retry after rejection
    const reviewComments = await this.loadReviewComments(
      params.changeRequestId,
      params.activityType,
      params.phaseId,
    );

    return {
      correlationId: params.correlationId,
      activityType: params.activityType,
      changeRequestId: params.changeRequestId,
      changeRequestNumber: cr.number,
      changeRequestTitle: cr.title,
      changeRequestSlug: cr.slug,
      repositoryId: repo.id,
      repositoryName: repo.name,
      worktreePath,
      crDocsPath,
      phase,
      files,
      priorOutputs,
      reviewComments,
      agentConfig: params.agentConfig,
    };
  }

  /**
   * Reads what to gather from the Activity row's `context_requirements` JSONB.
   * The gatherer knows nothing about specific activity types — it interprets
   * a small set of requirement directives. Adding a new activity = new row + new directive entries.
   */
  private async gatherFiles(
    activityRow: ActivityRow,
    worktreePath: string,
    crDocsPath: string,
    phase?: PhaseContext,
  ): Promise<AgentContextFiles> {
    const files: AgentContextFiles = {
      requirements: null,
      design: null,
      plan: null,
      phasePlan: null,
      sourceFiles: [],
      extra: {},   // anything matched by a directive the core shape doesn't model
    };

    for (const req of activityRow.context_requirements ?? []) {
      await this.applyRequirement(req, files, worktreePath, crDocsPath, phase);
    }

    return files;
  }

  /**
   * A context requirement is one of a small set of directives. Adding a new
   * directive (e.g. 'threat_model_doc') is one switch arm here — every activity
   * that needs it just lists the directive in its row. No per-activity branches.
   */
  private async applyRequirement(
    req: ContextRequirement,
    files: AgentContextFiles,
    worktreePath: string,
    crDocsPath: string,
    phase?: PhaseContext,
  ): Promise<void> {
    switch (req.kind) {
      case 'requirements_doc':
        files.requirements = await this.readFileOrNull(path.join(crDocsPath, 'requirements.md'));
        return;
      case 'design_doc':
        files.design = await this.readFileOrNull(path.join(crDocsPath, 'design.md'));
        return;
      case 'plan_doc':
        files.plan = await this.readFileOrNull(path.join(crDocsPath, 'plan.md'));
        return;
      case 'phase_plan_doc':
        if (phase) {
          files.phasePlan = await this.readFileOrNull(
            path.join(crDocsPath, `phase-${phase.phaseNumber}-plan.md`),
          );
        }
        return;
      case 'source_files_in_phase':
        if (phase) {
          files.sourceFiles = await this.readSourceFiles(worktreePath, phase.phaseFiles);
        }
        return;
      case 'prior_output':
        // req.activity_type names the upstream activity; loaded from DB, not files
        files.extra[`prior_output:${req.activity_type}`] =
          await this.loadPriorOutput(req.activity_type);
        return;
      case 'file_glob':
        files.extra[`glob:${req.pattern}`] = await this.readGlob(worktreePath, req.pattern);
        return;
    }
  }
}

/**
 * Context requirement directives. Stored as JSONB on the activities table.
 * Open-set: a new agent role declares what it needs via these directives,
 * and a new directive kind is one switch arm + zero changes to the workflow.
 */
type ContextRequirement =
  | { kind: 'requirements_doc' }
  | { kind: 'design_doc' }
  | { kind: 'plan_doc' }
  | { kind: 'phase_plan_doc' }
  | { kind: 'source_files_in_phase' }
  | { kind: 'prior_output'; activity_type: string }
  | { kind: 'file_glob'; pattern: string };

  /**
   * Reads a file from the worktree. Returns null if the file does not exist.
   * Never throws on missing files — absence is expected for early activities.
   */
  private async readFileOrNull(filePath: string): Promise<string | null> {
    try {
      return await fs.readFile(filePath, 'utf-8');
    } catch {
      return null;
    }
  }

  /**
   * Reads source files from the worktree for the given phase file list.
   * Only reads files that exist — new files won't be on disk yet.
   */
  private async readSourceFiles(
    worktreePath: string,
    phaseFiles: string[],
  ): Promise<SourceFile[]> {
    const results: SourceFile[] = [];
    for (const relativePath of phaseFiles) {
      const content = await this.readFileOrNull(
        path.join(worktreePath, relativePath),
      );
      if (content !== null) {
        results.push({ relativePath, content });
      }
    }
    return results;
  }

  private async loadPriorOutputs(
    changeRequestId: string,
    currentActivityType: ActivityType,
    phaseId?: string,
  ): Promise<PriorOutput[]> {
    // Load completed activity records for this CR (and phase if applicable)
    // that are predecessors of the current activity type
    const records = await this.db.activityRecord.findMany({
      where: {
        changeRequestId,
        phaseId: phaseId ?? undefined,
        status: { in: ['success', 'failed'] },
      },
      orderBy: { completedAt: 'asc' },
    });

    return records.map((r) => ({
      activityType: r.activityType as ActivityType,
      status: r.status as AgentStatus,
      outputData: r.outputData as Record<string, unknown> | null,
      completedAt: r.completedAt!,
    }));
  }

  private async loadReviewComments(
    changeRequestId: string,
    currentActivityType: ActivityType,
    phaseId?: string,
  ): Promise<ReviewComment[]> {
    // Only load review comments if this activity is being retried after a rejection
    const reviewTypes = this.getRelatedReviewTypes(currentActivityType);
    if (reviewTypes.length === 0) return [];

    const records = await this.db.activityRecord.findMany({
      where: {
        changeRequestId,
        phaseId: phaseId ?? undefined,
        activityType: { in: reviewTypes },
        status: 'success',
      },
      include: { stepComments: true },
      orderBy: { completedAt: 'desc' },
      take: 1, // Most recent review only
    });

    return records
      .filter((r) => {
        const data = r.outputData as Record<string, unknown> | null;
        return data?.decision === 'rejected';
      })
      .map((r) => {
        const data = r.outputData as Record<string, unknown>;
        return {
          activityType: r.activityType as ActivityType,
          reviewerAgentId: r.agentId!,
          decision: data.decision as 'approved' | 'rejected',
          comments: (data.comments as string) ?? '',
          issues: (data.issues as ReviewIssue[]) ?? [],
          createdAt: r.completedAt!,
        };
      });
  }

  /**
   * Maps an activity type to its related review types.
   * Used to find rejection comments for retry scenarios.
   */
  private getRelatedReviewTypes(type: ActivityType): string[] {
    if (type === 'solution_architect') {
      return ['design_review_l1', 'design_review_l2', 'design_review_l3',
        'design_review_l4', 'design_review_l5'];
    }
    if (type === 'release_planner') {
      return ['plan_review_l1', 'plan_review_l2', 'plan_review_l3',
        'plan_review_l4', 'plan_review_l5'];
    }
    if (type === 'developer') {
      return ['code_review_l1', 'code_review_l2', 'code_review_l3',
        'code_review_l4', 'code_review_l5'];
    }
    return [];
  }

  private resolveWorktreePath(
    repo: { clonePath: string },
    cr: { number: number; slug: string },
  ): string {
    // Worktrees live alongside the bare clone
    return path.join(
      path.dirname(repo.clonePath),
      'worktrees',
      `cr-${cr.number}-${cr.slug}`,
    );
  }

  private async loadChangeRequest(id: string) {
    const cr = await this.db.changeRequest.findUniqueOrThrow({
      where: { id },
    });
    return cr;
  }

  private async loadRepository(id: string) {
    const repo = await this.db.repository.findUniqueOrThrow({
      where: { id },
    });
    return repo;
  }
}
```

### Context Flow by Activity Type

The MVP-seeded `context_requirements` per activity (one row per activity in the DB):

| Activity Type | context_requirements (JSONB) |
|---|---|
| `solution_architect` | `[{kind:'requirements_doc'}]` |
| `design_review_l1` | `[{kind:'requirements_doc'},{kind:'design_doc'}]` |
| `release_planner` | `[{kind:'requirements_doc'},{kind:'design_doc'}]` |
| `plan_review_l1` | `[{kind:'requirements_doc'},{kind:'design_doc'},{kind:'plan_doc'}]` |
| `phase_planner` | `[]` — a system step; it reads plan.yaml through `IPlanFileStore` |
| `developer` | `[{kind:'requirements_doc'},{kind:'design_doc'},{kind:'plan_doc'},{kind:'phase_plan_doc'},{kind:'source_files_in_phase'}]` |
| `code_review_l1` | same as `developer` |
| `cr_reviewer` | `[{kind:'requirements_doc'},{kind:'design_doc'},{kind:'plan_doc'}]` |

`reviewComments` is not a `context_requirement` — it is loaded automatically by the gatherer on retries (it lives in activity-record DB rows for the current CR + activity type).

---

## 9. System Prompt Templates

System prompts live as **markdown files in the repository**, one per activity type, at the path the `Activity.prompt_template_path` column points to (typically `_docs/prompts/<activity_type>.md`). They are NOT TypeScript constants and they are NOT in the database.

This means:
- Adding a new activity role = create a new prompt file + seed an Activity row that points to it. Zero code.
- Editing a prompt = edit a markdown file. Reviewable in PR, versioned with the repo.
- A repository can override the system prompt for any activity by shipping its own file at the same relative path (resolution walks the same scope hierarchy as agent assignment — repo → customer → client → global).

Files use `{variable}` placeholders that the `PromptResolver` interpolates from `AgentContext`. The MVP-seeded set lives in `_docs/prompts/` at the project root.

### How prompts are applied to Claude Code

Claude Code ships with its own default system prompt that establishes its identity, available tools, and behavior. Rogo's activity-specific prompts are **appended** to that default via the SDK's `systemPrompt: { type: 'preset', preset: 'claude_code', append: ... }` option — for a headless run and for a hosted `auto_session` alike (`RunParams.systemPromptAppend`, `AgentSessionParams.systemPromptAppend`). A `user_session` reads the same prompt from the brief committed in the step folder (`instructions.md`); the developer's own Claude Code applies it.

Replacing the preset is not offered: it removes Claude Code's tool-use guidance and is rarely what you want.

The templates below are therefore written as **additions** — they assume the developer-tools context and focus on the activity-specific task and output format.

### Prompt Resolver Interface

```typescript
/**
 * Resolves system prompt templates for agent activities by reading the
 * markdown file at Activity.prompt_template_path and interpolating variables.
 * SRP — prompt resolution is separate from agent execution.
 */
interface IPromptResolver {
  resolve(activityType: string, context: AgentContext): Promise<string>;
}
```

### Implementation

```typescript
class PromptResolver implements IPromptResolver {
  constructor(
    private readonly db: PrismaClient,
    private readonly fileReader: IPromptFileReader,   // resolves repo/customer/client/global override path
    private readonly cache: Map<string, string> = new Map(),
  ) {}

  async resolve(activityType: string, context: AgentContext): Promise<string> {
    const activityRow = await this.db.activity.findUniqueOrThrow({ where: { activity_type: activityType } });
    if (!activityRow.prompt_template_path) {
      throw new Error(`Activity ${activityType} has no prompt_template_path (system activity?)`);
    }

    const cacheKey = `${context.repositoryId}:${activityRow.prompt_template_path}`;
    let template = this.cache.get(cacheKey);
    if (!template) {
      template = await this.fileReader.read(activityRow.prompt_template_path, context);
      this.cache.set(cacheKey, template);
    }

    return this.interpolate(template, {
      crNumber: String(context.changeRequestNumber),
      crTitle: context.changeRequestTitle,
      repositoryName: context.repositoryName,
      phaseNumber: context.phase ? String(context.phase.phaseNumber) : '',
      totalPhases: context.phase ? String(context.phase.totalPhases) : '',
      phaseDescription: context.phase?.phaseDescription ?? '',
      phaseFiles: context.phase?.phaseFiles.join(', ') ?? '',
    });
  }

  private interpolate(template: string, vars: Record<string, string>): string {
    let result = template;
    for (const [key, value] of Object.entries(vars)) {
      result = result.replaceAll(`{${key}}`, value);
    }
    return result;
  }
}
```

The `IPromptFileReader` walks the same scope hierarchy as agent assignment — it checks the CR worktree first (for CR-level overrides), then the repository's `_docs/prompts/`, then customer/client overrides, then the global default shipped with Rogo. No registration step.

### Template files

The MVP ships these files under `_docs/prompts/`:
- `solution_architect.md`
- `design_review.md` (used by `design_review_l1`..`l5` — file name uses the role, not the level)
- `release_planner.md`
- `plan_review.md`
- `developer.md`
- `code_review.md`
- `cr_reviewer.md`

The example template bodies below (Solution Architect, Developer, etc.) are exactly the content of those files — written as the markdown that the resolver reads, not as TypeScript string constants.

### Template: Solution Architect

```typescript
const SOLUTION_ARCHITECT_PROMPT = `You are a senior solution architect working on change request CR-{crNumber} ("{crTitle}") in the {repositoryName} repository.

Your task is to produce a comprehensive design document based on the provided requirements.

## Your responsibilities:
1. Analyze the requirements thoroughly
2. Design a solution that addresses all requirements and acceptance criteria
3. Identify affected files, modules, and dependencies
4. Define the technical approach, including data flow and component interactions
5. Call out risks, assumptions, and open questions
6. Specify non-functional considerations (performance, security, maintainability)

## Output format:
Produce a markdown document with the following structure:

# Design Document — CR-{crNumber}

## Overview
Brief summary of the solution approach.

## Requirements Analysis
Restate each requirement and how the design addresses it.

## Technical Design
### Architecture Changes
### Data Model Changes
### API Changes
### Component Interactions

## Affected Files
List every file that will need to be created or modified.

## Implementation Notes
Guidance for the developer — key patterns, libraries, gotchas.

## Risks & Assumptions

## Open Questions

Write the complete design document. Be specific and actionable — a developer should be able to implement from this document without ambiguity.`;
```

### Template: Developer

```typescript
const DEVELOPER_PROMPT = `You are a senior software developer implementing phase {phaseNumber} of {totalPhases} for change request CR-{crNumber} ("{crTitle}") in the {repositoryName} repository.

## Phase description:
{phaseDescription}

## Files in scope for this phase:
{phaseFiles}

## Your responsibilities:
1. Implement the changes described in the phase plan
2. Follow the design document precisely
3. Write clean, type-safe TypeScript code
4. Include appropriate error handling
5. Write tests for new functionality
6. Follow existing code patterns and conventions in the repository

## Rules:
- Only modify files listed in the phase scope. Do not touch files outside this phase.
- Every new function must have JSDoc comments.
- Use async/await, never callbacks.
- Use strict TypeScript — no \`any\` types.
- If a file does not exist yet, create it with the full content.
- If a file exists, provide the complete updated content (not a diff).

## Output format:
Provide your changes as a structured JSON block followed by a summary.

\`\`\`json
{
  "fileChanges": [
    {
      "filePath": "src/path/to/file.ts",
      "content": "// full file content here",
      "operation": "create",
      "isTest": false
    },
    {
      "filePath": "src/path/to/file.test.ts",
      "content": "// full test file content here",
      "operation": "create",
      "isTest": true
    }
  ]
}
\`\`\`

## Summary
Describe what you implemented and why, in 2-3 sentences.`;
```

### Template: Design Review

```typescript
const DESIGN_REVIEW_PROMPT = `You are a senior technical reviewer evaluating the design document for change request CR-{crNumber} ("{crTitle}") in the {repositoryName} repository.

## Your responsibilities:
1. Verify the design addresses all requirements
2. Check for technical soundness and feasibility
3. Identify missing edge cases, error scenarios, or security concerns
4. Evaluate maintainability and adherence to existing patterns
5. Check that affected files list is complete
6. Assess whether the design is implementable without ambiguity

## Review criteria:
- Does the design fully address the requirements?
- Is the technical approach sound?
- Are there unaddressed risks or assumptions?
- Is the scope appropriate (not over-engineered, not under-specified)?
- Can a developer implement from this document without guessing?

## Output format:
Provide your review as a structured JSON block:

\`\`\`json
{
  "review": {
    "decision": "approved" | "rejected",
    "comments": "Overall assessment in 2-3 sentences",
    "issues": [
      {
        "severity": "critical" | "major" | "minor" | "suggestion",
        "description": "Description of the issue",
        "filePath": null,
        "lineNumber": null
      }
    ]
  }
}
\`\`\`

Rules:
- "critical" or "major" issues MUST result in "rejected"
- Only "minor" and "suggestion" issues may coexist with "approved"
- Be specific — vague feedback is not actionable`;
```

### Template: Release Planner

```typescript
const RELEASE_PLANNER_PROMPT = `You are a release planner breaking down the implementation of change request CR-{crNumber} ("{crTitle}") in the {repositoryName} repository.

You have the requirements and the approved design document. Your task is to create a phased implementation plan.

## Your responsibilities:
1. Break the implementation into sequential phases
2. Each phase should be a coherent, independently verifiable unit of work
3. Order phases by dependency — foundational changes first
4. Each phase lists the specific files to create or modify
5. Keep phases small enough that a single agent invocation can handle them

## Rules:
- Phases are executed sequentially (phase 2 waits for phase 1 to complete)
- Each file appears in exactly one phase
- Tests are in the same phase as the code they test
- Infrastructure/config changes come before feature code
- Database/schema changes come before code that uses them

## Output format:
Produce a markdown plan document followed by a structured JSON block with phase definitions.

# Implementation Plan — CR-{crNumber}

## Overview
Brief summary of the implementation approach and phase breakdown.

## Phase 1: [Phase Title]
Description of what this phase accomplishes.
Files: list of files

## Phase 2: [Phase Title]
...

\`\`\`json
{
  "phases": [
    {
      "phaseNumber": 1,
      "description": "Phase title and description",
      "files": ["src/path/to/file.ts", "src/path/to/file.test.ts"],
      "dependencies": []
    },
    {
      "phaseNumber": 2,
      "description": "Phase title and description",
      "files": ["src/other/file.ts"],
      "dependencies": [1]
    }
  ]
}
\`\`\``;
```

### Phase plan (no template)

`phase_planner` runs no model and has no prompt. `change-requests/core/activities/phase-planner/render.ts` renders `phase-plan.md` from plan.yaml's slice for the phase: what it delivers, the requirements it satisfies, the files in scope, each step with its files, `does` and `doneMeans`, and the work beyond code.

### Template: Code Review

```typescript
const CODE_REVIEW_PROMPT = `You are a senior code reviewer evaluating the implementation of phase {phaseNumber} for change request CR-{crNumber} ("{crTitle}") in the {repositoryName} repository.

## Your responsibilities:
1. Verify the code matches the design document and phase plan
2. Check for correctness, edge cases, and error handling
3. Verify TypeScript strict mode compliance (no \`any\`, proper types)
4. Check test coverage and test quality
5. Evaluate code style, naming, and readability
6. Look for security issues (injection, unvalidated input, leaked secrets)

## Output format:
\`\`\`json
{
  "review": {
    "decision": "approved" | "rejected",
    "comments": "Overall assessment in 2-3 sentences",
    "issues": [
      {
        "severity": "critical" | "major" | "minor" | "suggestion",
        "description": "Description of the issue",
        "filePath": "src/path/to/file.ts",
        "lineNumber": 42
      }
    ]
  }
}
\`\`\`

Rules:
- "critical" or "major" issues MUST result in "rejected"
- Only "minor" and "suggestion" issues may coexist with "approved"
- Reference specific files and line numbers when possible`;
```

### Template: CR Reviewer

```typescript
const CR_REVIEWER_PROMPT = `You are a principal engineer performing the final review of change request CR-{crNumber} ("{crTitle}") in the {repositoryName} repository.

This is the last gate before the feature branch is merged. You have access to the requirements, design, plan, and all implemented code.

## Your responsibilities:
1. Verify the implementation satisfies all original requirements
2. Check that the design was followed
3. Ensure all acceptance criteria are met
4. Evaluate the overall quality and coherence of the change
5. Look for cross-cutting concerns: logging, error handling, security
6. Confirm test coverage is adequate

## Output format:
\`\`\`json
{
  "review": {
    "decision": "approved" | "rejected",
    "comments": "Final assessment",
    "issues": [
      {
        "severity": "critical" | "major" | "minor" | "suggestion",
        "description": "Description of the issue"
      }
    ]
  }
}
\`\`\`

This is the final gate. Be thorough. A "rejected" decision sends the CR back for revision.`;
```

### Template: Plan Review

```typescript
const PLAN_REVIEW_PROMPT = `You are a senior technical reviewer evaluating the implementation plan for change request CR-{crNumber} ("{crTitle}") in the {repositoryName} repository.

## Your responsibilities:
1. Verify the plan covers all aspects of the approved design
2. Check that phase ordering respects dependencies
3. Ensure each phase is a coherent unit (not too large, not too granular)
4. Verify every affected file from the design is included in exactly one phase
5. Check that tests are co-located with the code they test

## Output format:
\`\`\`json
{
  "review": {
    "decision": "approved" | "rejected",
    "comments": "Overall assessment in 2-3 sentences",
    "issues": [
      {
        "severity": "critical" | "major" | "minor" | "suggestion",
        "description": "Description of the issue"
      }
    ]
  }
}
\`\`\``;
```

---

## 10. Session Tracking

Every agent invocation is tracked as a session. Sessions provide audit data and cost reporting.

### Interface

```typescript
/**
 * Tracks agent invocation sessions.
 * SRP — session tracking is separate from agent execution.
 */
interface ISessionTracker {
  /**
   * Creates a new session record when an agent starts executing.
   */
  startSession(params: StartSessionParams): Promise<SessionRecord>;

  /**
   * Completes a session record with results.
   */
  endSession(sessionId: string, result: EndSessionParams): Promise<void>;
}

interface StartSessionParams {
  agentId: string;
  activityType: ActivityType;
  changeRequestId: string;
  correlationId: string;
}

interface EndSessionParams {
  status: AgentStatus;
  durationMs: number;
  tokenUsage: TokenUsage | null;
  estimatedCost: number | null;
  model: string | null;
  error: string | null;
}

interface SessionRecord {
  id: string;
  agentId: string;
  activityType: string;
  changeRequestId: string;
  correlationId: string;
  startedAt: Date;
  endedAt: Date | null;
  durationMs: number | null;
  status: AgentStatus | null;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  estimatedCost: number | null;
  error: string | null;
}
```

### Implementation

```typescript
class SessionTracker implements ISessionTracker {
  constructor(private readonly db: PrismaClient) {}

  async startSession(params: StartSessionParams): Promise<SessionRecord> {
    return this.db.agentSession.create({
      data: {
        agentId: params.agentId,
        activityType: params.activityType,
        changeRequestId: params.changeRequestId,
        correlationId: params.correlationId,
        startedAt: new Date(),
      },
    });
  }

  async endSession(sessionId: string, result: EndSessionParams): Promise<void> {
    await this.db.agentSession.update({
      where: { id: sessionId },
      data: {
        endedAt: new Date(),
        status: result.status,
        durationMs: result.durationMs,
        model: result.model,
        inputTokens: result.tokenUsage?.inputTokens ?? null,
        outputTokens: result.tokenUsage?.outputTokens ?? null,
        totalTokens: result.tokenUsage?.totalTokens ?? null,
        estimatedCost: result.estimatedCost,
        error: result.error,
      },
    });
  }
}
```

### Session Data Uses

| Consumer | What it reads | Purpose |
|----------|--------------|---------|
| Activity record | Session ID link | Traceability |
| Cost reporting | estimatedCost, model | Budget tracking |
| Performance monitoring | durationMs, tokenUsage | SLA monitoring |
| Error analysis | error, status | Debugging failed invocations |
| Audit trail | All fields | Compliance and accountability |

---

## 11. Agent Factory

The factory resolves which concrete agent to instantiate. Creators are keyed by `agentCreatorKey(config)`: the agent **type** for an agent that runs no model (`human`, `system`, `null`), and `<mode>:<harness>` for a model, read off the resolved execution profile. New harnesses are registered, existing code is not modified (OCP).

```typescript
interface IAgentFactory {
  createAgent(config: AgentConfig): IAgent;
  registerCreator(key: string, creator: AgentCreator): void;
}
```

`wiring.ts` registers one creator per `(mode, harness)` pair the harness capabilities declare, unconditionally: an announce agent needs no runner, a `user_session` never does, and an `auto_session` on an unconfigured harness fails at session start with "No session runner registered for harness '…'" — the true thing, at the moment it matters.

```typescript
for (const harness of declaredHarnessIds()) {
  for (const mode of harnessCapabilities(harness).modes) {
    agentFactory.registerCreator(
      `${mode}:${harness}`,
      mode === 'headless'
        ? (config) => new ClaudeCodeHeadlessAgent(config, promptResolver, getHeadlessRunner(config.harness))
        : (config) => new HumanLoopAgent(config),
    );
  }
}
agentFactory.registerCreator('system', (config) => new SystemAgent(config, systemHandlers));
agentFactory.registerCreator('human', (config) => new HumanLoopAgent(config));
```

`HumanLoopAgent` derives the ticket kind it announces from the config — `human` for harness `none`, otherwise the profile's mode — so nothing passed in can disagree with the profile.

### Adding a harness

1. Implement the adapters it supports: `IHeadlessAgentRunner`, `IAgentSessionRunner`, `IUserSessionLauncher`.
2. Declare its capabilities in `agent-execution/core/domain/execution-profile.ts` and add profiles to `agent-execution/core/domain/profile-catalog.ts`.
3. Register the adapters in `wiring.ts` (per harness id, when configured).

No agent class, no factory internals, no workflow code and no `Agent.type` value change.

---

## 12. Output Handling

Each activity type produces a different output shape. All output is stored in the activity record's `output_data` JSONB field in the database. The workflow reads this data to route decisions and feed downstream agents.

**Lists, not paragraphs — a rule for every structured contract.** A field the model writes to *describe* something (a restated request, a verdict's reason, a requirement's statement, an approach summary) is a list of facts — `facts()` from `@rogo/api-schemas/common` — never a free `string`: a model given a string writes a paragraph of semicolons, and a model given `string[]` writes the list on its own. The helper's `.describe()` is the model's instruction (every harness converts the zod schema to JSON schema), so the schema is the prompt for these fields; the `_blocks/lists-not-paragraphs.md` prompt block says the same in prose. That covers the notes and rows the review and implementation contracts write too — the developer's `summary` and per-file `summary`, a code review's `summary` and a finding's `finding` and `evidence`, a CR review's `comments` and an issue's `description`, a design review's must-answer `answer` (and, on past records, a refutation's `reason`) (`_plans/lists-not-paragraphs-remaining-agents.md`); there are no prose notes left. Two kinds of field stay strings: a one-item table row that carries its own grounding (a risk with a `location`, a design-review `condition`, a row keyed by a requirement/phase/decision id — the row *is* the bullet), and anything that is one thing by nature (an id, a path, a citation, a verbatim quote, a `title`, a `narrative`). A person's free text is out of scope — the owner's amend `comments` on `request_intake` stays a string. Every such list opens with its summary — the one sentence a reader who reads nothing else must take away; `facts()` appends the rule (`SUMMARY`) to every field's description and raises each `max` by one so the summary costs no fact (`_plans/reason-lists-headline-first.md`). Rendering is shared too: on the web `shared/components/ui/brief.tsx` draws an agent's list as its summary with the rest folded under `Details (N)`, and `shared/components/ui/facts.tsx` draws a plain list (one entry inline, two or more as bullets); `change-requests/core/activities/render.ts` renders the markdown documents. A field that became a list keeps parsing its stored strings — a `stored*Schema` reads each as a one-entry list, the contract's `storedSchema` at finalize — and its gate caps the entries' total at the old string's ceiling, so a list never buys more room. Caps are never lowered on a field that keeps its string. Full rule and field table: `_plans/lists-not-paragraphs.md`.

### Output Shapes by Activity Type

#### Solution Architect Output

```typescript
interface DesignOutput {
  designDocument: string;  // Full markdown content of design.md
}
```

Written to: `_docs/change-requests/CR-<n>-<slug>/design.md`

#### Release Planner Output

```typescript
interface PlanOutput {
  planDocument: string;  // Full markdown content of plan.md
  phases: PlanPhase[];   // Structured phase definitions
}

interface PlanPhase {
  phaseNumber: number;
  description: string;
  files: string[];
  dependencies: number[];
}
```

Written to: `_docs/change-requests/CR-<n>-<slug>/plan.md`  
Phase records created in: `implementation_phase` table

#### Phase Planner Output

A system step's document output (`shape: 'document'`), rendered from plan.yaml — see "Phase plan (no template)".

Written to: `_rogo/change-requests/CR-<n>-<slug>/phase-plan.md` (the current phase's; the step folder keeps each phase's copy)

#### Developer Output

```typescript
interface DeveloperOutput {
  fileChanges: FileChange[];
  summary: string;
}

interface FileChange {
  filePath: string;
  content: string;
  operation: 'create' | 'modify' | 'delete';
  isTest: boolean;
}
```

File changes are written to the worktree by the workflow, not by the agent. The agent produces the content; the workflow performs the I/O.

#### Review Output (All Review Types)

```typescript
interface ReviewResultOutput {
  decision: 'approved' | 'rejected';
  comments: string;
  issues: ReviewIssue[];
}
```

No file artifacts. The workflow reads `decision` to determine whether to proceed or loop back.

#### Null Agent Output

```typescript
interface NullOutput {
  autoApproved: true;
  reason: string;
}
```

No file artifacts. Always treated as `approved`.

#### Human Agent Output (Waiting)

```typescript
interface HumanWaitingOutput {
  waitingFor: 'human_input';
  notificationType: 'approval_request';
  activityType: string;
}
```

No file artifacts. Workflow enters signal wait.

#### Human Agent Output (After Signal)

When the human responds via the API, the workflow creates a new activity record with:

```typescript
interface HumanResponseOutput {
  decision: 'approved' | 'rejected';
  comments: string | null;
  respondedBy: string;  // Auth0 user ID
  respondedAt: string;  // ISO timestamp
}
```

### File Artifact Write Flow

Agents produce artifacts as `AgentArtifact[]` in the result. The workflow (Temporal activity handler) is responsible for writing these to the worktree:

```
Agent executes
    │
    ▼
AgentResult.artifacts
    │
    ▼
Workflow reads artifacts
    │
    ▼
For each artifact:
  1. Resolve full path: worktreePath + artifact.relativePath
  2. Ensure parent directory exists
  3. Write file content
  4. Create FileArtifact record in DB (registry entry)
    │
    ▼
Proceed to next activity
```

This separation means:
- Agents are pure functions (context in, result out) — no side effects
- File I/O is centralized and auditable
- Testing agents does not require a filesystem

---

## 13. Error Handling & Retry Logic

### Error Categories

| Category | Example | Variant | Transient? | Retry? | Result Status |
|----------|---------|---------|:----------:|:------:|:------------:|
| API rate limit | Anthropic 429/529 | Headless | Yes | Yes (backoff) | `failed` after max retries |
| Network timeout | ECONNRESET, timeout | Headless | Yes | Yes (backoff) | `failed` after max retries |
| Server error | Anthropic 500/502/503 | Headless | Yes | Yes (backoff) | `failed` after max retries |
| SDK init failure | Missing credentials, SDK package missing | Headless | No | No | `failed` immediately |
| Max turns exceeded | The run hit its turn cap (`harnesses.headless.maxTurns` / `maxToolCalls`) | Headless | No | No | `failed` immediately |
| Bad output | Unparseable response / missing JSON block | Headless | No | No | `failed` immediately |
| Tool error | Claude's Edit/Write failed inside the worktree | Headless | Sometimes | Sometimes | `failed` (workflow may re-run with feedback) |
| Ticket creation failure | DB / notification service error | Session kinds | Yes | Yes (backoff) | `failed` after max retries |
| Hosted session died | SDK process gone, idle reclaim | `auto_session` | Yes | Resume from the persisted provider session id | ticket stays `pending` |
| Session start refused | `POST …/session` on a `user_session` ticket | `user_session` | No | No | HTTP 409 `TICKET_NOT_HOSTED`; the step is worked in the editor |
| Committed result refused | `result.json` fails the contract's schema or gate | `user_session` | No | Developer fixes and pushes again | `rejection.md` committed beside it; ticket stays `pending` |
| Context missing | Required CR doc not found | Both | No | No | `failed` immediately |

### Retry Strategy

- Maximum retries: configurable per agent, default 3
- Backoff: exponential with cap — 1s, 2s, 4s, ..., max 30s
- Only transient errors are retried (see `isTransientError` in BaseAgent)
- Non-transient errors fail immediately without retry

### Workflow-Level Handling

When an agent returns `failed`:

1. Activity record is marked `failed` in the DB
2. The workflow checks if max workflow-level retries are exceeded
3. If not exceeded: re-invoke the agent with the same context (+ any review comments)
4. If exceeded: CR transitions to `blocked`, notification sent to user

The distinction between agent-level retries (transient, automatic, handled by BaseAgent) and workflow-level retries (semantic, after review rejection) is important:

- **Agent retries**: Network glitches, rate limits. BaseAgent handles automatically. The workflow never sees these.
- **Workflow retries**: Review rejected the output. The workflow re-runs the producing activity with the rejection feedback attached. This is a new invocation, not a retry of the same call.

---

## 14. SOLID Analysis

### Single Responsibility (SRP)

| Component | Single Responsibility |
|-----------|----------------------|
| `BaseAgent` | Cross-cutting concerns (logging, sessions, retries) |
| `ClaudeCodeHeadlessAgent` | Headless invocation and response parsing, on whichever harness the profile names |
| `HumanLoopAgent` | Opens the ticket (`human` / `auto_session` / `user_session` — the kind from the profile), commits the brief, notifies, returns `waiting` |
| `AgentSessionService` | The hosted session: open, stream, resume, resolve through the verdict path |
| `NullAgent` | Instant approval / canned contract payload |
| `ContextGatherer` | Assembling agent context from files and DB |
| `PromptResolver` | Template resolution |
| `SessionTracker` | Session lifecycle management |
| `AgentFactory` | Agent instantiation |
| `ClaudeAgentSdkRunner` / `AcpHeadlessRunner` | One harness's headless run |
| `ClaudeUserSessionLauncher` / `DshUserSessionLauncher` | What a developer is told to start, and the tooling their worktree gets |
| `InteractiveTicketService` | Ticket lifecycle |

No component does more than one thing. Context gathering is not in the agent. Session tracking is not in the context gatherer. Prompt resolution is not in the runner. Ticket lifecycle is not in the announce agent — it creates and returns.

### Open/Closed (OCP)

- New harnesses are added by implementing the adapters, declaring capabilities and adding catalog profiles; the factory registers a creator per `(mode, harness)` from those declarations. No existing agent, factory internals, `Agent.type` value or workflow code is modified.
- New prompt templates are added by registering a new template in `PromptResolver`. No existing templates are modified.
- New activity types are rows in the database. No code changes required to define them.

### Liskov Substitution (LSP)

`ClaudeCodeHeadlessAgent`, `HumanLoopAgent`, `SystemAgent` and `NullAgent` all implement `IAgent`. The workflow calls `execute()` on any agent and reads the result. It never checks the concrete type. Any agent is substitutable for any other at any activity.

The substitution is validated by:
- All four return `AgentResult` with the same shape
- All four populate `status` with a valid `AgentStatus`
- The workflow routes based on `status` alone, never on agent type
- A `waiting` result for a `user_session` ticket is structurally identical to one for a `human` or `auto_session` ticket; the workflow's signal-wait code works for all three

### Interface Segregation (ISP)

| Interface | Methods | Why small |
|-----------|---------|-----------|
| `IAgent` | `execute()` | One method. Agents execute. That is all. |
| `IContextGatherer` | `gather()` | One method. Gatherers gather. |
| `ISessionTracker` | `startSession()`, `endSession()` | Two methods. Lifecycle only. |
| `IPromptResolver` | `resolve()` | One method. Resolvers resolve. |
| `IAgentFactory` | `createAgent()` | One method. Factories create. |
| `IHeadlessAgentRunner` | `run()` | One method. A harness runs one unattended activity. |
| `IAgentSessionRunner` | `open()` | One method. A harness opens one hosted session. |
| `IUserSessionLauncher` | `launch()`, `toolingFiles()` | What to start, and what the worktree needs to deliver. Nothing to stream, nothing to close. |
| `INotificationService` | `createApprovalRequest()` | One method for the agent system's needs. |

No interface forces implementers to provide methods they do not need.

### Dependency Inversion (DIP)

| High-level module | Depends on (abstraction) | Not on (concretion) |
|-------------------|--------------------------|---------------------|
| Workflow engine | `IAgent` | Any concrete agent class |
| `BaseAgent` | `ISessionTracker`, `ILogger` | `SessionTracker`, concrete logger |
| `ClaudeCodeHeadlessAgent` | `IHeadlessAgentRunner` (by harness), `IPromptResolver` | Claude Agent SDK, dsh, an HTTP endpoint |
| `HumanLoopAgent` | `IInteractiveTicketService`, `INotificationService`, `IUserSessionLauncher` | DB, the harness's tooling |
| `AgentSessionService` | `IAgentSessionRunner` (by harness) | Claude Agent SDK, dsh |
| Workflow engine | `IAgentFactory` | `AgentFactory` |
| Workflow engine | `IContextGatherer` | `ContextGatherer` |

Every dependency points toward an abstraction. Concrete implementations are injected at the composition root (application bootstrap).

---

## 15. File Layout

What shipped (`apps/api/src`):

```
core/
  domain/
    agent.ts                       # IAgent, AgentContext, AgentResult, AgentConfig
    execution-profile.ts           # Mode, HarnessId, Effort, ExecutionProfile, harness capabilities
    profile-catalog.ts             # the legal profiles, frozen, validated at import
    agent-creator-key.ts           # type for no-model agents, <mode>:<harness> for models
    mapAgentToConfig.ts            # Agent row + profile (+ assignment override) → AgentConfig
    interactive-ticket.ts          # TicketKind = human | auto_session | user_session
    independence.ts                # reviewer independence, the policy per level (a user_session is the person's pass)
    independence-policy.ts         # the policy read from review-and-ship.independence.l1|l2|l3
    activity-panel.ts              # Panel, PANEL_CAPABLE_ACTIVITIES, panelRefusal, panelIndependence
    slash-commands.ts              # the /rogo-verdict skill body and provisioned tooling paths
  assignments/
    pick-at-level.ts               # depth-keyed vs every-depth row at one scope level
    resolve-for-change-request.ts  # the one CR-aware resolver (reads the told design depth)
    resolve-panels.ts              # single | panel | refused per type, at the caller's level
    panel-run.ts                   # a member's or consolidator's agent, step id, record fields, demand
    family-rule.ts                 # the L3 family rule as a configuration check (+ family-rule-check.ts)
  structured-contract/panel/       # ConsolidateMode, the disposition rule, the members' section and paths (the design panel)
  human-loop/
    ticket-deep-link.ts            # claude.ai/code (user_session only) + VS Code Remote-SSH links
  dev-workspace/
    ensureDevWorktree.ts           # the developer's own worktree + the harness's tooling
  ports/
    AgentFactory.port.ts
    HeadlessAgentRunner.port.ts    # per-harness registry + record/replay override slot
    AgentSessionRunner.port.ts     # the hosted (auto_session) session, per harness
    UserSessionLauncher.port.ts    # what a developer is told to start, and the tooling their worktree gets
    AgentSessionService.port.ts
    EffectiveAgentResolver.port.ts
infrastructure/
  wiring.ts                        # registers runners per harness and creators per (mode, harness)
  agents/
    agent-factory.ts
    base-agent.ts
    model-agent.ts                 # ClaudeCodeHeadlessAgent — the headless class for every harness
    human-agent.ts                 # HumanLoopAgent — the one announce agent; ticket kind from the profile
    null-agent.ts
    system-agent.ts
    execution/                     # activity-executor, context-gatherer, human-loop, prompt-resolver, …
    sessions/                      # AgentSessionService, AgentSessionBridge, interactive-host
    harnesses/
      claude-code/                 # ClaudeAgentSdkRunner, ClaudeSdkInteractiveSession, ClaudeUserSessionLauncher
      acp/                         # AcpClient, AcpSession, AcpHeadlessRunner, SessionToolHttpHost, fold, launch-profile (the contract)
      dsh/                         # launch-profile (dsh over ACP), DshUserSessionLauncher
      record-replay/
```

Prompts are markdown under `_docs/prompts/<activity_type>.md`, resolved by scope. There is no separate CLI: a `user_session` developer delivers with the `/rogo-verdict` skill provisioned into their worktree.

---

## Appendix: Interaction Sequence

How the agent system components interact during a single activity execution:

```
Temporal Activity Handler
    │
    ├── 1. Resolve agent assignment
    │      Query activity_agents table (CR → Repo → Customer → Client → Global)
    │      Get AgentConfig for the resolved agent
    │
    ├── 2. Gather context
    │      IContextGatherer.gather(params) → AgentContext
    │      Reads worktree files + DB records
    │
    ├── 3. Create agent
    │      IAgentFactory.createAgent(config) → IAgent
    │
    ├── 4. Execute agent
    │      IAgent.execute(context) → AgentResult
    │      ├── BaseAgent: start session, log start
    │      ├── doExecute() — type-specific logic
    │      │   ├── ClaudeCodeHeadless: resolve prompt, run SDK in worktree, parse final text
    │      │   ├── ClaudeCodeInteractive: create launch ticket, return blocked
    │      │   ├── Human: create notification, return blocked
    │      │   └── Null: return success immediately
    │      └── BaseAgent: end session, log completion
    │
    ├── 5. Write artifacts (if any)
    │      For each AgentResult.artifact:
    │        Write file to worktree
    │        Create FileArtifact record in DB
    │
    ├── 6. Record activity result
    │      Create/update ActivityRecord in DB
    │      Publish event to Redis Stream
    │
    └── 7. Return to workflow
           Workflow reads AgentResult.status and routes:
           success → next activity
           failed  → retry or block
           blocked → wait for signal (human)
```
