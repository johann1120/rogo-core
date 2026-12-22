/* eslint-disable @typescript-eslint/require-await -- Async port fakes keep thrown errors as rejected promises. */
// The regression of _plans/cr-diagnosis-finds-the-cause.md (6.1), CR-12's shape: a headless step
// whose run ends `end_turn` with its budget pending, against a hosted-session store that throws on
// every try of the `budget_continuation` anchor write (1b.2's retries, at zero delay).
//
//   - with an accepted submit the step delivers (1b.3): nothing parks, the store's error is on the
//     record's `error_detail`, `session.continuation_write_failed` and
//     `executor.session_save_failed` are logged
//   - without one it parks `interrupted` (1.2), and the read tools find the cause from what was
//     stored: the record's `error_detail` ends with the store's error, `explain_cr.attempt` says the
//     failure came after the run, `problem.causeChain` ends with the store's error, the run's turns
//     are in `agent_turns` and on its session row, and `cr_logs` returns the attempt's
//     `executor.failed` and `harness.run.end` lines
//
// What is real and where it is joined to fakes:
//   - real: the activity (`makeExecuteActivityFn`, in a `MockActivityEnvironment`), the
//     `ActivityExecutor` (as the activity-executor spec builds it: its Prisma calls on a stub over
//     the harness store), `BaseAgent` (session bracketing, the failed run's partial filed),
//     `HeadlessSessionDriver` (retries, the save failure, the interruption), `explainCr` and
//     `crLogs`, and `PrismaCrAttemptReader` over a Prisma stub reading the harness store
//   - joined: the agent is a `BaseAgent` whose `doExecute` drives the runner through the driver
//     with `sessionEndReason` answering `budget_continuation` and the submit tool hosted — the part
//     the headless host plays when a structured contract's budget is pending (the host's own spec,
//     budget-continuation-host.spec.ts, covers that part); the runner is `FakeClaudeCodeRunner`,
//     which logs the `harness.run.end` line a real runner logs; the park is written as the
//     workflow writes it from the activity's interrupted result (`cr.blocked`, cause
//     `interrupted`, the result's message), then projected by the fixture; `cr_logs` reads
//     `FakeCrLogSource` fed with the pino lines the run logged, keyed by their record id

import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { crLogsInputSchema, explainCrResultSchema } from '@rogo/api-schemas';
import { MockActivityEnvironment } from '@temporalio/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentConfig,
  AgentContext,
  AgentResult,
} from '../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { seatSessionKey } from '../../src/agent-execution/core/domain/session-anchor.js';
import { InMemorySessionLeaseStore } from '../../src/agent-execution/core/ports/__fakes__/InMemorySessionLeaseStore.js';
import { getAgentFactory } from '../../src/agent-execution/core/ports/AgentFactory.port.js';
import type {
  RunParams,
  RunResult,
} from '../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { takeSessionSaveFailure } from '../../src/agent-execution/core/ports/session-save-failures.js';
import { BaseAgent } from '../../src/agent-execution/infrastructure/agents/base-agent.js';
import { HeadlessSessionDriver } from '../../src/agent-execution/infrastructure/agents/sessions/HeadlessSessionDriver.js';
import { InMemoryHostedSessionStore } from '../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import type { FakeCrLogSource } from '../../src/change-requests/core/agent-interface/__fakes__/FakeCrLogSource.js';
import { registerCrAttemptReader } from '../../src/change-requests/core/agent-interface/CrAttemptReader.port.js';
import { getCrLogSource } from '../../src/change-requests/core/agent-interface/CrLogSource.port.js';
import { getActivityRecordRepository } from '../../src/change-requests/core/ports/ActivityRecordRepository.port.js';
import {
  crLogs,
  explainCr,
  type OperationsSystem,
} from '../../src/change-requests/features/agent-interface/read-tools.js';
import { PrismaCrAttemptReader } from '../../src/change-requests/infrastructure/data/prisma/PrismaCrAttemptReader.js';
import {
  type ExecuteActivityFnResult,
  makeExecuteActivityFn,
} from '../../src/change-requests/infrastructure/temporal/activities/execute-activity.js';
import { getLogger } from '../../src/logger.js';
import { currentRunIds } from '../../src/run-context.js';
import type { FakeAgentFactory } from '../../src/shared/core/ports/__fakes__/FakeAgentFactory.js';
import { FakeClaudeCodeRunner } from '../../src/shared/core/ports/__fakes__/FakeClaudeCodeRunner.js';
import { FakeCrStore } from '../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { FakeEventPublisher } from '../../src/shared/core/ports/__fakes__/FakeEventPublisher.js';
import type {
  ActivityRecordRow,
  InMemoryStore,
} from '../../src/shared/core/ports/__fakes__/store.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';
import { executorOver } from '../_helpers/executor-over.js';
import { installStoredCrFixture } from '../_helpers/projected-cr-fixture.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const OPS = {
  kind: 'system',
  id: 'ops-system',
  customerId: null,
} as unknown as OperationsSystem;

