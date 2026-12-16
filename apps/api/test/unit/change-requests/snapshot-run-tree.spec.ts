// The snapshot's run tree (_plans/activity-data-model.md, 5.4): runs → steps → rounds → child
// steps → records from the flat run history rows, and each record's complete cost — every session
// of every attempt, panel members and consolidator each once (no stand-in), unpriced and partial
// kept as flags, never zeros. `runTreeOf` and `recordCostsOf` are what both snapshot services call;
// the Prisma read is `snapshot-run-tree.prisma.e2e.spec.ts`.

import { describe, expect, it } from 'vitest';

import type {
  CrRun,
  RunStep,
  Seat,
  StepRound,
} from '../../../src/change-requests/core/domain/run-history.js';
import {
  type RunTreeRecord,
  runTreeOf,
  type SnapshotRunStep,
} from '../../../src/change-requests/core/domain/snapshot.js';
import {
  type CostRequest,
  type CostSession,
  costSessionOf,
  provenanceOf,
  recordCostsOf,
} from '../../../src/change-requests/core/domain/snapshot-cost.js';
import { activityCostOf } from '../../../src/change-requests/core/timing/timing-report.js';
import { sessionCostOf } from '../../../src/models/core/domain/session-cost.js';

const CR = 'cr-1';
const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 10, minute));
const SINGLE: Seat = { kind: 'single', key: 'main' };

function run(id: string, number: number, ended = false): CrRun {
  return {
    id,
    changeRequestId: CR,
    number,
    reason: number === 1 ? 'start' : 'restart',
    redoRequestId: number === 1 ? null : `redo-${id}`,
    startedAt: at(number * 10),
    startedBy: 'op',
    endedAt: ended ? at(number * 10 + 9) : null,
    endReason: ended ? 'restarted' : null,
    source: 'workflow',
  };
}

function step(
  id: string,
  runId: string,
  stepKey: string,
  stepIndex: number,
  extra: Partial<RunStep> = {},
): RunStep {
  return {
    id,
    runId,
    parentRoundId: null,
    stepKey,
    phaseNumber: null,
    stepIndex,
    kind: 'activity',
    ...extra,
  };
}

function round(
  id: string,
  runStepId: string,
  runId: string,
  number: number,
  extra: Partial<StepRound> = {},
): StepRound {
  return {
    id,
    runStepId,
    runId,
    number,
    openedBy: 'first',
    redoRequestId: null,
    gateCycle: null,
    phaseId: null,
    openedAt: at(number),
    source: 'workflow',
    ...extra,
  };
}

function record(
  id: string,
  activityType: string,
  runId: string | null,
  roundId: string | null,
  minute: number,
  extra: Partial<RunTreeRecord> = {},
): RunTreeRecord {
  return {
    id,
    activityType,
    runId,
    roundId,
    seat: roundId === null ? null : SINGLE,
    status: 'completed',
    attemptNumber: 1,
    createdAt: at(minute),
    ...extra,
  };
}

const NO_COSTS = new Map();

function keys(steps: readonly SnapshotRunStep[]): string[] {
  return steps.map((s) => s.stepKey);
}

