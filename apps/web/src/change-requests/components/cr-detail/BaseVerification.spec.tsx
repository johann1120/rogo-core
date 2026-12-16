// @vitest-environment jsdom
// The base run on the CR page (_plans/early-lint-and-lint-limits.md 4.5–4.8): one reading of its
// CR fact (`lib/baseVerification.ts`) for the Graph node, the Steps row and the detail's results,
// per state — running, passed, red, unavailable, a stopped run — each check by its own state (a
// timed-out check is never ✓), the record found by its own reader although the run tree drops it,
// and a delivery error as a second line. A snapshot with no base fact renders as before.

import type { CrViewBaseVerification } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CrProvider } from '@/change-requests/components/CrContext';
import { round, run, runStep } from '@/shared/lib/__fixtures__/runTree';
import {
  activityStep,
  definition,
  gateStep,
  record,
  snapshot,
} from '@/shared/lib/__fixtures__/snapshot';

import { activityLabels } from '../../lib/activityLabel';
import {
  BASE_VERIFICATION_ACTIVITY,
  baseVerificationRecords,
  baseVerificationView,
} from '../../lib/baseVerification';
import { runTreeReader } from '../../lib/runTree';
import type { CrSnapshot } from '../../lib/snapshotTypes';
import { WorkflowGraph } from '../WorkflowGraph/WorkflowGraph';

import { ActivityDetailPanel } from './ActivityDetailPanel';
import { BaseVerificationResults } from './BaseVerificationResults';
import { StepRail } from './StepRail';

const AT = '2026-11-14T10:00:05.000Z';
const STARTED = '2026-11-14T10:00:00.000Z';

function fact(over: Partial<CrViewBaseVerification> = {}): CrViewBaseVerification {
  return {
    baseSha: 'abcdef0123456789',
    outcome: 'passed',
    red: [],
    reason: null,
    ran: ['install', 'lint', 'typecheck'],
    durationMs: 5000,
    at: AT,
    startedAt: STARTED,
    checks: [
      { name: 'install', state: 'passed', reason: null },
      { name: 'lint', state: 'passed', reason: null },
      { name: 'typecheck', state: 'passed', reason: null },
    ],
    runId: 'rec-b:1',
    generation: 0,
    ...over,
  };
}

const TIMED_OUT = fact({
  outcome: 'unavailable',
  reason: 'pnpm run lint reached its execution limit',
  checks: [
    { name: 'install', state: 'passed', reason: null },
    { name: 'lint', state: 'unavailable', reason: 'pnpm run lint reached its execution limit' },
  ],
  ran: ['install', 'lint'],
});

const RED = fact({
  outcome: 'red',
  red: [{ name: 'lint', command: 'pnpm run lint', exitCode: 1, output: 'src/a.ts:1 no-unused' }],
  checks: [
    { name: 'install', state: 'passed', reason: null },
    { name: 'lint', state: 'failed', reason: 'pnpm run lint exited 1' },
    { name: 'typecheck', state: 'passed', reason: null },
  ],
});

const STEPS = [
  activityStep({ id: 's0', stepIndex: 0, activityType: 'solution_architect' }),
  activityStep({ id: 's1', stepIndex: 1, activityType: 'release_planner' }),
  activityStep({ id: 's2', stepIndex: 2, activityType: 'cr_closer' }),
];

function crSnapshot(over: Partial<CrSnapshot> = {}): CrSnapshot {
  return snapshot({
    workflowDefinition: definition(STEPS),
    activities: [
      { activityType: 'solution_architect', displayName: 'Solution Architect' },
      { activityType: 'release_planner', displayName: 'Release Planner' },
      { activityType: BASE_VERIFICATION_ACTIVITY, displayName: 'Base Verification' },
    ],
    crActivityRecords: [
      record({ id: 'r0', activityType: 'solution_architect', status: 'success' }),
    ],
    ...over,
  });
}

