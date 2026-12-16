// The overview's facts on a two-run change request (activity-view-rework 6.1, 6.4): run 1
// restarted, run 2 shipped. A run's cost is the tree's own rollup, a step's its rounds' rollups
// added up (the owner line's rule, `stepCostOf`), spend over time is
// each record's own cost, the restart carries what run 1 cost, and only steps whose usual counted
// ten runs or more are compared; each step beside its usual, the run shown's work done again, and
// the models by record.

import { describe, expect, it } from 'vitest';
import { runTreeReader } from '@/change-requests/lib/runTree';
import type { CostRollup, RunStepNode } from '@/change-requests/lib/snapshotTypes';
import { rollupWithUsage } from '@/shared/lib/__fixtures__/usage';

import { BASELINES, journeySnapshot, OLD_PHASE, P1, P2 } from './__fixtures__/journeyRuns';
import {
  againstUsual,
  BASELINE_FLOOR,
  floorUsd,
  fmtCost,
  NO_COST,
  openTargetOf,
  overviewOf,
  type StepCost,
  sumRollups,
} from './facts';

// Every leaf step node of a run, containers opened, in tree order.
function leaves(steps: readonly RunStepNode[]): RunStepNode[] {
  return steps.flatMap((s) =>
    s.kind === 'child_workflow' || s.kind === 'phase'
      ? s.rounds.flatMap((r) => leaves(r.childSteps))
      : [s],
  );
}

describe('overviewOf — runs', () => {
  it('lists both runs oldest first; run 2 shipped and is the one shown', () => {
    const o = overviewOf(journeySnapshot(), null);
    expect(o.runs.map((r) => [r.number, r.endReason, r.shipped, r.shown])).toEqual([
      [1, 'restarted', false, false],
      [2, null, true, true],
    ]);
    expect(o.shown?.id).toBe('run-2');
  });

  it('a run’s cost is the rollup the tree serves; a step’s is its rounds’ rollups added up', () => {
    const snap = journeySnapshot();
    const o = overviewOf(snap, null);
    for (const node of runTreeReader(snap).runs()) {
      const fact = o.runs.find((r) => r.id === node.id);
      expect(fact?.cost).toBe(node.cost);
      // The fixture's step rollup is its rounds' sum, so the two rules agree on it.
      expect(fact?.steps.map((s) => s.cost)).toEqual(leaves(node.steps).map((s) => s.cost));
    }
    expect(o.runs.map((r) => r.cost.usd)).toEqual([3.5, 14]);
  });

  it('names each step, its phase and the activity type the card opens on', () => {
    const o = overviewOf(journeySnapshot(), null);
    expect(
      o.runs[0]?.steps.map((s) => [s.label, s.scope, s.stepKey, s.phaseId, s.activityType]),
    ).toEqual([
      ['Solution Architect', 'cr', 's0', null, 'solution_architect'],
      ['Phase 1 · Developer', 'phase', 'p0', OLD_PHASE, 'developer'],
      ['Local Verification + Final Reviewer', 'cr', 's2', null, 'cr_reviewer'],
    ]);
    expect(o.runs[1]?.steps.map((s) => s.phaseId)).toEqual([null, P1, P2, null, null]);
  });

  it('the restart starts run 2 and carries what run 1 cost', () => {
    const o = overviewOf(journeySnapshot(), null);
    expect(o.restarts).toHaveLength(1);
    const [r] = o.restarts;
    expect(r).toMatchObject({
      runNumber: 2,
      previousRunNumber: 1,
      previousEndReason: 'restarted',
      at: Date.UTC(2026, 0, 1, 3),
    });
    expect(r?.previousCost).toBe(o.runs[0]?.cost);
    expect(o.earlier).toEqual(o.runs[0]?.cost);
  });

  it('the total adds the runs; an unpriced cost is never $0', () => {
    const o = overviewOf(journeySnapshot(), null);
    expect(o.total).toMatchObject({ usd: 17.5, unpricedRecords: 1, unpricedKnownUsd: 0.4 });
    expect(fmtCost(o.total)).toBe('not priced, at least $17.90');
    expect(fmtCost(o.runs[0]?.cost ?? o.total)).toBe('not priced, at least $3.90');
    const oldDev = o.runs[0]?.steps.find((s) => s.stepKey === 'p0');
    expect(fmtCost(oldDev?.cost ?? o.total)).toBe('not priced, at least $0.40');
    // The shipped run is priced throughout: no step of it is named unpriced.
    expect(o.unpricedSteps).toEqual([]);
  });

  it('times the shipped run and finds its longest step', () => {
    const o = overviewOf(journeySnapshot(), null);
    expect(o.longestStep?.label).toBe('Phase 2 · Developer');
    expect(o.longestStep?.wallMs).toBe(2 * 3_600_000);
    expect(o.shown?.startedAt).toBe(Date.UTC(2026, 0, 1, 3));
    // Run 2 has not ended: its last record's end.
    expect(o.shown?.endedAt).toBe(Date.UTC(2026, 0, 1, 7, 31));
  });
});

