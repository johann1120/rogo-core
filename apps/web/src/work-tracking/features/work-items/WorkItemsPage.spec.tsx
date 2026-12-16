// @vitest-environment jsdom
// The Work Items page: a filter written to the URL and remembered for the
// customer; the remembered view brought back on a visit whose URL names no
// filter (and not otherwise); Reset back to Open, forgetting it; Enter on a
// number in the search opening that work item; New (by pointer and by C);
// "Add epic" opening a new Epic for its Initiative; the keyboard's cursor,
// Enter and Esc; the pane's slot, a missing work item included; and a
// customer with nothing yet. The pane itself is stubbed: it has its own spec.

import type { WorkItem, WorkItemListResponse, WorkItemListRow } from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TenantProvider, useTenantSwitch } from '@/organization/components/tenant/TenantProvider';
import { Button } from '@/shared/components/ui/button';
import { BrowserApiProvider } from '@/shared/lib/browserApi';

import type { WorkItemsPageData } from './pageData';
import { WorkItemsPage } from './WorkItemsPage';

const nav = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  search: '',
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: nav.push, replace: nav.replace, refresh: nav.refresh }),
  usePathname: () => '/work-items',
  useSearchParams: () => new URLSearchParams(nav.search),
}));

vi.mock('./WorkItemPane', () => ({
  WorkItemPane: ({
    open,
    tenant,
  }: {
    readonly tenant: { customerId: string };
    readonly open: {
      mode: string;
      kind?: string;
      initiativeId?: string | null;
      item?: { updatedAt?: string };
    };
  }) => (
    <section
      aria-label="Work item pane"
      data-customer={tenant.customerId}
      data-updated={open.item?.updatedAt}
      data-kind={open.kind}
      data-initiative={open.initiativeId ?? undefined}
    >
      {open.mode}
    </section>
  ),
}));

// A new work item opens in a dialog over the list, in place: no navigation.
function newPane(): HTMLElement {
  const dialog = screen.getByRole('dialog', { hidden: true });
  expect(within(dialog).getByText('New work item', { selector: 'h2' })).toBeTruthy();
  return within(dialog).getByLabelText('Work item pane');
}

const CLIENT = '00000000-0000-4000-8000-000000000001';
const CUSTOMER = '00000000-0000-4000-8000-000000000002';
const MEMORY = `rogo.work-items.${CUSTOMER}`;
const TENANT = {
  clientId: CLIENT,
  customerId: CUSTOMER,
  productId: null,
  access: 'all' as const,
};
const CLIENTS = [
  { id: CLIENT, name: 'Shyfox AI', customers: [{ id: CUSTOMER, name: 'Rogo', products: [] }] },
];

function row(
  over: Partial<WorkItemListRow> & Pick<WorkItemListRow, 'id' | 'kind' | 'displayNumber' | 'title'>,
): WorkItemListRow {
  return {
    number: Number(over.displayNumber.split('-')[1]),
    status: 'todo',
    cancelReason: null,
    duplicateOfId: null,
    initiativeId: null,
    projectIds: [],
    functionalAreas: [],
    severity: null,
    changeRequestIds: [],
    comesAfter: [],
    context: false,
    rollup: null,
    createdBy: null,
    createdAt: '2026-09-01T10:00:00.000Z',
    updatedAt: '2026-09-20T10:00:00.000Z',
    ...over,
  };
}

const ROWS: WorkItemListRow[] = [
  row({
    id: 'i3',
    kind: 'initiative',
    displayNumber: 'I-3',
    title: 'Audit trail',
    rollup: {
      epicCount: 0,
      statusCounts: { todo: 0, in_progress: 0, done: 0, canceled: 0 },
      functionalAreas: [],
      projectIds: [],
      changeRequestCount: 0,
    },
  }),
  row({ id: 'rq22', kind: 'request', displayNumber: 'RQ-22', title: 'Reopen a change request' }),
  row({ id: 'b17', kind: 'bug', displayNumber: 'B-17', title: 'Facts lost' }),
];

const LIST: WorkItemListResponse = {
  data: ROWS,
  total: 3,
  customerTotal: 3,
  counts: {
    kind: { initiative: 1, request: 1, bug: 1 },
    status: { todo: 3 },
    functionalArea: {},
    project: {},
    createdBy: {},
  },
  names: { projects: {}, functionalAreas: {}, systems: {} },
};

