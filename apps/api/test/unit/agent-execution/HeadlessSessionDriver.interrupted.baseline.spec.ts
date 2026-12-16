/* eslint-disable @typescript-eslint/require-await -- Async port fakes keep thrown errors as rejected promises. */
// Baseline (_plans/cr-diagnosis-finds-the-cause.md 0.1): an interrupted drive parks `interrupted`
// and the Dispatcher resumes it. Three ways a headless drive is interrupted, each run through the
// real `HeadlessSessionDriver` inside the real `executeActivityFn`:
//
//   - the worker shuts down under the run (Temporal cancels the attempt with `workerShutdown`)
//   - the run loses its session lease (the lease is no longer held when the submit gate checks)
//   - the driver's required `budget_continuation` anchor write throws after the run returned
//
// Changed in Phase 1b (1b.3), on purpose: a throwing continuation write after a run whose submit
// was ACCEPTED no longer parks — the save is bookkeeping, and the run's accepted work goes on as
// delivered (CR-12 lost a finished developer step to it twice). That case below now pins the
// delivery; the same write with no accepted submit still parks interrupted, as before.
//
// Each returns the `failed` result marked `interrupted` (`interruptedResult`), leaves the anchor
// interrupted and parked with the provider session kept, and the park it makes is one the
// Dispatcher resumes: `unblock_cr`'s `interrupted` row (`change-requests/core/unblock/`), which
// replaced `act.ts`'s rule 3 (_plans/dispatcher-keeps-work-moving.md 6.7).
//
// Other code and the operator depend on this. A change to a case here is a decision, said in the
// phase that makes it.

import type { Logger } from '@temporalio/common';
import { ActivityCancellationDetails } from '@temporalio/common';
import { MockActivityEnvironment } from '@temporalio/testing';
import { describe, expect, it, vi } from 'vitest';
import type { AgentResult } from '../../../src/agent-execution/core/domain/agent.js';
import { seatSessionKey } from '../../../src/agent-execution/core/domain/session-anchor.js';
import { InMemorySessionLeaseStore } from '../../../src/agent-execution/core/ports/__fakes__/InMemorySessionLeaseStore.js';
import type { RunParams } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { SessionAnchorWriteError } from '../../../src/agent-execution/core/ports/SessionLease.port.js';
import { takeSessionSaveFailure } from '../../../src/agent-execution/core/ports/session-save-failures.js';
import { HeadlessSessionDriver } from '../../../src/agent-execution/infrastructure/agents/sessions/HeadlessSessionDriver.js';
import { InMemoryHostedSessionStore } from '../../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import { FakeParkResumer } from '../../../src/change-requests/core/decide/act/ports/__fakes__/FakeParkResumer.js';
import type {
  IParkFacts,
  ParkFacts,
} from '../../../src/change-requests/core/decide/ports/ParkFacts.port.js';
import type { ExecuteActivityInput } from '../../../src/change-requests/core/domain/inputs.js';
import type { IActivityExecutor } from '../../../src/change-requests/core/ports/ActivityExecutor.port.js';
import type { IUnblockActs } from '../../../src/change-requests/core/ports/Unblock.port.js';
import { DEFAULT_UNBLOCK_CONFIG } from '../../../src/change-requests/core/unblock/config.js';
import { CoreUnblockFacts } from '../../../src/change-requests/core/unblock/read-facts.js';
import { UnblockService } from '../../../src/change-requests/core/unblock/UnblockService.js';
import {
  type ExecuteActivityFnResult,
  makeExecuteActivityFn,
} from '../../../src/change-requests/infrastructure/temporal/activities/execute-activity.js';
import { activityRecordIdFor } from '../../../src/change-requests/infrastructure/temporal/activity-record-id.js';
import { FakeActionHistory } from '../../../src/dispatch/core/ports/__fakes__/FakeActionHistory.js';
import { getLogger } from '../../../src/logger.js';
import type { EventLogRow } from '../../../src/shared/core/domain/event-log.js';
import { FakeClaudeCodeRunner } from '../../../src/shared/core/ports/__fakes__/FakeClaudeCodeRunner.js';
import { CUSTOMER, dcr, NOW } from '../../_helpers/dispatch.js';
import { materializeCrFixture } from '../../_helpers/projected-cr-fixture.js';

