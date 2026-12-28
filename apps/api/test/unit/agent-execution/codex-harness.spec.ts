// The Codex harness (_plans/subscription-fallback/design.md, D2, D7; Phase 4): its launch profile
// for a fixed run — no credential reaches the child, Rogo's MCP server goes in its own config, the
// mode, model and a clamped effort in that order, a read-only run read-only and shell-less unless
// it runs in a copy of the worktree — its
// login check, its error classes and reset time, and its usage read off the app server and off its
// own rollout record.

import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type LaunchRun,
  oversizedEnvEntries,
  promptWithInstructions,
  type ReportedToolCall,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import {
  codexErrorClass,
  codexResetsAt,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/codex/error-class.js';
import {
  codexConfig,
  codexEffort,
  codexScriptCall,
  codexShellCall,
  createCodexLaunchProfile,
  lookOnlyCatalog,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/codex/launch-profile.js';
import {
  CodexSubscriptionLogin,
  isPlanLogin,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/codex/login.js';
import {
  planUsageOfRollout,
  requestsOfRollout,
  scriptCallsOfRollout,
  usageOfRollout,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/codex/rollout.js';
import { usageOfRateLimits } from '../../../src/agent-execution/infrastructure/agents/harnesses/codex/usage-probe.js';
import { READ_ONLY_DISALLOWED_TOOLS } from '../../../src/change-requests/core/structured-contract/read-only-tools.js';
import { DEVELOPER_TOOLS } from '../../../src/change-requests/core/structured-contract/write-tools.js';
import { getLogger } from '../../../src/logger.js';

const CATALOG = JSON.stringify({
  models: [{ slug: 'gpt-6.3-astra', tool_mode: 'code_mode_only', context_window: 400_000 }],
});
const profile = createCodexLaunchProfile({
  dataDir: '/data',
  codexPath: () => '/codex/bin/codex',
  modelCatalog: () => CATALOG,
});

function run(over: Partial<LaunchRun> = {}): LaunchRun {
  return {
    model: 'gpt-6.1-sol',
    route: null,
    contextWindow: null,
    effort: 'high',
    permissionMode: 'bypassPermissions',
    authMode: 'subscription',
    settingSources: [],
    systemPromptAppend: 'You implement the phase.',
    tools: DEVELOPER_TOOLS,
    disallowedTools: [],
    cwd: '/data/worktrees/cr-1',
    mcp: [{ name: 'developer', url: 'http://127.0.0.1:4100/mcp/abc', token: 'tok-1' }],
    tmpDir: '/data/run-tmp',
    ...over,
  };
}

const PARENT: NodeJS.ProcessEnv = {
  PATH: '/usr/bin',
  HOME: '/home/node',
  OPENAI_API_KEY: 'sk-x',
  CODEX_API_KEY: 'sk-y',
  XAI_API_KEY: 'xai-z',
  GROK_CODE_XAI_API_KEY: 'xai-w',
  ANTHROPIC_API_KEY: 'sk-ant',
  CLAUDE_CODE_OAUTH_TOKEN: 'oauth',
  ROGO_PROVIDER_OPENROUTER_KEY: 'or',
  DEFAULT_AUTH_REQUEST: 'api-key',
};

describe('the Codex launch profile', () => {
  it('starts codex-acp with nothing but its home, the pinned CLI and the run config', () => {
    const env = profile.env(run(), PARENT);
    expect(Object.keys(env).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'CODEX_CONFIG',
      'CODEX_HOME',
      'CODEX_PATH',
      'HOME',
      'NO_BROWSER',
      'PATH',
    ]);
    expect(env).toMatchObject({
      CODEX_HOME: '/data/harness/codex',
      CODEX_PATH: '/codex/bin/codex',
      NO_BROWSER: '1',
    });
    expect(profile.args(run())).toEqual([]);
    expect(profile.files(run())).toEqual([]);
    expect(profile.mcpInConfig).toBe(true);
    expect(profile.stateDir('/data')).toBe('/data/harness/codex');
  });

  it("puts the plan-only login and Rogo's MCP server in CODEX_CONFIG", () => {
    expect(JSON.parse(profile.env(run(), PARENT)['CODEX_CONFIG'] ?? '{}')).toEqual({
      forced_login_method: 'chatgpt',
      analytics: { enabled: false },
      project_doc_max_bytes: 0,
      mcp_servers: {
        developer: {
          url: 'http://127.0.0.1:4100/mcp/abc',
          http_headers: { Authorization: 'Bearer tok-1' },
          required: true,
          startup_timeout_sec: 20,
          tool_timeout_sec: 360,
          omit_tools_from: ['deferred'],
          default_tools_approval_mode: 'approve',
        },
      },
    });
  });

  it('mounts every server of a hosted session, each with its own token', () => {
    const hosted = run({
      tools: [],
      mcp: [
        { name: 'rogo-cr', url: 'http://127.0.0.1:4100/mcp/cr', token: 'tok-cr' },
        { name: 'rogo-work', url: 'http://127.0.0.1:4100/mcp/work', token: 'tok-work' },
      ],
    });
    expect(codexConfig(hosted)['mcp_servers']).toMatchObject({
      'rogo-cr': {
        url: 'http://127.0.0.1:4100/mcp/cr',
        http_headers: { Authorization: 'Bearer tok-cr' },
        default_tools_approval_mode: 'approve',
      },
      'rogo-work': {
        url: 'http://127.0.0.1:4100/mcp/work',
        http_headers: { Authorization: 'Bearer tok-work' },
        default_tools_approval_mode: 'approve',
      },
    });
  });

  // CR-18, CR-20: a design step's instructions with its output schema (~149 KB) in CODEX_CONFIG
  // passed the kernel's 128 KiB cap on one environment string, and the spawn failed with E2BIG.
  it('takes the instructions in the first prompt, never in its environment', () => {
    const instructions = `${'x'.repeat(150 * 1024)} the solution design`;
    const big = run({ systemPromptAppend: instructions });
    const env = profile.env(big, PARENT);
    expect(profile.instructionsInPrompt).toBe(true);
    expect(JSON.stringify(env)).not.toContain('the solution design');
    expect(oversizedEnvEntries(env)).toEqual([]);
    // The client's guard names an entry past the cap instead of a bare E2BIG.
    expect(oversizedEnvEntries({ ...env, CODEX_CONFIG: instructions })).toEqual([
      { name: 'CODEX_CONFIG', bytes: Buffer.byteLength(`CODEX_CONFIG=${instructions}`) + 1 },
    ]);
    expect(promptWithInstructions(profile, 'The task.', instructions, false)).toBe(
      `${instructions}\n\n---\n\nThe task.`,
    );
    // A resumed session already holds them.
    expect(promptWithInstructions(profile, 'The task.', instructions, true)).toBe('The task.');
  });

  it('a read-only run is read-only and shell-less; a project run keeps AGENTS.md', () => {
    const readOnly = run({
      tools: ['Read', 'Grep', 'Glob'],
      disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
      settingSources: ['project'],
      mcp: [],
      systemPromptAppend: null,
    });
    expect(JSON.parse(profile.env(readOnly, PARENT)['CODEX_CONFIG'] ?? '{}')).toEqual({
      forced_login_method: 'chatgpt',
      analytics: { enabled: false },
      features: { shell_tool: false },
    });
    expect(profile.configOptions(readOnly)[0]).toEqual({ id: 'mode', value: 'read-only' });
  });

  it('disables built-in tool features and configures only the evidence server for a no-tools ask', () => {
    const evidence = run({
      tools: [],
      settingSources: [],
      mcp: [
        { name: 'rogo_ask_evidence', url: 'http://127.0.0.1:4100/mcp/ask', token: 'ask-token' },
      ],
    });
    const config = JSON.parse(profile.env(evidence, PARENT)['CODEX_CONFIG'] ?? '{}') as Record<
      string,
      unknown
    >;
    expect(config).toMatchObject({
      project_doc_max_bytes: 0,
      features: {
        shell_tool: false,
        view_image: false,
        multi_agent: false,
        multi_agent_v2: false,
      },
      web_search: 'disabled',
      agents: { enabled: false },
      tools: {
        update_plan: { enabled: false },
        experimental_request_user_input: { enabled: false },
      },
    });
    expect(Object.keys(config['mcp_servers'] as Record<string, unknown>)).toEqual([
      'rogo_ask_evidence',
    ]);
    expect(profile.configOptions(evidence)[0]).toEqual({ id: 'mode', value: 'read-only' });
  });

  it('a run in a copy that is permitted a writing tool keeps full access and its shell', () => {
    const writes = run({ lookOnly: 'checked' });
    const config = JSON.parse(profile.env(writes, PARENT)['CODEX_CONFIG'] ?? '{}') as Record<
      string,
      unknown
    >;
    expect(config['features']).toBeUndefined();
    expect(config['model_catalog_json']).toBeUndefined();
    expect(profile.files(writes)).toEqual([]);
    expect(profile.configOptions(writes)[0]).toEqual({ id: 'mode', value: 'agent-full-access' });
  });

  it('a look-only run is launched with no shell and no script tool', () => {
    const inCopy = run({
      tools: ['Read', 'Grep', 'Glob'],
      disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
      lookOnly: 'checked',
    });
    const config = JSON.parse(profile.env(inCopy, PARENT)['CODEX_CONFIG'] ?? '{}') as Record<
      string,
      unknown
    >;
    expect(config['features']).toMatchObject({ shell_tool: false });
    expect(config['model_catalog_json']).toBe('/data/run-tmp/codex-model-catalog.json');
    expect(config['web_search']).toBe('disabled');
    expect(profile.configOptions(inCopy)[0]).toEqual({ id: 'mode', value: 'read-only' });
    const [catalog] = profile.files(inCopy);
    expect(catalog?.path).toBe('/data/run-tmp/codex-model-catalog.json');
    const models = (JSON.parse(catalog?.content ?? '{}') as { models?: { tool_mode?: string }[] })
      .models;
    expect(models?.map((model) => model.tool_mode)).toEqual(['direct']);
    expect(JSON.parse(catalog?.content ?? '{}')).toMatchObject({
      models: [{ slug: 'gpt-6.3-astra', context_window: 400_000 }],
    });
    expect(config['features']).toEqual({
      shell_tool: false,
      view_image: false,
      multi_agent: false,
      multi_agent_v2: false,
      apps: false,
      image_generation: false,
    });
  });

  it('reads the catalog once, and fails the launch closed when it names no model', () => {
    let reads = 0;
    const counted = createCodexLaunchProfile({
      dataDir: '/data',
      codexPath: () => '/codex/bin/codex',
      modelCatalog: () => {
        reads += 1;
        return CATALOG;
      },
    });
    const lookOnly = run({
      tools: ['Read', 'Grep', 'Glob'],
      disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
      lookOnly: 'checked',
    });
    counted.files(lookOnly);
    counted.files(lookOnly);
    counted.files(run());
    expect(reads).toBe(1);
    const empty = createCodexLaunchProfile({
      dataDir: '/data',
      codexPath: () => '/codex/bin/codex',
      modelCatalog: () => '{"models":[]}',
    });
    expect(() => empty.files(lookOnly)).toThrow(/names no model/);
    expect(() => lookOnlyCatalog('not json')).toThrow();
  });

  it('sets the mode, then the model, then an effort the model takes', () => {
    expect(profile.configOptions(run())).toEqual([
      { id: 'mode', value: 'agent-full-access' },
      { id: 'model', value: 'gpt-6.1-sol' },
      { id: 'reasoning_effort', value: 'high' },
      { id: 'fast-mode', value: 'off' },
    ]);
    expect(profile.configOptions(run({ permissionMode: 'acceptEdits' }))[0]?.value).toBe(
      'workspace-write',
    );
    expect(profile.configOptions(run({ effort: null }))).toHaveLength(3);
    expect(codexEffort('max', 'gpt-5.5')).toBe('xhigh');
    expect(codexEffort('none', 'gpt-6-luna')).toBe('low');
    expect(codexEffort('xhigh', 'gpt-6-luna')).toBe('xhigh');
  });

  it('asks for the fast speed only when the run does, whatever its effort', () => {
    const asked = [run(), run({ fast: false }), run({ fast: true, effort: 'medium' })];
    expect(asked.map((one) => profile.configOptions(one).at(-1))).toEqual([
      { id: 'fast-mode', value: 'off' },
      { id: 'fast-mode', value: 'off' },
      { id: 'fast-mode', value: 'fast' },
    ]);
  });

  // model-step-tools 12.3: Codex 0.159.3 has command rules (execpolicy `prefix_rule`), but loads
  // them only from its config layers' `rules/` folders — its home (the shared login), a trusted
  // project's `.codex/` (inside the worktree) and `/etc/codex` — never from a run's own directory,
  // and codex-acp 2.1.1 passes no rules path. So a contract's command rule is not written for a
  // Codex run: the run keeps its shell, which it reads and searches with (review finding 3), and
  // the turn audit's `shell_git_write` / `shell_edit` count is the measure
  // (`_docs/code-harness-architecture.md`, "Shell command rules").
  it('a command rule writes nothing for Codex: the shell stays, no rules file, no config for it', () => {
    const plain = run();
    const ruled = run({ disallowedTools: ['Bash(git:*)', 'Bash(sed -i:*)'] });
    expect(profile.files(ruled)).toEqual([]);
    expect(profile.env(ruled, PARENT)['CODEX_CONFIG']).toBe(
      profile.env(plain, PARENT)['CODEX_CONFIG'],
    );
    expect(profile.configOptions(ruled)).toEqual(profile.configOptions(plain));
    expect(profile.args(ruled)).toEqual(profile.args(plain));
  });
});

function call(over: Partial<ReportedToolCall>): ReportedToolCall {
  return { name: 'exec_command', title: '', kind: 'execute', input: {}, locations: [], ...over };
}

function line(payload: Record<string, unknown>): string {
  return JSON.stringify({ timestamp: '2026-12-22T10:00:00.000Z', type: 'response_item', payload });
}

describe("Codex's script tool, as codex-acp 2.1.1 and the rollout report it", () => {
  const call = { name: 'read_file', title: 'read_file', kind: 'other', input: {}, locations: [] };

  it('reads a call made from inside an exec cell by its id', () => {
    expect(codexScriptCall({ ...call, id: 'exec-7' })).toBe('read_file, called from an exec cell');
    expect(codexScriptCall({ ...call, id: 'call_7' })).toBeNull();
    expect(codexScriptCall(call)).toBeNull();
    expect(profile.scriptCall?.({ ...call, id: 'exec-7' })).toBe(
      'read_file, called from an exec cell',
    );
  });

  it('reads every exec cell off the rollout, complete lines only', () => {
    const rollout = [
      line({ type: 'custom_tool_call', name: 'exec', call_id: 'call_a', input: 'text(6*7)' }),
      line({ type: 'custom_tool_call', name: 'apply_patch', call_id: 'call_b', input: '*** x' }),
      line({ type: 'function_call', name: 'exec_command', call_id: 'call_c', arguments: '{}' }),
      line({ type: 'custom_tool_call', name: 'exec', input: 'tools.read_file({})' }),
      line({ type: 'custom_tool_call', name: 'exec', call_id: 'call_torn', input: 'x' }).slice(
        0,
        40,
      ),
    ].join('\n');
    expect(scriptCallsOfRollout(rollout)).toEqual([
      { id: 'call_a', script: 'text(6*7)' },
      { id: 'exec-cell-2', script: 'tools.read_file({})' },
    ]);
    expect(scriptCallsOfRollout('')).toEqual([]);
  });
});

describe("Codex's shell calls, as codex-acp 2.1.1 reports them (12.1)", () => {
  it('a command it did not parse: the line with its shell prefix', () => {
    expect(
      codexShellCall(
        call({ title: 'git status', input: { command: "/bin/bash -lc 'git status'", cwd: '/w' } }),
      ),
    ).toEqual({ command: "/bin/bash -lc 'git status'", paths: [] });
  });

  it('a parsed read, search or listing: its path, with no command', () => {
    expect(
      codexShellCall(
        call({ kind: 'read', title: "Read file '/w/_rogo/a.md'", locations: ['/w/_rogo/a.md'] }),
      ),
    ).toEqual({ command: null, paths: ['/w/_rogo/a.md'] });
    expect(
      codexShellCall(call({ kind: 'search', title: "Search for 'x' in _rogo/rules" })),
    ).toEqual({
      command: null,
      paths: ['_rogo/rules'],
    });
    expect(codexShellCall(call({ kind: 'search', title: "Search in '_rogo'" }))).toEqual({
      command: null,
      paths: ['_rogo'],
    });
    expect(codexShellCall(call({ kind: 'read', title: "List files in 'src'" }))).toEqual({
      command: null,
      paths: ['src'],
    });
    expect(codexShellCall(call({ kind: 'search', title: 'Search' }))).toEqual({
      command: null,
      paths: [],
    });
  });

  it('stdin to a running command, a patch and an MCP call are no shell call', () => {
    expect(codexShellCall(call({ name: 'write_stdin', input: { chars: 'y' } }))).toBeNull();
    expect(codexShellCall(call({ name: 'apply_patch', kind: 'edit' }))).toBeNull();
    expect(codexShellCall(call({ name: 'mcp.developer.report_step', kind: 'other' }))).toBeNull();
    // The profile reads a call as `codexShellCall` does.
    const read = call({ kind: 'read', title: "Read file 'a'", locations: ['a'] });
    expect(profile.shellCall?.(read)).toEqual(codexShellCall(read));
  });
});

describe('the Codex login check', () => {
  const chatgpt = {
    auth_mode: 'chatgpt',
    OPENAI_API_KEY: null,
    tokens: { id_token: 'a', access_token: 'b', refresh_token: 'c', account_id: 'd' },
    last_refresh: '2026-10-03T00:00:00Z',
  };

  it('takes a ChatGPT login, and refuses an API key or nothing', async () => {
    expect(isPlanLogin(chatgpt)).toBe(true);
    expect(isPlanLogin({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-dummy' })).toBe(false);
    expect(isPlanLogin({ ...chatgpt, OPENAI_API_KEY: 'sk-dummy' })).toBe(false);
    expect(isPlanLogin(null)).toBe(false);

    const home = await mkdtemp(path.join(tmpdir(), 'codex-home-'));
    expect(await new CodexSubscriptionLogin(home).hasLogin()).toBe(false);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a temp dir of its own.
    await writeFile(
      path.join(home, 'auth.json'),
      JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk' }),
    );
    expect(await new CodexSubscriptionLogin(home).hasLogin()).toBe(false);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a temp dir of its own.
    await writeFile(path.join(home, 'auth.json'), JSON.stringify(chatgpt));
    expect(await new CodexSubscriptionLogin(home).hasLogin()).toBe(true);
  });
});

// The prompt errors codex-acp 2.1.1 sends (spike 2026-10-03), as the ACP client raises them.
function rpcError(
  code: number,
  message: string,
  data?: unknown,
): Error & { code: number; data?: unknown } {
  return Object.assign(new Error(message), { code, ...(data !== undefined && { data }) });
}

describe("Codex's error classes", () => {
  const usageLimit = rpcError(-32_603, 'Internal error', {
    message:
      'You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 9:33 AM.',
    codexErrorInfo: 'usageLimitExceeded',
  });

  it('reads the usage limit as exhausted, with the reset it names', () => {
    expect(codexErrorClass(usageLimit)).toBe('exhausted');
    const now = new Date(2026, 9, 3, 8, 0, 0);
    expect(codexResetsAt(usageLimit, now)).toEqual(new Date(2026, 9, 3, 9, 33, 0));
    const after = new Date(2026, 9, 3, 10, 0, 0);
    expect(codexResetsAt(usageLimit, after)).toEqual(new Date(2026, 9, 4, 9, 33, 0));
  });

  it('allows configured failover when workspace discovery refuses login', () => {
    const denied = rpcError(-32_603, 'Internal error', {
      message: 'workspace routing discovery unauthorized (401)',
    });
    expect(codexErrorClass(denied)).toBe('auth');
  });

  it('a refused login, the process exiting and anything else', () => {
    expect(codexErrorClass(rpcError(-32_000, 'Authentication required'))).toBe('auth');
    expect(
      codexErrorClass(
        rpcError(
          -32_603,
          'Internal error',
          'Your access token could not be refreshed because your refresh token was already used.',
        ),
      ),
    ).toBe('auth');
    expect(codexErrorClass(rpcError(1001, 'Codex process has exited with code 1: boom'))).toBe(
      'unreachable',
    );
    expect(codexErrorClass(new Error('something else'))).toBe('unknown');
    expect(codexResetsAt(rpcError(-32_000, 'Authentication required'))).toBeNull();
  });
});

describe("Codex's usage", () => {
  const observedAt = new Date('2026-10-03T05:00:00.000Z');

  it('reads account/rateLimits/read as a snapshot', () => {
    expect(
      usageOfRateLimits(
        {
          ordinaryUsageAllowed: true,
          rateLimits: {
            limitId: 'codex',
            primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1_791_013_200 },
            secondary: { usedPercent: 63.5, windowDurationMins: 10_080, resetsAt: 1_791_122_400 },
            credits: { hasCredits: false, unlimited: false, balance: null },
            planType: 'plus',
          },
        },
        observedAt,
      ),
    ).toEqual({
      windows: [
        { name: 'five_hour', usedPercent: 42, resetsAt: new Date(1_791_013_200_000) },
        { name: 'seven_day', usedPercent: 63.5, resetsAt: new Date(1_791_122_400_000) },
      ],
      source: 'account/rateLimits/read',
      observedAt,
      overage: false,
    });
  });

  it('infers overage from included usage refused while paid credits are on hand', () => {
    expect(
      usageOfRateLimits(
        {
          ordinaryUsageAllowed: false,
          rateLimits: {
            primary: null,
            secondary: null,
            credits: { hasCredits: true, unlimited: false },
          },
        },
        observedAt,
      ).overage,
    ).toBe(true);
  });

  it("reads the last rate limits and the run's tokens off its rollout record", () => {
    const rollout = [
      JSON.stringify({ type: 'session_meta', payload: { id: 't-1' } }),
      JSON.stringify({
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 7 },
          },
          rate_limits: {
            primary: { used_percent: 10, window_minutes: 300, resets_at: 1_791_013_200 },
            secondary: null,
            credits: null,
          },
        },
      }),
      JSON.stringify({
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { input_tokens: 214, cached_input_tokens: 90, output_tokens: 30 },
          },
          rate_limits: {
            primary: { used_percent: 12, window_minutes: 300, resets_at: 1_791_013_200 },
            secondary: { used_percent: 70, window_minutes: 10_080, resets_at: 1_791_122_400 },
            credits: { has_credits: false, unlimited: false },
          },
        },
      }),
      '',
    ].join('\n');
    expect(planUsageOfRollout(rollout, observedAt)).toEqual({
      windows: [
        { name: 'five_hour', usedPercent: 12, resetsAt: new Date(1_791_013_200_000) },
        { name: 'seven_day', usedPercent: 70, resetsAt: new Date(1_791_122_400_000) },
      ],
      source: 'codex rollout',
      observedAt,
      overage: false,
    });
    expect(usageOfRollout(rollout)).toEqual({
      inputTokens: 214,
      outputTokens: 30,
      totalTokens: 244,
      cachedInputTokens: 90,
    });
    expect(planUsageOfRollout('{"type":"session_meta"}', observedAt)).toBeNull();
  });
});

