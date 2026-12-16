// BASELINE — _plans/failure-logging-and-diagnosis.md step 0.3: how `BaseAgent.execute` ends its
// session TODAY (`base-agent.ts` :53-96), on unchanged code. Phase 4.5 reorders the failure path
// (log first, then `tracker.endSession` in its own try) and Phase 4.3 adds fields to the log
// lines; when those land, the cases marked TODAY are the ones expected to change, and the change
// says why. Everything else here must stay as it is.
//
// Phase 4 landed: the cases marked CHANGED say which step changed them (4.2 the end line's status,
// 4.3 the failure line's fields, 4.5 the ordering and the endSession failures).
//
// Pinned: what `tracker.endSession` receives on success and on failure, what `execute` returns or
// throws, the `agent.session.end` / `agent.session.end.failed` log lines, and what happens when
// `endSession` itself throws.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentContext, AgentResult } from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { HeadlessRunError } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  type ISessionTracker,
  registerSessionTracker,
  resetSessionTracker,
} from '../../../src/agent-execution/core/ports/SessionTracker.port.js';
import {
  BaseAgent,
  recordFailedAttempt,
  stampSessionLink,
} from '../../../src/agent-execution/infrastructure/agents/base-agent.js';
import { noRun } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import type {
  EndSessionParams,
  StartSessionParams,
} from '../../../src/change-requests/core/domain/inputs.js';
import { currentRunIds, type RunIds } from '../../../src/run-context.js';

// One fake logger for `getLogger()` and every `.child(...)` of it; the child's bindings are kept.
const { logs, childBindings, fakeLogger } = vi.hoisted(() => {
  const logs: { level: string; obj: Record<string, unknown>; msg: string }[] = [];
  const childBindings: Record<string, unknown>[] = [];
  const at =
    (level: string) =>
    (obj: Record<string, unknown>, msg: string): void => {
      logs.push({ level, obj, msg });
    };
  const fakeLogger = {
    child: (bindings: Record<string, unknown>): unknown => {
      childBindings.push(bindings);
      return fakeLogger;
    },
    info: at('info'),
    warn: at('warn'),
    error: at('error'),
    debug: at('debug'),
    trace: at('trace'),
    fatal: at('fatal'),
  };
  return { logs, childBindings, fakeLogger };
});
vi.mock('../../../src/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/logger.js')>();
  return { ...actual, getLogger: () => fakeLogger };
});

const config = agentConfigFromProfile('headless-dsh-qwen3-8', {
  id: 'agent-1',
  name: 'agent-1',
  type: 'model',
});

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

// A tracker that records every call, and whose endSession can be made to throw.
class RecordingTracker implements ISessionTracker {
  starts: StartSessionParams[] = [];
  ends: { id: string; params: EndSessionParams }[] = [];
  endError: Error | null = null;

  startSession(params: StartSessionParams): Promise<{ id: string }> {
    this.starts.push(params);
    return Promise.resolve({ id: 'session-1' });
  }

  endSession(id: string, params: EndSessionParams): Promise<void> {
    this.ends.push({ id, params });
    return this.endError === null ? Promise.resolve() : Promise.reject(this.endError);
  }

  stamps: { id: string; subscriptionId: string | null }[] = [];
  stampTakes = true;

  stampSubscription(id: string, subscriptionId: string | null): Promise<boolean> {
    this.stamps.push({ id, subscriptionId });
    return Promise.resolve(this.stampTakes);
  }
}

class Returns extends BaseAgent {
  seen: AgentContext | null = null;
  // The frame the run was in (run-logging 3.8).
  frame: RunIds = {};
  constructor(private readonly result: AgentResult) {
    super(config);
  }
  protected doExecute(ctx: AgentContext): Promise<AgentResult> {
    this.seen = ctx;
    this.frame = currentRunIds();
    return Promise.resolve(this.result);
  }
}

class Dies extends BaseAgent {
  constructor(private readonly error: unknown) {
    super(config);
  }
  protected doExecute(): Promise<AgentResult> {
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- pins a non-Error throw
    return Promise.reject(this.error);
  }
}

const SUCCESS_NO_SESSION: AgentResult = {
  status: 'success',
  outputData: { shape: 'system_result', summary: 'ok', ok: true },
  artifacts: [],
};

