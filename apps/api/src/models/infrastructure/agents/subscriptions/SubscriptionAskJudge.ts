// The ask judge (_plans/mvp-rework/05-asking-the-person.md, "The judges"): whoever the change
// request's `ask_judge` assignment names, run headless with no built-in tools in an empty folder of
// its own (as the obligation judge does), on the agent's own chain — its main and up to two
// subscription fallback links (`resolveLinks`), the way a model agent's run takes them.
//
// Its host (model-step-tools 10.3): one CR-scoped, data-only server of read-only facts —
// `cr_checks`, `base_checks`, `ask_history`, `system_status` — handed in by the composition root
// (`facts`) and built once per call, bound to the call's own signal, so a tool call stops with the
// deadline, the asking step's cancellation or the fallback that ends the run. No facts handed in:
// no tools, and the question says it answers from what is written alone.
//
// It runs inside the asking run's tool call while that run holds its own subscription slot, so its
// slot wait is bounded (`slotWaitMs`, a few seconds): every link busy → `unavailable` at once,
// never the gate's five-minute wait. One deadline for the whole call; past it → `failed`. Up to
// three tries on a failed run or an answer out of shape. An agent that is not a model (Null, a
// person, a system) → `no_judge`. Never throws: whatever goes wrong, the items go through to the
// person marked "not checked".

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';
import type {
  AgentConfig,
  HeadlessRunCaps,
} from '../../../../agent-execution/core/domain/agent.js';
import type { HarnessId } from '../../../../agent-execution/core/domain/execution-profile.js';
import { agentConfigForAssignment } from '../../../../agent-execution/core/domain/mapAgentToConfig.js';
import { effectiveMaxTurns } from '../../../../agent-execution/core/domain/run-caps.js';
import { fastForRun } from '../../../../agent-execution/core/domain/run-effort.js';
import type {
  IHeadlessAgentRunner,
  SubscriptionRunLink,
} from '../../../../agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { SessionToolServer } from '../../../../agent-execution/core/ports/session-tools.js';
import {
  askJudgeAnswerSchema,
  askJudgePromptOf,
  askVerdictsOf,
} from '../../../../change-requests/core/human-loop/asks/judge-prompt.js';
import type {
  AskJudgeRequest,
  AskJudgeResult,
  IAskJudge,
} from '../../../../change-requests/core/ports/AskJudge.port.js';
import { frozenValue } from '../../../../platform/core/domain/settings/frozen.js';
import { ACP_MAX_UPSTREAM_RETRIES } from '../../../../platform/core/domain/settings/harnesses.js';
import { headlessRunCapsOf } from '../../../../platform/core/domain/settings/headless-limits.js';
import {
  ASK_PERSON_JUDGE_MAX_FALLBACKS,
  ASK_PERSON_JUDGE_SLOT_WAIT_MS,
  ASK_PERSON_JUDGE_TRIES,
} from '../../../../platform/core/domain/settings/workflow.js';
import { getFrozenSettings } from '../../../../platform/core/ports/FrozenSettings.port.js';
import { withRunContext } from '../../../../run-context.js';
import { failureEvidence } from '../../../../shared/core/domain/failure-evidence.js';
import { readJsonReply } from '../../../../shared/core/domain/model-reply.js';
import type { Agent } from '../../../../shared/core/domain/types.js';
import { SubscriptionsUnavailableError } from '../../../core/domain/subscriptions/errors.js';
import { resolveLinks } from './links.js';

export const ASK_JUDGE_ACTIVITY = 'ask_judge';

// A judge's run that gave no usable answer (run-logging 2.5): stopped short, said nothing, or
// answered out of shape. The message is Rogo's one line; `evidence` is the reply it was decided on.
export class AskJudgeReplyError extends Error {
  constructor(
    message: string,
    readonly evidence: string | undefined,
  ) {
    super(message);
    this.name = 'AskJudgeReplyError';
  }
}

function evidenceOf(error: unknown): string | undefined {
  return error instanceof AskJudgeReplyError ? error.evidence : undefined;
}

// The judge's slot wait: the asking run holds a slot, so a judge that waits for one could wait on
// itself. A few seconds, then `unavailable`.

export interface SubscriptionAskJudgeDeps {
  // The agent `ask_judge` resolves to at the change request's scope; null when none.
  readonly agentOf: (request: AskJudgeRequest) => Promise<Agent | null>;
  readonly runner: (harness: HarnessId) => IHeadlessAgentRunner;
  readonly logger: Pick<Logger, 'info' | 'warn'>;
  readonly slotWaitMs?: number;
  // The judge's read-only facts for one call (10.3), every tool call held to `signal`.
  readonly facts?: (request: AskJudgeRequest, signal: AbortSignal) => SessionToolServer;
}

export class SubscriptionAskJudge implements IAskJudge {
  constructor(private readonly deps: SubscriptionAskJudgeDeps) {}

