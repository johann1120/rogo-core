import { getSessionTracker } from '../../core/ports/SessionTracker.port.js';
import type { BudgetHostOptions } from './harnesses/claude-code/budget-continuation.js';
import { aggregateContinuationRuns } from './harnesses/claude-code/continuation-accounting.js';
import { priceRun } from './pricing/price-run.js';
// Real AI agent (Phase 7). Resolves the activity prompt, builds a user
// message from the gathered context, invokes Claude Code in the worktree via
// IHeadlessAgentRunner, and parses the result into AgentResult. BaseAgent owns
// session tracking + retry; this class only implements doExecute (LSP — it is
// substitutable for NullAgent behind IAgent).

import { EFFORT_RUNGS } from '@rogo/api-schemas';
import {
  completionHandoffReason,
  completionParkOf,
} from '../../../change-requests/core/doer-reviewer/completion-routing.js';
import { toldAssuranceLevel } from '../../../change-requests/core/domain/assurance-level.js';
import { findPersonAskService } from '../../../change-requests/core/human-loop/asks/PersonAskService.js';
import { getActivityHeartbeat } from '../../../change-requests/core/ports/ActivityHeartbeat.port.js';
import { getArtifactPersister } from '../../../change-requests/core/ports/ArtifactPersister.port.js';
import type {
  IPromptResolver,
  PromptResolution,
} from '../../../change-requests/core/ports/PromptResolver.port.js';
import type { EngineOutcome } from '../../../change-requests/core/structured-contract/index.js';
import {
  DEVELOPER_TOOLS,
  READ_ONLY_DISALLOWED_TOOLS,
} from '../../../change-requests/core/structured-contract/index.js';
import { completionWorkspaceFor } from '../../../change-requests/infrastructure/agents/execution/completion-workspace.js';
import { runContractActivity } from '../../../change-requests/infrastructure/agents/execution/contract-run.js';
import {
  PROMPT_SECTION_BUDGET_BYTES,
  type PromptSection,
  parseByRole,
  SECTION_SEPARATOR,
  userMessageSections,
} from '../../../change-requests/infrastructure/agents/execution/output-parsers.js';
import {
  NO_PROGRESS_MARKS,
  type ProgressMarks,
} from '../../../change-requests/infrastructure/agents/execution/progress-mark.js';
import { hoistTouchedAreas } from '../../../change-requests/infrastructure/agents/execution/touched-areas-hoist.js';
import { env } from '../../../env.js';
import { getLogger } from '../../../logger.js';
import { resolveLinks } from '../../../models/infrastructure/agents/subscriptions/links.js';
import { defaultHeadlessRunCaps } from '../../../platform/core/domain/settings/headless-limits.js';
import { shortDigest } from '../../../shared/core/domain/content-digest.js';
import type {
  AgentConfig,
  AgentContext,
  AgentResult,
  AgentSessionInfo,
  PromptBytes,
} from '../../core/domain/agent.js';
import type { ProfileAuthMode } from '../../core/domain/execution-profile.js';
import { harnessCapabilities } from '../../core/domain/execution-profile.js';
import { effectiveMaxTurns, maxTurnsSettingOf } from '../../core/domain/run-caps.js';
import type {
  IHeadlessAgentRunner,
  RunDecisionContext,
  RunParams,
  RunResult,
  SubscriptionAttempt,
  SubscriptionRunContext,
  SubscriptionRunLink,
} from '../../core/ports/HeadlessAgentRunner.port.js';
import { findHostedSessionStore } from '../../core/ports/HostedSessionStore.port.js';
import { getSessionLeaseStore } from '../../core/ports/SessionLease.port.js';
import { BaseAgent, recordFailedAttempt, stampSessionLink } from './base-agent.js';
import { createHeadlessHost } from './harnesses/claude-code/headless-host.js';
import { HeadlessSessionDriver } from './sessions/HeadlessSessionDriver.js';
import { InMemoryHostedSessionStore } from './sessions/InMemoryHostedSessionStore.js';

