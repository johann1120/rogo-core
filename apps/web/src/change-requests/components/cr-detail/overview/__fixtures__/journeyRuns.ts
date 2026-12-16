// A change request on two runs, priced, for the overview's specs (activity-view-rework 6.4):
// run 1 designed, developed phase 1 (on a subscription: not priced, $0.40 known) and reviewed once,
// then was restarted; run 2 designed again, developed two phases, reviewed and closed with a pull
// request — the run that shipped. Run 1's records reach the page only in `earlierRecords`. Every
// rollup in the tree is added up from its records' costs here, the way the api serves them.

import { combineUsage, NO_USAGE, type RunBaselinesWire } from '@rogo/api-schemas';

import { ref, round, run, runStep } from '@/shared/lib/__fixtures__/runTree';
import {
  activityStep,
  definition,
  phase,
  record,
  snapshot,
} from '@/shared/lib/__fixtures__/snapshot';
import { recordWithUsage } from '@/shared/lib/__fixtures__/usage';

import type {
  ActivityRecordRow,
  CostRollup,
  CrSnapshot,
  RecordCost,
  RunNode,
  RunStepNode,
  StepRoundNode,
} from '../../../../lib/snapshotTypes';
import {
  CODE_REVIEW,
  DESIGN,
  DEVELOP,
  FINAL_REVIEW,
  IMPLEMENTATION,
} from '../../__fixtures__/finalReviewRuns';

export const CLOSE = activityStep({ id: 's3', stepIndex: 3, activityType: 'cr_closer' });

export const P1 = 'phase-row-1';
export const P2 = 'phase-row-2';
export const OLD_PHASE = 'phase-row-gone';

export function priced(usd: number): RecordCost {
  return recordWithUsage({
    usd,
    unpriced: false,
    chargedUsd: usd,
    estimatedUsd: 0,
    knownUsd: usd,
    sessions: 1,
    unpricedSessions: 0,
    requests: 3,
    unpricedRequests: 0,
    partial: false,
    // CR-17: every record's tokens and cache completeness.
    tokens: { in: 1000, cached: 400, out: 100 },
    unknownCachedSessions: 0,
  });
}

export function notPriced(knownUsd: number): RecordCost {
  return recordWithUsage({
    usd: null,
    unpriced: true,
    // What is known of it, split by route: charged + estimated = knownUsd.
    chargedUsd: knownUsd,
    estimatedUsd: 0,
    knownUsd,
    sessions: 1,
    unpricedSessions: 1,
    requests: 3,
    unpricedRequests: 3,
    partial: false,
    tokens: { in: 1000, cached: 0, out: 100 },
    unknownCachedSessions: 1,
  });
}

const hour = (h: number, m = 0): string => new Date(Date.UTC(2026, 0, 1, h, m)).toISOString();

function rec(
  id: string,
  activityType: string,
  from: [number, number],
  to: [number, number],
  phaseId: string | null = null,
  over?: Partial<ActivityRecordRow>,
): ActivityRecordRow {
  return record({
    id,
    activityType,
    phaseId,
    startedAt: hour(...from),
    completedAt: hour(...to),
    ...over,
  });
}

// Run 1.
const oldDesign = rec('old-design', 'solution_architect', [0, 0], [0, 30]);
const oldDev = rec('old-dev', 'developer', [0, 40], [0, 55], OLD_PHASE);
const oldReview = rec('old-review', 'cr_reviewer', [1, 0], [1, 30]);
// Run 2.
const design = rec('design', 'solution_architect', [3, 0], [3, 40]);
const devP1 = rec('dev-p1', 'developer', [4, 0], [5, 0], P1);
const devP2 = rec('dev-p2', 'developer', [5, 0], [7, 0], P2);
const lvFinal = rec('lv-final', 'local_verification', [7, 0], [7, 5]);
const reviewFinal = rec('rev-final', 'cr_reviewer', [7, 5], [7, 20]);
const closer = rec('close', 'cr_closer', [7, 30], [7, 31], null, {
  outputData: { prUrl: 'https://github.com/o/r/pull/9' },
});