  judge(request: AskJudgeRequest): Promise<AskJudgeResult> {
    // In the change request's frame (run-logging 0.3): every line below, and the run's own.
    return withRunContext(
      { changeRequestId: request.changeRequestId, stepKey: request.stepKey },
      async () => {
        try {
          return await this.judged(request);
        } catch (error) {
          return this.unavailable(request, 'failed', 0, undefined, error);
        }
      },
    );
  }

  private async judged(request: AskJudgeRequest): Promise<AskJudgeResult> {
    let config: AgentConfig | null;
    try {
      config = await this.configOf(request);
    } catch (error) {
      return this.unavailable(request, 'failed', 0, undefined, error);
    }
    if (config?.model == null || config.authMode === null) {
      return { status: 'not_checked', reason: 'no_judge', tries: 0 };
    }
    const model = `${config.harness}/${config.model}`;
    if (request.items.length === 0) return { status: 'judged', verdicts: [], model, tries: 0 };
    const deadline = new AbortController();
    const timer = setTimeout(() => {
      deadline.abort(new Error('ask judge deadline'));
    }, request.deadlineMs);
    const signal =
      request.signal === undefined
        ? deadline.signal
        : AbortSignal.any([deadline.signal, request.signal]);
    // A folder of its own: the judge reads nothing but its prompt, and has no worktree to touch.
    let cwd: string | undefined;
    try {
      cwd = await mkdtemp(path.join(os.tmpdir(), 'rogo-ask-judge-'));
      // Read only for what the caller did not capture.
      const captured = request.maxUpstreamRetries !== undefined && request.turnCaps !== undefined;
      const frozen = captured ? null : await getFrozenSettings().read(request.changeRequestId);
      const bounded = {
        ...request,
        maxUpstreamRetries:
          request.maxUpstreamRetries ?? frozenValue(frozen, ACP_MAX_UPSTREAM_RETRIES),
      };
      // The judge's turn cap is the change request's frozen setting in its harness's unit
      // (_plans/agent-run-caps-as-settings.md 2.3), for its main and its links alike.
      const caps = {
        ...headlessRunCapsOf((setting) => frozenValue(frozen, setting)),
        ...request.turnCaps,
      };
      return await this.tries(
        bounded,
        { ...config, maxTurns: effectiveMaxTurns(config, caps) },
        {
          model,
          cwd,
          signal,
          caps,
          ...(this.deps.facts !== undefined && { facts: this.deps.facts(bounded, signal) }),
        },
      );
    } finally {
      clearTimeout(timer);
      if (cwd !== undefined) await rm(cwd, { recursive: true, force: true });
    }
  }

  // The agent `ask_judge` runs on, when it is a model run headless.
  private async configOf(request: AskJudgeRequest): Promise<AgentConfig | null> {
    const agent = await this.deps.agentOf(request);
    if (agent?.type !== 'model') return null;
    const config = agentConfigForAssignment(agent);
    return config.mode === 'headless' ? config : null;
  }

  private async tries(
    request: AskJudgeRequest,
    config: AgentConfig,
    run: {
      model: string;
      cwd: string;
      signal: AbortSignal;
      caps: HeadlessRunCaps;
      facts?: SessionToolServer;
    },
  ): Promise<AskJudgeResult> {
    const { model, cwd, signal } = run;
    const { links } = resolveLinks(config.subscriptionFallbacks ?? [], run.caps);
    let last: unknown = null;
    const maxAttempts = request.maxAttempts ?? ASK_PERSON_JUDGE_TRIES.default;
    for (let tries = 1; tries <= maxAttempts; tries += 1) {
      if (isAborted(signal)) {
        return this.unavailable(request, 'failed', tries - 1, model, signal.reason);
      }
      const tried = await this.oneTry(request, config, {
        model,
        cwd,
        signal,
        links,
        tries,
        ...(run.facts !== undefined && { facts: run.facts }),
      });
      if (tried.result !== undefined) return tried.result;
      last = tried.error;
      // Every try's failure, not only the last one's: the next try overwrites it.
      const evidence = evidenceOf(last);
      this.deps.logger.warn(
        {
          changeRequestId: request.changeRequestId,
          stepKey: request.stepKey,
          tries,
          err: last,
          ...(evidence !== undefined && { evidence }),
        },
        'ask_judge.try_failed',
      );
    }
    return this.unavailable(request, 'failed', maxAttempts, model, last);
  }

