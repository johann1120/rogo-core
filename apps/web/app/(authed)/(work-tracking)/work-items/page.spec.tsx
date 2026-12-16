// The Work Items page's reads (_plans/customer-product-picker.md, Phase 0
// baseline): what the server page asks the api for — the filtered `list`, the
// customer-wide `all`, the choices — for a URL with no filter, a status and
// type filter, and a project filter, the tenant at customer level. A product
// narrows `list` only; every case here must read as it does today.

import type { TenantClient, WorkItemListResponse } from '@rogo/api-schemas';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Tenant } from '@/organization/components/tenant/tenant';
import type { WorkItemsPageData } from '@/work-tracking/features/work-items/pageData';

const CUSTOMER = '00000000-0000-4000-8000-00000000c001';
const PROJECT = '00000000-0000-4000-8000-00000000f001';
const REPOSITORY = '00000000-0000-4000-8000-00000000e001';
const OTHER_PROJECT = '00000000-0000-4000-8000-00000000f002';
const PRODUCT = '00000000-0000-4000-8000-00000000a001';
const EMPTY_PRODUCT = '00000000-0000-4000-8000-00000000a002';

const { serverFetch, tenant } = vi.hoisted(() => ({
  serverFetch: vi.fn(),
  tenant: {
    current: null as Tenant | null,
    clients: [] as TenantClient[],
    error: null as string | null,
  },
}));

vi.mock('@/organization/components/tenant/getTenant', () => ({
  getTenant: () => Promise.resolve(tenant.current),
  getTenantState: () =>
    Promise.resolve({ tenant: tenant.current, clients: tenant.clients, error: tenant.error }),
}));
vi.mock('@/shared/lib/serverFetch', () => ({ serverFetch }));
vi.mock('@/organization/lib/auth0', () => ({ auth0: { getSession: () => Promise.resolve(null) } }));
vi.mock('@/env', () => ({ env: { authBypass: true } }));
vi.mock('@/work-tracking/features/work-items/WorkItemsPage', () => ({ WorkItemsPage: () => null }));

const EMPTY_LIST = {
  data: [{ id: 'row' }],
  total: 1,
  customerTotal: 1,
} as unknown as WorkItemListResponse;

function answer(path: string): unknown {
  if (path.startsWith('/api/work-items/choices')) {
    return {
      data: {
        products: [
          {
            id: 'product',
            name: 'Product',
            projects: [
              {
                id: PROJECT,
                name: 'Project',
                repositories: [{ id: REPOSITORY, name: 'repo' }],
              },
            ],
          },
        ],
      },
    };
  }
  if (path.startsWith('/api/functional-areas')) {
    return { data: { repositories: [], unknownRepositoryIds: [] } };
  }
  return EMPTY_LIST;
}

async function render(
  search: Record<string, string>,
  productId: string | null = null,
): Promise<{ reads: string[]; props: WorkItemsPageData }> {
  tenant.current = { clientId: 'client', customerId: CUSTOMER, productId, access: 'all' };
  tenant.clients = [
    {
      id: 'client',
      name: 'Client',
      customers: [
        {
          id: CUSTOMER,
          name: 'Customer',
          products: [
            { id: PRODUCT, name: 'Product', projectIds: [PROJECT] },
            { id: EMPTY_PRODUCT, name: 'Empty', projectIds: [] },
          ],
        },
      ],
    },
  ];
  serverFetch.mockClear();
  serverFetch.mockImplementation((path: string) => Promise.resolve(answer(path)));
  const { default: WorkItemsRoute } = await import('./page');
  const page = (await WorkItemsRoute({
    searchParams: Promise.resolve(search),
  })) as ReactElement<WorkItemsPageData>;
  expect(page).not.toBeNull();
  return {
    reads: serverFetch.mock.calls.map(([path]) => decodeURIComponent(path as string)),
    props: page.props,
  };
}

async function readsFor(search: Record<string, string>): Promise<string[]> {
  return (await render(search)).reads;
}

afterEach(() => {
  serverFetch.mockReset();
  tenant.error = null;
});

// failures-always-visible 3.3 — a tenant read that failed is said on the page,
// never "add a client".
describe('Work Items page — the tenant read failed', () => {
  it('shows the load error, and reads nothing else', async () => {
    tenant.current = null;
    tenant.error = 'api unreachable';
    const { default: WorkItemsRoute } = await import('./page');
    const { LoadError } = await import('@/shared/components/ui/load-error');
    const page = (await WorkItemsRoute({ searchParams: Promise.resolve({}) })) as ReactElement<{
      error: unknown;
    }>;
    expect(page.type).toBe(LoadError);
    expect(page.props.error).toBe('api unreachable');
    expect(serverFetch).not.toHaveBeenCalled();
  });
});

describe('Work Items page — reads at customer level (baseline)', () => {
  it('no filter: the open list, every work item, the choices, the areas', async () => {
    expect(await readsFor({})).toMatchSnapshot();
  });

  it('a status and a type filter narrow the list only', async () => {
    expect(await readsFor({ status: 'done', kind: 'bug,epic', q: 'login' })).toMatchSnapshot();
  });

  it('a project filter narrows the list only', async () => {
    expect(await readsFor({ project: PROJECT })).toMatchSnapshot();
  });
});

// The page's first two reads: the list, then every work item.
function listRead(reads: string[]): string | undefined {
  return reads[0];
}

function allRead(reads: string[]): string | undefined {
  return reads[1];
}

describe('Work Items page — a product picked (customer-product-picker 4.3–4.4)', () => {
  it('narrows the list to the product’s projects; every work item stays the customer’s', async () => {
    const atCustomer = await readsFor({});
    const { reads } = await render({}, PRODUCT);
    expect(listRead(reads)).toBe(
      `/api/work-items?customerId=${CUSTOMER}&status=todo,in_progress&projectId=${PROJECT}`,
    );
    expect(allRead(reads)).toBe(allRead(atCustomer));
    expect(reads.slice(2)).toEqual(atCustomer.slice(2));
  });

  it('keeps a project filter inside the product', async () => {
    const { reads, props } = await render({ project: PROJECT }, PRODUCT);
    expect(listRead(reads)).toContain(`projectId=${PROJECT}`);
    expect(props.filters.projectIds).toEqual([PROJECT]);
  });

  it('drops a project filter outside the product, never intersecting into nothing', async () => {
    const { reads, props } = await render({ project: OTHER_PROJECT }, PRODUCT);
    expect(listRead(reads)).toBe(
      `/api/work-items?customerId=${CUSTOMER}&status=todo,in_progress&projectId=${PROJECT}`,
    );
    expect(props.filters.projectIds).toEqual([]);
  });

  it('shows no work item for a product with no project', async () => {
    const { reads, props } = await render({}, EMPTY_PRODUCT);
    expect(listRead(reads)).toBe(`/api/work-items?customerId=${CUSTOMER}&status=todo,in_progress`);
    expect(props.list.data).toEqual([]);
    expect(props.list.total).toBe(0);
    expect(props.list.customerTotal).toBe(1);
    expect(props.allItems).toHaveLength(1);
  });
});