// The built-in tools a code-writing agent needs. It lives in `core/` now
// (`structured-contract/write-tools.ts`) because the developer's structured
// contract declares the same surface, and `core/` may not import
// infrastructure. Re-exported here so every existing import site is unchanged.
export { DEVELOPER_TOOLS } from '../../../change-requests/core/structured-contract/index.js';

// The runner's `softDeadlineAt`, when the attempt's deadline is known and the
// margin is still ahead — a run that starts inside it would be told to submit
// before it has read anything. A margin of 0 is "no nudge": no soft deadline
// at all, rather than one at the hard deadline the run never reaches.
function softDeadline(
  deadlineAt: number | undefined,
  marginMs: number,
): { softDeadlineAt?: number } {
  if (deadlineAt === undefined || marginMs === 0) return {};
  const at = deadlineAt - marginMs;
  return at > Date.now() ? { softDeadlineAt: at } : {};
}

// The anchors a process with no store wired keeps (a spec): in memory, as the hosted sessions'
// host does. The api and the worker wire the Prisma store.
const unwiredAnchors = new InMemoryHostedSessionStore();

// Each headless run with a seat is a drive of the seat's session (01-session-resume, step 8).
const sessionDriver = new HeadlessSessionDriver({
  anchors: () => findHostedSessionStore() ?? unwiredAnchors,
  leases: () => getSessionLeaseStore(),
  logger: getLogger(),
});

export class ClaudeCodeHeadlessAgent extends BaseAgent {
  // Resolved once at construction (fail-fast). A headless agent must declare
  // its credential; a null authMode throws here rather than after a wasted
  // session + retries — or, worse, letting a harness pick one silently.
  //
  // WHICH credentials are legal is the HARNESS's business, not this class's:
  // 'none' is valid for a local endpoint and invalid for Claude Code, and the
  // runner is the layer that knows. This class carries the declared value
  // through unchanged; `ClaudeAgentSdkRunner` rejects the ones it cannot honour.
  private readonly authMode: ProfileAuthMode;

  constructor(
    config: AgentConfig,
    private readonly prompts: IPromptResolver,
    private readonly runner: IHeadlessAgentRunner,
    // Moves the record's `last_progress_at` on the run's progress events
    // (detailed-design-stage3.md, 6a). The composition root passes the real
    // one; without it nothing is marked.
    private readonly progress: ProgressMarks = NO_PROGRESS_MARKS,
  ) {
    super(config);
    if (config.authMode === null) {
      throw new Error(
        `Agent "${config.name}" (${config.type}) has no authMode configured; ` +
          'set "authMode" on its execution profile.',
      );
    }
    this.authMode = config.authMode;
  }