function renderPage(over: Partial<WorkItemsPageData> = {}, search = '') {
  nav.search = search;
  const props: WorkItemsPageData = {
    tenant: TENANT,
    me: 'operator@shyfox.ai',
    filters: {
      statuses: ['todo', 'in_progress'],
      kinds: [],
      functionalAreas: [],
      projectIds: [],
      createdBy: [],
      q: '',
    },
    filtersInUrl: false,
    list: LIST,
    allItems: ROWS,
    choices: { products: [], initiatives: [] },
    functionalAreas: { repositories: [], unknownRepositoryIds: [] },
    open: null,
    folded: [],
    ...over,
  };
  render(
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <TenantProvider state={{ tenant: TENANT, clients: CLIENTS, error: null }}>
        <WorkItemsPage {...props} />
      </TenantProvider>
    </BrowserApiProvider>,
  );
}

const PUSH = { scroll: false };

afterEach(() => {
  cleanup();
  localStorage.clear();
  // biome-ignore lint/suspicious/noDocumentCookie: each test starts with no tenant preference
  document.cookie = 'rogo.customer=; Path=/; Max-Age=0';
  nav.push.mockClear();
  nav.replace.mockClear();
  nav.refresh.mockClear();
});

describe('WorkItemsPage — the filters', () => {
  it('writes a filter to the URL and remembers it for the customer', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Type' }));
    await userEvent.click(screen.getByRole('option', { name: (name) => name.startsWith('Bug') }));
    expect(nav.replace).toHaveBeenLastCalledWith('/work-items?kind=bug', PUSH);
    expect(localStorage.getItem(MEMORY)).toBe('kind=bug');
  });

  it('writes a Status preset: All in full, Open as nothing', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Status: Open' }));
    await userEvent.click(screen.getByRole('radio', { name: 'All' }));
    expect(nav.replace).toHaveBeenLastCalledWith(
      '/work-items?status=todo%2Cin_progress%2Cdone%2Ccanceled',
      PUSH,
    );
    expect(localStorage.getItem(MEMORY)).toBe('status=todo%2Cin_progress%2Cdone%2Ccanceled');
  });

  it('writes what is typed into the search to the URL', async () => {
    renderPage();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search work items' }), 'x');
    expect(nav.replace).toHaveBeenLastCalledWith('/work-items?q=x', PUSH);
  });

  it('brings back the remembered view on a visit whose URL names no filter', () => {
    localStorage.setItem(MEMORY, 'kind=bug&fold=bugs');
    renderPage();
    expect(nav.replace).toHaveBeenCalledTimes(1);
    expect(nav.replace).toHaveBeenCalledWith('/work-items?kind=bug&fold=bugs', PUSH);
  });

  it('leaves a URL that names its filters alone', () => {
    localStorage.setItem(MEMORY, 'kind=bug');
    renderPage(
      {
        filters: {
          statuses: ['done'],
          kinds: [],
          functionalAreas: [],
          projectIds: [],
          createdBy: [],
          q: '',
        },
        filtersInUrl: true,
      },
      'status=done',
    );
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it('Reset returns to Open and forgets the remembered view', async () => {
    localStorage.setItem(MEMORY, 'kind=bug');
    renderPage(
      {
        filters: {
          statuses: ['todo', 'in_progress'],
          kinds: ['bug'],
          functionalAreas: [],
          projectIds: [],
          createdBy: [],
          q: '',
        },
        filtersInUrl: true,
      },
      'kind=bug',
    );
    expect(screen.getByRole('button', { name: 'Type: Bug' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(nav.replace).toHaveBeenLastCalledWith('/work-items', PUSH);
    expect(localStorage.getItem(MEMORY)).toBeNull();
  });

  it('counts "n of m work items"', () => {
    renderPage({ list: { ...LIST, total: 2, customerTotal: 9 } });
    expect(screen.getByText('2 of 9 work items')).toBeTruthy();
  });

  it('says when the cap cut the list', () => {
    renderPage({ list: { ...LIST, total: 812 } });
    expect(screen.getByText('Showing 3 of 812. Narrow the filters to see the rest.')).toBeTruthy();
  });
});

describe('WorkItemsPage — opening work items', () => {
  it('opens the work item a number names on Enter in the search', async () => {
    renderPage(
      {
        filters: {
          statuses: ['todo', 'in_progress'],
          kinds: [],
          functionalAreas: [],
          projectIds: [],
          createdBy: [],
          q: 'rq-22',
        },
        filtersInUrl: true,
      },
      'q=rq-22',
    );
    await userEvent.click(screen.getByRole('searchbox', { name: 'Search work items' }));
    await userEvent.keyboard('{Enter}');
    expect(nav.push).toHaveBeenCalledWith('/work-items?q=rq-22&item=RQ-22', PUSH);
  });

  it('offers the five kinds under New, Request first, and opens a new one', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'New' }));
    const menu = screen.getByRole('menu', { name: 'New work item' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual([
      'RequestA feature, a change or a chore',
      'BugSomething is broken',
      'Tech debtIt works, but it costs to carry',
      'EpicA larger piece of work; it can span projects',
      'InitiativeA goal that groups Epics',
    ]);
    await userEvent.click(within(menu).getByRole('menuitem', { name: /^Bug/ }));
    expect(newPane().dataset['kind']).toBe('bug');
    expect(nav.push).not.toHaveBeenCalled();
  });

  it('opens New on C', async () => {
    renderPage();
    await userEvent.keyboard('c');
    expect(screen.getByRole('menu', { name: 'New work item' })).toBeTruthy();
  });

  it('opens a new Epic for its Initiative from "Add epic"', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Add epic to I-3' }));
    const pane = newPane();
    expect(pane.dataset['kind']).toBe('epic');
    expect(pane.dataset['initiative']).toBe('I-3');
    expect(nav.push).not.toHaveBeenCalled();
  });

  it('moves the cursor with j and opens its row on Enter; Esc closes the pane', async () => {
    renderPage({ open: { mode: 'new', kind: 'bug', initiativeId: null } }, 'new=bug');
    await userEvent.keyboard('j');
    expect(screen.getByRole('row', { name: 'I-3 Audit trail' }).dataset['cursor']).toBe('true');
    await userEvent.keyboard('j');
    expect(
      screen.getByRole('row', { name: 'RQ-22 Reopen a change request' }).dataset['cursor'],
    ).toBe('true');
    await userEvent.keyboard('{Enter}');
    expect(nav.push).toHaveBeenCalledWith('/work-items?item=RQ-22', PUSH);
    await userEvent.keyboard('{Escape}');
    expect(nav.push).toHaveBeenLastCalledWith('/work-items', PUSH);
  });

  it("hands the pane the version a row's status save returned, when newer than the one it opened on", async () => {
    const opened = {
      id: 'b17',
      kind: 'bug',
      displayNumber: 'B-17',
      updatedAt: '2026-09-20T10:00:00.000Z',
    } as unknown as WorkItem;
    const saved = { ...opened, status: 'in_progress', updatedAt: '2026-09-20T10:00:05.000Z' };
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ data: saved }))),
    );
    renderPage({ open: { mode: 'item', item: opened } }, 'item=B-17');
    const pane = screen.getByRole('region', { name: 'Work item pane' });
    expect(pane.dataset['updated']).toBe('2026-09-20T10:00:00.000Z');
    const bug = screen.getByRole('row', { name: 'B-17 Facts lost' });
    await userEvent.click(within(bug).getByRole('button', { name: /To Do/ }));
    await userEvent.click(screen.getByRole('menuitemcheckbox', { name: 'In Progress' }));
    await vi.waitFor(() => {
      expect(pane.dataset['updated']).toBe('2026-09-20T10:00:05.000Z');
    });
    vi.unstubAllGlobals();
  });

  it('opens a clicked row, and puts the open work item in the pane', async () => {
    const item = { id: 'b17', kind: 'bug', displayNumber: 'B-17' } as unknown as WorkItem;
    renderPage({ open: { mode: 'item', item } }, 'item=B-17');
    expect(screen.getByRole('region', { name: 'Work item pane' }).textContent).toBe('item');
    expect(screen.getByRole('row', { name: 'B-17 Facts lost' }).getAttribute('aria-selected')).toBe(
      'true',
    );
    await userEvent.click(screen.getByRole('row', { name: 'RQ-22 Reopen a change request' }));
    expect(nav.push).toHaveBeenCalledWith('/work-items?item=RQ-22', PUSH);
  });

  it('says a work item the customer does not have is not there, with a Close', async () => {
    renderPage({ open: { mode: 'missing', ref: 'B-99' } }, 'item=B-99');
    expect(
      screen.getByRole('heading', { name: 'No work item B-99 for this customer' }),
    ).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Work item pane' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(nav.push).toHaveBeenCalledWith('/work-items', PUSH);
  });
});

