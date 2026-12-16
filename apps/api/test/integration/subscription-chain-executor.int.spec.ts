// The executor's side of a subscription chain (_plans/subscription-fallback/design.md, D6, D9): an
// L3 validator with a chain is checked against the producer that RAN — its latest successful
// recorded execution's agent, judged by that agent's own family (four-subscription-pairs.md) —
// and, when its own main is that family, runs with it excluded; a writing step on an agent with a chain
// gets the worktree's restore, a read-only one never does; and a read-only step whose agent has a
// link that cannot hold one (`checked`, Codex) gets a copy of the worktree to run it in
// (codex-look-only-steps.md) — a writing step, or an agent with no such link, never does.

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
import { freezeIndependence } from '../_helpers/independence-policy.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const PRODUCER_ID = '00000000-0000-4000-8000-0000000000c1';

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

// The executor's own writes, and the producer's recorded execution.
function row(id: string) {
  return { id, attemptNumber: 1 };
}

function stubPrisma(producerExecution: Record<string, unknown> | null): PrismaClient {
  return {
    activityRecord: {
      create: (args: { data: { id: string } }) => Promise.resolve(row(args.data.id)),
      upsert: ({ where }: { where: { id: string } }) => Promise.resolve(row(where.id)),
      update: ({ where }: { where: { id: string } }) => Promise.resolve(row(where.id)),
      findUnique: () => Promise.resolve({ outputData: null }),
      // The producer's records the panel-seat check reads (mvp-rework 09): no panel ran here;
      // its latest record (the store's `find` with `limit: 1`), with the execution it ran.
      findMany: (args: { take?: number }) =>
        Promise.resolve(
          args.take !== 1 || producerExecution === null
            ? []
            : [{ inputData: { execution: producerExecution } }],
        ),
    },
  } as unknown as PrismaClient;
}

describe('the executor, for an agent with a subscription chain', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
    seen.context = undefined;
    const now = new Date('2026-10-03T00:00:00.000Z');
    harness.store.agents.set(PRODUCER_ID, {
      id: PRODUCER_ID,
      name: 'claude-headless-sonnet-5-5-high',
      description: null,
      type: 'model',
      family: 'anthropic',
      harness: 'claude_code',
      model: 'claude-sonnet-5-5',
      mode: 'headless',
      effort: 'high',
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

  // `independence`: what the run is held to, frozen as the change request's policy at every
  // level, and the producer the gate names (review-independence-setting).
  async function execute(
    activityType: string,
    producerExecution: Record<string, unknown> | null,
    independence?: { requirement: 'family'; producerActivityType: string },
  ) {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Chain', requirements: '# r\n' },
      'tester',
    );
    if (independence !== undefined) {
      const { requirement } = independence;
      await freezeIndependence(cr.id, { 1: requirement, 2: requirement, 3: requirement });
    }
    await executorOver(
      new FakeEventPublisher(harness.store),
      stubPrisma(producerExecution),
    ).execute({
      correlationId: `corr_${fakeUuid()}`,
      activityType,
      changeRequestId: cr.id,
      ...(independence !== undefined && {
        independence: { producerActivityType: independence.producerActivityType },
      }),
    });
    return seen.context;
  }

  it('checks an L3 validator against the producer that ran, and excludes its family', async () => {
    const seen = await execute(
      'design_review_l3',
      {
        agentId: PRODUCER_ID,
        mode: 'headless',
        harness: 'claude_code',
        model: 'claude-sonnet-5-5',
        effort: 'high',
        family: 'anthropic',
        link: 0,
      },
      { requirement: 'family', producerActivityType: 'solution_architect' },
    );
    expect(seen?.excludeFamilies).toEqual(['anthropic']);
    // A read-only review never gets the worktree's restore.
    expect(seen?.restoreWorkspace).toBeUndefined();
    // Its chain (Claude → Grok) holds a read-only run everywhere: no copy.
    expect(seen?.lookOnlyCopy).toBeUndefined();
  });

  // four-subscription-pairs.md — the producer is judged by its assigned agent: a GPT producer that
  // fell back to Claude does not make a Claude reviewer the same family.
  it('judges a producer that ran on a fallback by its own agent, and excludes nothing', async () => {
    const gptProducer = harness.store.agents.get(PRODUCER_ID);
    if (gptProducer === undefined) throw new Error('the producer is seeded above');
    harness.store.agents.set(PRODUCER_ID, {
      ...gptProducer,
      family: 'openai',
      harness: 'codex',
      model: 'gpt-6.1-sol',
      subscriptionFallbacks: [{ profile: 'headless-claude-opus-5-5', effort: 'xhigh' }],
    });
    const seen = await execute(
      'design_review_l3',
      {
        agentId: PRODUCER_ID,
        mode: 'headless',
        harness: 'claude_code',
        model: 'claude-opus-5-5',
        effort: 'xhigh',
        family: 'anthropic',
        link: 1,
      },
      { requirement: 'family', producerActivityType: 'solution_architect' },
    );
    expect(seen?.excludeFamilies).toBeUndefined();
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

    const seen = await execute('design_review_l1', null);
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
    const seen = await execute('developer', null);
    expect(typeof seen?.restoreWorkspace).toBe('function');
    expect(seen?.excludeFamilies).toBeUndefined();
    // A writing step runs in the worktree, on every link.
    expect(seen?.lookOnlyCopy).toBeUndefined();
  });
});
