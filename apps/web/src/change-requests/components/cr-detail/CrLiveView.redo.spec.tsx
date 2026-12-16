// @vitest-environment jsdom
// The change request page, stage 4 (_plans/initiatives-and-epics/detailed-design-stage4.md, 8 and
// 9a): above the step that waits for a person, what landed since its base (the inputs check,
// asked for fresh); Update from main and redo opens the redo dialog filled from the judgement;
// Redo on the control bar is named for the step shown and opens the same dialog; the redo
// requests are in the page's history; the Dispatcher's mark sits beside the page's state. Phase 5
// (_plans/functional-areas/functional-area-hierarchy.md, 5.6): held — the later-started of two
// that came to overlap — it is marked Held, says what it waits for under the header, and Allow
// together grants the pair in the report's customer.

import type { DispatchReport, InputsCheck, LinkedWorkItem, RedoStepsView } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  activityStep,
  changeRequest,
  record,
  ticket,
} from '../../../shared/lib/__fixtures__/snapshot';
import type { CrSnapshot } from '../../lib/snapshotTypes';
import { redoPreview, redoRequest, redoSnapshot, redoStepsFor } from '../__fixtures__/redo';

import { CrLiveView } from './CrLiveView';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

vi.mock('../../../shared/lib/socketClient', () => {
  const socket = {
    connected: false,
    connect: vi.fn(),
    emit: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    onAny: vi.fn(),
    offAny: vi.fn(),
  };
  return { getSocket: () => socket };
});

vi.mock('../../../platform/lib/clientTelemetry', () => ({ reportClientEvent: vi.fn() }));

const CUSTOMER = '00000000-0000-4000-8000-0000000000c1';
const REPO = 'repo-1';

const finding: NonNullable<InputsCheck['finding']> = {
  kind: 'landed',
  key: 'landed:cr-1:0a9e5f1',
  changeRequest: {
    kind: 'change_request',
    id: 'cr-1',
    displayNumber: 'CR-5',
    title: 'Partial refunds',
    repositoryId: REPO,
    repositoryName: 'ledgerly-api',
    workItemId: null,
    station: 'build',
    state: 'yours',
    started: true,
  },
  basis: { kind: 'base', sha: '3b18e55', at: null },
  landed: [
    {
      repositoryId: REPO,
      sha: '3e9f0a6aa',
      at: '2026-09-29T08:40:00Z',
      subject: 'Merge CR-9',
      changeRequest: { id: 'cr-9', displayNumber: 'CR-9' },
      functionalAreas: [{ functionalAreaId: 'payments', files: 3 }],
    },
  ],
  judgement: {
    id: 'j-1',
    status: 'affects',
    reason: 'CR-9 stores captured amounts in minor units.',
    redo: 'plan',
    note: 'Take refund amounts in minor units.',
    at: '2026-09-29T10:31:00Z',
  },
  proposes: null,
};

const report: DispatchReport = {
  customerId: CUSTOMER,
  acts: false,
  evaluatedAt: '2026-09-29T10:40:00Z',
  next: [],
  outOfDate: [finding],
  overlaps: [],
  dismissed: 0,
  acted: [],
  judged: { today: 3, max: 50 },
};

const workItem: LinkedWorkItem = {
  id: 'wi-1',
  customerId: CUSTOMER,
  kind: 'epic',
  number: 3,
  displayNumber: 'E-3',
  title: 'Partial refunds',
  status: 'in_progress',
};

