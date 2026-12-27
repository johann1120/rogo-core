// The reading claim verifier on the operator's subscription (verified-review-cycle 3.2): the agent
// the `claim_verifier` assignment names, one headless run per batch of claims, reading the repository.
//
// Unlike the obligation judge (`SubscriptionObligationJudge`: no tools, an empty folder), the run
// has the repository's read tools (`Read`, `Grep`, `Glob`) and starts in the run's worktree. It is
// read-only, so on a harness that cannot hold a read-only run (`readOnly: 'checked'`, Codex) the
// subscription gate runs it in a look-only copy of the worktree the caller hands in
// (`workspace.lookOnlyCopy`), opened and removed around the run — nothing it does reaches the
// worktree. It goes through the gate on a `judge` lease, as the judge does: counted against no
// slot and never waiting on one, because the step that asks holds its own slot until it answers.
//
// Its host (model-step-tools 10.6): beside the read tools, the citation reader's `quote_at`,
// `locate_symbol` and `references` over the same worktree — the numbered lines a certificate
// cites, a declaration through its aliases, and every call and registration site — handed in by
// the composition root (`codeTools`), in place of `nl -ba` and `rg` by hand.
//
// Bounded per claim: the run gets `turnsPerClaim` tool calls (in its harness's unit) and
// `msPerClaim` of wall clock for every claim in the batch. Past the clock it is stopped: `timeout`;
// past the turns: `budget`. The step's cancellation (`request.signal`) cancels it too.
//
// Never throws: the port's contract. A run that fails — it threw, stopped on anything but its own
// end turn, or said nothing — is `failed`, with the stop reason; an answer not of the shape asked
// is `invalid`, with the parse or schema `detail` and the reply as `evidence`. The check asks
// again, and fails the step when it still has no verdict.

import { randomUUID } from 'node:crypto';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';
import { agentConfigForAssignment } from '../../../../agent-execution/core/domain/mapAgentToConfig.js';
import { fastForRun } from '../../../../agent-execution/core/domain/run-effort.js';
import {
  getHeadlessRunner,
  type RunResult,
  runFailureOf,
} from '../../../../agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { SessionToolServer } from '../../../../agent-execution/core/ports/session-tools.js';
import type {
  ClaimVerifierRequest,
  ClaimVerifierResult,
  IClaimVerifier,
} from '../../../../governance/core/ports/ClaimVerifier.port.js';
import {
  type FrozenSettings,
  frozenValue,
} from '../../../../platform/core/domain/settings/frozen.js';
import { ACP_MAX_UPSTREAM_RETRIES } from '../../../../platform/core/domain/settings/harnesses.js';
import { GLOBAL_SCOPE } from '../../../../platform/core/domain/settings/setting.js';
import { getFrozenSettings } from '../../../../platform/core/ports/FrozenSettings.port.js';
import { getSettings } from '../../../../platform/core/ports/Settings.port.js';
import { withRunContext } from '../../../../run-context.js';
import { failureEvidence } from '../../../../shared/core/domain/failure-evidence.js';
import { readJsonReply } from '../../../../shared/core/domain/model-reply.js';
import type { Agent } from '../../../../shared/core/domain/types.js';
import {
  CLAIM_VERIFIER_PROMPT_VERSION,
  verificationsOf,
  verifierAnswerSchema,
  verifierPromptOf,
} from './claim-verifier-prompt.js';

// The repository's read tools: no write, no shell. The gate reads this as a look-only run.
export const CLAIM_VERIFIER_TOOLS = ['Read', 'Grep', 'Glob'] as const;

// The citation reader's tools over one worktree, read-only (10.6).
export type ClaimVerifierCodeTools = (cwd: string) => SessionToolServer;

export const CLAIM_VERIFIER_ACTIVITY = 'claim_verifier';

export type ClaimVerifierAgentOf = (scope: ClaimVerifierRequest['scope']) => Promise<Agent | null>;

export class SubscriptionClaimVerifier implements IClaimVerifier {
  constructor(
    private readonly logger: Pick<Logger, 'info' | 'warn'>,
    private readonly agentOf: ClaimVerifierAgentOf,
    private readonly codeTools?: ClaimVerifierCodeTools,
  ) {}

