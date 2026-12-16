'use client';

// The api, from the browser: its URL and the caller's token, provided once by
// the authed layout so a client component reads them with `useBrowserApi()`
// instead of taking both as props (the older surfaces drill them; new code
// does not). `browserFetch` is `apiFetch`'s browser twin: the same error
// envelope, turned into a `BrowserApiError` a form can read problems from.

import { createContext, type ReactNode, useContext, useMemo } from 'react';
import { correlatedFetch } from './correlation';

export interface BrowserApi {
  readonly apiUrl: string;
  readonly accessToken: string;
  readonly personSub?: string;
}

const BrowserApiContext = createContext<BrowserApi | null>(null);

export function BrowserApiProvider({
  apiUrl,
  accessToken,
  personSub,
  children,
}: BrowserApi & { readonly children: ReactNode }) {
  const value = useMemo(
    () => ({ apiUrl, accessToken, ...(personSub === undefined ? {} : { personSub }) }),
    [apiUrl, accessToken, personSub],
  );
  return <BrowserApiContext.Provider value={value}>{children}</BrowserApiContext.Provider>;
}

// For a component that also renders outside the authed layout (a surface's spec, a page
// that drills the api as props): null rather than a throw, and the component decides.
export function useOptionalBrowserApi(): BrowserApi | null {
  return useContext(BrowserApiContext);
}

export function useBrowserApi(): BrowserApi {
  const api = useContext(BrowserApiContext);
  if (!api) throw new Error('useBrowserApi() called outside a <BrowserApiProvider>');
  return api;
}

// The api's error envelope, kept whole: `code` to branch on (`STALE`,
// `HAS_DUPLICATES`, `VALIDATION_FAILED`), `details` for what came with it.
export class BrowserApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'BrowserApiError';
  }
}

interface BrowserFailure {
  code?: unknown;
  message?: unknown;
  details?: unknown;
}

function failureOf(body: unknown): BrowserFailure {
  if (typeof body !== 'object' || body === null || !('error' in body)) return {};
  const error = body.error;
  if (typeof error !== 'object' || error === null) return {};
  return {
    message: 'message' in error ? error.message : undefined,
    code: 'code' in error ? error.code : undefined,
    details: 'details' in error ? error.details : undefined,
  };
}

async function refusalOf(res: Response): Promise<BrowserApiError> {
  let failure: BrowserFailure = {};
  try {
    failure = failureOf(await res.json());
  } catch {
    // A proxy or an unreadable body still has an HTTP failure to display.
  }
  const message =
    typeof failure.message === 'string' && failure.message.trim() !== ''
      ? failure.message
      : `Request failed (${String(res.status)})`;
  return new BrowserApiError(
    message,
    res.status,
    typeof failure.code === 'string' ? failure.code : 'HTTP_ERROR',
    failure.details,
  );
}

function authed(api: BrowserApi, init: RequestInit): Headers {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${api.accessToken}`);
  return headers;
}

export async function browserFetch<T>(
  api: BrowserApi,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = authed(api, init);
  if (init.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  const res = await correlatedFetch(`${api.apiUrl}${path}`, { ...init, headers });
  if (res.status === 204) return undefined as T;
  if (!res.ok) throw await refusalOf(res);
  return (await res.json()) as T;
}

// The bytes at `path`, with the caller's token: what an `<img src>` cannot carry
// (`AttachmentImage` turns the blob into an object URL).
export async function browserFetchBlob(
  api: BrowserApi,
  path: string,
  init: RequestInit = {},
): Promise<Blob> {
  const res = await correlatedFetch(`${api.apiUrl}${path}`, {
    ...init,
    headers: authed(api, init),
  });
  if (!res.ok) throw await refusalOf(res);
  return res.blob();
}

// A file's bytes to `path`, as `application/octet-stream`: the file's own type goes in the
// path's query (`/api/attachments`), so the api's JSON parser never takes a JSON file's body.
export async function browserUpload<T>(
  api: BrowserApi,
  path: string,
  body: Blob,
  init: Omit<RequestInit, 'body' | 'method'> = {},
): Promise<T> {
  const headers = authed(api, init);
  headers.set('content-type', 'application/octet-stream');
  const res = await correlatedFetch(`${api.apiUrl}${path}`, {
    ...init,
    method: 'POST',
    headers,
    body,
  });
  if (!res.ok) throw await refusalOf(res);
  return (await res.json()) as T;
}
