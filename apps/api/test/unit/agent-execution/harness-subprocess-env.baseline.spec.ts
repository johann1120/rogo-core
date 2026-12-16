// Baseline (developer-loop-speed-and-judge-convergence 0.1): the env keys each harness
// subprocess receives, from one fixed parent environment. Since Phase 6 all four build from one
// shared allowlist (`harnesses/subprocess-env.ts`) plus their own keys and one credential; the
// change from the inherit-all Claude Code and dsh of 0.1 landed as an edit to the
// `passedThrough` lists below.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { harnessDir } from '../../../src/agent-execution/infrastructure/agents/harness-root.js';
import type { LaunchRun } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/launch-profile.js';
import { buildSubprocessEnv } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js';
import { createCodexLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/codex/launch-profile.js';
import { createDshLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/dsh/launch-profile.js';
import { createGrokLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/grok/launch-profile.js';
import { READ_ONLY_DISALLOWED_TOOLS } from '../../../src/change-requests/core/structured-contract/read-only-tools.js';
import { routeThrough } from '../../_helpers/acp/routes.js';

// What a box's api process may carry: Rogo's own keys, the start-and-network keys, and the
// credentials of every vendor and provider route.
const API_KEYS = { NODE_ENV: 'production', ROGO_DEFAULT_HARNESS: 'dsh', DATA_DIR: '/data' };
const BOX_KEYS = {
  PATH: '/usr/local/bin:/usr/bin:/bin',
  HOME: '/home/node',
  TMPDIR: '/tmp',
  LANG: 'C.UTF-8',
  LC_ALL: 'C.UTF-8',
  TZ: 'UTC',
  HTTP_PROXY: 'https://proxy.invalid:3128',
  HTTPS_PROXY: 'https://proxy.invalid:3128',
  NO_PROXY: 'localhost,127.0.0.1',
  SSL_CERT_FILE: '/etc/ssl/certs/ca-certificates.crt',
  NODE_EXTRA_CA_CERTS: '/etc/ssl/certs/extra-ca.pem',
};
const CREDENTIALS = {
  ANTHROPIC_API_KEY: 'fixture-anthropic-key',
  CLAUDE_CODE_OAUTH_TOKEN: 'fixture-oauth-token',
  OPENAI_API_KEY: 'fixture-openai-key',
  XAI_API_KEY: 'fixture-xai-key',
  ROGO_PROVIDER_SPLASH_KEY: 'fixture-splash-key',
};
const PARENT: NodeJS.ProcessEnv = { ...API_KEYS, ...BOX_KEYS, ...CREDENTIALS };

const BOX = Object.keys(BOX_KEYS);
const PARENT_VALUES = new Map(Object.entries(PARENT));

// Per harness: which of the parent's keys reach the child unchanged (`passedThrough`),
// and the keys the harness sets itself, its one credential included (`own`).
interface ExpectedEnv {
  readonly passedThrough: readonly string[];
  readonly own: readonly string[];
}

const CLAUDE_CODE: ExpectedEnv = {
  passedThrough: BOX,
  own: [
    'CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH',
    'CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS',
    'CLAUDE_CONFIG_DIR',
    'CLAUDE_CODE_OAUTH_TOKEN',
  ],
};

const DSH: ExpectedEnv = {
  passedThrough: BOX,
  own: ['DSH_HOME', 'DSH_TELEMETRY_DISABLED', 'DSH_PERMISSION_MODE', 'ROGO_PROVIDER_SPLASH_KEY'],
};

const CODEX: ExpectedEnv = {
  passedThrough: BOX,
  own: ['CODEX_HOME', 'CODEX_PATH', 'NO_BROWSER', 'CODEX_CONFIG'],
};

const GROK: ExpectedEnv = {
  passedThrough: BOX,
  own: [
    'GROK_HOME',
    'GROK_DISABLE_AUTOUPDATER',
    'GROK_TELEMETRY_ENABLED',
    'GROK_TELEMETRY_TRACE_UPLOAD',
  ],
};

function sorted(keys: readonly string[]): string[] {
  return keys.toSorted((a, b) => a.localeCompare(b));
}

function expectEnv(env: Record<string, string | undefined>, expected: ExpectedEnv): void {
  expect(sorted(Object.keys(env))).toEqual(sorted([...expected.passedThrough, ...expected.own]));
  const child = new Map(Object.entries(env));
  for (const key of expected.passedThrough) {
    expect(child.get(key), key).toBe(PARENT_VALUES.get(key));
  }
}

function run(over: Partial<LaunchRun> = {}): LaunchRun {
  return {
    model: 'some-model',
    route: null,
    contextWindow: null,
    effort: 'high',
    permissionMode: 'bypassPermissions',
    authMode: 'subscription',
    settingSources: [],
    systemPromptAppend: 'Review the change.',
    tools: ['Read', 'Grep', 'Glob'],
    disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
    cwd: '/data/worktrees/cr-1',
    mcp: null,
    tmpDir: '/data/run-tmp',
    ...over,
  };
}

describe('the env each harness subprocess receives (baseline 0.1, allowlist since Phase 6)', () => {
  describe('Claude Code — buildSubprocessEnv reads process.env', () => {
    let saved: NodeJS.ProcessEnv;
    beforeEach(() => {
      saved = process.env;
      process.env = { ...PARENT };
    });
    afterEach(() => {
      process.env = saved;
    });

    it('passes the shared allowlist and sets back only the OAuth token', () => {
      const env = buildSubprocessEnv({ spawnDepth: 1, concurrent: 3 });
      expectEnv(env, CLAUDE_CODE);
      expect(env['CLAUDE_CODE_OAUTH_TOKEN']).toBe(CREDENTIALS.CLAUDE_CODE_OAUTH_TOKEN);
    });
  });

  it("dsh — the shared allowlist, and sets back only its route's key", () => {
    const model = 'splash/incoai/Qwen3.8-27B-Splash';
    const profile = createDshLaunchProfile({ dataDir: '/data' });
    const env = profile.env(
      run({ model, route: routeThrough('splash', model), authMode: 'api_key' }),
      PARENT,
    );
    expectEnv(env, DSH);
    expect(env['DSH_HOME']).toBe(harnessDir('dsh'));
    expect(env['ROGO_PROVIDER_SPLASH_KEY']).toBe(CREDENTIALS.ROGO_PROVIDER_SPLASH_KEY);
  });

  it('codex — the shared allowlist, no credential', () => {
    const profile = createCodexLaunchProfile({
      dataDir: '/data',
      codexPath: () => '/codex/bin/codex',
    });
    expectEnv(profile.env(run({ model: 'gpt-6.1-sol' }), PARENT), CODEX);
  });

  it('grok — the shared allowlist, no credential', () => {
    const profile = createGrokLaunchProfile({ dataDir: '/data', binary: () => 'grok' });
    expectEnv(profile.env(run({ model: 'grok-4.6' }), PARENT), GROK);
  });
});
