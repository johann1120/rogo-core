// The api, stubbed for a web component test (_plans/e2e-to-integration-tests.md, 5.1): what the
// colocated specs each wrote by hand, once. Three parts, used together or alone:
//
// - `stubApi()` — the api answered from fixtures by route. A route is `METHOD /path/:param`; its
//   answer is the fixture (sent as the api's `{ data }` envelope), a function of the request, or a
//   reply built with `body()` / `refusal()` / `noContent()`. `install()` puts it in place of the
//   global `fetch`, so every client the page uses (`browserFetch`, `correlatedFetch`, `apiFetch`)
//   reaches it; `serverFetch` is its twin for an RSC page, handed to `vi.mock`. Every call is
//   recorded (`calls`, `last`, `callsTo`); a call no route answers is a 404 `NOT_FOUND` and is kept
//   in `unanswered`, so a test can say the page asked for nothing else.
// - `fakeSocket` — one shared fake of `@/shared/lib/socketClient`'s socket: what the code joins and
//   emits is recorded, an emit's ack is answered by `answerEmit`, and the test pushes events with
//   `push`. Mock the module with `vi.mock('@/shared/lib/socketClient', () => socketClientMock)`
//   from inside an async factory that imports this file (see `stub-api.spec.tsx`).
// - `ApiProviders` / `renderWithApi` — the providers a page's client view reads: the browser api
//   and the tenant (customer and product picked), as `FlightCard.spec.tsx` wires them by hand.
//
// The patterns it is built from: `src/organization/lib/systemsClient.spec.ts` (`ok`/`refused`
// replies, a call's url and init), `UnblockPanel.spec.tsx` and `useTargetChat.spec.tsx` (answers
// keyed by route, refusals per route), `FlightCard.spec.tsx` (provider wiring),
// `work-items/page.spec.tsx` (`serverFetch` mocked for an RSC page), `useInFlight.spec.tsx` (a
// socket whose handlers the test fires).

import type { TenantClient } from '@rogo/api-schemas';
import { act, type RenderOptions, type RenderResult, render } from '@testing-library/react';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { vi } from 'vitest';

import { TenantProvider } from '@/organization/components/tenant/TenantProvider';
import type { Tenant } from '@/organization/components/tenant/tenant';
import { BrowserApiProvider } from '@/shared/lib/browserApi';

// ── The api ──────────────────────────────────────────────────────────────────────────────────

export const STUB_API_URL = 'http://api.test';
export const STUB_TOKEN = 'stub-token';

export interface StubRequest {
  readonly method: string;
  // The path without the api's origin, query included: `/api/in-flight?customerId=c1`.
  readonly path: string;
  readonly pathname: string;
  readonly query: URLSearchParams;
  // The route's `:param`s, by name.
  readonly params: Readonly<Record<string, string>>;
  // A JSON body, parsed; a string that is not JSON as it came; else undefined.
  readonly body: unknown;
  readonly headers: Headers;
}

const REPLY = Symbol('stub-api reply');

export interface StubReply {
  readonly [REPLY]: true;
  readonly status: number;
  // Undefined: no body (204).
  readonly body: unknown;
}

// The whole body as given, not wrapped in `{ data }` (a list's `{ data, total }`, a raw count).
export function body(value: unknown, status = 200): StubReply {
  return { [REPLY]: true, status, body: value };
}

// The api's error envelope.
export function refusal(
  status: number,
  code: string,
  message = `refused: ${code}`,
  details?: unknown,
): StubReply {
  return {
    [REPLY]: true,
    status,
    body: { error: { code, message, ...(details !== undefined && { details }) } },
  };
}

export function noContent(): StubReply {
  return { [REPLY]: true, status: 204, body: undefined };
}

function isReply(value: unknown): value is StubReply {
  return typeof value === 'object' && value !== null && REPLY in value;
}

// The fixture as the route answers it (any JSON value, or a reply); a function is asked per call,
// and what it returns is answered the same way.
export type StubAnswer =
  | ((request: StubRequest) => unknown)
  | StubReply
  | object
  | string
  | number
  | boolean
  | null;

