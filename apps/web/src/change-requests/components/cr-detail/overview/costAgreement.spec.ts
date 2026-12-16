// The overview and the step cards say one thing about a step (activity-view-rework 6.6): on the
// two-run journey, every step of both runs costs, takes and counts on the overview exactly what the
// card it opens shows on its owner line — a step's cost is its rounds' rollups added up
// (`stepCostOf`) on both — and a run's cost is what its steps' owner lines add up to.

import { describe, expect, it } from 'vitest';
import { runTreeReader } from '@/change-requests/lib/runTree';
import type {
  CostRollup,
  CrSnapshot,
  RunStepNode,
  WorkflowStepRow,
} from '@/change-requests/lib/snapshotTypes';
import { ref } from '@/shared/lib/__fixtures__/runTree';
import { record } from '@/shared/lib/__fixtures__/snapshot';
import { rollupWithUsage } from '@/shared/lib/__fixtures__/usage';
import { formatUsd } from '@/shared/lib/formatUsd';

import { type OwnerLineFacts, ownerLineFacts } from '../summary/OwnerLine';
import { journeySnapshot, notPriced } from './__fixtures__/journeyRuns';
import { floorUsd, fmtCost, NO_COST, overviewOf, type StepFact, sumRollups } from './facts';

// The workflow step a step fact names, from the table of its scope.
function definitionOf(snap: CrSnapshot, step: StepFact): WorkflowStepRow {
  const table =
    step.scope === 'cr' ? snap.workflowDefinition.steps : snap.phaseWorkflowDefinition.steps;
  const def = table.find((s) => s.id === step.stepKey);
  if (def === undefined) throw new Error(`no definition for ${step.stepKey}`);
  return def;
}

// What the card opened on this step of this run puts on its owner line.
function ownerLineOf(snap: CrSnapshot, runId: string, step: StepFact): OwnerLineFacts {
  const rounds = runTreeReader(snap).step(definitionOf(snap, step), step.phaseId, runId).rounds;
  return ownerLineFacts({ rounds, baseline: null, nowMs: null });
}

// The text the owner line's cost shows.
function ownerText(facts: OwnerLineFacts): string {
  return fmtCost(facts.rollup ?? NO_COST);
}

// The least an owner line's cost says the step cost.
function floorOf(facts: OwnerLineFacts): number {
  if (facts.cost === null) return 0;
  return facts.cost.kind === 'priced' ? facts.cost.usd : facts.cost.atLeastUsd;
}

const snap = journeySnapshot();
const overview = overviewOf(snap, null);
const steps = overview.runs.flatMap((run) => run.steps.map((step) => ({ run, step })));

describe('the overview and the step cards’ owner lines agree', () => {
  it('covers every step of both runs', () => {
    expect(overview.runs.map((r) => r.steps.length)).toEqual([3, 5]);
  });

  it.each<[string, string, StepFact]>(
    steps.map(({ run, step }) => [`run ${String(run.number)} · ${step.label}`, run.id, step]),
  )('%s: one cost, one time, one round count', (_name, runId, fact) => {
    const owner = ownerLineOf(snap, runId, fact);
    if (fact.cost.records === 0) {
      // A step no session was filed for (the closer): no cost on the card, none on the overview.
      expect(owner.cost).toBeNull();
      expect(floorUsd(fact.cost)).toBe(0);
    } else {
      if (owner.cost === null) throw new Error('the card shows no cost');
      expect(ownerText(owner)).toBe(fmtCost(fact.cost));
      expect(formatUsd(floorOf(owner))).toBe(formatUsd(floorUsd(fact.cost)));
      expect(owner.cost.kind === 'unpriced').toBe(fact.cost.unpricedRecords > 0);
    }
    expect(owner.wallMs).toBe(fact.wallMs);
    expect(owner.rounds).toBe(fact.rounds);
  });

  it('a step whose served rollup is off from its rounds’ (rounded apart) still reads one way', () => {
    // The api rounds each rollup on its own, so a step's may differ from its rounds' sum by a
    // rounding: both sides read the rounds, never the step's own.
    const off: CrSnapshot = {
      ...snap,
      runs: (snap.runs ?? []).map((run) => ({
        ...run,
        steps: run.steps.map((s) =>
          s.stepKey === 's0' ? { ...s, cost: { ...s.cost, usd: s.cost.usd + 0.006 } } : s,
        ),
      })),
    };
    for (const run of overviewOf(off, null).runs) {
      const design = run.steps.find((s) => s.stepKey === 's0');
      if (design === undefined) throw new Error('no design step');
      const owner = ownerLineOf(off, run.id, design);
      if (owner.cost === null) throw new Error('the card shows no cost');
      expect(ownerText(owner)).toBe(fmtCost(design.cost));
    }
  });

  it('a run costs what its steps’ owner lines add up to', () => {
    for (const run of overview.runs) {
      const lines = run.steps.map((s) => ownerLineOf(snap, run.id, s));
      const added = lines.reduce((n, l) => n + floorOf(l), 0);
      expect(formatUsd(added)).toBe(formatUsd(floorUsd(run.cost)));
      const steps: CostRollup = sumRollups(run.steps.map((s) => s.cost));
      expect(fmtCost(steps)).toBe(fmtCost(run.cost));
    }
    expect(overview.runs.map((r) => fmtCost(r.cost))).toEqual([
      'not priced, at least $3.90',
      '$14.00',
    ]);
  });

  it('a step with priced and unpriced records reads "not priced, at least $x" on both sides', () => {
    // Run 2's design ran again on a subscription in its round: $3.00 priced beside $0.50 known.
    const retry = record({
      id: 'design-retry',
      activityType: 'solution_architect',
      startedAt: '2026-01-01T03:40:00.000Z',
      completedAt: '2026-01-01T03:50:00.000Z',
    });
    const mixed: CostRollup = sumRollups([
      rollupWithUsage({ ...NO_COST, usd: 3, records: 1 }),
      rollupWithUsage({ ...NO_COST, records: 1, unpricedRecords: 1, unpricedKnownUsd: 0.5 }),
    ]);
    const addRetry = (step: RunStepNode): RunStepNode => ({
      ...step,
      cost: mixed,
      rounds: step.rounds.map((r) => ({
        ...r,
        cost: mixed,
        records: [...r.records, { ...ref(retry), cost: notPriced(0.5) }],
      })),
    });
    const withRetry: CrSnapshot = {
      ...snap,
      crActivityRecords: [...snap.crActivityRecords, retry],
      runs: (snap.runs ?? []).map((run) =>
        run.id === 'run-2'
          ? { ...run, steps: run.steps.map((s) => (s.stepKey === 's0' ? addRetry(s) : s)) }
          : run,
      ),
    };
    const run = overviewOf(withRetry, null).runs.find((r) => r.id === 'run-2');
    const design = run?.steps.find((s) => s.stepKey === 's0');
    if (run === undefined || design === undefined) throw new Error('no design step in run 2');
    const owner = ownerLineOf(withRetry, run.id, design);
    expect(owner.cost?.kind).toBe('unpriced');
    expect(ownerText(owner)).toBe('not priced, at least $3.50');
    expect(fmtCost(design.cost)).toBe(ownerText(owner));
  });
});
