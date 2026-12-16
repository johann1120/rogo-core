// The tenant on the server: the remembered customer and product from their
// cookies, checked against what `/api/tenants` offers the caller. Every server
// component that needs the customer or the product reads it here.

import 'server-only';

import type { TenantsResponse } from '@rogo/api-schemas';
import { cookies } from 'next/headers';
import { unstable_rethrow } from 'next/navigation';

import { loadErrorMessage } from '@/shared/components/ui/load-error';

import { serverFetch } from '@/shared/lib/serverFetch';

import {
  PRODUCT_COOKIE,
  resolveTenant,
  TENANT_COOKIE,
  type Tenant,
  type TenantState,
} from './tenant';

// What the switcher offers and the tenant it starts on. An api that cannot
// answer leaves the header without a switcher rather than failing the page,
// and says why in `error`, so a page shows the failure instead of an empty
// org. Next's own control flow (the sign-in redirect of an expired session)
// is rethrown first.
export async function getTenantState(): Promise<TenantState> {
  let tenants: TenantsResponse;
  try {
    const response = await serverFetch<{ data: TenantsResponse }>('/api/tenants');
    tenants = response.data;
  } catch (error) {
    unstable_rethrow(error);
    return { tenant: null, clients: [], error: loadErrorMessage(error) };
  }
  const store = await cookies();
  const customerId = store.get(TENANT_COOKIE)?.value ?? null;
  const productId = store.get(PRODUCT_COOKIE)?.value ?? null;
  return {
    tenant: resolveTenant(tenants.clients, tenants.access, customerId, productId),
    clients: tenants.clients,
    error: null,
  };
}

export async function getTenant(): Promise<Tenant | null> {
  const state = await getTenantState();
  return state.tenant;
}
