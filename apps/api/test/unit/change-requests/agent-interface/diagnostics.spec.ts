// The bounded CR-diagnostics read behind `cr_logs` (_plans/change-request-agent-interface.md,
// 1.5): the ids it resolves from the CR's records and events, the window and its caps, the line
// caps, and the store's truncated and unavailable answers passed through. The CR, its records and
// its events are the in-memory fakes; the log store is the canned FakeCrLogSource.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeCrLogSource } from '../../../../src/change-requests/core/agent-interface/__fakes__/FakeCrLogSource.js';
import {
  registerCrLogSource,
  resetCrLogSource,
} from '../../../../src/change-requests/core/agent-interface/CrLogSource.port.js';
import {
  CrLogAttemptNotFoundError,
  crDiagnostics,
  DIAGNOSTICS_ATTEMPT_MARGIN_MS,
  DIAGNOSTICS_DEFAULT_LINES,
  DIAGNOSTICS_GROUP_READ_LINES,
  DIAGNOSTICS_MAX_CORRELATION_IDS,
  DIAGNOSTICS_MAX_GROUPS,
  DIAGNOSTICS_MAX_LINE_CHARS,
  DIAGNOSTICS_MAX_LINES,
  DIAGNOSTICS_MAX_RESULT_CHARS,
  DIAGNOSTICS_MAX_WINDOW_MS,
} from '../../../../src/change-requests/core/agent-interface/diagnostics.js';
import type { ActivityRecordRow } from '../../../../src/change-requests/core/domain/activity-record.js';
import type { CrSnapshot } from '../../../../src/change-requests/core/domain/snapshot.js';
import {
  registerActivityRecordRepository,
  resetActivityRecordRepository,
} from '../../../../src/change-requests/core/ports/ActivityRecordRepository.port.js';
import {
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import {
  registerCrSnapshotService,
  resetCrSnapshotService,
} from '../../../../src/change-requests/core/ports/CrSnapshotService.port.js';
import { getLogger } from '../../../../src/logger.js';
import { currentRunIds } from '../../../../src/run-context.js';
import { ChangeRequestNotFoundError } from '../../../../src/shared/core/domain/errors.js';
import type { CrProblem } from '../../../../src/shared/core/domain/problem.js';
import type { ChangeRequest } from '../../../../src/shared/core/domain/types.js';
import { FakeActivityRecordRepository } from '../../../../src/shared/core/ports/__fakes__/FakeActivityRecordRepository.js';
import { FakeChangeRequestService } from '../../../../src/shared/core/ports/__fakes__/FakeChangeRequestService.js';
import { FakeEventLogRepository } from '../../../../src/shared/core/ports/__fakes__/FakeEventLogRepository.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../../src/shared/core/ports/__fakes__/store.js';
import {
  registerEventLogRepository,
  resetEventLogRepository,
} from '../../../../src/shared/core/ports/EventLogRepository.port.js';

const CR = 'cr-diag-1';
const HOUR = 3_600_000;
const NOW = new Date('2026-10-15T12:00:00Z');
const now = (): Date => NOW;

let store: InMemoryStore;
let logs: FakeCrLogSource;
let seq = 0;
// The park the snapshot names; null: not parked (every case before cr-diagnosis-finds-the-cause).
let problem: Partial<CrProblem> | null = null;
let snapshotFails = false;
// The change request's current run the snapshot names; null: none (every record counts).
let currentRunId: string | null = null;

function cr(): void {
  store.changeRequests.set(CR, { id: CR } as unknown as ChangeRequest);
}

function record(
  correlationId: string | null,
  startedAt: Date | null,
  runId: string | null = null,
): string {
  seq += 1;
  const at = new Date(NOW.getTime() - 10 * HOUR + seq * 1000);
  const row: ActivityRecordRow = {
    id: `rec-${String(seq)}`,
    changeRequestId: CR,
    phaseId: null,
    activityType: 'developer',
    agentId: null,
    status: 'completed',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: null,
    correlationId,
    startedAt,
    completedAt: null,
    createdAt: at,
    updatedAt: at,
    runId,
  };
  store.activityRecords.set(row.id, row);
  return row.id;
}

function event(correlationId: string, occurredAt: Date): void {
  seq += 1;
  store.eventLog.push({
    id: `ev-${String(seq)}`,
    eventType: 'cr.state.changed',
    changeRequestId: CR,
    correlationId,
    occurredAt,
    entityType: 'change_request',
    entityId: CR,
    eventData: {},
    createdAt: occurredAt,
  });
}

function ago(ms: number): Date {
  return new Date(NOW.getTime() - ms);
}

beforeEach(() => {
  seq = 0;
  store = createInMemoryStore();
  logs = new FakeCrLogSource(30 * 24 * HOUR);
  registerChangeRequestService(new FakeChangeRequestService(store));
  registerActivityRecordRepository(new FakeActivityRecordRepository(store));
  registerEventLogRepository(new FakeEventLogRepository(store));
  registerCrLogSource(logs);
  problem = null;
  snapshotFails = false;
  currentRunId = null;
  registerCrSnapshotService({
    getSnapshot: () =>
      snapshotFails
        ? Promise.reject(new Error('no state projection'))
        : Promise.resolve({
            problem,
            currentRunId,
            runs: currentRunId === null ? [] : [{ id: currentRunId }],
          } as unknown as CrSnapshot),
  });
  cr();
});

afterEach(() => {
  resetChangeRequestService();
  resetActivityRecordRepository();
  resetEventLogRepository();
  resetCrLogSource();
  resetCrSnapshotService();
});

describe('crDiagnostics', () => {
  it('throws the typed not-found for a CR that does not exist', async () => {
    await expect(crDiagnostics('cr-missing', { now })).rejects.toBeInstanceOf(
      ChangeRequestNotFoundError,
    );
  });

  // 6.1 (_plans/failure-logging-and-diagnosis.md): no longer refused — the CR id and its
  // workflow id are matched, so the Temporal SDK's and server's lines are found without one.
  it('reads the lines naming the CR or its workflow id when it has no correlation ids', async () => {
    record(null, ago(HOUR));
    logs.add(CR, '{"level":"error","changeRequestId":"cr-diag-1","msg":"pino"}');
    logs.add(`cr-${CR}`, '{"level":"warn","wf-id":"cr-cr-diag-1","msg":"Blob data size"}');
    const result = await crDiagnostics(CR, { now });
    expect(result).toMatchObject({
      available: true,
      correlationIds: [],
      lines: [
        '{"level":"error","changeRequestId":"cr-diag-1","msg":"pino"}',
        '{"level":"warn","wf-id":"cr-cr-diag-1","msg":"Blob data size"}',
      ],
      truncated: false,
    });
    expect(logs.queries).toEqual([
      expect.objectContaining({ changeRequestId: CR, workflowId: `cr-${CR}`, correlationIds: [] }),
    ]);
  });

  it("resolves the distinct ids of the CR's records and of its events in the window", async () => {
    record('corr-worker-1', ago(2 * HOUR));
    record('corr-worker-1', ago(2 * HOUR));
    record('corr-worker-2', null);
    event('corr-api-1', ago(30 * 60_000));
    event('', ago(10 * 60_000));
    // Before the window (it starts at the earliest attempt, 2h ago): its id is not asked for.
    event('corr-api-old', ago(5 * HOUR));
    logs.add('corr-worker-1', 'worker line').add('corr-api-1', 'api line');

    const result = await crDiagnostics(CR, { now });

    expect(result.available).toBe(true);
    if (!result.available) return;
    expect(result.correlationIds).toEqual(['corr-worker-1', 'corr-worker-2', 'corr-api-1']);
    expect(result.lines).toEqual(['worker line', 'api line']);
    expect(logs.queries[0]?.correlationIds).toEqual(result.correlationIds);
  });

  it('defaults the window to the earliest attempt start, or an hour, whichever is longer', async () => {
    record('c1', ago(10 * 60_000));
    const short = await crDiagnostics(CR, { now });
    expect(short.available && short.from).toEqual(ago(HOUR));
    expect(short.available && short.to).toEqual(NOW);

    record('c2', ago(5 * HOUR));
    const long = await crDiagnostics(CR, { now });
    expect(long.available && long.from).toEqual(ago(5 * HOUR));
    expect(long.available && long.windowCappedBy).toBeNull();
  });

  it('reads the last sinceMinutes when asked', async () => {
    record('c1', ago(5 * HOUR));
    const result = await crDiagnostics(CR, { now, sinceMinutes: 15 });
    expect(result.available && result.from).toEqual(ago(15 * 60_000));
    expect(logs.queries[0]?.from).toEqual(ago(15 * 60_000));
  });

  it('caps the window at 24 hours, and says so', async () => {
    record('c1', ago(3 * 24 * HOUR));
    const result = await crDiagnostics(CR, { now });
    expect(result.available && result.from).toEqual(ago(DIAGNOSTICS_MAX_WINDOW_MS));
    expect(result.available && result.windowCappedBy).toBe('max_window');

    const asked = await crDiagnostics(CR, { now, sinceMinutes: 48 * 60 });
    expect(asked.available && asked.from).toEqual(ago(DIAGNOSTICS_MAX_WINDOW_MS));
  });

  it('caps the window at a retention shorter than 24 hours, and says so', async () => {
    logs.setRetentionMs(6 * HOUR);
    record('c1', ago(10 * HOUR));
    const result = await crDiagnostics(CR, { now });
    expect(result.available && result.from).toEqual(ago(6 * HOUR));
    expect(result.available && result.windowCappedBy).toBe('retention');
  });

  it('asks for the default limit, and never more than the cap', async () => {
    record('c1', ago(HOUR));
    await crDiagnostics(CR, { now });
    await crDiagnostics(CR, { now, limit: 10_000 });
    await crDiagnostics(CR, { now, limit: 0 });
    expect(logs.queries.map((q) => q.limit)).toEqual([
      DIAGNOSTICS_DEFAULT_LINES,
      DIAGNOSTICS_MAX_LINES,
      1,
    ]);
  });

  it("passes the store's truncated through", async () => {
    record('c1', ago(HOUR));
    logs.add('c1', 'a', 'b', 'c');
    const result = await crDiagnostics(CR, { now, limit: 2 });
    expect(result).toMatchObject({ available: true, lines: ['a', 'b'], truncated: true });

    const whole = await crDiagnostics(CR, { now, limit: 3 });
    expect(whole).toMatchObject({ available: true, lines: ['a', 'b', 'c'], truncated: false });
  });

  it("passes the store's unavailable through, with its reason", async () => {
    record('c1', ago(HOUR));
    logs.unavailable('LOKI_URL is not set');
    expect(await crDiagnostics(CR, { now })).toEqual({
      available: false,
      reason: 'LOKI_URL is not set',
    });
  });

  it('cuts a line over the size cap, and counts it', async () => {
    record('c1', ago(HOUR));
    logs.add('c1', 'x'.repeat(DIAGNOSTICS_MAX_LINE_CHARS + 50), 'short');
    const result = await crDiagnostics(CR, { now });
    expect(result.available).toBe(true);
    if (!result.available) return;
    expect(result.shortenedLines).toBe(1);
    // The `… [N more]` marker counts inside the cap.
    expect(result.lines[0]).toBe(`${'x'.repeat(DIAGNOSTICS_MAX_LINE_CHARS - 11)}… [61 more]`);
    expect(result.lines[0]).toHaveLength(DIAGNOSTICS_MAX_LINE_CHARS);
    expect(result.lines[1]).toBe('short');
  });

  it('keeps the newest correlation ids past the cap, and counts the rest', async () => {
    const extra = 5;
    for (let i = 0; i < DIAGNOSTICS_MAX_CORRELATION_IDS + extra; i++) {
      record(`c${String(i)}`, ago(HOUR));
    }
    const result = await crDiagnostics(CR, { now });
    expect(result.available).toBe(true);
    if (!result.available) return;
    expect(result.correlationIds).toHaveLength(DIAGNOSTICS_MAX_CORRELATION_IDS);
    expect(result.correlationIds[0]).toBe(`c${String(extra)}`);
    expect(result.correlationIdsOmitted).toBe(extra);
  });
});

function park(recordId: string, at: Date): void {
  problem = { kind: 'blocked', activityRecordId: recordId, at: at.toISOString() };
}

// _plans/cr-diagnosis-finds-the-cause.md, Phase 3: a parked change request is read around the
// attempt its park is about (3.1), that attempt's own lines at any level beside the warn and error
// lines (3.2), and every line read is grouped, newest group first (3.3).
describe('crDiagnostics, a parked attempt and its groups', () => {
  const MIN = 60_000;

  const invariant = (n: number): string =>
    JSON.stringify({
      time: new Date(NOW.getTime() - 40 * MIN + n * 1000).toISOString(),
      service: 'api',
      level: 'warn',
      msg: 'invariant.violation',
      changeRequestId: CR,
      invariant: 'legal-transition',
    });
  const worker = (msg: string, level: string, minute: number, extra: object = {}): string =>
    JSON.stringify({
      time: new Date(NOW.getTime() - (30 - minute) * MIN).toISOString(),
      service: 'worker',
      level,
      msg,
      correlationId: 'corr-dev',
      activityRecordId: 'rec-1',
      ...extra,
    });
  const RUN_START = worker('harness.run.start', 'info', 0);
  const RUN_END = worker('harness.run.end', 'info', 20, { stopReason: 'end_turn', numTurns: 61 });
  const FAILED = worker('executor.failed', 'error', 21, {
    err: {
      type: 'LeaseLostInterruptedError',
      message:
        'the run lost its session lease: session anchor write failed: new row violates check constraint "hosted_sessions_end_reason_known"',
    },
  });

  it('3.1: the window is the attempt’s start to the park, a minute either side', async () => {
    const id = record('corr-dev', ago(30 * MIN));
    park(id, ago(9 * MIN));
    const result = await crDiagnostics(CR, { now });
    expect(result).toMatchObject({
      available: true,
      from: new Date(ago(30 * MIN).getTime() - DIAGNOSTICS_ATTEMPT_MARGIN_MS),
      to: new Date(ago(9 * MIN).getTime() + DIAGNOSTICS_ATTEMPT_MARGIN_MS),
      windowCappedBy: null,
      attemptRecordId: id,
    });
    expect(logs.attemptQueries).toEqual([
      expect.objectContaining({
        changeRequestId: CR,
        workflowId: `cr-${CR}`,
        correlationIds: ['corr-dev'],
        limit: DIAGNOSTICS_GROUP_READ_LINES,
        attempt: { activityRecordId: id, correlationId: 'corr-dev' },
      }),
    ]);
    expect(logs.queries).toEqual([]);
  });

  it('3.1: a park a moment ago ends the window now; `sinceMinutes` still overrides', async () => {
    const id = record('corr-dev', ago(30 * MIN));
    park(id, ago(10_000));
    const recent = await crDiagnostics(CR, { now });
    expect(recent.available && recent.to).toEqual(NOW);

    const since = await crDiagnostics(CR, { now, sinceMinutes: 5 });
    expect(since).toMatchObject({ from: ago(5 * MIN), to: NOW, attemptRecordId: null });
    expect(logs.queries.at(-1)?.from).toEqual(ago(5 * MIN));
  });

  it('3.1: a long attempt is cut to 24 hours before its park', async () => {
    const id = record('corr-dev', ago(30 * HOUR));
    park(id, ago(2 * HOUR));
    const result = await crDiagnostics(CR, { now });
    const to = new Date(ago(2 * HOUR).getTime() + DIAGNOSTICS_ATTEMPT_MARGIN_MS);
    expect(result).toMatchObject({
      from: new Date(to.getTime() - DIAGNOSTICS_MAX_WINDOW_MS),
      to,
      windowCappedBy: 'max_window',
    });
  });

  it('3.1: not parked, a park naming no record, or a snapshot that cannot be read: the default window', async () => {
    const id = record('corr-dev', ago(10 * MIN));
    problem = { kind: 'failed', activityRecordId: null, at: ago(MIN).toISOString() };
    expect(await crDiagnostics(CR, { now })).toMatchObject({ from: ago(HOUR), to: NOW });
    problem = { kind: 'blocked', activityRecordId: null, at: ago(MIN).toISOString() };
    expect(await crDiagnostics(CR, { now })).toMatchObject({ from: ago(HOUR), to: NOW });
    park(id, ago(MIN));
    snapshotFails = true;
    expect(await crDiagnostics(CR, { now })).toMatchObject({
      from: ago(HOUR),
      to: NOW,
      attemptRecordId: null,
    });
    expect(logs.attemptQueries).toEqual([]);
  });

  // activity-data-model 5.1: the parked attempt is the current run's. A park naming an earlier
  // run's record (a stale park after a restart) never narrows the window to that attempt.
  it('a park naming an earlier run’s record: the default window, no attempt', async () => {
    currentRunId = 'run-2';
    const old = record('corr-old', ago(30 * MIN), 'run-1');
    park(old, ago(9 * MIN));
    expect(await crDiagnostics(CR, { now })).toMatchObject({
      from: ago(HOUR),
      to: NOW,
      attemptRecordId: null,
    });
    expect(logs.attemptQueries).toEqual([]);
  });

  it('in the current run, the park’s own record is the attempt, not a newer one', async () => {
    currentRunId = 'run-2';
    const parked = record('corr-dev', ago(30 * MIN), 'run-2');
    // A newer attempt of the same run, started after the park: the park still names its own.
    record('corr-newer', ago(5 * MIN), 'run-2');
    park(parked, ago(9 * MIN));
    expect(await crDiagnostics(CR, { now })).toMatchObject({
      from: new Date(ago(30 * MIN).getTime() - DIAGNOSTICS_ATTEMPT_MARGIN_MS),
      attemptRecordId: parked,
    });
  });

  // run-logging 8.6: a snapshot that cannot be read still returns `cr_logs` lines, says the
  // parked attempt could not be found, and logs the failure with its error in the CR's frame.
  it('a snapshot that cannot be read: the lines still come back, noted, and the failure logged', async () => {
    const id = record('corr-dev', ago(10 * MIN));
    park(id, ago(MIN));
    snapshotFails = true;
    const line = '{"level":"error","changeRequestId":"cr-diag-1","msg":"step.call.failed"}';
    logs.add(CR, line);
    const said: { fields: Record<string, unknown>; changeRequestId: unknown }[] = [];
    const warn = vi.spyOn(getLogger(), 'warn').mockImplementation(((
      fields: Record<string, unknown>,
      msg: string,
    ) => {
      if (msg === 'cr_logs.snapshot_unread')
        said.push({ fields, changeRequestId: currentRunIds().changeRequestId });
    }) as never);
    try {
      const result = await crDiagnostics(CR, { now });
      expect(result).toMatchObject({
        available: true,
        lines: [line],
        attemptRecordId: null,
        attemptUnread: true,
      });
    } finally {
      warn.mockRestore();
    }
    expect(said).toHaveLength(1);
    expect(said[0]?.changeRequestId).toBe(CR);
    expect(said[0]?.fields['err']).toBeInstanceOf(Error);
  });

  it('3.2: a source without `attemptLines` reads the warn and error lines in the attempt’s window', async () => {
    const id = record('corr-dev', ago(30 * MIN));
    park(id, ago(9 * MIN));
    logs.add('corr-dev', FAILED);
    const fake = logs;
    registerCrLogSource({
      lines: (query) => fake.lines(query),
      retentionMs: () => fake.retentionMs(),
    });
    const result = await crDiagnostics(CR, { now });
    expect(result).toMatchObject({ lines: [FAILED], attemptRecordId: id });
    expect(logs.queries[0]?.from).toEqual(
      new Date(ago(30 * MIN).getTime() - DIAGNOSTICS_ATTEMPT_MARGIN_MS),
    );
    expect(logs.queries[0]?.limit).toBe(DIAGNOSTICS_DEFAULT_LINES);
  });

  // The verification of Phase 3: CR-12's shape — hundreds of invariant repeats in the window, and
  // the worker's lifecycle lines, two of them at info.
  it('18.4: many older own info lines never crowd out the own warning that names the cause', async () => {
    const id = record('corr-dev', ago(30 * MIN));
    park(id, ago(8 * MIN));
    const chatter = Array.from({ length: 300 }, (_, n) =>
      worker('harness.run.tool', 'info', 0, { n }),
    );
    const invalid = worker('obligation_judge.reply.invalid', 'warn', 19, {
      evidence: 'I think the design meets the obligation.',
    });
    logs.addBelowWarn(id, ...chatter);
    logs.add('corr-dev', invalid, FAILED);

    const result = await crDiagnostics(CR, { now });
    expect(result.available).toBe(true);
    if (!result.available) return;
    expect(result.truncated).toBe(true);
    expect(result.lines).toHaveLength(DIAGNOSTICS_DEFAULT_LINES);
    expect(result.lines).toEqual(expect.arrayContaining([invalid, FAILED]));
    // Still in time order.
    expect(result.lines.indexOf(invalid)).toBeLessThan(result.lines.indexOf(FAILED));
  });

  it('400 invariant repeats and the worker lifecycle lines: the worker lines come back, the repeats as one group with its count', async () => {
    const id = record('corr-dev', ago(30 * MIN));
    park(id, ago(8 * MIN));
    logs.add(CR, ...Array.from({ length: 400 }, (_, n) => invariant(n)));
    logs.addBelowWarn(id, RUN_START, RUN_END);
    logs.add('corr-dev', FAILED);

    const result = await crDiagnostics(CR, { now });
    expect(result.available).toBe(true);
    if (!result.available) return;
    // `lines` holds `limit`: the attempt's own first, then the oldest of the rest, in order.
    expect(result.lines).toHaveLength(DIAGNOSTICS_DEFAULT_LINES);
    expect(result.truncated).toBe(true);
    expect(result.lines).toEqual(expect.arrayContaining([RUN_START, RUN_END, FAILED]));
    expect(result.lines.indexOf(RUN_START)).toBeLessThan(result.lines.indexOf(RUN_END));
    // Every line read is grouped: the repeats are one group of 400.
    expect(result.groups).toHaveLength(4);
    expect(result.groups.find((g) => g.message === 'invariant.violation')).toMatchObject({
      service: 'api',
      level: 'warn',
      count: 400,
      first: JSON.parse(invariant(0)).time as string,
      last: JSON.parse(invariant(399)).time as string,
      detail: 'invariant=legal-transition',
    });
    // Newest group first; the error's cause chain kept whole.
    expect(result.groups.map((g) => g.message)).toEqual([
      'executor.failed',
      'harness.run.end',
      'harness.run.start',
      'invariant.violation',
    ]);
    expect(result.groups[0]).toMatchObject({
      level: 'error',
      count: 1,
      errType: 'LeaseLostInterruptedError',
      errMessage:
        'the run lost its session lease: session anchor write failed: new row violates check constraint "hosted_sessions_end_reason_known"',
      sample: FAILED,
    });
    expect(result.groups[1]).toMatchObject({ level: 'info', count: 1 });
    expect(result.groups[1]?.detail).toContain('stopReason=end_turn');
    expect(result).toMatchObject({ groupsFolded: 0, groupsOmitted: 0 });
  });

  it('3.2: a line both reads find is returned once', async () => {
    const id = record('corr-dev', ago(30 * MIN));
    park(id, ago(8 * MIN));
    // Warn, and naming the attempt's correlation id: found by both queries.
    logs.add('corr-dev', FAILED);
    logs.addBelowWarn(id, RUN_END);
    const result = await crDiagnostics(CR, { now });
    expect(result).toMatchObject({ lines: [FAILED, RUN_END], truncated: false });
  });

  it('3.3: not parked, the lines read are grouped, newest first, and an SDK line for our attempt folded', async () => {
    record('c1', ago(HOUR));
    const ours = JSON.stringify({
      service: 'worker',
      level: 'warn',
      msg: 'activity.attempt.failed',
      activityType: 'executeActivityFn',
      attempt: 2,
      changeRequestId: CR,
      err: { type: 'ApplicationFailure', message: 'boom' },
    });
    const sdk = JSON.stringify({
      service: 'worker',
      level: 'warn',
      msg: 'Activity failed',
      workflowId: `cr-${CR}`,
      activityType: 'executeActivityFn',
      attempt: 2,
      err: { type: 'ApplicationFailure', message: 'boom' },
    });
    logs.add('c1', invariant(1), ours, sdk, invariant(2));
    const result = await crDiagnostics(CR, { now });
    expect(result).toMatchObject({
      lines: [invariant(1), ours, sdk, invariant(2)],
      groupsFolded: 1,
      groupsOmitted: 0,
      attemptRecordId: null,
    });
    expect(result.available && result.groups.map((g) => [g.message, g.count])).toEqual([
      ['invariant.violation', 2],
      ['activity.attempt.failed', 1],
    ]);
  });

  it('bounds the result: at most `limit` lines of bounded length, at most the group cap, each group bounded', async () => {
    const id = record('corr-dev', ago(30 * MIN));
    park(id, ago(8 * MIN));
    const long = (n: number): string =>
      JSON.stringify({
        level: 'error',
        service: 'worker',
        msg: `distinct ${String(n)}`,
        err: { type: 'Big', message: 'm'.repeat(10_000) },
        pad: 'p'.repeat(3000),
      });
    logs.add(
      'corr-dev',
      ...Array.from({ length: DIAGNOSTICS_GROUP_READ_LINES + 100 }, (_, n) => long(n)),
    );
    logs.addBelowWarn(id, ...Array.from({ length: 300 }, (_, n) => long(100_000 + n)));
    const limit = DIAGNOSTICS_MAX_LINES;
    const result = await crDiagnostics(CR, { now, limit });
    expect(result.available).toBe(true);
    if (!result.available) return;
    // The size budget (cr-assist-tool-limits 2.3): the cut lines that fit, the rest said, and the
    // window's start to page every line from.
    const shown = Math.floor(DIAGNOSTICS_MAX_RESULT_CHARS / (result.lines[0] ?? '').length);
    expect(result.lines).toHaveLength(shown);
    expect(result.lines.join('').length).toBeLessThanOrEqual(DIAGNOSTICS_MAX_RESULT_CHARS);
    expect(result.overBudget).toBe(limit - shown);
    expect(result.next).toEqual({ at: `${String(result.from.getTime())}000000`, skip: 0 });
    expect(result.paged).toBe(false);
    expect(result.truncated).toBe(true);
    expect(result.shortenedLines).toBe(shown);
    expect(result.groups).toHaveLength(DIAGNOSTICS_MAX_GROUPS);
    // Each read stops at DIAGNOSTICS_GROUP_READ_LINES: the attempt's own read (its correlation id
    // names the 2100 warn lines too) is the same 2000 lines, so 2000 distinct groups were read.
    expect(result.groupsOmitted).toBe(DIAGNOSTICS_GROUP_READ_LINES - DIAGNOSTICS_MAX_GROUPS);
    for (const g of result.groups) {
      expect(g.errMessage?.length).toBeLessThanOrEqual(4000 + 20);
      expect(g.sample.length).toBeLessThanOrEqual(500 + 20);
    }
    // The whole result, serialized: the lines' budget plus the groups' bound.
    const lineBound = DIAGNOSTICS_MAX_RESULT_CHARS + shown * 40;
    const groupBound = DIAGNOSTICS_MAX_GROUPS * (4000 + 500 + 1000);
    expect(JSON.stringify(result).length).toBeLessThan(lineBound + groupBound + 10_000);
  });
});

// _plans/run-logging/run-logging-and-error-handling.md, 1.3: `level` and `narrative` read the
// run's story through the source's `narrativeLines`; the defaults are the read as it was.
describe('crDiagnostics, level and narrative', () => {
  const WARN = '{"level":"warn","changeRequestId":"cr-diag-1","msg":"step.call.failed"}';
  const INFO = '{"level":"info","changeRequestId":"cr-diag-1","msg":"step.entered"}';
  const AUDIT =
    '{"level":"info","kind":"audit","subject":{"changeRequestId":"cr-diag-1"},"msg":"audit gate.decided"}';

  beforeEach(() => {
    record('corr-1', ago(HOUR));
    logs.add(CR, WARN).addBelowWarn(CR, INFO).addAudit(CR, AUDIT);
  });

  it('the defaults (warn, no audit lines) are today’s read: `lines`, never `narrativeLines`', async () => {
    const result = await crDiagnostics(CR, { now });
    expect(result).toMatchObject({ available: true, lines: [WARN] });
    expect(logs.queries).toHaveLength(1);
    expect(logs.narrativeQueries).toEqual([]);
  });

  it('`level: info` reads the narrative: info lines too, no audit lines, over the same window and ids', async () => {
    const result = await crDiagnostics(CR, { now, level: 'info' });
    expect(result).toMatchObject({ available: true, lines: [WARN, INFO] });
    expect(logs.queries).toEqual([]);
    expect(logs.narrativeQueries).toEqual([
      expect.objectContaining({
        changeRequestId: CR,
        workflowId: `cr-${CR}`,
        correlationIds: ['corr-1'],
        from: ago(HOUR),
        to: NOW,
        level: 'info',
        narrative: false,
        limit: DIAGNOSTICS_GROUP_READ_LINES,
      }),
    ]);
  });

  it('`narrative: true` merges the audit lines in by time; `level: debug` reads every line', async () => {
    const result = await crDiagnostics(CR, { now, level: 'debug', narrative: true });
    expect(result).toMatchObject({ available: true, lines: [WARN, INFO, AUDIT] });
    expect(logs.narrativeQueries[0]).toMatchObject({ level: 'debug', narrative: true });
  });

  it('a parked change request asked for its story reads `narrativeLines` over the attempt’s window', async () => {
    const id = record('corr-dev', ago(30 * 60_000));
    park(id, ago(9 * 60_000));
    const result = await crDiagnostics(CR, { now, level: 'info' });
    expect(result).toMatchObject({ available: true, attemptRecordId: id });
    expect(logs.attemptQueries).toEqual([]);
    expect(logs.narrativeQueries[0]).toMatchObject({
      from: ago(31 * 60_000),
      to: ago(8 * 60_000),
      level: 'info',
    });
  });

  it('a source without `narrativeLines` reads the warn and error lines', async () => {
    registerCrLogSource({
      lines: (q) => logs.lines(q),
      retentionMs: () => logs.retentionMs(),
    });
    const result = await crDiagnostics(CR, { now, level: 'debug', narrative: true });
    expect(result).toMatchObject({ available: true, lines: [WARN] });
  });
});

// One line of the paged reads below (cr-assist-tool-limits 2.3).
const line = (n: number, level = 'info', pad = 0): string =>
  JSON.stringify({ level, changeRequestId: CR, msg: `line ${String(n)}`, pad: 'p'.repeat(pad) });

// Every page from the window's start (or `after`), until `next` is null.
async function readAll(
  options: Parameters<typeof crDiagnostics>[1],
): Promise<{ lines: string[]; pages: number[] }> {
  const lines: string[] = [];
  const pages: number[] = [];
  let after = options?.after ?? { at: '0', skip: 0 };
  for (let guard = 0; guard < 100; guard += 1) {
    const read = await crDiagnostics(CR, { ...options, now, after });
    if (!read.available) throw new Error(read.reason);
    expect(read.paged).toBe(true);
    lines.push(...read.lines);
    pages.push(read.lines.length);
    if (read.next === null) return { lines, pages };
    after = read.next;
  }
  throw new Error('never ended');
}

// _plans/cr-assist-tool-limits.md, 2.3: `after` and `activityRecordId` page through the source's
// `pageLines` in time order, with no priority sort; every page stops at the size budget; the pages
// put together lose no line and repeat none.
describe('crDiagnostics, paged (cr-assist-tool-limits 2.3)', () => {
  beforeEach(() => {
    cr();
  });

  it('lines sharing a timestamp: ordered by text, ranked, none lost or repeated across pages', async () => {
    const at = 1_700_000_000_000_000_000n;
    const lines = ['e', 'b', 'd', 'a', 'c'].map((m) =>
      JSON.stringify({ level: 'warn', changeRequestId: CR, msg: m }),
    );
    for (const l of lines) logs.addAt(CR, at, l);
    logs.addAt(CR, at + 1n, line(99, 'warn'));
    const { lines: read, pages } = await readAll({ limit: 2 });
    expect(read).toEqual([...lines.toSorted((a, b) => a.localeCompare(b)), line(99, 'warn')]);
    expect(pages).toEqual([2, 2, 2]);
    expect(new Set(read).size).toBe(read.length);
  });

  it('more than one source page: each page at most `limit`, `next` the last line’s cursor', async () => {
    logs.addBelowWarn(CR, ...Array.from({ length: 7 }, (_, n) => line(n)));
    const first = await crDiagnostics(CR, {
      now,
      limit: 3,
      level: 'info',
      after: { at: '0', skip: 0 },
    });
    if (!first.available) throw new Error('unavailable');
    expect(first.lines).toEqual([line(0), line(1), line(2)]);
    expect(first.next).toEqual({ at: '3', skip: 1 });
    expect(first.truncated).toBe(true);
    const all = await readAll({ limit: 3, level: 'info' });
    expect(all.lines).toEqual(Array.from({ length: 7 }, (_, n) => line(n)));
    expect(all.pages).toEqual([3, 3, 1]);
    // In time order through `pageLines`, from the cursor: no narrative or attempt read.
    expect(logs.pageQueries[0]).toMatchObject({
      level: 'info',
      after: { at: '0', skip: 0 },
      attempt: null,
    });
    expect(logs.narrativeQueries).toEqual([]);
  });

  it('a late error stays in its place in time: no priority sort, found on the last page', async () => {
    logs.addBelowWarn(CR, ...Array.from({ length: 30 }, (_, n) => line(n)));
    const error = line(30, 'error');
    logs.add(CR, error);
    const all = await readAll({ limit: 10, level: 'info' });
    expect(all.lines.at(-1)).toBe(error);
    expect(all.lines.indexOf(error)).toBe(30);
    expect(all.pages).toEqual([10, 10, 10, 1]);
  });

  it('an oversized line is cut and counted; the size budget ends a page early and nothing is lost', async () => {
    logs.addBelowWarn(CR, ...Array.from({ length: 50 }, (_, n) => line(n, 'info', 5000)));
    const first = await crDiagnostics(CR, {
      now,
      limit: 100,
      level: 'info',
      after: { at: '0', skip: 0 },
    });
    if (!first.available) throw new Error('unavailable');
    const perPage = Math.floor(DIAGNOSTICS_MAX_RESULT_CHARS / (first.lines[0] ?? '').length);
    expect(first.lines).toHaveLength(perPage);
    expect(first.shortenedLines).toBe(perPage);
    expect(first.overBudget).toBe(50 - perPage);
    expect(first.lines.join('').length).toBeLessThanOrEqual(DIAGNOSTICS_MAX_RESULT_CHARS);
    const all = await readAll({ limit: 100, level: 'info' });
    expect(all.lines).toHaveLength(50);
    expect(all.lines.map((l) => /line (\d+)/.exec(l)?.[1])).toEqual(
      Array.from({ length: 50 }, (_, n) => String(n)),
    );
  });

  it('an old attempt by `activityRecordId`: its own ids only, over its own window', async () => {
    const started = ago(5 * HOUR);
    const old = record('corr-old', started);
    const row = store.activityRecords.get(old);
    if (row === undefined) throw new Error('no record');
    store.activityRecords.set(old, { ...row, completedAt: ago(4 * HOUR) });
    record('corr-new', ago(HOUR));
    logs.addBelowWarn('corr-old', line(1), line(2));
    logs.addBelowWarn(old, line(3));
    logs.addBelowWarn('corr-new', line(4));
    logs.add(CR, line(5, 'warn'));
    const read = await crDiagnostics(CR, { now, level: 'info', activityRecordId: old });
    if (!read.available) throw new Error('unavailable');
    expect(read.lines).toEqual([line(1), line(2), line(3)]);
    expect(read.attemptRecordId).toBe(old);
    expect(read.next).toBeNull();
    expect(logs.pageQueries[0]).toMatchObject({
      attempt: { activityRecordId: old, correlationId: 'corr-old' },
      after: null,
      from: new Date(started.getTime() - DIAGNOSTICS_ATTEMPT_MARGIN_MS),
      to: new Date(ago(4 * HOUR).getTime() + DIAGNOSTICS_ATTEMPT_MARGIN_MS),
    });
  });

  it('an attempt that is not the change request’s: not found', async () => {
    await expect(
      crDiagnostics(CR, { now, activityRecordId: 'rec-nowhere' }),
    ).rejects.toBeInstanceOf(CrLogAttemptNotFoundError);
  });

  it('the default read is unchanged: no paged read, `next` null under the budget', async () => {
    logs.add(CR, line(1, 'warn'));
    const read = await crDiagnostics(CR, { now });
    if (!read.available) throw new Error('unavailable');
    expect(read.paged).toBe(false);
    expect(read.next).toBeNull();
    expect(read.overBudget).toBe(0);
    expect(logs.pageQueries).toEqual([]);
  });
});
