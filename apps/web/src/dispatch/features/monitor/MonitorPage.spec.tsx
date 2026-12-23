// @vitest-environment jsdom
import type { InFlightView } from '@rogo/api-schemas';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { onSelectHint, openDeliveryChannel } from '@/dispatch/lib/deliveryChannel';
import {
  ApiProviders,
  type StubApi,
  stubApi,
  stubTenant,
} from '../../../../test/test-kit/stub-api';
import {
  CR,
  CUSTOMER,
  cr,
  inFlightView,
  minutesAgo,
  REPO_ADMIN,
  TREES,
  uid,
} from '../in-flight/__fixtures__/inFlightView';
import { MonitorPage } from './MonitorPage';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/windows/delivery-monitor',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock(
  '@/shared/lib/socketClient',
  async () => (await import('../../../../test/test-kit/stub-api')).socketClientMock,
);

const TENANT = stubTenant({ customerId: CUSTOMER });

function show(view: InFlightView = inFlightView(), setup?: (api: StubApi) => void) {
  const api: StubApi = stubApi().on('GET /api/in-flight', view);
  setup?.(api);
  api.install();
  render(
    <ApiProviders tenant={TENANT}>
      <MonitorPage tenant={TENANT} customerName="Acme" initial={view} functionalAreas={TREES} />
    </ApiProviders>,
  );
  return api;
}
function rowKeys(scope: HTMLElement | Document = document): (string | undefined)[] {
  return [...scope.querySelectorAll<HTMLElement>('[data-row-key]')].map(
    (row) => row.dataset['rowKey'],
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('MonitorPage', () => {
  it('opens on the Matrix: the customer, counts, one header of stations, a rail per open CR', () => {
    show();
    expect(screen.getByRole('heading', { name: 'Acme' })).toBeTruthy();
    const table = screen.getByRole('table', { name: 'Matrix' });
    expect(table.querySelectorAll('[data-slot="matrix-stations"] [data-station]')).toHaveLength(9);
    const rows = table.querySelectorAll('[data-slot="matrix-row"]');
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.querySelector('[data-slot="station-rail"]')).not.toBeNull();
    expect(screen.getByText(/in flight · \d+ waiting on you/)).toBeTruthy();
    expect(screen.getByText(/^Updated \d+s ago$/)).toBeTruthy();
  });
  it('groups requests under project names and keeps unassigned requests last', () => {
    const first = cr({ id: uid(7001), number: 7001 });
    const admin = cr({ id: uid(7002), number: 7002, repositoryId: REPO_ADMIN });
    const last = cr({ id: uid(7003), number: 7003 });
    const other = cr({ id: uid(7004), number: 7004, repositoryId: uid(9999) });
    show(inFlightView({ items: [first, admin, last, other] }));
    const groups = [...screen.getByRole('table', { name: 'Matrix' }).querySelectorAll('tbody')];
    expect(groups.map((group) => [group.querySelector('th')?.textContent, rowKeys(group)])).toEqual(
      [
        ['rogo-admin', [admin.id]],
        ['rogo-mvp', [first.id, last.id]],
        ['No project', [other.id]],
      ],
    );
  });

  it.each(['[data-slot="station-rail"]', 'td:last-child'])('selects from %s', async (selector) => {
    show(inFlightView({ items: [cr({ id: uid(7001), number: 7001 })] }));
    const target = screen.getByRole('table').querySelector(selector);
    if (!target) throw new Error(selector);
    await userEvent.click(target);
    expect(screen.getByRole('button', { name: /^CR-7001/ }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(screen.getByRole('complementary', { name: 'Peek' })).toBeTruthy();
  });

  it('puts waiting work first and leaves ready work items and finished work out', () => {
    const ready = {
      type: 'work_item_ready' as const,
      id: uid(850),
      number: 850,
      displayNumber: 'RQ-850',
      title: 'Ready work',
      state: 'yours' as const,
      workItemId: uid(850),
      since: minutesAgo(1),
      href: '/x',
    };
    const done = cr({ id: uid(851), number: 851, state: 'done', station: 'done' });
    const waiting = cr({ id: uid(852), number: 852, state: 'yours', enteredAt: minutesAgo(1) });
    const late = cr({ id: uid(853), number: 853, state: 'moving', enteredAt: minutesAgo(500) });
    show({ ...inFlightView(), items: [late, ready, done, waiting] });
    expect(rowKeys()).toEqual([waiting.id, late.id]);
    expect(screen.getByText('2 in flight · 1 waiting on you')).toBeTruthy();
  });
  it('switches to Board and Timeline, and remembers the view', async () => {
    show();
    await userEvent.click(screen.getByRole('radio', { name: 'Board' }));
    expect(screen.queryByRole('table', { name: 'Matrix' })).toBeNull();
    const board = document.querySelector<HTMLElement>('[data-slot="board"]');
    expect(board?.querySelectorAll('section')).toHaveLength(9);
    expect(localStorage.getItem('delivery.monitor-view')).toBe('board');
    cleanup();
    show();
    expect(document.querySelector('[data-slot="board"]')).not.toBeNull();
    await userEvent.click(screen.getByRole('radio', { name: 'Timeline' }));
    expect(document.querySelector('[data-slot="timeline"]')).not.toBeNull();
  });
  it('colours a Board column waiting when a chip in it waits', async () => {
    const stuck = cr({ id: uid(860), number: 860, state: 'stuck', station: 'build' });
    const moving = cr({ id: uid(861), number: 861, state: 'moving', station: 'plan' });
    show(inFlightView({ items: [stuck, moving] }));
    await userEvent.click(screen.getByRole('radio', { name: 'Board' }));
    const build = screen.getByRole('region', { name: 'Build' });
    expect(build.querySelector('[data-slot="board-bar"]')?.className).toContain('bg-warning');
    expect(within(build).getByRole('button', { name: /CR-860/ })).toBeTruthy();
    const plan = screen.getByRole('region', { name: 'Plan' });
    expect(plan.querySelector('[data-slot="board-bar"]')?.className).not.toContain('bg-warning');
  });
  it('reads finished work only once Show finished is ticked, and shows it muted', async () => {
    const finished = cr({
      id: uid(870),
      number: 870,
      state: 'done',
      station: 'done',
      // The monitor's clock is the real one: the fixture's fixed `minutesAgo` would be out of range.
      enteredAt: new Date(Date.now() - 90 * 60_000).toISOString(),
      history: [{ station: 'build', ms: 60 * 60_000 }],
      done: {
        merged: true,
        prUrl: null,
        mergeSha: null,
        at: new Date(Date.now() - 30 * 60_000).toISOString(),
      },
    });
    const api = show(inFlightView({ items: [cr({ id: CR[41], number: 41 })] }), (stub) => {
      stub.on('GET /api/in-flight', ({ query }) =>
        inFlightView({
          items: query.has('done')
            ? [cr({ id: CR[41], number: 41 }), finished]
            : [cr({ id: CR[41], number: 41 })],
          ...(query.has('done') ? { done: query.get('done') as 'today' } : {}),
        }),
      );
    });
    await userEvent.click(screen.getByRole('radio', { name: 'Timeline' }));
    await userEvent.click(screen.getByRole('radio', { name: '6h' }));
    expect(api.callsTo('GET /api/in-flight').some((call) => call.query.has('done'))).toBe(false);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show finished' }));
    await waitFor(() => {
      expect(api.callsTo('GET /api/in-flight').at(-1)?.query.has('done')).toBe(true);
    });
    const row = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(`[data-row-key="${finished.id}"]`);
      if (found === null) throw new Error('not yet');
      return found;
    });
    expect(row.dataset['finished']).toBe('true');
    expect(row.className).toContain('opacity-60');
  });
  it('says an unreadable CR, so nothing in flight never looks like zero', () => {
    show(
      inFlightView({
        items: [],
        unreadable: [
          {
            id: uid(900),
            number: 900,
            displayNumber: 'CR-900',
            title: 'Unreadable',
            repositoryId: uid(10),
            repositoryName: 'rogo-mvp',
            reason: 'Missing state',
          },
        ],
      }),
    );
    expect(screen.getByText('1 change request cannot be read')).toBeTruthy();
    expect(screen.getByText('0 in flight · 0 waiting on you')).toBeTruthy();
  });
  it('says an outage and keeps the held rows on screen', () => {
    const held = cr({ id: uid(910), number: 910, state: 'held' });
    show(
      inFlightView({
        items: [held],
        outage: {
          checkId: 'worker',
          title: 'No worker',
          detail: null,
          fix: null,
          since: minutesAgo(1),
          holding: true,
          label: 'Held: no worker',
        },
      }),
    );
    expect(screen.getByText('No worker')).toBeTruthy();
    expect(rowKeys()).toEqual([held.id]);
  });
});

describe('MonitorPage — peek and Delivery', () => {
  const peeked = cr({
    id: uid(920),
    number: 920,
    title: 'Peeked work',
    station: 'build',
    state: 'moving',
    areas: { declared: ['deploy'], changed: [], unclaimed: 0 },
  });
  it('peeks a CR clicked in any view and tells Delivery to select it', async () => {
    const delivery = openDeliveryChannel(CUSTOMER);
    if (delivery === null) throw new Error('no channel');
    const heard: string[] = [];
    onSelectHint(delivery, (id) => heard.push(id));
    show(inFlightView({ items: [peeked] }));
    await userEvent.click(screen.getByRole('button', { name: /^CR-920/ }));
    const peek = screen.getByRole('complementary', { name: 'Peek' });
    expect(within(peek).getByText('Peeked work')).toBeTruthy();
    expect(within(peek).getByText('Build')).toBeTruthy();
    expect(within(peek).getByText('Deploy')).toBeTruthy();
    expect(within(peek).getByText('Moving')).toBeTruthy();
    await waitFor(() => {
      expect(heard).toEqual([peeked.id]);
    });
    await userEvent.click(screen.getByRole('radio', { name: 'Board' }));
    await userEvent.click(screen.getByRole('button', { name: /CR-920/ }));
    await waitFor(() => {
      expect(heard).toEqual([peeked.id, peeked.id]);
    });
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('complementary', { name: 'Peek' })).toBeNull();
    delivery.close();
  });
  it('Open in Delivery brings the named Delivery window forward on the CR', async () => {
    const target = { location: { pathname: 'blank', href: '' }, focus: vi.fn() };
    const open = vi.fn(() => target);
    vi.stubGlobal('open', open);
    show(inFlightView({ items: [peeked] }));
    await userEvent.click(screen.getByRole('button', { name: /^CR-920/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Open in Delivery' }));
    expect(open).toHaveBeenCalledWith('', 'rogo-delivery');
    expect(target.location.href).toBe(`/delivery?cr=${peeked.id}`);
    expect(target.focus).toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Close peek' }));
    expect(screen.queryByRole('complementary', { name: 'Peek' })).toBeNull();
  });
});
