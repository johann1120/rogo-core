'use client';

// The Dashboard, live (_plans/initiatives-and-epics/detailed-design-stage3.md,
// 6d "Live"). The view comes from the server page; after that:
//
// - the customer's room (`in-flight:<customerId>`): every `in-flight.changed`
//   marks the view dirty, and a trailing 300 ms debounce with a 1 s max wait
//   turns a burst into one re-read, as `useLiveCrSnapshot` does. The event
//   says only what changed; the re-read is the truth.
// - one re-read each time the api says the socket is in the room (the first
//   join, and every one after a drop): what changed between the page's read
//   and the join reached nobody.
// - a re-read every 60 s, for the states time makes (quiet, slow, late), or
//   every `pollMs` when the caller asks for another pace (the CR monitor: 20 s);
//   every 20 s while the socket is down, until it is back.
// - a customer switch leaves the old room and joins the new one, and reads
//   the new customer's view at once rather than waiting for the server's; a
//   product switch (_plans/customer-product-picker.md, Phase 5) reads the
//   product's view at once too. A read is taken in only when it is the
//   current customer's and product's: one still in flight from before a
//   switch is dropped.
// - asking for finished work (the State filter's Done, `done`) re-reads with
//   it at once; letting it go needs no read (the page stops showing it).
// - each re-read is compared with the view it replaces: a row that changed
//   flashes once (`changes.flash`), and a wait or a stuck that is new slides
//   into the column (`changes.arrived`). `changes.seq` names the re-read, so
//   each flash runs once.
// - a 401 means the page's token expired; only a server render mints a new
//   one, so it is one `router.refresh()`, at most once a minute.

import type { InFlightDone, InFlightItem, InFlightView } from '@rogo/api-schemas';
import { useRouter } from 'next/navigation';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  fetchInFlight,
  followInFlightRoom,
  IN_FLIGHT_CHANGED,
} from '@/dispatch/lib/inFlightClient';
import { BrowserApiError, useBrowserApi } from '@/shared/lib/browserApi';
import { getSocket } from '@/shared/lib/socketClient';

export const DEBOUNCE_MS = 300;
export const DEBOUNCE_MAX_WAIT_MS = 1000;
export const POLL_MS = 60_000;
export const POLL_DOWN_MS = 20_000;
const REFRESH_THROTTLE_MS = 60_000;

export interface InFlightChanges {
  /** Which re-read these are from: a flash runs once per seq. */
  readonly seq: number;
  /** Rows that changed, or are new, since the view before. */
  readonly flash: ReadonlySet<string>;
  /** Items that now wait for you or are stuck and did not before. */
  readonly arrived: ReadonlySet<string>;
}

export interface LiveInFlight {
  readonly view: InFlightView;
  /** False while the socket is down: the live mark says "Reconnecting". */
  readonly live: boolean;
  readonly changes: InFlightChanges;
  /** Read again now, past the debounce: after a Start, say. */
  readonly reread: () => void;
  /** When the view on screen was taken in (ms): the server page's read, then each re-read. */
  readonly adoptedAt: number;
}

const NOTHING: ReadonlySet<string> = new Set();

// What a row shows: when any of it moves, the row flashes.
function signature(item: InFlightItem): string {
  if (item.type === 'work_item_ready') return JSON.stringify([item.state, item.title, item.since]);
  if (item.type === 'intake') {
    return JSON.stringify([item.state, item.status, item.questionsWaiting, item.proposes]);
  }
  return JSON.stringify([
    item.state,
    item.station,
    item.step.label,
    item.step.phase ?? null,
    item.step.cycle ?? null,
    item.attention?.kind ?? null,
    item.waitsOn.length,
  ]);
}

// The product a view is narrowed to; null: the whole customer's.
function productOf(view: InFlightView): string | null {
  return view.productId ?? null;
}

/** What moved between two reads of the same customer's (and product's) view. */
export function changesBetween(
  before: InFlightView,
  after: InFlightView,
  seq: number,
): InFlightChanges {
  if (before.customerId !== after.customerId || productOf(before) !== productOf(after)) {
    return { seq, flash: NOTHING, arrived: NOTHING };
  }
  const old = new Map(before.items.map((item) => [item.id, item]));
  const flash = new Set<string>();
  const arrived = new Set<string>();
  for (const item of after.items) {
    const was = old.get(item.id);
    // Finished work that only shows because Done was asked for is not news.
    if (was === undefined && item.state === 'done') continue;
    if (was === undefined || signature(was) !== signature(item)) flash.add(item.id);
    const waits = item.state === 'yours' || item.state === 'stuck';
    if (waits && was?.state !== item.state) arrived.add(item.id);
  }
  return { seq, flash, arrived };
}

function unset(): void {
  // no subscription yet, or it was torn down
}

