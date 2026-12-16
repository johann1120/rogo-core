// @vitest-environment jsdom

import type { RunBaselinesWire, StepBaselineWire } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StepRoundRecords } from '@/change-requests/lib/runTree';
import type { ActivityRecordRow, CostRollup } from '@/change-requests/lib/snapshotTypes';
import { rollupWithUsage } from '@/shared/lib/__fixtures__/usage';

import { OwnerLine, ownerLineFacts } from './OwnerLine';

const baselinesState = vi.hoisted(() => ({
  baselines: null as RunBaselinesWire | null,
}));

vi.mock('@/change-requests/features/run-baselines/api', async (importActual) => {
  const actual =
    await importActual<typeof import('@/change-requests/features/run-baselines/api')>();
  return {
    ...actual,
    useRunBaselines: () => ({ baselines: baselinesState.baselines, error: null }),
  };
});

afterEach(() => {
  cleanup();
  baselinesState.baselines = null;
});

const T0 = Date.parse('2026-11-01T10:00:00.000Z');
const at = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();

function record(over: Partial<ActivityRecordRow> & { id: string }): ActivityRecordRow {
  return {
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'developer',
    agentId: 'agent-1',
    status: 'completed',
    attemptNumber: 1,
    inputData: null,
    outputData: null,
    errorMessage: null,
    startedAt: at(0),
    completedAt: at(10),
    submitRejections: [],
    ...over,
  };
}

function cost(over: Partial<Omit<CostRollup, 'usage'>> = {}): CostRollup {
  return rollupWithUsage({
    usd: 1.5,
    estimatedUsd: 0,
    records: 1,
    unpricedRecords: 0,
    unpricedKnownUsd: 0,
    partialRecords: 0,
    ...over,
  });
}

function round(
  number: number,
  records: readonly ActivityRecordRow[],
  roundCost: CostRollup | null,
): StepRoundRecords {
  return {
    id: `round-${String(number)}`,
    number,
    gateCycle: null,
    openedBy: number === 1 ? 'first' : 'send_back',
    phaseId: null,
    source: 'workflow',
    redoRequestId: null,
    cost: roundCost,
    records: records.map((r) => ({ record: r, seat: { kind: 'single', key: 'main' } })),
  };
}

// A usual whose spend was all charged unless told otherwise (CR-17).
function baseline(over: Partial<StepBaselineWire> = {}): StepBaselineWire {
  const avgCostUsd = over.avgCostUsd ?? 1;
  return {
    scope: 'cr',
    stepKey: 'developer',
    runs: 10,
    avgCostUsd,
    avgChargedUsd: avgCostUsd,
    avgEstimatedUsd: 0,
    estimatedRuns: over.runs ?? 10,
    unpricedRecords: 0,
    avgWallMs: 10 * 60_000,
    timedRuns: 10,
    avgRounds: 1,
    ...over,
  };
}

const kinds = (facts: ReturnType<typeof ownerLineFacts>): string[] =>
  facts.flags.map((f) => f.kind);

