// The run baselines (_plans/activity-view-rework/implementation-plan.md 5.1, 5.4;
// `core/run-history/baselines.ts`) counted over the fake source: sums and averages, a step's
// averages divided by the runs that ran it, a restart's two runs as two runs, phase steps across
// phases as one row, the final review's developer apart from the phases', unpriced records apart,
// and the window the source keeps.

import { beforeEach, describe, expect, it } from 'vitest';
import type { RunStepKind } from '../../../../src/change-requests/core/domain/run-history.js';
import { FakeRunBaselineSource } from '../../../../src/change-requests/core/ports/__fakes__/FakeRunBaselineSource.js';
import {
  type BaselineSession,
  type RunBaselines,
  runBaselinesOf,
  type StepBaseline,
} from '../../../../src/change-requests/core/run-history/baselines.js';

const at = (minute: number) => new Date(Date.UTC(2026, 9, 20, 10, minute));
const FROM = new Date(Date.UTC(2026, 9, 1));
const TO = new Date(Date.UTC(2026, 10, 1));

let source: FakeRunBaselineSource;
let ids = 0;
function nextId(prefix: string): string {
  ids += 1;
  return `${prefix}-${String(ids)}`;
}

beforeEach(() => {
  source = new FakeRunBaselineSource();
  ids = 0;
});

function run(
  changeRequestId: string,
  over: { number?: number; startedAt?: Date; ended?: boolean; crStatus?: string } = {},
): string {
  const id = nextId('run');
  source.runs.push({
    id,
    changeRequestId,
    number: over.number ?? 1,
    startedAt: over.startedAt ?? at(0),
    endedAt: over.ended === false ? null : at(59),
  });
  if (over.crStatus !== undefined) source.crStatus.set(changeRequestId, over.crStatus);
  return id;
}

// A step and its rounds; returns the step's round ids, by number.
function step(
  runId: string,
  stepKey: string,
  over: { rounds?: number; parentRoundId?: string; kind?: RunStepKind; stepIndex?: number } = {},
): string[] {
  const id = nextId('step');
  source.steps.push({
    id,
    runId,
    parentRoundId: over.parentRoundId ?? null,
    stepKey,
    stepIndex: over.stepIndex ?? 0,
    kind: over.kind ?? 'activity',
  });
  return Array.from({ length: over.rounds ?? 1 }, () => {
    const roundId = nextId('round');
    source.rounds.push({ id: roundId, runStepId: id, runId });
    return roundId;
  });
}

// A session row of a record: a key route unless told otherwise (CR-17).
function sessionRow(
  activityRecordId: string,
  apiCostUsd: number | null,
  over: Partial<BaselineSession> = {},
): BaselineSession {
  return {
    id: nextId('ses'),
    activityRecordId,
    apiCostUsd,
    authMode: 'api_key',
    metadata: {},
    provider: null,
    model: 'm',
    answeredModel: null,
    tokensInput: 0,
    tokensOutput: 0,
    tokensCachedInput: null,
    ...over,
  };
}

// A record in a round with one session at `usd` (null: unpriced), started at `from` and
// completed at `to` (minutes).
function record(
  runId: string,
  roundId: string | null,
  usd: number | null,
  minutes: { from?: number; to?: number; authMode?: string | null } = {},
): string {
  const id = nextId('rec');
  source.records.push({
    id,
    runId,
    roundId,
    status: 'completed',
    startedAt: at(minutes.from ?? 0),
    completedAt: at(minutes.to ?? 10),
  });
  source.sessions.push(
    sessionRow(id, usd, minutes.authMode === undefined ? {} : { authMode: minutes.authMode }),
  );
  return id;
}

// A phase's step under implementation's round: implementation → phase-<n> → `stepKey`.
function phaseStep(
  runId: string,
  implementationRound: string,
  phase: number,
  stepKey: string,
  rounds = 1,
): string[] {
  const [phaseRound] = step(runId, `phase-${String(phase)}`, {
    parentRoundId: implementationRound,
    kind: 'phase',
    stepIndex: phase,
  });
  if (phaseRound === undefined) throw new Error('no phase round');
  return step(runId, stepKey, { parentRoundId: phaseRound, kind: 'gate_cycle', rounds });
}

