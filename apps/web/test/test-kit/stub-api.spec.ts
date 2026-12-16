// @vitest-environment jsdom
// (A .ts, not .tsx: apps/web's tsconfig includes test/**/*.ts only.)
// The web test kit's stubbed api (_plans/e2e-to-integration-tests.md, 5.1): a route answers its
// fixture in the api's `{ data }` envelope, with its params read from the path; a later route wins,
// `once` answers one call; a refusal reaches `browserFetch` as its `BrowserApiError` and
// `serverFetch` as `apiFetch`'s `ApiError`; a call no route answers is a 404 and is kept. The fake
// socket hands the code one socket, records what it emits and answers its acks, and the events
// the test pushes reach the listeners; the providers give a component the browser api and the
// tenant.

import { cleanup, screen, waitFor } from '@testing-library/react';
import { createElement, useEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useTenant } from '@/organization/components/tenant/TenantProvider';
import { BrowserApiError, browserFetch, useBrowserApi } from '@/shared/lib/browserApi';
import { getSocket } from '@/shared/lib/socketClient';

import {
  body,
  fakeSocket,
  noContent,
  renderWithApi,
  STUB_API_URL,
  STUB_CUSTOMER,
  stubApi,
  stubTenant,
} from './stub-api';

vi.mock('@/shared/lib/socketClient', async () => (await import('./stub-api')).socketClientMock);
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));
// `serverFetch`'s refusal throws `apiFetch`'s own `ApiError`; its module reads the server env.
vi.mock('@/env', () => ({ env: { authBypass: true, apiUrl: 'http://api.test' } }));
vi.mock('@/organization/lib/auth0', () => ({ auth0: { getSession: () => Promise.resolve(null) } }));

const API = { apiUrl: STUB_API_URL, accessToken: 't' };
const CR = '00000000-0000-4000-8000-000000000001';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  fakeSocket.reset();
});

describe('stubApi — the api answered by route', () => {
  it('answers a route with its fixture in the data envelope, and records the call', async () => {
    const api = stubApi()
      .install()
      .on('POST /api/change-requests/:id/unblock', ({ params: { id }, body: got }) => ({
        id,
        got,
      }));
    const answer = await browserFetch<{ data: unknown }>(
      API,
      `/api/change-requests/${CR}/unblock`,
      {
        method: 'POST',
        body: JSON.stringify({ mode: 'act' }),
      },
    );
    expect(answer).toEqual({ data: { id: CR, got: { mode: 'act' } } });
    expect(api.last('POST /api/change-requests/:id/unblock')).toMatchObject({
      method: 'POST',
      path: `/api/change-requests/${CR}/unblock`,
      body: { mode: 'act' },
    });
    expect(api.last()?.headers.get('authorization')).toBe('Bearer t');
  });

  it('reads the query, takes a later route over an earlier one, and answers once when told', async () => {
    const api = stubApi()
      .install()
      .on('GET /api/in-flight', (req) => ({ customer: req.query.get('customerId') }))
      .once('GET /api/in-flight', { customer: 'first only' });
    await expect(browserFetch(API, '/api/in-flight?customerId=c1')).resolves.toEqual({
      data: { customer: 'first only' },
    });
    await expect(browserFetch(API, '/api/in-flight?customerId=c1')).resolves.toEqual({
      data: { customer: 'c1' },
    });
    expect(api.callsTo('GET /api/in-flight').map((c) => c.path)).toEqual([
      '/api/in-flight?customerId=c1',
      '/api/in-flight?customerId=c1',
    ]);
  });

  it('sends a whole body or no content as given', async () => {
    stubApi()
      .install()
      .on('GET /api/work-items', body({ data: [], total: 0, customerTotal: 3 }))
      .on('DELETE /api/work-items/:id', noContent());
    await expect(browserFetch(API, '/api/work-items')).resolves.toEqual({
      data: [],
      total: 0,
      customerTotal: 3,
    });
    await expect(browserFetch(API, '/api/work-items/w1', { method: 'DELETE' })).resolves.toBe(
      undefined,
    );
  });

  it('refuses with the api’s envelope, and a call no route answers is a 404 kept as unanswered', async () => {
    const api = stubApi().install().refuse('POST /api/systems', 409, 'BUILT_IN', 'Rogo’s own');
    const refused = await browserFetch(API, '/api/systems', { method: 'POST', body: '{}' }).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(BrowserApiError);
    expect(refused).toMatchObject({ status: 409, code: 'BUILT_IN', message: 'Rogo’s own' });
    const missing = await browserFetch(API, '/api/nothing-here').catch((e: unknown) => e);
    expect(missing).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(api.unanswered.map((c) => c.path)).toEqual(['/api/nothing-here']);
  });

  it('answers serverFetch with the body, and refuses with apiFetch’s ApiError', async () => {
    const api = stubApi()
      .on('GET /api/clients', body({ data: [{ id: 'c1' }], nextCursor: null }))
      .refuse('GET /api/clients/:id', 404, 'NOT_FOUND');
    await expect(api.serverFetch('/api/clients')).resolves.toEqual({
      data: [{ id: 'c1' }],
      nextCursor: null,
    });
    const { ApiError } = await import('@/shared/lib/apiClient');
    const refused = await api.serverFetch('/api/clients/c9').catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ApiError);
    expect(refused).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(api.calls.map((c) => c.path)).toEqual(['/api/clients', '/api/clients/c9']);
  });
});

