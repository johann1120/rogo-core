// What `BaseAgent` files as the session row's cost. Three facts, and the
// wrapper must not flatten them: a session that priced itself (a number), a
// session that ran and could not be priced (null — billed, amount unknown),
// and NO session at all (0 — a system or null agent ran no model, which is
// free). The last is the easy one to get wrong: `?? null` over a missing
// session filed every deterministic commit and verify step of CR-bdeac571 as
// unpriced spend.

import { afterEach, describe, expect, it } from 'vitest';

import type { AgentContext, AgentResult } from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import {
  registerSessionTracker,
  resetSessionTracker,
} from '../../../src/agent-execution/core/ports/SessionTracker.port.js';
import { BaseAgent } from '../../../src/agent-execution/infrastructure/agents/base-agent.js';
import { FakeSessionTracker } from '../../../src/shared/core/ports/__fakes__/FakeSessionTracker.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const config = agentConfigFromProfile('headless-dsh-qwen3-8', {
  id: 'a',
  name: 'a',
  type: 'model',
});

class Canned extends BaseAgent {
  constructor(private readonly result: AgentResult) {
    super(config);
  }
  protected doExecute(): Promise<AgentResult> {
    return Promise.resolve(this.result);
  }
}

function context(): AgentContext {
  return {
    correlationId: 'corr-1',
    // An activity a model may work: BaseAgent refuses a model config on a
    // system activity before it starts (`core/assignments/runs-on.ts`).
    activityType: 'developer',
    activityRecordId: 'rec-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 7,
    changeRequestTitle: 'Refresh README status stamp',
    changeRequestSlug: 'refresh-readme-status-stamp',
    changeRequestBranch: 'feature/cr-7-refresh-readme-status-stamp',
    repositoryId: 'repo-1',
    repositoryName: 'repo',
    worktreePath: '/wt',
    crDocsDir: '/wt/_rogo/change-requests/CR-7-refresh-readme-status-stamp',
    activityRole: 'planner',
    activityOutputShape: 'document',
    structuredContract: null,
    stepKey: 'default-phase-1--developer/cycle-1',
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
  };
}

async function rowCostAfter(result: AgentResult): Promise<number | null> {
  const store = createInMemoryStore();
  registerSessionTracker(new FakeSessionTracker(store));
  await new Canned(result).execute(context());
  const [row, ...rest] = store.agentSessions.values();
  expect(rest).toHaveLength(0);
  if (row === undefined) throw new Error('no session row was written');
  return row.apiCostUsd;
}

const done = (session?: AgentResult['session']): AgentResult => ({
  status: 'success',
  outputData: null,
  artifacts: [],
  ...(session !== undefined && { session }),
});

describe('BaseAgent — what the session row says the run cost', () => {
  afterEach(() => {
    resetSessionTracker();
  });

  // No session filing 0 and a priced session filing its number are base-agent-session-end.baseline's.
  it('a session that ran and could not be priced stays null — billed, amount unknown, never 0', async () => {
    expect(await rowCostAfter(done({ estimatedCost: null }))).toBeNull();
    expect(await rowCostAfter(done({ model: 'openrouter/x' }))).toBeNull();
  });
});
