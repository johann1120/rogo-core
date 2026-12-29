// `GET /api/run-baselines?since=` on the fakes (_plans/activity-view-rework/implementation-plan.md
// 5.1, 5.4): the default window is the last 30 days, a run started before `since` or still open
// on an unfinished change request is not counted, each `since`'s answer is kept 10 minutes, a
// System is refused `SYSTEM_NOT_ALLOWED`, and a `since` that is no timestamp is a 400. The source
// is `FakeRunBaselineSource`, registered here (the harness does not); the counting rules are unit
// specs (`test/unit/change-requests/activity-data-model/run-baselines.spec.ts`).
//
// The route keeps each `since`'s answer in module state for 10 minutes. Only `Date` is faked, and
// every test starts 11 minutes after the one before, so no answer one test counted is still kept
// when the next one asks.

import { type RunBaselinesWire, runBaselinesResponseSchema } from '@rogo/api-schemas';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeRunBaselineSource } from '../../src/change-requests/core/ports/__fakes__/FakeRunBaselineSource.js';
import {
  registerRunBaselineSource,
  resetRunBaselineSource,
} from '../../src/change-requests/core/ports/RunBaselineSource.port.js';

import { closeEditors, editorOf } from '../_helpers/editor-session.js';
import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60_000;
const PERSON = { 'x-test-user': 'baselines@example.com' };
const STEP = 'baseline-int-step';
// Past the route's 10-minute cache: each test's clock starts this much after the last one's.
const PAST_CACHE_MS = 11 * MINUTE_MS;

let clock = Date.UTC(2026, 10, 1, 12, 0, 0);
let h: TestHarness;
let source: FakeRunBaselineSource;
let seededAt: Date;
let completedCr: string;
let ids = 0;

function nextId(prefix: string): string {
  ids += 1;
  return `${prefix}-${String(ids)}`;
}

// A run of `STEP` started `startedAt`: one round, one record that filed one session at `usd`
// on a key route (CR-17: its whole cost charged). `ended` closes the run; otherwise it counts
// only on a completed change request.
function runOfStep(input: {
  changeRequestId: string;
  number: number;
  startedAt: Date;
  ended: boolean;
  usd: number;
}): void {
  const runId = nextId('run');
  source.runs.push({
    id: runId,
    changeRequestId: input.changeRequestId,
    number: input.number,
    startedAt: input.startedAt,
    endedAt: input.ended ? new Date(input.startedAt.getTime() + MINUTE_MS) : null,
  });
  const stepId = nextId('step');
  source.steps.push({
    id: stepId,
    runId,
    parentRoundId: null,
    stepKey: STEP,
    stepIndex: 1,
    kind: 'activity',
  });
  const roundId = nextId('round');
  source.rounds.push({ id: roundId, runStepId: stepId, runId });
  const recordId = nextId('rec');
  source.records.push({
    id: recordId,
    runId,
    roundId,
    status: 'completed',
    startedAt: input.startedAt,
    completedAt: new Date(input.startedAt.getTime() + 30_000),
  });
  source.sessions.push({
    id: nextId('ses'),
    activityRecordId: recordId,
    apiCostUsd: input.usd,
    authMode: 'api_key',
    metadata: {},
    provider: null,
    model: 'm',
    answeredModel: null,
    tokensInput: 0,
    tokensOutput: 0,
    tokensCachedInput: null,
  });
}

function changeRequest(status: string): string {
  const id = nextId('cr');
  source.crStatus.set(id, status);
  return id;
}

async function baselines(query = ''): Promise<RunBaselinesWire> {
  const res = await request(h.app).get(`/api/run-baselines${query}`).set(PERSON);
  expect(res.status).toBe(200);
  return runBaselinesResponseSchema.parse(res.body).data;
}

const since = (at: Date) => `?since=${encodeURIComponent(at.toISOString())}`;
const rowOf = (wire: RunBaselinesWire, scope: 'cr' | 'phase', stepKey: string) =>
  wire.steps.find((s) => s.scope === scope && s.stepKey === stepKey);

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: clock });
});