  // Everything about HOW this run executes, read off the agent's execution
  // profile (execution-profiles Phase 2). Its own method so `doExecute` reads
  // as the run it performs rather than the config it unpacks.
  private resolveRunConfig(context: AgentContext) {
    // The catalog guarantees a `headless` profile names a model. The turn cap is
    // the change request's frozen setting in the unit this harness counts, or the
    // profile's own fixed cap (_plans/agent-run-caps-as-settings.md 2.1); a
    // legacy context with no caps reads the registry defaults, as the soft
    // deadline does. No invented number: a null result is refused below.
    const { model } = this.config;
    const maxTurns = effectiveMaxTurns(this.config, context.caps ?? defaultHeadlessRunCaps());
    if (model === null || maxTurns === null) {
      throw new Error(
        `Agent "${this.config.name}" (${this.config.harness}) names ` +
          `${model === null ? 'no model' : 'no maxTurns'} — a headless run needs both.`,
      );
    }
    return {
      model,
      maxTurns,
      // No fallback ceiling: a profile that names no budget runs unbudgeted,
      // visibly, rather than against a number invented here.
      maxBudgetUsd: this.config.maxBudgetUsd ?? undefined,
      // Told to the model rather than enforced against it (Phase 5.2). When a
      // profile sets one, THIS is the limit that binds and `maxTurns` is only
      // the outer net; when it does not, maxTurns is the whole story.
      taskBudgetTokens: this.config.taskBudgetTokens ?? undefined,
      // Absent = the SDK's own prompting behaviour. Every headless profile in
      // the catalog names one — but the field is nullable for the modes that do
      // not, and inventing 'bypassPermissions' for a profile that deliberately
      // left it unset would hand an unattended run more authority than it was
      // configured with.
      permissionMode: (this.config.permissionMode ?? undefined) as RunPermissionMode | undefined,
      // How hard the model thinks. TWO sources, one documented precedence and
      // no guessing: the AGENT names the baseline (its own `effort` column,
      // picked by the operator on the agents page), and a step that TOLD this
      // run it is an L3 one RAISES it to at least `xhigh` (review-levels Phase
      // 6 — effort is raised there and nowhere else, because L3 is the only
      // level with a refutation stage able to absorb the extra candidates).
      // Raises, never replaces: an agent deliberately configured at `max` is
      // not quietly stepped down to `xhigh` because the step is an L3 one.
      // Absent from both = the harness's own default.
      effort: effortForRun(this.config.effort, context.stepParameters),
      // The agent's fallback chain (D7); the runner fails over along it.
      ...(this.config.fallbackEntryIds.length > 0 && {
        fallbackEntryIds: this.config.fallbackEntryIds,
      }),
      settingSources: ['project'] as RunSettingSource[],
      // The built-in surface a coding agent actually needs: read the repo,
      // search it, edit it, run the toolchain, follow a plan. Broad is not
      // unlimited — this runs at `bypassPermissions`, so anything loaded here
      // executes with no prompt. Naming the set means a tool the SDK ships
      // tomorrow (ProposeSkills, SendFeedback, ClaudeDesign, RefreshMcpTools, …)
      // is not silently handed to an agent running unattended in a worktree.
      tools: DEVELOPER_TOOLS,
    };
  }

  // The run's subscription context (subscription-fallback D4–D9): the lease
  // holder, the agent's fallback links resolved for this run, the families an
  // L3 review must keep away from, the attempt's deadline, the worktree's
  // restore for a writing run, the worktree's copy for a look-only run on a
  // `checked` link (codex-look-only-steps.md), and where a failed-over attempt
  // is filed.
  //
  // `family` follows the run onto the link a failover moves it to — what the
  // obligation judge must differ from at the next turn end.
  private subscriptionContext(context: AgentContext, family?: RunFamily): SubscriptionRunContext {
    const { links, unresolved } = resolveLinks(
      this.config.subscriptionFallbacks ?? [],
      context.stepParameters,
      context.caps ?? defaultHeadlessRunCaps(),
    );
    const excluded = context.excludeFamilies ?? [];
    return {
      holder: context.activityRecordId,
      ...(links.length > 0 && { links }),
      ...(unresolved.length > 0 && { unresolved }),
      ...(excluded.length > 0 && { excludeFamilies: excluded }),
      ...(context.deadlineAt !== undefined && { deadlineAt: context.deadlineAt }),
      ...(context.restoreWorkspace !== undefined && {
        restoreWorkspace: context.restoreWorkspace,
      }),
      ...(context.lookOnlyCopy !== undefined && { lookOnlyCopy: context.lookOnlyCopy }),
      onAttemptEnded: (attempt) => {
        family?.failedOver(attempt, links);
        return recordFailedAttempt(this.config, context, attempt);
      },
      // The open session row names the subscription the chosen link's spend counts against
      // (tokens-and-cost-everywhere 6.1): at the first lease, and again on each failover.
      ...(context.agentSessionId !== undefined && {
        onLinkChosen: (link) => stampSessionLink(context.agentSessionId ?? '', link),
      }),
    };
  }

  // The link a chained run ran on, onto its record's execution (D9): what a
  // later L3 check compares, and what the Execution tab names. Best-effort.
  private async recordLinkRan(context: AgentContext, run: RunResult): Promise<void> {
    const ran = run.subscription;
    if (ran === undefined) return;
    await getArtifactPersister()
      .recordExecution(context.activityRecordId, {
        agentId: this.config.id,
        mode: this.config.mode,
        harness: ran.harness,
        model: ran.model,
        effort: ran.effort ?? null,
        family: ran.family,
        link: ran.link,
      })
      .catch((error: unknown) => {
        getLogger().warn({ err: error }, 'agent.record_execution.failed');
      });
  }