// The error CR-12's save hit (1b.1), thrown by the store on every try.
const STORE_ERROR = 'new row violates check constraint "hosted_sessions_end_reason_known"';
const SUBMIT = 'submit_design';
const STEP_ID = 'design--solution_architect';
const TURNS = 3;
const COST = 3.7;

// ── The executor's Prisma calls, over the harness store (as activity-executor.int.spec.ts) ──

type Where = Record<string, unknown>;

// `Prisma.DbNull` is how a JSON column is cleared; the row keeps a plain null.
function written(data: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(data).map(([key, value]) => [key, value === Prisma.DbNull ? null : value]),
  );
}

function matches(row: ActivityRecordRow, where: Where): boolean {
  return Object.entries(where).every(([key, wanted]) => {
    const value: unknown = new Map(Object.entries(row)).get(key);
    if (typeof wanted === 'object' && wanted !== null && 'in' in wanted) {
      return (wanted as { in: unknown[] }).in.includes(value);
    }
    return value === wanted;
  });
}

function rowOf(store: InMemoryStore, id: string): Record<string, unknown> | undefined {
  return store.activityRecords.get(id) as unknown as Record<string, unknown> | undefined;
}

function storePrisma(store: InMemoryStore): PrismaClient {
  const create = (data: Record<string, unknown>): ActivityRecordRow => {
    const now = new Date();
    const row = {
      maxAttempts: 3,
      outputData: null,
      errorMessage: null,
      deliveredSha: null,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
      ...written(data),
    } as unknown as ActivityRecordRow;
    store.activityRecords.set(row.id, row);
    return row;
  };
  const update = (id: string, data: Record<string, unknown>): ActivityRecordRow => {
    const row = store.activityRecords.get(id);
    if (row === undefined) throw new Error(`activity record ${id} not found`);
    const next = { ...row, ...written(data), updatedAt: new Date() };
    store.activityRecords.set(id, next);
    return next;
  };
  return {
    activityRecord: {
      create: ({ data }: { data: Record<string, unknown> }) => Promise.resolve(create(data)),
      upsert: (args: {
        where: { id: string };
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      }) =>
        Promise.resolve(
          store.activityRecords.has(args.where.id)
            ? update(args.where.id, args.update)
            : create(args.create),
        ),
      update: ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) =>
        Promise.resolve(update(where.id, data)),
      findUnique: ({ where }: { where: { id: string } }) =>
        Promise.resolve(store.activityRecords.get(where.id) ?? null),
      findMany: ({ where }: { where: Where }) =>
        Promise.resolve(
          [...store.activityRecords.values()]
            .filter((row) => matches(row, where))
            .toSorted((a, b) => (a.startedAt?.getTime() ?? 0) - (b.startedAt?.getTime() ?? 0)),
        ),
    },
  } as unknown as PrismaClient;
}

// ── `PrismaCrAttemptReader`'s reads, over the harness store and the trace fake ──

