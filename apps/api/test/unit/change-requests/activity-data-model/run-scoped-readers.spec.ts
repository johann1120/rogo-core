// _plans/activity-data-model.md 5.1, readers.md §8 and §13 on their pure parts and fakes. Every
// fixture has run 1 (ended) and run 2 (current): the timing table (every run) shows both, grouped
// and headed by run, never merged; `groupedByRun` keeps each run's own order; the fake step-ins
// keep the current run's rows (as their Prisma adapter), a row with no run included; asks are
// the change request's, every run's (B-23).

import { describe, expect, it } from 'vitest';

import {
  groupedByRun,
  runNumbersOf,
} from '../../../../src/change-requests/core/domain/run-numbers.js';
import type { FakeRecordRuns } from '../../../../src/change-requests/core/ports/__fakes__/fake-record-runs.js';
import {
  buildTimingReport,
  renderTiming,
  type TimingRecordSource,
} from '../../../../src/change-requests/core/timing/timing-report.js';
import { TestPersonAsks } from '../../../_helpers/store-asks.js';
import { TestStepIns } from '../../../_helpers/store-records.js';
import { EVERYONE } from '../../../_helpers/tool-call.js';

const CR = 'cr-1';
const at = (iso: string): Date => new Date(`2026-11-01T${iso}Z`);

// Records r-old* in run-1, r-new* in run-2 (current), r-legacy* in none.
const RUNS: FakeRecordRuns = {
  currentRunId: () => 'run-2',
  runOf: runOfRecord,
};

function runOfRecord(id: string): string | null {
  if (id.startsWith('r-old')) return 'run-1';
  if (id.startsWith('r-new')) return 'run-2';
  return null;
}

// One earlier run's carried-on steer.
async function stepInsWithEarlierCarryOn(): Promise<TestStepIns> {
  const port = new TestStepIns(undefined, { runs: RUNS });
  await port.create({
    changeRequestId: CR,
    activityRecordId: 'r-old-1',
    stepKey: 'dev/cycle-1',
    phaseId: null,
    mode: 'steer',
    requestedBy: 'person',
    conversationId: null,
    outcome: 'carried_on',
  });
  return port;
}

function timingRecord(over: Partial<TimingRecordSource>): TimingRecordSource {
  return {
    id: 'r',
    activityType: 'developer',
    phaseId: null,
    status: 'success',
    attemptNumber: 1,
    inputData: { stepKey: 'dev--developer/cycle-1' },
    outputData: null,
    errorMessage: null,
    submitAttempts: null,
    lastRejection: null,
    submitRejections: null,
    sessionPath: null,
    timing: null,
    trigger: null,
    deploySha: null,
    captureReadyAt: null,
    startedAt: at('10:00:00'),
    completedAt: at('10:05:00'),
    agentId: null,
    agent: null,
    ...over,
  };
}

function timingOf(records: TimingRecordSource[]) {
  return buildTimingReport({
    cr: { id: CR, crNumber: 12, title: 'two runs', status: 'implementation' },
    records,
    phases: [],
    turns: [],
    sessions: [],
    ownRequests: [],
    routeRequests: [],
    panelAgents: new Map(),
    toolStats: new Map(),
    lastRejections: new Map(),
  });
}

describe('run numbers — every-run readers group by run', () => {
  it('labels each record with its run’s number, none outside runs', () => {
    const runOf = runNumbersOf([
      { id: 'run-1', number: 1 },
      { id: 'run-2', number: 2 },
    ]);
    expect([runOf('run-2'), runOf('run-1'), runOf(null), runOf('gone')]).toEqual([
      2,
      1,
      null,
      null,
    ]);
  });

  it('groups by run, outside runs first, each run in the order it was read', () => {
    const rows = [
      { id: 'b2', run: 2 },
      { id: 'a1', run: 1 },
      { id: 'intake', run: null },
      { id: 'c2', run: 2 },
      { id: 'd1', run: 1 },
    ];
    expect(groupedByRun(rows, (r) => r.run).map((r) => r.id)).toEqual([
      'intake',
      'a1',
      'd1',
      'b2',
      'c2',
    ]);
  });
});