  // A run with a seat drives the seat's session: it resumes what an interruption left, under the
  // session lease (_plans/mvp-rework/01-session-resume.md, Decisions 1-3). A run with none is one
  // shot, as it always was.
  private drivenRunner(context: AgentContext): IHeadlessAgentRunner {
    if (context.seat === undefined) return this.runner;
    return sessionDriver.runner(this.runner, {
      seat: context.seat,
      agentId: this.config.id,
      harness: this.config.harness,
      activityRecordId: context.activityRecordId,
      ...(context.continuation !== undefined && { continuation: context.continuation }),
      ...(context.rounds !== undefined && { rounds: context.rounds }),
    });
  }

  private budgetHostOptions(context: AgentContext): BudgetHostOptions | undefined {
    if (context.budgetContinuations === undefined) return undefined;
    return {
      context: context.budgetContinuations,
      deadlineAt: context.deadlineAt ?? 0,
      agentSessionId: context.agentSessionId ?? '',
      ...(context.captureContinuationBaseline === undefined
        ? {}
        : { captureBaseline: context.captureContinuationBaseline }),
      repairSegment: async (
        agentSessionId: string,
        reports: readonly Record<string, unknown>[],
      ): Promise<void> => {
        const tracker = getSessionTracker();
        if (tracker.repairContinuationSession === undefined)
          throw new Error('Exact continuation session repair is not wired');
        const runs = reports.flatMap((report) =>
          report['run'] === null ? [] : [report['run'] as RunResult],
        );
        const aggregate = aggregateContinuationRuns(runs);
        await tracker.repairContinuationSession(agentSessionId, context.activityRecordId, {
          usage: aggregate?.usage ?? null,
          knownCostUsd: aggregate?.totalCostUsd ?? null,
          segments: reports,
        });
      },
      priceSegment: async (run: RunResult): Promise<RunResult> => {
        const priced = await priceRun({
          requests: run.requests,
          harnessCost: run.totalCostUsd,
          route: run.provider ?? null,
          authMode: this.authMode,
          ...(context.signal === undefined ? {} : { signal: context.signal }),
          log: getLogger(),
        });
        return priced === null
          ? run
          : { ...run, requests: priced.requests, totalCostUsd: priced.costUsd };
      },
    };
  }