const SUCCESS_WITH_SESSION: AgentResult = {
  status: 'success',
  outputData: { shape: 'system_result', summary: 'ok', ok: true },
  artifacts: [],
  session: {
    tokenUsage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
    estimatedCost: 0.5,
    model: 'ollama/qwen3.8:27b',
    provider: 'ollama',
    modelEntryId: 'entry-answered',
    harness: 'dsh',
    providerSessionId: 'dsh-session-9',
  },
};

let tracker: RecordingTracker;
let now: number;

beforeEach(() => {
  logs.length = 0;
  childBindings.length = 0;
  tracker = new RecordingTracker();
  registerSessionTracker(tracker);
  // Date.now() advances 250 ms per read, so durationMs is a fixed number.
  now = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => {
    now += 250;
    return now;
  });
});

afterEach(() => {
  resetSessionTracker();
  vi.restoreAllMocks();
});

const messages = () => logs.map((l) => `${l.level}:${l.msg}`);

describe('baseline 0.3 — BaseAgent session start', () => {
  it('starts one session for the record and agent, logs agent.session.start, hands the id to doExecute', async () => {
    const agent = new Returns(SUCCESS_NO_SESSION);
    await agent.execute(context());

    // CHANGED by CR-17 (D4): the row opens with the profile's auth mode.
    expect(tracker.starts).toEqual([
      { activityRecordId: 'rec-1', agentId: 'agent-1', authMode: config.authMode },
    ]);
    expect(agent.seen?.agentSessionId).toBe('session-1');
    // The record, the CR and the step are the run's frame's (run-logging 3.8), not the child's.
    expect(childBindings).toContainEqual({
      agentId: 'agent-1',
      agentType: config.type,
      activityType: 'code_review_l2',
    });
    expect(agent.frame).toMatchObject({
      changeRequestId: 'cr-1',
      activityRecordId: 'rec-1',
      stepActivityType: 'code_review_l2',
    });
    expect(logs[0]).toEqual({
      level: 'info',
      obj: { sessionId: 'session-1' },
      msg: 'agent.session.start',
    });
  });
});

// ADDED by failure-logging 4.3: the Temporal attempt, when the executor puts it on the context,
// is bound beside the activity's type and record; without one the bindings are as above.
describe('4.3 — BaseAgent binds the attempt', () => {
  it('binds attempt on the agent logger when the context carries one', async () => {
    await new Returns(SUCCESS_NO_SESSION).execute({ ...context(), attempt: 3 });

    expect(childBindings).toContainEqual({
      agentId: 'agent-1',
      agentType: config.type,
      activityType: 'code_review_l2',
      attempt: 3,
    });
  });
});

describe('baseline 0.3 — BaseAgent session end on success', () => {
  it('a result with no session: endSession gets status, fixed duration, cost 0 and the config identity', async () => {
    const result = await new Returns(SUCCESS_NO_SESSION).execute(context());

    expect(tracker.ends).toHaveLength(1);
    expect(tracker.ends[0]?.id).toBe('session-1');
    expect(tracker.ends[0]?.params).toEqual({
      status: 'success',
      durationMs: 250,
      tokenUsage: null,
      estimatedCost: 0,
      model: config.model,
      provider: null,
      modelEntryId: config.modelEntryId,
      presetVersion: null,
      harness: config.harness,
      errorMessage: null,
      transcript: [],
    });

    // Returned: the result, with the session stamped (id + attempt 1).
    expect(result).toEqual({
      ...SUCCESS_NO_SESSION,
      session: { sessionId: 'session-1', attempt: 1 },
    });
  });

  it("a result with a session: endSession carries the run's own identity and spend", async () => {
    const result = await new Returns(SUCCESS_WITH_SESSION).execute(context());

    expect(tracker.ends[0]?.params).toMatchObject({
      status: 'success',
      durationMs: 250,
      tokenUsage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
      estimatedCost: 0.5,
      model: 'ollama/qwen3.8:27b',
      provider: 'ollama',
      modelEntryId: 'entry-answered',
      harness: 'dsh',
      providerSessionId: 'dsh-session-9',
      errorMessage: null,
    });
    expect(result.session).toMatchObject({
      sessionId: 'session-1',
      attempt: 1,
      model: 'ollama/qwen3.8:27b',
    });
  });

  it('a returned failed result is still a success-path end: no throw, status failed, errorMessage kept', async () => {
    const failed: AgentResult = {
      ...SUCCESS_NO_SESSION,
      status: 'failed',
      errorMessage: 'gave up',
    };
    const result = await new Returns(failed).execute(context());

    expect(result.status).toBe('failed');
    expect(tracker.ends[0]?.params).toMatchObject({ status: 'failed', errorMessage: 'gave up' });
    expect(messages()).toContain('info:agent.session.end');
    expect(messages()).not.toContain('error:agent.session.end.failed');
  });

  // CHANGED by failure-logging 4.2: `agent.session.end` carries the run's status (and, for a
  // returned failure, its reason) beside sessionId and durationMs.
  it('logs agent.session.end at info with sessionId, durationMs and status, after endSession', async () => {
    await new Returns(SUCCESS_NO_SESSION).execute(context());

    expect(logs.at(-1)).toEqual({
      level: 'info',
      obj: { sessionId: 'session-1', durationMs: 250, status: 'success' },
      msg: 'agent.session.end',
    });
    expect(messages()).toEqual(['info:agent.session.start', 'info:agent.session.end']);
  });

  // CHANGED by failure-logging 4.5: on success an endSession failure still rejects the step with
  // that error (kept deliberately — a delivered result never stands without its session row), but
  // it is now logged first, at error, under `err`. Still no `agent.session.end` line.
  it('endSession throwing on success rejects execute with that error, logged as record_failed', async () => {
    tracker.endError = new Error('db down');

    await expect(new Returns(SUCCESS_NO_SESSION).execute(context())).rejects.toBe(tracker.endError);

    expect(tracker.ends).toHaveLength(1);
    expect(messages()).toEqual([
      'info:agent.session.start',
      'error:agent.session.end.record_failed',
    ]);
    expect(logs.at(-1)?.obj).toMatchObject({ sessionId: 'session-1', err: tracker.endError });
  });
});

