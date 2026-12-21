import type { Agent } from '../../src/shared/core/domain/types.js';

export function verifierAgent(over: Partial<Agent> = {}): Agent {
  return {
    id: 'agent-verifier',
    name: 'codex-headless-verifier',
    description: null,
    type: 'model',
    family: 'openai',
    harness: 'codex',
    model: 'gpt-6.3-astra',
    subscriptionFallbacks: [],
    mode: 'headless',
    effort: 'medium',
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: 'subscription',
    contextWindow: null,
    configuration: {},
    isActive: true,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...over,
  };
}

export function verifierAgentOf(
  agent: Agent | null = verifierAgent(),
): () => Promise<Agent | null> {
  return () => Promise.resolve(agent);
}
