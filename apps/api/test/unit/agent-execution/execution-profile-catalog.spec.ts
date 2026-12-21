// The execution profile catalog (execution-profiles Phase 1): the named
// (mode, harness, model, effort, caps) tuples.
//
// The whole point of a code-owned catalog is that an illegal combination is
// unrepresentable rather than rejected at run time — so what is worth pinning
// is the validator itself. Each `it` below is one way a later phase could add
// a plausible-looking entry that would fail at run time on a real CR: a model
// handed to the wrong harness, a mode the harness does not support, an effort
// it cannot express, a model-running profile with no credential named.
//
// Plus the two facts the migration in Phase 2 depends on: the shipped catalog
// is internally consistent, and its five migration profiles still carry
// exactly what the seeded agent rows carry today.

import { describe, expect, it, vi } from 'vitest';
import { computeAgentName } from '../../../src/agent-execution/core/domain/agent-name.js';
import {
  declaredHarnessIds,
  type ExecutionProfile,
  type HarnessId,
  harnessCapabilities,
  isHarnessDeclared,
} from '../../../src/agent-execution/core/domain/execution-profile.js';
import {
  allExecutionProfiles,
  assertCatalogConsistent,
  assertValidProfile,
  executionProfile,
  isKnownProfile,
  NO_MODEL_PROFILE,
} from '../../../src/agent-execution/core/domain/profile-catalog.js';
import { DEFAULT_CODE_MODEL } from '../../../src/models/core/domain/models.js';

// The harnesses a case says count no turn unit (3.1's rule): none, outside that case.
const uncounted = vi.hoisted(() => new Set<string>());
vi.mock('../../../src/agent-execution/core/domain/execution-profile.js', async (original) => {
  const real =
    await original<
      typeof import('../../../src/agent-execution/core/domain/execution-profile.js')
    >();
  return {
    ...real,
    harnessCapabilities: (id: HarnessId) => {
      const caps = real.harnessCapabilities(id);
      return uncounted.has(id) ? { ...caps, turnCapUnit: null } : caps;
    },
  };
});

// The name a profile's agent row would compute — the thing two rows must not
// share, since `assertNoTwin` refuses the second and independence is per row.
function nameOf(p: ExecutionProfile): string {
  return computeAgentName({
    type: 'model',
    harness: p.harness,
    model: p.model,
    mode: p.mode,
    effort: p.effort,
  });
}

// A valid Claude profile to mutate one field of per test.
function claudeProfile(over: Partial<ExecutionProfile> = {}): ExecutionProfile {
  return {
    id: 'test-profile',
    description: 'test',
    mode: 'auto_session',
    harness: 'claude_code',
    // Claude Code owns its own model access, so a profile must NOT name one.
    model: DEFAULT_CODE_MODEL,
    effort: 'high',
    maxTurns: 10,
    maxBudgetUsd: null,
    taskBudgetTokens: 1000,
    permissionMode: 'bypassPermissions',
    authMode: 'subscription',
    contextWindow: null,
    ...over,
  };
}

