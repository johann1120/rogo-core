// Codex runs through the shared ACP runner, against the scripted fake agent
// (_plans/subscription-fallback/design.md, D2, D3, D6; Phase 4): no route is resolved, Rogo's MCP
// server reaches Codex in its config and not on `session/new`, the plan's usage limit ends the run
// `exhausted` with its reset and is never re-prompted, and a refused login ends it `auth`.
// With its rollout on disk (CR-15), a finished, cancelled or failed drive carries one null-start
// request per complete token_usage_record, read by the real profile's `recordedSession`.

import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  HeadlessRunError,
  type RunParams,
  type RunResult,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { runPartialOf } from '../../../src/agent-execution/core/ports/run-partial.js';
import type { SessionToolServer } from '../../../src/agent-execution/core/ports/session-tools.js';
import { AcpHeadlessRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import type { LaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { SessionToolHttpHost } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { createCodexLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/codex/launch-profile.js';
import { READ_ONLY_DISALLOWED_TOOLS } from '../../../src/change-requests/core/structured-contract/read-only-tools.js';
import { createFakeAcpAgent, type FakeScript } from '../../_helpers/acp/FakeAcpAgent.js';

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

function submitTool(): SessionToolServer {
  return {
    serverName: 'developer',
    tools: [
      {
        name: 'report_step',
        description: 'Report.',
        inputSchema: { step: z.unknown() },
        handler: () => Promise.resolve({ content: [{ type: 'text' as const, text: 'ok' }] }),
      },
    ],
  };
}

// `dataDir`: the real `recordedSession`, reading the rollout under it; absent, no rollout on a desk.
function setup(script: FakeScript, over: Partial<RunParams> = {}, dataDir?: string) {
  const envs: Record<string, string | undefined>[] = [];
  const codex = createCodexLaunchProfile({
    dataDir: dataDir ?? '/data',
    codexPath: () => '/codex/bin/codex',
    modelCatalog: () =>
      JSON.stringify({ models: [{ slug: 'gpt-6.3-astra', tool_mode: 'code_mode_only' }] }),
  });
  const profile: LaunchProfile = {
    ...codex,
    command: () => 'codex-acp',
    env: (run, parent) => {
      const env = codex.env(run, parent);
      envs.push(env);
      return env;
    },
    ...(dataDir === undefined && { recordedSession: () => Promise.resolve(null) }),
    planUsage: () => Promise.resolve(null),
  };
  const fake = createFakeAcpAgent({ script });
  const runner = new AcpHeadlessRunner(
    {
      profile,
      ownsModelAccess: true,
      routes: {
        route: () => Promise.reject(new Error('a Codex run asked for a route')),
        entryById: () => Promise.resolve(null),
      },
      host,
      dataDir: dataDir ?? '/data',
      spawn: () => fake.spawn(),
    },
    quiet,
  );
  const params: RunParams = {
    prompt: 'implement phase 1',
    cwd: '/data/worktrees/cr-1',
    model: 'gpt-6.1-sol',
    effort: 'high',
    permissionMode: 'bypassPermissions',
    authMode: 'subscription',
    sessionTools: submitTool(),
    submitTool: 'report_step',
    ...over,
  };
  return { fake, envs, run: () => runner.run(params) };
}

describe('a Codex run over ACP', () => {
  it('refuses the complete oversized initial input before starting Codex, as bad_request', async () => {
    const { fake, envs, run } = setup([[]], {
      prompt: 'x'.repeat(1_048_570),
      systemPromptAppend: 'schema',
    });
    const error = await run().catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(HeadlessRunError);
    expect(error).toMatchObject({
      errorClass: 'bad_request',
      cause: {
        name: 'PromptInputTooLargeError',
        harness: 'codex',
        actualCharacters: 1_048_583,
        maxCharacters: 1_048_576,
      },
    });
    expect(fake.prompts).toEqual([]);
    expect(envs).toEqual([]);
  });

  it('accepts the declared Unicode boundary unchanged at the final Codex send', async () => {
    const text = '🦊'.repeat(1_048_576);
    const { fake, run } = setup([[]], { prompt: text });
    expect((await run()).stopReason).toBe('end_turn');
    expect(fake.prompts).toEqual([text]);
  });

  it("runs with no route, and Rogo's MCP server goes in its config, not on session/new", async () => {
    const { fake, envs, run } = setup([
      [
        { kind: 'toolCall', title: 'exec_command' },
        { kind: 'end', stopReason: 'end_turn' },
      ],
    ]);

    const result = await run();

    expect(result.stopReason).toBe('end_turn');
    expect(result).not.toHaveProperty('provider');
    const sessions = [...fake.sessions.values()];
    expect(sessions.map((s) => s.mcpServers)).toEqual([[]]);
    const config = JSON.parse(envs[0]?.['CODEX_CONFIG'] ?? '{}') as {
      mcp_servers?: Record<string, { url: string }>;
    };
    expect(Object.keys(config.mcp_servers ?? {})).toEqual(['developer']);
    expect(config.mcp_servers?.['developer']?.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//);
  });

  it('ends exhausted, with the reset the limit names, and is never re-prompted', async () => {
    const { fake, run } = setup([
      [
        {
          kind: 'fail',
          message:
            'You’ve hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 9:33 AM. usageLimitExceeded',
        },
      ],
      [{ kind: 'end', stopReason: 'end_turn' }],
    ]);

    const failure = await run().catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(HeadlessRunError);
    expect((failure as HeadlessRunError).errorClass).toBe('exhausted');
    expect((failure as HeadlessRunError).resetsAt).toBeInstanceOf(Date);
    expect((failure as HeadlessRunError).partial).not.toBeNull();
    expect(fake.prompts).toHaveLength(1);
  });

  it('a look-only run is launched with no shell and no script tool; a command it asks for is denied and it still delivers', async () => {
    const lookOnly: Partial<RunParams> = {
      tools: ['Read', 'Grep', 'Glob'],
      disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
      lookOnly: 'checked',
    };
    const reads = setup(
      [
        [
          { kind: 'text', text: 'Read it.' },
          { kind: 'end', stopReason: 'end_turn' },
        ],
      ],
      lookOnly,
    );
    const result = await reads.run();
    expect(reads.fake.permissionAsks).toBe(0);
    expect(result.finalText).toBe('Read it.');
    const config = JSON.parse(reads.envs[0]?.['CODEX_CONFIG'] ?? '{}') as Record<string, unknown>;
    expect(config['features']).toMatchObject({ shell_tool: false });
    expect(String(config['model_catalog_json'])).toMatch(/codex-model-catalog\.json$/);
    expect(config['web_search']).toBe('disabled');

    const asked = setup(
      [
        [
          { kind: 'toolCall', title: 'exec_command', permission: true },
          { kind: 'text', text: ' Approved without it.' },
          { kind: 'end', stopReason: 'end_turn' },
        ],
      ],
      lookOnly,
    );
    const delivered = await asked.run();
    expect(delivered.finalText).toContain('rejected exec_command');
    expect(delivered.finalText).toContain('Approved without it.');
    expect(asked.fake.permissionAsks).toBe(1);
  });

  it('ends auth on a refused login', async () => {
    const { run } = setup([[{ kind: 'fail', message: 'Authentication required' }]]);
    const failure = await run().catch((error: unknown) => error);
    expect((failure as HeadlessRunError).errorClass).toBe('auth');
  });
});

const FIXTURE = path.join(import.meta.dirname, '../../fixtures/codex/rollout-0.159.3.jsonl');
// eslint-disable-next-line security/detect-non-literal-fs-filename -- the repo's own fixture.
const fixture = await readFile(FIXTURE, 'utf8');
// A record codex is still writing when the run is read.
const TORN =
  '{"timestamp":"2026-01-05T09:05:00.000Z","type":"token_usage_record","payload":{"turn_';

// A data dir whose rollout for the run's thread is written the moment the session opens.
async function withRollout(): Promise<{ dataDir: string; params: Partial<RunParams> }> {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'codex-acp-rollout-'));
  const day = path.join(dataDir, 'harness', 'codex', 'sessions', '2026', '01', '05');
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the spec's own temp folder.
  await mkdir(day, { recursive: true });
  return {
    dataDir,
    params: {
      onSessionStarted: async ({ providerSessionId }) => {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- the spec's own temp folder.
        await writeFile(
          path.join(day, `rollout-2026-01-05T09-00-00-${providerSessionId}.jsonl`),
          fixture + TORN,
        );
      },
    },
  };
}

function expectFixtureRequests(requests: RunResult['requests']): void {
  expect(requests).toHaveLength(11);
  expect(requests?.map((r) => r.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  expect(requests?.every((r) => r.startedAt === null && r.firstTokenAt === null)).toBe(true);
  expect(requests?.every((r) => r.model === 'gpt-6.1-sol' && r.provider === null)).toBe(true);
  expect(requests?.reduce((sum, r) => sum + r.outputTokens, 0)).toBe(1811);
}

describe("a Codex run's requests, off its rollout", () => {
  it('a finished drive carries every complete record and ignores the unfinished tail', async () => {
    const { dataDir, params } = await withRollout();
    const { run } = setup([[{ kind: 'end', stopReason: 'end_turn' }]], params, dataDir);
    const result = await run();
    expect(result.stopReason).toBe('end_turn');
    expectFixtureRequests(result.requests);
    expect(result.usage).toMatchObject({ inputTokens: 1_062_624, outputTokens: 1811 });
  });

  it('a cancelled drive files the same requests with its cancel', async () => {
    const { dataDir, params } = await withRollout();
    const controller = new AbortController();
    const { fake, run } = setup(
      [[{ kind: 'hold', tickMs: 5 }]],
      { ...params, signal: controller.signal },
      dataDir,
    );
    const running = run().catch((error: unknown) => error);
    await vi.waitFor(() => {
      expect(fake.prompts).toHaveLength(1);
    });
    controller.abort();
    const failure = await running;
    expect(failure).not.toBeInstanceOf(HeadlessRunError);
    expectFixtureRequests(runPartialOf(failure)?.requests);
  });

  it('a failed drive keeps its requests on the error’s partial', async () => {
    const { dataDir, params } = await withRollout();
    const { run } = setup([[{ kind: 'fail', message: 'stream disconnected' }]], params, dataDir);
    const failure = await run().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(HeadlessRunError);
    expectFixtureRequests((failure as HeadlessRunError).partial?.requests);
  });
});