describe('WorkItemsPage — switching customers', () => {
  const OTHER = '00000000-0000-4000-8000-000000000003';
  const PRODUCT = '00000000-0000-4000-8000-0000000000a7';
  const INSIDE = '00000000-0000-4000-8000-0000000000b1';
  const OUTSIDE = '00000000-0000-4000-8000-0000000000b2';

  function SwitchTo({
    customerId,
    productId,
  }: {
    readonly customerId: string;
    readonly productId: string | null;
  }) {
    const { select } = useTenantSwitch();
    return (
      <Button
        onClick={() => {
          select(customerId, productId);
        }}
      >
        Switch
      </Button>
    );
  }

  function renderSwitching(
    target: { customerId: string; productId: string | null },
    projectIds: string[] = [],
  ) {
    const draw = (tenant = TENANT) => (
      <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
        <TenantProvider
          state={{
            tenant: TENANT,
            error: null,
            clients: [
              {
                id: CLIENT,
                name: 'Shyfox AI',
                customers: [
                  {
                    id: CUSTOMER,
                    name: 'Rogo',
                    products: [{ id: PRODUCT, name: 'Rogo app', projectIds: [INSIDE] }],
                  },
                  { id: OTHER, name: 'Ledgerly', products: [] },
                ],
              },
            ],
          }}
        >
          <WorkItemsPage
            tenant={tenant}
            me="operator@shyfox.ai"
            filters={{
              statuses: ['todo', 'in_progress'],
              kinds: ['request'],
              functionalAreas: [],
              projectIds,
              createdBy: [],
              q: '',
            }}
            filtersInUrl
            list={LIST}
            allItems={ROWS}
            choices={{ products: [], initiatives: [] }}
            functionalAreas={{ repositories: [], unknownRepositoryIds: [] }}
            open={null}
            folded={[]}
          />
          <SwitchTo {...target} />
        </TenantProvider>
      </BrowserApiProvider>
    );
    const view = render(draw());
    return {
      rerenderTenant: (tenant: typeof TENANT) => {
        view.rerender(draw(tenant));
      },
    };
  }

  afterEach(() => {
    // biome-ignore lint/suspicious/noDocumentCookie: the tenant is a cookie; the spec resets it
    document.cookie = 'rogo.product=; Path=/; Max-Age=0';
  });

  it("closes the pane and puts the other customer's remembered view in place, in one step", async () => {
    localStorage.setItem(`rogo.work-items.${OTHER}`, 'kind=bug');
    nav.search = 'item=RQ-1&kind=request';
    renderSwitching({ customerId: OTHER, productId: null });
    nav.replace.mockClear();
    await userEvent.click(screen.getByRole('button', { name: 'Switch' }));
    expect(nav.refresh).toHaveBeenCalled();
    expect(nav.replace).toHaveBeenLastCalledWith('/work-items?kind=bug', PUSH);
  });

  it('removes stale customer controls and drafts until matching server data arrives', async () => {
    const { rerenderTenant } = renderSwitching({ customerId: OTHER, productId: null });
    await userEvent.click(screen.getByRole('button', { name: 'New' }));
    await userEvent.click(screen.getByRole('menuitem', { name: /^Initiative/ }));
    expect(newPane().dataset['customer']).toBe(CUSTOMER);

    await userEvent.click(screen.getByRole('button', { name: 'Switch' }));
    expect(screen.getByRole('status').textContent).toBe(
      'Loading work items for the selected customer…',
    );
    expect(screen.queryByRole('button', { name: 'New' })).toBeNull();
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Audit trail' })).toBeNull();
    // C, the New shortcut, opens nothing on the stale customer either (web e2e
    // `tenant/customer-switch.spec.ts`).
    await userEvent.keyboard('c');
    expect(screen.queryByRole('menu', { name: 'New work item' })).toBeNull();
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();

    rerenderTenant({ ...TENANT, customerId: OTHER });
    expect(screen.queryByText('Loading work items for the selected customer…')).toBeNull();
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'New' }));
    await userEvent.click(screen.getByRole('menuitem', { name: /^Initiative/ }));
    expect(newPane().dataset['customer']).toBe(OTHER);
  });

  it('retains the same open draft while a product-only refresh is pending', async () => {
    renderSwitching({ customerId: CUSTOMER, productId: PRODUCT });
    await userEvent.click(screen.getByRole('button', { name: 'New' }));
    await userEvent.click(screen.getByRole('menuitem', { name: /^Initiative/ }));
    const draft = newPane();
    await userEvent.click(screen.getByRole('button', { name: 'Switch' }));
    expect(newPane()).toBe(draft);
    expect(screen.queryByText('Loading work items for the selected customer…')).toBeNull();
  });

  it('keeps the view and the open pane on a switch to one of the customer’s products', async () => {
    nav.search = 'item=RQ-1&kind=request';
    renderSwitching({ customerId: CUSTOMER, productId: PRODUCT });
    nav.replace.mockClear();
    nav.refresh.mockClear();
    await userEvent.click(screen.getByRole('button', { name: 'Switch' }));
    expect(nav.refresh).toHaveBeenCalledTimes(1);
    expect(nav.replace).not.toHaveBeenCalled();
    expect(document.cookie).toContain(`rogo.product=${PRODUCT}`);
  });

  it('drops a project filter outside the product picked, and keeps one inside it', async () => {
    nav.search = `kind=request&project=${OUTSIDE}%2C${INSIDE}`;
    renderSwitching({ customerId: CUSTOMER, productId: PRODUCT }, [OUTSIDE, INSIDE]);
    nav.replace.mockClear();
    await userEvent.click(screen.getByRole('button', { name: 'Switch' }));
    expect(nav.refresh).toHaveBeenCalled();
    expect(nav.replace).toHaveBeenLastCalledWith(
      `/work-items?kind=request&project=${INSIDE}`,
      PUSH,
    );
  });
});

