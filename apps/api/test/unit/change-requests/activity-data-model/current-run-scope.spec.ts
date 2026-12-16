// The current run's records, legacy-tolerant (_plans/activity-data-model.md 5.1): the one rule
// (`run-history-scope.ts`) and the port readers that go through it — the review protocol's gate
// history (`reviewProtocolPorts`, what a submit's protocol state and the context gatherer read)
// and a run's own record (`runFactsOf`). A two-run fixture: the old run never answers; a same-run
// redo: every record of the run is still there for the acceptance rule to choose from. A stranded
// reset's draft (runs, none current): no run answers, only the unplaced; a CR that never had a run
// keeps every record.

import { afterEach, describe, expect, it } from 'vitest';

import type { ActivityRecordRow } from '../../../../src/change-requests/core/domain/activity-record.js';
import type { CrRun } from '../../../../src/change-requests/core/domain/run-history.js';
import {
  currentRunRecordsOf,
  currentRunRecordWhere,
  currentRunScope,
  filterCurrentRun,
  inCurrentRun,
  runScopeOf,
} from '../../../../src/change-requests/core/domain/run-history-scope.js';
import {
  registerActivityRecordRepository,
  resetActivityRecordRepository,
} from '../../../../src/change-requests/core/ports/ActivityRecordRepository.port.js';
import {
  registerReviewFollowUps,
  resetReviewFollowUps,
} from '../../../../src/change-requests/core/ports/ReviewFollowUps.port.js';
import {
  registerRunHistory,
  resetRunHistory,
} from '../../../../src/change-requests/core/ports/RunHistory.port.js';
import { DesignCorrectionRefusedError } from '../../../../src/change-requests/core/review-protocol/design-correction.js';
import {
  reviewProtocolPorts,
  runFactsOf,
} from '../../../../src/change-requests/core/review-protocol/engine-ports.js';
import {
  seedFakeRun,
  setFakeCurrentRun,
} from '../../../../src/shared/core/ports/__fakes__/fake-cr-runs.js';
import { storeRuns } from '../../../_helpers/store-runs.js';

const CR = 'cr-1';

function run(id: string, number: number, current: boolean): CrRun {
  return {
    id,
    changeRequestId: CR,
    number,
    reason: number === 1 ? 'start' : 'restart',
    redoRequestId: null,
    startedAt: new Date(number * 1000),
    startedBy: null,
    endedAt: current ? null : new Date(number * 1000 + 500),
    endReason: current ? null : 'restarted',
    source: 'workflow',
  };
}

function record(id: string, runId: string | null, over: Partial<ActivityRecordRow> = {}) {
  const at = new Date(Number(id.replaceAll(/\D/g, '') || '0') * 1000);
  return {
    id,
    changeRequestId: CR,
    phaseId: null,
    activityType: 'solution_architect',
    agentId: null,
    status: 'success',
    attemptNumber: 1,
    maxAttempts: 1,
    inputData: { stepKey: 'default-cr-2--solution_architect/cycle-1' },
    outputData: { v: id },
    errorMessage: null,
    correlationId: null,
    runId,
    startedAt: at,
    completedAt: at,
    createdAt: at,
    updatedAt: at,
    ...over,
  } satisfies ActivityRecordRow;
}

// The intake (outside runs), run 1's design, run 2's design and its newer unaccepted redo.
const ROWS = [
  record('intake0', null, { activityType: 'request_intake' }),
  record('old1', 'run-1'),
  record('cur2', 'run-2'),
  record('redo3', 'run-2', { status: 'failed' }),
];

function wire(
  currentRunId: string | null,
  rows: ActivityRecordRow[] = ROWS,
  runs: 'two' | 'none' = 'two',
): void {
  const history = storeRuns();
  if (runs === 'two') {
    seedFakeRun(history.memory, run('run-1', 1, currentRunId === 'run-1'));
    seedFakeRun(history.memory, run('run-2', 2, currentRunId === 'run-2'));
  }
  if (currentRunId !== null) setFakeCurrentRun(history.memory, CR, currentRunId);
  registerRunHistory(history.history);
  registerActivityRecordRepository({
    listForChangeRequest: () => Promise.resolve(rows),
    insertMany: () => Promise.reject(new Error('read-only')),
  });
}

