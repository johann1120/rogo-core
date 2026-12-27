// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CrProvider } from '@/change-requests/components/CrContext';
import { runTreeReader } from '@/change-requests/lib/runTree';
import type { RecordCost } from '@/change-requests/lib/snapshotTypes';

import { STUB_API_URL, STUB_TOKEN, stubApi } from '../../../../../test/test-kit/stub-api';
import { ActivityDetailPanel } from '../ActivityDetailPanel';
import {
  DESIGN_GATE,
  estimatedCost,
  REVIEW,
  reviewAndFixSnapshot,
  reviewOne,
} from '../review/__fixtures__/reviewAndFix';
import { ownerLineFacts } from '../summary/OwnerLine';
import { estimatedFloorUsd, floorUsd, fmtCost, overviewOf } from './facts';

const OWN = 0.6;
const CHECK = 0.4;

const COSTS = new Map<string, RecordCost>([
  ['draft', estimatedCost(2, 1)],
  ['review-1', estimatedCost(OWN + CHECK, 2)],
  ['review-2', estimatedCost(0.5, 1)],
]);

const snap = reviewAndFixSnapshot({}, COSTS);

beforeEach(() => {
  stubApi()
    .install()
    .on('GET /api/change-requests/:id/deliverables', { dir: 'x', files: [] })
    .on('GET /api/change-requests/:id/asks', []);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the independent check’s estimate is counted once', () => {
  it('is part of its review’s record cost: the review’s own session plus the check', () => {
    const review = reviewOne();
    const check = review.reviewTurn?.evidence?.session ?? null;
    expect(review.session?.apiCostUsd).toBe(OWN);
    expect(check?.apiCostUsd).toBe(CHECK);
    const cost = COSTS.get('review-1');
    expect(cost?.sessions).toBe(2);
    expect(cost?.usd).toBe((review.session?.apiCostUsd ?? 0) + (check?.apiCostUsd ?? 0));
  });

  it('the overview and the card’s owner line say one amount, without the check added again', () => {
    const run = overviewOf(snap, null).runs[0];
    const gate = run?.steps.find((s) => s.stepKey === 's4');
    if (run === undefined || gate === undefined) throw new Error('no gate step');
    expect(fmtCost(gate.cost)).toBe('~$1.50');
    expect(floorUsd(gate.cost)).toBeCloseTo(OWN + CHECK + 0.5, 10);
    expect(estimatedFloorUsd(gate.cost)).toBeCloseTo(1.5, 10);
    expect(gate.cost.records).toBe(2);
    expect(fmtCost(run.cost)).toBe('~$3.50');
    expect(floorUsd(run.cost)).not.toBeCloseTo(3.5 + CHECK, 10);

    const rounds = runTreeReader(snap).step(DESIGN_GATE, null, 'run-1').rounds;
    const owner = ownerLineFacts({ rounds, baseline: null, nowMs: null });
    if (owner.rollup === null) throw new Error('the card shows no cost');
    expect(fmtCost(owner.rollup)).toBe(fmtCost(gate.cost));
    expect(owner.cost).toMatchObject({ kind: 'priced', usd: 1.5 });
  });

  it('the card lists the check’s usage under its own label, as an estimate, beside the step’s one total', () => {
    render(
      <CrProvider crId="cr-1" apiUrl={STUB_API_URL} accessToken={STUB_TOKEN}>
        <ActivityDetailPanel
          snapshot={snap}
          activityType={REVIEW}
          phaseId={null}
          nodeId="s4"
          apiUrl={STUB_API_URL}
          accessToken={STUB_TOKEN}
        />
      </CrProvider>,
    );
    expect(screen.getByTestId('owner-line-cost').textContent).toContain('~$1.50');
    fireEvent.click(screen.getByTestId('step-tab-detail'));
    fireEvent.click(screen.getByRole('button', { name: /cycle 1/ }));
    const usage = screen.getByTestId('check-usage');
    expect(usage.textContent).toContain('Independent check usage');
    expect(usage.dataset['provenance']).toBe('estimated');
    expect(within(usage).getByTestId('check-usage-amount').textContent).toContain('~$0.40');
    expect(within(usage).getByTestId('check-usage-basis').textContent).toContain(
      'API-equivalent estimate',
    );
    expect(usage.textContent).toContain("already counted in this step's cost");
    expect(screen.getByTestId('session-usage').textContent).toContain('~$0.60');
    expect(screen.getByTestId('step-detail').textContent).not.toContain('$1.90');
    expect(screen.getByTestId('step-detail').textContent).not.toContain('$1.40');
  });
});