// Each record's cost; a record that filed no session has none.
const COSTS = new Map<string, RecordCost>([
  ['old-design', priced(2)],
  ['old-dev', notPriced(0.4)],
  ['old-review', priced(1.5)],
  ['design', priced(3)],
  ['dev-p1', priced(4)],
  ['dev-p2', priced(6)],
  ['rev-final', priced(1)],
]);

const ZERO: CostRollup = {
  usd: 0,
  estimatedUsd: 0,
  records: 0,
  unpricedRecords: 0,
  unpricedKnownUsd: 0,
  unpricedKnownEstimatedUsd: 0,
  partialRecords: 0,
  tokens: { in: 0, cached: 0, out: 0 },
  unknownCachedSessions: 0,
  usage: NO_USAGE,
};

const tokensOf = (rollup: CostRollup) => rollup.tokens ?? { in: 0, cached: 0, out: 0 };

function add(a: CostRollup, b: CostRollup): CostRollup {
  return {
    usd: a.usd + b.usd,
    estimatedUsd: a.estimatedUsd + b.estimatedUsd,
    records: a.records + b.records,
    unpricedRecords: a.unpricedRecords + b.unpricedRecords,
    unpricedKnownUsd: a.unpricedKnownUsd + b.unpricedKnownUsd,
    unpricedKnownEstimatedUsd:
      (a.unpricedKnownEstimatedUsd ?? 0) + (b.unpricedKnownEstimatedUsd ?? 0),
    partialRecords: a.partialRecords + b.partialRecords,
    tokens: {
      in: tokensOf(a).in + tokensOf(b).in,
      cached: tokensOf(a).cached + tokensOf(b).cached,
      out: tokensOf(a).out + tokensOf(b).out,
    },
    unknownCachedSessions: (a.unknownCachedSessions ?? 0) + (b.unknownCachedSessions ?? 0),
    usage: combineUsage([a.usage, b.usage]),
  };
}

function ofCost(cost: RecordCost | null): CostRollup {
  if (cost === null) return ZERO;
  return {
    usd: cost.usd ?? 0,
    estimatedUsd: cost.unpriced ? 0 : cost.estimatedUsd,
    records: 1,
    unpricedRecords: cost.unpriced ? 1 : 0,
    unpricedKnownUsd: cost.unpriced ? cost.knownUsd : 0,
    unpricedKnownEstimatedUsd: cost.unpriced ? cost.estimatedUsd : 0,
    partialRecords: cost.partial ? 1 : 0,
    tokens: cost.tokens ?? { in: 0, cached: 0, out: 0 },
    unknownCachedSessions: cost.unknownCachedSessions ?? 0,
    usage: cost.usage,
  };
}

// The records' costs on their refs, every round, step and run rolled up from them.
function priceRound(r: StepRoundNode): StepRoundNode {
  const records = r.records.map((x) => ({ ...x, cost: COSTS.get(x.id) ?? null }));
  const childSteps = r.childSteps.map((x) => priceStep(x));
  const cost = [...records.map((x) => ofCost(x.cost)), ...childSteps.map((s) => s.cost)].reduce(
    (a, b) => add(a, b),
    ZERO,
  );
  return { ...r, records, childSteps, cost };
}

function priceStep(s: RunStepNode): RunStepNode {
  const rounds = s.rounds.map((x) => priceRound(x));
  return { ...s, rounds, cost: rounds.map((r) => r.cost).reduce((a, b) => add(a, b), ZERO) };
}

function priceRun(r: RunNode): RunNode {
  const steps = r.steps.map((x) => priceStep(x));
  return { ...r, steps, cost: steps.map((s) => s.cost).reduce((a, b) => add(a, b), ZERO) };
}

function phaseStep(n: number, phaseId: string, children: readonly RunStepNode[]): RunStepNode {
  return runStep(
    `phase-${String(n)}`,
    [round(`r-${phaseId}`, 1, [], { phaseId, childSteps: [...children] })],
    { kind: 'phase', phaseNumber: n },
  );
}

function impl(id: string, phases: readonly RunStepNode[]): RunStepNode {
  return runStep('s1', [round(id, 1, [], { childSteps: [...phases] })], {
    kind: 'child_workflow',
  });
}

