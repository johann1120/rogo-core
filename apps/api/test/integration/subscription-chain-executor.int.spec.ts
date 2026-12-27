// The executor's side of a subscription chain (_plans/subscription-fallback/design.md, D6): a
// writing step on an agent with a chain gets the worktree's restore, a read-only one never does;
// and a read-only step whose agent has a link that cannot hold one (`checked`, Codex) gets a copy
// of the worktree to run it in (codex-look-only-steps.md) — a writing step, or an agent with no
// such link, never does.

import type { PrismaClient } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  AgentConfig,
  AgentContext,
  AgentResult,
} from '../../src/agent-execution/core/domain/agent.js';
import { getAgentFactory } from '../../src/agent-execution/core/ports/AgentFactory.port.js';
import { BaseAgent } from '../../src/agent-execution/infrastructure/agents/base-agent.js';
import { registerActivityContracts } from '../../src/change-requests/core/activities/index.js';
import type { Agent } from '../../src/shared/core/domain/types.js';
import type { FakeAgentFactory } from '../../src/shared/core/ports/__fakes__/FakeAgentFactory.js';
import { FakeEventPublisher } from '../../src/shared/core/ports/__fakes__/FakeEventPublisher.js';
import { fakeUuid } from '../../src/shared/core/ports/__fakes__/store.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { executorOver } from '../_helpers/executor-over.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const CHAINED: Partial<Agent> = {
  type: 'model',
  family: 'anthropic',
  harness: 'claude_code',
  mode: 'headless',
  model: 'claude-sonnet-5-5',
  effort: 'medium',
  authMode: 'subscription',
  permissionMode: 'bypassPermissions',
  modelEntryId: null,
  subscriptionFallbacks: [{ profile: 'headless-grok-4-6-review', effort: 'medium' }],
};

// What the agent was handed, by the last run.
const seen: { context: AgentContext | undefined } = { context: undefined };

class Seeing extends BaseAgent {
  protected doExecute(context: AgentContext): Promise<AgentResult> {
    seen.context = context;
    return Promise.resolve({
      status: 'success',
      outputData: { shape: 'auto_approved', summary: 's', reason: 'r' },
      artifacts: [],
    });
  }
}

// The executor's own writes.
function row(id: string) {
  return { id, attemptNumber: 1 };
}

function stubPrisma(): PrismaClient {
  return {
    activityRecord: {
      create: (args: { data: { id: string } }) => Promise.resolve(row(args.data.id)),
      upsert: ({ where }: { where: { id: string } }) => Promise.resolve(row(where.id)),
      update: ({ where }: { where: { id: string } }) => Promise.resolve(row(where.id)),
      findUnique: () => Promise.resolve({ outputData: null }),
      findMany: () => Promise.resolve([]),
    },
  } as unknown as PrismaClient;
}

describe('the executor, for an agent with a subscription chain', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
    seen.context = undefined;
    const agent = harness.store.agents.get(TEST_IDS.nullAgentId);
    if (agent === undefined) throw new Error('the harness seeds the Null agent');
    harness.store.agents.set(agent.id, { ...agent, ...CHAINED });
    (getAgentFactory() as FakeAgentFactory).registerCreator(
      'headless:claude_code',
      (config: AgentConfig) => new Seeing(config),
    );
  });
  afterEach(() => {
    resetAllPorts();
  });

  async function execute(activityType: string) {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Chain', requirements: '# r\n' },
      'tester',
    );
    await executorOver(new FakeEventPublisher(harness.store), stubPrisma()).execute({
      correlationId: `corr_${fakeUuid()}`,
      activityType,
      changeRequestId: cr.id,
    });
    return seen.context;
  }

  it('a review of the same model’s work runs on its own agent, with nothing left out', async () => {
    const seen = await execute('design_review_l3');
    expect(seen).toBeDefined();
    expect(seen?.restoreWorkspace).toBeUndefined();
    expect(seen?.lookOnlyCopy).toBeUndefined();
  });

  it('a read-only step whose agent has a checked link gets a copy of the worktree', async () => {
    registerActivityContracts();
    const review = harness.store.activities.get('design_review_l1');
    if (review === undefined) throw new Error('the harness seeds design_review_l1');
    harness.store.activities.set('design_review_l1', {
      ...review,
      structuredContract: 'design_review@1',
    });
    const agent = harness.store.agents.get(TEST_IDS.nullAgentId);
    if (agent === undefined) throw new Error('the harness seeds the Null agent');
    harness.store.agents.set(agent.id, {
      ...agent,
      subscriptionFallbacks: [{ profile: 'headless-codex-gpt-6-1-sol', effort: 'high' }],
    });

    const seen = await execute('design_review_l1');
    const access = seen?.lookOnlyCopy;
    if (access === undefined) throw new Error('a look-only step with a checked link gets a copy');
    const copy = await access.open();
    expect(copy.path).toMatch(/\.look-only\/[0-9a-f-]{36}$/);
    expect(await access.changes(copy)).toEqual({ paths: [], indexMoved: false, headMoved: false });
    await access.remove(copy);
    expect(seen?.restoreWorkspace).toBeUndefined();
  });

  it('a writing step on a chained agent gets the restore', async () => {
    // The harness's catalog seeds every activity prose; the developer's
    // contract is what says it writes the worktree.
    registerActivityContracts();
    const developer = harness.store.activities.get('developer');
    if (developer === undefined) throw new Error('the harness seeds the developer activity');
    harness.store.activities.set('developer', { ...developer, structuredContract: 'developer@1' });
    const agent = harness.store.agents.get(TEST_IDS.nullAgentId);
    if (agent === undefined) throw new Error('the harness seeds the Null agent');
    harness.store.agents.set(agent.id, {
      ...agent,
      subscriptionFallbacks: [{ profile: 'headless-codex-gpt-6-1-sol', effort: 'high' }],
    });
    const seen = await execute('developer');
    expect(typeof seen?.restoreWorkspace).toBe('function');
    // A writing step runs in the worktree, on every link.
    expect(seen?.lookOnlyCopy).toBeUndefined();
  });
});
