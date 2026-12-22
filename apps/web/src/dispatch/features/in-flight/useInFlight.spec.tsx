// @vitest-environment jsdom
// The Dashboard, live: it joins the customer's room; a burst of
// `in-flight.changed` is one re-read (300 ms after the last, never past 1 s);
// a re-read that changed a row flashes it once and slides a new wait into the
// column; the minute re-read; the 20 s re-read while the socket is down, and
// "Reconnecting"; a customer switch leaves the old room, joins the new one and
// reads the new customer's view at once; asking for Done reads it now.

import type {
  InFlightDone,
  InFlightLiveItem as InFlightItem,
  InFlightView,
} from '@rogo/api-schemas';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserApiProvider } from '@/shared/lib/browserApi';
import { REJOIN_DELAYS_MS } from '@/shared/lib/roomRefusal';

import {
  CR,
  CUSTOMER,
  cr,
  inFlightView,
  minutesAgo,
  OTHER_CUSTOMER,
  uid,
} from './__fixtures__/inFlightView';
import { useInFlight } from './useInFlight';

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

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

// The api: each read answers the next scripted view (the last one repeats).
const api = { views: [] as InFlightView[], urls: [] as string[] };

function installFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      api.urls.push(url);
      const view = api.views.length > 1 ? api.views.shift() : api.views[0];
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ data: view }),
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
  readonly initial: InFlightView;
  readonly customerId: string;
  readonly productId?: string | null;
  readonly done: InFlightDone | null;
  readonly pollMs?: number;
}

function mount(props: Partial<Props> = {}) {
  return renderHook((p: Props) => useInFlight(p), {
    wrapper,
    initialProps: { initial: inFlightView(), customerId: CUSTOMER, done: null, ...props },
  });
}

// The api acknowledges a join once the socket is in the room.
function acking(_event: string, _payload: unknown, ack?: unknown): void {
  if (typeof ack === 'function') (ack as () => void)();
}

function emitted(event: string): unknown[] {
  const calls = socket.emit.mock.calls as unknown as [string, unknown][];
  return calls.filter(([name]) => name === event).map(([, payload]) => payload);
}

