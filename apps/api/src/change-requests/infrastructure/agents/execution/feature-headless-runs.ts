// A feature's headless run (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e): the agent's harness run once through the same headless host a
// CR's structured activity uses, or the Null agent's canned payload, and the
// run recorded under the feature's owner the way `FeatureRunRecorder` records
// a hosted session — its session row, turns and model requests, priced.

import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';
import type {
  AgentConfig,
  HeadlessRunCaps,
} from '../../../../agent-execution/core/domain/agent.js';
import { mapAgentToConfig } from '../../../../agent-execution/core/domain/mapAgentToConfig.js';
import {
  effectiveMaxTurns,
  maxTurnsSettingOf,
} from '../../../../agent-execution/core/domain/run-caps.js';
import { fastForRun } from '../../../../agent-execution/core/domain/run-effort.js';
import { getAgentService } from '../../../../agent-execution/core/ports/AgentService.port.js';
import {
  getHeadlessRunner,
  type RunParams,
  type SubscriptionAttempt,
  type SubscriptionRunContext,
} from '../../../../agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { getSessionTracker } from '../../../../agent-execution/core/ports/SessionTracker.port.js';
import { createHeadlessHost } from '../../../../agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import { priceRun } from '../../../../agent-execution/infrastructure/agents/pricing/price-run.js';
import { recordAgentTrace } from '../../../../agent-execution/infrastructure/agents/trace/recordAgentTrace.js';
import { env } from '../../../../env.js';
import { sessionSubscriptionOf } from '../../../../models/core/domain/subscriptions/session-subscription.js';
import { resolveLinks } from '../../../../models/infrastructure/agents/subscriptions/links.js';
import { frozenValue } from '../../../../platform/core/domain/settings/frozen.js';
import { headlessRunCapsOf } from '../../../../platform/core/domain/settings/headless-limits.js';
import type { SettingScope } from '../../../../platform/core/domain/settings/setting.js';
import { getSettings } from '../../../../platform/core/ports/Settings.port.js';
import { getActivityHeartbeat } from '../../../core/ports/ActivityHeartbeat.port.js';
import type {
  FeatureHeadlessRun,
  FeatureHeadlessRunInput,
  FeatureHeadlessRuns,
} from '../../../core/ports/FeatureHeadlessRuns.port.js';
import { createNullHost } from '../../../core/structured-contract/index.js';

export class AgentFeatureHeadlessRuns implements FeatureHeadlessRuns {
  constructor(private readonly logger: Logger) {}

  // The agent's subscription chain for a feature's run, as a CR step's is built
  // (`model-agent.ts`), under the feature's owner (run-analysis-service 6.1): a
  // failed-over attempt is filed as its own session row of that owner.
  private subscriptionOf(
    config: AgentConfig,
    input: FeatureHeadlessRunInput,
    caps: HeadlessRunCaps,
  ): SubscriptionRunContext {
    const { links, unresolved } = resolveLinks(config.subscriptionFallbacks ?? [], caps);
    const shape = input.subscription ?? {};
    return {
      holder: `${input.owner.feature}:${input.owner.id}`,
      ...(links.length > 0 && { links }),
      ...(unresolved.length > 0 && { unresolved }),
      ...(shape.excludeFamilies !== undefined && { excludeFamilies: shape.excludeFamilies }),
      ...(shape.deadlineAt !== undefined && { deadlineAt: shape.deadlineAt }),
      ...(shape.lookOnlyCopy !== undefined && { lookOnlyCopy: shape.lookOnlyCopy }),
      ...(shape.leaseKind !== undefined && { leaseKind: shape.leaseKind }),
      ...(shape.slotWaitMs !== undefined && { slotWaitMs: shape.slotWaitMs }),
      onAttemptEnded: (attempt) => this.recordFailedAttempt(input, attempt, config.authMode),
    };
  }

