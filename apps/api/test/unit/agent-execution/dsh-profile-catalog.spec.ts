// dsh-plugin-harness Phase 2 — the `dsh` harness in the catalogs: declared
// capabilities, the shipped profiles, the dsh route on its models, the
// no-USD rule, and the own-session launch descriptor.

import { describe, expect, it } from 'vitest';

import {
  declaredHarnessIds,
  type ExecutionProfile,
  harnessCapabilities,
} from '../../../src/agent-execution/core/domain/execution-profile.js';
import {
  allExecutionProfiles,
  assertValidProfile,
  DSH_QWEN_PROFILE,
  DSH_QWEN_REVIEW_PROFILE,
  DSH_QWEN_SESSION_PROFILE,
  DSH_USER_SESSION_PROFILE,
  executionProfile,
} from '../../../src/agent-execution/core/domain/profile-catalog.js';
import { DshUserSessionLauncher } from '../../../src/agent-execution/infrastructure/agents/harnesses/dsh/DshUserSessionLauncher.js';
import { DEFAULT_DSH_MODEL } from '../../../src/models/core/domain/models.js';
import { splitModelRef } from '../../../src/models/core/domain/providers/provider.js';

describe('harness dsh in the catalogs', () => {
  // Effort passes through (llm-provider-design D5): which rungs an agent may
  // pick is its model entry's business, so dsh declares all seven.
  it('is declared with all three modes, no USD metering, and every effort rung', () => {
    expect(declaredHarnessIds()).toContain('dsh');
    const caps = harnessCapabilities('dsh');
    expect(caps.modes).toEqual(['headless', 'auto_session', 'user_session']);
    expect(caps.usdMetered).toBe(false);
    expect(caps.efforts).toEqual(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
    expect(caps.modelApis).toEqual(['chat_completions', 'responses', 'anthropic_messages']);
    expect(caps.authModes).toEqual(['api_key', 'none']);
  });

  it('ships one profile per mode plus a keyed review route, all valid', () => {
    const ids = allExecutionProfiles()
      .filter((p) => p.harness === 'dsh')
      .map((p) => p.id);
    expect(ids).toEqual([
      DSH_QWEN_PROFILE,
      DSH_QWEN_REVIEW_PROFILE,
      'headless-dsh-qwen3-8',
      // The two single-purpose headless rows the Claude-headless ban moved
      // onto dsh: the one-turn artifact draft and the golden-eval sweep.
      'headless-dsh-qwen3-8-intake-draft',
      'headless-dsh-qwen3-8-golden-eval',
      // The same Qwen3.8 27B on Splash, on mac01 itself: another route, so
      // another profile.
      'headless-dsh-splash-qwen3-8',
      DSH_QWEN_SESSION_PROFILE,
      DSH_USER_SESSION_PROFILE,
      // The OpenRouter headless pair: a producer and a reviewer of DIFFERENT
      // families, which is what an L3 review of the producer's work requires.
      'headless-dsh-openrouter-qwen3-8-flash',
      'headless-dsh-openrouter-deepseek-v4-flash-review',
    ]);
    expect(executionProfile(DSH_QWEN_PROFILE)).toMatchObject({
      mode: 'headless',
      authMode: 'none',
      // The ml01 route's real window — the `num_ctx` the tag runs, not the
      // model card's; dsh compacts against this number.
      contextWindow: 65_536,
      maxBudgetUsd: null,
    });
    expect(executionProfile('headless-dsh-splash-qwen3-8')).toMatchObject({
      model: 'splash/incoai/Qwen3.8-27B-Splash',
      authMode: 'none',
      // What Splash reports on `/status` at its --max-memory 26G budget.
      contextWindow: 249_849,
      maxBudgetUsd: null,
    });
    expect(executionProfile(DSH_USER_SESSION_PROFILE)).toMatchObject({
      mode: 'user_session',
      authMode: null,
      // A user session runs the same ml01 route, so it sizes the same.
      contextWindow: 65_536,
      permissionMode: null,
    });
    expect(executionProfile('headless-dsh-openrouter-deepseek-v4-flash-review')).toMatchObject({
      authMode: 'api_key',
      // The SMALLEST window in the preset's fallback chain, not the primary's:
      // dsh compacts against the id it asked for, so a prompt that fits here
      // fits every model the chain can land on.
      contextWindow: 163_840,
    });
  });

  it('refuses a USD budget on a harness that reports no USD', () => {
    const base = executionProfile(DSH_QWEN_PROFILE);
    const withBudget: ExecutionProfile = { ...base, id: 'bad', maxBudgetUsd: 5 };
    expect(() => {
      assertValidProfile(withBudget);
    }).toThrow(/reports no USD cost/);
    const budgeted = executionProfile('auto-session-claude-sonnet');
    expect(budgeted.maxBudgetUsd).not.toBeNull();
  });

  // A dsh id names the ROUTE that serves the model, so the provider is the
  // first segment and the model is everything after it — including the rest of
  // a preset id, which carries slashes of its own.
  it('splits a dsh model id into its route and model', () => {
    expect(splitModelRef(DEFAULT_DSH_MODEL)).toEqual({
      providerId: 'ollama',
      servedName: 'qwen3-coder:30b',
    });
    expect(splitModelRef('openrouter/@preset/rogo-deepseek-v4-flash')).toEqual({
      providerId: 'openrouter',
      servedName: '@preset/rogo-deepseek-v4-flash',
    });
    // A bare tag names no route, so there is nothing to send it to.
    expect(splitModelRef('qwen3-coder:30b')).toBeNull();
    expect(splitModelRef('claude-sonnet-5')).toBeNull();
  });

  // The catalog no longer holds an allow-list of ids, but a dsh profile whose
  // model does not name a route would reach the harness unrunnable.
  it('refuses a dsh profile whose model names no route', () => {
    const base = executionProfile(DSH_QWEN_PROFILE);
    expect(() => {
      assertValidProfile({ ...base, id: 'bad', model: 'qwen3-coder:30b' });
    }).toThrow(/must be '<provider>\/<model>'/);
  });

  it('own-session launch names dsh web and the pinned route, with no hosted surface', () => {
    const launch = new DshUserSessionLauncher().launch(executionProfile(DSH_USER_SESSION_PROFILE));
    expect(launch.harnessName).toBe('DeepSeek Harness');
    expect(launch.startCommand).toMatch(/^dsh web/);
    expect(launch.startCommand).toContain('qwen3-coder:30b');
    expect(launch.hostedWebSession).toBe(false);
    expect(() =>
      new DshUserSessionLauncher().launch(executionProfile('user-session-claude')),
    ).toThrow(/harness 'claude_code'/);
    // No skill mechanism to carry `/rogo-verdict` through yet; the brief in
    // the step folder is the whole delivery contract for dsh.
    expect(new DshUserSessionLauncher().toolingFiles({ crBranch: 'feature/cr-1-x' })).toEqual([]);
  });
});