describe('shipped catalog', () => {
  it('is internally consistent', () => {
    expect(() => {
      assertCatalogConsistent(allExecutionProfiles());
    }).not.toThrow();
  });

  // No allow-list of ids any more — what still has to hold is the SHAPE each
  // harness needs: a dsh id names its route first, a Claude id never does.
  it('names a model in the shape its own harness needs, for every entry', () => {
    for (const p of allExecutionProfiles()) {
      if (p.model === null) continue;
      if (p.harness === 'dsh') expect(p.model).toMatch(/^[^/\s]+\/\S+$/);
      else expect(p.model).not.toContain('/');
    }
  });

  it('names a mode its harness supports, for every entry', () => {
    for (const p of allExecutionProfiles()) {
      if (p.mode === null) continue;
      expect(harnessCapabilities(p.harness).modes).toContain(p.mode);
    }
  });

  it('has the two code-picked profiles the callers reference by constant', () => {
    expect(isKnownProfile('headless-dsh-qwen3-8-intake-draft')).toBe(true);
    expect(isKnownProfile(NO_MODEL_PROFILE)).toBe(true);
  });

  // Phase 2 migrates the seeded agent rows onto these ids. If a value here
  // drifts, that migration silently changes how the pipeline runs.
  it('carries the seeded headless agent config unchanged', () => {
    const p = executionProfile('headless-dsh-qwen3-8');
    expect(p).toMatchObject({
      mode: 'headless',
      harness: 'dsh',
      model: 'ollama/qwen3.8:27b',
      effort: 'high',
      contextWindow: 131_072,
      // From `harnesses.headless.maxToolCalls` (_plans/agent-run-caps-as-settings.md 3.1).
      maxTurns: null,
      // Sized against the window (× 12), not picked round — see the note in
      // profile-catalog.ts. Inert on dsh until it publishes a budget option.
      taskBudgetTokens: 1_600_000,
      permissionMode: 'bypassPermissions',
      authMode: 'none',
    });
  });

  // The ml01 reviewing profile is deleted (operator directive) — it could not
  // get a valid payload past `submit_design_review`. Reviews run on the
  // OpenRouter DeepSeek row, whose budget is its own and tighter still.
  it('gives the reviewing half its own, tighter token budget', () => {
    const review = executionProfile('headless-dsh-openrouter-deepseek-v4-flash-review');
    const produce = executionProfile('headless-dsh-openrouter-qwen3-8-flash');
    expect(review.taskBudgetTokens).toBe(650_000);
    // The claim is the RELATION, not the number: a review reads and verdicts,
    // a producer iterates. Pinning the literal alone let the two drift into
    // any order as long as neither changed.
    expect(review.taskBudgetTokens ?? 0).toBeLessThan(produce.taskBudgetTokens ?? 0);
  });

  // 4a — every budget in the catalog is a multiple of the window it runs in,
  // because `totalTokens` counts cached reads and a step working near full
  // context costs about a window per request. A budget below its own window is
  // a wall, not a pace: the old 200 000 against a 131 072 window bought ~1.5
  // requests for a run allowed 60 tool calls.
  it('never sets a token budget below the window it runs in', () => {
    for (const p of allExecutionProfiles()) {
      if (p.taskBudgetTokens === null || p.contextWindow === null) continue;
      expect(p.taskBudgetTokens, `${p.id} budgets less than one context`).toBeGreaterThan(
        p.contextWindow,
      );
    }
  });

  // The Ask chain's two profiles declare their windows: with none, the Ask evidence
  // budget assumed 128 000 tokens and refused every prod change_impact ask as
  // context_limit (2026-11-23/24).
  it('declares the windows of the headless Opus 5.5 and GPT-6.1 Sol profiles', () => {
    expect(executionProfile('headless-claude-opus-5-5').contextWindow).toBe(1_000_000);
    expect(executionProfile('headless-codex-gpt-6-1-sol').contextWindow).toBe(475_000);
  });

  it('carries the seeded interactive agent config unchanged', () => {
    expect(executionProfile('auto-session-claude-sonnet')).toMatchObject({
      mode: 'auto_session',
      model: DEFAULT_CODE_MODEL,
      // From `sessions.maxTurns` (_plans/agent-run-caps-as-settings.md 3.1); the USD cap stays.
      maxTurns: null,
      maxBudgetUsd: 10,
      authMode: 'subscription',
      contextWindow: null,
    });
  });

  // No profile may leave effort unstated. `high` is what the Claude Agent SDK
  // documents as its own default, so naming it on the seeded-row profiles says
  // out loud what those agents were already doing — and puts it in the grid and
  // in the computed name, where a null left a blank.
  it('names an effort on every profile that runs a model', () => {
    for (const p of allExecutionProfiles()) {
      if (p.harness === 'none') expect(p.effort).toBeNull();
      else expect(p.effort).not.toBeNull();
    }
  });

  it('states the SDK default on the profiles that stand in for a seeded row', () => {
    for (const id of [
      'auto-session-claude-sonnet',
      'user-session-claude',
      'headless-dsh-qwen3-8-intake-draft',
    ]) {
      expect(executionProfile(id).effort).toBe('high');
    }
  });

  // Headless Claude is back, on the operator's subscription (2026-09-29): the
  // catalog carries a producing and a reviewing entry, both on our credential
  // (the subscription), both capped in model turns by the setting, both
  // unbudgeted in USD — the subscription spends plan quota, not dollars.
  it('offers headless Claude on the subscription, capped by turns', () => {
    const headless = allExecutionProfiles().filter(
      (p) => p.mode === 'headless' && p.harness === 'claude_code',
    );
    expect(headless.map((p) => p.id)).toEqual(
      expect.arrayContaining(['headless-claude-sonnet-5-5', 'headless-claude-sonnet-5-5-review']),
    );
    for (const p of headless) {
      expect(p.authMode).toBe('subscription');
      expect(p.maxTurns).toBeNull();
      expect(harnessCapabilities(p.harness).turnCapUnit).toBe('model_turns');
      expect(p.maxBudgetUsd).toBeNull();
    }
  });

  // The headless Claude pair lives on one model, so the reviewer's computed
  // name must differ on effort — otherwise the two seeded rows are twins and
  // every review throws `IndependenceViolationError` before it runs.
  it('keeps the headless Claude reviewer nameably distinct from its producer', () => {
    const producer = executionProfile('headless-claude-sonnet-5-5');
    const reviewer = executionProfile('headless-claude-sonnet-5-5-review');
    expect(nameOf(reviewer)).not.toBe(nameOf(producer));
  });

  // Sonnet 5.5 and Opus 5.5 are offered in every mode Claude Code runs.
  it('offers Sonnet 5.5 and Opus 5.5 in every Claude mode', () => {
    for (const model of ['claude-sonnet-5-5', 'claude-opus-5-5']) {
      const modes = allExecutionProfiles()
        .filter((p) => p.harness === 'claude_code' && p.model === model)
        .map((p) => p.mode);
      expect(new Set(modes)).toEqual(new Set(['headless', 'auto_session', 'user_session']));
    }
  });

  // A name IS an agent's identity, so the reviewing profile must compute a
  // different one from the producing profile. Two rows sharing a name means
  // validator and producer are the same row, and every review then throws
  // `IndependenceViolationError` before it runs — observed on the rig as four
  // reviewers "rejecting" with no comments and the architect rewriting against
  // nothing until the gate exhausted.
  //
  // The ml01 pair used to make this work with an effort gap, because the two
  // shared a model. That reviewing profile is deleted (operator directive): it
  // could not get a valid payload past `submit_design_review`. The reviewer is
  // now a different MODEL, and a different family with it, which is what an L3
  // review demands anyway — so the names differ on more than effort.
  it('keeps the reviewing profile nameably distinct from the producing one', () => {
    const producer = executionProfile('headless-dsh-qwen3-8');
    const reviewer = executionProfile('headless-dsh-openrouter-deepseek-v4-flash-review');
    expect(reviewer.model).not.toBe(producer.model);
    expect(nameOf(reviewer)).not.toBe(nameOf(producer));
  });

  it('offers at least one profile that does raise effort above it', () => {
    expect(allExecutionProfiles().some((p) => p.effort === 'xhigh')).toBe(true);
  });

  // The state this replaces. A model profile with no effort is refused at
  // catalog load, naming what it could have said instead.
  it('refuses a model profile that names no effort', () => {
    expect(() => {
      assertValidProfile(claudeProfile({ effort: null }));
    }).toThrow(/must name an effort/);
  });

  // harness-session-modes Phase 0 — the modes are named after who starts the
  // session, and the ids say the same word the mode does. An id in the old
  // vocabulary would be a second name for one thing, which is what the rename
  // exists to remove.
  it('names every session profile after its mode, never the retired vocabulary', () => {
    for (const p of allExecutionProfiles()) {
      expect(p.id).not.toMatch(/system-session|own-session/);
      if (p.mode === 'auto_session') expect(p.id).toMatch(/^auto-session-/);
      if (p.mode === 'user_session') expect(p.id).toMatch(/^user-session-/);
      if (p.mode === 'headless') expect(p.id).toMatch(/^headless-/);
    }
  });
});

