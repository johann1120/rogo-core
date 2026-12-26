import { promises as disk } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  createReplaySession,
  installReplaySubscriptions,
} from '../../scripts/activity-bench/subscriptions.js';
import {
  type RunResult,
  registerHeadlessRunner,
  resetHeadlessRunners,
} from '../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { buildSubprocessEnv } from '../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js';
import { env } from '../../src/env.js';
import {
  registerSubscriptionLogin,
  resetSubscriptionLogins,
} from '../../src/models/core/ports/SubscriptionLogin.port.js';
import {
  getSubscriptionStore,
  registerSubscriptionStore,
  resetSubscriptionStore,
} from '../../src/models/core/ports/SubscriptionStore.port.js';
import { SubscriptionGate } from '../../src/models/infrastructure/agents/subscriptions/SubscriptionGate.js';
import { FakeSubscriptionStore } from '../../src/shared/core/ports/__fakes__/FakeSubscriptionStore.js';

const original = { NODE_ENV: env.NODE_ENV, DATA_DIR: env.DATA_DIR, DATABASE_URL: env.DATABASE_URL };
const developmentUrl = 'postgresql://fixture:fixture@127.0.0.1:19303/rogo_develop';
const harnesses = ['claude_code', 'codex'] as const;
const ignore = (): undefined => undefined;
const logger = { info: ignore, warn: ignore };

afterEach(() => {
  resetHeadlessRunners();
  resetSubscriptionLogins();
  resetSubscriptionStore();
  Object.assign(env, original);
  vi.unstubAllEnvs();
});

function barrier() {
  let done!: () => void;
  const ready = new Promise<void>((resolve) => {
    done = resolve;
  });
  return { ready, done };
}