describe('runTreeOf — runs, steps, rounds, records', () => {
  it("serves a two-run change request's runs with their own steps, rounds and records", () => {
    const tree = runTreeOf({
      currentRunId: 'run-2',
      // Out of order on purpose: the tree orders by number.
      runs: [run('run-2', 2), run('run-1', 1, true)],
      steps: [
        step('s1-design', 'run-1', 'default-cr-2', 2),
        step('s1-intake', 'run-1', 'default-cr-1', 1),
        step('s2-intake', 'run-2', 'default-cr-1', 1),
      ],
      rounds: [
        round('r1-intake', 's1-intake', 'run-1', 1),
        round('r1-design', 's1-design', 'run-1', 1),
        round('r2-intake', 's2-intake', 'run-2', 1, {
          openedBy: 'redo',
          redoRequestId: 'redo-run-2',
        }),
      ],
      records: [
        record('a', 'request_analysis', 'run-1', 'r1-intake', 1),
        record('b', 'solution_architect', 'run-1', 'r1-design', 2),
        record('c', 'request_analysis', 'run-2', 'r2-intake', 21, { status: 'in_progress' }),
      ],
      costs: NO_COSTS,
    });

    expect(tree.currentRunId).toBe('run-2');
    expect(tree.runs.map((r) => [r.number, r.current, r.endReason])).toEqual([
      [1, false, 'restarted'],
      [2, true, null],
    ]);
    const [first, second] = tree.runs;
    expect(keys(first?.steps ?? [])).toEqual(['default-cr-1', 'default-cr-2']);
    expect(first?.steps[0]?.rounds[0]?.records.map((r) => r.id)).toEqual(['a']);
    expect(first?.steps[1]?.rounds[0]?.records.map((r) => r.id)).toEqual(['b']);
    expect(keys(second?.steps ?? [])).toEqual(['default-cr-1']);
    expect(second?.steps[0]?.rounds[0]).toMatchObject({
      number: 1,
      openedBy: 'redo',
      redoRequestId: 'redo-run-2',
      records: [{ id: 'c', status: 'in_progress', seat: SINGLE }],
    });
    expect(tree.unplaced).toEqual([]);
  });

  it('nests implementation → phase-<n> → the phase steps under the rounds that hold them', () => {
    const tree = runTreeOf({
      currentRunId: 'run-1',
      runs: [run('run-1', 1)],
      steps: [
        step('impl', 'run-1', 'default-cr-6', 6, { kind: 'child_workflow' }),
        step('p2', 'run-1', 'phase-2', 2, {
          parentRoundId: 'impl-r1',
          phaseNumber: 2,
          kind: 'phase',
        }),
        step('p1', 'run-1', 'phase-1', 1, {
          parentRoundId: 'impl-r1',
          phaseNumber: 1,
          kind: 'phase',
        }),
        step('p1-review', 'run-1', 'default-phase-2', 2, {
          parentRoundId: 'p1-r1',
          phaseNumber: 1,
          kind: 'gate_cycle',
        }),
        step('p1-dev', 'run-1', 'default-phase-1', 1, { parentRoundId: 'p1-r1', phaseNumber: 1 }),
      ],
      rounds: [
        round('impl-r1', 'impl', 'run-1', 1),
        round('p1-r1', 'p1', 'run-1', 1, { phaseId: 'phase-row-1' }),
        round('p2-r1', 'p2', 'run-1', 1, { phaseId: 'phase-row-2' }),
        round('p1-dev-r1', 'p1-dev', 'run-1', 1, { phaseId: 'phase-row-1' }),
        round('p1-review-r1', 'p1-review', 'run-1', 1, { phaseId: 'phase-row-1', gateCycle: 1 }),
      ],
      records: [
        record('dev', 'developer', 'run-1', 'p1-dev-r1', 1),
        record('rev', 'code_review', 'run-1', 'p1-review-r1', 2),
      ],
      costs: NO_COSTS,
    });

    const [impl] = tree.runs[0]?.steps ?? [];
    expect(impl).toMatchObject({ stepKey: 'default-cr-6', kind: 'child_workflow' });
    const phases = impl?.rounds[0]?.childSteps ?? [];
    expect(phases.map((p) => [p.stepKey, p.kind, p.phaseNumber])).toEqual([
      ['phase-1', 'phase', 1],
      ['phase-2', 'phase', 2],
    ]);
    const phaseOne = phases[0]?.rounds[0];
    expect(phaseOne?.phaseId).toBe('phase-row-1');
    expect(keys(phaseOne?.childSteps ?? [])).toEqual(['default-phase-1', 'default-phase-2']);
    expect(phaseOne?.childSteps[0]?.rounds[0]?.records.map((r) => r.id)).toEqual(['dev']);
    expect(phaseOne?.childSteps[1]?.rounds[0]).toMatchObject({
      gateCycle: 1,
      records: [{ id: 'rev', activityType: 'code_review' }],
    });
    expect(phases[1]?.rounds[0]?.childSteps).toEqual([]);
  });

  it('serves a gate with three rounds — first, sent back, redo — each with its seats', () => {
    const member = (key: string): Seat => ({ kind: 'panel_member', key });
    const consolidator: Seat = { kind: 'panel_consolidator', key: 'consolidator' };
    const tree = runTreeOf({
      currentRunId: 'run-1',
      runs: [run('run-1', 1)],
      steps: [step('gate', 'run-1', 'default-cr-3', 3, { kind: 'gate_cycle' })],
      rounds: [
        round('g3', 'gate', 'run-1', 3, {
          openedBy: 'redo',
          redoRequestId: 'redo-9',
          gateCycle: 1,
        }),
        round('g1', 'gate', 'run-1', 1, { gateCycle: 1 }),
        round('g2', 'gate', 'run-1', 2, { openedBy: 'send_back', gateCycle: 2 }),
      ],
      records: [
        // Round 1: the panel's two members and its consolidator, then the reviewer.
        record('g1-m1', 'solution_architect', 'run-1', 'g1', 1, { seat: member('m1') }),
        record('g1-m2', 'solution_architect', 'run-1', 'g1', 2, { seat: member('m2') }),
        record('g1-c', 'solution_architect', 'run-1', 'g1', 3, { seat: consolidator }),
        record('g1-rev', 'design_review_l2', 'run-1', 'g1', 4),
        // Round 2: the producer revises, the reviewer reads it again.
        record('g2-p', 'solution_architect', 'run-1', 'g2', 5),
        record('g2-rev', 'design_review_l2', 'run-1', 'g2', 6),
        // Round 3 after the redo: two attempts of the producer (an answer resumed it).
        record('g3-p1', 'solution_architect', 'run-1', 'g3', 7, { status: 'waiting' }),
        record('g3-p2', 'solution_architect', 'run-1', 'g3', 8, { attemptNumber: 1 }),
      ],
      costs: NO_COSTS,
    });

    const rounds = tree.runs[0]?.steps[0]?.rounds ?? [];
    expect(rounds.map((r) => [r.number, r.openedBy, r.gateCycle, r.redoRequestId])).toEqual([
      [1, 'first', 1, null],
      [2, 'send_back', 2, null],
      [3, 'redo', 1, 'redo-9'],
    ]);
    expect(rounds[0]?.records.map((r) => [r.id, r.seat?.kind, r.seat?.key])).toEqual([
      ['g1-m1', 'panel_member', 'm1'],
      ['g1-m2', 'panel_member', 'm2'],
      ['g1-c', 'panel_consolidator', 'consolidator'],
      ['g1-rev', 'single', 'main'],
    ]);
    expect(rounds[1]?.records.map((r) => r.activityType)).toEqual([
      'solution_architect',
      'design_review_l2',
    ]);
    expect(rounds[2]?.records.map((r) => r.id)).toEqual(['g3-p1', 'g3-p2']);
  });

  it('lists every record no round holds as unplaced — the intake, and a record with a run and no round', () => {
    const tree = runTreeOf({
      currentRunId: 'run-1',
      runs: [run('run-1', 1)],
      steps: [step('s', 'run-1', 'default-cr-1', 1)],
      rounds: [round('r', 's', 'run-1', 1)],
      records: [
        record('placed', 'request_analysis', 'run-1', 'r', 3),
        record('legacy', 'solution_architect', 'run-1', null, 2),
        record('intake', 'request_intake', null, null, 1),
        // A round this read did not return is no placement to follow.
        record('stray', 'developer', 'run-1', 'gone', 4),
      ],
      costs: NO_COSTS,
    });

    expect(tree.unplaced.map((r) => [r.id, r.runId])).toEqual([
      ['intake', null],
      ['legacy', 'run-1'],
      ['stray', 'run-1'],
    ]);
    expect(tree.runs[0]?.steps[0]?.rounds[0]?.records.map((r) => r.id)).toEqual(['placed']);
  });

  it('serves no runs for a draft — its records unplaced, no current run', () => {
    const tree = runTreeOf({
      currentRunId: null,
      runs: [],
      steps: [],
      rounds: [],
      records: [record('intake', 'request_intake', null, null, 1)],
      costs: NO_COSTS,
    });
    expect(tree).toMatchObject({ runs: [], currentRunId: null, unplaced: [{ id: 'intake' }] });
  });
});

