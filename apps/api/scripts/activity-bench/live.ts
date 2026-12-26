import { errorMessage } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import {
  type IHeadlessAgentRunner,
  registerHeadlessRunner,
  runFailureOf,
} from '../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { SessionToolHttpHost } from '../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { ClaudeAgentSdkRunner } from '../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeAgentSdkRunner.js';
import { ClaudeSubscriptionLogin } from '../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeSubscriptionLogin.js';
import { StderrTail } from '../../src/agent-execution/infrastructure/agents/harnesses/stderr-tail.js';
import { getLogger } from '../../src/logger.js';
import {
  registerSubscriptionLogin,
  resetSubscriptionLogins,
} from '../../src/models/core/ports/SubscriptionLogin.port.js';
import { getSubscriptionStore } from '../../src/models/core/ports/SubscriptionStore.port.js';
import { resetSubscriptionUsageProbes } from '../../src/models/core/ports/SubscriptionUsageProbe.port.js';
import { SubscriptionGate } from '../../src/models/infrastructure/agents/subscriptions/SubscriptionGate.js';
import {
  developerSurface,
  requireLiveRequest,
} from '../../src/run-insights/core/activity-replay/preparation.js';
import { observedRequestModel } from '../../src/run-insights/core/activity-replay/result.js';
import { scrubSecrets } from '../../src/shared/core/domain/secret-scrub.js';
import { captureWorkspace, workspaceDelta } from '../../src/shared/infrastructure/git/workspace.js';
import { installReplayChecks } from './checks.js';
import { isolatedCodex } from './codex.js';
import { confinedSdk, providerTunnel } from './confinement.js';
import { type CommandRecord, developerRequest, replayFingerprint } from './developer-tools.js';
import { installReplaySubscriptions } from './subscriptions.js';

const liveSchema = z.strictObject({
  developmentUrl: z.string().min(1),
  token: z.string().min(1),
  expected: z.record(z.string(), z.string()),
});
export async function connectLive(
  worktree: string,
  trialRoot: string,
  assignment: Record<string, unknown>,
  host: SessionToolHttpHost,
) {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const { token, developmentUrl, expected } = liveSchema.parse(
    JSON.parse(Buffer.concat(chunks).toString()),
  );
  const credentials = { CLAUDE_CODE_OAUTH_TOKEN: token };
  const logger = getLogger();
  const harness = z.enum(['claude_code', 'codex']).parse(assignment['harness']);
  const tunnel = await providerTunnel(harness);
  resetSubscriptionLogins();
  resetSubscriptionUsageProbes();
  try {
    const stderr = new StderrTail(6, 2048);
    const checks = installReplayChecks(worktree);
    const commands: CommandRecord[] = [];
    let editing = false;
    let before: Awaited<ReturnType<typeof captureWorkspace>> | undefined;
    const runner =
      harness === 'codex'
        ? await isolatedCodex(trialRoot, host, token, tunnel.port)
        : new ClaudeAgentSdkRunner(
            logger,
            () =>
              confinedSdk(
                worktree,
                tunnel.port,
                (chunk) => {
                  stderr.write(chunk);
                },
                editing,
              ),
            undefined,
            undefined,
            credentials,
          );
    const drives: Record<string, unknown>[] = [];
    const observed: IHeadlessAgentRunner = {
      run: async (params) => {
        const drive = {
          startedAt: Date.now(),
          harness,
          model: params.model,
          effort: params.effort,
        };
        try {
          if (editing) before = await captureWorkspace(worktree);
          if (
            editing &&
            (params.cwd !== worktree || !params.sessionTools || !developerSurface(params))
          )
            throw new Error('Developer tool contract changed during subscription routing');
          const result = await runner.run(
            editing ? developerRequest(params, harness, commands) : params,
          );
          drives.push({
            ...drive,
            finishedAt: Date.now(),
            answered:
              harness === 'codex'
                ? observedRequestModel(result.requests)
                : (result.answeredModel ?? result.model),
            turns: result.numTurns,
            usage: result.usage,
            cost: result.totalCostUsd,
            stop: result.stopReason,
          });
          return result;
        } catch (error) {
          const { errorClass, partial } = runFailureOf(error);
          drives.push({
            ...drive,
            finishedAt: Date.now(),
            errorClass,
            error:
              harness === 'codex'
                ? 'Codex session failed'
                : scrubSecrets(
                    [errorMessage(error), stderr.text()]
                      .filter(Boolean)
                      .join('\n')
                      .replaceAll(token, '[redacted]'),
                  ),
            usage: partial?.usage,
            cost: partial?.totalCostUsd,
          });
          throw error;
        }
      },
    };
    const gate = new SubscriptionGate({
      harness,
      runner: observed,
      logger,
      store: getSubscriptionStore,
    });
    if (harness === 'claude_code')
      registerSubscriptionLogin('claude_code', new ClaudeSubscriptionLogin(credentials));
    registerHeadlessRunner(harness, gate);
    const release = await installReplaySubscriptions({
      trialRoot,
      developmentUrl,
      harnesses: [harness],
    });
    let called = false;
    const guarded: IHeadlessAgentRunner = {
      run: (params) => {
        if (called) throw new Error('Multiple live invocations refused');
        const { isolated, ...original } = expected;
        editing = requireLiveRequest(params, worktree, assignment, original);
        if (editing && (!params.sessionTools || !isolated))
          throw new Error('Missing isolated tool contract');
        if (isolated !== replayFingerprint(params, harness).isolated)
          throw new Error('Isolated replay tools changed');
        called = true;
        return gate.run(params);
      },
    };
    return {
      runner: guarded,
      drives,
      network: tunnel.stats,
      checks,
      commands,
      changes: async () =>
        before ? workspaceDelta(before, await captureWorkspace(worktree)) : undefined,
      close: async () => {
        tunnel.close();
        await release();
      },
    };
  } catch (error) {
    tunnel.close();
    throw error;
  }
}
