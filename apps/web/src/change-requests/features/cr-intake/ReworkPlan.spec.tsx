// @vitest-environment jsdom
// Rework plan on an Epic's pane (stage 4, 9b): offered on the plan's line and under ⋯ on an open
// Epic with a plan, and nowhere else; the dialog asks why, refuses to start without it, starts
// the rework intake with its reason and opens it; an open intake is said, with a link to it; and
// the Dispatcher's link (`act=rework&from=<judgement>`) opens the dialog with the reason filled in
// from that judgement, and closing it takes the link out of the URL.

import type {
  ChoicesResponse,
  DispatchReport,
  FunctionalAreasResponse,
  WorkItem,
  WorkItemChangeRequestsView,
} from '@rogo/api-schemas';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserApiProvider } from '@/shared/lib/browserApi';
import { WorkItemPane } from '@/work-tracking/features/work-items/WorkItemPane';

import {
  CLIENT,
  CR,
  CUSTOMER,
  E3,
  EPIC_BEFORE,
  EPIC_ITEM,
  intakeView,
  PROJECT,
  REASON,
  REPO,
} from './__fixtures__/rework';

const nav = vi.hoisted(() => ({
  push: vi.fn(),
  refresh: vi.fn(),
  replace: vi.fn(),
  search: '',
}));
vi.mock('next/navigation', () => ({
  useRouter: () => nav,
  usePathname: () => '/work-items',
  useSearchParams: () => new URLSearchParams(nav.search),
}));