// A scrubbed rollout from the pinned 0.159.3 runtime (CR-15): its turn contexts, its eleven
// token_usage_records and its cumulative token_counts, nothing else.
const FIXTURE = path.join(import.meta.dirname, '../../fixtures/codex/rollout-0.159.3.jsonl');
// eslint-disable-next-line security/detect-non-literal-fs-filename -- the repo's own fixture.
const fixture = await readFile(FIXTURE, 'utf8');
const fixtureLines = fixture.split('\n').filter((line) => line !== '');
const observedAtFixed = new Date('2026-01-05T10:00:00.000Z');

function usageLine(over: {
  turn?: string | null;
  response?: string | null;
  timestamp?: unknown;
  usage?: Record<string, unknown>;
}): string {
  return JSON.stringify({
    timestamp: 'timestamp' in over ? over.timestamp : '2026-01-05T09:00:00.000Z',
    type: 'token_usage_record',
    payload: {
      turn_id: over.turn === undefined ? 'turn-a' : over.turn,
      response_id: over.response === undefined ? 'resp-1' : over.response,
      usage: over.usage ?? { input_tokens: 100, cached_input_tokens: 40, output_tokens: 9 },
    },
  });
}

function contextLine(turn: string, model?: string): string {
  return JSON.stringify({
    timestamp: '2026-01-05T09:00:00.000Z',
    type: 'turn_context',
    payload: model === undefined ? { turn_id: turn } : { turn_id: turn, model },
  });
}