describe('lookup', () => {
  it('names the offending id when the profile is unknown', () => {
    expect(() => executionProfile('headless-gpt-9')).toThrow(/headless-gpt-9/);
  });

  it('does not fall back to a default profile', () => {
    expect(() => executionProfile('')).toThrow();
    expect(isKnownProfile('')).toBe(false);
  });
});

describe('harness capabilities', () => {
  it('declares every harness that has an adapter', () => {
    // Exactly five: Claude Code, dsh, Codex and Grok (subscription-fallback
    // Phases 4–5), and `none` for the agents that run no model. Anything else
    // is a harness with no adapter behind it.
    expect(declaredHarnessIds()).toContain('claude_code');
    expect(declaredHarnessIds()).toContain('dsh');
    expect(declaredHarnessIds()).toContain('codex');
    expect(declaredHarnessIds()).toContain('grok');
    expect(declaredHarnessIds()).toContain('none');
    expect(declaredHarnessIds()).toHaveLength(5);
  });

  it('throws for a harness id with no declared capabilities', () => {
    // The backstop for a hand-built config naming a harness the platform has
    // never heard of: capabilities are declared, never inferred.
    const unknown = 'grok_harness' as HarnessId;
    expect(isHarnessDeclared(unknown)).toBe(false);
    expect(() => harnessCapabilities(unknown)).toThrow(/grok_harness/);
  });

  it("gives the 'none' harness no modes and no efforts", () => {
    expect(harnessCapabilities('none').modes).toEqual([]);
    expect(harnessCapabilities('none').efforts).toEqual([]);
  });
});

