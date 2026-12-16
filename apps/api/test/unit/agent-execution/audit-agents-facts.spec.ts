// The agent seams' audit facts (_plans/cr-retro/detailed-design.md §4): `harness.error` from
// the run that failed a step and from a subscription link that failed over (1.5), the move
// itself as `run.failed_over` (1.5b), and `agent.trace` from the capture seam (1.7). Each is
// emitted once, parses against the package's own schema, says nothing for a run without a
// change request or for a cancel, and never changes the work when the emitter throws.

import {
  type AuditEventInput,
  agentTracePayloadSchema,
  harnessErrorPayloadSchema,
  runFailedOverPayloadSchema,
} from '@rogo/audit-events';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  AgentConfig,
  AgentContext,
  AgentResult,
  CapturedTurn,
} from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import {
  registerAgentTraceRepository,
  resetAgentTraceRepository,
} from '../../../src/agent-execution/core/ports/AgentTraceRepository.port.js';
import {
  HeadlessRunError,
  type IHeadlessAgentRunner,
  type RunResult,
  type SubscriptionAttempt,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  registerSessionTracker,
  resetSessionTracker,
} from '../../../src/agent-execution/core/ports/SessionTracker.port.js';
import {
  BaseAgent,
  recordFailedAttempt,
} from '../../../src/agent-execution/infrastructure/agents/base-agent.js';
import {
  type RecordAgentTraceInput,
  recordAgentTrace,
} from '../../../src/agent-execution/infrastructure/agents/trace/recordAgentTrace.js';
import { ActivityCancelledError } from '../../../src/change-requests/core/domain/cancellation.js';
import { featureOwner } from '../../../src/change-requests/core/domain/run-owner.js';
import { DEVELOPER_TOOLS } from '../../../src/change-requests/core/structured-contract/write-tools.js';
import {
  registerSubscriptionLogin,
  resetSubscriptionLogins,
} from '../../../src/models/core/ports/SubscriptionLogin.port.js';
import { resetSubscriptionMetrics } from '../../../src/models/core/ports/SubscriptionMetrics.port.js';
import { SubscriptionGate } from '../../../src/models/infrastructure/agents/subscriptions/SubscriptionGate.js';
import {
  type IAuditEmitter,
  registerAuditEmitter,
  resetAuditEmitter,
} from '../../../src/platform/core/ports/AuditEmitter.port.js';
import { FakeAgentTraceRepository } from '../../../src/shared/core/ports/__fakes__/FakeAgentTraceRepository.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeSessionTracker } from '../../../src/shared/core/ports/__fakes__/FakeSessionTracker.js';
import { FakeSubscriptionStore } from '../../../src/shared/core/ports/__fakes__/FakeSubscriptionStore.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const config = agentConfigFromProfile('headless-dsh-qwen3-8', {
  id: 'a',
  name: 'a',
  type: 'model',
});

const SYSTEM: AgentConfig = {
  ...config,
  id: 'sys',
  name: 'system',
  type: 'system',
  mode: null,
  harness: 'none',
  model: null,
};

function turn(index: number, calls: [name: string, isError?: boolean][]): CapturedTurn {
  return {
    index,
    textBytes: 0,
    toolCalls: calls.map(([name, isError], i) => ({
      toolUseId: `t${String(index)}-${String(i)}`,
      name,
      input: { file_path: '/wt/src/a.ts' },
      resultSummary: 'secret result text',
      ...(isError !== undefined && { isError }),
    })),
    startedAt: `2026-10-03T05:00:0${String(index)}.000Z`,
    endedAt: `2026-10-03T05:00:0${String(index)}.500Z`,
  };
}

function partial(over: Partial<RunResult> = {}): RunResult {
  return {
    finalText: '',
    sessionId: 'dsh-session-1',
    model: 'ollama/qwen3.8:27b',
    provider: 'ollama',
    usage: { inputTokens: 18_000, outputTokens: 300, totalTokens: 18_300, cachedInputTokens: 900 },
    totalCostUsd: 0.25,
    numTurns: 1,
    durationMs: 9000,
    stopReason: 'error',
    transcript: [],
    turns: [turn(1, [['Read'], ['Bash', true]])],
    ...over,
  };
}

class Dies extends BaseAgent {
  constructor(
    private readonly error: Error,
    agentConfig: AgentConfig = config,
  ) {
    super(agentConfig);
  }
  protected doExecute(): Promise<AgentResult> {
    return Promise.reject(this.error);
  }
}

function context(over: Partial<AgentContext> = {}): AgentContext {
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
    phase: {
      phaseId: 'phase-2',
      phaseNumber: 2,
      totalPhases: 3,
      description: 'the phase',
      files: [],
      steps: [],
    },
    areas: null,
    agentConfig: config,
    ...over,
  };
}