describe('ownerLineFacts', () => {
  it('a model step: its priced cost, wall time and rounds, nothing flagged when normal', () => {
    const facts = ownerLineFacts({
      rounds: [
        round(1, [record({ id: 'a', startedAt: at(0), completedAt: at(4) })], cost({ usd: 0.6 })),
        round(2, [record({ id: 'b', startedAt: at(5), completedAt: at(12) })], cost({ usd: 0.7 })),
      ],
      baseline: baseline({ avgCostUsd: 1.2, avgWallMs: 11 * 60_000 }),
      nowMs: null,
    });
    expect(facts.cost).toEqual({ kind: 'priced', usd: expect.closeTo(1.3), partial: false });
    expect(facts.wallMs).toBe(12 * 60_000);
    expect(facts.rounds).toBe(2);
    expect(facts.running).toBe(false);
    expect(facts.flags).toEqual([]);
  });

  it('a subscription step with zero baselines: "not priced" with its known floor, never $0', () => {
    const facts = ownerLineFacts({
      rounds: [
        round(
          1,
          [record({ id: 'a' })],
          cost({ usd: 0, unpricedRecords: 1, unpricedKnownUsd: 0.25 }),
        ),
      ],
      baseline: null,
      nowMs: null,
    });
    expect(facts.cost).toEqual({ kind: 'unpriced', atLeastUsd: 0.25, partial: false });
    expect(facts.flags).toEqual([{ kind: 'not_priced', atLeastUsd: 0.25 }]);
  });

  it('a step still running: cost "so far", time up to now', () => {
    const facts = ownerLineFacts({
      rounds: [
        round(
          1,
          [record({ id: 'a', status: 'running', startedAt: at(0), completedAt: null })],
          cost({ usd: 0.4, partialRecords: 1 }),
        ),
      ],
      baseline: null,
      nowMs: T0 + 3 * 60_000,
    });
    expect(facts.cost).toEqual({ kind: 'priced', usd: 0.4, partial: true });
    expect(facts.wallMs).toBe(3 * 60_000);
    expect(facts.running).toBe(true);
  });

  it('cost and time at 2× usual are flagged once the step counts 10 runs', () => {
    const facts = ownerLineFacts({
      rounds: [round(1, [record({ id: 'a', completedAt: at(25) })], cost({ usd: 2.5 }))],
      baseline: baseline({ runs: 10, timedRuns: 10, avgCostUsd: 1, avgWallMs: 10 * 60_000 }),
      nowMs: null,
    });
    expect(facts.flags).toEqual([
      { kind: 'cost_over_usual', times: 2.5, usualUsd: 1 },
      { kind: 'time_over_usual', times: 2.5, usualMs: 10 * 60_000 },
    ]);
  });

  // CR-17 (D7): charged against the usual charged; an estimate never against it.
  it('a wholly estimated step raises no charged flag, however far over the usual', () => {
    const facts = ownerLineFacts({
      rounds: [round(1, [record({ id: 'a' })], cost({ usd: 9, estimatedUsd: 9 }))],
      baseline: baseline({ runs: 10, avgCostUsd: 1 }),
      nowMs: null,
    });
    expect(kinds(facts)).not.toContain('cost_over_usual');
  });

  it('a charged step over twice its usual charged is flagged against that usual', () => {
    const facts = ownerLineFacts({
      rounds: [round(1, [record({ id: 'a' })], cost({ usd: 1.6, estimatedUsd: 0.4 }))],
      // Combined usual $1, of which $0.50 charged: $1.20 charged is 2.4× it.
      baseline: baseline({ runs: 10, avgCostUsd: 1, avgChargedUsd: 0.5, avgEstimatedUsd: 0.5 }),
      nowMs: null,
    });
    expect(facts.flags).toContainEqual({
      kind: 'cost_over_usual',
      times: expect.closeTo(2.4, 10) as number,
      usualUsd: 0.5,
    });
  });

  it('under 2× usual is not flagged', () => {
    const facts = ownerLineFacts({
      rounds: [round(1, [record({ id: 'a', completedAt: at(19) })], cost({ usd: 1.9 }))],
      baseline: baseline(),
      nowMs: null,
    });
    expect(facts.flags).toEqual([]);
  });

  it('× usual is left out at 9 runs, with nothing in its place', () => {
    const facts = ownerLineFacts({
      rounds: [round(1, [record({ id: 'a', completedAt: at(50) })], cost({ usd: 9 }))],
      baseline: baseline({ runs: 9, timedRuns: 9 }),
      nowMs: null,
    });
    expect(facts.flags).toEqual([]);
  });

  it("rejected submits are counted from every record's submitRejections", () => {
    const rejection = { kind: 'schema' as const, issues: [{ path: 'summary', code: 'too_small' }] };
    const facts = ownerLineFacts({
      rounds: [
        round(1, [record({ id: 'a', submitRejections: [rejection, rejection] })], cost()),
        round(2, [record({ id: 'b', submitRejections: [rejection] })], cost()),
      ],
      baseline: null,
      nowMs: null,
    });
    expect(facts.flags).toEqual([{ kind: 'rejected_submits', count: 3 }]);
  });

  it("an open run's rejected submits come from its draft's outputData.rejections", () => {
    const facts = ownerLineFacts({
      rounds: [
        round(
          1,
          [
            record({
              id: 'a',
              status: 'running',
              completedAt: null,
              submitRejections: null,
              outputData: {
                shape: 'structured_draft',
                rejections: [{ kind: 'gate', issues: [] }],
              },
            }),
          ],
          cost({ partialRecords: 1 }),
        ),
      ],
      baseline: null,
      nowMs: T0 + 60_000,
    });
    expect(facts.flags).toEqual([{ kind: 'rejected_submits', count: 1 }]);
  });

  it('a closed record with no recorded refusals counts none, its old draft ignored', () => {
    const facts = ownerLineFacts({
      rounds: [
        round(
          1,
          [record({ id: 'a', submitRejections: null, outputData: { rejections: [{}] } })],
          cost(),
        ),
      ],
      baseline: null,
      nowMs: null,
    });
    expect(kinds(facts)).toEqual([]);
  });

  it('rejected submits and not priced show even under 10 runs', () => {
    const facts = ownerLineFacts({
      rounds: [
        round(
          1,
          [
            record({
              id: 'a',
              submitRejections: [{ kind: 'gate', issues: [] }],
            }),
          ],
          cost({ usd: 0, unpricedRecords: 1 }),
        ),
      ],
      baseline: baseline({ runs: 3, timedRuns: 3 }),
      nowMs: null,
    });
    expect(kinds(facts)).toEqual(['rejected_submits', 'not_priced']);
  });

  it('a step that filed no session, or a round the tree did not serve, has no cost', () => {
    expect(
      ownerLineFacts({
        rounds: [round(1, [record({ id: 'a' })], cost({ usd: 0, records: 0 }))],
        baseline: null,
        nowMs: null,
      }).cost,
    ).toBeNull();
    expect(
      ownerLineFacts({
        rounds: [round(1, [record({ id: 'a' })], null)],
        baseline: null,
        nowMs: null,
      }).cost,
    ).toBeNull();
  });
});

