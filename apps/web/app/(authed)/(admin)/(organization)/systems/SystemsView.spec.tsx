// @vitest-environment jsdom

// The Systems page (stage 4, 11): each system's name, Auth0 client id,
// customer, whether it is active and how many work items it filed; Rogo's own,
// the Dispatcher, as a built-in row with nothing to change; add (with the
// form's own checks and the api's refusals said under the field), edit (only
// what changed is sent), deactivate after asking, activate at once; what to
// set up in Auth0; and what to do when no system is registered yet.

import type { System, TenantClient } from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { SystemsView, type SystemsViewProps } from './SystemsView';

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/systems',
  useSearchParams: () => new URLSearchParams(),
}));

const LEDGERLY = '00000000-0000-4000-8000-0000000000d1';
const ROGO = '00000000-0000-4000-8000-0000000000d2';
const CLIENTS: TenantClient[] = [
  {
    id: '00000000-0000-4000-8000-0000000000e1',
    name: 'Ledgerly Inc',
    customers: [{ id: LEDGERLY, name: 'Ledgerly', products: [] }],
  },
  {
    id: '00000000-0000-4000-8000-0000000000e2',
    name: 'Shyfox AI',
    customers: [{ id: ROGO, name: 'Rogo', products: [] }],
  },
];

function system(over: Partial<System> & Pick<System, 'id' | 'name'>): System {
  return {
    auth0ClientId: `client-${over.id.slice(-2)}`,
    customerId: LEDGERLY,
    builtIn: false,
    active: true,
    createdBy: 'auth0|operator',
    createdAt: '2026-09-12T10:00:00.000Z',
    ...over,
  };
}

const DISPATCHER = system({
  id: '00000000-0000-4000-8000-0000000000c0',
  name: 'Dispatcher',
  auth0ClientId: null,
  customerId: null,
  builtIn: true,
  createdBy: null,
});
const POSTMORTEMS = system({
  id: '00000000-0000-4000-8000-0000000000c1',
  name: 'Postmortems',
  auth0ClientId: 'Qm7vX2pL9sKd4TzR8wYc1NbF6hJe3UaG',
});
const STATUS_PAGE = system({
  id: '00000000-0000-4000-8000-0000000000c3',
  name: 'Status page',
  auth0ClientId: 'Zp2kQ7wE5rT9yU3iO8aS1dF4gH6jL0xC',
  active: false,
});
const ROGO_ALERTS = system({
  id: '00000000-0000-4000-8000-0000000000c4',
  name: 'Rogo alerts',
  auth0ClientId: 'Rg4lErTs',
  customerId: ROGO,
});

// As the api lists them: Rogo's own first, then by name.
const SYSTEMS = [DISPATCHER, POSTMORTEMS, ROGO_ALERTS, STATUS_PAGE];

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  refresh.mockClear();
});

function answer(data: unknown, status = 200): Response {
  return Response.json({ data }, { status });
}

function sent(index = 0): { url: string; method: string; body: unknown } {
  const [url, init] = fetchMock.mock.calls.at(index) as [string, RequestInit];
  return { url, method: init.method ?? 'GET', body: JSON.parse(init.body as string) };
}

function renderPage(over: Partial<SystemsViewProps> = {}) {
  render(
    <BrowserApiProvider apiUrl="https://api.test" accessToken="t">
      <SystemsView
        systems={SYSTEMS}
        clients={CLIENTS}
        filed={{ [POSTMORTEMS.id]: 3, [STATUS_PAGE.id]: 0, [ROGO_ALERTS.id]: 2 }}
        customerId={LEDGERLY}
        {...over}
      />
    </BrowserApiProvider>,
  );
}

function rowOf(name: string): HTMLElement {
  const cell = screen.getAllByRole('row').find((row) => row.textContent.startsWith(name));
  if (cell === undefined) throw new Error(`no row for ${name}`);
  return cell;
}

function cells(name: string): string[] {
  return within(rowOf(name))
    .getAllByRole('cell')
    .map((cell) => cell.textContent);
}

async function openMenu(name: string, item: string): Promise<void> {
  await userEvent.click(screen.getByRole('button', { name: `Actions for ${name}` }));
  await userEvent.click(screen.getByRole('menuitem', { name: item }));
}

