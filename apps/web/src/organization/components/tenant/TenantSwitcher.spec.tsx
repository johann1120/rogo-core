// @vitest-environment jsdom

// The header's tenant switcher, inside a real `TenantProvider`: each `access`
// shows and offers what the plan's table says (and names nothing above it),
// and a pick goes through `setCustomer` — the guard, the cookie, the refresh.
//
// Split for _plans/customer-product-picker.md (Phase 0): the `kept` cases pass
// unchanged through every phase of that plan; the `changed` ones are what its
// Phase 3 (the client → customer → product tree) rewrites.

import type { TenantAccess, TenantClient } from '@rogo/api-schemas';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type TenantGuard, TenantProvider, useTenantGuard } from './TenantProvider';
import { TenantSwitcher } from './TenantSwitcher';
import { PRODUCT_COOKIE, resolveTenant, TENANT_COOKIE, type TenantState } from './tenant';

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh }),
}));

const CLIENTS: TenantClient[] = [
  {
    id: 'client-shyfox',
    name: 'Shyfox AI',
    customers: [
      { id: 'cust-rogo', name: 'Rogo', products: [] },
      {
        id: 'cust-ledgerly',
        name: 'Ledgerly',
        products: [
          { id: 'prod-ledgerly-app', name: 'Ledgerly App', projectIds: ['proj-app'] },
          { id: 'prod-ledgerly-api', name: 'Ledgerly API', projectIds: ['proj-api'] },
        ],
      },
    ],
  },
  {
    id: 'client-acme',
    name: 'Acme Holdings',
    customers: [
      {
        id: 'cust-acme-retail',
        name: 'Acme Retail',
        products: [{ id: 'prod-storefront', name: 'Storefront', projectIds: ['proj-shop'] }],
      },
    ],
  },
  { id: 'client-empty', name: 'Dormant Co', customers: [] },
];

function stateFor(
  access: TenantAccess,
  customerId: string | null = 'cust-rogo',
  clients: readonly TenantClient[] = CLIENTS,
): TenantState {
  return { tenant: resolveTenant(clients, access, customerId), clients, error: null };
}

function Guarded({ guard }: { readonly guard: TenantGuard }) {
  useTenantGuard(guard);
  return null;
}

function renderSwitcher(state: TenantState, guard?: TenantGuard) {
  return render(
    <TenantProvider state={state}>
      <TenantSwitcher />
      {guard === undefined ? null : <Guarded guard={guard} />}
    </TenantProvider>,
  );
}

function clearCookie() {
  // biome-ignore lint/suspicious/noDocumentCookie: the tenant is a cookie; the spec resets it
  document.cookie = `${TENANT_COOKIE}=; Path=/; Max-Age=0`;
  // biome-ignore lint/suspicious/noDocumentCookie: as above
  document.cookie = `${PRODUCT_COOKIE}=; Path=/; Max-Age=0`;
}

beforeEach(clearCookie);
afterEach(() => {
  cleanup();
  clearCookie();
  refresh.mockClear();
});

function trigger(name: string | RegExp = /^Customer:/): HTMLElement {
  return screen.getByRole('button', { name });
}

