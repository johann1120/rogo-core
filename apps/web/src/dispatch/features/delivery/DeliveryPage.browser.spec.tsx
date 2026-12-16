import { DEFAULT_PREFERENCES, type InFlightView } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { Textarea } from '@/shared/components/ui/textarea';
import {
  activityStep,
  changeRequest,
  definition,
  record,
  snapshot,
} from '@/shared/lib/__fixtures__/snapshot';
import {
  bottomEdge,
  documentOverflow,
  elementOverflow,
  fittedPage,
  fittedRegions,
  TestShell,
} from '../../../../test/browser/layout';
import { ApiProviders, stubApi, stubTenant } from '../../../../test/test-kit/stub-api';
import { emptyReport } from '../in-flight/__fixtures__/dispatchReport';
import {
  CUSTOMER,
  cr,
  inFlightAreas,
  inFlightView,
  TREES,
  uid,
} from '../in-flight/__fixtures__/inFlightView';
import { DeliveryPage } from './DeliveryPage';

const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => nav,
  usePathname: () => '/delivery',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock(
  '@/shared/lib/socketClient',
  async () => (await import('../../../../test/test-kit/stub-api')).socketClientMock,
);
vi.mock('@/agent-execution/components/assist/AskButton', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/agent-execution/components/assist/AskButton')>()),
  AskPanel: ({ start }: { start: { subjectId?: string } }) => (
    <div className="flex min-h-0 flex-1 flex-col">
      <span data-testid="ask-context">{start.subjectId}</span>
      <div className="min-h-0 flex-1 overflow-auto" data-testid="ask-thread">
        {Array.from({ length: 80 }, (_, n) => `Ask line ${String(n)}`).map((line) => (
          <p key={line}>{line}</p>
        ))}
      </div>
      <Textarea aria-label="Ask draft" className="shrink-0" />
    </div>
  ),
}));
const READY = {
  type: 'work_item_ready' as const,
  id: uid(850),
  number: 850,
  displayNumber: 'RQ-850',
  title:
    'A long work item title that must stay readable beside its action buttons while the rest stays available on hover and keyboard focus',
  state: 'yours' as const,
  workItemId: uid(850),
  since: '2026-11-11T10:00:00Z',
  href: '/work-items?item=RQ-850',
};
function show() {
  const tenant = stubTenant({ customerId: CUSTOMER }),
    view: InFlightView = {
      ...inFlightView(),
      items: [
        ...Array.from({ length: 80 }, (_, n) =>
          cr({
            id: uid(5000 + n),
            number: 5000 + n,
            title: `Long delivery ${n} — a longer heading that wraps onto two readable lines`,
          }),
        ),
        READY,
      ],
    };
  stubApi()
    .on('GET /api/change-requests/:id/snapshot', ({ params }) =>
      snapshot({
        changeRequest: changeRequest({
          id: params['id'] ?? '',
          status: 'design',
          title: 'The complete CR',
        }),
        workflowDefinition: definition([
          activityStep({ id: 'design', stepIndex: 0, activityType: 'solution_architect' }),
        ]),
        crActivityRecords: [
          record({ activityType: 'solution_architect', status: 'in_progress', completedAt: null }),
        ],
      }),
    )
    .on('GET /api/next-actions', {
      subject: { type: 'work_item', id: READY.id, version: 'v1' },
      offers: [
        {
          subject: { type: 'work_item', id: READY.id, version: 'v1' },
          kind: 'mark_done',
          mode: 'command',
          label: 'Mark done',
          meaning: 'Closes the work item.',
          consequence: { keeps: 'Keeps its history.', drops: null },
          primary: true,
        },
      ],
    })
    .on('GET /api/in-flight', view)
    .on('GET /api/in-flight/areas', inFlightAreas())
    .on('GET /api/dispatch', emptyReport())
    .on('GET /api/dispatch/permissions', [])
    .on('POST /api/dispatch/next-to-run', null)
    .on('GET /api/me/preferences/delivery.filters', {
      key: 'delivery.filters',
      value: DEFAULT_PREFERENCES['delivery.filters'],
      version: 0,
      updatedAt: null,
    })
    .install();
  render(
    <ApiProviders tenant={tenant}>
      <TestShell>
        <DeliveryPage
          tenant={tenant}
          initial={view}
          functionalAreas={TREES}
          initialDispatch={emptyReport()}
        />
      </TestShell>
    </ApiProviders>,
  );
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});
describe('Delivery sidebar, full CR and Ask', () => {
  it.each([1440, 1920])('keeps Product-like panes and a resizable Ask at %ipx', async (width) => {
    await page.viewport(width, 900);
    show();
    expect(screen.queryByRole('heading', { name: 'Delivery' })).toBeNull();
    expect(
      screen.getByRole('radiogroup', { name: 'Delivery view' }).closest('header'),
    ).not.toBeNull();
    expect(
      screen.getByRole('button', { name: /^Dispatcher findings/ }).closest('header'),
    ).not.toBeNull();
    expect(screen.queryByText('Next to run')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /CR-5000 Long delivery 0/ }));
    const main = await screen.findByRole('region', { name: 'Change request' });
    await within(main).findByTestId('cr-header');
    const list = screen.getByTestId('delivery-scroll'),
      ask = screen.getByRole('complementary', { name: 'Ask' });
    const listBox = list.getBoundingClientRect(),
      mainBox = main.getBoundingClientRect(),
      askBox = ask.getBoundingClientRect();
    const rowTitle = screen
      .getByRole('button', { name: /CR-5000 Long delivery 0/ })
      .querySelector<HTMLElement>('[data-slot="delivery-row-title"]');
    if (rowTitle === null) throw new Error('Missing sidebar title');
    expect(getComputedStyle(rowTitle).fontSize).toBe('12px');
    expect(rowTitle.getBoundingClientRect().height).toBe(32);
    expect(listBox.width).toBe(260);
    expect(Math.abs(listBox.right - mainBox.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(mainBox.right - askBox.left)).toBeLessThanOrEqual(1);
    const paneTop = document
      .querySelector<HTMLElement>('[data-slot="delivery-list-pane"]')
      ?.getBoundingClientRect().top;
    expect(mainBox.top).toBe(paneTop);
    expect(askBox.top).toBe(paneTop);
    expect(screen.getByTestId('ask-context').textContent).toBe(uid(5000));
    expect(await elementOverflow(list)).toBeGreaterThan(0);
    list.scrollTop = 200;
    expect(list.scrollTop).toBe(200);
    const thread = screen.getByTestId('ask-thread');
    thread.scrollTop = 160;
    expect(thread.scrollTop).toBe(160);
    expect(
      screen.getByRole('textbox', { name: 'Ask draft' }).getBoundingClientRect().bottom,
    ).toBeLessThanOrEqual(900);
    for (const name of ['Overview', 'Steps', 'Graph', 'Focus'])
      expect(within(main).getByRole('button', { name })).toBeTruthy();
    expect(within(main).getByRole('link', { name: 'Activities' })).toBeTruthy();
    fireEvent.click(within(main).getByRole('button', { name: 'Steps' }));
    expect((await within(main).findByTestId('view-rail')).getAttribute('aria-pressed')).toBe(
      'true',
    );
    const before = ask.getBoundingClientRect().width;
    fireEvent.keyDown(screen.getByRole('separator', { name: 'Resize Ask' }), { key: 'ArrowLeft' });
    await waitFor(() => {
      expect(ask.getBoundingClientRect().width).toBeGreaterThan(before);
    });
    expect(list.getBoundingClientRect().width).toBe(260);
    expect(nav.push).not.toHaveBeenCalled();
    expect(await documentOverflow()).toBeLessThanOrEqual(1);
    expect(Math.abs((await bottomEdge(fittedPage())) - 900)).toBeLessThanOrEqual(1);
  });
  it('keeps ready-to-close rows compact and exposes the whole title on hover and focus', async () => {
    await page.viewport(1920, 900);
    show();
    const title = screen.getByRole<HTMLAnchorElement>('link', {
      name: `${READY.displayNumber} ${READY.title}`,
    });
    const row = title.closest<HTMLElement>('[data-slot="delivery-row"]');
    if (row === null) throw new Error('Missing ready row');
    const action = await within(row).findByRole('button', { name: 'Mark done' });
    const titleBox = title.getBoundingClientRect(),
      actionBox = action.getBoundingClientRect();
    expect(titleBox.width).toBeGreaterThan(200);
    expect(actionBox.top).toBeGreaterThanOrEqual(titleBox.bottom);
    expect(row.getBoundingClientRect().height).toBeLessThan(100);
    expect(title.getAttribute('title')).toBe(`${READY.displayNumber} ${READY.title}`);
    expect(getComputedStyle(title).fontSize).toBe('12px');
    expect(titleBox.height).toBe(32);
    expect(title.scrollHeight).toBeGreaterThan(title.clientHeight);
    title.focus();
    expect(getComputedStyle(title).whiteSpace).toBe('normal');
    expect(title.scrollWidth - title.clientWidth).toBeLessThanOrEqual(1);
    expect(await documentOverflow()).toBeLessThanOrEqual(1);
  });
  it('uses the full remaining screen in Functional areas too', async () => {
    await page.viewport(1440, 900);
    show();
    fireEvent.click(screen.getByRole('radio', { name: 'Functional areas' }));
    await screen.findByRole('region', { name: 'Functional areas' });
    expect(fittedRegions()).toHaveLength(1);
    expect(fittedPage().getBoundingClientRect().left).toBe(0);
    expect(fittedPage().getBoundingClientRect().right).toBe(1440);
    expect(Math.abs((await bottomEdge(fittedPage())) - 900)).toBeLessThanOrEqual(1);
    expect(await documentOverflow()).toBeLessThanOrEqual(1);
  });
  it.each([
    'List',
    'CR',
    'Ask',
  ])('restores all desktop panes after the mobile %s pane', async (tab) => {
    await page.viewport(680, 480);
    show();
    expect(screen.queryByRole('heading', { name: 'Delivery' })).toBeNull();
    expect(
      screen.getByRole('radiogroup', { name: 'Delivery view' }).closest('header'),
    ).not.toBeNull();
    expect(
      screen.getByRole('button', { name: /^Dispatcher findings/ }).closest('header'),
    ).not.toBeNull();
    expect(screen.queryByText('Next to run')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /CR-5000 Long delivery 0/ }));
    const main = await screen.findByRole('region', { name: 'Change request' });
    await within(main).findByTestId('cr-header');
    expect(main.getBoundingClientRect().width).toBe(680);
    expect(screen.getByTestId('delivery-scroll').getBoundingClientRect().width).toBe(0);
    fireEvent.click(
      within(screen.getByRole('navigation', { name: 'Delivery panes' })).getByRole('button', {
        name: 'List',
      }),
    );
    expect(screen.getByTestId('delivery-scroll').getBoundingClientRect().width).toBe(680);
    const tools = screen.getByRole('toolbar', { name: 'List tools' }).getBoundingClientRect();
    expect(tools.width).toBe(680);
    expect(tools.height).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Hide List' })).toBeNull();
    fireEvent.click(
      within(screen.getByRole('navigation', { name: 'Delivery panes' })).getByRole('button', {
        name: tab,
      }),
    );
    await page.viewport(1920, 900);
    await waitFor(() => {
      expect(screen.getByTestId('delivery-scroll').getBoundingClientRect().width).toBe(260);
    });
    expect(main.getBoundingClientRect().width).toBeGreaterThan(0);
    expect(
      screen.getByRole('complementary', { name: 'Ask' }).getBoundingClientRect().width,
    ).toBeGreaterThan(0);
    expect(nav.push).not.toHaveBeenCalled();
    expect(await documentOverflow()).toBeLessThanOrEqual(1);
  });
});