describe('overviewOf — spend over time', () => {
  it('one point per costed record, by its createdAt, each its own cost', () => {
    const o = overviewOf(journeySnapshot(), null);
    expect(o.spend.map((p) => [p.recordId, p.usd, p.unpriced])).toEqual([
      ['old-design', 2, false],
      ['old-dev', 0, true],
      ['old-review', 1.5, false],
      ['design', 3, false],
      ['dev-p1', 4, false],
      ['dev-p2', 6, false],
      ['rev-final', 1, false],
    ]);
    expect(o.spend.at(-1)?.cumulativeUsd).toBe(o.total.usd);
  });
});

describe('overviewOf — against the usual', () => {
  it('compares only steps whose usual counted at least ten runs', () => {
    const o = overviewOf(journeySnapshot(), BASELINES);
    expect(BASELINE_FLOOR).toBe(10);
    // The developer across both phases ($10 against $3), the design ($3 against $1); the final
    // review is 20× its usual but counted 5 runs.
    expect(o.outliers.map((x) => [x.scope, x.stepKey, x.label])).toEqual([
      ['phase', 'p0', 'Developer'],
      ['cr', 's0', 'Solution Architect'],
    ]);
    // CR-17: the charged amount against the usual charged.
    expect(o.outliers[0]?.what).toBe('cost $10.00 against a usual charged $3.00');
    expect(o.averageRunUsd).toBe(8);
    expect(o.baselineRuns).toBe(40);
  });

  it('without baselines nothing is compared', () => {
    const o = overviewOf(journeySnapshot(), null);
    expect(o.outliers).toEqual([]);
    expect(o.averageRunUsd).toBeNull();
  });
});

// A record's session on a model, not priced.
function session(model: string) {
  return { model, tokensInput: 1, tokensOutput: 1, apiCostUsd: null };
}

describe('overviewOf — the charts', () => {
  it('every step any run reached, the run shown’s first, with what earlier runs spent on it', () => {
    const o = overviewOf(journeySnapshot(), BASELINES);
    expect(
      o.stepCosts.map((s) => [s.label, s.ran, floorUsd(s.cost), floorUsd(s.earlier), s.rounds]),
    ).toEqual([
      ['Solution Architect', true, 3, 2, 1],
      ['Developer', true, 10, 0.4, 2],
      ['Local Verification + Final Reviewer', true, 1, 1.5, 1],
      ['Closer', true, 0, 0, 1],
    ]);
    // The usual only from the floor up: the final review's five runs are not one.
    expect(o.stepCosts.map((s) => s.usual?.runs ?? null)).toEqual([12, 20, null, null]);
  });

  it('a step against its usual is the outlier rule "What stands out" reads', () => {
    const o = overviewOf(journeySnapshot(), BASELINES);
    const [design, dev] = o.stepCosts;
    if (design === undefined || dev === undefined) throw new Error('missing steps');
    expect(againstUsual(dev, 'cost')).toEqual({
      value: 10,
      usual: 3,
      ratio: 10 / 3,
      outlier: true,
    });
    expect(againstUsual(design, 'time')?.outlier).toBe(false);
    expect(againstUsual(dev, 'rounds')).toEqual({ value: 2, usual: 1, ratio: 2, outlier: false });
    expect(o.outliers.map((x) => x.stepKey)).toEqual(['p0', 's0']);
  });

  it('work done again: every round of a step in the run shown but its last', () => {
    const snap = journeySnapshot();
    const run2 = snap.runs?.find((r) => r.id === 'run-2');
    const design = run2?.steps[0];
    const first = design?.rounds[0];
    if (design === undefined || first === undefined) throw new Error('no design step');
    design.rounds = [first, { ...first, id: 'r2-design-2', number: 2, openedBy: 'send_back' }];
    const o = overviewOf(snap, null);
    expect(o.rework.usd).toBe(3);
    expect(o.runs[1]?.steps[0]?.reworkCost.usd).toBe(3);
    expect(overviewOf(journeySnapshot(), null).rework.records).toBe(0);
  });

  it('the models that did the work, by record, most money first; a record naming none is left out', () => {
    const snap = journeySnapshot();
    snap.crActivityRecords = snap.crActivityRecords.map((r) =>
      r.id === 'design' || r.id === 'rev-final' ? { ...r, session: session('opus') } : r,
    );
    snap.earlierRecords = (snap.earlierRecords ?? []).map((r) =>
      r.id === 'old-dev' ? { ...r, session: session('qwen') } : r,
    );
    const o = overviewOf(snap, null);
    expect(o.models.map((m) => [m.model, m.records, fmtCost(m.cost)])).toEqual([
      ['opus', 2, '$4.00'],
      ['qwen', 1, 'not priced, at least $0.40'],
    ]);
  });
});

