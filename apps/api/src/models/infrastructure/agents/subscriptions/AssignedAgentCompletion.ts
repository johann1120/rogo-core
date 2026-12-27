// Ask on the global `ask` assignment. Preparing a question pins its configuration and the
// effective per-harness operator caps for both the substantive answer and its shape repair.

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AgentConfig } from '../../../../agent-execution/core/domain/agent.js';
import {
  type ExecutionLimit,
  type ExecutionLinkBudget,
  executionLimitOf,
} from '../../../../agent-execution/core/domain/execution-budget.js';
import {
  type HarnessId,
  harnessCapabilities,
} from '../../../../agent-execution/core/domain/execution-profile.js';
import { agentConfigForAssignment } from '../../../../agent-execution/core/domain/mapAgentToConfig.js';
import { executionProfile } from '../../../../agent-execution/core/domain/profile-catalog.js';
import type { TurnCapCaps } from '../../../../agent-execution/core/domain/run-caps.js';
import { fastForRun } from '../../../../agent-execution/core/domain/run-effort.js';
import type {
  IHeadlessAgentRunner,
  SubscriptionRunContext,
  SubscriptionRunLink,
} from '../../../../agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { defaultHeadlessRunCaps } from '../../../../platform/core/domain/settings/headless-limits.js';
import type { Agent } from '../../../../shared/core/domain/types.js';
import type {
  CompletionCapabilities,
  CompletionResolutionScope,
  CompletionTarget,
  PreparedCompletion,
} from '../../../core/ask/ports/CompletionResolver.port.js';
import type {
  CompletionMessage,
  CompletionReply,
  CompletionRequest,
  IModelCompletion,
} from '../../../core/ask/ports/ModelCompletion.port.js';
import type { SkippedLink } from '../../../core/domain/subscriptions/errors.js';
import { resolveLinks } from './links.js';

export const ASSIGNED_ROUTE = 'agent';
export const ASK_ACTIVITY = 'ask';

export interface AssignedAgentCompletionDeps {
  readonly providers: IModelCompletion;
  readonly agent: () => Promise<Agent | null>;
  readonly runner: (harness: HarnessId) => IHeadlessAgentRunner;
  // Feature runs resolve existing settings at launch; absent uses the cap owner's defaults.
  readonly caps?: (
    scope?: CompletionResolutionScope,
  ) => Promise<TurnCapCaps & { softTurnCapShare?: number }>;
}
interface Assignment {
  readonly config: AgentConfig;
  readonly limits: readonly ExecutionLimit[];
  readonly links: readonly SubscriptionRunLink[];
  readonly unresolved: readonly SkippedLink[];
  readonly fallbackCapabilities: readonly CompletionCapabilities[];
}

export function promptOf(messages: readonly CompletionMessage[]): string {
  return messages.map((m) => `[${m.role}]\n${m.content}`).join('\n\n');
}

function capabilitiesOf(
  config: Pick<AgentConfig, 'harness' | 'contextWindow'>,
): CompletionCapabilities {
  const caps = harnessCapabilities(config.harness);
  return Object.freeze({
    selection: 'assigned',
    wire: null,
    evidenceTools: caps.restrictedSessionTools,
    restrictedTools: caps.restrictedSessionTools,
    disabledProjectSettings: caps.restrictedSessionTools,
    dataOnlyTools: caps.restrictedSessionTools,
    readOnly: caps.readOnly,
    harness: caps.id,
    turnCapUnit: caps.turnCapUnit,
    contextWindow: config.contextWindow,
  });
}

// Transport guards never raise a captured cap, even if a caller hands it a malformed budget.
function stageLimit(
  request: CompletionRequest,
  actual: ExecutionLimit,
): ExecutionLinkBudget | null {
  const budget = request.executionBudget;
  if (budget === undefined) return null;
  const link = budget.links.find((one) => one.index === actual.index);
  if (link?.unit !== actual.unit)
    throw new Error(`Missing or incompatible execution budget for link ${String(actual.index)}`);
  const stage = budget.stage === 'repair' ? link.repairLimit : link.substantiveLimit;
  if (
    !Number.isSafeInteger(stage) ||
    stage < 1 ||
    !Number.isSafeInteger(link.softLimit) ||
    link.softLimit < 1
  )
    throw new Error('Invalid resolved execution budget');
  return link;
}
function enforcedTurns(
  request: CompletionRequest,
  actual: ExecutionLimit,
): { maxTurns: number; softMaxTurns?: number } {
  const link = stageLimit(request, actual);
  let requested = actual.maxTurns;
  if (link !== null)
    requested =
      request.executionBudget?.stage === 'repair' ? link.repairLimit : link.substantiveLimit;
  const maxTurns = Math.min(
    actual.maxTurns,
    requested,
    ...(actual.index === 0 && request.maxTurns !== undefined ? [request.maxTurns] : []),
  );
  return {
    maxTurns,
    ...(link === null ? {} : { softMaxTurns: Math.min(maxTurns, link.softLimit) }),
  };
}