export function useInFlight({
  initial,
  customerId,
  productId = null,
  done,
  pollMs = POLL_MS,
}: {
  /** The server page's read. A new one (a server render) is taken in. */
  readonly initial: InFlightView;
  readonly customerId: string;
  /** The product picked in the header; null: the whole customer. */
  readonly productId?: string | null;
  /** The finished work asked for; null for open work only. */
  readonly done: InFlightDone | null;
  /** How often to read again while the socket is up; `POLL_MS` unless asked otherwise. */
  readonly pollMs?: number;
}): LiveInFlight {
  const api = useBrowserApi();
  const router = useRouter();
  const [state, setState] = useState<{
    view: InFlightView;
    changes: InFlightChanges;
    adoptedAt: number;
  }>({
    view: initial,
    changes: { seq: 0, flash: NOTHING, arrived: NOTHING },
    adoptedAt: Date.parse(initial.generatedAt),
  });
  const [seenInitial, setSeenInitial] = useState(initial);
  const [down, setDown] = useState(false);
  const rereadRef = useRef<() => void>(unset);
  const lastRefreshAt = useRef<number | null>(null);

  // A server render handed down a newer read: take it in, as a re-read.
  if (initial !== seenInitial) {
    setSeenInitial(initial);
    setState((previous) => ({
      view: initial,
      changes: changesBetween(previous.view, initial, previous.changes.seq + 1),
      adoptedAt: Date.parse(initial.generatedAt),
    }));
  }

  const wantedDone = useEffectEvent(() => done);
  const viewCustomer = useEffectEvent(() => state.view.customerId);
  const viewProduct = useEffectEvent(() => productOf(state.view));
  const viewDone = useEffectEvent(() => state.view.done);

  const refreshForToken = useEffectEvent(() => {
    const now = Date.now();
    if (lastRefreshAt.current !== null && now - lastRefreshAt.current < REFRESH_THROTTLE_MS) return;
    lastRefreshAt.current = now;
    router.refresh();
  });

  useEffect(() => {
    const socket = getSocket(api.apiUrl, api.accessToken);
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let burstAt: number | null = null;
    let reading = false;
    let again = false;

    const adopt = (fresh: InFlightView): void => {
      setState((previous) => ({
        view: fresh,
        changes: changesBetween(previous.view, fresh, previous.changes.seq + 1),
        adoptedAt: Date.now(),
      }));
    };

    const read = (): void => {
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      fetchInFlight(api, customerId, wantedDone(), productId)
        .then(
          (fresh) => {
            if (!disposed && fresh.customerId === customerId && productOf(fresh) === productId) {
              adopt(fresh);
            }
          },
          (error: unknown) => {
            if (disposed) return;
            if (error instanceof BrowserApiError && error.status === 401) refreshForToken();
            // Otherwise the page keeps what it has; the next event or poll reads again.
          },
        )
        .finally(() => {
          reading = false;
          if (disposed || !again) return;
          again = false;
          markDirty();
        });
    };

    // A burst of events is one read: 300 ms after the last, never past 1 s
    // from the first.
    const markDirty = (): void => {
      const now = Date.now();
      const first = burstAt ?? now;
      burstAt = first;
      const delay = Math.max(0, Math.min(DEBOUNCE_MS, first + DEBOUNCE_MAX_WAIT_MS - now));
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        burstAt = null;
        read();
      }, delay);
    };

    rereadRef.current = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      burstAt = null;
      read();
    };

    // Once in the room, read again: what changed between the page's read (or
    // while the socket was down) and the join reached nobody.
    const onDrop = (): void => {
      setDown(true);
    };
    // A refused room is a room that carries nothing: the page reads on the faster poll until
    // the room takes it back.
    const room = followInFlightRoom(socket, customerId, {
      joined: () => {
        if (disposed) return;
        setDown(false);
        markDirty();
      },
      refused: () => {
        if (!disposed) setDown(true);
      },
    });
    const onConnect = (): void => {
      setDown(false);
      room.enter();
    };

    socket.on('connect', onConnect);
    socket.on('disconnect', onDrop);
    socket.on('connect_error', onDrop);
    socket.on(IN_FLIGHT_CHANGED, markDirty);
    if (!socket.connected) socket.connect();
    // Switched to another customer or product: read theirs now.
    if (viewCustomer() !== customerId || viewProduct() !== productId) read();

    return () => {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      rereadRef.current = unset;
      socket.off('connect', onConnect);
      socket.off('disconnect', onDrop);
      socket.off('connect_error', onDrop);
      socket.off(IN_FLIGHT_CHANGED, markDirty);
      room.release();
    };
  }, [api, customerId, productId]);

  // The time-based states need no event: a re-read every minute (or every
  // `pollMs`), every 20 s while the socket is down — never slower than asked.
  useEffect(() => {
    const poll = setInterval(
      () => {
        rereadRef.current();
      },
      down ? Math.min(POLL_DOWN_MS, pollMs) : pollMs,
    );
    return () => {
      clearInterval(poll);
    };
  }, [down, pollMs]);

  // Finished work asked for that the view does not hold: read it now.
  useEffect(() => {
    if (done !== null && viewDone() !== done) rereadRef.current();
  }, [done]);

  const reread = (): void => {
    rereadRef.current();
  };

  return {
    view: state.view,
    live: !down,
    changes: state.changes,
    reread,
    adoptedAt: state.adoptedAt,
  };
}