describe('overviewOf — no tree', () => {
  it('a snapshot without runs has no run, no spend and no restart', () => {
    const snap = journeySnapshot();
    delete snap.runs;
    delete snap.currentRunId;
    const o = overviewOf(snap, BASELINES);
    expect(o.runs).toEqual([]);
    expect(o.spend).toEqual([]);
    expect(o.restarts).toEqual([]);
    expect(o.shown).toBeNull();
  });
});

describe('openTargetOf', () => {
  it('a change-request step opens on its node; a phase step on its phase node', () => {
    const snap = journeySnapshot();
    expect(openTargetOf(snap, 'run-1', 's2', null)).toEqual({
      activityType: 'cr_reviewer',
      nodeId: 's2',
    });
    expect(openTargetOf(snap, 'run-1', 'p0', OLD_PHASE)).toEqual({
      activityType: 'developer',
      nodeId: `phase-${OLD_PHASE}-p0`,
    });
    expect(openTargetOf(snap, 'run-1', 'p0', P1)).toBeNull();
    expect(openTargetOf(snap, 'run-9', 's0', null)).toBeNull();
  });
});

// CR-14's cost baseline (plan phase P1): the wording of a cost the page shows today, pinned as
// literal values before pricing changes. facts.ts is not edited by it. Every later edit to one of
// these expectations carries `// moved by <plan step id>: <why>` beside it.

// A one-record rollup, priced, closed and with nothing estimated unless it says otherwise.
function cost(over: Partial<Omit<CostRollup, 'usage'>>): CostRollup {
  return rollupWithUsage({
    usd: 0,
    estimatedUsd: 0,
    records: 1,
    unpricedRecords: 0,
    unpricedKnownUsd: 0,
    partialRecords: 0,
    ...over,
  });
}

describe('cost baseline — unknown, lower-bound and live wording', () => {
  it('fmtCost: priced, unknown and lower bound', () => {
    expect(fmtCost(cost({ usd: 1.2 }))).toBe('$1.20');
    // CHANGED by CR-17: an estimated part is marked, however small.
    expect(fmtCost(cost({ usd: 0.5195, estimatedUsd: 0.0045 }))).toBe('~$0.52');
    expect(fmtCost(cost({ unpricedRecords: 1 }))).toBe('not priced');
    expect(
      fmtCost(cost({ usd: 0.5, records: 2, unpricedRecords: 1, unpricedKnownUsd: 0.25 })),
    ).toBe('not priced, at least $0.75');
    expect(fmtCost(cost({ usd: 0.42, records: 2, unpricedRecords: 1 }))).toBe(
      'not priced, at least $0.42',
    );
  });

  it('fmtCost: a record still running is "so far"', () => {
    expect(fmtCost(cost({ usd: 1.2, partialRecords: 1 }))).toBe('$1.20 so far');
    expect(fmtCost(cost({ unpricedRecords: 1, partialRecords: 1 }))).toBe('not priced so far');
    expect(
      fmtCost(
        cost({
          usd: 0.5,
          records: 2,
          unpricedRecords: 1,
          unpricedKnownUsd: 0.25,
          partialRecords: 1,
        }),
      ),
    ).toBe('not priced, at least $0.75 so far');
  });

  it('overviewOf: an unknown run, a live run and their total', () => {
    const snap = journeySnapshot();
    snap.runs = (snap.runs ?? []).map((r) =>
      r.id === 'run-1'
        ? { ...r, cost: cost({ records: 3, unpricedRecords: 3 }) }
        : { ...r, cost: cost({ usd: 2.5, records: 5, partialRecords: 1 }) },
    );
    const o = overviewOf(snap, null);
    expect(o.runs.map((r) => fmtCost(r.cost))).toEqual(['not priced', '$2.50 so far']);
    expect(fmtCost(o.total)).toBe('not priced, at least $2.50 so far');
    expect(fmtCost(o.earlier)).toBe('not priced');
    expect(o.restarts.map((r) => fmtCost(r.previousCost))).toEqual(['not priced']);
  });
});