function stubApi(
  pendingSignal: string | null = null,
  dispatch: DispatchReport = report,
  steps: RedoStepsView = redoStepsFor(redoSnapshot()),
) {
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    const path = url.replace('http://api.test', '');
    if (init?.method === 'POST' && path.endsWith(`/${pendingSignal}`)) {
      return new Promise<Response>(() => {
        /* this lifecycle POST stays pending */
      });
    }
    let data: unknown = null;
    if (path.startsWith('/api/dispatch/change-requests/cr-1/check')) {
      const fetchedAt = new Date(Date.now() + 60_000).toISOString();
      data = { changeRequestId: 'cr-1', customerId: CUSTOMER, fetchedAt, finding };
    } else if (path.startsWith('/api/dispatch?')) data = dispatch;
    else if (path.includes('/redo/requests')) data = [redoRequest()];
    else if (path.includes('/redo/steps')) data = steps;
    else if (path.includes('/redo/preview')) data = redoPreview();
    else if (path.startsWith('/api/functional-areas')) {
      data = { repositories: [], unknownRepositoryIds: [] };
    } else if (init?.method === 'POST') data = { requestNumber: 2 };
    return Promise.resolve(Response.json({ data }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function waiting() {
  return redoSnapshot({
    openTickets: [
      ticket({
        id: 't-1',
        activityType: 'code_review_l1',
        phaseId: 'phase-2',
        kind: 'user_session',
      }),
    ],
    inFlight: { state: 'yours', attention: null, since: null },
  });
}

function view(snapshot = waiting(), initialStep: string | null = null) {
  return (
    <CrLiveView
      snapshot={snapshot}
      accessToken="t"
      apiUrl="http://api.test"
      executionData={null}
      workItem={workItem}
      initialStep={initialStep}
    />
  );
}

describe('CrLiveView — stage 4', () => {
  beforeEach(() => {
    // The Steps view: the page opens on the overview when nothing is stored.
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === 'rogo.cr.view' ? 'rail' : null),
      setItem: vi.fn(),
    });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('asks what landed, fresh, above the step that waits for a person', async () => {
    const fetchMock = stubApi();
    render(view());
    const check = await screen.findByTestId('inputs-check');
    expect(check.textContent).toContain('Since this change request’s base: CR-9 landed');
    expect(
      fetchMock.mock.calls.some(([url]) =>
        url.endsWith('/api/dispatch/change-requests/cr-1/check?fresh=1'),
      ),
    ).toBe(true);
  });

  it('Update from main and redo opens the redo dialog filled from the judgement', async () => {
    stubApi();
    render(view());
    fireEvent.click(
      await screen.findByRole('button', { name: 'Update from main and redo from Release Planner' }),
    );
    await screen.findByTestId('redo-dialog');
    expect(screen.getByLabelText<HTMLSelectElement>('Step').value).toBe('cr:release_planner');
    expect(screen.getByLabelText<HTMLTextAreaElement>('Instructions').value).toBe(
      'Take refund amounts in minor units.',
    );
    expect(screen.getByRole('checkbox', { name: 'Update from main first' })).toHaveProperty(
      'checked',
      true,
    );
    expect(screen.getByText(/filled in from the Dispatcher’s judgement of/)).toBeTruthy();
  });

  it('no inputs check when nothing waits for a person', async () => {
    const fetchMock = stubApi();
    render(view(redoSnapshot()));
    await screen.findByTestId('redo-history');
    expect(screen.queryByTestId('inputs-check')).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => url.includes('check?fresh=1'))).toBe(false);
  });

  it('Redo in the header’s More menu is named for the step shown and opens the dialog on it', async () => {
    stubApi();
    render(view());
    fireEvent.click(await moreItem('Redo from Code review, phase 2…'));
    await screen.findByTestId('redo-dialog');
    expect(screen.getByLabelText<HTMLSelectElement>('Step').value).toBe('phase-2:code_review_l1');
  });

  it('lists the redo requests in the page’s history', async () => {
    stubApi();
    render(view());
    const history = await screen.findByTestId('redo-history');
    await waitFor(() => {
      expect(history.textContent).toContain('Redo 1: Release Planner');
    });
  });

  it('puts the Dispatcher’s mark beside the page’s state', async () => {
    stubApi();
    render(view());
    const mark = await screen.findByRole('button', { name: /^Out of date: Since its base: CR-9/ });
    expect(mark.dataset['kind']).toBe('out_of_date');
  });
});

