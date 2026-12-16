import { randomUUID } from 'node:crypto';

import { truncate } from '@rogo/api-schemas/primitives';
import { headers as requestHeaders } from 'next/headers';
import { cache } from 'react';

import { env } from '../../env';
import { auth0 } from '../../organization/lib/auth0';

// Server-side code (RSCs, Server Actions, middleware) runs inside the docker
// network and must reach the API by its service name. The browser reaches it
// at `env.apiUrl` (BROWSER_API_URL). We pick API_URL_INTERNAL when it's
// defined — it's only set on the server side via docker-compose env.
const API_URL = process.env['API_URL_INTERNAL'] ?? env.apiUrl;

interface ErrorEnvelope {
  error: { code: string; message: string; correlationId: string; details?: unknown };
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status: number,
    public readonly correlationId: string,
    public readonly details?: unknown,
    // A body that was not the api's JSON envelope (a proxy's 502 page), bounded.
    public readonly bodyExcerpt?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ApiFetchOptions extends RequestInit {
  // Pre-resolved access token. RSCs and Server Actions should pass one
  // (the middleware already refreshed the session); browser code can omit
  // and let apiFetch pull a fresh token via auth0.getAccessToken().
  accessToken?: string;
}

// What a non-envelope error body keeps: enough to tell a proxy's page from an empty reply.
const BODY_EXCERPT_CHARS = 500;
// An incoming id is used only when it looks like one; anything else is minted over.
const CORRELATION_ID = /^[\w.:-]{1,128}$/;

// One correlation id per server request (17.1): every `apiFetch` a page render makes shares it
// (React's `cache` is scoped to one server request), so a page's api calls read as one action in
// `pnpm logs corr <id>`. A request that came with an `x-correlation-id` keeps it. Outside a
// request scope (`headers()` throws there) the id is minted.
const requestCorrelationId = cache(async (): Promise<string> => {
  try {
    const incomingHeaders = await requestHeaders();
    const incoming = incomingHeaders.get('x-correlation-id');
    if (incoming !== null && CORRELATION_ID.test(incoming)) return incoming;
  } catch {
    // no request scope: a fresh id below
  }
  return `corr_${randomUUID()}`;
});

function isEnvelope(value: unknown): value is ErrorEnvelope {
  if (typeof value !== 'object' || value === null || !('error' in value)) return false;
  const { error } = value;
  return typeof error === 'object' && error !== null && 'message' in error;
}

// A refused response as an ApiError, whatever its body: the api's envelope when it is one, else
// the status with a bounded excerpt of the text (a proxy's HTML 502 never becomes a SyntaxError).
async function refusalOf(res: Response, correlationId: string): Promise<ApiError> {
  const text = await res.text().catch(() => '');
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    // not JSON: the excerpt below carries it
  }
  if (isEnvelope(parsed)) {
    return new ApiError(
      parsed.error.message,
      parsed.error.code,
      res.status,
      parsed.error.correlationId,
      parsed.error.details,
    );
  }
  const excerpt = truncate(text.trim(), BODY_EXCERPT_CHARS);
  const status =
    res.statusText === '' ? String(res.status) : `${String(res.status)} ${res.statusText}`;
  return new ApiError(
    `Request failed (${status})`,
    'HTTP_ERROR',
    res.status,
    res.headers.get('x-correlation-id') ?? correlationId,
    undefined,
    excerpt === '' ? undefined : excerpt,
  );
}

export async function apiFetch<T>(path: string, init: ApiFetchOptions = {}): Promise<T> {
  const { accessToken, ...rest } = init;
  let token = accessToken;
  // eslint-disable-next-line security/detect-possible-timing-attacks -- not a secret comparison; just a "do we already have a token" branch
  if (token === undefined) {
    const response = await auth0.getAccessToken();
    token = response.token;
  }
  const correlationId = await requestCorrelationId();

  const headers = new Headers(rest.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (!headers.has('x-correlation-id')) headers.set('x-correlation-id', correlationId);
  if (!headers.has('content-type')) headers.set('content-type', 'application/json');

  const res = await fetch(`${API_URL}${path}`, { ...rest, headers });

  if (res.status === 204) return undefined as T;

  if (!res.ok) throw await refusalOf(res, correlationId);

  return res.json() as Promise<T>;
}