// A step usual on every measure, its spend charged and estimated alike unless told otherwise.
const usual = (over: Partial<NonNullable<StepCost['usual']>> = {}): StepCost['usual'] => ({
  scope: 'cr',
  stepKey: 's0',
  runs: 12,
  avgCostUsd: 1,
  avgChargedUsd: 1,
  avgEstimatedUsd: 1,
  estimatedRuns: 12,
  unpricedRecords: 0,
  avgWallMs: null,
  timedRuns: 0,
  avgRounds: 1,
  ...over,
});
const step = (rollup: CostRollup, over: Partial<StepCost> = {}): StepCost => ({
  scope: 'cr',
  stepKey: 's0',
  label: 'Solution Architect',
  ran: true,
  cost: rollup,
  earlier: NO_COST,
  rounds: 1,
  wallMs: null,
  usual: usual(),
  ...over,
});

// CR-17 (R3, D7): spend compared like with like, and every figure an estimate is in marked `~`.
describe('charged and estimated, apart', () => {
  it('fmtCost marks ~ wherever an estimate contributes to an amount or a lower bound', () => {
    expect(fmtCost(cost({ usd: 0.8, estimatedUsd: 0.8 }))).toBe('~$0.80');
    expect(fmtCost(cost({ usd: 1.24, estimatedUsd: 0.24 }))).toBe('~$1.24');
    // The estimate is only in the unpriced sibling's known part: the ~ stays.
    expect(
      fmtCost(
        cost({
          usd: 0.5,
          records: 2,
          unpricedRecords: 1,
          unpricedKnownUsd: 0.25,
          unpricedKnownEstimatedUsd: 0.25,
        }),
      ),
    ).toBe('not priced, at least ~$0.75');
    expect(fmtCost(cost({ usd: 0.8, estimatedUsd: 0.8, partialRecords: 1 }))).toBe('~$0.80 so far');
  });

  it('a wholly estimated step never flags against the charged usual; it compares its estimate', () => {
    const subscription = step(cost({ usd: 3, estimatedUsd: 3 }));
    expect(againstUsual(subscription, 'cost')).toEqual({
      value: 0,
      usual: 1,
      ratio: 0,
      outlier: false,
    });
    expect(againstUsual(subscription, 'estimated')).toEqual({
      value: 3,
      usual: 1,
      ratio: 3,
      outlier: true,
    });
  });

  it('a charged step over twice its usual charged is an outlier; the over-$1 rule still holds', () => {
    expect(againstUsual(step(cost({ usd: 2.5 })), 'cost')?.outlier).toBe(true);
    // Twice the usual but not over $1.
    expect(
      againstUsual(step(cost({ usd: 0.9 }), { usual: usual({ avgChargedUsd: 0.3 }) }), 'cost')
        ?.outlier,
    ).toBe(false);
    // Over $1 but under twice the usual.
    expect(againstUsual(step(cost({ usd: 1.5 })), 'cost')?.outlier).toBe(false);
  });

  it('no estimated usual until a fully priced run set one', () => {
    const subscription = step(cost({ usd: 3, estimatedUsd: 3 }), {
      usual: usual({ avgEstimatedUsd: 0, estimatedRuns: 0 }),
    });
    expect(againstUsual(subscription, 'estimated')).toBeNull();
  });

  it('a lower bound an older server never split is no comparison, never the combined amount', () => {
    const old = step(cost({ usd: 2, records: 2, unpricedRecords: 1, unpricedKnownUsd: 1 }));
    expect(againstUsual(old, 'cost')).toBeNull();
    expect(againstUsual(old, 'estimated')).toBeNull();
  });

  it('sums the additive fields, and leaves one an older server never sent absent', () => {
    const summed = sumRollups([
      cost({ usd: 1, unpricedKnownEstimatedUsd: 0.1, tokens: { in: 5, cached: 1, out: 2 } }),
      cost({ usd: 2, unpricedKnownEstimatedUsd: 0.2, tokens: { in: 7, cached: 3, out: 4 } }),
    ]);
    expect(summed).toMatchObject({
      usd: 3,
      unpricedKnownEstimatedUsd: expect.closeTo(0.3, 10) as number,
      tokens: { in: 12, cached: 4, out: 6 },
    });
    const mixed = sumRollups([cost({ usd: 1 }), cost({ usd: 2, unpricedKnownEstimatedUsd: 0 })]);
    expect(mixed.unpricedKnownEstimatedUsd).toBeUndefined();
    expect(mixed.tokens).toBeUndefined();
  });
});