// ADDED by CR-17 (D4): the row keeps how its link reached the model from the moment it opens, and
// the cached share of its input from whatever usage the run reported.
describe('CR-17 — the auth mode and the cached count on the session row', () => {
  const subscribed = agentConfigFromProfile('headless-claude-opus-5-5', {
    id: 'agent-2',
    name: 'agent-2',
    type: 'model',
  });

  class SubscribedReturns extends BaseAgent {
    constructor(private readonly result: AgentResult) {
      super(subscribed);
    }
    protected doExecute(): Promise<AgentResult> {
      return Promise.resolve(this.result);
    }
  }

  class SubscribedDies extends BaseAgent {
    constructor(private readonly error: Error) {
      super(subscribed);
    }
    protected doExecute(): Promise<AgentResult> {
      return Promise.reject(this.error);
    }
  }

  it("a step's row carries its profile's auth mode from start", async () => {
    expect(subscribed.authMode).toBe('subscription');
    await new SubscribedReturns(SUCCESS_NO_SESSION).execute(context());
    expect(tracker.starts).toEqual([
      { activityRecordId: 'rec-1', agentId: 'agent-2', authMode: 'subscription' },
    ]);
  });

  it("the run's cached tokens reach the row's end", async () => {
    await new SubscribedReturns({
      ...SUCCESS_WITH_SESSION,
      session: {
        ...SUCCESS_WITH_SESSION.session,
        tokenUsage: { inputTokens: 100, outputTokens: 20, totalTokens: 120, cachedInputTokens: 70 },
      },
    }).execute(context());
    expect(tracker.ends[0]?.params.tokenUsage).toEqual({
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
      cachedInputTokens: 70,
    });
  });

  it('a thrown run keeps the auth mode it started with and files cached from its partial', async () => {
    const partial = {
      ...noRun(),
      usage: { inputTokens: 400, outputTokens: 9, totalTokens: 409, cachedInputTokens: 300 },
      totalCostUsd: 0.6,
    };
    const error = new HeadlessRunError(new Error('the drive died'), partial);
    await expect(new SubscribedDies(error).execute(context())).rejects.toBe(error);
    expect(tracker.starts[0]?.authMode).toBe('subscription');
    expect(tracker.ends[0]?.params).toMatchObject({
      status: 'failed',
      tokenUsage: { inputTokens: 400, cachedInputTokens: 300 },
      estimatedCost: 0.6,
    });
  });

  it("a failed-over attempt's row carries the invocation's auth mode and its partial's cache", async () => {
    await recordFailedAttempt(subscribed, context(), {
      link: 1,
      harness: 'codex',
      model: 'gpt-6-luna',
      error: new Error('usage limit'),
      errorClass: 'exhausted',
      partial: null,
      durationMs: 40,
    });
    expect(tracker.starts).toEqual([
      {
        activityRecordId: 'rec-1',
        agentId: 'agent-2',
        authMode: 'subscription',
        // moved by tokens-and-cost-everywhere 6.1: the attempt's own link names its subscription.
        subscriptionId: 'codex',
      },
    ]);
    expect(tracker.ends[0]?.params).toMatchObject({
      status: 'failed',
      harness: 'codex',
      tokenUsage: null,
      estimatedCost: null,
    });
  });

  // tokens-and-cost-everywhere 6.1: the gate's chosen link stamps the agent's own open row.
  it('stampSessionLink names the link’s subscription on the row, or clears it for a key route', async () => {
    await stampSessionLink('session-1', {
      index: 0,
      harness: 'claude_code',
      model: 'claude-opus-5-5',
      authMode: 'subscription',
    });
    await stampSessionLink('session-1', {
      index: 1,
      harness: 'codex',
      model: 'gpt-6.1-sol',
      authMode: 'api_key',
    });
    expect(tracker.stamps).toEqual([
      { id: 'session-1', subscriptionId: 'claude_code' },
      { id: 'session-1', subscriptionId: null },
    ]);
  });

  it('a stamp the row no longer takes is logged, never thrown', async () => {
    tracker.stampTakes = false;
    await stampSessionLink('session-1', {
      index: 0,
      harness: 'codex',
      model: 'gpt-6.1-sol',
      authMode: 'subscription',
    });
    expect(logs.some((l) => l.msg === 'agent.session.link_stamp_missed')).toBe(true);
  });
});