async function baselines(): Promise<RunBaselines> {
  return runBaselinesOf(await source.runsStartedBetween(FROM, TO));
}

function row(result: RunBaselines, scope: 'cr' | 'phase', stepKey: string): StepBaseline {
  const found = result.steps.find((s) => s.scope === scope && s.stepKey === stepKey);
  if (found === undefined) throw new Error(`no ${scope}/${stepKey} row`);
  return found;
}

function first<T>(list: readonly T[]): T {
  const [value] = list;
  if (value === undefined) throw new Error('empty');
  return value;
}

describe('runBaselinesOf', () => {
  it('sums each run, then divides by the runs that ran the step', async () => {
    const a = run('cr-a');
    record(a, first(step(a, 'design', { stepIndex: 1 })), 1);
    record(a, first(step(a, 'review', { stepIndex: 2 })), 4);
    const b = run('cr-b');
    const designB = step(b, 'design', { stepIndex: 1, rounds: 2 });
    record(b, first(designB), 2);
    record(b, designB[1] ?? null, 1);

    const result = await baselines();

    expect(result.runs).toBe(2);
    // design: run a 1, run b 2 + 1 → (1 + 3) / 2 runs, rounds (1 + 2) / 2.
    expect(row(result, 'cr', 'design')).toMatchObject({ runs: 2, avgCostUsd: 2, avgRounds: 1.5 });
    // review ran in one run only: divided by 1, not by the window's 2.
    expect(row(result, 'cr', 'review')).toMatchObject({ runs: 1, avgCostUsd: 4, avgRounds: 1 });
    // The average run: (1 + 4 + 2 + 1) / 2.
    expect(result.averageRun?.costUsd).toBe(4);
  });

  it('times a step from its first record start to its last record end, per run', async () => {
    const a = run('cr-a');
    const [r1, r2] = step(a, 'design', { rounds: 2 });
    record(a, r1 ?? null, 1, { from: 0, to: 10 });
    record(a, r2 ?? null, 1, { from: 20, to: 30 });
    const b = run('cr-b');
    record(b, first(step(b, 'design')), 1, { from: 5, to: 15 });

    const result = await baselines();

    // run a 30 min, run b 10 min → 20 min.
    expect(row(result, 'cr', 'design')).toMatchObject({ avgWallMs: 20 * 60_000, timedRuns: 2 });
    expect(result.averageRun).toMatchObject({ wallMs: 20 * 60_000, timedRuns: 2 });
  });

  it("counts a restarted change request's earlier run as a run of its own", async () => {
    const first1 = run('cr-a', { number: 1 });
    record(first1, first(step(first1, 'design')), 1);
    const second = run('cr-a', { number: 2, ended: false, crStatus: 'completed' });
    record(second, first(step(second, 'design')), 3);

    const result = await baselines();

    expect(result.runs).toBe(2);
    // Two runs of 1 and 3 — never one run of 4.
    expect(row(result, 'cr', 'design')).toMatchObject({ runs: 2, avgCostUsd: 2, avgRounds: 1 });
  });

  it("keeps a phase's step one row across phases, and implementation holds its phases", async () => {
    const a = run('cr-a');
    const [impl] = step(a, 'implementation', { kind: 'child_workflow', stepIndex: 8 });
    if (impl === undefined) throw new Error('no implementation round');
    record(a, first(phaseStep(a, impl, 1, 'developer')), 1);
    const phase2 = phaseStep(a, impl, 2, 'developer', 2);
    record(a, first(phase2), 2);
    record(a, phase2[1] ?? null, 0.5);
    const b = run('cr-b');
    const [implB] = step(b, 'implementation', { kind: 'child_workflow', stepIndex: 8 });
    if (implB === undefined) throw new Error('no implementation round');
    record(b, first(phaseStep(b, implB, 1, 'developer')), 0.5);

    const result = await baselines();

    // Run a: 1 + 2 + 0.5 over three rounds in two phases; run b: 0.5 in one.
    expect(row(result, 'phase', 'developer')).toMatchObject({
      runs: 2,
      avgCostUsd: 2,
      avgRounds: 2,
    });
    expect(row(result, 'cr', 'implementation')).toMatchObject({
      runs: 2,
      avgCostUsd: 2,
      avgRounds: 1,
    });
    // `phase-<n>` is no row of its own.
    expect(result.steps.map((s) => s.stepKey)).not.toContain('phase-1');
    expect(result.steps.map((s) => s.stepKey)).not.toContain('phase-2');
  });

  it("keeps the final review's developer apart from the phases' developer", async () => {
    const a = run('cr-a');
    const [impl] = step(a, 'implementation', { kind: 'child_workflow', stepIndex: 8 });
    if (impl === undefined) throw new Error('no implementation round');
    record(a, first(phaseStep(a, impl, 1, 'developer')), 1);
    // The final review's fix: a developer record in the change-request step's round.
    const finalReview = step(a, 'final-review', { kind: 'gate_cycle', stepIndex: 9, rounds: 2 });
    record(a, finalReview[1] ?? null, 5);
    // A change-request step sharing the phase step's id is still its own row.
    record(a, first(step(a, 'developer', { stepIndex: 10 })), 7);

    const result = await baselines();

    expect(row(result, 'phase', 'developer')).toMatchObject({ runs: 1, avgCostUsd: 1 });
    expect(row(result, 'cr', 'final-review')).toMatchObject({
      runs: 1,
      avgCostUsd: 5,
      avgRounds: 2,
    });
    expect(row(result, 'cr', 'developer')).toMatchObject({ runs: 1, avgCostUsd: 7 });
    expect(row(result, 'cr', 'implementation').avgCostUsd).toBe(1);
  });

  it('adds no unpriced record to the cost, and counts it apart', async () => {
    const a = run('cr-a');
    const [r1, r2] = step(a, 'design', { rounds: 2 });
    record(a, r1 ?? null, 2);
    record(a, r2 ?? null, null);
    // A record with no session (a system step) is neither priced nor unpriced.
    source.records.push({
      id: 'rec-system',
      runId: a,
      roundId: r2 ?? null,
      status: 'completed',
      startedAt: at(0),
      completedAt: at(1),
    });

    const result = await baselines();

    expect(row(result, 'cr', 'design')).toMatchObject({ avgCostUsd: 2, unpricedRecords: 1 });
    expect(result.averageRun).toMatchObject({ costUsd: 2, unpricedRecords: 1 });
  });

  it('prices a record as the run tree does: every session summed, one unpriced makes it unpriced', async () => {
    const a = run('cr-a');
    const [r1, r2] = step(a, 'design', { rounds: 2 });
    const twoSessions = record(a, r1 ?? null, 1);
    source.sessions.push(sessionRow(twoSessions, 0.5));
    const mixed = record(a, r2 ?? null, 3);
    const unpriced = sessionRow(mixed, null);
    source.sessions.push(unpriced);
    // Its priced requests do not make an unpriced record priced.
    source.requests.push({
      activityRecordId: mixed,
      agentSessionId: unpriced.id,
      costUsd: 0.25,
      costSource: 'charged',
      tokensCachedInput: 0,
    });

    const result = await baselines();

    expect(row(result, 'cr', 'design')).toMatchObject({ avgCostUsd: 1.5, unpricedRecords: 1 });
  });

  // CR-17 (ED2): charged and estimated usuals apart, each with its own denominator.
  it('moves a subscription step from the charged usual to the estimated usual; avgCostUsd unchanged', async () => {
    const a = run('cr-a');
    record(a, first(step(a, 'design')), 0.8, { authMode: 'subscription' });
    const b = run('cr-b');
    record(b, first(step(b, 'design')), 1.2, { authMode: 'subscription' });

    const result = await baselines();

    expect(row(result, 'cr', 'design')).toMatchObject({
      runs: 2,
      avgCostUsd: 1,
      avgChargedUsd: 0,
      avgEstimatedUsd: 1,
      estimatedRuns: 2,
    });
    expect(result.averageRun).toMatchObject({
      costUsd: 1,
      chargedUsd: 0,
      estimatedUsd: 1,
      estimatedRuns: 2,
    });
  });

  it('divides charged by every run and estimated only by runs with no unpriced record', async () => {
    const a = run('cr-a');
    const [ra] = step(a, 'design');
    record(a, ra ?? null, 2);
    record(a, ra ?? null, 1, { authMode: 'subscription' });
    const b = run('cr-b');
    const [rb] = step(b, 'design');
    record(b, rb ?? null, 4);
    // An old unpriced run: it must not dilute the estimated usual as 0.
    record(b, rb ?? null, null, { authMode: 'subscription' });

    const result = await baselines();

    // charged (2 + 4) / 2 runs; estimated 1 over the one complete run; combined (3 + 4) / 2.
    expect(row(result, 'cr', 'design')).toMatchObject({
      avgCostUsd: 3.5,
      avgChargedUsd: 3,
      avgEstimatedUsd: 1,
      estimatedRuns: 1,
      unpricedRecords: 1,
    });
  });

  it('a window where every run has an unpriced record has no estimated usual: 0 over 0 runs', async () => {
    const a = run('cr-a');
    const [ra] = step(a, 'design');
    record(a, ra ?? null, 1);
    record(a, ra ?? null, null);

    const result = await baselines();

    expect(row(result, 'cr', 'design')).toMatchObject({
      avgChargedUsd: 1,
      avgEstimatedUsd: 0,
      estimatedRuns: 0,
    });
    expect(result.averageRun).toMatchObject({ estimatedUsd: 0, estimatedRuns: 0 });
  });

  it('splits a key session by its own estimated requests, joined by session id', async () => {
    const a = run('cr-a');
    const rec = record(a, first(step(a, 'design')), 1);
    const sessionId = source.sessions.find((s) => s.activityRecordId === rec)?.id ?? null;
    source.requests.push({
      activityRecordId: rec,
      agentSessionId: sessionId,
      costUsd: 0.25,
      costSource: 'estimated',
      tokensCachedInput: 0,
    });

    const result = await baselines();

    expect(row(result, 'cr', 'design')).toMatchObject({
      avgCostUsd: 1,
      avgChargedUsd: 0.75,
      avgEstimatedUsd: 0.25,
    });
  });

  it('keeps only runs started in the window that ended or whose change request completed', async () => {
    const before = run('cr-old', { startedAt: new Date(Date.UTC(2026, 8, 1)) });
    record(before, first(step(before, 'design')), 100);
    const open = run('cr-open', { ended: false, crStatus: 'in_progress' });
    record(open, first(step(open, 'design')), 100);
    const done = run('cr-done', { ended: false, crStatus: 'completed' });
    record(done, first(step(done, 'design')), 1);
    const ended = run('cr-ended');
    record(ended, first(step(ended, 'design')), 3);

    const result = await baselines();

    expect(result.runs).toBe(2);
    expect(row(result, 'cr', 'design')).toMatchObject({ runs: 2, avgCostUsd: 2 });
  });

  it('answers no average run and no steps for an empty window', async () => {
    const result = await baselines();

    expect(result).toEqual({ runs: 0, averageRun: null, steps: [] });
  });

  it('orders change-request steps first, each scope by step index', async () => {
    const a = run('cr-a');
    step(a, 'review', { stepIndex: 2 });
    const [impl] = step(a, 'implementation', { kind: 'child_workflow', stepIndex: 1 });
    if (impl === undefined) throw new Error('no implementation round');
    phaseStep(a, impl, 1, 'developer');
    step(a, 'design', { stepIndex: 0 });

    const result = await baselines();

    expect(result.steps.map((s) => `${s.scope}/${s.stepKey}`)).toEqual([
      'cr/design',
      'cr/implementation',
      'cr/review',
      'phase/developer',
    ]);
  });
});