describe('<OwnerLine>', () => {
  it('shows cost · time · rounds on a model step, no flag', () => {
    baselinesState.baselines = {
      from: at(-60 * 24 * 30),
      to: at(0),
      runs: 12,
      averageRun: null,
      steps: [baseline({ runs: 12, timedRuns: 12, avgCostUsd: 1.5 })],
    };
    render(
      <OwnerLine
        rounds={[round(1, [record({ id: 'a' })], cost({ usd: 1.25 }))]}
        scope="cr"
        stepKey="developer"
      />,
    );
    expect(screen.getByTestId('owner-line').textContent).toBe('$1.25·10m·1 round');
    expect(screen.queryByTestId(/^owner-line-flag-/)).toBeNull();
  });

  it('shows tokens beside the money, an estimate marked ~, the split and cache in its tooltip', () => {
    render(
      <OwnerLine
        rounds={[
          round(
            1,
            [record({ id: 'a' })],
            cost({
              usd: 1.25,
              estimatedUsd: 1.25,
              tokens: { in: 412_000, cached: 300_000, out: 38_000 },
              unknownCachedSessions: 0,
            }),
          ),
        ]}
        scope="cr"
        stepKey="developer"
      />,
    );
    const line = screen.getByTestId('owner-line-cost');
    expect(line.textContent).toBe('~$1.25 · 450k tokens (38k out)');
    expect(line.getAttribute('title')).toBe(
      [
        'charged $0.00 · estimated ~$1.25 (API-equivalent, list price)',
        '412,000 in (300,000 cached) · 38,000 out',
      ].join('\n'),
    );
  });

  it('shows "not priced" on a subscription step with zero baselines', () => {
    render(
      <OwnerLine
        rounds={[
          round(
            1,
            [record({ id: 'a' })],
            cost({ usd: 0, unpricedRecords: 1, unpricedKnownUsd: 0.4 }),
          ),
        ]}
        scope="cr"
        stepKey="solution_architect"
      />,
    );
    expect(screen.getByTestId('owner-line-cost').textContent).toBe('not priced, at least $0.40');
    expect(screen.getByTestId('owner-line').textContent).not.toContain('$0.00');
  });

  it('flags × usual and rejected submits beside the line', () => {
    baselinesState.baselines = {
      from: at(-60 * 24 * 30),
      to: at(0),
      runs: 10,
      averageRun: null,
      steps: [baseline({ scope: 'phase', runs: 10, timedRuns: 10, avgCostUsd: 1 })],
    };
    render(
      <OwnerLine
        rounds={[
          round(
            1,
            [record({ id: 'a', submitRejections: [{ kind: 'schema', issues: [] }] })],
            cost({ usd: 3 }),
          ),
        ]}
        scope="phase"
        stepKey="developer"
      />,
    );
    expect(screen.getByTestId('owner-line-flag-cost_over_usual').textContent).toBe(
      '3.0× usual charged cost ($1.00)',
    );
    expect(screen.getByTestId('owner-line-flag-rejected_submits').textContent).toBe(
      '1 rejected submit',
    );
    expect(screen.queryByTestId('owner-line-flag-time_over_usual')).toBeNull();
  });

  it('renders nothing for a step with no round in the run shown', () => {
    const { container } = render(<OwnerLine rounds={[]} scope="cr" stepKey="developer" />);
    expect(container.innerHTML).toBe('');
  });
});
