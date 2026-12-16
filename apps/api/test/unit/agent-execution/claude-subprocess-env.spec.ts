// The cost-critical path: which credential the headless Claude subprocess sees.
// Claude runs on the operator's subscription only (llm-provider-design D13):
// buildSubprocessEnv must hand the subprocess the OAuth token and nothing else —
// no precedence, no fallback, and no Anthropic API key a box still carries.

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertClaudeSubscription,
  buildSubprocessEnv,
  configureSubagentCaps,
  resetSubagentCaps,
  subagentCaps,
  subagentCapsReader,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js';
import {
  CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS,
  CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH,
} from '../../../src/platform/core/domain/settings/harnesses.js';
import { FakeSettings } from '../../../src/shared/core/ports/__fakes__/FakeSettings.js';

const CAPS = { spawnDepth: 1, concurrent: 3 };

describe('buildSubprocessEnv', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('injects only the OAuth token, strips an API key the box still carries', () => {
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'oat-token');
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-should-be-stripped');

    const env = buildSubprocessEnv(CAPS);

    expect(env['CLAUDE_CODE_OAUTH_TOKEN']).toBe('oat-token');
    expect(env['ANTHROPIC_API_KEY']).toBeUndefined();
  });

  it('strips the higher-precedence overrides (auth token, cloud flags)', () => {
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'oat-token');
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'bearer');
    vi.stubEnv('CLAUDE_CODE_USE_BEDROCK', '1');

    const env = buildSubprocessEnv(CAPS);

    expect(env['ANTHROPIC_AUTH_TOKEN']).toBeUndefined();
    expect(env['CLAUDE_CODE_USE_BEDROCK']).toBeUndefined();
    expect(env['CLAUDE_CODE_OAUTH_TOKEN']).toBe('oat-token');
  });

  it('strips every Rogo provider key, the management keys included (R9, plan 5c)', () => {
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'oat-token');
    vi.stubEnv('ROGO_PROVIDER_OPENROUTER_KEY', 'sk-or');
    vi.stubEnv('ROGO_PROVIDER_OPENROUTER_MANAGEMENT_KEY', 'sk-or-mgmt');
    vi.stubEnv('ROGO_PROVIDER_SPLASH_URL', 'http://splash.test/v1');

    const env = buildSubprocessEnv(CAPS);

    expect(env['ROGO_PROVIDER_OPENROUTER_KEY']).toBeUndefined();
    expect(env['ROGO_PROVIDER_OPENROUTER_MANAGEMENT_KEY']).toBeUndefined();
    // Not a credential, but not on the shared allowlist either: no ROGO_* key reaches the child.
    expect(env['ROGO_PROVIDER_SPLASH_URL']).toBeUndefined();
  });

  it('preserves non-credential env (PATH)', () => {
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'oat-token');
    vi.stubEnv('PATH', '/usr/bin:/bin');

    const env = buildSubprocessEnv(CAPS);

    expect(env['PATH']).toBe('/usr/bin:/bin');
  });

  it('no OAuth token → throws, never falls back to an API key', () => {
    // undefined is vitest's "unset this var" signal — intentional, not useless.
    // eslint-disable-next-line unicorn/no-useless-undefined
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', undefined);
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-present-but-never-used');

    expect(() => buildSubprocessEnv(CAPS)).toThrow(/CLAUDE_CODE_OAUTH_TOKEN/);
  });
});

// The fan-out caps are live (settings-registry 6.2): read per run through the registry, so a global
// override reaches the next run's subprocess env without a restart.
describe('the subagent fan-out caps', () => {
  afterEach(() => {
    resetSubagentCaps();
    vi.unstubAllEnvs();
  });

  it('are written into the subprocess env as the caller read them', () => {
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'oat-token');

    const env = buildSubprocessEnv({ spawnDepth: 2, concurrent: 5 });

    expect(env['CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH']).toBe('2');
    expect(env['CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS']).toBe('5');
  });

  it('a global override is seen on the next read, over env and default', async () => {
    const settings = new FakeSettings({
      env: { CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '4' },
    });
    configureSubagentCaps(subagentCapsReader(settings));

    expect(await subagentCaps()).toEqual({ spawnDepth: 1, concurrent: 4 });

    await settings.override(CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH, 0);
    await settings.override(CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS, 6);

    expect(await subagentCaps()).toEqual({ spawnDepth: 0, concurrent: 6 });
  });

  it('unwired, they resolve from the env variable and the code default', async () => {
    vi.stubEnv('CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH', '2');
    // undefined is vitest's "unset this var" signal.
    // eslint-disable-next-line unicorn/no-useless-undefined
    vi.stubEnv('CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS', undefined);

    expect(await subagentCaps()).toEqual({ spawnDepth: 2, concurrent: 3 });
  });
});

describe('assertClaudeSubscription', () => {
  it('passes the subscription', () => {
    expect(() => {
      assertClaudeSubscription('subscription');
    }).not.toThrow();
  });

  it.each([
    'api_key',
    'none',
    null,
  ])('refuses %s — Claude runs on the subscription only', (mode) => {
    expect(() => {
      assertClaudeSubscription(mode);
    }).toThrow(/subscription only/);
  });
});
