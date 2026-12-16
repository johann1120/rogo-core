// The tenant: the client, the customer and — optionally — one of its products,
// chosen once in the app header and remembered
// (_plans/initiatives-and-epics/detailed-design-stage1.md, decision 6;
// _plans/customer-product-picker.md). One control on every page, and no page
// has another; the pages and pickers read the customer and the product from
// here, never from the URL.
//
// Remembered in two cookies so server components read them as well as the
// browser: the customer, and the product when one is picked. The client is
// the customer's. No product means the customer with all of its products.

import type { TenantAccess, TenantClient, TenantProduct } from '@rogo/api-schemas';

export const TENANT_COOKIE = 'rogo.customer';
export const PRODUCT_COOKIE = 'rogo.product';
// A year: it is a preference, not a session.
export const TENANT_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

export interface Tenant {
  readonly clientId: string;
  readonly customerId: string;
  // One of the customer's products; null for the customer with all of them.
  readonly productId: string | null;
  // What the user may switch (R45). `all` for everyone today.
  readonly access: TenantAccess;
}

export interface TenantState {
  // Null when there is no customer at all to pick — or the read failed.
  readonly tenant: Tenant | null;
  readonly clients: readonly TenantClient[];
  // Why the read of the tenants failed; null when it answered
  // (failures-always-visible 3.3). A page shows it rather than "add a client".
  readonly error: string | null;
}

// The tenant a remembered customer id names, or the first customer when the
// cookie names none Rogo knows (never set, or the customer has gone). A
// remembered product is kept only when it is that customer's.
export function resolveTenant(
  clients: readonly TenantClient[],
  access: TenantAccess,
  customerId: string | null,
  productId: string | null = null,
): Tenant | null {
  for (const client of clients) {
    const customer = client.customers.find((c) => c.id === customerId);
    if (customer !== undefined) {
      const product = customer.products.find((p) => p.id === productId);
      return {
        clientId: client.id,
        customerId: customer.id,
        productId: product?.id ?? null,
        access,
      };
    }
  }
  const client = clients.find((c) => c.customers.length > 0);
  const customer = client?.customers[0];
  return client === undefined || customer === undefined
    ? null
    : { clientId: client.id, customerId: customer.id, productId: null, access };
}

// The tenant's product — or a switch target's — with its projects; null at
// customer level.
export function tenantProduct(
  clients: readonly TenantClient[],
  tenant: Pick<Tenant, 'customerId' | 'productId'> | null,
): TenantProduct | null {
  const productId = tenant?.productId ?? null;
  if (productId === null) return null;
  const customer = clients
    .flatMap((client) => client.customers)
    .find((c) => c.id === tenant?.customerId);
  return customer?.products.find((p) => p.id === productId) ?? null;
}

// A Project filter at product level keeps the product's projects alone; at
// customer level, all (_plans/customer-product-picker.md, 4.4). Work Items
// reads it on the server and on a switch between products; so does the
// Dashboard.
export function projectsWithin(
  projectIds: readonly string[],
  product: Pick<TenantProduct, 'projectIds'> | null,
): string[] {
  return product === null
    ? [...projectIds]
    : projectIds.filter((id) => product.projectIds.includes(id));
}

export function tenantCookie(customerId: string): string {
  return `${TENANT_COOKIE}=${encodeURIComponent(customerId)}; Path=/; Max-Age=${String(TENANT_COOKIE_MAX_AGE)}; SameSite=Lax`;
}

// The product's cookie; for none (the customer with all its products), the
// cookie cleared.
export function productCookie(productId: string | null): string {
  return productId === null
    ? `${PRODUCT_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`
    : `${PRODUCT_COOKIE}=${encodeURIComponent(productId)}; Path=/; Max-Age=${String(TENANT_COOKIE_MAX_AGE)}; SameSite=Lax`;
}

function readCookie(cookieHeader: string, cookie: string): string | null {
  for (const part of cookieHeader.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === cookie) {
      const value = decodeURIComponent(rest.join('='));
      return value === '' ? null : value;
    }
  }
  return null;
}

export function readTenantCookie(cookieHeader: string): string | null {
  return readCookie(cookieHeader, TENANT_COOKIE);
}

export function readProductCookie(cookieHeader: string): string | null {
  return readCookie(cookieHeader, PRODUCT_COOKIE);
}
