// Which kind of agent may work an activity (pipeline-efficiency #3). A system
// activity assigned to a model — the row an existing stack kept for
// `phase_planner` after it became code — is refused before the agent starts,
// never quietly run.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CATALOG_AGENT_IDS,
  globalDefaultPolicy,
  SYSTEM_ACTIVITIES,
} from '../../../src/agent-execution/core/assignments/global-default-policy.js';
import { refusalToWork } from '../../../src/agent-execution/core/assignments/runs-on.js';
import type { AgentContext, AgentResult } from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import {
  registerSessionTracker,
  resetSessionTracker,
} from '../../../src/agent-execution/core/ports/SessionTracker.port.js';
import { BaseAgent } from '../../../src/agent-execution/infrastructure/agents/base-agent.js';
import { activityTypeDefinition } from '../../../src/change-requests/core/activities/activity-types.js';
import { AgentCannotWorkActivityError } from '../../../src/shared/core/domain/errors.js';
import { FakeSessionTracker } from '../../../src/shared/core/ports/__fakes__/FakeSessionTracker.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';

const dsh = { name: 'dsh-qwen', type: 'model' };

describe('refusalToWork', () => {
  it('refuses a model or a person on a system activity, naming the fix', () => {
    const refusal = refusalToWork('phase_planner', dsh);
    expect(refusal).toMatch(/'phase_planner' is a system activity/);
    expect(refusal).toMatch(/never on 'dsh-qwen' \(model\)/);
    expect(refusal).toMatch(/system agent on the Execution page/);
    expect(refusalToWork('phase_committer', { name: 'human', type: 'human' })).not.toBeNull();
  });

  it('lets the system agent, and the hermetic Null stand-in, work a system activity', () => {
    expect(refusalToWork('phase_planner', { name: 'system', type: 'system' })).toBeNull();
    // `remote_ci` is a system activity that lives on Null by default.
    expect(refusalToWork('remote_ci', { name: 'null-agent', type: 'null' })).toBeNull();
  });

  it('refuses the system agent on an activity a model works', () => {
    expect(refusalToWork('developer', { name: 'system', type: 'system' })).toMatch(
      /has no code for it/,
    );
    expect(refusalToWork('developer', dsh)).toBeNull();
  });

  it('does not judge an activity type the registry does not know', () => {
    expect(refusalToWork('fixture_activity', dsh)).toBeNull();
  });
});

// The policy and the registry must agree, or the seed would hand a system
// activity to an agent the guard then refuses.
describe('the default policy and the registry', () => {
  it('declares every activity it puts on the system agent as a system activity', () => {
    for (const type of SYSTEM_ACTIVITIES) {
      expect(activityTypeDefinition(type)?.mode, type).toBe('system');
    }
  });

  it('puts phase_planner on the system agent, on the rig and off it', () => {
    for (const harness of [null, 'dsh'] as const) {
      expect(globalDefaultPolicy(harness).defaultAgentFor('phase_planner')).toBe(
        CATALOG_AGENT_IDS.system,
      );
    }
  });

  it('never defaults a system activity to an agent the guard refuses', () => {
    const kindOf = new Map<string, string>([
      [CATALOG_AGENT_IDS.system, 'system'],
      [CATALOG_AGENT_IDS.nullAgent, 'null'],
    ]);
    for (const harness of [null, 'dsh'] as const) {
      const policy = globalDefaultPolicy(harness);
      for (const type of SYSTEM_ACTIVITIES) {
        const kind = kindOf.get(policy.defaultAgentFor(type)) ?? 'model';
        expect(refusalToWork(type, { name: 'default', type: kind }), type).toBeNull();
      }
    }
  });
});

class Probe extends BaseAgent {
  ran = false;
  protected doExecute(): Promise<AgentResult> {
    this.ran = true;
    return Promise.resolve({ status: 'success', outputData: null, artifacts: [] });
  }
}

function context(activityType: string): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType,
    activityRecordId: 'rec-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 7,
    changeRequestTitle: 't',
    changeRequestSlug: 't',
    changeRequestBranch: 'feature/cr-7-t',
    repositoryId: 'repo-1',
    repositoryName: 'repo',
    worktreePath: '/wt',
    crDocsDir: '/wt/_rogo/change-requests/CR-7-t',
    activityRole: 'planner',
    activityOutputShape: 'document',
    structuredContract: null,
    stepKey: 'phase-1--default-phase-0--phase_planner/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    agentConfig: agentConfigFromProfile('headless-dsh-qwen3-8', {
      id: 'a',
      name: 'a',
      type: 'model',
    }),
  };
}

describe('BaseAgent', () => {
  let store: InMemoryStore;
  beforeEach(() => {
    store = createInMemoryStore();
    registerSessionTracker(new FakeSessionTracker(store));
  });
  afterEach(() => {
    resetSessionTracker();
  });

  it('refuses a stale model assignment on phase_planner before it runs, as a domain error', async () => {
    const agent = new Probe(
      agentConfigFromProfile('headless-dsh-qwen3-8', { id: 'a', name: 'dsh-qwen', type: 'model' }),
    );
    const run = agent.execute(context('phase_planner'));
    await expect(run).rejects.toBeInstanceOf(AgentCannotWorkActivityError);
    await expect(run).rejects.toMatchObject({ retryable: false, activityType: 'phase_planner' });
    // Nothing started: no model call, no session row.
    expect(agent.ran).toBe(false);
    expect(store.agentSessions.size).toBe(0);
  });

  it('runs an activity the agent may work', async () => {
    const agent = new Probe(
      agentConfigFromProfile('headless-dsh-qwen3-8', { id: 'a', name: 'dsh-qwen', type: 'model' }),
    );
    await agent.execute(context('developer'));
    expect(agent.ran).toBe(true);
  });
});