afterEach(() => {
  resetRunHistory();
  resetActivityRecordRepository();
  resetReviewFollowUps();
});

const ids = (rows: readonly { id: string }[]) => rows.map((row) => row.id);

describe('the current-run rule', () => {
  it('keeps the current run and the unplaced, drops another run', () => {
    expect(inCurrentRun('run-2', 'run-2', true)).toBe(true);
    expect(inCurrentRun(null, 'run-2', true)).toBe(true);
    expect(inCurrentRun(undefined, 'run-2', true)).toBe(true);
    expect(inCurrentRun('run-1', 'run-2', true)).toBe(false);
  });

  it('a CR that never had a run keeps every record', () => {
    expect(inCurrentRun('run-1', null, false)).toBe(true);
    expect(ids(filterCurrentRun(ROWS, runScopeOf(null, false)))).toEqual(ids(ROWS));
  });

  it('a stranded reset’s draft (runs, none current): only the records with no run', () => {
    expect(inCurrentRun('run-1', null, true)).toBe(false);
    expect(inCurrentRun(null, null, true)).toBe(true);
    expect(ids(filterCurrentRun(ROWS, runScopeOf(null, true)))).toEqual(['intake0']);
  });

  it('as a where clause: nothing without runs, run NULL with none current, else run NULL or current', () => {
    expect(currentRunRecordWhere(null, false)).toEqual({});
    expect(currentRunRecordWhere(null, true)).toEqual({ AND: [{ runId: null }] });
    expect(currentRunRecordWhere('run-2', true)).toEqual({
      AND: [{ OR: [{ runId: null }, { runId: 'run-2' }] }],
    });
  });
});

describe('currentRunRecordsOf', () => {
  it('two runs: the old run is never listed; the intake and the current run are', async () => {
    wire('run-2');
    expect(ids(await currentRunRecordsOf(CR))).toEqual(['intake0', 'cur2', 'redo3']);
  });

  it('same run, redone: the accepted record and the newer unaccepted one are both there', async () => {
    wire('run-2');
    const rows = await currentRunRecordsOf(CR);
    expect(rows.find((row) => row.id === 'cur2')?.status).toBe('success');
    expect(rows.find((row) => row.id === 'redo3')?.status).toBe('failed');
  });

  it('legacy-tolerant: never a run, or no run history wired, lists every record', async () => {
    wire(null, ROWS, 'none');
    expect(ids(await currentRunRecordsOf(CR))).toEqual(ids(ROWS));
    resetRunHistory();
    expect(ids(await currentRunRecordsOf(CR))).toEqual(ids(ROWS));
  });

  it('a stranded reset’s draft: neither old run answers, the intake does', async () => {
    wire(null);
    expect(ids(await currentRunRecordsOf(CR))).toEqual(['intake0']);
    const scope = await currentRunScope(storeRuns().history, CR);
    expect(scope.hasRuns).toBe(false);
  });
});

describe('the review protocol reads the current run', () => {
  it("the gate history port lists the current run's records only", async () => {
    wire('run-2');
    registerReviewFollowUps({} as never);
    const ports = reviewProtocolPorts().reviewProtocol;
    if (ports === undefined) throw new Error('ports unwired');
    expect(ids(await ports.history.listForChangeRequest(CR))).toEqual(['intake0', 'cur2', 'redo3']);
  });

  it("a run's own record placed in an earlier run is refused as not this run's", async () => {
    wire('run-2');
    await expect(runFactsOf(CR, 'old1')).rejects.toBeInstanceOf(DesignCorrectionRefusedError);
    await expect(runFactsOf(CR, 'cur2')).resolves.toEqual({ revise: false });
  });
});
