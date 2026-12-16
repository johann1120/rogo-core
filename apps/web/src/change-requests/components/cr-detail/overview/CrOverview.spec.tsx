// @vitest-environment jsdom
// The overview page (activity-view-rework 6.2, 6.4): what stands out, each step
// against its usual, what the money bought, where it went, the models, and every earlier run, with
// and without the usual; an earlier run's step opens with its run, step
// and phase; the costs it prints are the tree's rollups.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ActivityRecordRow,
  CostRollup,
  CrSnapshot,
  RunStepNode,
  StepRoundNode,
} from '@/change-requests/lib/snapshotTypes';
import { recordWithUsage, rollupWithUsage } from '@/shared/lib/__fixtures__/usage';

import { BASELINES, journeySnapshot, OLD_PHASE } from './__fixtures__/journeyRuns';
import { CrOverviewView } from './CrOverview';
import { fmtCost } from './facts';

afterEach(cleanup);

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('missing');
  return value;
}

describe('CrOverview', () => {
  it('leads with what is off the usual: what stands out, each step against its usual', () => {
    render(
      <CrOverviewView snapshot={journeySnapshot()} baselines={BASELINES} onOpenStep={vi.fn()} />,
    );
    const standsOut = screen.getByTestId('overview-stands-out').textContent;
    expect(standsOut).toContain('Developer: 3.3× usual');
    expect(standsOut).toContain('Solution Architect: 3.0× usual');
    expect(standsOut).toContain('The real cost is higher');
    expect(standsOut).not.toContain('Local Verification + Final Reviewer');
    // Furthest off first, both outliers flagged; the final review is under the floor, not compared.
    const rows = within(screen.getByTestId('overview-vs-usual')).getAllByRole('listitem');
    expect(rows.map((r) => [r.textContent, r.dataset['outlier']])).toEqual([
      ['Developer3.3×', 'true'],
      ['Solution Architect3.0×', 'true'],
    ]);
    expect(screen.getByTestId('overview-usual').textContent).toContain('40 runs');
  });

  it('each step against its usual on time and rounds', () => {
    render(
      <CrOverviewView snapshot={journeySnapshot()} baselines={BASELINES} onOpenStep={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('radio', { name: 'Time' }));
    const time = within(screen.getByTestId('overview-vs-usual')).getAllByRole('listitem');
    // Developer: 3h against 2h; Solution Architect: 40m against 30m — neither twice its usual.
    expect(time.map((r) => [r.textContent, r.dataset['outlier']])).toEqual([
      ['Developer1.5×', 'false'],
      ['Solution Architect1.3×', 'false'],
    ]);
    fireEvent.click(screen.getByRole('radio', { name: 'Rounds' }));
    const rounds = within(screen.getByTestId('overview-vs-usual')).getAllByRole('listitem');
    // Two rounds (phase 1 and phase 2) against a usual one: twice, but under three is no outlier.
    expect(rounds.map((r) => [r.textContent, r.dataset['outlier']])).toEqual([
      ['Developer2.0×', 'false'],
      ['Solution Architect1.0×', 'false'],
    ]);
  });

  it('what the money bought, where it went and which models did the work', () => {
    render(
      <CrOverviewView snapshot={journeySnapshot()} baselines={BASELINES} onOpenStep={vi.fn()} />,
    );
    const parts = screen.getAllByTestId('overview-money-part').map((p) => p.textContent);
    expect(parts).toEqual(['$14.00 78%went into the result', '$3.90 22%thrown away on restarts']);
    const bars = within(screen.getByTestId('overview-money-bars'))
      .getAllByRole('listitem')
      .map((li) => li.textContent);
    // tokens-and-cost-everywhere 5.1: each step's tokens beside its money.
    expect(bars).toEqual([
      'Developernot priced, at least $10.40 · 3.3k tokens (300 out)',
      'Solution Architect$5.00 · 2.2k tokens (200 out)',
      'Local Verification + Final Reviewer$2.50 · 2.2k tokens (200 out)',
    ]);
    expect(screen.getByText('No record names a model.')).toBeTruthy();
  });

  it('renders without the usual: nothing compared', () => {
    render(<CrOverviewView snapshot={journeySnapshot()} baselines={null} onOpenStep={vi.fn()} />);
    // The unpriced record still stands out; no step is compared.
    const standsOut = screen.getByTestId('overview-stands-out').textContent;
    expect(standsOut).toContain('The real cost is higher');
    expect(standsOut).not.toContain('usual');
    expect(screen.getByTestId('overview-vs-usual-none').textContent).toContain(
      'the usual is not read',
    );
    expect(screen.getByTestId('overview-usual').textContent).toBe(
      'No usual to compare against yet.',
    );
  });

  it('a change request with no run says so', () => {
    const snap = journeySnapshot();
    delete snap.runs;
    delete snap.currentRunId;
    render(<CrOverviewView snapshot={snap} baselines={null} onOpenStep={vi.fn()} />);
    expect(screen.getByTestId('cr-overview').textContent).toContain('No run yet');
    expect(screen.queryByTestId('overview-stands-out')).toBeNull();
  });

  it('lists every earlier run with its end reason and cost; its steps open with run, step and phase', () => {
    const onOpenStep = vi.fn();
    const snap = journeySnapshot();
    render(<CrOverviewView snapshot={snap} baselines={null} onOpenStep={onOpenStep} />);
    const runs = screen.getAllByTestId('overview-earlier-run');
    expect(runs).toHaveLength(1);
    const run1 = must(runs[0]);
    const run1Cost = snap.runs?.find((r) => r.id === 'run-1')?.cost;
    if (run1Cost === undefined) throw new Error('no run 1');
    expect(run1.textContent).toContain('Run 1');
    expect(run1.textContent).toContain('restarted');
    expect(run1.textContent).toContain(fmtCost(run1Cost));
    const steps = within(run1).getAllByTestId('overview-open-step');
    expect(steps.map((s) => s.textContent)).toEqual([
      'Solution Architect',
      'Phase 1 · Developer',
      'Local Verification + Final Reviewer',
    ]);
    fireEvent.click(must(steps[1]));
    expect(onOpenStep).toHaveBeenCalledWith('run-1', 'p0', OLD_PHASE);
    fireEvent.click(must(steps[2]));
    expect(onOpenStep).toHaveBeenLastCalledWith('run-1', 's2', null);
  });

  it('each earlier step prints the cost its tree rollup holds', () => {
    const snap = journeySnapshot();
    render(<CrOverviewView snapshot={snap} baselines={null} onOpenStep={vi.fn()} />);
    const rows = within(must(screen.getAllByTestId('overview-earlier-run')[0]))
      .getAllByRole('listitem')
      .map((li) => li.textContent);
    expect(rows).toEqual([
      'Solution Architect1 round$2.00 · 1.1k tokens (100 out)',
      'Phase 1 · Developer1 roundnot priced, at least $0.40 · 1.1k tokens (100 out)',
      'Local Verification + Final Reviewer1 round$1.50 · 1.1k tokens (100 out)',
    ]);
  });
});

// CR-17 (D7, D9): the design step's spend made wholly an estimate — work on a plan — in every run.
const estimate = (cost: CostRollup): CostRollup =>
  rollupWithUsage({ ...cost, estimatedUsd: cost.usd });
function estimatedRound(round: StepRoundNode): StepRoundNode {
  return {
    ...round,
    cost: estimate(round.cost),
    records: round.records.map((r) =>
      r.cost === null
        ? r
        : {
            ...r,
            cost: recordWithUsage({ ...r.cost, chargedUsd: 0, estimatedUsd: r.cost.knownUsd }),
          },
    ),
    childSteps: round.childSteps.map((s) => estimatedStep(s)),
  };
}
function estimatedStep(step: RunStepNode): RunStepNode {
  return step.stepKey === 's0'
    ? { ...step, cost: estimate(step.cost), rounds: step.rounds.map((r) => estimatedRound(r)) }
    : step;
}
function designOnAPlan() {
  const snap = journeySnapshot();
  snap.runs = (snap.runs ?? []).map((run) => ({
    ...run,
    steps: run.steps.map((s) => estimatedStep(s)),
  }));
  return snap;
}
const PLAN_USUAL = {
  ...BASELINES,
  steps: BASELINES.steps.map((s) =>
    s.stepKey === 's0' ? { ...s, avgChargedUsd: 0, avgEstimatedUsd: 1, estimatedRuns: 12 } : s,
  ),
};

// tokens-and-cost-everywhere 5.1: the spend, each model and each step carry their tokens; a cache
// no session reported reads unknown in the tooltip, never 0.
function withModels(snap: CrSnapshot, models: Readonly<Record<string, string>>): CrSnapshot {
  const named = (r: ActivityRecordRow): ActivityRecordRow => {
    const model = models[r.id];
    if (model === undefined) return r;
    return {
      ...r,
      session: { model, tokensInput: 1000, tokensOutput: 100, apiCostUsd: null },
    };
  };
  return {
    ...snap,
    crActivityRecords: snap.crActivityRecords.map((r) => named(r)),
    phases: snap.phases.map((p) => ({
      ...p,
      activityRecords: p.activityRecords.map((r) => named(r)),
    })),
    earlierRecords: (snap.earlierRecords ?? []).map((r) => named(r)),
  };
}

describe('CrOverview — tokens beside the money', () => {
  it('the spend says its tokens; its tooltip splits charged from estimated and says the cache', () => {
    render(
      <CrOverviewView snapshot={journeySnapshot()} baselines={BASELINES} onOpenStep={vi.fn()} />,
    );
    const spend = screen.getByTestId('overview-spend');
    expect(spend.textContent).toBe('not priced, at least $17.90 · 7.7k tokens (700 out)');
    const tooltip = spend.getAttribute('title') ?? '';
    expect(tooltip).toContain('charged $17.90');
    // Run 1's developer reported no cache: counted apart, never as 0.
    expect(tooltip).toContain('7,000 in (2,400 cached; cache unknown for 1 session) · 700 out');
  });

  it('each model shows its records, money and tokens', () => {
    const snap = withModels(journeySnapshot(), {
      design: 'claude-opus-5-5',
      'old-design': 'claude-opus-5-5',
      'old-dev': 'gpt-6.1-sol',
    });
    render(<CrOverviewView snapshot={snap} baselines={BASELINES} onOpenStep={vi.fn()} />);
    const models = within(screen.getByTestId('overview-models')).getAllByRole('listitem');
    expect(models.map((m) => m.textContent)).toEqual([
      'claude-opus-5-52 records · $5.00 · 2.2k tokens (200 out)',
      'gpt-6.1-sol1 record · not priced, at least $0.40 · 1.1k tokens (100 out)',
    ]);
    const sol = within(must(models[1])).getByText(/1 record/);
    expect(sol.getAttribute('title')).toContain('1,000 in (cache unknown for 1 session) · 100 out');
  });
});

describe('CrOverview — charged and estimated apart', () => {
  it('draws no usual tick on the money bars and names the usual charged', () => {
    render(
      <CrOverviewView snapshot={journeySnapshot()} baselines={BASELINES} onOpenStep={vi.fn()} />,
    );
    const bars = screen.getByTestId('overview-money-bars');
    expect(bars.querySelectorAll('span.absolute')).toHaveLength(0);
    expect(screen.queryByText('usual for the step')).toBeNull();
    expect(screen.getByText('warning colour: over twice the usual charged')).toBeTruthy();
    const developer = within(bars)
      .getAllByRole('listitem')
      .find((li) => li.textContent.startsWith('Developer'));
    expect(developer?.getAttribute('title')).toContain('usual charged $3.00');
    expect(developer?.dataset['outlier']).toBe('true');
  });

  it('an estimated step reads ~ and is never styled over the charged usual', () => {
    render(
      <CrOverviewView snapshot={designOnAPlan()} baselines={PLAN_USUAL} onOpenStep={vi.fn()} />,
    );
    const design = within(screen.getByTestId('overview-money-bars'))
      .getAllByRole('listitem')
      .find((li) => li.textContent.startsWith('Solution Architect'));
    expect(design?.textContent).toBe('Solution Architect~$5.00 · 2.2k tokens (200 out)');
    expect(design?.dataset['outlier']).toBe('false');
    // On cost it is no outlier (nothing charged); on the estimate it is, 3× its usual estimate.
    const onCost = within(screen.getByTestId('overview-vs-usual')).getAllByRole('listitem');
    expect(onCost.map((r) => r.textContent)).not.toContain('Solution Architect3.0×');
    fireEvent.click(screen.getByRole('radio', { name: '~Estimated' }));
    const onEstimate = within(screen.getByTestId('overview-vs-usual')).getAllByRole('listitem');
    expect(onEstimate.map((r) => [r.textContent, r.dataset['outlier']])).toEqual([
      ['Solution Architect3.0×', 'true'],
    ]);
    expect(onEstimate[0]?.getAttribute('title')).toBe(
      'Solution Architect: ~$3.00 against a usual ~$1.00',
    );
  });
});

it('hydrates the full CR overview when server and viewer format dates differently', () => {
  const date = vi.spyOn(Date.prototype, 'toLocaleDateString').mockReturnValue('Server day');
  const stamp = vi.spyOn(Date.prototype, 'toLocaleString').mockReturnValue('Server time');
  try {
    const ui = (
      <CrOverviewView snapshot={journeySnapshot()} baselines={BASELINES} onOpenStep={vi.fn()} />
    );
    const container = document.createElement('div');
    container.innerHTML = renderToString(ui);
    document.body.append(container);
    expect(date).not.toHaveBeenCalled();
    expect(stamp).not.toHaveBeenCalled();
    date.mockReturnValue('Viewer day');
    stamp.mockReturnValue('Viewer time');
    const recovered = vi.fn();
    render(ui, { container, hydrate: true, onRecoverableError: recovered });
    expect(container.textContent).toContain('Viewer day');
    expect(container.textContent).toContain('Viewer time');
    expect(recovered).not.toHaveBeenCalled();
  } finally {
    date.mockRestore();
    stamp.mockRestore();
  }
});