export function journeySnapshot(over?: Partial<CrSnapshot>): CrSnapshot {
  const run1 = run(
    'run-1',
    1,
    [
      runStep('s0', [round('r1-design', 1, [oldDesign])]),
      impl('r1-impl', [
        phaseStep(1, OLD_PHASE, [
          runStep('p0', [round('r1-p1-dev', 1, [oldDev], { phaseId: OLD_PHASE })]),
        ]),
      ]),
      runStep('s2', [round('r1-final', 1, [oldReview], { gateCycle: 1 })], { kind: 'gate_cycle' }),
    ],
    { startedAt: hour(0), endedAt: hour(2), endReason: 'restarted' },
  );
  const run2 = run(
    'run-2',
    2,
    [
      runStep('s0', [round('r2-design', 1, [design])]),
      impl('r2-impl', [
        phaseStep(1, P1, [runStep('p0', [round('r2-p1-dev', 1, [devP1], { phaseId: P1 })])]),
        phaseStep(2, P2, [runStep('p0', [round('r2-p2-dev', 1, [devP2], { phaseId: P2 })])]),
      ]),
      runStep(
        's2',
        [
          {
            ...round('r2-final', 1, [], { gateCycle: 1 }),
            records: [ref(lvFinal), ref(reviewFinal)],
          },
        ],
        { kind: 'gate_cycle' },
      ),
      runStep('s3', [round('r2-close', 1, [closer])]),
    ],
    { startedAt: hour(3), current: true },
  );
  return snapshot({
    workflowDefinition: definition([DESIGN, IMPLEMENTATION, FINAL_REVIEW, CLOSE]),
    phaseWorkflowDefinition: definition([DEVELOP, CODE_REVIEW]),
    phases: [
      { phase: phase({ id: P1, phaseNumber: 1 }), activityRecords: [devP1] },
      { phase: phase({ id: P2, phaseNumber: 2 }), activityRecords: [devP2] },
    ],
    crActivityRecords: [design, lvFinal, reviewFinal, closer],
    earlierRecords: [oldDesign, oldDev, oldReview],
    runs: [priceRun(run1), priceRun(run2)],
    currentRunId: 'run-2',
    unplaced: [],
    activities: [
      { activityType: 'solution_architect', displayName: 'Solution Architect' },
      { activityType: 'developer', displayName: 'Developer' },
      { activityType: 'local_verification', displayName: 'Local Verification' },
      { activityType: 'cr_reviewer', displayName: 'Final Reviewer' },
      { activityType: 'cr_closer', displayName: 'Closer' },
    ],
    ...over,
  });
}

// The usual: the design step (12 runs) and the phase developer (20 runs) are compared; the final
// review counted only 5 runs, under the floor, so it is never an outlier however far off it is.
export const BASELINES: RunBaselinesWire = {
  from: '2025-12-02T00:00:00.000Z',
  to: '2026-01-01T00:00:00.000Z',
  runs: 40,
  averageRun: {
    costUsd: 8,
    chargedUsd: 8,
    estimatedUsd: 0,
    estimatedRuns: 37,
    unpricedRecords: 3,
    wallMs: 4 * 3_600_000,
    timedRuns: 40,
  },
  steps: [
    {
      scope: 'cr',
      stepKey: 's0',
      runs: 12,
      avgCostUsd: 1,
      // Every run's spend on this step was charged (CR-17).
      avgChargedUsd: 1,
      avgEstimatedUsd: 0,
      estimatedRuns: 12,
      unpricedRecords: 0,
      avgWallMs: 30 * 60_000,
      timedRuns: 12,
      avgRounds: 1,
    },
    {
      scope: 'cr',
      stepKey: 's2',
      runs: 5,
      avgCostUsd: 0.05,
      avgChargedUsd: 0.05,
      avgEstimatedUsd: 0,
      estimatedRuns: 5,
      unpricedRecords: 0,
      avgWallMs: 60_000,
      timedRuns: 5,
      avgRounds: 1,
    },
    {
      scope: 'phase',
      stepKey: 'p0',
      runs: 20,
      avgCostUsd: 3,
      avgChargedUsd: 3,
      avgEstimatedUsd: 0,
      estimatedRuns: 20,
      unpricedRecords: 0,
      avgWallMs: 2 * 3_600_000,
      timedRuns: 20,
      avgRounds: 1,
    },
  ],
};