beforeEach(() => {
  nav.search = '';
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const JUDGEMENT = '00000000-0000-4000-8000-00000000d001';

const CHOICES: ChoicesResponse = {
  products: [
    {
      id: '00000000-0000-4000-8000-0000000000f1',
      name: 'Ledgerly',
      projects: [
        { id: PROJECT, name: 'ledgerly', repositories: [{ id: REPO, name: 'ledgerly-api' }] },
      ],
    },
  ],
  initiatives: [],
};

const AREAS: FunctionalAreasResponse = { repositories: [], unknownRepositoryIds: [] };

const EPIC = EPIC_ITEM;

function renderPane(item: WorkItem, changeRequests: WorkItemChangeRequestsView | null) {
  render(
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <WorkItemPane
        open={{ mode: 'item', item, changeRequests }}
        tenant={{ clientId: CLIENT, customerId: CUSTOMER, productId: null, access: 'all' }}
        me="ops@example.com"
        choices={CHOICES}
        functionalAreas={AREAS}
        allItems={[]}
        onClose={vi.fn()}
        onOpenItem={vi.fn()}
        onNew={vi.fn()}
        onCreated={vi.fn()}
        onSaved={vi.fn()}
        onDeleted={vi.fn()}
      />
    </BrowserApiProvider>,
  );
}

// The routes a case names; the Epic has no intake open, and anything else fails loudly.
function stub(answer: (url: string, init: RequestInit) => Response | null) {
  const fetch = vi.fn((input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    const given = answer(url, init);
    if (given !== null) return Promise.resolve(given);
    if (url.includes('/api/cr-intake/intakes?'))
      return Promise.resolve(Response.json({ data: [] }));
    return Promise.resolve(Response.json({ error: { code: 'NOT_STUBBED' } }, { status: 500 }));
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

const section = () => screen.getByRole('region', { name: 'Change requests' });
const dialog = () => screen.getByRole('dialog', { name: 'Rework E-3’s plan' });

function startCall(fetch: ReturnType<typeof stub>) {
  return fetch.mock.calls.find(
    ([url, init]) => String(url).endsWith('/api/cr-intake/intakes') && init?.method === 'POST',
  );
}

describe('Rework plan on the Epic’s pane', () => {
  it('asks why, refuses to start without it, then starts the rework intake and opens it', async () => {
    const user = userEvent.setup();
    const fetch = stub((url, init) =>
      url.endsWith('/api/cr-intake/intakes') && init.method === 'POST'
        ? Response.json({ data: intakeView({ status: 'reading', number: 2 }) }, { status: 201 })
        : null,
    );
    renderPane(EPIC, EPIC_BEFORE);
    await user.click(within(section()).getByRole('button', { name: 'Rework plan' }));

    const open = dialog();
    expect(within(open).getByLabelText('Why')).toBe(document.activeElement);
    expect(
      within(open).getByText(
        /An intake reads plan v1, the five change requests of E-3 and what landed since, and proposes plan v2\./,
      ),
    ).toBeTruthy();

    await user.click(within(open).getByRole('button', { name: 'Start rework' }));
    expect(within(open).getByText('Say why the plan is reworked.')).toBeTruthy();
    expect(within(open).getByLabelText('Why').getAttribute('aria-invalid')).toBe('true');
    expect(startCall(fetch)).toBeUndefined();

    await user.type(within(open).getByLabelText('Why'), 'Amounts moved to minor units.');
    expect(within(open).queryByText('Say why the plan is reworked.')).toBeNull();
    await user.click(within(open).getByRole('button', { name: 'Start rework' }));
    await waitFor(() => {
      expect(nav.push).toHaveBeenCalledWith('/work-items/E-3/intake/2');
    });
    expect(JSON.parse(startCall(fetch)?.[1]?.body as string)).toEqual({
      customerId: CUSTOMER,
      workItemId: E3,
      purpose: 'rework',
      reason: 'Amounts moved to minor units.',
    });
  });

  it('is under ⋯ too, above Start another intake', async () => {
    const user = userEvent.setup();
    stub(() => null);
    renderPane(EPIC, EPIC_BEFORE);
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    const [first] = await screen.findAllByRole('menuitem');
    expect(first?.textContent).toContain('Rework plan');
    expect(first?.textContent).toContain(
      'An intake writes the next plan version; drafts follow it',
    );
    await user.click(screen.getByRole('menuitem', { name: /Rework plan/ }));
    expect(dialog()).toBeTruthy();
  });

  it('says an open intake stands in the way, with a link to it', async () => {
    const user = userEvent.setup();
    stub((url, init) =>
      url.endsWith('/api/cr-intake/intakes') && init.method === 'POST'
        ? Response.json(
            {
              error: {
                code: 'INTAKE_OPEN',
                message: 'an intake is open',
                details: { intake: { number: 3 } },
              },
            },
            { status: 409 },
          )
        : null,
    );
    renderPane(EPIC, EPIC_BEFORE);
    await user.click(within(section()).getByRole('button', { name: 'Rework plan' }));
    await user.type(within(dialog()).getByLabelText('Why'), 'Minor units.');
    await user.click(within(dialog()).getByRole('button', { name: 'Start rework' }));
    expect(
      await within(dialog()).findByText(
        /Intake 3 of E-3 is still open\. Finish or cancel it, then rework the plan\./,
      ),
    ).toBeTruthy();
    expect(within(dialog()).getByRole('link', { name: 'Open intake 3' }).getAttribute('href')).toBe(
      '/work-items/E-3/intake/3',
    );
    expect(nav.push).not.toHaveBeenCalled();
  });

  it('is not offered on an Epic without a plan, nor on a Request', async () => {
    const user = userEvent.setup();
    stub(() => null);
    renderPane(EPIC, { ...EPIC_BEFORE, plan: null });
    expect(within(section()).queryByRole('button', { name: 'Rework plan' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.queryByRole('menuitem', { name: /Rework plan/ })).toBeNull();
    cleanup();

    const request: WorkItem = {
      ...EPIC,
      kind: 'request',
      displayNumber: 'RQ-22',
      requestType: null,
      why: null,
    };
    renderPane(request, { ...EPIC_BEFORE, plan: null });
    expect(screen.queryByRole('button', { name: 'Rework plan' })).toBeNull();
  });
});

describe('the Dispatcher’s link', () => {
  const report: DispatchReport = {
    customerId: CUSTOMER,
    acts: false,
    evaluatedAt: '2026-09-29T10:31:00.000Z',
    next: [],
    outOfDate: [
      {
        kind: 'landed',
        key: `landed:${CR[7]}`,
        changeRequest: {
          kind: 'change_request',
          id: CR[7],
          displayNumber: 'CR-7',
          title: 'Refund dialog on the payment page',
          repositoryId: REPO,
          repositoryName: 'ledgerly-api',
          workItemId: E3,
          station: 'queued',
          state: 'queued',
          started: false,
        },
        basis: { kind: 'brief', sha: '3e9f0a6', at: null },
        landed: [],
        judgement: {
          id: JUDGEMENT,
          status: 'affects',
          reason: REASON,
          redo: 'brief',
          note: null,
          at: '2026-09-29T10:31:00.000Z',
        },
        proposes: { kind: 'rework_plan', epicDisplay: 'E-3', judgementId: JUDGEMENT },
      },
    ],
    overlaps: [],
    dismissed: 0,
    acted: [],
    judged: { today: 1, max: 50 },
  };

  it('opens the dialog with the reason filled in from the judgement, and closing it drops the link', async () => {
    const user = userEvent.setup();
    const replaceState = vi.spyOn(globalThis.history, 'replaceState');
    nav.search = `item=E-3&act=rework&from=${JUDGEMENT}`;
    stub((url) =>
      url.includes('/api/dispatch?customerId=') ? Response.json({ data: report }) : null,
    );
    renderPane(EPIC, EPIC_BEFORE);
    const open = dialog();
    await waitFor(() => {
      expect(within(open).getByLabelText('Why')).toHaveProperty('value', REASON);
    });
    expect(
      within(open).getByText(/Filled in from the Dispatcher’s finding on CR-7\./),
    ).toBeTruthy();

    await user.click(within(open).getByRole('button', { name: 'Cancel' }));
    expect(replaceState).toHaveBeenCalledWith(null, '', '/work-items?item=E-3');
    replaceState.mockRestore();
  });

  it('says so when the finding cannot be read, and the reason is the person’s', async () => {
    nav.search = `item=E-3&act=rework&from=${JUDGEMENT}`;
    stub(() => null);
    renderPane(EPIC, EPIC_BEFORE);
    expect(
      await within(dialog()).findByText(
        /The Dispatcher’s finding could not be read: say why in your own words\./,
      ),
    ).toBeTruthy();
    expect(within(dialog()).getByLabelText('Why')).toHaveProperty('value', '');
  });
});