  verify(request: ClaimVerifierRequest): Promise<ClaimVerifierResult> {
    const { changeRequestId } = request.scope;
    return withRunContext(
      changeRequestId === undefined ? {} : { changeRequestId },
      async (): Promise<ClaimVerifierResult> => {
        // Its own clock: the batch's wall-clock budget, joined with the step's cancellation.
        const clock = new AbortController();
        const ms = request.budget.msPerClaim * Math.max(1, request.items.length);
        const timer = setTimeout(() => {
          clock.abort(new Error(`the claim verifier's ${String(ms)} ms budget ran out`));
        }, ms);
        timer.unref();
        try {
          return await this.verified(request, clock.signal);
        } catch (error) {
          const { errorClass, partial } = runFailureOf(error);
          const evidence = failureEvidence(partial?.finalText);
          const timedOut = clock.signal.aborted && request.signal?.aborted !== true;
          this.logger.warn(
            {
              claims: request.items.length,
              err: error,
              errorClass,
              timedOut,
              ...(evidence !== undefined && { evidence }),
            },
            'claim_verifier.run_failed',
          );
          return {
            ok: false,
            reason: timedOut ? 'timeout' : 'failed',
            detail: timedOut
              ? `the verifier's run ran past its ${String(ms)} ms budget`
              : `the verifier's run failed: ${errorMessage(error)}`,
            ...(evidence !== undefined && { evidence }),
          };
        } finally {
          clearTimeout(timer);
        }
      },
    );
  }

  private async verified(
    request: ClaimVerifierRequest,
    clock: AbortSignal,
  ): Promise<ClaimVerifierResult> {
    const agent = await this.agentOf(request.scope);
    if (agent?.type !== 'model') {
      throw new Error(`the '${CLAIM_VERIFIER_ACTIVITY}' assignment names no model agent`);
    }
    const profile = agentConfigForAssignment(agent);
    if (profile.mode !== 'headless' || profile.model === null || profile.authMode === null) {
      throw new Error(
        `the '${CLAIM_VERIFIER_ACTIVITY}' agent '${agent.name}' is not a headless model with an authMode`,
      );
    }
    const verifier = {
      agent: agent.name,
      model: `${profile.harness}/${profile.model}`,
      promptVersion: CLAIM_VERIFIER_PROMPT_VERSION,
    };
    if (request.items.length === 0) return { ok: true, verifications: [], verifier };
    if (request.signal?.aborted === true) {
      return { ok: false, reason: 'failed', detail: 'the call was cancelled before it ran' };
    }
    const maxUpstreamRetries =
      request.maxUpstreamRetries ??
      frozenValue(await settingsOf(request), ACP_MAX_UPSTREAM_RETRIES);
    const maxTurns = request.budget.turnsPerClaim * request.items.length;
    const signal = request.signal === undefined ? clock : AbortSignal.any([request.signal, clock]);
    const startedAt = Date.now();
    const code = this.codeTools?.(request.workspace.cwd);
    const result = await getHeadlessRunner(profile.harness).run({
      prompt: verifierPromptOf(
        request.items,
        request.budget,
        request.knownFacts ?? [],
        code?.tools.map((tool) => tool.name) ?? [],
      ),
      cwd: request.workspace.cwd,
      model: profile.model,
      authMode: profile.authMode,
      // A verifier is a judge as far as ANTHROPIC_API_KEY goes (claude-api-key-per-use 3.4).
      apiKeyUse: 'judges',
      ...(profile.effort !== null && { effort: profile.effort }),
      ...fastForRun(profile),
      maxTurns,
      // Read tools only, and no project settings: it reads the code, not the repo's instructions.
      tools: [...CLAIM_VERIFIER_TOOLS],
      allowedTools: [
        ...CLAIM_VERIFIER_TOOLS,
        ...(code?.tools.map((tool) => `mcp__${code.serverName}__${tool.name}`) ?? []),
      ],
      ...(code !== undefined && { sessionTools: code }),
      maxUpstreamRetries,
      settingSources: [],
      subscription: {
        holder: `claim-verifier:${randomUUID()}`,
        leaseKind: 'judge',
        ...(request.workspace.lookOnlyCopy !== undefined && {
          lookOnlyCopy: request.workspace.lookOnlyCopy,
        }),
      },
      signal,
      ...(request.correlationId !== undefined && { correlationId: request.correlationId }),
      identity: {
        purpose: 'claim_verifier',
        ...(request.scope.changeRequestId !== undefined && {
          changeRequestId: request.scope.changeRequestId,
        }),
      },
    });
    // A runner that stopped on the clock without throwing: the clock, not the run, ended it.
    if (clock.aborted && !cancelled(request)) {
      this.logger.warn(
        { claims: request.items.length, stopReason: result.stopReason, timedOut: true },
        'claim_verifier.run_failed',
      );
      return {
        ok: false,
        reason: 'timeout',
        detail: `the verifier's run ran past its ${String(request.budget.msPerClaim * request.items.length)} ms budget`,
      };
    }
    return this.answerOf(request, result, verifier, Date.now() - startedAt);
  }

