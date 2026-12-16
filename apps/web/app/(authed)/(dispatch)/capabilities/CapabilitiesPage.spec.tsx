// @vitest-environment jsdom
// The Capabilities page: the list, each capability with its purpose, its members by repository and
// its count of open work, a member gone from its code map kept and marked; Suggested above the
// list, one click to make; Add (checked before it sends, members picked across the customer's
// repositories, a functional area another capability holds not pickable, a refusal on its field);
// Edit sending the capability whole; Delete after a question; an empty page saying what to do.

import type { CapabilityBody } from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CapabilitiesPage as Page } from '@/dispatch/lib/capabilitiesClient';
import { BrowserApiProvider } from '@/shared/lib/browserApi';

import {
  API_REPO,
  CUSTOMER,
  capabilitiesPage,
  codeMaps,
  OLD_CHECKOUT,
  PAYMENTS,
  paymentsCapability,
  WEB_REPO,
} from './__fixtures__/capabilities';
import { CapabilitiesPage, type CapabilitiesPageProps } from './CapabilitiesPage';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/capabilities',
  useSearchParams: () => new URLSearchParams(),
}));

interface Call {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

const calls: Call[] = [];
let answer: (call: Call) => Response;

function respond(status: number, body?: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as unknown as Response;
}

const pageAfter = (page: Page) => respond(200, { data: page });

beforeEach(() => {
  calls.length = 0;
  refresh.mockReset();
  answer = () => respond(500, { error: { code: 'INTERNAL', message: 'Not expected.' } });
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init: RequestInit = {}) => {
      const parsed = new URL(url);
      const call: Call = {
        method: init.method ?? 'GET',
        path: `${parsed.pathname}${parsed.search}`,
        body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      };
      calls.push(call);
      return Promise.resolve(answer(call));
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderPage(over: Partial<CapabilitiesPageProps> = {}) {
  const props: CapabilitiesPageProps = {
    customerId: CUSTOMER,
    customerName: 'Ledgerly',
    initial: capabilitiesPage(),
    repositories: codeMaps(),
    openCounts: { [PAYMENTS]: 3 },
    ...over,
  };
  return render(
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      <CapabilitiesPage {...props} />
    </BrowserApiProvider>,
  );
}

const card = (name: string) => screen.getByRole('article', { name });
const status = () => screen.getByRole('status');

describe('Capabilities — the list', () => {
  it('shows each capability with its purpose, its members by repository and its open work', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Capabilities' })).toBeTruthy();
    const payments = card('Payments');
    expect(payments.textContent).toContain('2 members in 2 repositories');
    expect(payments.textContent).toContain('Taking money and giving it back.');
    const terms = within(payments)
      .getAllByRole('term')
      .map((term) => term.textContent);
    expect(terms).toEqual(['ledgerly-api', 'ledgerly-web']);
    const chips = [
      ...payments.querySelectorAll<HTMLElement>('[data-slot="capability-member"]'),
    ].map((chip) => chip.textContent);
    expect(chips).toEqual([
      'Paymentspaymentsand the 2 under it',
      'Payments UIpayments-uiand the one under it',
    ]);
    expect(payments.querySelector('[data-slot="capability-open"]')?.textContent).toBe('3 open');
    expect(
      within(payments)
        .getByRole('link', { name: 'What open work touches it' })
        .getAttribute('href'),
    ).toBe(`/delivery?view=areas&repo=across&area=${PAYMENTS}`);
  });

  it('keeps a member gone from its code map, marked, and counts no open work on it', () => {
    renderPage();
    const old = card('Old checkout');
    const chip = old.querySelector<HTMLElement>('[data-stale="true"]');
    expect(chip?.textContent).toBe('old-checkoutnot in the code map');
    expect(chip?.title).toBe(
      'Kept so a rename is fixed by a person: pick its new functional area, or remove it.',
    );
    expect(old.querySelector('[data-slot="capability-open"]')?.textContent).toBe('0 open');
  });

  it('leaves the count out when the Dashboard’s read did not answer', () => {
    renderPage({ openCounts: null });
    expect(document.querySelector('[data-slot="capability-open"]')).toBeNull();
  });

  it('with none yet, says what to do', () => {
    renderPage({ initial: capabilitiesPage({ capabilities: [] }) });
    expect(screen.getByRole('heading', { name: 'No capabilities yet' })).toBeTruthy();
    expect(
      screen.getByText(
        'A capability counts the same functional area in several repositories as one. Make one from a suggestion above, or add one with Add capability.',
      ),
    ).toBeTruthy();
  });
});

describe('Capabilities — suggested', () => {
  it('lists the same functional area id in two repositories, with its name in each', () => {
    renderPage();
    const suggested = screen.getByRole('region', { name: /Suggested/ });
    expect(suggested.textContent).toContain(
      'the same functional area id in more than one repository, in no capability yet',
    );
    const row = suggested.querySelector<HTMLElement>('[data-slot="capability-suggestion"]');
    expect(row?.textContent).toContain('Ledgerledger');
    expect(row?.textContent).toContain('Ledgerledgerly-api');
    expect(row?.textContent).toContain('Ledger viewledgerly-web');
  });

  it('makes one a capability in one click, and says so', async () => {
    const made = paymentsCapability({
      id: '00000000-0000-4000-8000-0000000000a3',
      name: 'Ledger',
      purpose: null,
      members: [
        {
          repositoryId: API_REPO,
          functionalAreaId: 'ledger',
          repositoryName: 'ledgerly-api',
          functionalAreaName: 'Ledger',
        },
        {
          repositoryId: WEB_REPO,
          functionalAreaId: 'ledger',
          repositoryName: 'ledgerly-web',
          functionalAreaName: 'Ledger view',
        },
      ],
    });
    answer = () =>
      respond(201, {
        data: capabilitiesPage({
          capabilities: [made, ...capabilitiesPage().capabilities],
          suggestions: [],
        }),
      });
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Make it a capability: Ledger' }));
    expect(calls).toEqual([
      {
        method: 'POST',
        path: '/api/capabilities',
        body: {
          customerId: CUSTOMER,
          name: 'Ledger',
          purpose: null,
          members: [
            { repositoryId: API_REPO, functionalAreaId: 'ledger' },
            { repositoryId: WEB_REPO, functionalAreaId: 'ledger' },
          ],
        },
      },
    ]);
    expect(status().textContent).toBe('Ledger is a capability: its members count as one.');
    expect(card('Ledger')).toBeTruthy();
    expect(screen.queryByRole('region', { name: /Suggested/ })).toBeNull();
    expect(refresh).toHaveBeenCalled();
  });

  it('a name in use says how to go on', async () => {
    answer = () =>
      respond(409, {
        error: { code: 'NAME_TAKEN', message: 'A capability is called Ledger already.' },
      });
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Make it a capability: Ledger' }));
    expect(screen.getByRole('alert').textContent).toBe(
      'Ledgerly already has a capability called Ledger. Add this one with Add capability and another name, or edit Ledger to take these functional areas.',
    );
  });
});

describe('Capabilities — add and edit', () => {
  it('checks the name and the members before it sends anything', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Add capability' }));
    const dialog = screen.getByRole('dialog', { name: 'Add capability' });
    expect(document.activeElement).toBe(within(dialog).getByLabelText('Name'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add capability' }));
    expect(within(dialog).getByText('Name the capability.')).toBeTruthy();
    expect(within(dialog).getByText('Pick at least one functional area.')).toBeTruthy();
    await userEvent.type(within(dialog).getByLabelText('Name'), 'payments');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add capability' }));
    expect(
      within(dialog).getByText('Ledgerly already has a capability of that name.'),
    ).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it('picks members across repositories; one another capability holds says by which and cannot be picked', async () => {
    let sent: CapabilityBody | undefined;
    answer = (call) => {
      sent = call.body as CapabilityBody;
      return respond(201, {
        data: capabilitiesPage({
          capabilities: [
            ...capabilitiesPage().capabilities,
            paymentsCapability({
              id: '00000000-0000-4000-8000-0000000000a4',
              name: 'Ledgers',
              purpose: 'The books, kept and shown.',
            }),
          ],
        }),
      });
    };
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Add capability' }));
    const dialog = screen.getByRole('dialog', { name: 'Add capability' });
    const list = within(dialog).getByRole('listbox');
    const refunds = within(list).getByRole('option', { name: /Refunds/ });
    expect(refunds.getAttribute('aria-disabled')).toBe('true');
    expect(refunds.textContent).toContain('a branch of Payments');
    await userEvent.click(refunds);
    expect(within(list).getByRole('option', { name: /Checkout/ }).textContent).toContain(
      'a branch of Payments',
    );
    expect(within(dialog).queryByRole('list', { name: 'Picked members' })).toBeNull();

    await userEvent.type(within(dialog).getByLabelText('Name'), 'Ledgers');
    await userEvent.type(within(dialog).getByLabelText('Purpose'), 'The books, kept and shown.');
    await userEvent.click(within(list).getByRole('option', { name: /^Ledger\s*ledger$/ }));
    await userEvent.click(within(list).getByRole('option', { name: /Ledger view/ }));
    const picked = within(dialog).getByRole('list', { name: 'Picked members' });
    expect(within(picked).getAllByRole('listitem')).toHaveLength(2);
    expect(picked.textContent).toContain('ledgerly-web /');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add capability' }));
    expect(sent).toEqual({
      customerId: CUSTOMER,
      name: 'Ledgers',
      purpose: 'The books, kept and shown.',
      members: [
        { repositoryId: API_REPO, functionalAreaId: 'ledger' },
        { repositoryId: WEB_REPO, functionalAreaId: 'ledger' },
      ],
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(status().textContent).toBe('Ledgers added.');
  });

  // Plan step 4.3 (functional-area-hierarchy): as the functional area picker does.
  it('folds level 3 until it is opened or searched for; a search shows where each row sits', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Add capability' }));
    const dialog = screen.getByRole('dialog', { name: 'Add capability' });
    const list = within(dialog).getByRole('listbox');
    expect(within(list).queryByRole('option', { name: /^Cards/ })).toBeNull();

    const more = within(dialog).getByRole('button', { name: 'Show 1 more under Refunds' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(more);
    // It opened the fold and sent nothing: a disclosure, not the form's submit.
    expect(within(list).getByRole('option', { name: /^Cards/ }).textContent).toContain(
      'a branch of Payments',
    );
    expect(calls).toEqual([]);
    expect(within(dialog).queryByRole('alert')).toBeNull();

    await userEvent.type(within(dialog).getByRole('combobox'), 'cards');
    expect(within(list).getByRole('option', { name: /^Cards/ }).textContent).toContain(
      'Payments › Refunds',
    );
  });

  it('a member the api refuses is said under the members', async () => {
    answer = () =>
      respond(409, {
        error: {
          code: 'IN_ANOTHER_CAPABILITY',
          message:
            'ledger is already counted in another capability, itself or through a functional area above or under it.',
          details: { members: [{ repositoryId: API_REPO, functionalAreaId: 'ledger' }] },
        },
      });
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Add capability' }));
    const dialog = screen.getByRole('dialog', { name: 'Add capability' });
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Books');
    await userEvent.click(within(dialog).getByRole('option', { name: /^Ledger\s*ledger$/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add capability' }));
    expect(within(dialog).getByRole('alert').textContent).toBe(
      'ledger is already counted in another capability, itself or through a functional area above or under it.',
    );
    expect(screen.getByRole('dialog', { name: 'Add capability' })).toBeTruthy();
  });

  it('edits a capability whole: a gone member can be removed, and the rest are sent as they are', async () => {
    let sent: Call | undefined;
    answer = (call) => {
      sent = call;
      return pageAfter(capabilitiesPage());
    };
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Old checkout' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit capability' });
    expect(within(dialog).getByLabelText('Name')).toHaveProperty('value', 'Old checkout');
    const picked = within(dialog).getByRole('list', { name: 'Picked members' });
    expect(picked.textContent).toContain('not in the code map');
    await userEvent.click(within(picked).getByRole('button', { name: 'Remove old-checkout' }));
    await userEvent.click(within(dialog).getByRole('option', { name: /^Ledger\s*ledger$/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(sent).toEqual({
      method: 'PUT',
      path: `/api/capabilities/${OLD_CHECKOUT}`,
      body: {
        customerId: CUSTOMER,
        name: 'Old checkout',
        purpose: null,
        members: [{ repositoryId: API_REPO, functionalAreaId: 'ledger' }],
      },
    });
    expect(status().textContent).toBe('Saved.');
  });
});

describe('Capabilities — delete', () => {
  it('asks first, says what changes, and deletes on the second word', async () => {
    answer = () => respond(204);
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Payments' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    const confirm = screen.getByRole('alertdialog', { name: 'Delete Payments?' });
    expect(confirm.textContent).toContain(
      'Its members count per repository again, in overlaps, what landed and the Functional areas view. No work item changes: a work item targets functional areas, never capabilities.',
    );
    expect(document.activeElement).toBe(within(confirm).getByRole('button', { name: 'Cancel' }));
    await userEvent.click(within(confirm).getByRole('button', { name: 'Delete' }));
    expect(calls).toEqual([
      {
        method: 'DELETE',
        path: `/api/capabilities/${PAYMENTS}?customerId=${CUSTOMER}`,
        body: undefined,
      },
    ]);
    expect(screen.queryByRole('article', { name: 'Payments' })).toBeNull();
    expect(status().textContent).toBe(
      'Payments deleted. Its functional areas count per repository again.',
    );
  });

  it('one someone else deleted first is gone, and says so', async () => {
    answer = () => respond(404, { error: { code: 'NOT_FOUND', message: 'Capability not found' } });
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Payments' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.queryByRole('article', { name: 'Payments' })).toBeNull();
    expect(status().textContent).toBe('Payments was already deleted.');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Cancel deletes nothing; a failed delete says so and keeps the capability', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Payments' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(calls).toEqual([]);

    answer = () => respond(503, { error: { code: 'UNAVAILABLE', message: 'The api is down.' } });
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Payments' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.getByRole('alert').textContent).toBe(
      'Payments was not deleted: The api is down.',
    );
    expect(card('Payments')).toBeTruthy();
  });
});
