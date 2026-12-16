// Baseline (_plans/cr-diagnosis-finds-the-cause.md, 0.3): every field `cr_logs` returns, by name
// and meaning, for a fixed fake log store and a change request that is not parked — as it reads
// before Phase 3. `cr_logs` is read by `answer_cr_now`, `answer_cr_errors` and the conversation
// purposes that offer it to agents, so Phase 3 only adds fields beside these: each case here
// matches the fields it names and lets new ones ride along.

import { crLogsResultSchema } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { FakeCrLogSource } from '../../../../src/change-requests/core/agent-interface/__fakes__/FakeCrLogSource.js';
import {
  registerCrLogSource,
  resetCrLogSource,
} from '../../../../src/change-requests/core/agent-interface/CrLogSource.port.js';
import { DIAGNOSTICS_MAX_LINE_CHARS } from '../../../../src/change-requests/core/agent-interface/diagnostics.js';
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
import { crLogs } from '../../../../src/change-requests/features/agent-interface/read-tools.js';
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

const CR = '6f1d2c3b-4a5e-4f60-8a71-b2c3d4e5f607';
const HOUR = 3_600_000;
const CALLER = { actorId: 'ops', roles: [] } as never;
const WARN = '{"level":"warn","service":"api","correlationId":"corr-a","msg":"slow"}';
const ERROR = '{"level":"error","service":"worker","correlationId":"corr-a","msg":"failed"}';

let store: InMemoryStore;
let logs: FakeCrLogSource;

function record(correlationId: string | null, startedAt: Date): void {
  const row: ActivityRecordRow = {
    id: `rec-${String(store.activityRecords.size + 1)}`,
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
    createdAt: startedAt,
    updatedAt: startedAt,
  };
  store.activityRecords.set(row.id, row);
}

beforeEach(() => {
  store = createInMemoryStore();
  logs = new FakeCrLogSource(30 * 24 * HOUR);
  store.changeRequests.set(CR, { id: CR } as unknown as ChangeRequest);
  registerChangeRequestService(new FakeChangeRequestService(store));
  registerActivityRecordRepository(new FakeActivityRecordRepository(store));
  registerEventLogRepository(new FakeEventLogRepository(store));
  registerCrLogSource(logs);
  // Not parked: the window is today's default.
  registerCrSnapshotService({
    getSnapshot: () => Promise.resolve({ problem: null } as unknown as CrSnapshot),
  });
});

afterEach(() => {
  resetChangeRequestService();
  resetActivityRecordRepository();
  resetEventLogRepository();
  resetCrLogSource();
  resetCrSnapshotService();
});

function windowOf(result: { from: string | null; to: string | null }): number {
  return Date.parse(result.to ?? '') - Date.parse(result.from ?? '');
}

describe('cr_logs, baseline', () => {
  it('ok: every field, by name and meaning', async () => {
    record('corr-a', new Date(Date.now() - 10 * 60_000));
    logs.add('corr-a', WARN, ERROR);
    const result = await crLogs(CALLER, { changeRequestId: CR, limit: 200 });
    expect(crLogsResultSchema.parse(result)).toBeTruthy();
    expect(result).toMatchObject({
      says: expect.stringMatching(
        /^2 warn or error lines matching the change request, its workflow or 1 correlation id, \S+ to \S+\.$/,
      ) as unknown,
      changeRequestId: CR,
      status: 'ok',
      reason: null,
      correlationIds: ['corr-a'],
      correlationIdsOmitted: 0,
      windowCappedBy: null,
      lines: [WARN, ERROR],
      shortenedLines: 0,
    });
    // No sinceMinutes and an attempt 10 minutes ago: the last hour, ending now, as ISO strings.
    expect(windowOf(result)).toBe(HOUR);
    expect(result.from).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  });

  it('truncated: more matched than `limit`, the first `limit` returned, and said', async () => {
    record('corr-a', new Date(Date.now() - 10 * 60_000));
    logs.add('corr-a', WARN, ERROR, WARN);
    const result = await crLogs(CALLER, { changeRequestId: CR, limit: 2 });
    expect(result).toMatchObject({ status: 'truncated', reason: null, lines: [WARN, ERROR] });
    expect(result.says).toMatch(/ More matched; the first 2 are returned\.$/);
  });

  // Not a baseline case: a parked attempt's read keeps the attempt's own lines first, so the
  // truncation sentence says that instead of "the first N" (cr-diagnosis-finds-the-cause 3.2).
  it('truncated while parked: the attempt’s own lines kept first, and said so', async () => {
    record('corr-a', new Date(Date.now() - 10 * 60_000));
    const parked = [...store.activityRecords.values()][0];
    registerCrSnapshotService({
      getSnapshot: () =>
        Promise.resolve({
          problem: { kind: 'blocked', activityRecordId: parked?.id, at: new Date().toISOString() },
          currentRunId: null,
          runs: [],
        } as unknown as CrSnapshot),
    });
    logs.add('corr-a', WARN, ERROR, WARN);
    const result = await crLogs(CALLER, { changeRequestId: CR, limit: 2 });
    expect(result.attemptRecordId).toBe(parked?.id);
    expect(result.status).toBe('truncated');
    expect(result.says).toMatch(/ More matched; 2 are returned, the attempt's own first\.$/);
  });

  it('unavailable: its reason, every other field empty', async () => {
    record('corr-a', new Date());
    logs.unavailable('LOKI_URL is not set');
    expect(await crLogs(CALLER, { changeRequestId: CR, limit: 200 })).toMatchObject({
      says: 'Its logs could not be read: LOKI_URL is not set.',
      changeRequestId: CR,
      status: 'unavailable',
      reason: 'LOKI_URL is not set',
      correlationIds: [],
      correlationIdsOmitted: 0,
      from: null,
      to: null,
      windowCappedBy: null,
      lines: [],
      shortenedLines: 0,
    });
  });

  it('sinceMinutes, the caps and a long line: the window, windowCappedBy and shortenedLines', async () => {
    record('corr-a', new Date(Date.now() - 3 * 24 * HOUR));
    logs.add('corr-a', 'x'.repeat(DIAGNOSTICS_MAX_LINE_CHARS + 5));
    const capped = await crLogs(CALLER, { changeRequestId: CR, limit: 200 });
    expect(capped).toMatchObject({ windowCappedBy: 'max_window', shortenedLines: 1 });
    expect(windowOf(capped)).toBe(24 * HOUR);
    expect(capped.says).toMatch(/ The window was cut by the 24-hour cap\.$/);
    // Cut to the cap, the `… [N more]` marker counted in it (_plans/one-citation-reader-and-shared-helpers.md 5.1).
    expect(capped.lines[0]).toBe(`${'x'.repeat(DIAGNOSTICS_MAX_LINE_CHARS - 11)}… [16 more]`);

    const since = await crLogs(CALLER, { changeRequestId: CR, sinceMinutes: 15, limit: 200 });
    expect(windowOf(since)).toBe(15 * 60_000);
    expect(since.windowCappedBy).toBeNull();

    logs.setRetentionMs(6 * HOUR);
    const kept = await crLogs(CALLER, { changeRequestId: CR, limit: 200 });
    expect(kept.windowCappedBy).toBe('retention');
    expect(kept.says).toMatch(/ The window was cut by the log store’s retention\.$/);
  });
});