const complete = (...lines: string[]): string => `${lines.join('\n')}\n`;

// The `harness.state.line_skipped` lines a call wrote, as their logged fields.
function spySkips(): { fields: () => Record<string, unknown>[]; all: () => unknown[][] } {
  const debug = vi.spyOn(getLogger(), 'debug');
  return {
    all: () => debug.mock.calls,
    fields: () =>
      debug.mock.calls
        .filter((call) => call[1] === 'harness.state.line_skipped')
        .map((call) => call[0] as Record<string, unknown>),
  };
}

const reasonsOf = (fields: Record<string, unknown>[]): string[] =>
  fields.map((field) => (field['err'] as Error).message);

const modelsOf = (text: string): (string | null)[] => requestsOfRollout(text).map((r) => r.model);

describe("Codex's model requests, off its rollout record", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('the eleven fixture requests sum to the last cumulative total (R3)', () => {
    const requests = requestsOfRollout(fixture);
    expect(requests).toHaveLength(11);
    const sum = (pick: (r: (typeof requests)[number]) => number): number =>
      requests.reduce((total, request) => total + pick(request), 0);
    expect(sum((r) => r.uncachedInputTokens + r.cachedInputTokens)).toBe(1_062_624);
    expect(sum((r) => r.cachedInputTokens)).toBe(862_720);
    expect(sum((r) => r.outputTokens)).toBe(1811);
    expect(usageOfRollout(fixture)).toEqual({
      inputTokens: 1_062_624,
      outputTokens: 1811,
      totalTokens: 1_064_435,
      cachedInputTokens: 862_720,
    });
  });

  it('each record is one null-start request with its own tokens, response id and end', () => {
    const requests = requestsOfRollout(fixture);
    const records = fixtureLines
      .map((line) => JSON.parse(line) as { type: string; timestamp: string; payload: never })
      .filter((line) => line.type === 'token_usage_record') as unknown as {
      timestamp: string;
      payload: {
        response_id: string;
        usage: {
          input_tokens: number;
          cached_input_tokens: number;
          output_tokens: number;
          reasoning_output_tokens: number;
        };
      };
    }[];
    expect(records).toHaveLength(11);
    records.forEach((record, i) => {
      const { usage } = record.payload;
      expect(requests.at(i)).toEqual({
        index: i + 1,
        prompt: expect.any(Number) as number,
        provider: null,
        model: 'gpt-6.1-sol',
        answeredModel: null,
        responseId: record.payload.response_id,
        stopReason: null,
        uncachedInputTokens: usage.input_tokens - usage.cached_input_tokens,
        cachedInputTokens: usage.cached_input_tokens,
        // Reasoning is already inside output, never added again.
        outputTokens: usage.output_tokens,
        toolCalls: [],
        retries: 0,
        startedAt: null,
        firstTokenAt: null,
        endedAt: new Date(record.timestamp).toISOString(),
        error: null,
      });
    });
    expect(requests.map((r) => r.prompt)).toEqual([1, 1, 1, 1, 1, 2, 2, 3, 3, 4, 4]);
    expect(requests.reduce((total, r) => total + r.outputTokens, 0)).toBe(1811);
  });

  it('reads only complete top-level token_usage_record lines', () => {
    const nested = JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: { total_token_usage: { input_tokens: 5, cached_input_tokens: 0, output_tokens: 1 } },
      },
    });
    const torn = usageLine({ response: 'resp-2' });
    const text = `${complete(contextLine('turn-a', 'gpt-6.1-sol'), nested, '', usageLine({}))}${torn}`;
    const requests = requestsOfRollout(text);
    expect(requests.map((r) => r.responseId)).toEqual(['resp-1']);
    // The torn tail, once its newline lands, is the next request.
    expect(requestsOfRollout(`${text}\n`).map((r) => r.responseId)).toEqual(['resp-1', 'resp-2']);
    expect(requestsOfRollout(torn)).toEqual([]);
  });

  it('takes the model only from the latest same-turn context before the record', () => {
    expect(modelsOf(complete(usageLine({})))).toEqual([null]);
    expect(modelsOf(complete(usageLine({}), contextLine('turn-a', 'gpt-6.1-sol')))).toEqual([null]);
    expect(modelsOf(complete(contextLine('turn-b', 'gpt-6.1-sol'), usageLine({})))).toEqual([null]);
    expect(
      modelsOf(
        complete(contextLine('turn-a', 'gpt-6.1-sol'), contextLine('turn-a'), usageLine({})),
      ),
    ).toEqual([null]);
    expect(
      modelsOf(
        complete(
          contextLine('turn-a', 'gpt-6.1-sol'),
          usageLine({ response: 'r1' }),
          contextLine('turn-b', 'gpt-6-luna'),
          usageLine({ turn: 'turn-b', response: 'r2' }),
          contextLine('turn-a', 'GPT-6.1-Sol-2026'),
          usageLine({ response: 'r3' }),
          usageLine({ turn: null, response: 'r4' }),
        ),
      ),
    ).toEqual(['gpt-6.1-sol', 'gpt-6-luna', 'GPT-6.1-Sol-2026', null]);
  });

  it('numbers accepted records and gives prompt slots by first-seen turn', () => {
    const requests = requestsOfRollout(
      complete(
        contextLine('turn-a', 'm'),
        usageLine({ response: 'r1' }),
        usageLine({ turn: null, response: 'r2' }),
        usageLine({ turn: 'turn-b', response: 'r3' }),
        usageLine({ turn: 'turn-c', response: 'r1' }),
        usageLine({ turn: 'turn-d', usage: { input_tokens: 1 } }),
        usageLine({ turn: null, response: null }),
        usageLine({ response: null }),
        usageLine({ turn: 'turn-b', response: 'r4' }),
      ),
    );
    expect(requests.map((r) => [r.index, r.prompt, r.responseId])).toEqual([
      [1, 1, 'r1'],
      [2, 2, 'r2'],
      [3, 3, 'r3'],
      [4, 4, null],
      [5, 1, null],
      [6, 3, 'r4'],
    ]);
  });

  it('a repeated response id takes no index; a rejected one never suppresses a later good one', () => {
    const requests = requestsOfRollout(
      complete(
        usageLine({ response: 'r1', timestamp: '2026-01-05T09:00:00' }),
        usageLine({ response: 'r1' }),
        usageLine({ response: 'r1' }),
        usageLine({ response: 'r2' }),
      ),
    );
    expect(requests.map((r) => [r.index, r.responseId])).toEqual([
      [1, 'r1'],
      [2, 'r2'],
    ]);
  });

  it('skips invalid counts and timestamps, with no coercion, clamping or zero', () => {
    const bad: Record<string, unknown>[] = [
      { cached_input_tokens: 0, output_tokens: 1 },
      { input_tokens: '10', cached_input_tokens: 0, output_tokens: 1 },
      { input_tokens: -1, cached_input_tokens: 0, output_tokens: 1 },
      { input_tokens: 10.5, cached_input_tokens: 0, output_tokens: 1 },
      { input_tokens: 10, cached_input_tokens: 0, output_tokens: Number.POSITIVE_INFINITY },
      { input_tokens: 10, cached_input_tokens: 11, output_tokens: 1 },
    ];
    const badTimes: unknown[] = [
      '2026-01-05T09:00:00',
      'not a time',
      '2026-13-45T09:00:00Z',
      1_767_603_600,
      null,
    ];
    const text = complete(
      ...bad.map((usage, i) => usageLine({ usage, response: `c${String(i)}` })),
      ...badTimes.map((timestamp, i) => usageLine({ timestamp, response: `t${String(i)}` })),
      usageLine({ timestamp: '2026-01-05T10:00:00+01:00', response: 'ok' }),
    );
    const requests = requestsOfRollout(text);
    expect(requests).toEqual([
      expect.objectContaining({ index: 1, responseId: 'ok', endedAt: '2026-01-05T09:00:00.000Z' }),
    ]);
  });

  it('appending records or completing a tail never changes an earlier request', () => {
    const full = requestsOfRollout(fixture);
    for (let n = 1; n <= fixtureLines.length; n++) {
      const prefix = complete(...fixtureLines.slice(0, n));
      const part = requestsOfRollout(prefix);
      expect(part).toEqual(full.slice(0, part.length));
      // Half of the next line written: the same requests.
      const next = fixtureLines.at(n);
      if (next !== undefined) expect(requestsOfRollout(prefix + next.slice(0, 40))).toEqual(part);
    }
    // Three appends after the fixture, each keeping every earlier request.
    let text = fixture;
    let before = full;
    for (const response of ['x1', 'x2', 'x1', 'x3']) {
      text = complete(...text.split('\n').filter((l) => l !== ''), usageLine({ response }));
      const after = requestsOfRollout(text);
      expect(after.slice(0, before.length)).toEqual(before);
      before = after;
    }
    expect(before.slice(11).map((r) => [r.index, r.responseId])).toEqual([
      [12, 'x1'],
      [13, 'x2'],
      [14, 'x3'],
    ]);
  });

  it('leaves the usage and plan readers as they were', () => {
    const malformed = complete(...fixtureLines.slice(0, 5), '{not json', ...fixtureLines.slice(5));
    expect(usageOfRollout(malformed)).toEqual(usageOfRollout(fixture));
    expect(planUsageOfRollout(malformed, observedAtFixed)).toEqual(
      planUsageOfRollout(fixture, observedAtFixed),
    );
    expect(planUsageOfRollout(fixture, observedAtFixed)).toEqual({
      windows: [{ name: 'seven_day', usedPercent: 25, resetsAt: expect.any(Date) as Date }],
      source: 'codex rollout',
      observedAt: observedAtFixed,
      overage: false,
    });
  });

  it('a null line before or between the records keeps all eleven requests, as priced clean', () => {
    const skips = spySkips();
    const laced = complete(...fixtureLines.flatMap((line) => ['null', line]));
    const requests = requestsOfRollout(laced);
    // Same models and counts as the clean scan, so the same estimated prices.
    expect(requests).toHaveLength(11);
    expect(requests).toEqual(requestsOfRollout(fixture));
    expect(reasonsOf(skips.fields())).toEqual(fixtureLines.map(() => 'invalid_shape'));
    expect(usageOfRollout(laced)).toEqual(usageOfRollout(fixture));
    expect(planUsageOfRollout(laced, observedAtFixed)).toEqual(
      planUsageOfRollout(fixture, observedAtFixed),
    );
  });

  it('an array or a bare value is skipped as invalid_shape, never read', () => {
    const skips = spySkips();
    const text = complete(
      contextLine('turn-a', 'gpt-5.5'),
      '[]',
      '42',
      '"token_usage_record"',
      'true',
      usageLine({ response: 'r1' }),
    );
    const requests = requestsOfRollout(text);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ index: 1, model: 'gpt-5.5', responseId: 'r1' });
    expect(reasonsOf(skips.fields())).toEqual([
      'invalid_shape',
      'invalid_shape',
      'invalid_shape',
      'invalid_shape',
    ]);
  });

  it('logs a fixed reason per skip and nothing of the line', () => {
    const skips = spySkips();
    const secret = 'sk-secret-prompt-text';
    const malformed = `{"prompt":"${secret}"`;
    const text = complete(
      malformed,
      usageLine({ response: 'r1', usage: { input_tokens: '1', cached_input_tokens: 0 } }),
      usageLine({ response: 'r2', timestamp: '2026-01-05T09:00:00' }),
      usageLine({ response: 'r3' }),
      usageLine({ response: 'r3' }),
    );
    // Both scans, as recordedSession runs them.
    usageOfRollout(text);
    expect(reasonsOf(skips.fields())).toEqual(['invalid_json']);
    requestsOfRollout(text);
    expect(reasonsOf(skips.fields())).toEqual([
      'invalid_json',
      'invalid_json',
      'invalid_counts',
      'bad_timestamp',
      'repeated_response_id',
    ]);
    for (const field of skips.fields()) {
      expect(Object.keys(field).toSorted((a, b) => a.localeCompare(b))).toEqual([
        'bytes',
        'err',
        'reader',
      ]);
      expect(field['reader']).toBe('codex.rollout');
      expect(typeof field['bytes']).toBe('number');
    }
    const logged = JSON.stringify(skips.all(), (_k, v: unknown) =>
      v instanceof Error ? v.message : v,
    );
    expect(logged).not.toContain(secret);
    expect(logged).not.toContain('r3');
    expect(logged).not.toContain('turn-a');
  });

  it('a clean rollout logs no skip; a torn tail only in the usage scan', () => {
    const skips = spySkips();
    usageOfRollout(fixture);
    requestsOfRollout(fixture);
    expect(skips.fields()).toEqual([]);
    const torn = `${fixture}{"timestamp":"2026-01-05T09:`;
    requestsOfRollout(torn);
    expect(skips.fields()).toEqual([]);
    usageOfRollout(torn);
    expect(reasonsOf(skips.fields())).toEqual(['invalid_json']);
  });

  it("the profile's recorded session carries the usage and the requests off disk", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), 'codex-recorded-'));
    const onDisk = createCodexLaunchProfile({ dataDir, codexPath: () => '/codex/bin/codex' });
    const threadId = '0190f000-0000-7000-8000-a00000000001';
    const day = path.join(dataDir, 'harness', 'codex', 'sessions', '2026', '01', '05');
    /* eslint-disable security/detect-non-literal-fs-filename -- the spec's own temp folder. */
    await mkdir(day, { recursive: true });
    await writeFile(path.join(day, `rollout-2026-01-05T09-00-00-${threadId}.jsonl`), fixture);
    /* eslint-enable security/detect-non-literal-fs-filename */
    const recorded = await onDisk.recordedSession?.({
      sessionId: threadId,
      cwd: dataDir,
      model: 'gpt-6.1',
    });
    expect(recorded?.usage).toEqual(usageOfRollout(fixture));
    expect(recorded?.requests).toEqual(requestsOfRollout(fixture));
    expect(recorded?.requests).toHaveLength(11);
    expect(recorded?.requests.every((r) => r.startedAt === null)).toBe(true);
    expect(
      await onDisk.recordedSession?.({
        sessionId: 'no-such-thread',
        cwd: dataDir,
        model: 'gpt-6.1',
      }),
    ).toBeNull();
  });
});
