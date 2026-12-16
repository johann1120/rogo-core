// pipeline-efficiency #5/#6 — a headless run that DIED is still measured.
//
// A failed run returned no result, so its session row said 0 tokens and no
// model request was recorded — for exactly the step that most needed looking
// at. The runner now throws `HeadlessRunError` carrying what the run had done,
// and `BaseAgent` files it: the session's tokens, and the requests through the
// same trace seam a finished run uses.

import { afterEach, describe, expect, it } from 'vitest';

import type {
  AgentContext,
  AgentResult,
  ModelRequest,
} from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import {
  registerAgentTraceRepository,
  resetAgentTraceRepository,
} from '../../../src/agent-execution/core/ports/AgentTraceRepository.port.js';
import {
  HeadlessRunError,
  type RunResult,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { withRunPartial } from '../../../src/agent-execution/core/ports/run-partial.js';
import {
  registerSessionTracker,
  resetSessionTracker,
} from '../../../src/agent-execution/core/ports/SessionTracker.port.js';
import { BaseAgent } from '../../../src/agent-execution/infrastructure/agents/base-agent.js';
import {
  LeaseLostInterruptedError,
  WorkerInterruptedError,
} from '../../../src/change-requests/core/domain/cancellation.js';
import { FakeAgentTraceRepository } from '../../../src/shared/core/ports/__fakes__/FakeAgentTraceRepository.js';
import { FakeSessionTracker } from '../../../src/shared/core/ports/__fakes__/FakeSessionTracker.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const config = agentConfigFromProfile('headless-dsh-qwen3-8', {
  id: 'a',
  name: 'a',
  type: 'model',
});

const UPSTREAM =
  'turn failed: Upstream error from Sail Research: invalid or incomplete DSML tool-call block';

const request: ModelRequest = {
  index: 1,
  prompt: 1,
  provider: 'ollama',
  model: 'qwen3.8:27b',
  answeredModel: null,
  responseId: 'chatcmpl-1',
  stopReason: 'toolUse',
  uncachedInputTokens: 18_000,
  cachedInputTokens: 0,
  outputTokens: 300,
  toolCalls: ['read'],
  retries: 0,
  startedAt: '2026-09-24T23:55:00.000Z',
  firstTokenAt: '2026-09-24T23:55:07.000Z',
  endedAt: '2026-09-24T23:55:09.000Z',
  error: null,
};

const partial: RunResult = {
  finalText: '',
  sessionId: 'dsh-session-1',
  model: 'ollama/qwen3.8:27b',
  usage: { inputTokens: 18_000, outputTokens: 300, totalTokens: 18_300 },
  totalCostUsd: 0,
  numTurns: 1,
  durationMs: 9000,
  stopReason: 'error',
  transcript: [],
  turns: [
    {
      index: 1,
      textBytes: 0,
      toolCalls: [{ toolUseId: 't1', name: 'Read', input: { file_path: '/wt/a.ts' } }],
      startedAt: '2026-09-24T23:55:00.000Z',
      endedAt: '2026-09-24T23:55:09.000Z',
    },
  ],
  requests: [request],
  upstreamRetries: 2,
};

class Dies extends BaseAgent {
  constructor(private readonly error: Error) {
    super(config);
  }
  protected doExecute(): Promise<AgentResult> {
    return Promise.reject(this.error);
  }
}

function context(): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'code_review_l2',
    activityRecordId: 'rec-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 2,
    changeRequestTitle: 'Record payments',
    changeRequestSlug: 'record-payments',
    changeRequestBranch: 'feature/cr-2-record-payments',
    repositoryId: 'repo-1',
    repositoryName: 'repo',
    worktreePath: '/wt',
    crDocsDir: '/wt/_rogo/change-requests/CR-2-record-payments',
    activityRole: 'reviewer',
    activityOutputShape: 'structured',
    structuredContract: 'code_review@1',
    stepKey: 'default-phase-2--code_review_l2/cycle-1',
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

function wire() {
  const store = createInMemoryStore();
  const traces = new FakeAgentTraceRepository();
  registerSessionTracker(new FakeSessionTracker(store));
  registerAgentTraceRepository(traces);
  return { store, traces };
}

afterEach(() => {
  resetSessionTracker();
  resetAgentTraceRepository();
});

