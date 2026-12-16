// `resolveTenant` — the tenant the remembered cookie names, at each access
// level (_plans/customer-product-picker.md, Phase 0 baseline): a remembered
// customer, a stale one and none. The baseline cases read only the client, the
// customer and the access, so a later field (the product) leaves them as they
// are; the product's own cases follow them.

import type { TenantAccess, TenantClient } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  PRODUCT_COOKIE,
  productCookie,
  readProductCookie,
  readTenantCookie,
  resolveTenant,
  TENANT_COOKIE,
  type Tenant,
  tenantProduct,
} from './tenant';

const CLIENTS: TenantClient[] = [
  { id: 'client-empty', name: 'Dormant Co', customers: [] },
  {
    id: 'client-shyfox',
    name: 'Shyfox AI',
    customers: [
      {
        id: 'cust-rogo',
        name: 'Rogo',
        products: [{ id: 'prod-rogo', name: 'Rogo', projectIds: ['proj-rogo'] }],
      },
      { id: 'cust-ledgerly', name: 'Ledgerly', products: [] },
    ],
  },
  {
    id: 'client-acme',
    name: 'Acme Holdings',
    customers: [
      {
        id: 'cust-acme-retail',
        name: 'Acme Retail',
        products: [
          { id: 'prod-storefront', name: 'Storefront', projectIds: ['proj-shop', 'proj-web'] },
          { id: 'prod-warehouse', name: 'Warehouse', projectIds: [] },
        ],
      },
    ],
  },
];

function ids(tenant: Tenant | null) {
  return tenant === null
    ? null
    : { clientId: tenant.clientId, customerId: tenant.customerId, access: tenant.access };
}

describe.each<TenantAccess>([
  'all',
  'client',
  'customer',
])('resolveTenant — access %s', (access) => {
  it('keeps a remembered customer, with its client', () => {
    expect(ids(resolveTenant(CLIENTS, access, 'cust-acme-retail'))).toEqual({
      clientId: 'client-acme',
      customerId: 'cust-acme-retail',
      access,
    });
  });

  it('falls back to the first client’s first customer for a stale cookie', () => {
    expect(ids(resolveTenant(CLIENTS, access, 'cust-gone'))).toEqual({
      clientId: 'client-shyfox',
      customerId: 'cust-rogo',
      access,
    });
  });

  it('falls back the same way with no cookie', () => {
    expect(ids(resolveTenant(CLIENTS, access, null))).toEqual({
      clientId: 'client-shyfox',
      customerId: 'cust-rogo',
      access,
    });
  });

  it('is null when there is no customer at all', () => {
    expect(resolveTenant(CLIENTS.slice(0, 1), access, 'cust-rogo')).toBeNull();
    expect(resolveTenant([], access, null)).toBeNull();
  });
});

// _plans/customer-product-picker.md, Phase 2: the product, remembered beside
// the customer.
describe('resolveTenant — the remembered product', () => {
  it('keeps a product of the remembered customer', () => {
    expect(resolveTenant(CLIENTS, 'all', 'cust-acme-retail', 'prod-warehouse')).toEqual({
      clientId: 'client-acme',
      customerId: 'cust-acme-retail',
      productId: 'prod-warehouse',
      access: 'all',
    });
  });

  it('drops a stale product cookie: the customer with all its products', () => {
    expect(resolveTenant(CLIENTS, 'all', 'cust-acme-retail', 'prod-gone')?.productId).toBeNull();
  });

  it('drops a product of another customer', () => {
    expect(resolveTenant(CLIENTS, 'client', 'cust-rogo', 'prod-storefront')).toMatchObject({
      customerId: 'cust-rogo',
      productId: null,
    });
  });

  it('drops the product with a stale customer cookie, falling back to the first customer', () => {
    expect(resolveTenant(CLIENTS, 'all', 'cust-gone', 'prod-rogo')).toMatchObject({
      customerId: 'cust-rogo',
      productId: null,
    });
  });

  it('names the picked product with its projects, none at customer level', () => {
    const tenant = resolveTenant(CLIENTS, 'all', 'cust-acme-retail', 'prod-storefront');
    expect(tenantProduct(CLIENTS, tenant)).toEqual({
      id: 'prod-storefront',
      name: 'Storefront',
      projectIds: ['proj-shop', 'proj-web'],
    });
    expect(tenantProduct(CLIENTS, resolveTenant(CLIENTS, 'all', 'cust-acme-retail'))).toBeNull();
    expect(tenantProduct(CLIENTS, null)).toBeNull();
  });
});

describe('the cookies', () => {
  it('writes a product for a year and clears it for a customer-level pick', () => {
    expect(productCookie('prod-rogo')).toBe(
      `${PRODUCT_COOKIE}=prod-rogo; Path=/; Max-Age=31536000; SameSite=Lax`,
    );
    expect(productCookie(null)).toBe(`${PRODUCT_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`);
  });

  it('reads each cookie from the header, a cleared one as none', () => {
    const header = `${TENANT_COOKIE}=cust-rogo; other=1; ${PRODUCT_COOKIE}=prod-rogo`;
    expect(readTenantCookie(header)).toBe('cust-rogo');
    expect(readProductCookie(header)).toBe('prod-rogo');
    expect(readProductCookie(`${TENANT_COOKIE}=cust-rogo; ${PRODUCT_COOKIE}=`)).toBeNull();
    expect(readProductCookie(`${TENANT_COOKIE}=cust-rogo`)).toBeNull();
  });
});