async function inSession(fs: typeof disk, run: (trialRoot: string) => Promise<void>) {
  const tmp = await fs.mkdtemp(path.join(tmpdir(), 'subscription-test-'));
  try {
    const session = await createReplaySession(tmp);
    for (const [name, value] of Object.entries(session.env)) vi.stubEnv(name, value);
    Object.assign(env, {
      NODE_ENV: 'development',
      DATA_DIR: session.env.DATA_DIR,
      DATABASE_URL: 'postgresql://rogo_replay_fixture@127.0.0.1:12345/rogo_replay_fixture',
    });
    await run(session.trialRoot);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

function answer(model: string): RunResult {
  return {
    finalText: 'done',
    sessionId: 'test',
    model,
    usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 },
    totalCostUsd: 0,
    numTurns: 1,
    durationMs: 1,
    stopReason: 'end_turn',
    transcript: [],
    turns: [],
  };
}

it('shares one remaining development slot across trials on a busy main and fallback', async () => {
  await inSession(disk, async (trialRoot) => {
    const store = new FakeSubscriptionStore();
    await store.ensure(harnesses);
    for (const harness of harnesses) {
      await store.updateSettings(harness, { maxConcurrent: 1 });
      registerSubscriptionLogin(harness, { hasLogin: () => Promise.resolve(true) });
    }
    const existing = await store.acquireLease('claude_code', {
      kind: 'headless',
      holder: 'another-job',
      ttlMs: 90_000,
    });
    const scratch = new FakeSubscriptionStore();
    registerSubscriptionStore(scratch);
    const waiting = barrier();
    const retry = barrier();
    const finish = barrier();
    const started = barrier();
    const seen: string[] = [];
    const held: number[] = [];
    const runner = {
      run: async ({ model, cwd }: { model: string; cwd: string }) => {
        held.push(store.leases.size);
        seen.push(cwd);
        started.done();
        await finish.ready;
        return answer(model);
      },
    };
    const gate = (harness: (typeof harnesses)[number]) =>
      new SubscriptionGate({
        harness,
        runner,
        runners: () => new Map([['codex', runner]]),
        store: getSubscriptionStore,
        logger,
        beat: ignore,
        clock: {
          now: () => 0,
          sleep: () => {
            waiting.done();
            return retry.ready;
          },
        },
      });
    for (const harness of harnesses) registerHeadlessRunner(harness, gate(harness));
    const close = vi.fn(() => Promise.resolve());
    const disconnect = await installReplaySubscriptions(
      { trialRoot, developmentUrl, harnesses },
      () => Promise.resolve({ store, close }),
    );
    const run = (cwd: string) =>
      gate('claude_code').run({
        prompt: 'check',
        model: 'claude-opus-5-5',
        cwd,
        authMode: 'subscription',
        correlationId: cwd,
        subscription: {
          holder: cwd,
          links: [
            {
              index: 1,
              harness: 'codex',
              profile: 'headless-codex-gpt-6-1-sol',
              model: 'gpt-6.1-sol',
              effort: 'medium',
              maxTurns: 300,
              family: 'openai',
            },
          ],
        },
      });
    try {
      const first = run('/trial-a');
      const second = run('/trial-b');
      await Promise.all([started.ready, waiting.ready]);
      expect(seen).toEqual(['/trial-a']);
      expect(store.leases.size).toBe(2);
      finish.done();
      expect((await first).subscription?.link).toBe(1);
      expect(store.leases.size).toBe(1);
      retry.done();
      expect((await second).subscription?.link).toBe(1);
      expect(held).toEqual([2, 2]);
      expect(seen).toEqual(['/trial-a', '/trial-b']);
      expect([...store.leases.values()]).toEqual([existing]);
      expect(scratch.leases.size).toBe(0);
      const installed = getSubscriptionStore();
      await expect(installed.clearLeases('codex')).rejects.toThrow('Cannot administer');
      if (!existing) throw new Error('Missing fixture lease');
      await expect(installed.releaseLease(existing.id)).rejects.toThrow('Cannot administer');
      await installed.setCooldown('codex', {
        until: new Date(Date.now() + 60_000),
        reason: 'unavailable',
      });
      expect((await store.get('codex'))?.cooldown).toBeNull();
      expect((await scratch.get('codex'))?.cooldown?.reason).toBe('unavailable');
    } finally {
      finish.done();
      retry.done();
      await disconnect();
    }
    expect(close).toHaveBeenCalledOnce();
  });
});

it('refuses an absent shared store, unknown login and any other database without leaking its URL', async () => {
  await inSession(disk, async (trialRoot) => {
    const close = vi.fn(() => Promise.resolve());
    const open = vi.fn(() => Promise.resolve({ store: new FakeSubscriptionStore(), close }));
    const setup = (url: string) =>
      installReplaySubscriptions({ trialRoot, developmentUrl: url, harnesses: ['codex'] }, open);
    for (const url of [
      '',
      developmentUrl.replace('rogo_develop', 'rogo'),
      `${developmentUrl}?host=elsewhere`,
      developmentUrl.replace('19303', '5432'),
    ]) {
      await expect(setup(url)).rejects.toThrow('Expected the Core development');
    }
    registerHeadlessRunner(
      'codex',
      new SubscriptionGate({
        harness: 'codex',
        runner: { run: () => Promise.resolve(answer('test')) },
        store: getSubscriptionStore,
        logger,
      }),
    );
    await expect(setup(developmentUrl)).rejects.toThrow('Missing development login');
    expect(open).not.toHaveBeenCalled();
    registerSubscriptionLogin('codex', { hasLogin: () => Promise.resolve(true) });
    vi.stubEnv('REPLAY_LEAK_TEST', developmentUrl);
    await expect(setup(developmentUrl)).rejects.toThrow('outside the environment');
    vi.stubEnv('REPLAY_LEAK_TEST', '');
    await expect(setup(developmentUrl)).rejects.toThrow('Missing development subscription');
    expect(close).toHaveBeenCalledOnce();
  });
});

it('sends only the selected credential to the SDK and keeps the trusted connection private', () => {
  vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'other');
  vi.stubEnv('DATABASE_URL', developmentUrl);
  const caps = { spawnDepth: 1, concurrent: 1 };
  const child = buildSubprocessEnv(caps, 'subscription', {
    CLAUDE_CODE_OAUTH_TOKEN: 'selected',
    DATABASE_URL: developmentUrl,
    ANTHROPIC_API_KEY: 'unrelated',
  });
  expect(child['CLAUDE_CODE_OAUTH_TOKEN']).toBe('selected');
  expect(child['DATABASE_URL']).toBeUndefined();
  expect(child['ANTHROPIC_API_KEY']).toBeUndefined();
  expect(() => buildSubprocessEnv(caps, 'subscription', {})).toThrow(
    'requires CLAUDE_CODE_OAUTH_TOKEN',
  );
});