  protected async doExecute(context: AgentContext): Promise<AgentResult> {
    const {
      model,
      maxTurns,
      maxBudgetUsd,
      taskBudgetTokens,
      permissionMode,
      effort,
      settingSources,
      tools,
    } = this.resolveRunConfig(context);

    const promptMeta = await this.prompts.resolveWithMeta(context.activityType, context);
    const systemPromptAppend = promptMeta.text;
    // Sections first, then the message they join into — so the breakdown is
    // measured on the exact strings that get sent, not on a second rendering
    // that could drift (cr-test-pipeline-latency Phase 2).
    const sections = userMessageSections(context);
    const prompt = sections.map((s) => s.text).join(SECTION_SEPARATOR);
    const promptBytes = measurePromptBytes(sections, prompt, systemPromptAppend);
    getLogger().info({ activityType: context.activityType, ...promptBytes }, 'agent.prompt.size');
    warnOversizedSections(context, promptBytes);

    // G2 — fingerprint the (model, maxTurns, permissionMode, settingSources)
    // tuple alongside the prompt hash so a run is attributable to its exact
    // instruction + config version.
    const configHash = `sha256:${shortDigest(
      JSON.stringify({
        model,
        maxTurns,
        maxBudgetUsd,
        taskBudgetTokens,
        permissionMode,
        settingSources,
        tools,
        effort,
      }),
      12,
    )}`;

    const runner = this.drivenRunner(context);

    const markProgress = this.progress.forRecord(context.activityRecordId);
    const family = runFamilyOf(context.modelFamily ?? null);
    const baseParams = {
      prompt,
      cwd: context.worktreePath,
      systemPromptAppend,
      model,
      maxTurns,
      maxTurnsSetting: maxTurnsSettingOf(this.config),
      ...(effort !== undefined && { effort }),
      ...(maxBudgetUsd !== undefined && { maxBudgetUsd }),
      ...(taskBudgetTokens !== undefined && { taskBudgetTokens }),
      ...(permissionMode !== undefined && { permissionMode }),
      tools,
      authMode: this.authMode,
      // A change request's step (claude-api-key-per-use, 3.3).
      apiKeyUse: 'cr_work' as const,
      additionalDirectories: [context.crDocsDir],
      settingSources,
      ...(context.correlationId ? { correlationId: context.correlationId } : {}),
      // Every turn and tool call: the heartbeat keeps the Temporal activity
      // alive; the mark records that the model is doing something.
      onProgress: (evt: { turn: number; kind: string }) => {
        getActivityHeartbeat().beat({ turn: evt.turn, kind: evt.kind });
        markProgress();
      },
      // Activity cancellation → the runner kills the subprocess (Phase 5).
      ...(context.signal !== undefined && { signal: context.signal }),
      ...softDeadline(
        context.deadlineAt,
        context.caps?.softDeadlineMarginMs ?? defaultHeadlessRunCaps().softDeadlineMarginMs,
      ),
      // The change request's frozen upstream-retry cap (step-execution-limits
      // 3.4), read by the ACP harnesses. Legacy contexts take the registry default.
      maxUpstreamRetries:
        context.caps?.maxUpstreamRetries ?? defaultHeadlessRunCaps().maxUpstreamRetries,
      // What the subscription gate needs (subscription-fallback D4–D9); every
      // other runner ignores it.
      subscription: this.subscriptionContext(context, family),
      // What the run's shadow decisions are about (jev pilots 6.1): the guard
      // on its tool calls, the provider-error check at a turn end.
      decisionContext: decisionContextOf(context),
      ...(context.attempt !== undefined && { attempt: context.attempt }),
      // The run's thread a person watches, and a person stepping in (04-join-any-session).
      ...stepInHooksOf(context),
    };

    // Structured path (design-stage machinery §1.5): the activity's contract
    // hosts the tools + submit gate, and the SUBMIT CALL is the deliverable —
    // no prose is parsed. Branching on this DATA, never on the activityType
    // string (P7-D3). `null` keeps the legacy prose path byte-for-byte.
    if (context.structuredContract !== null) {
      // The refused-submit and follow-up caps go to the host, which sets them
      // on every run it makes (step-execution-limits 3.3); without caps it
      // keeps its own.
      const host = createHeadlessHost(
        runner,
        baseParams,
        { logger: getLogger(), captureContent: env.CAPTURE_AGENT_CONTENT },
        completionWorkspaceFor(context),
        context.caps,
        this.budgetHostOptions(context),
      );
      const outcome = await runContractActivity(context, host, this.config.id, {
        toolResultChars: harnessCapabilities(this.config.harness).toolResultChars,
      });
      await this.recordLinkRan(context, host.lastRun());
      const session = sessionInfo(
        host.lastRun(),
        promptMeta,
        configHash,
        withOutputSchema(promptBytes, host.outputSchemaBytes()),
      );
      if (!outcome.delivered && outcome.reason === 'asked' && outcome.asked !== undefined) {
        return await askedResult(context, outcome.asked.askId, host.lastRun().sessionId, session);
      }
      if (!outcome.delivered) return undeliveredResult(context, outcome, session);
      return (
        retainedCompletionResult(outcome, session) ?? {
          status: 'success',
          outputData: outcome.output,
          artifacts: outcome.artifacts,
          session,
        }
      );
    }

    // Prose path — a document producer (the phase planner is the one left on
    // it) delivers its FINAL MESSAGE; the executor writes that under the CR
    // docs folder (output-parsers). It never changes the tree, so it runs
    // with the read-only denial every analysis contract declares. With the
    // developer surface alone it also had Write, and one planner run wrote
    // `phase-plan.md` to the worktree ROOT beside the canonical copy; the
    // phase committer's whole-tree commit then shipped the stray file in the
    // PR (cr:test CR-7, dsh-plugin-harness Phase 4).
    const result = await runner.run({
      ...baseParams,
      disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
    });

    await this.recordLinkRan(context, result);
    const session = sessionInfo(result, promptMeta, configHash, promptBytes);
    return result.stopReason === 'stepped_in'
      ? steppedInResult(context, result.finalText, session)
      : await this.proseResult(context, result, session, maxBudgetUsd);
  }

