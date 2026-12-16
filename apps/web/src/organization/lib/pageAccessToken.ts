// The token a page hands the browser for its own REST calls and its socket handshake: a fresh
// Auth0 access token, or on a bypass stack the bypass token — `bypass:<sub>` when the
// `rogo.devPerson` cookie names a dev person (_plans/mvp-rework/12-authorize-by-permissions.md, A1).

import 'server-only';

import { env } from '../../env';
import { accessTokenOrSignIn } from './accessToken';
import { devBypass } from './devPerson';

export async function pageAccessToken(): Promise<string> {
  if (env.authBypass) {
    const dev = await devBypass();
    return dev.token;
  }
  return accessTokenOrSignIn();
}