interface Route {
  readonly method: string;
  readonly pattern: string;
  readonly match: (pathname: string) => Record<string, string> | null;
  answer: StubAnswer;
  // How often it may answer before it falls through to an earlier route; Infinity by default.
  remaining: number;
}

// `/api/change-requests/:id/unblock` → a matcher for its pathname, with the params named.
function matcherOf(pattern: string): Route['match'] {
  const want = pattern.split('/');
  return (pathname) => {
    const got = pathname.split('/');
    if (want.length !== got.length && want.at(-1) !== '*') return null;
    const params = new Map<string, string>();
    for (const [i, part] of want.entries()) {
      if (part === '*' && i === want.length - 1) break;
      const seg = got.at(i);
      if (seg === undefined) return null;
      if (part.startsWith(':')) params.set(part.slice(1), decodeURIComponent(seg));
      else if (part !== seg) return null;
    }
    return Object.fromEntries(params);
  };
}

function routeKeyOf(route: string): { method: string; pattern: string } {
  const [method = '', pattern = ''] = route.trim().split(/\s+/, 2);
  if (method === '' || !pattern.startsWith('/')) {
    throw new Error(`stub-api: a route is "METHOD /path", got "${route}"`);
  }
  return { method: method.toUpperCase(), pattern };
}

function parsedBody(raw: unknown): unknown {
  if (typeof raw !== 'string') return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

export interface StubApi {
  // Answer `METHOD /path/:param` (the pathname only; the query is the request's to read). A later
  // route for the same request wins over an earlier one, so a test overrides a default.
  on(route: string, answer: StubAnswer): StubApi;
  // Answer it once (then the earlier route, or a 404, answers).
  once(route: string, answer: StubAnswer): StubApi;
  // Refuse it with the api's error envelope.
  refuse(route: string, status: number, code: string, message?: string): StubApi;
  // Every call, oldest first.
  readonly calls: readonly StubRequest[];
  // Calls no route answered.
  readonly unanswered: readonly StubRequest[];
  // The calls on one route (`METHOD /path/:param`), oldest first.
  callsTo(route: string): StubRequest[];
  // The latest call, or the latest on one route.
  last(route?: string): StubRequest | undefined;
  // The `fetch` that answers: install it, or hand it to a client yourself.
  readonly fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  // `serverFetch`'s twin: resolves the body as `apiFetch` would, throws its `ApiError` on a refusal.
  serverFetch<T>(path: string, init?: RequestInit): Promise<T>;
  // Puts `fetch` in place of the global one (undone by `vi.unstubAllGlobals()`).
  install(): StubApi;
  // Forget the calls and the routes.
  reset(): void;
}

export function stubApi(apiUrl: string = STUB_API_URL): StubApi {
  let routes: Route[] = [];
  const calls: StubRequest[] = [];
  const unanswered: StubRequest[] = [];

  const add = (route: string, answer: StubAnswer, remaining: number) => {
    const { method, pattern } = routeKeyOf(route);
    routes.push({ method, pattern, match: matcherOf(pattern), answer, remaining });
  };

  const requestOf = (input: RequestInfo | URL, init: RequestInit = {}): StubRequest => {
    const href = input instanceof Request ? input.url : String(input);
    const url = new URL(href, apiUrl);
    const method = (init.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    return {
      method,
      path: `${url.pathname}${url.search}`,
      pathname: url.pathname,
      query: url.searchParams,
      params: {},
      body: parsedBody(init.body),
      headers: new Headers(init.headers),
    };
  };

  // The reply a request gets: the latest matching route that still answers.
  const replyTo = (request: StubRequest): { reply: StubReply; request: StubRequest } => {
    for (const route of routes.toReversed()) {
      if (route.method !== request.method || route.remaining <= 0) continue;
      const params = route.match(request.pathname);
      if (params === null) continue;
      route.remaining -= 1;
      const matched = { ...request, params };
      const value =
        typeof route.answer === 'function'
          ? (route.answer as (r: StubRequest) => unknown)(matched)
          : route.answer;
      return { reply: isReply(value) ? value : body({ data: value }), request: matched };
    }
    unanswered.push(request);
    return {
      reply: refusal(404, 'NOT_FOUND', `stub-api: no route for ${request.method} ${request.path}`),
      request,
    };
  };

  const answer = (input: RequestInfo | URL, init?: RequestInit) => {
    const { reply, request } = replyTo(requestOf(input, init));
    calls.push(request);
    return reply;
  };

  const fetchFn = vi.fn((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const reply = answer(input, init);
    return Promise.resolve(
      reply.body === undefined
        ? new Response(null, { status: reply.status })
        : Response.json(reply.body, { status: reply.status }),
    );
  });

  const api: StubApi = {
    on(route, value) {
      add(route, value, Infinity);
      return api;
    },
    once(route, value) {
      add(route, value, 1);
      return api;
    },
    refuse(route, status, code, message) {
      add(route, refusal(status, code, message), Infinity);
      return api;
    },
    calls,
    unanswered,
    callsTo(route) {
      const { method, pattern } = routeKeyOf(route);
      const match = matcherOf(pattern);
      return calls.filter((c) => c.method === method && match(c.pathname) !== null);
    },
    last(route) {
      return route === undefined ? calls.at(-1) : api.callsTo(route).at(-1);
    },
    fetch: fetchFn,
    async serverFetch<T>(path: string, init?: RequestInit): Promise<T> {
      const reply = answer(path, init);
      if (reply.status === 204) return undefined as T;
      if (reply.status >= 400) {
        // Loaded only here: apiClient reads the server env, which a client-only spec never needs.
        const { ApiError } = await import('@/shared/lib/apiClient');
        const error = (reply.body as { error: { code: string; message: string } }).error;
        throw new ApiError(error.message, error.code, reply.status, 'corr_stub');
      }
      return reply.body as T;
    },
    install() {
      vi.stubGlobal('fetch', fetchFn);
      return api;
    },
    reset() {
      routes = [];
      calls.length = 0;
      unanswered.length = 0;
      fetchFn.mockClear();
    },
  };
  return api;
}

// ── The socket ───────────────────────────────────────────────────────────────────────────────

type Handler = (...args: unknown[]) => void;

export interface FakeSocket {
  connected: boolean;
  // What the code emitted, oldest first: the event and its arguments (an ack included).
  readonly emitted: { readonly event: string; readonly args: readonly unknown[] }[];
  readonly connect: () => FakeSocket;
  readonly disconnect: () => FakeSocket;
  readonly emit: (event: string, ...args: unknown[]) => FakeSocket;
  readonly on: (event: string, fn: Handler) => FakeSocket;
  readonly off: (event: string, fn?: Handler) => FakeSocket;
  readonly onAny: (fn: Handler) => FakeSocket;
  readonly offAny: (fn?: Handler) => FakeSocket;
  // Push an event to whoever listens, inside `act` (`onAny` listeners hear it too).
  push(event: string, ...args: unknown[]): void;
  // Connect, as the server would: `connected` turns true and `connect` is pushed.
  open(): void;
  // Drop, as the server would: `connected` turns false and `disconnect` is pushed.
  drop(reason?: string): void;
  // Answer an emit's ack (its last argument, when it is a function) with what `answer` returns.
  answerEmit(event: string, answer: (...args: unknown[]) => unknown): void;
  // The events listened for now.
  listening(event: string): number;
  // Emits of one event, their arguments.
  emitsOf(event: string): readonly unknown[][];
  reset(): void;
}

function createFakeSocket(): FakeSocket {
  const handlers = new Map<string, Set<Handler>>();
  const any = new Set<Handler>();
  const acks = new Map<string, (...args: unknown[]) => unknown>();
  const deliver = (event: string, args: readonly unknown[]) => {
    for (const fn of handlers.get(event) ?? []) fn(...args);
    for (const fn of any) fn(event, ...args);
  };
  const socket: FakeSocket = {
    connected: false,
    emitted: [],
    connect: () => socket,
    disconnect: () => {
      socket.connected = false;
      return socket;
    },
    emit: (event, ...args) => {
      socket.emitted.push({ event, args });
      const ack = args.at(-1);
      const answerer = acks.get(event);
      if (typeof ack === 'function' && answerer !== undefined) {
        (ack as Handler)(answerer(...args.slice(0, -1)));
      }
      return socket;
    },
    on: (event, fn) => {
      const set = handlers.get(event) ?? new Set();
      set.add(fn);
      handlers.set(event, set);
      return socket;
    },
    off: (event, fn) => {
      if (fn === undefined) handlers.delete(event);
      else handlers.get(event)?.delete(fn);
      return socket;
    },
    onAny: (fn) => {
      any.add(fn);
      return socket;
    },
    offAny: (fn) => {
      if (fn === undefined) any.clear();
      else any.delete(fn);
      return socket;
    },
    push(event, ...args) {
      act(() => {
        deliver(event, args);
      });
    },
    open() {
      socket.connected = true;
      socket.push('connect');
    },
    drop(reason = 'transport close') {
      socket.connected = false;
      socket.push('disconnect', reason);
    },
    answerEmit(event, answerer) {
      acks.set(event, answerer);
    },
    listening(event) {
      return handlers.get(event)?.size ?? 0;
    },
    emitsOf(event) {
      return socket.emitted.filter((e) => e.event === event).map((e) => [...e.args]);
    },
    reset() {
      handlers.clear();
      any.clear();
      acks.clear();
      socket.emitted.length = 0;
      socket.connected = false;
    },
  };
  return socket;
}

// The one fake socket every spec in a file shares (the real module hands out one per tab, too).
export const fakeSocket: FakeSocket = createFakeSocket();

// `@/shared/lib/socketClient`, faked: `getSocket` hands out `fakeSocket`. In a spec:
//   vi.mock('@/shared/lib/socketClient', async () =>
//     (await import('<relative>/test/test-kit/stub-api')).socketClientMock);
export const socketClientMock = {
  getSocket: (_apiUrl: string, _accessToken: string) => fakeSocket,
  setSocketToken: (_accessToken: string): void => {
    // the fake socket has no handshake
  },
  disposeSocket: () => {
    fakeSocket.reset();
  },
};

// ── The providers ────────────────────────────────────────────────────────────────────────────

export const STUB_CLIENT = '00000000-0000-4000-8000-00000000c11e';
export const STUB_CUSTOMER = '00000000-0000-4000-8000-000000000002';

export interface ApiProvidersProps {
  readonly apiUrl?: string;
  readonly accessToken?: string;
  // The tenant picked in the header; null renders without a TenantProvider.
  readonly tenant?: Tenant | null;
  readonly clients?: readonly TenantClient[];
  readonly children: ReactNode;
}

export function stubTenant(over: Partial<Tenant> = {}): Tenant {
  return {
    clientId: STUB_CLIENT,
    customerId: STUB_CUSTOMER,
    productId: null,
    access: 'all',
    ...over,
  };
}

export function stubClients(tenant: Tenant = stubTenant()): TenantClient[] {
  return [
    {
      id: tenant.clientId,
      name: 'Shyfox AI',
      customers: [{ id: tenant.customerId, name: 'Rogo', products: [] }],
    },
  ];
}

// The browser api and the tenant, as the authed layout provides them. The TenantProvider reads
// `next/navigation`'s router: a spec using a tenant mocks `next/navigation`.
export function ApiProviders({
  apiUrl = STUB_API_URL,
  accessToken = STUB_TOKEN,
  tenant = null,
  clients,
  children,
}: ApiProvidersProps): ReactElement {
  const inner =
    tenant === null
      ? children
      : createElement(TenantProvider, {
          state: { tenant, clients: [...(clients ?? stubClients(tenant))], error: null },
          children,
        });
  // biome-ignore lint/correctness/noChildrenProp: a .ts file builds the tree with createElement, and BrowserApiProvider's props type requires `children`
  return createElement(BrowserApiProvider, { apiUrl, accessToken, children: inner });
}

export function renderWithApi(
  ui: ReactElement,
  options: Omit<ApiProvidersProps, 'children'> & Omit<RenderOptions, 'wrapper'> = {},
): RenderResult {
  const { apiUrl, accessToken, tenant, clients, ...renderOptions } = options;
  return render(ui, {
    ...renderOptions,
    wrapper: ({ children }) =>
      createElement(ApiProviders, {
        ...(apiUrl !== undefined && { apiUrl }),
        ...(accessToken !== undefined && { accessToken }),
        ...(tenant !== undefined && { tenant }),
        ...(clients !== undefined && { clients }),
        children,
      }),
  });
}