export class AssignedAgentCompletion implements IModelCompletion {
  constructor(private readonly deps: AssignedAgentCompletionDeps) {}

  hostsTools(route: string): boolean {
    return route === ASSIGNED_ROUTE || this.deps.providers.hostsTools(route);
  }
  async hasRoute(route: string): Promise<boolean> {
    if (route !== ASSIGNED_ROUTE) return this.deps.providers.hasRoute(route);
    return (await this.configOf()) !== null;
  }
  routeIsBilled(route: string): Promise<boolean> {
    return route === ASSIGNED_ROUTE
      ? Promise.resolve(false)
      : this.deps.providers.routeIsBilled(route);
  }

  async prepare(
    requested: CompletionTarget,
    scope?: CompletionResolutionScope,
  ): Promise<PreparedCompletion | null> {
    const target = Object.freeze({ ...requested });
    scope = scope === undefined ? undefined : Object.freeze({ ...scope });
    if (target.route !== ASSIGNED_ROUTE)
      return scope === undefined
        ? this.deps.providers.prepare(target)
        : this.deps.providers.prepare(target, scope);
    const assignment = await this.assignmentOf(scope);
    if (assignment === null) return null;
    return {
      target,
      capabilities: capabilitiesOf(assignment.config),
      limits: assignment.limits,
      fallbackCapabilities: assignment.fallbackCapabilities,
      complete: (request) => this.completeAssigned({ ...request, ...target }, assignment),
    };
  }

  async complete(request: CompletionRequest): Promise<CompletionReply> {
    if (request.route !== ASSIGNED_ROUTE) return this.deps.providers.complete(request);
    const assignment = await this.assignmentOf();
    if (assignment === null) throw new Error(`no model agent is assigned to '${request.model}'`);
    return this.completeAssigned(request, assignment);
  }