// The header's More menu, opened, and its item by label (without the line under it). Waits for
// the item: the page's redo read arrives after the first render.
async function moreItem(label: string): Promise<HTMLElement> {
  const more = await screen.findByTestId('cr-more-actions');
  if (more.getAttribute('aria-expanded') !== 'true') fireEvent.click(more);
  return waitFor(() => {
    const item = screen
      .queryAllByRole('menuitem')
      .find((i) => i.querySelector('span > span')?.textContent === label);
    if (item === undefined) throw new Error(`no menu item ${label}`);
    return item;
  });
}

async function openRedo(label: string, target: string) {
  expect(screen.queryByTestId('redo-step')).toBeNull();
  const redo = await moreItem(label);
  expect(redo).toHaveProperty('disabled', false);
  fireEvent.click(redo);
  await screen.findByTestId('redo-dialog');
  expect(screen.getByLabelText<HTMLSelectElement>('Step').value).toBe(target);
  expect(screen.getByRole('checkbox', { name: 'Update from main first' })).toHaveProperty(
    'checked',
    false,
  );
}

// The step views (rail, graph, focus) draw the steps; header Redo sits outside them. What it
// targets comes from the redo targets (`redoTargets.spec.ts`, `RedoHost.spec.tsx`), not the view.
function stubStepView(storedView: string) {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => (key === 'rogo.cr.view' ? storedView : null),
    setItem: vi.fn(),
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {
        /* no layout in jsdom */
      }
      unobserve(): void {
        /* no layout in jsdom */
      }
      disconnect(): void {
        /* no layout in jsdom */
      }
    },
  );
}

function renderStep(storedView: string, snap: CrSnapshot, step: string) {
  render(view(snap, step));
  expect(screen.getByTestId(`view-${storedView}`).getAttribute('aria-pressed')).toBe('true');
  expect(screen.queryByTestId('redo-step')).toBeNull();
}