const baseRecord = (id: string, over: Parameters<typeof record>[0] = {}) =>
  record({
    id,
    activityType: BASE_VERIFICATION_ACTIVITY,
    status: 'success',
    outputData: { shape: 'system_result', summary: 'base checks passed' },
    ...over,
  });

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {
        // no layout in jsdom
      }
      unobserve(): void {
        // no layout in jsdom
      }
      disconnect(): void {
        // no layout in jsdom
      }
    },
  );
  if (!('DOMMatrixReadOnly' in globalThis)) {
    vi.stubGlobal(
      'DOMMatrixReadOnly',
      class {
        readonly m22: number = 1;
        readonly a: number = 1;
        readonly d: number = 1;
        readonly e: number = 0;
        readonly f: number = 0;
      },
    );
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(Response.json({ data: { dir: 'x', files: [] } }))),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the reading of the base fact (lib/baseVerification.ts)', () => {
  it('none before the run starts', () => {
    expect(baseVerificationView(null)).toBeNull();
  });

  it('running: active, started when recorded, not yet completed', () => {
    const view = baseVerificationView(
      fact({ outcome: 'running', at: STARTED, durationMs: 0, checks: [], ran: [] }),
    );
    expect(view).toMatchObject({ state: 'active', startedAt: STARTED, completedAt: null });
  });

  it('passed: success, every check passed, its start and end as recorded', () => {
    const view = baseVerificationView(fact());
    expect(view).toMatchObject({ state: 'success', startedAt: STARTED, completedAt: AT });
    expect(view?.checks.map((c) => c.state)).toEqual(['passed', 'passed', 'passed']);
  });

  it('red: failed, the red check with its command and output', () => {
    const view = baseVerificationView(RED);
    expect(view?.state).toBe('failed');
    expect(view?.checks.find((c) => c.name === 'lint')).toMatchObject({
      state: 'failed',
      command: 'pnpm run lint',
      output: 'src/a.ts:1 no-unused',
    });
  });

  it('red: says the CR stops until the target is fixed, and lists the failing tests', () => {
    const view = baseVerificationView({
      ...RED,
      red: RED.red.map((check) => ({ ...check, failingTests: ['src/a.spec.ts > adds'] })),
    });
    expect(view?.headline).toBe(
      'The base fails `pnpm run lint` — fix the target branch, then restart',
    );
    expect(view?.headline).not.toContain('planned into phase');
    expect(view?.checks.find((c) => c.name === 'lint')?.failingTests).toEqual([
      'src/a.spec.ts > adds',
    ]);
  });

  it('the detail lists a red check’s failing tests before its output', () => {
    render(
      <BaseVerificationResults
        fact={{
          ...RED,
          red: RED.red.map((c) => ({ ...c, failingTests: ['src/a.spec.ts > adds'] })),
        }}
        deliveryError={null}
      />,
    );
    expect(screen.getByTestId('base-check-lint-failing').textContent).toContain(
      'src/a.spec.ts > adds',
    );
  });

  it('a timed-out check is unavailable, never passed', () => {
    const view = baseVerificationView(TIMED_OUT);
    expect(view?.state).toBe('blocked');
    expect(view?.checks.find((c) => c.name === 'lint')?.state).toBe('unavailable');
  });

  it('a fact from before per-check states: an unavailable run’s checks are not read as passed', () => {
    const legacy = fact({ outcome: 'unavailable', reason: 'timed out' });
    delete legacy.checks;
    delete legacy.startedAt;
    const view = baseVerificationView(legacy);
    expect(view?.checks.map((c) => c.state)).toEqual(['unavailable', 'unavailable', 'unavailable']);
    // Its start is its end less its duration.
    expect(view?.startedAt).toBe(STARTED);
  });

  it('a stopped run reads unavailable with why, not running', () => {
    const view = baseVerificationView(
      fact({
        outcome: 'unavailable',
        reason: 'the base checks were stopped before they finished',
        checks: [],
      }),
    );
    expect(view?.state).toBe('blocked');
    expect(view?.headline).toContain('stopped');
  });

  it('its records: only the base run’s, the one that wrote the fact last', () => {
    const s = crSnapshot({
      baseVerification: fact({ runId: 'rec-b:2' }),
      crActivityRecords: [baseRecord('rec-a'), baseRecord('rec-b'), baseRecord('rec-c')],
    });
    expect(baseVerificationRecords(s).map((r) => r.id)).toEqual(['rec-a', 'rec-c', 'rec-b']);
    // A fact naming no run: the newest last, as recorded.
    const legacy = fact();
    delete legacy.runId;
    expect(
      baseVerificationRecords(crSnapshot({ ...s, baseVerification: legacy })).map((r) => r.id),
    ).toEqual(['rec-a', 'rec-b', 'rec-c']);
  });
});

