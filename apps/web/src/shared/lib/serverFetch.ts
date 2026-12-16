// Server-side fetch helper. Pulls the current access token (accessTokenOrSignIn: the
// middleware already refreshed it) and passes it through to apiFetch.

import 'server-only';

import { env } from '../../env';
import { accessTokenOrSignIn } from '../../organization/lib/accessToken';
import { devBypass } from '../../organization/lib/devPerson';
import { type ApiFetchOptions, apiFetch } from './apiClient';

export async function serverFetch<T>(
  path: string,
  init: Omit<ApiFetchOptions, 'accessToken'> = {},
): Promise<T> {
  if (env.authBypass) {
    // `bypass:<sub>` for the `rogo.devPerson` cookie's dev person (12-authorize-by-permissions A1).
    const dev = await devBypass();
    return apiFetch<T>(path, { ...init, accessToken: dev.token });
  }
  return apiFetch<T>(path, { ...init, accessToken: await accessTokenOrSignIn() });
}