vi.mock('../../../src/shared/infrastructure/temporal/heartbeat.js', () => ({
  safeHeartbeat: vi.fn(),
}));

const noop = (): void => undefined;
const SILENT: Logger = { log: noop, trace: noop, debug: noop, info: noop, warn: noop, error: noop };
const INFO = {
  activityId: '7',
  workflowExecution: { workflowId: 'cr-int-1', runId: '00000000-0000-0000-0000-000000000001' },
};
const RECORD_ID = activityRecordIdFor(INFO) ?? 'no record id';
const INPUT: ExecuteActivityInput = {
  correlationId: 'corr-1',
  activityType: 'developer',
  changeRequestId: 'cr-1',
  stepId: 'physical--developer',
  phaseId: 'phase-1',
  cycle: 1,
};
const SEAT = {
  changeRequestId: 'cr-1',
  stepId: 'physical--developer',
  phaseId: 'phase-1',
  cycle: 1,
  activityType: 'developer',
  member: null,
};
const KEY = seatSessionKey(SEAT);
const SUBMIT = 'submit_work';

type Handler = ConstructorParameters<typeof FakeClaudeCodeRunner>[0];

// The driver over in-memory stores, run by an executor the way `ActivityExecutor` runs an agent:
// the activity's signal is the run's signal, and whatever the drive throws the executor throws.
function rig(handler: Handler, extra: Partial<RunParams> = {}) {
  const leases = new InMemorySessionLeaseStore();
  const anchors = new InMemoryHostedSessionStore(() => leases);
  const driver = new HeadlessSessionDriver({
    anchors: () => anchors,
    leases: () => leases,
    logger: getLogger(),
    // The anchor write's retries (1b.2) do not sleep in a spec.
    sleep: () => Promise.resolve(),
  });
  const runner = new FakeClaudeCodeRunner(handler);
  const submitted: unknown[] = [];
  const executor: IActivityExecutor = {
    execute: async (input, opts) => {
      const running = driver.runner(runner, {
        seat: SEAT,
        agentId: 'agent',
        harness: 'claude_code',
        activityRecordId: input.recordId ?? RECORD_ID,
      });
      const ran = await running.run({
        prompt: 'go',
        cwd: '/w',
        model: 'model',
        authMode: 'none',
        submitTool: SUBMIT,
        sessionTools: {
          serverName: 'rogo',
          tools: [
            {
              name: SUBMIT,
              description: 'submit',
              inputSchema: {},
              handler: async (payload) => {
                submitted.push(payload);
                return { content: [{ type: 'text', text: 'accepted' }] };
              },
            },
          ],
        },
        ...(opts?.signal !== undefined && { signal: opts.signal }),
        ...extra,
      });
      const result: AgentResult = {
        status: 'success',
        outputData: null,
        artifacts: [],
        errorMessage: ran.finalText,
      };
      return { activityRecordId: input.recordId ?? RECORD_ID, result };
    },
  };
  return { leases, anchors, runner, executor, submitted };
}

// The park the workflow makes of an interrupted result: the interruption's own cause as its code
// (`v9-workflow.ts`, `lease_lost` included), the result's message as its reason. The park is read
// through the real view, so a cause it does not map to `interrupted` is not resumed.
function parkOf(out: ExecuteActivityFnResult): EventLogRow {
  const at = new Date(NOW.getTime() - 60_000);
  return {
    id: 'row-park',
    eventId: 'cr-1:park',
    eventType: 'cr.blocked',
    changeRequestId: CR.ref.id,
    correlationId: 'corr',
    occurredAt: at,
    entityType: 'change_request',
    entityId: CR.ref.id,
    eventData: {
      stepIndex: 3,
      activityType: 'developer',
      blockKind: 'error',
      reason: out.result.errorMessage,
      ...(out.interrupted !== undefined && { cause: out.interrupted.cause }),
    },
    createdAt: at,
  };
}

