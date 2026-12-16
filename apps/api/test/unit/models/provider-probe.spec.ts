// Is a provider up (llm-provider-design D11; implementation plan 4.3, 4.4): a
// pass is kept 30 s and a failure never is, and a run whose provider has no
// host or no answer fails before anything is spawned, naming it.

import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { HeadlessRunError } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type { LaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import type { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { ProviderUnavailableError } from '../../../src/models/core/domain/providers/errors.js';
import { ProviderUnreachableError } from '../../../src/models/core/ports/ProviderDiscovery.port.js';
import type { ProbeResult } from '../../../src/models/core/ports/ProviderProbe.port.js';
import { CachingProviderProbe } from '../../../src/models/infrastructure/CachingProviderProbe.js';
import { routesThrough } from '../../_helpers/acp/routes.js';

const TARGET = {
  id: 'splash',
  baseURL: 'https://splash.test/v1',
  keyed: false,
  kind: 'openai_compatible',
  wire: 'chat_completions',
} as const;

describe('CachingProviderProbe', () => {
  it('keeps a pass for its ttl, and asks again after', async () => {
    const answers = vi.fn(() => Promise.resolve());
    let now = 0;
    const probe = new CachingProviderProbe({ answers }, 30_000, () => now);
    expect(await probe.probe(TARGET)).toEqual({ ok: true });
    now = 29_999;
    await probe.probe(TARGET);
    expect(answers).toHaveBeenCalledTimes(1);
    now = 30_000;
    await probe.probe(TARGET);
    expect(answers).toHaveBeenCalledTimes(2);
  });

  it('keeps no failure: a Resume after the host is back asks again', async () => {
    const answers = vi
      .fn()
      .mockRejectedValueOnce(
        new ProviderUnreachableError(TARGET.baseURL, 'GET … failed: fetch failed', 'unreachable'),
      )
      .mockImplementationOnce(() => Promise.resolve());
    const probe = new CachingProviderProbe({ answers }, 30_000, () => 0);
    expect(await probe.probe(TARGET)).toEqual({
      ok: false,
      reason: 'GET … failed: fetch failed',
      errorClass: 'unreachable',
    });
    expect(await probe.probe(TARGET)).toEqual({ ok: true });
  });
});

const noop = (): undefined => undefined;

describe('a run whose provider does not answer', () => {
  const logger = { warn: noop, info: noop, error: vi.fn(), debug: noop } as unknown as Logger;
  const profile: LaunchProfile = {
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
  };

  function runnerAnswering(answer: ProbeResult) {
    const spawn = vi.fn(() => {
      throw new Error('spawned');
    });
    const runner = new AcpHeadlessRunner(
      {
        profile,
        routes: routesThrough('splash'),
        probe: { probe: () => Promise.resolve(answer) },
        host: {} as SessionToolHttpHost,
        dataDir: '/data',
        spawn,
      },
      logger,
    );
    const run = () =>
      runner.run({
        prompt: 'x',
        cwd: '/wt',
        model: 'splash/qwen',
        permissionMode: 'bypassPermissions',
        authMode: 'none',
      });
    return { run, spawn };
  }

  it('fails before the spawn, naming the provider, its URL and why', async () => {
    const { run, spawn } = runnerAnswering({
      ok: false,
      reason: 'GET https://splash.fixture/v1/models failed: no answer within 5 s.',
      errorClass: 'timeout',
    });
    const failure = run();
    // A run that never reached a session carries its class and no partial
    // (subscription-fallback D6); the cause is the probe's own error.
    const thrown = await failure.catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(HeadlessRunError);
    expect((thrown as HeadlessRunError).cause).toBeInstanceOf(ProviderUnavailableError);
    expect(thrown).toMatchObject({ errorClass: 'timeout', partial: null });
    await expect(failure).rejects.toThrow(
      /provider 'splash' at https:\/\/splash.fixture\/v1 is not answering: .*no answer within 5 s/,
    );
    expect(spawn).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'splash', errorClass: 'timeout' }),
      'harness.run.error',
    );
  });

  it('still runs when the model list is only rate-limited: the request itself may pass', async () => {
    const { run, spawn } = runnerAnswering({
      ok: false,
      reason: 'GET … answered 429.',
      errorClass: 'rate_limited',
    });
    await expect(run()).rejects.toThrow('spawned');
    expect(spawn).toHaveBeenCalled();
  });
});