  // The run's verifications, or why there are none: `budget` for a run that spent its turns,
  // `failed` for one that did not finish on its own end turn or said nothing, `invalid` for a reply
  // not of the shape asked. One outcome line either way.
  private answerOf(
    request: ClaimVerifierRequest,
    result: RunResult,
    verifier: { agent: string; model: string; promptVersion: string },
    durationMs: number,
  ): ClaimVerifierResult {
    const ran = result.stopReason === 'end_turn';
    const read = ran
      ? readJsonReply(result.finalText, verifierAnswerSchema, { mode: 'first_object' })
      : null;
    const run = {
      model: verifier.model,
      promptVersion: verifier.promptVersion,
      claims: request.items.length,
      knownFacts: request.knownFacts?.length ?? 0,
      stopReason: result.stopReason,
      numTurns: result.numTurns,
      durationMs,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      costUsd: result.totalCostUsd,
    };
    this.logger.info({ ...run, answered: read?.ok === true }, 'claim_verifier.asked');
    if (read?.ok === true) {
      return {
        ok: true,
        verifications: verificationsOf(request.items, read.value, request.workspace.cwd),
        verifier,
      };
    }
    const evidence = read?.kind === 'schema' ? read.excerpt : failureEvidence(result.finalText);
    if (result.stopReason === 'max_turns') {
      const detail = `the run spent its ${String(request.budget.turnsPerClaim)} turns per claim before it answered`;
      this.logger.warn(
        { ...run, kind: 'budget', detail, ...(evidence !== undefined && { evidence }) },
        'claim_verifier.reply.failed',
      );
      return { ok: false, reason: 'budget', detail, ...(evidence !== undefined && { evidence }) };
    }
    if (read === null || read.kind === 'empty') {
      const detail = ran ? 'the reply was empty' : `the run stopped on ${result.stopReason}`;
      this.logger.warn(
        {
          ...run,
          kind: read?.kind ?? 'stopped',
          detail,
          ...(evidence !== undefined && { evidence }),
        },
        'claim_verifier.reply.failed',
      );
      return { ok: false, reason: 'failed', detail, ...(evidence !== undefined && { evidence }) };
    }
    this.logger.warn(
      { ...run, kind: read.kind, detail: read.detail, ...(evidence !== undefined && { evidence }) },
      'claim_verifier.reply.invalid',
    );
    return {
      ok: false,
      reason: 'invalid',
      detail: `${read.kind}: ${read.detail}`,
      ...(evidence !== undefined && { evidence }),
    };
  }
}

// The step cancelled the call (read afresh: it may have since the run started).
function cancelled(request: ClaimVerifierRequest): boolean {
  return request.signal?.aborted === true;
}

// The settings the run is held to: the change request's frozen ones, else those at the repository,
// else the global ones.
async function settingsOf(request: ClaimVerifierRequest): Promise<FrozenSettings | null> {
  const { changeRequestId, repositoryId } = request.scope;
  if (changeRequestId !== undefined) return await getFrozenSettings().read(changeRequestId);
  const at =
    repositoryId === undefined ? GLOBAL_SCOPE : { level: 'repository' as const, id: repositoryId };
  return await getSettings().snapshot(at);
}