  // The prose path's result, from a run that was not stepped into.
  private async proseResult(
    context: AgentContext,
    result: RunResult,
    session: AgentSessionInfo,
    maxBudgetUsd: number | undefined,
  ): Promise<AgentResult> {
    // Hitting the turn cap is a soft failure, not a transient error — return
    // `failed` so the step/gate retry path handles it rather than BaseAgent's
    // backoff loop (P7-D8).
    if (result.stopReason === 'max_turns' || result.stopReason === 'budget') {
      const capped =
        result.stopReason === 'budget'
          ? // Either harness reaches it: a USD ceiling (Claude Code's own, or
            // dsh's live budget on a metered provider) or dsh's token cap.
            `The run hit a budget cap (spend or tokens; maxBudgetUsd ${String(maxBudgetUsd)}) before finishing`
          : 'The run hit maxTurns before finishing';
      return {
        status: 'failed',
        outputData: {
          shape: 'raw',
          summary: capped,
          rawOutput: result.finalText,
          reason: result.stopReason,
        },
        artifacts: [],
        errorMessage: capped,
        session,
      };
    }

    // `touchedAreas` + the level the touched code earns, hoisted onto a
    // coder's output before it becomes a durable step result (review-levels
    // Phase 2). A no-op for every other shape.
    const parsed = await hoistTouchedAreas(context, parseByRole(context, result.finalText));
    // Phase 4.3 — a run that took the deprecated fenced-```json path says so.
    // No live activity should reach it: `developer` and `cr_reviewer` moved to
    // submit tools, leaving only the dead levels declaring those shapes. If
    // this ever fires for a live activityType, an activity was moved back onto
    // prose by accident, and the parser cannot reject-and-retry.
    if (parsed.legacyFence === true) {
      getLogger().warn(
        { activityType: context.activityType, outputShape: context.activityOutputShape },
        'agent.output.legacy_fence',
      );
    }
    return {
      status: parsed.status,
      outputData: parsed.outputData,
      artifacts: parsed.artifacts,
      ...(parsed.errorMessage !== undefined && { errorMessage: parsed.errorMessage }),
      session,
    };
  }
}

/** The report was recorded, but the existing workflow park must receive its owning action. */
export function retainedCompletionResult(
  outcome: Extract<EngineOutcome, { delivered: true }>,
  session?: AgentSessionInfo,
): AgentResult | null {
  const handoff = outcome.completionHandoff;
  if (handoff === undefined) return null;
  return {
    status: 'blocked',
    outputData: outcome.output,
    artifacts: outcome.artifacts,
    parkOutcome: completionParkOf(handoff),
    errorMessage: completionHandoffReason(handoff),
    ...(session !== undefined && { session }),
  };
}

// What a person watching or stepping into the run reaches it through (04-join-any-session).
function stepInHooksOf(context: AgentContext): Pick<RunParams, 'onEvent' | 'intervention'> {
  return {
    ...(context.onEvent !== undefined && { onEvent: context.onEvent }),
    ...(context.intervention !== undefined && { intervention: context.intervention }),
  };
}

// The run delivered nothing. No submit call means no deliverable — a `failed` result with raw
// diagnostics, so the step/gate retry path handles it rather than BaseAgent's backoff loop
// (P7-D8), as the prose max_turns branch does — unless a person stepped in (04).
function undeliveredResult(
  context: AgentContext,
  outcome: Extract<Awaited<ReturnType<typeof runContractActivity>>, { delivered: false }>,
  session: AgentSessionInfo,
): AgentResult {
  if (outcome.reason === 'stepped_in') {
    return steppedInResult(context, outcome.diagnostics, session);
  }
  return {
    status: 'budgetContinuationStop' in outcome ? 'blocked' : 'failed',
    ...(outcome.reason === 'gate_defect' && {
      parkOutcome: { kind: 'failure' as const, reason: 'gate_defect' as const },
    }),
    ...('budgetContinuationStop' in outcome
      ? { budgetContinuationStop: outcome.budgetContinuationStop }
      : {}),
    outputData: {
      shape: 'raw',
      summary: outcome.message,
      rawOutput: outcome.diagnostics,
      reason: outcome.reason,
    },
    artifacts: [],
    errorMessage: outcome.message,
    session,
  };
}