const SUBJECT = {
  changeRequestId: 'cr-1',
  activityRecordId: 'rec-1',
  activityType: 'code_review_l2',
  phaseId: 'phase-2',
};

class ThrowingAuditEmitter implements IAuditEmitter {
  calls = 0;
  emit(_event: AuditEventInput): void {
    this.calls += 1;
    throw new Error('the record is down');
  }
}

let audit: FakeAuditEmitter;
let store: ReturnType<typeof createInMemoryStore>;
let traces: FakeAgentTraceRepository;

beforeEach(() => {
  audit = new FakeAuditEmitter();
  registerAuditEmitter(audit);
  store = createInMemoryStore();
  traces = new FakeAgentTraceRepository();
  registerSessionTracker(new FakeSessionTracker(store));
  registerAgentTraceRepository(traces);
});

afterEach(() => {
  resetAuditEmitter();
  resetSessionTracker();
  resetAgentTraceRepository();
  resetSubscriptionLogins();
  resetSubscriptionMetrics();
});

// A run that stopped on a ceiling RETURNS `failed` (model-agent, P7-D8): the fact comes from
// the result.
class StopsAt extends BaseAgent {
  constructor(private readonly reason: string) {
    super(config);
  }
  protected doExecute(): Promise<AgentResult> {
    return Promise.resolve({
      status: 'failed',
      outputData: { shape: 'raw', summary: 'capped', rawOutput: '', reason: this.reason },
      artifacts: [],
      errorMessage: 'The run hit maxTurns before finishing',
    } as AgentResult);
  }
}

describe('harness.error — a run that stopped on a ceiling (1.5)', () => {
  it.each([
    'max_turns',
    'budget',
    'rejected_submits',
    'no_progress',
    'no_submit',
  ])('%s: one fact, the ceiling as stopReason, class unknown', async (reason) => {
    const result = await new StopsAt(reason).execute(context());
    expect(result.status).toBe('failed');
    const facts = audit.ofType('harness.error');
    expect(facts).toHaveLength(1);
    expect(facts[0]?.payload).toMatchObject({
      errorClass: 'unknown',
      stopReason: reason,
      failedOver: false,
      message: 'The run hit maxTurns before finishing',
    });
    expect(harnessErrorPayloadSchema.safeParse(facts[0]?.payload).success).toBe(true);
  });

  it('an invalid submission is not a harness error', async () => {
    await new StopsAt('invalid').execute(context());
    expect(audit.ofType('harness.error')).toEqual([]);
  });
});