function attemptPrisma(h: TestHarness): PrismaClient {
  const turnsOf = (id: string) => h.agentTraces.rows.filter((row) => row.activityRecordId === id);
  return {
    activityRecord: {
      findUnique: ({ where }: { where: { id: string } }) =>
        Promise.resolve(rowOf(h.store, where.id) ?? null),
    },
    agentSession: {
      findMany: ({ where }: { where: { activityRecordId: string } }) =>
        Promise.resolve(
          [...h.store.agentSessions.values()]
            .filter((s) => s.activityRecordId === where.activityRecordId)
            .toSorted((a, b) => a.startedAt.getTime() - b.startedAt.getTime())
            .map((s) => ({
              harness: s.harness ?? null,
              model: s.model,
              answeredModel: s.answeredModel ?? null,
              stopReason: s.stopReason ?? null,
              numTurns: s.numTurns ?? null,
              apiCostUsd: s.apiCostUsd,
              startedAt: s.startedAt,
            })),
        ),
    },
    agentTurn: {
      count: ({ where }: { where: { activityRecordId: string } }) =>
        Promise.resolve(turnsOf(where.activityRecordId).length),
    },
    // The tool calls per name, as the SQL counts them; the record id is the template's one value.
    $queryRaw: (_sql: TemplateStringsArray, id: string) => {
      const counts = new Map<string, { calls: number; rejected: number }>();
      for (const call of turnsOf(id).flatMap((row) => row.toolCalls)) {
        const held = counts.get(call.name) ?? { calls: 0, rejected: 0 };
        held.calls += 1;
        if (call.isError === true) held.rejected += 1;
        counts.set(call.name, held);
      }
      return Promise.resolve(
        [...counts].map(([name, n]) => ({
          name,
          calls: BigInt(n.calls),
          rejected: BigInt(n.rejected),
        })),
      );
    },
  } as unknown as PrismaClient;
}

// ── The pino lines the run logged, as the log store would hold them ──

interface Logged {
  level: 'debug' | 'info' | 'warn' | 'error';
  time: string;
  fields: Record<string, unknown>;
  msg: string;
}

// Every line logged through `getLogger()` and its children, with its logger's bindings and the
// frame's ids — what the logger's mixin writes on the real line (run-logging 0.2, 5.1).
function captureLogs(): Logged[] {
  const lines: Logged[] = [];
  const base = getLogger();
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    vi.spyOn(base, level).mockImplementation(function (
      this: { bindings?: () => Record<string, unknown> },
      ...args: unknown[]
    ) {
      const [first, second] = args;
      const fields = typeof first === 'object' && first !== null ? first : {};
      const said = typeof first === 'string' ? first : second;
      lines.push({
        level,
        time: new Date().toISOString(),
        fields: { ...currentRunIds(), ...this.bindings?.(), ...fields },
        msg: typeof said === 'string' ? said : '',
      });
    });
  }
  return lines;
}

// The innermost message of a stored `error_detail` (`[{ name, message, code? }]`, innermost last).
function innermost(detail: unknown): string | undefined {
  return (detail as { message: string }[]).at(-1)?.message;
}

interface SerializedError {
  type: string;
  message: string;
  cause?: SerializedError;
}

// An error as pino's `errWithCause` serializer writes it: type, message, the cause chain.
function serialized(value: unknown): unknown {
  if (!(value instanceof Error)) return value;
  return {
    type: value.name,
    message: value.message,
    ...(value.cause !== undefined && { cause: serialized(value.cause) }),
  };
}

function jsonLine(line: Logged): string {
  const fields = Object.fromEntries(
    Object.entries(line.fields).map(([key, value]) => [key, serialized(value)]),
  );
  return JSON.stringify({
    level: line.level,
    time: line.time,
    service: 'rogo-api',
    ...fields,
    msg: line.msg,
  });
}

