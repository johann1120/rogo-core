// The CR page's fitted row in a real browser (test/e2e/.../workflow-graph.spec.ts, the layout
// cases, moved): in each view — the step rail, the graph and focus — at 1440x900 the page fits the
// window, the Detail panel is at least its 28rem floor, the graph's canvas is as tall as it, and
// opening the details grows the sticky head by exactly what the row gives up; in a 500px window
// the row keeps its 28rem floor and the document scrolls. A design-stage change request, its
// architect running, as the e2e froze it. tokens-and-cost-everywhere 5.6: the Overview's spend in
// a real browser shows the literal ~ amount and the token count of a run tree shaped as the api
// serves it — the guard that fails when either goes missing (not an e2e case: the e2e set does
// not grow per change, decision dm-4-ui-changes-proved-by-component-test).

import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import {
  documentOverflow,
  elementHeight,
  fittedPage,
  fittedRegions,
  rem,
  TestShell,
} from '../../../../test/browser/layout';
import { ApiProviders, stubApi } from '../../../../test/test-kit/stub-api';
import { round, run, runStep } from '../../../shared/lib/__fixtures__/runTree';
import {
  activityStep,
  changeRequest,
  childStep,
  definition,
  gateStep,
  record,
  snapshot,
} from '../../../shared/lib/__fixtures__/snapshot';
import { recordWithUsage, rollupWithUsage } from '../../../shared/lib/__fixtures__/usage';

import type { CostRollup, RecordCost } from '../../lib/snapshotTypes';
import { CrLiveView } from './CrLiveView';
import { VIEW_STORAGE_KEY } from './ViewSwitch';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/change-requests/cr-1',
  useSearchParams: () => new URLSearchParams('view=pipeline'),
}));
vi.mock(
  '@/shared/lib/socketClient',
  async () => (await import('../../../../test/test-kit/stub-api')).socketClientMock,
);
vi.mock('@/platform/lib/clientTelemetry', () => ({ reportClientEvent: vi.fn() }));

const MODES = ['rail', 'graph', 'focus'] as const;

function gate(id: string, stepIndex: number, producer: string, validator: string) {
  return gateStep({
    id,
    stepIndex,
    nextStepIndex: stepIndex + 1,
    config: {
      producerActivityType: producer,
      validatorActivityTypes: [validator],
      maxCycles: 3,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
    },
  });
}

// The default workflow's shape: intake, the two designs and the plan, each behind its gate, then
// the phases.
const WORKFLOW = definition([
  activityStep({ id: 's0', stepIndex: 0, nextStepIndex: 1, activityType: 'cr_intake' }),
  activityStep({ id: 's1', stepIndex: 1, nextStepIndex: 2, activityType: 'solution_architect' }),
  gate('s2', 2, 'solution_architect', 'design_review'),
  activityStep({ id: 's3', stepIndex: 3, nextStepIndex: 4, activityType: 'detailed_design' }),
  gate('s4', 4, 'detailed_design', 'detailed_design_review'),
  activityStep({ id: 's5', stepIndex: 5, nextStepIndex: 6, activityType: 'release_planner' }),
  gate('s6', 6, 'release_planner', 'plan_review'),
  childStep({ id: 's7', stepIndex: 7, nextStepIndex: 8 }),
  activityStep({ id: 's8', stepIndex: 8, activityType: 'final_review' }),
]);

function renderPage() {
  // The page's own reads (the live snapshot's re-read, the run tree) are refused, as the jsdom
  // specs refuse them: the page shows what it was handed, which is what is measured.
  stubApi().install();
  render(
    <ApiProviders>
      <TestShell>
        <CrLiveView
          snapshot={snapshot({
            changeRequest: changeRequest({ status: 'design', title: 'graph demo' }),
            workflowDefinition: WORKFLOW,
            crActivityRecords: [
              record({ id: 'rec-intake', activityType: 'cr_intake', status: 'success' }),
              record({
                id: 'rec-arch',
                activityType: 'solution_architect',
                status: 'in_progress',
                completedAt: null,
              }),
            ],
          })}
          accessToken="t"
          apiUrl="http://api.test"
          executionData={null}
        />
      </TestShell>
    </ApiProviders>,
  );
}

async function inMode(mode: (typeof MODES)[number]): Promise<void> {
  if (mode !== 'rail') await userEvent.click(screen.getByTestId(`view-${mode}`));
  await waitFor(() => {
    expect(fittedRegions()).toHaveLength(1);
  });
  if (mode === 'graph') {
    await waitFor(() => {
      expect(document.querySelector('.react-flow__node')).not.toBeNull();
    });
  }
}

function canvas(): HTMLElement {
  const graph = screen.getByRole('region', { name: 'Workflow graph' });
  const flow = graph.querySelector<HTMLElement>('.react-flow');
  if (flow === null) throw new Error('no React Flow canvas');
  return flow;
}

