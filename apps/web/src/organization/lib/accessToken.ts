// The signed-in person's access token, for a server component, a route handler or a server
// fetch. A session whose token expired with no refresh token, or no session at all, is sent to
// sign in again rather than failing the page: `getAccessToken()` throws `AccessTokenError`, and
// unhandled it renders "This page couldn't load" (prod, 2026-10-07). Behind Auth0's SSO cookie the
// sign-in usually comes straight back.

import 'server-only';

import { AccessTokenError } from '@auth0/nextjs-auth0/errors';
import { redirect } from 'next/navigation';

import { auth0 } from './auth0';

export async function accessTokenOrSignIn(): Promise<string> {
  try {
    const response = await auth0.getAccessToken();
    return response.token;
  } catch (error) {
    if (error instanceof AccessTokenError) redirect('/auth/login');
    throw error;
  }
}