describe('the Steps row', () => {
  it('no base fact: the rail is as before', () => {
    render(<StepRail snapshot={crSnapshot()} selectedNodeId={null} onSelect={vi.fn()} />);
    expect(screen.getAllByTestId('step-rail-item')).toHaveLength(3);
    expect(screen.queryByText('Base Verification')).toBeNull();
  });

  it('a base fact: a Base Verification row first, its state and one-line result', () => {
    render(
      <StepRail
        snapshot={crSnapshot({ baseVerification: RED })}
        selectedNodeId={null}
        onSelect={vi.fn()}
      />,
    );
    const rows = screen.getAllByTestId('step-rail-item');
    expect(rows).toHaveLength(4);
    expect(rows[0]?.textContent).toContain('Base Verification');
    expect(rows[0]?.textContent).toContain(
      'The base fails `pnpm run lint` — fix the target branch, then restart',
    );
  });

  it('a delivery error is a second line, not a change of state', () => {
    render(
      <StepRail
        snapshot={crSnapshot({
          baseVerification: fact(),
          crActivityRecords: [baseRecord('rec-b', { deliveryError: 'post-run: push rejected' })],
        })}
        selectedNodeId={null}
        onSelect={vi.fn()}
      />,
    );
    const row = screen.getAllByTestId('step-rail-item')[0];
    expect(row?.textContent).toContain('The base passes');
    expect(row?.textContent).toContain('report not delivered: post-run: push rejected');
  });
});

describe('the Graph node', () => {
  function graph(s: CrSnapshot): ReactElement {
    return (
      <WorkflowGraph
        projection={s.projection}
        crDefinition={s.workflowDefinition}
        phaseDefinition={s.phaseWorkflowDefinition}
        phases={s.phases}
        crActivityRecords={s.crActivityRecords}
        resolvedAgents={s.resolvedAgents}
        openTickets={s.openTickets}
        labels={activityLabels(s)}
        baseVerification={s.baseVerification}
        onSelect={vi.fn()}
      />
    );
  }

  it('no base fact: no node, the graph as before', () => {
    const { container } = render(graph(crSnapshot()));
    expect(container.querySelectorAll('.react-flow__node')).toHaveLength(STEPS.length);
    expect(container.querySelector('.react-flow__node[data-id="base_verification"]')).toBeNull();
  });

  it('a base fact: its node beside the design, each check by its own mark', () => {
    const { container } = render(graph(crSnapshot({ baseVerification: TIMED_OUT })));
    const node = container.querySelector('.react-flow__node[data-id="base_verification"]');
    expect(node).not.toBeNull();
    expect(node?.textContent).toContain('Base Verification');
    expect(node?.textContent).toContain('– lint');
    expect(node?.textContent).not.toContain('✓ lint');
  });

  it('a gated Planner: still a node, the graph keeps every step', () => {
    const steps = [
      activityStep({ id: 's0', stepIndex: 0, activityType: 'solution_architect' }),
      gateStep({ id: 's1', stepIndex: 1 }),
    ];
    const { container } = render(
      graph(crSnapshot({ workflowDefinition: definition(steps), baseVerification: fact() })),
    );
    expect(
      container.querySelector('.react-flow__node[data-id="base_verification"]'),
    ).not.toBeNull();
  });
});

// A placed run tree, as the api serves it: the Solution Architect's record in its round, and the
// base record outside runs and rounds (4.2) — `unplaced`, with no run.
function unplaced(s: CrSnapshot, id: string): CrSnapshot {
  const architect = s.crActivityRecords.find((r) => r.activityType === 'solution_architect');
  return {
    ...s,
    currentRunId: 'run-1',
    runs: [
      run(
        'run-1',
        1,
        architect === undefined ? [] : [runStep('s0', [round('round-1', 1, [architect])])],
        { current: true },
      ),
    ],
    unplaced: [
      {
        id,
        activityType: BASE_VERIFICATION_ACTIVITY,
        seat: null,
        status: 'success',
        attemptNumber: 1,
        createdAt: STARTED,
        cost: null,
        runId: null,
      },
    ],
  };
}

