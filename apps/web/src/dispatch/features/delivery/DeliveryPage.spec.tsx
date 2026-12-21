// @vitest-environment jsdom
import type { DispatchReport, InFlightHistoryItem, InFlightView } from '@rogo/api-schemas';
import { DEFAULT_PREFERENCES, type PersonPreference } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDeliveryChannel, postSelect } from '@/dispatch/lib/deliveryChannel';
import { PageMenuProvider, PageMenuSlot } from '@/shared/components/layout/PageMenu';
import {
  ApiProviders,
  body,
  fakeSocket,
  noContent,
  type StubApi,
  stubApi,
  stubTenant,
} from '../../../../test/test-kit/stub-api';
import {
  DRAFT_52,
  dispatchReport,
  emptyReport,
  heldNextItem,
  heldReport,
  permissionRows,
  REFS,
} from '../in-flight/__fixtures__/dispatchReport';
import {
  CR,
  CUSTOMER,
  inFlightAreas,
  inFlightView,
  minutesAgo,
  REPO_MVP,
  TREES,
  uid,
  WI,
} from '../in-flight/__fixtures__/inFlightView';
import { DeliveryPage } from './DeliveryPage';

const nav = vi.hoisted(() => ({
  search: '',
  push: vi.fn(),
  refresh: vi.fn(),
  urls: [] as string[],
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: nav.push, replace: vi.fn(), refresh: nav.refresh }),
  usePathname: () => '/delivery',
  useSearchParams: () => new URLSearchParams(nav.search),
}));
vi.mock(
  '@/shared/lib/socketClient',
  async () => (await import('../../../../test/test-kit/stub-api')).socketClientMock,
);
vi.mock('@/change-requests/features/detail/ChangeRequestDetail', () => ({
  ChangeRequestDetail: ({ id }: { id: string }) => <div data-testid="full-cr">Full CR {id}</div>,
}));
vi.mock('@/agent-execution/components/assist/AskButton', () => ({
  AskPanel: ({ start }: { start: { subjectId?: string } }) => (
    <div data-testid="ask-dock">Ask {start.subjectId}</div>
  ),
}));
const pop = vi.hoisted(() => ({ open: vi.fn(() => ({ focus: vi.fn() })) }));
vi.mock('@/agent-execution/components/agent-session/popout', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/agent-execution/components/agent-session/popout')>()),
  openWindow: pop.open,
}));
const TENANT = stubTenant({ customerId: CUSTOMER });
let listPreference: PersonPreference<'delivery.list'>;
function storedList(value: PersonPreference<'delivery.list'>['value']): void {
  listPreference = { key: 'delivery.list', value, version: 1, updatedAt: null };
}
function fixture(
  view: InFlightView = inFlightView(),
  report: DispatchReport = emptyReport(),
  setup?: (api: StubApi) => void,
) {
  const api: StubApi = stubApi()
    .on('GET /api/in-flight', view)
    .on('GET /api/dispatch', report)
    .on('GET /api/dispatch/permissions', [])
    .on('POST /api/dispatch/next-to-run', null)
    .on('GET /api/in-flight/areas', inFlightAreas())
    .on('GET /api/me/preferences/delivery.filters', {
      key: 'delivery.filters',
      value: DEFAULT_PREFERENCES['delivery.filters'],
      version: 0,
      updatedAt: null,
    })
    .on('PUT /api/me/preferences/delivery.filters', ({ body: sent }) => ({
      key: 'delivery.filters',
      value: (sent as { value: unknown }).value,
      version: 1,
      updatedAt: new Date().toISOString(),
    }))
    .on('GET /api/me/preferences/delivery.list', () => listPreference)
    .on('PUT /api/me/preferences/delivery.list', ({ body: sent }) => {
      listPreference = {
        key: 'delivery.list',
        value: (sent as { value: typeof listPreference.value }).value,
        version: listPreference.version + 1,
        updatedAt: new Date().toISOString(),
      };
      return listPreference;
    })
    .on('POST /api/next-actions/act', { status: 'done', says: 'Done', output: null })
    .on('GET /api/next-actions', { subject: null, offers: [] })
    .on('DELETE /api/change-requests/:id', noContent())
    .on('POST /api/change-requests/:id/restart', noContent());
  setup?.(api);
  api.install();
  const ui = (next: InFlightView = view) => (
    <ApiProviders tenant={TENANT}>
      <PageMenuProvider>
        <header>
          <PageMenuSlot />
        </header>
        <DeliveryPage
          tenant={TENANT}
          initial={next}
          functionalAreas={TREES}
          initialDispatch={report}
          mine={<section aria-label="Your step-ins">CR-41: carry on</section>}
        />
      </PageMenuProvider>
    </ApiProviders>
  );
  const rendered = render(ui());
  return { api, ...rendered, ui };
}
function rowIds(region?: HTMLElement) {
  return [...(region ?? document).querySelectorAll<HTMLElement>('[data-slot="delivery-row"]')].map(
    (row) => row.dataset['rowKey'],
  );
}
function archived(over: Partial<InFlightHistoryItem> = {}): InFlightHistoryItem {
  return {
    type: 'change_request',
    id: uid(880),
    number: 880,
    displayNumber: 'CR-880',
    repositoryId: REPO_MVP,
    title: 'A historical outcome',
    status: 'failed',
    workItemId: null,
    state: null,
    outcome: 'failed',
    terminalAt: minutesAgo(1),
    prUrl: null,
    mergeSha: null,
    mergedAt: null,
    ...over,
  };
}
beforeEach(() => {
  storedList(structuredClone(DEFAULT_PREFERENCES['delivery.list']));
  nav.search = '';
  nav.urls = [];
  nav.push.mockClear();
  pop.open.mockClear();
  vi.spyOn(history, 'replaceState').mockImplementation((_state, _unused, url) => {
    nav.urls.push(String(url));
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});
describe('Delivery — baseline inventory migration', () => {
  it('renders the server-owned stop explanation beside a waiting change request', () => {
    const view = inFlightView();
    const candidate = view.items.find((item) => item.type === 'change_request');
    if (candidate?.type !== 'change_request') throw new Error('missing change request fixture');
    const explanation = {
      source: { kind: 'unknown' as const },
      arrivedAt: minutesAgo(1),
      automation: 'off' as const,
      release: 'pending_checks' as const,
      personReleaseOffered: true,
      explanation:
        'The saved stop does not record who selected it. The Dispatcher is off and will not release it automatically.',
      next: 'Read the offered actions; release checks admission again.',
    };
    const waiting = {
      ...candidate,
      state: 'paused' as const,
      status: 'paused' as const,
      stop: {
        after: 'detailed_design' as const,
        stoppedAt: explanation.arrivedAt,
        releasedAt: null,
        source: explanation.source,
        explanation,
      },
    };
    fixture({ ...view, items: [waiting] });
    const row = document.querySelector<HTMLElement>(`[data-row-key="${waiting.id}"] button[title]`);
    if (row === null) throw new Error('missing row');
    expect(row.title.split('\n')).toContain(explanation.explanation);
    expect(row.textContent).not.toContain(explanation.explanation);
  });

  it('groups the one live read and ready-to-close work under Needs you, Running and Up next, with Done hidden', () => {
    const ready = {
      type: 'work_item_ready' as const,
      id: uid(850),
      number: 850,
      displayNumber: 'RQ-850',
      title: 'Ready work',
      state: 'yours' as const,
      workItemId: uid(850),
      since: minutesAgo(1),
      href: '/work-items?item=RQ-850',
    };
    const { api } = fixture({ ...inFlightView(), items: [...inFlightView().items, ready] });
    expect(screen.queryByRole('heading', { name: 'Delivery' })).toBeNull();
    expect(
      within(screen.getByRole('region', { name: 'Needs you' })).getByText('RQ-850 Ready work'),
    ).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Running' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Up next' })).toBeTruthy();
    const done = screen.getByRole('region', { name: 'Done' });
    expect(within(done).getByRole('button', { name: /^Done/ }).getAttribute('aria-expanded')).toBe(
      'false',
    );
    expect(rowIds(done)).toHaveLength(0);
    expect(screen.queryByText('New request')).toBeNull();
    expect(document.querySelectorAll('[data-slot="station-rail"]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-slot="delivery-row-dot"]').length).toBeGreaterThan(0);
    expect(api.callsTo('GET /api/in-flight/history')).toHaveLength(0);
  });
  it('reads every terminal outcome from paged history only when Done is unfolded and keeps it off room refreshes', async () => {
    const { api } = fixture();
    api.on('GET /api/in-flight/history', ({ query }) => ({
      items: query.has('cursor')
        ? [
            archived({
              id: uid(884),
              number: 884,
              displayNumber: 'CR-884',
              title: 'Next historical page',
            }),
          ]
        : [
            archived(),
            archived({
              id: uid(881),
              outcome: 'cancelled',
              status: 'cancelled',
              title: 'Cancelled history',
            }),
            archived({
              id: uid(882),
              outcome: 'merged',
              state: 'done',
              status: 'completed',
              title: 'Merged history',
            }),
          ],
      nextCursor: query.has('cursor') ? null : uid(880),
    }));
    expect(api.callsTo('GET /api/in-flight/history')).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: /^Done/ }));
    expect(await screen.findByText('Cancelled history')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Done/ }).textContent).toBe('Done3+');
    expect(screen.getByText('Merged history')).toBeTruthy();
    const cancelled = screen.getByRole('button', { name: /Cancelled history/ });
    expect(cancelled.title).toContain('Cancelled · ');
    expect(cancelled.textContent).not.toContain('Cancelled ·');
    expect(screen.getByRole('button', { name: /Merged history/ }).title).toContain('Merged · ');
    expect(
      screen
        .getByRole('button', { name: /Cancelled history/ })
        .querySelector('[data-slot="delivery-row-dot"]')?.className,
    ).toContain('bg-muted-foreground');
    await userEvent.click(screen.getByRole('button', { name: 'Load more history' }));
    expect(await screen.findByText('Next historical page')).toBeTruthy();
    expect(api.callsTo('GET /api/in-flight/history').at(-1)?.query.get('cursor')).toBe(uid(880));
    fakeSocket.push('in-flight.changed', {});
    await waitFor(() => {
      expect(api.callsTo('GET /api/in-flight').length).toBeGreaterThan(0);
    });
    expect(api.callsTo('GET /api/in-flight/history')).toHaveLength(2);
  });
  it('loads work items without CRs through the server-filtered read when toggled', async () => {
    const { api } = fixture();
    api.on(
      'GET /api/product/work-items',
      body({
        data: [
          {
            id: uid(899),
            kind: 'request',
            displayNumber: 'RQ-899',
            title: 'No pipeline yet',
            status: 'todo',
            projects: [],
            updatedAt: minutesAgo(1),
          },
        ],
        nextCursor: null,
      }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Delivery filters' }));
    await userEvent.click(
      screen.getByRole('checkbox', { name: 'Work items without change requests' }),
    );
    expect(await screen.findByRole('link', { name: 'RQ-899 No pipeline yet' })).toBeTruthy();
    expect(api.callsTo('GET /api/product/work-items')[0]?.query.get('withoutChangeRequests')).toBe(
      'true',
    );
  });
  it('searches CR numbers, titles and work-item names, and writes the URL and person preference', async () => {
    const { api } = fixture();
    const search = screen.getByRole('searchbox', { name: 'Search Delivery' });
    fireEvent.change(search, { target: { value: 'E-7' } });
    expect(rowIds()).toEqual([CR[41], CR[42]]);
    fireEvent.change(search, { target: { value: 'CR-41' } });
    expect(rowIds()).toEqual([CR[41]]);
    fireEvent.change(search, { target: { value: 'model ran' } });
    expect(screen.getByText('Show which model ran each step')).toBeTruthy();
    await waitFor(() => {
      expect(api.callsTo('PUT /api/me/preferences/delivery.filters').length).toBeGreaterThan(0);
    });
    expect(nav.urls.at(-1)).toContain('q=model+ran');
  });
  it('restores the server preference when the URL contains no filters and lets an explicit URL win', async () => {
    const h = fixture();
    h.api.on('GET /api/me/preferences/delivery.filters', {
      key: 'delivery.filters',
      value: { ...DEFAULT_PREFERENCES['delivery.filters'], search: 'CR-41' },
      version: 2,
      updatedAt: null,
    });
    // The initial read was already sent; remount to consume this scripted visit.
    cleanup();
    render(h.ui());
    await waitFor(() => {
      expect(rowIds()).toEqual([CR[41]]);
    });
    cleanup();
    nav.search = 'q=CR-42';
    render(h.ui());
    expect(rowIds()).toEqual([CR[42]]);
  });
  it('filters functional areas through the existing code-map picker', async () => {
    fixture();
    await userEvent.click(screen.getByRole('button', { name: 'Delivery filters' }));
    await userEvent.click(screen.getByRole('button', { name: 'Functional area' }));
    await userEvent.click(screen.getByRole('option', { name: /Deploy/ }));
    expect(rowIds()).toEqual([CR[45]]);
    expect(nav.urls.at(-1)).toContain('areas=');
  });
  it('opens the existing Areas view behind its switch', async () => {
    const h = fixture();
    await userEvent.click(screen.getByRole('radio', { name: 'Functional areas' }));
    expect(await screen.findByRole('region', { name: 'Functional areas' })).toBeTruthy();
    expect(h.api.callsTo('GET /api/in-flight/areas')).toHaveLength(1);
  });
  it('moves the cursor, opens the full CR beside the list and returns to the list with Escape', async () => {
    fixture();
    const ids = rowIds().filter((id): id is string => id !== undefined);
    await userEvent.keyboard('j{Enter}');
    expect(screen.getByTestId('full-cr').textContent).toBe(`Full CR ${ids[0] ?? ''}`);
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByTestId('full-cr').textContent).toBe(`Full CR ${ids[1] ?? ''}`);
    await userEvent.keyboard('k');
    expect(screen.getByTestId('full-cr').textContent).toBe(`Full CR ${ids[0] ?? ''}`);
    await userEvent.keyboard('{Escape}');
    expect(screen.getByTestId('full-cr')).toBeTruthy();
    expect(nav.push).not.toHaveBeenCalled();
  });
  it('keeps the CR list and shows the full CR in the main area without navigating away', async () => {
    fixture();
    const before = rowIds();
    await userEvent.click(screen.getByRole('button', { name: /^CR-41/ }));
    expect(screen.getByTestId('full-cr').textContent).toBe(`Full CR ${CR[41]}`);
    expect(rowIds()).toEqual(before);
    expect(screen.getByRole('button', { name: /^CR-41/ }).getAttribute('title')).toContain(
      'Emit an event at every step boundary',
    );
    expect(nav.push).not.toHaveBeenCalled();
    expect(pop.open).not.toHaveBeenCalled();
    expect(screen.getByTestId('full-cr')).toBeTruthy();
  });
  it('keeps row order across live reads and refreshes changed titles from the customer room', async () => {
    const h = fixture();
    const before = rowIds();
    h.api.on(
      'GET /api/in-flight',
      inFlightView({
        items: inFlightView().items.map((item) =>
          item.type === 'change_request' && item.id === CR[41]
            ? { ...item, title: 'Title changed live', enteredAt: minutesAgo(1) }
            : item,
        ),
      }),
    );
    fakeSocket.push('in-flight.changed', {});
    expect(await screen.findByText('Title changed live')).toBeTruthy();
    expect(rowIds()).toEqual(before);
  });
  it('folds a section from its quiet heading, keeping its count', async () => {
    fixture();
    const running = screen.getByRole('region', { name: 'Running' });
    const heading = within(running).getByRole('button', { name: /^Running/ });
    expect(heading.getAttribute('aria-expanded')).toBe('true');
    expect(heading.className).toContain('uppercase');
    expect(rowIds(running).length).toBeGreaterThan(0);
    await userEvent.click(heading);
    expect(heading.getAttribute('aria-expanded')).toBe('false');
    expect(rowIds(running)).toHaveLength(0);
    expect(heading.textContent).toMatch(/Running\d+/);
  });
  it('shows the Dispatcher’s mark after a row’s title, outside the row’s button', () => {
    fixture(inFlightView(), dispatchReport());
    const mark = document.querySelector<HTMLElement>(
      '[data-slot="delivery-row"] [data-slot="finding-mark"]',
    );
    expect(mark).not.toBeNull();
    expect(mark?.closest('[data-slot="delivery-row"] button[title]')).toBeNull();
  });
  it('opens the CR monitor in its own window from the list toolbar', async () => {
    fixture();
    await userEvent.click(
      within(screen.getByRole('toolbar', { name: 'List tools' })).getByRole('button', {
        name: 'Monitor ⧉',
      }),
    );
    expect(pop.open).toHaveBeenCalledWith('/windows/delivery-monitor', 'rogo-monitor', 'monitor');
  });
  it('selects a change request the monitor names, loaded or under a folded Done', async () => {
    fixture();
    const channel = openDeliveryChannel(CUSTOMER);
    if (channel === null) throw new Error('no channel');
    postSelect(channel, CR[42]);
    await waitFor(() => {
      expect(screen.getByTestId('full-cr').textContent).toBe(`Full CR ${CR[42]}`);
    });
    expect(screen.getByRole('button', { name: /^Done/ }).getAttribute('aria-expanded')).toBe(
      'false',
    );
    postSelect(channel, uid(880));
    await waitFor(() => {
      expect(screen.getByTestId('full-cr').textContent).toBe(`Full CR ${uid(880)}`);
    });
    openDeliveryChannel('another-customer')?.postMessage({
      type: 'select',
      changeRequestId: CR[41],
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByTestId('full-cr').textContent).toBe(`Full CR ${uid(880)}`);
    channel.close();
  });
  it('opens the change request a ?cr= link names, and keeps the key through a filter change', () => {
    nav.search = `cr=${CR[43]}`;
    fixture();
    expect(screen.getByTestId('full-cr').textContent).toBe(`Full CR ${CR[43]}`);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search Delivery' }), {
      target: { value: 'CR-4' },
    });
    expect(nav.urls.at(-1)).toContain(`cr=${CR[43]}`);
    expect(nav.urls.at(-1)).toContain('q=CR-4');
  });
  it('keeps the person’s step-ins visible', () => {
    fixture();
    expect(screen.getByRole('region', { name: 'Your step-ins' }).textContent).toBe(
      'CR-41: carry on',
    );
  });
  it('shows outage and unreadable warnings and requires confirmation before deleting an unreadable CR', async () => {
    const view = inFlightView({
      outage: {
        checkId: 'worker',
        title: 'No worker',
        detail: null,
        fix: null,
        since: minutesAgo(1),
        holding: true,
        label: 'Held: no worker',
      },
      unreadable: [
        {
          id: uid(900),
          number: 900,
          displayNumber: 'CR-900',
          title: 'Unreadable work',
          repositoryId: REPO_MVP,
          repositoryName: 'rogo-mvp',
          reason: 'Missing state',
        },
      ],
    });
    const { api } = fixture(view);
    expect(screen.getByText('No worker')).toBeTruthy();
    expect(screen.getByText('1 change request cannot be read')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(api.callsTo('DELETE /api/change-requests/:id')).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Delete for good' }));
    expect(api.callsTo('DELETE /api/change-requests/:id')).toHaveLength(1);
  });
  it('keeps findings, their dismissal and overlap ordering in the top-menu popover', async () => {
    const { api } = fixture(inFlightView(), dispatchReport());
    await userEvent.click(screen.getByRole('button', { name: /^Dispatcher findings/ }));
    const strip = screen.getByRole('region', { name: 'Dispatcher' });
    expect(within(strip).getByText('Orchestration › Workflow in rogo-mvp')).toBeTruthy();
    expect(within(strip).getByRole('link', { name: 'Order them' }).getAttribute('href')).toContain(
      'act=order',
    );
    const dismiss = within(within(strip).getByRole('region', { name: 'Out of date' })).getAllByRole(
      'button',
      { name: 'Not now' },
    )[0];
    if (dismiss === undefined) throw new Error('Missing dismiss');
    await userEvent.click(dismiss);
    expect(api.callsTo('POST /api/next-actions/act')).toHaveLength(1);
  });
  it('keeps Allow together, held ordering and running permissions on the shared findings surface', async () => {
    const { api } = fixture(inFlightView(), heldReport());
    api.on('GET /api/dispatch/permissions', permissionRows());
    await userEvent.click(screen.getByRole('button', { name: /^Dispatcher findings/ }));
    const next = within(screen.getByRole('region', { name: 'Dispatcher' })).getByRole('region', {
      name: 'Next',
    });
    expect(next.querySelector('[data-slot="waits-for"]')?.textContent).toContain('CR-48');
    await userEvent.click(within(next).getByRole('button', { name: 'Allow together' }));
    expect((api.callsTo('POST /api/next-actions/act')[0]?.body as { kind: string }).kind).toBe(
      'allow_together',
    );
    expect(await screen.findByRole('region', { name: 'Running together' })).toBeTruthy();
  });
  it('keeps the Dispatcher on/off switch inside the findings popover and adopts the returned setting', async () => {
    const { api } = fixture();
    api.on('PUT /api/dispatch/settings', ({ body: sent }) =>
      dispatchReport({ acts: (sent as { acts: boolean }).acts }),
    );
    await userEvent.click(screen.getByRole('button', { name: /^Dispatcher findings/ }));
    await userEvent.click(screen.getByRole('radio', { name: 'On' }));
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: 'On' }).getAttribute('aria-checked')).toBe('true');
    });
    await userEvent.click(screen.getByRole('radio', { name: 'Off' }));
    expect(api.callsTo('PUT /api/dispatch/settings')).toHaveLength(2);
  });
  it('keeps release-unmerged on the held finding', async () => {
    const report = heldReport({
      next: [
        heldNextItem({
          waitsFor: [
            {
              changeRequestId: CR[48],
              ref: { ...REFS[48], state: 'done' },
              functionalAreas: [],
              permission: {
                earlierChangeRequestId: CR[48],
                laterChangeRequestId: DRAFT_52,
                declared: [],
              },
            },
          ],
        }),
      ],
    });
    const { api } = fixture(inFlightView(), report);
    api.on('POST /api/dispatch/released', noContent());
    await userEvent.click(screen.getByRole('button', { name: /^Dispatcher findings/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Release CR-48 (won’t merge)' }));
    expect(api.callsTo('POST /api/dispatch/released')).toHaveLength(1);
  });
  it('hides empty sidebar sections and keeps removed chrome out of the workspace', () => {
    fixture(inFlightView({ items: [] }));
    for (const name of ['Needs you', 'Running', 'Up next'])
      expect(screen.queryByRole('region', { name })).toBeNull();
    expect(screen.queryByText('No work here.')).toBeNull();
    expect(screen.queryByText('Next to run')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Delivery' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Back to Delivery' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open in window' })).toBeNull();
    const button = screen.getByRole('button', { name: /^Dispatcher findings/ });
    expect(button.closest('header')).not.toBeNull();
    expect(screen.queryByTestId('dispatcher-count')).toBeNull();
  });
  it('shows a red count for current findings in the shared top-menu slot', () => {
    const report = dispatchReport();
    fixture(inFlightView(), report);
    expect(screen.getByTestId('dispatcher-count').className).toContain('bg-destructive');
    expect(Number(screen.getByTestId('dispatcher-count').textContent)).toBeGreaterThan(0);
    expect(screen.queryByRole('region', { name: 'Dispatcher' })).toBeNull();
  });
  it('says on the button when the Dispatcher is off, and not when it is on', () => {
    fixture(inFlightView(), dispatchReport({ acts: false }));
    expect(screen.getByTestId('dispatcher-off').textContent).toBe('Dispatcher off');
    expect(
      screen.getByRole('button', { name: /^Dispatcher findings, \d+, switched off$/ }),
    ).toBeTruthy();
  });
  it('shows no off label while the Dispatcher acts', () => {
    fixture(inFlightView(), dispatchReport({ acts: true }));
    expect(screen.queryByTestId('dispatcher-off')).toBeNull();
    expect(screen.getByRole('button', { name: /^Dispatcher findings, \d+$/ })).toBeTruthy();
  });
  it('shows finished work in Functional areas once Done is ticked, and not before', async () => {
    const h = fixture();
    await userEvent.click(screen.getByRole('radio', { name: 'Functional areas' }));
    await screen.findByRole('region', { name: 'Functional areas' });
    expect(h.api.callsTo('GET /api/in-flight/areas')[0]?.query.has('done')).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Delivery filters' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Done' }));
    await waitFor(() => {
      expect(h.api.callsTo('GET /api/in-flight/areas').at(-1)?.query.get('done')).toBe('today');
    });
    expect(nav.urls.at(-1)).toContain('state=');
    expect(nav.urls.at(-1)).toContain('done');
  });
  it('reads finished work for a Functional areas URL that names Done', async () => {
    nav.search = 'view=areas&state=yours,stuck,moving,queued,paused,done&done=7d';
    const h = fixture();
    await screen.findByRole('region', { name: 'Functional areas' });
    await waitFor(() => {
      expect(h.api.callsTo('GET /api/in-flight/areas')[0]?.query.get('done')).toBe('7d');
    });
    await userEvent.click(screen.getByRole('button', { name: 'Delivery filters' }));
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Done' }).checked).toBe(true);
  });
  it('in Pipeline, a URL that names Done leaves Done folded: the section is the one switch', async () => {
    nav.search = 'state=yours,stuck,moving,queued,paused,done';
    const { api } = fixture(inFlightView(), emptyReport(), (stub) => {
      stub.on('GET /api/in-flight/history', { items: [archived()], nextCursor: null });
    });
    expect(screen.getByRole('button', { name: /^Done/ }).getAttribute('aria-expanded')).toBe(
      'false',
    );
    expect(api.callsTo('GET /api/in-flight/history')).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: /^Done/ }));
    expect(await screen.findByText('A historical outcome')).toBeTruthy();
    expect(api.callsTo('GET /api/in-flight/history')).toHaveLength(1);
  });
  it('offers Done in the State filter in Functional areas only', async () => {
    fixture();
    await userEvent.click(screen.getByRole('button', { name: 'Delivery filters' }));
    expect(screen.queryByRole('checkbox', { name: 'Done' })).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Queued' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Delivery filters' }));
    await userEvent.click(screen.getByRole('radio', { name: 'Functional areas' }));
    await screen.findByRole('region', { name: 'Functional areas' });
    await userEvent.click(screen.getByRole('button', { name: 'Delivery filters' }));
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Done' }).checked).toBe(false);
  });
  it('groups by Area and by Work item from the toolbar, and remembers it', async () => {
    const { api } = fixture();
    const group = screen.getByRole('radiogroup', { name: 'Group by' });
    expect(within(group).getByRole('radio', { name: 'Status' }).getAttribute('aria-checked')).toBe(
      'true',
    );
    await userEvent.click(within(group).getByRole('radio', { name: 'Work item' }));
    expect(
      await screen.findByRole('region', { name: 'E-7 Evidence events from the pipeline' }),
    ).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Running' })).toBeNull();
    await userEvent.click(within(group).getByRole('radio', { name: 'Area' }));
    expect(await screen.findByRole('region', { name: 'No area' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Done' })).toBeTruthy();
    await waitFor(() => {
      expect(listPreference.value.groupBy).toBe('area');
    });
    expect(api.callsTo('PUT /api/me/preferences/delivery.list').length).toBeGreaterThan(0);
  });
  it('restores the remembered grouping and folds on a new visit', async () => {
    storedList({
      groupBy: 'work_item',
      folded: { status: ['done'], area: ['done'], work_item: ['done', WI.E7], project: ['done'] },
    });
    fixture();
    const e7 = await screen.findByRole('region', { name: 'E-7 Evidence events from the pipeline' });
    await waitFor(() => {
      expect(within(e7).getByRole('button', { name: /^E-7/ }).getAttribute('aria-expanded')).toBe(
        'false',
      );
    });
    expect(rowIds(e7)).toHaveLength(0);
    expect(screen.queryByRole('region', { name: 'Running' })).toBeNull();
  });
  it('remembers a fold per grouping through the person preference', async () => {
    fixture();
    await userEvent.click(screen.getByRole('button', { name: /^Running/ }));
    await waitFor(() => {
      expect(listPreference.value.folded.status).toEqual(['done', 'running']);
    });
    expect(listPreference.value.folded.area).toEqual(['done']);
    cleanup();
    fixture();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^Running/ }).getAttribute('aria-expanded')).toBe(
        'false',
      );
    });
  });
  it('steps j/k through the sections on screen, skipping a folded one', async () => {
    fixture();
    const running = rowIds(screen.getByRole('region', { name: 'Running' }));
    await userEvent.click(screen.getByRole('button', { name: /^Needs you/ }));
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard('j{Enter}');
    expect(screen.getByTestId('full-cr').textContent).toBe(`Full CR ${running[0] ?? ''}`);
  });
  it('shows a row as dot, number and title only, with details on hover', () => {
    fixture();
    const row = screen.getByRole('button', { name: /^CR-41/ });
    expect(row.querySelector('[data-slot="delivery-row-dot"]')).not.toBeNull();
    expect(row.querySelector('[data-slot="delivery-row-title"]')?.textContent).toBe(
      'CR-41 Emit an event at every step boundary',
    );
    expect(row.title).toContain('Emit an event at every step boundary');
    expect(row.title).toContain('E-7 Evidence events from the pipeline');
    expect(row.title).toContain('Code review');
    expect(row.textContent).not.toContain('E-7 Evidence events from the pipeline');
    expect(row.textContent).not.toContain('Code review');
    expect(row.querySelector('[data-slot="station-rail"]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open CR-41 in window' })).toBeNull();
  });
});

it('opens reviewed work creation from Delivery', () => {
  fixture();
  expect(screen.getByRole('link', { name: 'Create work' }).getAttribute('href')).toBe(
    '/change-requests/new',
  );
});
