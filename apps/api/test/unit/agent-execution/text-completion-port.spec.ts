// The one-shot text-completion seam. Feature code that wants an LLM opinion
// goes through this port instead of importing the vendor SDK, so the default
// suite stays hermetic (no SDK, no credentials, no network, no cost).
//
// Pinned here: the registry contract (unwired throws rather than silently
// degrading), that the fake records what the caller asked for, and that a
// provider failure PROPAGATES — `complete` throws and the caller decides,
// which is what both real callers rely on to fall back deterministically.
// And that every Claude one-shot runs on the operator's subscription
// (llm-provider-design D13): the callers ask for it, the adapter refuses
// anything else.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClaudeTextCompletion } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeTextCompletion.js';
import { loadSdk } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js';
import { judgeSeed } from '../../../src/change-requests/core/seeds/quality.js';
import { judgePlanAdherence } from '../../../src/change-requests/infrastructure/agents/system/plan-adherence-judge.js';
import { correlationStore, getLogger } from '../../../src/logger.js';
import {
  getTextCompletion,
  registerTextCompletion,
  resetTextCompletion,
  TextCompletionFailedError,
} from '../../../src/models/core/ports/TextCompletion.port.js';
import {
  CONSISTENCY_ORACLE_LLM,
  CONSISTENCY_ORACLE_MODEL,
} from '../../../src/platform/core/domain/settings/planning.js';
import { registerSettings, resetSettings } from '../../../src/platform/core/ports/Settings.port.js';
import { FakeSettings } from '../../../src/shared/core/ports/__fakes__/FakeSettings.js';
import { FakeTextCompletion } from '../../../src/shared/core/ports/__fakes__/FakeTextCompletion.js';
import { CLAUDE_STREAMS, stubSdk } from '../../_helpers/claude-sdk-streams.js';

// The SDK the Claude adapter loads is a recorded stream here, never the real CLI.
vi.mock(
  '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js',
  async (original) => ({
    ...(await original<
      typeof import('../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js')
    >()),
    loadSdk: vi.fn(),
  }),
);

afterEach(() => {
  vi.restoreAllMocks();
  resetTextCompletion();
  resetSettings();
  vi.unstubAllEnvs();
});

describe('ITextCompletion registry', () => {
  it('throws when unwired — no silent fallback to a default provider', () => {
    resetTextCompletion();
    expect(() => getTextCompletion()).toThrow(/not wired/);
  });

  it('returns the registered implementation', async () => {
    const fake = new FakeTextCompletion(() => 'hello');
    registerTextCompletion(fake);
    expect(
      await getTextCompletion().complete('hi', { model: 'haiku', authMode: 'subscription' }),
    ).toBe('hello');
  });
});

describe('FakeTextCompletion', () => {
  it('records the prompt and the options each call was made with', async () => {
    const fake = new FakeTextCompletion((call) => `saw ${String(call.prompt.length)} chars`);

    await fake.complete('first prompt', { model: 'haiku', authMode: 'subscription' });
    await fake.complete('second', { model: 'sonnet', authMode: 'subscription' });

    expect(fake.calls).toEqual([
      { prompt: 'first prompt', options: { model: 'haiku', authMode: 'subscription' } },
      { prompt: 'second', options: { model: 'sonnet', authMode: 'subscription' } },
    ]);
  });

  it('propagates a provider failure so the caller can fall back', async () => {
    const fake = new FakeTextCompletion(() => {
      throw new Error('provider exploded');
    });
    await expect(fake.complete('x', { model: 'haiku', authMode: 'subscription' })).rejects.toThrow(
      /provider exploded/,
    );
  });

  it('takes a replacement handler mid-test', async () => {
    const fake = new FakeTextCompletion(() => 'before');
    fake.setHandler(() => 'after');
    expect(await fake.complete('x', { model: 'haiku', authMode: 'subscription' })).toBe('after');
  });
});

describe('Claude one-shots run on the subscription', () => {
  it('the Claude adapter refuses an API key before it loads the SDK', async () => {
    await expect(
      new ClaudeTextCompletion().complete('x', { model: 'haiku', authMode: 'api_key' }),
    ).rejects.toThrow(/subscription only/);
  });

  it('the Claude adapter reaches the SDK on the subscription token alone, with no tools', async () => {
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'fixture-oauth-token');
    vi.stubEnv('ANTHROPIC_API_KEY', 'fixture-anthropic-key');
    let options: Record<string, unknown> = {};
    vi.mocked(loadSdk).mockResolvedValue(
      stubSdk(CLAUDE_STREAMS['success'] ?? [], (o) => {
        options = o;
      }),
    );

    const text = await new ClaudeTextCompletion().complete('Judge this.', {
      model: 'claude-haiku-4-5-20251001',
      authMode: 'subscription',
    });

    expect(text).toBe('done');
    expect(options).toMatchObject({
      model: 'claude-haiku-4-5-20251001',
      permissionMode: 'bypassPermissions',
      tools: [],
    });
    const env = options['env'] as Record<string, string | undefined>;
    expect(env['CLAUDE_CODE_OAUTH_TOKEN']).toBe('fixture-oauth-token');
    expect(env).not.toHaveProperty('ANTHROPIC_API_KEY');
  });

  it('the seed judge asks for the subscription', async () => {
    const fake = new FakeTextCompletion(() => '{"verdict":"accept","reasons":[]}');
    registerTextCompletion(fake);

    await judgeSeed(
      { scenario: 's', step: 'design', requirements: 'r', documents: [] },
      { model: 'opus' },
    );

    // A judge: on ANTHROPIC_API_KEY only while `apiKeyFor` lists it (claude-api-key-per-use, 3.4).
    expect(fake.calls[0]?.options).toEqual({
      model: 'opus',
      authMode: 'subscription',
      apiKeyUse: 'judges',
    });
  });

  it('the plan-adherence judge asks for the subscription', async () => {
    const fake = new FakeTextCompletion(() => '{"satisfiesPlan":true,"reason":"ok"}');
    registerTextCompletion(fake);
    // The opt-in is read through the settings registry (6.2): switched on by a global override.
    const settings = new FakeSettings();
    await settings.override(CONSISTENCY_ORACLE_LLM, true);
    registerSettings(settings);

    await expect(judgePlanAdherence('plan', 'diff')).resolves.toEqual({
      status: 'judged',
      satisfiesPlan: true,
      reason: 'ok',
    });

    expect(fake.calls[0]?.options.authMode).toBe('subscription');
  });
});