// The one thing each view decides: the step selected in it reaches the header's Redo, and the
// view carries no Redo of its own.
describe.each(['rail', 'graph', 'focus'])('header Redo in %s view', (storedView) => {
  beforeEach(() => {
    stubStepView(storedView);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('redoes the selected running-phase step with its phase', async () => {
    stubApi();
    renderStep(storedView, redoSnapshot(), 'code_review_l1');
    await openRedo('Redo from Code review, phase 2…', 'phase-2:code_review_l1');
  });
});

// Everything else about header Redo, run once, in the default view.
describe('header Redo', () => {
  const storedView = 'rail';
  beforeEach(() => {
    stubStepView(storedView);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('offers exactly one Preview Deploy Redo, in the header', async () => {
    const snap = redoSnapshot();
    const withPreview: CrSnapshot = {
      ...snap,
      activities: [
        ...snap.activities,
        { activityType: 'preview_deploy', displayName: 'Preview Deploy' },
      ],
      workflowDefinition: {
        ...snap.workflowDefinition,
        steps: [
          ...snap.workflowDefinition.steps,
          activityStep({
            id: 'preview',
            stepIndex: 8,
            activityType: 'preview_deploy',
          }),
        ],
      },
      crActivityRecords: [
        ...snap.crActivityRecords,
        record({
          id: 'preview-run',
          activityType: 'preview_deploy',
          status: 'running',
          completedAt: null,
        }),
      ],
    };
    stubApi(null, report, redoStepsFor(withPreview));
    renderStep(storedView, withPreview, 'preview_deploy');
    await moreItem('Redo from Preview Deploy…');
    expect(screen.queryAllByRole('button', { name: 'Redo from Preview Deploy…' })).toHaveLength(0);
    expect(
      screen.getAllByRole('menuitem').filter((i) => i.textContent === 'Redo from Preview Deploy…'),
    ).toHaveLength(1);
    await openRedo('Redo from Preview Deploy…', 'cr:preview_deploy');
  });

  it('redoes a closed-phase step in its own phase', async () => {
    stubApi();
    const snap = redoSnapshot();
    renderStep(
      storedView,
      {
        ...snap,
        phases: snap.phases.map((p) => ({
          ...p,
          activityRecords: p.activityRecords.filter((r) => r.phaseId === 'phase-1'),
        })),
      },
      'developer',
    );
    await openRedo('Redo from Developer, phase 1…', 'phase-1:developer');
  });

  it('redoes a change-request step without a phase', async () => {
    stubApi();
    renderStep(storedView, redoSnapshot(), 'release_planner');
    await openRedo('Redo from Release Planner…', 'cr:release_planner');
  });

  it('offers Redo… and the default target for a step with no target', async () => {
    const snap = redoSnapshot();
    stubApi(
      null,
      report,
      redoStepsFor(snap, {
        'cr:solution_architect': 'Its worktree is gone.',
        'cr:design_review_l1': 'Its worktree is gone.',
      }),
    );
    renderStep(storedView, snap, 'solution_architect');
    await openRedo('Redo…', 'cr:release_planner');
  });

  it('keeps Redo on the latest run when the card picks an earlier cycle', async () => {
    stubApi();
    const snap = redoSnapshot();
    const runs = [1, 2].map((cycle) =>
      record({
        id: `cycle-${cycle}`,
        activityType: 'code_review_l1',
        phaseId: 'phase-2',
        inputData: { parameters: { cycle } },
      }),
    );
    renderStep(
      storedView,
      {
        ...snap,
        phases: snap.phases.map((p) =>
          p.phase.id === 'phase-2' ? { ...p, activityRecords: runs } : p,
        ),
      },
      'code_review_l1',
    );
    // The picker is on the card's Detail tab.
    fireEvent.click(screen.getByTestId('step-tab-detail'));
    fireEvent.click(screen.getByRole('button', { name: 'cycle 1' }));
    expect(screen.getByTestId('past-cycle-note')).toBeTruthy();
    await openRedo('Redo from Code review, phase 2…', 'phase-2:code_review_l1');
  });

  it.each([
    { status: 'implementation', signal: 'pause', action: 'Pause', pending: 'Pausing…' },
    { status: 'paused', signal: 'resume', action: 'Resume', pending: 'Resuming…' },
    { status: 'implementation', signal: 'cancel', action: 'Cancel', pending: 'Cancelling…' },
  ] as const)('keeps the same target during pending $action', async ({
    status,
    signal,
    action,
    pending,
  }) => {
    const fetchMock = stubApi(signal);
    renderStep(
      storedView,
      redoSnapshot({ changeRequest: changeRequest({ status, crNumber: 5 }) }),
      'code_review_l1',
    );
    fireEvent.click(screen.getByRole('button', { name: action }));
    expect(screen.getByText(pending)).toBeTruthy();
    await openRedo('Redo from Code review, phase 2…', 'phase-2:code_review_l1');
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  });

  it.each([
    {
      step: 'code_review_l1',
      label: 'Redo from Code review, phase 2…',
      target: 'phase-2:code_review_l1',
      phaseId: 'phase-2',
    },
    {
      step: 'release_planner',
      label: 'Redo from Release Planner…',
      target: 'cr:release_planner',
      phaseId: null,
    },
  ])('sends $step with the same phase fields the card sent', async ({
    step,
    label,
    target,
    phaseId,
  }) => {
    const fetchMock = stubApi();
    renderStep(storedView, redoSnapshot(), step);
    await openRedo(label, target);
    await screen.findByTestId('redo-preview');
    fireEvent.click(screen.getByTestId('redo-submit'));
    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        ([url, init]) => url.endsWith('/redo') && init?.method === 'POST',
      );
      expect(post).toBeDefined();
      const body = post?.[1]?.body;
      if (typeof body !== 'string') throw new Error('redo body is not JSON');
      expect(JSON.parse(body)).toEqual({
        activityType: step,
        ...(phaseId !== null && { phaseId }),
        updateBase: false,
        previewToken: 'token-1',
      });
    });
  });

  it('is marked Held when it should wait for earlier work, and Allow together grants the pair', async () => {
    const cr9 = { ...finding.changeRequest, id: 'cr-9', displayNumber: 'CR-9' };
    const held: DispatchReport = {
      ...report,
      outOfDate: [],
      overlaps: [
        {
          key: 'overlap:cr-1:cr-9:payments~payments',
          a: cr9,
          b: finding.changeRequest,
          repositoryId: REPO,
          repositoryName: 'ledgerly-api',
          functionalAreas: [{ a: 'payments', b: 'payments' }],
          capability: null,
          strength: 'both_changed',
          proposes: { kind: 'pause', changeRequestId: 'cr-1' },
          permission: {
            earlierChangeRequestId: 'cr-9',
            laterChangeRequestId: 'cr-1',
            declared: ['payments'],
          },
        },
      ],
    };
    const fetchMock = stubApi(null, held);
    render(view());
    expect(await screen.findByRole('button', { name: /^Held: waits for CR-9/ })).toBeTruthy();
    const note = document.querySelector<HTMLElement>('[data-slot="held-note"]');
    expect(note?.textContent).toMatch(
      /^Held: waits for CR-9 \(payments\), started work it overlaps\./,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Allow CR-\d+ together$/ }));
    await waitFor(() => {
      const grant = fetchMock.mock.calls.find(
        ([url, init]) => url.endsWith('/api/dispatch/permissions') && init?.method === 'POST',
      );
      expect(JSON.parse(grant?.[1]?.body as string)).toEqual({
        customerId: CUSTOMER,
        earlierChangeRequestId: 'cr-9',
        laterChangeRequestId: 'cr-1',
        // What the report showed: the api refuses a grant on a scope that moved since.
        declared: ['payments'],
      });
    });
  });
});