describe('timing (§8) — every run, grouped and labelled', () => {
  it('keeps both runs’ rows, each with its run, and heads each run in the table', () => {
    const report = timingOf([
      timingRecord({ id: 'r-old', activityType: 'solution_architect', run: 1 }),
      timingRecord({ id: 'r-new', activityType: 'solution_architect', run: 2 }),
    ]);
    expect(report.rows.map((r) => [r.activityType, r.run])).toEqual([
      ['solution_architect', 1],
      ['solution_architect', 2],
    ]);
    const lines = renderTiming(report).split('\n');
    const run1 = lines.indexOf('run 1');
    const run2 = lines.indexOf('run 2');
    expect(run1).toBeGreaterThan(0);
    expect(run2).toBeGreaterThan(run1);
    expect(lines.slice(run1 + 1, run2).some((l) => l.startsWith('solution_architect'))).toBe(true);
  });

  it('one run reads as it always did: no run heading', () => {
    const report = timingOf([timingRecord({ id: 'r-new', run: 2 })]);
    expect(renderTiming(report).split('\n')).not.toContain('run 2');
  });
});

describe('step-ins (§13) — the current run’s, on the fake', () => {
  it('an earlier run’s carried-on steer is neither unclaimed nor claimed by the current run', async () => {
    const port = await stepInsWithEarlierCarryOn();
    expect(await port.unclaimedCarriedOn(CR)).toEqual([]);
    expect(await port.claimCarriedOn(CR, 'dev', 'r-new-2')).toBeNull();
    expect(await port.listOpenBy('person', EVERYONE)).toEqual([]);
    // Every run's step-ins stay listed (the page's history; holds and continuations match ids).
    expect(await port.listForChangeRequest(CR)).toHaveLength(1);
  });

  it('the current run’s pending steer is the open steer and the slot’s', async () => {
    const port = new TestStepIns(undefined, { runs: RUNS });
    const old = await port.create({
      changeRequestId: CR,
      activityRecordId: 'r-old-1',
      stepKey: 'dev/cycle-1',
      phaseId: null,
      mode: 'steer',
      requestedBy: 'person',
      conversationId: null,
      outcome: 'carried_on',
    });
    const now = await port.create({
      changeRequestId: CR,
      activityRecordId: 'r-new-1',
      stepKey: 'dev/cycle-1',
      phaseId: null,
      mode: 'steer',
      requestedBy: 'person',
      conversationId: null,
      outcome: 'pending',
    });
    expect((await port.openSteerOf(CR))?.id).toBe(now.id);
    expect((await port.pendingOfSlot(CR, 'dev/cycle-1')).map((s) => s.id)).toEqual([now.id]);
    expect((await port.listOpenBy('person', EVERYONE)).map((s) => s.id)).toEqual([now.id]);
    expect(old.id).not.toBe(now.id);
  });
});

describe('person asks (§13) — every run’s, on the fake (B-23)', () => {
  it('lists every ask of the change request, an earlier run’s and one with no run included', async () => {
    const store = new TestPersonAsks();
    const ask = (activityRecordId: string) =>
      store.create({
        changeRequestId: CR,
        phaseId: null,
        activityType: 'solution_architect',
        stepKey: 'design/cycle-1',
        activityRecordId,
        state: 'asked',
        sessionKey: null,
        items: [],
        judge: { status: 'judged', tries: 1, verdicts: [] },
      } as never);
    const old = await ask('r-old-1');
    const now = await ask('r-new-1');
    const legacy = await ask('r-legacy-1');

    expect((await store.listForChangeRequest(CR)).map((a) => a.id)).toEqual([
      old.id,
      now.id,
      legacy.id,
    ]);
    expect(await store.listForChangeRequest('another-cr')).toEqual([]);
  });
});