const CR = dcr(1, { started: true });

// Whether the Dispatcher resumes the park this result makes: `unblock_cr` acting on it as the pass
// asks it, its facts composed by the real reader (`CoreUnblockFacts`) from the real view.
async function dispatcherResumes(out: ExecuteActivityFnResult): Promise<boolean> {
  const park = parkOf(out);
  const parks: Pick<IParkFacts, 'of'> = {
    of: async (id): Promise<ParkFacts | null> => ({
      view: materializeCrFixture({ crId: id, status: 'blocked', events: [park] }).view,
      changeRequest: { id, status: 'blocked', title: 't', requirements: null },
      scope: { clientId: null, customerId: CUSTOMER, repositoryId: 'repo' },
      events: [park],
      records: [],
      definition: null,
      phases: [],
    }),
  };
  const history = new FakeActionHistory(() => NOW);
  const resumer = new FakeParkResumer();
  const unblock = new UnblockService({
    facts: new CoreUnblockFacts({
      parks,
      pipeline: {
        states: async (ids) =>
          new Map(
            ids.map((id) => [
              id,
              {
                state: 'stuck' as const,
                attention: {
                  kind: 'step_failed' as const,
                  reason: String(park.eventData['reason']),
                  failedRecord: null,
                },
                since: park.occurredAt.toISOString(),
              },
            ]),
          ),
      },
      records: { listForChangeRequest: async () => [] },
      subscriptions: { list: async () => [] },
      redos: { list: async () => [] },
      decisionActions: { forChangeRequest: async () => [] },
      history,
      degraded: async () => null,
      now: () => NOW,
    }),
    history,
    acts: {} as IUnblockActs,
    resumer,
    parks,
    redos: { list: async () => [] },
    decisionLog: { bySubject: async () => null },
    logger: getLogger(),
    config: { ...DEFAULT_UNBLOCK_CONFIG, rows: { interrupted: true }, maxInterruptResumes: 2 },
    // Asked once its grace period is over.
    now: () => new Date(park.occurredAt.getTime() + DEFAULT_UNBLOCK_CONFIG.graceMs),
  });
  const result = await unblock.unblock({
    changeRequestId: CR.ref.id,
    mode: 'act',
    by: 'system:dispatcher',
    held: null,
  });
  return (
    result.action === 'resume_interrupted' &&
    result.outcome === 'acted' &&
    resumer.sent.some((s) => s.by === 'system:dispatcher')
  );
}

const INTERRUPTED_SEAT = {
  stepId: 'physical--developer',
  phaseId: 'phase-1',
  cycle: 1,
  activityType: 'developer',
  member: null,
};

