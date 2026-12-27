import type { ExecutionProfileDto } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  budgetWords,
  effortsFor,
  effortWord,
  readBudget,
  runLine,
  turnCapWords,
  worksAs,
} from './agents';

function profile(overrides: Partial<ExecutionProfileDto> = {}): ExecutionProfileDto {
  return {
    id: 'test-profile',
    description: 'test',
    mode: 'headless',
    harness: 'claude_code',
    model: 'claude-sonnet-5',
    effort: null,
    maxTurns: null,
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: null,
    ...overrides,
  };
}

describe('worksAs', () => {
  it('names a human agent, regardless of mode', () => {
    expect(worksAs('human', 'headless')).toEqual({
      label: 'A person',
      hint: 'resolves the activity in the Rogo UI',
    });
  });

  it('names a system agent as Rogo, deterministic', () => {
    expect(worksAs('system')).toEqual({
      label: 'Rogo',
      hint: 'deterministic, no model',
    });
  });

  it('names the null agent as Nobody — the activity is inert', () => {
    expect(worksAs('null')).toEqual({
      label: 'Nobody',
      hint: 'auto-approves — the activity is inert',
    });
  });

  it('names no agent as unassigned', () => {
    expect(worksAs()).toEqual({
      label: '—',
      hint: 'no agent assigned; the activity cannot run',
    });
  });

  // The mode is the PROFILE's, so an override that changes the mode changes
  // who works the step even though the agent row (a `model` agent) is the
  // same — this is the whole reason `worksAs` takes the mode as a second
  // argument instead of reading it off the agent's own type.
  it('reads a model agent through its profile mode, not the type string', () => {
    expect(worksAs('model', 'headless')).toEqual({
      label: 'Rogo',
      hint: 'runs the agent headless',
    });
    expect(worksAs('model', 'auto_session').label).toBe('A person');
    expect(worksAs('model', 'user_session').label).toBe('A person');
  });

  it('a model agent whose profile names no mode cannot run', () => {
    expect(worksAs('model')).toEqual({
      label: '—',
      hint: 'the profile names no mode; the activity cannot run',
    });
  });
});

describe('runLine', () => {
  // The cells are the name's parts, in the name's order — `claude`, not
  // "Claude Code" — so a row and the name in its picker read as one thing.
  it("splits the run's four parts into separate cell values", () => {
    expect(
      runLine(
        profile({
          harness: 'claude_code',
          mode: 'headless',
          model: 'claude-sonnet-5',
          effort: 'xhigh',
        }),
      ),
    ).toEqual({
      harness: 'claude',
      sessionKind: 'headless',
      model: 'claude-sonnet-5',
      effort: 'xhigh',
    });
  });

  // The api names the model (D12): an entry's label, else the id.
  // The web shows it as given and never strips or adds a provider word.
  it("shows the api's word for the model when there is one", () => {
    expect(
      runLine({
        ...profile({ harness: 'dsh', model: 'incoai/Qwen3.8-27B-Splash', effort: 'high' }),
        modelLabel: 'incoai-qwen3-8-27b-splash',
      }),
    ).toEqual({
      harness: 'dsh',
      sessionKind: 'headless',
      model: 'incoai-qwen3-8-27b-splash',
      effort: 'high',
    });
  });

  it('shows the model id as the row carries it when the api names no label', () => {
    expect(runLine(profile({ harness: 'dsh', model: 'some/served-name:30b' })).model).toBe(
      'some/served-name:30b',
    );
    expect(runLine({ ...profile(), modelLabel: null }).model).toBe('claude-sonnet-5');
  });

  it('a null profile renders "no model", never a dash', () => {
    const noModel = { harness: null, sessionKind: null, model: 'no model', effort: null };
    expect(runLine(null)).toEqual(noModel);
    expect(runLine()).toEqual(noModel);
  });

  it('the no-model harness renders "no model" with an empty harness cell', () => {
    expect(runLine(profile({ harness: 'none', model: null, mode: null, effort: null }))).toEqual({
      harness: null,
      sessionKind: null,
      model: 'no model',
      effort: null,
    });
  });

  it('says fast beside the effort when the agent runs fast', () => {
    expect(runLine({ ...profile({ effort: 'medium' }), fast: true }).effort).toBe('medium fast');
    expect(runLine({ ...profile({ effort: 'medium' }), fast: false }).effort).toBe('medium');
  });

  it('effort is blank, not a placeholder, when the profile names none', () => {
    expect(runLine(profile({ effort: null })).effort).toBeNull();
  });

  it('names who starts a session in the session kind', () => {
    expect(runLine(profile({ mode: 'auto_session' })).sessionKind).toBe('session-system');
    expect(runLine(profile({ mode: 'user_session' })).sessionKind).toBe('session-human');
  });
});

describe('effortsFor', () => {
  const SEVEN = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

  it("is the harness's efforts when the entry states none, or there is no entry", () => {
    expect(effortsFor(SEVEN, [])).toEqual([...SEVEN]);
    expect(effortsFor(['low', 'high'])).toEqual(['low', 'high']);
  });

  it("is the harness's efforts the entry takes, in rung order", () => {
    expect(effortsFor(SEVEN, ['high', 'none'])).toEqual(['none', 'high']);
    expect(effortsFor(['low', 'medium', 'high', 'xhigh', 'max'], ['none', 'minimal'])).toEqual([]);
  });
});

describe('effortWord', () => {
  it('says what none means, and leaves every other rung as it is', () => {
    expect(effortWord('none')).toBe('none (reasoning off)');
    expect(effortWord('minimal')).toBe('minimal');
    expect(effortWord('xhigh')).toBe('xhigh');
  });
});

describe('readBudget / budgetWords', () => {
  it('reads blank as none, and a positive number as USD', () => {
    expect(readBudget('  ')).toEqual({ ok: true, usd: null });
    expect(readBudget('5')).toEqual({ ok: true, usd: 5 });
    expect(readBudget(' 2.5 ')).toEqual({ ok: true, usd: 2.5 });
  });

  it('refuses zero, a negative and what is not a number', () => {
    for (const text of ['0', '-1', 'five', '1e']) {
      expect(readBudget(text).ok).toBe(false);
    }
  });

  it('words a ceiling for the roster, and none as nothing', () => {
    expect(budgetWords(5)).toBe('≤ 5 USD per run');
    expect(budgetWords(2.5)).toBe('≤ 2.5 USD per run');
    expect(budgetWords(null)).toBeNull();
  });
});

// _plans/agent-run-caps-as-settings.md 3.3 — the cap in the unit its setting counts.
describe('turnCapWords', () => {
  it('words model turns and tool calls by the setting key', () => {
    expect(turnCapWords(1000, 'harnesses.headless.maxTurns')).toBe('≤ 1000 model turns');
    expect(turnCapWords(1000, 'harnesses.headless.maxToolCalls')).toBe('≤ 1000 tool calls');
    expect(turnCapWords(40, 'sessions.maxTurns')).toBe('≤ 40 model turns');
    expect(turnCapWords(60, 'sessions.maxToolCalls')).toBe('≤ 60 tool calls');
  });

  it('is nothing for an agent with no cap', () => {
    expect(turnCapWords(null, null)).toBeNull();
    expect(turnCapWords(1000, null)).toBeNull();
    expect(turnCapWords(null, 'sessions.maxTurns')).toBeNull();
  });
});