afterAll(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  clock += PAST_CACHE_MS;
  vi.setSystemTime(clock);
  h = buildTestApp();
  source = new FakeRunBaselineSource();
  registerRunBaselineSource(source);
  ids = 0;
  seededAt = new Date(clock);
  completedCr = changeRequest('completed');
  // Counted: started yesterday, still the current run of a completed change request.
  runOfStep({
    changeRequestId: completedCr,
    number: 1,
    startedAt: new Date(seededAt.getTime() - DAY_MS),
    ended: false,
    usd: 2,
  });
  // Never in a 30-day window: started 40 days ago.
  runOfStep({
    changeRequestId: changeRequest('completed'),
    number: 1,
    startedAt: new Date(seededAt.getTime() - 40 * DAY_MS),
    ended: true,
    usd: 100,
  });
  // Not counted: an open run of a change request still in progress.
  runOfStep({
    changeRequestId: changeRequest('in_progress'),
    number: 1,
    startedAt: new Date(seededAt.getTime() - DAY_MS),
    ended: false,
    usd: 100,
  });
});

afterEach(async () => {
  await closeEditors();
  resetRunBaselineSource();
  resetAllPorts();
});

describe('GET /api/run-baselines', () => {
  it('counts the last 30 days by default', async () => {
    const wire = await baselines();

    expect(wire.to).toBe(seededAt.toISOString());
    expect(new Date(wire.to).getTime() - new Date(wire.from).getTime()).toBe(30 * DAY_MS);
    expect(wire.runs).toBe(1);
    expect(rowOf(wire, 'cr', STEP)).toMatchObject({ runs: 1, avgCostUsd: 2, avgRounds: 1 });
    // CR-17: the split usuals are required wire fields; a key route's cost is charged.
    expect(rowOf(wire, 'cr', STEP)).toMatchObject({
      avgChargedUsd: 2,
      avgEstimatedUsd: 0,
      estimatedRuns: 1,
    });
    expect(wire.averageRun).toMatchObject({
      chargedUsd: expect.any(Number) as number,
      estimatedUsd: expect.any(Number) as number,
      estimatedRuns: expect.any(Number) as number,
    });
  });

  it('leaves out a run started before `since` and an open run of an unfinished change request', async () => {
    const wire = await baselines(since(new Date(seededAt.getTime() - 30 * DAY_MS)));

    expect(wire.from).toBe(new Date(seededAt.getTime() - 30 * DAY_MS).toISOString());
    expect(wire.runs).toBe(1);
    expect(rowOf(wire, 'cr', STEP)).toMatchObject({
      runs: 1,
      avgCostUsd: 2,
      unpricedRecords: 0,
      avgWallMs: 30_000,
      timedRuns: 1,
      avgRounds: 1,
    });
  });

  it("keeps a `since`'s answer 10 minutes; another `since` is counted afresh", async () => {
    const at = new Date(seededAt.getTime() - 2 * DAY_MS);
    expect(rowOf(await baselines(since(at)), 'cr', STEP)?.runs).toBe(1);
    expect(source.reads).toBe(1);

    // A restart's next run of the same change request: a run of its own.
    runOfStep({
      changeRequestId: completedCr,
      number: 2,
      startedAt: new Date(seededAt.getTime() - DAY_MS / 2),
      ended: false,
      usd: 4,
    });

    // Nine minutes later the kept answer still stands, and the source is not read again.
    vi.setSystemTime(clock + 9 * MINUTE_MS);
    expect(rowOf(await baselines(since(at)), 'cr', STEP)?.runs).toBe(1);
    expect(source.reads).toBe(1);

    // Another `since` is counted afresh.
    const fresh = await baselines(since(new Date(at.getTime() - 1)));
    expect(rowOf(fresh, 'cr', STEP)).toMatchObject({ runs: 2, avgCostUsd: 3 });
    expect(source.reads).toBe(2);

    // Past 10 minutes the first `since` is counted again too.
    vi.setSystemTime(clock + 10 * MINUTE_MS);
    expect(rowOf(await baselines(since(at)), 'cr', STEP)).toMatchObject({ runs: 2 });
    expect(source.reads).toBe(3);
  });

  it('answers a session the same figures', async () => {
    const editor = await editorOf(h, 'baselines@example.com');
    expect(await editor.ok('run_baselines', {})).toEqual(await baselines());
  });

  it('refuses a System: a person-only read', async () => {
    await h.systems.add({
      name: 'Rogo ops bots',
      auth0ClientId: 'ops-client',
      customerId: null,
      createdBy: 'ops',
    });
    const res = await request(h.app)
      .get('/api/run-baselines')
      .set({ 'x-test-user': 'ops-client@clients' });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('SYSTEM_NOT_ALLOWED');
    expect(source.reads).toBe(0);
  });

  it('refuses a `since` that is no timestamp', async () => {
    const res = await request(h.app).get('/api/run-baselines?since=yesterday').set(PERSON);

    expect(res.status).toBe(400);
    expect(source.reads).toBe(0);
  });
});