// The run asked the person and ended its attempt there (_plans/mvp-rework/05-asking-the-person.md):
// the ask's ticket opened on the step's slot, and a `waiting` result naming it — the workflow
// waits for the answer on the slot's step key, then runs the step again with it. No output: the
// asking record keeps its draft, which the re-run picks up. No notification (notifications stay
// frozen): the watch's `cr.signal.needs_you` and the page say it waits.
async function askedResult(
  context: AgentContext,
  askId: string,
  sessionId: string,
  session: AgentSessionInfo,
): Promise<AgentResult> {
  const asks = findPersonAskService();
  if (asks === undefined) throw new Error('ask_person: the person ask service is not wired');
  const opened = await asks.open({
    context,
    askId,
    sessionId: sessionId === '' ? null : sessionId,
  });
  return {
    status: 'waiting',
    waiting: { ticketId: opened.ticketId, slot: opened.slot, ask: { askId } },
    outputData: null,
    artifacts: [],
    session,
  };
}

// A person stepped in and the run stopped at a boundary (04-join-any-session): `blocked`, naming the
// step-in, with nothing delivered — the executor closes the record `stepped_in` and the workflow
// parks the step `stepped_in`. Not a failure: no failure class, no harness error.
function steppedInResult(
  context: AgentContext,
  diagnostics: string,
  session: AgentSessionInfo,
): AgentResult {
  return {
    status: 'blocked',
    steppedIn: {
      stepInId: context.intervention?.stepIn()?.stepInId ?? '',
      by: context.intervention?.stepIn()?.by ?? '',
    },
    outputData: {
      shape: 'raw',
      summary: 'A person stepped in; the run stopped at a boundary.',
      rawOutput: diagnostics,
      reason: 'stepped_in',
    },
    artifacts: [],
    session,
  };
}

// The run's decision context (jev pilots 6.1), from what the activity already
// carries: no read here. The customer and client are left to the decision,
// which resolves the change request's scope only once it has a route to ask.
function decisionContextOf(context: AgentContext): RunDecisionContext {
  return {
    runKey: context.activityRecordId,
    activityRecordId: context.activityRecordId,
    activityType: context.activityType,
    phaseGoal: context.phase?.description ?? null,
    changeRequestId: context.changeRequestId,
    repositoryId: context.repositoryId,
    customerId: null,
    clientId: null,
  };
}

// The agent's configured effort, raised to `xhigh` for an L3 run. L3 only:
// every other level, and every run outside a level-selecting gate, uses the
// agent's own effort — or, when it names none, the harness's own default
// rather than a number this codebase invented.
function effortForRun(
  configured: NonNullable<RunParams['effort']> | null,
  stepParameters: Record<string, unknown>,
): RunParams['effort'] | undefined {
  if (toldAssuranceLevel(stepParameters) !== 3) return configured ?? undefined;
  if (configured === null) return 'xhigh';
  return EFFORT_RUNGS.indexOf(configured) > EFFORT_RUNGS.indexOf('xhigh') ? configured : 'xhigh';
}

type RunPermissionMode = 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions';
type RunSettingSource = 'user' | 'project' | 'local';

