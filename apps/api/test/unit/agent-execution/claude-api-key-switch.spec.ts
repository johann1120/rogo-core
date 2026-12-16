// `harnesses.claudeCode.useApiKey`: a live switch a bot flips over the settings API. On, with
// ANTHROPIC_API_KEY set, a Claude run whose use `harnesses.claudeCode.apiKeyFor` lists
// authenticates with the key (the Max plan's API credits) instead of the subscription
// (_plans/claude-api-key-per-use.md); a run or hosted session the API refuses for its credit
// balance, or whose key it refuses, turns the switch off itself and is never held against the
// subscription.

import type { Logger } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  HeadlessRunError,
  type RunParams,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { ClaudeAgentSdkRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeAgentSdkRunner.js';
import {
  buildSubprocessEnv,
  claudeCredential,
  claudeCredentialSwitch,
  configureClaudeCredential,
  isCreditBalanceLow,
  resetClaudeCredential,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js';
import {
  CLAUDE_CODE_API_KEY_FOR,
  CLAUDE_CODE_USE_API_KEY,
} from '../../../src/platform/core/domain/settings/harnesses.js';
import { GLOBAL_SCOPE } from '../../../src/platform/core/domain/settings/setting.js';
import { FakeSettings } from '../../../src/shared/core/ports/__fakes__/FakeSettings.js';
import { CLAUDE_STREAMS, stubSdk } from '../../_helpers/claude-sdk-streams.js';

const CAPS = { spawnDepth: 1, concurrent: 3 };

const params: RunParams = {
  prompt: 'Review the change.',
  cwd: '/data/worktrees/cr-1',
  model: 'claude-sonnet-5-5',
  maxTurns: 100,
  permissionMode: 'bypassPermissions',
  authMode: 'subscription',
  // Listed by default (`apiKeyFor`: work items and intake).
  apiKeyUse: 'work_items',
  settingSources: [],
  tools: ['Read'],
  correlationId: 'corr-1',
};

// The API's refusal on a key whose org has no credit left, as Claude Code reports it.
const CREDIT_LOW_STREAM = [
  { type: 'system', subtype: 'init', session_id: 'sdk-1', model: 'claude-sonnet-5-5' },
  {
    type: 'assistant',
    session_id: 'sdk-1',
    error: 'billing_error',
    message: {
      content: [
        {
          type: 'text',
          text: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.',
        },
      ],
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  },
  {
    type: 'result',
    session_id: 'sdk-1',
    subtype: 'success',
    is_error: true,
    num_turns: 1,
    duration_ms: 100,
    total_cost_usd: 0,
    usage: { input_tokens: 0, output_tokens: 0 },
  },
];

function logger(): Logger {
  return { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
}

describe('buildSubprocessEnv on the API key', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('hands the subprocess the key and not the OAuth token', () => {
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'oat-token');
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-credits');

    const env = buildSubprocessEnv(CAPS, 'api_key');

    expect(env['ANTHROPIC_API_KEY']).toBe('sk-ant-credits');
    expect(env['CLAUDE_CODE_OAUTH_TOKEN']).toBeUndefined();
  });

  it('throws when the key is unset', () => {
    // eslint-disable-next-line unicorn/no-useless-undefined
    vi.stubEnv('ANTHROPIC_API_KEY', undefined);

    expect(() => buildSubprocessEnv(CAPS, 'api_key')).toThrow(/ANTHROPIC_API_KEY/);
  });
});

describe('the credential switch', () => {
  afterEach(() => {
    resetClaudeCredential();
    vi.unstubAllEnvs();
  });

  it('is the subscription by default', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-credits');
    configureClaudeCredential(claudeCredentialSwitch(new FakeSettings()));

    expect(await claudeCredential('work_items')).toBe('subscription');
  });

  it('is the key once the setting is on and the key is set', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-credits');
    const settings = new FakeSettings();
    configureClaudeCredential(claudeCredentialSwitch(settings));

    await settings.set(CLAUDE_CODE_USE_API_KEY.key, GLOBAL_SCOPE, true, 'bot');

    expect(await claudeCredential('work_items')).toBe('api_key');
  });

  it('is the key only for a use apiKeyFor lists; the default lists work items and intake', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-credits');
    const settings = new FakeSettings();
    await settings.override(CLAUDE_CODE_USE_API_KEY, true);
    configureClaudeCredential(claudeCredentialSwitch(settings));

    expect(await claudeCredential('work_items')).toBe('api_key');
    expect(await claudeCredential('intake')).toBe('api_key');
    expect(await claudeCredential('cr_work')).toBe('subscription');
    expect(await claudeCredential('judges')).toBe('subscription');

    await settings.override(CLAUDE_CODE_API_KEY_FOR, ['cr_work']);
    expect(await claudeCredential('cr_work')).toBe('api_key');
    expect(await claudeCredential('work_items')).toBe('subscription');
  });

  it('a run that declares no use is never on the key', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-credits');
    const settings = new FakeSettings();
    await settings.override(CLAUDE_CODE_USE_API_KEY, true);
    await settings.override(CLAUDE_CODE_API_KEY_FOR, ['work_items', 'intake', 'cr_work', 'judges']);
    configureClaudeCredential(claudeCredentialSwitch(settings));

    expect(await claudeCredential()).toBe('subscription');
  });

  it('a process with no settings wired reads the defaults: off, so the subscription', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-credits');
    resetClaudeCredential();

    expect(await claudeCredential('work_items')).toBe('subscription');
  });

  it('stays on the subscription with the setting on and no key', async () => {
    // eslint-disable-next-line unicorn/no-useless-undefined
    vi.stubEnv('ANTHROPIC_API_KEY', undefined);
    const settings = new FakeSettings();
    await settings.override(CLAUDE_CODE_USE_API_KEY, true);
    configureClaudeCredential(claudeCredentialSwitch(settings));

    expect(await claudeCredential('work_items')).toBe('subscription');
  });

  it('turning off writes false as system', async () => {
    const settings = new FakeSettings();
    await settings.override(CLAUDE_CODE_USE_API_KEY, true);
    const sw = claudeCredentialSwitch(settings);

    await sw.turnOff();

    expect(await settings.get(CLAUDE_CODE_USE_API_KEY)).toBe(false);
    expect((await settings.history(CLAUDE_CODE_USE_API_KEY.key, 1))[0]?.changedBy).toBe('system');
  });
});

