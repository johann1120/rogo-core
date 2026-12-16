// A server page's read of the one thing it shows (failures-always-visible 3.3).
// Three outcomes, never conflated: Next's own control flow (the sign-in
// redirect of an expired session) is rethrown; a 404 is `notFound()`; any
// other failure comes back for the page to render as `LoadError` — a server
// that did not answer is not a page that does not exist.

import 'server-only';

import { notFound, unstable_rethrow } from 'next/navigation';

import { ApiError } from './apiClient';

export type PageRead<T> = { ok: true; data: T } | { ok: false; error: unknown };

export async function pageRead<T>(pending: Promise<T>): Promise<PageRead<T>> {
  try {
    return { ok: true, data: await pending };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError && error.status === 404) notFound();
    return { ok: false, error };
  }
}