// The judge's switch and model are live (settings-registry 6.2): read per call, so a global
// override applies to the next commit without a restart.
describe('the plan-adherence judge reads its settings per call', () => {
  it('a switch-on and a model override are seen on the next call', async () => {
    const fake = new FakeTextCompletion(() => '{"satisfiesPlan":false,"reason":"missing"}');
    registerTextCompletion(fake);
    const settings = new FakeSettings({ env: { CONSISTENCY_ORACLE_MODEL: 'env-model' } });
    registerSettings(settings);

    // Off by default: the completion port is never touched.
    await expect(judgePlanAdherence('plan', 'diff')).resolves.toEqual({ status: 'off' });
    expect(fake.calls).toHaveLength(0);

    await settings.override(CONSISTENCY_ORACLE_LLM, true);
    await expect(judgePlanAdherence('plan', 'diff')).resolves.toEqual({
      status: 'judged',
      satisfiesPlan: false,
      reason: 'missing',
    });
    expect(fake.calls[0]?.options.model).toBe('env-model');

    await settings.override(CONSISTENCY_ORACLE_MODEL, 'override-model');
    await judgePlanAdherence('plan', 'diff');
    expect(fake.calls[1]?.options.model).toBe('override-model');

    await settings.override(CONSISTENCY_ORACLE_LLM, false);
    await expect(judgePlanAdherence('plan', 'diff')).resolves.toEqual({ status: 'off' });
    expect(fake.calls).toHaveLength(2);
  });
});

// run-logging 2.7 (a deliberate behaviour change, 0.7). Old: a run the model ended as failed on
// the subscription returned its error text as the answer, and a caller parsed it as a verdict.
// New: it throws `TextCompletionFailedError` with the text as bounded `evidence`, on either
// credential; every call writes one `text_completion.done` line.
function onTheSubscription(
  stream: 'auth' | 'error_during_execution' | 'success' | 'max_turns',
): void {
  vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'fixture-oauth-token');
  vi.mocked(loadSdk).mockResolvedValue(
    stubSdk(new Map(Object.entries(CLAUDE_STREAMS)).get(stream) ?? []),
  );
}

describe('a failed Claude text completion throws', () => {
  it('an is_error result on the subscription throws with its text as evidence', async () => {
    onTheSubscription('auth');
    const failure = await new ClaudeTextCompletion()
      .complete('Judge this.', { model: 'haiku', authMode: 'subscription' })
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(failure).toBeInstanceOf(TextCompletionFailedError);
    expect(failure).toMatchObject({
      model: 'haiku',
      subtype: 'success',
      evidence: 'Invalid API key · Please run /login',
    });
  });

  it('an error result with no text throws with its failure messages as evidence', async () => {
    onTheSubscription('error_during_execution');
    await expect(
      new ClaudeTextCompletion().complete('x', { model: 'haiku', authMode: 'subscription' }),
    ).rejects.toMatchObject({
      name: 'TextCompletionFailedError',
      subtype: 'error_during_execution',
      evidence: 'boom',
    });
  });

  it('logs one text_completion.done line per call, at info, in the run named', async () => {
    onTheSubscription('success');
    const lines: { fields: Record<string, unknown>; changeRequestId?: string | undefined }[] = [];
    vi.spyOn(getLogger(), 'info').mockImplementation(((
      fields: Record<string, unknown>,
      msg: string,
    ) => {
      if (msg === 'text_completion.done') {
        lines.push({ fields, changeRequestId: correlationStore.getStore()?.changeRequestId });
      }
    }) as never);
    await new ClaudeTextCompletion().complete('x', {
      model: 'haiku',
      authMode: 'subscription',
      purpose: 'plan_adherence',
      changeRequestId: '00000000-0000-4000-8000-0000000000c1',
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toEqual({
      fields: expect.objectContaining({
        purpose: 'plan_adherence',
        model: 'haiku',
        credential: 'subscription',
        outcome: 'ok',
        durationMs: expect.any(Number),
        inputTokens: 100,
        outputTokens: 20,
        costUsd: 0.01,
      }),
      changeRequestId: '00000000-0000-4000-8000-0000000000c1',
    });

    onTheSubscription('max_turns');
    await expect(
      new ClaudeTextCompletion().complete('x', { model: 'haiku', authMode: 'subscription' }),
    ).rejects.toBeInstanceOf(TextCompletionFailedError);
    expect(lines).toHaveLength(2);
    expect(lines[1]?.fields).toMatchObject({ outcome: 'failed', subtype: 'error_max_turns' });
  });

  it('the plan-adherence judge falls back to no verdict on a failed completion, and says it failed', async () => {
    onTheSubscription('auth');
    registerTextCompletion(new ClaudeTextCompletion());
    const settings = new FakeSettings();
    await settings.override(CONSISTENCY_ORACLE_LLM, true);
    registerSettings(settings);
    await expect(judgePlanAdherence('plan', 'diff')).resolves.toMatchObject({ status: 'failed' });
  });
});