describe('harness.error — the run that failed the step (1.5)', () => {
  it('is emitted once with the class the runner gave, what the run spent, and the step as subject', async () => {
    const error = new HeadlessRunError(new Error('upstream 429: slow down'), partial(), {
      errorClass: 'rate_limited',
    });

    await expect(new Dies(error).execute(context())).rejects.toBe(error);

    const facts = audit.ofType('harness.error');
    expect(facts).toHaveLength(1);
    expect(facts[0]?.subject).toEqual(SUBJECT);
    expect(facts[0]?.correlationId).toBe('corr-1');
    expect(facts[0]?.payload).toEqual({
      harness: 'dsh',
      provider: 'ollama',
      model: 'ollama/qwen3.8:27b',
      errorClass: 'rate_limited',
      failedOver: false,
      message: 'upstream 429: slow down',
      tokensInput: 18_000,
      tokensOutput: 300,
      costUsd: 0.25,
    });
    expect(harnessErrorPayloadSchema.safeParse(facts[0]?.payload).success).toBe(true);
  });

  it('finds the class under an error that wraps the run, and names a ceiling the run stopped on', async () => {
    const wrapped = new Error('engine: run failed', {
      cause: new HeadlessRunError(new Error('stopped'), partial({ stopReason: 'budget' }), {
        errorClass: 'server_error',
      }),
    });

    await expect(new Dies(wrapped).execute(context())).rejects.toBe(wrapped);

    expect(audit.ofType('harness.error')[0]?.payload).toMatchObject({
      errorClass: 'server_error',
      stopReason: 'budget',
      message: 'engine: run failed',
    });
  });

  it('says unknown, the agent model and no spend for a failure that carries no run', async () => {
    await expect(new Dies(new Error('worktree missing')).execute(context())).rejects.toThrow(
      'worktree missing',
    );

    const [fact] = audit.ofType('harness.error');
    expect(fact?.payload).toEqual({
      harness: 'dsh',
      model: config.model,
      errorClass: 'unknown',
      failedOver: false,
      message: 'worktree missing',
    });
  });

  it('scrubs and caps the message', async () => {
    const message = `bad key sk-${'a'.repeat(30)} ${'x'.repeat(900)}`;

    await expect(new Dies(new Error(message)).execute(context())).rejects.toThrow();

    const text = audit.ofType('harness.error')[0]?.payload.message ?? '';
    expect(text).toContain('[REDACTED]');
    expect(text).not.toContain('sk-aaaa');
    expect(text.length).toBeLessThanOrEqual(500);
  });

  it('emits nothing for a cancel — the error, the error under a wrap, or the signal', async () => {
    const aborted = new AbortController();
    aborted.abort();

    await expect(new Dies(new ActivityCancelledError()).execute(context())).rejects.toThrow();
    await expect(
      new Dies(new Error('run failed', { cause: new ActivityCancelledError() })).execute(context()),
    ).rejects.toThrow();
    await expect(
      new Dies(new Error('killed')).execute(context({ signal: aborted.signal })),
    ).rejects.toThrow();

    expect(audit.ofType('harness.error')).toEqual([]);
  });

  it('emits nothing for a run without a change request, or for an agent that runs no harness', async () => {
    await expect(
      new Dies(new Error('boom')).execute(context({ changeRequestId: '' })),
    ).rejects.toThrow();
    await expect(
      new Dies(new Error('push refused'), SYSTEM).execute(
        context({ activityType: 'phase_committer', agentConfig: SYSTEM }),
      ),
    ).rejects.toThrow();

    expect(audit.ofType('harness.error')).toEqual([]);
  });

  it('never changes the failure or its filing when the emitter throws', async () => {
    const throwing = new ThrowingAuditEmitter();
    registerAuditEmitter(throwing);
    const error = new HeadlessRunError(new Error('upstream'), partial(), {
      errorClass: 'unreachable',
    });

    await expect(new Dies(error).execute(context())).rejects.toBe(error);

    expect(throwing.calls).toBeGreaterThan(0);
    const [row] = store.agentSessions.values();
    expect(row?.status).toBe('failed');
    expect(row?.tokensInput).toBe(18_000);
    expect(traces.rows).toHaveLength(1);
  });
});

// A Claude Code run names no route.
const claudeRun = partial({ model: 'claude-sonnet-5-5' });
delete claudeRun.provider;

const ATTEMPT: SubscriptionAttempt = {
  link: 0,
  harness: 'claude_code',
  model: 'claude-sonnet-5-5',
  error: new Error("You've hit your limit"),
  errorClass: 'exhausted',
  partial: claudeRun,
  durationMs: 1234.4,
  skipped: [
    { harness: 'grok', model: 'grok-4.6', reason: 'needs_login', detail: 'needs_login: no login' },
  ],
};

const noop = (): undefined => undefined;
const ok = (model: string): RunResult => partial({ model, stopReason: 'end_turn', turns: [] });
const runner = (run: () => Promise<RunResult>): IHeadlessAgentRunner => ({ run });