describe('the detail', () => {
  function detail(s: CrSnapshot): ReactElement {
    return (
      <CrProvider crId="cr-1" apiUrl="http://api.test" accessToken="t">
        <ActivityDetailPanel
          snapshot={s}
          activityType={BASE_VERIFICATION_ACTIVITY}
          phaseId={null}
          nodeId="base_verification"
          apiUrl="http://api.test"
          accessToken="t"
        />
      </CrProvider>
    );
  }

  it('the base record outside runs keeps the run tree placed (it is not a gap the tree cannot answer for)', () => {
    const s = unplaced(
      crSnapshot({
        baseVerification: fact(),
        crActivityRecords: [
          record({ id: 'r0', activityType: 'solution_architect', status: 'success' }),
          baseRecord('rec-b'),
        ],
      }),
      'rec-b',
    );
    const tree = runTreeReader(s);
    expect(tree.placed).toBe(true);
    expect(tree.currentRunRecords().map((r) => r.id)).toContain('rec-b');
  });

  it('opens its record though the run tree drops it, and shows each check, the base and the time', () => {
    const s = unplaced(
      crSnapshot({
        baseVerification: RED,
        crActivityRecords: [
          record({ id: 'r0', activityType: 'solution_architect', status: 'success' }),
          baseRecord('rec-b'),
        ],
      }),
      'rec-b',
    );
    render(detail(s));
    expect(screen.getByRole('heading', { name: 'Base Verification' })).toBeTruthy();
    const results = screen.getByTestId('base-checks');
    expect(results.textContent).toContain(
      'The base fails `pnpm run lint` — fix the target branch, then restart',
    );
    expect(screen.getByTestId('base-check-lint').textContent).toContain('src/a.ts:1 no-unused');
    expect(screen.getByTestId('base-check-install').textContent).toContain('✓');
    expect(results.textContent).toContain('abcdef012345');
    expect(results.textContent).toContain('5s');
    // The record is the step's: the card's header reads its state.
    expect(screen.getByTestId('step-card').textContent).toContain('done');
  });

  it('with no record yet, the card has no state of a run (the contrast to the case above)', () => {
    render(detail(unplaced(crSnapshot({ baseVerification: RED, crActivityRecords: [] }), 'rec-b')));
    expect(screen.getByTestId('step-card').textContent).not.toContain('done');
  });

  it('running: the checks in progress, no duration yet', () => {
    const s = unplaced(
      crSnapshot({
        baseVerification: fact({
          outcome: 'running',
          at: STARTED,
          durationMs: 0,
          checks: [],
          ran: [],
        }),
        crActivityRecords: [baseRecord('rec-b', { status: 'running' })],
      }),
      'rec-b',
    );
    render(detail(s));
    const results = screen.getByTestId('base-checks');
    expect(results.textContent).toContain('Checking the base');
    expect(results.textContent).toContain('running');
  });

  it('a timed-out check reads – with why, and a failed install likewise', () => {
    const s = unplaced(
      crSnapshot({
        baseVerification: fact({
          outcome: 'unavailable',
          reason: 'the lockfile is out of date',
          ran: ['install'],
          checks: [
            { name: 'install', state: 'unavailable', reason: 'the lockfile is out of date' },
          ],
        }),
        crActivityRecords: [baseRecord('rec-b')],
      }),
      'rec-b',
    );
    render(detail(s));
    const install = screen.getByTestId('base-check-install');
    expect(install.textContent).toContain('–');
    expect(install.textContent).toContain('the lockfile is out of date');
    expect(install.textContent).not.toContain('✓');
  });

  it('a delivery error on its record: a line of its own beside the results', () => {
    const s = unplaced(
      crSnapshot({
        baseVerification: fact(),
        crActivityRecords: [baseRecord('rec-b', { deliveryError: 'post-run: push rejected' })],
      }),
      'rec-b',
    );
    render(detail(s));
    expect(screen.getByTestId('base-checks').textContent).toContain('The base passes');
    expect(screen.getByTestId('base-checks-delivery').textContent).toContain('push rejected');
  });
});