// A session row as the cost rules read it (CR-17): its record, its route evidence, its tokens.
function ses(
  activityRecordId: string,
  id: string,
  apiCostUsd: number | null,
  over: Partial<CostSession> = {},
): CostSession & { activityRecordId: string } {
  return {
    id,
    activityRecordId,
    apiCostUsd,
    authMode: 'api_key',
    hasSubscriptionLink: false,
    provider: null,
    model: 'm',
    tokensInput: 100,
    tokensOutput: 10,
    tokensCachedInput: 0,
    ...over,
  };
}

// A model request, joined to its session by the session's id.
function req(
  activityRecordId: string,
  agentSessionId: string | null,
  costUsd: number | null,
  costSource: string | null,
  tokensCachedInput: number | null = 0,
): CostRequest & { activityRecordId: string } {
  return { activityRecordId, agentSessionId, costUsd, costSource, tokensCachedInput };
}

describe('recordCostsOf — every session of every attempt, unpriced and partial kept', () => {
  it('sums every session a record filed and every request it made, split by each session', () => {
    const costs = recordCostsOf(
      [{ id: 'dev', status: 'completed' }],
      [
        ses('dev', 's1', 0.5),
        // A failed-over attempt's own row is the record's too.
        ses('dev', 's2', 0.25),
        ses('other', 's3', 9),
      ],
      [req('dev', 's1', 0.5, 'charged'), req('dev', 's2', 0.25, 'estimated')],
    );
    expect(costs.get('dev')).toEqual({
      usd: 0.75,
      unpriced: false,
      chargedUsd: 0.5,
      estimatedUsd: 0.25,
      knownUsd: 0.75,
      sessions: 2,
      unpricedSessions: 0,
      requests: 2,
      unpricedRequests: 0,
      partial: false,
      tokens: { in: 200, cached: 0, out: 20 },
      unknownCachedSessions: 0,
      // The same figures as one record's `UsageSummary` (tokens-and-cost-everywhere 5.0).
      usage: {
        chargedUsd: 0.5,
        estimatedUsd: 0.25,
        records: 1,
        unpricedRecords: 0,
        lowerBound: null,
        running: false,
        tokens: { in: 200, cached: 0, out: 20 },
        unknownCachedSessions: 0,
      },
    });
    expect(costs.has('other')).toBe(false);
  });

  it('R1-AC1: a subscription-only record with no requests is wholly estimated', () => {
    const costs = recordCostsOf(
      [{ id: 'sa', status: 'completed' }],
      [
        ses('sa', 's1', 0.8, {
          authMode: 'subscription',
          tokensInput: 412_000,
          tokensOutput: 38_000,
        }),
      ],
      [],
    );
    expect(costs.get('sa')).toMatchObject({
      usd: 0.8,
      chargedUsd: 0,
      estimatedUsd: 0.8,
      knownUsd: 0.8,
      tokens: { in: 412_000, cached: 0, out: 38_000 },
    });
  });

  it('a mixed record — a failed-over api_key attempt and a subscription link — splits per session', () => {
    const costs = recordCostsOf(
      [{ id: 'dev', status: 'completed' }],
      [ses('dev', 'key', 0.3), ses('dev', 'plan', 0.8, { authMode: 'subscription' })],
      [req('dev', 'key', 0.3, 'charged'), req('dev', 'plan', 0.8, 'charged')],
    );
    expect(costs.get('dev')).toMatchObject({ usd: 1.1, chargedUsd: 0.3, estimatedUsd: 0.8 });
  });

  it('a request with no session, or naming another record’s session, adds to no split', () => {
    const costs = recordCostsOf(
      [
        { id: 'dev', status: 'completed' },
        { id: 'rev', status: 'completed' },
      ],
      [ses('dev', 's1', 1, { authMode: 'api_key' }), ses('rev', 's2', 2)],
      [
        req('dev', null, 5, 'estimated'),
        req('dev', 's2', 5, 'estimated'),
        req('dev', 's1', null, null),
      ],
    );
    // Counted as the record's requests, with no session created and no spend moved.
    expect(costs.get('dev')).toMatchObject({
      usd: 1,
      chargedUsd: 1,
      estimatedUsd: 0,
      sessions: 1,
      requests: 3,
      unpricedRequests: 1,
    });
    expect(costs.get('rev')).toMatchObject({ usd: 2, requests: 0 });
  });

  it('keeps an unpriced session unpriced — null, never a partial sum — with its known part', () => {
    const costs = recordCostsOf(
      [{ id: 'rev', status: 'completed' }],
      [ses('rev', 's1', 0.4), ses('rev', 's2', null)],
      [req('rev', 's1', 0.4, 'charged'), req('rev', 's2', null, null)],
    );
    expect(costs.get('rev')).toMatchObject({
      usd: null,
      unpriced: true,
      knownUsd: 0.4,
      chargedUsd: 0.4,
      estimatedUsd: 0,
      unpricedSessions: 1,
      unpricedRequests: 1,
    });
  });

  it('a lower bound keeps its estimated share: a priced subscription session beside an unpriced one', () => {
    const costs = recordCostsOf(
      [{ id: 'dev', status: 'completed' }],
      [ses('dev', 'plan', 0.8, { authMode: 'subscription' }), ses('dev', 'key', null)],
      [req('dev', 'key', 0.1, 'charged')],
    );
    expect(costs.get('dev')).toMatchObject({
      usd: null,
      knownUsd: 0.9,
      estimatedUsd: 0.8,
      chargedUsd: 0.1,
    });
  });

  it('counts a session with no cache report as unknown, never as cached 0', () => {
    const costs = recordCostsOf(
      [{ id: 'dev', status: 'completed' }],
      [
        ses('dev', 'known', 0.1, { tokensCachedInput: 40 }),
        ses('dev', 'silent', 0.1, { tokensCachedInput: null }),
        ses('dev', 'fromRequests', 0.1, { tokensCachedInput: null }),
      ],
      [req('dev', 'fromRequests', 0.1, 'charged', 25)],
    );
    expect(costs.get('dev')).toMatchObject({
      tokens: { in: 300, cached: 65, out: 30 },
      unknownCachedSessions: 1,
    });
  });

  it('marks an open record partial, keeps free as 0, and leaves a record with no session out', () => {
    const costs = recordCostsOf(
      [
        { id: 'running', status: 'in_progress' },
        { id: 'free', status: 'completed' },
        { id: 'system', status: 'completed' },
      ],
      [ses('running', 's1', null), ses('free', 's2', 0, { authMode: 'none', model: null })],
      [req('running', 's1', 0.1, 'charged')],
    );
    expect(costs.get('running')).toMatchObject({ partial: true, unpriced: true, knownUsd: 0.1 });
    expect(costs.get('free')).toMatchObject({
      usd: 0,
      unpriced: false,
      partial: false,
      chargedUsd: 0,
      estimatedUsd: 0,
    });
    expect(costs.has('system')).toBe(false);
  });
});