describe('SystemsPage — the list', () => {
  it('lists each system, then the Dispatcher as a built-in row with nothing to change', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Systems' })).toBeTruthy();
    const names = screen
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('cell')[0]?.textContent);
    expect(names).toEqual([
      'Postmortems',
      'Rogo alerts',
      'Status page',
      'DispatcherRogo’s own; files nothing',
    ]);
    expect(cells('Dispatcher').slice(1, 5)).toEqual(['none', 'every customer', 'Built in', '—']);
    expect(screen.queryByRole('button', { name: 'Actions for Dispatcher' })).toBeNull();
  });

  it('shows the client id, the customer, whether it is active and what it filed', () => {
    renderPage();
    expect(cells('Postmortems').slice(1, 5)).toEqual([
      'Qm7vX2pL9sKd4TzR8wYc1NbF6hJe3UaG',
      'Ledgerly',
      'Active',
      '3',
    ]);
    expect(cells('Status page').slice(2, 5)).toEqual(['Ledgerly', 'Inactive', '0']);
    expect(rowOf('Status page').className).toContain('text-muted-foreground');
  });

  it('links a count of the customer in the header to its work items, every status', () => {
    renderPage();
    const link = screen.getByRole('link', { name: '3 work items filed by Postmortems' });
    expect(link.getAttribute('href')).toBe(
      `/work-items?by=${POSTMORTEMS.id}&status=todo%2Cin_progress%2Cdone%2Ccanceled`,
    );
    // Another customer's count is a number: its list is behind the header's switcher.
    expect(within(rowOf('Rogo alerts')).queryByRole('link')).toBeNull();
    expect(within(rowOf('Rogo alerts')).getByText('2').getAttribute('title')).toBe(
      'Pick Rogo in the header to list them.',
    );
  });

  it('says what to set up in Auth0', () => {
    renderPage();
    const setup = screen.getByRole('region', { name: 'What to set up in Auth0' });
    expect(within(setup).getAllByRole('listitem')).toHaveLength(4);
    expect(within(setup).getByText('AUTH0_AUDIENCE')).toBeTruthy();
    expect(within(setup).getByText('<client id>@clients')).toBeTruthy();
  });

  it('says what to do when no system is registered yet', () => {
    renderPage({ systems: [DISPATCHER], filed: {} });
    expect(
      screen.getByText(
        'No system files work items yet. Set one up in Auth0 as below, then add it here with its client id.',
      ),
    ).toBeTruthy();
  });
});

describe('SystemsPage — add', () => {
  it('says under each field what is missing, and sends nothing', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Add system' }));
    const dialog = screen.getByRole('dialog', { name: 'Add system' });
    expect(document.activeElement).toBe(within(dialog).getByLabelText('Name'));
    expect(within(dialog).getByLabelText<HTMLSelectElement>('Customer').value).toBe(LEDGERLY);

    await userEvent.click(within(dialog).getByRole('button', { name: 'Add system' }));
    expect(within(dialog).getByText('Name the system.')).toBeTruthy();
    expect(within(dialog).getByText('Paste the application’s Client ID from Auth0.')).toBeTruthy();
    expect(within(dialog).getByLabelText('Name').getAttribute('aria-invalid')).toBe('true');

    await userEvent.type(within(dialog).getByLabelText('Name'), 'Pager alerts');
    await userEvent.type(
      within(dialog).getByLabelText('Auth0 client id'),
      POSTMORTEMS.auth0ClientId ?? '',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add system' }));
    expect(within(dialog).getByText('Another system has this client id.')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('adds one for the customer picked, says so and reads the page again', async () => {
    fetchMock.mockResolvedValueOnce(
      answer(
        system({
          id: '00000000-0000-4000-8000-0000000000c2',
          name: 'Pager alerts',
          customerId: ROGO,
        }),
        201,
      ),
    );
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Add system' }));
    const dialog = screen.getByRole('dialog', { name: 'Add system' });
    await userEvent.type(within(dialog).getByLabelText('Name'), ' Pager alerts ');
    await userEvent.type(within(dialog).getByLabelText('Auth0 client id'), 'Hn4cW8rT1yPz6LqB');
    await userEvent.selectOptions(within(dialog).getByLabelText('Customer'), ROGO);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add system' }));

    expect(sent()).toEqual({
      url: 'https://api.test/api/systems',
      method: 'POST',
      body: { name: 'Pager alerts', auth0ClientId: 'Hn4cW8rT1yPz6LqB', customerId: ROGO },
    });
    expect(screen.getByRole('status').textContent).toContain(
      'Pager alerts added. Its tokens are accepted from now on.',
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(refresh).toHaveBeenCalled();
  });

  it('deactivates at once one added switched off', async () => {
    const added = system({ id: '00000000-0000-4000-8000-0000000000c2', name: 'Pager alerts' });
    fetchMock
      .mockResolvedValueOnce(answer(added, 201))
      .mockResolvedValueOnce(answer({ ...added, active: false }));
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Add system' }));
    const dialog = screen.getByRole('dialog', { name: 'Add system' });
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Pager alerts');
    await userEvent.type(within(dialog).getByLabelText('Auth0 client id'), 'Hn4cW8rT1yPz6LqB');
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Active' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add system' }));

    expect(sent(1)).toEqual({
      url: `https://api.test/api/systems/${added.id}`,
      method: 'PATCH',
      body: { active: false },
    });
    expect(screen.getByRole('status').textContent).toContain(
      'Pager alerts added, inactive: its tokens are refused until you activate it.',
    );
  });

  it('says one added switched off is still active when its deactivation fails', async () => {
    const added = system({ id: '00000000-0000-4000-8000-0000000000c2', name: 'Pager alerts' });
    fetchMock
      .mockResolvedValueOnce(answer(added, 201))
      .mockRejectedValueOnce(new Error('Failed to fetch'));
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Add system' }));
    const dialog = screen.getByRole('dialog', { name: 'Add system' });
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Pager alerts');
    await userEvent.type(within(dialog).getByLabelText('Auth0 client id'), 'Hn4cW8rT1yPz6LqB');
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Active' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add system' }));
    expect(screen.getByRole('alert').textContent).toContain(
      'Pager alerts added, but it is still active: Failed to fetch. Deactivate it from its actions.',
    );
    expect(refresh).toHaveBeenCalled();
  });

  it('says the api’s refusal under its field and keeps the dialog open', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: { code: 'CLIENT_ID_TAKEN', message: 'taken' } }, { status: 409 }),
    );
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Add system' }));
    const dialog = screen.getByRole('dialog', { name: 'Add system' });
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Pager alerts');
    await userEvent.type(within(dialog).getByLabelText('Auth0 client id'), 'Hn4cW8rT1yPz6LqB');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add system' }));
    expect(within(dialog).getByText('Another system has this client id.')).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('says what happened when the api cannot be reached', async () => {
    fetchMock.mockRejectedValueOnce(new Error('Failed to fetch'));
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Add system' }));
    const dialog = screen.getByRole('dialog', { name: 'Add system' });
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Pager alerts');
    await userEvent.type(within(dialog).getByLabelText('Auth0 client id'), 'Hn4cW8rT1yPz6LqB');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add system' }));
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'It was not saved: Failed to fetch. Try again.',
    );
  });
});

