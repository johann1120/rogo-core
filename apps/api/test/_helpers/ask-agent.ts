import type { InMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';

export const ASK_AGENT_ID = '00000000-0000-4000-8000-0000000000a5';

export function assignAskAgent(store: InMemoryStore): void {
  const now = new Date(0);
  store.agents.set(ASK_AGENT_ID, {
    id: ASK_AGENT_ID,
    name: 'codex-headless-gpt-6-3-astra-low',
    description: null,
    type: 'model',
    family: 'openai',
    harness: 'codex',
    model: 'gpt-6.3-astra',
    mode: 'headless',
    effort: 'low',
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: 'bypassPermissions',
    authMode: 'subscription',
    contextWindow: null,
    configuration: {},
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  store.activities.set('ask', {
    activityType: 'ask',
    displayName: 'ask',
    description: null,
    mode: 'agent',
    role: 'analyst',
    structuredContract: null,
    outputShape: 'document',
    contextRequirements: [] as unknown as Record<string, unknown>,
    promptTemplatePath: '_docs/prompts/ask.md',
    sortOrder: 999,
    isActive: true,
    createdAt: now,
  });
  store.activityAgents.set('ask-global-row', {
    id: 'ask-global-row',
    activityType: 'ask',
    agentId: ASK_AGENT_ID,
    scopeLevel: 'global',
    scopeId: null,
    assuranceLevel: null,
    source: 'operator',
    clientId: null,
    customerId: null,
    repositoryId: null,
    changeRequestId: null,
    panelMemberIds: [],
    createdAt: now,
    updatedAt: now,
  });
}
