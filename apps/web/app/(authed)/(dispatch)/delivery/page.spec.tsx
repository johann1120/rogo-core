// The Dashboard's server page follows the customer and the product picked (moved from the web e2e
// `organization/tenant/picker.spec.ts`, "the Dashboard follows the customer and the product
// picked"): the one in-flight read is the header's customer's, narrowed to its product when one is
// picked; the Dispatcher's report is the customer's; the code maps are those of the view's
// repositories; and the client page is handed the tenant and the view the api answered. With no
// customer it reads nothing. (The client re-read carrying the product is `useInFlight`'s, through
// `inFlightClient`.)

import type { ComponentProps, ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DeliveryPage } from '@/dispatch/features/delivery/DeliveryPage';
import { dispatchReport } from '@/dispatch/features/in-flight/__fixtures__/dispatchReport';
import {
  CUSTOMER,
  inFlightView,
  REPO_ADMIN,
  REPO_MVP,
  TREES,
} from '@/dispatch/features/in-flight/__fixtures__/inFlightView';
import type { Tenant } from '@/organization/components/tenant/tenant';

import { stubApi } from '../../../../test/test-kit/stub-api';

const { api, tenant } = vi.hoisted(() => ({
  api: { current: null as ReturnType<typeof stubApi> | null },
  tenant: { current: null as Tenant | null },
}));

vi.mock('@/organization/components/tenant/getTenant', () => ({
  getTenantState: () => Promise.resolve({ tenant: tenant.current, clients: [], error: null }),
}));
vi.mock('@/shared/lib/serverFetch', () => ({
  serverFetch: (path: string, init?: RequestInit) => {
    if (api.current === null) throw new Error('no stub api');
    return api.current.serverFetch(path, init);
  },
}));
vi.mock('@/env', () => ({ env: { authBypass: true, grafanaUrl: 'http://grafana.test' } }));
vi.mock('@/organization/lib/auth0', () => ({ auth0: { getSession: () => Promise.resolve(null) } }));
vi.mock('@/dispatch/features/delivery/DeliveryPage', () => ({ DeliveryPage: () => null }));
vi.mock('@/change-requests/components/step-ins/YourStepIns', () => ({ YourStepIns: () => null }));

const PRODUCT = '00000000-0000-4000-8000-00000000a001';

function stubbed(): ReturnType<typeof stubApi> {
  return stubApi()
    .on('GET /api/in-flight', ({ query }) =>
      inFlightView({ customerId: query.get('customerId') ?? '' }),
    )
    .on('GET /api/functional-areas', { repositories: TREES, unknownRepositoryIds: [] })
    .on('GET /api/dispatch', dispatchReport());
}

async function renderFor(
  picked: Tenant | null,
  search: Record<string, string> = {},
): Promise<{ page: ReactElement; reads: string[] }> {
  tenant.current = picked;
  api.current = stubbed();
  const { default: DeliveryRoute } = await import('./page');
  const page = (await DeliveryRoute({ searchParams: Promise.resolve(search) })) as ReactElement;
  return { page, reads: api.current.calls.map((c) => decodeURIComponent(c.path)) };
}

afterEach(() => {
  api.current = null;
  tenant.current = null;
});

describe('Delivery page — follows the customer and product picked', () => {
  it('reads the customer’s work in flight, its code maps and its Dispatcher’s report', async () => {
    const picked: Tenant = {
      clientId: 'client',
      customerId: CUSTOMER,
      productId: null,
      access: 'all',
    };
    const { page, reads } = await renderFor(picked);
    expect(reads).toEqual([
      `/api/in-flight?customerId=${CUSTOMER}`,
      `/api/functional-areas?repositoryIds=${REPO_MVP},${REPO_ADMIN}`,
      `/api/dispatch?customerId=${CUSTOMER}`,
    ]);
    const props = page.props as ComponentProps<typeof DeliveryPage>;
    expect(props.tenant).toEqual(picked);
    expect(props.initial.customerId).toBe(CUSTOMER);
    expect(props.functionalAreas).toEqual(TREES);
    expect(props.initialDispatch).toEqual(dispatchReport());
  });

  it('narrows the read to the product picked, and widens it again on the customer', async () => {
    const atProduct = await renderFor({
      clientId: 'client',
      customerId: CUSTOMER,
      productId: PRODUCT,
      access: 'all',
    });
    expect(atProduct.reads[0]).toBe(`/api/in-flight?customerId=${CUSTOMER}&productId=${PRODUCT}`);
    expect(atProduct.reads[2]).toBe(`/api/dispatch?customerId=${CUSTOMER}`);
    const atCustomer = await renderFor({
      clientId: 'client',
      customerId: CUSTOMER,
      productId: null,
      access: 'all',
    });
    expect(atCustomer.reads[0]).toBe(`/api/in-flight?customerId=${CUSTOMER}`);
  });

  it('another customer picked reads that customer’s, never the last one’s', async () => {
    const OTHER = '00000000-0000-4000-8000-00000000c002';
    const { page, reads } = await renderFor({
      clientId: 'client',
      customerId: OTHER,
      productId: null,
      access: 'all',
    });
    expect(reads[0]).toBe(`/api/in-flight?customerId=${OTHER}`);
    expect((page.props as ComponentProps<typeof DeliveryPage>).initial.customerId).toBe(OTHER);
  });

  it('with no customer reads nothing', async () => {
    const { reads } = await renderFor(null);
    expect(reads).toEqual([]);
  });
});
