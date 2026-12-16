import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type {
  AgentConfig,
  AgentContext,
  AgentResult,
  IAgent,
} from '../../src/agent-execution/core/domain/agent.js';
import { AgentFactory } from '../../src/agent-execution/infrastructure/agents/agent-factory.js';
import { NullAgent } from '../../src/agent-execution/infrastructure/agents/null-agent.js';

import { buildTestApp, resetAllPorts } from './_setup.js';

const config = (overrides: Partial<AgentConfig> = {}): AgentConfig => ({
  id: 'agent-1',
  name: 'stub',
  type: 'null',
  mode: null,
  harness: 'none',
  effort: null,
  model: null,
  modelEntryId: null,
  fallbackEntryIds: [],
  maxTurns: null,
  maxBudgetUsd: null,
  taskBudgetTokens: null,
  permissionMode: null,
  authMode: null,
  contextWindow: null,
  parameters: {},
  ...overrides,
});

describe('AgentFactory', () => {
  beforeEach(() => {
    buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it("returns NullAgent for type:'null'", () => {
    const factory = new AgentFactory();
    expect(factory.createAgent(config())).toBeInstanceOf(NullAgent);
  });

  it('throws with the registered-keys list on an unknown key', () => {
    const factory = new AgentFactory();
    expect(() => factory.createAgent(config({ type: 'mystery' }))).toThrow(/null/);
  });

  it('registerCreator extends the factory in-place', () => {
    const factory = new AgentFactory();
    const stub: IAgent = {
      execute: (_ctx: AgentContext): Promise<AgentResult> =>
        Promise.resolve({ status: 'success', outputData: null, artifacts: [] }),
    };
    factory.registerCreator('null', () => stub);
    const agent = factory.createAgent(config());
    expect(agent).toBe(stub);
  });

  // execution-profiles Phase 4 — the creator key. A model-running agent is
  // keyed on (mode, harness) from its PROFILE, so the two interactive modes
  // that used to share one type string now reach different creators; an agent
  // that runs no model keeps its type as the key, because its type is its
  // behaviour.
  describe('creator key', () => {
    const stub: IAgent = {
      execute: (_ctx: AgentContext): Promise<AgentResult> =>
        Promise.resolve({ status: 'success', outputData: null, artifacts: [] }),
    };

    it('keys a model-running agent on <mode>:<harness>, not on its type', () => {
      const factory = new AgentFactory();
      factory.registerCreator('headless:claude_code', () => stub);
      const agent = factory.createAgent(
        config({ type: 'anything_at_all', mode: 'headless', harness: 'claude_code' }),
      );
      expect(agent).toBe(stub);
    });

    it('routes the two interactive modes to different creators', () => {
      const other: IAgent = {
        execute: () => Promise.resolve({ status: 'success', outputData: null, artifacts: [] }),
      };
      const factory = new AgentFactory();
      factory.registerCreator('auto_session:claude_code', () => stub);
      factory.registerCreator('user_session:claude_code', () => other);
      expect(
        factory.createAgent(
          config({
            type: 'model',
            mode: 'auto_session',
            harness: 'claude_code',
          }),
        ),
      ).toBe(stub);
      expect(
        factory.createAgent(
          config({ type: 'model', mode: 'user_session', harness: 'claude_code' }),
        ),
      ).toBe(other);
    });

    it('names the missing key when no creator matches the harness', () => {
      const factory = new AgentFactory();
      expect(() => factory.createAgent(config({ mode: 'headless', harness: 'dsh' }))).toThrow(
        /headless:dsh/,
      );
    });
  });
});