  // One attempt that failed over: its own session row under the owner, and its
  // turns, as a CR step's failed-over attempt is filed (`base-agent.ts`).
  private async recordFailedAttempt(
    input: FeatureHeadlessRunInput,
    attempt: SubscriptionAttempt,
    authMode: AgentConfig['authMode'],
  ): Promise<void> {
    const tracker = getSessionTracker();
    const { owner } = input;
    // The invocation's auth mode, which every link of the chain runs on (CR-17), and the
    // attempt's own link's subscription (tokens-and-cost-everywhere 6.1).
    const { id } = await tracker.startSession({
      agentId: input.agentId,
      owner,
      authMode,
      subscriptionId: sessionSubscriptionOf({ authMode, harness: attempt.harness }),
    });
    const partial = attempt.partial;
    await tracker.endSession(id, {
      status: 'failed',
      durationMs: attempt.durationMs,
      model: attempt.model,
      provider: null,
      modelEntryId: null,
      harness: attempt.harness,
      errorMessage: errorMessage(attempt.error),
      subscription: {
        link: attempt.link,
        harness: attempt.harness,
        model: attempt.model,
        errorClass: attempt.errorClass,
        failedOver: true,
      },
      tokenUsage: partial?.usage ?? null,
      estimatedCost: partial?.totalCostUsd ?? null,
      ...(partial !== null && partial.sessionId !== '' && { providerSessionId: partial.sessionId }),
      ...(partial?.transcriptFiles !== undefined && { transcriptFiles: partial.transcriptFiles }),
    });
    if (partial === null) return;
    await recordAgentTrace({
      agentSessionId: id,
      owner,
      correlationId: input.correlationId,
      turns: partial.turns,
      ...(partial.requests !== undefined && { requests: partial.requests }),
      modelEntryId: null,
      harness: attempt.harness,
      model: attempt.model,
      captureContent: env.CAPTURE_AGENT_CONTENT,
      audit: {
        worktreePath: input.workspace.cwd,
        additionalDirectories: input.workspace.readOnlyDirs,
      },
    });
  }