describe('runTreeOf — cost rollups count each record once', () => {
  it("sums a panel's members and consolidator once each, flags unpriced and partial, across attempts", () => {
    const records = [
      record('m1', 'solution_architect', 'run-1', 'g1', 1, {
        seat: { kind: 'panel_member', key: 'm1' },
      }),
      record('m2', 'solution_architect', 'run-1', 'g1', 2, {
        seat: { kind: 'panel_member', key: 'm2' },
      }),
      record('c', 'solution_architect', 'run-1', 'g1', 3, {
        seat: { kind: 'panel_consolidator', key: 'consolidator' },
      }),
      record('rev', 'design_review_l2', 'run-1', 'g1', 4),
      record('p2', 'solution_architect', 'run-1', 'g2', 5, { status: 'in_progress' }),
      record('sys', 'local_verification', 'run-1', 'g2', 6),
    ];
    const costs = recordCostsOf(
      records,
      [
        ses('m1', 'm1s', 1),
        // A panel member on the plan: its whole total is the estimate.
        ses('m2', 'm2s', 2, { authMode: 'subscription' }),
        // The consolidator's two attempts' sessions.
        ses('c', 'c1', 0.5),
        ses('c', 'c2', 0.5),
        ses('rev', 'revs', null),
        ses('p2', 'p2s', null, { authMode: 'subscription', tokensCachedInput: null }),
      ],
      [req('rev', 'revs', 0.3, 'charged'), req('p2', 'p2s', 0.2, 'estimated', null)],
    );
    const tree = runTreeOf({
      currentRunId: 'run-1',
      runs: [run('run-1', 1)],
      steps: [step('gate', 'run-1', 'default-cr-3', 3, { kind: 'gate_cycle' })],
      rounds: [
        round('g1', 'gate', 'run-1', 1, { gateCycle: 1 }),
        round('g2', 'gate', 'run-1', 2, { openedBy: 'send_back', gateCycle: 2 }),
      ],
      records,
      costs,
    });

    const [gate] = tree.runs[0]?.steps ?? [];
    const [first, second] = gate?.rounds ?? [];
    expect(first?.records.find((r) => r.id === 'c')?.cost).toMatchObject({ usd: 1, sessions: 2 });
    expect(first?.records.find((r) => r.id === 'rev')?.cost).toMatchObject({ unpriced: true });
    expect(second?.records.find((r) => r.id === 'sys')?.cost).toBeNull();
    // m1 + m2 + consolidator = 4, each once; the unpriced reviewer is flagged, not $0.
    expect(first?.cost).toEqual({
      usd: 4,
      estimatedUsd: 2,
      records: 4,
      unpricedRecords: 1,
      unpricedKnownUsd: 0.3,
      unpricedKnownEstimatedUsd: 0,
      partialRecords: 0,
      // Tokens over the same records as the amount, the unpriced one included.
      tokens: { in: 500, cached: 0, out: 50 },
      unknownCachedSessions: 0,
      // The rollup's usage counts records, not sessions: the unpriced reviewer's known part is the
      // lower bound.
      usage: {
        chargedUsd: 2,
        estimatedUsd: 2,
        records: 4,
        unpricedRecords: 1,
        lowerBound: { usd: 0.3, estimatedUsd: 0 },
        running: false,
        tokens: { in: 500, cached: 0, out: 50 },
        unknownCachedSessions: 0,
      },
    });
    // A running record's known estimate keeps its share of the lower bound.
    expect(second?.cost).toEqual({
      usd: 0,
      estimatedUsd: 0,
      records: 1,
      unpricedRecords: 1,
      unpricedKnownUsd: 0.2,
      unpricedKnownEstimatedUsd: 0.2,
      partialRecords: 1,
      tokens: { in: 100, cached: 0, out: 10 },
      unknownCachedSessions: 1,
      // Running, and its one session's cache unknown: null, never 0.
      usage: {
        chargedUsd: 0,
        estimatedUsd: 0,
        records: 1,
        unpricedRecords: 1,
        lowerBound: { usd: 0.2, estimatedUsd: 0.2 },
        running: true,
        tokens: { in: 100, cached: null, out: 10 },
        unknownCachedSessions: 1,
      },
    });
    expect(gate?.cost).toMatchObject({
      usd: 4,
      estimatedUsd: 2,
      records: 5,
      unpricedRecords: 2,
      unpricedKnownEstimatedUsd: 0.2,
      tokens: { in: 600, cached: 0, out: 60 },
      unknownCachedSessions: 1,
    });
    expect(tree.runs[0]?.cost).toEqual(gate?.cost);
  });

  it('keeps free, unknown, lower bound and running apart in the rollup counts', () => {
    const records = [
      record('free', 'developer', 'run-1', 'r1', 1),
      record('unknown', 'developer', 'run-1', 'r2', 2),
      record('bound', 'developer', 'run-1', 'r3', 3),
      record('running', 'developer', 'run-1', 'r4', 4, { status: 'in_progress' }),
    ];
    const costs = recordCostsOf(
      records,
      [
        ses('free', 'f', 0, { authMode: 'none' }),
        ses('unknown', 'u', null),
        ses('bound', 'b1', null),
        ses('bound', 'b2', 0.5, { authMode: 'subscription' }),
        ses('running', 'r', 0.1),
      ],
      [],
    );
    const rollup = (id: string) =>
      runTreeOf({
        currentRunId: 'run-1',
        runs: [run('run-1', 1)],
        steps: [step('s', 'run-1', 'default-cr-1', 1)],
        rounds: [round(id, 's', 'run-1', 1)],
        records: records.filter((r) => r.roundId === id),
        costs,
      }).runs[0]?.cost;
    expect(rollup('r1')).toMatchObject({ records: 1, unpricedRecords: 0, usd: 0 });
    expect(rollup('r2')).toMatchObject({ records: 1, unpricedRecords: 1, unpricedKnownUsd: 0 });
    expect(rollup('r3')).toMatchObject({
      unpricedRecords: 1,
      unpricedKnownUsd: 0.5,
      unpricedKnownEstimatedUsd: 0.5,
    });
    expect(rollup('r4')).toMatchObject({ partialRecords: 1, usd: 0.1, estimatedUsd: 0 });
  });

  it("rolls a phase step's records up through its phase and implementation", () => {
    const records = [record('dev', 'developer', 'run-1', 'dev-r1', 1)];
    const tree = runTreeOf({
      currentRunId: 'run-1',
      runs: [run('run-1', 1)],
      steps: [
        step('impl', 'run-1', 'default-cr-6', 6, { kind: 'child_workflow' }),
        step('p1', 'run-1', 'phase-1', 1, {
          parentRoundId: 'impl-r1',
          phaseNumber: 1,
          kind: 'phase',
        }),
        step('dev-s', 'run-1', 'default-phase-1', 1, { parentRoundId: 'p1-r1', phaseNumber: 1 }),
      ],
      rounds: [
        round('impl-r1', 'impl', 'run-1', 1),
        round('p1-r1', 'p1', 'run-1', 1),
        round('dev-r1', 'dev-s', 'run-1', 1),
      ],
      records,
      costs: recordCostsOf(records, [ses('dev', 'd1', 1.25)], []),
    });
    const [impl] = tree.runs[0]?.steps ?? [];
    expect(impl?.cost.usd).toBe(1.25);
    expect(impl?.rounds[0]?.cost.usd).toBe(1.25);
    expect(impl?.rounds[0]?.records).toEqual([]);
    expect(tree.runs[0]?.cost).toMatchObject({ usd: 1.25, records: 1 });
  });
});