describe('fakeSocket — the socket the code joins and the test pushes', () => {
  it('is the socket getSocket hands out; emits are recorded and their acks answered', () => {
    const socket = getSocket('http://api.test', 't');
    expect(socket).toBe(fakeSocket);
    fakeSocket.answerEmit('join:cr', () => ({ revision: 3 }));
    const ack = vi.fn();
    socket.emit('join:cr', { crId: CR }, ack);
    expect(ack).toHaveBeenCalledWith({ revision: 3 });
    expect(fakeSocket.emitsOf('join:cr')).toEqual([[{ crId: CR }, ack]]);
  });

  it('pushes an event to its listeners and to onAny, and stops after off', () => {
    const heard: unknown[] = [];
    const any: unknown[] = [];
    const onEvent = (payload: unknown) => heard.push(payload);
    const socket = getSocket('http://api.test', 't');
    socket.on('notification.created', onEvent);
    socket.onAny((event: string, payload: unknown) => any.push([event, payload]));
    fakeSocket.push('notification.created', { id: 'n1' });
    socket.off('notification.created', onEvent);
    fakeSocket.push('notification.created', { id: 'n2' });
    expect(heard).toEqual([{ id: 'n1' }]);
    expect(any).toEqual([
      ['notification.created', { id: 'n1' }],
      ['notification.created', { id: 'n2' }],
    ]);
    expect(fakeSocket.listening('notification.created')).toBe(0);
  });

  it('opens and drops as the server would', () => {
    const states: string[] = [];
    const socket = getSocket('http://api.test', 't');
    socket.on('connect', () => states.push('connect'));
    socket.on('disconnect', (reason: string) => states.push(`disconnect:${reason}`));
    fakeSocket.open();
    expect(socket.connected).toBe(true);
    fakeSocket.drop();
    expect(socket.connected).toBe(false);
    expect(states).toEqual(['connect', 'disconnect:transport close']);
  });
});

// Reads the browser api, the tenant and one route, as a page's view does.
function Probe() {
  const api = useBrowserApi();
  const tenant = useTenant();
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    void browserFetch<{ data: { count: number } }>(api, '/api/notifications/unread-count').then(
      (r) => {
        setCount(r.data.count);
      },
    );
  }, [api]);
  return createElement('p', { 'data-testid': 'probe' }, tenant?.customerId, ' ', count);
}

describe('renderWithApi — the providers a page’s view reads', () => {
  it('gives a component the browser api and the tenant, answered by the stub', async () => {
    stubApi().install().on('GET /api/notifications/unread-count', { count: 4 });
    renderWithApi(createElement(Probe), { tenant: stubTenant() });
    await waitFor(() => {
      expect(screen.getByTestId('probe').textContent).toBe(`${STUB_CUSTOMER} 4`);
    });
  });
});