describe('BaseAgent with a run that died', () => {
  it('files the tokens and the model requests the run had spent, and rethrows', async () => {
    const { store, traces } = wire();
    const error = new HeadlessRunError(new Error(UPSTREAM), partial);

    await expect(new Dies(error).execute(context())).rejects.toBe(error);

    const [row] = store.agentSessions.values();
    expect(row?.status).toBe('failed');
    expect(row?.tokensInput).toBe(18_000);
    expect(row?.tokensOutput).toBe(300);
    expect(row?.errorMessage).toBe(UPSTREAM);
    expect(traces.requests.map((r) => r.responseId)).toEqual(['chatcmpl-1']);
    expect(traces.requests[0]?.agentSessionId).toBe(row?.id);
    expect(traces.rows).toHaveLength(1);
  });

  it('finds the partial run under an error that wraps it', async () => {
    const { traces } = wire();
    const wrapped = new Error('engine: run failed', {
      cause: new HeadlessRunError(new Error(UPSTREAM), partial),
    });

    await expect(new Dies(wrapped).execute(context())).rejects.toBe(wrapped);

    expect(traces.requests).toHaveLength(1);
  });

  it('files nothing more for a failure that carries no run', async () => {
    const { store, traces } = wire();

    await expect(new Dies(new Error('worktree missing')).execute(context())).rejects.toThrow(
      'worktree missing',
    );

    const [row] = store.agentSessions.values();
    expect(row?.tokensOutput).toBe(0);
    expect(traces.requests).toHaveLength(0);
    expect(traces.rows).toHaveLength(0);
  });
});

// 01-session-resume, Decision 4, and its by-hand run (step 4): an interrupted or refused drive
// keeps its error's class, with the run attached rather than wrapped — and is filed the same way.
describe('BaseAgent with a drive that was stopped', () => {
  it('files what an interrupted drive spent, and rethrows the cancel unchanged', async () => {
    const { store, traces } = wire();
    const error = withRunPartial(new WorkerInterruptedError(), partial);

    await expect(new Dies(error).execute(context())).rejects.toBe(error);

    const [row] = store.agentSessions.values();
    expect(row?.status).toBe('failed');
    expect(row?.tokensInput).toBe(18_000);
    expect(row?.tokensOutput).toBe(300);
    expect(traces.requests.map((r) => r.responseId)).toEqual(['chatcmpl-1']);
  });

  it('finds it under the lease-lost interruption the session driver throws', async () => {
    const { store, traces } = wire();
    const error = new LeaseLostInterruptedError({
      cause: withRunPartial(new WorkerInterruptedError(), partial),
    });

    await expect(new Dies(error).execute(context())).rejects.toBe(error);

    const [row] = store.agentSessions.values();
    expect(row?.tokensOutput).toBe(300);
    expect(traces.requests).toHaveLength(1);
  });
});

// architecture-review Phase 11 — one attempt = one agent process. BaseAgent runs `doExecute`
// exactly once per execute: a transient failure is not retried behind the operator's back; it
// surfaces as the thrown error (the step parks, Resume re-runs it) and the ONE agent_sessions row
// records it.
describe('BaseAgent — one attempt per execute', () => {
  class Counting extends BaseAgent {
    attempts = 0;
    constructor(private readonly fails: boolean) {
      super(config);
    }
    protected doExecute(): Promise<AgentResult> {
      this.attempts += 1;
      if (this.fails) return Promise.reject(new Error('timeout'));
      return Promise.resolve({
        status: 'success',
        outputData: { shape: 'system_result', summary: 'ok', ok: true },
        artifacts: [],
        session: {
          tokenUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          estimatedCost: 0,
          model: null,
        },
      });
    }
  }

  it('runs doExecute once and stamps attempt 1 on the one session', async () => {
    const { store } = wire();
    const agent = new Counting(false);

    const result = await agent.execute(context());

    expect(result.status).toBe('success');
    expect(result.session?.attempt).toBe(1);
    expect(agent.attempts).toBe(1);
    expect(store.agentSessions.size).toBe(1);
  });

  it('a failure is not run again: one doExecute, one session', async () => {
    const { store } = wire();
    const agent = new Counting(true);

    await expect(agent.execute(context())).rejects.toThrow('timeout');

    expect(agent.attempts).toBe(1);
    expect(store.agentSessions.size).toBe(1);
  });
});