describe('a link that failed over — harness.error (1.5) and run.failed_over (1.5b)', () => {
  it('emits each once, 1-based, with what the abandoned attempt spent and the links passed over', async () => {
    await recordFailedAttempt(config, context(), ATTEMPT);

    const errors = audit.ofType('harness.error');
    expect(errors).toHaveLength(1);
    expect(errors[0]?.subject).toEqual(SUBJECT);
    expect(errors[0]?.payload).toEqual({
      harness: 'claude_code',
      model: 'claude-sonnet-5-5',
      errorClass: 'exhausted',
      link: 1,
      failedOver: true,
      message: "You've hit your limit",
      tokensInput: 18_000,
      tokensOutput: 300,
      costUsd: 0.25,
    });
    expect(harnessErrorPayloadSchema.safeParse(errors[0]?.payload).success).toBe(true);

    const moves = audit.ofType('run.failed_over');
    expect(moves).toHaveLength(1);
    expect(moves[0]?.subject).toEqual(SUBJECT);
    expect(moves[0]?.payload).toEqual({
      fromLink: 1,
      fromHarness: 'claude_code',
      fromModel: 'claude-sonnet-5-5',
      errorClass: 'exhausted',
      durationMs: 1234,
      tokensInput: 18_000,
      tokensCachedInput: 900,
      tokensOutput: 300,
      costUsd: 0.25,
      skipped: [{ harness: 'grok', model: 'grok-4.6', reason: 'needs_login' }],
    });
    expect(runFailedOverPayloadSchema.safeParse(moves[0]?.payload).success).toBe(true);
  });

  it('says what it can for an attempt that died before it spent anything, with nothing passed over', async () => {
    await recordFailedAttempt(config, context({ phase: null }), {
      link: 1,
      harness: ATTEMPT.harness,
      model: ATTEMPT.model,
      error: ATTEMPT.error,
      errorClass: ATTEMPT.errorClass,
      partial: null,
      durationMs: ATTEMPT.durationMs,
    });

    expect(audit.ofType('harness.error')[0]?.payload).not.toHaveProperty('tokensInput');
    expect(audit.ofType('run.failed_over')[0]).toMatchObject({
      subject: {
        changeRequestId: 'cr-1',
        activityRecordId: 'rec-1',
        activityType: 'code_review_l2',
      },
      payload: { fromLink: 2, skipped: [] },
    });
    expect(audit.ofType('run.failed_over')[0]?.subject).not.toHaveProperty('phaseId');
    expect(audit.ofType('run.failed_over')[0]?.payload).not.toHaveProperty('tokensInput');
  });

  it('caps the links passed over at ten', async () => {
    const skipped = Array.from({ length: 14 }, (_, i) => ({
      harness: 'grok',
      model: `m-${String(i)}`,
      reason: 'cooldown' as const,
      detail: 'cooldown',
    }));

    await recordFailedAttempt(config, context(), { ...ATTEMPT, skipped });

    expect(audit.ofType('run.failed_over')[0]?.payload.skipped).toHaveLength(10);
  });

  it('emits nothing for a run without a change request', async () => {
    await recordFailedAttempt(config, context({ changeRequestId: '' }), ATTEMPT);

    expect(audit.ofType('harness.error')).toEqual([]);
    expect(audit.ofType('run.failed_over')).toEqual([]);
  });

  it('files the attempt as before when the emitter throws', async () => {
    registerAuditEmitter(new ThrowingAuditEmitter());

    await expect(recordFailedAttempt(config, context(), ATTEMPT)).resolves.toBeUndefined();

    const [row] = store.agentSessions.values();
    expect(row?.status).toBe('failed');
    expect(traces.rows).toHaveLength(1);
  });

  it('gets the links the gate passed over from the gate itself', async () => {
    const subscriptions = new FakeSubscriptionStore();
    await subscriptions.ensure(['claude_code', 'codex', 'grok']);
    registerSubscriptionLogin('claude_code', { hasLogin: () => Promise.resolve(true) });
    registerSubscriptionLogin('codex', { hasLogin: () => Promise.resolve(true) });
    registerSubscriptionLogin('grok', { hasLogin: () => Promise.resolve(false) });
    const gate = new SubscriptionGate({
      harness: 'claude_code',
      runner: runner(() =>
        Promise.reject(
          new HeadlessRunError(new Error("You've hit your limit"), ok('claude-sonnet-5-5'), {
            errorClass: 'exhausted',
          }),
        ),
      ),
      runners: () =>
        new Map([
          ['codex', runner(() => Promise.resolve(ok('gpt-6.1-sol')))],
          ['grok', runner(() => Promise.resolve(ok('grok-4.6')))],
        ]),
      store: () => subscriptions,
      logger: { info: noop, warn: noop },
      beat: noop,
      slotWaitMs: 0,
    });
    const ctx = context();

    await gate.run({
      prompt: 'implement',
      cwd: '/wt',
      model: 'claude-sonnet-5-5',
      maxTurns: 100,
      authMode: 'subscription',
      tools: DEVELOPER_TOOLS,
      subscription: {
        holder: 'rec-1',
        links: [
          {
            index: 1,
            harness: 'codex',
            profile: 'headless-codex-gpt-6-1-sol',
            model: 'gpt-6.1-sol',
            maxTurns: 300,
            family: 'openai',
          },
          {
            index: 2,
            harness: 'grok',
            profile: 'headless-grok-4-6',
            model: 'grok-4.6',
            maxTurns: 300,
            family: 'xai',
          },
        ],
        onAttemptEnded: (attempt) => recordFailedAttempt(config, ctx, attempt),
      },
    });

    expect(audit.ofType('run.failed_over').map((e) => e.payload)).toEqual([
      expect.objectContaining({
        fromLink: 1,
        fromHarness: 'claude_code',
        skipped: [{ harness: 'grok', model: 'grok-4.6', reason: 'needs_login' }],
      }),
    ]);
  });
});

