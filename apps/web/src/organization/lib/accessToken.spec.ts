// An expired or missing session sends the person to sign in instead of failing the page (prod,
// 2026-10-07: "This page couldn't load" on every page once the access token expired with no
// refresh token); any other failure still fails.

import { AccessTokenError } from '@auth0/nextjs-auth0/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { getAccessToken, redirect } = vi.hoisted(() => ({
  getAccessToken: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ redirect }));
vi.mock('./auth0', () => ({ auth0: { getAccessToken } }));

import { accessTokenOrSignIn } from './accessToken';

afterEach(() => {
  getAccessToken.mockReset();
  redirect.mockClear();
});

describe('accessTokenOrSignIn', () => {
  it('answers the session’s token', async () => {
    getAccessToken.mockResolvedValue({ token: 'jwt' });
    await expect(accessTokenOrSignIn()).resolves.toBe('jwt');
    expect(redirect).not.toHaveBeenCalled();
  });

  it('sends an expired or missing session to sign in', async () => {
    getAccessToken.mockRejectedValue(
      new AccessTokenError('missing_refresh_token', 'The access token has expired.'),
    );
    await expect(accessTokenOrSignIn()).rejects.toThrow('NEXT_REDIRECT /auth/login');
    expect(redirect).toHaveBeenCalledWith('/auth/login');
  });

  it('lets any other failure through', async () => {
    getAccessToken.mockRejectedValue(new Error('Auth0 is down'));
    await expect(accessTokenOrSignIn()).rejects.toThrow('Auth0 is down');
    expect(redirect).not.toHaveBeenCalled();
  });
});