  async open(input: FeatureHeadlessRunInput): Promise<FeatureHeadlessRun> {
    const agent = await getAgentService().findById(input.agentId);
    if (agent === null) throw new Error(`agent ${input.agentId} not found`);
    const config = mapAgentToConfig(agent);
    if (config.harness === 'none') {
      if (config.type !== 'null') {
        throw new Error(
          `agent ${agent.name} (${config.type}) runs no model and is not the Null agent`,
        );
      }
      return {
        host: createNullHost(input.nullScenario ?? 'minimal'),
        usage: () => null,
        finish: () => Promise.resolve(),
      };
    }
    const at: SettingScope =
      input.repositoryId == null
        ? { level: 'customer', id: input.owner.customerId }
        : { level: 'repository', id: input.repositoryId };
    const snapshot = input.caps === undefined ? await getSettings().snapshot(at) : null;
    const caps = input.caps ?? headlessRunCapsOf((setting) => frozenValue(snapshot, setting));
    const { model, authMode } = config;
    const maxTurns = effectiveMaxTurns(config, caps);
    if (config.mode !== 'headless' || model === null || maxTurns === null || authMode === null) {
      throw new Error(
        `agent ${agent.name} is not a headless agent with a model, a turn cap and a credential`,
      );
    }
    const softDeadlineAt =
      input.subscription?.deadlineAt === undefined || caps.softDeadlineMarginMs === 0
        ? undefined
        : input.subscription.deadlineAt - caps.softDeadlineMarginMs;
    const startedAt = Date.now();
    const host = createHeadlessHost(
      getHeadlessRunner(config.harness),
      {
        prompt: input.prompt,
        cwd: input.workspace.cwd,
        systemPromptAppend: input.systemPrompt,
        model,
        maxTurns,
        maxTurnsSetting: maxTurnsSettingOf(config),
        maxUpstreamRetries: caps.maxUpstreamRetries,
        ...(softDeadlineAt !== undefined && softDeadlineAt > startedAt && { softDeadlineAt }),
        ...(config.effort !== null && { effort: config.effort }),
        ...fastForRun(config),
        ...(config.maxBudgetUsd !== null && { maxBudgetUsd: config.maxBudgetUsd }),
        ...(config.taskBudgetTokens !== null && { taskBudgetTokens: config.taskBudgetTokens }),
        ...(config.permissionMode !== null && {
          permissionMode: config.permissionMode as NonNullable<RunParams['permissionMode']>,
        }),
        authMode,
        ...(input.apiKeyUse !== undefined && { apiKeyUse: input.apiKeyUse }),
        additionalDirectories: input.workspace.readOnlyDirs,
        // The checkouts' own `.claude/` settings are the governed repository's,
        // not this run's.
        settingSources: [],
        correlationId: input.correlationId,
        onProgress: (evt: { turn: number; kind: string }) => {
          getActivityHeartbeat().beat({ turn: evt.turn, kind: evt.kind });
        },
        subscription: this.subscriptionOf(config, input, caps),
        ...(input.signal !== undefined && { signal: input.signal }),
        // What the run's shadow decisions are about (jev pilots 6.1): a
        // feature's run works no activity record, so its owner names it.
        decisionContext: {
          runKey: `${input.owner.feature}:${input.owner.id}`,
          activityRecordId: null,
          activityType: input.owner.feature,
          phaseGoal: null,
          changeRequestId: null,
          repositoryId: null,
          customerId: input.owner.customerId,
          clientId: null,
        },
      },
      { logger: this.logger, captureContent: env.CAPTURE_AGENT_CONTENT },
      undefined,
      caps,
    );
    return {
      host,
      usage: () => {
        const run = host.lastRun();
        if (run.sessionId === '') return null;
        return {
          model: run.model,
          harness: run.subscription?.harness ?? config.harness,
          tokensInput: run.usage.inputTokens,
          tokensOutput: run.usage.outputTokens,
          costUsd: run.totalCostUsd,
          subscription: run.subscription === undefined ? null : { ...run.subscription },
          // Read from the run itself, beside the rest, never from what finish() records: a trace
          // or pricing failure there cannot lose the route or the tokens.
          authMode,
          tokensCachedInput: run.usage.cachedInputTokens ?? null,
        };
      },
      finish: async (outcome) => {
        const run = host.lastRun();
        if (run.sessionId === '') return;
        const { owner } = input;
        try {
          // Opened after the run returned, as before; it records the run's auth mode (CR-17), the
          // subscription the link that ran counts against, and when the run started — so it
          // counts in the month it began, not the one it ended (tokens-and-cost-everywhere 6.1).
          const { id: agentSessionId } = await getSessionTracker().startSession({
            agentId: input.agentId,
            owner,
            authMode,
            subscriptionId: sessionSubscriptionOf({
              authMode,
              harness: run.subscription?.harness ?? config.harness,
            }),
            startedAt: new Date(startedAt),
          });
          const priced = await priceRun({
            requests: run.requests,
            harnessCost: run.totalCostUsd,
            route: run.provider ?? null,
            authMode,
            log: this.logger,
          });
          const requests = priced?.requests ?? run.requests;
          await recordAgentTrace({
            agentSessionId,
            owner,
            correlationId: input.correlationId,
            turns: run.turns,
            ...(requests !== undefined && { requests }),
            modelEntryId: config.modelEntryId,
            harness: run.subscription?.harness ?? config.harness,
            model: run.model,
            captureContent: env.CAPTURE_AGENT_CONTENT,
            audit: {
              worktreePath: input.workspace.cwd,
              additionalDirectories: input.workspace.readOnlyDirs,
            },
          });
          await getSessionTracker().endSession(agentSessionId, {
            status: outcome.delivered ? 'success' : 'failed',
            durationMs: Date.now() - startedAt,
            tokenUsage: run.usage,
            estimatedCost: priced === null ? run.totalCostUsd : priced.costUsd,
            model: run.model,
            ...(run.answeredModel !== undefined && { answeredModel: run.answeredModel }),
            // D15, as a change request's run files them (BaseAgent).
            provider: run.provider ?? null,
            // The entry that answered last: a fallback's when the run failed over.
            modelEntryId: run.modelEntryId ?? config.modelEntryId,
            presetVersion: run.presetVersion ?? null,
            harness: run.subscription?.harness ?? config.harness,
            errorMessage: outcome.delivered ? null : (outcome.message ?? null),
            providerSessionId: run.sessionId,
            ...(run.transcriptFiles !== undefined && { transcriptFiles: run.transcriptFiles }),
          });
        } catch (error) {
          this.logger.warn(
            { ownerFeature: owner.feature, ownerId: owner.id, err: error },
            'agent_session.feature_headless.record_failed',
          );
        }
      },
    };
  }
}