describe('SystemsPage — edit, deactivate, activate', () => {
  it('edits one, sending only what changed', async () => {
    fetchMock.mockResolvedValueOnce(answer({ ...POSTMORTEMS, name: 'Incident reviews' }));
    renderPage();
    await openMenu('Postmortems', 'Edit');
    const dialog = screen.getByRole('dialog', { name: 'Edit system' });
    const name = within(dialog).getByLabelText<HTMLInputElement>('Name');
    expect(name.value).toBe('Postmortems');
    expect(within(dialog).getByLabelText<HTMLInputElement>('Auth0 client id').value).toBe(
      POSTMORTEMS.auth0ClientId,
    );
    await userEvent.clear(name);
    await userEvent.type(name, 'Incident reviews');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(sent()).toEqual({
      url: `https://api.test/api/systems/${POSTMORTEMS.id}`,
      method: 'PATCH',
      body: { name: 'Incident reviews' },
    });
    expect(screen.getByRole('status').textContent).toContain('Saved.');
    expect(refresh).toHaveBeenCalled();
  });

  it('closes an edit that changed nothing without a call', async () => {
    renderPage();
    await openMenu('Postmortems', 'Edit');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('deactivates one only after asking, and says what it keeps', async () => {
    fetchMock.mockResolvedValueOnce(answer({ ...POSTMORTEMS, active: false }));
    renderPage();
    await openMenu('Postmortems', 'Deactivate…');
    const confirm = screen.getByRole('alertdialog', { name: 'Deactivate Postmortems?' });
    expect(confirm.textContent).toContain(
      'Its tokens are refused from now on. The work items it filed stay, marked with its name.',
    );
    expect(document.activeElement).toBe(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(fetchMock).not.toHaveBeenCalled();

    await userEvent.click(within(confirm).getByRole('button', { name: 'Deactivate' }));
    expect(sent()).toEqual({
      url: `https://api.test/api/systems/${POSTMORTEMS.id}`,
      method: 'PATCH',
      body: { active: false },
    });
    expect(screen.getByRole('status').textContent).toContain(
      'Postmortems deactivated. Its tokens are refused; what it filed stays.',
    );
    expect(refresh).toHaveBeenCalled();
  });

  it('cancelling the question changes nothing', async () => {
    renderPage();
    await openMenu('Postmortems', 'Deactivate…');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('activates an inactive one at once', async () => {
    fetchMock.mockResolvedValueOnce(answer({ ...STATUS_PAGE, active: true }));
    renderPage();
    await openMenu('Status page', 'Activate');
    expect(sent()).toEqual({
      url: `https://api.test/api/systems/${STATUS_PAGE.id}`,
      method: 'PATCH',
      body: { active: true },
    });
    expect(screen.getByRole('status').textContent).toContain('Status page is active again.');
  });

  it('says a failed deactivation, and how to go on', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: { code: 'NOT_FOUND', message: 'No such system' } }, { status: 404 }),
    );
    renderPage();
    await openMenu('Postmortems', 'Deactivate…');
    await userEvent.click(screen.getByRole('button', { name: 'Deactivate' }));
    expect(screen.getByRole('alert').textContent).toContain(
      'Postmortems was not deactivated: No such system. Try again.',
    );
    expect(refresh).not.toHaveBeenCalled();
  });

  // An operations System's proposals customer (_plans/cr-retro/bots-work-items-messaging-routines.md,
  // 1.10).
  const OPS_BOTS = system({
    id: '00000000-0000-4000-8000-0000000000c5',
    name: 'Rogo ops bots',
    auth0ClientId: 'rogo-ops',
    customerId: null,
    proposesForCustomerId: ROGO,
  });

  it('says where an operations System’s proposals go', () => {
    renderPage({ systems: [...SYSTEMS, OPS_BOTS] });
    expect(rowOf('Rogo ops bots').textContent).toContain('Rogo operationsProposals go to Rogo');
  });

  it('offers "Proposals go to" on an operations System only, and sends only what changed', async () => {
    fetchMock.mockResolvedValueOnce(answer({ ...OPS_BOTS, proposesForCustomerId: LEDGERLY }));
    renderPage({ systems: [...SYSTEMS, OPS_BOTS] });
    await openMenu('Rogo ops bots', 'Edit');
    const dialog = screen.getByRole('dialog', { name: 'Edit system' });
    const proposals = within(dialog).getByLabelText<HTMLSelectElement>('Proposals go to');
    expect(proposals.value).toBe(ROGO);
    await userEvent.selectOptions(proposals, LEDGERLY);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(sent()).toEqual({
      url: `https://api.test/api/systems/${OPS_BOTS.id}`,
      method: 'PATCH',
      body: { proposesForCustomerId: LEDGERLY },
    });
  });

  // Its hooks (_plans/change-request-agent-interface.md, 5.6): the operations System has a hooks
  // section like a customer's, and the page says it hears every customer.
  it('shows the operations System’s hooks beside the customers’ ones', () => {
    renderPage({
      systems: [...SYSTEMS, OPS_BOTS],
      hooks: { [OPS_BOTS.id]: [], [POSTMORTEMS.id]: [] },
    });
    const section = screen.getByRole('region', { name: 'Hooks' });
    expect(within(section).getByRole('region', { name: 'Hooks of Rogo ops bots' })).toBeTruthy();
    expect(within(section).getByRole('region', { name: 'Hooks of Postmortems' })).toBeTruthy();
    expect(section.textContent).toContain(
      'The operations System is the exception: it receives every customer’s events of its types',
    );
    expect(
      within(screen.getByRole('region', { name: 'Hooks of Rogo ops bots' })).getByText(
        'every customer’s events',
      ),
    ).toBeTruthy();
  });

  it('keeps a customer System’s hooks section as it was when no operations System is there', () => {
    renderPage({ hooks: { [POSTMORTEMS.id]: [] } });
    const section = screen.getByRole('region', { name: 'Hooks' });
    expect(section.textContent).toContain('for its own customer only');
    expect(section.textContent).not.toContain('The operations System');
    const names = within(section)
      .getAllByRole('heading', { level: 3 })
      .map((h) => h.textContent);
    expect(names).toEqual(['Postmortems', 'Rogo alerts', 'Status page']);
    expect(
      within(screen.getByRole('region', { name: 'Hooks of Postmortems' })).queryByText(
        'every customer’s events',
      ),
    ).toBeNull();
  });

  it('adds an operations System with its proposals customer; a customer’s System has none', async () => {
    fetchMock.mockResolvedValueOnce(answer(OPS_BOTS, 201));
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Add system' }));
    const dialog = screen.getByRole('dialog', { name: 'Add system' });
    expect(within(dialog).queryByLabelText('Proposals go to')).toBeNull();
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Rogo ops bots');
    await userEvent.type(within(dialog).getByLabelText('Auth0 client id'), 'rogo-ops');
    await userEvent.selectOptions(within(dialog).getByLabelText('Customer'), 'operations');
    await userEvent.selectOptions(within(dialog).getByLabelText('Proposals go to'), ROGO);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add system' }));
    expect(sent()).toEqual({
      url: 'https://api.test/api/systems',
      method: 'POST',
      body: {
        name: 'Rogo ops bots',
        auth0ClientId: 'rogo-ops',
        customerId: null,
        proposesForCustomerId: ROGO,
      },
    });
  });
});
