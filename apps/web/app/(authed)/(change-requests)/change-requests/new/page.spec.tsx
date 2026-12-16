import type { ProductTree } from '@rogo/api-schemas';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TenantState } from '@/organization/components/tenant/tenant';
import {
  CUSTOMER,
  id,
  PRODUCT,
  productTree,
} from '@/work-tracking/features/create-work/__fixtures__/product';
import { stubApi } from '../../../../../test/test-kit/stub-api';

const state = vi.hoisted(() => ({
  tenant: null as TenantState | null,
  api: null as ReturnType<typeof stubApi> | null,
}));
vi.mock('@/organization/components/tenant/getTenant', () => ({
  getTenantState: () => Promise.resolve(state.tenant),
}));
vi.mock('@/shared/lib/serverFetch', () => ({
  serverFetch: (path: string) => {
    if (state.api === null) throw new Error('No API');
    return state.api.serverFetch(path);
  },
}));
vi.mock('@/env', () => ({ env: { authBypass: true } }));
vi.mock('@/organization/lib/auth0', () => ({ auth0: { getSession: () => Promise.resolve(null) } }));
vi.mock('@/work-tracking/features/create-work/CreateWork', () => ({ CreateWork: () => null }));
function tenant(productId: string | null = null): TenantState {
  return {
    tenant: { clientId: id(99), customerId: CUSTOMER, productId, access: 'all' },
    clients: [
      {
        id: id(99),
        name: 'Client',
        customers: [
          {
            id: CUSTOMER,
            name: 'Customer',
            products: [{ id: PRODUCT, name: 'Rogo', projectIds: [] }],
          },
        ],
      },
    ],
    error: null,
  };
}
async function read() {
  const { default: NewChangeRequest } = await import('./page');
  return NewChangeRequest();
}
afterEach(() => {
  state.tenant = null;
  state.api = null;
});
describe('Reviewed work creation', () => {
  it.each([
    PRODUCT,
    null,
  ])('loads only the customer and product tree for selection %s', async (selection) => {
    state.tenant = tenant(selection);
    state.api = stubApi().on('GET /api/product/tree', productTree());
    const page = (await read()) as ReactElement<{ tree: ProductTree }>;
    expect(page.key).toBe(`${CUSTOMER}:${PRODUCT}`);
    expect(page.props.tree.product).toEqual({ id: PRODUCT, name: 'Rogo' });
    expect(state.api.calls.map((call) => call.path)).toEqual([
      `/api/product/tree?customerId=${CUSTOMER}&productId=${PRODUCT}`,
    ]);
  });
  it.each([
    { customerId: id(33) },
    { product: { id: id(32), name: 'Other' } },
  ])('refuses mismatched scope %o', async (over) => {
    state.tenant = tenant(PRODUCT);
    state.api = stubApi().on('GET /api/product/tree', productTree(over));
    const page = await read();
    expect(page.props.error).toBeInstanceOf(Error);
  });
  it('keeps tenant failures distinct from missing data', async () => {
    state.tenant = { tenant: null, clients: [], error: 'Unavailable' };
    state.api = stubApi();
    expect((await read()).props.error).toBe('Unavailable');
    expect(state.api.calls).toHaveLength(0);
  });
  it('does not read anything when no customer exists', async () => {
    state.tenant = { tenant: null, clients: [], error: null };
    state.api = stubApi();
    const page = await read();
    expect(page.props.title).toBe('No customer selected');
    expect(state.api.calls).toHaveLength(0);
  });
  it('shows an empty product state instead of inventing a product', async () => {
    const picked = tenant();
    const customer = picked.clients[0]?.customers[0];
    if (customer === undefined) throw new Error('fixture');
    customer.products = [];
    state.tenant = picked;
    state.api = stubApi();
    const page = await read();
    expect(page.props.title).toBe('No product yet');
    expect(state.api.calls).toHaveLength(0);
  });
});
