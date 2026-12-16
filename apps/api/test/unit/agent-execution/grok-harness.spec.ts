// The Grok harness (_plans/subscription-fallback/design.md, D2, D7; Phase 5): its launch profile —
// no credential reaches the child, the contract's tool surface as grok's allowlist (the one hold on
// a read-only run in the container), the model then a clamped effort — its login check, its error
// classes, its session usage, and a run over the fake agent with the instructions at the head of
// the first prompt and the allowlist on `session/new`.

import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type {
  HeadlessRunError,
  RunParams,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type { LaunchRun } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { grokErrorClass } from '../../../src/agent-execution/infrastructure/agents/harnesses/grok/error-class.js';
import {
  createGrokLaunchProfile,
  grokEffort,
  grokToolAllowlist,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/grok/launch-profile.js';
import {
  GrokSubscriptionLogin,
  isGrokPlanLogin,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/grok/login.js';
import {
  grokSessionDir,
  readGrokSession,
  requestsOfGrokSession,
  usageOfGrokSession,
  usdOfGrokTicks,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/grok/session-usage.js';
import { READ_ONLY_DISALLOWED_TOOLS } from '../../../src/change-requests/core/structured-contract/read-only-tools.js';
import { DEVELOPER_TOOLS } from '../../../src/change-requests/core/structured-contract/write-tools.js';
import * as logger from '../../../src/logger.js';
import { createFakeAcpAgent, type FakeScript } from '../../_helpers/acp/FakeAcpAgent.js';

const profile = createGrokLaunchProfile({ dataDir: '/data', binary: () => 'grok' });

function run(over: Partial<LaunchRun> = {}): LaunchRun {
  return {
    model: 'grok-4.6',
    route: null,
    contextWindow: null,
    effort: 'medium',
    permissionMode: 'bypassPermissions',
    authMode: 'subscription',
    settingSources: [],
    systemPromptAppend: 'You review code.',
    tools: ['Read', 'Grep', 'Glob'],
    disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
    cwd: '/data/worktrees/cr-1',
    mcp: null,
    tmpDir: '/data/run-tmp',
    ...over,
  };
}

describe('the Grok launch profile', () => {
  it('starts grok agent stdio with its home, no updater, no telemetry, no credential', () => {
    expect(profile.args(run())).toEqual(['--no-auto-update', 'agent', '--always-approve', 'stdio']);
    const env = profile.env(run(), {
      PATH: '/usr/bin',
      HOME: '/home/node',
      XAI_API_KEY: 'xai',
      GROK_CODE_XAI_API_KEY: 'xai-legacy',
      OPENAI_API_KEY: 'sk',
      CLAUDE_CODE_OAUTH_TOKEN: 'oauth',
    });
    expect(env).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/node',
      GROK_HOME: '/data/harness/grok',
      GROK_DISABLE_AUTOUPDATER: '1',
      GROK_TELEMETRY_ENABLED: 'false',
      GROK_TELEMETRY_TRACE_UPLOAD: 'false',
    });
    expect(profile.instructionsInPrompt).toBe(true);
    expect(profile.stateDir('/data')).toBe('/data/harness/grok');
  });

  it("turns the contract's tool surface into grok's allowlist: a reviewer reads only", () => {
    expect(profile.sessionMeta?.(run())).toEqual({
      agentProfile: {
        name: 'rogo',
        description: 'A Rogo activity, on the tools its contract allows.',
        tools: ['read_file', 'grep', 'list_dir'],
      },
    });
    const developer = grokToolAllowlist(run({ tools: DEVELOPER_TOOLS, disallowedTools: [] }));
    expect(developer).toEqual(
      expect.arrayContaining(['read_file', 'write', 'search_replace', 'run_terminal_command']),
    );
    expect(developer).not.toContain('spawn_subagent');
    expect(profile.sessionMeta?.(run({ tools: null, disallowedTools: [] }))).toBeNull();
  });

  it('sets the model, then an effort it takes', () => {
    expect(profile.configOptions(run())).toEqual([
      { id: 'model', value: 'grok-4.6' },
      { id: 'reasoning_effort', value: 'medium' },
    ]);
    expect(grokEffort('max', 'grok-4.6')).toBe('xhigh');
    expect(grokEffort('xhigh', 'grok-4.5')).toBe('high');
  });
});

describe('the Grok login check', () => {
  const plan = { 'https://auth.x.ai::b1a0': { key: 'tok', auth_mode: 'oauth', email: null } };

  it('takes an auth.x.ai entry with its key, and nothing else', async () => {
    expect(isGrokPlanLogin(plan)).toBe(true);
    expect(isGrokPlanLogin({ 'https://other.example::x': { key: 'tok' } })).toBe(false);
    expect(isGrokPlanLogin({ 'https://auth.x.ai::b1a0': { key: '' } })).toBe(false);
    expect(isGrokPlanLogin({})).toBe(false);

    const home = await mkdtemp(path.join(tmpdir(), 'grok-home-'));
    expect(await new GrokSubscriptionLogin(home).hasLogin()).toBe(false);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a temp dir of its own.
    await writeFile(path.join(home, 'auth.json'), JSON.stringify(plan));
    expect(await new GrokSubscriptionLogin(home).hasLogin()).toBe(true);
  });
});

function rpcError(code: number, message: string, data?: unknown): Error {
  return Object.assign(new Error(message), { code, ...(data !== undefined && { data }) });
}

describe("Grok's error classes", () => {
  it('reads each failure grok 1.0.46 sends', () => {
    expect(
      grokErrorClass(
        rpcError(
          -32_003,
          'Rate limited',
          'API error (status 429 Too Many Requests): rate_limit: slow down',
        ),
      ),
    ).toBe('rate_limited');
    expect(
      grokErrorClass(
        rpcError(
          -32_003,
          'Rate limited',
          "API error (status 429): You've hit the rate limit for your plan. Upgrade your account or try again later.",
        ),
      ),
    ).toBe('exhausted');
    expect(
      grokErrorClass(
        rpcError(-32_603, 'Internal error', {
          message: 'API error (status 402 Payment Required): …',
          http_status: 402,
        }),
      ),
    ).toBe('exhausted');
    expect(
      grokErrorClass(
        rpcError(
          -32_603,
          'Internal error',
          'Unauthorized (401) from https://cli-chat-proxy.grok.com/v1/responses: Invalid or expired credentials',
        ),
      ),
    ).toBe('auth');
    expect(
      grokErrorClass(rpcError(-32_603, 'Internal error', { message: 'x', http_status: 503 })),
    ).toBe('server_error');
    expect(
      grokErrorClass(rpcError(-32_603, 'Internal error', { message: 'x', http_status: 400 })),
    ).toBe('bad_request');
    expect(grokErrorClass(new Error('something else'))).toBe('unknown');
  });
});

describe("Grok's session usage", () => {
  it('reads the session totals', () => {
    expect(
      usageOfGrokSession({
        sessionId: 's',
        session: { inputTokens: 1002, outputTokens: 50, cachedReadTokens: 200, totalTokens: 1052 },
        turns: [],
      }),
    ).toEqual({ inputTokens: 1002, outputTokens: 50, totalTokens: 1052, cachedInputTokens: 200 });
    expect(usageOfGrokSession({ sessionId: 's' })).toBeNull();
  });
});

// CR-16 — one model request per usage.json turn. The fixture is SYNTHETIC (its `_provenance`):
// no Grok runtime or login exists where CR-16 was built, and the operator ruled that no real
// capture is made for this CR, so it follows `grok usage`'s documented envelope (runtime 1.0.46,
// model grok-4.6) rather than a capture, and the turn mapping is an unverified assumption. Cache is
// read the way the totals already are: `usageOfGrokSession` files the session's `inputTokens` as
// `TokenUsage.inputTokens`, which holds the cached share, so a turn's `inputTokens` does too and
// its uncached input is `inputTokens − cachedReadTokens`. Fixture: 59 800 input of which 42 200
// cached, 1 490 output — the sums of its four turns. A real capture that says otherwise fails the
// reconcile and records no requests, never a double count.
// The live smoke (`pnpm harness:smoke -- --harness grok --model grok-4.6`) is not run for CR-16:
// no Grok runtime, login or account exists and Grok is not in use, so by the operator's ruling it
// is deferred to Grok's first use. Until then these cases and the fake-ACP driver specs are the
// evidence; native turn parsing is unproven.
const fixturePath = path.join(import.meta.dirname, '../../fixtures/grok-usage-session.json');
async function fixture(): Promise<Record<string, unknown>> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the spec's own fixture.
  return JSON.parse(await readFile(fixturePath, 'utf8')) as Record<string, unknown>;
}

function warnSpy() {
  const warn = vi.fn<(fields: unknown, event: string) => void>();
  const spy = vi
    .spyOn(logger, 'getLogger')
    .mockReturnValue({ warn, info: noop, error: noop, debug: noop } as unknown as Logger);
  return {
    warn,
    restore: () => {
      spy.mockRestore();
    },
  };
}

describe("Grok's usage.json turns as model requests", () => {
  it('gives four requests, in file order, whose tokens reconcile with the session totals', async () => {
    const record = await fixture();
    const requests = requestsOfGrokSession(record, 'grok-4.6');
    const usage = usageOfGrokSession(record);

    expect(requests.map((r) => r.index)).toEqual([1, 2, 3, 4]);
    const sum = (pick: (r: (typeof requests)[number]) => number) =>
      requests.reduce((total, r) => total + pick(r), 0);
    expect(sum((r) => r.uncachedInputTokens + r.cachedInputTokens)).toBe(usage?.inputTokens);
    expect(sum((r) => r.cachedInputTokens)).toBe(usage?.cachedInputTokens);
    expect(sum((r) => r.outputTokens)).toBe(usage?.outputTokens);
    expect(requests[1]).toMatchObject({ uncachedInputTokens: 2700, cachedInputTokens: 11_800 });
  });

  it('takes the prompt from first-seen identity, the run model where a turn names none, and nothing it lacks', async () => {
    const requests = requestsOfGrokSession(await fixture(), 'grok-4.6');

    expect(requests.map((r) => r.prompt)).toEqual([1, 1, 2, 2]);
    for (const request of requests) {
      expect(request).toMatchObject({
        provider: null,
        model: 'grok-4.6',
        answeredModel: null,
        responseId: null,
        stopReason: null,
        startedAt: null,
        firstTokenAt: null,
        endedAt: null,
        toolCalls: [],
        retries: 0,
        error: null,
      });
    }
    const own = requestsOfGrokSession(
      {
        session: { inputTokens: 10, outputTokens: 1 },
        turns: [
          { inputTokens: 4, outputTokens: 1, model: 'grok-4.5', startedAt: '2026-11-09T10:00:00Z' },
          { inputTokens: 6 },
        ],
      },
      'grok-4.6',
    );
    expect(own.map((r) => [r.model, r.prompt, r.startedAt])).toEqual([
      ['grok-4.5', 1, '2026-11-09T10:00:00Z'],
      ['grok-4.6', 1, null],
    ]);
  });

  it('keeps valid ticks as estimated USD and leaves every other tick value unpriced', async () => {
    const requests = requestsOfGrokSession(await fixture(), 'grok-4.6');
    expect(requests.map((r) => [r.costUsd ?? null, r.costSource ?? null])).toEqual([
      [1.2, 'estimated'],
      [null, null],
      [null, null],
      [0.345, 'estimated'],
    ]);

    expect(usdOfGrokTicks(12_000_000_000)).toBe(1.2);
    expect(usdOfGrokTicks(1)).toBe(1e-10);
    for (const bad of [
      0,
      undefined,
      -5,
      1.5,
      '12000000000',
      Number.MAX_SAFE_INTEGER + 1,
      1e14,
      Number.NaN,
    ]) {
      expect(usdOfGrokTicks(bad)).toBeNull();
    }
  });

  it('a bad tick alone keeps its turn, unpriced', () => {
    const requests = requestsOfGrokSession(
      {
        session: { inputTokens: 10, outputTokens: 2 },
        turns: [
          { inputTokens: 5, outputTokens: 1, costUsdTicks: -3 },
          { inputTokens: 5, outputTokens: 1, costUsdTicks: 'lots' },
        ],
      },
      'grok-4.6',
    );
    expect(requests).toHaveLength(2);
    expect(requests.every((r) => r.costUsd === undefined)).toBe(true);
  });

  it('a malformed turn, or edited counts, give no requests, the same totals and one warn line', async () => {
    const record = await fixture();
    const turns = record['turns'] as Record<string, unknown>[];
    const cases: [string, Record<string, unknown>][] = [
      ['turn_not_an_object', { ...record, turns: [...turns.slice(0, 3), 'oops'] }],
      [
        'turn_count_invalid',
        { ...record, turns: [{ ...turns[0], inputTokens: -1 }, ...turns.slice(1)] },
      ],
      [
        'turn_count_invalid',
        { ...record, turns: [{ ...turns[0], outputTokens: '12' }, ...turns.slice(1)] },
      ],
      [
        'turn_cached_above_input',
        { ...record, turns: [{ ...turns[0], cachedReadTokens: 99_999 }, ...turns.slice(1)] },
      ],
      [
        'turns_do_not_reconcile',
        { ...record, turns: [{ ...turns[0], outputTokens: 301 }, ...turns.slice(1)] },
      ],
      ['turns_do_not_reconcile', { ...record, turns: turns.slice(0, 3) }],
      ['turns_not_a_list', { ...record, turns: { first: turns[0] } }],
      ['turns_not_a_list', { ...record, turns: undefined }],
      ['turns_empty_with_totals', { ...record, turns: [] }],
    ];
    for (const [reason, edited] of cases) {
      const { warn, restore } = warnSpy();
      try {
        expect(requestsOfGrokSession(edited, 'grok-4.6')).toEqual([]);
        expect(usageOfGrokSession(edited)).toEqual(usageOfGrokSession(record));
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith(
          { reason, sessionId: '00000000-0000-4000-8000-000000000016' },
          'grok.session_usage.turns_unusable',
        );
      } finally {
        restore();
      }
    }
  });

  it('no turns is no requests and no warn line when the session spent nothing', () => {
    const { warn, restore } = warnSpy();
    try {
      expect(
        requestsOfGrokSession(
          { session: { inputTokens: 0, outputTokens: 0 }, turns: [] },
          'grok-4.6',
        ),
      ).toEqual([]);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it("is what the launch profile's recordedSession returns, read once; null for no or a malformed record", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), 'rogo-grok-usage-'));
    const onDisk = createGrokLaunchProfile({ dataDir, binary: () => 'grok' });
    const cwd = '/data/worktrees/cr-16';
    const dir = grokSessionDir(path.join(dataDir, 'harness', 'grok'), cwd, 's-grok');
    /* eslint-disable security/detect-non-literal-fs-filename -- the spec's own temp folder. */
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'usage.json'), await readFile(fixturePath, 'utf8'));
    /* eslint-enable security/detect-non-literal-fs-filename */

    const recorded = await onDisk.recordedSession?.({
      sessionId: 's-grok',
      cwd,
      model: 'grok-4.6',
    });

    const record = await fixture();
    expect(recorded).toEqual({
      usage: usageOfGrokSession(record),
      requests: requestsOfGrokSession(record, 'grok-4.6'),
    });
    expect(recorded?.requests).toHaveLength(4);
    expect(
      await onDisk.recordedSession?.({ sessionId: 'none', cwd, model: 'grok-4.6' }),
    ).toBeNull();

    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the spec's own temp folder.
    await writeFile(path.join(dir, 'usage.json'), '{ not json');
    const { warn, restore } = warnSpy();
    try {
      expect(
        await readGrokSession(path.join(dataDir, 'harness', 'grok'), cwd, 's-grok', 'grok-4.6'),
      ).toBeNull();
      expect(warn.mock.calls.map((call) => call[1])).toEqual(['grok.session_usage.malformed']);
    } finally {
      restore();
    }
  });
});

