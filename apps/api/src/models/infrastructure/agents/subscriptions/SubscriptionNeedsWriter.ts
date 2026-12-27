import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Logger } from 'pino';
import type { HarnessId } from '../../../../agent-execution/core/domain/execution-profile.js';
import { agentConfigForAssignment } from '../../../../agent-execution/core/domain/mapAgentToConfig.js';
import { effectiveMaxTurns } from '../../../../agent-execution/core/domain/run-caps.js';
import { fastForRun } from '../../../../agent-execution/core/domain/run-effort.js';
import type { IHeadlessAgentRunner } from '../../../../agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  type NeedsWriter,
  type NeedsWriterScope,
  NeedsWriterUnavailableError,
} from '../../../../change-requests/core/ports/NeedsWriter.port.js';
import { defaultHeadlessRunCaps } from '../../../../platform/core/domain/settings/headless-limits.js';
import { failureEvidence } from '../../../../shared/core/domain/failure-evidence.js';
import type { Agent } from '../../../../shared/core/domain/types.js';
import { SubscriptionsUnavailableError } from '../../../core/domain/subscriptions/errors.js';
import { resolveLinks } from './links.js';

export const INTAKE_NEEDS_ACTIVITY = 'intake_needs';

export interface SubscriptionNeedsWriterDeps {
  readonly agentOf: (scope: NeedsWriterScope) => Promise<Agent | null>;
  readonly runner: (harness: HarnessId) => IHeadlessAgentRunner;
  readonly logger: Pick<Logger, 'info' | 'warn'>;
}

export class SubscriptionNeedsWriter implements NeedsWriter {
  constructor(private readonly deps: SubscriptionNeedsWriterDeps) {}

  async write(prompt: string, scope: NeedsWriterScope): Promise<string> {
    const agent = await this.deps.agentOf(scope);
    if (agent?.type !== 'model') {
      throw new NeedsWriterUnavailableError(
        'no_agent',
        `the '${INTAKE_NEEDS_ACTIVITY}' activity is assigned no model agent`,
      );
    }
    const config = agentConfigForAssignment(agent);
    if (config.mode !== 'headless' || config.model === null || config.authMode === null) {
      throw new NeedsWriterUnavailableError(
        'no_agent',
        `the '${INTAKE_NEEDS_ACTIVITY}' agent '${agent.name}' is not a headless model with an authMode`,
      );
    }
    const caps = defaultHeadlessRunCaps();
    const maxTurns = effectiveMaxTurns(config, caps);
    const { links } = resolveLinks(config.subscriptionFallbacks ?? [], caps);
    const cwd = await mkdtemp(path.join(os.tmpdir(), 'rogo-intake-needs-'));
    const startedAt = Date.now();
    try {
      const result = await this.deps.runner(config.harness).run({
        prompt,
        cwd,
        model: config.model,
        authMode: config.authMode,
        apiKeyUse: 'intake',
        ...(config.effort !== null && { effort: config.effort }),
        ...fastForRun(config),
        ...(maxTurns !== null && { maxTurns }),
        tools: [],
        settingSources: [],
        subscription: {
          holder: `intake-needs:${randomUUID()}`,
          leaseKind: 'judge',
          ...(links.length > 0 && { links }),
        },
        identity: { purpose: INTAKE_NEEDS_ACTIVITY },
      });
      const model = `${result.subscription?.harness ?? config.harness}/${result.subscription?.model ?? config.model}`;
      this.deps.logger.info(
        {
          intakeId: scope.intakeId,
          agent: agent.name,
          model,
          stopReason: result.stopReason,
          numTurns: result.numTurns,
          durationMs: Date.now() - startedAt,
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          costUsd: result.totalCostUsd,
        },
        'cr_intake.needs.asked',
      );
      if (result.stopReason !== 'end_turn') {
        const evidence = failureEvidence(result.finalText);
        this.deps.logger.warn(
          {
            intakeId: scope.intakeId,
            model,
            stopReason: result.stopReason,
            ...(evidence !== undefined && { evidence }),
          },
          'cr_intake.needs.run_stopped',
        );
        throw new Error(`the needs writer's run stopped on ${result.stopReason}`);
      }
      return result.finalText;
    } catch (error) {
      if (error instanceof SubscriptionsUnavailableError) throw unavailableOf(error);
      throw error;
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }
}

function unavailableOf(error: SubscriptionsUnavailableError): NeedsWriterUnavailableError {
  const links = error.skipped.map((link) => `${link.harness}/${link.model}`).join(', ');
  if (error.why === 'all_busy') return new NeedsWriterUnavailableError('busy', links);
  const login = error.skipped.filter((link) => link.reason === 'needs_login');
  if (login.length > 0 && login.length === error.skipped.length) {
    return new NeedsWriterUnavailableError('not_logged_in', links);
  }
  return new NeedsWriterUnavailableError('unavailable', error.message);
}
