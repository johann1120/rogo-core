// failures-always-visible 3.3 — a tenant read that failed says why, so a page
// shows the failure instead of "add a client"; the sign-in redirect of an
// expired session still goes through.

import { redirect } from 'next/navigation';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { serverFetch } = vi.hoisted(() => ({ serverFetch: vi.fn() }));

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: () => Promise.resolve({ get: () => null }) }));
vi.mock('@/shared/lib/serverFetch', () => ({ serverFetch }));

import { getTenantState } from './getTenant';

describe('getTenantState', () => {
  afterEach(() => {
    serverFetch.mockReset();
  });

  it('a failed read is an error, not an empty org', async () => {
    serverFetch.mockRejectedValue(new Error('api unreachable'));
    await expect(getTenantState()).resolves.toEqual({
      tenant: null,
      clients: [],
      error: 'api unreachable',
    });
  });

  it('an answered read has no error', async () => {
    serverFetch.mockResolvedValue({ data: { clients: [], access: 'all' } });
    await expect(getTenantState()).resolves.toEqual({ tenant: null, clients: [], error: null });
  });

  it('the sign-in redirect is rethrown', async () => {
    // What `redirect` throws: Next's own control-flow error.
    const signIn = (() => {
      try {
        redirect('/auth/login');
      } catch (error) {
        return error as Error;
      }
    })();
    serverFetch.mockRejectedValue(signIn);
    await expect(getTenantState()).rejects.toBe(signIn);
  });
});