  private async completeAssigned(
    request: CompletionRequest,
    assignment: Assignment,
  ): Promise<CompletionReply> {
    const { config } = assignment;
    const primary = assignment.limits.find((limit) => limit.index === 0);
    if (request.executionBudget !== undefined && primary === undefined)
      throw new Error('Missing captured primary execution limit');
    const enforced = primary === undefined ? null : enforcedTurns(request, primary);
    // Plain calls retain the previous primary parameter shape. Evidence requests enforce the
    // captured operator cap even without an explicitly resolved session budget.
    const maxTurns =
      request.executionBudget !== undefined || request.maxTurns !== undefined
        ? (enforced?.maxTurns ?? config.maxTurns)
        : config.maxTurns;
    const links = this.linksFor(request, assignment);
    const cwd = await mkdtemp(path.join(os.tmpdir(), 'rogo-ask-'));
    try {
      const result = await this.deps.runner(config.harness).run({
        prompt: promptOf(request.messages),
        cwd,
        model: config.model ?? '',
        authMode: config.authMode ?? 'subscription',
        ...(config.effort !== null && { effort: config.effort }),
        ...fastForRun(config),
        ...this.evidenceBudgets(request, config),
        ...(maxTurns !== null && { maxTurns }),
        ...(request.executionBudget !== undefined &&
          primary !== undefined && {
            maxTurnsSetting: primary.source === 'profile.maxTurns' ? null : primary.source,
          }),
        ...(request.executionBudget !== undefined &&
          enforced?.softMaxTurns !== undefined && { softMaxTurns: enforced.softMaxTurns }),
        ...((request.executionBudget !== undefined || request.sessionTools !== undefined) && {
          contextWindow: config.contextWindow,
        }),
        ...(request.sessionTools !== undefined && {
          sessionTools: request.sessionTools,
          ...(maxTurns !== null && {
            softMaxTurns: enforced?.softMaxTurns ?? Math.max(1, maxTurns - 8),
          }),
          onTurnEnd: (snapshot) =>
            Promise.resolve(
              snapshot.trigger === 'turn_budget'
                ? 'The read budget is nearly spent. Finish the required evidence reads and answer with the requested JSON now. Do not start optional reads. If required evidence is still unread, do not invent a judgement.'
                : null,
            ),
        }),
        tools: [],
        settingSources: [],
        subscription: this.subscriptionFor(request, assignment, links),
        ...(request.signal !== undefined && { signal: request.signal }),
        identity: { purpose: 'ask' },
      });
      if (result.stopReason !== 'end_turn')
        throw new Error(`the assigned agent stopped without an answer (${result.stopReason})`);
      return {
        content: result.finalText,
        responseId: null,
        answeredModel: `${result.subscription?.harness ?? config.harness}/${result.subscription?.model ?? config.model ?? ''}`,
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
      };
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }

  private evidenceBudgets(
    request: CompletionRequest,
    config: AgentConfig,
  ): { maxBudgetUsd?: number; taskBudgetTokens?: number } {
    if (request.executionBudget === undefined) return {};
    return {
      ...(config.maxBudgetUsd === null ? {} : { maxBudgetUsd: config.maxBudgetUsd }),
      ...(config.taskBudgetTokens === null ? {} : { taskBudgetTokens: config.taskBudgetTokens }),
    };
  }

  private subscriptionFor(
    request: CompletionRequest,
    assignment: Assignment,
    links: readonly SubscriptionRunLink[],
  ): SubscriptionRunContext {
    return {
      holder: `ask:${randomUUID()}`,
      ...(links.length === 0 ? {} : { links }),
      ...(assignment.unresolved.length === 0 ? {} : { unresolved: assignment.unresolved }),
      ...(request.onExecutionRestart !== undefined && request.executionBudget?.stage !== 'repair'
        ? {
            onAttemptEnded: () =>
              Promise.resolve().then(() => {
                request.onExecutionRestart?.();
              }),
          }
        : {}),
    };
  }

  private linksFor(
    request: CompletionRequest,
    assignment: Assignment,
  ): readonly SubscriptionRunLink[] {
    return assignment.links.map((link) => {
      const actual = assignment.limits.find((limit) => limit.index === link.index);
      if (actual === undefined)
        throw new Error(`Missing captured limit for subscription link ${String(link.index)}`);
      return {
        ...link,
        ...(request.executionBudget === undefined ? {} : enforcedTurns(request, actual)),
        ...this.promptFor(request, link.index),
      };
    });
  }

  private promptFor(request: CompletionRequest, index: number): { prompt?: string } {
    const instructions = request.executionInstructions;
    if (instructions === undefined) return {};
    if (
      !Number.isSafeInteger(instructions.messageIndex) ||
      instructions.messageIndex < 0 ||
      instructions.messageIndex >= request.messages.length
    )
      throw new Error('Invalid execution instruction message index');
    const content = instructions.links.find((link) => link.index === index)?.content;
    if (content === undefined)
      throw new Error(`Missing execution instructions for link ${String(index)}`);
    const messages = request.messages.map((message, at) =>
      at === instructions.messageIndex ? { role: 'system' as const, content } : message,
    );
    return { prompt: promptOf(messages) };
  }

  private async assignmentOf(scope?: CompletionResolutionScope): Promise<Assignment | null> {
    const current = await this.configOf();
    if (current === null) return null;
    const config = structuredClone(current);
    const read = await this.deps.caps?.(scope);
    const caps = read === undefined ? undefined : structuredClone(read);
    const primary = executionLimitOf(config, caps, config.contextWindow);
    const resolved = resolveLinks(
      config.subscriptionFallbacks ?? [],
      caps === undefined ? undefined : { ...defaultHeadlessRunCaps(), ...caps },
    );
    const limits = primary === null ? [] : [primary];
    const fallbackCapabilities: CompletionCapabilities[] = [];
    const links = resolved.links.map((link) => {
      const profile = executionProfile(link.profile);
      const limit = executionLimitOf(profile, caps, profile.contextWindow, link.index);
      if (limit === null)
        throw new Error(`Resolved subscription link has no counted cap: ${link.profile}`);
      limits.push(limit);
      fallbackCapabilities.push(capabilitiesOf(profile));
      return Object.freeze({ ...link, contextWindow: profile.contextWindow });
    });
    return {
      config,
      limits: Object.freeze(limits),
      links: Object.freeze(links),
      unresolved: Object.freeze(resolved.unresolved.map((link) => Object.freeze(link))),
      fallbackCapabilities: Object.freeze(fallbackCapabilities),
    };
  }

  private async configOf(): Promise<AgentConfig | null> {
    const agent = await this.deps.agent();
    if (agent?.type !== 'model') return null;
    const config = agentConfigForAssignment(agent);
    return config.mode === 'headless' && config.model !== null ? config : null;
  }
}
