// run-logging 17.1 / 17.2 — the server-side `apiFetch`: one correlation id per server request
// (the incoming one when it came with one), and a refused response whose body is not the api's
// JSON envelope (a proxy's HTML 502) is a typed ApiError with its status and a bounded excerpt,
// never a SyntaxError.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const incoming = vi.hoisted(() => ({ id: null as string | null, scoped: true }));

vi.mock('server-only', () => ({}));
vi.mock('../../env', () => ({ env: { apiUrl: 'http://api.test' } }));
vi.mock('../../organization/lib/auth0', () => ({
  auth0: { getAccessToken: vi.fn(() => Promise.resolve({ token: 'tok' })) },
}));
vi.mock('next/headers', () => ({
  headers: vi.fn(() => {
    if (!incoming.scoped) return Promise.reject(new Error('outside a request scope'));
    return Promise.resolve(
      new Headers(incoming.id === null ? {} : { 'x-correlation-id': incoming.id }),
    );
  }),
}));

import { ApiError, apiFetch } from './apiClient';

const fetchMock = vi.fn<typeof fetch>();

function sentCorrelationId(call: number): string | null {
  const init = fetchMock.mock.calls.at(call)?.[1];
  return new Headers(init?.headers).get('x-correlation-id');
}

beforeEach(() => {
  incoming.id = null;
  incoming.scoped = true;
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('apiFetch — a refused response', () => {
  it('a non-JSON 502 is an ApiError with the status and a bounded excerpt, not a SyntaxError', async () => {
    const page = `<html><body><h1>502 Bad Gateway</h1>${'x'.repeat(2000)}</body></html>`;
    fetchMock.mockResolvedValue(
      new Response(page, {
        status: 502,
        statusText: 'Bad Gateway',
        headers: { 'content-type': 'text/html' },
      }),
    );

    const error = await apiFetch('/api/x', { accessToken: 't' }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    const apiError = error as ApiError;
    expect(apiError.status).toBe(502);
    expect(apiError.code).toBe('HTTP_ERROR');
    expect(apiError.message).toBe('Request failed (502 Bad Gateway)');
    expect(apiError.bodyExcerpt?.startsWith('<html><body><h1>502 Bad Gateway</h1>')).toBe(true);
    expect(apiError.bodyExcerpt?.length).toBe(500);
    expect(apiError.correlationId).toBe(sentCorrelationId(0));
  });

  it('an empty 503 carries no excerpt', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 503 }));
    const error = (await apiFetch('/api/x', { accessToken: 't' }).catch(
      (e: unknown) => e,
    )) as ApiError;
    expect(error.status).toBe(503);
    expect(error.bodyExcerpt).toBeUndefined();
  });

  it("the api's envelope keeps its code, message, correlation id and details", async () => {
    fetchMock.mockResolvedValue(
      Response.json(
        {
          error: {
            code: 'STALE',
            message: 'moved on',
            correlationId: 'corr_api',
            details: { at: 3 },
          },
        },
        { status: 409 },
      ),
    );
    const error = (await apiFetch('/api/x', { accessToken: 't' }).catch(
      (e: unknown) => e,
    )) as ApiError;
    expect(error).toMatchObject({
      status: 409,
      code: 'STALE',
      message: 'moved on',
      correlationId: 'corr_api',
      details: { at: 3 },
    });
  });

  it('a JSON body that is not the envelope is read as a status, not a crash', async () => {
    fetchMock.mockResolvedValue(Response.json({ message: 'nope' }, { status: 500 }));
    const error = (await apiFetch('/api/x', { accessToken: 't' }).catch(
      (e: unknown) => e,
    )) as ApiError;
    expect(error.code).toBe('HTTP_ERROR');
    expect(error.bodyExcerpt).toBe('{"message":"nope"}');
  });
});

describe('apiFetch — the correlation id', () => {
  it("every call of one server request carries the request's id", async () => {
    incoming.id = 'corr_page-action';
    fetchMock.mockImplementation(() => Promise.resolve(Response.json({ ok: true })));

    await apiFetch('/api/a', { accessToken: 't' });
    await apiFetch('/api/b', { accessToken: 't' });

    expect(sentCorrelationId(0)).toBe('corr_page-action');
    expect(sentCorrelationId(1)).toBe('corr_page-action');
  });

  it('a request with no id, or outside a request scope, gets a minted one', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(Response.json({ ok: true })));
    await apiFetch('/api/a', { accessToken: 't' });
    incoming.scoped = false;
    await apiFetch('/api/b', { accessToken: 't' });
    expect(sentCorrelationId(0)).toMatch(/^corr_[0-9a-f-]{36}$/);
    expect(sentCorrelationId(1)).toMatch(/^corr_[0-9a-f-]{36}$/);
  });

  it('an incoming id that does not look like one is not passed on', async () => {
    incoming.id = 'bad id with spaces';
    fetchMock.mockResolvedValue(Response.json({ ok: true }));
    await apiFetch('/api/a', { accessToken: 't' });
    expect(sentCorrelationId(0)).toMatch(/^corr_/);
  });

  it("a caller's own x-correlation-id wins", async () => {
    fetchMock.mockResolvedValue(Response.json({ ok: true }));
    await apiFetch('/api/a', { accessToken: 't', headers: { 'x-correlation-id': 'corr_mine' } });
    expect(sentCorrelationId(0)).toBe('corr_mine');
  });
});
