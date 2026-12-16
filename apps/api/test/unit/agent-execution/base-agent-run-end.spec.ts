// How a run ended, on its session row (_plans/cr-diagnosis-finds-the-cause.md 2.1): `BaseAgent`
// files the harness run's stop reason and turn count with the session's end — from the result on
// the success path (`endedWith`), from the run partial on the failure path (`spentBy`), so a run
// that returned and then failed on a later write still says it ended `end_turn` after 61 turns.
// A result with no harness run names neither, and the row keeps NULL. The rest of what
// `endSession` receives is pinned by base-agent-session-end.baseline.spec.ts.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AgentContext, AgentResult } from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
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
import { FakeSessionTracker } from '../../../src/shared/core/ports/__fakes__/FakeSessionTracker.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';

const config = agentConfigFromProfile('headless-dsh-qwen3-8', {
  id: 'agent-1',
  name: 'agent-1',
  type: 'model',
});

function context(): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'developer',
    activityRecordId: 'rec-1',
    // No change request: the step's audit facts are not this spec's subject.
    changeRequestId: '',
    changeRequestNumber: 12,
    changeRequestTitle: 'Record payments',
    changeRequestSlug: 'record-payments',
    changeRequestBranch: 'feature/cr-12-record-payments',
    repositoryId: 'repo-1',
    repositoryName: 'repo',
    worktreePath: '/wt',
    crDocsDir: '/wt/_rogo/change-requests/CR-12-record-payments',
    activityRole: 'developer',
    activityOutputShape: 'structured',
    structuredContract: 'developer@1',
    stepKey: 'phase-1--developer',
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

// The run partial a failed drive carries: no turns or requests to record, so the trace seam
// has nothing to write.
function partial(over: Partial<RunResult> = {}): RunResult {
  return {
    finalText: '',
    sessionId: 'dsh-session-12',
    model: 'qwen3.8:27b',
    usage: { inputTokens: 900, outputTokens: 80, totalTokens: 980 },
    totalCostUsd: 3.7,
    numTurns: 61,
    durationMs: 1000,
    stopReason: 'end_turn',
    transcript: [],
    turns: [],
    ...over,
  };
}

class Returns extends BaseAgent {
  constructor(private readonly result: AgentResult) {
    super(config);
  }
  protected doExecute(): Promise<AgentResult> {
    return Promise.resolve(this.result);
  }
}

class Dies extends BaseAgent {
  constructor(private readonly error: Error) {
    super(config);
  }
  protected doExecute(): Promise<AgentResult> {
    return Promise.reject(this.error);
  }
}

let store: InMemoryStore;

beforeEach(() => {
  store = createInMemoryStore();
  registerSessionTracker(new FakeSessionTracker(store));
});

afterEach(() => {
  resetSessionTracker();
});

function onlyRow() {
  const rows = [...store.agentSessions.values()];
  expect(rows).toHaveLength(1);
  return rows[0];
}

describe('the session row says how the run ended — success path', () => {
  it("files the result's stop reason and turn count", async () => {
    await new Returns({
      status: 'success',
      outputData: { shape: 'system_result', summary: 'ok', ok: true },
      artifacts: [],
      session: {
        tokenUsage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
        estimatedCost: 0,
        model: 'qwen3.8:27b',
        stopReason: 'end_turn',
        numTurns: 61,
      },
    }).execute(context());

    expect(onlyRow()).toMatchObject({ status: 'success', stopReason: 'end_turn', numTurns: 61 });
  });

  it('files a returned failure as it stopped (a ceiling)', async () => {
    await new Returns({
      status: 'failed',
      outputData: {
        shape: 'raw',
        summary: 'The run hit maxTurns before finishing',
        rawOutput: '',
        reason: 'max_turns',
      },
      artifacts: [],
      errorMessage: 'The run hit maxTurns before finishing',
      session: { model: 'qwen3.8:27b', stopReason: 'max_turns', numTurns: 200 },
    }).execute(context());

    expect(onlyRow()).toMatchObject({ status: 'failed', stopReason: 'max_turns', numTurns: 200 });
  });

  it('a result with no harness run leaves both NULL', async () => {
    await new Returns({
      status: 'success',
      outputData: { shape: 'system_result', summary: 'ok', ok: true },
      artifacts: [],
    }).execute(context());

    const row = onlyRow();
    expect(row?.stopReason ?? null).toBeNull();
    expect(row?.numTurns ?? null).toBeNull();
  });
});

describe('the session row says how the run ended — failure path', () => {
  it('a run that returned and then failed on a later write: the partial attached to the error', async () => {
    // What the driver throws when the session's save failed after the run (1.3, `withRunPartial`).
    const error = withRunPartial(new Error('the session could not be saved'), partial());

    await expect(new Dies(error).execute(context())).rejects.toBe(error);

    expect(onlyRow()).toMatchObject({
      status: 'failed',
      stopReason: 'end_turn',
      numTurns: 61,
      errorMessage: 'the session could not be saved',
    });
  });

  it('a run that died with its partial on a HeadlessRunError, wrapped by the engine', async () => {
    const died = new HeadlessRunError(
      'provider went away',
      partial({ stopReason: 'error', numTurns: 7 }),
    );
    const error = new Error('the step failed', { cause: died });

    await expect(new Dies(error).execute(context())).rejects.toBe(error);

    expect(onlyRow()).toMatchObject({ status: 'failed', stopReason: 'error', numTurns: 7 });
  });

  it('a failure with no partial leaves both NULL', async () => {
    const error = new Error('worktree missing');

    await expect(new Dies(error).execute(context())).rejects.toBe(error);

    const row = onlyRow();
    expect(row?.stopReason ?? null).toBeNull();
    expect(row?.numTurns ?? null).toBeNull();
  });
});