// tokens-and-cost-everywhere 5.5: the timing report now splits each session by its own route, as the record costs
// above do — a key route's requests mark their estimated part, capped at the session total.
describe('activityCostOf — the timing report splits each session by its route', () => {
  it('splits a key-route session by its own requests, the session total winning', () => {
    expect(
      activityCostOf(
        [
          costSessionOf({
            id: 's',
            apiCostUsd: 0.8,
            authMode: 'api_key',
            metadata: {},
            model: 'm',
            tokensInput: 10,
            tokensOutput: 1,
          }),
        ],
        [
          { agentSessionId: 's', costUsd: 0.5, costSource: 'charged' },
          { agentSessionId: 's', costUsd: 0.25, costSource: 'estimated' },
        ],
      ),
    ).toEqual({
      usd: 0.8,
      chargedUsd: 0.55,
      estimatedUsd: 0.25,
      estimated: true,
      requests: 2,
      unpricedRequests: 0,
    });
  });
});

// CR-17: the footer's provenance for the session it shows, from its row and its own requests.
const footerRow = (over: Record<string, unknown>) =>
  costSessionOf({
    id: 's',
    apiCostUsd: 1,
    authMode: 'api_key',
    metadata: {},
    model: 'm',
    tokensInput: 10,
    tokensOutput: 1,
    ...over,
  });
