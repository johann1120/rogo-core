// @vitest-environment jsdom
// The CR page names the intake it came from (stage 2, chunk 4f, "The CR
// page"): "from RQ-22, intake 1" beside its work item, a link to that intake,
// and what the analyst understood. Only a CR intake made asks; a CR that
// began before 4c names its work item alone, and a failed read leaves the
// work item line as it was.

import type { IntakeDetail, IntakeView, LinkedWorkItem } from '@rogo/api-schemas';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { changeRequest, snapshot } from '../../../shared/lib/__fixtures__/snapshot';

import { CrLiveView } from './CrLiveView';
import { madeByIntake, summaryOf } from './IntakeOrigin';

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

const CUSTOMER = '00000000-0000-4000-8000-000000000002';
const INTAKE_ID = '00000000-0000-4000-8000-0000000000d1';
const T0 = '2026-09-27T10:14:00.000Z';

const RQ22: LinkedWorkItem = {
  id: '00000000-0000-4000-8000-000000000022',
  customerId: CUSTOMER,
  kind: 'request',
  number: 22,
  displayNumber: 'RQ-22',
  title: 'Reopen a closed change request',
  status: 'in_progress',
};

const INTAKE: IntakeView = {
  id: INTAKE_ID,
  customerId: CUSTOMER,
  workItemId: RQ22.id,
  workItemRef: 'RQ-22',
  kind: 'request',
  purpose: 'shape',
  reason: null,
  failureReason: null,
  number: 1,
  status: 'approved',
  mode: 'headless',
  sessionKey: null,
  pinned: {},
  doneWhen: [],
  workItemVersion: T0,
  workItemDigest: 'digest',
  assignments: null,
  verdict: 'proceed',
  submittedVersion: 3,
  createdBy: 'ops@example.com',
  approvedBy: 'ops@example.com',
  createdAt: T0,
  updatedAt: T0,
  approvedAt: T0,
};

const DETAIL: IntakeDetail = {
  intake: INTAKE,
  proposal: {
    intakeId: INTAKE_ID,
    version: 3,
    proposal: { understood: ['An operator can reopen a change request closed by mistake.'] },
    changed: [],
    submitted: true,
    createdAt: T0,
  },
  questions: [],
  decisions: [],
  comments: [],
  changeRequests: [],
};

const FROM_INTAKE = { origin: { feature: 'cr-intake', id: INTAKE_ID, key: 'C1' } };