function traceInput(over: Partial<RecordAgentTraceInput> = {}): RecordAgentTraceInput {
  return {
    agentSessionId: 'session-1',
    activityRecordId: 'rec-1',
    changeRequestId: 'cr-1',
    correlationId: 'corr-1',
    turns: [
      turn(1, [['Read'], ['Read'], ['Bash', true]]),
      turn(2, [['Edit', false]]),
      turn(3, [
        ['Edit', true],
        ['Bash', true],
      ]),
    ],
    harness: 'dsh',
    model: 'qwen3.8:27b',
    captureContent: false,
    audit: { worktreePath: '/wt', additionalDirectories: [] },
    ...over,
  } as RecordAgentTraceInput;
}

describe('agent.trace — the capture seam (1.7)', () => {
  it('is emitted once with the counts, per tool, and the turns that erred — names and counts only', async () => {
    const summary = await recordAgentTrace(traceInput());

    expect(summary.recorded).toBe(3);
    const facts = audit.ofType('agent.trace');
    expect(facts).toHaveLength(1);
    expect(facts[0]?.subject).toEqual({ changeRequestId: 'cr-1', activityRecordId: 'rec-1' });
    expect(facts[0]?.correlationId).toBe('corr-1');
    expect(facts[0]?.payload).toEqual({
      sessionId: 'session-1',
      harness: 'dsh',
      model: 'qwen3.8:27b',
      turns: 3,
      toolCalls: 6,
      toolErrors: 3,
      byTool: [
        { name: 'Bash', calls: 2, errors: 2 },
        { name: 'Edit', calls: 2, errors: 1 },
        { name: 'Read', calls: 2, errors: 0 },
      ],
      byToolTotal: 3,
      errorTurns: [
        { i: 1, at: '2026-10-03T05:00:01.500Z', tool: 'Bash' },
        { i: 3, at: '2026-10-03T05:00:03.500Z', tool: 'Edit' },
      ],
      errorTurnsTotal: 2,
    });
    expect(agentTracePayloadSchema.safeParse(facts[0]?.payload).success).toBe(true);
    expect(JSON.stringify(facts[0])).not.toContain('secret result text');
    expect(JSON.stringify(facts[0])).not.toContain('/wt/src/a.ts');
  });

  it('is a fact for a run with no turns too', async () => {
    await recordAgentTrace(traceInput({ turns: [] }));

    expect(audit.ofType('agent.trace')[0]?.payload).toMatchObject({
      turns: 0,
      toolCalls: 0,
      toolErrors: 0,
      byTool: [],
      byToolTotal: 0,
      errorTurns: [],
      errorTurnsTotal: 0,
    });
  });

  it('is no fact for a step that ran no model', async () => {
    await recordAgentTrace(traceInput({ turns: [], harness: 'none' }));
    expect(audit.ofType('agent.trace')).toEqual([]);
  });

  it('caps the tools at forty and the error turns at twenty, with the totals beside them', async () => {
    const many = Array.from({ length: 50 }, (_, i) =>
      turn(i + 1, [[`tool_${String(i).padStart(2, '0')}`, i < 25]]),
    ).map((t) => ({ ...t, endedAt: '2026-10-03T05:00:00.000Z' }));

    await recordAgentTrace(traceInput({ turns: many }));

    const payload = audit.ofType('agent.trace')[0]?.payload;
    expect(payload?.byTool).toHaveLength(40);
    expect(payload?.byToolTotal).toBe(50);
    expect(payload?.errorTurns).toHaveLength(20);
    expect(payload?.errorTurnsTotal).toBe(25);
    expect(agentTracePayloadSchema.safeParse(payload).success).toBe(true);
  });

  it('leaves out a model the run never named', async () => {
    await recordAgentTrace(traceInput({ model: '', harness: null }));

    expect(audit.ofType('agent.trace')[0]?.payload).not.toHaveProperty('model');
    expect(audit.ofType('agent.trace')[0]?.payload).not.toHaveProperty('harness');
  });

  it("emits nothing for a feature's run, or for a run with no session", async () => {
    await recordAgentTrace({
      agentSessionId: 'session-2',
      owner: featureOwner('cr-intake', 'intake-1', 'customer-1'),
      correlationId: null,
      turns: [turn(1, [['Read']])],
      captureContent: false,
      audit: { worktreePath: '/data/intake', additionalDirectories: [] },
    });
    await recordAgentTrace(traceInput({ agentSessionId: undefined }));

    expect(audit.ofType('agent.trace')).toEqual([]);
  });

  it('records the trace as before when the emitter throws', async () => {
    const expected = await recordAgentTrace(traceInput());
    const rows = traces.rows.length;
    registerAuditEmitter(new ThrowingAuditEmitter());

    await expect(recordAgentTrace(traceInput())).resolves.toEqual(expected);
    expect(traces.rows).toHaveLength(rows * 2);
  });
});