describe('isCreditBalanceLow', () => {
  it.each([
    'Your credit balance is too low to access the Anthropic API.',
    'Credit balance too low · Add funds: https://platform.claude.com/settings/billing',
  ])('reads %s as low', (text) => {
    expect(isCreditBalanceLow(text)).toBe(true);
  });

  it('reads anything else as not low', () => {
    expect(isCreditBalanceLow(undefined, "You've hit your limit · resets 3pm")).toBe(false);
  });
});

describe('a headless run on the API key', () => {
  let settings: FakeSettings;

  beforeEach(async () => {
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'oat-token');
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-credits');
    settings = new FakeSettings();
    await settings.override(CLAUDE_CODE_USE_API_KEY, true);
    configureClaudeCredential(claudeCredentialSwitch(settings));
  });
  afterEach(() => {
    resetClaudeCredential();
    vi.unstubAllEnvs();
  });

  it('runs on the key and reports no plan usage', async () => {
    let seen: Record<string, unknown> = {};
    const runner = new ClaudeAgentSdkRunner(logger(), () =>
      Promise.resolve(
        stubSdk(CLAUDE_STREAMS['success'] ?? [], (options) => {
          seen = options;
        }),
      ),
    );

    const result = await runner.run(params);

    const env = seen['env'] as Record<string, string | undefined>;
    expect(env['ANTHROPIC_API_KEY']).toBe('sk-ant-credits');
    expect(env['CLAUDE_CODE_OAUTH_TOKEN']).toBeUndefined();
    expect(result.planUsage).toBeUndefined();
  });

  it('a credit balance too low turns the switch off and cools nothing down', async () => {
    const runner = new ClaudeAgentSdkRunner(logger(), () =>
      Promise.resolve(stubSdk(CREDIT_LOW_STREAM)),
    );

    const thrown = await runner.run(params).catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(HeadlessRunError);
    expect((thrown as HeadlessRunError).errorClass).toBe('unknown');
    expect(await settings.get(CLAUDE_CODE_USE_API_KEY)).toBe(false);
    expect(await claudeCredential('work_items')).toBe('subscription');
  });

  it('a refused key turns the switch off too', async () => {
    const runner = new ClaudeAgentSdkRunner(logger(), () =>
      Promise.resolve(stubSdk(CLAUDE_STREAMS['auth'] ?? [])),
    );

    const thrown = await runner.run(params).catch((error: unknown) => error);

    expect((thrown as HeadlessRunError).errorClass).toBe('unknown');
    expect(await settings.get(CLAUDE_CODE_USE_API_KEY)).toBe(false);
  });

  it('on the subscription, the same refusal is still the plan used up', async () => {
    await settings.override(CLAUDE_CODE_USE_API_KEY, false);
    const runner = new ClaudeAgentSdkRunner(logger(), () =>
      Promise.resolve(stubSdk(CREDIT_LOW_STREAM)),
    );

    const thrown = await runner.run(params).catch((error: unknown) => error);

    expect((thrown as HeadlessRunError).errorClass).toBe('exhausted');
  });
});
