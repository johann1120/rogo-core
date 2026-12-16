// llm-provider-design D15 (implementation plan 1b.3) — a run records the
// provider it went through and the model entry it ran: on its `agent_sessions`
// row and on every `model_requests` row. History keeps its strings (`model`,
// each request's `provider`); the ids tie it to the rows.
//
// The real ActivityExecutor over a stub Prisma and the in-memory port fakes,
// as redo-executor.spec.ts runs it, with a BaseAgent standing in for the
// harness: the session row is BaseAgent's, a finished run's requests are the
// executor's, and a run that died has its requests filed by BaseAgent.

import type { PrismaClient } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  AgentConfig,
  AgentResult,
  AgentSessionInfo,
  ModelRequest,
} from '../../../src/agent-execution/core/domain/agent.js';
import { getAgentFactory } from '../../../src/agent-execution/core/ports/AgentFactory.port.js';
import {
  HeadlessRunError,
  type RunResult,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { BaseAgent } from '../../../src/agent-execution/infrastructure/agents/base-agent.js';
import type { Agent } from '../../../src/shared/core/domain/types.js';
import type { FakeAgentFactory } from '../../../src/shared/core/ports/__fakes__/FakeAgentFactory.js';
import { FakeEventPublisher } from '../../../src/shared/core/ports/__fakes__/FakeEventPublisher.js';
import { fakeUuid } from '../../../src/shared/core/ports/__fakes__/store.js';
import { createCrWithBranch } from '../../_helpers/change-requests.js';
import { executorOver } from '../../_helpers/executor-over.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

const ENTRY = '00000000-0000-4000-8000-0000000000e1';

// The fields that make the assigned agent a headless dsh agent on a Splash
// entry, or a headless Claude agent, which names no entry.
const DSH: Partial<Agent> = {
  type: 'model',
  harness: 'dsh',
  mode: 'headless',
  model: 'splash/qwen3.8-27b',
  modelEntryId: ENTRY,
  authMode: 'none',
};
const CLAUDE: Partial<Agent> = {
  type: 'model',
  harness: 'claude_code',
  mode: 'headless',
  model: 'claude-sonnet-5-5',
  modelEntryId: null,
  authMode: 'subscription',
};

function request(index: number): ModelRequest {
  return {
    index,
    prompt: 1,
    provider: 'splash',
    model: 'qwen3.8-27b',
    answeredModel: null,
    responseId: `chatcmpl-${String(index)}`,
    stopReason: 'toolUse',
    uncachedInputTokens: 1000,
    cachedInputTokens: 0,
    outputTokens: 100,
    toolCalls: [],
    retries: 0,
    startedAt: '2026-10-01T10:00:00.000Z',
    firstTokenAt: '2026-10-01T10:00:01.000Z',
    endedAt: '2026-10-01T10:00:02.000Z',
    error: null,
  };
}

const DSH_SESSION: AgentSessionInfo = {
  model: 'splash/qwen3.8-27b',
  provider: 'splash',
  estimatedCost: 0,
  tokenUsage: { inputTokens: 2000, outputTokens: 200, totalTokens: 2200 },
  turns: [],
  requests: [request(1), request(2)],
};

// Claude Code owns its model access: it reports no route and keeps no
// request record.
const CLAUDE_SESSION: AgentSessionInfo = {
  model: 'claude-sonnet-5-5',
  estimatedCost: 0.02,
  tokenUsage: { inputTokens: 2000, outputTokens: 200, totalTokens: 2200 },
  turns: [],
};

const DSH_PARTIAL: RunResult = {
  finalText: '',
  sessionId: 'dsh-session-1',
  model: 'splash/qwen3.8-27b',
  provider: 'splash',
  usage: { inputTokens: 1000, outputTokens: 100, totalTokens: 1100 },
  totalCostUsd: 0,
  numTurns: 1,
  durationMs: 2000,
  stopReason: 'error',
  transcript: [],
  turns: [],
  requests: [request(1)],
};

class Canned extends BaseAgent {
  constructor(
    config: AgentConfig,
    private readonly outcome: AgentSessionInfo | Error,
  ) {
    super(config);
  }
  protected doExecute(): Promise<AgentResult> {
    if (this.outcome instanceof Error) return Promise.reject(this.outcome);
    return Promise.resolve({
      status: 'success',
      outputData: { shape: 'auto_approved', summary: 's', reason: 'r' },
      artifacts: [],
      session: this.outcome,
    });
  }
}

function recordRow(id: string): { id: string; attemptNumber: number } {
  return { id, attemptNumber: 1 };
}

// What the executor writes to Prisma itself: the activity record, nothing else.
function stubPrisma(): PrismaClient {
  return {
    activityRecord: {
      create: (args: { data: { id: string } }) => Promise.resolve(recordRow(args.data.id)),
      upsert: ({ where }: { where: { id: string } }) => Promise.resolve(recordRow(where.id)),
      update: ({ where }: { where: { id: string } }) => Promise.resolve(recordRow(where.id)),
      findUnique: () => Promise.resolve({ outputData: null }),
    },
  } as unknown as PrismaClient;
}

describe('a run records its provider and model entry (D15)', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  // The step's assigned agent becomes `fields`, run by a BaseAgent that ends
  // with `outcome`. Returns the session row and the request rows it left.
  async function run(fields: Partial<Agent>, outcome: AgentSessionInfo | Error) {
    const agent = harness.store.agents.get(TEST_IDS.nullAgentId);
    if (agent === undefined) throw new Error('the harness seeds the Null agent');
    harness.store.agents.set(agent.id, { ...agent, ...fields });
    const factory = getAgentFactory() as FakeAgentFactory;
    factory.registerCreator(`headless:${String(fields.harness)}`, (config) => {
      return new Canned(config, outcome);
    });
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Add health probe', requirements: '# r\n' },
      'tester',
    );
    const executor = executorOver(new FakeEventPublisher(harness.store), stubPrisma());
    const execution = executor.execute({
      correlationId: `corr_${fakeUuid()}`,
      activityType: 'solution_architect',
      changeRequestId: cr.id,
    });
    if (outcome instanceof Error) await expect(execution).rejects.toBe(outcome);
    else expect((await execution).result.status).toBe('success');
    const sessions = [...harness.store.agentSessions.values()];
    expect(sessions).toHaveLength(1);
    return { session: sessions[0], requests: harness.agentTraces.requests };
  }

  it('a dsh run on an entry files the route and the entry on its session and every request', async () => {
    const { session, requests } = await run(DSH, DSH_SESSION);

    expect(session).toMatchObject({ provider: 'splash', modelEntryId: ENTRY });
    // The strings stay what the harness reported.
    expect(session?.model).toBe('splash/qwen3.8-27b');
    expect(requests.map((r) => [r.responseId, r.provider, r.model, r.modelEntryId])).toEqual([
      ['chatcmpl-1', 'splash', 'qwen3.8-27b', ENTRY],
      ['chatcmpl-2', 'splash', 'qwen3.8-27b', ENTRY],
    ]);
    expect(requests.every((r) => r.agentSessionId === session?.id)).toBe(true);
  });

  it('a Claude run files neither: it reports no route and its agent names no entry', async () => {
    const { session, requests } = await run(CLAUDE, CLAUDE_SESSION);

    expect(session).toMatchObject({
      model: 'claude-sonnet-5-5',
      provider: null,
      modelEntryId: null,
    });
    expect(requests).toEqual([]);
  });

  it('a dsh run that died files them too, on its session and the requests it had sent', async () => {
    const died = new HeadlessRunError(new Error('upstream error'), DSH_PARTIAL);

    const { session, requests } = await run(DSH, died);

    expect(session).toMatchObject({ status: 'failed', provider: 'splash', modelEntryId: ENTRY });
    expect(requests.map((r) => [r.responseId, r.modelEntryId])).toEqual([['chatcmpl-1', ENTRY]]);
  });

  it('a run that died before it reached its route names the entry, and no provider', async () => {
    const { session, requests } = await run(DSH, new Error('worktree missing'));

    expect(session).toMatchObject({ status: 'failed', provider: null, modelEntryId: ENTRY });
    expect(requests).toEqual([]);
  });
});
