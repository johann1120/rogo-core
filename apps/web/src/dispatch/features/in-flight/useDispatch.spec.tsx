// @vitest-environment jsdom
// The Dispatcher's report, live: the server page's report is shown as it is; with none, it is
// read at once; the Dispatcher's own signal (subject `dispatch`) and every other change in the
// customer's room are one re-read per burst; once in the room and every minute it reads again; a
// failed read keeps what it has, and with nothing says why; a customer switch reads the new
// customer's report; the switch's answer is taken in.

import type { DispatchReport } from '@rogo/api-schemas';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserApiProvider } from '@/shared/lib/browserApi';

import { dispatchReport, emptyReport } from './__fixtures__/dispatchReport';
import { CR, CUSTOMER, OTHER_CUSTOMER } from './__fixtures__/inFlightView';
import { useDispatch } from './useDispatch';

type Handler = (...args: unknown[]) => void;
const socket = vi.hoisted(() => {
  const handlers = new Map<string, Set<(...args: unknown[]) => void>>();
  return {
    connected: false,
    handlers,
    connect: vi.fn(),
    emit: vi.fn(),
    on: vi.fn((event: string, fn: (...args: unknown[]) => void) => {
      const set = handlers.get(event) ?? new Set();
      set.add(fn);
      handlers.set(event, set);
    }),
    off: vi.fn((event: string, fn: (...args: unknown[]) => void) => {
      handlers.get(event)?.delete(fn);
    }),
  };
});
vi.mock('@/shared/lib/socketClient', () => ({ getSocket: () => socket }));

function fire(event: string, ...args: unknown[]): void {
  act(() => {
    for (const handler of socket.handlers.get(event) ?? new Set<Handler>()) handler(...args);
  });
}

// The api: each read answers the next scripted report (the last one repeats), or fails.
const api = { reports: [] as (DispatchReport | 'fail')[], urls: [] as string[] };

function installFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      api.urls.push(url);
      const next = api.reports.length > 1 ? api.reports.shift() : api.reports[0];
      if (next === 'fail') {
        return Promise.resolve({
          ok: false,
          status: 502,
          json: () => Promise.resolve({ error: { message: 'Bad gateway' } }),
        } as Response);
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ data: next }),
      } as Response);
    }),
  );
}

async function tick(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function wrapper({ children }: { readonly children: ReactNode }) {
  return (
    <BrowserApiProvider apiUrl="http://api.test" accessToken="t">
      {children}
    </BrowserApiProvider>
  );
}

interface Props {
  readonly initial: DispatchReport | null;
  readonly customerId: string;
}

function mount(props: Partial<Props> = {}) {
  return renderHook((p: Props) => useDispatch(p), {
    wrapper,
    initialProps: { initial: dispatchReport(), customerId: CUSTOMER, ...props },
  });
}

const URL = `http://api.test/api/dispatch?customerId=${CUSTOMER}`;

beforeEach(() => {
  vi.useFakeTimers();
  socket.connected = false;
  socket.handlers.clear();
  socket.emit.mockReset();
  api.reports = [emptyReport()];
  api.urls = [];
  installFetch();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('useDispatch — the first read', () => {
  it('shows the server page’s report, and reads nothing yet', async () => {
    const { result } = mount();
    await tick(1500);
    expect(api.urls).toEqual([]);
    expect(result.current.report?.next).toHaveLength(2);
    expect(result.current.error).toBeNull();
  });

  it('reads at once when the server page had none', async () => {
    const { result } = mount({ initial: null });
    expect(result.current.report).toBeNull();
    await tick(0);
    expect(api.urls).toEqual([URL]);
    expect(result.current.report?.next).toEqual([]);
  });

  it('says why a read failed while it has nothing, and keeps what it has after', async () => {
    api.reports = ['fail', emptyReport(), 'fail'];
    const { result } = mount({ initial: null });
    await tick(0);
    expect(result.current.report).toBeNull();
    expect(result.current.error).toBe('Bad gateway');
    act(() => {
      result.current.reread();
    });
    await tick(0);
    expect(result.current.report?.next).toEqual([]);
    expect(result.current.error).toBeNull();
    act(() => {
      result.current.reread();
    });
    await tick(0);
    expect(result.current.report?.next).toEqual([]);
    expect(result.current.error).toBeNull();
  });
});

describe('useDispatch — live', () => {
  it('re-reads once on a burst: the Dispatcher’s own signal and every other change', async () => {
    mount();
    fire('connect');
    fire('in-flight.changed', { subject: { type: 'dispatch', id: CUSTOMER } });
    await tick(100);
    fire('in-flight.changed', { subject: { type: 'change_request', id: CR[41] } });
    await tick(299);
    expect(api.urls).toEqual([]);
    await tick(2);
    expect(api.urls).toEqual([URL]);
  });

  it('holds the customer’s room, and reads once the api says it is in', async () => {
    socket.connected = true;
    socket.emit.mockImplementation((_event: string, _payload: unknown, ack?: unknown) => {
      if (typeof ack === 'function') (ack as () => void)();
    });
    mount();
    const joins = (socket.emit.mock.calls as unknown as [string, unknown][]).filter(
      ([name]) => name === 'join:in-flight',
    );
    expect(joins.map(([, payload]) => payload)).toEqual([{ customerId: CUSTOMER }]);
    await tick(400);
    expect(api.urls).toEqual([URL]);
  });

  it('reads again every minute', async () => {
    mount();
    await tick(59_000);
    expect(api.urls).toHaveLength(0);
    await tick(1000);
    expect(api.urls).toHaveLength(1);
  });

  it('reads the new customer’s report at once on a switch, and shows no other customer’s', async () => {
    api.reports = [emptyReport({ customerId: OTHER_CUSTOMER })];
    const { result, rerender } = mount();
    rerender({ initial: dispatchReport(), customerId: OTHER_CUSTOMER });
    expect(result.current.report).toBeNull();
    await tick(0);
    expect(api.urls).toEqual([`http://api.test/api/dispatch?customerId=${OTHER_CUSTOMER}`]);
    expect(result.current.report?.customerId).toBe(OTHER_CUSTOMER);
  });

  it('takes in the switch’s answer, and a newer read from the server page', () => {
    const { result, rerender } = mount();
    act(() => {
      result.current.adopt(dispatchReport({ acts: true }));
    });
    expect(result.current.report?.acts).toBe(true);
    rerender({ initial: emptyReport(), customerId: CUSTOMER });
    expect(result.current.report?.next).toEqual([]);
  });
});
