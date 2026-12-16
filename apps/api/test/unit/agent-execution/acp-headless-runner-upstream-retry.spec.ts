// pipeline-efficiency #5 — a model call that fails upstream is re-prompted on
// the same session, and a run that still dies hands back what it had done.
//
// CR-2's phase-2 code review died on one malformed provider response
// ("Upstream error from Sail Research: invalid or incomplete DSML tool-call
// block"): dsh failed the turn, the step parked, and a person's Resume re-ran
// the whole review from its start.

import type { Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { ModelRequest } from '../../../src/agent-execution/core/domain/agent.js';
import {
  HeadlessRunError,
  type RunParams,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { SessionToolServer } from '../../../src/agent-execution/core/ports/session-tools.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type { LaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { createDshLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/dsh/launch-profile.js';
import { createFakeAcpAgent, type FakeScript } from '../../_helpers/acp/FakeAcpAgent.js';
import { routesThrough } from '../../_helpers/acp/routes.js';

const noop = (): undefined => undefined;
const silentLogger = { warn: noop, info: noop, error: noop, debug: noop } as unknown as Logger;

const SUBMIT = 'submit_code_review';
const UPSTREAM = 'Upstream error from Sail Research: invalid or incomplete DSML tool-call block';

const failedRequest: ModelRequest = {
  index: 1,
  prompt: 1,
  provider: 'openrouter',
  model: '@preset/rogo-deepseek-v4-flash',
  answeredModel: null,
  responseId: null,
  stopReason: null,
  uncachedInputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  toolCalls: [],
  retries: 0,
  startedAt: '2026-09-24T23:55:50.000Z',
  firstTokenAt: '2026-09-24T23:55:52.000Z',
  endedAt: '2026-09-24T23:55:53.000Z',
  error: `PI_AI_ERROR: ${UPSTREAM}`,
};

// The fake fails a prompt the way dsh-acp does: `turn failed: <reason>`.
const upstreamAware: LaunchProfile = {
  id: 'fake',
  command: () => 'fake-agent',
  args: () => [],
  env: () => ({}),
  files: () => [],
  configOptions: () => [],
  toolNames: new Map(),
  untranslatedTools: new Map(),
  resume: 'resume',
  close: true,
  stateDir: (dataDir) => `${dataDir}/harness/fake`,
  upstreamError: (error) => error instanceof Error && error.message.includes('Upstream error'),
  recordedSession: () =>
    Promise.resolve({
      usage: { inputTokens: 5000, outputTokens: 120, totalTokens: 5120 },
      requests: [failedRequest],
    }),
};

function submitTool(): SessionToolServer {
  return {
    serverName: 'code_review',
    tools: [
      {
        name: SUBMIT,
        description: 'Submit the review.',
        inputSchema: { verdict: z.unknown() },
        handler: () => Promise.resolve({ content: [{ type: 'text' as const, text: 'accepted' }] }),
      },
    ],
  };
}

let host: SessionToolHttpHost;
beforeAll(async () => {
  host = new SessionToolHttpHost(silentLogger);
  await host.start();
});
afterAll(async () => {
  await host.close();
});

function setup(
  script: FakeScript,
  profile: LaunchProfile = upstreamAware,
  extra: Partial<RunParams> = {},
) {
  const fake = createFakeAcpAgent({ script });
  const runner = new AcpHeadlessRunner(
    {
      profile,
      routes: routesThrough('openrouter'),
      host,
      dataDir: '/data',
      spawn: () => fake.spawn(),
    },
    silentLogger,
  );
  const params: RunParams = {
    prompt: 'review phase 2',
    cwd: '/data/worktrees/cr-2',
    model: 'openrouter/@preset/rogo-deepseek-v4-flash',
    permissionMode: 'bypassPermissions',
    authMode: 'api_key',
    sessionTools: submitTool(),
    submitTool: SUBMIT,
    ...extra,
  };
  return { fake, run: () => runner.run(params) };
}

const failsUpstream: FakeScript[number] = [
  { kind: 'toolCall', title: 'read' },
  { kind: 'fail', message: UPSTREAM },
];
const submits: FakeScript[number] = [
  { kind: 'mcpCall', tool: SUBMIT, args: { verdict: {} } },
  { kind: 'end', stopReason: 'end_turn' },
];

async function failure(run: () => Promise<unknown>): Promise<HeadlessRunError> {
  const error = await run().then(
    () => null,
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof HeadlessRunError))
    throw new Error(`expected HeadlessRunError, got ${String(error)}`);
  return error;
}

describe('a model call that failed upstream', () => {
  it('is re-prompted on the same session, naming the failure, and the run delivers', async () => {
    const { fake, run } = setup([failsUpstream, submits]);

    const result = await run();

    expect(fake.sessions.size).toBe(1);
    expect(fake.prompts).toHaveLength(2);
    expect(fake.prompts[1]).toContain(UPSTREAM);
    expect(fake.prompts[1]).toContain('Continue from where you left off');
    expect(result.stopReason).toBe('end_turn');
    expect(result.upstreamRetries).toBe(1);
    // A retry is not a completion follow-up.
    expect(result.followUps).toBeUndefined();
    expect(result.turns).toHaveLength(2);
  });

  it('is retried at most twice; the third failure ends the run with what it had', async () => {
    const { fake, run } = setup([failsUpstream, failsUpstream, failsUpstream, submits]);

    const error = await failure(run);

    expect(fake.prompts).toHaveLength(3);
    // The message is the harness's own, verbatim: callers and alert rules read it.
    expect(error.message).toContain(UPSTREAM);
    expect(error.partial?.stopReason).toBe('error');
    expect(error.partial?.upstreamRetries).toBe(2);
    expect(error.partial?.turns).toHaveLength(3);
    expect(error.partial?.requests).toEqual([failedRequest]);
    expect(error.partial?.usage.outputTokens).toBe(120);
  });

  it('is never re-prompted once a submit was accepted', async () => {
    const { fake, run } = setup([
      [
        { kind: 'mcpCall', tool: SUBMIT, args: { verdict: {} } },
        { kind: 'fail', message: UPSTREAM },
      ],
      submits,
    ]);

    const error = await failure(run);

    expect(fake.prompts).toHaveLength(1);
    expect(error.partial?.upstreamRetries).toBeUndefined();
    expect(error.partial?.turns[0]?.toolCalls.map((c) => c.isError)).toEqual([false]);
  });

  it('is not retried on a harness that does not classify upstream errors', async () => {
    const plain: LaunchProfile = { ...upstreamAware };
    delete plain.upstreamError;
    const { fake, run } = setup([failsUpstream, submits], plain);

    const error = await failure(run);

    expect(fake.prompts).toHaveLength(1);
    // Still carries what the run did before it died.
    expect(error.partial?.requests).toEqual([failedRequest]);
  });

  it('is not retried when the failure is something else', async () => {
    const { fake, run } = setup([[{ kind: 'fail', message: 'agent crashed' }], submits]);

    await expect(run()).rejects.toThrow('agent crashed');
    expect(fake.prompts).toHaveLength(1);
  });
});

// _plans/settings-registry/step-execution-limits.md 3.4 — the bound is the
// change request's frozen `harnesses.acp.maxUpstreamRetries`, handed in as
// `RunParams.maxUpstreamRetries`; absent, it is the 2 above.
describe('the upstream-retry bound a run is handed', () => {
  it('0: the first upstream failure ends the run, never re-prompted', async () => {
    const { fake, run } = setup([failsUpstream, submits], upstreamAware, {
      maxUpstreamRetries: 0,
    });

    const error = await failure(run);

    expect(fake.prompts).toHaveLength(1);
    expect(error.message).toContain(UPSTREAM);
    expect(error.partial?.upstreamRetries).toBeUndefined();
  });

  it('4: four retries, where the default would have stopped at two', async () => {
    const { fake, run } = setup(
      [failsUpstream, failsUpstream, failsUpstream, failsUpstream, submits],
      upstreamAware,
      { maxUpstreamRetries: 4 },
    );

    const result = await run();

    expect(fake.prompts).toHaveLength(5);
    expect(result.stopReason).toBe('end_turn');
    expect(result.upstreamRetries).toBe(4);
  });

  it('4: a fifth consecutive failure still ends the run', async () => {
    const { fake, run } = setup(
      [failsUpstream, failsUpstream, failsUpstream, failsUpstream, failsUpstream, submits],
      upstreamAware,
      { maxUpstreamRetries: 4 },
    );

    const error = await failure(run);

    expect(fake.prompts).toHaveLength(5);
    expect(error.partial?.upstreamRetries).toBe(4);
  });
});

describe('dsh classifies upstream failures', () => {
  const dsh = createDshLaunchProfile({ dataDir: '/data' });

  it('names a failed turn as upstream', () => {
    expect(dsh.upstreamError?.(new Error(`Internal error: turn failed: ${UPSTREAM}`))).toBe(true);
  });

  it('leaves an empty turn to the empty-turn rule', () => {
    const empty = new Error(
      'Internal error: turn failed: model "qwen3.8:27b" returned a completed response with no content',
    );
    expect(dsh.upstreamError?.(empty)).toBe(false);
    expect(dsh.emptyTurn?.(empty)).toBe(true);
  });

  it('does not name a harness failure as upstream', () => {
    expect(dsh.upstreamError?.(new Error('acp process exited with code 1'))).toBe(false);
  });
});