const footerRequest = (costUsd: number, costSource: string) => ({
  costUsd,
  costSource,
  tokensCachedInput: 0,
});

describe('provenanceOf — how the footer session’s amount was arrived at', () => {
  it('reads charged, estimated, mixed, free and unpriced', () => {
    expect(provenanceOf(sessionCostOf(footerRow({}), []))).toBe('charged');
    expect(provenanceOf(sessionCostOf(footerRow({ authMode: 'subscription' }), []))).toBe(
      'estimated',
    );
    expect(provenanceOf(sessionCostOf(footerRow({}), [footerRequest(0.25, 'estimated')]))).toBe(
      'mixed',
    );
    expect(provenanceOf(sessionCostOf(footerRow({ apiCostUsd: 0, authMode: 'none' }), []))).toBe(
      'free',
    );
    expect(provenanceOf(sessionCostOf(footerRow({ apiCostUsd: null }), []))).toBe('unpriced');
  });

  it('a legacy row with a subscription link in its metadata reads estimated', () => {
    const legacy = footerRow({ authMode: null, metadata: { subscription: { harness: 'codex' } } });
    expect(legacy.hasSubscriptionLink).toBe(true);
    expect(provenanceOf(sessionCostOf(legacy, []))).toBe('estimated');
  });
});