describe('baseline 0.3 — BaseAgent session end on failure', () => {
  it('endSession gets status failed, duration, the error message, no spend, the config identity', async () => {
    const error = new Error('worktree missing');

    await expect(new Dies(error).execute(context())).rejects.toBe(error);

    expect(tracker.ends).toEqual([
      {
        id: 'session-1',
        params: {
          status: 'failed',
          durationMs: 250,
          model: config.model,
          provider: null,
          modelEntryId: config.modelEntryId,
          harness: config.harness,
          errorMessage: 'worktree missing',
          tokenUsage: null,
          estimatedCost: null,
        },
      },
    ]);
  });

  it('a non-Error thrown value: errorMessage is its String(), and the same value is rethrown', async () => {
    await expect(new Dies('plain string').execute(context())).rejects.toBe('plain string');

    expect(tracker.ends[0]?.params.errorMessage).toBe('plain string');
  });

  // CHANGED by failure-logging 4.5 (order) and 4.3 (fields): the failure is logged BEFORE
  // endSession, with the error itself under `err` and its description, instead of after it with
  // only the message under `error`.
  it('logs agent.session.end.failed at error BEFORE endSession, with sessionId, durationMs, err', async () => {
    let loggedAtEnd: string[] = [];
    const end = tracker.endSession.bind(tracker);
    tracker.endSession = (id, params) => {
      loggedAtEnd = messages();
      return end(id, params);
    };
    const error = new Error('boom');

    await expect(new Dies(error).execute(context())).rejects.toThrow('boom');

    // When endSession ran, the failure was already on the record.
    expect(loggedAtEnd).toEqual(['info:agent.session.start', 'error:agent.session.end.failed']);
    expect(logs.at(-1)).toEqual({
      level: 'error',
      obj: {
        sessionId: 'session-1',
        durationMs: 250,
        err: error,
        failure: { message: 'boom', type: 'Error', chain: [{ type: 'Error', message: 'boom' }] },
      },
      msg: 'agent.session.end.failed',
    });
    expect(messages()).toEqual(['info:agent.session.start', 'error:agent.session.end.failed']);
    expect(messages()).not.toContain('info:agent.session.end');
  });

  // CHANGED by failure-logging 4.5: endSession runs in its own try, so its failure is logged and
  // the ORIGINAL error is what execute rejects with; the failure line is written first.
  it('endSession throwing on failure: the original error is thrown, both failures logged', async () => {
    tracker.endError = new Error('db down');
    const original = new Error('the real failure');

    await expect(new Dies(original).execute(context())).rejects.toBe(original);

    expect(tracker.ends).toHaveLength(1);
    expect(tracker.ends[0]?.params.errorMessage).toBe('the real failure');
    expect(messages()).toEqual([
      'info:agent.session.start',
      'error:agent.session.end.failed',
      'error:agent.session.end.record_failed',
    ]);
    expect(logs[1]?.obj).toMatchObject({ err: original });
    expect(logs[2]?.obj).toMatchObject({ err: tracker.endError });
  });
});