describe('WorkItemsPage — a product picked (customer-product-picker 4.4)', () => {
  const ALPHA = '00000000-0000-4000-8000-0000000000c1';
  const BETA = '00000000-0000-4000-8000-0000000000c2';

  it('offers the product’s projects alone in the Project filter', async () => {
    renderPage({
      tenant: { ...TENANT, productId: ALPHA },
      choices: {
        products: [
          {
            id: ALPHA,
            name: 'Alpha',
            projects: [
              { id: '00000000-0000-4000-8000-0000000000d1', name: 'Alpha web', repositories: [] },
            ],
          },
          {
            id: BETA,
            name: 'Beta',
            projects: [
              { id: '00000000-0000-4000-8000-0000000000d2', name: 'Beta web', repositories: [] },
            ],
          },
        ],
        initiatives: [],
      },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Project' }));
    const names = screen.getAllByRole('option').map((el) => el.textContent);
    expect(names.some((name) => name.startsWith('Alpha web'))).toBe(true);
    expect(names.some((name) => name.startsWith('Beta web'))).toBe(false);
  });
});

describe('WorkItemsPage — a customer with nothing yet', () => {
  it('explains the five kinds, each with a New button, and no toolbar', async () => {
    renderPage({
      list: { ...LIST, data: [], total: 0, customerTotal: 0 },
      allItems: [],
    });
    expect(screen.getByRole('heading', { name: 'Nothing is tracked for Rogo yet' })).toBeTruthy();
    for (const kind of ['request', 'bug', 'tech debt', 'epic', 'initiative']) {
      expect(screen.getByRole('button', { name: `New ${kind}` })).toBeTruthy();
    }
    expect(screen.queryByRole('searchbox')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'New epic' }));
    expect(newPane().dataset['kind']).toBe('epic');
    expect(nav.push).not.toHaveBeenCalled();
  });
});