describe('validation refuses an illegal tuple', () => {
  // There is no allow-list of model ids any more — an agent row names what it
  // runs. What is still refused is an alias that moves under us between SDK
  // releases, which would make a recorded run unreproducible.
  it('a Claude model named by a moving alias', () => {
    expect(() => {
      assertValidProfile(claudeProfile({ model: 'sonnet' }));
    }).toThrow(/alias that moves between SDK releases/);
  });

  it('a harness with no declared capabilities', () => {
    expect(() => {
      assertValidProfile(claudeProfile({ harness: 'grok_harness' as HarnessId }));
    }).toThrow(/no declared capabilities/);
  });

  it('a model-running profile with no model', () => {
    expect(() => {
      assertValidProfile(claudeProfile({ model: null }));
    }).toThrow(/requires a model/);
  });

  it('a model-running profile with no mode', () => {
    expect(() => {
      assertValidProfile(claudeProfile({ mode: null }));
    }).toThrow(/requires a mode/);
  });

  it("a 'none' harness that names a model, a mode or an effort", () => {
    const base = claudeProfile({
      harness: 'none',
      mode: null,
      model: null,
      permissionMode: null,
      authMode: null,
      contextWindow: null,
    });
    expect(() => {
      assertValidProfile({ ...base, model: DEFAULT_CODE_MODEL });
    }).toThrow(/model must be null/);
    expect(() => {
      assertValidProfile({ ...base, mode: 'headless' });
    }).toThrow(/mode must be null/);
    expect(() => {
      assertValidProfile({ ...base, effort: 'high' });
    }).toThrow(/effort must be null/);
  });

  it('a platform-driven mode that names no credential', () => {
    expect(() => {
      assertValidProfile(claudeProfile({ authMode: null }));
    }).toThrow(/authMode must be set/);
  });

  // Claude runs on the operator's subscription only (llm-provider-design D13):
  // no Anthropic API key, anywhere.
  it('a Claude profile on an API key', () => {
    expect(harnessCapabilities('claude_code').authModes).toEqual(['subscription']);
    expect(() => {
      assertValidProfile(claudeProfile({ authMode: 'api_key' }));
    }).toThrow(/harness 'claude_code' cannot authenticate with authMode 'api_key'/);
  });

  it("an 'user_session' that claims a credential or a permission mode", () => {
    const own = claudeProfile({ mode: 'user_session', permissionMode: null, authMode: null });
    expect(() => {
      assertValidProfile({ ...own, authMode: 'subscription' });
    }).toThrow(/authMode must be null/);
    expect(() => {
      assertValidProfile({ ...own, permissionMode: 'bypassPermissions' });
    }).toThrow(/permissionMode must be null/);
  });

  // _plans/agent-run-caps-as-settings.md 3.1: a profile with no cap of its own reads the setting in
  // its harness's unit, so a harness that counts none must name one.
  it('a headless or hosted profile whose harness counts no turn unit and names no cap', () => {
    expect(() => {
      assertValidProfile(claudeProfile({ maxTurns: null }));
    }).not.toThrow();
    uncounted.add('claude_code');
    try {
      expect(() => {
        assertValidProfile(claudeProfile({ maxTurns: null }));
      }).toThrow(/needs a turn cap/);
      expect(() => {
        assertValidProfile(claudeProfile({ maxTurns: 5 }));
      }).not.toThrow();
    } finally {
      uncounted.clear();
    }
  });

  it('keeps the fixed-purpose caps and nothing else', () => {
    const fixed = allExecutionProfiles().filter((p) => p.maxTurns !== null);
    expect(Object.fromEntries(fixed.map((p) => [p.id, p.maxTurns]))).toEqual({
      'headless-dsh-qwen3-8-intake-draft': 1,
      'headless-dsh-qwen3-8-golden-eval': 20,
    });
  });

  it('a non-positive cap', () => {
    expect(() => {
      assertValidProfile(claudeProfile({ maxTurns: 0 }));
    }).toThrow(/maxTurns/);
    expect(() => {
      assertValidProfile(claudeProfile({ taskBudgetTokens: -1 }));
    }).toThrow(/taskBudgetTokens/);
    expect(() => {
      assertValidProfile(claudeProfile({ maxBudgetUsd: 0 }));
    }).toThrow(/maxBudgetUsd/);
  });

  it('a duplicate id', () => {
    expect(() => {
      assertCatalogConsistent([claudeProfile(), claudeProfile()]);
    }).toThrow(/Duplicate/);
  });
});