describe('TenantSwitcher — kept — access all', () => {
  it('shows client / customer, named for a screen reader as the customer of the client', () => {
    renderSwitcher(stateFor('all'));
    const button = trigger('Customer: Rogo of Shyfox AI');
    expect(button.textContent).toBe('Shyfox AI/Rogo');
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('a pick by pointer writes the cookie, refreshes, closes and shows the new customer', async () => {
    const user = userEvent.setup();
    renderSwitcher(stateFor('all'));
    await user.click(trigger());
    await user.click(screen.getByRole('option', { name: 'Acme Retail' }));

    expect(document.cookie).toContain(`${TENANT_COOKIE}=cust-acme-retail`);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('combobox')).toBeNull();
    const button = trigger('Customer: Acme Retail of Acme Holdings');
    expect(document.activeElement).toBe(button);
  });

  it('opens and picks by keyboard alone', async () => {
    const user = userEvent.setup();
    renderSwitcher(stateFor('all'));
    await user.tab();
    expect(document.activeElement).toBe(trigger());
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(screen.getByRole('combobox'));
    // Rogo is chosen, so the highlight starts there: one down is Ledgerly.
    await user.keyboard('{ArrowDown}{Enter}');

    expect(document.cookie).toContain(`${TENANT_COOKIE}=cust-ledgerly`);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(trigger('Customer: Ledgerly of Shyfox AI')).toBeTruthy();
  });

  it('Esc closes without switching', async () => {
    const user = userEvent.setup();
    renderSwitcher(stateFor('all'));
    await user.click(trigger());
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
    expect(document.cookie).not.toContain(TENANT_COOKIE);
  });

  it('picking the current customer changes nothing', async () => {
    const user = userEvent.setup();
    renderSwitcher(stateFor('all'));
    await user.click(trigger());
    await user.click(screen.getByRole('option', { name: 'Rogo' }));
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('asks a registered guard first, and switches only when it proceeds', async () => {
    const user = userEvent.setup();
    let proceed: (() => void) | undefined;
    const guard = vi.fn<TenantGuard>((next) => {
      proceed = next;
    });
    renderSwitcher(stateFor('all'), guard);
    await user.click(trigger());
    await user.click(screen.getByRole('option', { name: 'Ledgerly' }));

    expect(guard).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
    expect(trigger('Customer: Rogo of Shyfox AI')).toBeTruthy();

    proceed?.();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(document.cookie).toContain(`${TENANT_COOKIE}=cust-ledgerly`);
  });

  it('starts on the remembered customer from the cookie', () => {
    // biome-ignore lint/suspicious/noDocumentCookie: the tenant is a cookie; the spec sets it
    document.cookie = `${TENANT_COOKIE}=cust-acme-retail; Path=/`;
    renderSwitcher(stateFor('all'));
    expect(trigger('Customer: Acme Retail of Acme Holdings')).toBeTruthy();
  });

  it('shows a customer named after its client once', () => {
    const clients: TenantClient[] = [
      {
        id: 'client-shyfox',
        name: 'shyfox',
        customers: [{ id: 'cust-shyfox', name: 'shyfox', products: [] }],
      },
    ];
    renderSwitcher(stateFor('all', 'cust-shyfox', clients));
    expect(trigger('Customer: shyfox').textContent).toBe('shyfox');
  });
});

describe('TenantSwitcher — kept — access client', () => {
  it('does not find a customer by its client’s name', async () => {
    const user = userEvent.setup();
    renderSwitcher(stateFor('client'));
    await user.click(trigger());
    await user.keyboard('Shyfox');
    expect(screen.queryAllByRole('option')).toEqual([]);
    expect(screen.getByRole('status').textContent).toBe('Nothing matches.');
  });

  it('switches between that client’s customers', async () => {
    const user = userEvent.setup();
    renderSwitcher(stateFor('client'));
    await user.click(trigger());
    await user.click(screen.getByRole('option', { name: 'Ledgerly' }));
    expect(document.cookie).toContain(`${TENANT_COOKIE}=cust-ledgerly`);
    expect(trigger('Customer: Ledgerly')).toBeTruthy();
  });
});

describe('TenantSwitcher — kept — access customer', () => {
  it('shows the customer as plain text, with nothing to open and no client named', () => {
    const { container } = renderSwitcher(stateFor('customer'));
    expect(screen.queryByRole('button')).toBeNull();
    expect(container.textContent).toBe('Customer: Rogo');
    expect(screen.queryByText(/Shyfox AI/)).toBeNull();
  });
});

describe('TenantSwitcher — kept — no tenant', () => {
  it('renders nothing when there is no customer at all', () => {
    const { container } = renderSwitcher(
      stateFor('all', null, [{ id: 'client-empty', name: 'Dormant Co', customers: [] }]),
    );
    expect(container.textContent).toBe('');
    expect(screen.queryByRole('button')).toBeNull();
  });
});

// Each option's accessible name, its level word and its depth.
function rows(scope: HTMLElement = document.body): [string, string, string][] {
  return within(scope)
    .getAllByRole('option')
    .map((el) => [
      el.getAttribute('aria-label') ?? '',
      el.textContent.includes('Product') ? 'Product' : 'Customer',
      el.style.paddingInlineStart,
    ]);
}

function optionLabels(): string[] {
  return screen.getAllByRole('option').map((el) => el.getAttribute('aria-label') ?? '');
}

describe('TenantSwitcher — changed by this plan (Phase 3)', () => {
  it('offers every client as a heading, its customers and their products indented and labelled', async () => {
    const user = userEvent.setup();
    renderSwitcher(stateFor('all'));
    await user.click(trigger());

    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('combobox').getAttribute('placeholder')).toBe(
      'Find a client, customer or product',
    );
    expect(rows(screen.getByRole('group', { name: 'Shyfox AI' }))).toEqual([
      ['Rogo', 'Customer', '1.5rem'],
      ['Ledgerly', 'Customer', '1.5rem'],
      ['Ledgerly App, Ledgerly', 'Product', '2.5rem'],
      ['Ledgerly API, Ledgerly', 'Product', '2.5rem'],
    ]);
    expect(rows(screen.getByRole('group', { name: 'Acme Holdings' }))).toEqual([
      ['Acme Retail', 'Customer', '1.5rem'],
      ['Storefront, Acme Retail', 'Product', '2.5rem'],
    ]);
    // A client with no customers has nothing to pick, so no heading.
    expect(screen.queryByRole('group', { name: 'Dormant Co' })).toBeNull();
    // The current customer is selected; a product row draws its name alone.
    expect(screen.getByRole('option', { name: 'Rogo' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('option', { name: 'Ledgerly App, Ledgerly' }).textContent).toBe(
      'Ledgerly AppProduct',
    );
    expect(screen.getByRole('option', { name: 'Ledgerly API, Ledgerly' }).textContent).toBe(
      'Ledgerly APIProduct',
    );
    expect(screen.getByRole('option', { name: 'Storefront, Acme Retail' }).textContent).toBe(
      'StorefrontProduct',
    );
  });

  it('draws a product’s name alone while a search hides its customer row', async () => {
    const user = userEvent.setup();
    renderSwitcher(stateFor('all'));
    await user.click(trigger());
    await user.keyboard('store');
    expect(optionLabels()).toEqual(['Storefront, Acme Retail']);
    expect(screen.getByRole('option', { name: 'Storefront, Acme Retail' }).textContent).toBe(
      'StorefrontProduct',
    );
    await user.clear(screen.getByRole('combobox'));
    expect(screen.getByRole('option', { name: 'Storefront, Acme Retail' }).textContent).toBe(
      'StorefrontProduct',
    );
  });

  it('reads a client named like its customer as the client over the customer', async () => {
    const user = userEvent.setup();
    const clients: TenantClient[] = [
      {
        id: 'client-shyfox',
        name: 'shyfox',
        customers: [
          {
            id: 'cust-shyfox',
            name: 'shyfox',
            products: [{ id: 'prod-rig', name: 'rogo-mvp-test', projectIds: [] }],
          },
        ],
      },
    ];
    renderSwitcher(stateFor('all', 'cust-shyfox', clients));
    await user.click(trigger('Customer: shyfox'));
    expect(rows(screen.getByRole('group', { name: 'shyfox' }))).toEqual([
      ['shyfox', 'Customer', '1.5rem'],
      ['rogo-mvp-test, shyfox', 'Product', '2.5rem'],
    ]);
  });

  it('finds a customer and its products by the client’s name, and products by their customer’s', async () => {
    const user = userEvent.setup();
    renderSwitcher(stateFor('all'));
    await user.click(trigger());
    await user.keyboard('acme');
    expect(optionLabels()).toEqual(['Acme Retail', 'Storefront, Acme Retail']);
    await user.clear(screen.getByRole('combobox'));
    await user.keyboard('ledgerly a');
    expect(optionLabels()).toEqual(['Ledgerly App, Ledgerly', 'Ledgerly API, Ledgerly']);
    expect(screen.getByRole('option', { name: 'Ledgerly App, Ledgerly' }).textContent).toBe(
      'Ledgerly AppProduct',
    );
    expect(screen.getByRole('option', { name: 'Ledgerly API, Ledgerly' }).textContent).toBe(
      'Ledgerly APIProduct',
    );
  });

  it.each([
    'all',
    'client',
  ] as const)('finds and picks a product by only its customer’s name at access %s', async (access) => {
    const user = userEvent.setup();
    renderSwitcher(stateFor(access, 'cust-acme-retail'));
    await user.click(trigger());
    // Neither Storefront nor the client Acme Holdings matches this term.
    await user.keyboard('retail');
    expect(optionLabels()).toEqual(['Acme Retail', 'Storefront, Acme Retail']);
    expect(screen.getByRole('option', { name: 'Storefront, Acme Retail' }).textContent).toBe(
      'StorefrontProduct',
    );
    await user.click(screen.getByRole('option', { name: 'Storefront, Acme Retail' }));
    expect(document.cookie).toContain(`${TENANT_COOKIE}=cust-acme-retail`);
    expect(document.cookie).toContain(`${PRODUCT_COOKIE}=prod-storefront`);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('finds and picks products by only their customer’s name at access customer', async () => {
    const user = userEvent.setup();
    const clients: TenantClient[] = [
      {
        id: 'client-northwind',
        name: 'Northwind Group',
        customers: [
          {
            id: 'cust-northwind',
            name: 'Northwind',
            products: [
              { id: 'prod-billing', name: 'Billing', projectIds: [] },
              { id: 'prod-payroll', name: 'Payroll', projectIds: [] },
            ],
          },
        ],
      },
    ];
    renderSwitcher(stateFor('customer', 'cust-northwind', clients));
    await user.click(trigger());
    // Client names are not searchable at this access, and neither product matches.
    await user.keyboard('northwind');
    expect(optionLabels()).toEqual(['Northwind', 'Billing, Northwind', 'Payroll, Northwind']);
    expect(screen.getByRole('option', { name: 'Billing, Northwind' }).textContent).toBe(
      'BillingProduct',
    );
    expect(screen.getByRole('option', { name: 'Payroll, Northwind' }).textContent).toBe(
      'PayrollProduct',
    );
    await user.click(screen.getByRole('option', { name: 'Payroll, Northwind' }));
    expect(document.cookie).toContain(`${TENANT_COOKIE}=cust-northwind`);
    expect(document.cookie).toContain(`${PRODUCT_COOKIE}=prod-payroll`);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('picks a product: its customer and the product, both remembered and named in the header', async () => {
    const user = userEvent.setup();
    renderSwitcher(stateFor('all'));
    await user.click(trigger());
    await user.click(screen.getByRole('option', { name: 'Ledgerly API, Ledgerly' }));

    expect(document.cookie).toContain(`${TENANT_COOKIE}=cust-ledgerly`);
    expect(document.cookie).toContain(`${PRODUCT_COOKIE}=prod-ledgerly-api`);
    expect(refresh).toHaveBeenCalledTimes(1);
    const button = trigger('Customer: Ledgerly of Shyfox AI, product Ledgerly API');
    expect(button.textContent).toBe('Shyfox AI/Ledgerly/Ledgerly API');

    await user.click(button);
    expect(
      screen.getByRole('option', { name: 'Ledgerly API, Ledgerly' }).getAttribute('aria-selected'),
    ).toBe('true');
    expect(screen.getByRole('option', { name: 'Ledgerly' }).getAttribute('aria-selected')).toBe(
      'false',
    );
  });

  it('goes back to all of a customer’s products from its row, clearing the product', async () => {
    const user = userEvent.setup();
    // biome-ignore lint/suspicious/noDocumentCookie: the tenant is a cookie; the spec sets it
    document.cookie = `${TENANT_COOKIE}=cust-ledgerly; Path=/`;
    // biome-ignore lint/suspicious/noDocumentCookie: as above
    document.cookie = `${PRODUCT_COOKIE}=prod-ledgerly-app; Path=/`;
    renderSwitcher(stateFor('all'));
    await user.click(trigger('Customer: Ledgerly of Shyfox AI, product Ledgerly App'));
    await user.click(screen.getByRole('option', { name: 'Ledgerly' }));

    expect(document.cookie).not.toContain(PRODUCT_COOKIE);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(trigger('Customer: Ledgerly of Shyfox AI')).toBeTruthy();
  });

  it('asks the guard on a switch between products, with the target', async () => {
    const user = userEvent.setup();
    const guard = vi.fn<TenantGuard>();
    // biome-ignore lint/suspicious/noDocumentCookie: the tenant is a cookie; the spec sets it
    document.cookie = `${TENANT_COOKIE}=cust-ledgerly; Path=/`;
    renderSwitcher(stateFor('all'), guard);
    await user.click(trigger());
    await user.click(screen.getByRole('option', { name: 'Ledgerly App, Ledgerly' }));
    expect(guard).toHaveBeenCalledWith(expect.any(Function), {
      customerId: 'cust-ledgerly',
      productId: 'prod-ledgerly-app',
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('shows the customer alone and names the client nowhere', async () => {
    const user = userEvent.setup();
    renderSwitcher(stateFor('client'));
    const button = trigger('Customer: Rogo');
    expect(button.textContent).toBe('Rogo');

    await user.click(button);
    expect(screen.getByRole('combobox').getAttribute('placeholder')).toBe(
      'Find a customer or product',
    );
    expect(rows()).toEqual([
      ['Rogo', 'Customer', '0.5rem'],
      ['Ledgerly', 'Customer', '0.5rem'],
      ['Ledgerly App, Ledgerly', 'Product', '1.5rem'],
      ['Ledgerly API, Ledgerly', 'Product', '1.5rem'],
    ]);
    expect(screen.queryByRole('group')).toBeNull();
    expect(screen.queryByText(/Shyfox AI/)).toBeNull();
    expect(screen.queryByText(/Acme/)).toBeNull();
    expect(screen.getByRole('option', { name: 'Ledgerly App, Ledgerly' }).textContent).toBe(
      'Ledgerly AppProduct',
    );
    expect(screen.getByRole('option', { name: 'Ledgerly API, Ledgerly' }).textContent).toBe(
      'Ledgerly APIProduct',
    );
    await user.keyboard('ledgerly');
    expect(optionLabels()).toEqual([
      'Ledgerly',
      'Ledgerly App, Ledgerly',
      'Ledgerly API, Ledgerly',
    ]);
    expect(screen.getByRole('option', { name: 'Ledgerly App, Ledgerly' }).textContent).toBe(
      'Ledgerly AppProduct',
    );
    expect(screen.getByRole('option', { name: 'Ledgerly API, Ledgerly' }).textContent).toBe(
      'Ledgerly APIProduct',
    );
  });

  it('offers a customer-level user its products when it has several, and nothing else', async () => {
    const user = userEvent.setup();
    renderSwitcher(stateFor('customer', 'cust-ledgerly'));
    await user.click(trigger('Customer: Ledgerly'));
    expect(screen.getByRole('combobox').getAttribute('placeholder')).toBe('Find a product');
    expect(rows()).toEqual([
      ['Ledgerly', 'Customer', '0.5rem'],
      ['Ledgerly App, Ledgerly', 'Product', '1.5rem'],
      ['Ledgerly API, Ledgerly', 'Product', '1.5rem'],
    ]);
    expect(screen.queryByText(/Shyfox AI/)).toBeNull();
    expect(screen.getByRole('option', { name: 'Ledgerly App, Ledgerly' }).textContent).toBe(
      'Ledgerly AppProduct',
    );
    expect(screen.getByRole('option', { name: 'Ledgerly API, Ledgerly' }).textContent).toBe(
      'Ledgerly APIProduct',
    );
    await user.click(screen.getByRole('option', { name: 'Ledgerly App, Ledgerly' }));
    expect(trigger('Customer: Ledgerly, product Ledgerly App').textContent).toBe(
      'Ledgerly/Ledgerly App',
    );
  });

  it('shows a customer with one product to a customer-level user as plain text', () => {
    const { container } = renderSwitcher(stateFor('customer', 'cust-acme-retail'));
    expect(screen.queryByRole('button')).toBeNull();
    expect(container.textContent).toBe('Customer: Acme Retail');
  });
});