beforeEach(() => {
  localStorage.clear();
  // The Steps view: with nothing stored the page opens on the overview.
  localStorage.setItem(VIEW_STORAGE_KEY, 'rail');
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  window.scrollTo(0, 0);
});

describe('/change-requests/:id — workflow graph layout', () => {
  it.each(MODES)('%s fits at 1440x900 and details shrink the row', async (mode) => {
    await page.viewport(1440, 900);
    renderPage();
    await inMode(mode);
    expect(fittedPage()).toBeTruthy();
    expect(await documentOverflow()).toBeLessThanOrEqual(1);
    const aside = screen.getByRole('complementary', { name: 'Detail' });
    const sticky = screen.getByTestId('cr-sticky');
    const before = await elementHeight(aside);
    expect(before).toBeGreaterThanOrEqual(448);
    if (mode === 'graph') {
      expect(Math.abs((await elementHeight(canvas())) - before)).toBeLessThanOrEqual(2);
    }
    const chrome = await elementHeight(sticky);
    await userEvent.click(screen.getByTestId('cr-details-toggle'));
    await waitFor(() => {
      expect(screen.getByTestId('cr-details')).toBeTruthy();
    });
    const growth = (await elementHeight(sticky)) - chrome;
    expect(growth).toBeGreaterThan(0);
    expect(Math.abs(before - (await elementHeight(aside)) - growth)).toBeLessThanOrEqual(1);
    expect(await documentOverflow()).toBeLessThanOrEqual(1);
    if (mode === 'graph') {
      expect(
        Math.abs((await elementHeight(canvas())) - (await elementHeight(aside))),
      ).toBeLessThanOrEqual(2);
    }
  });

  it.each(MODES)('%s keeps the 28rem row floor in a short window', async (mode) => {
    await page.viewport(1440, 500);
    renderPage();
    await inMode(mode);
    const [region] = fittedRegions();
    if (region === undefined) throw new Error('no fitted region');
    expect(Math.abs((await elementHeight(region)) - rem(28))).toBeLessThanOrEqual(1);
    expect(await documentOverflow()).toBeGreaterThan(1);
  });
});

// One finished design record on a subscription, its run tree as the api's
// `runTreeOf` serves it — the record's cost split by its route (wholly estimated: work on a plan),
// and every rollup above it its one record's, tokens and cache included.
const TOKENS = { in: 120_000, cached: 100_000, out: 8000 };
const PLAN_COST: RecordCost = recordWithUsage({
  usd: 0.42,
  unpriced: false,
  chargedUsd: 0,
  estimatedUsd: 0.42,
  knownUsd: 0.42,
  sessions: 1,
  unpricedSessions: 0,
  requests: 0,
  unpricedRequests: 0,
  partial: false,
  tokens: TOKENS,
  unknownCachedSessions: 0,
});
const PLAN_ROLLUP: CostRollup = rollupWithUsage({
  usd: 0.42,
  estimatedUsd: 0.42,
  records: 1,
  unpricedRecords: 0,
  unpricedKnownUsd: 0,
  unpricedKnownEstimatedUsd: 0,
  partialRecords: 0,
  tokens: TOKENS,
  unknownCachedSessions: 0,
});

function renderOverview() {
  stubApi().install();
  const design = record({
    id: 'rec-arch',
    activityType: 'solution_architect',
    status: 'success',
    startedAt: '2026-01-01T00:00:00Z',
    completedAt: '2026-01-01T00:20:00Z',
  });
  const designRound = round('round-arch', 1, [design], { cost: PLAN_ROLLUP });
  const [designRef] = designRound.records;
  if (designRef === undefined) throw new Error('no record ref');
  render(
    <ApiProviders>
      <TestShell>
        <CrLiveView
          snapshot={snapshot({
            changeRequest: changeRequest({ status: 'design', title: 'usage demo' }),
            workflowDefinition: WORKFLOW,
            crActivityRecords: [design],
            currentRunId: 'run-1',
            runs: [
              run(
                'run-1',
                1,
                [
                  runStep(
                    's1',
                    [{ ...designRound, records: [{ ...designRef, cost: PLAN_COST }] }],
                    { stepIndex: 1, cost: PLAN_ROLLUP },
                  ),
                ],
                { current: true, cost: PLAN_ROLLUP },
              ),
            ],
          })}
          accessToken="t"
          apiUrl="http://api.test"
          executionData={null}
        />
      </TestShell>
    </ApiProviders>,
  );
}

describe('/change-requests/:id — the overview’s spend', () => {
  it('shows the literal ~ amount and the token count beside it', async () => {
    // Nothing stored: the page opens on the overview.
    localStorage.clear();
    await page.viewport(1440, 900);
    renderOverview();
    const spend = await waitFor(() => screen.getByTestId('overview-spend'));
    expect(spend.textContent).toBe('~$0.42 · 128k tokens (8k out)');
    expect(spend.getAttribute('title')).toContain('estimated ~$0.42 (API-equivalent, list price)');
    expect(spend.getAttribute('title')).toContain('120,000 in (100,000 cached) · 8,000 out');
  });
});