// One redo, always available (_plans/one-redo-always-available.md, Phase 4): the page reads every
// step's redo from the api; "Redo from here" on a rail row opens the dialog on that step, a
// refused row is greyed with its reason, and Restart names the run the page read.
describe('Redo from here and Restart', () => {
  beforeEach(() => {
    stubStepView('rail');
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('opens the dialog on the row’s step; a refused row is greyed with the api’s reason', async () => {
    const snap = redoSnapshot();
    stubApi(
      null,
      report,
      redoStepsFor(snap, { 'phase-2:code_review_l1': 'The step before it is pending.' }),
    );
    render(view(snap, 'release_planner'));
    const rows = await screen.findAllByTestId('step-rail-redo');
    const refused = rows.find(
      (row) => row.getAttribute('aria-describedby') !== null && row.hasAttribute('disabled'),
    );
    expect(rows.filter((row) => row.hasAttribute('disabled'))).toHaveLength(1);
    expect(
      document.querySelector(`[id="${refused?.getAttribute('aria-describedby') ?? ''}"]`)
        ?.textContent,
    ).toBe('Cannot redo from here: The step before it is pending.');
    fireEvent.click(screen.getByRole('button', { name: 'Redo from here: Release Planner' }));
    await screen.findByTestId('redo-dialog');
    expect(screen.getByLabelText<HTMLSelectElement>('Step').value).toBe('cr:release_planner');
  });

  it('Restart in the More menu sends the run the page read as expectedRunId', async () => {
    const snap = redoSnapshot();
    const fetchMock = stubApi(null, report, redoStepsFor(snap, {}, 'run-42'));
    render(view(snap));
    await waitFor(async () => {
      expect(await moreItem('Restart')).toHaveProperty('disabled', false);
    });
    fireEvent.click(await moreItem('Restart'));
    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        ([url, init]) => url.endsWith('/restart') && init?.method === 'POST',
      );
      expect(JSON.parse(post?.[1]?.body as string)).toEqual({ expectedRunId: 'run-42' });
    });
  });

  it('Restart is greyed with the first step’s refusal', async () => {
    const snap = redoSnapshot();
    stubApi(null, report, redoStepsFor(snap, { 'cr:solution_architect': 'Its worktree is gone.' }));
    render(view(snap));
    await waitFor(async () => {
      expect(await moreItem('Restart')).toHaveProperty('disabled', true);
    });
    expect((await moreItem('Restart')).textContent).toBe(
      'RestartCannot restart: Its worktree is gone.',
    );
  });
});