// The lines into the log store fake, each under the record it names (else its correlation id):
// warn and worse where every read finds them, the rest where only the attempt's read does.
function feedLogStore(source: FakeCrLogSource, lines: readonly Logged[]): void {
  for (const line of lines) {
    const id = line.fields['activityRecordId'] ?? line.fields['correlationId'];
    if (typeof id !== 'string') continue;
    if (line.level === 'warn' || line.level === 'error') source.add(id, jsonLine(line));
    else source.addBelowWarn(id, jsonLine(line));
  }
}

// ── The headless step ──

const SEAT_CONFIG: AgentConfig = agentConfigFromProfile('headless-claude-sonnet-5-5', {
  id: TEST_IDS.nullAgentId,
  name: 'designer',
  type: 'model',
});

// The run CR-12's step was, cut short: it ran to the end of its turn with its budget pending.
function captured(index: number, submitted: boolean) {
  const now = new Date().toISOString();
  return {
    index,
    text: `turn ${String(index)}`,
    textBytes: 6,
    toolCalls:
      submitted && index === TURNS
        ? [{ toolUseId: 'tu-submit', name: SUBMIT, input: { design: '# D' } }]
        : [],
    startedAt: now,
    endedAt: now,
  };
}

// A `BaseAgent` that drives its run through the driver as the headless host does for a
// structured contract whose budget is pending: the submit tool hosted, `sessionEndReason`
// answering `budget_continuation`.
class BudgetPendingAgent extends BaseAgent {
  constructor(
    config: AgentConfig,
    private readonly driver: HeadlessSessionDriver,
    private readonly runner: FakeClaudeCodeRunner,
  ) {
    super(config);
  }

  protected async doExecute(context: AgentContext): Promise<AgentResult> {
    if (context.seat === undefined) throw new Error('the executor gave the run no seat');
    const params: RunParams = {
      prompt: 'design it',
      cwd: context.worktreePath,
      model: this.config.model ?? 'claude-sonnet-5-5',
      authMode: 'subscription',
      correlationId: context.correlationId,
      submitTool: SUBMIT,
      sessionTools: {
        serverName: 'rogo',
        tools: [
          {
            name: SUBMIT,
            description: 'the deliverable',
            inputSchema: {},
            handler: async () => ({ content: [{ type: 'text', text: 'accepted' }] }),
          },
        ],
      },
      sessionEndReason: async () => 'budget_continuation',
    };
    const run = await this.driver
      .runner(this.runner, {
        seat: context.seat,
        agentId: this.config.id,
        harness: this.config.harness,
        activityRecordId: context.activityRecordId,
      })
      .run(params);
    return {
      status: 'success',
      outputData: { shape: 'auto_approved', summary: 'designed', reason: 'designed' },
      artifacts: [],
      session: {
        model: run.model,
        tokenUsage: run.usage,
        estimatedCost: run.totalCostUsd,
        stopReason: run.stopReason,
        numTurns: run.numTurns,
        turns: run.turns,
      },
    };
  }
}

interface Step {
  out: ExecuteActivityFnResult;
  changeRequestId: string;
  correlationId: string;
  key: string;
}