  // One run of the judge: its result when it settles the call (judged, unavailable, or past the
  // deadline), else the error the next try answers.
  private async oneTry(
    request: AskJudgeRequest,
    config: AgentConfig,
    run: {
      model: string;
      cwd: string;
      signal: AbortSignal;
      links: readonly SubscriptionRunLink[];
      tries: number;
      facts?: SessionToolServer;
    },
  ): Promise<{ result?: AskJudgeResult; error?: unknown }> {
    const { model, signal, tries } = run;
    const mounted = mountedFacts(run.facts);
    const links = run.links.slice(
      0,
      request.maxFallbacks ?? ASK_PERSON_JUDGE_MAX_FALLBACKS.default,
    );
    try {
      const startedAt = Date.now();
      const result = await this.deps.runner(config.harness).run({
        prompt: askJudgePromptOf({ ...request, tools: mounted.names }),
        cwd: run.cwd,
        model: config.model ?? '',
        authMode: config.authMode ?? 'subscription',
        // A judge (claude-api-key-per-use, 3.4): on ANTHROPIC_API_KEY when `apiKeyFor` lists it.
        apiKeyUse: 'judges',
        ...(config.effort !== null && { effort: config.effort }),
        ...fastForRun(config),
        ...(config.maxTurns !== null && { maxTurns: config.maxTurns }),
        // No built-in tools and no project settings: the answer comes from the prompt and, where
        // they are mounted, the read-only facts.
        tools: [],
        ...mounted.params,
        ...(request.maxUpstreamRetries !== undefined && {
          maxUpstreamRetries: request.maxUpstreamRetries,
        }),
        settingSources: [],
        subscription: {
          holder: `ask-judge:${randomUUID()}`,
          ...(links.length > 0 && { links }),
          slotWaitMs:
            request.slotWaitMs ?? this.deps.slotWaitMs ?? ASK_PERSON_JUDGE_SLOT_WAIT_MS.default,
        },
        signal,
        ...(request.correlationId !== undefined && { correlationId: request.correlationId }),
        identity: {
          purpose: 'ask_judge',
          changeRequestId: request.changeRequestId,
          stepActivityType: request.activityType,
        },
      });
      const stopped = result.stopReason !== 'end_turn';
      const read = stopped
        ? null
        : readJsonReply(result.finalText, askJudgeAnswerSchema, { mode: 'first_object' });
      const ran =
        result.subscription === undefined
          ? model
          : `${result.subscription.harness}/${result.subscription.model}`;
      const fields = {
        correlationId: request.correlationId,
        changeRequestId: request.changeRequestId,
        stepKey: request.stepKey,
        model: ran,
        items: request.items.length,
        tries,
        stopReason: result.stopReason,
        numTurns: result.numTurns,
        durationMs: Date.now() - startedAt,
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        costUsd: result.totalCostUsd,
      };
      this.deps.logger.info({ ...fields, answered: read?.ok === true }, 'ask_judge.asked');
      if (read === null) {
        const evidence = failureEvidence(result.finalText);
        return {
          error: new AskJudgeReplyError(`the run stopped on ${result.stopReason}`, evidence),
        };
      }
      if (!read.ok) {
        // The reply kept, whatever capture says: it is what the try failed on.
        this.deps.logger.warn(
          {
            ...fields,
            kind: read.kind,
            detail: read.detail,
            ...(read.excerpt !== undefined && { evidence: read.excerpt }),
          },
          'ask_judge.reply.invalid',
        );
        return {
          error: new AskJudgeReplyError(
            `the answer was not of the shape asked (${read.kind}): ${read.detail}`,
            read.excerpt,
          ),
        };
      }
      return {
        result: {
          status: 'judged',
          verdicts: askVerdictsOf(request.items, read.value),
          model: ran,
          tries,
        },
      };
    } catch (error) {
      // Every link busy: unavailable at once, never a second wait.
      if (error instanceof SubscriptionsUnavailableError) {
        return { result: this.unavailable(request, 'unavailable', tries, model, error) };
      }
      if (isAborted(signal)) {
        return { result: this.unavailable(request, 'failed', tries, model, signal.reason) };
      }
      return { error };
    }
  }

  private unavailable(
    request: AskJudgeRequest,
    reason: 'unavailable' | 'failed',
    tries: number,
    model: string | undefined,
    error: unknown,
  ): AskJudgeResult {
    const detail = errorMessage(error);
    const evidence = evidenceOf(error);
    this.deps.logger.warn(
      {
        changeRequestId: request.changeRequestId,
        stepKey: request.stepKey,
        reason,
        tries,
        detail,
        err: error,
        ...(evidence !== undefined && { evidence }),
      },
      'ask_judge.not_checked',
    );
    return {
      status: 'not_checked',
      reason,
      tries,
      ...(model !== undefined && { model }),
      detail,
      ...(evidence !== undefined && { evidence }),
    };
  }
}

// The facts server as the run is handed it: its tools' names for the question, and the params.
function mountedFacts(facts: SessionToolServer | undefined): {
  names: string[];
  params: { sessionTools?: SessionToolServer };
} {
  if (facts === undefined) return { names: [], params: {} };
  return { names: facts.tools.map((tool) => tool.name), params: { sessionTools: facts } };
}

// Read through a call, so a check after an await is not narrowed by one before it.
function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}