const noop = (): undefined => undefined;
const quiet = { warn: noop, info: noop, error: noop, debug: noop } as unknown as Logger;
let host: SessionToolHttpHost;
beforeAll(async () => {
  host = new SessionToolHttpHost(quiet);
  await host.start();
});
afterAll(async () => {
  await host.close();
});

function runner(script: FakeScript) {
  const fake = createFakeAcpAgent({ script });
  const acp = new AcpHeadlessRunner(
    {
      profile: { ...profile, recordedSession: () => Promise.resolve(null) },
      ownsModelAccess: true,
      routes: {
        route: () => Promise.reject(new Error('a Grok run asked for a route')),
        entryById: () => Promise.resolve(null),
      },
      host,
      dataDir: '/data',
      spawn: () => fake.spawn(),
    },
    quiet,
  );
  const params: RunParams = {
    prompt: 'Review phase 1.',
    cwd: '/data/worktrees/cr-1',
    systemPromptAppend: 'You review code.',
    model: 'grok-4.6',
    effort: 'medium',
    permissionMode: 'bypassPermissions',
    authMode: 'subscription',
    tools: ['Read', 'Grep', 'Glob'],
    disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
  };
  return { fake, run: () => acp.run(params) };
}

describe('a Grok run over ACP', () => {
  it('sends the allowlist on session/new and the instructions at the head of the first prompt', async () => {
    const { fake, run: go } = runner([[{ kind: 'end', stopReason: 'end_turn' }]]);

    const result = await go();

    expect(result.stopReason).toBe('end_turn');
    expect([...fake.sessions.values()].map((s) => s.meta)).toEqual([
      {
        agentProfile: {
          name: 'rogo',
          description: 'A Rogo activity, on the tools its contract allows.',
          tools: ['read_file', 'grep', 'list_dir'],
        },
      },
    ]);
    expect(fake.prompts[0]).toBe('You review code.\n\n---\n\nReview phase 1.');
  });

  it('ends rate_limited on a bare 429 after its own retry', async () => {
    const { run: go } = runner([
      [{ kind: 'fail', message: 'Rate limited API error (status 429)' }],
    ]);
    const failure = await go().catch((error: unknown) => error);
    expect((failure as HeadlessRunError).errorClass).toBe('rate_limited');
  });
});