it('collapses Ask to a rail and restores it from the rail without losing the draft', async () => {
  await page.viewport(1440, 900);
  show();
  const draft = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Ask draft' });
  fireEvent.change(draft, { target: { value: 'Keep my draft' } });
  const main = document.querySelector<HTMLElement>('[data-slot="delivery-detail-pane"]');
  if (main === null) throw new Error('Missing main pane');
  const width = main.getBoundingClientRect().width;
  fireEvent.click(screen.getByRole('button', { name: 'Hide Ask' }));
  expect(screen.queryByRole('separator', { name: 'Resize Ask' })).toBeNull();
  const restore = screen.getByRole('button', { name: 'Show Ask' });
  expect(restore.getBoundingClientRect().right).toBe(1440);
  expect(restore.getBoundingClientRect().width).toBeGreaterThan(0);
  expect(main.getBoundingClientRect().right).toBe(restore.getBoundingClientRect().left);
  expect(main.getBoundingClientRect().width).toBeGreaterThan(width);
  expect(draft.isConnected).toBe(true);
  fireEvent.click(restore);
  expect(screen.getByRole('textbox', { name: 'Ask draft' })).toBe(draft);
  expect(draft.value).toBe('Keep my draft');
  expect(Math.abs(main.getBoundingClientRect().width - width)).toBeLessThanOrEqual(1);
  expect(await documentOverflow()).toBeLessThanOrEqual(1);
});

it('collapses the list to a rail and restores it from the rail', async () => {
  await page.viewport(1440, 900);
  show();
  const main = document.querySelector<HTMLElement>('[data-slot="delivery-detail-pane"]');
  if (main === null) throw new Error('Missing main pane');
  const width = main.getBoundingClientRect().width;
  fireEvent.click(screen.getByRole('button', { name: 'Hide List' }));
  const restore = screen.getByRole('button', { name: 'Show List' });
  expect(restore.getBoundingClientRect().width).toBeGreaterThan(0);
  expect(restore.getBoundingClientRect().width).toBeLessThan(60);
  expect(screen.getByTestId('delivery-scroll').getBoundingClientRect().width).toBe(0);
  expect(main.getBoundingClientRect().width).toBeGreaterThan(width);
  fireEvent.click(restore);
  expect(screen.queryByRole('button', { name: 'Show List' })).toBeNull();
  expect(screen.getByTestId('delivery-scroll').getBoundingClientRect().width).toBe(260);
  expect(Math.abs(main.getBoundingClientRect().width - width)).toBeLessThanOrEqual(1);
  expect(await documentOverflow()).toBeLessThanOrEqual(1);
});