beforeEach(() => {
  vi.useFakeTimers();
  socket.connected = false;
  socket.handlers.clear();
  socket.emit.mockReset();
  socket.connect.mockClear();
  router.refresh.mockClear();
  api.views = [inFlightView()];
  api.urls = [];
  installFetch();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('useInFlight — the room', () => {
  it('joins the customer’s room once the socket is up, and reads nothing yet', async () => {
    const { result } = mount();
    fire('connect');
    expect(emitted('join:in-flight')).toEqual([{ customerId: CUSTOMER }]);
    await tick(1500);
    expect(api.urls).toEqual([]);
    expect(result.current.live).toBe(true);
    expect(result.current.view.customerId).toBe(CUSTOMER);
  });

  it('turns a burst of events into one re-read, 300 ms after the last', async () => {
    mount();
    fire('connect');
    fire('in-flight.changed', { subject: { type: 'change_request', id: CR[41] } });
    await tick(100);
    fire('in-flight.changed', { subject: { type: 'intake', id: uid(1) } });
    await tick(100);
    fire('in-flight.changed', { subject: { type: 'work_item', id: uid(2) } });
    await tick(299);
    expect(api.urls).toEqual([]);
    await tick(2);
    expect(api.urls).toEqual([`http://api.test/api/in-flight?customerId=${CUSTOMER}`]);
  });

  it('never waits past 1 s from the first event of a burst', async () => {
    mount();
    fire('connect');
    for (let i = 0; i < 6; i += 1) {
      fire('in-flight.changed', { subject: { type: 'change_request', id: CR[41] } });
      await tick(200);
    }
    expect(api.urls).toHaveLength(1);
  });
});

describe('useInFlight — what changed', () => {
  it('flashes a row that changed, once per re-read, and slides a new wait into the column', async () => {
    const before = inFlightView();
    const after = inFlightView({
      items: before.items.map((item): InFlightItem => {
        if (item.type === 'intake') return item;
        if (item.id === CR[41]) {
          return {
            ...item,
            station: 'final_review',
            step: { activityType: 'cr_reviewer', label: 'Review' },
          };
        }
        return item.id === CR[48] ? { ...item, state: 'yours' } : item;
      }),
    });
    api.views = [after];
    const { result } = mount({ initial: before });
    expect(result.current.changes.seq).toBe(0);
    fire('connect');
    fire('in-flight.changed', { subject: { type: 'change_request', id: CR[41] } });
    await tick(400);
    expect(result.current.changes.seq).toBe(1);
    expect([...result.current.changes.flash].toSorted((a, b) => a.localeCompare(b))).toEqual(
      [CR[41], CR[48]].toSorted((a, b) => a.localeCompare(b)),
    );
    expect([...result.current.changes.arrived]).toEqual([CR[48]]);
    const moved = result.current.view.items.find((i) => i.id === CR[41]);
    expect(moved?.type === 'change_request' ? moved.station : null).toBe('final_review');
  });

  it('flashes nothing when nothing changed, and a new row when one came', async () => {
    const before = inFlightView();
    api.views = [
      inFlightView(),
      inFlightView({
        items: [...before.items, cr({ id: uid(900), number: 90, enteredAt: minutesAgo(1) })],
      }),
    ];
    const { result } = mount({ initial: before });
    fire('connect');
    fire('in-flight.changed', { subject: { type: 'change_request', id: CR[41] } });
    await tick(400);
    expect(result.current.changes.flash.size).toBe(0);
    fire('in-flight.changed', { subject: { type: 'change_request', id: uid(900) } });
    await tick(400);
    expect([...result.current.changes.flash]).toEqual([uid(900)]);
    expect(result.current.changes.seq).toBe(2);
  });
});

describe('useInFlight — the clock and the socket', () => {
  it('reads again every minute for the states time makes', async () => {
    mount();
    fire('connect');
    await tick(59_000);
    expect(api.urls).toHaveLength(0);
    await tick(1000);
    expect(api.urls).toHaveLength(1);
  });

  it('reads once the api says it is in the room: what changed since the page was read', async () => {
    socket.connected = true;
    socket.emit.mockImplementation(acking);
    mount();
    expect(emitted('join:in-flight')).toEqual([{ customerId: CUSTOMER }]);
    await tick(400);
    expect(api.urls).toHaveLength(1);
  });

  it('says Reconnecting when the socket drops, reads every 20 s until it is back, and once in the room again', async () => {
    socket.emit.mockImplementation(acking);
    const { result } = mount();
    fire('connect');
    await tick(400);
    expect(api.urls).toHaveLength(1);
    fire('disconnect');
    expect(result.current.live).toBe(false);
    await tick(20_000);
    expect(api.urls).toHaveLength(2);
    await tick(20_000);
    expect(api.urls).toHaveLength(3);
    fire('connect');
    expect(result.current.live).toBe(true);
    // Rejoins, and reads what it missed once it is in.
    expect(emitted('join:in-flight')).toHaveLength(2);
    await tick(400);
    expect(api.urls).toHaveLength(4);
    // Back to the minute.
    await tick(20_000);
    expect(api.urls).toHaveLength(4);
  });

  it('reads every 20 s while connected when asked to, and says when it took the read in', async () => {
    const { result } = mount({ pollMs: 20_000 });
    fire('connect');
    expect(result.current.adoptedAt).toBe(Date.parse(inFlightView().generatedAt));
    await tick(19_000);
    expect(api.urls).toHaveLength(0);
    await tick(1000);
    expect(api.urls).toHaveLength(1);
    expect(result.current.adoptedAt).toBe(Date.now());
    await tick(20_000);
    expect(api.urls).toHaveLength(2);
  });

  it('takes a new pace at once, and stops polling when unmounted', async () => {
    const { rerender, unmount } = mount();
    fire('connect');
    await tick(30_000);
    expect(api.urls).toHaveLength(0);
    rerender({ initial: inFlightView(), customerId: CUSTOMER, done: null, pollMs: 20_000 });
    await tick(20_000);
    expect(api.urls).toHaveLength(1);
    unmount();
    await tick(120_000);
    expect(api.urls).toHaveLength(1);
  });

  it('a failed connect is a drop too', () => {
    const { result } = mount();
    fire('connect_error', new Error('timeout'));
    expect(result.current.live).toBe(false);
  });
});

describe('useInFlight — the customer and Done', () => {
  it('leaves the old room, joins the new one, and reads the new customer at once', async () => {
    api.views = [inFlightView({ customerId: OTHER_CUSTOMER, items: [] })];
    const { result, rerender } = mount();
    fire('connect');
    socket.connected = true;
    rerender({ initial: inFlightView(), customerId: OTHER_CUSTOMER, done: null });
    expect(emitted('leave:in-flight')).toEqual([{ customerId: CUSTOMER }]);
    expect(emitted('join:in-flight')).toContainEqual({ customerId: OTHER_CUSTOMER });
    await tick(0);
    expect(api.urls).toEqual([`http://api.test/api/in-flight?customerId=${OTHER_CUSTOMER}`]);
    expect(result.current.view.customerId).toBe(OTHER_CUSTOMER);
    // Another customer's view is not news: nothing flashes.
    expect(result.current.changes.flash.size).toBe(0);
  });

  it('reads finished work at once when Done is asked for, and asks with it after', async () => {
    api.views = [inFlightView({ done: 'today' })];
    const { rerender } = mount();
    fire('connect');
    rerender({ initial: inFlightView(), customerId: CUSTOMER, done: 'today' });
    await tick(0);
    expect(api.urls).toEqual([`http://api.test/api/in-flight?customerId=${CUSTOMER}&done=today`]);
    fire('in-flight.changed', { subject: { type: 'change_request', id: CR[41] } });
    await tick(400);
    expect(api.urls.at(-1)).toBe(`http://api.test/api/in-flight?customerId=${CUSTOMER}&done=today`);
  });

  it('takes in a newer read from the server page', () => {
    const { result, rerender } = mount();
    const next = inFlightView({ items: [] });
    rerender({ initial: next, customerId: CUSTOMER, done: null });
    expect(result.current.view.items).toEqual([]);
  });
});

describe('useInFlight — a product picked (customer-product-picker, Phase 5)', () => {
  const PRODUCT = uid(77);

  it('reads the product’s view at once on a switch to it, and asks with it after', async () => {
    api.views = [inFlightView({ productId: PRODUCT, items: [] })];
    const { result, rerender } = mount();
    fire('connect');
    rerender({ initial: inFlightView(), customerId: CUSTOMER, productId: PRODUCT, done: null });
    await tick(0);
    expect(api.urls).toEqual([
      `http://api.test/api/in-flight?customerId=${CUSTOMER}&productId=${PRODUCT}`,
    ]);
    expect(result.current.view.productId).toBe(PRODUCT);
    expect(result.current.view.items).toEqual([]);
    // Another product's view is not news: nothing flashes.
    expect(result.current.changes.flash.size).toBe(0);
  });

  it('drops a read that is not the current product’s', async () => {
    // The api answers the customer's view while the page wants the product's.
    api.views = [inFlightView({ items: [] })];
    const initial = inFlightView({ productId: PRODUCT });
    const { result } = mount({ initial, productId: PRODUCT });
    fire('connect');
    fire('in-flight.changed', { subject: { type: 'change_request', id: CR[41] } });
    await tick(400);
    expect(api.urls.at(-1)).toBe(
      `http://api.test/api/in-flight?customerId=${CUSTOMER}&productId=${PRODUCT}`,
    );
    expect(result.current.view).toBe(initial);
  });
});

function refusing(_event: string, _payload: unknown, ack?: unknown): void {
  if (typeof ack === 'function')
    (ack as (answer: unknown) => void)({ ok: false, reason: 'denied' });
}

describe('useInFlight — a refused room', () => {
  it('a refused join reads on the faster poll and joins again, a bounded number of times', async () => {
    socket.emit.mockImplementation(refusing);
    const { result } = mount();
    fire('connect');
    expect(result.current.live).toBe(false);
    expect(emitted('join:in-flight')).toHaveLength(1);
    let joins = 1;
    for (const delay of REJOIN_DELAYS_MS) {
      await tick(delay);
      joins += 1;
      expect(emitted('join:in-flight')).toHaveLength(joins);
    }
    await tick(20_000);
    expect(emitted('join:in-flight')).toHaveLength(joins);
    expect(api.urls.length).toBeGreaterThan(0);
  });

  it('a refused delivery joins again at once, and reads what it missed once it is back in', async () => {
    socket.emit.mockImplementation(acking);
    const { result } = mount();
    fire('connect');
    await tick(400);
    const reads = api.urls.length;
    socket.emit.mockImplementation(vi.fn());
    fire('room.refused', {
      room: `in-flight:${OTHER_CUSTOMER}`,
      kind: 'in-flight',
      reason: 'denied',
    });
    expect(result.current.live).toBe(true);
    fire('room.refused', {
      room: `in-flight:${CUSTOMER}`,
      kind: 'in-flight',
      reason: 'unavailable',
    });
    expect(result.current.live).toBe(false);
    expect(emitted('join:in-flight')).toHaveLength(2);
    socket.emit.mockImplementation(acking);
    fire('connect');
    expect(result.current.live).toBe(true);
    await tick(400);
    expect(api.urls).toHaveLength(reads + 1);
  });
});
