// @vitest-environment jsdom
// The pane's order (stage 4, 7a): what its change requests come after, on their rows, and what
// the work item comes after, in its properties, each with its note, read from the work item's
// order; the order dialog from a row's Add and from a property chip, the change said and the
// rows read again; what it comes after could not be read, said. The Dispatcher's "Order them"
// link (`act=order&cr=&after=`) opens the dialog with the earlier one picked — a change request,
// or a work item with no change request yet — and leaves the URL. The Dispatcher's marks (7c)
// sit on the rows.

import type {
  ChangeRequestSummary,
  ChoicesResponse,
  DispatchReport,
  FunctionalAreasResponse,
  WorkItem,
  WorkItemChangeRequestsView,
  WorkItemListRow,
  WorkItemOrderView,
  WorkItemRef,
} from '@rogo/api-schemas';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { WorkItemPane } from './WorkItemPane';

const nav = vi.hoisted(() => ({ search: '', push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => nav,
  usePathname: () => '/work-items',
  useSearchParams: () => new URLSearchParams(nav.search),
}));

const replaced: string[] = [];
beforeEach(() => {
  nav.search = '';
  replaced.length = 0;
  vi.spyOn(globalThis.history, 'replaceState').mockImplementation((_state, _unused, url) => {
    replaced.push(String(url ?? ''));
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const uid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T = '2026-09-29T08:00:00.000Z';
const CLIENT = uid(1);
const CUSTOMER = uid(2);
const P1 = uid(201);
const R1 = uid(202);
const RQ22 = uid(22);

const CHOICES: ChoicesResponse = {
  products: [
    {
      id: uid(203),
      name: 'Ledgerly',
      projects: [
        { id: P1, name: 'ledgerly-api', repositories: [{ id: R1, name: 'ledgerly-api' }] },
      ],
    },
  ],
  initiatives: [],
};

const AREAS: FunctionalAreasResponse = { repositories: [], unknownRepositoryIds: [] };

const REQUEST: WorkItem = {
  id: RQ22,
  clientId: CLIENT,
  customerId: CUSTOMER,
  number: 22,
  displayNumber: 'RQ-22',
  title: 'Refund exports',
  description: 'Export refunds.',
  acceptanceCriteria: 'It exports',
  guidance: null,
  status: 'in_progress',
  cancelReason: null,
  duplicateOfId: null,
  reporter: null,
  projectIds: [P1],
  functionalAreas: [],
  createdBy: null,
  createdAt: T,
  updatedAt: T,
  kind: 'request',
  requestType: null,
  why: null,
};

const B7: WorkItemRef = {
  id: uid(7),
  kind: 'bug',
  number: 7,
  displayNumber: 'B-7',
  title: 'Refund rounding',
  status: 'in_progress',
};
const B11: WorkItemRef = {
  id: uid(11),
  kind: 'bug',
  number: 11,
  displayNumber: 'B-11',
  title: 'Ledger drift',
  status: 'todo',
};

function row(ref: WorkItemRef, changeRequestIds: string[] = []): WorkItemListRow {
  return {
    ...ref,
    cancelReason: null,
    duplicateOfId: null,
    initiativeId: null,
    projectIds: [P1],
    functionalAreas: [],
    severity: ref.kind === 'bug' ? 'medium' : null,
    changeRequestIds,
    comesAfter: [],
    context: false,
    rollup: null,
    createdBy: null,
    createdAt: T,
    updatedAt: T,
  };
}

function summary(n: number, over: Partial<ChangeRequestSummary> = {}): ChangeRequestSummary {
  return {
    id: uid(100 + n),
    number: n,
    displayNumber: `CR-${String(n)}`,
    repositoryId: R1,
    repositoryName: 'ledgerly-api',
    title: `Change ${String(n)}`,
    status: 'implementation',
    state: 'moving',
    waitingForYou: false,
    prUrl: null,
    completedAt: null,
    projection: { generation: 0, seq: 1, updatedAt: T },
    unreadable: null,
    updatedAt: T,
    ...over,
  };
}

const CR9 = summary(9);
const CR12 = summary(12, { status: 'completed', state: 'done' });
const CR55 = summary(55, { status: 'draft', state: 'queued' });

function viewOf(readiness: WorkItemChangeRequestsView['changeRequests'][number]['readiness']) {
  return {
    changeRequests: [
      {
        changeRequestId: CR55.id,
        repositoryId: R1,
        position: 1,
        covers: [],
        after: [CR9.id],
        source: { feature: 'cr-intake', id: null },
        createdAt: T,
        summary: CR55,
        readiness,
      },
    ],
    doneWhen: [],
    uncovered: [],
    plan: null,
    readyToClose: false,
  } satisfies WorkItemChangeRequestsView;
}

const WAITS = {
  kind: 'waits' as const,
  on: [{ kind: 'change_request' as const, id: CR9.id, displayNumber: 'CR-9', status: CR9.status }],
};

// RQ-22's order: CR-55 comes after CR-9 of B-7, with a note; RQ-22 comes after B-11.
function orderOf(over: Partial<WorkItemOrderView> = {}): WorkItemOrderView {
  return {
    changeRequests: [
      {
        changeRequestId: CR55.id,
        comesAfter: [
          {
            changeRequest: CR9,
            workItem: B7,
            note: 'Read what CR-9 changed and adapt',
            source: 'manual',
            createdBy: 'jana@ledgerly',
            updatedAt: T,
          },
        ],
        comesBefore: [],
        readiness: WAITS,
      },
    ],
    comesAfter: [{ workItem: B11, note: 'Settle the ledger first', createdBy: null, updatedAt: T }],
    comesBefore: [],
    ...over,
  };
}

const ALL = [row(B7, [CR9.id]), row(B11)];

function renderPane(changeRequests: WorkItemChangeRequestsView = viewOf(WAITS)) {
  const onSaved = vi.fn();
  render(
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <WorkItemPane
        open={{ mode: 'item', item: REQUEST, changeRequests }}
        tenant={{ clientId: CLIENT, customerId: CUSTOMER, productId: null, access: 'all' }}
        me="ops@example.com"
        choices={CHOICES}
        functionalAreas={AREAS}
        allItems={ALL}
        onClose={vi.fn()}
        onOpenItem={vi.fn()}
        onNew={vi.fn()}
        onCreated={vi.fn()}
        onSaved={onSaved}
        onDeleted={vi.fn()}
      />
    </BrowserApiProvider>,
  );
  return { onSaved };
}

// The order, the customer's search and what the case names; the aids suggest nothing, the
// work item has no intake, and anything else fails loudly.
function stub(answer: (url: string, init: RequestInit) => Response | null = () => null) {
  const fetch = vi.fn((input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    const given = answer(url, init);
    if (given !== null) return Promise.resolve(given);
    if (url.includes(`/api/work-items/${RQ22}/order?`)) {
      return Promise.resolve(Response.json({ data: orderOf() }));
    }
    if (url.includes('/change-requests/search?')) {
      return Promise.resolve(
        Response.json({
          data: [
            { ...CR9, workItem: B7 },
            { ...CR12, workItem: null },
          ],
        }),
      );
    }
    if (url.includes('/aids/')) {
      return Promise.resolve(Response.json({ data: { suggestions: [] } }));
    }
    if (url.includes('/api/cr-intake/intakes?')) {
      return Promise.resolve(Response.json({ data: [] }));
    }
    return Promise.resolve(Response.json({ error: { code: 'NOT_STUBBED' } }, { status: 500 }));
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

const section = () => screen.getByRole('region', { name: 'Change requests' });
const crRow = () => {
  const found = within(section()).getByRole('link', { name: /CR-55/ }).closest('li');
  if (found === null) throw new Error('No CR-55 row');
  return found;
};
const property = (label: string) => {
  const term = screen.getAllByText(label).find((el) => el.closest('dt') !== null);
  const dd = term?.closest('[data-slot="property-row"]')?.querySelector('dd');
  if (dd === null || dd === undefined) throw new Error(`No property ${label}`);
  return dd;
};

describe('WorkItemPane — the order', () => {
  it('shows what its change requests and the work item come after, with the notes', async () => {
    stub();
    renderPane();
    const chip = await within(crRow()).findByRole('button', { name: /CR-9/ });
    expect(chip.textContent).toContain('B-7');
    expect(chip.textContent).toContain('Read what CR-9 changed and adapt');
    expect(crRow().textContent).toContain('Waits on CR-9, implementation');
    const after = property('Comes after');
    expect(within(after).getByRole('button', { name: /B-11/ }).textContent).toContain(
      'Settle the ledger first',
    );
    expect(after.textContent).toContain(
      'Its first change requests wait until all of B-11’s are done.',
    );
  });

  it('adds what a draft comes after from its row, says so and reads the rows again', async () => {
    const user = userEvent.setup();
    const fetch = stub((url, init) => {
      if (init.method === 'PUT' && url.includes(`/change-requests/${CR55.id}/after/${CR12.id}`)) {
        return Response.json({ data: orderOf() });
      }
      if (url.includes(`/api/work-items/${RQ22}/change-requests?`)) {
        return Response.json({ data: viewOf({ kind: 'ready', since: T }) });
      }
      return null;
    });
    renderPane();
    await user.click(
      await within(crRow()).findByRole('button', { name: 'Add what CR-55 comes after' }),
    );
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'What CR-55 comes after' })).toBeTruthy();
    expect(dialog.textContent).toContain('RQ-22, ledgerly-api');
    await user.click(await within(dialog).findByRole('option', { name: /Change 12/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(screen.getByText('CR-55 now comes after CR-12.')).toBeTruthy();
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => {
      expect(crRow().textContent).toContain('Readyits turn has come.');
    });
    expect(
      fetch.mock.calls.filter(([url]) => String(url).includes(`/api/work-items/${RQ22}/order?`))
        .length,
    ).toBeGreaterThan(1);
  });

  it('edits and removes what the work item comes after from its property', async () => {
    const user = userEvent.setup();
    const fetch = stub((_url, init) =>
      init.method === 'DELETE' ? new Response(null, { status: 204 }) : null,
    );
    renderPane();
    const after = await waitFor(() => property('Comes after'));
    await user.click(within(after).getByRole('button', { name: /B-11/ }));
    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByRole('heading', { name: 'Edit what RQ-22 comes after' }),
    ).toBeTruthy();
    expect(within(dialog).getByLabelText<HTMLTextAreaElement>('Note to RQ-22').value).toBe(
      'Settle the ledger first',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => {
      expect(screen.getByText('RQ-22 no longer comes after B-11.')).toBeTruthy();
    });
    const del = fetch.mock.calls.find(([, init]) => init?.method === 'DELETE');
    expect(String(del?.[0])).toBe(
      `http://api.test/api/work-items/${RQ22}/after/${B11.id}?customerId=${CUSTOMER}`,
    );
  });

  it('says so when what it comes after could not be read', async () => {
    stub((url) =>
      url.includes('/order?') ? Response.json({ error: { code: 'BOOM' } }, { status: 500 }) : null,
    );
    renderPane();
    await waitFor(() => {
      expect(property('Comes after').textContent).toBe(
        'What it comes after could not be read. Reload to try again.',
      );
    });
    expect(crRow().textContent).not.toContain('Comes after');
  });

  it("opens the dialog from the Dispatcher's link, the earlier change request picked, and leaves the URL", async () => {
    nav.search = `item=RQ-22&act=order&cr=${CR55.id}&after=${CR9.id}`;
    stub((url) => {
      if (url.endsWith(`/api/change-requests/${CR9.id}`)) {
        return Response.json({ data: { id: CR9.id, crNumber: 9 } });
      }
      return null;
    });
    renderPane(viewOf({ kind: 'ready', since: T }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'What CR-55 comes after' })).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByLabelText('Note to CR-55'));
    await waitFor(() => {
      expect(
        within(dialog)
          .getByRole('option', { name: /Change 9/ })
          .getAttribute('aria-selected'),
      ).toBe('true');
    });
    expect(replaced).toEqual(['/work-items?item=RQ-22']);
  });

  it('opens on the work item when the link names a work item with no change request yet', () => {
    nav.search = `item=RQ-22&act=order&cr=${CR55.id}&after=${B11.id}`;
    stub();
    renderPane();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'What RQ-22 comes after' })).toBeTruthy();
    expect(
      within(dialog)
        .getByRole('option', { name: /Ledger drift/ })
        .getAttribute('aria-selected'),
    ).toBe('true');
  });

  it('marks a row the Dispatcher found overlapping', async () => {
    const report: DispatchReport = {
      customerId: CUSTOMER,
      acts: false,
      evaluatedAt: T,
      next: [],
      outOfDate: [],
      overlaps: [
        {
          key: 'overlap:x',
          a: {
            kind: 'change_request',
            id: CR55.id,
            displayNumber: 'CR-55',
            title: CR55.title,
            repositoryId: R1,
            repositoryName: 'ledgerly-api',
            workItemId: RQ22,
            station: 'queued',
            state: 'queued',
            started: false,
          },
          b: {
            kind: 'change_request',
            id: CR9.id,
            displayNumber: 'CR-9',
            title: CR9.title,
            repositoryId: R1,
            repositoryName: 'ledgerly-api',
            workItemId: B7.id,
            station: 'build',
            state: 'moving',
            started: true,
          },
          repositoryId: R1,
          repositoryName: 'ledgerly-api',
          functionalAreas: [{ a: 'refunds', b: 'refunds' }],
          capability: null,
          strength: 'one_changed',
          proposes: null,
          permission: null,
        },
      ],
      dismissed: 0,
      acted: [],
      judged: { today: 0, max: 20 },
    };
    stub((url) => (url.includes('/api/dispatch?') ? Response.json({ data: report }) : null));
    renderPane();
    expect(
      await within(crRow()).findByRole('button', { name: /^Overlaps: With CR-9 in refunds/ }),
    ).toBeTruthy();
  });
});