// Bytes per named section, plus the two totals. The section bytes deliberately
// exclude the separators between them; `userMessage` includes them, so the two
// do not foot exactly and are not meant to. The output schema is not here: the
// host appends it later and measures it there, and `withOutputSchema` adds it.
function measurePromptBytes(
  sections: PromptSection[],
  userMessage: string,
  systemPrompt: string,
): PromptBytes {
  const bySection: Record<string, number> = {};
  for (const s of sections) {
    // Two blocks can share a name only if a future section is emitted twice;
    // summing rather than overwriting keeps the total honest if that happens.
    bySection[s.name] = (bySection[s.name] ?? 0) + Buffer.byteLength(s.text, 'utf8');
  }
  return {
    userMessage: Buffer.byteLength(userMessage, 'utf8'),
    systemPrompt: Buffer.byteLength(systemPrompt, 'utf8'),
    sections: bySection,
  };
}

// The output-schema block the headless host appended to the system prompt,
// measured where it was appended (`HeadlessHost.outputSchemaBytes`). Absent
// when no run was sent one — the prose path, or an already-submitted draft.
function withOutputSchema(promptBytes: PromptBytes, outputSchema: number | undefined): PromptBytes {
  return outputSchema === undefined ? promptBytes : { ...promptBytes, outputSchema };
}

// One `warn` per run that sent a section over budget, naming each one. The
// `info` line above carries every size; this is the line that gets read.
function warnOversizedSections(context: AgentContext, promptBytes: PromptBytes): void {
  const over = Object.entries(promptBytes.sections).filter(
    ([, bytes]) => bytes > PROMPT_SECTION_BUDGET_BYTES,
  );
  if (over.length === 0) return;
  getLogger().warn(
    {
      activityType: context.activityType,
      budgetBytes: PROMPT_SECTION_BUDGET_BYTES,
      sections: Object.fromEntries(over),
    },
    'agent.prompt.section_over_budget',
  );
}

// The model family the doer runs on as its run goes (in-session-doer-validation 5.3): the
// agent's own, then — after a failover — the family of the link the chain moves to next. The best
// known at a turn end: which link actually ran is known only once the run returns
// (`recordLinkRan`), and the subscription gate may still pass over the next link (a cooldown).
// Null once the chain names a link whose family it cannot say — no judge is then independent.
interface RunFamily {
  current(): string | null;
  failedOver(attempt: SubscriptionAttempt, links: readonly SubscriptionRunLink[]): void;
}

function runFamilyOf(main: string | null): RunFamily {
  let family = main;
  return {
    current: () => family,
    failedOver: (attempt, links) => {
      family = links.find((link) => link.index > attempt.link)?.family ?? null;
    },
  };
}

function sessionInfo(
  result: RunResult,
  promptMeta: PromptResolution,
  configHash: string,
  promptBytes: PromptBytes,
): AgentSessionInfo {
  return {
    model: result.model,
    ...(result.segmentAccounting === true ? { segmentAccounting: true as const } : {}),
    tokenUsage: result.usage,
    // `null` travels: the harness says "billed, amount unknown" and the row
    // stores NULL. `?? 0` here would claim the run was free.
    estimatedCost: result.totalCostUsd,
    ...(result.answeredModel !== undefined && { answeredModel: result.answeredModel }),
    ...(result.provider !== undefined && { provider: result.provider }),
    ...(result.modelEntryId !== undefined && { modelEntryId: result.modelEntryId }),
    ...(result.presetVersion !== undefined && { presetVersion: result.presetVersion }),
    transcript: result.transcript,
    turns: result.turns,
    ...(result.requests !== undefined && { requests: result.requests }),
    ...(result.sessionPath !== undefined && { sessionPath: result.sessionPath }),
    ...(result.sessionId !== '' && { providerSessionId: result.sessionId }),
    ...(result.transcriptFiles !== undefined && { transcriptFiles: result.transcriptFiles }),
    promptHash: promptMeta.promptHash,
    configHash,
    templateSha: promptMeta.templateSha,
    resolvedPromptText: promptMeta.text,
    promptBytes,
    ...(result.followUps !== undefined && { followUps: result.followUps }),
    ...(result.upstreamRetries !== undefined && { upstreamRetries: result.upstreamRetries }),
    ...(result.followUpChecks !== undefined && { followUpChecks: [...result.followUpChecks] }),
    stopReason: result.stopReason,
    numTurns: result.numTurns,
    ...(result.subscription !== undefined && {
      harness: result.subscription.harness,
      subscription: result.subscription,
    }),
  };
}
