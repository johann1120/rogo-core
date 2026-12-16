import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AgentConfig, AgentContext } from '../../src/agent-execution/core/domain/agent.js';
import { NullAgent } from '../../src/agent-execution/infrastructure/agents/null-agent.js';

import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

const config: AgentConfig = {
  id: '00000000-0000-4000-8000-000000000006',
  name: 'null',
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
};

const context = (recordId: string): AgentContext => ({
  correlationId: 'corr-1',
  activityType: 'solution_architect',
  activityRecordId: recordId,
  changeRequestId: 'cr-1',
  changeRequestNumber: 1,
  changeRequestTitle: 't',
  changeRequestSlug: 't',
  changeRequestBranch: 'feature/cr-1-t',
  repositoryId: 'repo-1',
  repositoryName: 'r',
  worktreePath: '/fake/repos/repo-1/worktrees/cr-1',
  crDocsDir: '/fake/repos/repo-1/worktrees/cr-1/_rogo/change-requests/CR-1-t',
  activityRole: 'designer',
  activityOutputShape: 'document',
  structuredContract: null,
  stepKey: 'step-1/cycle-1',
  priorOutputs: {},
  stepParameters: {},
  decisionMemory: [],
  documents: null,
  files: { requirements: null, design: null, plan: null, phasePlan: null },
  reviewComments: [],
  history: '',
  phase: null,
  areas: null,
  agentConfig: config,
});

describe('NullAgent', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('returns success with zero token usage and writes one agent_session row', async () => {
    const agent = new NullAgent(config);
    const result = await agent.execute(context('record-1'));

    expect(result.status).toBe('success');
    expect(result.outputData).toEqual({
      shape: 'auto_approved',
      summary: 'Null agent — review level inactive',
      reason: 'Null agent — review level inactive',
    });
    expect(result.artifacts).toEqual([]);
    expect(result.session?.tokenUsage).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
    });
    expect(result.session?.estimatedCost).toBe(0);
    expect(harness.store.agentSessions.size).toBe(1);
  });

  it('creates an independent session row per invocation', async () => {
    const agent = new NullAgent(config);
    await agent.execute(context('record-1'));
    await agent.execute(context('record-2'));
    expect(harness.store.agentSessions.size).toBe(2);
  });
});