describe('a run that ended, then could not save its session (CR-12)', () => {
  let h: TestHarness;
  let lines: Logged[];
  let anchors: InMemoryHostedSessionStore;

  beforeEach(() => {
    lines = captureLogs();
    h = buildTestApp();
    registerCrAttemptReader(new PrismaCrAttemptReader(attemptPrisma(h)));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetAllPorts();
  });

  // One attempt of the step, through the activity, the executor, the agent and the driver.
  async function step(submit: boolean): Promise<Step> {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Stuck', requirements: '# Stuck\n' },
      'tester',
    );
    const leases = new InMemorySessionLeaseStore();
    anchors = new InMemoryHostedSessionStore(() => leases);
    const write = anchors.writeAnchor.bind(anchors);
    vi.spyOn(anchors, 'writeAnchor').mockImplementation(async (key, epoch, patch) => {
      if (patch.endReason === 'budget_continuation') throw new Error(STORE_ERROR);
      return write(key, epoch, patch);
    });
    const driver = new HeadlessSessionDriver({
      anchors: () => anchors,
      leases: () => leases,
      logger: getLogger(),
      anchorWriteRetryDelaysMs: [0, 0, 0],
    });
    // The record the executor made, as the agent was handed it.
    let seenRecord: string | null = null;
    const runner = new FakeClaudeCodeRunner(async (params, run) => {
      if (submit) await run.invokeTool(SUBMIT, { design: '# D' });
      // The line a real runner logs at the run's end (failure-logging-and-diagnosis 4.2).
      getLogger().info(
        {
          harness: 'claude_code',
          model: params.model,
          correlationId: params.correlationId,
          activityRecordId: seenRecord,
          stopReason: 'end_turn',
          turns: TURNS,
          submits: submit ? 1 : 0,
          costUsd: COST,
        },
        'harness.run.end',
      );
      return {
        finalText: 'done for this segment',
        stopReason: 'end_turn',
        numTurns: TURNS,
        totalCostUsd: COST,
        turns: Array.from({ length: TURNS }, (_, i) => captured(i + 1, submit)),
      } satisfies Partial<RunResult> & Pick<RunResult, 'finalText'>;
    });
    (getAgentFactory() as FakeAgentFactory).registerCreator('null', () => ({
      execute: (context) => {
        seenRecord = context.activityRecordId;
        return new BudgetPendingAgent(SEAT_CONFIG, driver, runner).execute(context);
      },
    }));
    const executor = executorOver(
      new FakeEventPublisher(h.store),
      storePrisma(h.store),
      new FakeCrStore(h.store, { records: getActivityRecordRepository }),
    );
    const env = new MockActivityEnvironment({
      activityId: '7',
      workflowExecution: {
        workflowId: `cr-${cr.id}`,
        runId: '00000000-0000-4000-8000-000000000001',
      },
    });
    const correlationId = `corr-${cr.id}`;
    const ran: unknown = await env.run(makeExecuteActivityFn({ executor }), {
      correlationId,
      activityType: 'solution_architect',
      changeRequestId: cr.id,
      stepId: STEP_ID,
    });
    const out = ran as ExecuteActivityFnResult;
    const seat = anchors.rows.values().next().value?.seat;
    if (seat == null) throw new Error('the drive anchored no session');
    return { out, changeRequestId: cr.id, correlationId, key: seatSessionKey(seat) };
  }

  const named = (msg: string) => lines.filter((line) => line.msg === msg);

  it('with an accepted submit the step delivers; the failed save is on the record and logged', async () => {
    const { out, key } = await step(true);

    // Delivered (1b.3): nothing parks.
    expect(out.interrupted).toBeUndefined();
    expect(out.result.status).toBe('success');
    const record = rowOf(h.store, out.activityRecordId);
    expect(record?.['status']).toBe('success');
    expect(record?.['errorMessage']).toBeNull();
    // The store's error, kept on the record as its cause chain's innermost entry (1.4).
    expect(innermost(record?.['errorDetail'])).toBe(STORE_ERROR);
    // Four tries of the continuation write, then the ordinary interrupted end that landed.
    expect(named('session.anchor_write_retry')).toHaveLength(3);
    const failed = named('session.continuation_write_failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]?.fields['submitted']).toBe(true);
    const saved = named('executor.session_save_failed');
    expect(saved).toHaveLength(1);
    expect(saved[0]?.fields['activityRecordId']).toBe(out.activityRecordId);
    expect(((saved[0]?.fields['err'] as Error).cause as Error).message).toBe(STORE_ERROR);
    expect(anchors.rows.get(key)).toMatchObject({ endReason: 'interrupted', status: 'parked' });
    expect(h.audit.ofType('session.interrupted')).toHaveLength(0);
    // The executor took the noted failure: none is left behind.
    expect(takeSessionSaveFailure(out.activityRecordId)).toBeUndefined();
  });

  it('without one it parks interrupted, and the read tools name the failed save', async () => {
    const { out, changeRequestId, correlationId, key } = await step(false);

    // Parked interrupted (1.2): the workflow-facing cause stays `lease_lost`, the message names
    // the save and the store's error.
    expect(out.interrupted?.cause).toBe('lease_lost');
    expect(out.result.status).toBe('failed');
    const reason = out.result.errorMessage ?? '';
    expect(reason).toBe(
      `Interrupted: the run's session could not be saved after it ran: ${STORE_ERROR}`,
    );
    expect(anchors.rows.get(key)).toMatchObject({ endReason: 'interrupted', status: 'parked' });
    expect(named('session.anchor_write_retry')).toHaveLength(3);
    expect(named('session.continuation_write_failed')).toHaveLength(1);

    // The record keeps the thrown error's cause chain, the store's error innermost (1.4).
    const record = rowOf(h.store, out.activityRecordId);
    expect(record?.['status']).toBe('failed');
    expect(innermost(record?.['errorDetail'])).toBe(STORE_ERROR);
    // The run's turns are filed though the step failed after it (1.3, 2.1).
    const turns = h.agentTraces.rows.filter((r) => r.activityRecordId === out.activityRecordId);
    expect(turns).toHaveLength(TURNS);
    const sessions = [...h.store.agentSessions.values()].filter(
      (s) => s.activityRecordId === out.activityRecordId,
    );
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      status: 'failed',
      stopReason: 'end_turn',
      numTurns: TURNS,
    });

    // The workflow parks the step from the interrupted result.
    await setCrFixtureStatus(h.store, changeRequestId, 'blocked');
    const parkedAt = new Date();
    h.store.eventLog.push({
      id: randomUUID(),
      eventType: 'cr.blocked',
      changeRequestId,
      correlationId,
      occurredAt: parkedAt,
      entityType: 'change_request',
      entityId: changeRequestId,
      eventData: { reason, blockKind: 'error', cause: 'interrupted', stepIndex: 2, gate: null },
      createdAt: parkedAt,
    });
    installStoredCrFixture(h.store, changeRequestId);

    // explain_cr tells the attempt's story (2.2, 2.3).
    const explained = await explainCr(OPS, { changeRequestId }, EVERYONE);
    expect(explainCrResultSchema.parse(explained)).toBeTruthy();
    expect(explained.problem?.activityRecordId).toBe(out.activityRecordId);
    expect(explained.problem?.causeChain?.at(-1)?.message).toBe(STORE_ERROR);
    expect(explained.attempt).toMatchObject({
      activityRecordId: out.activityRecordId,
      stopReason: 'end_turn',
      turns: TURNS,
      turnsRecorded: TURNS,
      failedAfterRun: true,
    });

    // cr_logs returns the attempt's own lines: the executor's failure and how the run ended (3.2).
    feedLogStore(getCrLogSource() as FakeCrLogSource, lines);
    const logs = await crLogs(OPS, crLogsInputSchema.parse({ changeRequestId }));
    expect(logs.attemptRecordId).toBe(out.activityRecordId);
    // cr_logs bounds a line's length; the wide `activity.completed` line, carrying the frame's
    // ids too, is cut there — its message is read off the whole lines only.
    const msgs = logs.lines
      .filter((line) => !/… \[\d+ more\]$/.test(line))
      .map((line) => (JSON.parse(line) as { msg: string }).msg);
    expect(msgs).toContain('executor.failed');
    expect(msgs).toContain('harness.run.end');
    // The executor's line carries the whole chain, the store's error innermost.
    const failedLine = logs.lines.find((line) => line.includes('"executor.failed"'));
    let err = (JSON.parse(failedLine ?? '{}') as { err?: SerializedError }).err;
    while (err?.cause !== undefined) err = err.cause;
    expect(err?.message).toBe(STORE_ERROR);
    expect((logs.groups ?? []).map((g) => g.message)).toEqual(
      expect.arrayContaining(['executor.failed', 'harness.run.end']),
    );
  });
});