describe('baseline: an interrupted drive parks interrupted and the Dispatcher resumes it', () => {
  it('a worker shutdown under the run', async () => {
    let started!: () => void;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const f = rig(
      (params) =>
        new Promise((_resolve, reject) => {
          params.signal?.addEventListener(
            'abort',
            () => {
              reject(params.signal?.reason as Error);
            },
            { once: true },
          );
          started();
        }),
    );
    const env = new MockActivityEnvironment(INFO, { logger: SILENT });
    const attempt = env.run(makeExecuteActivityFn({ executor: f.executor }), INPUT);
    await running;
    env.cancel('WORKER_SHUTDOWN', new ActivityCancellationDetails({ workerShutdown: true }));
    const out = (await attempt) as ExecuteActivityFnResult;

    expect(out).toEqual({
      activityRecordId: RECORD_ID,
      result: {
        status: 'failed',
        outputData: null,
        artifacts: [],
        errorMessage: 'Interrupted: the worker shut down while the step ran',
      },
      interrupted: { cause: 'worker_shutdown', seat: INTERRUPTED_SEAT },
    });
    expect(f.anchors.rows.get(KEY)).toMatchObject({
      endReason: 'interrupted',
      status: 'parked',
      providerSessionId: 'fake-session',
    });
    expect(await dispatcherResumes(out)).toBe(true);
  });

  it('a lost session lease', async () => {
    const f = rig(async (params, run) => {
      // Another driver took the session: the submit gate finds the lease no longer held, the
      // lease's loss aborts the run's signal, and the runner stops on it as a real one does.
      f.leases.failNext('isHeld', 'zero_rows');
      await run.invokeTool(SUBMIT, { done: true });
      params.signal?.throwIfAborted();
      return { finalText: 'never reached' };
    });
    const env = new MockActivityEnvironment(INFO, { logger: SILENT });
    const ran: unknown = await env.run(makeExecuteActivityFn({ executor: f.executor }), INPUT);
    const out = ran as ExecuteActivityFnResult;

    expect(out).toEqual({
      activityRecordId: RECORD_ID,
      result: {
        status: 'failed',
        outputData: null,
        artifacts: [],
        errorMessage: 'Interrupted: the run lost its session lease while the step ran',
      },
      interrupted: { cause: 'lease_lost', seat: INTERRUPTED_SEAT },
    });
    expect(f.submitted).toEqual([]);
    expect(f.anchors.rows.get(KEY)).toMatchObject({
      endReason: 'interrupted',
      status: 'parked',
      providerSessionId: 'fake-session',
    });
    expect(await dispatcherResumes(out)).toBe(true);
  });

  it('a budget_continuation anchor write that throws after the run, with no submit accepted', async () => {
    const f = rig(() => ({ finalText: 'ran to its budget' }), {
      sessionEndReason: async () => 'budget_continuation',
    });
    const write = f.anchors.writeAnchor.bind(f.anchors);
    vi.spyOn(f.anchors, 'writeAnchor').mockImplementation(async (key, epoch, patch) => {
      if (patch.endReason === 'budget_continuation') throw new Error('database refused the row');
      return write(key, epoch, patch);
    });
    const env = new MockActivityEnvironment(INFO, { logger: SILENT });
    const ran: unknown = await env.run(makeExecuteActivityFn({ executor: f.executor }), INPUT);
    const out = ran as ExecuteActivityFnResult;

    expect(out.interrupted).toEqual({ cause: 'lease_lost', seat: INTERRUPTED_SEAT });
    expect(out.result.status).toBe('failed');
    expect(f.anchors.rows.get(KEY)).toMatchObject({
      endReason: 'interrupted',
      status: 'parked',
      providerSessionId: 'fake-session',
    });
    expect(await dispatcherResumes(out)).toBe(true);
  });

  // Phase 1b changed this case (1b.3): until then the step parked interrupted — `lease_lost`,
  // `LEASE_LOST_MESSAGE`, the anchor `interrupted_submitted` — and the Dispatcher resumed it. A
  // run whose submit was accepted now delivers: the save failure is recorded, nothing parks.
  it('a budget_continuation anchor write that throws after the run, with a submit accepted, delivers', async () => {
    const f = rig(
      async (_params, run) => {
        await run.invokeTool(SUBMIT, { done: 'partial' });
        return { finalText: 'submitted a partial' };
      },
      { sessionEndReason: async () => 'budget_continuation' },
    );
    const write = f.anchors.writeAnchor.bind(f.anchors);
    vi.spyOn(f.anchors, 'writeAnchor').mockImplementation(async (key, epoch, patch) => {
      if (patch.endReason === 'budget_continuation') throw new Error('database refused the row');
      return write(key, epoch, patch);
    });
    const env = new MockActivityEnvironment(INFO, { logger: SILENT });
    const ran: unknown = await env.run(makeExecuteActivityFn({ executor: f.executor }), INPUT);
    const out = ran as ExecuteActivityFnResult;

    expect(f.submitted).toHaveLength(1);
    expect(out.result.status).toBe('success');
    expect(out).not.toHaveProperty('interrupted');
    // The continuation became an ordinary end, resumable from the transcript.
    expect(f.anchors.rows.get(KEY)).toMatchObject({
      endReason: 'interrupted',
      status: 'parked',
      providerSessionId: 'fake-session',
    });
    const failure = takeSessionSaveFailure(RECORD_ID);
    expect(failure).toBeInstanceOf(SessionAnchorWriteError);
    expect((failure as Error).cause).toMatchObject({ message: 'database refused the row' });
  });
});