// Answers the two intake reads; everything else the page asks for fails,
// which it must survive.
function stubApi(intake: IntakeView | null | 'fails' = INTAKE) {
  const fetch = vi.fn((input: string | URL) => {
    const url = String(input);
    if (url.includes('/api/cr-intake/by-change-request/')) {
      return Promise.resolve(
        intake === 'fails'
          ? Response.json({ error: { code: 'BOOM', message: 'boom' } }, { status: 500 })
          : Response.json({ data: intake }),
      );
    }
    if (url.includes(`/api/cr-intake/intakes/${INTAKE_ID}?customerId=${CUSTOMER}`)) {
      return Promise.resolve(Response.json({ data: DETAIL }));
    }
    return Promise.resolve(
      Response.json({ error: { code: 'NOT_STUBBED', message: url } }, { status: 500 }),
    );
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function intakeReads(fetch: ReturnType<typeof stubApi>) {
  return fetch.mock.calls.filter(([input]) => String(input).includes('/api/cr-intake/'));
}

function renderView(
  metadata: Record<string, unknown> | undefined,
  workItem: LinkedWorkItem | null,
) {
  render(
    <CrLiveView
      snapshot={snapshot({
        changeRequest: changeRequest({
          status: 'design',
          ...(metadata === undefined ? {} : { metadata }),
        }),
      })}
      accessToken="t"
      apiUrl="http://api.test"
      executionData={null}
      workItem={workItem}
    />,
  );
}

describe('the intake a CR came from', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('says which intake of which work item, links to it, and says what was understood', async () => {
    const fetch = stubApi();
    renderView(FROM_INTAKE, RQ22);

    const line = await screen.findByTestId('cr-work-item');
    const link = await within(line).findByRole('link', { name: 'intake 1', hidden: true });
    expect(link.getAttribute('href')).toBe('/work-items/RQ-22/intake/1');
    expect(line.textContent).toMatch(/^from .*RQ-22 Reopen a closed change request, intake 1$/);
    expect(
      within(line).getByRole('link', { name: /RQ-22/, hidden: true }).getAttribute('href'),
    ).toBe('/work-items?item=RQ-22');
    expect((await screen.findByTestId('cr-intake-summary')).textContent).toBe(
      'An operator can reopen a change request closed by mistake.',
    );
    expect(String(intakeReads(fetch)[0]?.[0])).toBe(
      'http://api.test/api/cr-intake/by-change-request/cr-1',
    );
  });

  it('says what the change is at the top of the overview, from the one intake read', async () => {
    const fetch = stubApi();
    renderView(FROM_INTAKE, RQ22);
    const about = await screen.findByTestId('overview-about');
    expect((await within(about).findByTestId('overview-about-understood')).textContent).toBe(
      'An operator can reopen a change request closed by mistake.',
    );
    expect(within(about).getByRole('link', { name: 'intake 1' }).getAttribute('href')).toBe(
      '/work-items/RQ-22/intake/1',
    );
    expect(intakeReads(fetch)).toHaveLength(2);
  });

  // cr-focus-view-declutter 6.1: one line; "more" only when it does not fit.
  it('shows the summary on one line, with "more" only when it does not fit', async () => {
    stubApi();
    renderView(FROM_INTAKE, RQ22);
    const summary = await screen.findByTestId('cr-intake-summary');
    expect(summary.className).toContain('truncate');
    expect(screen.queryByTestId('cr-intake-summary-toggle')).toBeNull();
  });

  it('opens and folds a summary that does not fit', async () => {
    const user = userEvent.setup();
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(900);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300);
    stubApi();
    renderView(FROM_INTAKE, RQ22);
    const toggle = await screen.findByTestId('cr-intake-summary-toggle');
    expect(toggle.textContent).toBe('more');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await user.click(toggle);
    expect(toggle.textContent).toBe('less');
    expect(screen.getByTestId('cr-intake-summary').className).not.toContain('truncate');
    await user.click(toggle);
    expect(screen.getByTestId('cr-intake-summary').className).toContain('truncate');
    vi.restoreAllMocks();
  });

  it('links by the work item’s number now, when it has been renumbered since', async () => {
    stubApi({ ...INTAKE, workItemRef: 'RQ-22' });
    renderView(FROM_INTAKE, { ...RQ22, kind: 'epic', displayNumber: 'E-22' });
    const line = await screen.findByTestId('cr-work-item');
    const link = await within(line).findByRole('link', { name: 'intake 1', hidden: true });
    expect(link.getAttribute('href')).toBe('/work-items/E-22/intake/1');
  });

  it('asks nothing for a CR that began before intake was its own feature', () => {
    const fetch = stubApi();
    renderView({ requestedAreas: [] }, RQ22);
    expect(intakeReads(fetch)).toHaveLength(0);
    expect(screen.getByTestId('cr-work-item').textContent).toMatch(
      /^from .*RQ-22 Reopen a closed change request$/,
    );
    expect(screen.queryByRole('link', { name: /^intake/, hidden: true })).toBeNull();
  });

  it('keeps the work item line when the intake cannot be read', async () => {
    const fetch = stubApi('fails');
    renderView(FROM_INTAKE, RQ22);
    await waitFor(() => {
      expect(intakeReads(fetch)).toHaveLength(1);
    });
    expect(screen.getByTestId('cr-work-item').textContent).toMatch(
      /^from .*RQ-22 Reopen a closed change request$/,
    );
    expect(screen.queryByRole('link', { name: /^intake/ })).toBeNull();
    expect(screen.queryByTestId('cr-intake-summary')).toBeNull();
  });

  it('says nothing for a CR with no work item and no intake', () => {
    const fetch = stubApi();
    renderView(undefined, null);
    expect(screen.queryByTestId('cr-work-item')).toBeNull();
    expect(intakeReads(fetch)).toHaveLength(0);
  });

  it('names the intake even when the work item could not be read', async () => {
    stubApi();
    renderView(FROM_INTAKE, null);
    const line = await screen.findByTestId('cr-work-item');
    const link = await within(line).findByRole('link', { name: 'intake 1', hidden: true });
    expect(link.getAttribute('href')).toBe('/work-items/RQ-22/intake/1');
    expect(screen.getByTestId('cr-work-item').textContent).toMatch(/^from RQ-22, intake 1$/);
  });
});

describe('IntakeOrigin, pure', () => {
  it('knows a CR intake made by its origin', () => {
    expect(madeByIntake(FROM_INTAKE)).toBe(true);
    expect(madeByIntake({ origin: { feature: 'dev', id: 'x', key: 'C1' } })).toBe(false);
    expect(madeByIntake({})).toBe(false);
    expect(madeByIntake()).toBe(false);
  });

  it('sums up what was understood, or nothing', () => {
    expect(summaryOf(DETAIL.proposal)).toBe(
      'An operator can reopen a change request closed by mistake.',
    );
    expect(summaryOf(null)).toBeNull();
    // The summary alone — the first entry; the rest is on the intake the line links to.
    expect(
      summaryOf({
        intakeId: INTAKE_ID,
        version: 1,
        proposal: { understood: ['Reopen a closed change request.', 'It keeps its history.'] },
        changed: [],
        submitted: false,
        createdAt: T0,
      }),
    ).toBe('Reopen a closed change request.');
    expect(
      summaryOf({
        intakeId: INTAKE_ID,
        version: 1,
        proposal: {},
        changed: [],
        submitted: false,
        createdAt: T0,
      }),
    ).toBeNull();
  });
});
