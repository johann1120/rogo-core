// Agent row → AgentConfig, after admin-ui-execution-and-defaults Phase 10:
// harness/model/mode/effort/caps/authMode are the agent row's OWN fields now
// (they used to live indirectly via a `configuration.profile` catalog
// lookup). `mapAgentToConfig` is an identity mapping — the row's fields,
// `configuration.parameters` pulled out — not a lookup, and there is no more
// per-assignment override to apply: overriding a step now means naming a
// DIFFERENT agent, never swapping the profile under the same one.

import { describe, expect, it } from 'vitest';
import {
  agentConfigForAssignment,
  agentConfigFromProfile,
  mapAgentToConfig,
} from '../../src/agent-execution/core/domain/mapAgentToConfig.js';
import type { Agent } from '../../src/shared/core/domain/types.js';

function makeAgent(overrides: Partial<Agent> = {}): Agent {
  const now = new Date();
  return {
    id: 'agent-1',
    name: 'a',
    description: null,
    type: 'null',
    family: null,
    harness: 'none',
    model: null,
    mode: null,
    effort: null,
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: null,
    contextWindow: null,
    configuration: {},
    isActive: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('mapAgentToConfig', () => {
  it("returns the row's own fields, plus its identity and parameters", () => {
    const config = mapAgentToConfig(
      makeAgent({
        harness: 'claude_code',
        model: 'claude-sonnet-5',
        mode: 'headless',
        taskBudgetTokens: 200_000,
        permissionMode: 'bypassPermissions',
        authMode: 'subscription',
        contextWindow: null,
        configuration: { parameters: { foo: 'bar' } },
      }),
    );
    expect(config).toEqual({
      id: 'agent-1',
      name: 'a',
      type: 'null',
      mode: 'headless',
      harness: 'claude_code',
      model: 'claude-sonnet-5',
      modelEntryId: null,
      fallbackEntryIds: [],
      subscriptionFallbacks: [],
      effort: null,
      fast: false,
      // A row carries no turn cap and is never fixed-purpose, so its config has none: the run
      // reads the harness's setting (_plans/agent-run-caps-as-settings.md 3.2).
      maxTurns: null,
      maxBudgetUsd: null,
      taskBudgetTokens: 200_000,
      permissionMode: 'bypassPermissions',
      authMode: 'subscription',
      contextWindow: null,
      parameters: { foo: 'bar' },
    });
  });

  // llm-provider-design D15: the run's records name the entry, so the config
  // carries it. A fixture row that leaves it out names none.
  it('carries the model entry the row names, and null for a row that names none', () => {
    const entryId = '00000000-0000-4000-8000-0000000000e1';
    const routed = makeAgent({
      harness: 'dsh',
      model: 'splash/qwen3.8-27b',
      modelEntryId: entryId,
      fallbackEntryIds: [],
    });
    expect(mapAgentToConfig(routed).modelEntryId).toBe(entryId);
    expect(mapAgentToConfig(makeAgent({ modelEntryId: null })).modelEntryId).toBeNull();
    expect(mapAgentToConfig(makeAgent()).modelEntryId).toBeNull();
  });

  it('defaults only `parameters` when the row has no parameters of its own', () => {
    const config = mapAgentToConfig(makeAgent());
    expect(config.parameters).toEqual({});
    expect(config.mode).toBeNull();
    expect(config.harness).toBe('none');
    expect(config.model).toBeNull();
  });

  // `strictObject` on `agentConfigurationSchema`: the JSON blob holds only
  // per-agent extras now, never execution fields — a row still carrying one
  // (from before this migration, or a stray write) must fail loudly at read
  // time rather than have it silently ignored.
  it('refuses a configuration blob carrying anything but `parameters`', () => {
    expect(() =>
      mapAgentToConfig(makeAgent({ configuration: { profile: 'headless-dsh-qwen3-8' } })),
    ).toThrow();
    expect(() => mapAgentToConfig(makeAgent({ configuration: { maxRetries: 1 } }))).toThrow();
  });
});

describe('agentConfigFromProfile', () => {
  // The seam the callers with no Agent row use (golden-eval, the intake
  // draft) — the catalog stays as internal reference data for exactly this.
  it('builds a config from a catalog profile id plus a bare identity', () => {
    const direct = agentConfigFromProfile('headless-dsh-qwen3-8', {
      id: 'agent-1',
      name: 'a',
      type: 'null',
    });
    expect(direct).toEqual({
      id: 'agent-1',
      name: 'a',
      type: 'null',
      mode: 'headless',
      contextWindow: 131_072,
      // dsh, not Claude: headless runs on dsh, always — see the rule in
      // `execution-profile-catalog.spec.ts`.
      harness: 'dsh',
      model: 'ollama/qwen3.8:27b',
      // A catalog profile names a model, never an entry.
      modelEntryId: null,
      fallbackEntryIds: [],
      subscriptionFallbacks: [],
      // Every catalog profile that runs a model names an effort.
      effort: 'high',
      // No cap of its own: the run reads `harnesses.headless.maxToolCalls`
      // (_plans/agent-run-caps-as-settings.md 3.1).
      maxTurns: null,
      maxBudgetUsd: null,
      // Read from the catalog, so it moves when the catalog does: sized
      // against the 131 072 window (profile-catalog.ts carries the arithmetic).
      taskBudgetTokens: 1_600_000,
      permissionMode: 'bypassPermissions',
      authMode: 'none',
      parameters: {},
    });
  });

  // The two fixed-purpose caps live on their catalog profiles, which no row carries — this seam is
  // the only way to them (_plans/agent-run-caps-as-settings.md 3.2).
  it("keeps a fixed-purpose profile's own turn cap", () => {
    const identity = { id: 'agent-1', name: 'a', type: 'null' };
    expect(agentConfigFromProfile('headless-dsh-qwen3-8-intake-draft', identity).maxTurns).toBe(1);
    expect(agentConfigFromProfile('headless-dsh-qwen3-8-golden-eval', identity).maxTurns).toBe(20);
  });

  it('throws on an unknown profile id, naming it', () => {
    expect(() =>
      agentConfigFromProfile('headless-gpt-9', { id: 'agent-1', name: 'a', type: 'null' }),
    ).toThrow(/headless-gpt-9/);
  });
});

describe('agentConfigForAssignment', () => {
  it('is the same mapping as mapAgentToConfig — no override left to apply', () => {
    const agent = makeAgent({
      harness: 'claude_code',
      model: 'claude-sonnet-5',
      mode: 'headless',
      configuration: { parameters: { k: 'v' } },
    });
    expect(agentConfigForAssignment(agent)).toEqual(mapAgentToConfig(agent));
  });
});
