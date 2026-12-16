// failures-always-visible 3.3 — a page's read: a 404 still 404s, an expired
// session still redirects to sign-in, and anything else comes back for the
// page to show as an error, never as "not found".

import { redirect } from 'next/navigation';
import { describe, expect, it, vi } from 'vitest';

import { ApiError } from './apiClient';
import { pageRead } from './pageRead';

vi.mock('server-only', () => ({}));

function apiError(status: number): ApiError {
  return new ApiError(`HTTP ${String(status)}`, 'CODE', status, 'corr-1');
}

describe('pageRead', () => {
  it('answers the data', async () => {
    await expect(pageRead(Promise.resolve({ data: 1 }))).resolves.toEqual({
      ok: true,
      data: { data: 1 },
    });
  });

  it('a 500 comes back as the error to show', async () => {
    const error = apiError(500);
    await expect(pageRead(Promise.reject(error))).resolves.toEqual({ ok: false, error });
  });

  it('a network failure comes back too', async () => {
    const error = new TypeError('fetch failed');
    await expect(pageRead(Promise.reject(error))).resolves.toEqual({ ok: false, error });
  });

  it('a 404 is still not found', async () => {
    await expect(pageRead(Promise.reject(apiError(404)))).rejects.toMatchObject({
      digest: expect.stringContaining('404'),
    });
  });

  it('an expired session still redirects to sign-in', async () => {
    // What `redirect` throws: Next's own control-flow error.
    const signIn = (() => {
      try {
        redirect('/auth/login');
      } catch (error) {
        return error as Error;
      }
    })();
    await expect(pageRead(Promise.reject(signIn))).rejects.toBe(signIn);
  });
});
