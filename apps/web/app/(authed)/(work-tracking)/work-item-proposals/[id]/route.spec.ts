// The proposal link (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.9, 1.11): it opens
// the Work items page on the proposal under the proposal's own customer — the tenant cookie set to
// it, the product cleared when the customer changes — and sends a person who is not signed in to
// sign in first. A proposal the api does not know lands on the page, which says so.

import { afterEach, describe, expect, it, vi } from 'vitest';

const { serverFetch, auth, jar } = vi.hoisted(() => ({
  serverFetch: vi.fn(),
  auth: { bypass: true, session: null as object | null },
  jar: new Map<string, string>(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/shared/lib/serverFetch', () => ({ serverFetch }));
vi.mock('@/env', () => ({
  env: {
    get authBypass() {
      return auth.bypass;
    },
  },
}));
vi.mock('@/organization/lib/auth0', () => ({
  auth0: { getSession: () => Promise.resolve(auth.session) },
}));
vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined),
    }),
}));

const ID = '00000000-0000-4000-8000-0000000000f1';
const CUSTOMER = '00000000-0000-4000-8000-0000000000a1';

async function follow(id = ID): Promise<Response> {
  const { GET } = await import('./route');
  return GET(new Request(`http://web.test/work-item-proposals/${id}`), {
    params: Promise.resolve({ id }),
  });
}

afterEach(() => {
  serverFetch.mockReset();
  jar.clear();
  auth.bypass = true;
  auth.session = null;
});

describe('the proposal link', () => {
  it('opens the page on the proposal under its customer, clearing another customer’s product', async () => {
    serverFetch.mockResolvedValue({ data: { customerId: CUSTOMER } });
    jar.set('rogo.customer', '00000000-0000-4000-8000-0000000000a2');
    const res = await follow();
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe(`/work-items?proposal=${ID}`);
    expect(serverFetch).toHaveBeenCalledWith(`/api/work-item-proposals/${ID}/customer`);
    const cookies = res.headers.getSetCookie();
    expect(cookies).toHaveLength(2);
    expect(cookies[0]).toContain(`rogo.customer=${CUSTOMER}`);
    expect(cookies[1]).toContain('rogo.product=; Path=/; Max-Age=0');
  });

  it('keeps the product when the customer is already the one picked', async () => {
    serverFetch.mockResolvedValue({ data: { customerId: CUSTOMER } });
    jar.set('rogo.customer', CUSTOMER);
    const res = await follow();
    expect(res.headers.getSetCookie()).toEqual([
      expect.stringContaining(`rogo.customer=${CUSTOMER}`),
    ]);
  });

  it('lands on the page as it is for a proposal the api does not know, or a malformed id', async () => {
    serverFetch.mockRejectedValue(new Error('404'));
    const unknown = await follow();
    expect(unknown.headers.get('location')).toBe(`/work-items?proposal=${ID}`);
    expect(unknown.headers.getSetCookie()).toEqual([]);
    const malformed = await follow('not-an-id');
    expect(malformed.headers.get('location')).toBe('/work-items');
  });

  it('sends a person who is not signed in to sign in, and back', async () => {
    auth.bypass = false;
    const res = await follow();
    const back = encodeURIComponent(`/work-item-proposals/${ID}`);
    expect(res.headers.get('location')).toBe(`/auth/login?returnTo=${back}`);
    expect(serverFetch).not.toHaveBeenCalled();
  });
});
